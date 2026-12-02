/**
 * Overpass API client.
 *
 * Public Overpass mirrors are individually unreliable: at any moment a given
 * mirror may be down (502), overloaded (504), rate-limiting (429) or simply
 * unroutable from our network (connection hangs until timeout). Trying them
 * strictly one after another means an unreachable mirror burns its full
 * timeout before the next is tried, which easily exceeds the 90s the frontend
 * is willing to wait.
 *
 * This client instead uses **hedged requests**:
 *
 *  1. The most promising mirror starts immediately.
 *  2. Every HEDGE_DELAY_MS, if no answer has arrived yet, the next mirror is
 *     started alongside it. A fast mirror therefore still answers in its own
 *     latency, while a hung mirror no longer blocks the others.
 *  3. The first usable response wins and the rest are aborted, so in the happy
 *     path we issue exactly one query.
 *  4. Everything is bounded by BUDGET_MS, keeping us inside the frontend timeout.
 *
 * Mirror health is remembered between calls, so a mirror that just failed is
 * tried last (and a known-good one first) for the next few minutes.
 *
 * A descriptive User-Agent is required: overpass-api.de rejects requests
 * carrying a generic/absent one with "406 Not Acceptable" at the nginx layer.
 *
 * Only mirrors carrying the FULL planet are listed. Regional extracts such as
 * overpass.osm.ch answer HTTP 200 with zero elements for Indian bounding
 * boxes, which would otherwise be cached as a valid "no pincodes found".
 */
const DEFAULT_MIRRORS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.openstreetmap.ru/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

const MIRRORS = (process.env.OVERPASS_MIRRORS || DEFAULT_MIRRORS.join(','))
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);

const MIRROR_TIMEOUT_MS = parseInt(process.env.OVERPASS_TIMEOUT_MS || '30000', 10);
const HEDGE_DELAY_MS = parseInt(process.env.OVERPASS_HEDGE_MS || '4000', 10);
const BUDGET_MS = parseInt(process.env.OVERPASS_BUDGET_MS || '75000', 10);
const FAILURE_COOLDOWN_MS = parseInt(process.env.OVERPASS_COOLDOWN_MS || '120000', 10);
const USER_AGENT =
  process.env.OVERPASS_USER_AGENT ||
  'tss-store-manager/1.0 (+https://github.com/thesouledstore-tss/tss-store-manager)';

const inFlight = new Map();
let queue = Promise.resolve();

/** endpoint -> { failedAt, succeededAt } */
const health = new Map();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function markHealth(endpoint, ok) {
  const entry = health.get(endpoint) || {};
  if (ok) entry.succeededAt = Date.now();
  else entry.failedAt = Date.now();
  health.set(endpoint, entry);
}

/** Known-good mirrors first, mirrors that failed within the cooldown last. */
function orderedMirrors() {
  const now = Date.now();
  return [...MIRRORS]
    .map((endpoint, index) => {
      const { failedAt = 0, succeededAt = 0 } = health.get(endpoint) || {};
      const recentlyFailed = now - failedAt < FAILURE_COOLDOWN_MS;
      const recentlySucceeded = succeededAt > failedAt;
      let rank = 1;
      if (recentlySucceeded) rank = 0;
      else if (recentlyFailed) rank = 2;
      return { endpoint, rank, index };
    })
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((m) => m.endpoint);
}

async function fetchMirror(endpoint, query, signal) {
  const { default: fetch } = await import('node-fetch');
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
    },
    body: `data=${encodeURIComponent(query)}`,
    signal,
  });

  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const json = await res.json();
  if (!json || !Array.isArray(json.elements)) {
    throw new Error('malformed Overpass response');
  }
  return json;
}

async function queryMirrors(query) {
  const order = orderedMirrors();
  const deadline = Date.now() + BUDGET_MS;
  const controllers = [];
  let emptyResult = null;

  const attempt = async (endpoint, position) => {
    // Hedge: stagger each additional mirror rather than starting them all at once.
    if (position > 0) await sleep(HEDGE_DELAY_MS * position);

    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('Overpass time budget exhausted');

    const controller = new AbortController();
    controllers.push(controller);
    const timer = setTimeout(() => controller.abort(), Math.min(MIRROR_TIMEOUT_MS, remaining));

    try {
      const json = await fetchMirror(endpoint, query, controller.signal);
      markHealth(endpoint, true);
      if (json.elements.length === 0) {
        // Could be a region-limited mirror; let a healthier one answer instead.
        emptyResult = json;
        throw new Error('returned 0 elements');
      }
      console.log(`Overpass: ${endpoint} answered with ${json.elements.length} elements`);
      return json;
    } catch (err) {
      markHealth(endpoint, false);
      console.warn(`Mirror ${endpoint} failed: ${err.message}`);
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };

  const attempts = order.map((endpoint, i) => attempt(endpoint, i));
  // Swallow rejections of the losers so they never surface as unhandled.
  attempts.forEach((p) => p.catch(() => {}));

  try {
    return await Promise.any(attempts);
  } catch (aggregate) {
    // Every mirror rejected. If they all simply reported an empty area, that is
    // the genuine answer rather than a failure.
    if (emptyResult) return emptyResult;
    const reason = aggregate?.errors?.[aggregate.errors.length - 1];
    throw new Error(reason?.message || 'All Overpass mirrors failed');
  } finally {
    for (const c of controllers) {
      try { c.abort(); } catch { /* already settled */ }
    }
  }
}

async function queryOverpassInternal(query, fallbackQuery) {
  try {
    return await queryMirrors(query);
  } catch (err) {
    if (!fallbackQuery) throw err;
    console.warn('Full Overpass query failed, trying lighter fallback…');
    return queryMirrors(fallbackQuery);
  }
}

function queryOverpass(query, fallbackQuery, dedupeKey) {
  if (dedupeKey && inFlight.has(dedupeKey)) {
    return inFlight.get(dedupeKey);
  }

  const promise = enqueue(() => queryOverpassInternal(query, fallbackQuery));

  // Prevent unhandled rejection when multiple callers share the same in-flight request
  promise.catch(() => {});

  if (dedupeKey) {
    inFlight.set(dedupeKey, promise);
    promise.finally(() => {
      if (inFlight.get(dedupeKey) === promise) inFlight.delete(dedupeKey);
    });
  }

  return promise;
}

function enqueue(task) {
  const run = async () => task();
  const result = queue.then(run);
  queue = result.catch(() => {});
  return result;
}

module.exports = { queryOverpass, MIRRORS };
