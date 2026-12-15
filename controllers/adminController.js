const pool = require("../models/db");
const bcrypt = require("bcrypt");
const crypto = require("crypto");
// const nodemailer = require("nodemailer");
const sendEmail = require("../utils/sendEmail");
const sendEmailWithAttachment = require("../utils/sendEmailWithAttachment");
const cloudinary = require("../utils/cloudinary");
const buildFeedbackPDF = require("../utils/feedbackPdfTemplate");
const buildAnalyticsPDF = require("../utils/buildAnalyticsPDF");
const { notifyNewDirectMessage } = require("../utils/notify");
const csv = require("csv-parser");
const fs = require("fs");
const { Parser } = require("json2csv");
const PDFDocument = require("pdfkit");
const generateDefaultPassword = require("../utils/generateDefaultPassword");
// const puppeteer = require("puppeteer");
const generatePdf = require("../utils/generatePdf");
const { getQuoteDocumentPdf } = require("../services/quoteDocumentService");
const { calculateQuoteTotal, recalcAndPersistQuoteTotal, attachAddonToQuote } = require("../services/quoteCalcService");
const schoolEventNotifier = require("../services/schoolEventNotifier");
const { getAllSchoolsWithPaymentSummary } = require("../services/schoolsAdminListService");
const archiveService = require("../services/archiveService");
const { escapeHtml, formatNaira } = require("../services/platformReportSections/sectionHelpers");
const { renderCourseReportHtml, renderModuleReportHtml } = require("../utils/reportTemplate");
const { logActivityForUser } = require("../utils/activityLogger");
const path = require("path");
const axios = require("axios");
const analyticsAggregationService = require("../services/analyticsAggregationService");
const { generateClassReport, generateStudentReport } = require("../services/reportGeneratorService");
const { saveReport } = require("../services/classTermReportStore");
const { getStudentStreak } = require("../services/streakService");
const attendanceGridService = require("../services/attendanceGridService");
const { getLevelForXp } = require("../utils/xpLevels");
const portfolioService = require("../services/portfolioService");
const generateThumbnail = require("../utils/generateThumbnail");
const { withFeedback, safeRedirectTarget } = require("../utils/adminFeedback");
const { redirectToLogin } = require("../middlewares/auth");

// Renders a thumbnail via utils/generateThumbnail, uploads it to
// Cloudinary, and cleans up the local temp file — the one place both
// createCourse and editCourse go through so the two stay in sync.
async function generateAndUploadCourseThumbnail({ title, subtitle, index }) {
  const { outputPath } = await generateThumbnail({ title, subtitle, index });
  try {
    const uploaded = await cloudinary.uploader.upload(outputPath, {
      folder: "thumbnails/auto-generated",
      resource_type: "image",
    });
    return uploaded.secure_url;
  } finally {
    fs.unlink(outputPath, () => {});
  }
}

// require at top of file
const Sentiment = require('sentiment');
const sw = require('stopword');
const ExcelJS = require('exceljs');

const sentiment = new Sentiment();
// const html_to_pdf = require("html-pdf-node");


// helper: extract keywords (very simple)
function extractKeywords(text, topN = 25) {
  if (!text) return [];
  // normalize & split
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  // remove stopwords
  const filtered = sw.removeStopwords(words);

  // freq map
  const freq = {};
  filtered.forEach(w => {
    if (w.length <= 2) return;
    freq[w] = (freq[w] || 0) + 1;
  });

  // sort and return topN
  return Object.entries(freq)
    .sort((a,b) => b[1] - a[1])
    .slice(0, topN)
    .map(([word, count]) => ({ word, count }));
}

// Show forgot password form
exports.showForgotPasswordForm = (req, res) => {
  res.render("admin/forgotPassword", { message: null });
};

// Handle forgot password form submission
exports.handleForgotPassword = async (req, res) => {
  const { email } = req.body;
  const result = await pool.query("SELECT * FROM users2 WHERE email = $1", [
    email,
  ]);
  // Always show the same generic message regardless of whether the email
  // is registered — previously this branch said "Email does not exist."
  // verbatim, letting anyone enumerate valid account emails by trying
  // this form. The real reset email is still only ever sent when the
  // account is real.
  const genericMessage = "If that email is registered, a reset link has been sent.";
  // Same generic message for an archived account as for "not found" — it
  // can't be logged into anyway (see the archived_at check in
  // exports.login below), and this keeps the response identical either
  // way so it can't be used to tell the two cases apart.
  if (result.rows.length === 0 || result.rows[0].archived_at) {
    return res.render("admin/forgotPassword", {
      message: genericMessage,
    });
  }
  const user = result.rows[0];
  const token = crypto.randomBytes(32).toString("hex");
  const expires = new Date(Date.now() + 3600000); // 1 hour

  await pool.query(
    "UPDATE users2 SET reset_token = $1, reset_token_expires = $2 WHERE id = $3",
    [token, expires, user.id]
  );

  const resetUrl = `https://${req.headers.host}/admin/reset-password/${token}`;
  await sendEmail(
    email,
    "Password Reset",
    `Click <a href="${resetUrl}">here</a> to reset your password.`
  );

  res.render("admin/forgotPassword", {
    message: genericMessage,
  });
};

// Show reset password form
exports.showResetPasswordForm = async (req, res) => {
  const { token } = req.params;
  const result = await pool.query(
    "SELECT * FROM users2 WHERE reset_token = $1 AND reset_token_expires > NOW()",
    [token]
  );
  if (result.rows.length === 0) {
    return res.send("Invalid or expired token.");
  }
  res.render("admin/resetPassword", { token, message: null });
};

// Handle reset password submission
exports.handleResetPassword = async (req, res) => {
  const { token } = req.params;
  const { password, confirmPassword } = req.body;

  if (password !== confirmPassword) {
    return res.render("admin/resetPassword", {
      token,
      message: "Passwords do not match.",
    });
  }

  hashedPassword = await bcrypt.hash(password, 10); // Hash the new password
  hashedconfirmPassword = await bcrypt.hash(confirmPassword, 10); // Hash the confirm password
  const result = await pool.query(
    "SELECT * FROM users2 WHERE reset_token = $1 AND reset_token_expires > NOW()",
    [token]
  );
  if (result.rows.length === 0) {
    return res.send("Invalid or expired token.");
  }
  // const hashed = await bcrypt.hash(password, 10);
  await pool.query(
    "UPDATE users2 SET password = $1, reset_token = NULL, reset_token_expires = NULL WHERE reset_token = $2",
    [hashedPassword, token]
  );
  res.render("admin/login", {
    error: null,
    title: "Login",
    redirect: "",
    message: "Password reset successful. Please log in.",
    pendingEmail: "" 
  });
};

// Admin reset for student or teacher password
exports.resetPassword = async (req, res) => {
  try {
    const { userId } = req.params;
    const { newPassword } = req.body;

    if (!newPassword || newPassword.length < 6) {
      return res.status(400).send("Password must be at least 6 characters");
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);

    await pool.query("UPDATE users2 SET password = $1 WHERE id = $2", [
      hashedPassword,
      userId,
    ]);

    res.status(200).send("Password reset successfully");
  } catch (err) {
    console.error("Reset password error:", err);
    res.status(500).send("Server error");
  }
};

exports.showLogin = (req, res) => {
  res.render("admin/login", {
    error: null,
    title: "Login",
    redirect: req.query.redirect || "",
    pendingEmail: "", // <-- always include this
  });
};

exports.login = async (req, res) => {
  const { email, password } = req.body;
  const redirectUrl = req.query.redirect;

  try {
    // ===============================
    // 1️⃣ CHECK PENDING USERS FIRST
    // ===============================
    const pending = await pool.query(
      "SELECT otp_expires FROM pending_users WHERE email = $1",
      [email]
    );

    if (pending.rows.length > 0) {
      const expired = new Date(pending.rows[0].otp_expires) < new Date();

      if (expired) {
        // 👉 force user back to signup + OTP
        return res.render("admin/login", {
          error: "Your verification code has expired. Please verify again.",
          title: "Login",
          redirect: redirectUrl || "",
          pendingEmail: email, // 👈 key part
        });
      }

      // OTP still valid
      return res.render("admin/login", {
        error: "Account not verified. Please enter the OTP sent to your email.",
        title: "Login",
        redirect: redirectUrl || "",
        pendingEmail: email,
      });
    }

    // ===============================
    // 2️⃣ CHECK VERIFIED USERS
    // ===============================
    const result = await pool.query(
      "SELECT * FROM users2 WHERE email = $1",
      [email]
    );

    if (result.rows.length === 0) {
      return res.render("admin/login", {
        error: "Invalid credentials",
        title: "Login",
        redirect: redirectUrl || "",
        pendingEmail: "",  // <--- fix ReferenceError
      });
    }

    const user = result.rows[0];

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.render("admin/login", {
        error: "Invalid credentials",
        title: "Login",
        redirect: redirectUrl || "",
        pendingEmail: ""
      });
    }

    if (user.archived_at) {
      return res.render("admin/login", {
        error: "This account has been deactivated. Contact an administrator.",
        title: "Login",
        redirect: redirectUrl || "",
        pendingEmail: "",
      });
    }

    // ===============================
    // 3️⃣ SESSION + REDIRECT
    // ===============================
    // Regenerate the session id before establishing the authenticated
    // session (session-fixation prevention) — previously this just
    // mutated the existing session object in place, so an attacker who
    // fixed a victim's pre-login session id (e.g. via a shared network or
    // a cookie set from a sibling subdomain) would inherit a valid
    // authenticated session the moment the victim logged in.
    await new Promise((resolve, reject) => {
      req.session.regenerate((err) => (err ? reject(err) : resolve()));
    });

    req.session.user = {
      id: user.id,
      email: user.email,
      role: user.role,
      profile_picture: user.profile_picture,
      equipped_avatar_frame: user.equipped_avatar_frame,
    };

    // Read once (and cleared) by notificationBell.ejs's server-side check
    // on whichever dashboard this login lands on, to show the one-time
    // "Install our app" prompt (public/js/installPrompt.js) — a flag
    // rather than always showing it on every dashboard load, and session-
    // based rather than per-page so it fires exactly once per login
    // regardless of which of the 6 role dashboards below it lands on.
    req.session.justLoggedIn = true;

    // Only ever redirect back to a same-origin relative path. redirectUrl
    // comes straight from a query param anyone can craft, so without this
    // check a link like /admin/login?redirect=https://evil.example would
    // send a user who just typed their real password straight off this
    // site right after authenticating (open redirect).
    const safeRedirect =
      redirectUrl &&
      redirectUrl.startsWith("/") &&
      !redirectUrl.startsWith("//") &&
      !redirectUrl.includes("://") &&
      // Never "return" to logout (old ?redirect=/admin/logout links from
      // before the logout fix would otherwise log the user straight out).
      !/^\/admin\/logout(?:[/?#]|$)/i.test(redirectUrl)
        ? redirectUrl
        : null;
    if (safeRedirect) return res.redirect(safeRedirect);

    if (user.role === "admin") return res.redirect("/admin/dashboard");
    if (user.role === "school_admin") return res.redirect("/school-admin/dashboard");
    if (user.role === "teacher") return res.redirect("/teacher/dashboard");
    if (user.role === "parent") return res.redirect("/parent/dashboard");
    if (
      user.role === "student" ||
      user.role === "user" ||
      user.role === "individual_student"
    )
      return res.redirect("/student/dashboard");
    if (user.role === "instructor")
      return res.redirect("/instructor/dashboard");

    // Any other/unrecognized role: fall through here used to mean the
    // request handler returned without ever calling a res.* method —
    // Express never sends a response, so the request just hangs until the
    // client gives up (this is exactly what broke login for the
    // "individual_student" role before it was added above). A safe
    // fallback keeps that from ever happening again for any future role.
    return res.redirect("/student/dashboard");
  } catch (err) {
    console.error("Login error:", err);
    res.status(500).send("Server error");
  }
};

exports.avatarPinLogin = async (req, res) => {
  const { studentId, pin } = req.body;

  try {
    const result = await pool.query(
      `
      SELECT *
      FROM users2
      WHERE id = $1
      AND pin = $2
      AND role = 'student'
      AND classroom_login_enabled = true
      AND archived_at IS NULL
      `,
      [studentId, pin],
    );

    if (result.rows.length === 0) {
      return res.status(401).json({
        success: false,
        message: "Invalid PIN or classroom login disabled",
      });
    }

    const user = result.rows[0];

    req.session.user = {
      id: user.id,
      email: user.email,
      role: user.role,
      profile_picture: user.profile_picture,
      equipped_avatar_frame: user.equipped_avatar_frame,
    };
    req.session.justLoggedIn = true;

    return res.json({
      success: true,
      redirect: "/student/dashboard",
    });
  } catch (err) {
    console.error(err);

    res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
};

exports.logout = (req, res) => {
  // Plain redirect, NOT redirectToLogin(): that helper appends
  // ?redirect=<originalUrl>, which here is /admin/logout itself — so the
  // next successful login bounced straight back to logout and signed the
  // user out again.
  req.session.destroy(() => res.redirect("/admin/login"));
};

// inside controllers/adminController.js
exports.analyticsPage = async (req, res) => {
  if (!req.session.user || req.session.user.role !== 'admin') {
    return res.redirect('/admin/login');
  }
  try {
    const infoResult = await pool.query("SELECT * FROM company_info ORDER BY id DESC LIMIT 1");
    const info = infoResult.rows[0] || {};
    const schoolsResult = await pool.query("SELECT id, name FROM schools ORDER BY name");
    res.render('admin/analytics', { info, user: req.session.user, role: 'admin', schools: schoolsResult.rows });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
};

// Every email this platform has sent via Brevo (utils/sendEmail.js,
// utils/sendEmailWithAttachment.js), with live delivery status —
// matches eventRegistrations.ejs's convention (plain GET query-string
// filters + server-side pagination) rather than an AJAX section, since
// email_log can grow large and a simple re-render per page is the
// simplest thing that scales. Status only reflects reality once Brevo's
// Transactional webhook is pointed at /webhooks/brevo-email-events in
// the Brevo dashboard — until then every row just sits at "sent".
exports.emailLogPage = async (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const pageSize = 50;
    const offset = (page - 1) * pageSize;
    const status = req.query.status || "";
    const search = (req.query.search || "").trim();

    const conditions = [];
    const params = [];
    if (status) {
      params.push(status);
      conditions.push(`status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      conditions.push(`(recipient_email ILIKE $${params.length} OR subject ILIKE $${params.length})`);
    }
    const whereClause = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

    const [countRes, summaryRes, infoRes] = await Promise.all([
      pool.query(`SELECT COUNT(*) FROM email_log ${whereClause}`, params),
      pool.query(`SELECT status, COUNT(*)::int AS count FROM email_log GROUP BY status`),
      pool.query("SELECT * FROM company_info ORDER BY id DESC LIMIT 1"),
    ]);
    const total = parseInt(countRes.rows[0].count, 10);

    const rowsRes = await pool.query(
      `SELECT id, recipient_email, recipient_type, subject, status, sent_at, delivered_at, opened_at, last_event, last_event_at, error_message
       FROM email_log ${whereClause}
       ORDER BY sent_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pageSize, offset]
    );

    const summaryByStatus = {};
    summaryRes.rows.forEach((r) => { summaryByStatus[r.status] = r.count; });

    res.render("admin/emailLog", {
      info: infoRes.rows[0] || {},
      role: "admin",
      rows: rowsRes.rows,
      total,
      page,
      pageSize,
      totalPages: Math.max(Math.ceil(total / pageSize), 1),
      status,
      search,
      summaryByStatus,
    });
  } catch (err) {
    console.error("emailLogPage error:", err.message);
    res.status(500).send("Server error");
  }
};

exports.dashboard = async (req, res) => {
  // if (!req.session.admin) return res.redirect('/admin/login');
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }

  try {
    // Query filters
    const { gender, role, email } = req.query;
    // Step 1: Get Ministry Info
    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const info = infoResult.rows[0];

    // Step 2: Build dynamic user query
    let query = "SELECT * FROM users2 WHERE archived_at IS NULL";
    const params = [];

    if (gender) {
      params.push(gender);
      query += ` AND gender = $${params.length}`;
    }

    if (role) {
      params.push(role);
      query += ` AND role = $${params.length}`;
    }

    if (email) {
      params.push(`%${email.toLowerCase()}%`);
      query += ` AND LOWER(email) LIKE $${params.length}`;
    }

    query += " ORDER BY created_at DESC";
    const usersResult = await pool.query(query, params);
    const users = usersResult.rows;

    // Step 3: Stats
    const totalResult = await pool.query("SELECT COUNT(*) FROM users2");
    const totalUsers = parseInt(totalResult.rows[0].count);

    const lastWeekResult = await pool.query(
      "SELECT COUNT(*) FROM users2 WHERE created_at >= NOW() - INTERVAL '7 days'"
    );
    const recentUsers = parseInt(lastWeekResult.rows[0].count);

    const percentageNew =
      totalUsers > 0 ? Math.round((recentUsers / totalUsers) * 100) : 0;

    const profilePic = req.session.user
      ? req.session.user.profile_picture
      : null;

    res.render("admin/dashboard", {
      info,
      users,
      profilePic,
      // pendingFaqCount,
      totalUsers,
      recentUsers,
      percentageNew,
      gender,
      role,
      email,
      role: "admin", // ✅ important
      user: req.session.user,
    });
  } catch (error) {
    console.error(error);
    res.status(500).send("Server Error");
  }
};

exports.getUserGrowthChart = async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        TO_CHAR(created_at,'Mon') AS month,
        DATE_TRUNC('month', created_at) AS sort_month,
        COUNT(*) AS total
      FROM users2
      GROUP BY sort_month, month
      ORDER BY sort_month;
    `);

    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({
      error: err.message,
    });
  }
};

exports.getDashboardOverview = async (req, res) => {
  try {
    const data = await analyticsAggregationService.getOverviewAnalytics(null);
    res.json(data);
  } catch (err) {
    console.error(err);
    res.status(500).json({
      success: false
    });
  }
};

exports.getBusinessDashboard = async (req, res) => {
  try {
    const { year, month } = req.query;
    const data = await analyticsAggregationService.getBusinessAnalytics({ year, month });
    res.json(data);
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false });
  }
};

exports.getLearningDashboard = async (req, res) => {
  try {
    const data = await analyticsAggregationService.getLearningAnalytics(null);
    res.json(data);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to load learning dashboard data." });
  }
};

exports.getCourseAnalytics = async (req, res) => {
  try {
    const { courseId } = req.params;

    const course = await pool.query(
      `
      SELECT *
      FROM courses
      WHERE id=$1
    `,
      [courseId],
    );

    const enrollments = await pool.query(
      `
      SELECT COUNT(*)
      FROM course_enrollments
      WHERE course_id=$1
    `,
      [courseId],
    );

    const schools = await pool.query(
      `
      SELECT COUNT(*)
      FROM school_courses
      WHERE course_id=$1
    `,
      [courseId],
    );

    const modules = await pool.query(`
      SELECT COUNT(*)
      FROM modules
      WHERE course_id=$1
    `, [courseId]);

    const lessons = await pool.query(`
      SELECT COUNT(*)
      FROM lessons l
      JOIN modules m
        ON l.module_id=m.id
      WHERE m.course_id=$1
    `, [courseId]);

    const certificates = await pool.query(
      `
      SELECT COUNT(*)
      FROM user_certificates
      WHERE course_id=$1
    `,
      [courseId],
    );

    const avgQuiz = await pool.query(
      `
      SELECT ROUND(AVG(score),2) avg
      FROM quiz_submissions qs

      JOIN quizzes q
        ON qs.quiz_id=q.id

      JOIN lessons l
        ON q.lesson_id=l.id

      JOIN modules m
        ON l.module_id=m.id

      WHERE m.course_id=$1
    `,
      [courseId],
    );

    const completion = await pool.query(
      `
      SELECT
        COUNT(DISTINCT ulp.user_id) completed
      FROM user_lesson_progress ulp

      JOIN lessons l
        ON ulp.lesson_id=l.id

      JOIN modules m
        ON l.module_id=m.id

      WHERE m.course_id=$1
    `,
      [courseId],
    );

    const totalEnrollments = Number(enrollments.rows[0].count);

    const completionRate =
      totalEnrollments > 0
        ? Math.round((completion.rows[0].completed / totalEnrollments) * 100)
        : 0;

    const topStudents = await pool.query(
      `

      SELECT

        u.fullname,

        ROUND(AVG(qs.score),2) avg_score

      FROM quiz_submissions qs

      JOIN users2 u
        ON qs.student_id=u.id

      JOIN quizzes q
        ON q.id=qs.quiz_id

      JOIN lessons l
        ON l.id=q.lesson_id

      JOIN modules m
        ON m.id=l.module_id

      WHERE m.course_id=$1

      GROUP BY u.id

      ORDER BY avg_score DESC

      LIMIT 20

    `,
      [courseId],
    );

    const bottomStudents = await pool.query(
      `

      SELECT

        u.fullname,

        ROUND(AVG(qs.score),2) avg_score

      FROM quiz_submissions qs

      JOIN users2 u
        ON qs.student_id=u.id

      JOIN quizzes q
        ON q.id=qs.quiz_id

      JOIN lessons l
        ON l.id=q.lesson_id

      JOIN modules m
        ON m.id=l.module_id

      WHERE m.course_id=$1

      GROUP BY u.id

      ORDER BY avg_score ASC

      LIMIT 10

    `,
      [courseId],
    );

    res.json({
      course: course.rows[0],

      enrollments: totalEnrollments,

      schools: schools.rows[0].count,

      learners: totalEnrollments,

      modules: modules.rows[0].count,

      lessons: lessons.rows[0].count,

      certificates: certificates.rows[0].count,

      completionRate,

      avgQuiz: avgQuiz.rows[0].avg || 0,

      topStudents: topStudents.rows,

      bottomStudents: bottomStudents.rows
    });
  } catch (err) {
    console.error(err);

    res.status(500).json({
      error: err.message,
    });
  }
};

exports.getSchoolsDashboard = async (req, res) => {
  try {
    const data = await analyticsAggregationService.getSchoolsAnalytics(null);
    res.json(data);
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false });
  }
};

exports.getFinanceDashboard = async (req, res) => {
  try {
    const data = await analyticsAggregationService.getFinanceAnalytics(null);
    res.json(data);
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false });
  }
};

exports.getEngagementDashboard = async (req, res) => {
  try {
    const { page = 1, limit = 50, action, startDate, endDate } = req.query;

    // Preserve the live dashboard's free-text startDate/endDate query params
    // (distinct from the report generator's month/year period bounds) by
    // building an ad-hoc bounds object when either is supplied.
    let bounds = null;
    if (startDate || endDate) {
      bounds = {
        startDate: startDate ? new Date(startDate) : new Date(0),
        endDate: endDate ? new Date(endDate + " 23:59:59") : new Date(),
      };
    }

    const data = await analyticsAggregationService.getEngagementAnalytics(bounds, {
      page,
      limit,
      action,
    });
    res.json(data);
  } catch (err) {
    console.error(err);

    res.status(500).json({
      error: err.message,
    });
  }
};

exports.getStudentActivities = async (req, res) => {
  try {
    const { userId } = req.params;

    const result = await pool.query(
      `
        SELECT
          a.id,
          a.action,
          a.details,
          a.created_at,

          l.title AS lesson_title,
          c.title AS course_title

        FROM activities a

        LEFT JOIN lessons l
          ON l.id = COALESCE(
            a.lesson_id,
            NULLIF(
              substring(a.details FROM '([0-9]+)'),
              ''
            )::INT
          )

        LEFT JOIN modules m
          ON m.id = l.module_id

        LEFT JOIN courses c
          ON c.id = m.course_id

        WHERE a.user_id = $1

        ORDER BY a.created_at DESC
        `,
      [userId],
    );

    res.json(result.rows);
  } catch (err) {
    res.status(500).json({
      error: err.message,
    });
  }
};

exports.filterUsersAjax = async (req, res) => {
  try {
    const { gender, role, email } = req.query;

    let query = `SELECT * FROM users2 WHERE archived_at IS NULL`;
    const values = [];

    if (gender) {
      values.push(gender);
      query += ` AND gender = $${values.length}`;
    }

    if (role) {
      values.push(role);
      query += ` AND role = $${values.length}`;
    }

    if (email) {
      values.push(`%${email}%`);
      query += ` AND email ILIKE $${values.length}`;
    }

    const result = await pool.query(query, values);
    res.json(result.rows);

  } catch (err) {
    console.error(err);
    res.status(500).json([]);
  }
};

exports.exportAnalyticsPDF = async (req, res) => {
  try {
    // Fetch all analytics in parallel
    const [
      overview,
      users,
      courses,
      quizzes,
      activity,
      finance,
      eventPaymentDetails,
    ] = await Promise.all([
      // OVERVIEW
      (async () => {
        const total = await pool.query(
          "SELECT COUNT(*)::int AS total_users FROM users2",
        );
        const roles = await pool.query(
          "SELECT role, COUNT(*)::int AS count FROM users2 GROUP BY role",
        );
        const newbies = await pool.query(`
          SELECT
            COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '1 day')::int AS new_24h,
            COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days')::int AS new_7d,
            COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days')::int AS new_30d
          FROM users2;
        `);
        const dau = await pool.query(
          "SELECT COUNT(DISTINCT user_id)::int AS dau FROM activities WHERE created_at >= NOW() - INTERVAL '1 day'",
        );

        return {
          total_users: total.rows[0].total_users,
          roles: roles.rows,
          new_users: newbies.rows[0],
          dau: dau.rows[0].dau,
        };
      })(),

      // USERS
      (async () => {
        const byRole = await pool.query(
          "SELECT role, COUNT(*)::int AS count FROM users2 GROUP BY role",
        );
        const active = await pool.query(
          "SELECT COUNT(*)::int AS active_48h FROM activities WHERE created_at >= NOW() - INTERVAL '48 hours'",
        );
        const inactive = await pool.query(`
          SELECT COUNT(*)::int AS inactive_30d 
          FROM users2 
          WHERE id NOT IN (
            SELECT DISTINCT user_id FROM activities 
            WHERE created_at >= NOW() - INTERVAL '30 days'
          )
        `);

        return {
          byRole: byRole.rows,
          active: active.rows[0].active_48h,
          inactive: inactive.rows[0].inactive_30d,
        };
      })(),

      // COURSES
      (async () => {
        const counts = await pool.query(`
          SELECT
            (SELECT COUNT(*) FROM courses) AS total_courses,
            (SELECT COUNT(*) FROM modules) AS total_modules,
            (SELECT COUNT(*) FROM lessons) AS total_lessons;
        `);

        const topCourses = await pool.query(`
          WITH lesson_count AS (
            SELECT c.id AS course_id, COUNT(l.id)::int AS total_lessons
            FROM courses c
            LEFT JOIN modules m ON m.course_id = c.id
            LEFT JOIN lessons l ON l.module_id = m.id
            GROUP BY c.id
          ),
          completed_lessons AS (
            SELECT m.course_id, ulp.user_id, COUNT(ulp.lesson_id)::int AS completed_lessons
            FROM user_lesson_progress ulp
            JOIN lessons l ON l.id = ulp.lesson_id
            JOIN modules m ON m.id = l.module_id
            GROUP BY m.course_id, ulp.user_id
          ),
          avg_completion AS (
            SELECT course_id, AVG(completed_lessons)::numeric(6,2) AS avg_completed_lessons
            FROM completed_lessons
            GROUP BY course_id
          )
          SELECT
            c.id,
            c.title,
            lc.total_lessons,
            COALESCE(indiv.count,0) AS individual_enrollments,
            COALESCE(school.count,0) AS school_enrollments,
            COALESCE(indiv.count,0) + COALESCE(school.count,0) AS total_enrollments,
            COALESCE(ac.avg_completed_lessons,0)::numeric(6,2) AS avg_completed_lessons,
            CASE WHEN lc.total_lessons > 0 THEN
              ROUND((COALESCE(ac.avg_completed_lessons,0) / lc.total_lessons) * 100, 2)
            ELSE 0 END AS avg_progress
          FROM courses c
          LEFT JOIN lesson_count lc ON lc.course_id = c.id
          LEFT JOIN avg_completion ac ON ac.course_id = c.id
          LEFT JOIN (
            SELECT course_id, COUNT(*)::int AS count FROM course_enrollments GROUP BY course_id
          ) indiv ON indiv.course_id = c.id
          LEFT JOIN (
            SELECT sc.course_id, COUNT(us.user_id)::int AS count
            FROM school_courses sc
            JOIN user_school us 
              ON us.school_id = sc.school_id
             AND us.role_in_school = 'student'
             AND us.approved = true
            GROUP BY sc.course_id
          ) school ON school.course_id = c.id
          ORDER BY total_enrollments DESC
          LIMIT 10;
        `);

        return {
          counts: counts.rows[0],
          topCourses: topCourses.rows,
        };
      })(),

      // QUIZZES
      (async () => {
        const summary = await pool.query(`
          SELECT
            (SELECT COUNT(*) FROM quizzes)::int AS total_quizzes,
            (SELECT COUNT(*) FROM quiz_submissions)::int AS total_quiz_submissions,
            (SELECT COALESCE(AVG(score),0) FROM quiz_submissions)::numeric(6,2) AS avg_score;
        `);

        const passFail = await pool.query(
          "SELECT passed, COUNT(*)::int AS count FROM quiz_submissions GROUP BY passed",
        );

        return { summary: summary.rows[0], passFail: passFail.rows };
      })(),

      // ACTIVITY
      (async () => {
        const feed = await pool.query(`
          SELECT id, user_id, role, action, details, created_at
          FROM activities
          ORDER BY created_at DESC
          LIMIT 50
        `);
        return feed.rows;
      })(),

      // FINANCE
      (async () => {
        const revenue = await pool.query(`
          SELECT 
            COALESCE(SUM(amount),0)::numeric(12,2) AS total_revenue,
            COALESCE(SUM(amount) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days'),0)::numeric(12,2) AS revenue_30d
          FROM transactions;
        `);

        const schoolPayments = await pool.query(`
          SELECT status, COUNT(*)::int AS count FROM school_payments GROUP BY status
        `);

        const eventPayments = await pool.query(`
          SELECT payment_status, COUNT(*)::int AS count,
                 COALESCE(SUM(amount_paid),0)::numeric(12,2) AS total_collected
          FROM event_registrations
          GROUP BY payment_status
        `);

        return {
          revenue: revenue.rows[0],
          schoolPayments: schoolPayments.rows,
          eventPayments: eventPayments.rows,
        };
      })(),

      // EVENT PAYMENT DETAILS
      (async () => {
        const q = await pool.query(`
          SELECT 
            er.id, er.registrant_name, er.registrant_email, er.registrant_phone,
            er.payment_status, er.amount_paid, er.balance_due, er.total_amount,
            er.num_people, er.child_names, er.payment_option, er.created_at,
            ev.title AS event_title
          FROM event_registrations er
          JOIN events ev ON ev.id = er.event_id
          ORDER BY er.created_at DESC
        `);
        return q.rows;
      })(),
    ]);

    // Build HTML
    const html = buildAnalyticsPDF({
      overview,
      users: { byRole: users.byRole, active: users.active, inactive: users.inactive },
      courses: { counts: courses.counts, topCourses: courses.topCourses },
      quizzes: { summary: quizzes.summary, passFail: quizzes.passFail },
      activity: { feed: activity },
      finance,
      eventPaymentDetails,
    });

    // Launch Puppeteer with sandbox flags
    // const browser = await puppeteer.launch({
    //   headless: true,
    //   args: ["--no-sandbox", "--disable-setuid-sandbox"],
    // });

    // const page = await browser.newPage();
    // await page.setContent(html, { waitUntil: "networkidle0" });

    // // Generate PDF
    // const pdf = await page.pdf({ format: "A4", printBackground: true });

    // await browser.close();

    const pdf = await generatePdf(html);

    // Send PDF to client
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", "inline; filename=analytics.pdf");
    res.send(pdf);

   

    // const browser = await puppeteer.launch({
    //   headless: true,
    //   args: ["--no-sandbox", "--disable-setuid-sandbox"],
    // });

    // const page = await browser.newPage();

    // await page.setContent(html, { waitUntil: "networkidle0" });

    // const pdf = await page.pdf({
    //   format: "A4",
    //   printBackground: true,
    // });

    // await browser.close();

    // res.setHeader("Content-Type", "application/pdf");
    // res.setHeader("Content-Disposition", "inline; filename=analytics.pdf");
    // res.send(pdf);

  } catch (err) {
    console.error("Analytics PDF Export Error:", err);
    res.status(500).send("Failed to generate analytics PDF");
  }
};

// Admin Analytics' Range/School dropdowns (views/admin/analytics.ejs) were
// decorative — present in the DOM, read by nothing. Shared across every
// exports.<stat> function below: a day-window (7/30/90, default 30) and an
// optional schools.id, scoping every query that can meaningfully support
// it via user_school (approved=true) for user-based counts, or a direct
// school_id column where one exists (quotes). Metrics with no honest
// school linkage (e.g. `transactions` has no user_id/school_id at all,
// just a loose email string) are deliberately left platform-wide rather
// than forcing a fragile join.
function parseStatsRange(req) {
  const n = parseInt(req.query.range, 10);
  return [7, 30, 90].includes(n) ? n : 30;
}
// 'individual' is a real third state, not just "no filter" — it means
// "users with NO approved user_school row" (client-requested: the School
// dropdown needs to be able to isolate non-school users specifically, not
// just pick one school at a time or see everyone combined).
function parseStatsSchoolId(req) {
  if (req.query.schoolId === "individual") return "individual";
  const n = parseInt(req.query.schoolId, 10);
  return Number.isInteger(n) ? n : null;
}

// Builds the "AND <idColumn> [IN|NOT IN] (SELECT user_id FROM user_school
// ...)" fragment shared by overview/users/quizzes/activity below, given
// the already-built params array so far (appends to it, never reorders
// earlier placeholders). idColumn is whatever column holds the user id in
// that query's own WHERE scope (e.g. "id" on users2, "user_id" on
// activities, "student_id" on quiz_submissions).
function buildSchoolScopeClause(schoolId, idColumn, existingParams) {
  if (schoolId === "individual") {
    return {
      clause: `AND ${idColumn} NOT IN (SELECT user_id FROM user_school WHERE approved = true)`,
      params: existingParams,
    };
  }
  if (schoolId) {
    return {
      clause: `AND ${idColumn} IN (SELECT user_id FROM user_school WHERE school_id = $${existingParams.length + 1} AND approved = true)`,
      params: [...existingParams, schoolId],
    };
  }
  return { clause: "", params: existingParams };
}

exports.overview = async (req, res) => {
  try {
    const range = parseStatsRange(req);
    const schoolId = parseStatsSchoolId(req);
    const scoped = buildSchoolScopeClause(schoolId, "id", []);
    const activityScoped = buildSchoolScopeClause(schoolId, "user_id", []);

    const total = await pool.query(`SELECT COUNT(*)::int AS total_users FROM users2 WHERE 1=1 ${scoped.clause}`, scoped.params);
    const roles = await pool.query(`SELECT role, COUNT(*)::int AS count FROM users2 WHERE 1=1 ${scoped.clause} GROUP BY role`, scoped.params);
    const newbies = await pool.query(
      `SELECT COUNT(*) FILTER (WHERE created_at >= NOW() - ($${scoped.params.length + 1} || ' days')::interval)::int AS new_in_range
       FROM users2 WHERE 1=1 ${scoped.clause}`,
      [...scoped.params, range]
    );
    const dau = await pool.query(
      `SELECT COUNT(DISTINCT user_id)::int AS dau FROM activities WHERE created_at >= NOW() - INTERVAL '1 day' ${activityScoped.clause}`,
      activityScoped.params
    );

    // Always computed, regardless of which School filter is selected —
    // this is the actual "schools vs non-school users" correlation the
    // Range/School dropdowns alone can't show (they narrow to ONE slice
    // at a time; this shows the whole split at a glance). approved=true
    // only — a pending/unapproved school link doesn't make someone a real
    // member of that school yet.
    const userSegments = await pool.query(
      `SELECT
        (SELECT COUNT(DISTINCT user_id)::int FROM user_school WHERE approved = true) AS school_linked,
        (SELECT COUNT(*)::int FROM users2 WHERE id NOT IN (SELECT user_id FROM user_school WHERE approved = true)) AS independent`
    );

    res.json({
      totalUsers: total.rows[0].total_users,
      roles: roles.rows,
      newUsers: { new_in_range: newbies.rows[0].new_in_range, range },
      dau: dau.rows[0].dau,
      userSegments: userSegments.rows[0],
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
};

exports.addUser = async (req, res) => {

  async function generateSchoolId() {

    let schoolId;
    let exists = true;

    while (exists) {

        schoolId =
            "SCH-" +
            Math.floor(100000 + Math.random() * 900000);

        const check = await pool.query(
            `
            SELECT id
            FROM schools
            WHERE school_id=$1
            `,
            [schoolId]
        );

        exists = check.rows.length > 0;
    }

    return schoolId;
} 

  try {
    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );

    const company = infoResult.rows[0] || {};

    // const { fullname, email, phone, gender, role, schoolId } = req.body;
    let { fullname,email,phone,gender,role,schoolId } = req.body;

    // Random per-account default password — previously a fixed
    // "12345678" for every account this form created (including
    // admin/school_admin/teacher roles with no PIN-based fallback
    // login). The real value is still emailed to the new user below
    // (see "${defaultPassword}" further down), so nothing about the
    // notification flow changes — it just stops being predictable.
    const defaultPassword = generateDefaultPassword();

    const hashedPassword = await bcrypt.hash(defaultPassword, 10);

    const roleConfig = {
  admin: {
    title: "Administrator Account",
    subject: "Administrator Account Created",
    loginUrl: "https://acad.jkthub.com/admin/login",
    welcome:
      "Your administrator account has been created. You now have full administrative access to manage the platform, users, courses, reports, and system settings.",
    description:
      "You can now access your Administrator Dashboard to manage the platform, users, courses, reports and system settings.",
    instructions: [
      "Visit the Administrator Login page.",
      "Login with your email address.",
      "Enter your temporary password.",
      "Manage users, courses, reports and platform settings.",
      "Change your password immediately from your Profile page."
    ]
  },

  school_admin: {
    title: "School Administrator Account",
    subject: "School Administrator Account Created",
    loginUrl: "https://acad.jkthub.com/admin/login",
    welcome:
      "Your School Administrator account has been created. You can now manage your school, teachers, students, classes and academic records.",
    description:
      "You can now access your School Administrator Dashboard to manage your school's settings, teachers, students and academic records.",
    instructions: [
      "Login using your email.",
      "Manage your school's teachers.",
      "Manage students and classes.",
      "Configure school settings.",
      "Change your password from your Profile page."
    ]
  },

  teacher: {
    title: "Teacher Account",
    subject: "Teacher Account Created",
    loginUrl: "https://acad.jkthub.com/admin/login",
    welcome:
      "Welcome! Your teacher account is ready. You can now manage your classes, lessons, quizzes, assignments and student results.",
    description:
      "You can now access your Teacher Dashboard to manage classes, lessons, assignments, quizzes, attendance and student results.",
    instructions: [
      "Login with your email.",
      "Access your teaching dashboard.",
      "Create lessons and assignments.",
      "Monitor students' progress.",
      "Change your password from your Profile page."
    ]
  },

  school_student: {
    title: "Student Account",
    subject: "Student Account Created",
    loginUrl: "https://acad.jkthub.com/admin/login",
    welcome:
      "Welcome to the learning platform. Your student account has been created successfully.",
    description:
      "You can now access your Student Dashboard to manage your courses, lessons, quizzes, assignments and certificates.",
    instructions: [
      "Login with your email.",
      "Access your enrolled courses.",
      "Complete lessons, quizzes and assignments.",
      "Track your progress and certificates.",
      "Change your password from your Profile page."
    ]
  },

  parent: {
    title: "Parent Account",
    subject: "Parent Account Created",
    loginUrl: "https://acad.jkthub.com/admin/login",
    welcome:
      "Your parent account is ready. You can now monitor your children's learning progress, invoices and reports.",
    description:
      "You can now access your Parent Dashboard to monitor your children's academic progress, view invoices and reports.",
    instructions: [
      "Login using your email.",
      "View your children.",
      "Monitor academic progress.",
      "Access invoices and receipts.",
      "Change your password from your Profile page."
    ]
  },

  instructor: {
    title: "Instructor Account",
    subject: "Instructor Account Created",
    loginUrl: "https://acad.jkthub.com/admin/login",
    welcome:
      "Welcome! Your instructor account has been created successfully.",
    description:
      "You can now access your Instructor Dashboard to manage your courses, lessons, quizzes and student progress.",
    instructions: [
      "Login using your email.",
      "Manage your courses.",
      "Upload lessons and quizzes.",
      "Review learners' progress.",
      "Change your password from your Profile page."
    ]
  },

  user: {
    title: "Learning Account",
    subject: "Welcome to Our Learning Platform",
    loginUrl: "https://acad.jkthub.com/admin/login",
    welcome:
      "Welcome! Your learning account has been created successfully.",
    description:
      "You can now access your learning dashboard to manage your courses, lessons, quizzes, assignments and certificates.",
    instructions: [
      "Login with your email.",
      "Start learning.",
      "Take quizzes and assignments.",
      "Earn certificates.",
      "Change your password from your Profile page."
    ]
  }
};

const userRole = role || "user";

const config = roleConfig[userRole] || roleConfig.user;

if(role==="teacher" || role==="student"){

    if(!schoolId){
        throw new Error("School ID is required.");
    }

    const school = await pool.query(
        `
        SELECT *
        FROM schools
        WHERE school_id=$1 AND archived_at IS NULL
        `,
        [schoolId]
    );

    if(school.rows.length===0){
        throw new Error("Invalid School ID");
    }

}

    const existingUser = await pool.query(
      `
      SELECT id
      FROM users2
      WHERE email=$1
      `,
      [email]
  );

  if (existingUser.rows.length > 0) {
      req.flash("error", "Email already exists.");
      return res.redirect("/admin/students");
      }
    
    const insert = await pool.query(
    `
    INSERT INTO users2
    (fullname,email,phone,gender,password,role)
    VALUES($1,$2,$3,$4,$5,$6)
    RETURNING id
    `,
    [
        fullname,
        email,
        phone,
        gender,
        hashedPassword,
        role
    ]
    );

    const userId = insert.rows[0].id;

    let createdSchoolId = schoolId;

if(role === "school_admin"){

    createdSchoolId = await generateSchoolId();

    await pool.query(
        `
        INSERT INTO schools
        (
            school_id,
            name,
            address,
            email,
            phone,
            created_by
        )
        VALUES
        ($1,$2,$3,$4,$5,$6)
        `,
        [
            createdSchoolId,
            req.body.schoolName,
            req.body.schoolAddress,
            req.body.schoolEmail,
            req.body.schoolPhone,
            userId
        ]
    );

}
    
    if(
        role==="teacher" ||
        role==="student" ||
        role==="school_admin"
    ){

        const school =
          await pool.query(
          `
          SELECT id
          FROM schools
          WHERE school_id=$1
          `,
          [createdSchoolId]
          );

        await pool.query(
            `
            INSERT INTO user_school
            (
                user_id,
                school_id,
                role_in_school,
                approved
            )
            VALUES
            ($1,$2,$3,true)
            `,
            [
                userId,
                school.rows[0].id,
                role
            ]
        );

    }

    // ==========================
    // Send Welcome Email
    // ==========================

    // const loginUrl = "https://acad.jkthub.com/admin/login"; // change if necessary
    const loginUrl = config.loginUrl;

    const html = `

    <meta
name="viewport"
content="width=device-width, initial-scale=1.0">

<div style="
background:#f4f4f4;
padding:40px;
font-family:Calibri,Arial,sans-serif;
">

<div style="
max-width:720px;
width:100%;
margin:auto;
background:#fff;
border-radius:10px;
overflow:hidden;
box-shadow:0 5px 20px rgba(0,0,0,.08);
">

<div style="
background:#b89b5e;
padding:25px;
text-align:center;
color:white;
">

<img
src="${company.logo_url || ""}"
width="80">

<h2 style="margin:15px 0 5px;">
${company.company_name || ""}
</h2>

<p style="margin:0;">
${config.title}
</p>

</div>

<div style="padding:25px;">

<h2 style="margin-top:0;color:#333;">
Hello ${fullname},
</h2>

<p>
${config.welcome}
</p>

<p>
${config.description}
</p>

<table
style="
width:100%;
border-collapse:collapse;
margin:25px 0;
">

<tr>
<td style="padding:12px;border-bottom:1px solid #eee;">
<b>Login Email</b>
</td>

<td style="border-bottom:1px solid #eee; word-break:break-all;
overflow-wrap:anywhere;">
${email}
</td>
</tr>

<tr>
<td style="padding:12px;border-bottom:1px solid #eee;">
<b>Temporary Password</b>
</td>

<td style="border-bottom:1px solid #eee;">
${defaultPassword}
</td>
</tr>

<tr>
<td style="padding:12px;">
<b>Role</b>
</td>

<td>
${role || "Student"}
</td>
</tr>

${role === "school_admin" ? `
<tr>
<td style="padding:12px;border-bottom:1px solid #eee;">
<b>School ID</b>
</td>

<td style="border-bottom:1px solid #eee;">
${createdSchoolId}
</td>
</tr>
` : ""}


</table>

<div
style="
background:#faf8f1;
padding:20px;
border-left:5px solid #b89b5e;
margin:25px 0;
">

<b>How to Login</b>


<ol style="line-height:28px;padding-left:20px;">
${config.instructions.map(step => `
<li>${step}</li>
`).join("")}
</ol>

</div>

<div style="text-align:center;margin:35px 0;">

<a href="${loginUrl}"
style="
background:#b89b5e;
color:white;
text-decoration:none;
padding:14px 30px;
border-radius:6px;
display:inline-block;
font-weight:bold;
">
Login Now
</a>

</div>

<p>
<b>Important:</b><br>
For your security, we strongly recommend changing your password immediately after your first login. You can do this anytime from your <b>Profile</b> page.
</p>

<p>

If you experience any difficulty accessing your account,
please contact our support team.

</p>

<br>

Kind regards,

<br><br>

<b>
${company.company_name || ""}
</b>

</div>

<div style="
background:#222;
color:#fff;
padding:20px;
text-align:center;
font-size:12px;
">

© ${new Date().getFullYear()}
${company.company_name || ""}

</div>

</div>

</div>
`;

    await sendEmail(
      email,
      `🎉 ${config.subject}`,
      html
    );

    // res.redirect("/admin/students");
    req.flash(
    "success",
    `School created successfully.
    School ID: ${createdSchoolId}`
    );

    res.redirect("/admin/students");

  } catch (err) {
    console.error(err);
    res.redirect("/admin/students");
  }
};

exports.checkSchool = async (req, res) => {

    const { schoolId } = req.params;

    const school = await pool.query(
        `
        SELECT *
        FROM schools
        WHERE school_id=$1 AND archived_at IS NULL
        `,
        [schoolId]
    );

    if(school.rows.length){

        return res.json({

            found:true,

            school:school.rows[0]

        });

    }

    res.json({

        found:false

    });

};

exports.users = async (req, res) => {
  try {
    const schoolId = parseStatsSchoolId(req);
    const scoped = buildSchoolScopeClause(schoolId, "id", []);
    const activityScoped = buildSchoolScopeClause(schoolId, "user_id", []);

    const byRole = await pool.query(`SELECT role, COUNT(*)::int AS count FROM users2 WHERE 1=1 ${scoped.clause} GROUP BY role`, scoped.params);
    const active = await pool.query(
      `SELECT COUNT(DISTINCT user_id)::int AS active_48h FROM activities WHERE created_at >= NOW() - INTERVAL '48 hours' ${activityScoped.clause}`,
      activityScoped.params
    );
    const inactive = await pool.query(
      `SELECT COUNT(*)::int AS inactive_30d FROM users2
       WHERE id NOT IN (SELECT DISTINCT user_id FROM activities WHERE created_at >= NOW() - INTERVAL '30 days') ${scoped.clause}`,
      scoped.params
    );

    res.json({ byRole: byRole.rows, active: active.rows[0].active_48h, inactive: inactive.rows[0].inactive_30d });
  } catch (err) { console.error(err); res.status(500).json({error:'Server error'}); }
};

exports.courses = async (req, res) => {
  try {
    const range = parseStatsRange(req);
    const schoolId = parseStatsSchoolId(req);
    // Individual enrollments have no school membership by definition, so
    // the school filter only narrows the school-enrollment count — an
    // individual-learner column staying platform-wide alongside a
    // school-scoped one is the honest shape here, not a bug. $1 is always
    // `range` below; schoolId (when present) is always $2.
    const schoolEnrollFilter = schoolId ? `AND us.school_id = $2` : '';
    const schoolParam = schoolId ? [schoolId] : [];

    const counts = await pool.query(`
      SELECT
        (SELECT COUNT(*) FROM courses) AS total_courses,
        (SELECT COUNT(*) FROM modules) AS total_modules,
        (SELECT COUNT(*) FROM lessons) AS total_lessons;
    `);

    const topCourses = await pool.query(`
      WITH lesson_count AS (
        SELECT 
          c.id AS course_id,
          COUNT(l.id)::int AS total_lessons
        FROM courses c
        LEFT JOIN modules m ON m.course_id = c.id
        LEFT JOIN lessons l ON l.module_id = m.id
        GROUP BY c.id
      ),

      completed_lessons AS (
        SELECT 
          m.course_id,
          ulp.user_id,
          COUNT(ulp.lesson_id)::int AS completed_lessons
        FROM user_lesson_progress ulp
        JOIN lessons l ON l.id = ulp.lesson_id
        JOIN modules m ON m.id = l.module_id
        GROUP BY m.course_id, ulp.user_id
      ),

      avg_completion AS (
        SELECT 
          course_id,
          AVG(completed_lessons)::numeric(6,2) AS avg_completed_lessons
        FROM completed_lessons
        GROUP BY course_id
      )

      SELECT
        c.id,
        c.title,

        lc.total_lessons,

        -- INDIVIDUAL ENROLLMENTS
        COALESCE(indiv.count, 0) AS individual_enrollments,

        -- SCHOOL ENROLLMENTS
        COALESCE(school.count, 0) AS school_enrollments,

        -- TOTAL ENROLLMENTS
        COALESCE(indiv.count,0) + COALESCE(school.count,0) AS total_enrollments,

        -- AVERAGE COMPLETED LESSONS (REAL DATA)
        COALESCE(ac.avg_completed_lessons, 0)::numeric(6,2) AS avg_completed_lessons,

        -- AVG PROGRESS (%) = completed / total lessons × 100
        CASE 
          WHEN lc.total_lessons > 0 THEN
            ROUND((COALESCE(ac.avg_completed_lessons, 0) / lc.total_lessons) * 100, 2)
          ELSE 0
        END AS avg_progress

      FROM courses c

      LEFT JOIN lesson_count lc ON lc.course_id = c.id
      LEFT JOIN avg_completion ac ON ac.course_id = c.id

      -- INDIVIDUAL ENROLLMENTS (within the selected date range)
      LEFT JOIN (
        SELECT course_id, COUNT(*)::int AS count
        FROM course_enrollments
        WHERE enrolled_at >= NOW() - ($1 || ' days')::interval
        GROUP BY course_id
      ) indiv ON indiv.course_id = c.id

      -- SCHOOL ENROLLMENTS (within the selected date range, and school if given)
      LEFT JOIN (
        SELECT
          sc.course_id,
          COUNT(us.user_id)::int AS count
        FROM school_courses sc
        JOIN user_school us
              ON us.school_id = sc.school_id
             AND us.role_in_school = 'student'
             AND us.approved = true
        WHERE us.joined_at >= NOW() - ($1 || ' days')::interval
          ${schoolEnrollFilter}
        GROUP BY sc.course_id
      ) school ON school.course_id = c.id

      ORDER BY total_enrollments DESC
      LIMIT 10;
    `, [range, ...schoolParam]);

    res.json({
      counts: counts.rows[0],
      topCourses: topCourses.rows,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server error" });
  }
};

exports.progress = async (req, res) => {
  try {
    const lessonsToday = await pool.query("SELECT COUNT(*)::int AS lessons_completed_today FROM user_lesson_progress WHERE completed_at >= CURRENT_DATE");
    const moduleComps = await pool.query("SELECT COUNT(*)::int AS module_completions FROM unlocked_modules");
    const courseProgress = await pool.query(`
      SELECT COUNT(*) FILTER (WHERE progress >= 100)::int AS courses_completed,
             COUNT(*)::int AS total_enrollments
      FROM course_enrollments;
    `);

    res.json({
      lessonsCompletedToday: lessonsToday.rows[0].lessons_completed_today,
      moduleCompletions: moduleComps.rows[0].module_completions,
      courseProgress: courseProgress.rows[0]
    });
  } catch (err) { console.error(err); res.status(500).json({error:'Server error'}); }
};

exports.quizzes = async (req, res) => {
  try {
    const range = parseStatsRange(req);
    const schoolId = parseStatsSchoolId(req);
    const scoped = buildSchoolScopeClause(schoolId, "student_id", [range]);
    const { clause: schoolFilter, params } = scoped;

    const q = await pool.query(
      `SELECT
        (SELECT COUNT(*) FROM quizzes)::int AS total_quizzes,
        (SELECT COUNT(*) FROM quiz_submissions WHERE created_at >= NOW() - ($1 || ' days')::interval ${schoolFilter})::int AS total_quiz_submissions,
        (SELECT COALESCE(AVG(score),0) FROM quiz_submissions WHERE created_at >= NOW() - ($1 || ' days')::interval ${schoolFilter})::numeric(6,2) AS avg_score;
      `,
      params
    );
    const passFail = await pool.query(
      `SELECT passed, COUNT(*)::int AS count FROM quiz_submissions
       WHERE created_at >= NOW() - ($1 || ' days')::interval ${schoolFilter}
       GROUP BY passed`,
      params
    );

    res.json({ summary: q.rows[0], passFail: passFail.rows, range });
  } catch (err) { console.error(err); res.status(500).json({error:'Server error'}); }
};

// True platform revenue, broken into its 3 genuinely non-overlapping
// sources — see services/analyticsAggregationService.js's
// getOverviewAnalytics for the full trace of every money-writing path in
// this codebase that justifies this model:
//
// 1. Wallet & Direct Payments (`transactions`, status='success', excluding
//    'TERM-REACT-%' references): every real Paystack charge — wallet
//    top-ups, parent-funds-child, parent-pays-term-reactivation, AND
//    event ticket payments all land here. TERM-REACT-% rows are a student
//    spending their OWN already-funded wallet to reactivate a term — an
//    internal transfer of money already counted once when that wallet was
//    funded, not new money, so excluded to avoid double-counting it.
//    Platform-wide only: this table has no user_id/school_id (just a
//    loose email string), so it can't be honestly split by school.
// 2. School Fees (`school_payments`/`quotes`): the only source with a
//    real, direct school_id — fully filterable by the School dropdown.
//    Zero for the "individual" filter by definition (school fees are
//    inherently school-scoped).
// 3. Parent Training (`parent_payments`): parents are never school-linked
//    (confirmed — no code anywhere creates a user_school row with
//    role_in_school='parent'), so this is always "individual" money and
//    never attributable to a specific school.
async function getRevenueBySource(range, schoolId) {
  const walletAndDirect = await pool.query(
    `SELECT
      COALESCE(SUM(amount),0)::numeric(12,2) AS all_time,
      COALESCE(SUM(amount) FILTER (WHERE created_at >= NOW() - ($1 || ' days')::interval),0)::numeric(12,2) AS in_range
    FROM transactions WHERE status = 'success' AND reference NOT LIKE 'TERM-REACT-%';`,
    [range]
  );

  // School fees: zero out entirely for "individual" (schools, by
  // definition, have no individual-user revenue) rather than running a
  // query that would just always return 0 anyway.
  let schoolFees = { all_time: 0, in_range: 0 };
  if (schoolId !== "individual") {
    const schoolFilter = schoolId ? "AND q.school_id = $2" : "";
    const schoolParams = schoolId ? [range, schoolId] : [range];
    const schoolRes = await pool.query(
      `SELECT
        COALESCE(SUM(sp.amount),0)::numeric(12,2) AS all_time,
        COALESCE(SUM(sp.amount) FILTER (WHERE sp.payment_date >= NOW() - ($1 || ' days')::interval),0)::numeric(12,2) AS in_range
      FROM school_payments sp
      JOIN quotes q ON q.id = sp.quote_id
      WHERE 1=1 ${schoolFilter};`,
      schoolParams
    );
    schoolFees = schoolRes.rows[0];
  }

  // Parent training: zero out for a SPECIFIC school (this money is never
  // attributable to any one school) but still shown for "All Schools" and
  // "individual", since it's always individual money.
  let parentTraining = { all_time: 0, in_range: 0 };
  if (!schoolId || schoolId === "individual") {
    const parentRes = await pool.query(
      `SELECT
        COALESCE(SUM(amount),0)::numeric(12,2) AS all_time,
        COALESCE(SUM(amount) FILTER (WHERE payment_date >= NOW() - ($1 || ' days')::interval),0)::numeric(12,2) AS in_range
      FROM parent_payments;`,
      [range]
    );
    parentTraining = parentRes.rows[0];
  }

  const toNum = (v) => parseFloat(v) || 0;
  return {
    walletAndDirect: { all_time: toNum(walletAndDirect.rows[0].all_time), in_range: toNum(walletAndDirect.rows[0].in_range) },
    schoolFees: { all_time: toNum(schoolFees.all_time), in_range: toNum(schoolFees.in_range) },
    parentTraining: { all_time: toNum(parentTraining.all_time), in_range: toNum(parentTraining.in_range) },
  };
}

exports.finance = async (req, res) => {
  try {
    const range = parseStatsRange(req);
    const schoolId = parseStatsSchoolId(req);

    const bySource = await getRevenueBySource(range, schoolId);
    const total_revenue = bySource.walletAndDirect.all_time + bySource.schoolFees.all_time + bySource.parentTraining.all_time;
    const revenue_range = bySource.walletAndDirect.in_range + bySource.schoolFees.in_range + bySource.parentTraining.in_range;

    // School payments by status (status lives on the linked quote, not on
    // school_payments itself) — quotes.school_id is a direct, reliable
    // column, so the School filter applies cleanly here. Not meaningful
    // for "individual" (school payments are inherently school-scoped) —
    // returns empty rather than running a query that's always empty.
    const schoolPayments = schoolId === "individual"
      ? { rows: [] }
      : await pool.query(
          `SELECT q.status, COUNT(*)::int AS count
          FROM school_payments sp
          JOIN quotes q ON q.id = sp.quote_id
          WHERE 1=1 ${schoolId ? 'AND q.school_id = $1' : ''}
          GROUP BY q.status`,
          schoolId ? [schoolId] : []
        );

    // Event payments by status — platform-wide only (event registrants
    // have no user_id/school_id at all, true walk-up/public registration).
    const eventPayments = await pool.query(`
      SELECT payment_status, COUNT(*)::int AS count,
             COALESCE(SUM(amount_paid),0)::numeric(12,2) AS total_collected
      FROM event_registrations
      GROUP BY payment_status
    `);

    res.json({
      revenue: { total_revenue, revenue_range, by_source: bySource },
      schoolPayments: schoolPayments.rows,
      eventPayments: eventPayments.rows,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server error" });
  }
};

// exports.eventPaymentDetails = async (req, res) => {
//   const q = await pool.query(`
//      SELECT ep.id, ep.payment_status, ep.amount,
//             ep.created_at,
//             u.fullname, u.email,
//             ev.title AS event_title
//      FROMevent_registrations ep
//      JOIN users2 u ON u.id = ep.user_id
//      JOIN events ev ON ev.id = ep.event_id
//      ORDER BY ep.created_at DESC
//   `);

//   res.json(q.rows);
// };

exports.eventPaymentDetails = async (req, res) => {
  const q = await pool.query(`
    SELECT
      er.id,
      er.payment_status,
      er.amount_paid AS amount,
      er.created_at,
      er.registrant_name AS fullname,
      er.registrant_email AS email,
      e.title AS event_title
    FROM event_registrations er
    JOIN events e
      ON e.id = er.event_id
    ORDER BY er.created_at DESC
  `);

  res.json(q.rows);
};

exports.feedback = async (req, res) => {
  try {
    const feedbackSummary = await pool.query("SELECT COUNT(*)::int AS total_feedback, AVG(rating)::numeric(4,2) AS avg_rating FROM feedback");
    const byType = await pool.query("SELECT user_type, COUNT(*)::int AS count FROM feedback GROUP BY user_type");
    res.json({ summary: feedbackSummary.rows[0], byType: byType.rows });
  } catch (err) { console.error(err); res.status(500).json({error:'Server error'}); }
};

exports.activity = async (req, res) => {
  try {
    const range = parseStatsRange(req);
    const schoolId = parseStatsSchoolId(req);
    const scoped = buildSchoolScopeClause(schoolId, "user_id", [range]);

    const feed = await pool.query(
      `SELECT id, user_id, role, action, details, created_at
      FROM activities
      WHERE created_at >= NOW() - ($1 || ' days')::interval ${scoped.clause}
      ORDER BY created_at DESC
      LIMIT 50`,
      scoped.params
    );
    res.json({ feed: feed.rows });
  } catch (err) { console.error(err); res.status(500).json({error:'Server error'}); }
};

exports.submitFeedbackAPI = async (req, res) => {
  try {
    const {
      user_type,
      name,
      email,
      message,
      rating,
      student_class,
      school_name,
      organization_name,
    } = req.body;

    await pool.query(
      `INSERT INTO feedback(user_type, fullname, email, message, rating, student_class, school_name, organization_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        user_type,
        name,
        email,
        message,
        rating,
        student_class || null,
        school_name || null,
        organization_name || null,
      ]
    );

    return res.json({
      success: true,
      message: "Thank you! Your feedback has been submitted successfully.",
    });
  } catch (err) {
    console.error("❌ FEEDBACK ERROR:", err);
    return res.status(500).json({
      success: false,
      message: "Could not submit feedback",
    });
  }
};

exports.showFeedbackForm = (req, res) => {
  res.render("feedback"); // feedback.ejs
};

exports.submitFeedbackAPI = async (req, res) => {
  try {
    const {
      user_type,
      name,
      email,
      message,
      rating,
      student_class,
      school_name,
      organization_name,
      category,
      extra,
    } = req.body;

    // sentiment analysis
    const s = sentiment.analyze((message || "") + " " + (category || ""));
    const sentiment_score = s.score;
    let sentiment_label = "neutral";
    if (sentiment_score > 1) sentiment_label = "positive";
    if (sentiment_score < -1) sentiment_label = "negative";

    // keywords
    const keywords = extractKeywords(message || "");

    // insert (include optional sentiment & keywords if the columns exist)
    await pool.query(
      `INSERT INTO feedback(user_type, name, email, message, rating, student_class, school_name, organization_name, category, extra, sentiment_label, sentiment_score, keywords, is_published)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        user_type,
        name,
        email || null,
        message,
        rating || null,
        student_class || null,
        school_name || null,
        organization_name || null,
        category || null,
        extra || null,
        sentiment_label,
        sentiment_score,
        JSON.stringify(keywords),
        false, // default unpublished until admin approves
      ]
    );

    return res.json({
      success: true,
      message: "Thank you! Your feedback has been submitted successfully.",
    });
  } catch (err) {
    console.error("❌ FEEDBACK ERROR:", err);
    return res.status(500).json({
      success: false,
      message: "Could not submit feedback",
    });
  }
};


// Admin HTML view
exports.viewFeedback = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }

  try {
    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );

    const feedbackResult = await pool.query(
      "SELECT * FROM feedback ORDER BY created_at DESC"
    );

    res.render("admin/feedback", {
      info: infoResult.rows[0],
      feedback: feedbackResult.rows,
      user: req.session.user,
      role: "admin",
    });
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading feedback");
  }
};

// GET /admin/feedback/api
exports.getFeedbackAPI = async (req, res) => {
  try {
    // query params: page, perPage, user_type, rating, dateFrom, dateTo, school, search, published
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const perPage = Math.min(200, parseInt(req.query.perPage) || 20);
    const offset = (page - 1) * perPage;

    const filters = [];
    const params = [];

    if (req.query.user_type) {
      params.push(req.query.user_type);
      filters.push(`user_type = $${params.length}`);
    }
    if (req.query.rating) {
      params.push(parseInt(req.query.rating));
      filters.push(`rating = $${params.length}`);
    }
    if (req.query.published) {
      params.push(req.query.published === 'true');
      filters.push(`is_published = $${params.length}`);
    }
    if (req.query.school_name) {
      params.push(`%${req.query.school_name}%`);
      filters.push(`school_name ILIKE $${params.length}`);
    }
    if (req.query.dateFrom) {
      params.push(req.query.dateFrom);
      filters.push(`created_at >= $${params.length}`);
    }
    if (req.query.dateTo) {
      params.push(req.query.dateTo);
      filters.push(`created_at <= $${params.length}`);
    }
    if (req.query.search) {
      params.push(`%${req.query.search}%`);
      filters.push(`(name ILIKE $${params.length} OR message ILIKE $${params.length} OR email ILIKE $${params.length})`);
    }

    const where = filters.length ? 'WHERE ' + filters.join(' AND ') : '';

    // total count
    const totalQ = await pool.query(`SELECT COUNT(*)::int AS total FROM feedback ${where}`, params);
    const total = totalQ.rows[0].total;

    // fetch page
    params.push(perPage, offset);
    const q = await pool.query(
      `SELECT id, user_type, name, email, message, rating, school_name, student_class, organization_name, category, created_at, sentiment_label, sentiment_score, keywords, is_published
       FROM feedback
       ${where}
       ORDER BY created_at DESC
       LIMIT $${params.length-1} OFFSET $${params.length}`,
      params
    );

    res.json({ total, page, perPage, rows: q.rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
};

exports.exportFeedbackPDF = async (req, res) => {
  try {
    const { rows: feedback } = await pool.query(`
      SELECT *
      FROM feedback
      ORDER BY created_at DESC
    `);

    const html = buildFeedbackPDF(feedback);

    // const browser = await puppeteer.launch({
    //   headless: true,
    //   args: ["--no-sandbox", "--disable-setuid-sandbox"],
    // });

    // const page = await browser.newPage();
    // await page.setContent(html, { waitUntil: "networkidle0" });

    // const pdf = await page.pdf({
    //   format: "A4",
    //   printBackground: true,
    //   margin: { top: "20px", bottom: "20px" },
    // });

    // await browser.close();

    const pdf = await generatePdf(html);

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename=feedback_report.pdf`
    );

    res.send(pdf);
  } catch (err) {
    console.error("PDF Export Error:", err);
    res.status(500).send("Failed to generate PDF");
  }
};

// CSV export
exports.exportFeedbackCSV = async (req, res) => {
  try {
    // reuse getFeedbackAPI style filter building or simpler: export all / with same filters
    // For brevity, keep same query as getFeedbackAPI but without pagination
    const filters = [];
    const params = [];
    if (req.query.user_type) { params.push(req.query.user_type); filters.push(`user_type = $${params.length}`); }
    if (req.query.published) { params.push(req.query.published === 'true'); filters.push(`is_published = $${params.length}`); }
    if (req.query.search) { params.push(`%${req.query.search}%`); filters.push(`(name ILIKE $${params.length} OR message ILIKE $${params.length})`); }
    const where = filters.length ? 'WHERE ' + filters.join(' AND ') : '';

    const q = await pool.query(
      `SELECT id, user_type, name, email, message, rating, school_name, category, student_class, organization_name, created_at FROM feedback ${where} ORDER BY created_at DESC`,
      params
    );
 
    const fields = ['id','user_type','name','email','rating', 'message', 'category','school_name', 'student_class', 'organization_name','created_at'];
    const parser = new Parser({ fields });
    const csv = parser.parse(q.rows);

    res.setHeader('Content-disposition', 'attachment; filename=feedback.csv');
    res.set('Content-Type', 'text/csv');
    res.status(200).send(csv);
  } catch (err) {
    console.error(err);
    res.status(500).send('Export failed');
  }
};

// Excel export
exports.exportFeedbackExcel = async (req, res) => {
  try {
    const q = await pool.query('SELECT id, user_type, name, email, message, rating, school_name, category, student_class, organization_name, created_at FROM feedback ORDER BY created_at DESC');
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Feedback');

    sheet.columns = [
      { header: 'ID', key: 'id', width: 8 },
      { header: 'Type', key: 'user_type', width: 15 },
      { header: 'Name', key: 'name', width: 25 },
      { header: 'Email', key: 'email', width: 25 },
      { header: 'Rating', key: 'rating', width: 10 },
      { header: 'Category', key: 'category', width: 25 },
      { header: 'School', key: 'school_name', width: 20 },
      { header: 'Student class', key: 'student_class', width: 20 },
      { header: 'Organization', key: 'organization_name', width: 20 },
      { header: 'Message', key: 'message', width: 60 },
      { header: 'Date', key: 'created_at', width: 20 }
    ];

    q.rows.forEach(r => sheet.addRow(r));

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=feedback.xlsx');

    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error(err);
    res.status(500).send('Excel export failed');
  }
};

// GET /admin/feedback/detail/:id
exports.getFeedbackDetail = async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const q = await pool.query('SELECT * FROM feedback WHERE id = $1', [id]);
    if(q.rowCount === 0) return res.status(404).json({ error: 'not found' });
    return res.json(q.rows[0]);
  } catch(err) {
    console.error(err); res.status(500).json({error:'server'});
  }
};

exports.togglePublish = async (req, res) => {
  try {
    const id = req.params.id;
    const { status } = req.body;

    await pool.query("UPDATE feedback SET is_published=$1 WHERE id=$2", [
      status,
      id,
    ]);

    res.json({ success: true });
  } catch (err) {
    console.error("Publish toggle error:", err);
    res.status(500).json({ success: false });
  }
};

exports.deleteFeedback = async (req, res) => {
  try {
    const id = req.params.id;

    await pool.query("DELETE FROM feedback WHERE id=$1", [id]);

    res.json({ success: true });
  } catch (err) {
    console.error("Delete error:", err);
    res.status(500).json({ success: false });
  }
};

exports.instructorDashboard = async (req, res) => {

  const instructorId = req.session.user.id;
  let schoolId = req.query.school_id || req.session.activeSchoolId;

  if (req.query.school_id) {
    req.session.activeSchoolId = req.query.school_id;
  }

  console.log("INSTRUCTOR ID:", instructorId);
  console.log("ACTIVE SCHOOL:", schoolId);

  try {
    // --- Company Info
    const info =
      (await pool.query("SELECT * FROM company_info ORDER BY id DESC LIMIT 1"))
        .rows[0] || {};

    const profilePic = req.session.user?.profile_picture || null;

    // --- Schools instructor has access to
   const schoolsRes = await pool.query(
     `
      SELECT DISTINCT 
        s.id,
        s.name
      FROM classroom_instructors ci
      JOIN classrooms c ON c.id = ci.classroom_id
      JOIN schools s ON s.id = c.school_id
      WHERE ci.instructor_id = $1
    `,
     [instructorId],
   );

    console.log("RAW SCHOOL DEBUG:", schoolsRes.rows);

    const schools = schoolsRes.rows;
    const selectedSchoolId = schoolId || schools[0]?.id || null;

    if (!schoolId) {
      schoolId = req.session.activeSchoolId || null;
    }

    const test = await pool.query(
      `SELECT * FROM classroom_instructors WHERE instructor_id = $1`,
      [instructorId]
    );

    console.log("Instructor classrooms:", test.rows);

    let classroomQuery = `
  SELECT c.id, c.name
  FROM classrooms c
  JOIN classroom_instructors ci ON ci.classroom_id = c.id
  WHERE ci.instructor_id = $1 AND c.archived_at IS NULL
`;

    let params = [instructorId];

    if (schoolId) {
      classroomQuery += ` AND c.school_id = $2`;
      params.push(schoolId);
    }

    const classroomsRes = await pool.query(classroomQuery, params);

    const classrooms = classroomsRes.rows;

    // --- Courses in selected classroom
    let courses = [];
    let modules = [];
    let lessons = [];

    if (req.query.classroom) {
      const coursesRes = await pool.query(
        `
        SELECT cr.*, p.title AS pathway_name
        FROM classroom_courses cc
        JOIN courses cr ON cc.course_id = cr.id
        LEFT JOIN career_pathways p ON cr.career_pathway_id = p.id
        WHERE cc.classroom_id = $1
        ORDER BY cr.title
        `,
        [req.query.classroom],
      );
      courses = coursesRes.rows;
    }

    // --- Modules (no unlock checks)
    if (req.query.course) {
      const modulesRes = await pool.query(
        `
        SELECT * FROM modules
        WHERE course_id = $1
        ORDER BY order_number ASC
        `,
        [req.query.course],
      );
      modules = modulesRes.rows;
    }

    // --- Lessons (no unlock checks)
    if (req.query.module) {
      const lessonsRes = await pool.query(
        `
        SELECT l.*,
               EXISTS(SELECT 1 FROM quizzes q WHERE q.lesson_id = l.id) AS has_quiz
        FROM lessons l
        WHERE l.module_id = $1
        ORDER BY order_number ASC
        `,
        [req.query.module],
      );
      lessons = lessonsRes.rows;
    }

    console.log("Instructor ID:", instructorId);
    console.log("Schools:", schools);
    console.log("Active School:", schoolId);
    res.render("instructor/dashboard", {
      info,
      profilePic,
      classrooms,
      courses,
      modules,
      lessons,
      schools,
      selectedSchoolId,
      selected: req.query,
      user: req.session.user,
      role: "instructor",
    });
  } catch (err) {
    console.error("Instructor dashboard error:", err);
    res.status(500).send("Server error");
  }
};

exports.editUserForm = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  const userId = req.params.id;
  const infoResult = await pool.query(
    "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
  );
  const info = infoResult.rows[0];

  try {
    const result = await pool.query("SELECT * FROM users2 WHERE id = $1", [
      userId,
    ]);
    const user = result.rows[0];
    if (!user) {
      return res.status(404).send("User not found");
    }

    res.render("admin/editUser", { info, user, role: "admin" });
  } catch (error) {
    console.error("Error loading user edit form:", error);
    res.status(500).send("Server error");
  }
};

exports.updateUser = async (req, res) => {
  const userId = req.params.id;
  const { fullname, email, phone, gender, role, wallet_balance2 } = req.body;
  

  try {
    // Convert empty string to 0, otherwise keep number
    const balance = wallet_balance2 === "" ? 0 : parseFloat(wallet_balance2);

    await pool.query(
      "UPDATE users2 SET fullname = $1, email = $2, phone = $3, gender = $4, role = $5, wallet_balance2 = $6 WHERE id = $7",
      [fullname, email, phone, gender, role, wallet_balance2, userId]
    );
    await logActivityForUser(req, "User updated", `user name: ${fullname}`);
    res.redirect("/admin/dashboard");
  } catch (error) {
    console.error("Error updating user:", error);
    res.status(500).send("Server error");
  }
};

// "Delete" archives the account instead of an immediate, cascading DELETE
// — see services/archiveService.js. Permanent deletion is a separate,
// later, explicit action from /admin/archive.
exports.deleteUser = async (req, res) => {
  const userId = req.params.id;

  try {
    await archiveService.archive("user", userId, req.session?.user?.id);
    await logActivityForUser(req, "User archived");
    res.redirect("/admin/dashboard");
  } catch (error) {
    console.error("Error archiving user:", error);
    res.status(500).send("Server error");
  }
};

exports.getAdminProfile = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  const userId = req.session.user?.id;
  if (!userId || req.session.user.role !== "admin")
    return redirectToLogin(req, res);
  const result = await pool.query("SELECT * FROM users2 WHERE id = $1", [
    userId,
  ]);
  const infoResult = await pool.query(
    "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
  );
  res.render("admin/adminProfile", {
    user: result.rows[0],
    title: "Admin Profile",
    role: "admin",
    info: infoResult.rows[0] || {},
  });
};

exports.updateAdminProfile = async (req, res) => {
  const { fullname, phone, dob } = req.body;
  const dobValue = dob && dob.trim() !== "" ? dob : null;
  let profile_picture = req.session.user.profile_picture;

  if (req.file) {
    const result = await cloudinary.uploader.upload(req.file.path, {
      folder: "profile_pictures",
    });
    profile_picture = result.secure_url;
    if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
  }

  await pool.query(
    "UPDATE users2 SET fullname = $1, phone = $2, profile_picture = $3, dob = $4 WHERE id = $5",
    [fullname, phone, profile_picture, dobValue, req.session.user.id]
  );
  req.session.user.profile_picture = profile_picture; // update session
  req.session.user.fullname = fullname;
  await logActivityForUser(
    req,
    "Admin Profile Updated ",
    `Admin name: ${fullname}`
  );
  res.redirect("/admin/profile");
};

exports.getUserProfile = async (req, res) => {
  const userId = req.session.user?.id;
  if (!userId || req.session.user.role !== "admin")
    return redirectToLogin(req, res);
  const result = await pool.query("SELECT * FROM users2 WHERE id = $1", [
    userId,
  ]);
  res.render("adminProfile", {
    user: result.rows[0],
    title: "User Profile",
  });
};

// --- CAREER PATHWAYS ---
exports.showPathways = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  const search = req.query.search || ""; // ✅ define the variable
  const infoResult = await pool.query(
    "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
  );
  const info = infoResult.rows[0] || {};
  const result = await pool.query(
    "SELECT * FROM career_pathways ORDER BY id DESC"
  );
  res.render("admin/pathways", {
    info,
    search,
    pathways: result.rows,
    role: req.session.user?.role || "admin",
  });
};

exports.createPathway = async (req, res) => {
  const {
    title,
    description,
    target_audience,
    expected_outcomes,
    duration_estimate,
    video_intro_url,
    show_on_homepage,
  } = req.body;

  let thumbnail_url = null;

  if (req.file) {
    const result = await cloudinary.uploader.upload(req.file.path, {
      folder: "pathways",
    });
    thumbnail_url = result.secure_url;
    if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
  }

  await pool.query(
    "INSERT INTO career_pathways (title, description, thumbnail_url, target_audience, expected_outcomes, duration_estimate, video_intro_url, show_on_homepage) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    [
      title,
      description,
      thumbnail_url,
      target_audience,
      expected_outcomes,
      duration_estimate,
      video_intro_url,
      show_on_homepage === "true",
    ]
  );
  await logActivityForUser(req, "Pathway Created", `Pathway name: ${title}`);
  res.redirect("/admin/pathways");
};

exports.deletePathway = async (req, res) => {
  const { id } = req.params;
  await pool.query("DELETE FROM career_pathways WHERE id = $1", [id]);
  await logActivityForUser(req, "Pathway deleted", `Pathway ID: ${id}`);
  res.redirect("/admin/pathways");
};

exports.editPathway = async (req, res) => {
  const { id } = req.params;
  const {
    title,
    description,
    target_audience,
    expected_outcomes,
    duration_estimate,
    video_intro_url,
    show_on_homepage,
  } = req.body;

  let thumbnail_url = null;

  if (req.file) {
    const result = await cloudinary.uploader.upload(req.file.path, {
      folder: "pathways",
    });
    thumbnail_url = result.secure_url;
    if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
  }

  const existing = await pool.query(
    "SELECT * FROM career_pathways WHERE id = $1",
    [id]
  );
  const current = existing.rows[0];

  const updatedThumbnail = thumbnail_url || current.thumbnail_url;

  await pool.query(
    `UPDATE career_pathways
     SET title = $1,
         description = $2,
         thumbnail_url = $3,
         target_audience = $4,
         expected_outcomes = $5,
         duration_estimate = $6,
         video_intro_url = $7,
         show_on_homepage = $8
     WHERE id = $9`,
    [
      title,
      description,
      updatedThumbnail,
      target_audience,
      expected_outcomes,
      duration_estimate,
      video_intro_url,
      show_on_homepage === "true",
      id,
    ]
  );
  await logActivityForUser(req, "Pathway edited", `Pathway title: ${title}`);
  res.redirect("/admin/pathways");
};

// --- COURSES ---

exports.showCourses = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  const infoResult = await pool.query(
    "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
  );
  const info = infoResult.rows[0] || {};

  let coursesQuery = `
    SELECT courses.*, cp.title AS pathway_name
    FROM courses
    LEFT JOIN career_pathways cp ON cp.id = courses.career_pathway_id
    WHERE courses.archived_at IS NULL
  `;
  let params = [];

  // ✅ If instructor → only fetch their courses
  if (req.user.role === "instructor") {
    coursesQuery += ` AND courses.instructor_id = $1 `;
    params.push(req.user.id);
  }

  coursesQuery += ` ORDER BY cp.title ASC, courses.level ASC, sort_order ASC`;

  const coursesResult = await pool.query(coursesQuery, params);

  const pathwaysResult = await pool.query("SELECT * FROM career_pathways");
  const certificateTemplatesResult = await pool.query("SELECT id, name, is_active FROM certificate_templates ORDER BY name");

  // Group courses by pathway and level
  const groupedCourses = {};
  coursesResult.rows.forEach((course) => {
    const pathway = course.pathway_name || "Unassigned";
    const level = course.level || "Unspecified";

    if (!groupedCourses[pathway]) groupedCourses[pathway] = {};
    if (!groupedCourses[pathway][level]) groupedCourses[pathway][level] = [];

    groupedCourses[pathway][level].push(course);
  });

  res.render("admin/courses", {
    info,
    search: req.query.search || "",
    careerPathways: pathwaysResult.rows,
    certificateTemplates: certificateTemplatesResult.rows,
    groupedCourses,
    role: req.session.user?.role || "admin",
  });
};

// Renders the exact same template + placeholder set issueCertificate.js
// uses for the real thing (services/issueCertificate.js), with a sample
// name/date/code standing in for a real student — so what's shown here
// is what a student's actual certificate will look like, not a
// best-guess mockup. Previously left BACKGROUND_URL/SIGNATURE_URL/
// SIGNEE_NAME/TITLE unreplaced entirely, so the preview rendered with a
// broken background image and literal "{{SIGNEE_NAME}}" text.
exports.previewCertificate = async (req, res) => {
  const courseId = req.params.id;

  try {
    const courseResult = await pool.query(
      "SELECT title FROM courses WHERE id = $1",
      [courseId]
    );

    const course = courseResult.rows[0];
    if (!course) return res.status(404).send("Course not found");

    const { getTemplateForCourse } = require("../services/issueCertificate");
    const info = await getTemplateForCourse(courseId);

    const fs = require("fs");
    const path = require("path");

    const templatePath = path.join(
      __dirname,
      "../views/partials/certificate.html"
    );

    let html = fs.readFileSync(templatePath, "utf8");

    html = html
      .replace(/{{\s*STUDENT_NAME\s*}}/g, "Student Name")
      .replace(/{{\s*COURSE_TITLE\s*}}/g, course.title)
      .replace(/{{\s*DATE\s*}}/g, new Date().toDateString())
      .replace(/{{\s*CERT_CODE\s*}}/g, "PREVIEW-12345")
      .replace(/{{\s*BACKGROUND_URL\s*}}/g, info.certificate_background_url || "https://acad.jkthub.com/images/Certificate.png")
      .replace(/{{\s*SIGNATURE_URL\s*}}/g, info.certificate_signature_url || "https://acad.jkthub.com/images/Signature2.png")
      .replace(/{{\s*SIGNEE_NAME\s*}}/g, info.certificate_signee_name || "Jimoh Damilola")
      .replace(/{{\s*TITLE\s*}}/g, info.certificate_title || "CERTIFICATE OF COMPLETION");

    res.send(html); // 👈 display certificate in browser

  } catch (err) {
    console.error(err);
    res.status(500).send("Error generating preview");
  }
};

// Re-renders one student's certificate for one course against whatever
// the certificate template/company settings look like right now, and
// overwrites the stored Cloudinary URL — see
// services/issueCertificate.js's regenerateCertificate. Surfaced as a
// "Regenerate" button on the admin student-progress page's certificate
// cards (views/admin/studentProgress.ejs).
exports.regenerateStudentCertificate = async (req, res) => {
  const { userId, courseId } = req.params;

  try {
    const studentRes = await pool.query("SELECT fullname FROM users2 WHERE id = $1", [userId]);
    const student = studentRes.rows[0];
    if (!student) return res.status(404).json({ success: false, message: "Student not found." });

    const courseRes = await pool.query("SELECT title FROM courses WHERE id = $1", [courseId]);
    const course = courseRes.rows[0];
    if (!course) return res.status(404).json({ success: false, message: "Course not found." });

    const { regenerateCertificate } = require("../services/issueCertificate");
    const result = await regenerateCertificate({
      userId,
      courseId,
      studentName: student.fullname,
      courseTitle: course.title,
    });

    res.json({ success: true, certificateUrl: result.url, created: result.created });
  } catch (err) {
    console.error("regenerateStudentCertificate error:", err.message);
    res.status(500).json({ success: false, message: "Server error while regenerating the certificate." });
  }
};

exports.createCourse = async (req, res) => {
  console.log("📘 Creating course with:", req.body);
  const { title, description, level, career_pathway_id, sort_order, amount, curriculum_content, certificate_template_id } =
    req.body;

  // multer-storage-cloudinary has already uploaded this to Cloudinary by
  // this point — req.files.thumbnail[0].path is the Cloudinary URL, not a
  // local path, so no re-upload through cloudinary.uploader.upload() is
  // needed (that was doubling every upload and slowing it down for nothing).
  let thumbnail_url = req.files?.thumbnail?.[0]?.path || null;
  let thumbnail_source = thumbnail_url ? "upload" : null;

  try {
    // No thumbnail uploaded — auto-generate a themed one instead of
    // leaving it blank, so every course gets a real thumbnail by default.
    // The content creator can replace it with a real upload, or ask to
    // regenerate it, any time from the edit form.
    if (!thumbnail_url) {
      try {
        const countRes = await pool.query("SELECT COUNT(*) FROM courses");
        const index = parseInt(countRes.rows[0].count, 10) || 0;
        thumbnail_url = await generateAndUploadCourseThumbnail({ title, subtitle: level, index });
        thumbnail_source = "auto";
      } catch (thumbErr) {
        console.error("Auto thumbnail generation failed:", thumbErr.message);
      }
    }

    await pool.query(
      `INSERT INTO courses (
        title, description, level, career_pathway_id,
        thumbnail_url, thumbnail_source, sort_order, amount,
        created_by, instructor_id,
        curriculum_content, certificate_template_id
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        title,
        description,
        level,
        career_pathway_id || null,
        thumbnail_url,
        thumbnail_source,
        sort_order || 0,
        amount || 0,
        req.user.role === "instructor" ? "instructor" : "admin",
        req.user.role === "instructor" ? req.user.id : null,
        curriculum_content,
        certificate_template_id || null,
      ]
    );


    await logActivityForUser(req, "Course Created", `Course title: ${title}`);
    console.log("✅ Course created successfully.");

    res.redirect(`/admin/pathways/${career_pathway_id}/courses`);
  } catch (err) {
    console.error("❌ Error creating course:", err);
    res
      .status(500)
      .send("Error creating course: " + (err.message || "unknown"));
  }
};

// ✅ EDIT COURSE

exports.editCourse = async (req, res) => {
  try {
    const { id } = req.params;
    const { title, description, level, career_pathway_id, sort_order, amount, curriculum_content, regenerate_thumbnail, certificate_template_id } = req.body;

    let thumbnailUrl = null;
    let thumbnailSource = null;
    let curriculumUrl = null;
    let certificateUrl = null;

    // Get existing course data
    const existingCourse = await pool.query(
      "SELECT * FROM courses WHERE id = $1",
      [id]
    );

    if (existingCourse.rows.length === 0) {
      return res.status(404).send("Course not found");
    }

    const course = existingCourse.rows[0];

    // multer-storage-cloudinary has already uploaded this to Cloudinary by
    // this point — req.files.thumbnail[0].path is the Cloudinary URL, not a
    // local path, so no re-upload is needed (that was doubling every
    // upload for nothing).
    if (req.files?.thumbnail?.[0]) {
      thumbnailUrl = req.files.thumbnail[0].path;
      thumbnailSource = "upload";
    } else if (regenerate_thumbnail === "on" || regenerate_thumbnail === "true") {
      // Content creator explicitly asked for a fresh auto-generated
      // thumbnail — e.g. to switch back from a custom upload, or to
      // re-roll an older course that predates this feature.
      try {
        const countRes = await pool.query("SELECT COUNT(*) FROM courses");
        const index = parseInt(countRes.rows[0].count, 10) || 0;
        thumbnailUrl = await generateAndUploadCourseThumbnail({ title, subtitle: level, index });
        thumbnailSource = "auto";
      } catch (thumbErr) {
        console.error("Thumbnail regeneration failed, keeping existing thumbnail:", thumbErr.message);
        thumbnailUrl = course.thumbnail_url;
        thumbnailSource = course.thumbnail_source;
      }
    } else {
      thumbnailUrl = course.thumbnail_url;
      thumbnailSource = course.thumbnail_source;
    }

    if (req.files?.curriculum) {
      const uploadedCurr = await cloudinary.uploader.upload(
        req.files.curriculum[0].path,
        { resource_type: "auto" }
      );
      curriculumUrl = uploadedCurr.secure_url;
    } else {
      curriculumUrl = course.curriculum_url;
    }

    if (req.files?.certificate) {
      const uploadedCert = await cloudinary.uploader.upload(
        req.files.certificate[0].path,
        { resource_type: "auto" }
      );
      certificateUrl = uploadedCert.secure_url;
    } else {
      certificateUrl = course.certificate_url;
    }

    await pool.query(
      `UPDATE courses SET
        title=$1, description=$2, level=$3, career_pathway_id=$4,
        thumbnail_url=$5, thumbnail_source=$6, sort_order=$7, amount=$8,
        created_by=$9, instructor_id=$10,
        curriculum_content=$11, certificate_template_id=$12
      WHERE id=$13`,
      [
        title,
        description,
        level,
        career_pathway_id || null,
        thumbnailUrl,
        thumbnailSource,
        sort_order || 0,
        amount || 0,
        req.user.role === "instructor" ? "instructor" : "admin",
        req.user.role === "instructor" ? req.user.id : null,
        curriculum_content || null,
        certificate_template_id || null,
        id
      ]
    );
        

    // Update the course
    // await pool.query(
    //   `UPDATE courses
    //    SET title=$1, description=$2, level=$3, amount=$4,
    //        thumbnail_url=$5, curriculum_url=$6, certificate_url=$7
    //    WHERE id=$8`,
    //   [
    //     title,
    //     description,
    //     level,
    //     amount,
    //     thumbnailUrl,
    //     curriculumUrl,
    //     certificateUrl,
    //     id,
    //   ]
    // );

    const redirectTo = safeRedirectTarget(req.body.redirect_to, "/admin/courses");
    res.redirect(withFeedback(redirectTo, "Course updated successfully.", "success"));
  } catch (error) {
    console.error("❌ Error editing course:", error);
    res.status(500).send("Server error while editing course");
  }
};

// ONE-CLICK REGENERATE — a standalone action from the course card itself,
// separate from the "regenerate" checkbox buried in the full edit form
// (that one still exists for when you're already editing other fields
// anyway). Same generation logic, just triggered directly.
exports.regenerateCourseThumbnail = async (req, res) => {
  const { id } = req.params;
  try {
    const courseRes = await pool.query("SELECT title, level FROM courses WHERE id=$1", [id]);
    if (!courseRes.rows[0]) return res.status(404).send("Course not found");
    const course = courseRes.rows[0];

    const countRes = await pool.query("SELECT COUNT(*) FROM courses");
    const index = parseInt(countRes.rows[0].count, 10) || 0;

    const thumbnailUrl = await generateAndUploadCourseThumbnail({ title: course.title, subtitle: course.level, index });
    await pool.query("UPDATE courses SET thumbnail_url=$1, thumbnail_source='auto' WHERE id=$2", [thumbnailUrl, id]);

    const redirectTo = safeRedirectTarget(req.body.redirect_to, "/admin/courses");
    res.redirect(withFeedback(redirectTo, "Thumbnail regenerated.", "success"));
  } catch (error) {
    console.error("Error regenerating course thumbnail:", error);
    res.status(500).send("Error regenerating thumbnail");
  }
};


exports.deleteCourse = async (req, res) => {
  const { id } = req.params;

  try {
    // 🔒 Check ownership
    let checkQuery = `SELECT * FROM courses WHERE id = $1`;
    let checkParams = [id];

    const courseResult = await pool.query(checkQuery, checkParams);
    const course = courseResult.rows[0];

    if (!course) {
      return res.status(404).send("Course not found.");
    }

    if (
      req.user.role === "instructor" &&
      course.instructor_id !== req.user.id
    ) {
      return res.status(403).send("You are not allowed to delete this course.");
    }

    // Archive instead of an immediate, cascading delete — see
    // services/archiveService.js. Permanent deletion is a separate, later
    // action from /admin/archive.
    await archiveService.archive("course", id, req.session?.user?.id);

    const redirectTo = safeRedirectTarget(req.body.redirect_to, "/admin/courses");
    res.redirect(withFeedback(redirectTo, "Course archived.", "success"));
  } catch (err) {
    console.error(err);
    res.status(500).send("Server error.");
  }
};

// Admin-only (see the role check below) — the course Curriculum (the
// courses.curriculum_content CKEditor field, a real, separately-edited
// field distinct from the shorter courses.description blurb — written
// via both views/admin/pathwayCourses.ejs's and views/admin/courses.ejs's
// edit forms, which both post here through editCourse above) rendered to
// a branded PDF.
exports.downloadCurriculum = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return res.status(403).send("Only an admin can download the course curriculum.");
  }

  const courseId = req.params.id;

  const result = await pool.query(
    `SELECT title, curriculum_content FROM courses WHERE id = $1`,
    [courseId]
  );

  if (result.rows.length === 0) {
    return res.status(404).send("Course not found");
  }

  const course = result.rows[0];

  if (!course.curriculum_content) {
    return res.status(400).send("No course curriculum available yet.");
  }

  const infoResult = await pool.query(
    "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
  );
  const company = infoResult.rows[0] || {};
  const brandName = (company.company_name || "JKT Hub").trim();

  // Styled purely as a wrapper + a set of rules for whatever HTML
  // elements the admin's curriculum_content (a CKEditor field — see the
  // comment above this function) already naturally produces: h2 section
  // headings ("COURSE DESCRIPTION", "COURSE OVERVIEW", ...), h3 for a
  // module header, table for the overview grid, and ul/ol for objective/
  // skill/lesson lists (a bold lead-in is just <strong>, which CKEditor's
  // bold button already outputs). No new schema/authoring UI — an admin
  // writing curriculum_content with that structure gets this exact
  // branded look automatically; one written as plain paragraphs still
  // renders correctly, just without the section styling.
  const html = `
  <html>
    <head>
      <style>
        * { box-sizing: border-box; }

        html, body {
          background: #ffffff;
        }

        body {
          /* Carlito is a metric-compatible open-source substitute for
             Calibri, commonly present on Linux/headless-Chromium hosts
             where the real (Microsoft-licensed) Calibri usually isn't —
             falls through to it first so this doesn't silently render as
             plain Arial in production if Calibri itself isn't installed. */
          font-family: "Calibri", "Carlito", Arial, sans-serif;
          margin: 0;
          padding: 70px 65px 100px;
          line-height: 1.8;
          color: #2b2b2b;
          font-size: 14px;
          font-weight: normal;
          /* Without an explicit white background, this rendered on a dark
             default background in headless Chromium (confirmed visually —
             all the dark body text was nearly invisible). print-color-
             adjust is what makes generatePdf.js's printBackground:true
             actually keep the gold/dark accent colors below instead of
             stripping them the way browsers strip background colors from
             a real print job by default. */
          -webkit-print-color-adjust: exact;
          print-color-adjust: exact;
        }

        /* Explicit, not relied-on-by-default: every heading bold, every
           block of running text normal weight — a <strong> bold lead-in
           inside a paragraph/list item is the one deliberate exception. */
        h1, h2, h3, h4 { font-weight: bold; }
        p, li, td { font-weight: normal; }

        /* ---------- Header ---------- */
        .doc-header {
          text-align: center;
          margin-bottom: 30px;
        }
        .doc-header img {
          height: 48px;
          width: 48px;
          object-fit: contain;
          border-radius: 50%;
          margin-bottom: 8px;
        }
        .doc-header .brand-name {
          font-size: 15px;
          font-weight: bold;
          letter-spacing: 2px;
          color: #1a1a1a;
        }
        .doc-header .guide-badge {
          display: inline-block;
          margin-top: 6px;
          padding: 3px 14px;
          font-size: 10px;
          font-weight: bold;
          letter-spacing: 1.5px;
          color: #ffffff;
          background: #A17807;
          border-radius: 999px;
        }
        .doc-header h1 {
          margin: 16px 0 4px;
          font-size: 24px;
          font-weight: bold;
          color: #1a1a1a;
        }
        .doc-header .divider {
          width: 70px;
          height: 3px;
          background: #A17807;
          margin: 14px auto 0;
        }

        /* ---------- Section headings the admin's content produces ---------- */
        h2 {
          margin: 30px 0 12px;
          font-size: 14px;
          font-weight: bold;
          letter-spacing: 1px;
          color: #1a1a1a;
          padding-bottom: 6px;
          border-bottom: 2px solid #A17807;
          break-after: avoid;
          page-break-after: avoid;
        }

        /* Module header — a full-width dark bar, matching a real
           curriculum guide's "MODULE N: Title" divider. */
        h3 {
          margin: 22px 0 10px;
          padding: 8px 14px;
          font-size: 13px;
          font-weight: bold;
          color: #ffffff;
          background: #1a1a1a;
          border-radius: 4px;
          break-after: avoid;
          page-break-after: avoid;
        }

        p { margin: 0 0 14px; }

        ul, ol {
          margin: 0 0 20px;
          padding-left: 24px;
        }
        li { margin-bottom: 11px; }
        ul li::marker { color: #A17807; }
        ol li::marker { color: #A17807; font-weight: bold; }
        strong { color: #1a1a1a; font-weight: bold; }

        /* ---------- Course Overview table — solid black fill, matching
           the module bars' black/gold language, with the label column in
           gold and the value column in white so both stay readable
           against it. ---------- */
        table {
          width: 100%;
          border-collapse: collapse;
          margin: 4px 0 20px;
          background: #1a1a1a;
          border-radius: 4px;
          overflow: hidden;
        }
        table td, table th {
          padding: 11px 16px;
          border-bottom: 1px solid rgba(255, 255, 255, 0.15);
          text-align: left;
          font-size: 13px;
          color: #ffffff;
          font-weight: normal;
        }
        table tr:last-child td, table tr:last-child th {
          border-bottom: none;
        }
        table td:first-child, table th:first-child {
          font-weight: bold;
          color: #A17807;
          width: 35%;
        }

        /* ---------- Footer (repeats on every printed page) ---------- */
        .doc-footer {
          position: fixed;
          bottom: 20px;
          left: 0;
          right: 0;
          text-align: center;
          font-size: 10px;
          color: #888;
          border-top: 1px solid #eee;
          padding-top: 8px;
        }
        .doc-footer img {
          height: 16px;
          width: 16px;
          object-fit: contain;
          vertical-align: middle;
          margin-right: 4px;
          border-radius: 50%;
        }
      </style>
    </head>

    <body>
      <div class="doc-header">
        ${company.logo_url ? `<img src="${company.logo_url}" alt="${brandName} Logo" />` : ""}
        <div class="brand-name">${brandName.toUpperCase()}</div>
        <div class="guide-badge">CURRICULUM GUIDE</div>
        <h1>${course.title}</h1>
        <div class="divider"></div>
      </div>

      ${course.curriculum_content}

      <div class="doc-footer">
        ${company.logo_url ? `<img src="${company.logo_url}" alt="" />` : ""}${brandName} &bull; Curriculum Guide
      </div>
    </body>
  </html>
  `;

  const pdf = await generatePdf(html);

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${course.title.replace(/\s+/g, "_")}_Curriculum.pdf"`
  );

  res.send(pdf);
};

exports.showCoursesByPathway = async (req, res) => {
  const { id } = req.params;
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }

  const infoResult = await pool.query(
    "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
  );
  const info = infoResult.rows[0] || {};

  const pathwayResult = await pool.query(
    "SELECT * FROM career_pathways WHERE id = $1",
    [id]
  );
  const pathway = pathwayResult.rows[0];

  const careerPathways = await pool.query(
    "SELECT id, title FROM career_pathways"
  );

  let coursesQuery = `
    SELECT * FROM courses 
    WHERE career_pathway_id = $1
  `;
  let params = [id];

  // ✅ Restrict instructors to their own courses
  if (req.user.role === "instructor") {
    coursesQuery += " AND instructor_id = $2";
    params.push(req.user.id);
  }

  coursesQuery += " ORDER BY level ASC, sort_order ASC";

  const coursesResult = await pool.query(coursesQuery, params);

  res.render("admin/pathwayCourses", {
    info,
    pathway,
    careerPathways: careerPathways.rows,
    courses: coursesResult.rows,
    role: req.session.user?.role || "admin",
  });
};

exports.createCourseUnderPathway = async (req, res) => {
  const { id } = req.params;
  const { title, description, level, sort_order } = req.body;

  let thumbnail_url = null;

  if (req.file) {
    const result = await cloudinary.uploader.upload(req.file.path, {
      folder: "courses",
    });
    thumbnail_url = result.secure_url;
    if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
  }

  await pool.query(
    `INSERT INTO courses (
      title, description, level, career_pathway_id, thumbnail_url, sort_order, amount, created_by, instructor_id
   )
   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      title,
      description,
      level,
      career_pathway_id || null,
      thumbnail_url,
      sort_order || 0,
      amount || 0,
      req.user.role === "instructor" ? "instructor" : "admin",
      req.user.role === "instructor" ? req.user.id : null,
    ]
  );

  res.redirect(`/admin/pathways/${id}/courses`);
};

exports.showBenefits = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  const infoResult = await pool.query(
    "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
  );
  const info = infoResult.rows[0] || {};
  const benefitsResult = await pool.query(
    "SELECT * FROM benefits ORDER BY created_at DESC"
  );
  res.render("admin/benefits", {
    info,
    benefits: benefitsResult.rows,
    search: req.query.search || "",
    role: "admin",
    users: req.session.user,
  });
};

exports.createBenefit = async (req, res) => {
  console.log("Form Data:", req.body);
  console.log("Uploaded File:", req.file);
  const { title, description } = req.body;
  let icon = null;

  if (req.file) {
    const result = await cloudinary.uploader.upload(req.file.path, {
      folder: "benefits",
    });
    icon = result.secure_url;
    if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
  }

  await pool.query(
    "INSERT INTO benefits (title, description, icon) VALUES ($1, $2, $3)",
    [title, description, icon]
  );
  await logActivityForUser(req, "Benefit created", `Benefit title: ${title}`);
  res.redirect("/admin/benefits");
};

exports.updateBenefit = async (req, res) => {
  const id = req.params.id;
  const { title, description } = req.body;
  let icon;

  if (req.file) {
    const result = await cloudinary.uploader.upload(req.file.path, {
      folder: "benefits",
    });
    icon = result.secure_url;
    if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
  }

  const benefit = await pool.query("SELECT * FROM benefits WHERE id = $1", [
    id,
  ]);
  const currentIcon = benefit.rows[0]?.icon;

  const query = icon
    ? "UPDATE benefits SET title = $1, description = $2, icon = $3 WHERE id = $4"
    : "UPDATE benefits SET title = $1, description = $2 WHERE id = $3";

  const params = icon
    ? [title, description, icon, id]
    : [title, description, id];

  await pool.query(query, params);
  res.redirect("/admin/benefits");
};

exports.deleteBenefit = async (req, res) => {
  const id = req.params.id;
  await pool.query("DELETE FROM benefits WHERE id = $1", [id]);
  res.redirect("/admin/benefits");
};

// Standardized pricing tiers (pricing_plans) — a rate card admins define
// once and reuse, replacing the old "type a fresh number every time"
// pattern for both individual subscriptions and school quotes. Schema-
// only for now: nothing elsewhere reads these rows to gate a feature or
// charge anyone — see the quotes.plan_id comment in models/initTables.js.
exports.showPricingPlans = async (req, res) => {
  const infoResult = await pool.query(
    "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
  );
  const info = infoResult.rows[0] || {};
  const plansResult = await pool.query(
    "SELECT * FROM pricing_plans ORDER BY segment ASC, sort_order ASC, created_at ASC"
  );
  res.render("admin/pricingPlans", {
    info,
    instructorLedPlans: plansResult.rows.filter((p) => p.segment === "instructor_led"),
    schoolBasePlans: plansResult.rows.filter((p) => p.segment === "school" && !p.is_addon),
    schoolAddonPlans: plansResult.rows.filter((p) => p.segment === "school" && p.is_addon),
    role: "admin",
    users: req.session.user,
  });
};

// Plain newline-separated textarea -> a JSON array of short feature
// strings, the shape the UI renders as a bullet list.
function parseFeaturesInput(raw) {
  return (raw || "")
    .split("\n")
    .map((f) => f.trim())
    .filter(Boolean);
}

exports.createPricingPlan = async (req, res) => {
  const {
    segment, name, price_amount, billing_cycle, description, features, sort_order, is_addon, is_featured,
    price_usd, schedule_text, show_publicly, is_quantity_based, free_quantity, price_per_extra_unit,
  } = req.body;
  await pool.query(
    `INSERT INTO pricing_plans (segment, name, price_amount, billing_cycle, description, features, sort_order, is_addon, is_featured, price_usd, schedule_text, show_publicly, is_quantity_based, free_quantity, price_per_extra_unit)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    [
      segment,
      name,
      Number(price_amount) || 0,
      billing_cycle || null,
      description || null,
      JSON.stringify(parseFeaturesInput(features)),
      Number(sort_order) || 0,
      is_addon === "on",
      is_featured === "on",
      price_usd ? Number(price_usd) : null,
      schedule_text || null,
      show_publicly === "on",
      is_quantity_based === "on",
      Number(free_quantity) || 0,
      Number(price_per_extra_unit) || 0,
    ]
  );
  res.redirect("/admin/pricing-plans");
};

exports.updatePricingPlan = async (req, res) => {
  const id = req.params.id;
  const {
    name, price_amount, billing_cycle, description, features, sort_order, is_active, is_featured,
    price_usd, schedule_text, show_publicly, is_quantity_based, free_quantity, price_per_extra_unit,
  } = req.body;
  await pool.query(
    `UPDATE pricing_plans
     SET name = $1, price_amount = $2, billing_cycle = $3, description = $4,
         features = $5, sort_order = $6, is_active = $7, is_featured = $8,
         price_usd = $9, schedule_text = $10, show_publicly = $11,
         is_quantity_based = $12, free_quantity = $13, price_per_extra_unit = $14,
         updated_at = NOW()
     WHERE id = $15`,
    [
      name,
      Number(price_amount) || 0,
      billing_cycle || null,
      description || null,
      JSON.stringify(parseFeaturesInput(features)),
      Number(sort_order) || 0,
      is_active === "on",
      is_featured === "on",
      price_usd ? Number(price_usd) : null,
      schedule_text || null,
      show_publicly === "on",
      is_quantity_based === "on",
      Number(free_quantity) || 0,
      Number(price_per_extra_unit) || 0,
      id,
    ]
  );
  res.redirect("/admin/pricing-plans");
};

exports.deletePricingPlan = async (req, res) => {
  await pool.query("DELETE FROM pricing_plans WHERE id = $1", [req.params.id]);
  res.redirect("/admin/pricing-plans");
};

exports.createEvent = async (req, res) => {
  try {
    const show_on_homepage = req.body.show_on_homepage === "on";
    const is_paid = req.body.is_paid === "true" || req.body.is_paid === "on";
    const allow_split_payment = req.body.allow_split_payment === "on";

    const {
      title,
      description,
      event_date,
      time,
      location,
      amount,
      discount_amount,
      discount_deadline,
    } = req.body;

    let image_url = null;

    if (req.file) {
      const result = await cloudinary.uploader.upload(req.file.path, {
        folder: "events",
      });
      image_url = result.secure_url;
      if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    }

    await pool.query(
      `INSERT INTO events 
        (title, description, event_date, time, location, is_paid, amount, discount_amount, discount_deadline, allow_split_payment, image_url, show_on_homepage)
       VALUES 
        ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        title,
        description,
        event_date,
        time,
        location,
        is_paid,
        amount || 0,
        discount_amount || 0,
        discount_deadline || null,
        allow_split_payment,
        image_url,
        show_on_homepage,
      ]
    );
    await logActivityForUser(req, "Event created", `Event title: ${title}`);
    res.redirect("/admin/events");
  } catch (err) {
    console.error("Error creating event:", err.message);
    res.status(500).send("Server error while creating event");
  }
};

exports.viewEventRegistrations = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  const eventId = req.params.id;
  const { search = "", page = 1 } = req.query;
  const limit = 10;
  const offset = (page - 1) * limit;

  try {
    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const info = infoResult.rows[0] || {};

    const eventResult = await pool.query("SELECT * FROM events WHERE id = $1", [
      eventId,
    ]);
    const event = eventResult.rows[0];
    if (!event) return res.status(404).send("Event not found");

    const searchQuery = `%${search}%`;

    // Get total count for pagination
    const countResult = await pool.query(
      `SELECT COUNT(*) FROM event_registrations 
       WHERE event_id = $1 AND 
       (registrant_name ILIKE $2 OR registrant_email ILIKE $2)`,
      [eventId, searchQuery]
    );
    const total = parseInt(countResult.rows[0].count);
    const totalPages = Math.ceil(total / limit);

    const registrationsResult = await pool.query(
      `SELECT * FROM event_registrations 
       WHERE event_id = $1 AND 
       (registrant_name ILIKE $2 OR registrant_email ILIKE $2)
       ORDER BY created_at DESC
       LIMIT $3 OFFSET $4`,
      [eventId, searchQuery, limit, offset]
    );

    res.render("admin/eventRegistrations", {
      info,
      event,
      registrations: registrationsResult.rows,
      currentPage: parseInt(page),
      totalPages,
      search,
      role: req.session.user?.role || "admin",
    });
  } catch (err) {
    console.error("Error loading registrations:", err.message);
    res.status(500).send("Server error");
  }
};

exports.showEvents = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  try {
    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const eventsResult = await pool.query(
      "SELECT * FROM events WHERE archived_at IS NULL ORDER BY event_date DESC"
    );

    res.render("admin/events", {
      info: infoResult.rows[0] || {},
      events: eventsResult.rows,
      event: {}, // default for create form
      formAction: "/admin/events/create",
      submitLabel: "Create Event",
      role: "admin",
      users: req.session.user,
    });
  } catch (err) {
    console.error("Error loading events:", err);
    res.status(500).send("Server error");
  }
};

exports.exportEventRegistrations = async (req, res) => {
  const eventId = req.params.id;

  try {
    const registrationsResult = await pool.query(
      `SELECT * FROM event_registrations WHERE event_id = $1`,
      [eventId]
    );

    const fields = [
      "registrant_name",
      "registrant_email",
      "registrant_phone",
      "is_parent",
      "child_name",
      "amount_paid",
      "payment_status",
      "created_at",
    ];
    const parser = new Parser({ fields });
    const csv = parser.parse(registrationsResult.rows);

    res.header("Content-Type", "text/csv");
    res.attachment("event_registrations.csv");
    return res.send(csv);
  } catch (err) {
    console.error("CSV Export Error:", err.message);
    res.status(500).send("Failed to export CSV.");
  }
};

// UPDATE EVENT
exports.updateEvent = async (req, res) => {
  try {
    const eventId = req.params.id;
    const show_on_homepage = req.body.show_on_homepage === "on";
    const is_paid = req.body.is_paid === "true" || req.body.is_paid === "on";
    const allow_split_payment = req.body.allow_split_payment === "on";

    const {
      title,
      description,
      event_date,
      time,
      location,
      amount,
      discount_amount,
      discount_deadline,
    } = req.body;

    let image_url = req.body.current_image || null;

    if (req.file) {
      const result = await cloudinary.uploader.upload(req.file.path, {
        folder: "events",
      });
      image_url = result.secure_url;
      if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    }

    await pool.query(
      `UPDATE events 
       SET title = $1, description = $2, event_date = $3, time = $4, location = $5, 
           is_paid = $6, amount = $7, discount_amount = $8, discount_deadline = $9, 
           allow_split_payment = $10, image_url = $11, show_on_homepage = $12
       WHERE id = $13`,
      [
        title,
        description,
        event_date,
        time,
        location,
        is_paid,
        amount || 0,
        discount_amount || 0,
        discount_deadline || null,
        allow_split_payment,
        image_url,
        show_on_homepage,
        eventId,
      ]
    );

    res.redirect("/admin/events");
  } catch (err) {
    console.error("Error updating event:", err.message);
    res.status(500).send("Server error while updating event");
  }
};

// Archives the event instead of an immediate, cascading delete — see
// services/archiveService.js. Permanent deletion is a separate, later,
// admin-only action from /admin/archive.
exports.deleteEvent = async (req, res) => {
  const { id } = req.params;
  try {
    await archiveService.archive("event", id, req.session?.user?.id);
    res.redirect("/admin/events");
  } catch (err) {
    console.error("❌ Error archiving event:", err.message);
    res.status(500).send("Server error");
  }
};

exports.listStudents = async (req, res) => {
  try {
    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const info = infoResult.rows[0];
    const users = await pool.query(
      `SELECT id, fullname, email, phone, gender, role, created_at, profile_picture
       FROM users2 WHERE role='user' AND archived_at IS NULL
       ORDER BY created_at DESC`
    );
    const parentsRes = await pool.query(
      `
      SELECT
        id,
        fullname,
        email,
        phone,
        profile_picture,
        created_at
      FROM users2
      WHERE role='parent' AND archived_at IS NULL
      ORDER BY created_at DESC
      `
    );
    res.render("admin/students", { users: users.rows, parents: parentsRes.rows, info, role: "admin", currentPage: "students" });
  } catch (err) {
    console.error("List students error:", err.message);
    res.status(500).send("Failed to fetch students");
  }
};

exports.viewStudentProgress = async (req, res) => {
  try {
    const { id } = req.params;

    const from =
      req.query.from ||
      (req.get("referer")?.includes("/parent") ? "parent" : "admin");

    // This route previously had no auth check at all. Rather than
    // retrofitting a full guard for every existing caller (admin, parent,
    // teacher/instructor links all point here), this only adds the new
    // case: a school_admin viewing this page must own the school the
    // target student actually belongs to, so one school admin can't page
    // through another school's students by guessing IDs.
    if (from === "school_admin") {
      if (!req.session.user || req.session.user.role !== "school_admin") {
        return res.status(403).send("Access denied");
      }
      const ownershipCheck = await pool.query(
        `SELECT 1
         FROM user_school us
         JOIN schools s ON s.id = us.school_id
         WHERE us.user_id = $1 AND s.created_by = $2 AND us.role_in_school = 'student'`,
        [id, req.session.user.id],
      );
      if (!ownershipCheck.rows.length) {
        return res.status(404).send("Student not found");
      }
    }

    // Same idea for a parent viewing their child's progress — previously
    // this branch had NO ownership check at all, so any logged-in (or even
    // logged-out) request could view any student's full progress page just
    // by hitting this URL with ?from=parent.
    if (from === "parent") {
      if (!req.session.user || req.session.user.role !== "parent") {
        return res.status(403).send("Access denied");
      }
      const parentOwnershipCheck = await pool.query(
        `SELECT 1 FROM parent_children WHERE parent_id = $1 AND child_id = $2`,
        [req.session.user.id, id],
      );
      if (!parentOwnershipCheck.rows.length) {
        return res.status(404).send("Student not found");
      }
    }

    // =========================
    // 1. COMPANY INFO
    // =========================
    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1",
    );
    const info = infoResult.rows[0];

    // =========================
    // 2. STUDENT
    // =========================
    const studentRes = await pool.query(
      `SELECT id, fullname, email, created_at, public_profile_enabled, public_profile_slug FROM users2 WHERE id = $1`,
      [id],
    );

    if (!studentRes.rows.length)
      return res.status(404).send("Student not found");

    const student = studentRes.rows[0];

    // =========================
    // 3. COURSES
    // =========================
    const coursesRes = await pool.query(
      `
      SELECT DISTINCT
        c.id,
        c.title AS course_title,
        c.thumbnail_url,
        COALESCE(e.enrolled_at, cc.assigned_at) AS enrolled_at
      FROM courses c
      LEFT JOIN course_enrollments e 
        ON e.course_id = c.id AND e.user_id = $1
      LEFT JOIN classroom_courses cc 
        ON cc.course_id = c.id
      LEFT JOIN user_school us 
        ON us.classroom_id = cc.classroom_id AND us.user_id = $1
      WHERE e.user_id IS NOT NULL OR us.user_id IS NOT NULL
      ORDER BY c.title;
      `,
      [id],
    );

    // =========================
    // 4. MODULES
    // =========================
    const modulesRes = await pool.query(
      `
      SELECT 
        m.id,
        m.title AS module_title,
        m.course_id
      FROM modules m
      ORDER BY m.id;
      `,
    );

    // =========================
    // 5. LESSONS + PROGRESS
    // =========================
    const lessonsRes = await pool.query(
      `
      SELECT 
        l.id,
        l.title AS lesson_title,
        l.module_id,
        ulp.completed_at
      FROM lessons l
      LEFT JOIN user_lesson_progress ulp 
        ON ulp.lesson_id = l.id AND ulp.user_id = $1
      ORDER BY l.order_number;
      `,
      [id],
    );

    // =========================
    // 6. QUIZZES
    // =========================
    const quizzesRes = await pool.query(
      `
      SELECT 
        q.id,
        q.title,
        l.module_id,
        qs.score,
        qs.created_at AS taken_at,
        l.title AS lesson_title,
        qs.passed
      FROM quiz_submissions qs
      JOIN quizzes q ON qs.quiz_id = q.id
      JOIN lessons l ON q.lesson_id = l.id
      WHERE qs.student_id = $1
      ORDER BY qs.created_at DESC;
      `,
      [id],
    );

    // =========================
    // 7. ASSIGNMENTS
    // =========================
    const assignmentsRes = await pool.query(
      `
      SELECT 
        ma.id,
        ma.title,
        ma.module_id,
        s.total,
        s.grade,
        s.ai_feedback,
        s.created_at AS submitted_at
      FROM assignment_submissions s
      JOIN module_assignments ma ON s.assignment_id = ma.id
      WHERE s.student_id = $1
      ORDER BY s.created_at DESC;
      `,
      [id],
    );

    // ======================================================
    // GROUPING
    // ======================================================

    const lessonsByModule = new Map();
    lessonsRes.rows.forEach((l) => {
      if (!lessonsByModule.has(l.module_id))
        lessonsByModule.set(l.module_id, []);
      lessonsByModule.get(l.module_id).push(l);
    });

    const quizzesByModule = new Map();
    quizzesRes.rows.forEach((q) => {
      if (!quizzesByModule.has(q.module_id))
        quizzesByModule.set(q.module_id, []);
      quizzesByModule.get(q.module_id).push(q);
    });

    const assignmentsByModule = new Map();
    assignmentsRes.rows.forEach((a) => {
      if (!assignmentsByModule.has(a.module_id))
        assignmentsByModule.set(a.module_id, []);
      assignmentsByModule.get(a.module_id).push(a);
    });

    const modulesByCourse = new Map();
    modulesRes.rows.forEach((m) => {
      if (!modulesByCourse.has(m.course_id))
        modulesByCourse.set(m.course_id, []);
      modulesByCourse.get(m.course_id).push(m);
    });

    const lessonTimeMap = {}; // ✅ ADD THIS
    const activityRes = await pool.query(
      `
      SELECT action, details, created_at, duration_seconds
      FROM activities
      WHERE user_id = $1
      ORDER BY created_at ASC
      `,
      [id],
    );

    const logs = activityRes.rows;

    let totalLessonTime = 0;
    let totalAssignmentTime = 0;

    const lessonStart = {};
    const assignmentStart = {};

    // fallback calculation if duration is missing
    
    for (const log of logs) {
      const time = new Date(log.created_at);

      const match = log.details?.match(/\d+/);
      const lessonId = match ? Number(match[0]) : null;

      // =========================
      // LESSON START
      // =========================
      if (log.action === "Viewed Lesson" && lessonId) {
        lessonStart[lessonId] = time;
      }

      // =========================
      // LESSON END (QUIZ SUBMIT)
      // =========================
      if (log.action === "Student submitted Quiz" && lessonId) {
        if (lessonStart[lessonId]) {
          const duration = (time - lessonStart[lessonId]) / 1000;

          totalLessonTime += duration;

          lessonTimeMap[lessonId] = (lessonTimeMap[lessonId] || 0) + duration;

          delete lessonStart[lessonId];
        }
      }

      // =========================
      // ASSIGNMENT START
      // =========================
      if (log.action === "Viewed Assignment" && lessonId) {
        assignmentStart[lessonId] = time;
      }

      // =========================
      // ASSIGNMENT END
      // =========================
      if (log.action === "Submitted Assignment" && lessonId) {
        if (assignmentStart[lessonId]) {
          totalAssignmentTime += (time - assignmentStart[lessonId]) / 1000;

          delete assignmentStart[lessonId];
        }
      }
    }
    
    let lastLessonStart = null;
    let lastAssignmentStart = null;

    logs.forEach((log) => {
      const time = new Date(log.created_at);

      if (log.action === "Viewed Lesson") {
        lastLessonStart = time;
      }

      if (log.action === "Student submitted Quiz") {
        if (lastLessonStart) {
          totalLessonTime += (time - lastLessonStart) / 1000;
          lastLessonStart = null;
        }
      }

      if (log.action === "Viewed Assignment") {
        lastAssignmentStart = time;
      }

      if (log.action === "Submitted Assignment") {
        if (lastAssignmentStart) {
          totalAssignmentTime += (time - lastAssignmentStart) / 1000;
          lastAssignmentStart = null;
        }
      }
    });

    // ========================
    // COURSE STRUCTURE
    // ========================
    const courses = coursesRes.rows.map((course) => {
      const modules = modulesByCourse.get(course.id) || [];

      const enrichedModules = modules.map((module) => {
        // const moduleLessons = lessonsByModule.get(module.id) || [];
        const rawLessons = lessonsByModule.get(module.id) || [];

        const moduleLessons = rawLessons.map((l) => {
          const seconds = lessonTimeMap[l.id] || 0;

          return {
            ...l,
            timeSpent: formatTimeReadable(seconds),
            rawTime: seconds,
          };
        });

        // ✅ calculate module total time AFTER mapping
        const moduleTimeSeconds = moduleLessons.reduce(
          (sum, l) => sum + (l.rawTime || 0),
          0,
        );

        const moduleTime = formatTimeReadable(moduleTimeSeconds);
        const moduleQuizzes = quizzesByModule.get(module.id) || [];
        const moduleAssignments = assignmentsByModule.get(module.id) || [];

        const totalLessons = moduleLessons.length;
        const completedLessons = moduleLessons.filter(
          (l) => l.completed_at,
        ).length;

        const percent = totalLessons
          ? Math.round((completedLessons / totalLessons) * 100)
          : 0;

        const quizAvg = moduleQuizzes.length
          ? Math.round(
              moduleQuizzes.reduce((a, b) => a + b.score, 0) /
                moduleQuizzes.length,
            )
          : null;

        const assignmentAvg = moduleAssignments.length
          ? Math.round(
              moduleAssignments.reduce((a, b) => a + (b.total || 0), 0) /
                moduleAssignments.length,
            )
          : null;

        return {
          ...module,
          lessons: moduleLessons,
          quizzes: moduleQuizzes,
          assignments: moduleAssignments,
          totalLessons,
          completedLessons,
          percent,
          quizAvg,
          assignmentAvg,
          moduleTime,
        };
      });

      const totalLessons = enrichedModules.reduce(
        (a, b) => a + b.totalLessons,
        0,
      );

      const completedLessons = enrichedModules.reduce(
        (a, b) => a + b.completedLessons,
        0,
      );

      const percent = totalLessons
        ? Math.round((completedLessons / totalLessons) * 100)
        : 0;

      return {
        ...course,
        modules: enrichedModules,
        totalLessons,
        completedLessons,
        percent,
      };
    });

    // =========================
    // QUIZ + ASSIGNMENT METRICS
    // =========================
    const allQuizzes = quizzesRes.rows;
    const allAssignments = assignmentsRes.rows;

    const quizAvg = allQuizzes.length
      ? Math.round(
          allQuizzes.reduce((a, b) => a + b.score, 0) / allQuizzes.length,
        )
      : null;

    const assignmentAvg = allAssignments.length
      ? Math.round(
          allAssignments.reduce((a, b) => a + (b.total || 0), 0) /
            allAssignments.length,
        )
      : null;
    // =========================
    // ENGAGEMENT (FIXED LOGIC)
    // =========================

    // function formatTime(seconds) {
    //   const sec = Math.floor(seconds % 60);
    //   const min = Math.floor((seconds / 60) % 60);
    //   const hr = Math.floor(seconds / 3600);

    //   return {
    //     seconds: sec,
    //     minutes: min,
    //     hours: hr,
    //     totalHours: +(seconds / 3600).toFixed(2),
    //   };
    // }

    function formatTimeReadable(seconds) {
      const sec = Math.floor(seconds % 60);
      const min = Math.floor((seconds / 60) % 60);
      const hr = Math.floor(seconds / 3600);

      let result = "";

      if (hr > 0) result += `${hr}hr `;
      if (min > 0) result += `${min}min `;
      if (sec > 0 || result === "") result += `${sec}sec`;

      return result.trim();
    }

    function formatDuration(startDate) {
      const now = new Date();
      const start = new Date(startDate);

      const diffMs = now - start;

      const seconds = Math.floor(diffMs / 1000);
      const minutes = Math.floor(seconds / 60);
      const hours = Math.floor(minutes / 60);
      const days = Math.floor(hours / 24);
      const weeks = Math.floor(days / 7);
      const months = Math.floor(days / 30);
      const years = Math.floor(days / 365);

      return {
        seconds,
        minutes,
        hours,
        days,
        weeks,
        months,
        years,
        readable:
          years > 0
            ? `${years} year(s)`
            : months > 0
              ? `${months} month(s)`
              : weeks > 0
                ? `${weeks} week(s)`
                : days > 0
                  ? `${days} day(s)`
                  : hours > 0
                    ? `${hours} hour(s)`
                    : `${minutes} minute(s)`,
      };
    }

    const membershipDuration = formatDuration(student.created_at);

    // engagement summary
    const engagementRes = await pool.query(
      `
      SELECT COUNT(*) AS total_activities,
            MAX(created_at) AS last_active
      FROM activities
      WHERE user_id = $1
      `,
      [id],
    );

    const engagementBase = engagementRes.rows[0];

    const loginFrequencyRes = await pool.query(
      `
      SELECT COUNT(DISTINCT DATE(created_at)) AS active_days
      FROM activities
      WHERE user_id = $1
        AND created_at > NOW() - INTERVAL '7 days'
      `,
      [id],
    );

    async function getActiveDaysWithDates(userId, interval = null) {
      let query = `
        SELECT 
          DATE(created_at) AS date,
          COUNT(*) AS count
        FROM activities
        WHERE user_id = $1
      `;

      const params = [userId];

      if (interval) {
        query += ` AND created_at > NOW() - INTERVAL '${interval}'`;
      }

      query += `
        GROUP BY DATE(created_at)
        ORDER BY date DESC
      `;

      const result = await pool.query(query, params);

      return result.rows.map((r) => ({
        date: r.date.toISOString().split("T")[0],
        count: Number(r.count),
      }));
    }

    const activeDaysWeek = await getActiveDaysWithDates(id, "7 days");
    const activeDaysMonth = await getActiveDaysWithDates(id, "1 month");
    const activeDaysYear = await getActiveDaysWithDates(id, "1 year");
    const activeDaysAll = await getActiveDaysWithDates(id, null);

    const totalTime = totalLessonTime + totalAssignmentTime;

    const consistencyBase = (activeDaysWeek + activeDaysMonth) / 2;

    function summarizeDays(data) {
      return {
        count: data.length,
        dates: data,
      };
    }

    const engagement = {
      totalActivities: Number(engagementBase.total_activities || 0),

      lessonTime: formatTimeReadable(totalLessonTime),
      assignmentTime: formatTimeReadable(totalAssignmentTime),

      totalTimeSpent: formatTimeReadable(totalTime),

      lastActive: engagementBase.last_active || null,

      activeDays: {
        week: summarizeDays(activeDaysWeek),
        month: summarizeDays(activeDaysMonth),
        year: summarizeDays(activeDaysYear),
        all: summarizeDays(activeDaysAll),
      },

      consistencyScore: Math.min(
        100,
        ((activeDaysWeek.length + activeDaysMonth.length) / 2) * 15,
      ),
    };

    const quizScores = allQuizzes.map((q) => q.score);
    const assignmentScores = allAssignments.map((a) => a.total || 0);

    const quizAvgMetric = quizScores.length
      ? Math.round(quizScores.reduce((a, b) => a + b, 0) / quizScores.length)
      : 0;

    const assignmentAvgMetric = assignmentScores.length
      ? Math.round(
          assignmentScores.reduce((a, b) => a + b, 0) / assignmentScores.length,
        )
      : 0;

    const passRate = allQuizzes.length
      ? Math.round(
          (allQuizzes.filter((q) => q.passed).length / allQuizzes.length) * 100,
        )
      : 0;

    // =========================
    // PROGRESS
    // =========================
    const totalLessonsCount = courses.reduce((a, c) => a + c.totalLessons, 0);
    const completedLessonsCount = courses.reduce(
      (a, c) => a + c.completedLessons,
      0,
    );

    const progressPercent = totalLessonsCount
      ? Math.round((completedLessonsCount / totalLessonsCount) * 100)
      : 0;

    // =========================
    // BEHAVIOR
    // =========================
    const inactivityDays = engagement.lastActive
      ? Math.floor(
          (Date.now() - new Date(engagement.lastActive)) /
            (1000 * 60 * 60 * 24),
        )
      : 999;

    const isInactive = inactivityDays > 3;

    // =========================
    // MASTERY
    // =========================
    const masteryScore = Math.round(
      quizAvgMetric * 0.5 + assignmentAvgMetric * 0.3 + passRate * 0.2,
    );

    // =========================
    // RISK
    // =========================
    const riskFlags = [];

    if (quizAvgMetric < 50) riskFlags.push("Low quiz performance");
    if (assignmentAvgMetric < 50) riskFlags.push("Low assignment performance");
    if (isInactive) riskFlags.push("Inactive student");
    if (progressPercent < 30) riskFlags.push("Low progress");

    const riskLevel =
      riskFlags.length >= 3
        ? "High Risk"
        : riskFlags.length === 2
          ? "Medium Risk"
          : riskFlags.length === 1
            ? "Low Risk"
            : "Healthy";

    // =========================
    // PLATFORM SCORE
    // =========================
    const platformScore = Math.round(
      progressPercent * 0.25 +
        quizAvgMetric * 0.2 +
        assignmentAvgMetric * 0.15 +
        engagement.consistencyScore * 0.15 +
        masteryScore * 0.25,
    );

    // =========================
    // FINAL METRICS
    // =========================
    const metrics = {
      engagement,
      performance: {
        quizAvg: quizAvgMetric,
        assignmentAvg: assignmentAvgMetric,
        passRate,
      },
      progress: {
        totalLessons: totalLessonsCount,
        completedLessons: completedLessonsCount,
        progressPercent,
      },
      completion: {
        completionRate: progressPercent,
        assignmentSubmissionRate: allAssignments.length,
      },
      mastery: {
        masteryScore,
      },
      behavior: {
        inactivityDays,
        isInactive,
      },
      risk: {
        riskLevel,
        flags: riskFlags,
      },
      overall: {
        platformScore,
      },
    };

    // =========================
    // GAMIFICATION: STREAK + XP LEVEL
    // =========================
    const streak = await getStudentStreak(id);
    const xpTotalRes = await pool.query(
      `SELECT COALESCE(SUM(xp), 0) AS total FROM xp_history WHERE user_id = $1`,
      [id],
    );
    const levelInfo = getLevelForXp(xpTotalRes.rows[0].total);

    // =========================
    // BADGES + CERTIFICATES
    // =========================
    const progBadgesRes = await pool.query(
      `SELECT ub.id, ub.badge_name, ub.badge_image, ub.awarded_at, ub.module_id, m.title AS module_title, c.title AS course_title
       FROM user_badges ub
       JOIN modules m ON ub.module_id = m.id
       JOIN courses c ON m.course_id = c.id
       WHERE ub.user_id = $1
       ORDER BY ub.awarded_at DESC`,
      [id],
    );
    const badges = progBadgesRes.rows;

    const certificatesRes = await pool.query(
      `SELECT uc.id, uc.certificate_url, uc.issued_at, uc.course_id, c.title AS course_title
       FROM user_certificates uc
       JOIN courses c ON uc.course_id = c.id
       WHERE uc.user_id = $1
       ORDER BY uc.issued_at DESC`,
      [id],
    );
    const certificates = certificatesRes.rows;

    // =========================
    // ACTIVITY HEATMAP — GitHub-style contribution calendar, built from
    // activeDaysAll (already computed above for the engagement stats).
    // =========================
    const activeDaysMap = new Map(activeDaysAll.map((d) => [d.date, d.count]));
    const heatmapWeeks = [];
    {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const totalDays = 371; // ~53 weeks
      const start = new Date(today);
      start.setDate(start.getDate() - (totalDays - 1));
      start.setDate(start.getDate() - start.getDay()); // roll back to Sunday for clean week columns

      let cursor = new Date(start);
      while (cursor <= today) {
        const week = [];
        for (let d = 0; d < 7; d++) {
          const iso = cursor.toISOString().split("T")[0];
          const inFuture = cursor > today;
          const count = inFuture ? null : activeDaysMap.get(iso) || 0;
          let level = 0;
          if (count >= 8) level = 4;
          else if (count >= 5) level = 3;
          else if (count >= 3) level = 2;
          else if (count >= 1) level = 1;
          week.push({ date: iso, count, level });
          cursor.setDate(cursor.getDate() + 1);
        }
        heatmapWeeks.push(week);
      }
    }

    // =========================
    // CLASSROOM PERCENTILE — quiz performance vs classmates, school-linked
    // students only (nothing to compare against for individual students).
    // =========================
    let classroomPercentile = null;
    {
      const classroomRes = await pool.query(
        `SELECT classroom_id FROM user_school WHERE user_id = $1 AND role_in_school = 'student' AND approved = true LIMIT 1`,
        [id],
      );
      const classroomId = classroomRes.rows[0]?.classroom_id || null;
      if (classroomId) {
        const classmatesRes = await pool.query(
          `SELECT us.user_id, COALESCE(ROUND(AVG(qs.score)), 0) AS quiz_avg
           FROM user_school us
           LEFT JOIN quiz_submissions qs ON qs.student_id = us.user_id
           WHERE us.classroom_id = $1 AND us.role_in_school = 'student' AND us.approved = true
           GROUP BY us.user_id`,
          [classroomId],
        );
        const classSize = classmatesRes.rows.length;
        if (classSize > 1) {
          const belowOrEqual = classmatesRes.rows.filter((r) => Number(r.quiz_avg) <= quizAvgMetric).length;
          classroomPercentile = {
            percentile: Math.round((belowOrEqual / classSize) * 100),
            classSize,
            quizAvg: quizAvgMetric,
          };
        }
      }
    }

    // =========================
    // PREDICTED COMPLETION PACE — extrapolated from the last 30 days of
    // lesson completions. Stays null (no wild guess) if there's been no
    // recent activity to base a pace on.
    // =========================
    let predictedCompletion = null;
    {
      const completionDates = lessonsRes.rows.filter((l) => l.completed_at).map((l) => new Date(l.completed_at));
      const now = Date.now();
      const thirtyDaysAgo = now - 30 * 24 * 60 * 60 * 1000;
      const recentCompletions = completionDates.filter((d) => d.getTime() >= thirtyDaysAgo).length;
      const velocityPerDay = recentCompletions / 30;
      const remainingLessons = totalLessonsCount - completedLessonsCount;

      if (remainingLessons === 0 && totalLessonsCount > 0) {
        predictedCompletion = { remainingLessons: 0 };
      } else if (remainingLessons > 0 && velocityPerDay > 0) {
        const daysToFinish = Math.ceil(remainingLessons / velocityPerDay);
        predictedCompletion = {
          remainingLessons,
          velocityPerWeek: Math.round(velocityPerDay * 7 * 10) / 10,
          estimatedDate: new Date(now + daysToFinish * 24 * 60 * 60 * 1000),
        };
      }
    }

    // =========================
    // STRENGTH / WEAKNESS BY MODULE — ranked by quiz average.
    // =========================
    const moduleQuizRankings = [];
    courses.forEach((c) => {
      c.modules.forEach((m) => {
        if (m.quizAvg !== null && m.quizAvg !== undefined) {
          moduleQuizRankings.push({ moduleTitle: m.module_title, courseTitle: c.course_title, quizAvg: m.quizAvg });
        }
      });
    });
    const strengths = [...moduleQuizRankings].sort((a, b) => b.quizAvg - a.quizAvg).slice(0, 3);
    const weaknesses =
      moduleQuizRankings.length > 3
        ? [...moduleQuizRankings].sort((a, b) => a.quizAvg - b.quizAvg).slice(0, 3)
        : [];

    res.render("admin/studentProgress", {
      student,
      courses,
      quizzes: allQuizzes,
      assignments: allAssignments,
      quizAvg,
      assignmentAvg,
      info,
      from,
      metrics,
      membershipDuration,
      streak,
      levelInfo,
      badges,
      certificates,
      publicProfileEnabled: student.public_profile_enabled,
      publicProfileSlug: student.public_profile_slug,
      heatmapWeeks,
      classroomPercentile,
      predictedCompletion,
      strengths,
      weaknesses,
    });
  } catch (err) {
    console.error("View student progress error:", err.message);
    res.status(500).send("Failed to fetch progress");
  }
};

exports.viewStudentEnrollments = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }

  try {
    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const info = infoResult.rows[0];
    const { id } = req.params;

    const studentRes = await pool.query(
      `SELECT id, fullname, email, profile_picture FROM users2 WHERE id = $1`,
      [id]
    );
    if (!studentRes.rows.length) {
      return res.status(404).send("Student not found");
    }
    const student = studentRes.rows[0];

    const courses = await pool.query(
      `SELECT c.id, c.title, c.thumbnail_url, e.enrolled_at
       FROM course_enrollments e
       JOIN courses c ON e.course_id = c.id
       WHERE e.user_id = $1
       ORDER BY e.enrolled_at DESC`,
      [id]
    );

    res.render("admin/studentEnrollments", {
      student,
      courses: courses.rows,
      info,
      role: "admin",
    });
  } catch (err) {
    console.error("View student enrollments error:", err.message);
    res.status(500).send("Failed to fetch enrollments");
  }
};

// Read-only view of any student's Portfolio/CV — same data/template shape
// as the student's own view (views/student/dashboard.ejs's portfolio
// section) and the parent's read-only copy (views/parent/childPortfolio.ejs),
// just admin-chrome'd. No ownership check needed beyond the router-wide
// ensureAdmin gate: an admin can look up any student by design.
exports.viewStudentPortfolio = async (req, res) => {
  try {
    const { id } = req.params;
    const [studentRes, infoRes] = await Promise.all([
      pool.query(`SELECT id, fullname, avatar_url, profile_picture, xp FROM users2 WHERE id = $1`, [id]),
      pool.query("SELECT * FROM company_info ORDER BY id DESC LIMIT 1"),
    ]);
    const student = studentRes.rows[0];
    if (!student) return res.status(404).send("Student not found");

    const [portfolioData, streak] = await Promise.all([
      portfolioService.getPortfolioData(id, { courseId: req.query.courseId }),
      getStudentStreak(id),
    ]);
    const levelInfo = getLevelForXp(student.xp || 0);

    res.render("admin/studentPortfolio", {
      student,
      portfolioData,
      levelInfo,
      streak,
      info: infoRes.rows[0] || {},
      role: "admin",
    });
  } catch (err) {
    console.error("View student portfolio error:", err.message);
    res.status(500).send("Failed to load this student's portfolio.");
  }
};

exports.downloadStudentPortfolioPdf = async (req, res) => {
  try {
    const { id } = req.params;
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
    console.error("downloadStudentPortfolioPdf error:", err.message);
    res.status(500).send("Couldn't generate this portfolio PDF right now — please try again shortly.");
  }
};

exports.assignChildToParent = async (req, res) => {
  const { parentEmail, childEmail } = req.body;

  try {

    // ✅ Find parent by EMAIL
    const parentRes = await pool.query(
      `SELECT id, fullname, email
       FROM users2
       WHERE LOWER(email) = LOWER($1)
       AND role = 'parent' AND archived_at IS NULL`,
      [parentEmail]
    );

    if (parentRes.rows.length === 0) {
      return res.status(404).send("Parent not found");
    }

    // ✅ Find child by EMAIL
    const childRes = await pool.query(
      `SELECT id, fullname, email
       FROM users2
       WHERE LOWER(email) = LOWER($1)
       AND role = 'user' AND archived_at IS NULL`,
      [childEmail]
    );

    if (childRes.rows.length === 0) {
      return res.status(404).send("Child not found");
    }

    const parent = parentRes.rows[0];
    const child = childRes.rows[0];

    // ✅ Insert relationship
    await pool.query(
      `INSERT INTO parent_children (parent_id, child_id)
       VALUES ($1, $2)
       ON CONFLICT (parent_id, child_id) DO NOTHING`,
      [parent.id, child.id]
    );

    // res.redirect(`/admin/parents/${parent.id}/children`);
    res.redirect(`/admin/students`);

  } catch (err) {
    console.error("Assign child error:", err);
    res.status(500).send("Server error");
  }
}; 

exports.searchUsers = async (req, res) => {
  try {
    const { q, role } = req.query;

    if (!q) {
      return res.json([]);
    }

    const result = await pool.query(
      `
      SELECT
        id,
        fullname,
        email,
        role
      FROM users2
      WHERE role = $1
      AND archived_at IS NULL
      AND (
        fullname ILIKE $2
        OR email ILIKE $2
      )
      ORDER BY fullname ASC
      LIMIT 10
      `,
      [role, `%${q}%`],
    );

    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json([]);
  }
};

// GET /admin/search/suggest — the global header search's live-suggestion
// endpoint. Already gated admin-only by routes/adminRoutes.js's router-wide
// `router.use(ensureAdmin)`, so no extra auth check is needed here.
// Scoped to the three entities that have a real, clickable admin detail
// page today (students, courses, schools) — teachers/parents/lessons/
// assignments have no dedicated URL to deep-link to and are deliberately
// left out rather than linking somewhere confusing.
exports.globalSearchSuggest = async (req, res) => {
  const q = (req.query.q || "").trim().slice(0, 100);
  if (q.length < 2) {
    return res.json({ success: true, results: { students: [], courses: [], schools: [] } });
  }

  try {
    const like = `%${q}%`;
    const [studentsRes, coursesRes, schoolsRes] = await Promise.all([
      pool.query(
        `SELECT id, fullname, email, role FROM users2
         WHERE role IN ('student', 'user') AND archived_at IS NULL
           AND (fullname ILIKE $1 OR email ILIKE $1)
         ORDER BY fullname ASC LIMIT 5`,
        [like]
      ),
      pool.query(
        `SELECT id, title, amount FROM courses
         WHERE archived_at IS NULL AND title ILIKE $1
         ORDER BY title ASC LIMIT 5`,
        [like]
      ),
      pool.query(
        `SELECT id, name, email FROM schools
         WHERE archived_at IS NULL AND name ILIKE $1
         ORDER BY name ASC LIMIT 5`,
        [like]
      ),
    ]);

    res.json({
      success: true,
      results: {
        // NOT /admin/students/:id — that route (viewStudentDetails) renders
        // a view file (admin/studentDetails.ejs) that doesn't exist in this
        // codebase; nothing in the real admin UI ever links to it either
        // (views/admin/students.ejs uses an in-page modal fed by data it
        // already has, instead). /admin/students/:id/progress is the real,
        // working, actually-linked-to student detail page.
        students: studentsRes.rows.map((s) => ({
          id: s.id, fullname: s.fullname, email: s.email,
          url: `/admin/students/${s.id}/progress?from=admin`,
        })),
        courses: coursesRes.rows.map((c) => ({
          id: c.id, title: c.title, amount: c.amount,
          url: `/admin/courses/${c.id}`,
        })),
        schools: schoolsRes.rows.map((s) => ({
          id: s.id, name: s.name, email: s.email,
          url: `/admin/schools/${s.id}`,
        })),
      },
    });
  } catch (err) {
    console.error("globalSearchSuggest error:", err.message);
    res.status(500).json({ success: false });
  }
};

function calculateGrade(score) {
  if (score >= 85) return "A (Excellent)";
  if (score >= 75) return "B (Very Good)";
  if (score >= 65) return "C (Good)";
  if (score >= 50) return "D (Pass)";
  return "F (Needs Improvement)";
}


  exports.downloadCourseSummary = async (req, res) => {
    const { studentId, courseId } = req.params;

    try {
      function formatTimeReadable(seconds) {
        const sec = Math.floor(seconds % 60);
        const min = Math.floor((seconds / 60) % 60);
        const hr = Math.floor(seconds / 3600);

        let result = "";

        if (hr > 0) result += `${hr}hr `;
        if (min > 0) result += `${min}min `;
        if (sec > 0 || result === "") result += `${sec}sec`;

        return result.trim();
      }
      /* ==========================
        FETCH CORE DATA
      ========================== */

      const studentRes = await pool.query(
        `SELECT fullname, email, created_at
        FROM users2 WHERE id = $1`,
        [studentId],
      );
      const student = studentRes.rows[0];

      const courseRes = await pool.query(
        `SELECT id, title, created_at
        FROM courses WHERE id = $1`,
        [courseId],
      );
      const course = courseRes.rows[0];

      const modulesRes = await pool.query(
        `SELECT id, title
        FROM modules
        WHERE course_id = $1
        ORDER BY order_number`,
        [courseId],
      );
      const modules = modulesRes.rows;

      const lessonsRes = await pool.query(
        `SELECT l.id, l.title, l.module_id,
                ulp.completed_at
        FROM lessons l
        JOIN modules m ON l.module_id = m.id
        LEFT JOIN user_lesson_progress ulp
          ON ulp.lesson_id = l.id
          AND ulp.user_id = $1
        WHERE m.course_id = $2
        ORDER BY l.order_number`,
        [studentId, courseId],
      );
      // const lessons = lessonsRes.rows;

      const lessonTimeMap = {};

      const activityRes = await pool.query(
        `
        SELECT action, details, created_at
        FROM activities
        WHERE user_id = $1
        ORDER BY created_at ASC
        `,
        [studentId],
      );

      const lessonStart = {};

      for (const log of activityRes.rows) {
        const time = new Date(log.created_at);

        const match = log.details?.match(/\d+/);
        const lessonId = match ? Number(match[0]) : null;

        if (log.action === "Viewed Lesson" && lessonId) {
          lessonStart[lessonId] = time;
        }

        if (log.action === "Student submitted Quiz" && lessonId) {
          if (lessonStart[lessonId]) {
            const duration = (time - lessonStart[lessonId]) / 1000;

            lessonTimeMap[lessonId] = (lessonTimeMap[lessonId] || 0) + duration;

            delete lessonStart[lessonId];
          }
        }
      }
      const lessons = lessonsRes.rows.map((l) => ({
        ...l,
        timeSpent: "0sec",
      }));
      lessons.forEach((l) => {
        l.timeSpent = formatTimeReadable(lessonTimeMap[l.id] || 0);
      });

      const quizzesRes = await pool.query(
        `
    SELECT
        q.id,
        q.title AS quiz_title,
        l.title AS lesson_title,
        l.module_id,
        qs.score,
        qs.created_at AS taken_at
    FROM quizzes q
    JOIN lessons l ON q.lesson_id = l.id
    JOIN modules m ON l.module_id = m.id
    LEFT JOIN quiz_submissions qs
        ON qs.quiz_id = q.id
        AND qs.student_id = $1
    WHERE m.course_id = $2
    ORDER BY q.id
    `,
        [studentId, courseId], // ✅ CORRECT
      );

      const quizzes = quizzesRes.rows;

      const assignmentsRes = await pool.query(
        `SELECT ma.id, ma.title, ma.module_id,
                s.total, s.grade, s.ai_feedback,
                s.created_at AS submitted_at
        FROM module_assignments ma
        JOIN modules m ON ma.module_id = m.id
        LEFT JOIN assignment_submissions s
          ON s.assignment_id = ma.id
          AND s.student_id = $1
        WHERE m.course_id = $2
        ORDER BY ma.id`,
        [studentId, courseId],
      );
      const assignments = assignmentsRes.rows;

      const badgesRes = await pool.query(
        `SELECT
            ub.id,
            ub.badge_name,
            ub.badge_image,
            ub.awarded_at,
            ub.module_id,
            m.title AS module_title
        FROM user_badges ub
        JOIN modules m ON ub.module_id = m.id
        WHERE ub.user_id = $1
        AND m.course_id = $2
        ORDER BY ub.awarded_at`,
        [studentId, courseId],
      );

      const badges = badgesRes.rows;
      const totalBadges = badges.length;

      /* ==========================
        MODULE TIME CALCULATION
      ========================== */

      const moduleTimeMap = {};

      modules.forEach((module) => {
        const moduleLessons = lessons.filter((l) => l.module_id === module.id);

        const totalSeconds = moduleLessons.reduce(
          (sum, lesson) => sum + (lessonTimeMap[lesson.id] || 0),
          0,
        );

        moduleTimeMap[module.id] = {
          seconds: totalSeconds,
          formatted: formatTimeReadable(totalSeconds),
        };
      });


      const certRes = await pool.query(
        `SELECT certificate_url, certificate_code, issued_at
        FROM user_certificates
        WHERE user_id = $1
        AND course_id = $2
        LIMIT 1`,
        [studentId, courseId],
      );

      const certificate = certRes.rows[0] || null;

      const infoResult = await pool.query(
        "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
      );
      const company = infoResult.rows[0] || {};

      const COMPANY_LOGO = company.logo_url || "";

      /* ==========================
        CHECK IF STUDENT BELONGS TO A SCHOOL
      ========================== */

      const schoolRes = await pool.query(
        `SELECT s.name, s.logo_url
    FROM user_school us
    JOIN schools s ON us.school_id = s.id
    WHERE us.user_id = $1
    AND us.approved = true
    LIMIT 1`,
        [studentId],
      );

      const school = schoolRes.rows[0] || null;

      /* ==========================
        GLOBAL STATISTICS
      ========================== */

      const totalModules = modules.length;
      const totalLessons = lessons.length;
      const totalQuizzes = quizzes.length;
      const totalAssignments = assignments.length;

      const completedLessons = lessons.filter((l) => l.completed_at).length;
      const lessonPercent = totalLessons
        ? Math.round((completedLessons / totalLessons) * 100)
        : 0;

      const quizScores = quizzes
        .filter((q) => q.score !== null)
        .map((q) => q.score);
      const quizAvg = quizScores.length
        ? Math.round(quizScores.reduce((a, b) => a + b, 0) / quizScores.length)
        : 0;

      const assignmentScores = assignments
        .filter((a) => a.total !== null)
        .map((a) => a.total);

      const assignmentAvg = assignmentScores.length
        ? Math.round(
            assignmentScores.reduce((a, b) => a + b, 0) /
              assignmentScores.length,
          )
        : 0;

      /* ==========================
    SMART COURSE GRADE CALCULATION
  ========================== */

      let gradingParts = [];
      let gradingTotal = 0;

      // Always include lesson completion
      gradingParts.push(lessonPercent);
      gradingTotal += lessonPercent;

      // Always include quiz average
      gradingParts.push(quizAvg);
      gradingTotal += quizAvg;

      // Include assignments ONLY if they exist
      const hasAssignments = assignments.length > 0;

      if (hasAssignments) {
        gradingParts.push(assignmentAvg);
        gradingTotal += assignmentAvg;
      }

      let overallScore = gradingParts.length
        ? Math.round(gradingTotal / gradingParts.length)
        : 0;

      let courseGrade = "F";
      if (overallScore >= 80) courseGrade = "A";
      else if (overallScore >= 70) courseGrade = "B";
      else if (overallScore >= 60) courseGrade = "C";
      else if (overallScore >= 50) courseGrade = "D";

      /* ==========================
    LESSON COMPLETION INTERVAL CHECK
  ========================== */

      let consistencyComment = "";
      const completionDates = lessons
        .filter((l) => l.completed_at)
        .map((l) => new Date(l.completed_at))
        .sort((a, b) => a - b);

      if (completionDates.length > 1) {
        const first = completionDates[0];
        const last = completionDates[completionDates.length - 1];
        const daysDiff = Math.ceil((last - first) / (1000 * 60 * 60 * 24));

        if (daysDiff <= 7) {
          consistencyComment =
            "Excellent learning consistency. Lessons completed within a short time frame.";
        } else if (daysDiff <= 30) {
          consistencyComment = "Moderate learning pace with steady progress.";
        } else {
          consistencyComment =
            "Lessons were completed over a long interval. Improved consistency is recommended.";
        }
      }

      /* ==========================
        PROFESSIONAL COMMENT
      ========================== */

      let evaluation = "";

      if (overallScore >= 80) {
        evaluation =
          "Outstanding academic performance with strong mastery of course materials and excellent engagement.";
      } else if (overallScore >= 70) {
        evaluation =
          "Very good academic standing with consistent engagement and solid assessment performance.";
      } else if (overallScore >= 60) {
        evaluation =
          "Satisfactory performance. Greater focus on quizzes and lesson consistency is recommended.";
      } else {
        evaluation =
          "Performance is below expectations. Increased participation and assessment improvement is strongly advised.";
      }

      evaluation += `<br/><br/><strong>Consistency Analysis:</strong> ${consistencyComment}`;

      /* ==========================
        BUILD BEAUTIFUL HTML
      ========================== */

      const html = renderCourseReportHtml({
        info: company,
        student,
        courseTitle: course.title,
        modules: modules.map((m) => ({
          title: m.title,
          lessons: lessons.filter((l) => l.module_id === m.id),
          quizzes: quizzes.filter((q) => q.module_id === m.id),
          assignments: assignments.filter((a) => a.module_id === m.id),
          badges: badges.filter((b) => b.module_id === m.id),
          timeSpent: moduleTimeMap[m.id]?.formatted,
        })),
        badges,
        certificate,
      });

      /* ==========================
        GENERATE PDF
      ========================== */

      // await browser.close();
      const pdf = await generatePdf(html);

      res.setHeader(
        "Content-Disposition",
        // `attachment; filename=${course.title.replace(/\s+/g, "_")}_Detailed_Report.pdf`,
        `attachment; filename=${student.fullname.replace(/\s+/g, "_")}_${course.title.replace(/\s+/g, "_")}_Detailed_Report.pdf`,
      );
      res.setHeader("Content-Type", "application/pdf");
      res.send(pdf);
    } catch (err) {
      console.error("PDF Error:", err);
      res.status(500).send("Error generating detailed course summary");
    }
  };

  exports.downloadModuleSummary = async (req, res) => {
    const { studentId, moduleId } = req.params;

    try {
      /* ================= FETCH DATA ================= */

      const studentRes = await pool.query(
        `SELECT fullname, email FROM users2 WHERE id = $1`,
        [studentId],
      );
      const student = studentRes.rows[0];

      const moduleRes = await pool.query(
        `SELECT m.id, m.title, c.title AS course_title
        FROM modules m
        JOIN courses c ON m.course_id = c.id
        WHERE m.id = $1`,
        [moduleId],
      );
      const module = moduleRes.rows[0];

      const lessonsRes = await pool.query(
        `SELECT l.id, l.title,
                ulp.completed_at
        FROM lessons l
        LEFT JOIN user_lesson_progress ulp
          ON ulp.lesson_id = l.id
          AND ulp.user_id = $1
        WHERE l.module_id = $2
        ORDER BY l.id`,
        [studentId, moduleId],
      );
      const lessons = lessonsRes.rows;

      /* ==========================
   LESSON TIME CALCULATION
========================== */

      function formatTimeReadable(seconds) {
        const sec = Math.floor(seconds % 60);
        const min = Math.floor((seconds / 60) % 60);
        const hr = Math.floor(seconds / 3600);

        let result = "";

        if (hr > 0) result += `${hr}hr `;
        if (min > 0) result += `${min}min `;
        if (sec > 0 || result === "") result += `${sec}sec`;

        return result.trim();
      }

      const lessonTimeMap = {};

      const activityRes = await pool.query(
        `
        SELECT action, details, created_at
        FROM activities
        WHERE user_id = $1
        ORDER BY created_at ASC
        `,
        [studentId],
      );

      const lessonStart = {};

      for (const log of activityRes.rows) {
        const time = new Date(log.created_at);

        const match = log.details?.match(/\d+/);
        const lessonId = match ? Number(match[0]) : null;

        if (log.action === "Viewed Lesson" && lessonId) {
          lessonStart[lessonId] = time;
        }

        if (log.action === "Student submitted Quiz" && lessonId) {
          if (lessonStart[lessonId]) {
            const duration = (time - lessonStart[lessonId]) / 1000;

            lessonTimeMap[lessonId] = (lessonTimeMap[lessonId] || 0) + duration;

            delete lessonStart[lessonId];
          }
        }
      }

      lessons.forEach((lesson) => {
        lesson.timeSpent = formatTimeReadable(lessonTimeMap[lesson.id] || 0);
      });

      /* ==========================
        MODULE TOTAL TIME
      ========================== */

      const moduleTotalSeconds = lessons.reduce(
        (sum, lesson) => sum + (lessonTimeMap[lesson.id] || 0),
        0,
      );

      const moduleTotalTime = formatTimeReadable(moduleTotalSeconds);

      const quizzesRes = await pool.query(
        `SELECT 
            q.title AS quiz_title,
            l.title AS lesson_title,
            qs.score,
            qs.created_at AS taken_at
        FROM quizzes q
        JOIN lessons l ON q.lesson_id = l.id
        LEFT JOIN quiz_submissions qs
          ON qs.quiz_id = q.id 
          AND qs.student_id = $1
        WHERE l.module_id = $2
        ORDER BY q.id`,
        [studentId, moduleId],
      );
      const quizzes = quizzesRes.rows;

      const assignmentsRes = await pool.query(
        `SELECT ma.title,
                s.total,
                s.grade,
                s.ai_feedback,
                s.created_at AS submitted_at
        FROM module_assignments ma
        LEFT JOIN assignment_submissions s
          ON s.assignment_id = ma.id
          AND s.student_id = $1
        WHERE ma.module_id = $2
        ORDER BY ma.id`,
        [studentId, moduleId],
      );
      const assignments = assignmentsRes.rows;

      const badgesRes = await pool.query(
        `
        SELECT
            ub.id,
            ub.badge_name,
            ub.badge_image,
            ub.awarded_at
        FROM user_badges ub
        WHERE ub.user_id = $1
        AND ub.module_id = $2
        ORDER BY ub.awarded_at
        `,
        [studentId, moduleId],
      );
      const badges = badgesRes.rows;
      const totalBadges = badges.length;

      const infoResult = await pool.query(
        "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
      );
      const company = infoResult.rows[0] || {};

      const COMPANY_LOGO = company.logo_url || "";

      /* ==========================
    CHECK IF STUDENT BELONGS TO A SCHOOL
  ========================== */

      const schoolRes = await pool.query(
        `SELECT s.name, s.logo_url
    FROM user_school us
    JOIN schools s ON us.school_id = s.id
    WHERE us.user_id = $1
    AND us.approved = true
    LIMIT 1`,
        [studentId],
      );

      const school = schoolRes.rows[0] || null;

      /* ================= CALCULATIONS ================= */

      /* ================= BUILD HTML ================= */

      const html = renderModuleReportHtml({
        info: company,
        student,
        courseTitle: module.course_title,
        moduleTitle: module.title,
        lessons,
        quizzes,
        assignments,
        badges,
        timeSpent: moduleTotalTime,
      });
      const pdf = await generatePdf(html);

      res.setHeader(
        "Content-Disposition",
        `attachment; filename=${student.fullname.replace(/\s+/g, "_")}_${module.title.replace(/\s+/g, "_")}_Module_Report.pdf`,
      );
      res.setHeader("Content-Type", "application/pdf");
      res.send(pdf);
    } catch (err) {
      console.error(err);
      res.status(500).send("Error generating module summary");
    }
  };

exports.getSchoolsApi = async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        id,
        name
      FROM schools
      WHERE archived_at IS NULL
      ORDER BY name ASC
    `);

    res.json(result.rows);
  } catch (err) {
    console.error(err);

    res.status(500).json([]);
  }
};

exports.getSchoolClassrooms = async (req, res) => {
  const { schoolId } = req.params;

  try {
    const result = await pool.query(
      `
      SELECT
        id,
        name
      FROM classrooms
      WHERE school_id = $1 AND archived_at IS NULL
      ORDER BY name ASC
    `,
      [schoolId],
    );

    res.json(result.rows);
  } catch (err) {
    console.error(err);

    res.status(500).json([]);
  }
};

exports.getSchools = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }

  try {
    const schools = await getAllSchoolsWithPaymentSummary();

    res.render("admin/schools", {
      info: req.companyInfo || {},
      schools,
      currentPage: "schools",
      role: "admin", // ✅ important
    });
  } catch (err) {
    console.error("Error fetching schools:", err);
    res.status(500).send("Error loading schools");
  }
};

// GET /admin/schools/export/excel — same ExcelJS streaming pattern as
// exportStudentsExcel below, one row per school instead of per student.
exports.exportSchoolsExcel = async (req, res) => {
  try {
    const schools = await getAllSchoolsWithPaymentSummary();

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Schools");

    sheet.columns = [
      { header: "Name", key: "name", width: 28 },
      { header: "Email", key: "email", width: 30 },
      { header: "Phone", key: "phone", width: 18 },
      { header: "Address", key: "address", width: 32 },
      { header: "Last Term", key: "last_term_name", width: 22 },
      { header: "Students (Last Term)", key: "student_count", width: 16 },
      { header: "Teachers", key: "teacher_count", width: 12 },
      { header: "Classrooms", key: "classroom_count", width: 12 },
      { header: "Total Paid (Last Term)", key: "last_payment_amount", width: 20 },
    ];

    schools.forEach((s) => {
      sheet.addRow({
        ...s,
        last_term_name: s.last_term_name || "No term yet",
        last_payment_amount: Number(s.last_payment_amount || 0),
      });
    });

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader("Content-Disposition", `attachment; filename=schools.xlsx`);

    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error("exportSchoolsExcel error:", err);
    res.status(500).send("Excel export failed");
  }
};

// GET /admin/schools/export/pdf — same generatePdf(html) pattern as
// generateSchoolReceipt below, built from a standalone HTML string rather
// than the full periodic platform-report pipeline (no period/AI context
// needed for a plain on-demand list).
exports.exportSchoolsPdf = async (req, res) => {
  try {
    const schools = await getAllSchoolsWithPaymentSummary();

    const rows = schools
      .map(
        (s) => `
        <tr>
          <td>${escapeHtml(s.name)}</td>
          <td>${escapeHtml(s.email || "")}</td>
          <td>${escapeHtml(s.phone || "")}</td>
          <td>${escapeHtml(s.address || "")}</td>
          <td>${escapeHtml(s.last_term_name || "No term yet")}</td>
          <td>${s.student_count}</td>
          <td>${s.teacher_count}</td>
          <td>${s.classroom_count}</td>
          <td>${formatNaira(s.last_payment_amount)}</td>
        </tr>`,
      )
      .join("");

    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <style>
          @page { size: A4 landscape; margin: 16px; }
          body { font-family: Arial, sans-serif; color: #222; }
          h1 { font-size: 18px; margin-bottom: 4px; }
          p.generated { font-size: 11px; color: #666; margin-top: 0; }
          table { width: 100%; border-collapse: collapse; font-size: 11px; }
          th, td { border: 1px solid #ddd; padding: 6px 8px; text-align: left; }
          th { background: #f4f4f4; }
        </style>
      </head>
      <body>
        <h1>All Registered Schools</h1>
        <p class="generated">Generated ${new Date().toLocaleString()}</p>
        <table>
          <thead>
            <tr>
              <th>Name</th><th>Email</th><th>Phone</th><th>Address</th><th>Last Term</th>
              <th>Students (Last Term)</th><th>Teachers</th><th>Classrooms</th>
              <th>Total Paid (Last Term)</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </body>
      </html>
    `;

    const pdf = await generatePdf(html);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="schools.pdf"`);
    res.send(pdf);
  } catch (err) {
    console.error("exportSchoolsPdf error:", err);
    res.status(500).send("PDF export failed");
  }
};

exports.updateSchoolInfo = async (req, res) => {
  try {
    const { id, email, phone, address, class_days_touched, class_days } = req.body;
    let logo_url = null;

    // ✅ Upload new logo to Cloudinary if provided
    if (req.file) {
      const result = await cloudinary.uploader.upload(req.file.path, {
        folder: "school_logos",
      });
      logo_url = result.secure_url;

      // delete local file after upload
      if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    }

    // ✅ Build dynamic SQL update
    const fields = [];
    const values = [];
    let index = 1;

    if (email) {
      fields.push(`email = $${index++}`);
      values.push(email);
    }
    if (phone) {
      fields.push(`phone = $${index++}`);
      values.push(phone);
    }
    if (address) {
      fields.push(`address = $${index++}`);
      values.push(address);
    }
    if (logo_url) {
      fields.push(`logo_url = $${index++}`);
      values.push(logo_url);
    }
    // class_days_touched is always present when the form's checkbox
    // section was submitted — distinguishes "all days unchecked"
    // (clear it) from this field simply not being part of the request.
    if (class_days_touched) {
      const days = (Array.isArray(class_days) ? class_days : class_days ? [class_days] : [])
        .map((d) => parseInt(d, 10))
        .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
      fields.push(`class_days = $${index++}`);
      values.push(days.length ? days : null);
    }

    if (fields.length === 0)
      return res.json({ ok: false, error: "No information to update." });

    values.push(id);

    await pool.query(
      `UPDATE schools SET ${fields.join(", ")} WHERE id = $${index}`,
      values
    );

    res.json({ ok: true });
  } catch (err) {
    console.error("❌ Error updating school info:", err);
    res.json({ ok: false, error: "Failed to update school info." });
  }
};


// 📌 GET: Single School Details
exports.getSchoolDetails = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }

  try {
    const { id } = req.params;

    // Fetch school
    const schoolResult = await pool.query(
      "SELECT * FROM schools WHERE id = $1",
      [id]
    );
    const school = schoolResult.rows[0];
    if (!school) return res.status(404).send("School not found");

    // Whole-page term filter — mirrors schoolAdminController.js's
    // resolveSelectedTermId, but keyed per school in session (this admin
    // page is reused across every school, unlike the school admin's own
    // dashboard, which only ever has one). Explicit null ("All Terms")
    // is the default and an intentional, keepable state — every query
    // below treats it as "don't filter, show the live/all-time view",
    // matching this page's existing behavior before the filter existed.
    if (req.query.term_id !== undefined) {
      req.session.schoolTermFilter = req.session.schoolTermFilter || {};
      req.session.schoolTermFilter[id] = req.query.term_id ? Number(req.query.term_id) : null;
    }
    const selectedTermId = (req.session.schoolTermFilter && req.session.schoolTermFilter[id]) || null;

    // Fetch students
    // Was missing us.classroom_id (and us.is_active) entirely — the
    // school-details view's "only show unassigned students" filter and
    // the single-student assign modal's current-classroom pre-selection
    // both read student.classroom_id, so both were silently broken
    // (always undefined) with only c.name AS classroom_name here.
    //
    // When a term is selected, only students actually enrolled that term
    // show up (via student_term_enrollments), and the classroom shown is
    // that term's classroom snapshot, not wherever they sit today — same
    // pattern as schoolAdminController.getDashboard.
    const studentsResult = await pool.query(
      selectedTermId
        ? `
      SELECT u.id, u.fullname AS full_name, u.email, u.phone, u.dob, u.gender,
             u.role, u.wallet_balance, u.pin, u.avatar_url, u.avatar_seed, u.classroom_login_enabled,
             u.login_type, u.created_at,
             ste.classroom_id, us.is_active,
             c.name AS classroom_name
      FROM user_school us
      JOIN users2 u ON us.user_id = u.id
      JOIN student_term_enrollments ste ON ste.student_id = u.id AND ste.term_id = $2
      LEFT JOIN classrooms c ON ste.classroom_id = c.id
      WHERE us.school_id = $1 AND us.role_in_school = 'student' AND u.archived_at IS NULL
      `
        : `
      SELECT u.id, u.fullname AS full_name, u.email, u.phone, u.dob, u.gender,
             u.role, u.wallet_balance, u.pin, u.avatar_url, u.avatar_seed, u.classroom_login_enabled,
             u.login_type, u.created_at,
             us.classroom_id, us.is_active,
             c.name AS classroom_name
      FROM user_school us
      JOIN users2 u ON us.user_id = u.id
      LEFT JOIN classrooms c ON us.classroom_id = c.id
      WHERE us.school_id = $1 AND us.role_in_school = 'student' AND u.archived_at IS NULL
      `,
      selectedTermId ? [id, selectedTermId] : [id]
    );

    // fetch courses offered by the school
    const schoolCoursesResult = await pool.query(
      `
      SELECT c.id, c.title, c.level
      FROM school_courses sc
      JOIN courses c ON sc.course_id = c.id
      WHERE sc.school_id = $1
      ORDER BY c.title ASC
      `,
      [id]
    );

    school.courses = schoolCoursesResult.rows; // attach school courses

    // Fetch teachers — a teacher's real classroom assignment(s) live in
    // classroom_teachers (many-to-many, same as classroom_instructors
    // below), not the legacy single-value user_school.classroom_id, so
    // this mirrors the instructor query exactly rather than joining that
    // column directly.
    const teachersResult = await pool.query(
      `
      SELECT u.id, u.fullname AS full_name, u.email, u.phone, u.dob, u.gender,
             u.role, u.wallet_balance, u.created_at,
             COALESCE(string_agg(DISTINCT c.name, ', ' ORDER BY c.name), 'Not yet assigned') AS classrooms,
             COALESCE(ARRAY_AGG(DISTINCT c.id) FILTER (WHERE c.id IS NOT NULL), '{}') AS classroom_ids
      FROM user_school us
      JOIN users2 u ON us.user_id = u.id
      LEFT JOIN classroom_teachers ct ON ct.teacher_id = u.id
      LEFT JOIN classrooms c ON c.id = ct.classroom_id AND c.school_id = $1
      WHERE us.school_id = $1 AND us.role_in_school = 'teacher' AND u.archived_at IS NULL
      GROUP BY u.id, u.fullname, u.email, u.phone, u.dob, u.gender, u.role, u.wallet_balance, u.created_at
      ORDER BY u.fullname
      `,
      [id]
    );

    // Fetch instructors (restricted to this school’s classrooms)
    const instructorsResult = await pool.query(
      `
      SELECT
        u.id,
        u.fullname AS full_name,
        u.email,
        COALESCE(
          string_agg(DISTINCT c.name, ', ' ORDER BY c.name),
          'Not yet assigned'
        ) AS classrooms,
        -- This school's classroom ids the instructor is already in, for
        -- pre-checking them in the "Manage Classrooms" picker.
        COALESCE(ARRAY_AGG(DISTINCT c.id) FILTER (WHERE c.id IS NOT NULL), '{}') AS classroom_ids
      FROM users2 u
      LEFT JOIN classroom_instructors ci
        ON ci.instructor_id = u.id
      LEFT JOIN classrooms c
        ON ci.classroom_id = c.id AND c.school_id = $1   -- ✅ only restrict classrooms, not instructors
      WHERE u.role = 'instructor' AND u.archived_at IS NULL
      GROUP BY u.id, u.fullname, u.email
      ORDER BY u.fullname;

      `,
      [id]
    );

    // Fetch classrooms + counts. student_count reflects the selected
    // term's actual enrollment (student_term_enrollments) rather than
    // today's live roster when a term is selected — "how many were in
    // this class in term X" and "how many are in it right now" can
    // genuinely differ. Teacher/instructor counts stay live either way
    // (not term-scoped, same as schoolAdminController.getDashboard).
    const classroomsResult = await pool.query(
      selectedTermId
        ? `
  SELECT
    c.id,
    c.name,
    (SELECT COUNT(*) FROM student_term_enrollments ste WHERE ste.classroom_id = c.id AND ste.term_id = $2) AS student_count,
    COUNT(DISTINCT ct.teacher_id) AS teacher_count,
    COUNT(DISTINCT ci.instructor_id) AS instructor_count
  FROM classrooms c
  LEFT JOIN classroom_teachers ct ON ct.classroom_id = c.id
  LEFT JOIN classroom_instructors ci ON ci.classroom_id = c.id
  WHERE c.school_id = $1 AND c.archived_at IS NULL
  GROUP BY c.id, c.name
  ORDER BY c.created_at DESC
  `
        : `
  SELECT
    c.id,
    c.name,
    COUNT(DISTINCT CASE WHEN us.role_in_school = 'student' THEN u.id END) AS student_count,
    COUNT(DISTINCT ct.teacher_id) AS teacher_count,
    COUNT(DISTINCT ci.instructor_id) AS instructor_count
  FROM classrooms c
  LEFT JOIN user_school us ON c.id = us.classroom_id
  LEFT JOIN users2 u ON us.user_id = u.id
  LEFT JOIN classroom_teachers ct ON ct.classroom_id = c.id
  LEFT JOIN classroom_instructors ci ON ci.classroom_id = c.id
  WHERE c.school_id = $1 AND c.archived_at IS NULL
  GROUP BY c.id, c.name
  ORDER BY c.created_at DESC
  `,
      selectedTermId ? [id, selectedTermId] : [id]
    );

    // Students never enrolled in ANY term at this school at all (no
    // student_term_enrollments row, regardless of term) — these won't
    // show up in any term-filtered view, term-scoped report, or
    // classroom analytics no matter which term is selected, until
    // someone runs them through "assign to term" at least once.
    const unassignedStudentsResult = await pool.query(
      `SELECT u.id, u.fullname AS full_name, u.email, us.classroom_id, c.name AS classroom_name
       FROM user_school us
       JOIN users2 u ON u.id = us.user_id
       LEFT JOIN classrooms c ON c.id = us.classroom_id
       WHERE us.school_id = $1 AND us.role_in_school = 'student' AND us.is_active = true
         AND u.archived_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM student_term_enrollments ste
           WHERE ste.student_id = u.id AND ste.school_id = $1
         )
       ORDER BY u.fullname`,
      [id]
    );

    // Classrooms that have never appeared in ANY term's enrollment
    // snapshot — a real, if less common, data gap: a classroom created
    // and even populated via live user_school.classroom_id, but never
    // actually linked to a term through the assignment flow.
    const unassignedClassroomsResult = await pool.query(
      `SELECT c.id, c.name
       FROM classrooms c
       WHERE c.school_id = $1 AND c.archived_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM student_term_enrollments ste WHERE ste.classroom_id = c.id
         )
       ORDER BY c.name`,
      [id]
    );
    const unassignedClassroomIds = new Set(unassignedClassroomsResult.rows.map((r) => r.id));
    classroomsResult.rows.forEach((c) => {
      c.flagged = unassignedClassroomIds.has(c.id);
    });

    // Fetch terms with students. Filtered to non-archived terms — this
    // list also drives the "ensure every term has a quote" loop below, so
    // an archived term correctly never gets a fresh quote auto-created
    // for it (it's just not in this list at all).
    const termsResult = await pool.query(`
      SELECT
        t.id AS term_id,
        t.name AS term_name,
        t.start_date,
        t.end_date,
        t.is_ended,
        t.ended_at,
        t.report_generation_status,
        t.report_generation_total,
        t.report_generation_completed,
        t.report_generation_ready_names,
        COUNT(ts.student_id) AS student_count
      FROM academic_terms t
      LEFT JOIN student_term_enrollments ts ON ts.term_id = t.id
      WHERE t.school_id = $1 AND t.archived_at IS NULL
      GROUP BY t.id
      ORDER BY t.created_at DESC
    `, [id]);

    // school.terms = termsResult.rows;

    const today = new Date();

    school.terms = termsResult.rows.map(term => {
      const start = new Date(term.start_date);
      const end = new Date(term.end_date);

      let status = "past"; // default
      let label = "🔴 Past";

      if (today < start) {
        status = "upcoming";
        label = "🟡 Not yet resumed";
      } else if (today >= start && today <= end) {
        status = "active";
        label = "🟢 Active";
      }

      return {
        ...term,
        status,
        statusLabel: label
      };
    });

    const quotesResult = await pool.query(
      `SELECT
        q.*,
        t.name AS term_name,
        pp.name AS plan_name
      FROM quotes q
      JOIN academic_terms t ON q.term_id = t.id
      LEFT JOIN pricing_plans pp ON pp.id = q.plan_id
      WHERE q.school_id = $1 AND q.archived_at IS NULL
      ORDER BY q.created_at DESC`,
      [id]
    );

    const quotes = quotesResult.rows;

    // ✅ Ensure every (non-archived) term has a (non-archived) quote —
    // school.terms above already excludes archived terms, so this loop
    // naturally never creates one for an archived term.
    for (const term of school.terms) {
      const existingQuote = quotes.find(q => q.term_id === term.term_id);

      if (!existingQuote) {
        await pool.query(
          `INSERT INTO quotes
          (school_id, term_id, price_per_student, total_students, total_amount, status)
          VALUES ($1, $2, $3, $4, $5, 'unpaid')`,
          [id, term.term_id, 0, 0, 0],
        );
      }
    }

    // 🔁 Re-fetch updated quotes
    const updatedQuotesResult = await pool.query(
      `SELECT
        q.*,
        t.name AS term_name,
        pp.name AS plan_name
      FROM quotes q
      JOIN academic_terms t ON q.term_id = t.id
      LEFT JOIN pricing_plans pp ON pp.id = q.plan_id
      WHERE q.school_id = $1 AND q.archived_at IS NULL`,
      [id]
    );

    const updatedQuotes = updatedQuotesResult.rows;

    // Live total (tuition + add-ons − discount) per quote, via the same
    // shared calculator used everywhere else this is computed (see
    // services/quoteCalcService.js) — addon_plan_ids is exposed too, so
    // the Edit Term modal can pre-check the right boxes.
    const calcsByQuoteId = {};
    await Promise.all(
      updatedQuotes.map(async (q) => {
        calcsByQuoteId[q.id] = await calculateQuoteTotal(q.id);
      })
    );

    school.terms = school.terms.map((term) => {
      const quote = updatedQuotes.find((q) => q.term_id === term.term_id);
      const calc = quote ? calcsByQuoteId[quote.id] : null;

      return {
        ...term,
        // The raw COUNT(ts.student_id) from termsResult above doesn't
        // know about exempt_from_billing — overridden here with the
        // same billed count calc.totalAmount already reflects, so the
        // "Students" pill and the invoice total never disagree.
        student_count: calc ? calc.totalStudents : term.student_count,
        quote: quote
          ? {
              ...quote,
              total_amount: calc ? calc.totalAmount : quote.total_amount,
              subtotal: calc?.subtotal ?? null,
              addon_names: calc ? calc.addons.map((a) => a.plan_name).filter(Boolean) : [],
              addon_labels: calc ? calc.addons.map((a) => a.label).filter(Boolean) : [],
              addon_plan_ids: calc ? calc.addons.map((a) => a.plan_id) : [],
              addon_quantities: calc ? Object.fromEntries(calc.addons.filter((a) => a.quantity != null).map((a) => [a.plan_id, a.quantity])) : {},
              discount_amount: calc?.discountAmount ?? 0,
            }
          : null,
      };
    });

    const totalsResult = await pool.query(
      `
  SELECT
    COUNT(DISTINCT CASE WHEN us.role_in_school = 'student' THEN u.id END) AS total_students,
    COUNT(DISTINCT CASE WHEN us.role_in_school = 'teacher' THEN u.id END) AS total_teachers,
    (
      SELECT COUNT(*) 
      FROM users2 u2
      WHERE u2.role = 'instructor'
    ) AS total_instructors
  FROM user_school us
  JOIN users2 u ON us.user_id = u.id
  WHERE us.school_id = $1
  `,
      [id]
    );

    // Attach
    school.students = studentsResult.rows;
    school.teachers = teachersResult.rows;
    school.instructors = instructorsResult.rows;
    school.classrooms = classroomsResult.rows;
    school.totals = totalsResult.rows[0];
    // Keep the headline count in sync with the (possibly term-scoped)
    // list actually shown below, rather than a separate always-live
    // query that would silently disagree with it once a term is
    // selected.
    school.totals.total_students = studentsResult.rows.length;

    const schoolPlansResult = await pool.query(
      "SELECT id, name, price_amount, is_addon, is_quantity_based, free_quantity, price_per_extra_unit FROM pricing_plans WHERE segment = 'school' AND is_active = true ORDER BY sort_order ASC, name ASC"
    );

    // Class Reports oversight — narrative write-ups from BOTH Instructors
    // and (where this school has opted in — school.teacher_class_reports_enabled,
    // toggled via toggleTeacherClassReports below) Teachers. instructor_id
    // is classroom_reports' generic "author" column, so this one query
    // covers both without a UNION.
    const classroomReportsResult = await pool.query(
      `SELECT cr.id, cr.title, cr.content, cr.report_date, cr.created_at,
              c.name AS classroom_name, t.name AS term_name,
              u.fullname AS author_name
       FROM classroom_reports cr
       JOIN classrooms c ON c.id = cr.classroom_id
       JOIN users2 u ON u.id = cr.instructor_id
       LEFT JOIN academic_terms t ON t.id = cr.term_id
       WHERE cr.school_id = $1
       ORDER BY cr.report_date DESC, cr.created_at DESC`,
      [id]
    );

    const classroomFinalReportsResult = await pool.query(
      `SELECT fr.id, fr.classroom_id, fr.term_id, fr.summary_html, fr.challenges_html,
              fr.suggestions_html, fr.final_comments_html, fr.updated_at,
              c.name AS classroom_name, t.name AS term_name
       FROM classroom_final_reports fr
       JOIN classrooms c ON c.id = fr.classroom_id
       LEFT JOIN academic_terms t ON t.id = fr.term_id
       WHERE fr.school_id = $1
       ORDER BY fr.updated_at DESC`,
      [id]
    );

    res.render("admin/school-details", {
      info: req.companyInfo || {},
      school,
      quotes: quotesResult.rows,
      schoolPlans: schoolPlansResult.rows.filter((p) => !p.is_addon),
      schoolAddonPlans: schoolPlansResult.rows.filter((p) => p.is_addon),
      classroomReports: classroomReportsResult.rows,
      classroomFinalReports: classroomFinalReportsResult.rows,
      currentPage: "schools",
      role: "admin",
      // Set when redirected here right after assigning students to a
      // term (see assignStudentsToTerm) — lets the Classroom tab's term
      // selector default to that same term instead of independently
      // guessing "whichever term's dates cover today," which is a
      // different thing whenever an admin deliberately assigns students
      // to a term that isn't the current one (backfilling a past term,
      // preparing an upcoming one, etc.). Without this, a student just
      // assigned to term X could look "not assigned for this term" on
      // the Classroom tab simply because it defaulted to term Y.
      preferredTermId: req.query.assigned_term_id
        ? parseInt(req.query.assigned_term_id, 10)
        : null,
      selectedTermId,
      unassignedStudents: unassignedStudentsResult.rows,
      unassignedClassrooms: unassignedClassroomsResult.rows,
    });
  } catch (err) {
    console.error("Error fetching school details:", err);
    res.status(500).send("Error loading school details");
  }
};

// Platform-admin-controlled per-school opt-in: whether this school's
// Teacher accounts may write narrative Class Reports — a feature
// Instructors always have, but Teachers only get where an admin has
// explicitly turned it on for their school (see
// controllers/teacherController.js's getClassReportsSection/
// createClassReport, both of which re-check this same column).
exports.toggleTeacherClassReports = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  const { id } = req.params;
  try {
    await pool.query(
      `UPDATE schools SET teacher_class_reports_enabled = NOT COALESCE(teacher_class_reports_enabled, false) WHERE id = $1`,
      [id]
    );
    res.redirect(`/admin/schools/${id}`);
  } catch (err) {
    console.error("toggleTeacherClassReports error:", err);
    res.status(500).send("Error updating setting");
  }
};

  exports.downloadSchoolProgressReport = async (req, res) => {
    const { schoolId } = req.params;

    try {
      // --- 1. Get school info
      const schoolRes = await pool.query(
        `SELECT id, name, address, email, phone, created_at 
        FROM schools WHERE id = $1`,
        [schoolId]
      );
      const school = schoolRes.rows[0];
      if (!school) return res.status(404).send("School not found");

      // --- 2. Get classrooms
      const classRes = await pool.query(
        `SELECT id, name FROM classrooms WHERE school_id = $1 ORDER BY name`,
        [schoolId]
      );
      const classrooms = classRes.rows;

      // --- 3. Get students
      const studentRes = await pool.query(
        `SELECT 
            u.id, 
            u.fullname AS full_name, 
            u.email, 
            c.name AS classroom_name
        FROM user_school us
        JOIN users2 u ON us.user_id = u.id
        LEFT JOIN classrooms c ON us.classroom_id = c.id
        WHERE us.role_in_school = 'student'
          AND us.school_id = $1
          AND u.archived_at IS NULL
        ORDER BY c.name, u.fullname`,
        [schoolId]
      );
      const students = studentRes.rows;

      // --- 4. Get teachers
      const teacherRes = await pool.query(
        `SELECT
            u.id,
            u.fullname AS full_name,
            u.email
        FROM user_school us
        JOIN users2 u ON us.user_id = u.id
        WHERE us.role_in_school = 'teacher'
          AND us.school_id = $1
          AND u.archived_at IS NULL
        ORDER BY u.fullname`,
        [schoolId]
      );
      const teachers = teacherRes.rows;

      // --- 5. Get progress data
  const progressRes = await pool.query(`
    SELECT 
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
      ON ulp.user_id = us.user_id 
      AND ulp.lesson_id = l.id 
      AND ulp.completed_at IS NOT NULL
    WHERE us.role_in_school = 'student'
    GROUP BY us.user_id
  `);



      const progressMap = Object.fromEntries(
        progressRes.rows.map((p) => [p.user_id, p])
      );

      const quizRes = await pool.query(
        `SELECT student_id, AVG(score) AS avg_quiz
        FROM quiz_submissions
        GROUP BY student_id`
      );
      const quizMap = Object.fromEntries(
        quizRes.rows.map((q) => [q.student_id, Math.round(q.avg_quiz)])
      );

      const assignmentRes = await pool.query(
        `SELECT student_id, AVG(total) AS avg_assignment
        FROM assignment_submissions
        GROUP BY student_id`
      );
      const assignmentMap = Object.fromEntries(
        assignmentRes.rows.map((a) => [
          a.student_id,
          Math.round(a.avg_assignment),
        ])
      );

      // --- 6. Build School Summary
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
            <tr><th>Date Created</th><td>${new Date(
              school.created_at
            ).toLocaleDateString()}</td></tr>
          </table>
        </div>
      `;

      // --- 7. Teacher List
      const teachersHTML = `
        <div class="teachers">
          <h2>👨‍🏫 Teachers</h2>
          ${
            teachers.length
              ? `
            <table>
              <thead><tr><th>Name</th><th>Email</th></tr></thead>
              <tbody>
                ${teachers
                  .map(
                    (t) => `<tr><td>${t.full_name}</td><td>${t.email}</td></tr>`
                  )
                  .join("")}
              </tbody>
            </table>`
              : "<p><em>No teachers registered.</em></p>"
          }
        </div>
      `;

      // --- 8. Class & Student Progress Section
      const classesHTML = classrooms
        .map((cls) => {
          const classStudents = students.filter(
            (s) => s.classroom_name === cls.name
          );

          if (classStudents.length === 0)
            return `<div class="class-block"><h2>${cls.name}</h2><p><em>No students enrolled.</em></p></div>`;

          return `
            <div class="class-block">
              <h2>📘 ${cls.name}</h2>
              <table>
                <thead>
                  <tr>
                    <th>Student Name</th>
                    <th>Email</th>
                    <th>Lessons Completed</th>
                    <th>Quiz Avg</th>
                    <th>Assignment Avg</th>
                    <th>Progress %</th>
                  </tr>
                </thead>
                <tbody>
                  ${classStudents
                    .map((stu) => {
                      const prog = progressMap[stu.id] || {
                        total_lessons: 0,
                        completed_lessons: 0,
                      };
                      const percent =
                        prog.total_lessons > 0
                          ? Math.round(
                              (prog.completed_lessons / prog.total_lessons) * 100
                            )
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

      // --- 9. Combine all HTML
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

      // --- 10. Puppeteer PDF generation
      // const browser = await puppeteer.launch({
      //   headless: true,
      //   args: ["--no-sandbox", "--disable-setuid-sandbox"],
      // });
      // const page = await browser.newPage();
      // await page.setContent(html, { waitUntil: "networkidle0" });
      // const pdf = await page.pdf({
      //   format: "A4",
      //   printBackground: true,
      //   margin: { top: "1cm", bottom: "1cm", left: "1cm", right: "1cm" },
      // });
      // await browser.close();

      const pdf = await generatePdf(html);

      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename=${school.name.replace(
          /\s+/g,
          "_"
        )}_Summary_Report.pdf`
      );
      res.send(pdf);
    } catch (err) {
      console.error("Error generating report:", err);
      res.status(500).send("Error generating report PDF");
    }
  };

// Lets a platform admin temporarily manage a school exactly as its own
// school_admin would — one account, no second login — without the
// account's own `role` ever changing. Stored as a plain session flag
// (req.session.actingAsSchoolId), read by middlewares/auth.js's
// requireSchoolAdmin, which is what every /school-admin/* route is
// gated by. The admin's own /admin/* access is completely unaffected
// (their role is still "admin"), so "exiting" this mode is just a link
// back into the normal admin dashboard, same as any other admin page.
exports.actAsSchoolAdmin = async (req, res) => {
  const { id } = req.params;
  try {
    const schoolCheck = await pool.query("SELECT id FROM schools WHERE id = $1", [id]);
    if (!schoolCheck.rowCount) {
      return res.status(404).send("School not found");
    }
    req.session.actingAsSchoolId = schoolCheck.rows[0].id;
    res.redirect("/school-admin/dashboard");
  } catch (err) {
    console.error("❌ actAsSchoolAdmin error:", err.message);
    res.status(500).send("Server error");
  }
};

exports.stopActingAsSchoolAdmin = (req, res) => {
  req.session.actingAsSchoolId = null;
  res.redirect("/admin/dashboard");
};

// 📄 Download Student Login Cards (PDF with Logo)
exports.downloadStudentLoginCards = async (req, res) => {
  const { schoolId } = req.params;
  // Optional ?term_id=X — scopes the cards to students enrolled in that
  // term instead of every student ever added to the school. Either way,
  // inactive/graduated students (us.is_active = false) are excluded —
  // they shouldn't get login cards printed regardless of term.
  const termId = req.query.term_id ? parseInt(req.query.term_id, 10) : null;
  try {
    // 1️⃣ Fetch school info
    const schoolRes = await pool.query(
      `SELECT id, name, logo_url, email FROM schools WHERE id = $1`,
      [schoolId]
    );
    const school = schoolRes.rows[0];
    if (!school) return res.status(404).send("School not found");

    // 2️⃣ Fetch students
    const studentRes = termId
      ? await pool.query(
          `SELECT
            u.fullname AS full_name,
            u.email, u.pin, u.avatar_url, u.avatar_seed,
            c.name AS classroom_name
          FROM student_term_enrollments ste
          JOIN user_school us ON us.user_id = ste.student_id AND us.school_id = ste.school_id
          JOIN users2 u ON u.id = ste.student_id
          LEFT JOIN classrooms c ON us.classroom_id = c.id
          WHERE ste.term_id = $1 AND us.school_id = $2
            AND us.role_in_school = 'student' AND us.is_active = true
            AND u.archived_at IS NULL
          ORDER BY c.name, u.fullname`,
          [termId, schoolId]
        )
      : await pool.query(
          `SELECT
            u.fullname AS full_name,
            u.email, u.pin, u.avatar_url, u.avatar_seed,
            c.name AS classroom_name
          FROM user_school us
          JOIN users2 u ON us.user_id = u.id
          LEFT JOIN classrooms c ON us.classroom_id = c.id
          WHERE us.school_id = $1 AND us.role_in_school = 'student' AND us.is_active = true
            AND u.archived_at IS NULL
          ORDER BY c.name, u.fullname`,
          [schoolId]
        );
    const students = studentRes.rows;

    // 3️⃣ Build the HTML
    const html = `
      <html>
      <head>
        <style>
          body {
            font-family: 'Arial', sans-serif;
            padding: 30px;
            color: #2c3e50;
          }
          h1 {
            text-align: center;
            color: #2c3e50;
            margin-bottom: 25px;
          }
          .cards-container {
            display: flex;
            flex-wrap: wrap;
            gap: 18px;
            justify-content: center;
          }
          .card {
            border: 2px solid #c8b209ff;
            border-radius: 12px;
            padding: 14px;
            width: 300px;
            height: 270px;
            display: flex;
            flex-direction: column;
            justify-content: space-between;
            background: #f9f9f9;
            box-shadow: 0 3px 8px rgba(0,0,0,0.1);
            text-align: center;
            page-break-inside: avoid;
          }
          .card img {
            width: 50px;
            height: 50px;
            border-radius: 50%;
            object-fit: cover;
            margin-bottom: 6px;
          }
          .card h2 {
            font-size: 1.05em;
            color: #007bff;
            margin: 4px 0;
          }
          .card p {
            margin: 3px 0;
            font-size: 0.88em;
            color: #333;
          }
          .card .footer {
            font-size: 0.78em;
            color: #555;
            text-align: center;
            margin-top: 6px;
            border-top: 1px solid #ccc;
            padding-top: 4px;
          }
          .login-link {
            display: inline-block;
            margin-top: 3px;
            color: #007bff;
            font-weight: bold;
            text-decoration: none;
          }
          @media print {
            body { padding: 0; }
            .card { page-break-inside: avoid; }
          }
        </style>
      </head>
      <body>
        <h1>🎓 ${school.name} — Student Login Cards</h1>
        <div class="cards-container">
          ${students.map(s => `
            <div class="card">
              <div>
                ${
                  school.logo_url
                    ? `<img src="${school.logo_url}" alt="Logo" />`
                    : `<img src="https://via.placeholder.com/50x50.png?text=Logo" alt="Logo" />`
                }
                <h2>${s.full_name}</h2>
                <p><strong>Class:</strong> ${s.classroom_name || "—"}</p>
                <p><strong>Email:</strong> ${s.email}</p>
                <p style="font-size: 0.85em; color: #07af2b;">
                  Login with your PIN by selecting your school and class
                </p>
                <p><strong>PIN:</strong> ${s.pin || "N/A"}</p>
                <p><a class="login-link" href="https://acad.jkthub.com/admin/login">acad.jkthub.com/admin/login</a></p>
              </div>
              <div class="footer">
                <em>Keep this card safe ✨</em>
              </div>
            </div>
          `).join("")}
        </div>
      </body>
      </html>
    `;

    // 4️⃣ Generate PDF using Puppeteer
    // const browser = await puppeteer.launch({
    //   headless: true,
    //   args: ["--no-sandbox", "--disable-setuid-sandbox"],
    // });
    // const page = await browser.newPage();
    // await page.setContent(html, { waitUntil: "networkidle0" });
    // const pdf = await page.pdf({
    //   format: "A4",
    //   printBackground: true,
    //   margin: { top: "1cm", bottom: "1cm", left: "1cm", right: "1cm" },
    // });
    // await browser.close();

    const pdf = await generatePdf(html);

    // 5️⃣ Send file
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename=${school.name.replace(/\s+/g, "_")}_Login_Cards.pdf`
    );
    res.send(pdf);
  } catch (err) {
    console.error("Error generating login cards PDF:", err);
    res.status(500).send("Error generating student login cards PDF");
  }
};

exports.exportStudentsExcel = async (req, res) => {
  try {
    const { id } = req.params; // school id

    const { rows: students } = await pool.query(
      `
      SELECT 
        u.fullname AS full_name,
        u.email,
        u.phone,
        u.gender,
        u.dob,
        u.pin,
        c.name AS classroom
      FROM user_school us
      JOIN users2 u ON us.user_id = u.id
      LEFT JOIN classrooms c ON us.classroom_id = c.id
      WHERE us.school_id = $1 AND us.role_in_school = 'student' AND u.archived_at IS NULL
      ORDER BY u.fullname ASC
    `,
      [id],
    );

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Students");

    sheet.columns = [
      { header: "Full Name", key: "full_name", width: 25 },
      { header: "Email", key: "email", width: 30 },
      { header: "Gender", key: "gender", width: 15 },
      { header: "Classroom", key: "classroom", width: 20 },
      { header: "PIN", key: "pin", width: 15 },
    ];

    students.forEach((s) => {
      sheet.addRow({
        ...s,
        dob: s.dob ? new Date(s.dob).toLocaleDateString() : "",
      });
    });

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader("Content-Disposition", `attachment; filename=students.xlsx`);

    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error(err);
    res.status(500).send("Excel export failed");
  }
};

exports.createClassroom = async (req, res) => {
  try {
    const { school_id, name, teacher_id } = req.body;

    const user = req.session?.user; // safer access

    if (!user) {
      return res.status(401).json({
        success: false,
        message: "Not authenticated: session missing",
      });
    }

    let schoolId;

    if (user.role === "admin") {
      schoolId = school_id;
    } else {
      schoolId = user.school_id;
    }

    if (!schoolId || !name) {
      return res.status(400).json({
        success: false,
        message: "Missing required fields: school_id or name",
      });
    }

    const result = await pool.query(
      `INSERT INTO classrooms (school_id, name) 
       VALUES ($1, $2) 
       RETURNING id, school_id`,
      [schoolId, name]
    );

    const classroomId = result.rows[0].id;

    let teacherCount = 0;
    if (teacher_id) {
      const teacherIds = Array.isArray(teacher_id) ? teacher_id : [teacher_id];
      teacherCount = teacherIds.length;

      for (const tid of teacherIds) {
        await pool.query(
          `INSERT INTO classroom_teachers (classroom_id, teacher_id)
           VALUES ($1, $2)
           ON CONFLICT (classroom_id, teacher_id) DO NOTHING`,
          [classroomId, tid]
        );
      }
    }

    return res.json({
      success: true,
      classroom: {
        id: classroomId,
        name,
        school_id: schoolId,
        teacher_count: teacherCount,
        student_count: 0,
        instructor_count: 0,
      },
    });

  } catch (err) {
    console.error("Error creating classroom:", err);
    return res.status(500).json({
      success: false,
      message: "Server error while creating classroom",
    });
  }
};

// ✅ UPDATE CLASSROOM
exports.updateClassroom = async (req, res) => {
  try {
    const { id } = req.params;
    const { name, teacher_ids } = req.body;

    if (!id || !name) {
      return res
        .status(400)
        .json({ success: false, message: "Missing classroom ID or name" });
    }

    // Update classroom name
    await pool.query(`UPDATE classrooms SET name = $1 WHERE id = $2`, [
      name,
      id,
    ]);

    // Reassign teachers if provided
    if (teacher_ids) {
      const teacherIds = Array.isArray(teacher_ids)
        ? teacher_ids
        : [teacher_ids];

      // Remove old assignments
      await pool.query(
        `DELETE FROM classroom_teachers WHERE classroom_id = $1`,
        [id]
      );

      // Add new ones
      for (const tid of teacherIds) {
        await pool.query(
          `INSERT INTO classroom_teachers (classroom_id, teacher_id) VALUES ($1, $2)`,
          [id, parseInt(tid)]
        );
      }
    }

    return res.json({
      success: true,
      message: "Classroom updated successfully",
    });
  } catch (err) {
    console.error("Error updating classroom:", err);
    return res
      .status(500)
      .json({
        success: false,
        message: "Server error while updating classroom",
      });
  }
};

// Archives the classroom instead of an immediate, cascading delete — see
// services/archiveService.js. classroom_teachers/classroom_instructors
// are left untouched (both real ON DELETE CASCADE FKs to classrooms,
// so the old manual pre-deletes here were redundant even for a real
// delete — and archiving must never touch them anyway, so a restore
// brings the classroom back with its assignments intact). Permanent
// deletion is a separate, later, admin-only action from /admin/archive.
exports.deleteClassroom = async (req, res) => {
  try {
    const { id } = req.params;

    const item = await archiveService.archive("classroom", id, req.session?.user?.id);
    if (!item) {
      return res.status(404).json({ success: false, message: "Classroom not found or already archived." });
    }

    return res.json({
      success: true,
      message: "Classroom archived successfully",
    });
  } catch (err) {
    console.error("Error deleting classroom:", err);
    return res
      .status(500)
      .json({
        success: false,
        message: "Server error while deleting classroom",
      });
  }
};

// 📌 GET: Students in a classroom (AJAX)
// exports.getClassroomStudents = async (req, res) => {
//   try {
//     const { id } = req.params; // classroom_id

//     const studentsResult = await pool.query(
//       `SELECT u.id, u.fullname, u.email, u.phone, u.gender, u.dob, u.created_at
//        FROM user_school us
//        JOIN users2 u ON us.user_id = u.id
//        WHERE us.classroom_id = $1 AND us.role_in_school = 'student'
//        ORDER BY u.fullname ASC`,
//       [id]
//     );

//     res.json(studentsResult.rows);
//   } catch (err) {
//     console.error("Error fetching classroom students:", err);
//     res.status(500).json({ error: "Error loading classroom students" });
//   }
// };

exports.getClassroomStudents = async (req, res) => {
  try {

    // supports both :id and :classroomId
    const classroomId =
      req.params.classroomId || req.params.id;

    // Optional ?term_id= — scopes the roster to that term's actual
    // enrollment (student_term_enrollments), matching the classroom
    // list's own term-scoped student_count, instead of the live,
    // all-time user_school.classroom_id roster below (every student
    // ever assigned to this classroom, regardless of term — which is
    // what made this modal show far more names than the term-scoped
    // count badge above it). Callers with no term context at all
    // (e.g. the classroom-login kiosk picker in login.ejs) simply don't
    // pass it and keep getting the original live roster.
    const termId = req.query.term_id ? parseInt(req.query.term_id, 10) : null;

    const studentsResult = await pool.query(
      termId
        ? `
      SELECT
        u.id,
        u.fullname,
        u.email,
        u.phone,
        u.gender,
        u.dob,
        u.created_at,
        u.avatar_url,
        u.avatar_seed,
        u.pin,
        u.classroom_login_enabled
      FROM student_term_enrollments ste
      JOIN users2 u ON u.id = ste.student_id
      WHERE ste.classroom_id = $1
        AND ste.term_id = $2
        AND u.archived_at IS NULL
      ORDER BY u.fullname ASC
      `
        : `
      SELECT
        u.id,
        u.fullname,
        u.email,
        u.phone,
        u.gender,
        u.dob,
        u.created_at,
        u.avatar_url,
        u.avatar_seed,
        u.pin,
        u.classroom_login_enabled
      FROM user_school us
      JOIN users2 u
        ON us.user_id = u.id
      WHERE us.classroom_id = $1
      AND u.role = 'student'
      AND u.archived_at IS NULL
      ORDER BY u.fullname ASC
      `,
      termId ? [classroomId, termId] : [classroomId]
    );

    res.json(studentsResult.rows);

  } catch (err) {

    console.error("Error fetching classroom students:", err);

    res.status(500).json({
      error: "Error loading classroom students"
    });

  }
};

exports.assignCoursesToClassroom = async (req, res) => {
  try {
    const { id } = req.params; // classroom_id
    const { course_ids } = req.body; // array of selected course IDs

    if (!course_ids || course_ids.length === 0) {
      return res
        .status(400)
        .json({ success: false, message: "No courses selected" });
    }

    // Clear old assignments
    await pool.query("DELETE FROM classroom_courses WHERE classroom_id = $1", [
      id,
    ]);

    // Insert new ones
    const values = course_ids.map((cid) => `(${id}, ${cid})`).join(",");
    await pool.query(
      `INSERT INTO classroom_courses (classroom_id, course_id) VALUES ${values}`
    );

    res.json({
      success: true,
      message: "Courses assigned to classroom successfully",
    });
  } catch (err) {
    console.error("Error assigning courses to classroom:", err);
    res.status(500).json({
      success: false,
      message: "Server error while assigning courses",
    });
  }
};

exports.getClassroomCourses = async (req, res) => {
  try {
    const { id } = req.params; // classroom_id

    const result = await pool.query(
      `
      SELECT c.id, c.title, c.level
      FROM classroom_courses cc
      JOIN courses c ON cc.course_id = c.id
      WHERE cc.classroom_id = $1
      ORDER BY c.title ASC
      `,
      [id]
    );

    res.json(result.rows);
  } catch (err) {
    console.error("Error fetching classroom courses:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

exports.addPayment = async (req, res) => {
  try {
    const { quote_id, amount, school_id } = req.body;

    const amountValue = parseFloat(amount) || 0;

    // 1. Insert payment
    await pool.query(
      `INSERT INTO school_payments (school_id, quote_id, amount)
       VALUES ($1, $2, $3)`,
      [school_id, quote_id, amountValue],
    );

    // 2/3/4. Recompute the quote's total against the CURRENT billed
    // student count (not quotes.total_amount, which can go stale —
    // e.g. a student later marked exempt_from_billing or removed from
    // the term after the quote was first priced). Comparing a new
    // payment against a stale, too-high total could leave a bill
    // that's actually now fully paid stuck showing "Part Payment"
    // forever, since nothing else ever re-derives status afterward.
    // recalcAndPersistQuoteTotal also persists total_students/
    // total_amount/balance and returns totalPaid freshly summed from
    // school_payments, which already includes the row just inserted.
    const calc = await recalcAndPersistQuoteTotal(quote_id);
    const totalPaid = calc.totalPaid;
    const totalAmount = calc.totalAmount;

    let status = "unpaid";
    if (totalPaid <= 0) {
      status = "unpaid";
    } else if (totalPaid < totalAmount) {
      status = "partial";
    } else if (totalPaid >= totalAmount) {
      status = "paid";
    }

    await pool.query(`UPDATE quotes SET status = $1 WHERE id = $2`, [status, quote_id]);

    res.redirect("/admin/quotes");
  } catch (err) {
    console.error(err);
    res.status(500).send("Error adding payment");
  }
};

exports.getQuotes = async (req, res) => {
    if (!req.session.user || req.session.user.role !== "admin") {
      return redirectToLogin(req, res);
    }
  try {

    const result = await pool.query(`
     SELECT
      q.id,
      q.school_id,
      s.name AS school_name,
      t.name AS term_name,
      q.price_per_student,

      COALESCE(st.total_students, 0) AS total_students,

      (COALESCE(st.total_students, 0) * COALESCE(q.price_per_student, 0) + COALESCE(qa.addon_total, 0)) AS total_amount,

      COALESCE(p.total_paid, 0) AS total_paid,

      (COALESCE(st.total_students, 0) * COALESCE(q.price_per_student, 0) + COALESCE(qa.addon_total, 0))
        - COALESCE(p.total_paid, 0) AS balance,

     CASE
      -- FULLY PAID
      WHEN COALESCE(p.total_paid, 0) >=
          (COALESCE(st.total_students, 0) * COALESCE(q.price_per_student, 0) + COALESCE(qa.addon_total, 0))
        THEN 'paid'

      -- OVERDUE (IMPORTANT FIX 🔥)
      WHEN COALESCE(p.total_paid, 0) <
          (COALESCE(st.total_students, 0) * COALESCE(q.price_per_student, 0) + COALESCE(qa.addon_total, 0))
          AND t.end_date < CURRENT_DATE
        THEN 'overdue'

      -- PARTIAL (ONLY IF TERM STILL ONGOING)
      WHEN COALESCE(p.total_paid, 0) > 0
          AND t.end_date >= CURRENT_DATE
        THEN 'partial'

      -- UPCOMING
      WHEN t.start_date > CURRENT_DATE
        THEN 'upcoming'

      -- ONGOING BUT NO PAYMENT
      WHEN t.start_date <= CURRENT_DATE
          AND t.end_date >= CURRENT_DATE
          AND COALESCE(p.total_paid, 0) = 0
        THEN 'pending'

      ELSE 'unpaid'
    END AS status

    FROM quotes q
    JOIN schools s ON q.school_id = s.id
    JOIN academic_terms t ON q.term_id = t.id

    -- ✅ students counted separately (exempt_from_billing excluded — see
    -- services/quoteCalcService.js, which this mirrors; this list page
    -- has its own independent recompute rather than using that shared
    -- service, so the filter has to be repeated here too)
    LEFT JOIN (
      SELECT term_id, COUNT(*) AS total_students
      FROM student_term_enrollments
      WHERE exempt_from_billing IS NOT TRUE
      GROUP BY term_id
    ) st ON st.term_id = q.term_id

    -- ✅ payments summed separately
    LEFT JOIN (
      SELECT quote_id, SUM(amount) AS total_paid
      FROM school_payments
      GROUP BY quote_id
    ) p ON p.quote_id = q.id

    -- ✅ stacked flat-fee add-ons (Gadget/Internet Support, etc.) summed
    -- separately, same shape as the two subqueries above
    LEFT JOIN (
      SELECT quote_id, SUM(price_amount) AS addon_total
      FROM quote_addons
      GROUP BY quote_id
    ) qa ON qa.quote_id = q.id

    WHERE q.archived_at IS NULL

    ORDER BY q.created_at DESC;
      `);
    
    const quotes = result.rows;

    const summary = await pool.query(`
          SELECT 
            COALESCE(SUM(total_amount),0) AS total_expected,
            COALESCE(SUM(total_paid),0) AS total_paid,
            COALESCE(SUM(balance),0) AS outstanding,

            COUNT(*) FILTER (WHERE status = 'paid') AS paid_quotes,
            COUNT(*) FILTER (WHERE status = 'partial') AS partial_quotes,

            -- ✅ THIS IS YOUR REAL UNPAID
            COUNT(*) FILTER (WHERE status = 'overdue') AS unpaid_quotes,

            -- OPTIONAL (if you want later)
            COUNT(*) FILTER (WHERE status = 'pending') AS pending_quotes,
            COUNT(*) FILTER (WHERE status = 'upcoming') AS upcoming_quotes

          FROM (
            SELECT
              q.id,

              -- reuse SAME calculation
              (COALESCE(st.total_students, 0) * COALESCE(q.price_per_student, 0) + COALESCE(qa.addon_total, 0)) AS total_amount,
              COALESCE(p.total_paid, 0) AS total_paid,

              (COALESCE(st.total_students, 0) * COALESCE(q.price_per_student, 0) + COALESCE(qa.addon_total, 0))
                - COALESCE(p.total_paid, 0) AS balance,

              CASE
                -- FULLY PAID
                WHEN COALESCE(p.total_paid, 0) >=
                    (COALESCE(st.total_students, 0) * COALESCE(q.price_per_student, 0) + COALESCE(qa.addon_total, 0))
                  THEN 'paid'

                -- OVERDUE (🔥 FIX)
                WHEN COALESCE(p.total_paid, 0) <
                    (COALESCE(st.total_students, 0) * COALESCE(q.price_per_student, 0) + COALESCE(qa.addon_total, 0))
                    AND t.end_date < CURRENT_DATE
                  THEN 'overdue'

                -- PARTIAL (ONLY IF STILL ACTIVE)
                WHEN COALESCE(p.total_paid, 0) > 0
                    AND t.end_date >= CURRENT_DATE
                  THEN 'partial'

                -- UPCOMING
                WHEN t.start_date > CURRENT_DATE
                  THEN 'upcoming'

                -- ONGOING NO PAYMENT
                WHEN t.start_date <= CURRENT_DATE
                    AND t.end_date >= CURRENT_DATE
                    AND COALESCE(p.total_paid, 0) = 0
                  THEN 'pending'

                ELSE 'unpaid'
              END AS status

            FROM quotes q
            JOIN academic_terms t ON q.term_id = t.id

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

            LEFT JOIN (
              SELECT quote_id, SUM(price_amount) AS addon_total
              FROM quote_addons
              GROUP BY quote_id
            ) qa ON qa.quote_id = q.id

          ) sub;
    `);

    const trend = await pool.query(`
      SELECT 
        TO_CHAR(payment_date, 'FMMonth FMDD YYYY') as day,
        SUM(amount) as total
      FROM school_payments
      GROUP BY day
      ORDER BY MIN(payment_date) ASC;
    `);

    res.render("admin/quotes", {
      info: req.companyInfo || {},
      quotes,
      summary: summary.rows[0],
      trend: trend.rows,
      currentPage: "quotes",
      role: "admin", // ✅ important
    });
  } catch (err) {
    console.error("Error fetching quotes:", err);
    res.status(500).send("Error loading quotes");
  }
};

// Opens the PDF inline in a new tab — same document downloadQuotePDF/
// sendQuoteToSchool produce, just for looking at first. Never emails
// anyone (send: false), so an admin can check a quote looks right
// without the school finding out.
exports.viewQuotePDF = async (req, res) => {
  const { id } = req.params;
  try {
    const doc = await getQuoteDocumentPdf({ quoteId: id, send: false });
    if (!doc) return res.status(404).send("Invoice not found");

    // This PDF is regenerated fresh from live data on every request —
    // without this, a browser opening the same /view URL twice (e.g. two
    // clicks after toggling an exemption in between) can silently serve
    // its own cached copy from the first click instead of re-fetching.
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename=${doc.filename}`);
    res.send(doc.pdf);
  } catch (err) {
    console.error(err);
    res.status(500).send("Error generating invoice");
  }
};

exports.downloadQuotePDF = async (req, res) => {
  const { id } = req.params;
  try {
    // send: false — downloading a copy for yourself shouldn't also
    // silently email the school; see exports.sendQuoteToSchool for the
    // explicit, separate action that does that on purpose.
    const doc = await getQuoteDocumentPdf({ quoteId: id, send: false });
    if (!doc) return res.status(404).send("Invoice not found");

    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename=${doc.filename}`,
    );
    res.send(doc.pdf);
  } catch (err) {
    console.error(err);
    res.status(500).send("Error generating invoice");
  }
};

// Explicitly emails the school a copy (the only action that does) —
// POST, not GET, since it's a real side effect, not just a document
// fetch. Previously the only way this ever happened was as an
// undocumented side effect of downloadQuotePDF; the "Send" button in
// the quotes list used to link to this exact route with no handler
// registered at all (a dead 404).
exports.sendQuoteToSchool = async (req, res) => {
  const { id } = req.params;
  try {
    const doc = await getQuoteDocumentPdf({ quoteId: id, send: true });
    if (!doc) return res.status(404).json({ success: false, message: "Invoice not found" });

    if (!doc.emailed) {
      return res.json({
        success: false,
        message: "This school has no email on file, so nothing was sent — add one first.",
      });
    }
    res.json({ success: true, message: `Invoice emailed to ${doc.quote.school_email}.` });
  } catch (err) {
    console.error("sendQuoteToSchool error:", err);
    res.status(500).json({ success: false, message: "Error sending invoice" });
  }
};

// Kept as its own route (GET /admin/quotes/:id/receipt) for backward
// compatibility, though nothing in the admin UI links to it directly —
// downloadQuotePDF above already returns a receipt automatically once
// any payment is recorded (see services/quoteDocumentService.js).
exports.generateSchoolReceipt = async (req, res) => {
  const { id } = req.params;
  try {
    const doc = await getQuoteDocumentPdf({ quoteId: id, send: false });
    if (!doc) return res.status(404).send("Receipt not found");

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${doc.filename}"`,
    );
    res.send(doc.pdf);
  } catch (err) {
    console.error("GENERATE SCHOOL RECEIPT ERROR:", err);
    res.status(500).json({ message: "Failed to generate receipt." });
  }
};

exports.updateQuoteStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    if (!status) {
      return res.status(400).json({ error: "Status is required" });
    }

    await pool.query("UPDATE quotes SET status = $1 WHERE id = $2", [
      status,
      id,
    ]);

    // ✅ If request is from fetch (AJAX)
    if (req.headers.accept && req.headers.accept.includes("application/json")) {
      return res.json({ success: true, status });
    }

    // ✅ If request is from form
    res.redirect("/admin/quotes");
  } catch (err) {
    console.error(err);
    res.status(500).send("Error updating status");
  }
};

exports.addParentPayment = async (req, res) => {

    try{

        const {

            invoice_id,
            amount,
            payment_method,
            payment_note,
            payment_date

        } = req.body;

        const amountValue = Number(amount);

        const transactionReference =
            "PAY-" +
            Date.now() +
            "-" +
            Math.floor(Math.random()*100000);

        const receiptNumber =
            "RCT-" +
            Date.now();

        // Save payment

        await pool.query(

            `
            INSERT INTO parent_payments
            (
                invoice_id,
                amount,
                payment_method,
                transaction_reference,
                receipt_number,
                payment_note,
                payment_date,
                recorded_by
            )

            VALUES

            ($1,$2,$3,$4,$5,$6,$7,$8)
            `,

            [

                invoice_id,

                amountValue,

                payment_method,

                transactionReference,

                receiptNumber,

                payment_note || null,

                payment_date,

                req.session.user.id

            ]

        );

        // Total paid

        // const payment = await pool.query(

        //     `
        //     SELECT

        //         COALESCE(SUM(amount),0) total_paid

        //     FROM parent_payments

        //     WHERE invoice_id=$1
        //     `,

        //     [invoice_id]

        // );

        // const totalPaid =
        //     Number(payment.rows[0].total_paid);

        const payment = await pool.query(
        `
        SELECT
            COALESCE(SUM(amount),0) AS total_paid,
            MAX(payment_date) AS final_payment_date
        FROM parent_payments
        WHERE invoice_id=$1
        `,
        [invoice_id]
        );

        const totalPaid = Number(payment.rows[0].total_paid);
        const finalPaymentDate = payment.rows[0].final_payment_date;

        // Invoice

        const invoice = await pool.query(

            `
            SELECT

                agreed_amount,
                discount

            FROM parent_training_invoices

            WHERE id=$1
            `,

            [invoice_id]

        );

        const agreed =
            Number(invoice.rows[0].agreed_amount);

        const discount =
            Number(invoice.rows[0].discount);

        const payable =
            agreed - discount;

        const excessPayment = Math.max(0, totalPaid - payable);
        const balance = Math.max(0, payable - totalPaid);

        let status = "pending";

        if(totalPaid<=0){

            status="pending";

        }
        else if(totalPaid<payable){

            status="partial";

        }
        else{

            status="paid";

        }

        await pool.query(

            `
            UPDATE parent_training_invoices

            SET

                total_paid=$1,

                balance=$2,

                excess_payment =$3,

                status=$4,
                final_payment_date = $5
            WHERE id = $6
            `,

            [

                totalPaid,

                balance,

                excessPayment,

                status,

                finalPaymentDate,

                invoice_id

            ]

        );


        res.redirect("/admin/parent-invoices");

    }

    catch(err){

        console.log(err);

        res.status(500).send("Payment Error");

    }

};

exports.getParentInvoices = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  try {
    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const info = infoResult.rows[0] || {};

    const invoices = await pool.query(`
      SELECT
          i.*,

          p.fullname AS parent_name,
          p.phone,
          p.email,

          (i.agreed_amount - i.discount) AS payable,

          COALESCE(
              STRING_AGG(DISTINCT s.fullname, ', '),
              'No Students'
          ) AS students

      FROM parent_training_invoices i

      JOIN users2 p
      ON p.id=i.parent_id

      LEFT JOIN invoice_students ins
      ON ins.invoice_id=i.id

      LEFT JOIN users2 s
      ON s.id=ins.student_id

      GROUP BY
          i.id,
          p.id,
          p.fullname,
          p.phone,
          p.email

      ORDER BY i.created_at DESC
      `);
    const summary = await pool.query(`
        SELECT

            COALESCE(SUM(agreed_amount-discount),0) total_expected,
            COALESCE(SUM(total_paid),0) total_paid,
            COALESCE(SUM(balance),0) outstanding,

            COUNT(*) FILTER (WHERE status='paid') paid_quotes,
            COUNT(*) FILTER (WHERE status='partial') partial_quotes,
            COUNT(*) FILTER (WHERE status='pending') pending_quotes

        FROM parent_training_invoices
    `);

    const trend = await pool.query(`
      SELECT
          DATE(payment_date) AS payment_day,
          TO_CHAR(DATE(payment_date), 'DD Mon') AS day,
          SUM(amount) AS total
      FROM parent_payments
      GROUP BY DATE(payment_date)
      ORDER BY DATE(payment_date)
  `);

    res.render("admin/parentInvoices", {
      invoices: invoices.rows,
      summary: summary.rows[0],
      trend: trend.rows,
      currentPage: "parentInvoices",
      role: "admin",
      info,
    });
  } catch (err) {
    console.log(err);

    res.status(500).send("Error loading invoices");
  }
};

exports.getInvoicePayments = async (req, res) => {
  try {
    const { id } = req.params;

    const result = await pool.query(
      `
        SELECT

            pp.id,
            pp.amount,
            pp.payment_method,
            pp.payment_date,
            pp.transaction_reference,
            pp.receipt_number,
            pp.payment_note,

            u.fullname recorded_by

        FROM parent_payments pp

        LEFT JOIN users2 u
        ON u.id=pp.recorded_by

        WHERE invoice_id=$1

        ORDER BY payment_date DESC
        `,
      [id],
    );

    res.json(result.rows);
  } catch (err) {
    console.log(err);

    res.status(500).json({
      message: "Unable to load payments",
    });
  }
};

exports.searchParents = async (req, res) => {
  try {
    const keyword = req.query.keyword || "";

    const parents = await pool.query(
      `
      SELECT
          id,
          fullname,
          email,
          phone
      FROM users2
      WHERE role='parent'
      AND archived_at IS NULL
      AND (
            fullname ILIKE $1
            OR email ILIKE $1
            OR phone ILIKE $1
      )
      ORDER BY fullname
      LIMIT 10
      `,
      [`%${keyword}%`]
    );

    res.json(parents.rows);

  } catch (err) {
    console.log(err);
    res.status(500).json([]);
  }
};

exports.getParentStudents = async (req, res) => {
  try {
    const { parentId } = req.params;

    console.log("Parent ID:", parentId);

    const students = await pool.query(
      `
            SELECT
                u.id,
                u.fullname,
                u.email
            FROM parent_children pc
            JOIN users2 u
                ON u.id = pc.child_id
            WHERE pc.parent_id = $1
        `,
      [parentId],
    );

    console.log("Students:", students.rows);

    res.json(students.rows);
  } catch (err) {
    console.log(err);
    res.status(500).json([]);
  }
};

exports.createParentTrainingInvoice = async (req, res) => {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const {
      parent_id,

      training_title,

      agreed_amount,

      discount,

      due_date,

      grace_days,

      notes,

      student_ids,
    } = req.body;

    const amount = Number(agreed_amount);

    const discountValue = Number(discount || 0);

    const balance = amount - discountValue;

    const invoiceNumber = "INV-" + Date.now();

    const invoice = await client.query(
      `
            INSERT INTO parent_training_invoices
            (
                parent_id,
                invoice_number,
                training_title,
                agreed_amount,
                discount,
                total_paid,
                balance,
                due_date,
                grace_days,
                notes,
                created_by
            )

            VALUES

            ($1,$2,$3,$4,$5,0,$6,$7,$8,$9,$10)

            RETURNING id
            `,

      [
        parent_id,

        invoiceNumber,

        training_title,

        amount,

        discountValue,

        balance,

        due_date || null,

        Number(grace_days || 0),

        notes,

        req.session.user.id,
      ],
    );

    const invoiceId = invoice.rows[0].id;

    if (student_ids) {
      const list = Array.isArray(student_ids) ? student_ids : [student_ids];

      for (const studentId of list) {
        await client.query(
          `
                    INSERT INTO invoice_students
                    (
                        invoice_id,
                        student_id
                    )

                    VALUES

                    ($1,$2)
                    `,

          [invoiceId, studentId],
        );
      }
    }

    await client.query("COMMIT");

    res.redirect("/admin/parent-invoices");
  } catch (err) {
    await client.query("ROLLBACK");

    console.log(err);

    res.status(500).send("Unable to create invoice");
  } finally {
    client.release();
  }
};

// opts lets the three thin routes below (view/download/send) share this
// one implementation instead of three copies of ~700 lines of inline
// HTML — same split as services/quoteDocumentService.js's `send` option
// for school quotes: view/download never email the parent, only the
// explicit "send" route does. `disposition` controls inline-in-browser
// vs save-to-disk; `jsonResponse` is for the send route, which doesn't
// hand back PDF bytes at all, just a confirmation.
exports.downloadParentInvoicePDF = async (req, res, opts = {}) => {
  const { send = true, disposition = "attachment", jsonResponse = false } = opts;
  const { id } = req.params;

  try {
    const result = await pool.query(
      `
      SELECT
          i.*,
          u.fullname AS parent_name,
          u.email AS parent_email,
          u.phone AS parent_phone
      FROM parent_training_invoices i
      JOIN users2 u
          ON i.parent_id = u.id
      WHERE i.id = $1
      `,
      [id],
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        message: "Invoice not found",
      });
    }

    const invoice = result.rows[0];

    if (invoice.status === "paid") {
        return exports.generateParentReceipt(req, res, invoice, opts);
    }

    // Fetch students attached to invoice
    const studentResult = await pool.query(
      `
      SELECT
          u.fullname
      FROM invoice_students s
      JOIN users2 u
          ON s.student_id = u.id
      WHERE s.invoice_id = $1
      ORDER BY u.fullname
      `,
      [id],
    );

    const students = studentResult.rows;

    const agreedAmount = Number(invoice.agreed_amount || 0);
    const discount = Number(invoice.discount || 0);
    const totalPaid = Number(invoice.total_paid || 0);
    const balance = Number(invoice.balance || 0);

    const netAmount = agreedAmount - discount;

    const numberToWords = require("number-to-words");

    const amountWords = numberToWords
      .toWords(Math.round(netAmount))
      .toUpperCase();

    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const company = infoResult.rows[0] || {};

    // const today = new Date().toDateString();
    const today = new Date();
    const todayString = today.toDateString();

    const dueDate = invoice.due_date
      ? new Date(invoice.due_date)
      : null;

    const isOverdue =
      dueDate &&
      today > dueDate &&
      balance > 0;

    // Calculate days remaining
    let dueMessage = "Not Specified";

    if (dueDate) {
      const diffDays = Math.ceil(
        (dueDate - today) / (1000 * 60 * 60 * 24)
      );

      if (balance <= 0) {
        dueMessage = "PAID";
      } else if (diffDays > 0) {
        dueMessage = `${diffDays} day${diffDays > 1 ? "s" : ""} remaining`;
      } else if (diffDays === 0) {
        dueMessage = "Due Today";
      } else {
        dueMessage = `${Math.abs(diffDays)} day${Math.abs(diffDays) > 1 ? "s" : ""} overdue`;
      }
    }

    const studentRows =
      students.length > 0
        ? students
            .map(
              (student, index) => `
        <tr>
          <td>${index + 1}</td>
          <td>${student.fullname}</td>
        </tr>
      `,
            )
            .join("")
        : `
      <tr>
        <td colspan="2">No students attached</td>
      </tr>
      `;

    const html = `
<!DOCTYPE html>
<html>

<head>

<style>

body{
    font-family:Calibri;
    margin:0;
    padding:0;
    background:#ffffff;
    display:flex;
    justify-content:center;
}

.container{
    width:80%;
    max-width:800px;
    padding:30px;
}

.header{
    display:flex;
    justify-content:center;
    align-items:center;
    gap:20px;
}

.header img{
    width:70px;
}

.header-text{
    text-align:center;
}

.title{
    font-size:20px;
    font-weight:bold;
}

.sub{
    font-size:12px;
}

.top{
    display:flex;
    justify-content:space-between;
    margin-top:35px;
}

.bank{
    text-align:right;
}

.bank p{
    margin:3px;
}

.date{
    margin-top:15px;
    text-align:right;
    font-size:12px;
}

.invoice-title{
    margin-top:15px;
    text-align:right;
    font-size:13px;
    font-weight:bold;
    color:#b89b5e;
}

.section{
    margin-top:20px;
}

.section h3{
    margin-bottom:8px;
}

table{
    width:100%;
    border-collapse:collapse;
    margin-top:10px;
}

th{
    background:#b89b5e;
    color:white;
    padding:7px;
    font-size:11px;
}

td{
    border:1px solid #000;
    padding:7px;
    font-size:11px;
    text-align:center;
}

.summary{
    margin-top:20px;
}

.summary table{
    width:100%;
}

.summary td{
    text-align:left;
    font-size:12px;
    padding:8px;
}

.total{
    background:black;
    color:white;
    font-weight:bold;
}

.words{
    margin-top:20px;
    font-size:12px;
}

.notes{
    margin-top:20px;
    font-size:12px;
    line-height:20px;
}

.signatures{
    margin-top:60px;
    display:flex;
    justify-content:space-between;
}

.sign{
    width:40%;
    text-align:center;
}

.line{
    margin-top:50px;
    border-top:1px solid black;
}

.signature-box{
    position:relative;
}

.signature-img{
    position:absolute;
    height:40px;
    left:20%;
    bottom:10px;
}

.sign-date{
    position:absolute;
    right:20%;
    bottom:10px;
    font-size:11px;
}

</style>

</head>

<body>

<div class="container">

<div class="header">

<img src="${company.logo_url || ""}">

<div class="header-text">

<div class="title">
${(company.company_name || "").toUpperCase()}
</div>

<div class="sub">
18 Moshood Bakare Street, Gbagada Phase 1
</div>

<div class="sub">
09166767242 | 07087522295
</div>

</div>

</div>

<div class="top">

<div>

<b>Invoice To</b><br><br>

<p style="font-size:24px;margin:0;font-weight:bold;">
${invoice.parent_name}
</p>

<p style="margin:4px 0;">
${invoice.parent_email}
</p>

<p style="margin:4px 0;">
${invoice.parent_phone || ""}
</p>

</div>

<div class="bank">

<p style="font-size:28px;color:#b89b5e;font-weight:bold;">
Jaykirch Tech Hub
</p>

<p style="font-size:18px;">
Access Bank
</p>

<p style="font-size:28px;">
1582579748
</p>

</div>

</div>

<div class="date">
Date: ${todayString}
</div>

<div class="invoice-title">
PARENT TRAINING INVOICE
</div>

<div class="section">

<h3>Students Covered</h3>

<table>

<tr>
<th>S/N</th>
<th>Student Name</th>
</tr>

${studentRows}

</table>

</div>


<div class="section">

<h3>Invoice Summary</h3>

<table>

<tr>
<th>Description</th>
<th>Amount (₦)</th>
</tr>

<tr>
<td>Training Title</td>
<td>${invoice.training_title}</td>
</tr>

<tr>
<td>Training Fee</td>
<td>₦${agreedAmount.toLocaleString()}</td>
</tr>

<tr>
<td>Discount</td>
<td>₦${discount.toLocaleString()}</td>
</tr>

<tr class="total">
<td>Net Amount</td>
<td>₦${netAmount.toLocaleString()}</td>
</tr>

<tr>
<td>Total Paid</td>
<td>₦${totalPaid.toLocaleString()}</td>
</tr>

<tr>
<td>Balance</td>
<td>₦${balance.toLocaleString()}</td>
</tr>

<tr>
<td>Payment Plan</td>
<td>${invoice.payment_plan}</td>
</tr>

<tr>
<td>Due Date</td>
<td>
${dueDate ? dueDate.toDateString() : "Not Specified"}
</td>
</tr>

<tr>
<td style="padding:10px;"><b>Grace Period</b></td>
<td>
${
  Number(invoice.grace_days) > 0
    ? `${invoice.grace_days} day${invoice.grace_days > 1 ? "s" : ""}`
    : "No Grace Period"
}
</td>
</tr>

<tr>
<td>Payment Timeline</td>
<td style="
font-weight:bold;
color:${isOverdue ? "red" : balance <= 0 ? "green" : "#b89b5e"};
">
${dueMessage}
</td>
</tr>

<tr>
<td>Status</td>

<td style="
font-weight:bold;
color:${
      balance <= 0
        ? "green"
        : isOverdue
          ? "red"
          : invoice.status === "partial"
            ? "orange"
            : "#b89b5e"
    };
">

${balance <= 0 ? "PAID" : isOverdue ? "OVERDUE" : invoice.status.toUpperCase()}

</td>

</tr>

</table>

</div>

<div class="words">

<b>AMOUNT IN WORDS:</b>

${amountWords} NAIRA ONLY

</div>

${
  invoice.notes
    ? `
<div class="notes">

<b>Notes</b>

<p>${invoice.notes}</p>

</div>
`
    : ""
}

<div class="notes">

<b>Payment Details</b>

<p>

Bank Name: <b>Access Bank</b><br>

Account Name: <b>Jaykirch Tech Hub</b><br>

Account Number: <b>1582579748</b>

</p>

</div>

<div class="signatures">

<div class="sign">

<div class="line"></div>

Parent Signature

</div>

<div class="sign">

<div class="signature-box">

<img
src="https://acad.jkthub.com/images/Signature2.png"
class="signature-img"
/>

<div class="sign-date">

${todayString}

</div>

<div class="line"></div>

</div>

CEO Signature

</div>

</div>

</div>

</body>

</html>
`;

    const pdf = await generatePdf(html);

    if (send) {
    await sendEmailWithAttachment(
      invoice.parent_email,

      `Training Invoice - ${invoice.invoice_number}`,

      `
<div style="
background:#f4f4f4;
padding:40px;
font-family:Calibri,Arial;
">

<div style="
max-width:700px;
margin:auto;
background:white;
border-radius:10px;
overflow:hidden;
">

<div style="
background:#b89b5e;
padding:35px;
text-align:center;
color:white;
">

<img
src="${company.logo_url || ""}"
width="80">

<h2 style="margin:15px 0 5px;">
${company.company_name || ""}
</h2>

<p style="margin:0;">
Training Invoice
</p>

</div>

<div style="padding:35px;">

<p>

Dear <b>${invoice.parent_name}</b>,

</p>

<p>

Thank you for choosing
<b>${company.company_name || ""}.</b>

Please find attached your
training invoice.

</p>

<table
style="
width:100%;
border-collapse:collapse;
margin:25px 0;
">

<tr>

<td style="padding:10px;"><b>Invoice Number</b></td>

<td>${invoice.invoice_number}</td>

</tr>

<tr>

<td style="padding:10px;"><b>Training</b></td>

<td>${invoice.training_title}</td>

</tr>

<tr>

<td style="padding:10px;"><b>Students</b></td>

<td>${students.length}</td>

</tr>

<tr>

<td style="padding:10px;"><b>Amount</b></td>

<td>₦${netAmount.toLocaleString()}</td>

</tr>

<tr>

<td style="padding:10px;"><b>Paid</b></td>

<td>₦${totalPaid.toLocaleString()}</td>

</tr>

<tr>

<td style="padding:10px;"><b>Balance</b></td>

<td>₦${balance.toLocaleString()}</td>

</tr>

<tr>
<td style="padding:10px;" ><b>Due Date</b></td>
<td>
${
dueDate
? dueDate.toDateString()
: "Not Specified"
}
</td>
</tr>

<tr>
<td>Payment Timeline</td>
<td style="
font-weight:bold;
color:${
isOverdue
? "red"
: balance <= 0
? "green"
: "#b89b5e"
};
">
${dueMessage}
</td>
</tr>

</table>

<p>

Kindly make payment before the due date.

</p>

<div style="
background:#faf8f1;
padding:20px;
border-left:5px solid #b89b5e;
">

<b>Payment Details</b>

<br><br>

Access Bank

<br>

Account Name:
<b>Jaykirch Tech Hub</b>

<br>

Account Number:
<b>1582579748</b>

</div>

<br>

Kindly make payment on or before the due date.

For enquiries, contact our office.

<br><br>

Regards,

<br>

<b>${company.company_name || ""}</b>

</div>

<div style="
background:#222;
color:white;
padding:20px;
text-align:center;
font-size:12px;
">

© ${new Date().getFullYear()} ${company.company_name || ""}

</div>

</div>

</div>
`,

      `${invoice.invoice_number}.pdf`,

      pdf,
      ["jaykirchtechhub@gmail.com"]
    );

    await pool.query(
      `
      UPDATE parent_training_invoices
      SET status='sent'
      WHERE id=$1
      AND status='pending'
      `,
      [id],
    );
    }

    if (jsonResponse) {
      return res.json({
        success: send,
        message: send
          ? `Invoice emailed to ${invoice.parent_email}.`
          : "Nothing sent.",
      });
    }

    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/pdf");

    res.setHeader(
      "Content-Disposition",
      `${disposition}; filename=${invoice.parent_name.replace(/\s+/g, "_")}_Invoice.pdf`,
    );

    res.send(pdf);
    } catch (err) {
      console.error("================================");
      console.error("DOWNLOAD INVOICE ERROR");
      console.error(err);

      if (err.response) {
        console.error("Brevo Response:");
        console.error(err.response.body);
      }

      res.status(500).json({
        message: err.message,
        stack: err.stack,
      });
    }
};

exports.generateParentReceipt = async (req, res, invoice, opts = {}) => {
  const { send = true, disposition = "attachment", jsonResponse = false } = opts;

  try {

    const studentResult = await pool.query(
        `
        SELECT
            u.fullname
        FROM invoice_students s
        JOIN users2 u
            ON s.student_id = u.id
        WHERE s.invoice_id = $1
        ORDER BY u.fullname
        `,
        [invoice.id]
    );

    const students = studentResult.rows;

    const agreedAmount = Number(invoice.agreed_amount || 0);
    const discount = Number(invoice.discount || 0);
    const totalPaid = Number(invoice.total_paid || 0);

    const netAmount = agreedAmount - discount;

    const numberToWords = require("number-to-words");

    const amountWords = numberToWords
        .toWords(Math.round(totalPaid))
        .toUpperCase();

    const paymentResult = await pool.query(
      `
      SELECT payment_date, payment_method
      FROM parent_payments
      WHERE invoice_id = $1
      ORDER BY payment_date DESC
      LIMIT 1
      `,
      [invoice.id]
      );

      const payment = paymentResult.rows[0];

      const paymentDate = payment
          ? new Date(payment.payment_date).toDateString()
          : new Date().toDateString(); 

      // let paymentTimeline = "Not Fully Paid";

      // if (invoice.status === "paid" && payment && invoice.due_date) {

      //     const due = new Date(invoice.due_date);
      //     const paid = new Date(payment.payment_date);

      //     due.setHours(0,0,0,0);
      //     paid.setHours(0,0,0,0);

      //     const diff = Math.floor(
      //         (paid - due) / (1000 * 60 * 60 * 24)
      //     );

      //     if (diff < 0) {
      //         paymentTimeline = `${Math.abs(diff)} day${Math.abs(diff) > 1 ? "s" : ""} Early`;
      //     } else if (diff === 0) {
      //         paymentTimeline = "Paid On Time";
      //     } else {
      //         paymentTimeline = `${diff} day${diff > 1 ? "s" : ""} Late`;
      //     }
    // }
    
    let paymentTimeline = "Not Fully Paid";

    if (invoice.status === "paid" && payment && invoice.due_date) {
      const dueDate = new Date(invoice.due_date);
      dueDate.setHours(0, 0, 0, 0);

      const graceEnd = new Date(invoice.due_date);
      graceEnd.setDate(graceEnd.getDate() + Number(invoice.grace_days || 0));
      graceEnd.setHours(0, 0, 0, 0);

      const paid = new Date(payment.payment_date);
      paid.setHours(0, 0, 0, 0);

      if (paid <= dueDate) {
        paymentTimeline = "Paid On Time";
      } else if (paid <= graceEnd) {
        paymentTimeline = `Paid During ${invoice.grace_days}-Day Grace Period`;
      } else {
        const diff = Math.floor((paid - graceEnd) / (1000 * 60 * 60 * 24));

        paymentTimeline = `${diff} day${diff > 1 ? "s" : ""} Late (After Grace Period)`;
      }
    }
    const receiptNumber = invoice.invoice_number
      ? invoice.invoice_number.replace(/^INV/i, "RCPT")
      : `RCPT-${invoice.id}`;

    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const company = infoResult.rows[0] || {};

    const studentRows =
      students.length
      ? students.map((student,index)=>`

      <tr>
      <td>${index+1}</td>
      <td>${student.fullname}</td>
      </tr>

      `).join("")
      :
      `
      <tr>
      <td colspan="2">
      No students attached
      </td>
      </tr>
      `;

      const html = `
      <!DOCTYPE html>
      <html>

      <head>

      <style>

      body{
          font-family:Calibri;
          margin:0;
          padding:0;
          background:#fff;
          display:flex;
          justify-content:center;
      }

      .container{
          width:80%;
          max-width:800px;
          padding:30px;
      }

      .header{
          display:flex;
          justify-content:center;
          align-items:center;
          gap:20px;
      }

      .header img{
          width:70px;
      }

      .header-text{
          text-align:center;
      }

      .title{
          font-size:20px;
          font-weight:bold;
      }

      .sub{
          font-size:12px;
      }

      .receipt-title{
          margin-top:25px;
          text-align:center;
          font-size:24px;
          color:green;
          font-weight:bold;
          border:2px solid green;
          padding:10px;
      }

      .top{
          display:flex;
          justify-content:space-between;
          margin-top:35px;
      }

      .bank{
          text-align:right;
      }

      .bank p{
          margin:3px;
      }

      .section{
          margin-top:25px;
      }

      table{
          width:100%;
          border-collapse:collapse;
          margin-top:10px;
      }

      th{
          background:#b89b5e;
          color:white;
          padding:8px;
          font-size:12px;
      }

      td{
          border:1px solid #000;
          padding:8px;
          font-size:12px;
          text-align:center;
      }

      .words{
          margin-top:25px;
          font-size:13px;
      }

      .received{
          margin-top:25px;
          background: #fffcf3;
          border-left:5px solid #b89b5e;
          padding:15px;
          line-height:24px;
      }

      .signatures{
          margin-top:70px;
          display:flex;
          justify-content:space-between;
      }

      .sign{
          width:40%;
          text-align:center;
      }

      .line{
          margin-top:50px;
          border-top:1px solid #000;
      }

      .signature-box{
          position:relative;
      }

      .signature-img{
          position:absolute;
          left:20%;
          bottom:10px;
          height:40px;
      }

      .sign-date{
          position:absolute;
          right:15%;
          bottom:10px;
          font-size:11px;
      }

      .footer{
          margin-top:40px;
          text-align:center;
          font-size:11px;
          color:#555;
      }

      .total{
          background:#198754;
          color:white;
          font-weight:bold;
      }

      </style>

      </head>

      <body>

      <div class="container">

      <div class="header">

      <img src="${company.logo_url || ""}">

      <div class="header-text">

      <div class="title">
      ${(company.company_name || "").toUpperCase()}
      </div>

      <div class="sub">
      18 Moshood Bakare Street, Gbagada Phase 1
      </div>

      <div class="sub">
      09166767242 | 07087522295
      </div>

      </div>

      </div>

      <div class="receipt-title">

      OFFICIAL PAYMENT RECEIPT

      </div>

      <div class="top">

      <div>

      <b>Received From</b>

      <br><br>

      <div style="font-size:24px;font-weight:bold;">
      ${invoice.parent_name}
      </div>

      <div>
      ${invoice.parent_email}
      </div>

      <div>
      ${invoice.parent_phone || ""}
      </div>

      </div>

      <div class="bank">

      <p><b>Receipt No</b></p>

      <p>${receiptNumber}</p>

      <br>

      <p><b>Invoice No</b></p>

      <p>${invoice.invoice_number}</p>

      <br>

      <p><b>Final Payment Date</b></p>

      <p>${paymentDate}</p>

      </div>

      </div>

      <div class="section">

      <h3>Students Covered</h3>

      <table>

      <tr>
      <th>S/N</th>
      <th>Student Name</th>
      </tr>

      ${studentRows}

      </table>

      </div>

      <div class="section">

        <h3>Receipt Summary</h3>

        <table>

        <tr>
        <th>Description</th>
        <th>Details</th>
        </tr>

        <tr>
        <td>Training</td>
        <td>${invoice.training_title}</td>
        </tr>

        <tr>
        <td>Training Fee</td>
        <td>₦${agreedAmount.toLocaleString()}</td>
        </tr>

        <tr>
        <td>Discount</td>
        <td>₦${discount.toLocaleString()}</td>
        </tr>

        <tr>
        <td>Net Amount</td>
        <td>₦${netAmount.toLocaleString()}</td>
        </tr>

        <tr class="total">
        <td>Amount Paid</td>
        <td>₦${totalPaid.toLocaleString()}</td>
        </tr>

        ${
          Number(invoice.excess_payment) > 0
            ? `
        <tr>
            <td>Excess Payment</td>
            <td>₦${Number(invoice.excess_payment).toLocaleString()}</td>
        </tr>
        `
            : ""
        }

        <tr>
        <td>Payment Method</td>
        <td>${payment?.payment_method || "Bank Transfer"}</td>
        </tr>

        <tr>
        <td>Payment Performance</td>
          <td style="
          color:${
            paymentTimeline.includes("Late")
              ? "red"
              : paymentTimeline.includes("Early")
                ? "green"
                : "#198754"
          };
          font-weight:bold;
          ">
          ${paymentTimeline}
          </td>
          </tr>

          <tr>
              <td>Grace Period</td>
              <td>
                  ${
                    Number(invoice.grace_days) > 0
                      ? `${invoice.grace_days} day${invoice.grace_days > 1 ? "s" : ""}`
                      : "No Grace Period"
                  }
              </td>
          </tr>

        <tr>
        <td>Payment Status</td>
        <td style="
        color:green;
        font-weight:bold;
        font-size:14px;
        ">
        ${invoice.status.toUpperCase()}
        </td>
        </tr>

        </table>

        </div>
      <div class="words">

        <b>AMOUNT RECEIVED IN WORDS:</b>

        <br><br>

        ${amountWords} NAIRA ONLY

        </div>

        <div class="received">

        <h3 style="margin-top:0;color:green;">
        Payment Confirmation
        </h3>

        <p>

        This is to certify that payment has been successfully received from

        <b>${invoice.parent_name}</b>

        for the training programme

        <b>${invoice.training_title}</b>.

        </p>

        ${
          invoice.status === "paid"
            ? `
            <p>
            The total amount of
            <b>₦${totalPaid.toLocaleString()}</b>
            has been received and the invoice has been fully settled.
            </p>
            `
            : `
            <p>
            A payment of
            <b>₦${totalPaid.toLocaleString()}</b>
            has been received.
            The remaining balance is
            <b>₦${Number(invoice.balance).toLocaleString()}</b>.
            </p>
            `
        }

        <p>

        Thank you for choosing
        <b>${company.company_name || ""}.</b>

        </p>

        </div>
        <div class="signatures">

        <div class="sign">

        <div class="line"></div>

        Parent / Guardian

        </div>

        <div class="sign">

        <div class="signature-box">

        <img
        src="https://acad.jkthub.com/images/Signature2.png"
        class="signature-img"
        />

        <div class="sign-date">

        ${paymentDate}

        </div>

        <div class="line"></div>

        </div>

        Authorized Signature

        </div>

        </div>

        <div class="footer">

        This receipt is computer generated and serves as an official acknowledgement
        of payment made to <b>${company.company_name || ""}</b>.

        <br><br>

        Thank you for your patronage.

        </div>

        </div>

        </body>

        </html>
        `;

        const pdf = await generatePdf(html);
        if (send) {
        await sendEmailWithAttachment(

            invoice.parent_email,

            `Payment Receipt - ${receiptNumber}`,

            `
        <div style="
        background:#f4f4f4;
        padding:40px;
        font-family:Calibri,Arial;
        ">

        <div style="
        max-width:700px;
        margin:auto;
        background:white;
        border-radius:10px;
        overflow:hidden;
        ">

        <div style="
        background:#198754;
        padding:35px;
        text-align:center;
        color:white;
        ">

        <img
        src="${company.logo_url || ""}"
        width="80">

        <h2 style="margin:15px 0 5px;">
        ${company.company_name || ""}
        </h2>

        <p style="margin:0;">
        Official Payment Receipt
        </p>

        </div>

        <div style="padding:35px;">

        <p>

        Dear <b>${invoice.parent_name}</b>,

        </p>

        <p>

        Thank you for your payment.

        Your payment has been successfully received and processed.

        Please find your official payment receipt attached to this email.

        </p>

        <table
        style="
        width:100%;
        border-collapse:collapse;
        margin:25px 0;
        ">

        <tr>
        <td style="padding:10px;"><b>Receipt No</b></td>
        <td>${receiptNumber}</td>
        </tr>

        <tr>
        <td style="padding:10px;"><b>Invoice No</b></td>
        <td>${invoice.invoice_number}</td>
        </tr>

        <tr>
        <td style="padding:10px;"><b>Training</b></td>
        <td>${invoice.training_title}</td>
        </tr>

        <tr>
        <td style="padding:10px;"><b>Students</b></td>
        <td>${students.length}</td>
        </tr>

        <tr>
        <td style="padding:10px;"><b>Amount Paid</b></td>
        <td>₦${totalPaid.toLocaleString()}</td>
        </tr>

        <tr>
        <td style="padding:10px;"><b>Final Payment Date</b></td>
        <td>${paymentDate}</td>
        </tr>

        <tr>
        <td style="padding:10px;"><b>Status</b></td>
        <td
        style="
        font-weight:bold;
        color:${
            invoice.status === "paid"
                ? "green"
                : invoice.status === "partial"
                ? "#f39c12"
                : "red"
        };
        ">
        ${invoice.status.toUpperCase()}
        </td>
        </tr>

        </table>

        <p>

        We appreciate your trust in
        <b>${company.company_name || ""}</b>.

        We look forward to seeing you in class.

        </p>

        <br>

        Regards,

        <br>

        <b>${company.company_name || ""}</b>

        </div>

        <div style="
        background:#222;
        color:white;
        padding:20px;
        text-align:center;
        font-size:12px;
        ">

        © ${new Date().getFullYear()} ${company.company_name || ""}

        </div>

        </div>

        </div>
        `,

        `${receiptNumber}.pdf`,

        pdf,
        ["jaykirchtechhub@gmail.com"]

        );
    }

    if (jsonResponse) {
      return res.json({
        success: send,
        message: send
          ? `Receipt emailed to ${invoice.parent_email}.`
          : "Nothing sent.",
      });
    }

    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/pdf");

    res.setHeader(
        "Content-Disposition",
        `${disposition}; filename=${receiptNumber}.pdf`
    );

    res.send(pdf);

    } catch(err){

        console.error("================================");
        console.error("GENERATE RECEIPT ERROR");
        console.error(err);

        res.status(500).json({
            message: err.message
        });

    }

};

// 📌 GET: School Courses (assignments)
exports.getSchoolCourses = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  try {
    // Fetch all schools
    const schoolsResult = await pool.query(
      `SELECT * FROM schools WHERE archived_at IS NULL ORDER BY name`
    );
    const schools = schoolsResult.rows;

    // Fetch all courses
    const coursesResult = await pool.query(
      `SELECT * FROM courses WHERE archived_at IS NULL ORDER BY title`
    );
    const courses = coursesResult.rows;

    // Every school's terms, so each school's section can offer its own
    // term selector (schools don't share a term calendar).
    const termsResult = await pool.query(
      `SELECT id, school_id, name, is_active FROM academic_terms WHERE archived_at IS NULL ORDER BY start_date DESC`
    );
    const schoolTermsMap = {};
    termsResult.rows.forEach((t) => {
      if (!schoolTermsMap[t.school_id]) schoolTermsMap[t.school_id] = [];
      schoolTermsMap[t.school_id].push(t);
    });

    // Fetch currently assigned courses, keyed by school -> term ("none"
    // for legacy/blanket assignments not tied to any term) -> course ids.
    // Also build a flat "by term" list per school for the summary table.
    const assignmentsResult = await pool.query(`
      SELECT sc.school_id, sc.course_id, sc.term_id, c.title AS course_title, t.name AS term_name
      FROM school_courses sc
      JOIN courses c ON c.id = sc.course_id
      LEFT JOIN academic_terms t ON t.id = sc.term_id
      ORDER BY t.start_date DESC NULLS LAST, c.title
    `);
    const schoolCoursesMap = {}; // schoolId -> termKey -> [courseId, ...]
    const schoolCoursesByTerm = {}; // schoolId -> [{termId, termName, courses: [title,...]}]
    assignmentsResult.rows.forEach((row) => {
      const termKey = row.term_id ? String(row.term_id) : "none";
      if (!schoolCoursesMap[row.school_id]) schoolCoursesMap[row.school_id] = {};
      if (!schoolCoursesMap[row.school_id][termKey]) schoolCoursesMap[row.school_id][termKey] = [];
      schoolCoursesMap[row.school_id][termKey].push(row.course_id);

      if (!schoolCoursesByTerm[row.school_id]) schoolCoursesByTerm[row.school_id] = {};
      if (!schoolCoursesByTerm[row.school_id][termKey]) {
        schoolCoursesByTerm[row.school_id][termKey] = {
          termId: row.term_id,
          termName: row.term_name || "General (no term)",
          courses: [],
        };
      }
      schoolCoursesByTerm[row.school_id][termKey].courses.push(row.course_title);
    });
    Object.keys(schoolCoursesByTerm).forEach((schoolId) => {
      schoolCoursesByTerm[schoolId] = Object.values(schoolCoursesByTerm[schoolId]);
    });

    // Confirmed activity (course_term_links) per school -> term -> course
    // ids — courses students actually engaged with during that term,
    // regardless of whether they were ever formally saved through this
    // page. Used to flag courses that look confirmed-but-unassigned.
    const confirmedResult = await pool.query(`
      SELECT DISTINCT school_id, term_id, course_id FROM course_term_links
    `);
    const schoolConfirmedCoursesMap = {}; // schoolId -> termId -> [courseId, ...]
    confirmedResult.rows.forEach((row) => {
      const termKey = String(row.term_id);
      if (!schoolConfirmedCoursesMap[row.school_id]) schoolConfirmedCoursesMap[row.school_id] = {};
      if (!schoolConfirmedCoursesMap[row.school_id][termKey]) schoolConfirmedCoursesMap[row.school_id][termKey] = [];
      schoolConfirmedCoursesMap[row.school_id][termKey].push(row.course_id);
    });

    res.render("admin/schoolCourses", {
      info: req.companyInfo || {},
      schools,
      courses,
      schoolCoursesMap,
      schoolTermsMap,
      schoolCoursesByTerm,
      schoolConfirmedCoursesMap,
      currentPage: "school-courses",
      role: "admin", // ✅ important
    });
  } catch (err) {
    console.error("Error fetching school courses:", err);
    res.status(500).send("Error loading school courses");
  }
};

exports.approveQuote = async (req, res) => {
  try {
    const { id } = req.params;
    await pool.query("UPDATE quotes SET status = 'approved' WHERE id = $1", [
      id,
    ]);
    await logActivityForUser(req, "Quote approved", `Quote ID: ${id}`);
    res.redirect("/admin/quotes");
  } catch (err) {
    console.error("Error approving quote:", err);
    res.status(500).send("Error approving quote");
  }
};

exports.rejectQuote = async (req, res) => {
  try {
    const { id } = req.params;
    await pool.query("UPDATE quotes SET status = 'rejected' WHERE id = $1", [
      id,
    ]);
    res.redirect("/admin/quotes");
  } catch (err) {
    console.error("Error rejecting quote:", err);
    res.status(500).send("Error rejecting quote");
  }
};

// Re-runs the course_term_links backfill on demand (it's also run once
// automatically as history; this lets the admin re-trigger it later —
// e.g. after old attendance/term data gets corrected, or a new school's
// history needs linking). Safe to run repeatedly: every write is an
// upsert (see services/courseTermLinkService.js).
exports.runCourseTermLinkBackfill = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return res.status(403).json({ success: false, message: "Forbidden" });
  }
  try {
    const { backfillAllSchools } = require("../services/courseTermLinkService");
    const result = await backfillAllSchools();
    res.json({ success: true, ...result });
  } catch (err) {
    console.error("Error running course-term-link backfill:", err);
    res.status(500).json({ success: false, message: "Backfill failed" });
  }
};

// 📌 POST: Assign Courses to School (scoped to a term, or "general" /
// no-term if the school doesn't use one) — replaces just that term's
// assignment set, leaving other terms' assignments for this school
// untouched.
exports.assignSchoolCourses = async (req, res) => {
  try {
    const { school_id, term_id } = req.body;

    if (!school_id) return res.status(400).send("School ID is required");

    const schoolIdNum = Number(school_id);
    const termIdNum = term_id ? Number(term_id) : null;
    if (!Number.isInteger(schoolIdNum)) {
      return res.status(400).send("Invalid school ID");
    }

    if (termIdNum) {
      await pool.query(
        "DELETE FROM school_courses WHERE school_id = $1 AND term_id = $2",
        [schoolIdNum, termIdNum]
      );
    } else {
      await pool.query(
        "DELETE FROM school_courses WHERE school_id = $1 AND term_id IS NULL",
        [schoolIdNum]
      );
    }

    // Get selected courses
    const rawCourseIds = req.body[`school_${schoolIdNum}`] || [];
    const courseIds = (Array.isArray(rawCourseIds) ? rawCourseIds : [rawCourseIds])
      .map((id) => Number(id))
      .filter((id) => Number.isInteger(id));

    if (courseIds.length > 0) {
      const values = courseIds
        .map((_, i) => `($1, $${i + 2}, $${courseIds.length + 2})`)
        .join(",");
      await pool.query(
        `INSERT INTO school_courses (school_id, course_id, term_id) VALUES ${values}`,
        [schoolIdNum, ...courseIds, termIdNum]
      );
    }

    res.redirect("/admin/school-courses");
  } catch (err) {
    console.error("Error assigning courses:", err);
    res.status(500).send("Error assigning courses");
  }
};

exports.generateStudentAvatar = async (req, res) => {
  const { userId } = req.params;

  try {
    const seed = `student-${userId}-${Date.now()}`;

    // const avatarUrl =
    //   `https://api.dicebear.com/7.x/adventurer/svg?seed=${seed}`;

    const avatarUrl =
      `https://api.dicebear.com/7.x/adventurer/png?seed=${seed}`;

    await pool.query(`
      UPDATE users2
      SET avatar_seed = $1,
          avatar_url = $2
      WHERE id = $3
    `, [seed, avatarUrl, userId]);

    res.json({
      success: true,
      avatarUrl
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({
      success: false
    });
  }
};

// Shared by the "whole school" and "just the students I checked" avatar-
// generation actions, so the two never drift apart.
async function generateAvatarsForStudentIds(studentIds) {
  let updated = 0;
  for (const id of studentIds) {
    const seed = `student-${id}-${Date.now()}`;
    const avatarUrl = `https://api.dicebear.com/7.x/adventurer/png?seed=${seed}`;
    await pool.query(
      `UPDATE users2 SET avatar_seed = $1, avatar_url = $2 WHERE id = $3`,
      [seed, avatarUrl, id]
    );
    updated++;
  }
  return updated;
}

// Same idea for enabling avatar/PIN login — shared by the whole-school and
// selected-students variants.
async function enableAvatarLoginForStudentIds(studentIds) {
  const updated = [];
  for (const id of studentIds) {
    const pin = Math.floor(1000 + Math.random() * 9000).toString();
    const avatarSeed = `user-${id}`;
    await pool.query(
      `UPDATE users2
       SET pin = $1, avatar_seed = $2, login_type = 'avatar_pin', classroom_login_enabled = true
       WHERE id = $3`,
      [pin, avatarSeed, id]
    );
    updated.push(id);
  }
  return updated;
}

// Re-validates a submitted list of ids against the school + role + archive
// state server-side — the UI only ever offers valid ids, but a raw request
// shouldn't be trusted to have respected that.
async function getValidStudentIdsInSchool(schoolId, studentIds) {
  if (!Array.isArray(studentIds) || !studentIds.length) return [];
  const result = await pool.query(
    `SELECT u.id
     FROM users2 u
     JOIN user_school us ON us.user_id = u.id
     WHERE us.school_id = $1
       AND us.role_in_school = 'student'
       AND u.archived_at IS NULL
       AND u.id = ANY($2::int[])`,
    [schoolId, studentIds]
  );
  return result.rows.map((r) => r.id);
}

exports.bulkGenerateAvatars = async (req, res) => {
  const { schoolId } = req.params;

  try {
    const students = await pool.query(
      `
      SELECT u.id
      FROM users2 u
      JOIN user_school us
        ON us.user_id = u.id
      WHERE us.school_id = $1
      AND us.role_in_school = 'student'
      AND u.archived_at IS NULL
    `,
      [schoolId],
    );

    const updated = await generateAvatarsForStudentIds(students.rows.map((s) => s.id));

    res.json({
      success: true,
      message: `${updated} avatars generated`,
    });
  } catch (err) {
    console.error(err);

    res.status(500).json({
      success: false,
      message: "Bulk avatar generation failed",
    });
  }
};

// Same as bulkGenerateAvatars, but only for the student ids the admin
// actually checked in the Students tab.
exports.bulkGenerateAvatarsForSelected = async (req, res) => {
  const { schoolId } = req.params;
  const { studentIds } = req.body;

  try {
    const validIds = await getValidStudentIdsInSchool(schoolId, studentIds);
    if (!validIds.length) {
      return res.status(400).json({ success: false, message: "No valid students selected." });
    }

    const updated = await generateAvatarsForStudentIds(validIds);

    res.json({
      success: true,
      message: `${updated} avatar(s) generated for the selected students`,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: "Bulk avatar generation failed" });
  }
};

exports.enableAvatarPinLogin = async (req, res) => {
  const { userId } = req.params;

  try {
    const pin = Math.floor(1000 + Math.random() * 9000).toString();
    const avatarSeed = `user-${userId}`;

    const result = await pool.query(
      `
      UPDATE users2
      SET 
        pin = $1,
        avatar_seed = $2,
        login_type = 'avatar_pin',
        classroom_login_enabled = true
      WHERE id = $3
      RETURNING id, fullname, pin, avatar_seed
    `,
      [pin, avatarSeed, userId],
    );

    return res.json({
      success: true,
      message: "Avatar login enabled",
      user: result.rows[0],
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to enable avatar login" });
  }
};

exports.toggleAvatarLogin = async (req, res) => {
  const { userId } = req.params;

  try {
    // get current state
    const userRes = await pool.query(
      `SELECT classroom_login_enabled FROM users2 WHERE id = $1`,
      [userId],
    );

    if (!userRes.rows.length) {
      return res.status(404).json({ message: "User not found" });
    }

    const current = userRes.rows[0].classroom_login_enabled;

    let newState = !current;
    let pin = null;
    let avatarSeed = null;

    // IF TURNING ON → generate credentials
    if (newState) {
      pin = Math.floor(1000 + Math.random() * 9000).toString();
      avatarSeed = `user-${userId}`;
    }

    const result = await pool.query(
      `
      UPDATE users2
      SET 
        classroom_login_enabled = $1,
        pin = COALESCE($2, pin),
        avatar_seed = COALESCE($3, avatar_seed),
        login_type = CASE 
          WHEN $1 = true THEN 'avatar_pin'
          ELSE 'email'
        END
      WHERE id = $4
      RETURNING id, fullname, classroom_login_enabled, pin
    `,
      [newState, pin, avatarSeed, userId],
    );

    res.json({
      success: true,
      enabled: newState,
      user: result.rows[0],
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Toggle failed" });
  }
};

exports.bulkEnableAvatarLogin = async (req, res) => {
  const { schoolId } = req.params;

  try {
    const students = await pool.query(`
      SELECT u.id
      FROM users2 u
      JOIN user_school us ON us.user_id = u.id
      WHERE us.school_id = $1
      AND us.role_in_school = 'student'
      AND u.archived_at IS NULL
    `, [schoolId]);

    const updated = await enableAvatarLoginForStudentIds(students.rows.map((s) => s.id));

    res.json({
      success: true,
      message: `${updated.length} students enabled for avatar login`,
      updated
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Bulk enable failed" });
  }
};

// Same as bulkEnableAvatarLogin, but only for the student ids the admin
// actually checked in the Students tab.
exports.bulkEnableAvatarLoginForSelected = async (req, res) => {
  const { schoolId } = req.params;
  const { studentIds } = req.body;

  try {
    const validIds = await getValidStudentIdsInSchool(schoolId, studentIds);
    if (!validIds.length) {
      return res.status(400).json({ success: false, message: "No valid students selected." });
    }

    const updated = await enableAvatarLoginForStudentIds(validIds);

    res.json({
      success: true,
      message: `${updated.length} student(s) enabled for avatar login`,
      updated,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: "Bulk enable failed" });
  }
};

exports.migrateStudentLoginFeatures = async (req, res) => {
  try {
    const result = await pool.query(`
      UPDATE users2
      SET 
        login_type = COALESCE(login_type, 'email'),
        classroom_login_enabled = COALESCE(classroom_login_enabled, false),
        login_method = COALESCE(login_method, 'email')
      WHERE role = 'student'
    `);

    return res.json({
      success: true,
      message: "Student login fields migrated successfully",
      rowsUpdated: result.rowCount,
    });
  } catch (err) {
    console.error("Migration error:", err);
    res.status(500).json({ message: "Migration failed" });
  }
};

exports.addUserToSchool = async (req, res) => {
  const { schoolId } = req.params;
  const { username, email, phone, gender, dob, role, password } = req.body;
  const dobValue = dob && dob.trim() !== "" ? dob : null;
  const file = req.file;

  try {
    // check school exists
    const schoolCheck = await pool.query(
      "SELECT * FROM schools WHERE id = $1",
      [schoolId]
    );
    if (schoolCheck.rowCount === 0) {
      return res.status(400).json({ message: "Invalid School ID" });
    }
    const school = schoolCheck.rows[0];

    // Handle profile picture
    const profile_picture = file ? file.path : "/profile.webp";
    // Random per-account password when the admin leaves the field blank
    // — previously a fixed "12345678" for every such account, including
    // roles (teacher/school_admin) with no PIN-based login fallback.
    // Returned below (only when auto-generated) so the admin can still
    // hand it to the new user.
    const generatedPassword = password || generateDefaultPassword();
    const hashed = await bcrypt.hash(generatedPassword, 10);
    const created_at = new Date();
    let finalEmail = email;

    // auto-generate email if student & none provided
    if (role === "student" && (!email || email.trim() === "")) {
      const fullNameClean = username.replace(/\s+/g, "");
      const schoolFirstWord = school.name.split(" ")[0].toLowerCase();
      finalEmail = `${fullNameClean.toLowerCase()}@${schoolFirstWord}school.com`;
    }

    // Insert into users2
    const newUser = await pool.query(
      `INSERT INTO users2 (fullname, email, phone, gender, password, profile_picture, role, created_at, dob) 
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [
        username,
        finalEmail,
        phone,
        gender,
        hashed,
        profile_picture,
        role,
        created_at,
        dobValue,
      ]
    );

    // Link to school
    await pool.query(
      `INSERT INTO user_school (user_id, school_id, role_in_school, approved) VALUES ($1,$2,$3,$4)`,
      [newUser.rows[0].id, school.id, role, true] // ✅ auto-approved since admin adds directly
    );

    // Don't echo the password hash back to the client — it was already
    // being returned here for no reason (RETURNING * includes it).
    const { password: _omitHash, ...createdUser } = newUser.rows[0];

    return res.status(200).json({
      message: `${role} added successfully`,
      user: createdUser,
      // Only present when the admin left the password field blank —
      // lets the UI show/copy it once so it can actually be handed to
      // the new user, since it's random now rather than a known constant.
      ...(password ? {} : { generatedPassword }),
    });
  } catch (err) {
    console.error("❌ addUserToSchool error:", err.message);
    res.status(500).json({ message: "Internal server error" });
  }
};

// Search platform users NOT already in this school, to attach an existing
// account instead of creating a duplicate one via addUserToSchool above.
// Needed for e.g. a student who already has a platform account (maybe at
// another school already) being added to a second school/classroom — e.g.
// an online program — without spinning up a brand-new account for them.
exports.searchExistingUsersForSchool = async (req, res) => {
  const { schoolId } = req.params;
  const q = (req.query.q || "").trim();
  // A "student" search also has to match users2.role = 'user' — the
  // public signup flow (userController.js) only ever sets role='student'
  // when a School ID was given at signup; anyone who signed up without
  // one (exactly the "individual" learners this search exists to find)
  // is stored with the generic default role='user' instead. Teachers
  // don't have an equivalent self-signup-without-a-school path, so that
  // search stays strictly role='teacher'.
  const roles = req.query.role === "teacher" ? ["teacher"] : ["student", "user"];

  if (q.length < 2) {
    return res.json({ success: true, users: [] });
  }

  try {
    const schoolCheck = await pool.query("SELECT id FROM schools WHERE id = $1", [schoolId]);
    if (!schoolCheck.rowCount) {
      return res.status(400).json({ success: false, message: "Invalid School ID" });
    }

    const result = await pool.query(
      `SELECT u.id, u.fullname, u.email,
              (SELECT s2.name
               FROM user_school us2
               JOIN schools s2 ON s2.id = us2.school_id
               WHERE us2.user_id = u.id
               ORDER BY us2.joined_at DESC
               LIMIT 1) AS current_school_name
       FROM users2 u
       WHERE u.role = ANY($1::text[])
         AND u.archived_at IS NULL
         AND (u.fullname ILIKE $2 OR u.email ILIKE $2)
         AND NOT EXISTS (
           SELECT 1 FROM user_school us
           WHERE us.user_id = u.id AND us.school_id = $3
         )
       ORDER BY u.fullname
       LIMIT 20`,
      [roles, `%${q}%`, schoolId]
    );

    res.json({ success: true, users: result.rows });
  } catch (err) {
    console.error("❌ searchExistingUsersForSchool error:", err.message);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
};

// Attaches an existing platform account to this school/classroom, as an
// alternative to addUserToSchool (which always creates a brand-new
// account). user_school has a UNIQUE(user_id, school_id) constraint, so a
// user re-added to a school they already have a (possibly unapproved or
// differently-classroomed) row for gets that row updated instead of a
// duplicate-key error.
exports.addExistingUserToSchool = async (req, res) => {
  const { schoolId } = req.params;
  const { user_id, classroom_id, role_in_school } = req.body;
  const role = role_in_school === "teacher" ? "teacher" : "student";

  try {
    const schoolCheck = await pool.query("SELECT id FROM schools WHERE id = $1", [schoolId]);
    if (!schoolCheck.rowCount) {
      return res.status(400).json({ success: false, message: "Invalid School ID" });
    }

    const userCheck = await pool.query("SELECT id, fullname FROM users2 WHERE id = $1", [user_id]);
    if (!userCheck.rowCount) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    let classroomId = null;
    if (classroom_id) {
      const classroomCheck = await pool.query(
        "SELECT id FROM classrooms WHERE id = $1 AND school_id = $2",
        [classroom_id, schoolId]
      );
      if (!classroomCheck.rowCount) {
        return res.status(400).json({ success: false, message: "That classroom doesn't belong to this school" });
      }
      classroomId = classroom_id;
    }

    await pool.query(
      `INSERT INTO user_school (user_id, school_id, classroom_id, role_in_school, approved)
       VALUES ($1, $2, $3, $4, true)
       ON CONFLICT (user_id, school_id)
       DO UPDATE SET classroom_id = EXCLUDED.classroom_id,
                      role_in_school = EXCLUDED.role_in_school,
                      approved = true`,
      [user_id, schoolId, classroomId, role]
    );

    // A student's dashboard only shows classroom-linked courses
    // (classroom_courses) once they're school-linked, completely
    // independent of whatever they already had via course_enrollments
    // (the self-serve/independent-learner path) — see
    // studentController.js's isSchoolLinked branch. Without this, an
    // existing student with real in-progress course_enrollments would
    // see their courses vanish the moment they're attached to a fresh
    // classroom with no courses assigned yet. Mirrors their own existing
    // enrollments into the classroom so nothing they already had access
    // to disappears; harmless/no-op for a classroom that already has
    // those courses (ON CONFLICT DO NOTHING).
    if (classroomId && role === "student") {
      await pool.query(
        `INSERT INTO classroom_courses (classroom_id, course_id)
         SELECT $1, ce.course_id FROM course_enrollments ce WHERE ce.user_id = $2
         ON CONFLICT (classroom_id, course_id) DO NOTHING`,
        [classroomId, user_id]
      );

      // classroom_courses alone isn't enough — a school only actually
      // "offers" a course once it's also in school_courses (what the
      // admin's "Courses Assigned to This School" panel and the
      // school-admin's own course picker read); without this a course
      // that's genuinely accessible to the student via their classroom
      // would still show the school as not offering it at all.
      // term_id left NULL — "authorized regardless of term", the same
      // meaning an admin's own no-term course assignment has.
      await pool.query(
        `INSERT INTO school_courses (school_id, course_id, term_id)
         SELECT $1, ce.course_id, NULL FROM course_enrollments ce WHERE ce.user_id = $2
         AND NOT EXISTS (
           SELECT 1 FROM school_courses sc
           WHERE sc.school_id = $1 AND sc.course_id = ce.course_id AND COALESCE(sc.term_id, 0) = 0
         )`,
        [schoolId, user_id]
      );
    }

    res.json({ success: true, message: `${userCheck.rows[0].fullname} added to this school.` });
  } catch (err) {
    console.error("❌ addExistingUserToSchool error:", err.message);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
};

exports.platformBulkAddUsers = async (req, res) => {
  try {
    const { schoolId } = req.params;

    if (!req.file) {
      return res.json({ success: false, message: "No file uploaded" });
    }

    // ✅ Check school
    const schoolRes = await pool.query("SELECT * FROM schools WHERE id = $1", [
      schoolId,
    ]);

    if (!schoolRes.rows.length) {
      return res.json({ success: false, message: "Invalid school" });
    }

    const school = schoolRes.rows[0];
    const schoolFirstWord = school.name
      .split(" ")[0]
      .replace(/[^a-zA-Z]/g, "")
      .toLowerCase();

    const students = [];
    const errors = [];
    const createdCredentials = [];
    let successCount = 0;

    // ✅ Normalize keys (fix headers like " Full Name ", "GENDER", etc.)
    const normalize = (obj) => {
      const newObj = {};
      for (let key in obj) {
        newObj[key.trim().toLowerCase()] = obj[key]?.trim();
      }
      return newObj;
    };

    fs.createReadStream(req.file.path)
      .pipe(csv())
      .on("data", (row) => {
        const cleanRow = normalize(row);

        // ❌ Skip completely empty rows
        if (Object.values(cleanRow).every((v) => !v)) return;

        students.push(cleanRow);
      })
      .on("end", async () => {
        for (const [index, s] of students.entries()) {
          try {
            console.log("Processing row:", s);

            // ✅ Flexible fields
            const name = s.fullname || s.name || s["full name"];
            const genderRaw = s.gender;
            const role = s.role ? s.role.toLowerCase() : "student";

            if (!name || !genderRaw) {
              errors.push(`Row ${index + 1}: Missing fullname or gender`);
              continue;
            }

            // ✅ Normalize gender
            const genderLower = genderRaw.toLowerCase();
            const gender =
              genderLower === "male"
                ? "Male"
                : genderLower === "female"
                  ? "Female"
                  : "Not Specified";

            const cleanName = name.toLowerCase().replace(/\s+/g, "");

            let email = s.email;

            // ✅ Auto email
            if (!email && role === "student") {
              email = `${cleanName}@${schoolFirstWord}school.com`;
            }

            if (!email) {
              errors.push(`Row ${index + 1}: Email is required`);
              continue;
            }

            // Random per-account password — was a fixed "12345678" for
            // every row (any role, not just students), returned below so
            // the admin can still distribute credentials.
            const rowPassword = generateDefaultPassword();
            const hashedPassword = await bcrypt.hash(rowPassword, 10);

            const userRes = await pool.query(
              `INSERT INTO users2 (fullname, email, password, role, gender)
               VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (email) DO NOTHING
               RETURNING id`,
              [name, email, hashedPassword, role, gender],
            );

            // ❌ Detect duplicate email
            if (userRes.rows.length === 0) {
              errors.push(`Row ${index + 1}: Email already exists (${email})`);
              continue;
            }

            const userId = userRes.rows[0].id;

            await pool.query(
              `INSERT INTO user_school (user_id, school_id, role_in_school, approved)
               VALUES ($1, $2, $3, true)
               ON CONFLICT DO NOTHING`,
              [userId, schoolId, role],
            );

            createdCredentials.push({ fullname: name, email, role, password: rowPassword });
            successCount++;
          } catch (err) {
            console.error(err);
            errors.push(`Row ${index + 1}: ${err.message}`);
          }
        }

        // Delete the uploaded CSV now that it's been fully read — was
        // never cleaned up before (unbounded size/type before this fix),
        // leaving every bulk-import file permanently in uploads/.
        fs.unlink(req.file.path, () => {});

        // ✅ Final response
        if (errors.length > 0) {
          return res.json({
            success: false,
            message: `${successCount} users uploaded, some failed`,
            errors,
            createdCredentials,
          });
        }

        res.json({
          success: true,
          message: `${successCount} users uploaded successfully`,
          createdCredentials,
        });
      });
  } catch (err) {
    console.error(err);
    res.json({ success: false, message: "Bulk upload failed" });
  }
};

exports.updateUserInSchool = async (req, res) => {
  const { userId } = req.params;
  const { username, phone, gender, dob, password } = req.body;
  const file = req.file;

  try {
    const updates = [];
    const values = [];
    let idx = 1;

    if (username) {
      updates.push(`fullname = $${idx++}`);
      values.push(username);
    }
    if (phone) {
      updates.push(`phone = $${idx++}`);
      values.push(phone);
    }
    if (gender) {
      updates.push(`gender = $${idx++}`);
      values.push(gender);
    }
    if (dob) {
      updates.push(`dob = $${idx++}`);
      values.push(dob);
    }
    if (password) {
      const hashed = await bcrypt.hash(password, 10);
      updates.push(`password = $${idx++}`);
      values.push(hashed);
    }
    if (file) {
      updates.push(`profile_picture = $${idx++}`);
      values.push(file.path);
    }

    if (updates.length === 0) {
      return res.status(400).json({ message: "No fields to update" });
    }

    values.push(userId);

    const result = await pool.query(
      `UPDATE users2 SET ${updates.join(", ")} WHERE id = $${idx} RETURNING *`,
      values
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ message: "User not found" });
    }

    return res
      .status(200)
      .json({ message: "User updated successfully", user: result.rows[0] });
  } catch (err) {
    console.error("❌ updateUserInSchool error:", err.message);
    res.status(500).json({ message: "Internal server error" });
  }
};

// Archives the account (see services/archiveService.js) rather than
// deleting it — deliberately no longer touches user_school, since
// archiving should preserve the membership record for a later restore,
// not sever it the way the old hard delete did.
exports.deleteUserFromSchool = async (req, res) => {
  const { userId } = req.params;

  try {
    const item = await archiveService.archive("user", userId, req.session?.user?.id);

    if (!item) {
      return res.status(404).json({ message: "User not found" });
    }

    await logActivityForUser(req, "User archived", `id: ${userId}`);
    return res.status(200).json({ message: "User archived successfully" });
  } catch (err) {
    console.error("❌ deleteUserFromSchool error:", err.message);
    res.status(500).json({ message: "Internal server error" });
  }
};

exports.addStudentsToClassroom = async (req, res) => {
  const classroomId = parseInt(req.params.id, 10);
  let { student_ids } = req.body;

  if (!student_ids) {
    return res
      .status(400)
      .json({ success: false, message: "No students selected." });
  }

  if (!Array.isArray(student_ids)) {
    student_ids = [student_ids];
  }

  student_ids = student_ids
    .map((id) => parseInt(id, 10))
    .filter((id) => !isNaN(id));

  if (student_ids.length === 0) {
    return res
      .status(400)
      .json({ success: false, message: "No valid students selected." });
  }

  try {
    // get school id from classroom
    const schoolResult = await pool.query(
      `SELECT school_id FROM classrooms WHERE id = $1`,
      [classroomId]
    );
    const schoolId = schoolResult.rows[0]?.school_id;

    if (!schoolId) {
      return res
        .status(404)
        .json({ success: false, message: "Classroom not found" });
    }

    // verify students belong to this school and are still active there
    const studentResult = await pool.query(
      `SELECT u.id, u.fullname, u.email
       FROM users2 u
       JOIN user_school us ON u.id = us.user_id
       WHERE u.id = ANY($1::int[])
         AND us.school_id = $2
         AND us.role_in_school = 'student'
         AND us.is_active = true
         AND u.archived_at IS NULL`,
      [student_ids, schoolId]
    );

    if (studentResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "No valid students found in this school.",
      });
    }

    // assign
    await pool.query(
      `UPDATE user_school
       SET classroom_id = $1
       WHERE user_id = ANY($2::int[])
         AND school_id = $3
         AND role_in_school = 'student'`,
      [classroomId, student_ids, schoolId]
    );

    // Keep student_term_enrollments.classroom_id (the term-scoped
    // snapshot classroom analytics and term-filtered views actually
    // read — see classroomTermAnalyticsService.js, getTermStudents)
    // in sync with the live reassignment above, for the school's
    // currently active term only. That snapshot is otherwise only ever
    // written once, at assignStudentsToTerm time, so a later classroom
    // change here would silently go stale there forever without this —
    // a past/ended term's enrollment is deliberately left untouched,
    // since it's meant to record where the student actually was then.
    await pool.query(
      `UPDATE student_term_enrollments ste
       SET classroom_id = $1
       FROM academic_terms t
       WHERE ste.term_id = t.id
         AND t.school_id = $2
         AND t.is_active = true
         AND t.archived_at IS NULL
         AND ste.student_id = ANY($3::int[])`,
      [classroomId, schoolId, student_ids]
    );

    // ✅ fetch unassigned students after update
    const unassignedResult = await pool.query(
      `SELECT u.id, u.fullname, u.email
       FROM users2 u
       JOIN user_school us ON u.id = us.user_id
       WHERE us.school_id = $1
         AND us.role_in_school = 'student'
         AND us.classroom_id IS NULL
         AND us.is_active = true
         AND u.archived_at IS NULL
       ORDER BY u.fullname`,
      [schoolId]
    );

    return res.json({
      success: true,
      message: "Students assigned successfully",
      assigned: studentResult.rows,
      unassigned: unassignedResult.rows, // 👈 send back fresh dropdown list
    });
  } catch (err) {
    console.error("Error assigning students to classroom:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

exports.assignUsersToClassroom = async (req, res) => {
  const classroomId = parseInt(req.params.id, 10);
  let { user_ids, role, term_id } = req.body;
  term_id = term_id ? parseInt(term_id, 10) : null;

  if (!user_ids) {
    return res
      .status(400)
      .json({ success: false, message: "No users selected." });
  }

  if (!Array.isArray(user_ids)) user_ids = [user_ids];
  user_ids = user_ids.map((id) => parseInt(id, 10)).filter((id) => !isNaN(id));

  if (user_ids.length === 0) {
    return res
      .status(400)
      .json({ success: false, message: "No valid users selected." });
  }

  try {
    // ✅ 1. Get school id from classroom
    const schoolResult = await pool.query(
      `SELECT school_id FROM classrooms WHERE id = $1`,
      [classroomId]
    );
    const schoolId = schoolResult.rows[0]?.school_id;
    if (!schoolId) {
      return res
        .status(404)
        .json({ success: false, message: "Classroom not found" });
    }

    if (role === "instructor") {
      // Only assign instructors to classroom_instructors (no user_school insert)
      await pool.query(
        `
    INSERT INTO classroom_instructors (classroom_id, instructor_id)
    SELECT $1, u.id
    FROM users2 u
    WHERE u.id = ANY($2::int[]) AND u.archived_at IS NULL
    ON CONFLICT (classroom_id, instructor_id) DO NOTHING
    `,
        [classroomId, user_ids]
      );

      // Fetch all instructor users & their assigned classrooms (if any)
      const instructorsResult = await pool.query(
        `
    SELECT
      u.id,
      u.fullname AS full_name,
      u.email,
      COALESCE(string_agg(DISTINCT c.name, ', '), 'Not yet assigned') AS classrooms
    FROM users2 u
    LEFT JOIN classroom_instructors ci ON ci.instructor_id = u.id
    LEFT JOIN classrooms c ON ci.classroom_id = c.id
    WHERE u.role = 'instructor' AND u.archived_at IS NULL
    GROUP BY u.id, u.fullname, u.email
    ORDER BY u.fullname
    `
      );

      return res.json({
        success: true,
        message: "Instructors assigned successfully",
        instructors: instructorsResult.rows,
      });
    } else if (role === "teacher") {
      // Teachers, like instructors, can be in more than one classroom —
      // their real assignment lives in classroom_teachers, never in
      // user_school.classroom_id (that column is a single-classroom slot
      // only meaningful for students; see the self-healing backfill note
      // in models/initTables.js for why writing it for a teacher here
      // used to silently break their dashboard, which only ever reads
      // classroom_teachers).
      const teacherCheck = await pool.query(
        `SELECT u.id FROM users2 u
         JOIN user_school us ON u.id = us.user_id
         WHERE u.id = ANY($1::int[])
           AND us.school_id = $2
           AND us.role_in_school = 'teacher'
           AND us.is_active = true
           AND u.archived_at IS NULL`,
        [user_ids, schoolId]
      );
      const validTeacherIds = teacherCheck.rows.map((r) => r.id);
      if (validTeacherIds.length === 0) {
        return res.status(404).json({ success: false, message: "No valid teachers found in this school." });
      }

      await pool.query(
        `INSERT INTO classroom_teachers (classroom_id, teacher_id)
         SELECT $1, t FROM UNNEST($2::int[]) AS t
         ON CONFLICT (classroom_id, teacher_id) DO NOTHING`,
        [classroomId, validTeacherIds]
      );

      const teachersAfter = await pool.query(
        `SELECT u.id, u.fullname AS full_name, u.email,
                COALESCE(string_agg(DISTINCT c.name, ', ' ORDER BY c.name), 'Not yet assigned') AS classrooms
         FROM users2 u
         LEFT JOIN classroom_teachers ct ON ct.teacher_id = u.id
         LEFT JOIN classrooms c ON c.id = ct.classroom_id AND c.school_id = $1
         WHERE u.id = ANY($2::int[])
         GROUP BY u.id, u.fullname, u.email`,
        [schoolId, validTeacherIds]
      );

      return res.json({
        success: true,
        message: "Teachers assigned successfully",
        teachers: teachersAfter.rows,
      });
    } else {
      // ✅ Students (single classroom only)
      const userResult = await pool.query(
        `SELECT u.id, u.fullname, u.email
         FROM users2 u
         JOIN user_school us ON u.id = us.user_id
         WHERE u.id = ANY($1::int[])
           AND us.school_id = $2
           AND us.role_in_school = $3
           AND us.is_active = true
           AND u.archived_at IS NULL`,
        [user_ids, schoolId, role]
      );

      if (userResult.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: `No valid ${role}s found in this school.`,
        });
      }

      // Update their classroom_id (one per user)
      await pool.query(
        `UPDATE user_school
         SET classroom_id = $1
         WHERE user_id = ANY($2::int[])
           AND school_id = $3
           AND role_in_school = $4`,
        [classroomId, user_ids, schoolId, role]
      );

      // Students only: keep student_term_enrollments.classroom_id (the
      // snapshot classroom analytics and term-filtered views actually
      // read) in sync with the live assignment above — see the matching
      // comment in addStudentsToClassroom for why this is needed. Prefer
      // the explicit term_id the admin was actually working in (sent by
      // the Classrooms tab's "Assigning students from term" picker, and
      // by the single-user assign modal via the page's global term
      // filter) over guessing "the active term" — a newly created or
      // backfilled term's is_active flag doesn't always match what the
      // term dropdown's date-computed "(active)" label implies, which
      // silently no-opped this sync for any term where the two disagree.
      if (role === "student") {
        if (term_id) {
          await pool.query(
            `UPDATE student_term_enrollments ste
             SET classroom_id = $1
             WHERE ste.term_id = $2
               AND ste.school_id = $3
               AND ste.student_id = ANY($4::int[])`,
            [classroomId, term_id, schoolId, user_ids]
          );
        } else {
          await pool.query(
            `UPDATE student_term_enrollments ste
             SET classroom_id = $1
             FROM academic_terms t
             WHERE ste.term_id = t.id
               AND t.school_id = $2
               AND t.is_active = true
               AND t.archived_at IS NULL
               AND ste.student_id = ANY($3::int[])`,
            [classroomId, schoolId, user_ids]
          );
        }
      }

      // Fetch unassigned users of this role
      const unassignedResult = await pool.query(
        `SELECT u.id, u.fullname, u.email
         FROM users2 u
         JOIN user_school us ON u.id = us.user_id
         WHERE us.school_id = $1
           AND us.role_in_school = $2
           AND us.classroom_id IS NULL
           AND us.is_active = true
           AND u.archived_at IS NULL
         ORDER BY u.fullname`,
        [schoolId, role]
      );

      return res.json({
        success: true,
        message: `${role}s assigned successfully`,
        assigned: userResult.rows.map((r) => ({
          ...r,
          classroom_id: classroomId,
        })),
        unassigned: unassignedResult.rows,
      });
    }
  } catch (err) {
    console.error(`Error assigning ${role}s to classroom:`, err);
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

// Flip a student's (or other role's) active status at this school. A
// student marked inactive (graduated, withdrawn, etc.) stops appearing in
// the classroom/term assignment pickers and login-card exports, without
// deleting their account or history — see the two candidate-list
// endpoints and downloadStudentLoginCards below, all of which filter on
// this same column.
exports.toggleUserActiveStatus = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  const schoolId = parseInt(req.params.schoolId, 10);
  const userId = parseInt(req.params.userId, 10);

  try {
    const result = await pool.query(
      `UPDATE user_school
       SET is_active = NOT is_active
       WHERE user_id = $1 AND school_id = $2
       RETURNING is_active`,
      [userId, schoolId]
    );

    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: "Membership not found." });
    }

    return res.json({ success: true, is_active: result.rows[0].is_active });
  } catch (err) {
    console.error("toggleUserActiveStatus error:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

// Active students at this school, enrolled in the given term, not
// currently assigned to ANY classroom — the actual candidate list for the
// classroom-assignment picker (replaces the old school.students-derived
// client-side filter, which never worked — see school-details.ejs).
exports.getClassroomCandidates = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  const schoolId = parseInt(req.params.schoolId, 10);
  const termId = parseInt(req.params.termId, 10);
  // Default (no param, or "false"): only genuinely unassigned students —
  // the safe default this was built with. ?include_assigned=true opt-in
  // also returns students already in another classroom (labeled with
  // that classroom's name), for the real, legitimate case of moving
  // students into a newly-created section/classroom mid-term — a school
  // with every student in this term already assigned somewhere would
  // otherwise have no way to do that through this picker at all.
  const includeAssigned = req.query.include_assigned === "true";

  try {
    const result = await pool.query(
      `SELECT u.id, u.fullname, u.email, us.classroom_id, c.name AS current_classroom_name
       FROM student_term_enrollments ste
       JOIN user_school us ON us.user_id = ste.student_id AND us.school_id = ste.school_id
       JOIN users2 u ON u.id = ste.student_id
       LEFT JOIN classrooms c ON c.id = us.classroom_id
       WHERE ste.term_id = $1
         AND us.school_id = $2
         AND us.is_active = true
         AND u.archived_at IS NULL
         ${includeAssigned ? "" : "AND us.classroom_id IS NULL"}
       ORDER BY u.fullname`,
      [termId, schoolId]
    );
    return res.json({ success: true, students: result.rows });
  } catch (err) {
    console.error("getClassroomCandidates error:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

// Active students at this school NOT already enrolled in the given term —
// the candidate list for the "assign students to term" modal.
exports.getTermCandidates = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  const schoolId = parseInt(req.params.schoolId, 10);
  const termId = parseInt(req.params.termId, 10);

  try {
    const result = await pool.query(
      `SELECT u.id, u.fullname, u.email
       FROM users2 u
       JOIN user_school us ON u.id = us.user_id
       WHERE us.school_id = $1
         AND us.role_in_school = 'student'
         AND us.is_active = true
         AND u.archived_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM student_term_enrollments ste
           WHERE ste.student_id = u.id AND ste.term_id = $2
         )
       ORDER BY u.fullname`,
      [schoolId, termId]
    );
    return res.json({ success: true, students: result.rows });
  } catch (err) {
    console.error("getTermCandidates error:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

exports.createTerm = async (req, res) => {
  try {
    const {
      school_id, name, start_date, end_date, price_per_student, plan_id, addon_plan_ids,
      discount_type, discount_value, discount_reason,
    } = req.body;

    // deactivate old terms
    await pool.query(
      "UPDATE academic_terms SET is_active = false WHERE school_id = $1",
      [school_id],
    );

    // create term
    const termResult = await pool.query(
      `INSERT INTO academic_terms
       (school_id, name, start_date, end_date, is_active)
       VALUES ($1, $2, $3, $4, true)
       RETURNING id`,
      [school_id, name, start_date, end_date],
    );

    const termId = termResult.rows[0].id;

    // count students (initially 0)
    const studentCount = 0;

    const totalAmount = studentCount * price_per_student;

    // ✅ create quote automatically
    // plan_id is a soft, optional reference to which rate-card tier (if
    // any) this quote started from — pure bookkeeping, never enforced;
    // price_per_student above (not the plan) is still the real charge.
    // discount_type/value/reason let a school be onboarded with a
    // negotiated discount from day one (see services/quoteCalcService.js).
    const normalizedDiscountType = ["percent", "flat", "addons_included"].includes(discount_type) ? discount_type : "none";
    // Stored value is irrelevant for "addons_included" — the discount is
    // always the live add-on total, never a fixed number — so zero it to
    // avoid storing a stray figure that doesn't mean anything.
    const normalizedDiscountValue = normalizedDiscountType === "addons_included" ? 0 : Number(discount_value) || 0;
    const quoteResult = await pool.query(
      `INSERT INTO quotes
       (school_id, term_id, price_per_student, total_students, total_amount, status, plan_id,
        discount_type, discount_value, discount_reason)
       VALUES ($1, $2, $3, $4, $5, 'unpaid', $6, $7, $8, $9)
       RETURNING id`,
      [
        school_id, termId, price_per_student, studentCount, totalAmount, plan_id || null,
        normalizedDiscountType, normalizedDiscountValue, discount_reason || null,
      ],
    );
    const quoteId = quoteResult.rows[0].id;

    // Stack any selected add-ons (Gadget Support, Internet Support, Laptop
    // Rental, etc.) onto this quote. Flat add-ons arrive via checked
    // addon_plan_ids (an array when 2+ are checked, a bare string when
    // only one is — Express doesn't normalize that for same-name
    // checkboxes). Quantity-based add-ons have no checkbox at all — the
    // view renders a number input named `addon_qty_<planId>` directly, so
    // any such field with a value > 0 means that add-on is selected.
    const flatAddonIds = Array.isArray(addon_plan_ids)
      ? addon_plan_ids
      : addon_plan_ids
      ? [addon_plan_ids]
      : [];
    const quantityAddonIds = Object.keys(req.body)
      .filter((key) => key.startsWith("addon_qty_") && Number(req.body[key]) > 0)
      .map((key) => key.replace("addon_qty_", ""));
    const addonIds = [...new Set([...flatAddonIds, ...quantityAddonIds])];
    for (const addonId of addonIds) {
      await attachAddonToQuote(quoteId, addonId, req.body[`addon_qty_${addonId}`]);
    }

    await recalcAndPersistQuoteTotal(quoteId);

    res.redirect(`/admin/schools/${school_id}`);
  } catch (err) {
    console.error(err);
    res.status(500).send("Error creating term");
  }
};

// Archives the term instead of an immediate delete — see
// services/archiveService.js. Permanent deletion is a separate, later,
// admin-only action from /admin/archive.
exports.deleteTerm = async (req, res) => {
  const { id } = req.params;

  await archiveService.archive("term", id, req.session?.user?.id);

  res.sendStatus(200);
};

exports.updateTerm = async (req, res) => {
  const { id } = req.params;
  const {
    name, start_date, end_date, price_per_student,
    discount_type, discount_value, discount_reason, addon_plan_ids, addon_quantities,
  } = req.body;

  const price = parseFloat(price_per_student) || 0;
  const normalizedDiscountType = ["percent", "flat", "addons_included"].includes(discount_type) ? discount_type : "none";
  const normalizedDiscountValue = normalizedDiscountType === "addons_included" ? 0 : Number(discount_value) || 0;

  await pool.query(
    `UPDATE academic_terms
     SET name=$1, start_date=$2, end_date=$3
     WHERE id=$4`,
    [name, start_date, end_date, id],
  );

  const quoteRes = await pool.query(
    `UPDATE quotes
     SET price_per_student = $1::numeric,
         discount_type = $2,
         discount_value = $3,
         discount_reason = $4
     WHERE term_id = $5
     RETURNING id`,
    [price, normalizedDiscountType, normalizedDiscountValue, discount_reason || null, id],
  );
  const quoteId = quoteRes.rows[0]?.id;

  if (quoteId) {
    // Re-sync add-ons to exactly the selected set — delete-all-then-
    // reinsert-selected, snapshotting the add-on's CURRENT price/free
    // allowance/per-extra-unit price (same semantics as createTerm;
    // simplest correct approach for a low-frequency admin action).
    // addon_plan_ids/addon_quantities arrive as JSON from the edit
    // form's fetch body — addon_quantities keyed by plan id, only
    // present for quantity-based add-ons.
    await pool.query("DELETE FROM quote_addons WHERE quote_id = $1", [quoteId]);
    const addonIds = Array.isArray(addon_plan_ids) ? addon_plan_ids : [];
    for (const addonId of addonIds) {
      await attachAddonToQuote(quoteId, addonId, addon_quantities?.[addonId]);
    }

    await recalcAndPersistQuoteTotal(quoteId);
  }

  res.sendStatus(200);
};

// Marking a term "ended" bulk-generates and persists every report for
// it — a full-class report per classroom, plus an individual report for
// every student enrolled in that term — so they're all ready for the
// school admin to view at once (see schoolAdminController.js's
// loadSection "terms" branch, which gates on academic_terms.is_ended).
//
// Runs as a detached background job rather than inside the triggering
// request: generating one report already takes tens of seconds
// (Puppeteer), and a school with several classrooms/dozens of students
// could take minutes total — long enough to risk the admin's browser
// timing out or them thinking it hung. The route below starts the job
// and responds immediately with "in_progress"; the admin UI polls
// getEndTermStatus for progress. There's no job queue in this codebase
// (no Redis/Bull), so progress lives on the academic_terms row itself —
// if the server process restarts mid-job, the row is left stuck at
// "in_progress" and the admin would need to press the button again
// (harmless: saveReport's upsert means re-running just overwrites
// whatever was already generated).
async function runEndTermJob(termId, schoolId, userId) {
  try {
    const classroomsRes = await pool.query(
      `SELECT DISTINCT c.id, c.name
       FROM student_term_enrollments ste
       JOIN classrooms c ON c.id = ste.classroom_id
       WHERE ste.term_id = $1`,
      [termId],
    );

    // Total unit of work = one class report per classroom + one report
    // per enrolled student, known up front so progress (x of y) is
    // meaningful from the first poll rather than growing as we go.
    const enrollmentCountRes = await pool.query(
      `SELECT COUNT(*) AS count FROM student_term_enrollments WHERE term_id = $1`,
      [termId],
    );
    const total = classroomsRes.rows.length + Number(enrollmentCountRes.rows[0].count);

    await pool.query(
      `UPDATE academic_terms
       SET report_generation_status = 'in_progress',
           report_generation_total = $1,
           report_generation_completed = 0,
           report_generation_errors = '{}',
           report_generation_ready_names = '{}'
       WHERE id = $2`,
      [total, termId],
    );

    const errors = [];
    let completed = 0;
    // `label` is only passed once a report actually generated
    // successfully — the admin UI's "ready so far" list is meant to show
    // what's actually ready to view, not items that failed (those still
    // count toward `completed`/progress via the errors array above, just
    // not toward this list).
    const bumpProgress = async (label) => {
      completed += 1;
      if (label) {
        await pool.query(
          `UPDATE academic_terms
           SET report_generation_completed = $1,
               report_generation_ready_names = array_append(report_generation_ready_names, $2)
           WHERE id = $3`,
          [completed, label, termId],
        );
      } else {
        await pool.query(
          `UPDATE academic_terms SET report_generation_completed = $1 WHERE id = $2`,
          [completed, termId],
        );
      }
    };

    for (const classroom of classroomsRes.rows) {
      let classReportLabel = null;
      try {
        const classReport = await generateClassReport(schoolId, classroom.id, termId);
        await saveReport({
          schoolId,
          classroomId: classroom.id,
          termId,
          studentId: null,
          pdfBuffer: fs.readFileSync(classReport.pdf),
          filename: path.basename(classReport.pdf),
          generatedByUserId: userId,
        });
        classReportLabel = `${classroom.name} — Class Report`;
      } catch (err) {
        console.error(`endTerm: failed to generate class report for classroom ${classroom.id}:`, err);
        errors.push(`Classroom "${classroom.name}": ${err.message}`);
      }
      await bumpProgress(classReportLabel);

      const studentsRes = await pool.query(
        `SELECT ste.student_id, u.fullname
         FROM student_term_enrollments ste
         JOIN users2 u ON u.id = ste.student_id
         WHERE ste.term_id = $1 AND ste.classroom_id = $2`,
        [termId, classroom.id],
      );

      for (const { student_id: studentId, fullname } of studentsRes.rows) {
        let studentLabel = null;
        try {
          const studentReport = await generateStudentReport(schoolId, classroom.id, termId, studentId);
          await saveReport({
            schoolId,
            classroomId: classroom.id,
            termId,
            studentId,
            pdfBuffer: fs.readFileSync(studentReport.pdf),
            filename: path.basename(studentReport.pdf),
            generatedByUserId: userId,
          });
          studentLabel = fullname;
        } catch (err) {
          console.error(`endTerm: failed to generate student report for student ${studentId}:`, err);
          errors.push(`Student ID ${studentId}: ${err.message}`);
        }
        await bumpProgress(studentLabel);
      }
    }

    await pool.query(
      `UPDATE academic_terms
       SET is_ended = true, ended_at = NOW(), ended_by = $1,
           report_generation_status = 'done', report_generation_errors = $2
       WHERE id = $3`,
      [userId, errors, termId],
    );
  } catch (err) {
    console.error("endTerm background job failed:", err);
    await pool.query(
      `UPDATE academic_terms SET report_generation_status = 'failed', report_generation_errors = $1 WHERE id = $2`,
      [[err.message], termId],
    ).catch(() => {});
  }
}

exports.endTerm = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return res.status(403).json({ success: false, message: "Access denied" });
  }

  const { id: termId } = req.params;

  try {
    const termRes = await pool.query(
      "SELECT id, school_id, report_generation_status FROM academic_terms WHERE id = $1",
      [termId],
    );
    const term = termRes.rows[0];
    if (!term) {
      return res.status(404).json({ success: false, message: "Term not found" });
    }
    if (term.report_generation_status === "in_progress") {
      return res.status(409).json({ success: false, message: "Report generation is already in progress for this term" });
    }

    // Fire-and-forget — deliberately not awaited, see runEndTermJob's
    // comment above for why.
    runEndTermJob(termId, term.school_id, req.session.user.id);

    res.json({ success: true, status: "in_progress" });
  } catch (err) {
    console.error("Error starting endTerm job:", err);
    res.status(500).json({ success: false, message: "Error starting report generation" });
  }
};

exports.getEndTermStatus = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return res.status(403).json({ success: false, message: "Access denied" });
  }

  const { id: termId } = req.params;
  try {
    const result = await pool.query(
      `SELECT report_generation_status AS status, report_generation_total AS total,
              report_generation_completed AS completed, report_generation_errors AS errors,
              report_generation_ready_names AS "readyNames",
              is_ended, ended_at
       FROM academic_terms WHERE id = $1`,
      [termId],
    );
    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: "Term not found" });
    }
    res.json({ success: true, ...result.rows[0] });
  } catch (err) {
    console.error("Error fetching endTerm status:", err);
    res.status(500).json({ success: false, message: "Error fetching status" });
  }
};

exports.removeStudentFromTerm = async (req, res) => {
  const { termId, studentId } = req.params;

  await pool.query(
    "DELETE FROM student_term_enrollments WHERE term_id=$1 AND student_id=$2",
    [termId, studentId]
  );

  res.sendStatus(200);
};

exports.getTermStudents = async (req, res) => {
  const { termId } = req.params;

  const result = await pool.query(
    `
    SELECT
      u.id,
      u.fullname,
      u.email,
      c.name AS classroom,
      q.price_per_student,
      q.total_amount,
      q.status,
      ts.exempt_from_billing
    FROM student_term_enrollments ts
    JOIN users2 u ON ts.student_id = u.id
    LEFT JOIN classrooms c ON c.id = ts.classroom_id
    LEFT JOIN quotes q ON q.term_id = ts.term_id
    WHERE ts.term_id = $1
    ORDER BY u.fullname
  `,
    [termId],
  );

  res.json(result.rows);
};

// Toggles whether this student is counted/listed on this term's school
// quote/invoice — see the exempt_from_billing comment in
// models/initTables.js. Doesn't touch enrollment/classroom/access at
// all, and immediately recalculates the term's quote (if it has one) so
// the stored total_students/total_amount/balance don't go stale until
// something else happens to trigger a recalc.
exports.toggleTermStudentExemption = async (req, res) => {
  const { termId, studentId } = req.params;

  try {
    const result = await pool.query(
      `UPDATE student_term_enrollments
       SET exempt_from_billing = NOT COALESCE(exempt_from_billing, false)
       WHERE term_id = $1 AND student_id = $2
       RETURNING exempt_from_billing`,
      [termId, studentId]
    );
    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: "Student is not enrolled in this term." });
    }

    const quoteRes = await pool.query(`SELECT id FROM quotes WHERE term_id = $1`, [termId]);
    if (quoteRes.rows.length) {
      await recalcAndPersistQuoteTotal(quoteRes.rows[0].id);
    }

    res.json({ success: true, exempt_from_billing: result.rows[0].exempt_from_billing });
  } catch (err) {
    console.error("toggleTermStudentExemption error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

exports.assignStudentsToTerm = async (req, res) => {
  try {
    const { school_id, student_ids, term_id } = req.body;

    if (!student_ids || student_ids.length === 0) {
      return res.status(400).send("No students selected");
    }

    // ✅ CORRECT: get classroom from user_school using user_id + school_id
    const studentRes = await pool.query(
      `
      SELECT us.user_id AS id, us.classroom_id
      FROM user_school us
      WHERE us.user_id = ANY($1)
      AND us.school_id = $2
      `,
      [student_ids, school_id],
    );

    const students = studentRes.rows;

    if (students.length === 0) {
      return res.status(400).send("No valid students found");
    }

    const values = students
      .map(
        (_, i) =>
          `($${i * 4 + 1}, $${i * 4 + 2}, $${i * 4 + 3}, $${i * 4 + 4})`,
      )
      .join(",");

    const params = students.flatMap((s) => [
      s.id,
      school_id,
      term_id,
      s.classroom_id || null,
    ]);

    await pool.query(
      `
      INSERT INTO student_term_enrollments
      (student_id, school_id, term_id, classroom_id)
      VALUES ${values}
      ON CONFLICT (student_id, term_id)
      DO UPDATE SET classroom_id = EXCLUDED.classroom_id
      `,
      params,
    );

    // Recompute total_students/total_amount/balance via the shared
    // calculator — includes any stacked add-ons and discount, not just
    // students × price (see services/quoteCalcService.js).
    const quoteIdRes = await pool.query(
      `SELECT id FROM quotes WHERE term_id = $1`,
      [term_id]
    );
    const quoteId = quoteIdRes.rows[0]?.id;
    if (quoteId) {
      await recalcAndPersistQuoteTotal(quoteId);
    }

    // Carries the just-used term through the redirect so the Classroom
    // tab's term selector (school-details.ejs) defaults to it instead of
    // independently guessing "today's" term — see the comment on
    // preferredTermId in getSchoolDetails.
    res.redirect(`/admin/schools/${school_id}?assigned_term_id=${term_id}`);
  } catch (err) {
    console.error(err);
    res.status(500).send("Error assigning students");
  }
};

  exports.exportTermStudentsExcel = async (req, res) => {
    try {
      const { termId } = req.params;

      // ✅ Get term info
      const termRes = await pool.query(
        `SELECT name FROM academic_terms WHERE id = $1`,
        [termId]
      );

      const termName = termRes.rows[0]?.name || "Term";

      // ✅ Get students in that term

      const { rows: students } = await pool.query(
        `
        SELECT 
          u.fullname AS full_name,
          u.email,
          u.gender,
          u.pin,

          COALESCE(tc.name, uc.name) AS classroom

        FROM student_term_enrollments ts

        JOIN users2 u 
          ON ts.student_id = u.id

        -- classroom from term enrollment
        LEFT JOIN classrooms tc 
          ON ts.classroom_id = tc.id

        -- fallback classroom from user_school
        LEFT JOIN user_school us
          ON us.user_id = u.id

        LEFT JOIN classrooms uc
          ON us.classroom_id = uc.id

        WHERE ts.term_id = $1

        ORDER BY classroom, u.fullname
        `,
        [termId]
      );

      // ✅ Analytics: count per class
      const { rows: classStats } = await pool.query(
        `
        SELECT 
          COALESCE(tc.name, uc.name, 'Unassigned') AS classroom,
          COUNT(*) AS total

        FROM student_term_enrollments ts

        JOIN users2 u
          ON ts.student_id = u.id

        LEFT JOIN classrooms tc
          ON ts.classroom_id = tc.id

        LEFT JOIN user_school us
          ON us.user_id = u.id

        LEFT JOIN classrooms uc
          ON us.classroom_id = uc.id

        WHERE ts.term_id = $1

        GROUP BY COALESCE(tc.name, uc.name, 'Unassigned')

        ORDER BY classroom
        `,
        [termId],
      );

      const totalStudents = students.length;

      // =========================
      // CREATE EXCEL
      // =========================
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet("Term Students");

      const infoResult = await pool.query(
        "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
      );
      const company = infoResult.rows[0] || {};

      // 🔥 Fetch logo from URL
      if (company.logo_url) {
        const response = await axios.get(
          company.logo_url,
          { responseType: "arraybuffer" }
        );

        const imageId = workbook.addImage({
          buffer: response.data,
          extension: "png",
        });

        sheet.addImage(imageId, {
          tl: { col: 0, row: 1 },
          ext: { width: 80, height: 80 },
        });
      }

      // ✅ Title
      sheet.mergeCells("B2:D4");
      sheet.getCell("C2").value = `${termName} - Student Names`;
      sheet.getCell("C2").font = { size: 14, bold: true };
      sheet.getCell("C2").alignment = { horizontal: "center" };

      // ✅ Total count
      sheet.getCell("A5").value = `Total Students: ${totalStudents}`;
      sheet.getCell("A5").font = { bold: true };

      // =========================
      // TABLE HEADER
      // =========================
      sheet.columns = [
        {
          header: "Full Name",
          key: "full_name",
          width: 25,
          fill: {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FFB0E0E6" },
          },
          font: { bold: true },
        },
        {
          header: "Email",
          key: "email",
          width: 30,
          fill: {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FFB0E0E6" },
          },
          font: { bold: true },
        },
        { header: "Gender", key: "gender", width: 15, fill: { type: "pattern", pattern: "solid", fgColor: { argb: "FFB0E0E6" } }, font: { bold: true }  },
        { header: "Classroom", key: "classroom", width: 20, fill: { type: "pattern", pattern: "solid", fgColor: { argb: "FFB0E0E6" } }, font: { bold: true } },
        { header: "PIN", key: "pin", width: 10, fill: { type: "pattern", pattern: "solid", fgColor: { argb: "FFB0E0E6" } }, font: { bold: true } },
      ];

      const headerRow = sheet.getRow(0);
      headerRow.font = { bold: true };
      headerRow.eachCell(cell => {
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FFD3D3D3" },
        };
      });

      // =========================
      // DATA
      // =========================
      students.forEach((s) => {
        sheet.addRow({
          ...s,
          classroom: s.classroom || "—",
        });
      });

      // =========================
      // ANALYTICS SECTION
      // =========================
      const startRow = sheet.rowCount + 6;

      sheet.getCell(`A${startRow}`).value = "Classroom Summary";
      sheet.getCell(`A${startRow}`).font = { bold: true };

      classStats.forEach((c, index) => {
        sheet.getCell(`A${startRow + index + 1}`).value = c.classroom || "Unassigned";
        sheet.getCell(`B${startRow + index + 1}`).value = c.total;
      });

      // =========================
      // RESPONSE
      // =========================
      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      );

      res.setHeader(
        "Content-Disposition",
        `attachment; filename=${termName}_students.xlsx`
      );

      await workbook.xlsx.write(res);
      res.end();

    } catch (err) {
      console.error(err);
      res.status(500).send("Excel export failed");
    }
  };

exports.getTermAnalytics = async (req, res) => {
  try {
    const { schoolId } = req.params;

    // 📊 1. Growth per term
    const growth = await pool.query(`
      SELECT 
        t.id,
        t.name,
        COUNT(e.student_id) as total_students
      FROM academic_terms t
      LEFT JOIN student_term_enrollments e ON e.term_id = t.id
      WHERE t.school_id = $1
      GROUP BY t.id
      ORDER BY t.start_date
    `, [schoolId]);

    // 🔁 2. Retention (students in multiple terms)
    const retention = await pool.query(`
      SELECT COUNT(*) as retained_students FROM (
        SELECT student_id
        FROM student_term_enrollments
        WHERE school_id = $1
        GROUP BY student_id
        HAVING COUNT(term_id) > 1
      ) sub
    `, [schoolId]);

    // 🧠 3. Total unique students
    const totals = await pool.query(`
      SELECT 
        COUNT(DISTINCT student_id) as total_unique_students,
        COUNT(*) as total_enrollments
      FROM student_term_enrollments
      WHERE school_id = $1
    `, [schoolId]);

    res.json({
      growth: growth.rows,
      retention: retention.rows[0],
      totals: totals.rows[0]
    });

  } catch (err) {
    console.error(err);
    res.status(500).send("Analytics error");
  }
};

exports.getAttendanceStudents = async (req, res) => {
  const { term_id, classroom_id } = req.query;

  try {
    if (!term_id || !classroom_id) {
      return res
        .status(400)
        .json({ error: "term_id and classroom_id are required" });
    }

    const result = await pool.query(
      `
      SELECT 
        u.id,
        u.fullname
      FROM student_term_enrollments ts
      JOIN users2 u ON ts.student_id = u.id
      JOIN user_school us ON us.user_id = u.id
      WHERE ts.term_id = $1
      AND us.classroom_id = $2
      AND u.archived_at IS NULL
      ORDER BY u.fullname ASC
    `,
      [term_id, classroom_id],
    );

    res.json(result.rows);
  } catch (err) {
    console.error("Error fetching attendance students:", err);
    res.status(500).json({ error: "Server error" });
  }
};

exports.saveAttendance = async (req, res) => {
  // const { term_id, classroom_id, date, records, session_status, note } =
  //   req.body;
  const {
    term_id,
    classroom_id,
    date,
    records,
    session_status,
    note,
    week_number,
  } = req.body;
  const userId = req.session.user.id;

  try {
    // 1. Create session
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
        req.body.school_id,
        term_id,
        classroom_id,
        userId,
        date,
        session_status,
        note || null,
        week_number
      ],
    );

    const sessionId = sessionResult.rows[0].id;

    if (session_status !== "held") {

      // 🔥 CLEAR OLD RECORDS
      await pool.query(
        `DELETE FROM attendance_records WHERE session_id = $1`,
        [sessionId]
      );

      return res.json({
        success: true,
        message: "Session saved without attendance",
      });
    }

    // 2. Save student attendance
    for (const r of records) {
      await pool.query(
        `
        INSERT INTO attendance_records (session_id, student_id, status)
        VALUES ($1, $2, $3)
        ON CONFLICT (session_id, student_id)
        DO UPDATE SET status = EXCLUDED.status
      `,
        [sessionId, r.student_id, r.status],
      );
    }

    schoolEventNotifier
      .notifyAttendanceTaken({ classroomId: classroom_id, actorId: userId, date })
      .catch((err) => console.error("Attendance notify failed:", err.message));

    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).send("Error saving attendance");
  }
};

exports.updateAttendanceSession = async (req, res) => {
  const { id } = req.params;
  const { session_status, note, week_number, date } = req.body;

  try {
    // 🔥 Get existing session first
    const existing = await pool.query(
      `SELECT term_id, classroom_id, session_status FROM attendance_sessions WHERE id = $1`,
      [id],
    );

    const session = existing.rows[0];

    await pool.query(
      `
      UPDATE attendance_sessions
      SET session_status = $1,
          note = $2,
          week_number = $3,
          date = $4
      WHERE id = $5
      `,
      [session_status, note, week_number, date, id],
    );

    // ✅ IF changed to "held" AND no records exist → recreate students
    if (session_status === "held") {
      const check = await pool.query(
        `SELECT COUNT(*) FROM attendance_records WHERE session_id = $1`,
        [id],
      );

      const count = Number(check.rows[0].count);

      // if (count === 0) {
      //   // 🔥 fetch students in that class + term
      //   const students = await pool.query(
      //     `
      //     SELECT student_id
      //     FROM student_term_enrollments
      //     WHERE term_id = $1 AND classroom_id = $2
      //     `,
      //     [session.term_id, session.classroom_id],
      //   );

      //   // insert default records
      //   for (const s of students.rows) {
      //     await pool.query(
      //       `
      //       INSERT INTO attendance_records (session_id, student_id, status)
      //       VALUES ($1, $2, 'present')
      //       ON CONFLICT DO NOTHING
      //       `,
      //       [id, s.student_id],
      //     );
      //   }
      // }

      if (session_status === "held") {
        // get all students in class
        const students = await pool.query(
          `
          SELECT student_id
          FROM student_term_enrollments
          WHERE term_id = $1 AND classroom_id = $2
          `,
          [session.term_id, session.classroom_id],
        );

        for (const s of students.rows) {
          await pool.query(
            `
      INSERT INTO attendance_records (session_id, student_id, status)
      VALUES ($1, $2, 'present')
      ON CONFLICT (session_id, student_id)
      DO NOTHING
      `,
            [id, s.student_id],
          );
        }
      }
    }

    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).send("Update failed");
  }
};

exports.deleteAttendanceSession = async (req, res) => {
  const { id } = req.params;

  try {
    await pool.query(`DELETE FROM attendance_records WHERE session_id=$1`, [
      id,
    ]);
    await pool.query(`DELETE FROM attendance_sessions WHERE id=$1`, [id]);

    res.json({ success: true });
  } catch (err) {
    res.status(500).send("Delete failed");
  }
};

exports.updateAttendanceRecord = async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;

  try {
    await pool.query(`
      UPDATE attendance_records
      SET status = $1
      WHERE id = $2
    `, [status, id]);

    res.json({ success: true });
  } catch (err) {
    res.status(500).send("Update failed");
  }
};

// PUT /admin/attendance/session/:sessionId/record — upserts a single
// student's status for this session, keyed by (session_id, student_id)
// rather than an existing attendance_records.id. The edit modal's
// "no records exist yet for this session" case (a session changed from
// e.g. no_class to held) has no row to target by id at all — it was
// previously calling updateAttendanceRecord with an empty id, which
// silently failed every time (WHERE id = '' against an integer column)
// while the UI still showed "Updated successfully." Same ON CONFLICT
// upsert shape as saveAttendance's own initial-save path, so both ways
// of recording attendance for a session converge on the same row.
exports.upsertAttendanceRecord = async (req, res) => {
  const { sessionId } = req.params;
  const { student_id, status } = req.body;

  try {
    await pool.query(
      `INSERT INTO attendance_records (session_id, student_id, status)
       VALUES ($1, $2, $3)
       ON CONFLICT (session_id, student_id)
       DO UPDATE SET status = EXCLUDED.status`,
      [sessionId, student_id, status]
    );

    res.json({ success: true });
  } catch (err) {
    console.error("upsertAttendanceRecord error:", err.message);
    res.status(500).json({ success: false, message: "Update failed" });
  }
};

exports.getWeeklyAttendanceStats = async (req, res) => {
  const { term_id, classroom_id } = req.query;

  // A blank/missing term_id (e.g. a school with no terms yet) used to hit
  // Postgres with "" for an int column and 500, which the client's
  // res.json() call then choked on trying to parse as JSON — silently
  // breaking the whole Attendance tab. Return an empty result instead.
  if (!term_id) {
    return res.json([]);
  }

  try {
    const result = await pool.query(
      `
      SELECT 
        s.week_number,

        COUNT(r.id) FILTER (WHERE r.status='present') AS present,
        COUNT(r.id) FILTER (WHERE r.status='absent') AS absent,
        COUNT(r.id) FILTER (WHERE r.status='late') AS late,
        COUNT(r.id) AS total,

        ROUND(
          (COUNT(r.id) FILTER (WHERE r.status='present') * 100.0) / NULLIF(COUNT(r.id),0),
          2
        ) AS attendance_percent

      FROM attendance_sessions s
      LEFT JOIN attendance_records r ON r.session_id = s.id
      WHERE s.term_id = $1
      ${classroom_id ? "AND s.classroom_id = $2" : ""}
      GROUP BY s.week_number
      ORDER BY s.week_number
      `,
      classroom_id ? [term_id, classroom_id] : [term_id],
    );

    res.json(result.rows);
  } catch (err) {
    res.status(500).send("Error");
  }
};

exports.getAttendanceHistory = async (req, res) => {
  const { term_id, classroom_id } = req.query;

  // Same blank-term_id guard as getWeeklyAttendanceStats above.
  if (!term_id) {
    return res.json([]);
  }

  try {
    const result = await pool.query(
      `
      SELECT
        s.id,
        s.date,
        s.session_status,
        s.week_number,
        c.name AS classroom,
        u.fullname AS taken_by,

        -- ✅ ADD THIS
        COUNT(ar.id) AS student_count

      FROM attendance_sessions s

      LEFT JOIN classrooms c ON s.classroom_id = c.id
      LEFT JOIN users2 u ON s.taken_by = u.id

      -- ✅ JOIN attendance records
      LEFT JOIN attendance_records ar ON ar.session_id = s.id

      WHERE s.term_id = $1
      ${classroom_id ? "AND s.classroom_id = $2" : ""}

      -- ✅ IMPORTANT for COUNT
      GROUP BY s.id, c.name, u.fullname

      ORDER BY s.date DESC
    `,
      classroom_id ? [term_id, classroom_id] : [term_id],
    );

    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading attendance history");
  }
};

// "Whole term at a glance" attendance grid — see
// services/attendanceGridService.js for the shared assembly logic
// (instructorController.js's own getTermAttendanceGrid calls the same
// function, scoped to classrooms the instructor teaches). No ownership
// check needed here — this router is already admin-only.
exports.getTermAttendanceGrid = async (req, res) => {
  try {
    const classroomId = parseInt(req.query.classroom_id, 10);
    const termId = parseInt(req.query.term_id, 10);
    if (!classroomId || !termId) {
      return res.status(400).json({ success: false, message: "classroom_id and term_id are required" });
    }
    const grid = await attendanceGridService.buildTermAttendanceGrid(classroomId, termId);
    res.json({ success: true, ...grid });
  } catch (err) {
    console.error("Get term attendance grid error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

exports.getAttendanceSessionDetails = async (req, res) => {
  const { id } = req.params;

  try {
    const result = await pool.query(`
      SELECT 
        u.fullname,
        ar.status
      FROM attendance_records ar
      JOIN users2 u ON ar.student_id = u.id
      WHERE ar.session_id = $1
      ORDER BY u.fullname
    `, [id]);

    res.json(result.rows);

  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading attendance details");
  }
};

exports.getAttendanceSession = async (req, res) => {
  const { id } = req.params;

  try {
    const session = await pool.query(
      `SELECT * FROM attendance_sessions WHERE id=$1`,
      [id]
    );

    // Was missing the fullname join entirely — the edit modal's
    // "records already exist" case read r.fullname off this response
    // and always got undefined, so every student row in that case
    // showed the literal text "undefined" instead of a name.
    const records = await pool.query(
      `SELECT ar.id, ar.student_id, ar.status, u.fullname
       FROM attendance_records ar
       JOIN users2 u ON u.id = ar.student_id
       WHERE ar.session_id=$1
       ORDER BY u.fullname`,
      [id]
    );

    res.json({
      session: session.rows[0],
      records: records.rows
    });

  } catch (err) {
    res.status(500).send("Error");
  }
};

exports.exportAttendancePDF = async (req, res) => {
  const { sessionId } = req.params;

  try {
    const sessionRes = await pool.query(
      `
      SELECT
        a.*,
        c.name AS classroom,
        t.name AS term_name,
        s.name AS school_name,
        s.logo_url AS school_logo
      FROM attendance_sessions a
      JOIN classrooms c ON c.id = a.classroom_id
      JOIN academic_terms t ON t.id = a.term_id
      JOIN schools s ON s.id = t.school_id
      WHERE a.id = $1
      `,
      [sessionId],
    );

    const studentsRes = await pool.query(
      `
      SELECT u.fullname, r.status
      FROM attendance_records r
      JOIN users2 u ON r.student_id = u.id
      WHERE r.session_id = $1
      `,
      [sessionId],
    );

    const s = sessionRes.rows[0];

    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const company = infoResult.rows[0] || {};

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

        .title {
          text-align: center;
          flex: 1;
        }

        .title h2 {
          margin: 0;
          font-size: 22px;
          color: #1f4e79;
          text-transform: uppercase;
        }

        .title p {
          margin: 3px 0;
          font-size: 13px;
        }

        .info {
          margin-bottom: 20px;
          padding: 12px;
          background: #f4f6f8;
          border-radius: 6px;
          font-size: 14px;
        }

        table {
          width: 100%;
          border-collapse: collapse;
        }

        th {
          background: #1f4e79;
          color: white;
          padding: 10px;
          text-align: left;
        }

        td {
          padding: 10px;
          border-bottom: 1px solid #ddd;
        }

        .present { color: green; font-weight: bold; }
        .absent { color: red; font-weight: bold; }
        .late { color: orange; font-weight: bold; }

        .watermark {
          position: fixed;
          top: 40%;
          left: 25%;
          opacity: 0.06;
          font-size: 80px;
          transform: rotate(-30deg);
          color: #000;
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
          <p><b>Date Taken:</b> ${new Date(s.date).toDateString()}</p>
        </div>

        <img class="logo" src="${company.logo_url || ""}" />
      </div>

      <div class="info">
        <b>Classroom:</b> ${s.classroom} <br/>
        <b>Term:</b> ${s.term_name} <br/>
        <b>Total Students:</b> ${studentsRes.rows.length}
      </div>

      <div class="watermark">
        ${s.school_name}
      </div>

      <table>
        <tr>
          <th>Student Name</th>
          <th>Status</th>
        </tr>

        ${studentsRes.rows
          .map(
            (r) => `
          <tr>
            <td>${r.fullname}</td>
            <td class="${r.status === "present" ? "present" : r.status === "late" ? "late" : "absent"}">
              ${r.status}
            </td>
          </tr>
        `,
          )
          .join("")}
      </table>

      <div class="footer">
        Generated by School Management System • ${new Date().getFullYear()}
      </div>

    </body>
    </html>
    `;

        // const browser = await puppeteer.launch({
        //   headless: true,
        //   args: ["--no-sandbox"],
        // });

        // const page = await browser.newPage();
        // await page.setContent(html, { waitUntil: "networkidle0" });

        // const pdf = await page.pdf({
        //   format: "A4",
        //   printBackground: true,
        // });

        // await browser.close();

    const pdf = await generatePdf(html);
    
    // ✅ filename with class + date
    const safeClass = s.classroom.replace(/\s+/g, "_");
    const safeDate = new Date(s.date).toISOString().split("T")[0];

    const fileName = `attendance_${safeClass}_${safeDate}.pdf`;

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename=${fileName}`);

    res.send(pdf);
  } catch (err) {
    console.error(err);
    res.status(500).send("Error exporting pdf");
  }
};

exports.exportAttendanceExcel = async (req, res) => {
  const { termId } = req.params;

  const ExcelJS = require("exceljs");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Attendance");

  const data = await pool.query(
    `
    SELECT 
      s.week_number,
      s.date,
      c.name AS classroom,
      COUNT(r.id) FILTER (WHERE r.status='present') AS present,
      COUNT(r.id) FILTER (WHERE r.status='absent') AS absent
    FROM attendance_sessions s
    LEFT JOIN attendance_records r ON r.session_id=s.id
    LEFT JOIN classrooms c ON s.classroom_id=c.id
    WHERE s.term_id=$1
    GROUP BY s.id, c.name
    ORDER BY s.week_number
    `,
    [termId]
  );

  sheet.columns = [
    { header: "Week", key: "week" },
    { header: "Date", key: "date" },
    { header: "Class", key: "class" },
    { header: "Present", key: "present" },
    { header: "Absent", key: "absent" }
  ];

  data.rows.forEach(r => {
    sheet.addRow({
      week: r.week_number,
      date: r.date,
      class: r.classroom,
      present: r.present,
      absent: r.absent
    });
  });

  res.setHeader(
    "Content-Disposition",
    "attachment; filename=attendance.xlsx"
  );

  await workbook.xlsx.write(res);
  res.end();
};

exports.generateClassTermReport = async (req, res) => {
  const { schoolId, classId, termId } = req.params;
  const attendance = await pool.query(`
    SELECT
    COUNT(*) FILTER (WHERE ar.status='present') as present,
    COUNT(*) FILTER (WHERE ar.status='absent') as absent,
    COUNT(*) FILTER (WHERE ar.status='late') as late
    FROM attendance_records ar
    JOIN attendance_sessions s
    ON s.id = ar.session_id
    WHERE s.term_id=$1
    AND s.classroom_id=$2
    `,[termId,classId]);

  const weeklyTrend = await pool.query(`
    SELECT
    week_number,
    COUNT(*) FILTER (WHERE ar.status='present') as present
    FROM attendance_records ar
    JOIN attendance_sessions s
    ON s.id=ar.session_id
    WHERE s.term_id=$1
    AND s.classroom_id=$2
    GROUP BY week_number
    ORDER BY week_number
    `,[termId,classId]);

  const students = await pool.query(
    `
    SELECT COUNT(*)
    FROM student_term_enrollments
    WHERE term_id=$1
    AND classroom_id=$2
    `,
    [termId, classId],
  );

  const courses = await pool.query(`
    SELECT c.title
    FROM classroom_courses cc
    JOIN courses c
    ON c.id=cc.course_id
    WHERE cc.classroom_id=$1
    `,[classId]);
};

exports.sendChatMessage = async (req, res) => {
  try {
    const { receiverId, message } = req.body;
    const senderId = req.session.user?.id; // Use logged-in user's ID

    if (!senderId) {
      return res.status(401).json({ success: false, message: "Not logged in" });
    }

    if (!receiverId || !message.trim()) {
      return res.status(400).json({ success: false, message: "Invalid input" });
    }

    await pool.query(
      `INSERT INTO messages (sender_id, receiver_id, message)
       VALUES ($1, $2, $3)`,
      [senderId, receiverId, message]
    );
    await notifyNewDirectMessage({ senderId, receiverId, message });

    res.json({ success: true, message: "Message sent successfully" });
  } catch (err) {
    console.error("Send chat message error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ✅ Get chat messages (conversation)
exports.getChatMessages = async (req, res) => {
  try {
    const receiverId = req.params.receiverId;
    const senderId = req.session.user?.id;

    if (!senderId) {
      return res.status(401).json({ success: false, message: "Not logged in" });
    }

    const { rows } = await pool.query(
      `
      SELECT 
        id, sender_id, receiver_id, message, created_at,
        CASE WHEN sender_id = $1 THEN 'self' ELSE 'other' END AS sender
      FROM messages
      WHERE (sender_id = $1 AND receiver_id = $2)
         OR (sender_id = $2 AND receiver_id = $1)
      ORDER BY created_at ASC
      `,
      [senderId, receiverId]
    );

    // Optionally mark messages as read
    await pool.query(
      `UPDATE messages SET is_read = TRUE WHERE receiver_id = $1 AND sender_id = $2`,
      [senderId, receiverId]
    );

    res.json(rows);
  } catch (err) {
    console.error("Get chat messages error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ✅ Get all chat conversations (students who have messaged instructor)
exports.getInstructorChats = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  try {
    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const info = infoResult.rows[0] || {};
    const instructorId = req.user.id;

    const { rows } = await pool.query(
      `
      SELECT DISTINCT 
        u.id AS student_id,
        u.fullname AS student_name,
        u.email,
        MAX(m.created_at) AS last_message_time
      FROM messages m
      JOIN users2 u ON 
        (u.id = m.sender_id AND m.receiver_id = $1)
        OR (u.id = m.receiver_id AND m.sender_id = $1)
      WHERE u.role = 'student'
      GROUP BY u.id, u.fullname, u.email
      ORDER BY last_message_time DESC
      `,
      [instructorId]
    );

    const profilePic = req.session.user
      ? req.session.user.profile_picture
      : null;

    res.render("instructor/chatList", {
      chats: rows,
      info,
      profilePic,
      role: "instructor",
      user: req.session.user,
    });
  } catch (err) {
    console.error("Get instructor chats error:", err);
    res.status(500).send("Error loading chats");
  }
};

// ✅ Full chat conversation with one student
exports.getChatWithStudent = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  try {
    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const info = infoResult.rows[0] || {};
    const instructorId = req.user.id;
    const studentId = req.params.studentId;

    const { rows } = await pool.query(
      `
      SELECT 
        m.id, m.sender_id, m.receiver_id, m.message, m.created_at,
        CASE WHEN m.sender_id = $1 THEN 'self' ELSE 'other' END AS sender
      FROM messages m
      WHERE (m.sender_id = $1 AND m.receiver_id = $2)
         OR (m.sender_id = $2 AND m.receiver_id = $1)
      ORDER BY m.created_at ASC
      `,
      [instructorId, studentId]
    );

    const studentResult = await pool.query(
      `SELECT fullname, email FROM users2 WHERE id = $1`,
      [studentId]
    );

    const profilePic = req.session.user
      ? req.session.user.profile_picture
      : null;

    res.render("instructor/chatView", {
      student: studentResult.rows[0],
      messages: rows,
      info,
      profilePic,
      role: "instructor",
      user: req.session.user,
    });
  } catch (err) {
    console.error("Get chat with student error:", err);
    res.status(500).send("Error loading chat conversation");
  }
};


exports.getParentChildren = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  const { parentId } = req.params;

  try {
    // parent info
    const parentRes = await pool.query(
      `SELECT id, fullname, email
       FROM users2
       WHERE id = $1`,
      [parentId],
    );

    const infoResult = await pool.query("SELECT * FROM company_info ORDER BY id DESC LIMIT 1");
    const info = infoResult.rows[0] || {};

    // children
    const childrenRes = await pool.query(
      `SELECT
          u.id,
          u.fullname,
          u.email
       FROM parent_children pc
       JOIN users2 u
         ON u.id = pc.child_id
       WHERE pc.parent_id = $1`,
      [parentId],
    );

    res.render("admin/parentChildren", {
      parent: parentRes.rows[0],
      children: childrenRes.rows,
      info,
    });
  } catch (err) {
    console.error(err);
    res.status(500).send("Error loading children");
  }
};

exports.getParentChildrenJSON = async (req, res) => {
  const { parentId } = req.params;

  try {
    const childrenRes = await pool.query(
      `
      SELECT
        u.id,
        u.fullname,
        u.email
      FROM parent_children pc
      JOIN users2 u
        ON u.id = pc.child_id
      WHERE pc.parent_id = $1
      `,
      [parentId],
    );

    res.json(childrenRes.rows);
  } catch (err) {
    console.error(err);

    res.status(500).json({
      error: "Failed to load children",
    });
  }
};
/**
 * PROJECT GALLERY MODERATION — admin-facing view of the platform-wide
 * project gallery (controllers/labController.js's gallery* exports build
 * the student-facing half). This is deliberately its own filtered view
 * rather than routing admins through the generic table browser
 * (controllers/adminDbController.js) for lab_projects: that browser shows
 * every row — drafts, lesson lab tasks, unpublished freeform projects —
 * mixed together with raw JSONB, which isn't a usable way to answer "what
 * do students currently have visible in the public gallery, and what's
 * been flagged". Report review itself still goes through that generic
 * browser (project_flags is whitelisted there) rather than a second
 * purpose-built UI.
 */

exports.getProjectGalleryModerationPage = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }

  try {
    const infoResult = await pool.query("SELECT * FROM company_info ORDER BY id DESC LIMIT 1");

    res.render("admin/projectGalleryModeration", {
      info: infoResult.rows[0],
      user: req.session.user,
      role: "admin",
    });
  } catch (err) {
    console.error("getProjectGalleryModerationPage error:", err);
    res.status(500).send("Error loading page");
  }
};

exports.getAdminGalleryProjects = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return res.status(403).json({ success: false, message: "Access denied" });
  }

  try {
    const labType = ["web", "blockly", "arduino", "python"].includes(req.query.labType) ? req.query.labType : null;
    const flaggedOnly = req.query.flagged === "true";
    const search = (req.query.search || "").trim();

    const params = [];
    const conditions = ["lp.is_published = true"];

    if (labType) {
      params.push(labType);
      conditions.push(`lp.lab_type = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      conditions.push(`(lp.project_name ILIKE $${params.length} OR u.fullname ILIKE $${params.length})`);
    }
    if (flaggedOnly) {
      conditions.push(`fl.flag_count > 0`);
    }

    const result = await pool.query(
      `SELECT lp.id, lp.project_name, lp.lab_type, lp.published_at,
              u.id AS student_id, u.fullname AS student_name, u.public_profile_enabled,
              COALESCE(lk.like_count, 0) AS like_count,
              COALESCE(rv.avg_rating, 0) AS avg_rating,
              COALESCE(rv.review_count, 0) AS review_count,
              COALESCE(fl.flag_count, 0) AS flag_count
       FROM lab_projects lp
       JOIN users2 u ON u.id = lp.student_id
       LEFT JOIN (SELECT project_id, COUNT(*) AS like_count FROM project_likes GROUP BY project_id) lk ON lk.project_id = lp.id
       LEFT JOIN (SELECT project_id, COUNT(*) AS review_count, AVG(rating) AS avg_rating FROM project_reviews GROUP BY project_id) rv ON rv.project_id = lp.id
       LEFT JOIN (SELECT project_id, COUNT(*) AS flag_count FROM project_flags GROUP BY project_id) fl ON fl.project_id = lp.id
       WHERE ${conditions.join(" AND ")}
       ORDER BY flag_count DESC, lp.published_at DESC
       LIMIT 200`,
      params
    );

    res.json({ success: true, projects: result.rows });
  } catch (err) {
    console.error("getAdminGalleryProjects error:", err);
    res.status(500).json({ success: false });
  }
};

exports.adminUnpublishProject = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return res.status(403).json({ success: false, message: "Access denied" });
  }

  try {
    const { id } = req.params;
    const result = await pool.query(
      `UPDATE lab_projects SET is_published = false WHERE id = $1 AND is_published = true RETURNING id`,
      [id]
    );
    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: "Published project not found" });
    }
    res.json({ success: true });
  } catch (err) {
    console.error("adminUnpublishProject error:", err);
    res.status(500).json({ success: false });
  }
};
