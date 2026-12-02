/**
 * TELEMETRY // 44 — 5-Channel High-DPI Pit-Wall Oscilloscope Renderer
 * Features distance-window zooming (Sector buttons + interactive Drag-to-Zoom brush),
 * auto-detected Corner Apex markers, G-Force trace, and sub-8ms rAF compositing.
 */

import { formatLapTime, formatDelta } from './math.js';

const COLORS = {
  surface: '#FAF7F0',
  charcoal: '#141413',
  graphite: '#57534E',
  grid: 'rgba(20, 20, 19, 0.08)',
  sectorLine: 'rgba(20, 20, 19, 0.25)',
  amber: '#E85D04',
  amberFill: 'rgba(232, 93, 4, 0.22)',
  amberDrs: 'rgba(232, 93, 4, 0.11)',
  brushFill: 'rgba(232, 93, 4, 0.18)',
  slate: '#2B2D42',
  slateFill: 'rgba(43, 45, 66, 0.18)',
  brakeA: 'rgba(232, 93, 4, 0.28)',
  brakeB: 'rgba(43, 45, 66, 0.20)',
  soft: '#C92A2A',
  medium: '#C77D0A',
  hard: '#141413',
  inter: '#2B6CB0',
  wet: '#1E4E8C'
};

const PAD = { left: 50, right: 16, top: 13, bottom: 20 };
const LAP_CHANNELS = ['delta', 'speed', 'pedals', 'gear', 'gforce'];

function compoundColor(compound) {
  const c = String(compound || '').toUpperCase();
  if (c.includes('SOFT')) return COLORS.soft;
  if (c.includes('MEDIUM')) return COLORS.medium;
  if (c.includes('INTER')) return COLORS.inter;
  if (c.includes('WET')) return COLORS.wet;
  return COLORS.hard;
}

export class TelemetryCanvasSuite {
  constructor({ onScrub, onZoomChange, onSelectRaceLap }) {
    this.onScrub = onScrub;
    this.onZoomChange = onZoomChange;
    this.onSelectRaceLap = onSelectRaceLap;

    this.canvases = {
      delta: document.getElementById('canvas-delta'),
      speed: document.getElementById('canvas-speed'),
      pedals: document.getElementById('canvas-pedals'),
      gear: document.getElementById('canvas-gear'),
      gforce: document.getElementById('canvas-gforce'),
      race: document.getElementById('canvas-race-pace')
    };

    this.buffers = new Map();
    this.metrics = new Map();
    this.model = null;
    this.driverA = null;
    this.driverB = null;
    this.raceData = null;

    this.zoomU0 = 0;
    this.zoomU1 = 1;
    this.brushState = null; // { startU, currU }
    this.hoverIndex = null;
    this.raceHitPoints = [];
    this.raceHoverItem = null;
    this.rafPending = false;

    this._initResizeObserver();
    this._bindInteractions();
  }

  _initResizeObserver() {
    this.resizeObserver = new ResizeObserver(() => {
      this._resizeAll();
      this.renderStaticBuffers();
      this.scheduleOverlayRender();
    });

    Object.values(this.canvases).forEach((canvas) => {
      if (canvas && canvas.parentElement) {
        this.resizeObserver.observe(canvas.parentElement);
      }
    });
  }

  _resizeCanvas(key, canvas) {
    if (!canvas || !canvas.parentElement) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    const cssW = Math.max(260, Math.floor(rect.width));
    const cssH = Math.max(96, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }

    let buffer = this.buffers.get(key);
    if (!buffer) {
      buffer = document.createElement('canvas');
      this.buffers.set(key, buffer);
    }
    buffer.width = canvas.width;
    buffer.height = canvas.height;
    this.metrics.set(key, { cssW, cssH, dpr });
  }

  _resizeAll() {
    for (const [key, canvas] of Object.entries(this.canvases)) {
      if (canvas) this._resizeCanvas(key, canvas);
    }
  }

  _clientXToU(canvas, clientX) {
    const rect = canvas.getBoundingClientRect();
    const plotW = Math.max(1, rect.width - PAD.left - PAD.right);
    const frac = Math.min(1, Math.max(0, (clientX - rect.left - PAD.left) / plotW));
    return this.zoomU0 + frac * (this.zoomU1 - this.zoomU0);
  }

  _uToX(u, w) {
    const plotW = w - PAD.left - PAD.right;
    const span = Math.max(0.01, this.zoomU1 - this.zoomU0);
    return PAD.left + ((u - this.zoomU0) / span) * plotW;
  }

  _bindInteractions() {
    for (const key of LAP_CHANNELS) {
      const canvas = this.canvases[key];
      if (!canvas) continue;

      canvas.addEventListener('pointerdown', (ev) => {
        if (!this.model || ev.button !== 0) return;
        const u = this._clientXToU(canvas, ev.clientX);
        this.brushState = { startX: ev.clientX, startU: u, currU: u };
        const idx = Math.round(u * (this.model.numPoints - 1));
        this.setHoverIndex(idx, true);
      });

      canvas.addEventListener(
        'pointermove',
        (ev) => {
          if (!this.model || !this.model.points.length) return;
          const u = this._clientXToU(canvas, ev.clientX);
          if (this.brushState) {
            this.brushState.currU = u;
          }
          const idx = Math.round(u * (this.model.numPoints - 1));
          this.setHoverIndex(idx, true);
        },
        { passive: true }
      );

      const finishBrush = (ev) => {
        if (!this.brushState) return;
        const movedPx = Math.abs((ev.clientX || this.brushState.startX) - this.brushState.startX);
        const uA = Math.min(this.brushState.startU, this.brushState.currU);
        const uB = Math.max(this.brushState.startU, this.brushState.currU);
        this.brushState = null;

        if (movedPx >= 14 && uB - uA >= 0.03) {
          this.setZoomWindow(uA, uB, true);
        } else {
          this.scheduleOverlayRender();
        }
      };

      canvas.addEventListener('pointerup', finishBrush);
      canvas.addEventListener('dblclick', () => {
        this.setZoomWindow(0, 1, true);
      });
    }

    window.addEventListener('pointerup', () => {
      if (this.brushState) {
        this.brushState = null;
        this.scheduleOverlayRender();
      }
    });

    // Race Pace interactive hover & click
    const raceCanvas = this.canvases.race;
    if (raceCanvas) {
      raceCanvas.addEventListener('pointermove', (ev) => {
        if (!this.raceHitPoints.length) return;
        const rect = raceCanvas.getBoundingClientRect();
        const mx = ev.clientX - rect.left;
        const my = ev.clientY - rect.top;
        let best = null;
        let bestDist = 324;
        for (const hp of this.raceHitPoints) {
          const d2 = (hp.x - mx) ** 2 + (hp.y - my) ** 2;
          if (d2 < bestDist) {
            bestDist = d2;
            best = hp;
          }
        }
        if (best !== this.raceHoverItem) {
          this.raceHoverItem = best;
          raceCanvas.style.cursor = best ? 'pointer' : 'crosshair';
          this._drawRaceOverlay();
        }
      });

      raceCanvas.addEventListener('pointerleave', () => {
        this.raceHoverItem = null;
        this._drawRaceOverlay();
      });

      raceCanvas.addEventListener('click', () => {
        if (this.raceHoverItem && typeof this.onSelectRaceLap === 'function') {
          this.onSelectRaceLap(this.raceHoverItem);
        }
      });
    }
  }

  setZoomWindow(u0, u1, notify = false) {
    this.zoomU0 = Math.max(0, Math.min(0.95, u0));
    this.zoomU1 = Math.min(1, Math.max(this.zoomU0 + 0.04, u1));
    this.renderStaticBuffers();
    this._compositeLapChannels();
    if (notify && typeof this.onZoomChange === 'function') {
      this.onZoomChange(this.zoomU0, this.zoomU1);
    }
  }

  setTelemetryData(syncedModel, driverA, driverB) {
    this.model = syncedModel;
    this.driverA = driverA;
    this.driverB = driverB;
    this.zoomU0 = 0;
    this.zoomU1 = 1;
    this._resizeAll();
    this.renderStaticBuffers();
    this._compositeLapChannels();
  }

  setRacePaceData(stintData, driverA, driverB) {
    this.raceData = stintData;
    this.driverA = driverA;
    this.driverB = driverB;
    this._resizeAll();
    this._renderRaceBuffer();
    this._drawRaceOverlay();
  }

  setHoverIndex(index, notify = false) {
    if (!this.model) return;
    const clamped = Math.max(0, Math.min(this.model.numPoints - 1, index));
    this.hoverIndex = clamped;
    this.scheduleOverlayRender();
    if (notify && typeof this.onScrub === 'function') {
      this.onScrub(clamped);
    }
  }

  scheduleOverlayRender() {
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      this._compositeLapChannels();
    });
  }

  renderStaticBuffers() {
    if (!this.model || !this.model.points.length) return;
    this._renderDeltaBuffer();
    this._renderSpeedBuffer();
    this._renderPedalsBuffer();
    this._renderGearBuffer();
    this._renderGForceBuffer();
    if (this.raceData) this._renderRaceBuffer();
  }

  _visibleSlice() {
    const pts = this.model.points;
    const i0 = Math.max(0, Math.floor(this.zoomU0 * (pts.length - 1)));
    const i1 = Math.min(pts.length - 1, Math.ceil(this.zoomU1 * (pts.length - 1)));
    return { pts, i0, i1 };
  }

  _prepareBufferCtx(key) {
    const buffer = this.buffers.get(key);
    const m = this.metrics.get(key);
    if (!buffer || !m) return null;
    const ctx = buffer.getContext('2d');
    ctx.setTransform(m.dpr, 0, 0, m.dpr, 0, 0);
    ctx.clearRect(0, 0, m.cssW, m.cssH);
    ctx.fillStyle = COLORS.surface;
    ctx.fillRect(0, 0, m.cssW, m.cssH);
    return { ctx, w: m.cssW, h: m.cssH };
  }

  _drawCommonGrid(ctx, w, h, yTicks, showDistanceLabels = false) {
    const plotW = w - PAD.left - PAD.right;
    const plotH = h - PAD.top - PAD.bottom;

    ctx.font = '500 9.5px "JetBrains Mono", monospace';
    ctx.textBaseline = 'middle';

    for (const tick of yTicks) {
      const y = PAD.top + (1 - tick.norm) * plotH;
      ctx.strokeStyle = tick.bold ? COLORS.sectorLine : COLORS.grid;
      ctx.lineWidth = 1;
      ctx.setLineDash(tick.dashed ? [4, 4] : []);
      ctx.beginPath();
      ctx.moveTo(PAD.left, Math.round(y) + 0.5);
      ctx.lineTo(w - PAD.right, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = COLORS.graphite;
      ctx.textAlign = 'right';
      ctx.fillText(tick.label, PAD.left - 6, y);
    }

    for (let s = 0; s <= 4; s++) {
      const f = s / 4;
      const u = this.zoomU0 + f * (this.zoomU1 - this.zoomU0);
      const x = PAD.left + f * plotW;
      ctx.strokeStyle = COLORS.grid;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, PAD.top);
      ctx.lineTo(Math.round(x) + 0.5, h - PAD.bottom);
      ctx.stroke();

      if (showDistanceLabels && this.model) {
        ctx.fillStyle = COLORS.graphite;
        ctx.textAlign = s === 0 ? 'left' : s === 4 ? 'right' : 'center';
        const distM = Math.round(u * this.model.circuitLengthM);
        ctx.fillText(`${distM}m (${Math.round(u * 100)}%)`, x, h - 8);
      }
    }

    if (this.model) {
      const uS1 = this.model.s1Index / (this.model.numPoints - 1);
      const uS2 = this.model.s2Index / (this.model.numPoints - 1);
      ctx.strokeStyle = COLORS.sectorLine;
      ctx.setLineDash([3, 3]);
      for (const [su, lbl] of [[uS1, 'S1|S2'], [uS2, 'S2|S3']]) {
        if (su > this.zoomU0 && su < this.zoomU1) {
          const sx = this._uToX(su, w);
          ctx.beginPath();
          ctx.moveTo(Math.round(sx) + 0.5, PAD.top);
          ctx.lineTo(Math.round(sx) + 0.5, h - PAD.bottom);
          ctx.stroke();
          ctx.fillStyle = COLORS.graphite;
          ctx.textAlign = 'left';
          ctx.fillText(lbl, sx + 3, PAD.top + 8);
        }
      }
      ctx.setLineDash([]);
    }

    ctx.strokeStyle = COLORS.sectorLine;
    ctx.strokeRect(PAD.left + 0.5, PAD.top + 0.5, plotW - 1, plotH - 1);
  }

  _renderDeltaBuffer() {
    const env = this._prepareBufferCtx('delta');
    if (!env) return;
    const { ctx, w, h } = env;
    const { pts, i0, i1 } = this._visibleSlice();
    const plotW = w - PAD.left - PAD.right;
    const plotH = h - PAD.top - PAD.bottom;

    let localMax = 0.2;
    for (let k = i0; k <= i1; k++) {
      const abs = Math.abs(pts[k].deltaT);
      if (abs > localMax) localMax = abs;
    }
    const maxAbs = Math.ceil(localMax * 10) / 10;
    const yOfAdv = (adv) => PAD.top + (0.5 - adv / (2 * maxAbs)) * plotH;
    const zeroY = yOfAdv(0);

    this._drawCommonGrid(ctx, w, h, [
      { norm: 1, label: `-${maxAbs.toFixed(1)}s` },
      { norm: 0.5, label: '0.0s', bold: true, dashed: true },
      { norm: 0, label: `+${maxAbs.toFixed(1)}s` }
    ]);

    const fillHalf = (clipY, clipH, fillStyle) => {
      ctx.save();
      ctx.beginPath();
      ctx.rect(PAD.left, clipY, plotW, Math.max(0, clipH));
      ctx.clip();
      ctx.beginPath();
      ctx.moveTo(this._uToX(pts[i0].u, w), zeroY);
      for (let k = i0; k <= i1; k++) {
        ctx.lineTo(this._uToX(pts[k].u, w), yOfAdv(-pts[k].deltaT));
      }
      ctx.lineTo(this._uToX(pts[i1].u, w), zeroY);
      ctx.closePath();
      ctx.fillStyle = fillStyle;
      ctx.fill();
      ctx.restore();
    };

    fillHalf(PAD.top, zeroY - PAD.top, COLORS.amberFill);
    fillHalf(zeroY, h - PAD.bottom - zeroY, COLORS.slateFill);

    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD.left, PAD.top, plotW, plotH);
    ctx.clip();
    ctx.beginPath();
    for (let k = i0; k <= i1; k++) {
      const x = this._uToX(pts[k].u, w);
      const y = yOfAdv(-pts[k].deltaT);
      if (k === i0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = COLORS.charcoal;
    ctx.lineWidth = 1.75;
    ctx.stroke();
    ctx.restore();
  }

  _renderSpeedBuffer() {
    const env = this._prepareBufferCtx('speed');
    if (!env) return;
    const { ctx, w, h } = env;
    const { pts, i0, i1 } = this._visibleSlice();
    const plotW = w - PAD.left - PAD.right;
    const plotH = h - PAD.top - PAD.bottom;

    let minV = Infinity;
    let maxV = -Infinity;
    for (let k = i0; k <= i1; k++) {
      minV = Math.min(minV, pts[k].a.speed, pts[k].b.speed);
      maxV = Math.max(maxV, pts[k].a.speed, pts[k].b.speed);
    }
    const vFloor = Math.max(0, Math.floor((minV - 20) / 40) * 40);
    const vCeil = Math.max(vFloor + 80, Math.ceil((maxV + 20) / 40) * 40);
    const yOfV = (v) => PAD.top + (1 - (v - vFloor) / (vCeil - vFloor)) * plotH;

    // DRS / Active Aero shaded bands
    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD.left, PAD.top, plotW, plotH);
    ctx.clip();

    let bandStart = null;
    for (let k = i0; k <= i1 + 1; k++) {
      const active = k <= i1 && pts[k].a.drsActive;
      if (active && bandStart === null) bandStart = k;
      else if (!active && bandStart !== null) {
        const x0 = this._uToX(pts[bandStart].u, w);
        const x1 = this._uToX(pts[Math.max(bandStart, k - 1)].u, w);
        const bw = Math.max(2, x1 - x0);
        ctx.fillStyle = COLORS.amberDrs;
        ctx.fillRect(x0, PAD.top, bw, plotH);
        ctx.fillStyle = COLORS.amber;
        ctx.fillRect(x0, PAD.top, bw, 2.5);
        bandStart = null;
      }
    }
    ctx.restore();

    this._drawCommonGrid(ctx, w, h, [
      { norm: 1, label: `${vCeil}` },
      { norm: 0.5, label: `${Math.round((vFloor + vCeil) / 2)}` },
      { norm: 0, label: `${vFloor}` }
    ]);

    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD.left, PAD.top, plotW, plotH);
    ctx.clip();

    // Driver B Velocity
    ctx.beginPath();
    ctx.setLineDash([5, 3]);
    for (let k = i0; k <= i1; k++) {
      const x = this._uToX(pts[k].u, w);
      const y = yOfV(pts[k].b.speed);
      if (k === i0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = COLORS.slate;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.setLineDash([]);

    // Driver A Velocity
    ctx.beginPath();
    for (let k = i0; k <= i1; k++) {
      const x = this._uToX(pts[k].u, w);
      const y = yOfV(pts[k].a.speed);
      if (k === i0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = COLORS.amber;
    ctx.lineWidth = 2.05;
    ctx.stroke();

    // Auto-Detected Corner Apex Markers (C1, C2...)
    ctx.font = '700 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    for (const c of this.model.corners || []) {
      if (c.u < this.zoomU0 || c.u > this.zoomU1) continue;
      const cx = this._uToX(c.u, w);
      const cy = yOfV(c.speedA);

      ctx.strokeStyle = 'rgba(20, 20, 19, 0.22)';
      ctx.beginPath();
      ctx.moveTo(cx, cy + 4);
      ctx.lineTo(cx, h - PAD.bottom);
      ctx.stroke();

      ctx.fillStyle = COLORS.charcoal;
      ctx.fillRect(cx - 10, Math.min(h - PAD.bottom - 14, cy + 6), 20, 12);
      ctx.fillStyle = COLORS.surface;
      ctx.fillText(c.label, cx, Math.min(h - PAD.bottom - 8, cy + 12.5));
    }
    ctx.restore();
  }

  _renderPedalsBuffer() {
    const env = this._prepareBufferCtx('pedals');
    if (!env) return;
    const { ctx, w, h } = env;
    const { pts, i0, i1 } = this._visibleSlice();
    const plotW = w - PAD.left - PAD.right;
    const plotH = h - PAD.top - PAD.bottom;
    const yOfPct = (pct) => PAD.top + (1 - pct / 100) * plotH;

    this._drawCommonGrid(ctx, w, h, [
      { norm: 1, label: '100%' },
      { norm: 0.5, label: '50%' },
      { norm: 0, label: '0%' }
    ]);

    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD.left, PAD.top, plotW, plotH);
    ctx.clip();

    const drawBrake = (key, fillStyle) => {
      ctx.beginPath();
      ctx.moveTo(this._uToX(pts[i0].u, w), yOfPct(0));
      for (let k = i0; k <= i1; k++) {
        ctx.lineTo(this._uToX(pts[k].u, w), yOfPct(pts[k][key].brake));
      }
      ctx.lineTo(this._uToX(pts[i1].u, w), yOfPct(0));
      ctx.closePath();
      ctx.fillStyle = fillStyle;
      ctx.fill();
    };
    drawBrake('b', COLORS.brakeB);
    drawBrake('a', COLORS.brakeA);

    ctx.beginPath();
    ctx.setLineDash([4, 3]);
    for (let k = i0; k <= i1; k++) {
      const x = this._uToX(pts[k].u, w);
      const y = yOfPct(pts[k].b.throttle);
      if (k === i0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = COLORS.slate;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.beginPath();
    for (let k = i0; k <= i1; k++) {
      const x = this._uToX(pts[k].u, w);
      const y = yOfPct(pts[k].a.throttle);
      if (k === i0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = COLORS.amber;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.restore();
  }

  _renderGearBuffer() {
    const env = this._prepareBufferCtx('gear');
    if (!env) return;
    const { ctx, w, h } = env;
    const { pts, i0, i1 } = this._visibleSlice();
    const plotW = w - PAD.left - PAD.right;
    const plotH = h - PAD.top - PAD.bottom;

    this._drawCommonGrid(ctx, w, h, [
      { norm: 1, label: 'G8' },
      { norm: 4 / 7, label: 'G5' },
      { norm: 1 / 7, label: 'G2' }
    ]);

    const yOfGear = (g) => PAD.top + (1 - (Math.min(8, Math.max(1, g || 1)) - 1) / 7) * plotH;

    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD.left, PAD.top, plotW, plotH);
    ctx.clip();

    // RPM envelope
    ctx.beginPath();
    for (let k = i0; k <= i1; k++) {
      const x = this._uToX(pts[k].u, w);
      const normRpm = Math.min(1, Math.max(0, (pts[k].a.rpm - 5500) / 8000));
      const y = PAD.top + (1 - normRpm) * plotH;
      if (k === i0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = 'rgba(20, 20, 19, 0.20)';
    ctx.lineWidth = 1.05;
    ctx.stroke();

    const drawSteppedGear = (key, color, width, dashed) => {
      ctx.beginPath();
      if (dashed) ctx.setLineDash([4, 3]);
      let prevY = yOfGear(pts[i0][key].gear);
      ctx.moveTo(this._uToX(pts[i0].u, w), prevY);
      for (let k = i0 + 1; k <= i1; k++) {
        const x = this._uToX(pts[k].u, w);
        const y = yOfGear(pts[k][key].gear);
        ctx.lineTo(x, prevY);
        ctx.lineTo(x, y);
        prevY = y;
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
      ctx.setLineDash([]);
    };

    drawSteppedGear('b', COLORS.slate, 1.45, true);
    drawSteppedGear('a', COLORS.amber, 1.95, false);
    ctx.restore();
  }

  /**
   * Channel 5: Longitudinal G-Force (Accel +G / Braking Decel -G)
   */
  _renderGForceBuffer() {
    const env = this._prepareBufferCtx('gforce');
    if (!env) return;
    const { ctx, w, h } = env;
    const { pts, i0, i1 } = this._visibleSlice();
    const plotW = w - PAD.left - PAD.right;
    const plotH = h - PAD.top - PAD.bottom;

    const gMin = -6.0;
    const gMax = 2.5;
    const yOfG = (g) => PAD.top + (1 - (Math.max(gMin, Math.min(gMax, g)) - gMin) / (gMax - gMin)) * plotH;

    this._drawCommonGrid(
      ctx,
      w,
      h,
      [
        { norm: (2.0 - gMin) / (gMax - gMin), label: '+2G' },
        { norm: (0 - gMin) / (gMax - gMin), label: '0G', bold: true, dashed: true },
        { norm: (-5.0 - gMin) / (gMax - gMin), label: '-5G' }
      ],
      true
    );

    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD.left, PAD.top, plotW, plotH);
    ctx.clip();

    ctx.beginPath();
    ctx.setLineDash([4, 3]);
    for (let k = i0; k <= i1; k++) {
      const x = this._uToX(pts[k].u, w);
      const y = yOfG(pts[k].b.lonG);
      if (k === i0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = COLORS.slate;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.beginPath();
    for (let k = i0; k <= i1; k++) {
      const x = this._uToX(pts[k].u, w);
      const y = yOfG(pts[k].a.lonG);
      if (k === i0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = COLORS.amber;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.restore();
  }

  _compositeLapChannels() {
    for (const key of LAP_CHANNELS) {
      const canvas = this.canvases[key];
      const buffer = this.buffers.get(key);
      const m = this.metrics.get(key);
      if (!canvas || !buffer || !m) continue;

      const ctx = canvas.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(buffer, 0, 0);

      if (!this.model) continue;
      ctx.setTransform(m.dpr, 0, 0, m.dpr, 0, 0);

      // Draw active drag-to-zoom brush selection
      if (this.brushState) {
        const bx0 = this._uToX(Math.min(this.brushState.startU, this.brushState.currU), m.cssW);
        const bx1 = this._uToX(Math.max(this.brushState.startU, this.brushState.currU), m.cssW);
        ctx.fillStyle = COLORS.brushFill;
        ctx.fillRect(bx0, PAD.top, Math.max(2, bx1 - bx0), m.cssH - PAD.top - PAD.bottom);
        ctx.strokeStyle = COLORS.amber;
        ctx.strokeRect(bx0 + 0.5, PAD.top + 0.5, Math.max(2, bx1 - bx0), m.cssH - PAD.top - PAD.bottom - 1);
      }

      if (this.hoverIndex !== null && this.model.points[this.hoverIndex]) {
        const pt = this.model.points[this.hoverIndex];
        if (pt.u >= this.zoomU0 && pt.u <= this.zoomU1) {
          const x = this._uToX(pt.u, m.cssW);
          ctx.strokeStyle = COLORS.charcoal;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(Math.round(x) + 0.5, PAD.top);
          ctx.lineTo(Math.round(x) + 0.5, m.cssH - PAD.bottom);
          ctx.stroke();
        }
      }
    }
  }

  _renderRaceBuffer() {
    const env = this._prepareBufferCtx('race');
    if (!env || !this.raceData) return;
    const { ctx, w, h } = env;
    const plotW = w - PAD.left - PAD.right - 10;
    const plotH = h - PAD.top - PAD.bottom - 12;
    this.raceHitPoints = [];

    const cleanSeries = (laps, stints) => {
      const timed = (laps || []).filter(
        (l) => typeof l.lap_duration === 'number' && Number.isFinite(l.lap_duration) && l.lap_duration > 40
      );
      if (!timed.length) return [];
      const best = Math.min(...timed.map((l) => l.lap_duration));
      return timed
        .filter((l) => l.lap_duration <= best * 1.16)
        .map((l) => {
          const st = (stints || []).find(
            (s) => Number(l.lap_number) >= Number(s.lap_start) && Number(l.lap_number) <= Number(s.lap_end)
          );
          return {
            lapNumber: Number(l.lap_number),
            duration: l.lap_duration,
            compound: st?.compound || 'HARD',
            rawLap: l
          };
        });
    };

    const seriesA = cleanSeries(this.raceData.lapsA, this.raceData.stintsA);
    const seriesB = cleanSeries(this.raceData.lapsB, this.raceData.stintsB);
    const allPts = [...seriesA, ...seriesB];

    if (allPts.length === 0) {
      ctx.fillStyle = COLORS.graphite;
      ctx.font = '500 12px "JetBrains Mono", monospace';
      ctx.fillText('NO MULTI-LAP STINT TIMING RECORDED FOR THIS SESSION.', PAD.left, h / 2);
      return;
    }

    const maxLap = Math.max(2, ...allPts.map((p) => p.lapNumber));
    const minT = Math.floor(Math.min(...allPts.map((p) => p.duration)) - 0.6);
    const maxT = Math.ceil(Math.max(...allPts.map((p) => p.duration)) + 0.6);

    const xOfLap = (lapNum) => PAD.left + ((lapNum - 1) / Math.max(1, maxLap - 1)) * plotW;
    const yOfTime = (sec) => PAD.top + (1 - (sec - minT) / Math.max(1, maxT - minT)) * plotH;

    ctx.font = '500 9.5px "JetBrains Mono", monospace';
    for (let i = 0; i <= 4; i++) {
      const f = i / 4;
      const tVal = minT + f * (maxT - minT);
      const y = yOfTime(tVal);
      ctx.strokeStyle = COLORS.grid;
      ctx.beginPath();
      ctx.moveTo(PAD.left, Math.round(y) + 0.5);
      ctx.lineTo(PAD.left + plotW, Math.round(y) + 0.5);
      ctx.stroke();

      ctx.fillStyle = COLORS.graphite;
      ctx.textAlign = 'right';
      ctx.fillText(formatLapTime(tVal), PAD.left - 6, y + 3);
    }

    const stepLap = Math.max(1, Math.round(maxLap / 8));
    for (let l = 1; l <= maxLap; l += stepLap) {
      const x = xOfLap(l);
      ctx.strokeStyle = COLORS.grid;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, PAD.top);
      ctx.lineTo(Math.round(x) + 0.5, PAD.top + plotH);
      ctx.stroke();
      ctx.fillStyle = COLORS.graphite;
      ctx.textAlign = 'center';
      ctx.fillText(`L${l}`, x, h - 8);
    }

    for (const pit of this.raceData.pitsA || []) {
      const px = xOfLap(Number(pit.lap_number) || 1);
      ctx.strokeStyle = COLORS.amber;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(px, PAD.top);
      ctx.lineTo(px, PAD.top + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = COLORS.amber;
      ctx.textAlign = 'left';
      ctx.fillText(`PIT A L${pit.lap_number}`, px + 3, PAD.top + 11);
    }

    const drawSeries = (series, strokeColor, dashed, role) => {
      if (!series.length) return;
      ctx.beginPath();
      if (dashed) ctx.setLineDash([5, 3]);
      series.forEach((pt, idx) => {
        const x = xOfLap(pt.lapNumber);
        const y = yOfTime(pt.duration);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = role === 'A' ? 2.0 : 1.5;
      ctx.stroke();
      ctx.setLineDash([]);

      for (const pt of series) {
        const x = xOfLap(pt.lapNumber);
        const y = yOfTime(pt.duration);
        ctx.beginPath();
        ctx.arc(x, y, role === 'A' ? 4.0 : 3.2, 0, Math.PI * 2);
        ctx.fillStyle = compoundColor(pt.compound);
        ctx.fill();
        ctx.strokeStyle = COLORS.surface;
        ctx.lineWidth = 1.2;
        ctx.stroke();

        this.raceHitPoints.push({
          x,
          y,
          role,
          lapNumber: pt.lapNumber,
          duration: pt.duration,
          compound: pt.compound,
          rawLap: pt.rawLap
        });
      }
    };

    drawSeries(seriesB, COLORS.slate, true, 'B');
    drawSeries(seriesA, COLORS.amber, false, 'A');
  }

  _drawRaceOverlay() {
    const canvas = this.canvases.race;
    const buffer = this.buffers.get('race');
    const m = this.metrics.get('race');
    if (!canvas || !buffer || !m) return;

    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(buffer, 0, 0);

    if (this.raceHoverItem) {
      ctx.setTransform(m.dpr, 0, 0, m.dpr, 0, 0);
      const hp = this.raceHoverItem;
      ctx.beginPath();
      ctx.arc(hp.x, hp.y, 7, 0, Math.PI * 2);
      ctx.strokeStyle = COLORS.charcoal;
      ctx.lineWidth = 2;
      ctx.stroke();

      const label = `${hp.role === 'A' ? `#${this.driverA?.driver_number || 44}` : `#${this.driverB?.driver_number || 'B'}`} · L${hp.lapNumber} · ${formatLapTime(hp.duration)} · ${hp.compound}`;
      ctx.font = '600 10.5px "JetBrains Mono", monospace';
      const tw = ctx.measureText(label).width + 16;
      const bx = Math.min(m.cssW - tw - 10, Math.max(PAD.left, hp.x - tw / 2));
      const by = Math.max(PAD.top + 6, hp.y - 32);

      ctx.fillStyle = COLORS.charcoal;
      ctx.fillRect(bx, by, tw, 22);
      ctx.fillStyle = COLORS.surface;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, bx + 8, by + 11);
    }
  }
}

export function renderTelemetryHud(model, index, driverA, driverB) {
  if (!model || !model.points || !model.points.length) return;
  const pt = model.points[index ?? 0] || model.points[0];

  const setTxt = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };

  const pct = (pt.u * 100).toFixed(1);
  const meters = Math.round(pt.distanceM);
  setTxt('hud-distance', `${meters} M // ${pct}%`);

  const codeA = driverA?.name_acronym || `#${driverA?.driver_number || 44}`;
  const codeB = driverB?.name_acronym || `#${driverB?.driver_number || 'B'}`;
  setTxt('hud-leader', pt.microLeader === 'A' ? `PACE: ${codeA} FASTER` : `PACE: ${codeB} FASTER`);
  setTxt('hud-delta', formatDelta(pt.deltaT));
  setTxt('hud-delta-note', `t=${pt.a.t.toFixed(2)}s · ${pt.deltaT <= 0 ? codeA : codeB} AHEAD`);

  setTxt('hud-speed-a', String(Math.round(pt.a.speed)));
  setTxt('hud-speed-b', String(Math.round(pt.b.speed)));
  setTxt('hud-throttle-a', `${Math.round(pt.a.throttle)}%`);
  setTxt('hud-throttle-b', `${Math.round(pt.b.throttle)}%`);
  setTxt('hud-brake-a', `${Math.round(pt.a.brake)}%`);
  setTxt('hud-brake-b', `${Math.round(pt.b.brake)}%`);
  setTxt('hud-gear-a', `G${pt.a.gear}`);
  setTxt('hud-gear-b', `G${pt.b.gear}`);
  setTxt('hud-rpm-pair', `${Math.round(pt.a.rpm)} / ${Math.round(pt.b.rpm)}`);

  const aeroTag = model.aeroMode === 'DRS' ? 'OPEN' : 'SLM';
  setTxt('hud-drs-a', pt.a.drsActive ? aeroTag : 'CLS');
  setTxt('hud-drs-b', pt.b.drsActive ? aeroTag : 'CLS');
  setTxt('hud-gforce', `${pt.a.lonG >= 0 ? '+' : ''}${pt.a.lonG.toFixed(1)}G / ${pt.b.lonG >= 0 ? '+' : ''}${pt.b.lonG.toFixed(1)}G`);

  // Update mini gauge bars
  const mSpd = document.getElementById('meter-speed-a');
  const mThr = document.getElementById('meter-throttle-a');
  const mBrk = document.getElementById('meter-brake-a');
  if (mSpd) mSpd.style.width = `${Math.min(100, (pt.a.speed / 350) * 100)}%`;
  if (mThr) mThr.style.width = `${pt.a.throttle}%`;
  if (mBrk) mBrk.style.width = `${pt.a.brake}%`;
}
