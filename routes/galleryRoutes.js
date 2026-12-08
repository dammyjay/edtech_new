const express = require("express");
const router = express.Router();
const multer = require("multer");
const upload = multer({ dest: "uploads/" }); // or Cloudinary config
// Also hardcoded client-side in views/admin/gallery.ejs (so the picker can
// warn and trim before even submitting) — keep the two in sync if this
// changes.
const MAX_GALLERY_UPLOAD_BATCH = 40;
const galleryController = require("../controllers/galleryController");
const { ensureCsrfToken, verifyCsrfToken } = require("../middlewares/csrf");

router.get("/gallery", galleryController.getGallery);

// Scoped to /admin/gallery only — /gallery above is a genuinely public,
// anonymous-browsable page, and ensureCsrfToken would force a session
// row to be created for every anonymous visitor if applied blanket.
router.use("/admin/gallery", ensureCsrfToken, verifyCsrfToken);

router.get("/admin/gallery", galleryController.getAdminGallery);

// Selecting more than MAX_GALLERY_UPLOAD_BATCH files (easy to do picking a
// whole phone photo album at once) makes multer throw a MulterError with
// the unhelpful message "Unexpected file field" — without catching it
// here, that fell through to the app-wide error page and showed the admin
// that raw multer message verbatim instead of saying what actually
// happened. Any other multer error on this route (e.g. a non-image file
// slipping past the client-side filter) gets the same friendly treatment.
router.post(
  "/admin/gallery/upload",
  (req, res, next) => {
    upload.array("images", MAX_GALLERY_UPLOAD_BATCH)(req, res, (err) => {
      if (err instanceof multer.MulterError) {
        const message =
          err.code === "LIMIT_UNEXPECTED_FILE"
            ? `You can upload at most ${MAX_GALLERY_UPLOAD_BATCH} images at once — please select fewer and try again.`
            : `Upload failed: ${err.message}`;
        return res.redirect("/admin/gallery?uploadError=" + encodeURIComponent(message));
      }
      next(err);
    });
  },
  galleryController.uploadGalleryImage
);
router.post("/admin/gallery/create-category", galleryController.createCategory);
router.post("/admin/gallery/reorder-categories", galleryController.reorderCategories);
router.post("/admin/gallery/delete-image/:id", galleryController.deleteImage);
router.post(
  "/admin/gallery/delete-category/:id",
  galleryController.deleteCategory
);

module.exports = router;
