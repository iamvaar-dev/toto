/* TRAIL game engine v2 — authoritative TV state machine.
 * Owns players, rounds, scoring, pose interpretation, link messages, dev tools.
 * Rendering lives in render.js (TrailRenderer); shell/lobby DOM lives in tv.html. */
(function () {
  'use strict';

  const KC = { sq: 0.32, jp: 0.30, st: 0.07, pc: 0.08 };
  const RESULT_SECS = 14, MAX_PLAYERS = 8, OFFLINE_TTL = 30000, AUTO_GRACE = 3500;
  const COLORS = ['#37f0a2', '#38bdf8', '#ffd447', '#ff5d7a', '#c084fc', '#ff8a3d', '#5eead4', '#f472b6'];
  // lateral lane thresholds (normalised shoulder-shift / torso length)
  const LANE_ENTER = 0.32, LANE_EXIT = 0.14;
  const now = () => performance.now();
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // Same rule as on the phone: hysteresis so a player hovering near a
  // threshold never flickers between lanes. cur = current lane (-1/0/1).
  function nextLane(cur, x) {
    x = Number(x) || 0;
    if (cur === 0) return x >= LANE_ENTER ? 1 : x <= -LANE_ENTER ? -1 : 0;
    if (cur > 0) return x <= -LANE_ENTER ? -1 : x <= LANE_EXIT ? 0 : 1;
    return x >= LANE_ENTER ? 1 : x >= -LANE_EXIT ? 0 : -1;
  }

  class TrailGame {
    constructor(canvas, link, opts) {
      opts = opts || {};
      this.link = link;
      this.renderer = new window.TrailRenderer(canvas);
      this.uiTick = null;
      this.players = new Map();
      this.connToCid = new Map();
      this.AC = null; this.muted = false;
      this._lastT = performance.now();
      this._confettiT = 0;
      const roundLen = opts.roundLen == null ? 90 : opts.roundLen;
      const WD = this.WD = {
        state: 'lobby', party: false, speed: 0.36, scroll: 0, dist: 0, spawnT: 0.6, runT: 0,
        roundLen, timeLeft: isFinite(roundLen) ? roundLen : 0,
        countN: 3, countT: 0, goT: 0, overT: 0, hitFlash: 0, shake: 0, startAt: 0,
        entities: [], particles: [], popups: [], confetti: [], final: null,
        pin: null, broker: 'connecting', lat: null, camFps: 0, netPath: '',
        netType: (typeof netInfoText === 'function' ? netInfoText() : ''),
        lastHud: 0, lastNet: 0, lastHb: 0, hint: null,
        modeOpt: opts.mode === 'party' || opts.mode === 'solo' ? opts.mode : 'auto',
        heartsMax: Math.max(1, Math.min(99, opts.hearts || 3)),
        invincible: false, emptySince: 0, resultSecs: RESULT_SECS,
      };
      addEventListener('pointerdown', () => this.armAudio());
      addEventListener('keydown', () => this.armAudio());
      this._bindLink();
      this._house = setInterval(() => this._housekeep(), 300);
      requestAnimationFrame((t) => this._frame(t));
    }

    // ------------------------------------------------------------ audio
    armAudio() {
      if (!this.AC) { try { this.AC = new (window.AudioContext || window.webkitAudioContext)(); } catch {} }
      if (this.AC && this.AC.state === 'suspended') this.AC.resume().catch(() => {});
    }
    beep(f, dur, type, vol) {
      if (!this.AC || this.muted) return;
      try {
        const t = this.AC.currentTime;
        const o = this.AC.createOscillator(), g = this.AC.createGain();
        o.type = type || 'square'; o.frequency.value = f;
        g.gain.setValueAtTime(vol || 0.14, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + (dur || 0.09));
        o.connect(g); g.connect(this.AC.destination);
        o.start(t); o.stop(t + (dur || 0.09) + 0.02);
      } catch {}
    }
    toggleMute() { this.muted = !this.muted; return this.muted; }

    get onlinePlayers() { return [...this.players.values()].filter((p) => p.online); }
    get standings() { return [...this.players.values()].sort((a, b) => b.kcal - a.kcal || b.score - a.score); }
    ui() { if (this.uiTick) { try { this.uiTick(); } catch (e) { console.error(e); } } }

    // ------------------------------------------------------------ link
    _bindLink() {
      const link = this.link; if (!link) return;
      link.onPin((pin) => { this.WD.pin = pin; this.ui(); });
      link.onMessage((m, from) => this._onMsg(m, from));
      link.onStatus((st, from) => this._onLinkStatus(st, from));
    }
    _bc(o) { if (this.link) try { this.link.broadcast(o); } catch {} }
    _to(p, o) { if (p && p.conn && this.link) try { this.link.sendTo(p.conn, o); } catch {} }
    playerFrom(from) {
      if (!from) return null;
      const cid = this.connToCid.get(from.id);
      return cid ? this.players.get(cid) || null : null;
    }

    _onLinkStatus(st, from) {
      const WD = this.WD;
      if (st === 'waiting') { WD.broker = 'ok'; this.ui(); }
      else if (st === 'netfail') { WD.broker = 'lost'; this.ui(); }
      else if (st === 'disconnected' && from) {
        const cid = this.connToCid.get(from.id);
        this.connToCid.delete(from.id);
        const p = cid ? this.players.get(cid) : null;
        if (p && p.conn === from) this.markOffline(p);
      }
    }

    _onMsg(m, from) {
      if (!m || !m.t) return;
      const WD = this.WD, t = now();
      switch (m.t) {
        case 'join': {
          if (!from) return;
          let cid = String(m.cid || '').toLowerCase();
          if (!/^[a-z0-9]{4,24}$/.test(cid)) cid = 'p' + String(from.id).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16);
          this.connToCid.set(from.id, cid);
          let p = this.players.get(cid), fresh = false;
          if (!p) {
            if (this.players.size >= MAX_PLAYERS) { try { from.send && from.send({ t: 'full' }); } catch {} return; }
            p = this.addPlayer(cid, m.name, from); fresh = true;
            this.beep(880, 0.08, 'square', 0.12); this.beep(1320, 0.08, 'square', 0.10);
          } else {
            if (p.conn && p.conn !== from) { try { p.conn.conn.close(); } catch {} }
            p.conn = from; p.online = true; p.lastSeen = t; p.lastPoseAt = 0; p.present = 0; p.outSince = 0;
            if (m.name) p.name = this.cleanName(m.name, 0) || p.name;
            p.x = 0; p.d = 0; p.jump = false; p.punch = null;
          }
          if (WD.state === 'over') this.toLobby();
          if (WD.state === 'lobby') this.maybeAutoStart();
          if (WD.state === 'count' && !WD.party && this.onlinePlayers.length >= 2) { WD.party = true; if (isFinite(WD.roundLen)) WD.timeLeft = WD.roundLen; }
          this._to(p, { t: 'welcome', cid, state: WD.state, roundLen: WD.roundLen, party: WD.party, fresh });
          if (WD.state === 'run') this._to(p, { t: 'started', round: WD.roundLen });
          else if (WD.state === 'count') this._to(p, { t: 'countdown', v: Math.max(WD.countN, 1) });
          else if (WD.state === 'over') this.sendOverTo(p);
          this.broadcastLobby(); this.ui();
          break;
        }
        case 'p': {
          const p = this.playerFrom(from); if (!p) break;
          this.onPose(m, p);
          if (WD.state === 'run' && !WD.party && this.onlinePlayers.length >= 2) { WD.party = true; if (isFinite(WD.roundLen)) WD.timeLeft = WD.roundLen; }
          break;
        }
        case 'ready': {
          const p = this.playerFrom(from); if (!p) break;
          if (WD.state === 'over') this.toLobby();
          if (WD.state !== 'lobby') break;
          p.ready = true; p.lastSeen = t;
          this.broadcastLobby(); this.ui(); this.maybeAutoStart();
          break;
        }
        case 'stop': {
          if (!this.playerFrom(from)) break;
          if (WD.state === 'run') this.endRound();
          break;
        }
        case 'hb2': {
          const p = this.playerFrom(from); if (!p) break;
          p.lat = Math.max(1, Math.round(t - m.ts));
          break;
        }
      }
    }

    // ------------------------------------------------------------ players
    cleanName(name, n) {
      const s = String(name || '').replace(/[<>&"']/g, '').trim().slice(0, 12);
      return s || ('P' + (n || 1));
    }
    pickColorIdx() {
      const used = new Set([...this.players.values()].map((p) => p.colorIdx));
      for (let i = 0; i < COLORS.length; i++) if (!used.has(i)) return i;
      return this.players.size % COLORS.length;
    }
    addPlayer(cid, name, handle) {
      const colorIdx = this.pickColorIdx();
      const p = {
        cid, name: this.cleanName(name, this.players.size + 1), colorIdx, color: COLORS[colorIdx],
        conn: handle, online: true, lastSeen: now(), lastPoseAt: 0, present: 0, outSince: 0, ready: false, lat: null,
        lane: 0, laneF: 0, x: 0, d: 0, air: 0, duck: 0, punchT: 0, runPhase: 0,
        score: 0, combo: 0, comboT: 0, kcal: 0, reps: { sq: 0, jp: 0, st: 0, pc: 0 },
        lastPc: null, lastSc: null, squatArmed: true, stepTimes: [],
        hearts: this.WD.heartsMax, invuln: 0, jump: false, punch: null,
      };
      this.players.set(cid, p);
      return p;
    }
    markOffline(p) {
      if (!p) return;
      const WD = this.WD, t = now();
      p.online = false; p.ready = false; p.present = 0; p.outSince = 0; p.conn = null;
      p.lastSeen = t; p.lastPoseAt = 0;
      if (WD.state === 'lobby') { WD.startAt = 0; this.maybeAutoStart(); this.broadcastLobby(); }
      this.ui();
    }
    broadcastLobby() {
      this._bc({ t: 'lobby', players: [...this.players.values()].map((p) => ({ cid: p.cid, name: p.name, color: p.color, ready: p.ready, online: p.online })) });
    }
    getLobbyInfo() {
      const WD = this.WD, on = this.onlinePlayers, t = now();
      let hint, kind = 'wait';
      if (WD.hint && t < WD.hint.until) { hint = WD.hint.text; kind = 'warn'; }
      else if (!WD.pin) hint = 'STARTING ROOM…';
      else if (WD.broker === 'lost') { hint = 'SIGNAL LOST — retrying room registration… linked phones keep playing'; kind = 'warn'; }
      else if (!on.length) { hint = 'OPEN THE TRACKER ON YOUR PHONE AND SCAN THE QR — OR TYPE THE CODE'; kind = 'info'; }
      else if (this.canStart()) {
        hint = WD.startAt ? 'ALL READY — STARTING IN ' + Math.max(1, Math.ceil((WD.startAt - t) / 1000)) + 's · TAP OR PRESS ENTER TO START NOW' : 'ALL READY — STARTING…';
        kind = 'ok';
      } else {
        const waiting = on.filter((p) => !p.ready);
        const streaming = waiting.some((p) => p.lastPoseAt > 0);
        hint = streaming ? 'WAITING FOR: ' + waiting.map((p) => p.name).join(', ') + ' — PRESS START ON THAT PHONE'
          : 'WAITING FOR PHONE TRACKER — first run downloads the ~6 MB pose model';
        kind = 'wait';
      }
      return {
        state: WD.state, pin: WD.pin, hint, kind,
        players: [...this.players.values()].map((p) => ({ name: p.name, color: p.color, ready: p.ready, online: p.online, streaming: p.lastPoseAt > 0 })),
        maxPlayers: MAX_PLAYERS,
        netText: this.netBadgeText(), broker: WD.broker,
        mode: WD.modeOpt, party: WD.party, roundLen: WD.roundLen, heartsMax: WD.heartsMax,
        invincible: WD.invincible, dev: true,
      };
    }
    netBadgeText() {
      const WD = this.WD, on = this.onlinePlayers;
      if (WD.broker === 'lost') return 'SIGNALLING LOST — retrying (linked phones keep playing)';
      if (!on.length) return WD.pin ? 'ROOM ' + WD.pin + ' · waiting for phones' : '';
      const path = WD.netPath === 'lan' ? ' · LAN DIRECT ✓' : WD.netPath === 'internet' ? ' · via internet' : '';
      return on.length + ' PHONE' + (on.length > 1 ? 'S' : '') + ' LINKED' + path + (WD.lat != null ? ' · ping ' + WD.lat + ' ms' : '');
    }
    flashHint(text, ms) { this.WD.hint = { text, until: now() + (ms || 3000) }; this.ui(); }

    // ------------------------------------------------------------ flow
    canStart() { const on = this.onlinePlayers; return on.length >= 1 && on.every((p) => p.ready); }
    maybeAutoStart() {
      const WD = this.WD;
      if (WD.state !== 'lobby') return;
      if (!this.canStart()) { WD.startAt = 0; return; }
      if (WD.startAt) return;
      WD.startAt = now() + AUTO_GRACE;
      this.beep(660, 0.09, 'square', 0.12);
      this.ui();
    }
    uiStart() {
      const WD = this.WD;
      if (WD.state === 'over') { this.toLobby(); return; }
      if (WD.state !== 'lobby') return;
      const on = this.onlinePlayers;
      if (!on.length) { this.flashHint('NO PHONES YET — JOIN WITH THE QR OR CODE'); this.beep(180, 0.12, 'triangle', 0.1); return; }
      if (!this.canStart()) {
        const waiting = on.filter((p) => !p.ready);
        this.flashHint(waiting.some((p) => p.lastPoseAt > 0)
          ? 'WAITING FOR ' + waiting.map((p) => p.name).join(', ').toUpperCase() + ' — PRESS START ON THAT PHONE'
          : 'WAITING FOR PHONE TRACKER TO FINISH SETTING UP');
        this.beep(180, 0.12, 'triangle', 0.1); return;
      }
      this.startCountdown();
    }
    toLobby() {
      const WD = this.WD;
      WD.state = 'lobby'; WD.startAt = 0; WD.emptySince = 0; WD.hint = null;
      WD.entities = []; WD.particles = []; WD.popups = []; WD.confetti = []; WD.final = null;
      for (const p of this.players.values()) {
        p.ready = false; p.x = 0; p.d = 0; p.outSince = 0; p.jump = false; p.punch = null;
        p.duck = 0; p.air = 0; p.combo = 0; p.score = 0; p.kcal = 0; p.reps = { sq: 0, jp: 0, st: 0, pc: 0 };
        p.hearts = WD.heartsMax; p.invuln = 0; p.lane = 0; p.laneF = 0;
      }
      this.broadcastLobby(); this.ui();
    }
    startCountdown() {
      const WD = this.WD, on = this.onlinePlayers;
      if (!on.length) return;
      const forced = WD.modeOpt;
      WD.party = forced === 'party' ? true : forced === 'solo' ? false : on.length >= 2;
      this.resetRun();
      WD.state = 'count'; WD.countN = 3; WD.countT = 0; WD.goT = 0; WD.startAt = 0;
      for (const p of this.players.values()) p.ready = false;
      this._bc({ t: 'countdown', v: 3 });
      this.beep(440, 0.1, 'square', 0.16); this.beep(660, 0.1, 'square', 0.12);
      this.ui();
    }
    resetRun() {
      const WD = this.WD;
      WD.entities = []; WD.particles = []; WD.popups = []; WD.confetti = []; WD.final = null;
      WD.speed = 0.36; WD.spawnT = 0.6; WD.runT = 0; WD.dist = 0;
      WD.timeLeft = isFinite(WD.roundLen) ? WD.roundLen : 0;
      WD.hitFlash = 0; WD.shake = 0; WD.emptySince = 0;
      for (const p of this.players.values()) {
        p.lane = 0; p.laneF = 0; p.x = 0; p.d = 0; p.air = 0; p.duck = 0; p.punchT = 0;
        p.score = 0; p.combo = 0; p.comboT = 0; p.kcal = 0; p.reps = { sq: 0, jp: 0, st: 0, pc: 0 };
        p.hearts = WD.heartsMax; p.invuln = 0; p.squatArmed = true; p.stepTimes = [];
        p.lastPc = null; p.lastSc = null; p.jump = false; p.punch = null;
      }
    }
    endRound() {
      const WD = this.WD;
      if (WD.state !== 'run' && WD.state !== 'count') return;
      if (WD.state === 'count') {
        WD.state = 'run'; WD.runT = 0; WD.goT = 0; WD.overT = 0;
        this._bc({ t: 'started', round: WD.roundLen });
      }
      WD.state = 'over'; WD.overT = 0; WD.hint = null; this._confettiT = 0;
      const stand = this.standings;
      WD.final = stand.map((p, i) => ({ cid: p.cid, rank: i + 1, name: p.name, color: p.color, online: p.online,
        kcal: p.kcal, score: p.score, reps: { sq: p.reps.sq, jp: p.reps.jp, st: p.reps.st, pc: p.reps.pc } }));
      const podium = WD.final.slice(0, 3).map((q) => ({ name: q.name, kcal: Math.round(q.kcal), score: q.score }));
      this._bc({ t: 'stopped' });
      for (const p of this.onlinePlayers) this.sendOverTo(p, podium);
      this.beep(220, 0.4, 'triangle', 0.2); setTimeout(() => this.beep(140, 0.6, 'triangle', 0.2), 240);
      this.ui();
    }
    sendOverTo(p, podium) {
      const WD = this.WD;
      if (!p || !p.online || !p.conn) return;
      const list = WD.final || [];
      const me = list.find((q) => q.cid === p.cid) || { rank: 1, score: 0, kcal: 0, reps: p.reps };
      const pod = podium || list.slice(0, 3).map((q) => ({ name: q.name, kcal: Math.round(q.kcal), score: q.score }));
      this._to(p, {
        t: 'over',
        you: { rank: me.rank, score: me.score, kcal: me.kcal, reps: me.reps, time: Math.round(WD.runT) },
        podium: pod,
        winner: list[0] ? { name: list[0].name, kcal: Math.round(list[0].kcal) } : null,
      });
    }

    // ------------------------------------------------------------ pose input
    onPose(m, p) {
      const WD = this.WD, t = now();
      p.lastPoseAt = t; p.lastSeen = t;
      p.present = m.p ? 1 : 0;
      if (p.present) p.outSince = 0; else if (!p.outSince) p.outSince = t;
      const nd = clamp(+m.d || 0, -2, 3);
      if (nd < -0.30 && p.d >= -0.30) p.jump = true;      // rising edge only
      p.d = nd;
      p.x = clamp(+m.x || 0, -2, 2);
      const pc = m.pc | 0, sc = m.sc | 0;
      if (p.lastPc == null) p.lastPc = pc;
      if (p.lastSc == null) p.lastSc = sc;
      if (pc > p.lastPc) {
        const hand = (m.ph === 1 ? m.hr : m.hl) || [0.5, 0.4];
        p.punch = { hx: +hand[0] || 0.5, hy: +hand[1] || 0.4 };
        p.lastPc = pc;
      } else if (pc < p.lastPc) p.lastPc = pc;            // phone recalibrated
      if (sc > p.lastSc) {
        const dsc = Math.min(6, sc - p.lastSc);
        for (let i = 0; i < dsc; i++) p.stepTimes.push(WD.runT);
        p.reps.st += dsc; p.kcal += dsc * KC.st;
        p.lastSc = sc;
      } else if (sc < p.lastSc) p.lastSc = sc;
      if (typeof m.f === 'number') WD.camFps = Math.round(m.f);
    }

    // ------------------------------------------------------------ entities & fx
    spawnRow() {
      const WD = this.WD;
      const elapsed = WD.party && isFinite(WD.roundLen) ? (WD.roundLen - WD.timeLeft) : WD.runT;
      const diff = Math.min(1, elapsed / 60 + this.players.size * 0.06);
      const r = Math.random(), lanes = [-1, 0, 1];
      const pick = () => lanes.splice((Math.random() * lanes.length) | 0, 1)[0];
      if (r < 0.30) {
        const n = Math.random() < 0.35 + diff * 0.4 ? 2 : 1;
        for (let i = 0; i < n; i++) WD.entities.push({ type: 'hurdle', lane: pick(), z: 1, done: false });
      } else if (r < 0.52) {
        const n = Math.random() < 0.25 + diff * 0.4 ? 2 : 1;
        for (let i = 0; i < n; i++) WD.entities.push({ type: 'bar', lane: pick(), z: 1, done: false });
      } else if (r < 0.72) {
        WD.entities.push({ type: 'orb', lane: pick(), z: 1, done: false, wob: Math.random() * 7 });
      } else if (r < 0.92) {
        const lane = pick();
        for (let i = 0; i < 5; i++) WD.entities.push({ type: 'coin', lane, z: 1 + i * 0.045, done: false, wob: i * 0.5 });
      } else {
        WD.entities.push({ type: 'hurdle', lane: pick(), z: 1, done: false });
        WD.entities.push({ type: 'orb', lane: pick(), z: 1, done: false, wob: Math.random() * 7 });
      }
    }
    burst(x, y, color, n, ring) {
      const WD = this.WD, u = this.renderer.u;
      if (ring) WD.particles.push({ x, y, r: u * 0.5, vr: u * 15, life: 0.36, max: 0.36, color, ring: true });
      for (let i = 0; i < (n || 8); i++) {
        const a = Math.random() * 7, sp = (4 + Math.random() * 14) * u;
        WD.particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.45, max: 0.45, color, size: (0.16 + Math.random() * 0.20) * u });
      }
    }
    addPopup(x, y, text, color, size, life) {
      const WD = this.WD;
      WD.popups.push({ x, y, text, color: color || '#f2f8ff', size: size || 2.4, life: life || 0.95, max: life || 0.95 });
      if (WD.popups.length > 36) WD.popups.shift();
    }
    popupAtPlayer(p, text, color, size) {
      const r = this.renderer;
      this.addPopup(r.W / 2 + p.laneF * r.laneW, r.playerY - r.laneW * 0.108 * 6.0, text, color, size);
    }
    popupAtEntity(e, text, color, size) {
      const r = this.renderer, q = r.proj(0.05, e.lane);
      this.addPopup(q.x, q.y - r.laneW * q.s * 0.5, text, color, size);
    }
    addScore(p, base) {
      const mult = 1 + Math.min(p.combo, 20) * 0.1;
      const gained = Math.round(base * mult);
      p.score += gained;
      p.combo++; p.comboT = 4;
      return gained;
    }
    hitPlayer(p) {
      const WD = this.WD;
      if (p.invuln > 0 || WD.state !== 'run' || WD.invincible) return;
      WD.hitFlash = 0.4; WD.shake = 0.35; p.combo = 0;
      if (WD.party) { p.score = Math.max(0, p.score - 30); p.invuln = 0.8; this.popupAtPlayer(p, '−30', '#ff5d7a', 2.7); }
      else { p.hearts--; p.invuln = 1.1; WD.speed = Math.max(0.30, WD.speed * 0.55); this.popupAtPlayer(p, 'OUCH!', '#ff5d7a', 2.8); }
      this.beep(110, 0.22, 'sawtooth', 0.2);
      if (!WD.party && p.hearts <= 0) this.endRound();
    }
    processPlayer(p, dt) {
      const WD = this.WD;
      p.lane = nextLane(p.lane, p.x || 0);
      p.laneF += (p.lane - p.laneF) * Math.min(1, dt * 10);
      const wantDuck = (p.d || 0) > 0.40;
      p.duck = clamp(p.duck + (wantDuck ? dt * 6 : -dt * 6), 0, 1);
      if (wantDuck && p.squatArmed) { p.squatArmed = false; p.reps.sq++; p.kcal += KC.sq; }
      if ((p.d || 0) < 0.18) p.squatArmed = true;
      if (p.jump) {
        p.jump = false;
        if (p.air <= 0 && WD.state === 'run') { p.air = 0.42; p.reps.jp++; p.kcal += KC.jp; this.beep(520, 0.07, 'square', 0.1); }
      }
      if (p.air > 0) p.air = Math.max(0, p.air - dt);
      if (p.stepTimes.length) p.stepTimes = p.stepTimes.filter((st) => st > WD.runT - 5);
      const stepRate = p.stepTimes.length / 5;
      p.runPhase += dt * (2 + stepRate * 1.6);
      if (p.punch) {
        p.punchT = 0.28;
        const handLaneF = p.punch.hx * 2 - 1;
        let best = null;
        for (const e of WD.entities) {
          if (e.type !== 'orb' || e.done) continue;
          if (e.z < 0.06 || e.z > 0.60) continue;
          if (Math.abs(e.lane - handLaneF) < 0.95 && (!best || e.z < best.z)) best = e;
        }
        if (best) {
          best.done = true;
          p.reps.pc++; p.kcal += KC.pc;
          const gained = this.addScore(p, 60);
          const pr = this.renderer.proj(best.z, best.lane), r = this.renderer;
          this.burst(pr.x, pr.y - r.laneW * pr.s * 0.42, p.color, 12, true);
          this.popupAtEntity(best, '+' + gained, '#8fe9ff', 2.9);
          this.beep(1240, 0.06, 'square', 0.12); this.beep(1860, 0.05, 'square', 0.08);
        }
        p.punch = null;
      }
      if (p.punchT > 0) p.punchT = Math.max(0, p.punchT - dt);
    }

    _moveWorld(dt, ambient) {
      const WD = this.WD, r = this.renderer;
      for (const e of WD.entities) {
        e.z -= WD.speed * dt;
        if (e.z <= 0.03 && !e.done) {
          e.done = true;
          if (ambient) continue;
          for (const p of this.players.values()) {
            if (!p.online) continue;
            const sameLane = e.lane === Math.round(p.laneF);
            if (e.type === 'hurdle') {
              if (sameLane && p.air <= 0) this.hitPlayer(p);
              else if (sameLane) { const g = this.addScore(p, 25); this.popupAtPlayer(p, '+' + g, p.color, 2.3); this.beep(700, 0.05, 'square', 0.06); }
            } else if (e.type === 'bar') {
              if (sameLane && p.duck < 0.6) this.hitPlayer(p);
              else if (sameLane) { const g = this.addScore(p, 25); this.popupAtPlayer(p, '+' + g, p.color, 2.3); this.beep(700, 0.05, 'square', 0.06); }
            } else if (e.type === 'coin') {
              if (sameLane) {
                const g = this.addScore(p, 10);
                p.kcal += 0.02;
                const pr = r.proj(0.05, e.lane);
                this.burst(pr.x, pr.y - r.laneW * pr.s * 0.25, '#ffd447', 6);
                this.popupAtEntity(e, '+' + g, '#ffe27a', 2.1);
                this.beep(1050 + Math.min(p.combo, 12) * 40, 0.05, 'square', 0.09);
              }
            }
          }
        }
      }
      WD.entities = WD.entities.filter((e) => e.z > -0.05 && !(e.done && (e.type === 'coin' || e.type === 'orb')));
    }

    _updateFx(dt) {
      const WD = this.WD;
      for (const pt of WD.particles) {
        pt.life -= dt;
        if (pt.ring) pt.r += pt.vr * dt;
        else { pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.vy += 300 * dt; }
      }
      if (WD.particles.length) WD.particles = WD.particles.filter((pt) => pt.life > 0);
      if (WD.popups.length) {
        for (const q of WD.popups) q.life -= dt;
        WD.popups = WD.popups.filter((q) => q.life > 0);
      }
    }

    // ------------------------------------------------------------ update
    update(dt) {
      const WD = this.WD, r = this.renderer;

      if (WD.state === 'count') {
        WD.countT += dt;
        if (WD.countT >= 1) {
          WD.countT -= 1; WD.countN--;
          if (WD.countN < 1) {
            WD.state = 'run'; WD.runT = 0; WD.goT = 1.0; WD.emptySince = 0;
            this._bc({ t: 'started', round: WD.roundLen });
            this.beep(880, 0.16, 'square', 0.2); this.beep(1320, 0.10, 'square', 0.12);
            this.ui();
          } else {
            this._bc({ t: 'countdown', v: WD.countN });
            this.beep(440, 0.10, 'square', 0.16);
          }
        }
        this._updateFx(dt);
        return;
      }

      if (WD.state === 'over') {
        WD.overT += dt; WD.scroll += dt * 0.35;
        const u = r.u;
        this._confettiT -= dt;
        let guard = 0;
        while (this._confettiT <= 0 && guard++ < 3) {
          this._confettiT += 0.06;
          WD.confetti.push({
            x: Math.random() * r.W, y: -u * 2,
            vx: (Math.random() - 0.5) * u * 7, vy: u * (8 + Math.random() * 10),
            rot: Math.random() * 6, vr: (Math.random() - 0.5) * 10,
            w: u * (0.7 + Math.random() * 0.9), h: u * (0.35 + Math.random() * 0.5),
            color: COLORS[(Math.random() * COLORS.length) | 0],
          });
        }
        for (const c of WD.confetti) { c.x += c.vx * dt; c.y += c.vy * dt; c.vy += u * 2.4 * dt; c.rot += c.vr * dt; }
        if (WD.confetti.length) WD.confetti = WD.confetti.filter((c) => c.y < r.H + u * 6);
        this._updateFx(dt);
        if (WD.overT > RESULT_SECS) this.toLobby();
        return;
      }

      if (WD.state === 'lobby') {
        WD.scroll += dt * 0.35;
        if (WD.entities.length < 3 && Math.random() < dt * 0.9) this.spawnRow();
        this._moveWorld(dt * 0.5, true);
        this._updateFx(dt);
        if (WD.startAt && now() >= WD.startAt) {
          if (this.canStart()) this.startCountdown(); else WD.startAt = 0;
        }
        return;
      }

      // ---- running
      WD.runT += dt;
      if (WD.goT > 0) WD.goT = Math.max(0, WD.goT - dt);
      const on = this.onlinePlayers, noPhones = on.length === 0;
      if (WD.party && !noPhones && isFinite(WD.roundLen) && WD.roundLen > 0) {
        WD.timeLeft -= dt;
        if (WD.timeLeft <= 0) { WD.timeLeft = 0; this.endRound(); return; }
      }
      const solo = on[0];
      const frozen = noPhones || (!WD.party && (!solo || (solo.present === 0 && solo.outSince && now() - solo.outSince > 500)));
      for (const p of this.players.values()) {
        if (p.invuln > 0) p.invuln = Math.max(0, p.invuln - dt);
        if (p.comboT > 0) { p.comboT -= dt; if (p.comboT <= 0) p.combo = 0; }
        if (!p.online) {
          p.x = 0; p.d = 0; p.duck = Math.max(0, p.duck - dt * 6); p.punch = null; p.punchT = 0; p.air = Math.max(0, p.air - dt);
          continue;
        }
        if (!noPhones && now() - p.lastPoseAt < 800) {
          this.processPlayer(p, dt);
          if (WD.state !== 'run') return;
        } else {
          p.duck = Math.max(0, p.duck - dt * 6); p.punch = null;
        }
      }
      if (!frozen) {
        const prog = WD.party && isFinite(WD.roundLen) ? Math.min(1, (WD.roundLen - WD.timeLeft) / Math.max(1, WD.roundLen)) : Math.min(1, WD.dist / 400);
        WD.speed = Math.min(0.85, 0.36 + prog * 0.32 + Math.min(0.08, on.length * 0.02));
        WD.dist += WD.speed * dt * 10;
        WD.scroll += WD.speed * dt;
        this._moveWorld(dt, false);
        WD.spawnT -= dt;
        if (WD.spawnT <= 0) { WD.spawnT = 1.05 - prog * 0.5; this.spawnRow(); }
      }
      if (WD.hitFlash > 0) WD.hitFlash = Math.max(0, WD.hitFlash - dt);
      if (WD.shake > 0) WD.shake = Math.max(0, WD.shake - dt);
      this._updateFx(dt);
    }

    // ------------------------------------------------------------ housekeeping
    _housekeep() {
      const WD = this.WD, t = now(), loop = (typeof trailIsLoop === 'function' && trailIsLoop());
      for (const p of this.players.values()) {
        if (p.online && p.conn && !loop) {
          const lastRx = p.conn.lastRx || p.lastSeen;
          if (t - lastRx > 6000) { try { p.conn.conn.close(); } catch {} }
        }
      }
      for (const [cid, p] of [...this.players]) {
        if (!p.online && t - p.lastSeen > OFFLINE_TTL && (WD.state === 'lobby' || WD.state === 'over')) {
          if (p.conn) this.connToCid.delete(p.conn.id);
          this.players.delete(cid);
          if (WD.state === 'lobby') this.broadcastLobby();
        }
      }
      const on = this.onlinePlayers;
      if ((WD.state === 'run' || WD.state === 'count') && on.length === 0) {
        if (!WD.emptySince) WD.emptySince = t;
        if (WD.state === 'count' && t - WD.emptySince > 3000) this.toLobby();
        else if (WD.state === 'run' && t - WD.emptySince > 8000) this.endRound();
      } else WD.emptySince = 0;
      if (WD.state === 'lobby' && WD.startAt && t >= WD.startAt) {
        if (this.canStart()) this.startCountdown(); else WD.startAt = 0;
      }

      // heartbeats + latency
      if (t - WD.lastHb > 800) {
        WD.lastHb = t;
        for (const p of on) this._to(p, { t: 'hb', ts: t });
        const lats = on.map((p) => p.lat).filter((v) => typeof v === 'number');
        WD.lat = lats.length ? Math.round(lats.reduce((a, b) => a + b, 0) / lats.length) : null;
      }
      // phone HUD ~2.5 Hz
      if ((WD.state === 'run' || WD.state === 'count') && t - WD.lastHud > 400) {
        WD.lastHud = t;
        const stand = this.standings;
        for (const p of this.players.values()) {
          if (!p.online || !p.conn) continue;
          const you = { score: p.score, kcal: p.kcal, reps: p.reps, n: stand.length, rank: stand.indexOf(p) + 1, time: Math.round(WD.runT) };
          if (WD.party && isFinite(WD.roundLen)) you.timeLeft = Math.max(0, Math.ceil(WD.timeLeft));
          this._to(p, { t: 'hud', you, lat: WD.lat });
        }
      }
      // LAN probe + network type
      if (t - WD.lastNet > 2500) {
        WD.lastNet = t;
        if (typeof netInfoText === 'function') WD.netType = netInfoText();
        const first = on.find((p) => p.conn && p.conn.pc);
        if (first && typeof netPath === 'function') netPath(first.conn.pc).then((res) => { WD.netPath = res; });
        else WD.netPath = '';
      }
      this.ui();
    }

    // ------------------------------------------------------------ dev tools
    devAction(act) {
      const WD = this.WD, on = this.onlinePlayers;
      if (act === 'start') {
        if (WD.state === 'lobby') { if (on.length) this.startCountdown(); else this.flashHint('NO PHONES YET — OPEN A TRACKER FIRST'); }
        else if (WD.state === 'over') this.toLobby();
      } else if (act === 'end') {
        if (WD.state === 'run' || WD.state === 'count') this.endRound();
        else this.flashHint('NOTHING TO END — START A ROUND FIRST', 1800);
      } else if (act === 'add30') {
        if (isFinite(WD.roundLen)) { WD.roundLen += 30; WD.timeLeft += 30; this.flashHint('+30s ADDED TO THE ROUND', 1600); }
        else this.flashHint('ENDLESS ROUND — NO TIMER TO EXTEND', 1800);
      } else if (act === 'heal') {
        for (const p of this.players.values()) { p.hearts = WD.heartsMax; p.invuln = 0; }
        this.flashHint('HEARTS REFILLED (' + WD.heartsMax + ')', 1600);
      } else if (act === 'inv') {
        WD.invincible = !WD.invincible;
        this.flashHint('INVINCIBLE ' + (WD.invincible ? 'ON — hits are ignored' : 'OFF'), 2200);
      } else if (act === 'lobby') {
        this.toLobby();
      } else if (act === 'skip') {
        if (WD.state === 'count') {
          WD.state = 'run'; WD.runT = 0; WD.goT = 1.0; WD.countT = 0; WD.emptySince = 0;
          this._bc({ t: 'started', round: WD.roundLen });
          this.beep(880, 0.16, 'square', 0.2);
        }
      } else if (act === 'spawn') {
        if (WD.state === 'run') this.spawnRow();
      }
      this.ui();
    }
    devInfo() {
      const WD = this.WD;
      return { state: WD.state, party: WD.party, modeOpt: WD.modeOpt, roundLen: WD.roundLen, timeLeft: WD.timeLeft,
        invincible: WD.invincible, online: this.onlinePlayers.length, players: this.players.size, camFps: WD.camFps, pin: WD.pin };
    }

    // ------------------------------------------------------------ frame
    _frame(t) {
      const dt = Math.min(0.05, Math.max(0.001, (t - this._lastT) / 1000));
      this._lastT = t;
      this.update(dt);
      this.renderer.render(this);
      requestAnimationFrame((tt) => this._frame(tt));
    }
  }

  window.TrailGame = TrailGame;
})();
