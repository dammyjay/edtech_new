const express = require("express");
const router = express.Router();
const pool = require("../models/db");
const crypto = require("crypto");
const {upload} = require("../middlewares/upload");
const cloudinary = require("../utils/cloudinary");
const fs = require("fs");
const multer = require("multer");
const axios = require("axios");
const userController = require("../controllers/userController");
const adminController = require("../controllers/adminController");
const sendEmail = require("../utils/sendEmail");
const { feedback } = require("../controllers/adminController");
const { buildFeedbackThankYouEmail } = require("../utils/emailTemplates");
const renderErrorPage = require("../utils/errorPage");
// const buildFeedbackThankYouEmail = require("../utils/feedbackEmailTemplate");
const buildFeedbackAdminEmail = require("../utils/feedbackAdminEmail");
const getAnnouncements = require("../utils/getAnnouncements");
const { getCompanyInfo } = require("../utils/companyInfo");
const { getStudentStreak } = require("../services/streakService");
const { getLevelForXp } = require("../utils/xpLevels");
const { getPublicStudentBySlug, toDisplayName } = require("../services/publicAchievementService");
const portfolioService = require("../services/portfolioService");
const { renderAndUploadCertificate } = require("../services/issueCertificate");
const { redirectToLogin } = require("../middlewares/auth");

// Renders+uploads a privacy-safe copy of a certificate (real template,
// redacted "First L." name) and caches it on public_certificate_url.
// Puppeteer rendering takes ~20-30s, so every caller here fires this in
// the background (never awaited on a live visitor's request) — see the
// two call sites below.
async function warmPublicCertificateImage(certId, displayName, courseTitle, courseId) {
  try {
    const { url } = await renderAndUploadCertificate({ studentName: displayName, courseTitle, courseId });
    await pool.query(`UPDATE user_certificates SET public_certificate_url = $1 WHERE id = $2`, [url, certId]);
  } catch (err) {
    console.error("warmPublicCertificateImage error:", err.message);
  }
}
const { ensureCsrfToken, verifyCsrfToken } = require("../middlewares/csrf");

// No-login-required unsubscribe for cron/parentWeeklyDigest.js — token is
// an HMAC of the user id (same secret the session already uses), so no new
// token column/table is needed just for this one link.
router.get("/unsubscribe/weekly-digest/:userId/:token", async (req, res) => {
  const { userId, token } = req.params;
  const expected = crypto.createHmac("sha256", process.env.SESSION_SECRET).update(String(userId)).digest("hex");
  if (token !== expected) {
    return res.status(403).send("Invalid unsubscribe link");
  }
  await pool.query(`UPDATE users2 SET weekly_digest_opt_out = true WHERE id = $1`, [userId]);
  res.send("You've been unsubscribed from the weekly digest email.");
});

// Shareable public achievement page — parent-only opt-in
// (controllers/userController.js setChildPublicProfile), reached only via
// an unguessable slug, never the raw user id. Displays "First L." only,
// never the full name, and a DiceBear avatar (never a real photo) — see
// the privacy notes on this feature's plan for why.
//
// IMPORTANT: certificate_url points at a generated image/PDF that has the
// student's REAL FULL NAME printed on it (services/issueCertificate.js
// passes student.fullname to generateCertificate) — linking to it directly
// from here would leak the exact name this page otherwise redacts. Never
// render uc.certificate_url on this page or pass it to the view; the
// per-certificate share route below renders a redacted card instead.
router.get("/achievements/:slug", async (req, res) => {
  try {
    const student = await getPublicStudentBySlug(req.params.slug);
    if (!student) {
      return res.status(404).send("This page isn't available.");
    }

    const [streak, xpTotalRes, badgesRes, certificatesRes, coursesCompletedRes, projectsRes, company] = await Promise.all([
      getStudentStreak(student.id),
      pool.query(`SELECT COALESCE(SUM(xp), 0) AS total FROM xp_history WHERE user_id = $1`, [student.id]),
      pool.query(
        `SELECT id, badge_name, badge_image, awarded_at FROM user_badges WHERE user_id = $1 ORDER BY awarded_at DESC`,
        [student.id]
      ),
      pool.query(
        `SELECT uc.id, uc.issued_at, uc.public_certificate_url, uc.course_id, c.title AS course_title
         FROM user_certificates uc JOIN courses c ON c.id = uc.course_id
         WHERE uc.user_id = $1 ORDER BY uc.issued_at DESC`,
        [student.id]
      ),
      pool.query(`SELECT COUNT(*) FROM course_enrollments WHERE user_id = $1 AND progress >= 100`, [student.id]),
      // This student's own published gallery projects — same
      // is_published gate and like/review join pattern as /showcase
      // below, just scoped to one student instead of the whole
      // platform, so this page doubles as a portfolio, not just an
      // achievements page.
      pool.query(
        `SELECT lp.id, lp.project_name, lp.lab_type, lp.published_at,
                COALESCE(lk.like_count, 0) AS like_count,
                COALESCE(rv.avg_rating, 0) AS avg_rating
         FROM lab_projects lp
         LEFT JOIN (SELECT project_id, COUNT(*) AS like_count FROM project_likes GROUP BY project_id) lk ON lk.project_id = lp.id
         LEFT JOIN (SELECT project_id, AVG(rating) AS avg_rating FROM project_reviews GROUP BY project_id) rv ON rv.project_id = lp.id
         WHERE lp.student_id = $1 AND lp.is_published = true
         ORDER BY lp.published_at DESC`,
        [student.id]
      ),
      getCompanyInfo(),
    ]);

    // Pre-warm each certificate's privacy-safe share image in the
    // background (fire-and-forget — never awaited here) so that by the
    // time a visitor actually clicks "Share" on one, it's very likely
    // already cached instead of making them wait ~20-30s for a live
    // Puppeteer render. The share route below still handles the case
    // where someone reaches it before this finishes.
    for (const cert of certificatesRes.rows) {
      if (!cert.public_certificate_url) {
        warmPublicCertificateImage(cert.id, student.displayName, cert.course_title, cert.course_id);
      }
    }

    // Portfolio/CV additions (services/portfolioService.js) — only its
    // skills/entries/summary are used here; courses/certificates/badges/
    // projects stay driven by this route's own existing queries above so
    // this page's established data/redaction behavior doesn't drift.
    // buildPortfolioPrompt() never names the student, so this AI summary
    // text is already safe to show unredacted on a public page.
    const portfolioExtra = await portfolioService.getPortfolioData(student.id, {});

    res.render("public/achievements", {
      slug: req.params.slug,
      displayName: student.displayName,
      avatarUrl: student.avatar_url || null,
      levelInfo: getLevelForXp(xpTotalRes.rows[0].total),
      streak,
      badges: badgesRes.rows,
      certificates: certificatesRes.rows,
      coursesCompleted: parseInt(coursesCompletedRes.rows[0].count, 10) || 0,
      projects: projectsRes.rows,
      skills: portfolioExtra.skills,
      portfolioEntries: portfolioExtra.entries,
      portfolioSummary: portfolioExtra.summary,
      company,
    });
  } catch (err) {
    renderErrorPage(req, res, err, { context: "Public achievement page error" });
  }
});

// Individual badge share page — badge_image is a generic per-module icon
// (generateAndUploadBadge takes only moduleTitle/courseTitle, never a
// student name), so unlike certificates it's safe to show/link directly,
// including as the og:image for link previews.
router.get("/achievements/:slug/badge/:badgeId", async (req, res) => {
  try {
    const student = await getPublicStudentBySlug(req.params.slug);
    if (!student) return res.status(404).send("This page isn't available.");

    const badgeRes = await pool.query(
      `SELECT badge_name, badge_image, awarded_at FROM user_badges WHERE id = $1 AND user_id = $2`,
      [req.params.badgeId, student.id]
    );
    const badge = badgeRes.rows[0];
    if (!badge) return res.status(404).send("Badge not found.");

    const company = await getCompanyInfo();
    res.render("public/badgeShare", {
      slug: req.params.slug,
      displayName: student.displayName,
      badge,
      company,
    });
  } catch (err) {
    console.error("Public badge share page error:", err.message);
    res.status(500).send("Something went wrong loading this page.");
  }
});

// Individual certificate share page — never renders or links
// uc.certificate_url directly (see the note on the main achievements route
// above: it has the student's REAL full legal name printed on it). Instead
// shows the actual certificate ARTWORK rendered a second time with the
// page's redacted "First L." name baked in via the same template/
// background/signature (services/issueCertificate.js's
// renderAndUploadCertificate) — real design, no name leak. Generated
// lazily on first share, then cached on user_certificates.public_certificate_url.
router.get("/achievements/:slug/certificate/:certId", async (req, res) => {
  try {
    const student = await getPublicStudentBySlug(req.params.slug);
    if (!student) return res.status(404).send("This page isn't available.");

    const certRes = await pool.query(
      `SELECT uc.id, uc.issued_at, uc.public_certificate_url, uc.course_id, c.title AS course_title
       FROM user_certificates uc JOIN courses c ON c.id = uc.course_id
       WHERE uc.id = $1 AND uc.user_id = $2`,
      [req.params.certId, student.id]
    );
    const certificate = certRes.rows[0];
    if (!certificate) return res.status(404).send("Certificate not found.");

    // Never block this live request on a ~20-30s Puppeteer render — if the
    // main achievements page's pre-warm (above) hasn't finished yet, kick
    // it off here too (fire-and-forget) and fall back to the redacted text
    // card for this one visit; a refresh shortly after will have it.
    if (!certificate.public_certificate_url) {
      warmPublicCertificateImage(certificate.id, student.displayName, certificate.course_title, certificate.course_id);
    }

    const company = await getCompanyInfo();
    res.render("public/certificateShare", {
      slug: req.params.slug,
      displayName: student.displayName,
      certificate,
      certificateImageUrl: certificate.public_certificate_url || null,
      company,
    });
  } catch (err) {
    console.error("Public certificate share page error:", err.message);
    res.status(500).send("Something went wrong loading this page.");
  }
});

// Shared by the server-rendered /showcase page (first paint) and the
// live-search JSON endpoint below (/showcase/api/search) — one query, so
// the two can never drift out of sync. Returns rows already shaped with
// displayName/public_profile_slug, same as the page has always rendered.
async function fetchShowcaseProjects({ labType, q }) {
  const params = [];
  let labTypeFilter = "";
  if (labType) {
    params.push(labType);
    labTypeFilter = `AND lp.lab_type = $${params.length}`;
  }
  let searchFilter = "";
  if (q) {
    params.push(`%${q}%`);
    searchFilter = `AND lp.project_name ILIKE $${params.length}`;
  }

  const result = await pool.query(
    `SELECT lp.id, lp.project_name, lp.lab_type, lp.published_at,
            u.fullname, u.public_profile_slug,
            COALESCE(lk.like_count, 0) AS like_count,
            COALESCE(rv.avg_rating, 0) AS avg_rating
     FROM lab_projects lp
     JOIN users2 u ON u.id = lp.student_id
     LEFT JOIN (SELECT project_id, COUNT(*) AS like_count FROM project_likes GROUP BY project_id) lk ON lk.project_id = lp.id
     LEFT JOIN (SELECT project_id, AVG(rating) AS avg_rating FROM project_reviews GROUP BY project_id) rv ON rv.project_id = lp.id
     WHERE lp.is_published = true AND u.public_profile_enabled = true AND u.archived_at IS NULL ${labTypeFilter} ${searchFilter}
     ORDER BY lp.published_at DESC
     LIMIT 60`,
    params
  );

  return result.rows.map((p) => ({ ...p, displayName: toDisplayName(p.fullname) }));
}

// JSON used by public/js/showcaseSearch.js for live, as-you-type
// filtering — same gate/query as the page route via fetchShowcaseProjects,
// just returned as JSON instead of rendered into the page.
router.get("/showcase/api/search", async (req, res) => {
  try {
    const labType = ["web", "blockly", "arduino", "python"].includes(req.query.labType) ? req.query.labType : null;
    const q = (req.query.q || "").trim().slice(0, 100);
    const projects = await fetchShowcaseProjects({ labType, q });
    res.json({ success: true, projects });
  } catch (err) {
    console.error("Showcase live search error:", err.message);
    res.status(500).json({ success: false });
  }
});

// Public, no-login project showcase — a project only appears here if
// BOTH the student published it to the in-app gallery (lab_projects.
// is_published, controllers/labController.js) AND their parent/admin has
// separately opted them into public sharing (users2.public_profile_enabled,
// the same flag userController.js's setChildPublicProfile already gates
// the achievement pages with). Publishing to the closed, logged-in-only
// gallery does NOT by itself make a project visible to the open internet
// — that's a deliberately bigger exposure and needs the same explicit
// consent the achievement pages already require. Uses the same
// toDisplayName() "First L." redaction as those pages, never the full
// name, for the same reason.
router.get("/showcase", async (req, res) => {
  try {
    const labType = ["web", "blockly", "arduino", "python"].includes(req.query.labType) ? req.query.labType : null;
    const q = (req.query.q || "").trim().slice(0, 100);
    const projects = await fetchShowcaseProjects({ labType, q });

    const info = await getCompanyInfo();
    let walletBalance = 0;
    if (req.session.user) {
      const walletResult = await pool.query("SELECT wallet_balance2 FROM users2 WHERE email = $1", [req.session.user.email]);
      walletBalance = walletResult.rows[0]?.wallet_balance2 || 0;
    }

    // Admin-featured External Projects (controllers/externalProjectController.js)
    // — a separate, admin-curated set, not student self-published like the
    // lab_projects above, but held to the same public_profile_enabled
    // family-consent gate since this page has no login wall.
    const externalProjectsRes = await pool.query(
      `SELECT eps.id, eps.attachments, eps.score, eps.featured_at,
              ep.title AS project_title,
              u.fullname
       FROM external_project_submissions eps
       JOIN external_projects ep ON ep.id = eps.external_project_id
       JOIN users2 u ON u.id = eps.student_id
       WHERE eps.featured = true AND u.public_profile_enabled = true AND u.archived_at IS NULL
       ORDER BY eps.featured_at DESC
       LIMIT 60`
    );

    res.render("public/showcase", {
      info,
      isLoggedIn: !!req.session.user,
      users: req.session.user,
      walletBalance,
      activePage: "showcase",
      labType: labType || "",
      q,
      // Logged-in visitors get the same free-teaser cutoff as everyone
      // else here (this is a marketing/conversion device, not real access
      // control — the underlying data was never gated) rather than special-
      // casing it away; there's no real reason a logged-in visitor
      // browsing the PUBLIC page needs to see past the teaser here when
      // the full, unlocked in-app gallery (/labs/gallery) is one click away.
      FREE_COUNT: 9,
      projects,
      externalProjects: externalProjectsRes.rows.map((p) => ({ ...p, displayName: toDisplayName(p.fullname) })),
    });
  } catch (err) {
    console.error("Public showcase error:", err.message);
    res.status(500).send("Something went wrong loading this page.");
  }
});

router.get("/showcase/:id", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT lp.id, lp.project_name, lp.lab_type, lp.published_at, lp.project_data,
              u.fullname, u.public_profile_slug
       FROM lab_projects lp
       JOIN users2 u ON u.id = lp.student_id
       WHERE lp.id = $1 AND lp.is_published = true AND u.public_profile_enabled = true AND u.archived_at IS NULL`,
      [req.params.id]
    );
    const project = result.rows[0];
    if (!project) return res.status(404).send("This project isn't available.");

    const [likeRes, reviewRes, info] = await Promise.all([
      pool.query(`SELECT COUNT(*) AS count FROM project_likes WHERE project_id = $1`, [project.id]),
      pool.query(`SELECT COUNT(*) AS count, AVG(rating) AS avg_rating FROM project_reviews WHERE project_id = $1`, [project.id]),
      getCompanyInfo(),
    ]);

    let walletBalance = 0;
    if (req.session.user) {
      const walletResult = await pool.query("SELECT wallet_balance2 FROM users2 WHERE email = $1", [req.session.user.email]);
      walletBalance = walletResult.rows[0]?.wallet_balance2 || 0;
    }

    res.render("public/showcaseProject", {
      info,
      isLoggedIn: !!req.session.user,
      users: req.session.user,
      walletBalance,
      activePage: "showcase",
      project: { ...project, displayName: toDisplayName(project.fullname) },
      likeCount: parseInt(likeRes.rows[0].count, 10) || 0,
      reviewCount: parseInt(reviewRes.rows[0].count, 10) || 0,
      avgRating: Number(reviewRes.rows[0].avg_rating) || 0,
    });
  } catch (err) {
    console.error("Public showcase project error:", err.message);
    res.status(500).send("Something went wrong loading this page.");
  }
});

router.get("/events/:id", userController.showEvent);

router.get("/", async (req, res) => {
  try {
    const today = new Date().toISOString().split("T")[0];

    const [
      infoResult,
      career_pathwaysResult,
      usersResult,
      benefitsRes,
      allImagesResult,
      coursesResult,
      eventsResult,
      schoolsCountRes,
      teachersCountRes,
      studentsCountRes,
      totalUsersRes,
    ] = await Promise.all([
      pool.query("SELECT * FROM company_info ORDER BY id DESC LIMIT 1"),
      pool.query(
        "SELECT * FROM career_pathways WHERE show_on_homepage = true ORDER BY created_at"
      ),
      pool.query("SELECT * FROM users2"),
      pool.query("SELECT * FROM benefits ORDER BY created_at ASC"),
      pool.query("SELECT image_url, title FROM gallery_images"),
      pool.query(`
        SELECT courses.*, cp.title AS pathway_name
        FROM courses
        LEFT JOIN career_pathways cp ON cp.id = courses.career_pathway_id
        WHERE courses.archived_at IS NULL
        ORDER BY cp.title ASC, courses.level ASC, sort_order ASC LIMIT 10
      `),
      pool.query(
        "SELECT * FROM events WHERE show_on_homepage = true AND archived_at IS NULL ORDER BY event_date ASC LIMIT 5"
      ),
      pool.query("SELECT COUNT(*) FROM schools"),
      pool.query(`
        SELECT COUNT(*) 
        FROM user_school us 
        JOIN users2 u ON u.id = us.user_id 
        WHERE us.role_in_school = 'teacher'
      `),
      pool.query(`
        SELECT COUNT(*) 
        FROM user_school us 
        JOIN users2 u ON u.id = us.user_id 
        WHERE us.role_in_school = 'student'
      `),
      pool.query("SELECT COUNT(*) FROM users2"),
    ]);

    const faqsResult = await pool.query(
      "SELECT * FROM faqs WHERE is_published = true ORDER BY created_at DESC LIMIT 5"
    );

    const announcements = await getAnnouncements("homepage");

    const TestimonyResult = await pool.query(
      `
        SELECT * FROM testimonies 
        WHERE is_published = true
        ORDER BY md5($1 || id::text)
        LIMIT 5
      `,
      [today]
    );

    const info = infoResult.rows[0];
    // const users = usersResult.rows;
    const users = req.session.user ? [req.session.user] : [];
    const career_pathways = career_pathwaysResult.rows;
    const allImages = allImagesResult.rows;
    const faqs = faqsResult.rows;
    const testimonies = TestimonyResult.rows;

    // Daily shuffle for carousel
    function getDailyImages(images, count) {
      const today = new Date();
      let seed =
        today.getFullYear() * 10000 +
        (today.getMonth() + 1) * 100 +
        today.getDate();
      let arr = images.slice();
      let random = function () {
        var x = Math.sin(seed++) * 10000;
        return x - Math.floor(x);
      };
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return arr.slice(0, count);
    }

    const carouselImages = getDailyImages(allImages, 5);
    const events = eventsResult.rows;

    let walletBalance = 0;
    if (req.session.user) {
      const walletResult = await pool.query(
        "SELECT wallet_balance2 FROM users2 WHERE email = $1",
        [req.session.user.email]
      );
      walletBalance = walletResult.rows[0]?.wallet_balance2 || 0;
    }

    const stats = {
      schools: schoolsCountRes.rows[0].count,
      teachers: teachersCountRes.rows[0].count,
      students: studentsCountRes.rows[0].count,
      totalUsers: totalUsersRes.rows[0].count,
    };

    const [
      totalCoursesRes,
      totalModulesRes,
      totalLessonsRes,
      totalQuizzesRes,
      totalEnrollmentsRes,
      totalQuizAttemptsRes,
      totalQuizPassedRes,
      totalAssignmentsRes,
      totalProjectsRes,
    ] = await Promise.all([
      pool.query("SELECT COUNT(*) FROM courses"),
      pool.query("SELECT COUNT(*) FROM modules"),
      pool.query("SELECT COUNT(*) FROM lessons"),
      pool.query("SELECT COUNT(*) FROM quizzes"),
      pool.query("SELECT COUNT(*) FROM course_enrollments"),
      pool.query("SELECT COUNT(*) FROM quiz_submissions"),
      pool.query("SELECT COUNT(*) FROM quiz_submissions WHERE score >= 70"),
      pool.query("SELECT COUNT(*) FROM assignment_submissions"),
      pool.query("SELECT COUNT(*) FROM course_projects"),
    ]);

    const engagementStats = {
      courses: totalCoursesRes.rows[0].count,
      modules: totalModulesRes.rows[0].count,
      lessons: totalLessonsRes.rows[0].count,
      quizzes: totalQuizzesRes.rows[0].count,
      enrollments: totalEnrollmentsRes.rows[0].count,
      quizAttempts: totalQuizAttemptsRes.rows[0].count,
      quizPassed: totalQuizPassedRes.rows[0].count,
      assignmentsSubmitted: totalAssignmentsRes.rows[0].count,
      projects: totalProjectsRes.rows[0].count,
    };


    res.render("home", {
      info,
      events,
      walletBalance,
      career_pathways,
      title: "Company Home",
      activePage: "home", // 👈 Pass active page
      profilePic: req.session.user ? req.session.user.profile_picture : null,
      benefits: benefitsRes.rows,
      courses: coursesResult.rows,
      isLoggedIn: !!req.session.user,
      users: req.session.user,
      subscribed: req.query.subscribed,
      carouselImages,
      stats,
      faqs,
      testimonies,
      announcements,
      engagementStats,
      activePage: "home", // 👈 Pass active page
    });
  } catch (err) {
    renderErrorPage(req, res, err, { context: "Homepage error", message: "Server Error. Please try again later." });
  }
});

// ensureCsrfToken: this page's edit form posts to /update-profile, which
// verifyCsrfToken now guards (see below). Without this, the page's
// <meta csrf-token> tag would render with no real token and every
// profile update would be rejected.
router.get("/profile", ensureCsrfToken, async (req, res) => {
  if (!req.session.user) {
    return redirectToLogin(req, res);
  }

  try {

    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );

    const userResult = await pool.query(
      "SELECT * FROM users2 WHERE id = $1",
      [req.session.user.id]
    );

    const user = userResult.rows[0];

    res.render("profile", {
      title: "My Profile",
      users: user,
      info: infoResult.rows[0] || {}
    });

  } catch (error) {
    console.error(error);
    res.send("Error loading profile");
  }
});

// ensureCsrfToken/verifyCsrfToken: profile.ejs's edit form actually posts
// here (not to userRoutes.js's own, unused /profile route) and is only
// ever reached by an already-logged-in user (checked just below), so
// protecting it costs nothing and closes a real gap.
router.post("/update-profile", ensureCsrfToken, verifyCsrfToken, upload.single("profile_picture"), async (req, res) => {

  if (!req.session.user) {
    return redirectToLogin(req, res);
  }

  try {

    const { fullname, phone, gender, dob } = req.body;
    // Postgres rejects '' for a date column (HTML forms submit an empty
    // string, not nothing, when a date input is left blank) — needs NULL.
    const dobValue = dob && dob.trim() !== "" ? dob : null;

    // Get old profile picture
    const oldUser = await pool.query(
      "SELECT profile_picture FROM users2 WHERE id=$1",
      [req.session.user.id]
    );

    let profilePicture = oldUser.rows[0].profile_picture;

    // Upload new image if provided
    if (req.file) {

      const result = await cloudinary.uploader.upload(req.file.path, {
        folder: "profile_pictures"
      });

      profilePicture = result.secure_url;

      if (fs.existsSync(req.file.path)) {
        fs.unlinkSync(req.file.path);
      }

    }

    await pool.query(
      `UPDATE users2
       SET fullname=$1, phone=$2, gender=$3, dob=$4, profile_picture=$5
       WHERE id=$6`,
      [fullname, phone, gender, dobValue, profilePicture, req.session.user.id]
    );

    // Keep the session in sync so the header/nav avatar (which reads from
    // req.session.user, not a fresh DB query) reflects the change right
    // away instead of only after the next login.
    req.session.user.profile_picture = profilePicture;
    req.session.user.fullname = fullname;

    res.redirect("/profile");

  } catch (error) {
    console.error(error);
    res.send("Error updating profile");
  }

});

router.get("/faq", async (req, res) => {
  try {
    const search = req.query.search || "";
    let faqResult;
    let walletBalance = 0;
    if (req.session.user) {
      const walletResult = await pool.query(
        "SELECT wallet_balance2 FROM users2 WHERE email = $1",
        [req.session.user.email]
      );
      walletBalance = walletResult.rows[0]?.wallet_balance2 || 0;
    }

    if (search) {
      faqResult = await pool.query(
        "SELECT * FROM faqs WHERE LOWER(question) LIKE $1 ORDER BY created_at DESC",
        [`%${search.toLowerCase()}%`]
      );
    } else {
      faqResult = await pool.query(
        "SELECT * FROM faqs ORDER BY created_at DESC"
      );
    }

    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );

    res.render("faq", {
      info: infoResult.rows[0] || {},
      faqs: faqResult.rows,
      search, // pass current search back to the EJS view
      users: req.session.user || null,
      isLoggedIn: !!req.session.user,
      subscribed: req.query.subscribed,
      walletBalance,
      activePage: "faq", // 👈 Pass active page
    });
  } catch (err) {
    console.error("Error fetching FAQs:", err);
    res.status(500).send("Error loading FAQs");
  }
});

router.post("/faq/ask", async (req, res) => {
  const { question, email } = req.body;

  if (!question || question.trim() === "") {
    return res.redirect("/faq");
  }

  await pool.query("INSERT INTO faqs (question, email) VALUES ($1, $2)", [
    question,
    email || null,
  ]);
  res.redirect("/faq");
});

// Show Testimony Form Page (optional if part of another page)
router.get("/testimony", async (req, res) => {
  const infoResult = await pool.query(
    "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
  );
  const testimonyResult = await pool.query(
    "SELECT * FROM testimonies WHERE is_published = true ORDER BY id"
  );

  const q = await pool.query(
    "SELECT name, message, rating, user_type, created_at FROM feedback WHERE is_published = true ORDER BY created_at DESC LIMIT 50"
  );
  const user = req.session.user;
    let walletBalance = 0;
    if (user) {
      const wallet = await pool.query(
        "SELECT wallet_balance2 FROM users2 WHERE email = $1",
        [user.email]
      );
      walletBalance = wallet.rows[0]?.wallet_balance2 || 0;
    }
  
  res.render("testimony", {
    info: infoResult.rows[0] || {},
    testimonies: testimonyResult.rows,
    title: "Submit Testimony",
    activePage: "testimony", // 👈 Pass active page
    isLoggedIn: !!req.session.user,
    subscribed: req.query.subscribed,
    users: user,
    walletBalance,
    subscribed: req.query.subscribed,
    paid: req.query.paid,
    feedbacks: q.rows,
  });
});

// Handle Testimony Submission
router.post("/testimony", async (req, res) => {
  const { name, email, message } = req.body;
   

  if (!message || !name) {
    return res.redirect("/testimony?error=Message and name are required");
  }

  await pool.query(
    "INSERT INTO testimonies (name, email, message, created_at) VALUES ($1, $2, $3, NOW())",
    [name, email || null, message]
  );

  // Optionally email admin
  const adminEmail = "imoledayoimmanuel@gmail.com";
  const subject = "New Testimony Submitted";
  const body = `<h3>New Testimony</h3><p><strong>Name:</strong> ${name}</p><p>${message}</p>`;

  try {
    await sendEmail(adminEmail, subject, body);
  } catch (err) {
    console.error("Failed to send testimony alert:", err.message);
  }

  res.redirect("/testimony?success=true");
});

// Show Published Testimonies on Home or Testimony Page
router.get("/testimonies", async (req, res) => {
  const result = await pool.query(
    "SELECT * FROM testimonies WHERE is_published = true ORDER BY created_at DESC"
  );

  const q = await pool.query(
    "SELECT name, message, rating, user_type, created_at FROM feedback WHERE is_published = true ORDER BY created_at DESC LIMIT 50"
  );
    const user = req.session.user;
  res.render("testimonies", {
    testimonies: result.rows,
    title: "Testimonies",
    activePage: "testimony", // 👈 Pass active page
    isLoggedIn: !!req.session.user,
    subscribed: req.query.subscribed,
    users: user,
    feedbacks: q.rows,
  });
});

// Show feedback form
router.get("/feedback", async (req, res) => {
  const infoResult = await pool.query(
    "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
  );

  

  const user = req.session.user;
  let walletBalance = 0;
  if (user) {
    const wallet = await pool.query(
      "SELECT wallet_balance2 FROM users2 WHERE email = $1",
      [user.email]
    );
    walletBalance = wallet.rows[0]?.wallet_balance2 || 0;
  }
  res.render("feedback", {
    info: infoResult.rows[0] || {},
    title: "Feedback",
    activePage: "feedback",
    isLoggedIn: !!req.session.user,
    subscribed: req.query.subscribed,
    users: user,
    walletBalance,
    subscribed: req.query.subscribed,
    paid: req.query.paid,
  });
});

router.post("/feedback", async (req, res) => {
  try {
    const {
      user_type,
      name,
      email,
      school_name,
      student_class,
      organization_name,
      rating,
      category,
      message,
    } = req.body;

    const extra = req.body.extra ? JSON.parse(req.body.extra) : {};

    await pool.query(
      `INSERT INTO feedback 
      (user_type, name, email, school_name, student_class, organization_name, rating, category, message, extra) 
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        user_type,
        name,
        email || null,
        school_name || null,
        student_class || null,
        organization_name || null,
        rating,
        category || null,
        message,
        extra,
      ]
    );

    if (email) {
      const company = await getCompanyInfo();

      await sendEmail(
        email,
        "Thank You for Your Feedback ❤️",
        buildFeedbackThankYouEmail({ name, user_type, rating, message, company })
      );

      // ADMIN EMAIL — sends instantly when new feedback arrives
      await sendEmail(
        process.env.BREVO_FROM, // store admin email in .env
        "New Feedback Submitted 📥",
        buildFeedbackAdminEmail({
          name,
          user_type,
          email,
          school_name,
          student_class,
          organization_name,
          rating,
          category,
          message,
          extra,
          company,
        })
      );
    }

    res.json({ success: true, message: "Feedback submitted successfully" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: "Server error" });
  }
});

// Footer "Subscribe to our newsletter" form — a real <form method="POST">
// (not fetch-driven), so this redirects back rather than returning JSON.
// Previously posted to /subscribe, the BROWSER-PUSH opt-in endpoint (it
// expects a push subscription's {endpoint, keys}, not an email) — every
// email typed into this form was silently dropped, never stored anywhere.
// newsletter_subscribers (models/initTables.js) is a dedicated list for
// outside visitors who want to hear from us before ever having an account,
// distinct from push_subscriptions (browser push) and newsletter_recipients
// (delivery tracking for a campaign already sent to existing users).
router.post("/newsletter-signup", async (req, res) => {
  const email = (req.body.email || "").trim().toLowerCase();
  const backTo = req.get("Referer") || "/";
  const redirectWith = (status) => {
    const sep = backTo.includes("?") ? "&" : "?";
    res.redirect(`${backTo}${sep}newsletter=${status}`);
  };

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return redirectWith("invalid");
  }

  try {
    const result = await pool.query(
      `INSERT INTO newsletter_subscribers (email) VALUES ($1)
       ON CONFLICT (email) DO NOTHING
       RETURNING id`,
      [email]
    );
    redirectWith(result.rows.length > 0 ? "success" : "already");
  } catch (err) {
    console.error("Newsletter signup error:", err.message);
    redirectWith("error");
  }
});

// Per-route (not router.use()) — this file is mounted at "/" (app root)
// and registered before almost everything else, so a blanket router-wide
// middleware here would run for nearly every request in the app (this is
// exactly the mistake caught live in routes/adminFaqRoutes.js). Only these
// two routes actually need the token, since /make-payment is the one
// public-page flow that requires a real login session.
router.get("/make-payment", ensureCsrfToken, async (req, res) => {
  if (!req.session.user || !req.session.user.email) {
    return redirectToLogin(req, res); // Redirect if not logged in
  }

  try {
    const userEmail = req.session.user.email;

    // Fetch user details from database
    const result = await pool.query(
      "SELECT fullname, email, profile_picture FROM users2 WHERE email = $1",
      [userEmail]
    );

    if (result.rows.length === 0) {
      return res.status(404).send("User not found");
    }

    const user = result.rows[0];

    res.render("payment", {
      title: "Make Payment",
      fullname: user.fullname,
      activePage: "payment", // 👈 Pass active page
      email: user.email,
      profilePic: user.profile_picture || null,
    });
  } catch (err) {
    console.error("Error fetching user for payment:", err);
    res.status(500).send("Server error");
  }
});

router.post("/verify-payment", verifyCsrfToken, async (req, res) => {
  const { reference } = req.body;

  // 🔒 Identity comes from the session, never the request body. Previously
  // this handler trusted req.body.email/fullName directly — anyone could
  // POST here (there was no login check at all) with any reference they'd
  // legitimately obtained (even for a small, unrelated payment of their
  // own) and an arbitrary target email, crediting that account's wallet
  // for a payment that had nothing to do with it. wallet_balance2 must
  // only ever move for the person who actually authenticated this
  // request. See security/security-audit-tracker.xlsx for the full
  // writeup of this finding.
  if (!req.session.user || !req.session.user.email) {
    return res.status(401).json({
      success: false,
      message: "Please log in before verifying a payment.",
    });
  }
  const email = req.session.user.email;

  if (!reference || typeof reference !== "string") {
    return res.status(400).json({ success: false, message: "Missing payment reference." });
  }

  try {
    // 🔒 Reject a reused reference before ever calling Paystack — both a
    // clearer error than the generic 500 the transactions.reference UNIQUE
    // constraint alone would have produced, and defense-in-depth: it
    // means this check doesn't depend on that constraint continuing to
    // exist. A given real payment can only ever fund one wallet, once.
    const existing = await pool.query(
      `SELECT id FROM transactions WHERE reference = $1`,
      [reference]
    );
    if (existing.rows.length > 0) {
      return res.status(409).json({
        success: false,
        message: "This payment has already been processed.",
      });
    }

    const userRes = await pool.query(
      `SELECT id, fullname FROM users2 WHERE email = $1`,
      [email]
    );
    if (!userRes.rows.length) {
      return res.status(404).json({ success: false, message: "Account not found." });
    }
    const { id: userId, fullname } = userRes.rows[0];

    console.log("🔍 Verifying payment with ref:", reference, "for user:", email);

    const response = await axios.get(
      `https://api.paystack.co/transaction/verify/${reference}`,
      {
        headers: {
          Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`, // Make sure this is set in your .env file
        },
      }
    );
    console.log("✅ Paystack Response:", response.data);

    const payment = response.data.data;

    if (payment.status === "success") {
      const amount = payment.amount / 100;

      // Save transaction to DB
      await pool.query(
        `INSERT INTO transactions (fullname, email, amount, reference, status)
         VALUES ($1, $2, $3, $4, $5)`,
        [fullname, email, amount, reference, "success"]
      );

      // ✅ Update user's wallet balance
      await pool.query(
        `UPDATE users2 SET wallet_balance2 = wallet_balance2 + $1 WHERE id = $2`,
        [amount, userId]
      );

      await pool.query(
        `INSERT INTO wallet_transactions (user_id, type, direction, amount, description, reference)
         VALUES ($1, 'fund', 'credit', $2, 'Wallet funded via Paystack', $3)`,
        [userId, amount, reference]
      );

      return res.json({
        success: true,
        message: "Payment verified successfully and wallet updated",
      });
    } else {
      return res
        .status(400)
        .json({ success: false, message: "Payment verification failed" });
    }
  } catch (error) {
    console.error(
      "❌ Error verifying payment:",
      error.response?.data || error.message
    );
    return res.status(500).json({
      success: false,
      message:
        error.response?.data?.message ||
        "Server error during payment verification",
    });
  }
});

// Live-suggestion endpoint for the course search box in
// views/partials/userHeader.ejs (every public page) — public/js/
// courseSearchSuggest.js. Separate from /courses' own `q` filtering below:
// this is for a fast "jump straight to a course" dropdown, not the full
// filtered-catalog page.
router.get("/courses/api/suggest", async (req, res) => {
  try {
    const q = (req.query.q || "").trim().slice(0, 100);
    if (q.length < 2) {
      return res.json({ success: true, courses: [] });
    }
    const result = await pool.query(
      `SELECT courses.id, courses.title, courses.amount, cp.title AS pathway_name
       FROM courses
       LEFT JOIN career_pathways cp ON cp.id = courses.career_pathway_id
       WHERE courses.archived_at IS NULL AND courses.title ILIKE $1
       ORDER BY courses.title ASC
       LIMIT 6`,
      [`%${q}%`]
    );
    res.json({ success: true, courses: result.rows });
  } catch (err) {
    console.error("Course suggest error:", err.message);
    res.status(500).json({ success: false });
  }
});

// ensureCsrfToken: this page's "Enroll" form posts to /student/courses/enroll/:id,
// which verifyCsrfToken guards. Without this, the page's <meta csrf-token>
// tag rendered blank (res.locals.csrfToken defaults to null for any route
// that doesn't call this) and every enroll attempt 403'd unconditionally.
router.get("/courses", ensureCsrfToken, async (req, res) => {
  const infoResult = await pool.query(
    "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
  );
  const info = infoResult.rows[0] || {};

  const careerPathwaysResult = await pool.query(
    "SELECT * FROM career_pathways ORDER BY title"
  );
  const q = (req.query.q || "").trim().slice(0, 100);
  const courseSearchParams = [];
  let courseSearchFilter = "";
  if (q) {
    courseSearchParams.push(`%${q}%`);
    courseSearchFilter = `AND courses.title ILIKE $${courseSearchParams.length}`;
  }
  const coursesResult = await pool.query(
    `SELECT courses.*, cp.title AS pathway_name
     FROM courses
     LEFT JOIN career_pathways cp ON cp.id = courses.career_pathway_id
     WHERE courses.archived_at IS NULL ${courseSearchFilter}
     ORDER BY cp.title ASC, courses.level ASC, sort_order ASC`,
    courseSearchParams
  );

  const enrolledCoursesRes = await pool.query(
    `SELECT course_id FROM course_enrollments WHERE user_id = $1`,
    [req.user?.id]
  );
  const enrolledCourseIds = enrolledCoursesRes.rows.map((r) => r.course_id);


  // Grouping courses by pathway and level
  const groupedCourses = {};

  coursesResult.rows.forEach((course) => {
    const pathway = course.pathway_name || "Unassigned";
    const level = course.level || "Unspecified";

    if (!groupedCourses[pathway]) groupedCourses[pathway] = {};
    if (!groupedCourses[pathway][level]) groupedCourses[pathway][level] = [];

    groupedCourses[pathway][level].push(course);
  });

  let walletBalance = 0;
     if (req.session.user) {
       const walletResult = await pool.query(
         "SELECT wallet_balance2 FROM users2 WHERE email = $1",
         [req.session.user.email]
       );
       walletBalance = walletResult.rows[0]?.wallet_balance2 || 0;
     }

   const isLoggedIn = !!req.session.user; // or whatever property you use for login
   const profilePic = req.session.user
     ? req.session.user.profile_picture
     : null;
   console.log("User session:", req.session.user);
   console.log("Is user logged in:", isLoggedIn);

  res.render("userCourses", {
    info,
    // Was accidentally the full users2 table (SELECT * FROM users2), which
    // shadowed the value partials/userHeader.ejs actually expects (the
    // logged-in user, matching every other page) — silently broke the
    // header's own avatar/profile-picture on this page for every user.
    users: req.session.user,
    isLoggedIn: !!req.session.user,
    profilePic,
    walletBalance,
    enrolledCourseIds,
    groupedCourses,
    q,
    careerPathways: careerPathwaysResult.rows,
    subscribed: req.query.subscribed,
    activePage: "courses", // 👈 Pass active page
  });
});

// Public pricing page — three paths visitors can pay through: self-paced
// (per-course, already on /courses), instructor-led (live classes —
// segment='instructor_led', the former "Individual" placeholder,
// repurposed since nothing real ever existed under that name), and
// school (the per-student-per-term rate card, segment='school'). Add-on
// modules (is_addon=true) are deliberately NOT shown here — those are a
// case-by-case sales conversation, not a standard listed offering.
router.get("/pricing", async (req, res) => {
  try {
    const info = await getCompanyInfo();
    let walletBalance = 0;
    if (req.session.user) {
      const walletResult = await pool.query("SELECT wallet_balance2 FROM users2 WHERE email = $1", [req.session.user.email]);
      walletBalance = walletResult.rows[0]?.wallet_balance2 || 0;
    }

    const plansResult = await pool.query(
      `SELECT * FROM pricing_plans
       WHERE is_active = true AND (segment = 'instructor_led' OR (segment = 'school' AND is_addon = false))
       ORDER BY segment ASC, sort_order ASC, created_at ASC`
    );
    const instructorLedPlans = plansResult.rows.filter((p) => p.segment === "instructor_led");
    const schoolPlans = plansResult.rows.filter((p) => p.segment === "school");

    const courseRangeResult = await pool.query(
      `SELECT MIN(amount) AS min_price, MAX(amount) AS max_price,
              COUNT(*) FILTER (WHERE amount = 0) AS free_count
       FROM courses WHERE archived_at IS NULL AND amount > 0`
    );
    const courseRange = courseRangeResult.rows[0];

    res.render("public/pricing", {
      info,
      isLoggedIn: !!req.session.user,
      users: req.session.user,
      walletBalance,
      activePage: "pricing",
      instructorLedPlans,
      schoolPlans,
      courseRange,
    });
  } catch (err) {
    console.error("Public pricing page error:", err.message);
    res.status(500).send("Something went wrong loading this page.");
  }
});

// Shared by /for-schools and /for-learners — the real pathway catalog with
// a live course count per pathway, used as the "what's in stock" section
// on both audience-specific landing pages.
async function getPathwaysWithCourseCounts() {
  const result = await pool.query(
    `SELECT cp.id, cp.title, cp.description, cp.thumbnail_url,
            COUNT(c.id) FILTER (WHERE c.archived_at IS NULL) AS course_count
     FROM career_pathways cp
     LEFT JOIN courses c ON c.career_pathway_id = cp.id
     GROUP BY cp.id, cp.title, cp.description, cp.thumbnail_url
     ORDER BY cp.title ASC`
  );
  return result.rows;
}

// Audience landing page for school owners — reachable from the "Pricing ▾"
// nav dropdown. Shows real school pricing plans, the real pathway catalog,
// and a static feature summary (no admin-manageable "features" table exists
// yet for this — same static-copy approach as the Self-Paced teaser on
// /pricing).
router.get("/for-schools", async (req, res) => {
  try {
    const info = await getCompanyInfo();
    let walletBalance = 0;
    if (req.session.user) {
      const walletResult = await pool.query("SELECT wallet_balance2 FROM users2 WHERE email = $1", [req.session.user.email]);
      walletBalance = walletResult.rows[0]?.wallet_balance2 || 0;
    }

    const schoolPlansResult = await pool.query(
      `SELECT * FROM pricing_plans WHERE is_active = true AND segment = 'school' AND is_addon = false
       ORDER BY sort_order ASC, created_at ASC`
    );
    // Add-ons whose cost varies too much per school to quote as a flat
    // public number (internet facility, projector, device rentals) — shown
    // by name/description only, deliberately with no price (see
    // show_publicly on models/initTables.js).
    const publicAddonsResult = await pool.query(
      `SELECT * FROM pricing_plans WHERE is_active = true AND segment = 'school' AND is_addon = true AND show_publicly = true
       ORDER BY sort_order ASC, created_at ASC`
    );
    const pathways = await getPathwaysWithCourseCounts();

    res.render("public/forSchools", {
      info,
      isLoggedIn: !!req.session.user,
      users: req.session.user,
      walletBalance,
      activePage: "for-schools",
      schoolPlans: schoolPlansResult.rows,
      publicAddons: publicAddonsResult.rows,
      pathways,
    });
  } catch (err) {
    console.error("For Schools page error:", err.message);
    res.status(500).send("Something went wrong loading this page.");
  }
});

// Audience landing page for individual learners — same nav dropdown.
// Shows both self-paced (live course price range) and instructor-led
// pricing, plus the same pathway catalog as /for-schools.
router.get("/for-learners", async (req, res) => {
  try {
    const info = await getCompanyInfo();
    let walletBalance = 0;
    if (req.session.user) {
      const walletResult = await pool.query("SELECT wallet_balance2 FROM users2 WHERE email = $1", [req.session.user.email]);
      walletBalance = walletResult.rows[0]?.wallet_balance2 || 0;
    }

    const instructorLedResult = await pool.query(
      `SELECT * FROM pricing_plans WHERE is_active = true AND segment = 'instructor_led'
       ORDER BY sort_order ASC, created_at ASC`
    );
    const courseRangeResult = await pool.query(
      `SELECT MIN(amount) AS min_price, MAX(amount) AS max_price,
              COUNT(*) FILTER (WHERE amount = 0) AS free_count
       FROM courses WHERE archived_at IS NULL AND amount > 0`
    );
    const pathways = await getPathwaysWithCourseCounts();

    res.render("public/forLearners", {
      info,
      isLoggedIn: !!req.session.user,
      users: req.session.user,
      walletBalance,
      activePage: "for-learners",
      instructorLedPlans: instructorLedResult.rows,
      courseRange: courseRangeResult.rows[0],
      pathways,
    });
  } catch (err) {
    console.error("For Learners page error:", err.message);
    res.status(500).send("Something went wrong loading this page.");
  }
});

router.get("/pay-event/:regId", async (req, res) => {
  const { regId } = req.params;

  try {
    const regResult = await pool.query(
      `SELECT r.*, e.title, e.amount, e.image_url, e.event_date, e.discount_deadline, e.discount_amount, e.location
       FROM event_registrations r
       JOIN events e ON r.event_id = e.id
       WHERE r.id = $1`,
      [regId]
    );

    if (regResult.rows.length === 0) {
      return res.status(404).send("Registration not found");
    }

    const reg = regResult.rows[0];
    console.log("Registration details:", reg);

    // ✅ Ensure correct amount is sent to Paystack
    // Was `e.amount` — `e` is only a SQL alias, not a JS variable in
    // scope here, so this threw a ReferenceError (crashing the page)
    // whenever a registration had neither total_amount nor amount_paid
    // set yet. reg.amount holds the same value (selected as "e.amount"
    // above, which lands on reg.amount since event_registrations has no
    // column of that name to collide with).
    reg.amount_paid = reg.total_amount || reg.amount_paid || reg.amount || 0;

    res.render("eventPayment", {
      reg,
      title: "Event Payment",
    });
  } catch (err) {
    console.error("Error loading payment page:", err);
    res.status(500).send("Server error");
  }
});


// =========================
// POST Verify Payment
// =========================

// This route has no session/login of any kind (event registration is a
// public, guest-friendly flow — regId comes from an emailed link, not an
// account), so there's no session identity for CSRF to protect. The real
// fix for the two issues found here isn't auth, it's tying the verified
// payment back to the specific registration it claims to be for:
//   1. transactions.reference is checked/recorded here too (the same
//      UNIQUE-constrained table /verify-payment uses) — previously
//      nothing stopped one real reference from being replayed against the
//      same or a different regId any number of times.
//   2. Paystack's own verify response's customer.email (set from
//      reg.registrant_email at checkout — see eventPayment.ejs's
//      PaystackPop.setup) is cross-checked against this registration's
//      registrant_email — previously any real, unrelated reference could
//      be pointed at any regId to (partially or fully) mark someone
//      else's registration paid.
router.post("/verify-event-payment", async (req, res) => {
  const { reference, regId } = req.body;

  if (!reference || typeof reference !== "string" || !regId) {
    return res.status(400).json({ success: false, message: "Missing reference or registration." });
  }

  try {
    const existing = await pool.query(
      `SELECT id FROM transactions WHERE reference = $1`,
      [reference]
    );
    if (existing.rows.length > 0) {
      return res.status(409).json({
        success: false,
        message: "This payment has already been processed.",
      });
    }

    // Fetch registration details up front — needed for the email
    // cross-check below, and no reason to call Paystack at all for a
    // regId that doesn't exist.
    const regResult = await pool.query(
      `SELECT r.*, e.amount AS event_amount
       FROM event_registrations r
       JOIN events e ON r.event_id = e.id
       WHERE r.id = $1`,
      [regId]
    );

    if (regResult.rows.length === 0) {
      return res
        .status(404)
        .json({ success: false, message: "Registration not found" });
    }

    const reg = regResult.rows[0];

    const response = await axios.get(
      `https://api.paystack.co/transaction/verify/${reference}`,
      {
        headers: {
          Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
        },
      }
    );

    const payment = response.data.data;
    console.log("Paystack Response:", payment);

    if (payment.status === "success") {
      const paidEmail = (payment.customer && payment.customer.email || "").toLowerCase().trim();
      const regEmail = (reg.registrant_email || "").toLowerCase().trim();
      if (!paidEmail || paidEmail !== regEmail) {
        console.error(
          `verify-event-payment email mismatch: paystack customer=${paidEmail} registration=${regEmail} regId=${regId} ref=${reference}`
        );
        return res.status(403).json({
          success: false,
          message: "This payment does not match this registration.",
        });
      }

      const amountPaid = payment.amount / 100; // convert from kobo
      const totalEventFee =
        reg.total_amount || reg.event_amount * (reg.num_people || 1);

      // Calculate cumulative amount
      const newTotalPaid = (reg.amount_paid || 0) + amountPaid;
      let paymentStatus = "partial";

      if (newTotalPaid >= totalEventFee) {
        paymentStatus = "completed";
      }

      // Record the reference (same ledger /verify-payment uses) BEFORE
      // updating the registration — its UNIQUE constraint is what makes
      // this reference un-replayable from here on.
      await pool.query(
        `INSERT INTO transactions (fullname, email, amount, reference, status)
         VALUES ($1, $2, $3, $4, $5)`,
        [reg.registrant_name, reg.registrant_email, amountPaid, reference, "success"]
      );

      // Update registration record
      await pool.query(
        `UPDATE event_registrations
         SET amount_paid = $1, payment_status = $2
         WHERE id = $3`,
        [newTotalPaid, paymentStatus, regId]
      );

      return res.json({
        success: true,
        message:
          paymentStatus === "completed"
            ? "Full payment completed"
            : "Partial payment recorded",
        remainingBalance:
          paymentStatus === "partial" ? totalEventFee - newTotalPaid : 0,
      });
    } else {
      return res.json({ success: false, message: "Payment failed" });
    }
  } catch (err) {
    console.error("❌ Error verifying event payment:", err.message);
    return res.status(500).json({ success: false, message: "Server error" });
  }
});

router.get("/pathways/:id", async (req, res) => {
   const { id } = req.params;

   try {
     // Get company info
     const infoResult = await pool.query(
       "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
     );
     const info = infoResult.rows[0] || {};

     // Get the pathway details
     const pathwayResult = await pool.query(
       "SELECT * FROM career_pathways WHERE id = $1",
       [id]
     );
     const pathway = pathwayResult.rows[0];

     if (!pathway) return res.status(404).send("Pathway not found");

     // Get courses under this pathway, grouped by level
     const courseResult = await pool.query(
       `SELECT * FROM courses
       WHERE career_pathway_id = $1 AND archived_at IS NULL
       ORDER BY level ASC, sort_order ASC`,
       [id]
     );

      let walletBalance = 0;
      if (req.session.user) {
        const walletResult = await pool.query(
          "SELECT wallet_balance2 FROM users2 WHERE email = $1",
          [req.session.user.email]
        );
        walletBalance = walletResult.rows[0]?.wallet_balance2 || 0;
      }

     const courses = courseResult.rows;

     const groupedCourses = {};
     courses.forEach((course) => {
       const level = course.level || "Unspecified";
       if (!groupedCourses[level]) groupedCourses[level] = [];
       groupedCourses[level].push(course);
     });

     const usersResult = await pool.query("SELECT * FROM users2");
     const users = usersResult.rows;
     const isLoggedIn = !!req.session.user; // or whatever property you use for login
     const profilePic = req.session.user
       ? req.session.user.profile_picture
       : null;
     console.log("User session:", req.session.user);
     console.log("Is user logged in:", isLoggedIn);

     res.render("singlePathway", {
       info,
       users,
       isLoggedIn: !!req.session.user,
       profilePic,
       pathway,
       groupedCourses,
       subscribed: req.query.subscribed,
       walletBalance,
       activePage: "pathway", // 👈 Pass active page
     });
   } catch (err) {
     console.error("❌ Error fetching pathway details:", err.message);
     res.status(500).send("Server error");
   }
});

// ensureCsrfToken: same reason as the "/courses" listing above — this
// page's "Enroll" form needs a real token or the POST always 403s.
router.get("/courses/:id", ensureCsrfToken, async (req, res) => {
  const { id } = req.params;

  try {
    // Company info
    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const info = infoResult.rows[0] || {};

    // Course details
    const courseResult = await pool.query(
      "SELECT * FROM courses WHERE id = $1 AND archived_at IS NULL",
      [id]
    );
    const course = courseResult.rows[0];
    if (!course) return res.status(404).send("Course not found");

    // Modules
    const modulesResult = await pool.query(
      `SELECT * FROM modules WHERE course_id = $1 AND archived_at IS NULL ORDER BY order_number ASC`,
      [id]
    );
    const modules = modulesResult.rows;

    // Course stats
    const statsResult = await pool.query(
      `
      SELECT
        (SELECT COUNT(*) FROM modules WHERE course_id = $1) AS total_modules,
        (SELECT COUNT(*) 
         FROM lessons l 
         JOIN modules m ON l.module_id = m.id 
         WHERE m.course_id = $1) AS total_lessons,
        (SELECT COUNT(*) 
         FROM quizzes q
         JOIN lessons l ON q.lesson_id = l.id
         JOIN modules m ON l.module_id = m.id
         WHERE m.course_id = $1) AS total_quizzes,
        (SELECT COUNT(*) 
         FROM module_assignments a
         JOIN modules m ON a.module_id = m.id
         WHERE m.course_id = $1) AS total_assignments,
        (SELECT COUNT(*) FROM course_projects WHERE course_id = $1) AS total_projects,
        (SELECT COUNT(*) FROM course_enrollments WHERE course_id = $1) AS total_enrolled,
        (SELECT EXISTS (
          SELECT 1 FROM courses WHERE id = $1 AND certificate_url IS NOT NULL
        )) AS has_certificate
      `,
      [id]
    );

    const courseStats = statsResult.rows[0];

    // Check if user is enrolled
    const enrolledCoursesRes = await pool.query(
      `SELECT course_id FROM course_enrollments WHERE user_id = $1`,
      [req.user?.id]
    );
    const enrolledCourseIds = enrolledCoursesRes.rows.map((r) => r.course_id);

    // Wallet balance
    let walletBalance = 0;
    if (req.session.user) {
      const walletResult = await pool.query(
        "SELECT wallet_balance2 FROM users2 WHERE email = $1",
        [req.session.user.email]
      );
      walletBalance = walletResult.rows[0]?.wallet_balance2 || 0;
    }

    // Users info (optional)
    const usersResult = await pool.query("SELECT * FROM users2");
    const users = usersResult.rows;

    const isLoggedIn = !!req.session.user;
    const profilePic = req.session.user ? req.session.user.profile_picture : null;

    res.render("singleCourse", {
      info,
      users,
      user: req.session.user || null, // the view's admin-only download-link check (user && user.role === 'admin') needs this declared even for anonymous visitors
      isLoggedIn,
      profilePic,
      course,
      enrolledCourseIds,
      walletBalance,
      modules,
      courseStats, // ← pass stats here
      subscribed: req.query.subscribed,
      activePage: "courses",
    });
  } catch (err) {
    console.error("❌ Error fetching course details:", err.message);
    res.status(500).send("Server error");
  }
});

router.get(
  "/courses/:id/curriculum/download",// 👈 explained below
  adminController.downloadCurriculum
);

  module.exports = router;
