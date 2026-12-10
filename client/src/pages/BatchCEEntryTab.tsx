import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { blockEnterSubmit } from '../utils/forms';
import { useStudents, Student } from '../hooks/useStudents';
import { useBatchCE, BatchCEEntry, NotesStatus } from '../hooks/useCE';

// Bulk entry for the Attendance and Notes parts of each student's monthly CE
// record, on one grid. Scores are computed server-side; this only collects the
// raw inputs (leave days, how many of them are medically certified, notes).

const MONTHS = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const NOTES_OPTIONS: { value: NotesStatus; label: string }[] = [
  { value: 'COMPLETE',   label: 'Complete' },
  { value: 'PARTIAL',    label: 'Partial' },
  { value: 'INCOMPLETE', label: 'Incomplete' },
];
const inputCls = 'border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400';
const cellInputCls = 'border border-gray-200 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400 disabled:opacity-60';

// Day counts are kept as raw strings while editing so "1.5" isn't mangled mid-typing.
interface Row {
  studentId: string;
  leaveDays: string;
  medCertDays: string;
  notesStatus: NotesStatus | '';
  hasRecord: boolean;
}

interface Props {
  batches: { id: string; name: string }[];
}

const hasLeave = (r: Row) => r.leaveDays.trim() !== '';
const hasMed   = (r: Row) => r.medCertDays.trim() !== '';
const hasNotes = (r: Row) => r.notesStatus !== '';

export default function BatchCEEntryTab({ batches }: Props) {
  const now = new Date();
  const { students, fetchByBatch } = useStudents();
  const { submitting, fetchMonth, bulkSave, setWorkingDays: saveWorkingDays } = useBatchCE();

  const [batchId, setBatchId] = useState('');
  const [month, setMonth]     = useState(String(now.getMonth() + 1));
  const [year, setYear]       = useState(String(now.getFullYear()));
  const [rows, setRows]       = useState<Row[]>([]);
  const [loaded, setLoaded]   = useState(false);
  const [loading, setLoading] = useState(false);
  const [workingDays, setWorkingDays] = useState<number | null>(null);
  const [isLocked, setIsLocked] = useState(false);
  const [wdInput, setWdInput]   = useState('');
  const [savingWd, setSavingWd] = useState(false);

  useEffect(() => { setRows([]); setLoaded(false); }, [batchId, month, year]);

  // A load started for one batch/month must not fill the grid after the
  // teacher has switched to another.
  const loadKey = `${batchId}|${month}|${year}`;
  const loadKeyRef = useRef(loadKey);
  loadKeyRef.current = loadKey;

  const m = Number(month), y = Number(year);
  const isFuture = y > now.getFullYear() || (y === now.getFullYear() && m > now.getMonth() + 1);
  const canLoad = !!batchId && Number.isInteger(m) && m >= 1 && m <= 12 && Number.isInteger(y) && y >= 2000 && !isFuture;

  async function load() {
    if (!canLoad) return;
    setLoading(true);
    const key = loadKey;
    try {
      const [list, monthData] = await Promise.all([fetchByBatch(batchId), fetchMonth(batchId, m, y)]);
      if (loadKeyRef.current !== key) return;
      const byStudent = new Map(monthData.records.map(r => [r.studentId, r]));
      setWorkingDays(monthData.workingDays);
      setWdInput(monthData.workingDays != null ? String(monthData.workingDays) : '');
      setIsLocked(monthData.isLocked);
      setRows(list.map(s => {
        const r = byStudent.get(s.id);
        return {
          studentId: s.id,
          // null = not entered yet (record created when a test was added)
          leaveDays: r && r.leaveDays != null ? String(r.leaveDays) : '',
          medCertDays: r && r.medCertDays != null && r.medCertDays > 0 ? String(r.medCertDays) : '',
          notesStatus: r && r.notesStatus ? r.notesStatus : '',
          hasRecord: !!r,
        };
      }));
      setLoaded(true);
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to load students');
    } finally { setLoading(false); }
  }

  const wdValue = Number(wdInput);
  const wdValid = wdInput.trim() !== '' && Number.isInteger(wdValue) && wdValue >= 1;
  const wdChanged = wdValid && wdValue !== workingDays;

  async function handleSetWorkingDays() {
    if (!wdChanged || savingWd) return;
    setSavingWd(true);
    try {
      await saveWorkingDays(batchId, m, y, wdValue);
      setWorkingDays(wdValue);
      toast.success(`Working days for ${MONTHS[m]} ${y} set to ${wdValue}`);
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to save working days');
    } finally { setSavingWd(false); }
  }

  function update(studentId: string, patch: Partial<Row>) {
    setRows(prev => prev.map(r => r.studentId === studentId ? { ...r, ...patch } : r));
  }
  function fillAll(patch: Partial<Row>) {
    setRows(prev => prev.map(r => ({ ...r, ...patch })));
  }

  // Per-row problem, shown inline and blocking Save.
  function rowError(r: Row): string | null {
    if (hasLeave(r)) {
      const leave = Number(r.leaveDays);
      if (!Number.isFinite(leave) || leave < 0) return 'Invalid leave days';
      if (workingDays != null && leave > workingDays) return `Max ${workingDays} leave days`;
      if (hasMed(r)) {
        const med = Number(r.medCertDays);
        if (!Number.isFinite(med) || med < 0) return 'Invalid medical days';
        if (med > leave) return 'Medical days exceed leave';
      }
    } else if (hasMed(r)) {
      return 'Enter leave days too';
    }
    return null;
  }

  const filledRows = rows.filter(r => hasLeave(r) || hasNotes(r));
  const firstError = rows.map(rowError).find(Boolean) || null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (firstError) { toast.error(firstError); return; }
    if (filledRows.length === 0) {
      toast.error('Enter leave days or a notes status for at least one student');
      return;
    }

    const entries: BatchCEEntry[] = filledRows.map(r => {
      const entry: BatchCEEntry = { studentId: r.studentId };
      if (hasLeave(r)) {
        entry.leaveDays = Number(r.leaveDays);
        entry.medCertDays = hasMed(r) ? Number(r.medCertDays) : 0;
      }
      if (hasNotes(r)) entry.notesStatus = r.notesStatus as NotesStatus;
      return entry;
    });

    try {
      const res = await bulkSave(batchId, { month: m, year: y, entries });
      const parts = [`${res.created + res.updated} saved`];
      if (res.created) parts.push(`${res.created} new`);
      if (res.skipped) parts.push(`${res.skipped} skipped`);
      toast.success(parts.join(', '));
      const saved = new Set(filledRows.map(r => r.studentId));
      setRows(prev => prev.map(r => saved.has(r.studentId) ? { ...r, hasRecord: true } : r));
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to save');
    }
  }

  const studentMap = Object.fromEntries(students.map(s => [s.id, s]));
  const noWorkingDays = loaded && workingDays == null;
  const disabled = noWorkingDays || isLocked;
  // New records only get a default for a half the teacher left blank.
  const newMissingLeave = filledRows.filter(r => !r.hasRecord && !hasLeave(r)).length;
  const newMissingNotes = filledRows.filter(r => !r.hasRecord && !hasNotes(r)).length;

  return (
    <form onSubmit={handleSubmit} onKeyDown={blockEnterSubmit} className="space-y-4">
      <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl p-5 space-y-4">
        <p className="text-sm font-semibold text-gray-700 dark:text-gray-200">Attendance &amp; Notes — Month</p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1.5 font-medium">Batch</label>
            <select value={batchId} onChange={e => setBatchId(e.target.value)} className={`${inputCls} w-full`}>
              <option value="">Select batch…</option>
              {batches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1.5 font-medium">Month</label>
            <select value={month} onChange={e => setMonth(e.target.value)} className={`${inputCls} w-full`}>
              {MONTHS.slice(1).map((name, i) => <option key={name} value={i + 1}>{name}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1.5 font-medium">Year</label>
            <input type="number" value={year} onChange={e => setYear(e.target.value)} className={`${inputCls} w-full`} />
          </div>
        </div>
        {isFuture && <p className="text-xs text-red-500">Month cannot be in the future.</p>}
        <button type="button" onClick={load} disabled={!canLoad || loading}
          className="bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-700 px-5 py-2.5 rounded-xl text-sm font-medium hover:bg-indigo-100 dark:hover:bg-indigo-900/50 disabled:opacity-50 transition-colors">
          {loading ? 'Loading…' : 'Load Students'}
        </button>
      </div>

      {loaded && !isLocked && (
        <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl p-5">
          <label htmlFor="wd-ce" className="block text-xs text-gray-500 dark:text-gray-400 mb-1.5 font-medium">
            Total working days — {MONTHS[m]} {y}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input id="wd-ce" type="number" min="1" step="1" placeholder="e.g. 24"
              value={wdInput} onChange={e => setWdInput(e.target.value)}
              // Enter here sets working days (the form-level handler stops it saving the grid).
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleSetWorkingDays(); } }}
              className={`${inputCls} w-28`} />
            <button type="button" onClick={handleSetWorkingDays} disabled={!wdChanged || savingWd}
              className="bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-700 px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-indigo-100 dark:hover:bg-indigo-900/50 disabled:opacity-50 transition-colors">
              {savingWd ? 'Saving…' : workingDays == null ? 'Set' : 'Update'}
            </button>
            <span className="text-xs text-gray-400 dark:text-gray-500">Shared by the whole batch for this month.</span>
          </div>
          {wdInput.trim() !== '' && !wdValid && (
            <p className="text-xs text-red-500 mt-1.5">Working days must be a whole number of 1 or more.</p>
          )}
        </div>
      )}

      {noWorkingDays && (
        <p className="text-sm text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-xl px-4 py-3">
          No working days set for {MONTHS[m]} {y} in this batch yet. Enter the total working days above to start.
        </p>
      )}
      {isLocked && (
        <p className="text-sm text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-xl px-4 py-3">
          {MONTHS[m]} {y} has been approved by admin and is locked.
        </p>
      )}

      {loaded && rows.length > 0 && (
        <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-b border-gray-100 dark:border-gray-700">
            <p className="text-sm font-semibold text-gray-700 dark:text-gray-200">
              {rows.length} Students
              {workingDays != null && (
                <span className="ml-2 font-normal text-xs text-gray-400 dark:text-gray-500">{workingDays} working days</span>
              )}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-gray-400 dark:text-gray-500">Fill all:</span>
              <input type="number" step="0.5" min="0" max={workingDays ?? undefined} placeholder="leave" disabled={disabled}
                aria-label="Fill all leave days"
                onChange={e => fillAll({ leaveDays: e.target.value })}
                className={`${cellInputCls} w-20 text-xs`} />
              <select defaultValue="" disabled={disabled} aria-label="Fill all notes"
                onChange={e => { if (e.target.value) fillAll({ notesStatus: e.target.value as NotesStatus }); }}
                className={`${cellInputCls} text-xs`}>
                <option value="">notes</option>
                {NOTES_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 dark:bg-gray-700/50 border-b border-gray-100 dark:border-gray-700">
                <tr>
                  <th className="text-left px-4 py-2.5 font-medium text-gray-500 dark:text-gray-400 w-24">Reg No.</th>
                  <th className="text-left px-4 py-2.5 font-medium text-gray-500 dark:text-gray-400">Name</th>
                  <th className="text-right px-3 py-2.5 font-medium text-gray-500 dark:text-gray-400 w-24">Leave Days</th>
                  <th className="text-right px-3 py-2.5 font-medium text-gray-500 dark:text-gray-400 w-28" title="How many of the leave days are covered by a medical certificate">
                    Med Cert Days
                  </th>
                  <th className="text-right px-4 py-2.5 font-medium text-gray-500 dark:text-gray-400 w-36">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                {rows.map(r => {
                  const s: Student | undefined = studentMap[r.studentId];
                  const err = rowError(r);
                  return (
                    <tr key={r.studentId} className="hover:bg-gray-50 dark:hover:bg-gray-700/30">
                      <td className="px-4 py-2.5 font-mono text-xs text-gray-400 dark:text-gray-500">{s?.regNumber}</td>
                      <td className="px-4 py-2.5">
                        <span className="font-medium text-gray-800 dark:text-gray-100">{s?.fullName}</span>
                        {err && <span className="block text-xs text-red-500 mt-0.5">{err}</span>}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <input type="number" step="0.5" min="0" max={workingDays ?? undefined} placeholder="—"
                          aria-label={`Leave days for ${s?.fullName ?? ''}`}
                          value={r.leaveDays} disabled={disabled}
                          onChange={ev => update(r.studentId, { leaveDays: ev.target.value })}
                          className={`${cellInputCls} w-20 text-right`} />
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <input type="number" step="0.5" min="0" max={hasLeave(r) ? Number(r.leaveDays) : undefined} placeholder="0"
                          aria-label={`Medical certificate days for ${s?.fullName ?? ''}`}
                          value={r.medCertDays} disabled={disabled}
                          onChange={ev => update(r.studentId, { medCertDays: ev.target.value })}
                          className={`${cellInputCls} w-20 text-right`} />
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <select value={r.notesStatus} disabled={disabled}
                          aria-label={`Notes for ${s?.fullName ?? ''}`}
                          onChange={ev => update(r.studentId, { notesStatus: ev.target.value as NotesStatus | '' })}
                          className={cellInputCls}>
                          <option value="">—</option>
                          {NOTES_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="px-5 py-4 border-t border-gray-100 dark:border-gray-700 space-y-2">
            <p className="text-xs text-gray-400 dark:text-gray-500">
              Attendance: 1 mark lost per leave day without a medical certificate (half-day = ½), down to 0. Certified days cost no marks.
            </p>
            {(newMissingLeave > 0 || newMissingNotes > 0) && (
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Students with no CE record for {MONTHS[m]} {y} yet:
                {newMissingLeave > 0 && <> {newMissingLeave} without leave days will have attendance “Not recorded” (scores 0) until it is entered.</>}
                {newMissingNotes > 0 && <> {newMissingNotes} without a notes status will have notes “Not recorded” (scores 0) until it is entered.</>}
              </p>
            )}
            <button type="submit" disabled={submitting || disabled || !!firstError}
              className="bg-indigo-600 text-white px-6 py-2.5 rounded-xl text-sm font-medium hover:bg-indigo-700 disabled:opacity-60 transition-colors">
              {submitting ? 'Saving…' : `Save ${filledRows.length} Student${filledRows.length === 1 ? '' : 's'}`}
            </button>
          </div>
        </div>
      )}

      {loaded && rows.length === 0 && (
        <p className="text-sm text-gray-400 dark:text-gray-500 text-center py-8">No active students in this batch.</p>
      )}
    </form>
  );
}
