/*
 * Blind Draw game engine.
 * Runs on the Node server AND in the browser test build, so both use identical rules.
 * Transport-agnostic: connect(clientId, send), handle(clientId, event, data), disconnect(clientId).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BlindDrawCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Twists: one is rolled each turn (or the host picks one). Effects run in the browser.
  const MODIFIERS = [
    { id: 'blind', name: 'Total Blind', icon: '🙈', desc: "The artist can't see a single line.", blind: true },
    { id: 'fade', name: 'Fading Ink', icon: '👻', desc: 'Lines vanish a second after they are drawn.' },
    { id: 'peek', name: 'One Peek', icon: '👀', desc: 'Blind, but with one 1-second peek.', blind: true },
    { id: 'flip', name: 'Inverted', icon: '🙃', desc: 'The artist sees the drawing upside down. Everyone else sees it the right way up.' },
    { id: 'mirror', name: 'Mirror Hands', icon: '🪞', desc: 'Left is right and right is left. The pen goes the opposite way.' },
    { id: 'spin', name: 'Spinning Paper', icon: '🌀', desc: 'The paper slowly spins under the artist’s pen.' },
    { id: 'shaky', name: 'Shaky Hands', icon: '〰️', desc: 'Every line comes out wobbly. Too much coffee.' },
    { id: 'flashlight', name: 'Flashlight', icon: '🔦', desc: 'The artist only sees a small circle around the pen.' },
    { id: 'onestroke', name: 'One Stroke', icon: '✍️', desc: 'Lift the pen once and you’re done. One line only.' },
    { id: 'ink', name: 'Limited Ink', icon: '🖋️', desc: 'The pen has a small ink tank. Every line counts.' },
    { id: 'pixel', name: 'Pixel Vision', icon: '👾', desc: 'Guessers see the drawing as chunky pixels that sharpen over time.' }
  ];
  // Word difficulty: harder words multiply everyone's points for that turn.
  const TIERS = {
    easy: { id: 'easy', label: 'Easy', mult: 1 },
    medium: { id: 'medium', label: 'Medium', mult: 1.5 },
    hard: { id: 'hard', label: 'Hard', mult: 2 }
  };
  const PALETTE_SIZE = 12;
  const SIZE_COUNT = 4;

  const DEFAULT_CONFIG = {
    chooseTime: 12,          // s
    revealTime: 8,           // s
    maxPlayers: 10,
    graceMs: 30000,          // how long a disconnected player keeps their seat
    restoreGraceMs: 90000,   // seat hold after a server restart
    maxSegments: 30000,
    maxRounds: 6,
    drawTimes: [45, 60, 80, 100, 120],
    allowBots: false         // test build only
  };

  // ---------- helpers ----------
  function rid(n) {
    const c = 'abcdefghijkmnpqrstuvwxyz23456789';
    let s = '';
    for (let i = 0; i < n; i++) s += c[Math.floor(Math.random() * c.length)];
    return s;
  }
  function clampInt(v, min, max, def) {
    v = parseInt(v, 10);
    return Number.isInteger(v) && v >= min && v <= max ? v : def;
  }
  function cleanName(raw) {
    const n = String(raw || '').replace(/[\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16);
    return n || 'Player';
  }
  // Profile pictures are small drawings the player makes: a PNG/WebP data URL plus a sticker colour.
  const AVATAR_MAX = 64000;
  const AVATAR_RE = /^data:image\/(png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
  function cleanAvatar(a) {
    a = a && typeof a === 'object' ? a : {};
    const img = typeof a.img === 'string' && a.img.length <= AVATAR_MAX && AVATAR_RE.test(a.img) ? a.img : null;
    return { bg: clampInt(a.bg, 0, 11, 0), img };
  }
  function normalize(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  }
  function lev(a, b) {
    if (Math.abs(a.length - b.length) > 1) return 2;
    const dp = [];
    for (let i = 0; i <= a.length; i++) dp.push([i]);
    for (let j = 1; j <= b.length; j++) dp[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
    }
    return dp[a.length][b.length];
  }
  function mask(word, revealed) {
    return [...word].map((ch, i) => (/[a-z0-9]/i.test(ch) ? (revealed.includes(i) ? ch : '_') : ch)).join('');
  }
  function validSegs(segs) {
    if (!Array.isArray(segs) || segs.length === 0 || segs.length > 300) return null;
    const out = [];
    for (const s of segs) {
      if (!Array.isArray(s) || s.length !== 6) return null;
      const [x0, y0, x1, y1, c, z] = s;
      for (const v of [x0, y0, x1, y1]) {
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) return null;
      }
      if (!Number.isInteger(c) || c < 0 || c >= PALETTE_SIZE) return null;
      if (!Number.isInteger(z) || z < 0 || z >= SIZE_COUNT) return null;
      out.push([+x0.toFixed(4), +y0.toFixed(4), +x1.toFixed(4), +y1.toFixed(4), c, z]);
    }
    return out;
  }

  const IN_TURN = ['choosing', 'drawing', 'reveal'];
  const PUBLIC_START_MS = 10000;   // countdown before a public game starts
  const PUBLIC_RESTART_MS = 15000; // pause on the scoreboard before the next public game

  class GameServer {
    constructor(opts) {
      opts = opts || {};
      this.words = opts.words || ['apple', 'house', 'cat'];
      this.cfg = Object.assign({}, DEFAULT_CONFIG, opts.config || {});
      this.now = opts.now || (() => Date.now());
      this.log = opts.log || ((...a) => console.error(...a));
      this.rooms = new Map();
      this.clients = new Map();
      this.hooks = opts.hooks || {};
      this.dirty = false;
    }

    // ---------- transport hooks ----------
    connect(cid, send) {
      this.clients.set(cid, { send, code: null, pid: null, lastChat: 0, drawWindow: 0, drawCount: 0 });
    }

    handle(cid, ev, data) {
      const c = this.clients.get(cid);
      if (!c || typeof ev !== 'string' || !/^[a-z]+$/.test(ev)) return;
      const fn = this['on_' + ev];
      if (typeof fn !== 'function') return;
      try { fn.call(this, c, cid, data); } catch (err) { this.log('handle error', ev, err); }
    }

    disconnect(cid) {
      const c = this.clients.get(cid);
      this.clients.delete(cid);
      if (!c || !c.code) return;
      const room = this.rooms.get(c.code);
      if (!room) return;
      const p = room.players.get(c.pid);
      if (!p || p.clientId !== cid) return;
      p.clientId = null;
      p.connected = false;
      this.holdSeat(room, p, this.cfg.graceMs);
      this.sys(room, `${p.name} lost connection…`, 'warn');
      this.checkAllGuessed(room);
      this.updateAutoStart(room);
      this.pushState(room);
    }

    // ---------- sending ----------
    sendTo(room, pid, ev, data) {
      const p = room.players.get(pid);
      if (!p || !p.clientId) return;
      const c = this.clients.get(p.clientId);
      if (c) c.send(ev, data);
    }
    toRoom(room, ev, data, exceptPid) {
      room.players.forEach(p => { if (p.id !== exceptPid) this.sendTo(room, p.id, ev, data); });
    }
    sys(room, text, kind) {
      this.toRoom(room, 'chat', { type: 'sys', kind: kind || 'info', text });
    }
    pushState(room) {
      this.dirty = true;
      room.players.forEach(p => { if (p.clientId) this.sendTo(room, p.id, 'state', this.viewFor(room, p)); });
    }

    viewFor(room, p) {
      const now = this.now();
      const t = room.turn;
      const inTurn = !!t && IN_TURN.includes(room.phase);
      let turn = null;
      if (inTurn) {
        const isDrawer = t.drawerId === p.id;
        const showWord = room.phase === 'reveal' || (isDrawer && room.phase === 'drawing') || p.guessed;
        turn = {
          id: t.id,
          drawerId: t.drawerId,
          modifier: t.modifier,
          choices: isDrawer && room.phase === 'choosing' ? t.choices.map(c => (typeof c === 'string' ? { word: c, tier: 'medium', mult: 1.5 } : Object.assign({}, c, { mult: (TIERS[c.tier] || TIERS.medium).mult }))) : null,
          tier: t.tier ? TIERS[t.tier] : null,
          word: showWord ? t.word : null,
          hint: t.word && room.phase === 'drawing' ? mask(t.word, t.revealed) : null,
          duration: room.phase === 'drawing' ? t.duration : null,
          gains: room.phase === 'reveal' ? t.gains : null,
          reason: room.phase === 'reveal' ? t.reason : null
        };
      }
      const players = [...room.players.values()].map(x => ({
        id: x.id, name: x.name, avRev: x.avRev || 1, score: x.score,
        guessed: x.guessed, connected: x.connected, bot: !!x.bot
      }));
      return {
        code: room.code,
        me: p.id,
        hostId: room.hostId,
        phase: room.phase,
        round: room.round,
        rounds: room.settings.rounds,
        settings: room.settings,
        options: { drawTimes: this.cfg.drawTimes, maxRounds: this.cfg.maxRounds, modifiers: MODIFIERS },
        deadlineIn: (inTurn || (room.public && room.deadline)) ? Math.max(0, room.deadline - now) : 0,
        public: !!room.public,
        players,
        turn,
        ranking: room.phase === 'gameover' ? [...players].sort((a, b) => b.score - a.score) : null,
        test: !!this.cfg.allowBots
      };
    }

    // ---------- rooms & seats ----------
    createRoom(isPublic) {
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
      let code;
      do {
        code = '';
        for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
      } while (this.rooms.has(code));
      const room = {
        code, hostId: null, players: new Map(), phase: 'lobby',
        public: !!isPublic,
        settings: { rounds: 3, drawTime: 80, modifier: 'random' },
        round: 0, queue: [], turn: null, turnCounter: 0, deadline: 0, hintTimes: [],
        createdAt: this.now(), _timer: null
      };
      this.rooms.set(code, room);
      if (isPublic && this.hooks.publicRoomCreated) {
        try { this.hooks.publicRoomCreated(code); } catch (err) { this.log(err); }
      }
      return room;
    }

    holdSeat(room, p, ms) {
      clearTimeout(p._leave);
      p._leave = setTimeout(() => {
        try { if (!p.connected) this.removePlayer(room, p.id); } catch (err) { this.log(err); }
      }, ms);
    }

    attach(room, p, cid, c, isNew) {
      // Same browser in a second tab: the new tab takes the seat, the old one is told why.
      if (p.clientId && p.clientId !== cid) {
        const old = this.clients.get(p.clientId);
        if (old) {
          old.send('kicked', { message: 'This game is open in another tab.' });
          old.code = null;
          old.pid = null;
        }
      }
      clearTimeout(p._leave);
      p._leave = null;
      const wasAway = !p.connected;
      p.clientId = cid;
      p.connected = true;
      c.code = room.code;
      c.pid = p.id;
      c.send('joined', { code: room.code, pid: p.id, token: p.token });
      const all = {};
      room.players.forEach(x => { all[x.id] = x.avatar; });
      c.send('avatars', all);
      if (isNew) this.toRoom(room, 'avatars', { [p.id]: p.avatar }, p.id);
      if (isNew) this.sys(room, `${p.name} joined.`, 'info');
      else if (wasAway) this.sys(room, `${p.name} is back.`, 'good');
      if (room.turn && (room.phase === 'drawing' || room.phase === 'reveal')) {
        c.send('canvas', { turnId: room.turn.id, strokes: room.turn.strokes });
      }
      this.pushState(room);
    }

    removePlayer(room, pid) {
      const p = room.players.get(pid);
      if (!p) return;
      clearTimeout(p._leave);
      if (p.clientId) {
        const c = this.clients.get(p.clientId);
        if (c) { c.code = null; c.pid = null; }
      }
      room.players.delete(pid);
      room.queue = room.queue.filter(id => id !== pid);
      if (![...room.players.values()].some(x => !x.bot)) {
        // Nobody human left: close the room.
        clearTimeout(room._timer);
        room.players.forEach(x => clearTimeout(x._leave));
        this.rooms.delete(room.code);
        this.dirty = true;
        return;
      }
      this.sys(room, `${p.name} left.`, 'warn');
      if (room.hostId === pid) {
        const next = [...room.players.values()].find(x => !x.bot && x.connected) ||
          [...room.players.values()].find(x => !x.bot);
        room.hostId = next.id;
        this.sys(room, `${next.name} is now the host.`, 'info');
      }
      if (IN_TURN.includes(room.phase) && this.activeCount(room) < 2) {
        this.backToLobby(room, 'Not enough players left. Back to the lobby.');
        return;
      }
      if ((room.phase === 'choosing' || room.phase === 'drawing') && room.turn && room.turn.drawerId === pid) {
        this.endTurn(room, 'drawerLeft');
        return;
      }
      this.checkAllGuessed(room);
      this.updateAutoStart(room);
      this.pushState(room);
    }

    activeCount(room) {
      return [...room.players.values()].filter(p => p.connected).length;
    }

    // ---------- timing ----------
    schedule(room) {
      clearTimeout(room._timer);
      const waiting = room.public && room.deadline && (room.phase === 'lobby' || room.phase === 'gameover');
      if (!IN_TURN.includes(room.phase) && !waiting) return;
      const now = this.now();
      let next = room.deadline;
      if (room.phase === 'drawing' && room.hintTimes.length && room.hintTimes[0] < next) next = room.hintTimes[0];
      room._timer = setTimeout(() => {
        try { this.tick(room); } catch (err) { this.log('tick error', err); }
      }, Math.max(0, next - now) + 5);
    }

    tick(room) {
      if (this.rooms.get(room.code) !== room) return;
      const now = this.now();
      if (room.phase === 'drawing') {
        let changed = false;
        while (room.hintTimes.length && room.hintTimes[0] <= now) {
          room.hintTimes.shift();
          if (this.revealHint(room)) changed = true;
        }
        if (changed) this.pushState(room);
      }
      if (now >= room.deadline) {
        if (room.phase === 'choosing') this.chooseWord(room, Math.floor(Math.random() * room.turn.choices.length));
        else if (room.phase === 'drawing') this.endTurn(room, 'time');
        else if (room.phase === 'reveal') this.nextTurn(room);
        else if (room.phase === 'lobby' || room.phase === 'gameover') {
          room.deadline = 0;
          if (this.activeCount(room) >= 2) this.startGame(room);
          else this.backToLobby(room);
        }
        return;
      }
      this.schedule(room);
    }

    // Public rooms run themselves: start when 2+ players are waiting.
    updateAutoStart(room) {
      if (!room.public || room.phase !== 'lobby') return;
      const enough = this.activeCount(room) >= 2;
      if (enough && !room.deadline) {
        room.deadline = this.now() + PUBLIC_START_MS;
        this.schedule(room);
      } else if (!enough && room.deadline) {
        room.deadline = 0;
        clearTimeout(room._timer);
      }
    }

    // ---------- game flow ----------
    // One word from each difficulty (or three plain words if given a flat list).
    pickWords() {
      const W = this.words;
      const pick = list => list[Math.floor(Math.random() * list.length)];
      if (Array.isArray(W)) {
        const set = new Set();
        while (set.size < Math.min(3, W.length)) set.add(pick(W));
        return [...set].map(word => ({ word, tier: 'medium' }));
      }
      return ['easy', 'medium', 'hard'].filter(t => W[t] && W[t].length).map(t => ({ word: pick(W[t]), tier: t }));
    }

    pickModifier(room) {
      const forced = MODIFIERS.find(m => m.id === room.settings.modifier);
      return forced || MODIFIERS[Math.floor(Math.random() * MODIFIERS.length)];
    }

    startGame(room) {
      room.players.forEach(p => { p.score = 0; p.guessed = false; });
      room.round = 1;
      room.queue = [...room.players.keys()];
      this.sys(room, 'Game on! Every turn gets a twist.', 'good');
      this.nextTurn(room);
    }

    nextTurn(room) {
      clearTimeout(room._timer);
      if (this.activeCount(room) < 2) return this.backToLobby(room, 'Not enough players. Back to the lobby.');
      let drawerId = null;
      for (let guard = 0; guard < 3 && !drawerId; guard++) {
        room.queue = room.queue.filter(id => room.players.has(id));
        while (room.queue.length && !room.players.get(room.queue[0]).connected) room.queue.shift();
        if (room.queue.length) {
          drawerId = room.queue.shift();
        } else {
          room.round++;
          if (room.round > room.settings.rounds) return this.endGame(room);
          room.queue = [...room.players.keys()];
        }
      }
      if (!drawerId) return this.backToLobby(room, 'Something went wrong picking the next artist.');

      room.players.forEach(p => { p.guessed = false; });
      room.turn = {
        id: ++room.turnCounter,
        drawerId,
        choices: this.pickWords(),
        tier: null,
        word: null,
        modifier: this.pickModifier(room),
        revealed: [],
        gains: {},
        strokes: [],
        reason: null,
        startedAt: 0,
        duration: 0
      };
      room.phase = 'choosing';
      room.hintTimes = [];
      room.deadline = this.now() + this.cfg.chooseTime * 1000;
      this.toRoom(room, 'clear', { turnId: room.turn.id });
      this.pushState(room);
      this.schedule(room);
    }

    chooseWord(room, idx) {
      if (room.phase !== 'choosing') return;
      const t = room.turn;
      const choice = t.choices[idx] || t.choices[0];
      t.word = typeof choice === 'string' ? choice : choice.word;
      t.tier = TIERS[choice.tier] ? choice.tier : 'medium';
      t.duration = room.settings.drawTime * 1000;
      t.startedAt = this.now();
      room.phase = 'drawing';
      room.deadline = t.startedAt + t.duration;
      const letters = [...t.word].filter(ch => /[a-z0-9]/i.test(ch)).length;
      const hints = letters >= 7 ? 3 : letters >= 4 ? 2 : 1;
      room.hintTimes = [];
      for (let h = 1; h <= hints; h++) room.hintTimes.push(t.startedAt + t.duration * (0.35 + 0.5 * (h / (hints + 1))));
      this.pushState(room);
      this.schedule(room);
    }

    revealHint(room) {
      const t = room.turn;
      const hidden = [...t.word].map((ch, i) => (/[a-z0-9]/i.test(ch) && !t.revealed.includes(i) ? i : -1)).filter(i => i >= 0);
      if (hidden.length <= 1) return false; // never give away the whole word
      t.revealed.push(hidden[Math.floor(Math.random() * hidden.length)]);
      return true;
    }

    endTurn(room, reason) {
      if (room.phase !== 'choosing' && room.phase !== 'drawing') return;
      room.turn.reason = reason;
      room.phase = 'reveal';
      room.hintTimes = [];
      room.deadline = this.now() + this.cfg.revealTime * 1000;
      this.pushState(room);
      this.schedule(room);
    }

    endGame(room) {
      clearTimeout(room._timer);
      room.phase = 'gameover';
      room.turn = null;
      room.deadline = room.public ? this.now() + PUBLIC_RESTART_MS : 0;
      this.pushState(room);
      this.schedule(room);
    }

    backToLobby(room, message) {
      clearTimeout(room._timer);
      room.phase = 'lobby';
      room.turn = null;
      room.round = 0;
      room.queue = [];
      room.deadline = 0;
      room.players.forEach(p => { p.guessed = false; });
      if (message) this.sys(room, message, 'warn');
      this.updateAutoStart(room);
      this.pushState(room);
    }

    checkAllGuessed(room) {
      if (room.phase !== 'drawing') return;
      const guessers = [...room.players.values()].filter(p => p.id !== room.turn.drawerId && p.connected);
      if (guessers.length > 0 && guessers.every(p => p.guessed)) this.endTurn(room, 'allGuessed');
    }

    // ---------- client events ----------
    on_join(c, cid, d) {
      if (c.code) return;
      d = d || {};
      const name = cleanName(d.name);
      const avatar = cleanAvatar(d.avatar);
      const token = String(d.token || '').slice(0, 64);
      const code = String(d.code || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
      let room;
      if (code) {
        room = this.rooms.get(code);
        if (!room) return c.send('joinError', { message: "That room doesn't exist anymore." });
        const existing = token && [...room.players.values()].find(p => p.token === token);
        if (existing) return this.attach(room, existing, cid, c, false);
        if (room.players.size >= this.cfg.maxPlayers) return c.send('joinError', { message: 'That room is full.' });
      } else if (d.public) {
        const existing = token && [...this.rooms.values()].find(r => r.public && [...r.players.values()].some(p => p.token === token));
        if (existing) {
          const me = [...existing.players.values()].find(p => p.token === token);
          return this.attach(existing, me, cid, c, false);
        }
        room = this.findPublicRoom() || this.createRoom(true);
      } else {
        room = this.createRoom(false);
      }
      const p = {
        id: rid(10), token: token.length >= 16 ? token : rid(24), name, avatar,
        score: 0, guessed: false, connected: true, clientId: null, avRev: 1,
        bot: !!d.bot && this.cfg.allowBots, _leave: null
      };
      room.players.set(p.id, p);
      if (!room.hostId || !room.players.has(room.hostId)) room.hostId = p.id;
      if (IN_TURN.includes(room.phase)) room.queue.push(p.id); // late joiners still get a turn this round
      this.attach(room, p, cid, c, true);
      if (room.public && room.phase === 'lobby') {
        this.updateAutoStart(room);
        this.pushState(room);
      }
    }

    // Best public room to drop a new player into: most people waiting, then games in progress.
    findPublicRoom() {
      const order = { lobby: 0, choosing: 1, drawing: 1, reveal: 1, gameover: 2 };
      const open = [...this.rooms.values()].filter(r => r.public && r.players.size < this.cfg.maxPlayers && this.activeCount(r) > 0);
      open.sort((a, b) => (order[a.phase] - order[b.phase]) || (this.activeCount(b) - this.activeCount(a)));
      return open[0] || null;
    }

    me(c) {
      const room = c.code && this.rooms.get(c.code);
      const p = room && room.players.get(c.pid);
      return p ? { room, p } : null;
    }

    on_avatar(c, cid, a) {
      const m = this.me(c);
      if (!m) return;
      const now = this.now();
      if (now - (c.lastAvatar || 0) < 400) return;
      c.lastAvatar = now;
      m.p.avatar = cleanAvatar(a);
      m.p.avRev = (m.p.avRev || 1) + 1;
      this.toRoom(m.room, 'avatars', { [m.p.id]: m.p.avatar });
      this.pushState(m.room);
    }

    on_leave(c) {
      const m = this.me(c);
      if (m) this.removePlayer(m.room, m.p.id);
    }

    on_settings(c, cid, s) {
      const m = this.me(c);
      if (!m || m.room.public || m.room.hostId !== m.p.id || m.room.phase !== 'lobby') return;
      s = s || {};
      const st = m.room.settings;
      if (s.rounds !== undefined) st.rounds = clampInt(s.rounds, 1, this.cfg.maxRounds, st.rounds);
      if (s.drawTime !== undefined) {
        const dt = parseInt(s.drawTime, 10);
        if (this.cfg.drawTimes.includes(dt)) st.drawTime = dt;
      }
      if (s.modifier !== undefined && (s.modifier === 'random' || MODIFIERS.some(x => x.id === s.modifier))) {
        st.modifier = s.modifier;
      }
      this.pushState(m.room);
    }

    on_start(c) {
      const m = this.me(c);
      if (!m || m.room.public || m.room.hostId !== m.p.id) return;
      if (m.room.phase !== 'lobby' && m.room.phase !== 'gameover') return;
      if (this.activeCount(m.room) < 2) {
        return c.send('chat', { type: 'sys', kind: 'warn', text: 'You need at least 2 players to start.' });
      }
      this.startGame(m.room);
    }

    on_lobby(c) {
      const m = this.me(c);
      if (!m || m.room.public || m.room.hostId !== m.p.id || m.room.phase !== 'gameover') return;
      this.backToLobby(m.room);
    }

    on_choose(c, cid, idx) {
      const m = this.me(c);
      if (!m || !m.room.turn || m.room.turn.drawerId !== m.p.id) return;
      this.chooseWord(m.room, Number.isInteger(idx) ? idx : 0);
    }

    on_draw(c, cid, segs) {
      const m = this.me(c);
      if (!m) return;
      const room = m.room;
      if (room.phase !== 'drawing' || room.turn.drawerId !== m.p.id) return;
      // Soft flood limit: ~60 batches per second.
      const now = this.now();
      if (now - c.drawWindow > 1000) { c.drawWindow = now; c.drawCount = 0; }
      if (++c.drawCount > 60) return;
      if (room.turn.strokes.length >= this.cfg.maxSegments) return;
      const clean = validSegs(segs);
      if (!clean) return;
      room.turn.strokes.push(...clean);
      this.dirty = true;
      this.toRoom(room, 'draw', { turnId: room.turn.id, segs: clean }, m.p.id);
    }

    on_clear(c) {
      const m = this.me(c);
      if (!m || m.room.phase !== 'drawing' || m.room.turn.drawerId !== m.p.id) return;
      m.room.turn.strokes = [];
      this.dirty = true;
      this.toRoom(m.room, 'clear', { turnId: m.room.turn.id }, m.p.id);
    }

    on_chat(c, cid, text) {
      const m = this.me(c);
      if (!m) return;
      const msg = String(text || '').replace(/[\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100);
      if (!msg) return;
      const now = this.now();
      if (now - c.lastChat < 150) return;
      c.lastChat = now;
      const { room, p } = m;

      if (room.phase === 'drawing') {
        const t = room.turn;
        const isDrawer = t.drawerId === p.id;
        const g = normalize(msg);
        const w = normalize(t.word);

        if (isDrawer && g.includes(w)) {
          return c.send('chat', { type: 'sys', kind: 'warn', text: 'Nice try. No typing the word!' });
        }
        if (!isDrawer && !p.guessed) {
          if (g === w) {
            const remaining = Math.max(0, room.deadline - now) / t.duration;
            const mult = (TIERS[t.tier] || TIERS.medium).mult;
            const pts = Math.round((50 + 250 * remaining) * mult);
            p.score += pts;
            p.guessed = true;
            t.gains[p.id] = (t.gains[p.id] || 0) + pts;
            const drawer = room.players.get(t.drawerId);
            if (drawer) {
              const bonus = Math.round(40 * mult);
              drawer.score += bonus;
              t.gains[drawer.id] = (t.gains[drawer.id] || 0) + bonus;
            }
            this.sendTo(room, p.id, 'guessed', { points: pts });
            this.toRoom(room, 'chat', { type: 'correct', pid: p.id, name: p.name });
            this.pushState(room);
            this.checkAllGuessed(room);
            return;
          }
          if (w.length > 3 && lev(g, w) === 1) {
            return c.send('chat', { type: 'sys', kind: 'close', text: `“${msg}” is SO close!` });
          }
        }
        if (isDrawer || p.guessed) {
          // Private channel so people who know the word can't leak it.
          room.players.forEach(x => {
            if (x.id === t.drawerId || x.guessed) this.sendTo(room, x.id, 'chat', { type: 'secret', pid: p.id, name: p.name, text: msg });
          });
          return;
        }
      }
      this.toRoom(room, 'chat', { type: 'msg', pid: p.id, name: p.name, text: msg });
    }

    // ---------- persistence (server restarts) ----------
    serialize() {
      const now = this.now();
      const rooms = [];
      this.rooms.forEach(room => {
        const players = [...room.players.values()].filter(p => !p.bot).map(p => ({
          id: p.id, token: p.token, name: p.name, avatar: p.avatar, score: p.score, guessed: p.guessed
        }));
        if (!players.length) return;
        rooms.push({
          code: room.code, public: !!room.public, hostId: room.hostId, phase: room.phase, settings: room.settings,
          round: room.round, queue: room.queue, turn: room.turn, turnCounter: room.turnCounter,
          deadlineIn: room.deadline - now, hintIn: room.hintTimes.map(t => t - now),
          createdAt: room.createdAt, players
        });
      });
      return { version: 1, savedAt: now, rooms };
    }

    restore(snap) {
      if (!snap || snap.version !== 1 || !Array.isArray(snap.rooms)) return 0;
      const now = this.now();
      let count = 0;
      for (const r of snap.rooms) {
        if (!r || !r.code || this.rooms.has(r.code) || !Array.isArray(r.players)) continue;
        const room = {
          code: r.code, public: !!r.public, hostId: r.hostId, players: new Map(), phase: r.phase, settings: r.settings,
          round: r.round, queue: r.queue || [], turn: r.turn, turnCounter: r.turnCounter || 0,
          // +8s so players have time to reconnect before the clock moves on.
          deadline: now + Math.max(2000, r.deadlineIn || 0) + 8000,
          hintTimes: (r.hintIn || []).map(t => now + Math.max(1000, t) + 8000),
          createdAt: r.createdAt, _timer: null
        };
        r.players.forEach(p => room.players.set(p.id, Object.assign({}, p, {
          connected: false, clientId: null, bot: false, _leave: null
        })));
        if (!room.players.has(room.hostId)) room.hostId = room.players.keys().next().value;
        this.rooms.set(room.code, room);
        room.players.forEach(p => this.holdSeat(room, p, this.cfg.restoreGraceMs));
        this.schedule(room);
        count++;
      }
      return count;
    }
  }

  return { GameServer, MODIFIERS, TIERS, PALETTE_SIZE, SIZE_COUNT };
});
