import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { storesApi, pincodesApi } from '../services/api';
import toast from 'react-hot-toast';
import { downloadExcel } from '../utils/exportExcel';
import {
  Search, RefreshCw, Store, ChevronDown, Copy, Download,
  Hash, ArrowDownRight, ArrowUpRight, Radius, X,
} from 'lucide-react';
import HyperlocalBadge from '../components/HyperlocalBadge';

const RANGES = [5, 10, 12, 15, 20];

const ZONES = [
  { key: 'z0', label: '< 5 km',    max: 5,  dot: 'bg-emerald-500', chip: 'bg-emerald-50 border-emerald-200 text-emerald-900' },
  { key: 'z1', label: '5 – 10 km', max: 10, dot: 'bg-blue-500',    chip: 'bg-blue-50 border-blue-200 text-blue-900' },
  { key: 'z2', label: '10 – 15 km', max: 15, dot: 'bg-amber-500',  chip: 'bg-amber-50 border-amber-200 text-amber-900' },
  { key: 'z3', label: '15 – 20 km', max: 99, dot: 'bg-orange-500', chip: 'bg-orange-50 border-orange-200 text-orange-900' },
];

function getZone(d) {
  return ZONES.find((z) => d <= z.max) || ZONES[ZONES.length - 1];
}

/**
 * Every pincode within a radius of a store — no Shiprocket serviceability
 * filtering of any kind.
 *
 * The API splits its results into serviceable (`pincodes`) and
 * non-serviceable (`excluded_pincodes`); this page simply merges the two back
 * together, which is exactly the unfiltered set the geographic search found.
 * That means no extra backend call and a shared cache with Pincode Finder: a
 * store+range already searched there resolves here instantly.
 */
export default function AllPincodes() {
  const [stores, setStores] = useState([]);
  const [selectedStore, setSelectedStore] = useState(null);
  const [range, setRange] = useState(10);
  const [results, setResults] = useState([]);
  const [meta, setMeta] = useState(null);
  const [searching, setSearching] = useState(false);
  const [loadingStores, setLoadingStores] = useState(true);
  const [storeOpen, setStoreOpen] = useState(false);
  const [storeSearch, setStoreSearch] = useState('');
  const [activeZone, setActiveZone] = useState('all');
  const [filter, setFilter] = useState('');

  const abortRef = useRef(null);
  const storeSearchRef = useRef(null);

  useEffect(() => {
    (async () => {
      try {
        const { data } = await storesApi.getAll();
        setStores(data);
        if (data.length > 0) setSelectedStore(data[0]);
      } catch {
        toast.error('Failed to load stores');
      } finally {
        setLoadingStores(false);
      }
    })();
  }, []);

  useEffect(() => {
    if (storeOpen) storeSearchRef.current?.focus();
  }, [storeOpen]);

  // Merge the serviceable and non-serviceable halves into one distance-sorted list.
  const applyData = useCallback((data) => {
    const merged = [...(data.pincodes || []), ...(data.excluded_pincodes || [])]
      .sort((a, b) => a.distance - b.distance);
    setResults(merged);
    setMeta({ cached: data.cached, cached_at: data.cached_at, stale: data.stale_fallback });
    return merged;
  }, []);

  const reset = useCallback(() => {
    setResults([]);
    setMeta(null);
    setActiveZone('all');
    setFilter('');
  }, []);

  // Show cached results immediately when the store or range changes.
  useEffect(() => {
    abortRef.current?.abort();
    setSearching(false);
    reset();
    if (!selectedStore) return;

    let cancelled = false;
    (async () => {
      try {
        const { data } = await pincodesApi.getNearby(selectedStore.id, range, { cacheOnly: true });
        if (cancelled) return;
        if ((data.total_found ?? 0) > 0) applyData(data);
      } catch {
        /* nothing cached yet — the user can run a search */
      }
    })();

    return () => { cancelled = true; };
  }, [selectedStore?.id, range, applyData, reset]);

  const handleSearch = async (refresh = false) => {
    if (!selectedStore) {
      toast.error('Select a store first');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setSearching(true);
    setActiveZone('all');
    setFilter('');

    try {
      const { data } = await pincodesApi.getNearby(selectedStore.id, range, {
        refresh,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;

      const merged = applyData(data);
      if (data.stale_fallback) {
        toast('OpenStreetMap unavailable — showing last cached results', { icon: '⚠️' });
      } else if (merged.length === 0) {
        toast('No pincodes found in this range', { icon: '📭' });
      } else if (data.cached) {
        toast.success(`${merged.length} pincodes within ${range} km (cached)`);
      } else {
        toast.success(`Found ${merged.length} pincodes within ${range} km`);
      }
    } catch (err) {
      if (controller.signal.aborted || err.code === 'ERR_CANCELED') return;
      toast.error(
        err.code === 'ECONNABORTED'
          ? 'Search timed out — try again or use a smaller range'
          : err.response?.data?.error || 'Search failed. Try again.'
      );
    } finally {
      if (!controller.signal.aborted) setSearching(false);
    }
  };

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return results.filter((p) => {
      if (activeZone !== 'all' && getZone(p.distance).key !== activeZone) return false;
      if (!q) return true;
      return (
        p.pincode.includes(q) ||
        (p.name || '').toLowerCase().includes(q) ||
        (p.city || '').toLowerCase().includes(q)
      );
    });
  }, [results, activeZone, filter]);

  const grouped = useMemo(() => {
    return ZONES.map((zone) => ({
      zone,
      items: filtered.filter((p) => getZone(p.distance).key === zone.key),
    })).filter((g) => g.items.length > 0);
  }, [filtered]);

  const zoneCounts = useMemo(() => {
    const counts = {};
    for (const zone of ZONES) {
      counts[zone.key] = results.filter((p) => getZone(p.distance).key === zone.key).length;
    }
    return counts;
  }, [results]);

  const nearest = results[0];
  const farthest = results[results.length - 1];

  const copyAll = () => {
    if (filtered.length === 0) return;
    navigator.clipboard.writeText(filtered.map((p) => p.pincode).join(', '));
    toast.success(`${filtered.length} pincodes copied`);
  };

  const exportExcel = () => {
    if (filtered.length === 0) return;
    const rows = [['Pincode', 'Distance (km)', 'Area', 'City', 'State']];
    filtered.forEach((p) =>
      rows.push([p.pincode, p.distance, p.name || '', p.city || '', p.state || ''])
    );
    downloadExcel(rows, `${selectedStore?.store_name}_${range}km_all_pincodes.xlsx`);
  };

  const visibleStores = stores.filter((s) => {
    const q = storeSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      s.store_name.toLowerCase().includes(q) ||
      (s.city_name || '').toLowerCase().includes(q) ||
      (s.pincode || '').includes(q)
    );
  });

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* ── Controls ─────────────────────────────────────────── */}
      <div className="px-6 py-5 bg-white border-b border-gray-200 flex-shrink-0">
        <div className="flex items-start justify-between gap-4 mb-4">
          <div>
            <h1 className="text-xl font-bold text-gray-900 flex items-center gap-2">
              <Radius className="w-5 h-5 text-tss-red" />
              All Pincodes by Distance
            </h1>
            <p className="text-sm text-gray-500 mt-0.5">
              Every pincode within the selected radius of a store. No Shiprocket filtering.
            </p>
          </div>
          {meta?.cached && (
            <span className="text-xs text-gray-500 bg-gray-100 px-2.5 py-1 rounded-full whitespace-nowrap">
              cached{meta.cached_at ? ` · ${meta.cached_at}` : ''}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-end gap-3">
          {/* Store picker */}
          <div className="relative min-w-[260px] flex-1 max-w-md">
            <label className="block text-xs font-medium text-gray-500 mb-1.5">Store</label>
            <button
              type="button"
              onClick={() => setStoreOpen((o) => !o)}
              disabled={loadingStores}
              className="w-full flex items-center justify-between gap-2 px-3 py-2.5 bg-white border border-gray-300 rounded-lg text-sm hover:border-gray-400 transition-colors disabled:opacity-60"
            >
              <span className="flex items-center gap-2 min-w-0">
                <Store className="w-4 h-4 text-gray-400 flex-shrink-0" />
                <span className="truncate font-medium text-gray-900">
                  {loadingStores
                    ? 'Loading stores…'
                    : selectedStore?.store_name || 'Select a store'}
                </span>
                {selectedStore?.is_hyperlocal ? <HyperlocalBadge /> : null}
              </span>
              <ChevronDown className="w-4 h-4 text-gray-400 flex-shrink-0" />
            </button>

            {storeOpen && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setStoreOpen(false)} />
                <div className="absolute z-20 mt-1 w-full bg-white border border-gray-200 rounded-lg shadow-lg max-h-80 overflow-hidden flex flex-col">
                  <div className="p-2 border-b border-gray-100">
                    <input
                      ref={storeSearchRef}
                      value={storeSearch}
                      onChange={(e) => setStoreSearch(e.target.value)}
                      placeholder="Search stores…"
                      className="w-full px-3 py-2 text-sm border border-gray-200 rounded-md focus:outline-none focus:ring-2 focus:ring-tss-red/30"
                    />
                  </div>
                  <div className="overflow-y-auto">
                    {visibleStores.length === 0 && (
                      <p className="px-3 py-4 text-sm text-gray-500 text-center">No stores match</p>
                    )}
                    {visibleStores.map((s) => (
                      <button
                        key={s.id}
                        onClick={() => {
                          setSelectedStore(s);
                          setStoreOpen(false);
                          setStoreSearch('');
                        }}
                        className={`w-full text-left px-3 py-2.5 text-sm hover:bg-gray-50 transition-colors ${
                          s.id === selectedStore?.id ? 'bg-red-50' : ''
                        }`}
                      >
                        <span className="font-medium text-gray-900">{s.store_name}</span>
                        <span className="block text-xs text-gray-500">
                          {s.city_name || '—'} · {s.pincode || '—'}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Range presets */}
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1.5">Range</label>
            <div className="flex gap-1.5">
              {RANGES.map((r) => (
                <button
                  key={r}
                  onClick={() => setRange(r)}
                  className={`px-3.5 py-2.5 rounded-lg text-sm font-semibold transition-colors ${
                    range === r
                      ? 'bg-tss-red text-white'
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                  }`}
                >
                  {r}
                </button>
              ))}
              <span className="self-center text-sm text-gray-400 ml-0.5">km</span>
            </div>
          </div>

          <button
            onClick={() => handleSearch(false)}
            disabled={searching || !selectedStore}
            className="flex items-center gap-2 px-5 py-2.5 bg-tss-red text-white rounded-lg text-sm font-semibold hover:bg-red-700 transition-colors disabled:opacity-60"
          >
            {searching ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" /> Searching…
              </>
            ) : (
              <>
                <Search className="w-4 h-4" /> Find Pincodes
              </>
            )}
          </button>

          {results.length > 0 && (
            <button
              onClick={() => handleSearch(true)}
              disabled={searching}
              title="Ignore cache and re-fetch from OpenStreetMap"
              className="flex items-center gap-2 px-3 py-2.5 bg-gray-100 text-gray-600 rounded-lg text-sm font-medium hover:bg-gray-200 transition-colors disabled:opacity-60"
            >
              <RefreshCw className="w-4 h-4" /> Refresh
            </button>
          )}
        </div>
      </div>

      {/* ── Summary ──────────────────────────────────────────── */}
      {results.length > 0 && (
        <div className="px-6 py-3.5 bg-white border-b border-gray-200 flex-shrink-0 flex flex-wrap items-center gap-x-8 gap-y-3">
          <Stat
            icon={<Hash className="w-4 h-4 text-tss-red" />}
            tint="bg-red-50"
            label="Total Pincodes"
            value={results.length}
          />
          {nearest && (
            <Stat
              icon={<ArrowDownRight className="w-4 h-4 text-emerald-600" />}
              tint="bg-emerald-50"
              label="Nearest"
              value={nearest.pincode}
              sub={`${nearest.distance} km`}
            />
          )}
          {farthest && (
            <Stat
              icon={<ArrowUpRight className="w-4 h-4 text-orange-600" />}
              tint="bg-orange-50"
              label="Farthest"
              value={farthest.pincode}
              sub={`${farthest.distance} km`}
            />
          )}

          {/* Zone filter pills */}
          <div className="flex flex-wrap items-center gap-1.5 ml-auto">
            <ZonePill
              active={activeZone === 'all'}
              onClick={() => setActiveZone('all')}
              label="All"
              count={results.length}
            />
            {ZONES.filter((z) => zoneCounts[z.key] > 0).map((z) => (
              <ZonePill
                key={z.key}
                active={activeZone === z.key}
                onClick={() => setActiveZone(z.key)}
                label={z.label}
                count={zoneCounts[z.key]}
                dot={z.dot}
              />
            ))}
          </div>
        </div>
      )}

      {/* ── Results ──────────────────────────────────────────── */}
      <div className="flex-1 overflow-y-auto bg-gray-50">
        {results.length === 0 ? (
          <EmptyState searching={searching} hasStore={!!selectedStore} range={range} />
        ) : (
          <div className="p-6">
            <div className="flex flex-wrap items-center gap-3 mb-5">
              <div className="relative flex-1 min-w-[220px] max-w-sm">
                <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="Filter by pincode, area or city…"
                  className="w-full pl-9 pr-8 py-2 text-sm bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-tss-red/30"
                />
                {filter && (
                  <button
                    onClick={() => setFilter('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              <span className="text-sm text-gray-500">
                Showing <strong className="text-gray-900">{filtered.length}</strong>
                {filtered.length !== results.length && ` of ${results.length}`}
              </span>

              <div className="flex gap-2 ml-auto">
                <button
                  onClick={copyAll}
                  disabled={filtered.length === 0}
                  className="flex items-center gap-1.5 px-3 py-2 bg-white border border-gray-200 hover:bg-gray-100 text-gray-700 rounded-lg text-xs font-medium transition-colors disabled:opacity-50"
                >
                  <Copy className="w-3.5 h-3.5" /> Copy All
                </button>
                <button
                  onClick={exportExcel}
                  disabled={filtered.length === 0}
                  className="flex items-center gap-1.5 px-3 py-2 bg-white border border-gray-200 hover:bg-gray-100 text-gray-700 rounded-lg text-xs font-medium transition-colors disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" /> Export Excel
                </button>
              </div>
            </div>

            {filtered.length === 0 ? (
              <p className="text-sm text-gray-500 text-center py-12">
                No pincodes match this filter.
              </p>
            ) : (
              <div className="space-y-6">
                {grouped.map(({ zone, items }) => (
                  <section key={zone.key}>
                    <div className="flex items-center gap-2 mb-2.5">
                      <span className={`w-2.5 h-2.5 rounded-full ${zone.dot}`} />
                      <h2 className="text-sm font-semibold text-gray-700 uppercase tracking-wide">
                        {zone.label}
                      </h2>
                      <span className="text-xs text-gray-400">({items.length})</span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {items.map((p) => (
                        <span
                          key={p.pincode}
                          title={[p.name, p.city, p.state].filter(Boolean).join(', ') || undefined}
                          className={`inline-flex items-baseline gap-1.5 px-3 py-1.5 rounded-lg border text-sm font-mono font-semibold ${zone.chip}`}
                        >
                          {p.pincode}
                          <span className="text-xs font-sans font-normal opacity-60">
                            {p.distance}km
                          </span>
                        </span>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Stat({ icon, tint, label, value, sub }) {
  return (
    <div className="flex items-center gap-2.5">
      <div className={`w-9 h-9 rounded-lg flex items-center justify-center ${tint}`}>{icon}</div>
      <div>
        <p className="text-xs text-gray-500 leading-tight">{label}</p>
        <p className="text-base font-bold text-gray-900 leading-tight font-mono">
          {value}
          {sub && <span className="ml-1.5 text-xs font-sans font-normal text-gray-400">{sub}</span>}
        </p>
      </div>
    </div>
  );
}

function ZonePill({ active, onClick, label, count, dot }) {
  return (
    <button
      onClick={onClick}
      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
        active
          ? 'bg-gray-900 text-white border-gray-900'
          : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
      }`}
    >
      {dot && <span className={`w-2 h-2 rounded-full ${dot}`} />}
      {label}
      <span className={active ? 'text-gray-300' : 'text-gray-400'}>{count}</span>
    </button>
  );
}

function EmptyState({ searching, hasStore, range }) {
  return (
    <div className="h-full flex flex-col items-center justify-center text-center px-6">
      <div className="w-14 h-14 rounded-2xl bg-white border border-gray-200 flex items-center justify-center mb-4">
        {searching ? (
          <RefreshCw className="w-6 h-6 text-tss-red animate-spin" />
        ) : (
          <Radius className="w-6 h-6 text-gray-300" />
        )}
      </div>
      <p className="text-gray-900 font-semibold">
        {searching ? 'Searching OpenStreetMap…' : 'No results yet'}
      </p>
      <p className="text-sm text-gray-500 mt-1 max-w-sm">
        {searching
          ? 'A fresh search can take up to a minute for larger ranges.'
          : hasStore
          ? `Hit “Find Pincodes” to list every pincode within ${range} km of this store.`
          : 'Select a store to begin.'}
      </p>
    </div>
  );
}
