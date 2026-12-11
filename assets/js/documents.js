/**
 * Reliance Legal Services — Document Store
 * All data access goes through API (assets/js/api.js).
 */

const RLSDocs = (() => {
  'use strict';

  const CATEGORIES = ['All', 'Corporate Law', 'Real Estate', 'Civil Law', 'Employment Law', 'Litigation', 'Family Law'];

  const state = {
    docs: [], filtered: [], entitlements: {},
    category: 'All', query: '',
    activeDoc: null, activeOrder: null,
  };

  const $  = id  => document.getElementById(id);
  const $$ = sel => Array.from(document.querySelectorAll(sel));

  /* ═══ RENDER ══════════════════════════════════════════════════ */
  function applyFilters() {
    let items = state.docs;
    if (state.category !== 'All') items = items.filter(d => d.category === state.category);
    if (state.query) {
      const q = state.query.toLowerCase();
      items = items.filter(d =>
        (d.title || '').toLowerCase().includes(q) ||
        (d.description || '').toLowerCase().includes(q) ||
        (d.category || '').toLowerCase().includes(q));
    }
    state.filtered = items;
    renderGrid();
  }

  function renderGrid() {
    const grid = $('docs-grid');
    if (!grid) return;

    if (!state.docs.length) {
      grid.innerHTML = `
        <div class="docs-empty">
          <div class="docs-empty-icon">📁</div>
          <p class="docs-empty-text">No documents are available yet. Please check back soon.</p>
        </div>`;
      return;
    }
    if (!state.filtered.length) {
      grid.innerHTML = `
        <div class="docs-empty">
          <div class="docs-empty-icon">🔍</div>
          <p class="docs-empty-text">No documents match your search.</p>
        </div>`;
      return;
    }

    grid.innerHTML = state.filtered.map(card).join('');
    grid.querySelectorAll('[data-buy]').forEach(b => b.addEventListener('click', () => openCheckout(b.dataset.buy)));
    grid.querySelectorAll('[data-get]').forEach(b => b.addEventListener('click', () => download(b.dataset.get)));
  }

  function card(doc) {
    const owned = !!state.entitlements[doc.id];
    return `
      <article class="doc-card">
        <div class="doc-card-header">
          <div class="doc-card-meta">
            <span class="badge badge-gold">${esc(doc.category || 'General')}</span>
            <span class="doc-card-type ${(doc.fileType || 'pdf').toLowerCase()}">${esc(doc.fileType || 'PDF')}</span>
          </div>
          ${owned ? '<span class="badge badge-success">✓ Owned</span>' : ''}
        </div>
        <div class="doc-card-body">
          <h3 class="doc-card-title">${esc(doc.title)}</h3>
          <p class="doc-card-desc">${esc(doc.description || '')}</p>
        </div>
        <div class="doc-card-specs">
          ${doc.pages ? `<div class="doc-spec"><strong>${doc.pages}</strong>Pages</div>` : ''}
          <div class="doc-spec"><strong>${esc(doc.language || 'English')}</strong>Language</div>
          <div class="doc-spec"><strong>${esc(doc.fileType || 'PDF')}</strong>Format</div>
        </div>
        <div class="doc-card-footer">
          <div class="doc-price">৳${(doc.price || 0).toLocaleString()} <span>BDT</span></div>
          <div class="doc-actions">
            ${owned
              ? `<button class="btn btn-primary btn-sm" data-get="${doc.id}">↓ Download</button>`
              : `<button class="btn btn-primary btn-sm" data-buy="${doc.id}">Buy now</button>`}
          </div>
        </div>
      </article>`;
  }

  /* ═══ CHECKOUT ════════════════════════════════════════════════ */
  async function openCheckout(docId) {
    const doc = state.docs.find(d => d.id === docId);
    if (!doc) return;
    state.activeDoc = doc;

    const m = API.CONFIG.METHODS || {};
    const methods = [
      m.bkash && { id: 'bkash', icon: '📱', title: 'bKash', desc: 'Send money, then submit your transaction ID for verification.' },
      m.cash  && { id: 'cash',  icon: '💵', title: 'Cash at chamber', desc: 'Pay in person at our Shahbagh office during opening hours.' },
      m.test  && { id: 'test',  icon: '🧪', title: 'Test payment', desc: 'Simulated transaction for checking the flow. No money is taken.', tone: 'info' },
    ].filter(Boolean);

    $('checkout-title').textContent = 'Checkout';
    $('checkout-body').innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:baseline;gap:1rem;padding-bottom:1.15rem;margin-bottom:1.35rem;border-bottom:1px solid var(--border);flex-wrap:wrap;">
        <strong style="font-family:var(--font-serif);font-size:var(--fs-lg);font-weight:500;">${esc(doc.title)}</strong>
        <span class="doc-price">৳${(doc.price || 0).toLocaleString()}</span>
      </div>
      <p class="field-label" style="margin-bottom:0.8rem;">Choose how to pay</p>
      <div class="stack gap-sm">
        ${methods.map(x => `
          <button type="button" class="dropzone" data-method="${x.id}"
                  style="text-align:left;padding:1.05rem 1.15rem;display:flex;gap:0.9rem;align-items:flex-start;">
            <span style="font-size:1.3rem;flex-shrink:0;">${x.icon}</span>
            <span>
              <span style="display:block;font-size:var(--fs-base);color:var(--ivory);font-weight:500;">${x.title}</span>
              <span style="display:block;font-size:var(--fs-sm);color:var(--warm);line-height:1.5;margin-top:0.15rem;">${x.desc}</span>
            </span>
          </button>`).join('')}
      </div>
      ${!methods.length ? '<div class="status-msg status-msg--warning"><div>No payment methods are currently enabled.</div></div>' : ''}`;

    $('checkout-body').querySelectorAll('[data-method]').forEach(b =>
      b.addEventListener('click', () => startPayment(doc, b.dataset.method)));

    openModal($('checkout-modal'));
  }

  async function startPayment(doc, method) {
    const order = await API.createOrder({ docId: doc.id, method });
    state.activeOrder = order;
    ({ test: testPay, bkash: bkashPay, cash: cashPay }[method])(doc, order);
  }

  /* ── Test payment ── */
  async function testPay(doc, order) {
    $('checkout-body').innerHTML = `
      <div style="text-align:center;padding:2.5rem 1rem;">
        <div class="spinner" style="width:32px;height:32px;border-width:3px;color:var(--gold);margin:0 auto 1.25rem;"></div>
        <p style="color:var(--warm);">Processing test payment…</p>
        <p style="color:var(--muted);font-size:var(--fs-sm);margin-top:0.4rem;">Ref ${esc(order.ref)}</p>
      </div>`;

    try {
      const done = await API.executeTestPayment(order.id);
      state.entitlements = await API.listEntitlements();
      $('checkout-body').innerHTML = `
        <div class="status-msg status-msg--success" style="margin-bottom:1.35rem;">
          <div><strong>Test payment successful.</strong> No money was taken. Access granted for this browser.</div>
        </div>
        <p style="font-size:var(--fs-sm);color:var(--warm);margin-bottom:1.35rem;">
          Reference <code>${esc(done.ref)}</code> · Transaction <code>${esc(done.trxId)}</code>
        </p>
        <button class="btn btn-primary btn-block" data-download="${doc.id}">↓ Download ${esc(doc.title)}</button>`;
      $('checkout-body').querySelector('[data-download]')
        ?.addEventListener('click', () => { download(doc.id); closeModal($('checkout-modal')); });
      applyFilters();
    } catch (err) {
      failState(err.message);
    }
  }

  /* ── bKash (manual verification until the API is wired) ── */
  async function bkashPay(doc, order) {
    const info = await API.createBkashPayment(order.id);

    /* When the tokenized API is live the backend returns a redirect URL */
    if (info.bkashURL) { window.location.href = info.bkashURL; return; }

    $('checkout-body').innerHTML = `
      <div class="bkash-instructions">
        <div class="bkash-step"><div class="bkash-step-num">1</div>
          <div class="bkash-step-text">Open bKash → <strong>Send Money</strong></div></div>
        <div class="bkash-step"><div class="bkash-step-num">2</div>
          <div class="bkash-step-text">Send <strong>৳${(doc.price || 0).toLocaleString()}</strong> to<br>
            <span class="bkash-number">${esc(info.merchantNo)}</span></div></div>
        <div class="bkash-step"><div class="bkash-step-num">3</div>
          <div class="bkash-step-text">Use reference <strong>${esc(order.ref)}</strong></div></div>
        <div class="bkash-step"><div class="bkash-step-num">4</div>
          <div class="bkash-step-text">Enter your transaction ID below</div></div>
      </div>

      <div class="stack gap-md">
        <div class="field">
          <label class="field-label" for="trx-id">bKash transaction ID <span class="required-star">*</span></label>
          <input type="text" id="trx-id" class="field-input" placeholder="e.g. BKA7X9M2QP" autocomplete="off" style="text-transform:uppercase;letter-spacing:0.06em;" />
          <div class="field-error"></div>
        </div>
        <div class="field">
          <label class="field-label" for="sender-no">Your bKash number <span class="required-star">*</span></label>
          <input type="tel" id="sender-no" class="field-input" placeholder="01XXXXXXXXX" autocomplete="tel" />
          <div class="field-error"></div>
        </div>
        <button class="btn btn-primary btn-block" id="submit-trx">Submit for verification</button>
        <p style="font-size:var(--fs-sm);color:var(--muted);line-height:1.6;text-align:center;">
          We verify within 2 business hours and email your download link.
          Questions? <a href="${esc(info.whatsapp)}" target="_blank" rel="noopener" style="color:var(--gold);">WhatsApp us</a>.
        </p>
      </div>`;

    $('submit-trx').addEventListener('click', () => submitTrx(order));
  }

  async function submitTrx(order) {
    const trxEl = $('trx-id'), senderEl = $('sender-no');
    const trxId = trxEl.value.trim().toUpperCase();
    const sender = senderEl.value.trim();
    let ok = true;

    setFieldError(trxEl, '');
    setFieldError(senderEl, '');
    if (trxId.length < 6)                { setFieldError(trxEl, 'Enter the full transaction ID from your bKash SMS.'); ok = false; }
    if (!/^01[3-9]\d{8}$/.test(sender))  { setFieldError(senderEl, 'Enter a valid 11-digit Bangladeshi mobile number.'); ok = false; }
    if (!ok) return;

    const btn = $('submit-trx');
    btn.innerHTML = '<span class="spinner"></span> Submitting';
    btn.disabled = true;

    try {
      await API.submitTrxId(order.id, { trxId, senderNumber: sender });
      $('checkout-body').innerHTML = `
        <div class="status-msg status-msg--success" style="margin-bottom:1.25rem;">
          <div><strong>Received.</strong> We are verifying your payment.</div>
        </div>
        <p style="font-size:var(--fs-sm);color:var(--warm);line-height:1.7;">
          Reference <code>${esc(order.ref)}</code><br>
          Transaction <code>${esc(trxId)}</code><br><br>
          Once verified your download unlocks on this page automatically. Keep this reference for your records.
        </p>`;
    } catch (err) {
      failState(err.message);
    }
  }

  /* ── Cash ── */
  function cashPay(doc, order) {
    $('checkout-body').innerHTML = `
      <div class="status-msg status-msg--info" style="margin-bottom:1.35rem;">
        <div>Your order is reserved. Pay at the chamber to collect this document.</div>
      </div>
      <div class="bkash-instructions">
        <div class="bkash-step"><div class="bkash-step-num">1</div>
          <div class="bkash-step-text">Visit <strong>Room #207, 1st Floor</strong><br>Supreme Court Bar Association, Shahbagh, Dhaka-1000</div></div>
        <div class="bkash-step"><div class="bkash-step-num">2</div>
          <div class="bkash-step-text">Sunday–Thursday, 9:00 AM – 5:00 PM</div></div>
        <div class="bkash-step"><div class="bkash-step-num">3</div>
          <div class="bkash-step-text">Quote reference <strong>${esc(order.ref)}</strong> and pay <strong>৳${(doc.price || 0).toLocaleString()}</strong></div></div>
        <div class="bkash-step"><div class="bkash-step-num">4</div>
          <div class="bkash-step-text">We email the document the same day</div></div>
      </div>
      <p style="font-size:var(--fs-sm);color:var(--muted);text-align:center;">Save your reference: <code>${esc(order.ref)}</code></p>`;
  }

  function failState(msg) {
    $('checkout-body').innerHTML = `
      <div class="status-msg status-msg--error"><div>${esc(msg || 'Something went wrong. Please try again.')}</div></div>`;
  }

  /* ═══ DOWNLOAD ════════════════════════════════════════════════ */
  async function download(docId) {
    try {
      const { url, filename, revoke } = await API.getDownloadUrl(docId);
      const a = document.createElement('a');
      a.href = url;
      if (filename) a.download = filename;
      a.target = '_blank';
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      if (revoke) setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (err) {
      alert(err.message || 'Download unavailable. Please contact us.');
    }
  }

  /* ═══ HELPERS ═════════════════════════════════════════════════ */
  function openModal(m)  { m.classList.add('is-open');    document.body.style.overflow = 'hidden'; }
  function closeModal(m) { m.classList.remove('is-open'); document.body.style.overflow = ''; }

  function setFieldError(input, msg) {
    const field = input.closest('.field');
    if (!field) return;
    field.classList.toggle('has-error', !!msg);
    const err = field.querySelector('.field-error');
    if (err) err.textContent = msg ? '⚠ ' + msg : '';
  }

  const esc = s => { const d = document.createElement('div'); d.textContent = s ?? ''; return d.innerHTML; };

  /* ═══ INIT ════════════════════════════════════════════════════ */
  async function init() {
    state.docs = await API.listDocuments();
    state.entitlements = await API.listEntitlements();
    state.filtered = [...state.docs];

    /* Category filters */
    const fc = $('docs-filters');
    if (fc) {
      fc.innerHTML = CATEGORIES.map(c =>
        `<button class="filter-btn ${c === 'All' ? 'is-active' : ''}" data-cat="${c}">${c}</button>`).join('');
      fc.addEventListener('click', e => {
        const b = e.target.closest('.filter-btn');
        if (!b) return;
        fc.querySelectorAll('.filter-btn').forEach(x => x.classList.remove('is-active'));
        b.classList.add('is-active');
        state.category = b.dataset.cat;
        applyFilters();
      });
    }

    /* Debounced search */
    let timer;
    $('docs-search')?.addEventListener('input', e => {
      clearTimeout(timer);
      timer = setTimeout(() => { state.query = e.target.value; applyFilters(); }, 220);
    });

    /* Modal dismissal */
    $$('[data-close-modal]').forEach(el =>
      el.addEventListener('click', () => closeModal(el.closest('.modal-overlay'))));
    $$('.modal-overlay').forEach(ov =>
      ov.addEventListener('click', e => { if (e.target === ov) closeModal(ov); }));
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') $$('.modal-overlay.is-open').forEach(closeModal);
    });

    /* Shared nav behaviour */
    const nav = $('nav');
    if (nav) {
      const onScroll = () => nav.classList.toggle('scrolled', window.scrollY > 40);
      window.addEventListener('scroll', onScroll, { passive: true });
      onScroll();
    }
    const toggle = document.querySelector('.nav-toggle');
    const menu   = $('mobileMenu');
    if (toggle && menu) {
      toggle.addEventListener('click', () => {
        const open = menu.classList.toggle('is-open');
        toggle.classList.toggle('is-open', open);
        toggle.setAttribute('aria-expanded', String(open));
        document.body.style.overflow = open ? 'hidden' : '';
      });
      menu.addEventListener('click', e => {
        if (e.target.tagName === 'A') {
          menu.classList.remove('is-open');
          toggle.classList.remove('is-open');
          document.body.style.overflow = '';
        }
      });
    }

    renderGrid();
  }

  return { init };
})();

document.readyState === 'loading'
  ? document.addEventListener('DOMContentLoaded', RLSDocs.init)
  : RLSDocs.init();
