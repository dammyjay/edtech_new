// controllers/schoolLeadsController.js
//
// Outreach list of schools not yet on the platform ("leads") — bulk
// CSV upload or one-at-a-time add, a management page, and sending an
// already-built partnership proposal deck
// (services/pitchDeckGeneratorService.js's buildProposalDeckFromContent)
// straight to a chosen set of them by email. Follows the same inline
// session-guard convention as controllers/reportsAdminController.js.

const fs = require("fs");
const csvParser = require("csv-parser");
const pool = require("../models/db");
const { buildProposalDeckFromContent, buildProposalPdfFromContent } = require("../services/pitchDeckGeneratorService");
const sendEmailWithAttachment = require("../utils/sendEmailWithAttachment");

function isAdminSession(req) {
  return req.session.user && req.session.user.role === "admin";
}

const VALID_STATUSES = ["new", "contacted", "enrolled", "not_interested"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

exports.getLeadsPage = async (req, res) => {
  if (!isAdminSession(req)) return res.redirect("/login");

  const leads = await pool.query(
    "SELECT * FROM school_leads ORDER BY created_at DESC"
  );
  res.render("admin/schoolLeads", {
    leads: leads.rows,
    users: req.session.user,
    role: "admin",
    activePage: "school-leads",
  });
};

exports.listLeads = async (req, res) => {
  if (!isAdminSession(req)) {
    return res.status(403).json({ success: false, message: "Admin access required" });
  }
  try {
    const excludeStatus = String(req.query.excludeStatus || "");
    const params = [];
    let where = "";
    if (VALID_STATUSES.includes(excludeStatus)) {
      where = "WHERE status <> $1";
      params.push(excludeStatus);
    }
    const result = await pool.query(
      `SELECT id, school_name, contact_name, email, phone, notes, status, last_proposal_sent_at
       FROM school_leads ${where} ORDER BY created_at DESC`,
      params
    );
    res.json({ success: true, leads: result.rows });
  } catch (err) {
    console.error("listLeads error:", err);
    res.status(500).json({ success: false, message: "Failed to load leads" });
  }
};

exports.addLeadManual = async (req, res) => {
  if (!isAdminSession(req)) {
    return res.status(403).json({ success: false, message: "Admin access required" });
  }
  const { school_name, contact_name, email, phone, notes } = req.body;
  const cleanEmail = String(email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(cleanEmail)) {
    return res.status(400).json({ success: false, message: "A valid email is required" });
  }

  try {
    const existingUser = await pool.query(
      "SELECT id FROM users2 WHERE LOWER(email) = $1 LIMIT 1",
      [cleanEmail]
    );
    if (existingUser.rows.length) {
      return res.status(400).json({ success: false, message: "That email already belongs to an account on the platform." });
    }

    await pool.query(
      `INSERT INTO school_leads (school_name, contact_name, email, phone, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (LOWER(email)) DO NOTHING`,
      [school_name?.trim() || null, contact_name?.trim() || null, cleanEmail, phone?.trim() || null, notes?.trim() || null, req.session.user.id]
    );
    res.redirect("/admin/school-leads");
  } catch (err) {
    console.error("addLeadManual error:", err);
    res.status(500).json({ success: false, message: "Failed to add lead" });
  }
};

// CSV columns (case/whitespace-tolerant, same normalization convention as
// controllers/learningController.js's bulkUploadFlashcardsForModule):
// school_name, email (required), phone, contact_name, notes.
exports.bulkUploadLeads = async (req, res) => {
  if (!isAdminSession(req)) {
    return res.status(403).json({ success: false, message: "Admin access required" });
  }
  if (!req.file) {
    return res.status(400).json({ success: false, message: "No file uploaded" });
  }

  try {
    const rows = await new Promise((resolve, reject) => {
      const collected = [];
      fs.createReadStream(req.file.path)
        .pipe(csvParser())
        .on("data", (row) => {
          const clean = {};
          for (const key in row) clean[key.trim().toLowerCase()] = (row[key] || "").trim();
          collected.push(clean);
        })
        .on("end", () => resolve(collected))
        .on("error", reject);
    });

    let inserted = 0;
    let skippedInvalid = 0;
    let skippedDuplicate = 0;
    let skippedAlreadyEnrolled = 0;

    for (const row of rows) {
      const email = (row.email || "").toLowerCase();
      if (!EMAIL_RE.test(email)) {
        skippedInvalid++;
        continue;
      }

      const existingUser = await pool.query(
        "SELECT id FROM users2 WHERE LOWER(email) = $1 LIMIT 1",
        [email]
      );
      if (existingUser.rows.length) {
        skippedAlreadyEnrolled++;
        continue;
      }

      const result = await pool.query(
        `INSERT INTO school_leads (school_name, contact_name, email, phone, notes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (LOWER(email)) DO NOTHING
         RETURNING id`,
        [row.school_name || null, row.contact_name || null, email, row.phone || null, row.notes || null, req.session.user.id]
      );
      if (result.rows.length) inserted++;
      else skippedDuplicate++;
    }

    res.json({ success: true, inserted, skippedInvalid, skippedDuplicate, skippedAlreadyEnrolled });
  } catch (err) {
    console.error("bulkUploadLeads error:", err);
    res.status(500).json({ success: false, message: "Failed to import that file" });
  } finally {
    fs.unlink(req.file.path, () => {});
  }
};

exports.updateLeadStatus = async (req, res) => {
  if (!isAdminSession(req)) {
    return res.status(403).json({ success: false, message: "Admin access required" });
  }
  const { status } = req.body;
  if (!VALID_STATUSES.includes(status)) {
    return res.status(400).json({ success: false, message: "Invalid status" });
  }
  try {
    await pool.query("UPDATE school_leads SET status = $1 WHERE id = $2", [status, req.params.id]);
    res.json({ success: true });
  } catch (err) {
    console.error("updateLeadStatus error:", err);
    res.status(500).json({ success: false, message: "Failed to update status" });
  }
};

exports.deleteLead = async (req, res) => {
  if (!isAdminSession(req)) {
    return res.status(403).json({ success: false, message: "Admin access required" });
  }
  try {
    await pool.query("DELETE FROM school_leads WHERE id = $1", [req.params.id]);
    res.redirect("/admin/school-leads");
  } catch (err) {
    console.error("deleteLead error:", err);
    res.status(500).json({ success: false, message: "Failed to delete lead" });
  }
};

// Builds the proposal deck exactly once from the admin-reviewed `content`
// (same shape buildProposalDeckFromContent already takes for a manual
// download — see pitchDeckGeneratorService.js), then emails that same
// buffer to every selected lead individually so each gets their own
// message rather than one email with everyone in the recipient list.
exports.sendProposalToLeads = async (req, res) => {
  if (!isAdminSession(req)) {
    return res.status(403).json({ success: false, message: "Admin access required" });
  }

  const { leadIds, content, subject, message, format } = req.body;
  if (!Array.isArray(leadIds) || !leadIds.length) {
    return res.status(400).json({ success: false, message: "No leads selected" });
  }
  if (!content || typeof content !== "object") {
    return res.status(400).json({ success: false, message: "Missing proposal content" });
  }
  if (!subject || !String(subject).trim()) {
    return res.status(400).json({ success: false, message: "Missing email subject" });
  }

  try {
    const deck =
      String(format || "pptx").toLowerCase() === "pdf"
        ? await buildProposalPdfFromContent(content, { triggeredByUserId: req.session.user.id })
        : await buildProposalDeckFromContent(content, { triggeredByUserId: req.session.user.id });

    const leadsResult = await pool.query(
      "SELECT id, school_name, email FROM school_leads WHERE id = ANY($1::int[])",
      [leadIds]
    );

    const htmlMessage = `<p>${String(message || "").trim().replace(/\n/g, "<br>") || "Please find our partnership proposal attached."}</p>`;

    const results = [];
    for (const lead of leadsResult.rows) {
      try {
        await sendEmailWithAttachment(lead.email, subject, htmlMessage, deck.filename, deck.buffer);
        await pool.query(
          `UPDATE school_leads
           SET last_proposal_sent_at = NOW(), last_proposal_audience = $1,
               status = CASE WHEN status = 'new' THEN 'contacted' ELSE status END
           WHERE id = $2`,
          [content.audience || "schools", lead.id]
        );
        results.push({ id: lead.id, email: lead.email, sent: true });
      } catch (err) {
        console.error(`sendProposalToLeads: failed for lead ${lead.id} (${lead.email}):`, err.message);
        results.push({ id: lead.id, email: lead.email, sent: false, error: err.message });
      }
    }

    res.json({ success: true, results });
  } catch (err) {
    console.error("sendProposalToLeads error:", err);
    res.status(500).json({ success: false, message: "Failed to build or send the proposal" });
  }
};
