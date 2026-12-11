"""
Database models.

Note where correctness is enforced by DATABASE CONSTRAINTS rather
than application code. Application checks can be bypassed by a bug
or a race; a unique index cannot.
"""

from __future__ import annotations

import enum
import uuid
from datetime import datetime, timezone

from sqlalchemy import (
    Boolean, CheckConstraint, DateTime, Enum, ForeignKey, Index,
    Integer, Numeric, String, Text, UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def new_uuid() -> str:
    return str(uuid.uuid4())


class Base(DeclarativeBase):
    pass


# ══════════════════════════════════════════════════════════════════
class OrderStatus(str, enum.Enum):
    PENDING = "pending"                              # created, no payment attempted
    AWAITING_GATEWAY = "awaiting_gateway"            # sent to bKash, awaiting execute
    AWAITING_VERIFICATION = "awaiting_verification"  # manual TrxID, needs a human
    PAID = "paid"
    FAILED = "failed"
    REFUNDED = "refunded"
    DISPUTED = "disputed"                            # amount mismatch — investigate


class PaymentMethod(str, enum.Enum):
    BKASH = "bkash"
    BKASH_MANUAL = "bkash_manual"
    CASH = "cash"
    TEST = "test"


# ══════════════════════════════════════════════════════════════════
class Customer(Base):
    __tablename__ = "customers"

    id: Mapped[str] = mapped_column(PGUUID(as_uuid=False), primary_key=True, default=new_uuid)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    phone: Mapped[str | None] = mapped_column(String(20), index=True)
    name: Mapped[str | None] = mapped_column(String(120))
    # Argon2id hash. Never store anything reversible.
    password_hash: Mapped[str | None] = mapped_column(String(255))
    email_verified: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    orders: Mapped[list["Order"]] = relationship(back_populates="customer")


class AdminUser(Base):
    """
    Separate table from Customer on purpose. An admin is not a
    customer with a flag — conflating them is how privilege
    escalation bugs happen.
    """
    __tablename__ = "admin_users"

    id: Mapped[str] = mapped_column(PGUUID(as_uuid=False), primary_key=True, default=new_uuid)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    totp_secret: Mapped[str | None] = mapped_column(String(64))   # 2FA, strongly recommended
    role: Mapped[str] = mapped_column(String(20), default="admin")  # admin | superadmin
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    failed_attempts: Mapped[int] = mapped_column(Integer, default=0)
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


# ══════════════════════════════════════════════════════════════════
class Document(Base):
    __tablename__ = "documents"

    id: Mapped[str] = mapped_column(PGUUID(as_uuid=False), primary_key=True, default=new_uuid)
    slug: Mapped[str] = mapped_column(String(160), unique=True, index=True)
    title: Mapped[str] = mapped_column(String(200))
    description: Mapped[str | None] = mapped_column(Text)
    category: Mapped[str] = mapped_column(String(60), index=True)
    price: Mapped[float] = mapped_column(Numeric(10, 2))
    currency: Mapped[str] = mapped_column(String(3), default="BDT")

    pages: Mapped[int | None] = mapped_column(Integer)
    language: Mapped[str] = mapped_column(String(40), default="English")
    file_type: Mapped[str] = mapped_column(String(10), default="PDF")

    # The object key in S3. NEVER a public URL — downloads are always
    # served through a short-lived signed URL generated per request.
    storage_key: Mapped[str] = mapped_column(String(500))
    file_size: Mapped[int | None] = mapped_column(Integer)
    file_sha256: Mapped[str | None] = mapped_column(String(64))  # integrity check

    # A free preview (watermarked first page) drives conversion.
    preview_key: Mapped[str | None] = mapped_column(String(500))

    published: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    version: Mapped[int] = mapped_column(Integer, default=1)
    download_count: Mapped[int] = mapped_column(Integer, default=0)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)

    __table_args__ = (
        CheckConstraint("price >= 0", name="ck_price_non_negative"),
        # A published document must have a file. Enforced by the
        # database, so no admin bug can put a broken listing live.
        CheckConstraint(
            "NOT published OR (storage_key IS NOT NULL AND storage_key <> '')",
            name="ck_published_requires_file",
        ),
        Index("ix_documents_published_category", "published", "category"),
    )


# ══════════════════════════════════════════════════════════════════
class Order(Base):
    __tablename__ = "orders"

    id: Mapped[str] = mapped_column(PGUUID(as_uuid=False), primary_key=True, default=new_uuid)
    reference: Mapped[str] = mapped_column(String(40), unique=True, index=True)

    customer_id: Mapped[str] = mapped_column(ForeignKey("customers.id"), index=True)
    document_id: Mapped[str] = mapped_column(ForeignKey("documents.id"), index=True)

    amount: Mapped[float] = mapped_column(Numeric(10, 2))
    currency: Mapped[str] = mapped_column(String(3), default="BDT")
    method: Mapped[PaymentMethod] = mapped_column(Enum(PaymentMethod))
    status: Mapped[OrderStatus] = mapped_column(Enum(OrderStatus), default=OrderStatus.PENDING, index=True)

    gateway_payment_id: Mapped[str | None] = mapped_column(String(100), index=True)
    gateway_trx_id: Mapped[str | None] = mapped_column(String(100))
    sender_number: Mapped[str | None] = mapped_column(String(20))

    verification_note: Mapped[str | None] = mapped_column(Text)
    failure_reason: Mapped[str | None] = mapped_column(Text)
    reviewed_by: Mapped[str | None] = mapped_column(ForeignKey("admin_users.id"))

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    customer: Mapped["Customer"] = relationship(back_populates="orders")

    __table_args__ = (
        # A bKash TrxID can be claimed exactly once across the whole
        # system. This is the constraint that makes receipt-sharing
        # fraud impossible rather than merely unlikely.
        UniqueConstraint("gateway_trx_id", name="uq_orders_trx_id"),
        CheckConstraint("amount >= 0", name="ck_order_amount_non_negative"),
        Index("ix_orders_status_created", "status", "created_at"),
    )


class Entitlement(Base):
    """
    The record that says "this customer may download this document."
    Separate from Order so that a refund can revoke access without
    destroying the financial record.
    """
    __tablename__ = "entitlements"

    id: Mapped[str] = mapped_column(PGUUID(as_uuid=False), primary_key=True, default=new_uuid)
    customer_id: Mapped[str] = mapped_column(ForeignKey("customers.id"), index=True)
    document_id: Mapped[str] = mapped_column(ForeignKey("documents.id"), index=True)
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id"))

    revoked: Mapped[bool] = mapped_column(Boolean, default=False)
    download_count: Mapped[int] = mapped_column(Integer, default=0)
    last_downloaded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    granted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    __table_args__ = (
        # One entitlement per customer per document. Makes the
        # grant operation idempotent at the database level, so a
        # replayed webhook cannot create duplicates.
        UniqueConstraint("customer_id", "document_id", name="uq_entitlement_customer_document"),
    )


class DownloadLog(Base):
    """Every download, recorded. Needed for abuse detection and disputes."""
    __tablename__ = "download_logs"

    id: Mapped[str] = mapped_column(PGUUID(as_uuid=False), primary_key=True, default=new_uuid)
    entitlement_id: Mapped[str] = mapped_column(ForeignKey("entitlements.id"), index=True)
    ip_address: Mapped[str | None] = mapped_column(String(45))
    user_agent: Mapped[str | None] = mapped_column(String(300))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)


class AuditLog(Base):
    """
    Append-only record of every consequential action. Never expose a
    delete endpoint for this table.
    """
    __tablename__ = "audit_logs"

    id: Mapped[str] = mapped_column(PGUUID(as_uuid=False), primary_key=True, default=new_uuid)
    actor_id: Mapped[str | None] = mapped_column(String(64))
    actor_type: Mapped[str] = mapped_column(String(20), default="system")  # system | admin | customer
    action: Mapped[str] = mapped_column(String(60), index=True)
    subject: Mapped[str | None] = mapped_column(String(120))
    detail: Mapped[str | None] = mapped_column(Text)
    ip_address: Mapped[str | None] = mapped_column(String(45))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
