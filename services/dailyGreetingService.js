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

// Small, curated list per role — powers ONLY the daily greeting's popup,
// kept short on purpose so that stays scannable. Every URL here was
// confirmed real (not guessed) via a full platform route audit. That
// same audit caught real bugs in an earlier version of this list:
// /school-admin/classrooms 500s (view file doesn't exist on disk —
// dead code), /school-admin/terms and /school-admin/quotes are
// redirect-only dead ends (their own controller comments say so), and
// the earlier teacher/instructor "Grading Queue"/"Students"/"Reports"
// entries pointed at AJAX-fragment routes that render as bare, unstyled,
// nav-less content when visited directly, not real pages. Fixed below
// using only destinations confirmed to res.render a full page with a
// header include. See ROLE_ALL_DESTINATIONS for the comprehensive list
// voice navigation actually matches against.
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
  // Teacher has exactly ONE real standalone page — confirmed by the
  // route file's own comment ("dashboard.ejs (the only standalone page
  // this router renders) ... every other view is an AJAX section
  // fragment") and by checking every other .ejs it renders for a header
  // include/doctype. Not an oversight — a real platform limitation.
  teacher: [{ label: "Open Dashboard", url: "/teacher/dashboard" }],
  instructor: [
    { label: "Open Dashboard", url: "/instructor/dashboard" },
    { label: "Chat Conversations", url: "/instructor/chats" },
  ],
  // Unlike teacher/instructor, school admin's dashboard genuinely DOES
  // read ?section= on load (confirmed: views/school-admin/dashboard.ejs
  // reads URLSearchParams and fetches the matching section) — so these
  // deep links actually work, unlike the dead routes they replace.
  school_admin: [
    { label: "Pending Approvals", url: "/school-admin/dashboard?section=approvals" },
    { label: "Classrooms", url: "/school-admin/dashboard?section=classrooms" },
    { label: "Final Reports", url: "/school-admin/dashboard?section=classroom-reports" },
  ],
  admin: [
    { label: "Schools Overview", url: "/admin/schools" },
    { label: "Reminders", url: "/admin/reminders" },
    { label: "Students", url: "/admin/students" },
  ],
};

// Comprehensive, verified-real destination list per role — used ONLY by
// the voice assistant's matching (public/js/voiceAssistant.js, both the
// free keyword pass and the AI-fallback pass in
// services/voiceCommandAIService.js), not shown in the greeting popup.
// Every entry was checked against the actual route file and controller:
// a GET route, handler calls res.render (never res.json/a redirect-only
// stub), the rendered view is a full page (includes a header partial,
// not a bare AJAX fragment), and no required path parameter lacks a
// sensible default. Routes needing a specific record id (a classroom,
// a student, a quiz submission, a specific child) are excluded — "go to
// any page" is bounded by what's actually a single, addressable
// destination, not by an arbitrary cut I made.
const ROLE_ALL_DESTINATIONS = {
  student: [
    { label: "Dashboard", url: "/student/dashboard" },
    { label: "My Courses", url: "/student/courses" },
    { label: "Arcade", url: "/student/arcade" },
    { label: "Classroom", url: "/student/classroom" },
    { label: "Teachers", url: "/student/teacher" },
    { label: "My Profile", url: "/student/dashboard?section=profile" },
    { label: "My Progress", url: "/student/dashboard?section=progress" },
    { label: "My Portfolio", url: "/student/dashboard?section=portfolio" },
    { label: "Classroom Overview", url: "/student/dashboard?section=classroom" },
    { label: "My Teacher", url: "/student/dashboard?section=teacher" },
    { label: "My Instructors", url: "/student/dashboard?section=instructors" },
    { label: "Peer Review", url: "/student/dashboard?section=peer-review" },
    { label: "Skill Tree", url: "/student/dashboard?section=skill-tree" },
    { label: "Leaderboard", url: "/student/dashboard?section=leaderboard" },
    { label: "Shop", url: "/student/dashboard?section=shop" },
  ],
  parent: [{ label: "Dashboard", url: "/parent/dashboard" }],
  teacher: [{ label: "Dashboard", url: "/teacher/dashboard" }],
  instructor: [
    { label: "Dashboard", url: "/instructor/dashboard" },
    { label: "Chat Conversations", url: "/instructor/chats" },
  ],
  school_admin: [
    { label: "Dashboard", url: "/school-admin/dashboard" },
    { label: "Overview", url: "/school-admin/dashboard?section=overview" },
    { label: "Teachers", url: "/school-admin/dashboard?section=teachers" },
    { label: "Students", url: "/school-admin/dashboard?section=students" },
    { label: "Classrooms", url: "/school-admin/dashboard?section=classrooms" },
    { label: "Pending Approvals", url: "/school-admin/dashboard?section=approvals" },
    { label: "Quotes", url: "/school-admin/dashboard?section=quotes" },
    { label: "Payments", url: "/school-admin/dashboard?section=payments" },
    { label: "Classroom Courses", url: "/school-admin/dashboard?section=classroom-courses" },
    { label: "Terms", url: "/school-admin/dashboard?section=terms" },
    { label: "Attendance", url: "/school-admin/dashboard?section=attendance" },
    { label: "Lesson Tasks", url: "/school-admin/dashboard?section=lesson-tasks" },
    { label: "Final Reports", url: "/school-admin/dashboard?section=classroom-reports" },
  ],
  admin: [
    { label: "Dashboard", url: "/admin/dashboard" },
    { label: "Analytics", url: "/admin/analytics" },
    { label: "Email Log", url: "/admin/email-log" },
    { label: "Students", url: "/admin/students" },
    { label: "Admin Profile", url: "/admin/profile" },
    { label: "Schools", url: "/admin/schools" },
    { label: "School Courses", url: "/admin/school-courses" },
    { label: "Quotes", url: "/admin/quotes" },
    { label: "Parent Invoices", url: "/admin/parent-invoices" },
    { label: "Career Pathways", url: "/admin/pathways" },
    { label: "Courses", url: "/admin/courses" },
    { label: "Benefits", url: "/admin/benefits" },
    { label: "Pricing Plans", url: "/admin/pricing-plans" },
    { label: "Events", url: "/admin/events" },
    { label: "Guides", url: "/admin/guides" },
    { label: "Module Feedback Surveys", url: "/admin/module-survey" },
    { label: "Project Gallery Moderation", url: "/admin/project-gallery" },
    { label: "Company Info", url: "/admin/company" },
    { label: "Database Tables", url: "/admin/db" },
    { label: "Newsletters", url: "/admin/newsletters" },
    { label: "Announcements", url: "/admin/announcements" },
    { label: "Lab Assets", url: "/admin/lab-assets" },
    { label: "Arduino Components", url: "/admin/arduino-components" },
    { label: "Manage FAQs", url: "/admin/faqs" },
    { label: "Manage Testimonies", url: "/admin/testimonies" },
    { label: "Feedback", url: "/admin/feedback" },
    { label: "Archive", url: "/admin/archive" },
    { label: "Reminders", url: "/admin/reminders" },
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

function getAllDestinationsForRole(role) {
  return ROLE_ALL_DESTINATIONS[normalizeRole(role)] || ROLE_ALL_DESTINATIONS.student;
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
  ROLE_ALL_DESTINATIONS,
  normalizeRole,
  getSuggestionsForRole,
  getAllDestinationsForRole,
  claimDailyGreeting,
  getContextLine,
  generateGreetingText,
};
