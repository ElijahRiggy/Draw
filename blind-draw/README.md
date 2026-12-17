# Blind Draw

A multiplayer party game where **the artist can't see what they're drawing**. Everyone else can.

Each turn rolls a blindfold (or the host picks one):

| Blindfold | What the artist sees |
|---|---|
| 🙈 Total Blind | Nothing, just a cursor ring |
| 👻 Fading Ink | Lines vanish ~1 second after drawing |
| 👀 One Peek | Blind, with one 1-second peek |
| 🙃 Inverted | The drawing rotated 180° (everyone else sees it normally) |

After each turn the drawing replays as a time-lapse and the artist finally sees what they made.

## Run it

1. Install Node.js 18+.
2. In this folder:
   ```
   npm install
   npm start
   ```
3. Open http://localhost:3000, create a room, and open the invite link in a second browser (or private window).

## Test without friends

`dist/blind-draw-test.html` is a single file that runs the real game engine in the page, with bots that draw, guess and react. Open it in a browser, create a room, press **Add a test bot** a few times, and start.
Rebuild it after changing code: `node test/build-test.js`

## Put it online

**Render:** push to GitHub → New Web Service → build `npm install`, start `npm start`.
**Railway** or **Fly.io** work the same way.
Vercel and Netlify won't work: they don't keep the live connection the game needs open.

### Keeping games alive through restarts
The server saves every room to `data/rooms.json` every 2 seconds and on shutdown, and restores it on boot (snapshots older than 10 minutes are ignored). Players reconnect automatically and keep their seat and score.
On hosts that wipe the disk on redeploy (Render's free tier), point `DATA_DIR` at a persistent disk (Render Disk, Railway Volume, Fly Volume) or this only helps with crashes, not deploys.

## What's handled

- **Refresh / lost connection:** each browser gets a private token. Reload or drop Wi-Fi and you slide back into the same seat with your score (seat is held 30s).
- **Second tab:** opening the game in another tab moves you there instead of creating a duplicate player. The old tab shows "Play here instead".
- **Server restart:** see above.
- **Artist leaves:** the turn ends and the word is revealed. Host leaves: the next player becomes host. Under 2 players: back to the lobby.
- **Cheat guards:** the artist can't type the word; people who already guessed chat in a private channel; one-letter-off guesses get a private "so close".

## Honest limits

- An artist could still peek by joining their own room from a *different* browser or device. Nothing in a browser game can fully stop that; it's the same in every drawing game.
- Rooms live on one server, so this doesn't spread across multiple servers yet. That only matters at thousands of players at once.

## Files

- `shared/core.js`: all game rules (used by the server and the test build)
- `shared/words.js`: word list
- `server.js`: web server, sockets, save/restore
- `public/`: the game page (`index.html`, `app.css`, `app.js`, font)
- `test/`: bots and the test-build script
