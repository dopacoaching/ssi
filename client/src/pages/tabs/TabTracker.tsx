import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import Layout from '../../components/Layout';
import EmptyState from '../../components/EmptyState';
import ConfirmModal from '../../components/ConfirmModal';
import {
  useTabs, TabOverview, TabStudentRow, TabSkipped,
} from '../../hooks/useTabs';

type Mode = 'DIST' | 'COLLECT';
type Filter = 'ALL' | 'ISSUED' | 'COLLECTED' | 'PENDING' | 'OTHER';
const FILTERS: Filter[] = ['ALL', 'ISSUED', 'COLLECTED', 'PENDING', 'OTHER'];
const FILTER_LABEL: Record<Filter, string> = {
  ALL: 'All', ISSUED: 'Issued', COLLECTED: 'Collected', PENDING: 'Pending return', OTHER: 'Day scholars / No tab',
};

const inputCls = 'border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400';
const primaryBtn = 'bg-indigo-600 text-white text-sm font-medium px-4 min-h-[44px] rounded-xl hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed';
const ghostBtn = 'border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 text-sm font-medium px-4 min-h-[44px] rounded-xl hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed';

function istToday() {
  return new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
}
function fmtTime(iso: string | null | undefined) {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true });
}
function fmtDay(ymd: string) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' });
}
function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('');
}
function matches(r: TabStudentRow, f: Filter) {
  switch (f) {
    case 'ISSUED': return !!r.dayLog;
    case 'COLLECTED': return r.dayLog?.status === 'COLLECTED';
    case 'PENDING': return !!r.openLog;
    case 'OTHER': return r.category === 'DAY_SCHOLAR' || r.category === 'NO_TAB';
    default: return true;
  }
}

interface Report { title: string; skipped: TabSkipped[]; extra?: string }

function AssignInline({ row, onDone }: { row: TabStudentRow; onDone: () => void }) {
  const { fetchTablets, createTablet, updateTablet } = useTabs();
  const [open, setOpen] = useState(false);
  const [tag, setTag] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const assetTag = tag.trim().toUpperCase();
    if (!assetTag) return;
    setBusy(true);
    try {
      const found = (await fetchTablets({ q: assetTag, status: 'all' })).find((t) => t.assetTag === assetTag);
      if (found) {
        if (!found.isActive) { toast.error('That tablet is deactivated'); return; }
        if (found.student) { toast.error(`${assetTag} is already assigned to ${found.student.fullName}`); return; }
        await updateTablet(found.id, { studentId: row.id });
      } else {
        await createTablet({ assetTag, studentId: row.id });
      }
      toast.success(`${assetTag} assigned to ${row.fullName}`);
      setOpen(false); setTag('');
      onDone();
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to assign tablet');
    } finally { setBusy(false); }
  }

  if (!open) {
    return <button onClick={() => setOpen(true)} className={ghostBtn}>Assign tablet</button>;
  }
  return (
    <form onSubmit={submit} className="flex gap-2 items-center">
      <input autoFocus value={tag} onChange={(e) => setTag(e.target.value.toUpperCase())} placeholder="Asset tag"
        maxLength={40} className={`${inputCls} w-32 font-mono min-h-[44px]`} aria-label="Asset tag" />
      <button type="submit" disabled={busy || !tag.trim()} className={primaryBtn}>{busy ? '…' : 'Save'}</button>
      <button type="button" onClick={() => setOpen(false)} className="text-sm text-gray-400 px-2 min-h-[44px]">Cancel</button>
    </form>
  );
}

export default function TabTracker() {
  const { fetchOverview, issue, collect, undo, setDayScholar } = useTabs();
  const [params, setParams] = useSearchParams();

  const today = istToday();
  const batchId = params.get('batchId') || '';
  const campusId = params.get('campusId') || '';
  const filterParam = (params.get('filter') || 'ALL').toUpperCase() as Filter;
  const filter: Filter = FILTERS.includes(filterParam) ? filterParam : 'ALL';
  const dateParam = params.get('date') || '';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dateParam) && dateParam <= today ? dateParam : today;
  const readOnly = date !== today;

  const [mode, setMode] = useState<Mode>('DIST');
  const [data, setData] = useState<TabOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [rowBusy, setRowBusy] = useState<string | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [confirm, setConfirm] = useState<null | 'issueAll' | 'collectAll'>(null);
  const reqId = useRef(0);

  function setParam(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    if (key === 'campusId') next.delete('batchId');
    setParams(next, { replace: true });
  }

  const load = useCallback(async (silent = false) => {
    const id = ++reqId.current;
    if (!silent) { setLoading(true); setFailed(false); }
    try {
      const r = await fetchOverview({ batchId: batchId || undefined, campusId: campusId || undefined, date: date === today ? undefined : date });
      if (id === reqId.current) setData(r);
    } catch (e: any) {
      if (id === reqId.current) {
        if (!silent) { setFailed(true); setData(null); }
        toast.error(e.response?.data?.message || 'Failed to load tablet tracker');
      }
    } finally { if (id === reqId.current && !silent) setLoading(false); }
  }, [fetchOverview, batchId, campusId, date, today]);

  useEffect(() => { setSelected(new Set()); load(); }, [load]);

  const rows = data?.students ?? [];
  const counts = useMemo(() => ({
    ALL: rows.length,
    ISSUED: rows.filter((r) => matches(r, 'ISSUED')).length,
    COLLECTED: rows.filter((r) => matches(r, 'COLLECTED')).length,
    PENDING: rows.filter((r) => matches(r, 'PENDING')).length,
    OTHER: rows.filter((r) => matches(r, 'OTHER')).length,
  }), [rows]);

  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return rows.filter((r) => matches(r, filter)
      && (!needle || r.fullName.toLowerCase().includes(needle) || r.regNumber.toLowerCase().includes(needle)));
  }, [rows, filter, q]);

  const nameOf = useMemo(() => new Map(rows.map((r) => [r.id, r.fullName])), [rows]);

  const cutoffLabel = useMemo(() => {
    if (!data) return '';
    const batch = data.scope.batches.find((b) => b.id === batchId);
    const campus = batch ? data.scope.campuses.find((c) => c.id === batch.campusId) : (data.scope.campuses.length === 1 ? data.scope.campuses[0] : null);
    if (campus) return campus.tabCutoffTime;
    const times = Array.from(new Set(data.scope.campuses.map((c) => c.tabCutoffTime)));
    return times.length === 1 ? times[0] : times.length ? 'varies by campus' : '21:00';
  }, [data, batchId]);

  const batchOptions = useMemo(() => {
    const list = data?.scope.batches ?? [];
    return campusId ? list.filter((b) => b.campusId === campusId) : list;
  }, [data, campusId]);

  function showResult(title: string, done: number, skipped: TabSkipped[], extra?: string) {
    if (done > 0) toast.success(`${title}: ${done}`);
    if (done === 0 && skipped.length === 0) toast('Nothing to do');
    setReport(skipped.length > 0 || extra ? { title: `${title}: ${done} done, ${skipped.length} skipped`, skipped, extra } : null);
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    try { await fn(); }
    catch (e: any) { toast.error(e.response?.data?.message || 'Action failed'); }
    finally { setBusy(false); }
  }

  const doIssue = (ids: string[]) => run(async () => {
    if (ids.length === 0) { toast('No students to issue to'); return; }
    const r = await issue(ids);
    showResult('Issued', r.issued.length, r.skipped);
    setSelected(new Set());
    await load(true);
  });
  const doCollect = (ids: string[]) => run(async () => {
    if (ids.length === 0) { toast('No tablets to collect'); return; }
    const r = await collect(ids);
    showResult('Collected', r.collected.length, r.skipped);
    setSelected(new Set());
    await load(true);
  });
  const doDayScholar = (value: boolean) => run(async () => {
    const r = await setDayScholar(Array.from(selected), value);
    showResult(value ? 'Marked day scholar' : 'Removed day scholar', r.updated.length, r.skipped,
      r.unassignedTablets.length ? `Tablets unassigned: ${r.unassignedTablets.join(', ')}` : undefined);
    setSelected(new Set());
    await load(true);
  });

  async function rowAction(row: TabStudentRow, kind: 'issue' | 'collect') {
    setRowBusy(row.id);
    try {
      const r = kind === 'issue' ? await issue([row.id]) : await collect([row.id]);
      const skipped = r.skipped;
      if (skipped.length) toast.error(`${row.fullName}: ${skipped[0].reason}`);
      else toast.success(kind === 'issue' ? `Issued to ${row.fullName}` : `Collected from ${row.fullName}`);
      await load(true);
    } catch (e: any) { toast.error(e.response?.data?.message || 'Action failed'); }
    finally { setRowBusy(null); }
  }

  async function rowUndo(row: TabStudentRow, action: 'issue' | 'collect') {
    const log = row.dayLog;
    if (!log) return;
    setRowBusy(row.id);
    try {
      await undo(log.id, action);
      toast.success('Undone');
      await load(true);
    } catch (e: any) { toast.error(e.response?.data?.message || 'Could not undo'); }
    finally { setRowBusy(null); }
  }

  function toggle(id: string) {
    setSelected((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  }
  const allVisibleSelected = visible.length > 0 && visible.every((r) => selected.has(r.id));
  function toggleAll() {
    setSelected(allVisibleSelected ? new Set() : new Set(visible.map((r) => r.id)));
  }

  const eligibleIssue = rows.filter((r) => r.category === 'NOT_ISSUED').map((r) => r.id);
  const pendingCollect = rows.filter((r) => !!r.openLog).map((r) => r.id);
  const selIds = Array.from(selected);
  const cards = data ? [
    { label: date === today ? 'Issued today' : 'Issued', value: data.counts.issued, tone: 'text-indigo-600 dark:text-indigo-400', f: 'ISSUED' as Filter },
    { label: date === today ? 'Collected today' : 'Collected', value: data.counts.collected, tone: 'text-emerald-600 dark:text-emerald-400', f: 'COLLECTED' as Filter },
    { label: 'Pending return', value: data.counts.pending, tone: 'text-amber-600 dark:text-amber-400', f: 'PENDING' as Filter },
    { label: 'Overdue', value: data.counts.overdue, tone: data.counts.overdue > 0 ? 'text-red-600 dark:text-red-400' : 'text-gray-400 dark:text-gray-500', f: 'PENDING' as Filter, danger: data.counts.overdue > 0 },
    { label: 'Day scholars / No tab', value: `${data.counts.dayScholars} / ${data.counts.noTab}`, tone: 'text-gray-700 dark:text-gray-200', f: 'OTHER' as Filter },
  ] : [];

  return (
    <Layout>
      <div className="max-w-5xl mx-auto pb-24">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
          <div>
            <h2 className="text-xl font-bold text-gray-800 dark:text-gray-100">Tab Tracker</h2>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
              {fmtDay(date)}{readOnly ? ' (view only)' : ''}{cutoffLabel ? ` · Return cutoff ${cutoffLabel}` : ''}
            </p>
          </div>
          <Link to="/tabs/devices" className="text-sm font-medium text-indigo-600 dark:text-indigo-400 px-2 py-2">Manage tablets →</Link>
        </div>

        <div className="flex flex-wrap gap-2 mb-4">
          <input type="date" value={date} max={today} aria-label="Date"
            onChange={(e) => setParam('date', e.target.value && e.target.value !== today ? e.target.value : '')}
            className={`${inputCls} min-h-[44px]`} />
          {readOnly && <button onClick={() => setParam('date', '')} className={ghostBtn}>Today</button>}
          {(data?.scope.campuses.length ?? 0) > 1 && (
            <select value={campusId} onChange={(e) => setParam('campusId', e.target.value)} aria-label="Campus" className={`${inputCls} min-h-[44px]`}>
              <option value="">All campuses</option>
              {data!.scope.campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          )}
          <select value={batchId} onChange={(e) => setParam('batchId', e.target.value)} aria-label="Batch" className={`${inputCls} min-h-[44px]`}>
            <option value="">All batches</option>
            {batchOptions.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            {batchId && !batchOptions.some((b) => b.id === batchId) && <option value={batchId}>Selected batch</option>}
          </select>
        </div>

        {/* Stat cards */}
        {data && (
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-4">
            {cards.map((c, i) => (
              <button key={i} onClick={() => setParam('filter', c.f === 'ALL' ? '' : c.f)}
                className={`text-left rounded-2xl border p-3 bg-white dark:bg-gray-800 ${c.danger ? 'border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-900/20' : 'border-gray-200 dark:border-gray-700'}`}>
                <p className="text-[11px] font-bold uppercase tracking-wider text-gray-400 dark:text-gray-500">{c.label}</p>
                <p className={`text-2xl font-bold mt-1 ${c.tone}`}>{c.value}</p>
              </button>
            ))}
          </div>
        )}

        {/* Mode toggle */}
        {!readOnly && (
          <div className="grid grid-cols-2 gap-1 p-1 bg-gray-100 dark:bg-gray-800 rounded-2xl mb-4" role="tablist" aria-label="Mode">
            {([['DIST', 'Distribution'], ['COLLECT', 'Collection']] as [Mode, string][]).map(([m, label]) => (
              <button key={m} role="tab" aria-selected={mode === m} onClick={() => setMode(m)}
                className={`min-h-[48px] rounded-xl text-sm font-semibold transition-colors ${mode === m ? 'bg-indigo-600 text-white shadow' : 'text-gray-600 dark:text-gray-300'}`}>
                {label}
              </button>
            ))}
          </div>
        )}

        {/* Filter pills */}
        <div className="flex gap-2 overflow-x-auto pb-2 mb-2">
          {FILTERS.map((f) => (
            <button key={f} onClick={() => setParam('filter', f === 'ALL' ? '' : f)}
              className={`flex-shrink-0 min-h-[40px] px-3.5 rounded-full text-sm font-medium border ${filter === f
                ? 'bg-indigo-600 border-indigo-600 text-white'
                : 'bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300'}`}>
              {FILTER_LABEL[f]} <span className="opacity-80">({counts[f]})</span>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-2 items-center mb-3">
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or reg. number…"
            aria-label="Search students" className={`${inputCls} flex-1 min-w-[200px] min-h-[44px]`} />
          {visible.length > 0 && !readOnly && (
            <label className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-300 min-h-[44px] px-2">
              <input type="checkbox" checked={allVisibleSelected} onChange={toggleAll} className="w-5 h-5" />
              Select all
            </label>
          )}
        </div>

        {/* Bulk action bar */}
        {!readOnly && data && (
          <div className="flex flex-wrap gap-2 mb-3">
            {mode === 'DIST' ? (
              <>
                <button disabled={busy || selIds.length === 0} onClick={() => doIssue(selIds)} className={primaryBtn}>Issue selected ({selIds.length})</button>
                <button disabled={busy || eligibleIssue.length === 0} onClick={() => setConfirm('issueAll')} className={ghostBtn}>Issue all eligible ({eligibleIssue.length})</button>
              </>
            ) : (
              <>
                <button disabled={busy || selIds.length === 0} onClick={() => doCollect(selIds)} className={primaryBtn}>Collect selected ({selIds.length})</button>
                <button disabled={busy || pendingCollect.length === 0} onClick={() => setConfirm('collectAll')} className={ghostBtn}>Collect all pending ({pendingCollect.length})</button>
              </>
            )}
            {selIds.length > 0 && (
              <>
                <button disabled={busy} onClick={() => doDayScholar(true)} className={ghostBtn}>Mark day scholar</button>
                <button disabled={busy} onClick={() => doDayScholar(false)} className={ghostBtn}>Remove day scholar</button>
              </>
            )}
          </div>
        )}

        {/* Skipped report */}
        {report && (
          <div className="mb-3 rounded-2xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 p-4" role="status">
            <div className="flex items-start justify-between gap-2">
              <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">{report.title}</p>
              <button onClick={() => setReport(null)} className="text-xs text-amber-700 dark:text-amber-400 px-2 py-1" aria-label="Dismiss">Dismiss</button>
            </div>
            {report.extra && <p className="text-xs text-amber-800 dark:text-amber-300 mt-1">{report.extra}</p>}
            {report.skipped.length > 0 && (
              <ul className="mt-2 space-y-0.5 max-h-48 overflow-y-auto">
                {report.skipped.map((s, i) => (
                  <li key={i} className="text-xs text-amber-900 dark:text-amber-200">
                    <span className="font-medium">{s.fullName || nameOf.get(s.studentId) || s.studentId}</span> — {s.reason}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* List */}
        {loading && !data ? (
          <p className="text-sm text-gray-400 dark:text-gray-500">Loading…</p>
        ) : failed ? (
          <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-6 text-center">
            <p className="text-sm text-gray-500 dark:text-gray-400 mb-3">Could not load the tracker.</p>
            <button onClick={() => load()} className={primaryBtn}>Retry</button>
          </div>
        ) : visible.length === 0 ? (
          <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700">
            <EmptyState title="No students match" description="Try a different filter, batch or search." icon="user" />
          </div>
        ) : (
          <ul className="space-y-2">
            {visible.map((r) => {
              const overdue = !!r.openLog?.overdue;
              const log = r.openLog ?? r.dayLog;
              const canUndoIssue = !readOnly && r.dayLog?.status === 'ISSUED' && r.dayLog.date === today;
              const canUndoCollect = !readOnly && r.dayLog?.status === 'COLLECTED' && r.dayLog.date === today;
              const showIssue = !readOnly && mode === 'DIST' && r.category === 'NOT_ISSUED';
              const showCollect = !readOnly && mode === 'COLLECT' && !!r.openLog;
              return (
                <li key={r.id} className={`rounded-2xl border p-3 bg-white dark:bg-gray-800 ${overdue ? 'border-red-300 dark:border-red-700' : 'border-gray-200 dark:border-gray-700'}`}>
                  <div className="flex items-center gap-3 flex-wrap sm:flex-nowrap">
                    {!readOnly && (
                      <input type="checkbox" checked={selected.has(r.id)} onChange={() => toggle(r.id)}
                        className="w-5 h-5 flex-shrink-0" aria-label={`Select ${r.fullName}`} />
                    )}
                    {r.photo ? (
                      <img src={r.photo} alt="" className="w-11 h-11 rounded-full object-cover flex-shrink-0" />
                    ) : (
                      <div className="w-11 h-11 rounded-full bg-indigo-100 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300 flex items-center justify-center text-sm font-bold flex-shrink-0">
                        {initials(r.fullName)}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Link to={`/students/${r.id}`} className="font-semibold text-sm text-gray-800 dark:text-gray-100 hover:underline">{r.fullName}</Link>
                        {overdue && <span className="text-[11px] font-bold uppercase bg-red-600 text-white px-2 py-0.5 rounded-full">Overdue</span>}
                        {r.category === 'COLLECTED' && <span className="text-[11px] font-medium bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 rounded-full">Collected</span>}
                        {r.category === 'ISSUED' && !overdue && <span className="text-[11px] font-medium bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 px-2 py-0.5 rounded-full">Issued</span>}
                        {r.category === 'DAY_SCHOLAR' && <span className="text-[11px] font-medium bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 px-2 py-0.5 rounded-full">Day scholar</span>}
                        {r.category === 'NO_TAB' && <span className="text-[11px] font-medium bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 px-2 py-0.5 rounded-full">No tablet</span>}
                      </div>
                      <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                        <span className="font-mono">{r.regNumber}</span> · {r.batchName}
                        {r.tablet && <> · <span className="font-mono font-semibold text-gray-700 dark:text-gray-200">{r.tablet.assetTag}</span></>}
                      </p>
                      {log && (
                        <p className={`text-xs mt-0.5 ${overdue ? 'text-red-600 dark:text-red-400' : 'text-gray-400 dark:text-gray-500'}`}>
                          Issued {log.date !== date ? `${fmtDay(log.date)} ` : ''}{fmtTime(log.issuedAt)} by {log.issuedBy.name}
                          {log.collectedAt && <> · Collected {fmtTime(log.collectedAt)}{log.collectedBy ? ` by ${log.collectedBy.name}` : ''}</>}
                        </p>
                      )}
                      {r.dayLog && r.openLog && r.openLog.id !== r.dayLog.id && (
                        <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">Also: {r.dayLog.status.toLowerCase()} on {fmtDay(r.dayLog.date)}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0 ml-auto">
                      {canUndoIssue && (
                        <button disabled={rowBusy === r.id} onClick={() => rowUndo(r, 'issue')} className="text-xs text-gray-500 dark:text-gray-400 underline px-2 min-h-[44px]">Undo</button>
                      )}
                      {canUndoCollect && (
                        <button disabled={rowBusy === r.id} onClick={() => rowUndo(r, 'collect')} className="text-xs text-gray-500 dark:text-gray-400 underline px-2 min-h-[44px]">Undo</button>
                      )}
                      {showIssue && (
                        <button disabled={rowBusy === r.id} onClick={() => rowAction(r, 'issue')} className={`${primaryBtn} min-w-[92px]`}>Issue</button>
                      )}
                      {showCollect && (
                        <button disabled={rowBusy === r.id} onClick={() => rowAction(r, 'collect')} className={`${primaryBtn} min-w-[92px] ${overdue ? '!bg-red-600 hover:!bg-red-700' : ''}`}>Collect</button>
                      )}
                      {!readOnly && r.category === 'NO_TAB' && <AssignInline row={r} onDone={() => load(true)} />}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <ConfirmModal
          open={confirm === 'issueAll'}
          title="Issue all eligible"
          message={`Issue today's tablet to ${eligibleIssue.length} student${eligibleIssue.length === 1 ? '' : 's'} who have not received one?`}
          confirmLabel="Issue all"
          loading={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={async () => { await doIssue(eligibleIssue); setConfirm(null); }}
        />
        <ConfirmModal
          open={confirm === 'collectAll'}
          title="Collect all pending"
          message={`Mark ${pendingCollect.length} tablet${pendingCollect.length === 1 ? '' : 's'} as collected?`}
          confirmLabel="Collect all"
          loading={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={async () => { await doCollect(pendingCollect); setConfirm(null); }}
        />
      </div>
    </Layout>
  );
}
