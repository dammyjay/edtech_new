// controllers/contentLinkController.js
//
// GET /go/:type/:id — a stable, shareable deep link an instructor/admin can
// copy for a lesson/module/course and hand to a student. Deliberately NOT
// gated by any of middlewares/auth.js's role middlewares (it has to work
// for a logged-out visitor first) — it does its own login/access check and
// then redirects to wherever that content actually lives:
//   lesson  -> the dashboard's existing focused-module+auto-open-lesson view
//              (the real lesson "page" is just a JSON API, not a navigable
//              page — /student/dashboard?...&openLesson=X is the real one,
//              same URL shape dashboard.ejs's own "jump to this lesson"
//              button already builds at ~line 2850)
//   module  -> /student/modules/:id (a real page; hardened with the same
//              access check below, since it previously had none at all)
//   course  -> /student/dashboard?section=module&courseId=X (the module
//              grid — there's no dedicated course page in this app)
// Assignments are intentionally NOT included: /student/assignments/:id is a
// JSON API, not a page, so there's nothing sensible to redirect a browser
// to yet.
//
// Every request first renders a link-preview page (views/contentLinkPreview
// .ejs) carrying Open Graph / Twitter Card tags describing the content,
// REGARDLESS of login state — a lesson/module/course title isn't sensitive,
// and the whole point is that whoever the link gets sent to can see what it
// is before clicking, in WhatsApp/Slack/iMessage/etc.'s own link-preview
// unfurl. That page's <meta http-equiv="refresh"> (plus a visible fallback
// link, for the rare client that ignores it) forwards a REAL visitor on to
// ?proceed=1 almost instantly, which is what actually runs the login/access
// check below — a link-preview crawler only ever fetches a page once and
// never executes a refresh/redirect, so it only ever sees the preview, and
// never triggers (or needs) a login prompt.
const pool = require("../models/db");
const { redirectToLogin } = require("../middlewares/auth");
const { studentHasCourseAccess } = require("../models/accessControl");
const renderErrorPage = require("../utils/errorPage");

const STAFF_ROLES = new Set(["admin", "instructor", "teacher"]);
const STUDENT_ROLES = new Set(["student", "user", "individual_student"]);
const SITE_NAME = "JKT Hub";

// Renders the same "message modal, then redirect" page renderErrorPage
// uses (views/error.ejs + uiAlerts.js's showAlert) for the two EXPECTED,
// non-error denial cases below — deliberately not going through
// renderErrorPage itself, since that helper always console.error()s, and
// "this student isn't enrolled yet" isn't a server error worth logging as
// one.
function renderDenied(req, res, message, backUrl) {
  res.status(403).render("error", {
    message,
    backUrl,
    user: req.session?.user || null,
    users: req.session?.user || null,
    info: res.locals.info || {},
    csrfToken: res.locals.csrfToken || null,
  });
}

// CKEditor-authored module/course descriptions are HTML; Open Graph
// descriptions must be plain text. Good enough for a short preview blurb —
// this is display copy going into an attribute EJS escapes on the way out,
// never re-rendered as HTML, so an imperfect strip is a cosmetic risk at
// worst, not a security one.
const HTML_ENTITIES = {
  "&amp;": "&", "&rsquo;": "’", "&lsquo;": "‘", "&rdquo;": "”",
  "&ldquo;": "“", "&nbsp;": " ", "&mdash;": "—", "&ndash;": "–",
  "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">",
};
function decodeEntities(text) {
  return text
    .replace(/&amp;|&rsquo;|&lsquo;|&rdquo;|&ldquo;|&nbsp;|&mdash;|&ndash;|&quot;|&#39;|&lt;|&gt;/g, (m) => HTML_ENTITIES[m])
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(code));
}
function plainTextSnippet(html, maxLen = 160) {
  if (!html) return null;
  const text = decodeEntities(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.length > maxLen ? text.slice(0, maxLen - 1).trim() + "…" : text;
}

async function resolveContent(type, id) {
  if (type === "lesson") {
    const result = await pool.query(
      `SELECT l.id AS lesson_id, l.title AS lesson_title, l.module_id,
              m.title AS module_title, m.thumbnail AS module_thumbnail, m.course_id,
              c.title AS course_title, c.thumbnail_url AS course_thumbnail
       FROM lessons l
       JOIN modules m ON m.id = l.module_id
       JOIN courses c ON c.id = m.course_id
       WHERE l.id = $1 AND l.archived_at IS NULL`,
      [id]
    );
    if (!result.rows.length) return null;
    const row = result.rows[0];
    return {
      courseId: row.course_id,
      destination: `/student/dashboard?section=module&moduleId=${row.module_id}&openLesson=${row.lesson_id}`,
      meta: {
        title: `${row.lesson_title} — ${row.course_title}`,
        description: `A lesson in ${row.module_title}, part of the ${row.course_title} course on ${SITE_NAME}.`,
        image: row.module_thumbnail || row.course_thumbnail || null,
      },
    };
  }

  if (type === "module") {
    const result = await pool.query(
      `SELECT m.id, m.title, m.description, m.thumbnail, m.course_id,
              c.title AS course_title, c.thumbnail_url AS course_thumbnail
       FROM modules m JOIN courses c ON c.id = m.course_id
       WHERE m.id = $1 AND m.archived_at IS NULL`,
      [id]
    );
    if (!result.rows.length) return null;
    const row = result.rows[0];
    return {
      courseId: row.course_id,
      destination: `/student/modules/${id}`,
      meta: {
        title: `${row.title} — ${row.course_title}`,
        description: plainTextSnippet(row.description) || `Part of the ${row.course_title} course on ${SITE_NAME}.`,
        image: row.thumbnail || row.course_thumbnail || null,
      },
    };
  }

  if (type === "course") {
    const result = await pool.query(
      "SELECT id, title, description, thumbnail_url FROM courses WHERE id = $1 AND archived_at IS NULL",
      [id]
    );
    if (!result.rows.length) return null;
    const row = result.rows[0];
    return {
      courseId: id,
      destination: `/student/dashboard?section=module&courseId=${id}`,
      meta: {
        title: row.title,
        description: plainTextSnippet(row.description) || `A course on ${SITE_NAME}.`,
        image: row.thumbnail_url || null,
      },
    };
  }

  return undefined; // unknown type
}

exports.openContentLink = async (req, res) => {
  const { type, id } = req.params;

  try {
    const content = await resolveContent(type, id);
    if (content === undefined) {
      return res.status(404).send("Unknown link type");
    }
    if (content === null) {
      return res.status(404).send("That content no longer exists");
    }

    if (req.query.proceed !== "1") {
      const origin = `${req.protocol}://${req.get("host")}`;
      const continueUrl = req.originalUrl + (req.originalUrl.includes("?") ? "&" : "?") + "proceed=1";
      return res.render("contentLinkPreview", {
        pageTitle: content.meta.title,
        description: content.meta.description,
        imageUrl: content.meta.image
          ? content.meta.image.startsWith("http")
            ? content.meta.image
            : origin + content.meta.image
          : origin + "/images/JKT logo bg.png",
        canonicalUrl: origin + req.baseUrl + req.path,
        continueUrl,
        siteName: SITE_NAME,
      });
    }

    if (!req.session.user) {
      return redirectToLogin(req, res);
    }

    const role = req.session.user.role;

    if (STAFF_ROLES.has(role)) {
      return res.redirect(content.destination);
    }

    if (STUDENT_ROLES.has(role)) {
      const hasAccess = await studentHasCourseAccess(req.session.user.id, content.courseId);
      if (!hasAccess) {
        return renderDenied(
          req,
          res,
          "You don't have access to this content yet — check with your instructor or school admin.",
          "/student/dashboard"
        );
      }
      return res.redirect(content.destination);
    }

    // Any other role (parent, etc.) — this feature only covers students
    // and the staff who manage content, so say so plainly rather than
    // redirecting somewhere that won't make sense for them.
    return renderDenied(req, res, "This link is for students — log in with a student account to open it.", "/");
  } catch (err) {
    renderErrorPage(req, res, err, { context: "openContentLink" });
  }
};
