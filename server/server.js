import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { WebSocketServer } from "ws";

// --- config -----------------------------------------------------------------
const PORT = Number(process.env.PORT) || 8787;
const JWT_SECRET = process.env.JWT_SECRET || "dev-secret-change-me";
const COOLDOWN_MS = Number(process.env.PAINT_COOLDOWN_MS) || 1200;
const TOKEN_TTL = "2h";
const SALT_ROUNDS = 10;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const USERS_FILE = path.join(__dirname, "users.json");

const ROWS = 20;
const COLS = 20;

// A fixed palette. Index 0 is the "eraser" (board background).
const PALETTE = [
  "#1b1f2a", // background / eraser
  "#ef4444",
  "#f97316",
  "#eab308",
  "#22c55e",
  "#14b8a6",
  "#3b82f6",
  "#8b5cf6",
  "#ec4899",
  "#f5f5f5",
];

// Each user gets a stable identity color (for their cursor/tag), derived from
// their name so the same name always keeps its hue.
const USER_COLORS = PALETTE.slice(1);

function colorFor(name) {
  const hash = crypto.createHash("sha1").update(name.toLowerCase()).digest();
  return USER_COLORS[hash[0] % USER_COLORS.length];
}

// --- user store (persisted to disk) -----------------------------------------
// Maps lowercased name -> { name, color, passwordHash }. Persisting to JSON
// means registered accounts survive a server restart, unlike the board.
const users = new Map();

function loadUsers() {
  try {
    const raw = JSON.parse(fs.readFileSync(USERS_FILE, "utf8"));
    for (const u of raw) users.set(u.name.toLowerCase(), u);
    console.log(`Loaded ${users.size} user(s) from ${path.basename(USERS_FILE)}`);
  } catch {
    // No file yet — start empty.
  }
}

function saveUsers() {
  fs.writeFileSync(USERS_FILE, JSON.stringify([...users.values()], null, 2));
}

function signToken(user) {
  return jwt.sign({ name: user.name, color: user.color }, JWT_SECRET, {
    expiresIn: TOKEN_TTL,
  });
}

loadUsers();

// --- in-memory state --------------------------------------------------------
const grid = Array.from({ length: ROWS }, () =>
  Array.from({ length: COLS }, () => PALETTE[0])
);

/** username -> last paint timestamp (ms) */
const lastPaintAt = new Map();
/** Set of live websocket clients */
const clients = new Set();

function onlineUsers() {
  return [...clients]
    .filter((c) => c.username)
    .map((c) => ({ name: c.username, color: c.userColor }));
}

function broadcast(obj) {
  const payload = JSON.stringify(obj);
  for (const c of clients) {
    if (c.readyState === c.OPEN) c.send(payload);
  }
}

function sendPresence() {
  const users = onlineUsers();
  broadcast({ type: "presence", online: users.length, users });
}

// --- HTTP (auth) ------------------------------------------------------------
const app = express();
app.use(cors());
app.use(express.json());

app.get("/api/health", (_req, res) => res.json({ ok: true }));

function readCredentials(req) {
  const name = String(req.body?.name ?? "").trim().slice(0, 20);
  const password = String(req.body?.password ?? "");
  return { name, password };
}

// Register a new account: hash the password with bcrypt, store it, hand back
// a freshly signed JWT so the user is logged in immediately.
app.post("/api/register", async (req, res) => {
  const { name, password } = readCredentials(req);
  if (!name) return res.status(400).json({ error: "Name is required." });
  if (password.length < 4) {
    return res.status(400).json({ error: "Password must be at least 4 characters." });
  }
  if (users.has(name.toLowerCase())) {
    return res.status(409).json({ error: "That name is already taken." });
  }

  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
  const user = { name, color: colorFor(name), passwordHash };
  users.set(name.toLowerCase(), user);
  saveUsers();

  res.status(201).json({
    token: signToken(user),
    user: { name: user.name, color: user.color },
  });
});

// Log in: look up the account, verify the password against the stored hash
// with bcrypt.compare, then issue a JWT. Identical error for unknown user vs.
// wrong password so we don't leak which names exist.
app.post("/api/login", async (req, res) => {
  const { name, password } = readCredentials(req);
  if (!name || !password) {
    return res.status(400).json({ error: "Name and password are required." });
  }

  const user = users.get(name.toLowerCase());
  const ok = user && (await bcrypt.compare(password, user.passwordHash));
  if (!ok) {
    return res.status(401).json({ error: "Invalid name or password." });
  }

  res.json({
    token: signToken(user),
    user: { name: user.name, color: user.color },
  });
});

const server = http.createServer(app);

// --- WebSocket (realtime) ---------------------------------------------------
const wss = new WebSocketServer({ server, path: "/ws" });

wss.on("connection", (ws, req) => {
  // The JWT is passed as a query param on the handshake URL.
  const url = new URL(req.url, "http://localhost");
  const token = url.searchParams.get("token");

  let claims;
  try {
    claims = jwt.verify(token, JWT_SECRET);
  } catch {
    ws.close(4001, "invalid or missing token");
    return;
  }

  ws.username = claims.name;
  ws.userColor = claims.color;
  clients.add(ws);

  // Send the full board state to the freshly connected client.
  ws.send(
    JSON.stringify({
      type: "init",
      rows: ROWS,
      cols: COLS,
      palette: PALETTE,
      grid,
      you: { name: ws.username, color: ws.userColor },
      cooldownMs: COOLDOWN_MS,
    })
  );

  sendPresence();

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type !== "paint") return;

    const { x, y, color } = msg;
    if (
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      x < 0 ||
      y < 0 ||
      x >= COLS ||
      y >= ROWS ||
      !PALETTE.includes(color)
    ) {
      return;
    }

    // Server-authoritative cooldown, keyed to the JWT identity.
    const now = Date.now();
    const last = lastPaintAt.get(ws.username) ?? 0;
    if (now - last < COOLDOWN_MS) {
      ws.send(JSON.stringify({ type: "cooldown", until: last + COOLDOWN_MS }));
      return;
    }
    lastPaintAt.set(ws.username, now);

    grid[y][x] = color;
    broadcast({ type: "cell", x, y, color, by: ws.username });
  });

  ws.on("close", () => {
    clients.delete(ws);
    sendPresence();
  });
});

server.listen(PORT, () => {
  console.log(`PulseGrid server on http://localhost:${PORT}`);
  console.log(`  HTTP : POST /api/register  { name, password }`);
  console.log(`  HTTP : POST /api/login     { name, password }`);
  console.log(`  WS   : ws://localhost:${PORT}/ws?token=<jwt>`);
});
