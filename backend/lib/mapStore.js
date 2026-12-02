/**
 * Storage for `store_mapped_pincodes`.
 *
 * This table is the one piece of the app meant to be queried from outside it —
 * by SQL clients, BI tools, other services — so it lives in Postgres rather
 * than in the SQLite file the rest of the app uses. SQLite is a file on one
 * container's volume and nothing else can reach it; Postgres can be pointed at
 * from anywhere.
 *
 * Postgres is used whenever DATABASE_URL is set. Without it the table falls
 * back to SQLite, which keeps local development working with no extra
 * infrastructure — the schemas and the API responses are identical either way,
 * so callers never branch on the backend.
 *
 * Every function is async because the Postgres driver is; the SQLite path is
 * synchronous underneath and simply returns resolved values.
 */
const DATABASE_URL = process.env.DATABASE_URL || '';
const usingPostgres = !!DATABASE_URL;

let pool = null;
let readyPromise = null;

const COLUMNS = `store_id, store_name, store_pincode, store_lat, store_lon,
                 p0, p1, p2, p3, p0_count, p1_count, p2_count, p3_count, built_at`;

function getPool() {
  if (!pool) {
    const { Pool } = require('pg');
    pool = new Pool({
      connectionString: DATABASE_URL,
      // Railway's managed Postgres presents a self-signed certificate.
      ssl: /\bsslmode=disable\b/.test(DATABASE_URL)
        ? false
        : { rejectUnauthorized: false },
      max: parseInt(process.env.PG_POOL_MAX || '5', 10),
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 15000,
    });
    pool.on('error', (err) => console.error('[mapStore] idle pg client error:', err.message));
  }
  return pool;
}

const PG_SCHEMA = `
  CREATE TABLE IF NOT EXISTS store_mapped_pincodes (
    store_id      INTEGER PRIMARY KEY,
    store_name    TEXT NOT NULL,
    store_pincode TEXT,
    store_lat     DOUBLE PRECISION NOT NULL,
    store_lon     DOUBLE PRECISION NOT NULL,
    p0 TEXT NOT NULL DEFAULT '',
    p1 TEXT NOT NULL DEFAULT '',
    p2 TEXT NOT NULL DEFAULT '',
    p3 TEXT NOT NULL DEFAULT '',
    p0_count INTEGER NOT NULL DEFAULT 0,
    p1_count INTEGER NOT NULL DEFAULT 0,
    p2_count INTEGER NOT NULL DEFAULT 0,
    p3_count INTEGER NOT NULL DEFAULT 0,
    built_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
`;

/** Create the table on first use. Safe to call repeatedly. */
async function ensureReady() {
  if (!usingPostgres) return;
  if (!readyPromise) {
    readyPromise = getPool()
      .query(PG_SCHEMA)
      .then(() => console.log('[mapStore] Postgres ready — store_mapped_pincodes'))
      .catch((err) => {
        readyPromise = null; // let a later call retry
        throw err;
      });
  }
  return readyPromise;
}

function sqliteDb() {
  return require('../db/database').getDb();
}

const SQLITE_UPSERT = `
  INSERT INTO store_mapped_pincodes (
    store_id, store_name, store_pincode, store_lat, store_lon,
    p0, p1, p2, p3, p0_count, p1_count, p2_count, p3_count, built_at
  ) VALUES (
    @store_id, @store_name, @store_pincode, @store_lat, @store_lon,
    @p0, @p1, @p2, @p3, @p0_count, @p1_count, @p2_count, @p3_count, CURRENT_TIMESTAMP
  )
  ON CONFLICT(store_id) DO UPDATE SET
    store_name = excluded.store_name, store_pincode = excluded.store_pincode,
    store_lat = excluded.store_lat, store_lon = excluded.store_lon,
    p0 = excluded.p0, p1 = excluded.p1, p2 = excluded.p2, p3 = excluded.p3,
    p0_count = excluded.p0_count, p1_count = excluded.p1_count,
    p2_count = excluded.p2_count, p3_count = excluded.p3_count,
    built_at = CURRENT_TIMESTAMP
`;

const PG_UPSERT = `
  INSERT INTO store_mapped_pincodes (
    store_id, store_name, store_pincode, store_lat, store_lon,
    p0, p1, p2, p3, p0_count, p1_count, p2_count, p3_count, built_at
  ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, NOW())
  ON CONFLICT (store_id) DO UPDATE SET
    store_name = EXCLUDED.store_name, store_pincode = EXCLUDED.store_pincode,
    store_lat = EXCLUDED.store_lat, store_lon = EXCLUDED.store_lon,
    p0 = EXCLUDED.p0, p1 = EXCLUDED.p1, p2 = EXCLUDED.p2, p3 = EXCLUDED.p3,
    p0_count = EXCLUDED.p0_count, p1_count = EXCLUDED.p1_count,
    p2_count = EXCLUDED.p2_count, p3_count = EXCLUDED.p3_count,
    built_at = NOW()
`;

async function upsertRow(row) {
  if (!usingPostgres) {
    sqliteDb().prepare(SQLITE_UPSERT).run(row);
    return;
  }
  await ensureReady();
  await getPool().query(PG_UPSERT, [
    row.store_id, row.store_name, row.store_pincode, row.store_lat, row.store_lon,
    row.p0, row.p1, row.p2, row.p3,
    row.p0_count, row.p1_count, row.p2_count, row.p3_count,
  ]);
}

async function listRows() {
  if (!usingPostgres) {
    return sqliteDb()
      .prepare(`SELECT ${COLUMNS} FROM store_mapped_pincodes ORDER BY store_name`)
      .all();
  }
  await ensureReady();
  const { rows } = await getPool().query(
    `SELECT ${COLUMNS} FROM store_mapped_pincodes ORDER BY store_name`
  );
  return rows;
}

async function getRow(storeId) {
  if (!usingPostgres) {
    return sqliteDb()
      .prepare(`SELECT ${COLUMNS} FROM store_mapped_pincodes WHERE store_id = ?`)
      .get(storeId);
  }
  await ensureReady();
  const { rows } = await getPool().query(
    `SELECT ${COLUMNS} FROM store_mapped_pincodes WHERE store_id = $1`,
    [storeId]
  );
  return rows[0];
}

async function builtStoreIds() {
  if (!usingPostgres) {
    return sqliteDb()
      .prepare('SELECT store_id FROM store_mapped_pincodes')
      .all()
      .map((r) => r.store_id);
  }
  await ensureReady();
  const { rows } = await getPool().query('SELECT store_id FROM store_mapped_pincodes');
  return rows.map((r) => r.store_id);
}

/** Where the table actually lives — surfaced in the API so the UI can say so. */
function backendInfo() {
  if (!usingPostgres) return { backend: 'sqlite', queryable: false };
  let host = 'postgres';
  try {
    host = new URL(DATABASE_URL).host;
  } catch { /* malformed URL — keep the generic label */ }
  return { backend: 'postgres', queryable: true, host };
}

module.exports = {
  usingPostgres,
  ensureReady,
  upsertRow,
  listRows,
  getRow,
  builtStoreIds,
  backendInfo,
};
