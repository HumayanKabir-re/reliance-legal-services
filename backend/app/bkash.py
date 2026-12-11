"""
bKash Tokenized Checkout (PGW) client.

Flow, in the order bKash requires it:

    1. POST /token/grant          -> id_token (valid ~1 hour)
    2. POST /create               -> paymentID + bkashURL
    3. redirect user to bkashURL  -> user authorises in bKash
    4. bKash calls your callback  -> ?paymentID=..&status=success
    5. POST /execute              -> trxID, final amount  <-- money moves here
    6. POST /payment/status       -> independent verification (always do this)

The single most important rule: NEVER mark an order paid on the
callback alone. The callback is a browser redirect and is trivially
forged. Only /execute followed by /payment/status is authoritative,
and you must check that the returned amount equals the order amount.
"""

from __future__ import annotations

import asyncio
import logging
import time
from decimal import Decimal
from typing import Any

import httpx

from .config import settings

log = logging.getLogger("bkash")

SANDBOX = "https://tokenized.sandbox.bka.sh/v1.2.0-beta/tokenized/checkout"
LIVE = "https://tokenized.pay.bka.sh/v1.2.0-beta/tokenized/checkout"


class BkashError(RuntimeError):
    """Raised when bKash returns a non-0000 status code."""

    def __init__(self, code: str, message: str) -> None:
        self.code = code
        self.message = message
        super().__init__(f"bKash {code}: {message}")


class BkashClient:
    """
    One instance per process. Caches the grant token and refreshes it
    before expiry, because bKash rate-limits token requests hard.
    """

    def __init__(self) -> None:
        self.base = LIVE if settings.BKASH_MODE == "live" else SANDBOX
        self._token: str | None = None
        self._token_expires_at: float = 0.0
        self._refresh_token: str | None = None
        self._lock = asyncio.Lock()

    # ── auth ────────────────────────────────────────────────────
    async def _grant_token(self, client: httpx.AsyncClient) -> str:
        resp = await client.post(
            f"{self.base}/token/grant",
            json={
                "app_key": settings.BKASH_APP_KEY,
                "app_secret": settings.BKASH_APP_SECRET,
            },
            headers={
                "username": settings.BKASH_USERNAME,
                "password": settings.BKASH_PASSWORD,
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
        )
        data = resp.json()
        if data.get("statusCode") not in (None, "0000"):
            raise BkashError(data.get("statusCode", "?"), data.get("statusMessage", "token grant failed"))

        token = data.get("id_token")
        if not token:
            raise BkashError("NO_TOKEN", "bKash returned no id_token")

        # bKash gives expires_in in seconds; renew 5 minutes early
        self._token = token
        self._refresh_token = data.get("refresh_token")
        self._token_expires_at = time.time() + int(data.get("expires_in", 3600)) - 300
        log.info("bKash token acquired, valid for %ss", data.get("expires_in"))
        return token

    async def _get_token(self, client: httpx.AsyncClient) -> str:
        async with self._lock:
            if self._token and time.time() < self._token_expires_at:
                return self._token
            return await self._grant_token(client)

    async def _headers(self, client: httpx.AsyncClient) -> dict[str, str]:
        return {
            "Authorization": await self._get_token(client),
            "X-APP-Key": settings.BKASH_APP_KEY,
            "Content-Type": "application/json",
            "Accept": "application/json",
        }

    # ── payment lifecycle ───────────────────────────────────────
    async def create_payment(
        self,
        *,
        amount: Decimal,
        invoice: str,
        callback_url: str,
        payer_reference: str = " ",
    ) -> dict[str, Any]:
        """Step 2. Returns {'paymentID', 'bkashURL', ...}."""
        async with httpx.AsyncClient(timeout=30) as client:
            resp = await client.post(
                f"{self.base}/create",
                headers=await self._headers(client),
                json={
                    "mode": "0011",  # 0011 = checkout (URL based)
                    "payerReference": payer_reference,
                    "callbackURL": callback_url,
                    "amount": f"{amount:.2f}",
                    "currency": "BDT",
                    "intent": "sale",
                    "merchantInvoiceNumber": invoice,
                },
            )
            data = resp.json()
            if data.get("statusCode") != "0000":
                raise BkashError(data.get("statusCode", "?"), data.get("statusMessage", "create failed"))
            return data

    async def execute_payment(self, payment_id: str) -> dict[str, Any]:
        """
        Step 5. This is where money actually moves.
        Returns {'trxID', 'amount', 'transactionStatus', ...}.
        """
        async with httpx.AsyncClient(timeout=60) as client:
            resp = await client.post(
                f"{self.base}/execute",
                headers=await self._headers(client),
                json={"paymentID": payment_id},
            )
            data = resp.json()
            # 2062 = already executed; treat as recoverable, then query status
            if data.get("statusCode") not in ("0000", "2062"):
                raise BkashError(data.get("statusCode", "?"), data.get("statusMessage", "execute failed"))
            return data

    async def query_payment(self, payment_id: str) -> dict[str, Any]:
        """Step 6. Independent verification. Never skip this."""
        async with httpx.AsyncClient(timeout=30) as client:
            resp = await client.post(
                f"{self.base}/payment/status",
                headers=await self._headers(client),
                json={"paymentID": payment_id},
            )
            data = resp.json()
            if data.get("statusCode") != "0000":
                raise BkashError(data.get("statusCode", "?"), data.get("statusMessage", "status query failed"))
            return data

    async def search_transaction(self, trx_id: str) -> dict[str, Any]:
        """
        Look up a TrxID directly. Used to auto-verify the manual
        'customer pasted their TrxID' path so an admin does not have
        to open the bKash app.
        """
        async with httpx.AsyncClient(timeout=30) as client:
            resp = await client.post(
                f"{self.base}/general/searchTransaction",
                headers=await self._headers(client),
                json={"trxID": trx_id},
            )
            return resp.json()

    async def refund(self, *, payment_id: str, trx_id: str, amount: Decimal, reason: str, sku: str) -> dict[str, Any]:
        async with httpx.AsyncClient(timeout=60) as client:
            resp = await client.post(
                f"{self.base}/payment/refund",
                headers=await self._headers(client),
                json={
                    "paymentID": payment_id,
                    "trxID": trx_id,
                    "amount": f"{amount:.2f}",
                    "reason": reason,
                    "sku": sku,
                },
            )
            return resp.json()


bkash = BkashClient()
