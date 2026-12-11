/**
 * Reliance Legal Services — API Layer
 * ═══════════════════════════════════════════════════════════════
 * This is the ONLY file that knows how the frontend talks to a
 * data source. Everything else (documents.js, admin.js) calls
 * `API.something()` and does not care what is behind it.
 *
 * Two adapters implement the same interface:
 *
 *   MockAdapter — browser-only. IndexedDB + localStorage.
 *                 Used for local development and for the
 *                 "test payment" mode before bKash goes live.
 *
 *   HttpAdapter — talks to the real backend (FastAPI, see
 *                 /backend). Enable by setting MODE = 'http'.
 *
 * When the bKash API arrives you change ONE line below. No page,
 * component, or handler needs to be rewritten.
 * ═══════════════════════════════════════════════════════════════
 */

const API = (() => {
  'use strict';

  /* ═══ CONFIGURATION ═══════════════════════════════════════════
     Change MODE to 'http' once the backend is deployed.          */
  const CONFIG = {
    MODE:        'mock',                        // 'mock' | 'http'
    BASE_URL:    'https://api.reliancelegal.bd', // backend origin
    BKASH_MODE:  'sandbox',                      // 'sandbox' | 'live'
    MERCHANT_NO: '+880 1712-032703',
    WHATSAPP:    'https://wa.me/8801712032703',
    EMAIL:       'makreliance@gmail.com',
    CURRENCY:    'BDT',
    /* Payment methods the storefront should offer. Toggle from
       the admin Settings panel; persisted in localStorage.      */
    METHODS: { bkash: true, cash: true, test: true },
  };

  /* Load any admin overrides saved from the Settings panel */
  try {
    const saved = JSON.parse(localStorage.getItem('rls_config') || '{}');
    Object.assign(CONFIG, saved);
  } catch { /* ignore malformed config */ }

  /* ═══ INDEXEDDB — file storage for mock mode ══════════════════
     localStorage caps out around 5 MB and stores strings only.
     IndexedDB holds real Blobs, so uploaded PDFs live here.     */
  const DB = (() => {
    const NAME = 'rls_files', VERSION = 1, STORE = 'documents';
    let _db = null;

    function open() {
      if (_db) return Promise.resolve(_db);
      return new Promise((resolve, reject) => {
        const req = indexedDB.open(NAME, VERSION);
        req.onupgradeneeded = e => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
        };
        req.onsuccess = e => { _db = e.target.result; resolve(_db); };
        req.onerror   = () => reject(req.error);
      });
    }

    async function put(id, blob, meta) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put({ id, blob, meta, storedAt: Date.now() });
        tx.oncomplete = () => resolve(true);
        tx.onerror    = () => reject(tx.error);
      });
    }

    async function get(id) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx  = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror   = () => reject(req.error);
      });
    }

    async function remove(id) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).delete(id);
        tx.oncomplete = () => resolve(true);
        tx.onerror    = () => reject(tx.error);
      });
    }

    return { put, get, remove };
  })();

  /* ═══ SHARED HELPERS ══════════════════════════════════════════ */
  const LS = {
    read(key, fallback) {
      try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
      catch { return fallback; }
    },
    write(key, val) {
      try { localStorage.setItem(key, JSON.stringify(val)); return true; }
      catch { return false; }
    },
  };

  const KEYS = {
    docs:      'rls_documents',
    orders:    'rls_orders',
    entitle:   'rls_entitlements',   // what THIS browser has bought
    settings:  'rls_config',
    audit:     'rls_audit_log',
  };

  async function sha256(str) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  function uid(prefix = 'id') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function orderRef() {
    /* Human-readable, sortable, unique enough for reconciliation */
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    return `RLS-${stamp}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
  }

  function audit(action, detail) {
    const log = LS.read(KEYS.audit, []);
    log.push({ id: uid('ev'), action, detail, at: Date.now() });
    /* Keep the log bounded so it can't fill storage */
    LS.write(KEYS.audit, log.slice(-500));
  }

  /* ═══ MOCK ADAPTER ════════════════════════════════════════════
     Everything runs in the browser. Good for development and for
     demonstrating the full flow to the client before the backend
     exists. NOT a security boundary — see ARCHITECTURE.md.      */
  const MockAdapter = {
    name: 'mock',

    /* ── Documents ── */
    async listDocuments({ includeUnpublished = false } = {}) {
      const docs = LS.read(KEYS.docs, []);
      return includeUnpublished ? docs : docs.filter(d => d.published);
    },

    async getDocument(id) {
      return LS.read(KEYS.docs, []).find(d => d.id === id) || null;
    },

    async saveDocument(doc, file) {
      const docs = LS.read(KEYS.docs, []);
      const now  = Date.now();
      const rec  = {
        ...doc,
        id:        doc.id || uid('doc'),
        updatedAt: now,
        createdAt: doc.createdAt || now,
      };

      /* Store the uploaded file in IndexedDB, keep only metadata in the record */
      if (file instanceof File || file instanceof Blob) {
        await DB.put(rec.id, file, { name: file.name, size: file.size, type: file.type });
        rec.fileSource = 'upload';
        rec.fileName   = file.name;
        rec.fileSize   = file.size;
        rec.fileMime   = file.type;
        rec.downloadUrl = '';
      }

      const idx = docs.findIndex(d => d.id === rec.id);
      idx >= 0 ? (docs[idx] = rec) : docs.push(rec);
      LS.write(KEYS.docs, docs);
      audit('document.save', { id: rec.id, title: rec.title });
      return rec;
    },

    async deleteDocument(id) {
      const docs = LS.read(KEYS.docs, []).filter(d => d.id !== id);
      LS.write(KEYS.docs, docs);
      await DB.remove(id).catch(() => {});
      audit('document.delete', { id });
      return true;
    },

    /* ── Orders / payment ── */
    async createOrder({ docId, method, customer }) {
      const doc = await this.getDocument(docId);
      if (!doc) throw new Error('Document not found');

      const order = {
        id:        uid('ord'),
        ref:       orderRef(),
        docId,
        docTitle:  doc.title,
        amount:    doc.price,
        currency:  CONFIG.CURRENCY,
        method,                          // 'bkash' | 'cash' | 'test'
        status:    'pending',            // pending | paid | failed | refunded
        customer:  customer || {},
        createdAt: Date.now(),
      };

      const orders = LS.read(KEYS.orders, []);
      orders.push(order);
      LS.write(KEYS.orders, orders);
      audit('order.create', { ref: order.ref, method, amount: order.amount });
      return order;
    },

    /**
     * Test payment. Simulates the full bKash round trip with a
     * deliberate delay so the loading states get exercised.
     * Only available while CONFIG.METHODS.test is true.
     */
    async executeTestPayment(orderId) {
      await new Promise(r => setTimeout(r, 1400));
      const orders = LS.read(KEYS.orders, []);
      const order  = orders.find(o => o.id === orderId);
      if (!order) throw new Error('Order not found');

      order.status      = 'paid';
      order.paidAt      = Date.now();
      order.trxId       = 'TEST' + Math.random().toString(36).slice(2, 10).toUpperCase();
      order.isTest      = true;
      LS.write(KEYS.orders, orders);

      await this.grantEntitlement(order.docId, order.ref);
      audit('payment.test', { ref: order.ref, trxId: order.trxId });
      return order;
    },

    /**
     * In mock mode there is no real bKash. Return the manual
     * instruction payload so the UI can show payment details.
     */
    async createBkashPayment(orderId) {
      const order = LS.read(KEYS.orders, []).find(o => o.id === orderId);
      if (!order) throw new Error('Order not found');
      return {
        mode:        'manual',
        merchantNo:  CONFIG.MERCHANT_NO,
        amount:      order.amount,
        reference:   order.ref,
        whatsapp:    CONFIG.WHATSAPP,
        email:       CONFIG.EMAIL,
      };
    },

    /** Buyer submits their bKash TrxID for manual verification */
    async submitTrxId(orderId, { trxId, senderNumber }) {
      const orders = LS.read(KEYS.orders, []);
      const order  = orders.find(o => o.id === orderId);
      if (!order) throw new Error('Order not found');
      order.trxId          = trxId;
      order.senderNumber   = senderNumber;
      order.status         = 'awaiting_verification';
      order.submittedAt    = Date.now();
      LS.write(KEYS.orders, orders);
      audit('order.trx_submitted', { ref: order.ref, trxId });
      return order;
    },

    async listOrders() { return LS.read(KEYS.orders, []); },

    async updateOrderStatus(orderId, status, note) {
      const orders = LS.read(KEYS.orders, []);
      const order  = orders.find(o => o.id === orderId);
      if (!order) throw new Error('Order not found');
      order.status     = status;
      order.note       = note || order.note;
      order.reviewedAt = Date.now();
      LS.write(KEYS.orders, orders);

      if (status === 'paid') await this.grantEntitlement(order.docId, order.ref);
      audit('order.status', { ref: order.ref, status });
      return order;
    },

    /* ── Entitlements (what this browser may download) ── */
    async grantEntitlement(docId, orderRefValue) {
      const ent = LS.read(KEYS.entitle, {});
      ent[docId] = { grantedAt: Date.now(), ref: orderRefValue };
      LS.write(KEYS.entitle, ent);
      return true;
    },

    async listEntitlements() { return LS.read(KEYS.entitle, {}); },

    async hasEntitlement(docId) {
      const ent = LS.read(KEYS.entitle, {});
      return !!ent[docId];
    },

    /**
     * Returns a URL the browser can navigate to. In mock mode this
     * is either the admin-supplied external link or a temporary
     * object URL built from the IndexedDB blob.
     */
    async getDownloadUrl(docId) {
      if (!(await this.hasEntitlement(docId))) throw new Error('Not entitled to this document');
      const doc = await this.getDocument(docId);
      if (!doc) throw new Error('Document not found');

      if (doc.fileSource === 'upload') {
        const rec = await DB.get(docId);
        if (!rec?.blob) throw new Error('File missing from local storage');
        return { url: URL.createObjectURL(rec.blob), filename: doc.fileName || `${doc.title}.pdf`, revoke: true };
      }
      if (doc.downloadUrl) return { url: doc.downloadUrl, filename: '', revoke: false };
      throw new Error('No file attached to this document');
    },

    /* ── Settings ── */
    async getSettings() { return { ...CONFIG }; },
    async saveSettings(patch) {
      Object.assign(CONFIG, patch);
      LS.write(KEYS.settings, patch);
      audit('settings.update', Object.keys(patch));
      return { ...CONFIG };
    },

    async getAuditLog() { return LS.read(KEYS.audit, []); },
  };

  /* ═══ HTTP ADAPTER ════════════════════════════════════════════
     Mirrors MockAdapter exactly. Once the FastAPI backend from
     /backend is deployed, flip CONFIG.MODE to 'http'.           */
  const HttpAdapter = {
    name: 'http',

    async _fetch(path, options = {}) {
      const res = await fetch(`${CONFIG.BASE_URL}${path}`, {
        credentials: 'include',            // httpOnly session cookie
        headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
        ...options,
      });
      if (res.status === 401) { window.location.href = '/admin.html'; throw new Error('Unauthorized'); }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail || `Request failed (${res.status})`);
      }
      return res.status === 204 ? null : res.json();
    },

    listDocuments({ includeUnpublished = false } = {}) {
      return this._fetch(`/api/documents?all=${includeUnpublished}`);
    },
    getDocument(id) { return this._fetch(`/api/documents/${id}`); },

    async saveDocument(doc, file) {
      /* Multipart so the file never has to be base64-inflated */
      const fd = new FormData();
      fd.append('payload', JSON.stringify(doc));
      if (file) fd.append('file', file);
      const res = await fetch(`${CONFIG.BASE_URL}/api/admin/documents`, {
        method: doc.id ? 'PUT' : 'POST',
        credentials: 'include',
        body: fd,                          // browser sets the boundary
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || 'Save failed');
      return res.json();
    },

    deleteDocument(id) { return this._fetch(`/api/admin/documents/${id}`, { method: 'DELETE' }); },

    createOrder(payload) {
      return this._fetch('/api/orders', { method: 'POST', body: JSON.stringify(payload) });
    },
    executeTestPayment(orderId) {
      return this._fetch(`/api/orders/${orderId}/pay-test`, { method: 'POST' });
    },
    createBkashPayment(orderId) {
      /* Returns { bkashURL, paymentID } — frontend redirects to bkashURL */
      return this._fetch(`/api/payments/bkash/create`, { method: 'POST', body: JSON.stringify({ orderId }) });
    },
    submitTrxId(orderId, body) {
      return this._fetch(`/api/orders/${orderId}/trx`, { method: 'POST', body: JSON.stringify(body) });
    },
    listOrders() { return this._fetch('/api/admin/orders'); },
    updateOrderStatus(orderId, status, note) {
      return this._fetch(`/api/admin/orders/${orderId}`, { method: 'PATCH', body: JSON.stringify({ status, note }) });
    },

    listEntitlements() { return this._fetch('/api/me/entitlements'); },
    async hasEntitlement(docId) {
      const ent = await this.listEntitlements();
      return !!ent[docId];
    },
    /* Backend returns a short-lived signed URL — the real security model */
    getDownloadUrl(docId) { return this._fetch(`/api/documents/${docId}/download-url`); },

    getSettings() { return this._fetch('/api/admin/settings'); },
    saveSettings(patch) {
      return this._fetch('/api/admin/settings', { method: 'PATCH', body: JSON.stringify(patch) });
    },
    getAuditLog() { return this._fetch('/api/admin/audit'); },
  };

  /* ═══ EXPORT ══════════════════════════════════════════════════ */
  const adapter = CONFIG.MODE === 'http' ? HttpAdapter : MockAdapter;

  return {
    ...adapter,
    CONFIG,
    sha256,
    uid,
    orderRef,
    isMock: () => CONFIG.MODE === 'mock',
    /* Bind `this` correctly for adapter methods that call each other */
    _adapter: adapter,
  };
})();

/* Methods on the adapter reference `this`; rebind after spreading */
Object.keys(API._adapter).forEach(k => {
  if (typeof API[k] === 'function') API[k] = API._adapter[k].bind(API._adapter);
});

window.API = API;
