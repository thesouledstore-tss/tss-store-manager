const express = require('express');
const { getDb } = require('../db/database');
const { authMiddleware } = require('../middleware/auth');
const { getMasterCount } = require('../lib/postcodeMaster');
const { getCachedSearch, saveCache } = require('../lib/pincodeCache');
const { fetchPincodesFromOverpass } = require('../lib/pincodeSearch');

const router = express.Router();
router.use(authMiddleware);

function buildResponse(pincodes, totalFound, excluded, excludedPincodes, radiusKm, extra = {}) {
  return {
    count: pincodes.length,
    total_found: totalFound,
    excluded,
    excluded_pincodes: excludedPincodes,
    mislabeled_filtered: extra.mislabeled_filtered ?? 0,
    shiprocket_master_count: getMasterCount(),
    range: radiusKm,
    pincodes,
    ...extra,
  };
}

router.get('/nearby', async (req, res) => {
  const { store_id, lat, lon, range, refresh, cache_only } = req.query;
  if (!range) {
    return res.status(400).json({ error: 'range required' });
  }

  const radiusKm = parseFloat(range);
  const forceRefresh = refresh === '1' || refresh === 'true';
  const cacheOnly = cache_only === '1' || cache_only === 'true';

  let storeId = store_id ? parseInt(store_id, 10) : null;
  let latitude;
  let longitude;

  if (storeId) {
    const store = getDb().prepare('SELECT id, latitude, longitude FROM stores WHERE id = ?').get(storeId);
    if (!store) return res.status(404).json({ error: 'Store not found' });
    latitude = store.latitude;
    longitude = store.longitude;
  } else if (lat && lon) {
    latitude = parseFloat(lat);
    longitude = parseFloat(lon);
  } else {
    return res.status(400).json({ error: 'store_id or lat/lon required' });
  }

  try {
    if (storeId && !forceRefresh) {
      const cached = getCachedSearch(storeId, radiusKm, latitude, longitude);
      if (cached) {
        return res.json(buildResponse(
          cached.pincodes,
          cached.total_found,
          cached.excluded,
          cached.excluded_pincodes || [],
          radiusKm,
          { cached: true, cached_at: cached.cached_at }
        ));
      }
      if (cacheOnly) {
        return res.json(buildResponse([], 0, 0, [], radiusKm, { cached: false }));
      }
    }

    if (cacheOnly) {
      return res.json(buildResponse([], 0, 0, [], radiusKm, { cached: false }));
    }

    const dedupeKey = storeId ? `${storeId}:${radiusKm}` : null;
    const { allResults, results, excludedResults, mislabeledFiltered } = await fetchPincodesFromOverpass(
      latitude, longitude, radiusKm, dedupeKey
    );
    const totalFound = allResults.length;
    const excluded = excludedResults.length;

    if (storeId) {
      saveCache(storeId, radiusKm, latitude, longitude, results, totalFound, excluded, excludedResults);
      console.log(`Cached ${results.length} pincodes for store ${storeId} @ ${radiusKm}km`);
    }

    res.json(buildResponse(results, totalFound, excluded, excludedResults, radiusKm, {
      cached: false,
      mislabeled_filtered: mislabeledFiltered,
    }));

  } catch (err) {
    console.error('Pincode search failed:', err.message);

    if (res.headersSent) return;

    if (storeId && !forceRefresh) {
      try {
        const stale = getCachedSearch(storeId, radiusKm, latitude, longitude);
        if (stale) {
          return res.json(buildResponse(
            stale.pincodes,
            stale.total_found,
            stale.excluded,
            stale.excluded_pincodes || [],
            radiusKm,
            { cached: true, cached_at: stale.cached_at, stale_fallback: true }
          ));
        }
      } catch (cacheErr) {
        console.error('Stale cache read failed:', cacheErr.message);
      }
    }

    res.status(500).json({ error: 'Pincode search failed — Overpass API unavailable. Try again in a moment.' });
  }
});

module.exports = router;
