/* TRAIL shared link layer ---------------------------------------------- *
 * Link API v2 (multiplayer):
 *   link.onMessage((m, from) => …)   from = sender handle {id, send(o), pc}
 *   link.onStatus((st, from) => …)   connected | disconnected | waiting |
 *                                    pairfail | netfail
 *   link.broadcast(o)   TV → all phones       link.sendTo(from, o) → one phone
 *
 * Transports:
 *   PeerLink (default) — room PIN via the free PeerJS broker; then direct
 *                        unordered DataChannels (LAN when same network).
 *   QRLink (?qr=1)     — fully-offerine QR offer/answer handshake (no net).
 *   WSLink  (?relay=1) — optional Node relay (server.js), single player.
 *   BCLink  (?loop=1)  — dev: BroadcastChannel with virtual identities.
 * ---------------------------------------------------------------------- */
'use strict';

const PC_CONFIG = { iceServers: [] };                  // QR mode: LAN-only
const DC_OPTS = { ordered: false, maxRetransmits: 0 }; // UDP semantics

// ---------------------------------------------------------------- base
class BaseLink {
  constructor() { this._onMsg = null; this._onStat = null; this.open = false; this.conns = new Map(); }
  onMessage(cb) { this._onMsg = cb; }
  onStatus(cb) { this._onStat = cb; }
  status(s, from) {
    if (s === 'connected') this.open = true;
    if (s === 'disconnected' && this.conns.size === 0) this.open = false;
    this._onStat && this._onStat(s, from || null);
  }
  receive(raw, from) {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'ping') { const back = { t: 'pong', ts: m.ts }; from ? from.send(back) : this.send(back); return; }
    this._onMsg && this._onMsg(m, from || null);
  }
  broadcast(o) { this.send(o); }
  sendTo(from, o) { from ? from.send(o) : this.send(o); }
}

/* LAN-path probe: host↔host candidates = same-LAN direct. Real "same wifi"
 * signal — browsers cannot read the SSID itself. */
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

// ---------------------------------------------------------------- QR / P2P
class QRLink extends BaseLink {
  constructor() {
    super();
    this.pc = null; this.dc = null; this.role = null; this.bc = null; this.lastOfferCode = null;
  }
  _newPC() {
    const pc = new RTCPeerConnection(PC_CONFIG);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') this.status('disconnected', null);
    };
    return pc;
  }
  _attachDC(dc) {
    this.dc = dc;
    dc.onopen = () => this.status('connected', null);
    dc.onclose = () => this.status('disconnected', null);
    dc.onmessage = (e) => this.receive(e.data, null);
  }
  _iceComplete(pc) {
    return new Promise((res) => {
      if (pc.iceGatheringState === 'complete') return res();
      const done = () => { clearTimeout(to); res(); };
      const to = setTimeout(done, 1200);
      pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') done(); });
    });
  }
  async makeOffer() {
    this.role = 'tv';
    this.pc = this._newPC();
    this._attachDC(this.pc.createDataChannel('trail', DC_OPTS));
    await this.pc.setLocalDescription(await this.pc.createOffer());
    await this._iceComplete(this.pc);
    return encodeCode({ k: 'offer', sdp: this.pc.localDescription.sdp });
  }
  async answerOffer(codeText) {
    this.role = 'phone';
    const { sdp } = await decodeCode(codeText);
    this.pc = this._newPC();
    this.pc.ondatachannel = (e) => this._attachDC(e.channel);
    await this.pc.setRemoteDescription({ type: 'offer', sdp });
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    await this._iceComplete(this.pc);
    return encodeCode({ k: 'answer', sdp: this.pc.localDescription.sdp });
  }
  async acceptAnswer(codeText) {
    const { k, sdp } = await decodeCode(codeText);
    if (k !== 'answer') throw new Error('expected answer');
    await this.pc.setRemoteDescription({ type: 'answer', sdp });
  }
  send(o) { if (this.dc && this.dc.readyState === 'open') { try { this.dc.send(JSON.stringify(o)); } catch {} } }
  close() { try { this.dc && this.dc.close(); } catch {} try { this.pc && this.pc.close(); } catch {} this.status('disconnected', null); }
  autolink() {
    if (!this.bc) this.bc = new BroadcastChannel('trail-link');
    this.bc.onmessage = async (e) => {
      try {
        const m = e.data;
        if (this.role === 'tv') {
          if (m.k === 'looking' && this.lastOfferCode) this.bc.postMessage({ k: 'offer', code: this.lastOfferCode });
          if (m.k === 'answer') await this.acceptAnswer(m.code);
        } else if (this.role === 'phone') {
          if (m.k === 'offer' && !this.pc) {
            const code = await this.answerOffer(m.code);
            this.bc.postMessage({ k: 'answer', code });
          }
        }
      } catch (err) { console.warn('autolink', err); }
    };
    if (this.role === 'phone') this.bc.postMessage({ k: 'looking' });
  }
  offerPosted(code) { this.lastOfferCode = code; if (this.bc) this.bc.postMessage({ k: 'offer', code }); }
}

// ---------------------------------------------------------------- peer PIN
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PEER_ICE = { iceServers: [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:global.stun.twilio.com:3478' },
]};

class PeerLink extends BaseLink {
  constructor(role, pin) {
    super();
    this.role = role;
    this.pin = (pin || '').toUpperCase();
    this.conn = null;
    if (role === 'tv') this.startTV();
  }

  _handle(conn) {
    return { id: conn.peer, pc: conn.peerConnection, send: (o) => { try { conn.send(typeof o === 'string' ? o : JSON.stringify(o)); } catch {} } };
  }

  _wireTV(conn) {                                  // TV side: one handle per phone
    const h = this._handle(conn);
    this.conns.set(h.id, h);
    conn.on('open', () => this.status('connected', h));
    conn.on('data', (d) => { if (typeof d === 'string') this.receive(d, h); });
    conn.on('close', () => { this.conns.delete(h.id); this.status('disconnected', h); });
    conn.on('error', () => {});
    if (conn.open) this.status('connected', h);
  }

  _wirePhone(conn) {                               // phone side: the one link
    this.conn = conn;
    conn.on('open', () => this.status('connected', null));
    conn.on('data', (d) => { if (typeof d === 'string') this.receive(d, null); });
    conn.on('close', () => this.status('disconnected', null));
    conn.on('error', () => { if (!conn.open) this.status('pairfail'); });
  }

  startTV() {
    const attempt = () => {
      const pin = Array.from({ length: 4 }, () => CODE_CHARS[(Math.random() * CODE_CHARS.length) | 0]).join('');
      const peer = this.peer = new Peer('trail-' + pin, { debug: 0, config: PEER_ICE });
      peer.on('open', () => { this.pin = pin; this.onPin && this.onPin(pin); this.status('waiting', null); });
      peer.on('error', (err) => {
        if (err && err.type === 'unavailable-id') { try { peer.destroy(); } catch {} attempt(); }
        else if (err && err.type === 'network') this.status('netfail', null);
      });
      peer.on('connection', (conn) => this._wireTV(conn));   // N players
      peer.on('disconnected', () => { try { peer.reconnect(); } catch {} });
    };
    attempt();
  }

  join(pin) {
    this.pin = (pin || '').toUpperCase();
    if (this.peer) { try { this.peer.destroy(); } catch {} }
    const peer = this.peer = new Peer({ debug: 0, config: PEER_ICE });
    peer.on('open', () => this._wirePhone(peer.connect('trail-' + this.pin, { reliable: false })));
    peer.on('error', (err) => {
      if (err && err.type === 'peer-unavailable') this.status('pairfail', null);
      else if (err && err.type === 'network') this.status('netfail', null);
    });
    peer.on('disconnected', () => { try { peer.reconnect(); } catch {} });
  }

  broadcast(o) { const s = JSON.stringify(o); for (const h of this.conns.values()) h.send(s); }
  send(o) { if (this.conn && this.conn.open) { try { this.conn.send(JSON.stringify(o)); } catch {} } }
  close() { try { this.conn && this.conn.close(); } catch {} try { this.peer && this.peer.destroy(); } catch {} this.status('disconnected', null); }
}

// ---------------------------------------------------------------- codecs
async function encodeCode(obj) {
  const json = JSON.stringify(obj);
  let bytes = new TextEncoder().encode(json);
  let flag = 'R';
  if (typeof CompressionStream === 'function') {
    try {
      const buf = await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer();
      bytes = new Uint8Array(buf); flag = 'Z';
    } catch {}
  }
  return 'TRAIL1.' + flag + b64url(bytes);
}
async function decodeCode(text) {
  text = String(text || '').trim();
  if (!text.startsWith('TRAIL1.')) throw new Error('not a TRAIL code');
  const flag = text[7];
  let bytes = unb64url(text.slice(8));
  if (flag === 'Z') {
    const buf = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
    bytes = new Uint8Array(buf);
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}
function b64url(bytes) {
  let s = '', chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4);
  const bin = atob(s), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---------------------------------------------------------------- QR render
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

// ---------------------------------------------------------------- QR scan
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

// ---------------------------------------------------------------- WS relay
class WSLink extends BaseLink {
  constructor(role, code) {
    super();
    this.role = role; this.code = code || '';
    this._backoff = 500;
    this._connect();
  }
  async _connect() {
    this.ws = new WebSocket(`ws://${location.host}/ws`);
    this.ws.onopen = () => {
      this.ws.send(JSON.stringify({ t: 'hello', role: this.role, code: this.code || undefined }));
      this._backoff = 500;
    };
    this.ws.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'paired') { this.status('connected', null); this.code = m.code || this.code; return; }
      if (m.t === 'code') { this.code = m.code; this.onCode && this.onCode(m.code); return; }
      if (m.t === 'pairFail') { this.status('waiting', null); setTimeout(() => this._hello(), 1500); return; }
      if (m.t === 'peerLeft') { this.status('disconnected', null); return; }
      if (m.t === 'ping') { this.send({ t: 'pong', ts: m.ts }); return; }
      this._onMsg && this._onMsg(m, null);
    };
    this.ws.onclose = () => {
      this.status('disconnected', null);
      setTimeout(() => this._connect(), (this._backoff = Math.min(8000, this._backoff * 1.6)));
    };
  }
  _hello() { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ t: 'hello', role: this.role, code: this.code || undefined })); }
  send(o) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }
}

// ---------------------------------------------------------------- BC loop
/* dev/test transport: BroadcastChannel with virtual per-tab identities so
 * two tabs + one "TV" tab can run the whole multiplayer game without
 * WebRTC or cameras. */
class BCLink extends BaseLink {
  constructor() {
    super();
    this.myId = 'L' + Math.random().toString(36).slice(2, 8);
    this.bc = new BroadcastChannel('trail-data');
    this.bc.onmessage = (e) => {
      const env = e.data;
      if (!env || typeof env !== 'object' || env.from === this.myId) return;
      if (env.to && env.to !== this.myId && env.to !== '*') return;
      let from = this.conns.get(env.from);
      if (!from) {
        from = { id: env.from, send: (o) => this._post(o, env.from) };
        this.conns.set(env.from, from);
        this.status('connected', from);
      }
      this.receive(env.data, from);
    };
    setTimeout(() => this.status('connected', null), 200);
  }
  _post(o, to) { this.bc.postMessage({ from: this.myId, to: to || '*', data: typeof o === 'string' ? o : JSON.stringify(o) }); }
  send(o) { this._post(o); }
  broadcast(o) { this.send(o); }
}

// ---------------------------------------------------------------- factory
function createLink() {
  const q = new URLSearchParams(location.search);
  if (q.get('loop')) return new BCLink();
  if (q.get('relay')) return new WSLink(window.__role || 'tv');
  if (q.get('qr')) return new QRLink();
  const link = new QRLink();
  if (q.get('autolink')) link.autolinkEnabled = true;
  return link;
}

// ---------------------------------------------------------------- install
/* "make it an app": install pill when the browser offers it (https/localhost). */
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
