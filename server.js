// Serves Harbor, holds the latest state of each game as a dumb versioned
// store, and sends push notifications on turn changes. Game state is the
// client-encoded blob — the server never reads it, it only enforces "newer
// version wins" and pings whoever the client says is up next. Games and push
// subscriptions live in memory; clients re-register and re-seed after a
// restart.
import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import webpush from "web-push";
import { gunzipSync } from "zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(__dirname, f));
const html = read("index.html");
/* the build stamp build.mjs wrote into the page: phones ask for it to learn
   that a newer Harbor is out and reload themselves */
const BUILD = Number((html.toString().match(/name="harbor-build" content="(\d+)"/) || [])[1]) || 0;
const statics = {
  "/manifest.webmanifest": { body: read("manifest.webmanifest"), type: "application/manifest+json" },
  "/sw.js": { body: read("sw.js"), type: "text/javascript", noCache: true },
  "/icon-192.png": { body: read("icons/icon-192.png"), type: "image/png" },
  "/icon-512.png": { body: read("icons/icon-512.png"), type: "image/png" },
  "/icon-180.png": { body: read("icons/icon-180.png"), type: "image/png" },
  "/apple-touch-icon.png": { body: read("icons/icon-180.png"), type: "image/png" },
};
const port = process.env.PORT || 3000;

/* ---- persistence ----
   Games, push subscriptions, and the VAPID keys write through to one JSON
   file. Point HARBOR_DATA at a Railway volume mount and nothing survives-only
   -in-memory anymore; /data is picked up automatically when mounted there.
   With no volume the file still rides out crashes within a deployment, and
   phones' local backups cover the rest. */
const DATA_DIR = process.env.HARBOR_DATA || (fs.existsSync("/data") ? "/data" : path.join(__dirname, "data"));
fs.mkdirSync(DATA_DIR, { recursive: true });
const STORE = path.join(DATA_DIR, "harbor.json");
let saved = {};
try { saved = JSON.parse(fs.readFileSync(STORE, "utf8")); } catch { /* first boot */ }

let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const out = {
      vapid,
      games: Object.fromEntries(games),
      subs: Object.fromEntries([...subs].map(([c, m]) => [c, Object.fromEntries(m)])),
    };
    // temp-then-rename: a crash mid-write must never leave torn JSON
    try {
      fs.writeFileSync(STORE + ".tmp", JSON.stringify(out));
      fs.renameSync(STORE + ".tmp", STORE);
    } catch (e) { console.log("persist failed: " + e.message); }
  }, 400);
}

/* VAPID keys: env beats the store, the store beats generating fresh ones */
let vapid;
if (process.env.VAPID_PUBLIC && process.env.VAPID_PRIVATE) {
  vapid = { publicKey: process.env.VAPID_PUBLIC, privateKey: process.env.VAPID_PRIVATE };
} else if (saved.vapid) {
  vapid = saved.vapid;
} else {
  vapid = webpush.generateVAPIDKeys();
}
webpush.setVapidDetails("mailto:harbor@example.com", vapid.publicKey, vapid.privateKey);

const games = new Map(Object.entries(saved.games || {}));  // code -> { v, blob, t }
const subs = new Map(Object.entries(saved.subs || {}).map(([c, m]) => [c, new Map(Object.entries(m).map(([s, x]) => [+s, x]))]));
const pinged = new Map(); // code -> Set of "seat:turnNo" already notified
const ducked = new Map(); // code -> Map(seat -> duckedAt) re-quacked until they move
persist();
if (games.size) console.log(`restored ${games.size} game(s) from ${STORE}`);
const MAX_GAMES = 2000;
const MAX_BLOB = 20000;

const json = (res, status, obj) => {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
};
const readBody = (req, cb) => {
  let body = "";
  req.on("data", (c) => { body += c; if (body.length > MAX_BLOB + 4000) req.destroy(); });
  req.on("end", () => cb(body));
};
const readBinary = (req, cap, cb) => {
  const chunks = [];
  let size = 0;
  req.on("data", (c) => { size += c.length; if (size > cap) req.destroy(); else chunks.push(c); });
  req.on("end", () => cb(Buffer.concat(chunks)));
};

/* ---- the photo album ----
   Chat photos never ride in the state blob (20KB cap, synced constantly);
   they live as files per game and chat messages carry only an id. The whole
   album burns when the game ends. */
const PHOTO_DIR = path.join(DATA_DIR, "photos");
const MAX_PHOTO = 400 * 1024;
const MAX_ALBUM = 60;
const photoDir = (code) => path.join(PHOTO_DIR, code);
function burnAlbum(code) {
  try { fs.rmSync(photoDir(code), { recursive: true, force: true }); } catch { /* nothing to burn */ }
}

function notify(code, seat, payload, tag) {
  const gameSubs = subs.get(code);
  const sub = gameSubs && gameSubs.get(seat);
  if (!sub) return;
  let seen = pinged.get(code);
  if (!seen) { seen = new Set(); pinged.set(code, seen); }
  if (seen.has(tag)) return;
  seen.add(tag);
  // test seam: the smoke test can't receive real pushes (they're https-only)
  if (process.env.HARBOR_PUSH_LOG) {
    try { fs.appendFileSync(process.env.HARBOR_PUSH_LOG, JSON.stringify({ code, seat, tag, ...payload }) + "\n"); } catch { /* best effort */ }
  }
  if (seen.size > 400) pinged.set(code, new Set([...seen].slice(-200)));
  webpush.sendNotification(sub, JSON.stringify(payload)).catch((err) => {
    // 404/410 mean the subscription is dead — forget it
    if (err.statusCode === 404 || err.statusCode === 410) { gameSubs.delete(seat); persist(); }
  });
}

/* Live link previews: peek inside the blob (it's just gzipped JSON — the
   server stays otherwise blob-blind) and rewrite the OG tags per game. */
const htmlStr = html.toString();
const escapeAttr = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
function ogHtml(code) {
  const g = games.get(code);
  if (!g) return html;
  try {
    const b64 = g.blob.slice(1).replace(/-/g, "+").replace(/_/g, "/");
    let raw = Buffer.from(b64, "base64");
    if (g.blob[0] === "z") raw = gunzipSync(raw);
    const o = JSON.parse(raw.toString());
    const names = (o.n || []).filter((_, i) => o.cl && o.cl[i]).join(", ");
    let desc;
    if (o.w >= 0) desc = `${o.n[o.w]} won! ${names}`;
    else if (o.ph === 8) desc = `In the lobby — ${(o.cl || []).filter(Boolean).length} of ${(o.n || []).length} aboard. Tap to take a seat.`;
    else desc = `Game on — ${o.n[o.tu]} is up. ${names}`;
    return htmlStr
      .replace('<meta property="og:title" content="Harbor">', `<meta property="og:title" content="${escapeAttr("Harbor · " + code)}">`)
      .replace(/<meta property="og:description" content="[^"]*">/, `<meta property="og:description" content="${escapeAttr(desc)}">`);
  } catch { return html; }
}

/* If a turn (or a seven-discard) has sat untouched for a while, ping the
   people the game is waiting on again — one push is easy to miss. */
const NUDGE_MS = Number(process.env.HARBOR_NUDGE_MS) || 30 * 60 * 1000;
setInterval(() => {
  for (const [code, g] of games) {
    if (!g.meta || g.meta.winner != null) continue;
    const idle = Date.now() - g.t;
    if (idle < NUDGE_MS) continue;
    const nth = Math.floor(idle / NUDGE_MS);
    if (nth > 2) continue; // two reminders, then let the group chat handle it
    const targets = new Set([g.meta.turn, ...(Array.isArray(g.meta.discard) ? g.meta.discard : [])]);
    for (const seat of targets) {
      if (!Number.isInteger(seat)) continue;
      notify(code, seat, { title: "Harbor · " + code, body: "Still your move — the island waits.", code }, `nudge:${seat}:${g.meta.tn}:${nth}`);
    }
  }
  // ducked players get a fresh quack every window until they finally move —
  // annoying by design; no two-reminder mercy here
  const qwin = Math.floor(Date.now() / NUDGE_MS);
  for (const [code, seats] of ducked) {
    const g = games.get(code);
    if (!g || !g.meta || g.meta.winner != null) { ducked.delete(code); continue; }
    for (const [seat, d] of seats) {
      const at = typeof d === "number" ? d : d.at; // pre-mascot entries are a bare timestamp
      const M = (d && d.M) || { emoji: "🦆", cry: "Quack" };
      if (Date.now() - at < NUDGE_MS) continue; // the first quack still echoes
      notify(code, seat, { title: "Harbor · " + code, body: `${M.emoji} ${M.cry}. Still your move.`, code }, `requack:${seat}:${qwin}`);
    }
  }
}, Math.min(NUDGE_MS / 3, 5 * 60 * 1000));

/* long-poll: GET ?since=N holds until the game moves past N (or ~20s) */
const waiters = new Map(); // code -> Set of { res, timer }
function flushWaiters(code) {
  const set = waiters.get(code);
  if (!set) return;
  waiters.delete(code);
  const g = games.get(code);
  for (const w of set) {
    clearTimeout(w.timer);
    if (g) json(w.res, 200, { v: g.v, blob: g.blob });
    else json(w.res, 404, { error: "no such game" });
  }
}

http.createServer((req, res) => {
  const u = new URL(req.url, "http://harbor.local");
  if (u.pathname === "/api/build") return json(res, 200, { v: BUILD });
  const m = u.pathname.match(/^\/api\/g\/([A-Z0-9]{4,8})$/);
  if (m) {
    const code = m[1];
    if (req.method === "GET") {
      const g = games.get(code);
      if (!g) return json(res, 404, { error: "no such game" });
      const since = Number(u.searchParams.get("since"));
      if (!u.searchParams.has("since") || !Number.isInteger(since) || g.v > since) {
        return json(res, 200, { v: g.v, blob: g.blob });
      }
      // nothing new: hold the request open until a PUT lands or we time out
      let set = waiters.get(code);
      if (!set) { set = new Set(); waiters.set(code, set); }
      if (set.size >= 32) return json(res, 200, { unchanged: true });
      const w = { res, timer: null };
      w.timer = setTimeout(() => { set.delete(w); json(res, 200, { unchanged: true }); }, 20000);
      set.add(w);
      req.on("close", () => { clearTimeout(w.timer); set.delete(w); });
      return;
    }
    if (req.method === "PUT") {
      readBody(req, (body) => {
        let v, blob, meta;
        try { ({ v, blob, meta } = JSON.parse(body)); } catch { return json(res, 400, { error: "bad json" }); }
        if (!Number.isInteger(v) || typeof blob !== "string" || !blob || blob.length > MAX_BLOB) {
          return json(res, 400, { error: "bad payload" });
        }
        const cur = games.get(code);
        if (cur && v <= cur.v) return json(res, 409, { v: cur.v, blob: cur.blob });
        if (!cur && games.size >= MAX_GAMES) {
          const oldest = [...games.entries()].sort((a, b) => a[1].t - b[1].t)[0];
          games.delete(oldest[0]);
          subs.delete(oldest[0]);
          pinged.delete(oldest[0]);
          burnAlbum(oldest[0]);
        }
        games.set(code, { v, blob, t: Date.now(), meta: meta && typeof meta === "object" ? meta : null });
        persist();
        flushWaiters(code);
        // the client tells us who is up; the server just delivers the nudge
        if (meta && typeof meta === "object" && meta.winner != null) burnAlbum(code);
        if (meta && typeof meta === "object") {
          // a ducked player who is no longer the blocker has served their time
          const dset = ducked.get(code);
          if (dset) {
            for (const [s] of [...dset]) {
              const stillBlocking = s === meta.turn || (Array.isArray(meta.discard) && meta.discard.includes(s));
              if (!stillBlocking || meta.winner != null) dset.delete(s);
            }
            if (!dset.size) ducked.delete(code);
          }
        }
        if (meta && typeof meta === "object") {
          const { turn, tn, by, discard, winner, tradeTo, rematch } = meta;
          // the arena's name, when the crew has given it one, heads every ping
          const label = typeof meta.arena === "string" && meta.arena ? meta.arena.slice(0, 24) : "Harbor · " + code;
          // a new chat message: the count went up since the last write. The
          // first write after a restart sets the baseline without pinging.
          if (Number.isInteger(meta.chat) && winner == null) {
            const prevChat = cur && cur.meta && Number.isInteger(cur.meta.chat) ? cur.meta.chat : meta.chat;
            if (meta.chat > prevChat && typeof meta.chatText === "string") {
              const from = typeof meta.chatFrom === "string" ? meta.chatFrom.slice(0, 20) : "Someone";
              const body = `${from}: ${meta.chatText.slice(0, 120)}`;
              const gameSubs = subs.get(code) || new Map();
              for (const seat of gameSubs.keys()) {
                if (seat !== by) notify(code, seat, { title: label, body, code, kind: "chat" }, `chat:${seat}:${meta.chat}`);
              }
            }
          }
          if (typeof rematch === "string" && rematch) {
            const gameSubs = subs.get(code) || new Map();
            for (const seat of gameSubs.keys()) {
              if (seat !== by) notify(code, seat, { title: label, body: "A rematch is starting — tap to join.", code }, `rm:${seat}:${rematch}`);
            }
          }
          if (Number.isInteger(tradeTo) && tradeTo !== by && winner == null) {
            notify(code, tradeTo, { title: label, body: "You have a trade offer.", code }, `trade:${tradeTo}:${v}`);
          }
          const title = label;
          if (winner != null) {
            const gameSubs = subs.get(code) || new Map();
            for (const seat of gameSubs.keys()) {
              const who = typeof meta.winnerName === "string" && meta.winnerName ? meta.winnerName.slice(0, 20) : "";
              if (seat !== by) notify(code, seat, { title, body: who ? `Game over — ${who} won. Come see the final board.` : "The game is over — come see the final board.", code, kind: "over" }, "over:" + seat);
            }
          } else {
            if (Array.isArray(discard)) {
              for (const seat of discard) {
                if (seat !== by) notify(code, seat, { title, body: "A seven was rolled — you need to discard.", code }, `disc:${seat}:${tn}`);
              }
            }
            if (Array.isArray(meta.gold)) {
              for (const seat of meta.gold) {
                if (seat !== by) notify(code, seat, { title, body: "Your gold paid out — pick your resources.", code }, `gold:${seat}:${tn}`);
              }
            }
            if (Number.isInteger(turn) && turn !== by) {
              notify(code, turn, { title, body: "Your turn.", code }, `turn:${turn}:${tn}`);
            }
          }
        }
        return json(res, 200, { v });
      });
      return;
    }
    return json(res, 405, { error: "method not allowed" });
  }

  /* chat photos: POST raw jpeg, GET it back by id — never part of the blob */
  const ph = u.pathname.match(/^\/api\/photo\/([A-Z0-9]{4,8})(?:\/([a-z0-9]{6,16}))?$/);
  if (ph && req.method === "POST" && !ph[2]) {
    readBinary(req, MAX_PHOTO, (buf) => {
      if (!buf.length) return json(res, 400, { error: "empty" });
      const dir = photoDir(ph[1]);
      try {
        fs.mkdirSync(dir, { recursive: true });
        if (fs.readdirSync(dir).length >= MAX_ALBUM) return json(res, 429, { full: true });
        const id = Array.from({ length: 10 }, () => "abcdefghjkmnpqrstuvwxyz23456789"[Math.floor(Math.random() * 31)]).join("");
        fs.writeFileSync(path.join(dir, id + ".jpg"), buf);
        return json(res, 200, { id });
      } catch (e) { return json(res, 500, { error: e.message }); }
    });
    return;
  }
  if (ph && req.method === "GET" && ph[2]) {
    try {
      const img = fs.readFileSync(path.join(photoDir(ph[1]), ph[2] + ".jpg"));
      res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=31536000, immutable" });
      return res.end(img);
    } catch { return json(res, 404, { error: "gone" }); }
  }

  /* a manual poke: one duck per target per 5 hours, however many senders */
  const MASCOTS = {
    duck: { emoji: "🦆", noun: "duck", cry: "Quack" },
    drone: { emoji: "🛸", noun: "drone", cry: "Bzzz" },
    goat: { emoji: "🐐", noun: "goat", cry: "Baaah" },
    gull: { emoji: "🦅", noun: "seagull", cry: "Squawk" },
    heli: { emoji: "🚁", noun: "helicopter", cry: "Whup whup" },
    photo: { emoji: "📸", noun: "mugshot", cry: "Oi" },
  };
  const pk = u.pathname.match(/^\/api\/poke\/([A-Z0-9]{4,8})$/);
  if (pk && req.method === "POST") {
    readBody(req, (body) => {
      let to, by, mascot, word;
      try { ({ to, by, mascot, word } = JSON.parse(body)); } catch { return json(res, 400, { error: "bad json" }); }
      const M = { ...(MASCOTS[mascot] || MASCOTS.duck) };
      if (typeof word === "string" && word.trim()) M.cry = word.trim().slice(0, 12); // the sender's own bubble word
      if (!Array.isArray(to) || !to.length || !to.every((s) => Number.isInteger(s) && s >= 0 && s <= 5)) {
        return json(res, 400, { error: "bad payload" });
      }
      const code = pk[1];
      const name = (typeof by === "string" && by.trim() ? by.trim() : "Someone").slice(0, 20);
      const win = Math.floor(Date.now() / (5 * 60 * 60 * 1000));
      const gameSubs = subs.get(code) || new Map();
      const sent = [], cooled = [];
      let seen = pinged.get(code);
      if (!seen) { seen = new Set(); pinged.set(code, seen); }
      for (const seat of new Set(to)) {
        if (!gameSubs.has(seat)) continue;
        const tag = `poke:${seat}:${win}`;
        if (seen.has(tag)) { cooled.push(seat); continue; }
        notify(code, seat, { title: "Harbor · " + code, body: `${M.emoji} ${name} sent a ${M.noun} — ${M.cry.toLowerCase()}, your move.`, code }, tag);
        sent.push(seat);
        let dset = ducked.get(code);
        if (!dset) { dset = new Map(); ducked.set(code, dset); }
        dset.set(seat, { at: Date.now(), M }); // re-quacked every half hour until they move
      }
      return json(res, 200, { sent, cooled, nosub: !sent.length && !cooled.length });
    });
    return;
  }

  if (req.url === "/api/push/key" && req.method === "GET") {
    return json(res, 200, { key: vapid.publicKey });
  }
  const s = req.url.match(/^\/api\/push\/sub\/([A-Z0-9]{4,8})$/);
  if (s && req.method === "POST") {
    readBody(req, (body) => {
      let seat, sub;
      try { ({ seat, sub } = JSON.parse(body)); } catch { return json(res, 400, { error: "bad json" }); }
      if (!Number.isInteger(seat) || seat < 0 || seat > 5 || !sub || typeof sub.endpoint !== "string") {
        return json(res, 400, { error: "bad payload" });
      }
      let gameSubs = subs.get(s[1]);
      if (!gameSubs) { gameSubs = new Map(); subs.set(s[1], gameSubs); }
      gameSubs.set(seat, sub);
      persist();
      return json(res, 200, { ok: true });
    });
    return;
  }

  /* /g/CODE serves the app with live OG tags, so the invite link previews
     in iMessage as the actual game, not a generic page */
  const pg = u.pathname.match(/^\/g\/([A-Za-z0-9]{4,8})$/);
  if (pg && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
    return res.end(ogHtml(pg[1].toUpperCase()));
  }

  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end("ok");
  }
  const st = statics[req.url];
  if (st && req.method === "GET") {
    res.writeHead(200, { "Content-Type": st.type, "Cache-Control": st.noCache ? "no-cache" : "public, max-age=86400" });
    return res.end(st.body);
  }
  /* always revalidate: a five-minute cache used to hand out the old app
     right after a deploy, and an old app can't join a newer game */
  const etag = `"b${BUILD}"`;
  if (req.headers["if-none-match"] === etag) { res.writeHead(304, { ETag: etag, "Cache-Control": "no-cache" }); return res.end(); }
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-cache",
    ETag: etag,
  });
  res.end(html);
}).listen(port, () => console.log("Harbor listening on " + port));
