/*
 * Vitrine Theme Lab: behaviour for the tabs, the two mocks and the live Palette / Glass views.
 * Plain script: no modules, no network, no Node. Builds DOM with createElement (never innerHTML).
 */
(function () {
  'use strict';

  const doc = document;
  const root = doc.documentElement;
  const SVGNS = 'http://www.w3.org/2000/svg';
  const $ = (sel, scope) => (scope || doc).querySelector(sel);
  const $$ = (sel, scope) => Array.from((scope || doc).querySelectorAll(sel));
  const darkMQ = matchMedia('(prefers-color-scheme: dark)');
  const reducedMQ = matchMedia('(prefers-reduced-motion: reduce)');
  const motionOK = () => !reducedMQ.matches;

  const store = {
    get(key) { try { return localStorage.getItem(key); } catch (_) { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch (_) { /* private mode, blocked storage */ } },
  };

  /** Element builder: h('div', { class, text, 'aria-x': v, onclick }, ...children). */
  function h(tag, props, ...kids) {
    const el = doc.createElement(tag);
    if (props) {
      for (const key of Object.keys(props)) {
        const v = props[key];
        if (v == null || v === false) continue;
        if (key === 'class') el.className = v;
        else if (key === 'text') el.textContent = v;
        else if (key.startsWith('on') && typeof v === 'function') el.addEventListener(key.slice(2), v);
        else el.setAttribute(key, v === true ? '' : String(v));
      }
    }
    for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid);
    return el;
  }

  function icon(name, extra) {
    const svg = doc.createElementNS(SVGNS, 'svg');
    svg.setAttribute('class', extra ? 'ico ' + extra : 'ico');
    svg.setAttribute('aria-hidden', 'true');
    const use = doc.createElementNS(SVGNS, 'use');
    use.setAttribute('href', '#i-' + name);
    svg.append(use);
    return svg;
  }

  const initials = (name) => name.split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const unquote = (s) => s.trim().replace(/^(['"])(.*)\1$/, '$2');
  const firstFamily = (s) => unquote(s.split(',')[0] || s);
  const pct = (x) => Math.round(x * 100) + '%';

  /* ================================================================== */
  /* Brand assets: vitrine://brand/… only resolves inside Vitrine.       */
  /* ================================================================== */

  function fixBrandUrls() {
    if (location.protocol === 'vitrine:') return;
    const prefix = 'vitrine://brand/';
    for (const el of $$('img[src^="vitrine://brand/"], link[href^="vitrine://brand/"]')) {
      const attr = el.tagName === 'LINK' ? 'href' : 'src';
      el.setAttribute(attr, '../brand/' + el.getAttribute(attr).slice(prefix.length));
    }
  }

  /* ================================================================== */
  /* Theme: read --vitrine-* and react to live changes                  */
  /* ================================================================== */

  const CORE_ROLES = [
    'primary', 'on-primary', 'primary-container', 'on-primary-container',
    'secondary', 'on-secondary', 'secondary-container', 'on-secondary-container',
    'tertiary', 'on-tertiary', 'error', 'on-error',
    'background', 'on-background', 'surface', 'on-surface', 'surface-variant', 'on-surface-variant',
    'surface-container-lowest', 'surface-container-low', 'surface-container', 'surface-container-high', 'surface-container-highest',
    'outline', 'outline-variant', 'inverse-surface', 'inverse-on-surface', 'shadow',
  ];
  const CORE_SET = new Set(CORE_ROLES);

  let theme = null;
  const themeListeners = [];

  function readTheme() {
    const cs = getComputedStyle(root);
    const get = (n) => cs.getPropertyValue(n).trim();
    const opacityRaw = get('--vitrine-opacity');
    const schemeRaw = unquote(get('--vitrine-scheme')).toLowerCase();
    const fromVitrine = schemeRaw === 'dark' || schemeRaw === 'light';
    const sig = [opacityRaw, schemeRaw, darkMQ.matches];
    for (const role of CORE_ROLES) sig.push(get('--vitrine-' + role));
    for (let i = 0; i < 4; i++) sig.push(get('--vitrine-glass-' + i));
    const radius = get('--vitrine-radius');
    const font = get('--vitrine-font');
    const mono = get('--vitrine-mono-font');
    const source = unquote(get('--vitrine-source'));
    sig.push(radius, font, mono, source);
    const opacity = parseFloat(opacityRaw);
    return {
      active: opacityRaw !== '',
      opacity: Number.isFinite(opacity) ? opacity : null,
      scheme: fromVitrine ? schemeRaw : darkMQ.matches ? 'dark' : 'light',
      schemeFromVitrine: fromVitrine,
      radius,
      font,
      mono,
      source,
      sig: sig.join('|'),
    };
  }

  function refreshTheme(force) {
    const next = readTheme();
    if (!force && theme && next.sig === theme.sig) return;
    theme = next;
    const dark = theme.scheme === 'dark';
    root.classList.toggle('standalone', !theme.active);
    // Switch the mocks the way the real sites switch: Outlook puts .dark on <html>,
    // Google Messages puts .dark-theme on <body>. Vitrine's adapters see the same classes.
    root.classList.toggle('dark', dark);
    doc.body.classList.toggle('dark-theme', dark);
    root.dataset.scheme = theme.scheme;
    if (/^\d+(\.\d+)?$/.test(theme.radius)) root.style.setProperty('--lab-radius', theme.radius + 'px');
    else root.style.removeProperty('--lab-radius');
    updateChips();
    for (const fn of themeListeners) fn(theme);
  }

  function opacityLabel(t) {
    if (!t.active || t.opacity == null) return '—';
    return t.opacity >= 1 ? 'opaque' : pct(t.opacity);
  }

  function updateChips() {
    $('#chip-preview').hidden = theme.active;
    const scheme = $('#chip-scheme');
    $('#chip-scheme-value').textContent = theme.scheme;
    scheme.querySelector('use').setAttribute('href', theme.scheme === 'dark' ? '#i-moon' : '#i-sun');
    scheme.title = theme.schemeFromVitrine ? '--vitrine-scheme' : 'prefers-color-scheme (no --vitrine-scheme)';
    $('#chip-opacity').hidden = !theme.active;
    $('#chip-opacity-value').textContent = opacityLabel(theme);
  }

  /* ================================================================== */
  /* Colour maths                                                        */
  /* ================================================================== */

  const probe = h('div', { class: 'lab-probe', 'aria-hidden': 'true' });
  const canvas = doc.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  /** Resolve any CSS colour expression (including var()) to { r, g, b, a } in sRGB. */
  function resolveColor(expr) {
    probe.style.backgroundColor = '';
    probe.style.backgroundColor = expr;
    return parseColor(getComputedStyle(probe).backgroundColor);
  }

  function parseColor(str) {
    const m = /^rgba?\(([^)]+)\)$/i.exec(str || '');
    if (m) {
      const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
      if (parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite)) {
        return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 && Number.isFinite(parts[3]) ? parts[3] : 1 };
      }
    }
    if (!ctx || !str) return null;
    // Anything else (oklch(), color(srgb …), named colours): let canvas convert it to sRGB bytes.
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000';
    ctx.fillStyle = str;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return { r: d[0], g: d[1], b: d[2], a: Math.round((d[3] / 255) * 1000) / 1000 };
  }

  const hex2 = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  const toHex = (c) => '#' + hex2(c.r) + hex2(c.g) + hex2(c.b);
  const fmtColor = (c) => (c.a >= 1 ? toHex(c) : `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${+c.a.toFixed(3)})`);
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const luminance = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  const over = (fg, bg) => (fg.a >= 1 ? fg : {
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  });
  function contrast(fg, bg) {
    const a = luminance(over(fg, bg));
    const b = luminance(bg);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }
  function grade(ratio, kind) {
    if (kind === 'decor') return { label: 'decorative', pass: true };
    if (kind === 'ui') return ratio >= 3 ? { label: 'UI ≥ 3:1', pass: true } : { label: 'UI < 3:1', pass: false };
    if (ratio >= 7) return { label: 'AAA', pass: true };
    if (ratio >= 4.5) return { label: 'AA', pass: true };
    if (ratio >= 3) return { label: 'AA large', pass: true };
    return { label: 'Fail', pass: false };
  }

  /* ================================================================== */
  /* Tabs (WAI-ARIA tabs, automatic activation)                          */
  /* ================================================================== */

  const TABS = ['mail', 'messages', 'palette', 'glass'];
  const tabEls = $$('[role="tab"]');
  const onShow = {};
  let activeTab = null;

  function selectTab(name, opts) {
    const o = opts || {};
    if (!TABS.includes(name)) name = 'mail';
    const tab = tabEls.find((t) => t.dataset.tab === name);
    if (name !== activeTab) {
      activeTab = name;
      closeTransient();
      for (const t of tabEls) {
        const on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        const panel = doc.getElementById(t.getAttribute('aria-controls'));
        panel.hidden = !on;
        panel.classList.remove('is-entering');
        if (on && motionOK() && o.animate !== false) {
          void panel.offsetWidth; // restart the entrance animation
          panel.classList.add('is-entering');
        }
      }
      $('#main').scrollTop = 0;
      if (o.updateHash !== false && location.hash !== '#' + name) {
        try { history.replaceState(null, '', '#' + name); } catch (_) { /* opaque origins */ }
      }
      store.set('vitrine-lab-tab', name);
      if (onShow[name]) onShow[name]();
    }
    if (o.focus) tab.focus();
  }

  function initTabs() {
    for (const t of tabEls) t.addEventListener('click', () => selectTab(t.dataset.tab));
    $('.lab-tabs').addEventListener('keydown', (e) => {
      const i = tabEls.indexOf(e.target);
      if (i < 0) return;
      const n = tabEls.length;
      let j = null;
      if (e.key === 'ArrowRight') j = (i + 1) % n;
      else if (e.key === 'ArrowLeft') j = (i - 1 + n) % n;
      else if (e.key === 'Home') j = 0;
      else if (e.key === 'End') j = n - 1;
      if (j == null) return;
      e.preventDefault();
      selectTab(tabEls[j].dataset.tab, { focus: true });
    });
    window.addEventListener('hashchange', () => {
      const name = location.hash.slice(1).toLowerCase();
      if (TABS.includes(name)) selectTab(name, { updateHash: false });
    });
    // #mail, #messages, #palette or #glass picks the tab (screenshots and links rely on it);
    // otherwise the last tab used, otherwise Mail.
    const fromHash = location.hash.slice(1).toLowerCase();
    const saved = store.get('vitrine-lab-tab');
    const initial = TABS.includes(fromHash) ? fromHash : TABS.includes(saved) ? saved : 'mail';
    selectTab(initial, { animate: false, updateHash: TABS.includes(fromHash) ? false : undefined });
  }

  function closeTransient() {
    closeMenu(false);
    closeDialog();
    hideTip();
    hideToast(true);
    hideSnack();
  }

  /* ================================================================== */
  /* Fluent portals: menu, dialog, toast, tooltip                        */
  /* ================================================================== */

  let menuState = null;

  function openMenu(trigger, spec) {
    if (menuState && menuState.trigger === trigger) { closeMenu(true); return; }
    closeMenu(false);
    hideTip();
    const portal = $('#portal-menu');
    const items = spec.items.map((it) => {
      if (it === '-') return h('div', { class: 'fui-MenuDivider', role: 'separator' });
      return h('button', {
        class: 'fui-MenuItem',
        type: 'button',
        role: 'menuitem',
        tabindex: '-1',
        'aria-disabled': it.disabled ? 'true' : null,
        onclick: () => {
          if (it.disabled) return;
          closeMenu(true);
          it.run();
        },
      }, it.icon ? icon(it.icon) : null, h('span', { text: it.label }), it.hint ? h('span', { class: 'hint', text: it.hint }) : null);
    });
    const menu = h('div', { class: 'fui-MenuPopover', role: 'menu', 'aria-label': spec.label },
      spec.header ? h('div', { class: 'fui-MenuGroupHeader', 'aria-hidden': 'true', text: spec.header }) : null,
      items);
    portal.replaceChildren(menu);
    portal.hidden = false;

    const r = trigger.getBoundingClientRect();
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    const left = Math.max(8, Math.min(r.left, innerWidth - mw - 8));
    let top = r.bottom + 4;
    if (top + mh > innerHeight - 8) {
      top = Math.max(8, r.top - mh - 4);
      menu.style.transformOrigin = 'bottom left';
    }
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';

    trigger.setAttribute('aria-expanded', 'true');
    menuState = { trigger, menu };
    menu.addEventListener('keydown', onMenuKey);
    doc.addEventListener('pointerdown', onOutsideMenu, true);
    const first = $('[role="menuitem"]', menu);
    if (first) first.focus();
  }

  function onMenuKey(e) {
    const items = $$('[role="menuitem"]', menuState.menu);
    const i = items.indexOf(doc.activeElement);
    const n = items.length;
    switch (e.key) {
      case 'ArrowDown': items[(i + 1) % n].focus(); break;
      case 'ArrowUp': items[(i - 1 + n) % n].focus(); break;
      case 'Home': items[0].focus(); break;
      case 'End': items[n - 1].focus(); break;
      case 'Escape': case 'Tab': closeMenu(true); break;
      default: return;
    }
    e.preventDefault();
  }

  function onOutsideMenu(e) {
    if (!menuState) return;
    if (menuState.menu.contains(e.target) || menuState.trigger.contains(e.target)) return;
    closeMenu(false);
  }

  function closeMenu(restoreFocus) {
    if (!menuState) return;
    const trigger = menuState.trigger;
    menuState = null;
    const portal = $('#portal-menu');
    portal.replaceChildren();
    portal.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    doc.removeEventListener('pointerdown', onOutsideMenu, true);
    if (restoreFocus && trigger.isConnected) trigger.focus();
  }

  let dialogState = null;

  function openDialog(spec) {
    closeMenu(false);
    hideTip();
    const portal = $('#portal-dialog');
    const box = spec.checkbox ? h('input', { type: 'checkbox' }) : null;
    const surface = h('div', {
      class: 'fui-DialogSurface',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'lab-dialog-title',
      'aria-describedby': 'lab-dialog-body',
    },
    h('h2', { class: 'fui-DialogTitle', id: 'lab-dialog-title', text: spec.title }),
    h('div', { class: 'fui-DialogContent', id: 'lab-dialog-body' }, h('p', { text: spec.body })),
    box ? h('label', { class: 'fui-Checkbox' }, box, h('span', { class: 'fui-Checkbox__indicator', 'aria-hidden': 'true' }, icon('check')), h('span', { text: spec.checkbox })) : null,
    h('div', { class: 'fui-DialogActions' },
      h('button', { class: 'fui-Button', type: 'button', 'data-dialog': 'cancel', text: spec.cancel || 'Cancel' }),
      h('button', { class: 'fui-Button is-primary', type: 'button', 'data-dialog': 'ok', text: spec.confirm })));
    const backdrop = h('div', { class: 'fui-DialogSurface__backdrop', 'aria-hidden': 'true', onclick: () => closeDialog() });

    surface.addEventListener('click', (e) => {
      const b = e.target.closest('[data-dialog]');
      if (!b) return;
      const ok = b.dataset.dialog === 'ok';
      const checked = !!(box && box.checked);
      closeDialog();
      if (ok && spec.onConfirm) spec.onConfirm(checked);
    });
    surface.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closeDialog(); return; }
      if (e.key !== 'Tab') return;
      const f = $$('button, input', surface);
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && doc.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
    });

    dialogState = { returnFocus: spec.returnFocus || doc.activeElement };
    portal.replaceChildren(backdrop, surface);
    portal.hidden = false;
    $('#lab').inert = true;
    $('[data-dialog="cancel"]', surface).focus();
  }

  function closeDialog() {
    if (!dialogState) return;
    const back = dialogState.returnFocus;
    dialogState = null;
    const portal = $('#portal-dialog');
    portal.replaceChildren();
    portal.hidden = true;
    $('#lab').inert = false;
    if (back && back.isConnected) back.focus();
  }

  let toastTimer = 0;

  function toast(text, action) {
    const portal = $('#portal-toast');
    clearTimeout(toastTimer);
    const el = h('div', { class: 'fui-Toast' },
      icon(action ? 'check' : 'info'),
      h('span', { text }),
      action ? h('button', { class: 'fui-Link', type: 'button', text: action.label, onclick: () => { hideToast(true); action.run(); } }) : null);
    portal.replaceChildren(el);
    toastTimer = setTimeout(() => hideToast(false), action ? 6000 : 3800);
  }

  function hideToast(now) {
    clearTimeout(toastTimer);
    const portal = $('#portal-toast');
    const el = portal.firstElementChild;
    if (!el) return;
    if (now || !motionOK()) { portal.replaceChildren(); return; }
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 220);
  }

  let tipTimer = 0;
  let tipFor = null;

  function showTip(target) {
    const text = target.dataset.tip;
    if (!text || !target.isConnected) return;
    // Only for buttons whose label is hidden (icon-only, or collapsed by the layout).
    const lbl = $('.lbl', target);
    if (lbl && lbl.offsetParent !== null) return;
    const portal = $('#portal-tooltip');
    const tip = h('div', { class: 'fui-Tooltip', role: 'tooltip', text });
    portal.replaceChildren(tip);
    portal.hidden = false;
    const r = target.getBoundingClientRect();
    const w = tip.offsetWidth;
    const th = tip.offsetHeight;
    let top = r.bottom + 6;
    if (top + th > innerHeight - 6) top = r.top - th - 6;
    const left = Math.max(6, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 6));
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
    tipFor = target;
  }

  function hideTip() {
    clearTimeout(tipTimer);
    tipFor = null;
    const portal = $('#portal-tooltip');
    if (portal && !portal.hidden) {
      portal.replaceChildren();
      portal.hidden = true;
    }
  }

  function initTooltips(scope) {
    scope.addEventListener('pointerover', (e) => {
      const t = e.target.closest('[data-tip]');
      if (t === tipFor) return;
      hideTip();
      if (t) tipTimer = setTimeout(() => showTip(t), 500);
    });
    scope.addEventListener('pointerleave', hideTip);
    scope.addEventListener('pointerdown', hideTip);
    scope.addEventListener('focusin', (e) => {
      const t = e.target.closest('[data-tip]');
      hideTip();
      if (t && t.matches(':focus-visible')) tipTimer = setTimeout(() => showTip(t), 300);
    });
    scope.addEventListener('focusout', hideTip);
    scope.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); });
  }

  /* ================================================================== */
  /* Mail mock (Fluent)                                                  */
  /* ================================================================== */

  const FOLDERS = [
    { id: 'inbox', name: 'Inbox', icon: 'inbox' },
    { id: 'drafts', name: 'Drafts', icon: 'draft' },
    { id: 'sent', name: 'Sent', icon: 'send' },
    { id: 'snoozed', name: 'Snoozed', icon: 'clock' },
    { id: 'archive', name: 'Archive', icon: 'archive' },
    { id: 'deleted', name: 'Deleted', icon: 'trash' },
    { id: 'junk', name: 'Junk', icon: 'junk' },
  ];
  const LABELS = [
    { id: 'roadmap', name: 'Roadmap', color: 'berry' },
    { id: 'design', name: 'Design', color: 'teal' },
    { id: 'travel', name: 'Travel', color: 'marigold' },
    { id: 'receipts', name: 'Receipts', color: 'lavender' },
  ];
  const EMPTY_NOTES = {
    snoozed: 'Snoozed mail comes back here when it’s time.',
    deleted: 'Deleted mail waits here for 30 days.',
    junk: 'Nothing suspicious. Nice.',
    archive: 'Archived conversations show up here.',
  };

  const MAIL = [
    {
      id: 'm1', folder: 'inbox', group: 'Today', from: 'Mara Lindqvist', addr: 'mara@harbor.example', color: 'berry',
      subject: 'Quarterly roadmap sync', time: '9:41', when: 'Today, 9:41 AM', unread: true, labels: ['roadmap'],
      to: 'Ari Tanaka, Devon Okafor', cc: 'Priya Raman', attach: { name: 'Q1-roadmap.pdf', size: '2.4 MB' },
      body: [
        'Hi Ari,',
        'The agenda for Thursday is attached. Three things I’d like us to land before the break:',
        ['Lock the Q1 scope for the glass renderer', 'Agree who owns the palette importers', 'Pick a date for the public preview'],
        'Could we move the platform review to Thursday afternoon so Devon can join after the benchmark run? I’ll bring the updated timeline.',
        'Thanks,\nMara',
      ],
    },
    {
      id: 'm2', folder: 'inbox', group: 'Today', from: 'Devon Okafor', addr: 'devon@harbor.example', color: 'teal',
      subject: 'Re: Glass shader benchmarks', time: '9:12', when: 'Today, 9:12 AM', unread: true,
      to: 'Ari Tanaka', attach: { name: 'bench-run-112.csv', size: '86 KB' },
      body: [
        'Numbers from last night’s run are in. The blur pass is down to 1.8 ms on the older laptops, and the 4K panel no longer drops frames while scrolling.',
        'One regression left: at 125% scale there is still a hairline seam along the top edge. A fix is in review.',
        'Raw results attached.\nDevon',
      ],
    },
    {
      id: 'm3', folder: 'inbox', group: 'Today', from: 'Lumen Design Review', addr: 'review@lumen.example', color: 'lavender',
      subject: 'Critique notes: onboarding flow', time: '8:05', when: 'Today, 8:05 AM', labels: ['design'],
      to: 'Design team',
      body: [
        'Notes and the recording from Friday’s critique are up.',
        'The empty states got the most love. The big open question is whether the palette picker belongs in onboarding at all, or should wait until the first app is installed.',
        'Next critique: Thursday at 3 PM.',
      ],
    },
    {
      id: 'm4', folder: 'inbox', group: 'Yesterday', from: 'Priya Raman', addr: 'priya@harbor.example', color: 'marigold',
      subject: 'Offsite logistics', time: 'Wed', when: 'Yesterday, 4:20 PM', flagged: true, labels: ['travel'],
      to: 'Ari Tanaka, Mara Lindqvist, Devon Okafor',
      body: [
        'Train tickets are booked for the 12th, leaving at 8:10 from platform 4. Hotel confirmations are in the shared folder.',
        'Reply by Friday if you need a different return date and I’ll sort it out.',
        'Priya',
      ],
    },
    {
      id: 'm5', folder: 'inbox', group: 'Yesterday', from: 'Build Robot', addr: 'ci@harbor.example', color: 'steel',
      subject: 'Nightly build passed · #4182', time: 'Wed', when: 'Yesterday, 2:03 AM',
      to: 'Ari Tanaka',
      body: [
        'All 1,204 checks passed in 6 min 12 s.',
        'Artifacts for linux-x64 and linux-arm64 can be downloaded for the next 14 days.',
      ],
    },
    {
      id: 'm6', folder: 'inbox', group: 'Earlier this week', from: 'Theo Marchetti', addr: 'theo@fernmail.example', color: 'pumpkin',
      subject: 'Coffee next week?', time: 'Mon', when: 'Monday, 6:47 PM', unread: true,
      to: 'Ari Tanaka',
      body: [
        'I’m in town Tuesday through Thursday next week. There’s a new place by the canal I’ve been meaning to try. Are you free one morning?',
        'Theo',
      ],
    },
    {
      id: 'm7', folder: 'inbox', group: 'Earlier this week', from: 'Fernwood Print Co.', addr: 'orders@fernwood.example', color: 'seafoam',
      subject: 'Your invoice INV-2291', time: 'Mon', when: 'Monday, 10:15 AM', labels: ['receipts'],
      to: 'Ari Tanaka', attach: { name: 'INV-2291.pdf', size: '112 KB' },
      body: [
        'Thanks for your order. Your posters ship on Monday, and the invoice is attached for your records.',
        'Questions about the order? Just reply to this email.',
      ],
    },
    {
      id: 'm8', folder: 'inbox', group: 'Earlier this week', from: 'Sam Iyer', addr: 'sam@harbor.example', color: 'lilac',
      subject: 'Hiring plan draft', time: 'Sun', when: 'Sunday, 9:30 PM',
      to: 'Ari Tanaka',
      body: [
        'First pass at the Q1 hiring plan: two roles in platform, one in design. Comments welcome before I share it more widely.',
        'Sam',
      ],
    },
    {
      id: 'd1', folder: 'drafts', group: 'Today', from: 'Ari Tanaka', addr: 'ari@harbor.example', color: 'cornflower', draft: true,
      subject: 'Re: Offsite logistics', time: '8:58', when: 'Today, 8:58 AM', to: 'Priya Raman',
      body: ['Thanks Priya! I’ll take the later train back if that still works…'],
    },
    {
      id: 's1', folder: 'sent', group: 'Yesterday', from: 'Ari Tanaka', addr: 'ari@harbor.example', color: 'cornflower',
      subject: 'Palette importer notes', time: 'Wed', when: 'Yesterday, 11:02 AM', to: 'Mara Lindqvist',
      body: ['Quick notes from the importer spike: matugen and pywal are straightforward, wallust needs a small shim for its template format.', 'More on Thursday.', 'Ari'],
    },
    {
      id: 'a1', folder: 'archive', group: 'Last week', from: 'Ines Duarte', addr: 'ines@fernmail.example', color: 'peach',
      subject: 'Photos from the coast', time: 'Nov 18', when: '18 November, 7:12 PM', to: 'Ari Tanaka',
      body: ['A few favourites from the weekend. The one of the lighthouse at dusk is going on my wall.', 'Ines'],
    },
  ];

  const mail = {
    folder: 'inbox',
    label: null,
    selected: 'm1',
    query: '',
    unreadOnly: false,
    layout: 'wide',
    view: 'list',
    railCollapsed: false,
    railOpen: false,
    skipConfirm: false,
  };
  let mailEl = null;

  const mailById = (id) => MAIL.find((m) => m.id === id) || null;
  const folderName = (id) => (FOLDERS.find((f) => f.id === id) || { name: id }).name;
  const mailPreview = (m) => m.body
    .filter((p) => typeof p === 'string' && !/^(hi|hello|hey)\b[^.!?]*,$/i.test(p))
    .join(' ')
    .replace(/\s+/g, ' ');

  function visibleMail() {
    const q = mail.query.trim().toLowerCase();
    return MAIL.filter((m) => {
      const inScope = mail.label ? (m.labels || []).includes(mail.label) && m.folder !== 'deleted' : m.folder === mail.folder;
      if (!inScope) return false;
      if (mail.unreadOnly && !m.unread && m.id !== mail.selected) return false;
      return !q || (m.from + ' ' + m.subject + ' ' + mailPreview(m)).toLowerCase().includes(q);
    });
  }

  function renderFolders() {
    $('#mail-folders').replaceChildren(...FOLDERS.map((f) => {
      const n = f.id === 'drafts'
        ? MAIL.filter((m) => m.folder === 'drafts').length
        : MAIL.filter((m) => m.folder === f.id && m.unread).length;
      return h('li', null, h('button', {
        class: 'mail-folder',
        type: 'button',
        'data-folder': f.id,
        'data-tip': f.name,
        'aria-current': !mail.label && mail.folder === f.id ? 'true' : null,
      },
      icon(f.icon),
      h('span', { class: 'lbl', text: f.name }),
      n ? h('span', { class: f.id === 'drafts' ? 'fui-CounterBadge is-tint' : 'fui-CounterBadge' }, String(n),
        h('span', { class: 'sr-only', text: f.id === 'drafts' ? ' drafts' : ' unread' })) : null));
    }));
    $('#mail-labels').replaceChildren(...LABELS.map((l) => h('li', null, h('button', {
      class: 'mail-folder',
      type: 'button',
      'data-label': l.id,
      'data-color': l.color,
      'aria-current': mail.label === l.id ? 'true' : null,
    }, h('span', { class: 'mail-label-dot', 'aria-hidden': 'true' }), h('span', { class: 'lbl', text: l.name })))));
  }

  function renderMailList() {
    const rows = $('#mail-rows');
    const items = visibleMail();
    if (!items.some((m) => m.id === mail.selected)) mail.selected = items.length ? items[0].id : null;
    const scope = mail.label ? (LABELS.find((l) => l.id === mail.label) || {}).name : folderName(mail.folder);
    $('#mail-list-title').textContent = mail.query ? `Results in ${scope}` : scope;

    if (!items.length) {
      rows.replaceChildren(h('div', { class: 'mail-empty', role: 'presentation' },
        icon(mail.query ? 'search' : 'inbox'),
        h('strong', { text: mail.query ? 'No matches' : mail.unreadOnly ? 'All caught up' : `Nothing in ${scope}` }),
        h('span', { text: mail.query ? 'Try a different search.' : mail.unreadOnly ? 'No unread mail here.' : EMPTY_NOTES[mail.folder] || 'Nothing here yet.' })));
      return;
    }

    const groups = [];
    for (const m of items) {
      let g = groups.find((x) => x.name === m.group);
      if (!g) groups.push((g = { name: m.group, items: [] }));
      g.items.push(m);
    }
    rows.replaceChildren(...groups.map((g, gi) => {
      const id = 'mail-group-' + gi;
      return h('div', { role: 'group', 'aria-labelledby': id },
        h('div', { class: 'mail-group-label', id, role: 'presentation', text: g.name }),
        g.items.map(mailRow));
    }));
  }

  function mailRow(m) {
    const selected = m.id === mail.selected;
    const label = [m.unread ? 'Unread' : '', m.draft ? 'Draft' : m.from, m.subject, m.time, m.attach ? 'has attachment' : '', m.flagged ? 'flagged' : '']
      .filter(Boolean).join(', ');
    return h('div', {
      class: m.draft ? 'mail-row is-draft' : 'mail-row',
      role: 'option',
      id: 'mail-opt-' + m.id,
      'data-id': m.id,
      'data-unread': m.unread ? 'true' : null,
      'aria-selected': String(selected),
      'aria-label': label,
      tabindex: selected ? '0' : '-1',
    },
    h('span', { class: 'fui-Avatar', 'data-color': m.color, 'aria-hidden': 'true', text: initials(m.from) }),
    h('div', { class: 'mail-row-main', 'aria-hidden': 'true' },
      h('div', { class: 'mail-row-line' },
        h('span', { class: 'mail-row-from', text: m.draft ? 'Draft' : m.from }),
        h('span', { class: 'mail-row-time', text: m.time })),
      h('div', { class: 'mail-row-line' },
        h('span', { class: 'mail-row-subj', text: m.subject }),
        m.attach || m.flagged ? h('span', { class: 'mail-row-icons' }, m.attach ? icon('clip') : null, m.flagged ? icon('flag', 'is-flag') : null) : null),
      h('div', { class: 'mail-row-prev', text: mailPreview(m) })));
  }

  function renderReader() {
    const pane = $('#mail-read');
    const m = mailById(mail.selected);
    if (!m) {
      pane.removeAttribute('aria-labelledby');
      pane.setAttribute('aria-label', 'Reading pane');
      pane.replaceChildren(
        h('div', { class: 'mail-read-head' },
          h('button', { class: 'fui-Button is-subtle is-icon mail-back', type: 'button', 'aria-label': 'Back to message list', 'data-tip': 'Back', onclick: () => setMailView('list', true) }, icon('back'))),
        h('div', { class: 'mail-empty' }, icon('mail'), h('strong', { text: 'Nothing selected' }), h('span', { text: 'Pick a message to read it here.' })));
      return;
    }
    const first = m.draft ? m.to.split(' ')[0] : m.from.split(' ')[0];
    const tags = (m.labels || []).map((id) => {
      const l = LABELS.find((x) => x.id === id);
      return l ? h('span', { class: 'fui-Badge', 'data-color': l.color, text: l.name }) : null;
    });
    if (m.flagged) tags.push(h('span', { class: 'fui-Badge is-outline' }, icon('flag'), 'Flagged'));
    if (m.draft) tags.push(h('span', { class: 'fui-Badge is-outline', text: 'Draft' }));

    const actions = h('div', { class: 'mail-msg-actions' },
      actionButton('reply', 'Reply', () => focusReply()),
      actionButton('reply-all', 'Reply all', () => focusReply()),
      actionButton('forward', 'Forward', () => toast('Forwarding isn’t part of the preview.')),
      actionButton('more', 'More actions', (btn) => openMenu(btn, {
        label: 'More actions',
        items: [
          { label: m.unread ? 'Mark as read' : 'Mark as unread', icon: 'mail-read', run: () => { m.unread = !m.unread; refreshMail(); focusMore(); } },
          { label: m.flagged ? 'Clear flag' : 'Flag', icon: 'flag', run: () => { m.flagged = !m.flagged; refreshMail(); focusMore(); } },
          { label: 'Report junk', icon: 'junk', disabled: m.folder === 'junk', run: () => moveMail(m, 'junk') },
          '-',
          { label: 'Print', icon: 'file', disabled: true, run: () => {} },
          { label: 'View source', icon: 'browser', disabled: true, run: () => {} },
        ],
      }), { haspopup: true }));

    const body = h('div', { class: 'mail-msg-body' },
      m.body.map((p) => (Array.isArray(p)
        ? h('ul', null, p.map((li) => h('li', { text: li })))
        : h('p', null, p.split('\n').map((line, i) => (i ? [h('br'), line] : line))))),
      m.attach ? h('button', {
        class: 'mail-attach',
        type: 'button',
        'aria-label': `Attachment ${m.attach.name}, ${m.attach.size}`,
        onclick: () => toast(`${m.attach.name} is part of the mock. There’s nothing to open.`),
      },
      h('span', { class: 'mail-attach-ico', 'aria-hidden': 'true' }, icon('file')),
      h('span', { class: 'mail-attach-text', 'aria-hidden': 'true' },
        h('span', { class: 'mail-attach-name', text: m.attach.name }),
        h('span', { class: 'mail-attach-size', text: m.attach.size }))) : null);

    const replyInput = h('input', { type: 'text', id: 'mail-reply-input', placeholder: `Reply to ${first}…`, 'aria-label': `Reply to ${m.draft ? m.to : m.from}`, autocomplete: 'off' });
    const reply = h('form', {
      class: 'mail-reply',
      onsubmit: (e) => {
        e.preventDefault();
        if (!replyInput.value.trim()) { replyInput.focus(); return; }
        replyInput.value = '';
        toast('This is a preview, so the reply wasn’t sent.');
      },
    },
    h('label', { class: 'fui-Input' }, replyInput),
    h('button', { class: 'fui-Button is-primary is-icon', type: 'submit', 'aria-label': 'Send reply', 'data-tip': 'Send' }, icon('send')));

    pane.removeAttribute('aria-label');
    pane.setAttribute('aria-labelledby', 'mail-read-subj');
    pane.replaceChildren(
      h('div', { class: 'mail-read-head' },
        h('button', { class: 'fui-Button is-subtle is-icon mail-back', type: 'button', 'aria-label': 'Back to message list', 'data-tip': 'Back', onclick: () => setMailView('list', true) }, icon('back')),
        h('div', { class: 'mail-read-title' },
          h('h2', { class: 'mail-read-subj', id: 'mail-read-subj', text: m.subject }),
          h('div', { class: 'mail-read-tags' }, tags))),
      h('div', { class: 'mail-read-scroll' },
        h('div', { class: 'mail-msg' },
          h('div', { class: 'mail-msg-head' },
            h('span', { class: 'fui-Avatar is-large', 'data-color': m.color, 'aria-hidden': 'true', text: initials(m.from) }),
            h('div', { class: 'mail-msg-who' },
              h('div', { class: 'mail-msg-from' }, m.from + ' ', m.addr ? h('span', { text: `<${m.addr}>` }) : null),
              h('div', { class: 'mail-msg-to', text: 'To: ' + m.to + (m.cc ? ' · Cc: ' + m.cc : '') })),
            h('div', { class: 'mail-msg-side' }, h('span', { class: 'mail-msg-time', text: m.when }), actions)),
          body)),
      reply);
  }

  function actionButton(name, label, run, opts) {
    const btn = h('button', {
      class: 'fui-Button is-subtle is-icon',
      type: 'button',
      'aria-label': label,
      'data-tip': label,
      'aria-haspopup': opts && opts.haspopup ? 'menu' : null,
      'aria-expanded': opts && opts.haspopup ? 'false' : null,
    }, icon(name));
    btn.addEventListener('click', () => run(btn));
    return btn;
  }

  function focusMore() {
    const btn = $('#mail-read .mail-msg-actions [aria-haspopup="menu"]');
    if (btn) btn.focus();
  }

  function focusReply() {
    const input = $('#mail-reply-input');
    if (input) input.focus();
  }

  function syncMailCommands() {
    const m = mailById(mail.selected);
    for (const b of $$('.mail-cmd [data-cmd]')) {
      if (b.dataset.cmd !== 'new' && b.dataset.cmd !== 'move') b.disabled = !m;
    }
    $('#mail-move').disabled = !m;
    const readLabel = m && !m.unread ? 'Mark unread' : 'Mark read';
    $('#mail-read-label').textContent = readLabel;
    $('[data-cmd="read"]').dataset.tip = readLabel;
    const flag = $('[data-cmd="flag"]');
    flag.setAttribute('aria-pressed', String(!!(m && m.flagged)));
  }

  function refreshMail() {
    renderFolders();
    renderMailList();
    renderReader();
    syncMailCommands();
  }

  function selectMail(id, opts) {
    const o = opts || {};
    const m = mailById(id);
    if (!m) return;
    mail.selected = id;
    if (m.unread) m.unread = false;
    refreshMail();
    if (o.open && mail.layout === 'narrow') setMailView('read', o.focus);
    else if (o.focus) { const row = doc.getElementById('mail-opt-' + id); if (row) row.focus(); }
  }

  function moveMail(m, folder) {
    const from = m.folder;
    if (from === folder) return;
    const before = visibleMail().map((x) => x.id);
    const index = before.indexOf(m.id);
    m.folder = folder;
    const after = visibleMail().filter((x) => x.id !== m.id);
    mail.selected = after.length ? after[Math.min(Math.max(index, 0), after.length - 1)].id : null;
    if (mail.layout === 'narrow') setMailView('list');
    refreshMail();
    toast(`Moved to ${folderName(folder)}`, {
      label: 'Undo',
      run: () => { m.folder = from; mail.selected = m.id; refreshMail(); },
    });
  }

  function askDelete(trigger) {
    const m = mailById(mail.selected);
    if (!m) return;
    if (m.folder === 'deleted') { toast('It’s already in Deleted.'); return; }
    if (mail.skipConfirm) { moveMail(m, 'deleted'); return; }
    openDialog({
      title: 'Delete this conversation?',
      body: `“${m.subject}” will move to Deleted. You can restore it from there for 30 days.`,
      checkbox: 'Don’t ask me again',
      confirm: 'Delete',
      returnFocus: trigger,
      onConfirm: (checked) => {
        if (checked) mail.skipConfirm = true;
        moveMail(m, 'deleted');
      },
    });
  }

  function railMode() {
    if (mail.layout === 'wide') return mail.railCollapsed ? 'icons' : 'full';
    if (mail.railOpen) return 'overlay';
    return mail.layout === 'medium' ? 'icons' : 'hidden';
  }

  function applyMailLayout() {
    const mode = railMode();
    mailEl.dataset.layout = mail.layout;
    mailEl.dataset.rail = mode;
    mailEl.dataset.view = mail.view;
    $('#mail-rail-toggle').setAttribute('aria-expanded', String(mode === 'full' || mode === 'overlay'));
  }

  function setMailView(view, focus) {
    mail.view = view;
    mailEl.dataset.view = view;
    if (!focus) return;
    if (view === 'list') {
      const row = doc.getElementById('mail-opt-' + mail.selected) || $('#mail-rows [role="option"]');
      if (row) row.focus();
    } else {
      const back = $('#mail-read .mail-back');
      if (back) back.focus();
    }
  }

  function closeRail(focusToggle) {
    if (!mail.railOpen) return;
    mail.railOpen = false;
    applyMailLayout();
    if (focusToggle) $('#mail-rail-toggle').focus();
  }

  function initMail() {
    mailEl = $('#mail');
    const rows = $('#mail-rows');

    $('#mail-rail-toggle').addEventListener('click', () => {
      if (mail.layout === 'wide') mail.railCollapsed = !mail.railCollapsed;
      else mail.railOpen = !mail.railOpen;
      applyMailLayout();
      if (mail.railOpen) {
        const current = $('#mail-rail .mail-folder[aria-current="true"]') || $('#mail-rail .mail-folder');
        if (current) current.focus();
      }
    });
    $('#mail-scrim').addEventListener('click', () => closeRail(false));
    mailEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && mail.railOpen) { e.preventDefault(); closeRail(true); }
    });

    $('#mail-rail').addEventListener('click', (e) => {
      const f = e.target.closest('[data-folder]');
      const l = e.target.closest('[data-label]');
      if (!f && !l) return;
      if (f) { mail.folder = f.dataset.folder; mail.label = null; }
      else { mail.label = l.dataset.label; }
      mail.selected = null;
      mail.view = 'list';
      mail.railOpen = false;
      applyMailLayout();
      refreshMail();
    });

    rows.addEventListener('click', (e) => {
      const opt = e.target.closest('[role="option"]');
      if (opt) selectMail(opt.dataset.id, { focus: true, open: true });
    });
    rows.addEventListener('keydown', (e) => {
      const opts = $$('[role="option"]', rows);
      if (!opts.length) return;
      const current = e.target.closest('[role="option"]');
      const i = opts.indexOf(current);
      let j = null;
      switch (e.key) {
        case 'ArrowDown': j = Math.min(i + 1, opts.length - 1); break;
        case 'ArrowUp': j = Math.max(i - 1, 0); break;
        case 'Home': j = 0; break;
        case 'End': j = opts.length - 1; break;
        case 'Enter': case ' ':
          if (current) { e.preventDefault(); selectMail(current.dataset.id, { focus: true, open: true }); }
          return;
        case 'Delete':
          if (current) { e.preventDefault(); askDelete(current); }
          return;
        default: return;
      }
      e.preventDefault();
      selectMail(opts[j].dataset.id, { focus: true });
    });

    $('.mail-cmd').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cmd]');
      if (!btn || btn.disabled) return;
      const m = mailById(mail.selected);
      switch (btn.dataset.cmd) {
        case 'new': toast('Compose isn’t part of the preview, so nothing is sent.'); break;
        case 'delete': askDelete(btn); break;
        case 'archive': if (m) moveMail(m, 'archive'); break;
        case 'read': if (m) { m.unread = !m.unread; refreshMail(); } break;
        case 'flag': if (m) { m.flagged = !m.flagged; refreshMail(); } break;
        case 'move':
          if (!m) break;
          openMenu(btn, {
            label: 'Move to folder',
            header: 'Move to',
            items: ['inbox', 'archive', 'snoozed', 'junk']
              .filter((id) => id !== m.folder)
              .map((id) => ({ label: folderName(id), icon: FOLDERS.find((f) => f.id === id).icon, run: () => moveMail(m, id) }))
              .concat(['-', { label: 'New folder…', icon: 'plus', disabled: true, run: () => {} }]),
          });
          break;
        default: break;
      }
    });

    $('#mail-search').addEventListener('input', (e) => { mail.query = e.target.value; renderMailList(); renderReader(); syncMailCommands(); });
    $('#mail-unread-only').addEventListener('change', (e) => { mail.unreadOnly = e.target.checked; refreshMail(); });

    initTooltips(mailEl);

    new ResizeObserver((entries) => {
      const w = entries[0].contentRect.width;
      if (!w) return; // hidden tab
      const layout = w >= 1040 ? 'wide' : w >= 700 ? 'medium' : 'narrow';
      if (layout === mail.layout) return;
      mail.layout = layout;
      mail.railOpen = false;
      applyMailLayout();
    }).observe(mailEl);

    applyMailLayout();
    refreshMail();
  }

  /* ================================================================== */
  /* Messages mock (Material 3)                                          */
  /* ================================================================== */

  const CONVS = [
    {
      id: 'c1', name: 'Juniper Hale', tone: 'blue', time: '9:52', unread: true, status: 'Active now',
      thread: [
        { day: 'Today · 9:38 AM' },
        { dir: 'in', text: 'Are we still on for dinner tonight?' },
        { dir: 'out', text: 'Yes! I booked the place by the canal for 7.' },
        { dir: 'out', text: 'They’re holding the table by the window for us.', meta: 'Read 9:44' },
        { dir: 'in', text: 'Perfect. I’ll bring the film photos from the trip.' },
        { dir: 'in', text: 'Sounds perfect, see you at 7!' },
      ],
    },
    {
      id: 'c2', name: 'Climbing crew', group: [['NO', 'green'], ['KM', 'orange']], time: '9:30', unread: true, status: '4 members', quiet: true,
      thread: [
        { day: 'Today · 8:02 AM' },
        { dir: 'in', who: 'Kofi', text: 'Wall at 6 tomorrow?' },
        { dir: 'out', text: 'I’m in. Bringing the new chalk bag.' },
        { dir: 'in', who: 'Noor', text: 'Same. Who’s bringing the extra rope?' },
      ],
    },
    {
      id: 'c3', name: 'Mara Lindqvist', tone: 'pink', time: '8:14', status: 'Active 20 min ago',
      thread: [
        { day: 'Today · 8:10 AM' },
        { dir: 'in', text: 'Can you send me the deck before the sync?' },
        { dir: 'out', text: 'Sending it now', meta: 'Delivered' },
      ],
    },
    {
      id: 'c4', name: 'Kofi Mensah', tone: 'orange', time: 'Yesterday', status: 'Active yesterday',
      thread: [
        { day: 'Yesterday · 6:40 AM' },
        { dir: 'in', text: 'That sunrise from the ridge was unreal' },
        { dir: 'out', text: 'Worth the 5 AM start. Barely.' },
      ],
    },
    {
      id: 'c5', name: 'Ines Duarte', tone: 'purple', time: 'Wed', status: 'Active Wednesday',
      thread: [
        { day: 'Wednesday · 5:15 PM' },
        { dir: 'in', text: 'Did the parcel arrive?' },
        { dir: 'out', text: 'It did, thank you! The ceramics survived the trip.' },
        { dir: 'in', text: 'Phew. Enjoy them!' },
      ],
    },
    {
      id: 'c6', name: 'Harbor Pharmacy', tone: 'cyan', time: 'Tue', status: 'Business', quiet: true,
      thread: [
        { day: 'Tuesday · 11:20 AM' },
        { dir: 'in', text: 'Your order is ready to collect at the Canal Street branch. Reply STOP to opt out.' },
      ],
    },
    {
      id: 'c7', name: 'Leo Park', tone: 'yellow', time: 'Mon', status: 'Active Monday',
      thread: [
        { day: 'Monday · 9:05 PM' },
        { dir: 'out', text: 'Did you finish the book?' },
        { dir: 'in', text: 'Last chapter tonight. No spoilers!' },
      ],
    },
    {
      id: 'c8', name: 'Spoke & Gear', tone: 'green', time: 'Sun', status: 'Business', quiet: true,
      thread: [
        { day: 'Sunday · 2:30 PM' },
        { dir: 'in', text: 'Your bike service is booked for Saturday at 10:00. See you then!' },
      ],
    },
  ];
  const REPLIES = [
    'Love that.',
    'Ha, fair point.',
    'On it. Give me ten minutes.',
    'Can’t wait!',
    'Sounds good to me.',
    'Deal. See you there.',
  ];

  const gm = { selected: 'c1', query: '', layout: 'wide', view: 'thread', typing: null, replyCount: 0 };
  const convById = (id) => CONVS.find((c) => c.id === id) || null;
  const lastMessage = (c) => { for (let i = c.thread.length - 1; i >= 0; i--) if (!c.thread[i].day) return c.thread[i]; return null; };
  function snippet(c) {
    const m = lastMessage(c);
    if (!m) return '';
    if (m.dir === 'out') return 'You: ' + m.text;
    return m.who ? `${m.who}: ${m.text}` : m.text;
  }

  function gmAvatar(c, id) {
    if (c.group) {
      return h('span', { class: 'gm-avatar is-group', id, 'aria-hidden': 'true' },
        c.group.map(([t, tone]) => h('span', { 'data-tone': tone, text: t })));
    }
    return h('span', { class: 'gm-avatar', id, 'data-tone': c.tone, 'aria-hidden': 'true', text: initials(c.name) });
  }

  function renderConvs() {
    const list = $('#gm-list');
    const q = gm.query.trim().toLowerCase();
    const items = CONVS.filter((c) => !q || (c.name + ' ' + snippet(c)).toLowerCase().includes(q));
    const anySelected = items.some((c) => c.id === gm.selected);
    list.replaceChildren(...items.map((c, i) => {
      const selected = c.id === gm.selected;
      return h('mws-conversation-list-item', {
        role: 'option',
        id: 'gm-opt-' + c.id,
        'data-id': c.id,
        'data-unread': c.unread ? 'true' : null,
        'aria-selected': String(selected),
        tabindex: selected || (!anySelected && i === 0) ? '0' : '-1',
      },
      gmAvatar(c),
      h('div', { class: 'gm-conv-text' },
        h('div', { class: 'gm-conv-line' },
          h('span', { class: 'gm-conv-name', text: c.name }),
          h('span', { class: 'gm-conv-time', text: c.time })),
        h('div', { class: 'gm-conv-line' },
          h('span', { class: 'gm-conv-snippet', text: snippet(c) }),
          c.unread ? h('span', { class: 'gm-unread-dot' }, h('span', { class: 'sr-only', text: 'Unread' })) : null)));
    }));
    if (!items.length) list.append(h('p', { class: 'gm-day', role: 'presentation', text: 'No conversations match.' }));
  }

  function renderThread() {
    const c = convById(gm.selected);
    const log = $('#gm-thread');
    if (!c) { log.replaceChildren(); return; }
    $('#gm-thread-name').textContent = c.name;
    const status = $('#gm-thread-status');
    status.textContent = gm.typing === c.id ? 'Typing…' : c.status;
    status.classList.toggle('is-away', c.status !== 'Active now' && gm.typing !== c.id);
    $('#gm-thread-avatar').replaceWith(gmAvatar(c, 'gm-thread-avatar'));

    const msgs = c.thread;
    const nodes = msgs.map((m, i) => {
      if (m.day) return h('div', { class: 'gm-day', text: m.day });
      const prev = msgs[i - 1];
      const next = msgs[i + 1];
      const first = !prev || !!prev.day || prev.dir !== m.dir || prev.who !== m.who;
      const last = !next || !!next.day || next.dir !== m.dir || next.who !== m.who;
      const node = h('div', { class: `gm-msg ${m.dir}${first ? ' first' : ''}${last ? ' last' : ''}${m.isNew ? ' is-new' : ''}` },
        first && m.who ? h('span', { class: 'gm-meta', 'aria-hidden': 'true', text: m.who }) : null,
        h('mws-message-part-content', null,
          h('span', { class: 'sr-only', text: m.dir === 'out' ? 'You: ' : (m.who || c.name) + ': ' }),
          m.text),
        m.meta ? h('span', { class: 'gm-meta', text: m.meta }) : null);
      m.isNew = false;
      return node;
    });
    if (gm.typing === c.id) {
      nodes.push(h('div', { class: 'gm-msg in first last is-new' },
        h('mws-message-part-content', null,
          h('span', { class: 'gm-typing-dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
          h('span', { class: 'sr-only', text: c.name + ' is typing' }))));
    }
    log.replaceChildren(...nodes);
    log.scrollTop = log.scrollHeight;
  }

  function selectConv(id, opts) {
    const o = opts || {};
    const c = convById(id);
    if (!c) return;
    gm.selected = id;
    c.unread = false;
    renderConvs();
    renderThread();
    if (o.open && gm.layout === 'narrow') setGmView('thread', o.focus);
    else if (o.focus) { const opt = doc.getElementById('gm-opt-' + id); if (opt) opt.focus(); }
  }

  function setGmView(view, focus) {
    gm.view = view;
    $('#gm').dataset.view = view;
    if (!focus) return;
    if (view === 'list') {
      const opt = doc.getElementById('gm-opt-' + gm.selected) || $('#gm-list [role="option"]');
      if (opt) opt.focus();
    } else {
      $('#gm-compose-input').focus();
    }
  }

  let snackTimer = 0;
  function snack(text) {
    const bar = $('#gm-snackbar');
    $('#gm-snackbar-text').textContent = text;
    bar.hidden = false;
    bar.style.animation = 'none';
    void bar.offsetWidth;
    bar.style.animation = '';
    clearTimeout(snackTimer);
    snackTimer = setTimeout(hideSnack, 4000);
  }
  function hideSnack() {
    clearTimeout(snackTimer);
    const bar = $('#gm-snackbar');
    if (bar) bar.hidden = true;
  }

  function sendMessage(text) {
    const c = convById(gm.selected);
    if (!c) return;
    for (const m of c.thread) if (m.dir === 'out') delete m.meta;
    const msg = { dir: 'out', text, meta: 'Sending…', isNew: true };
    c.thread.push(msg);
    c.time = 'Now';
    renderThread();
    renderConvs();
    setTimeout(() => {
      msg.meta = 'Delivered';
      if (gm.selected === c.id) renderThread();
    }, 700);
    if (c.quiet) return;
    const reply = REPLIES[gm.replyCount++ % REPLIES.length];
    setTimeout(() => {
      msg.meta = 'Read';
      gm.typing = c.id;
      if (gm.selected === c.id) renderThread();
    }, 1300);
    setTimeout(() => {
      if (gm.typing === c.id) gm.typing = null;
      c.thread.push({ dir: 'in', text: reply, isNew: true });
      c.time = 'Now';
      if (gm.selected !== c.id) c.unread = true;
      if (gm.selected === c.id) renderThread();
      renderConvs();
    }, 3100);
  }

  function initMessages() {
    const app = $('#gm');
    const list = $('#gm-list');
    const input = $('#gm-compose-input');
    const send = $('#gm-send');

    list.addEventListener('click', (e) => {
      const opt = e.target.closest('[role="option"]');
      if (opt) selectConv(opt.dataset.id, { focus: true, open: true });
    });
    list.addEventListener('keydown', (e) => {
      const opts = $$('[role="option"]', list);
      if (!opts.length) return;
      const current = e.target.closest('[role="option"]');
      const i = opts.indexOf(current);
      let j = null;
      switch (e.key) {
        case 'ArrowDown': j = Math.min(i + 1, opts.length - 1); break;
        case 'ArrowUp': j = Math.max(i - 1, 0); break;
        case 'Home': j = 0; break;
        case 'End': j = opts.length - 1; break;
        case 'Enter': case ' ':
          if (current) { e.preventDefault(); selectConv(current.dataset.id, { focus: true, open: true }); }
          return;
        default: return;
      }
      e.preventDefault();
      selectConv(opts[j].dataset.id, { focus: true });
    });

    $('#gm-search').addEventListener('input', (e) => { gm.query = e.target.value; renderConvs(); });
    $('#gm-back').addEventListener('click', () => setGmView('list', true));
    input.addEventListener('input', () => { send.disabled = !input.value.trim(); });
    $('#gm-compose').addEventListener('submit', (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      send.disabled = true;
      sendMessage(text);
      input.focus();
    });

    app.addEventListener('click', (e) => {
      const b = e.target.closest('[data-snack]');
      if (b) snack(b.dataset.snack);
    });
    $('#gm-snackbar-close').addEventListener('click', hideSnack);

    new ResizeObserver((entries) => {
      const w = entries[0].contentRect.width;
      if (!w) return;
      const layout = w >= 640 ? 'wide' : 'narrow';
      if (layout === gm.layout) return;
      gm.layout = layout;
      app.dataset.layout = layout;
    }).observe(app);

    renderConvs();
    renderThread();
  }

  /* ================================================================== */
  /* Palette view                                                        */
  /* ================================================================== */

  // [group, role, paired role, kind]. kind: undefined = text contrast, 'ui' = 3:1 non-text, 'decor' = no requirement.
  const SWATCHES = [
    ['accent', 'primary', 'on-primary'], ['accent', 'on-primary', 'primary'],
    ['accent', 'primary-container', 'on-primary-container'], ['accent', 'on-primary-container', 'primary-container'],
    ['accent', 'secondary', 'on-secondary'], ['accent', 'on-secondary', 'secondary'],
    ['accent', 'secondary-container', 'on-secondary-container'], ['accent', 'on-secondary-container', 'secondary-container'],
    ['accent', 'tertiary', 'on-tertiary'], ['accent', 'on-tertiary', 'tertiary'],
    ['accent', 'tertiary-container', 'on-tertiary-container', null, true], ['accent', 'on-tertiary-container', 'tertiary-container', null, true],
    ['accent', 'error', 'on-error'], ['accent', 'on-error', 'error'],
    ['accent', 'error-container', 'on-error-container', null, true], ['accent', 'on-error-container', 'error-container', null, true],
    ['surface', 'background', 'on-background'], ['surface', 'on-background', 'background'],
    ['surface', 'surface', 'on-surface'], ['surface', 'on-surface', 'surface'],
    ['surface', 'surface-variant', 'on-surface-variant'], ['surface', 'on-surface-variant', 'surface-variant'],
    ['surface', 'surface-dim', 'on-surface', null, true], ['surface', 'surface-bright', 'on-surface', null, true],
    ['surface', 'surface-container-lowest', 'on-surface'], ['surface', 'surface-container-low', 'on-surface'],
    ['surface', 'surface-container', 'on-surface'], ['surface', 'surface-container-high', 'on-surface'],
    ['surface', 'surface-container-highest', 'on-surface'],
    ['line', 'outline', 'surface', 'ui'], ['line', 'outline-variant', 'surface', 'decor'],
    ['line', 'inverse-surface', 'inverse-on-surface'], ['line', 'inverse-on-surface', 'inverse-surface'],
    ['line', 'inverse-primary', 'inverse-surface', null, true],
    ['line', 'shadow', 'surface', 'decor'], ['line', 'scrim', 'surface', 'decor', true],
  ];
  const roleExpr = (role) => (CORE_SET.has(role) ? `var(--lab-${role})` : `var(--vitrine-${role})`);

  let paletteDirty = true;
  let paletteRendered = false;

  function renderPalette() {
    paletteDirty = false;
    const t = theme;
    $('#pal-notice').hidden = t.active;
    const facts = [];
    if (!t.active) facts.push(['Palette', 'Vitrine brand']);
    if (t.source) facts.push(['Source', t.source]);
    facts.push(['Scheme', t.scheme + (t.schemeFromVitrine ? '' : ' (system)')]);
    facts.push(['Opacity', opacityLabel(t)]);
    facts.push(['Radius', t.radius ? (/^\d+(\.\d+)?$/.test(t.radius) ? t.radius + 'px' : t.radius) : '14px']);
    facts.push(['Font', t.font ? firstFamily(t.font) : 'system']);
    if (t.mono) facts.push(['Mono', firstFamily(t.mono)]);
    $('#pal-facts').replaceChildren(...facts.map(([k, v]) => h('div', { class: 'fact' }, h('dt', { text: k }), h('dd', { text: v, title: v }))));

    const lists = {};
    for (const ul of $$('#panel-palette .swatches')) {
      lists[ul.dataset.group] = ul;
      ul.replaceChildren();
      ul.classList.toggle('is-intro', !paletteRendered && motionOK());
    }
    const surface = resolveColor('var(--lab-surface)') || { r: 0, g: 0, b: 0, a: 1 };
    let n = 0;
    for (const [group, role, pair, kind, optional] of SWATCHES) {
      if (optional && (!t.active || getComputedStyle(root).getPropertyValue('--vitrine-' + role).trim() === '')) continue;
      if (!CORE_SET.has(pair) && getComputedStyle(root).getPropertyValue('--vitrine-' + pair).trim() === '') continue;
      const bg = resolveColor(roleExpr(role));
      const fg = resolveColor(roleExpr(pair));
      if (!bg || !fg) continue;
      const base = over(bg, surface);
      const ratio = contrast(fg, base);
      const g = grade(ratio, kind);
      const chip = h('div', { class: 'swatch-chip' },
        h('span', { class: 'swatch-sample', 'aria-hidden': 'true', text: 'Aa' }),
        h('span', { class: 'swatch-ratio', text: ratio.toFixed(2) + ':1' }));
      chip.style.background = roleExpr(role);
      chip.style.color = roleExpr(pair);
      const li = h('li', { class: 'swatch', title: `--vitrine-${role} with --vitrine-${pair}` },
        chip,
        h('div', { class: 'swatch-meta' },
          h('code', { class: 'swatch-name', text: role }),
          h('span', { class: 'swatch-hex', text: fmtColor(bg) }),
          h('span', { class: 'swatch-pair' },
            kind === 'decor' ? `vs ${pair}` : `with ${pair} · `,
            kind === 'decor' ? null : h('b', { class: g.pass ? 'is-pass' : 'is-fail', text: g.label }))));
      li.style.setProperty('--i', String(n++));
      lists[group].append(li);
    }
    renderLayers($('#pal-layers'));
    paletteRendered = true;
  }

  const LAYERS = [
    { name: 'Window', desc: 'The window background, the most see-through layer.' },
    { name: 'Sidebars', desc: 'Rails, folder and conversation lists, headers.' },
    { name: 'Content', desc: 'Reading panes, threads, cards and inputs.' },
    { name: 'Menus & dialogs', desc: 'Popovers, menus and dialogs. Nearly opaque, so they read over anything.' },
  ];

  function renderLayers(list) {
    list.replaceChildren(...LAYERS.map((layer, i) => {
      const c = resolveColor(`var(--lab-glass-${i})`);
      return h('li', { class: 'layer', 'data-layer': String(i) },
        h('span', { class: 'layer-swatch checker', 'aria-hidden': 'true' }),
        h('div', { class: 'layer-text' },
          h('div', { class: 'layer-name' }, h('span', { text: `${i} · ${layer.name}` }), h('code', { text: `--vitrine-glass-${i}` })),
          h('p', { class: 'layer-desc', text: layer.desc })),
        h('div', { class: 'layer-val' },
          h('span', { class: 'layer-alpha', text: c ? pct(c.a) : '—' }, h('span', { class: 'sr-only', text: ' opaque' })),
          h('span', { class: 'layer-rgba', text: c ? fmtColor(c) : 'n/a' })));
    }));
  }

  /* ================================================================== */
  /* Glass view                                                          */
  /* ================================================================== */

  let glassDirty = true;

  function renderGlass() {
    glassDirty = false;
    renderLayers($('#glass-layers'));
    $('#glass-live').textContent = theme.active ? `Live · opacity ${opacityLabel(theme)}` : 'Brand fallback values';
  }

  function initGlass() {
    const layers = $('#glass-layers');
    const highlight = (n) => {
      for (const el of $$('#panel-glass .stack-pane, #glass-layers .layer')) el.classList.toggle('is-hot', n != null && el.dataset.layer === n);
    };
    layers.addEventListener('pointerover', (e) => {
      const li = e.target.closest('.layer');
      highlight(li ? li.dataset.layer : null);
    });
    layers.addEventListener('pointerleave', () => highlight(null));
  }

  /* ================================================================== */
  /* Boot                                                                */
  /* ================================================================== */

  function boot() {
    fixBrandUrls();
    doc.body.append(probe);

    themeListeners.push(() => {
      paletteDirty = true;
      glassDirty = true;
      if (activeTab === 'palette') renderPalette();
      if (activeTab === 'glass') renderGlass();
    });
    refreshTheme(true);

    onShow.palette = () => { if (paletteDirty) renderPalette(); };
    onShow.glass = () => { if (glassDirty) renderGlass(); };

    initMail();
    initMessages();
    initGlass();
    initTabs();

    window.addEventListener('resize', () => { closeMenu(false); hideTip(); });
    $('#main').addEventListener('scroll', () => { closeMenu(false); hideTip(); }, { passive: true });

    // The theme is injected by the main process and re-injected live (palette changes, opacity
    // shortcuts). Insert-CSS leaves no DOM trace, so poll the computed variables. It is cheap.
    setInterval(() => { if (!doc.hidden) refreshTheme(false); }, 1000);
    doc.addEventListener('visibilitychange', () => { if (!doc.hidden) refreshTheme(false); });
    window.addEventListener('load', () => refreshTheme(false));
    darkMQ.addEventListener('change', () => refreshTheme(true));
  }

  boot();
})();
