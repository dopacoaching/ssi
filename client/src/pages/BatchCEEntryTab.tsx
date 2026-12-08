import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { blockEnterSubmit } from '../utils/forms';
import { useStudents, Student } from '../hooks/useStudents';
import { useBatchCE, BatchCEKind, BatchCEEntry, NotesStatus } from '../hooks/useCE';

// Bulk entry for the Attendance or Notes half of each student's monthly CE
// record. Scores are computed server-side; this only collects the raw inputs.

const MONTHS = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const NOTES_OPTIONS: { value: NotesStatus; label: string }[] = [
  { value: 'COMPLETE',   label: 'Complete' },
  { value: 'PARTIAL',    label: 'Partial' },
  { value: 'INCOMPLETE', label: 'Incomplete' },
];
const inputCls = 'border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400';
const cellInputCls = 'border border-gray-200 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400';

// leaveDays is kept as a raw string while editing so "1.5" isn't mangled mid-typing.
interface Row { studentId: string; leaveDays: string; hasMedCert: boolean; notesStatus: NotesStatus | ''; hasRecord: boolean }

export interface WorkingDaysChange { batchId: string; month: number; year: number; workingDays: number }

interface Props {
  kind: BatchCEKind;
  batches: { id: string; name: string }[];
  // Lets the Attendance and Notes tabs see working days the other one set.
  lastWorkingDaysChange: WorkingDaysChange | null;
  onWorkingDaysChange: (change: WorkingDaysChange) => void;
}

export default function BatchCEEntryTab({ kind, batches, lastWorkingDaysChange, onWorkingDaysChange }: Props) {
  const isAttendance = kind === 'attendance';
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

  const m = Number(month), y = Number(year);

  useEffect(() => {
    const c = lastWorkingDaysChange;
    if (c && loaded && c.batchId === batchId && c.month === m && c.year === y) {
      setWorkingDays(c.workingDays);
      setWdInput(String(c.workingDays));
    }
  }, [lastWorkingDaysChange]);
  const isFuture = y > now.getFullYear() || (y === now.getFullYear() && m > now.getMonth() + 1);
  const canLoad = !!batchId && Number.isInteger(m) && m >= 1 && m <= 12 && Number.isInteger(y) && y >= 2000 && !isFuture;

  async function load() {
    if (!canLoad) return;
    setLoading(true);
    try {
      const [list, monthData] = await Promise.all([fetchByBatch(batchId), fetchMonth(batchId, m, y)]);
      const byStudent = new Map(monthData.records.map(r => [r.studentId, r]));
      setWorkingDays(monthData.workingDays);
      setWdInput(monthData.workingDays != null ? String(monthData.workingDays) : '');
      setIsLocked(monthData.isLocked);
      setRows(list.map(s => {
        const r = byStudent.get(s.id);
        return {
          studentId: s.id,
          leaveDays: r ? String(r.leaveDays) : '',
          hasMedCert: r ? r.hasMedCert : false,
          notesStatus: r ? r.notesStatus : '',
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
      onWorkingDaysChange({ batchId, month: m, year: y, workingDays: wdValue });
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

  const filledRows = rows.filter(r => isAttendance ? r.leaveDays.trim() !== '' : r.notesStatus !== '');

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (filledRows.length === 0) {
      toast.error(isAttendance ? 'Enter leave days for at least one student' : 'Pick a notes status for at least one student');
      return;
    }
    if (isAttendance) {
      const bad = filledRows.find(r => {
        const v = Number(r.leaveDays);
        return !Number.isFinite(v) || v < 0 || (workingDays != null && v > workingDays);
      });
      if (bad) {
        toast.error(`Leave days must be between 0 and ${workingDays ?? 'the working days'}`);
        return;
      }
    }

    const entries: BatchCEEntry[] = filledRows.map(r => isAttendance
      ? { studentId: r.studentId, leaveDays: Number(r.leaveDays), hasMedCert: r.hasMedCert }
      : { studentId: r.studentId, notesStatus: r.notesStatus as NotesStatus });

    try {
      const res = await bulkSave(batchId, { kind, month: m, year: y, entries });
      const parts = [`${res.created + res.updated} saved`];
      if (res.created) parts.push(`${res.created} new`);
      if (res.skipped) parts.push(`${res.skipped} skipped`);
      toast.success(parts.join(', '));
      setRows(prev => prev.map(r => filledRows.some(f => f.studentId === r.studentId) ? { ...r, hasRecord: true } : r));
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to save');
    }
  }

  const studentMap = Object.fromEntries(students.map(s => [s.id, s]));
  const noWorkingDays = loaded && workingDays == null;
  const disabled = noWorkingDays || isLocked;
  const newCount = filledRows.filter(r => !r.hasRecord).length;

  return (
    <form onSubmit={handleSubmit} onKeyDown={blockEnterSubmit} className="space-y-4">
      <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl p-5 space-y-4">
        <p className="text-sm font-semibold text-gray-700 dark:text-gray-200">
          {isAttendance ? 'Attendance' : 'Notes'} — Month
        </p>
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
          <label htmlFor={`wd-${kind}`} className="block text-xs text-gray-500 dark:text-gray-400 mb-1.5 font-medium">
            Total working days — {MONTHS[m]} {y}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input id={`wd-${kind}`} type="number" min="1" step="1" placeholder="e.g. 24"
              value={wdInput} onChange={e => setWdInput(e.target.value)}
              // Enter must not fall through to the outer form and trigger Save.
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
              {isAttendance && workingDays != null && (
                <span className="ml-2 font-normal text-xs text-gray-400 dark:text-gray-500">{workingDays} working days</span>
              )}
            </p>
            <div className="flex items-center gap-2">
              <span className="text-xs text-gray-400 dark:text-gray-500">Fill all:</span>
              {isAttendance ? (
                <input type="number" step="0.5" min="0" max={workingDays ?? undefined} placeholder="leave" disabled={disabled}
                  onChange={e => fillAll({ leaveDays: e.target.value })}
                  className={`${cellInputCls} w-20 text-xs`} />
              ) : (
                <select defaultValue="" disabled={disabled}
                  onChange={e => { if (e.target.value) fillAll({ notesStatus: e.target.value as NotesStatus }); }}
                  className={`${cellInputCls} text-xs`}>
                  <option value="">—</option>
                  {NOTES_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              )}
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 dark:bg-gray-700/50 border-b border-gray-100 dark:border-gray-700">
                <tr>
                  <th className="text-left px-4 py-2.5 font-medium text-gray-500 dark:text-gray-400 w-28">Reg No.</th>
                  <th className="text-left px-4 py-2.5 font-medium text-gray-500 dark:text-gray-400">Name</th>
                  {isAttendance ? (
                    <>
                      <th className="text-right px-4 py-2.5 font-medium text-gray-500 dark:text-gray-400 w-32">Leave Days</th>
                      <th className="text-center px-4 py-2.5 font-medium text-gray-500 dark:text-gray-400 w-24">Med Cert</th>
                    </>
                  ) : (
                    <th className="text-right px-4 py-2.5 font-medium text-gray-500 dark:text-gray-400 w-40">Notes</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                {rows.map(r => {
                  const s: Student | undefined = studentMap[r.studentId];
                  return (
                    <tr key={r.studentId} className="hover:bg-gray-50 dark:hover:bg-gray-700/30">
                      <td className="px-4 py-2.5 font-mono text-xs text-gray-400 dark:text-gray-500">{s?.regNumber}</td>
                      <td className="px-4 py-2.5 font-medium text-gray-800 dark:text-gray-100">{s?.fullName}</td>
                      {isAttendance ? (
                        <>
                          <td className="px-4 py-2.5 text-right">
                            <input type="number" step="0.5" min="0" max={workingDays ?? undefined} placeholder="—"
                              value={r.leaveDays} disabled={disabled}
                              onChange={ev => update(r.studentId, { leaveDays: ev.target.value })}
                              className={`${cellInputCls} w-20 text-right`} />
                          </td>
                          <td className="px-4 py-2.5 text-center">
                            <input type="checkbox" checked={r.hasMedCert} disabled={disabled}
                              onChange={ev => update(r.studentId, { hasMedCert: ev.target.checked })}
                              className="w-4 h-4 accent-indigo-600" />
                          </td>
                        </>
                      ) : (
                        <td className="px-4 py-2.5 text-right">
                          <select value={r.notesStatus} disabled={disabled}
                            onChange={ev => update(r.studentId, { notesStatus: ev.target.value as NotesStatus | '' })}
                            className={cellInputCls}>
                            <option value="">—</option>
                            {NOTES_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                          </select>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="px-5 py-4 border-t border-gray-100 dark:border-gray-700 space-y-2">
            {newCount > 0 && (
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {newCount} student(s) have no CE record for {MONTHS[m]} {y} yet —{' '}
                {isAttendance ? 'Notes will default to Complete.' : 'attendance will default to 0 leave days.'}
              </p>
            )}
            <button type="submit" disabled={submitting || disabled}
              className="bg-indigo-600 text-white px-6 py-2.5 rounded-xl text-sm font-medium hover:bg-indigo-700 disabled:opacity-60 transition-colors">
              {submitting ? 'Saving…' : `Save ${filledRows.length} ${isAttendance ? 'Attendance' : 'Notes'}`}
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
