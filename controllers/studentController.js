const pool = require("../models/db");
// controllers/studentController.js
const crypto = require("crypto");
const { askTutor } = require("../utils/ai");
const sendEmail = require("../utils/sendEmail");
const PDFDocument = require("pdfkit");
const generateCertificate = require("../utils/generateCertificate");
const cloudinary = require("../utils/cloudinary");
const {upload} = require("../middlewares/upload");
const fs = require("fs");
const { checkAndCompleteModule } = require("../services/moduleCompletionService");
const { isCourseLocked, getCourseIdForLesson, getStudentCourseAccess } = require("../services/studentCourseAccessService");
const { studentHasCourseAccess } = require("../models/accessControl");
const { recordActivityForLesson } = require("../services/courseTermLinkService");
const { maybeAwardReferralBonus } = require("../services/referralService");
const { awardXp, maybeUnlockNextLesson, isQuizDoneForLesson, hasStudentStartedQuiz } = require("../services/lessonCompletionService");
const flashcardProgressService = require("../services/flashcardProgressService");
const { getPendingFeedbackCourse, rollPlatformFeedback } = require("../services/surveyService");
const arcadeSessionService = require("../services/arcadeSessionService");
const portfolioService = require("../services/portfolioService");
const parentLinkingService = require("../services/parentLinkingService");
const { generateMasterySignal, getOpenMasterySignals, dismissMasterySignal } = require("../services/masteryPathService");
const { notifyUser, notifyNewDirectMessage, notifyNewClassMessage } = require("../utils/notify");
const {
  isLockedByEndedTerm,
  findLockingTermId,
  getLockedEndedTermsForStudent,
  computeReactivationPrice,
  reactivateTerm,
} = require("../services/termReactivationService");
const bcrypt = require("bcrypt");
const getAnnouncements = require("../utils/getAnnouncements");
const { getLevelForXp } = require("../utils/xpLevels");
const { getStudentStreak } = require("../services/streakService");
const { computeClassroomTermAnalytics } = require("../services/classroomTermAnalyticsService");
const { getStudentProgressDetail } = require("../services/studentProgressDetailService");
const { getStudentSkillTreeData } = require("../services/skillTreeService");
const classroomPacingService = require("../services/classroomPacingService");
const { awardCoins, spendCoins, buyCoinsWithWallet, NAIRA_PER_COIN } = require("../services/coinService");
const { exchangeXp: exchangeXpService } = require("../services/xpExchangeService");
const { AVATAR_FRAMES, getFrameByKey } = require("../utils/avatarFrames");
const {
  getEquippableCatalog,
  getEquippableByKey,
  EQUIPPABLE_CATALOGS,
  HINT_TOKEN_COST,
  FIFTY_FIFTY_COST,
  XP_BOOST,
  QUIZ_RETAKE_COST,
} = require("../utils/shopCatalog");
const { ARCADE_GAMES, getArcadeGameById } = require("../utils/arcadeGames");
const generatePdf = require("../utils/generatePdf");
const { renderQuizReportHtml, renderModuleReportHtml, renderCourseReportHtml } = require("../utils/reportTemplate");

// GET: Student Dashboard
exports.getDashboard = async (req, res) => {
  const studentId = req.session.user.id;
  const role = req.session.user.role; // "student", "individual_student", "user"

  try {

    const announcements =
      await getAnnouncements("dashboard");
    // --- Company Info
    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const info = infoResult.rows[0] || {};
    const profilePic = req.session.user?.profile_picture || null;

    // --- Wallet
    const walletResult = await pool.query(
      "SELECT wallet_balance2 FROM users2 WHERE id = $1",
      [studentId]
    );
    const walletBalance = walletResult.rows[0]?.wallet_balance2 || 0;

    // --- Student base info
    const studentRes = await pool.query("SELECT * FROM users2 WHERE id = $1", [
      studentId,
    ]);
    const student = studentRes.rows[0];

    // Whether this student can self-manage their own public portfolio
    // (public_profile_enabled/slug, already on `student` from the SELECT *
    // above) — only independent students (no linked parent) get a
    // self-service toggle; a school-linked/parent-linked student stays
    // gated behind their parent or an admin (setChildPublicProfile in
    // userController.js), unchanged.
    const parentLinkRes = await pool.query(
      "SELECT 1 FROM parent_children WHERE child_id = $1 LIMIT 1",
      [studentId]
    );
    const isIndependentStudent = parentLinkRes.rows.length === 0;

    // Derived, not stored: level is just a named milestone view over the
    // existing raw XP total; streak is computed live off
    // user_lesson_progress.completed_at (see services/streakService.js).
    const levelInfo = getLevelForXp(student.xp);
    const streak = await getStudentStreak(studentId);

    // Daily login-streak coin bonus — once per calendar day, claimed
    // atomically via last_streak_coin_date so a page refresh can't award
    // it twice. Updates the in-memory `student` object too, since it's
    // fetched above and passed straight into the render below.
    const equippedFrame = student.equipped_avatar_frame ? getFrameByKey(student.equipped_avatar_frame) : null;
    const equippedFrameStyle = equippedFrame ? equippedFrame.style + " border-radius:50%;" : "";

    // Same "key into a hardcoded catalog" lookup as the avatar frame above,
    // for the two newer cosmetic slots (utils/shopCatalog.js).
    const equippedBanner = student.equipped_profile_banner
      ? getEquippableByKey("profile_banner", student.equipped_profile_banner)
      : null;
    const equippedBannerStyle = equippedBanner ? equippedBanner.style : "";
    const equippedTitleTag = student.equipped_title_tag
      ? getEquippableByKey("title_tag", student.equipped_title_tag)
      : null;

    let streakBonusCoins = 0;
    if (streak.currentStreak > 0) {
      const bonus = 5 + Math.min(streak.currentStreak, 10);
      const claim = await pool.query(
        `UPDATE users2 SET last_streak_coin_date = CURRENT_DATE
         WHERE id = $1 AND last_streak_coin_date IS DISTINCT FROM CURRENT_DATE
         RETURNING id`,
        [studentId]
      );
      if (claim.rows.length) {
        await awardCoins(studentId, bonus, `Daily streak bonus (day ${streak.currentStreak})`);
        student.coins = (student.coins || 0) + bonus;
        streakBonusCoins = bonus;
      }
    }

    // Vars that differ per role
    let school = null;
    let classroom = null;
    let teacher = null;
    let classmates = [];
    let teachers = [];
    let instructors = [];
    let enrolledCourses = [];

    // Whether to treat this account as "school-linked" (classroom,
    // classmates, classroom-assigned courses) or "independent"
    // (self-enrolled via course_enrollments) is decided by an actual
    // user_school row, not the session's cached role==="student" string.
    // A self-registered student always gets both together at signup, so
    // this is a no-op for them — but an account that started as an
    // independent "user" (the platform's default for anyone who signed
    // up without a School ID) and is LATER attached to a school/classroom
    // (e.g. via the admin's "Add Existing Student" tool) would otherwise
    // never be recognized as school-linked here, since its users2.role
    // never changes to "student" — it would stay stuck seeing only its
    // old course_enrollments, with no classroom, classmates or teacher,
    // despite genuinely being in a classroom now.
    const schoolLinkRes = await pool.query(
      `SELECT 1 FROM user_school WHERE user_id = $1 AND role_in_school = 'student' AND approved = true LIMIT 1`,
      [studentId]
    );
    const isSchoolLinked = schoolLinkRes.rows.length > 0;

    // ✅ School-linked students
    if (isSchoolLinked) {
      // Role in school
      const roleRes = await pool.query(
        `SELECT role_in_school, classroom_id 
         FROM user_school
         WHERE user_id = $1 AND approved = true
         LIMIT 1`,
        [studentId]
      );
      if (roleRes.rows.length) {
        student.role = roleRes.rows[0].role_in_school;
      }

      // School
      const schoolRes = await pool.query(
        `SELECT s.id, s.name
         FROM schools s
         JOIN user_school us ON s.id = us.school_id
         WHERE us.user_id = $1
           AND us.role_in_school = 'student'
           AND us.approved = true
         LIMIT 1`,
        [studentId]
      );
      school = schoolRes.rows[0] || null;

      // Classroom
      const classroomRes = await pool.query(
        `SELECT c.id, c.name
         FROM classrooms c
         JOIN user_school us ON c.id = us.classroom_id
         WHERE us.user_id = $1
           AND us.role_in_school = 'student'
           AND us.approved = true
         LIMIT 1`,
        [studentId]
      );
      classroom = classroomRes.rows[0] || null;

      // Teacher(s)
      if (classroom) {
        const teacherRes = await pool.query(
          `SELECT u.id, u.fullname, u.email
           FROM users2 u
           JOIN classroom_teachers ct ON ct.teacher_id = u.id
           WHERE ct.classroom_id = $1
           LIMIT 1`,
          [classroom.id]
        );
        teacher = teacherRes.rows[0] || null;
      }

      // Classmates (only if viewing classroom section)
      if (classroom && req.query.section === "classroom") {
        const matesRes = await pool.query(
          `SELECT u.id, u.fullname, u.email
           FROM users2 u
           JOIN user_school us ON us.user_id = u.id
           WHERE us.classroom_id = $1
             AND us.role_in_school = 'student'
             AND us.approved = true
             AND u.id != $2`,
          [classroom.id, studentId]
        );
        classmates = matesRes.rows;
      }

      // Teachers (only if viewing teacher section)
      if (classroom && req.query.section === "teacher") {
        const tRes = await pool.query(
          `SELECT u.id, u.fullname, u.email
           FROM users2 u
           JOIN classroom_teachers ct ON ct.teacher_id = u.id
           WHERE ct.classroom_id = $1`,
          [classroom.id]
        );
        teachers = tRes.rows;
      }

      // Instructors (if viewing instructor section or school overview)

      if (
        classroom &&
        (req.query.section === "instructors" || req.query.section === "teacher")
      ) {
        const iRes = await pool.query(
          `SELECT u.id, u.fullname, u.email, u.profile_picture
     FROM users2 u
     JOIN classroom_instructors ci ON ci.instructor_id = u.id
     WHERE ci.classroom_id = $1`,
          [classroom.id]
        );
        instructors = iRes.rows;
      }

      // Enrolled courses (from classroom)
      if (classroom) {
        const enrolledCoursesRes = await pool.query(
          `SELECT cr.*, p.title AS pathway_name
           FROM classroom_courses cc
           JOIN courses cr ON cc.course_id = cr.id
           LEFT JOIN career_pathways p ON cr.career_pathway_id = p.id
           WHERE cc.classroom_id = $1 AND cr.archived_at IS NULL
           ORDER BY cr.title`,
          [classroom.id]
        );
        enrolledCourses = enrolledCoursesRes.rows;
      }
    }

    // ✅ Instructor "Student View" — a genuine preview of a course exactly
    // as a real student in one of the instructor's own classrooms sees it
    // (see views/instructor/sections/assigned_courses.ejs's "Student View"
    // button, which links here with ?previewClassroomId=). Deliberately
    // reuses this same real dashboard route/controller/template rather
    // than a separate copy, so there's zero drift risk between what an
    // instructor previews and what a student actually experiences.
    // Setting `classroom` (and `school`) here feeds the exact same
    // classroom_courses-based `enrolledCourses` query above (and, further
    // down, the exact same pathwayCourses/courseModules/moduleLessons
    // tree-building that already keys off `enrolledCourses` generically,
    // not role-gated) — no separate course-tree logic needed.
    let previewMode = false;
    if (role === "instructor" && req.query.previewClassroomId) {
      const previewClassroomId = parseInt(req.query.previewClassroomId, 10);
      const ownsRes = await pool.query(
        `SELECT c.id, c.name, c.school_id, s.name AS school_name
         FROM classroom_instructors ci
         JOIN classrooms c ON c.id = ci.classroom_id
         JOIN schools s ON s.id = c.school_id
         WHERE ci.instructor_id = $1 AND ci.classroom_id = $2`,
        [studentId, previewClassroomId]
      );
      if (ownsRes.rows.length > 0) {
        previewMode = true;
        classroom = { id: ownsRes.rows[0].id, name: ownsRes.rows[0].name };
        school = { id: ownsRes.rows[0].school_id, name: ownsRes.rows[0].school_name };

        const enrolledCoursesRes = await pool.query(
          `SELECT cr.*, p.title AS pathway_name
           FROM classroom_courses cc
           JOIN courses cr ON cc.course_id = cr.id
           LEFT JOIN career_pathways p ON cr.career_pathway_id = p.id
           WHERE cc.classroom_id = $1 AND cr.archived_at IS NULL
           ORDER BY cr.title`,
          [classroom.id]
        );
        enrolledCourses = enrolledCoursesRes.rows;
      }
      // Ownership check failed — previewClassroomId is silently ignored,
      // same safe empty-dashboard fallback a non-student gets today.
    }

    // Courses from a classroom this student used to be in (per
    // student_term_enrollments) that dropped out of enrolledCourses
    // because their live classroom changed — kept visible for review
    // instead of just vanishing. Locked against new completions/quiz
    // submissions server-side (see completeLesson/submitLessonQuiz).
    let pastCourses = [];
    if (isSchoolLinked && classroom) {
      const { pastCourseIds } = await getStudentCourseAccess(studentId);
      if (pastCourseIds.size) {
        const pastCourseIdsArr = Array.from(pastCourseIds);
        const pastCoursesRes = await pool.query(
          `SELECT id, title, thumbnail_url, level FROM courses WHERE id = ANY($1) ORDER BY title`,
          [pastCourseIdsArr]
        );
        const progressRes = await pool.query(
          `SELECT m.course_id,
                  COUNT(DISTINCT l.id) AS total_lessons,
                  COUNT(DISTINCT ulp.lesson_id) AS completed_lessons
           FROM modules m
           JOIN lessons l ON l.module_id = m.id
           LEFT JOIN user_lesson_progress ulp ON ulp.lesson_id = l.id AND ulp.user_id = $2
           WHERE m.course_id = ANY($1)
           GROUP BY m.course_id`,
          [pastCourseIdsArr, studentId]
        );
        const progressByCourseId = {};
        progressRes.rows.forEach((r) => {
          const total = Number(r.total_lessons);
          const completed = Number(r.completed_lessons);
          progressByCourseId[r.course_id] = total > 0 ? Math.round((completed / total) * 100) : 0;
        });
        pastCourses = pastCoursesRes.rows.map((c) => ({
          ...c,
          progress: progressByCourseId[c.id] || 0,
        }));
      }
    }

    // ✅ Independent students (user / individual_student)
    // !previewMode guards against the instructor "Student View" case
    // just above: an instructor is never isSchoolLinked (they have no
    // student-role user_school row), so without this exclusion this
    // branch ran right after the preview block and overwrote the
    // classroom's real enrolledCourses with the instructor's own
    // (always empty) course_enrollments — wiping out the preview the
    // moment it was set. The old role==='user'/'individual_student'
    // check this replaced never matched "instructor" either, so this
    // exclusion just makes that same behavior explicit instead of
    // accidental.
    else if (!isSchoolLinked && !previewMode) {
      const enrolledCoursesRes = await pool.query(
        // LEFT JOIN — career_pathway_id is nullable on courses, and an
        // INNER JOIN here silently dropped any enrolled course with no
        // pathway assigned from the whole dashboard, with no error or
        // indication why it was "missing".
        `SELECT c.*, p.title AS pathway_name, e.progress
         FROM course_enrollments e
         JOIN courses c ON c.id = e.course_id
         LEFT JOIN career_pathways p ON c.career_pathway_id = p.id
         WHERE e.user_id = $1 AND c.archived_at IS NULL
         ORDER BY p.title, c.title`,
        [studentId]
      );
      enrolledCourses = enrolledCoursesRes.rows;
    }

    // Ended terms this student was enrolled in that still have
    // incomplete, not-yet-reactivated course content — not gated on
    // `classroom` (unlike pastCourses) since a student can be locked out
    // of an ended term's content even if their live classroom has since
    // changed or been unassigned.
    const lockedTerms =
      isSchoolLinked ? await getLockedEndedTermsForStudent(studentId) : [];

    // --- Parent requests
    const requestsRes = await pool.query(
      `SELECT r.id, u.fullname AS parent_name, u.email AS parent_email, r.status
       FROM parent_child_requests r
       JOIN users2 u ON r.parent_id = u.id
       WHERE r.child_id = $1 AND r.status = 'pending'`,
      [studentId]
    );
    const parentRequests = requestsRes.rows;
    const parentEmailPrompt = await parentLinkingService.getPromptState(studentId);

    const issueCertificate = require("../services/issueCertificate");

    // Batched into 2 queries total (GROUP BY course_id) instead of 2
    // sequential awaited queries PER enrolled course — the old loop below
    // ran 2 SELECTs (and then an UPDATE) for every single course on every
    // dashboard load, which for a student with several courses meant
    // several extra full network round-trips to a remote Postgres
    // instance before this, the main dashboard, could even start
    // rendering. See the identical fix in getEnrolledCourses above.
    const enrolledCourseIdsForProgress = enrolledCourses.map((c) => c.id);
    const totalLessonsByCourse = {};
    const completedLessonsByCourse = {};
    if (enrolledCourseIdsForProgress.length > 0) {
      const totalLessonsByCourseRes = await pool.query(
        `SELECT m.course_id, COUNT(*) AS total
         FROM lessons l
         JOIN modules m ON l.module_id = m.id
         WHERE m.course_id = ANY($1)
         GROUP BY m.course_id`,
        [enrolledCourseIdsForProgress]
      );
      totalLessonsByCourseRes.rows.forEach((r) => {
        totalLessonsByCourse[r.course_id] = parseInt(r.total) || 1;
      });

      const completedLessonsByCourseRes = await pool.query(
        `SELECT m.course_id, COUNT(DISTINCT ul.lesson_id) AS completed
         FROM user_lesson_progress ul
         JOIN lessons l ON ul.lesson_id = l.id
         JOIN modules m ON l.module_id = m.id
         WHERE ul.user_id = $1 AND m.course_id = ANY($2)
         GROUP BY m.course_id`,
        [studentId, enrolledCourseIdsForProgress]
      );
      completedLessonsByCourseRes.rows.forEach((r) => {
        completedLessonsByCourse[r.course_id] = parseInt(r.completed) || 0;
      });
    }

    for (let course of enrolledCourses) {
      const totalLessons = totalLessonsByCourse[course.id] || 1;
      const completedLessons = completedLessonsByCourse[course.id] || 0;

      course.progress = Math.round((completedLessons / totalLessons) * 100);
      await pool.query(
        `UPDATE course_enrollments
        SET progress = $1
        WHERE user_id = $2 AND course_id = $3`,
        [course.progress, studentId, course.id],
      );

      if (course.progress === 100) {
        const assignmentRes = await pool.query(
          `
    SELECT ma.id
    FROM module_assignments ma
    JOIN modules m ON ma.module_id = m.id
    WHERE m.course_id = $1
    `,
          [course.id],
        );

        const assignmentIds = assignmentRes.rows.map((a) => a.id);

        let canAwardCertificate = false;

        // No assignments in this course
        if (assignmentIds.length === 0) {
          canAwardCertificate = true;
        } else {
          const submittedRes = await pool.query(
            `
      SELECT COUNT(DISTINCT assignment_id) AS count
      FROM assignment_submissions
      WHERE student_id = $1
      AND assignment_id = ANY($2)
      `,
            [studentId, assignmentIds],
          );

          const submittedAssignments = parseInt(
            submittedRes.rows[0].count || 0,
          );

          canAwardCertificate = submittedAssignments === assignmentIds.length;
        }

        if (canAwardCertificate) {
          await issueCertificate({
            userId: studentId,
            courseId: course.id,
            studentName: student.fullname,
            courseTitle: course.title,
          });
        }
      }
    }


    // --- Modules (with unlocked flag)
    const courseIds = enrolledCourses.map((c) => c.id);
    let modulesRes = { rows: [] };
    if (courseIds.length > 0) {
      modulesRes = await pool.query(
        `SELECT m.*,
               EXISTS(
                 SELECT 1 FROM unlocked_modules um
                 WHERE um.student_id = $2 AND um.module_id = m.id
               ) AS unlocked
         FROM modules m
         WHERE course_id = ANY($1)
         ORDER BY m.order_number ASC`,
        [courseIds, studentId]
      );

      // Auto-unlock first module per course
      for (const courseId of courseIds) {
        const unlockedCheck = await pool.query(
          `SELECT 1 FROM unlocked_modules um
           JOIN modules m ON m.id = um.module_id
           WHERE um.student_id = $1 AND m.course_id = $2
           LIMIT 1`,
          [studentId, courseId]
        );

        if (unlockedCheck.rows.length === 0) {
          const firstModuleRes = await pool.query(
            `SELECT id FROM modules
             WHERE course_id = $1
             ORDER BY order_number ASC
             LIMIT 1`,
            [courseId]
          );

          // Instructor Student View is a read-only preview — never write
          // real unlock state under the instructor's own account.
          if (firstModuleRes.rows.length > 0 && !previewMode) {
            const firstModuleId = firstModuleRes.rows[0].id;
            await pool.query(
              `INSERT INTO unlocked_modules (student_id, module_id)
               VALUES ($1,$2)
               ON CONFLICT (student_id,module_id) DO NOTHING`,
              [studentId, firstModuleId]
            );

            const moduleRow = modulesRes.rows.find(
              (m) => m.id === firstModuleId
            );
            if (moduleRow) moduleRow.unlocked = true;
          }
        }
      }
    }

    // --- Lessons (with unlocked flag)
    const moduleIds = modulesRes.rows.map((m) => m.id);
    let lessonCounts = {};
    let moduleLessons = {};

    if (moduleIds.length > 0) {
      const countRes = await pool.query(
        `SELECT module_id, COUNT(*) AS total_lessons
         FROM lessons
         WHERE module_id = ANY($1)
         GROUP BY module_id`,
        [moduleIds]
      );
      countRes.rows.forEach((row) => {
        lessonCounts[row.module_id] = parseInt(row.total_lessons);
      });

      const lessonsRes = await pool.query(
        `SELECT l.*,
                EXISTS(
                  SELECT 1 FROM unlocked_lessons ul
                  WHERE ul.student_id = $2 AND ul.lesson_id = l.id
                ) AS unlocked,
                EXISTS(SELECT 1 FROM quizzes q WHERE q.lesson_id = l.id) AS has_quiz
         FROM lessons l
         WHERE l.module_id = ANY($1)
         ORDER BY l.order_number ASC`,
        [moduleIds, studentId]
      );

      // Student View preview: every module/lesson shows as open, matching
      // the confirmed design (no fake locked-progression simulation) —
      // forcing these flags true in-memory here, before the real
      // auto-unlock loop below runs, also makes that loop's own
      // "nothing unlocked yet" condition naturally false, so it never
      // fires its INSERT under the instructor's account either.
      if (previewMode) {
        modulesRes.rows.forEach((m) => { m.unlocked = true; });
        lessonsRes.rows.forEach((l) => { l.unlocked = true; });
      }

      for (const mod of modulesRes.rows) {
        if (!mod.unlocked) continue;
        const lessonsForModule = lessonsRes.rows.filter(
          (l) => l.module_id === mod.id
        );
        if (
          lessonsForModule.length > 0 &&
          !lessonsForModule.some((l) => l.unlocked)
        ) {
          const firstLesson = lessonsForModule[0];
          firstLesson.unlocked = true;
          await pool.query(
            `INSERT INTO unlocked_lessons (student_id, lesson_id)
             VALUES ($1,$2)
             ON CONFLICT (student_id,lesson_id) DO NOTHING`,
            [studentId, firstLesson.id]
          );
        }
      }

      // Term-end lock flag, per lesson — resolved once per course (not
      // per lesson) and reused across all of that course's lessons.
      const moduleIdToCourseId = {};
      modulesRes.rows.forEach((m) => {
        moduleIdToCourseId[m.id] = m.course_id;
      });
      const termLockedByCourseId = {};
      for (const courseId of new Set(Object.values(moduleIdToCourseId))) {
        termLockedByCourseId[courseId] = await isLockedByEndedTerm(studentId, courseId);
      }
      lessonsRes.rows.forEach((lesson) => {
        lesson.termLocked = !!termLockedByCourseId[moduleIdToCourseId[lesson.module_id]];
      });

      // Classroom-wide release gate, folded into the same `unlocked` flag
      // the sidebar already reads — a classroom student's own progress
      // (computed above) can say a lesson is unlocked, but it isn't
      // actually available until the instructor has also released it
      // (or it's the first lesson of its course, always available).
      // Independent students (classroom === null) are unaffected.
      if (classroom) {
        const lessonIds = lessonsRes.rows.map((l) => l.id);
        const courseIdsForLessons = [...new Set(modulesRes.rows.map((m) => m.course_id))];
        const [firstLessonIds, releasedLessonIds] = await Promise.all([
          classroomPacingService.getFirstLessonIdsForCourses(courseIdsForLessons),
          classroomPacingService.getReleasedLessonIds(classroom.id, lessonIds),
        ]);
        lessonsRes.rows.forEach((lesson) => {
          const releasedToClass = firstLessonIds.has(lesson.id) || releasedLessonIds.has(lesson.id);
          lesson.unlocked = lesson.unlocked && releasedToClass;
        });
      }

      lessonsRes.rows.forEach((lesson) => {
        if (!moduleLessons[lesson.module_id])
          moduleLessons[lesson.module_id] = [];
        moduleLessons[lesson.module_id].push(lesson);
      });
    }

    // --- Assignments (unlocked after last lesson quiz attempted)
    let moduleAssignments = {};

    if (moduleIds.length > 0) {
      const assignmentsRes = await pool.query(
        `SELECT a.*, m.title AS module_title
         FROM module_assignments a
         JOIN modules m ON a.module_id = m.id
         WHERE a.module_id = ANY($1)
         ORDER BY a.id ASC`,
        [moduleIds]
      );

      for (const assign of assignmentsRes.rows) {
        if (!moduleAssignments[assign.module_id])
          moduleAssignments[assign.module_id] = [];

        const lessonsForMod = moduleLessons[assign.module_id] || [];
        const lastLesson = lessonsForMod[lessonsForMod.length - 1];

        if (lastLesson) {
          const quizAttemptRes = await pool.query(
            `SELECT 1
             FROM quiz_submissions qs
             JOIN quizzes q ON q.id = qs.quiz_id
             WHERE qs.student_id = $1 AND q.lesson_id = $2
             LIMIT 1`,
            [studentId, lastLesson.id]
          );
          assign.unlocked = quizAttemptRes.rows.length > 0;
        } else {
          assign.unlocked = false;
        }

        moduleAssignments[assign.module_id].push(assign);
      }
    }

    // --- External projects (work built outside any in-app lab, submitted
    // as a file/GitHub link — see controllers/externalProjectController.js).
    // Deliberately no quiz-gate unlocking here unlike moduleAssignments
    // above — always visible once attached, a simpler v1 scope.
    let moduleExternalProjects = {};
    let lessonExternalProjects = {};
    let courseExternalProjects = {};

    if (moduleIds.length > 0) {
      const epRes = await pool.query(
        `SELECT ep.*,
                CASE WHEN ep.lesson_id IS NOT NULL THEN 'lesson'
                     WHEN ep.module_id IS NOT NULL THEN 'module'
                     ELSE 'course' END AS level
         FROM external_projects ep
         LEFT JOIN lessons l ON l.id = ep.lesson_id
         WHERE (ep.module_id = ANY($1) OR l.module_id = ANY($1)) AND ep.archived_at IS NULL`,
        [moduleIds]
      );
      epRes.rows.forEach((ep) => {
        if (ep.level === "module") {
          (moduleExternalProjects[ep.module_id] = moduleExternalProjects[ep.module_id] || []).push(ep);
        } else if (ep.level === "lesson") {
          (lessonExternalProjects[ep.lesson_id] = lessonExternalProjects[ep.lesson_id] || []).push(ep);
        }
      });
    }

    // --- AUTO UNLOCK NEXT MODULE LOGIC
    for (const mod of modulesRes.rows) {
      if (!mod.unlocked) continue;

      const lessonsForModule = moduleLessons[mod.id] || [];
      if (lessonsForModule.length === 0) continue;

      const lastLesson = lessonsForModule[lessonsForModule.length - 1];

      // 1️⃣ All lessons completed?
      const completedRes = await pool.query(
        `SELECT COUNT(*) FROM user_lesson_progress ul
        JOIN lessons l ON l.id = ul.lesson_id
        WHERE ul.user_id = $1 AND l.module_id = $2`,
        [studentId, mod.id]
      );

      const completedLessons = parseInt(completedRes.rows[0].count);
      if (completedLessons !== lessonsForModule.length) continue;

      // 2️⃣ Last lesson quiz must be attempted (if quiz exists)
      const quizAttemptRes = await pool.query(
        `SELECT 1
        FROM quizzes q
        LEFT JOIN quiz_submissions qs ON qs.quiz_id = q.id
        WHERE q.lesson_id = $1 AND qs.student_id = $2
        LIMIT 1`,
        [lastLesson.id, studentId]
      );

      const quizAttempted = quizAttemptRes.rows.length > 0;
      if (!quizAttempted) continue; // ⛔ BLOCK HERE if quiz not done

      // 3️⃣ Assignment logic (unchanged behavior)
      const assignmentRes = await pool.query(
        `SELECT id FROM module_assignments WHERE module_id = $1 LIMIT 1`,
        [mod.id]
      );

      let moduleCompleted = false;

      if (assignmentRes.rows.length === 0) {
        // ✅ No assignment → quiz already verified above
        moduleCompleted = true;
      } else {
        const submissionRes = await pool.query(
          `SELECT 1 FROM assignment_submissions
          WHERE student_id = $1 AND assignment_id = $2
          LIMIT 1`,
          [studentId, assignmentRes.rows[0].id]
        );

        moduleCompleted = submissionRes.rows.length > 0;
      }

      if (!moduleCompleted) continue;


        
      // 4️⃣ Unlock next module
      const nextModuleRes = await pool.query(
        `SELECT id FROM modules
        WHERE course_id = $1 AND order_number > $2
        ORDER BY order_number ASC
        LIMIT 1`,
        [mod.course_id, mod.order_number]
      );

      if (nextModuleRes.rows.length > 0) {
        const nextModuleId = nextModuleRes.rows[0].id;

        await pool.query(
          `INSERT INTO unlocked_modules (student_id, module_id)
          VALUES ($1,$2)
          ON CONFLICT (student_id,module_id) DO NOTHING`,
          [studentId, nextModuleId]
        );

        const nextModule = modulesRes.rows.find(m => m.id === nextModuleId);
        if (nextModule) nextModule.unlocked = true;
      }
    }


    // --- Group by pathway & course
    let pathwayCourses = {};
    let courseModules = {};

    for (const course of enrolledCourses) {
      if (!pathwayCourses[course.pathway_name]) {
        pathwayCourses[course.pathway_name] = [];
      }
      pathwayCourses[course.pathway_name].push(course);
    }
    for (const mod of modulesRes.rows) {
      if (!courseModules[mod.course_id]) {
        courseModules[mod.course_id] = [];
      }
      courseModules[mod.course_id].push(mod);
    }

    // --- Fetch project submissions for this student (keyed by project.id)
    let courseProjects = {}; // store projects per course
    let projectSubmissions = {}; // keyed by project.id

    if (enrolledCourses.length > 0) {
      const courseIds = enrolledCourses.map((c) => c.id);

      // Fetch projects for courses
      const projectsRes = await pool.query(
        `SELECT cp.id, cp.course_id, cp.title, cp.description, cp.resource_url
     FROM course_projects cp
     WHERE cp.course_id = ANY($1)
     ORDER BY cp.id ASC`,
        [courseIds]
      );

      // Group projects by course_id
      projectsRes.rows.forEach((project) => {
        if (!courseProjects[project.course_id]) {
          courseProjects[project.course_id] = [];
        }
        courseProjects[project.course_id].push(project);
      });

      // Fetch submissions for this student
      const submissionsRes = await pool.query(
        `SELECT ps.id AS project_id, ps.course_id, ps.file_url, ps.notes, ps.submitted_at
        FROM project_submissions ps
        WHERE ps.student_id = $1 AND ps.course_id = ANY($2)`,
        [studentId, courseIds]
      );

      // Key submissions by project.id
      submissionsRes.rows.forEach((sub) => {
        projectSubmissions[sub.project_id] = sub;
      });

      // External projects attached directly to one of the student's
      // courses (as opposed to a specific module/lesson within it —
      // grouped separately above).
      const courseEpRes = await pool.query(
        `SELECT * FROM external_projects WHERE course_id = ANY($1) AND archived_at IS NULL`,
        [courseIds]
      );
      courseEpRes.rows.forEach((ep) => {
        (courseExternalProjects[ep.course_id] = courseExternalProjects[ep.course_id] || []).push(ep);
      });
    }

    // --- Stats
    const completedCoursesRes = await pool.query(
      `SELECT COUNT(*) FROM course_enrollments 
       WHERE user_id = $1 AND progress = 100`,
      [studentId]
    );
    const completedCourses = parseInt(completedCoursesRes.rows[0].count);

    const completedProjectsRes = await pool.query(
      `SELECT COUNT(*) FROM course_projects
       WHERE course_id IN (
         SELECT course_id FROM course_enrollments WHERE user_id = $1
       )`,
      [studentId]
    );
    const completedProjects = parseInt(completedProjectsRes.rows[0].count);

    const badgesRes = await pool.query(
      `SELECT 
      ub.*,
      m.title AS module_title,
      c.title AS course_title
   FROM user_badges ub
   JOIN modules m ON ub.module_id = m.id
   JOIN courses c ON m.course_id = c.id
   WHERE ub.user_id = $1
   ORDER BY ub.awarded_at DESC`,
      [studentId],
    );


    const certificatesRes = await pool.query(
      `SELECT c.id AS course_id, c.title AS course_title, uc.issued_at, uc.certificate_url
       FROM user_certificates uc
       JOIN courses c ON uc.course_id = c.id
       WHERE uc.user_id = $1`,
      [studentId]
    );
    const certificates = certificatesRes.rows;

    const xpHistoryRes = await pool.query(
      `SELECT * FROM xp_history 
       WHERE user_id = $1 
       ORDER BY earned_at DESC 
       LIMIT 10`,
      [studentId]
    );
    const xpHistory = xpHistoryRes.rows;

    const xpTotalRes = await pool.query(
      `SELECT COALESCE(SUM(xp), 0) AS total 
       FROM xp_history 
       WHERE user_id = $1`,
      [studentId]
    );
    const totalXP = xpTotalRes.rows[0].total;


    const range = req.query.range || "week";

    let labels = [];
    let data = [];

    if (range === "day") {
      // 🔹 TODAY (hourly breakdown)
      const result = await pool.query(
        `SELECT EXTRACT(HOUR FROM completed_at) AS hour, COUNT(*) AS count
     FROM user_lesson_progress
     WHERE user_id = $1
       AND completed_at >= CURRENT_DATE
     GROUP BY hour
     ORDER BY hour`,
        [studentId],
      );

      const map = {};
      result.rows.forEach((r) => (map[r.hour] = parseInt(r.count)));

      labels = Array.from({ length: 24 }, (_, i) => `${i}:00`);
      data = labels.map((_, i) => map[i] || 0);
    } else if (range === "week") {
      // 🔹 LAST 7 DAYS (Sun–Sat)
      const result = await pool.query(
        `SELECT EXTRACT(DOW FROM completed_at) AS day, COUNT(*) AS count
     FROM user_lesson_progress
     WHERE user_id = $1
       AND completed_at >= NOW() - INTERVAL '6 days'
     GROUP BY day
     ORDER BY day`,
        [studentId],
      );

      const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      const map = {};
      result.rows.forEach((r) => (map[r.day] = parseInt(r.count)));

      labels = days;
      data = days.map((_, i) => map[i] || 0);
    } else if (range === "month") {
      // 🔹 THIS MONTH (1–31)
      const result = await pool.query(
        `SELECT EXTRACT(DAY FROM completed_at) AS day, COUNT(*) AS count
     FROM user_lesson_progress
     WHERE user_id = $1
       AND completed_at >= DATE_TRUNC('month', CURRENT_DATE)
     GROUP BY day
     ORDER BY day`,
        [studentId],
      );

      const today = new Date().getDate();
      const map = {};
      result.rows.forEach((r) => (map[r.day] = parseInt(r.count)));

      labels = Array.from({ length: today }, (_, i) => `${i + 1}`);
      data = labels.map((_, i) => map[i + 1] || 0);
    } else if (range === "last_month") {
      // 🔹 LAST MONTH
      const result = await pool.query(
        `SELECT EXTRACT(DAY FROM completed_at) AS day, COUNT(*) AS count
     FROM user_lesson_progress
     WHERE user_id = $1
       AND completed_at >= DATE_TRUNC('month', CURRENT_DATE - INTERVAL '1 month')
       AND completed_at < DATE_TRUNC('month', CURRENT_DATE)
     GROUP BY day
     ORDER BY day`,
        [studentId],
      );

      const map = {};
      result.rows.forEach((r) => (map[r.day] = parseInt(r.count)));

      labels = Array.from({ length: 31 }, (_, i) => `${i + 1}`);
      data = labels.map((_, i) => map[i + 1] || 0);
    } else if (range === "last_2_months") {
      // 🔹 LAST 2 MONTHS (grouped by week)
      const result = await pool.query(
        `SELECT DATE_TRUNC('week', completed_at) AS week, COUNT(*) AS count
     FROM user_lesson_progress
     WHERE user_id = $1
       AND completed_at >= CURRENT_DATE - INTERVAL '2 months'
     GROUP BY week
     ORDER BY week`,
        [studentId],
      );

      labels = result.rows.map(
        (r) => new Date(r.week).toISOString().split("T")[0],
      );

      data = result.rows.map((r) => parseInt(r.count));
    }  else if (range === "custom" && req.query.start && req.query.end) {
      // 🔹 CUSTOM RANGE
      const result = await pool.query(
        `SELECT DATE(completed_at) AS date, COUNT(*) AS count
     FROM user_lesson_progress
     WHERE user_id = $1
       AND completed_at >= $2 AND completed_at < $3::date + INTERVAL '1 day'
     GROUP BY date
     ORDER BY date`,
        [studentId, req.query.start, req.query.end],
      );

      const map = {};
      result.rows.forEach((r) => {
        const d = new Date(r.date).toISOString().split("T")[0];
        map[d] = parseInt(r.count);
      });

      // Generate full date range
      const start = new Date(req.query.start);
      const end = new Date(req.query.end);

      let current = new Date(start);
      while (current <= end) {
        const d = current.toISOString().split("T")[0];
        labels.push(d);
        data.push(map[d] || 0);
        current.setDate(current.getDate() + 1);
      }
    }

    // const engagementData = {
    //   labels: engagementRes.rows.map((r) => r.day.trim()),
    //   data: engagementRes.rows.map((r) => parseInt(r.count)),
    // };

    const engagementData = { labels, data };

    let moduleInfo = null;
    let lessons = [];
    let selectedLesson = null;
    // Populated when courseId is given without a specific moduleId — a
    // grid of that course's modules (name/progress/lock state), the
    // landing page every course card links to. Clicking a card's "View
    // Lessons" then supplies moduleId, switching to the focused
    // single-module view below.
    let moduleGridCourseId = null;
    let moduleGridCourseTitle = null;
    let moduleGridModules = null;
    // The next module in this course, if any AND already unlocked —
    // powers the "Next Module" link at the bottom of the focused view.
    // Deliberately only set when unlocked: linking to it regardless
    // would let a student route around the module-unlock gate just by
    // following the link.
    let nextModuleId = null;

    if (req.query.section === "module") {

      // Local variable, NOT a mutation of req.query — Express 5's
      // req.query is a getter that re-parses the URL fresh on every
      // access, so `req.query.moduleId = X` would silently do nothing
      // (the write is discarded, the very next read still reflects the
      // raw URL) if this tried to mutate it the way an earlier version
      // of this code did.
      const moduleId = req.query.moduleId;
      const courseId = req.query.courseId;

      if (moduleId) {
        // Focused view: exactly one module's lessons/assignments.
        const moduleRes = await pool.query(
          `SELECT * FROM modules WHERE id = $1 LIMIT 1`,
          [moduleId]
        );
        moduleInfo = moduleRes.rows[0] || null;

        if (moduleInfo) {
          courseModules = { [moduleInfo.course_id]: [moduleInfo] };

          const lessonsRes2 = await pool.query(
            `SELECT l.*,
                    EXISTS(
                      SELECT 1 FROM unlocked_lessons ul
                      WHERE ul.student_id = $2 AND ul.lesson_id = l.id
                    ) AS unlocked,
                    EXISTS(SELECT 1 FROM quizzes q WHERE q.lesson_id = l.id) AS has_quiz,
                    EXISTS(SELECT 1 FROM lesson_labs ll WHERE ll.lesson_id = l.id) AS has_lab
            FROM lessons l
            WHERE module_id = $1
            ORDER BY l.order_number ASC`,
            [moduleInfo.id, studentId]
          );

          const courseTermLocked = await isLockedByEndedTerm(studentId, moduleInfo.course_id);
          lessonsRes2.rows.forEach((lsn) => {
            lsn.termLocked = courseTermLocked;
          });

          // Same classroom-wide release gate as the main dashboard lesson
          // list above — folded into `unlocked` here too, since this
          // focused single-module view has its own separate query.
          // Skipped entirely in Student View preview — every lesson shows
          // open, per the confirmed design (this is a SEPARATE query path
          // from the main dashboard's lesson list above, so it needs its
          // own force-unlock rather than inheriting that one's).
          if (classroom && !previewMode) {
            const lessonIds2 = lessonsRes2.rows.map((l) => l.id);
            const [firstLessonIds2, releasedLessonIds2] = await Promise.all([
              classroomPacingService.getFirstLessonIdsForCourses([moduleInfo.course_id]),
              classroomPacingService.getReleasedLessonIds(classroom.id, lessonIds2),
            ]);
            lessonsRes2.rows.forEach((lsn) => {
              const releasedToClass = firstLessonIds2.has(lsn.id) || releasedLessonIds2.has(lsn.id);
              lsn.unlocked = lsn.unlocked && releasedToClass;
            });
          } else if (previewMode) {
            lessonsRes2.rows.forEach((lsn) => { lsn.unlocked = true; });
          }

          moduleLessons = { [moduleInfo.id]: lessonsRes2.rows };

          const nextModRes = await pool.query(
            `SELECT m.id
             FROM modules m
             WHERE m.course_id = $1
               AND m.order_number > $2
               AND EXISTS(
                 SELECT 1 FROM unlocked_modules um
                 WHERE um.student_id = $3 AND um.module_id = m.id
               )
             ORDER BY m.order_number ASC
             LIMIT 1`,
            [moduleInfo.course_id, moduleInfo.order_number, studentId]
          );
          nextModuleId = nextModRes.rows[0]?.id || null;
        }
      } else if (courseId) {
        // Module grid: every module in this course, with per-module
        // progress and lock state, so the student picks which one to
        // open rather than always landing on the first.
        const modsRes = await pool.query(
          `SELECT m.*,
                  EXISTS(
                    SELECT 1 FROM unlocked_modules um
                    WHERE um.student_id = $2 AND um.module_id = m.id
                  ) AS unlocked
           FROM modules m
           WHERE m.course_id = $1
           ORDER BY m.order_number ASC`,
          [courseId, studentId]
        );

        if (modsRes.rows.length) {
          const moduleIds = modsRes.rows.map((m) => m.id);
          const progressRes = await pool.query(
            `SELECT l.module_id,
                    COUNT(DISTINCT l.id) AS total_lessons,
                    COUNT(DISTINCT ulp.lesson_id) AS completed_lessons
             FROM lessons l
             LEFT JOIN user_lesson_progress ulp ON ulp.lesson_id = l.id AND ulp.user_id = $2
             WHERE l.module_id = ANY($1)
             GROUP BY l.module_id`,
            [moduleIds, studentId]
          );
          const progressByModule = {};
          progressRes.rows.forEach((r) => {
            const total = Number(r.total_lessons);
            const completed = Number(r.completed_lessons);
            progressByModule[r.module_id] = total > 0 ? Math.round((completed / total) * 100) : 0;
          });

          const courseRes = await pool.query("SELECT title FROM courses WHERE id = $1", [courseId]);

          moduleGridCourseId = courseId;
          moduleGridCourseTitle = courseRes.rows[0]?.title || "";
          moduleGridModules = modsRes.rows.map((m) => ({
            ...m,
            // Every module shows as open in Student View preview — see
            // the same force-unlock note on the main dashboard lesson
            // list above.
            unlocked: previewMode ? true : m.unlocked,
            progress: progressByModule[m.id] || 0,
          }));
        }
      }
    }

    // Reuses the exact same analytics the school-admin/platform-admin
    // dashboards already show for a classroom — students just get a
    // read-only view scoped to their own classroom's current term, with
    // their own row picked out. Only meaningful for school-linked
    // students; individual/self-paced students have no classroom to
    // rank within.
    let leaderboardData = null;
    if (req.query.section === "leaderboard" && isSchoolLinked && school && classroom) {
      leaderboardData = await computeClassroomTermAnalytics(school.id, classroom.id, null);
    }

    // Pathway filter (same)
    if (req.query.pathway && pathwayCourses[req.query.pathway]) {
      pathwayCourses = {
        [req.query.pathway]: pathwayCourses[req.query.pathway],
      };
      const allowedCourseIds = pathwayCourses[req.query.pathway].map(
        (c) => c.id
      );
      courseModules = Object.fromEntries(
        Object.entries(courseModules).filter(([courseId]) =>
          allowedCourseIds.includes(parseInt(courseId))
        )
      );
    }

    // --- Parents
    const { rows: parents } = await pool.query(
      `SELECT u.id, u.fullname, u.email
       FROM users2 u
       JOIN parent_children pc ON u.id = pc.parent_id
       WHERE pc.child_id = $1 AND u.role = 'parent'`,
      [studentId]
    );

    // --- Fetch projects for each enrolled course
    if (enrolledCourses.length > 0) {
      const courseIds = enrolledCourses.map((c) => c.id);

      const projectsRes = await pool.query(
        `SELECT cp.id, cp.course_id, cp.title, cp.description, cp.resource_url
      FROM course_projects cp
      WHERE cp.course_id = ANY($1)
      ORDER BY cp.id ASC`,
        [courseIds]
      );

      // Group projects by course_id
      projectsRes.rows.forEach((project) => {
        if (!courseProjects[project.course_id]) {
          courseProjects[project.course_id] = [];
        }
        courseProjects[project.course_id].push(project);
      });

      // Example: courseCompleted is true if completedCourses > 0
    }
    const courseCompleted = completedCourses > 0;
    let courseFinalUnlocked = {}; // key = course.id, value = true/false

    for (const course of enrolledCourses) {
      const modulesForCourse = modulesRes.rows.filter(
        (m) => m.course_id === course.id
      );
      let allModulesCompleted = true;

      for (const mod of modulesForCourse) {
        const lessonsForModule = moduleLessons[mod.id] || [];

        // Check if all lessons in module are completed
        const allLessonsCompleted = lessonsForModule.every((l) => {
          // Completed if student finished lesson or submitted quiz
          // Adjust based on your user_lesson_progress and quiz_submissions logic
          return l.unlocked && l.completed_at;
        });

        if (!allLessonsCompleted) {
          allModulesCompleted = false;
          break;
        }
      }

      courseFinalUnlocked[course.id] = allModulesCompleted;
    }

    const pendingAssignmentsRes = await pool.query(
      `
  SELECT COUNT(*) AS count
  FROM unlocked_assignments ua
  LEFT JOIN assignment_submissions s
    ON s.assignment_id = ua.assignment_id
   AND s.student_id = ua.student_id
  WHERE ua.student_id = $1
    AND s.id IS NULL
`,
      [studentId],
    );

    const pendingAssignmentCount =
      parseInt(pendingAssignmentsRes.rows[0].count) || 0;

    // Per-course/module progress breakdown — only computed when the
    // "My Progress" section is actually being viewed, since it's several
    // extra queries not needed on any other dashboard view.
    let progressDetail = null;
    if (req.query.section === "progress") {
      progressDetail = await getStudentProgressDetail(studentId);
    }

    let skillTreeData = null;
    if (req.query.section === "skill-tree") {
      skillTreeData = await getStudentSkillTreeData(studentId);
    }

    let portfolioData = null;
    if (req.query.section === "portfolio") {
      portfolioData = await portfolioService.getPortfolioData(studentId, { courseId: req.query.courseId });
    }

    // --- Render
    res.render("student/dashboard", {
      student,
      profilePic,
      isLoggedIn: !!req.session.user,
      users: req.session.user,
      info,
      walletBalance,
      levelInfo,
      streak,
      leaderboardData,
      role,
      school,
      classroom,
      teacher,
      classmates,
      teachers,
      instructors,
      subscribed: req.query.subscribed,
      enrolledCourses,
      isIndependentStudent,
      pastCourses,
      lockedTerms,
      pathwayCourses,
      courseModules,
      moduleLessons,
      moduleAssignments,
      moduleExternalProjects,
      lessonExternalProjects,
      courseExternalProjects,
      lessonCounts,
      completedCourses,
      completedProjects,
      certificates,
      certificatesCount: certificates.length,
      badges: badgesRes.rows,
      totalXP,
      xpHistory,
      engagementData,
      selectedPathway: req.query.pathway || null,
      section: req.query.section || null,
      portfolioData,
      moduleInfo,
      moduleGridCourseId,
      moduleGridCourseTitle,
      moduleGridModules,
      nextModuleId,
      lessons: [],
      selectedLesson: null,
      parentRequests,
      parents,
      parentEmailPrompt,
      projectSubmissions,
      courseProjects,
      courseCompleted,
      courseFinalUnlocked,
      query: req.query,
      pendingAssignmentCount,
      announcements,
      progressDetail,
      skillTreeData,
      streakBonusCoins,
      equippedFrameStyle,
      avatarFrames: AVATAR_FRAMES,
      equippedBannerStyle,
      equippedTitleTag,
      previewMode,
    });
  } catch (err) {
    console.error("Dashboard Error:", err.message);
    res.status(500).send("Server Error");
  }
};

// Same access check as getStudentProgressDetail's course query — a course
// counts as the student's own if they're directly enrolled OR it's linked
// to their (current or past) classroom. Reused by all three "My Progress"
// PDF downloads below so a student can't download another student's report
// by guessing an id in the URL.
async function studentOwnsCourse(studentId, courseId) {
  const r = await pool.query(
    `SELECT 1
     FROM courses c
     LEFT JOIN course_enrollments e ON e.course_id = c.id AND e.user_id = $1
     LEFT JOIN classroom_courses cc ON cc.course_id = c.id
     LEFT JOIN user_school us ON us.classroom_id = cc.classroom_id AND us.user_id = $1
     WHERE c.id = $2 AND (e.user_id IS NOT NULL OR us.user_id IS NOT NULL)
     LIMIT 1`,
    [studentId, courseId]
  );
  return r.rows.length > 0;
}

// GET /student/quizzes/:id/report/download — the student's own quiz result as PDF.
exports.downloadMyQuizReport = async (req, res) => {
  try {
    const studentId = req.session.user.id;
    const { id } = req.params;

    const subRes = await pool.query(
      `SELECT qs.score, qs.passed, qs.created_at, qs.review_data,
              q.title AS quiz_title, l.title AS lesson_title,
              m.title AS module_title, c.title AS course_title
       FROM quiz_submissions qs
       JOIN quizzes q ON qs.quiz_id = q.id
       JOIN lessons l ON q.lesson_id = l.id
       JOIN modules m ON l.module_id = m.id
       JOIN courses c ON m.course_id = c.id
       WHERE qs.id = $1 AND qs.student_id = $2`,
      [id, studentId]
    );
    if (!subRes.rows.length) return res.status(404).send("Quiz result not found");
    const sub = subRes.rows[0];

    let reviewData = [];
    try {
      reviewData = typeof sub.review_data === "string" ? JSON.parse(sub.review_data) : (sub.review_data || []);
    } catch (e) {
      reviewData = [];
    }

    const [studentRes, infoRes] = await Promise.all([
      pool.query(`SELECT fullname, email FROM users2 WHERE id = $1`, [studentId]),
      pool.query(`SELECT * FROM company_info ORDER BY id DESC LIMIT 1`),
    ]);
    const student = studentRes.rows[0];

    const html = renderQuizReportHtml({
      info: infoRes.rows[0] || {},
      student,
      courseTitle: sub.course_title,
      moduleTitle: sub.module_title,
      lessonTitle: sub.lesson_title,
      quizTitle: sub.quiz_title,
      score: sub.score,
      passed: sub.passed,
      takenAt: sub.created_at,
      reviewData,
    });

    const pdf = await generatePdf(html);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename=${student.fullname.replace(/\s+/g, "_")}_${sub.lesson_title.replace(/\s+/g, "_")}_Quiz_Report.pdf`
    );
    res.setHeader("Content-Type", "application/pdf");
    res.send(pdf);
  } catch (err) {
    console.error("Download my quiz report error:", err.message);
    res.status(500).send("Error generating quiz report");
  }
};

// GET /student/modules/:id/report/download — a module's lessons/quiz/assignment report as PDF.
exports.downloadMyModuleReport = async (req, res) => {
  try {
    const studentId = req.session.user.id;
    const { id } = req.params;

    const moduleRes = await pool.query(
      `SELECT m.id, m.title, c.id AS course_id, c.title AS course_title
       FROM modules m
       JOIN courses c ON m.course_id = c.id
       WHERE m.id = $1`,
      [id]
    );
    if (!moduleRes.rows.length) return res.status(404).send("Module not found");
    const module = moduleRes.rows[0];

    if (!(await studentOwnsCourse(studentId, module.course_id))) {
      return res.status(404).send("Module not found");
    }

    const [lessonsRes, quizzesRes, assignmentsRes, badgesRes, studentRes, infoRes] = await Promise.all([
      pool.query(
        `SELECT l.id, l.title, ulp.completed_at
         FROM lessons l
         LEFT JOIN user_lesson_progress ulp ON ulp.lesson_id = l.id AND ulp.user_id = $1
         WHERE l.module_id = $2
         ORDER BY l.order_number ASC`,
        [studentId, id]
      ),
      pool.query(
        `SELECT q.title AS quiz_title, l.title AS lesson_title, qs.score
         FROM quizzes q
         JOIN lessons l ON q.lesson_id = l.id
         LEFT JOIN quiz_submissions qs ON qs.quiz_id = q.id AND qs.student_id = $1
         WHERE l.module_id = $2
         ORDER BY q.id`,
        [studentId, id]
      ),
      pool.query(
        `SELECT ma.title, s.total
         FROM module_assignments ma
         LEFT JOIN assignment_submissions s ON s.assignment_id = ma.id AND s.student_id = $1
         WHERE ma.module_id = $2
         ORDER BY ma.id`,
        [studentId, id]
      ),
      pool.query(
        `SELECT badge_name, badge_image, awarded_at FROM user_badges WHERE user_id = $1 AND module_id = $2 ORDER BY awarded_at`,
        [studentId, id]
      ),
      pool.query(`SELECT fullname, email FROM users2 WHERE id = $1`, [studentId]),
      pool.query(`SELECT * FROM company_info ORDER BY id DESC LIMIT 1`),
    ]);
    const student = studentRes.rows[0];

    const html = renderModuleReportHtml({
      info: infoRes.rows[0] || {},
      student,
      courseTitle: module.course_title,
      moduleTitle: module.title,
      lessons: lessonsRes.rows,
      quizzes: quizzesRes.rows,
      assignments: assignmentsRes.rows,
      badges: badgesRes.rows,
    });

    const pdf = await generatePdf(html);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename=${student.fullname.replace(/\s+/g, "_")}_${module.title.replace(/\s+/g, "_")}_Module_Report.pdf`
    );
    res.setHeader("Content-Type", "application/pdf");
    res.send(pdf);
  } catch (err) {
    console.error("Download my module report error:", err.message);
    res.status(500).send("Error generating module report");
  }
};

// GET /student/courses/:id/report/download — a whole course's progress report as PDF.
exports.downloadMyCourseReport = async (req, res) => {
  try {
    const studentId = req.session.user.id;
    const { id } = req.params;

    if (!(await studentOwnsCourse(studentId, id))) {
      return res.status(404).send("Course not found");
    }

    const courseRes = await pool.query(`SELECT id, title FROM courses WHERE id = $1`, [id]);
    if (!courseRes.rows.length) return res.status(404).send("Course not found");
    const course = courseRes.rows[0];

    const modulesRes = await pool.query(`SELECT id, title FROM modules WHERE course_id = $1 ORDER BY id`, [id]);
    const moduleIds = modulesRes.rows.map((m) => m.id);

    const [lessonsRes, quizzesRes, assignmentsRes, badgesRes, studentRes, infoRes] = await Promise.all([
      moduleIds.length
        ? pool.query(
            `SELECT l.id, l.title, l.module_id, ulp.completed_at
             FROM lessons l
             LEFT JOIN user_lesson_progress ulp ON ulp.lesson_id = l.id AND ulp.user_id = $1
             WHERE l.module_id = ANY($2)
             ORDER BY l.order_number ASC`,
            [studentId, moduleIds]
          )
        : { rows: [] },
      moduleIds.length
        ? pool.query(
            `SELECT q.title AS quiz_title, l.module_id, qs.score
             FROM quizzes q
             JOIN lessons l ON q.lesson_id = l.id
             LEFT JOIN quiz_submissions qs ON qs.quiz_id = q.id AND qs.student_id = $1
             WHERE l.module_id = ANY($2)
             ORDER BY q.id`,
            [studentId, moduleIds]
          )
        : { rows: [] },
      moduleIds.length
        ? pool.query(
            `SELECT ma.title, ma.module_id, s.total
             FROM module_assignments ma
             LEFT JOIN assignment_submissions s ON s.assignment_id = ma.id AND s.student_id = $1
             WHERE ma.module_id = ANY($2)
             ORDER BY ma.id`,
            [studentId, moduleIds]
          )
        : { rows: [] },
      pool.query(
        `SELECT ub.badge_name, ub.badge_image, ub.awarded_at, ub.module_id, m.title AS module_title
         FROM user_badges ub
         JOIN modules m ON ub.module_id = m.id
         WHERE ub.user_id = $1 AND m.course_id = $2
         ORDER BY ub.awarded_at`,
        [studentId, id]
      ),
      pool.query(`SELECT fullname, email FROM users2 WHERE id = $1`, [studentId]),
      pool.query(`SELECT * FROM company_info ORDER BY id DESC LIMIT 1`),
    ]);
    const student = studentRes.rows[0];

    const certRes = await pool.query(
      `SELECT certificate_url, issued_at FROM user_certificates WHERE user_id = $1 AND course_id = $2 LIMIT 1`,
      [studentId, id]
    );
    const certificate = certRes.rows[0] || null;

    const html = renderCourseReportHtml({
      info: infoRes.rows[0] || {},
      student,
      courseTitle: course.title,
      certificate,
      modules: modulesRes.rows.map((m) => ({
        title: m.title,
        lessons: lessonsRes.rows.filter((l) => l.module_id === m.id),
        quizzes: quizzesRes.rows.filter((q) => q.module_id === m.id),
        assignments: assignmentsRes.rows.filter((a) => a.module_id === m.id),
        badges: badgesRes.rows.filter((b) => b.module_id === m.id),
      })),
      badges: badgesRes.rows,
    });

    const pdf = await generatePdf(html);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename=${student.fullname.replace(/\s+/g, "_")}_${course.title.replace(/\s+/g, "_")}_Course_Report.pdf`
    );
    res.setHeader("Content-Type", "application/pdf");
    res.send(pdf);
  } catch (err) {
    console.error("Download my course report error:", err.message);
    res.status(500).send("Error generating course report");
  }
};

// Read-only review of a course from a classroom the student used to be
// in (not their live classroom anymore) — separate, lightweight page
// rather than the full interactive module viewer, since that viewer's
// data (courseModules/moduleLessons) is built only from the student's
// CURRENT classroom's courses. Completed lessons stay viewable; anything
// not completed shows locked (server-side enforcement lives in
// completeLesson/submitLessonQuiz, not just this page).
exports.viewPastCourse = async (req, res) => {
  const studentId = req.session.user.id;
  const courseId = parseInt(req.params.courseId, 10);

  try {
    const { pastCourseIds } = await getStudentCourseAccess(studentId);
    if (!Number.isInteger(courseId) || !pastCourseIds.has(courseId)) {
      return res.redirect("/student/dashboard?section=progress");
    }

    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const info = infoResult.rows[0] || {};

    const courseRes = await pool.query("SELECT * FROM courses WHERE id = $1", [courseId]);
    const course = courseRes.rows[0];
    if (!course) return res.status(404).send("Course not found");

    const modulesRes = await pool.query(
      "SELECT * FROM modules WHERE course_id = $1 ORDER BY id ASC",
      [courseId]
    );
    const moduleIds = modulesRes.rows.map((m) => m.id);

    let lessonsByModule = {};
    if (moduleIds.length) {
      const lessonsRes = await pool.query(
        `SELECT l.id, l.title, l.module_id, l.order_number,
                (ulp.lesson_id IS NOT NULL) AS completed
         FROM lessons l
         LEFT JOIN user_lesson_progress ulp ON ulp.lesson_id = l.id AND ulp.user_id = $2
         WHERE l.module_id = ANY($1)
         ORDER BY l.order_number ASC`,
        [moduleIds, studentId]
      );
      lessonsRes.rows.forEach((l) => {
        if (!lessonsByModule[l.module_id]) lessonsByModule[l.module_id] = [];
        lessonsByModule[l.module_id].push(l);
      });
    }

    res.render("student/pastCourseReview", {
      info,
      users: req.session.user,
      course,
      modules: modulesRes.rows,
      lessonsByModule,
    });
  } catch (err) {
    console.error("Error loading past course review:", err.message);
    res.status(500).send("Server error");
  }
};

exports.getEnrolledCourses = async (req, res) => {
  const studentId = req.user.id;

  try {
    // Company Info
    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const info = infoResult.rows[0] || {};
    const isLoggedIn = !!req.session.user;
    const profilePic = req.session.user
      ? req.session.user.profile_picture
      : null;

    // Student, enrolled courses, badges, xp
    const [studentRes, enrolledCoursesRes, badgesRes, xpHistoryRes] =
      await Promise.all([
        pool.query("SELECT * FROM users2 WHERE id = $1", [studentId]),
        pool.query(
          // LEFT JOIN — same reason as getDashboard's equivalent query:
          // career_pathway_id is nullable, and an INNER JOIN here silently
          // dropped any enrolled course with no pathway from "My Courses".
          `
          SELECT c.*, p.title AS pathway_name, e.progress
          FROM course_enrollments e
          JOIN courses c ON c.id = e.course_id
          LEFT JOIN career_pathways p ON c.career_pathway_id = p.id
          WHERE e.user_id = $1 AND c.archived_at IS NULL
          ORDER BY p.title, c.title
          `,
          [studentId]
        ),
        pool.query(`SELECT * FROM user_badges WHERE user_id = $1`, [studentId]),
        pool.query(
          `SELECT * FROM xp_history WHERE user_id = $1 ORDER BY earned_at DESC LIMIT 10`,
          [studentId]
        ),
      ]);

    // student/dashboard.ejs's sidebar renders unconditionally on every
    // section, so it needs these regardless of which section this
    // request is for (announcements, level/streak, equipped cosmetics) —
    // same computations getDashboard already does for the same template.
    const student = studentRes.rows[0];
    const announcements = await getAnnouncements("dashboard");
    const levelInfo = getLevelForXp(student.xp);
    const streak = await getStudentStreak(studentId);
    const equippedFrame = student.equipped_avatar_frame ? getFrameByKey(student.equipped_avatar_frame) : null;
    const equippedFrameStyle = equippedFrame ? equippedFrame.style + " border-radius:50%;" : "";
    const equippedBanner = student.equipped_profile_banner
      ? getEquippableByKey("profile_banner", student.equipped_profile_banner)
      : null;
    const equippedBannerStyle = equippedBanner ? equippedBanner.style : "";
    const equippedTitleTag = student.equipped_title_tag
      ? getEquippableByKey("title_tag", student.equipped_title_tag)
      : null;
    // This route only ever lists independent (course_enrollments-based)
    // enrollments, not classroom ones — school/classroom/teacher stay
    // null here the same way they would for a role that isn't "student"
    // in getDashboard; the sidebar already renders fine with them unset.
    const role = req.session.user.role;
    const school = null;
    const classroom = null;
    const teacher = null;

    const pendingAssignmentsRes = await pool.query(
      `SELECT COUNT(*) AS count
       FROM unlocked_assignments ua
       LEFT JOIN assignment_submissions s
         ON s.assignment_id = ua.assignment_id
        AND s.student_id = ua.student_id
       WHERE ua.student_id = $1
         AND s.id IS NULL`,
      [studentId]
    );
    const pendingAssignmentCount = parseInt(pendingAssignmentsRes.rows[0].count) || 0;

    const courses = enrolledCoursesRes.rows;
    const courseIds = courses.map((c) => c.id);

    // The badge/certificate/project modals on this template (opened via
    // the stat-box row's onclick handlers) need these too, or referencing
    // them at all throws — same queries getDashboard runs for the same
    // template.
    let courseProjects = {};
    let projectSubmissions = {};
    if (courseIds.length > 0) {
      const projectsRes = await pool.query(
        `SELECT cp.id, cp.course_id, cp.title, cp.description, cp.resource_url
         FROM course_projects cp
         WHERE cp.course_id = ANY($1)
         ORDER BY cp.id ASC`,
        [courseIds]
      );
      projectsRes.rows.forEach((project) => {
        if (!courseProjects[project.course_id]) courseProjects[project.course_id] = [];
        courseProjects[project.course_id].push(project);
      });

      const submissionsRes = await pool.query(
        `SELECT ps.id AS project_id, ps.course_id, ps.file_url, ps.notes, ps.submitted_at
         FROM project_submissions ps
         WHERE ps.student_id = $1 AND ps.course_id = ANY($2)`,
        [studentId, courseIds]
      );
      submissionsRes.rows.forEach((sub) => {
        projectSubmissions[sub.project_id] = sub;
      });
    }

    const certificatesRes = await pool.query(
      `SELECT c.id AS course_id, c.title AS course_title, uc.issued_at, uc.certificate_url
       FROM user_certificates uc
       JOIN courses c ON uc.course_id = c.id
       WHERE uc.user_id = $1`,
      [studentId]
    );
    const certificates = certificatesRes.rows;

    // --- Fetch modules with unlock status
    let modulesRes = { rows: [] };
    if (courseIds.length > 0) {
      modulesRes = await pool.query(
        `
        SELECT m.*,
               EXISTS(
                 SELECT 1 FROM unlocked_modules um
                 WHERE um.student_id = $2 AND um.module_id = m.id
               ) AS unlocked
        FROM modules m
        WHERE course_id = ANY($1)
        ORDER BY m.id ASC
        `,
        [courseIds, studentId]
      );

      // Auto-unlock first module if none unlocked
      if (
        modulesRes.rows.length > 0 &&
        !modulesRes.rows.some((m) => m.unlocked)
      ) {
        const firstModule = modulesRes.rows[0];
        firstModule.unlocked = true;
        await pool.query(
          `INSERT INTO unlocked_modules (student_id, module_id)
           VALUES ($1,$2)
           ON CONFLICT (student_id,module_id) DO NOTHING`,
          [studentId, firstModule.id]
        );
      }
    }

    // --- Fetch lessons with unlock status
    const moduleIds = modulesRes.rows.map((m) => m.id);
    let moduleLessons = {};
    if (moduleIds.length > 0) {
      const lessonsRes = await pool.query(
        `
        SELECT l.*,
               EXISTS(
                 SELECT 1 FROM unlocked_lessons ul
                 WHERE ul.student_id = $2 AND ul.lesson_id = l.id
               ) AS unlocked,
               EXISTS(SELECT 1 FROM quizzes q WHERE q.lesson_id = l.id) AS has_quiz
        FROM lessons l
        WHERE l.module_id = ANY($1)
        ORDER BY l.order_number ASC
        `,
        [moduleIds, studentId]
      );

      // Auto-unlock first lesson if none unlocked
      if (
        lessonsRes.rows.length > 0 &&
        !lessonsRes.rows.some((l) => l.unlocked)
      ) {
        const firstLesson = lessonsRes.rows[0];
        firstLesson.unlocked = true;
        await pool.query(
          `INSERT INTO unlocked_lessons (student_id, lesson_id)
           VALUES ($1,$2)
           ON CONFLICT (student_id,lesson_id) DO NOTHING`,
          [studentId, firstLesson.id]
        );
      }

      const moduleIdToCourseId = {};
      modulesRes.rows.forEach((m) => {
        moduleIdToCourseId[m.id] = m.course_id;
      });
      const termLockedByCourseId = {};
      for (const courseId of new Set(Object.values(moduleIdToCourseId))) {
        termLockedByCourseId[courseId] = await isLockedByEndedTerm(studentId, courseId);
      }
      lessonsRes.rows.forEach((lesson) => {
        lesson.termLocked = !!termLockedByCourseId[moduleIdToCourseId[lesson.module_id]];
      });

      lessonsRes.rows.forEach((lesson) => {
        if (!moduleLessons[lesson.module_id])
          moduleLessons[lesson.module_id] = [];
        moduleLessons[lesson.module_id].push(lesson);
      });
    }

    const engagementRes = await pool.query(
      `
      SELECT
        TO_CHAR(completed_at, 'Day') AS day,
        COUNT(*) AS count
      FROM user_lesson_progress
      WHERE user_id = $1 AND completed_at >= NOW() - INTERVAL '6 days'
      GROUP BY day
      ORDER BY MIN(completed_at)
      `,
      [studentId]
    );
    const engagementData = {
      labels: engagementRes.rows.map((r) => r.day.trim()),
      data: engagementRes.rows.map((r) => parseInt(r.count)),
    };

    // --- Grouping: pathways → courses → modules
    let pathwayCourses = {};
    let courseModules = {};
    for (const course of courses) {
      if (!pathwayCourses[course.pathway_name]) {
        pathwayCourses[course.pathway_name] = [];
      }
      pathwayCourses[course.pathway_name].push(course);
    }
    for (const mod of modulesRes.rows) {
      if (!courseModules[mod.course_id]) {
        courseModules[mod.course_id] = [];
      }
      courseModules[mod.course_id].push(mod);
    }

    // Wallet
    let walletBalance = 0;
    if (req.session.user) {
      const walletResult = await pool.query(
        "SELECT wallet_balance2 FROM users2 WHERE email = $1",
        [req.session.user.email]
      );
      walletBalance = walletResult.rows[0]?.wallet_balance2 || 0;
    }

    // --- Parents
    const { rows: parents } = await pool.query(
      `SELECT u.id, u.fullname, u.email
       FROM users2 u
       JOIN parent_children pc ON u.id = pc.parent_id
       WHERE pc.child_id = $1 AND u.role = 'parent'`,
      [studentId]
    );

        // --- Parent requests
    const requestsRes = await pool.query(
      `SELECT r.id, u.fullname AS parent_name, u.email AS parent_email, r.status
       FROM parent_child_requests r
       JOIN users2 u ON r.parent_id = u.id
       WHERE r.child_id = $1 AND r.status = 'pending'`,
      [studentId]
    );
    const parentRequests = requestsRes.rows;
    const parentEmailPrompt = await parentLinkingService.getPromptState(studentId);

    // Stats (same as before)
    const completedCoursesRes = await pool.query(
      `SELECT COUNT(*) FROM course_enrollments WHERE user_id = $1 AND progress = 100`,
      [studentId]
    );
    const completedCourses = parseInt(completedCoursesRes.rows[0].count);

    const completedProjectsRes = await pool.query(
      `
      SELECT COUNT(*) FROM course_projects
      WHERE course_id IN (
        SELECT course_id FROM course_enrollments WHERE user_id = $1
      )
      `,
      [studentId]
    );
    const completedProjects = parseInt(completedProjectsRes.rows[0].count);

    const certificatesCountRes = await pool.query(
      `SELECT COUNT(*) FROM course_enrollments WHERE user_id = $1 AND progress = 100`,
      [studentId]
    );
    const certificatesCount = parseInt(certificatesCountRes.rows[0].count);

    // const courses = enrolledCoursesRes.rows;

    // ✅ Calculate progress for each enrolled course — batched into 2
    // queries total (GROUP BY course_id) instead of 2 sequential awaited
    // queries PER course. The old per-course loop meant every additional
    // enrolled course added 2 more full network round-trips to a remote
    // Postgres instance before this page could render — with enough
    // courses (or under any latency), that compounds into a very slow or
    // seemingly-stuck "My Courses" load right after enrolling.
    if (courseIds.length > 0) {
      const totalLessonsByCourseRes = await pool.query(
        `SELECT m.course_id, COUNT(*) AS total
         FROM lessons l
         JOIN modules m ON l.module_id = m.id
         WHERE m.course_id = ANY($1)
         GROUP BY m.course_id`,
        [courseIds]
      );
      const totalLessonsByCourse = {};
      totalLessonsByCourseRes.rows.forEach((r) => {
        totalLessonsByCourse[r.course_id] = parseInt(r.total) || 1;
      });

      const completedLessonsByCourseRes = await pool.query(
        `SELECT m.course_id, COUNT(DISTINCT ul.lesson_id) AS completed
         FROM user_lesson_progress ul
         JOIN lessons l ON ul.lesson_id = l.id
         JOIN modules m ON l.module_id = m.id
         WHERE ul.user_id = $1 AND m.course_id = ANY($2)
         GROUP BY m.course_id`,
        [studentId, courseIds]
      );
      const completedLessonsByCourse = {};
      completedLessonsByCourseRes.rows.forEach((r) => {
        completedLessonsByCourse[r.course_id] = parseInt(r.completed) || 0;
      });

      courses.forEach((course) => {
        const totalLessons = totalLessonsByCourse[course.id] || 1;
        const completedLessons = completedLessonsByCourse[course.id] || 0;
        course.progress = Math.round((completedLessons / totalLessons) * 100);
      });
    }

    // Render
    res.render("student/dashboard", {
      student,
      info,
      isLoggedIn,
      profilePic,
      users: req.session.user,
      walletBalance,
      enrolledCourses: courses,
      pathwayCourses,
      courseModules,
      moduleLessons,
      courses, // keep courses for tab
      completedCourses,
      completedProjects,
      certificatesCount,
      badges: badgesRes.rows,
      xpHistory: xpHistoryRes.rows,
      engagementData,
      section: req.query.section || null,
      selectedPathway: req.query.pathway || null,
      parents,
      parentRequests,
      parentEmailPrompt,
      announcements,
      levelInfo,
      streak,
      equippedFrameStyle,
      equippedBannerStyle,
      equippedTitleTag,
      role,
      school,
      classroom,
      teacher,
      pendingAssignmentCount,
      certificates,
      courseProjects,
      projectSubmissions,
      query: req.query,
      // This route doesn't run the daily-streak-coin-claim logic
      // getDashboard does (that atomic claim belongs in one place) — 0
      // just means the "you got a bonus" toast doesn't fire from here;
      // the claim itself still happens correctly next time the student
      // hits the main dashboard.
      streakBonusCoins: 0,
    });
  } catch (err) {
    console.error("Error fetching courses:", err.message);
    res.status(500).send("Server Error");
  }
};

exports.getPortfolio = async (req, res) => {
  const studentId = req.session.user.id;

  try {
    // 👤 Student Info
    const studentRes = await pool.query(
      "SELECT * FROM users2 WHERE id = $1",
      [studentId]
    );
    const student = studentRes.rows[0];

    // 📚 Courses + Progress
    const coursesRes = await pool.query(`
      SELECT c.id, c.title,
      COUNT(l.id) AS total_lessons,
      COUNT(ulp.lesson_id) AS completed_lessons
      FROM courses c
      LEFT JOIN modules m ON m.course_id = c.id
      LEFT JOIN lessons l ON l.module_id = m.id
      LEFT JOIN user_lesson_progress ulp 
        ON ulp.lesson_id = l.id AND ulp.user_id = $1
      GROUP BY c.id
    `, [studentId]);

    const courses = coursesRes.rows.map(c => ({
      ...c,
      progress: c.total_lessons > 0
        ? Math.round((c.completed_lessons / c.total_lessons) * 100)
        : 0
    }));

    // 🧠 Quiz Average
    const quizAvgRes = await pool.query(`
      SELECT AVG(score) as avg FROM quiz_submissions WHERE student_id = $1
    `, [studentId]);

    // 📝 Assignment Average
    const assignmentAvgRes = await pool.query(`
      SELECT AVG(total) as avg FROM assignment_submissions WHERE student_id = $1
    `, [studentId]);

    // 🏆 Certificates
    const certRes = await pool.query(`
      SELECT * FROM user_certificates WHERE user_id = $1
    `, [studentId]);

    res.render("student/portfolio", {
      student,
      courses,
      quizAvg: Math.round(quizAvgRes.rows[0].avg || 0),
      assignmentAvg: Math.round(assignmentAvgRes.rows[0].avg || 0),
      certificates: certRes.rows
    });

  } catch (err) {
    console.error(err);
    res.send("Error loading portfolio");
  }
};

// GET: Learning Analytics
const STREAK_FREEZE_COST = 10;

// Spend coins to protect today's streak gap — only when there's actually
// a gap to protect (active yesterday or earlier, nothing yet today, and
// a real streak > 0 per services/streakService.js). Freezing a day that
// already has activity, or a streak that's already broken, is rejected
// server-side so coins can't be wasted.
exports.freezeStreak = async (req, res) => {
  const studentId = req.session?.student?.id || req.user?.id;
  if (!studentId) {
    return res.status(401).json({ success: false, message: "Not logged in" });
  }
  try {
    const streak = await getStudentStreak(studentId);
    if (streak.currentStreak <= 0) {
      return res.json({ success: false, message: "You don't have an active streak to freeze." });
    }

    const todayCheck = await pool.query(
      `SELECT 1 FROM user_lesson_progress WHERE user_id = $1 AND completed_at::date = CURRENT_DATE LIMIT 1`,
      [studentId]
    );
    if (todayCheck.rows.length > 0) {
      return res.json({ success: false, message: "You're already active today — no need to freeze!" });
    }

    const newBalance = await spendCoins(studentId, STREAK_FREEZE_COST, "Streak freeze");
    if (newBalance === null) {
      return res.json({ success: false, message: "Not enough coins." });
    }

    await pool.query(
      `INSERT INTO streak_freezes (user_id, freeze_date) VALUES ($1, CURRENT_DATE)
       ON CONFLICT (user_id, freeze_date) DO NOTHING`,
      [studentId]
    );

    res.json({ success: true, message: "Streak frozen for today!", coins: newBalance });
  } catch (err) {
    console.error("freezeStreak error:", err.message);
    res.status(500).json({ success: false });
  }
};

exports.getAvatarFrames = async (req, res) => {
  const studentId = req.session?.student?.id || req.user?.id;
  if (!studentId) {
    return res.status(401).json({ success: false, message: "Not logged in" });
  }
  try {
    const [ownedRes, studentRes] = await Promise.all([
      pool.query("SELECT frame_key FROM user_unlocked_frames WHERE user_id = $1", [studentId]),
      pool.query("SELECT equipped_avatar_frame FROM users2 WHERE id = $1", [studentId]),
    ]);
    const ownedKeys = new Set(ownedRes.rows.map((r) => r.frame_key));

    res.json({
      success: true,
      frames: AVATAR_FRAMES.map((f) => ({ ...f, owned: ownedKeys.has(f.key) })),
      equipped: studentRes.rows[0]?.equipped_avatar_frame || null,
    });
  } catch (err) {
    console.error("getAvatarFrames error:", err.message);
    res.status(500).json({ success: false });
  }
};

exports.unlockAvatarFrame = async (req, res) => {
  const studentId = req.session?.student?.id || req.user?.id;
  if (!studentId) {
    return res.status(401).json({ success: false, message: "Not logged in" });
  }
  try {
    const { frameKey } = req.body;
    const frame = getFrameByKey(frameKey);
    if (!frame) {
      return res.status(400).json({ success: false, message: "Unknown frame" });
    }

    const existing = await pool.query(
      "SELECT 1 FROM user_unlocked_frames WHERE user_id = $1 AND frame_key = $2",
      [studentId, frameKey]
    );
    if (existing.rows.length) {
      return res.json({ success: true, message: "Already unlocked", alreadyOwned: true });
    }

    const newBalance = await spendCoins(studentId, frame.price, `Avatar frame: ${frame.name}`);
    if (newBalance === null) {
      return res.json({ success: false, message: "Not enough coins." });
    }

    await pool.query(
      "INSERT INTO user_unlocked_frames (user_id, frame_key) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [studentId, frameKey]
    );

    res.json({ success: true, coins: newBalance });
  } catch (err) {
    console.error("unlockAvatarFrame error:", err.message);
    res.status(500).json({ success: false });
  }
};

exports.equipAvatarFrame = async (req, res) => {
  const studentId = req.session?.student?.id || req.user?.id;
  if (!studentId) {
    return res.status(401).json({ success: false, message: "Not logged in" });
  }
  try {
    const { frameKey } = req.body;

    if (frameKey) {
      const owned = await pool.query(
        "SELECT 1 FROM user_unlocked_frames WHERE user_id = $1 AND frame_key = $2",
        [studentId, frameKey]
      );
      if (!owned.rows.length) {
        return res.status(403).json({ success: false, message: "You haven't unlocked this frame yet." });
      }
    }

    await pool.query("UPDATE users2 SET equipped_avatar_frame = $1 WHERE id = $2", [frameKey || null, studentId]);

    // Keep the session copy in sync too — it's what partials/userHeader.ejs
    // (shown on every other page, via app.js's global res.locals.getFrameByKey)
    // reads to decide whether to draw a frame, so without this the header
    // avatar would only pick up the change on next login.
    if (req.session.user) {
      req.session.user.equipped_avatar_frame = frameKey || null;
    }

    // Returned so the client can apply the frame to on-page avatars
    // immediately, instead of telling the student to refresh.
    const frame = frameKey ? getFrameByKey(frameKey) : null;
    res.json({ success: true, frame });
  } catch (err) {
    console.error("equipAvatarFrame error:", err.message);
    res.status(500).json({ success: false });
  }
};

// GET /student/shop — catalog + owned/equipped state for every equippable
// item type (utils/shopCatalog.js's EQUIPPABLE_CATALOGS), plus pricing for
// the functional consumables (hint tokens, XP boost) and current coins.
// Mirrors getAvatarFrames above, generalized across item types instead of
// one endpoint per type.
exports.getShop = async (req, res) => {
  const studentId = req.session?.student?.id || req.user?.id;
  if (!studentId) {
    return res.status(401).json({ success: false, message: "Not logged in" });
  }
  try {
    const [ownedRes, studentRes] = await Promise.all([
      pool.query("SELECT item_type, item_key FROM user_unlocks WHERE user_id = $1", [studentId]),
      pool.query(
        "SELECT coins, equipped_profile_banner, equipped_title_tag, xp_boost_uses_remaining FROM users2 WHERE id = $1",
        [studentId]
      ),
    ]);
    const student = studentRes.rows[0] || {};
    const ownedByType = {};
    ownedRes.rows.forEach((r) => {
      if (!ownedByType[r.item_type]) ownedByType[r.item_type] = new Set();
      ownedByType[r.item_type].add(r.item_key);
    });

    const equippedByType = {
      profile_banner: student.equipped_profile_banner || null,
      title_tag: student.equipped_title_tag || null,
    };

    const catalogs = {};
    Object.keys(EQUIPPABLE_CATALOGS).forEach((itemType) => {
      const owned = ownedByType[itemType] || new Set();
      catalogs[itemType] = EQUIPPABLE_CATALOGS[itemType].items.map((i) => ({
        ...i,
        owned: owned.has(i.key),
      }));
    });

    res.json({
      success: true,
      coins: student.coins || 0,
      catalogs,
      equipped: equippedByType,
      hintTokenCost: HINT_TOKEN_COST,
      xpBoost: { ...XP_BOOST, active: (student.xp_boost_uses_remaining || 0) > 0, usesRemaining: student.xp_boost_uses_remaining || 0 },
    });
  } catch (err) {
    console.error("getShop error:", err.message);
    res.status(500).json({ success: false });
  }
};

// POST /student/shop/unlock {itemType, itemKey} — spend coins, then record
// ownership in user_unlocks. Generic across every EQUIPPABLE_CATALOGS entry,
// same spendCoins-then-insert shape as unlockAvatarFrame above.
exports.unlockShopItem = async (req, res) => {
  const studentId = req.session?.student?.id || req.user?.id;
  if (!studentId) {
    return res.status(401).json({ success: false, message: "Not logged in" });
  }
  try {
    const { itemType, itemKey } = req.body;
    const item = getEquippableByKey(itemType, itemKey);
    if (!item) {
      return res.status(400).json({ success: false, message: "Unknown item" });
    }

    const existing = await pool.query(
      "SELECT 1 FROM user_unlocks WHERE user_id = $1 AND item_type = $2 AND item_key = $3",
      [studentId, itemType, itemKey]
    );
    if (existing.rows.length) {
      return res.json({ success: true, message: "Already unlocked", alreadyOwned: true });
    }

    const newBalance = await spendCoins(studentId, item.price, `${itemType}: ${item.name}`);
    if (newBalance === null) {
      return res.json({ success: false, message: "Not enough coins." });
    }

    await pool.query(
      "INSERT INTO user_unlocks (user_id, item_type, item_key) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [studentId, itemType, itemKey]
    );

    res.json({ success: true, coins: newBalance });
  } catch (err) {
    console.error("unlockShopItem error:", err.message);
    res.status(500).json({ success: false });
  }
};

// POST /student/shop/equip {itemType, itemKey} — itemKey omitted/null
// unequips. Generic across every EQUIPPABLE_CATALOGS entry, same
// ownership-check-then-persist shape as equipAvatarFrame above.
exports.equipShopItem = async (req, res) => {
  const studentId = req.session?.student?.id || req.user?.id;
  if (!studentId) {
    return res.status(401).json({ success: false, message: "Not logged in" });
  }
  try {
    const { itemType, itemKey } = req.body;
    const catalog = getEquippableCatalog(itemType);
    if (!catalog) {
      return res.status(400).json({ success: false, message: "Unknown item type" });
    }

    if (itemKey) {
      const owned = await pool.query(
        "SELECT 1 FROM user_unlocks WHERE user_id = $1 AND item_type = $2 AND item_key = $3",
        [studentId, itemType, itemKey]
      );
      if (!owned.rows.length) {
        return res.status(403).json({ success: false, message: "You haven't unlocked this yet." });
      }
    }

    // catalog.column is one of a fixed, hardcoded set of column names
    // (utils/shopCatalog.js's EQUIPPABLE_CATALOGS) — never user input —
    // so interpolating it into the UPDATE is safe.
    await pool.query(`UPDATE users2 SET ${catalog.column} = $1 WHERE id = $2`, [itemKey || null, studentId]);

    if (req.session.user) {
      req.session.user[catalog.column] = itemKey || null;
    }

    const item = itemKey ? getEquippableByKey(itemType, itemKey) : null;
    res.json({ success: true, item });
  } catch (err) {
    console.error("equipShopItem error:", err.message);
    res.status(500).json({ success: false });
  }
};

// POST /student/shop/xp-boost — spend coins for a temporary XP multiplier,
// consumed by services/lessonCompletionService.js's awardXp.
exports.buyXpBoost = async (req, res) => {
  const studentId = req.session?.student?.id || req.user?.id;
  if (!studentId) {
    return res.status(401).json({ success: false, message: "Not logged in" });
  }
  try {
    const newBalance = await spendCoins(studentId, XP_BOOST.cost, "XP boost");
    if (newBalance === null) {
      return res.json({ success: false, message: "Not enough coins." });
    }
    await pool.query(
      "UPDATE users2 SET xp_boost_uses_remaining = COALESCE(xp_boost_uses_remaining, 0) + $1 WHERE id = $2",
      [XP_BOOST.uses, studentId]
    );
    res.json({ success: true, coins: newBalance, usesRemaining: XP_BOOST.uses });
  } catch (err) {
    console.error("buyXpBoost error:", err.message);
    res.status(500).json({ success: false });
  }
};

// POST /student/quizzes/:lessonId/hint {questionId} — spend coins for an
// AI-generated hint on one quiz question, reusing the same askTutor helper
// submitLessonQuiz already calls for post-submit feedback. Deliberately
// asks for a hint, not the answer, and never touches correct_option.
exports.useQuizHint = async (req, res) => {
  const studentId = req.session?.student?.id || req.user?.id;
  if (!studentId) {
    return res.status(401).json({ success: false, message: "Not logged in" });
  }
  try {
    const { lessonId } = req.params;
    const { questionId } = req.body;

    const qRes = await pool.query(
      `SELECT qq.id, qq.question, qq.options
       FROM quiz_questions qq
       JOIN quizzes q ON qq.quiz_id = q.id
       WHERE q.lesson_id = $1 AND qq.id = $2`,
      [lessonId, questionId]
    );
    const question = qRes.rows[0];
    if (!question) {
      return res.status(404).json({ success: false, message: "Question not found" });
    }

    const newBalance = await spendCoins(studentId, HINT_TOKEN_COST, "Quiz hint");
    if (newBalance === null) {
      return res.json({ success: false, message: "Not enough coins." });
    }

    const hintPrompt = `You are a supportive coding tutor. A student is stuck on this quiz question:
"${question.question}"
Options: ${JSON.stringify(question.options)}

Give ONE short hint (max 25 words) that nudges them toward the right answer WITHOUT stating which option is correct or restating an option verbatim. Return plain text only, no JSON.`;

    let hint = "Think about what each option actually does, then eliminate the ones that don't fit.";
    try {
      const raw = await askTutor({ question: hintPrompt });
      if (raw && raw.trim()) hint = raw.trim();
    } catch (err) {
      console.error("useQuizHint AI error:", err.message);
    }

    res.json({ success: true, hint, coins: newBalance });
  } catch (err) {
    console.error("useQuizHint error:", err.message);
    res.status(500).json({ success: false });
  }
};

// POST /student/quizzes/:lessonId/fifty-fifty {questionId} — a second, paid
// lifeline alongside useQuizHint above: narrows the question down to the
// correct option plus one random wrong one. correct_option is looked up
// and used server-side only to pick the pair — the response never labels
// which of the 2 returned options is correct, same "never leak the answer
// key" posture as getLessonQuiz.
exports.useFiftyFifty = async (req, res) => {
  const studentId = req.session?.student?.id || req.user?.id;
  if (!studentId) {
    return res.status(401).json({ success: false, message: "Not logged in" });
  }
  try {
    const { lessonId } = req.params;
    const { questionId } = req.body;

    const qRes = await pool.query(
      `SELECT qq.id, qq.options, qq.correct_option
       FROM quiz_questions qq
       JOIN quizzes q ON qq.quiz_id = q.id
       WHERE q.lesson_id = $1 AND qq.id = $2`,
      [lessonId, questionId]
    );
    const question = qRes.rows[0];
    if (!question) {
      return res.status(404).json({ success: false, message: "Question not found" });
    }

    const correct = question.correct_option;
    const wrongOptions = (question.options || []).filter(
      (o) => o.toString().trim().toLowerCase() !== correct.toString().trim().toLowerCase()
    );
    if (!wrongOptions.length) {
      return res.json({ success: false, message: "No other options to eliminate." });
    }

    const newBalance = await spendCoins(studentId, FIFTY_FIFTY_COST, "Quiz 50/50");
    if (newBalance === null) {
      return res.json({ success: false, message: "Not enough coins." });
    }

    const randomWrong = wrongOptions[Math.floor(Math.random() * wrongOptions.length)];
    const options = [correct, randomWrong].sort(() => Math.random() - 0.5);

    res.json({ success: true, options, coins: newBalance });
  } catch (err) {
    console.error("useFiftyFifty error:", err.message);
    res.status(500).json({ success: false });
  }
};

// POST /student/quizzes/:lessonId/questions/:questionId/check-answer {answer}
// — live, per-question instant feedback for the quiz-gamification UI.
// Same "never leak correct_option" posture as useFiftyFifty above: only
// ever returns whether the submitted answer matched, never the answer
// itself. Free (no coin cost) since it grants nothing of value on its
// own — but exactly because it's free, it's rate-limited to one check per
// question per quiz attempt via quiz_answer_checks (scoped to "since this
// student's last submission of this quiz"), so it can't be used to brute
// force a question's correct option for free by trying every option.
exports.checkQuizAnswer = async (req, res) => {
  const studentId = req.session?.student?.id || req.user?.id;
  if (!studentId) {
    return res.status(401).json({ success: false, message: "Not logged in" });
  }
  try {
    const { lessonId, questionId } = req.params;
    const { answer } = req.body;

    const qRes = await pool.query(
      `SELECT qq.id, qq.quiz_id, qq.correct_option
       FROM quiz_questions qq
       JOIN quizzes q ON qq.quiz_id = q.id
       WHERE q.lesson_id = $1 AND qq.id = $2`,
      [lessonId, questionId]
    );
    const question = qRes.rows[0];
    if (!question) {
      return res.status(404).json({ success: false, message: "Question not found" });
    }

    const lastSubmission = await pool.query(
      `SELECT created_at FROM quiz_submissions
       WHERE quiz_id = $1 AND student_id = $2
       ORDER BY created_at DESC LIMIT 1`,
      [question.quiz_id, studentId]
    );
    const sinceTime = lastSubmission.rows[0]?.created_at || new Date(0);

    const already = await pool.query(
      `SELECT answer, was_correct FROM quiz_answer_checks
       WHERE student_id = $1 AND question_id = $2 AND checked_at > $3`,
      [studentId, questionId, sinceTime]
    );
    if (already.rows.length > 0) {
      // Was previously a silent, uninformative rejection — the client
      // only ever hits this now as a defensive fallback (the normal path
      // restores already-checked questions from getLessonQuiz before the
      // student could try to re-answer one), but it still needs to hand
      // back enough to resync instead of leaving the UI stuck.
      return res.json({
        success: false,
        alreadyChecked: true,
        message: "This question has already been checked for this attempt.",
        answer: already.rows[0].answer,
        isCorrect: already.rows[0].was_correct,
      });
    }

    const isCorrect =
      (answer ?? "").toString().trim().toLowerCase() ===
      (question.correct_option ?? "").toString().trim().toLowerCase();

    await pool.query(
      `INSERT INTO quiz_answer_checks (student_id, question_id, was_correct, answer) VALUES ($1, $2, $3, $4)`,
      [studentId, questionId, isCorrect, (answer ?? "").toString()]
    );

    // Trailing "N in a row" streak for this attempt — computed server-side
    // (not trusted from the client) so streak-milestone coin awards below
    // can't be spoofed. Chronological order of when each question was
    // checked, matching how the student experiences "in a row" as they
    // answer in sequence.
    const history = await pool.query(
      `SELECT qac.was_correct
       FROM quiz_answer_checks qac
       JOIN quiz_questions qq ON qac.question_id = qq.id
       WHERE qac.student_id = $1 AND qq.quiz_id = $2 AND qac.checked_at > $3
       ORDER BY qac.checked_at DESC`,
      [studentId, question.quiz_id, sinceTime]
    );
    let streak = 0;
    for (const row of history.rows) {
      if (row.was_correct) streak++;
      else break;
    }

    const STREAK_MILESTONE_COINS = { 3: 1, 5: 2 };
    let streakMilestone = null;
    let coinsAwarded = 0;
    if (STREAK_MILESTONE_COINS[streak]) {
      coinsAwarded = STREAK_MILESTONE_COINS[streak];
      streakMilestone = streak;
      await awardCoins(studentId, coinsAwarded, `Quiz streak: ${streak} in a row`);
    }

    res.json({ success: true, isCorrect, streak, streakMilestone, coinsAwarded });
  } catch (err) {
    console.error("checkQuizAnswer error:", err.message);
    res.status(500).json({ success: false });
  }
};

// GET /student/arcade — the game picker. Coins are a pure sink here (pay
// per play, see playArcadeGame below), gated per-classroom by
// classrooms.arcade_enabled, which school admins toggle from their
// dashboard (controllers/schoolAdminController.js's updateClassroom).
// Same classroom lookup as getClassroom above; a student with no
// classroom (not yet approved into a school) just sees the games with no
// school-level restriction, matching how other classroom-gated features
// degrade in this codebase.
exports.getArcade = async (req, res) => {
  const studentId = req.session?.student?.id || req.user?.id;
  if (!studentId) {
    return res.redirect("/login");
  }
  try {
    const [classroomRes, studentRes] = await Promise.all([
      pool.query(
        `SELECT c.id, c.name, c.arcade_enabled
         FROM classrooms c
         JOIN user_school us ON c.id = us.classroom_id
         WHERE us.user_id = $1 AND us.role_in_school = 'student' AND us.approved = true
         LIMIT 1`,
        [studentId]
      ),
      pool.query("SELECT coins FROM users2 WHERE id = $1", [studentId]),
    ]);
    const classroom = classroomRes.rows[0];
    const arcadeEnabled = classroom ? classroom.arcade_enabled !== false : true;
    const activeSession = classroom ? await arcadeSessionService.getActiveSessionForClassroom(classroom.id) : null;

    res.render("student/arcade", {
      title: "Arcade",
      users: req.session.user, // partials/header.ejs needs this for its nav links
      games: ARCADE_GAMES,
      coins: studentRes.rows[0]?.coins || 0,
      arcadeEnabled,
      classroomName: classroom?.name || null,
      activeSession,
      studentId,
    });
  } catch (err) {
    console.error("getArcade error:", err.message);
    res.status(500).send("Server Error");
  }
};

// POST /student/arcade/:gameId/play — spend coins to start a play. The
// games themselves run entirely client-side (public/games/*.js); this
// endpoint only gates entry and returns the new coin balance for the
// existing live-update-without-refresh pattern (updateCoinsDisplay).
exports.playArcadeGame = async (req, res) => {
  const studentId = req.session?.student?.id || req.user?.id;
  if (!studentId) {
    return res.status(401).json({ success: false, message: "Not logged in" });
  }
  try {
    const { gameId } = req.params;
    const game = getArcadeGameById(gameId);
    if (!game) {
      return res.status(400).json({ success: false, message: "Unknown game" });
    }

    const classroomRes = await pool.query(
      `SELECT c.arcade_enabled
       FROM classrooms c
       JOIN user_school us ON c.id = us.classroom_id
       WHERE us.user_id = $1 AND us.role_in_school = 'student' AND us.approved = true
       LIMIT 1`,
      [studentId]
    );
    if (classroomRes.rows[0]?.arcade_enabled === false) {
      return res.status(403).json({ success: false, message: "Your school has turned off the Arcade." });
    }

    const newBalance = await spendCoins(studentId, game.playCost, `Arcade: ${game.name}`);
    if (newBalance === null) {
      return res.json({ success: false, message: "Not enough coins." });
    }

    res.json({ success: true, coins: newBalance });
  } catch (err) {
    console.error("playArcadeGame error:", err.message);
    res.status(500).json({ success: false });
  }
};

const ARCADE_DIFFICULTIES = ["easy", "medium", "hard"];
const ARCADE_XP_BY_DIFFICULTY = { easy: 5, medium: 8, hard: 12 };

// POST /student/arcade/:gameId/score — called once a round ends (see
// public/js/arcadeEngine.js's overlay(), which every game's game-over
// moment already calls). Awards a small flat XP per play (more on a
// harder difficulty) and records the score for the leaderboard/personal-
// best shown back in the result. The score itself is self-reported by
// the client — these games render entirely client-side with no
// server-side simulation to check a score against (unlike a quiz
// answer), so this is a loose sanity bound, not real anti-cheat; a
// student motivated to fabricate a huge number via devtools still can.
// Acceptable for a cosmetic leaderboard/small XP trickle, not something
// that should ever gate anything of real value.
exports.reportArcadeScore = async (req, res) => {
  const studentId = req.session?.student?.id || req.user?.id;
  if (!studentId) {
    return res.status(401).json({ success: false, message: "Not logged in" });
  }
  try {
    const { gameId } = req.params;
    const game = getArcadeGameById(gameId);
    if (!game) {
      return res.status(400).json({ success: false, message: "Unknown game" });
    }

    const rawScore = Number(req.body.score);
    if (!Number.isFinite(rawScore) || rawScore < 0 || rawScore > 1000000) {
      return res.status(400).json({ success: false, message: "Invalid score" });
    }
    const score = Math.round(rawScore);

    const difficulty = ARCADE_DIFFICULTIES.includes(req.body.difficulty) ? req.body.difficulty : null;
    const xpGained = ARCADE_XP_BY_DIFFICULTY[difficulty] || ARCADE_XP_BY_DIFFICULTY.easy;

    await pool.query(
      `INSERT INTO arcade_plays (student_id, game_id, difficulty, score, xp_awarded)
       VALUES ($1, $2, $3, $4, $5)`,
      [studentId, gameId, difficulty, score, xpGained]
    );

    const awarded = await awardXp(studentId, xpGained, `Arcade: ${game.name}`);

    // If the student joined their classroom's live instructor-led session
    // for this exact game, feed this round's score into it — a no-op for
    // everyone else (services/arcadeSessionService.js).
    try {
      const participant = await arcadeSessionService.reportScoreToActiveSession({ studentId, gameId });
      if (participant) await arcadeSessionService.updateParticipantBestScore(participant.id, score);
    } catch (err) {
      console.error("reportArcadeScore session update failed:", err.message);
    }

    const bestRes = await pool.query(
      `SELECT MAX(score) AS best FROM arcade_plays WHERE student_id = $1 AND game_id = $2`,
      [studentId, gameId]
    );
    const bestScore = Number(bestRes.rows[0]?.best ?? score);
    const isNewBest = bestScore === score;

    // Rank among every student's own best score for this game — ties share
    // the same rank (standard competition ranking), computed as 1 + the
    // count of distinct students whose best score beats this one.
    const rankRes = await pool.query(
      `SELECT COUNT(*) + 1 AS rank
       FROM (
         SELECT student_id, MAX(score) AS best_score
         FROM arcade_plays
         WHERE game_id = $1
         GROUP BY student_id
       ) t
       WHERE t.best_score > $2`,
      [gameId, bestScore]
    );
    const rank = parseInt(rankRes.rows[0]?.rank, 10) || null;

    res.json({
      success: true,
      xpGained,
      levelUp: awarded.levelUp,
      newLevelName: awarded.levelUp ? awarded.levelAfter?.name : undefined,
      bestScore,
      isNewBest,
      rank,
    });
  } catch (err) {
    console.error("reportArcadeScore error:", err.message);
    res.status(500).json({ success: false });
  }
};

// GET /student/arcade/:gameId/leaderboard — top 10 by personal-best score.
exports.getArcadeLeaderboard = async (req, res) => {
  try {
    const { gameId } = req.params;
    const game = getArcadeGameById(gameId);
    if (!game) {
      return res.status(400).json({ success: false, message: "Unknown game" });
    }

    const topRes = await pool.query(
      `SELECT u.fullname, MAX(p.score) AS best_score
       FROM arcade_plays p
       JOIN users2 u ON u.id = p.student_id
       WHERE p.game_id = $1
       GROUP BY u.id, u.fullname
       ORDER BY best_score DESC
       LIMIT 10`,
      [gameId]
    );

    res.json({
      success: true,
      leaderboard: topRes.rows.map((r) => ({ fullname: r.fullname, bestScore: Number(r.best_score) })),
    });
  } catch (err) {
    console.error("getArcadeLeaderboard error:", err.message);
    res.status(500).json({ success: false });
  }
};

// GET /student/arcade/weekly-leaderboard — platform-wide, current week in
// progress (cron/weeklyArcadeChampion.js awards the actual prize once the
// week ends) plus whoever won it last week, for the "🏆 This week" panel.
exports.getArcadeWeeklyLeaderboard = async (req, res) => {
  try {
    const topRes = await pool.query(
      `SELECT u.fullname, SUM(p.xp_awarded) AS total_xp
       FROM arcade_plays p JOIN users2 u ON u.id = p.student_id
       WHERE p.played_at >= NOW() - INTERVAL '7 days'
       GROUP BY u.id, u.fullname ORDER BY total_xp DESC LIMIT 5`
    );
    const lastChampionRes = await pool.query(
      `SELECT c.total_xp, u.fullname FROM arcade_weekly_champions c
       JOIN users2 u ON u.id = c.student_id ORDER BY c.week_start DESC LIMIT 1`
    );

    res.json({
      success: true,
      leaderboard: topRes.rows.map((r) => ({ fullname: r.fullname, totalXp: Number(r.total_xp) })),
      lastChampion: lastChampionRes.rows[0] || null,
    });
  } catch (err) {
    console.error("getArcadeWeeklyLeaderboard error:", err.message);
    res.status(500).json({ success: false });
  }
};

exports.exchangeXp = async (req, res) => {
  const studentId = req.session?.student?.id || req.user?.id;
  if (!studentId) {
    return res.status(401).json({ success: false, message: "Not logged in" });
  }
  try {
    const amount = parseInt(req.body.amount, 10);
    const { target } = req.body;

    if (!amount || amount <= 0 || (target !== "coins" && target !== "wallet")) {
      return res.status(400).json({ success: false, message: "Invalid exchange request" });
    }

    const result = await exchangeXpService(studentId, amount, target);
    if (result === null) {
      return res.json({ success: false, message: "Not enough redeemable points." });
    }

    res.json({ success: true, ...result });
  } catch (err) {
    console.error("exchangeXp error:", err.message);
    res.status(500).json({ success: false });
  }
};

// POST /student/wallet/buy-coins {coins} — converts real wallet money into
// coins at coinService.NAIRA_PER_COIN per coin, the reverse direction of
// exchangeXp's redeemable_xp -> wallet path above. See
// services/coinService.js's buyCoinsWithWallet for the atomic debit.
exports.buyCoinsFromWallet = async (req, res) => {
  const studentId = req.session?.student?.id || req.user?.id;
  if (!studentId) {
    return res.status(401).json({ success: false, message: "Not logged in" });
  }
  try {
    const coinsAmount = parseInt(req.body.coins, 10);
    if (!coinsAmount || coinsAmount <= 0) {
      return res.status(400).json({ success: false, message: "Invalid amount" });
    }

    const result = await buyCoinsWithWallet(studentId, coinsAmount);
    if (result === null) {
      return res.json({ success: false, message: "Not enough wallet balance." });
    }

    res.json({ success: true, coins: result.coins, walletBalance: result.walletBalance });
  } catch (err) {
    console.error("buyCoinsFromWallet error:", err.message);
    res.status(500).json({ success: false });
  }
};

exports.completeLesson = async (req, res) => {
  const userId = req.user.id;
  const lessonId = req.params.lessonId;

  try {
    // A lesson already marked complete stays viewable/idempotent even
    // if the course has since become a locked past-term course — only
    // a genuinely NEW completion gets blocked.
    const alreadyDone = await pool.query(
      "SELECT 1 FROM user_lesson_progress WHERE user_id = $1 AND lesson_id = $2",
      [userId, lessonId]
    );
    if (!alreadyDone.rows.length) {
      const courseId = await getCourseIdForLesson(lessonId);
      if (await isCourseLocked(userId, courseId)) {
        return res.status(403).json({
          success: false,
          message:
            "This course is from a previous term and is now view-only — you can no longer complete new lessons in it.",
        });
      }
      const lockingTermId = await findLockingTermId(userId, courseId);
      if (lockingTermId) {
        return res.status(403).json({
          success: false,
          locked: "term_ended",
          termId: lockingTermId,
          message:
            "The term you were enrolled in for this course has ended. Ask your school to reactivate it, or pay to reactivate it yourself from your wallet, to continue.",
        });
      }
    }

    // Taken BEFORE the insert below — a count of 0 here means this
    // completion (once it lands) is the student's first lesson ever,
    // which is what services/referralService.js treats as "real activity"
    // worth a referral bonus (not signup alone, which is gameable).
    const priorCompletions = await pool.query(
      "SELECT COUNT(*) FROM user_lesson_progress WHERE user_id = $1",
      [userId]
    );
    const isFirstEverCompletion = parseInt(priorCompletions.rows[0].count, 10) === 0;

    // 1️⃣ Mark lesson as completed
    await pool.query(
      `
      INSERT INTO user_lesson_progress (user_id, lesson_id, completed_at)
      VALUES ($1, $2, NOW())
      ON CONFLICT DO NOTHING
      `,
      [userId, lessonId]
    );

    if (!alreadyDone.rows.length) {
      portfolioService.maybeRefreshSummary(userId).catch((err) =>
        console.error("Lesson-complete portfolio refresh failed:", err.message)
      );
    }

    if (isFirstEverCompletion) {
      maybeAwardReferralBonus(userId).catch((err) =>
        console.error("Referral bonus check failed:", err.message)
      );
    }

    // Best-effort, non-blocking: record which term this activity
    // happened in, for the classroom-course-term link table.
    recordActivityForLesson(userId, lessonId);

    // 2️⃣ Update course progress
    await pool.query(
      `UPDATE course_enrollments
       SET progress = (
         SELECT ROUND(100.0 * COUNT(DISTINCT cl.lesson_id) / COUNT(l.id))
         FROM lessons l
         LEFT JOIN user_lesson_progress cl
           ON l.id = cl.lesson_id AND cl.user_id = $1
         WHERE l.module_id IN (
           SELECT id FROM modules WHERE course_id = (
             SELECT course_id FROM modules WHERE id = (
               SELECT module_id FROM lessons WHERE id = $2
             )
           )
         )
       )
       WHERE user_id = $1
       AND course_id = (
         SELECT course_id FROM modules WHERE id = (SELECT module_id FROM lessons WHERE id = $2)
       )
      `,
      [userId, lessonId]
    );

    // 3️⃣ Check if course is completed (progress 100%)
    const certCheck = await pool.query(
      `SELECT progress, course_id FROM course_enrollments
       WHERE user_id = $1 AND course_id = (
         SELECT course_id FROM modules WHERE id = (
           SELECT module_id FROM lessons WHERE id = $2
         )
       )`,
      [userId, lessonId]
    );

    const progress = certCheck.rows[0]?.progress || 0;
    const courseId = certCheck.rows[0]?.course_id;

    let certificateAwarded = false;
    let certificateUrl = null;
    if (progress === 100) {
      const courseId = certCheck.rows[0].course_id;

      // Check if this course has assignments
      const assignmentRes = await pool.query(
        `
    SELECT ma.id
    FROM module_assignments ma
    JOIN modules m ON ma.module_id = m.id
    WHERE m.course_id = $1
    `,
        [courseId],
      );

      const assignmentIds = assignmentRes.rows.map((a) => a.id);

      let canAwardCertificate = false;

      // ✅ No assignments in course
      if (assignmentIds.length === 0) {
        canAwardCertificate = true;
      } else {
        // Count submitted assignments
        const submittedRes = await pool.query(
          `
      SELECT COUNT(DISTINCT assignment_id) AS count
      FROM assignment_submissions
      WHERE student_id = $1
      AND assignment_id = ANY($2)
      `,
          [userId, assignmentIds],
        );

        const submittedAssignments = parseInt(submittedRes.rows[0].count || 0);

        // ✅ All assignments submitted
        canAwardCertificate = submittedAssignments === assignmentIds.length;
      }

      // Award certificate only if requirements are met
      if (canAwardCertificate) {
        const studentRes = await pool.query(
          `SELECT fullname FROM users2 WHERE id = $1`,
          [userId],
        );

        const studentName = studentRes.rows[0].fullname;

        const courseRes = await pool.query(
          `SELECT title FROM courses WHERE id = $1`,
          [courseId],
        );

        const courseTitle = courseRes.rows[0].title;

        // return res.json({
        //   success: true,
        //   certificateAwarded: true,
        //   courseId,
        //   certificateUrl: `/certificates/${userId}_${courseId}.pdf`,
        // });

        // Generate PDF certificate
        const pdfDir = path.join(__dirname, "../public/certificates");

        if (!fs.existsSync(pdfDir)) {
          fs.mkdirSync(pdfDir, { recursive: true });
        }

        const pdfPath = path.join(pdfDir, `${userId}_${courseId}.pdf`);

        const doc = new PDFDocument();

        doc.pipe(fs.createWriteStream(pdfPath));

        doc.fontSize(28).text("Certificate of Completion", {
          align: "center",
        });

        doc.moveDown(2);

        doc.fontSize(20).text("This certifies that", {
          align: "center",
        });

        doc.moveDown();

        doc.fontSize(24).text(studentName, {
          align: "center",
          underline: true,
        });

        doc.moveDown();

        doc.fontSize(20).text("has successfully completed the course", {
          align: "center",
        });

        doc.moveDown();

        doc.fontSize(24).text(courseTitle, {
          align: "center",
          underline: true,
        });

        doc.moveDown(2);

        doc.fontSize(16).text(`Date: ${new Date().toDateString()}`, {
          align: "center",
        });

        doc.end();

        await pool.query(
          `
      INSERT INTO user_certificates
      (user_id, course_id, certificate_url)
      VALUES ($1, $2, $3)
      ON CONFLICT (user_id, course_id)
      DO NOTHING
      `,
          [userId, courseId, `/certificates/${userId}_${courseId}.pdf`],
        );

        certificateAwarded = true;
        certificateUrl = `/certificates/${userId}_${courseId}.pdf`;
      }
    }

    // res.json({
    //   message: "Lesson completed and certificate generated if course finished.",
    // });
    res.json({
      success: true,
      certificateAwarded,
      certificateUrl,
    });
  } catch (err) {
    console.error("Lesson completion error:", err.message);
    res.status(500).json({ error: "Server error completing lesson" });
  }
};

// POST /student/lessons/:lessonId/reflect — body: { what_clicked, still_fuzzy }.
// Shown after the quiz-submission celebration chain in
// views/student/dashboard.ejs; entirely optional (a student can skip it
// client-side without ever hitting this endpoint), so both fields are
// allowed to be empty. Resubmitting for the same lesson overwrites the
// prior answer rather than keeping history — kept deliberately simple.
exports.submitReflection = async (req, res) => {
  const studentId = req.session?.student?.id || req.user?.id || req.body.studentId;
  const { lessonId } = req.params;
  const { what_clicked, still_fuzzy } = req.body;

  if (!studentId) {
    return res.status(401).json({ success: false, message: "Not logged in" });
  }

  try {
    await pool.query(
      `INSERT INTO lesson_reflections (user_id, lesson_id, what_clicked, still_fuzzy)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, lesson_id) DO UPDATE
         SET what_clicked = EXCLUDED.what_clicked, still_fuzzy = EXCLUDED.still_fuzzy, created_at = NOW()`,
      [studentId, lessonId, what_clicked || null, still_fuzzy || null]
    );
    res.json({ success: true });
  } catch (err) {
    console.error("Submit reflection error:", err.message);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

exports.enrollInCourse = async (req, res) => {
  console.log("req.user:", req.user);
  const userId = req.user.id;
  const courseId = req.params.courseId;

  try {
    // 1. Check if already enrolled
    const check = await pool.query(
      "SELECT * FROM course_enrollments WHERE user_id = $1 AND course_id = $2",
      [userId, courseId]
    );

    if (check.rows.length > 0) {
      return res.redirect("/student/courses?msg=Already enrolled");
    }

    // 2. Get course info
    const courseRes = await pool.query("SELECT * FROM courses WHERE id = $1", [
      courseId,
    ]);
    const course = courseRes.rows[0];

    if (!course) {
      return res.status(404).send("Course not found.");
    }

    if (course.amount > 0) {
      // 3. Get user wallet
      const userRes = await pool.query(
        "SELECT wallet_balance2 FROM users2 WHERE id = $1",
        [userId]
      );
      const wallet = userRes.rows[0].wallet_balance2; // ✅ fixed

      if (wallet < course.amount) {
        return res.redirect(
          "/student/dashboard?msg=Insufficient wallet balance"
        );
      }

      // 4. Deduct wallet
      await pool.query(
        "UPDATE users2 SET wallet_balance2 = wallet_balance2 - $1 WHERE id = $2",
        [course.amount, userId]
      );

      await pool.query(
        `INSERT INTO wallet_transactions (user_id, type, direction, amount, description)
         VALUES ($1, 'course_enrollment', 'debit', $2, $3)`,
        [userId, course.amount, `Enrolled in ${course.title}`]
      );

      // Optional: log new balance
      const updatedWalletRes = await pool.query(
        "SELECT wallet_balance2 FROM users2 WHERE id = $1",
        [userId]
      );
      console.log(
        "New wallet balance:",
        updatedWalletRes.rows[0].wallet_balance2
      );
    }

    // 5. Enroll student
    await pool.query(
      "INSERT INTO course_enrollments (user_id, course_id, progress) VALUES ($1, $2, 0)",
      [userId, courseId]
    );

    res.redirect("/student/courses?msg=Enrollment successful");
  } catch (err) {
    console.error("Enrollment error:", err);
    res.status(500).send("Server error");
  }
};

// GET: price breakdown for reactivating one of the student's ended terms.
exports.viewTermReactivation = async (req, res) => {
  const studentId = req.session.user.id;
  const termId = parseInt(req.params.termId, 10);

  try {
    const steRes = await pool.query(
      `SELECT ste.term_id, at.name AS term_name, at.is_ended
       FROM student_term_enrollments ste
       JOIN academic_terms at ON at.id = ste.term_id
       WHERE ste.student_id = $1 AND ste.term_id = $2`,
      [studentId, termId]
    );
    const term = steRes.rows[0];
    if (!term || !term.is_ended) {
      return res.redirect("/student/dashboard?msg=Term not found or not ended");
    }

    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const info = infoResult.rows[0] || {};

    const walletResult = await pool.query(
      "SELECT wallet_balance2 FROM users2 WHERE id = $1",
      [studentId]
    );
    const walletBalance = walletResult.rows[0]?.wallet_balance2 || 0;

    const priceInfo = await computeReactivationPrice(studentId, termId);

    res.render("student/termReactivation", {
      info,
      users: req.session.user,
      walletBalance,
      term,
      priceInfo,
    });
  } catch (err) {
    console.error("Error loading term reactivation:", err.message);
    res.status(500).send("Server error");
  }
};

// POST: pay for a term reactivation from the student's wallet.
exports.payTermReactivation = async (req, res) => {
  const studentId = req.session.user.id;
  const termId = parseInt(req.params.termId, 10);

  try {
    const steRes = await pool.query(
      `SELECT ste.term_id, ste.school_id, at.is_ended
       FROM student_term_enrollments ste
       JOIN academic_terms at ON at.id = ste.term_id
       WHERE ste.student_id = $1 AND ste.term_id = $2`,
      [studentId, termId]
    );
    const enrollment = steRes.rows[0];
    if (!enrollment || !enrollment.is_ended) {
      return res.redirect("/student/dashboard?msg=Term not found or not ended");
    }

    // Recomputed live — never trust a client-submitted amount.
    const priceInfo = await computeReactivationPrice(studentId, termId);
    if (priceInfo.alreadyReactivated) {
      return res.redirect("/student/dashboard?msg=Term already reactivated");
    }

    if (priceInfo.totalPrice === 0) {
      await reactivateTerm(studentId, enrollment.school_id, termId, {
        reactivatedBy: "student_payment",
        amountPaid: 0,
      });
      return res.redirect("/student/dashboard?msg=Term reactivated");
    }

    const userRes = await pool.query(
      "SELECT wallet_balance2, fullname, email FROM users2 WHERE id = $1",
      [studentId]
    );
    const user = userRes.rows[0];
    const wallet = user.wallet_balance2;

    if (wallet < priceInfo.totalPrice) {
      return res.redirect("/student/dashboard?msg=Insufficient wallet balance");
    }

    const reference = `TERM-REACT-${termId}-${studentId}-${Date.now()}`;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      await client.query(
        "UPDATE users2 SET wallet_balance2 = wallet_balance2 - $1 WHERE id = $2",
        [priceInfo.totalPrice, studentId]
      );

      await client.query(
        `INSERT INTO transactions (fullname, email, amount, reference, status)
         VALUES ($1, $2, $3, $4, $5)`,
        [user.fullname, user.email, priceInfo.totalPrice, reference, "success"]
      );

      await client.query(
        `INSERT INTO wallet_transactions (user_id, type, direction, amount, description, reference)
         VALUES ($1, 'term_reactivation', 'debit', $2, $3, $4)`,
        [studentId, priceInfo.totalPrice, "Paid to reactivate a locked term", reference]
      );

      const inserted = await client.query(
        `INSERT INTO student_term_reactivations
           (student_id, school_id, term_id, amount_paid, reactivated_by, transaction_reference)
         VALUES ($1, $2, $3, $4, 'student_payment', $5)
         ON CONFLICT (student_id, term_id) DO NOTHING
         RETURNING id`,
        [studentId, enrollment.school_id, termId, priceInfo.totalPrice, reference]
      );

      if (!inserted.rows.length) {
        await client.query("ROLLBACK");
        return res.redirect("/student/dashboard?msg=Term already reactivated");
      }

      await client.query("COMMIT");
      res.redirect("/student/dashboard?msg=Term reactivated");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error("Error reactivating term:", err.message);
    res.status(500).send("Server error");
  }
};

// POST /student/public-profile/toggle — self-service equivalent of
// userController.js's setChildPublicProfile, but only for independent
// students (no parent_children row). A school-linked/parent-linked
// student is rejected here and stays on the existing parent/admin-only
// path — this endpoint must never let a minor flip their own public
// exposure on. Mirrors that function's slug logic exactly: generate once,
// reuse on every later toggle, so a student's share link never changes.
exports.setOwnPublicProfile = async (req, res) => {
  const studentId = req.session?.student?.id || req.user?.id;
  if (!studentId) {
    return res.status(401).json({ success: false, message: "Not logged in" });
  }
  const enabled = !!req.body.enabled;

  try {
    const parentLinkRes = await pool.query(
      "SELECT 1 FROM parent_children WHERE child_id = $1 LIMIT 1",
      [studentId]
    );
    if (parentLinkRes.rows.length > 0) {
      return res.status(403).json({
        success: false,
        message: "Your parent or school admin manages this for your account.",
      });
    }

    const studentRes = await pool.query(
      "SELECT public_profile_slug FROM users2 WHERE id = $1",
      [studentId]
    );
    const student = studentRes.rows[0];
    if (!student) {
      return res.status(404).json({ success: false, message: "Student not found" });
    }

    let slug = student.public_profile_slug;
    if (enabled && !slug) {
      slug = crypto.randomBytes(8).toString("hex");
      await pool.query(
        "UPDATE users2 SET public_profile_enabled = true, public_profile_slug = $1 WHERE id = $2",
        [slug, studentId]
      );
    } else {
      await pool.query(
        "UPDATE users2 SET public_profile_enabled = $1 WHERE id = $2",
        [enabled, studentId]
      );
    }

    return res.json({ success: true, enabled, slug: enabled ? slug : null });
  } catch (err) {
    console.error("setOwnPublicProfile error:", err.message);
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

// Portfolio/CV builder — see services/portfolioService.js for the actual
// data gathering + AI summary generation; these are thin route handlers.
exports.addPortfolioEntry = async (req, res) => {
  const studentId = req.session.user.id;
  const { entryType, title, organization, entryYear, description, linkUrl } = req.body;
  if (!title || !title.trim()) {
    return res.status(400).json({ success: false, message: "A title is required." });
  }
  try {
    const entry = await portfolioService.addEntry(studentId, { entryType, title, organization, entryYear, description, linkUrl });
    res.json({ success: true, entry });
  } catch (err) {
    console.error("addPortfolioEntry error:", err.message);
    res.status(500).json({ success: false, message: "Couldn't save that entry." });
  }
};

exports.updatePortfolioEntry = async (req, res) => {
  const studentId = req.session.user.id;
  const { entryType, title, organization, entryYear, description, linkUrl } = req.body;
  if (!title || !title.trim()) {
    return res.status(400).json({ success: false, message: "A title is required." });
  }
  try {
    const entry = await portfolioService.updateEntry(studentId, req.params.id, { entryType, title, organization, entryYear, description, linkUrl });
    if (!entry) return res.status(404).json({ success: false, message: "Entry not found." });
    res.json({ success: true, entry });
  } catch (err) {
    console.error("updatePortfolioEntry error:", err.message);
    res.status(500).json({ success: false, message: "Couldn't update that entry." });
  }
};

exports.deletePortfolioEntry = async (req, res) => {
  const studentId = req.session.user.id;
  try {
    const ok = await portfolioService.deleteEntry(studentId, req.params.id);
    res.json({ success: ok });
  } catch (err) {
    console.error("deletePortfolioEntry error:", err.message);
    res.status(500).json({ success: false, message: "Couldn't delete that entry." });
  }
};

exports.regeneratePortfolioSummary = async (req, res) => {
  const studentId = req.session.user.id;
  const { courseId } = req.body;
  try {
    const summaryText = await portfolioService.generateAndSaveSummary(studentId, { courseId });
    res.json({ success: true, summaryText });
  } catch (err) {
    console.error("regeneratePortfolioSummary error:", err.message);
    res.status(500).json({ success: false, message: "Couldn't generate a summary right now — try again shortly." });
  }
};

exports.downloadPortfolioPdf = async (req, res) => {
  const studentId = req.session.user.id;
  try {
    const studentRes = await pool.query("SELECT fullname, avatar_url, profile_picture FROM users2 WHERE id = $1", [studentId]);
    const student = studentRes.rows[0];
    if (!student) return res.status(404).send("Student not found.");

    const pdf = await portfolioService.renderPortfolioPdf({
      studentId,
      displayName: student.fullname,
      avatarUrl: student.avatar_url || student.profile_picture || null,
      courseId: req.query.courseId,
    });

    const safeName = (student.fullname || "Portfolio").replace(/[^\w\-]+/g, "_");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${safeName}-Portfolio.pdf"`);
    res.send(pdf);
  } catch (err) {
    console.error("downloadPortfolioPdf error:", err.message);
    res.status(500).send("Couldn't generate your portfolio PDF right now — please try again shortly.");
  }
};

exports.editProfile = async (req, res) => {

  const { fullname, gender, dob, current_password, new_password, confirm_password } = req.body;
  const dobValue = dob && dob.trim() !== "" ? dob : null;
  let profilePic = req.body.existingPic;

  try {

    /* =============================
       PROFILE PICTURE UPLOAD
    ============================= */

    if (req.file?.path) {

      const result = await cloudinary.uploader.upload(req.file.path,{
        folder:"users/profile_pictures",
        resource_type:"image"
      });

      profilePic = result.secure_url;

      if(fs.existsSync(req.file.path)){
        fs.unlinkSync(req.file.path)
      }

    }

    /* =============================
       PASSWORD CHANGE
    ============================= */

    if (new_password) {

      if (new_password !== confirm_password) {
        return res.send("New passwords do not match");
      }

      const userResult = await pool.query(
        "SELECT password FROM users2 WHERE id=$1",
        [req.user.id]
      );

      const user = userResult.rows[0];

      const match = await bcrypt.compare(current_password, user.password);

      if (!match) {
        return res.send("Current password is incorrect");
      }

      const hashedPassword = await bcrypt.hash(new_password,10);

      await pool.query(
        "UPDATE users2 SET password=$1 WHERE id=$2",
        [hashedPassword, req.user.id]
      );

    }

    /* =============================
       UPDATE PROFILE
    ============================= */

    await pool.query(
      `UPDATE users2
       SET fullname=$1,
           gender=$2,
           dob=$3,
           profile_picture=$4
       WHERE id=$5`,
      [fullname, gender, dobValue, profilePic, req.user.id]
    );

    req.session.user.fullname = fullname;
    req.session.user.gender = gender;
    req.session.user.dob = dobValue;
    req.session.user.profile_picture = profilePic;

    res.redirect("/student/dashboard?section=profile");

  } catch (err) {

    console.error("❌ Profile update error:",err);
    res.status(500).send("Failed to update profile");

  }

};

exports.viewLesson = async (req, res) => {
  const lessonId = req.params.lessonId;
  const studentId = req.session?.student?.id || req.user?.id;
  // Instructor Student View preview — every lesson shows as open, per the
  // confirmed design (see getDashboard's previewMode branch above this
  // same file). Never applies to a real student session.
  const isInstructorPreview = req.session?.user?.role === "instructor";

  try {
    const lessonRes = await pool.query(
      `SELECT l.*, m.title AS module_title, c.title AS course_title
       FROM lessons l
       JOIN modules m ON l.module_id = m.id
       JOIN courses c ON m.course_id = c.id
       WHERE l.id = $1 AND l.archived_at IS NULL AND m.archived_at IS NULL AND c.archived_at IS NULL`,
      [lessonId],
    );

    const lesson = lessonRes.rows[0];
    if (!lesson) {
      return res.status(404).json({ success: false, message: "Lesson not found" });
    }

    // Classroom students: gate on BOTH this student's own progress
    // (unlocked_lessons — previously not checked at all here, only
    // enforced client-side) AND the instructor having released this
    // lesson to the whole class (classroom_lesson_releases). Independent
    // students have no classroom and skip this entirely.
    const classroomId = isInstructorPreview ? null : await classroomPacingService.getStudentClassroomId(studentId);
    if (classroomId) {
      const individuallyUnlockedRes = await pool.query(
        `SELECT 1 FROM unlocked_lessons WHERE student_id = $1 AND lesson_id = $2`,
        [studentId, lessonId]
      );
      if (individuallyUnlockedRes.rows.length === 0) {
        return res.json({ success: false, locked: "not_unlocked", message: "Complete the previous lesson first." });
      }
      const releasedToClass = await classroomPacingService.isLessonAvailableToClassroom(classroomId, lessonId);
      if (!releasedToClass) {
        return res.json({ success: false, locked: "not_released", message: "Your instructor hasn't made this lesson available yet." });
      }
    }

    // 🔔 Find pending assignments
    const pendingRes = await pool.query(
      `
      SELECT
        ma.id,
        ma.title,
        m.title AS module_name
      FROM unlocked_assignments ua
      JOIN module_assignments ma
        ON ma.id = ua.assignment_id
      JOIN modules m
        ON m.id = ma.module_id
      LEFT JOIN assignment_submissions s
        ON s.assignment_id = ma.id
       AND s.student_id = $1
      WHERE ua.student_id = $1
        AND s.id IS NULL
      `,
      [studentId],
    );

    // Notes/video/slides are open while the student hasn't touched the
    // quiz yet (study first), but lock the moment they answer its first
    // question, and stay locked until a submission exists — see
    // hasStudentStartedQuiz/isQuizDoneForLesson. The response still
    // succeeds and still carries the lesson id/title either way, since
    // the quiz tab itself loads through this same endpoint and must
    // never be blocked by its own gate. Omitting the fields server-side
    // (not just hiding them client-side) matters here: the raw
    // lesson_file_url/video_url would otherwise be sitting in the JSON
    // regardless of which tab the student clicked.
    const quizDone = isInstructorPreview ? false : await isQuizDoneForLesson(lessonId, studentId);
    const quizStarted = quizDone ? false : isInstructorPreview ? false : await hasStudentStartedQuiz(lessonId, studentId);
    const resourcesLocked = isInstructorPreview ? false : quizStarted;

    // Compulsory feedback survey gate (services/surveyService.js) — checked
    // on EVERY lesson open, not just the one right after finishing a
    // course, so a student who closes the tab before answering gets
    // asked again the next time they try to open any lesson. Platform
    // feedback is only ever rolled when no course feedback is owed, so
    // the two never both show up in the same visit.
    const pendingFeedback = isInstructorPreview ? null : await getPendingFeedbackCourse(studentId);
    const pendingPlatformFeedback =
      isInstructorPreview || pendingFeedback ? false : await rollPlatformFeedback(studentId);

    res.json({
      success: true,
      id: lesson.id,
      title: lesson.title,
      content: resourcesLocked ? null : lesson.content,
      video_url: resourcesLocked ? null : lesson.video_url,
      lesson_file_url: resourcesLocked ? null : lesson.lesson_file_url,
      resources: resourcesLocked ? [] : (lesson.resources || []),
      resourcesLocked,
      resourcesLockedMessage: resourcesLocked
        ? "You've started the quiz — finish it to unlock the lesson notes, video, and slides."
        : null,

      hasPendingAssignment: pendingRes.rows.length > 0,

      pendingAssignments: pendingRes.rows,

      pendingFeedback,
      pendingPlatformFeedback,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// A study aid, gated the same point the assignment used to unlock at:
// available once every lesson in the module is done, same as the
// assignment, and now actually comes BEFORE it — the assignment itself
// waits for the deck to be watched (services/flashcardProgressService.js).
// Base access (separate from the lesson-completion gate): current
// classroom (live classroom_courses), past classroom
// (student_term_enrollments, same "past course" pattern as
// services/studentCourseAccessService.js), an independent
// self-enrollment (course_enrollments), or an instructor previewing the
// course via "Student View" (getDashboard's previewMode — that flow
// doesn't pass its previewClassroomId through to this endpoint, so this
// checks more broadly: does the requester teach ANY classroom this
// module's course is assigned to). Preview mode skips the
// lesson-completion gate entirely — an instructor has no real progress
// to check, and the point of the preview is seeing the content, not
// simulating the unlock sequence.
exports.getModuleFlashcards = async (req, res) => {
  try {
    const moduleId = req.params.moduleId;
    const studentId = req.user.id;

    const accessRes = await pool.query(
      `SELECT
         EXISTS (
           SELECT 1 FROM classroom_instructors ci
           JOIN classroom_courses cc3 ON cc3.classroom_id = ci.classroom_id
           JOIN modules m ON m.course_id = cc3.course_id
           WHERE m.id = $1 AND ci.instructor_id = $2
         ) AS is_preview,
         EXISTS (
           SELECT 1 FROM modules m
           WHERE m.id = $1
             AND (
               EXISTS (
                 SELECT 1 FROM classroom_courses cc
                 JOIN user_school us ON us.classroom_id = cc.classroom_id
                 WHERE cc.course_id = m.course_id AND us.user_id = $2
                   AND us.role_in_school = 'student' AND us.approved = true
               )
               OR EXISTS (
                 SELECT 1 FROM student_term_enrollments ste
                 JOIN classroom_courses cc2 ON cc2.classroom_id = ste.classroom_id
                 WHERE cc2.course_id = m.course_id AND ste.student_id = $2
               )
               OR EXISTS (
                 SELECT 1 FROM course_enrollments ce WHERE ce.course_id = m.course_id AND ce.user_id = $2
               )
             )
         ) AS has_student_access`,
      [moduleId, studentId]
    );
    const { is_preview: isPreview, has_student_access: hasStudentAccess } = accessRes.rows[0];

    if (!isPreview && !hasStudentAccess) {
      return res.status(403).json({ success: false, message: "Not authorized for this module" });
    }

    if (!isPreview) {
      const lessonsDone = await flashcardProgressService.hasCompletedAllLessons(studentId, moduleId);
      if (!lessonsDone) {
        return res.status(403).json({
          success: false,
          locked: true,
          message: "Finish this module's lessons first to unlock its flashcards.",
        });
      }
    }

    const result = await pool.query(
      `SELECT f.id, f.front_text, f.back_text, f.order_number,
              f.lesson_id, l.title AS lesson_title
       FROM flashcards f
       LEFT JOIN lessons l ON l.id = f.lesson_id
       WHERE f.module_id = $1
       ORDER BY f.order_number`,
      [moduleId]
    );

    const alreadyCompleted = isPreview
      ? false
      : await flashcardProgressService.hasCompletedFlashcards(studentId, moduleId);

    res.json({ success: true, flashcards: result.rows, alreadyCompleted });
  } catch (err) {
    console.error("getModuleFlashcards error:", err.message);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// Called once the student has watched every card in the deck (the
// client enforces the per-card forced-reading timers; this just
// records completion and unlocks the assignment if nothing else is
// blocking it). Re-watching an already-completed deck is harmless —
// ON CONFLICT DO NOTHING in markFlashcardsCompleted.
exports.completeModuleFlashcards = async (req, res) => {
  try {
    const moduleId = req.params.moduleId;
    const studentId = req.user.id;

    const hasCards = await flashcardProgressService.hasFlashcards(moduleId);
    if (!hasCards) {
      return res.status(404).json({ success: false, message: "This module has no flashcards." });
    }

    const result = await flashcardProgressService.markFlashcardsCompleted(studentId, moduleId);
    res.json({ success: true, assignmentUnlocked: result.unlocked });
  } catch (err) {
    console.error("completeModuleFlashcards error:", err.message);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

exports.getModuleDetails = async (req, res) => {
  const moduleId = req.params.moduleId;
  const studentId = req.user.id;

  try {
    const infoResult = await pool.query(
      "SELECT * FROM company_info ORDER BY id DESC LIMIT 1"
    );
    const info = infoResult.rows[0] || {};

    const profilePic = req.session.user?.profile_picture || null;
    const walletResult = await pool.query(
      "SELECT wallet_balance2 FROM users2 WHERE id = $1",
      [studentId]
    );
    const walletBalance = walletResult.rows[0]?.wallet_balance2 || 0;
    const moduleRes = await pool.query("SELECT * FROM modules WHERE id = $1 AND archived_at IS NULL", [
      moduleId,
    ]);
    const module = moduleRes.rows[0];
    if (!module) return res.status(404).send("Module not found");

    // Previously missing entirely — any logged-in student could view any
    // module's lesson list by guessing/incrementing the id in this URL,
    // regardless of whether they were ever enrolled in its course. Same
    // three-way access check used by the new /go/module/:id share-link
    // gate (controllers/contentLinkController.js) and by
    // getModuleFlashcards just below. Admin/instructor/teacher accounts
    // skip it (legitimate preview/QA access, same bypass contentLinkController
    // already applies before ever redirecting here) — their own user id
    // was never meant to be checked against course_enrollments at all.
    const role = req.session.user?.role;
    if (!["admin", "instructor", "teacher"].includes(role)) {
      const hasAccess = await studentHasCourseAccess(studentId, module.course_id);
      if (!hasAccess) {
        return res.status(403).send("You don't have access to this module");
      }
    }

    // const lessonsRes = await pool.query(
    //   `SELECT * FROM lessons WHERE module_id = $1 ORDER BY id ASC`,
    //   [moduleId]
    // );

    const lessons = await pool.query(
      `SELECT l.*,
     EXISTS(
       SELECT 1 FROM unlocked_lessons ul
       WHERE ul.student_id=$2 AND ul.lesson_id=l.id
     ) AS unlocked
   FROM lessons l
   WHERE l.module_id=$1 AND l.archived_at IS NULL
   ORDER BY l.id ASC`,
      [moduleId, studentId]
    );

    lessons.rows.forEach((l, idx) => {
      if (idx === 0) l.unlocked = true; // first lesson always unlocked
    });


    res.render("student/moduleDetails", {
      profilePic,
      isLoggedIn: !!req.session.user,
      users: req.session.user,
      info,
      walletBalance,
      subscribed: req.query.subscribed,
      module,
      // lessons: lessonsRes.rows,
      lessons: lessons.rows,
    });
  } catch (err) {
    console.error("Error loading module:", err.message);
    res.status(500).send("Server error");
  }
};

// GET /student/lessons/:lessonId/lab — mirrors getLessonQuiz below, but for
// a lesson-attached lab task (Blockly/Web). Same empty-state shape
// ({success:false, message}) when the lesson has no lab attached.
exports.getLessonLab = async (req, res) => {
  const lessonId = req.params.lessonId;
  const studentId = req.session?.student?.id || req.user?.id;

  try {
    const labRes = await pool.query(
      `SELECT * FROM lesson_labs WHERE lesson_id = $1 ORDER BY id DESC LIMIT 1`,
      [lessonId]
    );
    const lab = labRes.rows[0];
    if (!lab) {
      return res.json({ success: false, message: "No lab task for this lesson" });
    }

    let status = "not_started";
    let grade = null;
    let attempts = [];
    let submissionCount = 0;
    if (studentId) {
      const projectRes = await pool.query(
        `SELECT id, status FROM lab_projects WHERE lab_id = $1 AND student_id = $2`,
        [lab.id, studentId]
      );
      const project = projectRes.rows[0];
      if (project) {
        status = project.status === "submitted" ? "submitted" : "in_progress";

        // How many times this has been AI-graded (controllers/labController.js's
        // MAX_LAB_SUBMISSIONS cap) — shown next to the status badge.
        const subCountRes = await pool.query(
          "SELECT COUNT(*) FROM lab_submissions WHERE project_id = $1",
          [project.id]
        );
        submissionCount = parseInt(subCountRes.rows[0].count, 10);

        if (status === "submitted") {
          // Every AI grading pass (controllers/labController.js's
          // gradeLessonLabSubmission inserts a new row per submission, so
          // resubmitting keeps full history) — the displayed "score" is
          // the average across all of them, not just the latest, with
          // the individual attempts also returned so the student can see
          // the breakdown. Feedback stays the latest attempt's own text —
          // averaging free-text feedback doesn't mean anything.
          const submissionsRes = await pool.query(
            `SELECT score, feedback, submitted_at FROM lab_submissions
             WHERE project_id = $1 ORDER BY submitted_at ASC`,
            [project.id]
          );
          attempts = submissionsRes.rows;
          if (attempts.length > 0) {
            const scored = attempts.filter((a) => a.score !== null);
            const averageScore = scored.length
              ? Math.round(scored.reduce((sum, a) => sum + a.score, 0) / scored.length)
              : null;
            grade = {
              score: averageScore,
              feedback: attempts[attempts.length - 1].feedback,
            };
          }
        }
      }
    }

    res.json({ success: true, lab, status, grade, attempts, submissionCount });
  } catch (err) {
    console.error("getLessonLab error:", err.message);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// Mirrors MAX_LAB_SUBMISSIONS in controllers/labController.js — same
// "first attempt + 2 retakes" cap, kept separate since quizzes and lab
// tasks are unrelated features that happen to agree on the number.
const MAX_QUIZ_ATTEMPTS = 3;

exports.getLessonQuiz = async (req, res) => {
  const lessonId = req.params.id;
  // const lessonId = req.params.lessonId;
  const studentId = req.session?.student?.id || req.user?.id;
  const isRetake = req.query.retake === "true" || req.query.retake === "1";
  let attemptCount = 0;
  let lastSubmissionTime = null;

  try {
    // 1️⃣ Get quiz for this lesson
    const quizRes = await pool.query(
      `SELECT id FROM quizzes WHERE lesson_id = $1`,
      [lessonId]
    );
    if (quizRes.rows.length === 0) {
      return res.json({
        success: false,
        message: "No quiz found for this lesson",
      });
    }
    const quizId = quizRes.rows[0].id;

    // 2️⃣ Check if student already submitted
    if (studentId) {
      const subRes = await pool.query(
        `SELECT score, passed, review_data, created_at,
                (SELECT COUNT(*) FROM quiz_submissions WHERE quiz_id = $1 AND student_id = $2) AS attempt_count
         FROM quiz_submissions
         WHERE quiz_id = $1 AND student_id = $2
         ORDER BY created_at DESC
         LIMIT 1`,
        [quizId, studentId]
      );
      attemptCount = subRes.rows[0] ? parseInt(subRes.rows[0].attempt_count, 10) : 0;
      lastSubmissionTime = subRes.rows[0]?.created_at || null;

      // A retake the student already started (answered at least one
      // question live) but hasn't resubmitted yet — e.g. they clicked
      // Retake, answered a few questions, then refreshed the page. A
      // plain reload (isRetake false) must resume THAT in-progress
      // attempt, not show the old summary again or charge coins a
      // second time — both branches below are skipped for it, falling
      // straight through to the "fetch fresh questions" code, which
      // restores its answers via the same since-last-submission-scoped
      // progress query used for a first-ever attempt.
      let hasInProgressRetake = false;
      if (subRes.rows.length > 0 && lastSubmissionTime) {
        const inProgressRes = await pool.query(
          `SELECT 1 FROM quiz_answer_checks qac
           JOIN quiz_questions qq ON qac.question_id = qq.id
           WHERE qac.student_id = $1 AND qq.quiz_id = $2 AND qac.checked_at > $3
           LIMIT 1`,
          [studentId, quizId, lastSubmissionTime]
        );
        hasInProgressRetake = inProgressRes.rows.length > 0;
      }

      if (subRes.rows.length > 0 && !isRetake && !hasInProgressRetake) {
        const sub = subRes.rows[0];
        let reviewData = sub.review_data;

        // 🔑 Ensure it's parsed into an array
        if (typeof reviewData === "string") {
          try {
            reviewData = JSON.parse(reviewData);
          } catch (err) {
            console.error("❌ Could not parse review_data JSON:", err.message);
            reviewData = [];
          }
        }

        // Every attempt's own score, oldest first — the summary shows
        // the LATEST attempt's score/review up top (sub, above) but an
        // average + per-attempt breakdown at the bottom once there's
        // more than one, same convention as the lab task's attempts
        // array (controllers/studentController.js's getLessonLab).
        const allAttemptsRes = await pool.query(
          `SELECT score, created_at FROM quiz_submissions
           WHERE quiz_id = $1 AND student_id = $2
           ORDER BY created_at ASC`,
          [quizId, studentId]
        );
        const attempts = allAttemptsRes.rows;
        const averageScore = attempts.length
          ? Math.round(attempts.reduce((sum, a) => sum + a.score, 0) / attempts.length)
          : null;

        return res.json({
          success: true,
          alreadySubmitted: true,
          score: sub.score,
          passed: sub.passed,
          reviewData, // ✅ always array now
          submissionCount: attemptCount,
          maxAttempts: MAX_QUIZ_ATTEMPTS,
          attempts,
          averageScore,
          feedback:
            sub.score >= 80
              ? "🌟 Excellent work! You clearly understood this lesson."
              : sub.score >= 50
              ? "👍 Good attempt. Review the explanations for the wrong answers."
              : "📘 Don’t worry! Revisit the lesson content and try again.",
        });
      }

      // A retake of an already-submitted quiz costs coins (hints/50-50
      // follow the same spendCoins-then-{success:false} pattern — see
      // useQuizHint above). Falls through to the "fetch fresh questions"
      // branch below on success, exactly like a first-ever attempt —
      // checkQuizAnswer's answer-check already scopes "this attempt" to
      // everything checked AFTER the last quiz_submissions row, so no
      // separate attempt counter is needed once a new submission lands.
      // Capped at MAX_QUIZ_ATTEMPTS total (first attempt + retakes),
      // mirroring the lab task's MAX_LAB_SUBMISSIONS — checked BEFORE
      // charging coins so a student can never pay for a retake they're
      // not allowed to take.
      if (subRes.rows.length > 0 && isRetake && !hasInProgressRetake) {
        if (attemptCount >= MAX_QUIZ_ATTEMPTS) {
          return res.json({
            success: false,
            maxAttemptsReached: true,
            submissionCount: attemptCount,
            maxAttempts: MAX_QUIZ_ATTEMPTS,
            message: `You've used all ${MAX_QUIZ_ATTEMPTS} attempts for this quiz.`,
          });
        }
        const newBalance = await spendCoins(studentId, QUIZ_RETAKE_COST, "Quiz retake");
        if (newBalance === null) {
          return res.json({ success: false, notEnoughCoins: true, message: "Not enough coins." });
        }
      }
    }

    // 2️⃣.5 Not yet submitted — before handing out fresh questions,
    // check whether this lesson's course is locked (previous classroom,
    // or an ended term never reactivated). No point letting a student
    // spend time answering a quiz that submitLessonQuiz will 403 on.
    const quizCourseId = await getCourseIdForLesson(lessonId);
    if (await isCourseLocked(studentId, quizCourseId)) {
      return res.json({
        success: false,
        locked: "previous_course",
        message:
          "This course is from a previous term and is now view-only — you can no longer take new quizzes in it.",
      });
    }
    const quizLockingTermId = await findLockingTermId(studentId, quizCourseId);
    if (quizLockingTermId) {
      return res.json({
        success: false,
        locked: "term_ended",
        termId: quizLockingTermId,
        message:
          "The term you were enrolled in for this course has ended. Ask your school to reactivate it, or pay to reactivate it yourself from your wallet, to continue.",
      });
    }

    // 2️⃣.6 Classroom students: gate on this student's own progress
    // (unlocked_lessons) AND the instructor having released this lesson
    // to the whole class — same pairing as viewLesson. Independent
    // students have no classroom and skip this entirely.
    const quizClassroomId = await classroomPacingService.getStudentClassroomId(studentId);
    if (quizClassroomId) {
      const individuallyUnlockedRes = await pool.query(
        `SELECT 1 FROM unlocked_lessons WHERE student_id = $1 AND lesson_id = $2`,
        [studentId, lessonId]
      );
      if (individuallyUnlockedRes.rows.length === 0) {
        return res.json({ success: false, locked: "not_unlocked", message: "Complete the previous lesson first." });
      }
      const releasedToClass = await classroomPacingService.isLessonAvailableToClassroom(quizClassroomId, lessonId);
      if (!releasedToClass) {
        return res.json({ success: false, locked: "not_released", message: "Your instructor hasn't made this lesson available yet." });
      }
    }

    // 3️⃣ Otherwise, fetch quiz questions
    const questionsRes = await pool.query(
      `SELECT id, question, question_type, options, question_image_url, option_images
       FROM quiz_questions
       WHERE quiz_id = $1
       ORDER BY id ASC`,
      [quizId]
    );

    if (questionsRes.rows.length === 0) {
      return res.json({
        success: false,
        message: "No quiz questions found for this lesson",
      });
    }

    const questions = questionsRes.rows.map((q) => {
      let options = [];
      if (q.options) {
        if (Array.isArray(q.options)) {
          options = q.options;
        } else if (typeof q.options === "string") {
          options = q.options.split(",").map((opt) => opt.trim());
        }
      }
      return { ...q, options };
    });

    // In-progress answers from BEFORE a reload — scoped to checks made
    // AFTER the student's last submission (same "since last submission"
    // boundary checkQuizAnswer uses), not just "ever for this question".
    // Without this, a retake restored the PREVIOUS attempt's answers as
    // already-checked/locked instead of starting blank — quiz_questions
    // rows are reused across attempts, so an unscoped query here can't
    // tell a fresh retake's empty progress apart from the old attempt's
    // finished one. For a genuinely first-ever attempt (no submission
    // yet), lastSubmissionTime is null and every check ever made counts,
    // same as before. The client uses this to redraw each already-checked
    // question exactly as it was (locked, correct/incorrect shown) and
    // resume at the first still-unanswered one — previously this was lost
    // on every refresh, and worse, re-submitting a restored-as-blank
    // question that the server still considered checked failed with no
    // explanation.
    const progress = {};
    if (studentId) {
      const progressSinceTime = lastSubmissionTime || new Date(0);
      const checksRes = await pool.query(
        `SELECT question_id, answer, was_correct
         FROM quiz_answer_checks
         WHERE student_id = $1 AND question_id = ANY($2::int[]) AND checked_at > $3`,
        [studentId, questions.map((q) => q.id), progressSinceTime]
      );
      checksRes.rows.forEach((row) => {
        progress[row.question_id] = { answer: row.answer, isCorrect: row.was_correct };
      });
    }

    return res.json({
      success: true,
      alreadySubmitted: false,
      questions,
      progress,
      submissionCount: attemptCount,
      maxAttempts: MAX_QUIZ_ATTEMPTS,
    });
  } catch (err) {
    console.error("Error fetching quiz:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

exports.submitLessonQuiz = async (req, res) => {
  try {
    const { lessonId, answers } = req.body;
    const studentId =
      req.session?.student?.id || req.user?.id || req.body.studentId;
    // Instructor Student View preview — the quiz is fully interactive
    // (real scoring/AI feedback, same response shape) but nothing below
    // persists: no quiz_submissions row, no XP/coins, no lesson unlock,
    // no parent email, no AI mastery-signal call. Never true for a real
    // student session.
    const isInstructorPreview = req.session?.user?.role === "instructor";

    if (!lessonId || !answers) {
      return res.status(400).json({
        success: false,
        message: "Lesson ID and answers are required.",
      });
    }
    if (!studentId) {
      return res.status(400).json({
        success: false,
        message: "Student ID missing. Please log in again.",
      });
    }

    const lockedCourseId = await getCourseIdForLesson(lessonId);
    if (await isCourseLocked(studentId, lockedCourseId)) {
      return res.status(403).json({
        success: false,
        message:
          "This course is from a previous term and is now view-only — you can no longer submit quizzes in it.",
      });
    }
    const lockingTermId = await findLockingTermId(studentId, lockedCourseId);
    if (lockingTermId) {
      return res.status(403).json({
        success: false,
        locked: "term_ended",
        termId: lockingTermId,
        message:
          "The term you were enrolled in for this course has ended. Ask your school to reactivate it, or pay to reactivate it yourself from your wallet, to continue.",
      });
    }

    // Classroom students: gate on this student's own progress
    // (unlocked_lessons) AND the instructor having released this lesson
    // to the whole class — same pairing as viewLesson/getLessonQuiz.
    // Independent students have no classroom and skip this entirely.
    const submitClassroomId = await classroomPacingService.getStudentClassroomId(studentId);
    if (submitClassroomId) {
      const individuallyUnlockedRes = await pool.query(
        `SELECT 1 FROM unlocked_lessons WHERE student_id = $1 AND lesson_id = $2`,
        [studentId, lessonId]
      );
      if (individuallyUnlockedRes.rows.length === 0) {
        return res.status(403).json({ success: false, locked: "not_unlocked", message: "Complete the previous lesson first." });
      }
      const releasedToClass = await classroomPacingService.isLessonAvailableToClassroom(submitClassroomId, lessonId);
      if (!releasedToClass) {
        return res.status(403).json({ success: false, locked: "not_released", message: "Your instructor hasn't made this lesson available yet." });
      }
    }

    // ✅ Fetch lesson content
    const lessonRes = await pool.query(
      `SELECT id, title, content FROM lessons WHERE id=$1`,
      [lessonId],
    );
    if (lessonRes.rows.length === 0) {
      return res
        .status(404)
        .json({ success: false, message: "Lesson not found" });
    }
    const lesson = lessonRes.rows[0];

    // ✅ Find the quiz for this lesson
    const quizRes = await pool.query(
      `SELECT id FROM quizzes WHERE lesson_id=$1`,
      [lessonId],
    );
    if (quizRes.rows.length === 0) {
      return res.json({
        success: false,
        message: "No quiz found for this lesson",
      });
    }
    const quizId = quizRes.rows[0].id;

    // Hard cap at MAX_QUIZ_ATTEMPTS total (first attempt + retakes) —
    // checked here, before any scoring/AI-feedback work runs, so a
    // direct repeated POST to this endpoint (skipping the coin-gated
    // getLessonQuiz?retake=true step entirely) can't rack up unlimited
    // free attempts. Mirrors labController.js's submitProject check.
    const attemptCountRes = await pool.query(
      "SELECT COUNT(*) FROM quiz_submissions WHERE quiz_id = $1 AND student_id = $2",
      [quizId, studentId]
    );
    const attemptCountSoFar = parseInt(attemptCountRes.rows[0].count, 10);
    if (attemptCountSoFar >= MAX_QUIZ_ATTEMPTS) {
      return res.status(403).json({
        success: false,
        maxAttemptsReached: true,
        submissionCount: attemptCountSoFar,
        message: `You've used all ${MAX_QUIZ_ATTEMPTS} attempts for this quiz.`,
      });
    }

    // ✅ Fetch quiz questions
    const qRes = await pool.query(
      `SELECT qq.id, qq.question, qq.options, qq.correct_option,
              qq.question_image_url, qq.option_images
       FROM quiz_questions qq
       WHERE qq.quiz_id = $1
       ORDER BY qq.id ASC`,
      [quizId],
    );
    const questions = qRes.rows;
    if (questions.length === 0) {
      return res.json({ success: false, message: "No quiz questions found" });
    }

    // ✅ Score student answers
    let score = 0;
    const reviewData = [];
    questions.forEach((q) => {
      console.log("Question ID:", q.id);

      console.log("Student Answer:", answers[q.id]);
      // const yourAnswer = answers[`q${q.id}`] || "";
      const yourAnswer =
        answers[q.id] ?? answers[String(q.id)] ?? answers[`q${q.id}`] ?? "";
      const isCorrect =
        yourAnswer.toString().trim().toLowerCase() ===
        q.correct_option.toString().trim().toLowerCase();

      if (isCorrect) score++;

      // Snapshot question_image_url/options/option_images AS THEY WERE
      // at submission time, same as question/correct_option just below —
      // review_data is a frozen historical record, not something that
      // should change if an admin edits the question/images later. See
      // the matching comment on the quiz_questions.question_image_url
      // migration in models/initTables.js for why these columns exist.
      reviewData.push({
        id: q.id,
        question: q.question,
        yourAnswer,
        correctAnswer: q.correct_option,
        isCorrect,
        options: q.options || null,
        questionImageUrl: q.question_image_url || null,
        optionImages: q.option_images || null,
      });
    });

    const percent = Math.round((score / questions.length) * 100);

    // ✅ AI Prompt WITH lesson content
    //     const feedbackPrompt = `
    // You are an AI tutor. Use the following LESSON CONTENT to explain quiz answers:

    // "${lesson.content}"

    // Now here is a student's quiz attempt for the lesson "${lesson.title}":

    // ${reviewData
    //   .map(
    //     (r) => `
    // QuestionId: ${r.id}
    // Question: ${r.question}
    // Student answered: ${r.yourAnswer || "No answer"}
    // Correct answer: ${r.correctAnswer}
    // Result: ${r.isCorrect ? "✅ Correct" : "❌ Wrong"}
    // `
    //   )
    //   .join("\n\n")}

    // TASK:
    // For EACH question (correct OR wrong):
    // - Use the QuestionId from above in the JSON.
    // - If correct → give a short reinforcement explanation.
    // - If wrong → explain why their answer is incorrect AND what the correct answer means.
    // - Base explanations on the LESSON CONTENT.
    // - Be supportive.

    // OUTPUT:
    // Return only valid JSON in this format:
    // [
    //   { "questionId": 12, "feedback": "..." },
    //   { "questionId": 15, "feedback": "..." }
    // ]
    // `;

    const feedbackPrompt = `
You are an AI tutor. Give short, simple feedback for each quiz question.

Do NOT restate the lesson.  
Do NOT repeat the questions in detail.  
Do NOT write short explanations.

For each item, return JSON like this:
[
  { "questionId": 1, "feedback": "…" }
]

Student quiz review:
${JSON.stringify(reviewData, null, 2)}
`;

    let perQuestionFeedback = [];
    try {
      const raw = await askTutor({ question: feedbackPrompt });
      const jsonMatch = raw.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        perQuestionFeedback = JSON.parse(jsonMatch[0]);
      }
    } catch (err) {
      console.error("AI feedback error:", err.message);
    }

    // ✅ Attach AI feedback
    reviewData.forEach((r) => {
      const fb = perQuestionFeedback.find((f) => f.questionId == r.id);
      r.feedback = fb
        ? fb.feedback
        : r.isCorrect
          ? "✅ Correct! Great understanding."
          : "❌ Incorrect. Review the lesson content.";
    });
    
    // Quiz XP is only ever awarded once per (quiz, student) — reuses the
    // attemptCountSoFar computed above (before the cap check), since
    // that insert always succeeds (retakes are allowed up to the cap)
    // unlike the old user_lesson_progress gate this replaces. Same
    // pattern already used for the lab's own isFirstSubmission
    // (controllers/labController.js).
    const isFirstQuizAttempt = attemptCountSoFar === 0;

    const submissionRes = isInstructorPreview
      ? { rows: [{ id: null }] }
      : await pool.query(
        `INSERT INTO quiz_submissions (quiz_id, student_id, score, passed, review_data)
        VALUES ($1,$2,$3,$4,$5)
        RETURNING id`,
        [quizId, studentId, percent, percent >= 50, JSON.stringify(reviewData)]
      );

    if (!isInstructorPreview) {
      portfolioService.maybeRefreshSummary(studentId).catch((err) =>
        console.error("Quiz-submit portfolio refresh failed:", err.message)
      );
    }

    // Every attempt's own score, oldest first, including the one just
    // inserted above — same average + breakdown shown on a later
    // getLessonQuiz reload, computed fresh here so the result screen
    // right after submitting already has it (see "Every attempt's own
    // score" above for why this mirrors the lab task's attempts array).
    // In preview, nothing was inserted, so this is just the one
    // in-memory attempt rather than a real query.
    const allQuizAttempts = isInstructorPreview
      ? [{ score: percent, created_at: new Date() }]
      : (
        await pool.query(
          `SELECT score, created_at FROM quiz_submissions
           WHERE quiz_id = $1 AND student_id = $2
           ORDER BY created_at ASC`,
          [quizId, studentId]
        )
      ).rows;
    const quizAverageScore = allQuizAttempts.length
      ? Math.round(allQuizAttempts.reduce((sum, a) => sum + a.score, 0) / allQuizAttempts.length)
      : null;

    let xpGained = 0;
    let levelUp = false;
    let bossBattleCoins = 0;
    if (isFirstQuizAttempt && !isInstructorPreview) {
      const awarded = await awardXp(studentId, 10, `Completed quiz for lesson ${lessonId}`);
      xpGained = awarded.xpGained;
      levelUp = awarded.levelUp;

      // Small coin bonus on a passing FIRST attempt only — feeds the
      // front-end's opt-in "⚔️ Boss Battle" results reskin (dashboard.ejs's
      // openQuizResultModal), gated the same way XP is so retaking a quiz
      // can't be used to farm coins.
      if (percent >= 50) {
        bossBattleCoins = 5;
        await awardCoins(studentId, bossBattleCoins, "Boss defeated (quiz passed)");
      }
    }

    // Unlocking the next lesson now waits for every part THIS lesson
    // actually has, not just the quiz — a lesson with a lab task attached
    // only unlocks once that's submitted too (services/lessonCompletionService.js).
    // Idempotent either way, so it's safe to always call this here even
    // when nothing new happened this time.
    const {
      pendingLab,
      pendingFlashcards,
      nextLessonId,
      nextModuleUnlocked,
      nextModuleId,
      badgeAwarded,
      badgeName,
      badgeImage,
    } = isInstructorPreview
      ? { pendingLab: null, pendingFlashcards: null, nextLessonId: null, nextModuleUnlocked: false, nextModuleId: null, badgeAwarded: false, badgeName: null, badgeImage: null }
      : await maybeUnlockNextLesson(studentId, lessonId);
    const moduleResult = { badgeAwarded, badgeName, badgeImage };

    // Same compulsory survey check as viewLesson, surfaced immediately
    // once this quiz submission finishes off the course's last lesson
    // (or any lesson, really — getPendingFeedbackCourse doesn't care
    // which lesson triggered it, only whether one is owed).
    const pendingFeedback = isInstructorPreview ? null : await getPendingFeedbackCourse(studentId);
    const pendingPlatformFeedback =
      isInstructorPreview || pendingFeedback ? false : await rollPlatformFeedback(studentId);

    const xpAfterRes = await pool.query("SELECT COALESCE(xp, 0) AS xp FROM users2 WHERE id = $1", [studentId]);
    const levelAfter = getLevelForXp(xpAfterRes.rows[0].xp);

    // ✅ Get linked parent (if any) — never looked up in preview, since
    // nothing should be emailed about an instructor's own account.
    const parentRes = isInstructorPreview
      ? { rows: [] }
      : await pool.query(
        `SELECT u.fullname, u.email
          FROM users2 u
          JOIN parent_children pc ON pc.parent_id = u.id
          WHERE pc.child_id = $1
          LIMIT 1`,
        [studentId],
      );

    const parent = parentRes.rows[0];
    try {
      if (parent) {
        const parentEmail = parent.email;
        const parentName = parent.fullname;

        // Optional: student name
        const studentRes = await pool.query(
          `SELECT fullname FROM users2 WHERE id=$1`,
          [studentId],
        );
        const studentName = studentRes.rows[0]?.fullname || "Your child";
        const submissionId = submissionRes.rows[0].id;

        // Create a link to view result
        const resultUrl = `${req.protocol}://${req.get("host")}/parent/quiz/${submissionId}`;

        // Build email HTML
        const message = `
          <div style="font-family:Arial, sans-serif; background:#f4f6f8; padding:20px;">
            <div style="max-width:600px; margin:auto; background:#ffffff; border-radius:10px; overflow:hidden; box-shadow:0 4px 10px rgba(0,0,0,0.1);">

              <div style="background:#007bff; color:#fff; padding:15px; text-align:center;">
                <h2>📊 Quiz Completed</h2>
              </div>

              <div style="padding:20px;">
                <p>Hello <strong>${parentName}</strong>,</p>

                <p><strong>${studentName}</strong> has completed a quiz.</p>

                <div style="background:#f1f5ff; padding:15px; border-radius:8px;">
                  <p><strong>Lesson:</strong> ${lesson.title}</p>
                  <p><strong>Score:</strong> ${percent}%</p>
                  <p>
                    <strong>Status:</strong> 
                    <span style="color:${percent >= 50 ? "green" : "red"};">
                      ${percent >= 50 ? "✅ Passed" : "❌ Failed"}
                    </span>
                  </p>
                </div>

                <h3 style="margin-top:20px;">📝 Quick Summary</h3>

                ${reviewData
                  .slice(0, 3)
                  .map(
                    (q) => `
                  <div style="border-bottom:1px solid #eee; padding:10px 0;">
                    <p><strong>${q.question}</strong></p>
                    <p>${q.isCorrect ? "✅ Correct" : "❌ Wrong"}</p>
                  </div>
                `,
                  )
                  .join("")}

                <div style="text-align:center; margin-top:20px;">
                  <a href="${resultUrl}" style="
                    display:inline-block;
                    padding:12px 20px;
                    background:#28a745;
                    color:#fff;
                    text-decoration:none;
                    border-radius:5px;
                    font-weight:bold;">
                    View Full Result
                  </a>
                </div>

                <p style="margin-top:20px;">Thank you.</p>
              </div>

            </div>
          </div>
          `;

        // ✅ Send email
        // await sendEmail(parentEmail, "QUIZ COMPLETED", message);
        // await sendEmail("jaykirchtechhub@gmail.com", "QUIZ COMPLETED", message);
        await sendEmail(
          [parentEmail, "jaykirchtechhub@gmail.com"],
          "QUIZ COMPLETED",
          message,
        );

        // Option 2 to send the mail separately
        // await Promise.all([
        //   sendEmail(parentEmail, "QUIZ COMPLETED", message),
        //   sendEmail("jaykirchtechhub@gmail.com", "QUIZ COMPLETED", message),
        // ]);
        
      }
    } catch (err) {
      console.error("Error sending parent email:", err.message);
    }

    // Adaptive mastery signal (services/masteryPathService.js) — only
    // fires below/above the remedial/bonus thresholds, so `masterySignal`
    // is null on most submissions; failure here shouldn't fail the quiz
    // result itself.
    let masterySignal = null;
    if (!isInstructorPreview) {
      try {
        const wrongAnswersSummary = reviewData
          .filter((r) => !r.isCorrect)
          .map((r) => `- "${r.question}" — answered "${r.yourAnswer || "(no answer)"}", correct answer was "${r.correctAnswer}"`)
          .join("\n");
        masterySignal = await generateMasterySignal({
          studentId,
          lessonId,
          source: "quiz",
          sourceId: submissionRes.rows[0].id,
          score: percent,
          lessonTitle: lesson.title,
          lessonContext: lesson.content,
          wrongAnswersSummary,
        });
      } catch (err) {
        console.error("generateMasterySignal (quiz) error:", err.message);
      }
    }

    res.json({
      success: true,
      score: percent,
      passed: percent >= 50,
      reviewData,
      masterySignal,
      feedback:
        percent >= 80
          ? "🌟 Excellent work! You clearly understood this lesson."
          : percent >= 50
            ? "👍 Good attempt. Review the explanations for the wrong answers."
            : "📘 Don’t worry! Revisit the lesson content and try again.",
      // badgeAwarded: moduleResult?.badgeAwarded || false

      badgeAwarded: moduleResult?.badgeAwarded || false,
      badgeName: moduleResult?.badgeName || null,
      badgeImage: moduleResult?.badgeImage || null,
      xpEarned: xpGained,
      levelUp,
      newLevel: levelAfter.level,
      newLevelName: levelAfter.name,
      bossBattleCoins,
      nextLessonId,
      nextModuleUnlocked,
      nextModuleId,
      // Set only when this lesson has a lab task the student hasn't
      // submitted yet — the client shows a "Go to Lab Task" button
      // instead of "Next Lesson" (views/student/dashboard.ejs's
      // renderQuizSummary), since nextLessonId is null in that case.
      pendingLab,
      // Set only when this was the module's last lesson AND it has a
      // flashcard deck the student hasn't watched yet — the assignment
      // stays locked until they do (services/flashcardProgressService.js).
      pendingFlashcards,
      // Set whenever the student owes feedback for a finished course —
      // the client shows a blocking survey modal when this is present.
      pendingFeedback,
      // Set when no course feedback was owed and the random platform-
      // feedback roll hit (services/surveyService.js's rollPlatformFeedback).
      pendingPlatformFeedback,
      submissionCount: attemptCountSoFar + 1,
      maxAttempts: MAX_QUIZ_ATTEMPTS,
      attempts: allQuizAttempts,
      averageScore: quizAverageScore,
    });
  } catch (err) {
    console.error("Quiz submit error:", err.message);
    res.status(500).json({ success: false, message: "Failed to submit quiz." });
  }
};

exports.getMyQuizzes = async (req, res) => {
  try {
    const submissions = await pool.query(
      `SELECT qs.id, qs.quiz_id, qs.score, qs.passed, qs.review_data, qs.created_at,
              l.id AS lesson_id, l.title AS lesson_title,
              m.title AS module_title, c.title AS course_title
       FROM quiz_submissions qs
       JOIN quizzes q ON qs.quiz_id = q.id
       JOIN lessons l ON q.lesson_id = l.id
       JOIN modules m ON l.module_id = m.id
       JOIN courses c ON m.course_id = c.id
       WHERE qs.student_id = $1
       ORDER BY qs.created_at DESC`,
      [req.user.id]
    );

    res.json({ success: true, submissions: submissions.rows });
  } catch (err) {
    console.error("Fetch quizzes error:", err.message);
    res.status(500).json({ success: false, message: "Failed to fetch quizzes" });
  }
};

// 📌 Get single quiz submission by ID
exports.getQuizSubmissionById = async (req, res) => {
  try {
    const { id } = req.params;
    const sub = await pool.query(
      `SELECT qs.*, 
              l.title AS lesson_title, l.content AS lesson_content,
              m.title AS module_title, c.title AS course_title
       FROM quiz_submissions qs
       JOIN quizzes q ON qs.quiz_id = q.id
       JOIN lessons l ON q.lesson_id = l.id
       JOIN modules m ON l.module_id = m.id
       JOIN courses c ON m.course_id = c.id
       WHERE qs.id = $1 AND qs.student_id = $2`,
      [id, req.user.id]
    );

    if (sub.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Quiz submission not found" });
    }

    res.json({ success: true, submission: sub.rows[0] });
  } catch (err) {
    console.error("Fetch quiz submission error:", err.message);
    res.status(500).json({ success: false, message: "Failed to load quiz submission" });
  }
};

exports.getLesson = async (req, res) => {
  try {
    const lessonId = req.params.id;
    const lesson = await Lesson.findByPk(lessonId); // or your DB query
    if (!lesson) return res.status(404).json({ error: "Lesson not found" });

    res.json({
      id: lesson.id,
      title: lesson.title,
      video_url: lesson.video_url,
      content: lesson.content,
      has_quiz: !!lesson.quiz_id,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to load lesson." });
  }
};

const FREE_DAILY_AI_QUESTIONS = 5;
const EXTRA_AI_QUESTION_COST = 3;

exports.askAITutor = async (req, res) => {
  try {
    const userId = req.user?.id || req.session.user?.id;
    const { question, lessonId, labContext } = req.body;

    // ai_tutor_logs previously existed but nothing ever wrote to it — now
    // doubles as both the usage log and the free-daily-cap counter, since
    // there was no rate limiting on this endpoint before Coins needed one.
    const usageCountRes = await pool.query(
      `SELECT COUNT(*) FROM ai_tutor_logs WHERE user_id = $1 AND created_at::date = CURRENT_DATE`,
      [userId]
    );
    const usedToday = parseInt(usageCountRes.rows[0].count, 10);

    let coinsBalanceAfterSpend = null;
    if (usedToday >= FREE_DAILY_AI_QUESTIONS) {
      const newBalance = await spendCoins(userId, EXTRA_AI_QUESTION_COST, "Extra AI tutor question");
      if (newBalance === null) {
        return res.json({
          ok: false,
          needsCoins: true,
          message: `You've used today's ${FREE_DAILY_AI_QUESTIONS} free questions and don't have enough coins for more — come back tomorrow!`,
        });
      }
      coinsBalanceAfterSpend = newBalance;
    }

    let lessonContext = "";

    if (lessonId) {
      const ctx = await pool.query(
        `SELECT title, content FROM lessons WHERE id = $1 LIMIT 1`,
        [lessonId]
      );

      if (ctx.rows[0]) {
        const { title, content } = ctx.rows[0];

        // 🧹 Clean HTML tags & limit to 3000 characters
        const cleanText = content
          ? content.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()
          : "";

        const shortText =
          cleanText.length > 3000
            ? cleanText.slice(0, 3000) + "..."
            : cleanText;

        lessonContext = `Lesson Title: ${title}\n\nSummary of Lesson:\n${shortText}`;
      }

      // If this student already left a reflection on this lesson, fold it
      // in — lets the tutor address what they said was still fuzzy instead
      // of re-explaining from scratch. askTutor (utils/ai.js) is stateless
      // per-call, so this is the only way past context reaches it.
      const reflectionRes = await pool.query(
        `SELECT what_clicked, still_fuzzy FROM lesson_reflections WHERE user_id = $1 AND lesson_id = $2`,
        [userId, lessonId]
      );
      const reflection = reflectionRes.rows[0];
      if (reflection && (reflection.what_clicked || reflection.still_fuzzy)) {
        lessonContext += `\n\nThe student previously reflected on this lesson: ${
          reflection.what_clicked ? `what clicked for them was "${reflection.what_clicked}". ` : ""
        }${reflection.still_fuzzy ? `What's still fuzzy for them: "${reflection.still_fuzzy}".` : ""}`;
      }
    } else if (labContext && typeof labContext === "object" && labContext.code) {
      // 🧩 Coding-lab question (Web Lab / Blockly Lab AI tutor widget) —
      // no lessonId here, the student is asking about their in-progress
      // project instead of a lesson. Same free-question cap/coin cost
      // above, just a different context string handed to askTutor.
      const labTypeLabel =
        labContext.labType === "blockly"
          ? "Blockly (block-based, Scratch-style) visual programming lab"
          : "Web Development lab (HTML/CSS/JS)";
      const code = String(labContext.code).slice(0, 4000);
      lessonContext = `The student is working in the ${labTypeLabel}, not a lesson. Here is their current project code/blocks:\n\n${code}`;
    }

    const userName = req.session?.user?.fullname || "Student";

    // ✅ Now ask the tutor safely
    const answer = await askTutor({ question, lessonContext, userName });

    await pool.query(
      `INSERT INTO ai_tutor_logs (user_id, lesson_id, question, answer) VALUES ($1, $2, $3, $4)`,
      [userId, lessonId || null, question || null, answer || null]
    );

    res.json({
      ok: true,
      answer,
      coinsSpent: coinsBalanceAfterSpend !== null ? EXTRA_AI_QUESTION_COST : 0,
      coins: coinsBalanceAfterSpend,
    });
  } catch (e) {
    console.error("AI tutor error:", e.message);
    res.status(500).json({ ok: false, error: "Tutor is unavailable." });
  }
};

// Adaptive mastery signals (services/masteryPathService.js) — powers the
// dashboard's "Recommended for you" widget.
exports.getMasterySignals = async (req, res) => {
  try {
    const studentId = req.session?.user?.id || req.user?.id;
    if (!studentId) return res.status(401).json({ success: false });

    const signals = await getOpenMasterySignals(studentId);
    res.json({ success: true, signals });
  } catch (err) {
    console.error("getMasterySignals error:", err.message);
    res.status(500).json({ success: false });
  }
};

exports.dismissMasterySignalRoute = async (req, res) => {
  try {
    const studentId = req.session?.user?.id || req.user?.id;
    if (!studentId) return res.status(401).json({ success: false });

    const ok = await dismissMasterySignal(studentId, req.params.id);
    if (!ok) return res.status(404).json({ success: false, message: "Signal not found" });
    res.json({ success: true });
  } catch (err) {
    console.error("dismissMasterySignalRoute error:", err.message);
    res.status(500).json({ success: false });
  }
};

exports.viewAssignment = async (req, res) => {
  try {
    const assignmentId = parseInt(req.params.id);
    const studentId = req.session.user?.id; // adjust if you use JWT or req.user

    if (isNaN(assignmentId)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid assignment ID" });
    }

    // ✅ Fetch assignment
    const result = await pool.query(
      `SELECT ma.*, m.title AS module_title, c.title AS course_title
       FROM module_assignments ma
       JOIN modules m ON ma.module_id = m.id
       JOIN courses c ON m.course_id = c.id
       WHERE ma.id = $1`,
      [assignmentId]
    );

    if (result.rows.length === 0) {
      return res
        .status(404)
        .json({ success: false, message: "Assignment not found" });
    }
    const assignment = result.rows[0];

    // Fetch Assignment Guide
    const guideRes = await pool.query(
        `SELECT *
        FROM learning_guides
        WHERE guide_type='assignment'
        LIMIT 1`
    );

    const assignmentGuide = guideRes.rows[0] || null;

    // ✅ Check if student already submitted
    const subRes = await pool.query(
      `SELECT id, description, file_url, score, total, grade, criteria, ai_feedback, created_at
      FROM assignment_submissions
      WHERE assignment_id = $1 AND student_id = $2
      ORDER BY created_at DESC LIMIT 1`,
          [assignmentId, studentId]
    );

    if (subRes.rows.length > 0) {
      // already submitted
      return res.json({
        success: true,
        submitted: true,
        assignment: {
          id: assignment.id,
          title: assignment.title,
          instructions: assignment.instructions,
          due_date: assignment.due_date,
          module_title: assignment.module_title,
          course_title: assignment.course_title,
        },
        guide: assignmentGuide,
        submission: subRes.rows[0],
      });
    }

    // no submission yet
    res.json({
      success: true,
      submitted: false,
      assignment: {
        id: assignment.id,
        title: assignment.title,
        instructions: assignment.instructions,
        due_date: assignment.due_date,
        module_title: assignment.module_title,
        course_title: assignment.course_title,
      },
      guide: assignmentGuide
    });
  } catch (err) {
    console.error("View assignment error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

exports.submitAssignment = async (req, res) => {
  try {
    const assignmentId = req.params.assignmentId || req.body.assignmentId;
    const { checkAndCompleteModule } = require("../services/moduleCompletionService");

    let studentId =
      req.session?.student?.id || req.user?.id || req.body.studentId;
    const { description } = req.body;
    const file = req.file ? req.file.path : null; // multer file path

    if (!assignmentId || !description) {
      return res.status(400).json({
        success: false,
        message: "Assignment ID and description are required.",
      });
    }
    if (!studentId) {
      return res.status(400).json({
        success: false,
        message: "Student ID missing. Please log in again.",
      });
    }

    // ✅ Check assignment exists
    const aRes = await pool.query(
      `SELECT id, title, instructions 
       FROM module_assignments 
       WHERE id=$1`,
      [assignmentId]
    );
    if (aRes.rows.length === 0) {
      return res
        .status(404)
        .json({ success: false, message: "Assignment not found." });
    }
    const assignment = aRes.rows[0];

    // ✅ Save submission (ungraded first)
    const save = await pool.query(
      `INSERT INTO assignment_submissions (assignment_id, student_id, description, file_url)
       VALUES ($1,$2,$3,$4) RETURNING *`,
      [assignmentId, studentId, description, file]
    );
    const submission = save.rows[0];

    // ✅ AI grading
    const gradingPrompt = `
You are an AI tutor grading a student's assignment.

--- ASSIGNMENT INSTRUCTIONS ---
${assignment.instructions}

Inside the instructions, the "Evaluation Criteria" or "Marking Scheme" is described.
Extract those criteria and use them as the official rubric and be a bit more detailed and easy on the grading of their submissions.

--- STUDENT SUBMISSION ---
"${description}"

--- TASK ---
1. Parse the evaluation criteria from the assignment instructions.
2. Check how well the student's submission meets each criterion don't be too harsh and strict with the grading, if the studnet didn't give full detailed still pass them for giveing some level of information.
3. Assign a score for EACH criterion (out of its allocated weight).
4. Sum up the weighted scores to a total (0–100).
5. Assign a grade:
   - A (90–100)
   - B (75–89)
   - C (60–74)
   - D (40–59)
   - F (<40)
6. Provide constructive feedback (3–5 sentences), explaining strengths and weaknesses.

--- OUTPUT FORMAT ---
Return ONLY valid JSON, e.g.:

{
  "criteria": {
    "Theoretical answers": 10,
    "Correct use of interface & tools": 0,
    "Part creation and arrangement": 0,
    "Obstacle Step build": 0,
    "Use of colors and materials": 0,
    "Proper saving and submission": 0
  },
  "total": 10,
  "grade": "F",
  "feedback": "The submission does not follow the required structure..."
}
`;

    let total = null,
      grade = null,
      feedbackText = null,
      criteria = null;

    try {
      const raw = await askTutor({ question: gradingPrompt });
      console.log("AI Raw Response:", raw);

      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        total = parsed.total ?? null;
        grade = parsed.grade ?? null;
        feedbackText = parsed.feedback ?? null;
        criteria = parsed.criteria ?? null;
      }

      if (!feedbackText) {
        feedbackText =
          "Your assignment was graded, but detailed feedback was not generated.";
      }
    } catch (err) {
      console.error("AI grading failed:", err.message);
      feedbackText =
        "AI grading unavailable. Your assignment has been submitted.";
    }

    // ✅ Update submission with grading
    await pool.query(
      `UPDATE assignment_submissions
       SET score=$1, total=$1, grade=$2, ai_feedback=$3, criteria=$4
       WHERE id=$5`,
      [total, grade, feedbackText, criteria ? JSON.stringify(criteria) : null, submission.id]
    );

    await notifyUser(studentId, {
      type: "grade_posted",
      title: "Your assignment was graded",
      message: grade
        ? `${assignment.title} — grade: ${grade}`
        : `${assignment.title} — submitted, AI grading unavailable`,
      url: "/student/dashboard",
    });

    // ✅ Get linked parent
    const parentRes = await pool.query(
      `SELECT u.id, u.fullname, u.email
      FROM users2 u
      JOIN parent_children pc ON pc.parent_id = u.id
      WHERE pc.child_id = $1
      LIMIT 1`,
      [studentId]
    );

    const parent = parentRes.rows[0];

    if (parent && grade) {
      const studentNameRes = await pool.query(`SELECT fullname FROM users2 WHERE id=$1`, [studentId]);
      await notifyUser(parent.id, {
        type: "grade_posted",
        title: `${studentNameRes.rows[0]?.fullname || "Your child"}'s assignment was graded`,
        message: `${assignment.title} — grade: ${grade}`,
        url: "/parent/dashboard",
      });
    }

    try {
      if (parent) {
        const parentEmail = parent.email;
        const parentName = parent.fullname;

        // ✅ Student name
        const studentRes = await pool.query(
          `SELECT fullname FROM users2 WHERE id=$1`,
          [studentId]
        );
        const studentName = studentRes.rows[0]?.fullname || "Your child";

        // ✅ Result link
        const resultUrl = `${req.protocol}://${req.get("host")}/parent/assignment/${submission.id}`;

        // ✅ Email HTML
        const message = `
        <div style="font-family:Arial, sans-serif; background:#f4f6f8; padding:20px;">
          <div style="max-width:600px; margin:auto; background:#fff; border-radius:10px; overflow:hidden; box-shadow:0 4px 10px rgba(0,0,0,0.1);">

            <div style="background:#28a745; color:#fff; padding:15px; text-align:center;">
              <h2>📘 Assignment Submitted</h2>
            </div>

            <div style="padding:20px;">
              <p>Hello <strong>${parentName}</strong>,</p>

              <p><strong>${studentName}</strong> has submitted an assignment.</p>

              <div style="background:#f1f5ff; padding:15px; border-radius:8px;">
                <p><strong>Assignment:</strong> ${assignment.title}</p>
                <p><strong>Score:</strong> ${total ?? "Pending"}%</p>
                <p><strong>Grade:</strong> ${grade ?? "Pending"}</p>
              </div>

              <h3 style="margin-top:20px;">🤖 AI Feedback</h3>
              <p style="background:#f9f9f9; padding:10px; border-radius:6px;">
                ${feedbackText || "No feedback available"}
              </p>

              <div style="text-align:center; margin-top:20px;">
                <a href="${resultUrl}" style="
                  display:inline-block;
                  padding:12px 20px;
                  background:#007bff;
                  color:#fff;
                  text-decoration:none;
                  border-radius:5px;
                  font-weight:bold;">
                  View Full Submission
                </a>
              </div>

              <p style="margin-top:20px;">Thank you.</p>
            </div>

          </div>
        </div>
        `;

        // extra reference email
        const referenceEmail = "jaykirchtechhub@gmail.com";

        // sendEmail's `to` param only fans out to multiple recipients when
        // given a real array — a comma-joined string here was being sent
        // as a single malformed "to" address instead (see utils/sendEmail.js),
        // so this almost certainly never reached the parent.
        const recipients = [parentEmail, referenceEmail].filter(Boolean);

        await sendEmail(recipients, "ASSIGNMENT SUBMITTED", message);
      }
    } catch (err) {
      console.error("Assignment email error:", err.message);
    }

    // 🔥 Get module id from assignment
    const moduleRes = await pool.query(
      `SELECT module_id FROM module_assignments WHERE id=$1`,
      [assignmentId]
    );

    const moduleId = moduleRes.rows[0].module_id;

    // 🔥 Check module completion
    const moduleResult = await checkAndCompleteModule(studentId, moduleId);

    res.json({
      success: true,
      message: "Assignment submitted and graded ✅",
      submissionId: submission.id,
      total,
      grade,
      feedbackText,
      criteria,
      // badgeAwarded: moduleResult?.badgeAwarded || false
      badgeAwarded: moduleResult?.badgeAwarded || false,
      badgeName: moduleResult?.badgeName || null,
      badgeImage: moduleResult?.badgeImage || null
    });

  } catch (err) {
    console.error("Assignment submit error:", err.message);
    res.status(500).json({ success: false, message: "Failed to submit assignment" });
  }
};

exports.getMyAssignments = async (req, res) => {
  try {
    const submissions = await pool.query(
      `SELECT s.id, s.assignment_id, s.description, s.file_url, 
              s.score, s.total, s.grade, s.ai_feedback, s.criteria,
              s.created_at AS submitted_at,
              ma.title AS assignment_title, ma.instructions,
              m.title AS module_title, c.title AS course_title
       FROM assignment_submissions s
       JOIN module_assignments ma ON s.assignment_id = ma.id
       JOIN modules m ON ma.module_id = m.id
       JOIN courses c ON m.course_id = c.id
       WHERE s.student_id = $1
       ORDER BY s.created_at DESC`,
      [req.user.id]
    );

    // ✅ Parse criteria JSON safely
    const rows = submissions.rows.map((r) => ({
      ...r,
      criteria: r.criteria ? JSON.parse(r.criteria) : null,
    }));

    res.json({ success: true, submissions: rows });
  } catch (err) {
    console.error("Fetch submissions error:", err.message);
    res
      .status(500)
      .json({ success: false, message: "Failed to fetch submissions" });
  }
};

exports.getSubmissionById = async (req, res) => {
  try {
    const { id } = req.params;
    const sub = await pool.query(
      `SELECT s.*, 
          ma.title AS assignment_title, ma.instructions,
          m.title AS module_title, c.title AS course_title
       FROM assignment_submissions s
       JOIN module_assignments ma ON s.assignment_id = ma.id
       JOIN modules m ON ma.module_id = m.id
       JOIN courses c ON m.course_id = c.id
       WHERE s.id = $1 AND s.student_id = $2`,
      [id, req.user.id]
    );

    if (sub.rows.length === 0) {
      return res
        .status(404)
        .json({ success: false, message: "Submission not found" });
    }

    const row = sub.rows[0];
    res.json({
      success: true,
      submission: {
        ...row,
        criteria: row.criteria ? JSON.parse(row.criteria) : null, total: row.total,
      },
    });
  } catch (err) {
    console.error("Fetch single submission error:", err.message);
    res
      .status(500)
      .json({ success: false, message: "Failed to load submission" });
  }
};

exports.respondToParentRequest = async (req, res) => {
  const studentId = req.user.id;
  const { requestId, action } = req.body;

  try {
    // Check if request exists and belongs to this student
    const reqRes = await pool.query(
      `SELECT * FROM parent_child_requests WHERE id=$1 AND child_id=$2`,
      [requestId, studentId]
    );
    if (reqRes.rows.length === 0) {
      return res.status(400).send("❌ Invalid request");
    }

    const parentId = reqRes.rows[0].parent_id;

    if (action === "approve") {
      // 1. Update request status
      await pool.query(
        `UPDATE parent_child_requests SET status='approved' WHERE id=$1`,
        [requestId]
      );

      // 2. Create parent-child link
      await pool.query(
        `INSERT INTO parent_children (parent_id, child_id)
         VALUES ($1,$2)
         ON CONFLICT DO NOTHING`,
        [parentId, studentId]
      );

      const studentNameRes = await pool.query(`SELECT fullname FROM users2 WHERE id=$1`, [studentId]);
      await notifyUser(parentId, {
        type: "parent_link_response",
        title: "Link request approved",
        message: `${studentNameRes.rows[0]?.fullname || "Your child"} approved your link request.`,
        url: "/parent/dashboard",
        email: true,
      });
    } else if (action === "reject") {
      await pool.query(
        `UPDATE parent_child_requests SET status='rejected' WHERE id=$1`,
        [requestId]
      );

      const studentNameRes = await pool.query(`SELECT fullname FROM users2 WHERE id=$1`, [studentId]);
      await notifyUser(parentId, {
        type: "parent_link_response",
        title: "Link request declined",
        message: `${studentNameRes.rows[0]?.fullname || "The student"} declined your link request.`,
        url: "/parent/dashboard",
        email: true,
      });
    }

    res.redirect("/student/dashboard?section=profile");
  } catch (err) {
    console.error("Parent request response error:", err.message);
    res.status(500).send("Server error responding to parent request");
  }
};

// Self-service "link your parent" flow (services/parentLinkingService.js)
// — the dashboard prompts for this whenever parentEmailPrompt.needed is
// true (no parent_children row at all yet). Unlike respondToParentRequest
// above, this links immediately — no waiting on the parent to approve.
exports.linkParentEmail = async (req, res) => {
  const studentId = req.user.id;
  const { email } = req.body;

  if (!email || typeof email !== "string") {
    return res.status(400).json({ success: false, message: "Please enter an email address." });
  }

  try {
    const result = await parentLinkingService.linkParentByEmail(studentId, email);
    res.json(result);
  } catch (err) {
    console.error("linkParentEmail error:", err.message);
    res.status(500).json({ success: false, message: "Server error — please try again." });
  }
};

// controllers/studentController.js
exports.getClassroom = async (req, res) => {
  const studentId = req.user.id;

  try {
    // find the student’s classroom
    const classroomRes = await pool.query(
      `SELECT c.id, c.name
       FROM classrooms c
       JOIN user_school us ON c.id = us.classroom_id
       WHERE us.user_id = $1
         AND us.role_in_school = 'student'
         AND us.approved = true
       LIMIT 1`,
      [studentId]
    );
    const classroom = classroomRes.rows[0];
    if (!classroom) return res.send("You are not assigned to a classroom yet.");

    // fetch classmates
    const classmatesRes = await pool.query(
      `SELECT u.id, u.fullname, u.email
       FROM users2 u
       JOIN user_school us ON u.id = us.user_id
       WHERE us.classroom_id = $1
         AND us.role_in_school = 'student'
         AND us.approved = true
         AND u.id != $2`,
      [classroom.id, studentId]
    );

    res.render("student/classroom", {
      classroom,
      classmates: classmatesRes.rows,
      title: "My Classroom",
      layout: "layout",
    });
  } catch (err) {
    console.error("Classroom Error:", err.message);
    res.status(500).send("Server Error");
  }
};

// controllers/studentController.js
exports.getTeacher = async (req, res) => {
  const studentId = req.user.id;

  try {
    // find the student’s classroom
    const classroomRes = await pool.query(
      `SELECT c.id
       FROM classrooms c
       JOIN user_school us ON c.id = us.classroom_id
       WHERE us.user_id = $1
         AND us.role_in_school = 'student'
         AND us.approved = true
       LIMIT 1`,
      [studentId]
    );
    const classroom = classroomRes.rows[0];
    if (!classroom) return res.send("You are not assigned to a classroom yet.");

    // fetch teacher(s) for that classroom
    const teacherRes = await pool.query(
      `SELECT u.id, u.fullname, u.email
       FROM users2 u
       JOIN classroom_teachers ct ON ct.teacher_id = u.id
       WHERE ct.classroom_id = $1`,
      [classroom.id]
    );

    res.render("student/teacher", {
      teachers: teacherRes.rows,
      title: "My Teachers",
      layout: "layout",
    });
  } catch (err) {
    console.error("Teacher Error:", err.message);
    res.status(500).send("Server Error");
  }
};

exports.sendChatMessage = async (req, res) => {
  try {

    const bannedWords = [
      "stupid",
      "idiot",
      "hate",
      "fool",
      "nonsense"
    ]
    const { receiverId, message } = req.body;
    const senderId = req.session.user?.id; // Use logged-in user's ID

    if (!senderId) {
      return res.status(401).json({ success: false, message: "Not logged in" });
    }

    if (!receiverId || !message.trim()) {
      return res.status(400).json({ success: false, message: "Invalid input" });
    }

    const cleanMessage = message.toLowerCase()

    for(const word of bannedWords){

      if(cleanMessage.includes(word)){

        return res.json({
          success:false,
          message:"Your message contains inappropriate words."
        })

      }

    }

    await pool.query(
      `INSERT INTO messages (sender_id, receiver_id, message)
       VALUES ($1, $2, $3)`,
      [senderId, receiverId, message]
    );
    await notifyNewDirectMessage({ senderId, receiverId, message });

    res.json({ success: true, message: "Message sent successfully" });
  } catch (err) {
    console.error("Send chat message error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ✅ Get chat messages (conversation
exports.getChatMessages = async (req, res) => {
  try {
    const receiverId = req.params.receiverId;
    const senderId = req.session.user?.id;

    if (!senderId) {
      return res.status(401).json({ success: false, message: "Not logged in" });
    }

    // 1️⃣ Mark messages as delivered when fetched
    await pool.query(
      `UPDATE messages
       SET is_delivered = TRUE
       WHERE receiver_id = $1 AND sender_id = $2 AND is_delivered = FALSE`,
      [senderId, receiverId]
    );

    // 2️⃣ Fetch all chat messages
    const { rows } = await pool.query(
      `
      SELECT 
        id, sender_id, receiver_id, message, created_at, is_read, is_delivered,
        CASE WHEN sender_id = $1 THEN 'self' ELSE 'other' END AS sender
      FROM messages
      WHERE (sender_id = $1 AND receiver_id = $2)
         OR (sender_id = $2 AND receiver_id = $1)
      ORDER BY created_at ASC
      `,
      [senderId, receiverId]
    );

    // 3️⃣ Optionally mark as read
    await pool.query(
      `UPDATE messages 
       SET is_read = TRUE 
       WHERE receiver_id = $1 AND sender_id = $2 AND is_read = FALSE`,
      [senderId, receiverId]
    );

    res.json(rows);
  } catch (err) {
    console.error("Get chat messages error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

exports.markMessagesAsRead = async (req, res) => {
  try {
    const { receiverId } = req.params;
    const senderId = req.session.user?.id;

    await pool.query(
      `UPDATE messages
       SET is_read = TRUE
       WHERE receiver_id = $1 AND sender_id = $2 AND is_read = FALSE`,
      [senderId, receiverId]
    );

    res.json({ success: true });
  } catch (err) {
    console.error("Mark read error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

exports.sendClassMessage = async (req, res) => {
  try {

    const { classroomId, message } = req.body
    const senderId = req.session.user?.id

    if(!senderId){
      return res.status(401).json({success:false})
    }

    if(!message.trim()){
      return res.status(400).json({success:false})
    }

    // 🔒 Membership check — same "is this student actually in this
    // classroom" pattern used by getClassroomAnnouncements below. Without
    // this, any logged-in student could post into a classroom they aren't
    // enrolled in just by supplying its id.
    const membershipCheck = await pool.query(
      `SELECT 1 FROM user_school WHERE user_id = $1 AND classroom_id = $2 AND role_in_school = 'student'`,
      [senderId, classroomId]
    );
    if (!membershipCheck.rowCount) {
      return res.status(403).json({ success: false, message: "You're not enrolled in this classroom." });
    }

    // 🔇 Check if student is muted
    const muteCheck = await pool.query(
      `SELECT * FROM muted_students
       WHERE classroom_id=$1 AND student_id=$2`,
      [classroomId, senderId]
    )

     /* CHECK CHAT LOCK */

    const classCheck = await pool.query(
      `SELECT chat_locked FROM classrooms WHERE id=$1`,
      [classroomId]
    )

    if(classCheck.rows[0].chat_locked){
      return res.json({
        success:false,
        message:"Chat is locked by instructor"
      })
    }

    if(muteCheck.rows.length > 0){
      return res.json({
        success:false,
        message:"You are muted in this class"
      })
    }

    await pool.query(
      `INSERT INTO class_messages (classroom_id, sender_id, message)
       VALUES ($1,$2,$3)`,
      [classroomId, senderId, message]
    )
    await notifyNewClassMessage({ senderId, classroomId, message });

    res.json({success:true})

  } catch(err){
    console.error("Student class message error:", err)
    res.status(500).json({success:false})
  }
}

exports.getClassMessages = async (req, res) => {
  try {

    const classroomId = req.params.classroomId
    const studentId = req.session.user?.id;
    if (!studentId) {
      return res.status(401).json({ success: false });
    }
    const membershipCheck = await pool.query(
      `SELECT 1 FROM user_school WHERE user_id = $1 AND classroom_id = $2 AND role_in_school = 'student'`,
      [studentId, classroomId]
    );
    if (!membershipCheck.rowCount) {
      return res.status(403).json({ success: false, message: "You're not enrolled in this classroom." });
    }

    const { rows } = await pool.query(
      `
      SELECT 
      cm.message,
      cm.created_at,
      u.fullname,
      u.role,
      u.profile_picture
      FROM class_messages cm
      JOIN users2 u ON u.id = cm.sender_id
      WHERE cm.classroom_id=$1
      ORDER BY cm.created_at ASC
      `,
      [classroomId]
    )

    res.json(rows)

  } catch(err){
    console.error(err)
    res.status(500).json({success:false})
  }
}

// Read-only: classroom-scoped announcements a teacher posted, shown as a
// pinned panel above the class chat. Ownership check is "is this student
// actually in this classroom" via user_school, not classroom_teachers
// (that's the teacher-side check) — any student in the classroom can read.
exports.getClassroomAnnouncements = async (req, res) => {
  try {
    const classroomId = req.params.id;
    const studentId = req.session.user?.id;

    const membershipCheck = await pool.query(
      `SELECT 1 FROM user_school WHERE user_id = $1 AND classroom_id = $2 AND role_in_school = 'student'`,
      [studentId, classroomId]
    );
    if (!membershipCheck.rowCount) {
      return res.status(403).json({ success: false, message: "Not in this classroom" });
    }

    const { rows } = await pool.query(
      `SELECT id, title, message, created_at FROM classroom_announcements
       WHERE classroom_id = $1 ORDER BY created_at DESC`,
      [classroomId]
    );
    res.json(rows);
  } catch (err) {
    console.error("Get classroom announcements error:", err);
    res.status(500).json({ success: false });
  }
};




