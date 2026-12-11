import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useNotifications, NotificationView } from '../hooks/useNotifications';

const POLL_MS = 60_000;

function ago(iso: string) {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export default function NotificationBell() {
  const { fetchList, fetchUnreadCount, markRead, markAllRead } = useNotifications();
  const navigate = useNavigate();
  const [count, setCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationView[]>([]);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const wrapRef = useRef<HTMLDivElement>(null);

  const pollCount = useCallback(() => {
    fetchUnreadCount().then(setCount).catch(() => {});
  }, [fetchUnreadCount]);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetchList(30);
      setItems(r.items); setCount(r.unreadCount);
    } catch { toast.error('Failed to load notifications'); }
    finally { setLoading(false); }
  }, [fetchList]);

  useEffect(() => {
    pollCount();
    const t = setInterval(() => { if (!document.hidden) pollCount(); }, POLL_MS);
    const onFocus = () => pollCount();
    window.addEventListener('focus', onFocus);
    return () => { clearInterval(t); window.removeEventListener('focus', onFocus); };
  }, [pollCount]);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') setOpen(false); }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next) loadList();
  }

  async function handleOpenLink(n: NotificationView) {
    if (!n.readAt) {
      markRead(n.id).then(() => {
        setItems((prev) => prev.map((x) => (x.id === n.id ? { ...x, readAt: new Date().toISOString() } : x)));
        setCount((c) => Math.max(0, c - 1));
      }).catch(() => {});
    }
    setOpen(false);
    if (n.link) navigate(n.link);
  }

  async function handleMarkOne(n: NotificationView) {
    try {
      await markRead(n.id);
      setItems((prev) => prev.map((x) => (x.id === n.id ? { ...x, readAt: new Date().toISOString() } : x)));
      setCount((c) => Math.max(0, c - 1));
    } catch { toast.error('Failed to mark as read'); }
  }

  async function handleMarkAll() {
    try {
      await markAllRead();
      setItems((prev) => prev.map((x) => ({ ...x, readAt: x.readAt ?? new Date().toISOString() })));
      setCount(0);
    } catch { toast.error('Failed to mark all as read'); }
  }

  return (
    <div ref={wrapRef} className="relative">
      <button onClick={toggle} aria-label={`Notifications${count ? `, ${count} unread` : ''}`} aria-expanded={open}
        className="relative p-2.5 rounded-xl text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors">
        <svg width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>
        </svg>
        {count > 0 && (
          <span className="absolute top-1 right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-bold flex items-center justify-center">
            {count > 99 ? '99+' : count}
          </span>
        )}
      </button>

      {open && (
        <div className="fixed sm:absolute left-2 right-2 sm:left-auto sm:right-0 top-16 sm:top-full sm:mt-2 sm:w-96 max-h-[75vh] flex flex-col bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl shadow-xl z-50 overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 dark:border-gray-700">
            <p className="text-sm font-semibold text-gray-800 dark:text-gray-100">Notifications</p>
            <button onClick={handleMarkAll} disabled={count === 0}
              className="text-xs font-medium text-indigo-600 dark:text-indigo-400 disabled:opacity-40 px-2 py-1">
              Mark all read
            </button>
          </div>
          <div className="overflow-y-auto divide-y divide-gray-100 dark:divide-gray-700">
            {loading && items.length === 0 ? (
              <p className="px-4 py-8 text-sm text-center text-gray-400 dark:text-gray-500">Loading…</p>
            ) : items.length === 0 ? (
              <p className="px-4 py-8 text-sm text-center text-gray-400 dark:text-gray-500">No notifications</p>
            ) : items.map((n) => {
              const students = n.meta?.students ?? [];
              const isOpen = !!expanded[n.id];
              return (
                <div key={n.id} className={`px-4 py-3 ${n.readAt ? '' : 'bg-red-50/60 dark:bg-red-900/10'}`}>
                  <div className="flex items-start gap-2">
                    {!n.readAt && <span className="mt-1.5 w-2 h-2 rounded-full bg-red-600 flex-shrink-0" aria-label="Unread" />}
                    <div className="min-w-0 flex-1">
                      <button onClick={() => handleOpenLink(n)} className="text-left w-full">
                        <p className="text-sm font-semibold text-gray-800 dark:text-gray-100">{n.title}</p>
                        {n.body && <p className="text-xs text-gray-600 dark:text-gray-300 mt-0.5">{n.body}</p>}
                      </button>
                      <div className="flex items-center gap-3 mt-1.5 text-xs text-gray-400 dark:text-gray-500">
                        <span>{ago(n.updatedAt)}</span>
                        {students.length > 0 && (
                          <button onClick={() => setExpanded({ ...expanded, [n.id]: !isOpen })}
                            className="text-indigo-600 dark:text-indigo-400 font-medium py-1">
                            {isOpen ? 'Hide students' : `Show ${students.length} student${students.length === 1 ? '' : 's'}`}
                          </button>
                        )}
                        {!n.readAt && (
                          <button onClick={() => handleMarkOne(n)} className="font-medium hover:text-gray-600 dark:hover:text-gray-300 py-1">
                            Mark read
                          </button>
                        )}
                      </div>
                      {isOpen && (
                        <ul className="mt-1 space-y-1">
                          {students.map((s) => (
                            <li key={s.id} className="flex items-center justify-between gap-2 text-xs bg-gray-50 dark:bg-gray-700/50 rounded-lg px-2.5 py-1.5">
                              <span className="text-gray-700 dark:text-gray-200 truncate">{s.fullName} <span className="font-mono text-gray-400 dark:text-gray-500">{s.regNumber}</span></span>
                              {s.assetTag && <span className="font-mono text-gray-500 dark:text-gray-400 flex-shrink-0">{s.assetTag}</span>}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
