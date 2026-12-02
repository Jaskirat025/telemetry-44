/**
 * TELEMETRY // 44 — Public Motorsport API Layer (OpenF1 v1 + Jolpica Ergast F1)
 * Implements a strict >=380ms sequential FIFO queue, HTTP 429 exponential backoff,
 * operator-safe ISO timestamp encoding, and versioned localStorage LRU caching.
 */

const OPENF1_BASE = 'https://api.openf1.org/v1';
const JOLPICA_BASE = 'https://api.jolpi.ca/ergast/f1';
const CACHE_PREFIX = 't44_v1:';
const MIN_REQUEST_GAP_MS = 430; // Strict post-response gap (< 2.3 req/sec OpenF1 free limit)
const MAX_RETRIES = 5;

// Verified historical Qualifying sessions where #44 recorded clean fast laps
const VERIFIED_FALLBACK_KEYS = [
  11322, // Silverstone 2026 Qualifying
  11357, // Monza 2026 Qualifying
  9554,  // Silverstone 2024 Qualifying
  9586   // Monza 2024 Qualifying
];

// Geographic circuit coordinates for masthead editorial metadata only
export const CIRCUIT_COORDS = {
  silverstone: '52.0786° N, 1.0169° W',
  monza: '45.6156° N, 9.2811° E',
  lusail: '25.4900° N, 51.4542° E',
  'yas marina': '24.4672° N, 54.6031° E',
  'las vegas': '36.1147° N, 115.1728° W',
  interlagos: '23.7036° S, 46.6997° W',
  'são paulo': '23.7036° S, 46.6997° W',
  austin: '30.1328° N, 97.6411° W',
  'mexico city': '19.4042° N, 99.0907° W',
  singapore: '1.2914° N, 103.8640° E',
  'marina bay': '1.2914° N, 103.8640° E',
  baku: '40.3725° N, 49.8533° E',
  zandvoort: '52.3888° N, 4.5409° E',
  'spa-francorchamps': '50.4372° N, 5.9714° E',
  hungaroring: '47.5789° N, 19.2486° E',
  budapest: '47.5789° N, 19.2486° E',
  spielberg: '47.2197° N, 14.7647° E',
  catalunya: '41.5700° N, 2.2611° E',
  barcelona: '41.5700° N, 2.2611° E',
  montreal: '45.5000° N, 73.5228° W',
  'monte carlo': '43.7347° N, 7.4206° E',
  monaco: '43.7347° N, 7.4206° E',
  imola: '44.3439° N, 11.7167° E',
  miami: '25.9581° N, 80.2389° W',
  shanghai: '31.3389° N, 121.2197° E',
  suzuka: '34.8431° N, 136.5407° E',
  melbourne: '37.8497° S, 144.9680° E',
  jeddah: '21.6319° N, 39.1044° E',
  sakhir: '26.0325° N, 50.5106° E',
  bahrain: '26.0325° N, 50.5106° E'
};

const memoryCache = new Map();
let statusListener = null;

export function onApiStatus(callback) {
  statusListener = callback;
}

function emitStatus(state, label) {
  if (typeof statusListener === 'function') {
    statusListener({ state, label, cacheCount: getCacheCount() });
  }
}

/**
 * Versioned localStorage cache with automatic LRU-style pruning on QuotaExceededError.
 */
function readCache(key) {
  const fullKey = CACHE_PREFIX + key;
  if (memoryCache.has(fullKey)) {
    return memoryCache.get(fullKey);
  }
  try {
    const raw = localStorage.getItem(fullKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.exp && Date.now() > parsed.exp) {
      localStorage.removeItem(fullKey);
      return null;
    }
    const data = parsed && Object.prototype.hasOwnProperty.call(parsed, 'v') ? parsed.v : parsed;
    memoryCache.set(fullKey, data);
    return data;
  } catch {
    return null;
  }
}

function pruneOldestCacheEntries(fraction = 0.45) {
  try {
    const entries = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(CACHE_PREFIX)) {
        let ts = 0;
        try {
          const obj = JSON.parse(localStorage.getItem(k) || '{}');
          ts = obj.t || 0;
        } catch {
          ts = 0;
        }
        entries.push({ k, ts });
      }
    }
    entries.sort((a, b) => a.ts - b.ts);
    const removeCount = Math.max(1, Math.ceil(entries.length * fraction));
    for (let i = 0; i < removeCount && i < entries.length; i++) {
      localStorage.removeItem(entries[i].k);
      memoryCache.delete(entries[i].k);
    }
  } catch {
    // Ignore storage access errors in restricted modes
  }
}

function writeCache(key, value, ttlMs = null) {
  const fullKey = CACHE_PREFIX + key;
  memoryCache.set(fullKey, value);
  const payload = JSON.stringify({
    t: Date.now(),
    exp: ttlMs ? Date.now() + ttlMs : null,
    v: value
  });

  try {
    localStorage.setItem(fullKey, payload);
  } catch (err) {
    if (err && (err.name === 'QuotaExceededError' || err.code === 22 || err.code === 1014)) {
      pruneOldestCacheEntries(0.5);
      try {
        localStorage.setItem(fullKey, payload);
      } catch {
        // Keep in-memory copy if payload exceeds total storage quota
      }
    }
  }
}

export function getCacheCount() {
  try {
    let count = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(CACHE_PREFIX)) count++;
    }
    return count;
  } catch {
    return memoryCache.size;
  }
}

export function purgeLocalCache() {
  memoryCache.clear();
  try {
    const toRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(CACHE_PREFIX)) toRemove.push(k);
    }
    toRemove.forEach((k) => localStorage.removeItem(k));
  } catch {
    // Ignore
  }
  emitStatus('ready', 'CACHE PURGED');
}

/**
 * Operator-safe OpenF1 query string builder.
 * Preserves literal comparison operators (>=, <=, >, <) required by OpenF1 while
 * strictly URL-encoding ISO timestamps (+00:00, colons) to prevent HTTP 422 errors.
 */
export function buildOpenF1Url(endpoint, filters = []) {
  const parts = [];
  for (const item of filters) {
    if (!item || item.value === undefined || item.value === null || item.value === '') continue;
    const op = item.op || '=';
    const encodedField = encodeURIComponent(item.field);
    const encodedVal = encodeURIComponent(String(item.value));
    parts.push(`${encodedField}${op}${encodedVal}`);
  }
  const qs = parts.length ? `?${parts.join('&')}` : '';
  return `${OPENF1_BASE}${endpoint}${qs}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Strict Sequential FIFO Request Queue for OpenF1.
 * Guarantees >= MIN_REQUEST_GAP_MS between consecutive network requests.
 */
class SequentialRateQueue {
  constructor(minGapMs) {
    this.minGapMs = minGapMs;
    this.chain = Promise.resolve();
    this.lastRequestStart = 0;
    this.pending = 0;
  }

  enqueue(taskFn, label = 'OPENF1') {
    this.pending++;
    const run = async () => {
      const elapsed = Date.now() - this.lastRequestStart;
      if (elapsed < this.minGapMs) {
        await sleep(this.minGapMs - elapsed);
      }
      try {
        emitStatus('syncing', `SYNC // ${label}`);
        return await taskFn();
      } finally {
        this.lastRequestStart = Date.now();
        this.pending = Math.max(0, this.pending - 1);
        if (this.pending === 0) {
          emitStatus('ready', 'LIVE ARCHIVE READY');
        }
      }
    };

    const resultPromise = this.chain.then(run, run);
    // Prevent unhandled rejection from poisoning future queue items
    this.chain = resultPromise.catch(() => {});
    return resultPromise;
  }
}

const openF1Queue = new SequentialRateQueue(MIN_REQUEST_GAP_MS);

async function fetchJsonWithBackoff(url, label) {
  let attempt = 0;
  while (true) {
    const response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' }
    });

    if (response.ok) {
      return response.json();
    }

    const retriable = response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504;
    if (!retriable || attempt >= MAX_RETRIES) {
      throw new Error(`HTTP ${response.status} on ${label}`);
    }

    const retryHeader = Number(response.headers.get('Retry-After'));
    const baseDelay = Number.isFinite(retryHeader) && retryHeader > 0
      ? retryHeader * 1000
      : 1200 * Math.pow(1.9, attempt);
    const jitter = Math.floor(Math.random() * 300);
    const waitMs = Math.min(12000, Math.round(baseDelay + jitter));

    attempt++;
    emitStatus('syncing', `429 BACKOFF (${(waitMs / 1000).toFixed(1)}S)`);
    await sleep(waitMs);
  }
}

async function cachedOpenF1Request(cacheKey, url, label, ttlMs = null) {
  const hit = readCache(cacheKey);
  if (hit !== null) {
    emitStatus('cached', `CACHED 0MS // ${label}`);
    return hit;
  }
  const data = await openF1Queue.enqueue(() => fetchJsonWithBackoff(url, label), label);
  if (Array.isArray(data)) {
    writeCache(cacheKey, data, ttlMs);
  }
  return data;
}

/**
 * Clean lap filter rule required before fastest-lap selection.
 */
export function isValidTimedLap(lap) {
  return Boolean(
    lap &&
    lap.is_pit_out_lap !== true &&
    typeof lap.lap_duration === 'number' &&
    Number.isFinite(lap.lap_duration) &&
    lap.lap_duration > 40 &&
    lap.lap_duration < 240 &&
    typeof lap.date_start === 'string' &&
    lap.date_start.length > 0
  );
}

/**
 * OpenF1 Endpoints
 */
export async function fetchSessionsByYear(year) {
  const currentYear = new Date().getFullYear();
  const ttl = Number(year) >= currentYear ? 1000 * 60 * 30 : null; // 30m TTL for active season, immutable for past seasons
  const url = buildOpenF1Url('/sessions', [{ field: 'year', value: year }]);
  const sessions = await cachedOpenF1Request(`sessions:${year}`, url, `SESSIONS ${year}`, ttl);

  // Filter strictly to sessions that have already started/completed
  const cutoff = Date.now() - 15 * 60 * 1000;
  return (sessions || [])
    .filter((s) => s && s.date_start && new Date(s.date_start).getTime() <= cutoff)
    .sort((a, b) => new Date(a.date_start).getTime() - new Date(b.date_start).getTime());
}

export async function fetchSessionByKey(sessionKey) {
  const url = buildOpenF1Url('/sessions', [{ field: 'session_key', value: sessionKey }]);
  const list = await cachedOpenF1Request(`session_meta:${sessionKey}`, url, `SESSION #${sessionKey}`);
  return Array.isArray(list) && list.length > 0 ? list[0] : null;
}

export async function fetchSessionDrivers(sessionKey) {
  const url = buildOpenF1Url('/drivers', [{ field: 'session_key', value: sessionKey }]);
  const raw = await cachedOpenF1Request(`drivers:${sessionKey}`, url, `DRIVERS #${sessionKey}`);

  // Deduplicate drivers by driver_number
  const byNumber = new Map();
  for (const d of raw || []) {
    if (d && d.driver_number != null && !byNumber.has(Number(d.driver_number))) {
      byNumber.set(Number(d.driver_number), {
        driver_number: Number(d.driver_number),
        name_acronym: d.name_acronym || String(d.driver_number),
        full_name: d.full_name || d.broadcast_name || `#${d.driver_number}`,
        team_name: d.team_name || 'Formula 1 Entry',
        team_colour: d.team_colour ? `#${String(d.team_colour).replace('#', '')}` : null
      });
    }
  }
  return Array.from(byNumber.values()).sort((a, b) => a.driver_number - b.driver_number);
}

export async function fetchSessionLaps(sessionKey) {
  const url = buildOpenF1Url('/laps', [{ field: 'session_key', value: sessionKey }]);
  return cachedOpenF1Request(`laps:${sessionKey}`, url, `LAPS #${sessionKey}`);
}

export async function fetchDriverLaps(sessionKey, driverNumber) {
  const url = buildOpenF1Url('/laps', [
    { field: 'session_key', value: sessionKey },
    { field: 'driver_number', value: driverNumber }
  ]);
  return cachedOpenF1Request(`laps:${sessionKey}:${driverNumber}`, url, `LAPS #${driverNumber}`);
}

/**
 * Fetch high-frequency /car_data and /location for a specific timed lap window.
 */
export async function fetchLapTelemetry(sessionKey, driverNumber, lap) {
  const startMs = new Date(lap.date_start).getTime();
  // Add small tail buffer (450ms) so the final sample covers 100% lap completion
  const endMs = startMs + Math.ceil(lap.lap_duration * 1000) + 450;
  const startIso = new Date(startMs).toISOString();
  const endIso = new Date(endMs).toISOString();

  const lapTag = `${sessionKey}:${driverNumber}:L${lap.lap_number}`;

  const carUrl = buildOpenF1Url('/car_data', [
    { field: 'session_key', value: sessionKey },
    { field: 'driver_number', value: driverNumber },
    { field: 'date', op: '>=', value: startIso },
    { field: 'date', op: '<=', value: endIso }
  ]);

  const locUrl = buildOpenF1Url('/location', [
    { field: 'session_key', value: sessionKey },
    { field: 'driver_number', value: driverNumber },
    { field: 'date', op: '>=', value: startIso },
    { field: 'date', op: '<=', value: endIso }
  ]);

  const carData = await cachedOpenF1Request(`car:${lapTag}`, carUrl, `CAR DATA #${driverNumber}`);
  const location = await cachedOpenF1Request(`loc:${lapTag}`, locUrl, `TRACK XY #${driverNumber}`);

  return { carData: carData || [], location: location || [] };
}

/**
 * Fetch Stints, Pit Windows, and Track Meteorology for the active session.
 */
export async function fetchSessionContext(sessionKey) {
  const stintsUrl = buildOpenF1Url('/stints', [{ field: 'session_key', value: sessionKey }]);
  const pitUrl = buildOpenF1Url('/pit', [{ field: 'session_key', value: sessionKey }]);
  const weatherUrl = buildOpenF1Url('/weather', [{ field: 'session_key', value: sessionKey }]);

  const stints = await cachedOpenF1Request(`stints:${sessionKey}`, stintsUrl, 'TYRE STINTS');
  const pits = await cachedOpenF1Request(`pit:${sessionKey}`, pitUrl, 'PIT WINDOWS');
  const weather = await cachedOpenF1Request(`weather:${sessionKey}`, weatherUrl, 'METEOROLOGY');

  return {
    stints: stints || [],
    pits: pits || [],
    weather: weather || []
  };
}

/**
 * Jolpica F1 (Ergast-compatible) Season Driver & Constructor Standings.
 * Independent domain from OpenF1, cached in localStorage.
 */
export async function fetchChampionshipStandings(year) {
  const cacheKey = `jolpica_standings:${year}`;
  const cached = readCache(cacheKey);
  if (cached) return cached;

  const currentYear = new Date().getFullYear();
  const ttl = Number(year) >= currentYear ? 1000 * 60 * 60 : null;

  const fetchBoth = async (yr) => {
    const [drvRes, conRes] = await Promise.all([
      fetch(`${JOLPICA_BASE}/${yr}/driverStandings.json`),
      fetch(`${JOLPICA_BASE}/${yr}/constructorStandings.json`)
    ]);
    if (!drvRes.ok) throw new Error(`Jolpica HTTP ${drvRes.status}`);
    const drvJson = await drvRes.json();
    const conJson = conRes.ok ? await conRes.json() : null;

    const drvLists = drvJson?.MRData?.StandingsTable?.StandingsLists || [];
    const conLists = conJson?.MRData?.StandingsTable?.StandingsLists || [];
    return {
      season: drvJson?.MRData?.StandingsTable?.season || String(yr),
      round: drvLists[0]?.round || '-',
      drivers: drvLists[0]?.DriverStandings || [],
      constructors: conLists[0]?.ConstructorStandings || []
    };
  };

  try {
    let result = await fetchBoth(year);
    if (result.drivers.length === 0 && Number(year) > 2023) {
      result = await fetchBoth(Number(year) - 1);
    }
    writeCache(cacheKey, result, ttl);
    return result;
  } catch {
    return { season: String(year), round: '-', drivers: [], constructors: [] };
  }
}

/**
 * Instant First Load Resolver:
 * Finds the most recent completed Grand Prix Qualifying session where #44 set
 * a valid timed lap, with automatic fallback to Silverstone / Monza.
 */
export async function resolveInitialVerifiedSession() {
  const nowYear = new Date().getFullYear();
  const candidateYears = [];
  for (let y = Math.min(nowYear, 2026); y >= 2024; y--) {
    candidateYears.push(y);
  }

  // Minimum 2.5h buffer after session start so Qualifying is guaranteed completed
  const completedCutoff = Date.now() - 2.5 * 3600 * 1000;

  for (const yr of candidateYears) {
    try {
      const sessions = await fetchSessionsByYear(yr);
      const qualis = sessions
        .filter((s) => s.session_name === 'Qualifying' && new Date(s.date_start).getTime() < completedCutoff)
        .reverse();

      // Check up to the 3 most recent completed Qualifying sessions (reusing full session laps cache)
      for (const candidate of qualis.slice(0, 3)) {
        const allLaps = await fetchSessionLaps(candidate.session_key);
        if ((allLaps || []).some((l) => Number(l.driver_number) === 44 && isValidTimedLap(l))) {
          return { year: yr, sessions, activeSession: candidate };
        }
      }
    } catch {
      // Continue to fallback
    }
  }

  // Deterministic fallback to verified Silverstone / Monza Qualifying keys
  for (const fallbackKey of VERIFIED_FALLBACK_KEYS) {
    try {
      const session = await fetchSessionByKey(fallbackKey);
      if (session) {
        const sessions = await fetchSessionsByYear(session.year);
        return { year: session.year, sessions, activeSession: session };
      }
    } catch {
      // Try next fallback key
    }
  }

  throw new Error('Unable to reach OpenF1 public telemetry archive.');
}

export function lookupCircuitCoords(session) {
  if (!session) return 'FIA GRADE 1 CIRCUIT';
  const hay = `${session.circuit_short_name || ''} ${session.location || ''} ${session.country_name || ''}`.toLowerCase();
  for (const [key, coords] of Object.entries(CIRCUIT_COORDS)) {
    if (hay.includes(key)) {
      return `${coords} // ${(session.circuit_short_name || session.location || '').toUpperCase()}`;
    }
  }
  return `${(session.country_name || 'FIA').toUpperCase()} // ${(session.circuit_short_name || 'CIRCUIT').toUpperCase()}`;
}
