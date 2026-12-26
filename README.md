# PokerBattle — 2-Player Balatro Race

A mobile-first, portrait-mode (`390×844`, zero-scroll) Balatro-inspired 2-player continuous race with **Solo vs Bot** and **Live 2P PeerJS WebRTC** multiplayer—hosted 100% statically on GitHub Pages with no login page.

**Live on GitHub Pages:** https://chrislawcodes.github.io/PokerBattle/

## How to Play Live 2P (Wi-Fi or Cellular Test)

1. Open the GitHub Pages URL on Phone A and switch to the **⚡ 2P Live Race** tab.
2. Tap **Host Room** — a 6-character Room Code (also the shared game seed) is created.
3. Tap **Share / Copy Invite Link** and text it to Phone B (`?room=XXXXXX`).
4. Phone B taps the link and taps **Join Room** — both phones start on the exact same deck & shop seed immediately.
5. During the match, tap the live ping badge (e.g. `🟢 48ms`) in the top bar to open **P2P Cellular Diagnostics** (shows RTT latency and whether WebRTC punched through directly via STUN on cellular or LAN).

## Run Locally & Test

```bash
# Serve locally (zero build step)
python3 -m http.server 8080

# Run unit + 2P PeerJS integration tests
node --test tests/engine.test.mjs

# Run headless auto-playtest balance simulator
node scripts/playtest.mjs 50 normal
```

## Architecture

- `src/engine/` — Pure deterministic rules (`rng.js`, `cards.js`, `poker.js`, `jokers.js`, `curses.js`, `blinds.js`).
- `src/game/GameController.js` — Central state machine managing Blinds, Card Send (1 of 10), Shop, Tiered Curse Packs, Speed Bonus, Catch-up Guardrail, and transport switching.
- `src/net/RivalTransport.js` — Transport interface shared by both Solo Bot and Live P2P.
- `src/net/BotRivalTransport.js` — Simulated Rival Bot (`Chill` / `Normal` / `Fast`).
- `src/net/PeerRivalTransport.js` — Zero-backend PeerJS WebRTC transport with public STUN servers, RTT ping heartbeat, ICE candidate diagnostics, and cellular NAT timeout detection.
- `src/ui/Renderer.js` — Tap-only portrait UI (`390×844`, zero hover dependencies, zero page scroll).
