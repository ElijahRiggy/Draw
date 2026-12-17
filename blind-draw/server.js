'use strict';
const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');
const { GameServer } = require('./shared/core');
const WORDS = require('./shared/words');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SNAPSHOT = path.join(DATA_DIR, 'rooms.json');
const SNAPSHOT_MAX_AGE = 10 * 60 * 1000; // ignore snapshots older than 10 minutes

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 160 * 1024,
  pingInterval: 10000,
  pingTimeout: 8000
});

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/health', (_req, res) => res.send('ok'));

const game = new GameServer({ words: WORDS });

// ---------- Survive restarts: restore rooms from the last snapshot ----------
try {
  if (fs.existsSync(SNAPSHOT)) {
    const snap = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
    if (Date.now() - snap.savedAt < SNAPSHOT_MAX_AGE) {
      const n = game.restore(snap);
      console.log(`Restored ${n} room(s) from snapshot.`);
    }
  }
} catch (err) {
  console.error('Could not restore snapshot:', err.message);
}

function saveSnapshot(force) {
  if (!force && !game.dirty) return;
  game.dirty = false;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = SNAPSHOT + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(game.serialize()));
  fs.renameSync(tmp, SNAPSHOT);
}
setInterval(() => {
  try { saveSnapshot(false); } catch (err) { console.error('snapshot failed', err.message); }
}, 2000);

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    try { saveSnapshot(true); } catch (err) { console.error(err); }
    process.exit(0);
  });
}

// ---------- Sockets ----------
io.on('connection', socket => {
  game.connect(socket.id, (ev, data) => socket.emit(ev, data));
  socket.onAny((ev, data) => game.handle(socket.id, ev, data));
  socket.on('disconnect', () => game.disconnect(socket.id));
});

server.listen(PORT, () => console.log(`Blind Draw running on http://localhost:${PORT}`));
