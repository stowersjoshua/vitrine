/*
 * About Vitrine: vitrine://app/about.html?version=&electron=&chrome=&app=  (v= works for version too)
 * Values from the query string are written with textContent only.
 */
(function () {
  'use strict';

  const P = window.VitrinePage;
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const clean = (s) => (s || '').trim().replace(/^v(?=\d)/, '').slice(0, 64);

  const ua = navigator.userAgent;
  const version = clean(params.get('v') || params.get('version'));
  const electron = clean(params.get('electron')) || ((/Electron\/([\d.]+)/.exec(ua) || [])[1] || '');
  const chrome = clean(params.get('chrome')) || ((/Chrome\/([\d.]+)/.exec(ua) || [])[1] || '');
  const appName = (params.get('app') || '').trim().slice(0, 80);

  if (version) $('v-app').textContent = version;
  if (appName) { $('v-for').textContent = appName; $('row-for').hidden = false; }
  if (electron) { $('v-electron').textContent = electron; $('row-electron').hidden = false; }
  if (chrome) { $('v-chrome').textContent = chrome; $('row-chrome').hidden = false; }
  document.title = version ? `About Vitrine ${version}` : 'About Vitrine';

  const lockup = $('about-lockup');
  P.onTheme((t) => {
    const file = t.scheme === 'light' ? 'lockup-light.svg' : 'lockup-dark.svg';
    const src = P.brandUrl(file);
    if (lockup.getAttribute('src') !== src) lockup.setAttribute('src', src);
    $('palette-name').textContent = t.active ? `Your ${t.scheme} palette` : 'Brand palette';
    $('palette-glass').textContent = !t.active || t.opacity == null ? '' : t.opacity >= 1 ? 'glass off' : `opacity ${Math.round(t.opacity * 100)}%`;
  });

  // The about window is a small dialog: Escape closes it.
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.defaultPrevented) window.close();
  });
})();
