// controllers/schoolAdminController.js
const pool = require("../models/db");
const { logActivityForUser } = require("../utils/activityLogger");
const csv = require("csv-parser");
const fs = require("fs");
const bcrypt = require("bcrypt");
const generatePdf = require("../utils/generatePdf");
const ExcelJS = require("exceljs");
const axios = require("axios");
const getAnnouncements = require("../utils/getAnnouncements");
const { listReportsForSchool, getReportById } = require("../services/classTermReportStore");
const { computeClassroomTermAnalytics, buildClassroomAnalyticsPdfHtml } = require("../services/classroomTermAnalyticsService");
const { getLockedStudentsForRoster } = require("../services/termReactivationService");
const { notifyUser, DASHBOARD_URL_BY_ROLE } = require("../utils/notify");
const { getQuoteDocumentPdf } = require("../services/quoteDocumentService");
const portfolioService = require("../services/portfolioService");
const { getStudentStreak } = require("../services/streakService");
const { getLevelForXp } = require("../utils/xpLevels");
const { calculateQuoteTotal } = require("../services/quoteCalcService");
const { getLessonTasksForSchool } = require("../services/lessonTaskService");
const archiveService = require("../services/archiveService");
const schoolEventNotifier = require("../services/schoolEventNotifier");
const generateDefaultPassword = require("../utils/generateDefaultPassword");

// Resolves which term the school admin currently has the whole-panel
// term filter set to — mirrors the req.session.activeSchoolId pattern
// already used elsewhere (instructorController.js, adminController.js):
// an explicit ?term_id= query param wins and is persisted to session,
// otherwise whatever's already in session, otherwise the school's
// active term (also persisted, so it's only resolved once). Returns
// null for "All Terms" — an explicit, keepable state, not just "nothing
// chosen yet" — which every term-scoped query below treats as "don't
// filter, show everything" so this feature is purely additive.
//
// Keyed by schoolId (req.session.selectedTermIdBySchool[schoolId]), not
// one flat req.session.selectedTermId — a single session can now visit
// more than one school's dashboard (a Platform Admin "acting as" a
// school's own admin, see middlewares/auth.js's requireSchoolAdmin) — so a
// flat value let a term picked while managing School A silently keep
// filtering School B's dashboard down to zero once the admin switched —
// surfacing as "0 students / 0 teachers" even on a school with real
// enrolled students, simply because that stale term_id matched nothing
// there. A real school_admin only ever has one school, so this is a
// no-op for them; it only matters once one session can see several.
async function resolveSelectedTermId(req, schoolId) {
  if (!req.session.selectedTermIdBySchool) req.session.selectedTermIdBySchool = {};
  const bySchool = req.session.selectedTermIdBySchool;

  if (req.query.term_id !== undefined) {
    bySchool[schoolId] = req.query.term_id || null;
  }
  if (bySchool[schoolId] === undefined) {
    const activeTermRes = await pool.query(
      "SELECT id FROM academic_terms WHERE school_id = $1 AND is_active = true AND archived_at IS NULL LIMIT 1",
      [schoolId]
    );
    bySchool[schoolId] = activeTermRes.rows[0]?.id || null;
  }
  return bySchool[schoolId];
}

// GET /school-admin/select-term?term_id=<id|''> — the global term
// selector's onchange handler (views/school-admin/dashboard.ejs) calls
// this, then reloads whichever section is currently open.
exports.selectTerm = async (req, res) => {
  if (!req.session.selectedTermIdBySchool) req.session.selectedTermIdBySchool = {};
  req.session.selectedTermIdBySchool[req.schoolId] = req.query.term_id || null;
  res.json({ success: true, selectedTermId: req.session.selectedTermIdBySchool[req.schoolId] });
};

exports.getDashboard = async (req, res) => {
  const announcements = await getAnnouncements("dashboard");

  // Resolved by requireSchoolAdmin (routes/schoolAdmin.js's router-wide
  // gate), not re-queried here — this is also what makes "acting as
  // school admin" (a platform admin temporarily managing a school) work,
  // since req.schoolId covers that case; a fresh
  // `created_by = req.session.user.id` lookup here would not.
  const schoolDbId = req.schoolId;
  const schoolName = req.schoolName;

  // Whole-panel term filter — see resolveSelectedTermId above.
  const selectedTermId = await resolveSelectedTermId(req, schoolDbId);
  const termsRes = await pool.query(
    `SELECT id AS term_id, name AS term_name FROM academic_terms WHERE school_id = $1 AND archived_at IS NULL ORDER BY created_at DESC`,
    [schoolDbId]
  );
  const terms = termsRes.rows;

  // Company info
  const infoResult = await pool.query(
    "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
  );
  const info = infoResult.rows[0] || {};
  const profilePic = req.session.user?.profile_picture || null;

  // Pending teachers/students — school-wide, deliberately not term-scoped
  // (an approval queue is an onboarding concern, not "which term").
  const pendingUsers = await pool.query(
    `SELECT u.id, u.fullname, u.email, us.role_in_school, us.joined_at
     FROM users2 u
     JOIN user_school us ON u.id = us.user_id
     WHERE us.school_id = $1 AND us.approved = false`,
    [schoolDbId]
  );

  // Latest proactive AI insight (cron/schoolInsightsWeeklyJob.js) — looked
  // up by the school's REAL admin (schools.created_by), not
  // req.session.user.id, so this still shows correctly when a platform
  // admin is "acting as" this school's admin (see middlewares/auth.js's
  // requireSchoolAdmin).
  const weeklyInsightRes = await pool.query(
    `SELECT n.title, n.message, n.created_at
     FROM notifications n
     JOIN schools s ON s.created_by = n.user_id
     WHERE s.id = $1 AND n.type = 'school_weekly_insight'
     ORDER BY n.created_at DESC LIMIT 1`,
    [schoolDbId]
  );
  const weeklyInsight = weeklyInsightRes.rows[0] || null;

  // Classrooms — student_count reflects the selected term's actual
  // enrollment (student_term_enrollments, a historical per-term
  // snapshot) rather than today's live user_school.classroom_id when a
  // term is selected, since "how many were in this class in term X" and
  // "how many are in it right now" can genuinely differ.
  const classrooms = await pool.query(
    selectedTermId
      ? `SELECT c.id, c.name, c.arcade_enabled,
           COALESCE(STRING_AGG(DISTINCT u.fullname, ', '), 'Unassigned') AS teacher_names,
           COALESCE(ARRAY_AGG(DISTINCT u.id) FILTER (WHERE u.id IS NOT NULL), '{}') AS teacher_ids,
           (SELECT COUNT(*) FROM student_term_enrollments ste WHERE ste.classroom_id = c.id AND ste.term_id = $2) AS student_count
         FROM classrooms c
         LEFT JOIN classroom_teachers ct ON c.id = ct.classroom_id
         LEFT JOIN users2 u ON u.id = ct.teacher_id
         WHERE c.school_id = $1 AND c.archived_at IS NULL
         GROUP BY c.id, c.name, c.arcade_enabled;`
      : `SELECT c.id, c.name, c.arcade_enabled,
           COALESCE(STRING_AGG(DISTINCT u.fullname, ', '), 'Unassigned') AS teacher_names,
           COALESCE(ARRAY_AGG(DISTINCT u.id) FILTER (WHERE u.id IS NOT NULL), '{}') AS teacher_ids,
           (SELECT COUNT(*)
              FROM user_school us2
             WHERE us2.classroom_id = c.id
               AND us2.role_in_school = 'student'
               AND us2.approved = true) AS student_count
         FROM classrooms c
         LEFT JOIN classroom_teachers ct ON c.id = ct.classroom_id
         LEFT JOIN users2 u ON u.id = ct.teacher_id
         WHERE c.school_id = $1 AND c.archived_at IS NULL
         GROUP BY c.id, c.name, c.arcade_enabled;`,
    selectedTermId ? [schoolDbId, selectedTermId] : [schoolDbId]
  );

  // Teachers
  const teachers = await pool.query(
    `SELECT u.id, u.fullname, u.email, us.role_in_school, us.joined_at
     FROM users2 u
     JOIN user_school us ON u.id = us.user_id
     WHERE us.school_id = $1 AND us.role_in_school = 'teacher' AND us.approved = true
       AND u.archived_at IS NULL`,
    [schoolDbId]
  );

  // Students — when a term is selected, only students actually enrolled
  // that term show up (via student_term_enrollments), and the classroom
  // shown is that term's classroom, not wherever they sit today.
  const students = await pool.query(
    selectedTermId
      ? `SELECT u.id, u.fullname, u.email, u.gender, us.joined_at,
                COALESCE(c.name, 'Not assigned') AS classroom_name
         FROM users2 u
         JOIN user_school us ON u.id = us.user_id
         JOIN student_term_enrollments ste ON ste.student_id = u.id AND ste.term_id = $2
         LEFT JOIN classrooms c ON ste.classroom_id = c.id
         WHERE us.school_id = $1 AND us.role_in_school = 'student' AND us.approved = true
           AND u.archived_at IS NULL
         ORDER BY u.fullname`
      : `SELECT u.id, u.fullname, u.email, u.gender, us.joined_at,
                COALESCE(c.name, 'Not assigned') AS classroom_name
        FROM users2 u
        JOIN user_school us ON u.id = us.user_id
        LEFT JOIN classrooms c ON us.classroom_id = c.id
        WHERE us.school_id = $1 AND us.role_in_school = 'student' AND us.approved = true
          AND u.archived_at IS NULL
        ORDER BY u.fullname`,
    selectedTermId ? [schoolDbId, selectedTermId] : [schoolDbId]
  );

  // ✅ Recent activities (limit 10 for dashboard)
  const recentActivities = await pool.query(
    `SELECT a.id, a.action, a.details, a.role, a.scope, a.created_at, u.fullname
     FROM activities a
     LEFT JOIN users2 u ON a.user_id = u.id
     WHERE a.school_id = $1 OR a.scope = 'global'
     ORDER BY a.created_at DESC
     LIMIT 10`,
    [schoolDbId]
  );

  // Student Engagement
  const studentEngagement = await pool.query(
    `SELECT 
    u.id,
    u.fullname,
    u.email,
    COUNT(DISTINCT l.id) AS total_lessons,  -- all lessons available in their classrooms
    COUNT(DISTINCT ulp.lesson_id) FILTER (WHERE ulp.completed_at IS NOT NULL) AS lessons_completed,
    COUNT(DISTINCT a.id) AS activities_logged,
    COALESCE(
      ROUND(
        (COUNT(DISTINCT ulp.lesson_id) FILTER (WHERE ulp.completed_at IS NOT NULL)::numeric /
         NULLIF(COUNT(DISTINCT l.id), 0)) * 100
      , 1),
      0
    ) AS engagement_rate
FROM users2 u
JOIN user_school us 
    ON u.id = us.user_id
JOIN classrooms c 
    ON us.classroom_id = c.id
JOIN classroom_courses cc 
    ON c.id = cc.classroom_id
JOIN courses cr 
    ON cc.course_id = cr.id
JOIN modules m 
    ON cr.id = m.course_id
JOIN lessons l 
    ON m.id = l.module_id
LEFT JOIN user_lesson_progress ulp 
    ON ulp.user_id = u.id AND ulp.lesson_id = l.id
LEFT JOIN activities a 
    ON a.user_id = u.id
WHERE us.school_id = $1
  AND us.role_in_school = 'student'
  AND us.approved = true
  AND u.archived_at IS NULL
GROUP BY u.id, u.fullname, u.email
ORDER BY engagement_rate DESC;

`,
    [schoolDbId]
  );

  // Teacher Performance
  const teacherPerformance = await pool.query(
    `WITH student_engagement AS (
    SELECT 
      u.id AS student_id,             -- ✅ use users2.id instead of user_school.id
      ct.teacher_id,
      COUNT(DISTINCT ulp.lesson_id) FILTER (WHERE ulp.completed_at IS NOT NULL) AS lessons_completed,
      COUNT(DISTINCT l.id) AS total_lessons
    FROM classroom_teachers ct
    JOIN user_school us2 
      ON ct.classroom_id = us2.classroom_id
     AND us2.role_in_school = 'student'
     AND us2.approved = true
    JOIN users2 u
      ON us2.user_id = u.id AND u.archived_at IS NULL          -- ✅ proper student link
    LEFT JOIN classroom_courses cc
      ON ct.classroom_id = cc.classroom_id
    LEFT JOIN courses cr 
      ON cc.course_id = cr.id
    LEFT JOIN modules m 
      ON cr.id = m.course_id
    LEFT JOIN lessons l 
      ON m.id = l.module_id
    LEFT JOIN user_lesson_progress ulp 
      ON ulp.user_id = u.id AND ulp.lesson_id = l.id
    GROUP BY u.id, ct.teacher_id
  )
  SELECT 
    t.id,
    t.fullname,
    t.email,
    COUNT(DISTINCT ct.classroom_id) AS classrooms_assigned,
    COUNT(DISTINCT s.id) AS total_students,
    ROUND(
      COALESCE(AVG(
        CASE WHEN se.total_lessons > 0 
             THEN (se.lessons_completed::numeric / se.total_lessons) * 100
             ELSE 0
        END
      ), 0), 1
    ) AS avg_engagement
  FROM users2 t
  JOIN user_school us 
    ON t.id = us.user_id
  LEFT JOIN classroom_teachers ct 
    ON t.id = ct.teacher_id
  LEFT JOIN user_school s 
    ON ct.classroom_id = s.classroom_id 
   AND s.role_in_school = 'student'
   AND s.approved = true
  LEFT JOIN student_engagement se 
    ON se.teacher_id = t.id AND se.student_id = s.id
  WHERE us.school_id = $1
    AND us.role_in_school = 'teacher'
    AND us.approved = true
    AND t.archived_at IS NULL
  GROUP BY t.id, t.fullname, t.email
  ORDER BY total_students DESC;

`,
    [schoolDbId]
  );

  res.render("school-admin/dashboard", {
    schoolAdmin: req.session.user,
    school: { id: schoolDbId, name: schoolName, terms },
    selectedTermId,
    pendingUsers: pendingUsers.rows,
    classrooms: classrooms.rows,
    teachers: teachers.rows,
    students: students.rows,
    weeklyInsight,
    recentActivities: recentActivities.rows, // ✅ pass it
    teacherPerformance: teacherPerformance.rows, // ✅ add this
    studentEngagement: studentEngagement.rows, // ✅ add this
    info,
    profilePic,
    announcements,
    users: req.session.user,
  });
};

exports.loadSection = async (req, res) => {
  const section = req.params.section;

  // Resolved once by requireSchoolAdmin (routes/schoolAdmin.js's
  // router-wide gate) rather than re-queried here — this also makes the
  // "acting as school admin" view (a platform admin temporarily managing
  // a school) work, since req.schoolId covers that case too; a fresh
  // `created_by = req.session.user.id` lookup here would not.
  const schoolId = req.schoolId;
  const schoolName = req.schoolName;

  // Whole-panel term filter — see resolveSelectedTermId above. Resolved
  // once here so every section branch below can read it.
  const termId = await resolveSelectedTermId(req, schoolId);

  if (section === "teachers") {
    const teachers = await pool.query(
      `SELECT u.id, u.fullname, u.email, us.joined_at
       FROM users2 u
       JOIN user_school us ON u.id = us.user_id
       WHERE us.school_id = $1 AND us.role_in_school = 'teacher' AND us.approved = true
         AND u.archived_at IS NULL`,
      [schoolId]
    );
    return res.render("partials/teachers", { teachers: teachers.rows });
  }

  // Narrative class reports instructors write in CKEditor
  // (classroom_reports — see controllers/instructorController.js). A
  // read-only oversight list for the school admin: instructors are
  // invisible to every other school-admin query in this file (they
  // relate to schools only via classroom_instructors, never
  // user_school/role_in_school, which has no 'instructor' value at
  // all), so this joins classroom_reports -> classrooms ->
  // classroom_reports.instructor_id -> users2 directly rather than
  // going through any of the teacher-oriented queries above.
  if (section === "classroom-reports") {
    const [reports, finalReports] = await Promise.all([
      pool.query(
        `SELECT cr.id, cr.title, cr.content, cr.report_date, cr.created_at,
                c.name AS classroom_name, t.name AS term_name,
                u.fullname AS instructor_name
         FROM classroom_reports cr
         JOIN classrooms c ON c.id = cr.classroom_id
         JOIN users2 u ON u.id = cr.instructor_id
         LEFT JOIN academic_terms t ON t.id = cr.term_id
         WHERE cr.school_id = $1
           AND ($2::int IS NULL OR cr.term_id = $2)
         ORDER BY cr.report_date DESC, cr.created_at DESC`,
        [schoolId, termId]
      ),
      // AI-synthesized Final Report (classroom_final_reports — see
      // controllers/instructorController.js's generateFinalReport/
      // saveFinalReport) — one per classroom+term, shown as its own
      // distinctly-labeled list above the raw history below.
      pool.query(
        `SELECT fr.id, fr.summary_html, fr.challenges_html, fr.suggestions_html, fr.final_comments_html, fr.updated_at,
                c.name AS classroom_name, t.name AS term_name
         FROM classroom_final_reports fr
         JOIN classrooms c ON c.id = fr.classroom_id
         JOIN academic_terms t ON t.id = fr.term_id
         WHERE fr.school_id = $1
           AND ($2::int IS NULL OR fr.term_id = $2)
         ORDER BY fr.updated_at DESC`,
        [schoolId, termId]
      ),
    ]);
    return res.render("school-admin/classroomReports", {
      reports: reports.rows,
      finalReports: finalReports.rows,
      schoolName,
    });
  }

  if (section === "students") {

    // is_active is selected (not filtered on) here — the school admin
    // should still see a graduated/inactive student in their own list,
    // just marked with a status badge (partials/students.ejs); the
    // classroom-assignment picker below is where inactive students are
    // actually excluded.
    //
    // When the global term filter (termId) is set, only students
    // actually enrolled that term show up (via student_term_enrollments,
    // the historical per-term snapshot), and the classroom shown is that
    // term's classroom rather than wherever they sit today.
    const students = await pool.query(
      termId
        ? `SELECT u.id, u.fullname, u.email, u.gender, us.joined_at, us.is_active,
                  u.pin, u.classroom_login_enabled,
                  COALESCE(c.name, 'Not assigned') AS classroom_name
           FROM users2 u
           JOIN user_school us ON u.id = us.user_id
           JOIN student_term_enrollments ste ON ste.student_id = u.id AND ste.term_id = $2
           LEFT JOIN classrooms c ON ste.classroom_id = c.id
           WHERE us.school_id = $1
             AND us.role_in_school = 'student'
             AND us.approved = true
             AND u.archived_at IS NULL
           ORDER BY u.fullname`
        : `SELECT u.id, u.fullname, u.email, u.gender, us.joined_at, us.is_active,
                  u.pin, u.classroom_login_enabled,
                  COALESCE(c.name, 'Not assigned') AS classroom_name
          FROM users2 u
          JOIN user_school us ON u.id = us.user_id
          LEFT JOIN classrooms c ON us.classroom_id = c.id
          WHERE us.school_id = $1
            AND us.role_in_school = 'student'
            AND us.approved = true
            AND u.archived_at IS NULL
          ORDER BY u.fullname`,
      termId ? [schoolId, termId] : [schoolId]
    );

    // ✅ ADD THIS: fetch classrooms
    const classrooms = await pool.query(
      `SELECT c.id, c.name,
              COALESCE(STRING_AGG(u.fullname, ', '), 'Unassigned') AS teacher_names
      FROM classrooms c
      LEFT JOIN classroom_teachers ct ON c.id = ct.classroom_id
      LEFT JOIN users2 u ON u.id = ct.teacher_id
      WHERE c.school_id = $1 AND c.archived_at IS NULL
      GROUP BY c.id, c.name
      ORDER BY c.name`,
      [schoolId]
    );

    return res.render("partials/students", {
      students: students.rows,
      classrooms: classrooms.rows   // ✅ FIXED
    });
  }

  if (section === "classrooms") {
    // student_count reflects the selected term's actual enrollment
    // (student_term_enrollments) rather than today's live assignment
    // when a term is selected — see resolveSelectedTermId above.
    const classrooms = await pool.query(
      termId
        ? `SELECT c.id, c.name, c.arcade_enabled,
             COALESCE(STRING_AGG(DISTINCT u.fullname, ', '), 'Unassigned') AS teacher_names,
             COALESCE(ARRAY_AGG(DISTINCT u.id) FILTER (WHERE u.id IS NOT NULL), '{}') AS teacher_ids,
             (SELECT COUNT(*) FROM student_term_enrollments ste WHERE ste.classroom_id = c.id AND ste.term_id = $2) AS student_count
           FROM classrooms c
           LEFT JOIN classroom_teachers ct ON c.id = ct.classroom_id
           LEFT JOIN users2 u ON u.id = ct.teacher_id
           WHERE c.school_id = $1 AND c.archived_at IS NULL
           GROUP BY c.id, c.name, c.arcade_enabled;`
        : `SELECT c.id, c.name, c.arcade_enabled,
             COALESCE(STRING_AGG(DISTINCT u.fullname, ', '), 'Unassigned') AS teacher_names,
             COALESCE(ARRAY_AGG(DISTINCT u.id) FILTER (WHERE u.id IS NOT NULL), '{}') AS teacher_ids,
             (SELECT COUNT(*)
                FROM user_school us2
               WHERE us2.classroom_id = c.id
                 AND us2.role_in_school = 'student'
                 AND us2.approved = true) AS student_count
           FROM classrooms c
           LEFT JOIN classroom_teachers ct ON c.id = ct.classroom_id
           LEFT JOIN users2 u ON u.id = ct.teacher_id
           WHERE c.school_id = $1 AND c.archived_at IS NULL
           GROUP BY c.id, c.name, c.arcade_enabled;`,
      termId ? [schoolId, termId] : [schoolId]
    );

    // Feeds the classroom-assignment picker below — always based on the
    // LIVE roster (assigning a student to a classroom is a current
    // action, never a historical one), independent of the term filter.
    // Inactive/graduated students are excluded here (unlike the main
    // students list above, which shows everyone with a status badge for
    // visibility).
    const availableStudents = await pool.query(
      `SELECT u.id, u.fullname, u.email
       FROM users2 u
       JOIN user_school us ON u.id = us.user_id
       WHERE us.school_id = $1
         AND us.role_in_school = 'student'
         AND us.approved = true
         AND us.is_active = true
         AND u.archived_at IS NULL`,
      [schoolId]
    );

    for (let c of classrooms.rows) {
      // DISPLAY roster — term-scoped when a term is selected.
      const studentRows = await pool.query(
        termId
          ? `SELECT u.id, u.fullname, u.email, ste.enrolled_at AS joined_at
             FROM users2 u
             JOIN student_term_enrollments ste ON ste.student_id = u.id AND ste.term_id = $1 AND ste.classroom_id = $2
             WHERE u.archived_at IS NULL`
          : `SELECT u.id, u.fullname, u.email, us.joined_at
             FROM users2 u
             JOIN user_school us ON u.id = us.user_id
             WHERE us.school_id = $1 AND us.classroom_id = $2
               AND us.role_in_school = 'student' AND us.approved = true
               AND u.archived_at IS NULL`,
        termId ? [termId, c.id] : [schoolId, c.id]
      );
      c.students = studentRows.rows;

      // "Available to add" always excludes whoever's LIVE-assigned here
      // right now, regardless of what the term view above is showing.
      const liveRosterRes = await pool.query(
        `SELECT user_id FROM user_school WHERE school_id = $1 AND classroom_id = $2 AND role_in_school = 'student' AND approved = true`,
        [schoolId, c.id]
      );
      const liveRosterIds = new Set(liveRosterRes.rows.map((r) => r.user_id));
      c.availableStudents = availableStudents.rows.filter((stu) => !liveRosterIds.has(stu.id));
    }

    const openClassroom = req.query.openClassroom || null;
    return res.render("partials/classrooms", {
      classrooms: classrooms.rows,
      openClassroom,
      selectedTermId: termId,
    });
  }

  if (section === "approvals") {
    const pendingUsers = await pool.query(
      `SELECT u.id, u.fullname, u.email, us.role_in_school, us.joined_at
       FROM users2 u
       JOIN user_school us ON u.id = us.user_id
       WHERE us.school_id = $1 AND us.approved = false`,
      [schoolId]
    );
    return res.render("partials/approvals", {
      pendingUsers: pendingUsers.rows,
    });
  }

  // === Quotes ===
  // The `quotes` table no longer has `requested_students`/`price_quote`
  // columns (this used to query a flat "request a quote" model) — it's
  // now term-linked: one quote per academic_terms row, auto-created by
  // createTerm() with a price_per_student, with totals/balance computed
  // live. This was silently 500ing on every load until fixed.
  if (section === "quotes") {
    const quotes = await pool.query(
      `
      SELECT
        q.id,
        t.name AS term_name,
        q.price_per_student,
        q.status,
        t.start_date,
        t.end_date
      FROM quotes q
      JOIN academic_terms t ON t.id = q.term_id
      WHERE q.school_id = $1 AND q.archived_at IS NULL
      ORDER BY t.start_date DESC
      `,
      [schoolId]
    );

    // Live total (tuition + add-ons − discount), via the same shared
    // calculator admin's own school-details page and the invoice/receipt
    // use (services/quoteCalcService.js) — this used to be a tuition-only
    // recompute here that silently dropped any add-on/discount.
    const paidRes = await pool.query(
      `SELECT quote_id, COALESCE(SUM(amount), 0) AS total_paid FROM school_payments GROUP BY quote_id`
    );
    const paidByQuote = {};
    paidRes.rows.forEach((r) => { paidByQuote[r.quote_id] = Number(r.total_paid); });

    const enrichedQuotes = await Promise.all(
      quotes.rows.map(async (q) => {
        const calc = await calculateQuoteTotal(q.id);
        const totalPaid = paidByQuote[q.id] || 0;
        return {
          ...q,
          total_students: calc ? calc.totalStudents : 0,
          total_amount: calc ? calc.totalAmount : 0,
          total_paid: totalPaid,
          balance: calc ? calc.totalAmount - totalPaid : 0,
          addon_names: calc ? calc.addons.map((a) => a.plan_name).filter(Boolean) : [],
          addon_labels: calc ? calc.addons.map((a) => a.label).filter(Boolean) : [],
          discount_amount: calc?.discountAmount || 0,
          discount_type: calc?.discountType || "none",
          discount_reason: calc?.discountReason || "",
        };
      })
    );

    return res.render("partials/quotes", { quotes: enrichedQuotes });
  }

  // === Payments (with adjustments) ===
  // school_payments has no status/start_date/end_date/student_limit
  // columns (this used to query a different shape) — it's just a log of
  // amounts paid against a quote (school_id, quote_id, amount,
  // payment_date). This was silently 500ing on every load until fixed.
  if (section === "payments") {
    const payments = await pool.query(
      `SELECT sp.id,
            sp.amount AS base_amount,
            COALESCE(SUM(adj.extra_amount), 0) AS adjustments_total,
            (sp.amount + COALESCE(SUM(adj.extra_amount), 0)) AS total_amount,
            t.name AS term_name,
            q.status AS quote_status,
            sp.payment_date,
            sp.created_at
     FROM school_payments sp
     LEFT JOIN school_payment_adjustments adj
       ON sp.id = adj.school_payment_id AND adj.status = 'paid'
     LEFT JOIN quotes q ON q.id = sp.quote_id
     LEFT JOIN academic_terms t ON t.id = q.term_id
     WHERE sp.school_id = $1
     GROUP BY sp.id, t.name, q.status
     ORDER BY sp.created_at DESC`,
      [schoolId]
    );

    return res.render("partials/payments", { payments: payments.rows });
  }

  if (section === "classroom-courses") {
    const classrooms = await pool.query(
      "SELECT id, name FROM classrooms WHERE school_id=$1 AND archived_at IS NULL",
      [schoolId]
    );

    // Only courses authorized for the selected term (or general/term-less
    // authorizations, term_id IS NULL) — falls back to the school's
    // currently active term when no term is selected (global filter unset
    // or explicitly "All Terms"), matching the section's original
    // behavior. See exports.getClassroomCourses (same fix, duplicated
    // here because this is the actual live code path: routes/schoolAdmin.js
    // registers "/section/:section" (this function) BEFORE the more
    // specific "/section/classroom-courses" route, so that one never
    // actually gets hit and getClassroomCourses is dead code. TODO: consolidate.
    let activeTermId = termId;
    if (!activeTermId) {
      const activeTermRes = await pool.query(
        "SELECT id FROM academic_terms WHERE school_id = $1 AND is_active = true AND archived_at IS NULL LIMIT 1",
        [schoolId]
      );
      activeTermId = activeTermRes.rows[0]?.id || null;
    }

    const courses = await pool.query(
      `SELECT c.id, c.title,
              STRING_AGG(COALESCE(at.name, 'General'), ', ' ORDER BY sc.term_id NULLS FIRST) AS term_label
       FROM courses c
       INNER JOIN school_courses sc ON c.id = sc.course_id
       LEFT JOIN academic_terms at ON at.id = sc.term_id
       WHERE sc.school_id = $1
         AND (sc.term_id IS NULL OR sc.term_id = $2)
         AND c.archived_at IS NULL
       GROUP BY c.id, c.title
       ORDER BY c.title`,
      [schoolId, activeTermId]
    );

    const classroomCourses = await pool.query(
      `SELECT cc.id, c.name AS classroom, cr.title AS course
     FROM classroom_courses cc
     JOIN classrooms c ON cc.classroom_id = c.id
     JOIN courses cr ON cc.course_id = cr.id
     WHERE c.school_id=$1`,
      [schoolId]
    );

    return res.render("partials/classroom-courses", {
      classrooms: classrooms.rows,
      courses: courses.rows,
      classroomCourses: classroomCourses.rows,
    });
  }

  if (section === "overview") {
    const pendingUsers = await pool.query(
      `SELECT u.id, u.fullname, u.email, us.role_in_school, us.joined_at, u.profile_picture
       FROM users2 u
       JOIN user_school us ON u.id = us.user_id
       WHERE us.school_id = $1 AND us.approved = false`,
      [schoolId]
    );

    const weeklyInsightRes = await pool.query(
      `SELECT n.title, n.message, n.created_at
       FROM notifications n
       JOIN schools s ON s.created_by = n.user_id
       WHERE s.id = $1 AND n.type = 'school_weekly_insight'
       ORDER BY n.created_at DESC LIMIT 1`,
      [schoolId]
    );
    const weeklyInsight = weeklyInsightRes.rows[0] || null;

    const classrooms = await pool.query(
      termId
        ? `SELECT c.id, c.name, c.arcade_enabled,
             COALESCE(STRING_AGG(DISTINCT u.fullname, ', '), 'Unassigned') AS teacher_names,
             COALESCE(ARRAY_AGG(DISTINCT u.id) FILTER (WHERE u.id IS NOT NULL), '{}') AS teacher_ids,
             (SELECT COUNT(*) FROM student_term_enrollments ste WHERE ste.classroom_id = c.id AND ste.term_id = $2) AS student_count
           FROM classrooms c
           LEFT JOIN classroom_teachers ct ON c.id = ct.classroom_id
           LEFT JOIN users2 u ON u.id = ct.teacher_id
           WHERE c.school_id = $1 AND c.archived_at IS NULL
           GROUP BY c.id, c.name, c.arcade_enabled;`
        : `SELECT c.id, c.name, c.arcade_enabled,
             COALESCE(STRING_AGG(DISTINCT u.fullname, ', '), 'Unassigned') AS teacher_names,
             COALESCE(ARRAY_AGG(DISTINCT u.id) FILTER (WHERE u.id IS NOT NULL), '{}') AS teacher_ids,
             (SELECT COUNT(*)
                FROM user_school us2
               WHERE us2.classroom_id = c.id
                 AND us2.role_in_school = 'student'
                 AND us2.approved = true) AS student_count
           FROM classrooms c
           LEFT JOIN classroom_teachers ct ON c.id = ct.classroom_id
           LEFT JOIN users2 u ON u.id = ct.teacher_id
           WHERE c.school_id = $1 AND c.archived_at IS NULL
           GROUP BY c.id, c.name, c.arcade_enabled;`,
      termId ? [schoolId, termId] : [schoolId]
    );

    const teachers = await pool.query(
      `SELECT u.id, u.fullname, u.email, us.joined_at
       FROM users2 u
       JOIN user_school us ON u.id = us.user_id
       WHERE us.school_id = $1 AND us.role_in_school = 'teacher' AND us.approved = true
         AND u.archived_at IS NULL`,
      [schoolId]
    );

    // Term-scoped when a term is selected — matches the getDashboard/
    // loadSection "students" branch's use of student_term_enrollments.
    const students = await pool.query(
      termId
        ? `SELECT u.id, u.fullname, u.email, us.joined_at
           FROM users2 u
           JOIN user_school us ON u.id = us.user_id
           JOIN student_term_enrollments ste ON ste.student_id = u.id AND ste.term_id = $2
           WHERE us.school_id = $1 AND us.role_in_school = 'student' AND us.approved = true
             AND u.archived_at IS NULL`
        : `SELECT u.id, u.fullname, u.email, us.joined_at
           FROM users2 u
           JOIN user_school us ON u.id = us.user_id
           WHERE us.school_id = $1 AND us.role_in_school = 'student' AND us.approved = true
             AND u.archived_at IS NULL`,
      termId ? [schoolId, termId] : [schoolId]
    );

    // ✅ Recent activities
    const recentActivities = await pool.query(
      `SELECT a.id, a.action, a.details, a.role, a.scope, a.created_at, u.fullname
     FROM activities a
     LEFT JOIN users2 u ON a.user_id = u.id
     WHERE a.school_id = $1 OR a.scope = 'global'
     ORDER BY a.created_at DESC
     LIMIT 10`,
      [schoolId]
    );

    // Student Engagement
    const studentEngagement = await pool.query(
      `SELECT 
    u.id,
    u.fullname,
    u.email,
    COUNT(DISTINCT l.id) AS total_lessons,  -- all lessons available in their classrooms
    COUNT(DISTINCT ulp.lesson_id) FILTER (WHERE ulp.completed_at IS NOT NULL) AS lessons_completed,
    COUNT(DISTINCT a.id) AS activities_logged,
    COALESCE(
      ROUND(
        (COUNT(DISTINCT ulp.lesson_id) FILTER (WHERE ulp.completed_at IS NOT NULL)::numeric /
         NULLIF(COUNT(DISTINCT l.id), 0)) * 100
      , 1),
      0
    ) AS engagement_rate
FROM users2 u
JOIN user_school us 
    ON u.id = us.user_id
JOIN classrooms c 
    ON us.classroom_id = c.id
JOIN classroom_courses cc 
    ON c.id = cc.classroom_id
JOIN courses cr 
    ON cc.course_id = cr.id
JOIN modules m 
    ON cr.id = m.course_id
JOIN lessons l 
    ON m.id = l.module_id
LEFT JOIN user_lesson_progress ulp 
    ON ulp.user_id = u.id AND ulp.lesson_id = l.id
LEFT JOIN activities a 
    ON a.user_id = u.id
WHERE us.school_id = $1
  AND us.role_in_school = 'student'
  AND us.approved = true
  AND u.archived_at IS NULL
GROUP BY u.id, u.fullname, u.email
ORDER BY engagement_rate DESC;

`,
      [schoolId]
    );
    // Teacher Performance
    const teacherPerformance = await pool.query(
      `WITH student_engagement AS (
          SELECT 
            u.id AS student_id,             -- ✅ use users2.id instead of user_school.id
            ct.teacher_id,
            COUNT(DISTINCT ulp.lesson_id) FILTER (WHERE ulp.completed_at IS NOT NULL) AS lessons_completed,
            COUNT(DISTINCT l.id) AS total_lessons
          FROM classroom_teachers ct
          JOIN user_school us2 
            ON ct.classroom_id = us2.classroom_id
          AND us2.role_in_school = 'student'
          AND us2.approved = true
          JOIN users2 u
            ON us2.user_id = u.id AND u.archived_at IS NULL          -- ✅ proper student link
          LEFT JOIN classroom_courses cc 
            ON ct.classroom_id = cc.classroom_id
          LEFT JOIN courses cr 
            ON cc.course_id = cr.id
          LEFT JOIN modules m 
            ON cr.id = m.course_id
          LEFT JOIN lessons l 
            ON m.id = l.module_id
          LEFT JOIN user_lesson_progress ulp 
            ON ulp.user_id = u.id AND ulp.lesson_id = l.id
          GROUP BY u.id, ct.teacher_id
        )
        SELECT 
          t.id,
          t.fullname,
          t.email,
          COUNT(DISTINCT ct.classroom_id) AS classrooms_assigned,
          COUNT(DISTINCT s.id) AS total_students,
          ROUND(
            COALESCE(AVG(
              CASE WHEN se.total_lessons > 0 
                  THEN (se.lessons_completed::numeric / se.total_lessons) * 100
                  ELSE 0
              END
            ), 0), 1
          ) AS avg_engagement
        FROM users2 t
        JOIN user_school us 
          ON t.id = us.user_id
        LEFT JOIN classroom_teachers ct 
          ON t.id = ct.teacher_id
        LEFT JOIN user_school s 
          ON ct.classroom_id = s.classroom_id 
        AND s.role_in_school = 'student'
        AND s.approved = true
        LEFT JOIN student_engagement se 
          ON se.teacher_id = t.id AND se.student_id = s.id
        WHERE us.school_id = $1
          AND us.role_in_school = 'teacher'
          AND us.approved = true
          AND t.archived_at IS NULL
        GROUP BY t.id, t.fullname, t.email
        ORDER BY total_students DESC;

      `,
      [schoolId]
    );

    return res.render("partials/overview", {
      schoolAdmin: req.session.user,
      school: { id: schoolId, name: schoolName },
      pendingUsers: pendingUsers.rows,
      classrooms: classrooms.rows,
      weeklyInsight,
      teachers: teachers.rows,
      students: students.rows,
      recentActivities: recentActivities.rows, // ✅ pass it
      teacherPerformance: teacherPerformance.rows, // ✅ add this
      studentEngagement: studentEngagement.rows, // ✅ add this
    });
  }

  if (section === "terms") {
    const terms = await pool.query(
      `SELECT
          t.id AS term_id,
          t.name AS term_name,
          t.start_date,
          t.end_date,
          t.is_active,
          t.is_ended,
          t.ended_at,
          COUNT(DISTINCT ste.student_id) AS student_count
      FROM academic_terms t
      LEFT JOIN student_term_enrollments ste
          ON ste.term_id = t.id
      WHERE t.school_id = $1 AND t.archived_at IS NULL
      GROUP BY t.id
      ORDER BY t.created_at DESC`,
      [schoolId]
    );

    const classroomsForReports = await pool.query(
      `SELECT id, name FROM classrooms WHERE school_id = $1 AND archived_at IS NULL ORDER BY name`,
      [schoolId]
    );

    const storedReports = await listReportsForSchool(schoolId);

    return res.send(`
      <div id="terms-section">
        <h3>📅 Academic Terms</h3>

        <div class="table-responsive">
          <table class="user-table">
            <thead>
              <tr>
                <th>Term</th>
                <th>Period</th>
                <th>Students</th>
                <th>Status</th>
                <th>Reports</th>
                <th>Roster</th>
              </tr>
            </thead>
            <tbody>
              ${terms.rows.map(t => `
                <tr>
                  <td><strong>${t.term_name}</strong></td>
                  <td>${t.start_date || '-'} → ${t.end_date || '-'}</td>
                  <td>${t.student_count || 0}</td>
                  <td>${t.is_active ? '🟢 Active' : '⚪ Inactive'}</td>
                  <td>${t.is_ended ? `✅ Ended ${new Date(t.ended_at).toLocaleDateString()}` : '⏳ Not yet finalized by admin'}</td>
                  <td><a href="/school-admin/terms/${t.term_id}/export">📥 Export Excel</a></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>

        <div style="margin-top:24px;">
          <h3>📄 Term Report Cards</h3>
          <p style="color:#666; font-size:13px;">Report cards are generated by the platform admin when a term is marked ended — pick a classroom + term to view what's available.</p>
          <div class="filter-bar" style="flex-wrap:wrap; gap:10px;">
            <select id="reportClassroom">
              <option value="">-- Classroom --</option>
              ${classroomsForReports.rows.map(c => `<option value="${c.id}">${c.name}</option>`).join('')}
            </select>
            <select id="reportTerm">
              <option value="">-- Term --</option>
              ${terms.rows.map(t => `<option value="${t.term_id}">${t.term_name}</option>`).join('')}
            </select>
            <button type="button" onclick="checkTermReportStatus()">🔍 View Reports</button>
          </div>
          <div id="termReportStudents" style="margin-top:12px;"></div>
        </div>

        <div style="margin-top:24px;">
          <h3>📁 All Generated Reports</h3>
          <p style="color:#666; font-size:13px;">Every report the platform admin has generated for your school so far — always the latest version if they've regenerated one.</p>
          <div class="table-responsive">
            <table class="user-table">
              <thead>
                <tr>
                  <th>Type</th>
                  <th>Classroom</th>
                  <th>Term</th>
                  <th>Generated</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                ${storedReports.length ? storedReports.map(r => `
                  <tr>
                    <td>${r.student_name ? 'Student: ' + r.student_name : 'Whole Class'}</td>
                    <td>${r.classroom_name}</td>
                    <td>${r.term_name}</td>
                    <td>${new Date(r.generated_at).toLocaleString()}</td>
                    <td><a href="/school-admin/stored-reports/${r.id}/download">📥 Download</a></td>
                  </tr>
                `).join('') : `<tr><td colspan="5" style="text-align:center;">No reports generated yet.</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `);
    // downloadClassTermReport() / loadTermReportStudents() are declared
    // globally in views/school-admin/dashboard.ejs's persistent <script>,
    // not inline here — a <script> tag inside HTML assigned via
    // innerHTML (which is how loadSection's response gets inserted) never
    // executes, so defining them here silently did nothing and both
    // buttons threw "not defined" the moment they were clicked.
  }

  if (section === "attendance") {
    const terms = await pool.query(
      `SELECT id AS term_id, name AS term_name
     FROM academic_terms
     WHERE school_id = $1 AND archived_at IS NULL`,
      [schoolId],
    );

    const classrooms = await pool.query(
      `SELECT id, name
     FROM classrooms
     WHERE school_id = $1 AND archived_at IS NULL`,
      [schoolId],
    );

    return res.render("partials/attendance", {
      school: {
        terms: terms.rows,
        classrooms: classrooms.rows,
      },
      selectedTermId: termId,
    });
  }

  if (section === "lesson-tasks") {
    const lessonTasks = await getLessonTasksForSchool(schoolId);
    return res.render("partials/lessonTasks", { lessonTasks });
  }

  return res.send("<p>Section not found.</p>");
};

exports.addStudent = async (req, res) => {
  try {
    const { fullname, gender } = req.body;
    const schoolId = req.schoolId;
    const schoolName = req.schoolName;

    // 🔥 Generate email
    const cleanName = fullname.toLowerCase().replace(/\s+/g, "");
    const schoolFirstWord = schoolName.split(" ")[0].toLowerCase();

    const email = `${cleanName}@${schoolFirstWord}school.com`;

    // Random per-account password — previously a fixed "12345678" for
    // every bulk/quick-added student, which combined with the equally
    // predictable auto-generated email above meant anyone who knew a
    // student's name and school could log in as them. Students are meant
    // to log in via their PIN (see downloadStudentLoginCards) — this
    // password mainly exists so the email+password login form still
    // works and so "forgot password" email recovery is available; it
    // isn't handed out directly, so it only needs to be unguessable, not
    // memorable. Passed back via the redirect so the school admin can see
    // and record it if they want to.
    const defaultPassword = generateDefaultPassword();
    const hashedPassword = await bcrypt.hash(defaultPassword, 10);

    // 1️⃣ Create user
    const userRes = await pool.query(
      `INSERT INTO users2 (fullname, email, password, role, gender)
       VALUES ($1, $2, $3, 'student', $4)
       RETURNING id`,
      [fullname, email, hashedPassword, gender]
    );

    const userId = userRes.rows[0].id;

    // 2️⃣ Link to school
    await pool.query(
      `INSERT INTO user_school (user_id, school_id, role_in_school, approved)
       VALUES ($1, $2, 'student', true)`,
      [userId, schoolId]
    );

    res.redirect(
      `/school-admin/dashboard?section=students&created_email=${encodeURIComponent(email)}&created_password=${encodeURIComponent(defaultPassword)}`
    );

  } catch (err) {
    console.error("Add student error:", err);
    res.status(500).send("Server error");
  }
};

exports.bulkAddStudents = async (req, res) => {
  try {
    if (!req.file) {
      return res.json({ success: false, message: "No file uploaded" });
    }

    const schoolId = req.schoolId;
    const schoolName = req.schoolName;

    const schoolFirstWord = schoolName
      .split(" ")[0]
      .replace(/[^a-zA-Z]/g, "")
      .toLowerCase();

    const students = [];
    const errors = [];
    // Every created account's generated credentials, returned in the
    // response so the school admin can actually distribute them —
    // previously every row silently got the same fixed "12345678" and
    // this list didn't exist because it didn't need to.
    const createdCredentials = [];

    fs.createReadStream(req.file.path)
      .pipe(csv())
      .on("data", (row) => {
        students.push(row);
      })
      .on("end", async () => {
        for (const [index, s] of students.entries()) {
          try {
            if (!s.fullname || !s.gender) {
              errors.push(`Row ${index + 1}: Missing fullname or gender`);
              continue;
            }

            const cleanName = s.fullname.toLowerCase().replace(/\s+/g, "");
            const email = `${cleanName}@${schoolFirstWord}school.com`;

            // Random per-student password — see the comment on the
            // single-student addStudent above for why a fixed value here
            // was a real account-takeover risk.
            const rowPassword = generateDefaultPassword();
            const hashedPassword = await bcrypt.hash(rowPassword, 10);

            const userRes = await pool.query(
              `INSERT INTO users2 (fullname, email, password, role, gender)
               VALUES ($1, $2, $3, 'student', $4)
               ON CONFLICT (email) DO NOTHING
               RETURNING id`,
              [s.fullname, email, hashedPassword, s.gender],
            );

            if (userRes.rows.length > 0) {
              const userId = userRes.rows[0].id;

              await pool.query(
                `INSERT INTO user_school (user_id, school_id, role_in_school, approved)
                 VALUES ($1, $2, 'student', true)
                 ON CONFLICT DO NOTHING`,
                [userId, schoolId],
              );
              createdCredentials.push({ fullname: s.fullname, email, password: rowPassword });
            }
          } catch (err) {
            errors.push(`Row ${index + 1}: ${err.message}`);
          }
        }

        // Delete the uploaded CSV now that it's been fully read — it was
        // never cleaned up before, leaving every bulk-import file
        // (unbounded size/type before this fix) permanently in uploads/.
        fs.unlink(req.file.path, () => {});

        if (errors.length > 0) {
          return res.json({
            success: false,
            message: "Some rows failed",
            errors,
            createdCredentials,
          });
        }

        res.json({
          success: true,
          message: "Students uploaded successfully",
          createdCredentials,
        });
      });
  } catch (err) {
    console.error(err);
    res.json({ success: false, message: "Bulk upload failed" });
  }
};

exports.approveUser = async (req, res) => {
  try {
    const { id } = req.params;
    await pool.query(
      `UPDATE user_school
       SET approved = true
       WHERE user_id = $1 AND school_id = $2`,
      [id, req.session.user.school_id]
    );

    const roleRes = await pool.query(`SELECT role FROM users2 WHERE id = $1`, [id]);
    await notifyUser(id, {
      type: "school_approval",
      title: "You've been approved",
      message: "Your school registration was approved — you're all set.",
      url: DASHBOARD_URL_BY_ROLE[roleRes.rows[0]?.role] || "/",
    });

    await logActivityForUser(req, "User approved", `Approved user ID: ${id}`);

    if (req.xhr || req.headers.accept.indexOf("json") > -1) {
      return res.json({ success: true, id });
    }

    res.redirect("/school-admin/dashboard");
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// Bulk approval
exports.approveAllUsers = async (req, res) => {
  try {
    const updated = await pool.query(
      `UPDATE user_school
       SET approved = true
       WHERE school_id = $1 AND approved = false
       RETURNING user_id`,
      [req.session.user.school_id]
    );

    if (updated.rows.length) {
      const roles = await pool.query(
        `SELECT id, role FROM users2 WHERE id = ANY($1)`,
        [updated.rows.map((r) => r.user_id)]
      );
      const roleById = new Map(roles.rows.map((r) => [r.id, r.role]));
      await Promise.all(
        updated.rows.map((r) =>
          notifyUser(r.user_id, {
            type: "school_approval",
            title: "You've been approved",
            message: "Your school registration was approved — you're all set.",
            url: DASHBOARD_URL_BY_ROLE[roleById.get(r.user_id)] || "/",
          })
        )
      );
    }

    await logActivityForUser(req, "Bulk approval", "Approved all pending users");

    if (req.xhr || req.headers.accept.indexOf("json") > -1) {
      return res.json({ success: true });
    }

    res.redirect("/school-admin/dashboard");
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: err.message });
  }
};

// Reject user (remove link)
exports.rejectUser = async (req, res) => {
  const { id } = req.params;
  await pool.query(
    `DELETE FROM user_school
     WHERE user_id = $1 AND school_id = $2`,
    [id, req.session.user.school_id]
  );
  await notifyUser(id, {
    type: "school_approval",
    title: "Registration declined",
    message: "Your school registration request was declined.",
    url: "/",
  });
  res.redirect("/school-admin/dashboard");
};

// List classrooms
exports.listClassrooms = async (req, res) => {
  const schoolId = req.schoolId;
  const result = await pool.query(
    "SELECT * FROM classrooms WHERE school_id = $1",
    [schoolId]
  );
  res.render("school-admin/classrooms", { classrooms: result.rows });
};

// Create classroom
exports.createClassroom = async (req, res) => {
  const schoolId = req.schoolId;
  const { name, teacher_id } = req.body;

  try {
    // Step 1: create classroom
    const result = await pool.query(
      "INSERT INTO classrooms (school_id, name) VALUES ($1, $2) RETURNING id",
      [schoolId, name]
    );

    const classroomId = result.rows[0].id;
     await logActivityForUser(req, "Classroom created", `Classroom: ${name}`);


    // Step 2: assign teachers (into classroom_teachers)
    if (teacher_id) {
      const teacherIds = Array.isArray(teacher_id) ? teacher_id : [teacher_id];
      for (const tid of teacherIds) {
        await pool.query(
          `INSERT INTO classroom_teachers (classroom_id, teacher_id)
           VALUES ($1, $2)
           ON CONFLICT (classroom_id, teacher_id) DO NOTHING`,
          [classroomId, tid]
        );
      }
    }

    res.redirect("/school-admin/dashboard");
  } catch (err) {
    console.error("Error creating classroom:", err);
    res.status(500).send("Server error while creating classroom");
  }
};

// Assign student/teacher to a classroom

exports.assignToClassroom = async (req, res) => {
  try {
    const { student_id } = req.body;
    const classroomId = req.params.id;
    const schoolId = req.schoolId;

    // Check if user is part of this school
    const roleResult = await pool.query(
      `SELECT role_in_school 
       FROM user_school 
       WHERE user_id = $1 AND school_id = $2`,
      [student_id, schoolId]
    );

    if (!roleResult.rows.length) {
      return res.status(400).json({
        success: false,
        message: "User not part of this school"
      });
    }

    const role = roleResult.rows[0].role_in_school;

    if (role !== "student") {
      return res.status(400).json({
        success: false,
        message: "Only students can be assigned here"
      });
    }

    // ✅ Assign student
    await pool.query(
      `UPDATE user_school
       SET classroom_id = $1
       WHERE user_id = $2 AND school_id = $3`,
      [classroomId, student_id, schoolId]
    );

    // ✅ Fetch student
    const studentRes = await pool.query(
      `SELECT u.id, u.fullname, u.email, us.joined_at
       FROM users2 u
       JOIN user_school us ON u.id = us.user_id
       WHERE u.id = $1 AND us.school_id = $2`,
      [student_id, schoolId]
    );

    const student = studentRes.rows[0];

    res.json({ success: true, student });

  } catch (err) {
    console.error(err);
    res.status(500).json({
      success: false,
      message: "Server error while assigning classroom"
    });
  }
};

exports.assignToClassroomB = async (req, res) => {
  try {
    const { classroom_id } = req.body; // From AJAX POST JSON
    const userId = req.params.id;       // From URL param
    const schoolId = req.schoolId;

    // Check if user is part of this school
    const roleResult = await pool.query(
      `SELECT role_in_school FROM user_school WHERE user_id = $1 AND school_id = $2`,
      [userId, schoolId]
    );

    if (!roleResult.rows.length) {
      return res.status(400).json({ success: false, message: "User not part of this school" });
    }

    const role = roleResult.rows[0].role_in_school;

    let student, classroom;

    if (role === "student") {
      // Assign student to classroom
      const updateRes = await pool.query(
        `UPDATE user_school
         SET classroom_id = $1
         WHERE user_id = $2 AND school_id = $3
         RETURNING user_id`,
        [classroom_id, userId, schoolId]
      );


      const studentRes = await pool.query(
        `SELECT u.id, u.fullname, u.email, us.joined_at
        FROM users2 u
        JOIN user_school us ON u.id = us.user_id
        WHERE u.id = $1 AND us.school_id = $2`,
        [userId, schoolId]
      );

      student = studentRes.rows[0];

      // Fetch classroom info
      const classroomRes = await pool.query(
        `SELECT id, name FROM classrooms WHERE id = $1`,
        [classroom_id]
      );

      classroom = classroomRes.rows[0];

      await logActivityForUser(req, "Student assigned to classroom", `Student ID: ${student.id}`);

    } else if (role === "teacher") {
      // Assign teacher to classroom
      await pool.query(
        `INSERT INTO classroom_teachers (classroom_id, teacher_id)
         VALUES ($1, $2)
         ON CONFLICT (classroom_id, teacher_id) DO NOTHING`,
        [classroom_id, userId]
      );

      await logActivityForUser(req, "Teacher assigned to classroom", `Teacher ID: ${userId}`);
      return res.json({ success: true, message: "Teacher assigned to classroom" });
    }

    res.json({ success: true, student, classroom });

  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: "Server error while assigning classroom" });
  }
};

exports.viewClassroom = async (req, res) => {
  const { id } = req.params;

  const classroom = await pool.query("SELECT * FROM classrooms WHERE id = $1", [
    id,
  ]);

  const students = await pool.query(
    `SELECT u.*
     FROM users2 u
     JOIN user_school us ON u.id = us.user_id
     WHERE us.classroom_id = $1 AND us.approved = true AND us.role_in_school = 'student'
       AND u.archived_at IS NULL`,
    [id]
  );

//   const teachers = await pool.query(
//     `SELECT u.*
//      FROM users2 u
//      JOIN user_school us ON u.id = us.user_id
//      WHERE us.classroom_id = $1 AND us.approved = true AND us.role_in_school = 'teacher'`,
//     [id]
//   );

    const teachers = await pool.query(
      `SELECT u.*
        FROM users2 u
        JOIN classroom_teachers ct ON u.id = ct.teacher_id
        WHERE ct.classroom_id = $1 AND u.archived_at IS NULL`,
      [id]
    );
  res.render("school-admin/classroom-detail", {
    classroom: classroom.rows[0],
    students: students.rows,
    teachers: teachers.rows,
  });
};

// Update classroom
exports.updateClassroom = async (req, res) => {
  const { id } = req.params; // classroomId
  const { name, teacher_id, arcade_enabled } = req.body;

  try {
    // Step 1: update classroom name + Arcade toggle. Checkboxes only
    // appear in req.body when checked, so an absent field means "off".
    await pool.query("UPDATE classrooms SET name = $1, arcade_enabled = $2 WHERE id = $3", [
      name,
      arcade_enabled === "on" || arcade_enabled === "true" || arcade_enabled === true,
      id,
    ]);
    await logActivityForUser(req, "Classroom renamed", `Classroom: ${name}`);

    // Step 2: clear old assignments
    await pool.query("DELETE FROM classroom_teachers WHERE classroom_id = $1", [
      id,
    ]);
    await logActivityForUser(req, "Teacher Deleted from classroom", `Classroom: ${name}`);
    // Step 3: insert new teacher list
    if (teacher_id) {
      const teacherIds = Array.isArray(teacher_id) ? teacher_id : [teacher_id];
      for (const tid of teacherIds) {
        await pool.query(
          `INSERT INTO classroom_teachers (classroom_id, teacher_id)
           VALUES ($1, $2)
           ON CONFLICT (classroom_id, teacher_id) DO NOTHING`,
          [id, tid]
        );
        await logActivityForUser(
          req,
          "Teacher assigned to class",
          `Classroom: ${tid}`
        );
      }
    }
    await logActivityForUser(req, "Classroom updated", `Classroom: ${name}`);
    res.redirect("/school-admin/dashboard");
  } catch (err) {
    console.error("Error updating classroom:", err);
    res.status(500).send("Server error while updating classroom");
  }
};

// Archives the classroom instead of an immediate, cascading delete — see
// services/archiveService.js. Permanent deletion is a separate, later,
// admin-only action from /admin/archive.
exports.deleteClassroom = async (req, res) => {
  const { id } = req.params;
  await archiveService.archive("classroom", id, req.session?.user?.id);
  await logActivityForUser(req, "Classroom archived", `Classroom ID: ${id}`);
  res.redirect("/school-admin/dashboard");
};

exports.addStudentToClassroom = async (req, res) => {
  const classroomId = req.params.id;
  const { student_id } = req.body;
  const schoolId = req.schoolId;

  try {
    if (!student_id) {
      return res
        .status(400)
        .json({ success: false, message: "No student selected." });
    }

    // Verify the student exists and is approved
    const studentResult = await pool.query(
      `SELECT u.id, u.fullname, u.email, us.joined_at
       FROM users2 u
       JOIN user_school us ON u.id = us.user_id
       WHERE u.id = $1 AND us.school_id = $2
         AND us.role_in_school = 'student'
         AND us.approved = true
         AND u.archived_at IS NULL`,
      [student_id, schoolId]
    );

    if (!studentResult.rows.length) {
      return res
        .status(404)
        .json({
          success: false,
          message: "Student not found or not approved.",
        });
    }

    const student = studentResult.rows[0];

    // Update user_school with the classroom assignment
    await pool.query(
      `UPDATE user_school
       SET classroom_id = $1
       WHERE user_id = $2 AND school_id = $3 
         AND role_in_school = 'student' 
         AND approved = true`,
      [classroomId, student_id, schoolId]
    );

    // ✅ Return JSON for AJAX
    res.json({
      success: true,
      student,
    });
  } catch (err) {
    console.error("Error adding student to classroom:", err);
    res
      .status(500)
      .json({ success: false, message: "Server error while adding student" });
  }
};

// ------------------ QUOTES ------------------ //

// exports.getQuotes = async (req, res) => {
//   try {
//     // get school created by this admin
//     const schoolRes = await pool.query(
//       `SELECT id, name FROM schools WHERE created_by = $1 LIMIT 1`,
//       [req.session.user.id]
//     );

//     if (schoolRes.rows.length === 0) {
//       return res.status(404).send("No school found");
//     }

//     const schoolId = schoolRes.rows[0].id;

//     // ✅ NEW QUERY (term-based quotes)
//     const quotesResult = await pool.query(
//       `SELECT
//         q.id,
//         q.term_id,
//         q.price_per_student,
//         q.total_students,
//         q.total_amount,
//         q.status,
//         q.created_at,
//         s.name AS school_name,
//         t.name AS term_name
//       FROM quotes q
//       JOIN schools s ON q.school_id = s.id
//       JOIN academic_terms t ON q.term_id = t.id
//       WHERE q.school_id = $1
//       ORDER BY q.created_at DESC`,
//       [schoolId]
//     );

//     res.render("admin/quotes", {
//       quotes: quotesResult.rows,
//       currentPage: "quotes",
//       role: "admin"
//     });

//   } catch (err) {
//     console.error("Error fetching quotes:", err);
//     res.status(500).send("Server Error");
//   }
// };

exports.getQuotes = async (req, res) => {
  try {
    const schoolId = req.session.user.school_id;

    const result = await pool.query(
      `
      SELECT 
        q.id,
        t.name AS term_name,
        q.price_per_student,

        COALESCE(st.total_students, 0) AS total_students,

        (COALESCE(st.total_students, 0) * COALESCE(q.price_per_student,0))
          AS total_amount,

        COALESCE(p.total_paid,0) AS total_paid,

        (
          (COALESCE(st.total_students, 0) * COALESCE(q.price_per_student,0))
          - COALESCE(p.total_paid,0)
        ) AS balance,

        q.status,

        t.start_date,
        t.end_date

      FROM quotes q

      JOIN academic_terms t
        ON t.id = q.term_id

      LEFT JOIN (
        SELECT term_id, COUNT(*) AS total_students
        FROM student_term_enrollments
        GROUP BY term_id
      ) st ON st.term_id = q.term_id

      LEFT JOIN (
        SELECT quote_id, SUM(amount) AS total_paid
        FROM school_payments
        GROUP BY quote_id
      ) p ON p.quote_id = q.id

      WHERE q.school_id = $1

      ORDER BY t.start_date DESC
      `,
      [schoolId],
    );

    // NOTE: this route (GET /school-admin/quotes) isn't linked from the
    // sidebar — real navigation goes through loadSection('quotes') ->
    // GET /section/quotes, which renders the existing partials/quotes.ejs
    // against the older flat quotes model. This standalone route tried to
    // render a "schoolAdmin/quotes" view that has never existed (the real
    // views directory is "school-admin", singular dashboard.ejs only),
    // so hitting this URL directly always 500'd. Redirecting to the
    // dashboard at least stops the crash without inventing a new page.
    res.redirect("/school-admin/dashboard");
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading quotes");
  }
};

// Normally unnecessary — createTerm() auto-creates a quote for every new
// term — but kept working (against the real schema: quotes are term-linked,
// there's no requested_students/price_quote column) in case a term is
// ever missing its quote row and needs one created manually.
exports.addQuote = async (req, res) => {
  try {
    const { term_id, price_per_student } = req.body;
    if (!term_id) {
      return res.status(400).send("A term is required to create a quote.");
    }
    const schoolId = req.schoolId;

    await pool.query(
      `INSERT INTO quotes (school_id, term_id, price_per_student, status)
       VALUES ($1, $2, $3, 'unpaid')`,
      [schoolId, term_id, price_per_student || 0]
    );
    await logActivityForUser(req, "Quote created", `School ID: ${schoolId}, Term ID: ${term_id}`);

    res.redirect("/school-admin/dashboard");
  } catch (err) {
    console.error("Error adding quote:", err);
    res.status(500).send("Server Error");
  }
};

// Archives the quote instead of an immediate delete — see
// services/archiveService.js. Permanent deletion is a separate, later,
// admin-only action from /admin/archive.
exports.deleteQuote = async (req, res) => {
  try {
    await archiveService.archive("quote", req.params.id, req.session?.user?.id);
    res.redirect("/school-admin/dashboard");
  } catch (err) {
    console.error("Error archiving quote:", err);
    res.status(500).send("Server Error");
  }
};

// ------------------ PAYMENTS ------------------ //
// NOTE: this route (GET /school-admin/section/payments) is shadowed by the
// generic `router.get("/section/:section", loadSection)` registered
// earlier in routes/schoolAdmin.js — Express matches routes in
// registration order, so loadSection's own "payments" branch always
// handles this request in practice, not this function. Left in place
// (fixed rather than removed, in case routing is ever reordered) but
// currently dead code — it also referenced a `payments` table that
// doesn't exist in the current schema (school payments live in
// school_payments, keyed by quote_id, see loadSection's "payments"
// branch), which is fixed here too.
exports.getPayments = async (req, res) => {
  try {
    const schoolId = req.schoolId;
    const payments = await pool.query(
      `SELECT sp.id, sp.amount, sp.payment_date, sp.created_at,
              t.name AS term_name, q.status AS quote_status
       FROM school_payments sp
       LEFT JOIN quotes q ON q.id = sp.quote_id
       LEFT JOIN academic_terms t ON t.id = q.term_id
       WHERE sp.school_id = $1
       ORDER BY sp.created_at DESC`,
      [schoolId]
    );
    res.render("partials/payments", { payments: payments.rows });
  } catch (err) {
    console.error("Error fetching payments:", err);
    res.status(500).send("Server Error");
  }
};

// The form that used to POST here (a per-payment status dropdown) has
// been removed from partials/payments.ejs — school_payments has no
// status column to update (payment state lives on the linked quote
// instead), so there was never a correct query this could run. Kept as a
// safe no-op redirect rather than a 500 in case anything still links here.
exports.updatePayment = async (req, res) => {
  res.redirect("/school-admin/dashboard");
};

// ------------------ CLASSROOM ↔ COURSES ------------------ //

// 📌 School Admin: Manage classroom-course assignments
exports.assignCourseToClassroom = async (req, res) => {
  try {
    const { classroomId, courseId } = req.body;
    const schoolId = req.schoolId;

    // Check that this course is authorized for the school's currently
    // active term (or a general, term-less authorization) — same
    // active-term scoping as getClassroomCourses' dropdown, so a course
    // whose authorization only ever covered a since-ended term can't be
    // assigned by directly posting its id either.
    const activeTermRes = await pool.query(
      "SELECT id FROM academic_terms WHERE school_id = $1 AND is_active = true AND archived_at IS NULL LIMIT 1",
      [schoolId]
    );
    const activeTermId = activeTermRes.rows[0]?.id || null;

    const validCourse = await pool.query(
      "SELECT 1 FROM school_courses WHERE school_id=$1 AND course_id=$2 AND (term_id IS NULL OR term_id = $3)",
      [schoolId, courseId, activeTermId]
    );
    if (!validCourse.rows.length) {
      return res.status(403).json({
        success: false,
        message: "Not allowed to assign this course — it isn't authorized for the school's current term.",
      });
    }

    // ✅ Prevent duplicates
    const exists = await pool.query(
      "SELECT 1 FROM classroom_courses WHERE classroom_id=$1 AND course_id=$2",
      [classroomId, courseId]
    );

    if (!exists.rows.length) {
      await pool.query(
        "INSERT INTO classroom_courses (classroom_id, course_id) VALUES ($1, $2)",
        [classroomId, courseId]
      );
    }
    await logActivityForUser(req, "course assigned to classroom", `Classroom ID: ${classroomId}`);
    res.json({ success: true, message: "Course assigned to classroom." });
  } catch (err) {
    console.error("Error assigning course:", err);
    res.status(500).json({ success: false, message: "Server error — please try again." });
  }
};

exports.updateClassroomCourse = async (req, res) => {
  try {
    const { courseId } = req.body;
    const { id } = req.params; // classroom_course.id
    const schoolId = req.schoolId;

    // Confirm this classroom_courses row actually belongs to THIS
    // school (previously unchecked — a school admin could otherwise
    // update any classroom's course by guessing/iterating ids).
    const rowRes = await pool.query(
      `SELECT cc.id FROM classroom_courses cc
       JOIN classrooms c ON c.id = cc.classroom_id
       WHERE cc.id = $1 AND c.school_id = $2`,
      [id, schoolId]
    );
    if (!rowRes.rows.length) {
      return res.status(403).json({
        success: false,
        message: "Not allowed to update this classroom's course.",
      });
    }

    // Same active-term (or general/term-less) scoping as
    // assignCourseToClassroom — a course only ever authorized for a
    // since-ended term shouldn't be assignable here either.
    const activeTermRes = await pool.query(
      "SELECT id FROM academic_terms WHERE school_id = $1 AND is_active = true AND archived_at IS NULL LIMIT 1",
      [schoolId]
    );
    const activeTermId = activeTermRes.rows[0]?.id || null;

    const validCourse = await pool.query(
      "SELECT 1 FROM school_courses WHERE school_id=$1 AND course_id=$2 AND (term_id IS NULL OR term_id = $3)",
      [schoolId, courseId, activeTermId]
    );
    if (!validCourse.rows.length) {
      return res.status(403).json({
        success: false,
        message: "Not allowed to assign this course — it isn't authorized for the school's current term.",
      });
    }

    await pool.query(
      "UPDATE classroom_courses SET course_id=$1 WHERE id=$2",
      [courseId, id]
    );
    await logActivityForUser(req, "Classroom course updated", `Course ID: ${courseId}`);

    res.json({ success: true, message: "Classroom course updated." });
  } catch (err) {
    console.error("Error updating classroom course:", err);
    res.status(500).json({ success: false, message: "Server error — please try again." });
  }
};

exports.deleteClassroomCourse = async (req, res) => {
  try {
    const { id } = req.params;

    await pool.query("DELETE FROM classroom_courses WHERE id=$1", [id]);

    res.redirect("/school-admin/dashboard");
  } catch (err) {
    console.error("Error deleting classroom course:", err);
    res.status(500).send("Server Error");
  }
};

// POST /school/payments/:paymentId/adjustments
exports.addPaymentAdjustment = async (req, res) => {
  const { paymentId } = req.params;
  const { extra_students, extra_amount } = req.body;

  const result = await pool.query(
    `INSERT INTO school_payment_adjustments (school_payment_id, extra_students, extra_amount)
     VALUES ($1, $2, $3)
     RETURNING *`,
    [paymentId, extra_students, extra_amount]
  );

  res.json({ success: true, adjustment: result.rows[0] });
};

exports.getTerms = async (req, res) => {
  try {
    const schoolId = req.session.user.school_id;

    const result = await pool.query(
      `
      SELECT *
      FROM academic_terms
      WHERE school_id = $1
      ORDER BY start_date DESC
      `,
      [schoolId],
    );

    // NOTE: same dead-entry-point situation as getQuotes above — real
    // navigation goes through loadSection('terms') -> GET /section/terms,
    // not this standalone route, which rendered a view that never existed.
    res.redirect("/school-admin/dashboard");
  } catch (err) {
    console.error(err);
    res.status(500).send("Error");
  }
};

// =============================
// ATTENDANCE PAGE
// =============================
exports.attendancePage = async (req, res) => {
  try {
    const schoolId = req.session.user.school_id;

    const terms = await pool.query(
      `
      SELECT *
      FROM academic_terms
      WHERE school_id = $1
      ORDER BY start_date DESC
      `,
      [schoolId],
    );

    const classrooms = await pool.query(
      `
      SELECT *
      FROM classrooms
      WHERE school_id = $1
      ORDER BY name ASC
      `,
      [schoolId],
    );

    // NOTE: same dead-entry-point situation as getQuotes above — real
    // navigation goes through loadSection('attendance') ->
    // GET /section/attendance, not this standalone route, which rendered
    // a view that never existed.
    res.redirect("/school-admin/dashboard");
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading attendance page");
  }
};

// =============================
// QUOTE DETAILS
// =============================
exports.getQuoteDetails = async (req, res) => {
  try {
    const { id } = req.params;
    const schoolId = req.session.user.school_id;

    const result = await pool.query(
      `
      SELECT 
        q.id,
        q.price_per_student,
        q.total_students,
        q.total_amount,
        q.total_paid,
        q.balance,
        q.status,

        t.name AS term_name,
        t.start_date,
        t.end_date,

        s.name AS school_name,
        s.address

      FROM quotes q

      JOIN academic_terms t
        ON t.id = q.term_id

      JOIN schools s
        ON s.id = q.school_id

      WHERE q.id = $1
      AND q.school_id = $2
      `,
      [id, schoolId],
    );

    if (result.rows.length === 0) {
      return res.status(404).send("Quote not found");
    }

    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading quote");
  }
};

// =============================
// PAYMENT HISTORY
// =============================
exports.getPaymentHistory = async (req, res) => {
  try {
    const { id } = req.params;
    const schoolId = req.session.user.school_id;

    const result = await pool.query(
      `
      SELECT 
        sp.id,
        sp.amount,
        sp.payment_date

      FROM school_payments sp

      JOIN quotes q
        ON q.id = sp.quote_id

      WHERE sp.quote_id = $1
      AND q.school_id = $2

      ORDER BY sp.payment_date DESC
      `,
      [id, schoolId],
    );

    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading payment history");
  }
};

// =============================
// DOWNLOAD QUOTE PDF
// =============================
// Same branded invoice/receipt design admin uses for this exact quote
// (services/quoteDocumentService.js) — scoped to the caller's own
// school via schoolId, so a school-admin can never pull another
// school's quote by guessing an id (404 instead).
exports.downloadQuotePDF = async (req, res) => {
  const { id } = req.params;
  const schoolId = req.session.user.school_id;

  try {
    const doc = await getQuoteDocumentPdf({ quoteId: id, schoolId });
    if (!doc) return res.status(404).send("Quote not found");

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename=${doc.filename}`,
    );
    res.send(doc.pdf);
  } catch (err) {
    console.error(err);
    res.status(500).send("Error generating PDF");
  }
};

// One receipt PDF per school_payments row — same generatePdf/invoice
// styling as downloadQuotePDF above, scoped to this school via
// sp.school_id so a school admin can only ever pull their own payments.
exports.downloadPaymentReceipt = async (req, res) => {
  const { id } = req.params;

  try {
    const schoolId = req.session.user.school_id;

    const result = await pool.query(
      `
      SELECT
        sp.id,
        sp.amount,
        sp.payment_date,
        sp.created_at,
        s.name AS school_name,
        s.address,
        t.name AS term_name,
        q.status AS quote_status,
        q.balance AS quote_balance
      FROM school_payments sp
      JOIN schools s ON s.id = sp.school_id
      LEFT JOIN quotes q ON q.id = sp.quote_id
      LEFT JOIN academic_terms t ON t.id = q.term_id
      WHERE sp.id = $1 AND sp.school_id = $2
      `,
      [id, schoolId],
    );

    if (result.rows.length === 0) {
      return res.status(404).send("Payment not found");
    }

    const p = result.rows[0];
    const numberToWords = require("number-to-words");
    const amount = Number(p.amount || 0);
    const words = numberToWords.toWords(amount).toUpperCase();
    const receiptNumber = `RCPT-${String(p.id).padStart(6, "0")}`;
    const paymentDate = new Date(p.payment_date || p.created_at).toDateString();

    const html = `
    <html>
    <head>
    <style>
      body{ font-family: Arial; padding:40px; }
      .header{ text-align:center; margin-bottom:30px; }
      .title{ font-size:28px; font-weight:bold; }
      table{ width:100%; border-collapse:collapse; margin-top:20px; }
      th{ background:#000; color:#fff; padding:10px; }
      td{ border:1px solid #ccc; padding:10px; text-align:center; }
      .summary{ margin-top:30px; font-size:14px; }
    </style>
    </head>
    <body>
      <div class="header">
        <div class="title">PAYMENT RECEIPT</div>
        <p><b>${p.school_name}</b><br/>${p.address || ""}</p>
        <p><b>Receipt No:</b> ${receiptNumber}</p>
        <p>Date: ${paymentDate}</p>
      </div>

      <table>
        <tr>
          <th>Term</th>
          <th>Amount Paid</th>
        </tr>
        <tr>
          <td>${p.term_name || "-"}</td>
          <td>₦${amount.toLocaleString()}</td>
        </tr>
      </table>

      <div class="summary">
        ${p.quote_status ? `<p><b>Term Payment Status:</b> ${p.quote_status}</p>` : ""}
        ${p.quote_balance !== null && p.quote_balance !== undefined ? `<p><b>Remaining Balance for Term:</b> ₦${Number(p.quote_balance).toLocaleString()}</p>` : ""}
        <p><b>Amount in Words:</b> ${words} NAIRA ONLY</p>
      </div>
    </body>
    </html>
    `;

    const pdf = await generatePdf(html);

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename=${p.school_name.replace(/\s+/g, "_")}_${receiptNumber}.pdf`,
    );
    res.send(pdf);
  } catch (err) {
    console.error("Error generating payment receipt:", err);
    res.status(500).send("Error generating receipt");
  }
};

// =============================
// CREATE TERM
// =============================
exports.createTerm = async (req, res) => {
  try {
    const schoolId = req.session.user.school_id;

    const {
      name,
      start_date,
      end_date,
      price_per_student,
    } = req.body;

    const termResult = await pool.query(
      `
      INSERT INTO academic_terms (
        school_id,
        name,
        start_date,
        end_date
      )
      VALUES ($1,$2,$3,$4)
      RETURNING *
      `,
      [schoolId, name, start_date, end_date],
    );

    const term = termResult.rows[0];

    await pool.query(
      `
      INSERT INTO quotes (
        school_id,
        term_id,
        price_per_student,
        status
      )
      VALUES ($1,$2,$3,'unpaid')
      `,
      [schoolId, term.id, price_per_student || 0],
    );

    res.json({
      success: true,
      term,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      success: false,
      message: "Error creating term",
    });
  }
};

// =============================
// UPDATE TERM
// =============================
exports.updateTerm = async (req, res) => {
  try {
    const { id } = req.params;

    const {
      name,
      start_date,
      end_date,
      price_per_student,
    } = req.body;

    await pool.query(
      `
      UPDATE academic_terms
      SET
        name = $1,
        start_date = $2,
        end_date = $3
      WHERE id = $4
      `,
      [name, start_date, end_date, id],
    );

    if (price_per_student !== undefined) {
      await pool.query(
        `
        UPDATE quotes
        SET price_per_student = $1
        WHERE term_id = $2
        `,
        [price_per_student, id],
      );
    }

    res.json({
      success: true,
      message: "Term updated",
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      success: false,
      message: "Error updating term",
    });
  }
};

// =============================
// DELETE TERM
// =============================
// Archives the term instead of the old manual cascade (student_term_
// enrollments/quotes/attendance_sessions all left untouched, unlike
// before) — see services/archiveService.js. Permanent deletion is a
// separate, later, admin-only action from /admin/archive, which still
// replicates that manual quotes cleanup (quotes.term_id has no real FK).
exports.deleteTerm = async (req, res) => {
  try {
    const { id } = req.params;

    const item = await archiveService.archive("term", id, req.session?.user?.id);
    if (!item) {
      return res.status(404).json({ success: false, message: "Term not found or already archived." });
    }

    res.json({
      success: true,
      message: "Term archived",
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      success: false,
      message: "Error archiving term",
    });
  }
};

// =============================
// ASSIGN STUDENTS TO TERM
// =============================
exports.assignStudentsToTerm = async (req, res) => {
  try {
    const { term_id, student_ids } = req.body;

    if (!student_ids || !student_ids.length) {
      return res.status(400).json({
        success: false,
        message: "No students selected",
      });
    }

    for (const studentId of student_ids) {
      await pool.query(
        `
        INSERT INTO student_term_enrollments (
          term_id,
          student_id
        )
        VALUES ($1,$2)
        ON CONFLICT DO NOTHING
        `,
        [term_id, studentId],
      );
    }

    res.json({
      success: true,
      message: "Students assigned successfully",
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      success: false,
      message: "Error assigning students",
    });
  }
};

// =============================
// GET TERM STUDENTS
// =============================
exports.getTermStudents = async (req, res) => {
  try {
    const { termId } = req.params;
    const schoolId = req.session.user.school_id;

    const termCheck = await pool.query(
      "SELECT id FROM academic_terms WHERE id = $1 AND school_id = $2",
      [termId, schoolId],
    );
    if (!termCheck.rows.length) {
      return res.status(404).json({ error: "Term not found" });
    }

    const result = await pool.query(
      `
      SELECT
        u.id,
        u.fullname,
        u.email,
        u.gender,
        c.name AS classroom

      FROM student_term_enrollments ste

      JOIN users2 u
        ON u.id = ste.student_id

      LEFT JOIN user_school us
        ON us.user_id = u.id

      LEFT JOIN classrooms c
        ON c.id = us.classroom_id

      WHERE ste.term_id = $1

      ORDER BY u.fullname ASC
      `,
      [termId],
    );

    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading students");
  }
};

// =============================
// EXPORT TERM STUDENTS EXCEL
// =============================
exports.exportTermStudentsExcel = async (req, res) => {
  try {
    const { termId } = req.params;
    const schoolId = req.session.user.school_id;

    const termCheck = await pool.query(
      `SELECT t.id, t.name AS term_name, s.name AS school_name
       FROM academic_terms t
       JOIN schools s ON s.id = t.school_id
       WHERE t.id = $1 AND t.school_id = $2`,
      [termId, schoolId],
    );
    if (!termCheck.rows.length) {
      return res.status(404).send("Term not found");
    }
    const { term_name: termName, school_name: schoolName } = termCheck.rows[0];

    const result = await pool.query(
      `
      SELECT
        u.fullname,
        u.email,
        u.gender,
        c.name AS classroom

      FROM student_term_enrollments ste

      JOIN users2 u
        ON u.id = ste.student_id

      LEFT JOIN user_school us
        ON us.user_id = u.id

      LEFT JOIN classrooms c
        ON c.id = us.classroom_id

      WHERE ste.term_id = $1

      ORDER BY u.fullname ASC
      `,
      [termId],
    );

    // Branded to match the rest of the platform (curriculum PDF, certificate):
    // gold #A17807 / dark #1a1a1a, black-filled header row with gold text —
    // the exact palette the user already confirmed for the curriculum PDF.
    const GOLD = "FFA17807";
    const DARK = "FF1A1A1A";
    const LIGHT_ROW = "FFF7F3E8";

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Students", {
      views: [{ state: "frozen", ySplit: 6 }],
    });

    const columns = [
      { header: "Full Name", key: "fullname", width: 30 },
      { header: "Email", key: "email", width: 32 },
      { header: "Gender", key: "gender", width: 14 },
      { header: "Classroom", key: "classroom", width: 26 },
    ];
    sheet.columns = columns.map((c) => ({ ...c, header: undefined })); // widths only — headers are hand-drawn below

    // Logo, top-left — same company_info.logo_url source as the curriculum
    // PDF/certificate branding. Best-effort: a fetch failure just skips it.
    let info = {};
    try {
      const infoRes = await pool.query("SELECT * FROM company_info ORDER BY id DESC LIMIT 1");
      info = infoRes.rows[0] || {};
      if (info.logo_url) {
        const logoRes = await axios.get(info.logo_url, { responseType: "arraybuffer" });
        const imageId = workbook.addImage({ buffer: logoRes.data, extension: "png" });
        sheet.addImage(imageId, { tl: { col: 0, row: 0 }, ext: { width: 54, height: 54 } });
      }
    } catch (logoErr) {
      // non-fatal — export continues without the logo
    }

    sheet.getRow(1).height = 20;
    sheet.getRow(2).height = 24;
    sheet.getRow(3).height = 18;
    sheet.getRow(4).height = 10;

    sheet.mergeCells("B1:D1");
    sheet.getCell("B1").value = (info.company_name || "JKT Hub").toUpperCase();
    sheet.getCell("B1").font = { bold: true, size: 11, color: { argb: DARK } };
    sheet.getCell("B1").alignment = { vertical: "middle" };

    sheet.mergeCells("B2:D2");
    sheet.getCell("B2").value = `${schoolName} — Student Term Report`;
    sheet.getCell("B2").font = { bold: true, size: 16, color: { argb: GOLD } };
    sheet.getCell("B2").alignment = { vertical: "middle" };

    sheet.mergeCells("B3:D3");
    sheet.getCell("B3").value = `Term: ${termName}  •  Generated ${new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}  •  ${result.rows.length} student${result.rows.length === 1 ? "" : "s"}`;
    sheet.getCell("B3").font = { italic: true, size: 10, color: { argb: "FF555555" } };
    sheet.getCell("B3").alignment = { vertical: "middle" };

    // Header row (row 6) — black fill, gold bold text, matching the
    // curriculum PDF's table styling.
    const headerRowIndex = 6;
    const headerRow = sheet.getRow(headerRowIndex);
    columns.forEach((col, i) => {
      const cell = headerRow.getCell(i + 1);
      cell.value = col.header;
      cell.font = { bold: true, color: { argb: GOLD }, size: 12 };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: DARK } };
      cell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
      cell.border = {
        top: { style: "thin", color: { argb: DARK } },
        bottom: { style: "thin", color: { argb: DARK } },
      };
    });
    headerRow.height = 24;

    // Data rows — zebra striping + thin borders.
    result.rows.forEach((row, i) => {
      const dataRow = sheet.addRow({
        fullname: row.fullname,
        email: row.email,
        gender: row.gender || "—",
        classroom: row.classroom || "Not assigned",
      });
      dataRow.eachCell((cell) => {
        cell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
        cell.border = {
          top: { style: "thin", color: { argb: "FFE0E0E0" } },
          bottom: { style: "thin", color: { argb: "FFE0E0E0" } },
        };
        if (i % 2 === 1) {
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: LIGHT_ROW } };
        }
      });
      dataRow.height = 20;
    });

    if (!result.rows.length) {
      sheet.mergeCells(`A${headerRowIndex + 1}:D${headerRowIndex + 1}`);
      const emptyCell = sheet.getCell(`A${headerRowIndex + 1}`);
      emptyCell.value = "No students enrolled for this term.";
      emptyCell.font = { italic: true, color: { argb: "FF888888" } };
      emptyCell.alignment = { horizontal: "center", vertical: "middle" };
    }

    sheet.autoFilter = {
      from: { row: headerRowIndex, column: 1 },
      to: { row: headerRowIndex, column: columns.length },
    };

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );

    const safeTermName = termName.replace(/[^a-z0-9]+/gi, "_");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename=${safeTermName}_students.xlsx`,
    );

    await workbook.xlsx.write(res);

    res.end();
  } catch (err) {
    console.error(err);
    res.status(500).send("Error exporting excel");
  }
};

// =============================
// GET ATTENDANCE STUDENTS
// =============================
exports.getAttendanceStudents = async (req, res) => {
  try {
    const { classroom_id } = req.query;

    const result = await pool.query(
      `
      SELECT
        u.id,
        u.fullname

      FROM user_school us

      JOIN users2 u
        ON u.id = us.user_id

      WHERE us.classroom_id = $1
      AND us.role_in_school = 'student'
      AND us.approved = true
      AND u.archived_at IS NULL

      ORDER BY u.fullname ASC
      `,
      [classroom_id],
    );

    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading students");
  }
};

// =============================
// SAVE ATTENDANCE
// =============================
// attendance_sessions has no "attendance_date" column — the real column
// is "date" (see attendance_records.status/attendance_sessions.date in
// models/initTables.js) — this insert always threw, so taking attendance
// as a school admin has never actually worked. Rewritten to match the
// real schema and the same upsert pattern adminController.js's
// saveAttendance already uses (same unique constraint on
// term_id+classroom_id+date), so re-saving the same session's attendance
// updates it instead of erroring on a duplicate.
exports.saveAttendance = async (req, res) => {
  try {
    const {
      term_id,
      classroom_id,
      date,
      attendance_date, // accepted as a fallback for any older caller
      records,
      session_status,
      note,
      week_number,
    } = req.body;
    const schoolId = req.session.user.school_id;
    const sessionDate = date || attendance_date;

    const sessionResult = await pool.query(
      `
      INSERT INTO attendance_sessions
        (school_id, term_id, classroom_id, taken_by, date, session_status, note, week_number)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (term_id, classroom_id, date)
      DO UPDATE SET
        taken_by = EXCLUDED.taken_by,
        session_status = EXCLUDED.session_status,
        note = EXCLUDED.note
      RETURNING id, session_status
      `,
      [
        schoolId,
        term_id,
        classroom_id,
        req.session.user.id,
        sessionDate,
        session_status || "held",
        note || null,
        week_number || 1,
      ],
    );

    const sessionId = sessionResult.rows[0].id;
    const status = sessionResult.rows[0].session_status;

    if (status !== "held") {
      await pool.query(`DELETE FROM attendance_records WHERE session_id = $1`, [sessionId]);
      return res.json({ success: true, message: "Session saved without attendance" });
    }

    for (const record of records || []) {
      await pool.query(
        `
        INSERT INTO attendance_records (session_id, student_id, status)
        VALUES ($1,$2,$3)
        ON CONFLICT (session_id, student_id)
        DO UPDATE SET status = EXCLUDED.status
        `,
        [sessionId, record.student_id, record.status],
      );
    }

    schoolEventNotifier
      .notifyAttendanceTaken({ classroomId: classroom_id, actorId: req.session.user.id, date: sessionDate })
      .catch((err) => console.error("Attendance notify failed:", err.message));

    res.json({
      success: true,
      message: "Attendance saved",
    });
  } catch (err) {
    console.error(err);
    res.status(500).send("Error saving attendance");
  }
};

// =============================
// ATTENDANCE HISTORY
// =============================
exports.getAttendanceHistory = async (req, res) => {
  try {
    const schoolId = req.schoolId;
    const { term_id, classroom_id } = req.query;

    let query = `
      SELECT
        a.id,
        a.date,
        a.term_id,
        c.name AS classroom,
        t.name AS term_name,
        COUNT(ar.id) AS student_count
      FROM attendance_sessions a
      JOIN classrooms c ON c.id = a.classroom_id
      JOIN academic_terms t ON t.id = a.term_id
      LEFT JOIN attendance_records ar ON ar.session_id = a.id
      WHERE t.school_id = $1
    `;

    const params = [schoolId];

    // build WHERE conditions properly
    if (term_id) {
      params.push(term_id);
      query += ` AND a.term_id = $${params.length}`;
    }

    if (classroom_id) {
      params.push(classroom_id);
      query += ` AND a.classroom_id = $${params.length}`;
    }

    // ONLY ONE GROUP BY (at the end)
    query += `
      GROUP BY a.id, a.term_id, c.name, t.name
      ORDER BY a.date DESC
    `;

    const result = await pool.query(query, params);

    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading history");
  }
};

// =============================
// WEEKLY ATTENDANCE STATS
// =============================
// Matches adminController.js's getWeeklyAttendanceStats contract exactly
// (grouped by week_number within a term, same response shape) rather than
// the old hardcoded-7-day/attendance_date query (a column that doesn't
// exist — this always threw) — this lets the school-admin dashboard reuse
// the exact same Chart.js rendering code as the platform admin's.
exports.getWeeklyAttendanceStats = async (req, res) => {
  try {
    const schoolId = req.session.user.school_id;
    const { term_id, classroom_id } = req.query;

    if (!term_id) {
      return res.status(400).json({ error: "term_id is required" });
    }

    const termCheck = await pool.query(
      "SELECT id FROM academic_terms WHERE id = $1 AND school_id = $2",
      [term_id, schoolId],
    );
    if (!termCheck.rows.length) {
      return res.status(404).json({ error: "Term not found" });
    }

    const params = [term_id];
    let classroomClause = "";
    if (classroom_id) {
      params.push(classroom_id);
      classroomClause = `AND s.classroom_id = $${params.length}`;
    }

    const result = await pool.query(
      `
      SELECT
        s.week_number,
        COUNT(r.id) FILTER (WHERE r.status = 'present') AS present,
        COUNT(r.id) FILTER (WHERE r.status = 'absent') AS absent,
        COUNT(r.id) FILTER (WHERE r.status = 'late') AS late,
        COUNT(r.id) AS total,
        ROUND(
          (COUNT(r.id) FILTER (WHERE r.status = 'present') * 100.0) / NULLIF(COUNT(r.id), 0),
          2
        ) AS attendance_percent
      FROM attendance_sessions s
      LEFT JOIN attendance_records r ON r.session_id = s.id
      WHERE s.term_id = $1
      ${classroomClause}
      GROUP BY s.week_number
      ORDER BY s.week_number
      `,
      params,
    );

    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading stats");
  }
};

// =============================
// GET ATTENDANCE SESSION
// =============================
exports.getAttendanceSession = async (req, res) => {
  try {
    const { id } = req.params;

    const session = await pool.query(
      `
      SELECT
        a.*,
        c.name AS classroom,
        t.name AS term_name

      FROM attendance_sessions a

      JOIN classrooms c
        ON c.id = a.classroom_id

      JOIN academic_terms t
        ON t.id = a.term_id

      WHERE a.id = $1
      `,
      [id],
    );

    const records = await pool.query(
      `
      SELECT
        u.fullname,
        ar.status

      FROM attendance_records ar

      JOIN users2 u
        ON u.id = ar.student_id

      WHERE ar.session_id = $1

      ORDER BY u.fullname ASC
      `,
      [id],
    );

    res.json({
      session: session.rows[0],
      records: records.rows,
    });
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading attendance session");
  }
};

// =============================
// EXPORT ATTENDANCE PDF
// =============================
exports.exportAttendancePDF = async (req, res) => {
  try {
    const { sessionId } = req.params;

    // const session = await pool.query(
    //   `
    //   SELECT
    //     a.*,
    //     c.name AS classroom,
    //     t.name AS term_name

    //   FROM attendance_sessions a

    //   JOIN classrooms c
    //     ON c.id = a.classroom_id

    //   JOIN academic_terms t
    //     ON t.id = a.term_id

    //   WHERE a.id = $1
    //   `,
    //   [sessionId],
    // );


    const session = await pool.query(
      `
      SELECT
        a.*,
        c.name AS classroom,
        t.name AS term_name,
        s.name AS school_name,
        s.logo_url AS school_logo,
        a.date AS attendance_date
      FROM attendance_sessions a
      JOIN classrooms c ON c.id = a.classroom_id
      JOIN academic_terms t ON t.id = a.term_id
      JOIN schools s ON s.id = t.school_id
      WHERE a.id = $1
      `,
      [sessionId],
    );
    
    const records = await pool.query(
      `
      SELECT
        u.fullname,
        ar.status

      FROM attendance_records ar

      JOIN users2 u
        ON u.id = ar.student_id

      WHERE ar.session_id = $1
      `,
      [sessionId],
    );

    const s = session.rows[0];

    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const company = infoResult.rows[0] || {};

    let rows = "";

    records.rows.forEach((r) => {
      rows += `
      <tr>
        <td>${r.fullname}</td>
        <td>${r.status}</td>
      </tr>
      `;
    });
    
    const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <style>
        body {
          font-family: Arial, sans-serif;
          padding: 30px;
          color: #333;
        }

        .header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          border-bottom: 5px solid #1f4e79;
          padding-bottom: 15px;
          margin-bottom: 25px;
        }

        .logo {
          height: 80px;
          width: 80px;
          object-fit: contain;
        }

        .title h2 {
          margin: 0;
          font-size: 22px;
          color: #1f4e79;
          text-transform: uppercase;
        }

        .title p {
          margin: 2px 0;
          font-size: 13px;
        }

        .title {
          text-align: center;
          flex: 1;
        }

        .info {
          margin-bottom: 20px;
          padding: 10px;
          background: #f4f6f8;
          border-radius: 6px;
          font-size: 14px;
        }

        table {
          width: 100%;
          border-collapse: collapse;
          margin-top: 10px;
        }

        th {
          background: #2c3e50;
          color: white;
          padding: 10px;
          text-align: left;
        }

        td {
          padding: 10px;
          border-bottom: 1px solid #ddd;
        }

        .present {
          color: green;
          font-weight: bold;
        }

        .absent {
          color: red;
          font-weight: bold;
        }

        .footer {
          margin-top: 30px;
          font-size: 12px;
          text-align: center;
          color: #888;
        }
      </style>
    </head>

    <body>

      <div class="header">

        <img class="logo" src="${s.school_logo || "https://via.placeholder.com/80"}" />

        <div class="title">
          <h2>${s.school_name} - Attendance Report</h2>
          <p>${s.classroom} | ${s.term_name}</p>
          <p><b>Attendance Date:</b> ${new Date(s.attendance_date).toDateString()}</p>
        </div>

        <img class="logo" src="${company.logo_url || ""}" />

      </div>

      <div class="info">
        <b>Classroom:</b> ${s.classroom} <br/>
        <b>Term:</b> ${s.term_name} <br/>
        <b>Total Students:</b> ${records.rows.length}
      </div>

      <div style="
        position: fixed;
        top: 40%;
        left: 25%;
        opacity: 0.06;
        font-size: 80px;
        transform: rotate(-30deg);
        color: #000;
      ">
        ${s.school_name}
      </div>

      <table>
        <tr>
          <th>Student Name</th>
          <th>Status</th>
        </tr>

        ${records.rows
          .map(
            (r) => `
          <tr>
            <td>${r.fullname}</td>
            <td class="${r.status === "Present" ? "present" : "absent"}">
              ${r.status}
            </td>
          </tr>
        `,
          )
          .join("")}
      </table>

      <div class="footer">
        Generated by ${company.company_name || ""} School Management System • ${new Date().getFullYear()}
      </div>

    </body>
    </html>
    `;
    
    // const browser = await puppeteer.launch({
    //   headless: true,
    //   args: ["--no-sandbox"],
    // });

    // const page = await browser.newPage();

    // await page.setContent(html);

    // const pdf = await page.pdf({
    //   format: "A4",
    //   printBackground: true,
    // });

    // await browser.close();

    const pdf = await generatePdf(html);

    res.setHeader("Content-Type", "application/pdf");

    const safeClass = s.classroom.replace(/\s+/g, "_");
    const safeDate = new Date(s.attendance_date)
      .toISOString()
      .split("T")[0]; // YYYY-MM-DD format

    const fileName = `attendance_${safeClass}_${s.term_name.replace(/\s+/g, "_")}_${safeDate}.pdf`;

    res.setHeader(
      "Content-Disposition",
      `attachment; filename=${fileName}`,
    );

    res.send(pdf);
  } catch (err) {
    console.error(err);
    res.status(500).send("Error exporting pdf");
  }
};

exports.exportAttendanceExcel = async (req, res) => {
  try {
    const { termId } = req.params;

    if (!termId) {
      return res.status(400).send("Missing term ID");
    }

    const result = await pool.query(
      `
      SELECT
        a.date,
        c.name AS classroom,
        u.fullname,
        ar.status
      FROM attendance_sessions a
      JOIN attendance_records ar ON ar.session_id = a.id
      JOIN users2 u ON u.id = ar.student_id
      JOIN classrooms c ON c.id = a.classroom_id
      WHERE a.term_id = $1
      ORDER BY a.date DESC
      `,
      [termId],
    );
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Attendance Report");

    // HEADER ROW STYLE
    sheet.columns = [
      { header: "Date", key: "date", width: 20 },
      { header: "Classroom", key: "classroom", width: 25 },
      { header: "Student Name", key: "fullname", width: 30 },
      { header: "Status", key: "status", width: 15 },
    ];

    // HEADER STYLE
    sheet.getRow(1).eachCell((cell) => {
      cell.font = { bold: true, color: { argb: "FFFFFF" } };
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "2C3E50" },
      };
      cell.alignment = { vertical: "middle", horizontal: "center" };
    });

    // DATA ROWS
    result.rows.forEach((row) => {
      const added = sheet.addRow(row);

      const statusCell = added.getCell(4);

      if (row.status === "Present") {
        statusCell.font = { color: { argb: "00AA00" }, bold: true };
      } else {
        statusCell.font = { color: { argb: "CC0000" }, bold: true };
      }
    });

    // ADD BORDER TO ALL CELLS
    sheet.eachRow((row) => {
      row.eachCell((cell) => {
        cell.border = {
          top: { style: "thin" },
          left: { style: "thin" },
          bottom: { style: "thin" },
          right: { style: "thin" },
        };
      });
    });

    // AUTO FILTER
    sheet.autoFilter = {
      from: "A1",
      to: "D1",
    };

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );

    res.setHeader(
      "Content-Disposition",
      "attachment; filename=attendance.xlsx",
    );

    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error(err);
    res.status(500).send("Error exporting excel");
  }
};

// =============================
// ANALYTICS & REPORTS — parity with what the platform admin can see about
// a school (adminController.js's getTermAnalytics / downloadSchoolProgressReport
// / reportController.js's downloadClassReport / downloadStudentReport),
// but always scoped to req.session.user.school_id (set by
// middlewares/auth.js's requireSchoolAdmin) rather than trusting a school
// id from the URL — a school admin can only ever pull their own school's
// data through these.
// =============================

// Growth-per-term + retention + totals — same shape as adminController.js's
// getTermAnalytics, feeding the same loadAnalytics() JS pattern.
exports.getTermAnalytics = async (req, res) => {
  try {
    const schoolId = req.session.user.school_id;

    const growth = await pool.query(
      `
      SELECT
        t.id,
        t.name,
        COUNT(e.student_id) as total_students
      FROM academic_terms t
      LEFT JOIN student_term_enrollments e ON e.term_id = t.id
      WHERE t.school_id = $1
      GROUP BY t.id
      ORDER BY t.start_date
      `,
      [schoolId],
    );

    const retention = await pool.query(
      `
      SELECT COUNT(*) as retained_students FROM (
        SELECT student_id
        FROM student_term_enrollments
        WHERE school_id = $1
        GROUP BY student_id
        HAVING COUNT(term_id) > 1
      ) sub
      `,
      [schoolId],
    );

    const totals = await pool.query(
      `
      SELECT
        COUNT(DISTINCT student_id) as total_unique_students,
        COUNT(*) as total_enrollments
      FROM student_term_enrollments
      WHERE school_id = $1
      `,
      [schoolId],
    );

    res.json({
      growth: growth.rows,
      retention: retention.rows[0],
      totals: totals.rows[0],
    });
  } catch (err) {
    console.error(err);
    res.status(500).send("Analytics error");
  }
};

// School-wide summary PDF — same content/layout as adminController.js's
// downloadSchoolProgressReport, scoped to the requesting admin's school.
exports.downloadSchoolProgressReport = async (req, res) => {
  try {
    const schoolId = req.session.user.school_id;

    const schoolRes = await pool.query(
      `SELECT id, name, address, email, phone, created_at FROM schools WHERE id = $1`,
      [schoolId],
    );
    const school = schoolRes.rows[0];
    if (!school) return res.status(404).send("School not found");

    const classRes = await pool.query(
      `SELECT id, name FROM classrooms WHERE school_id = $1 AND archived_at IS NULL ORDER BY name`,
      [schoolId],
    );
    const classrooms = classRes.rows;

    const studentRes = await pool.query(
      `SELECT u.id, u.fullname AS full_name, u.email, c.name AS classroom_name
       FROM user_school us
       JOIN users2 u ON us.user_id = u.id
       LEFT JOIN classrooms c ON us.classroom_id = c.id
       WHERE us.role_in_school = 'student' AND us.school_id = $1 AND u.archived_at IS NULL
       ORDER BY c.name, u.fullname`,
      [schoolId],
    );
    const students = studentRes.rows;

    const teacherRes = await pool.query(
      `SELECT u.id, u.fullname AS full_name, u.email
       FROM user_school us
       JOIN users2 u ON us.user_id = u.id
       WHERE us.role_in_school = 'teacher' AND us.school_id = $1 AND u.archived_at IS NULL
       ORDER BY u.fullname`,
      [schoolId],
    );
    const teachers = teacherRes.rows;

    const studentIds = students.map((s) => s.id);

    const progressRes = studentIds.length
      ? await pool.query(
          `SELECT
             us.user_id,
             COUNT(DISTINCT l.id) AS total_lessons,
             COUNT(DISTINCT ulp.lesson_id) AS completed_lessons
           FROM user_school us
           LEFT JOIN classrooms cls ON us.classroom_id = cls.id
           LEFT JOIN classroom_courses cc ON cc.classroom_id = cls.id
           LEFT JOIN courses c ON c.id = cc.course_id
           LEFT JOIN modules m ON m.course_id = c.id
           LEFT JOIN lessons l ON l.module_id = m.id
           LEFT JOIN user_lesson_progress ulp
             ON ulp.user_id = us.user_id AND ulp.lesson_id = l.id AND ulp.completed_at IS NOT NULL
           WHERE us.role_in_school = 'student' AND us.user_id = ANY($1)
           GROUP BY us.user_id`,
          [studentIds],
        )
      : { rows: [] };

    const progressMap = Object.fromEntries(progressRes.rows.map((p) => [p.user_id, p]));

    const quizRes = studentIds.length
      ? await pool.query(
          `SELECT student_id, AVG(score) AS avg_quiz FROM quiz_submissions WHERE student_id = ANY($1) GROUP BY student_id`,
          [studentIds],
        )
      : { rows: [] };
    const quizMap = Object.fromEntries(quizRes.rows.map((q) => [q.student_id, Math.round(q.avg_quiz)]));

    const assignmentRes = studentIds.length
      ? await pool.query(
          `SELECT student_id, AVG(total) AS avg_assignment FROM assignment_submissions WHERE student_id = ANY($1) GROUP BY student_id`,
          [studentIds],
        )
      : { rows: [] };
    const assignmentMap = Object.fromEntries(
      assignmentRes.rows.map((a) => [a.student_id, Math.round(a.avg_assignment)]),
    );

    const summaryHTML = `
      <div class="summary">
        <h2>🏫 School Summary</h2>
        <table>
          <tr><th>School Name</th><td>${school.name}</td></tr>
          <tr><th>Email</th><td>${school.email || "N/A"}</td></tr>
          <tr><th>Phone</th><td>${school.phone || "N/A"}</td></tr>
          <tr><th>Address</th><td>${school.address || "N/A"}</td></tr>
          <tr><th>Total Classrooms</th><td>${classrooms.length}</td></tr>
          <tr><th>Total Teachers</th><td>${teachers.length}</td></tr>
          <tr><th>Total Students</th><td>${students.length}</td></tr>
          <tr><th>Date Created</th><td>${new Date(school.created_at).toLocaleDateString()}</td></tr>
        </table>
      </div>
    `;

    const teachersHTML = `
      <div class="teachers">
        <h2>👨‍🏫 Teachers</h2>
        ${
          teachers.length
            ? `<table><thead><tr><th>Name</th><th>Email</th></tr></thead><tbody>
                ${teachers.map((t) => `<tr><td>${t.full_name}</td><td>${t.email}</td></tr>`).join("")}
               </tbody></table>`
            : "<p><em>No teachers registered.</em></p>"
        }
      </div>
    `;

    const classesHTML = classrooms
      .map((cls) => {
        const classStudents = students.filter((s) => s.classroom_name === cls.name);
        if (classStudents.length === 0) {
          return `<div class="class-block"><h2>${cls.name}</h2><p><em>No students enrolled.</em></p></div>`;
        }
        return `
          <div class="class-block">
            <h2>📘 ${cls.name}</h2>
            <table>
              <thead>
                <tr><th>Student Name</th><th>Email</th><th>Lessons Completed</th><th>Quiz Avg</th><th>Assignment Avg</th><th>Progress %</th></tr>
              </thead>
              <tbody>
                ${classStudents
                  .map((stu) => {
                    const prog = progressMap[stu.id] || { total_lessons: 0, completed_lessons: 0 };
                    const percent = prog.total_lessons > 0
                      ? Math.round((prog.completed_lessons / prog.total_lessons) * 100)
                      : 0;
                    return `
                      <tr>
                        <td>${stu.full_name}</td>
                        <td>${stu.email}</td>
                        <td>${prog.completed_lessons}/${prog.total_lessons}</td>
                        <td>${quizMap[stu.id] ?? "N/A"}</td>
                        <td>${assignmentMap[stu.id] ?? "N/A"}</td>
                        <td>${percent}%</td>
                      </tr>`;
                  })
                  .join("")}
              </tbody>
            </table>
          </div>
        `;
      })
      .join("");

    const html = `
      <html>
      <head>
        <style>
          body { font-family: Arial, sans-serif; padding: 40px; color: #2c3e50; }
          h1, h2 { color: #2c3e50; }
          h1 { text-align: center; }
          table { width: 100%; border-collapse: collapse; margin-top: 10px; }
          th, td { border: 1px solid #ccc; padding: 6px; font-size: 12px; }
          th { background-color: #34495e; color: white; }
          tr:nth-child(even) { background-color: #f9f9f9; }
          .class-block, .teachers, .summary { margin-top: 30px; }
          .footer { margin-top: 30px; text-align: center; font-size: 10px; color: gray; }
        </style>
      </head>
      <body>
        <h1>${school.name} — School Progress Report</h1>
        <p style="text-align:center; color:gray;">Generated on ${new Date().toLocaleString()}</p>
        ${summaryHTML}
        ${teachersHTML}
        ${classesHTML}
        <div class="footer">© ${new Date().getFullYear()} School Progress Report</div>
      </body>
      </html>
    `;

    const pdf = await generatePdf(html);

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename=${school.name.replace(/\s+/g, "_")}_Summary_Report.pdf`,
    );
    res.send(pdf);
  } catch (err) {
    console.error("Error generating school progress report:", err);
    res.status(500).send("Error generating report");
  }
};

// Whether a term's reports are ready to view yet, and if so, the class
// report + every enrolled student's report for the chosen classroom.
// School admins never generate these themselves — only the platform admin
// does (creating a term, or explicitly marking one "ended", see
// adminController.js's endTerm) — this just reports what's already
// stored (see services/classTermReportStore.js), gated on
// academic_terms.is_ended so a school admin can't see a term's reports
// before the admin has finalized it.
exports.getClassTermReportStatus = async (req, res) => {
  try {
    const schoolId = req.session.user.school_id;
    const { classroomId, termId } = req.params;

    const termCheck = await pool.query(
      "SELECT id, is_ended, ended_at FROM academic_terms WHERE id = $1 AND school_id = $2",
      [termId, schoolId],
    );
    if (!termCheck.rows.length) {
      return res.status(404).json({ success: false, message: "Term not found" });
    }
    const term = termCheck.rows[0];

    const classroomCheck = await pool.query(
      "SELECT id FROM classrooms WHERE id = $1 AND school_id = $2",
      [classroomId, schoolId],
    );
    if (!classroomCheck.rows.length) {
      return res.status(404).json({ success: false, message: "Classroom not found" });
    }

    if (!term.is_ended) {
      return res.json({ success: true, termEnded: false });
    }

    const classReportRes = await pool.query(
      `SELECT id, generated_at FROM class_term_reports
       WHERE school_id = $1 AND classroom_id = $2 AND term_id = $3 AND student_id IS NULL`,
      [schoolId, classroomId, termId],
    );

    const studentsRes = await pool.query(
      `SELECT u.id, u.fullname, u.email, ctr.id AS report_id, ctr.generated_at
       FROM student_term_enrollments ste
       JOIN users2 u ON u.id = ste.student_id
       LEFT JOIN class_term_reports ctr
         ON ctr.school_id = $1 AND ctr.classroom_id = $2 AND ctr.term_id = $3 AND ctr.student_id = u.id
       WHERE ste.term_id = $3 AND ste.classroom_id = $2
       ORDER BY u.fullname`,
      [schoolId, classroomId, termId],
    );

    res.json({
      success: true,
      termEnded: true,
      endedAt: term.ended_at,
      classReport: classReportRes.rows[0] || null,
      students: studentsRes.rows,
    });
  } catch (err) {
    console.error("Error checking report status:", err);
    res.status(500).json({ success: false, message: "Error checking report status" });
  }
};

// Reports the platform admin generated for this school (from
// views/admin/classroom-dashboard.ejs) and that got persisted to
// class_term_reports (see services/classTermReportStore.js) — a school
// admin views the same stored copy here rather than regenerating it
// themselves. Regenerating on the admin side replaces the stored row, so
// this list always reflects the latest version.
exports.listStoredReports = async (req, res) => {
  try {
    const schoolId = req.session.user.school_id;
    const reports = await listReportsForSchool(schoolId);
    res.json({ success: true, reports });
  } catch (err) {
    console.error("Error listing stored reports:", err);
    res.status(500).json({ success: false, message: "Error loading reports" });
  }
};

exports.downloadStoredReport = async (req, res) => {
  try {
    const schoolId = req.session.user.school_id;
    const report = await getReportById(req.params.id);
    if (!report || report.school_id !== schoolId) {
      return res.status(404).send("Report not found");
    }
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${report.filename}"`);
    res.send(report.pdf);
  } catch (err) {
    console.error("Error downloading stored report:", err);
    res.status(500).send("Error downloading report");
  }
};

exports.getClassroomDashboard = async (req, res) => {
  try {
    const schoolId = req.session.user.school_id;
    const { classroomId } = req.params;
    const requestedTermId = req.query.term_id ? Number(req.query.term_id) : null;

    const result = await computeClassroomTermAnalytics(schoolId, classroomId, requestedTermId);
    if (!result) return res.status(404).send("Classroom not found");

    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const info = infoResult.rows[0] || {};

    // Ended-term lock panel: for each roster student, the same prorated
    // price a student would see/pay for themselves — read-only here.
    // Reactivation itself is a platform-admin action (see
    // classroomAnalyticsController.reactivateStudentTerm), not something
    // the school admin can trigger.
    //
    // Batched (see getLockedStudentsForRoster) rather than one lock
    // check per student — this DB has real per-query network latency,
    // and a sequential per-student chain turns a large roster into a
    // painfully slow page load.
    let lockedStudents = [];
    if (result.selectedTerm && result.selectedTerm.is_ended) {
      const studentIds = result.studentMetrics.map((stu) => stu.id);
      const lockedByStudent = await getLockedStudentsForRoster(studentIds, classroomId, result.selectedTerm.id);
      lockedStudents = result.studentMetrics
        .filter((stu) => lockedByStudent.has(stu.id))
        .map((stu) => ({ id: stu.id, fullname: stu.fullname, priceInfo: lockedByStudent.get(stu.id) }));
    }

    res.render("school-admin/classroomDashboard", {
      ...result,
      info,
      users: req.session.user,
      lockedStudents,
    });
  } catch (err) {
    console.error("Error loading classroom dashboard:", err);
    res.status(500).send("Server error");
  }
};

exports.exportClassroomSummary = async (req, res) => {
  try {
    const schoolId = req.session.user.school_id;
    const { classroomId } = req.params;
    const requestedTermId = req.query.term_id ? Number(req.query.term_id) : null;

    const result = await computeClassroomTermAnalytics(schoolId, classroomId, requestedTermId);
    if (!result) return res.status(404).send("Classroom not found");

    const html = buildClassroomAnalyticsPdfHtml(result);
    const pdf = await generatePdf(html);

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename=${result.classroom.name}-analytics.pdf`
    );
    res.send(pdf);
  } catch (err) {
    console.error("Error exporting classroom summary:", err);
    res.status(500).send("Server error");
  }
};

// Attendance summary for a term: every classroom's session log (week,
// date, status, note) plus a student x week attendance matrix built from
// the same sessions. "Note" is whatever text was entered when attendance
// was taken for that session (attendance_sessions.note) — there's no
// separate "curriculum covered this week" table in the schema, so this
// is the closest real record of "what happened that week" the database
// actually has.
exports.getAttendanceSummary = async (req, res) => {
  try {
    const schoolId = req.session.user.school_id;
    const { term_id } = req.query;

    if (!term_id) {
      return res.status(400).json({ success: false, message: "term_id is required" });
    }

    const termCheck = await pool.query(
      "SELECT id, name FROM academic_terms WHERE id = $1 AND school_id = $2",
      [term_id, schoolId],
    );
    if (!termCheck.rows.length) {
      return res.status(404).json({ success: false, message: "Term not found" });
    }

    const sessionsRes = await pool.query(
      `SELECT s.classroom_id, c.name AS classroom_name, s.week_number, s.date, s.session_status, s.note
       FROM attendance_sessions s
       JOIN classrooms c ON c.id = s.classroom_id
       WHERE s.term_id = $1 AND s.school_id = $2
       ORDER BY c.name, s.week_number`,
      [term_id, schoolId],
    );

    const recordsRes = await pool.query(
      `SELECT s.classroom_id, s.week_number, r.student_id, u.fullname AS student_name, r.status
       FROM attendance_sessions s
       JOIN attendance_records r ON r.session_id = s.id
       JOIN users2 u ON u.id = r.student_id
       WHERE s.term_id = $1 AND s.school_id = $2`,
      [term_id, schoolId],
    );

    const classroomsMap = {};
    sessionsRes.rows.forEach((s) => {
      if (!classroomsMap[s.classroom_id]) {
        classroomsMap[s.classroom_id] = {
          classroomId: s.classroom_id,
          classroomName: s.classroom_name,
          sessions: [],
          weekSet: new Set(),
          studentsMap: {},
        };
      }
      const cls = classroomsMap[s.classroom_id];
      cls.sessions.push({
        week: s.week_number,
        date: s.date,
        status: s.session_status,
        note: s.note || "",
      });
      cls.weekSet.add(s.week_number);
    });

    recordsRes.rows.forEach((r) => {
      const cls = classroomsMap[r.classroom_id];
      if (!cls) return;
      if (!cls.studentsMap[r.student_id]) {
        cls.studentsMap[r.student_id] = { id: r.student_id, name: r.student_name, weeks: {} };
      }
      cls.studentsMap[r.student_id].weeks[r.week_number] = r.status;
    });

    const classrooms = Object.values(classroomsMap).map((c) => ({
      classroomId: c.classroomId,
      classroomName: c.classroomName,
      sessions: c.sessions.sort((a, b) => a.week - b.week),
      weeks: Array.from(c.weekSet).sort((a, b) => a - b),
      students: Object.values(c.studentsMap).sort((a, b) => a.name.localeCompare(b.name)),
    }));

    res.json({ success: true, termName: termCheck.rows[0].name, classrooms });
  } catch (err) {
    console.error("Error loading attendance summary:", err);
    res.status(500).json({ success: false, message: "Error loading attendance summary" });
  }
};

// Read-only view of a student's Portfolio/CV, scoped to the school admin's
// OWN school — req.schoolId is resolved by this router's auth middleware
// (middlewares/auth.js), never trusted from the request itself. Same
// data/template shape as the platform admin's and parent's read-only
// copies, just this role's own header/nav chrome.
exports.viewStudentPortfolio = async (req, res) => {
  try {
    const { id } = req.params;
    const ownership = await pool.query(
      `SELECT 1 FROM user_school WHERE user_id = $1 AND school_id = $2 AND role_in_school = 'student'`,
      [id, req.schoolId]
    );
    if (!ownership.rows.length) return res.status(403).send("This student isn't in your school.");

    const studentRes = await pool.query(
      `SELECT id, fullname, avatar_url, profile_picture, xp FROM users2 WHERE id = $1`,
      [id]
    );
    const student = studentRes.rows[0];
    if (!student) return res.status(404).send("Student not found");

    const [portfolioData, streak] = await Promise.all([
      portfolioService.getPortfolioData(id, { courseId: req.query.courseId }),
      getStudentStreak(id),
    ]);
    const levelInfo = getLevelForXp(student.xp || 0);

    res.render("school-admin/studentPortfolio", { student, portfolioData, levelInfo, streak });
  } catch (err) {
    console.error("School admin view student portfolio error:", err.message);
    res.status(500).send("Failed to load this student's portfolio.");
  }
};

exports.downloadStudentPortfolioPdf = async (req, res) => {
  try {
    const { id } = req.params;
    const ownership = await pool.query(
      `SELECT 1 FROM user_school WHERE user_id = $1 AND school_id = $2 AND role_in_school = 'student'`,
      [id, req.schoolId]
    );
    if (!ownership.rows.length) return res.status(403).send("This student isn't in your school.");

    const studentRes = await pool.query(
      `SELECT fullname, avatar_url, profile_picture FROM users2 WHERE id = $1`,
      [id]
    );
    const student = studentRes.rows[0];
    if (!student) return res.status(404).send("Student not found");

    const pdf = await portfolioService.renderPortfolioPdf({
      studentId: id,
      displayName: student.fullname,
      avatarUrl: student.avatar_url || student.profile_picture || null,
      courseId: req.query.courseId,
    });

    const safeName = (student.fullname || "Portfolio").replace(/[^\w\-]+/g, "_");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${safeName}-Portfolio.pdf"`);
    res.send(pdf);
  } catch (err) {
    console.error("downloadStudentPortfolioPdf (school admin) error:", err.message);
    res.status(500).send("Couldn't generate this portfolio PDF right now — please try again shortly.");
  }
};