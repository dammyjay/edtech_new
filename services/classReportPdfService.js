// services/classReportPdfService.js
//
// Branded PDF export for ONE raw, free-text classroom_reports entry (the
// dated write-up an instructor/teacher types, distinct from the AI-
// synthesized Final Report — see services/classFinalReportPdfService.js
// for that one). Reuses that file's getBranding() (logo + company name,
// pulled from company_info) rather than duplicating the same query, and
// the same utils/generatePdf Puppeteer primitive every other PDF export
// on this platform already uses.
const generatePdf = require("../utils/generatePdf");
const { getBranding } = require("./classFinalReportPdfService");

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function buildHtml({ branding, report }) {
  return `
    <html>
    <head>
      <style>
        body { font-family: Arial, sans-serif; color: #2b2b2b; margin: 0; padding: 0; }
        .watermark { position: fixed; top: 35%; left: 50%; transform: translate(-50%, -50%); z-index: -1; }
        .watermark img { width: 320px; opacity: 0.07; }
        .header { text-align: center; border-bottom: 2px solid #333; padding: 24px 24px 14px; }
        .header img { height: 48px; margin-bottom: 8px; }
        .header h2 { margin: 0; }
        .body-wrap { padding: 24px; }
        .meta { font-size: 13px; color: #555; margin-bottom: 18px; }
        .meta strong { color: #222; }
        .report-title { font-size: 18px; margin: 0 0 14px; }
        .content { font-size: 14px; line-height: 1.6; }
      </style>
    </head>
    <body>
      ${branding.logoUrl ? `<div class="watermark"><img src="${escapeHtml(branding.logoUrl)}" /></div>` : ""}
      <div class="header">
        ${branding.logoUrl ? `<img src="${escapeHtml(branding.logoUrl)}" />` : ""}
        <h2>${escapeHtml(branding.companyName)}</h2>
      </div>
      <div class="body-wrap">
        <div class="meta">
          <strong>Classroom:</strong> ${escapeHtml(report.classroom_name)} &nbsp;·&nbsp;
          ${report.term_name ? `<strong>Term:</strong> ${escapeHtml(report.term_name)} &nbsp;·&nbsp;` : ""}
          <strong>Date:</strong> ${new Date(report.report_date).toLocaleDateString()} &nbsp;·&nbsp;
          <strong>Author:</strong> ${escapeHtml(report.author_name)}
        </div>
        <h3 class="report-title">${escapeHtml(report.title)}</h3>
        <div class="content">${report.content || ""}</div>
      </div>
    </body>
    </html>
  `;
}

async function buildClassReportPdfBuffer({ report }) {
  const branding = await getBranding();
  const html = buildHtml({ branding, report });
  return generatePdf(html, { margin: { top: "0.3in", bottom: "0.4in", left: "0.4in", right: "0.4in" } });
}

module.exports = { buildClassReportPdfBuffer };
