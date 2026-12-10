import { useCallback } from 'react';
import api from '../utils/api';

export interface NotificationView {
  id: string; type: string; title: string; body: string; link: string;
  meta: {
    batchId?: string; batchName?: string; campusId?: string; date?: string;
    students?: { id: string; fullName: string; regNumber: string; assetTag: string }[];
  };
  readAt: string | null; createdAt: string; updatedAt: string;
}

export interface NotificationList { items: NotificationView[]; unreadCount: number }

export function useNotifications() {
  const fetchList = useCallback(async (limit = 30) => {
    const { data } = await api.get('/notifications', { params: { limit } });
    return data.data as NotificationList;
  }, []);

  const fetchUnreadCount = useCallback(async () => {
    const { data } = await api.get('/notifications/unread-count');
    return (data.data as { count: number }).count;
  }, []);

  const markRead = useCallback(async (id: string) => {
    const { data } = await api.post(`/notifications/${id}/read`);
    return data.data as NotificationView;
  }, []);

  const markAllRead = useCallback(async () => {
    const { data } = await api.post('/notifications/read-all');
    return data.data as { updated: number };
  }, []);

  return { fetchList, fetchUnreadCount, markRead, markAllRead };
}
