/**
 * TELEMETRY // 44 — Bidirectional GPS /location Circuit Map & Corner Pin Renderer
 * Renders Dominance, Velocity Heatmap, and Braking Zones plus detected Corner Apex
 * labels (C1..Cn) and active zoom-segment highlighting.
 */

const PALETTE = {
  surface: '#FAF7F0',
  charcoal: '#141413',
  graphite: '#57534E',
  trackBase: '#DDD4C3',
  amber: '#E85D04',
  slate: '#2B2D42'
};

function speedToEditorialColor(speed, minV, maxV) {
  const t = Math.min(1, Math.max(0, (speed - minV) / Math.max(1, maxV - minV)));
  let r, g, b;
  if (t < 0.5) {
    const u = t * 2;
    r = Math.round(20 + (143 - 20) * u);
    g = Math.round(20 + (75 - 20) * u);
    b = Math.round(19 + (30 - 19) * u);
  } else {
    const u = (t - 0.5) * 2;
    r = Math.round(143 + (232 - 143) * u);
    g = Math.round(75 + (93 - 75) * u);
    b = Math.round(30 + (4 - 30) * u);
  }
  return `rgb(${r}, ${g}, ${b})`;
}

export class TrackMapCanvas {
  constructor({ canvas, onScrub }) {
    this.canvas = canvas;
    this.onScrub = onScrub;
    this.buffer = document.createElement('canvas');
    this.mode = 'dominance';
    this.model = null;
    this.driverA = null;
    this.driverB = null;
    this.projected = [];
    this.hoverIndex = 0;
    this.zoomU0 = 0;
    this.zoomU1 = 1;
    this.cssW = 340;
    this.cssH = 330;
    this.dpr = 1;
    this.rafPending = false;

    this._initResize();
    this._bindPointer();
  }

  _initResize() {
    if (!this.canvas || !this.canvas.parentElement) return;
    this.observer = new ResizeObserver(() => {
      this._resize();
      this._projectCoordinates();
      this.renderBaseTrack();
      this.scheduleMarkers();
    });
    this.observer.observe(this.canvas.parentElement);
  }

  _resize() {
    if (!this.canvas || !this.canvas.parentElement) return;
    const rect = this.canvas.parentElement.getBoundingClientRect();
    this.cssW = Math.max(240, Math.floor(rect.width));
    this.cssH = Math.max(220, Math.floor(rect.height));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);

    this.canvas.width = Math.round(this.cssW * this.dpr);
    this.canvas.height = Math.round(this.cssH * this.dpr);
    this.buffer.width = this.canvas.width;
    this.buffer.height = this.canvas.height;
  }

  _bindPointer() {
    if (!this.canvas) return;
    const scrubFromPointer = (ev) => {
      if (!this.projected.length) return;
      const rect = this.canvas.getBoundingClientRect();
      const mx = ev.clientX - rect.left;
      const my = ev.clientY - rect.top;

      let nearestIdx = 0;
      let minDistSq = Infinity;
      for (let k = 0; k < this.projected.length; k++) {
        const dx = this.projected[k].sx - mx;
        const dy = this.projected[k].sy - my;
        const d2 = dx * dx + dy * dy;
        if (d2 < minDistSq) {
          minDistSq = d2;
          nearestIdx = k;
        }
      }
      this.setActiveIndex(nearestIdx, true);
    };

    this.canvas.addEventListener('pointermove', scrubFromPointer, { passive: true });
    this.canvas.addEventListener('pointerdown', scrubFromPointer, { passive: true });
  }

  setMode(mode) {
    this.mode = mode;
    this.renderBaseTrack();
    this._drawLiveMarkers();
  }

  setZoomHighlight(u0, u1) {
    this.zoomU0 = u0;
    this.zoomU1 = u1;
    this.renderBaseTrack();
    this._drawLiveMarkers();
  }

  setData(syncedModel, driverA, driverB) {
    this.model = syncedModel;
    this.driverA = driverA;
    this.driverB = driverB;
    this.zoomU0 = 0;
    this.zoomU1 = 1;
    this._resize();
    this._projectCoordinates();
    this.renderBaseTrack();
    this._drawLiveMarkers();
  }

  setActiveIndex(index, notify = false) {
    if (!this.model) return;
    const clamped = Math.max(0, Math.min(this.model.numPoints - 1, index));
    this.hoverIndex = clamped;
    this.scheduleMarkers();
    if (notify && typeof this.onScrub === 'function') {
      this.onScrub(clamped);
    }
  }

  _projectCoordinates() {
    this.projected = [];
    if (!this.model || !this.model.points.length) return;

    const pts = this.model.points;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }

    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);

    if (spanX <= 2 && spanY <= 2) {
      const cx = this.cssW / 2;
      const cy = this.cssH / 2;
      const rx = this.cssW * 0.36;
      const ry = this.cssH * 0.34;
      for (let k = 0; k < pts.length; k++) {
        const ang = pts[k].u * Math.PI * 2 - Math.PI / 2;
        const sx = cx + Math.cos(ang) * rx;
        const sy = cy + Math.sin(ang) * ry;
        this.projected.push({ sx, sy, ax: sx, ay: sy, bx: sx, by: sy });
      }
      return;
    }

    const pad = 30;
    const availW = Math.max(80, this.cssW - pad * 2);
    const availH = Math.max(80, this.cssH - pad * 2);
    const scale = Math.min(availW / spanX, availH / spanY);
    const offsetX = (this.cssW - spanX * scale) / 2;
    const offsetY = (this.cssH - spanY * scale) / 2;

    const projX = (x) => offsetX + (x - minX) * scale;
    const projY = (y) => this.cssH - (offsetY + (y - minY) * scale);

    for (const p of pts) {
      this.projected.push({
        sx: projX(p.x),
        sy: projY(p.y),
        ax: projX(p.a.x),
        ay: projY(p.a.y),
        bx: projX(p.b.x),
        by: projY(p.b.y)
      });
    }
  }

  renderBaseTrack() {
    const ctx = this.buffer.getContext('2d');
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, this.cssH);
    ctx.fillStyle = PALETTE.surface;
    ctx.fillRect(0, 0, this.cssW, this.cssH);

    // Subtle calibration grid
    ctx.strokeStyle = 'rgba(20, 20, 19, 0.055)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(this.cssW / 2, 10);
    ctx.lineTo(this.cssW / 2, this.cssH - 10);
    ctx.moveTo(10, this.cssH / 2);
    ctx.lineTo(this.cssW - 10, this.cssH / 2);
    ctx.stroke();

    if (!this.model || this.projected.length < 4) return;
    const pts = this.model.points;
    const isZoomed = this.zoomU0 > 0.01 || this.zoomU1 < 0.99;

    // Road casing
    ctx.beginPath();
    for (let k = 0; k < this.projected.length; k++) {
      const { sx, sy } = this.projected[k];
      if (k === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.closePath();
    ctx.strokeStyle = 'rgba(20, 20, 19, 0.14)';
    ctx.lineWidth = 8.5;
    ctx.lineJoin = 'round';
    ctx.stroke();

    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of pts) {
      if (p.a.speed < minV) minV = p.a.speed;
      if (p.a.speed > maxV) maxV = p.a.speed;
    }

    for (let k = 0; k < this.projected.length; k++) {
      const next = (k + 1) % this.projected.length;
      const p0 = this.projected[k];
      const p1 = this.projected[next];
      const sample = pts[k];
      const inZoom = sample.u >= this.zoomU0 && sample.u <= this.zoomU1;

      let color = PALETTE.amber;
      let width = 4.8;

      if (this.mode === 'dominance') {
        color = sample.microLeader === 'A' ? PALETTE.amber : PALETTE.slate;
        width = sample.microLeader === 'A' ? 5.2 : 4.2;
      } else if (this.mode === 'speed') {
        color = speedToEditorialColor(sample.a.speed, minV, maxV);
        width = 5.0;
      } else if (this.mode === 'braking') {
        const heavyBrake = sample.a.brake > 15 || sample.a.lonG < -1.6;
        color = heavyBrake ? PALETTE.amber : PALETTE.trackBase;
        width = heavyBrake ? 6.4 : 3.8;
      }

      ctx.save();
      if (isZoomed && !inZoom) ctx.globalAlpha = 0.24;
      ctx.beginPath();
      ctx.moveTo(p0.sx, p0.sy);
      ctx.lineTo(p1.sx, p1.sy);
      ctx.strokeStyle = color;
      ctx.lineWidth = inZoom && isZoomed ? width + 1.4 : width;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
    }

    // Corner Apex Micro Labels (C1, C2...)
    ctx.font = '700 8.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const c of this.model.corners || []) {
      const cp = this.projected[c.index];
      if (!cp) continue;
      ctx.fillStyle = PALETTE.surface;
      ctx.strokeStyle = PALETTE.charcoal;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cp.sx, cp.sy, 6.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = PALETTE.charcoal;
      ctx.fillText(String(c.cornerNumber), cp.sx, cp.sy + 0.5);
    }

    this._drawTrackGate(ctx, 0, 'S/F', true);
    this._drawTrackGate(ctx, this.model.s1Index, 'S1', false);
    this._drawTrackGate(ctx, this.model.s2Index, 'S2', false);
  }

  _drawTrackGate(ctx, idx, label, isStartFinish) {
    if (!this.projected[idx]) return;
    const p = this.projected[idx];
    const pNext = this.projected[(idx + 3) % this.projected.length];
    const angle = Math.atan2(pNext.sy - p.sy, pNext.sx - p.sx);
    const nx = -Math.sin(angle);
    const ny = Math.cos(angle);
    const halfLen = isStartFinish ? 10 : 7;

    ctx.beginPath();
    ctx.moveTo(p.sx - nx * halfLen, p.sy - ny * halfLen);
    ctx.lineTo(p.sx + nx * halfLen, p.sy + ny * halfLen);
    ctx.strokeStyle = PALETTE.charcoal;
    ctx.lineWidth = isStartFinish ? 2.8 : 1.5;
    ctx.stroke();

    ctx.font = '700 9px "JetBrains Mono", monospace';
    ctx.fillStyle = PALETTE.charcoal;
    ctx.textAlign = 'center';
    ctx.fillText(label, p.sx + nx * (halfLen + 10), p.sy + ny * (halfLen + 10));
  }

  scheduleMarkers() {
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      this._drawLiveMarkers();
    });
  }

  _drawLiveMarkers() {
    if (!this.canvas) return;
    const ctx = this.canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(this.buffer, 0, 0);

    if (!this.projected.length || !this.model) return;
    const k = Math.min(this.projected.length - 1, Math.max(0, this.hoverIndex || 0));
    const proj = this.projected[k];

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // Driver B Diamond Puck
    ctx.save();
    ctx.translate(proj.bx, proj.by);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = PALETTE.slate;
    ctx.strokeStyle = PALETTE.surface;
    ctx.lineWidth = 1.8;
    ctx.fillRect(-5, -5, 10, 10);
    ctx.strokeRect(-5, -5, 10, 10);
    ctx.restore();

    // Driver A (#44) Amber Puck
    ctx.beginPath();
    ctx.arc(proj.ax, proj.ay, 10.5, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(232, 93, 4, 0.45)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(proj.ax, proj.ay, 5.8, 0, Math.PI * 2);
    ctx.fillStyle = PALETTE.amber;
    ctx.fill();
    ctx.strokeStyle = PALETTE.charcoal;
    ctx.lineWidth = 1.8;
    ctx.stroke();

    const codeA = this.driverA?.name_acronym || `#${this.driverA?.driver_number || 44}`;
    ctx.font = '700 9.5px "JetBrains Mono", monospace';
    const tagW = ctx.measureText(codeA).width + 10;
    const tx = Math.min(this.cssW - tagW - 5, Math.max(5, proj.ax + 9));
    const ty = Math.max(16, proj.ay - 16);

    ctx.fillStyle = PALETTE.charcoal;
    ctx.fillRect(tx, ty - 10, tagW, 15);
    ctx.fillStyle = PALETTE.surface;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(codeA, tx + 5, ty - 2.5);
  }
}

export function updateHeroCircuitSvg(syncedModel) {
  const pathEl = document.getElementById('hero-circuit-path');
  const shadowEl = document.getElementById('hero-circuit-shadow');
  const startEl = document.getElementById('hero-circuit-start');
  if (!pathEl || !syncedModel || !syncedModel.points.length) return;

  const pts = syncedModel.points;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  if (spanX <= 2 && spanY <= 2) return;

  const vw = 640;
  const vh = 420;
  const padX = 70;
  const padY = 34;
  const scale = Math.min((vw - padX * 2) / spanX, (vh - padY * 2) / spanY);
  const ox = (vw - spanX * scale) / 2;
  const oy = (vh - spanY * scale) / 2;

  const sx = (x) => (ox + (x - minX) * scale).toFixed(1);
  const sy = (y) => (vh - (oy + (y - minY) * scale)).toFixed(1);

  const dParts = [];
  for (let k = 0; k < pts.length; k += 2) {
    dParts.push(`${k === 0 ? 'M' : 'L'}${sx(pts[k].x)},${sy(pts[k].y)}`);
  }
  dParts.push('Z');
  const dAttr = dParts.join(' ');

  pathEl.setAttribute('d', dAttr);
  if (shadowEl) shadowEl.setAttribute('d', dAttr);
  if (startEl) {
    startEl.setAttribute('cx', sx(pts[0].x));
    startEl.setAttribute('cy', sy(pts[0].y));
  }
}
