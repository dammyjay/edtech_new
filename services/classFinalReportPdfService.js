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
const { getAttendanceSummary, getAttendanceRegister } = require("./attendanceGridService");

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

const SESSION_STATUS_LABELS = {
  held: "Held",
  holiday: "Holiday",
  no_class: "No Class",
  cancelled: "Cancelled",
};

function formatSessionDate(date) {
  return new Date(date).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function buildAttendanceRegisterHtml(sessionRows) {
  if (!sessionRows || !sessionRows.length) {
    return "<p style='color:#999;'>(No attendance sessions have been recorded yet for this classroom and term.)</p>";
  }
  const rowsHtml = sessionRows
    .map((s) => {
      const statusLabel = SESSION_STATUS_LABELS[s.sessionStatus] || s.sessionStatus;
      const isHeld = s.sessionStatus === "held";
      return `<tr>
        <td>${escapeHtml(formatSessionDate(s.date))}</td>
        <td>${escapeHtml(String(s.weekNumber))}</td>
        <td>${escapeHtml(statusLabel)}</td>
        <td>${isHeld ? s.present : "—"}</td>
        <td>${isHeld ? s.absent : "—"}</td>
        <td>${isHeld ? s.late : "—"}</td>
        <td>${isHeld && s.percent !== null ? s.percent + "%" : "—"}</td>
      </tr>`;
    })
    .join("");
  return `
    <table class="register-table">
      <thead>
        <tr><th>Date</th><th>Week</th><th>Status</th><th>Present</th><th>Absent</th><th>Late</th><th>Attendance %</th></tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>`;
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

function buildHtml({ branding, classroomName, termName, generatedAt, report, instructorNames, attendance, attendanceRegister }) {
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
    .register-table { width: 100%; border-collapse: collapse; font-size: 12px; }
    .register-table th, .register-table td { border: 1px solid #ddd; padding: 5px 8px; text-align: center; }
    .register-table th { background: #f4f0e6; color: #4c3802; }
    .register-table td:first-child, .register-table th:first-child { text-align: left; }
    .signatures { margin-top: 50px; padding-top: 20px; border-top: 1px solid #ddd; }
    .sig-block { width: 220px; text-align: center; }
    .sig-block img { height: 50px; margin-bottom: 6px; }
    .sig-line { border-top: 1px solid #2b2b2b; margin-top: 46px; padding-top: 6px; font-weight: 600; font-size: 13px; }
    .sig-role { font-size: 11px; color: #6e6350; }
  </style>
  </head>
  <body>
    <div class="header">
      ${branding.logoUrl ? `<img src="${escapeHtml(branding.logoUrl)}" />` : ""}
      <div class="header-text">
        <div class="company">${escapeHtml(branding.companyName)}</div>
        <div class="title">Final Classroom Report</div>
      </div>
    </div>

    <div class="meta">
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
    ${section("Attendance Register", buildAttendanceRegisterHtml(attendanceRegister))}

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

async function buildFinalReportPdfBuffer({ classroomId, termId, classroomName, termName, report }) {
  const [branding, instructorNames, attendance, attendanceRegister] = await Promise.all([
    getBranding(),
    getClassroomInstructorNames(classroomId),
    getAttendanceSummary(classroomId, termId),
    getAttendanceRegister(classroomId, termId),
  ]);

  const html = buildHtml({
    branding,
    classroomName,
    termName,
    generatedAt: new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }),
    report,
    instructorNames,
    attendance,
    attendanceRegister: attendanceRegister.sessionRows,
  });

  return generatePdf(html, { margin: { top: "0.4in", bottom: "0.4in", left: "0.4in", right: "0.4in" } });
}

module.exports = { buildFinalReportPdfBuffer };
