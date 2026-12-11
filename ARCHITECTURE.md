# Reliance Legal Services — Architecture

This document answers the design questions raised in review and sets out the
plan for taking the document store from a demo to something that can accept
real money.

---

## 1. The honest assessment

**The current site cannot securely sell anything.** Not because of a bug — because
of where it runs. GitHub Pages serves static files. There is no server, so:

- Every line of JavaScript is readable and editable by any visitor.
- The admin password check runs in the visitor's browser. Anyone can open the
  console, call `showApp()`, and be an admin.
- Access codes, hashes, and download links all live in files the buyer already has.
- `localStorage` is per-browser. A buyer on their phone cannot see a purchase
  made on their laptop, and the admin sees nothing a customer does.

The previous SHA-256 access-code scheme was **obfuscation, not security**. It
raises the effort required from *zero* to *about ninety seconds*. That is a
reasonable choice for a demo and an unreasonable one for a storefront.

Everything in Sections 4–9 exists to fix that properly.

---

## 2. What was fixed in this release

| # | Issue | Cause | Fix |
|---|---|---|---|
| 1 | "Free Consultation" text unreadable | `.nav-links a` (specificity 0-1-1) overrode `.nav-cta` (0-1-0), so the button inherited grey `--warm` | Selector changed to `.nav-links a:not(.btn)`; the CTA now sets its own colour with nothing competing |
| 1b | Wrong item highlighted | Free Consultation was the button | **Documents** is now the gold CTA; Free Consultation is a plain link |
| 2 | Type sizes too far apart | Scale ran 0.60rem → 3.00rem (5.0× spread) | New token scale runs 0.82rem → 2.60rem (3.2×). Small text up, display text down |
| 3 | Cancel button did nothing | JS bound only `querySelector('.modal-close')`, which matched the header ✕ and never the footer button | All dismissal elements use `[data-close-modal]`; every one is bound |
| 3b | Cancel overlapped Save | Footer was in the scroll flow | Modal is now a flex column — fixed header, scrolling body, pinned footer bar, right-aligned with a gap |
| 4 | No upload, weak validation | No file input existed; missing URL was reported *after* saving | Drag-and-drop upload (IndexedDB in demo, S3 in production) or external link. Save is blocked until one is present |
| 5 | Elements escaped the viewport | Fixed `min-width` values wider than a phone: `.docs-grid` 300px, `.testi-card` 360px | All grids use `minmax(min(Xpx, 100%), 1fr)`; cards use `width: min(360px, 84vw)` |

### On `export catalog.js`

It generated a JavaScript file you had to download and manually commit to the
repo, because a static site has no database. It was a workaround for a missing
backend, it silently dropped fields, and it created two sources of truth. **It
has been removed.** With a backend, documents live in Postgres and appear
instantly.

---

## 3. Why so much logic was in JavaScript

Because there was nowhere else to put it. That is the correct read of the
problem, and it points at the real answer: **JavaScript in the browser is a
rendering layer, never a trust boundary.**

The rule is simple. Anything that decides *who may have what* runs on a server.
Anything that decides *how it looks* runs in the browser.

| Concern | Where it belongs | Why |
|---|---|---|
| Price of a document | Server | A browser value can be edited before submission |
| Whether a payment succeeded | Server, verified against bKash | The callback URL is forgeable |
| Whether this person may download | Server | The only copy of the truth |
| File storage | Private object storage | A public URL is public forever |
| Admin authentication | Server + 2FA | A client-side check is theatre |
| Search, filtering, animation | Browser | Nothing is at stake |

This release restructures the frontend so that boundary is already drawn.
`assets/js/api.js` is the single point of contact with data. Today it points at
a browser-only mock. Change `MODE: 'mock'` to `MODE: 'http'` and every call goes
to the real backend instead. No page or component changes.

---

## 4. Recommended stack

You are a Python engineer, so Python is the right answer for you specifically —
the best stack is the one you can debug at 2 a.m.

| Layer | Choice | Reasoning |
|---|---|---|
| API | **FastAPI** (Python 3.12) | Async, typed, auto-generated OpenAPI docs. Django is heavier than this needs |
| Database | **PostgreSQL 16** | Real constraints and transactions. Money requires both |
| ORM / migrations | SQLAlchemy 2.0 + Alembic | Schema changes stay reviewable |
| File storage | **S3-compatible** — Backblaze B2 or DigitalOcean Spaces | Private bucket, signed URLs. B2 is the cheapest that works from Bangladesh |
| Cache / rate limit | Redis | Token caching and per-IP limits |
| Frontend | **Keep the current static HTML/CSS/JS** | It works, it is fast, it is your design. React would add a build step and solve nothing you have |
| Hosting (API) | A VPS in Singapore — Hetzner, DigitalOcean | Lowest latency to Dhaka; ~$6/month |
| Hosting (site) | Keep GitHub Pages, or Cloudflare Pages | Static assets can stay where they are |
| Email | Resend or Amazon SES | Receipts and download links |

**What not to build:** a separate mobile app, a microservice split, Kubernetes,
GraphQL, or a custom payment abstraction over multiple gateways. This is one
firm selling a handful of documents. A single FastAPI process and one Postgres
database will handle thousands of orders a day.

---

## 5. bKash integration — what it actually requires

### Before you write code

1. **A bKash merchant account** — corporate, with trade licence and TIN. A personal
   account cannot use the API.
2. **Apply for Tokenized Checkout (PGW)** through bKash merchant onboarding. You
   receive `app_key`, `app_secret`, `username`, `password` for sandbox first,
   then production after review.
3. **A registered domain with HTTPS.** bKash will not whitelist a
   `github.io` URL as a callback.
4. **Callback and webhook URLs** registered with bKash and reachable publicly.

### The flow

```
  Browser                Your API                 bKash
     │                       │                       │
     │  POST /orders         │                       │
     ├──────────────────────>│  create order         │
     │                       │  (price from DB)      │
     │  POST /bkash/create   │                       │
     ├──────────────────────>├──── grant token ─────>│
     │                       ├──── /create ─────────>│
     │  { bkashURL }         │<─── paymentID ────────┤
     │<──────────────────────┤                       │
     │                                               │
     │────────── redirect, user authorises ─────────>│
     │                                               │
     │  GET /bkash/callback?paymentID=..             │
     ├──────────────────────>│                       │
     │                       ├──── /execute ────────>│  ← money moves
     │                       ├──── /payment/status ─>│  ← verify independently
     │                       │  amount == order?     │
     │                       │  grant entitlement    │
     │  redirect to success  │                       │
     │<──────────────────────┤                       │
```

### The three rules that matter

**Never trust the callback.** It is a browser redirect. Anyone can type
`/callback?paymentID=X&status=success` into the address bar. It is a *hint* that
you should go and verify something, nothing more.

**Always call `/payment/status` after `/execute`.** Independent confirmation from
bKash, and the only place you learn the real settled amount.

**Always compare the amount.** If bKash says ৳100 and the order says ৳2,500, mark
it `disputed` and stop. Do not grant access and sort it out later.

Implemented in `backend/app/routers/payments.py` and `backend/app/bkash.py`.

### Idempotency

A customer will refresh the callback page. A webhook will fire twice. Both must
be harmless:

- `orders.gateway_trx_id` has a **unique constraint** — a TrxID can be claimed once, ever.
- `entitlements` has **unique (customer_id, document_id)** — granting twice is a no-op.
- The callback returns early if the order is already `paid`.

These are database constraints, not `if` statements, because application checks
lose races and constraints do not.

### Test payment mode

Already built. `POST /api/orders/{id}/pay-test` simulates the full round trip
with a realistic delay and grants entitlement, so you can prove the checkout,
verification, and download all work before a single taka moves. Toggle it in
Admin → Settings.

**It must be switched off before launch.** The admin panel warns about this, and
in production the endpoint returns 404 unless `ENV != "production"`.

### Cash payments

An order with `method=cash` and status `pending`. The buyer gets a reference,
pays at the chamber, and an admin marks it paid — same entitlement grant, same
audit trail. The only difference is that a human is the payment gateway.

---

## 6. Security checklist

**Authentication**
- Argon2id password hashing, never a bare SHA-256
- Admin sessions 8 hours, customer sessions 30 days
- httpOnly + Secure + SameSite=Lax cookies, so XSS cannot steal a session
- TOTP two-factor for admin accounts
- Account lockout after 5 failed attempts
- Separate `admin_users` and `customers` tables — an admin is not a customer with a flag

**Payments**
- Amount always read from the database, never the request
- Server-to-server verification on every transaction
- Unique constraint on TrxID prevents receipt reuse
- Every state change written to an append-only audit log

**Files**
- Private bucket. No object is ever publicly readable
- Signed URLs valid for 5 minutes, generated per request
- Magic-byte type checking on upload — filenames and Content-Type headers lie
- SHA-256 stored per file to detect corruption or tampering
- Per-entitlement download counter to catch credential sharing

**Transport and headers**
- HTTPS only, HSTS enabled
- Content-Security-Policy to blunt XSS
- CORS locked to your own origin, not `*`

**Application**
- Rate limits: 5/min on login, 10/min on payment creation, 20/hour on downloads
- Parameterised queries throughout — SQLAlchemy handles this
- All user content HTML-escaped before rendering
- Secrets in environment variables; `.env` is git-ignored

**Operations**
- Nightly encrypted Postgres backups, restore tested quarterly
- Object storage versioning on, so a bad overwrite is recoverable
- Structured logs with no card data or passwords
- Uptime monitoring on the payment callback endpoint specifically

---

## 7. What the admin dashboard should and should not have

**Should have**
- Revenue: today, this week, this month, with the trend
- Orders needing action, at the top, as the default view
- Full order list with search by reference, TrxID, or phone
- Document CRUD with upload, pricing, and publish toggle
- Refund with a reason, which revokes the entitlement
- Audit log, read-only
- Settings: payment methods, contact details, merchant number
- Failed payment list — these are lost sales worth chasing

**Should not have**
- A live-updating revenue ticker. Nobody watches it; it just costs queries
- Charts of vanity metrics that never change a decision
- Bulk delete. Documents are archived, not deleted
- Free-text SQL or a "run query" box
- Anything that displays full customer payment details
- A second admin panel for mobile — make the one you have responsive

The guiding question for any dashboard element: *what decision does this change?*
If the answer is none, it is decoration.

---

## 8. What a professional legal document store has that this does not

**Legal and compliance**
- A refund policy stated before purchase, not after
- Terms of sale for digital goods
- An explicit disclaimer that a template is not legal advice and creates no
  attorney–client relationship — this protects the firm
- Bangladesh Bar Council advertising rules constrain how a firm may promote
  itself. Have the firm confirm what the site may claim
- VAT handling. Digital goods sold in Bangladesh attract VAT; the invoice
  should show it
- Privacy policy covering what customer data is kept and for how long

**Commerce**
- Customer accounts, so a purchase survives clearing cookies or changing device
- Emailed receipt with an invoice number
- A free watermarked preview of the first page — the strongest conversion lever
  a document store has
- A cart, if buying three documents at once is realistic
- Document versioning, so buyers of v1 can be notified when the law changes
- Bundles, which raise average order value more than discounts do

**Trust**
- The drafting attorney named on each document
- "Last reviewed" date, which matters enormously for legal templates
- Sample or table of contents visible before purchase
- A visible, real support channel

**Operations**
- Order confirmation and download emails
- A record of which template version a customer received, for when they call in
  two years

**Currently missing from this build:** customer accounts, email, previews,
invoices, refund policy, VAT, and versioning. Accounts and email are the two
that should come first — everything else depends on knowing who the buyer is.

---

## 9. Delivery plan

**Phase 1 — Frontend fixes** ✅ *this release*
Contrast, type scale, modal, upload UI, validation, mobile overflow. Test payment
mode. API abstraction layer in place.

**Phase 2 — Backend, 1–2 weeks**
FastAPI + Postgres, customer accounts, S3 storage, signed downloads, admin auth
with 2FA, email receipts. Flip `api.js` to `MODE: 'http'`. Test payments still
work, now server-side.

**Phase 3 — bKash sandbox, 1 week**
Merchant onboarding, sandbox credentials, full create/execute/verify flow, webhook
handling, reconciliation report.

**Phase 4 — Production, 1 week**
Live credentials, small real transactions, refund policy and terms published,
monitoring and backups, test mode disabled.

**Phase 5 — Commercial polish, ongoing**
Previews, invoices, bundles, versioning, VAT.

---

## 10. Running the backend

```bash
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env          # fill in your values
alembic upgrade head
uvicorn app.main:app --reload
```

Then in `assets/js/api.js`:

```js
MODE: 'http',
BASE_URL: 'https://api.reliancelegal.bd',
```

Nothing else in the frontend changes.
