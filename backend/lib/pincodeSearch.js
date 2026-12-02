/**
 * The geographic pincode search, shared by every caller.
 *
 * This lives in one place on purpose: the scheduler used to carry its own copy
 * of this logic, and the copies drifted. Anything that needs "which pincodes
 * are within N km of this point" — the API routes, the warmup job, the
 * store→pincode map builder — must call through here so they all apply the
 * same mis-tag filtering and produce comparable results.
 */
const { queryOverpass } = require('./overpassClient');
const { isServiceablePincode } = require('./postcodeMaster');
const { isPincodePlausibleAtCoords, isPincodeCentroidNearStore } = require('./pincodeRegion');

function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Every pincode whose OSM node falls within radiusKm of (latitude, longitude).
 *
 * Returns the full set plus the Shiprocket split, so callers can take whichever
 * view they need without re-querying:
 *   allResults      — everything found, nearest first
 *   results         — the Shiprocket-serviceable subset
 *   excludedResults — the rest
 */
async function fetchPincodesFromOverpass(latitude, longitude, radiusKm, dedupeKey) {
  const latDelta = radiusKm / 111;
  const lonDelta = radiusKm / (111 * Math.cos((latitude * Math.PI) / 180));
  const S = (latitude - latDelta).toFixed(6);
  const N = (latitude + latDelta).toFixed(6);
  const W = (longitude - lonDelta).toFixed(6);
  const E = (longitude + lonDelta).toFixed(6);
  const bbox = `${S},${W},${N},${E}`;

  const query = `
[out:json][timeout:25];
(
  relation["boundary"="postal_code"](${bbox});
  relation["postal_code"](${bbox});
  node["postal_code"](${bbox});
  node["addr:postcode"](${bbox});
);
out tags center;
`.trim();

  const fallbackQuery = `
[out:json][timeout:20];
(
  node["postal_code"](${bbox});
  node["addr:postcode"](${bbox});
);
out body;
`.trim();

  const data = await queryOverpass(query, fallbackQuery, dedupeKey);
  const seen = new Map();
  let mislabeledFiltered = 0;

  for (const el of data.elements) {
    const pincode =
      el.tags?.postal_code ||
      el.tags?.['addr:postcode'] ||
      el.tags?.postcode;

    if (!pincode || !/^\d{6}$/.test(pincode)) continue;

    const elLat = el.lat ?? el.center?.lat;
    const elLon = el.lon ?? el.center?.lon;
    if (elLat == null || elLon == null) continue;

    const dist = haversine(latitude, longitude, elLat, elLon);
    if (dist > radiusKm) continue;

    if (!isPincodePlausibleAtCoords(pincode, elLat, elLon)) {
      mislabeledFiltered += 1;
      continue;
    }

    if (!isPincodeCentroidNearStore(pincode, latitude, longitude, radiusKm)) {
      mislabeledFiltered += 1;
      continue;
    }

    if (!seen.has(pincode) || seen.get(pincode).distance > dist) {
      seen.set(pincode, {
        pincode,
        lat: elLat,
        lon: elLon,
        distance: parseFloat(dist.toFixed(2)),
        name: el.tags?.name || el.tags?.['addr:suburb'] || el.tags?.['addr:quarter'] || '',
        city: el.tags?.['addr:city'] || el.tags?.['is_in:city'] || '',
        state: el.tags?.['addr:state'] || el.tags?.['is_in:state'] || '',
      });
    }
  }

  const allResults = Array.from(seen.values()).sort((a, b) => a.distance - b.distance);
  const results = allResults.filter((p) => isServiceablePincode(p.pincode));
  const excludedResults = allResults.filter((p) => !isServiceablePincode(p.pincode));
  return { allResults, results, excludedResults, mislabeledFiltered };
}

module.exports = { haversine, fetchPincodesFromOverpass };
