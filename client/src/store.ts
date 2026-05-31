import { create } from "zustand";

// The WS server runs on 8787; the Vite dev server is on 5173. We connect to
// the WS directly rather than through the proxy to keep things obvious.
const WS_HOST = `${location.hostname}:8787`;

export type User = { name: string; color: string };
export type Status = "idle" | "connecting" | "open" | "closed" | "error";

type ServerMessage =
  | {
      type: "init";
      rows: number;
      cols: number;
      palette: string[];
      grid: string[][];
      you: User;
      cooldownMs: number;
    }
  | { type: "cell"; x: number; y: number; color: string; by: string }
  | { type: "presence"; online: number; users: User[] }
  | { type: "cooldown"; until: number };

interface PulseState {
  // auth
  token: string | null;
  user: User | null;
  // connection
  status: Status;
  error: string | null;
  // board
  rows: number;
  cols: number;
  grid: string[][];
  palette: string[];
  cooldownMs: number;
  // session
  selected: string | null;
  online: number;
  users: User[];
  cooldownUntil: number;
  lastEdit: { x: number; y: number; by: string } | null;

  // actions
  authenticate: (
    mode: "login" | "register",
    name: string,
    password: string
  ) => Promise<void>;
  paint: (x: number, y: number) => void;
  select: (color: string) => void;
  logout: () => void;
}

// The socket lives outside React state — it is not serializable and we never
// want it to trigger re-renders. The store only holds data derived from it.
let socket: WebSocket | null = null;

export const usePulse = create<PulseState>((set, get) => ({
  token: null,
  user: null,
  status: "idle",
  error: null,
  rows: 0,
  cols: 0,
  grid: [],
  palette: [],
  cooldownMs: 0,
  selected: null,
  online: 0,
  users: [],
  cooldownUntil: 0,
  lastEdit: null,

  authenticate: async (mode, name, password) => {
    set({ status: "connecting", error: null });
    try {
      const res = await fetch(`/api/${mode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, password }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Authentication failed");
      }
      const { token, user } = (await res.json()) as {
        token: string;
        user: User;
      };
      set({ token, user });

      // Open the authenticated WebSocket. The JWT rides on the query string;
      // the server verifies it during the handshake before accepting us.
      socket = new WebSocket(`ws://${WS_HOST}/ws?token=${encodeURIComponent(token)}`);

      socket.onopen = () => set({ status: "open" });

      socket.onmessage = (ev) => {
        const msg = JSON.parse(ev.data) as ServerMessage;
        switch (msg.type) {
          case "init":
            set({
              rows: msg.rows,
              cols: msg.cols,
              palette: msg.palette,
              grid: msg.grid,
              cooldownMs: msg.cooldownMs,
              // default brush = first non-background color
              selected: msg.palette[1] ?? msg.palette[0],
            });
            break;
          case "cell": {
            // Clone only the touched row so React sees a new reference.
            const grid = get().grid.slice();
            const row = grid[msg.y].slice();
            row[msg.x] = msg.color;
            grid[msg.y] = row;
            set({ grid, lastEdit: { x: msg.x, y: msg.y, by: msg.by } });
            break;
          }
          case "presence":
            set({ online: msg.online, users: msg.users });
            break;
          case "cooldown":
            set({ cooldownUntil: msg.until });
            break;
        }
      };

      socket.onerror = () => set({ status: "error", error: "Connection error" });
      socket.onclose = () => set({ status: "closed" });
    } catch (err) {
      set({
        status: "error",
        error: err instanceof Error ? err.message : "Unknown error",
      });
    }
  },

  paint: (x, y) => {
    const { selected, cooldownUntil } = get();
    if (!selected || !socket || socket.readyState !== WebSocket.OPEN) return;
    // Optimistic local cooldown guard so we don't spam the socket; the server
    // enforces the real limit and will reject anything that slips through.
    if (Date.now() < cooldownUntil) return;
    socket.send(JSON.stringify({ type: "paint", x, y, color: selected }));
  },

  select: (color) => set({ selected: color }),

  logout: () => {
    socket?.close();
    socket = null;
    set({
      token: null,
      user: null,
      status: "idle",
      grid: [],
      users: [],
      online: 0,
      cooldownUntil: 0,
      lastEdit: null,
    });
  },
}));
