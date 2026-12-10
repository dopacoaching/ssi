import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useTabs, StudentTab } from '../hooks/useTabs';

const cardCls = 'bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl p-4';

function fmt(iso: string | null) {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true });
}

export default function StudentTabletCard({ studentId }: { studentId: string }) {
  const { fetchStudentTab, setDayScholar } = useTabs();
  const [data, setData] = useState<StudentTab | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    fetchStudentTab(studentId).then(setData).catch(() => setFailed(true));
  }, [fetchStudentTab, studentId]);
  useEffect(() => { load(); }, [load]);

  async function toggle() {
    if (!data) return;
    setSaving(true);
    try {
      const r = await setDayScholar([studentId], !data.isDayScholar);
      if (r.skipped.length) toast.error(r.skipped[0].reason);
      else toast.success(!data.isDayScholar ? 'Marked as day scholar' : 'Day scholar removed');
      load();
    } catch (e: any) {
      toast.error(e.response?.data?.message || 'Failed to update');
    } finally { setSaving(false); }
  }

  if (failed) return <div className={`${cardCls} text-sm text-gray-400 dark:text-gray-500`}>Tablet details unavailable.</div>;
  if (!data) return <div className={`${cardCls} text-sm text-gray-400 dark:text-gray-500`}>Loading tablet…</div>;

  return (
    <div className={cardCls}>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <p className="text-xs text-gray-400 dark:text-gray-500 font-bold uppercase tracking-wider mb-1">Tablet</p>
          {data.isDayScholar ? (
            <p className="text-sm font-medium text-gray-700 dark:text-gray-200">Day scholar — no tablet</p>
          ) : data.tablet ? (
            <p className="text-sm text-gray-700 dark:text-gray-200">
              <span className="font-mono font-semibold">{data.tablet.assetTag}</span>
              {data.tablet.model && <span className="text-gray-400"> · {data.tablet.model}</span>}
              {data.tablet.serialNumber && <span className="text-gray-400"> · S/N {data.tablet.serialNumber}</span>}
            </p>
          ) : (
            <p className="text-sm text-gray-500 dark:text-gray-400">No tablet assigned. <Link to="/tabs/devices" className="text-indigo-600 dark:text-indigo-400 font-medium">Assign one</Link></p>
          )}
          <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">Return cutoff {data.cutoffTime}</p>
        </div>
        <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200 min-h-[44px] cursor-pointer">
          <input type="checkbox" checked={data.isDayScholar} disabled={saving} onChange={toggle} className="w-5 h-5" />
          Day scholar
        </label>
      </div>
      {data.logs.length > 0 && (
        <details className="mt-2">
          <summary className="text-xs font-medium text-indigo-600 dark:text-indigo-400 cursor-pointer py-1">Last {data.logs.length} day{data.logs.length === 1 ? '' : 's'}</summary>
          <ul className="mt-1.5 divide-y divide-gray-100 dark:divide-gray-700 max-h-64 overflow-y-auto">
            {data.logs.map((l) => (
              <li key={l.id} className="py-1.5 flex items-center justify-between gap-2 text-xs">
                <span className="font-mono text-gray-600 dark:text-gray-300">{l.date}</span>
                <span className="text-gray-500 dark:text-gray-400 truncate">
                  Out {fmt(l.issuedAt)}{l.collectedAt ? ` · In ${fmt(l.collectedAt)}` : ''}
                </span>
                {l.overdue
                  ? <span className="text-[11px] font-bold bg-red-600 text-white px-2 py-0.5 rounded-full">Overdue</span>
                  : <span className={`text-[11px] px-2 py-0.5 rounded-full ${l.status === 'COLLECTED' ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300' : 'bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300'}`}>{l.status === 'COLLECTED' ? 'Returned' : 'Out'}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
