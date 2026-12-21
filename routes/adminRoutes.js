const express = require("express");
const pool = require("../models/db");
const router = express.Router();
const { upload, lessonUpload, lessonSlideUpload, editorImageUpload } = require("../middlewares/upload");

// const parser = require("../middlewares/upload");
// const upload = require("../middlewares/upload");
const { ensureAdmin } = require("../middlewares/auth");
const { loginLimiter } = require("../middlewares/rateLimiters");
const { ensureCsrfToken, verifyCsrfToken } = require("../middlewares/csrf");
const activityLoggerMiddleware = require("../middlewares/activityMiddleware");

const adminController = require("../controllers/adminController");
const companyController = require("../controllers/companyController");
const learningController = require("../controllers/learningController");
const lessonLabController = require("../controllers/lessonLabController");
const externalProjectController = require("../controllers/externalProjectController");
const userController = require("../controllers/userController")
const reportController = require("../controllers/reportController");
const reportsAdminController = require("../controllers/reportsAdminController");
const schoolLeadsController = require("../controllers/schoolLeadsController");
const surveyController = require("../controllers/surveyController");
const adminReminderController = require("../controllers/adminReminderController");
const archiveController = require("../controllers/archiveController");
const { getCourseById } = require("../models/courseModel"); // adjust path if needed
const { getModulesByCourse } = require("../models/moduleModel"); // adjust path if needed
const {
  getQuizzesByLesson,
  createQuiz,
  deleteQuiz,
  getLessonAssignments,
  createLessonAssignment,
  deleteLessonAssignment,
  getModuleAssignments,
  createModuleAssignment,
  deleteModuleAssignment,
  getCourseProjects,
  createCourseProject,
  deleteCourseProject,
} = require("../controllers/learningController");

const multer = require("multer");
const path = require("path");

const storage2 = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, "uploads/"); // make sure this folder exists
  },
  filename: function (req, file, cb) {
    cb(null, Date.now() + path.extname(file.originalname));
  },
});

// Used only for the CSV bulk-user-import route below — previously no
// size limit and no type filter, so any file of any size could be
// uploaded here and would sit permanently in uploads/ (the controller
// never deleted it after processing).
const upload2 = multer({
  storage: storage2,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (path.extname(file.originalname).toLowerCase() !== ".csv") {
      return cb(new Error("Only .csv files are accepted for bulk import."));
    }
    cb(null, true);
  },
});

router.get("/login", adminController.showLogin);
router.post("/login", loginLimiter, adminController.login);

router.post("/student/avatar-login", loginLimiter, adminController.avatarPinLogin);

router.get(
  "/classroom/:classroomId/students",
  adminController.getClassroomStudents,
);

// NEW API ROUTES
router.get("/api/schools", adminController.getSchoolsApi);

router.get(
  "/api/schools/:schoolId/classrooms",
  adminController.getSchoolClassrooms,
);

  router.get("/forgot-password", adminController.showForgotPasswordForm);
  router.post("/forgot-password", loginLimiter, adminController.handleForgotPassword);
  router.get("/reset-password/:token", adminController.showResetPasswordForm);
  router.post("/reset-password/:token", loginLimiter, adminController.handleResetPassword);

// Used by the (unauthenticated) login page itself, views/admin/login.ejs,
// to populate its school -> classroom -> student avatar-login picker
// before anyone is logged in — moved up from its old spot further down
// this file (search "getClassroomStudents") so it stays reachable once
// ensureAdmin below gates everything else in this router.
router.get("/classrooms/:id/students", adminController.getClassroomStudents);

// Every route above this line is a genuine pre-login surface (the login
// page itself, its avatar/PIN picker, and password reset). Everything
// below requires an authenticated admin session — this file previously
// had NO auth middleware anywhere (the `ensureAdmin` imported at the top
// didn't even exist as an export until now), leaving ~180 routes,
// including destructive ones like deleteUser/updateUser/resetPassword,
// reachable by anyone with no login at all.
router.use(ensureAdmin);

// CSRF protection for everything below — placed after ensureAdmin (not
// app-wide) so an anonymous visitor to a public page never gets a session
// row created just for a CSRF token (this app uses saveUninitialized:
// false specifically to avoid that). ensureCsrfToken makes
// res.locals.csrfToken available to every view this router renders (see
// the <meta name="csrf-token"> tag in partials/adminHeader.ejs +
// public/js/csrf.js, which auto-attaches it to same-origin fetch() calls
// and form submits); verifyCsrfToken rejects any POST/PUT/PATCH/DELETE
// below that doesn't carry a valid one — GET/HEAD/OPTIONS pass through
// untouched.
router.use(ensureCsrfToken, verifyCsrfToken);

// Admin's own profile page — getAdminProfile/updateAdminProfile existed in
// adminController.js but were never wired to a route (dead code; the nav's
// own "Profile" link pointed at the shared, non-admin /profile instead).
router.get("/profile", adminController.getAdminProfile);
router.post("/profile", upload.single("profile_picture"), adminController.updateAdminProfile);

// Archive screen — everything "Delete" now archives first (see
// controllers/archiveController.js) lands here for review, restore, or a
// separate, explicit permanent delete. Admin-only, same as every route in
// this file below ensureAdmin.
router.get("/archive", archiveController.getArchivePage);
router.get("/archive/:entity/:id/impact", archiveController.getImpact);
router.post("/archive/:entity/:id/restore", archiveController.restoreEntity);
router.post("/archive/:entity/:id/delete-permanent", archiveController.deleteEntityPermanently);

  // /admin (bare root) used to render the Newsletters page directly — a
  // leftover duplicate of the newsletters page's own real route at
  // /admin/newsletters (routes/newsletterRoutes.js), which already works
  // fine on its own. Landing on Newsletters instead of the actual
  // dashboard on first open was a navigation surprise, not an intended
  // shortcut — redirect to the real dashboard instead.
router.get("/", (req, res) => res.redirect("/admin/dashboard"));

router.get(
    "/dashboard/charts/users",
    adminController.getUserGrowthChart
);

router.get(
  "/dashboard/overview",
  adminController.getDashboardOverview,
);
router.get("/dashboard/business", adminController.getBusinessDashboard);

router.get("/dashboard/learning", adminController.getLearningDashboard);

router.get("/dashboard/schools", adminController.getSchoolsDashboard);

router.get("/dashboard/finance", adminController.getFinanceDashboard);

router.get("/dashboard/engagement", adminController.getEngagementDashboard);
router.get(
  "/dashboard/course/:courseId",
  adminController.getCourseAnalytics
);
router.get(
  "/students/:userId/activities",
  adminController.getStudentActivities,
);
router.get("/dashboard", adminController.dashboard);
router.get("/users/filter", adminController.filterUsersAjax);


router.get("/analytics/export", adminController.exportAnalyticsPDF);
router.get("/analytics", adminController.analyticsPage);
router.get("/email-log", adminController.emailLogPage);
router.get("/stats/overview", adminController.overview);
// Enable avatar/PIN for one student
// router.post("/users/:userId/enable-avatar-login", adminController.enableAvatarPinLogin);

router.post(
  "/students/:userId/generate-avatar",
  adminController.generateStudentAvatar,
);

router.post(
  "/schools/:schoolId/generate-avatars",
  adminController.bulkGenerateAvatars,
);
router.post(
  "/schools/:schoolId/generate-avatars-selected",
  adminController.bulkGenerateAvatarsForSelected,
);

router.post(
  "/users/:userId/toggle-avatar-login",
  adminController.toggleAvatarLogin,
);

// Bulk enable for school students. Was registered at the typo'd
// "/schooxls/..." (unreachable — school-details.ejs always called the
// correctly-spelled "/schools/..." path) — fixed as part of adding the
// selected-students variant right below it.
router.post("/schools/:schoolId/bulk-enable-avatar-login", adminController.bulkEnableAvatarLogin);
router.post("/schools/:schoolId/bulk-enable-avatar-login-selected", adminController.bulkEnableAvatarLoginForSelected);

router.post(
  "/migrate-student-login",
  adminController.migrateStudentLoginFeatures,
);
router.post("/add-user", adminController.addUser);
router.get("/check-school/:schoolId", adminController.checkSchool);
router.get("/stats/users", adminController.users);
router.get("/stats/courses", adminController.courses);
router.get("/stats/progress",adminController.progress);
router.get("/stats/quizzes", adminController.quizzes);
router.get("/stats/finance", adminController.finance);
router.get("/stats/feedback", adminController.feedback);
router.get("/stats/activity", adminController.activity);
router.get(
  "/stats/event-payments/details",
  adminController.eventPaymentDetails
);

router.get("/feedback", adminController.viewFeedback);

// Admin API (JSON)
router.get("/feedback/api", adminController.getFeedbackAPI);
router.get("/feedback/export/pdf", adminController.exportFeedbackPDF);
router.get("/feedback/export/csv", adminController.exportFeedbackCSV);
router.get("/feedback/export/excel", adminController.exportFeedbackExcel);
router.get("/feedback/detail/:id", adminController.getFeedbackDetail);
router.post("/feedback/publish/:id", adminController.togglePublish);
router.delete("/feedback/delete/:id", adminController.deleteFeedback);

// Project gallery moderation (controllers/adminController.js) — filtered
// view of published lab_projects, separate from the generic table
// browser (report review still goes through that, see the comment on
// getProjectGalleryModerationPage).
router.get("/project-gallery", adminController.getProjectGalleryModerationPage);
router.get("/project-gallery/projects", adminController.getAdminGalleryProjects);
router.post("/project-gallery/:id/unpublish", adminController.adminUnpublishProject);



router.get("/logout", adminController.logout);


router.get("/users/edit/:id", adminController.editUserForm);
router.post("/users/delete/:id", adminController.deleteUser);
router.post("/users/edit/:id", adminController.updateUser);

router.post(
  "/schools/:schoolId/users/:userId/reset-password",
  adminController.resetPassword
);
// company Info routes
router.get("/company", companyController.showForm);

// POST form with multiple file uploads mini
router.post(
  "/company",
  upload.fields([
    { name: "logo", maxCount: 1 },
    { name: "heroImage", maxCount: 1 },
    { name: "certificateBackground", maxCount: 1 },
    { name: "certificateSignature", maxCount: 1 },
  ]),
  companyController.saveInfo
);

// Certificate template library (client-requested: more than one template
// to choose from) — see models/initTables.js's certificate_templates and
// services/issueCertificate.js's getActiveCertificateTemplate.
router.post(
  "/company/certificate-templates",
  upload.fields([
    { name: "cert_template_background", maxCount: 1 },
    { name: "cert_template_signature", maxCount: 1 },
  ]),
  companyController.createCertificateTemplate
);
router.post("/company/certificate-templates/:id/activate", companyController.activateCertificateTemplate);
router.post("/company/certificate-templates/:id/delete", companyController.deleteCertificateTemplate);

// Bulk "re-render every issued certificate against the active template"
// action (client-requested, after changing/uploading a new template).
router.post("/company/certificates/regenerate-all", companyController.regenerateAllCertificates);

// Career Pathways
router.get("/pathways", adminController.showPathways);
// router.post("/admin/pathways", adminController.createPathway);
router.post(
  "/pathways",
  upload.single("thumbnail"),
  adminController.createPathway
);
router.post(
  "/pathways/edit/:id",
  upload.single("thumbnail"),
  adminController.editPathway
);

router.post("/pathways/delete/:id", adminController.deletePathway);

// Courses
router.get("/courses", adminController.showCourses);

router.post(
  "/courses",
  upload.fields([
    { name: "thumbnail", maxCount: 1 },
    { name: "curriculum", maxCount: 1 },
    { name: "certificate", maxCount: 1 },
  ]),
  adminController.createCourse
);

router.post(
  "/courses/edit/:id",
  upload.fields([
    { name: "thumbnail", maxCount: 1 },
    { name: "curriculum", maxCount: 1 },
    { name: "certificate", maxCount: 1 },
  ]),
  adminController.editCourse
);

// One-click regenerate — no other fields to fill in, unlike the full edit
// form's "regenerate" checkbox.
router.post("/courses/:id/regenerate-thumbnail", adminController.regenerateCourseThumbnail);

// routes/courses.js
router.get(
  "/courses/:id/curriculum/download",
  adminController.downloadCurriculum
);

router.get("/courses/:id/certificate-preview", adminController.previewCertificate);
router.post("/students/:userId/certificates/:courseId/regenerate", adminController.regenerateStudentCertificate);

// 📘 View Course Curriculum (with proxy streaming support)
router.get("/courses/:id/curriculum", async (req, res) => {
  try {
    const courseId = req.params.id;
    console.log("📘 Loading curriculum for course ID:", courseId);

    const result = await pool.query("SELECT * FROM courses WHERE id = $1", [
      courseId,
    ]);
    if (result.rows.length === 0) {
      console.log("❌ Course not found");
      return res.status(404).send("Course not found");
    }

    const course = result.rows[0];
    console.log("✅ Course found:", course.title);
    console.log("📄 Curriculum URL:", course.curriculum_url);

    if (!course.curriculum_url) {
      return res
        .status(404)
        .send("No curriculum file uploaded for this course.");
    }

    // 🔹 Add a proxy link for embedding (resolves Cloudinary access issues)
    const proxyUrl = `/courses/${course.id}/curriculum/file`;

    // Pass proxy URL to the EJS view
    res.render("courseCurriculum", {
      course,
      proxyUrl,
      fullProxyUrl: `${req.protocol}://${req.get("host")}${proxyUrl}`,
    });
  } catch (err) {
    console.error("❌ Error loading curriculum:", err);
    res.status(500).send("Error loading curriculum: " + err.message);
  }
});

// ✅ Add this route below the one above (to actually serve the file)
router.get("/courses/:id/curriculum/file", async (req, res) => {
  try {
    const { id } = req.params;
    const result = await pool.query(
      "SELECT curriculum_url FROM courses WHERE id=$1",
      [id]
    );
    if (!result.rows.length) return res.status(404).send("Course not found");

    const { curriculum_url } = result.rows[0];
    if (!curriculum_url) return res.status(404).send("No curriculum uploaded");

    const response = await fetch(curriculum_url);
    if (!response.ok) return res.status(500).send("Unable to fetch file");

    res.setHeader(
      "Content-Type",
      response.headers.get("content-type") || "application/octet-stream"
    );
    res.setHeader("Content-Disposition", "inline; filename=curriculum");

    response.body.pipe(res);
  } catch (err) {
    console.error("Proxy error:", err);
    res.status(500).send("Error loading curriculum");
  }
});



router.post("/courses/delete/:id", adminController.deleteCourse);

router.get("/pathways/:id/courses", adminController.showCoursesByPathway);
router.post(
  "/pathways/:id/courses",
  upload.single("thumbnail"),
  adminController.createCourseUnderPathway
);
router.get("/courses/:id", learningController.viewSingleCourse);

// For multiple files (thumbnail + badge)
router.post(
  "/modules/create",
  upload.fields([
    { name: "thumbnail", maxCount: 1 },
    { name: "badge_image", maxCount: 1 },
  ]),
  learningController.createModule
);

router.post(
  "/modules/edit/:id",
  upload.fields([
    { name: "thumbnail", maxCount: 1 },
    { name: "badge_image", maxCount: 1 },
  ]),
  learningController.editModule
);

// One-click regenerate — no other fields to fill in, unlike the full edit
// form's "regenerate" checkboxes.
router.post("/modules/:id/regenerate-thumbnail", learningController.regenerateModuleThumbnail);
router.post("/modules/:id/regenerate-badge", learningController.regenerateModuleBadge);

router.post("/modules/delete/:id", learningController.deleteModule);


router.post("/lessons/create", lessonSlideUpload, learningController.createLesson);

router.post("/lessons/:id/edit", lessonSlideUpload, learningController.editLesson);
router.post("/lessons/:id/delete", learningController.deleteLesson);
router.get("/lessons/:id/json", learningController.getLessonJSON);

// Get-or-create quiz for lesson — POST because it can write (creates the
// quiz row the first time it's opened). Was a GET, which meant a plain
// <img>/link could trigger the write (one-click CSRF); now it also
// requires the admin session this router gates everything behind.
router.post("/lesson/:lessonId/quiz", learningController.getOrCreateLessonQuiz);

// Get / save / delete the lab task attached to a lesson (Blockly/Web)
router.get("/lesson/:lessonId/lab", lessonLabController.getOrCreateLessonLab);
router.post("/lesson/:lessonId/lab", upload.none(), lessonLabController.saveLessonLab);
router.post("/lesson/:lessonId/lab/delete", lessonLabController.deleteLessonLab);

router.post(
  "/lessons/:lessonId/quiz/ai-generate",
  upload.none(),
  learningController.aiGenerateQuizForLesson
);

// Preview AI-generated quiz (no DB save yet)
router.post(
  "/lessons/:lessonId/quiz/ai-preview",
  upload.none(),
  learningController.aiPreviewQuizForLesson
);

// Save confirmed quiz
router.post(
  "/lessons/:lessonId/quiz/ai-save",
  upload.none(),
  learningController.saveAIQuizForLesson
);

// Flashcards — preview then save, same shape as the AI quiz routes
// above, scoped to a whole module instead of one lesson. Also wired in
// routes/instructor.js, so both Admin and Instructor can generate them.
router.post(
  "/modules/:moduleId/flashcards/ai-preview",
  upload.none(),
  learningController.aiPreviewFlashcardsForModule
);
router.post(
  "/modules/:moduleId/flashcards/ai-save",
  upload.none(),
  learningController.saveFlashcardsForModule
);

// Batch CSV upload — reuses upload2 (already scoped to .csv-only, 5MB
// max — see its definition above) rather than introducing another
// multer instance just for this.
router.post(
  "/modules/:moduleId/flashcards/upload",
  upload2.single("file"),
  learningController.bulkUploadFlashcardsForModule
);

// Manage existing flashcards individually (list/add/edit/delete),
// without regenerating the whole set.
router.get("/modules/:moduleId/flashcards/list", learningController.listFlashcardsForModule);
router.post("/modules/:moduleId/flashcards/create", upload.none(), learningController.createFlashcard);
router.post("/flashcards/:id/edit", upload.none(), learningController.updateFlashcard);
router.post("/flashcards/:id/delete", learningController.deleteFlashcard);

// Compulsory module feedback survey — one global, admin-editable question
// bank (controllers/surveyController.js) shown to every student right
// after they finish a module. Page + question CRUD + response viewer.
router.get("/module-survey", surveyController.adminPage);
router.get("/module-survey/questions", surveyController.listQuestions);
router.post("/module-survey/questions", surveyController.createQuestion);
router.post("/module-survey/questions/:id", surveyController.updateQuestion);
router.post("/module-survey/questions/:id/delete", surveyController.deleteQuestion);
router.get("/module-survey/responses", surveyController.getResponses);

// General admin-to-school reminders (controllers/adminReminderController.js,
// services/adminReminderService.js) — ad hoc, not tied to a lesson task;
// resent until a school replies, then a day-before-due-date follow-up
// auto-schedules once the AI judges the reply shows understanding.
router.get("/reminders", adminReminderController.adminPage);
router.get("/reminders/list", adminReminderController.listReminders);
router.get("/reminders/:id", adminReminderController.getReminderDetail);
router.post("/reminders", adminReminderController.createReminder);
router.post("/reminders/:id/close", adminReminderController.closeReminder);
router.post("/reminders/targets/:targetId/mark-understood", adminReminderController.markUnderstoodManually);

// CKEditor 4 image upload (public/js/ckeditorImageUpload.js): files dropped
// or pasted into an editor, and the Image dialog's "Upload" tab. CKEditor
// sends the file as field "upload" and expects { uploaded, url } JSON (or
// { uploaded: 0, error: { message } }). The file is stored untouched, so
// animated GIFs keep playing.
// The stored original stays untouched; the URL put into the lesson asks
// Cloudinary for "f_auto,q_auto": each browser gets the lightest format it
// can show, animation kept (Chrome/Edge/Firefox: animated AVIF/WebP;
// browsers without those: the original GIF). Measured on Cloudinary's demo
// GIF: 6.6 MB -> 55 KB in Chrome, still animated. Cuts the Cloudinary
// bandwidth every student view uses.
function lighterDeliveryUrl(url) {
  if (typeof url !== "string") return url;
  return url.replace(
    /^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/)(?!f_auto)/,
    "$1f_auto,q_auto/"
  );
}

router.post("/editor/upload-image", (req, res) => {
  editorImageUpload.single("upload")(req, res, (err) => {
    if (err) {
      const message = err.code === "LIMIT_FILE_SIZE"
        ? "That image is larger than 25MB."
        : err.message || "Upload failed.";
      return res.status(400).json({ uploaded: 0, error: { message } });
    }
    if (!req.file) return res.status(400).json({ uploaded: 0, error: { message: "No image received." } });
    res.json({ uploaded: 1, fileName: req.file.originalname, url: lighterDeliveryUrl(req.file.path || req.file.secure_url) });
  });
});

// Image upload for the quiz modal's paste/file-picker slots (question
// image + per-option images) — used by both create and edit forms,
// independently of the text-field submit itself.
router.post(
  "/quiz-question/upload-image",
  upload.single("quiz_image"),
  learningController.uploadQuizImage
);

// Create question
router.post(
  "/quiz-question/create",
  upload.none(),
  learningController.createQuizQuestion
);

router.post(
  "/quiz-question/:id/edit",
  upload.none(), // multer middleware to parse form-data
  learningController.editQuizQuestion
);

router.post(
  "/lesson/:lessonId/quiz/import",
  learningController.importQuizJson
);

// Delete question
router.post("/quiz-question/:id/delete", learningController.deleteQuizQuestion);
router.post("/quiz-questions/bulk-delete", learningController.bulkDeleteQuizQuestions);

router.post(
  "/assignments/create",
  upload.none(),
  learningController.createAssignment
);
router.post(
  "/assignments/:id/edit",
  upload.none(),
  learningController.editAssignment
);
router.get("/guides", learningController.renderGuidePage);

// load one guide
router.get("/guides/:type", learningController.getGuide);

// save one guide
// router.post("/guides/save", learningController.saveGuide);
router.post(
    "/guides/save",
    upload.none(),
    learningController.saveGuide
);

router.delete(
    "/guides/:type",
    learningController.deleteGuide
);

// Delete
router.post("/assignments/:id/delete", learningController.deleteAssignment);

// Projects
// router.post("/admin/courses/:id/project", learningController.createProject);
router.post("/courses/:id/project", learningController.createProject);
router.post("/projects/edit/:id", learningController.editProject);
router.post("/projects/delete/:id", learningController.deleteProject);

// External project submissions (work built outside any in-app lab, graded
// from a file/GitHub link) — see controllers/externalProjectController.js.
router.post("/external-projects/create", upload.none(), externalProjectController.createExternalProject);
router.post("/external-projects/:id/edit", upload.none(), externalProjectController.editExternalProject);
router.post("/external-projects/:id/delete", externalProjectController.deleteExternalProject);
router.get("/external-projects/course/:courseId", externalProjectController.getExternalProjectsForCourse);

// Admin moderation — feature a graded submission into the Gallery/Showcase.
// Separate from the teacher grading queue (routes/teacher.js) — grading is
// a teacher's job, deciding what's showcase-worthy is an admin one.
router.get("/external-projects/submissions", externalProjectController.getAdminExternalProjectSubmissions);
router.post("/external-projects/submission/:id/feature", externalProjectController.featureExternalProjectSubmission);
router.post("/external-projects/submission/:id/unfeature", externalProjectController.unfeatureExternalProjectSubmission);



router.get("/benefits", adminController.showBenefits);
router.post("/benefits", upload.single("icon"), adminController.createBenefit);

router.post(
  "/benefits/edit/:id",
  upload.single("icon"),
  adminController.updateBenefit
);
router.post("/benefits/delete/:id", adminController.deleteBenefit);

router.get("/pricing-plans", adminController.showPricingPlans);
router.post("/pricing-plans", adminController.createPricingPlan);
router.post("/pricing-plans/edit/:id", adminController.updatePricingPlan);
router.post("/pricing-plans/delete/:id", adminController.deletePricingPlan);

router.post(
  "/events/create",
  upload.single("image"),
  adminController.createEvent
);

router.get("/events/registrations/:id", adminController.viewEventRegistrations);
router.get("/events", adminController.showEvents); // list all events
router.get(
  "/events/registrations/:id/export",
  adminController.exportEventRegistrations
);

// Edit event (update)
router.put("/events/:id", upload.single("image"), adminController.updateEvent);

// Delete event
router.delete("/events/:id", adminController.deleteEvent);

// Student management
router.get("/students", adminController.listStudents);
router.get("/students/:id/progress", adminController.viewStudentProgress);
router.get("/students/:id/enrollments", adminController.viewStudentEnrollments);
router.get("/students/:id/portfolio", adminController.viewStudentPortfolio);
router.get("/students/:id/portfolio/pdf", adminController.downloadStudentPortfolioPdf);

// view student quiz result and assignment result
router.get("/parent/quiz/:id", userController.viewQuizResult);
router.get("/parent/assignment/:id", userController.viewAssignmentResult);

// Admin
router.post("/assign-child", adminController.assignChildToParent);
// router.get("/parents/:parentId/children",
//   adminController.getParentChildren,
// );
router.get(
  "/parents/:parentId/children-json",
  adminController.getParentChildrenJSON,
);
router.get("/search-users", adminController.searchUsers);
router.get("/search/suggest", adminController.globalSearchSuggest);

// Download student course summary
router.get(
  "/student/:studentId/course-summary/:courseId/download",
  adminController.downloadCourseSummary
);

router.get(
  "/student/:studentId/module-summary/:moduleId/download",
  adminController.downloadModuleSummary,
);

// routes/admin.js
router.get("/schools", adminController.getSchools);
// Two path segments ("/export/excel", not "/export-excel") deliberately —
// keeps these from ever being swallowed by the "/schools/:id" single-segment
// param route below regardless of registration order.
router.get("/schools/export/excel", adminController.exportSchoolsExcel);
router.get("/schools/export/pdf", adminController.exportSchoolsPdf);
router.post(
  "/schools/update",
  upload.single("logo"),
  adminController.updateSchoolInfo
);
router.get("/schools/:id", adminController.getSchoolDetails);
router.post("/schools/:id/toggle-class-reports", adminController.toggleTeacherClassReports);
// Schools had no delete/archive action at all before this — see
// controllers/archiveController.js and services/archiveService.js.
router.post("/schools/:id/archive", archiveController.archiveEntity("school"));

// Act-as-school-admin — see the matching comment in adminController.js.
router.post("/schools/:id/act-as-school-admin", adminController.actAsSchoolAdmin);
router.post("/stop-acting-as-school-admin", adminController.stopActingAsSchoolAdmin);
router.get("/schools/:id/export-students-excel", adminController.exportStudentsExcel);
// router.get("/admin/schools/:id/export-students-pdf", adminController.exportStudentsPDF);

// for quotes and course assignment
router.post("/payments", adminController.addPayment);
router.get("/quotes", adminController.getQuotes);
router.get("/quotes/:id/view", adminController.viewQuotePDF);
router.get("/quotes/:id/download", adminController.downloadQuotePDF);
router.post("/quotes/:id/send", adminController.sendQuoteToSchool);
router.get("/quotes/:id/receipt", adminController.generateSchoolReceipt);
router.post("/quotes/:id/status", adminController.updateQuoteStatus);
router.get("/parent-invoices", adminController.getParentInvoices);
router.get(
  "/api/parent-invoices/:id/payments",
  adminController.getInvoicePayments,
);

router.post("/parent-payments", adminController.addParentPayment);
router.get("/api/parents/search", adminController.searchParents);

router.get(
  "/api/parents/:parentId/students",
  adminController.getParentStudents,
);
router.post(
  "/parent-training-invoices/create",
  adminController.createParentTrainingInvoice,
);
router.get(
  "/parent-invoices/:id/view",
  (req, res) => adminController.downloadParentInvoicePDF(req, res, { send: false, disposition: "inline" }),
);
router.get(
  "/parent-invoices/:id/download",
  (req, res) => adminController.downloadParentInvoicePDF(req, res, { send: false, disposition: "attachment" }),
);
router.post(
  "/parent-invoices/:id/send",
  (req, res) => adminController.downloadParentInvoicePDF(req, res, { send: true, jsonResponse: true }),
);
router.get("/school-courses", adminController.getSchoolCourses);
router.post("/school-courses/assign", adminController.assignSchoolCourses);
router.post("/course-term-links/backfill", adminController.runCourseTermLinkBackfill);



// routes/admin.js
router.post("/quotes/:id/approve", adminController.approveQuote);
router.post("/quotes/:id/reject", adminController.rejectQuote);


// CRUD for users in a school
router.post("/schools/:schoolId/users", upload.single("profile_picture"), adminController.addUserToSchool);
router.put("/schools/:schoolId/users/:userId", upload.single("profile_picture"), adminController.updateUserInSchool);
router.delete("/schools/:schoolId/users/:userId", adminController.deleteUserFromSchool);

// Attach an existing platform account to this school, instead of creating
// a new one — see the matching comment in adminController.js.
router.get("/schools/:schoolId/search-existing-users", adminController.searchExistingUsersForSchool);
router.post("/schools/:schoolId/users/existing", adminController.addExistingUserToSchool);
router.post("/terms/create", adminController.createTerm);
router.put("/terms/:id", adminController.updateTerm);
router.delete("/terms/:id", adminController.deleteTerm);
router.post("/terms/:id/end", adminController.endTerm);
router.get("/terms/:id/end-status", adminController.getEndTermStatus);
router.delete(
  "/terms/:termId/students/:studentId",
  adminController.removeStudentFromTerm,
);
router.get("/terms/:termId/students", adminController.getTermStudents);
router.post(
  "/terms/:termId/students/:studentId/toggle-exempt",
  adminController.toggleTermStudentExemption
);
router.post(
  "/terms/assign-students",
  adminController.assignStudentsToTerm
);
router.get(
  "/terms/:termId/export-excel",
  adminController.exportTermStudentsExcel,
);
router.get("/schools/:schoolId/term-analytics", adminController.getTermAnalytics);


router.get("/attendance/history", adminController.getAttendanceHistory);
router.get("/attendance/students", adminController.getAttendanceStudents);
router.get(
  "/attendance/session/:id",
  adminController.getAttendanceSessionDetails,
);
router.get(
  "/attendance/session/full/:id",
  adminController.getAttendanceSession,
);
// CREATE
router.post("/attendance/save", adminController.saveAttendance);

// UPDATE SESSION
router.put("/attendance/session/:id", adminController.updateAttendanceSession);

// DELETE SESSION
router.delete(
  "/attendance/session/:id",
  adminController.deleteAttendanceSession,
);

// UPDATE SINGLE STUDENT RECORD
router.put("/attendance/record/:id", adminController.updateAttendanceRecord);
// UPSERT A STUDENT RECORD FOR A SESSION (handles the "no record exists
// yet" case the by-id route above can't — see upsertAttendanceRecord)
router.put("/attendance/session/:sessionId/record", adminController.upsertAttendanceRecord);

// ANALYTICS
router.get(
  "/attendance/stats/weekly",
  adminController.getWeeklyAttendanceStats,
);
router.get(
  "/attendance/term-grid",
  adminController.getTermAttendanceGrid,
);

// EXPORTS
router.get(
  "/attendance/export/pdf/:sessionId",
  adminController.exportAttendancePDF,
);
router.get(
  "/attendance/export/excel/:termId",
  adminController.exportAttendanceExcel,
);

router.get(
  "/reports/:schoolId/:classroomId/:termId/download",
  reportController.downloadClassReport,
);

router.get(
  "/reports/:schoolId/:classroomId/:termId/student/:studentId/download",
  reportController.downloadStudentReport,
);

router.get(
  "/reports/:schoolId/:classroomId/:termId/exists",
  reportController.checkClassReportExists,
);

router.get(
  "/reports/:schoolId/:classroomId/:termId/student/:studentId/exists",
  reportController.checkStudentReportExists,
);

router.post(
  "/reports/platform/generate",
  reportsAdminController.generatePlatformReportFiles,
);

router.post(
  "/reports/platform/email-now",
  reportsAdminController.sendPlatformReportNow,
);

router.get(
  "/reports/platform/history",
  reportsAdminController.getReportHistory,
);

router.get(
  "/pitch-decks/download",
  reportsAdminController.downloadPitchDeck,
);

router.post(
  "/pitch-decks/proposal/preview",
  reportsAdminController.previewProposal,
);

router.post(
  "/pitch-decks/proposal/preview-html",
  reportsAdminController.previewProposalHtml,
);

router.post(
  "/pitch-decks/proposal/download",
  reportsAdminController.downloadProposal,
);

router.get(
  "/pitch-decks/proposal/gallery-images",
  reportsAdminController.getProposalGalleryImages,
);

router.get(
  "/pitch-decks/proposal/curriculum-assets",
  reportsAdminController.getProposalCurriculumAssets,
);

router.get(
  "/pitch-decks/proposal/testimonial-assets",
  reportsAdminController.getProposalTestimonialAssets,
);

// Saved Partnership Proposal drafts ("Recent Proposals") — lets an admin
// come back to a draft they already generated/edited (after a refresh, or
// days later) and download/send it again without regenerating from
// scratch. See services/proposalDraftService.js.
router.post(
  "/pitch-decks/proposal/drafts/save",
  reportsAdminController.saveProposalDraft,
);
router.get(
  "/pitch-decks/proposal/drafts",
  reportsAdminController.listProposalDrafts,
);
router.get(
  "/pitch-decks/proposal/drafts/:id",
  reportsAdminController.getProposalDraftById,
);
router.post(
  "/pitch-decks/proposal/drafts/:id/duplicate",
  reportsAdminController.duplicateProposalDraft,
);
router.post(
  "/pitch-decks/proposal/drafts/:id/delete",
  reportsAdminController.deleteProposalDraft,
);

// School leads — outreach list of schools not yet on the platform
// (controllers/schoolLeadsController.js), fed by bulk CSV upload or a
// manual add, and used to email a built proposal deck straight to a
// chosen set of them.
router.get("/school-leads", schoolLeadsController.getLeadsPage);
router.get("/school-leads/list", schoolLeadsController.listLeads);
router.post("/school-leads/add", schoolLeadsController.addLeadManual);
router.post(
  "/school-leads/upload",
  upload2.single("file"),
  schoolLeadsController.bulkUploadLeads
);
router.post("/school-leads/:id/status", schoolLeadsController.updateLeadStatus);
router.post("/school-leads/:id/delete", schoolLeadsController.deleteLead);
router.post("/school-leads/send-proposal", schoolLeadsController.sendProposalToLeads);

router.post(
  "/schools/:schoolId/bulk-add-users",
  upload2.single("file"),
  activityLoggerMiddleware(
    "Platform bulk users added by admin",
    (req) => `School ID: ${req.params.schoolId}`,
  ),
  adminController.platformBulkAddUsers,
);

// GET "/classrooms/:id/students" moved up near the top of this file,
// above the ensureAdmin gate — see the comment there.
router.post("/classrooms/:id/assign", adminController.assignUsersToClassroom);


router.post(
  "/classrooms/new",
  activityLoggerMiddleware(
    "Classroom created",
    (req) => `Classroom: ${req.body.name}`
  ),
  adminController.createClassroom
);

// UPDATE classroom
router.put("/classrooms/:id", adminController.updateClassroom);

// DELETE classroom
router.delete("/classrooms/:id", adminController.deleteClassroom);
router.post(
  "/classrooms/:id/assign-courses",
  adminController.assignCoursesToClassroom
);

router.get("/classrooms/:id/courses", adminController.getClassroomCourses);
router.get(
  "/schools/:schoolId/download-progress",
  adminController.downloadSchoolProgressReport
);

router.get(
  "/schools/:schoolId/download-login-cards",
  adminController.downloadStudentLoginCards
);

// Active/inactive status + term-scoped assignment pickers
router.post(
  "/schools/:schoolId/users/:userId/toggle-active",
  adminController.toggleUserActiveStatus
);
router.get(
  "/schools/:schoolId/terms/:termId/classroom-candidates",
  adminController.getClassroomCandidates
);
router.get(
  "/schools/:schoolId/terms/:termId/term-candidates",
  adminController.getTermCandidates
);

module.exports = router;
