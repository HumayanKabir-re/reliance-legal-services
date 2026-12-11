"""
Payment endpoints.

The security-critical part of the whole application lives here.
Read the comments before changing anything.
"""

from __future__ import annotations

import logging
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import RedirectResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..bkash import BkashError, bkash
from ..config import settings
from ..database import get_db
from ..models import AuditLog, Document, Entitlement, Order, OrderStatus, PaymentMethod
from ..security import current_customer, rate_limit

log = logging.getLogger("payments")
router = APIRouter(prefix="/api/payments", tags=["payments"])


# ══════════════════════════════════════════════════════════════════
# bKash tokenized checkout
# ══════════════════════════════════════════════════════════════════
@router.post("/bkash/create", dependencies=[Depends(rate_limit("10/minute"))])
async def create_bkash_payment(
    payload: dict,
    db: AsyncSession = Depends(get_db),
    customer=Depends(current_customer),
):
    """
    Creates a bKash payment and returns the URL the browser must
    visit. The amount comes from the DATABASE, never from the
    request body — otherwise a caller could pay ৳1 for a ৳2,500
    document by editing the payload.
    """
    order_id = payload.get("orderId")
    order = await db.scalar(select(Order).where(Order.id == order_id))

    if not order:
        raise HTTPException(404, "Order not found")
    if order.customer_id != customer.id:
        raise HTTPException(403, "This order belongs to another account")
    if order.status != OrderStatus.PENDING:
        raise HTTPException(409, f"Order is already {order.status.value}")

    doc = await db.get(Document, order.document_id)
    if not doc or not doc.published:
        raise HTTPException(410, "This document is no longer available")

    # Authoritative price — re-read from the document, not the order,
    # in case the price changed between order creation and payment.
    amount = Decimal(doc.price)
    order.amount = amount

    try:
        result = await bkash.create_payment(
            amount=amount,
            invoice=order.reference,
            callback_url=f"{settings.API_BASE_URL}/api/payments/bkash/callback",
            payer_reference=order.reference,
        )
    except BkashError as exc:
        log.error("bKash create failed for %s: %s", order.reference, exc)
        raise HTTPException(502, "Payment gateway is unavailable. Please try again.")

    order.gateway_payment_id = result["paymentID"]
    order.status = OrderStatus.AWAITING_GATEWAY
    db.add(AuditLog(action="payment.create", subject=order.reference, detail=result["paymentID"]))
    await db.commit()

    return {"paymentID": result["paymentID"], "bkashURL": result["bkashURL"]}


@router.get("/bkash/callback")
async def bkash_callback(
    request: Request,
    paymentID: str | None = None,
    status: str | None = None,
    db: AsyncSession = Depends(get_db),
):
    """
    bKash redirects the customer's BROWSER here. Treat every value in
    this URL as untrusted — it is user-controllable. All it does is
    tell us which payment to go and verify server-to-server.
    """
    fail = RedirectResponse(f"{settings.SITE_URL}/documents.html?payment=failed", status_code=303)

    if not paymentID or status != "success":
        return fail

    order = await db.scalar(select(Order).where(Order.gateway_payment_id == paymentID))
    if not order:
        log.warning("Callback for unknown paymentID %s", paymentID)
        return fail

    # ── IDEMPOTENCY ──────────────────────────────────────────────
    # A customer refreshing the callback URL must not trigger a
    # second execute, and must not double-grant entitlement.
    if order.status == OrderStatus.PAID:
        return RedirectResponse(
            f"{settings.SITE_URL}/documents.html?payment=success&ref={order.reference}", status_code=303
        )

    try:
        # ── STEP 5: execute (money moves) ────────────────────────
        executed = await bkash.execute_payment(paymentID)

        # ── STEP 6: independent verification ─────────────────────
        # Never trust the execute response alone.
        verified = await bkash.query_payment(paymentID)

        trx_status = verified.get("transactionStatus")
        paid_amount = Decimal(str(verified.get("amount", "0")))

        if trx_status != "Completed":
            order.status = OrderStatus.FAILED
            order.failure_reason = f"transactionStatus={trx_status}"
            await db.commit()
            return fail

        # ── AMOUNT CHECK ─────────────────────────────────────────
        # Guards against a tampered create call or a gateway bug.
        if paid_amount != Decimal(order.amount):
            order.status = OrderStatus.DISPUTED
            order.failure_reason = f"amount mismatch: paid {paid_amount}, expected {order.amount}"
            db.add(AuditLog(action="payment.amount_mismatch", subject=order.reference,
                            detail=str(paid_amount)))
            await db.commit()
            log.critical("AMOUNT MISMATCH on %s: paid %s expected %s",
                         order.reference, paid_amount, order.amount)
            return fail

        # ── SUCCESS ──────────────────────────────────────────────
        order.status = OrderStatus.PAID
        order.gateway_trx_id = executed.get("trxID") or verified.get("trxID")
        order.paid_at = _utcnow()

        db.add(Entitlement(customer_id=order.customer_id, document_id=order.document_id, order_id=order.id))
        db.add(AuditLog(action="payment.success", subject=order.reference, detail=order.gateway_trx_id))
        await db.commit()

        return RedirectResponse(
            f"{settings.SITE_URL}/documents.html?payment=success&ref={order.reference}", status_code=303
        )

    except BkashError as exc:
        order.status = OrderStatus.FAILED
        order.failure_reason = str(exc)
        db.add(AuditLog(action="payment.failed", subject=order.reference, detail=str(exc)))
        await db.commit()
        return fail


@router.post("/bkash/webhook")
async def bkash_webhook(request: Request, db: AsyncSession = Depends(get_db)):
    """
    Server-to-server notification. This is the safety net for the case
    where the customer closes the browser between authorising and the
    callback firing — without it those payments are silently lost.

    Verify the source before trusting the body: bKash IP allowlist
    plus a shared secret in a header.
    """
    secret = request.headers.get("X-Webhook-Secret")
    if secret != settings.BKASH_WEBHOOK_SECRET:
        raise HTTPException(401, "Invalid webhook signature")

    body = await request.json()
    payment_id = body.get("paymentID")
    if not payment_id:
        return {"ok": True}

    order = await db.scalar(select(Order).where(Order.gateway_payment_id == payment_id))
    if not order or order.status == OrderStatus.PAID:
        return {"ok": True}  # unknown or already handled — idempotent

    verified = await bkash.query_payment(payment_id)
    if verified.get("transactionStatus") == "Completed" and \
       Decimal(str(verified.get("amount", "0"))) == Decimal(order.amount):
        order.status = OrderStatus.PAID
        order.gateway_trx_id = verified.get("trxID")
        order.paid_at = _utcnow()
        db.add(Entitlement(customer_id=order.customer_id, document_id=order.document_id, order_id=order.id))
        db.add(AuditLog(action="payment.webhook_success", subject=order.reference, detail=order.gateway_trx_id))
        await db.commit()

    return {"ok": True}


# ══════════════════════════════════════════════════════════════════
# Manual TrxID submission — auto-verified against bKash
# ══════════════════════════════════════════════════════════════════
@router.post("/manual/submit", dependencies=[Depends(rate_limit("5/minute"))])
async def submit_trx_id(
    payload: dict,
    db: AsyncSession = Depends(get_db),
    customer=Depends(current_customer),
):
    """
    The customer sent money manually and pasted their TrxID. Rather
    than making an admin open the bKash app, we look the transaction
    up through the API and auto-approve when everything matches.
    Anything that does not match goes to a human, not to the bin.
    """
    order = await db.scalar(select(Order).where(Order.id == payload.get("orderId")))
    if not order or order.customer_id != customer.id:
        raise HTTPException(404, "Order not found")

    trx_id = (payload.get("trxId") or "").strip().upper()
    if len(trx_id) < 6:
        raise HTTPException(422, "Enter the full transaction ID")

    # A TrxID may only be claimed once, ever.
    existing = await db.scalar(select(Order).where(Order.gateway_trx_id == trx_id))
    if existing:
        db.add(AuditLog(action="payment.trx_reuse_attempt", subject=order.reference, detail=trx_id))
        await db.commit()
        raise HTTPException(409, "This transaction ID has already been used")

    order.gateway_trx_id = trx_id
    order.sender_number = payload.get("senderNumber")
    order.status = OrderStatus.AWAITING_VERIFICATION

    try:
        found = await bkash.search_transaction(trx_id)
        amount_ok = Decimal(str(found.get("amount", "0"))) == Decimal(order.amount)
        status_ok = found.get("transactionStatus") == "Completed"
        # Confirm the money landed in OUR account, not somewhere else
        receiver_ok = found.get("receiverAccount") in settings.MERCHANT_ACCOUNTS

        if amount_ok and status_ok and receiver_ok:
            order.status = OrderStatus.PAID
            order.paid_at = _utcnow()
            db.add(Entitlement(customer_id=order.customer_id, document_id=order.document_id, order_id=order.id))
            db.add(AuditLog(action="payment.auto_verified", subject=order.reference, detail=trx_id))
            await db.commit()
            return {"status": "paid", "message": "Payment verified. Your download is ready."}

        order.verification_note = (
            f"amount_ok={amount_ok} status_ok={status_ok} receiver_ok={receiver_ok}"
        )
    except BkashError as exc:
        # Lookup failed — do not reject the customer, queue for review
        order.verification_note = f"lookup failed: {exc}"

    db.add(AuditLog(action="payment.manual_queued", subject=order.reference, detail=trx_id))
    await db.commit()
    return {"status": "awaiting_verification", "message": "Received. We will verify within two business hours."}


def _utcnow():
    from datetime import datetime, timezone
    return datetime.now(timezone.utc)
