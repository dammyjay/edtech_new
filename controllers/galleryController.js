
const pool = require("../models/db");
// const uploadToCloudinary = require("../utils/cloudinary"); // assuming you already use this
const cloudinary = require("../utils/cloudinary");
const fs = require("fs");
const { redirectToLogin } = require("../middlewares/auth");


// GET gallery page
exports.getGallery = async (req, res) => {
  const categories = await pool.query(
    "SELECT * FROM gallery_categories ORDER BY position ASC, id ASC"
  );
  const images = await pool.query(`
    SELECT gi.*, gc.name as category_name
    FROM gallery_images gi
    JOIN gallery_categories gc ON gi.category_id = gc.id
    ORDER BY gi.uploaded_at DESC
  `);

  const infoResult = await pool.query(
    "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
  );
  const info = infoResult.rows[0] || {};
  const user = req.session.user;

  let walletBalance = 0;
  if (user) {
    const wallet = await pool.query(
      "SELECT wallet_balance2 FROM users2 WHERE email = $1",
      [user.email]
    );
    walletBalance = wallet.rows[0]?.wallet_balance2 || 0;
  }

  res.render("gallery", {
    categories: categories.rows,
    images: images.rows,
    info,
    isLoggedIn: !!user,
    users: user,
    walletBalance,
    subscribed: req.query.subscribed,
    paid: req.query.paid,
    info: infoResult.rows[0] || {},
    role: "admin",
    activePage: "gallery",
  });
};

// GET admin gallery dashboard
exports.getAdminGallery = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  const categories = await pool.query(
    "SELECT * FROM gallery_categories ORDER BY position ASC, id ASC"
  );
  const images = await pool.query(`
    SELECT gi.*, gc.name as category_name
    FROM gallery_images gi
    JOIN gallery_categories gc ON gi.category_id = gc.id
    ORDER BY gi.uploaded_at DESC
  `);

  const infoResult = await pool.query(
    "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
  );
  const info = infoResult.rows[0] || {};

  res.render("admin/gallery", {
    categories: categories.rows,
    images: images.rows,
    info,
    info: infoResult.rows[0] || {},
    role: "admin",
    users: req.session.user,
      activePage: "gallery",
  });
};

// Upload new image(s) — accepts one or many files under the "images"
// field (routes/galleryRoutes.js's upload.array), so admins can select a
// whole batch at once instead of repeating the modal per image. A shared
// title applies to every file in the batch; left blank, each image falls
// back to its own filename, cleaned up for display.
exports.uploadGalleryImage = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  const { title, category_id } = req.body;
  const files = req.files || [];
  if (!files.length) return res.redirect("/admin/gallery");

  try {
    for (const file of files) {
      const result = await cloudinary.uploader.upload(file.path, {
        folder: "image",
      });
      if (fs.existsSync(file.path)) fs.unlinkSync(file.path);

      const fallbackTitle = file.originalname
        .replace(/\.[^/.]+$/, "")
        .replace(/[_-]+/g, " ")
        .trim();

      await pool.query(
        "INSERT INTO gallery_images (title, image_url, category_id) VALUES ($1, $2, $3)",
        [title?.trim() || fallbackTitle || "Untitled", result.secure_url, category_id]
      );
    }
  } catch (err) {
    console.error("uploadGalleryImage error:", err);
    // Clean up any temp files multer still has on disk for files that
    // didn't make it to the try block's own unlink (e.g. a failed upload
    // partway through the batch).
    files.forEach((file) => {
      if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
    });
  }

  res.redirect("/admin/gallery");
};

// Create category
exports.createCategory = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  const { name } = req.body;
  await pool.query("INSERT INTO gallery_categories (name) VALUES ($1)", [name]);
  res.redirect("/admin/gallery");
};

// Delete image
exports.deleteImage = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  const { id } = req.params;
  await pool.query("DELETE FROM gallery_images WHERE id = $1", [id]);
  res.redirect("/admin/gallery");
};

// Persist a new category display order after a drag-and-drop reorder on
// the admin gallery page. Body: { order: [categoryId, categoryId, ...] }
// in the user's desired order — position is just that array index.
exports.reorderCategories = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return res.status(403).json({ success: false, message: "Not authorized" });
  }
  const { order } = req.body;
  if (!Array.isArray(order) || !order.length) {
    return res.status(400).json({ success: false, message: "Invalid order" });
  }

  try {
    await Promise.all(
      order.map((id, index) =>
        pool.query("UPDATE gallery_categories SET position = $1 WHERE id = $2", [
          index,
          id,
        ])
      )
    );
    res.json({ success: true });
  } catch (err) {
    console.error("reorderCategories error:", err);
    res.status(500).json({ success: false, message: "Could not save order" });
  }
};

// Delete category
exports.deleteCategory = async (req, res) => {
  if (!req.session.user || req.session.user.role !== "admin") {
    return redirectToLogin(req, res);
  }
  
  const { id } = req.params;
  await pool.query("DELETE FROM gallery_categories WHERE id = $1", [id]);
  res.redirect("/admin/gallery");
};
