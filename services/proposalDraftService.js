// services/proposalDraftService.js
//
// Persistence for Partnership Proposal drafts (views/admin/dashboard.ejs's
// proposal panel) — lets an admin come back to a draft they already
// generated/edited (after a refresh, or days later) and download/send it
// again without re-running the AI draft and re-editing every field from
// scratch. Stores the same `content` object proposalDeckTemplate.js/
// proposalHtmlRenderer.js already render from — never a rendered PDF/PPTX
// buffer, since those are always cheaply regenerated from `content` on
// demand (same single-source-of-truth principle as the live preview).

const pool = require("../models/db");

async function saveProposalDraft({ id, content, triggeredByUserId }) {
  const recipientName = content.recipientName || null;
  const audience = content.audience || null;
  const template = content.template || null;

  if (id) {
    const result = await pool.query(
      `UPDATE proposal_drafts
       SET recipient_name = $1, audience = $2, template = $3, content = $4, updated_at = NOW()
       WHERE id = $5
       RETURNING id`,
      [recipientName, audience, template, JSON.stringify(content), id]
    );
    if (result.rowCount) return result.rows[0].id;
    // Fall through to insert if the given id no longer exists (e.g. it was
    // deleted elsewhere) — never silently lose the admin's save.
  }

  const result = await pool.query(
    `INSERT INTO proposal_drafts (recipient_name, audience, template, content, created_by)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [recipientName, audience, template, JSON.stringify(content), triggeredByUserId || null]
  );
  return result.rows[0].id;
}

// Metadata only — never the full content JSONB — so the "Recent Proposals"
// list stays cheap to load even once there are many saved drafts.
async function listProposalDrafts(limit = 50) {
  const result = await pool.query(
    `SELECT id, recipient_name, audience, template, created_at, updated_at
     FROM proposal_drafts
     ORDER BY updated_at DESC
     LIMIT $1`,
    [limit]
  );
  return result.rows;
}

async function getProposalDraft(id) {
  const result = await pool.query(`SELECT id, content FROM proposal_drafts WHERE id = $1`, [id]);
  return result.rows[0] || null;
}

async function duplicateProposalDraft(id) {
  const existing = await getProposalDraft(id);
  if (!existing) return null;
  return saveProposalDraft({ content: existing.content, triggeredByUserId: null });
}

async function deleteProposalDraft(id) {
  const result = await pool.query(`DELETE FROM proposal_drafts WHERE id = $1`, [id]);
  return result.rowCount > 0;
}

module.exports = {
  saveProposalDraft,
  listProposalDrafts,
  getProposalDraft,
  duplicateProposalDraft,
  deleteProposalDraft,
};
