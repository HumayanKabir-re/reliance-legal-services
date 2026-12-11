"""FastAPI application entrypoint."""
import logging

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .config import settings
from .routers import documents, payments
from .security import limiter

logging.basicConfig(level=logging.INFO)

app = FastAPI(
    title="Reliance Legal Services API",
    version="1.0.0",
    docs_url=None if settings.ENV == "production" else "/docs",
)

# CORS locked to our own origin. Never use "*" with credentials.
app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.SITE_URL],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["Content-Type"],
)
app.add_middleware(SlowAPIMiddleware)
app.state.limiter = limiter

if settings.ENV == "production":
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["api.reliancelegal.bd"])


@app.middleware("http")
async def security_headers(request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    if settings.ENV == "production":
        response.headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains"
    return response


app.include_router(documents.router)
app.include_router(payments.router)


@app.get("/health")
async def health():
    return {"status": "ok", "env": settings.ENV, "bkash": settings.BKASH_MODE}
