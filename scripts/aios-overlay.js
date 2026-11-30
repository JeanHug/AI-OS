/**
 * aios-overlay.js — surcouche AI OS posée sur l'interface noVNC classique.
 *
 *   - le bouton flottant plein écran (26 px, déplaçable) ; APPUI LONG = menu
 *     d'outils en grille (3 par ligne) ; jusqu'à 3 icônes forment une fine
 *     barre compacte qui remplace le bouton ;
 *   - les outils : plein écran, clavier au tap (mode), curseur de défilement
 *     (mode — le curseur n'apparaît QUE quand le mode est lancé), copier,
 *     coller, presse-papier appareil → VM, VM → appareil — TOUT passe par le
 *     canal VNC lui-même (UI.rfb) : zéro latence ;
 *   - le DÉFILEMENT : fin curseur vertical en bas à droite (poignée petite) ;
 *     vers le haut = défile vers le bas, vers le bas = vers le haut ; vitesse
 *     exponentielle selon l'écart au centre ; lâché, il revient au milieu.
 *     La molette agit à la position du DERNIER CLIC. Aucun geste intercepté ;
 *   - RECONNEXION SUPERVISÉE EN CONTINU (case noVNC cochée + relance toutes
 *     les 3 s si besoin) : la page reste stable, jamais « chargée à l'infini » ;
 *   - l'adaptation du bureau à la zone VISIBLE (plein écran compris), avec
 *     recalage automatique ; l'écran qui ne s'éteint pas ; une aide brève.
 */
(function () {
  'use strict';

  var API = 'https://ai-os.hugdu77777.workers.dev';

  try {
    localStorage.setItem('reconnect', 'true');
    localStorage.setItem('reconnect_delay', '3000');
  } catch (e) {}

  // -------------------------------------------------------------------------
  // Jeton de bureau
  // -------------------------------------------------------------------------
  function getSig() {
    try {
      var q = new URLSearchParams(location.search).get('s');
      if (q) return q;
      var saved = JSON.parse(localStorage.getItem('aios.sig') || 'null');
      if (saved && saved.v && (!saved.exp || saved.exp > Math.floor(Date.now() / 1000))) return saved.v;
    } catch (e) {}
    var m = document.cookie.match(/(?:^|;\s*)aios_t=([^;]+)/);
    if (m) { try { return decodeURIComponent(m[1]); } catch (e) {} }
    if (window.name && window.name.indexOf('aios:') === 0) return window.name.slice(5);
    return '';
  }
  var sig = getSig();
  function apiUrl(path) {
    return API + path + (sig ? (path.indexOf('?') >= 0 ? '&' : '?') + 's=' + encodeURIComponent(sig) : '');
  }

  // -------------------------------------------------------------------------
  // Accès direct à la connexion VNC (window.__aiosUI injecté côté page)
  // -------------------------------------------------------------------------
  // ---- Auto-guérison : si le script module a été perdu (injection ancienne),
  // on le régénère nous-mêmes ; et un repli local rend la molette utilisable
  // même si aucun module ne s'exécute jamais.
  function ensureModule() {
    if ((window.__aiosUI && window.__aiosC2E) || window.__aiosModTried) return;
    window.__aiosModTried = true;
    try {
      var m = document.createElement('script');
      m.type = 'module';
      m.textContent = 'import UI from "./app/ui.js"; import { clientToElement } from "./core/util/element.js";' +
        ' window.__aiosUI = UI; window.__aiosC2E = clientToElement;';
      document.head.appendChild(m);
    } catch (e) {}
    window.__aiosModTried = false; // réessai possible tant que rien n'arrive
  }
  function localC2E(x, y, elem) {
    var b = elem.getBoundingClientRect();
    var w = elem.width || b.width || 1, h = elem.height || b.height || 1;
    var px = (x - b.left) * (w / (b.width || 1));
    var py = (y - b.top) * (h / (b.height || 1));
    return {
      x: Math.max(0, Math.min(w - 1, Math.round(px))),
      y: Math.max(0, Math.min(h - 1, Math.round(py))),
    };
  }
  ensureModule();
  setInterval(ensureModule, 1500);

  function rfbObj() { return (window.__aiosUI && window.__aiosUI.rfb) || null; }
  function canvasEl() { return document.querySelector('#noVNC_container canvas'); }
  function toFb(cx, cy) {
    var c = canvasEl(), r = rfbObj();
    if (!c) return { x: Math.round(cx), y: Math.round(cy) };
    var b = c.getBoundingClientRect();
    var fw = (r && r._fbWidth) || b.width, fh = (r && r._fbHeight) || b.height;
    return {
      x: Math.max(0, Math.round((cx - b.left) * (fw / (b.width || 1)))),
      y: Math.max(0, Math.round((cy - b.top) * (fh / (b.height || 1)))),
    };
  }

  function el(html) {
    var d = document.createElement('div');
    d.innerHTML = html.trim();
    return d.firstChild;
  }
  function svg(paths, size) {
    return '<svg viewBox="0 0 24 24" width="' + (size || 15) + '" height="' + (size || 15) +
      '" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block">' +
      paths + '</svg>';
  }

  // -------------------------------------------------------------------------
  // Les 7 outils
  // -------------------------------------------------------------------------
  var TOOLS = [
    { id: 'fs', label: 'Plein écran', mode: true,
      icon: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>' },
    { id: 'kb', label: 'Clavier au tap', mode: true,
      icon: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M6 14h12"/>' },
    { id: 'scroll', label: 'Curseur de défilement', mode: true,
      icon: '<path d="M8 5l4-3 4 3M8 19l4 3 4-3M12 2v20"/>' },
    { id: 'copy', label: 'Copier', mode: false,
      icon: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M4 16V6a2 2 0 0 1 2-2h10"/>' },
    { id: 'paste', label: 'Coller', mode: false,
      icon: '<path d="M9 4h6v3H9zM7 5H5v15h14V5h-2M9 12h6M9 16h6"/>' },
    { id: 'clip2vm', label: 'Presse-papier vers la VM', mode: false,
      icon: '<path d="M12 3v10M8 9l4 4 4-4M4 17h16"/>' },
    { id: 'clip2dev', label: 'Presse-papier vers l’appareil', mode: false,
      icon: '<path d="M12 21V11M8 15l4-4 4 4M4 7h16"/>' },
  ];

  function loadSel() {
    try {
      var v = JSON.parse(localStorage.getItem('aios.bar') || '[]');
      return Array.isArray(v) ? v.filter(function (id) {
        return TOOLS.some(function (t) { return t.id === id; });
      }).slice(0, 3) : [];
    } catch (e) { return []; }
  }
  function loadMode(id) {
    try { return localStorage.getItem('aios.mode.' + id) === '1'; } catch (e) { return false; }
  }
  function saveMode(id, on) {
    try { localStorage.setItem('aios.mode.' + id, on ? '1' : '0'); } catch (e) {}
  }

  var selected = loadSel();
  var modes = { kb: loadMode('kb'), scroll: loadMode('scroll') };

  var pill = el('<div id="aios-pill"></div>');
  var bar = el('<div id="aios-bar"></div>');
  var menu = el('<div id="aios-menu"></div>');
  var tuto = el(
    '<div id="aios-tuto"><div class="card"><h2>Piloter le bureau au doigt</h2><ul>' +
    '<li>Tapez pour cliquer, glissez pour déplacer — noVNC gère les clics nativement.</li>' +
    '<li>Appui LONG sur le bouton : le menu d’outils (jusqu’à 3 icônes dans la barre).</li>' +
    '<li>Activez le mode « curseur » : un fin curseur en bas à droite fait défiler (vers le haut = descendre, vitesse selon l’écart).</li>' +
    '<li>Le bureau épouse votre écran, plein écran compris ; la reconnexion est automatique.</li>' +
    '</ul><button id="aios-tutook">Compris</button></div></div>'
  );
  pill.setAttribute('style', 'position:fixed;top:calc(10px + env(safe-area-inset-top));left:50%;transform:translateX(-50%);' +
    'z-index:2000;background:rgba(0,0,0,.62);border:1px solid rgba(255,255,255,.18);border-radius:999px;padding:6px 14px;' +
    'font-size:12.5px;font-family:system-ui,sans-serif;color:#eee;opacity:0;transition:opacity .35s;pointer-events:none;white-space:nowrap');
  menu.setAttribute('style', 'position:fixed;z-index:2200;display:none;grid-template-columns:repeat(3,auto);justify-items:start;align-items:start;gap:4px;' +
    'background:rgba(16,16,16,.96);border:1px solid rgba(255,255,255,.22);border-radius:12px;padding:8px;box-sizing:border-box');
  tuto.setAttribute('style', 'position:fixed;inset:0;z-index:2300;display:none;background:rgba(0,0,0,.78);place-items:center;padding:22px');
  var tstyle = document.createElement('style');
  tstyle.textContent = '#aios-tuto.aios-show{display:grid}' +
    '#aios-tuto .card{background:#161616;border:1px solid rgba(255,255,255,.2);border-radius:18px;padding:22px;max-width:400px;font-family:system-ui,sans-serif;color:#eee}' +
    '#aios-tuto h2{margin:0 0 14px;font-size:18px;font-weight:600}' +
    '#aios-tuto ul{margin:0 0 18px;padding-left:20px}' +
    '#aios-tuto li{margin:8px 0;font-size:14px;line-height:1.45;color:#ddd}' +
    '#aios-tuto button{width:100%;min-width:0;height:46px;border-radius:12px;border:0;background:#2b5fc7;color:#fff;font-size:15px;-webkit-appearance:none;appearance:none}';
  document.head.appendChild(tstyle);
  document.body.appendChild(pill);
  document.body.appendChild(bar);
  document.body.appendChild(menu);
  document.body.appendChild(tuto);

  function say(msg, ms) {
    pill.textContent = msg;
    pill.style.opacity = '1';
    clearTimeout(say._t);
    say._t = setTimeout(function () { pill.style.opacity = '0'; }, ms || 2200);
  }
  function buzz(m) { try { navigator.vibrate && navigator.vibrate(m); } catch (e) {} }

  // -------------------------------------------------------------------------
  // Actions — canal VNC direct (instantané) ; l'API est le repli.
  // -------------------------------------------------------------------------
  var KEYSYM = { ctrl: 0xffe3, c: 0x63, v: 0x76, x: 0x78, a: 0x61 };
  var CODE = { ctrl: 'ControlLeft', c: 'KeyC', v: 'KeyV', x: 'KeyX', a: 'KeyA' };
  function sendChord(letter) {
    var r = rfbObj();
    if (r && typeof r.sendKey === 'function') {
      try {
        r.sendKey(KEYSYM.ctrl, CODE.ctrl, true);
        r.sendKey(KEYSYM[letter], CODE[letter], true);
        r.sendKey(KEYSYM[letter], CODE[letter], false);
        r.sendKey(KEYSYM.ctrl, CODE.ctrl, false);
        return true;
      } catch (e) {}
    }
    return false;
  }
  function apiPost(path, body) {
    return fetch(apiUrl(path), {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify(body || {}),
    }).then(function (r) { return r.json(); });
  }

  function toggleFs() {
    buzz(12);
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(function () {});
    } else {
      document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(function () {});
    }
  }
  var kbLift = null;
  function liftBar() {
    var vv = window.visualViewport;
    if (!vv) return;
    if (!kbLift) {
      kbLift = { y: bar.style.top, x: bar.style.left, right: bar.style.right, pos: barPos, vh: vv.height };
    }
    var h = bar.getBoundingClientRect().height || 30;
    bar.style.top = Math.max(4, vv.offsetTop + vv.height - h - 10) + 'px';
    bar.style.right = 'auto';
    if (!bar.style.left) bar.style.left = Math.max(4, window.innerWidth - 40) + 'px';
  }
  function unliftBar() {
    if (!kbLift) return;
    var s = kbLift; kbLift = null;
    bar.style.top = s.y || ''; bar.style.left = s.x || ''; bar.style.right = s.right || '';
    barPos = s.pos;
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', function () {
      if (!kbLift) return;
      var vv = window.visualViewport;
      if (vv.height > kbLift.vh - 40) unliftBar(); // clavier refermé
      else liftBar();
    });
  }
  function blurKb() {
    unliftBar();
    var t = document.getElementById('noVNC_keyboardinput');
    if (t && document.activeElement === t) { try { t.blur(); } catch (e) {} }
  }
  function openKb() {
    // Le mode « clavier au tap » est la SEULE autorisation d'ouvrir.
    if (!modes.kb) return;
    var t = document.getElementById('noVNC_keyboardinput');
    if (!t) return;
    try {
      if (document.activeElement === t) t.blur();
      t.focus({ preventScroll: true });
    } catch (e) {}
    liftBar(); // la barre ne monte QUE ici : clic + mode clavier actif
  }
  // Toute autre source de focus (noVNC, clic, code parasite) est neutralisée :
  // sans le mode, le clavier ne s'ouvre JAMAIS.
  document.addEventListener('focusin', function (e) {
    if (e.target && e.target.id === 'noVNC_keyboardinput' && !modes.kb) blurKb();
  }, true);
  function doCopy() {
    if (sendChord('c')) { buzz(8); say('Copié dans la VM'); return; }
    apiPost('/api/desktop/keys', { key: 'ctrl+c' }).then(function () { buzz(8); say('Copié dans la VM'); });
  }
  function doPaste() {
    if (sendChord('v')) { buzz(8); say('Collé dans la VM'); return; }
    apiPost('/api/desktop/keys', { key: 'ctrl+v' }).then(function () { buzz(8); say('Collé dans la VM'); });
  }
  var vmClip = '';
  function hookClip() {
    var r = rfbObj();
    if (!r || hookClip.done || !r.addEventListener) return;
    hookClip.done = true;
    try {
      r.addEventListener('clipboard', function (e) {
        try { vmClip = (e.detail && e.detail.text) || vmClip; } catch (err) {}
      });
    } catch (e) {}
  }
  setInterval(hookClip, 700);
  function doClip2vm() {
    try {
      navigator.clipboard.readText().then(function (t) {
        t = t || '';
        var r = rfbObj();
        if (r && typeof r.clipboardPasteFrom === 'function') {
          try { r.clipboardPasteFrom(t); buzz(8); say('Presse-papier envoyé dans la VM'); return; } catch (e) {}
        }
        return apiPost('/api/desktop/clipboard', { text: t }).then(function () {
          buzz(8); say('Presse-papier envoyé dans la VM');
        });
      }).catch(function () { say('Lecture du presse-papier refusée'); });
    } catch (e) { say('Lecture du presse-papier refusée'); }
  }
  function doClip2dev() {
    var ok = function () { buzz(8); say('Presse-papier copié sur l’appareil'); };
    if (vmClip) {
      navigator.clipboard.writeText(vmClip).then(ok).catch(function () { say('Écriture refusée'); });
      return;
    }
    fetch(apiUrl('/api/desktop/clipboard'), { method: 'GET' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        return navigator.clipboard.writeText((d && d.text) || '').then(ok);
      })
      .catch(function () { say('Écriture refusée'); });
  }
  function runTool(id) {
    if (id === 'ia') { openIA(); return; }
    if (id === 'fs') { toggleFs(); return; }
    if (id === 'kb') {
      modes.kb = !modes.kb; saveMode('kb', modes.kb);
      if (!modes.kb) blurKb();
      say(modes.kb ? 'Clavier au tap : activé' : 'Clavier au tap : désactivé');
      renderBar(); buzz(8); return;
    }
    if (id === 'scroll') {
      modes.scroll = !modes.scroll; saveMode('scroll', modes.scroll);
      applyScroll();
      say(modes.scroll ? 'Curseur de défilement : affiché' : 'Curseur de défilement : masqué');
      renderBar(); buzz(8); return;
    }
    if (id === 'copy') { doCopy(); return; }
    if (id === 'paste') { doPaste(); return; }
    if (id === 'clip2vm') { doClip2vm(); return; }
    if (id === 'clip2dev') { doClip2dev(); return; }
  }

  // -------------------------------------------------------------------------
  // Fin curseur de défilement (bas droite) — VISIBLE seulement en mode
  // -------------------------------------------------------------------------
  var track = el('<div id="aios-scroll"></div>');
  var knob = el('<div id="aios-scrollknob"></div>');
  track.appendChild(knob);
  track.setAttribute('style', 'position:fixed;right:6px;bottom:calc(46px + env(safe-area-inset-bottom));z-index:2050;' +
    'width:26px;height:33vh;min-height:150px;max-height:300px;border-radius:13px;background:rgba(0,0,0,.30);' +
    'border:1px solid rgba(255,255,255,.30);touch-action:none;opacity:.42;transition:opacity .2s;box-sizing:border-box;display:none');
  knob.setAttribute('style', 'position:absolute;left:2px;right:2px;height:26px;top:calc(50% - 13px);border-radius:8px;' +
    'background:rgba(255,255,255,.78);transition:top .25s ease,background .2s;touch-action:none');
  document.body.appendChild(track);
  function applyScroll() {
    track.style.display = modes.scroll ? 'block' : 'none';
    endScroll();
  }

  var lastCX = null, lastCY = null;
  window.addEventListener('click', function (e) {
    // « Position du dernier clic » = uniquement les clics sur l'écran distant.
    var c = canvasEl();
    if (c && (e.target === c || c.contains(e.target))) {
      lastCX = e.clientX; lastCY = e.clientY;
    }
  }, true);

  var sdrag = null;

  // ---- Mode « Diriger » (défaut) : on pose une ANCRE molette au dernier clic
  // (exactement le clic-molette de Windows) ; l'écart du doigt éloigne la
  // souris de l'ancre, et c'est l'APPLICATION elle-même qui anime un
  // défilement continu et proportionnel — aucun « cran », aucune latence par
  // événement : une seule image réseau par frame.
  var anchorState = null, glideRAF = null, glideTarget = null;

  function anchorPoint() {
    var r = rfbObj(), c = canvasEl();
    if (!r || !c) return null;
    var b = c.getBoundingClientRect();
    var cx = (lastCX == null ? b.left + b.width / 2 : lastCX);
    var cy = (lastCY == null ? b.top + b.height / 2 : lastCY);
    var conv = window.__aiosC2E || localC2E;
    try { return conv(cx, cy, c); } catch (e) { return null; }
  }
  function anchorPress() {
    var r = rfbObj(), pos = anchorPoint();
    if (!r || !pos) return false;
    try {
      var bm = r._mouseButtonMask || 0;
      r._handleMouseButton(pos.x, pos.y, bm | 2);    // molette enfoncée = ancre
      anchorState = { x: pos.x, y: pos.y, bm: bm, cx: pos.x, cy: pos.y };
      return true;
    } catch (e) { return false; }
  }
  function anchorGlide(tx, ty) {
    if (!anchorState) return;
    glideTarget = { x: tx, y: ty };
    if (glideRAF != null) return;
    glideRAF = requestAnimationFrame(function step() {
      glideRAF = null;
      if (!anchorState || !glideTarget) return;
      var a = anchorState;
      a.cx += (glideTarget.x - a.cx) * 0.22;   // lissage « dirigé lentement »
      a.cy += (glideTarget.y - a.cy) * 0.22;
      var r = rfbObj();
      if (r) {
        try {
          r._handleMouseButton(Math.round(a.cx), Math.round(a.cy), a.bm | 2);
        } catch (e) {}
      }
      if (Math.abs(glideTarget.x - a.cx) > 0.6 || Math.abs(glideTarget.y - a.cy) > 0.6) {
        glideRAF = requestAnimationFrame(step);
      }
    });
  }
  function anchorRelease() {
    if (glideRAF != null) { cancelAnimationFrame(glideRAF); glideRAF = null; }
    glideTarget = null;
    if (!anchorState) return;
    var r = rfbObj(), a = anchorState;
    anchorState = null;
    if (!r) return;
    try {
      r._handleMouseButton(a.x, a.y, a.bm | 2);  // retour à l'ancre
      r._handleMouseButton(a.x, a.y, a.bm);      // relâchement de la molette
    } catch (e) {}
  }
  // L'écart du doigt -> la distance à l'ancre, en courbe EXPONENTIELLE
  // (très doux près du centre, rapide au bout de la glissière).
  function offsetToPx(off, half) {
    var ratio = Math.min(1, Math.abs(off) / (half || 1));
    return (Math.exp(2.4 * ratio) - 1) / (Math.exp(2.4) - 1) * 260;
  }

  function wheelAt(dir) {
    // EXACTEMENT « déplacer la souris vers un point + utiliser la molette » :
    // même conversion que noVNC (clientToElement), même appel interne
    // (_handleMouseButton) et même séquence de masque que le gestionnaire de
    // molette natif : bmask | (1<<3) pour monter, | (1<<4) pour descendre,
    // puis relâchement.
    var r = rfbObj(), c = canvasEl();
    var pos = null;
    if (c) {
      var b = c.getBoundingClientRect();
      var cx = (lastCX == null ? b.left + b.width / 2 : lastCX);
      var cy = (lastCY == null ? b.top + b.height / 2 : lastCY);
      var conv = window.__aiosC2E || localC2E;
      try { pos = conv(cx, cy, c); } catch (e) {}
    }
    if (r && pos && typeof r._handleMouseButton === 'function') {
      try {
        var bm = r._mouseButtonMask || 0;
        var m = dir < 0 ? 8 : 16;                     // 8 = molette haut, 16 = bas
        r._handleMouseButton(pos.x, pos.y, bm | m);   // molette pressée au point
        r._handleMouseButton(pos.x, pos.y, bm);       // molette relâchée
        return;
      } catch (e) {}
    }
    // Repli universel : la molette par xdotool, au même point — ne dépend
    // d'aucun module ni d'aucun objet interne.
    var p = pos || toFb(lastCX == null ? window.innerWidth / 2 : lastCX,
                        lastCY == null ? window.innerHeight / 2 : lastCY);
    apiPost('/api/desktop/mouse', {
      action: 'scroll', direction: dir < 0 ? 'up' : 'down',
      x: Math.round(p.x), y: Math.round(p.y), amount: 1,
    });
  }
  // ---- Moteur de défilement CONTINU : 50 Hz + accumulation fractionnelle ----
  // Plus aucun « cran » isolé : le flux de crans est continu, et le relâchement
  // lance une inertie naturelle (façon appareil natif).
  var mTimer = null, mAcc = 0, mPerTick = 0;
  function motionSet(perTick) {
    mPerTick = perTick;
    if (mTimer == null) {
      mTimer = setInterval(function () {
        mAcc += mPerTick;
        while (Math.abs(mAcc) >= 1) {
          var n = Math.trunc(mAcc);
          mAcc -= n;
          wheelAt(n > 0 ? 1 : -1);
        }
      }, 16);
    }
  }
  function motionStop() {
    if (mTimer != null) { clearInterval(mTimer); mTimer = null; }
    mAcc = 0; mPerTick = 0;
  }
  function motionInertia(v0) {
    motionStop();
    mPerTick = v0 * 0.016;
    mTimer = setInterval(function () {
      mPerTick *= 0.945;
      if (Math.abs(mPerTick / 0.016) < 0.8) { motionStop(); return; }
      mAcc += mPerTick;
      while (Math.abs(mAcc) >= 1) {
        var n = Math.trunc(mAcc);
        mAcc -= n;
        wheelAt(n > 0 ? 1 : -1);
      }
    }, 16);
  }
  knob.addEventListener('pointerdown', function (e) {
    e.preventDefault();
    e.stopPropagation();
    try { knob.setPointerCapture(e.pointerId); } catch (err) {}
    var r = track.getBoundingClientRect();
    sdrag = { y0: e.clientY, off: 0, h: r.height, t: Date.now(), vel: 0,
              mode: 'diriger' };
    knob.style.transition = 'none';
    track.style.opacity = '0.95';
    motionStop();
    if (!anchorPress()) sdrag.mode = 'molette'; // sans accès direct : servo
  });
  knob.addEventListener('pointermove', function (e) {
    if (!sdrag) return;
    e.preventDefault();
    var half = sdrag.h / 2 - 13;
    var off = Math.max(-half, Math.min(half, e.clientY - sdrag.y0));
    var now = Date.now(), dt = Math.max(8, now - sdrag.t);
    if (off !== sdrag.off) {
      sdrag.vel = 0.55 * sdrag.vel + 0.45 * ((off - sdrag.off) / dt * 1000); // px/s
    }
    sdrag.t = now;
    sdrag.off = off;
    knob.style.top = (sdrag.h / 2 - 13 + off) + 'px';
    if (sdrag.mode === 'diriger') {
      // On « dirige » : l'écart éloigne la souris de l'ancre, au-dessus
      // comme au-dessous ; maintenir = avancer en continu.
      var mag = offsetToPx(off, sdrag.h / 2 - 13);
      if (anchorState) {
        anchorGlide(anchorState.x, anchorState.y + (off < 0 ? -mag : mag));
      }
      return;
    }
    if (!off) { motionSet(0); return; }
    var ratio = Math.min(1, Math.abs(off) / (half || 1));
    // Vitesse EXPONENTIELLE, plafonnée : très lent près du centre.
    var speed = 0.5 + 28 * (Math.exp(3 * ratio) - 1) / (Math.exp(3) - 1); // crans/s
    var dir = off < 0 ? -1 : 1; // vers le haut = défiler vers le haut (sens voulu)
    motionSet(dir * speed * 0.016); // flux continu
  });
  function endScroll() {
    if (!sdrag) return;
    var half = sdrag.h / 2 - 13;
    var v = sdrag.vel / (half || 1) * 55; // inertie dans le sens du geste (crans/s)
    v = Math.max(-60, Math.min(60, v));
    var mode = sdrag.mode;
    sdrag = null;
    knob.style.transition = 'top .25s ease,background .2s';
    knob.style.top = 'calc(50% - 13px)';
    track.style.opacity = '.42';
    if (mode === 'diriger') { anchorRelease(); return; }
    if (Math.abs(v) > 2.5) motionInertia(v);
    else motionStop();
  }
  knob.addEventListener('pointerup', endScroll);
  knob.addEventListener('pointercancel', endScroll);

  // -------------------------------------------------------------------------
  // Contrôle flottant : bouton rond 26 px OU fine barre compacte
  // -------------------------------------------------------------------------
  var CTRL_STYLE = 'position:fixed;z-index:2100;touch-action:none;box-sizing:border-box;';
  var barPos = null; // position choisie par l'utilisateur (glissement)
  function posStyle() {
    return barPos ? ('left:' + barPos.x + 'px;top:' + barPos.y + 'px;right:auto;') : 'right:10px;top:38%;';
  }

  function renderBar() {
    bar.innerHTML = '';
    if (selected.length === 0) {
      bar.setAttribute('style', CTRL_STYLE + posStyle() +
        'display:flex;gap:3px;padding:2px;border-radius:9px;background:rgba(0,0,0,.72);' +
        'border:1.5px solid rgba(255,255,255,.55);box-shadow:0 3px 10px rgba(0,0,0,.55);opacity:.9');
      var fsBtn = document.createElement('button');
      fsBtn.setAttribute('data-id', 'fs');
      fsBtn.setAttribute('aria-label', 'Plein écran');
      fsBtn.setAttribute('style', 'width:26px;height:26px;min-width:0;min-height:0;padding:0;margin:0;border:0;' +
        'border-radius:50%;flex:0 0 auto;-webkit-appearance:none;appearance:none;font-size:0;line-height:0;' +
        'background:#000;display:flex;align-items:center;justify-content:center;cursor:pointer;box-sizing:border-box');
      fsBtn.innerHTML = svg('<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>', 15);
      bar.appendChild(fsBtn);
      bar.appendChild(mkIaBtn());
    } else {
      bar.setAttribute('style', CTRL_STYLE + posStyle() +
        'display:flex;gap:2px;padding:2px;border-radius:9px;background:rgba(0,0,0,.72);' +
        'border:1.5px solid rgba(255,255,255,.55);box-shadow:0 3px 10px rgba(0,0,0,.55);opacity:.9');
      selected.forEach(function (id) {
        var t = TOOLS.filter(function (x) { return x.id === id; })[0];
        if (!t) return;
        var b = document.createElement('button');
        b.setAttribute('data-id', id);
        b.setAttribute('aria-label', t.label);
        b.setAttribute('style', 'width:26px;height:26px;min-width:0;min-height:0;padding:0;margin:0;border:0;border-radius:6px;flex:0 0 auto;' +
          '-webkit-appearance:none;appearance:none;font-size:0;line-height:0;' +
          'background:transparent;display:flex;align-items:center;justify-content:center;cursor:pointer;box-sizing:border-box');
        if (t.mode && modes[id]) b.style.background = '#2b5fc7';
        b.innerHTML = svg(t.icon, 15);
        bar.appendChild(b);
      });
      bar.appendChild(mkIaBtn()); // l'Agent IA, toujours à l'extrémité droite
    }
  }

  var press = null, moved = false;
  bar.addEventListener('pointerdown', function (e) {
    e.preventDefault();
    e.stopPropagation();
    try { bar.setPointerCapture(e.pointerId); } catch (err) {}
    var r = bar.getBoundingClientRect();
    moved = false;
    press = {
      x0: e.clientX, y0: e.clientY, x: r.left, y: r.top,
      iconId: (e.target.closest && e.target.closest('button[data-id]')) ?
        e.target.closest('button[data-id]').getAttribute('data-id') : null,
    };
    clearTimeout(press.lp);
    press.lp = setTimeout(function () {
      if (press && !moved) {
        press.longpressed = true;
        openMenu();
        buzz(14);
      }
    }, 520);
  });
  bar.addEventListener('pointermove', function (e) {
    if (!press) return;
    var dx = e.clientX - press.x0, dy = e.clientY - press.y0;
    if (!moved && Math.sqrt(dx * dx + dy * dy) < 8) return;
    moved = true;
    clearTimeout(press.lp);
    barPos = {
      x: Math.max(4, Math.min(window.innerWidth - 30, press.x + dx)),
      y: Math.max(4, Math.min(window.innerHeight - 30, press.y + dy)),
    };
    bar.style.left = barPos.x + 'px';
    bar.style.top = barPos.y + 'px';
    bar.style.right = 'auto';
  });
  bar.addEventListener('pointerup', function () {
    if (!press) return;
    clearTimeout(press.lp);
    var lp = press.longpressed, icon = press.iconId;
    press = null;
    if (lp) return;
    if (moved) {
      var r = bar.getBoundingClientRect();
      barPos = { x: r.left, y: r.top };
      try { localStorage.setItem('aios.fspos', JSON.stringify({ x: r.left, y: r.top })); } catch (e) {}
      return;
    }
    if (icon) { runTool(icon); return; }
    if (selected.length === 0) { toggleFs(); return; }
    // Un appui simple n'ouvre JAMAIS le menu : seul l'appui long le déploie.
  });

  try {
    var p = JSON.parse(localStorage.getItem('aios.fspos') || 'null');
    if (p && isFinite(p.x) && isFinite(p.y)) {
      barPos = { x: p.x, y: p.y };
      bar.style.left = p.x + 'px';
      bar.style.top = p.y + 'px';
      bar.style.right = 'auto';
    }
  } catch (e) {}

  // -------------------------------------------------------------------------
  // Menu (appui long) : grille de 3 par ligne, tout en tailles INLINE
  // -------------------------------------------------------------------------
  function openMenu() {
    renderMenu();
    var r = bar.getBoundingClientRect();
    menu.style.display = 'grid';
    var mw = menu.offsetWidth, mh = menu.offsetHeight;
    menu.style.left = Math.max(8, Math.min(window.innerWidth - mw - 8, r.left + r.width / 2 - mw / 2)) + 'px';
    menu.style.top = Math.max(8, Math.min(window.innerHeight - mh - 8, r.top + r.height + 10)) + 'px';
  }
  function renderMenu() {
    menu.innerHTML = '';
    TOOLS.forEach(function (t) {
      var b = document.createElement('button');
      b.setAttribute('data-id', t.id);
      b.setAttribute('aria-label', t.label);
      b.setAttribute('style', 'width:28px;height:28px;min-width:0;min-height:0;padding:0;margin:0;flex:0 0 auto;box-sizing:border-box;' +
        '-webkit-appearance:none;appearance:none;font-size:0;line-height:0;' +
        'border-radius:8px;background:#232323;border:1.5px solid rgba(255,255,255,.14);' +
        'display:flex;align-items:center;justify-content:center;cursor:pointer');
      if (selected.indexOf(t.id) >= 0) {
        b.style.background = '#2b5fc7';
        b.style.borderColor = '#7aa5f0';
      }
      b.innerHTML = svg(t.icon, 17);
      menu.appendChild(b);
    });
  }
  menu.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-id]');
    if (!b) return;
    var id = b.getAttribute('data-id');
    var i = selected.indexOf(id);
    if (i >= 0) { selected.splice(i, 1); buzz(8); }
    else if (selected.length < 3) { selected.push(id); buzz(12); }
    else { say('3 icônes maximum'); return; }
    try { localStorage.setItem('aios.bar', JSON.stringify(selected)); } catch (e) {}
    renderMenu();
    renderBar();
  });
  window.addEventListener('pointerdown', function (e) {
    if (menu.style.display === 'grid' && !menu.contains(e.target) &&
        !(bar.contains && bar.contains(e.target))) {
      menu.style.display = 'none';
    }
  }, true);

  renderBar();
  applyScroll();

  // -------------------------------------------------------------------------
  // Tactile : 3 doigts = plein écran ; clavier au tap (mode) — JAMAIS de
  // suppression de touches : les clics restent 100 % natifs.
  // -------------------------------------------------------------------------
  var threeFinger = false, tapT = null;
  window.addEventListener('touchstart', function (e) {
    if (e.touches && e.touches.length >= 3 && !threeFinger) {
      threeFinger = true;
      e.preventDefault();
      e.stopPropagation();
      toggleFs();
      setTimeout(function () { threeFinger = false; }, 900);
    }
  }, { capture: true, passive: false });

  window.addEventListener('touchstart', function (e) {
    if (!modes.kb) { tapT = null; return; }
    if (!e.touches || e.touches.length !== 1 ||
        (bar.contains && bar.contains(e.target)) ||
        (menu.contains && menu.contains(e.target)) ||
        (track.contains && track.contains(e.target)) ||
        (iaRoot && iaRoot.contains && iaRoot.contains(e.target))) {
      tapT = null; return;
    }
    tapT = { moved: false };
  }, { capture: true, passive: true });
  window.addEventListener('touchmove', function () {
    if (tapT) tapT.moved = true;
  }, { capture: true, passive: true });
  window.addEventListener('touchend', function () {
    var t = tapT; tapT = null;
    if (t && !t.moved) setTimeout(openKb, 35);
  }, { capture: true, passive: true });

  // -------------------------------------------------------------------------
  // RECONNEXION SUPERVISÉE EN CONTINU : case noVNC cochée (reconnexion auto
  // native) + relance toutes les 3 s si le bouton Connexion apparaît. La page
  // ne reste JAMAIS bloquée en chargement, quel que soit le temps du recalage.
  // -------------------------------------------------------------------------
  function enableNoVncReconnect() {
    try {
      var cb = document.getElementById('noVNC_setting_reconnect');
      if (cb && cb.type === 'checkbox' && !cb.checked) {
        cb.checked = true;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
      }
      var d = document.getElementById('noVNC_setting_reconnect_delay');
      if (d && d.value !== '3000') {
        d.value = '3000';
        d.dispatchEvent(new Event('change', { bubbles: true }));
      }
    } catch (e) {}
  }
  function superviseConnect() {
    enableNoVncReconnect();
    var btn = document.getElementById('noVNC_connect_button');
    if (btn && btn.offsetParent !== null && !btn.disabled) {
      try { btn.click(); buzz(8); } catch (e) {}
    }
    setTimeout(superviseConnect, 3000);
  }
  setTimeout(superviseConnect, 900);

  // -------------------------------------------------------------------------
  // Adaptation à la zone VISIBLE (largeur ET hauteur) : plein écran, rotation…
  // Le clavier du téléphone (hauteur seule) ne déclenche jamais ceci.
  // -------------------------------------------------------------------------
  var lastW = 0;
  function targetGeom() {
    var w = Math.round((window.innerWidth || 390) * Math.min(window.devicePixelRatio || 1, 2));
    var h = Math.round((window.innerHeight || 844) * Math.min(window.devicePixelRatio || 1, 2));
    var long = Math.max(w, h);
    if (long > 2560) { var k = 2560 / long; w = Math.round(w * k); h = Math.round(h * k); }
    w = Math.max(480, w - (w % 2)); h = Math.max(320, h - (h % 2));
    return { w: w, h: h };
  }

  var resizeAttempts = 0, resizeBusy = false;

  function adaptScreen() {
    if (location.search.indexOf('aiostest=1') >= 0) return; // banc de test : jamais de recalage
    lastW = window.innerWidth;
    if (!sig || resizeBusy || resizeAttempts >= 6) return;
    resizeBusy = true;
    fetch(apiUrl('/api/desktop/geom'), { method: 'GET' })
      .then(function (r) { return r.json(); })
      .then(function (g) {
        if (!g || !g.ok) { resizeBusy = false; return; }
        var t = targetGeom();
        var widthBad = Math.abs(g.width - t.w) > Math.max(24, t.w * 0.025);
        var heightBad = Math.abs(g.height - t.h) > Math.max(24, t.h * 0.025);
        if (!widthBad && !heightBad) { resizeAttempts = 0; resizeBusy = false; return; }
        resizeAttempts++;
        say('Adaptation de l’écran à votre appareil…', 8000);
        return apiPost('/api/desktop/resize', { width: t.w, height: t.h }).then(function () {
          resizeBusy = false;
        }).catch(function () { resizeBusy = false; });
      })
      .catch(function () { resizeBusy = false; });
  }
  window.addEventListener('resize', function () {
    if (window.innerWidth !== lastW) setTimeout(adaptScreen, 400);
  });
  window.addEventListener('orientationchange', function () { setTimeout(adaptScreen, 450); });
  document.addEventListener('fullscreenchange', function () { setTimeout(adaptScreen, 350); });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && window.innerWidth !== lastW) setTimeout(adaptScreen, 400);
  });

  // -------------------------------------------------------------------------
  // Wake Lock
  // -------------------------------------------------------------------------
  function wake() {
    if (!navigator.wakeLock) return;
    navigator.wakeLock.request('screen').then(function (l) {
      l.addEventListener('release', function () {});
    }).catch(function () {});
  }
  wake();
  window.addEventListener('pointerdown', wake, true);

  // -------------------------------------------------------------------------
  // Tutoriel (première visite)
  // -------------------------------------------------------------------------
  try {
    if (!localStorage.getItem('aios.tuto')) tuto.classList.add('aios-show');
    document.getElementById('aios-tutook').addEventListener('click', function () {
      localStorage.setItem('aios.tuto', '1');
      tuto.classList.remove('aios-show');
    });
  } catch (e) {}

  // =========================================================================
  // AGENT IA (v2.1) — barre de message blanche intégrée, croix et avion gris
  // foncés DANS la barre, page plein écran sans marge, messages en haut à
  // droite, repli qui se TRANSFORME dans la barre d'outils.
  // =========================================================================
  var iaStyle = el('<style id="aios-ia-style"></style>');
  iaStyle.textContent = [
    '#aios-ia{position:fixed;inset:0;z-index:2300;display:none;pointer-events:none;transform-origin:50% 40%;',
    '  font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;-webkit-tap-highlight-color:transparent}',
    '#aios-ia.ia-on{display:block}',
    '#aios-ia .ia-sheet{position:absolute;inset:0;background:#fff;opacity:0;transition:opacity .22s ease}',
    '#aios-ia.ia-chat .ia-sheet{opacity:1}',
    '#aios-ia .ia-head{position:absolute;top:0;left:0;right:0;height:52px;',
    '  display:flex;align-items:center;opacity:0;transform:translateY(-12px);',
    '  transition:opacity .34s ease .1s,transform .34s cubic-bezier(.22,1,.36,1) .1s}',
    '#aios-ia.ia-chat .ia-head{opacity:1;transform:none}',
    '#aios-ia .ia-burger{width:44px;height:44px;min-width:0;min-height:0;margin-left:6px;border:0;background:transparent;pointer-events:auto;z-index:4;',
    '  display:flex;align-items:center;justify-content:center;position:relative;cursor:pointer}',
    '#aios-ia .ia-bl{position:absolute;width:22px;height:2.2px;border-radius:2px;background:#444;',
    '  transition:transform .36s cubic-bezier(.22,1,.36,1),opacity .18s ease}',
    '#aios-ia .ia-l1{transform:translateY(-7px)}',
    '#aios-ia .ia-l3{transform:translateY(7px)}',
    '#aios-ia.ia-menuopen .ia-l1{transform:translateY(0) rotate(45deg)}',
    '#aios-ia.ia-menuopen .ia-l2{opacity:0;transform:scaleX(.25)}',
    '#aios-ia.ia-menuopen .ia-l3{transform:translateY(0) rotate(-45deg)}',
    '#aios-ia .ia-title{font-size:17px;font-weight:600;color:#202124;letter-spacing:.2px;margin-left:2px}',
    '#aios-ia .ia-scrim{position:absolute;inset:0;background:rgba(0,0,0,.34);opacity:0;pointer-events:none;z-index:2;transition:opacity .3s ease}',
    '#aios-ia.ia-menuopen .ia-scrim{opacity:1}',
    '#aios-ia .ia-menu{z-index:3;position:absolute;left:0;top:0;bottom:0;width:270px;background:#fff;',
    '  border-right:1px solid #e0e0e0;box-shadow:8px 0 28px rgba(0,0,0,.16);',
    '  transform:translateX(-102%);opacity:0;pointer-events:none;',
    '  transition:transform .34s cubic-bezier(.22,1,.36,1),opacity .26s ease}',
    '#aios-ia.ia-menuopen .ia-menu{transform:none;opacity:1;pointer-events:auto}',
    '#aios-ia .ia-msgs{position:absolute;left:0;right:0;top:52px;bottom:0;overflow-y:auto;',
    '  padding:14px 16px 110px;display:flex;flex-direction:column;align-items:flex-end;gap:8px;',
    '  overscroll-behavior:contain}',
    '#aios-ia .ia-msg{max-width:78%;background:#f1f3f4;color:#3c4043;border-radius:7px;',
    '  padding:9px 13px;font-size:14px;line-height:1.38;word-break:break-word;white-space:pre-wrap;',
    '  text-align:left;transition:background-color .6s cubic-bezier(.2,.8,.2,1)}',
    '#aios-ia .ia-msg.ia-msg-pre{color:transparent}',
    '#aios-ia .ia-fly{position:fixed;z-index:2310;font-size:14px;line-height:1.38;color:#3c4043;',
    '  white-space:pre-wrap;word-break:break-word;pointer-events:none;',
    '  transition:left .6s cubic-bezier(.2,.75,.25,1),top .6s cubic-bezier(.2,.75,.25,1),',
    '  width .6s cubic-bezier(.2,.75,.25,1),color .45s ease}',
    '#aios-ia .ia-fly.ia-flygo{color:#9aa0a6}',
    '#aios-ia .ia-x{position:fixed;width:32px;height:32px;min-width:0;min-height:0;border:0;padding:0;background:transparent;z-index:9;',
    '  display:flex;align-items:center;justify-content:center;cursor:pointer;pointer-events:auto;',
    '  opacity:0;transform:scale(.7);transition:opacity .3s ease,transform .3s cubic-bezier(.22,1,.36,1)}',
    '#aios-ia.ia-xon .ia-x{opacity:1;transform:none}',
    '#aios-ia .ia-bar{position:fixed;background:#fff;border:1px solid rgba(0,0,0,.13);border-radius:18px;',
    '  box-shadow:0 8px 26px rgba(0,0,0,.22);box-sizing:border-box;touch-action:none;',
    '  pointer-events:auto;cursor:grab}',
    '#aios-ia .ia-tx{position:absolute;top:10px;bottom:10px;left:44px;right:50px;border:0;outline:0;',
    '  resize:none;background:transparent;color:#202124;font-size:15px;line-height:1.45;',
    '  padding:0;margin:0;font-family:inherit;touch-action:auto;overscroll-behavior:contain}',
    '#aios-ia .ia-tx::placeholder{color:#9aa0a6}',
    '#aios-ia .ia-send{position:absolute;right:6px;bottom:9px;width:32px;height:32px;min-width:0;min-height:0;border:0;padding:0;',
    '  background:transparent;display:flex;align-items:center;justify-content:center;cursor:pointer}',
    '#aios-ia .ia-send svg{opacity:0;transform:rotate(-110deg) scale(.5);',
    '  transition:transform .4s cubic-bezier(.22,1,.36,1),opacity .3s ease}',
    '#aios-ia.ia-xon .ia-send svg{opacity:1;transform:none}',
    '#aios-ia .ia-bar.ia-shake{animation:ia-shake .38s cubic-bezier(.36,.07,.19,.97)}',
    '@keyframes ia-shake{10%,90%{transform:translateX(-2px)}20%,80%{transform:translateX(4px)}',
    '  30%,50%,70%{transform:translateX(-7px)}40%,60%{transform:translateX(7px)}}',
    // repli : la page se aspire vers la barre d'outils
    '#aios-ia.ia-folding .ia-sheet,#aios-ia.ia-folding .ia-msgs,#aios-ia.ia-folding .ia-head{',
    '  transform:scale(.42);opacity:0;',
    '  transition:transform .52s cubic-bezier(.55,0,.85,.35),opacity .34s ease}',
    // ---- sélecteur de modèle ----
    '#aios-ia .ia-mbtn{margin-left:auto;margin-right:56px;height:34px;min-width:0;min-height:0;',
    '  border:1px solid #dadce0;background:#fff;border-radius:17px;padding:0 10px 0 7px;',
    '  display:flex;align-items:center;gap:6px;cursor:pointer;pointer-events:auto;z-index:5;',
    '  box-shadow:0 1px 3px rgba(0,0,0,.06);transition:box-shadow .25s ease}',
    '#aios-ia .ia-mbtn:active{box-shadow:0 2px 10px rgba(0,0,0,.14)}',
    '#aios-ia .ia-mbtn .ia-mname{font-size:12.5px;font-weight:500;color:#3c4043;max-width:158px;',
    '  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '#aios-ia .ia-mchev{transition:transform .32s cubic-bezier(.22,1,.36,1)}',
    '#aios-ia.ia-mopen .ia-mchev{transform:rotate(180deg)}',
    '#aios-ia .ia-mscrim{position:absolute;inset:0;background:rgba(32,33,36,.3);opacity:0;pointer-events:none;',
    '  z-index:6;transition:opacity .3s ease}',
    '#aios-ia.ia-mopen .ia-mscrim{opacity:1;pointer-events:auto}',
    '#aios-ia .ia-mmenu{position:absolute;top:52px;right:8px;width:318px;max-height:calc(100% - 68px);',
    '  overflow-y:auto;overscroll-behavior:contain;background:#fff;border-radius:16px;',
    '  border:1px solid #e8eaed;box-shadow:0 16px 48px rgba(0,0,0,.24);z-index:7;padding:6px 0 10px;',
    '  opacity:0;pointer-events:none;transform:scale(.94) translateY(-8px);transform-origin:top right;',
    '  transition:opacity .26s ease,transform .32s cubic-bezier(.22,1,.36,1)}',
    '#aios-ia.ia-mopen .ia-mmenu{opacity:1;pointer-events:auto;transform:none}',
    '#aios-ia .ia-mgrp{display:flex;align-items:center;gap:8px;padding:11px 16px 5px;',
    '  font-size:11px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:#5f6368}',
    '#aios-ia .ia-mrow{display:flex;align-items:center;gap:11px;margin:2px 6px;padding:8px;',
    '  border-radius:12px;cursor:pointer;transition:background-color .18s ease}',
    '#aios-ia .ia-mrow:active{background:#f1f3f4}',
    '#aios-ia .ia-mrow.sel{background:#f1f3f4}',
    '#aios-ia .ia-mlogo{flex:0 0 auto;width:22px;height:22px;display:flex;align-items:center;justify-content:center}',
    '#aios-ia .ia-mtxt{display:flex;flex-direction:column;min-width:0;flex:1}',
    '#aios-ia .ia-mname2{font-size:13.5px;font-weight:500;color:#202124;',
    '  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '#aios-ia .ia-mcap{font-size:10.5px;color:#9aa0a6;margin-top:1px}',
    '#aios-ia .ia-mreason{margin:2px 12px 8px;padding:9px 10px 10px;background:#f8f9fa;border-radius:12px;',
    '  display:flex;flex-wrap:wrap;gap:6px;animation:ia-mgrow .3s cubic-bezier(.22,1,.36,1)}',
    '@keyframes ia-mgrow{from{opacity:0;transform:translateY(-5px)}to{opacity:1;transform:none}}',
    '#aios-ia .ia-pill{border:1px solid #dadce0;background:#fff;border-radius:14px;height:27px;',
    '  min-width:0;min-height:0;padding:0 11px;font-size:11.5px;font-weight:500;color:#3c4043;',
    '  cursor:pointer;transition:background-color .2s ease,color .2s ease,border-color .2s ease,',
    '  transform .2s cubic-bezier(.22,1,.36,1)}',
    '#aios-ia .ia-pill:active{transform:scale(.93)}',
    '#aios-ia .ia-pill.on{background:#202124;border-color:#202124;color:#fff}',
    '#aios-ia .ia-mcap2{flex-basis:100%;font-family:ui-monospace,Menlo,Consolas,monospace;',
    '  font-size:9.5px;color:#9aa0a6;margin-top:3px}',
  ].join('\n');
  document.head.appendChild(iaStyle);

  // ---- Éléments ----
  var iaRoot = el('<div id="aios-ia"></div>');
  var iaSheet = el('<div class="ia-sheet"></div>');
  var iaHead = el('<div class="ia-head"></div>');
  var iaBurger = el('<button class="ia-burger" aria-label="Menu"></button>');
  iaBurger.innerHTML =
    '<span class="ia-bl ia-l1"></span><span class="ia-bl ia-l2"></span><span class="ia-bl ia-l3"></span>';
  var iaTitle = el('<div class="ia-title">Agent IA</div>');
  iaHead.appendChild(iaBurger);
  iaHead.appendChild(iaTitle);
  var iaMenu = el('<div class="ia-menu"></div>'); // totalement vide pour l'instant
  var iaScrim = el('<div class="ia-scrim"></div>'); // grise le reste quand le menu est ouvert
  var iaMsgs = el('<div class="ia-msgs"></div>');
  var iaX = el('<button class="ia-x" aria-label="Fermer"></button>');
  iaX.innerHTML = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="#5f6368"' +
    ' stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  var iaBar = el('<div class="ia-bar"></div>');
  var iaTx = el('<textarea class="ia-tx" rows="1" placeholder="Écrire un message…" spellcheck="false"></textarea>');
  var iaSend = el('<button class="ia-send" aria-label="Envoyer"></button>');
  iaSend.innerHTML = '<svg viewBox="0 0 24 24" width="21" height="21"><path fill="#444"' +
    ' d="M3.4 20.6L21 12 3.4 3.4 3.4 10l12.2 2-12.2 2z"/></svg>';
  iaBar.appendChild(iaTx);
  iaBar.appendChild(iaSend);
  iaRoot.appendChild(iaSheet);
  iaRoot.appendChild(iaHead);
  iaRoot.appendChild(iaScrim);
  iaRoot.appendChild(iaMenu);
  iaRoot.appendChild(iaMsgs);
  iaRoot.appendChild(iaBar);
  iaRoot.appendChild(iaX);
  document.body.appendChild(iaRoot);

  // ==== Sélecteur de modèle — catalogue statique (aucun appel réseau) ====
  var M_LABELS = { none: 'Désactivé', 'default': 'Par défaut', instant: 'Instantané',
    minimal: 'Minimal', low: 'Faible', medium: 'Moyen', high: 'Élevé', xhigh: 'Maximal' };
  function iaLogo(kind, s) {
    var o = '<svg viewBox="0 0 24 24" width="' + s + '" height="' + s + '" style="display:block">';
    if (kind === 'g') {
      return '<svg viewBox="0 0 48 48" width="' + s + '" height="' + s + '" style="display:block">' +
        '<path fill="#4285F4" d="M45.1 24.5c0-1.6-.15-3.2-.43-4.7H24v9h11.9c-.5 2.8-2.1 5.2-4.4 6.8v5.6h7.1c4.2-3.9 6.5-9.6 6.5-16.7z"/>' +
        '<path fill="#34A853" d="M24 46c5.9 0 10.9-2 14.6-5.3l-7.1-5.6c-2 1.3-4.5 2.1-7.5 2.1-5.8 0-10.7-3.9-12.4-9.1H4.3v5.8C8 41.5 15.4 46 24 46z"/>' +
        '<path fill="#FBBC05" d="M11.6 28.1c-.45-1.3-.7-2.7-.7-4.1s.25-2.8.7-4.1v-5.8H4.3C2.8 17.2 2 20.5 2 24s.8 6.8 2.3 9.9l7.3-5.8z"/>' +
        '<path fill="#EA4335" d="M24 10.8c3.2 0 6.1 1.1 8.4 3.3l6.3-6.3C34.9 4.1 29.9 2 24 2 15.4 2 8 6.5 4.3 14.1l7.3 5.8c1.7-5.2 6.6-9.1 12.4-9.1z"/>' +
        '</svg>';
    }
    if (kind === 'groq') {
      return o + '<path fill="#FF4F00" d="M13.6 2 4.6 12.6h5.1L8.4 22l9.4-11.2h-5.3L13.6 2z"/></svg>';
    }
    if (kind === 'qwen') {
      return '<svg viewBox="0 0 24 24" width="' + s + '" height="' + s + '" style="display:block">' +
        '<defs><linearGradient id="iaqg" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0" stop-color="#8B7BF7"/><stop offset="1" stop-color="#5B49E0"/></linearGradient></defs>' +
        '<path fill="url(#iaqg)" d="M12 1.6l2.4 3.3 4-1-.3 4 3.7 1.6-2.8 2.9 2 3.5-4 .4-.6 4-3.4-2.1-3.4 2.1-.6-4-4-.4 2-3.5-2.8-2.9 3.7-1.6-.3-4 4 1z"/>' +
        '<path fill="#fff" d="M12 8.4l2.1 3.6h-4.2z"/><circle cx="12" cy="12.7" r="1.05" fill="#2A1E8C"/></svg>';
    }
    if (kind === 'gpt') {
      return o + '<path fill="#0F0F0F" d="M12 2c1.2 0 2.3.63 2.9 1.68l1.14 2 2.38-.42c1.2-.2 2.4.47 2.89 1.58.5 1.1.2 2.4-.75 3.17l-1.8 1.45v2.88l1.8 1.45c.95.77 1.25 2.07.75 3.17-.5 1.11-1.7 1.79-2.9 1.58l-2.37-.42-1.15 2c-.6 1.05-1.7 1.68-2.9 1.68s-2.3-.63-2.9-1.68l-1.15-2-2.37.42c-1.2.2-2.4-.47-2.9-1.58-.5-1.1-.2-2.4.75-3.17l1.8-1.45v-2.88l-1.8-1.45c-.95-.77-1.25-2.07-.75-3.17.5-1.11 1.7-1.79 2.9-1.58l2.38.42 1.14-2C9.7 2.63 10.8 2 12 2z"/>' +
        '<circle cx="12" cy="12" r="3.3" fill="#fff"/></svg>';
    }
    if (kind === 'incep') {
      return o + '<rect x="1" y="1" width="22" height="22" rx="6" fill="#0E1E22"/>' +
        '<path fill="#F5EFE3" d="M6 5.6h7.1v4H9.7v3.9H6z"/>' +
        '<path fill="#F5EFE3" d="M18 18.4h-7.1v-4h3.4v-3.9H18z"/></svg>';
    }
    if (kind === 'ifm') {
      return o + '<g stroke="#141414" stroke-width="1.15"><path d="M7 6.5l3 2M10 8.5l2.6-2.7M10 8.5l.8 3.6M10.8 12.1l3.7 1.2M14.5 13.3l2.6-2.2M10.8 12.1L7.4 14M7.4 14l.6 3.4M14.5 13.3l.3 3.6M11 4.2l3.2.7"/></g>' +
        '<g fill="#141414"><circle cx="7" cy="6.5" r="1.35"/><circle cx="10" cy="8.5" r="1.7"/>' +
        '<circle cx="12.6" cy="5.8" r="1.15"/><circle cx="10.8" cy="12.1" r="1.9"/>' +
        '<circle cx="14.5" cy="13.3" r="1.55"/><circle cx="17.1" cy="11.1" r="1.1"/>' +
        '<circle cx="7.4" cy="14" r="1.35"/><circle cx="8" cy="17.4" r="1.15"/>' +
        '<circle cx="14.8" cy="16.9" r="1.25"/><circle cx="11" cy="4.2" r="1"/>' +
        '<circle cx="14.2" cy="4.9" r="1"/></g></svg>';
    }
    if (kind === 'ms') {
      return o + '<rect x="2" y="2" width="20" height="20" rx="5" fill="#4C6EF5"/>' +
        '<path fill="#fff" d="M6.5 16V9.6L9.5 5.5L12 9.6L14.5 5.5L17.5 9.6V16z"/></svg>';
    }
    return o + '</svg>';
  }
  var IA_MODELS = [
    { prov: 'Google', plogo: 'g', items: [
      { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', short: '4 Hydrogen', logo: 'g',
        rParam: 'thinkingLevel', rLevels: ['low', 'medium', 'high', 'xhigh'], rDefault: 'high', maxOut: 65536 },
      { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', short: '3.8 Flash', logo: 'g',
        rParam: 'thinkingLevel', rLevels: ['low', 'medium', 'high'], rDefault: 'medium', maxOut: 65536 },
      { id: 'gemini-3.7-flash', name: 'Gemini 3.7 Flash', short: '3.7 Flash', logo: 'g',
        rParam: 'thinkingLevel', rLevels: ['low', 'medium', 'high'], rDefault: 'medium', maxOut: 65536 },
      { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite', short: '3.5 Flash-Lite', logo: 'g',
        rParam: 'thinkingLevel', rLevels: ['minimal', 'low', 'medium', 'high'], rDefault: 'minimal', maxOut: 65536 },
      { id: 'gemma-4-31b-it', name: 'Gemma 4 31B', short: 'Gemma 4 31B', logo: 'g',
        rParam: 'thinkingLevel', rLevels: ['minimal', 'high'], rDefault: 'high', maxOut: 32768 },
      { id: 'gemma-4-26b-a4b-it', name: 'Gemma 4 26B A4B', short: 'Gemma 4 26B', logo: 'g',
        rParam: 'thinkingLevel', rLevels: ['minimal', 'high'], rDefault: 'high', maxOut: 32768 }
    ] },
    { prov: 'Groq', plogo: 'groq', items: [
      { id: 'qwen/qwen3.8-27b', name: 'Qwen 3.8 27B', short: 'Qwen 3.8', logo: 'qwen',
        rParam: 'reasoning_effort', rLevels: ['none', 'default', 'low', 'medium', 'high'], rDefault: 'default', maxOut: 16384 },
      { id: 'openai/gpt-oss-120b', name: 'GPT-OSS 120B', short: 'GPT-OSS 120B', logo: 'gpt',
        rParam: 'reasoning_effort', rLevels: ['low', 'medium', 'high'], rDefault: 'medium', maxOut: 65536 },
      { id: 'openai/gpt-oss-20b', name: 'GPT-OSS 20B', short: 'GPT-OSS 20B', logo: 'gpt',
        rParam: 'reasoning_effort', rLevels: ['low', 'medium', 'high'], rDefault: 'medium', maxOut: 65536 }
    ] },
    { prov: 'Inception', plogo: 'incep', items: [
      { id: 'mercury-3', name: 'Mercury 3', short: 'Mercury 3', logo: 'incep',
        rParam: 'reasoning_effort', rLevels: ['instant', 'low', 'medium', 'high'], rDefault: 'medium', maxOut: 131072 }
    ] },
    { prov: 'IFM', plogo: 'ifm', items: [
      { id: 'IFM/K2-Horizon-375B-A23B', name: 'K2 Horizon 375B A23B', short: 'K2 Horizon', logo: 'ifm',
        rParam: 'chat_template_kwargs.reasoning_effort', rLevels: ['low', 'medium', 'high'], rDefault: 'high', maxOut: 262144 }
    ] },
    { prov: 'ModelScope', plogo: 'ms', items: [
      { id: 'deepseek-ai/DeepSeek-V4-Pro', name: 'DeepSeek V4 Pro', short: 'V4 Pro', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'deepseek-ai/DeepSeek-V4-Pro-0813', name: 'DeepSeek V4 Pro 0813', short: 'V4 Pro 0813', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'deepseek-ai/DeepSeek-V4.1-Flash', name: 'DeepSeek V4.1 Flash', short: 'V4.1 Flash', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017', name: 'DeepSeek V4.1 Flash 1017', short: 'V4.1 Flash 1017', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'early-access/EA-29B-A4B', name: 'EA 29B A4B', short: 'EA 29B', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'iic/Tongyi-DeepResearch-30B-A3B', name: 'Tongyi DeepResearch 30B', short: 'DeepResearch', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'Menlo/Jan-nano', name: 'Jan Nano', short: 'Jan Nano', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'MiniMax/MiniMax-M3', name: 'MiniMax M3', short: 'M3', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'moonshotai/Kimi-K3.1-Pro', name: 'Kimi K3.1 Pro', short: 'K3.1 Pro', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'nex-agi/Nex-N2.5-mini', name: 'Nex N2.5 Mini', short: 'N2.5 Mini', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'nex-agi/Nex-N2.5-Pro', name: 'Nex N2.5 Pro', short: 'N2.5 Pro', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'opencompass/CompassJudger-1-32B-Instruct', name: 'Compass Judger 32B', short: 'Judger 32B', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'OpenGVLab/InternVL3_5-241B-A28B', name: 'InternVL 3.5 241B', short: 'InternVL 241B', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'PaddlePaddle/ERNIE-4.5-0.3B-PT', name: 'ERNIE 4.5 0.3B', short: 'ERNIE 0.3B', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'PaddlePaddle/ERNIE-4.5-21B-A3B-PT', name: 'ERNIE 4.5 21B', short: 'ERNIE 21B', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'PaddlePaddle/ERNIE-4.5-300B-A47B-PT', name: 'ERNIE 4.5 300B', short: 'ERNIE 300B', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'PaddlePaddle/ERNIE-4.5-VL-28B-A3B-PT', name: 'ERNIE 4.5 VL 28B', short: 'ERNIE VL 28B', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'Qwen-Ambassador/Qwen3.7-Max', name: 'Qwen3.7 Max', short: '3.7 Max', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'Qwen-Ambassador/Qwen3.7-Plus', name: 'Qwen3.7 Plus', short: '3.7 Plus', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'Qwen-Ambassador/Qwen3.8-27B', name: 'Qwen3.8 27B', short: '3.8 27B', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'Qwen-Ambassador/Qwen3.8-Flash-Next', name: 'Qwen3.8 Flash Next', short: '3.8 Flash Next', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'Qwen-Ambassador/Qwen3.8-Max', name: 'Qwen3.8 Max', short: '3.8 Max', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'Qwen-Ambassador/Qwen3.8-Omni-Flash', name: 'Qwen3.8 Omni Flash', short: '3.8 Omni', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'Qwen-Ambassador/Qwen4-Max', name: 'Qwen4 Max', short: 'Qwen4 Max', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'Qwen/Qwen3.5-122B-A10B', name: 'Qwen3.5 122B', short: '3.5 122B', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'Qwen/Qwen3.5-27B', name: 'Qwen3.5 27B', short: '3.5 27B', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'Qwen/Qwen3.5-35B-A3B', name: 'Qwen3.5 35B', short: '3.5 35B', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'Qwen/Qwen3.5-397B-A17B', name: 'Qwen3.5 397B', short: '3.5 397B', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'Qwen/Qwen3.8-27B', name: 'Qwen3.8 27B', short: '3.8 27B', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'Shanghai_AI_Laboratory/Intern-S1', name: 'Intern S1', short: 'S1', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'Shanghai_AI_Laboratory/Intern-S1-mini', name: 'Intern S1 Mini', short: 'S1 Mini', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'stepfun-ai/Step-3.5-Flash', name: 'Step 3.5 Flash', short: '3.5 Flash', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'stepfun-ai/Step-5-Preview', name: 'Step 5 Preview', short: '5 Preview', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'zai-org/GLM-4.7-Flash', name: 'GLM 4.7 Flash', short: '4.7 Flash', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 },
      { id: 'zai-org/GLM-5.2', name: 'GLM 5.2', short: 'GLM 5.2', logo: 'ms',
        rParam: '', rLevels: ['none'], rDefault: 'none', maxOut: 32000 }
    ] }
  ];
  function iaMFind(id) {
    for (var i = 0; i < IA_MODELS.length; i++) {
      var it = IA_MODELS[i].items;
      for (var j = 0; j < it.length; j++) if (it[j].id === id) return it[j];
    }
    return IA_MODELS[0].items[0];
  }
  var iaMState = { model: 'gemini-4-hydrogen', levels: {} };
  try {
    var stM = JSON.parse(localStorage.getItem('aios.iamodel') || 'null');
    if (stM && stM.model && iaMFind(stM.model).id === stM.model) iaMState = stM;
  } catch (e) {}
  function iaMModel() { return iaMFind(iaMState.model); }
  function iaMLevel(m) { return iaMState.levels[m.id] || m.rDefault; }
  function iaMSave() { try { localStorage.setItem('aios.iamodel', JSON.stringify(iaMState)); } catch (e) {} }
  function iaMNum(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f'); }

  var iaModelBtn = el('<button class="ia-mbtn" aria-label="Choisir le modèle"></button>');
  var iaMScrim = el('<div class="ia-mscrim"></div>');
  var iaMMenu = el('<div class="ia-mmenu"></div>');
  iaHead.appendChild(iaModelBtn);
  iaRoot.appendChild(iaMScrim);
  iaRoot.appendChild(iaMMenu);

  function renderMBtn() {
    var m = iaMModel();
    iaModelBtn.innerHTML = '<span class="ia-mlogo" style="width:19px;height:19px">' + iaLogo(m.logo, 19) + '</span>' +
      '<span class="ia-mname">' + m.short + ' · ' + M_LABELS[iaMLevel(m)] + '</span>' +
      '<svg class="ia-mchev" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="#5f6368"' +
      ' stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
  }
  function renderMMenu() {
    var html = '';
    for (var i = 0; i < IA_MODELS.length; i++) {
      var grp = IA_MODELS[i];
      html += '<div class="ia-mgrp">' + iaLogo(grp.plogo, 18) + '<span>' + grp.prov + '</span></div>';
      for (var j = 0; j < grp.items.length; j++) {
        var m = grp.items[j], sel = (m.id === iaMState.model);
        html += '<div class="ia-mrow' + (sel ? ' sel' : '') + '" data-id="' + m.id + '">' +
          '<span class="ia-mlogo">' + iaLogo(m.logo, 22) + '</span>' +
          '<span class="ia-mtxt"><span class="ia-mname2">' + m.name + '</span>' +
          '<span class="ia-mcap">' + iaMNum(m.maxOut) + ' tokens max</span></span>' +
          (sel ? '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="#1a73e8"' +
            ' stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">' +
            '<path d="M5 12.5l4.5 4.5L19 7.5"/></svg>' : '') + '</div>';
        if (sel) {
          html += '<div class="ia-mreason">';
          for (var k = 0; k < m.rLevels.length; k++) {
            var lv = m.rLevels[k], on = (lv === iaMLevel(m));
            html += '<button class="ia-pill' + (on ? ' on' : '') + '" data-id="' + m.id +
              '" data-lv="' + lv + '">' + M_LABELS[lv] + '</button>';
          }
          html += '<div class="ia-mcap2">' + m.rParam + '=' + iaMLevel(m) + ' · max_tokens=' +
            iaMNum(m.maxOut) + (iaMLevel(m) === m.rDefault ? ' · défaut du modèle' : '') + '</div>';
          html += '</div>';
        }
      }
    }
    iaMMenu.innerHTML = html;
  }
  var iaMOpen = false;
  function iaModelsOpen() {
    iaMenuClose();
    iaMOpen = true;
    renderMMenu();
    iaRoot.classList.add('ia-mopen');
    buzz(8);
  }
  function iaModelsClose() {
    iaMOpen = false;
    iaRoot.classList.remove('ia-mopen');
  }
  iaModelBtn.addEventListener('click', function () {
    if (iaMOpen) { iaModelsClose(); return; }
    iaModelsOpen();
  });
  iaMScrim.addEventListener('click', iaModelsClose);
  iaMMenu.addEventListener('click', function (e) {
    var t = e.target, node = null;
    while (t && t !== iaMMenu) {
      if (t.classList && t.classList.contains('ia-pill')) { node = t; break; }
      if (t.classList && t.classList.contains('ia-mrow')) { node = t; break; }
      t = t.parentNode;
    }
    if (!node) return;
    if (node.classList.contains('ia-pill')) {
      iaMState.levels[node.getAttribute('data-id')] = node.getAttribute('data-lv');
    } else {
      iaMState.model = node.getAttribute('data-id');
    }
    iaMSave();
    renderMMenu();
    renderMBtn();
    buzz(6);
  });
  renderMBtn();

  function geminiSvg(size) {
    return '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size +
      '" style="display:block"><path fill="#fff" d="M12 2c.7 5.1 4.9 9.3 10 10-5.1.7-9.3 4.9-10 10' +
      '-.7-5.1-4.9-9.3-10-10 5.1-.7 9.3-4.9 10-10z"/></svg>';
  }
  function mkIaBtn() {
    var b = document.createElement('button');
    b.setAttribute('data-id', 'ia');
    b.setAttribute('aria-label', 'Agent IA');
    b.setAttribute('style', 'width:26px;height:26px;min-width:0;min-height:0;padding:0;margin:0;border:0;' +
      'border-radius:6px;flex:0 0 auto;-webkit-appearance:none;appearance:none;font-size:0;line-height:0;' +
      'background:transparent;display:flex;align-items:center;justify-content:center;cursor:pointer;' +
      'box-sizing:border-box');
    b.innerHTML = geminiSvg(16);
    return b;
  }

  // ---- États : closed | composer | chat | closing ----
  var iaState = 'closed', iaBase = 50, iaDrag = null, iaMenuOpen = false, iaOrg = null;
  var EASE = 'cubic-bezier(.22,1,.36,1)';
  var TOOL_BG = 'rgba(0,0,0,.72)', TOOL_BD = 'rgba(255,255,255,.55)',
      TOOL_SH = '0 3px 10px rgba(0,0,0,.55)', TOOL_R = '9px';

  function iaBottomY(h) {
    var vv = window.visualViewport;
    if (vv && vv.height < window.innerHeight - 80) {
      return Math.round(vv.offsetTop + vv.height - h - 12);
    }
    return Math.round(window.innerHeight - iaSafeB() - h - 12);
  }

  function iaSafeB() {
    try {
      var vv = window.visualViewport;
      if (vv) return Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    } catch (e) {}
    return 0;
  }

  function barButtonsOut() {
    var btns = bar.querySelectorAll('button');
    Array.prototype.forEach.call(btns, function (b, i) {
      b.style.transition = 'transform .3s cubic-bezier(.4,0,1,1) ' + (i * 40) + 'ms,' +
        'opacity .28s ease ' + (i * 40) + 'ms';
      b.style.transform = 'scale(.35)';
      b.style.opacity = '0';
    });
  }
  function barButtonsIn() {
    var btns = bar.querySelectorAll('button');
    Array.prototype.forEach.call(btns, function (b, i) {
      b.style.transition = 'transform .36s cubic-bezier(.22,1,.36,1) ' + (i * 40) + 'ms,' +
        'opacity .32s ease ' + (i * 40) + 'ms';
      b.style.transform = '';
      b.style.opacity = '';
    });
    setTimeout(function () {
      Array.prototype.forEach.call(btns, function (b) { b.style.transition = ''; });
    }, 700);
  }

  function placeX(left, top, animate) {
    iaX.style.transition = animate ?
      'left .52s ' + EASE + ',top .52s ' + EASE + ',opacity .3s ease,transform .3s ' + EASE :
      'opacity .3s ease,transform .3s ' + EASE;
    iaX.style.left = left + 'px';
    iaX.style.top = top + 'px';
    iaX.style.width = '32px';
    iaX.style.height = '32px';
  }

  function openIA() {
    if (iaState !== 'closed') return;
    iaState = 'composer';
    buzz(11);
    var br = bar.getBoundingClientRect();
    iaOrg = { x: br.left, y: br.top };
    iaRoot.className = 'ia-on';
    iaMsgs.innerHTML = '';
    iaTx.value = '';
    // le composer se pose exactement sur la barre, dans sa robe sombre
    iaBar.style.transition = 'none';
    iaBar.style.left = br.left + 'px';
    iaBar.style.top = br.top + 'px';
    iaBar.style.width = br.width + 'px';
    iaBar.style.height = br.height + 'px';
    iaBar.style.borderRadius = TOOL_R;
    barButtonsOut();
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        var w = Math.min(Math.round(window.innerWidth * 0.9), 470);
        var left = Math.max(8, Math.round((window.innerWidth - w) / 2));
        iaBar.style.transition = 'left .5s ' + EASE + ',top .5s ' + EASE + ',width .5s ' + EASE +
          ',height .42s ' + EASE + ',border-radius .45s ' + EASE +
          ',background-color .45s ease,border-color .45s ease,box-shadow .45s ease';
        iaBar.style.left = left + 'px';
        iaBar.style.width = w + 'px';
        iaBar.style.height = iaBase + 'px';
        iaBar.style.borderRadius = '18px';
        iaTx.style.height = (iaBase - 20) + 'px';
        placeX(left + 6, br.top + 9, false); // ancrée directement à sa place
        bar.style.transition = 'opacity .32s ease';
        bar.style.opacity = '0';
        setTimeout(function () {
          bar.style.visibility = 'hidden';
          bar.style.opacity = '';
          bar.style.transition = '';
        }, 380);
      });
    });
    setTimeout(function () {
      iaRoot.classList.add('ia-xon'); // croix + avion arrivent une fois la barre posée
    }, 380);
    setTimeout(function () {
      try { iaTx.focus({ preventScroll: true }); } catch (e) {}
    }, 460);
  }

  // ---- Hauteur : pousse jusqu'à 4× puis la zone de texte défile ----
  function iaAutoGrow() {
    var base = iaBase, maxH = base * 4;
    var chat = (iaState === 'chat');
    var prevBottom = iaBar.getBoundingClientRect().bottom;
    iaTx.style.height = '1px';
    var sh = iaTx.scrollHeight;
    var need = Math.max(base, Math.min(maxH, sh + 22));
    iaBar.style.height = need + 'px';
    iaTx.style.height = (need - 20) + 'px';
    var scrolling = (sh + 22 > maxH);
    iaTx.style.overflowY = scrolling ? 'auto' : 'hidden';
    if (scrolling) iaTx.scrollTop = iaTx.scrollHeight;
    if (chat) iaBar.style.top = (prevBottom - need) + 'px';
  }

  function appendMsg(txt) {
    var m = document.createElement('div');
    m.className = 'ia-msg';
    m.textContent = txt;
    iaMsgs.appendChild(m);
    iaMsgs.scrollTop = iaMsgs.scrollHeight;
    return m;
  }

  function flyText(txt, targetEl) {
    var r = iaTx.getBoundingClientRect();
    var t = targetEl.getBoundingClientRect();
    var fly = document.createElement('div');
    fly.className = 'ia-fly';
    fly.textContent = txt;
    fly.style.left = r.left + 'px';
    fly.style.top = r.top + 'px';
    fly.style.width = Math.max(60, r.width - 6) + 'px';
    iaRoot.appendChild(fly);
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        fly.classList.add('ia-flygo');
        // le texte se resserre vers la zone de contenu exacte de la bulle
        fly.style.left = (t.left + 14) + 'px';
        fly.style.top = (t.top + 10) + 'px';
        fly.style.width = Math.max(40, t.width - 28) + 'px';
      });
    });
    setTimeout(function () {
      // échange instantané, même frame : aucun clignotement
      if (fly.parentNode) fly.parentNode.removeChild(fly);
      targetEl.classList.remove('ia-msg-pre');
    }, 615);
  }

  function enterChat() {
    iaState = 'chat';
    iaRoot.classList.add('ia-chat');
    var h = iaBase;
    // le composer descend en bas, plein cadre
    iaBar.style.transition = 'left .55s ' + EASE + ',top .55s ' + EASE +
      ',width .55s ' + EASE + ',height .3s ' + EASE;
    iaBar.style.left = '12px';
    iaBar.style.width = (window.innerWidth - 24) + 'px';
    iaBar.style.top = iaBottomY(h) + 'px';
    iaBar.style.height = h + 'px';
    iaTx.style.height = (h - 20) + 'px';
    // la croix file en haut à droite de l'écran
    placeX(window.innerWidth - 46, 10, true);
  }

  function iaSendMsg() {
    var txt = iaTx.value.trim();
    if (!txt) {
      iaBar.classList.remove('ia-shake');
      void iaBar.offsetWidth;
      iaBar.classList.add('ia-shake');
      buzz(6);
      return;
    }
    buzz(13);
    var first = (iaState === 'composer');
    iaTx.value = '';
    iaTx.scrollTop = 0;
    if (first) {
      enterChat(); // place + taille déjà calées en bas
    } else {
      // après envoi : retour à l'épaisseur minimale, calée en bas de l'écran
      iaBar.style.transition = 'top .4s ' + EASE + ',height .32s ' + EASE;
      iaBar.style.height = iaBase + 'px';
      iaTx.style.height = (iaBase - 20) + 'px';
      iaTx.style.overflowY = 'hidden';
      iaBar.style.top = iaBottomY(iaBase) + 'px';
    }
    // la bulle s'installe en haut à droite : son gris FOND progressivement
    // pendant que le texte s'envole vers elle (et se grise en chemin)
    var m = appendMsg(txt);
    m.classList.add('ia-msg-pre');
    m.style.backgroundColor = 'transparent';
    flyText(txt, m);
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        m.style.backgroundColor = '#f1f3f4'; // le gris fond pendant le vol
      });
    });
  }

  function closeIA() {
    if (iaState === 'closed' || iaState === 'closing') return;
    iaState = 'closing';
    buzz(11);
    iaMenuClose();
    try { iaTx.blur(); } catch (e) {}
    var br = bar.getBoundingClientRect();
    var orgX = br.left + br.width / 2, orgY = br.top + br.height / 2;
    iaModelsClose();
    iaRoot.classList.remove('ia-chat', 'ia-xon');
    // la page entière s'aspire vers la barre d'outils
    [iaSheet, iaMsgs, iaHead, iaMenu].forEach(function (n) {
      n.style.transformOrigin = orgX + 'px ' + orgY + 'px';
    });
    iaRoot.classList.add('ia-folding');
    // le composer se TRANSFORME en la barre d'outils : même place, même taille,
    // même robe sombre — les icônes reviennent par-dessus
    iaTx.style.transition = 'opacity .18s ease';
    iaSend.style.transition = 'opacity .18s ease';
    iaTx.style.opacity = '0';
    iaSend.style.opacity = '0';
    iaBar.style.transition = 'left .52s ' + EASE + ',top .52s ' + EASE + ',width .52s ' + EASE +
      ',height .52s ' + EASE + ',border-radius .52s ' + EASE +
      ',background-color .5s ease,border-color .5s ease,box-shadow .5s ease';
    iaBar.style.left = br.left + 'px';
    iaBar.style.top = br.top + 'px';
    iaBar.style.width = br.width + 'px';
    iaBar.style.height = br.height + 'px';
    iaBar.style.borderRadius = TOOL_R;
    iaBar.style.background = TOOL_BG;
    iaBar.style.borderColor = TOOL_BD;
    iaBar.style.boxShadow = TOOL_SH;
    bar.style.visibility = '';
    bar.style.opacity = '0';
    barButtonsIn();
    requestAnimationFrame(function () {
      bar.style.transition = 'opacity .26s ease .2s';
      bar.style.opacity = '1';
    });
    setTimeout(function () {
      bar.style.transition = '';
      bar.style.opacity = '';
      iaRoot.className = '';
      [iaSheet, iaMsgs, iaHead, iaMenu].forEach(function (n) { n.removeAttribute('style'); });
      iaBar.removeAttribute('style');
      iaX.removeAttribute('style');
      iaTx.removeAttribute('style');
      iaSend.removeAttribute('style');
      iaMsgs.innerHTML = '';
      iaTx.value = '';
      iaPreKb = null;
      iaState = 'closed';
    }, 600);
  }

  // ---- Menu hamburger : boulette <-> croix, menu vide ----
  function iaMenuToggle() {
    if (iaMenuOpen) { iaMenuClose(); return; }
    iaModelsClose();
    iaMenuOpen = true;
    iaRoot.classList.add('ia-menuopen');
    buzz(8);
  }
  function iaMenuClose() {
    if (!iaMenuOpen) return;
    iaMenuOpen = false;
    iaRoot.classList.remove('ia-menuopen');
  }
  iaBurger.addEventListener('click', iaMenuToggle);
  window.addEventListener('pointerdown', function (e) {
    if (!iaMenuOpen) return;
    if (iaMenu.contains(e.target) || iaBurger.contains(e.target)) return;
    iaMenuClose();
  }, true);

  // ---- Clics ----
  iaSend.addEventListener('click', iaSendMsg);
  iaX.addEventListener('click', closeIA);
  iaTx.addEventListener('input', iaAutoGrow);
  iaTx.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); iaSendMsg(); }
  });

  // ---- Déplacement : appui long n'importe où puis glisser ; bords = poignée directe ----
  var iaHoldTimer = null, iaArm = null, iaSuppress = false;
  function iaStartDrag(e, fromTx) {
    var r = iaBar.getBoundingClientRect();
    iaDrag = { x0: e.clientX, y0: e.clientY, left: r.left, top: r.top, moved: false, fromTx: !!fromTx };
    iaBar.style.transition = 'none';
    iaX.style.transition = 'none';
    iaBar.style.cursor = 'grabbing';
    iaBar.classList.add('ia-grabbing');
    try { iaBar.setPointerCapture(e.pointerId); } catch (err) {}
  }
  iaBar.addEventListener('pointerdown', function (e) {
    if (iaState !== 'composer' && iaState !== 'chat') return;
    if (iaSend.contains(e.target)) return;
    var onTx = (e.target === iaTx);
    iaArm = { x0: e.clientX, y0: e.clientY, id: e.pointerId, onTx: onTx };
    if (!onTx) {
      // bordure du composer = poignée immédiate
      e.preventDefault();
      e.stopPropagation();
      iaStartDrag(e, false);
    } else {
      // dans le texte : appui long (450 ms) puis glisser pendant l'appui
      iaHoldTimer = setTimeout(function () {
        iaHoldTimer = null;
        if (!iaArm) return;
        buzz(8);
        iaStartDrag({ clientX: iaArm.x0, clientY: iaArm.y0, pointerId: iaArm.id }, true);
      }, 450);
    }
  });
  iaBar.addEventListener('pointermove', function (e) {
    if (!iaDrag) {
      if (iaArm && iaArm.onTx && iaHoldTimer) {
        var ddx = e.clientX - iaArm.x0, ddy = e.clientY - iaArm.y0;
        if (Math.sqrt(ddx * ddx + ddy * ddy) > 10) {
          clearTimeout(iaHoldTimer); iaHoldTimer = null; iaArm = null; // geste natif (sélection/défilement)
        }
      }
      return;
    }
    var dx = e.clientX - iaDrag.x0, dy = e.clientY - iaDrag.y0;
    if (!iaDrag.moved && Math.sqrt(dx * dx + dy * dy) < 6) return;
    if (!iaDrag.moved) {
      iaDrag.moved = true;
      if (iaDrag.fromTx) {
        iaSuppress = true;
        try { iaTx.blur(); } catch (err) {}
      }
      buzz(8);
    }
    var r = iaBar.getBoundingClientRect();
    var left = Math.max(6, Math.min(window.innerWidth - r.width - 6, iaDrag.left + dx));
    var top = Math.max(6, Math.min(window.innerHeight - r.height - 6, iaDrag.top + dy));
    iaBar.style.left = left + 'px';
    iaBar.style.top = top + 'px';
    if (iaState === 'composer') iaX.style.left = (left + 6) + 'px', iaX.style.top = (top + 9) + 'px';
  });
  function iaDragEnd() {
    if (iaHoldTimer) { clearTimeout(iaHoldTimer); iaHoldTimer = null; }
    iaArm = null;
    if (!iaDrag) return;
    var moved = iaDrag.moved;
    iaDrag = null;
    iaBar.style.cursor = 'grab';
    iaBar.classList.remove('ia-grabbing');
    if (moved) {
      iaBar.style.transition = 'left .52s ' + EASE + ',top .52s ' + EASE + ',width .52s ' + EASE +
        ',height .32s ' + EASE;
      var r = iaBar.getBoundingClientRect();
      iaOrg = { x: r.left, y: r.top };
    }
  }
  iaBar.addEventListener('pointerup', iaDragEnd);
  iaBar.addEventListener('pointercancel', iaDragEnd);
  iaBar.addEventListener('click', function (e) {
    if (iaSuppress) { iaSuppress = false; e.preventDefault(); e.stopPropagation(); }
  }, true);

  // ---- Clavier mobile : au-dessus du clavier, retour en bas à sa fermeture ----
  var iaPreKb = null;
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', function () {
      if (iaState === 'closed' || iaState === 'closing') return;
      var vv = window.visualViewport;
      var kbOpen = vv.height < window.innerHeight - 80;
      var r = iaBar.getBoundingClientRect();
      if (kbOpen) {
        if (iaPreKb === null) iaPreKb = r.top;
        iaBar.style.transition = 'top .25s ease';
        iaBar.style.top = (vv.offsetTop + vv.height - r.height - 12) + 'px';
      } else if (iaPreKb !== null) {
        iaBar.style.transition = 'top .32s ' + EASE;
        iaBar.style.top = (iaState === 'chat') ? (iaBottomY(r.height) + 'px') : (iaPreKb + 'px');
        iaPreKb = null;
      }
    });
  }

  // ---- Banc de test (?iacheck=1) / captures (?iashoot=N) ----
  function iaReport(t) {
    try { apiPost('/api/desktop/clipboard', { text: 'IA-TEST ' + t }); } catch (e) {}
  }
  function iaSelfTest() {
    var rep = [];
    function push(t) { rep.push(t); iaReport(rep.join(' | ')); }
    try {
      openIA();
      push('open=' + iaState);
      setTimeout(function () {
        try {
          iaTx.value = 'Bonjour Agent IA — test du composer.';
          iaAutoGrow();
          push('grow=' + Math.round(parseFloat(iaBar.style.height) || 0));
          iaSendMsg();
          push('sent=' + iaState);
          setTimeout(function () {
            push('msg=' + iaMsgs.children.length);
            setTimeout(function () {
              closeIA();
              setTimeout(function () { push('end=' + iaState); }, 750);
            }, 800);
          }, 250);
        } catch (e2) { push('crash2 ' + e2.message); }
      }, 700);
    } catch (e) { push('crash ' + e.message); }
  }
  if (/[?&]iacheck=1/.test(location.search)) setTimeout(iaSelfTest, 2500);
  (function () {
    var m = /[?&]iashoot=(\d+)/.exec(location.search);
    if (!m) return;
    var mode = m[1];
    if (mode === '10' || mode === '11') {
      setTimeout(function () { openIA(); }, 800);
      setTimeout(function () { iaTx.value = 'Quel modèle choisir pour résumer cette page ?'; iaAutoGrow(); }, 1500);
      setTimeout(function () { iaSendMsg(); }, 2300);
      setTimeout(function () {
        iaModelsOpen();
        if (mode === '11') setTimeout(function () {
          var r = iaMMenu.querySelector('.ia-mrow[data-id="IFM/K2-Horizon-375B-A23B"]');
          if (r) r.click();
          setTimeout(function () {
            var p = iaMMenu.querySelector('.ia-pill[data-lv="medium"]');
            if (p) p.click();
          }, 550);
        }, 550);
      }, 3300);
      return;
    }
    var LONG = 'the deepest background trees. Ultra-detailed textures, nothing is smooth. ' +
      'Macro-level details on bark, leaves, soil, and fur. 4k resolution, sharply focused ' +
      'edges everywhere, natural sunlight filtering through canopy. --ar 16:9 --style raw';
    if (mode === '8' || mode === '9' || mode === '0') {
      // timeline lente : captures en temps réel des états intermédiaires
      setTimeout(function () { openIA(); }, 3000);
      setTimeout(function () {
        iaTx.value = (mode === '0') ? (LONG + ' ' + LONG) : 'Un message qui part vers le haut à droite.';
        iaAutoGrow();
      }, 4200);
      setTimeout(function () { iaSendMsg(); }, 6000);
      if (mode === '9') setTimeout(closeIA, 7200);
      if (mode === '0') setTimeout(iaMenuToggle, 8200);
      return;
    }
    setTimeout(function () {
      openIA();
      if (mode === '1' || mode === '6') return; // composer vide / sonde
      setTimeout(function () {
        if (mode === '7') { iaTx.value = LONG + ' ' + LONG; iaAutoGrow(); return; } // texte très long
        iaTx.value = 'Peux-tu résumer cette page en trois points ?';
        iaAutoGrow();
        if (mode === '4') return; // composer rempli
        setTimeout(function () {
          iaSendMsg();
          if (mode === '2') return; // page agent
          setTimeout(function () {
            iaTx.value = 'Un autre message plus long pour voir comment la bulle se positionne en haut à droite de la zone de messages.';
            iaAutoGrow();
            iaSendMsg();
            if (mode === '3') return;
            setTimeout(function () { closeIA(); }, 1200); // 5 = repli complet
          }, 900);
        }, 800);
      }, 700);
    }, 1200);
  })();

  // ---- Banc de test autonome (?aiostest=1) : prouve chaque couche ----
  function runSelfTest() {
    var r = rfbObj(), c = canvasEl();
    var rep = [];
    rep.push('ui=' + !!window.__aiosUI + ' rfb=' + !!r + ' c2e=' + !!window.__aiosC2E +
             ' btn=' + !!(r && typeof r._handleMouseButton === 'function'));
    rep.push('etat=' + (r && r._rfbConnectionState));
    if (c) {
      var b = c.getBoundingClientRect();
      rep.push('canvas=' + c.width + 'x' + c.height + ' rect=' + Math.round(b.width) + 'x' + Math.round(b.height));
    }
    lastCX = null; lastCY = null;
    try { wheelAt(1); rep.push('wheel-bas OK'); } catch (e) { rep.push('wheel KO ' + e.message); }
    setTimeout(function () { try { wheelAt(1); } catch (e) {} }, 250);
    setTimeout(function () { try { wheelAt(-1); } catch (e) {} }, 500);
    setTimeout(function () {
      try { wheelAt(1); } catch (e) {}
      var txt = rep.join(' | ');
      try { localStorage.setItem('aios.test', txt); } catch (e) {}
      apiPost('/api/desktop/clipboard', { text: 'AIOS-TEST ' + txt });
    }, 800);
  }
  if (/[?&]aiostest=1/.test(location.search)) setTimeout(runSelfTest, 3500);

  // ---- Fluidité du flux : encodage net et rapide (Tight/JPEG haut de gamme) ----
  function tuneRfb() {
    var r = rfbObj();
    if (!r) return;
    try {
      if ('qualityLevel' in r) r.qualityLevel = 8;
      if ('compressionLevel' in r) r.compressionLevel = 2;
    } catch (e) {}
    try { r.__aiosTuned = true; } catch (e) {}
  }
  setInterval(function () {
    var r = rfbObj();
    if (r && !r.__aiosTuned) tuneRfb();
  }, 2000);

  setTimeout(function () {
    lastW = window.innerWidth;
    adaptScreen();
    wake();
    hookClip();
    enableNoVncReconnect();
  }, 1200);
})();
