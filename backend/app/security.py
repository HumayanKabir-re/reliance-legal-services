"""
Authentication, authorisation, and input hardening.

Design notes:
  - Argon2id for password hashing. Not SHA-256 — a raw hash of a
    password is crackable at billions of guesses per second.
  - Sessions ride in an httpOnly, Secure, SameSite=Lax cookie so
    JavaScript cannot read the token and XSS cannot steal it.
  - Admin and customer identities are separate types end to end.
"""

from __future__ import annotations

import hashlib
import secrets
from datetime import datetime, timedelta, timezone

import magic
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import Depends, HTTPException, Request, UploadFile
from jose import JWTError, jwt
from slowapi import Limiter
from slowapi.util import get_remote_address
from sqlalchemy.ext.asyncio import AsyncSession

from .config import settings
from .database import get_db
from .models import AdminUser, Customer

# ══ Password hashing ══════════════════════════════════════════════
# Parameters tuned for ~100ms on a small VPS. Raise if hardware allows.
ph = PasswordHasher(time_cost=3, memory_cost=65536, parallelism=4)


def hash_password(plain: str) -> str:
    return ph.hash(plain)


def verify_password(plain: str, hashed: str) -> bool:
    try:
        ph.verify(hashed, plain)
        return True
    except VerifyMismatchError:
        return False


def needs_rehash(hashed: str) -> bool:
    """Transparently upgrade hashes when parameters change."""
    return ph.check_needs_rehash(hashed)


# ══ Sessions ══════════════════════════════════════════════════════
ALGORITHM = "HS256"
CUSTOMER_TTL = timedelta(days=30)
ADMIN_TTL = timedelta(hours=8)  # short — admin sessions are high value


def create_token(subject: str, kind: str, ttl: timedelta) -> str:
    now = datetime.now(timezone.utc)
    return jwt.encode(
        {
            "sub": subject,
            "kind": kind,          # 'customer' | 'admin'
            "iat": now,
            "exp": now + ttl,
            "jti": secrets.token_urlsafe(16),
        },
        settings.SECRET_KEY,
        algorithm=ALGORITHM,
    )


def decode_token(token: str) -> dict:
    try:
        return jwt.decode(token, settings.SECRET_KEY, algorithms=[ALGORITHM])
    except JWTError:
        raise HTTPException(401, "Invalid or expired session")


def set_session_cookie(response, token: str, ttl: timedelta) -> None:
    response.set_cookie(
        key="rls_session",
        value=token,
        max_age=int(ttl.total_seconds()),
        httponly=True,                              # JS cannot read it
        secure=settings.ENV != "development",       # HTTPS only in prod
        samesite="lax",                             # blocks most CSRF
        path="/",
    )


# ══ Dependencies ══════════════════════════════════════════════════
async def current_customer(request: Request, db: AsyncSession = Depends(get_db)) -> Customer:
    token = request.cookies.get("rls_session")
    if not token:
        raise HTTPException(401, "Sign in to continue")

    payload = decode_token(token)
    if payload.get("kind") != "customer":
        raise HTTPException(403, "Wrong credential type")

    customer = await db.get(Customer, payload["sub"])
    if not customer:
        raise HTTPException(401, "Account not found")
    return customer


async def current_admin(request: Request, db: AsyncSession = Depends(get_db)) -> AdminUser:
    token = request.cookies.get("rls_session")
    if not token:
        raise HTTPException(401, "Admin sign-in required")

    payload = decode_token(token)
    # A customer token must never satisfy an admin dependency.
    if payload.get("kind") != "admin":
        raise HTTPException(403, "Administrator access required")

    admin = await db.get(AdminUser, payload["sub"])
    if not admin or not admin.is_active:
        raise HTTPException(403, "Account disabled")
    return admin


# ══ Rate limiting ═════════════════════════════════════════════════
limiter = Limiter(key_func=get_remote_address, storage_uri="redis://localhost:6379")


def rate_limit(spec: str):
    """Usage: dependencies=[Depends(rate_limit('5/minute'))]"""
    return limiter.limit(spec)


# ══ Upload validation ═════════════════════════════════════════════
ALLOWED_MIME = {
    "application/pdf": "pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/msword": "doc",
}
MAX_UPLOAD_BYTES = 25 * 1024 * 1024


async def validate_upload(file: UploadFile) -> tuple[bytes, str, str]:
    """
    Returns (content, extension, sha256).

    Checks the file's MAGIC BYTES, not the filename or the
    Content-Type header — both are attacker-controlled. A file named
    contract.pdf can contain anything at all.
    """
    content = await file.read()

    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, f"File exceeds {MAX_UPLOAD_BYTES // 1024 // 1024} MB")
    if not content:
        raise HTTPException(422, "File is empty")

    detected = magic.from_buffer(content[:2048], mime=True)
    if detected not in ALLOWED_MIME:
        raise HTTPException(415, f"File type '{detected}' is not accepted. Upload a PDF or DOCX.")

    digest = hashlib.sha256(content).hexdigest()
    return content, ALLOWED_MIME[detected], digest


def safe_slug(text: str) -> str:
    """Filesystem- and URL-safe slug. Prevents path traversal in keys."""
    import re
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return slug[:120] or secrets.token_hex(8)
