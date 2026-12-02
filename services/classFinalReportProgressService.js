// services/classFinalReportProgressService.js
//
// Per-student progress table for the Final Report — one row per student
// enrolled in the classroom/term, one column per lesson covered up to
// where the instructor said the class stopped (services/classroomCurriculumService.js's
// getCoveredLessons), each cell that student's latest quiz score for that
// lesson, plus a quiz average, badges earned (across the covered modules),
// and whether a certificate has been issued for the course — shared by the
// AI context builder (classFinalReportAIService.js) and the PDF table
// (classFinalReportPdfService.js), same "build once, use twice" pattern as
// attendanceGridService.js's grid.
const pool = require("../models/db");
const { getCoveredLessons } = require("./classroomCurriculumService");

async function getStudentProgressTable({ classroomId, termId, courseId, stoppedLessonId }) {
  if (!courseId || !stoppedLessonId) {
    return { lessons: [], rows: [] };
  }

  const covered = await getCoveredLessons(courseId, stoppedLessonId);
  if (!covered.length) return { lessons: [], rows: [] };

  const lessons = covered.map((row, index) => ({
    lessonId: row.lesson_id,
    lessonTitle: row.lesson_title,
    moduleId: row.module_id,
    moduleTitle: row.module_title,
    label: `L${index + 1}`,
  }));
  const lessonIds = lessons.map((l) => l.lessonId);
  const moduleIds = [...new Set(lessons.map((l) => l.moduleId))];

  // Same roster definition every other Final Report/attendance feature
  // already uses — "who's in this class for this term".
  const studentsRes = await pool.query(
    `SELECT u.id, u.fullname
     FROM student_term_enrollments ts
     JOIN users2 u ON ts.student_id = u.id
     JOIN user_school us ON us.user_id = u.id
     WHERE ts.term_id = $1 AND us.classroom_id = $2 AND u.archived_at IS NULL
     ORDER BY u.fullname ASC`,
    [termId, classroomId]
  );
  const students = studentsRes.rows;
  if (!students.length) return { lessons, rows: [] };
  const studentIds = students.map((s) => s.id);

  const [scoresRes, badgesRes, certsRes] = await Promise.all([
    // A student can retake a quiz (no uniqueness constraint on
    // quiz_submissions) — the latest attempt per (student, lesson) is the
    // one shown, same convention controllers/studentController.js already
    // uses for a single-attempt display.
    pool.query(
      `SELECT DISTINCT ON (qs.student_id, q.lesson_id) qs.student_id, q.lesson_id, qs.score
       FROM quiz_submissions qs
       JOIN quizzes q ON q.id = qs.quiz_id
       WHERE q.lesson_id = ANY($1::int[]) AND qs.student_id = ANY($2::int[])
       ORDER BY qs.student_id, q.lesson_id, qs.created_at DESC`,
      [lessonIds, studentIds]
    ),
    pool.query(
      `SELECT user_id, badge_name FROM user_badges WHERE module_id = ANY($1::int[]) AND user_id = ANY($2::int[]) ORDER BY awarded_at ASC`,
      [moduleIds, studentIds]
    ),
    pool.query(
      `SELECT DISTINCT user_id FROM user_certificates WHERE course_id = $1 AND user_id = ANY($2::int[])`,
      [courseId, studentIds]
    ),
  ]);

  const scoreMap = new Map();
  scoresRes.rows.forEach((r) => scoreMap.set(`${r.student_id}_${r.lesson_id}`, r.score));

  const badgesByStudent = new Map();
  badgesRes.rows.forEach((r) => {
    if (!badgesByStudent.has(r.user_id)) badgesByStudent.set(r.user_id, []);
    badgesByStudent.get(r.user_id).push(r.badge_name);
  });

  const certifiedSet = new Set(certsRes.rows.map((r) => r.user_id));

  const rows = students.map((student) => {
    const lessonScores = lessons.map((l) => {
      const score = scoreMap.get(`${student.id}_${l.lessonId}`);
      return score === undefined ? null : score;
    });
    const scored = lessonScores.filter((s) => s !== null);
    const quizAverage = scored.length ? Math.round(scored.reduce((sum, s) => sum + s, 0) / scored.length) : null;

    return {
      studentId: student.id,
      fullname: student.fullname,
      lessonScores,
      quizAverage,
      badges: badgesByStudent.get(student.id) || [],
      certified: certifiedSet.has(student.id),
    };
  });

  return { lessons, rows };
}

module.exports = { getStudentProgressTable };
