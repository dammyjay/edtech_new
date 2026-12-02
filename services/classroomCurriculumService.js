// services/classroomCurriculumService.js
//
// Curriculum-coverage lookups for the instructor/admin Final Report
// feature (classroom_final_reports.course_id/stopped_lesson_id) — lets a
// final report say concretely which course and how far through it the
// class got, instead of only vague narrative text. Ordering follows the
// same (modules.order_number, lessons.order_number) convention already
// used by services/classroomPacingService.js.
const pool = require("../models/db");

function stripHtml(html) {
  return String(html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

async function getClassroomCourses(classroomId) {
  const res = await pool.query(
    `SELECT c.id, c.title
     FROM classroom_courses cc
     JOIN courses c ON c.id = cc.course_id
     WHERE cc.classroom_id = $1
     ORDER BY c.title ASC`,
    [classroomId]
  );
  return res.rows;
}

// Flat, ordered list of every lesson in a course, each tagged with its
// module — the shape both the "pick where we stopped" dropdown and the
// AI curriculum-context builder below need.
async function getCourseCurriculumList(courseId) {
  const res = await pool.query(
    `SELECT l.id AS lesson_id, l.title AS lesson_title, l.order_number AS lesson_order,
            m.id AS module_id, m.title AS module_title, m.order_number AS module_order
     FROM lessons l
     JOIN modules m ON l.module_id = m.id
     WHERE m.course_id = $1
     ORDER BY m.order_number ASC, l.order_number ASC`,
    [courseId]
  );
  return res.rows;
}

// The most recently released lesson for this classroom, restricted to
// lessons that belong to courseId — used as a sensible default for "where
// did we stop" rather than making the instructor hunt for it manually.
async function getSuggestedStopLessonId(classroomId, courseId) {
  const res = await pool.query(
    `SELECT clr.lesson_id
     FROM classroom_lesson_releases clr
     JOIN lessons l ON l.id = clr.lesson_id
     JOIN modules m ON m.id = l.module_id
     WHERE clr.classroom_id = $1 AND m.course_id = $2
     ORDER BY clr.released_at DESC
     LIMIT 1`,
    [classroomId, courseId]
  );
  return res.rows[0]?.lesson_id || null;
}

// Every lesson up to and including stoppedLessonId, in curriculum order,
// each still carrying its lesson_id/module_id — the flat list other
// features (the AI curriculum context below, and the Final Report's
// student progress table in classFinalReportProgressService.js) build on
// so "where the class stopped" has exactly one definition platform-wide.
async function getCoveredLessons(courseId, stoppedLessonId) {
  const all = await getCourseCurriculumList(courseId);
  if (!stoppedLessonId) return [];
  const stopIndex = all.findIndex((row) => row.lesson_id === stoppedLessonId);
  return stopIndex === -1 ? all : all.slice(0, stopIndex + 1);
}

// Every lesson up to and including stoppedLessonId, grouped by module, in
// curriculum order — the ground truth fed to the AI (and used as a plain
// fallback list if the AI call fails) so the "what's been covered"
// section can never invent a topic that wasn't actually in the course.
// Each module group also carries its real objectives/learning_outcomes
// (modules table) and the title of its project, if one exists
// (module_assignments — the platform's actual "project per module"
// feature) so the AI can describe concrete outcomes and projects instead
// of just listing lesson titles.
async function getLessonsUpToStop(courseId, stoppedLessonId) {
  const covered = await getCoveredLessons(courseId, stoppedLessonId);
  if (!covered.length) return [];
  const moduleIds = [...new Set(covered.map((row) => row.module_id))];

  const [moduleDetailsRes, projectsRes] = await Promise.all([
    pool.query(`SELECT id, objectives, learning_outcomes FROM modules WHERE id = ANY($1::int[])`, [moduleIds]),
    pool.query(`SELECT module_id, title FROM module_assignments WHERE module_id = ANY($1::int[]) ORDER BY id ASC`, [moduleIds]),
  ]);
  const moduleDetailMap = new Map(moduleDetailsRes.rows.map((m) => [m.id, m]));
  const projectsByModule = new Map();
  projectsRes.rows.forEach((p) => {
    if (!projectsByModule.has(p.module_id)) projectsByModule.set(p.module_id, []);
    projectsByModule.get(p.module_id).push(p.title);
  });

  const byModule = [];
  for (const row of covered) {
    let group = byModule.find((g) => g.moduleId === row.module_id);
    if (!group) {
      const detail = moduleDetailMap.get(row.module_id) || {};
      group = {
        moduleId: row.module_id,
        moduleTitle: row.module_title,
        objectives: stripHtml(detail.objectives),
        learningOutcomes: stripHtml(detail.learning_outcomes),
        projects: projectsByModule.get(row.module_id) || [],
        lessons: [],
      };
      byModule.push(group);
    }
    group.lessons.push(row.lesson_title);
  }
  return byModule;
}

module.exports = {
  getClassroomCourses,
  getCourseCurriculumList,
  getSuggestedStopLessonId,
  getCoveredLessons,
  getLessonsUpToStop,
};
