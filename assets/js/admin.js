/**
 * Reliance Legal Services — Admin Panel
 *
 * Talks to the data layer only through `API` (assets/js/api.js).
 * Swapping mock → real backend requires no change in this file.
 *
 * Sections: auth · dashboard · documents (CRUD + upload) · orders · settings · guide
 */

const RLSAdmin = (() => {
  'use strict';

  /* ═══ CONSTANTS ═══════════════════════════════════════════════ */
  const CATEGORIES = ['Corporate Law', 'Real Estate', 'Civil Law', 'Employment Law', 'Litigation', 'Family Law'];
  const MAX_FILE_MB = 25;
  const ACCEPTED = ['application/pdf',
                    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                    'application/msword'];

  /* Demo gate only. Real auth lives on the server — see ARCHITECTURE.md. */
  const DEMO_PASSWORD_HASH = '8d969eef6ecad3c29a3a629280e686cf0c3f5d5a86aff3ca12020c923adc6c92'; // '123456'

  /* ═══ STATE ═══════════════════════════════════════════════════ */
  const state = {
    docs: [], orders: [], settings: {},
    section: 'dashboard',
    editing: null,        // document being edited
    pendingFile: null,    // File chosen but not yet saved
    fileSource: 'upload', // 'upload' | 'url'
  };

  const $  = id  => document.getElementById(id);
  const $$ = sel => Array.from(document.querySelectorAll(sel));

  /* ═══ AUTH ════════════════════════════════════════════════════ */
  async function handleLogin(e) {
    e.preventDefault();
    const input = $('admin-password');
    const err   = $('login-error');
    const hash  = await API.sha256(input.value);

    if (hash !== DEMO_PASSWORD_HASH) {
      err.textContent = 'Incorrect password.';
      input.select();
      return;
    }
    sessionStorage.setItem('rls_admin_session', crypto.randomUUID());
    err.textContent = '';
    await showApp();
  }

  function handleLogout() {
    sessionStorage.removeItem('rls_admin_session');
    location.reload();
  }

  async function checkAuth() {
    sessionStorage.getItem('rls_admin_session') ? await showApp() : showLogin();
  }

  function showLogin() {
    $('login-screen').style.display = 'flex';
    $('app-screen').style.display   = 'none';
  }

  async function showApp() {
    $('login-screen').style.display = 'none';
    $('app-screen').style.display   = 'block';
    await refreshData();
    switchSection('dashboard');
    renderModeBanner();
  }

  async function refreshData() {
    state.docs     = await API.listDocuments({ includeUnpublished: true });
    state.orders   = await API.listOrders();
    state.settings = await API.getSettings();
  }

  function renderModeBanner() {
    const el = $('mode-banner');
    if (!el) return;
    el.innerHTML = API.isMock()
      ? `<div class="status-msg status-msg--warning">
           <div><strong>Demo mode.</strong> Data lives in this browser only and is not shared with visitors.
           Connect the backend and set <code>MODE: 'http'</code> in <code>assets/js/api.js</code> to go live.</div>
         </div>`
      : `<div class="status-msg status-msg--success"><div><strong>Live mode.</strong> Connected to the backend API.</div></div>`;
  }

  /* ═══ NAVIGATION ══════════════════════════════════════════════ */
  function switchSection(name) {
    state.section = name;
    $$('.admin-section').forEach(s => s.classList.remove('is-active'));
    $$('.admin-sidebar-link').forEach(l => l.classList.remove('is-active'));
    $(`section-${name}`)?.classList.add('is-active');
    document.querySelector(`.admin-sidebar-link[data-section="${name}"]`)?.classList.add('is-active');

    ({ dashboard: renderDashboard,
       documents: renderDocsList,
       orders:    renderOrders,
       settings:  renderSettings }[name] || (() => {}))();
  }

  /* ═══ DASHBOARD ═══════════════════════════════════════════════ */
  function renderDashboard() {
    const paid    = state.orders.filter(o => o.status === 'paid');
    const waiting = state.orders.filter(o => o.status === 'awaiting_verification');
    const revenue = paid.filter(o => !o.isTest).reduce((sum, o) => sum + (o.amount || 0), 0);

    setText('stat-docs',    state.docs.length);
    setText('stat-live',    state.docs.filter(d => d.published).length);
    setText('stat-waiting', waiting.length);
    setText('stat-revenue', '৳' + revenue.toLocaleString());

    const rows = [...state.orders].reverse().slice(0, 6);
    const tbody = $('recent-orders-body');
    if (!tbody) return;

    tbody.innerHTML = rows.length ? rows.map(o => `
      <tr>
        <td style="font-family:monospace;font-size:0.85em;">${esc(o.ref)}</td>
        <td>${esc(o.docTitle)}</td>
        <td>৳${(o.amount || 0).toLocaleString()}</td>
        <td>${methodBadge(o.method, o.isTest)}</td>
        <td>${statusBadge(o.status)}</td>
        <td style="white-space:nowrap;">${fmtDate(o.createdAt)}</td>
      </tr>`).join('')
      : `<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:2.5rem;">No orders yet.</td></tr>`;
  }

  /* ═══ DOCUMENTS ═══════════════════════════════════════════════ */
  function renderDocsList() {
    const el = $('docs-list');
    if (!el) return;

    if (!state.docs.length) {
      el.innerHTML = `
        <div style="text-align:center;padding:3.5rem 1.5rem;background:var(--panel);border:1px solid var(--border);border-radius:var(--radius);">
          <div style="font-size:2.5rem;opacity:0.35;margin-bottom:0.75rem;">📄</div>
          <p style="color:var(--warm);margin-bottom:1.25rem;">No documents yet. Add your first one to open the store.</p>
          <button class="btn btn-primary" data-action="add-doc">+ Add Document</button>
        </div>`;
      el.querySelector('[data-action="add-doc"]')?.addEventListener('click', () => openDocForm());
      return;
    }

    el.innerHTML = `
      <div class="admin-card">
        <div class="table-scroll">
          <table class="admin-table">
            <thead><tr>
              <th>Title</th><th>Category</th><th>Price</th><th>File</th><th>Status</th><th>Actions</th>
            </tr></thead>
            <tbody>
              ${state.docs.map(d => `
                <tr>
                  <td>${esc(d.title)}</td>
                  <td><span class="badge badge-panel">${esc(d.category || '—')}</span></td>
                  <td style="white-space:nowrap;">৳${(d.price || 0).toLocaleString()}</td>
                  <td>${fileCell(d)}</td>
                  <td>${d.published
                        ? '<span class="badge badge-success">Live</span>'
                        : '<span class="badge badge-panel">Draft</span>'}</td>
                  <td>
                    <div class="row" style="gap:0.4rem;flex-wrap:nowrap;">
                      <button class="btn btn-outline btn-sm" data-edit="${d.id}">Edit</button>
                      <button class="btn btn-danger btn-sm"  data-del="${d.id}">Delete</button>
                    </div>
                  </td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>`;

    el.querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => openDocForm(b.dataset.edit)));
    el.querySelectorAll('[data-del]').forEach(b  => b.addEventListener('click', () => deleteDoc(b.dataset.del)));
  }

  function fileCell(d) {
    if (d.fileSource === 'upload' && d.fileName)
      return `<span class="badge badge-success">↑ ${esc(truncate(d.fileName, 18))}</span>`;
    if (d.downloadUrl)
      return `<span class="badge badge-info">🔗 Link</span>`;
    return `<span class="badge badge-error">Missing</span>`;
  }

  /* ── Document form ── */
  function openDocForm(docId = null) {
    const doc = docId ? state.docs.find(d => d.id === docId) : null;
    state.editing     = doc;
    state.pendingFile = null;
    state.fileSource  = doc?.downloadUrl && doc.fileSource !== 'upload' ? 'url' : 'upload';

    $('doc-form-title').textContent = doc ? 'Edit document' : 'Add document';
    $('df-id').value          = doc?.id || '';
    $('df-title').value       = doc?.title || '';
    $('df-description').value = doc?.description || '';
    $('df-price').value       = doc?.price ?? '';
    $('df-pages').value       = doc?.pages ?? '';
    $('df-language').value    = doc?.language || 'English';
    $('df-url').value         = doc?.downloadUrl || '';
    $('df-published').checked = doc?.published ?? true;

    $('df-category').innerHTML = CATEGORIES
      .map(c => `<option ${c === doc?.category ? 'selected' : ''}>${c}</option>`).join('');

    clearAllErrors();
    setFileSource(state.fileSource);
    renderFileState(doc);
    openModal($('doc-form-modal'));
    setTimeout(() => $('df-title')?.focus(), 250);
  }

  function setFileSource(source) {
    state.fileSource = source;
    $$('#source-toggle button').forEach(b => b.classList.toggle('is-active', b.dataset.source === source));
    $('source-upload').style.display = source === 'upload' ? 'block' : 'none';
    $('source-url').style.display    = source === 'url'    ? 'block' : 'none';
    clearError('df-file'); clearError('df-url');
  }

  function renderFileState(doc) {
    const zone = $('dropzone-content');
    const has  = state.pendingFile || (doc?.fileSource === 'upload' && doc.fileName);

    if (!has) {
      zone.innerHTML = `
        <div class="dropzone-icon">📎</div>
        <div class="dropzone-text">Drop a file here or <strong style="color:var(--gold)">browse</strong></div>
        <div class="dropzone-hint">PDF or DOCX · up to ${MAX_FILE_MB} MB</div>`;
      return;
    }

    const name = state.pendingFile?.name || doc.fileName;
    const size = state.pendingFile?.size ?? doc.fileSize ?? 0;
    zone.innerHTML = `
      <div class="file-chip" style="text-align:left;">
        <span style="font-size:1.1rem;">📄</span>
        <span class="file-chip-name">${esc(name)}</span>
        <span class="file-chip-size">${fmtBytes(size)}</span>
        <button type="button" class="btn btn-outline btn-sm" data-action="clear-file">Replace</button>
      </div>`;
    zone.querySelector('[data-action="clear-file"]')?.addEventListener('click', ev => {
      ev.stopPropagation();
      state.pendingFile = null;
      if (state.editing) { state.editing.fileName = null; state.editing.fileSource = null; }
      renderFileState(null);
    });
  }

  function handleFilePick(file) {
    if (!file) return;
    if (!ACCEPTED.includes(file.type)) {
      showError('df-file', 'Only PDF and DOCX files are accepted.');
      return;
    }
    if (file.size > MAX_FILE_MB * 1024 * 1024) {
      showError('df-file', `File is ${fmtBytes(file.size)}. Maximum is ${MAX_FILE_MB} MB.`);
      return;
    }
    clearError('df-file');
    state.pendingFile = file;
    renderFileState(state.editing);
  }

  /**
   * Hard validation. A document cannot be saved without a file or
   * a link — that was the previous soft "URL Set ✗" hole.
   */
  function validateDocForm() {
    clearAllErrors();
    let ok = true;

    const title = $('df-title').value.trim();
    const price = $('df-price').value;

    if (!title)                       { showError('df-title', 'Title is required.'); ok = false; }
    else if (title.length < 3)        { showError('df-title', 'Title must be at least 3 characters.'); ok = false; }

    if (price === '')                 { showError('df-price', 'Price is required. Enter 0 for a free document.'); ok = false; }
    else if (Number(price) < 0)       { showError('df-price', 'Price cannot be negative.'); ok = false; }
    else if (!Number.isFinite(+price)){ showError('df-price', 'Enter a valid number.'); ok = false; }

    const pages = $('df-pages').value;
    if (pages !== '' && Number(pages) < 1) { showError('df-pages', 'Pages must be at least 1.'); ok = false; }

    /* The file requirement — enforced at save, not flagged afterwards */
    if (state.fileSource === 'upload') {
      const hasExisting = state.editing?.fileSource === 'upload' && state.editing?.fileName;
      if (!state.pendingFile && !hasExisting) {
        showError('df-file', 'Attach a file, or switch to "External link" and paste a URL.');
        ok = false;
      }
    } else {
      const url = $('df-url').value.trim();
      if (!url) { showError('df-url', 'A download link is required, or switch to "Upload file".'); ok = false; }
      else if (!/^https:\/\/.+\..+/.test(url)) { showError('df-url', 'Enter a full https:// URL.'); ok = false; }
    }

    if (!ok) {
      /* Move focus to the first problem so the user sees it */
      document.querySelector('.field.has-error input, .field.has-error textarea, .field.has-error select')?.focus();
      document.querySelector('.field.has-error')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    return ok;
  }

  async function saveDoc(e) {
    e.preventDefault();
    if (!validateDocForm()) return;

    const btn = $('btn-save-doc');
    const original = btn.innerHTML;
    btn.innerHTML = '<span class="spinner"></span> Saving';
    btn.disabled  = true;

    try {
      const payload = {
        id:          $('df-id').value || undefined,
        title:       $('df-title').value.trim(),
        description: $('df-description').value.trim(),
        category:    $('df-category').value,
        price:       Number($('df-price').value),
        pages:       Number($('df-pages').value) || null,
        language:    $('df-language').value.trim() || 'English',
        currency:    'BDT',
        published:   $('df-published').checked,
        fileType:    state.pendingFile?.name.endsWith('.docx') ? 'DOCX' : 'PDF',
        downloadUrl: state.fileSource === 'url' ? $('df-url').value.trim() : (state.editing?.downloadUrl || ''),
        fileSource:  state.fileSource === 'url' ? 'url' : (state.editing?.fileSource || 'upload'),
        fileName:    state.editing?.fileName || null,
        fileSize:    state.editing?.fileSize || null,
      };

      await API.saveDocument(payload, state.pendingFile);
      await refreshData();
      closeModal($('doc-form-modal'));
      renderDocsList();
      renderDashboard();
      toast('Document saved.');
    } catch (err) {
      showError('df-title', err.message || 'Save failed. Please try again.');
    } finally {
      btn.innerHTML = original;
      btn.disabled  = false;
    }
  }

  async function deleteDoc(id) {
    const doc = state.docs.find(d => d.id === id);
    if (!confirm(`Delete "${doc?.title}"? Buyers who already own it will lose access. This cannot be undone.`)) return;
    await API.deleteDocument(id);
    await refreshData();
    renderDocsList();
    renderDashboard();
    toast('Document deleted.');
  }

  /* ═══ ORDERS ══════════════════════════════════════════════════ */
  function renderOrders() {
    const tbody = $('orders-body');
    if (!tbody) return;

    if (!state.orders.length) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:2.5rem;">No orders yet.</td></tr>`;
      return;
    }

    tbody.innerHTML = [...state.orders].reverse().map(o => `
      <tr>
        <td style="font-family:monospace;font-size:0.85em;">${esc(o.ref)}</td>
        <td>${esc(o.docTitle)}</td>
        <td style="white-space:nowrap;">৳${(o.amount || 0).toLocaleString()}</td>
        <td>${methodBadge(o.method, o.isTest)}</td>
        <td style="font-family:monospace;font-size:0.85em;">${esc(o.trxId || '—')}<br>
            <span style="color:var(--muted);font-family:var(--font-sans);">${esc(o.senderNumber || '')}</span></td>
        <td>${statusBadge(o.status)}</td>
        <td>
          ${o.status === 'awaiting_verification' || o.status === 'pending'
            ? `<div class="row" style="gap:0.4rem;flex-wrap:nowrap;">
                 <button class="btn btn-primary btn-sm" data-approve="${o.id}">Approve</button>
                 <button class="btn btn-danger btn-sm"  data-reject="${o.id}">Reject</button>
               </div>`
            : `<span style="color:var(--muted);font-size:var(--fs-2xs);">${fmtDate(o.reviewedAt || o.paidAt)}</span>`}
        </td>
      </tr>`).join('');

    tbody.querySelectorAll('[data-approve]').forEach(b =>
      b.addEventListener('click', () => reviewOrder(b.dataset.approve, 'paid')));
    tbody.querySelectorAll('[data-reject]').forEach(b =>
      b.addEventListener('click', () => reviewOrder(b.dataset.reject, 'failed')));
  }

  async function reviewOrder(orderId, status) {
    const order = state.orders.find(o => o.id === orderId);
    if (status === 'paid' &&
        !confirm(`Confirm you have verified bKash TrxID "${order?.trxId || '—'}" for ৳${order?.amount}?\n\nApproving grants immediate download access.`))
      return;
    await API.updateOrderStatus(orderId, status);
    await refreshData();
    renderOrders();
    renderDashboard();
    toast(status === 'paid' ? 'Order approved — access granted.' : 'Order rejected.');
  }

  /* ═══ SETTINGS ════════════════════════════════════════════════ */
  function renderSettings() {
    const s = state.settings;
    $('set-merchant').value = s.MERCHANT_NO || '';
    $('set-whatsapp').value = s.WHATSAPP || '';
    $('set-email').value    = s.EMAIL || '';
    $('set-m-bkash').checked = s.METHODS?.bkash ?? true;
    $('set-m-cash').checked  = s.METHODS?.cash  ?? true;
    $('set-m-test').checked  = s.METHODS?.test  ?? true;
  }

  async function saveSettings(e) {
    e.preventDefault();
    await API.saveSettings({
      MERCHANT_NO: $('set-merchant').value.trim(),
      WHATSAPP:    $('set-whatsapp').value.trim(),
      EMAIL:       $('set-email').value.trim(),
      METHODS: {
        bkash: $('set-m-bkash').checked,
        cash:  $('set-m-cash').checked,
        test:  $('set-m-test').checked,
      },
    });
    state.settings = await API.getSettings();
    toast('Settings saved.');
  }

  /* ═══ UI HELPERS ══════════════════════════════════════════════ */
  function openModal(m)  { m.classList.add('is-open');    document.body.style.overflow = 'hidden'; }
  function closeModal(m) { m.classList.remove('is-open'); document.body.style.overflow = ''; }

  function showError(fieldId, msg) {
    const field = $(fieldId)?.closest('.field') || $(fieldId)?.parentElement.closest('.field');
    if (!field) return;
    field.classList.add('has-error');
    let err = field.querySelector('.field-error');
    if (!err) { err = document.createElement('div'); err.className = 'field-error'; field.appendChild(err); }
    err.textContent = '⚠ ' + msg;
  }
  function clearError(fieldId) {
    $(fieldId)?.closest('.field')?.classList.remove('has-error');
  }
  function clearAllErrors() { $$('.field.has-error').forEach(f => f.classList.remove('has-error')); }

  function toast(msg) {
    const t = document.createElement('div');
    t.className = 'status-msg status-msg--success';
    t.style.cssText = 'position:fixed;bottom:1.5rem;right:1.5rem;z-index:500;box-shadow:var(--shadow);max-width:340px;';
    t.innerHTML = `<div>✓ ${esc(msg)}</div>`;
    document.body.appendChild(t);
    setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; }, 2600);
    setTimeout(() => t.remove(), 3000);
  }

  const esc = str => { const d = document.createElement('div'); d.textContent = str ?? ''; return d.innerHTML; };
  const setText = (id, v) => { const el = $(id); if (el) el.textContent = v; };
  const truncate = (s, n) => s.length > n ? s.slice(0, n - 1) + '…' : s;
  const fmtBytes = b => b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.round(b / 1024) + ' KB';
  const fmtDate  = ts => ts ? new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: '2-digit' }) : '—';

  function statusBadge(s) {
    const map = {
      pending:               ['warning', 'Pending'],
      awaiting_verification: ['info',    'Verify'],
      paid:                  ['success', 'Paid'],
      failed:                ['error',   'Failed'],
      refunded:              ['panel',   'Refunded'],
    };
    const [tone, label] = map[s] || ['panel', s];
    return `<span class="badge badge-${tone}">${label}</span>`;
  }

  function methodBadge(m, isTest) {
    if (isTest) return '<span class="badge badge-info">Test</span>';
    const map = { bkash: ['gold', 'bKash'], cash: ['panel', 'Cash'], test: ['info', 'Test'] };
    const [tone, label] = map[m] || ['panel', m || '—'];
    return `<span class="badge badge-${tone}">${label}</span>`;
  }

  /* ═══ INIT ════════════════════════════════════════════════════ */
  function init() {
    $('login-form')?.addEventListener('submit', handleLogin);
    $('btn-logout')?.addEventListener('click', handleLogout);
    $('btn-add-doc')?.addEventListener('click', () => openDocForm());
    $('doc-form')?.addEventListener('submit', saveDoc);
    $('settings-form')?.addEventListener('submit', saveSettings);

    $$('.admin-sidebar-link[data-section]').forEach(l =>
      l.addEventListener('click', () => switchSection(l.dataset.section)));

    /* Every element that should dismiss the modal — including the
       footer Cancel button, which previously had no handler. */
    $$('[data-close-modal]').forEach(el =>
      el.addEventListener('click', () => closeModal(el.closest('.modal-overlay'))));

    /* Backdrop click */
    $$('.modal-overlay').forEach(ov =>
      ov.addEventListener('click', e => { if (e.target === ov) closeModal(ov); }));

    /* Escape key */
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') $$('.modal-overlay.is-open').forEach(closeModal);
    });

    /* Source toggle: uploaded file vs external link */
    $$('#source-toggle button').forEach(b =>
      b.addEventListener('click', () => setFileSource(b.dataset.source)));

    /* Dropzone: click, drag, and native picker */
    const dz    = $('dropzone');
    const input = $('df-file');
    dz?.addEventListener('click', () => input.click());
    dz?.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('is-dragover'); });
    dz?.addEventListener('dragleave', () => dz.classList.remove('is-dragover'));
    dz?.addEventListener('drop', e => {
      e.preventDefault();
      dz.classList.remove('is-dragover');
      handleFilePick(e.dataTransfer.files[0]);
    });
    input?.addEventListener('change', e => handleFilePick(e.target.files[0]));

    /* Clear a field's error as soon as the user starts fixing it */
    ['df-title', 'df-price', 'df-pages', 'df-url'].forEach(id =>
      $(id)?.addEventListener('input', () => clearError(id)));

    checkAuth();
  }

  return { init };
})();

document.readyState === 'loading'
  ? document.addEventListener('DOMContentLoaded', RLSAdmin.init)
  : RLSAdmin.init();
