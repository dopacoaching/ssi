import { useState, useEffect, useRef, FormEvent } from 'react';
import { useSelector } from 'react-redux';
import toast from 'react-hot-toast';
import { useCE, CERecord } from '../hooks/useCE';
import { RootState } from '../store';
import api from '../utils/api';

interface Props {
  studentId: string;
  batchId: string;
  existingRecords?: CERecord[];
  onSaved: () => void;
}

const MONTHS = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const inputCls = 'w-full border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400';

function blankForm(month: number, year: number) {
  return {
    month: month.toString(), year: year.toString(),
    leaveDays: '',
    medCertDays: '',
    // No default: notes count only once a teacher actually picks a status.
    notesStatus: '' as '' | 'COMPLETE' | 'PARTIAL' | 'INCOMPLETE',
  };
}

function recordToForm(r: CERecord) {
  return {
    month: r.month.toString(), year: r.year.toString(),
    // A record created by a test has attendance/notes "not recorded": start blank.
    leaveDays: r.attendanceRecorded === false ? '' : r.leaveDays.toString(),
    medCertDays: r.attendanceRecorded !== false && r.medCertDays ? r.medCertDays.toString() : '',
    notesStatus: (r.notesRecorded === false ? '' : r.notesStatus) as '' | 'COMPLETE' | 'PARTIAL' | 'INCOMPLETE',
  };
}

export default function CEForm({ studentId, batchId, existingRecords = [], onSaved }: Props) {
  const { upsert } = useCE(studentId);
  const user = useSelector((s: RootState) => s.auth.user);
  const now = new Date();

  const [form, setForm] = useState(() => blankForm(now.getMonth() + 1, now.getFullYear()));
  const [saving, setSaving] = useState(false);
  const [workingDaysMap, setWorkingDaysMap] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!batchId) return;
    api.get(`/admin/batches/${batchId}/working-days`)
      .then((res) => {
        const map: Record<string, number> = {};
        for (const w of res.data.data || []) map[`${w.year}-${w.month}`] = w.workingDays;
        setWorkingDaysMap(map);
      })
      .catch(() => {});
  }, [batchId]);

  const workingDays = workingDaysMap[`${Number(form.year)}-${Number(form.month)}`];

  // Reset the form only when the selected month changes or a record for it
  // appears/disappears, not on every refetch of the records list (which
  // happens after any test edit on the page and would wipe unsaved input).
  const existingForMonth = existingRecords.find(
    (r) => r.month === Number(form.month) && r.year === Number(form.year)
  );
  const existingId = existingForMonth?.id;
  const recordsRef = useRef(existingRecords);
  recordsRef.current = existingRecords;
  useEffect(() => {
    const m = Number(form.month);
    const y = Number(form.year);
    if (!m || !y) return;
    const existing = recordsRef.current.find((r) => r.month === m && r.year === y);
    if (existing) setForm(recordToForm(existing));
    else setForm((f) => ({ ...blankForm(m, y), month: f.month, year: f.year }));
  }, [form.month, form.year, existingId]);

  const matchedRecord = existingRecords.find(
    (r) => r.month === Number(form.month) && r.year === Number(form.year)
  );
  const isLocked = matchedRecord?.isApproved && user?.role === 'TEACHER';

  function set(key: string, value: string | boolean) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (isLocked) {
      toast.error('This month has been approved by admin and is locked');
      return;
    }
    const n = new Date();
    const y = Number(form.year), m = Number(form.month);
    if (y > n.getFullYear() || (y === n.getFullYear() && m > n.getMonth() + 1)) {
      toast.error('Cannot add CE records for a future month');
      return;
    }
    if (workingDays == null) {
      toast.error(`Working days for ${MONTHS[m]} ${y} haven't been set for this batch yet`);
      return;
    }
    if (!form.notesStatus) {
      toast.error('Select a notes status');
      return;
    }
    const leave = Number(form.leaveDays);
    if (form.leaveDays.trim() === '' || !Number.isFinite(leave) || leave < 0) {
      toast.error('Leave days must be a number of 0 or more');
      return;
    }
    if (leave > workingDays) {
      toast.error(`Leave days cannot exceed the ${workingDays} working days`);
      return;
    }
    const med = form.medCertDays.trim() === '' ? 0 : Number(form.medCertDays);
    if (!Number.isFinite(med) || med < 0) {
      toast.error('Medical certificate days must be a number of 0 or more');
      return;
    }
    if (med > leave) {
      toast.error('Medical certificate days cannot exceed the leave days');
      return;
    }
    setSaving(true);
    try {
      await upsert({
        month: m, year: y,
        leaveDays: leave,
        medCertDays: med,
        notesStatus: form.notesStatus as 'COMPLETE' | 'PARTIAL' | 'INCOMPLETE',
      });
      toast.success('Attendance & Notes updated');
      onSaved();
    } catch (e: any) {
      toast.error(e.response?.data?.message || 'Failed to update record');
    } finally { setSaving(false); }
  }

  return (
    <form onSubmit={handleSubmit} className="bg-white dark:bg-gray-800 border border-indigo-200 dark:border-indigo-800 rounded-2xl p-4 sm:p-5 mb-4 space-y-4">
      {isLocked && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-xl p-3 flex items-center gap-2 text-xs text-red-700 dark:text-red-400">
          <svg className="w-4 h-4 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
          </svg>
          <span>This month has been approved by admin and is locked for editing.</span>
        </div>
      )}
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-200">Attendance & Notes</h3>
        {matchedRecord && (
          <span className="text-xs bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-400 px-2 py-0.5 rounded-full font-medium">
            Editing {MONTHS[matchedRecord.month]} {matchedRecord.year}
          </span>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1">Month (1–12)</label>
          <input type="number" required min={1} max={12} value={form.month} disabled={isLocked}
            onChange={(e) => set('month', e.target.value)} className={inputCls} />
        </div>
        <div>
          <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1">Year</label>
          <input type="number" required value={form.year} disabled={isLocked}
            onChange={(e) => set('year', e.target.value)} className={inputCls} />
        </div>
      </div>

      <div className="space-y-3">
        {workingDays == null ? (
          <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-xl p-3 text-xs text-amber-700 dark:text-amber-400">
            No working days set for {MONTHS[Number(form.month)]} {form.year} in this batch yet. Set them on the Students page (Batch Working Days) before recording attendance.
          </div>
        ) : (
          <div className="bg-gray-50 dark:bg-gray-700/40 border border-gray-200 dark:border-gray-600 rounded-xl px-3 py-2.5 text-xs text-gray-600 dark:text-gray-300 flex items-center justify-between">
            <span>Total working days this month</span>
            <span className="font-semibold text-gray-800 dark:text-gray-100">{workingDays} days</span>
          </div>
        )}

        <div>
          <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1.5">Leave days taken</label>
          <input type="number" required min={0} max={workingDays ?? undefined} step="any" value={form.leaveDays} disabled={isLocked || workingDays == null}
            onChange={(e) => set('leaveDays', e.target.value)} className={inputCls} placeholder="e.g. 0, 1, 1.5, 2…" />
        </div>

        <div>
          <label htmlFor="medcert" className="block text-xs text-gray-500 dark:text-gray-400 mb-1.5">Of which with medical certificate (days)</label>
          <input id="medcert" type="number" min={0} max={form.leaveDays !== '' ? Number(form.leaveDays) : undefined} step="any"
            value={form.medCertDays} disabled={isLocked || workingDays == null}
            onChange={(e) => set('medCertDays', e.target.value)} className={inputCls} placeholder="0" />
          <p className="text-xs text-gray-400 dark:text-gray-500 mt-1">
            1 mark lost per leave day without a medical certificate (half-day = ½ mark), down to 0. Certified days cost no marks.
          </p>
        </div>

        <div>
          <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1.5">Notes Status</label>
          <select value={form.notesStatus} onChange={(e) => set('notesStatus', e.target.value)} disabled={isLocked}
            className={inputCls} required>
            <option value="" disabled>Select…</option>
            <option value="COMPLETE">Complete (2pt)</option>
            <option value="PARTIAL">Partial (1pt)</option>
            <option value="INCOMPLETE">Incomplete (0pt)</option>
          </select>
        </div>
      </div>

      <p className="text-xs text-gray-400 dark:text-gray-500">
        Theory &amp; MCQ scores are calculated automatically from the weekly and monthly test records.
      </p>

      <button type="submit" disabled={saving || isLocked} className="bg-indigo-600 text-white px-5 py-2.5 rounded-xl text-sm font-medium hover:bg-indigo-700 disabled:opacity-60">
        {saving ? 'Saving…' : 'Save Attendance & Notes'}
      </button>
    </form>
  );
}
