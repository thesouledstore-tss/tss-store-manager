/**
 * Builds `store_mapped_pincodes` — one row per store holding the pincodes
 * within 5/10/15/20 km as comma-separated lists (p0/p1/p2/p3).
 *
 * ── Why one query per store, not four ────────────────────────────────────────
 * The bands are nested by definition (p0 ⊆ p1 ⊆ p2 ⊆ p3), so a single 20 km
 * search already contains every pincode any smaller band could contain, each
 * tagged with its distance. Slicing that one result by distance therefore
 * yields all four bands. This matters for three reasons:
 *
 *   1. Cost — 114 Overpass queries instead of 456. Public mirrors are slow and
 *      rate-limited; a four-query-per-store build would take most of a day.
 *   2. Consistency — all four bands come from the same snapshot of OSM data.
 *      Querying separately could interleave with an OSM edit and leave p1
 *      holding a pincode that p2 is missing, breaking the nesting guarantee.
 *   3. Exactness — the narrower bands are not a plain distance slice of the
 *      widest one. A 20 km search is strictly more permissive than a 5 km one,
 *      because the centroid-proximity filter that rejects mis-tagged OSM nodes
 *      loosens as the radius grows. toBands() therefore re-applies that filter
 *      at each band's own radius, so every band equals what a dedicated query
 *      at that radius would have returned — verified against direct 10 km
 *      searches, which match exactly.
 *
 * Rows are written per store as the build proceeds, so an interrupted run
 * keeps its progress and can be resumed rather than restarted.
 *
 * Pincodes are unfiltered by Shiprocket serviceability — this table answers the
 * plain geographic question, matching the All Pincodes page.
 */
const { getDb } = require('../db/database');
const { fetchPincodesFromOverpass } = require('./pincodeSearch');
const { getCachedSearch, saveCache } = require('./pincodeCache');
const { isPincodeCentroidNearStore } = require('./pincodeRegion');
const mapStore = require('./mapStore');

const BANDS = [
  { col: 'p0', km: 5 },
  { col: 'p1', km: 10 },
  { col: 'p2', km: 15 },
  { col: 'p3', km: 20 },
];

const WIDEST_KM = BANDS[BANDS.length - 1].km;
const STORE_DELAY_MS = parseInt(process.env.MAP_BUILD_DELAY_MS || '2000', 10);

// Progress for the status endpoint. A build is a singleton: one at a time.
let state = {
  running: false,
  total: 0,
  done: 0,
  failed: 0,
  skipped: 0,
  skippedStores: [],
  current: null,
  startedAt: null,
  finishedAt: null,
  lastError: null,
  cancelled: false,
};

function getBuildState() {
  return { ...state };
}

function log(msg) {
  console.log(`[pincode-map] ${new Date().toISOString()} ${msg}`);
}

/**
 * Slice one distance-sorted result set into the four nested bands.
 *
 * Distance alone is not enough. fetchPincodesFromOverpass also drops pincodes
 * whose *centroid* sits further than radiusKm + slack from the store, which
 * catches mis-tagged OSM nodes — a node physically 6 km from a Bandra store
 * but carrying a Borivali pincode whose real area is 20 km away. That check
 * loosens as the radius grows, so a 20 km search legitimately keeps nodes a
 * 10 km search would reject.
 *
 * Re-applying it per band is therefore required for each band to match what a
 * dedicated query at that radius would have returned. It stays nested because
 * both conditions are monotonic in the radius: anything admitted at 5 km is
 * admitted at 10 km and beyond.
 */
function toBands(allResults, storeLat, storeLon) {
  const row = {};
  for (const { col, km } of BANDS) {
    const within = allResults.filter(
      (p) =>
        p.distance <= km &&
        isPincodeCentroidNearStore(p.pincode, storeLat, storeLon, km)
    );
    row[col] = within.map((p) => p.pincode).join(',');
    row[`${col}_count`] = within.length;
  }
  return row;
}

function buildRowForStore(store, allResults) {
  const lat = parseFloat(store.latitude);
  const lon = parseFloat(store.longitude);
  return {
    store_id: store.id,
    store_name: store.store_name,
    store_pincode: store.pincode || '',
    store_lat: lat,
    store_lon: lon,
    ...toBands(allResults, lat, lon),
  };
}

/**
 * Resolve the widest search for one store, reusing the pincode cache when a
 * 20 km entry already exists so a rebuild does not re-hit Overpass needlessly.
 */
async function resolveWidest(store, { refresh }) {
  const lat = parseFloat(store.latitude);
  const lon = parseFloat(store.longitude);

  if (!refresh) {
    const cached = getCachedSearch(store.id, WIDEST_KM, lat, lon);
    if (cached) {
      const merged = [...(cached.pincodes || []), ...(cached.excluded_pincodes || [])]
        .sort((a, b) => a.distance - b.distance);
      if (merged.length > 0) return { allResults: merged, fromCache: true };
    }
  }

  const { allResults, results, excludedResults } =
    await fetchPincodesFromOverpass(lat, lon, WIDEST_KM, null);

  // Feed the shared cache so the UI pages benefit from this build too.
  saveCache(store.id, WIDEST_KM, lat, lon, results, allResults.length, excludedResults.length, excludedResults);
  return { allResults, fromCache: false };
}

function listStores(db) {
  return db
    .prepare('SELECT id, store_name, pincode, latitude, longitude FROM stores ORDER BY store_name')
    .all();
}

/**
 * Reject coordinates that cannot be an Indian store.
 *
 * The store list contains two kinds of unusable rows: warehouses left at
 * (0, 0), which is in the Gulf of Guinea, and placeholder records sitting at
 * (45, 35) in the Black Sea — the seven Shoppers Stop entries and "Test Store,
 * Mumbai", all carrying pincode 111111. Searching either burns an Overpass
 * query to return nothing and writes a row indistinguishable from a genuine
 * "no pincodes nearby", so a plain India bounding box filters both out.
 *
 * Coordinates inside the box but wrong for their pincode (an offshore event
 * venue, a Punjab store tagged in Chhattisgarh) cannot be caught here — those
 * surface as zero-coverage rows and are flagged in the UI instead.
 */
const INDIA_BBOX = { minLat: 6.0, maxLat: 37.5, minLon: 68.0, maxLon: 97.5 };

function hasUsableCoords(store) {
  const lat = parseFloat(store.latitude);
  const lon = parseFloat(store.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  return (
    lat >= INDIA_BBOX.minLat && lat <= INDIA_BBOX.maxLat &&
    lon >= INDIA_BBOX.minLon && lon <= INDIA_BBOX.maxLon
  );
}

/**
 * Rebuild the table.
 *
 * @param {object}  opts
 * @param {boolean} opts.refresh  ignore the pincode cache and re-query Overpass
 * @param {boolean} opts.only     rebuild only stores with no row yet (resume)
 */
async function buildStorePincodeMap({ refresh = false, onlyMissing = false } = {}) {
  if (state.running) throw new Error('A build is already running');

  const db = getDb();
  let stores = listStores(db);

  if (onlyMissing) {
    const built = new Set(await mapStore.builtStoreIds());
    stores = stores.filter((s) => !built.has(s.id));
  }

  const skippable = stores.filter((s2) => !hasUsableCoords(s2));
  stores = stores.filter(hasUsableCoords);

  state = {
    running: true,
    total: stores.length,
    done: 0,
    failed: 0,
    skipped: skippable.length,
    skippedStores: skippable.map((s2) => s2.store_name),
    current: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    lastError: null,
    cancelled: false,
  };

  await mapStore.ensureReady();
  log(`Starting build for ${stores.length} store(s) (refresh=${refresh}, onlyMissing=${onlyMissing}) -> ${mapStore.backendInfo().backend}`);
  if (skippable.length > 0) {
    log(`  Skipping ${skippable.length} store(s) with no usable coordinates: ${skippable.map((s2) => s2.store_name).join(', ')}`);
  }

  for (const store of stores) {
    if (state.cancelled) {
      log('Build cancelled');
      break;
    }
    state.current = store.store_name;

    try {
      const { allResults, fromCache } = await resolveWidest(store, { refresh });
      const row = buildRowForStore(store, allResults);
      await mapStore.upsertRow(row);
      state.done += 1;
      log(
        `  ${store.store_name}: ${row.p0_count}/${row.p1_count}/${row.p2_count}/${row.p3_count}` +
          ` (5/10/15/20km)${fromCache ? ' [cache]' : ''}`
      );
      if (!fromCache && STORE_DELAY_MS > 0) {
        await new Promise((r) => setTimeout(r, STORE_DELAY_MS));
      }
    } catch (err) {
      state.failed += 1;
      state.lastError = `${store.store_name}: ${err.message}`;
      log(`  FAIL ${store.store_name}: ${err.message}`);
    }
  }

  state.running = false;
  state.current = null;
  state.finishedAt = new Date().toISOString();
  log(`Build finished — ${state.done} built, ${state.failed} failed, ${state.skipped} skipped`);
  return getBuildState();
}

function cancelBuild() {
  if (state.running) state.cancelled = true;
  return getBuildState();
}

function getMap() {
  return mapStore.listRows();
}

function getMapRow(storeId) {
  return mapStore.getRow(storeId);
}

module.exports = {
  BANDS,
  WIDEST_KM,
  buildStorePincodeMap,
  cancelBuild,
  getBuildState,
  getMap,
  getMapRow,
  toBands,
};
