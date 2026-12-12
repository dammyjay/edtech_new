const pool = require("../models/db");
const cloudinary = require("../utils/cloudinary");
const fs = require("fs");
const csvParser = require("csv-parser");
// controllers/learningController.js
const { askTutor } = require("../utils/ai");
const { getCompanyInfo } = require("../utils/companyInfo");
const generateModuleBadge = require("../utils/generateModuleBadge");
const generateThumbnail = require("../utils/generateThumbnail");
const { withFeedback, safeRedirectTarget } = require("../utils/adminFeedback");
const archiveService = require("../services/archiveService");

// Renders a badge via utils/generateModuleBadge, uploads it to Cloudinary,
// and cleans up the local temp file — the one place both createModule and
// editModule go through so the two stay in sync.
async function generateAndUploadBadge({ moduleTitle, courseTitle, index }) {
  const companyInfo = await getCompanyInfo();
  const { outputPath } = await generateModuleBadge({
    moduleTitle,
    courseTitle,
    companyName: companyInfo.company_name,
    logoUrl: companyInfo.logo_url,
    index,
  });
  try {
    const uploaded = await cloudinary.uploader.upload(outputPath, {
      folder: "badges/auto-generated",
      resource_type: "image",
    });
    return uploaded.secure_url;
  } finally {
    fs.unlink(outputPath, () => {});
  }
}

// Same idea as generateAndUploadBadge, for a module's thumbnail — pass the
// same `index` used for that module's badge so the two come out
// color-matched (utils/generateThumbnail.js shares generateModuleBadge.js's
// palette on purpose).
async function generateAndUploadModuleThumbnail({ moduleTitle, courseTitle, index }) {
  const { outputPath } = await generateThumbnail({
    title: moduleTitle,
    subtitle: courseTitle,
    index,
  });
  try {
    const uploaded = await cloudinary.uploader.upload(outputPath, {
      folder: "thumbnails/auto-generated",
      resource_type: "image",
    });
    return uploaded.secure_url;
  } finally {
    fs.unlink(outputPath, () => {});
  }
}

// -------------------- MODULES --------------------

// CREATE MODULE
exports.createModule = async (req, res) => {
  try {
    const { title, description, objectives, learning_outcomes, curriculum_content, order_number, course_id } = req.body;

    // Thumbnail/badge uploads are optional — multer-storage-cloudinary has
    // already uploaded them to Cloudinary by this point (req.files.*[0].path
    // is the Cloudinary URL, not a local path).
    let thumbnailUrl = req.files?.thumbnail?.[0]?.path || null;
    let thumbnailSource = thumbnailUrl ? "upload" : null;
    let badgeUrl = req.files?.badge_image?.[0]?.path || null;
    let badgeSource = badgeUrl ? "upload" : null;

    // Neither uploaded is common — auto-generate whatever's missing instead
    // of just falling back to the company logo, so every module gets
    // something badge/thumbnail-like by default. The content creator can
    // replace either with a real upload, or ask to regenerate it, any time
    // from the edit form.
    if (!thumbnailUrl || !badgeUrl) {
      const courseRes = await pool.query("SELECT title FROM courses WHERE id=$1", [course_id]);
      const courseTitle = courseRes.rows[0]?.title || "";
      const moduleCountRes = await pool.query("SELECT COUNT(*) FROM modules WHERE course_id=$1", [course_id]);
      const index = parseInt(moduleCountRes.rows[0].count, 10) || 0;

      if (!thumbnailUrl) {
        try {
          thumbnailUrl = await generateAndUploadModuleThumbnail({ moduleTitle: title, courseTitle, index });
          thumbnailSource = "auto";
        } catch (thumbErr) {
          console.error("Auto thumbnail generation failed, falling back to company logo:", thumbErr.message);
          const companyInfo = await getCompanyInfo();
          thumbnailUrl = companyInfo.logo_url;
        }
      }

      if (!badgeUrl) {
        try {
          badgeUrl = await generateAndUploadBadge({ moduleTitle: title, courseTitle, index });
          badgeSource = "auto";
        } catch (badgeErr) {
          console.error("Auto badge generation failed, falling back to company logo:", badgeErr.message);
          const companyInfo = await getCompanyInfo();
          badgeUrl = companyInfo.logo_url;
        }
      }
    }

    await pool.query(
      `INSERT INTO modules
       (title, description, objectives, learning_outcomes, curriculum_content, thumbnail, thumbnail_source, badge_image, badge_source, order_number, course_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [title, description, objectives, learning_outcomes, curriculum_content, thumbnailUrl, thumbnailSource, badgeUrl, badgeSource, order_number, course_id]
    );

    res.redirect(withFeedback(`/admin/courses/${course_id}?tab=modules`, "Module created successfully.", "success"));
  } catch (error) {
    console.error("Error creating module:", error);
    res.status(500).send("Server error");
  }
};

// EDIT MODULE
exports.editModule = async (req, res) => {
  try {
    const { title, description, objectives, learning_outcomes, curriculum_content, order_number, regenerate_badge, regenerate_thumbnail } = req.body;
    const { id } = req.params;

    // Fetch existing module to get current images
    const oldModule = await pool.query(
      "SELECT thumbnail, thumbnail_source, badge_image, badge_source, course_id FROM modules WHERE id=$1",
      [id]
    );
    if (!oldModule.rows[0]) return res.status(404).send("Module not found");

    let thumbnailUrl = oldModule.rows[0].thumbnail;
    let thumbnailSource = oldModule.rows[0].thumbnail_source;
    let badgeUrl = oldModule.rows[0].badge_image;
    let badgeSource = oldModule.rows[0].badge_source;

    const wantsThumbnailRegen = regenerate_thumbnail === "on" || regenerate_thumbnail === "true";
    const wantsBadgeRegen = regenerate_badge === "on" || regenerate_badge === "true";
    let courseTitle = null;
    if (wantsThumbnailRegen || wantsBadgeRegen) {
      const courseRes = await pool.query("SELECT title FROM courses WHERE id=$1", [oldModule.rows[0].course_id]);
      courseTitle = courseRes.rows[0]?.title || "";
    }
    const index = parseInt(order_number, 10) || 0;

    // multer-storage-cloudinary has already uploaded these by this point —
    // req.files.*[0].path is the Cloudinary URL, no re-upload needed.
    if (req.files && req.files.thumbnail && req.files.thumbnail[0]) {
      // A real upload always wins over regenerating.
      thumbnailUrl = req.files.thumbnail[0].path;
      thumbnailSource = "upload";
    } else if (wantsThumbnailRegen) {
      // Content creator explicitly asked for a fresh auto-generated
      // thumbnail — e.g. to switch back from a custom upload, or to re-roll
      // an older module that predates this feature and never got one.
      try {
        thumbnailUrl = await generateAndUploadModuleThumbnail({ moduleTitle: title, courseTitle, index });
        thumbnailSource = "auto";
      } catch (thumbErr) {
        console.error("Thumbnail regeneration failed, keeping existing thumbnail:", thumbErr.message);
      }
    }

    if (req.files && req.files.badge_image && req.files.badge_image[0]) {
      badgeUrl = req.files.badge_image[0].path;
      badgeSource = "upload";
    } else if (wantsBadgeRegen) {
      try {
        badgeUrl = await generateAndUploadBadge({ moduleTitle: title, courseTitle, index });
        badgeSource = "auto";
      } catch (badgeErr) {
        console.error("Badge regeneration failed, keeping existing badge:", badgeErr.message);
      }
    }

    // Optional field — if the module still has no thumbnail at all (no
    // prior upload, none provided now), fall back to the platform logo.
    if (!thumbnailUrl) {
      const companyInfo = await getCompanyInfo();
      thumbnailUrl = companyInfo.logo_url;
    }

    await pool.query(
      `UPDATE modules SET title=$1, description=$2, objectives=$3, learning_outcomes=$4, curriculum_content=$5,
       thumbnail=$6, thumbnail_source=$7, badge_image=$8, badge_source=$9, order_number=$10 WHERE id=$11`,
      [title, description, objectives, learning_outcomes, curriculum_content, thumbnailUrl, thumbnailSource, badgeUrl, badgeSource, order_number, id]
    );

    res.redirect(withFeedback(`/admin/courses/${oldModule.rows[0].course_id}?tab=modules`, "Module updated successfully.", "success"));
  } catch (error) {
    console.error("Error editing module:", error);
    res.status(500).send("Server error");
  }

};

// ONE-CLICK REGENERATE — a standalone action from the module card itself,
// separate from the "regenerate" checkbox buried in the full edit form
// (that one still exists for when you're already editing other fields
// anyway). Same generation logic, just triggered directly.
exports.regenerateModuleThumbnail = async (req, res) => {
  const { id } = req.params;
  try {
    const moduleRes = await pool.query("SELECT title, course_id, order_number FROM modules WHERE id=$1", [id]);
    if (!moduleRes.rows[0]) return res.status(404).send("Module not found");
    const mod = moduleRes.rows[0];

    const courseRes = await pool.query("SELECT title FROM courses WHERE id=$1", [mod.course_id]);
    const courseTitle = courseRes.rows[0]?.title || "";
    const index = parseInt(mod.order_number, 10) || 0;

    const thumbnailUrl = await generateAndUploadModuleThumbnail({ moduleTitle: mod.title, courseTitle, index });
    await pool.query("UPDATE modules SET thumbnail=$1, thumbnail_source='auto' WHERE id=$2", [thumbnailUrl, id]);

    res.redirect(withFeedback(`/admin/courses/${mod.course_id}?tab=modules`, "Thumbnail regenerated.", "success"));
  } catch (error) {
    console.error("Error regenerating module thumbnail:", error);
    res.status(500).send("Error regenerating thumbnail");
  }
};

exports.regenerateModuleBadge = async (req, res) => {
  const { id } = req.params;
  try {
    const moduleRes = await pool.query("SELECT title, course_id, order_number FROM modules WHERE id=$1", [id]);
    if (!moduleRes.rows[0]) return res.status(404).send("Module not found");
    const mod = moduleRes.rows[0];

    const courseRes = await pool.query("SELECT title FROM courses WHERE id=$1", [mod.course_id]);
    const courseTitle = courseRes.rows[0]?.title || "";
    const index = parseInt(mod.order_number, 10) || 0;

    const badgeUrl = await generateAndUploadBadge({ moduleTitle: mod.title, courseTitle, index });
    await pool.query("UPDATE modules SET badge_image=$1, badge_source='auto' WHERE id=$2", [badgeUrl, id]);

    res.redirect(withFeedback(`/admin/courses/${mod.course_id}?tab=modules`, "Badge regenerated.", "success"));
  } catch (error) {
    console.error("Error regenerating module badge:", error);
    res.status(500).send("Error regenerating badge");
  }
};

// Archives the module instead of an immediate, cascading delete — see
// services/archiveService.js. Permanent deletion is a separate, later
// action from /admin/archive.
exports.deleteModule = async (req, res) => {
  const { id } = req.params;

  // Find course ID first before archiving
  const result = await pool.query(
    "SELECT course_id FROM modules WHERE id = $1",
    [id]
  );
  const course_id = result.rows[0].course_id;

  await archiveService.archive("module", id, req.session?.user?.id);
  res.redirect(withFeedback(`/admin/courses/${course_id}?tab=modules`, "Module archived.", "success"));
};

exports.getLessonsPage = async (req, res) => {
  try {
    const courseId = req.query.course || null;
    const selectedModuleId = req.query.module || null;
    const page = parseInt(req.query.page) || 1;
    const limit = 10;
    const offset = (page - 1) * limit;

    // 🔹 Load modules (filtered by course if provided)
    let modulesQuery = `
      SELECT m.*, c.title AS course_title
      FROM modules m
      JOIN courses c ON m.course_id = c.id
      WHERE m.archived_at IS NULL AND c.archived_at IS NULL
    `;
    let queryParams = [];

    if (courseId) {
      modulesQuery += ` AND c.id = $1`;
      queryParams.push(courseId);
    }

    modulesQuery += ` ORDER BY c.title, m.title`;
    const modulesRes = await pool.query(modulesQuery, queryParams);

    // 🔹 Load lessons (only for selected module)
    let lessons = [];
    let totalPages = 0;

    if (selectedModuleId && selectedModuleId !== "all") {
      // Count total lessons
      const countRes = await pool.query(
        `SELECT COUNT(*) AS total FROM lessons WHERE module_id = $1 AND archived_at IS NULL`,
        [selectedModuleId]
      );
      const totalLessons = parseInt(countRes.rows[0].total);
      totalPages = Math.ceil(totalLessons / limit);

      // Fetch paginated lessons
      const lessonsRes = await pool.query(
        `SELECT * FROM lessons WHERE module_id = $1 AND archived_at IS NULL ORDER BY order_number ASC LIMIT $2 OFFSET $3`,
        [selectedModuleId, limit, offset]
      );
      lessons = lessonsRes.rows;
    }

    res.render("admin/adminLessons", {
      modules: modulesRes.rows,
      lessons,
      selectedModuleId,
      role: req.session.user?.role || "admin",
      page,
      totalPages,
    });
  } catch (err) {
    console.error("Get Lessons Error:", err.message);
    res.status(500).send("Server Error");
  }
};

// Parses the "resources" form field (a JSON string of [{label, url}]
// posted from views/partials/lessons.ejs's resource-row builder) into a
// clean array — drops any row missing a url (an admin leaving a blank
// trailing row shouldn't error the whole save), and defaults a missing
// label so every stored row is still renderable. Never throws: malformed
// input (or the field simply being absent) just means no resources,
// same as leaving the list empty in the UI.
function parseLessonResources(raw) {
  if (!raw) return [];
  let parsed;
  try {
    parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((r) => r && String(r.url || "").trim())
    .map((r) => ({ label: String(r.label || "").trim() || "Resource", url: String(r.url).trim() }));
}

// CREATE LESSON
exports.createLesson = async (req, res) => {
  try {
    const { title, content, module_id, course_id, video_url, order_number, lesson_plan, resources } =
      req.body;
    const lesson_file_url = req.file ? req.file.path : null;

    await pool.query(
      `INSERT INTO lessons (title, content, module_id, video_url, order_number, lesson_plan, lesson_file_url, resources)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [title, content, module_id, video_url, order_number, lesson_plan, lesson_file_url, JSON.stringify(parseLessonResources(resources))]
    );

    res.redirect(`/admin/courses/${course_id}?tab=lessons`);
  } catch (err) {
    console.error("Create Lesson Error:", err.message);
    res.status(500).send("Error creating lesson");
  }
};

exports.editLesson = async (req, res) => {
  const { id } = req.params;
  const { title, content, video_url, order_number, module_id, lesson_plan, resources } = req.body;
  const newFileUrl = req.file ? req.file.path : null;

  try {
    // Update lesson, including order_number and module_id.
    // lesson_file_url only changes when a new file was actually uploaded.
    await pool.query(
      `UPDATE lessons
       SET title = $1, content = $2, video_url = $3, order_number = $4, module_id = $5, lesson_plan = $6,
           lesson_file_url = COALESCE($7, lesson_file_url), resources = $8
       WHERE id = $9`,
      [title, content, video_url, order_number, module_id, lesson_plan, newFileUrl, JSON.stringify(parseLessonResources(resources)), id]
    );

    // Get course_id for redirect
    const result = await pool.query(
      `SELECT m.course_id
       FROM lessons l
       JOIN modules m ON l.module_id = m.id
       WHERE l.id = $1`,
      [id]
    );

    if (!result.rows[0]) throw new Error("Lesson or module not found");

    const courseId = result.rows[0].course_id;

    // Redirect to course lessons tab
    res.redirect(`/admin/courses/${courseId}?tab=lessons`);
  } catch (err) {
    console.error("Edit Lesson Error:", err.message);
    res.status(500).send("Error editing lesson");
  }
};

// Archives the lesson instead of an immediate, cascading delete — see
// services/archiveService.js. Permanent deletion is a separate, later
// action from /admin/archive.
exports.deleteLesson = async (req, res) => {
  const { id } = req.params;
  const { course_id } = req.body;

  try {
    await archiveService.archive("lesson", id, req.session?.user?.id);
    res.redirect(`/admin/courses/${course_id}?tab=lessons`);
  } catch (err) {
    console.error("Error archiving lesson:", err.message);
    res.status(500).send("Server error");
  }
};

// GET /admin/lessons/:id/json
exports.getLessonJSON = async (req, res) => {
  const lessonId = req.params.id;

  try {
    const result = await pool.query(
      `SELECT l.id, l.title, l.content, l.video_url, l.order_number, l.module_id, l.lesson_plan, l.lesson_file_url, l.resources, m.course_id
       FROM lessons l
       JOIN modules m ON l.module_id = m.id
       WHERE l.id = $1`,
      [lessonId]
    );

    if (!result.rows[0])
      return res.status(404).json({ error: "Lesson not found" });

    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server error" });
  }
};

exports.getOrCreateLessonQuiz = async (req, res) => {
  const { lessonId } = req.params;

  try {
    // 1. Check if quiz exists
    let quizResult = await pool.query(
      `SELECT * FROM quizzes WHERE lesson_id = $1`,
      [lessonId]
    );

    let quiz;
    if (quizResult.rows.length === 0) {
      // Create quiz if not exists
      const insertQuiz = await pool.query(
        `INSERT INTO quizzes (lesson_id, title) VALUES ($1, $2) RETURNING *`,
        [lessonId, `Quiz for Lesson ${lessonId}`]
      );
      quiz = insertQuiz.rows[0];
    } else {
      quiz = quizResult.rows[0];
    }

    // 2. Get all questions for this quiz
    const questions = await pool.query(
      `SELECT * FROM quiz_questions WHERE quiz_id = $1 ORDER BY id ASC`,
      [quiz.id]
    );

    res.json({
      success: true,
      quiz,
      questions: questions.rows,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, error: "Server error" });
  }
};

// CREATE question
// Single-image upload used by the quiz modal's paste/file-picker image
// slots (question image + each option's image) — multer's Cloudinary
// storage (middlewares/upload.js, "quiz_image" field -> quizzes/images
// folder) has already uploaded the file by the time this runs; this
// just hands the resulting URL back to the browser.
exports.uploadQuizImage = async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, message: "No image received." });
  }
  res.json({ success: true, url: req.file.path || req.file.secure_url });
};

// option_images[i] is an optional image URL shown alongside options[i] —
// same index, same length as options when present. Blank slots arrive
// as "" (never filtered out), so index alignment survives even when
// only some options have an image. Never used for grading — that still
// only ever compares correct_option against the chosen option's text.
function readOptionImages(body, optionsLength) {
  let images = body.option_images || [];
  if (typeof images === "string") images = [images];
  images = images.map((url) => (url && url.trim() ? url.trim() : null));
  while (images.length < optionsLength) images.push(null);
  return images.some((url) => url) ? images.slice(0, optionsLength) : null;
}

exports.createQuizQuestion = async (req, res) => {
  try {
    const { quiz_id, question, question_type, correct_option } = req.body;
    let options = req.body.options || [];

    if (typeof options === "string") options = [options];
    const questionImageUrl = (req.body.question_image_url || "").trim() || null;
    const optionImages = readOptionImages(req.body, options.length);

    await pool.query(
      `INSERT INTO quiz_questions (quiz_id, question, question_type, options, correct_option, question_image_url, option_images)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        quiz_id,
        question,
        question_type,
        options.length ? options : null,
        correct_option,
        questionImageUrl,
        optionImages,
      ]
    );

    const updatedQuestions = await pool.query(
      `SELECT * FROM quiz_questions WHERE quiz_id = $1 ORDER BY id ASC`,
      [quiz_id]
    );

    res.json({ success: true, questions: updatedQuestions.rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false });
  }
};

// exports.importQuizJson = async (req, res) => {
//   const { lessonId } = req.params;
//   const { quizData } = req.body;

//   try {
//     const parsed =
//       typeof quizData === "string" ? JSON.parse(quizData) : quizData;

//     // Find or create quiz
//     let quizResult = await pool.query(
//       `SELECT * FROM quizzes WHERE lesson_id = $1`,
//       [lessonId],
//     );

//     let quiz;

//     if (quizResult.rows.length === 0) {
//       const created = await pool.query(
//         `INSERT INTO quizzes (lesson_id, title)
//          VALUES ($1,$2)
//          RETURNING *`,
//         [lessonId, parsed.title || "Imported Quiz"],
//       );

//       quiz = created.rows[0];
//     } else {
//       quiz = quizResult.rows[0];
//     }

//     for (const q of parsed.questions) {
//       await pool.query(
//         `
//         INSERT INTO quiz_questions
//         (
//           quiz_id,
//           question,
//           question_type,
//           options,
//           correct_option
//         )
//         VALUES ($1,$2,$3,$4,$5)
//         `,
//         [
//           quiz.id,
//           q.question,
//           q.question_type,
//           q.options || null,
//           q.correct_option,
//         ],
//       );
//     }

//     const updatedQuestions = await pool.query(
//       `
//       SELECT *
//       FROM quiz_questions
//       WHERE quiz_id = $1
//       ORDER BY id
//       `,
//       [quiz.id],
//     );

//     res.json({
//       success: true,
//       questions: updatedQuestions.rows,
//     });
//   } catch (err) {
//     console.error(err);

//     res.status(500).json({
//       success: false,
//       message: "Invalid JSON format",
//     });
//   }
// };

exports.importQuizJson = async (req, res) => {
  const { lessonId } = req.params;
  const { quizData } = req.body;

  try {
    const parsed =
      typeof quizData === "string"
        ? JSON.parse(quizData)
        : quizData;

    let quizResult = await pool.query(
      `SELECT * FROM quizzes WHERE lesson_id = $1`,
      [lessonId]
    );

    let quiz;

    if (quizResult.rows.length === 0) {
      const created = await pool.query(
        `
        INSERT INTO quizzes (lesson_id, title)
        VALUES ($1,$2)
        RETURNING *
        `,
        [lessonId, parsed.title || "Imported Quiz"]
      );

      quiz = created.rows[0];
    } else {
      quiz = quizResult.rows[0];
    }

    console.log(
      "Importing into Quiz ID:",
      quiz.id,
      "Lesson ID:",
      lessonId
    );

    for (const q of parsed.questions) {

      console.log("Saving Question:", q.question);

      await pool.query(
        `
        INSERT INTO quiz_questions
        (
          quiz_id,
          question,
          question_type,
          options,
          correct_option
        )
        VALUES ($1,$2,$3,$4,$5)
        `,
        [
          quiz.id,
          q.question,
          q.question_type,
          q.options || null,
          q.correct_option,
        ]
      );
    }

    const count = await pool.query(
      `
      SELECT COUNT(*)
      FROM quiz_questions
      WHERE quiz_id = $1
      `,
      [quiz.id]
    );

    console.log(
      "Total questions saved:",
      count.rows[0].count
    );

    const updatedQuestions = await pool.query(
      `
      SELECT *
      FROM quiz_questions
      WHERE quiz_id = $1
      ORDER BY id
      `,
      [quiz.id]
    );

    res.json({
      success: true,
      questions: updatedQuestions.rows,
    });

  } catch (err) {
    console.error(err);

    res.status(500).json({
      success: false,
      message: "Invalid JSON format",
    });
  }
};

exports.deleteQuizQuestion = async (req, res) => {
  try {
    const deleted = await pool.query(
      `DELETE FROM quiz_questions WHERE id = $1 RETURNING quiz_id`,
      [req.params.id]
    );
    if (!deleted.rows.length) {
      return res.status(404).json({ success: false, message: "Question not found" });
    }

    // Returning the fresh list (same shape editQuizQuestion already
    // does) lets the caller re-render in place instead of needing to
    // know and re-fetch by lesson id — see the lessons.ejs comment on
    // deleteQuestion for the bug this used to cause.
    const quizId = deleted.rows[0].quiz_id;
    const remaining = await pool.query(
      `SELECT * FROM quiz_questions WHERE quiz_id = $1 ORDER BY id ASC`,
      [quizId]
    );
    res.json({ success: true, questions: remaining.rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false });
  }
};

// Deletes several questions in one request — the quiz modal's bulk
// "Delete Selected" action. Scoped to a single quiz_id (sent by the
// caller, which already knows it) rather than trusting ids alone, so a
// stray/tampered id from a different quiz can't be used to probe or
// delete questions the admin isn't currently looking at.
exports.bulkDeleteQuizQuestions = async (req, res) => {
  try {
    const { quiz_id, ids } = req.body;
    const idList = Array.isArray(ids) ? ids.map((n) => parseInt(n, 10)).filter((n) => !isNaN(n)) : [];

    if (!quiz_id || idList.length === 0) {
      return res.status(400).json({ success: false, message: "quiz_id and at least one question id are required" });
    }

    await pool.query(
      `DELETE FROM quiz_questions WHERE quiz_id = $1 AND id = ANY($2::int[])`,
      [quiz_id, idList]
    );

    const remaining = await pool.query(
      `SELECT * FROM quiz_questions WHERE quiz_id = $1 ORDER BY id ASC`,
      [quiz_id]
    );
    res.json({ success: true, questions: remaining.rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

exports.editQuizQuestion = async (req, res) => {
  try {
    const { id } = req.params;
    const { question, question_type, correct_option } = req.body;
    let options = req.body.options || [];

    if (typeof options === "string") options = [options];
    const questionImageUrl = (req.body.question_image_url || "").trim() || null;
    const optionImages = readOptionImages(req.body, options.length);

    const updated = await pool.query(
      `UPDATE quiz_questions
       SET question = $1, question_type = $2, options = $3, correct_option = $4,
           question_image_url = $5, option_images = $6
       WHERE id = $7 RETURNING *`,
      [
        question,
        question_type,
        options.length ? options : null,
        correct_option,
        questionImageUrl,
        optionImages,
        id,
      ]
    );

    const quiz_id = updated.rows[0].quiz_id;

    // return updated question list
    const updatedQuestions = await pool.query(
      `SELECT * FROM quiz_questions WHERE quiz_id = $1 ORDER BY id ASC`,
      [quiz_id]
    );

    res.json({ success: true, questions: updatedQuestions.rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false });
  }
};

// VIEW course with assignments
exports.viewCourseWithAssignments = async (req, res) => {
  const courseId = req.params.id;
  const activeTab = req.query.tab || "assignment";
  const selectedModuleId = req.query.module || "all";

  try {
    // Get course info
    const courseRes = await pool.query("SELECT * FROM courses WHERE id = $1", [
      courseId,
    ]);
    const course = courseRes.rows[0];
    if (!course) return res.status(404).send("Course not found");

    // Get all modules for this course
    const modulesRes = await pool.query(
      "SELECT * FROM modules WHERE course_id = $1 ORDER BY title",
      [courseId]
    );
    const modules = modulesRes.rows;

    // Get assignments for this course (and module filter if selected)
    let assignmentsQuery = `
      SELECT a.*, m.title AS module_title
      FROM module_assignments a
      LEFT JOIN modules m ON a.module_id = m.id
      WHERE m.course_id = $1
    `;
    const queryParams = [courseId];

    if (selectedModuleId !== "all") {
      assignmentsQuery += " AND m.id = $2";
      queryParams.push(selectedModuleId);
    }

    assignmentsQuery += " ORDER BY a.id DESC";

    const assignmentsRes = await pool.query(assignmentsQuery, queryParams);
    const assignments = assignmentsRes.rows;

    res.render("admin/singleCourse", {
      course,
      modules,
      assignments,
      selectedModuleId,
      activeTab,
      role: req.session.user?.role || "admin",
      page: 1,
      totalPages: 1,
    });
  } catch (err) {
    console.error("Error loading assignments:", err);
    res.status(500).send("Server error");
  }
};

// Helper to detect AJAX/fetch requests
function isAjax(req) {
  return (
    req.xhr ||
    req.headers["x-requested-with"] === "XMLHttpRequest" ||
    (req.headers.accept && req.headers.accept.includes("application/json"))
  );
}

// CREATE
exports.createAssignment = async (req, res) => {
  // const { title, instructions, lesson_id, module_id, course_id } = req.body;

  const {

title,

objective,

estimated_time,

difficulty,

passing_score,

instructions,

lesson_id,

module_id,

course_id

} = req.body;

  try {
    let field, id;
    if (lesson_id) {
      field = "lesson_id";
      id = lesson_id;
    } else if (module_id) {
      field = "module_id";
      id = module_id;
    } else if (course_id) {
      field = "course_id";
      id = course_id;
    }

    const result = await pool.query(
      `INSERT INTO module_assignments (title, instructions, ${field}) 
       VALUES ($1, $2, $3) RETURNING *`,
      [title, instructions, id]
    );

    // Attach module_title for frontend
    let moduleTitle = "";
    if (module_id) {
      const mod = await pool.query(`SELECT title FROM modules WHERE id = $1`, [
        module_id,
      ]);
      moduleTitle = mod.rows.length ? mod.rows[0].title : "";
    }
    result.rows[0].module_title = moduleTitle;

    if (isAjax(req)) {
      return res.json(result.rows[0]);
    } else {
      return res.redirect(`/admin/courses/${course_id}?tab=assignment`);
    }
  } catch (err) {
    console.error("Error creating assignment:", err);
    return res.status(500).json({ error: "Server error" });
  }
};

exports.renderGuidePage = async (req, res) => {

    try {

        const infoResult = await pool.query(`
            SELECT *
            FROM company_info
            ORDER BY id DESC
            LIMIT 1
        `);

        res.render("admin/guides",{

            info: infoResult.rows[0],
            role: req.session.user?.role || "admin", // ✅ ensure role is passed

        });

    } catch(err){

        console.log(err);

        res.status(500).send("Server Error");

    }

};

exports.getGuide = async (req, res) => {

    try {

        const { type } = req.params;

        const result = await pool.query(`
            SELECT *
            FROM learning_guides
            WHERE guide_type=$1
            LIMIT 1
        `,[type]);

        res.json({

            success:true,

            guide: result.rows[0] || null

        });

    } catch(err){

        console.log(err);

        res.status(500).json({
            success:false
        });

    }

};

exports.saveGuide = async(req,res)=>{

    try{

        const {
            guide_type,
            title,
            description,
            video_url,
            sample_question,
            sample_submission
        } = req.body;

        const existing=await pool.query(

            `
            SELECT id
            FROM learning_guides
            WHERE guide_type=$1
            `,

            [guide_type]

        );

        if(existing.rows.length){

            await pool.query(

            `
           UPDATE learning_guides
            SET
            title=$1,
            description=$2,
            video_url=$3,
            sample_question=$4,
            sample_submission=$5,
            updated_at=NOW()
            WHERE guide_type=$6
            `,

            [
                title,
                description,
                video_url,
                sample_question,
                sample_submission,
                guide_type
            ]);

        }else{

            await pool.query(

            `
            INSERT INTO learning_guides(
                guide_type,
                title,
                description,
                video_url,
                sample_question,
                sample_submission
            )
            VALUES($1,$2,$3,$4,$5,$6)
            `,

            [
                guide_type,
                title,
                description,
                video_url,
                sample_question,
                sample_submission
            ]);

        }

        res.json({

            success:true

        });

    }catch(err){

        console.log(err);

        res.status(500).json({

            success:false

        });

    }

};

exports.deleteGuide = async (req, res) => {

    try{

        const { type } = req.params;

        await pool.query(
            `
            DELETE FROM learning_guides
            WHERE guide_type=$1
            `,
            [type]
        );

        res.json({
            success:true
        });

    }catch(err){

        console.log(err);

        res.status(500).json({
            success:false
        });

    }

};

exports.editAssignment = async (req, res) => {
  const { id } = req.params;
  const { title, instructions, course_id } = req.body;

  try {
    const result = await pool.query(
      `UPDATE module_assignments 
       SET title = $1, instructions = $2 
       WHERE id = $3 
       RETURNING *`,
      [title, instructions, id]
    );

    if (isAjax(req)) {
      return res.json(result.rows[0]);
    } else {
      return res.redirect(`/admin/courses/${course_id}?tab=assignment`);
    }
  } catch (err) {
    console.error("Error editing assignment:", err);
    return res.status(500).json({ error: "Server error" });
  }
};

exports.deleteAssignment = async (req, res) => {
  const { id } = req.params;
  try {
    await pool.query("DELETE FROM module_assignments WHERE id = $1", [id]);
    return res.json({ success: true });
  } catch (err) {
    console.error("Error deleting assignment:", err);
    return res.status(500).json({ error: "Server error" });
  }
};

// -------------------- PROJECTS --------------------
exports.createProject = async (req, res) => {
  const { id } = req.params; // ✅ from URL (not body)
  const { title, description } = req.body;

  try {
    await pool.query(
      "INSERT INTO course_projects (title, description, course_id) VALUES ($1, $2, $3)",
      [title, description, id]
    );

    res.redirect(`/admin/courses/${id}?tab=project`);
  } catch (err) {
    console.error("❌ Error creating project:", err);
    res.status(500).send("Server error");
  }
};

// editProject
exports.editProject = async (req, res) => {
  const { id } = req.params; // project id
  const { title, description, course_id } = req.body; // send course_id hidden input
  try {
    await pool.query(
      "UPDATE course_projects SET title = $1, description = $2 WHERE id = $3",
      [title, description, id]
    );
    res.redirect(`/admin/courses/${course_id}?tab=project`);
  } catch (err) {
    console.error("❌ Error editing project:", err);
    res.status(500).send("Server error");
  }
};

// deleteProject
exports.deleteProject = async (req, res) => {
  const { id } = req.params;
  const { course_id } = req.body; // send hidden input in delete form
  try {
    await pool.query("DELETE FROM course_projects WHERE id = $1", [id]);
    res.redirect(`/admin/courses/${course_id}?tab=project`);
  } catch (err) {
    console.error("❌ Error deleting project:", err);
    res.status(500).send("Server error");
  }
};

// SINGLE COURSE PAGE
exports.getSingleCourse = async (req, res) => {
  const courseId = req.params.id;
  const course = await pool.query(`SELECT * FROM courses WHERE id = $1`, [
    courseId,
  ]);
  const modules = await pool.query(
    `SELECT * FROM modules WHERE course_id = $1 AND archived_at IS NULL`,
    [courseId]
  );
  const lessons = await pool.query(
    `
    SELECT l.*, m.title as module_title
    FROM lessons l JOIN modules m ON l.module_id = m.id
    WHERE m.course_id = $1 AND l.archived_at IS NULL AND m.archived_at IS NULL`,
    [courseId]
  );
  const assignment = await pool.query(
    `SELECT * FROM course_assignments WHERE course_id = $1`,
    [courseId]
  );
  const project = await pool.query(
    `SELECT * FROM course_projects WHERE course_id = $1`,
    [courseId]
  );
  const quiz = await pool.query(`SELECT * FROM quiz WHERE course_id = $1`, [
    courseId,
  ]);

  res.render("admin/singleCourse", {
    course: course.rows[0],
    modules: modules.rows,
    lessons: lessons.rows,
    quiz: quiz.rows,
    assignment: assignment.rows,
    project: project.rows,
    activeTab: req.query.tab || "details",
    role: req.session.user?.role || "admin", // ✅ ensure role is passed
    page: 1,
    totalPages: 1,
  });
};

// VIEW SINGLE COURSE WITH FILTERS
exports.viewSingleCourse = async (req, res) => {
  const { id } = req.params;
  const selectedModuleId = req.query.module || "all"; // ✅ define it here

  try {
    // Get course details
    const courseResult = await pool.query(
      "SELECT * FROM courses WHERE id = $1",
      [id]
    );
    const course = courseResult.rows[0];
    if (!course) {
      return res.status(404).send("Course not found");
    }

    // Get modules for the course
    const modules = await pool.query(
      "SELECT * FROM modules WHERE course_id = $1 AND archived_at IS NULL ORDER BY order_number",
      [id]
    );

    // Lessons (filter if module selected)
    let lessonsQuery = `
      SELECT l.*, m.title AS module_title
      FROM lessons l
      JOIN modules m ON l.module_id = m.id
      WHERE m.course_id = $1 AND l.archived_at IS NULL AND m.archived_at IS NULL
    `;
    let params = [id];
    if (selectedModuleId !== "all") {
      lessonsQuery += " AND m.id = $2";
      params.push(selectedModuleId);
    }
    // Order by the module's own order_number first, then the lesson's
    // order_number within it — so "All Modules" shows every module's
    // lessons grouped together in curriculum order, not interleaved by
    // each lesson's own order_number across different modules.
    lessonsQuery += " ORDER BY m.order_number, l.order_number";
    const lessons = await pool.query(lessonsQuery, params);

    // Get module assignments
    const moduleAssignments = await pool.query(
      `
      SELECT ma.*, m.title AS module_title
      FROM module_assignments ma
      JOIN modules m ON ma.module_id = m.id
      WHERE m.course_id = $1
    `,
      [id]
    );

    // Get lesson assignments
    const lessonAssignments = await pool.query(
      `
      SELECT la.*, l.title AS lesson_title
      FROM lesson_assignments la
      JOIN lessons l ON la.lesson_id = l.id
      JOIN modules m ON l.module_id = m.id
      WHERE m.course_id = $1
    `,
      [id]
    );

    // Get course projects
    const projects = await pool.query(
      "SELECT * FROM course_projects WHERE course_id = $1",
      [id]
    );

    // External project submissions (submit-your-own-work tasks — see
    // controllers/externalProjectController.js) attached anywhere in this
    // course: directly on the course, on one of its modules, or on a
    // lesson inside one of those modules.
    const externalProjects = await pool.query(
      `SELECT ep.*,
              CASE WHEN ep.lesson_id IS NOT NULL THEN 'lesson'
                   WHEN ep.module_id IS NOT NULL THEN 'module'
                   ELSE 'course' END AS level,
              l.title AS lesson_title, m.title AS module_title
       FROM external_projects ep
       LEFT JOIN lessons l ON l.id = ep.lesson_id
       LEFT JOIN modules lm2 ON lm2.id = l.module_id
       LEFT JOIN modules m ON m.id = ep.module_id
       WHERE (ep.course_id = $1 OR m.course_id = $1 OR lm2.course_id = $1)
         AND ep.archived_at IS NULL
       ORDER BY ep.created_at DESC`,
      [id]
    );

    // Get quizzes
    const quizzes = await pool.query(
      `
      SELECT q.*, l.title AS lesson_title 
      FROM quizzes q 
      JOIN lessons l ON q.lesson_id = l.id 
      WHERE l.module_id IN (
        SELECT id FROM modules WHERE course_id = $1
      )
    `,
      [id]
    );

    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const info = infoResult.rows[0];

    const flashcardCountsRes = await pool.query(
      `SELECT module_id, COUNT(*) AS count FROM flashcards
       WHERE module_id = ANY($1::int[]) GROUP BY module_id`,
      [modules.rows.map((m) => m.id)]
    );
    const flashcardCounts = {};
    flashcardCountsRes.rows.forEach((r) => {
      flashcardCounts[r.module_id] = Number(r.count);
    });

    res.render("admin/singleCourse", {
      course,
      info,
      modules: modules.rows,
      lessons: lessons.rows,
      selectedModuleId, // ✅ pass to EJS so dropdown works
      moduleAssignments: moduleAssignments.rows,
      lessonAssignments: lessonAssignments.rows,
      projects: projects.rows,
      externalProjects: externalProjects.rows,
      quizzes: quizzes.rows,
      flashcardCounts,
      activeTab: req.query.tab || "details",
      role: req.session.user?.role || "admin", // ✅ ensure role is passed
      page: 1,
      totalPages: 1,
    });
  } catch (err) {
    console.error("Error loading course:", err);
    res.status(500).send("Server error");
  }
};

async function ensureQuizForLesson(lessonId) {
  // Find or create a row in `quizzes`
  const q = await pool.query(
    `SELECT id FROM quizzes WHERE lesson_id = $1 LIMIT 1`,
    [lessonId]
  );
  if (q.rows[0]) return q.rows[0].id;
  const created = await pool.query(
    `INSERT INTO quizzes (lesson_id, created_at) VALUES ($1, NOW()) RETURNING id`,
    [lessonId]
  );
  return created.rows[0].id;
}

exports.aiGenerateQuizForLesson = async (req, res) => {
  try {
    const { lessonId } = req.params;
    const { numQuestions = 5, difficulty = "mixed" } = req.body;

    const lq = await pool.query(
      `SELECT title, content FROM lessons WHERE id = $1 LIMIT 1`,
      [lessonId]
    );
    if (!lq.rows[0]) return res.status(404).send("Lesson not found");

    const prompt = {
      question: `
Generate ${numQuestions} quiz questions in JSON.
Return ONLY JSON, no explanations outside JSON.
[
  {
    "question": "string",
    "question_type": "multiple_choice" | "short_answer",
    "options": ["A","B","C","D"],
    "correct_option": "string",
    "explanation": "string"
  }
]

Difficulty: ${difficulty}
Lesson Title: ${lq.rows[0].title}
Lesson Content: ${lq.rows[0].content || ""}
`,
    };

    const raw = await askTutor(prompt);
    let items = JSON.parse(raw); // ✅ guaranteed valid JSON

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).send("AI did not return valid questions.");
    }

    const quizId = await ensureQuizForLesson(lessonId);

    for (const it of items) {
      const type =
        it.question_type === "short_answer"
          ? "short_answer"
          : "multiple_choice";
      const options = type === "multiple_choice" ? it.options || [] : [];
      await pool.query(
        `INSERT INTO quiz_questions (quiz_id, question, question_type, options, correct_option, explanation)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          quizId,
          it.question,
          type,
          JSON.stringify(options),
          it.correct_option || "",
          it.explanation || null,
        ]
      );
    }

    res.redirect(`/admin/lesson/${lessonId}/quiz?generated=1`);
  } catch (e) {
    console.error("AI quiz generate error:", e.message, e.stack);
    res.status(500).send("Failed to generate quiz.");
  }
};

// Generate quiz but do NOT save, just return JSON
exports.aiPreviewQuizForLesson = async (req, res) => {
  try {
    const { lessonId } = req.params;
    const { numQuestions = 5, difficulty = "mixed" } = req.body;

    const lq = await pool.query(
      `SELECT title, content FROM lessons WHERE id = $1 LIMIT 1`,
      [lessonId]
    );
    if (!lq.rows[0]) return res.status(404).json({ error: "Lesson not found" });

    const prompt = {
      question: `
Generate ${numQuestions} quiz questions in JSON.
Return ONLY JSON in this format:
[
  {
    "question": "string",
    "question_type": "multiple_choice" | "short_answer",
    "options": ["A","B","C","D"],
    "correct_option": "string",
    "explanation": "string"
  }
]

Difficulty: ${difficulty}
Lesson Title: ${lq.rows[0].title}
Lesson Content: ${lq.rows[0].content || ""}
`,
    };

    const raw = await askTutor(prompt);
    let items = JSON.parse(raw);

    if (!Array.isArray(items) || items.length === 0) {
      return res
        .status(400)
        .json({ error: "AI did not return valid questions." });
    }

    // ✅ Just send preview JSON
    res.json({ preview: items });
  } catch (e) {
    console.error("AI preview quiz error:", e.message);
    res.status(500).json({ error: "Failed to preview quiz." });
  }
};

exports.saveAIQuizForLesson = async (req, res) => {
  try {
    const { lessonId } = req.params;
    const { questions } = req.body; // array from frontend

    if (!questions || !Array.isArray(questions)) {
      return res.status(400).json({ error: "Invalid quiz data" });
    }

    const quizId = await ensureQuizForLesson(lessonId);

    for (const it of questions) {
      const type =
        it.question_type === "short_answer"
          ? "short_answer"
          : "multiple_choice";
      const options = type === "multiple_choice" ? it.options || [] : [];
      await pool.query(
        `INSERT INTO quiz_questions (quiz_id, question, question_type, options, correct_option, explanation)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          quizId,
          it.question,
          type,
          JSON.stringify(options),
          it.correct_option || "",
          it.explanation || null,
        ]
      );
    }

    res.json({ ok: true });
  } catch (e) {
    console.error("Save AI quiz error:", e.message);
    res.status(500).json({ error: "Failed to save quiz." });
  }
};

// ---------------------------------------------------------------------
// Flashcards — same two-step preview-then-save shape as the AI quiz
// functions above (aiPreviewQuizForLesson / saveAIQuizForLesson), just
// scoped to a whole module (every one of its lessons) instead of a
// single lesson. Reachable by both Admin and Instructor (routes wired
// in both routes/adminRoutes.js and routes/instructor.js), matching the
// existing curriculum-authoring parity between the two roles.
// ---------------------------------------------------------------------

// Pulls the first top-level JSON array out of a raw AI response instead
// of assuming the whole string is already valid JSON. askTutor's system
// prompt is a conversational "supportive EdTech tutor" persona (see
// utils/ai.js), not a strict JSON-only one — confirmed live, it can
// preface the array with text like "Here are 20 flashcards:" (or wrap
// it in a ```json code fence) even when explicitly told to return only
// JSON, which broke a bare JSON.parse(raw).
function extractJsonArray(raw) {
  const text = String(raw).trim();
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start === -1 || end === -1 || end < start) {
    throw new Error("AI response did not contain a JSON array");
  }
  return JSON.parse(text.slice(start, end + 1));
}

// Generate but do NOT save — returns JSON for an editable preview.
exports.aiPreviewFlashcardsForModule = async (req, res) => {
  try {
    const { moduleId } = req.params;
    const { numCards = 20 } = req.body;

    const lessonsRes = await pool.query(
      `SELECT id, title, content FROM lessons
       WHERE module_id = $1 AND archived_at IS NULL
       ORDER BY order_number`,
      [moduleId]
    );
    if (!lessonsRes.rows.length) {
      return res.status(400).json({ error: "This module has no lessons to generate flashcards from." });
    }

    const lessonsBlock = lessonsRes.rows
      .map((l, i) => `Lesson ${i + 1} — "${l.title}":\n${(l.content || "").slice(0, 3000)}`)
      .join("\n\n");
    const lessonTitles = lessonsRes.rows.map((l) => l.title);

    const prompt = {
      question: `
Generate ${numCards} study flashcards in JSON, covering what a student should remember from these lessons. Spread the cards across all the lessons below (don't concentrate them all on one lesson) — a straightforward recall question on the front, a clear, concise answer on the back. "lesson_title" MUST be copied exactly, character-for-character, from one of the lesson titles listed below — never invent or paraphrase a title.

Return ONLY the raw JSON array below — no preamble, no markdown code fences, no text before or after it — in this format:
[
  {
    "lesson_title": "string — exact match to one of the lesson titles below",
    "front": "string — a short question or prompt",
    "back": "string — the answer/explanation"
  }
]

Lesson titles (choose "lesson_title" only from this exact list): ${JSON.stringify(lessonTitles)}

${lessonsBlock}
`,
      // askTutor's system prompt is a conversational tutor persona, not a
      // strict JSON-only one — asking nicely for "ONLY JSON" isn't always
      // enough, so the response is still sanitized below before parsing.
      // Its own default (700) is sized for a chat reply, not ~20
      // structured front/back pairs across several lessons — too small
      // risks silently truncating the JSON mid-array. Scales with
      // numCards, capped well under gpt-4o-mini's output limit.
      maxTokens: Math.min(4000, 150 * Number(numCards || 20)),
    };

    const raw = await askTutor(prompt);
    let items;
    try {
      items = extractJsonArray(raw);
    } catch (parseErr) {
      // Logged server-side only (never echoed to the client) — enough
      // to diagnose a bad AI response without exposing raw model output.
      console.error("AI preview flashcards: could not parse AI response —", parseErr.message, "— raw (first 300 chars):", raw.slice(0, 300));
      return res.status(502).json({ error: "The AI's response couldn't be read as flashcards — try Generate again." });
    }

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: "AI did not return valid flashcards." });
    }

    res.json({ preview: items, lessons: lessonsRes.rows.map((l) => ({ id: l.id, title: l.title })) });
  } catch (e) {
    console.error("AI preview flashcards error:", e.message);
    res.status(500).json({ error: "Failed to preview flashcards." });
  }
};

// Shared by saveFlashcardsForModule (AI preview → save) and
// bulkUploadFlashcardsForModule (CSV import) — both replace a module's
// whole flashcard set the same way, just from a different source.
// cards: [{ front, back, lesson_title }]. ai_generated distinguishes
// the two sources on the saved rows (shown in future admin tooling,
// not currently surfaced in the UI).
async function replaceModuleFlashcards(moduleId, cards, { aiGenerated }) {
  const client = await pool.connect();
  try {
    const lessonsRes = await pool.query(
      `SELECT id, title FROM lessons WHERE module_id = $1 AND archived_at IS NULL`,
      [moduleId]
    );
    // Best-effort match back to a real lesson id — case/whitespace
    // tolerant, since neither the AI nor a hand-typed CSV is guaranteed
    // to copy a lesson title exactly. A card with no match still saves
    // fine; it just has no "jump to lesson" link.
    const lessonIdByTitle = new Map(
      lessonsRes.rows.map((l) => [l.title.trim().toLowerCase(), l.id])
    );

    await client.query("BEGIN");
    await client.query(`DELETE FROM flashcards WHERE module_id = $1`, [moduleId]);

    let order = 1;
    for (const card of cards) {
      if (!card.front || !card.back) continue;
      const lessonId = card.lesson_title
        ? lessonIdByTitle.get(String(card.lesson_title).trim().toLowerCase()) || null
        : null;
      await client.query(
        `INSERT INTO flashcards (module_id, lesson_id, front_text, back_text, order_number, ai_generated)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [moduleId, lessonId, card.front, card.back, order++, aiGenerated]
      );
    }

    await client.query("COMMIT");
    return order - 1;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

exports.saveFlashcardsForModule = async (req, res) => {
  try {
    const { moduleId } = req.params;
    const { flashcards } = req.body; // array from frontend, possibly edited

    if (!flashcards || !Array.isArray(flashcards) || !flashcards.length) {
      return res.status(400).json({ error: "Invalid flashcard data" });
    }

    const count = await replaceModuleFlashcards(moduleId, flashcards, { aiGenerated: true });
    res.json({ ok: true, count });
  } catch (e) {
    console.error("Save flashcards error:", e.message);
    res.status(500).json({ error: "Failed to save flashcards." });
  }
};

// Batch upload — replaces the module's whole set from an uploaded CSV
// (front, back, lesson_title columns — see
// public/samples/flashcard-upload-sample.csv). Same multer pattern
// already used for bulk student CSV import (5MB limit, .csv-only
// filter — see routes/adminRoutes.js's upload2 / routes/instructor.js's
// equivalent), including deleting the temp upload afterward either way.
exports.bulkUploadFlashcardsForModule = async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: "No file uploaded." });
  }
  const { moduleId } = req.params;

  try {
    const rows = await new Promise((resolve, reject) => {
      const collected = [];
      fs.createReadStream(req.file.path)
        .pipe(csvParser())
        .on("data", (row) => {
          // Normalize keys (trim/lowercase) — same tolerance as
          // adminController.js's platformBulkAddUsers for header
          // variations like " Front " or "BACK".
          const clean = {};
          for (const key in row) clean[key.trim().toLowerCase()] = (row[key] || "").trim();
          collected.push(clean);
        })
        .on("end", () => resolve(collected))
        .on("error", reject);
    });

    const cards = rows
      .filter((r) => r.front && r.back)
      .map((r) => ({ front: r.front, back: r.back, lesson_title: r.lesson_title || null }));

    if (!cards.length) {
      return res.status(400).json({ error: "No valid rows found — each row needs at least a 'front' and 'back' value." });
    }

    const count = await replaceModuleFlashcards(moduleId, cards, { aiGenerated: false });
    res.json({ ok: true, count, skipped: rows.length - cards.length });
  } catch (e) {
    console.error("Bulk upload flashcards error:", e.message);
    res.status(500).json({ error: "Failed to import flashcards from that file." });
  } finally {
    fs.unlink(req.file.path, () => {});
  }
};

// Existing flashcards for a module (admin/instructor "manage" view —
// edit/delete individual cards without regenerating the whole set).
exports.listFlashcardsForModule = async (req, res) => {
  try {
    const { moduleId } = req.params;
    const [cardsRes, lessonsRes] = await Promise.all([
      pool.query(
        `SELECT f.id, f.front_text, f.back_text, f.lesson_id, l.title AS lesson_title, f.order_number
         FROM flashcards f
         LEFT JOIN lessons l ON l.id = f.lesson_id
         WHERE f.module_id = $1
         ORDER BY f.order_number`,
        [moduleId]
      ),
      // Also returned here (not just from the AI preview) so the
      // "Add Card"/edit "From lesson" picker has real options to show
      // even when nothing's been AI-generated this session.
      pool.query(
        `SELECT id, title FROM lessons WHERE module_id = $1 AND archived_at IS NULL ORDER BY order_number`,
        [moduleId]
      ),
    ]);
    res.json({ ok: true, flashcards: cardsRes.rows, lessons: lessonsRes.rows });
  } catch (e) {
    console.error("List flashcards error:", e.message);
    res.status(500).json({ error: "Failed to load flashcards." });
  }
};

exports.createFlashcard = async (req, res) => {
  try {
    const { moduleId } = req.params;
    const { front, back, lesson_id } = req.body;
    if (!front || !back) {
      return res.status(400).json({ error: "Front and back are both required." });
    }
    const orderRes = await pool.query(
      `SELECT COALESCE(MAX(order_number), 0) + 1 AS next FROM flashcards WHERE module_id = $1`,
      [moduleId]
    );
    const result = await pool.query(
      `INSERT INTO flashcards (module_id, lesson_id, front_text, back_text, order_number, ai_generated)
       VALUES ($1,$2,$3,$4,$5,false) RETURNING id`,
      [moduleId, lesson_id || null, front, back, orderRes.rows[0].next]
    );
    res.json({ ok: true, id: result.rows[0].id });
  } catch (e) {
    console.error("Create flashcard error:", e.message);
    res.status(500).json({ error: "Failed to add flashcard." });
  }
};

exports.updateFlashcard = async (req, res) => {
  try {
    const { id } = req.params;
    const { front, back, lesson_id } = req.body;
    if (!front || !back) {
      return res.status(400).json({ error: "Front and back are both required." });
    }
    const result = await pool.query(
      `UPDATE flashcards SET front_text = $1, back_text = $2, lesson_id = $3 WHERE id = $4 RETURNING id`,
      [front, back, lesson_id || null, id]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Flashcard not found." });
    res.json({ ok: true });
  } catch (e) {
    console.error("Update flashcard error:", e.message);
    res.status(500).json({ error: "Failed to update flashcard." });
  }
};

exports.deleteFlashcard = async (req, res) => {
  try {
    const { id } = req.params;
    await pool.query(`DELETE FROM flashcards WHERE id = $1`, [id]);
    res.json({ ok: true });
  } catch (e) {
    console.error("Delete flashcard error:", e.message);
    res.status(500).json({ error: "Failed to delete flashcard." });
  }
};

exports.searchContent = async (req, res) => {
  const { q } = req.query;
  try {
    const courses = await pool.query(
      "SELECT * FROM courses WHERE title ILIKE $1 OR description ILIKE $1",
      [`%${q}%`]
    );
    const modules = await pool.query(
      "SELECT * FROM modules WHERE title ILIKE $1 OR description ILIKE $1",
      [`%${q}%`]
    );
    const lessons = await pool.query(
      "SELECT * FROM lessons WHERE title ILIKE $1 OR content ILIKE $1",
      [`%${q}%`]
    );

    res.render("admin/searchResults", {
      q,
      courses: courses.rows,
      modules: modules.rows,
      lessons: lessons.rows,
    });
  } catch (err) {
    console.error("Search Error:", err);
    res.status(500).send("Server Error");
  }
};
