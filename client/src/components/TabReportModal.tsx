import { useEffect, useState } from 'react';

interface Props {
  open: boolean;
  /** What the report will cover, e.g. "15 Dec 2026 · All batches". */
  scopeLabel: string;
  loading: boolean;
  onCancel: () => void;
  onDownload: (verificationDate: string) => void;
}

export default function TabReportModal({ open, scopeLabel, loading, onCancel, onDownload }: Props) {
  const [verificationDate, setVerificationDate] = useState('');

  useEffect(() => { if (open) setVerificationDate(''); }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !loading) onCancel(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, loading, onCancel]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40 dark:bg-black/60" onClick={() => { if (!loading) onCancel(); }} aria-hidden="true" />
      <form role="dialog" aria-modal="true" aria-labelledby="tab-report-title"
        onSubmit={(e) => { e.preventDefault(); onDownload(verificationDate); }}
        className="relative bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-sm p-6 space-y-4">
        <div>
          <h3 id="tab-report-title" className="text-sm font-semibold text-gray-800 dark:text-gray-100">Tablet monitoring report</h3>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">{scopeLabel}</p>
          <p className="text-xs text-gray-400 dark:text-gray-500 mt-1">Includes every student in this selection. The search and status filters are ignored.</p>
        </div>
        <div>
          <label htmlFor="tab-report-verified" className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">Principal verification date (optional)</label>
          <input id="tab-report-verified" type="date" autoFocus value={verificationDate} onChange={(e) => setVerificationDate(e.target.value)}
            className="w-full min-h-[44px] border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400" />
          <p className="text-xs text-gray-400 dark:text-gray-500 mt-1">Leave empty to print a blank line. The report has space for the principal's signature.</p>
        </div>
        <div className="flex gap-2 justify-end pt-1">
          <button type="button" onClick={onCancel} disabled={loading}
            className="px-4 py-2.5 text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 disabled:opacity-60 border border-gray-200 dark:border-gray-600 rounded-xl">Cancel</button>
          <button type="submit" disabled={loading}
            className="px-5 py-2.5 text-sm text-white rounded-xl font-medium disabled:opacity-60 bg-indigo-600 hover:bg-indigo-700">{loading ? 'Preparing…' : 'Download PDF'}</button>
        </div>
      </form>
    </div>
  );
}
