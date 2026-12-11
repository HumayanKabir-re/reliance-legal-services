/**
 * Reliance Legal Services — Main Site Module
 *
 * Architecture: Revealing Module Pattern (IIFE)
 * All DOM interaction is handled here; no onclick/onsubmit attributes in HTML.
 *
 * Sections:
 *   1. DOM Cache
 *   2. Navigation (scroll effect, hamburger, active link highlight)
 *   3. Scroll Reveal (IntersectionObserver)
 *   4. Smooth Scroll (offset for fixed nav)
 *   5. Contact Form
 *   6. Init
 */

const RLS = (() => {
  'use strict';

  /* ── 1. DOM CACHE ──────────────────────────────────────────────
     Queried once at init; never re-queried inside handlers.        */
  const DOM = {};

  function cacheDOM() {
    DOM.nav         = document.getElementById('nav');
    DOM.navToggle   = document.querySelector('.nav-toggle');
    DOM.mobileMenu  = document.getElementById('mobileMenu');
    DOM.navLinks    = document.querySelectorAll('.nav-links a[href^="#"]');
    DOM.sections    = document.querySelectorAll('section[id]');
    DOM.revealEls   = document.querySelectorAll('.reveal');
    DOM.anchors     = document.querySelectorAll('a[href^="#"]');
    DOM.contactForm = document.querySelector('[data-form="contact"]');
    DOM.formSuccess = document.getElementById('form-success');
  }

  /* ── 2. NAVIGATION ─────────────────────────────────────────────
     2a. Scroll glass effect                                        */
  function initNavScroll() {
    if (!DOM.nav) return;

    const onScroll = () => {
      DOM.nav.classList.toggle('scrolled', window.scrollY > 40);
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll(); // run once on load
  }

  /* 2b. Hamburger toggle */
  let _menuOpen = false;

  function openMenu() {
    if (!DOM.mobileMenu || !DOM.navToggle) return;
    _menuOpen = true;
    DOM.mobileMenu.classList.add('is-open');
    DOM.navToggle.classList.add('is-open');
    DOM.navToggle.setAttribute('aria-expanded', 'true');
    document.body.style.overflow = 'hidden';
  }

  function closeMenu() {
    if (!DOM.mobileMenu || !DOM.navToggle) return;
    _menuOpen = false;
    DOM.mobileMenu.classList.remove('is-open');
    DOM.navToggle.classList.remove('is-open');
    DOM.navToggle.setAttribute('aria-expanded', 'false');
    document.body.style.overflow = '';
  }

  function toggleMenu() {
    _menuOpen ? closeMenu() : openMenu();
  }

  function initMobileMenu() {
    if (!DOM.navToggle) return;

    // Toggle on hamburger click
    DOM.navToggle.addEventListener('click', toggleMenu);

    // Close when a mobile menu link is clicked
    if (DOM.mobileMenu) {
      DOM.mobileMenu.addEventListener('click', e => {
        if (e.target.tagName === 'A') closeMenu();
      });
    }

    // Close when clicking the backdrop (outside menu)
    document.addEventListener('click', e => {
      if (!_menuOpen) return;
      const clickedInsideMenu   = DOM.mobileMenu?.contains(e.target);
      const clickedToggleButton = DOM.navToggle?.contains(e.target);
      if (!clickedInsideMenu && !clickedToggleButton) closeMenu();
    });

    // Close on Escape key
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && _menuOpen) closeMenu();
    });
  }

  /* 2c. Active nav link highlight */
  function initActiveNavHighlight() {
    if (!DOM.sections.length || !DOM.navLinks.length) return;

    const clearActive = () => DOM.navLinks.forEach(a => a.classList.remove('is-active'));

    const activeObserver = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        clearActive();
        const match = document.querySelector(`.nav-links a[href="#${entry.target.id}"]`);
        if (match && !match.classList.contains('nav-cta')) {
          match.classList.add('is-active');
        }
      });
    }, { threshold: 0.4 });

    DOM.sections.forEach(s => activeObserver.observe(s));
  }

  /* ── 3. SCROLL REVEAL ──────────────────────────────────────────
     Uses IntersectionObserver; unobserves each element after reveal. */
  function initScrollReveal() {
    if (!DOM.revealEls.length) return;

    const revealObserver = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('visible');
        revealObserver.unobserve(entry.target);
      });
    }, { threshold: 0.1, rootMargin: '0px 0px -40px 0px' });

    DOM.revealEls.forEach(el => revealObserver.observe(el));
  }

  /* ── 4. SMOOTH SCROLL ──────────────────────────────────────────
     Event delegation on document; one listener for all anchors.   */
  function initSmoothScroll() {
    // Derive nav offset from CSS variable or fall back to fixed px
    function getNavHeight() {
      const raw = getComputedStyle(document.documentElement)
        .getPropertyValue('--nav-height').trim();
      return parseInt(raw, 10) || 72;
    }

    document.addEventListener('click', e => {
      const anchor = e.target.closest('a[href^="#"]');
      if (!anchor) return;

      const href = anchor.getAttribute('href');
      if (href === '#') return;

      const target = document.querySelector(href);
      if (!target) return;

      e.preventDefault();
      const top = target.getBoundingClientRect().top + window.scrollY - getNavHeight();
      window.scrollTo({ top, behavior: 'smooth' });
    });
  }

  /* ── 5. CONTACT FORM ───────────────────────────────────────────
     Pure client-side feedback; replace with fetch() to a backend.  */
  function initContactForm() {
    if (!DOM.contactForm) return;

    DOM.contactForm.addEventListener('submit', handleContactSubmit);
  }

  function handleContactSubmit(e) {
    e.preventDefault();

    const form   = e.currentTarget;
    const submit = form.querySelector('[data-submit]') || form.querySelector('button[type="submit"]');
    const success = DOM.formSuccess;

    if (!submit) return;

    // Loading state
    const originalText = submit.textContent;
    submit.textContent = 'Sending…';
    submit.disabled = true;

    // Simulate async send (swap for real fetch when backend is ready)
    setTimeout(() => {
      form.reset();
      submit.textContent = originalText;
      submit.disabled = false;

      if (success) {
        success.style.display = 'flex';
        setTimeout(() => { success.style.display = 'none'; }, 6000);
      }
    }, 1200);
  }

  /* ── 6. IMAGE FALLBACKS ────────────────────────────────────────
     Replaces inline onerror attributes. Any <img data-fallback="..">
     hides itself and reveals the matching placeholder if it fails. */
  function initImageFallbacks() {
    document.querySelectorAll('img[data-fallback]').forEach(img => {
      const reveal = () => {
        img.style.display = 'none';
        const ph = img.parentElement?.querySelector(img.dataset.fallback);
        if (ph) ph.style.display = 'flex';
      };
      img.addEventListener('error', reveal);
      /* Catch images that already failed before this script ran */
      if (img.complete && img.naturalWidth === 0) reveal();
    });
  }

  /* ── 7. INIT ───────────────────────────────────────────────────
     Single entry point; runs after DOM is ready.                   */
  function init() {
    cacheDOM();
    initNavScroll();
    initMobileMenu();
    initActiveNavHighlight();
    initScrollReveal();
    initSmoothScroll();
    initContactForm();
    initImageFallbacks();
  }

  /* Public API — only expose what the page genuinely needs */
  return { init };

})();

/* Bootstrap — waits for DOM */
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', RLS.init);
} else {
  RLS.init(); // already ready
}
