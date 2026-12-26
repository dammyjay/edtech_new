// controllers/offlineController.js — "Save offline" for lessons.
//
// GET /student/offline/module/:moduleId packs one module for offline
// study on the student's device (public/js/offlineLessons.js stores it and
// public/offline.html shows it with no connection): every lesson's notes,
// slide-deck link, resources and — when the student can still take it —
// the quiz questions (never the answers; answers are graded by the normal
// POST /student/lessons/:id/quiz/submit once the device is back online).
//
// Access mirrors opening the lessons one by one: course access as in
// getModuleDetails, then per lesson the same classroom gates as
// viewLesson (unlocked for this student AND released to the class), and
// the same "notes are hidden while a quiz is in progress" rule.
const pool = require("../models/db");
const { studentHasCourseAccess } = require("../models/accessControl");
const { isCourseLocked } = require("../services/studentCourseAccessService");
const { findLockingTermId } = require("../services/termReactivationService");
const { isQuizDoneForLesson, hasStudentStartedQuiz } = require("../services/lessonCompletionService");
const classroomPacingService = require("../services/classroomPacingService");

const STAFF_ROLES = ["admin", "instructor", "teacher"];

function normalizeOptions(options) {
  if (Array.isArray(options)) return options;
  if (typeof options === "string" && options.trim()) return options.split(",").map((o) => o.trim());
  return [];
}

exports.getOfflineModule = async (req, res) => {
  try {
    const studentId = req.session?.student?.id || req.user?.id;
    const role = req.session?.user?.role;
    const isStaff = STAFF_ROLES.includes(role);
    const moduleId = parseInt(req.params.moduleId, 10);
    if (!moduleId) return res.status(400).json({ success: false, message: "Invalid module." });

    const modRes = await pool.query(
      `SELECT m.id, m.title, m.order_number, m.course_id, c.title AS course_title
       FROM modules m JOIN courses c ON c.id = m.course_id
       WHERE m.id = $1 AND m.archived_at IS NULL AND c.archived_at IS NULL`,
      [moduleId]
    );
    const mod = modRes.rows[0];
    if (!mod) return res.status(404).json({ success: false, message: "Module not found." });

    if (!isStaff && !(await studentHasCourseAccess(studentId, mod.course_id))) {
      return res.status(403).json({ success: false, message: "You don't have access to this module." });
    }

    const courseLocked = isStaff
      ? false
      : (await isCourseLocked(studentId, mod.course_id)) || !!(await findLockingTermId(studentId, mod.course_id));
    const classroomId = isStaff ? null : await classroomPacingService.getStudentClassroomId(studentId);

    const lessonsRes = await pool.query(
      `SELECT id, title, order_number, content, video_url, lesson_file_url, resources
       FROM lessons
       WHERE module_id = $1 AND archived_at IS NULL
       ORDER BY order_number NULLS LAST, id`,
      [moduleId]
    );

    const lessons = [];
    for (const l of lessonsRes.rows) {
      const base = { id: l.id, title: l.title, order_number: l.order_number };

      if (classroomId) {
        const unlocked = await pool.query(
          `SELECT 1 FROM unlocked_lessons WHERE student_id = $1 AND lesson_id = $2`,
          [studentId, l.id]
        );
        if (!unlocked.rows.length) {
          lessons.push({ ...base, available: false, lockedMessage: "Complete the previous lesson first." });
          continue;
        }
        if (!(await classroomPacingService.isLessonAvailableToClassroom(classroomId, l.id))) {
          lessons.push({ ...base, available: false, lockedMessage: "Your instructor hasn't made this lesson available yet." });
          continue;
        }
      }

      const quizDone = isStaff ? false : await isQuizDoneForLesson(l.id, studentId);
      const resourcesLocked = isStaff || quizDone ? false : await hasStudentStartedQuiz(l.id, studentId);

      const lesson = {
        ...base,
        available: true,
        resourcesLocked,
        content: resourcesLocked ? null : l.content,
        video_url: resourcesLocked ? null : l.video_url,
        lesson_file_url: resourcesLocked ? null : l.lesson_file_url,
        resources: resourcesLocked ? [] : l.resources || [],
        quiz: null,
      };

      const quizRes = await pool.query(`SELECT id FROM quizzes WHERE lesson_id = $1`, [l.id]);
      const quizId = quizRes.rows[0]?.id;
      if (quizId) {
        const sub = isStaff
          ? null
          : (
              await pool.query(
                `SELECT score, passed FROM quiz_submissions
                 WHERE quiz_id = $1 AND student_id = $2
                 ORDER BY created_at DESC LIMIT 1`,
                [quizId, studentId]
              )
            ).rows[0];
        if (sub) {
          // Already taken: the summary only. Retakes cost coins, so they
          // stay an online action.
          lesson.quiz = { status: "submitted", score: sub.score, passed: sub.passed };
        } else if (courseLocked) {
          lesson.quiz = { status: "locked", message: "This course is view-only now — quizzes can't be taken." };
        } else {
          const qRes = await pool.query(
            `SELECT id, question, question_type, options, question_image_url, option_images
             FROM quiz_questions WHERE quiz_id = $1 ORDER BY id ASC`,
            [quizId]
          );
          if (qRes.rows.length) {
            lesson.quiz = {
              status: "open",
              // Named fields only — never spread the row, so a correct
              // answer can't reach the device even if the query changes.
              questions: qRes.rows.map((q) => ({
                id: q.id,
                question: q.question,
                question_type: q.question_type,
                options: normalizeOptions(q.options),
                question_image_url: q.question_image_url,
                option_images: q.option_images,
              })),
            };
          }
        }
      }
      lessons.push(lesson);
    }

    res.json({
      success: true,
      // Who saved it — on a shared school computer, answers taken offline
      // must only ever be sent under this same student's login.
      owner: { id: studentId, name: req.session?.user?.fullname || null },
      module: { id: mod.id, title: mod.title, order_number: mod.order_number, course_id: mod.course_id, course_title: mod.course_title },
      lessons,
      savedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error("getOfflineModule error:", err);
    res.status(500).json({ success: false, message: "Couldn't prepare this module for offline use." });
  }
};

// GET /student/offline/token — the session's CSRF token for the static
// offline page (public/offline.html has no server-rendered <meta> tag), so
// it can send quiz answers saved offline once the device is back online.
exports.getSyncToken = (req, res) => {
  res.json({ success: true, token: res.locals.csrfToken || null, userId: req.session?.student?.id || req.user?.id || null });
};
