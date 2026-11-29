// middlewares/auth.js

const pool = require("../models/db");

// Every "not logged in yet" redirect anywhere in this codebase should go
// through here instead of a bare res.redirect("/admin/login") — it
// preserves the page the user was actually trying to reach
// (req.originalUrl) as ?redirect=, which controllers/adminController.js's
// login() already reads and round-trips (views/admin/login.ejs's form
// action re-embeds it too). Before this, every middleware below either
// dropped that URL entirely or, worse, 403'd a simply-logged-out visitor
// instead of sending them to log in — the actual cause of "redirect from
// email requires login, then dumps me on my dashboard instead of the
// content" reported on this platform.
//
// Only attaches ?redirect= for a GET request — replaying a POST/PUT/
// DELETE as a GET after login wouldn't re-run the original action anyway
// (the form body is gone), and some of those routes have no GET handler
// at all, which would 404 instead of just going to login. This is what
// makes it safe to use as a drop-in replacement for every bare
// res.redirect("/admin/login") across the app, GET or not, without
// auditing each call site's HTTP method individually.
function redirectToLogin(req, res) {
  if (req.method === "GET") {
    return res.redirect("/admin/login?redirect=" + encodeURIComponent(req.originalUrl));
  }
  return res.redirect("/admin/login");
}

function ensureAuthenticated(req, res, next) {
  if (req.isAuthenticated && req.isAuthenticated()) {
    return next();
  }
  if (req.user) {
    return next();
  }
  return redirectToLogin(req, res);
}

function ensureParent(req, res, next) {
  if (req.session.user && req.session.user.role === "parent") {
    return next();
  }
  if (!req.session.user) {
    return redirectToLogin(req, res);
  }
  return res.status(403).send("Access denied");
}

function ensureTeacher(req, res, next) {
  if (req.session.user && req.session.user.role === "teacher") {
    return next();
  }
  if (!req.session.user) {
    return redirectToLogin(req, res);
  }
  return res.status(403).send("Access denied");
}

// Was previously gated on req.isAuthenticated() — a Passport.js method
// this app never sets up (no passport anywhere in app.js; every other
// login check in this file, e.g. ensureParent/ensureTeacher directly
// above, correctly reads req.session.user instead). req.isAuthenticated
// is simply undefined here, so `req.isAuthenticated && req.isAuthenticated()`
// was always falsy and this middleware redirected EVERY request to
// /admin/login regardless of session state — silently blocking every
// route that used it (instructor course/module/lesson creation in
// routes/instructor.js, and the new award/class-report routes). Fixed
// to match the same req.session.user pattern its siblings already use
// correctly.
function ensureInstructorOrAdmin(req, res, next) {
  if (
    req.session.user &&
    (req.session.user.role === "instructor" || req.session.user.role === "admin")
  ) {
    return next();
  }
  return redirectToLogin(req, res);
}

// Same req.isAuthenticated() bug as ensureInstructorOrAdmin used to have
// (see comment above it) — this app has no Passport.js, so that check was
// always falsy. routes/adminRoutes.js imports this as `ensureAdmin`, which
// didn't even exist as an export, so the import silently resolved to
// undefined and no middleware ever actually ran on any /admin/* route.
// Fixed to match req.session.user, and now actually exported.
function ensureAdmin(req, res, next) {
  if (req.session.user && req.session.user.role === "admin") {
    return next();
  }
  return redirectToLogin(req, res);
}

// Gate for every /school-admin/* route. Two things were previously missing
// here: (1) nothing verified the logged-in user is actually a school_admin
// — any authenticated session could reach these routes; (2) login
// (controllers/adminController.js) only ever stores
// { id, email, role, profile_picture } in req.session.user, so
// req.session.user.school_id was ALWAYS undefined — every controller
// function that read it directly (approveUser, approveAllUsers,
// rejectUser, getQuotes, getTerms, attendancePage, getQuoteDetails,
// getPaymentHistory, getWeeklyAttendanceStats) was silently broken for
// every school admin, every time. Resolving the school here once, on
// every request, fixes both: it 403s non-school-admins, 404s a
// school-admin account with no school row, and — for legitimate
// requests — populates req.session.user.school_id (and req.schoolId /
// req.schoolName) before any controller runs.
async function requireSchoolAdmin(req, res, next) {
  // A platform admin can temporarily "act as" a given school's admin
  // (see adminController.js's actAsSchoolAdmin, POST
  // /admin/schools/:id/act-as-school-admin) without their own account's
  // role ever changing — req.session.actingAsSchoolId is the only thing
  // that records this, and only an "admin" session can set it. Resolved
  // here first, before the normal school_admin path below, so it reaches
  // the exact same req.schoolId/req.schoolName every real school_admin
  // request gets — every controller in schoolAdminController.js reads
  // those, never the role directly, so this is otherwise invisible to
  // the rest of the app. res.locals.actingAsAdmin lets any view show a
  // "you're acting as X" banner without each controller having to pass
  // it through explicitly (same pattern as res.locals.csrfToken).
  if (req.session.user && req.session.user.role === "admin" && req.session.actingAsSchoolId) {
    try {
      const result = await pool.query(
        "SELECT id, name FROM schools WHERE id = $1",
        [req.session.actingAsSchoolId]
      );
      if (!result.rows.length) {
        req.session.actingAsSchoolId = null;
        return res.status(404).send("That school no longer exists");
      }
      req.session.user.school_id = result.rows[0].id;
      req.schoolId = result.rows[0].id;
      req.schoolName = result.rows[0].name;
      res.locals.actingAsAdmin = true;
      return next();
    } catch (err) {
      console.error("requireSchoolAdmin (acting-as) error:", err);
      return res.status(500).send("Server error");
    }
  }

  if (!req.session.user) {
    return redirectToLogin(req, res);
  }
  if (req.session.user.role !== "school_admin") {
    return res.status(403).send("Access denied");
  }
  try {
    const result = await pool.query(
      "SELECT id, name FROM schools WHERE created_by = $1 LIMIT 1",
      [req.session.user.id]
    );
    if (!result.rows.length) {
      return res.status(404).send("No school found for this admin account");
    }
    req.session.user.school_id = result.rows[0].id;
    req.schoolId = result.rows[0].id;
    req.schoolName = result.rows[0].name;
    res.locals.actingAsAdmin = false;
    return next();
  } catch (err) {
    console.error("requireSchoolAdmin error:", err);
    return res.status(500).send("Server error");
  }
}

module.exports = {
  redirectToLogin,
  ensureAuthenticated,
  ensureParent,
  ensureTeacher,
  ensureInstructorOrAdmin,
  ensureAdmin,
  requireSchoolAdmin,
};

