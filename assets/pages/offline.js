/*
 * Vitrine load-failure page. Reads ?url=&code=&desc=&app=, explains what went wrong and retries
 * with backoff (5 s, 10 s, 20 s, then every 30 s), immediately when the network comes back.
 * Every value from the query string is written with textContent, never parsed as HTML.
 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const STEPS = [5, 10, 20, 30];
  const CIRCUMFERENCE = 2 * Math.PI * 8;

  /* ---------- What failed ---------- */

  let target = null;
  try {
    const u = new URL((params.get('url') || '').trim());
    if (u.protocol === 'http:' || u.protocol === 'https:') target = u;
  } catch (_) { /* not a URL: no retry */ }

  const host = target ? target.hostname.replace(/^www\./, '') : '';
  const app = (params.get('app') || '').trim().slice(0, 80) || host || 'This app';
  const codeNum = parseInt(params.get('code') || '', 10);
  const code = Number.isFinite(codeNum) ? codeNum : null;
  const desc = (params.get('desc') || '').trim().slice(0, 200);

  function explain() {
    const where = host || 'the site';
    const name = /^(?:net::)?(ERR_[A-Z_]+)$/.exec(desc);
    const key = code != null ? code : name ? name[1] : null;
    switch (key) {
      case -106: case 'ERR_INTERNET_DISCONNECTED':
        return 'You’re offline. Vitrine will reconnect as soon as your network is back.';
      case -105: case -137: case 'ERR_NAME_NOT_RESOLVED': case 'ERR_NAME_RESOLUTION_FAILED':
        return `Vitrine couldn’t look up ${where}. Check your connection or DNS settings.`;
      case -102: case 'ERR_CONNECTION_REFUSED':
        return `${where} refused the connection. It may be down for a moment.`;
      case -7: case -118: case 'ERR_TIMED_OUT': case 'ERR_CONNECTION_TIMED_OUT':
        return `${where} took too long to respond.`;
      case -100: case -101: case -103: case 'ERR_CONNECTION_CLOSED': case 'ERR_CONNECTION_RESET': case 'ERR_CONNECTION_ABORTED':
        return `The connection to ${where} was interrupted.`;
      case -21: case 'ERR_NETWORK_CHANGED':
        return 'Your network changed while the page was loading.';
      case -109: case 'ERR_ADDRESS_UNREACHABLE':
        return `${where} can’t be reached from this network.`;
      case -130: case 'ERR_PROXY_CONNECTION_FAILED':
        return 'Vitrine couldn’t connect to the proxy server.';
      case -310: case 'ERR_TOO_MANY_REDIRECTS':
        return `${where} redirected too many times.`;
      case -324: case 'ERR_EMPTY_RESPONSE':
        return `${where} closed the connection without sending anything.`;
      default:
        if ((code != null && code <= -200 && code > -300) || (name && name[1].startsWith('ERR_CERT_'))) {
          return `The secure connection to ${where} couldn’t be verified.`;
        }
        return host ? `Vitrine couldn’t load ${where}. Check your connection; Vitrine will keep trying.` : 'Vitrine couldn’t load this page.';
    }
  }

  const title = `${app} can’t be reached`;
  document.title = `${title} · Vitrine`;
  $('offline-title').textContent = title;
  $('offline-desc').textContent = explain();

  const detail = $('offline-detail');
  const detailParts = [];
  if (desc) detailParts.push(desc.replace(/^net::/, ''));
  if (code != null) detailParts.push(String(code).replace('-', '−'));
  if (detailParts.length) {
    detail.textContent = detailParts.join(' · ');
    detail.classList.toggle('is-code', /^(net::)?ERR_[A-Z_]+$/.test(desc) || !desc);
    detail.title = target ? target.href : '';
    detail.hidden = false;
  }

  /* ---------- Open in browser ---------- */

  const bridge = window.__vitrine;
  const openBtn = $('open-browser');
  if (target && bridge && typeof bridge.openExternal === 'function') {
    openBtn.hidden = false;
    openBtn.addEventListener('click', () => {
      try { bridge.openExternal(target.href); } catch (_) { /* bridge went away */ }
    });
  }

  /* ---------- Retry with backoff ---------- */

  if (!target) return; // nothing we can safely navigate to

  const retryBtn = $('retry-now');
  const status = $('retry-status');
  const statusText = $('retry-text');
  const bar = $('retry-bar');
  const live = $('retry-live');
  const KEY = 'vitrine-offline:' + target.href;

  // Each failed retry reloads this page, so remember how many attempts we've made (for 5 minutes).
  function loadAttempt() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(KEY) || 'null');
      if (saved && Date.now() - saved.t < 5 * 60 * 1000) return Math.max(0, saved.n | 0);
    } catch (_) { /* storage unavailable */ }
    return 0;
  }
  function saveAttempt(n) {
    try { sessionStorage.setItem(KEY, JSON.stringify({ n, t: Date.now() })); } catch (_) { /* ignore */ }
  }

  const attempt = loadAttempt();
  let deadline = 0;
  let total = 0;
  let ticker = 0;
  let leaving = false;

  function announce(text) {
    if (live.textContent !== text) live.textContent = text;
  }

  function setRing(fraction) {
    bar.style.strokeDashoffset = String(CIRCUMFERENCE * (1 - Math.max(0, Math.min(1, fraction))));
  }

  function retry(escalate) {
    if (leaving) return;
    leaving = true;
    clearInterval(ticker);
    saveAttempt(escalate ? attempt + 1 : attempt);
    status.classList.remove('is-waiting');
    status.classList.add('is-busy');
    statusText.textContent = 'Reconnecting…';
    announce('Reconnecting');
    retryBtn.disabled = true;
    location.replace(target.href);
  }

  function tick() {
    const left = deadline - Date.now();
    if (left <= 0) { setRing(1); retry(true); return; }
    setRing(1 - left / (total * 1000));
    const secs = Math.ceil(left / 1000);
    statusText.textContent = `Retrying in ${secs} s`;
  }

  function schedule() {
    clearInterval(ticker);
    status.hidden = false;
    status.classList.remove('is-busy');
    if (navigator.onLine === false) {
      status.classList.add('is-waiting');
      setRing(0.2);
      statusText.textContent = 'Waiting for a connection';
      announce('You’re offline. Vitrine will retry when the connection returns.');
      return;
    }
    status.classList.remove('is-waiting');
    total = STEPS[Math.min(attempt, STEPS.length - 1)];
    deadline = Date.now() + total * 1000;
    announce(`Retrying automatically in ${total} seconds.`);
    tick();
    ticker = setInterval(tick, 250);
  }

  retryBtn.hidden = false;
  retryBtn.addEventListener('click', () => retry(false));
  window.addEventListener('online', () => {
    if (leaving) return;
    clearInterval(ticker);
    status.classList.remove('is-waiting');
    statusText.textContent = 'Back online';
    announce('Back online. Reconnecting.');
    setTimeout(() => retry(false), 600);
  });
  window.addEventListener('offline', () => { if (!leaving) schedule(); });
  // If the page is restored from the back/forward cache, start over cleanly.
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) { leaving = false; retryBtn.disabled = false; schedule(); }
  });

  schedule();
  retryBtn.focus({ preventScroll: true });
})();
