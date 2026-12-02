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

module.exports = { buildTermAttendanceGrid };
