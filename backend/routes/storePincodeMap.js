const express = require('express');
const { authMiddleware } = require('../middleware/auth');
const { adminMiddleware } = require('../middleware/admin');
const {
  BANDS,
  buildStorePincodeMap,
  cancelBuild,
  getBuildState,
  getMap,
  getMapRow,
} = require('../lib/storePincodeMap');
const { backendInfo } = require('../lib/mapStore');

const router = express.Router();
router.use(authMiddleware);

const BAND_META = BANDS.map(({ col, km }) => ({ column: col, range_km: km }));

router.get('/', async (_req, res) => {
  try {
    res.json({
      bands: BAND_META,
      storage: backendInfo(),
      rows: await getMap(),
      build: getBuildState(),
    });
  } catch (err) {
    console.error('[pincode-map] read failed:', err.message);
    res.status(503).json({ error: `Could not read the mapping table: ${err.message}` });
  }
});

router.get('/status', (_req, res) => {
  res.json(getBuildState());
});

router.get('/:storeId', async (req, res) => {
  try {
    const row = await getMapRow(parseInt(req.params.storeId, 10));
    if (!row) return res.status(404).json({ error: 'No mapping for this store yet' });
    res.json(row);
  } catch (err) {
    res.status(503).json({ error: `Could not read the mapping table: ${err.message}` });
  }
});

/**
 * Kicks the build off in the background and answers immediately: a full
 * rebuild makes one Overpass call per store and runs for far longer than any
 * sensible HTTP timeout. Clients poll /status for progress.
 */
router.post('/rebuild', adminMiddleware, (req, res) => {
  const state = getBuildState();
  if (state.running) {
    return res.status(409).json({ error: 'A build is already running', build: state });
  }

  const refresh = req.body?.refresh === true || req.query.refresh === '1';
  const onlyMissing = req.body?.only_missing === true || req.query.only_missing === '1';

  buildStorePincodeMap({ refresh, onlyMissing }).catch((err) => {
    console.error('[pincode-map] build crashed:', err.message);
  });

  res.status(202).json({ started: true, refresh, only_missing: onlyMissing, build: getBuildState() });
});

router.post('/cancel', adminMiddleware, (_req, res) => {
  res.json({ cancelled: true, build: cancelBuild() });
});

module.exports = router;
