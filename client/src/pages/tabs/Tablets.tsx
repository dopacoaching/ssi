import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import Layout from '../../components/Layout';
import EmptyState from '../../components/EmptyState';
import ConfirmModal from '../../components/ConfirmModal';
import { useTabs, TabletRow, TabletStatusFilter } from '../../hooks/useTabs';
import { useStudents, Student } from '../../hooks/useStudents';
import { useBatches } from '../../hooks/useBatches';
import { useSelector } from 'react-redux';
import { RootState } from '../../store';

const inputCls = 'border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400';
const labelCls = 'block text-xs text-gray-600 dark:text-gray-400 mb-1.5 font-medium';
const primaryBtn = 'bg-indigo-600 text-white text-sm font-medium px-4 min-h-[44px] rounded-xl hover:bg-indigo-700 disabled:opacity-60';

const STATUSES: { key: TabletStatusFilter; label: string }[] = [
  { key: 'all', label: 'All' }, { key: 'assigned', label: 'Assigned' },
  { key: 'unassigned', label: 'Unassigned' }, { key: 'inactive', label: 'Inactive' },
];

function StudentPicker({ value, onChange }: { value: Student | null; onChange: (s: Student | null) => void }) {
  const { search } = useStudents();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Student[]>([]);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (q.trim().length < 2) { setResults([]); return; }
    const t = setTimeout(() => { search(q).then(setResults).catch(() => setResults([])); }, 300);
    return () => clearTimeout(t);
  }, [q, search]);

  if (value) {
    return (
      <div className="flex items-center justify-between gap-2 border border-gray-300 dark:border-gray-600 rounded-xl px-3 py-2 text-sm dark:text-gray-100">
        <span>{value.fullName} <span className="font-mono text-xs text-gray-400">{value.regNumber}</span></span>
        <button type="button" onClick={() => { onChange(null); setQ(''); }} className="text-xs text-gray-400 hover:text-red-600 px-2 py-1">Clear</button>
      </div>
    );
  }
  return (
    <div ref={wrap} className="relative">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search student (name or reg. no.)" className={`${inputCls} w-full`} />
      {results.length > 0 && (
        <div className="absolute z-20 left-0 right-0 mt-1 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl shadow-lg max-h-56 overflow-y-auto">
          {results.map((s) => (
            <button type="button" key={s.id} onClick={() => { onChange(s); setResults([]); }}
              className="w-full text-left px-3 py-2.5 hover:bg-indigo-50 dark:hover:bg-indigo-900/20 flex justify-between gap-2 text-sm">
              <span className="text-gray-800 dark:text-gray-100">{s.fullName} <span className="font-mono text-xs text-gray-400">{s.regNumber}</span></span>
              <span className="text-xs text-gray-400">{s.batch?.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

interface FormState { assetTag: string; serialNumber: string; model: string; notes: string; student: Student | null }
const emptyForm: FormState = { assetTag: '', serialNumber: '', model: '', notes: '', student: null };

export default function Tablets() {
  const isAdmin = useSelector((s: RootState) => s.auth.user?.role) === 'ADMIN';
  const { fetchTablets, createTablet, updateTablet } = useTabs();
  const { batches, fetch: fetchBatches } = useBatches();

  const [items, setItems] = useState<TabletRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  const [status, setStatus] = useState<TabletStatusFilter>('all');
  const [batchId, setBatchId] = useState('');

  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<TabletRow | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<null | { t: TabletRow; kind: 'deactivate' | 'unassign' }>(null);
  const [confirming, setConfirming] = useState(false);
  const reqId = useRef(0);

  useEffect(() => { fetchBatches().catch(() => {}); }, [fetchBatches]);
  useEffect(() => {
    const t = setTimeout(() => setDq(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    setLoading(true); setFailed(false);
    try {
      const r = await fetchTablets({ q: dq || undefined, status, batchId: batchId || undefined });
      if (id === reqId.current) setItems(r);
    } catch (e: any) {
      if (id === reqId.current) { setFailed(true); setItems([]); toast.error(e.response?.data?.message || 'Failed to load tablets'); }
    } finally { if (id === reqId.current) setLoading(false); }
  }, [fetchTablets, dq, status, batchId]);

  useEffect(() => { load(); }, [load]);

  function openCreate() { setEditing(null); setForm(emptyForm); setShowForm(true); }
  function openEdit(t: TabletRow) {
    setEditing(t);
    setForm({
      assetTag: t.assetTag, serialNumber: t.serialNumber, model: t.model, notes: t.notes,
      student: t.student ? ({ id: t.student.id, fullName: t.student.fullName, regNumber: t.student.regNumber, batchId: t.student.batchId, batch: { id: t.student.batchId, name: t.student.batchName }, isActive: true, createdAt: '' }) : null,
    });
    setShowForm(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function closeForm() { setShowForm(false); setEditing(null); }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      if (editing) {
        const payload: Parameters<typeof updateTablet>[1] = {
          serialNumber: form.serialNumber.trim(), model: form.model.trim(), notes: form.notes.trim(),
        };
        if ((form.student?.id ?? null) !== (editing.student?.id ?? null)) payload.studentId = form.student?.id ?? null;
        await updateTablet(editing.id, payload);
        toast.success('Tablet updated');
      } else {
        await createTablet({
          assetTag: form.assetTag.trim().toUpperCase(),
          serialNumber: form.serialNumber.trim(), model: form.model.trim(), notes: form.notes.trim(),
          ...(form.student ? { studentId: form.student.id } : {}),
        });
        toast.success('Tablet added');
      }
      closeForm();
      load();
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to save tablet');
    } finally { setSaving(false); }
  }

  async function handleConfirm() {
    if (!confirm) return;
    setConfirming(true);
    try {
      await updateTablet(confirm.t.id, confirm.kind === 'deactivate' ? { isActive: false } : { studentId: null });
      toast.success(confirm.kind === 'deactivate' ? 'Tablet deactivated' : 'Tablet unassigned');
      setConfirm(null);
      load();
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to update tablet');
    } finally { setConfirming(false); }
  }

  async function reactivate(t: TabletRow) {
    try { await updateTablet(t.id, { isActive: true }); toast.success('Tablet reactivated'); load(); }
    catch (err: any) { toast.error(err.response?.data?.message || 'Failed to reactivate'); }
  }

  return (
    <Layout>
      <div className="max-w-4xl mx-auto">
        <div className="flex items-center justify-between gap-3 mb-4">
          <div>
            <h2 className="text-xl font-bold text-gray-800 dark:text-gray-100">Tablets</h2>
            <Link to="/tabs" className="text-xs font-medium text-indigo-600 dark:text-indigo-400">← Back to Tab Tracker</Link>
          </div>
          <button onClick={() => (showForm ? closeForm() : openCreate())} className={primaryBtn}>
            {showForm ? 'Cancel' : '+ Add tablet'}
          </button>
        </div>

        {showForm && (
          <form onSubmit={handleSubmit} className={`bg-white dark:bg-gray-800 border rounded-2xl p-5 mb-4 space-y-3 ${editing ? 'border-indigo-200 dark:border-indigo-700' : 'border-gray-200 dark:border-gray-700'}`}>
            <p className="text-sm font-semibold text-gray-700 dark:text-gray-200">{editing ? `Edit ${editing.assetTag}` : 'Add tablet'}</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Asset tag</label>
                <input required disabled={!!editing} maxLength={40} value={form.assetTag}
                  onChange={(e) => setForm({ ...form, assetTag: e.target.value.toUpperCase() })}
                  className={`${inputCls} w-full font-mono disabled:opacity-60`} placeholder="e.g. TAB-001" />
              </div>
              <div>
                <label className={labelCls}>Serial number</label>
                <input maxLength={100} value={form.serialNumber} onChange={(e) => setForm({ ...form, serialNumber: e.target.value })} className={`${inputCls} w-full`} />
              </div>
              <div>
                <label className={labelCls}>Model</label>
                <input maxLength={100} value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} className={`${inputCls} w-full`} />
              </div>
              <div>
                <label className={labelCls}>Notes</label>
                <input maxLength={100} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className={`${inputCls} w-full`} />
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>Assigned student</label>
                <StudentPicker value={form.student} onChange={(s) => setForm({ ...form, student: s })} />
                {editing?.openLog && <p className="text-xs text-amber-600 dark:text-amber-400 mt-1.5">This tablet is out. Collect it before changing the student.</p>}
              </div>
            </div>
            <div className="flex gap-2 pt-1">
              <button type="submit" disabled={saving} className={primaryBtn}>{saving ? 'Saving…' : editing ? 'Save changes' : 'Add tablet'}</button>
              <button type="button" onClick={closeForm} className="text-sm text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 px-3">Cancel</button>
            </div>
          </form>
        )}

        <div className="flex flex-wrap gap-2 mb-3">
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search tag, serial or student…"
            aria-label="Search tablets" className={`${inputCls} flex-1 min-w-[200px] min-h-[44px]`} />
          <select value={batchId} onChange={(e) => setBatchId(e.target.value)} aria-label="Batch" className={`${inputCls} min-h-[44px]`}>
            <option value="">All batches</option>
            {batches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </div>
        <div className="flex gap-2 overflow-x-auto pb-2 mb-2">
          {STATUSES.map((s) => (
            <button key={s.key} onClick={() => setStatus(s.key)}
              className={`flex-shrink-0 min-h-[40px] px-3.5 rounded-full text-sm font-medium border ${status === s.key
                ? 'bg-indigo-600 border-indigo-600 text-white'
                : 'bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300'}`}>
              {s.label}
            </button>
          ))}
        </div>

        {loading ? <p className="text-sm text-gray-400 dark:text-gray-500">Loading…</p> : failed ? (
          <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-6 text-center">
            <button onClick={load} className={primaryBtn}>Retry</button>
          </div>
        ) : items.length === 0 ? (
          <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700">
            <EmptyState title="No tablets found" description="Add a tablet or adjust the filters." icon="clipboard" />
          </div>
        ) : (
          <ul className="space-y-2">
            {items.map((t) => (
              <li key={t.id} className={`rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-3 ${t.isActive ? '' : 'opacity-60'}`}>
                <div className="flex items-center gap-3 flex-wrap">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-semibold text-sm text-gray-800 dark:text-gray-100">{t.assetTag}</span>
                      {!t.isActive && <span className="text-[11px] bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400 px-2 py-0.5 rounded-full">Inactive</span>}
                      {t.openLog && <span className="text-[11px] bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 px-2 py-0.5 rounded-full font-medium">Out</span>}
                    </div>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                      {[t.model, t.serialNumber && `S/N ${t.serialNumber}`].filter(Boolean).join(' · ') || 'No details'}
                    </p>
                    <p className="text-xs mt-0.5 text-gray-600 dark:text-gray-300">
                      {t.student
                        ? <>Assigned to <Link to={`/students/${t.student.id}`} className="font-medium hover:underline">{t.student.fullName}</Link> <span className="font-mono text-gray-400">{t.student.regNumber}</span> · {t.student.batchName}</>
                        : <span className="text-gray-400 dark:text-gray-500">Unassigned</span>}
                    </p>
                    {t.notes && <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5 italic">{t.notes}</p>}
                  </div>
                  <div className="flex gap-1 flex-wrap">
                    {t.isActive ? (
                      <>
                        <button onClick={() => openEdit(t)} className="text-sm text-indigo-600 dark:text-indigo-400 font-medium px-3 min-h-[44px]">{t.student ? 'Edit' : 'Edit / assign'}</button>
                        {t.student && <button disabled={t.openLog} onClick={() => setConfirm({ t, kind: 'unassign' })} className="text-sm text-gray-500 dark:text-gray-400 disabled:opacity-40 px-3 min-h-[44px]">Unassign</button>}
                        {isAdmin && <button disabled={t.openLog} onClick={() => setConfirm({ t, kind: 'deactivate' })} className="text-sm text-gray-400 hover:text-red-600 dark:hover:text-red-400 disabled:opacity-40 px-3 min-h-[44px]">Deactivate</button>}
                      </>
                    ) : isAdmin && (
                      <button onClick={() => reactivate(t)} className="text-sm text-indigo-600 dark:text-indigo-400 font-medium px-3 min-h-[44px]">Reactivate</button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}

        <ConfirmModal
          open={!!confirm}
          title={confirm?.kind === 'deactivate' ? 'Deactivate tablet' : 'Unassign tablet'}
          message={confirm?.kind === 'deactivate'
            ? `${confirm?.t.assetTag} will be deactivated${confirm?.t.student ? ` and unassigned from ${confirm.t.student.fullName}` : ''}.`
            : `${confirm?.t.assetTag} will be unassigned from ${confirm?.t.student?.fullName}.`}
          confirmLabel={confirm?.kind === 'deactivate' ? 'Deactivate' : 'Unassign'}
          danger
          loading={confirming}
          onConfirm={handleConfirm}
          onCancel={() => setConfirm(null)}
        />
      </div>
    </Layout>
  );
}
