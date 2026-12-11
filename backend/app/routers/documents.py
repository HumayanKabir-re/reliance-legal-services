"""
Document listing and download.

The download endpoint is the security boundary. Files live in a
PRIVATE bucket. Nobody ever receives a permanent URL — every
download is a fresh, short-lived, single-purpose signed link tied
to a verified entitlement.
"""

from __future__ import annotations

from datetime import datetime, timezone

import boto3
from botocore.client import Config
from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..database import get_db
from ..models import AuditLog, Document, DownloadLog, Entitlement
from ..security import current_customer, rate_limit

router = APIRouter(prefix="/api/documents", tags=["documents"])

s3 = boto3.client(
    "s3",
    endpoint_url=settings.S3_ENDPOINT,
    aws_access_key_id=settings.S3_ACCESS_KEY,
    aws_secret_access_key=settings.S3_SECRET_KEY,
    config=Config(signature_version="s3v4"),
)


@router.get("")
async def list_documents(db: AsyncSession = Depends(get_db)):
    """
    Public catalog. Returns ONLY what a browser needs to render a
    card — never storage_key, never anything that hints at the file
    location.
    """
    rows = await db.scalars(
        select(Document).where(Document.published.is_(True)).order_by(Document.created_at.desc())
    )
    return [
        {
            "id": d.id,
            "slug": d.slug,
            "title": d.title,
            "description": d.description,
            "category": d.category,
            "price": float(d.price),
            "currency": d.currency,
            "pages": d.pages,
            "language": d.language,
            "fileType": d.file_type,
            "hasPreview": bool(d.preview_key),
        }
        for d in rows
    ]


@router.get("/{doc_id}/preview")
async def get_preview(doc_id: str, db: AsyncSession = Depends(get_db)):
    """
    Watermarked first page, free to anyone. Sells the document far
    better than a description does, and costs nothing to give away.
    """
    doc = await db.get(Document, doc_id)
    if not doc or not doc.published or not doc.preview_key:
        raise HTTPException(404, "No preview available")

    url = s3.generate_presigned_url(
        "get_object",
        Params={"Bucket": settings.S3_BUCKET, "Key": doc.preview_key},
        ExpiresIn=600,
    )
    return {"url": url}


@router.get("/{doc_id}/download-url", dependencies=[Depends(rate_limit("20/hour"))])
async def get_download_url(
    doc_id: str,
    request: Request,
    db: AsyncSession = Depends(get_db),
    customer=Depends(current_customer),
):
    """
    Issues a signed URL valid for a few minutes.

    Why this design rather than storing a Google Drive link:
      - The link cannot be shared usefully; it expires.
      - Access is checked against the database on every request, so
        a refund revokes access immediately.
      - Every download is logged and attributable.
      - The bucket itself stays private, so nothing is reachable by
        guessing a URL.
    """
    entitlement = await db.scalar(
        select(Entitlement).where(
            Entitlement.customer_id == customer.id,
            Entitlement.document_id == doc_id,
            Entitlement.revoked.is_(False),
        )
    )
    if not entitlement:
        # Deliberately vague: do not confirm whether the document
        # exists to someone who has not bought it.
        raise HTTPException(403, "You do not have access to this document")

    doc = await db.get(Document, doc_id)
    if not doc or not doc.storage_key:
        raise HTTPException(404, "Document unavailable")

    # Soft abuse ceiling. A legitimate buyer never needs 25 downloads;
    # a leaked account does.
    if entitlement.download_count >= 25:
        raise HTTPException(429, "Download limit reached. Please contact us.")

    url = s3.generate_presigned_url(
        "get_object",
        Params={
            "Bucket": settings.S3_BUCKET,
            "Key": doc.storage_key,
            # Forces a download with a clean filename instead of
            # exposing the internal storage key.
            "ResponseContentDisposition": f'attachment; filename="{doc.slug}.{doc.file_type.lower()}"',
        },
        ExpiresIn=settings.SIGNED_URL_TTL,
    )

    entitlement.download_count += 1
    entitlement.last_downloaded_at = datetime.now(timezone.utc)
    doc.download_count += 1

    db.add(DownloadLog(
        entitlement_id=entitlement.id,
        ip_address=request.client.host if request.client else None,
        user_agent=(request.headers.get("user-agent") or "")[:300],
    ))
    db.add(AuditLog(
        actor_id=customer.id, actor_type="customer",
        action="document.download", subject=doc.slug,
    ))
    await db.commit()

    return {"url": url, "expiresIn": settings.SIGNED_URL_TTL, "filename": f"{doc.slug}.{doc.file_type.lower()}"}
