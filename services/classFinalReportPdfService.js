// services/classFinalReportPdfService.js
//
// Branded, sectioned PDF export for a classroom Final Report — shared by
// instructor and admin (both call the same route; see
// controllers/instructorController.js's getFinalReportPdf). Builds one
// HTML string, then reuses the platform's existing utils/generatePdf
// (Puppeteer page.pdf()) — the same primitive services/quoteDocumentService.js
// uses for invoices, rather than inventing a second PDF pipeline.
const pool = require("../models/db");
const generatePdf = require("../utils/generatePdf");
const { getAttendanceSummary, buildTermAttendanceGrid } = require("./attendanceGridService");

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// Admin's signature comes straight from company_info's own signature columns
// — the same ones the Company Details page (controllers/companyController.js /
// views/admin/company.ejs) edits directly — NOT from
// issueCertificate.js's getActiveCertificateTemplate(), which can be
// overridden by an active certificate_templates row that has no signature
// of its own (confirmed live: the platform's active template has
// signature_url/signee_name both null, which silently blanked this PDF's
// signature when it went through that lookup instead).
async function getBranding() {
  const companyRes = await pool.query(
    `SELECT logo_url, company_name, certificate_signature_url, certificate_signee_name
     FROM company_info ORDER BY id DESC LIMIT 1`
  );
  const company = companyRes.rows[0] || {};
  return {
    logoUrl: company.logo_url || "",
    companyName: company.company_name || "JKT Hub",
    signatureUrl: company.certificate_signature_url || "",
    signeeName: company.certificate_signee_name || "",
  };
}

const NONHELD_LABELS = { holiday: "Holiday", no_class: "No Class", cancelled: "Cancelled" };

function formatSessionDate(date) {
  return new Date(date).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function attendanceCellHtml(status, sessionStatus) {
  if (sessionStatus !== "held") {
    return `<span class="att-cell att-cell--nonheld" title="${escapeHtml(NONHELD_LABELS[sessionStatus] || sessionStatus)}">–</span>`;
  }
  if (status === "present") return '<span class="att-cell att-cell--present">&#10003;</span>';
  if (status === "absent") return '<span class="att-cell att-cell--absent">&#10007;</span>';
  if (status === "late") return '<span class="att-cell att-cell--late">L</span>';
  return '<span class="att-cell att-cell--unmarked">–</span>';
}

// Mirrors public/js/attendanceGridRenderer.js's web grid exactly (same
// data shape from attendanceGridService.buildTermAttendanceGrid, same
// week/date column grouping, same per-student rows) so the PDF's register
// never visually drifts from what Instructor/Admin already see on the
// Attendance tab — plain check/cross glyphs instead of color emoji, since
// the server's headless Chromium has no guaranteed color-emoji font.
function buildAttendanceGridHtml({ weeks, rows }) {
  const totalSessions = weeks.reduce((sum, w) => sum + w.sessions.length, 0);
  if (!rows.length || !totalSessions) {
    return "<p style='color:#999;'>(No attendance has been taken yet for this classroom and term.)</p>";
  }

  const weekHeaderCells = weeks
    .map((w) => `<th colspan="${w.sessions.length}">Week ${escapeHtml(String(w.weekNumber))}</th>`)
    .join("");

  const dateHeaderCells = weeks
    .flatMap((w) => w.sessions.map((s) => `<th>${escapeHtml(formatSessionDate(s.date))}</th>`))
    .join("");

  const bodyRows = rows
    .map((row) => {
      const cells = weeks
        .flatMap((w) => w.sessions.map((s) => `<td>${attendanceCellHtml(row.cellsBySessionId[s.id], s.sessionStatus)}</td>`))
        .join("");
      return `<tr><td class="att-student-name">${escapeHtml(row.fullname)}</td>${cells}<td class="att-percent">${
        row.percent === null ? "–" : row.percent + "%"
      }</td></tr>`;
    })
    .join("");

  return `
    <div class="att-legend">
      <span class="att-cell att-cell--present">&#10003;</span> Present &nbsp;
      <span class="att-cell att-cell--absent">&#10007;</span> Absent &nbsp;
      <span class="att-cell att-cell--late">L</span> Late &nbsp;
      <span class="att-cell att-cell--unmarked">–</span> Not marked &nbsp;
      <span class="att-cell att-cell--nonheld">–</span> Holiday / No Class / Cancelled
    </div>
    <table class="att-grid-table">
      <thead>
        <tr><th rowspan="2" class="att-student-name">Student</th>${weekHeaderCells}<th rowspan="2">%</th></tr>
        <tr>${dateHeaderCells}</tr>
      </thead>
      <tbody>${bodyRows}</tbody>
    </table>`;
}

function progressScoreHtml(score) {
  if (score === null || score === undefined) return '<span class="prog-cell prog-cell--unmarked">–</span>';
  const cls = score >= 80 ? "prog-cell--high" : score >= 50 ? "prog-cell--mid" : "prog-cell--low";
  return `<span class="prog-cell ${cls}">${score}%</span>`;
}

// Per-student academic progress for the lessons covered so far (same
// "course + stopped-lesson" scope as the Curriculum Covered section) —
// mirrors the attendance grid's table shape (services/classFinalReportProgressService.js
// builds the data; reuses the att-grid-table styling here) so the two
// register-style tables read as one consistent system rather than two
// different designs. Lesson columns are abbreviated (L1, L2, ...) with a
// key printed underneath, since a lesson title is usually too long to fit
// a column header at this density.
function buildStudentProgressHtml({ lessons, rows }) {
  if (!lessons.length || !rows.length) {
    return "<p style='color:#999;'>(No course/stopping point has been selected for this report yet, or no students are enrolled for this term.)</p>";
  }

  const lessonHeaderCells = lessons.map((l) => `<th>${escapeHtml(l.label)}</th>`).join("");
  const legendItems = lessons.map((l) => `${escapeHtml(l.label)}: ${escapeHtml(l.lessonTitle)}`).join(" &nbsp;·&nbsp; ");

  const bodyRows = rows
    .map((row) => {
      const cells = row.lessonScores.map((score) => `<td>${progressScoreHtml(score)}</td>`).join("");
      const avgHtml = row.quizAverage === null ? "–" : `${row.quizAverage}%`;
      const badgesHtml = row.badges.length ? escapeHtml(row.badges.join(", ")) : "–";
      const certHtml = row.certified
        ? '<span class="prog-cell prog-cell--high">Yes</span>'
        : '<span class="prog-cell prog-cell--unmarked">No</span>';
      return `<tr><td class="att-student-name">${escapeHtml(row.fullname)}</td>${cells}<td class="att-percent">${avgHtml}</td><td class="prog-badges">${badgesHtml}</td><td>${certHtml}</td></tr>`;
    })
    .join("");

  return `
    <table class="att-grid-table">
      <thead>
        <tr><th class="att-student-name">Student</th>${lessonHeaderCells}<th>Quiz Avg</th><th>Badges</th><th>Certificate</th></tr>
      </thead>
      <tbody>${bodyRows}</tbody>
    </table>
    <div class="att-legend" style="margin-top:6px;">${legendItems}</div>`;
}

// The classroom's actual teaching instructor(s) — independent of who
// clicked Generate/Save (which could be an admin impersonating no one in
// particular) — so the footer always credits the real instructor(s).
async function getClassroomInstructorNames(classroomId) {
  const res = await pool.query(
    `SELECT u.fullname
     FROM classroom_instructors ci
     JOIN users2 u ON u.id = ci.instructor_id
     WHERE ci.classroom_id = $1
     ORDER BY u.fullname ASC`,
    [classroomId]
  );
  return res.rows.map((r) => r.fullname);
}

function section(title, html) {
  const body = html && html.trim() ? html : "<p style='color:#999;'>(Not filled in.)</p>";
  return `
    <div class="section">
      <h2>${escapeHtml(title)}</h2>
      <div class="section-body">${body}</div>
    </div>`;
}

function buildHtml({ branding, classroomName, schoolName, termName, generatedAt, report, instructorNames, attendance, attendanceGrid, progressTable }) {
  const attendanceLine =
    attendance && attendance.sessionsHeld
      ? `<strong>Attendance:</strong> ${attendance.sessionsHeld} session(s) held, ${
          attendance.averagePercent === null ? "not enough data" : attendance.averagePercent + "% average"
        }`
      : null;

  return `
  <html>
  <head>
  <style>
    @page { margin: 60px 50px; }
    body { font-family: "Segoe UI", Calibri, Arial, sans-serif; color: #2b2b2b; margin: 0; }
    .header { display: flex; align-items: center; gap: 16px; border-bottom: 3px solid #4c3802; padding-bottom: 16px; margin-bottom: 20px; }
    .header img { height: 56px; }
    .header-text .company { font-size: 13px; color: #6e6350; letter-spacing: 0.5px; text-transform: uppercase; }
    .header-text .title { font-size: 22px; font-weight: 700; color: #4c3802; margin-top: 2px; }
    .meta { font-size: 13px; color: #6e6350; margin-bottom: 8px; }
    .meta strong { color: #2b2b2b; }
    .prepared-by { font-size: 13px; color: #6e6350; margin-bottom: 28px; }
    .section { margin-bottom: 22px; }
    .section h2 { font-size: 15px; color: #4c3802; border-left: 4px solid #b89b5e; padding-left: 10px; margin: 0 0 8px; }
    .section-body { font-size: 13.5px; line-height: 1.6; }
    .section-body ul { margin: 4px 0; padding-left: 20px; }
    .section-body li { margin-bottom: 4px; }
    .section-body p { margin: 0 0 8px; }
    .att-legend { font-size: 10.5px; color: #6e6350; margin-bottom: 8px; }
    .att-grid-table { width: 100%; border-collapse: collapse; font-size: 10.5px; table-layout: auto; }
    .att-grid-table th, .att-grid-table td { border: 1px solid #ddd; padding: 4px 5px; text-align: center; }
    .att-grid-table th { background: #f4f0e6; color: #4c3802; font-size: 10px; }
    .att-student-name { text-align: left !important; font-weight: 600; white-space: nowrap; }
    .att-percent { font-weight: 700; }
    .att-cell { font-weight: 700; }
    .att-cell--present { color: #1a7f37; }
    .att-cell--absent { color: #c0362c; }
    .att-cell--late { color: #b36b00; }
    .att-cell--unmarked, .att-cell--nonheld { color: #999; }
    .prog-cell { font-weight: 700; }
    .prog-cell--high { color: #1a7f37; }
    .prog-cell--mid { color: #b36b00; }
    .prog-cell--low { color: #c0362c; }
    .prog-cell--unmarked { color: #999; font-weight: 400; }
    .prog-badges { font-size: 10px; max-width: 140px; }
    .signatures { margin-top: 50px; padding-top: 20px; border-top: 1px solid #ddd; }
    .sig-block { width: 220px; text-align: center; }
    .sig-block img { height: 50px; margin-bottom: 6px; }
    .sig-line { border-top: 1px solid #2b2b2b; margin-top: 46px; padding-top: 6px; font-weight: 600; font-size: 13px; }
    .sig-role { font-size: 11px; color: #6e6350; }
    .watermark { position: fixed; top: 0; left: 0; right: 0; bottom: 0; display: flex; align-items: center; justify-content: center; z-index: -1; }
    .watermark img { width: 320px; opacity: 0.07; }
  </style>
  </head>
  <body>
    ${branding.logoUrl ? `<div class="watermark"><img src="${escapeHtml(branding.logoUrl)}" /></div>` : ""}
    <div class="header">
      ${branding.logoUrl ? `<img src="${escapeHtml(branding.logoUrl)}" />` : ""}
      <div class="header-text">
        <div class="company">${escapeHtml(branding.companyName)}</div>
        <div class="title">Final Classroom Report</div>
      </div>
    </div>

    <div class="meta">
      <strong>School:</strong> ${escapeHtml(schoolName)} &nbsp;·&nbsp;
      <strong>Classroom:</strong> ${escapeHtml(classroomName)} &nbsp;·&nbsp;
      <strong>Term:</strong> ${escapeHtml(termName)} &nbsp;·&nbsp;
      <strong>Generated:</strong> ${escapeHtml(generatedAt)}
      ${attendanceLine ? ` &nbsp;·&nbsp; ${attendanceLine}` : ""}
    </div>
    <div class="prepared-by">
      <strong>Prepared by:</strong> ${escapeHtml(instructorNames.length ? instructorNames.join(", ") : "—")}
    </div>

    ${section("Curriculum Covered", report.curriculum_covered_html)}
    ${section("Summary", report.summary_html)}
    ${section("Challenges", report.challenges_html)}
    ${section("Suggestions for Next Time", report.suggestions_html)}
    ${section("Final Comments", report.final_comments_html)}
    ${section("Attendance Register", buildAttendanceGridHtml(attendanceGrid))}
    ${section("Student Progress", buildStudentProgressHtml(progressTable))}

    <div class="signatures">
      <div class="sig-block">
        ${branding.signatureUrl ? `<img src="${escapeHtml(branding.signatureUrl)}" />` : ""}
        <div class="sig-line">${escapeHtml(branding.signeeName || branding.companyName)}</div>
        <div class="sig-role">Platform Admin — ${escapeHtml(branding.companyName)}</div>
      </div>
    </div>
  </body>
  </html>`;
}

async function buildFinalReportPdfBuffer({ classroomId, termId, classroomName, schoolName, termName, report, progressTable }) {
  const [branding, instructorNames, attendance, attendanceGrid] = await Promise.all([
    getBranding(),
    getClassroomInstructorNames(classroomId),
    getAttendanceSummary(classroomId, termId),
    buildTermAttendanceGrid(classroomId, termId),
  ]);

  const html = buildHtml({
    branding,
    classroomName,
    schoolName: schoolName || "—",
    termName,
    generatedAt: new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }),
    report,
    instructorNames,
    attendance,
    attendanceGrid,
    progressTable: progressTable || { lessons: [], rows: [] },
  });

  return generatePdf(html, { margin: { top: "0.4in", bottom: "0.4in", left: "0.4in", right: "0.4in" } });
}

module.exports = { buildFinalReportPdfBuffer, getBranding };
