import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { pincodeMapApi } from '../services/api';
import { useAuth } from '../context/AuthContext';
import toast from 'react-hot-toast';
import { downloadExcel } from '../utils/exportExcel';
import {
  Table2, Search, Download, Copy, RefreshCw, X, ChevronRight, AlertCircle,
} from 'lucide-react';

const BAND_LABELS = { p0: '5 km', p1: '10 km', p2: '15 km', p3: '20 km' };
const BAND_COLS = ['p0', 'p1', 'p2', 'p3'];

/**
 * The store_mapped_pincodes table.
 *
 * Each row is one store with the pincodes inside 5/10/15/20 km as
 * comma-separated lists. The bands are nested — p1 contains everything in p0
 * and more — so the counts climb left to right.
 */
export default function PincodeMap() {
  const { user } = useAuth();
  const [rows, setRows] = useState([]);
  const [build, setBuild] = useState(null);
  const [storage, setStorage] = useState(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [detail, setDetail] = useState(null); // { row, col }
  const pollRef = useRef(null);

  const isAdmin = !!user?.isAdmin;

  const load = useCallback(async ({ silent = false } = {}) => {
    try {
      const { data } = await pincodeMapApi.getAll();
      setRows(data.rows || []);
      setBuild(data.build || null);
      setStorage(data.storage || null);
      return data.build;
    } catch {
      if (!silent) toast.error('Failed to load the pincode map');
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // While a build is running, poll so the progress bar advances and rows appear.
  useEffect(() => {
    if (!build?.running) {
      if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
      return;
    }
    if (pollRef.current) return;

    pollRef.current = setInterval(async () => {
      const state = await load({ silent: true });
      if (state && !state.running) {
        clearInterval(pollRef.current);
        pollRef.current = null;
        toast.success(`Build finished — ${state.done} stores mapped${state.failed ? `, ${state.failed} failed` : ''}`);
      }
    }, 5000);

    return () => {
      if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    };
  }, [build?.running, load]);

  const startRebuild = async (refresh) => {
    try {
      await pincodeMapApi.rebuild({ refresh });
      toast.success(refresh ? 'Full rebuild started' : 'Build started — filling gaps');
      load({ silent: true });
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not start the build');
    }
  };

  const cancelBuild = async () => {
    try {
      await pincodeMapApi.cancel();
      toast('Cancelling after the current store…', { icon: '🛑' });
      load({ silent: true });
    } catch {
      toast.error('Could not cancel');
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.store_name.toLowerCase().includes(q) ||
        String(r.store_pincode || '').includes(q) ||
        String(r.store_id).includes(q) ||
        BAND_COLS.some((c) => (r[c] || '').includes(q))
    );
  }, [rows, query]);

  const exportTable = () => {
    if (filtered.length === 0) return;
    const header = [
      'store_id', 'store_name', 'store_pincode', 'store_lat', 'store_lon',
      'p0 (5km)', 'p1 (10km)', 'p2 (15km)', 'p3 (20km)',
      'p0_count', 'p1_count', 'p2_count', 'p3_count', 'built_at',
    ];
    const data = filtered.map((r) => [
      r.store_id, r.store_name, r.store_pincode, r.store_lat, r.store_lon,
      r.p0, r.p1, r.p2, r.p3,
      r.p0_count, r.p1_count, r.p2_count, r.p3_count, r.built_at,
    ]);
    downloadExcel([header, ...data], 'store_mapped_pincodes.xlsx');
  };

  const copyCell = (value, label) => {
    if (!value) return;
    navigator.clipboard.writeText(value);
    toast.success(`${label} copied`);
  };

  const progressPct = build?.total ? Math.round(((build.done + build.failed) / build.total) * 100) : 0;

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Header */}
      <div className="px-6 py-5 bg-white border-b border-gray-200 flex-shrink-0">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-gray-900 flex items-center gap-2">
              <Table2 className="w-5 h-5 text-tss-red" />
              Store → Pincode Map
            </h1>
            <p className="text-sm text-gray-500 mt-0.5">
              <code className="text-xs bg-gray-100 px-1.5 py-0.5 rounded">store_mapped_pincodes</code>
              {' '}— pincodes within 5/10/15/20 km of each store. Bands are nested: p1 includes all of p0.
            </p>
            {storage && (
              <p className="text-xs text-gray-400 mt-1">
                {storage.backend === 'postgres' ? (
                  <>Stored in Postgres ({storage.host}) — queryable with any SQL client or BI tool.</>
                ) : (
                  <>Stored in local SQLite — set DATABASE_URL to use Postgres.</>
                )}
              </p>
            )}
          </div>

          <div className="flex items-center gap-2">
            {isAdmin && !build?.running && (
              <>
                <button
                  onClick={() => startRebuild(false)}
                  className="flex items-center gap-1.5 px-3 py-2 bg-white border border-gray-200 hover:bg-gray-50 text-gray-700 rounded-lg text-xs font-medium"
                  title="Reuse cached searches where available"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Build
                </button>
                <button
                  onClick={() => startRebuild(true)}
                  className="flex items-center gap-1.5 px-3 py-2 bg-tss-red text-white hover:bg-red-700 rounded-lg text-xs font-medium"
                  title="Ignore cache and re-query OpenStreetMap for every store"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Full Rebuild
                </button>
              </>
            )}
            {isAdmin && build?.running && (
              <button
                onClick={cancelBuild}
                className="flex items-center gap-1.5 px-3 py-2 bg-white border border-gray-200 hover:bg-gray-50 text-gray-700 rounded-lg text-xs font-medium"
              >
                <X className="w-3.5 h-3.5" /> Cancel
              </button>
            )}
            <button
              onClick={exportTable}
              disabled={filtered.length === 0}
              className="flex items-center gap-1.5 px-3 py-2 bg-white border border-gray-200 hover:bg-gray-50 text-gray-700 rounded-lg text-xs font-medium disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" /> Export Excel
            </button>
          </div>
        </div>

        {/* Build progress */}
        {build?.running && (
          <div className="mt-4 p-3 bg-blue-50 border border-blue-200 rounded-lg">
            <div className="flex items-center justify-between text-xs text-blue-900 mb-1.5">
              <span className="font-medium">
                Building… {build.done + build.failed} / {build.total}
                {build.current ? ` · ${build.current}` : ''}
              </span>
              <span>{progressPct}%</span>
            </div>
            <div className="h-1.5 bg-blue-100 rounded-full overflow-hidden">
              <div className="h-full bg-blue-600 transition-all" style={{ width: `${progressPct}%` }} />
            </div>
            <p className="text-xs text-blue-700 mt-1.5">
              Each uncached store needs its own OpenStreetMap query, so a full build takes a while.
              You can leave this page — the build keeps running on the server.
            </p>
          </div>
        )}

        {!build?.running && build?.skipped > 0 && (
          <div className="mt-3 flex items-start gap-2 text-xs text-gray-600 bg-gray-50 border border-gray-200 rounded-lg p-2.5">
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-px text-gray-400" />
            <span>
              <strong>{build.skipped} store(s) skipped</strong> — no usable coordinates (latitude/longitude are 0):{' '}
              {(build.skippedStores || []).join(', ')}. Fix their coordinates in Store Manager, then build again.
            </span>
          </div>
        )}

        {!build?.running && build?.failed > 0 && (
          <div className="mt-3 flex items-start gap-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-px" />
            <span>
              Last build: {build.done} mapped, <strong>{build.failed} failed</strong>
              {build.lastError ? ` — ${build.lastError}` : ''}. Run Build again to retry the gaps.
            </span>
          </div>
        )}
      </div>

      {/* Toolbar */}
      <div className="px-6 py-3 bg-white border-b border-gray-200 flex-shrink-0 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-sm">
          <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search store, store pincode, or a pincode inside a band…"
            className="w-full pl-9 pr-8 py-2 text-sm bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-tss-red/30"
          />
          {query && (
            <button
              onClick={() => setQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
        <span className="text-sm text-gray-500">
          <strong className="text-gray-900">{filtered.length}</strong>
          {filtered.length !== rows.length && ` of ${rows.length}`} stores
        </span>
      </div>

      {/* Table */}
      <div className="flex-1 overflow-auto bg-gray-50">
        {loading ? (
          <div className="h-full flex items-center justify-center">
            <RefreshCw className="w-6 h-6 text-tss-red animate-spin" />
          </div>
        ) : rows.length === 0 ? (
          <EmptyState isAdmin={isAdmin} onBuild={() => startRebuild(false)} running={build?.running} />
        ) : (
          <table className="w-full text-sm border-collapse">
            <thead className="sticky top-0 bg-white shadow-sm z-10">
              <tr className="text-left text-xs uppercase tracking-wide text-gray-500">
                <th className="px-4 py-3 font-semibold">Store</th>
                <th className="px-3 py-3 font-semibold">ID</th>
                <th className="px-3 py-3 font-semibold">Pincode</th>
                <th className="px-3 py-3 font-semibold">Lat / Lon</th>
                {BAND_COLS.map((c) => (
                  <th key={c} className="px-3 py-3 font-semibold whitespace-nowrap">
                    {c} <span className="text-gray-400 normal-case">({BAND_LABELS[c]})</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => (
                <tr key={r.store_id} className="bg-white border-t border-gray-100 hover:bg-gray-50">
                  <td className="px-4 py-2.5 font-medium text-gray-900">
                    <span className="flex items-center gap-1.5">
                      {r.store_name}
                      {r.p3_count === 0 && (
                        <span
                          title="No pincodes found even at 20 km — check this store's latitude/longitude"
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-800"
                        >
                          <AlertCircle className="w-3 h-3" /> check coords
                        </span>
                      )}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-gray-500 font-mono text-xs">{r.store_id}</td>
                  <td className="px-3 py-2.5 text-gray-600 font-mono text-xs">{r.store_pincode || '—'}</td>
                  <td className="px-3 py-2.5 text-gray-500 font-mono text-xs whitespace-nowrap">
                    {Number(r.store_lat).toFixed(4)}, {Number(r.store_lon).toFixed(4)}
                  </td>
                  {BAND_COLS.map((c) => (
                    <td key={c} className="px-3 py-2.5">
                      <button
                        onClick={() => setDetail({ row: r, col: c })}
                        disabled={!r[`${c}_count`]}
                        className="group flex items-center gap-1 text-left disabled:cursor-default"
                        title={r[`${c}_count`] ? 'View pincodes' : 'None'}
                      >
                        <span
                          className={`font-mono font-semibold ${
                            r[`${c}_count`] ? 'text-gray-900 group-hover:text-tss-red' : 'text-gray-300'
                          }`}
                        >
                          {r[`${c}_count`]}
                        </span>
                        {!!r[`${c}_count`] && (
                          <ChevronRight className="w-3 h-3 text-gray-300 group-hover:text-tss-red" />
                        )}
                      </button>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {detail && (
        <DetailModal
          row={detail.row}
          col={detail.col}
          onClose={() => setDetail(null)}
          onCopy={copyCell}
        />
      )}
    </div>
  );
}

function DetailModal({ row, col, onClose, onCopy }) {
  const list = (row[col] || '').split(',').filter(Boolean);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-6 bg-black/40" onClick={onClose}>
      <div
        className="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[80vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-gray-200 flex items-start justify-between gap-4">
          <div>
            <h2 className="font-bold text-gray-900">{row.store_name}</h2>
            <p className="text-sm text-gray-500">
              <code className="text-xs bg-gray-100 px-1.5 py-0.5 rounded">{col}</code>
              {' '}— {list.length} pincodes within {BAND_LABELS[col]}
            </p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          <div className="flex flex-wrap gap-1.5">
            {list.map((p) => (
              <span
                key={p}
                className="px-2.5 py-1 bg-gray-50 border border-gray-200 rounded-md text-sm font-mono text-gray-800"
              >
                {p}
              </span>
            ))}
          </div>
        </div>

        <div className="px-5 py-3 border-t border-gray-200 flex justify-end">
          <button
            onClick={() => onCopy(row[col], `${col} (${BAND_LABELS[col]})`)}
            className="flex items-center gap-1.5 px-3 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg text-xs font-medium"
          >
            <Copy className="w-3.5 h-3.5" /> Copy all {list.length}
          </button>
        </div>
      </div>
    </div>
  );
}

function EmptyState({ isAdmin, onBuild, running }) {
  return (
    <div className="h-full flex flex-col items-center justify-center text-center px-6">
      <div className="w-14 h-14 rounded-2xl bg-white border border-gray-200 flex items-center justify-center mb-4">
        <Table2 className="w-6 h-6 text-gray-300" />
      </div>
      <p className="text-gray-900 font-semibold">The table is empty</p>
      <p className="text-sm text-gray-500 mt-1 max-w-md">
        {isAdmin
          ? 'Run a build to map every store. Each uncached store needs its own OpenStreetMap query, so the first full build takes a while — it runs on the server, so you can navigate away.'
          : 'No mappings have been built yet. Ask devansh.saxena@thesouledstore.com to run a build.'}
      </p>
      {isAdmin && !running && (
        <button
          onClick={onBuild}
          className="mt-4 flex items-center gap-2 px-4 py-2.5 bg-tss-red text-white rounded-lg text-sm font-semibold hover:bg-red-700"
        >
          <RefreshCw className="w-4 h-4" /> Build the table
        </button>
      )}
    </div>
  );
}
