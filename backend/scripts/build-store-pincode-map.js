/**
 * CLI build of the store → pincode mapping table.
 *
 *   node scripts/build-store-pincode-map.js              # fill gaps, reuse cache
 *   node scripts/build-store-pincode-map.js --refresh    # ignore cache, re-query OSM
 *   node scripts/build-store-pincode-map.js --missing    # only stores with no row yet
 *
 * Takes roughly a minute per uncached store, so a cold full build is a
 * long-running job — see the /api/store-pincode-map/rebuild endpoint for
 * triggering the same work on a deployed instance.
 */
require('dotenv').config();
const { buildStorePincodeMap, getMap } = require('../lib/storePincodeMap');

const refresh = process.argv.includes('--refresh');
const onlyMissing = process.argv.includes('--missing');

buildStorePincodeMap({ refresh, onlyMissing })
  .then((state) => {
    const rows = getMap();
    console.log(`\nDone. ${state.done} built, ${state.failed} failed. Table holds ${rows.length} rows.`);
    process.exit(state.failed > 0 ? 1 : 0);
  })
  .catch((err) => {
    console.error('Build failed:', err.message);
    process.exit(1);
  });
