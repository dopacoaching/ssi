import { useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { RootState } from '../store';
import { useBatches } from '../hooks/useBatches';
import { useStudents, Student } from '../hooks/useStudents';
import { useBatchTests, BulkEntry } from '../hooks/useTests';
import Layout from '../components/Layout';
import { blockEnterSubmit } from '../utils/forms';
import { parseScoreSheet, normaliseId, SheetError } from '../utils/scoreSheetImport';
import BatchCEEntryTab from './BatchCEEntryTab';

type Tab = 'tests' | 'attendance-notes';
const TABS: { key: Tab; label: string }[] = [
  { key: 'tests',            label: 'Tests' },
  { key: 'attendance-notes', label: 'Attendance & Notes' },
];

// 'Math' is the base/canonical subject name (used for Monthly entry and CE
// matching); Weekly entry shows the full word "Mathematics" instead — see the
// isWeekly effect below that keeps `subject` in sync when the toggle flips.
const SUBJECTS_BASE = ['Physics', 'Chemistry', 'Math', 'Biology', 'Language 1', 'Language 2', 'Psychology', 'Computer Science'];
// Why a mark was filled in by the sheet upload (shown next to the input).
type ImportFlag = 'sheet' | 'clamped' | 'absent' | 'error';
interface ImportSummary {
  fileName: string;
  matched: number;
  absent: number;   // batch students not in the sheet -> given 0
  clamped: number;  // negative totals saved as 0
  ignored: number;  // clean sheet rows from other batches / unknown ids
  batchErrors: (SheetError & { studentName: string })[]; // rows with errors for students of this batch: left blank
  otherErrors: SheetError[]; // rows with errors that match no student of this batch
}

const inputCls = 'border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400';

export default function BatchTestEntry() {
  const user = useSelector((s: RootState) => s.auth.user);
  const { batches, fetch: fetchBatches } = useBatches();
  const { students, fetchByBatch } = useStudents();
  const { submitting, bulkAdd } = useBatchTests();

  const [tab, setTab]                 = useState<Tab>('tests');
  const [batchId, setBatchId]         = useState('');
  const [isWeekly, setIsWeekly]       = useState(true);
  const [testType, setTestType]       = useState('Theory');
  const [subject, setSubject]         = useState('Physics');
  const [maxMarks, setMaxMarks]       = useState('');
  const [chapter, setChapter]         = useState('');
  const [weekDate, setWeekDate]       = useState('');
  const [month, setMonth]             = useState('');
  const [year, setYear]               = useState(new Date().getFullYear().toString());
  const [entries, setEntries]         = useState<BulkEntry[]>([]);
  const [studentsLoaded, setStudentsLoaded] = useState(false);
  const [importFlags, setImportFlags] = useState<Record<string, ImportFlag>>({});
  const [importSummary, setImportSummary] = useState<ImportSummary | null>(null);
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const visibleBatches = user?.role === 'ADMIN'
    ? batches
    : batches.filter(b => user?.batchIds?.includes(b.id));

  useEffect(() => { fetchBatches().catch(() => {}); }, [fetchBatches]);

  // Only clear entries when identity-changing fields change (batch, test type/subject, date/period).
  // maxMarks and chapter are metadata; changing them should not wipe already-entered marks.
  useEffect(() => {
    setEntries([]);
    setStudentsLoaded(false);
    setImportFlags({});
    setImportSummary(null);
  }, [batchId, isWeekly, testType, subject, weekDate, month, year]);

  // Monthly tests have no Chapter field and are always pooled as "General MCQ"
  // when MCQ — Weekly MCQ gets a real Subject + Chapter, same as Theory.
  const mcqMonthlyOnly = testType === 'MCQ' && !isWeekly;

  useEffect(() => {
    if (mcqMonthlyOnly) setChapter('');
  }, [mcqMonthlyOnly]);

  // Keep the Subject selection valid across the Weekly/Monthly toggle: 'Math'
  // (Monthly's label) and 'Mathematics' (Weekly's label) are the same subject,
  // just displayed differently — remap rather than resetting the selection.
  // "General MCQ" is offered alongside real subjects whenever MCQ is picked.
  const subjectOptions = (isWeekly
    ? SUBJECTS_BASE.map(s => (s === 'Math' ? 'Mathematics' : s))
    : SUBJECTS_BASE
  ).concat(testType === 'MCQ' ? ['General MCQ'] : []);
  useEffect(() => {
    setSubject((s) => (s === 'Math' ? 'Mathematics' : s === 'Mathematics' ? 'Math' : s));
  }, [isWeekly]);
  useEffect(() => {
    // "General MCQ" only exists in the subject list while MCQ is selected.
    if (testType !== 'MCQ') setSubject((s) => (s === 'General MCQ' ? 'Physics' : s));
  }, [testType]);

  async function handleLoadStudents() {
    if (!batchId) return;
    await fetchByBatch(batchId);
    setStudentsLoaded(true);
  }

  useEffect(() => {
    if (studentsLoaded) {
      setEntries(students.map(s => ({ studentId: s.id, marks: '' })));
    }
  }, [students, studentsLoaded]);

  function setMark(studentId: string, val: string) {
    setEntries(prev => prev.map(e => e.studentId === studentId ? { ...e, marks: val } : e));
  }

  function fillAll(val: string) {
    setEntries(prev => prev.map(e => ({ ...e, marks: val })));
  }

  // Fill the grid from an uploaded score sheet. Students are matched by
  // CANDIDATE ID == Reg No.; rows for students outside this batch are ignored,
  // batch students missing from the sheet get 0, negative totals become 0.
  // Rows with errors (red cells, bad Total) are not imported: those students
  // stay blank and are listed so the teacher can enter them by hand.
  async function handleSheetUpload(ev: React.ChangeEvent<HTMLInputElement>) {
    const file = ev.target.files?.[0];
    ev.target.value = ''; // allow re-uploading the same file
    if (!file) return;
    setImporting(true);
    try {
      const { rows, errors } = await parseScoreSheet(file);
      const errorsById = new Map<string, SheetError>();
      for (const er of errors) if (er.candidateId && !errorsById.has(er.candidateId)) errorsById.set(er.candidateId, er);
      const flags: Record<string, ImportFlag> = {};
      const used = new Set<string>();
      const usedErrors = new Set<SheetError>();
      const batchErrors: ImportSummary['batchErrors'] = [];
      let matched = 0, absent = 0, clamped = 0;
      const next = entries.map(e => {
        const s = studentMap[e.studentId];
        const key = normaliseId(s?.regNumber);
        const er = key ? errorsById.get(key) : undefined;
        if (er) {
          usedErrors.add(er);
          batchErrors.push({ ...er, studentName: s?.fullName || '' });
          flags[e.studentId] = 'error';
          return { ...e, marks: '' };
        }
        const row = key ? rows.get(key) : undefined;
        if (!row) { absent++; flags[e.studentId] = 'absent'; return { ...e, marks: '0' }; }
        used.add(key);
        matched++;
        if (row.total < 0) { clamped++; flags[e.studentId] = 'clamped'; return { ...e, marks: '0' }; }
        flags[e.studentId] = 'sheet';
        return { ...e, marks: String(row.total) };
      });
      if (matched === 0 && batchErrors.length === 0) {
        toast.error('No student in this batch matched a CANDIDATE ID in the sheet; nothing was filled');
        return;
      }
      setEntries(next);
      setImportFlags(flags);
      const otherErrors = errors.filter(er => !usedErrors.has(er));
      setImportSummary({ fileName: file.name, matched, absent, clamped, ignored: rows.size - used.size, batchErrors, otherErrors });
      if (batchErrors.length) toast.error(`${batchErrors.length} student(s) have errors in the sheet and were left blank. Check the list before saving.`);
      toast.success(`Filled ${matched} mark(s) from ${file.name}. Review and click Save.`);
    } catch (err: any) {
      toast.error(err?.message || 'Could not read the file');
    } finally {
      setImporting(false);
    }
  }

  function isFormValid() {
    if (!batchId || !subject || !maxMarks || Number(maxMarks) <= 0) return false;
    if (isWeekly && !weekDate) return false;
    if (!isWeekly && (!month || !year)) return false;
    return true;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const validEntries = entries.filter(e => e.marks.trim() !== '' && isFinite(Number(e.marks)) && Number(e.marks) >= 0);
    if (validEntries.length === 0) { toast.error('Enter at least one mark'); return; }
    const over = validEntries.filter(e => Number(e.marks) > Number(maxMarks));
    if (over.length) {
      toast.error(`${over.length} mark(s) are above Max Marks (${maxMarks}). Fix them or raise Max Marks.`);
      return;
    }

    try {
      const result = await bulkAdd(batchId, {
        isWeekly,
        testType,
        subject: mcqMonthlyOnly ? 'General MCQ' : subject,
        maxMarks: Number(maxMarks),
        chapter: chapter || undefined,
        weekDate: isWeekly ? weekDate : undefined,
        month: !isWeekly ? Number(month) : undefined,
        year: Number(year),
        entries: validEntries.map(e => ({ studentId: e.studentId, marks: Number(e.marks) })),
      });
      toast.success(`${result.created} test(s) saved${result.skipped ? `, ${result.skipped} skipped (duplicate)` : ''}`);
      setEntries(prev => prev.map(e => ({ ...e, marks: '' })));
      setImportFlags({});
      setImportSummary(null);
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to save tests');
    }
  }

  const studentMap = Object.fromEntries(students.map(s => [s.id, s]));

  return (
    <Layout>
      <div className="max-w-3xl mx-auto">
        <div className="mb-5">
          <Link to="/" className="text-sm text-indigo-500 hover:text-indigo-700 dark:text-indigo-400 dark:hover:text-indigo-300 font-medium">← Dashboard</Link>
          <h2 className="text-xl font-bold text-gray-800 dark:text-gray-100 mt-2">Batch Entry</h2>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">Enter test marks, attendance or notes for an entire batch at once</p>
        </div>

        <div role="tablist" className="flex gap-1 mb-4 p-1 bg-gray-100 dark:bg-gray-800 rounded-xl w-fit">
          {TABS.map(t => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                tab === t.key
                  ? 'bg-white dark:bg-gray-700 text-indigo-600 dark:text-indigo-300 shadow-sm'
                  : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
              }`}>
              {t.label}
            </button>
          ))}
        </div>

        {/* Tabs stay mounted (hidden) so switching doesn't discard unsaved entries. */}
        <div hidden={tab !== 'attendance-notes'}><BatchCEEntryTab batches={visibleBatches} /></div>

        <form onSubmit={handleSubmit} onKeyDown={blockEnterSubmit} className="space-y-4" hidden={tab !== 'tests'}>
          {/* Config card */}
          <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl p-5 space-y-4">
            <p className="text-sm font-semibold text-gray-700 dark:text-gray-200">Test Configuration</p>

            {/* Batch */}
            <div>
              <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1.5 font-medium">Batch</label>
              <select value={batchId} onChange={e => setBatchId(e.target.value)} className={inputCls} required>
                <option value="">Select batch…</option>
                {visibleBatches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>

            {/* Weekly / Monthly toggle */}
            <div>
              <label className="block text-xs text-gray-500 dark:text-gray-400 mb-2 font-medium">Test Period</label>
              <div className="flex gap-3">
                {[{ label: 'Weekly', val: true }, { label: 'Monthly', val: false }].map(opt => (
                  <label key={opt.label} className="flex items-center gap-2 cursor-pointer text-sm text-gray-700 dark:text-gray-300">
                    <input type="radio" checked={isWeekly === opt.val} onChange={() => setIsWeekly(opt.val)} className="w-4 h-4 accent-indigo-600" />
                    {opt.label}
                  </label>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Test type */}
              <div>
                <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1.5 font-medium">Test Type</label>
                <select value={testType} onChange={e => setTestType(e.target.value)} className={inputCls}>
                  <option value="Theory">Theory</option>
                  <option value="MCQ">MCQ</option>
                </select>
              </div>

              {/* Subject — hidden only for Monthly MCQ (always pooled as General MCQ) */}
              {!mcqMonthlyOnly && (
                <div>
                  <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1.5 font-medium">Subject</label>
                  <select value={subject} onChange={e => setSubject(e.target.value)} className={inputCls}>
                    {subjectOptions.map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
              )}

              {/* Date or Month+Year */}
              {isWeekly ? (
                <div>
                  <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1.5 font-medium">Date</label>
                  <input type="date" required value={weekDate} max={new Date().toISOString().split('T')[0]}
                    onChange={e => setWeekDate(e.target.value)} className={inputCls} />
                </div>
              ) : (
                <>
                  <div>
                    <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1.5 font-medium">Month (1–12)</label>
                    <input type="number" min="1" max="12" required value={month}
                      onChange={e => setMonth(e.target.value)} className={inputCls} />
                  </div>
                  <div>
                    <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1.5 font-medium">Year</label>
                    <input type="number" required value={year}
                      onChange={e => setYear(e.target.value)} className={inputCls} />
                  </div>
                </>
              )}

              {/* Max Marks */}
              <div>
                <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1.5 font-medium">Max Marks</label>
                <input type="number" step="any" required min="1" value={maxMarks}
                  onChange={e => setMaxMarks(e.target.value)} className={inputCls} placeholder="e.g. 100" />
              </div>

              {/* Chapter — not available for Monthly tests (no such field) */}
              {!mcqMonthlyOnly && (
                <div>
                  <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1.5 font-medium">Chapter (optional)</label>
                  <input type="text" value={chapter} onChange={e => setChapter(e.target.value)}
                    className={inputCls} placeholder="e.g. Kinematics" />
                </div>
              )}
            </div>

            <button type="button" onClick={handleLoadStudents} disabled={!isFormValid()}
              className="bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-700 px-5 py-2.5 rounded-xl text-sm font-medium hover:bg-indigo-100 dark:hover:bg-indigo-900/50 disabled:opacity-50 transition-colors">
              Load Students
            </button>
          </div>

          {/* Marks entry table */}
          {studentsLoaded && entries.length > 0 && (
            <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl overflow-hidden">
              <div className="flex items-center justify-between px-5 py-3 border-b border-gray-100 dark:border-gray-700">
                <p className="text-sm font-semibold text-gray-700 dark:text-gray-200">{entries.length} Students</p>
                <div className="flex items-center gap-2">
                  <input ref={fileRef} type="file" accept=".xlsx,.xls" hidden onChange={handleSheetUpload} />
                  <button type="button" onClick={() => fileRef.current?.click()} disabled={importing}
                    className="border border-indigo-200 dark:border-indigo-700 text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-900/30 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-60">
                    {importing ? 'Reading…' : 'Upload .xlsx'}
                  </button>
                  <span className="text-xs text-gray-400 dark:text-gray-500">Fill all:</span>
                  <input type="number" step="any" min="0" max={Number(maxMarks)} placeholder="marks"
                    onChange={e => fillAll(e.target.value)}
                    className="w-20 border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-400" />
                </div>
              </div>
              {importSummary && (
                <div className="px-5 py-3 border-b border-gray-100 dark:border-gray-700 bg-indigo-50/50 dark:bg-indigo-900/10 text-xs text-gray-600 dark:text-gray-300 space-y-1">
                  <p>
                    From <span className="font-medium">{importSummary.fileName}</span> (Total column):{' '}
                    <span className="font-medium">{importSummary.matched}</span> matched
                    {importSummary.absent > 0 && <>, <span className="font-medium text-amber-600 dark:text-amber-400">{importSummary.absent}</span> not in sheet (set to 0)</>}
                    {importSummary.clamped > 0 && <>, <span className="font-medium text-amber-600 dark:text-amber-400">{importSummary.clamped}</span> negative total(s) saved as 0</>}
                    {importSummary.batchErrors.length > 0 && <>, <span className="font-medium text-red-600 dark:text-red-400">{importSummary.batchErrors.length}</span> left blank (error in sheet)</>}
                    {importSummary.ignored > 0 && <>, {importSummary.ignored} row(s) from other batches ignored</>}.
                    {' '}Nothing is saved until you click Save.
                  </p>
                  {importSummary.batchErrors.length > 0 && (
                    <div className="rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 px-3 py-2 text-red-700 dark:text-red-300">
                      <p className="font-medium">Not imported because of errors in the sheet. Enter these marks by hand, or they won't be saved:</p>
                      <ul className="list-disc pl-5 mt-1 space-y-0.5">
                        {importSummary.batchErrors.map(er => (
                          <li key={`${er.row}-${er.candidateId}`}>
                            Row {er.row}: {er.studentName || er.name} ({er.candidateId}): {er.reason}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {importSummary.otherErrors.length > 0 && (
                    <details className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 px-3 py-2 text-amber-800 dark:text-amber-300">
                      <summary className="cursor-pointer font-medium">
                        {importSummary.otherErrors.length} other row(s) with errors didn't match any student in this batch
                        {importSummary.absent > 0 && ' (if the CANDIDATE ID itself is wrong, the student may be one of those marked "not in sheet")'}
                      </summary>
                      <ul className="list-disc pl-5 mt-1 space-y-0.5">
                        {importSummary.otherErrors.map(er => (
                          <li key={`${er.row}-${er.candidateId}`}>
                            Row {er.row}: {er.name || 'no name'}{er.candidateId ? ` (${er.candidateId})` : ''}: {er.reason}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
              )}
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 dark:bg-gray-700/50 border-b border-gray-100 dark:border-gray-700">
                    <tr>
                      <th className="text-left px-4 py-2.5 font-medium text-gray-500 dark:text-gray-400 w-28">Reg No.</th>
                      <th className="text-left px-4 py-2.5 font-medium text-gray-500 dark:text-gray-400">Name</th>
                      <th className="text-right px-4 py-2.5 font-medium text-gray-500 dark:text-gray-400 w-36">Marks / {maxMarks || '?'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                    {entries.map(e => {
                      const s: Student | undefined = studentMap[e.studentId];
                      return (
                        <tr key={e.studentId} className="hover:bg-gray-50 dark:hover:bg-gray-700/30">
                          <td className="px-4 py-2.5 font-mono text-xs text-gray-400 dark:text-gray-500">{s?.regNumber}</td>
                          <td className="px-4 py-2.5 font-medium text-gray-800 dark:text-gray-100">
                            {s?.fullName}
                            {importFlags[e.studentId] === 'absent' && (
                              <span className="ml-2 text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300">not in sheet</span>
                            )}
                            {importFlags[e.studentId] === 'error' && (
                              <span className="ml-2 text-[10px] font-medium px-1.5 py-0.5 rounded bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300">error in sheet</span>
                            )}
                            {importFlags[e.studentId] === 'clamped' && (
                              <span className="ml-2 text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300">negative → 0</span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <input
                              type="number" step="any" min="0" max={Number(maxMarks)}
                              value={e.marks}
                              onChange={ev => setMark(e.studentId, ev.target.value)}
                              placeholder="—"
                              className={`w-24 text-right border ${Number(e.marks) > Number(maxMarks) ? 'border-red-400 dark:border-red-500' : 'border-gray-200 dark:border-gray-600'} dark:bg-gray-700 dark:text-gray-100 rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400`}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="px-5 py-4 border-t border-gray-100 dark:border-gray-700">
                <button type="submit" disabled={submitting}
                  className="bg-indigo-600 text-white px-6 py-2.5 rounded-xl text-sm font-medium hover:bg-indigo-700 disabled:opacity-60 transition-colors">
                  {submitting ? 'Saving…' : `Save ${entries.filter(e => e.marks !== '').length} Results`}
                </button>
                {(() => {
                  const pending = entries.filter(e => importFlags[e.studentId] === 'error' && e.marks.trim() === '').length;
                  return pending > 0 && (
                    <span className="ml-3 text-xs text-red-600 dark:text-red-400">
                      {pending} student(s) with sheet errors are still blank and won't be saved.
                    </span>
                  );
                })()}
              </div>
            </div>
          )}

          {studentsLoaded && entries.length === 0 && (
            <p className="text-sm text-gray-400 dark:text-gray-500 text-center py-8">No active students in this batch.</p>
          )}
        </form>
      </div>
    </Layout>
  );
}
