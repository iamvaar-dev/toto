# TRAIL — the TV fitness party game

Squat, jump, dodge, jog and punch — your phone's camera tracks your body and
drives a neon runner on the TV. Hosted as **static files on GitHub Pages**,
every device does its own processing, and there is **no server of yours
anywhere at runtime**.

```
GitHub Pages (static, free, unlimited)
   ├── tv.html     the stage: lobby, game, podium — just renders
   └── phone.html  each player's own tracker: own camera, own pose model

Pairing:  TV shows a 4-letter room code + QR (phone.html#pin=CODE) → scan with
          the system camera and it opens + joins itself, or type the code.
          No camera on the TV, ever.
Data:     direct phone→TV WebRTC DataChannel (reliable, ordered JSON) + 600/800ms
          heartbeats both ways. Same WiFi = LAN DIRECT ✓ (~1–5ms); the badge
          tells you which path you're on. Drops reconnect automatically and
          re-attach the same player (score/name/colour survive).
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
- **The free PeerJS cloud broker is only a 2-second matchmaker.** Once the
  DataChannel is open, gameplay is phone↔TV only. If the broker blips, linked
  phones keep playing; the TV retries registration in the background.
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
2. Players open **TRAIL Cam** → scan the QR with the normal phone camera
   (opens the installed app straight into the room) or type the code.
   The lobby lists everyone; the badge shows **LAN DIRECT ✓** when the
   phone is on the same WiFi as the TV.
3. Each player taps **READY / START** on their phone after the 2-second
   calibration. Once everyone is ready the TV auto-starts after 3.5s —
   or tap the TV / press Enter / press START on a phone to go immediately
   → 3-2-1-GO:

| Your body | Game action |
|---|---|
| step / lean left-right | switch lanes |
| squat | duck under pink bars |
| jump (or squat fast, stand up fast) | jump orange hurdles |
| jog in place | step counter + flow |
| punch forward | smash cyan orbs |

4. 90 seconds (1 player: classic 3-hearts mode instead) → **round over /
   podium**: rank, kcal, reps per player on the TV *and* on every phone.
   After 14s (or **PLAY AGAIN** on a phone) it returns to the lobby.
   Joining mid-round is supported: a lone solo player is upgraded to party
   with a fresh round timer, and a phone that joins during "over" goes to
   the lobby.

| Mode | Trigger | End |
|---|---|---|
| Solo | 1 player joined (or `?mode=solo`) | 3 hits = game over (hearts) |
| Party | 2+ players, or `?mode=party` | 90s timer, hits cost points |

## How left / right is detected (and why it is stable)

Everything happens on the phone; the TV only receives one number `x`.

1. **Calibration** (24 samples, stand still): the phone records the shoulder
   centre `shX` and the torso length (shoulder→hip) in camera pixels.
   It also checks which way the shoulders are labelled in the frame, so the
   sign is corrected automatically if a device ever delivers a mirrored frame.
2. **Lean amount** each frame: `raw = flip × (calib.shX − shoulderCentreX) / torso`.
   Dividing by torso length makes it **distance-independent** (standing
   closer or further doesn't change the reading). Moving toward your right
   gives a positive value, toward your left a negative one.
3. **Smoothing**: an exponential moving average (`0.55 old + 0.45 new`)
   removes pose jitter without adding noticeable lag.
4. **Hysteresis** (the anti-flicker part), identical on phone and TV:
   - centre → RIGHT when `x ≥ +0.32`, centre → LEFT when `x ≤ −0.32`
   - from RIGHT: back to CENTER at `x ≤ +0.14`, straight to LEFT at `x ≤ −0.32`
   - from LEFT: back to CENTER at `x ≥ −0.14`, straight to RIGHT at `x ≥ +0.32`
   
   So you must lean/step clearly to switch lanes, and a small wobble at the
   threshold cannot flicker you back and forth. The TV runs the same rule
   (`nextLane` in `game.js`) and smoothly slides the runner across lanes.
   On the phone the **LEAN** row shows three zones — **◀ LEFT / CENTER /
   RIGHT ▶** — one lights up, plus the live number, so you can see exactly
   what the TV is being told. If the runner swaps direction relative to
   your lean, recalibrate (the calibration sample sets the sign).

## Latency

Ping badge = phone↔TV one-way. Same WiFi: **1–5 ms**. `CAM fps` = pose rate
on the phone. Total motion→pixel ≈ 100–150 ms — imperceptible for
full-body motion.

## Troubleshooting

- **`Code not found`** — the TV had no broker registration yet or its code
  changed. The phone retries for a few seconds, and the TV automatically
  re-registers (picking a fresh code if the old room id was taken). Check
  the code on screen and retry.
- **`SIGNAL LOST` on the TV** — the public broker is unreachable; the TV
  retries in the background and phones that are already linked keep playing.
- **Connects but "via internet"** — different networks (e.g. phone on mobile
  data). Put both on the same WiFi. Still playable, just not LAN-fast.
- **Bridge works only via internet** — router has AP/client isolation on
  (common on guest SSIDs). Turn it off, or hotspot one device to the other.
- **Camera denied** — allow camera for the site once; remembered afterwards.

## Repo layout

```
server.js                 tiny static server for local dev — zero deps
public/
  index.html              launcher (QR to the TV page + docs/test links)
  tv.html                 TV shell: lobby DOM, dev bar, wake lock, fullscreen
  game.js                 TrailGame: authoritative rules, scoring, link, dev tools
  render.js               TrailRenderer: neon dusk valley, runners, HUD, podium
  phone.html              per-player tracker (camera + MoveNet + calibration)
  shared.js               links: TVLink/PhoneLink (PeerJS) · Loop links (?loop=1)
                          + QR renderer, scanner, netPath probe, SW registration
  sw.js                   offline cache: network-first code, cache-first model
  tv-manifest.json        TRAIL TV app   ┐ install as
  phone-manifest.json     TRAIL Cam app  ┘ two different apps
  vendor/                 tf.js · pose-detection · peerjs · qrcode · jsQR
  models/movenet-lightning/  ~4.6 MB, vendored — runs on mid-range SoCs
scripts/                  relay test · fake workout · icon generator
```

## TV test flags (work on GitHub Pages too)

Append to `tv.html`:

| Flag | Effect |
|---|---|
| `?mode=party` | force party rules even with 1 phone (timer + score) |
| `?mode=solo` | force solo rules (hearts, no timer) |
| `?round=N` | party round length in seconds (default 90). `round=0` = **endless** party round (timer shows ∞, never ends by itself) |
| `?hearts=N` | solo hearts, 1–99 (default 3) |
| `?dev=1` | show the **DEV bar** (also on automatically with `?loop=1`) |

The DEV bar has: **START NOW** (bypasses the ready check), **SKIP COUNT**
(jump straight into the run), **END ROUND** (podium immediately), **+30s**
(extend the current round), **HEAL** (refill hearts), **INVINCIBLE** (toggle
— hits cost nothing, so a solo session can run forever), **SPAWN** (extra
obstacle row), **LOBBY** (reset to lobby). Commands work from the console too:
`game.devAction('inv')`, `game.devAction('end')`, `game.devInfo()`.

Long-session examples:

- endless party, 1 fake phone: `tv.html?loop=1&mode=party&round=0`
- endless solo, no damage: `tv.html?loop=1&mode=solo&hearts=99&dev=1`, toggle **INVINCIBLE**
- timed party with one phone: `tv.html?mode=party&round=30&dev=1`

## Dev & test hooks (no cameras / no WebRTC needed)

- `tv.html?loop=1&round=15&dev=1` + two tabs of
  `phone.html?loop=1&fakepose=1` — full multiplayer game over
  BroadcastChannel with synthetic workouts. The fake phone streams squat,
  jump, lean, step and punch signals, auto-readies after 1.5s, and each loop
  tab gets its own `cid` (sessionStorage) and name. Reloading the TV in loop
  mode makes open loop phones re-join it automatically (`tvhello`).
- `phone.html?loop=1&fakepose=1&slot=2` — second fake player in the same
  browser (use a different query string so it opens as a separate tab).
- `phone.html?loop=1&nocam=1` — setup-failure surface (camera denied path).
- `node server.js` → local static server on `:8080` (no relay needed).

**Verified in the dev browser (loop transport):** solo run end-to-end
(join → fake ready → auto-start grace → countdown → run with HUD, reps,
hearts, obstacles → game over with confetti → phone summary), 2-player
party end-to-end with a `?mode=party&round=10` round (HUD leaderboard,
timer, per-player lane, podium, phone summary), 1-phone forced party,
lobby QR + PIN render, no console errors.
**Needs real devices:** physical QR scan with the system camera, real
camera + MoveNet fps on the Poco, real PeerJS/WebRTC pairing and
LAN-direct ICE (blocked inside this dev browser's sandbox — standard on
real Chrome/Android).
