// services/attendanceGridService.js
//
// Builds the "whole term at a glance" attendance grid: one row per student
// enrolled in a classroom for a term, one column per attendance session
// taken that term (grouped under its week), and each cell the student's
// present/absent/late mark for that session — shared by the instructor
// and admin Attendance tabs (controllers/instructorController.js's and
// controllers/adminController.js's getTermAttendanceGrid), same pattern
// services/quoteDocumentService.js already uses to share one HTML builder
// across two controllers.
const pool = require("../models/db");

async function buildTermAttendanceGrid(classroomId, termId) {
  const [studentsRes, sessionsRes] = await Promise.all([
    // Same roster query instructorController.js's getAttendanceStudents
    // already uses when taking attendance — "who's in this class for this
    // term" has one definition in this app, and this reuses it exactly.
    pool.query(
      `SELECT u.id, u.fullname
       FROM student_term_enrollments ts
       JOIN users2 u ON ts.student_id = u.id
       JOIN user_school us ON us.user_id = u.id
       WHERE ts.term_id = $1 AND us.classroom_id = $2 AND u.archived_at IS NULL
       ORDER BY u.fullname ASC`,
      [termId, classroomId]
    ),
    pool.query(
      `SELECT id, date, week_number, session_status
       FROM attendance_sessions
       WHERE classroom_id = $1 AND term_id = $2
       ORDER BY date ASC`,
      [classroomId, termId]
    ),
  ]);

  const students = studentsRes.rows;
  const sessions = sessionsRes.rows;

  const sessionIds = sessions.map((s) => s.id);
  const recordsRes = sessionIds.length
    ? await pool.query(
        `SELECT session_id, student_id, status FROM attendance_records WHERE session_id = ANY($1::int[])`,
        [sessionIds]
      )
    : { rows: [] };

  const statusBySessionAndStudent = new Map();
  recordsRes.rows.forEach((r) => statusBySessionAndStudent.set(`${r.session_id}_${r.student_id}`, r.status));

  // Group sessions by week_number for the grid's column headers — sessions
  // are already date-ordered above, so grouping preserves chronological
  // order even though week_number is freely typed when a session is taken.
  const weeksMap = new Map();
  sessions.forEach((s) => {
    if (!weeksMap.has(s.week_number)) weeksMap.set(s.week_number, []);
    weeksMap.get(s.week_number).push({ id: s.id, date: s.date, sessionStatus: s.session_status });
  });
  const weeks = Array.from(weeksMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([weekNumber, weekSessions]) => ({ weekNumber, sessions: weekSessions }));

  const rows = students.map((student) => {
    let present = 0;
    let absent = 0;
    let late = 0;
    let markedTotal = 0;
    const cellsBySessionId = {};

    sessions.forEach((s) => {
      // A holiday/cancelled/no_class session never had real attendance
      // taken, so it's excluded from both the cell content and the
      // percentage denominator rather than silently counting as absent.
      if (s.session_status !== "held") {
        cellsBySessionId[s.id] = null;
        return;
      }
      const status = statusBySessionAndStudent.get(`${s.id}_${student.id}`) || null;
      cellsBySessionId[s.id] = status;
      if (status) {
        markedTotal++;
        if (status === "present") present++;
        else if (status === "absent") absent++;
        else if (status === "late") late++;
      }
    });

    const percent = markedTotal ? Math.round((present * 100) / markedTotal) : null;
    return { studentId: student.id, fullname: student.fullname, cellsBySessionId, present, absent, late, percent };
  });

  return { students, sessions, weeks, rows };
}

// Condensed, factual attendance summary for a classroom+term — used both
// as real ground-truth context fed to the Final Report AI (so it can
// reference actual attendance figures instead of guessing) and as a
// printed fact line in the exported PDF (services/classFinalReportPdfService.js).
// Computed live from the same grid data every time rather than snapshotted
// onto the report row, since attendance keeps accumulating all term.
async function getAttendanceSummary(classroomId, termId) {
  const { sessions, rows } = await buildTermAttendanceGrid(classroomId, termId);
  const heldSessions = sessions.filter((s) => s.session_status === "held");

  if (!heldSessions.length || !rows.length) {
    return { sessionsHeld: heldSessions.length, averagePercent: null, lowAttendanceStudents: [] };
  }

  const withPercent = rows.filter((r) => r.percent !== null);
  const averagePercent = withPercent.length
    ? Math.round(withPercent.reduce((sum, r) => sum + r.percent, 0) / withPercent.length)
    : null;

  // Flagged for the AI/PDF as a concrete, named concern — not just an
  // aggregate number — capped at 5 so one badly-attending class doesn't
  // blow out the prompt.
  const lowAttendanceStudents = withPercent
    .filter((r) => r.percent < 70)
    .sort((a, b) => a.percent - b.percent)
    .slice(0, 5)
    .map((r) => ({ fullname: r.fullname, percent: r.percent }));

  return { sessionsHeld: heldSessions.length, averagePercent, lowAttendanceStudents };
}

// The actual day-by-day attendance register for a classroom+term — one row
// per session taken (date, week, status, and the class-wide present/absent/
// late counts for that day) — for printing a real register table in the
// Final Report PDF (services/classFinalReportPdfService.js), not just the
// rolled-up average from getAttendanceSummary above. A non-"held" session
// (holiday/no_class/cancelled) never had marks taken, so its counts are null
// rather than zero.
async function getAttendanceRegister(classroomId, termId) {
  const { sessions, rows } = await buildTermAttendanceGrid(classroomId, termId);

  const sessionRows = sessions.map((s) => {
    if (s.session_status !== "held") {
      return {
        id: s.id,
        date: s.date,
        weekNumber: s.week_number,
        sessionStatus: s.session_status,
        present: null,
        absent: null,
        late: null,
        percent: null,
      };
    }

    let present = 0;
    let absent = 0;
    let late = 0;
    let marked = 0;
    rows.forEach((r) => {
      const status = r.cellsBySessionId[s.id];
      if (status) {
        marked++;
        if (status === "present") present++;
        else if (status === "absent") absent++;
        else if (status === "late") late++;
      }
    });

    return {
      id: s.id,
      date: s.date,
      weekNumber: s.week_number,
      sessionStatus: s.session_status,
      present,
      absent,
      late,
      percent: marked ? Math.round((present * 100) / marked) : null,
    };
  });

  return { sessionRows };
}

module.exports = { buildTermAttendanceGrid, getAttendanceSummary, getAttendanceRegister };
