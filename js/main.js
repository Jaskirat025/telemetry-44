/**
 * TELEMETRY // 44 — Pit-Wall Workbench State Controller
 * Orchestrates OpenF1 + Jolpica pipelines, per-driver lap pickers, clickable
 * session classification tower, 60fps live lap replay, sector/brush zoom,
 * corner apex inspector, 5-channel High-DPI canvases, and GSAP/Matter.js.
 */

import {
  onApiStatus,
  getCacheCount,
  purgeLocalCache,
  fetchSessionsByYear,
  fetchSessionDrivers,
  fetchSessionLaps,
  fetchLapTelemetry,
  fetchSessionContext,
  fetchChampionshipStandings,
  resolveInitialVerifiedSession,
  lookupCircuitCoords,
  isValidTimedLap
} from './api.js';

import {
  formatLapTime,
  formatDelta,
  pickFastestValidLap,
  listDriverTimedLaps,
  buildSessionClassification,
  pickDefaultComparator,
  buildSynchronizedTelemetry,
  computeTechnicalDossier,
  computeStintDegradation
} from './math.js';

import { TelemetryCanvasSuite, renderTelemetryHud } from './telemetry.js';
import { TrackMapCanvas, updateHeroCircuitSvg } from './track-map.js';
import { EditorialMotionController } from './motion.js';

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function compoundDotHex(compound) {
  const c = String(compound || '').toUpperCase();
  if (c.includes('SOFT')) return '#C92A2A';
  if (c.includes('MEDIUM')) return '#C77D0A';
  if (c.includes('INTER')) return '#2B6CB0';
  if (c.includes('WET')) return '#1E4E8C';
  return '#141413';
}

const state = {
  year: 2026,
  sessionsByYear: [],
  meetings: [],
  activeMeetingKey: null,
  activeSession: null,
  drivers: [],
  laps: [],
  stints: [],
  pits: [],
  weather: [],
  standings: null,
  classification: [],
  driverANum: 44,
  driverBNum: null,
  selectedLapNumA: 'best',
  selectedLapNumB: 'best',
  mode: 'qualifying',
  syncedTelemetry: null,
  stintAnalytics: null,
  replay: {
    playing: false,
    speed: 1.0,
    cursorFloat: 0,
    lastTs: 0,
    rafId: null
  },
  requestId: 0
};

let motion = null;
let telemetrySuite = null;
let trackMap = null;

function setNotice(msg = '') {
  const el = document.getElementById('telemetry-notice');
  if (!el) return;
  if (!msg) {
    el.hidden = true;
    el.textContent = '';
  } else {
    el.hidden = false;
    el.textContent = msg;
  }
}

function setTelemetryLoading(loading) {
  const ids = [
    'wrap-canvas-delta',
    'wrap-canvas-speed',
    'wrap-canvas-pedals',
    'wrap-canvas-gear',
    'wrap-canvas-gforce',
    'wrap-track-map'
  ];
  ids.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('is-loading', loading);
  });
}

/* ==========================================================================
   60FPS LIVE LAP REPLAY ENGINE
   ========================================================================== */
function stopLapReplay() {
  state.replay.playing = false;
  if (state.replay.rafId) {
    cancelAnimationFrame(state.replay.rafId);
    state.replay.rafId = null;
  }
  const btn = document.getElementById('btn-play-lap');
  if (btn) btn.textContent = '▶ PLAY LAP';
}

function toggleLapReplay() {
  if (!state.syncedTelemetry) return;
  if (state.replay.playing) {
    stopLapReplay();
    return;
  }

  // Ensure 5-channel view is active during replay
  if (state.mode !== 'qualifying') {
    state.mode = 'qualifying';
    applyAnalysisModeUI();
  }

  state.replay.playing = true;
  state.replay.lastTs = performance.now();
  if (state.replay.cursorFloat >= state.syncedTelemetry.numPoints - 2) {
    state.replay.cursorFloat = 0;
  }

  const btn = document.getElementById('btn-play-lap');
  if (btn) btn.textContent = '❚❚ PAUSE';

  const tick = (now) => {
    if (!state.replay.playing || !state.syncedTelemetry) return;
    const dtSec = Math.min(0.1, (now - state.replay.lastTs) / 1000);
    state.replay.lastTs = now;

    const totalDur = Math.max(45, state.syncedTelemetry.lapDurationA || 85);
    const nodesPerSec = (state.syncedTelemetry.numPoints / totalDur) * state.replay.speed;
    state.replay.cursorFloat += dtSec * nodesPerSec;

    if (state.replay.cursorFloat >= state.syncedTelemetry.numPoints - 1) {
      state.replay.cursorFloat = 0; // Loop cleanly across Start/Finish
    }

    const idx = Math.round(state.replay.cursorFloat);
    const drvA = state.drivers.find((d) => d.driver_number === Number(state.driverANum));
    const drvB = state.drivers.find((d) => d.driver_number === Number(state.driverBNum));

    telemetrySuite.setHoverIndex(idx, false);
    trackMap.setActiveIndex(idx, false);
    renderTelemetryHud(state.syncedTelemetry, idx, drvA, drvB);

    state.replay.rafId = requestAnimationFrame(tick);
  };

  state.replay.rafId = requestAnimationFrame(tick);
}

/* ==========================================================================
   CALENDAR, DRIVER & INDIVIDUAL LAP SELECTORS
   ========================================================================== */
function groupSessionsIntoMeetings(sessions) {
  const map = new Map();
  for (const s of sessions) {
    const mk = Number(s.meeting_key);
    if (!map.has(mk)) {
      map.set(mk, {
        meetingKey: mk,
        country: s.country_name || 'Grand Prix',
        circuit: s.circuit_short_name || s.location || 'Circuit',
        dateStart: s.date_start,
        sessions: []
      });
    }
    map.get(mk).sessions.push(s);
  }
  const list = Array.from(map.values()).sort(
    (a, b) => new Date(a.dateStart).getTime() - new Date(b.dateStart).getTime()
  );
  list.forEach((m, idx) => {
    m.roundNumber = idx + 1;
  });
  return list;
}

function populateYearAndCalendarControls() {
  const selYear = document.getElementById('select-year');
  const selGp = document.getElementById('select-gp');
  const selSession = document.getElementById('select-session');

  if (selYear) selYear.value = String(state.year);

  if (selGp) {
    selGp.innerHTML = state.meetings
      .map((m) => {
        const r = String(m.roundNumber).padStart(2, '0');
        const label = `R${r} · ${m.country.toUpperCase()} (${m.circuit})`;
        const selected = m.meetingKey === state.activeMeetingKey ? 'selected' : '';
        return `<option value="${m.meetingKey}" ${selected}>${escapeHtml(label)}</option>`;
      })
      .join('');
  }

  const activeMeeting = state.meetings.find((m) => m.meetingKey === state.activeMeetingKey);
  if (selSession && activeMeeting) {
    selSession.innerHTML = activeMeeting.sessions
      .map((s) => {
        const selected = s.session_key === state.activeSession?.session_key ? 'selected' : '';
        return `<option value="${s.session_key}" ${selected}>${escapeHtml(s.session_name)}</option>`;
      })
      .join('');
  }
}

function populateDriverAndLapSelectors() {
  const selA = document.getElementById('select-driver-a');
  const selB = document.getElementById('select-driver-b');
  const selLapA = document.getElementById('select-lap-a');
  const selLapB = document.getElementById('select-lap-b');

  const renderDriverOpts = (selectedNum) =>
    state.drivers
      .map((d) => {
        const sel = Number(d.driver_number) === Number(selectedNum) ? 'selected' : '';
        const text = `#${String(d.driver_number).padStart(2, '0')} ${d.name_acronym} · ${d.team_name}`;
        return `<option value="${d.driver_number}" ${sel}>${escapeHtml(text)}</option>`;
      })
      .join('');

  if (selA) selA.innerHTML = renderDriverOpts(state.driverANum);
  if (selB) selB.innerHTML = renderDriverOpts(state.driverBNum);

  const renderLapOpts = (driverNum, selectedLapVal) => {
    const timed = listDriverTimedLaps(state.laps, state.stints, driverNum);
    if (!timed.length) {
      return '<option value="best">NO TIMED LAPS</option>';
    }
    const best = timed.find((t) => t.isBest) || timed[0];
    const bestOpt = `<option value="best" ${selectedLapVal === 'best' ? 'selected' : ''}>BEST L${best.lapNumber} · ${formatLapTime(best.duration)} [${best.compound}]</option>`;
    const lapOpts = timed
      .map((t) => {
        const sel = String(t.lapNumber) === String(selectedLapVal) ? 'selected' : '';
        const star = t.isBest ? '★ ' : '';
        return `<option value="${t.lapNumber}" ${sel}>${star}L${String(t.lapNumber).padStart(2, '0')} · ${formatLapTime(t.duration)} [${t.compound}]</option>`;
      })
      .join('');
    return bestOpt + lapOpts;
  };

  if (selLapA) selLapA.innerHTML = renderLapOpts(state.driverANum, state.selectedLapNumA);
  if (selLapB) selLapB.innerHTML = renderLapOpts(state.driverBNum, state.selectedLapNumB);
}

function resolveChosenLap(driverNum, selectedLapVal) {
  if (selectedLapVal && selectedLapVal !== 'best') {
    const specific = state.laps.find(
      (l) =>
        Number(l.driver_number) === Number(driverNum) &&
        Number(l.lap_number) === Number(selectedLapVal) &&
        isValidTimedLap(l)
    );
    if (specific) return specific;
  }
  return pickFastestValidLap(state.laps, driverNum);
}

function applyAnalysisModeUI() {
  const btnQuali = document.getElementById('mode-qualifying');
  const btnRace = document.getElementById('mode-race');
  const stackPanel = document.getElementById('qualifying-canvas-stack');
  const racePanel = document.getElementById('race-pace-panel');

  const isRace = state.mode === 'race';
  if (isRace) stopLapReplay();

  if (btnQuali) {
    btnQuali.classList.toggle('is-active', !isRace);
    btnQuali.setAttribute('aria-pressed', String(!isRace));
  }
  if (btnRace) {
    btnRace.classList.toggle('is-active', isRace);
    btnRace.setAttribute('aria-pressed', String(isRace));
  }
  if (stackPanel) stackPanel.hidden = isRace;
  if (racePanel) racePanel.hidden = !isRace;

  if (isRace && telemetrySuite && state.stintAnalytics) {
    const drvA = state.drivers.find((d) => d.driver_number === Number(state.driverANum));
    const drvB = state.drivers.find((d) => d.driver_number === Number(state.driverBNum));
    telemetrySuite.setRacePaceData(state.stintAnalytics, drvA, drvB);
  } else if (!isRace && telemetrySuite && state.syncedTelemetry) {
    telemetrySuite.renderStaticBuffers();
    telemetrySuite.scheduleOverlayRender();
  }

  if (motion) motion.refreshAll();
}

function syncZoomButtonsUI(activeKey = '') {
  document.querySelectorAll('.zoom-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-zoom') === activeKey);
  });
}

/* ==========================================================================
   SESSION TIMING TOWER & CORNER APEX SPEED AUDIT TABLE
   ========================================================================== */
function renderTimingTower() {
  const container = document.getElementById('timing-tower-body');
  const countLbl = document.getElementById('tower-count-label');
  if (!container) return;

  const rows = state.classification;
  if (countLbl) countLbl.textContent = `${rows.length} CLASSIFIED`;

  if (!rows.length) {
    container.innerHTML = `<p class="tabular" style="padding:0.75rem">No timed laps recorded.</p>`;
    return;
  }

  const tbody = rows
    .map((r) => {
      const isA = r.driverNumber === Number(state.driverANum);
      const isB = r.driverNumber === Number(state.driverBNum);
      const cls = isA ? 'tower-row is-driver-a' : isB ? 'tower-row is-driver-b' : 'tower-row';
      const gapStr = r.pos === 1 ? 'INTERVAL' : `+${r.gapSec.toFixed(3)}s`;
      const dot = compoundDotHex(r.compound);
      return `
        <tr class="${cls}" data-driver-num="${r.driverNumber}" title="Click to load #${r.driverNumber} ${escapeHtml(r.acronym)} as Comparator Driver B">
          <td class="tabular">P${r.pos}</td>
          <td class="tabular"><strong>#${String(r.driverNumber).padStart(2, '0')} ${escapeHtml(r.acronym)}</strong></td>
          <td class="num tabular">${formatLapTime(r.bestLap)}</td>
          <td class="num tabular">${gapStr}</td>
          <td class="num tabular"><span class="compound-dot" style="display:inline-block;background:${dot}"></span> ${escapeHtml(r.compound.slice(0, 1))}</td>
        </tr>
      `;
    })
    .join('');

  container.innerHTML = `
    <table class="tower-table">
      <thead>
        <tr>
          <th>POS</th>
          <th>DRIVER</th>
          <th class="num">BEST</th>
          <th class="num">GAP</th>
          <th class="num">TYR</th>
        </tr>
      </thead>
      <tbody>${tbody}</tbody>
    </table>
  `;

  container.querySelectorAll('.tower-row').forEach((tr) => {
    tr.addEventListener('click', async () => {
      const num = Number(tr.getAttribute('data-driver-num'));
      if (!num || num === Number(state.driverANum)) return;
      state.driverBNum = num;
      state.selectedLapNumB = 'best';
      populateDriverAndLapSelectors();
      renderTimingTower();
      const reqId = ++state.requestId;
      await updateDriversTelemetryAndViews(reqId);
    });
  });
}

function renderCornerApexTable(syncedModel, drvA, drvB) {
  const wrap = document.getElementById('corner-apex-body');
  const tag = document.getElementById('corner-count-tag');
  if (!wrap) return;

  const corners = syncedModel?.corners || [];
  if (tag) tag.textContent = `${corners.length} CORNERS`;

  if (!corners.length) {
    wrap.innerHTML = `<p class="tabular" style="padding:0.65rem;font-size:0.74rem">No heavy braking apexes detected.</p>`;
    return;
  }

  const rowsHtml = corners
    .map((c) => {
      const sign = c.deltaKmh > 0 ? '+' : '';
      const diffCls = c.deltaKmh >= 0 ? 'val-a' : 'val-b';
      return `
        <tr class="corner-row" data-corner-u="${c.u}" data-corner-idx="${c.index}" title="Click to zoom into ${c.label} (${c.distanceM}m)">
          <td class="tabular"><strong>${c.label}</strong> <span class="micro-label">${c.distanceM}m</span></td>
          <td class="num tabular val-a">${c.speedA}</td>
          <td class="num tabular val-b">${c.speedB}</td>
          <td class="num tabular ${diffCls}"><strong>${sign}${c.deltaKmh}</strong></td>
          <td class="num tabular">G${c.gearA}</td>
        </tr>
      `;
    })
    .join('');

  wrap.innerHTML = `
    <table class="data-table">
      <thead>
        <tr>
          <th>APEX</th>
          <th class="num">#${drvA?.driver_number || 44}</th>
          <th class="num">#${drvB?.driver_number || 'B'}</th>
          <th class="num">Δ KM/H</th>
          <th class="num">GEAR</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;

  wrap.querySelectorAll('.corner-row').forEach((tr) => {
    tr.addEventListener('click', () => {
      const u = Number(tr.getAttribute('data-corner-u'));
      const idx = Number(tr.getAttribute('data-corner-idx'));
      const u0 = Math.max(0, u - 0.055);
      const u1 = Math.min(1, u + 0.065);
      state.mode = 'qualifying';
      applyAnalysisModeUI();
      syncZoomButtonsUI('');
      telemetrySuite.setZoomWindow(u0, u1, false);
      trackMap.setZoomHighlight(u0, u1);
      telemetrySuite.setHoverIndex(idx, true);
    });
  });
}

/* ==========================================================================
   TOP DECK, DEBRIEF, DOSSIER CARDS, STINTS & MATTER.JS TOKENS
   ========================================================================== */
function renderEditorialNarrative({ lapA, lapB, drvA, drvB, dossier, primaryCompoundA }) {
  const s = state.activeSession;
  const circuitUpper = (s?.circuit_short_name || s?.location || 'CIRCUIT').toUpperCase();
  const countryTitle = s?.country_name || 'Grand Prix';
  const sessionUpper = (s?.session_name || 'SESSION').toUpperCase();

  const setTxt = (id, val) => {
    const el = document.getElementById(id);
    if (el) {
      el.classList.remove('is-loading');
      el.textContent = val;
    }
  };

  setTxt('masthead-coords', lookupCircuitCoords(s));
  setTxt('hero-season-tag', `FIA F1 // ${s?.year || state.year}`);
  setTxt('hero-session-code', sessionUpper);

  const dateStr = s?.date_start
    ? new Date(s.date_start).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase()
    : '';
  setTxt('hero-gp-kicker', `${circuitUpper} · ${dateStr} · KEY #${s?.session_key}`);
  setTxt('hero-event-title', `${countryTitle} GP — ${s?.session_name || 'Telemetry'}`);
  setTxt('hero-benchmark-tag', `#${drvA?.driver_number || 44} ${drvA?.name_acronym || 'HAM'} VS #${drvB?.driver_number || ''} ${drvB?.name_acronym || ''}`);
  setTxt('hero-circuit-name', `${circuitUpper} · ${Math.round(state.syncedTelemetry?.circuitLengthM || 0)}M`);

  const deltaSec = state.syncedTelemetry?.finalDeltaSec ?? ((lapA?.lap_duration || 0) - (lapB?.lap_duration || 0));
  setTxt('hero-delta-banner', `${formatDelta(deltaSec)} (L${lapA?.lap_number} VS L${lapB?.lap_number})`);
  setTxt('telemetry-watermark', `${drvA?.driver_number || 44} // ${circuitUpper} — ${formatLapTime(lapA?.lap_duration)}`);

  const legA = document.getElementById('legend-driver-a');
  const legB = document.getElementById('legend-driver-b');
  if (legA) legA.innerHTML = `<span class="swatch swatch--amber"></span>#${drvA?.driver_number || 44} ${escapeHtml(drvA?.name_acronym || 'A')} L${lapA?.lap_number || '-'} (${formatLapTime(lapA?.lap_duration)})`;
  if (legB) legB.innerHTML = `<span class="swatch swatch--slate"></span>#${drvB?.driver_number || '--'} ${escapeHtml(drvB?.name_acronym || 'B')} L${lapB?.lap_number || '-'} (${formatLapTime(lapB?.lap_duration)})`;

  const shareA = Math.round(state.syncedTelemetry?.dominanceShareA ?? 50);
  const shareB = 100 - shareA;
  setTxt('dom-share-a', `#${drvA?.driver_number || 44} ${drvA?.name_acronym || ''}: ${shareA}%`);
  setTxt('dom-share-b', `#${drvB?.driver_number || ''} ${drvB?.name_acronym || ''}: ${shareB}%`);
  setTxt('dom-circuit-length', `${Math.round(state.syncedTelemetry?.circuitLengthM || 0)} M`);
  const domFill = document.getElementById('dom-fill-a');
  if (domFill) domFill.style.width = `${shareA}%`;

  // KPI Strip
  setTxt('kpi-label-a', `#${drvA?.driver_number || 44} ${drvA?.name_acronym || ''} LAP L${lapA?.lap_number || '-'}`);
  setTxt('kpi-lap-a', formatLapTime(lapA?.lap_duration));
  setTxt('kpi-sub-a', drvA?.team_name || 'Telemetry A');

  setTxt('kpi-gap', formatDelta(deltaSec));
  setTxt('kpi-sub-gap', `vs #${drvB?.driver_number} ${drvB?.name_acronym || ''} (${formatLapTime(lapB?.lap_duration)})`);

  const vmax = dossier.aero.vmaxA || 0;
  const vmaxDiff = dossier.aero.vmaxA - dossier.aero.vmaxB;
  setTxt('kpi-vmax', vmax > 0 ? `${vmax} KM/H` : '--- KM/H');
  setTxt('kpi-sub-vmax', `Δ ${vmaxDiff >= 0 ? '+' : ''}${vmaxDiff} km/h · Peak -${state.syncedTelemetry?.stats.maxDecelGA.toFixed(1)}G`);

  const trackTempStr = Number.isFinite(dossier.weather.trackTemp)
    ? `${dossier.weather.trackTemp.toFixed(1)}°C`
    : 'N/A';
  setTxt('kpi-track-temp', trackTempStr);
  setTxt('kpi-sub-tyre', `${primaryCompoundA} · Air ${Number.isFinite(dossier.weather.airTemp) ? dossier.weather.airTemp.toFixed(1) + '°C' : '--'}`);
  setTxt('brief-meta-stamp', `500-PT INTEGRAL · ${state.syncedTelemetry?.corners?.length || 0} APEXES MAPPED`);

  const gapRelation = deltaSec <= 0 ? 'quicker than' : 'behind';
  const absGapMs = `${Math.abs(deltaSec).toFixed(3)}s`;
  const tokens = [
    { text: `Engineering correlation for ${s?.circuit_short_name || 'circuit'} (${s?.year || state.year} ${s?.session_name || 'Session'}):` },
    { text: `#${drvA?.driver_number || 44} ${drvA?.name_acronym || ''}`, highlight: true },
    { text: `clocked` },
    { text: formatLapTime(lapA?.lap_duration), highlight: true },
    { text: `on Lap ${lapA?.lap_number || '-'}, finishing` },
    { text: absGapMs, highlight: true },
    { text: `${gapRelation} #${drvB?.driver_number || ''} ${drvB?.name_acronym || ''} (${formatLapTime(lapB?.lap_duration)}). Peak terminal velocity reached` },
    { text: `${vmax} km/h`, highlight: true },
    { text: `with longitudinal braking deceleration peaking at` },
    { text: `${state.syncedTelemetry?.stats.maxDecelGA.toFixed(1)}G`, highlight: true },
    { text: `on ${primaryCompoundA} rubber over` },
    { text: `${trackTempStr}`, highlight: true },
    { text: 'asphalt.' }
  ];

  if (motion) motion.updateEngineeringBrief(tokens);
}

function renderTechnicalDossierCards(dossier, drvA, drvB) {
  const elSectors = document.getElementById('dossier-sectors-body');
  if (elSectors) {
    const { lapA, lapB, personalA, personalB, overallBest, potentialGainA } = dossier.sectors;
    const fmtSec = (v) => (Number.isFinite(v) && v < 200 ? v.toFixed(3) + 's' : '--.---');
    const rowSector = (label, vA, vB, purple) => {
      const diff = Number.isFinite(vA) && Number.isFinite(vB) ? vA - vB : NaN;
      const isPurpleA = Number.isFinite(vA) && Number.isFinite(purple) && Math.abs(vA - purple) < 0.0015;
      return `
        <tr>
          <td><strong>${label}</strong>${isPurpleA ? ' <span class="micro-label">[BEST]</span>' : ''}</td>
          <td class="num tabular val-a">${fmtSec(vA)}</td>
          <td class="num tabular val-b">${fmtSec(vB)}</td>
          <td class="num tabular">${Number.isFinite(diff) ? formatDelta(diff) : '---'}</td>
        </tr>
      `;
    };

    elSectors.innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>SEC</th>
            <th class="num">#${drvA?.driver_number || 44} ${escapeHtml(drvA?.name_acronym || 'A')}</th>
            <th class="num">#${drvB?.driver_number || ''} ${escapeHtml(drvB?.name_acronym || 'B')}</th>
            <th class="num">DELTA</th>
          </tr>
        </thead>
        <tbody>
          ${rowSector('S1', lapA?.duration_sector_1, lapB?.duration_sector_1, overallBest.s1)}
          ${rowSector('S2', lapA?.duration_sector_2, lapB?.duration_sector_2, overallBest.s2)}
          ${rowSector('S3', lapA?.duration_sector_3, lapB?.duration_sector_3, overallBest.s3)}
        </tbody>
      </table>
      <div>
        <div class="dossier-callout tabular">
          <span>#${drvA?.driver_number || 44} OPTIMAL</span>
          <strong>${personalA.theoretical ? formatLapTime(personalA.theoretical) : formatLapTime(lapA?.lap_duration)}</strong>
        </div>
        <div class="dossier-callout tabular">
          <span>#${drvB?.driver_number || ''} OPTIMAL</span>
          <strong>${personalB.theoretical ? formatLapTime(personalB.theoretical) : formatLapTime(lapB?.lap_duration)}</strong>
        </div>
        <div class="dossier-callout tabular">
          <span class="micro-label">UNREALIZED GAIN</span>
          <strong>-${potentialGainA.toFixed(3)}s</strong>
        </div>
      </div>
    `;
  }

  const elAero = document.getElementById('dossier-aero-body');
  if (elAero) {
    const { i1A, i1B, i2A, i2B, vmaxA, vmaxB, avgCornerA, avgCornerB, aeroTrimLabel } = dossier.aero;
    const scaleMax = Math.max(350, vmaxA, vmaxB, i2A, i2B);
    const barItem = (label, aVal, bVal) => {
      const wA = Math.min(100, Math.max(12, (aVal / scaleMax) * 100)).toFixed(1);
      const wB = Math.min(100, Math.max(12, (bVal / scaleMax) * 100)).toFixed(1);
      return `
        <div class="bar-row">
          <div class="bar-row__top tabular">
            <span>${label}</span>
            <span><strong class="val-a">${Math.round(aVal)}</strong> / <span class="val-b">${Math.round(bVal)}</span> km/h</span>
          </div>
          <div class="bar-dual-track" aria-hidden="true">
            <div class="bar-fill-a" style="width:${wA}%"></div>
            <div class="bar-fill-b" style="width:${wB}%"></div>
          </div>
        </div>
      `;
    };

    elAero.innerHTML = `
      <div class="bar-compare">
        ${barItem('INT 1 SPEED TRAP', i1A, i1B)}
        ${barItem('INT 2 SPEED TRAP', i2A, i2B)}
        ${barItem('FINISH LINE VMAX', vmaxA, vmaxB)}
        ${barItem('APEX MEAN (<195)', avgCornerA, avgCornerB)}
      </div>
      <div class="dossier-callout tabular">
        <span class="micro-label">TRIM PROFILE</span>
        <strong>${escapeHtml(aeroTrimLabel)}</strong>
      </div>
    `;
  }

  const elWeather = document.getElementById('dossier-weather-body');
  if (elWeather) {
    const w = dossier.weather;
    const deg = Math.round(w.windDirection || 0);
    const windSpd = Number.isFinite(w.windSpeed) ? `${w.windSpeed.toFixed(1)} m/s` : '-- m/s';
    const trkT = Number.isFinite(w.trackTemp) ? `${w.trackTemp.toFixed(1)}°C` : '--.-°C';
    const airT = Number.isFinite(w.airTemp) ? `${w.airTemp.toFixed(1)}°C` : '--.-°C';
    const hum = Number.isFinite(w.humidity) ? `${Math.round(w.humidity)}%` : '--%';
    const pres = Number.isFinite(w.pressure) ? `${w.pressure.toFixed(0)} mbar` : '---- mbar';
    const surface = w.rainfall > 0 ? 'WET / DAMP' : 'DRY ASPHALT';

    elWeather.innerHTML = `
      <div class="compass-box">
        <svg class="compass-svg" viewBox="0 0 120 120" role="img" aria-label="Wind vector ${deg} degrees">
          <circle cx="60" cy="60" r="50" fill="none" stroke="#141413" stroke-width="1.2" />
          <circle cx="60" cy="60" r="36" fill="none" stroke="rgba(20,20,19,0.18)" stroke-dasharray="2 4" />
          <text x="60" y="20" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="9" fill="#57534E">N</text>
          <text x="102" y="63" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="9" fill="#57534E">E</text>
          <text x="60" y="106" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="9" fill="#57534E">S</text>
          <text x="18" y="63" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="9" fill="#57534E">W</text>
          <g transform="rotate(${deg} 60 60)">
            <line x1="60" y1="86" x2="60" y2="28" stroke="#E85D04" stroke-width="2.6" />
            <polygon points="60,22 54,34 66,34" fill="#E85D04" />
            <circle cx="60" cy="60" r="3.5" fill="#141413" />
          </g>
        </svg>
        <div class="weather-metrics tabular">
          <div class="weather-stat"><span class="micro-label">TRACK</span><strong>${trkT}</strong></div>
          <div class="weather-stat"><span class="micro-label">AIR</span><strong>${airT}</strong></div>
          <div class="weather-stat"><span class="micro-label">WIND</span><strong>${windSpd}</strong></div>
          <div class="weather-stat"><span class="micro-label">HEADING</span><strong>${deg}°</strong></div>
        </div>
      </div>
      <div>
        <div class="dossier-callout tabular"><span>HUMIDITY / BARO</span><strong>${hum} · ${pres}</strong></div>
        <div class="dossier-callout tabular"><span class="micro-label">SURFACE</span><strong>${surface}</strong></div>
      </div>
    `;
  }

  renderStandingsCard();
}

function renderStandingsCard() {
  const elStandings = document.getElementById('dossier-standings-body');
  if (!elStandings) return;

  const st = state.standings;
  if (!st || !Array.isArray(st.drivers) || st.drivers.length === 0) {
    elStandings.innerHTML = `<p class="tabular">Standings unavailable for ${escapeHtml(state.year)}.</p>`;
    return;
  }

  const topFive = st.drivers.slice(0, 5);
  const is44InTopFive = topFive.some(
    (d) => d.Driver?.permanentNumber === '44' || d.Driver?.code === 'HAM'
  );
  const row44 = !is44InTopFive
    ? st.drivers.find((d) => d.Driver?.permanentNumber === '44' || d.Driver?.code === 'HAM')
    : null;
  const displayRows = row44 ? [...topFive.slice(0, 4), row44] : topFive;

  const rowsHtml = displayRows
    .map((entry) => {
      const code = entry.Driver?.code || entry.Driver?.familyName?.slice(0, 3).toUpperCase() || 'DRV';
      const num = entry.Driver?.permanentNumber || '';
      const team = entry.Constructors?.[0]?.name || '';
      const is44 = num === '44' || code === 'HAM';
      return `
        <tr class="${is44 ? 'row-highlight-44' : ''}">
          <td class="tabular">P${escapeHtml(entry.position)}</td>
          <td><strong>${escapeHtml(code)}</strong> <span class="micro-label">${escapeHtml(team)}</span></td>
          <td class="num tabular">${escapeHtml(entry.wins)}W</td>
          <td class="num tabular"><strong>${escapeHtml(entry.points)}</strong></td>
        </tr>
      `;
    })
    .join('');

  const topCon = (st.constructors || [])
    .slice(0, 2)
    .map((c) => `${c.Constructor?.name}: ${c.points}`)
    .join(' · ');

  elStandings.innerHTML = `
    <table class="data-table">
      <thead>
        <tr>
          <th>POS</th>
          <th>DRIVER (${escapeHtml(st.season)} R${escapeHtml(st.round)})</th>
          <th class="num">W</th>
          <th class="num">PTS</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <div class="dossier-callout tabular">
      <span class="micro-label">CONSTRUCTORS</span>
      <strong>${escapeHtml(topCon || 'Jolpica F1')}</strong>
    </div>
  `;
}

function renderStintShowcase(stintData) {
  const track = document.getElementById('stints-horizontal-track');
  const metaCount = document.getElementById('stints-meta-count');
  if (!track) return;

  const cards = stintData?.cards || [];
  if (metaCount) metaCount.textContent = `${cards.length} RECORDED STINTS · LEAST-SQUARES REGRESSION`;

  if (cards.length === 0) {
    track.innerHTML = `
      <article class="stint-card">
        <span class="micro-label">STINT TELEMETRY</span>
        <p class="tabular">No multi-stint compound data logged for this session.</p>
      </article>
    `;
    return;
  }

  const buildSparkSvg = (sparkLaps, role) => {
    if (!sparkLaps || sparkLaps.length < 2) {
      return `
        <svg class="stint-spark-svg" viewBox="0 0 280 64" aria-hidden="true">
          <line x1="14" y1="32" x2="266" y2="32" stroke="rgba(20,20,19,0.22)" stroke-dasharray="3 3" />
          <text x="140" y="36" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="9" fill="#57534E">SINGLE PUSH RUN</text>
        </svg>
      `;
    }
    const times = sparkLaps.map((s) => s.time);
    const minT = Math.min(...times);
    const maxT = Math.max(...times);
    const span = Math.max(0.35, maxT - minT);
    const pts = sparkLaps
      .map((s, idx) => {
        const x = 12 + (idx / (sparkLaps.length - 1)) * 256;
        const y = 52 - ((s.time - minT) / span) * 40;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
    const stroke = role === 'A' ? '#E85D04' : '#2B2D42';
    return `<svg class="stint-spark-svg" viewBox="0 0 280 64" aria-hidden="true"><polyline fill="none" stroke="${stroke}" stroke-width="2" points="${pts}" /></svg>`;
  };

  track.innerHTML = cards
    .map((c) => {
      const roleClass = c.role === 'A' ? 'stint-card--amber' : 'stint-card--slate';
      const dotHex = compoundDotHex(c.compound);
      const slopeText =
        c.degSlope !== null && c.sparkLaps.length >= 3
          ? `${c.degSlope >= 0 ? '+' : ''}${c.degSlope.toFixed(3)}s/L`
          : 'SHORT RUN';
      const pitNote = c.pitDuration ? `PIT L${c.pitLap}: ${c.pitDuration.toFixed(1)}s` : `START AGE: ${c.tyreAgeStart}L`;

      return `
        <article class="stint-card ${roleClass}">
          <div class="stint-card__top">
            <div>
              <span class="micro-label">#${c.driverNumber} ${escapeHtml(c.driverAcronym)} // STINT 0${c.stintNumber}</span>
              <h3 class="tabular" style="font-size:0.95rem">LAPS ${c.lapStart}–${c.lapEnd} (${c.lapCount}L)</h3>
            </div>
            <span class="compound-badge">
              <span class="compound-dot" style="background:${dotHex}"></span>
              ${escapeHtml(c.compound)}
            </span>
          </div>
          ${buildSparkSvg(c.sparkLaps, c.role)}
          <div class="stint-metrics-grid tabular">
            <div><span class="micro-label">BEST</span><strong>${c.bestLap ? formatLapTime(c.bestLap) : '--:--.---'}</strong></div>
            <div><span class="micro-label">SLOPE</span><strong>${slopeText}</strong></div>
            <div><span class="micro-label">PIT/AGE</span><strong>${escapeHtml(pitNote)}</strong></div>
          </div>
        </article>
      `;
    })
    .join('');
}

function populatePhysicsSpecs({ drvA, lapA, dossier, primaryCompoundA }) {
  if (!motion || !state.syncedTelemetry) return;
  const st = state.syncedTelemetry;
  const w = dossier.weather;

  motion.spawnPhysicsSpecs([
    { label: `#${drvA?.driver_number || 44} ${drvA?.name_acronym || 'HAM'} // ${formatLapTime(lapA?.lap_duration)}`, variant: 'amber' },
    { label: `DELTA // ${formatDelta(st.finalDeltaSec)}`, variant: 'charcoal' },
    { label: `COMPOUND // ${primaryCompoundA}`, variant: 'amber' },
    { label: `VMAX // ${dossier.aero.vmaxA} KM/H`, variant: 'charcoal' },
    { label: `BRAKE PEAK // -${st.stats.maxDecelGA.toFixed(1)} G`, variant: 'cream' },
    { label: `${st.aeroMode} // ${Math.round(st.stats.drsShareA)}% LAP`, variant: 'slate' },
    { label: `CORNERS // ${st.corners?.length || 0} APEXES`, variant: 'cream' },
    { label: `TRACK // ${Number.isFinite(w.trackTemp) ? w.trackTemp.toFixed(1) + '°C' : 'DRY'}`, variant: 'cream' },
    { label: `WIND // ${Number.isFinite(w.windSpeed) ? w.windSpeed.toFixed(1) + ' M/S' : 'CALM'}`, variant: 'slate' }
  ]);
}

/* ==========================================================================
   CORE PIPELINE EXECUTION
   ========================================================================== */
async function updateDriversTelemetryAndViews(reqId) {
  stopLapReplay();
  setTelemetryLoading(true);
  setNotice('');

  const drvA = state.drivers.find((d) => d.driver_number === Number(state.driverANum)) || state.drivers[0];
  const drvB = state.drivers.find((d) => d.driver_number === Number(state.driverBNum)) || state.drivers[1] || drvA;

  const lapA = resolveChosenLap(drvA?.driver_number, state.selectedLapNumA);
  const lapB = resolveChosenLap(drvB?.driver_number, state.selectedLapNumB);

  if (!lapA && !lapB) {
    setTelemetryLoading(false);
    setNotice('No clean timed laps recorded for the selected drivers in this session.');
    return;
  }

  const refLapA = lapA || lapB;
  const refLapB = lapB || lapA;

  try {
    const [telA, telB] = await Promise.all([
      fetchLapTelemetry(state.activeSession.session_key, refLapA.driver_number, refLapA),
      refLapB.driver_number === refLapA.driver_number && refLapB.lap_number === refLapA.lap_number
        ? Promise.resolve(null)
        : fetchLapTelemetry(state.activeSession.session_key, refLapB.driver_number, refLapB)
    ]);

    if (reqId !== state.requestId) return;

    const synced = buildSynchronizedTelemetry({
      carA: telA.carData,
      locA: telA.location,
      lapA: refLapA,
      carB: telB ? telB.carData : telA.carData,
      locB: telB ? telB.location : telA.location,
      lapB: refLapB
    });

    if (!synced) {
      setTelemetryLoading(false);
      setNotice('High-frequency car_data samples are unavailable for the selected lap.');
      return;
    }

    state.syncedTelemetry = synced;
    state.stintAnalytics = computeStintDegradation({
      stints: state.stints,
      laps: state.laps,
      pits: state.pits,
      drivers: state.drivers,
      driverANum: drvA.driver_number,
      driverBNum: drvB.driver_number
    });

    const matchingStintA = state.stints.find(
      (s) =>
        Number(s.driver_number) === drvA.driver_number &&
        Number(refLapA.lap_number) >= Number(s.lap_start) &&
        Number(refLapA.lap_number) <= Number(s.lap_end)
    );
    const primaryCompoundA = String(matchingStintA?.compound || state.stintAnalytics.cards[0]?.compound || 'SOFT').toUpperCase();

    const dossier = computeTechnicalDossier({
      laps: state.laps,
      drivers: state.drivers,
      weather: state.weather,
      lapA: refLapA,
      lapB: refLapB,
      syncedModel: synced,
      driverANum: drvA.driver_number,
      driverBNum: drvB.driver_number
    });

    updateHeroCircuitSvg(synced);
    if (motion) motion.animateCircuitPathDraw();

    syncZoomButtonsUI('all');
    telemetrySuite.setTelemetryData(synced, drvA, drvB);
    telemetrySuite.setRacePaceData(state.stintAnalytics, drvA, drvB);
    trackMap.setData(synced, drvA, drvB);

    let peakIdx = 0;
    for (let k = 1; k < synced.points.length; k++) {
      if (synced.points[k].a.speed > synced.points[peakIdx].a.speed) peakIdx = k;
    }
    state.replay.cursorFloat = peakIdx;
    renderTelemetryHud(synced, peakIdx, drvA, drvB);
    telemetrySuite.setHoverIndex(peakIdx, false);
    trackMap.setActiveIndex(peakIdx, false);

    renderTimingTower();
    renderCornerApexTable(synced, drvA, drvB);
    renderEditorialNarrative({ lapA: refLapA, lapB: refLapB, drvA, drvB, dossier, primaryCompoundA });
    renderTechnicalDossierCards(dossier, drvA, drvB);
    renderStintShowcase(state.stintAnalytics);
    populatePhysicsSpecs({ drvA, lapA: refLapA, dossier, primaryCompoundA });

    setTelemetryLoading(false);
    applyAnalysisModeUI();
    if (motion) motion.refreshAll();
  } catch (err) {
    if (reqId !== state.requestId) return;
    setTelemetryLoading(false);
    setNotice(`Telemetry stream error: ${err.message}`);
  }
}

async function loadActiveSessionBundle() {
  stopLapReplay();
  const reqId = ++state.requestId;
  state.selectedLapNumA = 'best';
  state.selectedLapNumB = 'best';
  setTelemetryLoading(true);
  setNotice('');

  const sessionKey = state.activeSession.session_key;

  try {
    const [drivers, laps, context] = await Promise.all([
      fetchSessionDrivers(sessionKey),
      fetchSessionLaps(sessionKey),
      fetchSessionContext(sessionKey)
    ]);

    if (reqId !== state.requestId) return;

    state.drivers = drivers;
    state.laps = laps;
    state.stints = context.stints;
    state.pits = context.pits;
    state.weather = context.weather;
    state.classification = buildSessionClassification(laps, drivers, context.stints);

    const has44 = drivers.some((d) => d.driver_number === 44);
    if (has44 && !drivers.some((d) => d.driver_number === Number(state.driverANum))) {
      state.driverANum = 44;
    } else if (!drivers.some((d) => d.driver_number === Number(state.driverANum))) {
      state.driverANum = drivers[0]?.driver_number || 44;
    }

    state.driverBNum = pickDefaultComparator(laps, drivers, state.driverANum);
    populateDriverAndLapSelectors();
    renderTimingTower();

    await updateDriversTelemetryAndViews(reqId);
  } catch (err) {
    if (reqId !== state.requestId) return;
    setTelemetryLoading(false);
    setNotice(`Unable to load session #${sessionKey}: ${err.message}`);
  }
}

function bindControls() {
  const selYear = document.getElementById('select-year');
  const selGp = document.getElementById('select-gp');
  const selSession = document.getElementById('select-session');
  const selDrvA = document.getElementById('select-driver-a');
  const selDrvB = document.getElementById('select-driver-b');
  const selLapA = document.getElementById('select-lap-a');
  const selLapB = document.getElementById('select-lap-b');
  const btnQuali = document.getElementById('mode-qualifying');
  const btnRace = document.getElementById('mode-race');
  const btnBackLap = document.getElementById('btn-back-to-lap');
  const btnPlay = document.getElementById('btn-play-lap');
  const btnResetPlay = document.getElementById('btn-reset-play');
  const selPlaySpeed = document.getElementById('select-play-speed');
  const btnClearCache = document.getElementById('btn-clear-cache');

  if (selYear) {
    selYear.addEventListener('change', async () => {
      const yr = Number(selYear.value);
      state.year = yr;
      setTelemetryLoading(true);
      try {
        const [sessions, standings] = await Promise.all([
          fetchSessionsByYear(yr),
          fetchChampionshipStandings(yr)
        ]);
        state.sessionsByYear = sessions;
        state.standings = standings;
        state.meetings = groupSessionsIntoMeetings(sessions);

        const lastMeeting = state.meetings[state.meetings.length - 1];
        if (lastMeeting) {
          state.activeMeetingKey = lastMeeting.meetingKey;
          state.activeSession =
            lastMeeting.sessions.find((s) =>
              state.mode === 'race' ? s.session_name === 'Race' : s.session_name === 'Qualifying'
            ) || lastMeeting.sessions[lastMeeting.sessions.length - 1];
          state.driverANum = 44;
          populateYearAndCalendarControls();
          renderStandingsCard();
          await loadActiveSessionBundle();
        }
      } catch (err) {
        setTelemetryLoading(false);
        setNotice(`Season calendar error: ${err.message}`);
      }
    });
  }

  if (selGp) {
    selGp.addEventListener('change', async () => {
      const mk = Number(selGp.value);
      const meeting = state.meetings.find((m) => m.meetingKey === mk);
      if (!meeting) return;
      state.activeMeetingKey = mk;
      state.activeSession =
        meeting.sessions.find((s) =>
          state.mode === 'race' ? s.session_name === 'Race' : s.session_name === 'Qualifying'
        ) || meeting.sessions[meeting.sessions.length - 1];
      populateYearAndCalendarControls();
      await loadActiveSessionBundle();
    });
  }

  if (selSession) {
    selSession.addEventListener('change', async () => {
      const sk = Number(selSession.value);
      const found = state.sessionsByYear.find((s) => Number(s.session_key) === sk);
      if (!found) return;
      state.activeSession = found;
      await loadActiveSessionBundle();
    });
  }

  if (selDrvA) {
    selDrvA.addEventListener('change', async () => {
      state.driverANum = Number(selDrvA.value);
      state.selectedLapNumA = 'best';
      populateDriverAndLapSelectors();
      const reqId = ++state.requestId;
      await updateDriversTelemetryAndViews(reqId);
    });
  }

  if (selDrvB) {
    selDrvB.addEventListener('change', async () => {
      state.driverBNum = Number(selDrvB.value);
      state.selectedLapNumB = 'best';
      populateDriverAndLapSelectors();
      const reqId = ++state.requestId;
      await updateDriversTelemetryAndViews(reqId);
    });
  }

  if (selLapA) {
    selLapA.addEventListener('change', async () => {
      state.selectedLapNumA = selLapA.value;
      const reqId = ++state.requestId;
      await updateDriversTelemetryAndViews(reqId);
    });
  }

  if (selLapB) {
    selLapB.addEventListener('change', async () => {
      state.selectedLapNumB = selLapB.value;
      const reqId = ++state.requestId;
      await updateDriversTelemetryAndViews(reqId);
    });
  }

  if (btnQuali) {
    btnQuali.addEventListener('click', () => {
      state.mode = 'qualifying';
      applyAnalysisModeUI();
    });
  }

  if (btnRace) {
    btnRace.addEventListener('click', () => {
      state.mode = 'race';
      applyAnalysisModeUI();
    });
  }

  if (btnBackLap) {
    btnBackLap.addEventListener('click', () => {
      state.mode = 'qualifying';
      applyAnalysisModeUI();
    });
  }

  // Replay Transport
  if (btnPlay) btnPlay.addEventListener('click', toggleLapReplay);
  if (btnResetPlay) {
    btnResetPlay.addEventListener('click', () => {
      stopLapReplay();
      state.replay.cursorFloat = 0;
      if (state.syncedTelemetry) {
        const drvA = state.drivers.find((d) => d.driver_number === Number(state.driverANum));
        const drvB = state.drivers.find((d) => d.driver_number === Number(state.driverBNum));
        telemetrySuite.setHoverIndex(0, false);
        trackMap.setActiveIndex(0, false);
        renderTelemetryHud(state.syncedTelemetry, 0, drvA, drvB);
      }
    });
  }
  if (selPlaySpeed) {
    selPlaySpeed.addEventListener('change', () => {
      state.replay.speed = Number(selPlaySpeed.value) || 1.0;
    });
  }

  // Sector Zoom Buttons (FULL / S1 / S2 / S3)
  document.querySelectorAll('.zoom-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.syncedTelemetry) return;
      const z = btn.getAttribute('data-zoom');
      const s1U = state.syncedTelemetry.s1Index / (state.syncedTelemetry.numPoints - 1);
      const s2U = state.syncedTelemetry.s2Index / (state.syncedTelemetry.numPoints - 1);

      let u0 = 0;
      let u1 = 1;
      if (z === 's1') { u0 = 0; u1 = s1U; }
      else if (z === 's2') { u0 = s1U; u1 = s2U; }
      else if (z === 's3') { u0 = s2U; u1 = 1; }

      syncZoomButtonsUI(z);
      telemetrySuite.setZoomWindow(u0, u1, false);
      trackMap.setZoomHighlight(u0, u1);
    });
  });

  // Track Map Coloring Modes
  document.querySelectorAll('.track-mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-track-mode');
      document.querySelectorAll('.track-mode-btn').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
      const titleEl = document.getElementById('track-map-title');
      if (titleEl) {
        if (mode === 'speed') titleEl.textContent = 'Circuit Velocity Heatmap';
        else if (mode === 'braking') titleEl.textContent = 'Braking & Decel Zones';
        else titleEl.textContent = 'Circuit Dominance Map';
      }
      if (trackMap) trackMap.setMode(mode);
    });
  });

  if (btnClearCache) {
    btnClearCache.addEventListener('click', () => {
      purgeLocalCache();
      const el = document.getElementById('footer-cache-stat');
      if (el) el.textContent = 'CACHE: 0 ENTRIES (PURGED)';
    });
  }
}

async function bootstrap() {
  onApiStatus(({ state: st, label, cacheCount }) => {
    const dot = document.getElementById('api-status-dot');
    const txt = document.getElementById('api-status-text');
    const footStat = document.getElementById('footer-cache-stat');
    if (dot) dot.className = `status-dot is-${st}`;
    if (txt) txt.textContent = label;
    if (footStat) footStat.textContent = `CACHE: ${cacheCount} ENTRIES`;
  });

  motion = new EditorialMotionController();

  telemetrySuite = new TelemetryCanvasSuite({
    onScrub: (idx) => {
      if (!state.syncedTelemetry) return;
      state.replay.cursorFloat = idx;
      const drvA = state.drivers.find((d) => d.driver_number === Number(state.driverANum));
      const drvB = state.drivers.find((d) => d.driver_number === Number(state.driverBNum));
      renderTelemetryHud(state.syncedTelemetry, idx, drvA, drvB);
      if (trackMap) trackMap.setActiveIndex(idx, false);
    },
    onZoomChange: (u0, u1) => {
      const isFull = u0 <= 0.005 && u1 >= 0.995;
      syncZoomButtonsUI(isFull ? 'all' : '');
      if (trackMap) trackMap.setZoomHighlight(u0, u1);
    },
    onSelectRaceLap: async (item) => {
      if (!item || !item.rawLap || !isValidTimedLap(item.rawLap)) return;
      if (item.role === 'A') {
        state.selectedLapNumA = String(item.lapNumber);
      } else {
        state.selectedLapNumB = String(item.lapNumber);
      }
      populateDriverAndLapSelectors();
      state.mode = 'qualifying';
      applyAnalysisModeUI();
      const reqId = ++state.requestId;
      await updateDriversTelemetryAndViews(reqId);
    }
  });

  trackMap = new TrackMapCanvas({
    canvas: document.getElementById('canvas-track-map'),
    onScrub: (idx) => {
      if (!state.syncedTelemetry) return;
      state.replay.cursorFloat = idx;
      const drvA = state.drivers.find((d) => d.driver_number === Number(state.driverANum));
      const drvB = state.drivers.find((d) => d.driver_number === Number(state.driverBNum));
      renderTelemetryHud(state.syncedTelemetry, idx, drvA, drvB);
      if (telemetrySuite) telemetrySuite.setHoverIndex(idx, false);
    }
  });

  bindControls();

  const footStat = document.getElementById('footer-cache-stat');
  if (footStat) footStat.textContent = `CACHE: ${getCacheCount()} ENTRIES`;

  try {
    const initial = await resolveInitialVerifiedSession();
    state.year = initial.year;
    state.sessionsByYear = initial.sessions;
    state.activeSession = initial.activeSession;
    state.meetings = groupSessionsIntoMeetings(initial.sessions);
    state.activeMeetingKey = Number(initial.activeSession.meeting_key);
    state.driverANum = 44;

    populateYearAndCalendarControls();

    fetchChampionshipStandings(state.year).then((st) => {
      state.standings = st;
      renderStandingsCard();
      if (motion) motion.refreshAll();
    });

    await loadActiveSessionBundle();
  } catch (err) {
    setTelemetryLoading(false);
    setNotice(`Initialization error: ${err.message}`);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
