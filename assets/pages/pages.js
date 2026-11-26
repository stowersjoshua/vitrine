/*
 * Shared helpers for Vitrine's bundled pages (offline.html, about.html).
 * Plain script, no network, no Node. Exposes window.VitrinePage for the page scripts.
 */
(function () {
  'use strict';

  const root = document.documentElement;
  const darkMQ = matchMedia('(prefers-color-scheme: dark)');
  const listeners = [];
  let current = null;

  const unquote = (s) => s.trim().replace(/^(['"])(.*)\1$/, '$2');
  const cssVar = (name) => getComputedStyle(root).getPropertyValue(name).trim();

  /** vitrine://brand/<file> inside Vitrine, ../brand/<file> anywhere else (file://, a dev server). */
  function brandUrl(file) {
    return location.protocol === 'vitrine:' ? 'vitrine://brand/' + file : '../brand/' + file;
  }

  function fixBrandUrls() {
    if (location.protocol === 'vitrine:') return;
    for (const el of document.querySelectorAll('img[src^="vitrine://brand/"], link[href^="vitrine://brand/"]')) {
      const attr = el.tagName === 'LINK' ? 'href' : 'src';
      el.setAttribute(attr, brandUrl(el.getAttribute(attr).slice('vitrine://brand/'.length)));
    }
  }

  function read() {
    const opacityRaw = cssVar('--vitrine-opacity');
    const schemeRaw = unquote(cssVar('--vitrine-scheme')).toLowerCase();
    const opacity = parseFloat(opacityRaw);
    const sig = [opacityRaw, schemeRaw, darkMQ.matches,
      cssVar('--vitrine-primary'), cssVar('--vitrine-secondary'), cssVar('--vitrine-tertiary'),
      cssVar('--vitrine-surface'), cssVar('--vitrine-surface-container-highest'), cssVar('--vitrine-primary-container')].join('|');
    return {
      active: opacityRaw !== '',
      opacity: Number.isFinite(opacity) ? opacity : null,
      scheme: schemeRaw === 'dark' || schemeRaw === 'light' ? schemeRaw : darkMQ.matches ? 'dark' : 'light',
      sig,
    };
  }

  function refresh(force) {
    const next = read();
    if (!force && current && next.sig === current.sig) return;
    current = next;
    root.classList.toggle('standalone', !current.active);
    root.dataset.scheme = current.scheme;
    for (const fn of listeners) fn(current);
  }

  window.VitrinePage = {
    brandUrl,
    cssVar,
    /** Call fn now and whenever the injected theme (or the system scheme) changes. */
    onTheme(fn) {
      listeners.push(fn);
      if (current) fn(current);
    },
  };

  fixBrandUrls();
  refresh(true);
  // Vitrine injects (and live re-injects) its CSS without touching the DOM, so poll the variables.
  setInterval(() => { if (!document.hidden) refresh(false); }, 1200);
  window.addEventListener('load', () => refresh(false));
  darkMQ.addEventListener('change', () => refresh(true));
})();
