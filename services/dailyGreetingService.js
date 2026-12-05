// services/dailyGreetingService.js
//
// Once-per-day spoken greeting + role-aware quick links, for every role.
// Delivered via GET /assistant/context (routes/assistantRoutes.js),
// called once by public/js/dailyGreeting.js on every page load — fires
// on whichever page a user happens to load first that day, not tied to
// the login event itself (req.session.justLoggedIn means "once per
// login," a different thing, already used for the install-prompt).
//
// ROLE_SUGGESTIONS is also the single source of truth the tap-to-talk
// voice assistant (public/js/voiceAssistant.js) matches a spoken
// command against for navigation — one list, two consumers.

const pool = require("../models/db");
const { askTutor } = require("../utils/ai");
const { getStudentStreak } = require("./streakService");

// Every URL here was confirmed real (not guessed) before shipping —
// several first drafts pointed at ?section= deep links that turned out
// not to auto-activate on initial page load for teacher/instructor
// (no URLSearchParams handling found anywhere in their dashboards), and
// at a generic parent "portfolio" section that doesn't exist (a child's
// portfolio is its own per-child route, /parent/child/:id/portfolio,
// not addressable without already knowing which child). Where a role's
// dashboard doesn't actually support deep-linking into a sub-section,
// the suggestion honestly just opens that dashboard rather than
// promising a one-click jump that wouldn't work.
const ROLE_SUGGESTIONS = {
  student: [
    { label: "Portfolio", url: "/student/dashboard?section=portfolio" },
    { label: "Shop", url: "/student/dashboard?section=shop" },
    { label: "Leaderboard", url: "/student/dashboard?section=leaderboard" },
  ],
  // Parent genuinely has only one addressable destination without
  // already knowing a specific child/quiz/assignment id — every other
  // parent route takes a :childId or similar, confirmed by reading
  // routes/userRoutes.js, not assumed.
  parent: [{ label: "Open Dashboard", url: "/parent/dashboard" }],
  teacher: [
    { label: "Open Dashboard", url: "/teacher/dashboard" },
    { label: "Grading Queue", url: "/teacher/grading" },
  ],
  instructor: [
    { label: "Open Dashboard", url: "/instructor/dashboard" },
    { label: "Students", url: "/instructor/students" },
    { label: "Reports", url: "/instructor/reports" },
    { label: "Grading Queue", url: "/instructor/grading" },
  ],
  school_admin: [
    { label: "Classrooms", url: "/school-admin/classrooms" },
    { label: "Terms", url: "/school-admin/terms" },
    { label: "Quotes", url: "/school-admin/quotes" },
    { label: "Term Analytics", url: "/school-admin/term-analytics" },
  ],
  admin: [
    { label: "Schools Overview", url: "/admin/schools" },
    { label: "Reminders", url: "/admin/reminders" },
    { label: "Students", url: "/admin/students" },
    { label: "Quotes", url: "/admin/quotes" },
    { label: "Pricing Plans", url: "/admin/pricing-plans" },
    { label: "Newsletters", url: "/admin/newsletters" },
    { label: "FAQs", url: "/admin/faqs" },
    { label: "Analytics", url: "/admin/analytics" },
  ],
};

// Student accounts show up under a few different role strings elsewhere
// in this codebase (student/user/individual_student) — normalize here
// so the suggestion list and voice matching work regardless of which.
function normalizeRole(role) {
  if (role === "user" || role === "individual_student") return "student";
  return role;
}

function getSuggestionsForRole(role) {
  return ROLE_SUGGESTIONS[normalizeRole(role)] || ROLE_SUGGESTIONS.student;
}

// Atomic claim — only the first request of the day for this user
// succeeds; every later request that same day returns no row.
async function claimDailyGreeting(userId) {
  const res = await pool.query(
    `UPDATE users2 SET last_greeted_date = CURRENT_DATE
     WHERE id = $1 AND (last_greeted_date IS NULL OR last_greeted_date <> CURRENT_DATE)
     RETURNING id`,
    [userId]
  );
  return res.rowCount > 0;
}

// One cheap, already-proven-elsewhere query per role — never a new,
// heavier recompute. Parent/teacher/instructor get no contextLine in
// v1 (nothing cheap and real to say yet) rather than a fabricated one.
async function getContextLine(userId, role) {
  const normalized = normalizeRole(role);

  if (normalized === "student") {
    const { currentStreak } = await getStudentStreak(userId);
    return currentStreak > 0 ? `on a ${currentStreak}-day learning streak` : null;
  }

  if (normalized === "school_admin") {
    const schoolRes = await pool.query(`SELECT id FROM schools WHERE created_by = $1`, [userId]);
    const schoolId = schoolRes.rows[0]?.id;
    if (!schoolId) return null;
    const pendingRes = await pool.query(
      `SELECT COUNT(*) FROM user_school WHERE school_id = $1 AND approved = false`,
      [schoolId]
    );
    const count = parseInt(pendingRes.rows[0].count, 10);
    return count > 0 ? `${count} pending approval${count === 1 ? "" : "s"} waiting` : null;
  }

  if (normalized === "admin") {
    const res = await pool.query(`SELECT COUNT(*) FROM users2 WHERE created_at >= NOW() - INTERVAL '7 days'`);
    const count = parseInt(res.rows[0].count, 10);
    return count > 0 ? `${count} new signup${count === 1 ? "" : "s"} this week` : null;
  }

  return null;
}

function fallbackGreeting(fullname) {
  const name = fullname ? `, ${fullname}` : "";
  return `Welcome back${name}! What would you like to do today?`;
}

// Returns a plain string — never throws.
async function generateGreetingText({ fullname, role, contextLine }) {
  if (!contextLine) return fallbackGreeting(fullname);

  const prompt = `
Write a short (1 sentence), warm, spoken greeting for ${fullname || "a user"} logging into an online learning platform as a ${role}.

REAL CONTEXT (ground truth — never invent anything beyond this): ${contextLine}

End with a short, friendly version of "what would you like to do today?"

Return plain text only, no markdown, no quotes around it.
`;

  try {
    const result = await askTutor({ question: prompt, maxTokens: 80 });
    const cleaned = String(result || "").replace(/```/g, "").trim();
    return cleaned || fallbackGreeting(fullname);
  } catch (err) {
    console.error("dailyGreetingService generateGreetingText error:", err.message);
    return fallbackGreeting(fullname);
  }
}

module.exports = {
  ROLE_SUGGESTIONS,
  normalizeRole,
  getSuggestionsForRole,
  claimDailyGreeting,
  getContextLine,
  generateGreetingText,
};
