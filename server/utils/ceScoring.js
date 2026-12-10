function computeTheoryScore(data) {
  const hasPsychology     = data.psychologyMax > 0;
  const hasComputerScience = data.computerScienceMax > 0;
  const subjects = [
    { marks: data.physicsMarks, max: data.physicsMax, weight: 2 },
    { marks: data.chemMarks,    max: data.chemMax,    weight: 2 },
    { marks: !hasPsychology ? data.mathMarks : 0, max: !hasPsychology ? data.mathMax : 0, weight: 2 },
    { marks: !hasComputerScience ? data.bioMarks : 0, max: !hasComputerScience ? data.bioMax : 0, weight: 2 },
    { marks: data.lang1Marks,   max: data.lang1Max,   weight: 1 },
    { marks: data.lang2Marks,   max: data.lang2Max,   weight: 1 },
    { marks: hasPsychology ? data.psychologyMarks : 0, max: hasPsychology ? data.psychologyMax : 0, weight: 2 },
    { marks: hasComputerScience ? data.computerScienceMarks : 0, max: hasComputerScience ? data.computerScienceMax : 0, weight: 2 },
  ];
  return subjects.reduce((sum, s) => sum + (s.max > 0 ? (s.marks / s.max) * s.weight : 0), 0);
}

function computeMCQScore(mcqPct) {
  if (mcqPct >= 75) return 5.0;
  if (mcqPct >= 60) return 4.0;
  if (mcqPct >= 40) return 3.0;
  if (mcqPct >= 20) return 2.0;
  return 1.0;
}

// How many of a record's leave days are covered by a medical certificate.
// Records saved before medCertDays existed only have the yes/no hasMedCert flag,
// which meant "every leave day is excused" — so treat those as fully certified.
// Always clamped to 0..leaveDays.
function resolveMedCertDays({ leaveDays, medCertDays, hasMedCert }) {
  const leave = Math.max(0, Number(leaveDays) || 0);
  if (medCertDays != null) return Math.min(Math.max(0, Number(medCertDays) || 0), leave);
  return hasMedCert ? leave : 0;
}

// Attendance (max 3) is graded on leave days NOT covered by a medical
// certificate: one mark lost per uncertified leave day, floored at 0. Half-days
// are allowed, so both counts can be fractional.
//   0 uncertified → 3 | 1 → 2 | 1.5 → 1.5 | 2 → 1 | 3+ → 0
//   e.g. 4 leave days, 2 with a certificate → 2 uncertified → 1 mark
function computeAttendanceScore(leaveDays, medCertDays = 0) {
  const uncertified = Math.max(0, (Number(leaveDays) || 0) - (Number(medCertDays) || 0));
  if (uncertified <= 0) return 3.0;
  // Round to 2dp to shed binary-float noise (e.g. 3 - 0.7 = 2.2999999…).
  return Math.max(0, Math.round((3 - uncertified) * 100) / 100);
}

function computeNotesScore(notesStatus) {
  if (notesStatus === 'COMPLETE') return 2.0;
  if (notesStatus === 'PARTIAL') return 1.0;
  return 0.0;
}

// A record created before a teacher entered attendance/notes (e.g. when a test
// is added) has attendanceRecorded / notesRecorded = false: that part scores 0
// until entered. Records without the flags (all older data) count as recorded.
const isRecorded = (flag) => flag !== false;

function computeCE(data) {
  const theoryScore = computeTheoryScore(data);
  const mcqScore    = data.mcqMax > 0 ? computeMCQScore(data.mcqPct) : 0;
  const attendScore = isRecorded(data.attendanceRecorded)
    ? computeAttendanceScore(data.leaveDays, resolveMedCertDays(data)) : 0;
  const notesScore  = isRecorded(data.notesRecorded) ? computeNotesScore(data.notesStatus) : 0;
  const totalCE     = theoryScore + mcqScore + attendScore + notesScore;
  return { theoryScore, mcqScore, attendScore, notesScore, totalCE };
}

module.exports = { computeCE, resolveMedCertDays, computeAttendanceScore, isRecorded };
