/**
 * Smoke test. Boots the real server, then drives four jsdom "phones" against
 * it through the real bundle: create a game, claim seats over one invite link,
 * play the full snake-draft setup and ~35 turns with sevens, discards and
 * robber moves. Every phone polls the server (fast, via HARBOR_POLL_MS) — no
 * link is ever passed, which is the whole point.
 *
 *   npm run build && npm test
 */
import { JSDOM } from "jsdom";
import { readFileSync, mkdtempSync } from "fs";
import { spawn } from "child_process";
import { tmpdir } from "os";
import { join } from "path";
import { gunzipSync, gzipSync } from "zlib";

const code_js = readFileSync(new URL("../bundle.js", import.meta.url), "utf8");
const PORT = 34871;
const BASE = `http://127.0.0.1:${PORT}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const check = (label, ok) => { console.log(`${ok ? "  ok  " : "  FAIL"}  ${label}`); if (!ok) failures++; };

// the server under test is the real one — package.json's "type": "module"
// once turned server.js's require() into a crash-loop on Railway
const dataA = mkdtempSync(join(tmpdir(), "harbor-a-"));
const dataB = mkdtempSync(join(tmpdir(), "harbor-b-"));
const PUSH_LOG = join(dataA, "pushes.log");
const spawnServer = (dataDir = dataA) => spawn(process.execPath, [new URL("../server.js", import.meta.url).pathname], { env: { ...process.env, PORT: String(PORT), HARBOR_DATA: dataDir, HARBOR_PUSH_LOG: PUSH_LOG } });
const pushLog = () => { try { return readFileSync(PUSH_LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const waitHealthy = async () => {
  for (let i = 0; i < 50; i++) {
    await sleep(100);
    try { if ((await (await fetch(BASE + "health")).text()) === "ok") return true; } catch { /* not yet */ }
  }
  return false;
};
// a previous crashed run can leave an orphan on the port — refuse to test
// against a stale server (it silently fails only the newest endpoints)
try {
  await fetch(BASE + "health", { signal: AbortSignal.timeout(600) });
  console.log(`FATAL: something already listens on ${PORT} — kill it first: lsof -ti :${PORT} | xargs kill`);
  process.exit(1);
} catch { /* port is free, good */ }
/* jsdom's style engine normalises or drops colour values, so UI string checks
   lie; these read the server's stored blob — the actual truth */
const decodeState = async (c) => {
  const st = await (await fetch(BASE + "api/g/" + c)).json();
  const b64 = st.blob.slice(1).replace(/-/g, "+").replace(/_/g, "/");
  const raw = st.blob[0] === "z" ? gunzipSync(Buffer.from(b64, "base64")) : Buffer.from(b64, "base64");
  return JSON.parse(raw.toString());
};
const waitState = async (c, fn, ms = 6000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { if (fn(await decodeState(c))) return true; } catch { /* retry */ }
    await sleep(150);
  }
  return false;
};

let srv = spawnServer();
// a crash mid-run must not leave the server squatting on the port
process.on("uncaughtException", (e) => { console.log("CRASH", e.stack || e); try { srv.kill(); } catch { /* gone */ } process.exit(1); });
let srvErr = "";
srv.stderr.on("data", (c) => { srvErr += c; });
{
  const up = await waitHealthy();
  check("server.js boots and serves /health", up);
  if (!up) { console.log(srvErr.slice(0, 500)); process.exit(1); }
}

function boot(url, seedStorage, globals) {
  const dom = new JSDOM('<!doctype html><html><body><div id=root></div></body></html>',
    { url, runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  if (globals) Object.assign(w, globals);
  Object.assign(w, {
    CompressionStream: globalThis.CompressionStream,
    DecompressionStream: globalThis.DecompressionStream,
    Response: globalThis.Response,
    TextEncoder: globalThis.TextEncoder,
    TextDecoder: globalThis.TextDecoder,
  });
  w.fetch = (u, o) => globalThis.fetch(u, o);
  w.AbortController = globalThis.AbortController; // node's fetch wants its own signals
  w.HARBOR_RELOAD = () => { w.__reloads = (w.__reloads || 0) + 1; }; // jsdom can't reload
  w.HARBOR_POLL_MS = 120;
  w.HARBOR_DEPUTY_MS = 250;
  w.btoa = (s) => Buffer.from(s, "binary").toString("base64");
  w.atob = (s) => Buffer.from(s, "base64").toString("binary");
  w.navigator.clipboard = { writeText: async () => {} };
  if (seedStorage) Object.entries(seedStorage).forEach(([k, v]) => w.localStorage.setItem(k, v));
  w.eval(code_js);
  return w;
}

const H = (w) => w.document.getElementById("root").innerHTML;
const btn = (w, t) => [...w.document.querySelectorAll("button")]
  .find((x) => x.textContent.trim().toLowerCase().includes(t.toLowerCase()));
const click = (w, t) => { const b = btn(w, t); if (!b) return false; b.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); return true; };
// the win target is one stepper: nudge it down or up n times
const nudgeWin = async (w, dir, n) => {
  for (let i = 0; i < n; i++) { w.document.querySelector(`[title="win-${dir}"]`).dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await sleep(40); }
};
const tap = (w, el) => el.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
const spots = (w) => [...w.document.querySelectorAll("circle")].filter((c) => c.getAttribute("r") === "5.2");
const roadPicks = (w) => [...w.document.querySelectorAll("line")].filter((l) => l.getAttribute("stroke") === "transparent");
const setInput = (w, el, v) => {
  Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, "value").set.call(el, v);
  el.dispatchEvent(new w.Event("input", { bubbles: true }));
};
const wait = async (w, fn, ms = 5000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn(w)) return true; await sleep(60); }
  return false;
};
// board taps only aim; the "... here" confirm button commits the placement
const confirmPick = async (w) => {
  for (let i = 0; i < 25; i++) {
    const b = [...w.document.querySelectorAll("button")].find((x) => / here$/.test(x.textContent.trim()));
    if (b) { tap(w, b); return true; }
    await sleep(60);
  }
  return false;
};
const place = async (w, el) => { tap(w, el); await confirmPick(w); };

// ---- create a game on phone A ----
const A = boot(BASE);
await wait(A, (x) => !!x.document.querySelector('input[placeholder="Your name"]'));
setInput(A, A.document.querySelector('input[placeholder="Your name"]'), "Ann");
await sleep(80);
click(A, "Create game");
await wait(A, (x) => H(x).includes("aboard"));
check("creator lands in the lobby, not on the board", H(A).includes("1 of 4 aboard") && !H(A).includes("<svg"));
const code = (H(A).match(/Game ([A-Z0-9]{4})/) || [])[1];
check("game code is visible in the lobby", !!code);

// ---- three more phones join via the one invite link ----
const joinLink = BASE + "#g=" + code;
const phones = [A];
for (const name of ["Ben", "Cal", "Dot"]) {
  const w = boot(joinLink);
  const picked = await wait(w, (x) => H(x).includes("pick your seat"));
  if (!picked) { check(`${name} reaches the seat picker`, false); continue; }
  setInput(w, w.document.querySelector("input"), name);
  await sleep(80);
  const open = [...w.document.querySelectorAll("button")].find((b) => b.textContent.includes("Take this seat") && !b.disabled);
  tap(w, open);
  // the last claimer trips the auto-start; earlier ones land in the lobby
  check(`${name} claims a seat`, await wait(w, (x) => H(x).includes("aboard") || H(x).includes("<svg")));
  phones.push(w);
}
check("the game starts itself when the last seat fills",
  (await Promise.all(phones.map((w) => wait(w, (x) => H(x).includes("<svg"), 6000)))).every(Boolean));
check("claimed names sync to the creator's phone",
  await wait(A, (x) => H(x).includes("Ben") && H(x).includes("Cal") && H(x).includes("Dot")));

// ---- setup: snake draft happens across phones with no link sends ----
let sawHandoffScreen = false;
const noHandoffs = () => { if (phones.some((w) => H(w).includes("SEND THIS TO"))) sawHandoffScreen = true; };
const activePlacer = async (list = phones) => {
  for (let i = 0; i < 100; i++) {
    for (const w of list) if (spots(w).length) return w;
    await sleep(60);
  }
  return null;
};
const order = [];
for (let s = 0; s < 8; s++) {
  const w = await activePlacer();
  if (!w) { check(`setup step ${s} has an active phone`, false); break; }
  order.push((H(w).match(/Your turn, ([A-Za-z]+)/) || [])[1]);
  const sp = spots(w); await place(w, sp[Math.floor(Math.random() * sp.length)]);
  await wait(w, (x) => roadPicks(x).length > 0);
  const rd = roadPicks(w); await place(w, rd[Math.floor(Math.random() * rd.length)]);
  await sleep(200);
  noHandoffs();
}
// order is randomized per game, but must be a snake: P then P reversed,
// where P is a permutation of all four names
const half = order.slice(0, 4);
check("draft order is a permutation of all four players",
  [...half].sort().join() === ["Ann", "Ben", "Cal", "Dot"].sort().join());
check("draft snakes back in reverse", order.join() === [...half, ...[...half].reverse()].join());
check("setup completes into the roll phase",
  await wait(phones[0], () => phones.some((w) => btn(w, "Roll the dice")), 6000));
{
  const roller = phones.find((w) => btn(w, "Roll the dice"));
  check("the draft's first player also rolls first",
    !!roller && (H(roller).match(/Your turn, ([A-Za-z]+)/) || [])[1] === half[0]);
  if (roller) {
    const h = H(roller);
    // the roll button lives in the dice strip, right under the board — above the
    // hand, so it never scrolls out of view on a phone
    check("the roll button sits above your hand, in the dice strip",
      h.indexOf("Your hand — ") > -1 && h.indexOf(">Roll the dice<") > -1 && h.indexOf(">Roll the dice<") < h.indexOf("Your hand — "));
  }
}

// ---- turns: each phone acts on its own, server carries the moves ----
let passes = 0, sevens = 0, discards = 0, robbers = 0, stripEnd = false, quickRow = false, simpleView = false;
let railOk = false, barOk = false, handSide = false;
let deputyTried = false, deputyWorked = false;
let portRow = null, portGlow = null, portPreset = null;
// the own-discard button is exactly "Discard N cards" — the deputy button
// also contains the word "discard", so match precisely
const owesBtn = (w) => [...w.document.querySelectorAll("button")]
  .find((b) => /^Discard \d+ cards$/.test(b.textContent.trim()));
for (let t = 0; t < 35; t++) {
  await sleep(180);
  noHandoffs();
  // anyone who owes cards from a seven discards from their own phone
  for (const w of phones) {
    if (!owesBtn(w)) continue;
    if (!deputyTried) {
      // play the away-player: don't discard, wait for a table-mate's deputy button
      deputyTried = true;
      let helper = null;
      for (let i = 0; i < 40 && !helper; i++) {
        await sleep(100);
        helper = phones.find((x) => x !== w && btn(x, "holding things up"));
      }
      if (helper) {
        click(helper, "holding things up");
        deputyWorked = await wait(w, (x) => !owesBtn(x), 4000);
      }
      if (deputyWorked) { sevens++; discards++; continue; }
    }
    sevens++;
    tap(w, owesBtn(w)); await sleep(150);
    for (let i = 0; i < 16; i++) {
      const go = [...w.document.querySelectorAll("button")].find((b) => /^Discard \d+$/i.test(b.textContent.trim()) && !b.disabled);
      if (go) { tap(w, go); discards++; break; }
      const plus = [...w.document.querySelectorAll("button")].filter((b) => b.textContent === "+" && !b.disabled);
      if (!plus.length) break;
      tap(w, plus[0]); await sleep(60);
    }
    await sleep(250);
  }
  const roller = phones.find((w) => btn(w, "Roll the dice"));
  if (roller) { click(roller, "Roll the dice"); await sleep(280); }
  const robberW = phones.find((w) => H(w).includes("Tap a hex to move the robber"));
  if (robberW) {
    const hx = [...robberW.document.querySelectorAll("polygon")].filter((p) => p.getAttribute("stroke") === "#e0a437");
    if (hx.length) { await place(robberW, hx[0]); robbers++; await sleep(280); }
  }
  const stealer = phones.find((w) => H(w).includes("Rob one of them"));
  if (stealer) {
    const v = [...stealer.document.querySelectorAll("button")].find((x) => /\(\d+\)/.test(x.textContent));
    if (v) { tap(stealer, v); await sleep(240); }
  }
  const ender = phones.find((w) => btn(w, "End turn"));
  if (ender && !quickRow) {
    quickRow = true;
    // the extended-view toggle: off hides the build tab's cost rows
    tap(ender, ender.document.querySelector('[title="extended-view"]')); await sleep(80);
    simpleView = !H(ender).includes("1 brick · 1 lumber · 1 wool") && ender.localStorage.getItem("harbor-view") === "simple";
    tap(ender, ender.document.querySelector('[title="extended-view"]')); await sleep(80);
    simpleView = simpleView && H(ender).includes("1 brick · 1 lumber · 1 wool") && ender.localStorage.getItem("harbor-view") === "full";
    // one-handed play: the dice bar carries no instructions, just End turn
    const bar = ender.document.querySelector('[title="turn-bar"]');
    barOk = !!bar && !H(ender).includes("Build, trade, or end the turn")
      && bar.querySelectorAll("button").length === 1 && /End turn$/.test(bar.textContent.trim());
    // the rail only ever holds things that can be done right now
    const rail = ender.document.querySelector('[title="thumb-rail"]');
    railOk = !rail || [...rail.querySelectorAll('[title="quick-build"] button, [title="rail-devs"] button')].every((b) => !b.disabled);
    // the hand toggle mirrors the board row and the bar for the other thumb, and sticks
    tap(ender, ender.document.querySelector('[title="hand-side"]')); await sleep(80);
    handSide = ender.document.querySelector('[title="turn-bar"]').style.flexDirection === "row-reverse"
      && ender.document.querySelector('[title="board-row"]').style.flexDirection === "row-reverse"
      && ender.localStorage.getItem("harbor-hand") === "left";
    tap(ender, ender.document.querySelector('[title="hand-side"]')); await sleep(80);
    handSide = handSide && ender.document.querySelector('[title="turn-bar"]').style.flexDirection === "row"
      && ender.localStorage.getItem("harbor-hand") === "right";
  }
  // the port row under the hand: every button reads N:1, a lit one pulses and
  // opens the bank sheet with that resource already on the give side
  if (ender && portRow !== false) {
    const row = ender.document.querySelector('[title="port-row"]');
    if (row) {
      const bs = [...row.querySelectorAll("button")];
      portRow = bs.length > 0 && bs.every((b) => /[23]:1$/.test(b.textContent.trim()));
      const lit = bs.find((b) => b.classList.contains("hb-urgent") && !b.title.endsWith("-any"));
      if (lit && portGlow == null) {
        const res = lit.title.replace("port-", "");
        const n = +(ender.document.querySelector(`[title="chip-${res}"] b`)?.textContent || 0);
        portGlow = n >= 2;
        tap(ender, lit); await sleep(80);
        portPreset = H(ender).includes("Trade with the bank")
          && !!ender.document.querySelector(`[title="bank-give-${res} picked"]`);
        // close the sheet by its × so the turn can end
        const x = [...ender.document.querySelectorAll("button")].find((b) => b.textContent.trim() === "×");
        if (x) { tap(ender, x); await sleep(60); }
      }
    }
  }
  // exactly one End turn, and it lives in the dice strip (before the tabs)
  if (ender && !stripEnd) {
    const h = H(ender);
    stripEnd = (h.match(/>End turn</g) || []).length === 1 && h.indexOf(">End turn<") < h.indexOf(">build<");
  }
  if (ender) { click(ender, "End turn"); passes++; await sleep(200); }
}
check("turns advance across phones", passes > 15);
check("extended view off hides the cost rows, and the choice sticks", simpleView);
check("the thumb rail never shows something that can't be done", railOk);
check("on your turn the dice bar is just the dice and End turn, no instructions", barOk);
check("the hand toggle mirrors the rail and End turn for a left thumb, and sticks", handSide);
check("End turn also sits in the dice strip", stripEnd);
check("the port row under the hand lists each port as N:1", portRow !== false);
check("a port only glows when the hand covers its rate", portGlow !== false);
check("tapping a lit port opens the bank sheet with that resource on the give side", portPreset !== false);
check("sevens were resolved from each phone", sevens === 0 || discards >= sevens);
check("a table-mate can discard for an away player", sevens === 0 || deputyWorked);
check("no phone was ever asked to send a link", !sawHandoffScreen);
check("every phone still shows a coherent board", phones.every((w) => H(w).includes("<svg") && H(w).includes("HARBOR · " + code)));
// the negative-wheat bug: a discard rebased onto a changed hand once pushed
// a resource below zero — no phone may ever show a negative count
check("no hand ever goes negative", phones.every((w) => !/>-\d/.test(H(w))));
check("Shai-Hulud rises from the desert on every phone", phones.every((w) => H(w).includes('class="worm')));
check("3:1 ports wear the rainbow ring", phones.every((w) => H(w).includes('class="port31"')));

// ---- trade offers travel to the target's phone ----
{
  const seatOf = { Ann: 0, Ben: 1, Cal: 2, Dot: 3 };
  let offered = false, declined = false;
  for (let round = 0; round < 12 && !offered; round++) {
    await sleep(180);
    for (const w of phones) { // clear any pending sevens first
      if (owesBtn(w)) {
        tap(w, owesBtn(w)); await sleep(150);
        for (let i = 0; i < 16; i++) {
          const go = [...w.document.querySelectorAll("button")].find((b) => /^Discard \d+$/i.test(b.textContent.trim()) && !b.disabled);
          if (go) { tap(w, go); break; }
          const plus = [...w.document.querySelectorAll("button")].filter((b) => b.textContent === "+" && !b.disabled);
          if (!plus.length) break;
          tap(w, plus[0]); await sleep(60);
        }
        await sleep(250);
      }
    }
    const roller = phones.find((w) => btn(w, "Roll the dice"));
    if (roller) { click(roller, "Roll the dice"); await sleep(280); }
    const robberW = phones.find((w) => H(w).includes("Tap a hex to move the robber"));
    if (robberW) {
      const hx = [...robberW.document.querySelectorAll("polygon")].filter((p) => p.getAttribute("stroke") === "#e0a437");
      if (hx.length) { await place(robberW, hx[0]); await sleep(280); }
    }
    const stealer = phones.find((w) => H(w).includes("Rob one of them"));
    if (stealer) {
      const v = [...stealer.document.querySelectorAll("button")].find((x) => /\(\d+\)/.test(x.textContent));
      if (v) { tap(stealer, v); await sleep(240); }
    }
    const me = phones.find((w) => btn(w, "End turn"));
    if (!me) continue;
    click(me, "trade"); await sleep(120);
    const offerBtn = btn(me, "Offer a trade");
    if (!offerBtn || offerBtn.disabled) { click(me, "End turn"); await sleep(200); continue; }
    tap(me, offerBtn); await sleep(150);
    const toBtns = [...me.document.querySelectorAll("button")].filter((b) => Object.keys(seatOf).includes(b.textContent.trim()));
    if (!toBtns.length) { click(me, "×"); click(me, "End turn"); await sleep(200); continue; }
    const targetName = toBtns[0].textContent.trim();
    tap(me, toBtns[0]); await sleep(100);
    const pluses = [...me.document.querySelectorAll("button")].filter((b) => b.textContent === "+");
    const givePlus = pluses.slice(0, 5).find((b) => !b.disabled);
    if (!givePlus) { click(me, "×"); click(me, "End turn"); await sleep(200); continue; }
    // the sheet shows the hand a second time so nobody has to close it to look
    check("your hand is visible inside the trade sheet", (H(me).match(/Your hand — /g) || []).length >= 2);
    tap(me, givePlus); await sleep(80);
    tap(me, pluses[5]); await sleep(80); // want: first resource, always steppable
    click(me, "Send the offer"); await sleep(200);
    offered = true;
    const target = phones[seatOf[targetName]];
    const arrived = await wait(target, (x) => H(x).includes("offers you a trade"), 4000);
    check("a trade offer reaches the target's phone", arrived);
    click(target, "Decline");
    declined = await wait(me, (x) => !H(x).includes("Waiting on"), 4000);
    check("declining clears the offer for the offerer", declined);
    check("the offerer is told their trade was declined",
      await wait(me, (x) => H(x).includes("declined your trade"), 4000));

    // an unanswered offer expires by itself (fast expiry via the test knob)
    me.HARBOR_TRADE_MS = 1500;
    click(me, "trade"); await sleep(120);
    tap(me, btn(me, "Offer a trade")); await sleep(150);
    const toBtns2 = [...me.document.querySelectorAll("button")].filter((b) => Object.keys(seatOf).includes(b.textContent.trim()));
    tap(me, toBtns2[0]); await sleep(100);
    const pluses2 = [...me.document.querySelectorAll("button")].filter((b) => b.textContent === "+");
    tap(me, pluses2.slice(0, 5).find((b) => !b.disabled)); await sleep(80);
    tap(me, pluses2[5]); await sleep(80);
    click(me, "Send the offer"); await sleep(200);
    check("an unanswered trade offer expires on its own",
      await wait(me, (x) => !H(x).includes("Waiting on") && H(x).includes("expired"), 12000));
  }
  if (!offered) check("a trade offer could be sent", false);
}

// ---- path invite links, live OG previews, and spectator mode ----
{
  const page = await (await fetch(BASE + "g/" + code)).text();
  check("the /g/CODE link previews the live game",
    page.includes(`og:title" content="Harbor · ${code}"`) && / is up\. |aboard/.test(page));

  const S = boot(BASE + "g/" + code); // fresh phone, all seats taken
  await wait(S, (x) => H(x).includes("pick your seat"));
  click(S, "Just watch this game");
  const watching = await wait(S, (x) => H(x).includes("<svg"), 5000);
  check("a spectator can watch without a seat",
    watching && H(S).includes("watching") && !H(S).includes("YOUR HAND") && !btn(S, "Roll the dice"));
}

// ---- an outdated client goes read-only instead of corrupting state ----
{
  const storage = {};
  for (let i = 0; i < A.localStorage.length; i++) { const k = A.localStorage.key(i); storage[k] = A.localStorage.getItem(k); }
  const OLD = boot(joinLink, storage, { HARBOR_APP_V: 1 }); // a phone running ancient code
  const warned = await wait(OLD, (x) => H(x).includes("newer Harbor"), 5000);
  check("an outdated phone sees the refresh banner", warned);
  check("an outdated phone reloads itself to catch up, once", OLD.__reloads === 1);
  // the same phone arriving fresh, with no seat: the seat screen used to
  // refuse every tap and offer no way to refresh
  const NEWBIE = boot(joinLink, null, { HARBOR_APP_V: 1 });
  await wait(NEWBIE, (x) => H(x).includes("pick your seat"), 5000);
  const bar = NEWBIE.document.querySelector('[title="outdated-bar"]');
  check("an outdated phone on the seat screen is told to refresh, with a button",
    !!bar && [...bar.querySelectorAll("button")].some((b) => b.textContent.trim() === "Refresh") && NEWBIE.__reloads === 1);
  const build = await (await fetch(BASE + "api/build")).json();
  const page = await fetch(BASE);
  const again = await fetch(BASE, { headers: { "If-None-Match": page.headers.get("etag") } });
  check("the server names its build and never lets the page go stale",
    build.v > 0 && page.headers.get("cache-control") === "no-cache" && again.status === 304);
  const fresh = boot(joinLink, storage);
  const clean = await wait(fresh, (x) => H(x).includes("<svg"), 5000);
  check("a current phone sees no version warning", clean && !H(fresh).includes("newer Harbor"));
}

// ---- roll history travels through the codec and shows hot/cold ----
{
  const lr = phones[1].document.querySelector('[title="turn-bar"] [title="last-rolls"]');
  check("the earlier rolls sit beside the dice, inside the dice bar", !!lr && lr.textContent.startsWith("LAST"));
  check("they keep to the four rolls before the current one", !!lr && lr.querySelectorAll("span").length === 4);
}
{
  click(phones[1], "Rolls");
  const opened = await wait(phones[1], (x) => H(x).includes("Hot and cold"));
  check("rolls sheet shows the hot and cold board", opened && / — \d+ so far/.test(H(phones[1])));
  check("rolls sheet counts each player's sevens", H(phones[1]).includes("Sevens rolled this game"));
  click(phones[1], "×");
  await sleep(150);
  // tapping an opponent's score card opens their public record
  const oppCard = phones[1].document.querySelector('[title^="What "]');
  tap(phones[1], oppCard);
  const peeked = await wait(phones[1], (x) => H(x).includes("points showing"));
  check("an opponent's card shows their played dev cards", peeked && H(phones[1]).includes("Dev cards played"));
  click(phones[1], "×");
  await sleep(120);
}

// ---- the server copy stays URL-blob sized ----
const stored = await (await fetch(BASE + "api/g/" + code)).json();
check("server state blob stays small", stored.blob.length > 0 && stored.blob.length < 2000);

// ---- a phone that reopens the invite link keeps its seat ----
{
  const storage = {};
  for (let i = 0; i < A.localStorage.length; i++) { const k = A.localStorage.key(i); storage[k] = A.localStorage.getItem(k); }
  const re = boot(joinLink, storage);
  const backIn = await wait(re, (x) => H(x).includes("<svg"));
  check("reopening the invite link restores your seat", backIn && H(re).includes("you're Ann") || H(re).includes("Your turn, Ann"));
}

// ---- your own card shows your full record, and renames sync ----
{
  const card = A.document.querySelector('[title="Your record"]');
  if (card) {
    tap(A, card);
    const peeked = await wait(A, (x) => H(x).includes("points ("));
    check("your own card shows your played cards and record",
      peeked && H(A).includes("Dev cards played") && H(A).includes("Knights on the table"));
    click(A, "Edit your name");
    await wait(A, (x) => !!x.document.querySelector("input"));
    setInput(A, A.document.querySelector("input"), "Annie");
    await sleep(80);
    click(A, "Save");
    check("rename syncs to the other phones", await wait(phones[1], (x) => H(x).includes("Annie")));
  } else {
    check("own player card opens your record", false);
  }
}

// ---- pick your house colour, even multicolour ----
{
  const w = phones[2];
  tap(w, w.document.querySelector('[title="Your record"]'));
  await wait(w, (x) => H(x).includes("Your house colour"));
  tap(w, w.document.querySelector('[title="colour-5"]'));
  check("a chosen colour syncs through the server", await waitState(code, (o) => o.co?.[2] === 5));
  // the in-flight guard drops a tap made during another apply — retap like a human
  let multiOk = false;
  for (let t = 0; t < 3 && !multiOk; t++) {
    tap(w, w.document.querySelector('[title="colour-99"]'));
    multiOk = await waitState(code, (o) => o.co?.[2] === 99, 2500);
  }
  check("multicolour lands in the game state", multiOk);
  click(w, "×");
  await sleep(150);
}

// ---- rejoining a claimed seat from a brand-new phone ----
{
  const G = boot(joinLink); // no seeded storage: a phone this game has never seen
  await wait(G, (x) => H(x).includes("pick your seat"));
  click(G, "Ben — taken · rejoin?");
  await sleep(80);
  click(G, "Yes, I'm Ben — rejoin");
  check("an unprotected seat can be rejoined from a new phone", await wait(G, (x) => H(x).includes("<svg")));
}

// ---- a secret word protects a seat from strangers ----
{
  // Annie sets a secret word on her seat (via her record sheet)
  tap(A, A.document.querySelector('[title="Your record"]'));
  await wait(A, (x) => H(x).includes("Edit your name"));
  click(A, "Edit your name");
  await wait(A, (x) => x.document.querySelectorAll("input").length === 2);
  setInput(A, A.document.querySelectorAll("input")[1], "harborqueen");
  await sleep(80);
  click(A, "Save");
  await sleep(400);

  const G = boot(joinLink);
  await wait(G, (x) => H(x).includes("pick your seat"));
  click(G, "Annie — taken · rejoin?");
  await wait(G, (x) => !!x.document.querySelector('input[placeholder="Secret word"]'));
  setInput(G, G.document.querySelector('input[placeholder="Secret word"]'), "wrongword");
  await sleep(80);
  click(G, "Yes, I'm Annie — rejoin");
  await sleep(300);
  check("the wrong secret word is rejected", !H(G).includes("<svg") && H(G).includes("secret word"));
  setInput(G, G.document.querySelector('input[placeholder="Secret word"]'), "HarborQueen  ");
  await sleep(80);
  click(G, "Yes, I'm Annie — rejoin");
  check("the right secret word rejoins the seat", await wait(G, (x) => H(x).includes("<svg")));
}

// ---- PWA surface: manifest, service worker, icons ----
{
  const man = await fetch(BASE + "manifest.webmanifest");
  const manOk = man.ok && (await man.json()).name === "Harbor";
  const sw = await fetch(BASE + "sw.js");
  const swOk = sw.ok && (await sw.text()).includes("notificationclick");
  const icon = await fetch(BASE + "icon-192.png");
  const iconBytes = new Uint8Array(await icon.arrayBuffer());
  const iconOk = icon.ok && iconBytes[0] === 0x89 && iconBytes[1] === 0x50; // PNG magic
  const touch = await fetch(BASE + "apple-touch-icon.png");
  check("manifest, sw.js and icons are served", manOk && swOk && iconOk && touch.ok);
}

// ---- push plumbing: key, subscribe, and a PUT that triggers a ping ----
{
  const key = await (await fetch(BASE + "api/push/key")).json();
  check("push key endpoint serves a VAPID key", typeof key.key === "string" && key.key.length > 20);
  const subRes = await fetch(BASE + "api/push/sub/" + code, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ seat: 1, sub: { endpoint: "https://127.0.0.1:9/dead", keys: { p256dh: "x", auth: "y" } } }),
  });
  check("push subscriptions are accepted", subRes.ok);
  // a turn-change PUT must succeed even though delivering to the dead endpoint fails
  const cur = await (await fetch(BASE + "api/g/" + code)).json();
  const put = await fetch(BASE + "api/g/" + code, {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ v: cur.v + 1, blob: cur.blob, meta: { by: 0, turn: 1, tn: 999, discard: [], winner: null } }),
  });
  await sleep(300);
  const alive = (await (await fetch(BASE + "health")).text()) === "ok";
  check("a failing push delivery never breaks the store", put.ok && alive);

  // ---- the duck: a manual poke, one per target per window ----
  const poke = async (to) => {
    const r = await fetch(BASE + "api/poke/" + code, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to, by: "Ann" }),
    });
    const t = await r.text();
    try { return JSON.parse(t); }
    catch { console.log("POKE DEBUG", r.status, BASE + "api/poke/" + code, t.slice(0, 120)); return { sent: [], cooled: [], nosub: false }; }
  };
  const g1 = await poke([1]);
  check("a duck flies to a subscribed player", g1.sent.length === 1 && !g1.nosub);
  const g2 = await poke([1]);
  check("a second duck inside the window is refused", g2.cooled.length === 1 && !g2.sent.length);
  const g3 = await poke([3]);
  check("a duck to an unsubscribed player reports nowhere to land", g3.nosub === true);

  // and the button shows on a phone that's waiting
  const sendBtn = (w, kind) => w.document.querySelector(`[title="send-${kind}"]`);
  const waiter = phones.find((w) => sendBtn(w, "duck"));
  check("a waiting phone offers to send a duck", !!waiter);
  if (waiter) {
    tap(waiter, sendBtn(waiter, "duck"));
    check("the duck button reports back", await wait(waiter, (x) => /duck|land/i.test(H(x)), 4000));
    check("the corner duck quacks on the sender's phone",
      await wait(waiter, (x) => H(x).includes("hb-quack"), 4000));
    check("the duck flaps its wings", H(waiter).includes("hb-flap"));
    // each phone picks its own messenger; the pick rides with the poke so
    // every island shows the sender's creature and its word
    await wait(waiter, (x) => !!x.document.querySelector('[title="pick-mascot"]'), 3000);
    tap(waiter, waiter.document.querySelector('[title="pick-mascot"]'));
    await wait(waiter, (x) => !!x.document.querySelector('[title="mascot-goat"]'));
    tap(waiter, waiter.document.querySelector('[title="mascot-goat"]'));
    await wait(waiter, (x) => !!x.document.querySelector('input[placeholder="BAAAH"]'), 3000);
    setInput(waiter, waiter.document.querySelector('input[placeholder="BAAAH"]'), "yallah");
    await sleep(80);
    click(waiter, "Save");
    check("a phone can pick its own messenger", await wait(waiter, (x) => !!sendBtn(x, "goat"), 3000));
    tap(waiter, sendBtn(waiter, "goat"));
    check("the goat and its word reach every island",
      await waitState(code, (o) => o.dk === "goat" && o.dw === "yallah", 4000)
      && await wait(phones.find((w) => w !== waiter), (x) => H(x).includes("YALLAH") && H(x).includes("🐐"), 4000));
    const bystander = phones.find((w) => w !== waiter);
    check("the corner duck quacks on every phone",
      await wait(bystander, (x) => H(x).includes("hb-quack"), 5000));

    // the photo messenger: jsdom has no canvas to shrink a picture, so one is
    // seeded straight into storage; it is picked in the sheet, uploaded once
    // through the chat-photo endpoint, and shown as a round picture everywhere
    const TINY_JPEG = "data:image/jpeg;base64," + Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
    waiter.localStorage.setItem("harbor-mascot-photo", TINY_JPEG);
    waiter.localStorage.setItem("harbor-mascot-photo-v", "7");
    tap(waiter, waiter.document.querySelector('[title="pick-mascot"]'));
    await wait(waiter, (x) => !!x.document.querySelector('button[title="mascot-photo"]'), 3000);
    check("a stored photo shows as a pickable tile", !!waiter.document.querySelector('button[title="mascot-photo"] img'));
    tap(waiter, waiter.document.querySelector('button[title="mascot-photo"]'));
    await sleep(80);
    click(waiter, "Save");
    check("the send button wears the photo", await wait(waiter, (x) => !!x.document.querySelector('[title="send-photo"] img'), 3000));
    tap(waiter, sendBtn(waiter, "photo"));
    let photoId = null;
    check("the photo uploads and its id rides in the blob",
      await waitState(code, (o) => { if (o.dk === "photo" && /^[a-z0-9]{10}$/.test(o.dph || "")) { photoId = o.dph; return true; } return false; }, 5000));
    check("the uploaded photo is served back", !!photoId && (await fetch(BASE + "api/photo/" + code + "/" + photoId)).ok);
    check("the photo circles every island as a round picture",
      !!photoId && await wait(bystander, (x) => !!x.document.querySelector(`img[title="mascot-photo"][src*="${photoId}"]`), 4000));
    check("the upload is remembered for the next send", waiter.localStorage.getItem("harbor-mascot-photo-id-" + code) === "7:" + photoId);
  }

  // ---- ship's chat ----
  {
    click(A, "Chat");
    await wait(A, (x) => H(x).includes("Ship's chat"));
    const box = [...A.document.querySelectorAll("input")].find((el) => el.placeholder.includes("whole table"));
    setInput(A, box, "ahoy the harbor");
    await sleep(80);
    // the chat Send is picked by title: the dice strip has its own Send;
    // retap if the in-flight guard swallowed it
    // NOTE: the push test above deliberately PUT a bumped v around a stale
    // blob — the divergence that once deadlocked every later write. Chat
    // landing here proves clients self-heal from it (server's v wins).
    let sentChat = false;
    for (let t = 0; t < 3 && !sentChat; t++) {
      tap(A, A.document.querySelector('[title="chat-send"]'));
      sentChat = await waitState(code, (o) => (o.cm || []).some(([, m]) => m === "ahoy the harbor"), 2500);
    }
    check("a chat message lands in the game state (post-divergence self-heal)", sentChat);
    click(A, "×");
    const badge = await wait(phones[2], (x) => !!x.document.querySelector('[title="chat-unread"]'), 4000);
    check("unopened phones show an unread count",
      badge && +phones[2].document.querySelector('[title="chat-unread"]').textContent >= 1);
    click(phones[1], "Chat");
    check("a chat message reaches the other phones",
      await wait(phones[1], (x) => H(x).includes("ahoy the harbor"), 5000));
    click(phones[1], "×");
  }
}

// ---- the photo album: uploads live outside the blob, burn on game over ----
{
  await fetch(BASE + "api/g/PHTO", {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ v: 1, blob: "utest" }),
  });
  const fakeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 7)]);
  const up = await (await fetch(BASE + "api/photo/PHTO", {
    method: "POST", headers: { "Content-Type": "image/jpeg" }, body: fakeJpeg,
  })).json();
  check("a chat photo uploads and gets an id", typeof up.id === "string" && up.id.length >= 6);
  const got = await fetch(BASE + "api/photo/PHTO/" + up.id);
  check("the photo serves back as a jpeg", got.ok && got.headers.get("content-type") === "image/jpeg");
  await fetch(BASE + "api/g/PHTO", {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ v: 2, blob: "utest", meta: { by: 0, turn: 0, tn: 1, discard: [], winner: 0 } }),
  });
  const gone = await fetch(BASE + "api/photo/PHTO/" + up.id);
  check("the album burns when the game ends", gone.status === 404);
}

// ---- the lobby: the app icon opens a list of your games ----
{
  const storage = {};
  for (let i = 0; i < A.localStorage.length; i++) { const k = A.localStorage.key(i); storage[k] = A.localStorage.getItem(k); }
  const L = boot(BASE, storage); // no hash: straight to the home screen
  const listed = await wait(L, (x) => H(x).includes("Your arenas") && H(x).includes(code));
  check("home screen lists the games this phone is in", listed);
  const row = [...L.document.querySelectorAll("button")].find((b) => b.textContent.includes(code));
  tap(L, row);
  check("tapping a lobby game opens its board", await wait(L, (x) => H(x).includes("<svg")));
  const back = L.document.querySelector('[title="All your games"]');
  if (back) { tap(L, back); }
  check("the header takes you back to the lobby", !!back && await wait(L, (x) => H(x).includes("Your arenas")));
}

// ---- the volume store alone revives games across restarts ----
{
  await sleep(600); // let the debounced persist flush
  srv.kill();
  await sleep(400);
  srv = spawnServer(dataA); // same data dir = same volume
  check("games survive a restart via the data file, no phone needed",
    await waitHealthy() && (await fetch(BASE + "api/g/" + code)).ok);
}

// ---- and with a wiped volume, any phone's backup still revives it ----
{
  srv.kill();
  await sleep(400);
  srv = spawnServer(dataB); // pristine data dir = lost volume
  // (no 404 assertion here: the still-open phones re-seed the game within
  // one poll tick of the empty server coming up, which is the point)
  check("a wiped server comes back healthy", await waitHealthy());
  const storage = {};
  for (let i = 0; i < A.localStorage.length; i++) { const k = A.localStorage.key(i); storage[k] = A.localStorage.getItem(k); }
  const R = boot(joinLink, storage);
  const revived = await wait(R, (x) => H(x).includes("<svg"), 6000);
  const back = await fetch(BASE + "api/g/" + code);
  check("a phone's backup revives the lost game", revived && back.ok);
}

// ---- a two-player game works end to end through setup ----
{
  const E = boot(BASE);
  await wait(E, (x) => !!x.document.querySelector('input[placeholder="Your name"]'));
  setInput(E, E.document.querySelector('input[placeholder="Your name"]'), "Uno");
  await sleep(80);
  click(E, "2");
  await sleep(80);
  await nudgeWin(E, "down", 2); // 10 → 8
  await sleep(80);
  click(E, "Friendly robber");
  await sleep(80);
  click(E, "Road-splitting towns");
  await sleep(80);
  click(E, "Create game");
  await wait(E, (x) => H(x).includes("aboard"));
  const code2 = (H(E).match(/Game ([A-Z0-9]{4})/) || [])[1];
  check("house rules show in the lobby", H(E).includes("First to 8") && H(E).includes("friendly robber") && H(E).includes("road-splitting towns"));

  const F = boot(BASE + "#g=" + code2);
  await wait(F, (x) => H(x).includes("pick your seat"));
  setInput(F, F.document.querySelector("input"), "Duo");
  await sleep(80);
  const open = [...F.document.querySelectorAll("button")].find((b) => b.textContent.includes("Take this seat") && !b.disabled);
  tap(F, open);
  await wait(F, (x) => H(x).includes("<svg"));
  await wait(E, (x) => H(x).includes("<svg"));
  check("two-player game auto-starts with two seats", (H(E).match(/·\s*\d+d/g) || []).length === 2);

  const pair = [E, F], order2 = [];
  for (let s = 0; s < 4; s++) {
    const w = await activePlacer(pair);
    if (!w) break;
    order2.push((H(w).match(/Your turn, ([A-Za-z]+)/) || [])[1]);
    const sp = spots(w); await place(w, sp[Math.floor(Math.random() * sp.length)]);
    await wait(w, (x) => roadPicks(x).length > 0);
    const rd = roadPicks(w); await place(w, rd[Math.floor(Math.random() * rd.length)]);
    await sleep(200);
  }
  check("two-player draft is a randomized snake",
    [...order2.slice(0, 2)].sort().join() === "Duo,Uno" &&
    order2.join() === [order2[0], order2[1], order2[1], order2[0]].join());
  check("two-player setup reaches the roll phase",
    await wait(E, () => pair.some((w) => btn(w, "Roll the dice")), 6000));
}

// ---- lobby management: kick, and start with fewer than asked ----
// ---- four invited, one shows up: trimming the empty seats must start the game ----
{
  const S = boot(BASE);
  await wait(S, (x) => !!x.document.querySelector('input[placeholder="Your name"]'));
  setInput(S, S.document.querySelector('input[placeholder="Your name"]'), "Quad");
  await sleep(80);
  click(S, "4"); await sleep(80);
  click(S, "Create game");
  await wait(S, (x) => H(x).includes("1 of 4 aboard"));
  const code4 = (H(S).match(/Game ([A-Z0-9]{4})/) || [])[1];
  const J = boot(BASE + "#g=" + code4);
  await wait(J, (x) => H(x).includes("pick your seat"));
  setInput(J, J.document.querySelector("input"), "Solo");
  await sleep(80);
  tap(J, [...J.document.querySelectorAll("button")].find((b) => b.textContent.includes("Take this seat") && !b.disabled));
  await wait(S, (x) => H(x).includes("2 of 4 aboard"));
  click(S, "Remove");
  await wait(S, (x) => H(x).includes("2 of 3 aboard"));
  click(S, "Remove");
  const off = await wait(S, (x) => H(x).includes("<svg"), 5000) && await wait(J, (x) => H(x).includes("<svg"), 5000);
  check("removing the last empty seat starts the game instead of stranding the lobby",
    off && (H(S).match(/·\s*\d+d/g) || []).length === 2);
}

{
  const G = boot(BASE);
  await wait(G, (x) => !!x.document.querySelector('input[placeholder="Your name"]'));
  setInput(G, G.document.querySelector('input[placeholder="Your name"]'), "Trio");
  await sleep(80);
  click(G, "3"); await sleep(80);
  click(G, "Create game");
  await wait(G, (x) => H(x).includes("1 of 3 aboard"));
  const code3 = (H(G).match(/Game ([A-Z0-9]{4})/) || [])[1];

  const Hh = boot(BASE + "#g=" + code3);
  await wait(Hh, (x) => H(x).includes("pick your seat"));
  setInput(Hh, Hh.document.querySelector("input"), "Halle");
  await sleep(80);
  tap(Hh, [...Hh.document.querySelectorAll("button")].find((b) => b.textContent.includes("Take this seat") && !b.disabled));
  await wait(Hh, (x) => H(x).includes("aboard"));
  check("joiner waits in the lobby until the game is full", H(Hh).includes("2 of 3 aboard"));

  await wait(G, (x) => H(x).includes("Halle"));
  click(G, "Kick");
  check("a kicked player is bounced back to the seat picker",
    await wait(Hh, (x) => H(x).includes("pick your seat"), 4000));

  // they take the seat again, then the host starts without the third
  setInput(Hh, Hh.document.querySelector("input"), "Halle");
  await sleep(80);
  tap(Hh, [...Hh.document.querySelectorAll("button")].find((b) => b.textContent.includes("Take this seat") && !b.disabled));
  await wait(G, (x) => H(x).includes("Halle"));
  click(G, "Start with 2");
  const started = await wait(G, (x) => H(x).includes("<svg"), 5000) && await wait(Hh, (x) => H(x).includes("<svg"), 5000);
  check("the host can start with fewer, dropping the empty seat", started && (H(G).match(/·\s*\d+d/g) || []).length === 2);

  // ---- toggle pills jump between live games without the lobby ----
  {
    const storage = {};
    for (let i = 0; i < A.localStorage.length; i++) { const k = A.localStorage.key(i); storage[k] = A.localStorage.getItem(k); }
    const kg = JSON.parse(storage["harbor-games"] || "[]");
    kg.unshift({ code: code3, t: Date.now() }); // this phone also knows the Trio game
    storage["harbor-games"] = JSON.stringify(kg);
    // pretend this phone holds the Trio seat whose turn it is, so the pill must pulse
    storage["harbor-seat-" + code3] = H(G).includes("Your turn,") ? "0" : "1";
    const T = boot(joinLink, storage);
    await wait(T, (x) => H(x).includes("<svg"), 6000);
    const pill = await wait(T, (x) => !!x.document.querySelector(`[title="switch-${code3}"]`), 5000);
    check("a toggle pill shows the other live game", pill);
    check("the pill pulses when that game is waiting on you",
      await wait(T, (x) => !!x.document.querySelector(`.hb-urgent[title="switch-${code3}"]`), 5000));
    if (pill) {
      tap(T, T.document.querySelector(`[title="switch-${code3}"]`));
      check("tapping the pill jumps straight into that game",
        await wait(T, (x) => H(x).includes(code3), 5000));
    }
  }
}

// ---- winning, then a one-tap rematch that keeps everyone seated ----
{
  // a victory target of 2 is reached by the two setup settlements, so the
  // first roll after setup ends the game — real games are always 10
  const WIN = { HARBOR_WIN_AT: 2 };
  const P = boot(BASE, null, WIN);
  await wait(P, (x) => !!x.document.querySelector('input[placeholder="Your name"]'));
  setInput(P, P.document.querySelector('input[placeholder="Your name"]'), "Win");
  await sleep(80);
  click(P, "2"); await sleep(80);
  click(P, "Create game");
  await wait(P, (x) => H(x).includes("aboard"));
  const codeW = (H(P).match(/Game ([A-Z0-9]{4})/) || [])[1];

  const Q = boot(BASE + "#g=" + codeW, null, WIN);
  await wait(Q, (x) => H(x).includes("pick your seat"));
  setInput(Q, Q.document.querySelector("input"), "Lose");
  await sleep(80);
  tap(Q, [...Q.document.querySelectorAll("button")].find((b) => b.textContent.includes("Take this seat") && !b.disabled));
  const pair = [P, Q];
  await Promise.all(pair.map((w) => wait(w, (x) => H(x).includes("<svg"), 6000)));

  // say something first, via the quick-emoji bar — the win must erase it.
  // (during setup: at First-to-2 the game is over the moment setup ends)
  {
    click(P, "Chat");
    await wait(P, (x) => H(x).includes("Ship's chat"));
    let quacked = false;
    for (let t = 0; t < 3 && !quacked; t++) {
      const eb = P.document.querySelector('[title="emoji-🦆"]');
      if (!eb) break;
      tap(P, eb);
      quacked = await waitState(codeW, (o) => (o.cm || []).some(([, m]) => m === "🦆"), 2500);
    }
    check("the quick-emoji bar sends a duck to the chat", quacked);

    // a chat message pings the rest of the crew (real pushes are https-only,
    // so the server logs every ping it would send — see HARBOR_PUSH_LOG)
    const sub = { endpoint: "https://127.0.0.1:9/dead", keys: { p256dh: "x", auth: "y" } };
    for (const seat of [0, 1]) await fetch(BASE + "api/push/sub/" + codeW, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ seat, sub }) });
    const chatPings = () => pushLog().filter((p) => p.code === codeW && p.kind === "chat");
    const before = (await decodeState(codeW)).cm.length;
    tap(P, P.document.querySelector('[title="emoji-🦆"]'));
    await waitState(codeW, (o) => (o.cm || []).length > before, 3000);
    for (let t = 0; t < 30 && !chatPings().length; t++) await sleep(100);
    const got = chatPings();
    check("a chat message is pushed to the other seat, not the sender",
      got.length === 1 && got[0].seat === 1 && got[0].body === "Win: 🦆");
    const before2 = (await decodeState(codeW)).cm.length;
    tap(P, P.document.querySelector('[title="emoji-🦆"]'));
    await waitState(codeW, (o) => (o.cm || []).length > before2, 3000);
    await sleep(400);
    check("one push per chat message, no repeats on later syncs", chatPings().length === 2);
    click(P, "×");
    await sleep(150);
    const strip = Q.document.querySelector('[title="chat-strip"]');
    check("the latest chat message shows under the board on the other phone",
      !!strip && strip.textContent.includes("🦆") && /CHAT \d/.test(strip.textContent));
    check("the log no longer takes a line under the board — it lives behind its button",
      !Q.document.querySelector('[title="log-strip"]') && !!btn(Q, "Log"));

    // send a creature in this game too, so the rematch check below has
    // something that must NOT follow the crew into the next island
    const sender = [P, Q].find((w) => w.document.querySelector('[title^="send-"]'));
    if (sender) tap(sender, sender.document.querySelector('[title^="send-"]'));
    check("a creature was sent in the game about to end", !!sender && await waitState(codeW, (o) => o.da > 0, 4000));
  }

  // name the arena in game one — it has to follow the crew into the rematch
  {
    click(P, "Log");
    await wait(P, (x) => !!btn(x, "Name this arena"));
    click(P, "Name this arena");
    await wait(P, (x) => !!x.document.querySelector('input[placeholder="Arena name"]'));
    setInput(P, P.document.querySelector('input[placeholder="Arena name"]'), "Duck Pond");
    await sleep(80);
    click(P, "Save");
    check("the arena can be named", await waitState(codeW, (o) => o.ar && o.ar[0] && o.ar[1] === "Duck Pond"));
    if (btn(P, "×")) click(P, "×");
    await sleep(150);
  }

  // setup
  for (let s = 0; s < 4; s++) {
    const w = await activePlacer(pair);
    if (!w) break;
    const sp = spots(w); await place(w, sp[Math.floor(Math.random() * sp.length)]);
    await wait(w, (x) => roadPicks(x).length > 0);
    const rd = roadPicks(w); await place(w, rd[Math.floor(Math.random() * rd.length)]);
    await sleep(200);
  }

  // with the target at 2, the two setup settlements already win it — the
  // first roll of the game ends it, no grinding required
  const roller = await (async () => {
    for (let i = 0; i < 60; i++) { const w = pair.find((x) => btn(x, "Roll the dice")); if (w) return w; await sleep(100); }
    return null;
  })();
  if (roller) { click(roller, "Roll the dice"); await sleep(400); }
  const won = (await Promise.all(pair.map((w) => wait(w, (x) => H(x).includes("WINS"), 6000)))).every(Boolean);
  check("a win ends the game on every phone", won);
  check("the chat is burned when someone wins", await waitState(codeW, (o) => (o.cm || []).length === 0));
  check("the turn banner gives way to a game-over bar on every phone",
    pair.every((w) => /Game over — (you|\w+) won/.test((w.document.querySelector('[title="over-bar"]') || {}).textContent || "")));
  for (let t = 0; t < 30 && !pushLog().some((p) => p.code === codeW && p.kind === "over"); t++) await sleep(100);
  check("the game-over push names the winner",
    pushLog().some((p) => p.code === codeW && p.kind === "over" && /Game over — (Win|Lose) won/.test(p.body)));

  if (won) {
    // both phones offer the rematch — the banner names the actual winner
    const winName = (H(pair[0]).match(/([A-Za-z]+) WINS/) || [])[1];
    const winnerW = winName === "WIN" ? P : Q;
    const otherW = winnerW === P ? Q : P;
    check("the winner is offered a rematch", !!btn(winnerW, "Rematch"));
    const winnerH = H(winnerW);
    const confettiOf = (h) => ((h.match(/>([WL])<\/span>/g) || []).map((m) => m[1]));
    const wConf = confettiOf(winnerH), lConf = confettiOf(H(otherW));
    check("the winner's phone rains Ws", wConf.length > 20 && wConf.every((c) => c === "W"));
    check("the loser's phone rains Ls", lConf.length > 20 && lConf.every((c) => c === "L"));
    click(winnerW, "Rematch");
    const moved = await wait(winnerW, (x) => H(x).includes("<svg") && !H(x).includes("WINS"), 8000);
    const newCode = (H(winnerW).match(/HARBOR · ([A-Z0-9]{4})/) || [])[1];
    check("the rematch starts a fresh game, already seated",
      moved && !!newCode && newCode !== codeW && !H(winnerW).includes("pick your seat"));

    check("the series leaderboard counts the win", /Series — 1 game in/.test(winnerH) && /★1|1<\/span>/.test(winnerH));

    const invited = await wait(otherW, (x) => H(x).includes("Join the rematch"), 8000);
    check("the other player is invited into the rematch", invited);
    click(otherW, "Join the rematch");
    const followed = await wait(otherW, (x) => H(x).includes("HARBOR · " + newCode), 8000);
    // the winner is whoever the random draft favoured — the follower is the other name
    const loserName = winName === "WIN" ? "Lose" : "Win";
    check("they land in the same new game with their seat kept",
      followed && !H(otherW).includes("pick your seat")
      && new RegExp(`you're ${loserName}|Your turn, ${loserName}`).test(H(otherW)));
    check("the rematch carries the series tally forward", H(otherW).includes("★1"));
    check("someone who watched the game end is not told again", !otherW.document.querySelector('[title="last-game"]'));

    // a phone that reaches the rematch any other way — a push, the home list,
    // a link — holds only the old game's token. It must still land in its
    // seat (this used to dump people on "pick your seat"), and be told how
    // the game it missed the end of turned out.
    {
      const X = boot(BASE + "#g=" + newCode, { ["harbor-tok-" + codeW]: otherW.localStorage.getItem("harbor-tok-" + codeW) });
      const inX = await wait(X, (x) => H(x).includes("<svg"), 8000);
      check("a phone that reaches the rematch by link keeps its seat",
        inX && !H(X).includes("pick your seat") && new RegExp(`you're ${loserName}|Your turn, ${loserName}`).test(H(X)));
      const card = () => X.document.querySelector('[title="last-game"]');
      check("it is told how the last game ended",
        !!card() && card().textContent.includes(`Game 1 is over — ${loserName === "Lose" ? "Win" : "Lose"} won it`));
      click(X, "Got it"); await sleep(150);
      check("the last-game card goes away once read", !card());
    }
    check("the arena's name sits in the game header",
      (otherW.document.querySelector('[title="arena-name"]') || {}).textContent?.includes("Duck Pond"));
    const remembered = (w) => JSON.parse(w.localStorage.getItem("harbor-games") || "[]").map((x) => x.code);
    check("the finished game drops off both phones' lists in favour of the rematch",
      [winnerW, otherW].every((w) => remembered(w).includes(newCode) && !remembered(w).includes(codeW)));
    click(otherW, "Log");
    await sleep(200);
    check("series stats show in the log sheet", /gained \d+ · stolen \d+ · sevens \d+/.test(H(otherW)));
    check("draft-order record tracks who won from which position",
      H(otherW).includes("Draft-order record") && /1st drafted: \d+ of 1 · 2nd drafted: \d+ of 1/.test(H(otherW)));
    click(otherW, "×");

    const oldS = await decodeState(codeW), newS = await decodeState(newCode);
    check("the arena id and name carry into the rematch",
      !!oldS.ar[0] && newS.ar[0] === oldS.ar[0] && newS.ar[1] === "Duck Pond");
    check("the finished game records its rules in the history",
      newS.hi.length === 1 && /^\d:\d\d:10:0$/.test(newS.hi[0]));
    check("the win tally is untouched by the arena fields", newS.ws.split(",").map(Number).reduce((a, b) => a + b, 0) === 1);
    // whatever was sent after someone in the old game stays there: the
    // rematch starts with no creature, word or picture on its island
    check("the messenger does not carry into the rematch",
      !!oldS.da && !newS.da && (newS.dt || []).length === 0 && newS.dk === "duck" && !newS.dw && !newS.dph);

    // house rules can change mid-game, from inside the game
    click(otherW, "Log");
    await wait(otherW, (x) => !!btn(x, "Change rules"));
    click(otherW, "Change rules");
    await wait(otherW, (x) => !!btn(x, "Save rules"));
    await nudgeWin(otherW, "up", 2); // 10 → 12
    click(otherW, "Road-splitting towns");
    await sleep(80);
    click(otherW, "Save rules");
    check("house rules can be changed mid-game",
      await waitState(newCode, (o) => o.ru[0] === 12 && o.ru[1] === 0 && o.ru[2] === 1));
    const ruled = await decodeState(newCode);
    check("a rules change is announced in the log",
      ruled.lg.some((m) => m.includes("first to 12")) && ruled.lg.some((m) => m.includes("road-splitting towns on")));
    check("a rules change leaves the tally and arena alone", ruled.ws === newS.ws && ruled.ar[1] === "Duck Pond");
    if (btn(otherW, "×")) click(otherW, "×");

    // seat 0 showing 10+ points on the board (five cities): targets of 8 and 10 must be
    // refused, or picking one would end the game on the spot
    {
      const used = new Set(ruled.b.filter((_, k) => k % 3 === 0));
      const extra = [];
      for (let v = 0; v < 54 && extra.length < 15; v++) if (!used.has(v)) extra.push(v, 0, 1);
      const tall = { ...ruled, c: "RULZ", q: 1, w: -1, b: [...ruled.b, ...extra] };
      const tblob = "z" + gzipSync(Buffer.from(JSON.stringify(tall))).toString("base64")
        .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      await fetch(BASE + "api/g/RULZ", { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ v: 1, blob: tblob }) });
      const R = boot(BASE + "#g=RULZ", { "harbor-seat-RULZ": "0" });
      await wait(R, (x) => !!btn(x, "Log"), 8000);
      click(R, "Log");
      await wait(R, (x) => !!btn(x, "Change rules"));
      click(R, "Change rules");
      await wait(R, (x) => !!btn(x, "Save rules"));
      const q = (t) => R.document.querySelector(`[title="${t}"]`);
      await nudgeWin(R, "down", 6); // as low as it will go
      const lowest = +q("win-target").textContent.replace(/\D/g, "");
      check("the target can't be lowered to one someone already shows on the board",
        lowest > 10 && lowest <= 12 && q("win-down").disabled && !q("win-up").disabled);
      await nudgeWin(R, "up", 12); // up to 21, from inside the game
      check("the target can be raised to 21 mid-game, and no further",
        q("win-target").textContent === "First to 21" && q("win-up").disabled);
      click(R, "Save rules");
      check("a 21-point target saves", await waitState("RULZ", (o) => o.ru[0] === 21, 4000));
    }

    // a blob from before arenas existed: no ar, two-part history entries.
    // It must open as it always did and keep its tally.
    const legacy = { ...newS, c: "LGCY", q: 1, hi: newS.hi.map((h) => h.split(":").slice(0, 2).join(":")) };
    delete legacy.ar;
    const lblob = "z" + gzipSync(Buffer.from(JSON.stringify(legacy))).toString("base64")
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const put = await fetch(BASE + "api/g/LGCY", { method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ v: 1, blob: lblob }) });
    const L = boot(BASE + "#g=LGCY", { "harbor-seat-LGCY": "0" }, WIN);
    const opened = await wait(L, (x) => H(x).includes("LGCY") && H(x).includes("<svg"), 8000);
    check("a pre-arena blob still opens", put.ok && opened);
    const lstate = await decodeState("LGCY");
    check("opening a pre-arena blob does not rewrite it", lstate.ar === undefined && lstate.ws === newS.ws && lstate.hi[0].split(":").length === 2);
    check("no trophy field rides along before anyone has won one", newS.tp === undefined);

    // game 3 of an arena is the Harvest Cup. Seat 0 won the game, but seat 1
    // gained more — the ★ and the 🏆 go to different people, and the trophy
    // has to survive into game 4.
    {
      const cupG = { ...newS, c: "CUPS", q: 1, gn: 3, w: 0, ph: 7, rm: "", st: [[3, 0, 0], [9, 0, 0]] };
      const cblob = "z" + gzipSync(Buffer.from(JSON.stringify(cupG))).toString("base64")
        .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      await fetch(BASE + "api/g/CUPS", { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ v: 1, blob: cblob }) });
      const K = boot(BASE + "#g=CUPS", { "harbor-seat-CUPS": "0" });
      await wait(K, (x) => H(x).includes("WINS"), 8000);
      const res = (K.document.querySelector('[title="cup-result"]') || {}).textContent || "";
      check("game 3 ends with the Harvest Cup going to the top gatherer, not the winner",
        res.includes("HARVEST CUP") && res.includes(cupG.n[1] + " takes the trophy") && res.includes("9 gained"));
      check("the end screen names the next cup",
        /Next cup: game 6, the Road Cup/.test((K.document.querySelector('[title="next-cup"]') || {}).textContent || ""));
      // the crew picks a different island for the next game: the arena, the
      // tally and the trophies carry over, the board and target change
      tap(K, K.document.querySelector('[title="map-shores"]'));
      await sleep(80);
      click(K, "Rematch");
      const nextCode = await (async () => {
        for (let i = 0; i < 80; i++) {
          const c = (H(K).match(/HARBOR · ([A-Z0-9]{4})/) || [])[1];
          if (c && c !== "CUPS" && !H(K).includes("WINS")) return c;
          await sleep(100);
        }
        return null;
      })();
      const g4 = nextCode ? await decodeState(nextCode) : null;
      check("the cup trophy carries into game 4, on the right seat",
        !!g4 && g4.gn === 4 && g4.tp?.[1]?.[0] === 1 && g4.tp?.[0]?.every((x) => x === 0));
      check("the cup is recorded in the history entry", !!g4 && /:0:1$/.test(g4.hi[g4.hi.length - 1]));
      check("the rematch is played on the island that was picked, to its own target",
        !!g4 && g4.mp === 1 && g4.ru[0] === 14 && g4.t.length === 37 && g4.ar[0] === cupG.ar[0]);
      check("the trophy shows on the player's tile in game 4", !!nextCode && H(K).includes("🏆1"));
      check("game 4 is not a cup game", !K.document.querySelector('[title="cup-chip"]'));

      // tapping a tile opens that player's record, cabinet included: seat 0
      // has none yet, seat 1 holds the Harvest Cup
      const tileOf = (i) => K.document.querySelectorAll('[title="Your record"], [title^="What "]')[i];
      tap(K, tileOf(1));
      await wait(K, (x) => !!x.document.querySelector('[title="trophy-cabinet-full"]'), 3000);
      const cab1 = (K.document.querySelector('[title="trophy-cabinet-full"]') || {}).textContent || "";
      check("another player's record shows their trophy cabinet", /trophy cabinet — 1 🏆/.test(cab1) && cab1.includes("×1"));
      // a cup in the cabinet can be tapped: the guide says what the cups are,
      // how this one is won and who holds it, and Back returns to the record
      tap(K, K.document.querySelector('[title="cup-tile-0"]'));
      await wait(K, (x) => !!x.document.querySelector('[title="cups-guide"]'), 3000);
      const guide = (K.document.querySelector('[title="cups-guide"]') || {}).textContent || "";
      check("tapping a cup explains the cups and how each is won",
        guide.includes("Every 3rd game") && guide.includes("Collect the most resource cards")
        && guide.includes("Play the most knight cards") && guide.includes("Held by " + cupG.n[1])
        && K.document.querySelectorAll('[title^="cup-info-"]').length === 6);
      click(K, "Back");
      await wait(K, (x) => !!x.document.querySelector('[title="trophy-cabinet-full"]'), 3000);
      check("the cup guide goes back to the record it was opened from",
        !!K.document.querySelector('[title="trophy-cabinet-full"]') && !K.document.querySelector('[title="cups-guide"]'));
      click(K, "×"); await sleep(150);
      tap(K, K.document.querySelector('[title="Your record"]'));
      await wait(K, (x) => !!x.document.querySelector('[title="colour-8"]'), 3000);
      check("your own record shows an empty cabinet",
        /Your trophy cabinet — 0 🏆/.test((K.document.querySelector('[title="trophy-cabinet-full"]') || {}).textContent || ""));

      // brown (and the other late colours) can be picked like any other
      tap(K, K.document.querySelector('[title="colour-8"]'));
      check("a house can be painted brown", !!nextCode && await waitState(nextCode, (o) => o.co[0] === 8, 4000));
      click(K, "×");
      check("the ★ tally still counts the game winner, not the cup winner",
        !!g4 && g4.ws.split(",").map(Number)[0] === Number(newS.ws.split(",")[0]) + 1);
    }

    // a newcomer joins an arena that already has a record. The rematch opens
    // one more seat at the END, waits in the lobby, and nobody's stars,
    // trophies or history move; the new player starts from zero.
    {
      const addG = { ...newS, c: "ADDP", q: 1, gn: 3, w: 0, ph: 7, rm: "", st: [[3, 0, 0], [9, 0, 0]] };
      const ablob = "z" + gzipSync(Buffer.from(JSON.stringify(addG))).toString("base64")
        .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      await fetch(BASE + "api/g/ADDP", { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ v: 1, blob: ablob }) });
      const A = boot(BASE + "#g=ADDP", { "harbor-seat-ADDP": "0" });
      await wait(A, (x) => H(x).includes("WINS"), 8000);
      const box = A.document.querySelector('[title="add-player"] input');
      check("the rematch card offers to add a player", !!box);
      if (box) tap(A, box);
      await sleep(80);
      click(A, "Rematch");
      const lobbied = await wait(A, (x) => H(x).includes("Game lobby — 2 of 3 aboard"), 8000);
      const addCode = (H(A).match(/game ([A-Z0-9]{4})/) || [])[1];
      const lob = addCode && addCode !== "ADDP" ? await decodeState(addCode) : null;
      check("a rematch with a new player waits in the lobby with one open seat",
        lobbied && !!lob && lob.n.length === 3 && lob.cl.join("") === "110" && lob.gn === 4);
      const wsOld = newS.ws.split(",").map(Number);
      check("the crew's stars, trophies and history are untouched, the newcomer starts at zero",
        !!lob && lob.ws === [wsOld[0] + 1, wsOld[1], 0].join(",")
        && lob.tp?.[1]?.[0] === 1 && lob.tp?.[2]?.every((x) => x === 0)
        && lob.hi.length === newS.hi.length + 1 && lob.ar[0] === addG.ar[0]);
      check("a seat with games on the record can't be kicked from the lobby", !btn(A, "Kick"));
      if (addCode) {
        const N = boot(BASE + "#g=" + addCode);
        await wait(N, (x) => H(x).includes("Take this seat"), 8000);
        const nameBox = N.document.querySelector("input");
        if (nameBox) setInput(N, nameBox, "Newbie");
        await sleep(80);
        tap(N, [...N.document.querySelectorAll("button")].find((b) => b.textContent.includes("Take this seat") && !b.disabled));
        const started = await waitState(addCode, (o) => o.cl.join("") === "111" && o.ph !== 8, 8000);
        const fin = await decodeState(addCode);
        check("the newcomer takes the open seat and the island starts",
          started && fin.n[2] === "Newbie" && fin.n[0] === addG.n[0] && fin.n[1] === addG.n[1]);
        const onA = await wait(A, (x) => H(x).includes("<svg") && H(x).includes("Newbie"), 8000);
        check("the crew's phone lands on the board with the newcomer aboard", onA && !H(A).includes("pick your seat"));
        click(A, "Log");
        await sleep(250);
        check("the arena record still opens with a player who missed the early games",
          H(A).includes("Draft-order record") && H(A).includes("–"));
        click(A, "×");
      }
    }
  }
}

// ---- New Shores: sea, ships, gold and the island bonus ----
{
  const DBG = { HARBOR_DEBUG: {} };
  const P = boot(BASE, null, DBG);
  await wait(P, (x) => !!x.document.querySelector('input[placeholder="Your name"]'));
  const maps = P.HARBOR_DEBUG.maps, geo = maps.shores.geo, cgeo = maps.classic.geo;
  const kindOf = (id) => geo.byId[id].kind;
  check("the classic frame is still 19 hexes, 54 corners, 72 edges",
    cgeo.hexes.length === 19 && cgeo.VIDX.length === 54 && cgeo.EIDX.length === 72);
  check("the New Shores frame is 37 hexes, 96 corners, 132 edges",
    geo.hexes.length === 37 && geo.VIDX.length === 96 && geo.EIDX.length === 132);
  check("no small island touches the main island or another island",
    geo.hexes.every((h) => kindOf(h.id) === "S" || geo.nb[h.id].every((n) => kindOf(n) === "S" || kindOf(n) === kindOf(h.id))));
  const portVerts = geo.portSpots.flatMap((sp) => sp.e.split("|"));
  check("New Shores has eight ports on the main shore, none sharing a corner",
    geo.portSpots.length === 8 && new Set(portVerts).size === 16 && portVerts.every((v) => geo.vertexLand[v] === "M"));

  setInput(P, P.document.querySelector('input[placeholder="Your name"]'), "Sea");
  await sleep(80);
  tap(P, P.document.querySelector('[title="map-shores"]'));
  await sleep(80);
  click(P, "2"); await sleep(80);
  click(P, "Create game");
  await wait(P, (x) => H(x).includes("aboard"));
  const codeS = (H(P).match(/Game ([A-Z0-9]{4})/) || [])[1];
  check("the lobby names the island and its target", /First to 14 · New Shores/.test(P.document.body.textContent));
  const Q = boot(BASE + "#g=" + codeS, null, DBG);
  await wait(Q, (x) => H(x).includes("pick your seat"));
  setInput(Q, Q.document.querySelector("input"), "Salt");
  await sleep(80);
  tap(Q, [...Q.document.querySelectorAll("button")].find((b) => b.textContent.includes("Take this seat") && !b.disabled));
  const pair = [P, Q];
  await Promise.all(pair.map((w) => wait(w, (x) => H(x).includes("<svg"), 6000)));

  // setup: towns only on the main island; beside a shore town the second
  // piece may be a ship
  let launched = 0;
  for (let st = 0; st < 4; st++) {
    const w = await activePlacer(pair);
    if (!w) break;
    const sp = spots(w); await place(w, sp[Math.floor(Math.random() * sp.length)]);
    await wait(w, (x) => roadPicks(x).length > 0);
    let done = false;
    for (const el of roadPicks(w)) {
      tap(w, el); await sleep(60);
      const ship = btn(w, "Launch the ship here");
      if (ship) { tap(w, ship); launched++; done = true; break; }
    }
    if (!done) { const rd = roadPicks(w); await place(w, rd[0]); }
    await sleep(250);
  }
  const s0 = await (async () => { await waitState(codeS, (o) => o.ph === 2, 5000); return decodeState(codeS); })();
  check("a New Shores game stores its map, sea and gold",
    s0.mp === 1 && s0.t.length === 37 && (s0.t.match(/6/g) || []).length === 16 && (s0.t.match(/7/g) || []).length === 2);
  check("setup towns all stand on the main island",
    s0.b.length === 12 && s0.b.filter((_, k) => k % 3 === 0).every((vi) => geo.vertexLand[geo.VIDX[vi]] === "M"));
  check("setup pieces are roads or ships, one per town", (s0.r.length + (s0.sh || []).length) / 2 === 4);
  console.log(`  (setup ships launched: ${launched})`);

  // mid-game, doctored: seat 0 holds a shore town with open water beside it,
  // a town on a small island, cards to spend, and it is their turn
  const put = async (c, o) => {
    const blob = "z" + gzipSync(Buffer.from(JSON.stringify(o))).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    return fetch(BASE + "api/g/" + c, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ v: o.q, blob }) });
  };
  const usedV = new Set(s0.b.filter((_, k) => k % 3 === 0).map((vi) => geo.VIDX[vi]));
  const far = (v) => !usedV.has(v) && geo.vertexEdges[v].every((e) => e.split("|").every((x) => !usedV.has(x)));
  const shoreV = geo.VIDX.find((v) => geo.vertexLand[v] === "M" && far(v) && geo.vertexEdges[v].some((e) => geo.edgeSea[e] && !geo.edgeLand[e]));
  const isleV = geo.VIDX.find((v) => geo.vertexLand[v] && geo.vertexLand[v] !== "M");
  const base = { ...s0, c: "SHIP", q: 1, ph: 3, tu: 0, tn: 5, h: [[5, 5, 5, 5, 5], [0, 0, 0, 0, 0]],
    b: [...s0.b, geo.vI[shoreV], 0, 0, geo.vI[isleV], 0, 0] };
  await put("SHIP", base);
  const tok0 = P.localStorage.getItem("harbor-tok-" + codeS);
  const R = boot(BASE + "#g=SHIP", { "harbor-tok-SHIP": tok0 }, DBG);
  await wait(R, (x) => !!x.document.querySelector('[title="quick-build"]'), 8000);
  const before = (base.sh || []).length;
  tap(R, R.document.querySelector('[title="quick-build"] [title="build-ship"]'));
  await wait(R, (x) => roadPicks(x).length > 0, 3000);
  const openWater = roadPicks(R).length;
  await place(R, roadPicks(R)[0]);
  check("a ship can be launched from a shore town", openWater > 0 && await waitState("SHIP", (o) => (o.sh || []).length === before + 2, 4000));
  const s1 = await decodeState("SHIP");
  check("a ship costs one wood and one wool", s1.h[0].join() === "5,4,4,5,5");
  check("a ship sits on water, never on an inland edge", geo.edgeSea[geo.EIDX[s1.sh[s1.sh.length - 2]]] === true);
  tap(R, R.document.querySelector('[title="Your record"]'));
  await wait(R, (x) => x.document.body.textContent.includes("Islands settled"), 3000);
  check("a town on a small island is worth 2 bonus points",
    /Islands settled1 · \+2 points/.test(R.document.body.textContent));
  click(R, "×"); await sleep(120);

  // gold: the turn waits while the owed player picks their own resources
  const gold = { ...s1, c: "GOLD", q: 1, ph: 9, pg: [0, 2] };
  await put("GOLD", gold);
  const G2 = boot(BASE + "#g=GOLD", { "harbor-tok-GOLD": tok0 }, DBG);
  await wait(G2, (x) => !!btn(x, "Pick 2"), 8000);
  click(G2, "Pick 2");
  await wait(G2, (x) => x.document.body.textContent.includes("Gold — choose 2"), 3000);
  const plus = () => [...G2.document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "+");
  tap(G2, plus()[4]); await sleep(60); tap(G2, plus()[4]); await sleep(60);
  check("you cannot pick more gold than you are owed", plus().every((b) => b.disabled));
  click(G2, "Take 2 ore");
  check("gold pays the resources its owner chose, then play resumes",
    await waitState("GOLD", (o) => o.ph === 3 && o.pg === undefined && o.h[0][4] === s1.h[0][4] + 2 && o.bk[4] === s1.bk[4] - 2, 4000));

  // the masters house rule: +2 for towns on two harbours, +2 for two towns
  // around the desert — open to everyone, and only when the rule is on
  {
    const desert = geo.hexes[s0.t.indexOf("5")];
    const extra = [geo.portSpots[0].e.split("|")[0], geo.portSpots[4].e.split("|")[0], desert.verts[0], desert.verts[2]];
    const b = [...s0.b, ...extra.flatMap((v) => [geo.vI[v], 0, 0])];
    const towns = new Set(b.filter((_, k) => k % 3 === 0).filter((_, k) => b[k * 3 + 1] === 0)).size;
    const shown = async (c, ru) => {
      await put(c, { ...s0, c, q: 1, ph: 3, tu: 0, tn: 5, b, ru });
      const W = boot(BASE + "#g=" + c, { ["harbor-tok-" + c]: tok0 }, DBG);
      await wait(W, (x) => !!x.document.querySelector('[title="Your record"]'), 8000);
      tap(W, W.document.querySelector('[title="Your record"]'));
      await wait(W, (x) => /\d+ points? \(/.test(x.document.body.textContent), 3000);
      return { pts: +(W.document.body.textContent.match(/(\d+) points? \(/) || [])[1], text: W.document.body.textContent };
    };
    const off = await shown("MSOF", [14, 0, 0]);
    const on = await shown("MSON", [14, 0, 0, 1]);
    check("with the masters rule off, harbours and desert towns score nothing extra", off.pts === towns && !off.text.includes("Harbormaster"));
    check("Harbormaster and Desert Master are worth 2 points each when the rule is on",
      on.pts === towns + 4 && /Harbormaster[2-9] of 2 harbours · \+2 points/.test(on.text) && /Desert Master\d of 2 desert towns · \+2 points/.test(on.text));
    if (on.pts !== towns + 4) console.log("  masters debug:", on.pts, towns, on.text.slice(0, 400));
    // Master of Resources: 2 of everything buys a point, once a turn
    {
      await put("MSBY", { ...s0, c: "MSBY", q: 1, ph: 3, tu: 0, tn: 5, b, ru: [21, 0, 0, 1], h: [[4, 4, 4, 4, 4], [0, 0, 0, 0, 0]] });
      const W = boot(BASE + "#g=MSBY", { "harbor-tok-MSBY": tok0 }, DBG);
      await wait(W, (x) => !!x.document.querySelector('[title="quick-build"]'), 8000);
      const q = (t) => W.document.querySelector(`[title="${t}"]`);
      const pt = () => q("build-point");
      check("the masters rule adds a point to the thumb rail", !!pt() && q("thumb-rail").contains(pt()));
      // one-handed play: what you can do pops up in a vertical rail beside the
      // board, above your hand; chat is not in it; it closes and comes back
      check("the rail stacks what you can build vertically beside the board",
        q("board-row").contains(q("thumb-rail")) && q("quick-build").style.flexDirection === "column"
        && !!q("build-dev") && !!q("build-city") && [...q("quick-build").querySelectorAll("button")].every((b) => !b.disabled)
        && H(W).indexOf('title="thumb-rail"') < H(W).indexOf("Your hand — "));
      check("chat is not in the rail — it is back in the header", !q("rail-chat") && !q("thumb-rail").textContent.includes("Chat") && !!btn(W, "Chat"));
      tap(W, q("rail-close")); await sleep(80);
      const shut = !q("thumb-rail") && !!q("rail-open");
      tap(W, q("rail-open")); await sleep(80);
      check("the rail can be closed, and a small tab brings it back", shut && !!q("thumb-rail") && !q("rail-open"));
      tap(W, pt());
      await wait(W, (x) => !!btn(x, "Make the sacrifice"), 3000);
      click(W, "Make the sacrifice");
      check("2 of every resource buys a point",
        await waitState("MSBY", (o) => o.vb && o.vb[0] === 1 && o.h[0].join() === "2,2,2,2,2" && o.bk.every((n, k) => n === s0.bk[k] + 2), 4000));
      await sleep(200);
      tap(W, pt());
      await wait(W, (x) => !!btn(x, "Make the sacrifice"), 3000);
      click(W, "Make the sacrifice");
      check("a second sacrifice in the same turn is allowed while the cards last",
        await waitState("MSBY", (o) => o.vb[0] === 2 && o.h[0].join() === "0,0,0,0,0", 4000));
      await sleep(200);
      check("no cards, no sacrifice — and with nothing left to do the rail is gone", !pt() && !q("thumb-rail") && !q("rail-open"));
      tap(W, W.document.querySelector('[title="Your record"]'));
      await wait(W, (x) => /\d+ points? \(/.test(x.document.body.textContent), 3000);
      check("a bought point shows on the score",
        +(W.document.body.textContent.match(/(\d+) points? \(/) || [])[1] === towns + 6 && W.document.body.textContent.includes("Sacrifices to the Catan Lords2 · +2 points"));
      const Fresh = boot(BASE);
      await wait(Fresh, (x) => !!x.document.querySelector('input[placeholder="Your name"]'));
      await nudgeWin(Fresh, "up", 11); // 10 → 21
      check("first to 21 can be dialled on the create screen, and switches the masters on",
        Fresh.document.querySelector('[title="win-target"]').textContent === "First to 21"
        && Fresh.document.querySelector('[title="rule-masters"]').textContent.includes("— on")
        && (await decodeState("MSBY")).ru[0] === 21);
    }
    // the development deck: when the last card is bought a fresh deck appears,
    // and nobody's cards go anywhere
    {
      const held = [[[0, 1, 1], [1, 1, 0]], []]; // seat 0: a played knight and a held point card
      await put("DECK", { ...s0, c: "DECK", q: 1, ph: 3, tu: 0, tn: 5, dd: "3", dh: held, h: [[0, 0, 1, 1, 1], [0, 0, 0, 0, 0]] });
      const W = boot(BASE + "#g=DECK", { "harbor-tok-DECK": tok0 }, DBG);
      await wait(W, (x) => !!x.document.querySelector('[title="quick-build"]'), 8000);
      tap(W, W.document.querySelector('[title="quick-build"] [title="build-dev"]'));
      check("buying the last development card brings out a fresh deck of 25",
        await waitState("DECK", (o) => o.dd.length === 25 && o.dh[0].length === 3 && o.dh[0][2][0] === 3, 4000));
      const after = await decodeState("DECK");
      check("nobody's cards are touched when the new deck appears",
        JSON.stringify(after.dh[0].slice(0, 2)) === JSON.stringify(held[0]) && after.lg.some((m) => m.includes("fresh deck")));
      check("the fresh deck is a full one", [14, 5, 2, 2, 2].every((n, k) => (after.dd.match(new RegExp(String(k), "g")) || []).length === n));
    }
    // development cards have their own symbols under the hand, and a knight
    // that can be played before the roll is flagged right beside the dice
    {
      await put("KNGT", { ...s0, c: "KNGT", q: 1, ph: 2, tu: 0, tn: 5, dh: [[[0, 1, 0], [1, 1, 0], [3, 1, 0]], []] });
      const W = boot(BASE + "#g=KNGT", { "harbor-tok-KNGT": tok0 }, DBG);
      await wait(W, (x) => !!x.document.querySelector('[title="knight-first"]'), 8000);
      const q = (t) => W.document.querySelector(`[title="${t}"]`);
      check("each development card in hand shows its own symbol",
        ["dev-knight", "dev-vp", "dev-plenty"].every((t) => q(t) && q(t).querySelector("svg")) && !q("dev-road"));
      check("a card that can be played right now pops up in the thumb rail — the others stay under the hand",
        !!q("thumb-rail") && q("thumb-rail").contains(q("rail-dev-knight")) && q("rail-dev-knight").className === "hb-urgent"
        && !q("rail-dev-plenty") && !q("rail-dev-vp"));
      check("before the roll only the knight is lit, next to the dice",
        !!q("knight-first") && q("dev-knight").className === "hb-urgent" && q("dev-plenty").className !== "hb-urgent");
      tap(W, q("dev-plenty"));
      await wait(W, (x) => !!x.document.querySelector('[title="dev-card-sheet"]'), 3000);
      check("a card that can't be played yet says why", W.document.body.textContent.includes("only a knight can be played before the dice"));
      click(W, "×"); await sleep(150);
      check("every tile shows what that player has gained", W.document.querySelectorAll('[title="gained-line"]').length === 2
        && /^\+\d+ gained$/.test(q("gained-line").textContent));
      // one tap on the reminder plays the knight — no trip down to the card list
      tap(W, q("knight-first"));
      check("the knight can be played before rolling from that prompt",
        await waitState("KNGT", (o) => o.ph === 5 && o.dh[0][0][2] === 1, 4000));
    }
    check("the masters rule survives the round trip", (await decodeState("MSON")).ru[3] === 1 && (await decodeState("MSOF")).ru.length === 3);
  }

  // the robber may go to any land, small islands included — never open water
  const rob = { ...s1, c: "ROBB", q: 1, ph: 5 };
  await put("ROBB", rob);
  const R2 = boot(BASE + "#g=ROBB", { "harbor-tok-ROBB": tok0 }, DBG);
  await wait(R2, (x) => x.document.body.textContent.includes("Tap a hex to move the robber"), 8000);
  const targets = [...R2.document.querySelectorAll("polygon")].filter((pg) => pg.style.cursor === "pointer").length;
  check("the robber can be sent to any land hex but not to sea", targets === 37 - 16 - 1);
}

srv.kill();
console.log(`\nsetup steps ${order.length} · turns passed ${passes} · sevens ${sevens} · discards ${discards} · robber moves ${robbers} · blob ${stored.blob.length} chars`);
console.log(failures ? `\n${failures} FAILED` : "\nall checks passed");
process.exit(failures ? 1 : 0);
