# UNO Online

Play real-time multiplayer UNO with friends in the browser, using the full official Mattel ruleset (color/number/symbol matching, no card-stacking, Wild Draw Four challenges, UNO calling & catching, scoring to 500, 2-player variant rules, and optionally the modern 112-card deck with Wild Swap/Shuffle Hands).

## Run it

You need [Node.js](https://nodejs.org) installed (v16+).

```bash
npm install
npm start
```

Then open **http://localhost:3000** in your browser (don't open `index.html` directly — it needs the running server for the game logic and real-time sync).

One person creates a room and shares the 4-letter room code; everyone else opens the same URL and joins with that code. Everyone must be able to reach the same server address, so:

- **Same Wi-Fi/LAN:** have others open `http://<your-computer's-LAN-IP>:3000` instead of `localhost`.
- **Playing with people elsewhere / want a real link:** deploy this project to a small always-on host so everyone visits one public URL instead of your machine. It's a plain Node + Express + Socket.io app, so it deploys as-is to services like Render, Railway, Fly.io, or a VPS — run `npm install` then `npm start` (or `node server.js`) as the start command, and expose the port the platform assigns via `process.env.PORT` (already wired up in `server.js`).

## Debug panel

Click the small ⚙ icon in the top-right corner during a game to open a password-gated debug panel. The default password is `uno-debug` (change it by setting the `UNO_DEBUG_PASSWORD` environment variable before starting the server). Once unlocked, you can toggle "Reveal opponents' hands" to see everyone's actual cards — both on the board and listed out in the panel. This is meant for testing/spectating, not real play — anyone who knows the password can peek.

## Rules implemented

- Standard 108-card deck (four colors × 0–9, Skip, Reverse, Draw Two, plus 4 Wild and 4 Wild Draw Four). Optional 112-card deck adds 3 Wild Customizable cards and either Wild Swap Hands or Wild Shuffle Hands (host picks at room creation).
- Match by color, number, or symbol; Wild cards playable anytime.
- No stacking — only one card played per turn.
- Skip, Reverse (acts as Skip in 2-player games), Draw Two (forced draw + skip; in 2-player, turn returns to the player who played it).
- Wild Draw Four legality check + challenge flow: the accused player's hand at the moment of play is checked; losing the challenge means drawing 4, winning it means the challenger draws 6.
- Special first-card-flipped rules (Wild Draw Four returned to deck and reshuffled, Reverse/Skip/Draw Two/Wild handled per the official rulebook).
- UNO calling: a button appears the instant your hand drops to one card; opponents get a "Catch" button if you don't call it before the turn moves on — a missed call costs 2 cards.
- Draw pile reshuffles from the discard pile automatically when exhausted.
- Scoring at the end of each round (number = face value, Skip/Reverse/Draw Two = 20, Wild/Wild Draw Four = 50, Wild Swap/Customizable = 40) tallied against the round winner; first to the target score (default 500) wins the match.
- Reconnect support: closing/reloading the tab and coming back keeps your seat and hand.

## Project structure

```
server.js       Express + Socket.io server, room/lobby management
game.js         Pure game engine (deck, turns, rules, scoring)
public/         Browser client (index.html, style.css, client.js)
```
