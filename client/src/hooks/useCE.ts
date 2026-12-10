import { useState, useCallback } from 'react';
import api from '../utils/api';

export interface CERecord {
  id: string;
  studentId: string;
  month: number;
  year: number;
  physicsMarks: number; physicsMax: number;
  chemMarks: number;    chemMax: number;
  mathMarks: number;    mathMax: number;
  bioMarks: number;     bioMax: number;
  lang1Marks: number;   lang1Max: number;
  lang2Marks: number;   lang2Max: number;
  psychologyMarks: number;     psychologyMax: number;
  computerScienceMarks: number; computerScienceMax: number;
  mcqMarks: number;
  mcqMax: number;
  mcqPct: number;
  attendancePct: number | null;   // null = attendance not recorded yet
  workingDays: number;
  leaveDays: number;
  hasMedCert: boolean;
  medCertDays: number;   // leave days covered by a medical certificate (resolved server-side)
  notesStatus: 'COMPLETE' | 'PARTIAL' | 'INCOMPLETE';
  // false = the record exists only because a test was added; that part scores 0
  // and should show "Not recorded". Missing (older records) = recorded.
  attendanceRecorded?: boolean;
  notesRecorded?: boolean;
  theoryScore: number;
  mcqScore: number;
  attendScore: number;
  notesScore: number;
  totalCE: number;
  isApproved?: boolean;
  createdAt: string;
}

export function useCE(studentId: string) {
  const [records, setRecords] = useState<CERecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError]     = useState<string | null>(null);

  const fetch = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const { data } = await api.get(`/students/${studentId}/ce`);
      setRecords(data.data);
    } catch (e: any) {
      setError(e.response?.data?.message || 'Failed to load CE records');
    } finally { setLoading(false); }
  }, [studentId]);

  const upsert = useCallback(async (payload: {
    month: number; year: number;
    leaveDays: number; medCertDays: number;
    notesStatus: 'COMPLETE' | 'PARTIAL' | 'INCOMPLETE';
  }) => {
    const { data } = await api.post(`/students/${studentId}/ce`, payload);
    return data.data as CERecord;
  }, [studentId]);

  const remove = useCallback(async (ceId: string) => {
    const { data } = await api.delete(`/students/${studentId}/ce/${ceId}`);
    return data.data;
  }, [studentId]);

  return { records, loading, error, fetch, upsert, remove };
}

export type NotesStatus = 'COMPLETE' | 'PARTIAL' | 'INCOMPLETE';
export interface BatchCEMonth {
  workingDays: number | null;
  isLocked: boolean;
  // null = not recorded yet (the record exists only because a test was added)
  records: { studentId: string; leaveDays: number | null; medCertDays: number | null; notesStatus: NotesStatus | null }[];
}

// Attendance (leaveDays + medCertDays), notes, or both for one student.
export interface BatchCEEntry {
  studentId: string;
  leaveDays?: number;
  medCertDays?: number;
  notesStatus?: NotesStatus;
}

export function useBatchCE() {
  const [submitting, setSubmitting] = useState(false);

  const fetchMonth = useCallback(async (batchId: string, month: number, year: number) => {
    const { data } = await api.get(`/batches/${batchId}/ce`, { params: { month, year } });
    return data.data as BatchCEMonth;
  }, []);

  const bulkSave = useCallback(async (
    batchId: string,
    payload: { month: number; year: number; entries: BatchCEEntry[] },
  ): Promise<{ created: number; updated: number; skipped: number }> => {
    setSubmitting(true);
    try {
      const { data } = await api.post(`/batches/${batchId}/ce/bulk`, payload);
      return data.data;
    } finally { setSubmitting(false); }
  }, []);

  // Same endpoint as the Students page's Batch Working Days form.
  const setWorkingDays = useCallback(async (batchId: string, month: number, year: number, workingDays: number) => {
    const { data } = await api.post(`/admin/batches/${batchId}/working-days`, { month, year, workingDays });
    return data.data as { workingDays: number };
  }, []);

  return { submitting, fetchMonth, bulkSave, setWorkingDays };
}
