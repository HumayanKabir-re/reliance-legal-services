# Reliance Legal Services — Website

Dark luxury law firm website built for GitHub Pages. Static HTML/CSS/JS, no build tools or frameworks required.

---

## Project Structure

```
Reliance Legal Services/
├── index.html              Main firm website
├── documents.html          Public document store
├── admin.html              Admin panel (password-protected)
├── README.md
└── assets/
    ├── css/
    │   └── style.css       All styles (tokens → components → pages → responsive)
    ├── js/
    │   ├── script.js       Main site module (nav, reveal, form)
    │   ├── documents.js    Document store module (catalog, purchase, unlock)
    │   └── admin.js        Admin panel module (auth, CRUD, purchase log)
    ├── data/
    │   └── catalog.js      Public document catalog (no download URLs)
    └── images/
        └── MA_Khalque_Profile.jpeg
```

---

## Design Tokens (style.css)

All design decisions live as CSS custom properties on `:root`:

| Token          | Value     | Use                        |
|----------------|-----------|----------------------------|
| `--ink`        | `#0e0e0e` | Page background            |
| `--coal`       | `#141414` | Section alternates         |
| `--panel`      | `#1a1a1a` | Cards, nav scrolled        |
| `--gold`       | `#c8a96e` | Primary accent             |
| `--ivory`      | `#f2ede4` | Primary text               |
| `--warm`       | `#bdb1a4` | Secondary text             |
| `--nav-height` | `72px`    | Fixed nav offset token     |

---

## JavaScript Architecture

Each page loads exactly one module. All modules follow the Revealing Module Pattern (IIFE):

```
script.js    → RLS      (main site)
documents.js → RLSDocs  (documents page)
admin.js     → RLSAdmin (admin panel)
```

**No inline event handlers** (`onclick`, `onsubmit`) exist in any HTML file. All events are bound in JS via `addEventListener`.

---

## Document Store — How It Works

### Security model

This is a static/GitHub Pages site. True server-side verification is not possible without a backend. The current model uses SHA-256 hashing for access code verification:

```
catalog.js (public)
  └── codeHash: sha256('the-access-code')    ← visible to everyone, useless alone

admin.html (admin browser only)
  ├── code: 'the-access-code'                ← kept private, sent to buyer
  └── downloadUrl: 'https://drive.google.com/...'  ← stored in admin localStorage
```

When a buyer enters a code:
1. The code is hashed with SHA-256 in the browser
2. The hash is compared to `codeHash` in the catalog
3. If matched, the download URL is retrieved from localStorage (set by admin)

### Adding a new document (full workflow)

1. **Host the file** on Google Drive with "Anyone with the link" sharing
2. **Open admin.html** → Documents → Add Document
3. Fill in title, price, description, etc.
4. Enter an access code (e.g. `RLS-CONTRACT-001`)
5. Click **Generate Hash** — copy the hash
6. Paste the hash into `catalog.js` as `codeHash` for that document
7. Enter the Google Drive download URL
8. Click **Export catalog.js** → replace `assets/data/catalog.js` in your repo
9. Push to GitHub

### Handling a purchase

1. Buyer clicks Purchase → sees bKash merchant number and instructions
2. Buyer pays via bKash and contacts you with: bKash number + Transaction ID
3. You verify in your bKash merchant app
4. Open admin.html → Purchase Requests → Approve
5. Send buyer the access code (plain text) via WhatsApp or email
6. Buyer enters code on documents.html → download unlocks

### Future: bKash API integration

When the bKash Payment Gateway API is available, replace the manual flow with:

```js
// In documents.js openPurchaseModal():
// After buyer submits bKash number + transaction ID:
const response = await fetch('/api/verify-bkash', {
  method: 'POST',
  body: JSON.stringify({ txId, bkashNo, docId, amount: doc.price })
});
const { verified, downloadUrl } = await response.json();
if (verified) triggerDownload(docId, downloadUrl);
```

The admin panel and UI require no changes — only the verification mechanism swaps.

---

## Changing the Admin Password

1. Open browser console on any page
2. Run:
   ```js
   (async () => {
     const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('your-password'));
     console.log(Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2,'0')).join(''));
   })()
   ```
3. Copy the output hash
4. In `assets/js/admin.js`, replace the value of `ADMIN_PASSWORD_HASH`
5. Default password is `123456` — **change this before going live**

---

## GitHub Pages Deployment

1. Push the entire project folder to a GitHub repository
2. Settings → Pages → Source: main branch, root `/`
3. The site is live at `https://username.github.io/repo-name/`

No build step, no npm, no Node.js required.

---

## Nav Bug Fixes Applied

| Issue | Old code | Fix |
|---|---|---|
| Nav height clips at intermediate widths | `height: 7.5%` (% of viewport height) | Replaced with `--nav-height: 72px` CSS token |
| "Free Consultation" button breaks layout | `justify-content/align-items` on `<a>` without `display:flex` | Removed; `.btn` base class handles flex layout |
| Nav items wrap before hamburger | Hamburger at `768px` only | Hamburger now triggers at `1024px` |
| Nav link text wraps inside link | No `white-space: nowrap` | Added to all nav links |
| Inline event handlers | `onclick="toggleMenu(this)"` etc. | All removed; bound in `script.js` |
| Specificity fights with `!important` | 10+ `!important` declarations | Eliminated via proper `.btn` base class |

---

© 2025 Reliance Legal Services
