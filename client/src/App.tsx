import { FormEvent, useEffect, useState } from "react";
import { usePulse } from "./store";

export function App() {
  const user = usePulse((s) => s.user);
  return (
    <div className="page">
      <header className="masthead">
        <h1>
          Pulse<span>Grid</span>
        </h1>
        <p>A live collaborative pixel board · JWT auth · WebSocket sync · Zustand state</p>
      </header>
      {user ? <Board /> : <Login />}
      <footer className="foot">
        Paint a cell — everyone connected sees it instantly. A per-user cooldown
        is enforced by the server against your signed token.
      </footer>
    </div>
  );
}

function Login() {
  const authenticate = usePulse((s) => s.authenticate);
  const status = usePulse((s) => s.status);
  const error = usePulse((s) => s.error);
  const [mode, setMode] = useState<"login" | "register">("register");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");

  const busy = status === "connecting";
  const valid = name.trim().length > 0 && password.length >= 4;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (valid) authenticate(mode, name.trim(), password);
  };

  return (
    <form className="card login" onSubmit={submit}>
      <div className="tabs">
        <button
          type="button"
          className={mode === "register" ? "on" : ""}
          onClick={() => setMode("register")}
        >
          Create account
        </button>
        <button
          type="button"
          className={mode === "login" ? "on" : ""}
          onClick={() => setMode("login")}
        >
          Log in
        </button>
      </div>

      <label htmlFor="name">Name</label>
      <input
        id="name"
        autoFocus
        autoComplete="username"
        placeholder="e.g. nadia"
        value={name}
        maxLength={20}
        onChange={(e) => setName(e.target.value)}
      />

      <label htmlFor="password">Password</label>
      <input
        id="password"
        type="password"
        autoComplete={mode === "register" ? "new-password" : "current-password"}
        placeholder="at least 4 characters"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />

      <button type="submit" disabled={busy || !valid}>
        {busy
          ? "Connecting…"
          : mode === "register"
            ? "Create account & enter"
            : "Log in & enter"}
      </button>

      {error && <p className="error">{error}</p>}
      <p className="hint">
        Passwords are hashed with bcrypt server-side; a successful{" "}
        {mode === "register" ? "registration" : "login"} returns a signed JWT
        that authorizes your WebSocket. Open two tabs with different accounts to
        watch the board sync.
      </p>
    </form>
  );
}

function Board() {
  const { user, status, online, users, logout } = usePulse((s) => ({
    user: s.user!,
    status: s.status,
    online: s.online,
    users: s.users,
    logout: s.logout,
  }));

  return (
    <div className="board-wrap">
      <aside className="card sidebar">
        <div className="me">
          <span className="chip" style={{ background: user.color }} />
          <div>
            <strong>{user.name}</strong>
            <small className={`status ${status}`}>{statusLabel(status)}</small>
          </div>
          <button className="ghost" onClick={logout}>
            Leave
          </button>
        </div>

        <Palette />
        <CooldownBar />

        <div className="presence">
          <h3>Online · {online}</h3>
          <ul>
            {users.map((u) => (
              <li key={u.name}>
                <span className="chip sm" style={{ background: u.color }} />
                {u.name}
                {u.name === user.name && <em> (you)</em>}
              </li>
            ))}
          </ul>
        </div>
      </aside>

      <Grid />
    </div>
  );
}

function Palette() {
  const palette = usePulse((s) => s.palette);
  const selected = usePulse((s) => s.selected);
  const select = usePulse((s) => s.select);

  return (
    <div className="palette">
      <h3>Brush</h3>
      <div className="swatches">
        {palette.map((c, i) => (
          <button
            key={c}
            className={`swatch ${selected === c ? "on" : ""}`}
            title={i === 0 ? "Eraser (background)" : c}
            style={{ background: c }}
            onClick={() => select(c)}
          />
        ))}
      </div>
    </div>
  );
}

function CooldownBar() {
  const cooldownUntil = usePulse((s) => s.cooldownUntil);
  const cooldownMs = usePulse((s) => s.cooldownMs);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (now >= cooldownUntil) return;
    const id = setInterval(() => setNow(Date.now()), 80);
    return () => clearInterval(id);
  }, [now, cooldownUntil]);

  const remaining = Math.max(0, cooldownUntil - now);
  const pct = cooldownMs > 0 ? (remaining / cooldownMs) * 100 : 0;

  return (
    <div className="cooldown">
      <h3>
        Cooldown {remaining > 0 ? `· ${(remaining / 1000).toFixed(1)}s` : "· ready"}
      </h3>
      <div className="track">
        <div className="fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function Grid() {
  const grid = usePulse((s) => s.grid);
  const cols = usePulse((s) => s.cols);
  const paint = usePulse((s) => s.paint);
  const lastEdit = usePulse((s) => s.lastEdit);

  if (!grid.length) return <div className="card grid-loading">Loading board…</div>;

  return (
    <div
      className="grid"
      style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}
    >
      {grid.map((row, y) =>
        row.map((color, x) => {
          const fresh = lastEdit && lastEdit.x === x && lastEdit.y === y;
          return (
            <button
              key={`${x}-${y}`}
              className={`cell ${fresh ? "pulse" : ""}`}
              style={{ background: color }}
              onClick={() => paint(x, y)}
              title={fresh ? `by ${lastEdit!.by}` : undefined}
            />
          );
        })
      )}
    </div>
  );
}

function statusLabel(s: string) {
  switch (s) {
    case "open":
      return "live";
    case "connecting":
      return "connecting";
    case "closed":
      return "disconnected";
    case "error":
      return "error";
    default:
      return s;
  }
}
