import { useState, useCallback } from 'react';
import api from '../utils/api';

export interface Batch {
  id: string;
  name: string;
  year: number;
  isActive: boolean;
  campusId: string | null;
  campus: { id: string; name: string; code: string } | null;
  classTeacherId?: string | null;
  classTeacherName?: string | null;
  _count?: { students: number };
}

export function useBatches() {
  const [batches, setBatches] = useState<Batch[]>([]);
  const [loading, setLoading] = useState(false);

  const fetch = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await api.get('/batches');
      setBatches(data.data);
    } finally { setLoading(false); }
  }, []);

  const create = useCallback(async (name: string, year: number, campusId: string) => {
    const { data } = await api.post('/admin/batches', { name, year, campusId });
    return data.data as Batch;
  }, []);

  const update = useCallback(async (id: string, payload: { name?: string; year?: number; campusId?: string; classTeacherId?: string | null }) => {
    const { data } = await api.patch(`/admin/batches/${id}`, payload);
    return data.data as Batch;
  }, []);

  // Returns the server's message (shown in the success toast).
  const transferStudents = useCallback(async (studentIds: string[], targetBatchId: string) => {
    const { data } = await api.post('/admin/batches/transfer', { studentIds, targetBatchId });
    return (data?.message as string | undefined) ?? '';
  }, []);

  const fetchApprovals = useCallback(async (batchId: string) => {
    const { data } = await api.get(`/admin/batches/${batchId}/approvals`);
    return (data.data || []) as { month: number; year: number }[];
  }, []);

  const setApproval = useCallback(async (batchId: string, month: number, year: number, isApproved: boolean) => {
    await api.post(`/admin/batches/${batchId}/approvals`, { month, year, isApproved });
  }, []);

  const fetchWorkingDays = useCallback(async (batchId: string) => {
    const { data } = await api.get(`/admin/batches/${batchId}/working-days`);
    return (data.data || []) as { month: number; year: number; workingDays: number }[];
  }, []);

  const saveWorkingDays = useCallback(async (batchId: string, month: number, year: number, workingDays: number) => {
    await api.post(`/admin/batches/${batchId}/working-days`, { month, year, workingDays });
  }, []);

  return {
    batches, loading, fetch, create, update,
    transferStudents, fetchApprovals, setApproval, fetchWorkingDays, saveWorkingDays,
  };
}
