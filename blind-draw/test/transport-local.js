/* Test build only: runs the real game engine inside the page, with bot players. */
/* global BlindDrawCore, BlindDrawWords */
(function () {
  'use strict';
  const core = new BlindDrawCore.GameServer({
    words: BlindDrawWords,
    // Public rooms in the test build fill up with bots, like a real public lobby.
    hooks: {
      publicRoomCreated(code) {
        setTimeout(() => spawnBot(code), 700);
        setTimeout(() => spawnBot(code), 2200);
        setTimeout(() => { if (Math.random() < 0.8) spawnBot(code); }, 6000);
      }
    },
    config: {
      allowBots: true,
      chooseTime: 10,
      revealTime: 7,
      graceMs: 8000,
      drawTimes: [20, 30, 45, 60, 80]
    }
  });

  let n = 0;
  const LATENCY = 20;
  const clone = d => (d === undefined ? undefined : JSON.parse(JSON.stringify(d)));

  function makeClient() {
    const id = 'c' + (++n);
    const handlers = {};
    core.connect(id, (ev, data) => {
      const copy = clone(data);
      setTimeout(() => (handlers[ev] || []).forEach(fn => fn(copy)), LATENCY);
    });
    return {
      id,
      on(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); },
      emit(ev, data) { const copy = clone(data); setTimeout(() => core.handle(id, ev, copy), LATENCY); },
      onStatus(fn) { setTimeout(() => fn(true), 0); },
      close() { core.disconnect(id); }
    };
  }

  // ---------- Bots ----------
  const NAMES = ['Mochi', 'Sir Squiggle', 'Noodle', 'Biscuit', 'Wobble', 'Turbo', 'Pickles', 'Captain Doodle', 'Peanut'];
  const REACTIONS = ['lmaooo', 'what was THAT 😭', '10/10 art', 'how', 'picasso fr', 'i was so close', 'not the ' + '🙈', 'bro drew a potato'];
  const WRONG = ['potato', 'blob', 'circle', 'a dog?', 'house', 'snake', 'cloud', 'banana', 'hat', 'fish', 'ghost', 'tree'];
  let botCount = 0;

  function spawnBot(code) {
    const t = makeClient();
    const name = NAMES[botCount++ % NAMES.length];
    const bot = { t, me: null, timers: [], handledTurn: 0, handledPhase: '' };
    const later = (ms, fn) => bot.timers.push(setTimeout(fn, ms));
    const reset = () => { bot.timers.forEach(clearTimeout); bot.timers = []; };

    t.on('joined', d => { bot.me = d.pid; });
    t.on('state', s => {
      const key = (s.turn ? s.turn.id : 0) + ':' + s.phase;
      if (key === bot.handledPhase) return;
      bot.handledPhase = key;
      reset();
      if (!s.turn) return;
      const isArtist = s.turn.drawerId === s.me;
      if (s.phase === 'choosing' && isArtist) {
        later(1200 + Math.random() * 1800, () => t.emit('choose', Math.floor(Math.random() * 3)));
      } else if (s.phase === 'drawing' && isArtist) {
        drawScribble(bot, later, s.turn.duration);
      } else if (s.phase === 'drawing') {
        planGuesses(bot, later, s);
      } else if (s.phase === 'reveal' && Math.random() < 0.45) {
        later(800 + Math.random() * 2500, () => t.emit('chat', REACTIONS[Math.floor(Math.random() * REACTIONS.length)]));
      }
    });
    t.emit('join', {
      name, code, bot: true, token: 'bot-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2),
      avatar: window.BD_makeDoodle ? window.BD_makeDoodle() : { bg: Math.floor(Math.random() * 12) }
    });
  }

  function planGuesses(bot, later, s) {
    const room = core.rooms.get(s.code);
    const word = room && room.turn && room.turn.word;
    if (!word) return;
    const total = s.deadlineIn;
    const wrongCount = 1 + Math.floor(Math.random() * 3);
    for (let i = 0; i < wrongCount; i++) {
      later(total * (0.12 + Math.random() * 0.5), () => bot.t.emit('chat', WRONG[Math.floor(Math.random() * WRONG.length)]));
    }
    if (Math.random() < 0.75) {
      later(total * (0.3 + Math.random() * 0.55), () => bot.t.emit('chat', word));
    }
  }

  // Bots draw like someone wearing a blindfold: wobbly shapes that drift apart.
  function drawScribble(bot, later, duration) {
    const paths = [];
    const shapes = 3 + Math.floor(Math.random() * 3);
    let cx = 0.5, cy = 0.5;
    for (let k = 0; k < shapes; k++) {
      cx = Math.min(0.85, Math.max(0.15, cx + (Math.random() - 0.5) * 0.35));
      cy = Math.min(0.85, Math.max(0.15, cy + (Math.random() - 0.5) * 0.35));
      const kind = Math.floor(Math.random() * 3);
      const pts = [];
      const r = 0.06 + Math.random() * 0.14;
      if (kind === 0) {
        for (let a = 0; a <= Math.PI * 2.1; a += 0.25) pts.push([cx + Math.cos(a) * r * (1 + Math.random() * 0.15), cy + Math.sin(a) * r * 1.3]);
      } else if (kind === 1) {
        let x = cx - r, y = cy;
        for (let i = 0; i < 10; i++) { x += r / 5; y = cy + (i % 2 ? r : -r) * 0.6 + (Math.random() - 0.5) * 0.03; pts.push([x, y]); }
      } else {
        for (let a = 0; a < 14; a += 0.4) pts.push([cx + Math.cos(a) * a * r / 14, cy + Math.sin(a) * a * r / 14]);
      }
      paths.push({ pts: pts.map(([x, y]) => [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))]), c: [0, 0, 3, 8, 6, 9][Math.floor(Math.random() * 6)], z: 1 + Math.floor(Math.random() * 2) });
    }
    const budget = duration * 0.6;
    const step = budget / paths.reduce((a, p) => a + p.pts.length, 0);
    let at = 600;
    paths.forEach(p => {
      for (let i = 1; i < p.pts.length; i++) {
        const a = p.pts[i - 1], b = p.pts[i];
        later(at, () => bot.t.emit('draw', [[+a[0].toFixed(4), +a[1].toFixed(4), +b[0].toFixed(4), +b[1].toFixed(4), p.c, p.z]]));
        at += step;
      }
      at += 400;
    });
  }

  window.BD_createTransport = makeClient;
  window.BD_TEST = { core, addBot: spawnBot };

  // Test badge
  window.addEventListener('DOMContentLoaded', () => {
    const f = document.createElement('div');
    f.className = 'test-flag';
    f.textContent = 'TEST MODE · bots';
    document.body.append(f);
  });
})();
