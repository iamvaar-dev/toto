# TRAIL — the TV fitness party game

Squat, jump, dodge, jog and punch — your phone's camera tracks your body and
drives a neon runner on the TV. Hosted as **static files on GitHub Pages**,
every device does its own processing, and there is **no server of yours
anywhere at runtime**.

```
GitHub Pages (static, free, unlimited)
   ├── tv.html     the stage: lobby, game, podium — just renders
   └── phone.html  each player's own tracker: own camera, own pose model

Pairing:  TV shows a 4-letter room code + QR → phone scans it once (or types
          the code) → in. No camera on the TV, ever.
Data:     direct phone→TV WebRTC DataChannels. Same WiFi = LAN DIRECT (~2ms);
          the badge on screen tells you which path you're on.
Party:    2–8 players join the same room → one shared trail, every player
          gets their own runner, score and kcal → 90-second round → podium.
Scaling:  each phone runs MoveNet itself (~30fps each); the TV receives
          ~200 bytes × 30Hz × players. 20 players ≈ 120 KB/s. It scales.
```

## Honest web-platform constraints (so you don't chase ghosts)

- **Browsers cannot read the WiFi name (SSID).** No API exists. The real
  "same network?" signal is the WebRTC route: after connecting, the TV badge
  shows **LAN DIRECT ✓** (host↔host candidates = same subnet) or *via internet*.
- **Two browsers cannot talk without either a server or WebRTC.** WebRTC
  DataChannels *are* the LAN pipe (same tech as Google Meet). The only thing
  they need is a one-time "meet each other" handshake:
  - **Default:** the free public PeerJS broker (no account, nothing installed,
    nothing of yours running). Used for ~2 seconds at pairing; gameplay data
    never touches it.
  - **Fully offline fallback:** the QR offer/answer handshake (`?qr=1`), for
    the day the internet is down.
- **GitHub Pages can't do signaling** (static only), which is why the broker
  exists for pairing. All game data stays device-to-device.

## First-time setup (once)

1. Push the contents of `public/` to a GitHub repo → Settings → Pages →
   deploy from branch. (Or drag the folder into <https://app.netlify.com/drop>.)
2. On the TV (any browser — smart TV, TV stick, laptop, a spare phone):
   open `https://your-name.github.io/trail/tv.html` → **Install app**
   (Chrome menu, or the green pill). Now it's **TRAIL TV**, fullscreen,
   offline-capable.
3. On each player's phone: open `…/phone.html` → **Install app** →
   **TRAIL Cam**, grants camera once. Done forever.

## Daily play

1. Open **TRAIL TV** → it shows a room code + QR (needs internet ~2s for
   the handshake, then it's pure LAN).
2. Players open **TRAIL Cam** → type the code (or scan the QR once).
   The lobby lists everyone; the badge shows **LAN DIRECT ✓** when the
   phone is on the same WiFi as the TV.
3. **START** (on any phone, or Enter on the TV) → 3-2-1-GO:

| Your body | Game action |
|---|---|
| step / lean left-right | switch lanes |
| squat | duck under pink bars |
| jump (or squat fast, stand up fast) | jump orange hurdles |
| jog in place | step counter + flow |
| punch forward | smash cyan orbs |

4. 90 seconds (1 player: classic 3-hearts mode instead) → **podium**: rank,
   kcal, reps per player on the TV *and* on every phone.

| Mode | Trigger | End |
|---|---|---|
| Solo | 1 player joined | 3 hits = game over |
| Party | 2–8 players | 90s timer, hits cost points |

## Latency

Ping badge = phone↔TV one-way. Same WiFi: **1–5 ms**. `CAM fps` = pose rate
on the phone. Total motion→pixel ≈ 100–150 ms — imperceptible for
full-body motion.

## Troubleshooting

- **`Code not found`** — the TV lost its broker registration (slept tab /
  no internet). Refresh the TV page; it gets a fresh code.
- **`NO INTERNET` on the TV** — use the offline **QR HANDSHAKE MODE** button.
- **Connects but "via internet"** — different networks (e.g. phone on mobile
  data). Put both on the same WiFi. Still playable, just not LAN-fast.
- **Bridge works only via internet** — router has AP/client isolation on
  (common on guest SSIDs). Turn it off, or hotspot one device to the other.
- **Camera denied** — allow camera for the site once; remembered afterwards.

## Repo layout

```
server.js                 optional legacy relay (?relay=1) — zero deps
public/
  tv.html                 the stage: lobby + shared trail + podium
  phone.html              per-player tracker (camera + MoveNet)
  shared.js               links: PeerLink (PIN) · QRLink (offline) · WSLink · BCLink
  sw.js                   offline cache: network-first code, cache-first model
  tv-manifest.json        TRAIL TV app   ┐ install as
  phone-manifest.json     TRAIL Cam app  ┘ two different apps
  vendor/                 tf.js · pose-detection · peerjs · qrcode · jsQR
  models/movenet-lightning/  ~4.6 MB, vendored — runs on mid-range SoCs
scripts/                  relay test · fake workout · icon generator
```

## Dev & test hooks (no cameras / no WebRTC needed)

- `tv.html?loop=1&round=15` + two tabs of `phone.html?loop=1&fakepose=1`
  — full multiplayer game over BroadcastChannel with synthetic workouts
  (this is the automated end-to-end check).
- `?autolink=1` — real WebRTC with SDP over BroadcastChannel (same browser).
- `?qr=1` — offline QR handshake mode.
- `?relay=1` — legacy WebSocket relay via `node server.js`
  (`node scripts/test-relay.js` = 8 integration checks).
- `node scripts/fake-phone.js` — scripted workout over the relay.

**Verified here:** relay protocol (16 checks), solo run end-to-end
(join → calibrate → countdown → run → hearts → game over → summary),
2-player party end-to-end (lobby → shared round → per-player HUD/rank →
podium on every screen), per-player unicast HUD, bogus-PIN rejection via
the public broker, PWA caching strategy.
**Needs real devices:** physical QR scan, camera + MoveNet fps on the Poco,
and LAN-direct ICE (blocked inside this dev browser's sandbox — standard on
real Chrome/Android).
