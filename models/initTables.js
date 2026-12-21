const pool = require("./db");

async function createTables() {
  try {

    // table for push notifications
    await pool.query(`
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id SERIAL PRIMARY KEY,
        endpoint TEXT NOT NULL,
        keys TEXT NOT NULL
      );
    `);
    // Nullable: existing/anonymous subscriptions stay valid for
    // broadcast-only sends (e.g. new-article alerts). Only subscriptions
    // captured while a student is logged in get a user_id, which is what
    // makes a PERSONALIZED reminder (e.g. "come back and finish your
    // lesson") possible at all — without this there's no way to know
    // which subscription belongs to which student.
    await pool.query(`
      ALTER TABLE push_subscriptions
        ADD COLUMN IF NOT EXISTS user_id INTEGER REFERENCES users2(id) ON DELETE CASCADE;
    `);

    // table for push notifications
    await pool.query(`
      CREATE TABLE IF NOT EXISTS subscriptions (
        id SERIAL PRIMARY KEY,
        endpoint TEXT UNIQUE,
        keys JSONB,
        created_at TIMESTAMP
      );
    `);

    // Arcade play history — one row per completed game, score self-reported
    // by the client (the games are client-rendered canvas/DOM games with no
    // server-side simulation, so there's no way to recompute a score
    // server-side the way a quiz answer can be checked against the DB; the
    // report endpoint applies only loose sanity bounds, not true anti-cheat —
    // documented honestly rather than pretending this is tamper-proof).
    // Backs both the per-game personal-best/leaderboard display and the XP
    // awarded for playing, neither of which existed before this table.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS arcade_plays (
        id SERIAL PRIMARY KEY,
        student_id INTEGER REFERENCES users2(id) ON DELETE CASCADE,
        game_id TEXT NOT NULL,
        difficulty TEXT,
        score INTEGER NOT NULL,
        xp_awarded INTEGER NOT NULL DEFAULT 0,
        played_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_arcade_plays_game_score ON arcade_plays(game_id, score DESC);
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_arcade_plays_student_game ON arcade_plays(student_id, game_id);
    `);
    // Tags a play as coming from a real 1v1 match (services/arcadeMultiplayerService.js)
    // rather than a solo round against the computer — still backs the same
    // per-game leaderboard/personal-best and XP trickle, just distinguishable.
    await pool.query(`
      ALTER TABLE arcade_plays ADD COLUMN IF NOT EXISTS is_multiplayer BOOLEAN NOT NULL DEFAULT false;
    `);

    // One row per ISO week a platform-wide Arcade champion has been
    // awarded (cron/weeklyArcadeChampion.js) — the UNIQUE(week_start) is
    // what makes the job idempotent if it ever reruns the same week.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS arcade_weekly_champions (
        id SERIAL PRIMARY KEY,
        week_start DATE UNIQUE NOT NULL,
        student_id INTEGER REFERENCES users2(id) ON DELETE SET NULL,
        total_xp INTEGER NOT NULL,
        awarded_at TIMESTAMP DEFAULT NOW()
      );
    `);

    // Lightweight online presence for the arcade's "challenge a real
    // player" lobby (services/arcadeMultiplayerService.js) — upserted by a
    // heartbeat ping while a student has the arcade page open; "online"
    // is derived at query time from how recent last_seen_at is, not a
    // stored boolean, so a crashed tab can't get stuck "online" forever.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS arcade_presence (
        user_id INTEGER PRIMARY KEY REFERENCES users2(id) ON DELETE CASCADE,
        last_seen_at TIMESTAMP NOT NULL DEFAULT NOW(),
        status TEXT NOT NULL DEFAULT 'idle'
      );
    `);

    // A single 1v1 challenge/match between two real students, for the
    // networked (non-computer) mode of Tic-Tac-Toe/Connect Four —
    // services/arcadeMultiplayerService.js owns all the game-rule
    // validation; this row is just the authoritative shared state both
    // players' clients poll. board is a JSON-serialized board shaped per
    // game_id (flat 9-cell array for tic-tac-toe, 6x7 nested array for
    // connect-four) since the two games don't share a board shape.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS arcade_matches (
        id SERIAL PRIMARY KEY,
        game_id TEXT NOT NULL,
        player1_id INTEGER NOT NULL REFERENCES users2(id) ON DELETE CASCADE,
        player2_id INTEGER NOT NULL REFERENCES users2(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'pending',
        board JSONB,
        turn_user_id INTEGER REFERENCES users2(id) ON DELETE SET NULL,
        result TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_arcade_matches_players ON arcade_matches(player1_id, player2_id, status);
    `);

    // Instructor-led "everyone plays at once" session (a Kahoot-style class
    // activity, not a 1v1 match) — services/arcadeSessionService.js. One
    // active session per classroom at a time is enforced in the service,
    // not here, since a partial unique index keyed on "no other active row
    // for this classroom" needs a WHERE clause anyway.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS arcade_sessions (
        id SERIAL PRIMARY KEY,
        classroom_id INTEGER NOT NULL REFERENCES classrooms(id) ON DELETE CASCADE,
        game_id TEXT NOT NULL,
        created_by INTEGER REFERENCES users2(id) ON DELETE SET NULL,
        status TEXT NOT NULL DEFAULT 'active',
        started_at TIMESTAMP DEFAULT NOW(),
        ended_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS arcade_session_participants (
        id SERIAL PRIMARY KEY,
        session_id INTEGER NOT NULL REFERENCES arcade_sessions(id) ON DELETE CASCADE,
        student_id INTEGER NOT NULL REFERENCES users2(id) ON DELETE CASCADE,
        score INTEGER NOT NULL DEFAULT 0,
        joined_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(session_id, student_id)
      );
    `);

    // Public email-list sign-up (footer "Subscribe to our newsletter" form)
    // — distinct from push_subscriptions (browser push) and
    // newsletter_recipients (delivery tracking for a campaign already sent
    // to existing platform users). This is the list of outside visitors who
    // asked to hear from us before ever having an account; the footer form
    // used to POST here with nowhere real to land (it pointed at the push
    // endpoint, silently failing), so no email captured through it was ever
    // actually stored anywhere.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS newsletter_subscribers (
        id SERIAL PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        subscribed_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
    `);

    // table for company info
    await pool.query(
      `CREATE TABLE IF NOT EXISTS company_info(
            id SERIAL PRIMARY KEY,
            logo_url TEXT NOT NULL,
            vision TEXT,
            mission TEXT,
            history TEXT,
            hero_image_url TEXT ,
            company_name TEXT NOT NULL,
            marquee_message TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );`
    );

    // Admin-configurable certificate template (utils/generateCertificate.js,
    // views/partials/certificate.html) — NULL means "use the built-in
    // default", so schools that never touch this keep working unchanged.
    await pool.query(`
      ALTER TABLE company_info ADD COLUMN IF NOT EXISTS certificate_background_url TEXT;
      ALTER TABLE company_info ADD COLUMN IF NOT EXISTS certificate_signature_url TEXT;
      ALTER TABLE company_info ADD COLUMN IF NOT EXISTS certificate_signee_name TEXT;
      ALTER TABLE company_info ADD COLUMN IF NOT EXISTS certificate_title TEXT;
    `);

    // Admin-configurable lab economy knobs (controllers/labController.js's
    // createLabProject/remixProject) — how many coins a student spends to
    // start an additional freeform lab project (their first one, created
    // automatically by initProject, is always free) or to remix someone
    // else's published gallery project, and how many coins the ORIGINAL
    // project's owner is paid when someone remixes it (a reward for
    // making something worth reusing). Defaults are a starting point, not
    // a fixed rule — that's the whole point of these being columns here
    // instead of hardcoded constants.
    await pool.query(`
      ALTER TABLE company_info ADD COLUMN IF NOT EXISTS lab_new_project_coin_cost INTEGER DEFAULT 50;
      ALTER TABLE company_info ADD COLUMN IF NOT EXISTS lab_remix_owner_coin_reward INTEGER DEFAULT 20;
    `);

    // table for pending users
    await pool.query(
      `CREATE TABLE IF NOT EXISTS pending_users(
        id SERIAL PRIMARY KEY,
        fullname TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        phone TEXT,
        gender TEXT,
        password TEXT NOT NULL,
        otp_code TEXT,
        otp_expires TIMESTAMP,
        profile_picture TEXT,
        role TEXT DEFAULT 'user',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        dob DATE
        
        )`
    );

    // table for users
    await pool.query(
      `CREATE TABLE IF NOT EXISTS users2(
        id SERIAL PRIMARY KEY,
        fullname TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        phone TEXT,
        gender TEXT,
        password TEXT NOT NULL,
        profile_picture TEXT,
        role TEXT DEFAULT 'user',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        reset_token TEXT,
        reset_token_expires TIMESTAMP,
        dob DATE,
        wallet_balance2 NUMERIC DEFAULT 0,
        xp INTEGER DEFAULT 0,
        child_code TEXT UNIQUE
      )`
    );

  await pool.query(`
    ALTER TABLE users2
    ADD COLUMN IF NOT EXISTS login_type TEXT DEFAULT 'email',
    ADD COLUMN IF NOT EXISTS pin VARCHAR(10),
    ADD COLUMN IF NOT EXISTS avatar_url TEXT,
    ADD COLUMN IF NOT EXISTS avatar_seed TEXT,
    ADD COLUMN IF NOT EXISTS is_lower_primary BOOLEAN DEFAULT false,
    ADD COLUMN IF NOT EXISTS qr_code TEXT,
    ADD COLUMN IF NOT EXISTS classroom_login_enabled BOOLEAN DEFAULT false,
    ADD COLUMN IF NOT EXISTS school_level TEXT,
    ADD COLUMN IF NOT EXISTS login_method TEXT DEFAULT 'email',
    ADD COLUMN IF NOT EXISTS install_prompt_dismissed_at TIMESTAMP;
  `);


    // table for career pathways
    await pool.query(
      `CREATE TABLE IF NOT EXISTS career_pathways(
        id SERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT,
        thumbnail_url TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        target_audience TEXT,
        expected_outcomes TEXT,
        duration_estimate TEXT,
        video_intro_url TEXT,
        show_on_homepage BOOLEAN DEFAULT false
      )`
    );

    // table for courses
    await pool.query(
      `CREATE TABLE IF NOT EXISTS courses (
        id SERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT,
        level TEXT CHECK (level IN ('Beginner', 'Intermediate', 'Advanced')),
        career_pathway_id INTEGER REFERENCES career_pathways(id) ON DELETE SET NULL,
        thumbnail_url TEXT,
        sort_order INTEGER DEFAULT 0,
        amount INTEGER DEFAULT 0,
        created_by TEXT DEFAULT 'admin',
        instructor_id INT REFERENCES users2(id),
        created_at TIMESTAMP DEFAULT NOW(),
        curriculum_url TEXT
      );

      `
    );

    // thumbnail_source distinguishes an auto-generated thumbnail
    // (adminController.createCourse/editCourse generates one via
    // utils/generateThumbnail.js whenever no thumbnail is uploaded) from a
    // content creator's own upload — same idea as modules.badge_source.
    await pool.query(`
      ALTER TABLE courses ADD COLUMN IF NOT EXISTS thumbnail_source TEXT;
    `);

    // curriculum_content — the detailed syllabus, distinct from the short
    // `description` blurb. Already read/written by adminController.js's
    // createCourse/editCourse/downloadCurriculum and edited via a real
    // CKEditor field in views/admin/pathwayCourses.ejs; declared here too
    // (it already existed in live databases, added outside this file)
    // so a fresh database gets it, same as badge_image above.
    await pool.query(`
      ALTER TABLE courses ADD COLUMN IF NOT EXISTS curriculum_content TEXT;
    `);

    // table for transactions
    await pool.query(
      `CREATE TABLE IF NOT EXISTS transactions (
        id SERIAL PRIMARY KEY,
        fullname TEXT,
        email TEXT,
        amount NUMERIC,
        reference TEXT UNIQUE,
        status TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    );

    // Per-user wallet ledger — `transactions` above only records raw
    // Paystack charges (no user_id, no purpose), so it can't answer "what
    // happened to this specific user's wallet." This is the audit trail
    // used by the parent dashboard's wallet/spending history, populated by
    // every existing wallet credit/debit path (self-funding, course
    // enrollment, term reactivation) plus the new parent-funds-child and
    // parent-pays-reactivation flows.
    await pool.query(
      `CREATE TABLE IF NOT EXISTS wallet_transactions (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users2(id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN ('fund', 'parent_fund', 'course_enrollment', 'term_reactivation', 'parent_term_reactivation')),
        direction TEXT NOT NULL CHECK (direction IN ('credit', 'debit')),
        amount NUMERIC NOT NULL,
        description TEXT,
        reference TEXT,
        related_user_id INTEGER REFERENCES users2(id),
        created_at TIMESTAMP DEFAULT NOW()
      );`
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS idx_wallet_transactions_user_id ON wallet_transactions(user_id);`
    );

    //table for benefits
    await pool.query(
      `CREATE TABLE IF NOT EXISTS benefits (
        id SERIAL PRIMARY KEY,
        title TEXT,
        description TEXT,
        icon TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    );

    // table for events
    await pool.query(`
      CREATE TABLE IF NOT EXISTS events (
        id SERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        event_date DATE NOT NULL,
        time TEXT,
        location TEXT,
        is_paid BOOLEAN DEFAULT FALSE,
        amount NUMERIC DEFAULT 0,
        image_url TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        show_on_homepage BOOLEAN DEFAULT false,
        discount_amount NUMERIC DEFAULT 0,
        discount_deadline DATE,
        allow_split_payment BOOLEAN DEFAULT false
      );
    `);

    // table for event registrations
    await pool.query(
      `CREATE TABLE IF NOT EXISTS event_registrations (
    id SERIAL PRIMARY KEY,
    event_id INTEGER REFERENCES events(id) ON DELETE CASCADE,
    registrant_name TEXT NOT NULL,
    registrant_email TEXT NOT NULL,
    registrant_phone TEXT,
    amount_paid NUMERIC(10,2) DEFAULT 0,
    payment_status TEXT DEFAULT 'pending',
    created_at TIMESTAMP DEFAULT NOW(),
    balance_due NUMERIC DEFAULT 0,
    total_amount NUMERIC,
    num_people INTEGER DEFAULT 1,
    child_names JSONB DEFAULT '[]',
    payment_option TEXT DEFAULT 'full'
);
`
    );

    // table for about sections
    await pool.query(
      `CREATE TABLE IF NOT EXISTS about_sections (
        id SERIAL PRIMARY KEY,
        section_title TEXT NOT NULL,
        section_key TEXT UNIQUE NOT NULL,
        content TEXT NOT NULL,
        updated_at TIMESTAMP DEFAULT NOW(),
        section_image TEXT,
        section_order INT
      );`
    );

    // tables for testimonies 
    await pool.query(`
      CREATE TABLE IF NOT EXISTS testimonies (
        id SERIAL PRIMARY KEY,
        name TEXT,
        email TEXT,
        message TEXT,
        is_published BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS feedback (
        id SERIAL PRIMARY KEY,
        user_type TEXT NOT NULL,   -- parent, teacher, organization, etc
        name TEXT NOT NULL,
        email TEXT,
        school_name TEXT,           -- only for school owners / teachers
        student_class TEXT,         -- only for parents/students
        organization_name TEXT,     -- only for organization
        rating INTEGER CHECK (rating >= 1 AND rating <= 5),
        category TEXT,
        message TEXT NOT NULL,
        extra JSONB,                -- flexible for future custom questions
        created_at TIMESTAMP DEFAULT NOW()
      );
      
      ALTER TABLE feedback ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN DEFAULT false;

     `);
    
    // table for faqs
    await pool.query(`
      CREATE TABLE IF NOT EXISTS faqs (
        id SERIAL PRIMARY KEY,
        question TEXT NOT NULL,
        answer TEXT,
        email TEXT,
        is_published BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    // table for gallery categories
    await pool.query(
      `CREATE TABLE IF NOT EXISTS gallery_categories (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      );`
    );
    // Admin-chosen display order (drag-to-reorder on the gallery admin
    // page) — defaults existing rows to their id order via a one-time
    // backfill below so older categories don't all collapse to position 0.
    await pool.query(
      `ALTER TABLE gallery_categories ADD COLUMN IF NOT EXISTS position INTEGER;`
    );
    await pool.query(
      `UPDATE gallery_categories SET position = id WHERE position IS NULL;`
    );

    // table for gallery images
    await pool.query(
      `CREATE TABLE IF NOT EXISTS gallery_images (
        id SERIAL PRIMARY KEY,
        title TEXT,
        image_url TEXT NOT NULL,
        category_id INT REFERENCES gallery_categories(id),
        uploaded_at TIMESTAMP DEFAULT NOW()
      );`
    );

    // Outreach list of schools not yet on the platform — bulk-uploaded or
    // manually added by admin (controllers/schoolLeadsController.js), so a
    // partnership proposal deck (services/pitchDeckGeneratorService.js)
    // can be emailed straight to them instead of only ever downloaded.
    // Email uniqueness is case-insensitive (a lower(email) unique index
    // below) so "Info@School.com" and "info@school.com" can't both get
    // added and double-emailed.
    await pool.query(
      `CREATE TABLE IF NOT EXISTS school_leads (
        id SERIAL PRIMARY KEY,
        school_name TEXT,
        contact_name TEXT,
        email TEXT NOT NULL,
        phone TEXT,
        notes TEXT,
        status TEXT NOT NULL DEFAULT 'new',
        last_proposal_sent_at TIMESTAMP,
        last_proposal_audience TEXT,
        created_by INTEGER REFERENCES users2(id),
        created_at TIMESTAMP DEFAULT NOW()
      );`
    );
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS school_leads_email_unique ON school_leads (LOWER(email));`
    );

    // table for modules
    await pool.query(
      `CREATE TABLE IF NOT EXISTS modules (
        id SERIAL PRIMARY KEY,
        course_id INTEGER REFERENCES courses(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        description TEXT,
        objectives TEXT,
        learning_outcomes TEXT,
        thumbnail TEXT,
        order_number INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      );
      `
    );

    // badge_image itself already existed in live databases (added directly,
    // outside this file, before this comment was written) — declared here
    // too so a fresh database gets it. badge_source distinguishes an
    // auto-generated badge (learningController.createModule/editModule
    // generates one via utils/generateModuleBadge.js whenever no badge is
    // uploaded) from a content creator's own upload, so the admin UI can
    // label which one is currently in use and offer "regenerate".
    await pool.query(`
      ALTER TABLE modules ADD COLUMN IF NOT EXISTS badge_image TEXT;
      ALTER TABLE modules ADD COLUMN IF NOT EXISTS badge_source TEXT;
      ALTER TABLE modules ADD COLUMN IF NOT EXISTS thumbnail_source TEXT;
    `);

    // The detailed syllabus/curriculum, distinct from the short
    // `description` blurb above — mirrors courses.curriculum_content
    // (a real, separately-edited CKEditor field on the course side, via
    // views/admin/pathwayCourses.ejs) so modules get the same
    // description-vs-curriculum distinction courses already have.
    await pool.query(`
      ALTER TABLE modules ADD COLUMN IF NOT EXISTS curriculum_content TEXT;
    `);

    // table for lessons
    await pool.query(
      `CREATE TABLE IF NOT EXISTS lessons (
        id SERIAL PRIMARY KEY,
        module_id INTEGER REFERENCES modules(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        content TEXT,
        video_url TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        order_number INTEGER,
        lesson_file_url TEXT
      );
      ALTER TABLE lessons
      ADD COLUMN IF NOT EXISTS lesson_plan TEXT;
      `
    );

    // General-purpose "work materials" for a lesson — e.g. a link to a
    // Google Drive folder/file the student needs to do a task in class
    // (a practice spreadsheet, a reference doc). A JSONB array of
    // { label, url } so one lesson can carry several links; defaults to
    // '[]' rather than NULL so every call site can treat it as an array
    // with no null-check. Shown to students as a dedicated "📎 Resources"
    // tab on the lesson page (views/student/dashboard.ejs); edited from
    // the same admin form as video_url/lesson_file_url
    // (views/partials/lessons.ejs, controllers/learningController.js).
    await pool.query(`
      ALTER TABLE lessons ADD COLUMN IF NOT EXISTS resources JSONB NOT NULL DEFAULT '[]';
    `);

    // table for lesson assignments
    await pool.query(
      `CREATE TABLE IF NOT EXISTS lesson_assignments (
        id SERIAL PRIMARY KEY,
        lesson_id INTEGER REFERENCES lessons(id) ON DELETE CASCADE,
        title TEXT,
        instructions TEXT,
        resource_url TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      );`
    );

    // AI-generated study flashcards, one set per module — flat child
    // table, same shape as module_assignments right below (no "set"
    // wrapper, since a module only ever has one live set at a time;
    // regenerating just replaces it). lesson_id is nullable/ON DELETE
    // SET NULL so a card survives its source lesson being deleted
    // later — it just loses its "jump back to lesson" link instead of
    // breaking.
    await pool.query(
      `CREATE TABLE IF NOT EXISTS flashcards (
        id SERIAL PRIMARY KEY,
        module_id INTEGER REFERENCES modules(id) ON DELETE CASCADE,
        lesson_id INTEGER REFERENCES lessons(id) ON DELETE SET NULL,
        front_text TEXT NOT NULL,
        back_text TEXT NOT NULL,
        order_number INTEGER,
        ai_generated BOOLEAN DEFAULT true,
        created_at TIMESTAMP DEFAULT NOW()
      );`
    );

    // table for module assignments
    await pool.query(
      `CREATE TABLE IF NOT EXISTS module_assignments (
        id SERIAL PRIMARY KEY,
        module_id INTEGER REFERENCES modules(id) ON DELETE CASCADE,
        title TEXT,
        instructions TEXT,
        resource_url TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      );`
    );

    await pool.query(`
      CREATE TABLE IF NOT EXISTS assignment_submission_guides (
          id SERIAL PRIMARY KEY,
          title VARCHAR(255) NOT NULL,
          description TEXT,
          video_url TEXT,
          sample_document_url TEXT,
          created_at TIMESTAMP DEFAULT NOW()
      );
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS learning_guides (
          id SERIAL PRIMARY KEY,
          guide_type VARCHAR(50) UNIQUE NOT NULL,
          title TEXT,
          description TEXT,
          video_url TEXT,
          sample_document_url TEXT,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      -- Remove the old column
      ALTER TABLE learning_guides
      DROP COLUMN IF EXISTS sample_document_url;

      -- Add the new columns
      ALTER TABLE learning_guides
      ADD COLUMN IF NOT EXISTS sample_question TEXT,
      ADD COLUMN IF NOT EXISTS sample_submission TEXT;
        
      `)

    // table for course projects
    await pool.query(
      `CREATE TABLE IF NOT EXISTS course_projects (
        id SERIAL PRIMARY KEY,
          course_id INTEGER REFERENCES courses(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          description TEXT,
          resource_url TEXT,
          created_at TIMESTAMP DEFAULT NOW()
      );
      `
    );

    // table for quizzes
    await pool.query(
      `CREATE TABLE IF NOT EXISTS quizzes (
        id SERIAL PRIMARY KEY,
        lesson_id INTEGER REFERENCES lessons(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );`
    );

    // table for quiz questions
    await pool.query(
      `CREATE TABLE IF NOT EXISTS quiz_questions (
        id SERIAL PRIMARY KEY,
        quiz_id INTEGER REFERENCES quizzes(id) ON DELETE CASCADE,
        question TEXT NOT NULL,
        options TEXT[], -- e.g. ARRAY['A', 'B', 'C', 'D']
        correct_option TEXT NOT NULL,
        question_type VARCHAR(50) DEFAULT 'multiple_choice'
      );
      `
    );

    // Optional images for a question and/or its multiple-choice options
    // (e.g. "which of these 4 screenshots has a syntax error?"). Kept as
    // purely additive, parallel data rather than changing what `options`/
    // `correct_option` mean — grading still compares correct_option
    // against the chosen option's TEXT exactly as before; option_images[i]
    // is just an optional image shown alongside options[i], same index,
    // same length when set. This avoids touching the live grading path
    // (controllers/studentController.js) at all.
    await pool.query(`
      ALTER TABLE quiz_questions
      ADD COLUMN IF NOT EXISTS question_image_url TEXT,
      ADD COLUMN IF NOT EXISTS option_images TEXT[];
    `);

      // table for course enrollments
    await pool.query(
      `CREATE TABLE IF NOT EXISTS course_enrollments (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users2(id) ON DELETE CASCADE,
        course_id INTEGER REFERENCES courses(id) ON DELETE CASCADE,
        enrolled_at TIMESTAMP DEFAULT NOW(),
        progress INTEGER DEFAULT 0
      );
      `
    );

    // table for tracking student XP
    await pool.query(
      `CREATE TABLE IF NOT EXISTS student_xp (
        user_id INTEGER PRIMARY KEY REFERENCES users2(id) ON DELETE CASCADE,
        xp INTEGER DEFAULT 0,
        level INTEGER DEFAULT 1
      );
      `
    );

    // table for tracking student badges
    await pool.query(
      `CREATE TABLE IF NOT EXISTS student_badges (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users2(id) ON DELETE CASCADE,
        title TEXT,
        awarded_at TIMESTAMP DEFAULT NOW()
      );
      `
    );

    // table for tracking user XP history
    await pool.query(
      `CREATE TABLE IF NOT EXISTS xp_history (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users2(id) ON DELETE CASCADE,
        xp INTEGER NOT NULL,
        activity TEXT, -- e.g., "Completed lesson", "Quiz passed"
        earned_at TIMESTAMP DEFAULT NOW()
      );
      `
    );

    // table for tracking user badges
    await pool.query(
      `
      CREATE TABLE IF NOT EXISTS user_badges (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users2(id) ON DELETE CASCADE,
        badge_name TEXT NOT NULL,
        awarded_at TIMESTAMP DEFAULT NOW(),
        module_id INTEGER REFERENCES modules(id) ON DELETE CASCADE,
        badge_image TEXT
      );
      `
    );

    // table for tracking lesson completion
    await pool.query(
      `CREATE TABLE IF NOT EXISTS user_lesson_progress (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users2(id) ON DELETE CASCADE,
        lesson_id INTEGER REFERENCES lessons(id) ON DELETE CASCADE,
        completed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, lesson_id)
      );
      `
    );

    // table for AI tutor logs
    await pool.query(
      `CREATE TABLE IF NOT EXISTS ai_tutor_logs (
        id SERIAL PRIMARY KEY,
        user_id INT NULL REFERENCES users2(id),
        lesson_id INT NULL REFERENCES lessons(id),
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      `
    );

    // table for assignment submissions
    await pool.query(
      `CREATE TABLE IF NOT EXISTS assignment_submissions (
          id SERIAL PRIMARY KEY,
          assignment_id INT NOT NULL, 
          student_id INT NOT NULL, 
          description TEXT NOT NULL,
          score INT,
          ai_feedback TEXT,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          file_url TEXT,
          grade TEXT,
          criteria JSON,
          total INT
      );
      `
    );

    // Grading is otherwise 100% AI-only (studentController's assignment
    // submit handler grades synchronously right after insert) — these
    // columns let a teacher review/override that grade, and distinguish
    // "never graded" (AI call failed) from "AI-graded, not yet reviewed"
    // from "a human has actually looked at this."
    await pool.query(`
      ALTER TABLE assignment_submissions ADD COLUMN IF NOT EXISTS graded_by INTEGER REFERENCES users2(id);
      ALTER TABLE assignment_submissions ADD COLUMN IF NOT EXISTS teacher_feedback TEXT;
      ALTER TABLE assignment_submissions ADD COLUMN IF NOT EXISTS manually_graded_at TIMESTAMP;
    `);

    // Classroom-scoped announcements — deliberately separate from the
    // platform-wide `announcements` table, which has no per-classroom
    // targeting concept. A teacher posts here for just their own
    // classroom(s); students read them via a small panel in class chat.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS classroom_announcements (
        id SERIAL PRIMARY KEY,
        classroom_id INTEGER REFERENCES classrooms(id) ON DELETE CASCADE,
        teacher_id INTEGER REFERENCES users2(id),
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    // Quiz Submissions
    await pool.query(`
      CREATE TABLE IF NOT EXISTS quiz_submissions (
      id SERIAL PRIMARY KEY,
      quiz_id INT NOT NULL,
      student_id INT NOT NULL,
      score INT,
      passed BOOLEAN,
      review_data TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    `);

    // One row per live, in-progress-quiz correctness check
    // (studentController.checkQuizAnswer) — lets the quiz UI reveal
    // correct/wrong the instant a student picks an option without ever
    // sending quiz_questions.correct_option to the browser. Scoped to
    // "since the student's last quiz_submissions row for this quiz" so a
    // question can only be checked once per attempt (matching the
    // locks-after-reveal UI) while a later retake still gets fresh
    // checks — without this, someone could bypass the UI lock and brute
    // force a question's correct option for free by calling the
    // check-answer endpoint once per option.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS quiz_answer_checks (
        id SERIAL PRIMARY KEY,
        student_id INT NOT NULL,
        question_id INT NOT NULL,
        checked_at TIMESTAMP DEFAULT NOW()
      );
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_quiz_answer_checks_student_question
      ON quiz_answer_checks (student_id, question_id);
    `);
    // Lets checkQuizAnswer compute a server-validated "N in a row" streak
    // (trailing consecutive correct checks for the current attempt) to
    // safely award streak-milestone coins — a client-reported streak
    // count couldn't be trusted for that.
    await pool.query(`
      ALTER TABLE quiz_answer_checks ADD COLUMN IF NOT EXISTS was_correct BOOLEAN;
    `);
    // Lets getLessonQuiz restore a reloaded quiz's in-progress answers —
    // the option text itself, not just whether it was right, so a
    // refreshed page can redraw each already-checked question exactly as
    // the student left it instead of showing it as blank/unanswered
    // (which previously made resubmitting it fail silently — see
    // checkQuizAnswer's duplicate-check guard below).
    await pool.query(`
      ALTER TABLE quiz_answer_checks ADD COLUMN IF NOT EXISTS answer TEXT;
    `);

    // junction table for unlocked lessons
    await pool.query(
      `CREATE TABLE IF NOT EXISTS unlocked_lessons (
        student_id INT NOT NULL,
        lesson_id INT NOT NULL,
        PRIMARY KEY(student_id, lesson_id)
      );
      `
    );

    // junction table for unlocked modules
    await pool.query(
      `
      CREATE TABLE IF NOT EXISTS unlocked_modules (
        student_id INT NOT NULL,
        module_id INT NOT NULL,
        PRIMARY KEY(student_id, module_id)
      );
      `
    );

  // junction table for unlocked assignments
    await pool.query(
      `
      CREATE TABLE IF NOT EXISTS unlocked_assignments (
        student_id INT NOT NULL,
        assignment_id INT NOT NULL,
        PRIMARY KEY(student_id, assignment_id)
      );
      `
    );

    // Records that a student has watched all the way through a module's
    // flashcard deck (services/flashcardProgressService.js) — the gate a
    // module's assignment now waits on, same spirit as unlocked_assignments
    // right above, just keyed by module instead of by assignment (a
    // module can have more than one assignment; completing the deck once
    // unlocks all of them).
    await pool.query(
      `CREATE TABLE IF NOT EXISTS student_flashcard_progress (
        id SERIAL PRIMARY KEY,
        student_id INT REFERENCES users2(id) ON DELETE CASCADE,
        module_id INT REFERENCES modules(id) ON DELETE CASCADE,
        completed_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(student_id, module_id)
      );`
    );

    // table for user certificates
    await pool.query(
      `CREATE TABLE IF NOT EXISTS user_certificates (
        id SERIAL PRIMARY KEY,
        user_id INT REFERENCES users2(id) ON DELETE CASCADE,
        course_id INT REFERENCES courses(id) ON DELETE CASCADE,
        issued_at TIMESTAMP DEFAULT NOW(),
        certificate_url TEXT
      );

      ALTER TABLE user_certificates
      ADD COLUMN IF NOT EXISTS certificate_code TEXT UNIQUE;
      
      `
    );

    // table for parents
    await pool.query(
      `CREATE TABLE IF NOT EXISTS parent_children (
        id SERIAL PRIMARY KEY,
        parent_id INT REFERENCES users2(id) ON DELETE CASCADE,
        child_id INT REFERENCES users2(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(parent_id, child_id)
      );
      `
    );

    // table for parent-child requests
    await pool.query(
      `CREATE TABLE IF NOT EXISTS parent_child_requests (
        id SERIAL PRIMARY KEY,
        parent_id INT NOT NULL REFERENCES users2(id) ON DELETE CASCADE,
        child_id INT NOT NULL REFERENCES users2(id) ON DELETE CASCADE,
        status VARCHAR(20) DEFAULT 'pending', -- 'pending', 'approved', 'rejected'
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (parent_id, child_id)
      );

      `
    );

    // Tracks a student-submitted parent email through the self-service
    // "link your parent" flow (services/parentLinkingService.js) — unlike
    // parent_child_requests above (parent-initiated, needs the child's
    // approval), this is student-initiated and links immediately, with
    // this row as the audit trail + the hook a delayed Brevo bounce check
    // uses to retract a bad link (see checkForBounce in that service).
    await pool.query(
      `CREATE TABLE IF NOT EXISTS parent_email_invites (
        id SERIAL PRIMARY KEY,
        student_id INT NOT NULL REFERENCES users2(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        parent_id INT REFERENCES users2(id) ON DELETE SET NULL,
        message_id TEXT,
        status VARCHAR(20) DEFAULT 'sent', -- 'sent', 'linked_existing', 'bounced'
        created_at TIMESTAMP DEFAULT NOW()
      );
      `
    );

    // tables for schools
    await pool.query(`
      CREATE TABLE IF NOT EXISTS schools (
        id SERIAL PRIMARY KEY,
        school_id VARCHAR(20) UNIQUE NOT NULL, -- generated e.g. SCH-123456
        name TEXT NOT NULL,
        address TEXT,
        email TEXT,
        phone TEXT,
        created_by INT REFERENCES users2(id) ON DELETE CASCADE, -- school_admin
        created_at TIMESTAMP DEFAULT NOW(),
        logo_url TEXT
      );

      -- Which weekday(s) this school holds its weekly class, as
      -- JS Date.getDay() indices (0=Sunday..6=Saturday). NULL/empty
      -- means "not configured yet" — the lesson-task reminder job
      -- simply never fires for this school until an admin sets it.
      ALTER TABLE schools
      ADD COLUMN IF NOT EXISTS class_days INTEGER[];

      -- Platform-admin-controlled per-school toggle: whether this
      -- school's Teacher accounts may write narrative Class Reports
      -- (classroom_reports) — a feature Instructors already always have.
      -- Opt-in (default false) rather than a platform-wide rollout, per
      -- an explicit admin request to control it per school.
      ALTER TABLE schools
      ADD COLUMN IF NOT EXISTS teacher_class_reports_enabled BOOLEAN DEFAULT false;
    `);

      // User school
    await pool.query(`
        CREATE TABLE IF NOT EXISTS user_school (
          id SERIAL PRIMARY KEY,
          user_id INT REFERENCES users2(id) ON DELETE CASCADE,
          school_id INT REFERENCES schools(id) ON DELETE CASCADE,
          classroom_id INT,
          joined_at TIMESTAMP DEFAULT NOW(),
          UNIQUE(user_id, school_id),
          approved BOOLEAN DEFAULT false
        );

        ALTER TABLE user_school
        ADD COLUMN IF NOT EXISTS role_in_school TEXT DEFAULT 'student';

        ALTER TABLE user_school
        DROP CONSTRAINT IF EXISTS user_school_role_in_school_check;

        ALTER TABLE user_school
        ADD CONSTRAINT user_school_role_in_school_check
        CHECK (
            role_in_school IN
            (
                'school_admin',
                'teacher',
                'student',
                'parent'
            )
        );

        -- Whether this student (or other role) is still actually at this
        -- school — previously nothing recorded this, so a graduated/
        -- withdrawn student stayed in every classroom/term assignment
        -- picker forever. DEFAULT true means every existing row (and
        -- every future insert) starts active with no backfill needed.
        ALTER TABLE user_school
        ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;
      `);

      // table for classrooms
      await pool.query(`
        CREATE TABLE IF NOT EXISTS classrooms (
          id SERIAL PRIMARY KEY,
          school_id INT REFERENCES schools(id) ON DELETE CASCADE,
          name TEXT NOT NULL, -- e.g. "JSS1A"
          created_at TIMESTAMP DEFAULT NOW()
        );

        ALTER TABLE classrooms
        ADD COLUMN IF NOT EXISTS chat_locked BOOLEAN DEFAULT false;
        ALTER TABLE classrooms
        ADD COLUMN IF NOT EXISTS login_mode TEXT DEFAULT 'standard';
        ALTER TABLE classrooms
        ADD COLUMN IF NOT EXISTS arcade_enabled BOOLEAN DEFAULT true;
      `);

      // Standardized pricing tiers — a rate card admins can define and
      // reuse instead of typing a fresh number every time (previously
      // every course/school/term price was ad hoc, no shared concept of
      // a "plan" anywhere). Deliberately schema-only for now: nothing
      // reads this table to gate a feature or charge anyone yet — see
      // quotes.plan_id below for the one soft, optional reference.
      await pool.query(`
        CREATE TABLE IF NOT EXISTS pricing_plans (
          id SERIAL PRIMARY KEY,
          segment VARCHAR(20) NOT NULL CHECK (segment IN ('individual', 'school')),
          name VARCHAR(100) NOT NULL,
          price_amount INTEGER NOT NULL DEFAULT 0,
          billing_cycle VARCHAR(20),
          description TEXT,
          features JSONB DEFAULT '[]',
          is_active BOOLEAN DEFAULT true,
          sort_order INTEGER DEFAULT 0,
          created_at TIMESTAMP DEFAULT NOW(),
          updated_at TIMESTAMP DEFAULT NOW()
        );
      `);

      // is_addon=false: a base tier, price_amount is per-student (Legacy
      // Partner, Standard). is_addon=true: a stackable flat per-school-
      // per-term extra (Gadget Support, Internet Support) — confirmed via
      // real school pricing review that these don't scale with student
      // count the way the base rate does, so they get their own flag
      // rather than overloading price_amount's meaning.
      await pool.query(`
        ALTER TABLE pricing_plans ADD COLUMN IF NOT EXISTS is_addon BOOLEAN DEFAULT false;
      `);

      // Admin-controlled "✨ Most Popular" ribbon for the gamified plan-card
      // UI — deliberately a manual flag, not computed from any usage data
      // (nothing tracks how many schools/students picked a given plan),
      // so the admin decides which plan to spotlight.
      await pool.query(`
        ALTER TABLE pricing_plans ADD COLUMN IF NOT EXISTS is_featured BOOLEAN DEFAULT false;
      `);

      // The "individual" segment was a vague, never-used placeholder —
      // confirmed zero real rows before this rename. Repurposed as
      // "instructor_led" to match the real business: live classes with
      // an instructor (Group/Private/Flexible Private), distinct from
      // both self-paced course pricing and the school rate card. The
      // UPDATE is defensive (no-op today) in case this ever runs against
      // a database where a stray row exists.
      await pool.query(`
        UPDATE pricing_plans SET segment = 'instructor_led' WHERE segment = 'individual';
        ALTER TABLE pricing_plans DROP CONSTRAINT IF EXISTS pricing_plans_segment_check;
        ALTER TABLE pricing_plans ADD CONSTRAINT pricing_plans_segment_check
          CHECK (segment IN ('instructor_led', 'school'));
      `);

      // Only meaningful for instructor_led plans — a real WhatsApp price
      // list (the source of truth before this feature existed) quotes
      // both currencies and a plain-language class schedule per plan
      // (e.g. "Saturdays, 1 hour"), neither of which fits the existing
      // billing_cycle dropdown (monthly/annual billing FREQUENCY is a
      // different dimension from session CADENCE).
      await pool.query(`
        ALTER TABLE pricing_plans ADD COLUMN IF NOT EXISTS price_usd NUMERIC;
        ALTER TABLE pricing_plans ADD COLUMN IF NOT EXISTS schedule_text VARCHAR(150);
      `);

      // Only meaningful for add-on modules (is_addon = true) — some add-ons
      // (internet facility, projector, device rentals) have a cost that
      // varies too much per school/duration to quote as a flat public
      // number, but the school owner should still see that the add-on is
      // available. When true, the public /for-schools page lists the
      // add-on's name/description/features with no price shown at all,
      // rather than either hiding it entirely or showing a stored number
      // that isn't actually what a given school would pay.
      await pool.query(`
        ALTER TABLE pricing_plans ADD COLUMN IF NOT EXISTS show_publicly BOOLEAN DEFAULT false;
      `);

      // A reusable capability for add-ons that don't make sense as one flat
      // fee — e.g. Laptop/Tablet Rental: a school gets `free_quantity` free
      // per term, and only units requested beyond that are charged, at
      // `price_per_extra_unit` each. Any add-on can opt into this; it's not
      // special-cased to specific add-on names.
      await pool.query(`
        ALTER TABLE pricing_plans ADD COLUMN IF NOT EXISTS is_quantity_based BOOLEAN DEFAULT false;
        ALTER TABLE pricing_plans ADD COLUMN IF NOT EXISTS free_quantity INTEGER DEFAULT 0;
        ALTER TABLE pricing_plans ADD COLUMN IF NOT EXISTS price_per_extra_unit NUMERIC DEFAULT 0;
      `);

      // junction table for quotes
    await pool.query(`
      CREATE TABLE IF NOT EXISTS quotes (
        id SERIAL PRIMARY KEY,
        school_id INT REFERENCES schools(id) ON DELETE CASCADE,
        status VARCHAR(20) DEFAULT 'pending', -- pending, approved, rejected, negotiated
        created_at TIMESTAMP DEFAULT NOW()
      );
      ALTER TABLE quotes
      ADD COLUMN IF NOT EXISTS term_id INT,
      ADD COLUMN IF NOT EXISTS price_per_student NUMERIC DEFAULT 0,
      ADD COLUMN IF NOT EXISTS total_students INT DEFAULT 0,
      ADD COLUMN IF NOT EXISTS total_amount NUMERIC DEFAULT 0,
      ADD COLUMN IF NOT EXISTS status VARCHAR(20) DEFAULT 'unpaid';
      ALTER TABLE quotes
      ADD COLUMN IF NOT EXISTS total_paid NUMERIC DEFAULT 0,
      ADD COLUMN IF NOT EXISTS balance NUMERIC DEFAULT 0;
      -- Soft, optional bookkeeping only — which rate-card tier (if any) a
      -- quote started from. Never enforced, never read to gate anything;
      -- the price_per_student field above stays the real, freely-editable
      -- source of truth for what the school is actually charged.
      ALTER TABLE quotes
      ADD COLUMN IF NOT EXISTS plan_id INT REFERENCES pricing_plans(id) ON DELETE SET NULL;
      -- A discount layered on top of price_per_student + any stacked
      -- add-ons — separate from price_per_student itself, which already
      -- covers a negotiated custom per-student rate. Defaults mean every
      -- existing quote is unaffected until an admin explicitly sets one
      -- (see services/quoteCalcService.js, the single place this is
      -- computed and applied).
      ALTER TABLE quotes
      ADD COLUMN IF NOT EXISTS discount_type VARCHAR(20) DEFAULT 'none',
      ADD COLUMN IF NOT EXISTS discount_value NUMERIC DEFAULT 0,
      ADD COLUMN IF NOT EXISTS discount_reason TEXT;
      -- Widened from VARCHAR(10) — 'addons_included' (the "modules bundled
      -- into the per-student rate at no extra charge" discount type) is
      -- 15 characters.
      ALTER TABLE quotes ALTER COLUMN discount_type TYPE VARCHAR(20);
    `);

    // One row per add-on actually attached to a quote. price_amount is a
    // SNAPSHOT of the plan's price at attach time (same reasoning
    // quotes.price_per_student already snapshots the base rate instead of
    // live-joining pricing_plans) — editing an add-on's price later must
    // not retroactively change an already-created quote's total.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS quote_addons (
        id SERIAL PRIMARY KEY,
        quote_id INT REFERENCES quotes(id) ON DELETE CASCADE,
        plan_id INT REFERENCES pricing_plans(id) ON DELETE SET NULL,
        price_amount INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      );
      -- For a quantity-based add-on: how many units were requested, and a
      -- snapshot of the plan's free allowance/per-extra-unit price at the
      -- moment the quantity was set — same "never retroactively change an
      -- already-created quote" reasoning as price_amount above. NULL for a
      -- plain flat-fee add-on.
      ALTER TABLE quote_addons
      ADD COLUMN IF NOT EXISTS quantity INTEGER,
      ADD COLUMN IF NOT EXISTS free_quantity_snapshot INTEGER,
      ADD COLUMN IF NOT EXISTS price_per_extra_unit_snapshot NUMERIC;
    `);

    // table for school payments
      await pool.query(`
        CREATE TABLE IF NOT EXISTS school_payments (
          id SERIAL PRIMARY KEY,
          school_id INT REFERENCES schools(id) ON DELETE CASCADE,
          quote_id INT REFERENCES quotes(id) ON DELETE SET NULL,
          student_limit INT NOT NULL, -- max students covered by this payment
          amount NUMERIC(12,2) NOT NULL,
          start_date DATE NOT NULL,
          end_date DATE NOT NULL,
          status VARCHAR(20) DEFAULT 'pending', -- pending, paid, overdue
          created_at TIMESTAMP DEFAULT NOW()
        );

        ALTER TABLE school_payments
        DROP COLUMN IF EXISTS student_limit,
        DROP COLUMN IF EXISTS start_date,
        DROP COLUMN IF EXISTS end_date,
        DROP COLUMN IF EXISTS status;

        ALTER TABLE school_payments
        ADD COLUMN IF NOT EXISTS payment_date TIMESTAMP DEFAULT NOW();

      `);
    
    // table for school payment adjustments
    await pool.query(`
      CREATE TABLE IF NOT EXISTS school_payment_adjustments (
        id SERIAL PRIMARY KEY,
        school_payment_id INT REFERENCES school_payments(id) ON DELETE CASCADE,
        extra_students INT NOT NULL,
        extra_amount NUMERIC(12,2) NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        status VARCHAR(20) DEFAULT 'pending' -- pending, paid
      );
    `);
    
    // junction table for school courses
        await pool.query(`
          CREATE TABLE IF NOT EXISTS school_courses (
            id SERIAL PRIMARY KEY,
            school_id INT REFERENCES schools(id) ON DELETE CASCADE,
            course_id INT REFERENCES courses(id) ON DELETE CASCADE,
            assigned_at TIMESTAMP DEFAULT NOW(),
            UNIQUE(school_id, course_id)
          );
        `);

      // junction table for classroom teachers
    await pool.query(`
      CREATE TABLE IF NOT EXISTS classroom_teachers (
        id SERIAL PRIMARY KEY,
        classroom_id INT REFERENCES classrooms(id) ON DELETE CASCADE,
        teacher_id INT REFERENCES users2(id) ON DELETE CASCADE,
        UNIQUE (classroom_id, teacher_id)
      );

      `);

    // Self-healing backfill: a teacher's real classroom assignment is
    // supposed to live in classroom_teachers (every "assign teacher to
    // classroom" code path — createClassroom/updateClassroom in both
    // adminController.js and schoolAdminController.js, plus
    // assignToClassroomB — writes there, never to
    // user_school.classroom_id for a teacher). But user_school is also
    // one of the tables exposed through the generic admin DB editor
    // (utils/allowedTables.js), which can set classroom_id directly with
    // no idea classroom_teachers needs to stay in sync — found in
    // production (two teachers at the same school, approved, with a
    // real user_school.classroom_id and real students in that classroom,
    // but zero classroom_teachers rows, so every dashboard query —
    // which only ever joins through classroom_teachers — showed them
    // nothing). Deliberately narrow: only touches a teacher with NO
    // classroom_teachers rows at all, never one who already has real
    // assignments elsewhere — a teacher can get legitimately reassigned
    // via classroom_teachers without user_school.classroom_id ever being
    // updated to match (confirmed in production: one teacher's own
    // user_school.classroom_id pointed at a classroom they'd long since
    // moved on from, while their real, current classrooms were already
    // correctly in classroom_teachers) — backfilling that stale value
    // too would incorrectly add a classroom they don't actually teach.
    await pool.query(`
      INSERT INTO classroom_teachers (classroom_id, teacher_id)
      SELECT us.classroom_id, us.user_id
      FROM user_school us
      WHERE us.role_in_school = 'teacher'
        AND us.classroom_id IS NOT NULL
        AND us.approved = true
        AND NOT EXISTS (
          SELECT 1 FROM classroom_teachers ct WHERE ct.teacher_id = us.user_id
        )
      ON CONFLICT (classroom_id, teacher_id) DO NOTHING;
      `);

    // junction table for classroom courses
    await pool.query(`
      CREATE TABLE IF NOT EXISTS classroom_courses (
        id SERIAL PRIMARY KEY,
        classroom_id INT REFERENCES classrooms(id) ON DELETE CASCADE,
        course_id INT REFERENCES courses(id) ON DELETE CASCADE,
        assigned_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(classroom_id, course_id)
      );

      `);

    // Backfill for classrooms created via the admin's "Add Existing
    // Student" tool (controllers/adminController.js's
    // addExistingUserToSchool) before it started mirroring
    // course_enrollments into classroom_courses itself — without this,
    // such a student's dashboard would show zero courses, since
    // isSchoolLinked (studentController.js) now correctly routes them
    // through classroom_courses instead of their old course_enrollments.
    // Deliberately narrow, same spirit as the classroom_teachers backfill
    // above: only classrooms with EXACTLY one approved student (the 1:1
    // "classroom per private student" pattern this tool is meant for)
    // AND zero classroom_courses rows already — never touches a group
    // classroom or one an admin has already deliberately curated.
    await pool.query(`
      INSERT INTO classroom_courses (classroom_id, course_id)
      SELECT us.classroom_id, ce.course_id
      FROM user_school us
      JOIN course_enrollments ce ON ce.user_id = us.user_id
      WHERE us.role_in_school = 'student'
        AND us.approved = true
        AND us.classroom_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM classroom_courses cc WHERE cc.classroom_id = us.classroom_id)
        AND (
          SELECT COUNT(*) FROM user_school us2
          WHERE us2.classroom_id = us.classroom_id
            AND us2.role_in_school = 'student'
            AND us2.approved = true
        ) = 1
      ON CONFLICT (classroom_id, course_id) DO NOTHING;
    `);

    // Companion backfill: classroom_courses alone isn't enough to make a
    // course show as actually offered by the school — admin/school-admin
    // views (e.g. the admin school page's "Courses Assigned to This
    // School" panel) read school_courses, a separate school-level
    // authorization layer. Same narrow "classroom per private student"
    // scope as above; term_id left NULL ("authorized regardless of
    // term", same meaning an admin's own no-term course assignment has).
    // SELECT DISTINCT + the matching expression-index ON CONFLICT guards
    // against two different private students in the same school sharing
    // a course, which would otherwise try to insert the same
    // (school_id, course_id) pair twice in one statement.
    await pool.query(`
      INSERT INTO school_courses (school_id, course_id, term_id)
      SELECT DISTINCT us.school_id, ce.course_id, NULL::int
      FROM user_school us
      JOIN course_enrollments ce ON ce.user_id = us.user_id
      WHERE us.role_in_school = 'student'
        AND us.approved = true
        AND us.classroom_id IS NOT NULL
        AND (
          SELECT COUNT(*) FROM user_school us2
          WHERE us2.classroom_id = us.classroom_id
            AND us2.role_in_school = 'student'
            AND us2.approved = true
        ) = 1
        AND NOT EXISTS (
          SELECT 1 FROM school_courses sc
          WHERE sc.school_id = us.school_id AND sc.course_id = ce.course_id AND COALESCE(sc.term_id, 0) = 0
        )
      ON CONFLICT (school_id, course_id, (COALESCE(term_id, 0))) DO NOTHING;
    `);

    // A second, classroom-wide gate on top of unlocked_lessons above: a
    // student's own progress can unlock a lesson individually, but for
    // classroom students it isn't actually reachable until the instructor
    // also releases it here — lets an instructor keep a whole class on
    // the same pace instead of everyone racing ahead independently.
    // Existence of a row = released, same pattern as unlocked_lessons.
    // The first lesson of a course is always available and never needs a
    // row here (see services/classroomPacingService.js#isFirstLessonOfCourse).
    await pool.query(`
      CREATE TABLE IF NOT EXISTS classroom_lesson_releases (
        id SERIAL PRIMARY KEY,
        classroom_id INT NOT NULL REFERENCES classrooms(id) ON DELETE CASCADE,
        lesson_id INT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
        released_at TIMESTAMP DEFAULT NOW(),
        released_by INT REFERENCES users2(id),
        UNIQUE(classroom_id, lesson_id)
      );
      `);

    // An instructor-assigned task bundling one or more lessons (quiz
    // and/or lab) for a classroom to complete, with a due_class_date
    // computed from the school's class_days at creation time. No
    // submission table of its own — completion is derived live from
    // user_lesson_progress for each bundled lesson (see
    // services/lessonTaskService.js). due_class_date is purely
    // informational/reminder-timing, never enforced as a hard lock.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS classroom_lesson_tasks (
        id SERIAL PRIMARY KEY,
        classroom_id INT NOT NULL REFERENCES classrooms(id) ON DELETE CASCADE,
        instructor_id INT REFERENCES users2(id),
        title TEXT NOT NULL,
        instructions TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        due_class_date DATE,
        last_reminder_sent_for_date DATE
      );

      CREATE TABLE IF NOT EXISTS classroom_lesson_task_lessons (
        task_id INT NOT NULL REFERENCES classroom_lesson_tasks(id) ON DELETE CASCADE,
        lesson_id INT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
        PRIMARY KEY (task_id, lesson_id)
      );
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS academic_terms (
          id SERIAL PRIMARY KEY,
          school_id INT REFERENCES schools(id) ON DELETE CASCADE,
          name TEXT NOT NULL, -- e.g. "2024/2025 - Term 1"
          start_date DATE,
          end_date DATE,
          is_active BOOLEAN DEFAULT false,
          created_at TIMESTAMP DEFAULT NOW()
        );

        `)

    // "Ending" a term is a distinct admin action from is_active above
    // (is_active reflects the calendar; ended reflects "reports are
    // finalized") — marking a term ended triggers bulk-generating every
    // classroom + student report for it (see adminController.js's
    // markTermEnded), and is what gates whether a school admin can see
    // those reports at all (see schoolAdminController.js's loadSection
    // "terms" branch).
    await pool.query(`
      ALTER TABLE academic_terms ADD COLUMN IF NOT EXISTS is_ended BOOLEAN DEFAULT false;
      ALTER TABLE academic_terms ADD COLUMN IF NOT EXISTS ended_at TIMESTAMP;
      ALTER TABLE academic_terms ADD COLUMN IF NOT EXISTS ended_by INTEGER REFERENCES users2(id);
    `)

    // Bulk report generation (adminController.js's endTerm) runs as a
    // detached background job, not inside the triggering HTTP request —
    // generating a report per classroom + per student can take minutes
    // for a school with many of either. These columns are the job's
    // progress, polled by the admin UI instead of the request just
    // hanging until everything finishes.
    await pool.query(`
      ALTER TABLE academic_terms ADD COLUMN IF NOT EXISTS report_generation_status TEXT DEFAULT 'idle';
      ALTER TABLE academic_terms ADD COLUMN IF NOT EXISTS report_generation_total INTEGER DEFAULT 0;
      ALTER TABLE academic_terms ADD COLUMN IF NOT EXISTS report_generation_completed INTEGER DEFAULT 0;
      ALTER TABLE academic_terms ADD COLUMN IF NOT EXISTS report_generation_errors TEXT[] DEFAULT '{}';
      ALTER TABLE academic_terms ADD COLUMN IF NOT EXISTS report_generation_ready_names TEXT[] DEFAULT '{}';
    `)

        await pool.query(`
          CREATE TABLE IF NOT EXISTS student_term_enrollments (
            id SERIAL PRIMARY KEY,
            student_id INT REFERENCES users2(id) ON DELETE CASCADE,
            school_id INT REFERENCES schools(id) ON DELETE CASCADE,
            term_id INT REFERENCES academic_terms(id) ON DELETE CASCADE,
            classroom_id INT REFERENCES classrooms(id),
            enrolled_at TIMESTAMP DEFAULT NOW(),
            UNIQUE(student_id, term_id)
          );

          `)

    // A student can be exempted from a specific term's school quote/
    // invoice (e.g. sponsored, paid for separately outside this
    // platform's billing, or any other arrangement) without touching
    // their actual enrollment — they keep full platform access and still
    // show up in every academic report; only the billing count
    // (services/quoteCalcService.js) and the exported invoice's student
    // list (services/quoteDocumentService.js) exclude them.
    await pool.query(`
      ALTER TABLE student_term_enrollments
      ADD COLUMN IF NOT EXISTS exempt_from_billing BOOLEAN DEFAULT false;
    `)

    // Attendance sessions
    await pool.query(`
     CREATE TABLE IF NOT EXISTS attendance_sessions (
        id SERIAL PRIMARY KEY,

        school_id INT REFERENCES schools(id) ON DELETE CASCADE,
        term_id INT REFERENCES academic_terms(id) ON DELETE CASCADE,
        classroom_id INT REFERENCES classrooms(id) ON DELETE CASCADE,

        taken_by INT REFERENCES users2(id), -- admin or instructor

        -- ✅ FIXED COLUMN (this caused your error)
        session_status TEXT DEFAULT 'held'
          CHECK (session_status IN ('held', 'holiday', 'no_class', 'cancelled')),

        note TEXT,

        date DATE NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),

        -- prevents duplicate attendance per class per day
        UNIQUE(term_id, classroom_id, date)
      );

      
      ALTER TABLE attendance_sessions
      ADD COLUMN IF NOT EXISTS week_number INT DEFAULT 1,
      ADD COLUMN IF NOT EXISTS is_locked BOOLEAN DEFAULT false;
    `);

    // Attendance records
    await pool.query(`
    CREATE TABLE IF NOT EXISTS attendance_records (
      id SERIAL PRIMARY KEY,

      session_id INT REFERENCES attendance_sessions(id) ON DELETE CASCADE,
      student_id INT REFERENCES users2(id) ON DELETE CASCADE,

      status TEXT DEFAULT 'present'
        CHECK (status IN ('present', 'absent', 'late')),

      marked_at TIMESTAMP DEFAULT NOW(),

      -- prevents duplicate marking per student per session
      UNIQUE(session_id, student_id)
    );

    `);

    // Activities
    await pool.query(`
        CREATE TABLE IF NOT EXISTS activities (
          id SERIAL PRIMARY KEY,
          school_id INT REFERENCES schools(id) ON DELETE CASCADE,  -- nullable if not school-specific
          user_id INT REFERENCES users2(id) ON DELETE SET NULL,    -- who triggered the action
          role TEXT,                                               -- e.g. 'parent', 'school_admin', 'teacher', 'student'
          action TEXT NOT NULL,                                    -- short description: "New student joined"
          details TEXT,                                            -- optional: "John Doe (email)"
          scope TEXT DEFAULT 'global',                             -- 'global', 'school', 'classroom'
          created_at TIMESTAMP DEFAULT NOW()
        );

        ALTER TABLE activities ADD COLUMN IF NOT EXISTS duration_seconds INT DEFAULT 0;
        ALTER TABLE activities 
        ADD COLUMN IF NOT EXISTS start_time TIMESTAMP,
        ADD COLUMN IF NOT EXISTS end_time TIMESTAMP;

        ALTER TABLE activities ADD COLUMN IF NOT EXISTS lesson_id INTEGER;

        ALTER TABLE activities DROP CONSTRAINT IF EXISTS unique_user_lesson_action;
        ALTER TABLE activities ADD COLUMN IF NOT EXISTS session_id UUID DEFAULT gen_random_uuid();

      `);
    
    await pool.query(`
      CREATE TABLE IF NOT EXISTS classroom_instructors (
        id SERIAL PRIMARY KEY,
        classroom_id INT NOT NULL REFERENCES classrooms(id) ON DELETE CASCADE,
        instructor_id INT NOT NULL REFERENCES users2(id) ON DELETE CASCADE,
        UNIQUE(classroom_id, instructor_id) -- prevent duplicates
      );
    `);

    // Instructor-awarded gamification points/coins. One row per award —
    // this table IS the audit trail (an instructor can see what they
    // gave and why, a school admin can see it too) AND the source of
    // truth for the anti-bias daily caps enforced in
    // services/instructorAwardService.js (COUNT/SUM queries against
    // created_at::date = CURRENT_DATE, the same rate-limit idiom already
    // used for the AI tutor's daily free-question cap in
    // studentController.js — no separate "daily_limit" column anywhere
    // in this schema, and this doesn't introduce one either). `category`
    // is always one of a fixed, hardcoded set and `amount` is always
    // that category's fixed value — the instructor never gets to type
    // an arbitrary number, which is the actual anti-bias mechanism, not
    // just the caps.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS instructor_point_awards (
        id SERIAL PRIMARY KEY,
        instructor_id INT NOT NULL REFERENCES users2(id) ON DELETE CASCADE,
        student_id INT NOT NULL REFERENCES users2(id) ON DELETE CASCADE,
        classroom_id INT REFERENCES classrooms(id) ON DELETE SET NULL,
        school_id INT REFERENCES schools(id) ON DELETE SET NULL,
        category TEXT NOT NULL,
        amount INT NOT NULL,
        note TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    // A narrative class report an instructor writes (CKEditor HTML) —
    // deliberately separate from class_term_reports (an admin-triggered,
    // chart/analytics-driven PDF with no free text and no per-entry
    // author) and from classroom_announcements (the teacher role's
    // plain-text, chat-facing notices). Modeled on
    // classroom_announcements' shape instead: per-classroom,
    // instructor-authored, simple CRUD. Visible to the instructor who
    // wrote it and to the school admin overseeing that school.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS classroom_reports (
        id SERIAL PRIMARY KEY,
        classroom_id INT NOT NULL REFERENCES classrooms(id) ON DELETE CASCADE,
        school_id INT REFERENCES schools(id) ON DELETE CASCADE,
        instructor_id INT NOT NULL REFERENCES users2(id) ON DELETE CASCADE,
        term_id INT REFERENCES academic_terms(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        report_date DATE DEFAULT CURRENT_DATE,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);

    // One evolving, AI-synthesized "final report" per (classroom, term),
    // aggregated from every classroom_reports row in that scope — see
    // services/classFinalReportAIService.js and
    // controllers/instructorController.js's generateFinalReport/
    // saveFinalReport. Unlike classroom_reports (many free rows per
    // classroom+term by design), this is a single document that gets
    // regenerated/edited in place, hence UNIQUE(classroom_id, term_id)
    // and an upsert (ON CONFLICT) on every write. term_id is NOT NULL
    // here (unlike classroom_reports.term_id, which is nullable)
    // specifically so that UNIQUE constraint actually enforces
    // one-row-per-term — Postgres treats every NULL as distinct under a
    // plain UNIQUE constraint, so a nullable term_id would silently
    // allow unlimited duplicate "no-term" rows per classroom.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS classroom_final_reports (
        id SERIAL PRIMARY KEY,
        classroom_id INT NOT NULL REFERENCES classrooms(id) ON DELETE CASCADE,
        term_id INT NOT NULL REFERENCES academic_terms(id) ON DELETE CASCADE,
        school_id INT REFERENCES schools(id) ON DELETE CASCADE,
        created_by INT NOT NULL REFERENCES users2(id) ON DELETE CASCADE,
        summary_html TEXT NOT NULL DEFAULT '',
        challenges_html TEXT NOT NULL DEFAULT '',
        suggestions_html TEXT NOT NULL DEFAULT '',
        final_comments_html TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (classroom_id, term_id)
      );
    `);

    // Curriculum coverage — lets a final report say concretely which
    // course and how far through it the class got this term, instead of
    // only vague narrative text. stopped_lesson_id is the lesson the
    // instructor (or admin) indicated as "this is where we stopped";
    // curriculum_covered_html is the AI-written section listing what was
    // taught up to and including it (controllers/instructorController.js
    // builds that lesson list from modules/lessons ordering and feeds it
    // to services/classFinalReportAIService.js as ground truth). Both FKs
    // are ON DELETE SET NULL, not CASCADE — a course or lesson getting
    // deleted later shouldn't take an otherwise-complete final report
    // down with it.
    await pool.query(`
      ALTER TABLE classroom_final_reports ADD COLUMN IF NOT EXISTS course_id INT REFERENCES courses(id) ON DELETE SET NULL;
      ALTER TABLE classroom_final_reports ADD COLUMN IF NOT EXISTS stopped_lesson_id INT REFERENCES lessons(id) ON DELETE SET NULL;
      ALTER TABLE classroom_final_reports ADD COLUMN IF NOT EXISTS curriculum_covered_html TEXT NOT NULL DEFAULT '';
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS messages (
        id SERIAL PRIMARY KEY,
        sender_id INT REFERENCES users2(id) ON DELETE CASCADE,
        receiver_id INT REFERENCES users2(id) ON DELETE CASCADE,
        message TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        is_read BOOLEAN DEFAULT FALSE,
        is_delivered BOOLEAN DEFAULT FALSE
      );

      `);
    
    await pool.query(`
      CREATE TABLE IF NOT EXISTS class_messages (
        id SERIAL PRIMARY KEY,
        classroom_id INTEGER NOT NULL,
        sender_id INTEGER NOT NULL,
        message TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS muted_students (
        id SERIAL PRIMARY KEY,
        classroom_id INT,
        student_id INT,
        muted_by INT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        
      `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS project_submissions (
        id SERIAL PRIMARY KEY,
        student_id INT REFERENCES students(id),
        course_id INT REFERENCES courses(id),
        file_url TEXT NOT NULL,
        notes TEXT,
        submitted_at TIMESTAMP NOT NULL,
        UNIQUE(student_id, course_id)
      );

    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS lesson_labs (
          id SERIAL PRIMARY KEY,
          lesson_id INTEGER NOT NULL,
          title VARCHAR(255) NOT NULL,
          description TEXT,
          lab_type VARCHAR(50),
          instructions TEXT,
          starter_code JSONB,
          grading_type VARCHAR(20),
          passing_score INTEGER DEFAULT 70,
          points INTEGER DEFAULT 10,
          created_by INTEGER,
          created_at TIMESTAMP DEFAULT NOW()
      );
      
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS lab_projects (
          id SERIAL PRIMARY KEY,
          lab_id INTEGER REFERENCES lesson_labs(id),
          student_id INTEGER REFERENCES users(id),
          project_name VARCHAR(255),
          project_data JSONB,
          status VARCHAR(30) DEFAULT 'draft',
          created_at TIMESTAMP DEFAULT NOW(),
          updated_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await pool.query(`
      ALTER TABLE lab_projects
      ADD COLUMN IF NOT EXISTS lab_type VARCHAR(50);
      ALTER TABLE lab_projects
      DROP CONSTRAINT IF EXISTS lab_projects_student_id_fkey;
      ALTER TABLE lab_projects
      ADD CONSTRAINT lab_projects_student_id_fkey
      FOREIGN KEY (student_id)
      REFERENCES users2(id)
      ON DELETE CASCADE;
    `);

    // Project gallery (controllers/labController.js's gallery* exports) —
    // a project publishes itself into a platform-wide, public gallery
    // distinct from `status`, which stays scoped to the existing
    // submit/peer-review/AI-grading flow.
    // Publishing is a separate, explicit opt-in so nothing already
    // submitted for a lesson task or classroom peer review becomes public
    // by surprise. remixed_from_id records what a remix was cloned from,
    // for attribution — set null when a project isn't a remix of anything.
    await pool.query(`
      ALTER TABLE lab_projects ADD COLUMN IF NOT EXISTS is_published BOOLEAN DEFAULT false;
      ALTER TABLE lab_projects ADD COLUMN IF NOT EXISTS published_at TIMESTAMP;
      ALTER TABLE lab_projects ADD COLUMN IF NOT EXISTS remixed_from_id INTEGER REFERENCES lab_projects(id) ON DELETE SET NULL;
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS project_likes (
        id SERIAL PRIMARY KEY,
        project_id INTEGER REFERENCES lab_projects(id) ON DELETE CASCADE,
        user_id INTEGER REFERENCES users2(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(project_id, user_id)
      );
    `);

    // Self-service report button on a gallery project — surfaced to admins
    // via the existing generic table browser (utils/allowedTables.js),
    // same as how lab_projects itself is already moderated there. No
    // dedicated review UI in v1; an admin can see/delete flagged rows and
    // unpublish the project (also via that same generic browser) through
    // that existing tool instead of a new purpose-built one.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS project_flags (
        id SERIAL PRIMARY KEY,
        project_id INTEGER REFERENCES lab_projects(id) ON DELETE CASCADE,
        reporter_id INTEGER REFERENCES users2(id) ON DELETE CASCADE,
        reason TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    // Arduino Lab 3D "Toolbox" (controllers/arduino3dModelController.js) —
    // 3D models a student saved from the 3D builder, reusable in any of
    // their projects; is_public ones are browsable/insertable by everyone
    // (like a public model library). model is the builder's own shape list
    // (fully re-editable); thumbnail is a small JPEG data URL.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS arduino_3d_models (
        id SERIAL PRIMARY KEY,
        owner_id INTEGER REFERENCES users2(id) ON DELETE CASCADE,
        name VARCHAR(120) NOT NULL,
        description TEXT,
        model JSONB NOT NULL,
        thumbnail TEXT,
        is_public BOOLEAN DEFAULT false,
        downloads INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_arduino_3d_models_owner ON arduino_3d_models(owner_id);
      CREATE INDEX IF NOT EXISTS idx_arduino_3d_models_public ON arduino_3d_models(is_public, created_at DESC);
    `);

    // Adaptive mastery signals (services/masteryPathService.js) — an
    // additive personalization layer on top of the existing, deliberately
    // unchanged linear unlock system (services/lessonCompletionService.js).
    // Fired after a quiz/lab is graded: a low score gets an AI-personalized
    // remedial tip, a very high score gets an optional stretch challenge.
    // source/source_id point at whichever quiz_submissions/lab_submissions
    // row triggered it, for traceability — not FK'd to either, since a row
    // there could later be deleted without needing to cascade this away.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS mastery_signals (
        id SERIAL PRIMARY KEY,
        student_id INTEGER REFERENCES users2(id) ON DELETE CASCADE,
        lesson_id INTEGER REFERENCES lessons(id) ON DELETE CASCADE,
        source TEXT NOT NULL,
        source_id INTEGER,
        signal_type TEXT NOT NULL,
        score INTEGER,
        message TEXT,
        dismissed BOOLEAN DEFAULT false,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS lab_submissions (
          id SERIAL PRIMARY KEY,
          project_id INTEGER REFERENCES lab_projects(id),
          submitted_by INTEGER,
          score INTEGER,
          feedback TEXT,
          graded_by INTEGER,
          submitted_at TIMESTAMP DEFAULT NOW()
      );

    `);

    // External project submissions — for coursework that can't run inside
    // any in-app sandbox (a real web server, a Docker deployment, OS-level
    // automation) and has to be built elsewhere and submitted as a file or
    // a link. A deliberately separate, parallel system from
    // module_assignments/assignment_submissions (which only scopes to a
    // module, never actually reads its uploaded file, and guesses a rubric
    // out of free-text instructions) and from course_projects/
    // project_submissions (non-functional — references a nonexistent db
    // handle and columns/constraints that don't exist). Modeled instead on
    // lab_submissions: one row per attempt, a real structured rubric, and
    // an AI grading contract validated/clamped in code.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS external_projects (
          id SERIAL PRIMARY KEY,
          lesson_id INTEGER REFERENCES lessons(id) ON DELETE CASCADE,
          module_id INTEGER REFERENCES modules(id) ON DELETE CASCADE,
          course_id INTEGER REFERENCES courses(id) ON DELETE CASCADE,
          title VARCHAR(255) NOT NULL,
          instructions TEXT,
          deliverables JSONB NOT NULL DEFAULT '[]',
          rubric JSONB NOT NULL DEFAULT '[]',
          points INTEGER DEFAULT 10,
          created_by INTEGER REFERENCES users2(id),
          created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    // Some tasks (e.g. a robotics build log, a photo of a physical project)
    // don't have anything an AI can meaningfully grade — this lets an
    // instructor turn AI grading off per task; the submission is just
    // collected with status='submitted' and left for manual review, instead
    // of forcing a rubric that doesn't really apply.
    await pool.query(`
      ALTER TABLE external_projects ADD COLUMN IF NOT EXISTS ai_graded BOOLEAN NOT NULL DEFAULT true;
    `);

    // Task-specific work materials (e.g. a starter workbook the student
    // must download and fill in to complete this task) — same { label,
    // url } shape as lessons.resources above, but scoped to one task
    // rather than the whole lesson, since a lesson may have no task at
    // all, or a task may span a whole module/course.
    await pool.query(`
      ALTER TABLE external_projects ADD COLUMN IF NOT EXISTS resources JSONB NOT NULL DEFAULT '[]';
    `);
    await pool.query(`
      ALTER TABLE external_projects ALTER COLUMN rubric DROP NOT NULL;
    `);

    // Admin-curated showcase, separate from the Labs Gallery's student
    // self-publish model (lab_projects.is_published) — an instructor
    // decides which graded external projects are good enough to feature,
    // rather than the student deciding for themselves.
    await pool.query(`
      ALTER TABLE external_project_submissions ADD COLUMN IF NOT EXISTS featured BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE external_project_submissions ADD COLUMN IF NOT EXISTS featured_by INTEGER REFERENCES users2(id);
      ALTER TABLE external_project_submissions ADD COLUMN IF NOT EXISTS featured_at TIMESTAMP;
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS external_project_submissions (
          id SERIAL PRIMARY KEY,
          external_project_id INTEGER REFERENCES external_projects(id) ON DELETE CASCADE,
          student_id INTEGER REFERENCES users2(id) ON DELETE CASCADE,
          attachments JSONB NOT NULL DEFAULT '[]',
          notes TEXT,
          status VARCHAR(20) NOT NULL DEFAULT 'grading',
          score INTEGER,
          feedback TEXT,
          criteria_breakdown JSONB,
          graded_by INTEGER REFERENCES users2(id),
          teacher_feedback TEXT,
          submitted_at TIMESTAMP DEFAULT NOW(),
          graded_at TIMESTAMP
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS playground_projects (
          id SERIAL PRIMARY KEY,
          user_id INTEGER REFERENCES users(id),
          lab_type VARCHAR(50),
          project_name VARCHAR(255),
          project_data JSONB,
          created_at TIMESTAMP DEFAULT NOW(),
          updated_at TIMESTAMP DEFAULT NOW()
      );
      
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS parent_training_invoices (
          id SERIAL PRIMARY KEY,
          parent_id INT NOT NULL REFERENCES users2(id),
          invoice_number VARCHAR(50) UNIQUE,
          training_title VARCHAR(255) DEFAULT 'Training Fee',
          agreed_amount NUMERIC(12,2) NOT NULL,
          discount NUMERIC(12,2) DEFAULT 0,
          total_paid NUMERIC(12,2) DEFAULT 0,
          balance NUMERIC(12,2) DEFAULT 0,
          payment_plan VARCHAR(30) DEFAULT 'One Time',
          due_date DATE,
          notes TEXT,
          status VARCHAR(20) DEFAULT 'pending',
          created_by INT REFERENCES users2(id),
          created_at TIMESTAMP DEFAULT NOW()
      );

      ALTER TABLE parent_training_invoices
      ADD COLUMN IF NOT EXISTS last_sent_at TIMESTAMP,
      ADD COLUMN IF NOT EXISTS last_sent_by INT REFERENCES users2(id),
      ADD COLUMN IF NOT EXISTS excess_payment NUMERIC(12,2) DEFAULT 0,
      ADD COLUMN IF NOT EXISTS final_payment_date TIMESTAMP,
      ADD COLUMN IF NOT EXISTS grace_days INT DEFAULT 5;
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS parent_payments (
        id SERIAL PRIMARY KEY,
        invoice_id INT NOT NULL
            REFERENCES parent_training_invoices(id)
            ON DELETE CASCADE,
        amount NUMERIC(12,2) NOT NULL,
        payment_method VARCHAR(50),
        transaction_reference VARCHAR(100),
        payment_note TEXT,
        receipt_number VARCHAR(50),
        recorded_by INT
            REFERENCES users2(id),
        payment_date TIMESTAMP DEFAULT NOW()
    );
      
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS invoice_students (
          id SERIAL PRIMARY KEY,
          invoice_id INT NOT NULL
              REFERENCES parent_training_invoices(id)
              ON DELETE CASCADE,
          student_id INT NOT NULL
              REFERENCES users2(id)
              ON DELETE CASCADE,
          created_at TIMESTAMP DEFAULT NOW(),
          UNIQUE(invoice_id, student_id)
      );
      
    `);

    await pool.query(`
CREATE TABLE IF NOT EXISTS newsletters (
    id SERIAL PRIMARY KEY,

    subject VARCHAR(255) NOT NULL,
    preview_text TEXT,
    message TEXT NOT NULL,
    image_url TEXT,

    sender_name VARCHAR(100),
    sender_email VARCHAR(255),

    email_template VARCHAR(50) DEFAULT 'default',

    recipient_type VARCHAR(50) NOT NULL,

    recipient_ids INTEGER[],

    send_immediately BOOLEAN DEFAULT FALSE,

    scheduled_at TIMESTAMP,
    sent_at TIMESTAMP,

    status VARCHAR(20) DEFAULT 'draft'
        CHECK (
            status IN (
                'draft',
                'scheduled',
                'sending',
                'sent',
                'cancelled',
                'failed'
            )
        ),

    total_recipients INTEGER DEFAULT 0,
    total_sent INTEGER DEFAULT 0,
    total_failed INTEGER DEFAULT 0,

    created_by INTEGER REFERENCES users2(id),

    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
);

  ALTER TABLE newsletters
  ADD COLUMN IF NOT EXISTS total_recipients INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sent_count INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS failed_count INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS delivered_count INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS opened_count INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS clicked_count INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sent_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS progress INTEGER DEFAULT 0;
`);
    
    await pool.query(`
CREATE TABLE IF NOT EXISTS newsletter_recipients (

    id SERIAL PRIMARY KEY,

    newsletter_id INTEGER
        REFERENCES newsletters(id)
        ON DELETE CASCADE,

    user_id INTEGER
        REFERENCES users2(id)
        ON DELETE CASCADE,

    email VARCHAR(255) NOT NULL,

    status VARCHAR(20)
        DEFAULT 'pending'
        CHECK (
            status IN (
                'pending',
                'sent',
                'failed'
            )
        ),

    delivered BOOLEAN DEFAULT FALSE,

    opened BOOLEAN DEFAULT FALSE,

    clicked BOOLEAN DEFAULT FALSE,

    failure_reason TEXT,

    sent_at TIMESTAMP,

    opened_at TIMESTAMP,

    clicked_at TIMESTAMP
);

  ALTER TABLE newsletter_recipients
  ADD COLUMN IF NOT EXISTS fullname VARCHAR(255);
  ALTER TABLE newsletter_recipients
  DROP CONSTRAINT newsletter_recipients_status_check;
  ALTER TABLE newsletter_recipients
  ADD CONSTRAINT newsletter_recipients_status_check
  CHECK(
    status IN
      (
        'pending',
        'sending',
        'sent',
        'failed'
      )
  );
`);
    
await pool.query(`
CREATE TABLE IF NOT EXISTS announcements (

    id SERIAL PRIMARY KEY,

    title VARCHAR(255) NOT NULL,

    message TEXT NOT NULL,

    image_url TEXT,

    type VARCHAR(30)
        DEFAULT 'information'
        CHECK (
            type IN (
                'information',
                'event',
                'success',
                'warning',
                'emergency',
                'promotion',
                'maintenance',
                'course'
            )
        ),

    priority VARCHAR(20)
        DEFAULT 'normal'
        CHECK (
            priority IN (
                'low',
                'normal',
                'high',
                'critical'
            )
        ),

    display_locations TEXT[],

    audience_type VARCHAR(50),

    audience_ids INTEGER[],

    button_text VARCHAR(100),

    button_link TEXT,

    background_color VARCHAR(30),

    text_color VARCHAR(30),

    button_color VARCHAR(30),

    show_once BOOLEAN DEFAULT FALSE,

    popup_delay INTEGER DEFAULT 0,

    dismissible BOOLEAN DEFAULT TRUE,

    allow_close BOOLEAN DEFAULT TRUE,

    start_date TIMESTAMP,

    end_date TIMESTAMP,

    status VARCHAR(20)
        DEFAULT 'draft'
        CHECK (
            status IN (
                'draft',
                'scheduled',
                'published',
                'expired',
                'archived'
            )
        ),

    created_by INTEGER
        REFERENCES users2(id),

    created_at TIMESTAMP DEFAULT NOW(),

    updated_at TIMESTAMP DEFAULT NOW()
);

ALTER TABLE announcements
ADD COLUMN IF NOT EXISTS icon VARCHAR(100),
ADD COLUMN IF NOT EXISTS expires_after_view BOOLEAN DEFAULT FALSE,
ADD COLUMN IF NOT EXISTS max_views INTEGER DEFAULT 0,
ADD COLUMN IF NOT EXISTS show_on_mobile BOOLEAN DEFAULT TRUE,
ADD COLUMN IF NOT EXISTS show_on_desktop BOOLEAN DEFAULT TRUE,
ADD COLUMN IF NOT EXISTS animation VARCHAR(50),
ADD COLUMN IF NOT EXISTS sort_order INTEGER DEFAULT 0,
ADD COLUMN IF NOT EXISTS is_featured BOOLEAN DEFAULT FALSE;
`); 
    
    await pool.query(`
CREATE TABLE IF NOT EXISTS announcement_views (

    id SERIAL PRIMARY KEY,

    announcement_id INTEGER
        REFERENCES announcements(id)
        ON DELETE CASCADE,

    user_id INTEGER
        REFERENCES users2(id)
        ON DELETE CASCADE,

    viewed_at TIMESTAMP DEFAULT NOW(),

    dismissed BOOLEAN DEFAULT FALSE,

    dismissed_at TIMESTAMP,

    clicked BOOLEAN DEFAULT FALSE,

    clicked_at TIMESTAMP,

    UNIQUE (announcement_id, user_id)
);
`);

    await pool.query(`
CREATE TABLE IF NOT EXISTS report_generation_log (
  id SERIAL PRIMARY KEY,
  report_type TEXT NOT NULL,
  scope TEXT,
  period_label TEXT,
  formats_generated TEXT[],
  audience TEXT,
  triggered_by TEXT NOT NULL,
  triggered_by_user_id INTEGER REFERENCES users2(id),
  status TEXT NOT NULL,
  error_message TEXT,
  created_at TIMESTAMP DEFAULT NOW()
);
`);

    // A saved Partnership Proposal draft — the full admin-edited `content`
    // object (see services/pitchDeckGeneratorService.js's buildDeck/
    // buildHtml shape), not a rendered PDF/PPTX, since the deck is always
    // regenerated from `content` on demand (same "single source of truth"
    // architecture as the live preview). Exists so an admin who generated
    // and liked a draft can download/send it again later, or after a
    // browser refresh, without re-running the AI draft + re-editing from
    // scratch. created_by/recipient_name/audience/template are denormalized
    // out of content purely so the "Recent Proposals" list can render
    // without loading every draft's full JSONB payload.
    await pool.query(`
CREATE TABLE IF NOT EXISTS proposal_drafts (
  id SERIAL PRIMARY KEY,
  recipient_name TEXT,
  audience TEXT,
  template TEXT,
  content JSONB NOT NULL,
  created_by INTEGER REFERENCES users2(id),
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);
`);

    // Term report cards (whole-class or one student) that the platform
    // admin generates from a classroom + term — persisted here (the PDF
    // bytes themselves, not just a file path, since a generated file on
    // disk isn't guaranteed to survive a redeploy) so the school admin can
    // view/download the same copy later without regenerating it.
    // student_id is NULL for a whole-class report; the partial unique
    // index below treats every NULL as the same "no student" slot per
    // classroom+term, which a plain UNIQUE constraint on a nullable column
    // can't do (Postgres treats every NULL as distinct).
    await pool.query(`
CREATE TABLE IF NOT EXISTS class_term_reports (
  id SERIAL PRIMARY KEY,
  school_id INTEGER REFERENCES schools(id) ON DELETE CASCADE,
  classroom_id INTEGER REFERENCES classrooms(id) ON DELETE CASCADE,
  term_id INTEGER REFERENCES academic_terms(id) ON DELETE CASCADE,
  student_id INTEGER REFERENCES users2(id) ON DELETE CASCADE,
  pdf BYTEA NOT NULL,
  filename TEXT NOT NULL,
  generated_by INTEGER REFERENCES users2(id),
  generated_at TIMESTAMP DEFAULT NOW()
);
`);

    await pool.query(`
CREATE UNIQUE INDEX IF NOT EXISTS class_term_reports_unique_idx
ON class_term_reports (school_id, classroom_id, term_id, COALESCE(student_id, 0));
`);

    // Which term a course was authorized for a school — nullable so
    // existing rows (assigned before terms had this concept) keep
    // meaning "authorized regardless of term". The old UNIQUE(school_id,
    // course_id) only allowed one row per course ever, which can't
    // represent "authorized again for a later term" as its own record —
    // replaced with a term-aware unique index (COALESCE'd so every
    // legacy NULL-term row still collapses to one slot per course, same
    // as before).
    await pool.query(`
      ALTER TABLE school_courses ADD COLUMN IF NOT EXISTS term_id INTEGER REFERENCES academic_terms(id) ON DELETE SET NULL;
    `);
    await pool.query(`
      ALTER TABLE school_courses DROP CONSTRAINT IF EXISTS school_courses_school_id_course_id_key;
    `);
    await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS school_courses_unique_idx
      ON school_courses (school_id, course_id, COALESCE(term_id, 0));
    `);

    // Confirmed record of "this course was actually worked on, in this
    // classroom, during this term" — backed by real lesson/quiz activity
    // evidence (see services/courseTermLinkService.js), not just a live
    // date-range guess. Populated two ways: a one-time backfill over a
    // school's past terms (using existing activity timestamps), and
    // ongoing real-time inserts as students complete lessons/quizzes
    // today. This is the source of truth classroom analytics and the
    // student past-course lock use for "what course happened in what
    // term", replacing on-the-fly date-windowing for terms that have
    // confirmed links.
    await pool.query(`
CREATE TABLE IF NOT EXISTS course_term_links (
  id SERIAL PRIMARY KEY,
  school_id INTEGER REFERENCES schools(id) ON DELETE CASCADE,
  classroom_id INTEGER REFERENCES classrooms(id) ON DELETE CASCADE,
  course_id INTEGER REFERENCES courses(id) ON DELETE CASCADE,
  term_id INTEGER REFERENCES academic_terms(id) ON DELETE CASCADE,
  first_activity_at TIMESTAMP,
  last_activity_at TIMESTAMP,
  source TEXT DEFAULT 'backfill',
  created_at TIMESTAMP DEFAULT NOW()
);
`);
    await pool.query(`
CREATE UNIQUE INDEX IF NOT EXISTS course_term_links_unique_idx
ON course_term_links (classroom_id, course_id, term_id);
`);

    // Records a student paying (from wallet) or a school admin manually
    // reactivating a specific ended term for a specific student, so they
    // regain access to continue any incomplete lessons/quizzes in that
    // term's courses. One row per (student, term) — reactivation is an
    // all-or-nothing state for that term, not per-course.
    await pool.query(`
CREATE TABLE IF NOT EXISTS student_term_reactivations (
  id SERIAL PRIMARY KEY,
  student_id INTEGER REFERENCES users2(id) ON DELETE CASCADE,
  school_id INTEGER REFERENCES schools(id) ON DELETE CASCADE,
  term_id INTEGER REFERENCES academic_terms(id) ON DELETE CASCADE,
  amount_paid NUMERIC NOT NULL DEFAULT 0,
  reactivated_by TEXT NOT NULL CHECK (reactivated_by IN ('student_payment', 'admin')),
  reactivated_by_user_id INTEGER REFERENCES users2(id),
  transaction_reference TEXT,
  created_at TIMESTAMP DEFAULT NOW(),
  UNIQUE(student_id, term_id)
);
`);

    // Allow a parent to be the one who paid for a reactivation too (the
    // parent dashboard's "Pay & Unlock" flow), not just the student
    // themself or an admin. The CHECK above was declared inline at table
    // creation, so Postgres auto-named it
    // `student_term_reactivations_reactivated_by_check` — drop-and-recreate
    // is the idempotent way to widen an inline CHECK's allowed values.
    await pool.query(`
ALTER TABLE student_term_reactivations DROP CONSTRAINT IF EXISTS student_term_reactivations_reactivated_by_check;
ALTER TABLE student_term_reactivations ADD CONSTRAINT student_term_reactivations_reactivated_by_check
  CHECK (reactivated_by IN ('student_payment', 'admin', 'parent_payment'));
`);

    // Cross-role in-app notification feed. One row per notification per
    // recipient (fan-out is done at insert time, not read time) so
    // per-user read state is a plain boolean column, no join table needed.
    await pool.query(`
CREATE TABLE IF NOT EXISTS notifications (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users2(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT,
  url TEXT,
  is_read BOOLEAN DEFAULT false,
  created_at TIMESTAMP DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON notifications(user_id, is_read);
`);

    // push_subscriptions never had a uniqueness guarantee on endpoint, so
    // the same browser subscription could accumulate duplicate rows, and
    // POST /subscribe had no way to correct a stale user_id (e.g. a shared
    // device where someone else logs in later) — dedupe existing rows
    // before adding the constraint that makes the upsert in routes/userRoutes.js
    // possible, same drop-then-add idempotent pattern used above for
    // student_term_reactivations' CHECK constraint.
    await pool.query(`
      DELETE FROM push_subscriptions a USING push_subscriptions b
      WHERE a.id > b.id AND a.endpoint = b.endpoint;
    `);
    await pool.query(`
      ALTER TABLE push_subscriptions DROP CONSTRAINT IF EXISTS push_subscriptions_endpoint_key;
      ALTER TABLE push_subscriptions ADD CONSTRAINT push_subscriptions_endpoint_key UNIQUE(endpoint);
    `);
    await pool.query(`
      ALTER TABLE school_courses DROP CONSTRAINT IF EXISTS school_courses_school_id_course_id_key;
    `);
    await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS school_courses_unique_idx
      ON school_courses (school_id, course_id, COALESCE(term_id, 0));
    `);

    // Confirmed record of "this course was actually worked on, in this
    // classroom, during this term" — backed by real lesson/quiz activity
    // evidence (see services/courseTermLinkService.js), not just a live
    // date-range guess. Populated two ways: a one-time backfill over a
    // school's past terms (using existing activity timestamps), and
    // ongoing real-time inserts as students complete lessons/quizzes
    // today. This is the source of truth classroom analytics and the
    // student past-course lock use for "what course happened in what
    // term", replacing on-the-fly date-windowing for terms that have
    // confirmed links.
    await pool.query(`
CREATE TABLE IF NOT EXISTS course_term_links (
  id SERIAL PRIMARY KEY,
  school_id INTEGER REFERENCES schools(id) ON DELETE CASCADE,
  classroom_id INTEGER REFERENCES classrooms(id) ON DELETE CASCADE,
  course_id INTEGER REFERENCES courses(id) ON DELETE CASCADE,
  term_id INTEGER REFERENCES academic_terms(id) ON DELETE CASCADE,
  first_activity_at TIMESTAMP,
  last_activity_at TIMESTAMP,
  source TEXT DEFAULT 'backfill',
  created_at TIMESTAMP DEFAULT NOW()
);
`);
    await pool.query(`
CREATE UNIQUE INDEX IF NOT EXISTS course_term_links_unique_idx
ON course_term_links (classroom_id, course_id, term_id);
`);

    // Records a student paying (from wallet) or a school admin manually
    // reactivating a specific ended term for a specific student, so they
    // regain access to continue any incomplete lessons/quizzes in that
    // term's courses. One row per (student, term) — reactivation is an
    // all-or-nothing state for that term, not per-course.
    await pool.query(`
CREATE TABLE IF NOT EXISTS student_term_reactivations (
  id SERIAL PRIMARY KEY,
  student_id INTEGER REFERENCES users2(id) ON DELETE CASCADE,
  school_id INTEGER REFERENCES schools(id) ON DELETE CASCADE,
  term_id INTEGER REFERENCES academic_terms(id) ON DELETE CASCADE,
  amount_paid NUMERIC NOT NULL DEFAULT 0,
  reactivated_by TEXT NOT NULL CHECK (reactivated_by IN ('student_payment', 'admin')),
  reactivated_by_user_id INTEGER REFERENCES users2(id),
  transaction_reference TEXT,
  created_at TIMESTAMP DEFAULT NOW(),
  UNIQUE(student_id, term_id)
);
`);

    // Allow a parent to be the one who paid for a reactivation too (the
    // parent dashboard's "Pay & Unlock" flow), not just the student
    // themself or an admin. The CHECK above was declared inline at table
    // creation, so Postgres auto-named it
    // `student_term_reactivations_reactivated_by_check` — drop-and-recreate
    // is the idempotent way to widen an inline CHECK's allowed values.
    await pool.query(`
ALTER TABLE student_term_reactivations DROP CONSTRAINT IF EXISTS student_term_reactivations_reactivated_by_check;
ALTER TABLE student_term_reactivations ADD CONSTRAINT student_term_reactivations_reactivated_by_check
  CHECK (reactivated_by IN ('student_payment', 'admin', 'parent_payment'));
`);

    // Lets a parent opt out of the weekly digest email (cron/parentWeeklyDigest.js)
    // via a no-login-required unsubscribe link, without needing a full
    // notification-preferences table for just this one flag.
    await pool.query(`
      ALTER TABLE users2 ADD COLUMN IF NOT EXISTS weekly_digest_opt_out BOOLEAN DEFAULT false;
    `);

    // Public shareable achievement page — parent-only opt-in (off by
    // default), access only via an unguessable slug, never the raw id.
    await pool.query(`
      ALTER TABLE users2 ADD COLUMN IF NOT EXISTS public_profile_enabled BOOLEAN DEFAULT false;
      ALTER TABLE users2 ADD COLUMN IF NOT EXISTS public_profile_slug TEXT UNIQUE;
    `);

    // Referral program (services/referralService.js) — referral_code is a
    // parent's own shareable invite code (lazy-generated, same pattern as
    // public_profile_slug above); referred_by_user_id records which
    // parent's code a new parent signed up through; referral_reward_given
    // is a one-shot claim flag on the REFERRED parent's row so the badge
    // bonus can only ever fire once, from controllers/studentController.js
    // completeLesson's first-ever-lesson check.
    await pool.query(`
      ALTER TABLE users2 ADD COLUMN IF NOT EXISTS referral_code TEXT UNIQUE;
      ALTER TABLE users2 ADD COLUMN IF NOT EXISTS referred_by_user_id INTEGER REFERENCES users2(id);
      ALTER TABLE users2 ADD COLUMN IF NOT EXISTS referral_reward_given BOOLEAN DEFAULT false;
      ALTER TABLE pending_users ADD COLUMN IF NOT EXISTS referral_code TEXT;
    `);

    // Note: the referral bonus check actually lives in submitLessonQuiz now
    // (completeLesson, mentioned when the columns above were added, turned
    // out to be dead/never called from the frontend — fixed alongside the
    // two tables below).

    // One reflection per student per lesson — "what clicked / what's still
    // fuzzy", shown after quiz-submission's existing celebration-modal
    // chain in views/student/dashboard.ejs. Resubmitting overwrites via
    // ON CONFLICT DO UPDATE in the controller, kept simple (no history).
    await pool.query(`
      CREATE TABLE IF NOT EXISTS lesson_reflections (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users2(id) ON DELETE CASCADE,
        lesson_id INTEGER REFERENCES lessons(id) ON DELETE CASCADE,
        what_clicked TEXT,
        still_fuzzy TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(user_id, lesson_id)
      );
    `);

    // Peer review on lab_projects — classroom scope is derived at query
    // time via user_school (controllers/peerReviewController.js), not
    // stored here, so this never needs to change if a project's owner
    // moves classrooms. One review per (project, reviewer).
    await pool.query(`
      CREATE TABLE IF NOT EXISTS project_reviews (
        id SERIAL PRIMARY KEY,
        project_id INTEGER REFERENCES lab_projects(id) ON DELETE CASCADE,
        reviewer_id INTEGER REFERENCES users2(id) ON DELETE CASCADE,
        rating INTEGER CHECK (rating BETWEEN 1 AND 5),
        comment TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(project_id, reviewer_id)
      );
    `);

    // Coins: a spendable gamification currency, deliberately separate from
    // both XP (decorative, never spent) and wallet_balance2 (real Paystack
    // money) — see services/coinService.js. last_streak_coin_date dedupes
    // the once-per-day login-streak bonus; equipped_avatar_frame is a key
    // into the hardcoded catalog in utils/avatarFrames.js, not a table,
    // since the catalog isn't admin-editable in v1.
    await pool.query(`
      ALTER TABLE users2 ADD COLUMN IF NOT EXISTS coins INTEGER DEFAULT 0;
      ALTER TABLE users2 ADD COLUMN IF NOT EXISTS last_streak_coin_date DATE;
      ALTER TABLE users2 ADD COLUMN IF NOT EXISTS equipped_avatar_frame TEXT;
      ALTER TABLE users2 ADD COLUMN IF NOT EXISTS last_greeted_date DATE;
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS coin_history (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users2(id) ON DELETE CASCADE,
        amount INTEGER NOT NULL,
        reason TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    // Records which calendar date a streak-freeze protected — see
    // services/streakService.js, which treats a frozen date as a valid
    // bridge day when walking back through activity dates.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS streak_freezes (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users2(id) ON DELETE CASCADE,
        freeze_date DATE NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(user_id, freeze_date)
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS user_unlocked_frames (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users2(id) ON DELETE CASCADE,
        frame_key TEXT NOT NULL,
        unlocked_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(user_id, frame_key)
      );
    `);

    // Generalized ownership table for every NEW coin-shop item type (profile
    // banners, title tags, ...) so each addition to utils/shopCatalog.js
    // doesn't need its own dedicated table the way avatar frames did.
    // item_type keys into shopCatalog's CATALOGS map; item_key into the
    // matching catalog array. Equip state itself still lives on users2
    // (equipped_profile_banner / equipped_title_tag) so a single indexed
    // lookup at render time works exactly like equipped_avatar_frame does.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS user_unlocks (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users2(id) ON DELETE CASCADE,
        item_type TEXT NOT NULL,
        item_key TEXT NOT NULL,
        unlocked_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(user_id, item_type, item_key)
      );
    `);

    // equipped_profile_banner / equipped_title_tag: same "key into a
    // hardcoded catalog" pattern as equipped_avatar_frame above.
    // xp_boost_uses_remaining: a purchased XP multiplier is consumed by
    // awardXp (services/lessonCompletionService.js) one lesson/quiz/lab
    // completion at a time — no unlock/equip needed since it's a
    // consumable, not a cosmetic.
    await pool.query(`
      ALTER TABLE users2 ADD COLUMN IF NOT EXISTS equipped_profile_banner TEXT;
      ALTER TABLE users2 ADD COLUMN IF NOT EXISTS equipped_title_tag TEXT;
      ALTER TABLE users2 ADD COLUMN IF NOT EXISTS xp_boost_uses_remaining INTEGER DEFAULT 0;
    `);

    // XP exchange: redeemable_xp is a spendable balance kept separate from
    // xp itself, which drives Level (utils/xpLevels.js) and must never go
    // down. redeemable_xp increases in lockstep with xp whenever it's
    // earned (see the isNewCompletion gate in submitLessonQuiz), but only
    // redeemable_xp decreases when a student cashes points in for coins
    // or wallet credit (services/xpExchangeService.js) — xp/Level stay
    // exactly as they'd be with no exchange feature at all.
    await pool.query(`
      ALTER TABLE users2 ADD COLUMN IF NOT EXISTS redeemable_xp INTEGER DEFAULT 0;
      ALTER TABLE users2 ADD COLUMN IF NOT EXISTS redeemable_xp_initialized BOOLEAN DEFAULT false;
      ALTER TABLE users2 ADD COLUMN IF NOT EXISTS welcome_bonus_awarded BOOLEAN DEFAULT false;
    `);

    // One-time backfill: give every pre-existing user (who has never had
    // this run before) redeemable_xp matching their current xp total, so
    // XP they already earned under the old code is actually cashable.
    // Guarded by redeemable_xp_initialized so this is a no-op on every
    // boot after the first — never re-syncs redeemable_xp back up to xp
    // for someone who's since legitimately spent some down.
    await pool.query(`
      UPDATE users2 SET redeemable_xp = xp, redeemable_xp_initialized = true
      WHERE redeemable_xp_initialized = false OR redeemable_xp_initialized IS NULL;
    `);

    // One-time backfill: 200 welcome-bonus coins for every user who
    // predates this feature. Same idempotency guard pattern — safe to
    // rerun on every boot, only ever awards once per user.
    await pool.query(`
      WITH awarded AS (
        UPDATE users2 SET coins = COALESCE(coins,0) + 200, welcome_bonus_awarded = true
        WHERE welcome_bonus_awarded = false OR welcome_bonus_awarded IS NULL
        RETURNING id
      )
      INSERT INTO coin_history (user_id, amount, reason)
      SELECT id, 200, 'Welcome bonus' FROM awarded;
    `);

    // Trigger (not JS) so every future users2 row — self-signup, school
    // admin adding a student/teacher, platform admin creating a user, a
    // parent adding a child, or any path added later nobody remembers to
    // wire up individually — gets the 200-coin welcome bonus with no
    // exceptions. A deliberate one-off deviation from this codebase's
    // usual all-in-JS convention, justified by that "no exceptions, ever"
    // requirement — grepping INSERT INTO users2 turns up 8+ separate call
    // sites already, and missing one silently breaks the guarantee.
    await pool.query(`
      CREATE OR REPLACE FUNCTION award_welcome_coins() RETURNS TRIGGER AS $$
      BEGIN
        UPDATE users2 SET coins = COALESCE(coins,0) + 200, welcome_bonus_awarded = true WHERE id = NEW.id;
        INSERT INTO coin_history (user_id, amount, reason) VALUES (NEW.id, 200, 'Welcome bonus');
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);
    await pool.query(`DROP TRIGGER IF EXISTS trg_welcome_coins ON users2;`);
    await pool.query(`
      CREATE TRIGGER trg_welcome_coins AFTER INSERT ON users2
      FOR EACH ROW EXECUTE FUNCTION award_welcome_coins();
    `);

    // wallet_transactions.type needs a new value for XP->wallet cash-outs,
    // and again here for wallet->coins purchases (services/coinService.js's
    // buyCoinsWithWallet) — same DROP+re-ADD pattern each time a new
    // transaction type is introduced, safe to rerun every boot.
    await pool.query(`
      ALTER TABLE wallet_transactions DROP CONSTRAINT IF EXISTS wallet_transactions_type_check;
      ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_type_check
        CHECK (type IN ('fund','parent_fund','course_enrollment','term_reactivation','parent_term_reactivation','xp_exchange','coin_purchase'));
    `);

    // table for lab asset categories (sprites/backgrounds, per lab type)
    await pool.query(
      `CREATE TABLE IF NOT EXISTS lab_asset_categories (
        id SERIAL PRIMARY KEY,
        lab_type TEXT NOT NULL DEFAULT 'blockly',
        asset_type TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      );`
    );

    // table for lab assets (uploaded sprites/backgrounds)
    await pool.query(
      `CREATE TABLE IF NOT EXISTS lab_assets (
        id SERIAL PRIMARY KEY,
        lab_type TEXT NOT NULL DEFAULT 'blockly',
        asset_type TEXT NOT NULL,
        category_id INT REFERENCES lab_asset_categories(id) ON DELETE SET NULL,
        name TEXT NOT NULL,
        asset_url TEXT NOT NULL,
        uploaded_by INT REFERENCES users2(id),
        created_at TIMESTAMP DEFAULT NOW()
      );`
    );

    // Admin-curated costumes pre-attached to a sprite asset — a student
    // adding that sprite gets these seeded onto its costumes list
    // automatically (see controllers/labController.js's getBlocklyLab and
    // public/labs/js/blocklyLab.js's createSprite). Sprite-only; backgrounds
    // have no costume concept.
    await pool.query(
      `CREATE TABLE IF NOT EXISTS lab_asset_costumes (
        id SERIAL PRIMARY KEY,
        lab_asset_id INT NOT NULL REFERENCES lab_assets(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        asset_url TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW()
      );`
    );

    // Admin-curated sound clips pre-attached to a sprite asset — same shape
    // and purpose as lab_asset_costumes above, for the Sound category's
    // start/play-until-done blocks. Sprite-only.
    await pool.query(
      `CREATE TABLE IF NOT EXISTS lab_asset_sounds (
        id SERIAL PRIMARY KEY,
        lab_asset_id INT NOT NULL REFERENCES lab_assets(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        asset_url TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW()
      );`
    );

    // One-time seed of the sprites/backgrounds that used to be hardcoded in
    // the Blockly editor template, so switching to the DB-driven picker
    // doesn't make any of them disappear. Guarded on lab_assets being
    // empty so this never re-inserts/duplicates on later boots.
    const labAssetCount = await pool.query("SELECT COUNT(*) FROM lab_assets");
    if (parseInt(labAssetCount.rows[0].count, 10) === 0) {
      const spriteCategory = await pool.query(
        `INSERT INTO lab_asset_categories (lab_type, asset_type, name) VALUES ('blockly','sprite','Classic') RETURNING id`
      );
      const backgroundCategory = await pool.query(
        `INSERT INTO lab_asset_categories (lab_type, asset_type, name) VALUES ('blockly','background','Classic') RETURNING id`
      );
      const spriteCategoryId = spriteCategory.rows[0].id;
      const backgroundCategoryId = backgroundCategory.rows[0].id;

      const defaultSprites = [
        ["Jay", "/labs/images/sprites/Jay.png"],
        ["cat", "/labs/images/sprites/cat.png"],
        ["dog", "/labs/images/sprites/dog.png"],
      ];
      const defaultBackgrounds = [
        ["beach", "/labs/images/backgrounds/beach.webp"],
        ["beach2", "/labs/images/backgrounds/beach2.webp"],
        ["underwater", "/labs/images/backgrounds/underwater.webp"],
      ];

      for (const [name, url] of defaultSprites) {
        await pool.query(
          `INSERT INTO lab_assets (lab_type, asset_type, category_id, name, asset_url) VALUES ('blockly','sprite',$1,$2,$3)`,
          [spriteCategoryId, name, url]
        );
      }
      for (const [name, url] of defaultBackgrounds) {
        await pool.query(
          `INSERT INTO lab_assets (lab_type, asset_type, category_id, name, asset_url) VALUES ('blockly','background',$1,$2,$3)`,
          [backgroundCategoryId, name, url]
        );
      }
    }

    // Arduino Lab's component palette reuses these SAME lab_assets/
    // lab_asset_categories tables (lab_type='arduino', asset_type=
    // 'component') instead of new ones — the schema was already generic
    // across lab types. asset_url holds the component's tag name (e.g.
    // 'wokwi-led') rather than an image URL here; there's nothing to
    // upload, just a tag to place on the canvas. Two columns these rows
    // need that sprites/backgrounds never did: `enabled` (admin can hide
    // a component from students without deleting its catalog entry) and
    // `sort_order` (palette cards render in a controlled order, not
    // creation order). Added via ALTER instead of the CREATE TABLE
    // above so this stays safe to rerun on every boot without dropping
    // the table sprites/backgrounds already depend on.
    await pool.query(
      `ALTER TABLE lab_assets ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT true;`
    );
    await pool.query(
      `ALTER TABLE lab_assets ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;`
    );

    // One-time seed of the components that used to be hardcoded in the
    // Arduino editor template, so switching to the DB-driven, admin-
    // curated palette doesn't make any of them disappear. Guarded on no
    // arduino components existing yet, same pattern as the sprite/
    // background seed above.
    const arduinoComponentCount = await pool.query(
      `SELECT COUNT(*) FROM lab_assets WHERE lab_type = 'arduino' AND asset_type = 'component'`
    );
    if (parseInt(arduinoComponentCount.rows[0].count, 10) === 0) {
      const arduinoCategoryNames = ["Boards", "Prototyping", "Output", "Input", "Sensors"];
      const arduinoCategoryIds = {};
      for (const name of arduinoCategoryNames) {
        const res = await pool.query(
          `INSERT INTO lab_asset_categories (lab_type, asset_type, name) VALUES ('arduino','component',$1) RETURNING id`,
          [name]
        );
        arduinoCategoryIds[name] = res.rows[0].id;
      }

      // tag, label, category, sort_order — exactly the 12 parts that were
      // hardcoded in views/labs/arduino/editor.ejs before this migration.
      const defaultArduinoComponents = [
        ["wokwi-arduino-uno", "Arduino Uno", "Boards", 0],
        ["wokwi-arduino-nano", "Arduino Nano", "Boards", 1],
        ["custom-breadboard", "Breadboard", "Prototyping", 0],
        ["wokwi-led", "LED", "Output", 0],
        ["wokwi-rgb-led", "RGB LED", "Output", 1],
        ["wokwi-buzzer", "Buzzer", "Output", 2],
        ["wokwi-servo", "Servo Motor", "Output", 3],
        ["wokwi-pushbutton", "Push Button", "Input", 0],
        ["wokwi-slide-switch", "Slide Switch", "Input", 1],
        ["wokwi-potentiometer", "Potentiometer", "Input", 2],
        ["wokwi-photoresistor-sensor", "Light Sensor", "Sensors", 0],
        ["wokwi-dht22", "DHT22", "Sensors", 1],
      ];
      for (const [tag, label, category, sortOrder] of defaultArduinoComponents) {
        await pool.query(
          `INSERT INTO lab_assets (lab_type, asset_type, category_id, name, asset_url, sort_order) VALUES ('arduino','component',$1,$2,$3,$4)`,
          [arduinoCategoryIds[category], label, tag, sortOrder]
        );
      }
    }

    // The catalog's addable set grew (admin component catalog expansion)
    // to include actuators and I2C/SPI/RF modules — two categories that
    // didn't exist yet on installs whose one-time seed above already ran
    // and therefore skipped. Guarded on name existing rather than on the
    // component-count-is-zero check above, so this safely backfills the
    // two new categories on every boot without touching the original 12
    // components or anything admin has since edited.
    for (const name of ["Actuators", "Modules"]) {
      await pool.query(
        `INSERT INTO lab_asset_categories (lab_type, asset_type, name)
         SELECT 'arduino', 'component', $1
         WHERE NOT EXISTS (
           SELECT 1 FROM lab_asset_categories
           WHERE lab_type = 'arduino' AND asset_type = 'component' AND name = $1
         )`,
        [name]
      );
    }

    // Archive-before-delete: "Delete" on a school, a user, a course, a
    // module or a lesson now archives it first (archived_at IS NULL means
    // live/normal) instead of immediately running the cascading DELETE
    // these tables' many ON DELETE CASCADE foreign keys would otherwise
    // trigger. Permanent delete is a separate, later, admin-only action
    // from the Archive screen (services/archiveService.js). Deliberately
    // NOT the same mechanism as user_school.is_active, which is a
    // lighter-weight "left this specific school" flag that never blocks
    // login — see services/archiveService.js for the full distinction.
    await pool.query(`
      ALTER TABLE users2  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP;
      ALTER TABLE users2  ADD COLUMN IF NOT EXISTS archived_by INTEGER REFERENCES users2(id);
      ALTER TABLE schools ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP;
      ALTER TABLE schools ADD COLUMN IF NOT EXISTS archived_by INTEGER REFERENCES users2(id);
      ALTER TABLE courses ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP;
      ALTER TABLE courses ADD COLUMN IF NOT EXISTS archived_by INTEGER REFERENCES users2(id);
      ALTER TABLE modules ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP;
      ALTER TABLE modules ADD COLUMN IF NOT EXISTS archived_by INTEGER REFERENCES users2(id);
      ALTER TABLE lessons ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP;
      ALTER TABLE lessons ADD COLUMN IF NOT EXISTS archived_by INTEGER REFERENCES users2(id);
    `);

    // Archive-before-delete, round 2 — same mechanism, extended to the
    // next tier of entities with real dependent data at stake:
    // classrooms (teacher/instructor/course assignments, every student's
    // placement), academic terms (enrollments, quotes, attendance),
    // external project task definitions (real graded submissions),
    // events (registrations + payments), and school billing quotes
    // (payment records). See services/archiveService.js.
    await pool.query(`
      ALTER TABLE classrooms        ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP;
      ALTER TABLE classrooms        ADD COLUMN IF NOT EXISTS archived_by INTEGER REFERENCES users2(id);
      ALTER TABLE academic_terms    ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP;
      ALTER TABLE academic_terms    ADD COLUMN IF NOT EXISTS archived_by INTEGER REFERENCES users2(id);
      ALTER TABLE external_projects ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP;
      ALTER TABLE external_projects ADD COLUMN IF NOT EXISTS archived_by INTEGER REFERENCES users2(id);
      ALTER TABLE events            ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP;
      ALTER TABLE events            ADD COLUMN IF NOT EXISTS archived_by INTEGER REFERENCES users2(id);
      ALTER TABLE quotes            ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP;
      ALTER TABLE quotes            ADD COLUMN IF NOT EXISTS archived_by INTEGER REFERENCES users2(id);
      ALTER TABLE lab_projects      ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP;
      ALTER TABLE lab_projects      ADD COLUMN IF NOT EXISTS archived_by INTEGER REFERENCES users2(id);
    `);

    // A switchable certificate template library — client asked to be able
    // to upload more than the single global template company_info's
    // certificate_* columns support. services/issueCertificate.js's
    // renderAndUploadCertificate prefers the row with is_active=true here,
    // falling back to company_info when this table is empty (so nothing
    // changes until an admin actually saves a template here). Only one
    // row is ever active at a time — enforced in application code
    // (controllers/companyController.js's activateCertificateTemplate),
    // not a DB constraint, same style as other single-active-row patterns
    // in this codebase.
    await pool.query(
      `CREATE TABLE IF NOT EXISTS certificate_templates (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        background_url TEXT NOT NULL,
        signature_url TEXT,
        signee_name TEXT,
        title TEXT,
        is_active BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMP DEFAULT NOW()
      );`
    );

    // Per-course template override (client-requested) — a course with no
    // assignment here uses whichever certificate_templates row has
    // is_active=true (the "default" template); ON DELETE SET NULL so
    // deleting an assigned template just falls a course back to the
    // default rather than breaking it.
    await pool.query(
      `ALTER TABLE courses ADD COLUMN IF NOT EXISTS certificate_template_id INT REFERENCES certificate_templates(id) ON DELETE SET NULL;`
    );

    // A second, privacy-safe render of a student's real certificate —
    // same template/background/signature as the real one, but with the
    // public page's redacted "First L." name baked in instead of the real
    // full legal name — so the public certificate-share page
    // (routes/publicRoutes.js's /achievements/:slug/certificate/:certId)
    // can show the actual certificate artwork instead of a plain text
    // card. Generated lazily on first share, then cached here.
    await pool.query(
      `ALTER TABLE user_certificates ADD COLUMN IF NOT EXISTS public_certificate_url TEXT;`
    );

    // Student Portfolio/CV Builder — a student's own free-text additions
    // (competitions, outside experience, extra projects not tracked by any
    // lab/course system) alongside the auto-pulled course/certificate/
    // badge/project data already in the platform. Deliberately has no
    // course_id: these are whole-CV-level extras, not tied to one course.
    await pool.query(
      `CREATE TABLE IF NOT EXISTS portfolio_entries (
        id SERIAL PRIMARY KEY,
        student_id INT NOT NULL REFERENCES users2(id) ON DELETE CASCADE,
        entry_type TEXT NOT NULL DEFAULT 'other',
        title TEXT NOT NULL,
        organization TEXT,
        entry_year TEXT,
        description TEXT,
        link_url TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );`
    );

    // AI-generated CV/portfolio summaries (services/portfolioService.js).
    // course_id NULL = the full, all-courses summary; a non-null course_id
    // is that one course's own summary. Generated on demand (a student
    // clicks "Regenerate"), never automatically, so it stays a bounded,
    // explicit AI cost rather than a per-page-load one. No UNIQUE
    // constraint here on purpose — Postgres treats NULL as distinct from
    // itself, which would let several "aggregate" (course_id IS NULL) rows
    // pile up under a naive UNIQUE(student_id, course_id); the service
    // does its own select-then-update-or-insert instead.
    await pool.query(
      `CREATE TABLE IF NOT EXISTS portfolio_summaries (
        id SERIAL PRIMARY KEY,
        student_id INT NOT NULL REFERENCES users2(id) ON DELETE CASCADE,
        course_id INT REFERENCES courses(id) ON DELETE CASCADE,
        summary_text TEXT NOT NULL,
        generated_at TIMESTAMP DEFAULT NOW()
      );`
    );

    // Compulsory student feedback survey, shown right after finishing a
    // COURSE (every module/lesson in it done — the same completion signal
    // that already issues a certificate, see user_certificates below) and
    // re-prompted on every later lesson open until answered
    // (controllers/surveyController.js, services/surveyService.js) — one
    // global, admin-editable question bank reused for every course, not a
    // per-course copy. Originally triggered per-MODULE; moved to
    // per-COURSE since asking after every module was too frequent.
    // `scope` separates this ('course') from the unrelated, independently
    // -triggered general platform-experience survey ('platform') — see
    // platform_survey_submissions below — sharing one admin-managed bank
    // and page rather than building a second parallel CRUD.
    await pool.query(
      `CREATE TABLE IF NOT EXISTS survey_questions (
        id SERIAL PRIMARY KEY,
        question_text TEXT NOT NULL,
        question_type TEXT NOT NULL DEFAULT 'multiple_choice',
        options JSONB,
        category TEXT,
        order_number INTEGER NOT NULL DEFAULT 0,
        is_active BOOLEAN NOT NULL DEFAULT true,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );`
    );
    await pool.query(
      `ALTER TABLE survey_questions ADD COLUMN IF NOT EXISTS scope TEXT NOT NULL DEFAULT 'course';`
    );

    // One row per student per course once they've submitted the survey —
    // the unique index below is what makes "has this student already
    // given feedback for this course" a single cheap existence check.
    // module_id is the ORIGINAL per-module column, kept (now nullable)
    // purely so any rows created before the per-course move stay valid
    // historical records; every new row uses course_id instead.
    await pool.query(
      `CREATE TABLE IF NOT EXISTS survey_submissions (
        id SERIAL PRIMARY KEY,
        student_id INT NOT NULL REFERENCES users2(id) ON DELETE CASCADE,
        module_id INT REFERENCES modules(id) ON DELETE CASCADE,
        submitted_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(student_id, module_id)
      );`
    );
    await pool.query(`ALTER TABLE survey_submissions ALTER COLUMN module_id DROP NOT NULL;`);
    await pool.query(
      `ALTER TABLE survey_submissions ADD COLUMN IF NOT EXISTS course_id INT REFERENCES courses(id) ON DELETE CASCADE;`
    );
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_survey_submissions_student_course ON survey_submissions(student_id, course_id);`
    );

    // Set on every row inserted by a backlog catch-up submission
    // (services/surveyService.js's submitSurveyAnswers) — a student with
    // more than one course owed at once answers ONE combined survey, and
    // every owed course still gets its own exemption row here so none of
    // them can re-trigger the prompt, but only the first actually has
    // survey_answers attached. Flagged mainly so this is visible/debuggable,
    // not because any query strictly depends on it (see getResponses'
    // comment on counting submissions via survey_answers instead).
    await pool.query(
      `ALTER TABLE survey_submissions ADD COLUMN IF NOT EXISTS is_backlog_catchup BOOLEAN NOT NULL DEFAULT false;`
    );

    // General platform-experience feedback (survey_questions rows with
    // scope='platform') reuses this same submissions table — course_id
    // stays NULL for these rows (Postgres treats NULLs as distinct in a
    // unique index, so any number of a student's platform submissions
    // coexist fine with the student+course unique index above) — rather
    // than a separate table, which survey_answers' submission_id FK
    // couldn't point at without a second, duplicate answers table.
    // Unlike the once-per-course survey, a student answers this many
    // times over their lifetime, so `scope` is what tells a platform row
    // apart from a course row, not a once-per-entity existence check.
    // services/surveyService.js's isEligibleForPlatformFeedback reads
    // MAX(submitted_at) WHERE scope='platform' (falling back to the
    // student's account creation date) to enforce "at least ~14 days
    // since they last answered" before even rolling the random
    // per-page-load chance.
    await pool.query(
      `ALTER TABLE survey_submissions ADD COLUMN IF NOT EXISTS scope TEXT NOT NULL DEFAULT 'course';`
    );

    // question_id is ON DELETE SET NULL (not CASCADE) and question_text_snapshot
    // is stored redundantly so a question the admin later edits or removes
    // doesn't corrupt or blank out historical answers already collected
    // under its original wording.
    await pool.query(
      `CREATE TABLE IF NOT EXISTS survey_answers (
        id SERIAL PRIMARY KEY,
        submission_id INT NOT NULL REFERENCES survey_submissions(id) ON DELETE CASCADE,
        question_id INT REFERENCES survey_questions(id) ON DELETE SET NULL,
        question_text_snapshot TEXT NOT NULL,
        answer_text TEXT NOT NULL
      );`
    );

    // Seed a sensible default question set exactly once — if an admin has
    // since deleted every question on purpose, leave it empty rather than
    // re-seeding behind their back.
    const existingSurveyQuestions = await pool.query("SELECT COUNT(*) FROM survey_questions");
    if (parseInt(existingSurveyQuestions.rows[0].count, 10) === 0) {
      await pool.query(`
        INSERT INTO survey_questions (question_text, question_type, options, category, order_number) VALUES
        ('How helpful were the videos in this module?', 'multiple_choice', '["Very helpful","Somewhat helpful","Not helpful","I didn''t watch any videos"]', 'video', 1),
        ('How clear were the lesson notes?', 'multiple_choice', '["Very clear","Somewhat clear","Confusing","I didn''t read them"]', 'notes', 2),
        ('How useful were the lesson slides?', 'multiple_choice', '["Very useful","Somewhat useful","Not useful","I didn''t use them"]', 'slides', 3),
        ('How was the difficulty of the quiz in this module?', 'multiple_choice', '["Too easy","Just right","Too hard"]', 'quiz', 4),
        ('How helpful were the flashcards?', 'multiple_choice', '["Very helpful","Somewhat helpful","Not helpful","I didn''t use them"]', 'flashcards', 5),
        ('How easy was it to use the platform for this module?', 'multiple_choice', '["Very easy","Easy","A bit difficult","Very difficult"]', 'platform', 6),
        ('Overall, how was this module for you?', 'multiple_choice', '["Excellent","Good","Okay","Poor"]', 'overall', 7),
        ('What is one thing we could improve?', 'text', NULL, 'improvement', 8);
      `);
    }

    // Starter question set for the 'platform' scope — independent gate
    // from the course-scope seed above (so it still runs even if that
    // one already fired before this scope existed), same "never
    // re-seed if an admin emptied it on purpose" rule.
    const existingPlatformQuestions = await pool.query(
      "SELECT COUNT(*) FROM survey_questions WHERE scope = 'platform'"
    );
    if (parseInt(existingPlatformQuestions.rows[0].count, 10) === 0) {
      await pool.query(`
        INSERT INTO survey_questions (question_text, question_type, options, category, order_number, scope) VALUES
        ('How easy is it to find your way around the platform?', 'multiple_choice', '["Very easy","Easy","A bit difficult","Very difficult"]', 'navigation', 1, 'platform'),
        ('How would you rate the platform overall so far?', 'multiple_choice', '["Excellent","Good","Okay","Poor"]', 'overall', 2, 'platform'),
        ('How likely are you to recommend this platform to a friend?', 'multiple_choice', '["Very likely","Likely","Not sure","Unlikely"]', 'recommend', 3, 'platform'),
        ('Have you run into any bugs or glitches recently?', 'multiple_choice', '["No","Yes, minor","Yes, major"]', 'bugs', 4, 'platform'),
        ('What feature would you most like us to add or improve?', 'text', NULL, 'feature-request', 5, 'platform');
      `);
    }

    // General admin-to-school reminders (services/adminReminderService.js)
    // — distinct from the per-task lesson reminders in
    // cron/lessonTaskReminderJobs.js: these are one-off, admin-authored
    // messages (not tied to a lesson task) resent every
    // resend_interval_days until the school replies, after which a
    // single follow-up check-in goes out the day before due_date.
    await pool.query(
      `CREATE TABLE IF NOT EXISTS admin_reminders (
        id SERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        due_date DATE NOT NULL,
        resend_interval_days INTEGER NOT NULL DEFAULT 2,
        created_by INT REFERENCES users2(id) ON DELETE SET NULL,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TIMESTAMP DEFAULT NOW()
      );`
    );

    // One row per (reminder, school) — the unit resend/follow-up logic
    // actually operates on. status: pending -> understood -> followup_sent
    // (or 'unclear' if the AI couldn't tell, which still stops the
    // resend nagging but waits for an admin to look rather than
    // auto-scheduling the follow-up).
    await pool.query(
      `CREATE TABLE IF NOT EXISTS admin_reminder_targets (
        id SERIAL PRIMARY KEY,
        reminder_id INT NOT NULL REFERENCES admin_reminders(id) ON DELETE CASCADE,
        school_id INT NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'pending',
        last_sent_at TIMESTAMP,
        next_send_at TIMESTAMP,
        understood_at TIMESTAMP,
        followup_sent_at TIMESTAMP,
        UNIQUE(reminder_id, school_id)
      );`
    );

    // Materialized at creation time: the school admin (schools.created_by)
    // plus every teacher in that school at that moment. Kept as its own
    // table (rather than re-deriving live) so an inbound reply can be
    // matched back to "is this person a recipient of this reminder" even
    // if the school's teacher roster changes later.
    await pool.query(
      `CREATE TABLE IF NOT EXISTS admin_reminder_recipients (
        id SERIAL PRIMARY KEY,
        target_id INT NOT NULL REFERENCES admin_reminder_targets(id) ON DELETE CASCADE,
        user_id INT NOT NULL REFERENCES users2(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        UNIQUE(target_id, user_id)
      );`
    );

    // Inbound replies (WhatsApp webhook or Brevo inbound-parse webhook —
    // controllers/webhookController.js), with the AI's judgement of
    // whether the reply shows the school understood the reminder.
    await pool.query(
      `CREATE TABLE IF NOT EXISTS admin_reminder_replies (
        id SERIAL PRIMARY KEY,
        target_id INT NOT NULL REFERENCES admin_reminder_targets(id) ON DELETE CASCADE,
        user_id INT REFERENCES users2(id) ON DELETE SET NULL,
        channel TEXT NOT NULL,
        raw_text TEXT NOT NULL,
        ai_understood BOOLEAN,
        ai_summary TEXT,
        received_at TIMESTAMP DEFAULT NOW()
      );`
    );

    // One row per actual lesson-task-reminder email/WhatsApp send
    // (cron/lessonTaskReminderJobs.js) — lets an inbound reply (same
    // webhook as admin_reminder_replies above, routed through
    // services/lessonTaskReminderReplyService.js) be matched back to who
    // it was sent to and what it was about, without needing the full
    // target/status state machine admin_reminders uses (a lesson task
    // reminder isn't a negotiation with one school, it's a daily nag to
    // three different recipient groups until the class happens).
    await pool.query(
      `CREATE TABLE IF NOT EXISTS lesson_task_reminder_sends (
        id SERIAL PRIMARY KEY,
        school_id INT REFERENCES schools(id) ON DELETE CASCADE,
        recipient_user_id INT REFERENCES users2(id) ON DELETE CASCADE,
        recipient_role TEXT NOT NULL,
        recipient_email TEXT,
        recipient_phone TEXT,
        summary TEXT,
        sent_at TIMESTAMP DEFAULT NOW()
      );`
    );

    // Every email this platform sends via Brevo (utils/sendEmail.js,
    // utils/sendEmailWithAttachment.js), one row per actual recipient
    // (to/cc/bcc each get their own row, since that's how Brevo's event
    // webhook reports them). `status` starts at 'sent' and advances as
    // controllers/webhookController.js's receiveBrevoEmailEvent applies
    // Brevo's delivered/opened/bounced/etc. events, matched back by
    // (message_id, recipient_email) — the pair Brevo's own webhook
    // payload always carries, whether one or many recipients shared a
    // single send call. Lets /admin/email-log show send status without
    // ever needing to open Brevo's own dashboard.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS email_log (
        id SERIAL PRIMARY KEY,
        message_id TEXT,
        recipient_email TEXT NOT NULL,
        recipient_type TEXT DEFAULT 'to',
        subject TEXT,
        status TEXT NOT NULL DEFAULT 'sent',
        sent_at TIMESTAMP DEFAULT NOW(),
        delivered_at TIMESTAMP,
        opened_at TIMESTAMP,
        last_event TEXT,
        last_event_at TIMESTAMP,
        error_message TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_email_log_message_id ON email_log(message_id);
      CREATE INDEX IF NOT EXISTS idx_email_log_recipient_email ON email_log(recipient_email);
      CREATE INDEX IF NOT EXISTS idx_email_log_sent_at ON email_log(sent_at DESC);
    `);

    console.log("✅ All tables are updated and ready.");
  } catch (err) {
    console.error("❌ Error creating tables:", err.message);
  }
}

module.exports = createTables;
