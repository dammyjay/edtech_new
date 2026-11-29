const pool = require("../models/db");
const cloudinary = require("../utils/cloudinary");
const fs = require("fs");
const { redirectToLogin } = require("../middlewares/auth");

exports.showForm = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  const result = await pool.query("SELECT * FROM company_info LIMIT 1");
  res.render("admin/company", {
    info: result.rows[0] || {},
    title: "company info",
    role: "admin",
    users: req.session.user,
  });
};


exports.saveInfo = async (req, res) => {
  const {
    vision, mission, history, company, marquee_message,
    certificate_signee_name, certificate_title,
    lab_new_project_coin_cost, lab_remix_owner_coin_reward,
  } = req.body;
  let logo_url = null;
  let hero_image_url = null;
  let certificate_background_url = null;
  let certificate_signature_url = null;

  // Upload logo if provided
  if (req.files && req.files.logo && req.files.logo[0]) {
    const logoPath = req.files.logo[0].path;
    const logoUpload = await cloudinary.uploader.upload(logoPath, {
      folder: "company_logos",
    });
    logo_url = logoUpload.secure_url;
    // fs.unlinkSync(logoPath); // Remove temp file
  }

  // Upload hero image if provided
  if (req.files && req.files.heroImage && req.files.heroImage[0]) {
    const heroPath = req.files.heroImage[0].path;
    const heroUpload = await cloudinary.uploader.upload(heroPath, {
      folder: "hero_images",
    });
    hero_image_url = heroUpload.secure_url;
    // fs.unlinkSync(heroPath); // Remove temp file
  }

  // Upload certificate background/signature if provided — see
  // views/partials/certificate.html + utils/generateCertificate.js, which
  // use these (falling back to the built-in defaults when unset).
  if (req.files && req.files.certificateBackground && req.files.certificateBackground[0]) {
    const bgUpload = await cloudinary.uploader.upload(req.files.certificateBackground[0].path, {
      folder: "certificate_template",
    });
    certificate_background_url = bgUpload.secure_url;
  }
  if (req.files && req.files.certificateSignature && req.files.certificateSignature[0]) {
    const sigUpload = await cloudinary.uploader.upload(req.files.certificateSignature[0].path, {
      folder: "certificate_template",
    });
    certificate_signature_url = sigUpload.secure_url;
  }

  // Get current info
  const result = await pool.query(
    "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
  );
  // Blank/non-numeric input falls back to the existing value (new row:
  // the column's own DEFAULT) rather than writing NULL/NaN and silently
  // making every lab project free — same "keep old value if new one
  // wasn't really provided" spirit as the logo/hero URL fallbacks below.
  const parsedNewProjectCost = parseInt(lab_new_project_coin_cost, 10);
  const parsedRemixReward = parseInt(lab_remix_owner_coin_reward, 10);
  if (result.rows.length === 0) {
    // Insert
    await pool.query(
      `INSERT INTO company_info
        (logo_url, vision, mission, history, hero_image_url, company_name, marquee_message,
         certificate_background_url, certificate_signature_url, certificate_signee_name, certificate_title,
         lab_new_project_coin_cost, lab_remix_owner_coin_reward)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, COALESCE($12, 50), COALESCE($13, 20))`,
      [
        logo_url, vision, mission, history, hero_image_url, company, marquee_message,
        certificate_background_url, certificate_signature_url, certificate_signee_name, certificate_title,
        isNaN(parsedNewProjectCost) ? null : parsedNewProjectCost,
        isNaN(parsedRemixReward) ? null : parsedRemixReward,
      ]
    );
  } else {
    // Update (keep old URLs if new not provided)
    const current = result.rows[0];
    await pool.query(
      `UPDATE company_info
       SET logo_url = $1, vision = $2, mission = $3, history = $4, hero_image_url = $5, company_name = $6, marquee_message = $7,
           certificate_background_url = $8, certificate_signature_url = $9, certificate_signee_name = $10, certificate_title = $11,
           lab_new_project_coin_cost = $12, lab_remix_owner_coin_reward = $13
       WHERE id = $14`,
      [
        logo_url || current.logo_url,
        vision,
        mission,
        history,
        hero_image_url || current.hero_image_url,
        company || current.company_name,
        marquee_message || current.marquee_message || "",
        certificate_background_url || current.certificate_background_url,
        certificate_signature_url || current.certificate_signature_url,
        certificate_signee_name || current.certificate_signee_name,
        certificate_title || current.certificate_title,
        isNaN(parsedNewProjectCost) ? current.lab_new_project_coin_cost : parsedNewProjectCost,
        isNaN(parsedRemixReward) ? current.lab_remix_owner_coin_reward : parsedRemixReward,
        current.id,
      ]
    );
  }

  res.redirect("/admin/company");
};

exports.showForm = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  try {
    // Get latest company info
    const result = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const info = result.rows[0] || {};

    const templatesRes = await pool.query(
      "SELECT * FROM certificate_templates ORDER BY created_at DESC"
    );

    res.render("admin/company", {
      info,
      title: "company info",
      info,
      role: "admin",
      users: req.session.user,
      certificateTemplates: templatesRes.rows,
    });
  } catch (error) {
    console.error(error);
    res.status(500).send("Server Error");
  }
};

// Certificate template library — see models/initTables.js's
// certificate_templates table and services/issueCertificate.js's
// getActiveCertificateTemplate for how the active row is actually used.
exports.createCertificateTemplate = async (req, res) => {
  const { name, signee_name, title } = req.body;
  if (!name || !name.trim()) {
    return res.status(400).json({ success: false, message: "A template name is required." });
  }
  if (!req.files || !req.files.cert_template_background || !req.files.cert_template_background[0]) {
    return res.status(400).json({ success: false, message: "A background image is required." });
  }

  try {
    const backgroundUrl = req.files.cert_template_background[0].path;
    const signatureUrl = req.files.cert_template_signature && req.files.cert_template_signature[0]
      ? req.files.cert_template_signature[0].path
      : null;

    // The very first template a platform ever saves here becomes active
    // automatically — otherwise nothing would use the library at all
    // until someone separately clicks Activate, a confusing extra step
    // for what's obviously meant to be "my certificate template" at that
    // point.
    const countRes = await pool.query("SELECT COUNT(*) FROM certificate_templates");
    const isFirst = parseInt(countRes.rows[0].count, 10) === 0;

    const inserted = await pool.query(
      `INSERT INTO certificate_templates (name, background_url, signature_url, signee_name, title, is_active)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [name.trim(), backgroundUrl, signatureUrl, signee_name || null, title || null, isFirst]
    );

    res.json({ success: true, template: inserted.rows[0] });
  } catch (err) {
    console.error("createCertificateTemplate error:", err.message);
    res.status(500).json({ success: false, message: "Couldn't save that template." });
  }
};

exports.activateCertificateTemplate = async (req, res) => {
  const { id } = req.params;
  try {
    const existing = await pool.query("SELECT id FROM certificate_templates WHERE id = $1", [id]);
    if (!existing.rows.length) {
      return res.status(404).json({ success: false, message: "Template not found." });
    }
    await pool.query("UPDATE certificate_templates SET is_active = false WHERE is_active = true");
    await pool.query("UPDATE certificate_templates SET is_active = true WHERE id = $1", [id]);
    res.json({ success: true });
  } catch (err) {
    console.error("activateCertificateTemplate error:", err.message);
    res.status(500).json({ success: false, message: "Couldn't activate that template." });
  }
};

exports.deleteCertificateTemplate = async (req, res) => {
  const { id } = req.params;
  try {
    await pool.query("DELETE FROM certificate_templates WHERE id = $1", [id]);
    res.json({ success: true });
  } catch (err) {
    console.error("deleteCertificateTemplate error:", err.message);
    res.status(500).json({ success: false, message: "Couldn't delete that template." });
  }
};

// Bulk action (client-requested): re-render every already-issued
// certificate against whatever the active template looks like right now.
// Fire-and-forget — never awaited here, since a real run is several
// minutes (services/issueCertificate.js's regenerateAllCertificates has
// the full explanation). Responds immediately so the admin's browser/the
// request never hangs or risks a gateway timeout.
exports.regenerateAllCertificates = async (req, res) => {
  const { regenerateAllCertificates } = require("../services/issueCertificate");

  res.json({ success: true, message: "Regeneration started in the background — this can take a few minutes for a large number of certificates." });

  regenerateAllCertificates({
    concurrency: 1,
    onProgress: ({ done, total, failed }) => {
      console.log(`Certificate regeneration: ${done}/${total} done (${failed} failed so far)`);
    },
  })
    .then(({ total, failed }) => {
      console.log(`Certificate regeneration complete: ${total - failed}/${total} succeeded.`);
    })
    .catch((err) => {
      console.error("regenerateAllCertificates background job error:", err.message);
    });
};
