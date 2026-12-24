/* TRAIL renderer v2 — pure Canvas 2D, cheap-TV friendly.
 * Draws the neon dusk valley, 3-lane track, entities, runners, glass HUD,
 * countdown and results podium. Reads the game instance passed to render(g). */
(function () {
  'use strict';

  const PAL = {
    ink: '#f2f8ff', dim: '#93a8c8', faint: '#5f7395',
    green: '#37f0a2', cyan: '#22d3ee', amber: '#ffb020', pink: '#ff5d7a',
    gold: '#ffd447', violet: '#c084fc', silver: '#cbd5e1', bronze: '#f59e6b',
  };
  const UI_FONT = '"Avenir Next","Segoe UI","Helvetica Neue",Roboto,Arial,sans-serif';
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const odd = (z) => z - Math.floor(z);

  function rgba(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }
  function shade(hex, f) {
    const n = parseInt(hex.slice(1), 16), t = f < 0 ? 0 : 255, a = Math.abs(f);
    const r = Math.round(((n >> 16) & 255) + (t - ((n >> 16) & 255)) * a);
    const g = Math.round(((n >> 8) & 255) + (t - ((n >> 8) & 255)) * a);
    const b = Math.round((n & 255) + (t - (n & 255)) * a);
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }
  function rrPath(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function heartPath(ctx, cx, cy, s) {
    ctx.beginPath();
    ctx.moveTo(cx, cy + s * 0.9);
    ctx.bezierCurveTo(cx - s * 1.45, cy - s * 0.05, cx - s * 0.9, cy - s * 1.15, cx, cy - s * 0.38);
    ctx.bezierCurveTo(cx + s * 0.9, cy - s * 1.15, cx + s * 1.45, cy - s * 0.05, cx, cy + s * 0.9);
    ctx.closePath();
  }

  class TrailRenderer {
    constructor(canvas) {
      this.cvs = canvas;
      this.ctx = canvas.getContext('2d', { alpha: false });
      this.W = 0; this.H = 0; this.DPR = 1; this.u = 10;
      this._glows = new Map();
      this._sky = document.createElement('canvas');
      this._t = 0;
      this._resize();
      let rt = null;
      addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => this._resize(), 80); });
      addEventListener('orientationchange', () => setTimeout(() => this._resize(), 220));
    }

    _resize() {
      const vw = Math.max(1, innerWidth), vh = Math.max(1, innerHeight);
      // cap internal resolution: a dim 720p/1080p render upscaled by the TV is plenty
      const dpr = Math.min(window.devicePixelRatio || 1, 1.35, 2304 / vw);
      this.DPR = Math.max(0.8, dpr);
      this.W = this.cvs.width = Math.max(320, Math.round(vw * this.DPR));
      this.H = this.cvs.height = Math.max(240, Math.round(vh * this.DPR));
      this.u = Math.min(this.W, this.H) / 100;
      this.horizon = this.H * 0.355;
      this.playerY = this.H * 0.865;
      this.laneW = this.W * 0.26;
      this._buildSky();
    }

    font(px, weight) { return (weight || 700) + ' ' + Math.round(px) + 'px ' + UI_FONT; }
    _font(px, weight, spacing) {
      const ctx = this.ctx;
      ctx.font = this.font(px, weight);
      if ('letterSpacing' in ctx) ctx.letterSpacing = (spacing == null ? 0 : spacing) + 'px';
    }
    _fit(text, maxW) {
      const ctx = this.ctx;
      if (ctx.measureText(text).width <= maxW) return text;
      let s = text;
      while (s.length > 1 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1);
      return s + '…';
    }
    _glowSprite(color) {
      let c = this._glows.get(color);
      if (c) return c;
      c = document.createElement('canvas'); c.width = c.height = 128;
      const g = c.getContext('2d');
      const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
      grad.addColorStop(0, rgba(color, 0.95));
      grad.addColorStop(0.35, rgba(color, 0.36));
      grad.addColorStop(1, rgba(color, 0));
      g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
      this._glows.set(color, c);
      return c;
    }
    glow(x, y, r, color, alpha) {
      if (r <= 0 || alpha <= 0.004) return;
      const ctx = this.ctx, sp = this._glowSprite(color);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = Math.min(1, alpha);
      ctx.drawImage(sp, x - r, y - r, r * 2, r * 2);
      ctx.restore();
    }

    // ------------------------------------------------------------ static sky
    _buildSky() {
      const W = this.W, H = this.H, hz = this.horizon;
      const c = this._sky; c.width = W; c.height = H;
      const g = c.getContext('2d');
      const sky = g.createLinearGradient(0, 0, 0, hz);
      sky.addColorStop(0, '#04060f');
      sky.addColorStop(0.30, '#0c1030');
      sky.addColorStop(0.58, '#231850');
      sky.addColorStop(0.82, '#5b2470');
      sky.addColorStop(1, '#e0607a');
      g.fillStyle = sky; g.fillRect(0, 0, W, hz + 2);

      // stars
      let seed = 1337;
      const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      for (let i = 0; i < 130; i++) {
        const x = rnd() * W, y = rnd() * hz * 0.78, r = (0.5 + rnd() * 1.5) * this.DPR;
        g.globalAlpha = 0.25 + rnd() * 0.6 * (1 - y / hz);
        g.fillStyle = i % 7 === 0 ? '#ffe6b0' : '#cfe4ff';
        g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
      }
      g.globalAlpha = 1;

      // sun with retro bands
      const sx = W / 2, sy = hz * 0.86, R = Math.min(H * 0.155, W * 0.12);
      const halo = g.createRadialGradient(sx, sy, R * 0.4, sx, sy, R * 3.4);
      halo.addColorStop(0, 'rgba(255,150,120,0.42)');
      halo.addColorStop(0.5, 'rgba(255,110,150,0.14)');
      halo.addColorStop(1, 'rgba(255,110,150,0)');
      g.fillStyle = halo; g.fillRect(sx - R * 3.5, sy - R * 3.5, R * 7, R * 7);

      g.save();
      g.beginPath(); g.arc(sx, sy, R, 0, 7); g.clip();
      const sg = g.createLinearGradient(0, sy - R, 0, sy + R);
      sg.addColorStop(0, '#fff3b0'); sg.addColorStop(0.45, '#ffb45e'); sg.addColorStop(1, '#ff5d7a');
      g.fillStyle = sg; g.fillRect(sx - R, sy - R, R * 2, R * 2);
      // cut bands (sky colours approximated by translucent dark strokes)
      g.fillStyle = 'rgba(18,10,44,0.82)';
      const bands = [[0.18, 0.035], [0.34, 0.055], [0.52, 0.075], [0.70, 0.10], [0.86, 0.13]];
      for (const [p, h] of bands) g.fillRect(sx - R, sy - R + R * 2 * p, R * 2, R * 2 * h);
      g.restore();

      // ground base under the horizon
      const gg = g.createLinearGradient(0, hz, 0, H);
      gg.addColorStop(0, '#3b1a52');
      gg.addColorStop(0.16, '#180f32');
      gg.addColorStop(0.55, '#0a0c1d');
      gg.addColorStop(1, '#05060d');
      g.fillStyle = gg; g.fillRect(0, hz, W, H - hz);
      // horizon haze
      const hzG = g.createLinearGradient(0, hz - H * 0.035, 0, hz + H * 0.03);
      hzG.addColorStop(0, 'rgba(255,140,150,0)');
      hzG.addColorStop(0.5, 'rgba(255,170,150,0.42)');
      hzG.addColorStop(1, 'rgba(255,140,150,0)');
      g.fillStyle = hzG; g.fillRect(0, hz - H * 0.035, W, H * 0.065);
    }

    _ridge(offset, base, amp, freq, color, rim) {
      const ctx = this.ctx, W = this.W, H = this.H;
      const yAt = (x) => base - amp * H * (0.46 + 0.30 * Math.sin((x + offset) * freq + 1.3)
        + 0.17 * Math.sin((x + offset) * freq * 2.35 + 0.4)
        + 0.10 * Math.sin((x + offset) * freq * 0.57 + 2.1));
      const path = new Path2D();
      path.moveTo(0, H * 0.6);
      path.lineTo(0, base);
      for (let x = 0; x <= W + W / 48; x += W / 48) path.lineTo(Math.min(W, x), yAt(x));
      path.lineTo(W, H * 0.6);
      path.closePath();
      ctx.fillStyle = color; ctx.fill(path);
      if (rim) {
        ctx.save();
        ctx.strokeStyle = rim; ctx.lineWidth = Math.max(1, 1.3 * this.DPR); ctx.globalAlpha = 0.55;
        ctx.beginPath(); ctx.moveTo(0, yAt(0));
        for (let x = 0; x <= W + W / 48; x += W / 48) ctx.lineTo(Math.min(W, x), yAt(x));
        ctx.stroke(); ctx.restore();
      }
    }
    _drawRidges(scroll) {
      const W = this.W, H = this.H;
      this._ridge(scroll * W * 0.10 + 120, this.horizon + H * 0.005, 0.105, 5.2 / W, '#3b1f63', 'rgba(255,170,190,0.35)');
      this._ridge(scroll * W * 0.24 + 900, this.horizon + H * 0.02, 0.075, 8.4 / W, '#20123f', 'rgba(120,200,255,0.30)');
      // soft glow above horizon after ridges
      const ctx = this.ctx;
      const hzG = ctx.createLinearGradient(0, this.horizon - H * 0.03, 0, this.horizon + H * 0.03);
      hzG.addColorStop(0, 'rgba(255,140,160,0)');
      hzG.addColorStop(0.5, 'rgba(255,160,170,0.20)');
      hzG.addColorStop(1, 'rgba(255,140,160,0)');
      ctx.fillStyle = hzG; ctx.fillRect(0, this.horizon - H * 0.03, W, H * 0.06);
    }

    // ------------------------------------------------------------ projection
    proj(z, lane) {
      const k = (1 - z) / 0.96;
      const kk = Math.max(0.02, k);
      const s = Math.pow(kk, 1.8);
      const y = this.horizon + (this.playerY + this.H * 0.06 - this.horizon) * Math.pow(kk, 2.1);
      return { x: this.W / 2 + lane * this.laneW * s, y, s };
    }

    _drawTrack(WD) {
      const ctx = this.ctx, W = this.W, H = this.H, hz = this.horizon, DPR = this.DPR;
      const V = { x: W / 2, y: hz };
      const bl = this.proj(-0.06, -1.62), br = this.proj(-0.06, 1.62);

      // road surface
      const tg = ctx.createLinearGradient(0, hz, 0, H);
      tg.addColorStop(0, 'rgba(38,30,86,0.96)');
      tg.addColorStop(0.28, 'rgba(18,22,54,0.98)');
      tg.addColorStop(0.7, '#0b1022');
      tg.addColorStop(1, '#070a14');
      ctx.fillStyle = tg;
      ctx.beginPath(); ctx.moveTo(V.x, V.y); ctx.lineTo(br.x, br.y); ctx.lineTo(bl.x, bl.y); ctx.closePath(); ctx.fill();

      // soft inner glow near the vanishing point
      const pg = ctx.createLinearGradient(0, hz, 0, H * 0.7);
      pg.addColorStop(0, 'rgba(255,140,170,0.16)');
      pg.addColorStop(1, 'rgba(255,140,170,0)');
      ctx.fillStyle = pg;
      ctx.beginPath(); ctx.moveTo(V.x, V.y); ctx.lineTo(br.x, br.y); ctx.lineTo(bl.x, bl.y); ctx.closePath(); ctx.fill();

      // lane dashes flowing toward the camera
      ctx.save();
      ctx.lineCap = 'round';
      for (const lane of [-0.5, 0.5]) {
        for (let i = 0; i < 12; i++) {
          const z = odd(i / 12 - WD.scroll * 0.85 + 1);
          const z2 = Math.min(1, z + 0.055);
          if (z2 - z < 0.01) continue;
          const a = this.proj(z, lane), b = this.proj(z2, lane);
          const s = (a.s + b.s) / 2;
          ctx.globalAlpha = clamp(s * 1.1, 0, 0.75);
          ctx.strokeStyle = '#d7e8ff';
          ctx.lineWidth = Math.max(1.2 * DPR, this.laneW * 0.012 * s);
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        }
      }
      ctx.restore();

      // glowing rails
      for (const [lane, color] of [[-1.5, PAL.pink], [1.5, PAL.cyan]]) {
        const p = this.proj(-0.06, lane);
        const grad = ctx.createLinearGradient(0, hz, 0, H);
        grad.addColorStop(0, rgba(color, 0));
        grad.addColorStop(0.35, rgba(color, 0.55));
        grad.addColorStop(1, rgba(color, 0.95));
        ctx.save();
        ctx.lineCap = 'round';
        ctx.strokeStyle = grad;
        ctx.globalAlpha = 0.22; ctx.lineWidth = this.laneW * 0.07;
        ctx.beginPath(); ctx.moveTo(V.x, V.y); ctx.lineTo(p.x, p.y); ctx.stroke();
        ctx.globalAlpha = 1; ctx.lineWidth = Math.max(2 * DPR, this.laneW * 0.012);
        ctx.beginPath(); ctx.moveTo(V.x, V.y); ctx.lineTo(p.x, p.y); ctx.stroke();
        ctx.restore();
      }

      // side pylons give speed + depth
      for (const side of [-1, 1]) {
        const color = side < 0 ? PAL.pink : PAL.cyan;
        for (let i = 0; i < 7; i++) {
          const z = 0.015 + odd(i / 7 - WD.scroll * 0.62 + 1) * 0.90;
          const p = this.proj(z, side * 1.84);
          if (p.s < 0.03) continue;
          const h = H * 0.16 * p.s;
          ctx.save();
          ctx.strokeStyle = rgba(color, 0.55);
          ctx.lineWidth = Math.max(1, this.laneW * 0.016 * p.s);
          ctx.lineCap = 'round';
          ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x, p.y - h); ctx.stroke();
          ctx.restore();
          this.glow(p.x, p.y - h, h * 0.75 + 4, color, 0.55);
          ctx.fillStyle = '#ffffff';
          ctx.beginPath(); ctx.arc(p.x, p.y - h, Math.max(1.2, h * 0.055), 0, 7); ctx.fill();
        }
      }
    }

    // ------------------------------------------------------------ entities
    _drawEntities(g) {
      const WD = g.WD, ctx = this.ctx, L = this.laneW, DPR = this.DPR, t = this._t;
      const list = WD.entities.slice().sort((a, b) => b.z - a.z);
      for (const e of list) {
        if (e.z < -0.055 || e.z > 1.02) continue;
        const p = this.proj(e.z, e.lane);
        const w = L * p.s;
        if (w < 3) continue;
        const fade = Math.min(1, (1.04 - e.z) / 0.20) * clamp((e.z + 0.055) / 0.055, 0, 1);
        if (fade <= 0.01) continue;
        ctx.save();
        ctx.globalAlpha = fade;
        // shadow
        ctx.fillStyle = 'rgba(0,0,0,0.42)';
        ctx.beginPath(); ctx.ellipse(p.x, p.y + w * 0.02, w * 0.42, w * 0.10, 0, 0, 7); ctx.fill();

        if (e.type === 'hurdle') {
          const bw = w * 0.92, bh = w * 0.115, top = p.y - w * 0.32;
          this.glow(p.x, top, w * 0.75, PAL.amber, 0.20 * p.s);
          // legs
          ctx.strokeStyle = 'rgba(255,167,86,0.8)';
          ctx.lineWidth = Math.max(1.5, w * 0.055); ctx.lineCap = 'round';
          for (const s of [-1, 1]) { ctx.beginPath(); ctx.moveTo(p.x + s * w * 0.36, p.y); ctx.lineTo(p.x + s * w * 0.36, top + bh); ctx.stroke(); }
          // beam
          const grad = ctx.createLinearGradient(0, top, 0, top + bh);
          grad.addColorStop(0, '#ffe0a8'); grad.addColorStop(0.5, '#ffb347'); grad.addColorStop(1, '#ff8a2b');
          ctx.fillStyle = grad;
          rrPath(ctx, p.x - bw / 2, top, bw, bh, bh * 0.42); ctx.fill();
          ctx.fillStyle = 'rgba(24,12,4,0.38)';
          for (const s of [-0.24, 0.02, 0.28]) { rrPath(ctx, p.x + s * bw - bw * 0.045, top + bh * 0.12, bw * 0.09, bh * 0.76, bw * 0.02); ctx.fill(); }
        } else if (e.type === 'bar') {
          const bw = w * 1.02, bh = w * 0.105, top = p.y - w * 0.46;
          this.glow(p.x, top + bh, w * 0.85, PAL.pink, 0.24 * p.s);
          // slim posts
          ctx.strokeStyle = 'rgba(255,93,122,0.55)';
          ctx.lineWidth = Math.max(1.5, w * 0.035); ctx.lineCap = 'round';
          for (const s of [-1, 1]) { ctx.beginPath(); ctx.moveTo(p.x + s * w * 0.48, p.y); ctx.lineTo(p.x + s * w * 0.48, top - w * 0.05); ctx.stroke(); }
          ctx.fillStyle = rgba(PAL.pink, 0.85);
          for (const s of [-1, 1]) { ctx.beginPath(); ctx.arc(p.x + s * w * 0.48, top - w * 0.06, Math.max(1.2, w * 0.028), 0, 7); ctx.fill(); }
          // overhead beam with hazard stripes
          const grad = ctx.createLinearGradient(0, top, 0, top + bh);
          grad.addColorStop(0, '#ff9db2'); grad.addColorStop(0.55, '#ff5d7a'); grad.addColorStop(1, '#c81e4a');
          ctx.fillStyle = grad;
          rrPath(ctx, p.x - bw / 2, top, bw, bh, bh * 0.35); ctx.fill();
          ctx.save();
          rrPath(ctx, p.x - bw / 2, top, bw, bh, bh * 0.35); ctx.clip();
          ctx.strokeStyle = 'rgba(20,8,18,0.42)'; ctx.lineWidth = Math.max(1.5, bh * 0.22);
          for (let sx = -bw / 2 - bh; sx < bw / 2 + bh; sx += bh * 1.25) {
            ctx.beginPath(); ctx.moveTo(p.x + sx, top + bh); ctx.lineTo(p.x + sx + bh * 0.8, top); ctx.stroke();
          }
          ctx.restore();
        } else if (e.type === 'orb') {
          const cy = p.y - w * 0.40, r = w * 0.155 * (1 + 0.07 * Math.sin(t * 5 + (e.wob || 0)));
          this.glow(p.x, cy, r * 4.2, PAL.cyan, 0.50 * p.s);
          ctx.strokeStyle = 'rgba(255,255,255,0.65)'; ctx.lineWidth = Math.max(1.4, r * 0.20); ctx.lineCap = 'round';
          ctx.beginPath(); ctx.arc(p.x, cy, r * 1.45, t * 1.8 + (e.wob || 0), t * 1.8 + (e.wob || 0) + 1.15); ctx.stroke();
          ctx.strokeStyle = PAL.cyan; ctx.lineWidth = Math.max(2, r * 0.34);
          ctx.beginPath(); ctx.arc(p.x, cy, r, 0, 7); ctx.stroke();
          const cg = ctx.createRadialGradient(p.x - r * 0.25, cy - r * 0.25, r * 0.05, p.x, cy, r * 0.72);
          cg.addColorStop(0, '#ffffff'); cg.addColorStop(0.55, '#8fe9ff'); cg.addColorStop(1, '#22d3ee');
          ctx.fillStyle = cg; ctx.beginPath(); ctx.arc(p.x, cy, r * 0.66, 0, 7); ctx.fill();
        } else if (e.type === 'coin') {
          const cy = p.y - w * 0.22, r = w * 0.088;
          const spin = 0.28 + 0.72 * Math.abs(Math.cos(t * 3.2 + (e.z || 0) * 16 + (e.wob || 0)));
          this.glow(p.x, cy, r * 3.4, PAL.gold, 0.38 * p.s);
          ctx.fillStyle = '#ffd447';
          ctx.beginPath(); ctx.ellipse(p.x, cy, r * spin, r, 0, 0, 7); ctx.fill();
          ctx.strokeStyle = 'rgba(120,70,0,0.45)'; ctx.lineWidth = Math.max(1, r * 0.16);
          ctx.beginPath(); ctx.ellipse(p.x, cy, r * spin * 0.62, r * 0.62, 0, 0, 7); ctx.stroke();
          if (spin > 0.45) { ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.beginPath(); ctx.ellipse(p.x - r * spin * 0.3, cy - r * 0.35, r * 0.16, r * 0.25, -0.5, 0, 7); ctx.fill(); }
        }
        ctx.restore();
      }
    }

    // ------------------------------------------------------------ runners
    _limb(pts, color, width) {
      const ctx = this.ctx;
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(pts[0], pts[1]);
      for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
      ctx.stroke();
    }

    _drawRunners(g) {
      const groups = new Map();
      for (const p of g.players.values()) {
        if (!p.online) continue;
        const key = Math.round(p.laneF);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(p);
      }
      for (const [, group] of groups) {
        group.forEach((p, i) => {
          const off = group.length > 1 ? (i - (group.length - 1) / 2) * 0.24 : 0;
          this._drawRunner(g, p, off);
        });
      }
    }

    _drawRunner(g, p, laneOff) {
      const ctx = this.ctx, W = this.W, L = this.laneW, DPR = this.DPR;
      const x = W / 2 + (p.laneF + laneOff) * L;
      const gy = this.playerY, u = L * 0.108;
      const duck = p.duck || 0, air = Math.max(0, p.air || 0), airK = Math.min(1, air / 0.42);

      // ground shadow + colour pool
      ctx.save();
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.beginPath(); ctx.ellipse(x, gy + u * 0.10, u * (1.15 - 0.25 * duck - 0.35 * airK), u * 0.9 * 0.30, 0, 0, 7); ctx.fill();
      ctx.restore();
      this.glow(x, gy, u * 4.0, p.color, 0.26 + 0.15 * airK);

      const lift = airK > 0 ? Math.sin(airK * Math.PI) * 1.95 * u : 0;
      ctx.save();
      ctx.translate(x, gy - lift);
      ctx.rotate(clamp(p.x || 0, -1, 1) * 0.065);
      if (p.invuln > 0 && Math.floor(this._t * 12) % 2 === 0) ctx.globalAlpha = 0.42;
      if (!p.present) ctx.globalAlpha *= 0.62;

      const ph = p.present ? p.runPhase : 0.4;
      const bob = air > 0 ? 0 : Math.abs(Math.sin(ph)) * 0.10 * u * (1 - duck * 0.5);
      ctx.translate(0, -bob);

      const hipY = -u * (1.95 - 0.85 * duck);
      const shY = -u * (3.55 - 1.80 * duck);
      const headR = u * 0.50;
      const headX = u * (0.14 + 0.22 * duck);
      const headY = shY - headR * 1.12;
      const lw = Math.max(2 * DPR, u * 0.34);
      const main = p.color, limbC = shade(main, -0.16), limbC2 = shade(main, 0.10);
      const sy = shY + u * 0.35;

      const drawArm = (q, col) => {
        const s = Math.sin(q);
        const ex = u * (0.28 + 0.24 * s) + u * 0.14 * duck;
        const ey = sy + u * 0.80;
        const hx = ex + u * (0.14 + 0.60 * s);
        const hy = ey + u * (0.60 - 0.26 * Math.abs(s)) * (1 - duck * 0.3);
        this._limb([0, sy, ex, ey, hx, hy], col, lw * 0.84);
      };
      const drawLeg = (q, col) => {
        let kx, ky, fx, fy;
        if (air > 0.04) {
          const dir = q === ph + Math.PI ? -1 : 1;
          kx = dir * u * 0.78 + u * 0.18; ky = hipY + u * 0.50;
          fx = dir * u * 0.34 + u * 0.30; fy = hipY + u * 1.22;
        } else {
          const s = Math.sin(q), c = Math.cos(q);
          fx = s * u * 1.06 + u * 0.10;
          fy = -Math.max(0, c) * u * 0.52;
          kx = fx * 0.5 + u * (0.38 + 0.30 * Math.max(0, c) + 0.25 * duck);
          ky = (hipY + fy) / 2 - u * 0.04;
        }
        this._limb([0, hipY, kx, ky, fx, fy], col, lw);
        ctx.fillStyle = '#f6fbff';
        ctx.beginPath(); ctx.ellipse(fx + u * 0.08, fy, u * 0.27, u * 0.15, 0, 0, 7); ctx.fill();
      };

      drawArm(ph + Math.PI, shade(main, -0.30));   // rear arm
      drawLeg(ph + Math.PI, shade(main, -0.34));   // back leg

      // torso
      ctx.strokeStyle = main; ctx.lineWidth = u * 1.04; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(0, hipY); ctx.lineTo(0, shY); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.88)'; ctx.lineWidth = u * 0.17;
      const bandY = shY + (hipY - shY) * 0.36;
      ctx.beginPath(); ctx.moveTo(-u * 0.28, bandY); ctx.lineTo(u * 0.28, bandY); ctx.stroke();

      drawLeg(ph, limbC);                           // front leg

      // head + visor
      ctx.fillStyle = main;
      ctx.beginPath(); ctx.arc(headX, headY, headR, 0, 7); ctx.fill();
      ctx.save();
      ctx.beginPath(); ctx.arc(headX, headY, headR, 0, 7); ctx.clip();
      ctx.fillStyle = '#0a1322';
      rrPath(ctx, headX - headR * 0.15, headY - headR * 0.34, headR * 1.35, headR * 0.62, headR * 0.28); ctx.fill();
      ctx.fillStyle = '#eafcff';
      ctx.beginPath(); ctx.arc(headX + headR * 0.72, headY - headR * 0.03, headR * 0.16, 0, 7); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.20)';
      ctx.beginPath(); ctx.arc(headX - headR * 0.25, headY - headR * 0.45, headR * 0.45, 0, 7); ctx.fill();
      ctx.restore();

      // front arm or punch
      if (p.punchT > 0) {
        const px = u * 1.98, py = sy - u * 0.26;
        ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = u * 0.12; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(u * 0.9, py - u * 0.12); ctx.lineTo(px + u * 1.5, py - u * 0.42); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(u * 1.0, py + u * 0.22); ctx.lineTo(px + u * 1.15, py + u * 0.18); ctx.stroke();
        this._limb([0, sy, u * 0.95, sy - u * 0.10, px, py], limbC2, lw);
        this.glow(px, py, u * 1.7, PAL.cyan, 0.8);
        ctx.fillStyle = '#eafcff'; ctx.beginPath(); ctx.arc(px, py, u * 0.40, 0, 7); ctx.fill();
        ctx.strokeStyle = PAL.cyan; ctx.lineWidth = Math.max(2, u * 0.13);
        ctx.beginPath(); ctx.arc(px, py, u * 0.48, 0, 7); ctx.stroke();
      } else {
        drawArm(ph, limbC2);
      }
      ctx.restore();

      // name pill
      if (g.WD.state === 'run' || g.WD.state === 'count') {
        const ny = gy - lift - u * (duck ? 4.35 : 5.45);
        this._font(u * 0.78, 700, 0);
        const tw = ctx.measureText(p.name).width;
        const pw = tw + u * 1.55, phh = u * 1.55, pxx = x - pw / 2, pyy = ny - phh / 2;
        ctx.fillStyle = 'rgba(6,11,22,0.78)';
        rrPath(ctx, pxx, pyy, pw, phh, phh / 2); ctx.fill();
        ctx.strokeStyle = rgba(p.color, 0.65); ctx.lineWidth = Math.max(1, u * 0.12);
        rrPath(ctx, pxx, pyy, pw, phh, phh / 2); ctx.stroke();
        ctx.fillStyle = p.color;
        ctx.beginPath(); ctx.arc(pxx + u * 0.72, ny, u * 0.25, 0, 7); ctx.fill();
        ctx.fillStyle = '#f2f8ff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(p.name, pxx + u * 1.12, ny + u * 0.03);
      }
    }

    // ------------------------------------------------------------ fx
    _drawParticles(g) {
      const ctx = this.ctx, DPR = this.DPR;
      for (const pt of g.WD.particles) {
        const a = clamp(pt.life / pt.max, 0, 1);
        ctx.save();
        if (pt.ring) {
          ctx.globalAlpha = a * 0.85; ctx.strokeStyle = pt.color; ctx.lineWidth = Math.max(2, 3 * DPR);
          ctx.beginPath(); ctx.arc(pt.x, pt.y, pt.r, 0, 7); ctx.stroke();
        } else {
          ctx.globalAlpha = a; ctx.fillStyle = pt.color;
          ctx.beginPath(); ctx.arc(pt.x, pt.y, Math.max(1.5, (pt.size || 2) * DPR), 0, 7); ctx.fill();
        }
        ctx.restore();
      }
    }
    _drawPopups(g) {
      const ctx = this.ctx, u = this.u;
      for (const q of g.WD.popups) {
        const k = clamp(q.life / q.max, 0, 1);
        const rise = (1 - k) * u * 4.2;
        ctx.save();
        ctx.globalAlpha = Math.min(1, k * 2.2);
        this._font((q.size || 2.4) * u, 800, 0);
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.lineWidth = Math.max(2, u * 0.38); ctx.strokeStyle = 'rgba(4,7,14,0.78)';
        ctx.strokeText(q.text, q.x, q.y - rise);
        ctx.fillStyle = q.color || PAL.ink;
        ctx.fillText(q.text, q.x, q.y - rise);
        ctx.restore();
      }
    }
    _drawConfetti(g) {
      const ctx = this.ctx, H = this.H;
      for (const c of g.WD.confetti) {
        ctx.save();
        ctx.translate(c.x, c.y); ctx.rotate(c.rot);
        ctx.globalAlpha = clamp((H + 40 - c.y) / (H * 0.25), 0, 1) * 0.9;
        ctx.fillStyle = c.color;
        ctx.fillRect(-c.w / 2, -c.h / 2, c.w, c.h);
        ctx.restore();
      }
    }

    // ------------------------------------------------------------ HUD
    _panel(x, y, w, h, r, fill, stroke) {
      const ctx = this.ctx;
      rrPath(ctx, x, y, w, h, r == null ? this.u * 2.2 : r);
      ctx.fillStyle = fill || 'rgba(8,14,26,0.68)'; ctx.fill();
      if (stroke !== false) {
        ctx.strokeStyle = stroke || 'rgba(255,255,255,0.10)';
        ctx.lineWidth = Math.max(1, this.DPR * 1.2); ctx.stroke();
      }
    }
    _netLine(g, x, y, align) {
      const WD = g.WD, ctx = this.ctx, u = this.u, bits = [];
      if (WD.netPath === 'lan') bits.push('LAN DIRECT ✓');
      else if (WD.netPath === 'internet') bits.push('via internet');
      if (WD.lat != null) bits.push(Math.round(WD.lat) + ' ms');
      if (WD.camFps) bits.push('cam ' + WD.camFps + ' fps');
      if (!bits.length) return;
      this._font(u * 1.45, 600, u * 0.06);
      ctx.textAlign = align || 'right'; ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = WD.netPath === 'lan' ? rgba(PAL.green, 0.92) : rgba(PAL.dim, 0.95);
      ctx.fillText(bits.join('  ·  '), x, y);
    }
    _drawBrand() {
      const ctx = this.ctx, u = this.u, x = u * 3, y = u * 2.8, s = u * 4.4;
      const grad = ctx.createLinearGradient(x, y, x + s, y + s);
      grad.addColorStop(0, PAL.cyan); grad.addColorStop(1, PAL.green);
      ctx.fillStyle = grad; rrPath(ctx, x, y, s, s, s * 0.30); ctx.fill();
      ctx.strokeStyle = '#06121a'; ctx.lineWidth = Math.max(2, s * 0.16); ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(x + s * 0.28, y + s * 0.72); ctx.lineTo(x + s * 0.52, y + s * 0.28); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x + s * 0.52, y + s * 0.72); ctx.lineTo(x + s * 0.76, y + s * 0.28); ctx.stroke();
      this._font(u * 2.9, 800, u * 0.34);
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillStyle = PAL.ink;
      ctx.fillText('TRAIL', x + s + u * 1.4, y + s * 0.54);
    }
    _heart(cx, cy, s, filled, color) {
      const ctx = this.ctx;
      heartPath(ctx, cx, cy, s);
      if (filled) {
        this.glow(cx, cy, s * 2.4, color, 0.35);
        ctx.fillStyle = color; ctx.fill();
      } else {
        ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.lineWidth = Math.max(1.2, s * 0.22); ctx.stroke();
      }
    }

    _drawHUD(g) {
      const WD = g.WD, ctx = this.ctx, W = this.W, H = this.H, u = this.u;
      ctx.save();
      ctx.textBaseline = 'alphabetic';
      this._drawBrand();

      if (WD.party) {
        // ---- timer card (top centre)
        const tw = u * 34, tx = W / 2 - tw / 2, ty = u * 2.6, th = u * 13;
        this._panel(tx, ty, tw, th, u * 2.4);
        const endless = !isFinite(WD.roundLen) || WD.roundLen <= 0;
        const left = Math.max(0, WD.timeLeft);
        const urgent = !endless && left <= 10;
        this._font(u * 1.3, 700, u * 0.16);
        ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = rgba(PAL.dim, 0.95);
        ctx.fillText(WD.state === 'count' ? 'ROUND STARTS IN' : (endless ? 'ENDLESS ROUND' : 'TIME LEFT'), W / 2, ty + u * 3.2);
        let timeTxt;
        if (endless) timeTxt = '∞';
        else { const secs = Math.ceil(left); timeTxt = Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0'); }
        this._font(u * 6.4, 800, u * 0.05);
        ctx.fillStyle = urgent && Math.floor(this._t * 4) % 2 === 0 ? '#ffd0d8' : (urgent ? PAL.pink : PAL.ink);
        ctx.fillText(timeTxt, W / 2, ty + u * 9.2);
        if (!endless) {
          const bw = tw - u * 6, bx = tx + u * 3, by = ty + th - u * 2.1, bh = u * 0.85;
          rrPath(ctx, bx, by, bw, bh, bh / 2); ctx.fillStyle = 'rgba(255,255,255,0.10)'; ctx.fill();
          const frac = clamp(1 - left / Math.max(0.001, WD.roundLen), 0, 1);
          if (frac > 0.004) {
            const bg = ctx.createLinearGradient(bx, 0, bx + bw, 0);
            bg.addColorStop(0, PAL.cyan); bg.addColorStop(1, urgent ? PAL.pink : PAL.green);
            rrPath(ctx, bx, by, Math.max(bh, bw * frac), bh, bh / 2); ctx.fillStyle = bg; ctx.fill();
          }
        }

        // ---- leaderboard (top right)
        const stand = [...g.players.values()].sort((a, b) => b.kcal - a.kcal || b.score - a.score).slice(0, 8);
        const rows = Math.max(1, stand.length);
        const rowH = rows > 6 ? u * 4.55 : rows > 4 ? u * 5.05 : u * 5.6;
        const lw = u * 37, lx = W - u * 3 - lw, ly = u * 3, headH = u * 3.6;
        const lh = headH + rows * rowH + u * 1.2;
        this._panel(lx, ly, lw, lh, u * 2.4);
        this._font(u * 1.3, 700, u * 0.16);
        ctx.textAlign = 'left'; ctx.fillStyle = rgba(PAL.dim, 0.95);
        ctx.fillText('LEADERS', lx + u * 3, ly + u * 2.6);
        ctx.textAlign = 'right';
        ctx.fillText('KCAL', lx + lw - u * 3, ly + u * 2.6);
        stand.forEach((p, i) => {
          const ry = ly + headH + i * rowH, cy = ry + rowH / 2;
          if (i === 0) {
            rrPath(ctx, lx + u * 1.4, ry + u * 0.15, lw - u * 2.8, rowH - u * 0.3, u * 1.4);
            ctx.fillStyle = rgba(p.color, 0.13); ctx.fill();
            ctx.strokeStyle = rgba(p.color, 0.32); ctx.lineWidth = Math.max(1, u * 0.10); ctx.stroke();
          }
          const medal = i === 0 ? PAL.gold : i === 1 ? PAL.silver : i === 2 ? PAL.bronze : 'rgba(255,255,255,0.10)';
          ctx.fillStyle = i < 3 ? medal : 'rgba(255,255,255,0.10)';
          ctx.beginPath(); ctx.arc(lx + u * 4.0, cy, u * 1.32, 0, 7); ctx.fill();
          this._font(u * 1.45, 800, 0);
          ctx.fillStyle = i < 3 ? '#1a1305' : PAL.dim;
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText(String(i + 1), lx + u * 4.0, cy + u * 0.06);
          ctx.fillStyle = p.color;
          ctx.beginPath(); ctx.arc(lx + u * 7.0, cy, u * 0.55, 0, 7); ctx.fill();
          this._font(u * 2.05, 700, 0);
          ctx.textAlign = 'left'; ctx.fillStyle = p.online ? PAL.ink : rgba(PAL.ink, 0.42);
          ctx.fillText(this._fit(p.name, u * 11.6), lx + u * 8.4, cy + u * 0.08);
          this._font(u * 1.45, 600, 0);
          ctx.textAlign = 'right'; ctx.fillStyle = rgba(PAL.dim, 0.85);
          ctx.fillText(String(p.score), lx + lw - u * 13.4, cy + u * 0.62);
          this._font(u * 2.2, 800, 0);
          ctx.fillStyle = p.online ? PAL.ink : rgba(PAL.ink, 0.42);
          ctx.fillText(String(Math.round(p.kcal)), lx + lw - u * 3.2, cy + u * 0.12);
          ctx.textBaseline = 'alphabetic';
        });
        this._netLine(g, W - u * 3, ly + lh + u * 3.0, 'right');
      } else {
        // ---- solo: score card, hearts, signal strip
        const stand = [...g.players.values()].sort((a, b) => b.kcal - a.kcal || b.score - a.score);
        const solo = g.onlinePlayers[0] || stand[0] || null;
        const sx = u * 3, sy = u * 11.2, sw = u * 31, sh = u * 12.2;
        this._panel(sx, sy, sw, sh, u * 2.4);
        this._font(u * 1.35, 700, u * 0.16);
        ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = rgba(PAL.dim, 0.95);
        ctx.fillText('SCORE', sx + u * 3, sy + u * 3.3);
        this._font(u * 7.2, 800, 0);
        ctx.fillStyle = PAL.ink;
        ctx.fillText(String(solo ? solo.score : 0).padStart(5, '0'), sx + u * 2.8, sy + u * 10.6);
        if (solo && solo.combo > 1) {
          this._font(u * 2.8, 800, 0);
          ctx.textAlign = 'right'; ctx.fillStyle = PAL.green;
          ctx.fillText('×' + (1 + Math.min(solo.combo, 20) * 0.1).toFixed(1), sx + sw - u * 3, sy + u * 6.2);
          this._font(u * 1.25, 700, u * 0.16);
          ctx.fillStyle = rgba(PAL.dim, 0.95);
          ctx.fillText('COMBO', sx + sw - u * 3, sy + u * 8.4);
        }

        const maxH = WD.heartsMax || 3, hearts = solo ? Math.max(0, solo.hearts) : maxH;
        const showN = maxH > 5;
        const hw = showN ? u * 19 : u * (6.4 + maxH * 3.5), hh = u * 8.8, hx = W - u * 3 - hw, hy = u * 3;
        this._panel(hx, hy, hw, hh, u * 2.4);
        this._font(u * 1.3, 700, u * 0.16);
        ctx.textAlign = 'left'; ctx.fillStyle = rgba(PAL.dim, 0.95);
        ctx.fillText('LIVES', hx + u * 3, hy + u * 2.9);
        if (showN) {
          this._heart(hx + u * 5.2, hy + u * 5.9, u * 1.55, true, PAL.pink);
          this._font(u * 3.1, 800, 0);
          ctx.textAlign = 'left'; ctx.fillStyle = PAL.ink;
          ctx.fillText('× ' + hearts, hx + u * 8.2, hy + u * 7.1);
        } else {
          for (let i = 0; i < maxH; i++) this._heart(hx + u * 4.9 + i * u * 3.35, hy + u * 6.05, u * 1.42, i < hearts, PAL.pink);
        }
        this._netLine(g, W - u * 3, hy + hh + u * 3.0, 'right');

        if (solo) {
          const stats = [['SQUAT', solo.reps.sq, PAL.green], ['JUMP', solo.reps.jp, PAL.cyan], ['STEP', solo.reps.st, PAL.gold], ['PUNCH', solo.reps.pc, PAL.violet]];
          const px0 = u * 3, py0 = H - u * 8.6, pw = u * 17.2, phh = u * 5.6;
          stats.forEach(([lab, val, col], i) => {
            const px = px0 + i * (pw + u * 1.3);
            this._panel(px, py0, pw, phh, u * 1.6);
            this._font(u * 2.3, 800, 0);
            ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = col;
            ctx.fillText(String(val), px + u * 2.2, py0 + u * 3.75);
            this._font(u * 1.15, 700, u * 0.14);
            ctx.textAlign = 'right'; ctx.fillStyle = rgba(PAL.dim, 0.95);
            ctx.fillText(lab, px + pw - u * 2.1, py0 + u * 3.55);
          });
        }
      }
      ctx.restore();
    }

    // ------------------------------------------------------------ screens
    _centerPanel(g, title, sub, accent) {
      const ctx = this.ctx, u = this.u, W = this.W, H = this.H;
      ctx.save();
      const bw = Math.min(W * 0.76, u * 108), bh = u * 20, bx = W / 2 - bw / 2, by = H * 0.44 - bh / 2;
      this._panel(bx, by, bw, bh, u * 3.2, 'rgba(6,11,22,0.84)', 'rgba(255,255,255,0.12)');
      this._font(u * 4.0, 800, u * 0.10);
      ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = accent || PAL.ink;
      ctx.fillText(title, W / 2, by + u * 8.6);
      if (sub) {
        this._font(u * 1.85, 600, 0);
        ctx.fillStyle = rgba(PAL.dim, 0.96);
        ctx.fillText(this._fit(sub, bw - u * 8), W / 2, by + u * 13.6);
      }
      ctx.restore();
    }

    _drawCountdown(g) {
      const WD = g.WD, ctx = this.ctx, W = this.W, H = this.H, u = this.u;
      const cx = W / 2, cy = H * 0.48, R = u * 15;
      ctx.save();
      ctx.fillStyle = 'rgba(4,7,14,0.46)'; ctx.fillRect(0, 0, W, H);
      this.glow(cx, cy, u * 42, PAL.cyan, 0.10);
      ctx.lineWidth = u * 0.85; ctx.strokeStyle = 'rgba(255,255,255,0.10)';
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
      const frac = clamp(1 - WD.countT, 0.02, 1);
      ctx.strokeStyle = PAL.green; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(cx, cy, R, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac); ctx.stroke();
      this.glow(cx, cy, R * 2.1, PAL.green, 0.13);
      this._font(u * 1.7, 700, u * 0.30);
      ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = rgba(PAL.ink, 0.88);
      ctx.fillText(WD.party ? 'ROUND STARTS IN' : 'GET READY', cx, cy - R - u * 3.4);
      const n = Math.max(1, WD.countN | 0);
      const pop = 1 + 0.10 * (1 - clamp(WD.countT * 2.2, 0, 1));
      this._font(u * 21 * pop, 800, 0);
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineWidth = u * 1.2; ctx.strokeStyle = 'rgba(4,7,14,0.5)';
      ctx.strokeText(String(n), cx, cy + u * 0.9);
      ctx.fillStyle = PAL.ink; ctx.fillText(String(n), cx, cy + u * 0.9);
      ctx.textBaseline = 'alphabetic';
      this._font(u * 1.95, 600, 0);
      ctx.fillStyle = rgba(PAL.dim, 0.96);
      ctx.fillText('full body in frame · stand ~2 m back', cx, cy + R + u * 4.6);
      ctx.restore();
    }

    _drawGo(g) {
      const WD = g.WD, ctx = this.ctx, W = this.W, H = this.H, u = this.u;
      if (!(WD.goT > 0)) return;
      const k = clamp(WD.goT, 0, 1);
      ctx.save();
      ctx.globalAlpha = Math.min(1, k * 1.6);
      this._font(u * (21 + (1 - k) * 4), 800, u * 0.18);
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      this.glow(W / 2, H * 0.47, u * 26, PAL.green, 0.24 * k);
      ctx.lineWidth = u * 1.3; ctx.strokeStyle = 'rgba(4,7,14,0.55)';
      ctx.strokeText('GO!', W / 2, H * 0.47);
      ctx.fillStyle = PAL.green; ctx.fillText('GO!', W / 2, H * 0.47);
      ctx.restore();
    }

    _drawRunStatus(g) {
      const WD = g.WD, on = g.onlinePlayers;
      if (!on.length) { this._centerPanel(g, 'WAITING FOR PHONES', 'the round is paused while the link reconnects…', PAL.cyan); return; }
      if (WD.party) return;
      const solo = on[0];
      if (!solo) return;
      if (solo.lastPoseAt === 0) {
        this._centerPanel(g, 'WAITING FOR TRACKER', 'keep the phone app open — it is starting the camera + pose model', PAL.cyan);
      } else if (solo.present === 0) {
        const outFor = solo.outSince ? performance.now() - solo.outSince : 0;
        if (outFor > 550) this._centerPanel(g, 'STEP INTO FRAME', 'stand ~2 m back so your whole body is visible to the phone', PAL.amber);
      }
    }

    _drawOver(g) {
      const WD = g.WD, ctx = this.ctx, W = this.W, H = this.H, u = this.u;
      const final = WD.final || [], party = WD.party, cx = W / 2;
      ctx.save();
      const bg = ctx.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, 'rgba(6,9,22,0.90)'); bg.addColorStop(0.5, 'rgba(6,9,22,0.84)'); bg.addColorStop(1, 'rgba(4,6,14,0.94)');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
      this.glow(cx, H * 0.25, W * 0.55, party && final[0] ? final[0].color : PAL.green, 0.12);

      ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      this._font(u * 1.6, 700, u * 0.34);
      ctx.fillStyle = PAL.green;
      ctx.fillText(party ? 'ROUND COMPLETE' : 'RUN COMPLETE', cx, H * 0.085);
      this._font(u * 6.2, 800, u * 0.06);
      ctx.fillStyle = PAL.ink;
      ctx.fillText(party ? 'ROUND OVER' : 'GAME OVER', cx, H * 0.165);

      if (party) {
        const win = final[0];
        if (win) {
          this._font(u * 1.5, 700, u * 0.26);
          ctx.fillStyle = rgba(PAL.dim, 0.95);
          ctx.fillText('WINNER', cx, H * 0.245);
          this._font(u * 7.0, 800, u * 0.04);
          ctx.fillStyle = win.color;
          ctx.fillText(this._fit(String(win.name).toUpperCase(), W * 0.7), cx, H * 0.325);
          this._font(u * 4.4, 800, 0);
          ctx.fillStyle = PAL.ink;
          ctx.fillText(Math.round(win.kcal) + ' kcal', cx, H * 0.412);
        }
        const n = Math.min(final.length, 8);
        const rowH = n > 6 ? u * 4.3 : n > 4 ? u * 4.8 : u * 5.3;
        const bw = Math.min(W * 0.74, u * 132), bx = cx - bw / 2;
        const by = H * 0.452, bh = u * 2.0 + Math.max(1, n) * rowH;
        this._panel(bx, by, bw, bh, u * 2.6, 'rgba(8,14,26,0.86)', 'rgba(255,255,255,0.09)');
        if (!n) {
          this._font(u * 2.3, 600, 0); ctx.textAlign = 'center'; ctx.fillStyle = rgba(PAL.dim, 0.95);
          ctx.fillText('no players on the grid', cx, by + bh / 2 + u * 0.8);
        }
        final.slice(0, 8).forEach((p, i) => {
          const ry = by + u * 1.0 + i * rowH, cy = ry + rowH / 2;
          if (i === 0) {
            rrPath(ctx, bx + u * 1.6, ry + u * 0.15, bw - u * 3.2, rowH - u * 0.3, u * 1.5);
            ctx.fillStyle = rgba(p.color, 0.13); ctx.fill();
            ctx.strokeStyle = rgba(p.color, 0.35); ctx.lineWidth = Math.max(1, u * 0.11); ctx.stroke();
          }
          const medal = i === 0 ? PAL.gold : i === 1 ? PAL.silver : i === 2 ? PAL.bronze : 'rgba(255,255,255,0.12)';
          ctx.fillStyle = medal;
          ctx.beginPath(); ctx.arc(bx + u * 5.2, cy, u * 1.52, 0, 7); ctx.fill();
          this._font(u * 1.7, 800, 0); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillStyle = i < 3 ? '#1a1305' : PAL.dim;
          ctx.fillText(String(i + 1), bx + u * 5.2, cy + u * 0.07);
          ctx.fillStyle = p.color;
          ctx.beginPath(); ctx.arc(bx + u * 9.0, cy, u * 0.62, 0, 7); ctx.fill();
          this._font(u * 2.35, 700, 0); ctx.textAlign = 'left'; ctx.fillStyle = PAL.ink;
          ctx.fillText(this._fit(p.name, bw * 0.42), bx + u * 10.8, cy + u * 0.09);
          this._font(u * 1.85, 600, 0); ctx.textAlign = 'right'; ctx.fillStyle = rgba(PAL.dim, 0.92);
          ctx.fillText(p.score + ' pts', bx + bw - u * 17.0, cy + u * 0.38);
          this._font(u * 2.45, 800, 0); ctx.fillStyle = PAL.ink;
          ctx.fillText(Math.round(p.kcal) + ' kcal', bx + bw - u * 3.8, cy + u * 0.12);
          ctx.textBaseline = 'alphabetic';
        });
      } else {
        const w = final[0];
        if (w) {
          this._font(u * 1.5, 700, u * 0.26);
          ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = rgba(PAL.dim, 0.95);
          ctx.fillText('CALORIES BURNED', cx, H * 0.265);
          this._font(u * 12.5, 800, 0);
          ctx.fillStyle = PAL.ink;
          ctx.fillText(String(Math.round(w.kcal)), cx, H * 0.385);
          this._font(u * 2.0, 700, u * 0.28);
          ctx.fillStyle = PAL.green;
          ctx.fillText('KCAL', cx, H * 0.432);
          this._font(u * 2.05, 600, 0);
          ctx.fillStyle = rgba(PAL.dim, 0.95);
          const line = 'SCORE ' + w.score + '  ·  ' + w.reps.sq + ' squats  ·  ' + w.reps.jp + ' jumps  ·  ' + w.reps.st + ' steps  ·  ' + w.reps.pc + ' punches';
          ctx.fillText(this._fit(line, W * 0.86), cx, H * 0.50);
        } else {
          this._font(u * 2.6, 600, 0); ctx.textAlign = 'center'; ctx.fillStyle = rgba(PAL.dim, 0.95);
          ctx.fillText('no players on the grid', cx, H * 0.44);
        }
      }
      const left = Math.max(0, Math.ceil((WD.resultSecs || 14) - WD.overT));
      this._font(u * 1.9, 600, u * 0.04);
      ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = rgba(PAL.dim, 0.95);
      ctx.fillText('Back to lobby in ' + left + 's  ·  or tap PLAY AGAIN on your phone', cx, H * 0.95);
      ctx.restore();
    }

    // ------------------------------------------------------------ main
    render(g) {
      const ctx = this.ctx, W = this.W, H = this.H, u = this.u, WD = g.WD;
      this._t = performance.now() / 1000;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      ctx.drawImage(this._sky, 0, 0, W, H);
      this._drawRidges(WD.scroll);

      const sh = WD.shake > 0 ? WD.shake / 0.35 : 0;
      const sx = sh ? Math.sin(this._t * 74) * u * 1.3 * sh : 0;
      const sy = sh ? Math.cos(this._t * 91) * u * 0.9 * sh : 0;
      ctx.save(); ctx.translate(sx, sy);
      this._drawTrack(WD);
      this._drawEntities(g);
      this._drawRunners(g);
      this._drawParticles(g);
      this._drawPopups(g);
      ctx.restore();

      if (WD.state === 'run' || WD.state === 'count') this._drawHUD(g);
      if (WD.state === 'count') this._drawCountdown(g);
      if (WD.state === 'run') { this._drawGo(g); this._drawRunStatus(g); }
      if (WD.state === 'over') { this._drawOver(g); this._drawConfetti(g); }

      if (WD.hitFlash > 0) {
        const a = clamp(WD.hitFlash / 0.4, 0, 1) * 0.5;
        const vg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.25, W / 2, H / 2, Math.max(W, H) * 0.72);
        vg.addColorStop(0, 'rgba(255,60,90,0)');
        vg.addColorStop(1, 'rgba(255,60,90,' + a + ')');
        ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
      }
    }
  }

  window.TrailRenderer = TrailRenderer;
})();
