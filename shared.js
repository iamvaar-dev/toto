/* TRAIL shared layer v3 ------------------------------------------------- *
 * Two transports only:
 *   TVLink / PhoneLink  — production. PeerJS public broker is used ONCE to
 *                         exchange WebRTC offers (room = trail2-<PIN>), then
 *                         pose packets flow phone→TV over a reliable, ordered
 *                         DataChannel directly on your WiFi.
 *   LoopTV/PhoneLink    — dev/test over BroadcastChannel (?loop=1), no net.
 *
 * Reliability rules:
 *   - reliable ordered channel for everything (tiny packets, ≤8 players)
 *   - app-level heartbeat both directions; silent link → auto-reconnect
 *   - phone keeps a stable cid so a reconnect re-attaches to the same player
 *   - signalling hiccups never kill a live data channel
 * ------------------------------------------------------------------------ */
'use strict';

const ROOM_PREFIX = 'trail2-';
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ICE = { iceServers: [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  { urls: 'stun:global.stun.twilio.com:3478' },
] };

function randCode(n) {
  const a = new Uint32Array(n);
  (crypto.getRandomValues ? crypto.getRandomValues(a) : a.forEach((_, i) => { a[i] = (Math.random() * 4294967296) >>> 0; }));
  return Array.from(a, (v) => CODE_CHARS[v % CODE_CHARS.length]).join('');
}
function normPin(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4); }
function pinFromText(text) {
  const t = String(text || '').trim();
  const m = t.match(/(?:^|[#?&])pin=([A-Za-z2-9]{4})(?:$|[&#\s])/) || t.match(/^trail:([A-Za-z2-9]{4})$/i);
  if (!m) return null;
  const pin = m[1].toUpperCase();
  return /^[A-Z2-9]{4}$/.test(pin) ? pin : null;
}
function parseMsg(d) {
  if (typeof d === 'string') { try { return JSON.parse(d); } catch { return null; } }
  return (d && typeof d === 'object') ? d : null;
}

/* Real "same WiFi" probe: host↔host ICE candidates = direct LAN path.
 * (Browsers cannot read the SSID — this is the honest equivalent.) */
async function netPath(pc) {
  try {
    if (!pc) return 'unknown';
    const stats = await pc.getStats();
    let pair = null;
    stats.forEach((r) => { if (r.type === 'candidate-pair' && (r.selected || r.state === 'succeeded')) pair = r; });
    if (!pair) return 'unknown';
    const local = stats.get(pair.localCandidateId), remote = stats.get(pair.remoteCandidateId);
    if (!local || !remote) return 'unknown';
    return (local.candidateType === 'host' && remote.candidateType === 'host') ? 'lan' : 'internet';
  } catch { return 'unknown'; }
}
function netInfoText() {
  const c = navigator.connection || {};
  return c.type === 'wifi' ? 'Wi-Fi' : (c.effectiveType || '').toUpperCase() || '';
}

// ======================================================================= TV
class TVLink {
  constructor() {
    this._msg = null; this._stat = null; this._pinCb = null;
    this.pin = null; this.peer = null; this.conns = new Map();
    this.closed = false; this._retry = 0; this._retryT = null;
    this._spawn(null);
  }
  onMessage(cb) { this._msg = cb; return this; }
  onStatus(cb) { this._stat = cb; return this; }
  onPin(cb) { this._pinCb = cb; return this; }
  _emit(s, from) { this._stat && this._stat(s, from || null); }

  _spawn(keepPin) {
    if (this.closed) return;
    clearTimeout(this._retryT);
    const pin = keepPin || randCode(4);
    const id = ROOM_PREFIX + pin;
    let peer;
    try { peer = new Peer(id, { debug: 0, config: ICE }); }
    catch { this._emit('netfail'); this._retryLater(pin); return; }
    this.peer = peer; this.pin = pin;
    let opened = false;
    peer.on('open', () => {
      if (this.peer !== peer) return;
      opened = true; this._retry = 0;
      this._pinCb && this._pinCb(pin);
      this._emit('waiting');
    });
    peer.on('connection', (conn) => { if (this.peer === peer) this._accept(conn); });
    peer.on('disconnected', () => {
      if (this.peer !== peer || this.closed) return;
      // signalling socket dropped: live data channels stay up, re-register in background
      const again = () => {
        if (this.peer !== peer || this.closed) return;
        try { peer.reconnect(); } catch {}
        this._retryT = setTimeout(() => { if (this.peer === peer && peer.disconnected) again(); }, 2500);
      };
      this._retryT = setTimeout(again, 500);
    });
    peer.on('error', (err) => {
      if (this.peer !== peer) return;
      const t = err && err.type;
      if (t === 'browser-incompatible') { this._emit('netfail'); return; }
      if (!opened) {
        // unavailable-id → pick a fresh PIN; anything else → retry the same room
        this._emit(t === 'network' || t === 'server-error' ? 'netfail' : 'waiting');
        this._destroyPeer(peer);
        this._retryLater(t === 'unavailable-id' ? null : pin);
      } else if (t === 'unavailable-id') {
        // room id was taken while re-registering → start a fresh room
        this._destroyPeer(peer);
        this._retryLater(null);
      } else if (t === 'network' || t === 'server-error') {
        this._emit('netfail');   // shown as "signalling lost — phones already linked keep playing"
      }
    });
    peer.on('close', () => {
      if (this.peer !== peer || this.closed) return;
      this._destroyPeer(peer);
      this._retryLater(pin);
    });
  }
  _destroyPeer(peer) { if (this.peer === peer) this.peer = null; try { peer.destroy(); } catch {} }
  _retryLater(pin) {
    if (this.closed) return;
    clearTimeout(this._retryT);
    const delay = Math.min(4000, 400 + this._retry++ * 500);
    this._retryT = setTimeout(() => this._spawn(pin), delay);
  }

  _accept(conn) {
    const h = {
      id: conn.peer, pc: conn.peerConnection || null, conn,
      send: (o) => { try { if (conn.open) conn.send(o); } catch {} },
      _opened: false, _closed: false,
    };
    this.conns.set(h.id, h);
    const open = () => { if (!h._opened) { h._opened = true; this._emit('connected', h); } };
    conn.on('open', open);
    conn.on('data', (d) => {
      h.lastRx = performance.now();
      const m = parseMsg(d); if (!m) return;
      if (m.t === 'ping') { h.send({ t: 'pong', ts: m.ts }); return; }
      this._msg && this._msg(m, h);
    });
    const kill = () => {
      if (h._closed) return;
      h._closed = true;
      if (this.conns.get(h.id) === h) this.conns.delete(h.id);
      this._emit('disconnected', h);
    };
    conn.on('close', kill);
    conn.on('error', () => { if (!h._opened) kill(); });
    conn.on('iceStateChanged', (st) => { if (st === 'failed' || st === 'closed') kill(); });
    if (conn.open) open();
  }
  broadcast(o) { for (const h of this.conns.values()) h.send(o); }
  sendTo(h, o) { if (h) h.send(o); }
  close() {
    this.closed = true; clearTimeout(this._retryT);
    for (const h of this.conns.values()) { try { h.conn.close(); } catch {} }
    this.conns.clear();
    if (this.peer) this._destroyPeer(this.peer);
  }
}

// ==================================================================== PHONE
class PhoneLink {
  constructor() {
    this._msg = null; this._stat = null;
    this.pin = null; this.peer = null; this.conn = null;
    this.connected = false; this.rtt = null;
    this._gen = 0; this._attempt = 0; this._ever = false;
    this._timers = new Set(); this._hbT = null; this._lastRx = 0;
    this._onVis = () => { if (!document.hidden) this._lastRx = performance.now(); };
    document.addEventListener('visibilitychange', this._onVis);
  }
  onMessage(cb) { this._msg = cb; return this; }
  onStatus(cb) { this._stat = cb; return this; }
  _emit(s, x) { this._stat && this._stat(s, x); }
  send(o) { if (this.connected && this.conn && this.conn.open) { try { this.conn.send(o); } catch {} } }

  _later(fn, ms) { const t = setTimeout(() => { this._timers.delete(t); fn(); }, ms); this._timers.add(t); return t; }
  _clearTimers() { for (const t of this._timers) clearTimeout(t); this._timers.clear(); }
  _stopHB() { if (this._hbT) { clearInterval(this._hbT); this._hbT = null; } }
  _destroy() {
    this._stopHB();
    try { this.conn && this.conn.close(); } catch {}
    try { this.peer && this.peer.destroy(); } catch {}
    this.conn = null; this.peer = null;
  }

  connect(pin) {
    pin = normPin(pin);
    if (!/^[A-Z2-9]{4}$/.test(pin)) { this._emit('pairfail', 'bad-code'); return; }
    this.pin = pin; this._attempt = 0; this._ever = false;
    this._clearTimers();
    this._begin();
  }
  disconnect() {
    this._gen++; this._clearTimers(); this._destroy();
    this.connected = false; this.pin = null;
  }

  _begin() {
    this._clearTimers(); this._destroy();
    const gen = ++this._gen;
    this.connected = false;
    this._attempt++;
    this._emit(this._ever ? 'reconnecting' : this._attempt <= 2 ? 'connecting' : 'retrying');

    let peer;
    try { peer = this.peer = new Peer({ debug: 0, config: ICE }); }
    catch { this._scheduleRetry(gen); return; }
    let settled = false;
    this._later(() => {
      if (gen === this._gen && !settled) { settled = true; this._scheduleRetry(gen); }
    }, 10000);

    peer.on('open', () => {
      if (gen !== this._gen || this.peer !== peer) return;
      let conn;
      try { conn = peer.connect(ROOM_PREFIX + this.pin, { reliable: true, serialization: 'json' }); }
      catch { settled = true; this._scheduleRetry(gen); return; }
      this.conn = conn;

      conn.on('open', () => {
        if (gen !== this._gen) return;
        if (settled && this.connected) return;
        settled = true;
        this.connected = true; this._ever = true; this._attempt = 0;
        this._lastRx = performance.now();
        this._startHB(gen);
        this._emit('connected');
      });
      conn.on('data', (d) => this._onData(gen, d));

      const drop = () => {
        if (gen !== this._gen) return;
        if (!settled) { settled = true; this._scheduleRetry(gen); return; }
        if (this.connected) { this.connected = false; this._stopHB(); this._scheduleRetry(gen); }
      };
      conn.on('close', drop);
      conn.on('error', drop);
      conn.on('iceStateChanged', (st) => { if (st === 'failed' || st === 'closed') drop(); });
      const pc = conn.peerConnection;
      if (pc) pc.addEventListener('connectionstatechange', () => {
        if (['failed', 'closed'].includes(pc.connectionState)) drop();
      });
    });

    peer.on('error', (err) => {
      if (gen !== this._gen || this.peer !== peer) return;
      const t = err && err.type;
      if (t === 'peer-unavailable') {
        if (!settled) settled = true;
        // give the TV a few seconds to (re)register before declaring the code dead
        if (!this._ever && this._attempt >= 3) { this._giveUp('pairfail', 'not-found'); return; }
        this._scheduleRetry(gen);
      } else if (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed' || t === 'timeout' || t === 'webrtc') {
        if (!settled) { settled = true; this._scheduleRetry(gen); }
      } else if (t === 'browser-incompatible') {
        this._giveUp('netfail', 'unsupported');
      }
    });

    peer.on('disconnected', () => {
      if (gen !== this._gen || this.peer !== peer) return;
      if (settled && this.connected) {                    // data channel healthy → re-register quietly
        const again = () => {
          if (gen !== this._gen || this.peer !== peer) return;
          if (!peer.disconnected) return;
          try { peer.reconnect(); } catch {}
          this._later(() => { if (peer.disconnected) again(); }, 2500);
        };
        this._later(again, 500);
      }
    });
  }

  _onData(gen, d) {
    if (gen !== this._gen) return;
    this._lastRx = performance.now();
    const m = parseMsg(d); if (!m) return;
    if (m.t === 'ping') { this.send({ t: 'pong', ts: m.ts }); return; }
    if (m.t === 'pong') { this.rtt = Math.round(Math.max(0, performance.now() - m.ts)); return; }
    if (m.t === 'hb') { this.send({ t: 'hb2', ts: m.ts }); return; }
    this._msg && this._msg(m);
  }

  _startHB(gen) {
    this._stopHB();
    this._hbT = setInterval(() => {
      if (gen !== this._gen || !this.connected) return;
      if (!document.hidden && performance.now() - this._lastRx > 5000) {
        // silent link — force an auto-reconnect (same cid → TV re-attaches us)
        this.connected = false; this._stopHB(); this._scheduleRetry(gen);
        return;
      }
      this.send({ t: 'ping', ts: performance.now() });
    }, 600);
  }

  _scheduleRetry(gen) {
    if (gen !== this._gen) return;
    this._stopHB();
    this.connected = false;
    this._destroy();
    this._attempt++;
    if (this._attempt > (this._ever ? 12 : 10)) { this._giveUp(this._ever ? 'disconnected' : 'timeout'); return; }
    this._emit(this._ever ? 'reconnecting' : 'retrying');
    const delay = Math.min(2500, 400 + this._attempt * 280);
    this._later(() => { if (gen === this._gen) this._begin(); }, delay);
  }

  _giveUp(status, why) {
    this._gen++;
    this._clearTimers(); this._destroy();
    this.connected = false;
    this._emit(status, why);
  }
  close() {
    document.removeEventListener('visibilitychange', this._onVis);
    this.disconnect();
  }
}

// ===================================================================== LOOP
class LoopBus {
  constructor() {
    this.myId = 'L' + Math.random().toString(36).slice(2, 8);
    this.bc = new BroadcastChannel('trail2-loop');
    this._handlers = [];
    this.bc.onmessage = (e) => {
      const env = e.data;
      if (!env || typeof env !== 'object' || env.from === this.myId) return;
      if (env.to && env.to !== this.myId && env.to !== '*') return;
      this._handlers.forEach((fn) => fn(env));
    };
  }
  post(o, to) { this.bc.postMessage({ from: this.myId, to: to || '*', data: o }); }
  on(fn) { this._handlers.push(fn); }
  close() { try { this.bc.close(); } catch {} }
}

class LoopTVLink {
  constructor() {
    this.bus = new LoopBus(); this.conns = new Map();
    this._msg = null; this._stat = null; this._pinCb = null;
    this.pin = 'LOOP';
    this.bus.on((env) => {
      const m = parseMsg(env.data); if (!m) return;
      let h = this.conns.get(env.from);
      let fresh = false;
      if (!h) {
        fresh = true;
        h = { id: env.from, pc: null, _opened: true, lastRx: 0, send: (o) => this.bus.post(o, env.from), conn: { open: true, close() {}, send: (o) => this.bus.post(o, env.from) } };
        this.conns.set(env.from, h);
      }
      h.lastRx = performance.now();
      if (m.t === 'ping') { h.send({ t: 'pong', ts: m.ts }); return; }
      if (fresh) this._stat && this._stat('connected', h);
      this._msg && this._msg(m, h);
    });
    setTimeout(() => {
      this._pinCb && this._pinCb('LOOP'); this._stat && this._stat('waiting', null);
      // tell already-open loop phones that a (new) TV exists so they re-join
      this.bus.post({ t: 'tvhello' });
    }, 150);
  }
  onPin(cb) { this._pinCb = cb; return this; }
  onMessage(cb) { this._msg = cb; return this; }
  onStatus(cb) { this._stat = cb; return this; }
  broadcast(o) { for (const h of this.conns.values()) h.send(o); }
  sendTo(h, o) { if (h) h.send(o); }
  close() { this.conns.clear(); this.bus.close(); }
}

class LoopPhoneLink {
  constructor() {
    this.bus = new LoopBus();
    this.connected = false; this.pin = null; this.rtt = null;
    this._msg = null; this._stat = null;
    this.bus.on((env) => {
      const m = parseMsg(env.data); if (!m) return;
      if (m.t === 'pong' || m.t === 'hb2') return;
      if (m.t === 'hb') { this.send({ t: 'hb2', ts: m.ts }); return; }
      if (m.t === 'tvhello') { this._stat && this._stat('connected'); return; }
      this._msg && this._msg(m, null);
    });
  }
  onMessage(cb) { this._msg = cb; return this; }
  onStatus(cb) { this._stat = cb; return this; }
  connect(pin) { this.pin = pin; setTimeout(() => { this.connected = true; this._stat && this._stat('connected'); }, 150); }
  disconnect() { this.connected = false; }
  send(o) { this.bus.post(o, '*'); }
  close() { this.bus.close(); }
}

function trailIsLoop() { return new URLSearchParams(location.search).has('loop'); }
function createTVLink() { return trailIsLoop() ? new LoopTVLink() : new TVLink(); }
function createPhoneLink() { return trailIsLoop() ? new LoopPhoneLink() : new PhoneLink(); }

// ================================================================ QR render
function renderQR(canvas, text, px) {
  const qr = qrcode(0, 'L');
  qr.addData(text); qr.make();
  const n = qr.getModuleCount(), quiet = 4, cell = Math.max(1, Math.floor(px / (n + quiet * 2)));
  const size = cell * (n + quiet * 2);
  canvas.width = canvas.height = size;
  canvas.style.width = canvas.style.height = 'min(' + px + 'px, 80vw)';
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * cell, (r + quiet) * cell, cell, cell);
  return size;
}

// ================================================================== QR scan
class Scanner {
  constructor(video) { this.v = video; this.run = false; this.c = document.createElement('canvas'); }
  start(cb) {
    this.run = true;
    const loop = () => {
      if (!this.run) return;
      const v = this.v;
      if (v.readyState >= 2 && v.videoWidth) {
        const W = 420, H = Math.round(v.videoHeight * W / v.videoWidth);
        this.c.width = W; this.c.height = H;
        const ctx = this.c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(v, 0, 0, W, H);
        const d = ctx.getImageData(0, 0, W, H);
        const code = jsQR(d.data, W, H, { inversionAttempts: 'dontInvert' });
        if (code && code.data) cb(code.data);
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
  stop() { this.run = false; }
}

// ===================================================================== PWA
function registerSW() {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    const b = document.createElement('button');
    b.textContent = '⤓ INSTALL APP';
    b.style.cssText = 'position:fixed;top:10px;left:12px;z-index:99;padding:9px 14px;'
      + 'background:#111a22;border:1px solid #37f0a2;border-radius:999px;color:#37f0a2;'
      + 'font:700 12px ui-monospace,monospace;letter-spacing:1px;cursor:pointer;';
    b.onclick = async () => { e.prompt(); b.remove(); };
    document.body.appendChild(b);
    setTimeout(() => b.remove(), 30000);
  });
}
