/**
 * TELEMETRY // 44 — Motorsport Telemetry Mathematics & Signal Processing
 * Trapezoidal velocity integration, 500-point uniform distance resampling,
 * exact cumulative time delta Δt(d), corner apex Vmin detection, session tower,
 * theoretical best lap, aero efficiency, and stint degradation regression.
 */

import { isValidTimedLap } from './api.js';

export const RESAMPLE_POINTS = 500;
const G_ACCEL = 9.80665;

export function formatLapTime(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '--:--.---';
  const totalMs = Math.round(seconds * 1000);
  const mins = Math.floor(totalMs / 60000);
  const remMs = totalMs - mins * 60000;
  const secs = Math.floor(remMs / 1000);
  const ms = remMs % 1000;
  return `${mins}:${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

export function formatDelta(deltaSec, showUnit = true) {
  if (!Number.isFinite(deltaSec)) return '---';
  const sign = deltaSec > 0.0004 ? '+' : deltaSec < -0.0004 ? '-' : '±';
  const abs = Math.abs(deltaSec).toFixed(3);
  return `${sign}${abs}${showUnit ? 's' : ''}`;
}

export function pickFastestValidLap(laps, driverNumber) {
  const num = Number(driverNumber);
  const candidates = (laps || []).filter(
    (l) => Number(l.driver_number) === num && isValidTimedLap(l)
  );
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.lap_duration - b.lap_duration);
  return candidates[0];
}

/**
 * List all clean timed laps for a driver (chronological, tagged with compound & personal best).
 */
export function listDriverTimedLaps(laps, stints, driverNumber) {
  const num = Number(driverNumber);
  const driverStints = (stints || []).filter((s) => Number(s.driver_number) === num);
  const valid = (laps || [])
    .filter((l) => Number(l.driver_number) === num && isValidTimedLap(l))
    .sort((a, b) => Number(a.lap_number) - Number(b.lap_number));

  if (!valid.length) return [];
  const bestTime = Math.min(...valid.map((l) => l.lap_duration));

  return valid.map((l) => {
    const st = driverStints.find(
      (s) => Number(l.lap_number) >= Number(s.lap_start) && Number(l.lap_number) <= Number(s.lap_end)
    );
    const compound = st?.compound ? String(st.compound).toUpperCase().slice(0, 3) : '---';
    return {
      lapNumber: Number(l.lap_number),
      duration: l.lap_duration,
      compound,
      isBest: Math.abs(l.lap_duration - bestTime) < 0.0005,
      rawLap: l
    };
  });
}

/**
 * Build full session classification leaderboard (P1..P20) from clean timed laps.
 */
export function buildSessionClassification(laps, drivers, stints) {
  const drvMap = new Map((drivers || []).map((d) => [d.driver_number, d]));
  const bestByDriver = new Map();
  const countByDriver = new Map();

  for (const lap of laps || []) {
    const num = Number(lap.driver_number);
    if (typeof lap.lap_duration === 'number') {
      countByDriver.set(num, (countByDriver.get(num) || 0) + 1);
    }
    if (!isValidTimedLap(lap)) continue;
    const prev = bestByDriver.get(num);
    if (!prev || lap.lap_duration < prev.lap_duration) {
      bestByDriver.set(num, lap);
    }
  }

  const rows = Array.from(bestByDriver.entries())
    .sort((a, b) => a[1].lap_duration - b[1].lap_duration)
    .map(([num, lap], idx) => {
      const drv = drvMap.get(num);
      const st = (stints || []).find(
        (s) =>
          Number(s.driver_number) === num &&
          Number(lap.lap_number) >= Number(s.lap_start) &&
          Number(lap.lap_number) <= Number(s.lap_end)
      );
      return {
        pos: idx + 1,
        driverNumber: num,
        acronym: drv?.name_acronym || `#${num}`,
        teamName: drv?.team_name || '',
        bestLap: lap.lap_duration,
        lapNumber: lap.lap_number,
        compound: st?.compound ? String(st.compound).toUpperCase() : 'SOFT',
        totalLaps: countByDriver.get(num) || 1
      };
    });

  const leaderTime = rows[0]?.bestLap || 0;
  for (const r of rows) {
    r.gapSec = r.pos === 1 ? 0 : r.bestLap - leaderTime;
  }
  return rows;
}

export function pickDefaultComparator(laps, drivers, driverANumber = 44) {
  const bestByDriver = new Map();
  for (const lap of laps || []) {
    if (!isValidTimedLap(lap)) continue;
    const num = Number(lap.driver_number);
    if (num === Number(driverANumber)) continue;
    const prev = bestByDriver.get(num);
    if (!prev || lap.lap_duration < prev.lap_duration) {
      bestByDriver.set(num, lap);
    }
  }
  const ranked = Array.from(bestByDriver.entries()).sort(
    (a, b) => a[1].lap_duration - b[1].lap_duration
  );
  if (ranked.length > 0) return ranked[0][0];
  const fallback = (drivers || []).find((d) => d.driver_number !== Number(driverANumber));
  return fallback ? fallback.driver_number : Number(driverANumber);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function findBracketIndex(arr, key, target) {
  let lo = 0;
  let hi = arr.length - 2;
  if (target <= arr[0][key]) return 0;
  if (target >= arr[arr.length - 1][key]) return Math.max(0, arr.length - 2);

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const vMid = arr[mid][key];
    const vNext = arr[mid + 1][key];
    if (target >= vMid && target <= vNext) return mid;
    if (target < vMid) hi = mid - 1;
    else lo = mid + 1;
  }
  return Math.max(0, Math.min(arr.length - 2, lo));
}

export function integrateCarTelemetry(carData, lap) {
  if (!Array.isArray(carData) || carData.length < 4 || !lap) return null;

  const lapStartMs = new Date(lap.date_start).getTime();
  const lapDurationSec = Number(lap.lap_duration);
  if (!Number.isFinite(lapStartMs) || !Number.isFinite(lapDurationSec) || lapDurationSec <= 0) {
    return null;
  }

  const hasClassicDrs = carData.some((s) => s.drs !== null && s.drs !== undefined && Number(s.drs) > 0);
  const parsed = [];

  for (const raw of carData) {
    const ms = new Date(raw.date).getTime();
    if (!Number.isFinite(ms)) continue;
    const relT = (ms - lapStartMs) / 1000;
    if (relT < -0.6 || relT > lapDurationSec + 0.8) continue;

    const speed = Math.max(0, Number(raw.speed) || 0);
    const throttle = Math.min(100, Math.max(0, Number(raw.throttle) || 0));
    const rawBrake = Number(raw.brake) || 0;
    const brake = rawBrake === 1 ? 100 : Math.min(100, Math.max(0, rawBrake));
    const gear = Math.min(8, Math.max(0, Math.round(Number(raw.n_gear) || 0)));
    const rpm = Math.max(0, Number(raw.rpm) || 0);
    const drsVal = raw.drs === null || raw.drs === undefined ? null : Number(raw.drs);
    const drsActive = hasClassicDrs
      ? (drsVal !== null && drsVal >= 10)
      : (throttle >= 97 && brake === 0 && speed >= 265);

    parsed.push({
      t: relT,
      speed,
      vMs: speed / 3.6,
      throttle,
      brake,
      gear,
      rpm,
      drsVal,
      drsActive,
      aeroMode: hasClassicDrs ? 'DRS' : 'SL-AERO'
    });
  }

  if (parsed.length < 4) return null;
  parsed.sort((a, b) => a.t - b.t);

  const clean = [];
  for (const pt of parsed) {
    if (pt.t < 0 || pt.t > lapDurationSec) continue;
    if (clean.length > 0 && pt.t - clean[clean.length - 1].t < 0.005) continue;
    clean.push({ ...pt });
  }
  if (clean.length < 3) return null;

  if (clean[0].t > 0.001) clean.unshift({ ...clean[0], t: 0 });
  else clean[0].t = 0;

  const last = clean[clean.length - 1];
  if (lapDurationSec - last.t > 0.001) clean.push({ ...last, t: lapDurationSec });
  else last.t = lapDurationSec;

  let cumDist = 0;
  clean[0].dist = 0;
  clean[0].rawG = 0;

  for (let i = 1; i < clean.length; i++) {
    const dt = clean[i].t - clean[i - 1].t;
    const stepDist = Math.max(0.01, 0.5 * (clean[i].vMs + clean[i - 1].vMs) * dt);
    cumDist += stepDist;
    clean[i].dist = cumDist;
    const rawG = dt > 0.02 ? ((clean[i].vMs - clean[i - 1].vMs) / dt) / G_ACCEL : clean[i - 1].rawG;
    clean[i].rawG = Math.max(-6.2, Math.min(2.8, rawG));
  }

  const totalDistance = cumDist;
  for (let i = 0; i < clean.length; i++) {
    const gPrev = clean[Math.max(0, i - 1)].rawG;
    const gCurr = clean[i].rawG;
    const gNext = clean[Math.min(clean.length - 1, i + 1)].rawG;
    clean[i].lonG = 0.25 * gPrev + 0.5 * gCurr + 0.25 * gNext;
    clean[i].u = totalDistance > 0 ? clean[i].dist / totalDistance : i / (clean.length - 1);
  }

  return {
    samples: clean,
    totalDistance,
    lapDuration: lapDurationSec,
    aeroMode: hasClassicDrs ? 'DRS' : 'SL-AERO'
  };
}

function prepareLocationSamples(locationData, lap) {
  if (!Array.isArray(locationData) || locationData.length < 4 || !lap) return [];
  const startMs = new Date(lap.date_start).getTime();
  const dur = Number(lap.lap_duration);
  const pts = [];

  for (const item of locationData) {
    const ms = new Date(item.date).getTime();
    if (!Number.isFinite(ms)) continue;
    const t = (ms - startMs) / 1000;
    if (t < -0.8 || t > dur + 1.0) continue;
    if (typeof item.x !== 'number' || typeof item.y !== 'number') continue;
    pts.push({ t, x: item.x, y: item.y, z: Number(item.z) || 0 });
  }
  pts.sort((a, b) => a.t - b.t);
  const deduped = [];
  for (const p of pts) {
    if (deduped.length === 0 || p.t - deduped[deduped.length - 1].t >= 0.005) {
      deduped.push(p);
    }
  }
  return deduped;
}

function sampleCarAtNormalizedDistance(integrated, uTarget) {
  const arr = integrated.samples;
  const idx = findBracketIndex(arr, 'u', uTarget);
  const a = arr[idx];
  const b = arr[idx + 1] || a;
  const span = b.u - a.u;
  const alpha = span > 1e-9 ? Math.min(1, Math.max(0, (uTarget - a.u) / span)) : 0;

  return {
    t: lerp(a.t, b.t, alpha),
    dist: lerp(a.dist, b.dist, alpha),
    speed: lerp(a.speed, b.speed, alpha),
    throttle: lerp(a.throttle, b.throttle, alpha),
    brake: lerp(a.brake, b.brake, alpha),
    rpm: lerp(a.rpm, b.rpm, alpha),
    lonG: lerp(a.lonG, b.lonG, alpha),
    gear: alpha < 0.5 ? a.gear : b.gear,
    drsActive: alpha < 0.5 ? a.drsActive : b.drsActive
  };
}

function sampleLocationAtTime(locSamples, tTarget) {
  if (!locSamples || locSamples.length === 0) return { x: 0, y: 0, z: 0 };
  if (locSamples.length === 1) return { x: locSamples[0].x, y: locSamples[0].y, z: locSamples[0].z };
  const idx = findBracketIndex(locSamples, 't', tTarget);
  const a = locSamples[idx];
  const b = locSamples[idx + 1] || a;
  const span = b.t - a.t;
  const alpha = span > 1e-6 ? Math.min(1, Math.max(0, (tTarget - a.t) / span)) : 0;
  return {
    x: lerp(a.x, b.x, alpha),
    y: lerp(a.y, b.y, alpha),
    z: lerp(a.z, b.z, alpha)
  };
}

/**
 * Automatically detect significant braking / cornering velocity minima (Apex Vmin)
 * along the 500-point lap so engineers can inspect and click corners C1..Cn.
 */
export function detectCornerApexes(points) {
  if (!points || points.length < 30) return [];
  const radius = 8;
  const rawApexes = [];

  for (let k = radius; k < points.length - radius; k++) {
    const vCurr = points[k].a.speed;
    if (vCurr > 255) continue; // Ignore high-speed kinks on straights

    let isLocalMin = true;
    let peakBefore = vCurr;
    let peakAfter = vCurr;

    for (let j = k - radius; j <= k + radius; j++) {
      if (j !== k && points[j].a.speed < vCurr - 0.3) {
        isLocalMin = false;
        break;
      }
    }
    if (!isLocalMin) continue;

    for (let j = Math.max(0, k - 22); j <= k; j++) {
      if (points[j].a.speed > peakBefore) peakBefore = points[j].a.speed;
    }
    for (let j = k; j <= Math.min(points.length - 1, k + 22); j++) {
      if (points[j].a.speed > peakAfter) peakAfter = points[j].a.speed;
    }

    // Require meaningful deceleration into apex and acceleration out
    if (peakBefore - vCurr >= 18 && peakAfter - vCurr >= 14) {
      if (rawApexes.length > 0 && k - rawApexes[rawApexes.length - 1].index < 14) {
        if (vCurr < rawApexes[rawApexes.length - 1].speedA) {
          rawApexes[rawApexes.length - 1] = buildApexEntry(points, k);
        }
      } else {
        rawApexes.push(buildApexEntry(points, k));
      }
    }
  }

  return rawApexes.map((ap, i) => ({
    ...ap,
    cornerNumber: i + 1,
    label: `C${i + 1}`
  }));
}

function buildApexEntry(points, k) {
  // Search ±4 nodes around k for Driver B's true minimum speed in the same corner
  let minB = points[k].b.speed;
  for (let j = Math.max(0, k - 4); j <= Math.min(points.length - 1, k + 4); j++) {
    if (points[j].b.speed < minB) minB = points[j].b.speed;
  }
  const speedA = Math.round(points[k].a.speed);
  const speedB = Math.round(minB);
  return {
    index: k,
    u: points[k].u,
    distanceM: Math.round(points[k].distanceM),
    speedA,
    speedB,
    deltaKmh: speedA - speedB,
    gearA: points[k].a.gear
  };
}

export function buildSynchronizedTelemetry({
  carA,
  locA,
  lapA,
  carB,
  locB,
  lapB,
  numPoints = RESAMPLE_POINTS
}) {
  const intA = integrateCarTelemetry(carA, lapA);
  const intB = integrateCarTelemetry(carB, lapB);
  if (!intA && !intB) return null;

  const primaryA = intA || intB;
  const primaryB = intB || intA;

  const prepLocA = prepareLocationSamples(locA, lapA);
  const prepLocB = prepareLocationSamples(locB, lapB);
  const refLoc = prepLocA.length >= prepLocB.length ? prepLocA : prepLocB;
  const refTime = prepLocA.length >= prepLocB.length ? primaryA : primaryB;

  const referenceLength = 0.5 * (primaryA.totalDistance + primaryB.totalDistance);
  const points = new Array(numPoints);

  let maxSpeedA = 0;
  let maxSpeedB = 0;
  let maxDecelGA = 0;
  let maxDecelGB = 0;
  let drsNodesA = 0;
  let drsNodesB = 0;
  let minDelta = Infinity;
  let maxDelta = -Infinity;

  for (let k = 0; k < numPoints; k++) {
    const u = k / (numPoints - 1);
    const sA = sampleCarAtNormalizedDistance(primaryA, u);
    const sB = sampleCarAtNormalizedDistance(primaryB, u);
    const deltaT = sA.t - sB.t;

    const xyRef = sampleLocationAtTime(refLoc, sampleCarAtNormalizedDistance(refTime, u).t);
    const xyA = prepLocA.length > 2 ? sampleLocationAtTime(prepLocA, sA.t) : xyRef;
    const xyB = prepLocB.length > 2 ? sampleLocationAtTime(prepLocB, sB.t) : xyRef;

    if (sA.speed > maxSpeedA) maxSpeedA = sA.speed;
    if (sB.speed > maxSpeedB) maxSpeedB = sB.speed;
    if (-sA.lonG > maxDecelGA) maxDecelGA = -sA.lonG;
    if (-sB.lonG > maxDecelGB) maxDecelGB = -sB.lonG;
    if (sA.drsActive) drsNodesA++;
    if (sB.drsActive) drsNodesB++;
    if (deltaT < minDelta) minDelta = deltaT;
    if (deltaT > maxDelta) maxDelta = deltaT;

    points[k] = {
      index: k,
      u,
      distanceM: u * referenceLength,
      deltaT,
      x: xyRef.x,
      y: xyRef.y,
      a: { ...sA, x: xyA.x, y: xyA.y },
      b: { ...sB, x: xyB.x, y: xyB.y },
      microLeader: 'A'
    };
  }

  let domCountA = 0;
  const win = 5;
  for (let k = 0; k < numPoints; k++) {
    const k0 = Math.max(0, k - win);
    const k1 = Math.min(numPoints - 1, k + win);
    const slope = points[k1].deltaT - points[k0].deltaT;
    const aFaster = Math.abs(slope) > 0.0015 ? slope < 0 : points[k].a.speed >= points[k].b.speed;
    points[k].microLeader = aFaster ? 'A' : 'B';
    if (aFaster) domCountA++;
  }

  const s1Dur = Number(lapA?.duration_sector_1) || primaryA.lapDuration * 0.33;
  const s2Dur = Number(lapA?.duration_sector_2) || primaryA.lapDuration * 0.34;
  let s1Index = Math.round(numPoints * 0.33);
  let s2Index = Math.round(numPoints * 0.67);
  for (let k = 0; k < numPoints; k++) {
    if (points[k].a.t <= s1Dur) s1Index = k;
    if (points[k].a.t <= s1Dur + s2Dur) s2Index = k;
  }

  const corners = detectCornerApexes(points);

  return {
    points,
    corners,
    numPoints,
    circuitLengthM: referenceLength,
    lapDurationA: primaryA.lapDuration,
    lapDurationB: primaryB.lapDuration,
    aeroMode: primaryA.aeroMode,
    finalDeltaSec: (lapA?.lap_duration || primaryA.lapDuration) - (lapB?.lap_duration || primaryB.lapDuration),
    minDelta,
    maxDelta,
    s1Index,
    s2Index,
    dominanceShareA: (domCountA / numPoints) * 100,
    stats: {
      maxSpeedA,
      maxSpeedB,
      maxDecelGA: Math.min(6.4, Math.max(2.0, maxDecelGA)),
      maxDecelGB: Math.min(6.4, Math.max(2.0, maxDecelGB)),
      drsShareA: (drsNodesA / numPoints) * 100,
      drsShareB: (drsNodesB / numPoints) * 100
    }
  };
}

export function computeTechnicalDossier({
  laps,
  drivers,
  weather,
  lapA,
  lapB,
  syncedModel,
  driverANum,
  driverBNum
}) {
  const validLaps = (laps || []).filter(isValidTimedLap);

  const bestSectorsFor = (filterFn) => {
    let s1 = Infinity;
    let s2 = Infinity;
    let s3 = Infinity;
    for (const l of validLaps) {
      if (!filterFn(l)) continue;
      if (Number.isFinite(l.duration_sector_1) && l.duration_sector_1 > 8 && l.duration_sector_1 < s1) s1 = l.duration_sector_1;
      if (Number.isFinite(l.duration_sector_2) && l.duration_sector_2 > 8 && l.duration_sector_2 < s2) s2 = l.duration_sector_2;
      if (Number.isFinite(l.duration_sector_3) && l.duration_sector_3 > 8 && l.duration_sector_3 < s3) s3 = l.duration_sector_3;
    }
    const theoretical = Number.isFinite(s1 + s2 + s3) ? s1 + s2 + s3 : null;
    return { s1, s2, s3, theoretical };
  };

  const overallBest = bestSectorsFor(() => true);
  const personalA = bestSectorsFor((l) => Number(l.driver_number) === Number(driverANum));
  const personalB = bestSectorsFor((l) => Number(l.driver_number) === Number(driverBNum));

  const peakTrap = (lapObj, field, fallbackSpeed = 0) => {
    const val = Number(lapObj?.[field]);
    return Number.isFinite(val) && val > 50 ? val : fallbackSpeed;
  };

  let cornerSumA = 0;
  let cornerSumB = 0;
  let cornerCnt = 0;
  if (syncedModel?.points) {
    for (const p of syncedModel.points) {
      if (p.a.speed < 195 || p.b.speed < 195) {
        cornerSumA += p.a.speed;
        cornerSumB += p.b.speed;
        cornerCnt++;
      }
    }
  }
  const avgCornerA = cornerCnt > 0 ? cornerSumA / cornerCnt : 0;
  const avgCornerB = cornerCnt > 0 ? cornerSumB / cornerCnt : 0;

  const vmaxA = Math.max(peakTrap(lapA, 'st_speed', 0), syncedModel?.stats?.maxSpeedA || 0);
  const vmaxB = Math.max(peakTrap(lapB, 'st_speed', 0), syncedModel?.stats?.maxSpeedB || 0);
  const i1A = peakTrap(lapA, 'i1_speed', Math.round(vmaxA * 0.86));
  const i1B = peakTrap(lapB, 'i1_speed', Math.round(vmaxB * 0.86));
  const i2A = peakTrap(lapA, 'i2_speed', Math.round(vmaxA * 0.93));
  const i2B = peakTrap(lapB, 'i2_speed', Math.round(vmaxB * 0.93));

  const topDiff = vmaxA - vmaxB;
  const cornerDiff = avgCornerA - avgCornerB;
  let aeroTrimLabel = 'BALANCED AERO TRIM';
  if (topDiff >= 2.5 && cornerDiff <= 0) aeroTrimLabel = 'LOW-DRAG STRAIGHT TRIM';
  else if (cornerDiff >= 1.8 && topDiff <= 0) aeroTrimLabel = 'HIGH-DOWNFORCE APEX TRIM';
  else if (topDiff > 0 && cornerDiff > 0) aeroTrimLabel = 'FULL-LAP AERO EFFICIENCY';

  let weatherSummary = {
    trackTemp: null,
    airTemp: null,
    humidity: null,
    pressure: null,
    windSpeed: null,
    windDirection: 0,
    rainfall: 0
  };

  if (Array.isArray(weather) && weather.length > 0) {
    const latest = weather[weather.length - 1];
    const avg = (key) => {
      const vals = weather.map((w) => Number(w[key])).filter(Number.isFinite);
      return vals.length ? vals.reduce((s, v) => s + v, 0) / vals.length : null;
    };
    weatherSummary = {
      trackTemp: avg('track_temperature') ?? Number(latest.track_temperature),
      airTemp: avg('air_temperature') ?? Number(latest.air_temperature),
      humidity: avg('humidity') ?? Number(latest.humidity),
      pressure: avg('pressure') ?? Number(latest.pressure),
      windSpeed: avg('wind_speed') ?? Number(latest.wind_speed),
      windDirection: Number(latest.wind_direction) || 0,
      rainfall: weather.some((w) => Number(w.rainfall) > 0) ? 1 : 0
    };
  }

  return {
    sectors: {
      lapA,
      lapB,
      personalA,
      personalB,
      overallBest,
      potentialGainA:
        lapA && personalA.theoretical ? Math.max(0, lapA.lap_duration - personalA.theoretical) : 0,
      potentialGainB:
        lapB && personalB.theoretical ? Math.max(0, lapB.lap_duration - personalB.theoretical) : 0
    },
    aero: {
      i1A,
      i1B,
      i2A,
      i2B,
      vmaxA: Math.round(vmaxA),
      vmaxB: Math.round(vmaxB),
      avgCornerA,
      avgCornerB,
      aeroTrimLabel
    },
    weather: weatherSummary,
    driversMap: new Map((drivers || []).map((d) => [d.driver_number, d]))
  };
}

export function computeStintDegradation({ stints, laps, pits, drivers, driverANum, driverBNum }) {
  const targetDrivers = [Number(driverANum), Number(driverBNum)];
  const driversByNum = new Map((drivers || []).map((d) => [d.driver_number, d]));
  const lapsByDriver = new Map();

  for (const l of laps || []) {
    const dNum = Number(l.driver_number);
    if (!lapsByDriver.has(dNum)) lapsByDriver.set(dNum, []);
    lapsByDriver.get(dNum).push(l);
  }
  for (const list of lapsByDriver.values()) {
    list.sort((a, b) => Number(a.lap_number) - Number(b.lap_number));
  }

  const cards = [];

  for (const dNum of targetDrivers) {
    const drv = driversByNum.get(dNum);
    const role = dNum === Number(driverANum) ? 'A' : 'B';
    const dStints = (stints || [])
      .filter((s) => Number(s.driver_number) === dNum)
      .sort((a, b) => Number(a.stint_number) - Number(b.stint_number));
    const dLaps = lapsByDriver.get(dNum) || [];
    const dPits = (pits || []).filter((p) => Number(p.driver_number) === dNum);

    for (const st of dStints) {
      const lStart = Number(st.lap_start) || 1;
      const lEnd = Number(st.lap_end) || lStart;
      const compound = String(st.compound || 'UNKNOWN').toUpperCase();
      const tyreAgeStart = Number(st.tyre_age_at_start) || 0;

      const rawStintLaps = dLaps.filter(
        (l) =>
          Number(l.lap_number) >= lStart &&
          Number(l.lap_number) <= lEnd &&
          typeof l.lap_duration === 'number' &&
          Number.isFinite(l.lap_duration) &&
          !l.is_pit_out_lap
      );

      const minInStint = rawStintLaps.reduce(
        (m, l) => (l.lap_duration < m ? l.lap_duration : m),
        Infinity
      );
      const cleanLaps = rawStintLaps.filter((l) => l.lap_duration <= minInStint * 1.085);

      let degSlope = null;
      let avgPace = null;
      if (cleanLaps.length >= 2) {
        const n = cleanLaps.length;
        let sumX = 0;
        let sumY = 0;
        let sumXY = 0;
        let sumXX = 0;
        cleanLaps.forEach((l, idx) => {
          sumX += idx;
          sumY += l.lap_duration;
          sumXY += idx * l.lap_duration;
          sumXX += idx * idx;
        });
        const denom = n * sumXX - sumX * sumX;
        degSlope = denom > 0 ? (n * sumXY - sumX * sumY) / denom : 0;
        avgPace = sumY / n;
      } else if (cleanLaps.length === 1) {
        avgPace = cleanLaps[0].lap_duration;
        degSlope = 0;
      }

      const matchingPit = dPits.find(
        (p) => Math.abs(Number(p.lap_number) - lEnd) <= 1 || Math.abs(Number(p.lap_number) - lStart) <= 1
      );

      cards.push({
        driverNumber: dNum,
        driverAcronym: drv?.name_acronym || `#${dNum}`,
        driverName: drv?.full_name || `Driver #${dNum}`,
        role,
        stintNumber: Number(st.stint_number) || 1,
        compound,
        lapStart: lStart,
        lapEnd: lEnd,
        lapCount: Math.max(1, lEnd - lStart + 1),
        tyreAgeStart,
        bestLap: Number.isFinite(minInStint) ? minInStint : null,
        avgPace,
        degSlope,
        sparkLaps: cleanLaps.map((l) => ({ lap: l.lap_number, time: l.lap_duration })),
        pitDuration: matchingPit ? Number(matchingPit.pit_duration) : null,
        pitLap: matchingPit ? Number(matchingPit.lap_number) : null
      });
    }
  }

  cards.sort((a, b) => a.stintNumber - b.stintNumber || (a.role === 'A' ? -1 : 1));

  return {
    cards,
    lapsA: lapsByDriver.get(Number(driverANum)) || [],
    lapsB: lapsByDriver.get(Number(driverBNum)) || [],
    stintsA: (stints || []).filter((s) => Number(s.driver_number) === Number(driverANum)),
    stintsB: (stints || []).filter((s) => Number(s.driver_number) === Number(driverBNum)),
    pitsA: (pits || []).filter((p) => Number(p.driver_number) === Number(driverANum)),
    pitsB: (pits || []).filter((p) => Number(p.driver_number) === Number(driverBNum))
  };
}
