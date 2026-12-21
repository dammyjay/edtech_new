// Arduino Lab 3D "Toolbox": save 3D models built in the lab's 3D builder
// (public/labs/js/arduino3dBuilder.js), reuse them in any project, and
// share them publicly so anyone can insert (and re-edit) them — a small
// public model library. Table: arduino_3d_models (models/initTables.js).
const pool = require("../models/db");

const MAX_MODEL_BYTES = 400 * 1024;     // the shape list (JSON)
const MAX_THUMB_BYTES = 120 * 1024;     // the JPEG data URL
const MAX_SHAPES = 600;                 // counting group children
const MAX_PER_USER = 200;

const userId = (req) => req.session && req.session.user && req.session.user.id;
const isAdmin = (req) => req.session && req.session.user && req.session.user.role === "admin";

function countShapes(shapes, depth = 0) {
  if (!Array.isArray(shapes) || depth > 8) return Infinity;
  let n = 0;
  for (const s of shapes) {
    if (!s || typeof s !== "object") return Infinity;
    n += 1 + (s.children ? countShapes(s.children, depth + 1) : 0);
  }
  return n;
}

// Only what the builder itself produces gets stored: an object with a
// shapes array of plain objects, bounded in size and nesting.
function validModel(model) {
  if (!model || typeof model !== "object" || !Array.isArray(model.shapes) || !model.shapes.length) return "The model has no shapes.";
  if (JSON.stringify(model).length > MAX_MODEL_BYTES) return "That model is too large to save (over 400 KB).";
  const n = countShapes(model.shapes);
  if (!Number.isFinite(n) || n > MAX_SHAPES) return `That model has too many shapes (max ${MAX_SHAPES}).`;
  return null;
}

function validThumb(t) {
  return typeof t === "string" && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(t) && t.length <= MAX_THUMB_BYTES;
}

// GET /labs/arduino/models?scope=mine|public&q=
exports.listModels = async (req, res) => {
  try {
    const me = userId(req);
    const mine = req.query.scope === "mine";
    const q = String(req.query.q || "").trim().slice(0, 80);
    const params = [me];
    let where = mine ? "m.owner_id = $1" : "m.is_public = true";
    if (q) { params.push(`%${q}%`); where += ` AND (m.name ILIKE $2 OR m.description ILIKE $2)`; }
    const { rows } = await pool.query(
      `SELECT m.id, m.name, m.description, m.thumbnail, m.is_public, m.downloads, m.created_at,
              (m.owner_id = $1) AS mine, u.fullname AS owner_name
         FROM arduino_3d_models m LEFT JOIN users2 u ON u.id = m.owner_id
        WHERE ${where}
        ORDER BY ${mine ? "m.updated_at DESC" : "m.downloads DESC, m.created_at DESC"}
        LIMIT 120`,
      params
    );
    res.json({ success: true, models: rows });
  } catch (err) {
    console.error("ARDUINO 3D MODEL LIST ERROR:", err);
    res.status(500).json({ success: false, message: "Couldn't load models." });
  }
};

// GET /labs/arduino/models/:id — the full model, for inserting. Own or public only.
exports.getModel = async (req, res) => {
  try {
    const me = userId(req);
    const { rows } = await pool.query(
      `SELECT id, name, model, owner_id, is_public FROM arduino_3d_models WHERE id = $1`,
      [Number(req.params.id) || 0]
    );
    const m = rows[0];
    if (!m || (m.owner_id !== me && !m.is_public && !isAdmin(req))) {
      return res.status(404).json({ success: false, message: "Model not found." });
    }
    if (m.owner_id !== me) {
      await pool.query(`UPDATE arduino_3d_models SET downloads = downloads + 1 WHERE id = $1`, [m.id]);
    }
    res.json({ success: true, model: { id: m.id, name: m.name, model: m.model } });
  } catch (err) {
    console.error("ARDUINO 3D MODEL GET ERROR:", err);
    res.status(500).json({ success: false, message: "Couldn't load that model." });
  }
};

// POST /labs/arduino/models  { name, description, model, thumbnail, isPublic }
exports.saveModel = async (req, res) => {
  try {
    const me = userId(req);
    const name = String(req.body.name || "").trim().slice(0, 120);
    const description = String(req.body.description || "").trim().slice(0, 500);
    if (!name) return res.status(400).json({ success: false, message: "Give your model a name." });
    const problem = validModel(req.body.model);
    if (problem) return res.status(400).json({ success: false, message: problem });
    const thumbnail = validThumb(req.body.thumbnail) ? req.body.thumbnail : null;
    const count = await pool.query(`SELECT COUNT(*)::int AS n FROM arduino_3d_models WHERE owner_id = $1`, [me]);
    if (count.rows[0].n >= MAX_PER_USER) {
      return res.status(400).json({ success: false, message: `You've reached ${MAX_PER_USER} saved models — delete some first.` });
    }
    const { rows } = await pool.query(
      `INSERT INTO arduino_3d_models (owner_id, name, description, model, thumbnail, is_public)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [me, name, description, { version: 1, shapes: req.body.model.shapes }, thumbnail, !!req.body.isPublic]
    );
    res.json({ success: true, id: rows[0].id });
  } catch (err) {
    console.error("ARDUINO 3D MODEL SAVE ERROR:", err);
    res.status(500).json({ success: false, message: "Couldn't save the model." });
  }
};

// POST /labs/arduino/models/:id/visibility  { isPublic }
exports.setVisibility = async (req, res) => {
  try {
    const { rowCount } = await pool.query(
      `UPDATE arduino_3d_models SET is_public = $1, updated_at = NOW() WHERE id = $2 AND owner_id = $3`,
      [!!req.body.isPublic, Number(req.params.id) || 0, userId(req)]
    );
    if (!rowCount) return res.status(404).json({ success: false, message: "Model not found." });
    res.json({ success: true });
  } catch (err) {
    console.error("ARDUINO 3D MODEL VISIBILITY ERROR:", err);
    res.status(500).json({ success: false, message: "Couldn't update the model." });
  }
};

// POST /labs/arduino/models/:id/delete — the owner, or an admin (moderation).
exports.deleteModel = async (req, res) => {
  try {
    const id = Number(req.params.id) || 0;
    const { rowCount } = isAdmin(req)
      ? await pool.query(`DELETE FROM arduino_3d_models WHERE id = $1`, [id])
      : await pool.query(`DELETE FROM arduino_3d_models WHERE id = $1 AND owner_id = $2`, [id, userId(req)]);
    if (!rowCount) return res.status(404).json({ success: false, message: "Model not found." });
    res.json({ success: true });
  } catch (err) {
    console.error("ARDUINO 3D MODEL DELETE ERROR:", err);
    res.status(500).json({ success: false, message: "Couldn't delete the model." });
  }
};

// Exposed for tests.
exports._validModel = validModel;
exports._validThumb = validThumb;
