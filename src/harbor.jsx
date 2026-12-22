import React, { useState, useEffect, useMemo, useRef } from "react";

/* ============================================================
   HARBOR — an untimed, play-by-turn settlers game for 4 friends
   Everyone opens the same link. State lives in shared storage.
   ============================================================ */

const RES = ["brick", "lumber", "wool", "grain", "ore"];
const RES_LABEL = { brick: "Brick", lumber: "Wood", wool: "Bas", grain: "Wheat", ore: "Ore" };
const RES_ICON = { brick: "🧱", lumber: "🪵", wool: "🐑", grain: "🌾", ore: "🪨" };
const TERRAIN_ICON = { hills: "🧱", forest: "🌲", pasture: "🐑", fields: "🌾", mountains: "🪨", desert: "🏜️", gold: "💰" };
const TERRAIN_RES = {
  hills: "brick", forest: "lumber", pasture: "wool",
  fields: "grain", mountains: "ore", desert: null,
  gold: null, sea: null, // gold pays whatever its neighbours choose — see distribute()
};
const HEX_FILL = {
  hills: "#a8563a", forest: "#2e5a3b", pasture: "#8fae57",
  fields: "#d7a83a", mountains: "#69727e", desert: "#cdbb8d",
  gold: "#f3d65c", sea: "rgba(86,160,190,.07)",
};
const RES_COLOR = {
  brick: "#a8563a", lumber: "#2e5a3b", wool: "#8fae57",
  grain: "#d7a83a", ore: "#69727e",
};
const PC = [
  { name: "Red", hex: "#c2412d" },
  { name: "Blue", hex: "#3b7fb0" },
  { name: "Orange", hex: "#dd8a2a" },
  { name: "Bone", hex: "#e9e4d6" },
  { name: "Jade", hex: "#4f9d78" },
  { name: "Violet", hex: "#8e6bb5" },
  { name: "Teal", hex: "#3aa8a0" },
  { name: "Rose", hex: "#c96b8e" },
  /* appended only — a seat's colour travels as its index */
  { name: "Brown", hex: "#7b4a26" },
  { name: "Pink", hex: "#e45aa8" },
  { name: "Sky", hex: "#7cc4ea" },
];
/* the multicolour set: every piece a different colour, chosen by piece id */
const MULTI = 99;
const MULTI_SET = ["#c94f38", "#3c78b4", "#e0a437", "#69a05a", "#8e6bb5", "#3aa8a0"];
const swatchBg = (c) =>
  c === MULTI ? "linear-gradient(135deg,#c94f38,#e0a437,#69a05a,#3c78b4,#8e6bb5)" : (PC[c] || PC[0]).hex;
/* the rainbow colour paints each piece with a real rainbow: every piece gets
   its own gradient, laid along the road or across the house (see RainbowDef) */
const RAINBOW = ["#c94f38", "#e0a437", "#69a05a", "#3c78b4", "#8e6bb5"];
const pieceFill = (c, id) => (c === MULTI ? `url(#rb-${id})` : (PC[c] || PC[0]).hex);
const C = {
  sea: "#0e2a35", seaDeep: "#071c25", ink: "#061419",
  parch: "#efe6d2", parchDim: "#bfb69f", line: "#1e4a5a",
  gold: "#e0a437", rust: "#c05a3f", panel: "#0c2129",
};

const COST = {
  road: { brick: 1, lumber: 1 },
  settlement: { brick: 1, lumber: 1, wool: 1, grain: 1 },
  city: { grain: 2, ore: 3 },
  dev: { wool: 1, grain: 1, ore: 1 },
  ship: { lumber: 1, wool: 1 },
  point: { brick: 2, lumber: 2, wool: 2, grain: 2, ore: 2 }, // a sacrifice to the Catan Lords
};
const LIMIT = { road: 15, settlement: 5, city: 4, ship: 15 };
const SIZE = 10;
const HW = Math.sqrt(3) * SIZE;

/* ---------- small utils ---------- */
const clone = (o) => JSON.parse(JSON.stringify(o));
const shuffle = (a) => {
  const r = a.slice();
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
};
const emptyHand = () => ({ brick: 0, lumber: 0, wool: 0, grain: 0, ore: 0 });
const handTotal = (h) => RES.reduce((s, r) => s + (h[r] || 0), 0);
const pips = (n) => 6 - Math.abs(7 - n);
const snap = (n) => { const v = Math.round(n * 10) / 10; return (Object.is(v, -0) ? 0 : v).toFixed(1); };
const vid = (x, y) => `${snap(x)}:${snap(y)}`;
const eid = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const ends = (e) => e.split("|");

/* ---------- board generation ---------- */
function hexCorners(cx, cy) {
  const out = [];
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i - 90);
    out.push([cx + SIZE * Math.cos(a), cy + SIZE * Math.sin(a)]);
  }
  return out;
}

/* ---------- maps ----------
   A map is a fixed frame of hexes and which of them are sea. Its geometry is
   built once at module load from fixed math and never serialised; a game
   names its map (g.map, absent = classic) and every lookup goes through
   geoOf(g). `kinds` is one letter per hex, row by row: M main island, S sea,
   anything else a small island (settling one is worth bonus points). */
function buildGeometry(rows, kinds, classicPorts) {
  const mid = (rows.length - 1) / 2;
  const hexes = [];
  rows.forEach((n, r) => {
    const y = (r - mid) * 1.5 * SIZE;
    const x0 = (-(n - 1) / 2) * HW;
    for (let i = 0; i < n; i++) {
      hexes.push({ id: `h${hexes.length}`, cx: x0 + i * HW, cy: y, corners: [], verts: [],
        kind: kinds ? kinds[hexes.length] : "M" });
    }
  });
  const byId = Object.fromEntries(hexes.map((h) => [h.id, h]));

  const vertexHexes = {};
  const vertexPos = {};
  const edgeHexes = {};

  hexes.forEach((h) => {
    const cs = hexCorners(h.cx, h.cy);
    h.corners = cs;
    h.verts = cs.map(([x, y]) => {
      const id = vid(x, y);
      vertexPos[id] = { x, y };
      (vertexHexes[id] = vertexHexes[id] || []).push(h.id);
      return id;
    });
    for (let i = 0; i < 6; i++) {
      const e = eid(h.verts[i], h.verts[(i + 1) % 6]);
      (edgeHexes[e] = edgeHexes[e] || []).push(h.id);
    }
  });

  const vertexEdges = {};
  Object.keys(edgeHexes).forEach((e) => {
    const [a, b] = ends(e);
    (vertexEdges[a] = vertexEdges[a] || []).push(e);
    (vertexEdges[b] = vertexEdges[b] || []).push(e);
  });

  /* which landmass a corner stands on (undefined = open water). Landmasses
     never touch, so a corner has at most one. */
  const vertexLand = {};
  Object.keys(vertexHexes).forEach((v) => {
    const land = vertexHexes[v].map((id) => byId[id].kind).find((k) => k !== "S");
    if (land) vertexLand[v] = land;
  });
  /* a road needs land beside it; a ship needs water — the edge of the frame
     counts as water, so a coast edge takes either */
  const edgeLand = {}, edgeSea = {};
  Object.keys(edgeHexes).forEach((e) => {
    const ks = edgeHexes[e].map((id) => byId[id].kind);
    edgeLand[e] = ks.some((k) => k !== "S");
    edgeSea[e] = ks.length === 1 || ks.includes("S");
  });

  const mids = (e) => {
    const [a, b] = ends(e);
    return { mx: (vertexPos[a].x + vertexPos[b].x) / 2, my: (vertexPos[a].y + vertexPos[b].y) / 2 };
  };
  // the frame's outer edges, ordered around the ring
  const coast = Object.keys(edgeHexes)
    .filter((e) => edgeHexes[e].length === 1)
    .map((e) => { const m = mids(e); return { e, ang: Math.atan2(m.my, m.mx), ...m }; })
    .sort((p, q) => p.ang - q.ang);

  /* where the ports sit: fixed spots, only their types are shuffled */
  let portSpots;
  if (classicPorts) {
    portSpots = classicPorts.map((s) => {
      const c = coast[s % coast.length];
      const len = Math.hypot(c.mx, c.my) || 1;
      return { e: c.e, mx: c.mx, my: c.my, px: c.mx + (c.mx / len) * 6.2, py: c.my + (c.my / len) * 6.2 };
    });
  } else {
    // eight spots spread around the main island's shore, each facing out to sea
    const main = hexes.filter((h) => h.kind === "M");
    const ox = main.reduce((t, h) => t + h.cx, 0) / main.length, oy = main.reduce((t, h) => t + h.cy, 0) / main.length;
    const shore = Object.keys(edgeHexes)
      .filter((e) => edgeHexes[e].filter((id) => byId[id].kind === "M").length === 1 && edgeHexes[e].every((id) => "MS".includes(byId[id].kind)))
      .map((e) => { const m = mids(e); return { e, ang: Math.atan2(m.my - oy, m.mx - ox), ...m }; })
      .sort((p, q) => p.ang - q.ang);
    portSpots = Array.from({ length: 8 }, (_, i) => {
      const c = shore[Math.round((i * shore.length) / 8) % shore.length];
      const h = byId[edgeHexes[c.e].find((id) => byId[id].kind === "M")];
      const len = Math.hypot(c.mx - h.cx, c.my - h.cy) || 1;
      return { e: c.e, mx: c.mx, my: c.my, px: c.mx + ((c.mx - h.cx) / len) * 6.2, py: c.my + ((c.my - h.cy) / len) * 6.2 };
    });
  }

  const nb = {};
  hexes.forEach((a) => {
    nb[a.id] = hexes.filter((b) => a.id !== b.id && a.verts.filter((v) => b.verts.includes(v)).length === 2).map((b) => b.id);
  });

  /* codec indices: pieces travel as positions in these sorted lists */
  const VIDX = Object.keys(vertexPos).sort();
  const EIDX = Object.keys(edgeHexes).sort();
  const vI = Object.fromEntries(VIDX.map((v, i) => [v, i]));
  const eI = Object.fromEntries(EIDX.map((e, i) => [e, i]));
  const hI = Object.fromEntries(hexes.map((h, i) => [h.id, i]));

  const xs = VIDX.map((v) => vertexPos[v].x), ys = VIDX.map((v) => vertexPos[v].y);
  const pad = 11; // room for the port discs outside the frame
  const box = [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) - Math.min(...xs) + 2 * pad, Math.max(...ys) - Math.min(...ys) + 2 * pad];

  return { hexes, byId, vertexPos, vertexHexes, vertexEdges, edgeHexes, vertexLand, edgeLand, edgeSea,
    coast, portSpots, nb, VIDX, EIDX, vI, eI, hI, box };
}

const rep = (n, x) => Array(n).fill(x);
const MAPS = {
  classic: {
    name: "Classic", blurb: "The one island you know.", win: 10, ships: false,
    geo: buildGeometry([3, 4, 5, 4, 3], null, [0, 3, 7, 10, 13, 17, 20, 23, 27]),
    box: [-58, -54, 116, 108], // the hand-tuned frame the classic board has always had
    main: [...rep(4, "forest"), ...rep(4, "pasture"), ...rep(4, "fields"), ...rep(3, "hills"), ...rep(3, "mountains"), "desert"],
    mainNums: [2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 10, 11, 11, 12],
    isle: [], isleNums: [],
    ports: ["any", "any", "any", "any", "brick", "lumber", "wool", "grain", "ore"],
  },
  /* in the spirit of Seafarers' "Heading for New Shores": a main island to
     start on, three small ones across the water, gold on the far shores */
  shores: {
    name: "New Shores", blurb: "Ships, gold, and three islands across the water. First to 14.", win: 14, ships: true,
    geo: buildGeometry([4, 5, 6, 7, 6, 5, 4], "MMSA" + "MMMSA" + "MMMMSS" + "SMMMSSB" + "SMMSSB" + "SSSCS" + "SCCS"),
    main: [...rep(3, "forest"), ...rep(3, "pasture"), ...rep(3, "fields"), ...rep(2, "hills"), ...rep(2, "mountains"), "desert"],
    mainNums: [2, 3, 3, 4, 5, 5, 6, 8, 9, 10, 10, 11, 12],
    isle: ["gold", "gold", "hills", "mountains", "forest", "pasture", "fields"],
    isleNums: [3, 4, 5, 6, 8, 9, 11],
    ports: ["any", "any", "any", "brick", "lumber", "wool", "grain", "ore"],
  },
};
/* codec index of a map — append only, these are baked into live blobs */
const MAP_LIST = ["classic", "shores"];
const mapOf = (g) => MAPS[g && g.map] || MAPS.classic;
const geoOf = (g) => mapOf(g).geo;
if (typeof window !== "undefined" && window.HARBOR_DEBUG) window.HARBOR_DEBUG.maps = MAPS; // smoke test only

const layPorts = (geo, types) => geo.portSpots.map((s, i) => {
  const [a, b] = ends(s.e);
  return { type: types[i], edge: s.e, verts: [a, b], mx: s.mx, my: s.my, px: s.px, py: s.py };
});

function makeBoard(mapId) {
  const M = MAPS[mapId] || MAPS.classic, geo = M.geo;
  let hexes = null;
  for (let attempt = 0; attempt < 800; attempt++) {
    const main = shuffle(M.main), isle = shuffle(M.isle);
    const mainNums = shuffle(M.mainNums), isleNums = shuffle(M.isleNums);
    const cand = geo.hexes.map((h) => {
      const terrain = h.kind === "S" ? "sea" : h.kind === "M" ? main.pop() : isle.pop();
      const number = terrain === "sea" || terrain === "desert" ? null : h.kind === "M" ? mainNums.pop() : isleNums.pop();
      return { id: h.id, cx: h.cx, cy: h.cy, verts: h.verts, terrain, number };
    });
    const byId = Object.fromEntries(cand.map((h) => [h.id, h]));
    const bad = cand.some((h) =>
      geo.nb[h.id].some((n) => {
        const o = byId[n];
        if (!h.number || !o.number) return false;
        const red = (x) => x === 6 || x === 8;
        return (red(h.number) && red(o.number)) || h.number === o.number;
      })
    );
    if (!bad) { hexes = cand; break; }
    if (attempt === 799) hexes = cand;
  }

  return {
    hexes,
    ports: layPorts(geo, shuffle(M.ports)),
    robber: hexes.find((h) => h.terrain === "desert").id,
  };
}

/* ---------- board lookups ---------- */
const hexById = (board, id) => board.hexes.find((h) => h.id === id);
const vertexHexIds = (g, v) => geoOf(g).vertexHexes[v] || [];
const vertexNeighborVerts = (g, v) =>
  (geoOf(g).vertexEdges[v] || []).map((e) => { const [a, b] = ends(e); return a === v ? b : a; });

/* ---------- placement legality ---------- */
function canPlaceSettlement(g, v, p, setup) {
  const geo = geoOf(g);
  if (g.buildings[v]) return false;
  /* towns stand on land; the first two go on the main island */
  if (!geo.vertexLand[v] || (setup && geo.vertexLand[v] !== "M")) return false;
  if (vertexNeighborVerts(g, v).some((n) => g.buildings[n])) return false;
  /* house rule (off when rules.classic): no towns mid-run of a single
     colour's road — a corner where two or more roads meet is only buildable
     when different colours contest it. Classic Catan allows it, which is how
     you cut an opponent's longest road. (Player 0 is falsy: compare against
     undefined, never truthiness.) */
  if (!g.rules?.classic) {
    const roadOwners = (geo.vertexEdges[v] || []).filter((e) => g.roads[e] !== undefined).map((e) => g.roads[e]);
    if (roadOwners.length >= 2 && new Set(roadOwners).size === 1) return false;
  }
  if (setup) return true;
  return (geo.vertexEdges[v] || []).some((e) => g.roads[e] === p || shipAt(g, e) === p);
}
/* ships live in their own table so an old blob simply has none; an edge
   holds a road or a ship, never both. (Owner 0 is falsy — compare to undefined.) */
/* a seat the game is waiting on besides the player whose turn it is */
const owes = (g, p) => (g.pendingDiscard[p] || 0) > 0 || ((g.pendingGold || {})[p] || 0) > 0;
const shipAt = (g, e) => (g.ships ? g.ships[e] : undefined);
const edgeTaken = (g, e) => g.roads[e] !== undefined || shipAt(g, e) !== undefined;
/* A road or ship joins your own town, or more of its own kind — a road never
   continues straight out of a ship or the other way round; that junction
   needs a town. `lines` is the table of the kind being built. */
function canPlaceEdge(g, e, p, restrictVertex, lines) {
  if (edgeTaken(g, e)) return false;
  const [a, b] = ends(e);
  if (restrictVertex) return a === restrictVertex || b === restrictVertex;
  const touches = (v) => {
    const b2 = g.buildings[v];
    if (b2 && b2.owner === p) return true;
    if (b2 && b2.owner !== p) return false; // can't build through an opponent's town
    return (geoOf(g).vertexEdges[v] || []).some((x) => lines[x] === p);
  };
  return touches(a) || touches(b);
}
const canPlaceRoad = (g, e, p, restrictVertex) =>
  geoOf(g).edgeLand[e] && canPlaceEdge(g, e, p, restrictVertex, g.roads);
const canPlaceShip = (g, e, p, restrictVertex) =>
  mapOf(g).ships && geoOf(g).edgeSea[e] && canPlaceEdge(g, e, p, restrictVertex, g.ships || {});
const legalSettlements = (g, p, setup) =>
  Object.keys(geoOf(g).vertexPos).filter((v) => canPlaceSettlement(g, v, p, setup));
const legalCities = (g, p) =>
  Object.keys(g.buildings).filter((v) => g.buildings[v].owner === p && g.buildings[v].type === "settlement");
const legalRoads = (g, p, restrictVertex) =>
  Object.keys(geoOf(g).edgeHexes).filter((e) => canPlaceRoad(g, e, p, restrictVertex));
const legalShips = (g, p, restrictVertex) =>
  (mapOf(g).ships ? Object.keys(geoOf(g).edgeHexes).filter((e) => canPlaceShip(g, e, p, restrictVertex)) : []);

/* ---------- economy ---------- */
const canAfford = (hand, cost) => Object.keys(cost).every((r) => (hand[r] || 0) >= cost[r]);
const pay = (hand, cost) => { Object.keys(cost).forEach((r) => (hand[r] -= cost[r])); };
const countOwned = (g, p, type) =>
  type === "road"
    ? Object.values(g.roads).filter((o) => o === p).length
    : type === "ship"
    ? Object.values(g.ships || {}).filter((o) => o === p).length
    : Object.values(g.buildings).filter((b) => b.owner === p && b.type === type).length;

function portsFor(g, p) {
  const owned = Object.keys(g.buildings).filter((v) => g.buildings[v].owner === p);
  const out = new Set();
  g.board.ports.forEach((pt) => { if (pt.verts.some((v) => owned.includes(v))) out.add(pt.type); });
  return out;
}
function tradeRate(g, p, res) {
  const ports = portsFor(g, p);
  if (ports.has(res)) return 2;
  if (ports.has("any")) return 3;
  return 4;
}

/* ---------- longest road ----------
   With ships it is the longest trade route: roads and ships count together,
   but the route only passes from one kind to the other through your own town. */
function longestRoadFor(g, p) {
  const kind = {}; // edge -> "r" | "s"
  Object.keys(g.roads).forEach((e) => { if (g.roads[e] === p) kind[e] = "r"; });
  Object.keys(g.ships || {}).forEach((e) => { if (g.ships[e] === p) kind[e] = "s"; });
  const mine = Object.keys(kind);
  if (!mine.length) return 0;
  const vE = {};
  mine.forEach((e) => { const [a, b] = ends(e); (vE[a] = vE[a] || []).push(e); (vE[b] = vE[b] || []).push(e); });
  const blocked = (v) => { const b = g.buildings[v]; return !!b && b.owner !== p; };
  const home = (v) => { const b = g.buildings[v]; return !!b && b.owner === p; };
  let best = 0;
  const walk = (v, used, from) => {
    if (used.size > best) best = used.size;
    if (from && blocked(v)) return;
    for (const e of vE[v] || []) {
      if (used.has(e)) continue;
      if (from && kind[e] !== kind[from] && !home(v)) continue;
      const [a, b] = ends(e);
      used.add(e);
      walk(a === v ? b : a, used, e);
      used.delete(e);
    }
  };
  mine.forEach((e) => { const [a, b] = ends(e); walk(a, new Set(), null); walk(b, new Set(), null); });
  return best;
}

function recomputeAwards(g) {
  // longest road: 5+, challenger must beat the holder outright
  let holder = g.longestRoad;
  g.players.forEach((_, i) => { g.roadLen[i] = longestRoadFor(g, i); });
  let len = holder == null ? 4 : g.roadLen[holder];
  g.players.forEach((_, i) => {
    if (i !== holder && g.roadLen[i] >= 5 && g.roadLen[i] > len) { holder = i; len = g.roadLen[i]; }
  });
  if (holder != null && g.roadLen[holder] < 5) { holder = null; len = 4; }
  g.longestRoad = holder;
  g.longestRoadLen = holder == null ? 0 : g.roadLen[holder];

  let ah = g.largestArmy;
  let an = ah == null ? 2 : g.knights[ah];
  g.players.forEach((_, i) => { if (g.knights[i] >= 3 && g.knights[i] > an) { ah = i; an = g.knights[i]; } });
  g.largestArmy = ah;
}

function scoreFor(g, i, includeHidden) {
  let s = countOwned(g, i, "settlement") + countOwned(g, i, "city") * 2;
  if (g.longestRoad === i) s += 2;
  if (g.largestArmy === i) s += 2;
  s += 2 * islandsSettled(g, i);
  if (g.rules?.masters) s += (harbormaster(g, i) ? 2 : 0) + (desertMaster(g, i) ? 2 : 0);
  s += pointsBought(g, i); // paid for, so they stay even if the rule is switched off later
  if (includeHidden) s += (g.devHands[i] || []).filter((c) => c.type === "vp").length;
  return s;
}
/* The "masters" house rule: two standing bonuses, 2 points each, open to
   everyone at once (nobody takes them off you). Harbormaster: towns on two
   different harbours. Desert Master: two towns around the desert — points
   for settling land that pays nothing. Both are read off the board. */
const ownsAt = (g, p, v) => !!g.buildings[v] && g.buildings[v].owner === p;
const harboursHeld = (g, p) => g.board.ports.filter((pt) => pt.verts.some((v) => ownsAt(g, p, v))).length;
const desertTowns = (g, p) => new Set(g.board.hexes.filter((h) => h.terrain === "desert").flatMap((h) => h.verts).filter((v) => ownsAt(g, p, v))).size;
const harbormaster = (g, p) => harboursHeld(g, p) >= 2;
const desertMaster = (g, p) => desertTowns(g, p) >= 2;
/* Sacrificing to the Catan Lords, the third master: 2 of every resource
   buys a point, as many times as you can pay for on your turn. It is the
   only point source that does not need land, which is what makes a long
   target reachable. */
const pointsBought = (g, p) => (g.vpBought && g.vpBought[p]) || 0;
const canBuyPoint = (g, p) => !!g.rules?.masters && g.phase === "main" && g.turn === p
  && canAfford(g.hands[p], COST.point);
function buyPoint(g, p) {
  if (!canBuyPoint(g, p)) return false;
  pay(g.hands[p], COST.point);
  RES.forEach((r) => { g.bank[r] += COST.point[r]; });
  g.vpBought = g.players.map((_, i) => pointsBought(g, i) + (i === p ? 1 : 0));
  say(g, `🔥 ${pname(g, p)} sacrificed 2 of everything to the Catan Lords — 1 point.`);
  return g;
}
/* say so the moment a new town earns one */
function withMasters(g, p, place) {
  const was = [harbormaster(g, p), desertMaster(g, p)];
  place();
  if (!g.rules?.masters) return;
  if (!was[0] && harbormaster(g, p)) say(g, `⚓ ${pname(g, p)} is a Harbormaster — towns on two harbours, 2 bonus points.`);
  if (!was[1] && desertMaster(g, p)) say(g, `🏜️ ${pname(g, p)} is a Desert Master — two towns on the desert, 2 bonus points.`);
}
/* how many small islands this player has a town on — each is worth 2 points
   on top of the town. Buildings never come down, so it is read off the board. */
function islandsSettled(g, p) {
  const geo = geoOf(g), seen = new Set();
  Object.keys(g.buildings).forEach((v) => {
    const k = geo.vertexLand[v];
    if (g.buildings[v].owner === p && k && k !== "M") seen.add(k);
  });
  return seen.size;
}

/* ---------- dev deck ---------- */
const makeDevDeck = () =>
  shuffle([
    ...Array(14).fill("knight"),
    ...Array(5).fill("vp"),
    ...Array(2).fill("road"),
    ...Array(2).fill("plenty"),
    ...Array(2).fill("monopoly"),
  ]);
const DEV_LABEL = {
  knight: "Knight", vp: "Victory point", road: "Road building",
  plenty: "Year of plenty", monopoly: "Monopoly",
};
const DEV_TEXT = {
  knight: "Move the robber, then steal a card.",
  vp: "Worth 1 point. Stays hidden until you win.",
  road: "Build 2 roads for free.",
  plenty: "Take any 2 resources from the bank.",
  monopoly: "Name a resource. Everyone hands you all of theirs.",
};

const DEV_SHORT = { knight: "Knight", vp: "Point", road: "Roads", plenty: "Plenty", monopoly: "Monopoly" };
const DEV_WHEN = {
  knight: "On your turn — before you roll, or any time after. One development card per turn.",
  vp: "Never played. It counts quietly and is revealed when you win.",
  road: "On your turn, after you roll. One development card per turn.",
  plenty: "On your turn, after you roll. One development card per turn.",
  monopoly: "On your turn, after you roll. One development card per turn.",
};
/* can this seat play this card right now: before rolling only a knight may
   be played; one dev card per turn; never the turn it was bought */
const devPlayableNow = (g, p, c) => p != null && g.turn === p && g.winner == null
  && (g.phase === "main" || (g.phase === "roll" && c.type === "knight"))
  && !g.devPlayed && c.turn < g.turnNo && !c.used && c.type !== "vp";

/* ---------- game creation ---------- */
function newGame(code, names, mapId) {
  const map = MAPS[mapId] ? mapId : "classic";
  const board = makeBoard(map);
  const n = names.length;
  /* who goes first is random — the creator gets no edge */
  const base = shuffle(Array.from({ length: n }, (_, i) => i));
  const order = [...base, ...base.slice().reverse()];
  return {
    v: 1,
    code,
    seq: 0,
    hostTok: "",
    players: names.map((nm, i) => ({ name: nm, color: i, claimed: false, lock: "", tok: "" })),
    board,
    buildings: {},
    roads: {},
    map, // which island this game is played on — see MAPS
    ships: {}, // edge -> owner, like roads; only on maps with sea
    pendingGold: {}, // seat -> resources still to choose after a gold hex paid out
    hands: names.map(() => emptyHand()),
    devHands: names.map(() => []),
    devDeck: makeDevDeck(),
    bank: { brick: 19, lumber: 19, wool: 19, grain: 19, ore: 19 },
    knights: names.map(() => 0),
    roadLen: names.map(() => 0),
    longestRoad: null,
    longestRoadLen: 0,
    largestArmy: null,
    turn: order[0],
    turnNo: 0,
    rolls: [],
    sevenAt: 0,
    duckAt: 0,
    duckTo: [],
    duckKind: "duck", // what was last sent, so every island shows the same creature
    duckWord: "",
    duckPhoto: "", // the photo messenger's upload id for this game
    chat: [], // {p, m} — last 40 messages ride in the blob
    rules: { win: 10, friendly: false, classic: false },
    stats: names.map(() => [0, 0, 0]),       // gained, stolen, sevens (this game)
    seriesStats: names.map(() => [0, 0, 0]), // same, summed over finished games
    phase: "lobby",
    setupOrder: order,
    setupIdx: 0,
    lastSetupVertex: null,
    dice: null,
    pendingDiscard: {},
    stealFrom: [],
    robberReturn: "main",
    freeRoads: 0,
    devPlayed: false,
    vpBought: names.map(() => 0), // points bought by sacrificing to the Catan Lords
    trade: null,
    winner: null,
    rematch: "",
    wins: names.map(() => 0), // series tally, carried across rematches
    trophies: names.map(() => CUPS.map(() => 0)), // cup trophies per seat, one count per cup
    history: [], // one {w, o, t, c[, k, cw]} per finished game: winner seat, draft order, win target, classic flag, cup + its winners
    gameNo: 1,
    arena: { id: makeArenaId(), name: "" }, // carried across rematches; the id never changes
    log: [{ t: Date.now(), m: "Game created. Place your first town." }],
  };
}

/* per-game house rule, 10 by default; the smoke test override wins so it can
   reach a victory quickly */
const winAt = (g) => (typeof window !== "undefined" && window.HARBOR_WIN_AT) || (g && g.rules && g.rules.win) || 10;

/* House rules can change mid-game — the crew may realise they're in the wrong
   kind of game. A target someone already shows on the board is refused, so
   flipping a setting can never end the game on the spot (hidden point cards
   deliberately don't count: refusing on them would leak them). */
const WIN_MIN = 8, WIN_MAX = 21; // any whole number between is a legal target
/* the thing you send after a slow player. Each phone picks its own; the
   pick rides with the poke (g.duckKind / g.duckWord) so every island shows
   the sender's creature and hears its cry. */
const MASCOTS = {
  duck: { emoji: "🦆", noun: "duck", bubble: "QUACK", cry: "quack", fly: "take off", idle: "circling" },
  drone: { emoji: "🛸", noun: "drone", bubble: "BZZZ", cry: "buzz", fly: "launch", idle: "hovering over" },
  goat: { emoji: "🐐", noun: "goat", bubble: "BAAAH", cry: "scream", fly: "get going", idle: "screaming at" },
  gull: { emoji: "🦅", noun: "seagull", bubble: "SQUAWK", cry: "squawk", fly: "take off", idle: "circling" },
  heli: { emoji: "🚁", noun: "helicopter", bubble: "WHUP WHUP", cry: "chop", fly: "lift off", idle: "hovering over" },
  photo: { emoji: "📸", noun: "mugshot", bubble: "OI!", cry: "holler", fly: "get going", idle: "glaring at" },
};
const MASCOT_LIST = ["duck", "drone", "goat", "gull", "heli", "photo"];
const WORD_MAX = 12;
/* this phone's pick — a preference, not game state */
function myMascot() {
  try {
    const m = window.localStorage.getItem("harbor-mascot");
    if (m === "photo" && !myPhoto()) return "duck"; // the picture was cleared with the browser data
    return MASCOTS[m] ? m : "duck";
  } catch { return "duck"; }
}
/* the photo messenger: any picture, shrunk on the phone to a small square
   and kept in localStorage like the other picks. It is uploaded through the
   chat-photo endpoint the first time it is sent in a game; only that short
   id travels in the blob, so every island fetches the same picture. */
const PHOTO_PX = 160;
function myPhoto() {
  try { return window.localStorage.getItem("harbor-mascot-photo") || ""; } catch { return ""; }
}
function rememberPhoto(dataUrl) {
  try {
    window.localStorage.setItem("harbor-mascot-photo", dataUrl);
    window.localStorage.setItem("harbor-mascot-photo-v", String(Date.now())); // a new picture needs a new upload
  } catch { /* best effort */ }
}
const photoVersion = () => { try { return window.localStorage.getItem("harbor-mascot-photo-v") || "0"; } catch { return "0"; } };
async function photoIdFor(code) {
  const dataUrl = myPhoto();
  if (!dataUrl) return null;
  const key = "harbor-mascot-photo-id-" + code, v = photoVersion();
  try { const c = window.localStorage.getItem(key); if (c && c.startsWith(v + ":")) return c.slice(v.length + 1); } catch { /* re-upload */ }
  const blob = await (await fetch(dataUrl)).blob();
  const r = await fetch(new URL("/api/photo/" + code, window.location.href), {
    method: "POST", headers: { "Content-Type": "image/jpeg" }, body: blob,
  });
  if (!r.ok) return null;
  const { id } = await r.json();
  try { window.localStorage.setItem(key, v + ":" + id); } catch { /* next send uploads again */ }
  return id;
}
/* centre-crop to a square and shrink — a face at 160px is ~6 KB of JPEG */
async function shrinkPhoto(file) {
  const dataUrl = await new Promise((ok, no) => {
    const fr = new window.FileReader();
    fr.onload = () => ok(fr.result); fr.onerror = no; fr.readAsDataURL(file);
  });
  const img = await new Promise((ok, no) => {
    const el = new window.Image();
    el.onload = () => ok(el); el.onerror = no; el.src = dataUrl;
  });
  const side = Math.min(img.width, img.height);
  const cv = document.createElement("canvas");
  cv.width = PHOTO_PX; cv.height = PHOTO_PX;
  cv.getContext("2d").drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, PHOTO_PX, PHOTO_PX);
  return cv.toDataURL("image/jpeg", 0.8);
}
const canShrink = () => {
  try { return typeof window.FileReader === "function" && !!document.createElement("canvas").getContext("2d"); } catch { return false; }
};
function myWord() {
  try { return (window.localStorage.getItem("harbor-mascot-word") || "").slice(0, WORD_MAX); } catch { return ""; }
}
/* extended view: the build tab's rows with costs and counts. Off, the thumb
   rail's piece icons in your colour are all you get — a per-phone preference */
function myExtended() {
  try { return window.localStorage.getItem("harbor-view") !== "simple"; } catch { return true; }
}
function rememberExtended(on) {
  try { window.localStorage.setItem("harbor-view", on ? "full" : "simple"); } catch { /* best effort */ }
}
/* which thumb plays: the build rail and End turn sit on that side of the
   screen — a per-phone preference, like the view toggle */
function myLefty() {
  try { return window.localStorage.getItem("harbor-hand") === "left"; } catch { return false; }
}
function rememberLefty(on) {
  try { window.localStorage.setItem("harbor-hand", on ? "left" : "right"); } catch { /* best effort */ }
}
function rememberMascot(kind, word) {
  try {
    window.localStorage.setItem("harbor-mascot", kind);
    window.localStorage.setItem("harbor-mascot-word", (word || "").slice(0, WORD_MAX));
  } catch { /* best effort */ }
}
/* the creature currently on the island: whoever last sent one */
const mascotOf = (g) => MASCOTS[g?.duckKind] || MASCOTS.duck;
const bubbleOf = (g) => (g?.duckWord || mascotOf(g).bubble).toUpperCase();
const minWinTarget = (g) => Math.max(...g.players.map((_, i) => scoreFor(g, i, false))) + 1;
const mapLine = (g) => (mapOf(g) === MAPS.classic ? "" : ` · ${mapOf(g).name}`);
const rulesLine = (r) => `First to ${r?.win || 10}${r?.friendly ? " · friendly robber" : ""}${r?.classic ? " · road-splitting towns" : ""}${r?.masters ? " · masters" : ""}`;
const MASTERS_HINT = "+2 for towns on two harbours, +2 for two towns around the desert, and sacrifice 2 of every resource to the Catan Lords for a point";
/* switching the masters on mid-game must not hand anyone the win on the spot */
const mastersWouldWin = (g, win) => g.players.some((_, i) => scoreFor({ ...g, rules: { ...g.rules, masters: true } }, i, false) >= win);
function setRules(g, by, next) {
  if (g.winner != null) return false;
  const cur = { win: g.rules?.win || 10, friendly: !!g.rules?.friendly, classic: !!g.rules?.classic, masters: !!g.rules?.masters };
  const win = Number.isInteger(next.win) && next.win >= WIN_MIN && next.win <= WIN_MAX ? next.win : cur.win;
  if (win !== cur.win && win < minWinTarget(g)) return false;
  const out = { win, friendly: !!next.friendly, classic: !!next.classic, masters: !!next.masters };
  if (out.masters && !cur.masters && mastersWouldWin(g, out.win)) return false;
  if (out.win === cur.win && out.friendly === cur.friendly && out.classic === cur.classic && out.masters === cur.masters) return false;
  if (out.masters !== cur.masters) say(g, `${pname(g, by)} turned the masters bonuses ${out.masters ? "on" : "off"}.`);
  if (out.win !== cur.win) say(g, `${pname(g, by)} changed the game to first to ${out.win}.`);
  if (out.classic !== cur.classic) say(g, `${pname(g, by)} turned road-splitting towns ${out.classic ? "on" : "off"}.`);
  if (out.friendly !== cur.friendly) say(g, `${pname(g, by)} turned the friendly robber ${out.friendly ? "on" : "off"}.`);
  g.rules = out;
  return g;
}

/* Build stamp, injected by build.mjs. A client older than the state it reads
   must never write: it would silently strip every field it doesn't know
   about. The window override exists only so the smoke test can play an
   outdated phone. */
/* global __APP_V__ */
const APP_V = (typeof window !== "undefined" && window.HARBOR_APP_V) ||
  (typeof __APP_V__ !== "undefined" ? __APP_V__ : 0);
const clientOutdated = (g) => (g.appV || 0) > APP_V;

/* A phone left open (above all a Home Screen app, which iOS resumes from
   memory for days) keeps running whatever build it loaded, and an old build
   can't write to a game a newer one has touched — it sat on the seat screen
   with every tap refused. So the page asks the server which build is current
   and reloads itself when it is behind. One try per build, so a cache that
   keeps handing back the old page can't loop it. */
async function refreshIfStale() {
  try {
    const r = await fetchT(new URL("/api/build", window.location.href).toString(), { cache: "no-store" }, 8000);
    if (!r.ok) return false;
    const v = (await r.json()).v || 0;
    if (!(v > APP_V)) return false;
    if (window.sessionStorage.getItem("harbor-reloaded") === String(v)) return false;
    window.sessionStorage.setItem("harbor-reloaded", String(v));
    (window.HARBOR_RELOAD || (() => window.location.reload()))();
    return true;
  } catch { return false; }
}
/* fetch that gives up: a request that never settles used to hold the
   one-move-at-a-time lock forever, and every later tap did nothing */
function fetchT(url, opts, ms = 12000) {
  if (typeof AbortController === "undefined") return fetch(url, opts);
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  return fetch(url, { ...(opts || {}), signal: c.signal }).finally(() => clearTimeout(t));
}

const say = (g, m) => { g.log.push({ t: Date.now(), m }); if (g.log.length > 120) g.log = g.log.slice(-120); };
const pname = (g, i) => g.players[i]?.name ?? "?";

/* ---------- lobby ---------- */
/* keep every claimed player's chosen colour; open seats and duplicates get
   the first colour nobody holds */
function reassignColors(g) {
  const used = new Set();
  g.players.forEach((p) => {
    if (!p.claimed || p.color == null || used.has(p.color)) {
      let c = 0;
      while (used.has(c)) c++;
      p.color = c;
    }
    used.add(p.color);
  });
}

function sendChat(g, p, text) {
  if (g.winner != null) return false; // the chat died with the game
  const m = String(text || "").trim().slice(0, 140);
  if (!m || p == null) return false;
  g.chat = [...(g.chat || []), { p, m }].slice(-40);
  return g;
}

function chooseColor(g, p, c) {
  if (c !== MULTI && !(c >= 0 && c < PC.length)) return false;
  if (g.players[p].color === c) return false;
  if (g.players.some((q, j) => j !== p && q.color === c)) return false;
  g.players[p].color = c;
  say(g, `${pname(g, p)} now builds in ${c === MULTI ? "every colour at once" : PC[c].name.toLowerCase()}.`);
  return g;
}
const resetLobbyOrder = (g) => {
  const b = Array.from({ length: g.players.length }, (_, i) => i);
  g.setupOrder = [...b, ...b.slice().reverse()];
  g.turn = 0;
};
/* a seat with games on the arena's record. Its stars, trophies and history
   are keyed by seat number, so it can't be emptied or dropped — only a seat
   added for a newcomer can. */
const veteranSeat = (g, i) => (g.history || []).some((h) => h.o.includes(String(i)));
function lobbyKick(g, i) {
  const p = g.players[i];
  if (g.phase !== "lobby" || !p || !p.claimed || veteranSeat(g, i)) return false;
  say(g, `${p.name} was removed from the lobby.`);
  p.claimed = false; p.tok = ""; p.lock = ""; p.name = `Player ${i + 1}`;
  return g;
}
function lobbyRemoveSeat(g, i) {
  if (g.phase !== "lobby" || g.players.length <= 2 || !g.players[i] || g.players[i].claimed || veteranSeat(g, i)) return false;
  g.players.splice(i, 1); g.hands.splice(i, 1); g.devHands.splice(i, 1);
  g.knights.splice(i, 1); g.roadLen.splice(i, 1); g.stats.splice(i, 1); g.seriesStats.splice(i, 1);
  if (g.wins) g.wins.splice(i, 1);
  if (g.trophies) g.trophies.splice(i, 1);
  g.players.forEach((p, j) => { if (!p.claimed) p.name = `Player ${j + 1}`; });
  reassignColors(g);
  resetLobbyOrder(g);
  say(g, "A seat was removed.");
  /* the game starts itself the moment every seat is taken — and trimming the
     last empty seat is one way to get there (it used to strand the lobby) */
  startLobby(g, false);
  return g;
}
function lobbyAddSeat(g) {
  if (g.phase !== "lobby" || g.players.length >= 4) return false;
  const j = g.players.length;
  g.players.push({ name: `Player ${j + 1}`, color: j, claimed: false, lock: "", tok: "" });
  reassignColors(g);
  g.hands.push(emptyHand()); g.devHands.push([]); g.knights.push(0); g.roadLen.push(0);
  g.stats.push([0, 0, 0]); g.seriesStats.push([0, 0, 0]);
  if (g.wins) g.wins.push(0);
  if (g.trophies) g.trophies.push(CUPS.map(() => 0));
  resetLobbyOrder(g);
  say(g, "A seat was added.");
  return g;
}
/* ---------- cups ----------
   Every 3rd game of an arena is a cup game. It plays exactly like any other
   (the winner still takes the ★), but a 🏆 also goes to whoever leads that
   cup's stat when it ends. Five cups debut in order, the Crown Cup closes the
   lap, then they rotate. The schedule is a pure function of gameNo, so
   nothing about it travels — only the trophies won. Every stat is public. */
const BASE_CUPS = [
  { name: "Harvest Cup", icon: "🌾", what: "most resources gained", unit: "gained",
    how: "Collect the most resource cards from the dice over the whole game (gold counts). Trades, steals and bank deals don't.", stat: (g, i) => g.stats?.[i]?.[0] || 0 },
  { name: "Road Cup", icon: "🛣️", what: "longest road at the end", unit: "long",
    how: "Have the longest unbroken road when the game ends. It can be shorter than 5, and ships count on New Shores.", stat: (g, i) => g.roadLen?.[i] || 0 },
  { name: "Knight Cup", icon: "⚔️", what: "most knights played", unit: "knights",
    how: "Play the most knight cards. Knights still sitting in your hand don't count.", stat: (g, i) => g.knights?.[i] || 0 },
  { name: "Pirate Cup", icon: "🏴‍☠️", what: "most robber steals", unit: "steals",
    how: "Steal the most cards with the robber, whether you moved it with a seven or a knight.", stat: (g, i) => g.stats?.[i]?.[1] || 0 },
  { name: "Skyline Cup", icon: "🏙️", what: "most cities on the board", unit: "cities",
    how: "Have the most cities standing when the game ends.", stat: (g, i) => countOwned(g, i, "city") },
];
/* the Crown: in each of the five, you score one point per player you beat
   outright plus one, so a 4-seat table runs 4-3-2-1 with ties sharing high */
const crownStat = (g, i) => BASE_CUPS.reduce((s, c) => {
  const mine = c.stat(g, i);
  return s + g.players.length - g.players.filter((_, j) => c.stat(g, j) > mine).length;
}, 0);
const CUPS = [...BASE_CUPS,
  { name: "Crown Cup", icon: "👑", what: "best across all five cups", unit: "crown pts",
    how: "Do best across the other five cups at once. In each one, first place scores a point per player at the table, and every place below scores one less; ties share the higher place. The biggest total takes the Crown.", stat: crownStat }];
const CUP_EVERY = 3;
const cupFor = (gameNo) => (gameNo % CUP_EVERY === 0 ? (gameNo / CUP_EVERY - 1) % CUPS.length : -1);
const cupOf = (g) => cupFor(g.gameNo || 1);
/* the next game of this arena that plays cup k (the one on screen counts
   until it is won) */
const nextGameOfCup = (g, k) => {
  let n = (g.gameNo || 1) + (g.winner == null ? 0 : 1);
  while (cupFor(n) !== k) n++;
  return n;
};
const nextCupGame = (gameNo) => (Math.floor(gameNo / CUP_EVERY) + 1) * CUP_EVERY;
/* whoever leads the cup's stat right now (a tie is everyone tied); nobody
   leads at zero — an unplayed Knight Cup stays in the cabinet */
function cupLeaders(g) {
  const k = cupOf(g);
  if (k < 0) return { k, best: 0, seats: [] };
  const vals = g.players.map((_, i) => CUPS[k].stat(g, i));
  const best = Math.max(...vals);
  return { k, best, seats: best > 0 ? vals.flatMap((v, i) => (v === best ? [i] : [])) : [] };
}
/* the trophy, once the game is won: ties go to the higher final score,
   then to the game's winner; anything still level is shared */
function cupWinners(g) {
  const { seats } = cupLeaders(g);
  if (g.winner == null || seats.length < 2) return g.winner == null ? [] : seats;
  const top = Math.max(...seats.map((i) => scoreFor(g, i, true)));
  const left = seats.filter((i) => scoreFor(g, i, true) === top);
  return left.includes(g.winner) ? [g.winner] : left;
}
/* trophy counts including the game on screen, which isn't folded into
   trophies[] until the next rematch is created (same as wins) */
function trophiesNow(g) {
  const k = cupOf(g), won = cupWinners(g);
  return g.players.map((_, i) => CUPS.map((_, c) => (g.trophies?.[i]?.[c] || 0) + (c === k && won.includes(i) ? 1 : 0)));
}
/* one seat's trophy shelf as text: 🌾 🛣️×2 */
const cabinet = (row) => CUPS.flatMap((c, k) => (row?.[k] ? [c.icon + (row[k] > 1 ? "×" + row[k] : "")] : [])).join(" ");
const cupLine = (g) => {
  const k = cupOf(g);
  return k < 0 ? "" : `🏆 Game ${g.gameNo} is the ${CUPS[k].name} — ${CUPS[k].what} takes the trophy.`;
};

/* the record a finished game leaves behind; entries from before rules were
   recorded have no t/c and are read as first-to-10. Cup games add the cup
   (k) and the seats that took its trophy (cw, may be empty or shared). */
const histEntry = (g) => {
  const k = cupOf(g);
  return {
    w: g.winner, o: g.setupOrder.slice(0, g.players.length).join(""),
    t: g.rules?.win || 10, c: g.rules?.classic ? 1 : 0,
    ...(k >= 0 ? { k, cw: cupWinners(g).join("") } : {}),
    ...(g.map && g.map !== "classic" ? { m: g.map } : {}),
  };
};
/* same crew, fresh island — everyone is already seated, so it starts at once.
   With `extra`, one open seat is added at the END (so every seat number on
   the record still means the same person) and the game waits in the lobby
   for the newcomer, who starts the arena from zero. */
function makeRematch(prev, code, mapId, extra) {
  const g = newGame(code, prev.players.map((p) => p.name), mapId || prev.map);
  g.hostTok = prev.hostTok;
  prev.players.forEach((p, i) => {
    g.players[i].claimed = true;
    g.players[i].tok = p.tok;
    g.players[i].lock = p.lock;
    g.players[i].color = p.color; // chosen colours ride into the rematch
  });
  g.wins = prev.players.map((_, i) => (prev.wins?.[i] || 0) + (prev.winner === i ? 1 : 0));
  g.trophies = trophiesNow(prev);
  g.history = [...(prev.history || []), histEntry(prev)].slice(-HISTORY_MAX);
  g.arena = { id: prev.arena?.id || g.arena.id, name: prev.arena?.name || "" };
  g.gameNo = (prev.gameNo || 1) + 1;
  g.rules = { ...(prev.rules || { win: 10, friendly: false }) };
  /* a different island brings its own target; the same island keeps the crew's */
  if (g.map !== (prev.map || "classic")) g.rules.win = MAPS[g.map].win;
  g.seriesStats = prev.players.map((_, i) =>
    [0, 1, 2].map((k) => (prev.seriesStats?.[i]?.[k] || 0) + (prev.stats?.[i]?.[k] || 0)));
  g.log = [{ t: Date.now(), m: `Rematch — game ${g.gameNo} of the series${g.map === "classic" ? "" : `, on ${MAPS[g.map].name} (first to ${g.rules.win})`}.` }];
  if (cupOf(g) >= 0) say(g, cupLine(g));
  if (extra && lobbyAddSeat(g)) say(g, "A seat is open for a new player — send them the invite link.");
  startLobby(g, false);
  return g;
}

/* standings including the game on screen, which isn't in wins[] until the
   next rematch is created */
const ORDINAL = ["1st", "2nd", "3rd", "4th"];
/* the finished-game record including the game on screen, which isn't folded
   into history until the next rematch is created */
function seriesHistory(g) {
  const h = [...(g.history || [])];
  if (g.winner != null) h.push(histEntry(g));
  return h;
}
const draftPos = (entry, seat) => entry.o.indexOf(String(seat)); // seats are single digits

const standings = (g) => g.players
  .map((p, i) => ({ i, name: p.name, w: (g.wins?.[i] || 0) + (g.winner === i ? 1 : 0) }))
  .sort((a, b) => b.w - a.w || a.i - b.i);

/* the moment everyone is in (or the host says go), shuffle who starts */
function startLobby(g, dropOpen) {
  if (g.phase !== "lobby") return false;
  if (dropOpen) {
    for (let i = g.players.length - 1; i >= 0; i--) {
      if (!g.players[i].claimed) {
        g.players.splice(i, 1); g.hands.splice(i, 1); g.devHands.splice(i, 1);
        g.knights.splice(i, 1); g.roadLen.splice(i, 1); g.stats.splice(i, 1); g.seriesStats.splice(i, 1);
        if (g.wins) g.wins.splice(i, 1);
        if (g.trophies) g.trophies.splice(i, 1);
      }
    }
    reassignColors(g);
  }
  const n = g.players.length;
  if (n < 2 || g.players.some((p) => !p.claimed)) return false;
  const base = shuffle(Array.from({ length: n }, (_, i) => i));
  g.setupOrder = [...base, ...base.slice().reverse()];
  g.setupIdx = 0;
  g.turn = base[0];
  g.phase = "setupTown";
  say(g, `Anchors up — ${pname(g, g.turn)} places first.`);
  return g;
}

/* ---------- setup phase ---------- */
function placeSetupTown(g, v, p) {
  if (g.phase !== "setupTown" || g.buildings[v]) return false;
  withMasters(g, p, () => { g.buildings[v] = { owner: p, type: "settlement" }; });
  g.lastSetupVertex = v;
  g.phase = "setupRoad";
  say(g, `${pname(g, p)} founded a town.`);
  if (g.setupIdx >= g.players.length) {
    vertexHexIds(g, v).forEach((hid) => {
      const h = hexById(g.board, hid);
      const r = TERRAIN_RES[h.terrain];
      if (r && g.bank[r] > 0) { g.hands[p][r] += 1; g.bank[r] -= 1; }
    });
    say(g, `${pname(g, p)} collected from the surrounding land.`);
  }
  return g;
}
function placeSetupRoad(g, e, p, ship) {
  if (g.phase !== "setupRoad" || edgeTaken(g, e)) return false;
  if (ship ? !canPlaceShip(g, e, p, g.lastSetupVertex) : !canPlaceRoad(g, e, p, g.lastSetupVertex)) return false;
  if (ship) { g.ships = g.ships || {}; g.ships[e] = p; } else g.roads[e] = p;
  g.setupIdx += 1;
  g.lastSetupVertex = null;
  if (g.setupIdx >= g.setupOrder.length) {
    recomputeAwards(g);
    g.turn = g.setupOrder[0];
    g.turnNo = 1;
    g.phase = "roll";
    say(g, `Setup complete. ${pname(g, g.turn)} rolls first.`);
  } else {
    g.turn = g.setupOrder[g.setupIdx];
    g.phase = "setupTown";
  }
  return g;
}

/* ---------- rolling & production ---------- */
function distribute(g, roll) {
  const claims = {}; // res -> [{p, n}]
  const gold = {}; // seat -> picks owed: a gold hex pays a resource of your choice
  g.board.hexes.forEach((h) => {
    if (h.number !== roll || g.board.robber === h.id) return;
    const r = TERRAIN_RES[h.terrain];
    if (!r && h.terrain !== "gold") return;
    h.verts.forEach((v) => {
      const b = g.buildings[v];
      if (!b) return;
      const n = b.type === "city" ? 2 : 1;
      if (h.terrain === "gold") gold[b.owner] = (gold[b.owner] || 0) + n;
      else (claims[r] = claims[r] || []).push({ p: b.owner, n });
    });
  });
  const gained = {};
  Object.keys(claims).forEach((r) => {
    const list = claims[r];
    const need = list.reduce((s, c) => s + c.n, 0);
    const owners = new Set(list.map((c) => c.p));
    if (need > g.bank[r] && owners.size > 1) {
      say(g, `The bank is out of ${RES_LABEL[r].toLowerCase()} — nobody collects it.`);
      return;
    }
    list.forEach((c) => {
      const amt = Math.min(c.n, g.bank[r]);
      if (amt <= 0) return;
      g.hands[c.p][r] += amt;
      g.bank[r] -= amt;
      if (g.stats?.[c.p]) g.stats[c.p][0] += amt;
      gained[c.p] = gained[c.p] || {};
      gained[c.p][r] = (gained[c.p][r] || 0) + amt;
    });
  });
  const parts = Object.keys(gained).map(
    (p) => `${pname(g, +p)} +${Object.entries(gained[p]).map(([r, n]) => `${n} ${RES_LABEL[r].toLowerCase()}`).join(", ")}`
  );
  /* nobody can choose more than the bank still holds */
  const left = RES.reduce((t, r) => t + g.bank[r], 0);
  Object.keys(gold).forEach((p) => { gold[p] = Math.min(gold[p], left); if (!gold[p]) delete gold[p]; });
  if (Object.keys(gold).length) parts.push(...Object.keys(gold).map((p) => `${pname(g, +p)} struck gold (${gold[p]})`));
  say(g, parts.length ? parts.join(" · ") : "Nobody collected anything.");
  g.pendingGold = gold;
}

/* Gold: each owed player picks their own resources; the turn waits for them
   the same way a seven waits for discards. */
function takeGold(g, p, sel, deputy) {
  const owed = (g.pendingGold || {})[p];
  if (g.phase !== "gold" || !owed) return false;
  if (handTotal(sel) !== owed || !RES.every((r) => g.bank[r] >= (sel[r] || 0))) return false;
  RES.forEach((r) => { g.hands[p][r] += sel[r] || 0; g.bank[r] -= sel[r] || 0; });
  if (g.stats?.[p]) g.stats[p][0] += owed;
  delete g.pendingGold[p];
  say(g, deputy == null
    ? `${pname(g, p)} took ${fmtHand(sel)} for their gold.`
    : `${pname(g, deputy)} drew ${fmtHand(sel)} at random for ${pname(g, p)}'s gold (they were away).`);
  if (!Object.keys(g.pendingGold).length) g.phase = "main";
  return g;
}
/* a table-mate draws random gold for a player who has wandered off */
function deputyGold(g, p, by) {
  const owed = (g.pendingGold || {})[p];
  if (!owed) return false;
  const pool = [];
  RES.forEach((r) => { for (let i = 0; i < g.bank[r]; i++) pool.push(r); });
  const sel = emptyHand();
  for (let i = 0; i < owed && pool.length; i++) sel[pool.splice(Math.floor(Math.random() * pool.length), 1)[0]] += 1;
  if (handTotal(sel) !== owed) return false;
  return takeGold(g, p, sel, by);
}

function rollDice(g) {
  if (g.phase !== "roll") return false; // double-tap or rebase replay
  const d1 = 1 + Math.floor(Math.random() * 6);
  const d2 = 1 + Math.floor(Math.random() * 6);
  g.dice = [d1, d2];
  g.rolls.push(d1 + d2);
  if (g.rolls.length > 200) g.rolls = g.rolls.slice(-200);
  const sum = d1 + d2;
  say(g, `${pname(g, g.turn)} rolled ${sum} (${d1}+${d2}).`);
  if (sum === 7 && g.stats?.[g.turn]) g.stats[g.turn][2] += 1;
  if (sum === 7) {
    const pend = {};
    g.hands.forEach((h, i) => { const t = handTotal(h); if (t > 7) pend[i] = Math.floor(t / 2); });
    g.pendingDiscard = pend;
    g.robberReturn = "main";
    if (Object.keys(pend).length) {
      g.phase = "discard";
      g.sevenAt = Date.now();
      say(g, `Seven — ${Object.keys(pend).map((i) => pname(g, +i)).join(", ")} must discard.`);
    } else {
      g.phase = "robber";
      say(g, "Seven — move the robber.");
    }
  } else {
    distribute(g, sum);
    if (Object.keys(g.pendingGold).length) { g.phase = "gold"; g.sevenAt = Date.now(); } // sevenAt times the stand-in, as for discards
    else g.phase = "main";
  }
  return g;
}

function doDiscard(g, p, sel, deputy) {
  /* the hand can change between choosing and landing (rebase after a
     conflict) — never let a discard push a resource negative */
  if (!RES.every((r) => g.hands[p][r] >= (sel[r] || 0))) return false;
  if (!g.pendingDiscard[p]) return false;
  RES.forEach((r) => { g.hands[p][r] -= sel[r] || 0; g.bank[r] += sel[r] || 0; });
  delete g.pendingDiscard[p];
  say(g, deputy == null
    ? `${pname(g, p)} discarded ${handTotal(sel)}.`
    : `${pname(g, deputy)} discarded ${handTotal(sel)} random cards for ${pname(g, p)} (they were away).`);
  if (!Object.keys(g.pendingDiscard).length) {
    g.phase = "robber";
    say(g, `${pname(g, g.turn)} moves the robber.`);
  }
  return g;
}

/* a table-mate throws random cards for a player who has wandered off */
function deputyDiscard(g, p, by) {
  const owed = g.pendingDiscard[p];
  if (!owed) return false;
  const pool = [];
  RES.forEach((r) => { for (let i = 0; i < g.hands[p][r]; i++) pool.push(r); });
  const sel = emptyHand();
  for (let i = 0; i < owed && pool.length; i++) {
    sel[pool.splice(Math.floor(Math.random() * pool.length), 1)[0]] += 1;
  }
  return doDiscard(g, p, sel, by);
}

function moveRobber(g, hid, p) {
  if (g.phase !== "robber") return false; // double-tap or rebase replay
  const h = hexById(g.board, hid);
  if (!h || h.terrain === "sea") return false; // any land, small islands included — never open water
  g.board.robber = hid;
  const victims = new Set();
  h.verts.forEach((v) => {
    const b = g.buildings[v];
    if (!b || b.owner === p || handTotal(g.hands[b.owner]) === 0) return;
    /* friendly robber house rule: players still below 3 points are safe */
    if (g.rules?.friendly && scoreFor(g, b.owner, false) < 3) return;
    victims.add(b.owner);
  });
  g.stealFrom = [...victims];
  say(g, `${pname(g, p)} moved the robber.`);
  if (g.stealFrom.length === 1) return stealFrom(g, g.stealFrom[0], p);
  if (g.stealFrom.length === 0) {
    say(g, `No one to rob there — nobody with cards borders that hex.`);
    g.phase = g.robberReturn;
    return g;
  }
  g.phase = "steal";
  return g;
}

function stealFrom(g, victim, p) {
  if (!g.stealFrom.includes(victim)) return false; // already resolved
  const pool = [];
  RES.forEach((r) => { for (let i = 0; i < g.hands[victim][r]; i++) pool.push(r); });
  if (pool.length) {
    const r = pool[Math.floor(Math.random() * pool.length)];
    g.hands[victim][r] -= 1;
    g.hands[p][r] += 1;
    if (g.stats?.[p]) g.stats[p][1] += 1;
    say(g, `${pname(g, p)} stole a card from ${pname(g, victim)}.`);
    /* underscore fields are never pack()ed — this stays on the thief's phone */
    g._stole = { from: pname(g, victim), res: r };
  }
  g.stealFrom = [];
  g.phase = g.robberReturn;
  return g;
}

/* ---------- building ---------- */
function buildRoad(g, e, p) {
  if (!canPlaceRoad(g, e, p, null)) return false;
  const free = g.freeRoads > 0;
  if (!free && !canAfford(g.hands[p], COST.road)) return false;
  if (free) {
    g.freeRoads -= 1;
  } else {
    pay(g.hands[p], COST.road);
    RES.forEach((r) => { g.bank[r] += COST.road[r] || 0; });
  }
  g.roads[e] = p;
  recomputeAwards(g);
  say(g, `${pname(g, p)} built a road${free ? " (free)" : ""}.`);
  return g;
}
/* road building's free pieces may be ships too */
function buildShip(g, e, p) {
  if (!canPlaceShip(g, e, p, null) || countOwned(g, p, "ship") >= LIMIT.ship) return false;
  const free = g.freeRoads > 0;
  if (!free && !canAfford(g.hands[p], COST.ship)) return false;
  if (free) {
    g.freeRoads -= 1;
  } else {
    pay(g.hands[p], COST.ship);
    RES.forEach((r) => { g.bank[r] += COST.ship[r] || 0; });
  }
  g.ships = g.ships || {};
  g.ships[e] = p;
  recomputeAwards(g);
  say(g, `${pname(g, p)} launched a ship${free ? " (free)" : ""}.`);
  return g;
}
function buildTown(g, v, p) {
  if (g.buildings[v] || !canAfford(g.hands[p], COST.settlement)) return false;
  pay(g.hands[p], COST.settlement);
  RES.forEach((r) => { g.bank[r] += COST.settlement[r] || 0; });
  const landed = geoOf(g).vertexLand[v] !== "M" && islandsSettled(g, p);
  withMasters(g, p, () => {
    g.buildings[v] = { owner: p, type: "settlement" };
    recomputeAwards(g);
    say(g, `${pname(g, p)} built a town.`);
  });
  if (landed !== false && islandsSettled(g, p) > landed) say(g, `🏝️ ${pname(g, p)} settled a new island — 2 bonus points.`);
  return g;
}
function buildCity(g, v, p) {
  if (!canAfford(g.hands[p], COST.city)) return false;
  const b = g.buildings[v];
  if (!b || b.owner !== p || b.type !== "settlement") return false;
  pay(g.hands[p], COST.city);
  RES.forEach((r) => { g.bank[r] += COST.city[r] || 0; });
  g.buildings[v] = { owner: p, type: "city" };
  say(g, `${pname(g, p)} upgraded to a city.`);
  return g;
}
function buyDev(g, p) {
  if (!canAfford(g.hands[p], COST.dev) || !g.devDeck.length) return false;
  pay(g.hands[p], COST.dev);
  RES.forEach((r) => { g.bank[r] += COST.dev[r] || 0; });
  const card = g.devDeck.pop();
  g.devHands[p].push({ type: card, turn: g.turnNo, used: false });
  say(g, `${pname(g, p)} bought a development card.`);
  /* the last card is gone: a whole new deck appears. Nothing is reshuffled
     and nobody's cards, played or held, go anywhere. */
  if (!g.devDeck.length) {
    g.devDeck = makeDevDeck();
    say(g, "🃏 The development deck ran out — a fresh deck of 25 appears.");
  }
  return g;
}

/* ---------- development cards ---------- */
function playDev(g, p, idx, payload) {
  const card = g.devHands[p][idx];
  if (!card || card.used || g.devPlayed) return false; // replay guard
  card.used = true;
  g.devPlayed = true;
  if (card.type === "knight") {
    g.knights[p] += 1;
    recomputeAwards(g);
    g.robberReturn = g.phase === "roll" ? "roll" : "main";
    g.phase = "robber";
    say(g, `${pname(g, p)} played a knight.`);
  } else if (card.type === "road") {
    g.freeRoads = 2;
    say(g, `${pname(g, p)} played road building.`);
  } else if (card.type === "plenty") {
    payload.forEach((r) => { if (g.bank[r] > 0) { g.bank[r] -= 1; g.hands[p][r] += 1; } });
    say(g, `${pname(g, p)} took ${payload.map((r) => RES_LABEL[r].toLowerCase()).join(" and ")}.`);
  } else if (card.type === "monopoly") {
    const r = payload;
    let got = 0;
    g.hands.forEach((h, i) => { if (i !== p) { got += h[r]; h[r] = 0; } });
    g.hands[p][r] += got;
    say(g, `${pname(g, p)} monopolised ${RES_LABEL[r].toLowerCase()} and took ${got}.`);
  }
  return g;
}

/* ---------- trading ---------- */
const fmtHand = (h) => RES.filter((r) => h[r] > 0).map((r) => `${h[r]} ${RES_LABEL[r].toLowerCase()}`).join(" + ") || "nothing";

const TRADE_MS = () => (typeof window !== "undefined" && window.HARBOR_TRADE_MS) || 5 * 60 * 1000;
const tradeExpired = (t) => t && Date.now() - (t.at || 0) > TRADE_MS();

function offerTrade(g, from, to, give, want) {
  if (!RES.every((r) => g.hands[from][r] >= (give[r] || 0))) return false;
  g.trade = { from, to, give, want, at: Date.now() };
  say(g, `${pname(g, from)} offered ${pname(g, to)} a trade: ${fmtHand(give)} for ${fmtHand(want)}.`);
  return g;
}
function acceptTrade(g) {
  const t = g.trade;
  if (!t) return false;
  if (tradeExpired(t)) {
    g.trade = null;
    say(g, "The trade offer expired before it was answered.");
    return g;
  }
  const ok = RES.every((r) => g.hands[t.from][r] >= (t.give[r] || 0) && g.hands[t.to][r] >= (t.want[r] || 0));
  g.trade = null;
  if (!ok) {
    say(g, `The trade fell through — someone no longer had the cards.`);
    return g;
  }
  RES.forEach((r) => {
    g.hands[t.from][r] += (t.want[r] || 0) - (t.give[r] || 0);
    g.hands[t.to][r] += (t.give[r] || 0) - (t.want[r] || 0);
  });
  say(g, `${pname(g, t.to)} accepted ${pname(g, t.from)}'s trade.`);
  return g;
}
function declineTrade(g, byOfferer) {
  const t = g.trade;
  if (!t) return false;
  g.trade = null;
  say(g, byOfferer ? `${pname(g, t.from)} withdrew the trade offer.` : `${pname(g, t.to)} declined the trade.`);
  return g;
}

function bankTrade(g, p, give, want) {
  const rate = tradeRate(g, p, give);
  if (g.hands[p][give] < rate || g.bank[want] < 1) return false;
  g.hands[p][give] -= rate;
  g.bank[give] += rate;
  g.hands[p][want] += 1;
  g.bank[want] -= 1;
  say(g, `${pname(g, p)} traded ${rate} ${RES_LABEL[give].toLowerCase()} for 1 ${RES_LABEL[want].toLowerCase()}.`);
  return g;
}

/* ---------- turn end / win ---------- */
function endTurn(g) {
  if (g.phase !== "main") return false; // double-tap or rebase replay
  const p = g.turn;
  if (scoreFor(g, p, true) >= winAt(g)) {
    g.winner = p;
    g.phase = "over";
    say(g, `${pname(g, p)} reached ${winAt(g)} points and wins.`);
    const k = cupOf(g), cw = cupWinners(g);
    if (k >= 0) {
      say(g, cw.length
        ? `🏆 The ${CUPS[k].name} goes to ${cw.map((i) => pname(g, i)).join(" and ")} (${CUPS[k].stat(g, cw[0])} ${CUPS[k].unit}).`
        : `🏆 Nobody scored in the ${CUPS[k].name} — it stays in the cabinet.`);
    }
    g.chat = []; // what was said at sea, stays at sea
    return g;
  }
  /* play proceeds in the drafted order, not seat order */
  const base = g.setupOrder.slice(0, g.players.length);
  g.turn = base[(base.indexOf(g.turn) + 1) % base.length];
  g.turnNo += 1;
  g.phase = "roll";
  g.dice = null;
  g.devPlayed = false;
  g.freeRoads = 0;
  g.trade = null;
  return g;
}


/* ============================================================
   Codec — the whole game squeezed into a URL
   ============================================================ */
const T_LIST = ["hills", "forest", "pasture", "fields", "mountains", "desert", "sea", "gold"]; // append only
const P_LIST = ["any", "brick", "lumber", "wool", "grain", "ore"];
const D_LIST = ["knight", "vp", "road", "plenty", "monopoly"];
/* append only — these indices are baked into every live blob */
const PH_LIST = ["setupTown", "setupRoad", "roll", "main", "discard", "robber", "steal", "over", "lobby", "gold"];

/* the arena is the whole rematch chain: one id for its lifetime, a name the
   crew can change */
function makeArenaId() { return makeCode4() + makeCode4(); }
const ARENA_NAME_MAX = 24;
const HISTORY_MAX = 200;

function makeCode4() {
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join("");
}

function pack(g) {
  const { vI, eI, hI } = geoOf(g);
  const flatS = [];
  Object.entries(g.ships || {}).forEach(([e, o]) => flatS.push(eI[e], o));
  const flatPG = [];
  Object.entries(g.pendingGold || {}).forEach(([p, n]) => flatPG.push(+p, n));
  const flatB = [];
  Object.entries(g.buildings).forEach(([v, b]) => flatB.push(vI[v], b.owner, b.type === "city" ? 1 : 0));
  const flatR = [];
  Object.entries(g.roads).forEach(([e, o]) => flatR.push(eI[e], o));
  const flatPD = [];
  Object.entries(g.pendingDiscard).forEach(([p, n]) => flatPD.push(+p, n));
  return {
    c: g.code,
    q: g.seq || 0,
    n: g.players.map((p) => p.name),
    cl: g.players.map((p) => (p.claimed ? 1 : 0)),
    co: g.players.map((p) => p.color),
    lk: g.players.map((p) => p.lock || ""),
    tk: g.players.map((p) => p.tok || ""),
    ht: g.hostTok || "",
    t: g.board.hexes.map((h) => T_LIST.indexOf(h.terrain)).join(""),
    m: g.board.hexes.map((h) => h.number || 0).join(","),
    rb: hI[g.board.robber],
    pt: g.board.ports.map((p) => P_LIST.indexOf(p.type)).join(""),
    b: flatB,
    r: flatR,
    h: g.hands.map((x) => RES.map((r) => x[r])),
    bk: RES.map((r) => g.bank[r]),
    dh: g.devHands.map((cards) => cards.map((c) => [D_LIST.indexOf(c.type), c.turn, c.used ? 1 : 0])),
    dd: g.devDeck.map((d) => D_LIST.indexOf(d)).join(""),
    kn: g.knights,
    lr: g.longestRoad == null ? -1 : g.longestRoad,
    ll: g.longestRoadLen,
    la: g.largestArmy == null ? -1 : g.largestArmy,
    tu: g.turn, tn: g.turnNo,
    so: g.setupOrder.slice(0, g.players.length).join(""),
    rl: g.rolls.join(","),
    sa: g.sevenAt || 0,
    da: g.duckAt || 0,
    dt: g.duckTo || [],
    dk: g.duckKind || "duck",
    dw: g.duckWord || "",
    dph: g.duckPhoto || "",
    cm: (g.chat || []).map((c) => [c.p, c.m]),
    tr: g.trade ? [g.trade.from, g.trade.to, ...RES.map((r) => g.trade.give[r] || 0), ...RES.map((r) => g.trade.want[r] || 0), g.trade.at || 0] : 0,
    ph: PH_LIST.indexOf(g.phase),
    si: g.setupIdx,
    lv: g.lastSetupVertex == null ? -1 : vI[g.lastSetupVertex],
    d: g.dice || 0,
    pd: flatPD,
    /* the map and its extras only ride along off the classic island, so a
       classic blob is byte-for-byte what it always was (undefined drops out) */
    mp: g.map && g.map !== "classic" ? MAP_LIST.indexOf(g.map) : undefined,
    sh: flatS.length ? flatS : undefined,
    pg: flatPG.length ? flatPG : undefined,
    sf: g.stealFrom,
    rr: PH_LIST.indexOf(g.robberReturn),
    fr: g.freeRoads,
    dp: g.devPlayed ? 1 : 0,
    /* bought points only ride along once someone has one */
    vb: (g.vpBought || []).some(Boolean) ? g.vpBought : undefined,
    w: g.winner == null ? -1 : g.winner,
    rm: g.rematch || "",
    ws: (g.wins || []).join(","),
    hi: (g.history || []).map((h) => h.w + ":" + h.o + (h.t ? ":" + h.t + ":" + (h.c ? 1 : 0) : "")
      + (h.t && (h.k != null || h.m) ? ":" + (h.k != null ? h.k : "") + ":" + (h.cw || "") : "")
      + (h.t && h.m ? ":" + MAP_LIST.indexOf(h.m) : "")),
    /* trophies only ride along once someone has one — undefined drops out of the JSON */
    tp: (g.trophies || []).some((r) => r.some(Boolean)) ? g.trophies : undefined,
    ar: [g.arena?.id || "", g.arena?.name || ""],
    gn: g.gameNo || 1,
    av: Math.max(g.appV || 0, APP_V),
    ru: [g.rules?.win || 10, g.rules?.friendly ? 1 : 0, g.rules?.classic ? 1 : 0, ...(g.rules?.masters ? [1] : [])],
    st: g.stats || g.players.map(() => [0, 0, 0]),
    ss: g.seriesStats || g.players.map(() => [0, 0, 0]),
    lg: g.log.slice(-30).map((l) => l.m),
  };
}

function unpack(o) {
  const map = MAP_LIST[o.mp] || "classic";
  const geo = MAPS[map].geo, { VIDX, EIDX } = geo;
  const nums = o.m.split(",").map(Number);
  const hexes = geo.hexes.map((h, i) => ({
    id: h.id, cx: h.cx, cy: h.cy, verts: h.verts,
    terrain: T_LIST[+o.t[i]],
    number: nums[i] || null,
  }));
  const ports = layPorts(geo, [...o.pt].map((c) => P_LIST[+c]));
  const buildings = {};
  for (let i = 0; i < o.b.length; i += 3) buildings[VIDX[o.b[i]]] = { owner: o.b[i + 1], type: o.b[i + 2] ? "city" : "settlement" };
  const roads = {};
  for (let i = 0; i < o.r.length; i += 2) roads[EIDX[o.r[i]]] = o.r[i + 1];
  const ships = {};
  for (let i = 0; i < (o.sh || []).length; i += 2) ships[EIDX[o.sh[i]]] = o.sh[i + 1];
  const pendingGold = {};
  for (let i = 0; i < (o.pg || []).length; i += 2) pendingGold[o.pg[i]] = o.pg[i + 1];
  const pendingDiscard = {};
  for (let i = 0; i < o.pd.length; i += 2) pendingDiscard[o.pd[i]] = o.pd[i + 1];
  const n = o.n.length;
  /* legacy blobs predate the shuffled order and used seat order */
  const base = o.so ? [...o.so].map(Number) : Array.from({ length: n }, (_, i) => i);
  const order = [...base, ...base.slice().reverse()];

  const g = {
    v: 1, code: o.c,
    seq: o.q || 0,
    /* legacy blobs have no cl — everyone starts unclaimed and re-picks a seat */
    hostTok: o.ht || "",
    players: o.n.map((nm, i) => ({ name: nm, color: o.co ? o.co[i] : i, claimed: !!(o.cl && o.cl[i]), lock: (o.lk && o.lk[i]) || "", tok: (o.tk && o.tk[i]) || "" })),
    board: { hexes, ports, robber: geo.hexes[o.rb].id },
    buildings, roads,
    map, ships, pendingGold,
    hands: o.h.map((x) => Object.fromEntries(RES.map((r, i) => [r, x[i]]))),
    bank: Object.fromEntries(RES.map((r, i) => [r, o.bk[i]])),
    devHands: o.dh.map((cards) => cards.map((c) => ({ type: D_LIST[c[0]], turn: c[1], used: !!c[2] }))),
    devDeck: o.dd.split("").map((d) => D_LIST[+d]),
    knights: o.kn,
    roadLen: o.n.map(() => 0),
    longestRoad: o.lr < 0 ? null : o.lr,
    longestRoadLen: o.ll,
    largestArmy: o.la < 0 ? null : o.la,
    turn: o.tu, turnNo: o.tn,
    rolls: o.rl ? o.rl.split(",").map(Number) : [],
    sevenAt: o.sa || 0,
    duckAt: o.da || 0,
    duckTo: o.dt || [],
    duckKind: MASCOTS[o.dk] ? o.dk : "duck",
    duckWord: (o.dw || "").slice(0, WORD_MAX),
    duckPhoto: /^[a-z0-9]{6,16}$/.test(o.dph || "") ? o.dph : "",
    chat: (o.cm || []).map(([p, m]) => ({ p, m })),
    phase: PH_LIST[o.ph],
    setupOrder: order, setupIdx: o.si,
    lastSetupVertex: o.lv < 0 ? null : VIDX[o.lv],
    dice: o.d || null,
    pendingDiscard,
    stealFrom: o.sf,
    robberReturn: PH_LIST[o.rr],
    freeRoads: o.fr,
    devPlayed: !!o.dp,
    vpBought: o.n.map((_, i) => (o.vb && o.vb[i]) || 0),
    trade: o.tr ? {
      from: o.tr[0], to: o.tr[1],
      give: Object.fromEntries(RES.map((r, i) => [r, o.tr[2 + i]])),
      want: Object.fromEntries(RES.map((r, i) => [r, o.tr[7 + i]])),
      at: o.tr[12] || 0,
    } : null,
    winner: o.w < 0 ? null : o.w,
    rematch: o.rm || "",
    wins: o.ws ? o.ws.split(",").map(Number) : o.n.map(() => 0),
    history: (o.hi || []).map((s) => {
      const [w, ord, t, c, k, cw, m] = s.split(":");
      if (!t) return { w: +w, o: ord };
      return {
        w: +w, o: ord, t: +t, c: +c,
        ...(k !== undefined && k !== "" ? { k: +k, cw } : {}),
        ...(MAP_LIST[m] ? { m: MAP_LIST[m] } : {}),
      };
    }),
    trophies: o.n.map((_, i) => CUPS.map((_, k) => (o.tp && o.tp[i] && o.tp[i][k]) || 0)),
    /* blobs from before arenas have no ar — the id is minted at the next rematch or rename */
    arena: { id: (o.ar && o.ar[0]) || "", name: (o.ar && o.ar[1]) || "" },
    gameNo: o.gn || 1,
    appV: o.av || 0,
    rules: o.ru ? { win: o.ru[0] || 10, friendly: !!o.ru[1], classic: !!o.ru[2], masters: !!o.ru[3] } : { win: 10, friendly: false, classic: false, masters: false },
    stats: o.st || o.n.map(() => [0, 0, 0]),
    seriesStats: o.ss || o.n.map(() => [0, 0, 0]),
    log: o.lg.map((m) => ({ t: 0, m })),
  };
  g.players.forEach((_, i) => { g.roadLen[i] = longestRoadFor(g, i); });
  return g;
}

/* gzip via CompressionStream, with a plain-base64 fallback */
const b64url = (bytes) => {
  let s = "";
  bytes.forEach((b) => { s += String.fromCharCode(b); });
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const unb64url = (str) => {
  const s = str.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(s + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
};

async function encodeGame(g) {
  const json = JSON.stringify(pack(g));
  if (typeof CompressionStream === "undefined") return "u" + b64url(new TextEncoder().encode(json));
  const cs = new CompressionStream("gzip");
  const w = cs.writable.getWriter();
  w.write(new TextEncoder().encode(json)); w.close();
  const buf = await new Response(cs.readable).arrayBuffer();
  return "z" + b64url(new Uint8Array(buf));
}
/* ---------- server sync ----------
   The server is a dumb versioned store: GET returns {v, blob}, PUT accepts
   only a strictly newer v (else 409 with the current state). v is g.seq. */
const apiUrl = (code) => new URL("/api/g/" + code, window.location.href).toString();
/* Every phone keeps the newest blob it has seen per game, so any player can
   silently restore a game the server lost in a restart or redeploy. */
const blobKey = (code) => "harbor-blob-" + code;
function cacheBlob(code, v, blob) {
  if (!Number.isInteger(v) || typeof blob !== "string" || !blob) return;
  try {
    const cur = JSON.parse(window.localStorage.getItem(blobKey(code)) || "null");
    if (!cur || v > cur.v) window.localStorage.setItem(blobKey(code), JSON.stringify({ v, blob }));
  } catch { /* best effort */ }
}
function cachedBlob(code) {
  try { return JSON.parse(window.localStorage.getItem(blobKey(code)) || "null"); } catch { return null; }
}

async function serverGet(code) {
  try {
    const r = await fetchT(apiUrl(code));
    if (!r.ok) return null;
    const j = await r.json();
    if (typeof j.blob !== "string" || !j.blob) return null; // e.g. {unchanged:true}
    cacheBlob(code, j.v, j.blob);
    return j;
  } catch { return null; }
}

/* push this phone's backup of a lost game back onto the server */
async function restoreGame(code) {
  const c = cachedBlob(code);
  if (!c) return null;
  try {
    await fetchT(apiUrl(code), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ v: c.v, blob: c.blob }),
    });
  } catch { return null; }
  return c;
}
/* the server pings the crew about a new message without reading the blob:
   it only sees a count (to notice a new one) and a one-line preview */
function chatMeta(g) {
  const chat = g.chat || [];
  const last = chat[chat.length - 1];
  if (!last) return { chat: 0 };
  const text = /^\[\[img:/.test(last.m) ? "📷 sent a photo" : last.m.slice(0, 120);
  return { chat: chat.length, chatFrom: pname(g, last.p), chatText: text };
}
async function serverPut(g, by) {
  const blob = await encodeGame(g);
  /* meta lets the server ping whoever is up next without reading the blob */
  const meta = {
    by: by == null ? -1 : by,
    turn: g.turn, tn: g.turnNo,
    discard: Object.keys(g.pendingDiscard || {}).map(Number),
    gold: Object.keys(g.pendingGold || {}).map(Number),
    winner: g.winner == null ? null : g.winner,
    winnerName: g.winner == null ? null : pname(g, g.winner),
    tradeTo: g.trade ? g.trade.to : null,
    rematch: g.rematch || null,
    /* the server heads pings with this; cup games add the cup's name */
    arena: [g.arena?.name, cupOf(g) >= 0 ? CUPS[cupOf(g)].name : ""].filter(Boolean).join(" · ") || null,
    ...chatMeta(g),
  };
  try {
    const r = await fetchT(apiUrl(g.code), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ v: g.seq || 0, blob, meta }),
    });
    if (r.ok) { cacheBlob(g.code, g.seq || 0, blob); return { ok: true }; }
    if (r.status === 409) return { ok: false, conflict: await r.json() };
    return { ok: false };
  } catch { return { ok: false, offline: true }; }
}

/* Casual protection only: the state is client-readable by design, so this
   hash keeps honest friends honest — it is not cryptography. */
const hashWord = (s) => {
  let h = 5381;
  for (const ch of s.trim().toLowerCase()) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return h.toString(36);
};

/* per-device identity token per game: lets a phone find its seat even after
   lobby seats shift, and lets a kick actually stick */
const tokKey = (code) => "harbor-tok-" + code;
function tokOf(code) {
  try { return window.localStorage.getItem(tokKey(code)) || ""; } catch { return ""; }
}
function makeTok(code) {
  let t = tokOf(code);
  if (t) return t;
  t = Array.from({ length: 8 }, () => "abcdefghjkmnpqrstuvwxyz23456789"[Math.floor(Math.random() * 31)]).join("");
  try { window.localStorage.setItem(tokKey(code), t); } catch { /* best effort */ }
  return t;
}
/* A rematch copies every seat's token forward, so a phone that reaches the
   new game any way other than the rematch button — a push, the home list, a
   link in the chat — still holds the key to its seat, filed under an older
   game's code. Find it, and file it under this one too. */
function seatByTok(g) {
  try {
    const ls = window.localStorage;
    let t = tokOf(g.code);
    if (!t) {
      const toks = new Set(g.players.map((p) => p.tok).filter(Boolean));
      for (let i = 0; i < ls.length && !t; i++) {
        const k = ls.key(i);
        if (k && k.startsWith("harbor-tok-") && toks.has(ls.getItem(k))) t = ls.getItem(k);
      }
      if (t) ls.setItem(tokKey(g.code), t);
    }
    const idx = t ? g.players.findIndex((p) => p.tok === t) : -1;
    return idx >= 0 ? idx : null;
  } catch { return null; }
}

/* the last game of an arena whose ending this phone has actually looked at —
   so a rematch opened cold can say how the one before it ended */
const sawEndKey = (arenaId) => "harbor-sawend-" + arenaId;
function sawEnd(arenaId) {
  try { return +(window.localStorage.getItem(sawEndKey(arenaId)) || 0); } catch { return 0; }
}
function markSawEnd(arenaId, gameNo) {
  if (!arenaId) return;
  try { if (gameNo > sawEnd(arenaId)) window.localStorage.setItem(sawEndKey(arenaId), String(gameNo)); } catch { /* best effort */ }
}

/* a synthesised quack: two short falling honks. Best-effort — iOS only lets
   audio out after the person has tapped something, and jsdom has no ears. */
function playQuack(mascot = "duck") {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    window.__hbAC = window.__hbAC || new AC();
    const ctx = window.__hbAC;
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    const t0 = ctx.currentTime;
    const tone = (type, f0, f1, dt, dur, vol, wob) => {
      const o = ctx.createOscillator(), gn = ctx.createGain();
      o.type = type; o.frequency.setValueAtTime(f0, t0 + dt);
      o.frequency.exponentialRampToValueAtTime(f1, t0 + dt + dur);
      if (wob) { const l = ctx.createOscillator(), lg = ctx.createGain(); l.frequency.setValueAtTime(wob[0], t0); lg.gain.setValueAtTime(wob[1], t0); l.connect(lg); lg.connect(o.frequency); l.start(t0 + dt); l.stop(t0 + dt + dur + 0.05); }
      gn.gain.setValueAtTime(0.0001, t0 + dt);
      gn.gain.exponentialRampToValueAtTime(vol, t0 + dt + 0.03);
      gn.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + dur);
      o.connect(gn); gn.connect(ctx.destination);
      o.start(t0 + dt); o.stop(t0 + dt + dur + 0.05);
    };
    if (mascot === "goat") { tone("sawtooth", 440, 330, 0, 0.55, 0.2, [9, 25]); return; }       // a wobbly bleat
    if (mascot === "gull") { tone("triangle", 1500, 900, 0, 0.14, 0.18); tone("triangle", 1400, 800, 0.17, 0.16, 0.18); return; } // two sharp cries
    if (mascot === "heli") { tone("square", 70, 65, 0, 0.9, 0.1, [11, 30]); return; }            // chopping rotor
    if (mascot === "photo") { tone("triangle", 500, 1150, 0, 0.16, 0.18); tone("triangle", 1150, 420, 0.2, 0.26, 0.18); return; } // a wolf whistle
    if (mascot === "drone") {
      // a rotor buzz: low square wave with a wobble, swelling then fading
      const o = ctx.createOscillator(), gn = ctx.createGain(), lfo = ctx.createOscillator(), lg = ctx.createGain();
      o.type = "square"; o.frequency.setValueAtTime(95, t0);
      lfo.frequency.setValueAtTime(28, t0); lg.gain.setValueAtTime(12, t0);
      lfo.connect(lg); lg.connect(o.frequency);
      gn.gain.setValueAtTime(0.0001, t0);
      gn.gain.exponentialRampToValueAtTime(0.12, t0 + 0.08);
      gn.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.55);
      o.connect(gn); gn.connect(ctx.destination);
      o.start(t0); lfo.start(t0); o.stop(t0 + 0.6); lfo.stop(t0 + 0.6);
      return;
    }
    [[320, 0, 0.12], [260, 0.15, 0.2]].forEach(([f, dt, dur]) => {
      const o = ctx.createOscillator(), gn = ctx.createGain();
      o.type = "sawtooth";
      o.frequency.setValueAtTime(f, t0 + dt);
      o.frequency.exponentialRampToValueAtTime(f * 0.55, t0 + dt + dur);
      gn.gain.setValueAtTime(0.0001, t0 + dt);
      gn.gain.exponentialRampToValueAtTime(0.22, t0 + dt + 0.02);
      gn.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + dur);
      o.connect(gn); gn.connect(ctx.destination);
      o.start(t0 + dt); o.stop(t0 + dt + dur + 0.03);
    });
  } catch { /* silent pond */ }
}

const seatKey = (code) => "harbor-seat-" + code;
function knownSeat(code) {
  try { const s = window.localStorage.getItem(seatKey(code)); return s == null ? null : +s; } catch { return null; }
}
function rememberSeat(code, i) {
  try { window.localStorage.setItem(seatKey(code), String(i)); } catch { /* best effort */ }
}

/* the lobby: every game this phone has sat down in */
function knownGames() {
  try { return JSON.parse(window.localStorage.getItem("harbor-games") || "[]"); } catch { return []; }
}
function rememberGame(code) {
  try {
    const list = knownGames().filter((g) => g.code !== code);
    list.unshift({ code, t: Date.now() });
    window.localStorage.setItem("harbor-games", JSON.stringify(list.slice(0, 40)));
  } catch { /* best effort */ }
}
function forgetGame(code) {
  try {
    window.localStorage.setItem("harbor-games", JSON.stringify(knownGames().filter((g) => g.code !== code)));
  } catch { /* best effort */ }
}

/* ---------- push notifications ---------- */
/* true when running as a browser tab rather than the installed app */
const inBrowserTab = () => {
  try {
    return !(window.navigator.standalone || window.matchMedia("(display-mode: standalone)").matches);
  } catch { return true; }
};

const pushSupported = () =>
  typeof window !== "undefined" && "serviceWorker" in window.navigator &&
  "PushManager" in window && "Notification" in window;

function vapidToBytes(b64url) {
  const s = b64url.replace(/-/g, "+").replace(/_/g, "/");
  const bin = window.atob(s + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
}

/* Subscribe (or quietly re-subscribe if the server's key rotated) and tell
   the server which seat this phone is. Safe to call repeatedly. */
async function syncPush(code, seat) {
  if (!pushSupported() || window.Notification.permission !== "granted") return false;
  try {
    const reg = await window.navigator.serviceWorker.ready;
    const { key } = await (await fetch(new URL("/api/push/key", window.location.href))).json();
    let sub = await reg.pushManager.getSubscription();
    if (sub) {
      const cur = sub.options.applicationServerKey && btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey)))
        .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      if (cur && cur !== key) { await sub.unsubscribe(); sub = null; }
    }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidToBytes(key) });
    await fetch(new URL("/api/push/sub/" + code, window.location.href), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ seat, sub: sub.toJSON() }),
    });
    return true;
  } catch { return false; }
}

async function decodeGame(str) {
  const tag = str[0], body = unb64url(str.slice(1));
  let json;
  if (tag === "z") {
    const ds = new DecompressionStream("gzip");
    const w = ds.writable.getWriter();
    w.write(body); w.close();
    json = await new Response(ds.readable).text();
  } else {
    json = new TextDecoder().decode(body);
  }
  return unpack(JSON.parse(json));
}

/* ============================================================
   UI
   ============================================================ */
const FONTS = `@import url('https://fonts.googleapis.com/css2?family=Oswald:wght@300;500;600&family=Spectral:ital,wght@0,400;0,600;1,400&display=swap');
@keyframes hbSlam{0%{transform:scale(2.6);opacity:0}55%{transform:scale(.92);opacity:1}75%{transform:scale(1.08)}100%{transform:scale(1)}}
@keyframes hbRise{0%{transform:translateY(3px) scale(.2);opacity:0}60%{transform:translateY(-.8px) scale(1.12);opacity:1}100%{transform:translateY(0) scale(1)}}
@keyframes hbThud{0%{transform:translateY(-14px) scale(1.5);opacity:0}55%{transform:translateY(1.4px) scale(.9);opacity:1}80%{transform:translateY(-.7px) scale(1.04)}100%{transform:translateY(0) scale(1)}}
@keyframes hbShake{0%,100%{transform:translate(0,0)}20%{transform:translate(-1.5px,1px)}40%{transform:translate(1.5px,-1px)}60%{transform:translate(-1px,-1px)}80%{transform:translate(1px,1px)}}
@keyframes hbDiePop{0%{transform:rotate(-14deg) scale(.4)}65%{transform:rotate(6deg) scale(1.15)}100%{transform:rotate(0) scale(1)}}
.hb-road{animation:hbSlam .42s cubic-bezier(.2,1.4,.4,1);transform-box:fill-box;transform-origin:center}
.hb-build{animation:hbRise .5s cubic-bezier(.2,1.4,.4,1);transform-box:fill-box;transform-origin:50% 100%}
.hb-robber{animation:hbThud .55s cubic-bezier(.3,1.3,.5,1)}
.hb-shake{animation:hbShake .4s ease-out}
.hb-die{animation:hbDiePop .45s cubic-bezier(.2,1.4,.4,1)}
@keyframes hbPulse{0%,100%{box-shadow:0 0 0 0 rgba(224,164,55,.55)}50%{box-shadow:0 0 0 5px rgba(224,164,55,0)}}
.hb-urgent{animation:hbPulse 1.3s ease-out infinite}
@keyframes hbRoar{0%,100%{transform:rotate(0)}15%{transform:rotate(-10deg) scale(1.07)}35%{transform:rotate(8deg) scale(1.14)}55%{transform:rotate(-7deg) scale(1.1)}78%{transform:rotate(4deg) scale(1.03)}}
.hb-wormroar{animation:hbRoar 1.2s ease-in-out;transform-box:fill-box;transform-origin:30% 95%}
@keyframes hbSpit{0%{transform:translate(0,0);opacity:1}100%{transform:translate(var(--sx),var(--sy));opacity:0}}
.hb-spit{animation:hbSpit .9s ease-out .15s forwards;opacity:0}
@keyframes hbFlap{0%{transform:scaleY(1) translateY(0)}100%{transform:scaleY(.68) translateY(-4px)}}
.hb-flap{display:inline-block;animation:hbFlap .24s ease-in-out infinite alternate;transform-origin:50% 80%}
@keyframes hbBlinkQ{0%,49%{opacity:1}50%,100%{opacity:0}}
.hb-quack{animation:hbBlinkQ 3s steps(1,end) infinite}`;
const dispFont = "'Oswald', 'Helvetica Neue', sans-serif";
const bodyFont = "'Spectral', Georgia, serif";

/* outdated shell: read-only until refreshed. Shown on every screen a game
   can be on — the seat picker once had no way out at all. */
function OutdatedBar({ flush }) {
  return (
    <div title="outdated-bar" style={{ padding: "10px 14px", background: "rgba(164,85,61,.25)", display: "flex", alignItems: "center", gap: 10,
      ...(flush ? { borderBottom: "1px solid #a4553d" } : { border: "1px solid #a4553d", borderRadius: 6, marginTop: 14 }) }}>
      <span style={{ flex: 1, fontSize: 13, lineHeight: 1.4 }}>
        Someone's playing on a newer Harbor. Refresh to catch up — until then this phone can only watch.
      </span>
      <Btn tone="go" onClick={() => (window.HARBOR_RELOAD || (() => window.location.reload()))()} style={{ padding: "8px 12px", fontSize: 12 }}>Refresh</Btn>
    </div>
  );
}
function Btn({ children, onClick, disabled, tone = "plain", style, title }) {
  const tones = {
    plain: { bg: "rgba(255,255,255,.06)", fg: C.parch, bd: C.line },
    go: { bg: C.gold, fg: "#20160a", bd: C.gold },
    warn: { bg: "rgba(192,90,63,.18)", fg: "#f0b9a8", bd: "#7a3527" },
  };
  const t = tones[tone];
  return (
    <button onClick={onClick} disabled={disabled} title={title} style={{
      background: disabled ? "rgba(255,255,255,.03)" : t.bg,
      color: disabled ? "rgba(239,230,210,.28)" : t.fg,
      border: `1px solid ${disabled ? "rgba(255,255,255,.07)" : t.bd}`,
      borderRadius: 5, padding: "9px 12px", fontFamily: dispFont, fontSize: 13,
      letterSpacing: ".06em", textTransform: "uppercase", cursor: disabled ? "default" : "pointer",
      WebkitTapHighlightColor: "transparent", ...style,
    }}>{children}</button>
  );
}
function Fireworks({ letter }) {
  const won = letter === "W";
  const pieces = useMemo(() => Array.from({ length: 60 }, (_, i) => ({
    left: Math.random() * 100,
    delay: Math.random() * 3,
    dur: won ? 2.8 + Math.random() * 2.6 : 3.6 + Math.random() * 3, // losses fall slower. heavier.
    color: won
      ? [C.gold, C.parch, "#e8c76a", PC[0].hex][i % 4]
      : ["#6d7a84", "#8b96a0", "#a4553d", "#4a555e"][i % 4],
    size: 13 + Math.random() * 11,
    drift: -50 + Math.random() * 100,
    spin: Math.random() < 0.5 ? 360 : -360,
  })), [won]);
  return (
    <div style={{ position: "fixed", inset: 0, pointerEvents: "none", zIndex: 70, overflow: "hidden" }}>
      <style>{"@keyframes hbFall{0%{transform:translateY(-8vh) translateX(0) rotate(0deg);opacity:1}85%{opacity:1}100%{transform:translateY(108vh) translateX(var(--dx)) rotate(var(--rot));opacity:.35}}"}</style>
      {pieces.map((p, i) => (
        <span key={i} style={{ position: "absolute", top: 0, left: p.left + "%",
          color: p.color, fontFamily: dispFont, fontWeight: 600, fontSize: p.size,
          textShadow: "0 1px 3px rgba(0,0,0,.6)", "--dx": p.drift + "px", "--rot": p.spin + "deg",
          animation: `hbFall ${p.dur}s linear ${p.delay}s infinite` }}>{letter}</span>
      ))}
    </div>
  );
}

/* the switch-game pills: a scrolling row, so five live games never shove the
   turn text off a phone screen */
function PillRow({ children }) {
  return (
    <div style={{ display: "flex", gap: 6, overflowX: "auto", flexShrink: 1, minWidth: 0, maxWidth: "60%",
      scrollbarWidth: "none", WebkitOverflowScrolling: "touch" }}>{children}</div>
  );
}
function GamePill({ o, onGo }) {
  return (
    <button title={"switch-" + o.code} onClick={() => onGo(o.code)}
      className={o.myTurn ? "hb-urgent" : undefined}
      style={{ background: o.myTurn ? "rgba(224,164,55,.22)" : "rgba(255,255,255,.05)",
        border: `1px solid ${o.myTurn ? C.gold : C.line}`, borderRadius: 5, padding: "4px 8px",
        color: o.myTurn ? C.gold : C.parchDim, fontFamily: dispFont, fontSize: 11,
        letterSpacing: ".08em", cursor: "pointer", flexShrink: 0 }}>
      ⇄ <span style={{ display: "inline-block", maxWidth: 88, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", verticalAlign: "bottom" }}>{o.arena || o.code}</span>{o.myTurn && <span style={{ color: C.gold }}> ●</span>}
    </button>
  );
}

/* a rainbow laid between two points in board space — objectBoundingBox
   gradients vanish on a perfectly horizontal or vertical road */
function RainbowDef({ id, x1, y1, x2, y2 }) {
  return (
    <linearGradient id={"rb-" + id} gradientUnits="userSpaceOnUse" x1={x1} y1={y1} x2={x2} y2={y2}>
      {RAINBOW.map((col, k) => <stop key={k} offset={`${(k * 100) / (RAINBOW.length - 1)}%`} stopColor={col} />)}
    </linearGradient>
  );
}

function Die({ n, hot }) {
  const PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
  return (
    <span className="hb-die" style={{ display: "inline-grid", gridTemplate: "repeat(3,1fr)/repeat(3,1fr)", width: 28, height: 28,
      background: "#f2ead6", borderRadius: 6, padding: 4, boxSizing: "border-box", gap: 1,
      border: "1px solid rgba(6,20,25,.45)", boxShadow: "0 1px 2px rgba(0,0,0,.4)" }}>
      {Array.from({ length: 9 }, (_, i) => (
        <span key={i} style={{ borderRadius: "50%", background: PIPS[n].includes(i) ? (hot ? C.rust : "#20262b") : "transparent" }} />
      ))}
    </span>
  );
}

/* a road, town, city or dev card as a small icon in a player's colour */
function PieceIcon({ kind, color, size = 26 }) {
  const gid = "pi-" + kind + "-" + color;
  const fill = color === MULTI ? `url(#${gid})` : (PC[color] || PC[0]).hex;
  const edge = "rgba(6,20,25,.75)";
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" style={{ display: "block", margin: "0 auto" }}>
      {color === MULTI && (
        <linearGradient id={gid} x1="0" y1="1" x2="1" y2="0">
          {RAINBOW.map((c, k) => <stop key={k} offset={`${(k * 100) / (RAINBOW.length - 1)}%`} stopColor={c} />)}
        </linearGradient>
      )}
      {kind === "road" && <rect x="2" y="7.5" width="16" height="5" rx="2.5" fill={fill} stroke={edge} strokeWidth="0.8" transform="rotate(-30 10 10)" />}
      {kind === "ship" && <g><path d="M2.5,12 L17.5,12 L14.5,17 L5.5,17 Z" fill={fill} stroke={edge} strokeWidth="0.8" /><path d="M9.5,10.5 L9.5,2.5 L16,10.5 Z" fill="#f2ead6" stroke={edge} strokeWidth="0.7" /></g>}
      {kind === "town" && <polygon points="4,17 4,9 10,3.5 16,9 16,17" fill={fill} stroke={edge} strokeWidth="0.8" />}
      {kind === "city" && <g><rect x="2.5" y="10" width="15" height="7.5" fill={fill} stroke={edge} strokeWidth="0.8" /><polygon points="2.5,10 7.5,4 12.5,10" fill={fill} stroke={edge} strokeWidth="0.8" /></g>}
      {kind === "point" && <polygon points="10,2 12.4,7.4 18.2,7.9 13.8,11.7 15.2,17.4 10,14.3 4.8,17.4 6.2,11.7 1.8,7.9 7.6,7.4" fill={fill} stroke={edge} strokeWidth="0.8" />}
      {kind === "dev" && <g><rect x="5" y="2.5" width="10" height="15" rx="1.5" fill={fill} stroke={edge} strokeWidth="0.8" /><text x="10" y="13.6" textAnchor="middle" fontSize="9" fontFamily={dispFont} fontWeight="600" fill="rgba(6,20,25,.8)">?</text></g>}
    </svg>
  );
}
/* each development card as its own little card face */
const DEV_INK = { knight: "#8a2f2a", vp: "#b8811c", road: "#7b4a26", plenty: "#3d7a3a", monopoly: "#6a3d9a" };
function DevIcon({ type, size = 26 }) {
  const ink = DEV_INK[type] || "#333";
  return (
    <svg width={size * 20 / 26} height={size} viewBox="0 0 20 26" style={{ display: "block", flexShrink: 0 }}>
      <rect x="1" y="1" width="18" height="24" rx="2.6" fill="#f2ead6" stroke="rgba(6,20,25,.75)" strokeWidth="0.9" />
      <rect x="2.6" y="2.6" width="14.8" height="20.8" rx="1.6" fill="none" stroke={ink} strokeWidth="0.6" opacity="0.5" />
      {type === "knight" && <g fill={ink}>
        <polygon points="10,4 11.7,7.2 11.7,15.4 8.3,15.4 8.3,7.2" />
        <rect x="5.4" y="15.4" width="9.2" height="1.9" rx="0.6" />
        <rect x="9.1" y="17.3" width="1.8" height="3.4" />
        <circle cx="10" cy="21.4" r="1.35" /></g>}
      {type === "vp" && <polygon fill={ink} transform="translate(10 13.4) scale(.74) translate(-10 -10)"
        points="10,2 12.4,7.4 18.2,7.9 13.8,11.7 15.2,17.4 10,14.3 4.8,17.4 6.2,11.7 1.8,7.9 7.6,7.4" />}
      {type === "road" && <g fill={ink} transform="rotate(-32 10 13)">
        <rect x="3.6" y="8.6" width="12.8" height="3.1" rx="1.5" />
        <rect x="3.6" y="14.3" width="12.8" height="3.1" rx="1.5" /></g>}
      {type === "plenty" && <g>
        <circle cx="7.6" cy="10" r="3.3" fill={ink} /><circle cx="12.4" cy="10" r="3.3" fill={ink} opacity="0.7" />
        <text x="10" y="21.6" textAnchor="middle" fontSize="7.4" fontFamily={dispFont} fontWeight="700" fill={ink}>+2</text></g>}
      {type === "monopoly" && <g fill={ink} stroke="#f2ead6" strokeWidth="0.7">
        <rect x="7.2" y="7" width="5.6" height="9" rx="1" transform="rotate(-24 10 19)" />
        <rect x="7.2" y="7" width="5.6" height="9" rx="1" transform="rotate(24 10 19)" />
        <rect x="7.2" y="6" width="5.6" height="9" rx="1" /></g>}
    </svg>
  );
}
/* which island to play: one button per map, the blurb of the chosen one below */
function MapPick({ value, onChange }) {
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ display: "flex", gap: 6 }}>
        {MAP_LIST.map((m) => (
          <button key={m} title={"map-" + m} onClick={() => onChange(m)} style={{ flex: 1,
            background: value === m ? "rgba(224,164,55,.16)" : "rgba(255,255,255,.04)",
            border: `1px solid ${value === m ? C.gold : C.line}`, color: value === m ? C.gold : C.parchDim,
            borderRadius: 5, padding: "9px", fontFamily: dispFont, fontSize: 13, cursor: "pointer" }}>{MAPS[m].name}</button>
        ))}
      </div>
      <div style={{ marginTop: 6, color: C.parchDim, fontSize: 12, lineHeight: 1.5 }}>{(MAPS[value] || MAPS.classic).blurb}</div>
    </div>
  );
}
/* the win target: one row, down and up, any whole number in range */
function WinStepper({ value, min, onChange }) {
  const side = (title, label, to, ok) => (
    <button title={title} disabled={!ok} onClick={() => onChange(to)} style={{ width: 52,
      background: "rgba(255,255,255,.04)", border: `1px solid ${C.line}`, color: C.parch, opacity: ok ? 1 : 0.3,
      borderRadius: 5, padding: "9px 0", fontFamily: dispFont, fontSize: 18, cursor: ok ? "pointer" : "default" }}>{label}</button>
  );
  return (
    <div style={{ display: "flex", gap: 6, marginBottom: 8, alignItems: "stretch" }}>
      {side("win-down", "−", value - 1, value - 1 >= min)}
      <div title="win-target" style={{ flex: 1, textAlign: "center", background: "rgba(224,164,55,.16)", border: `1px solid ${C.gold}`,
        color: C.gold, borderRadius: 5, padding: "9px", fontFamily: dispFont, fontSize: 15 }}>First to {value}</div>
      {side("win-up", "+", value + 1, value + 1 <= WIN_MAX)}
    </div>
  );
}
function Eyebrow({ children }) {
  return <div style={{ fontFamily: dispFont, fontSize: 10, letterSpacing: ".22em",
    textTransform: "uppercase", color: C.parchDim, marginBottom: 6 }}>{children}</div>;
}
/* one chip per resource, five across on any phone: icon and count on top,
   the name in small caps beneath so the row never wraps */
function Chip({ res, n }) {
  return (
    <span title={`chip-${res}`} style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", alignItems: "center",
      background: "rgba(255,255,255,.05)", border: `1px solid ${C.line}`, borderRadius: 4, padding: "4px 2px 3px",
      fontFamily: dispFont, color: C.parch }}>
      <span style={{ fontSize: 14, lineHeight: 1.2, whiteSpace: "nowrap" }}>
        {RES_ICON[res]} <b style={{ fontWeight: 600, fontSize: 16 }}>{n}</b></span>
      <span style={{ fontSize: 9, letterSpacing: ".14em", textTransform: "uppercase", color: C.parchDim, marginTop: 1 }}>{RES_LABEL[res]}</span>
    </span>
  );
}
function HandStrip({ hand }) {
  return (
    <div style={{ marginBottom: 14 }}>
      <Eyebrow>Your hand — {handTotal(hand)} cards</Eyebrow>
      <div style={{ display: "flex", gap: 6 }}>
        {RES.map((r) => <Chip key={r} res={r} n={hand[r]} />)}
      </div>
    </div>
  );
}

/* played dev cards are public information, like face-up cards on the table */
function playedSummary(g, i) {
  const counts = {};
  g.devHands[i].filter((c) => c.used).forEach((c) => { counts[c.type] = (counts[c.type] || 0) + 1; });
  return Object.entries(counts).map(([t, n]) => `${DEV_LABEL[t]}${n > 1 ? ` ×${n}` : ""}`).join(" · ");
}

function ResStepper({ value, max, onChange }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {RES.map((r) => (
        <div key={r} style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 15 }}>{RES_ICON[r]}</span>
          <span style={{ flex: 1, fontFamily: dispFont, fontSize: 13, color: C.parch, letterSpacing: ".05em" }}>
            {RES_LABEL[r]}<span style={{ color: C.parchDim, fontSize: 11 }}> / {max[r] ?? 0}</span>
          </span>
          <Btn onClick={() => onChange(r, Math.max(0, (value[r] || 0) - 1))} disabled={(value[r] || 0) <= 0} style={{ padding: "4px 11px" }}>−</Btn>
          <span style={{ width: 22, textAlign: "center", fontFamily: dispFont, fontSize: 16, color: C.parch }}>{value[r] || 0}</span>
          <Btn onClick={() => onChange(r, (value[r] || 0) + 1)} disabled={(value[r] || 0) >= (max[r] ?? 0)} style={{ padding: "4px 11px" }}>+</Btn>
        </div>
      ))}
    </div>
  );
}
function Sheet({ title, onClose, children, footer }) {
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(4,12,16,.7)", zIndex: 60,
      display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: C.panel, border: `1px solid ${C.line}`,
        borderBottom: "none", borderRadius: "10px 10px 0 0", width: "100%", maxWidth: 520, padding: 16,
        paddingBottom: "calc(16px + env(safe-area-inset-bottom))",
        maxHeight: "82vh", overflowY: "auto" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <div style={{ fontFamily: dispFont, fontSize: 15, letterSpacing: ".12em", textTransform: "uppercase", color: C.parch }}>{title}</div>
          <button onClick={onClose} style={{ background: "none", border: "none", color: C.parchDim, fontSize: 22, cursor: "pointer" }}>×</button>
        </div>
        {children}
        {footer && <div style={{ marginTop: 14, display: "flex", gap: 8 }}>{footer}</div>}
      </div>
    </div>
  );
}
function BuildRow({ label, cost, note, disabled, active, onClick }) {
  return (
    <button onClick={disabled ? undefined : onClick} disabled={disabled} style={{
      display: "flex", alignItems: "center", justifyContent: "space-between", textAlign: "left",
      background: active ? "rgba(224,164,55,.14)" : "rgba(255,255,255,.04)",
      border: `1px solid ${active ? C.gold : C.line}`, borderRadius: 6, padding: "10px 12px",
      opacity: disabled ? 0.38 : 1, cursor: disabled ? "default" : "pointer", width: "100%" }}>
      <span>
        <span style={{ fontFamily: dispFont, fontSize: 14, letterSpacing: ".1em", textTransform: "uppercase", color: C.parch }}>{label}</span>
        <span style={{ display: "block", color: C.parchDim, fontSize: 12, fontFamily: bodyFont }}>{cost}</span>
      </span>
      <span style={{ color: C.parchDim, fontFamily: dispFont, fontSize: 12 }}>{note}</span>
    </button>
  );
}

/* Shai-Hulud rises from the desert. Bless the Maker and His water. */
function Worm({ cx, cy, roar }) {
  const segs = [
    { x: -2.7, y: 4.0, r: 2.1 },
    { x: -2.3, y: 2.2, r: 2.0 },
    { x: -1.3, y: 0.7, r: 1.9 },
    { x: 0.1, y: -0.5, r: 1.85 },
  ];
  const hx = cx + 1.7, hy = cy - 1.9, hr = 2.5;
  const teeth = Array.from({ length: 10 }, (_, i) => {
    const a = (Math.PI * 2 * i) / 10;
    return {
      x1: hx + Math.cos(a) * 1.55, y1: hy + Math.sin(a) * 1.55,
      x2: hx + Math.cos(a) * 0.55, y2: hy + Math.sin(a) * 0.55,
    };
  });
  return (
    <g className={roar ? "worm hb-wormroar" : "worm"} style={{ pointerEvents: "none" }}>
      <ellipse cx={cx - 2.7} cy={cy + 4.9} rx="3.1" ry="0.9" fill="rgba(96,74,40,.45)" />
      {roar && [[-4, -6], [-1.5, -7], [1.5, -6.5], [4, -5], [2.5, -8]].map(([sx, sy], i) => (
        <circle key={i} className="hb-spit" cx={hx} cy={hy} r={0.45 + (i % 3) * 0.15}
          fill={i % 2 ? "#e8d9ae" : "#bfa76f"} style={{ "--sx": sx + "px", "--sy": sy + "px" }} />
      ))}
      {segs.map((s, i) => (
        <circle key={i} cx={cx + s.x} cy={cy + s.y} r={s.r}
          fill={i % 2 ? "#c9b37e" : "#bfa76f"} stroke="rgba(62,46,22,.6)" strokeWidth="0.3" />
      ))}
      <circle cx={hx} cy={hy} r={hr} fill="#c9b37e" stroke="rgba(62,46,22,.7)" strokeWidth="0.35" />
      <circle cx={hx} cy={hy} r="1.7" fill="#231709" />
      {teeth.map((t, i) => (
        <line key={i} x1={t.x1} y1={t.y1} x2={t.x2} y2={t.y2} stroke="#e8d9ae" strokeWidth="0.26" />
      ))}
      <circle cx={hx} cy={hy} r="0.45" fill="#0d0803" />
    </g>
  );
}

/* board is unchanged from the shared-storage build */
function Board({ g, sel, onPick, pending }) {
  const b = g.board;
  const GEO = geoOf(g), { vI, eI } = GEO;
  const box = mapOf(g).box || GEO.box;
  const opts = sel ? sel.options : null;
  const roadPath = (e) => {
    const [a, c] = ends(e);
    const p1 = GEO.vertexPos[a], p2 = GEO.vertexPos[c];
    const dx = p2.x - p1.x, dy = p2.y - p1.y;
    return { x1: p1.x + dx * 0.16, y1: p1.y + dy * 0.16, x2: p2.x - dx * 0.16, y2: p2.y - dy * 0.16 };
  };
  return (
    <svg viewBox={box.join(" ")} preserveAspectRatio="xMidYMid meet"
      style={{ width: "100%", maxHeight: "52vh", display: "block", margin: "0 auto" }}>
      <defs>
        <radialGradient id="seaG" cx="50%" cy="45%" r="70%">
          <stop offset="0%" stopColor={C.sea} /><stop offset="100%" stopColor={C.seaDeep} />
        </radialGradient>
      </defs>
      <rect x={box[0]} y={box[1]} width={box[2]} height={box[3]} fill="url(#seaG)" />
      {/* open water first, so the port discs sit on top of it */}
      {b.hexes.filter((h) => h.terrain === "sea").map((h) => (
        <polygon key={h.id} points={hexCorners(h.cx, h.cy).map((p) => p.join(",")).join(" ")}
          fill={HEX_FILL.sea} stroke="rgba(120,190,215,.16)" strokeWidth="0.4" />
      ))}
      {b.ports.map((pt, i) => {
        const px = pt.px, py = pt.py;
        return (
          <g key={i}>
            {pt.verts.map((v) => (
              <line key={v} x1={px} y1={py} x2={GEO.vertexPos[v].x} y2={GEO.vertexPos[v].y}
                stroke="rgba(224,164,55,.35)" strokeWidth="0.5" strokeDasharray="1.4 1" />
            ))}
            {pt.type === "any" ? (
              /* a 3:1 trades anything, so it wears every colour — the old gold
                 ring kept getting read as the wheat port */
              <g className="port31">
                <circle cx={px} cy={py} r="3.6" fill={C.seaDeep} />
                {MULTI_SET.map((col, k) => {
                  const a0 = (Math.PI * 2 * k) / MULTI_SET.length - Math.PI / 2;
                  const a1 = (Math.PI * 2 * (k + 1)) / MULTI_SET.length - Math.PI / 2;
                  const p0 = [px + 3.6 * Math.cos(a0), py + 3.6 * Math.sin(a0)];
                  const p1 = [px + 3.6 * Math.cos(a1), py + 3.6 * Math.sin(a1)];
                  return <path key={k} d={`M ${p0[0]} ${p0[1]} A 3.6 3.6 0 0 1 ${p1[0]} ${p1[1]}`}
                    fill="none" stroke={col} strokeWidth="0.9" />;
                })}
              </g>
            ) : (
              <circle cx={px} cy={py} r="3.6" fill={C.seaDeep} stroke={RES_COLOR[pt.type]} strokeWidth="0.9" />
            )}
            <text x={px} y={py + 1.3} textAnchor="middle" fontSize="3.2" fontFamily={dispFont} fontWeight="600"
              fill={pt.type === "any" ? C.parch : RES_COLOR[pt.type]}>{pt.type === "any" ? "3:1" : "2:1"}</text>
          </g>
        );
      })}
      {b.hexes.filter((h) => h.terrain !== "sea").map((h) => {
        const pts = hexCorners(h.cx, h.cy).map((p) => p.join(",")).join(" ");
        const target = sel && sel.kind === "robber" && opts.has(h.id);
        return (
          <g key={h.id}>
            <polygon points={pts} fill={HEX_FILL[h.terrain]} stroke="rgba(6,20,25,.55)" strokeWidth="0.6" />
            {h.terrain === "desert" ? (
              /* keyed per roll so the worm throws its fit exactly once per seven */
              <Worm key={"worm-" + (g.rolls?.length || 0)} cx={h.cx} cy={h.cy}
                roar={g.rolls?.length > 0 && g.rolls[g.rolls.length - 1] === 7} />
            ) : b.robber !== h.id && (
              <text x={h.cx} y={h.cy - 4.9} textAnchor="middle" fontSize="4"
                style={{ pointerEvents: "none" }}>{TERRAIN_ICON[h.terrain]}</text>
            )}
            {h.number && (
              <g>
                <circle cx={h.cx} cy={h.cy} r="4.1" fill="#f2ead6" stroke="rgba(6,20,25,.35)" strokeWidth="0.4" />
                <text x={h.cx} y={h.cy + 0.4} textAnchor="middle" fontSize="4.4" fontFamily={dispFont} fontWeight="600"
                  fill={pips(h.number) === 5 ? C.rust : "#2a2118"}>{h.number}</text>
                <text x={h.cx} y={h.cy + 3.3} textAnchor="middle" fontSize="2.6"
                  fill={pips(h.number) === 5 ? C.rust : "#5c5041"}>{"•".repeat(pips(h.number))}</text>
              </g>
            )}
            {b.robber === h.id && (
              /* outer g positions, inner g animates — a CSS transform on one
                 element would stomp the positional attribute. On the desert
                 he steps aside; nobody stands on the worm. */
              <g transform={h.terrain === "desert" ? `translate(${h.cx - 3.6} ${h.cy + 1.2})` : `translate(${h.cx} ${h.cy})`}>
                <g className="hb-robber">
                  <ellipse cx="0" cy="-5.6" rx="2.2" ry="2.9" fill="#141414" stroke="#000" strokeWidth="0.3" />
                  <circle cx="0" cy="-8.3" r="1.5" fill="#141414" />
                </g>
              </g>
            )}
            {target && <polygon points={pts}
              fill={pending && pending.id === h.id ? "rgba(239,230,210,.3)" : "rgba(224,164,55,.22)"}
              stroke={pending && pending.id === h.id ? C.parch : C.gold}
              strokeWidth={pending && pending.id === h.id ? 1.4 : 0.9}
              style={{ cursor: "pointer" }} onClick={() => onPick(h.id)} />}
          </g>
        );
      })}
      {/* stable keys mean existing pieces never remount — only a NEW piece
          runs its mount animation (the slam / the build) */}
      {Object.entries(g.roads).map(([e, owner]) => {
        const r = roadPath(e);
        const c = g.players[owner].color;
        return (
          <g key={e}>
            {c === MULTI && <RainbowDef id={"e" + eI[e]} x1={r.x1} y1={r.y1} x2={r.x2} y2={r.y2} />}
            <line className="hb-road" x1={r.x1} y1={r.y1} x2={r.x2} y2={r.y2} stroke={pieceFill(c, "e" + eI[e])}
              strokeWidth="2.1" strokeLinecap="round" />
          </g>
        );
      })}
      {/* a ship: a thin wake along its edge and a little boat at the middle */}
      {Object.entries(g.ships || {}).map(([e, owner]) => {
        const r = roadPath(e);
        const c = g.players[owner].color;
        const col = pieceFill(c, "s" + eI[e]);
        const mx = (r.x1 + r.x2) / 2, my = (r.y1 + r.y2) / 2;
        return (
          <g key={"s" + e} className="hb-ship">
            {c === MULTI && <RainbowDef id={"s" + eI[e]} x1={mx - 2.6} y1={my + 1} x2={mx + 2.6} y2={my - 3} />}
            <line x1={r.x1} y1={r.y1} x2={r.x2} y2={r.y2} stroke={col} strokeWidth="0.9" strokeLinecap="round" strokeDasharray="1.2 1.1" />
            <g className="hb-build">
              <path d={`M ${mx - 2.6} ${my + 0.3} L ${mx + 2.6} ${my + 0.3} L ${mx + 1.6} ${my + 1.9} L ${mx - 1.6} ${my + 1.9} Z`}
                fill={col} stroke="rgba(6,20,25,.8)" strokeWidth="0.4" />
              <path d={`M ${mx - 0.2} ${my - 0.1} L ${mx - 0.2} ${my - 3.4} L ${mx + 2.1} ${my - 0.1} Z`}
                fill="#f2ead6" stroke="rgba(6,20,25,.8)" strokeWidth="0.35" />
            </g>
          </g>
        );
      })}
      {Object.entries(g.buildings).map(([v, bl]) => {
        const p = GEO.vertexPos[v];
        const c = g.players[bl.owner].color;
        const col = pieceFill(c, "v" + vI[v]);
        const def = c === MULTI && <RainbowDef id={"v" + vI[v]} x1={p.x - 2.8} y1={p.y + 2} x2={p.x + 2.8} y2={p.y - 3} />;
        return bl.type === "settlement" ? (
          <g key={v}>
            {def}
            <polygon className="hb-build" points={`${p.x - 2},${p.y + 2} ${p.x - 2},${p.y - 0.6} ${p.x},${p.y - 2.6} ${p.x + 2},${p.y - 0.6} ${p.x + 2},${p.y + 2}`}
              fill={col} stroke="rgba(6,20,25,.75)" strokeWidth="0.45" />
          </g>
        ) : (
          <g key={v + bl.type} className="hb-build">
            {def}
            <rect x={p.x - 2.8} y={p.y - 1.2} width="5.6" height="3.4" fill={col} stroke="rgba(6,20,25,.75)" strokeWidth="0.45" />
            <polygon points={`${p.x - 2.8},${p.y - 1.2} ${p.x},${p.y - 3.6} ${p.x + 2.8},${p.y - 1.2}`}
              fill={col} stroke="rgba(6,20,25,.75)" strokeWidth="0.45" />
          </g>
        );
      })}
      {sel && (sel.kind === "road" || sel.kind === "ship") && [...opts].map((e) => {
        const r = roadPath(e);
        const aimed = pending && pending.id === e;
        return (
          <g key={e}>
            <line x1={r.x1} y1={r.y1} x2={r.x2} y2={r.y2} stroke={aimed ? C.parch : C.gold}
              strokeWidth={aimed ? 2 : 1.1} opacity={aimed ? 1 : 0.75} strokeDasharray={aimed ? "none" : "1.6 1.2"} />
            <line x1={r.x1} y1={r.y1} x2={r.x2} y2={r.y2} stroke="transparent" strokeWidth="6"
              style={{ cursor: "pointer" }} onClick={() => onPick(e)} />
          </g>
        );
      })}
      {sel && (sel.kind === "town" || sel.kind === "city") && [...opts].map((v) => {
        const p = GEO.vertexPos[v];
        const aimed = pending && pending.id === v;
        return (
          <g key={v}>
            <circle cx={p.x} cy={p.y} r={aimed ? 3.2 : 2.4} fill={aimed ? "rgba(239,230,210,.55)" : "rgba(224,164,55,.3)"}
              stroke={aimed ? C.parch : C.gold} strokeWidth={aimed ? 1.1 : 0.8} />
            <circle cx={p.x} cy={p.y} r="5.2" fill="transparent" style={{ cursor: "pointer" }} onClick={() => onPick(v)} />
          </g>
        );
      })}
    </svg>
  );
}

/* ============================================================
   App — one invite link, one seat per phone, server keeps sync
   ============================================================ */
export default function App() {
  const [g, setG] = useState(null);
  const [seat, setSeat] = useState(null);
  const [sel, setSel] = useState(null);
  const [modal, setModal] = useState(null);
  const [tab, setTab] = useState("build");
  const [note, setNote] = useState("");
  const [myName, setMyName] = useState("");
  const [myCount, setMyCount] = useState(4);
  const [myWin, setMyWin] = useState(10);
  const [myFriendly, setMyFriendly] = useState(false);
  const [myClassic, setMyClassic] = useState(false);
  const [myMap, setMyMap] = useState("classic");
  const [myMasters, setMyMasters] = useState(false);
  const [nextMap, setNextMap] = useState(null); // the island picked for the rematch; null = same again
  const [nextExtra, setNextExtra] = useState(false); // the rematch opens one more seat for a newcomer
  const [spectate, setSpectate] = useState(false);
  const [, setSawTick] = useState(0); // re-render once the "last game" card is dismissed
  const [claimName, setClaimName] = useState("");
  const [joining, setJoining] = useState(null); // the seat a claim is in flight for
  const [joinCode, setJoinCode] = useState("");
  const [rejoinSel, setRejoinSel] = useState(null);
  const [rejoinWord, setRejoinWord] = useState("");
  const [booting, setBooting] = useState(true);
  const [lobby, setLobby] = useState(null);
  const [others, setOthers] = useState([]);
  const [chatSeen, setChatSeen] = useState(0);
  const [mascotPick, setMascotPick] = useState(() => myMascot());
  const [extended, setExtended] = useState(() => myExtended());
  const [lefty, setLefty] = useState(() => myLefty());
  const [railShut, setRailShut] = useState(-1); // the turn number the thumb rail was closed on

  /* remember how much of the chat this phone has read */
  useEffect(() => {
    if (!g) return;
    const key = "harbor-chatseen-" + g.code;
    if (modal?.k === "chat") {
      const n = g.chat?.length || 0;
      setChatSeen(n);
      try { window.localStorage.setItem(key, String(n)); } catch { /* best effort */ }
    } else {
      try { setChatSeen(+(window.localStorage.getItem(key) || 0)); } catch { /* fine */ }
    }
  }, [g, modal]);
  const [pushReady, setPushReady] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [pending, setPending] = useState(null);
  const [shaking, setShaking] = useState(false);
  const pieceCount = useRef(0);

  /* the board shakes when any piece lands — yours or theirs */
  useEffect(() => {
    if (!g) { pieceCount.current = 0; return; }
    const n = Object.keys(g.roads).length + Object.keys(g.buildings).length + Object.keys(g.ships || {}).length;
    const grew = pieceCount.current > 0 && n > pieceCount.current;
    pieceCount.current = n;
    if (grew) {
      setShaking(true);
      const t = setTimeout(() => setShaking(false), 450);
      return () => clearTimeout(t);
    }
  }, [g]);
  const [gains, setGains] = useState(null);
  const prevRollRef = useRef(null);
  const prevTradeRef = useRef(null);
  const gRef = useRef(null);
  gRef.current = g;

  const setHashCode = (code) => {
    // path URLs let the server serve live link previews; file:// and
    // sandboxed frames refuse replaceState, so fall back to the hash
    try { window.history.replaceState(null, "", "/g/" + code); }
    catch { try { window.location.hash = "g=" + code; } catch { /* nothing else to try */ } }
  };

  const adopt = (loaded) => {
    setG(loaded);
    let s = knownSeat(loaded.code);
    if (s == null || !loaded.players[s]) {
      s = seatByTok(loaded);
      if (s != null) rememberSeat(loaded.code, s);
    }
    if (s != null && loaded.players[s]) { setSeat(s); rememberGame(loaded.code); }
  };

  const loadByCode = async (code) => {
    let res = await serverGet(code);
    if (!res) {
      // the server may have restarted — restore from this phone's backup
      const c = await restoreGame(code);
      if (c) res = c;
    }
    if (!res) {
      setNote("Game " + code + " isn't on the server right now — probably a server restart. It comes back the moment anyone who was in the game opens Harbor on their phone, so ask in the chat, then tap the link again.");
      return false;
    }
    try {
      const loaded = await decodeGame(res.blob);
      loaded.seq = Math.max(loaded.seq || 0, res.v || 0); // server's v wins
      adopt(loaded);
      setHashCode(code);
      return true;
    } catch { setNote("Game " + code + " couldn't be read from the server."); return false; }
  };

  /* stay current: on open and every time the app comes back to the front */
  useEffect(() => {
    refreshIfStale();
    const onShow = () => { if (document.visibilityState === "visible") refreshIfStale(); };
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, []);
  const behind = !!g && clientOutdated(g);
  useEffect(() => { if (behind) refreshIfStale(); }, [behind]);

  /* load from the URL — either a join code or a legacy pass-the-phone blob */
  useEffect(() => {
    (async () => {
      const h = window.location.hash.replace(/^#/, "");
      const pm = window.location.pathname.match(/^\/g\/([A-Za-z0-9]{4,8})$/);
      const jm = h.match(/^g=([A-Za-z0-9]{4,8})$/);
      if (pm || jm) {
        await loadByCode((pm ? pm[1] : jm[1]).toUpperCase());
      } else if (h) {
        /* old-style link with the whole game in it: sync it into the server
           and carry on in shared mode. Newest version wins. */
        try {
          const local = await decodeGame(h);
          const res = await serverGet(local.code);
          let best = local;
          if (res && res.v > (local.seq || 0)) best = await decodeGame(res.blob);
          else await serverPut(local);
          adopt(best);
          setHashCode(best.code);
        } catch {
          setNote("That link is damaged — the game state couldn't be read.");
        }
      }
      setBooting(false);
    })();
  }, []);

  /* on the home screen, look up how each remembered game is doing */
  useEffect(() => {
    if (g || booting) return;
    let dead = false;
    (async () => {
      const look = async (code) => {
        let res = await serverGet(code);
        if (!res) { const c = await restoreGame(code); if (c) res = c; }
        if (!res) return { code, gone: true };
        try {
          const gm = await decodeGame(res.blob);
          const s = knownSeat(code) ?? seatByTok(gm);
          return {
            code,
            arena: gm.arena?.name || "",
            arenaId: gm.arena?.id || "",
            gameNo: gm.gameNo || 1,
            names: gm.players.filter((p) => p.claimed).map((p) => p.name).join(", "),
            turnName: pname(gm, gm.turn),
            myTurn: s != null && gm.winner == null && gm.phase !== "lobby" && (gm.turn === s || owes(gm, s)),
            over: gm.winner != null,
            rematch: gm.winner != null ? gm.rematch || "" : "",
            inLobby: gm.phase === "lobby",
          };
        } catch { return { code, gone: true }; }
      };
      const seen = new Set();
      let queue = knownGames().map((it) => it.code);
      const out = [];
      /* a finished game whose rematch is already going is shown as the
         rematch instead — otherwise finished games pile up and push the live
         ones off the screen */
      while (queue.length) {
        const batch = queue.filter((c) => !seen.has(c));
        batch.forEach((c) => seen.add(c));
        queue = [];
        for (const it of await Promise.all(batch.map(look))) {
          if (it.rematch && !seen.has(it.rematch)) { forgetGame(it.code); rememberGame(it.rematch); queue.push(it.rematch); continue; }
          out.push(it);
        }
      }
      const rank = (it) => (it.myTurn ? 0 : it.inLobby ? 1 : !it.over && !it.gone ? 2 : it.gone ? 3 : 4);
      out.sort((a, b) => rank(a) - rank(b));
      if (!dead) setLobby(out);
    })();
    return () => { dead = true; };
  }, [g, booting]);

  /* find my seat by device token — seats can shift in the lobby, and a kick
     must actually unseat the kicked phone */
  useEffect(() => {
    if (!g) return;
    const byTok = seatByTok(g); // also inherits a token from an earlier game of the arena
    const t = tokOf(g.code);
    if (!t) return;
    const idx = byTok == null ? -1 : byTok;
    if (idx >= 0) {
      if (idx !== seat) { setSeat(idx); rememberSeat(g.code, idx); }
    } else if (seat != null && g.phase === "lobby") {
      setSeat(null);
      setNote("The host removed you from this game — you can take an open seat again if that was a mistake.");
    }
  }, [g, seat]);

  /* float a "+2 🌾" over the board when a roll pays out to this seat */
  useEffect(() => {
    if (!g || seat == null || !g.hands[seat]) { prevRollRef.current = null; return; }
    const prev = prevRollRef.current;
    const snap = { code: g.code, rollsLen: g.rolls.length, hand: { ...g.hands[seat] }, seat };
    prevRollRef.current = snap;
    if (!prev || prev.code !== g.code || prev.seat !== seat) return;
    if (g.rolls.length <= prev.rollsLen) return;
    const got = RES.filter((r) => g.hands[seat][r] > prev.hand[r])
      .map((r) => `+${g.hands[seat][r] - prev.hand[r]} ${RES_ICON[r]}`);
    if (got.length) {
      const key = Date.now();
      setGains({ text: got.join("  "), key });
      setTimeout(() => setGains((cur) => (cur && cur.key === key ? null : cur)), 2600);
    }
  }, [g, seat]);

  /* tell the offerer how their trade ended — the panel used to just vanish */
  useEffect(() => {
    if (!g) { prevTradeRef.current = null; return; }
    const prev = prevTradeRef.current;
    prevTradeRef.current = { code: g.code, trade: g.trade };
    if (!prev || prev.code !== g.code || !prev.trade || g.trade) return;
    if (seat == null || prev.trade.from !== seat) return;
    // newest log line wins — older trade outcomes may still sit in the tail
    for (let i = g.log.length - 1; i >= Math.max(0, g.log.length - 4); i--) {
      const m = g.log[i].m;
      if (m.includes("accepted")) { setNote(`${pname(g, prev.trade.to)} accepted your trade. 🤝`); break; }
      if (m.includes("declined the trade")) { setNote(`${pname(g, prev.trade.to)} declined your trade.`); break; }
      if (m.includes("expired")) { setNote("Your trade offer expired unanswered."); break; }
    }
  }, [g, seat]);

  /* a stale offer withdraws itself from the offerer's phone */
  useEffect(() => {
    if (!g || seat == null || !g.trade || g.trade.from !== seat) return;
    if (!tradeExpired(g.trade)) return;
    apply((d) => {
      if (!d.trade || d.trade.from !== seat || !tradeExpired(d.trade)) return false;
      d.trade = null;
      say(d, "The trade offer expired before it was answered.");
    });
  }, [g, seat, now]);

  /* quietly watch this phone's other live games so the toggle pills can show
     a your-turn dot without a trip through the lobby */
  useEffect(() => {
    if (!g) { setOthers([]); return; }
    const code = g.code;
    let dead = false;
    const scan = async () => {
      const known = knownGames();
      // a rematch this phone hasn't joined yet still counts as a live game
      const rm = gRef.current && gRef.current.rematch;
      if (rm && !known.some((it) => it.code === rm)) known.unshift({ code: rm });
      const list = known.filter((it) => it.code !== code);
      const found = await Promise.all(list.map(async (it) => {
        const res = await serverGet(it.code);
        if (!res) return null;
        try {
          const gm = await decodeGame(res.blob);
          if (gm.winner != null) return null; // only games still alive
          const s = knownSeat(it.code);
          return {
            code: it.code,
            arena: gm.arena?.name || "",
            myTurn: s != null && gm.phase !== "lobby" && (gm.turn === s || owes(gm, s)),
          };
        } catch { return null; }
      }));
      const out = found.filter(Boolean);
      out.sort((a, b) => (b.myTurn ? 1 : 0) - (a.myTurn ? 1 : 0));
      if (!dead) setOthers(out.slice(0, 8));
    };
    scan();
    const id = setInterval(scan, Math.max((window.HARBOR_POLL_MS || 3000) * 3, 300));
    return () => { dead = true; clearInterval(id); };
  }, [g && g.code]);

  /* a friendly quack (or buzz) at whoever the game is waiting on */
  const sendGull = async () => {
    const cur = gRef.current;
    const kind = myMascot(), word = myWord();
    const M = MASCOTS[kind];
    const targets = cur.phase === "discard" ? Object.keys(cur.pendingDiscard).map(Number)
      : cur.phase === "gold" ? Object.keys(cur.pendingGold || {}).map(Number) : [cur.turn];
    try {
      let photoId = "";
      if (kind === "photo") {
        photoId = await photoIdFor(cur.code);
        if (!photoId) { setNote("📸 Your mugshot couldn't board — the album may be full for this game."); return; }
      }
      const r = await fetch(new URL("/api/poke/" + cur.code, window.location.href), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: targets, by: actor != null ? pname(cur, actor) : "A spectator", mascot: kind, word }),
      });
      const j = await r.json();
      // the mascot is a public event: it circles the island on every phone
      const who = targets.map((t) => pname(cur, t)).join(" and ");
      const by = actor != null ? pname(cur, actor) : "A spectator";
      await apply((d) => {
        d.duckAt = Date.now();
        d.duckTo = targets;
        d.duckKind = kind;
        d.duckWord = word;
        d.duckPhoto = photoId;
        say(d, `${M.emoji} ${by} sent a ${M.noun} after ${who}.`);
      }, true);
      const Noun = M.noun[0].toUpperCase() + M.noun.slice(1);
      setNote(j.nosub
        ? `${M.emoji} ${Noun} away — they have no notifications on, but the whole island sees it.`
        : j.sent.length
          ? `${M.emoji} ${Noun} away — it will ${M.cry} on their phone.`
          : `${M.emoji} A ${M.noun} is already ${M.idle} them — one every five hours is plenty.`);
    } catch { setNote(`The ${M.noun} could not ${M.fly} — check your connection.`); }
  };

  /* jump straight into another live game — no lobby detour */
  const switchGame = async (code) => {
    setModal(null); setSel(null); setPending(null); setNote(""); setSpectate(false);
    setSeat(knownSeat(code));
    await loadByCode(code);
  };

  /* quacks: one for everyone when a duck lands, and every blink for the
     target until they finally move */
  const lastQuack = useRef(0);
  useEffect(() => {
    if (!g || g.winner != null || !g.duckAt) return;
    if (g.duckAt !== lastQuack.current && Date.now() - g.duckAt < 45000) {
      lastQuack.current = g.duckAt;
      playQuack(g.duckKind);
    }
    const mine = seat != null && (g.duckTo || []).includes(seat) &&
      (g.turn === seat || owes(g, seat));
    if (!mine) return;
    const id = setInterval(() => playQuack(g.duckKind), 3000);
    return () => clearInterval(id);
  }, [g, seat]);

  /* this phone has now seen how this game ended */
  useEffect(() => {
    if (g && g.winner != null && seat != null) markSawEnd(g.arena?.id, g.gameNo || 1);
  }, [g && g.code, g && g.winner, seat]);

  /* keep this phone's push subscription registered for the current game */
  useEffect(() => {
    if (!g || seat == null) return;
    syncPush(g.code, seat).then((ok) => { if (ok) setPushReady(true); });
  }, [g && g.code, seat]);

  const enablePush = async () => {
    if (!pushSupported()) {
      setNote("Turn alerts need Harbor on your Home Screen first: tap Share, then \"Add to Home Screen\", open it from there and tap 🔔 again.");
      return;
    }
    const perm = await window.Notification.requestPermission();
    if (perm !== "granted") { setNote("Notifications stayed off."); return; }
    const ok = await syncPush(gRef.current.code, seat);
    setPushReady(ok);
    setNote(ok ? "Turn alerts are on — this phone gets a ping when you're up." : "Couldn't set up notifications — try again in a moment.");
  };

  const goHome = () => {
    setG(null); setSeat(null); setNote(""); setLobby(null); setPushReady(false); setSpectate(false);
    try { window.history.replaceState(null, "", "/"); }
    catch { try { window.location.hash = ""; } catch { /* fine */ } }
  };

  /* watch the server for other players' moves. Long-poll: the request holds
     open until something changes, so hand-offs land near-instantly while the
     wire stays quiet between moves. */
  useEffect(() => {
    if (!g) return;
    const code = g.code;
    let dead = false;
    const tick = setInterval(() => setNow(Date.now()), 3000); // time-gated UI (deputy discard)
    (async () => {
      while (!dead) {
        const cur = gRef.current;
        if (!cur || cur.code !== code) return;
        let res = null, missing = false;
        try {
          const r = await fetchT(apiUrl(code) + "?since=" + (cur.seq || 0), undefined, 40000);
          if (r.status === 404) missing = true;
          else if (r.ok) res = await r.json();
        } catch { /* offline — retry after the delay */ }
        if (dead) return;
        // we may have moved on mid-hold (a rematch, or back to the lobby) —
        // re-check before letting a stale reply overwrite the live game
        const now2 = gRef.current;
        if (!now2 || now2.code !== code) return;
        if (missing) serverPut(now2); // server restarted — reseed it from here
        else if (res && res.blob && res.v > (now2.seq || 0)) {
          cacheBlob(code, res.v, res.blob);
          try {
            const fresh = await decodeGame(res.blob);
            fresh.seq = Math.max(fresh.seq || 0, res.v || 0); // server's v wins
            setG(fresh);
          } catch { /* skip a bad reply */ }
        }
        await new Promise((r) => setTimeout(r, window.HARBOR_POLL_MS || 1200));
      }
    })();
    return () => { dead = true; clearInterval(tick); };
  }, [g && g.code]);

  /* run a mutation, push it, and rebase-retry if someone else moved first.
     One at a time: a double-tap during the network round trip must not
     replay the action onto the already-updated state. */
  const applyBusy = useRef(false);
  const apply = async (fn, social = false) => {
    if (applyBusy.current) return false;
    applyBusy.current = true;
    try {
      return await applyInner(fn, social);
    } finally {
      applyBusy.current = false;
    }
  };
  const applyInner = async (fn, social) => {
    let latest = gRef.current;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (latest && clientOutdated(latest)) {
        // re-checked every attempt: a rebase can pull in newer-build state
        setNote("A newer Harbor is running this game — refresh this page before making a move.");
        return false;
      }
      const d = clone(latest);
      let out;
      try { out = fn(d); } catch { out = false; }
      if (out === false) {
        if (attempt > 0) setNote("Someone else moved first — that move no longer works.");
        return false;
      }
      const inSetup = d.phase === "setupTown" || d.phase === "setupRoad";
      // social actions (chat, renames, colours, ducks) can never win a game
      if (!social && !inSetup && d.phase !== "over" && scoreFor(d, d.turn, true) >= winAt(d)) {
        d.winner = d.turn; d.phase = "over";
        say(d, `${pname(d, d.turn)} reached ${winAt(d)} points and wins.`);
        d.chat = []; // what was said at sea, stays at sea
      }
      d.seq = (d.seq || 0) + 1;
      const r = await serverPut(d, seat);
      if (r.ok) {
        if (d._stole) {
          setNote(`You stole 1 ${RES_LABEL[d._stole.res].toLowerCase()} ${RES_ICON[d._stole.res]} from ${d._stole.from}.`);
          delete d._stole;
        } else setNote("");
        setG(d); setSel(null);
        return true;
      }
      if (r.conflict) {
        try {
          latest = await decodeGame(r.conflict.blob);
          // self-heal a v/blob divergence (a client once PUT a bumped v with a
          // stale blob): the server's v is the version that counts
          latest.seq = Math.max(latest.seq || 0, r.conflict.v || 0);
        } catch { return false; }
        setG(latest);
        continue;
      }
      setNote(r.offline ? "Can't reach the server — your move wasn't saved. Check your connection and try again." : "The server rejected that move.");
      return false;
    }
    setNote("The game moved while you were tapping — try again.");
    return false;
  };

  const inviteUrl = g ? window.location.origin + "/g/" + g.code : "";
  const share = async () => {
    try {
      if (navigator.share) { await navigator.share({ text: `Join our Harbor game — code ${g.code}.`, url: inviteUrl }); return; }
      await navigator.clipboard.writeText(inviteUrl);
      setNote("Invite link copied — paste it in the group chat.");
    } catch { setNote("Couldn't copy. The invite link is: " + inviteUrl); }
  };

  /* ---- new game ---- */
  const create = async () => {
    const me = (myName.trim() || "Player 1").slice(0, 14);
    const seats = [me];
    for (let i = 2; i <= myCount; i++) seats.push(`Player ${i}`);
    let game = null, r = null;
    for (let tries = 0; tries < 5; tries++) {
      game = newGame(makeCode4(), seats, myMap);
      game.rules = { win: myWin, friendly: myFriendly, classic: myClassic, masters: myMasters };
      game.players[0].claimed = true;
      const t = makeTok(game.code);
      game.players[0].tok = t;
      game.hostTok = t;
      game.seq = 1;
      r = await serverPut(game, 0);
      if (r.ok || !r.conflict) break; // a conflict means the code is taken — reroll it
    }
    if (!r.ok) { setNote("Couldn't reach the server to create the game — try again in a moment."); return; }
    rememberSeat(game.code, 0);
    rememberGame(game.code);
    setSeat(0);
    setG(game);
    setHashCode(game.code);
  };

  /* ---- rematch: same players, new board, no re-claiming seats ---- */
  const joinRematch = async (newCode) => {
    const prev = gRef.current;
    const t = tokOf(prev.code);
    // seat indices are preserved across a rematch, so carry both across
    if (t) { try { window.localStorage.setItem(tokKey(newCode), t); } catch { /* best effort */ } }
    if (seat != null) rememberSeat(newCode, seat);
    rememberGame(newCode);
    forgetGame(prev.code); // the finished game lives on inside the new one's series record
    setNextMap(null);
    setNextExtra(false);
    setNote("");
    await loadByCode(newCode);
  };

  const startRematch = async () => {
    const prev = gRef.current;
    if (prev.rematch) return joinRematch(prev.rematch);
    let fresh = null, r = null;
    for (let tries = 0; tries < 5; tries++) {
      fresh = makeRematch(prev, makeCode4(), nextMap, nextExtra);
      fresh.seq = 1;
      r = await serverPut(fresh, seat);
      if (r.ok || !r.conflict) break; // conflict means the code is taken — reroll
    }
    if (!r || !r.ok) { setNote("Couldn't start the rematch — try again in a moment."); return; }
    // point the finished game at the new one so everyone else can follow;
    // if someone else's rematch pointer landed first, follow theirs instead
    const ok = await apply((d) => {
      if (d.rematch) return false;
      d.rematch = fresh.code;
      say(d, `${pname(d, seat)} called a rematch.`);
    });
    await joinRematch(ok ? fresh.code : (gRef.current.rematch || fresh.code));
  };

  /* ---- claim a seat ---- */
  const claim = async (i) => {
    const nm = claimName.trim().slice(0, 14);
    setJoining(i);
    const ok = await apply((d) => {
      if (d.players[i].claimed) return false;
      d.players[i].claimed = true;
      d.players[i].tok = makeTok(d.code);
      if (nm) d.players[i].name = nm;
      say(d, `${d.players[i].name} joined the game.`);
      if (d.phase === "lobby" && d.players.every((p) => p.claimed)) startLobby(d, false);
    });
    setJoining(null);
    if (ok) { rememberSeat(gRef.current.code, i); rememberGame(gRef.current.code); setSeat(i); }
    else setNote((n) => n || "That seat was just taken — pick another.");
  };

  /* ---- rejoin a claimed seat from a new phone ---- */
  const rejoin = async (i, word) => {
    const p = gRef.current.players[i];
    if (p.lock && hashWord(word || "") !== p.lock) {
      setNote("That's not " + p.name + "'s secret word.");
      return;
    }
    setJoining(i);
    const ok = await apply((d) => {
      d.players[i].tok = makeTok(d.code);
      say(d, `${d.players[i].name} rejoined from another phone.`);
    });
    setJoining(null);
    if (ok) { rememberSeat(gRef.current.code, i); rememberGame(gRef.current.code); setSeat(i); }
  };

  if (booting) return <div style={{ background: C.ink, minHeight: "100vh" }} />;

  /* ---- HOME ---- */
  if (!g) {
    return (
      <div style={{ minHeight: "100vh", background: C.ink, color: C.parch, fontFamily: bodyFont, padding: "28px 18px 60px" }}>
        <style>{FONTS}</style>
        <div style={{ maxWidth: 520, margin: "0 auto" }}>
          <div style={{ fontFamily: dispFont, fontWeight: 300, fontSize: 44, letterSpacing: ".26em", lineHeight: 1 }}>HARBOR</div>
          <div style={{ color: C.parchDim, marginTop: 10, fontSize: 15, fontStyle: "italic" }}>
            Settlers with friends, no clock. Start a game, send one invite link, and everyone plays from their own phone.
          </div>
          {lobby && lobby.length > 0 && (
            <div style={{ marginTop: 26, border: `1px solid ${C.line}`, borderRadius: 8, padding: 16, background: C.panel }}>
              <Eyebrow>Your arenas</Eyebrow>
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                {/* one block per arena, its games underneath; a game from before
                    arenas (or one that can't be reached) stands on its own */}
                {(() => {
                  const groups = [];
                  lobby.forEach((it) => {
                    const key = it.arenaId || it.code;
                    let grp = groups.find((x) => x.key === key);
                    if (!grp) { grp = { key, name: it.arena, names: it.names, items: [] }; groups.push(grp); }
                    grp.items.push(it);
                  });
                  return groups.map((grp) => (
                    <div key={grp.key}>
                      <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 6 }}>
                        <span style={{ fontFamily: dispFont, fontSize: 15, letterSpacing: ".04em",
                          color: grp.name ? C.gold : C.parchDim, fontStyle: grp.name ? "normal" : "italic" }}>
                          {grp.name || (grp.items[0].gone ? "Unreachable" : "Unnamed arena")}</span>
                        {grp.names && <span style={{ fontSize: 12, color: C.parchDim, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{grp.names}</span>}
                      </div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        {grp.items.map((it) => (
                          <div key={it.code} style={{ display: "flex", gap: 8, alignItems: "stretch" }}>
                            <Btn tone={it.myTurn ? "go" : "plain"} style={{ flex: 1, textAlign: "left" }}
                              onClick={() => loadByCode(it.code)}>
                              <b style={{ letterSpacing: ".08em" }}>{it.code}</b>
                              {it.gameNo > 1 ? <span style={{ color: C.parchDim }}> · game {it.gameNo}</span> : null}
                              {" · "}
                              {it.gone ? "unreachable right now"
                                : it.over ? "finished"
                                : it.inLobby ? "in the lobby"
                                : it.myTurn ? "YOUR TURN"
                                : `waiting on ${it.turnName}`}
                            </Btn>
                            <Btn onClick={() => { forgetGame(it.code); setLobby(lobby.filter((x) => x.code !== it.code)); }}
                              style={{ padding: "6px 10px" }}>×</Btn>
                          </div>
                        ))}
                      </div>
                    </div>
                  ));
                })()}
              </div>
            </div>
          )}
          <div style={{ marginTop: 26, border: `1px solid ${C.line}`, borderRadius: 8, padding: 16, background: C.panel }}>
            <Eyebrow>Start a new island</Eyebrow>
            <input value={myName} placeholder="Your name"
              onChange={(e) => setMyName(e.target.value)}
              style={{ width: "100%", boxSizing: "border-box", background: "rgba(255,255,255,.05)", border: `1px solid ${C.line}`, borderRadius: 4,
                padding: "9px 10px", color: C.parch, fontFamily: bodyFont, fontSize: 15, marginBottom: 12 }} />
            <Eyebrow>Which island</Eyebrow>
            <MapPick value={myMap} onChange={(m) => { setMyMap(m); setMyWin(MAPS[m].win); }} />
            <Eyebrow>How many settlers</Eyebrow>
            <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
              {[2, 3, 4].map((n) => (
                <button key={n} onClick={() => setMyCount(n)} style={{ flex: 1,
                  background: myCount === n ? "rgba(224,164,55,.16)" : "rgba(255,255,255,.04)",
                  border: `1px solid ${myCount === n ? C.gold : C.line}`, color: myCount === n ? C.gold : C.parchDim,
                  borderRadius: 5, padding: "10px", fontFamily: dispFont, fontSize: 15, cursor: "pointer" }}>{n}</button>
              ))}
            </div>
            <Eyebrow>House rules</Eyebrow>
            <WinStepper value={myWin} min={WIN_MIN}
              onChange={(n) => { setMyWin(n); if (n === WIN_MAX) setMyMasters(true); /* 21 is out of reach without them */ }} />
            <button onClick={() => setMyFriendly(!myFriendly)} style={{ width: "100%", textAlign: "left",
              background: myFriendly ? "rgba(224,164,55,.16)" : "rgba(255,255,255,.04)",
              border: `1px solid ${myFriendly ? C.gold : C.line}`, color: myFriendly ? C.gold : C.parchDim,
              borderRadius: 5, padding: "9px 12px", fontFamily: dispFont, fontSize: 13, cursor: "pointer", marginBottom: 12 }}>
              Friendly robber {myFriendly ? "— on" : "— off"} <span style={{ textTransform: "none", fontFamily: bodyFont, fontSize: 12 }}>(no robbing anyone below 3 points)</span>
            </button>
            <button onClick={() => setMyClassic(!myClassic)} style={{ width: "100%", textAlign: "left",
              background: myClassic ? "rgba(224,164,55,.16)" : "rgba(255,255,255,.04)",
              border: `1px solid ${myClassic ? C.gold : C.line}`, color: myClassic ? C.gold : C.parchDim,
              borderRadius: 5, padding: "9px 12px", fontFamily: dispFont, fontSize: 13, cursor: "pointer", marginBottom: 12 }}>
              Road-splitting towns {myClassic ? "— on" : "— off"} <span style={{ textTransform: "none", fontFamily: bodyFont, fontSize: 12 }}>(classic Catan: a town may land mid-road and cut a longest road)</span>
            </button>
            <button title="rule-masters" onClick={() => setMyMasters(!myMasters)} style={{ width: "100%", textAlign: "left",
              background: myMasters ? "rgba(224,164,55,.16)" : "rgba(255,255,255,.04)",
              border: `1px solid ${myMasters ? C.gold : C.line}`, color: myMasters ? C.gold : C.parchDim,
              borderRadius: 5, padding: "9px 12px", fontFamily: dispFont, fontSize: 13, cursor: "pointer", marginBottom: 12 }}>
              Masters {myMasters ? "— on" : "— off"} <span style={{ textTransform: "none", fontFamily: bodyFont, fontSize: 12 }}>({MASTERS_HINT})</span>
            </button>
            <Btn tone="go" onClick={create} style={{ width: "100%" }}>Create game</Btn>
          </div>
          <div style={{ marginTop: 14, border: `1px solid ${C.line}`, borderRadius: 8, padding: 16, background: C.panel }}>
            <Eyebrow>Have a game code?</Eyebrow>
            <div style={{ display: "flex", gap: 8 }}>
              <input value={joinCode} placeholder="e.g. K7QT"
                onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8))}
                style={{ flex: 1, minWidth: 0, boxSizing: "border-box", background: "rgba(255,255,255,.05)", border: `1px solid ${C.line}`,
                  borderRadius: 4, padding: "9px 10px", color: C.parch, fontFamily: dispFont, fontSize: 16, letterSpacing: ".2em" }} />
              <Btn tone="go" disabled={joinCode.length < 4} onClick={() => loadByCode(joinCode)}>Join</Btn>
            </div>
            <div style={{ marginTop: 8, color: C.parchDim, fontSize: 12, lineHeight: 1.5 }}>
              The four letters from any invite link — handy because iPhone links always open in Safari
              instead of your Home Screen app.
            </div>
          </div>
          {note && <div style={{ marginTop: 16, color: "#f0b9a8", lineHeight: 1.5 }}>{note}</div>}
          <div style={{ marginTop: 26, color: C.parchDim, fontSize: 13, lineHeight: 1.65 }}>
            No accounts. You'll get one invite link to drop in the group chat — everyone taps it,
            picks their seat and name, and the game syncs to all four phones by itself.
            <br /><br />
            Fair warning: the game state is technically readable by anyone nosy enough to dig.
            Play with people you trust.
          </div>
        </div>
      </div>
    );
  }

  /* ---- SEAT PICKER ---- */
  if (seat == null && !spectate) {
    return (
      <div style={{ minHeight: "100vh", background: C.ink, color: C.parch, fontFamily: bodyFont, padding: "28px 18px 60px" }}>
        <style>{FONTS}</style>
        <div style={{ maxWidth: 520, margin: "0 auto" }}>
          <div style={{ fontFamily: dispFont, fontWeight: 300, fontSize: 44, letterSpacing: ".26em", lineHeight: 1 }}>HARBOR</div>
          <div style={{ color: C.parchDim, marginTop: 10, fontSize: 15 }}>{g.arena?.name ? `${g.arena.name} · game ${g.code}` : `Game ${g.code}`} — pick your seat.</div>
          {clientOutdated(g) && <OutdatedBar />}
          {note && <div title="seat-note" style={{ marginTop: 14, color: "#f0b9a8", lineHeight: 1.5, border: "1px solid #7a3527", borderRadius: 6, padding: "9px 11px" }}>{note}</div>}
          <div style={{ marginTop: 20, border: `1px solid ${C.line}`, borderRadius: 8, padding: 16, background: C.panel }}>
            <Eyebrow>Your name</Eyebrow>
            <input value={claimName} placeholder="Your name"
              onChange={(e) => setClaimName(e.target.value)}
              style={{ width: "100%", boxSizing: "border-box", background: "rgba(255,255,255,.05)", border: `1px solid ${C.line}`, borderRadius: 4,
                padding: "9px 10px", color: C.parch, fontFamily: bodyFont, fontSize: 15, marginBottom: 14 }} />
            <Eyebrow>Seats</Eyebrow>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {g.players.map((p, i) => (
                <React.Fragment key={i}>
                  <Btn tone={rejoinSel === i ? "go" : "plain"} disabled={joining != null}
                    onClick={() => (p.claimed ? setRejoinSel(rejoinSel === i ? null : i) : claim(i))}>
                    <span style={{ display: "inline-block", width: 9, height: 9, borderRadius: 2, background: swatchBg(p.color), marginRight: 8 }} />
                    {joining === i ? "Joining…" : p.claimed ? `${p.name} — taken · rejoin?` : `Take this seat${p.name.startsWith("Player ") ? "" : ` (${p.name})`}`}
                  </Btn>
                  {rejoinSel === i && (
                    <div style={{ border: `1px solid ${C.line}`, borderRadius: 6, padding: 12 }}>
                      <div style={{ color: C.parchDim, fontSize: 13, lineHeight: 1.5, marginBottom: 10 }}>
                        {p.lock
                          ? `${p.name}'s seat is protected — enter their secret word.`
                          : `Only do this if you really are ${p.name} on a new phone. Everyone will see it in the game log.`}
                      </div>
                      {p.lock ? (
                        <input value={rejoinWord} placeholder="Secret word"
                          onChange={(e) => setRejoinWord(e.target.value)}
                          style={{ width: "100%", boxSizing: "border-box", background: "rgba(255,255,255,.05)", border: `1px solid ${C.line}`,
                            borderRadius: 4, padding: "9px 10px", color: C.parch, fontFamily: bodyFont, fontSize: 15, marginBottom: 10 }} />
                      ) : null}
                      <Btn tone="warn" style={{ width: "100%" }} onClick={() => rejoin(i, rejoinWord)}>
                        Yes, I'm {p.name} — rejoin
                      </Btn>
                    </div>
                  )}
                </React.Fragment>
              ))}
            </div>
          </div>
          <Btn onClick={() => setSpectate(true)} style={{ width: "100%", marginTop: 14 }}>
            Just watch this game
          </Btn>
          {inBrowserTab() && (
            <div style={{ marginTop: 14, color: C.parchDim, fontSize: 12, lineHeight: 1.6, border: `1px solid ${C.line}`, borderRadius: 6, padding: 10 }}>
              This opened in the browser — iPhone links always do. If Harbor is on your Home Screen,
              you can open it there instead and enter code <b style={{ color: C.parch, letterSpacing: ".15em" }}>{g.code}</b> to
              land in the app with your notifications working.
            </div>
          )}
          <div style={{ marginTop: 18, color: C.parchDim, fontSize: 13, lineHeight: 1.6 }}>
            Your phone remembers your seat for this game — you only do this once. If you switch phones,
            use rejoin. You can set a secret word on your seat (tap your name card in the game) so nobody
            else can rejoin as you.
          </div>
        </div>
      </div>
    );
  }

  /* ---- LOBBY ---- */
  if (g.phase === "lobby") {
    const isHost = g.hostTok && tokOf(g.code) === g.hostTok;
    const aboard = g.players.filter((p) => p.claimed).length;
    return (
      <div style={{ minHeight: "100vh", background: C.ink, color: C.parch, fontFamily: bodyFont, padding: "28px 18px 60px" }}>
        <style>{FONTS}</style>
        <div style={{ maxWidth: 520, margin: "0 auto" }}>
          <div style={{ fontFamily: dispFont, fontWeight: 300, fontSize: 44, letterSpacing: ".26em", lineHeight: 1 }}>HARBOR</div>
          <div style={{ color: C.parchDim, marginTop: 10, fontSize: 15 }}>
            {g.arena?.name ? `${g.arena.name} · game ${g.code}` : `Game ${g.code}`} — the island appears when everyone's aboard.
          </div>
          <div style={{ color: C.gold, marginTop: 6, fontSize: 13, fontFamily: dispFont, letterSpacing: ".1em", textTransform: "uppercase" }}>
            {rulesLine(g.rules)}{mapLine(g)}
          </div>
          {clientOutdated(g) && <OutdatedBar />}
          <div style={{ marginTop: 20, border: `1px solid ${C.line}`, borderRadius: 8, padding: 16, background: C.panel }}>
            <Eyebrow>Game lobby — {aboard} of {g.players.length} aboard</Eyebrow>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {g.players.map((p, i) => (
                <div key={i} style={{ display: "flex", alignItems: "center", gap: 10, border: `1px solid ${C.line}`,
                  borderRadius: 6, padding: "10px 12px", background: p.claimed ? "rgba(255,255,255,.04)" : "transparent" }}>
                  <span style={{ width: 10, height: 10, borderRadius: 3, background: swatchBg(p.color) }} />
                  <span style={{ flex: 1, fontSize: 15, color: p.claimed ? C.parch : C.parchDim, fontStyle: p.claimed ? "normal" : "italic" }}>
                    {p.claimed ? `${p.name}${i === seat ? " (you)" : ""}` : "open seat — waiting…"}
                  </span>
                  {isHost && p.claimed && i !== seat && !veteranSeat(g, i) && (
                    <Btn tone="warn" onClick={() => apply((d) => lobbyKick(d, i))} style={{ padding: "5px 10px", fontSize: 11 }}>Kick</Btn>
                  )}
                  {isHost && !p.claimed && g.players.length > 2 && (
                    <Btn onClick={() => apply((d) => lobbyRemoveSeat(d, i))} style={{ padding: "5px 10px", fontSize: 11 }}>Remove</Btn>
                  )}
                </div>
              ))}
            </div>
            {isHost && g.players.length < 4 && (
              <Btn onClick={() => apply((d) => lobbyAddSeat(d))} style={{ width: "100%", marginTop: 10 }}>Add a seat</Btn>
            )}
          </div>
          <Btn tone="go" onClick={share} style={{ width: "100%", marginTop: 14, padding: "13px", fontSize: 15 }}>
            Send the invite link
          </Btn>
          {isHost && aboard >= 2 && aboard < g.players.length && (
            <Btn tone="warn" onClick={() => apply((d) => startLobby(d, true))} style={{ width: "100%", marginTop: 10 }}>
              Start with {aboard} — drop the empty seats
            </Btn>
          )}
          {/* a full lobby that somehow never started (older builds stranded
              one when the last empty seat was removed): anyone can cast off */}
          {aboard >= 2 && aboard === g.players.length && (
            <Btn tone="go" onClick={() => apply((d) => startLobby(d, false))} style={{ width: "100%", marginTop: 10, padding: "13px", fontSize: 15 }}>
              Everyone's aboard — start the game
            </Btn>
          )}
          {note && <div style={{ marginTop: 14, color: "#f0b9a8", lineHeight: 1.5 }}>{note}</div>}
          <div style={{ marginTop: 18, color: C.parchDim, fontSize: 13, lineHeight: 1.6 }}>
            The game starts itself the moment every seat is taken — turn order is drawn at random right then,
            so nobody knows who goes first until the anchor drops.
          </div>
        </div>
      </div>
    );
  }

  /* ---- derived ---- */
  const actor = seat; // null when spectating — every action below is gated on it
  const duckFresh = g.duckAt > 0 && now - g.duckAt < 45000 && g.winner == null;
  const quackedMe = actor != null && g.winner == null && g.duckAt > 0 &&
    (g.duckTo || []).includes(actor) &&
    (g.turn === actor || owes(g, actor));
  const hand = actor != null ? g.hands[actor] : emptyHand();
  const owed = actor != null ? g.pendingDiscard[actor] || 0 : 0;
  const owedGold = actor != null && g.phase === "gold" ? (g.pendingGold || {})[actor] || 0 : 0;
  const seaMap = mapOf(g).ships;
  const myTurn = actor != null && g.turn === actor && g.winner == null;
  const canBuy = (k) => canAfford(hand, COST[k]);
  /* ports you own, 2:1s first — the hand's port row and the bank sheet's rates */
  const myPorts = actor != null ? [...portsFor(g, actor)].sort((a, b) => (a === "any") - (b === "any")) : [];
  /* before rolling, only a knight may be played; one dev card per turn */
  const devPlayable = (c) => devPlayableNow(g, actor, c);
  /* play the first live card of this type straight from its symbol; the two
     that need a choice open their picker, which is its own confirm */
  const playDevType = (t) => {
    const idx = g.devHands[actor].findIndex((c) => c.type === t && devPlayable(c));
    if (idx < 0) return false;
    if (t === "plenty" || t === "monopoly") setModal({ k: t, idx });
    else apply((d) => playDev(d, actor, idx, null));
    return true;
  };
  /* can this be built right now: affordable (or free roads), pieces left,
     and somewhere legal to put it */
  const canDo = (k) => {
    if (actor == null) return false;
    if (k === "road") return (canBuy("road") || g.freeRoads > 0) && countOwned(g, actor, "road") < LIMIT.road && legalRoads(g, actor, null).length > 0;
    if (k === "ship") return seaMap && (canBuy("ship") || g.freeRoads > 0) && countOwned(g, actor, "ship") < LIMIT.ship && legalShips(g, actor, null).length > 0;
    if (k === "town") return canBuy("settlement") && countOwned(g, actor, "settlement") < LIMIT.settlement && legalSettlements(g, actor, false).length > 0;
    if (k === "city") return canBuy("city") && countOwned(g, actor, "city") < LIMIT.city && legalCities(g, actor).length > 0;
    if (k === "dev") return canBuy("dev") && g.devDeck.length > 0;
    if (k === "point") return canBuyPoint(g, actor);
    return false;
  };
  /* the thumb rail pops up beside the board with only what you can do right
     now: dev cards that can be played this moment, pieces you can afford
     and have a spot for. Nothing to do, no rail. It can be closed for the
     turn (a small tab brings it back) and returns by itself next turn. */
  const railDevs = myTurn && (g.phase === "roll" || g.phase === "main")
    ? Object.keys(DEV_LABEL).filter((t) => g.devHands[actor].some((c) => c.type === t && devPlayable(c))) : [];
  const railBuilds = myTurn && g.phase === "main" ? [
    ["road", () => startBuild("road")],
    ...(seaMap ? [["ship", () => startBuild("ship")]] : []),
    ["town", () => startBuild("town")],
    ["city", () => startBuild("city")],
    ["dev", () => apply((d) => buyDev(d, actor))],
    ...(g.rules?.masters ? [["point", () => setModal({ k: "point" })]] : []),
  ].filter(([k]) => canDo(k)) : [];
  const railN = railDevs.length + railBuilds.length;
  const railOpen = railN > 0 && railShut !== g.turnNo;
  const railH = railN <= 6 ? 42 : railN <= 7 ? 36 : railN <= 8 ? 32 : 30;
  const railGap = railN <= 6 ? 5 : 4;
  const startBuild = (kind) => {
    if (kind === "road") setSel({ kind: "road", options: new Set(legalRoads(g, actor, null)) });
    if (kind === "ship") setSel({ kind: "ship", options: new Set(legalShips(g, actor, null)) });
    if (kind === "town") setSel({ kind: "town", options: new Set(legalSettlements(g, actor, false)) });
    if (kind === "city") setSel({ kind: "city", options: new Set(legalCities(g, actor)) });
  };
  /* setup and robber placement highlight themselves; build modes are chosen by tapping a button */
  const autoSel = (() => {
    if (!myTurn) return null;
    if (g.phase === "setupTown") return { kind: "town", options: new Set(legalSettlements(g, actor, true)) };
    if (g.phase === "setupRoad") {
      /* beside a first town on the shore, the piece may be a road or a ship */
      const roadOpts = new Set(legalRoads(g, actor, g.lastSetupVertex)), shipOpts = new Set(legalShips(g, actor, g.lastSetupVertex));
      return { kind: "road", options: new Set([...roadOpts, ...shipOpts]), roadOpts, shipOpts };
    }
    if (g.phase === "robber") return { kind: "robber", options: new Set(g.board.hexes.filter((h) => h.id !== g.board.robber && h.terrain !== "sea").map((h) => h.id)) };
    return null;
  })();
  const effSel = autoSel || (g.phase === "main" ? sel : null);

  /* first tap only aims; nothing is built until Confirm — fingers on small
     corners misfire, and every placement is instantly synced and permanent */
  const onPick = (id) => {
    if (!effSel || !myTurn) return;
    setPending({ kind: effSel.kind, id });
  };
  const pendingValid = pending && effSel && pending.kind === effSel.kind && effSel.options.has(pending.id);
  const confirmPick = (asShip) => {
    if (!pendingValid) { setPending(null); return; }
    const id = pending.id;
    setPending(null);
    if (effSel.kind === "robber") return apply((d) => moveRobber(d, id, actor));
    if (g.phase === "setupTown") return apply((d) => placeSetupTown(d, id, actor));
    if (g.phase === "setupRoad") return apply((d) => placeSetupRoad(d, id, actor, asShip === true || !effSel.roadOpts.has(id)));
    if (effSel.kind === "road") return apply((d) => buildRoad(d, id, actor));
    if (effSel.kind === "ship") return apply((d) => buildShip(d, id, actor));
    if (effSel.kind === "town") return apply((d) => buildTown(d, id, actor));
    if (effSel.kind === "city") return apply((d) => buildCity(d, id, actor));
  };
  const confirmLabel = { town: "Found the town here", city: "Raise the city here", road: "Lay the road here", ship: "Launch the ship here", robber: "Move the robber here" };

  const status = (() => {
    if (g.winner != null) return `${pname(g, g.winner)} wins with ${scoreFor(g, g.winner, true)} points.`;
    if (owed > 0) return `You rolled into a seven — discard ${owed} cards.`;
    if (owedGold > 0) return `Your gold paid out — choose ${owedGold} resource${owedGold === 1 ? "" : "s"}.`;
    if (g.phase === "gold") return `Waiting for ${Object.keys(g.pendingGold || {}).map((p) => pname(g, +p)).join(", ")} to pick their gold.`;
    if (!myTurn) {
      const up = g.players[g.turn];
      if (!up.claimed) return `Waiting for someone to take ${up.name}'s seat — send them the invite link.`;
      if (g.phase === "discard") {
        const owing = Object.keys(g.pendingDiscard).map((p) => pname(g, +p)).join(", ");
        return `Waiting for ${owing} to discard.`;
      }
      return `Waiting for ${up.name}.`;
    }
    switch (g.phase) {
      case "setupTown": return "Tap a highlighted corner to found a town.";
      case "setupRoad": return seaMap ? "Now lay a road beside it — or launch a ship from the shore." : "Now lay a road beside it.";
      case "roll": return "Roll the dice to start your turn.";
      case "discard": return "Waiting for the others to discard.";
      case "robber": return "Tap a hex to move the robber.";
      case "steal": return "Choose someone to rob.";
      case "main": return "";
      default: return "";
    }
  })();

  return (
    <div style={{ minHeight: "100vh", background: C.ink, color: C.parch, fontFamily: bodyFont, paddingBottom: 24 }}>
      <style>{FONTS}</style>

      {/* outdated shell: read-only until refreshed */}
      {clientOutdated(g) && <OutdatedBar flush />}

      {/* header */}
      <div style={{ padding: "12px 14px 8px", borderBottom: `1px solid ${C.line}` }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div onClick={goHome} title="All your games" style={{ fontFamily: dispFont, fontSize: 13, letterSpacing: ".28em", color: C.parchDim, cursor: "pointer" }}>
            ‹ HARBOR · {g.code}</div>
          <div style={{ display: "flex", gap: 6 }}>
            {!pushReady && (!pushSupported() || window.Notification.permission === "default") && (
              <Btn onClick={enablePush} style={{ padding: "5px 9px", fontSize: 11 }}>🔔</Btn>
            )}
            <Btn onClick={() => setModal({ k: "chat" })} style={{ padding: "5px 9px", fontSize: 11 }}>
              Chat{(g.chat?.length || 0) > chatSeen && (
                <span title="chat-unread" style={{ color: C.gold, fontFamily: dispFont }}> {Math.min(40, (g.chat?.length || 0) - chatSeen)}</span>
              )}
            </Btn>
            <Btn onClick={() => setModal({ k: "rolls" })} style={{ padding: "5px 9px", fontSize: 11 }}>Rolls</Btn>
            <Btn onClick={() => setModal({ k: "log" })} style={{ padding: "5px 9px", fontSize: 11 }}>Log</Btn>
            <Btn onClick={share} style={{ padding: "5px 9px", fontSize: 11 }}>Invite</Btn>
          </div>
        </div>
        {g.arena?.name && (
          <div title="arena-name" onClick={() => setModal({ k: "log" })} style={{ marginTop: 6, fontFamily: dispFont, fontSize: 13,
            letterSpacing: ".14em", textTransform: "uppercase", color: C.gold, cursor: "pointer",
            overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {g.arena.name}<span style={{ color: C.parchDim }}> · game {g.gameNo || 1}{mapLine(g)}</span>
          </div>
        )}
        {cupOf(g) >= 0 && (() => {
          const { k, best, seats } = cupLeaders(g);
          const who = g.winner != null ? cupWinners(g) : seats;
          return (
            <div title="cup-chip" onClick={() => setModal({ k: "cups", cup: k })} style={{ marginTop: 6, fontFamily: dispFont, fontSize: 12,
              letterSpacing: ".1em", textTransform: "uppercase", color: C.gold, cursor: "pointer",
              border: `1px solid ${C.gold}`, borderRadius: 4, padding: "3px 8px", background: "rgba(224,164,55,.08)",
              overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {CUPS[k].icon} {CUPS[k].name}
              <span style={{ color: C.parchDim }}> · {!who.length ? `${CUPS[k].what}`
                : `${who.map((i) => pname(g, i)).join(" & ")} ${g.winner != null ? "takes it" : who.length > 1 ? "tied" : "leads"} (${best} ${CUPS[k].unit})`}</span>
            </div>
          );
        })()}
        <div style={{ display: "flex", gap: 6, marginTop: 10 }}>
          {g.players.map((p, i) => (
            <div key={i} title={i === actor ? "Your record" : `What ${p.name} has played`}
              onClick={() => setModal({ k: "peek", who: i })}
              style={{ flex: 1, border: `1px solid ${i === g.turn && g.winner == null ? C.gold : C.line}`,
              background: i === g.turn && g.winner == null ? "rgba(224,164,55,.09)" : "rgba(255,255,255,.02)",
              borderRadius: 5, padding: "6px 5px", textAlign: "center", cursor: i === actor ? "pointer" : "default" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 4 }}>
                <span style={{ width: 8, height: 8, borderRadius: 2, background: swatchBg(p.color) }} />
                <span style={{ fontSize: 12, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: 58 }}>{p.name}</span>
              </div>
              <div style={{ fontFamily: dispFont, fontSize: 19, lineHeight: 1.15 }}>{scoreFor(g, i, i === actor)}</div>
              <div style={{ fontSize: 10, color: C.parchDim, fontFamily: dispFont, letterSpacing: ".06em" }}>
                {handTotal(g.hands[i])}c · {g.devHands[i].filter((c) => !c.used).length}d
                {g.longestRoad === i ? " · LR" : ""}{g.largestArmy === i ? " · LA" : ""}
                {g.rules?.masters && harbormaster(g, i) ? " · ⚓" : ""}{g.rules?.masters && desertMaster(g, i) ? " · 🏜️" : ""}
                {g.wins?.[i] ? ` · ★${g.wins[i]}` : ""}
                {(() => { const t = (g.trophies?.[i] || []).reduce((a, b) => a + b, 0); return t ? ` · 🏆${t}` : ""; })()}
              </div>
              <div title="gained-line" style={{ fontSize: 10, color: C.parchDim, fontFamily: dispFont, letterSpacing: ".06em" }}>
                +{g.stats?.[i]?.[0] || 0} gained</div>
            </div>
          ))}
        </div>
      </div>

      {/* whose turn */}
      {g.winner == null && (
        <div style={{ padding: "6px 14px", background: "rgba(224,164,55,.1)", borderBottom: `1px solid ${C.line}`,
          fontFamily: dispFont, fontSize: 12, letterSpacing: ".12em", textTransform: "uppercase", color: C.gold,
          display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ flex: 1, padding: "2px 0" }}>
            {myTurn ? `Your turn, ${pname(g, actor)}`
              : actor == null ? `${pname(g, g.turn)}'s turn — you're watching`
              : `${pname(g, g.turn)}'s turn — you're ${pname(g, actor)}`}
          </span>
          <PillRow>{others.map((o) => <GamePill key={o.code} o={o} onGo={switchGame} />)}</PillRow>
        </div>
      )}

      {/* the game is over: say so where the turn banner was, with the way
          onward right there — the full result card sits below the board */}
      {g.winner != null && (
        <div title="over-bar" style={{ padding: "8px 14px", background: "rgba(224,164,55,.16)", borderBottom: `1px solid ${C.gold}`,
          fontFamily: dispFont, fontSize: 13, letterSpacing: ".1em", textTransform: "uppercase", color: C.gold,
          display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ flex: 1 }}>
            🎆 Game over — {g.winner === actor ? "you won" : `${pname(g, g.winner)} won`}
            {cupOf(g) >= 0 && cupWinners(g).length > 0 &&
              <span style={{ color: C.parchDim }}> · 🏆 {cupWinners(g).map((i) => pname(g, i)).join(" & ")}</span>}
          </span>
          {(actor != null || g.rematch) && (
            <Btn tone="go" onClick={startRematch} style={{ padding: "6px 10px", fontSize: 12 }}>
              {g.rematch ? "Join the rematch" : "Rematch"}</Btn>
          )}
        </div>
      )}

      {/* opened a rematch without having seen the last game end (a push, the
          home list): say how it ended before anything else */}
      {(() => {
        const last = (g.history || [])[(g.history || []).length - 1];
        const prevNo = (g.gameNo || 1) - 1;
        if (g.winner != null || !last || !g.arena?.id || prevNo < 1 || sawEnd(g.arena.id) >= prevNo) return null;
        const cw = last.k != null ? [...(last.cw || "")].map(Number) : [];
        return (
          <div title="last-game" style={{ margin: "10px 14px 0", border: `1px solid ${C.gold}`, borderRadius: 7, padding: "10px 12px",
            background: "rgba(224,164,55,.1)", display: "flex", alignItems: "center", gap: 10 }}>
            <div style={{ flex: 1, fontSize: 14, lineHeight: 1.45 }}>
              <b>Game {prevNo} is over — {last.w === actor ? "you won it" : `${pname(g, last.w)} won it`}.</b>
              {cw.length > 0 && <> 🏆 The {CUPS[last.k].name} went to {cw.map((i) => (i === actor ? "you" : pname(g, i))).join(" and ")}.</>}
              <span style={{ color: C.parchDim }}> This is game {g.gameNo} — same crew, new island.</span>
            </div>
            <Btn onClick={() => { markSawEnd(g.arena.id, prevNo); setSawTick((n) => n + 1); }} style={{ padding: "6px 10px", fontSize: 12 }}>Got it</Btn>
          </div>
        );
      })()}

      {/* from a finished board, the next game that's already going stays one tap away */}
      {g.winner != null && others.length > 0 && (
        <div style={{ padding: "6px 14px", borderBottom: `1px solid ${C.line}`, display: "flex",
          alignItems: "center", gap: 6, fontFamily: dispFont, fontSize: 12, letterSpacing: ".12em",
          textTransform: "uppercase", color: C.parchDim }}>
          <span style={{ flex: 1 }}>Games still going</span>
          <PillRow>{others.map((o) => <GamePill key={o.code} o={o} onGo={switchGame} />)}</PillRow>
        </div>
      )}

      {/* the board, with a thumb rail that pops up down one side holding
          whatever you can do right now, stacked where one hand reaches it */}
      <div title="board-row" style={{ position: "relative", display: "flex", flexDirection: lefty ? "row-reverse" : "row", alignItems: "stretch" }}>
        <div className={shaking ? "hb-shake" : undefined} style={{ position: "relative", flex: 1, minWidth: 0 }}>
        <Board g={g} sel={effSel} onPick={onPick} pending={pendingValid ? pending : null} />
        {(duckFresh || quackedMe) && (
          <div className="hb-quack" style={{ position: "absolute", right: 10, bottom: 8, zIndex: 5,
            pointerEvents: "none", textAlign: "center" }}>
            <div style={{ background: C.parch, color: "#20262b", fontFamily: dispFont, fontSize: 12,
              letterSpacing: ".14em", padding: "3px 9px", borderRadius: 6, marginBottom: 2,
              boxShadow: "0 2px 5px rgba(0,0,0,.45)" }}>{bubbleOf(g)}</div>
            {g.duckKind === "photo" && g.duckPhoto ? (
              <img className="hb-flap" title="mascot-photo" alt="" src={"/api/photo/" + g.code + "/" + g.duckPhoto}
                style={{ width: 48, height: 48, borderRadius: "50%", objectFit: "cover", display: "block", margin: "0 auto",
                  border: `2px solid ${C.gold}`, boxShadow: "0 2px 5px rgba(0,0,0,.5)" }} />
            ) : (
              <span className="hb-flap" style={{ fontSize: 30, filter: "drop-shadow(0 2px 3px rgba(0,0,0,.5))" }}>{mascotOf(g).emoji}</span>
            )}
          </div>
        )}
      </div>
        {railOpen && (
        <div title="thumb-rail" style={{ width: 52, flexShrink: 0, display: "flex", flexDirection: "column", justifyContent: "flex-end",
          alignItems: "center", gap: railGap, padding: "6px 0", background: "rgba(255,255,255,.02)",
          [lefty ? "borderRight" : "borderLeft"]: `1px solid ${C.line}` }}>
          <button title="rail-close" onClick={() => setRailShut(g.turnNo)} style={{ width: 42, height: 26, borderRadius: 6, padding: 0,
            cursor: "pointer", background: "transparent", border: `1px solid ${C.line}`, color: C.parchDim, fontSize: 15, lineHeight: 1 }}>×</button>
          {railDevs.length > 0 && (
            <div title="rail-devs" style={{ display: "flex", flexDirection: "column", gap: railGap,
              ...(railBuilds.length ? { paddingBottom: railGap, borderBottom: `1px solid ${C.line}` } : {}) }}>
              {railDevs.map((t) => {
                const n = g.devHands[actor].filter((c) => !c.used && c.type === t).length;
                return (
                  <button key={t} title={`rail-dev-${t}`} className="hb-urgent" onClick={() => playDevType(t)}
                    style={{ width: 42, height: railH, position: "relative", borderRadius: 6, padding: 0, cursor: "pointer",
                      background: "rgba(224,164,55,.16)", border: `1px solid ${C.gold}` }}>
                    <span style={{ display: "flex", justifyContent: "center" }}><DevIcon type={t} size={Math.min(26, railH - 8)} /></span>
                    {n > 1 && <span style={{ position: "absolute", right: 2, bottom: 0, fontFamily: dispFont, fontSize: 10, color: C.gold }}>×{n}</span>}
                  </button>
                );
              })}
            </div>
          )}
          {railBuilds.length > 0 && (
            <div title="quick-build" style={{ display: "flex", flexDirection: "column", gap: railGap }}>
              {railBuilds.map(([k, go]) => {
                const active = sel?.kind === k;
                return (
                  <button key={k} title={`build-${k}`} onClick={() => { setTab("build"); go(); }} style={{ width: 42, height: railH,
                    background: active ? "rgba(224,164,55,.28)" : "rgba(224,164,55,.12)",
                    border: `1px solid ${C.gold}`, borderRadius: 6, padding: 0, cursor: "pointer" }}>
                    {/* a bare star read as nothing — say what the sacrifice buys */}
                    {k === "point"
                      ? <span style={{ fontFamily: dispFont, fontSize: 13, color: C.gold, letterSpacing: ".04em" }}>+1★</span>
                      : <PieceIcon kind={k} color={g.players[actor].color} size={Math.min(26, railH - 6)} />}</button>
                );
              })}
            </div>
          )}
        </div>
        )}
        {/* closed for this turn: a small tab in the board's corner brings it back */}
        {railN > 0 && !railOpen && (
          <button title="rail-open" onClick={() => setRailShut(-1)} style={{ position: "absolute", bottom: 8, [lefty ? "left" : "right"]: 0,
            width: 30, height: 44, padding: 0, cursor: "pointer", background: "rgba(224,164,55,.16)", border: `1px solid ${C.gold}`,
            [lefty ? "borderLeft" : "borderRight"]: "none", borderRadius: lefty ? "0 6px 6px 0" : "6px 0 0 6px",
            color: C.gold, fontFamily: dispFont, fontSize: 13, lineHeight: 1.1 }}>{lefty ? "›" : "‹"}<br />{railN}</button>
        )}
        {gains && (
          <div key={gains.key} style={{ position: "absolute", top: "38%", left: 0, right: 0, textAlign: "center",
            pointerEvents: "none", fontFamily: dispFont, fontSize: 30, color: C.gold,
            textShadow: "0 2px 8px rgba(0,0,0,.85)", animation: "hbGain 2.6s ease-out forwards" }}>
            <style>{"@keyframes hbGain{0%{opacity:0;transform:translateY(14px)}12%{opacity:1;transform:translateY(0)}75%{opacity:1}100%{opacity:0;transform:translateY(-16px)}}"}</style>
            {gains.text}
          </div>
        )}
      </div>

      {/* nothing is placed until this is tapped */}
      {pendingValid && (
        <div style={{ display: "flex", gap: 8, padding: "10px 14px", borderTop: `1px solid ${C.line}`, background: "rgba(224,164,55,.07)" }}>
          {/* on the shore during setup the same edge takes either piece */}
          {(g.phase !== "setupRoad" || effSel.roadOpts.has(pending.id)) && (
            <Btn tone="go" style={{ flex: 1, padding: "12px", fontSize: 15 }} onClick={() => confirmPick(false)}>
              {confirmLabel[pending.kind] || "Confirm"}
            </Btn>
          )}
          {g.phase === "setupRoad" && effSel.shipOpts.has(pending.id) && (
            <Btn tone="go" style={{ flex: 1, padding: "12px", fontSize: 15 }} onClick={() => confirmPick(true)}>
              {confirmLabel.ship}
            </Btn>
          )}
          <Btn onClick={() => setPending(null)} style={{ padding: "12px 14px" }}>Cancel</Btn>
        </div>
      )}

      <div style={{ padding: "10px 14px", borderTop: `1px solid ${C.line}`, borderBottom: `1px solid ${C.line}` }}>
        <div title="turn-bar" style={{ display: "flex", alignItems: "center", gap: 10, flexDirection: lefty ? "row-reverse" : "row" }}>
          {g.dice && (
            <span style={{ display: "inline-flex", flexDirection: "column", gap: 3, flexShrink: 0 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                <Die key={"d0-" + g.rolls.length} n={g.dice[0]} hot={g.dice[0] + g.dice[1] === 7} />
                <Die key={"d1-" + g.rolls.length} n={g.dice[1]} hot={g.dice[0] + g.dice[1] === 7} />
                <span style={{ fontFamily: dispFont, fontSize: 24, marginLeft: 3,
                  color: g.dice[0] + g.dice[1] === 7 ? C.rust : C.gold }}>{g.dice[0] + g.dice[1]}</span>
              </span>
              {/* the four rolls before this one, tucked under it — no row of their own */}
              {g.rolls.length > 1 && (
                <span title="last-rolls" onClick={() => setModal({ k: "rolls" })} style={{ color: C.parchDim, fontSize: 11,
                  fontFamily: dispFont, letterSpacing: ".08em", cursor: "pointer", whiteSpace: "nowrap" }}>
                  LAST {g.rolls.slice(-5, -1).reverse().map((n, i) => (
                    <span key={i} style={{ color: n === 7 ? C.rust : C.parchDim, marginLeft: 5 }}>{n}</span>
                  ))}
                </span>
              )}
            </span>
          )}
          {/* the one thing you must do now sits here, under the board, never below the fold */}
          {myTurn && g.phase === "roll" ? (
            <>
              <Btn tone="go" style={{ flex: 1, padding: "14px", fontSize: 16 }}
                onClick={() => apply((d) => rollDice(d))}>Roll the dice</Btn>
              {/* a knight is the one card you may play before the dice — easy to miss */}
              {g.devHands[actor].some(devPlayable) && (
                <button title="knight-first" className="hb-urgent" onClick={() => playDevType("knight")}
                  style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0, background: "rgba(224,164,55,.16)",
                    border: `1px solid ${C.gold}`, color: C.gold, borderRadius: 5, padding: "6px 9px", cursor: "pointer",
                    fontFamily: dispFont, fontSize: 11, letterSpacing: ".08em", textTransform: "uppercase", textAlign: "left", lineHeight: 1.25 }}>
                  <DevIcon type="knight" size={30} /><span>Play<br />knight</span></button>
              )}
            </>
          ) : (
            <span style={{ fontSize: 15, lineHeight: 1.4 }}>{status}</span>
          )}
          {owed > 0 && (
            <Btn tone="warn" style={{ [lefty ? "marginRight" : "marginLeft"]: "auto", padding: "8px 13px", fontSize: 12, flexShrink: 0 }}
              onClick={() => setModal({ k: "discard" })}>Discard {owed} cards</Btn>
          )}
          {owedGold > 0 && (
            <Btn tone="go" style={{ [lefty ? "marginRight" : "marginLeft"]: "auto", padding: "8px 13px", fontSize: 12, flexShrink: 0 }}
              onClick={() => setModal({ k: "gold" })}>💰 Pick {owedGold}</Btn>
          )}
          {myTurn && g.phase === "main" && (
            <Btn tone="warn" style={{ [lefty ? "marginRight" : "marginLeft"]: "auto", padding: "13px 18px", fontSize: 14, flexShrink: 0 }}
              onClick={() => apply((d) => endTurn(d))}>End turn</Btn>
          )}
          {!myTurn && g.winner == null && owed === 0 && owedGold === 0 && g.players[g.turn]?.claimed && (
            <Btn title="pick-mascot" onClick={() => setModal({ k: "mascot" })} style={{ [lefty ? "marginRight" : "marginLeft"]: "auto", padding: "8px 10px", fontSize: 12, flexShrink: 0 }}>▾</Btn>
          )}
          {!myTurn && g.winner == null && owed === 0 && owedGold === 0 && g.players[g.turn]?.claimed && (
            <Btn title={`send-${mascotPick}`} style={{ padding: "8px 13px", fontSize: 12, flexShrink: 0 }}
              onClick={sendGull}>{mascotPick === "photo" && myPhoto()
                ? <img src={myPhoto()} alt="" style={{ width: 16, height: 16, borderRadius: "50%", objectFit: "cover", verticalAlign: "-3px" }} />
                : MASCOTS[mascotPick].emoji} Send</Btn>
          )}
        </div>
        {note && <div style={{ marginTop: 6, color: note.startsWith("You stole") || MASCOT_LIST.some((m) => note.startsWith(MASCOTS[m].emoji)) || note.includes("accepted your trade") ? C.gold : "#f0b9a8", fontSize: 13, lineHeight: 1.4 }}>{note}</div>}
      </div>

      {/* the crew's chat, one line, always in view and lit while there is
          something unread — tap to open. The log lives behind its button. */}
      {(() => {
        const last = (g.chat || [])[(g.chat || []).length - 1];
        const unread = Math.max(0, (g.chat?.length || 0) - chatSeen);
        const oneLine = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0, flex: 1 };
        return (
          <div title="chat-strip" onClick={() => setModal({ k: "chat" })} style={{ padding: unread ? "10px 14px" : "7px 14px",
            borderBottom: `1px solid ${unread ? C.gold : C.line}`, borderTop: unread ? `1px solid ${C.gold}` : "none",
            background: unread ? "rgba(224,164,55,.14)" : "rgba(255,255,255,.02)",
            display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: unread ? 15 : 13 }}>
            <span style={{ fontFamily: dispFont, fontSize: 11, letterSpacing: ".1em", color: unread ? C.gold : C.parchDim, flexShrink: 0 }}>
              CHAT{unread ? ` ${Math.min(40, unread)}` : ""}</span>
            {last ? (
              <span style={{ ...oneLine, color: unread ? C.parch : C.parchDim }}>
                <span style={{ color: last.p === actor ? C.gold : C.parchDim, fontFamily: dispFont, fontSize: 12 }}>{pname(g, last.p)}</span>
                {" "}{/^\[\[img:/.test(last.m) ? "📷 photo" : last.m}
              </span>
            ) : <span style={{ ...oneLine, color: C.parchDim, fontStyle: "italic" }}>say something to the crew</span>}
            <span style={{ color: C.parchDim, flexShrink: 0 }}>›</span>
          </div>
        );
      })()}

      {/* your hand rides directly under the board — the thing you check most */}
      {actor != null && (
        <div style={{ padding: "10px 14px", borderBottom: `1px solid ${C.line}`, background: "rgba(255,255,255,.02)" }}>
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between" }}>
            <Eyebrow>Your hand — {handTotal(hand)} cards</Eyebrow>
            <button title="extended-view" onClick={() => { rememberExtended(!extended); setExtended(!extended); }}
              style={{ background: "transparent", border: "none", padding: "0 0 6px", cursor: "pointer", fontFamily: dispFont,
                fontSize: 10, letterSpacing: ".18em", textTransform: "uppercase", color: extended ? C.gold : C.parchDim }}>
              Extended view {extended ? "on" : "off"}</button>
            <button title="hand-side" onClick={() => { rememberLefty(!lefty); setLefty(!lefty); }}
              style={{ background: "transparent", border: "none", padding: "0 0 6px", cursor: "pointer", fontFamily: dispFont,
                fontSize: 10, letterSpacing: ".18em", textTransform: "uppercase", color: C.parchDim }}>
              {lefty ? "Left" : "Right"} hand</button>
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            {RES.map((r) => <Chip key={r} res={r} n={hand[r]} />)}
          </div>
          {/* your development cards, one symbol each: lit and pulsing when it
              can be played right now — a tap explains the card and plays it */}
          {g.devHands[actor].some((c) => !c.used) && (
            <div title="dev-row" style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
              {Object.keys(DEV_LABEL).filter((t) => g.devHands[actor].some((c) => !c.used && c.type === t)).map((t) => {
                const mineOf = g.devHands[actor].filter((c) => !c.used && c.type === t);
                const ready = mineOf.some(devPlayable);
                return (
                  <button key={t} title={`dev-${t}`} className={ready ? "hb-urgent" : undefined}
                    onClick={() => { if (!playDevType(t)) { if (extended) setModal({ k: "devcard", type: t }); else setTab("cards"); } }} style={{ display: "flex", alignItems: "center", gap: 5,
                    background: ready ? "rgba(224,164,55,.16)" : "rgba(255,255,255,.03)",
                    border: `1px solid ${ready ? C.gold : C.line}`, color: ready ? C.gold : C.parchDim,
                    borderRadius: 5, padding: "4px 8px 4px 5px", fontFamily: dispFont, fontSize: 11, letterSpacing: ".08em",
                    textTransform: "uppercase", cursor: "pointer", whiteSpace: "nowrap" }}>
                    <span style={{ opacity: ready || t === "vp" ? 1 : 0.6 }}><DevIcon type={t} size={24} /></span>
                    {DEV_SHORT[t]}{mineOf.length > 1 ? ` ×${mineOf.length}` : ""}</button>
                );
              })}
            </div>
          )}
          {/* your ports: lit and pulsing when the hand covers the rate, dim when
              it doesn't — a tap opens the bank sheet with that side filled in */}
          {myTurn && g.phase === "main" && myPorts.length > 0 && (
            <div title="port-row" style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
              {myPorts.map((pt) => {
                const rate = pt === "any" ? 3 : 2;
                const ready = pt === "any"
                  ? RES.some((r) => tradeRate(g, actor, r) === 3 && hand[r] >= 3)
                  : hand[pt] >= 2;
                return (
                  <button key={pt} title={`port-${pt}`} className={ready ? "hb-urgent" : undefined}
                    onClick={() => setModal({ k: "bank", give: pt === "any" ? null : pt })} style={{ flex: 1,
                    background: ready ? "rgba(224,164,55,.16)" : "rgba(255,255,255,.03)",
                    border: `1px solid ${ready ? C.gold : C.line}`, color: ready ? C.gold : C.parchDim, opacity: ready ? 1 : 0.45,
                    borderRadius: 5, padding: "6px 4px", fontFamily: dispFont, fontSize: 11, letterSpacing: ".08em",
                    textTransform: "uppercase", cursor: "pointer", whiteSpace: "nowrap" }}>
                    ⚓ {pt === "any" ? "Any" : RES_LABEL[pt]} {rate}:1</button>
                );
              })}
            </div>
          )}
        </div>
      )}

      <div style={{ padding: "12px 14px" }}>
        {g.winner != null && (
          <div style={{ border: `1px solid ${C.gold}`, borderRadius: 7, padding: 14, marginBottom: 12, background: "rgba(224,164,55,.1)" }}>
            <div style={{ fontFamily: dispFont, fontSize: 22, letterSpacing: ".12em" }}>🎆 {pname(g, g.winner).toUpperCase()} WINS 🎆</div>
            <div style={{ marginTop: 4, color: C.parchDim, fontSize: 13 }}>
              …after drafting {ORDINAL[draftPos({ o: g.setupOrder.slice(0, g.players.length).join("") }, g.winner)]} this game.
            </div>
            {cupOf(g) >= 0 && (() => {
              const k = cupOf(g), cw = cupWinners(g);
              return (
                <div title="cup-result" style={{ marginTop: 10, border: `1px solid ${C.gold}`, borderRadius: 5, padding: "8px 10px" }}>
                  <div style={{ fontFamily: dispFont, fontSize: 16, letterSpacing: ".08em", color: C.gold }}>
                    🏆 {CUPS[k].icon} {CUPS[k].name.toUpperCase()}</div>
                  <div style={{ fontSize: 13, color: C.parch, marginTop: 2 }}>
                    {cw.length ? `${cw.map((i) => pname(g, i)).join(" and ")} take${cw.length > 1 ? "" : "s"} the trophy — ${CUPS[k].stat(g, cw[0])} ${CUPS[k].unit}.`
                      : "Nobody scored — the trophy stays in the cabinet."}
                  </div>
                </div>
              );
            })()}
            <div style={{ marginTop: 10, borderTop: `1px solid ${C.line}`, paddingTop: 10 }}>
              <Eyebrow>Series — {g.gameNo} game{g.gameNo === 1 ? "" : "s"} in</Eyebrow>
              {(() => {
                const tro = trophiesNow(g);
                return standings(g).map((s, rank) => (
                  <div key={s.i} style={{ display: "flex", alignItems: "center", gap: 8, padding: "3px 0" }}>
                    <span style={{ width: 16, fontFamily: dispFont, fontSize: 12, color: C.parchDim }}>{rank + 1}</span>
                    <span style={{ width: 9, height: 9, borderRadius: 2, background: swatchBg(g.players[s.i].color) }} />
                    <span style={{ flex: 1, fontSize: 14, color: rank === 0 ? C.gold : C.parch }}>{s.name}</span>
                    {cabinet(tro[s.i]) && <span title="trophy-shelf" onClick={() => setModal({ k: "cups" })} style={{ fontSize: 13, cursor: "pointer" }}>{cabinet(tro[s.i])}</span>}
                    <span style={{ fontFamily: dispFont, fontSize: 15, color: rank === 0 ? C.gold : C.parch }}>{s.w}</span>
                  </div>
                ));
              })()}
              {(() => {
                const n = nextCupGame(g.gameNo || 1), k = cupFor(n);
                return (
                  <div title="next-cup" onClick={() => setModal({ k: "cups", cup: k })} style={{ marginTop: 6, fontSize: 12, cursor: "pointer", color: n === (g.gameNo || 1) + 1 ? C.gold : C.parchDim }}>
                    {n === (g.gameNo || 1) + 1
                      ? `🏆 Next island is the ${CUPS[k].name} — ${CUPS[k].what} takes the trophy.`
                      : `Next cup: game ${n}, the ${CUPS[k].name} ${CUPS[k].icon}`}
                  </div>
                );
              })()}
            </div>
            {actor != null && !g.rematch && (
              <div title="next-island" style={{ marginTop: 12 }}>
                <Eyebrow>Next island</Eyebrow>
                <MapPick value={nextMap || g.map || "classic"} onChange={setNextMap} />
                {g.players.length < 4 && (
                  <label title="add-player" style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10, fontSize: 14, cursor: "pointer" }}>
                    <input type="checkbox" checked={nextExtra} onChange={(e) => setNextExtra(e.target.checked)}
                      style={{ width: 20, height: 20, accentColor: C.gold }} />
                    <span>Add a new player to the arena</span>
                  </label>
                )}
              </div>
            )}
            {(actor != null || g.rematch) && (
              <Btn tone="go" style={{ width: "100%", marginTop: 12, padding: "13px", fontSize: 15 }}
                onClick={startRematch}>
                {g.rematch ? "Join the rematch" : nextExtra ? "Rematch — open a seat for one more" : "Rematch — same crew, new island"}
              </Btn>
            )}
            <div style={{ marginTop: 8, color: C.parchDim, fontSize: 12, lineHeight: 1.5 }}>
              {g.rematch
                ? "The next island is already waiting — everyone keeps their seat."
                : nextExtra
                  ? "Everyone keeps their seat, stars and trophies. The island waits in the lobby until the new player joins from the invite link; they start from zero."
                  : "Everyone lands straight in, seats and all. Turn order is redrawn."}
            </div>
          </div>
        )}
        {g.winner != null && <Fireworks letter={actor == null || actor === g.winner ? "W" : "L"} />}

        {/* a trade offer aimed at you — answer from any phase, any turn */}
        {g.trade && g.trade.to === actor && g.winner == null && (
          <div style={{ border: `1px solid ${C.gold}`, borderRadius: 7, padding: 14, marginBottom: 12, background: "rgba(224,164,55,.08)" }}>
            <Eyebrow>{pname(g, g.trade.from)} offers you a trade</Eyebrow>
            <div style={{ fontSize: 15, lineHeight: 1.6, marginBottom: 10 }}>
              You get <b>{fmtHand(g.trade.give)}</b> — you give <b>{fmtHand(g.trade.want)}</b>.
              <span style={{ color: C.parchDim, fontSize: 13 }}> Offer expires in ~{Math.max(1, Math.ceil((TRADE_MS() - (now - (g.trade.at || 0))) / 60000))}m.</span>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <Btn tone="go" style={{ flex: 1 }} disabled={!RES.every((r) => hand[r] >= (g.trade.want[r] || 0))}
                onClick={() => apply((d) => acceptTrade(d))}>
                {RES.every((r) => hand[r] >= (g.trade.want[r] || 0)) ? "Accept" : "Can't afford it"}
              </Btn>
              <Btn tone="warn" style={{ flex: 1 }} onClick={() => apply((d) => declineTrade(d, false))}>Decline</Btn>
            </div>
          </div>
        )}

        {/* same for gold nobody came back to pick: a random draw from the bank */}
        {actor != null && g.phase === "gold" && g.sevenAt > 0 && now - g.sevenAt > (window.HARBOR_DEPUTY_MS || 600000) &&
          Object.keys(g.pendingGold || {}).map(Number).filter((p) => p !== actor).map((p) => (
            <Btn key={"g" + p} tone="warn" style={{ width: "100%", marginBottom: 10 }}
              onClick={() => apply((d) => deputyGold(d, p, actor))}>
              {pname(g, p)} is holding things up — draw their {g.pendingGold[p]} gold at random
            </Btn>
          ))}

        {/* someone wandered off mid-seven: after a long wait, anyone may throw
            random cards for them (it's announced in the log) */}
        {actor != null && g.phase === "discard" && g.sevenAt > 0 && now - g.sevenAt > (window.HARBOR_DEPUTY_MS || 600000) &&
          Object.keys(g.pendingDiscard).map(Number).filter((p) => p !== actor).map((p) => (
            <Btn key={p} tone="warn" style={{ width: "100%", marginBottom: 10 }}
              onClick={() => apply((d) => deputyDiscard(d, p, actor))}>
              {pname(g, p)} is holding things up — discard {g.pendingDiscard[p]} random cards for them
            </Btn>
          ))}

        {myTurn && g.phase === "steal" && (
          <div style={{ marginBottom: 12 }}>
            <Eyebrow>Rob one of them</Eyebrow>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {g.stealFrom.map((i) => (
                <Btn key={i} tone="warn" onClick={() => apply((d) => stealFrom(d, i, actor))}>
                  {pname(g, i)} ({handTotal(g.hands[i])})
                </Btn>
              ))}
            </div>
          </div>
        )}

        {myTurn && g.phase === "main" && (
          <>
            <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
              {["build", "trade", "cards"].map((t) => (
                <button key={t} onClick={() => setTab(t)} style={{ flex: 1,
                  background: tab === t ? "rgba(224,164,55,.14)" : "rgba(255,255,255,.03)",
                  border: `1px solid ${tab === t ? C.gold : C.line}`, color: tab === t ? C.gold : C.parchDim,
                  borderRadius: 5, padding: "8px", fontFamily: dispFont, fontSize: 12,
                  letterSpacing: ".14em", textTransform: "uppercase", cursor: "pointer" }}>{t}</button>
              ))}
            </div>

            {tab === "build" && !extended && (
              <div style={{ color: C.parchDim, fontSize: 13, lineHeight: 1.5 }}>
                {g.freeRoads > 0 && <div style={{ color: C.gold, marginBottom: 4 }}>Road building: {g.freeRoads} free left.</div>}
                Tap a lit piece beside the board to build it.
                {sel && <div style={{ color: C.gold, marginTop: 4 }}>Tap a highlighted spot on the board.</div>}
              </div>
            )}
            {tab === "build" && extended && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {g.freeRoads > 0 && <div style={{ color: C.gold, fontSize: 13 }}>Road building: {g.freeRoads} free left.</div>}
                <BuildRow label="Road" cost="1 brick · 1 lumber" note={`${countOwned(g, actor, "road")}/15`}
                  disabled={!canDo("road")}
                  active={sel?.kind === "road"} onClick={() => startBuild("road")} />
                {seaMap && (
                  <BuildRow label="Ship" cost="1 lumber · 1 wool" note={`${countOwned(g, actor, "ship")}/15`}
                    disabled={!canDo("ship")}
                    active={sel?.kind === "ship"} onClick={() => startBuild("ship")} />
                )}
                <BuildRow label="Town" cost="1 brick · 1 lumber · 1 wool · 1 grain" note={`${countOwned(g, actor, "settlement")}/5`}
                  disabled={!canDo("town")}
                  active={sel?.kind === "town"} onClick={() => startBuild("town")} />
                <BuildRow label="City" cost="2 grain · 3 ore" note={`${countOwned(g, actor, "city")}/4`}
                  disabled={!canDo("city")}
                  active={sel?.kind === "city"} onClick={() => startBuild("city")} />
                <BuildRow label="Development card" cost="1 wool · 1 grain · 1 ore" note={`${g.devDeck.length} left`}
                  disabled={!canDo("dev")} onClick={() => apply((d) => buyDev(d, actor))} />
                {g.rules?.masters && (
                  <BuildRow label="Sacrifice to the Catan Lords" cost="2 of every resource · 1 point" note={`${pointsBought(g, actor)} made`}
                    disabled={!canDo("point")} onClick={() => setModal({ k: "point" })} />
                )}
                {sel && <div style={{ color: C.gold, fontSize: 13 }}>Tap a highlighted spot on the board.</div>}
              </div>
            )}

            {tab === "trade" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <Btn onClick={() => setModal({ k: "bank" })} disabled={handTotal(hand) < 2}>Trade with the bank</Btn>
                {g.trade && g.trade.from === actor ? (
                  <div style={{ border: `1px solid ${C.gold}`, borderRadius: 6, padding: 12 }}>
                    <div style={{ fontSize: 14, lineHeight: 1.5, marginBottom: 8 }}>
                      Waiting on {pname(g, g.trade.to)}: your {fmtHand(g.trade.give)} for their {fmtHand(g.trade.want)}.
                      <span style={{ color: C.parchDim }}> Expires in ~{Math.max(1, Math.ceil((TRADE_MS() - (now - (g.trade.at || 0))) / 60000))}m.</span>
                    </div>
                    <Btn tone="warn" onClick={() => apply((d) => declineTrade(d, true))}>Withdraw the offer</Btn>
                  </div>
                ) : (
                  <Btn onClick={() => setModal({ k: "offer" })} disabled={handTotal(hand) < 1}>Offer a trade</Btn>
                )}
                <div style={{ color: C.parchDim, fontSize: 13, lineHeight: 1.55 }}>
                  They get the offer on their phone and accept or decline there. One open offer at a time.
                </div>
                <div style={{ color: C.parchDim, fontSize: 13 }}>
                  Your rates: {RES.map((r) => `${RES_LABEL[r]} ${tradeRate(g, actor, r)}:1`).join(" · ")}
                </div>
              </div>
            )}

            {tab === "cards" && (
              <>
                <DevList g={g} actor={actor} devPlayable={devPlayable} apply={apply} setModal={setModal} />
                <div style={{ marginTop: 10, color: C.parchDim, fontSize: 13, lineHeight: 1.5 }}>
                  You've played: {playedSummary(g, actor) || "nothing yet"}
                </div>
              </>
            )}
          </>
        )}

        {myTurn && g.phase === "roll" && g.devHands[actor].some(devPlayable) && (
          <div title="knight-list" style={{ marginTop: 12 }}>
            <Eyebrow>You may play a knight before rolling</Eyebrow>
            <DevList g={g} actor={actor} devPlayable={devPlayable} apply={apply} setModal={setModal} />
          </div>
        )}

      </div>

      {modal && <Modals modal={modal} setModal={setModal} g={g} actor={actor} hand={hand} apply={apply} owed={owed} setNote={setNote} onMascot={setMascotPick} />}
    </div>
  );
}

function DevList({ g, actor, devPlayable, apply, setModal }) {
  const cards = g.devHands[actor].filter((c) => !c.used);
  if (!cards.length) return <div style={{ color: C.parchDim, fontSize: 14 }}>No development cards.</div>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {cards.map((c, i) => {
        const idx = g.devHands[actor].indexOf(c);
        const ok = devPlayable(c);
        return (
          <div key={i} style={{ border: `1px solid ${C.line}`, borderRadius: 6, padding: "10px 12px" }}>
            <div style={{ fontFamily: dispFont, fontSize: 14, letterSpacing: ".1em", textTransform: "uppercase" }}>{DEV_LABEL[c.type]}</div>
            <div style={{ color: C.parchDim, fontSize: 13, margin: "3px 0 8px" }}>{DEV_TEXT[c.type]}</div>
            {c.type !== "vp" && (
              <Btn disabled={!ok} onClick={() => {
                if (c.type === "plenty") return setModal({ k: "plenty", idx });
                if (c.type === "monopoly") return setModal({ k: "monopoly", idx });
                apply((d) => playDev(d, actor, idx, null));
              }}>{ok ? "Play" : c.turn >= g.turnNo ? "Bought this turn" : "Not now"}</Btn>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Modals({ modal, setModal, g, actor, hand, apply, owed, setNote, onMascot }) {
  const [pick, setPick] = useState(emptyHand());
  const [give, setGive] = useState(emptyHand());
  const [want, setWant] = useState(emptyHand());
  const [plenty, setPlenty] = useState(emptyHand());
  const [partner, setPartner] = useState(null);
  const [bankGive, setBankGive] = useState(null);
  const [bankWant, setBankWant] = useState(null);
  const [newName, setNewName] = useState(actor != null ? g.players[actor].name : "");
  const [chatText, setChatText] = useState("");
  const [shooting, setShooting] = useState(false);
  const [secretWord, setSecretWord] = useState("");
  const [arenaName, setArenaName] = useState(g.arena?.name || "");
  const [draftRules, setDraftRules] = useState({ win: 10, friendly: false, classic: false, masters: false });
  const [pickKind, setPickKind] = useState(() => myMascot());
  const [pickWord, setPickWord] = useState(() => myWord());
  const [pickPhoto, setPickPhoto] = useState(() => myPhoto());
  useEffect(() => {
    setPick(emptyHand()); setGive(emptyHand()); setWant(emptyHand());
    setPlenty(emptyHand()); setPartner(null); setBankGive(modal.give || null); setBankWant(null);
    setNewName(actor != null ? g.players[actor].name : ""); setSecretWord("");
    setArenaName(g.arena?.name || "");
    setDraftRules({ win: g.rules?.win || 10, friendly: !!g.rules?.friendly, classic: !!g.rules?.classic, masters: !!g.rules?.masters });
  }, [modal.k]);
  const close = () => setModal(null);
  const cap = (n) => ({ brick: n, lumber: n, wool: n, grain: n, ore: n });

  if (modal.k === "log") {
    const series = (g.gameNo || 1) > 1 || (g.wins || []).some((w) => w > 0);
    /* wins by game length come from the per-game record, which is capped and
       older than the rule itself — so it's only shown once lengths differ */
    const hist = seriesHistory(g);
    const lengths = [...new Set(hist.map((e) => e.t || 10))].sort((a, b) => a - b);
    const partial = hist.length < (g.wins || []).reduce((x, y) => x + y, 0) + (g.winner != null ? 1 : 0);
    const tro = trophiesNow(g);
    return (
      <Sheet title="Recent moves" onClose={close}>
        <div style={{ marginBottom: 14, display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <Eyebrow>Arena</Eyebrow>
            <div style={{ fontFamily: dispFont, fontSize: 17, color: g.arena?.name ? C.gold : C.parchDim,
              fontStyle: g.arena?.name ? "normal" : "italic", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {g.arena?.name || "Unnamed"}</div>
          </div>
          {actor != null && (
            <Btn onClick={() => setModal({ k: "arena" })} style={{ padding: "6px 10px", fontSize: 12 }}>
              {g.arena?.name ? "Rename arena" : "Name this arena"}</Btn>
          )}
        </div>
        <div style={{ marginBottom: 14, display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <Eyebrow>House rules</Eyebrow>
            <div style={{ fontSize: 14, color: C.parch }}>{rulesLine(g.rules)}{mapLine(g)}</div>
          </div>
          {actor != null && g.winner == null && (
            <Btn onClick={() => setModal({ k: "rules" })} style={{ padding: "6px 10px", fontSize: 12 }}>Change rules</Btn>
          )}
        </div>
        {series && (
          <div style={{ marginBottom: 14, border: `1px solid ${C.line}`, borderRadius: 6, padding: 12 }}>
            <Eyebrow>{g.arena?.name || "Series"} — game {g.gameNo}</Eyebrow>
            {standings(g).map((s, rank) => {
              const tot = (k) => (g.seriesStats?.[s.i]?.[k] || 0) + (g.stats?.[s.i]?.[k] || 0);
              return (
                <div key={s.i} style={{ padding: "3px 0" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span style={{ width: 16, fontFamily: dispFont, fontSize: 12, color: C.parchDim }}>{rank + 1}</span>
                    <span style={{ width: 9, height: 9, borderRadius: 2, background: swatchBg(g.players[s.i].color) }} />
                    <span style={{ flex: 1, fontSize: 14, color: rank === 0 && s.w > 0 ? C.gold : C.parch }}>{s.name}</span>
                    <span style={{ fontFamily: dispFont, fontSize: 15, color: rank === 0 && s.w > 0 ? C.gold : C.parch }}>{s.w}</span>
                  </div>
                  <div style={{ marginLeft: 33, fontSize: 11, color: C.parchDim }}>
                    gained {tot(0)} · stolen {tot(1)} · sevens {tot(2)}
                  </div>
                  {cabinet(tro[s.i]) && (
                    <div title="trophy-cabinet" onClick={() => setModal({ k: "cups", back: modal })} style={{ marginLeft: 33, fontSize: 12, color: C.gold, cursor: "pointer" }}>🏆 {cabinet(tro[s.i])} <span style={{ color: C.parchDim }}>· what are these?</span></div>
                  )}
                  {lengths.length > 1 && (
                    <div style={{ marginLeft: 33, fontSize: 11, color: C.parchDim }}>
                      {partial ? `last ${hist.length} games: ` : "wins: "}{lengths.map((t) => `${hist.filter((e) => e.w === s.i && (e.t || 10) === t).length} to ${t}`).join(" · ")}
                    </div>
                  )}
                </div>
              );
            })}
            {(() => {
              const cur = cupOf(g) >= 0 && g.winner == null, n = cur ? g.gameNo : nextCupGame(g.gameNo || 1);
              const c = CUPS[cupFor(n)];
              return (
                <div style={{ marginTop: 6, fontSize: 11, color: C.parchDim }}>
                  Every {CUP_EVERY}rd game is a cup. {cur ? "This one" : `Next: game ${n}`} — {c.icon} {c.name}, {c.what}.
                </div>
              );
            })()}
            {(() => {
              const hist = seriesHistory(g);
              if (!hist.length) return null;
              const n = g.players.length;
              const posW = Array.from({ length: n }, (_, p) => hist.filter((e) => draftPos(e, e.w) === p).length);
              const recent = hist.slice(-12);
              return (
                <div style={{ marginTop: 10, borderTop: `1px solid ${C.line}`, paddingTop: 8 }}>
                  <Eyebrow>Draft-order record — does going first matter?</Eyebrow>
                  <div style={{ fontSize: 12, color: C.parch, marginBottom: 8 }}>
                    {posW.map((w, p) => `${ORDINAL[p]} drafted: ${w} of ${hist.length}`).join(" · ")}
                  </div>
                  {g.players.map((pl, i) => (
                    <div key={i} style={{ display: "flex", alignItems: "center", gap: 8, padding: "2px 0" }}>
                      <span style={{ width: 9, height: 9, borderRadius: 2, background: swatchBg(pl.color) }} />
                      <span style={{ flex: 1, fontSize: 12, color: C.parchDim }}>{pl.name}</span>
                      <span style={{ display: "flex", gap: 4 }}>
                        {recent.map((e, k) => {
                          const won = e.w === i;
                          return (
                            <span key={k} style={{ width: 20, height: 20, display: "inline-flex", alignItems: "center",
                              justifyContent: "center", borderRadius: 3, fontFamily: dispFont, fontSize: 11,
                              border: `1px solid ${won ? C.gold : C.line}`, color: won ? C.gold : C.parchDim,
                              background: won ? "rgba(224,164,55,.12)" : "transparent" }}>{draftPos(e, i) < 0 ? "–" : draftPos(e, i) + 1}</span>
                          );
                        })}
                      </span>
                    </div>
                  ))}
                  <div style={{ marginTop: 6, fontSize: 11, color: C.parchDim }}>
                    One box per game, oldest left: the number is where they drafted; gold means they won it.
                  </div>
                </div>
              );
            })()}
          </div>
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
          {g.log.slice().reverse().map((l, i) => (
            <div key={i} style={{ color: i === 0 ? C.parch : C.parchDim, fontSize: 14, lineHeight: 1.4 }}>{l.m}</div>
          ))}
        </div>
        <div style={{ marginTop: 12, color: C.parchDim, fontSize: 12, lineHeight: 1.5 }}>
          The last thirty moves. Anything older is lost to the sea.
        </div>
      </Sheet>
    );
  }

  if (modal.k === "mascot") {
    const M = MASCOTS[pickKind];
    const takePhoto = async (file) => {
      if (!file || !canShrink()) return;
      try {
        const d = await shrinkPhoto(file);
        rememberPhoto(d); setPickPhoto(d); setPickKind("photo"); playQuack("photo");
      } catch { setNote("That picture didn't survive the trip — try another."); }
    };
    return (
      <Sheet title="What you send" onClose={close}
        footer={<Btn tone="go" style={{ flex: 1 }}
          onClick={() => { rememberMascot(pickKind, pickWord.trim()); onMascot(pickKind); close(); }}>Save</Btn>}>
        <Eyebrow>Your messenger</Eyebrow>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 14 }}>
          {MASCOT_LIST.map((m) => {
            const on = pickKind === m;
            const tile = { flex: "1 1 30%", textAlign: "center", boxSizing: "border-box",
              background: on ? "rgba(224,164,55,.16)" : "rgba(255,255,255,.04)",
              border: `1px solid ${on ? C.gold : C.line}`, color: on ? C.gold : C.parchDim,
              borderRadius: 5, padding: "10px 4px", fontFamily: dispFont, fontSize: 13, cursor: "pointer", textTransform: "capitalize" };
            const face = m === "photo" && pickPhoto
              ? <img src={pickPhoto} alt="" style={{ width: 30, height: 30, borderRadius: "50%", objectFit: "cover", display: "block", margin: "0 auto 2px" }} />
              : <span style={{ fontSize: 22, display: "block" }}>{MASCOTS[m].emoji}</span>;
            /* no picture yet: the tile is the camera / photo picker itself */
            if (m === "photo" && !pickPhoto) return (
              <label key={m} title="mascot-photo" style={tile}>
                {face}{MASCOTS[m].noun}
                <input type="file" accept="image/*" hidden onChange={(e) => { takePhoto(e.target.files[0]); e.target.value = ""; }} />
              </label>
            );
            return (
              <button key={m} title={"mascot-" + m} onClick={() => { setPickKind(m); playQuack(m); }} style={tile}>
                {face}{MASCOTS[m].noun}</button>
            );
          })}
        </div>
        {pickPhoto && (
          <label title="mascot-photo-retake" style={{ display: "inline-block", marginTop: -6, marginBottom: 14, color: C.parchDim, fontFamily: dispFont,
            fontSize: 11, letterSpacing: ".12em", textTransform: "uppercase", cursor: "pointer" }}>
            📸 Change the mugshot
            <input type="file" accept="image/*" hidden onChange={(e) => { takePhoto(e.target.files[0]); e.target.value = ""; }} />
          </label>
        )}
        <Eyebrow>What it says{pickWord.trim() ? "" : ` — ${M.bubble} unless you change it`}</Eyebrow>
        <input value={pickWord} onChange={(e) => setPickWord(e.target.value.slice(0, WORD_MAX))} maxLength={WORD_MAX}
          placeholder={M.bubble}
          style={{ width: "100%", boxSizing: "border-box", background: "rgba(255,255,255,.05)", border: `1px solid ${C.line}`,
            borderRadius: 4, padding: "10px", color: C.parch, fontFamily: bodyFont, fontSize: 16, textTransform: "uppercase" }} />
        <div style={{ marginTop: 10, color: C.parchDim, fontSize: 13, lineHeight: 1.5 }}>
          Yours alone — everyone else picks their own. Tap a creature to hear it; the mugshot takes a photo or picks one, cropped square and kept only on this phone until you send it. The whole island sees and hears whatever you send.
        </div>
      </Sheet>
    );
  }

  if (modal.k === "rules") {
    const floor = minWinTarget(g);
    const cur = { win: g.rules?.win || 10, friendly: !!g.rules?.friendly, classic: !!g.rules?.classic, masters: !!g.rules?.masters };
    const changed = draftRules.win !== cur.win || draftRules.friendly !== cur.friendly || draftRules.classic !== cur.classic || draftRules.masters !== cur.masters;
    const mastersBlocked = !cur.masters && mastersWouldWin(g, draftRules.win);
    const toggle = (key, label, hint) => (
      <button onClick={() => setDraftRules((r) => ({ ...r, [key]: !r[key] }))} style={{ width: "100%", textAlign: "left",
        background: draftRules[key] ? "rgba(224,164,55,.16)" : "rgba(255,255,255,.04)",
        border: `1px solid ${draftRules[key] ? C.gold : C.line}`, color: draftRules[key] ? C.gold : C.parchDim,
        borderRadius: 5, padding: "9px 12px", fontFamily: dispFont, fontSize: 13, cursor: "pointer", marginBottom: 8 }}>
        {label} {draftRules[key] ? "— on" : "— off"} <span style={{ textTransform: "none", fontFamily: bodyFont, fontSize: 12 }}>({hint})</span>
      </button>
    );
    return (
      <Sheet title="House rules" onClose={close}
        footer={<Btn tone="go" disabled={!changed} style={{ flex: 1 }}
          onClick={() => { apply((d) => setRules(d, actor, draftRules), true); close(); }}>Save rules</Btn>}>
        <Eyebrow>Points to win</Eyebrow>
        {/* never below what someone already shows on the board — except back to where it is now */}
        <WinStepper value={draftRules.win} min={Math.min(Math.max(WIN_MIN, floor), cur.win)}
          onChange={(n) => setDraftRules((r) => ({ ...r, win: n }))} />
        {toggle("classic", "Road-splitting towns", "classic Catan: a town may land mid-road and cut a longest road")}
        {toggle("friendly", "Friendly robber", "no robbing anyone below 3 points")}
        {mastersBlocked
          ? <div style={{ color: C.parchDim, fontSize: 12, lineHeight: 1.5, marginBottom: 8 }}>Masters can't be switched on right now — the bonus would hand someone the game. Raise the target first.</div>
          : toggle("masters", "Masters", MASTERS_HINT)}
        <div style={{ marginTop: 6, color: C.parchDim, fontSize: 13, lineHeight: 1.5 }}>
          Changes apply from now on, are announced in the log, and carry into every rematch.
          A target someone has already reached on the board can't be picked.
        </div>
      </Sheet>
    );
  }

  if (modal.k === "arena") {
    const nm = arenaName.trim().slice(0, ARENA_NAME_MAX);
    return (
      <Sheet title="Arena name" onClose={close}
        footer={<Btn tone="go" disabled={!nm || nm === (g.arena?.name || "")} style={{ flex: 1 }}
          onClick={() => {
            apply((d) => {
              if ((d.arena?.name || "") === nm) return false;
              d.arena = { id: d.arena?.id || makeArenaId(), name: nm };
              say(d, `${pname(d, actor)} named the arena "${nm}".`);
            }, true);
            close();
          }}>Save</Btn>}>
        <Eyebrow>Name</Eyebrow>
        <input value={arenaName} onChange={(e) => setArenaName(e.target.value)} maxLength={ARENA_NAME_MAX}
          placeholder="Arena name"
          style={{ width: "100%", boxSizing: "border-box", background: "rgba(255,255,255,.05)", border: `1px solid ${C.line}`,
            borderRadius: 4, padding: "10px", color: C.parch, fontFamily: bodyFont, fontSize: 16 }} />
        <div style={{ marginTop: 10, color: C.parchDim, fontSize: 13, lineHeight: 1.5 }}>
          The name follows this crew through every rematch, along with the leaderboard.
        </div>
      </Sheet>
    );
  }

  if (modal.k === "rename") {
    const nm = newName.trim().slice(0, 14);
    const sw = secretWord.trim();
    return (
      <Sheet title="Your seat" onClose={close}
        footer={<Btn tone="go" disabled={!nm} style={{ flex: 1 }}
          onClick={() => {
            apply((d) => {
              const renamed = d.players[actor].name !== nm;
              if (!renamed && !sw) return false;
              if (renamed) {
                say(d, `${d.players[actor].name} is now ${nm}.`);
                d.players[actor].name = nm;
              }
              if (sw) d.players[actor].lock = hashWord(sw);
            }, true);
            close();
          }}>Save</Btn>}>
        <Eyebrow>Name</Eyebrow>
        <input value={newName} onChange={(e) => setNewName(e.target.value)}
          style={{ width: "100%", boxSizing: "border-box", background: "rgba(255,255,255,.05)", border: `1px solid ${C.line}`,
            borderRadius: 4, padding: "10px", color: C.parch, fontFamily: bodyFont, fontSize: 16, marginBottom: 14 }} />
        <Eyebrow>Secret word{g.players[actor].lock ? " — set" : ""}</Eyebrow>
        <input value={secretWord} onChange={(e) => setSecretWord(e.target.value)}
          placeholder={g.players[actor].lock ? "Enter a new one to change it" : "Optional"}
          style={{ width: "100%", boxSizing: "border-box", background: "rgba(255,255,255,.05)", border: `1px solid ${C.line}`,
            borderRadius: 4, padding: "10px", color: C.parch, fontFamily: bodyFont, fontSize: 16 }} />
        <div style={{ marginTop: 10, color: C.parchDim, fontSize: 13, lineHeight: 1.5 }}>
          If you ever open the game on a different phone, the secret word proves the seat is yours.
          Without one, anyone can rejoin as you (it does get announced in the log).
        </div>
      </Sheet>
    );
  }

  if (modal.k === "chat") {
    const send = async () => {
      const m = chatText.trim();
      if (!m || actor == null) return;
      const ok = await apply((d) => sendChat(d, actor, m), true);
      if (ok) setChatText("");
    };
    const canShoot = actor != null && typeof window.FileReader === "function" &&
      (() => { try { return !!document.createElement("canvas").getContext("2d"); } catch { return false; } })();
    const shoot = async (file) => {
      if (!file) return;
      setShooting(true);
      try {
        const dataUrl = await new Promise((ok, no) => {
          const fr = new window.FileReader();
          fr.onload = () => ok(fr.result); fr.onerror = no; fr.readAsDataURL(file);
        });
        const img = await new Promise((ok, no) => {
          const el = new window.Image();
          el.onload = () => ok(el); el.onerror = no; el.src = dataUrl;
        });
        const scale = Math.min(1, 900 / Math.max(img.width, img.height));
        const cv = document.createElement("canvas");
        cv.width = Math.round(img.width * scale); cv.height = Math.round(img.height * scale);
        cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
        const blob = await new Promise((ok) => cv.toBlob(ok, "image/jpeg", 0.72));
        const r = await fetch(new URL("/api/photo/" + g.code, window.location.href), {
          method: "POST", headers: { "Content-Type": "image/jpeg" }, body: blob,
        });
        if (r.status === 429) { setNote("The album's full for this game — it empties with the next one."); return; }
        const { id } = await r.json();
        await apply((d) => sendChat(d, actor, "[[img:" + id + "]]"), true);
      } catch { setNote("That photo didn't survive the trip — try another."); }
      finally { setShooting(false); }
    };
    const isEmojiOnly = (m) => [...m.replace(/\s/g, "")].length <= 3 && !/[A-Za-z0-9]/.test(m) &&
      /^[\p{Extended_Pictographic}‍️\s]+$/u.test(m);
    return (
      <Sheet title="Ship's chat" onClose={close}
        footer={actor != null && g.winner == null ? (
          <>
            {canShoot && (
              <label style={{ display: "inline-flex", alignItems: "center", cursor: "pointer", padding: "8px 10px",
                border: `1px solid ${C.line}`, borderRadius: 5, background: "rgba(255,255,255,.05)", fontSize: 17 }}>
                {shooting ? "…" : "📷"}
                <input type="file" accept="image/*" hidden disabled={shooting}
                  onChange={(e) => { shoot(e.target.files[0]); e.target.value = ""; }} />
              </label>
            )}
            <input value={chatText} placeholder="Say it to the whole table…"
              onChange={(e) => setChatText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") send(); }}
              style={{ flex: 1, minWidth: 0, background: "rgba(255,255,255,.05)", border: `1px solid ${C.line}`, borderRadius: 4,
                padding: "10px", color: C.parch, fontFamily: bodyFont, fontSize: 16 }} />
            <Btn tone="go" title="chat-send" disabled={!chatText.trim()} onClick={send}>Send</Btn>
          </>
        ) : undefined}>
        {(g.chat || []).length === 0 && (
          <div style={{ color: C.parchDim, fontSize: 14 }}>
            {g.winner != null ? "The gulls ate the chat when the anchor dropped." : "Nothing said yet. The gulls are listening."}
          </div>
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {(g.chat || []).map((c, i) => {
            const img = c.m.match(/^\[\[img:([a-z0-9]{6,16})\]\]$/);
            return (
              <div key={i} style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
                <span style={{ width: 8, height: 8, borderRadius: 2, background: swatchBg(g.players[c.p]?.color ?? 0), flexShrink: 0, alignSelf: img ? "flex-start" : "center", marginTop: img ? 6 : 0 }} />
                <span style={{ fontFamily: dispFont, fontSize: 12, color: c.p === actor ? C.gold : C.parchDim, flexShrink: 0 }}>{pname(g, c.p)}</span>
                {img ? (
                  <img src={"/api/photo/" + g.code + "/" + img[1]} alt="chat photo"
                    style={{ maxWidth: "78%", borderRadius: 8, border: `1px solid ${C.line}` }} />
                ) : (
                  <span style={{ fontSize: isEmojiOnly(c.m) ? 34 : 14, lineHeight: 1.4, overflowWrap: "anywhere" }}>{c.m}</span>
                )}
              </div>
            );
          })}
        </div>
        {actor != null && g.winner == null && (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 12 }}>
            {[MASCOTS[myMascot()].emoji, "🎲", "😂", "😭", "🔥", "🐑", "🧱", "🤝", "🏴‍☠️"].map((e) => (
              <button key={e} title={"emoji-" + e} onClick={() => apply((d) => sendChat(d, actor, e), true)}
                style={{ background: "rgba(255,255,255,.05)", border: `1px solid ${C.line}`, borderRadius: 5,
                  padding: "5px 9px", fontSize: 18, cursor: "pointer" }}>{e}</button>
            ))}
          </div>
        )}
        <div style={{ marginTop: 12, color: C.parchDim, fontSize: 12, lineHeight: 1.5 }}>
          The last forty messages travel with the game; photos live on the ship. Everything is burned when someone wins.
        </div>
      </Sheet>
    );
  }

  if (modal.k === "rolls") {
    const counts = {};
    for (let n = 2; n <= 12; n++) counts[n] = 0;
    g.rolls.forEach((n) => { counts[n] += 1; });
    const maxC = Math.max(1, ...Object.values(counts));
    const hot = g.rolls.length ? +Object.keys(counts).reduce((a, b) => (counts[b] > counts[a] ? b : a)) : null;
    return (
      <Sheet title={`Rolls — ${g.rolls.length} so far`} onClose={close}>
        {g.rolls.length === 0 && <div style={{ color: C.parchDim, fontSize: 14 }}>No dice have been rolled yet.</div>}
        {g.rolls.length > 0 && (
          <>
            <Eyebrow>Most recent first</Eyebrow>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginBottom: 16 }}>
              {g.rolls.slice(-24).reverse().map((n, i) => (
                <span key={i} style={{ width: 30, height: 30, display: "inline-flex", alignItems: "center", justifyContent: "center",
                  borderRadius: "50%", fontFamily: dispFont, fontSize: 14,
                  border: `1px solid ${n === 7 ? C.rust : C.line}`,
                  background: i === 0 ? "rgba(224,164,55,.16)" : "rgba(255,255,255,.04)",
                  color: n === 7 ? C.rust : i === 0 ? C.gold : C.parch }}>{n}</span>
              ))}
            </div>
            <Eyebrow>Hot and cold</Eyebrow>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {Array.from({ length: 11 }, (_, i) => i + 2).map((n) => (
                <div key={n} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ width: 20, textAlign: "right", fontFamily: dispFont, fontSize: 13,
                    color: n === 7 ? C.rust : n === hot && counts[n] > 0 ? C.gold : C.parch }}>{n}</span>
                  <div style={{ flex: 1, height: 14, background: "rgba(255,255,255,.04)", borderRadius: 3, overflow: "hidden" }}>
                    <div style={{ width: `${(counts[n] / maxC) * 100}%`, height: "100%",
                      background: n === 7 ? "rgba(164,85,61,.75)" : n === hot && counts[n] > 0 ? C.gold : "rgba(239,230,210,.35)" }} />
                  </div>
                  <span style={{ width: 22, fontFamily: dispFont, fontSize: 12, color: counts[n] ? C.parch : "rgba(239,230,210,.3)" }}>
                    {counts[n] || "—"}</span>
                </div>
              ))}
            </div>
            <div title="gained-table" style={{ marginTop: 12, borderTop: `1px solid ${C.line}`, paddingTop: 8 }}>
              <Eyebrow>Resources gained this game</Eyebrow>
              <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                {g.players.map((p, i) => (
                  <div key={i} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span style={{ width: 9, height: 9, borderRadius: 2, background: swatchBg(p.color) }} />
                    <span style={{ flex: 1, fontSize: 13, color: C.parch }}>{p.name}</span>
                    <span style={{ fontFamily: dispFont, fontSize: 14, color: C.gold }}>{g.stats?.[i]?.[0] || 0}</span>
                  </div>
                ))}
              </div>
              <div style={{ marginTop: 4, color: C.parchDim, fontSize: 12, lineHeight: 1.5 }}>
                Cards the dice paid out (gold included). Steals, trades and bank deals don't count — that's what the Harvest Cup measures.
              </div>
            </div>
            <div style={{ marginTop: 12, borderTop: `1px solid ${C.line}`, paddingTop: 8 }}>
              <Eyebrow>Sevens rolled this game</Eyebrow>
              <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                {g.players.map((p, i) => (
                  <div key={i} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span style={{ width: 9, height: 9, borderRadius: 2, background: swatchBg(p.color) }} />
                    <span style={{ flex: 1, fontSize: 13, color: C.parch }}>{p.name}</span>
                    <span style={{ fontFamily: dispFont, fontSize: 14, color: (g.stats?.[i]?.[2] || 0) > 0 ? C.rust : C.parchDim }}>
                      {g.stats?.[i]?.[2] || 0}
                    </span>
                  </div>
                ))}
              </div>
            </div>
            <div style={{ marginTop: 12, color: C.parchDim, fontSize: 12, lineHeight: 1.5 }}>
              {hot != null && counts[hot] > 0 ? `${hot} is running hot. ` : ""}The dice owe nobody anything.
            </div>
          </>
        )}
      </Sheet>
    );
  }

  if (modal.k === "peek") {
    const who = modal.who;
    const p = g.players[who];
    const rowLine = (label, value) => (
      <div style={{ display: "flex", justifyContent: "space-between", padding: "6px 0", borderBottom: `1px solid ${C.line}` }}>
        <span style={{ color: C.parchDim, fontSize: 13 }}>{label}</span>
        <span style={{ fontSize: 14, textAlign: "right" }}>{value}</span>
      </div>
    );
    const mine = who === actor;
    return (
      <Sheet title={mine ? `${p.name} — you` : p.name} onClose={close}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
          <span style={{ width: 12, height: 12, borderRadius: 3, background: swatchBg(p.color) }} />
          <span style={{ fontFamily: dispFont, fontSize: 16, letterSpacing: ".08em" }}>
            {(() => {
              const pub = scoreFor(g, who, false);
              const full = scoreFor(g, who, true);
              const pts = (n) => `${n} point${n === 1 ? "" : "s"}`;
              return mine ? `${pts(full)} (${pub} showing)` : `${pts(pub)} showing`;
            })()}
          </span>
        </div>
        {rowLine("Dev cards played", playedSummary(g, who) || "none yet")}
        {rowLine("Knights on the table", g.knights[who])}
        {(g.rules?.masters || pointsBought(g, who) > 0) && rowLine("Sacrifices to the Catan Lords", `${pointsBought(g, who)} · +${pointsBought(g, who)} point${pointsBought(g, who) === 1 ? "" : "s"}`)}
        {g.rules?.masters && rowLine("Harbormaster", `${harboursHeld(g, who)} of 2 harbours${harbormaster(g, who) ? " · +2 points" : ""}`)}
        {g.rules?.masters && rowLine("Desert Master", `${desertTowns(g, who)} of 2 desert towns${desertMaster(g, who) ? " · +2 points" : ""}`)}
        {mapOf(g).ships && rowLine("Ships at sea", `${countOwned(g, who, "ship")} of ${LIMIT.ship}`)}
        {mapOf(g).ships && rowLine("Islands settled", `${islandsSettled(g, who)} · +${2 * islandsSettled(g, who)} points`)}
        {rowLine(mapOf(g).ships ? "Longest trade route" : "Longest road", `${g.roadLen[who]} segment${g.roadLen[who] === 1 ? "" : "s"}${g.longestRoad === who ? " · holds Longest Road" : ""}`)}
        {rowLine("Gained from the dice", `${g.stats?.[who]?.[0] || 0} cards · stolen ${g.stats?.[who]?.[1] || 0}`)}
        {rowLine("Cards in hand", `${handTotal(g.hands[who])} resource · ${g.devHands[who].filter((c) => !c.used).length} dev`)}
        {(g.wins?.[who] || 0) > 0 && rowLine("Series wins", g.wins[who])}
        {mine && g.devHands[who].filter((c) => !c.used).length > 0 &&
          rowLine("Still in your hand", g.devHands[who].filter((c) => !c.used).map((c) => DEV_LABEL[c.type]).join(", "))}
        {(() => {
          const row = trophiesNow(g)[who];
          const total = row.reduce((a, b) => a + b, 0);
          return (
            <div title="trophy-cabinet-full" style={{ marginTop: 14 }}>
              <Eyebrow>{mine ? "Your" : `${p.name}'s`} trophy cabinet — {total} 🏆</Eyebrow>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 }}>
                {CUPS.map((c, k) => (
                  <button key={k} title={`cup-tile-${k}`} onClick={() => setModal({ k: "cups", cup: k, back: modal })}
                    style={{ border: `1px solid ${row[k] ? C.gold : C.line}`, borderRadius: 5, padding: "6px 4px", cursor: "pointer",
                    textAlign: "center", background: row[k] ? "rgba(224,164,55,.1)" : "transparent", opacity: row[k] ? 1 : 0.55 }}>
                    <div style={{ fontSize: 20, filter: row[k] ? "none" : "grayscale(1)" }}>{c.icon}</div>
                    <div style={{ fontSize: 11, color: row[k] ? C.gold : C.parchDim }}>{c.name}</div>
                    <div style={{ fontFamily: dispFont, fontSize: 14, color: row[k] ? C.gold : C.parchDim }}>×{row[k]}</div>
                  </button>
                ))}
              </div>
              <div style={{ marginTop: 6, color: C.parchDim, fontSize: 12, lineHeight: 1.5 }}>
                Every {CUP_EVERY}rd game of the arena is a cup. Next: game {cupOf(g) >= 0 && g.winner == null ? g.gameNo : nextCupGame(g.gameNo || 1)}. Tap a cup to see how it's won.
              </div>
            </div>
          );
        })()}
        {mine && (
          <div style={{ marginTop: 14 }}>
            <Eyebrow>Your house colour</Eyebrow>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {[...PC.map((_, ci) => ci), MULTI].map((ci) => {
                const taken = g.players.some((q, j) => j !== who && q.color === ci);
                const cur = g.players[who].color === ci;
                return (
                  <button key={ci} title={"colour-" + ci} disabled={taken}
                    onClick={() => apply((d) => chooseColor(d, who, ci), true)}
                    style={{ width: 32, height: 32, borderRadius: 6, padding: 0,
                      background: swatchBg(ci), opacity: taken ? 0.22 : 1,
                      cursor: taken ? "default" : "pointer",
                      border: cur ? `2px solid ${C.parch}` : `1px solid ${C.line}`,
                      boxShadow: cur ? "0 0 0 2px rgba(239,230,210,.25)" : "none" }} />
                );
              })}
            </div>
            <div style={{ marginTop: 6, color: C.parchDim, fontSize: 12, lineHeight: 1.5 }}>
              The rainbow one paints every road and house a different colour. Greyed swatches are taken.
            </div>
          </div>
        )}
        {mine && (
          <Btn style={{ width: "100%", marginTop: 14 }} onClick={() => setModal({ k: "rename" })}>
            Edit your name &amp; secret word
          </Btn>
        )}
        <div style={{ marginTop: 12, color: C.parchDim, fontSize: 12, lineHeight: 1.5 }}>
          {mine
            ? "Others see all of this except your unplayed cards and hidden victory points."
            : "Everything here is table-visible information — played cards, counts, and public score. Hidden victory points stay hidden until they win with them."}
        </div>
      </Sheet>
    );
  }

  if (modal.k === "discard") {
    const total = handTotal(pick);
    return (
      <Sheet title={`Discard ${owed}`} onClose={close}
        footer={<Btn tone="warn" disabled={total !== owed} style={{ flex: 1 }}
          onClick={() => { apply((d) => doDiscard(d, actor, pick)); close(); }}>
          {total === owed ? `Discard ${owed}` : `${total} of ${owed} chosen`}</Btn>}>
        <ResStepper value={pick} max={hand} onChange={(r, v) => setPick({ ...pick, [r]: Math.min(v, hand[r]) })} />
      </Sheet>
    );
  }

  if (modal.k === "cups") {
    /* the guide to the cups; opened from a cabinet it goes back there */
    const back = () => setModal(modal.back || null);
    const tro = trophiesNow(g);
    return (
      <Sheet title="The cups" onClose={back}
        footer={modal.back ? <Btn style={{ flex: 1 }} onClick={back}>Back</Btn> : null}>
        <div title="cups-guide">
          <div style={{ fontSize: 14, lineHeight: 1.55 }}>
            Every {CUP_EVERY}rd game of an arena is a <b>cup game</b>. It plays like any other game and the winner still takes the ★.
            On top of that, a 🏆 goes to whoever leads that cup's contest when the game ends — so you can lose the game and still take the trophy.
          </div>
          <div style={{ marginTop: 6, color: C.parchDim, fontSize: 13, lineHeight: 1.5 }}>
            A tie goes to the higher final score, then to the game's winner; if it's still level, the trophy is shared.
            If nobody scores at all, nobody gets it. The six cups come round in this order, then start again.
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
            {CUPS.map((c, k) => {
              const on = modal.cup === k;
              const holders = g.players.flatMap((pl, i) => (tro[i][k] ? [pl.name + (tro[i][k] > 1 ? " ×" + tro[i][k] : "")] : []));
              const n = nextGameOfCup(g, k);
              return (
                <div key={k} title={`cup-info-${k}`} onClick={() => setModal({ ...modal, cup: k })}
                  style={{ border: `1px solid ${on ? C.gold : C.line}`, borderRadius: 6, padding: "9px 11px", cursor: "pointer",
                    background: on ? "rgba(224,164,55,.1)" : "transparent" }}>
                  <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                    <span style={{ fontSize: 20 }}>{c.icon}</span>
                    <span style={{ flex: 1, fontFamily: dispFont, fontSize: 14, letterSpacing: ".1em", textTransform: "uppercase",
                      color: on ? C.gold : C.parch }}>{c.name}</span>
                    <span style={{ fontSize: 11, color: C.parchDim }}>{n === (g.gameNo || 1) && g.winner == null ? "this game" : `game ${n}`}</span>
                  </div>
                  <div style={{ fontSize: 13, lineHeight: 1.5, marginTop: 3 }}>{c.how}</div>
                  <div style={{ fontSize: 12, color: holders.length ? C.gold : C.parchDim, marginTop: 3 }}>
                    {holders.length ? `Held by ${holders.join(", ")}` : "Nobody has won it yet"}</div>
                </div>
              );
            })}
          </div>
        </div>
      </Sheet>
    );
  }

  if (modal.k === "devcard") {
    /* one development card, explained, with its Play button when it's live */
    const t = modal.type;
    const cards = g.devHands[actor].filter((c) => !c.used && c.type === t);
    const live = cards.find((c) => devPlayableNow(g, actor, c));
    const idx = live ? g.devHands[actor].indexOf(live) : -1;
    const why = live ? "" : t === "vp" ? "" : g.turn !== actor ? "Wait for your turn."
      : g.devPlayed ? "You've already played a development card this turn."
      : cards.length && cards.every((c) => c.turn >= g.turnNo) ? "Bought this turn — playable from your next turn."
      : g.phase === "roll" ? "Roll first — only a knight can be played before the dice." : "Not right now.";
    return (
      <Sheet title={DEV_LABEL[t]} onClose={close}
        footer={t === "vp" ? null : <Btn tone="go" disabled={!live} style={{ flex: 1 }} onClick={() => {
          if (t === "plenty") return setModal({ k: "plenty", idx });
          if (t === "monopoly") return setModal({ k: "monopoly", idx });
          apply((d) => playDev(d, actor, idx, null)); close();
        }}>{live ? `Play ${DEV_LABEL[t].toLowerCase()}` : "Can't play it now"}</Btn>}>
        <div title="dev-card-sheet" style={{ display: "flex", gap: 14, alignItems: "center" }}>
          <DevIcon type={t} size={78} />
          <div>
            <div style={{ fontSize: 15, lineHeight: 1.5 }}>{DEV_TEXT[t]}</div>
            <div style={{ marginTop: 6, color: C.parchDim, fontSize: 13, lineHeight: 1.5 }}>{DEV_WHEN[t]}</div>
            <div style={{ marginTop: 6, color: C.parchDim, fontSize: 13 }}>You hold {cards.length}.</div>
          </div>
        </div>
        {live && t === "knight" && g.phase === "roll" && (
          <div style={{ marginTop: 10, color: C.gold, fontSize: 13, lineHeight: 1.5 }}>
            You haven't rolled yet. Playing it now moves the robber before the dice — handy if it's sitting on your hex.
          </div>
        )}
        {why && <div style={{ marginTop: 10, color: C.rust, fontSize: 13 }}>{why}</div>}
      </Sheet>
    );
  }

  if (modal.k === "point") {
    /* ten cards is a lot to lose to a stray thumb — this one asks first */
    const ok = canBuyPoint(g, actor);
    return (
      <Sheet title="Sacrifice to the Catan Lords" onClose={close}
        footer={<Btn tone="go" disabled={!ok} style={{ flex: 1 }}
          onClick={() => { apply((d) => buyPoint(d, actor)); close(); }}>Make the sacrifice</Btn>}>
        <div style={{ fontSize: 14, lineHeight: 1.55 }}>
          Give up <b>2 of every resource</b> and the Catan Lords grant <b>1 point</b>. As many times as you can pay for; it shows on your score straight away.
        </div>
        <div style={{ marginTop: 8, color: C.parchDim, fontSize: 13 }}>Sacrifices so far: {pointsBought(g, actor)}.</div>
      </Sheet>
    );
  }

  if (modal.k === "gold") {
    const owedGold = (g.pendingGold || {})[actor] || 0;
    const total = handTotal(pick);
    return (
      <Sheet title={`Gold — choose ${owedGold}`} onClose={close}
        footer={<Btn tone="go" disabled={total !== owedGold || !owedGold} style={{ flex: 1 }}
          onClick={() => { apply((d) => takeGold(d, actor, pick)); close(); }}>
          {total === owedGold ? `Take ${fmtHand(pick)}` : `${total} of ${owedGold} chosen`}</Btn>}>
        <div style={{ color: C.parchDim, fontSize: 13, lineHeight: 1.5, marginBottom: 10 }}>
          A gold hex pays whatever you like: one resource per town beside it, two per city.
        </div>
        {(() => {
          /* each row tops out at what the bank holds and what is still owed */
          const cap = Object.fromEntries(RES.map((r) => [r, Math.min(g.bank[r], (pick[r] || 0) + Math.max(0, owedGold - total))]));
          return <ResStepper value={pick} max={cap} onChange={(r, v) => setPick({ ...pick, [r]: Math.min(v, cap[r]) })} />;
        })()}
      </Sheet>
    );
  }

  if (modal.k === "bank") {
    const rate = bankGive ? tradeRate(g, actor, bankGive) : null;
    const row = (label, value, onSet, filter, showRate) => (
      <div style={{ marginBottom: 14 }}>
        <Eyebrow>{label}</Eyebrow>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {RES.map((r) => {
            const dis = !filter(r);
            return (
              <button key={r} disabled={dis} onClick={() => onSet(r)} title={`bank-${label === "Give" ? "give" : "want"}-${r}${value === r ? " picked" : ""}`} style={{
                background: value === r ? "rgba(224,164,55,.16)" : "rgba(255,255,255,.04)",
                border: `1px solid ${value === r ? C.gold : C.line}`, borderRadius: 5, padding: "8px 10px",
                color: dis ? "rgba(239,230,210,.25)" : C.parch, fontFamily: dispFont, fontSize: 12,
                letterSpacing: ".06em", cursor: dis ? "default" : "pointer" }}>
                <span style={{ marginRight: 5 }}>{RES_ICON[r]}</span>
                {RES_LABEL[r]}{showRate && <span style={{ color: C.parchDim }}> {tradeRate(g, actor, r)}:1</span>}
              </button>
            );
          })}
        </div>
      </div>
    );
    return (
      <Sheet title="Trade with the bank" onClose={close}
        footer={<Btn tone="go" style={{ flex: 1 }} disabled={!bankGive || !bankWant || bankGive === bankWant}
          onClick={async () => {
            // stay open so several trades can be chained without re-opening
            const ok = await apply((d) => bankTrade(d, actor, bankGive, bankWant));
            if (ok) { setBankGive(null); setBankWant(null); }
          }}>
          {bankGive && bankWant ? `Give ${rate} ${RES_LABEL[bankGive].toLowerCase()}` : "Pick both sides"}</Btn>}>
        <HandStrip hand={hand} />
        {row("Give", bankGive, setBankGive, (r) => hand[r] >= tradeRate(g, actor, r), true)}
        {row("Receive 1 of", bankWant, setBankWant, (r) => g.bank[r] > 0, false)}
        <div style={{ color: C.parchDim, fontSize: 12, lineHeight: 1.5 }}>
          The sheet stays open after a trade — chain as many as you like, then close it.
        </div>
      </Sheet>
    );
  }

  if (modal.k === "offer") {
    const ok = partner != null && handTotal(give) > 0 && handTotal(want) > 0
      && RES.every((r) => hand[r] >= give[r]);
    return (
      <Sheet title="Offer a trade" onClose={close}
        footer={<Btn tone="go" style={{ flex: 1 }} disabled={!ok}
          onClick={() => { apply((d) => offerTrade(d, actor, partner, give, want)); close(); }}>
          {ok ? `Send the offer to ${pname(g, partner)}` : "Fill in both sides"}</Btn>}>
        <HandStrip hand={hand} />
        <Eyebrow>To</Eyebrow>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 14 }}>
          {g.players.map((p, i) => i === actor ? null : (
            <button key={i} onClick={() => setPartner(i)} style={{
              background: partner === i ? "rgba(224,164,55,.16)" : "rgba(255,255,255,.04)",
              border: `1px solid ${partner === i ? C.gold : C.line}`, borderRadius: 5, padding: "8px 12px",
              color: C.parch, fontFamily: dispFont, fontSize: 13, cursor: "pointer" }}>
              <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: swatchBg(p.color), marginRight: 6 }} />
              {p.name}
            </button>
          ))}
        </div>
        <Eyebrow>You give</Eyebrow>
        <ResStepper value={give} max={hand} onChange={(r, v) => setGive({ ...give, [r]: Math.min(v, hand[r]) })} />
        <div style={{ height: 16 }} />
        <Eyebrow>You want in return</Eyebrow>
        <ResStepper value={want} max={cap(19)} onChange={(r, v) => setWant({ ...want, [r]: v })} />
        <div style={{ marginTop: 10, color: C.parchDim, fontSize: 12, lineHeight: 1.5 }}>
          Their cards stay hidden — if they can't cover it, they'll see "can't afford" on their end.
        </div>
      </Sheet>
    );
  }

  if (modal.k === "plenty") {
    const total = handTotal(plenty);
    return (
      <Sheet title="Year of plenty" onClose={close}
        footer={<Btn tone="go" style={{ flex: 1 }} disabled={total !== 2}
          onClick={() => {
            const arr = []; RES.forEach((r) => { for (let i = 0; i < plenty[r]; i++) arr.push(r); });
            apply((d) => playDev(d, actor, modal.idx, arr)); close();
          }}>{total === 2 ? "Take them" : `Choose ${2 - total} more`}</Btn>}>
        <ResStepper value={plenty} max={cap(2)} onChange={(r, v) => {
          const next = { ...plenty, [r]: v }; if (handTotal(next) <= 2) setPlenty(next);
        }} />
      </Sheet>
    );
  }

  if (modal.k === "monopoly") {
    return (
      <Sheet title="Monopoly" onClose={close}>
        <div style={{ color: C.parchDim, fontSize: 14, marginBottom: 12 }}>Name a resource. Everyone hands you all of theirs.</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {RES.map((r) => (
            <Btn key={r} onClick={() => { apply((d) => playDev(d, actor, modal.idx, r)); close(); }}>{RES_ICON[r]} {RES_LABEL[r]}</Btn>
          ))}
        </div>
      </Sheet>
    );
  }
  return null;
}
