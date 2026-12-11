import { useCallback } from 'react';
import api from '../utils/api';

export type TabCategory = 'DAY_SCHOLAR' | 'NO_TAB' | 'NOT_ISSUED' | 'ISSUED' | 'COLLECTED';

export interface TabLogView {
  id: string; date: string; status: 'ISSUED' | 'COLLECTED'; assetTag: string;
  issuedAt: string; issuedBy: { id: string; name: string };
  collectedAt: string | null; collectedBy: { id: string; name: string } | null;
  overdue: boolean; alertedAt: string | null;
  studentId?: string;
}

export interface TabStudentRow {
  id: string; fullName: string; regNumber: string; photo: string | null;
  batchId: string; batchName: string; campusId: string | null; cutoffTime: string;
  isDayScholar: boolean;
  noTablet: boolean;
  dayLog: TabLogView | null;
  openLog: TabLogView | null;
  category: TabCategory;
}

export interface TabOverview {
  date: string; today: string;
  scope: {
    batches: { id: string; name: string; campusId: string | null }[];
    campuses: { id: string; name: string; code: string; tabCutoffTime: string }[];
  };
  counts: {
    total: number; eligible: number; issued: number; collected: number;
    pending: number; overdue: number; dayScholars: number; noTab: number;
  };
  students: TabStudentRow[];
}

export interface TabSkipped { studentId: string; fullName?: string; reason: string }

export interface TabIssueResult { issued: TabLogView[]; skipped: TabSkipped[] }
export interface TabCollectResult { collected: TabLogView[]; skipped: TabSkipped[] }
export interface TabFlagsResult { updated: string[]; skipped: TabSkipped[] }
export interface TabFlags { isDayScholar?: boolean; noTablet?: boolean }

export interface StudentTab {
  isDayScholar: boolean;
  noTablet: boolean;
  logs: TabLogView[];
  cutoffTime: string;
}

// Matches MAX_IDS in server/controllers/tabController.js.
const MAX_BULK = 500;
const chunks = (ids: string[]) => {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += MAX_BULK) out.push(ids.slice(i, i + MAX_BULK));
  return out;
};

export function useTabs() {
  const fetchOverview = useCallback(async (params: { batchId?: string; campusId?: string; date?: string } = {}) => {
    const clean: Record<string, string> = {};
    if (params.batchId) clean.batchId = params.batchId;
    if (params.campusId) clean.campusId = params.campusId;
    if (params.date) clean.date = params.date;
    const { data } = await api.get('/tabs/overview', { params: clean });
    return data.data as TabOverview;
  }, []);

  // The server takes at most MAX_BULK ids per request; larger selections go in sequential chunks
  // and the results are merged.
  const issue = useCallback(async (studentIds: string[]) => {
    const out: TabIssueResult = { issued: [], skipped: [] };
    for (const ids of chunks(studentIds)) {
      const { data } = await api.post('/tabs/issue', { studentIds: ids });
      const r = data.data as TabIssueResult;
      out.issued.push(...r.issued); out.skipped.push(...r.skipped);
    }
    return out;
  }, []);

  const collect = useCallback(async (studentIds: string[]) => {
    const out: TabCollectResult = { collected: [], skipped: [] };
    for (const ids of chunks(studentIds)) {
      const { data } = await api.post('/tabs/collect', { studentIds: ids });
      const r = data.data as TabCollectResult;
      out.collected.push(...r.collected); out.skipped.push(...r.skipped);
    }
    return out;
  }, []);

  const undo = useCallback(async (logId: string, action: 'issue' | 'collect') => {
    const { data } = await api.post(`/tabs/logs/${logId}/undo`, { action });
    return data.data as TabLogView | { deleted: true };
  }, []);

  const setFlags = useCallback(async (studentIds: string[], flags: TabFlags) => {
    const out: TabFlagsResult = { updated: [], skipped: [] };
    for (const ids of chunks(studentIds)) {
      const { data } = await api.patch('/tabs/students/flags', { studentIds: ids, ...flags });
      const r = data.data as TabFlagsResult;
      out.updated.push(...r.updated); out.skipped.push(...r.skipped);
    }
    return out;
  }, []);

  const fetchStudentTab = useCallback(async (studentId: string) => {
    const { data } = await api.get(`/tabs/students/${studentId}`);
    return data.data as StudentTab;
  }, []);

  return { fetchOverview, issue, collect, undo, setFlags, fetchStudentTab };
}
