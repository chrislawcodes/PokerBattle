# PokerBattle — 2-Player Balatro Race (Phase 1 Prototype)

A mobile-first, portrait-mode (`390×844`, zero-scroll) Balatro-inspired 2-player continuous race.

## Run Locally

Because PokerBattle uses vanilla HTML, CSS, and native ES Modules with zero build steps, serve it with any static server:

```bash
npx -y serve .
# or
python3 -m http.server 8080
```

Then open in a mobile viewport (`390×844`). You can also pass a shared seed via URL: `?seed=K7M9QX`.

## Run Unit Tests

```bash
node --test tests/engine.test.mjs
```

## Deploy to GitHub Pages

1. Push this repository to GitHub (`main` branch).
2. Go to **Settings → Pages → Build and deployment → Source: Deploy from a branch (`main` / root)**.
3. GitHub serves `index.html` directly at `https://<username>.github.io/PokerBattle/`.

## Architecture (Ready for Phase 2 Live Multiplayer)

- `src/engine/` — Pure deterministic game rules (`rng.js`, `cards.js`, `poker.js`, `jokers.js`, `curses.js`, `blinds.js`).
- `src/game/GameController.js` — Central state machine managing Blinds, Card Send (1 of 10), Shop, Tiered Curse Packs, Speed Bonus, and Catch-up Guardrail.
- `src/net/RivalTransport.js` — Clean opponent transport contract (`rival:state`, `rival:card`, `rival:curse`, `rival:ante`, `rival:finished`).
- `src/net/BotRivalTransport.js` — Phase 1 simulated Rival Bot (`Chill` / `Normal` / `Fast`). Swap this single class in `src/main.js` for a WebRTC / WebSocket transport in Phase 2 without changing `GameController` or `Renderer`.
- `src/ui/Renderer.js` — Tap-only portrait UI (`390×844`, zero hover dependencies, zero page scroll).
