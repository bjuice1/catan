# Harbor

A settlers-of-catan-style board game for 4 friends, each on their own phone.
One invite link (`#g=CODE`) goes into the group chat once; everyone taps it,
claims a seat with their own name, and plays. The Node server is a **dumb
versioned store**: it holds the latest client-encoded state blob per game code
and enforces "strictly newer version wins" — it never reads game state. Clients
poll every 3 seconds and push moves; on a version conflict they rebase (adopt
the server state, re-apply the move) and retry.

The state blob is the same gzipped/base64url `pack()` payload the old
pass-the-phone version put in the URL hash — typically 350–750 characters.

## History

v1 used Claude artifacts' `window.storage` (needed accounts — rejected). v2
put the whole game in the URL hash and passed links every turn — worked, but
the send-the-link-every-turn flow was miserable in practice. v3 (current)
keeps the same codec but syncs through our own server; old v2 blob links
still decode and get imported into the server on open.

## Layout

```
src/harbor.jsx    Everything: geometry, rules, codec, sync, UI. ~4400 lines.
src/main.jsx      Mounts App into #root.
build.mjs         esbuild → inlines React + app into a single index.html.
index.html        Build output. COMMITTED — Railway serves it directly.
server.js         Versioned game store + web push + static PWA files.
manifest.webmanifest, sw.js, icons/   The PWA shell (icons are generated
                  by scripts/make-icons.mjs and committed).
test/smoke.mjs    Real server + four jsdom phones. See below.
```

`src/harbor.jsx` is organised in four bands, in order:

1. **Geometry** — `buildGeometry()` builds each map in `MAPS` once at module
   load, from fixed math: classic is 19 hexes, 54 vertices, 72 edges; New
   Shores is 37 / 96 / 132. Geometry is never serialised; a game names its
   map (`g.map`) and every lookup goes through `geoOf(g)`.
2. **Rules** — placement legality, production, robber, dev cards, longest road,
   scoring. All pure functions taking `(g, ...)` and mutating a draft.
3. **Codec** — `pack`/`unpack` and `encodeGame`/`decodeGame`.
4. **UI** — `Board` (SVG), `App`, `Modals`.

## Things that will bite you

- **Roads are keyed by owner index, and player 0 is falsy.** `if (g.roads[e])`
  is a bug — player 0's roads read as empty and get overwritten. Use
  `g.roads[e] !== undefined`. This shipped broken once.
- **Vertex ids are rounded coordinate strings.** `snap()` normalises `-0` to
  `0`; without it you get 56 vertices instead of 54 and the board silently
  develops duplicate corners. Don't touch it without re-checking those counts.
- **`pack` and `unpack` must stay in lockstep.** Anything you add to game state
  must be added to both or it vanishes on the next hand-off — and it will look
  like a gameplay bug, not a serialisation one. Round-trip test before shipping.
- **Only derivable-free data goes in the link.** Hex positions, port positions,
  and vertex ids are all rebuilt from `GEO` on unpack. Only terrain, numbers,
  port types and indices travel.
- **The log is truncated to 5 entries** in the link. The group chat is the real
  history.
- **`history.replaceState` throws on `file://`** and in sandboxed frames, so
  `setHashCode()` falls back to setting `location.hash`. Keep both paths.
- **The blob carries a build stamp (`av`).** build.mjs injects `__APP_V__`;
  a client that reads state stamped newer than itself goes read-only with a
  refresh banner instead of writing (an old client writing would silently
  strip every field it doesn't know about). Never remove this guard, and
  remember that any new pack field only reaches safety once every phone has
  refreshed past the build that added it.
- **Board taps only aim.** Placement commits on the "... here" confirm button
  — the smoke test's `place()` helper does tap-then-confirm. Don't make any
  board tap apply immediately again; misclicked placements are permanent and
  synced.
- **GET /api/g/:code?since=N long-polls** (~20s hold, flushed on PUT). The
  client poll loop and the lobby/serverGet paths are different code — the
  loop uses `since`, everything else gets an immediate response.

- **An arena is the rematch chain, not a server object.** `g.arena` (id +
  name), `wins`, `history` and `rules` are copied forward by `makeRematch`;
  nothing else ties the games together. Pre-arena blobs have no `ar` and get
  an id at their next rematch or rename — never backfill or rewrite them.
- **A newcomer joins an arena at a rematch, in a seat added at the END.**
  Stars, trophies, series stats and history are all keyed by seat number,
  so `makeRematch(prev, code, map, extra)` appends one open seat (max 4) and
  leaves the game in the lobby until they claim it from the invite link;
  they start from zero. Never insert or remove a seat in front of one with
  games on the record: `veteranSeat` blocks kicking or removing those in the
  lobby. History entries from before they joined don't list their seat
  (`draftPos` is -1, drawn as "–").

- **House rules change mid-game through `setRules`**, which refuses a win
  target someone already shows on the board (public score only — checking
  hidden point cards would leak them). It runs as a social action so a rules
  change can never itself end a game. History entries record the target and
  road-splitting flag in force when the game ended; entries without them are
  first-to-10.

- **The map is a property of the game, not of the app.** `g.map` (`mp`,
  omitted for classic so classic blobs are unchanged) picks an entry in
  `MAPS`; there is no global `GEO` any more, and pieces are packed as indices
  into *that map's* `VIDX`/`EIDX`. `MAP_LIST`, `T_LIST` and `PH_LIST` are
  append-only. The rematch card picks the next island; a different island
  resets the win target to the map's own (New Shores: 14).
- **New Shores (`shores`) rules that differ from classic:** sea hexes
  produce nothing; ships (`g.ships`, `sh`) are a second edge table — an edge
  holds a road or a ship, a road needs land beside it and a ship needs water,
  and the two only join through your own town (also true for the longest
  route). Setup towns go on the main island only. A gold hex pays a resource
  of the owner's choice through a blocking `gold` phase (`pendingGold`, `pg`)
  that mirrors the discard phase, stand-in draw included. Each small island
  you have a town on is +2 (`islandsSettled`, read off the board). The robber
  goes on any land hex, never sea. No pirate, and ships cannot be moved once
  launched — both left out on purpose. The layout is our own, in the spirit
  of "Heading for New Shores", not the printed map.

- **The "masters" house rule (`rules.masters`, a 4th `ru` slot that is only
  written when on)** adds two standing 2-point bonuses that everyone can
  hold at once: Harbormaster (towns on two different harbours) and Desert
  Master (two towns around the desert). Both are read off the board in
  `scoreFor`, so nothing extra travels. `setRules` refuses to switch it on
  mid-game when the bonus would put someone at the target. The same rule
  unlocks "sacrificing to the Catan Lords": `buyPoint` trades 2 of every
  resource for a point, as often as the player can pay on their turn
  (`vpBought`/`vb`). Sacrificed points keep counting if the rule is later
  switched off. The win target is any whole number from 8 to 21, set with
  one stepper (`WinStepper`) on the create screen and in Change rules.

- **The development deck never runs dry.** When the last card is bought,
  `buyDev` deals a whole new 25-card deck. Nothing is reshuffled: played and
  held cards stay where they are, so a long game can see more than 5 point
  cards and more than 14 knights.

- **A phone's seat follows its token, not the rematch button.** `makeRematch`
  copies every seat's `tok` forward, and `seatByTok` looks through every
  `harbor-tok-*` this phone holds, so a rematch reached by push, home list
  or pasted link still lands seated. Only carrying the seat in `joinRematch`
  shipped broken: everyone who didn't tap the button got "pick your seat".
  `harbor-sawend-<arenaId>` records the last ending a phone has seen, which
  drives the "Game N is over" card in the next game.

- **Every 3rd game of an arena is a cup game** (`cupFor(gameNo)`, a pure
  function — nothing about the schedule travels). It plays normally and the
  winner still gets the ★; a 🏆 also goes to whoever leads the cup's stat at
  the end (Harvest, Road, Knight, Pirate, Skyline, then the Crown, which
  scores across all five; then they rotate). Every cup stat is public.
  `trophies` (`tp`, omitted until someone has one) is folded at
  `makeRematch` like `wins`, spliced wherever `wins` is, and cup games add
  `:k:cw` to their history entry. Appending to `CUPS` is safe; reordering it
  rewrites every arena's trophy shelf.

- **The messenger (duck/drone/goat/gull/heli) is a per-phone pick, not game
  state** — `harbor-mascot` / `harbor-mascot-word` in localStorage. What
  travels in the blob is only what was last *sent* (`duckKind`/`duckWord`,
  `dk`/`dw`), so every island shows the sender's creature. Same for the
  extended-view toggle (`harbor-view`): purely local.
- **The photo messenger (`photo` / "mugshot") is a picture, not an emoji.**
  It is shrunk to a 160px square on the phone and kept in localStorage
  (`harbor-mascot-photo`); the first send in a game uploads it through the
  chat-photo endpoint and caches the id per code, and only that id travels
  in the blob (`dph`). Albums burn with the game, so the next game simply
  re-uploads. `dp` is already the dev-card-played flag — don't reuse it.

- **A side rail beside the board was tried and thrown out (2026-12-22).**
  A vertical strip of build/dev buttons next to the board, for one-handed
  play, shipped for an hour: the crew disliked that it made the board
  smaller and that it popped open after a roll, and it was reverted the
  same day (commits 42ce794 and 3d5db29 hold the code). Don't shrink or
  resize the board for controls. Open ideas from the crew instead: a
  "dumbed down" view toggle like extended view, and dropping the stats line
  from the player tiles to save height.

- **The turn screen is trimmed for height, not width (2026-12-22).** Player
  tiles are two lines (name + score, then `7c · 0d · +9` and badges; the
  `gained-line` is just the `+N`). On your own turn the dice bar has no
  instruction text, and one thin line under the dice holds the four
  earlier rolls (`last-rolls`) with the latest log line beside them
  (`log-strip`, one line, ellipsis) — the crew wanted to see the last move
  without a row of its own. The aim is no vertical scrolling on a phone; the board keeps its
  full width.

- **Second places are recorded per finished game, not tallied.** `histEntry`
  writes `r`: the seats with the best final score among the non-winners
  (hidden point cards counted, ties shared). It packs as an 8th `hi` field,
  with the cup and map slots before it written empty when unused; entries
  without `r` (every game before 2026-12-23) are written exactly as before
  and simply count no second place — never backfill them. `secondsOf` reads
  the count off the history; `standings` breaks win ties by it.

- **Dev cards have their own faces (`DevIcon`) and one rule for "playable
  now" (`devPlayableNow`).** The hand's `dev-row` lights a card the way the
  port row lights a port. A lit symbol plays its card in one tap
  (`playDevType`) — the user asked for no confirm here; year of plenty and
  monopoly open their pickers instead. A symbol that can't be played opens
  the explaining `devcard` sheet in extended view, or the Cards tab
  otherwise. `knight-first` beside Roll plays the knight the same way,
  before the dice. The cup guide (`k: "cups"`)
  reads each cup's `how` text from `CUPS`.
- **"Gained" is dice production only** (`stats[i][0]`, gold included).
  Steals are `stats[i][1]` and never count toward it, so the Harvest Cup
  can't be won by robbing. Every tile, the Rolls sheet and each record show
  it, since it's public.

- **An outdated phone can't take a seat, and that looked like "the seat
  buttons don't work".** A Home Screen app is resumed from memory for days,
  so after a deploy it is older than any game a refreshed phone creates, and
  every write is refused. The refresh bar (`OutdatedBar`) is on the seat
  picker, lobby and board, and the app reloads itself (see Deploying). Every
  server call also goes through `fetchT`, which times out — a request that
  never settled used to hold `apply`'s one-at-a-time lock forever.

## Rules coverage

Full ruleset: snake-draft setup, production with the official bank-shortage
rule, robber and discards on 7, roads/towns/cities with piece limits, all 25
dev cards, 3:1 and 2:1 ports, bank trades, longest road (with opponent
settlements breaking paths), largest army, win at 10.

**Player trading is deliberately not an offer/accept flow.** That would need two
extra link hand-offs per trade. Instead you haggle in the group chat and record
the agreed trade, which validates both hands before executing.

## Testing

```bash
npm install
npm run build      # must run before npm test
npm test
```

`test/smoke.mjs` boots the real `server.js`, then drives four jsdom "phones"
through the real bundle: create a game, claim all seats over the one invite
link, full 8-step snake-draft setup, then ~35 turns with sevens, discards and
robber moves — each acted from the owning phone, synced only through the
server (poll interval shortened via `window.HARBOR_POLL_MS`).

It asserts the snake draft order, that no phone is ever asked to send a link,
that the stored blob stays small, that seats survive reopening the invite
link, and that the board stays coherent everywhere. Add a check here for any
bug you fix.

## Deploying

Railway, connected to this repo, auto-deploys on push. `npm start` runs
`server.js`. `npm run build` runs automatically on deploy, so `src/` is the
source of truth — but `index.html` is committed too, so a broken build step
never takes the site down.

Live at: catan-production-f877.up.railway.app

Phones update themselves: the page is served `no-cache` with an ETag, and
on open and on every return to the foreground the app asks `/api/build` for
the server's build stamp and reloads once if it is behind (`refreshIfStale`).
Phones still running a build from before 2026-12-01 don't have that code and
need one manual refresh (Home Screen app: swipe it away and reopen).

## Known open items

- ~~**Zoom on real hardware is unverified.**~~ Confirmed fixed by an iPhone
  screenshot (2026-08-23): board fits at `52vh` with the whole UI on one
  screen. The screenshot instead exposed the status-bar overlap in standalone
  mode, fixed with safe-area insets.
- ~~**No notifications.**~~ Web push ships: the server pings the next player
  on turn changes, seven-discards, trade offers, rematches and new chat
  messages (driven by client-sent `meta`, so the server stays blob-blind;
  deduped per turn number / chat count; pings are titled with the arena name
  when there is one). On iPhone this only works after Add to Home Screen +
  tapping 🔔. VAPID keys are pinned on Railway as `VAPID_PUBLIC`/
  `VAPID_PRIVATE` (2026-10-09) — never unset them, or every subscription
  silently re-keys. Under test, `HARBOR_PUSH_LOG` makes the server append
  every ping it would send to a file (real pushes are https-only).
- **Hidden information isn't actually hidden.** Anyone who decodes the link can
  read every hand. Unavoidable in this design; the UI just doesn't show it.
  This is stated plainly on the home screen.
- ~~**Opening an old link forks the game.**~~ Gone by design: the server is
  authoritative and rejects any push whose `seq` isn't strictly newer, so a
  stale link just loads and then syncs forward on the next poll.
- ~~**Games live in server memory only.**~~ Games, push subscriptions and
  VAPID keys write through to `$HARBOR_DATA/harbor.json`; a Railway volume is
  mounted at `/data` (attached 2026-10-09, `catan-volume-QNXe`), so the file
  survives redeploys. Every phone also keeps a local backup per game and
  silently re-seeds a server that comes up empty. Full backup: pull
  `/data/harbor.json` off the container with `railway ssh` (pipe through
  `base64`, feed stdin from `/dev/null` or the session hangs); by-code
  backup/restore is `npm run backup`.
- **Player trading is still record-only.** The offer/accept flow the original
  design couldn't afford (two extra link hand-offs) is now cheap with server
  sync + push. Best next feature.
