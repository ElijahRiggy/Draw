/* Blind Draw client. Talks to the game through window.BD_createTransport(). */
(function () {
  'use strict';

  // ---------- Constants ----------
  const PALETTE = ['#14121f', '#ffffff', '#9aa0a6', '#e53935', '#fb8c00', '#fdd835',
    '#43a047', '#00acc1', '#1e88e5', '#8e24aa', '#ec407a', '#795548'];
  const SIZES = [4, 9, 18, 34];
  const AV_COLORS = ['#ff4f8b', '#ffffff', '#ffb3cc', '#ffc9a8', '#ffe68a', '#b4f0cf', '#b2eef2', '#c3cdff',
    '#d9c6ff', '#ffd23f', '#2ee59d', '#6c8cff'];
  const W = 800, H = 600;
  const FADE_MS = 1100, PEEK_MS = 1000, REPLAY_MS = 2600, CLEAR_HOLD_MS = 600;

  const $ = s => document.querySelector(s);
  const canvas = $('#canvas');
  const ctx = canvas.getContext('2d');

  // ---------- Safe storage (sandboxed pages may block it) ----------
  const mem = {};
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return mem[k] ?? null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { mem[k] = v; } },
    del(k) { try { localStorage.removeItem(k); } catch { delete mem[k]; } }
  };
  function randToken() {
    const a = new Uint8Array(16);
    (window.crypto || window.msCrypto).getRandomValues(a);
    return [...a].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  function setUrlRoom(code) {
    try { history.replaceState(null, '', code ? `?room=${code}` : location.pathname); } catch { /* sandbox */ }
  }

  // ---------- Local state ----------
  let token = store.get('bd-token');
  if (!token) { token = randToken(); store.set('bd-token', token); }
  let avatar;
  try { avatar = JSON.parse(store.get('bd-avatar')); } catch { avatar = null; }

  let S = null;              // latest state from the server (personalised)
  let session = null;        // { code } once joined
  let pendingJoin = null;    // join payload waiting for a connection
  let connected = false;
  let strokes = [];          // full drawing for this turn
  let myStrokes = [];        // drawer: { seg, t } for fading ink
  let color = 0, size = 1;
  let pointerDown = false, lastPt = null, cursor = null, pending = [];
  let peekUsed = false, peekUntil = 0;
  let endAt = 0, phaseTotal = 1;
  let replayStart = 0;
  let lastTick = -1;
  let turnSeen = 0;
  // Twist state for the current turn
  let turnStartPerf = 0, inkLeft = 1, strokeDone = false, strokeHadInk = false, warned = {};
  const INK_TOTAL = 4200;            // px of line the Limited Ink pen can draw
  const off = document.createElement('canvas');   // guessers' copy for Pixel Vision
  off.width = W; off.height = H;
  const offCtx = off.getContext('2d');
  const tiny = document.createElement('canvas');
  const tinyCtx = tiny.getContext('2d');
  let pendingCanvas = null;

  function rand(n) { return Math.floor(Math.random() * n); }
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  // ---------- Profile pictures: players draw their own ----------
  const AVATARS = {};   // pid -> { bg, img } as sent by the server
  const SAFE_IMG = /^data:image\/(png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

  function cleanLocalAvatar(a) {
    a = a && typeof a === 'object' ? a : {};
    let bg = parseInt(a.bg !== undefined ? a.bg : a.color, 10);
    if (!(bg >= 0 && bg < AV_COLORS.length)) bg = rand(AV_COLORS.length);
    const img = typeof a.img === 'string' && SAFE_IMG.test(a.img) ? a.img : null;
    return { bg, img };
  }

  function avEl(p, blind, cls) {
    const a = (p && (AVATARS[p.id] || p.avatar)) || {};
    const d = el('div', (cls || 'av') + ' pic');
    d.style.background = AV_COLORS[a.bg] || AV_COLORS[0];
    if (typeof a.img === 'string' && SAFE_IMG.test(a.img)) {
      const im = el('img');
      im.alt = '';
      im.draggable = false;
      im.src = a.img;
      d.append(im);
    } else {
      d.append(el('span', 'pic-initial', ((p && p.name) || '?').trim().charAt(0).toUpperCase() || '?'));
    }
    if (blind) d.append(el('i', 'pic-fold'));
    return d;
  }

  // A marker-style doodle face, used for "Inspire me" and by the test bots.
  function drawDoodle(c, S) {
    const k = S / 256;
    const jitter = v => v + (Math.random() - 0.5) * 6 * k;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.strokeStyle = '#15131c';
    c.lineWidth = 9 * k;
    const cx = 128 * k, cy = 138 * k, rx = (70 + Math.random() * 18) * k, ry = (74 + Math.random() * 18) * k;
    // head
    c.fillStyle = ['#fff', '#ffe0b8', '#c8f2ff', '#ffd6e7', '#e4ffc9', '#f3e6ff'][rand(6)];
    c.beginPath();
    for (let a = 0; a <= Math.PI * 2 + 0.01; a += 0.2) {
      const x = jitter(cx + Math.cos(a) * rx), y = jitter(cy + Math.sin(a) * ry);
      a === 0 ? c.moveTo(x, y) : c.lineTo(x, y);
    }
    c.closePath(); c.fill(); c.stroke();
    // hair / hat
    const top = cy - ry;
    const style = rand(5);
    c.beginPath();
    if (style === 0) { for (let i = -3; i <= 3; i++) { c.moveTo(cx + i * 16 * k, top + 6 * k); c.lineTo(cx + i * 20 * k, top - 26 * k); } }
    else if (style === 1) { c.moveTo(cx - 40 * k, top + 10 * k); c.quadraticCurveTo(cx, top - 50 * k, cx + 40 * k, top + 10 * k); }
    else if (style === 2) { c.moveTo(cx, top); c.bezierCurveTo(cx - 10 * k, top - 40 * k, cx + 30 * k, top - 40 * k, cx + 14 * k, top - 14 * k); }
    else if (style === 3) { c.fillStyle = ['#ff4f8b', '#3b5bff', '#ffd23f', '#2ee59d'][rand(4)]; c.moveTo(cx - 34 * k, top + 12 * k); c.lineTo(cx, top - 54 * k); c.lineTo(cx + 34 * k, top + 12 * k); c.closePath(); c.fill(); }
    c.stroke();
    // eyes
    const ey = cy - 12 * k, ex = 30 * k;
    const eyes = rand(4);
    c.fillStyle = '#15131c';
    [-1, 1].forEach(s => {
      const x = cx + s * ex;
      c.beginPath();
      if (eyes === 0) { c.arc(x, ey, 9 * k, 0, Math.PI * 2); c.fill(); }
      else if (eyes === 1) { c.arc(x, ey + 4 * k, 12 * k, Math.PI * 1.1, Math.PI * 1.9); c.stroke(); }
      else if (eyes === 2) { c.fillStyle = '#fff'; c.arc(x, ey, 16 * k, 0, Math.PI * 2); c.fill(); c.stroke(); c.fillStyle = '#15131c'; c.beginPath(); c.arc(x + 4 * k, ey + 3 * k, 6 * k, 0, Math.PI * 2); c.fill(); }
      else { c.moveTo(x - 10 * k, ey - 8 * k); c.lineTo(x + 10 * k, ey + 8 * k); c.moveTo(x + 10 * k, ey - 8 * k); c.lineTo(x - 10 * k, ey + 8 * k); c.stroke(); }
    });
    // mouth
    const my = cy + 34 * k;
    const mouth = rand(4);
    c.beginPath();
    if (mouth === 0) { c.moveTo(cx - 28 * k, my - 6 * k); c.quadraticCurveTo(cx, my + 26 * k, cx + 28 * k, my - 6 * k); c.stroke(); }
    else if (mouth === 1) { c.fillStyle = '#15131c'; c.ellipse(cx, my, 16 * k, 20 * k, 0, 0, Math.PI * 2); c.fill(); }
    else if (mouth === 2) { c.moveTo(cx - 24 * k, my); c.lineTo(cx + 24 * k, my); c.stroke(); }
    else { c.moveTo(cx - 30 * k, my); c.quadraticCurveTo(cx - 15 * k, my + 14 * k, cx, my); c.quadraticCurveTo(cx + 15 * k, my + 14 * k, cx + 30 * k, my); c.stroke(); }
    // cheeks
    if (Math.random() < 0.5) {
      c.fillStyle = 'rgba(255,79,139,.45)';
      [-1, 1].forEach(s => { c.beginPath(); c.arc(cx + s * 50 * k, my - 14 * k, 12 * k, 0, Math.PI * 2); c.fill(); });
    }
  }
  window.BD_makeDoodle = function () {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    drawDoodle(cv.getContext('2d'), 128);
    return { bg: rand(AV_COLORS.length), img: cv.toDataURL('image/png') };
  };

  function exportAvatar(srcCanvas) {
    for (const size of [256, 200, 160, 128]) {
      const cv = document.createElement('canvas');
      cv.width = cv.height = size;
      const c = cv.getContext('2d');
      c.imageSmoothingQuality = 'high';
      c.drawImage(srcCanvas, 0, 0, size, size);
      let url = cv.toDataURL('image/webp', 0.92);
      if (!url.startsWith('data:image/webp')) url = cv.toDataURL('image/png');
      if (url.length < 62000) return url;
    }
    return null;
  }

  // Drawing pad for your profile picture.
  const PAD_INKS = ['#15131c', '#ffffff', '#ff4f8b', '#ff8a3d', '#ffd23f', '#2ee59d', '#5aa9ff', '#9b6bff', '#c9a6ff', '#8b5a3c'];
  const ICONS = {
    pencil: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"><path d="M4 20l1.2-5L16 4.2 19.8 8 9 18.8z"/><path d="M13.6 6.6l3.8 3.8"/></svg>',
    eraser: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"><path d="M9 20h11"/><path d="M4.5 15.5l9.5-9.5 5 5-9 9H8.5z"/><path d="M9.5 10.5l5 5"/></svg>',
    undo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"><path d="M9 5L4 10l5 5"/><path d="M4 10h10a6 6 0 0 1 0 12h-3"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>',
    dice: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="4"/><g fill="currentColor" stroke="none"><circle cx="9" cy="9" r="1.6"/><circle cx="15" cy="9" r="1.6"/><circle cx="9" cy="15" r="1.6"/><circle cx="15" cy="15" r="1.6"/></g></svg>'
  };
  function buildPad(root, onChange) {
    const P = 512; // drawn at high resolution, then shrunk for sending
    const stage = el('div', 'pad-stage');
    const cv = el('canvas', 'pad-canvas');
    cv.width = cv.height = P;
    const ph = el('div', 'pad-hint', 'Draw your face!');
    stage.append(cv, ph);
    const c = cv.getContext('2d');

    let ink = 0, width = 1, erasing = false;
    let base = null, strokes = [], cur = null;

    const side = el('div', 'pad-side');
    const inks = el('div', 'pad-inks');
    const bgRow = el('div', 'pad-bg');
    const top = el('div', 'pad-top');
    top.append(stage, side);
    root.replaceChildren(top, inks, bgRow);

    function btn(icon, title, fn, cls) {
      const b = el('button', 'pad-btn' + (cls ? ' ' + cls : ''));
      b.type = 'button';
      b.innerHTML = ICONS[icon];
      b.title = title;
      b.setAttribute('aria-label', title);
      b.onclick = fn;
      return b;
    }
    PAD_INKS.forEach((col, i) => {
      const b = el('button', 'pad-ink');
      b.type = 'button';
      b.style.background = col;
      b.setAttribute('aria-label', 'Ink colour ' + (i + 1));
      b.onclick = () => { ink = i; erasing = false; paintTools(); };
      inks.append(b);
    });
    // Tap the pencil again to switch between a thin and a thick pen.
    const pen = btn('pencil', 'Pen (tap again for thick/thin)', () => {
      if (!erasing) width = width ? 0 : 1;
      erasing = false;
      paintTools();
    });
    const wdot = el('i', 'wdot');
    pen.append(wdot);
    const eraser = btn('eraser', 'Eraser', () => { erasing = true; paintTools(); });
    const undo = btn('undo', 'Undo', () => { strokes.pop(); redraw(); commit(); });
    const clear = btn('trash', 'Clear', () => { base = null; strokes = []; redraw(); commit(); });
    const dice = btn('dice', 'Random face', () => {
      const t = document.createElement('canvas');
      t.width = t.height = P;
      drawDoodle(t.getContext('2d'), P);
      base = t; strokes = [];
      avatar.bg = rand(AV_COLORS.length);
      redraw(); commit();
      stage.animate([{ transform: 'rotate(-8deg) scale(.9)' }, { transform: 'none' }], { duration: 280, easing: 'ease-out' });
    });
    side.append(pen, eraser, undo, clear, dice);

    bgRow.append(el('span', 'pad-label', 'Background'));
    AV_COLORS.forEach((col, i) => {
      const b = el('button', 'pad-bgdot');
      b.type = 'button';
      b.style.background = col;
      b.setAttribute('aria-label', 'Background colour ' + (i + 1));
      b.onclick = () => { avatar.bg = i; paintTools(); commit(); };
      bgRow.append(b);
    });

    function paintTools() {
      inks.querySelectorAll('.pad-ink').forEach((b, i) => b.classList.toggle('on', !erasing && i === ink));
      pen.classList.toggle('on', !erasing);
      eraser.classList.toggle('on', erasing);
      wdot.style.width = wdot.style.height = (width ? 9 : 5) + 'px';
      bgRow.querySelectorAll('.pad-bgdot').forEach((b, i) => b.classList.toggle('on', i === avatar.bg));
      stage.style.background = AV_COLORS[avatar.bg];
      undo.disabled = strokes.length === 0;
    }
    function drawStroke(s) {
      c.save();
      c.globalCompositeOperation = s.erase ? 'destination-out' : 'source-over';
      c.strokeStyle = s.erase ? '#000' : PAD_INKS[s.c];
      c.fillStyle = c.strokeStyle;
      c.lineWidth = s.w;
      c.lineCap = 'round';
      c.lineJoin = 'round';
      const pts = s.pts;
      c.beginPath();
      if (pts.length === 1) {
        c.arc(pts[0][0], pts[0][1], s.w / 2, 0, Math.PI * 2);
        c.fill();
      } else {
        c.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length - 1; i++) {
          const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
          c.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
        }
        const l = pts[pts.length - 1];
        c.lineTo(l[0], l[1]);
        c.stroke();
      }
      c.restore();
    }
    function redraw() {
      c.clearRect(0, 0, P, P);
      if (base) c.drawImage(base, 0, 0, P, P);
      strokes.forEach(drawStroke);
      if (cur) drawStroke(cur);
      ph.classList.toggle('hidden', !!(base || strokes.length || cur));
      paintTools();
    }
    function commit() {
      const empty = !base && strokes.length === 0;
      avatar.img = empty ? null : exportAvatar(cv);
      // Keep a full-size copy on this device so re-editing stays sharp.
      if (empty) store.del('bd-avatar-hi');
      else { try { store.set('bd-avatar-hi', cv.toDataURL('image/png')); } catch { /* storage full */ } }
      onChange(avatar);
    }
    function pt(e) {
      const r = cv.getBoundingClientRect();
      return [(e.clientX - r.left) / r.width * P, (e.clientY - r.top) / r.height * P];
    }
    cv.addEventListener('pointerdown', e => {
      e.preventDefault();
      cv.setPointerCapture(e.pointerId);
      cur = { c: ink, w: erasing ? 52 : (width ? 28 : 12), erase: erasing, pts: [pt(e)] };
      redraw();
    });
    cv.addEventListener('pointermove', e => {
      if (!cur) return;
      const p = pt(e), l = cur.pts[cur.pts.length - 1];
      if (Math.hypot(p[0] - l[0], p[1] - l[1]) < 2) return;
      cur.pts.push(p);
      redraw();
    });
    const end = () => {
      if (!cur) return;
      strokes.push(cur);
      if (strokes.length > 60) {          // flatten old strokes so undo history stays small
        const t = document.createElement('canvas');
        t.width = t.height = P;
        const tc = t.getContext('2d');
        if (base) tc.drawImage(base, 0, 0, P, P);
        const keep = strokes.splice(0, strokes.length - 30);
        const saved = c.getImageData(0, 0, P, P);
        c.clearRect(0, 0, P, P);
        if (base) c.drawImage(base, 0, 0, P, P);
        keep.forEach(drawStroke);
        tc.clearRect(0, 0, P, P);
        tc.drawImage(cv, 0, 0);
        base = t;
        c.putImageData(saved, 0, 0);
      }
      cur = null;
      redraw();
      commit();
    };
    ['pointerup', 'pointercancel'].forEach(ev => cv.addEventListener(ev, end));

    // Load the saved picture as the starting point.
    function load() {
      strokes = []; cur = null; base = null;
      if (avatar.img) {
        const hi = store.get('bd-avatar-hi');
        const im = new Image();
        im.onload = () => { base = im; redraw(); };
        im.src = hi && /^data:image\/png;base64,/.test(hi) ? hi : avatar.img;
      }
      redraw();
    }
    load();
    return { load };
  }

  avatar = cleanLocalAvatar(avatar);

  // ---------- Theme (light / dark) ----------
  function currentTheme() { return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'; }
  const SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="#ffd23f" stroke-width="2.4" stroke-linecap="round"><circle cx="12" cy="12" r="4.5" fill="#ffd23f"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/></svg>';
  const MOON = '<svg viewBox="0 0 24 24"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z" fill="#ffd23f"/></svg>';
  const SOUND_ON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/></svg>';
  const SOUND_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/><path d="M16 9l5 6M21 9l-5 6"/></svg>';
  function paintThemeButtons() {
    const dark = currentTheme() === 'dark';
    document.querySelectorAll('.theme-btn').forEach(b => {
      if (b.classList.contains('round-btn')) b.innerHTML = dark ? SUN : MOON;
      else b.textContent = dark ? '☀️' : '🌙';
      b.title = dark ? 'Light mode' : 'Dark mode';
    });
  }
  document.querySelectorAll('.theme-btn').forEach(b => {
    b.onclick = () => {
      const next = currentTheme() === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      store.set('bd-theme', next);
      paintThemeButtons();
    };
  });
  if (!document.documentElement.dataset.theme) {
    let t = store.get('bd-theme');
    if (!t) t = 'dark';
    document.documentElement.dataset.theme = t;
  }
  paintThemeButtons();

  // ---------- Sound ----------
  const Sound = {
    ctx: null,
    muted: store.get('bd-muted') === '1',
    play(notes, dur, type, vol) {
      if (this.muted) return;
      try {
        this.ctx = this.ctx || new (window.AudioContext || window.webkitAudioContext)();
        const t0 = this.ctx.currentTime;
        notes.forEach((f, i) => {
          const osc = this.ctx.createOscillator(), g = this.ctx.createGain();
          osc.type = type || 'triangle';
          osc.frequency.value = f;
          const s = t0 + i * dur;
          g.gain.setValueAtTime(vol || 0.07, s);
          g.gain.exponentialRampToValueAtTime(0.0001, s + dur);
          osc.connect(g).connect(this.ctx.destination);
          osc.start(s);
          osc.stop(s + dur + 0.02);
        });
      } catch { /* no audio */ }
    },
    good() { this.play([660, 880], 0.1); },
    win() { this.play([523, 659, 784, 1047], 0.09); },
    turn() { this.play([392, 523], 0.12, 'sine', 0.06); },
    tick() { this.play([1000], 0.05, 'square', 0.025); },
    reveal() { this.play([440, 349, 262], 0.12, 'sine', 0.06); }
  };
  function renderMute() {
    document.querySelectorAll('.mute-btn').forEach(b => {
      if (b.classList.contains('round-btn')) b.innerHTML = Sound.muted ? SOUND_OFF : SOUND_ON;
      else b.textContent = Sound.muted ? '🔇' : '🔊';
      b.title = Sound.muted ? 'Sound off' : 'Sound on';
    });
  }
  document.querySelectorAll('.mute-btn').forEach(b => {
    b.onclick = () => {
      Sound.muted = !Sound.muted;
      store.set('bd-muted', Sound.muted ? '1' : '0');
      renderMute();
    };
  });
  renderMute();

  // ---------- UI helpers ----------
  function show(id) {
    document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === id));
  }
  function toast(text, ms) {
    const t = $('#toast');
    t.textContent = text;
    t.classList.remove('hidden');
    t.style.animation = 'none'; void t.offsetWidth; t.style.animation = '';
    clearTimeout(toast.t);
    toast.t = setTimeout(() => t.classList.add('hidden'), ms || 2200);
  }
  function confetti(n) {
    const box = $('#confetti');
    const cols = ['#ffd23f', '#ff5c8a', '#3ddc97', '#6c8cff', '#ff8a3d', '#ffffff'];
    for (let i = 0; i < (n || 80); i++) {
      const c = el('i');
      c.style.left = Math.random() * 100 + 'vw';
      c.style.background = cols[rand(cols.length)];
      c.style.animationDuration = 1.6 + Math.random() * 1.6 + 's';
      c.style.animationDelay = Math.random() * 0.4 + 's';
      c.style.transform = `rotate(${rand(360)}deg)`;
      box.append(c);
      setTimeout(() => c.remove(), 3800);
    }
  }
  function playerById(id) { return S && S.players.find(p => p.id === id); }

  // ---------- Transport ----------
  const net = window.BD_createTransport();
  net.onStatus(up => {
    connected = up;
    $('#netBanner').classList.toggle('hidden', up || !session);
    if (up) {
      if (session) sendJoin({ code: session.code });       // automatic rejoin after a drop
      else if (pendingJoin) { sendJoin(pendingJoin); }
    }
  });

  function sendJoin(extra) {
    const name = ($('#nameInput').value || store.get('bd-name') || '').trim();
    const payload = Object.assign({ name, avatar, token }, extra);
    if (!connected) { pendingJoin = extra; return; }
    pendingJoin = null;
    net.emit('join', payload);
  }

  net.on('joined', d => {
    session = { code: d.code };
    if (d.token && d.token !== token) { token = d.token; store.set('bd-token', token); }
    store.set('bd-room', d.code);
    setUrlRoom(d.code);
    $('#kicked').classList.add('hidden');
  });

  net.on('avatars', m => {
    Object.assign(AVATARS, m);
    if (!S) return;
    if (S.phase === 'lobby') renderLobby(); else renderAudience();
  });

  net.on('joinError', d => {
    session = null;
    store.del('bd-room');
    setUrlRoom(null);
    showHome();
    $('#homeError').textContent = d.message || 'Could not join.';
  });

  net.on('kicked', () => {
    session = null;
    $('#kicked').classList.remove('hidden');
  });
  $('#playHereBtn').onclick = () => {
    const code = store.get('bd-room');
    if (code) sendJoin({ code });
    $('#kicked').classList.add('hidden');
  };

  function leave() {
    net.emit('leave');
    session = null;
    S = null;
    store.del('bd-room');
    setUrlRoom(null);
    showHome();
  }
  $('#lobbyLeaveBtn').onclick = leave;
  // In-page confirm (window.confirm is blocked in some embeds).
  $('#gameLeaveBtn').onclick = () => $('#leaveModal').classList.remove('hidden');
  $('#stayBtn').onclick = () => $('#leaveModal').classList.add('hidden');
  $('#confirmLeaveBtn').onclick = () => { $('#leaveModal').classList.add('hidden'); leave(); };
  $('#leaveModal').addEventListener('click', e => { if (e.target.id === 'leaveModal') $('#stayBtn').click(); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { $('#leaveModal').classList.add('hidden'); $('#lookModal').classList.add('hidden'); }
  });

  // ---------- Home ----------
  const params = new URLSearchParams(location.search);
  const urlRoom = (params.get('room') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);

  function saveAvatarLocal() { try { store.set('bd-avatar', JSON.stringify(avatar)); } catch { /* too big */ } }
  const homePad = buildPad($('#customizer'), () => saveAvatarLocal());

  function showHome() {
    show('home');
    const invite = (new URLSearchParams(location.search).get('room') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    $('#inviteBlock').classList.toggle('hidden', !invite);
    $('#mainActions').classList.toggle('hidden', !!invite);
    $('#inviteCode').textContent = invite;
  }

  function tryJoin(code, isPublic) {
    const name = $('#nameInput').value.trim();
    if (!name) {
      $('#homeError').textContent = 'Give yourself a name first.';
      $('#nameInput').focus();
      return;
    }
    store.set('bd-name', name);
    $('#homeError').textContent = '';
    show('connecting');
    $('#connectingText').textContent = isPublic ? 'Finding a game…' : code ? `Joining ${code}…` : 'Making your room…';
    sendJoin(isPublic ? { code: '', public: true } : { code: code || '' });
  }
  $('#playBtn').onclick = () => tryJoin('', true);
  $('#createBtn').onclick = () => tryJoin('');
  $('#joinBtn').onclick = () => {
    const c = $('#codeInput').value.toUpperCase().replace(/[^A-Z]/g, '');
    if (c.length !== 4) { $('#homeError').textContent = 'Room codes are 4 letters.'; return; }
    tryJoin(c);
  };
  $('#codeInput').addEventListener('keydown', e => { if (e.key === 'Enter') $('#joinBtn').click(); });
  $('#joinInviteBtn').onclick = () => tryJoin(urlRoom || new URLSearchParams(location.search).get('room'));
  $('#nameInput').addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    if (!$('#inviteBlock').classList.contains('hidden')) $('#joinInviteBtn').click();
    else $('#playBtn').click();
  });
  $('#createInsteadBtn').onclick = () => { setUrlRoom(null); showHome(); };

  $('#nameInput').value = store.get('bd-name') || '';

  // Refresh / reopen: if we were already in this room, slide straight back in.
  if (window.BD_TEST) store.del('bd-room'); // test rooms live in the page, so they never survive a reload
  if (!window.BD_TEST && urlRoom && store.get('bd-room') === urlRoom && store.get('bd-name')) {
    show('connecting');
    $('#connectingText').textContent = 'Rejoining your game…';
    session = { code: urlRoom };
    if (connected) sendJoin({ code: urlRoom });
  } else {
    showHome();
  }

  // ---------- Lobby ----------
  $('#copyBtn').onclick = async () => {
    const link = $('#inviteLink').value;
    try { await navigator.clipboard.writeText(link); toast('Invite link copied'); }
    catch { $('#inviteLink').select(); toast('Copy the link from the box'); }
  };
  $('#startBtn').onclick = () => net.emit('start');
  let lobbyPad = null;
  let avatarTimer = 0;
  $('#editLookBtn').onclick = () => {
    if (!lobbyPad) {
      lobbyPad = buildPad($('#lobbyCustomizer'), () => {
        saveAvatarLocal();
        clearTimeout(avatarTimer);
        avatarTimer = setTimeout(() => net.emit('avatar', avatar), 450);
      });
    } else lobbyPad.load();
    $('#lookModal').classList.remove('hidden');
  };
  $('#lookDoneBtn').onclick = () => {
    $('#lookModal').classList.add('hidden');
    clearTimeout(avatarTimer);
    net.emit('avatar', avatar);
    homePad.load();
  };
  $('#lookModal').addEventListener('click', e => { if (e.target.id === 'lookModal') $('#lookDoneBtn').click(); });
  $('#addBotBtn').onclick = () => { if (window.BD_TEST && S) window.BD_TEST.addBot(S.code); };

  function segButtons(container, items, current, enabled, onPick) {
    container.replaceChildren();
    items.forEach(([val, label]) => {
      const b = el('button', String(val) === String(current) ? 'on' : '', label);
      b.type = 'button';
      b.disabled = !enabled;
      b.onclick = () => onPick(val);
      container.append(b);
    });
  }

  function renderLobby() {
    const isHost = S.hostId === S.me && !S.public;
    $('#roomLabel').textContent = S.public ? 'Public game' : 'Private room';
    $('#ticketNote').textContent = S.public
      ? 'Anyone can drop in. Share the link to bring friends to this game.'
      : 'Send the link to friends. Anyone with it can join.';
    $('#publicInfo').classList.toggle('hidden', !S.public);
    $('#settingsBody').classList.toggle('hidden', !!S.public);
    $('#roomCode').textContent = S.code;
    let base = location.origin && location.origin !== 'null' ? location.origin + location.pathname : '';
    $('#inviteLink').value = base ? `${base}?room=${S.code}` : `Room code: ${S.code}`;
    $('#seatCount').textContent = `${S.players.length} / 10`;

    const seats = $('#seats');
    seats.replaceChildren();
    S.players.forEach(p => {
      const s = el('div', 'seat' + (p.id === S.me ? ' me' : '') + (p.connected ? '' : ' away'));
      s.append(avEl(p, false));
      s.append(el('div', 'nm', p.name + (p.id === S.me ? ' (you)' : '')));
      if (p.id === S.hostId && !S.public) s.append(el('div', 'crown', '👑'));
      seats.append(s);
    });
    for (let i = S.players.length; i < Math.max(4, S.players.length + 1) && i < 10; i++) {
      const e = el('button', 'seat empty');
      e.type = 'button';
      e.append(el('b', '', '+'), el('span', '', 'Invite a friend'));
      e.onclick = () => $('#copyBtn').click();
      seats.append(e);
    }

    const rounds = [];
    for (let r = 1; r <= S.options.maxRounds; r++) rounds.push([r, String(r)]);
    segButtons($('#roundsSeg'), rounds, S.settings.rounds, isHost, v => net.emit('settings', { rounds: v }));
    segButtons($('#timeSeg'), S.options.drawTimes.map(t => [t, t + 's']), S.settings.drawTime, isHost,
      v => net.emit('settings', { drawTime: v }));
    const grid = $('#modSeg');
    grid.replaceChildren();
    const twists = [{ id: 'random', icon: '🎲', name: 'Random', desc: 'A different twist every turn.' }].concat(S.options.modifiers);
    const current = S.settings.modifier || 'random';
    twists.forEach(m => {
      const b = el('button', 'twist' + (m.id === current ? ' on' : ''));
      b.type = 'button';
      b.title = m.desc;
      b.disabled = !isHost;
      b.append(el('i', '', m.icon), el('span', '', m.name));
      b.onclick = () => net.emit('settings', { modifier: m.id });
      b.onmouseenter = () => { $('#twistDesc').textContent = m.desc; };
      b.onmouseleave = () => { const c = twists.find(x => x.id === current); $('#twistDesc').textContent = c ? c.desc : ''; };
      grid.append(b);
    });
    const cur = twists.find(x => x.id === current);
    $('#twistDesc').textContent = cur ? `${cur.icon} ${cur.name}: ${cur.desc}` : '';

    $('#addBotBtn').classList.toggle('hidden', !(S.test && (isHost || S.public)));
    $('#startBtn').classList.toggle('hidden', !isHost);
    const ready = S.players.filter(p => p.connected).length >= 2;
    $('#startBtn').disabled = !ready;
    const note = $('#lobbyNote');
    note.classList.toggle('live', !!(S.public && S.deadlineIn > 0));
    if (S.public) note.textContent = S.deadlineIn > 0 ? `Starting in ${Math.ceil(S.deadlineIn / 1000)}…` : 'Waiting for one more player…';
    else note.textContent = isHost
      ? (ready ? 'Everyone in? Hit start.' : (S.test ? 'Add a test bot, or invite a friend.' : 'Invite at least one friend to start.'))
      : 'Waiting for the host to start…';
  }

  // ---------- State handling ----------
  net.on('state', s => {
    const prev = S;
    S = s;
    endAt = Date.now() + s.deadlineIn;
    if (s.phase === 'drawing' && s.turn) phaseTotal = s.turn.duration || 1;
    else if (!prev || prev.phase !== s.phase || (prev.turn && s.turn && prev.turn.id !== s.turn.id)) phaseTotal = Math.max(1, s.deadlineIn);

    if (s.phase === 'lobby') {
      show('lobby');
      renderLobby();
      return;
    }
    show('game');

    const newTurn = s.turn && s.turn.id !== turnSeen;
    if (newTurn) {
      turnSeen = s.turn.id;
      strokes = (pendingCanvas && pendingCanvas.turnId === s.turn.id) ? pendingCanvas.strokes.slice() : [];
      pendingCanvas = null;
      myStrokes = []; pending = [];
      peekUsed = false; peekUntil = 0;
      lastTick = -1;
      turnStartPerf = performance.now(); inkLeft = 1; strokeDone = false; warned = {};
      resetOff();
      if (s.phase === 'drawing' && strokes.length) redrawAll(); else paintWhite();
    }
    const phaseChanged = !prev || prev.phase !== s.phase || newTurn;

    if (phaseChanged) {
      if (s.phase === 'drawing') {
        Sound.turn();
        if (!isDrawer()) setTimeout(() => { if (window.innerWidth > 860) $('#guessInput').focus({ preventScroll: true }); }, 50);
      }
      if (s.phase === 'reveal') { replayStart = performance.now(); Sound.reveal(); }
      if (s.phase === 'gameover') {
        confetti(140);
        Sound.win();
      }
    }
    renderHud();
    renderAudience();
    renderDock();
    renderStage(phaseChanged);
  });

  function modId() { return S && S.turn && S.turn.modifier ? S.turn.modifier.id : ''; }
  function pixelMode() { return modId() === 'pixel' && S.phase === 'drawing' && !iAmArtist(); }
  function isDrawer() { return !!(S && S.turn && S.turn.drawerId === S.me && S.phase === 'drawing'); }
  function iAmArtist() { return !!(S && S.turn && S.turn.drawerId === S.me); }

  function renderHud() {
    $('#roundPill').textContent = S.phase === 'gameover' ? 'Final' : `Round ${S.round} of ${S.rounds}`;
    const cap = $('#caption'), tiles = $('#tiles');
    tiles.replaceChildren();
    const t = S.turn;
    const me = playerById(S.me);
    if (S.phase === 'gameover') {
      cap.textContent = 'That’s a wrap';
      tiles.append(el('span', 'status', 'Game over!'));
      return;
    }
    if (!t) return;
    const artist = playerById(t.drawerId);
    if (S.phase === 'choosing') {
      cap.textContent = iAmArtist() ? 'Your turn' : `${artist ? artist.name : 'Someone'} is choosing`;
      tiles.append(el('span', 'status', iAmArtist() ? 'Pick a word' : '…'));
      return;
    }
    if (S.phase === 'reveal') {
      cap.textContent = 'The word was';
      renderTiles(tiles, t.word || '(skipped)', 'solid');
      return;
    }
    // drawing
    if (iAmArtist()) {
      cap.textContent = 'Your word' + (t.tier ? ` · ${t.tier.label} ×${t.tier.mult}` : '');
      renderTiles(tiles, t.word, 'solid');
    } else if (me && me.guessed) {
      cap.textContent = 'You got it ✓';
      renderTiles(tiles, t.word, 'open');
    } else {
      const n = (t.hint || '').replace(/[^a-z0-9_]/gi, '').length;
      cap.textContent = `Guess the word · ${n} letters` + (t.tier ? ` · ${t.tier.label} ×${t.tier.mult}` : '');
      renderTiles(tiles, t.hint || '', 'hint');
    }
  }

  function renderTiles(box, text, mode) {
    text.split(' ').forEach(word => {
      const w = el('div', 'tile-word');
      [...word].forEach(ch => {
        if (!/[a-z0-9_]/i.test(ch)) { w.append(el('div', 'tile sym', ch)); return; }
        if (mode === 'hint') {
          w.append(ch === '_' ? el('div', 'tile') : el('div', 'tile open', ch));
        } else {
          w.append(el('div', 'tile ' + (mode === 'solid' ? 'solid' : 'open'), ch));
        }
      });
      box.append(w);
    });
  }

  function renderAudience() {
    const box = $('#audience');
    const keepBubbles = {};
    box.querySelectorAll('.fan').forEach(f => {
      const b = f.querySelector('.bubble');
      if (b) keepBubbles[f.dataset.id] = b;
    });
    box.replaceChildren();
    const ranked = [...S.players].sort((a, b) => b.score - a.score);
    const rankOf = {};
    ranked.forEach((p, i) => { rankOf[p.id] = i + 1; });
    S.players.forEach(p => {
      const artist = S.turn && S.turn.drawerId === p.id && S.phase !== 'gameover';
      const f = el('div', 'fan');
      f.dataset.id = p.id;
      if (p.id === S.me) f.classList.add('me');
      if (artist) f.classList.add('drawer');
      if (p.guessed) f.classList.add('got');
      if (!p.connected) f.classList.add('away');
      f.append(el('span', 'rank', '#' + rankOf[p.id]));
      f.append(avEl(p, artist && S.phase !== 'reveal' && !!(S.turn && S.turn.modifier && S.turn.modifier.blind)));
      f.append(el('div', 'nm', p.name));
      f.append(el('div', 'sc', p.score + ' pts'));
      if (artist) f.append(el('span', 'badge', '✏️'));
      else if (p.guessed) f.append(el('span', 'badge', '✅'));
      else if (!p.connected) f.append(el('span', 'badge', '📡'));
      if (keepBubbles[p.id]) f.append(keepBubbles[p.id]);
      box.append(f);
    });
  }

  function bubble(pid, text, good) {
    const f = document.querySelector(`.fan[data-id="${CSS.escape(pid)}"]`);
    if (!f) return;
    const old = f.querySelector('.bubble');
    if (old) old.remove();
    const b = el('div', 'bubble' + (good ? ' good' : ''), text);
    f.append(b);
    setTimeout(() => b.remove(), 2700);
  }

  function renderDock() {
    const drawing = isDrawer();
    $('#dock').classList.toggle('hidden', !drawing);
    if (!drawing) return;
    const mod = S.turn.modifier;
    $('#peekBtn').classList.toggle('hidden', mod.id !== 'peek');
    $('#peekBtn').disabled = peekUsed;
  }

  function modCard(mod) {
    const d = el('div', 'mod-card');
    d.append(el('div', 'mod-icon', mod.icon));
    d.append(el('div', 'mod-name', mod.name));
    d.append(el('div', 'mod-desc', mod.desc));
    return d;
  }

  function renderStage(changed) {
    const ov = $('#stageOverlay'), banner = $('#stageBanner'), chip = $('#modChip');
    const t = S.turn;
    chip.classList.toggle('hidden', !(t && S.phase === 'drawing'));
    if (t && S.phase === 'drawing') {
      chip.textContent = `${t.modifier.icon} ${t.modifier.name}` + (t.tier ? `  ·  ${t.tier.label} ×${t.tier.mult}` : '');
      chip.dataset.tier = t.tier ? t.tier.id : '';
    }
    $('#guessInput').placeholder = iAmArtist() && S.phase === 'drawing' ? 'Chat (no spoilers!)' : 'Type your guess…';
    const meP = playerById(S.me);
    $('#feedHint').textContent = S.phase !== 'drawing' ? '' : iAmArtist() ? 'Drawing ✏️' : (meP && meP.guessed ? 'Got it ✓' : 'Guess!');

    if (!changed && S.phase !== 'gameover') {
      // Only gains change mid-reveal; update banner text quietly.
      if (S.phase === 'reveal') fillRevealBanner(banner);
      return;
    }

    if (S.phase === 'choosing') {
      banner.classList.add('hidden');
      const artist = playerById(t.drawerId);
      const wrap = el('div');
      if (iAmArtist()) {
        wrap.append(el('div', 'ov-title', 'Your turn! This round’s twist:'));
        wrap.append(modCard(t.modifier));
        const row = el('div', 'choices');
        (t.choices || []).forEach((c, i) => {
          const b = el('button', 'choice tier-' + c.tier);
          b.append(el('span', 'choice-tier', `${c.tier === 'easy' ? 'Easy' : c.tier === 'hard' ? 'Hard' : 'Medium'} · ×${c.mult}`));
          b.append(el('span', 'choice-word', c.word));
          b.type = 'button';
          b.onclick = () => { net.emit('choose', i); b.disabled = true; };
          row.append(b);
        });
        wrap.append(row);
        wrap.append(el('p', 'ov-sub', 'Harder words = more points for you and the guessers.'));
      } else {
        if (artist) wrap.append(avEl(artist, !!t.modifier.blind, 'ov-avatar'));
        wrap.append(el('div', 'ov-title', `${artist ? artist.name : 'The artist'} is picking a word`));
        wrap.append(modCard(t.modifier));
      }
      ov.replaceChildren(wrap);
      ov.classList.remove('hidden');
      return;
    }

    if (S.phase === 'drawing') {
      ov.classList.add('hidden');
      if (iAmArtist()) {
        banner.replaceChildren(el('div', 'banner-title', `${t.modifier.icon} ${t.modifier.desc}`));
        banner.classList.remove('hidden');
        clearTimeout(renderStage.bt);
        renderStage.bt = setTimeout(() => banner.classList.add('hidden'), 3200);
      } else {
        banner.classList.add('hidden');
        redrawAll();
      }
      return;
    }

    if (S.phase === 'reveal') {
      ov.classList.add('hidden');
      fillRevealBanner(banner);
      banner.classList.remove('hidden');
      return;
    }

    if (S.phase === 'gameover') {
      banner.classList.add('hidden');
      if (!changed && !ov.classList.contains('hidden')) {
        // Host may have changed; refresh buttons only.
      }
      ov.replaceChildren(gameOverView());
      ov.classList.remove('hidden');
    }
  }

  function fillRevealBanner(banner) {
    const t = S.turn;
    const nodes = [];
    if (iAmArtist() && t.word) {
      const h = el('div', 'banner-title');
      h.append('👀 Here’s what you really drew: ');
      h.append(el('em', '', t.word));
      nodes.push(h);
    } else {
      const why = t.reason === 'drawerLeft' ? 'The artist left.' : t.reason === 'allGuessed' ? 'Everyone got it!' : 'Time’s up!';
      const h = el('div', 'banner-title', why + ' It was ');
      h.append(el('em', '', t.word || '…'));
      nodes.push(h);
    }
    const g = el('div', 'gains');
    const gains = Object.entries(t.gains || {}).sort((a, b) => b[1] - a[1]);
    gains.forEach(([id, pts]) => {
      const p = playerById(id);
      if (p) g.append(el('span', 'gain', `${p.name} +${pts}`));
    });
    if (!gains.length && t.word) g.append(el('span', 'muted small', 'Nobody got it 💀'));
    nodes.push(g);
    banner.replaceChildren(...nodes);
  }

  function gameOverView() {
    const wrap = el('div', 'gameover');
    wrap.append(el('div', 'ov-title', '🏆 Final scores'));
    const r = S.ranking || [];
    const pod = el('div', 'podium');
    [1, 0, 2].forEach(i => {
      const p = r[i];
      if (!p) return;
      const d = el('div', 'pod p' + (i + 1));
      d.append(avEl(p, false));
      d.append(el('div', 'nm', p.name + (p.id === S.me ? ' (you)' : '')));
      d.append(el('div', 'pts', p.score + ' pts'));
      d.append(el('div', 'block', String(i + 1)));
      pod.append(d);
    });
    wrap.append(pod);
    if (r.length > 3) {
      const rest = el('ol', 'rest');
      r.slice(3).forEach((p, i) => {
        const li = el('li');
        li.append(el('span', '', `#${i + 4} ${p.name}`));
        li.append(el('b', '', String(p.score)));
        rest.append(li);
      });
      wrap.append(rest);
    }
    if (S.public) {
      wrap.append(el('div', 'next-game', 'Next game soon…'));
    } else if (S.hostId === S.me) {
      const row = el('div', 'choices');
      const again = el('button', 'btn btn-primary btn-lg', 'Play again');
      again.type = 'button';
      again.onclick = () => net.emit('start');
      const lobby = el('button', 'btn btn-lg', 'Back to lobby');
      lobby.type = 'button';
      lobby.onclick = () => net.emit('lobby');
      row.append(again, lobby);
      wrap.append(row);
    } else {
      wrap.append(el('p', 'ov-sub', 'Waiting for the host…'));
    }
    return wrap;
  }

  // ---------- Events ----------
  const BUBBLE_TINTS = ['#d9c6ff', '#ffe68a', '#c9b6ff', '#b4f0cf', '#ffc9a8', '#b2eef2', '#ffb3cc', '#c3cdff', '#e8f59a', '#ffd6a8'];
  const tintFor = {};
  function bubbleTint(pid) {
    if (!tintFor[pid]) {
      const used = Object.keys(tintFor).length;
      tintFor[pid] = BUBBLE_TINTS[used % BUBBLE_TINTS.length];
    }
    return tintFor[pid];
  }
  function miniAv(pid) {
    const p = playerById(pid) || { id: pid, name: '?' };
    return avEl(p, false, 'mini');
  }
  function sparks() {
    const sv = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    sv.setAttribute('viewBox', '0 0 30 30');
    sv.setAttribute('class', 'pill-sparks');
    sv.innerHTML = '<g stroke="#2ee59d" stroke-width="3.5" stroke-linecap="round"><path d="M6 6l6 7M16 3l1 8M3 16h8"/></g>';
    return sv;
  }
  net.on('chat', m => {
    const feed = $('#feed');
    let node;
    if (m.type === 'sys' && m.kind === 'close') {
      node = el('div', 'pillmsg close', '🔥 ' + m.text);
    } else if (m.type === 'sys') {
      node = el('div', 'sysline ' + (m.kind || 'info'), m.text);
    } else if (m.type === 'correct') {
      node = el('div', 'row win');
      const pill = el('div', 'pillmsg correct');
      pill.append(el('span', '', `${m.name} guessed it! ✓`));
      const avw = el('div', 'av-wrap');
      avw.append(sparks(), miniAv(m.pid));
      const right = sparks();
      right.classList.add('r');
      node.append(avw, pill, right);
      bubble(m.pid, 'Got it!', true);
      if (m.pid !== (S && S.me)) Sound.good();
    } else {
      node = el('div', 'row');
      const msg = el('div', 'msg' + (m.type === 'secret' ? ' secret' : ''));
      msg.style.setProperty('--tint', m.type === 'secret' ? '#e3d6ff' : bubbleTint(m.pid));
      msg.append(el('span', 'who', m.name + (S && m.pid === S.me ? ' (you)' : '')), el('span', 'txt', m.text));
      if (m.type === 'secret') msg.append(el('span', 'only', '🤫 only people who know the word'));
      node.append(miniAv(m.pid), msg);
      if (m.type === 'msg') bubble(m.pid, m.text, false);
    }
    const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
    feed.append(node);
    while (feed.children.length > 200) feed.firstChild.remove();
    if (atBottom) feed.scrollTop = feed.scrollHeight;
  });
  document.querySelectorAll('#reacts button').forEach(b => {
    b.onclick = () => { if (S) net.emit('chat', b.dataset.r); };
  });

  net.on('guessed', d => {
    toast(`Nailed it! +${d.points}`);
    Sound.win();
    confetti(50);
  });

  net.on('draw', d => {
    if (!S || !S.turn || d.turnId !== S.turn.id) return;
    strokes.push(...d.segs);
    d.segs.forEach(sg => drawSeg(sg, 1, offCtx));
    if (!iAmArtist() && S.phase === 'drawing' && !pixelMode()) d.segs.forEach(sg => drawSeg(sg, 1));
  });
  net.on('canvas', d => {
    if (!S || !S.turn || d.turnId !== S.turn.id) { pendingCanvas = d; return; }
    strokes = d.strokes.slice();
    myStrokes = [];
    resetOff();
    if (!isDrawer() && !pixelMode()) redrawAll();
  });
  net.on('clear', d => {
    if (S && S.turn && d.turnId !== S.turn.id) return;
    strokes = []; myStrokes = [];
    resetOff();
    if (!isDrawer()) paintWhite();
  });

  $('#guessForm').addEventListener('submit', e => {
    e.preventDefault();
    const v = $('#guessInput').value.trim();
    if (v) net.emit('chat', v);
    $('#guessInput').value = '';
  });

  // ---------- Drawing ----------
  function paintWhite(c) {
    c = c || ctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1;
    c.fillStyle = '#fffdf6';
    c.fillRect(0, 0, W, H);
  }
  function drawSeg(s, alpha, c) {
    c = c || ctx;
    c.globalAlpha = alpha;
    c.strokeStyle = PALETTE[s[4]];
    c.lineWidth = SIZES[s[5]];
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.beginPath();
    c.moveTo(s[0] * W, s[1] * H);
    c.lineTo(s[2] * W, s[3] * H);
    c.stroke();
    c.globalAlpha = 1;
  }
  function resetOff() {
    paintWhite(offCtx);
    strokes.forEach(sg => drawSeg(sg, 1, offCtx));
  }
  // Pixel Vision: guessers see a blocky copy that sharpens as time runs out.
  function renderPixelView() {
    const total = (S.turn && S.turn.duration) || 1;
    const progress = Math.min(1, Math.max(0, 1 - (endAt - Date.now()) / total));
    const block = Math.max(1, Math.round(40 * Math.pow(1 - progress, 1.4)));
    if (block <= 1) { ctx.drawImage(off, 0, 0); return; }
    tiny.width = Math.ceil(W / block);
    tiny.height = Math.ceil(H / block);
    tinyCtx.imageSmoothingEnabled = true;
    tinyCtx.drawImage(off, 0, 0, tiny.width, tiny.height);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(tiny, 0, 0, tiny.width, tiny.height, 0, 0, tiny.width * block, tiny.height * block);
    ctx.restore();
  }
  function spinAngle(now) { return ((now - turnStartPerf) / 1000) * (Math.PI * 2 / 22); }
  function redrawAll(count) {
    paintWhite();
    const n = count === undefined ? strokes.length : count;
    for (let i = 0; i < n; i++) drawSeg(strokes[i], 1);
  }

  // The artist's view is rebuilt every frame so the twists can work.
  function renderArtistView(now) {
    paintWhite();
    const mod = modId();
    const peeking = now < peekUntil;
    const all = () => strokes.forEach(sg => drawSeg(sg, 1));
    if (peeking) {
      all();
    } else if (mod === 'fade') {
      myStrokes.forEach(({ seg, t }) => {
        const age = now - t;
        if (age < FADE_MS) drawSeg(seg, 1 - age / FADE_MS);
      });
    } else if (mod === 'flip') {
      ctx.save(); ctx.translate(W, H); ctx.rotate(Math.PI); all(); ctx.restore();
    } else if (mod === 'spin') {
      ctx.save();
      ctx.translate(W / 2, H / 2); ctx.rotate(spinAngle(now)); ctx.translate(-W / 2, -H / 2);
      ctx.strokeStyle = 'rgba(21,19,28,.18)'; ctx.lineWidth = 4; ctx.setLineDash([14, 10]);
      ctx.strokeRect(6, 6, W - 12, H - 12); ctx.setLineDash([]);
      all();
      ctx.restore();
    } else if (mod !== 'blind' && mod !== 'peek') {
      all();
    }

    const label = text => {
      ctx.fillStyle = 'rgba(20,18,31,.18)';
      ctx.font = '800 34px "Gabarito Variable", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(text, W / 2, H / 2 + 12);
    };
    if (!peeking && (mod === 'blind' || mod === 'peek')) label('🙈  drawing blind');
    if (mod === 'onestroke' && strokeDone) label('✍️  pen lifted. You’re done!');

    if (mod === 'flashlight' && !peeking) {
      ctx.save();
      ctx.fillStyle = '#15131c';
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      if (cursor) ctx.arc(cursor.sx * W, cursor.sy * H, 70, 0, Math.PI * 2, true);
      ctx.fill('evenodd');
      ctx.restore();
    }
    if (mod === 'ink') {
      const w = 220, h = 18, x = W - w - 20, y = H - h - 20;
      ctx.fillStyle = '#fff'; ctx.strokeStyle = '#15131c'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.roundRect(x, y, w, h, 9); ctx.fill(); ctx.stroke();
      ctx.fillStyle = inkLeft > 0.25 ? '#3b5bff' : '#ff4f8b';
      if (inkLeft > 0.01) { ctx.beginPath(); ctx.roundRect(x + 3, y + 3, (w - 6) * inkLeft, h - 6, 6); ctx.fill(); }
      ctx.fillStyle = '#15131c'; ctx.font = '800 16px "Gabarito Variable", system-ui'; ctx.textAlign = 'right';
      ctx.fillText('🖋️ ink', x - 8, y + 15);
    }
    if (cursor) {
      const cx = mod === 'spin' ? cursor.sx : cursor.x, cy = mod === 'spin' ? cursor.sy : cursor.y;
      ctx.beginPath();
      ctx.arc(cx * W, cy * H, Math.max(SIZES[size] / 2, 6), 0, Math.PI * 2);
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = mod === 'flashlight' ? '#ffd23f' : (color === 1 ? '#9aa0a6' : PALETTE[color]);
      ctx.stroke();
    }
  }

  // Where the pen really lands on the paper, after the twist messes with it.
  function toPaper(p, now) {
    const mod = modId();
    let x = p.x, y = p.y;
    if (mod === 'mirror') x = 1 - x;
    if (mod === 'spin') {
      const a = -spinAngle(now);
      const dx = (x - 0.5) * W, dy = (y - 0.5) * H;
      x = 0.5 + (dx * Math.cos(a) - dy * Math.sin(a)) / W;
      y = 0.5 + (dx * Math.sin(a) + dy * Math.cos(a)) / H;
    }
    if (mod === 'shaky') {
      const t = now / 1000;
      x += Math.sin(t * 9.1) * 0.008 + Math.sin(t * 23.7) * 0.004 + (Math.random() - 0.5) * 0.006;
      y += Math.cos(t * 7.3) * 0.008 + Math.sin(t * 19.1) * 0.004 + (Math.random() - 0.5) * 0.006;
    }
    return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)), sx: p.x, sy: p.y };
  }

  function pos(e) {
    const r = canvas.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))
    };
  }
  function addSeg(a, b) {
    if (modId() === 'ink') {
      const len = Math.hypot((b.x - a.x) * W, (b.y - a.y) * H) + 2;
      if (inkLeft <= 0) {
        if (!warned.ink) { warned.ink = true; toast('Out of ink! 🖋️'); }
        return;
      }
      inkLeft = Math.max(0, inkLeft - len * (1 + size * 0.35) / INK_TOTAL);
    }
    const seg = [+a.x.toFixed(4), +a.y.toFixed(4), +b.x.toFixed(4), +b.y.toFixed(4), color, size];
    strokes.push(seg);
    myStrokes.push({ seg, t: performance.now() });
    pending.push(seg);
  }
  canvas.addEventListener('pointerdown', e => {
    if (!isDrawer()) return;
    e.preventDefault();
    if (modId() === 'onestroke' && strokeDone) {
      if (!warned.stroke) { warned.stroke = true; toast('One stroke only! ✍️'); }
      return;
    }
    canvas.setPointerCapture(e.pointerId);
    pointerDown = true;
    strokeHadInk = true;
    const now = performance.now();
    lastPt = toPaper(pos(e), now);
    cursor = lastPt;
    addSeg(lastPt, lastPt);
  });
  canvas.addEventListener('pointermove', e => {
    if (!isDrawer()) return;
    const p = toPaper(pos(e), performance.now());
    cursor = p;
    if (!pointerDown) return;
    const dx = p.x - lastPt.x, dy = p.y - lastPt.y;
    if (dx * dx + dy * dy < 0.000004) return;
    addSeg(lastPt, p);
    lastPt = p;
  });
  function penUp() {
    if (pointerDown && strokeHadInk && modId() === 'onestroke' && isDrawer()) strokeDone = true;
    pointerDown = false;
    strokeHadInk = false;
  }
  ['pointerup', 'pointercancel'].forEach(ev => canvas.addEventListener(ev, penUp));
  canvas.addEventListener('pointerleave', () => { penUp(); cursor = null; });
  setInterval(() => { if (pending.length && connected) net.emit('draw', pending.splice(0, 250)); }, 40);

  // Dock
  const pal = $('#palette');
  function paintBrush() {
    const dot = $('#brushDot');
    const d = Math.max(6, SIZES[size] * 1.1);
    dot.style.width = dot.style.height = d + 'px';
    dot.style.background = PALETTE[color];
    pal.querySelectorAll('.swatch').forEach(x => x.classList.toggle('on', +x.dataset.i === color));
    sz.querySelectorAll('.size').forEach((x, j) => x.classList.toggle('on', j === size));
  }
  PALETTE.forEach((c, i) => {
    const b = el('button', 'swatch' + (i === 1 ? ' eraser' : ''));
    b.type = 'button';
    b.dataset.i = i;
    b.style.background = c;
    b.title = i === 1 ? 'Eraser' : 'Colour';
    b.setAttribute('aria-label', i === 1 ? 'Eraser' : 'Colour ' + (i + 1));
    b.onclick = () => { color = i; paintBrush(); };
    pal.append(b);
  });
  const sz = $('#sizes');
  SIZES.forEach((s, i) => {
    const b = el('button', 'size');
    b.type = 'button';
    b.setAttribute('aria-label', 'Brush size ' + (i + 1));
    const dot = el('i');
    dot.style.width = dot.style.height = Math.max(4, s / 1.4) + 'px';
    b.append(dot);
    b.onclick = () => { size = i; paintBrush(); };
    sz.append(b);
  });
  paintBrush();
  $('#peekBtn').onclick = () => {
    if (!isDrawer() || peekUsed) return;
    peekUsed = true;
    peekUntil = performance.now() + PEEK_MS;
    $('#peekBtn').disabled = true;
  };
  // Clear needs a short hold so a blind artist can't wipe it by accident.
  (function () {
    const btn = $('#clearBtn');
    const bar = el('span', 'hold');
    btn.append(bar);
    let start = 0, raf = 0;
    const stop = () => { start = 0; cancelAnimationFrame(raf); bar.style.width = '0'; };
    const step = () => {
      const p = Math.min(1, (performance.now() - start) / CLEAR_HOLD_MS);
      bar.style.width = p * 100 + '%';
      if (p >= 1) {
        stop();
        if (!isDrawer()) return;
        strokes = []; myStrokes = []; pending = [];
        net.emit('clear');
        toast('Canvas cleared');
        return;
      }
      raf = requestAnimationFrame(step);
    };
    btn.addEventListener('pointerdown', () => { start = performance.now(); raf = requestAnimationFrame(step); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => btn.addEventListener(ev, stop));
  })();

  // ---------- Frame loop ----------
  const CIRC = 2 * Math.PI * 20;
  function frame(now) {
    if (S && S.phase === 'drawing' && isDrawer()) renderArtistView(now);
    else if (S && pixelMode()) renderPixelView();
    if (S && S.phase === 'reveal' && replayStart) {
      const p = Math.min(1, (now - replayStart) / REPLAY_MS);
      redrawAll(Math.floor(strokes.length * p));
      if (p >= 1) replayStart = 0;
    }
    // timer ring
    const ring = $('#ring');
    if (S && (['choosing', 'drawing', 'reveal'].includes(S.phase) || (S.public && S.phase === 'gameover' && S.deadlineIn > 0))) {
      const left = Math.max(0, endAt - Date.now());
      const secs = Math.ceil(left / 1000);
      $('#timerNum').textContent = secs;
      $('#ringFg').style.strokeDashoffset = String(CIRC * (1 - Math.min(1, left / phaseTotal)));
      const drawing = S.phase === 'drawing';
      ring.classList.toggle('low', drawing && secs <= 10);
      ring.classList.toggle('warn', drawing && secs > 10 && left / phaseTotal < 0.4);
      if (drawing && secs <= 5 && secs > 0 && secs !== lastTick) { lastTick = secs; Sound.tick(); }
    } else {
      $('#timerNum').textContent = '–';
      $('#ringFg').style.strokeDashoffset = String(CIRC);
      ring.classList.remove('low', 'warn');
    }
    if (S && S.public && (S.phase === 'lobby' || S.phase === 'gameover')) {
      const left = Math.ceil(Math.max(0, endAt - Date.now()) / 1000);
      if (S.phase === 'lobby' && S.deadlineIn > 0) $('#lobbyNote').textContent = left > 0 ? `Starting in ${left}…` : 'Here we go!';
      const ng = document.querySelector('.next-game');
      if (ng && S.phase === 'gameover') ng.textContent = left > 0 ? `Next game in ${left}…` : 'Starting…';
    }
    requestAnimationFrame(frame);
  }
  paintWhite();
  requestAnimationFrame(frame);

  document.addEventListener('keydown', e => {
    // Start typing anywhere to guess.
    if (!S || S.phase !== 'drawing' || iAmArtist()) return;
    if (document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) $('#guessInput').focus();
  });
})();
