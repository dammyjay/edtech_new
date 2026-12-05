// cron/schoolInsightsWeeklyJob.js
//
// Proactive weekly AI insight for school admins — flags students with
// zero quiz activity in the last 7 days, across every classroom of a
// school's active term, and pushes ONE AI-summarized alert per school
// (not per classroom) to that school's admin + every platform admin.
//
// Modeled on cron/parentAtRiskAlert.js's scan-loop shape, but scoped to
// a rolling 7-day window rather than that job's all-time at-risk metric
// (services/classroomTermAnalyticsService.js's completionPercent/quizAvg
// are cumulative since term start, not "did anything happen this week"),
// and reuses services/schoolEventNotifier.js's dispatch() for delivery
// instead of re-implementing the recipient-resolution + fire-and-forget
// notify/email pattern.

const cron = require("node-cron");
const pool = require("../models/db");
const { generateWeeklyInsight } = require("../services/schoolInsightsAIService");
const { dispatch, getPlatformAdmins } = require("../services/schoolEventNotifier");

const SCHOOL_ADMIN_BASE_URL = "https://acad.jkthub.com/school-admin";
const ADMIN_BASE_URL = "https://acad.jkthub.com/admin";

// Only flags students who've gone quiet while most of their classmates
// are still showing up — if nearly the whole school is inactive this
// week (a holiday week, a between-terms lull, etc.), that's a different
// kind of problem and an "everyone is inactive" alert every Monday
// would just be noise the school admin learns to ignore. Verified
// against real data: without this guard, several real schools had
// 90-100% of their roster flagged in the same week, which would make
// the alert meaningless rather than a genuinely targeted signal.
const MAX_FLAGGED_FRACTION = 0.7;

async function getFlaggedStudentsForSchool(schoolId, termId) {
  const totalRes = await pool.query(
    `SELECT COUNT(*) FROM student_term_enrollments ste
     JOIN users2 u ON u.id = ste.student_id
     WHERE ste.term_id = $1 AND u.archived_at IS NULL AND ste.classroom_id IN (
       SELECT id FROM classrooms WHERE school_id = $2
     )`,
    [termId, schoolId]
  );
  const totalEnrolled = Number(totalRes.rows[0].count);
  if (totalEnrolled === 0) return [];

  const res = await pool.query(
    `SELECT u.id, u.fullname, c.name AS classroom_name
     FROM student_term_enrollments ste
     JOIN users2 u ON u.id = ste.student_id
     JOIN classrooms c ON c.id = ste.classroom_id
     WHERE ste.term_id = $1 AND c.school_id = $2 AND u.archived_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM quiz_submissions qs
         WHERE qs.student_id = u.id AND qs.created_at >= NOW() - INTERVAL '7 days'
       )
     ORDER BY c.name, u.fullname`,
    [termId, schoolId]
  );

  if (res.rows.length / totalEnrolled >= MAX_FLAGGED_FRACTION) return [];

  return res.rows.map((r) => ({ id: r.id, fullname: r.fullname, classroomName: r.classroom_name }));
}

async function runSchoolInsightsWeeklyJob() {
  try {
    const schoolsRes = await pool.query(
      `SELECT DISTINCT s.id AS school_id, s.name AS school_name, s.created_by AS school_admin_id, t.id AS term_id
       FROM schools s
       JOIN academic_terms t ON t.school_id = s.id AND t.is_active = true`
    );
    console.log(`School insights: scanning ${schoolsRes.rows.length} school(s) with an active term...`);

    const platformAdmins = await getPlatformAdmins();
    let sentCount = 0;

    for (const school of schoolsRes.rows) {
      try {
        const flaggedStudents = await getFlaggedStudentsForSchool(school.school_id, school.term_id);
        if (!flaggedStudents.length) continue;

        const { headline, lines } = await generateWeeklyInsight({
          schoolName: school.school_name,
          flaggedStudents,
        });

        const schoolAdminRes = school.school_admin_id
          ? await pool.query(`SELECT id, email, fullname FROM users2 WHERE id = $1`, [school.school_admin_id])
          : { rows: [] };

        await dispatch({
          recipients: [...schoolAdminRes.rows, ...platformAdmins],
          title: `📌 ${headline}`,
          message: lines.join("<br>"),
          type: "school_weekly_insight",
          urlFor: (r) =>
            r.id === school.school_admin_id
              ? `${SCHOOL_ADMIN_BASE_URL}/dashboard`
              : `${ADMIN_BASE_URL}/schools/${school.school_id}`,
        });
        sentCount++;
      } catch (err) {
        console.error(`School insights failed for school ${school.school_id}:`, err.message);
      }
    }

    console.log(`School insights: sent ${sentCount} weekly insight(s).`);
  } catch (err) {
    console.error("School insights weekly job failed:", err);
  }
}

// 09:00 every Monday — start of week, ahead of the existing Wednesday
// parent at-risk alert so the school admin hears first.
cron.schedule("0 9 * * 1", runSchoolInsightsWeeklyJob);

module.exports = { runSchoolInsightsWeeklyJob };
