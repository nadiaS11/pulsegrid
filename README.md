# PulseGrid

A tiny **real-time collaborative pixel board** built to demonstrate three things working together end-to-end:

- **JWT + bcrypt** — you register with a name and password (hashed with bcrypt), then log in to receive a signed token. That token is verified on the WebSocket handshake, so the server knows *who* every paint came from and rate-limits per identity.
- **WebSocket** — every pixel you paint is broadcast to all connected clients instantly. Live presence (who's online) is pushed the same way.
- **Zustand** — a single store holds the entire client world: auth, the board grid, palette, presence, cooldown, and connection status. The socket lives outside React state and only feeds data into the store.

Think of it as a 20×20 [r/place](https://en.wikipedia.org/wiki/R/place) in ~400 lines.

## Why this and not a chat app

A chat app shows WebSockets but little else. PulseGrid adds **shared mutable state** (a grid every client mutates), **server-authoritative rate limiting tied to the JWT identity** (not just a client timer), and **live presence** — a more honest exercise of all three technologies.

## Run it

Two terminals.

```bash
# 1) server  (http://localhost:8787)
cd server
npm install
cp .env.example .env      # optional; defaults work for local dev
npm run dev

# 2) client  (http://localhost:5173)
cd client
npm install
npm run dev
```

Open http://localhost:5173 in **two browser tabs**, enter a different name in each, and paint — you'll see edits sync live and each name keeps a stable color.

## How it fits together

```
  Browser tab A ─┐   POST /api/register      ┌─ users.json (bcrypt hashes)
                 ├─  { name, password } ────► │
                 │   POST /api/login          │
  Browser tab B ─┘   → { token, user }        │─ in-memory 20×20 grid
                                              │  (server is the source of truth)
   ws://…/ws?token=<jwt> ──── verify ───────► │  per-user cooldown keyed to
                                              │  the JWT's `name` claim
   { type: "paint", x, y, color } ──────────► │  validate → update → broadcast
   ◄──────────── { type: "cell" | "presence" | "cooldown" } to everyone
```

### Files worth reading

| File | What it shows |
|------|---------------|
| `server/server.js` | bcrypt register/login, JWT issuance + verification on the WS handshake; broadcast + server-side cooldown |
| `client/src/store.ts` | The Zustand store; how the socket is kept out of React state and only pushes data in |
| `client/src/App.tsx` | Fine-grained store selectors so only the components that care re-render |

## Notes / not-production

- Passwords are bcrypt-hashed and persisted to `server/users.json` (git-ignored). For anything real you'd use a database and add refresh-token rotation / OAuth.
- Board state is in-memory; restarting the server clears the grid (but registered accounts survive, since they're on disk).
- `JWT_SECRET` defaults to a dev value — set a real one via `.env` before deploying anywhere.
