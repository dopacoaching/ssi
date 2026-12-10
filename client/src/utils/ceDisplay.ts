// Attendance/notes may not be entered yet for a month (the CE record was
// created when a test was added): show that explicitly instead of a
// misleading 0% / INCOMPLETE. Records without the flags count as recorded.
export const NOT_RECORDED = 'Not recorded';

export const attendanceRecorded = (r: { attendancePct: number | null; attendanceRecorded?: boolean }) =>
  r.attendanceRecorded !== false && r.attendancePct != null;

export const notesRecorded = (r: { notesRecorded?: boolean }) => r.notesRecorded !== false;

export const attendanceText = (r: { attendancePct: number | null; attendanceRecorded?: boolean }) =>
  attendanceRecorded(r) ? `${r.attendancePct}%` : NOT_RECORDED;

export const notesText = (r: { notesStatus: string; notesRecorded?: boolean }) =>
  notesRecorded(r) ? r.notesStatus : NOT_RECORDED;

/** Average attendance % over months where it was recorded; null if none. */
export function avgAttendance(rs: { attendancePct: number | null }[]): number | null {
  const v = rs.filter((r): r is { attendancePct: number } => r.attendancePct != null);
  return v.length ? v.reduce((a, r) => a + r.attendancePct, 0) / v.length : null;
}
