// Generates docs/jkthub-platform-prd-brd-user-stories.docx
// A whole-platform Business Requirements Document, Product Requirements
// Document, and User Stories set — covering every role and every feature
// currently implemented in this codebase (not just one recent feature
// arc). Compiled from a direct audit of routes/controllers/views across
// the admin, instructor, teacher, school-admin, student, parent and
// public-facing surfaces. Re-run this script after editing to regenerate
// the document — do not hand-edit the .docx. Matches the pattern
// established in docs/buildExternalProjectGradingPlan.js.

const fs = require("fs");
const path = require("path");
const {
  Document,
  Packer,
  Paragraph,
  TextRun,
  HeadingLevel,
  AlignmentType,
  Table,
  TableRow,
  TableCell,
  WidthType,
  ShadingType,
  BorderStyle,
  VerticalAlign,
  LevelFormat,
  PageBreak,
} = require("docx");

const BRAND = "A17807";
const BRAND_DARK = "4C3802";
const LIGHT = "F4F1EA";
const WHITE = "FFFFFF";
const DARK_TEXT = "2B2B2B";
const MUTED = "666666";
const GREEN = "1F9D55";
const RED = "D64545";

const FULL_WIDTH = 9350;

function heading(text, level = HeadingLevel.HEADING_1) {
  return new Paragraph({ text, heading: level, spacing: { before: 320, after: 160 } });
}
function h2(text) {
  return heading(text, HeadingLevel.HEADING_2);
}
function h3(text) {
  return heading(text, HeadingLevel.HEADING_3);
}
function bodyPara(runsOrText, opts = {}) {
  const children = Array.isArray(runsOrText) ? runsOrText : [new TextRun({ text: runsOrText, size: 21 })];
  return new Paragraph({ children, spacing: { after: 160, line: 300 }, ...opts });
}
function bullet(text, level = 0) {
  return new Paragraph({ text, bullet: { level }, spacing: { after: 90 } });
}
function story(role, want, benefit) {
  return new Paragraph({
    bullet: { level: 0 },
    spacing: { after: 130, line: 280 },
    children: [
      new TextRun({ text: `As ${role}, `, bold: true, size: 21 }),
      new TextRun({ text: `I want to ${want}, `, size: 21 }),
      new TextRun({ text: `so that ${benefit}.`, italics: true, size: 21, color: MUTED }),
    ],
  });
}
function code(text) {
  return new TextRun({ text, font: "Consolas", size: 19, color: BRAND_DARK });
}
function cellShaded(text, { header = false, width, bold = false, color, shade } = {}) {
  return new TableCell({
    width: { size: width, type: WidthType.DXA },
    verticalAlign: VerticalAlign.CENTER,
    shading: shade
      ? { type: ShadingType.CLEAR, color: "auto", fill: shade }
      : header
      ? { type: ShadingType.CLEAR, color: "auto", fill: BRAND }
      : undefined,
    margins: { top: 80, bottom: 80, left: 100, right: 100 },
    children: [
      new Paragraph({
        children: [new TextRun({ text, bold: bold || header, color: header ? WHITE : color || DARK_TEXT, size: 19 })],
      }),
    ],
  });
}
function dataTable(headers, rows, widths) {
  const headerRow = new TableRow({
    tableHeader: true,
    children: headers.map((h, i) => cellShaded(h, { header: true, width: widths[i] })),
  });
  const bodyRows = rows.map(
    (r, ri) =>
      new TableRow({ children: r.map((c, i) => cellShaded(c, { width: widths[i], shade: ri % 2 === 1 ? LIGHT : undefined })) })
  );
  return new Table({ width: { size: FULL_WIDTH, type: WidthType.DXA }, columnWidths: widths, rows: [headerRow, ...bodyRows] });
}
function spacer(h = 160) {
  return new Paragraph({ spacing: { after: h }, children: [] });
}
function calloutBox(title, lines, { color = BRAND, fill = LIGHT } = {}) {
  return new Table({
    width: { size: FULL_WIDTH, type: WidthType.DXA },
    columnWidths: [FULL_WIDTH],
    borders: {
      top: { style: BorderStyle.SINGLE, size: 4, color },
      bottom: { style: BorderStyle.SINGLE, size: 4, color },
      left: { style: BorderStyle.SINGLE, size: 24, color },
      right: { style: BorderStyle.SINGLE, size: 4, color },
    },
    rows: [
      new TableRow({
        children: [
          new TableCell({
            width: { size: FULL_WIDTH, type: WidthType.DXA },
            shading: { type: ShadingType.CLEAR, color: "auto", fill },
            margins: { top: 140, bottom: 140, left: 220, right: 220 },
            children: [
              new Paragraph({ children: [new TextRun({ text: title, bold: true, size: 21, color: BRAND_DARK })], spacing: { after: 100 } }),
              ...lines.map((l) => new Paragraph({ children: [new TextRun({ text: l, size: 20, color: DARK_TEXT })], spacing: { after: 60 } })),
            ],
          }),
        ],
      }),
    ],
  });
}

// Renders one "feature module" (PRD Part II §3): id/title/roles/intro,
// then one Heading3 + bullet list per capability group.
function featureModule(m) {
  const out = [h2(`${m.id} ${m.title}`)];
  if (m.roles) out.push(bodyPara([new TextRun({ text: `Primarily used by: `, bold: true, size: 20, color: MUTED }), new TextRun({ text: m.roles, size: 20, color: MUTED, italics: true })]));
  if (m.intro) out.push(bodyPara(m.intro));
  for (const g of m.groups) {
    out.push(h3(g.category));
    for (const item of g.items) out.push(bullet(item));
  }
  return out;
}

function roleStorySection(block) {
  const out = [h2(block.role)];
  if (block.note) out.push(bodyPara([new TextRun({ text: block.note, italics: true, size: 20, color: MUTED })]));
  for (const s of block.stories) out.push(story(block.subject, s.want, s.benefit));
  return out;
}

// ============================================================================
// DATA
// ============================================================================

const ROLE_TABLE_ROWS = [
  ["Platform Admin", "Entire platform, every school", "Superuser. Owns curriculum, all schools/terms, users of every role, payments, site content, moderation, and a direct database browser. Can also temporarily act as any school's own School Admin, from the same account."],
  ["Instructor", "Own courses; assigned classrooms across one or more schools", "JKT's own staff. Only role besides Admin that authors curriculum (courses/lessons/quizzes/assignments), but scoped to courses they created. Placed into classrooms by Admin, not by a school. Also owns an assignment and External Project grading queue for their own classrooms, same as Teacher."],
  ["Teacher", "Assigned classrooms within one school", "A school's own staff. Delivers and grades existing courses — no content authoring. Owns the assignment and external-project grading queues, classroom announcements."],
  ["School Admin", "One school, entirely", "Owns a school's account: approvals, classrooms, terms, attendance oversight, billing (quotes/payments). No grading, no content authoring, no chat."],
  ["Student", "Own account and (if school-linked) own classroom", "Learns: courses, labs, quizzes, assignments, external projects. Earns XP/coins, publishes to the gallery, chats with teacher/class, links to parents."],
  ["Parent", "Own account and linked children (by mutual consent)", "Views linked children's progress, funds wallets, pays to reactivate locked terms, is the only party who can switch on a child's public profile."],
  ["Public Visitor", "No account", "Browses the marketing site, course catalogue, a teaser of the project Showcase, submits feedback/FAQ questions, registers for events, signs up."],
];

const FEATURE_MODULES = [
  {
    id: "3.1",
    title: "Curriculum Authoring",
    roles: "Admin (all courses), Instructor (own courses only)",
    intro: "The platform's content pipeline: career pathways group courses, courses contain modules, modules contain lessons, and lessons carry quizzes, hands-on lab tasks, and/or external-project tasks.",
    groups: [
      { category: "Career Pathways & Courses", items: [
        "Create, edit and delete career pathways with a thumbnail image, and create courses directly inside a pathway.",
        "Create/edit a course with a thumbnail, an attached curriculum document, and a certificate template; auto-regenerate the thumbnail in one click.",
        "View or download a course's curriculum document, and preview how its completion certificate will render.",
        "Delete a course (Admin only).",
      ]},
      { category: "Modules & Lessons", items: [
        "Create/edit/delete modules within a course, each with a thumbnail and a completion badge image (auto-regenerable).",
        "Create/edit/delete lessons, including uploading slide decks (10MB max per file).",
        "Attach one or more named 'Resources' links to a lesson (e.g. a Google Drive folder/workbook the student needs for an in-class task) — shown to students as a dedicated '📎 Resources' tab on the lesson page, alongside Video/Lesson Note/Slide Deck/Quiz.",
      ]},
      { category: "Quizzes", items: [
        "Author quiz questions manually per lesson.",
        "Import a whole quiz from a JSON file.",
        "Generate a quiz from the lesson's own content using AI, preview it, then save.",
      ]},
      { category: "Lab Tasks & Assignments", items: [
        "Attach a hands-on coding task (Web, Blockly or Python) to a lesson, with instructions and a point value.",
        "Create/edit/delete module-level assignments (the legacy free-text-graded system — see §3.8).",
        "Create/edit/delete a capstone course project.",
        "Define External Projects — deliverable checklists and rubrics for real-world work submitted outside any in-app lab (see §3.7); Admin only, at lesson/module/course scope. Each task can also carry its own 'Resources' links (what the student needs to DO the task, e.g. a starter workbook) — separate from the deliverables checklist (what they submit back).",
      ]},
      { category: "Guides", items: [
        "Write/edit/delete platform guide documents, organized by guide type.",
      ]},
      { category: "Content Sharing", items: [
        "Admin and Instructor can copy a stable, shareable link (/go/lesson|module|course/:id, one plain chain-icon button next to each item) to any lesson, module or course, to hand directly to a student — e.g. for an email, a chat message, or an assignment. Opening it logs the visitor in if needed (landing them back on that exact link afterward), then checks the student's real enrollment before redirecting to the actual content; an admin/instructor/teacher opening their own shared link always gets through (legitimate preview access), and a student without access sees a plain, friendly explanation instead of the content.",
        "Every one of those links carries real metadata: pasting it into WhatsApp/Slack/Telegram/iMessage/etc. shows a proper preview card (title, a short description, and a thumbnail) before anyone clicks it, via Open Graph/Twitter Card tags on an intermediate preview page — built so future content types just need to add their own title/description/image, not a new sharing mechanism.",
      ]},
    ],
  },
  {
    id: "3.2",
    title: "School, Classroom, Term & Attendance Management",
    roles: "Admin (cross-school), School Admin (own school), Teacher/Instructor (assigned classrooms, attendance only)",
    intro: "Every school-linked student belongs to a classroom, and every classroom's access to courses is scoped to an academic term.",
    groups: [
      { category: "Schools (Admin)", items: [
        "View, edit and export (Excel/PDF) the full list of registered schools.",
        "Open a school's detail page: students, teachers, classrooms, terms, attendance, assigned courses and analytics tabs — redesigned with a stat-card dashboard (students/teachers/instructors/classrooms, plus a dedicated \"Needs a Term\" count), a term-enrollment completeness indicator, and a dedicated panel listing exactly which students and classrooms have never been linked to any academic term at all.",
        "Assign which courses a school gets, per term or with no term restriction.",
        "A global term filter on the school detail page (mirroring School Admin's own dashboard) re-scopes the Students tab and classroom roster counts to a chosen term's actual enrollment, or shows the live, all-time view with no term selected (\"All Terms\", the default).",
      ]},
      { category: "Classrooms", items: [
        "Create/edit/delete classrooms; assign students and one or more teachers to each (School Admin); Admin can additionally place Instructors into classrooms across schools — redesigned as a card grid (replacing the old plain table), with per-classroom quick actions to view the roster, assign students, assign courses and assign instructors, each in its own focused modal instead of inline page clutter.",
        "Assigning one or more instructors to a classroom now supports selecting several at once in a single action — previously the picker allowed selecting multiple classrooms for one instructor, but the underlying handler silently only saved the first one picked.",
        "The reverse direction — one instructor, several classrooms at once — also works correctly now: the Instructors tab's \"Manage Classrooms\" action opens a checklist of every classroom at the school, pre-checked with whichever ones the instructor is already in, and saves every newly-checked one in a single action.",
        "Assign, change or remove which courses a classroom gets, limited to courses the platform has authorised for that school's current term (School Admin).",
        "Reassigning a student's classroom now also updates their enrollment record for the specific term the admin is working in, keeping it in sync with the live assignment — previously that record was only ever written once (at term-assignment time) and went stale on any later classroom change, which is what made classroom analytics and term-filtered student lists keep showing a student's old classroom. The classroom roster's \"view students\" list is now also term-aware, matching the term-scoped student count shown next to it rather than always showing every student ever assigned to that classroom across every term.",
      ]},
      { category: "Terms", items: [
        "Create/edit/delete academic terms; creating a term auto-generates a billing quote (School Admin/Admin).",
        "Enroll or remove students from a term via an eligibility-filtered picker; export term rosters to Excel.",
        "Close ('end') a term — auto-generates a report for every class and every enrolled student in the background (Admin); the generation job runs on the server independent of the admin's session, so it finishes even if they log out or close the browser. The End Term button live-polls and shows a percentage plus a running 'ready so far' list of which class/student reports have already finished, scrollable alongside the count.",
        "Reactivate an individual student's access after their term ends, for free (Admin) or via payment (Student/Parent — see §3.13).",
        "The admin School Details page's Terms tab is redesigned (Phase 4): each term is a card (student count, price/plan/addons/discount/total, a clickable payment-status pill) instead of a plain table row, with View Roster/Edit/Export/Quote PDF/End Term/Archive all as clearly labelled actions on the card. The roster view and the create/edit/assign forms keep their exact original behaviour (field-for-field), just restyled to match the new look.",
      ]},
      { category: "Student Status", items: [
        "Mark a school-linked student active or inactive (e.g. graduated/withdrawn); inactive students drop out of assignment pickers and login-card exports while their history is preserved (Admin).",
        "School Admin sees active/inactive status read-only.",
        "The admin School Details page's Students tab is redesigned (Phase 2): a clean, searchable/filterable list (one row per student, avatar + name/email together, classroom and status at a glance) replaces the old 11-column table, with every per-student action — assign to classroom, toggle avatar login, generate avatar, view progress, mark inactive/reactivate, archive, reset password — consolidated into one detail panel instead of six separate row icons. Bulk/whole-school actions (enable avatar login, generate avatars, migrate login fields) are tucked into a Bulk Tools menu to keep the main toolbar focused on what's used day to day.",
      ]},
      { category: "Attendance", items: [
        "Record attendance per session (present/absent/late per student; session marked held/cancelled/holiday/no-class) — Admin, School Admin, Teacher and Instructor, each scoped to their own classrooms.",
        "Edit or delete a session or an individual record; view history and weekly statistics.",
        "Export a session as PDF or a whole term as Excel.",
        "Term Attendance Overview (Instructor, Platform Admin): pick one classroom and term to see every session taken that term at a glance in one grid — a row per student, columns grouped by week, each cell the student's present/absent/late mark (or the session's holiday/no-class/cancelled status), with a running attendance percentage per student.",
        "Duplicate Attendance (Instructor): copy one existing held session's per-student present/absent/late marks onto any number of other week-number/date slots in a single action, for when the same students will keep the same status across several sessions — avoids re-marking each date by hand in the Take Attendance modal. Each target is created or safely overwritten (never duplicated) if a session already exists for that date.",
        "This same attendance register feeds the Class Reports module's Final Report (see §3.2): real session/attendance figures ground the AI's narrative instead of it ever inventing one.",
      ]},
      { category: "Login Cards", items: [
        "Download printable, branded student login-card PDFs for a school, optionally filtered to one term (Admin).",
        "Generate a cartoon avatar per student (or a whole school) and toggle picture-and-PIN login on/off, powering a simplified classroom login flow for young learners.",
      ]},
      { category: "Class Reports", items: [
        "Write a free-text, CKEditor narrative class report per classroom (Instructor/Teacher, the latter gated per-school), optionally tied to a term; a classroom can have any number of dated reports, including several from different co-instructors. School Admin sees the full history read-only.",
        "A \"Create Final Report\" button AI-synthesizes every class report written for a chosen classroom and term into one evolving document with five CKEditor sections — Curriculum Covered, Summary/Overview, Challenges, Suggestions for Next Time, Final Comments. \"Regenerate\" sends the raw source reports and whatever is currently in all five sections back to the AI, which polishes/expands every section while preserving every concrete point already written (the author's own rough notes get turned into fuller prose, not overwritten) — repeatable as many times as wanted. One final report per classroom per term, always editable (no lock/finalize step).",
        "Curriculum coverage cuts across the actual course structure: the author picks which of the classroom's assigned courses to track and the lesson where the class stopped (pre-filled from whichever lesson the instructor most recently released to the class, confirmable/overridable), and the AI writes a detailed, nested-bullet Curriculum Covered section grouped by module — each module's real objectives/learning outcomes rephrased in plain language plus the name of its project (from the platform's module-project feature), grounded only in that real data so it can't claim the class learned or built more than it did.",
        "The AI generation also pulls in this classroom's real attendance register for the term (sessions held, average attendance, any student notably below 70%) and real academic performance data (class average quiz score across the lessons covered, any student notably below 60%, badges earned, certificates already issued) as ground truth, so the Summary references actual attendance and performance figures and Challenges can cite a real concern — never an invented number. All five sections favor rich, detailed HTML bullet lists over terse paragraphs wherever more than one point applies.",
        "Instructor and Platform Admin can both create, regenerate and edit a classroom's Final Report (Admin from the School Details > Class Reports tab, same underlying workflow). Both roles also see a browsing grid of every Final Report already generated (Instructor scoped to their own classrooms, Admin school-wide) — click a card to reopen it instead of having to re-pick its classroom/term. School Admin sees it read-only alongside the raw report history.",
        "Export the Final Report as a branded PDF: platform logo and name in the header plus a faint full-page logo watermark, sectioned layout with bullet-point sections, a live attendance figure in the header, an Attendance Register section that is the same whole-term grid as the Attendance tab (a row per student, columns grouped by week with each session's present/absent/late mark or holiday/no-class/cancelled status, and a running attendance percentage per student), and a Student Progress table scoped to the course and stopping point chosen for Curriculum Covered — a row per student, one column per lesson covered so far showing that student's latest quiz score (colour-banded, with a lesson key printed below since full titles don't fit as column headers), plus a quiz average, any badges earned across those modules, and whether a completion certificate has already been issued for the course. The classroom's assigned instructor(s) are credited by name at the top (\"Prepared by\") with no signature image; a single sign-off block at the bottom carries the platform's own signature image and signee name, taken directly from the Company Details page. The downloaded filename carries the school, classroom and term so a batch of reports stays tellable apart. Available to both Instructor and Platform Admin, reflecting whatever is currently saved.",
        "Export any individual dated Class Report (the raw narrative write-up, not the AI Final Report) as a branded PDF — one click from either the Instructor's or the Platform Admin's report list, carrying the platform logo/watermark, classroom, term, date and author.",
        "Platform Admin can email a classroom's Final Report to that school: the AI drafts a short, warm covering note (3-4 paragraphs referencing the real attendance/quiz figures, a point worth the school's attention, and a pointer to the attached PDF) which the admin previews and can edit before sending. Sent via the platform's existing transactional email system with the Final Report PDF attached, to every approved School Admin account on that school (a school with none yet set up is reported back rather than silently sent nowhere).",
      ]},
    ],
  },
  {
    id: "3.3",
    title: "User & Account Management",
    roles: "Admin",
    intro: "Central account administration across every role.",
    groups: [
      { category: "Creating & Editing Users", items: [
        "Create a user of any role (student, parent, teacher, instructor, school admin, admin, general user) directly.",
        "Add, edit or remove students/teachers within a school, including profile photos and password resets.",
        "Bulk-import students into a school via CSV upload (5MB max), logged to the activity trail.",
        "Edit any user's name, email, phone, gender, role or wallet balance; delete a user.",
      ]},
      { category: "Approvals & Linking", items: [
        "Approve or reject teachers/school-admins/students who self-registered against a School ID (School Admin, for their own school).",
        "Link a child's account to a parent; view a parent's linked children; search users and parents (Admin).",
        "Search the whole platform for an account that already exists (e.g. an independent learner who signed up without a School ID) and attach it directly to a school and classroom, instead of creating a duplicate new account — covers both students and teachers.",
      ]},
      { category: "Records", items: [
        "View any student's full progress, performance, quiz and assignment history.",
        "Own admin account sign-in with forgot/reset-password and a dedicated profile page.",
      ]},
      { category: "Cross-Role Access", items: [
        "Temporarily manage a school exactly as its own School Admin would, from the same Platform Admin account — no second login, no change to the account's own role — with a visible banner and one-click exit back to the normal admin view at any time.",
      ]},
    ],
  },
  {
    id: "3.4",
    title: "Learning Experience — Courses & Lessons",
    roles: "Student",
    intro: "The core learning loop. Two student types exist: school-linked students (courses come from their classroom) and independent students (self-enrolled, some courses paid).",
    groups: [
      { category: "Course & Module Navigation", items: [
        "Browse enrolled courses as a module grid showing progress and lock state.",
        "Strict sequential unlocking: a lesson unlocks only once the previous lesson's quiz (and lab task, if any) is complete; a module unlocks once every lesson, its final quiz, and its assignment are done.",
        "School-linked students additionally require the instructor to release a lesson to the class before it's available (the first lesson of every course is always open).",
        "Independent students can self-enroll in a course, with paid courses charged to their wallet.",
      ]},
      { category: "Lesson Content", items: [
        "Each lesson can carry a video, notes, a slide deck, a quiz, a lab task, and attached external projects.",
        "Animated GIFs in lesson notes: the admin's rich-text editors (lesson notes/plans, modules, course details, projects) accept image files dropped or pasted in, plus an Upload tab in the Image dialog; the original file is stored untouched (GIF, PNG, JPG, WebP; no SVG), so GIFs play for students. Copy-paste from Google Docs/Slides/PowerPoint only carries a still picture of a GIF, so after such a paste the editor shows a tip on replacing the image with the .gif file.",
        "Full-screen mode, Focus Mode (distraction-free), click-to-enlarge images, adjustable font size and dark mode on slides, and text-to-speech on quiz questions/options.",
        "Lesson time-on-task is tracked automatically for analytics.",
        "Notes, video and slides stay open for studying beforehand, but lock the moment the student answers the quiz's first question — a prompt points them back to the quiz, which stays accessible throughout — and unlock again once the quiz is finished.",
      ]},
      { category: "Quizzes", items: [
        "Take a quiz, get an immediate score plus a question-by-question review with an AI explanation on every answer.",
        "Questions/options with an admin-added image show that image in the review too — captured as a frozen snapshot at the moment of submission (alongside the question text and correct answer, which were already snapshotted), so a later admin edit to the question's image never changes what a past attempt's review shows. Attempts submitted before this was added have no image in their review (none was ever captured for them).",
        "A refreshed or reopened in-progress quiz resumes exactly where the student left off — already-answered questions are restored showing their checked/locked state — instead of restarting from question one.",
        "Retake freely, but XP (and a pass bonus) is only awarded on the first attempt; one answer-check per question per attempt.",
        "Correct-answer streak bonuses (3 or 5 in a row); an optional 'Boss Battle' game-style replay of a past quiz.",
        "Post-quiz reflection prompt ('what clicked / what's still fuzzy') that feeds the AI Tutor's context for that student.",
        "Quiz history list with reopenable detailed reviews.",
      ]},
      { category: "AI Tutor", items: [
        "A chat assistant grounded in the current lesson's content and the student's own past reflections — 5 free questions/day, then 3 coins each.",
        "The same tutor is embedded in every coding lab, answering questions about the student's own code.",
        "Voice I/O on both tutor chats: a mic button lets a student ask by speaking (Chrome/Edge — hidden automatically where the browser doesn't support it, e.g. Firefox/most iOS Safari), and an optional auto-read toggle has the answer read aloud (works in every major browser). No new AI calls or backend changes — purely alternate input/output on the existing chat.",
        "Voice controls on every tutor response: a voice picker (filtered to English system voices) lets a student choose which voice reads answers aloud, shared across both tutor chats. Each bot message gets its own 🔊 button to play/pause/resume that specific response independently — clicking a different message's button stops whatever else was playing first, so only one response plays at a time.",
      ]},
      { category: "Other", items: [
        "Past-course view-only access after leaving a classroom, for review without new progress.",
        "A linked parent is notified automatically of quiz and assignment results.",
      ]},
    ],
  },
  {
    id: "3.5",
    title: "Coding Labs — Web, Blockly, Arduino & Python",
    roles: "Student",
    intro: "Four in-browser coding environments with a shared security posture: nothing a student writes ever executes on the server. Web/Blockly/Python run entirely client-side; Arduino sketches are only compiled server-side (rate-limited to 10/min) and then simulated client-side.",
    groups: [
      { category: "Web Lab", items: [
        "Multi-page HTML/CSS/JS editor sharing one stylesheet and script across pages, with per-panel show/hide.",
        "Live preview at desktop/tablet/mobile widths, plus a console panel for JS logs and errors.",
        "Run, Save, Reset and full-screen controls.",
      ]},
      { category: "Blockly Lab", items: [
        "Drag-and-drop block coding (motion, looks, sound, pen, events, control, sensors, variables, console) driving sprites on a stage.",
        "Admin-curated sprite/background library; programs can prompt the user for input.",
        "Run/Stop, plus screenshot and video recording of the stage.",
        "Expanded block set matching Scratch/PictoBlox: turn counter-clockwise, go to x/y, if-on-edge-bounce, rotation style (left-right/don't rotate/all around) with a sprite-direction reporter; think/think-for-seconds speech bubbles, graphic effects (color/ghost/brightness/blur, change or set, clear all), layer ordering (go to front/back, go forward/backward by N), and costume/backdrop/size reporters.",
        "More Events/Sensing blocks: broadcast-and-wait (genuinely pauses the script until every listener finishes, not just fire-and-forget); 'when backdrop switches to' and 'when timer > value' triggers; touching/distance-to a specific named sprite and to the mouse pointer; a generic '[attribute] of [sprite]' reporter (position, direction, size, costume name, visible?); current date/time, days-since-2000, and the logged-in student's own username as reporters.",
        "Pen/Sensing/Looks gap blocks: stamp, change pen color by, and generic set/change pen [color/saturation/brightness/transparency] (pen's color model is now a real HSV-style quad instead of 4 fixed swatches, with the legacy swatch block mapped onto it so both share one source of truth); touching color [swatch]? (samples a composited offscreen snapshot of backdrop+pen layer+every other sprite, reusing the same drawing helpers already built for Screenshot/Record); set drag mode [draggable/not draggable]. Sprites now have a true per-sprite costume list (switch costume to / next costume, plus an in-editor \"+ Add Costume\" picker reusing the existing sprite-asset modal) instead of one fixed image — costume name now reports correctly instead of the sprite's name. 'Switch costume to' is a real dropdown of that sprite's own costume names (recomputed every time it's opened), not free-typed text. An admin can also pre-attach costumes to a sprite in /admin/lab-assets — a student adding that sprite gets those costumes already on it, on top of whatever they add themselves.",
        "Text to Speech: speak, set voice to, set language to — uses the browser's own SpeechSynthesis API (no API key, no external service, works offline). Speak blocks the script until the speech finishes, matching Scratch/PictoBlox's own behavior; the voice picker is a dynamic dropdown of whatever voices the browser actually has installed.",
        "Sound: start sound / play sound until done / stop all sounds, volume (set/change/report), and pitch/pan effects — on real audio clips attached to a sprite (admin pre-attached via /admin/lab-assets, same pattern as costumes, and/or a student's own upload via a new \"+ Add Sound\"). Playback runs through a Web Audio gain+pan chain; pitch is a playbackRate approximation. \"Play until done\" genuinely blocks the script; \"start sound\" doesn't.",
        "Music: play drum / play note / rest, set instrument, and tempo (set/change/report) — synthesized with Web Audio oscillators and filtered noise bursts rather than real sampled instruments (avoids needing to source/host/license a sample library, the same approach already used by the student dashboard's quiz chime sounds).",
        "Video Sensing: turn video on/off, set video transparency, video motion/direction on sprite or stage (reporter), and when video motion > N (hat). Real webcam motion detection via getUserMedia + frame-diffing; the camera feed renders as a dynamic backdrop layer behind sprites, mirrored like a normal webcam view. Per-sprite motion is a real region-of-interest reading (that sprite's own area of the frame), not a stage-wide stand-in; video direction is a simplified approximation, not true optical flow. The camera always releases when a student leaves the lab, even if their own project never calls \"turn video off.\"",
        "Every block in the palette now shows a one-sentence description on hover (Blockly's native tooltip), matching Scratch's own help-text behavior — covers all of this lab's own custom blocks across every category, on top of the tooltips Blockly's built-in Logic/Loops/Math/Text/Lists/Functions blocks already ship with.",
        "Translate: translate (text) to (language), and a viewer-language reporter — completes the full Scratch/PictoBlox block-reference gap. Calls the free MyMemory translation API (no account/paid key needed) through a small server-side proxy, which caches results and caps request length so the shared daily quota stretches further across every student on the platform; translating from English to Spanish, French, German, Italian, Portuguese, Chinese, Arabic, Hausa, Yoruba, Igbo or Swahili (lower-resource languages like Hausa/Yoruba/Igbo may translate less accurately, same honesty-flagged caveat used elsewhere for approximated features). Viewer Language reports the student's own browser locale, not the project's language.",
      ]},
      { category: "Python Lab", items: [
        "Real Python executing instantly in-browser (never server-side) via a Web Worker; runaway code is force-stopped after 15 seconds.",
        "Output console for prints/errors.",
      ]},
      { category: "Arduino Lab", items: [
        "Circuit designer: admin-curated parts palette, snap-to-grid breadboard, multi-colour/style wiring, flip/rotate/duplicate/delete, undo/redo, pan/zoom (mouse drag, scroll wheel, Ctrl/Cmd+scroll or trackpad pinch, and genuine two-finger touch pinch-to-zoom on mobile/tablet, anchored under your fingers).",
        "Example sketches, a Serial Monitor, and adjustable simulated sensor readings while testing.",
        "3D View (toolbar cube button): a panel beside the circuit showing a ready-made 3D model of a real project — Smart Bin (servo-hinged lid, ultrasonic/PIR hand sensor, optional status LED and beeper) and Automatic Gate (servo barrier arm, ultrasonic/PIR car sensor, optional red/green lamps and beeper). Each model's moving parts are linked to components in the student's own circuit (auto-linked to the first matching part, changeable per slot, remembered per project in the browser). The 3D view never simulates anything itself: the student's compiled sketch keeps running in the existing simulator, the model mirrors the live servo angle / LED / buzzer state, and dragging the hand or car (or pressing Wave / Drive up) feeds its real distance to the linked HC-SR04 (or triggers the PIR) exactly like the sensor slider does — so a buggy sketch visibly misbehaves in 3D (a closed barrier physically stops the car). three.js loads only when the panel is first opened. The first and default scene, 3D Circuit, is the student's own circuit in 3D exactly as laid out on the canvas: every part at its canvas position/rotation/mirror, on the breadboard or the mat, the Uno with real female headers, USB-B and power jack, and every wire as a 3D cable along its canvas route in its colour with a Dupont plug at each end, plugged in at the real height of the spot it connects to. Each part's look comes from its own canvas drawing rendered as a texture, so it matches the canvas exactly and anything the simulator changes in the drawing (LCD text, 7-segment, NeoPixels, the Uno L LED, servo horn, TFT/OLED screens) updates live in 3D; parts drawn from above become a solid of their real height traced from the drawing's outline (main body full height, secondary pieces lower, pins/leads lowest), parts drawn from the front with legs at the bottom stand upright; LED (lights), resistor (colour bands from its value), push button (moves when pressed), potentiometer (knob turns), buzzer (sound rings), HC-SR04 transducers, thumb joystick (stick tilts) and the NeoPixel matrix PCB are modelled in 3D. Ultrasonic/PIR sensors get a draggable block. The scene rebuilds, keeping the camera, when parts or wires change. A further scene, Workbench, works for ANY project with no linking: every part on the canvas gets a 3D stand-in (servo with moving horn, glowing LED/RGB LED/NeoPixel, pulsing buzzer, spinning stepper, relay indicator) and every ultrasonic/PIR sensor gets its own draggable block; parts the simulator doesn't animate appear as a grey block labelled \"(static)\". The sensor slider/toggle and the 3D object stay in sync both ways (moving the slider moves the object; a slider value the object can't physically reach is left as set). The view only redraws when something changes (max ~30 fps, capped pixel ratio) so the simulator, which shares the page's thread, keeps real-time speed. A fourth scene, My Model (build your own), is a workplane builder: students add basic shapes (box, cylinder, sphere, cone, pyramid, wedge, ring), move them by dragging (1 cm snap) or by exact position/size/rotation in cm, colour them, pick a hinge point, and link any shape to a circuit part — rotates with a servo/stepper (chosen axis, optional reverse), lights up with an LED/RGB LED/NeoPixel/relay, pulses with a buzzer, or for an HC-SR04/PIR is either the sensor itself or the object it detects (the real gap between the two shapes is fed to the sensor; dragged in Test mode). An \"Example: bin\" button builds a linked smart bin from ordinary shapes as a starting point. The model is saved inside the project's circuit data, so it autosaves, reloads, submits, exports with the circuit file and follows undo/redo. The builder works Tinkercad-style: a topbar switch shows Circuit only, 3D only or Both side by side (remembered per project; the circuit keeps simulating while hidden); a selected shape shows on-canvas handles — corner squares resize width/depth (Shift keeps proportions), a top square sets height, an arrow lifts it off the workplane, and X/Y/Z rings rotate it in 15° steps (Shift = 1°); right-drag or Shift+drag pans, wheel/pinch zooms, and camera buttons reset or zoom to the selection. Shapes can be Solid or Hole and See-through; Shift+click multi-selects; Group welds solids together and cuts every hole out of them (real constructive solid geometry, e.g. a cylinder hole through a cylinder makes a tube), Ungroup takes it apart; Duplicate places copies up, down, left, right, front or back with a chosen gap; keys nudge, delete, duplicate and group; Undo/Redo buttons in the 3D panel, and a 3D-only undo step never rebuilds the circuit, so a running sketch keeps driving the model. The 3D-only view is a dedicated 3D page: the parts palette and code/serial column hide, the canvas takes the width and the builder's tools sit in a right-hand column. Gizmos follow the X red / Y green / Z blue convention, each switchable (remembered): move arrows along each axis, scale boxes on each face (the opposite face stays put; Shift = proportional), and rotate rings; the X/Y/Z number boxes are coloured the same way. Grouped shapes keep each part's colour (cut walls take the colour of the solid they cut), and any part of a group stays editable — double-click it or pick it from the group's part list to change its colour, size, position, rotation or Solid/Hole, or remove it, without ungrouping. Export: a re-importable model file (.json, fully editable), OBJ + MTL colours (zipped) and GLB for Blender (metres), STL for 3D printing (millimetres); Import inserts a model file. Toolbox: students save a model (or the selection) with a picture to their own library, optionally public; everyone can browse/search public models and insert them, fully editable, into any project (links to circuit parts are kept only where the project has a matching part). Admins moderate saved models through the database table browser. Scope line: only simulated parts can be linked; motion is state-driven animation, not physics.",
        "3D builder groups keep circuit links: a part linked to a servo/stepper/LED/buzzer/relay or marked as the sensor keeps its link when grouped and is rendered as its own mesh inside the group (the group's holes still cut it), so it swings on its own hinge or lights up while the rest stays welded; double-clicking it opens a part panel with Hinge, Linked to, what it does, turn axis/reverse and see-through. Ungroup keeps every part's link and hinge; exports include linked parts. 'Object the sensor detects' links stay on whole shapes (kept but idle inside a group).",
        "3D View capture: 📷 downloads a PNG of the 3D canvas only (gizmos/outlines hidden), 📋 copies it to the clipboard, ⏺ records the 3D canvas to a video (MP4 where the browser supports it, else WebM) with a live ⏹ timer — frames are copied to a 2D canvas after each render so recording works even where streaming a WebGL canvas directly yields no frames. 3D header also has a 🎙 toggle (remembered) to narrate 3D recordings with the microphone; the header wraps when the panel is narrow. Screenshots and recordings render at high resolution (long side ≈2560 px, ≤5 MP), stepping down automatically if frames get slow; Both recorders encode with WebCodecs (H.264 High profile, hardware or software) packed into MP4 by mp4-muxer, so recording works where MediaRecorder silently produces nothing (some GPUs/drivers); MediaRecorder is only a fallback. Every recorded frame (both recorders) is stamped with the JK Technology logo top-right on a semi-transparent white badge (~7.5% of frame width) as a trademark watermark; 3D screenshots (📷/📋) and circuit image exports/copies get the same logo stamp. Bitrate scaled to frame size (10–32 Mbps).",
        "Motors, drivers and more sensor modules (custom parts, admin-enabled at /admin/arduino-components): DC gear motor (live RPM, speed and direction from the voltage across M+/M-), L298N motor driver module and L293D chip (IN pins = direction, EN = PWM speed measured from the real timer output; L298N EN unwired = jumper on), 1-channel relay module modelled on the SRD-05VDC-SL-C board (VCC/GND/SIG, red indicator LED, COM switches between NO and NC), 9V battery, Arduino Sensor Shield V5 (G-V-S header per pin, joined to the Uno automatically), and sensor modules with toolbar controls: IR obstacle, line tracker, touch, hall, soil moisture, water level and LM35. A power-chain check walks the real wiring each 30 ms: a motor only turns when it's powered through a driver or relay from a battery/5V, and a motor wired straight to an Arduino pin stays still and shows an orange warning (a pin can't power a motor). Blocks: Motor Driver and Sensor Modules extensions. 3D builder: a shape linked to a DC motor either 'spins with the motor' or 'is a wheel it drives'; wheels roll the whole model across the workplane by differential drive (rolling without slipping, best rigid fit of every wheel's push: equal speeds go straight, unequal turn, opposite spin in place), reset to the built position on each Run or edit, stopping at the workplane edge; sensor targets stay on the ground so an ultrasonic car can approach a wall. 'Example: car' builds a two-wheel robot car linked to the first two motors. Scope line: no weight, friction, current limits or collisions.",
        "Arduino Blocks: setup and loop blocks can be moved (never deleted; one of each), and loop is pushed down automatically when setup grows into it. A Functions category (Blockly procedures) generates real C++ functions — void, or int with a return value, with int parameters — callable from setup, loop or other functions. LED and relay blocks set their pin to OUTPUT themselves; the motor block warns when its EN pin can't do PWM (analogWrite below 128 on a non-PWM pin switches the motor off).",
        "Arduino component tutorials: one per catalog part (62), single source docs/arduinoTutorials.js — what it is, a working circuit (picture taken from the real lab while running), colour-coded wiring table, code, how to test it in the simulator, how the code works, and a challenge. Shown at /labs/arduino/tutorials (searchable, per-part pages), in the lab as a 📘 button on each palette part (popup with 'Load into my project', which builds the circuit + code through the normal restore path, one undo step), as the File → 'Load an example…' menu (every tutorial, grouped by category — examples now include their circuit), via /labs/arduino?tutorial=<tag> links, and as the Word document docs/jkthub-arduino-component-tutorials.docx. Every tutorial sketch is compiled and run in the simulator by docs/captureLabScreenshots.js tutorials.",
        "Arduino Lab fixes: wires get a colour from what they connect (black GND, red power, yellow motor/switched, green analog/I2C, blue digital; editable); Text → Blocks → Text without touching any block restores the text code; the code editor's overview ruler is no longer stretched over the code by the site-wide canvas CSS (the white band that blocked typing); the membrane keypad works with the real Keypad library (it drives columns and reads rows — previously every key read as pressed).",
        "Arduino Text → Blocks: switching from Text to Blocks offers to convert the sketch into blocks (pins, Serial, variables, maths/logic, if/else, loops, functions with int parameters, comments). The circuit on the canvas decides which component extension a pin call becomes (e.g. digitalRead on a push button → \"button is pressed\", the ultrasonic trigger/pulseIn pattern → \"distance\", IN1/IN2/EN writes on an L298N/L293D → \"run motor\"); library objects (Servo, LCD, I2C LCD, NeoPixel, Stepper, SSD1306, ILI9341, HX711, DS1307, MPU6050, Keypad, IR receiver, SD) map to their extension blocks, and the needed extensions switch on automatically. C++ with no matching block becomes a grey code block, so the generated sketch still compiles and behaves the same. Every component tutorial has a Blocks tab (picture of its blocks) and a \"Load as blocks\" button; tutorial sketches are written in the style the extension blocks produce.",
        "Lab recorder (🎥 in the top bar): records the running circuit (or 3D view) plus the Serial Monitor via browser tab capture, with any combination of Circuit, 3D view and Serial Monitor (ticks; the workspace view switches to Circuit/3D/Both to match and is restored afterwards, 3D builder side tools hidden while filming) or Whole lab; optional auto-Run, 🎙 microphone narration and/or 🔊 tab sound (mixed with Web Audio; AAC/Opus audio track configured from the first real samples so the sample rate always matches); choices remembered. While recording, a clean layout hides the palette and code editor and enlarges the Serial Monitor text; captured at normal tab resolution (Region Capture and above-tab-size requests were dropped: on some GPUs they stopped frames arriving), frames read via MediaStreamTrackProcessor and cropped to the lab area per frame; a near-invisible flicker dot inside the area keeps frames coming while the circuit is still; stops on the button or the browser's Stop sharing. Chrome/Edge desktop only.",
        "Export code as .ino, and the circuit as a file or image (PNG/JPG/SVG/PDF).",
        "\"Connect\" + \"Upload to Board\": confirmed working against real Arduino Uno hardware. Connect opens and holds a USB serial connection (Web Serial API, Chrome/Edge on desktop only); Upload stays disabled/greyed out until a board is connected, then flashes the compiled sketch using a from-scratch client-side implementation of the STK500v1 bootloader protocol (the same one avrdude uses) — no Arduino IDE or other external app needed. The connection is kept open across multiple uploads so editing and re-uploading doesn't re-prompt the browser's port picker each time. Reads back and verifies every page after writing rather than assuming success; checks the chip signature before writing anything, so it refuses to touch a board that isn't an ATmega328P (Uno/compatible). An intermittent \"board stopped responding\" error (seen in real-hardware testing when uploading right after a separate Connect step) is now handled automatically: stale bytes left over from the idle gap are drained before resetting, and the whole reset-and-program sequence retries once with a fresh reset before surfacing an error, rather than requiring a manual reconnect.",
        "Toolbar is organized PictoBlox-style and fully icon-only (tooltips on hover) for a single compact row: a \"File\" dropdown (grouped Project/Code/Circuit sections — New, My Projects, Save, Load Example, every Export/Import, Copy, Download) replaces what used to be ~15 separate buttons spread across the bar and wrapping onto a second row. Only what's actively used while testing — Connect, Run, Stop, Upload to Board, Submit/Publish — and Undo/Redo stay always visible outside the menu.",
        "No Submit or Publish button — this lab is a design/simulation sandbox only, not a gradeable-submission surface.",
      ]},
      { category: "Shared Across Labs", items: [
        "Auto-save with offline queueing (saves sent once the connection returns) — Submit now checks the save actually reached the server (not just locally queued) before grading, so a connection hiccup can never cause a student's real work to be graded as empty. The Arduino lab's Blocks mode also force-syncs its generated sketch into the saved code before every save, instead of trusting a 300ms background timer to have already run — submitting right after placing a block could otherwise save stale (even blank) code despite a complete, correct circuit.",
        "A lesson-linked lab project's type now self-heals against its lesson_labs parent on every load — found (and fixed, platform-wide) real submissions saved under the wrong lab type, which made grading read the wrong field entirely (e.g. an Arduino submission graded via the Blockly branch always looks like \"no code,\" since the two store work under different fields) regardless of what the student actually built. Previously nothing re-checked a project's stored type against its lesson once created.",
        "'Back to Lesson' link when opened from lesson context; coin-metered AI Tutor in every lab.",
        "Lesson-attached lab tasks (Web/Blockly/Python/Arduino): AI grades on submit (score + feedback), up to 3 attempts, first submission pays XP and can unlock the next lesson. The displayed score is the average across every graded attempt (not just the latest), with each attempt's own score also listed so the student can see the full breakdown.",
        "Free-play projects (not tied to a lesson) pay a one-time +15 XP/+10 coins on first submission.",
      ]},
    ],
  },
  {
    id: "3.6",
    title: "Lab Gallery, Publishing & Peer Review",
    roles: "Student (publish/browse/review), Admin (moderation)",
    intro: "A logged-in-only gallery of student-published free-play lab projects, plus a same-classroom peer-review flow with real output previews.",
    groups: [
      { category: "Publishing & Browsing", items: [
        "Publish a submitted free-play project (Web or Blockly) to the gallery, or unpublish it; lesson-task work can never be published; unfriendly project names are blocked.",
        "Browse the gallery filtered by lab type or searched by project name, sorted Newest/Popular, with incremental loading.",
        "Like other students' projects (not your own); remix a published project into your own free-play slot (with an overwrite warning), tracked with a remix count.",
        "A project's author name links to their public portfolio page when that student has public sharing enabled (same consent gate as §3.10).",
        "Report an inappropriate project for admin review.",
        "A separate 'Featured External Projects' section shows real-world projects admins have chosen to highlight.",
      ]},
      { category: "Lab Docs (user guide)", items: [
        "A Lab Docs page (/labs/docs, linked from the Labs page as '📘 Lab Docs') documents every lab like an online product manual: Getting Started (projects, saving/offline, submitting, gallery, peer review, AI tutor, coins/XP), then one chapter per lab with its screen layout, step-by-step quick starts, every tool and menu, keyboard shortcuts and troubleshooting.",
        "The Arduino chapter's component reference is generated from the same admin allowlist the component catalog uses, so each part is honestly labelled Simulated or Visual only with its usage note; App Inventor and AI Labs are listed as coming soon.",
        "Picture-led docs: screenshots of every lab screen and dialog (projects menu, AI tutor, templates, device preview, console, sprites/costumes/backgrounds, Python input/packages/errors, Arduino part toolbar, sensors, Blocks mode, extensions, 3D builder, Toolbox, compile errors); every step-by-step activity has a picture per step with the button to press highlighted; the Arduino component reference shows a picture of every part (49) and the Blockly categories show their actual blocks. Same pictures in the Word guide. Retaken from the real lab pages with sample projects (local compiler for a running simulation) by docs/captureLabScreenshots.js; stored in public/labs/docs-img.",
        "Sidebar contents with the current section highlighted, live search that filters sections and highlights matches, deep links to every section, and a slide-out contents drawer on phones.",
        "The same content also builds a downloadable Word guide (docs/jkthub-labs-user-guide.docx via node docs/buildLabsDocs.js), with a cover page, clickable contents, numbered chapters and page numbers, so the web page and the Word document never drift apart.",
      ]},
      { category: "Peer Review (same classroom only)", items: [
        "Review classmates' submitted lab projects with a real, type-appropriate preview: Web runs live in a sandboxed iframe, Python actually executes in-browser, Blockly shows generated code read-only.",
        "Leave a 1-5 star rating and a profanity-filtered comment, editable later; the project owner is notified and can see reviews received.",
      ]},
      { category: "Moderation (Admin)", items: [
        "Browse all published gallery projects, filter/search, and toggle a 'Flagged only' view.",
        "Unpublish any project, immediately removing it from the gallery.",
      ]},
    ],
  },
  {
    id: "3.7",
    title: "External Project Submissions & Grading",
    roles: "Admin (author), Student (submit), Teacher/Instructor (grade/override), Admin (feature)",
    intro: "A course-agnostic way to submit real-world work built outside any in-app lab (a real server, a Docker deployment, a robotics build) as files or links, without the platform ever executing what's submitted.",
    groups: [
      { category: "Task Definition (Admin)", items: [
        "Attach an External Project to a lesson, module, or whole course, with a deliverables checklist (file/link, per-item accepted formats, required/optional) and a weighted rubric.",
        "Toggle AI grading on or off per task: graded tasks are scored automatically; ungraded tasks are simply stored for manual teacher review (e.g. a build-log photo).",
        "Optionally attach named 'Resources' links the student needs to actually do the task (e.g. a Google Drive starter workbook) — distinct from the deliverables checklist, which is what gets submitted back.",
        "Instructions are written in a rich-text (CKEditor) editor, not a plain text box, so formatting — numbered steps, bold, headings — set by the admin survives exactly as written on the student's task page.",
      ]},
      { category: "Submission (Student)", items: [
        "Task page shows any admin-attached Resources links, the rubric, deliverables checklist, and a submission guide/example.",
        "A Resources link that's a Google Drive file or a Docs/Sheets/Slides document downloads directly on click (via Google's own export endpoint) instead of opening a view tab; a Drive folder link still opens normally, since Google has no direct-download URL for a whole folder.",
        "Submit each deliverable as a file (incl. zip/PDF, 25MB max — Excel/CSV content is read by the AI grader, not just noted as unreadable) or a link (GitHub links recognised), plus optional notes (plain text, with lightweight *bold*/_italic_/~strikethrough~ formatting).",
        "Graded tasks: immediate confirmation, AI grading runs in the background (reads files/zips/repos as text only, never executes), score/feedback/per-criterion breakdown delivered via notification; falls back to teacher review if AI grading fails.",
        "View all past submissions with status, score and feedback.",
      ]},
      { category: "Grading & Featuring", items: [
        "Teacher and Instructor each have their own queue, scoped to their own classrooms, to review AI-graded submissions per rubric criterion and override the score and add feedback, notifying the student.",
        "Admin can feature a graded submission in the logged-in Gallery and the public Showcase — gated by the same parental consent (§3.10) that governs Lab Gallery visibility.",
      ]},
    ],
  },
  {
    id: "3.8",
    title: "Assignments (Legacy System)",
    roles: "Instructor/Admin (author), Student (submit), Teacher/Instructor (grade)",
    intro: "An older, module-scoped submission system that predates External Projects. Kept and documented as-is; not the recommended path for new project-style work (see Known Issues, §5).",
    groups: [
      { category: "How It Works", items: [
        "Each module can carry assignments, unlocked once the module's final-lesson quiz has been attempted.",
        "Student submits a text answer plus an optional single file; AI grades synchronously against a free-text rubric embedded in the instructions.",
        "Submitting every assignment in a course is required before its completion certificate is issued.",
        "Teacher and Instructor each have their own dedicated grading queue (filterable by ungraded/AI-graded/all) to override the AI's grade, scoped to their own classrooms.",
        "Submission history is viewable by the student, with grade and feedback per attempt.",
      ]},
      { category: "How It Differs From External Projects", items: [
        "Assignments: module-scoped only, one file + text, graded synchronously against unstructured rubric text, gates module progression.",
        "External Projects: attach at lesson/module/course level, multiple structured deliverables including links, graded asynchronously against a real weighted rubric, can be storage-only, and can be publicly featured.",
      ]},
    ],
  },
  {
    id: "3.9",
    title: "Gamification & Virtual Economy",
    roles: "Student",
    intro: "Three currencies with distinct rules: XP (never decreases, drives level), coins (spendable, cannot convert to real money), and wallet (real money, via Paystack).",
    groups: [
      { category: "XP, Levels & Redeemable Points", items: [
        "XP from quizzes, lab tasks and projects drives eight named levels (Explorer → Grandmaster).",
        "A separate redeemable-points pool can be exchanged 1:1 for coins or at 1 point = ₦5 into the wallet, without ever lowering the student's level.",
      ]},
      { category: "Coins", items: [
        "Earned via: daily streak bonus (grows with streak length), quiz correct-answer streaks, first-attempt quiz passes, first lab/project submissions.",
        "Spent in the Shop (banners, title tags, XP Boost), on avatar frames, quiz lifelines (hint/fifty-fifty), quiz retakes, streak freezes, and Arcade games.",
        "Wallet money can buy coins at ₦5/coin (one-way only).",
      ]},
      { category: "Shop & Cosmetics", items: [
        "Profile banners (20-120 coins), title tags shown under the student's name (25-90 coins), avatar frames (15-150 coins) — equip/unequip anytime.",
        "XP Boost: 40 coins for double XP on the next 3 awards.",
      ]},
      { category: "Quiz Aids & Streak Protection", items: [
        "AI hint (10 coins) and 50/50 (20 coins) during a quiz attempt.",
        "Retaking an already-submitted quiz costs 15 coins, confirmed via a pop-up (which states the attempt number) before it proceeds; capped at 3 attempts total, same cap as a lesson-attached lab task, and only the first attempt ever earns XP or the boss-battle coin bonus. The quiz summary always shows a persistent \"Attempt X of 3\" count (from the very first submission onward), plus an average score and a per-attempt score breakdown once there's more than one attempt.",
        "Streak freeze (10 coins) protects the daily streak on a day the student can't study.",
      ]},
      { category: "Arcade", items: [
        "15 mini-games (Snake, 2048, Memory Match, etc.), 3-5 coins per play; a school can disable the Arcade for a classroom.",
        "Every game reports its score on completion, earns real XP, and is tracked on a per-game leaderboard (top 10 by best score). 5 games (Math Blitz, Snake, Memory Match, Reaction Test, Word Scramble) have selectable Easy/Medium/Hard difficulty that changes real gameplay parameters (time limits, speed, pool size); the remaining 10 report score/XP but have no difficulty tiers yet.",
      ]},
      { category: "Badges", items: [
        "Awarded on module completion and when a referred student completes their first lesson.",
      ]},
    ],
  },
  {
    id: "3.10",
    title: "Public Showcase & Achievement Sharing",
    roles: "Student (subject or self-service for independent students), Parent (consent authority for linked students), Public Visitor (viewer)",
    intro: "A deliberate two-tier visibility model: the in-app Gallery only needs login; the public Showcase additionally requires explicit consent, since it exposes a minor's work to the open internet. The achievement page doubles as a public portfolio, combining badges/certificates with published gallery projects on one page.",
    groups: [
      { category: "Consent Model", items: [
        "A student's project only appears on the public /showcase if their public profile is enabled.",
        "An independent student (no linked parent) can self-enable/disable their own public profile from their dashboard settings; a school-linked or parent-linked student still requires a parent or Admin to enable it on their behalf.",
        "Teasers show the first 9 items to anonymous visitors; the rest require login (a marketing hook, not a real access boundary).",
      ]},
      { category: "What's Shown", items: [
        "Public Showcase: published Web/Blockly gallery projects plus admin-featured External Projects, shortened to 'First L.' names, with like counts and star ratings; filters live as you type/click, by project name and lab type, with no page reload, and links back to the author's portfolio page.",
        "Public achievement/portfolio page (/achievements/:slug, unguessable link): level, streak, badges, certificates under a cartoon avatar and shortened name, a Skills list, an AI-written overview paragraph, any student-added achievements/experience entries, plus a grid of that student's own published gallery projects.",
        "Individual badge/certificate share cards. The certificate share card shows the actual certificate artwork (the same background/signature/title template a student's real certificate uses), rendered a second time with the page's redacted 'First L.' name baked in instead of the real one — never the real certificate_url, which has the full legal name printed on it. That safe image is generated once (a ~20-30s render) and cached, pre-warmed in the background as soon as the achievement page loads so a visitor clicking Share finds it already there; if it isn't ready yet, the page falls back to a plain text card rather than making the visitor wait.",
      ]},
      { category: "Portfolio / CV Builder", items: [
        "A student's own 'My Portfolio' tab on their dashboard: a full CV aggregating every completed/in-progress course (with quiz average), certificates, badges, and projects pulled from all three real project sources (published Lab Gallery work, lesson-tied lab tasks, graded External Project submissions) — or the same view scoped to just one course via a course switcher.",
        "Download as PDF (student's own dashboard, and a parent's view of each linked child): the same gamified portfolio — gradient hero, stat cards, skill chips, AI overview, course progress bars, certificate wall, badge medallions, project cards, achievements timeline — rendered server-side into a single well-laid-out A4 page, full CV or scoped to one course, same consent/ownership rules as viewing it on-screen.",
        "The PDF template deliberately uses no emoji characters, only plain-text colored badges/dots (e.g. a 'WEB'/'ARDUINO'/'BLOCKS' pill for a project's type, a letter medallion for a badge tier) — a real client-reported bug showed emoji rendering as blank boxes in the actual downloaded file, because PDF generation depends on whatever font is installed on the rendering server, not the viewer's device; plain text in the same serif/sans-serif fonts already used throughout the PDF has no such dependency.",
        "An AI-written 2-3 paragraph overview (via the same AI primitive used for quiz/lab/project feedback) summarizing skills, courses, and projects — generated on demand (never automatically, to keep it a bounded, explicit cost), separately for the full CV and for each course. The prompt deliberately never names the student, so the exact same text is safe to reuse unredacted on the public achievement page.",
        "Students can add their own free-text achievements/experience (competitions, outside projects, other experience — title, organization, year, description, link), fully separate from anything the platform tracks automatically.",
        "A linked parent gets a read-only 'Portfolio' view of each child from their own dashboard (same ownership check as the existing public-profile toggle) — full name shown (a parent already knows their own child), no edit/regenerate controls.",
        "Sharing reuses the existing public_profile_enabled/slug consent system end-to-end — no new visibility flag was introduced.",
      ]},
    ],
  },
  {
    id: "3.11",
    title: "Communication & Notifications",
    roles: "All roles",
    groups: [
      { category: "Direct & Class Chat", items: [
        "One-to-one chat (Student ↔ Teacher/Instructor) with read/delivered status and a profanity filter.",
        "Classroom group chat with moderation: mute/unmute a student, lock/unlock the room, delete messages (Teacher/Instructor).",
        "Classroom announcements pinned above class chat (Teacher only).",
        "Chat, announcements, message replies, portfolio entries and peer project-review comments stay plain text (never a rich-text editor — out of place for a casual, fast-moving conversation) but support lightweight WhatsApp-style *bold*/_italic_/~strikethrough~ typed formatting, rendered only at display time.",
      ]},
      { category: "Notifications", items: [
        "Shared notifier delivers every event as an in-app notification plus a browser push; important types (link requests, at-risk alerts, wallet receipts) also send email.",
        "Notification centre with unread count and mark-as-read/mark-all-read; dead push subscriptions are cleaned up automatically.",
        "AI Companion: a proactive, AI-written congratulations/nudge lands in the student's own notification bell at genuinely exciting moments — a badge earned, an exceptional (90%+) quiz score, or a streak milestone/about-to-lapse — rather than only responding when a student asks the tutor something. Throttled per moment type (at most one of each kind every 12 hours per student) so different real milestones on the same day can all still reach the student, while repeats of the same kind of event don't spam them.",
        "Daily voice greeting, every role: the first page anyone loads each day, the platform speaks a short AI-written greeting (grounded in a real signal when one exists — a student's streak, a school admin's pending-approval count, recent platform signups — otherwise a plain 'welcome back') and shows a few genuinely real quick links for that role to jump to. Fires once per person per calendar day, on whichever page they happen to open first, not tied to the login event itself.",
        "Platform-wide tap-to-activate voice assistant: a floating mic button (hidden automatically where the browser doesn't support speech recognition, and auto-activated right after the daily greeting finishes speaking) lets anyone speak a request, with a live caption bubble showing exactly what it's hearing as they talk. Voice navigation reaches every real, directly-addressable page the signed-in role can see — verified via a full platform route audit, not a short guessed list: 28 pages for platform admin, 15 for student, the school admin dashboard's 12 real section deep-links, teacher's 9 and instructor's 13 real dashboard sections (instructor was missing the one line of bootstrap code to read them from a URL — added as part of this audit; teacher already had it, just hidden in an included partial the first audit pass missed), and parent's genuinely single page — every other parent page needs a specific child/quiz/assignment id with no default. Matching is layered: instant free keyword matching against that full list first; if that finds nothing, an AI pass handles speech-to-text typos and phrasing with no literal word overlap (e.g. a mis-heard 'nuzletters' still correctly resolves to Newsletters) — still only ever allowed to pick one of the same real, already-verified destinations, never an invented one; and for students specifically, who already have a real AI Q&A backend, falls back further to asking the tutor directly and reading the answer aloud. Every other role gets an honest 'here's what I can help you get to' (a short curated highlight list, not all 28 admin pages at once) rather than a guessed answer when nothing matches. Deliberately NOT hands-free 'Hey Google'-style wake-word detection, which would need a continuously-listening third-party engine and a separate vendor relationship — a tap-to-activate button was the explicitly chosen scope. The audit also caught and fixed real bugs in the destination list shipped a round earlier (a school-admin page that 500'd because its view file didn't exist, two dead redirect-only routes, and three teacher/instructor entries that pointed at unstyled AJAX fragments instead of real pages).",
      ]},
      { category: "Scheduled Nudges", items: [
        "Daily lesson reminders, periodic assignment reminders, spaced-review nudges, weekly leaderboard coin awards, weekly parent digest and at-risk alerts, monthly/yearly analytics reports, and a minute-by-minute newsletter send queue.",
        "Daily AI Companion streak check (8pm): celebrates hitting a streak milestone (3/7/14/30/60/100 days) and nudges a student whose streak is about to lapse today.",
        "The weekly parent digest email opens with an AI-written paragraph grounded in that child's real stats for the week (XP, lessons, quiz scores, badges, streak) instead of a static greeting; falls back to the original generic line if AI generation fails.",
        "Weekly AI school insight (Monday 9am): flags students with zero quiz activity in the last 7 days to the school admin (in-app + email), with an AI-written headline and per-student note. Skipped automatically when 70%+ of a school's roster is flagged at once (a holiday/between-terms lull, not a targeted concern) so it stays a genuinely actionable signal rather than noise. Shown as a card at the top of the School Admin's Overview page.",
      ]},
    ],
  },
  {
    id: "3.12",
    title: "Parent Portal",
    roles: "Parent",
    intro: "Parents link to children by mutual consent (parent requests, child approves) and get a read/fund-focused view — no direct control over a child's learning.",
    groups: [
      { category: "Linking", items: [
        "Send a link request by the child's email; the child approves or declines from their own dashboard; track pending/approved/declined requests, with re-sends allowed.",
        "A personal referral link rewards both families with a badge and bonus coins once a referred child finishes their first lesson. The weekly digest email (see Scheduled Nudges) proactively surfaces this link with a short note whenever a child had a genuinely good week (new badge, strong quiz average, or a real streak) — not shown otherwise.",
      ]},
      { category: "Dashboard", items: [
        "Per-child summary: level/XP, streak, badge count, courses completed, most recent badge.",
        "Inactivity flags (5+ days idle) and new-badge celebrations (last 7 days); locked-term payment warnings.",
        "With 2+ children: a family leaderboard and a week-over-week Weekly Family Challenge.",
        "Open a child's detailed quiz or assignment result page; download a course progress report.",
      ]},
      { category: "Payments (see also §3.13)", items: [
        "Fund a child's wallet by card (Paystack); pay to reopen a child's locked term; view a combined spending history across all linked children (last 50 entries).",
      ]},
      { category: "Consent Authority", items: [
        "Sole (with Admin) authority to switch a child's public profile on/off — governs both the achievement page and public Showcase eligibility (§3.10).",
      ]},
      { category: "Automatic Emails", items: [
        "Weekly digest (XP, lessons, quiz/assignment scores, badges, projects, streaks) with one-click unsubscribe.",
        "At-risk alert (course completion <40% or quiz average <50%) sent every Wednesday.",
      ]},
    ],
  },
  {
    id: "3.13",
    title: "Payments & Billing",
    roles: "Admin, School Admin, Parent, Student",
    intro: "Paystack is the sole payment provider, in Naira. All charges are verified server-side; amounts are never trusted from the browser, and repeat submissions are not double-charged.",
    groups: [
      { category: "School Billing (School Admin / Admin)", items: [
        "One quote per term (price/student × student count, amount paid, balance, status); download as PDF; record partial payments and generate receipts.",
        "Manual quote creation as a fallback; a financial-analytics panel shows payment trends.",
      ]},
      { category: "Parent Training Invoices (Admin)", items: [
        "Create invoices with amount, discount, due date and grace period; record partial payments; download as PDF; view payment history.",
      ]},
      { category: "Wallet & Personal Payments (Student / Parent)", items: [
        "Top up a wallet via Paystack; wallet funds pay for paid-course enrolment, term reactivation, and buying coins (₦5/coin).",
        "Parent can fund a child's wallet directly or pay to reactivate a child's locked term (server recalculates price; can be free).",
      ]},
      { category: "Event Payments", items: [
        "Public visitors register for events and pay via Paystack, with support for early-bird discounts and split payments.",
      ]},
    ],
  },
  {
    id: "3.14",
    title: "Reports, Analytics & Certificates",
    roles: "Admin, Instructor, Teacher, School Admin, Student, Parent",
    groups: [
      { category: "Platform-Wide Analytics (Admin)", items: [
        "Main dashboard: revenue/growth KPIs, learning analytics (top courses, top/at-risk students), schools overview, finance breakdown by source, engagement history, user-growth chart, per-course and per-student drill-downs.",
        "Analytics summary page (users, active/new users, course/quiz stats, revenue trend, top courses) exportable as PDF, with drill-downs into users/courses/progress/quizzes/finance/feedback/activity/events. A Range (7/30/90 days) and School filter narrow every card, chart and table on the page at once — including a real, populated list of schools to pick from, plus an 'Individual / Non-School Users Only' option.",
        "Revenue correlates honestly across the platform's 3 real, non-overlapping income sources (Wallet & Direct Payments, School Fees, Parent Training) instead of one siloed number — a 'User Base: Schools vs Individual' card always shows the full school-linked/independent split regardless of which filter is active, so the admin can see how the whole platform breaks down at a glance, not just one slice at a time.",
        "On-demand platform reports (all-time/yearly/monthly, multiple formats, AI-written commentary), emailable on demand, plus automatic monthly/yearly emails.",
        "Auto-generated pitch decks (schools/grants/investors/partners) and AI-drafted, editable partnership proposals with theme selection; real course/career-pathway descriptions that run long are automatically shrunk-to-fit (and, only as a last resort, truncated with an ellipsis at a word boundary) rather than overflowing their slide, since PowerPoint's own 'shrink on overflow' only ever applies once a human clicks into the text box, never on first open.",
        "Proposal 'Preview' button shows an accurate, on-screen mock-up of the exact content, photos and chosen visual template before downloading — the same HTML is what the PDF export renders, so the preview is never a lie about what gets downloaded or emailed; the admin can then export as PowerPoint (.pptx) or PDF, same content and order either way. Switching the visual template visibly restyles the preview (card colors, corner rounding, shadows, accent colors, heading font) to match that template's real look in the .pptx, not just its title font.",
        "Proposal visual density: 'Our Track Record' merges its stats, pull-quote and photo onto one well-filled slide instead of up to 3 mostly-empty ones; every sparse single-paragraph section (Curriculum/Career Pathways/Certificates & Badges intros, Competitions & Exhibitions) pairs its text with a real admin-picked photo or, if none is picked, an original, hand-built isometric 'flat 3D' illustration filler bundled with the app (recolored per template) so no section ever renders as a lone sentence on an otherwise-blank page; 'Our Programs' cards and each Program Deep Dive page can carry an admin-picked photo too (Programs images are matched to the program list by title, so re-editing/reordering that list never silently misattaches a photo).",
        "Proposal 'What People Are Saying' section (optional): a quote-card grid of real, already-published testimonials and positive feedback the admin selects from the platform's own approved Testimonials/Feedback records (filtered to the platform's existing 'positive' sentiment classification), plus positive free-text answers from the in-app compulsory student feedback survey — the survey answers are always shown anonymized ('A Student', no real name) since that data was collected for internal quality review, not external publication. Never an AI-invented quote; the AI only drafts the section's short framing sentence.",
        "Proposal pricing/Investment section is opt-in — a checkbox lets the admin leave it out entirely (e.g. a grant or partner conversation that isn't ready to talk numbers), omitting that slide and its agenda entry rather than forcing a placeholder price.",
        "Proposal 'Certificates & Badges' section (optional): sells the platform's real certificate-on-completion design and per-module badge designs the admin picks — deliberately never a specific student's actual issued certificate or earned badge, to keep any real minor's personal achievement data out of an external sales deck.",
        "AI proposal drafting is grounded in real platform data: it names the platform's actual top-enrolled courses by title (the same 'top courses' ranking shown on the main analytics dashboard, not a separate guess), and is explicitly prompted to call out the CV/portfolio export feature as a dedicated selling point rather than burying it in generic progress-tracking language. The curriculum/career-pathway course and pathway pickers are pre-selected with those same top courses (and the real pathways they belong to) so the admin starts from a sensible default instead of an empty picker.",
        "AI photo suggestions for the proposal deck: one best-guess match per fixed slot (About Us, Track Record, closing highlight) plus up to 5 more pre-checked (and freely un-checkable) candidates for the general Photo Gallery body section, scored by keyword overlap against each gallery photo's title/category and never repeating a photo already used elsewhere in the same deck.",
        "School Leads: a bulk-CSV-importable or one-by-one outreach list of schools not yet on the platform (duplicate and already-enrolled emails are rejected automatically, case-insensitively), with status tracking (New/Contacted/Enrolled/Not Interested) and a 'Send to Selected Leads' action on the Partnership Proposal panel that emails the exact reviewed/edited deck, in the admin's chosen format (PowerPoint or PDF) — built once, then sent individually per recipient — and timestamps each lead's last-sent date.",
        "'Recent Proposals': every Download or Send of a partnership proposal auto-saves its exact content (recipient, all text fields, pricing, and every photo/course/pathway/logo/badge/testimonial picker selection) so the admin can come back later — after a refresh, or days afterward — and Load, Duplicate, or Delete a saved draft from a list on the Partnership Proposal panel, instead of re-running the AI draft and re-editing every field from scratch. A manual 'Save to Recent Proposals' button is also available before downloading. Loading or Duplicating restores the draft exactly as last edited, ready to review, re-download, or send.",
      ]},
      { category: "School & Classroom Analytics", items: [
        "Class/student term reports, school progress summaries, per-term growth analytics, and a detailed classroom dashboard (Admin/School Admin/Teacher/Instructor, each scoped to their access).",
      ]},
      { category: "Downloadable Reports", items: [
        "Student can download their own quiz/module/course report PDFs; Instructor can download the same for any of their students (Teacher is view-only, downloads blocked).",
        "Parent can download a linked child's course progress report.",
      ]},
      { category: "Certificates", items: [
        "Auto-issued on 100% course completion plus all assignments submitted; unique certificate code; rendered via a Puppeteer HTML-to-image pipeline and stored on Cloudinary.",
        "Admin sets the certificate background, signature image, signee name/title, and can preview certificates before they're issued.",
        "Certificate Template Library: admin can save more than one certificate design (background/signature/signee/title each) and mark one as the Default — used by any course with no template of its own. The single legacy background/signature/signee/title fields still work as a further fallback for a platform that never touches the library.",
        "Per-course certificate template assignment (client-requested): each course's Edit form has its own Certificate Template dropdown — '-- Use Default Template --' or any saved template — so different courses can issue visually different certificates. Resolution order for every certificate render (first-time issuance, admin Regenerate, Regenerate All, and the public share page's redacted copy) is: the course's own assigned template, else the library's Default, else the legacy company_info fields. An admin can preview exactly what a given course's certificate will look like from a 'Preview Certificate' link on that course's card.",
        "Regenerate All Issued Certificates (admin, client-requested): re-renders every certificate ever issued against the current active template in one action — useful right after uploading/activating a new design so historical certificates don't look out of date. Runs as a background job (never blocks the admin's request) at a deliberately conservative pace (one render at a time) since each render is a real ~20-30s headless-browser screenshot and running several at once was found to exhaust machine resources; a partial/failed run never corrupts a certificate — a failed render simply leaves that one certificate's existing image untouched until retried.",
      ]},
    ],
  },
  {
    id: "3.15",
    title: "Content Moderation",
    roles: "Admin",
    groups: [
      { category: "", items: [
        "Browse, filter and search all published Lab Gallery projects; toggle a 'Flagged only' view; unpublish inappropriate projects instantly.",
        "Review teacher- or instructor-graded External Project submissions and choose which to feature in the Gallery/Showcase, or remove a feature (grading itself stays with Teacher/Instructor — this is a visibility decision only).",
        "Review, approve/publish or delete visitor-submitted testimonials and feedback.",
      ]},
    ],
  },
  {
    id: "3.16",
    title: "Public Website & Marketing",
    roles: "Public Visitor",
    groups: [
      { category: "Pages (no login)", items: [
        "Homepage: branding, daily-rotating carousel, featured pathways, up to 10 courses and 5 upcoming events, platform stats, benefits, FAQs, randomised testimonials, announcements.",
        "Course catalogue: a sidebar lets visitors filter by career pathway and level simultaneously (e.g. 'Coding Pathway' + 'Beginner'), live client-side with no page reload; each course card shows a thumbnail, level badge, price and a short blurb; individual course/pathway detail pages with downloadable curriculum.",
        "Site header course search (every public page): live-as-you-type suggestions (title + price + pathway) that jump straight to a course, or press Enter/the search icon with nothing highlighted to see the full filtered catalogue.",
        "Public Showcase and achievement pages (§3.10); About/Gallery/FAQ company pages, with visitor-submitted questions.",
        "Pricing page: every visitor's single reference for all three ways to pay — Self-Paced (a from-price teaser pulled live from the course catalogue, linking to the catalogue), Instructor-Led live classes (one gamified card per active plan, ₦ and optional $ price, a schedule line, e.g. 'Saturdays, 1 hour'), and School Plans (the per-student-per-term rate card, §3.17); every card's call to action is 'Sign Up', pre-selecting the School Admin role for School Plans.",
        "Audience landing pages, reachable from a 'Pricing ▾' nav dropdown (alongside the main Pricing page): a 'For Schools' page (static feature summary — classroom analytics, teacher grading tools, certificates, the Arduino/Blockly/Python labs, AI tutor — plus the real School pricing cards, an 'Optional Extras' section of admin-flagged add-ons shown with no price, and the full pathway catalogue with live course counts) and a 'For Individual Learners' page (AI tutor, gamification, certificates, project showcase as static feature copy, plus the real Self-Paced price range and Instructor-Led pricing cards, and the same pathway catalogue). The feature summaries are static page copy for this pass, not an admin-manageable table.",
        "Testimonial and feedback submission forms (feedback triggers a thank-you email to the sender and a notification to Admin).",
        "Footer newsletter sign-up: captures a visitor's email into a dedicated subscriber list, separate from browser push and from delivery-tracking for campaigns already sent to existing users.",
        "Event pages: view, register (name/email/phone/group size) and pay via Paystack.",
        "Sign-up flows for parents, independent students and school admins (email-code confirmed) and teachers (School-ID + Admin approval); referral codes captured at sign-up.",
      ]},
      { category: "Security on Public Endpoints", items: [
        "Login and password-reset limited to 10 attempts per 15 minutes; general rate limit of 600 requests/5 minutes platform-wide.",
      ]},
    ],
  },
  {
    id: "3.17",
    title: "Platform Administration & Site Configuration",
    roles: "Admin",
    groups: [
      { category: "Global Search", items: [
        "Admin-only header search box, live-as-you-type suggestions (2+ characters) across Students, Courses and Schools, each result showing a key detail (e.g. a course's price) and deep-linking straight to its detail page; not shown to Instructors.",
      ]},
      { category: "Pricing Plans", items: [
        "A standardized rate card (name, price, billing cycle, description, feature list, active/inactive) for two segments: Instructor-Led live classes and a School per-student rate card — replacing the old 'type a fresh number every time' pattern.",
        "Instructor-Led plans (e.g. Group Classes, Private Classes, Flexible Private Classes) carry an optional USD price alongside the ₦ price and a free-text schedule line (e.g. 'Saturdays, 1 hour') — matching how these were previously quoted ad hoc over WhatsApp. These, plus the active School plans, are the only segments shown on the public Pricing page (§3.16); School add-on modules stay admin-only/negotiated.",
        "Schema/reference only for this pass: no plan is yet assigned to a student, no recurring billing, and no feature is gated by a plan. Picking a School plan on a term's quote-creation form pre-fills the price (still freely editable/overridable) and records which tier it started from — a soft bookkeeping link, not an enforced charge — and that plan name is then shown back on the school's own term/quote table.",
        "School add-on modules: flat per-school-per-term extras (e.g. Gadget Support, Internet Support) that stack on top of any base rate — a school can select any number when its term is created. Each add-on's price is snapshotted onto the quote at the moment it's attached, so a later price change to the add-on never retroactively alters an already-created quote's total. The stacked total (base rate × students + every attached add-on) is reflected both on the school's own term table and the platform-wide quotes list.",
        "Per-add-on 'Show on /for-schools' toggle: some add-ons (Internet Support, Projector, Laptop Rental, Tablet Rental) have a cost that varies too much by scale/duration to quote as one public number, so admin can mark them visible on the public For Schools page by name/description only — price is never shown for these, regardless of what's stored; a 'Price on request' note shows instead.",
        "Quantity-based add-ons: any add-on can be marked as giving a free allowance per term (e.g. Laptop/Tablet Rental — 2 free) plus a price per extra unit requested beyond that. Admin enters the requested count directly on a school's term (not a checkbox, a number) and the extra cost is calculated automatically — never a fixed number typed in, always (quantity − free allowance) × price per extra unit, snapshotted so a later change to the add-on's settings never retroactively changes an already-placed request. Shows on the term table, invoice, and the school's own Quotes tab as e.g. '5 requested, 2 free + 3 × ₦15,000'. The public For Schools page also now says 'X included free per term' for these. When a request stays fully within the free allowance (no extra charge), it's left off the invoice's priced line items entirely — the amount due stays exactly the per-student tuition, not a ₦0 line that could read as an added charge.",
        "Per-school term discounts + retroactive add-ons: a school's Edit Term modal (school-details.ejs) now lets admin tick add-on modules and set a discount on any already-created term, not just at creation — covers both already-onboarded schools and new ones. Three discount modes: Percentage, Flat ₦, and 'Modules included — no extra charge' (for deals where selected add-ons are bundled into one flat agreed per-student rate rather than billed on top — this discount is never a fixed number, it's always recalculated live to exactly match whatever add-ons are currently attached, so ticking/unticking modules never changes what the school pays). The final total is computed by one shared calculator (services/quoteCalcService.js) and shown consistently on the admin term table, the school admin's own Quotes tab, and the generated invoice/receipt PDF (itemized: tuition line, one line per add-on, a discount line with its reason, then the total). This also fixed a latent bug where add-ons were tracked but never actually added into the stored total/invoice.",
        "Gamified plan-card design: every plan across all three lists (Instructor-Led, School Rate Card, Add-on Modules) gets a bronze/silver/gold/diamond tier badge (ranked by display position), a checkmark-style feature list, and a hover-lift animation; an admin can mark one plan per list with an animated ✨ \"Most Popular\" ribbon — the same card design is reused on the public Pricing page.",
        "The real school rate card as of this writing: 'Legacy Partner' (₦5,000/student/term — grandfathered for the schools onboarded before the platform existed: Juform, Modest Star, Vistan — not offered to new schools) and 'Standard' (₦10,000/student/term — the regularized rate for every school onboarded since). Every historical quote for those schools has been tagged to the matching plan.",
      ]},
      { category: "Site Content", items: [
        "Company details: logo, hero image, certificate background/signature.",
        "About Us page sections, benefits list, photo gallery — drag-to-reorder categories (persisted order shown to visitors too), bulk multi-image upload (pick/drag up to 40 files at once, with removable previews before upload — trimmed with an on-the-spot warning if more are selected, both client-side and server-side, instead of the generic 'Unexpected file field' error a too-large batch used to surface), and a redesigned card grid with a hover overlay and zoom-in lightbox, both in admin and on the public gallery page (which additionally gets pill-style category filters with live counts and prev/next/keyboard lightbox navigation) — articles/blog (creation only — see §5), homepage announcements with view/click/dismiss tracking.",
        "Platform-wide rich-text (CKEditor) rollout for every admin-authored content field that visitors or users actually read as formatted prose: company vision/mission/history, benefit descriptions, pricing-plan and add-on descriptions, parent invoice/payment notes, school-lead notes, the final-report email body, and (beyond this section) Lab Task and quiz-question authoring and External Project instructions (§3.7) — each public/display page updated to render the stored HTML instead of escaping it. Deliberately left as plain text: short structural fields that get parsed (feature bullet lists, the one-line marquee banner), AI flashcards (dozens of simultaneous editor instances would be a real performance cost for no benefit), reminder templates (sent verbatim over WhatsApp/SMS/email, where stray HTML tags would just show up as literal text), and anything chat-like (see below).",
      ]},
      { category: "Communications Tooling", items: [
        "Newsletters: compose with images, target by role/school/classroom/course/individual users, preview recipients, send now or schedule, edit/duplicate/cancel scheduled sends.",
        "Announcements: type, priority, placement (homepage/dashboard), styling, scheduling window, dismiss/close behaviour, engagement tracking.",
      ]},
      { category: "Lab Configuration", items: [
        "Upload/organize Blockly sprites and backgrounds into categories (single or bulk, up to 20 at once).",
        "Curate the Arduino component library (categories, enable/disable, edit/delete) from a fixed supported-parts list; the UI flags parts that render but don't yet react to running code.",
      ]},
      { category: "Advanced / Internal", items: [
        "Direct database browser (view/add/edit/delete rows across an approved table allowlist) — a powerful internal tool, not an end-user feature.",
        "One-off maintenance jobs (e.g. backfilling default student login settings).",
      ]},
    ],
  },
  {
    id: "3.18",
    title: "AI Features",
    roles: "Student, Teacher, Admin, Instructor",
    intro: "All AI features run on OpenAI gpt-4o-mini via a single utils/ai.js askTutor() entry point.",
    groups: [
      { category: "Student-Facing", items: [
        "AI Tutor chat (lesson-aware and code-aware), quiz hints and post-answer explanations, mastery-path suggestions.",
      ]},
      { category: "Grading", items: [
        "AI grades assignment submissions, capstone course projects, lab tasks, and External Project submissions — always a first pass, always human-overridable by a Teacher or Instructor.",
      ]},
      { category: "Authoring & Reporting Tools", items: [
        "AI-generated quizzes from lesson content (Admin/Instructor); AI-written narrative commentary in platform/school reports and pitch decks/proposals (Admin).",
        "Long lesson text is automatically summarised before being sent to the AI to control cost/context size.",
      ]},
    ],
  },
];

const NFR_ITEMS = [
  { cat: "Security", items: [
    "Sessions stored in Postgres (connect-pg-simple), 1-day expiry, httpOnly + SameSite=Lax cookies. The `secure` cookie flag is currently false — a gap to close before enforcing HTTPS-only cookies in production.",
    "Role-based guards for: logged-in user, parent, teacher, instructor/admin (shared check — see §5), admin, school admin, and 'may access this specific student'.",
    "Every login-required redirect platform-wide (every role-based guard, plus every ad hoc 'not logged in' check across ~15 controllers/routes — roughly 70 call sites in total) now sends a logged-out visitor to login with the page they were actually trying to reach preserved as ?redirect=, landing them back on that exact page afterward instead of always their role's dashboard — previously true nowhere; some of these guards flat-403'd a simply-logged-out visitor instead of offering login at all. Only applied to GET requests (a POST/PUT/DELETE falls back to a plain login redirect, since replaying one as a GET afterward wouldn't re-run the lost action anyway). login()'s own post-login redirect target is now also validated as a same-origin relative path, closing a pre-existing open-redirect gap.",
    "Grading queues (assignment submissions and External Projects, both Teacher and Instructor) are scoped by the submitting student's actual enrollment in the grader's own classroom, not merely by a shared catalog course being assigned to one of their classrooms — a cross-school data leak found (reported directly by a client user) and fixed platform-wide this revision; the most serious instance let a teacher actually submit a grade for a student outside their own school, not just see them.",
    "The student 1:1 and class chat panels rendered the sender's name and message with no HTML escaping — a stored-XSS hole letting either side of a chat run arbitrary script in the other's browser — found and fixed platform-wide this revision; every chat/announcement surface now escapes first and only then applies the WhatsApp-style typed formatting (see §3.11), so no raw tag can ever reach the page.",
    "CSRF protection (custom per-session token via header/form-field/URL) is being rolled out router-by-router — not every route is covered yet.",
    "Passwords hashed with bcrypt; sign-up confirmed via emailed one-time codes; uploads restricted by type/size (lesson files 10MB, external-project files 25MB).",
  ]},
  { cat: "Performance", items: [
    "The classroom-based student dashboard has a known, pre-existing ~38s response time under some conditions, driven by many sequential queries in getDashboard — flagged for separate investigation, not something recent feature work introduced or has yet fixed.",
    "Arduino compile requests are rate-limited to 10/minute per session to protect the compile service.",
  ]},
  { cat: "Email Deliverability", items: [
    "All transactional email routes through Brevo; the current plan caps at 200 emails/day, so the weekly parent digest is deliberately spread across the week and capped at 120 sends per run to stay under it.",
    "The `resend` package is installed but unused — dead dependency, not a second email path.",
    "Admin-facing Email Log (/admin/email-log): every email the platform sends is recorded (one row per actual recipient — to/cc/bcc), with status progressing sent → delivered → opened/clicked as Brevo's own Transactional webhook reports each event back to /webhooks/brevo-email-events, plus bounced/blocked/invalid/spam/unsubscribed states captured outright. Lets an admin track delivery without opening Brevo's own dashboard. Requires a one-time setup step in the Brevo dashboard (Transactional > Settings > Webhooks) pointing at that URL — statuses stay at 'sent' until that's done.",
  ]},
  { cat: "Payments", items: [
    "Paystack only, Naira-denominated. All amounts are recalculated and verified server-side on webhook/callback — never trusted from client input — and payments are idempotent (no double-charge/double-credit on retry).",
  ]},
  { cat: "Deployment", items: [
    "Deployed on Railway (Nixpacks build) from branch fix/branding-header-audit. package.json pins Node >=22.3.0 — required by pdf-parse's bundled pdfjs-dist, which calls a Node API only available from 22.3+ (root-caused after a production boot crash; see the September 2026 incident record).",
  ]},
  { cat: "Installability (PWA)", items: [
    "The whole platform (not just the coding labs) is installable as a home-screen/desktop app via the browser's standard \"Add to Home Screen\"/install flow (public/manifest.json, public/sw.js), on top of the service worker's existing offline-caching role for the coding labs.",
    "A one-time, dismissible \"Install our app\" prompt appears right after login, for every role, on both mobile and desktop: a native install button on Android/desktop Chromium browsers, manual \"Add to Home Screen\" instructions on iOS Safari (which has no install-prompt event at all). Dismissed state is stored per-account, not per-device, so it never nags again after the first time regardless of which button was pressed.",
    "Proper 192px/512px app icons (incl. maskable) and app shortcuts (My offline lessons, Coding labs); the installed app starts on the student dashboard. An \"📲 Install app\" link also sits in the lesson sidebar and on the offline page whenever the browser offers installation.",
  ]},
  { cat: "Offline learning", items: [
    "Save offline: every module in the student's lesson sidebar has a \"⬇ Save offline\" button. It downloads the module's lesson notes (with their pictures/GIFs), slide decks, resource links and — if the student can still take it — the quiz questions to the device (GET /student/offline/module/:id; files in a dedicated cache, data in IndexedDB). The same access rules as opening lessons apply: course access, classroom unlock + instructor release per lesson, notes withheld while a quiz is in progress. Quiz answers are never sent to the device.",
    "My offline lessons (/offline.html): opens with no connection — and is what any page shows when the device is offline, including the installed app's start page. Lists saved modules (update / remove, size, date, and who saved it on a shared device), shows each lesson's notes, opens saved slide decks (PDF in the browser, PowerPoint downloaded to the device's app), and lists which labs work offline. Videos (YouTube), the AI tutor, gallery and leaderboards still need internet.",
    "Quizzes offline: a student can answer a saved quiz offline; the answers wait on the device and are sent through the normal quiz submit (graded, XP, unlocks exactly as online) once the device is online and logged in. They are only ever sent while the SAME student who saved the module is logged in, so on shared school computers one student's answers can never be graded on another's account. A refusal (attempts used up, course locked) is shown instead of retried. Retakes (coin cost) stay online-only.",
    "Labs offline: every lab (Web, Blockly, Python, Arduino) reopens the student's last-loaded project from the device when there's no connection, keeps saving locally, and syncs when back online (newer offline work is preferred over the server copy on the next online open). The lab pages and their editor engines are kept by the service worker after one online visit.",
    "Arduino Lab offline: circuit design, code and the simulator work offline; Run works offline for any sketch compiled once on that device while online (the compiled program is kept on the device, 40 most recent). A new or changed sketch shows a clear \"needs internet to compile\" message — compiling uses the server's arduino-cli.",
    "Service worker reliability: precaching now caches each file independently — previously one missing file in the precache list made the whole install-time cache silently fail. Updates never delete a student's saved lessons.",
  ]},
];

const KNOWN_ISSUES = [
  ["Admin", "Instructor/Admin share one access check (ensureInstructorOrAdmin)", "Was previously a real auth bug (since fixed); the shared check still means instructor-scoped pages rely entirely on query-level scoping, not the route guard, to keep instructors out of other instructors' data."],
  ["Student", "App Inventor Lab and AI Lab", "Both appear as cards on the Labs home page but link to pages that don't exist yet."],
  ["Parent", "No parent-to-school-admin messaging surface", "A general direct-message API exists platform-wide, but nothing on the parent dashboard exposes it for contacting the school admin (not a teacher — confirmed with the client this should go to the school admin, not individual teachers)."],
  ["Cross-cutting", "CSRF coverage: two deliberate public exemptions remain", "publicAnnouncementRoutes.js (homepage view/dismiss tracking) and publicFaqRoutes.js (FAQ question + testimony submission) stay unprotected by design — both are reachable by anonymous visitors with no session yet, and the app deliberately avoids creating a session row just from an anonymous page view (saveUninitialized: false). Spam risk only, no privileged session to protect. Every authenticated-area router now has CSRF coverage."],
  ["Cross-cutting", "\"Individual\" (non-school) users are stored as role='user', not role='student'", "A platform account only gets role='student' at signup if a School ID was provided; an independent learner who signs up without one keeps the generic default role='user' instead. This is already the platform's own convention — the admin's main \"All Students\" list already queries role='user' — but it is a landmine for anything that keys off role alone instead of actual school linkage. Found three real consequences from the Add Existing Student feature (§3.3) alone: the search originally matched role='student' only and silently missed this population; the student's own dashboard decided whether to show a classroom/classmates/teacher by the same static role==='student' check rather than an actual user_school record, so an attached role='user' account stayed invisible as school-linked on its own dashboard; and a newly-attached student's in-progress course_enrollments weren't mirrored into the new classroom at all, so their courses would vanish once the dashboard fix correctly started treating them as school-linked. All three fixed — the dashboard now checks for a real user_school record (isSchoolLinked) instead of the role string, and attaching an existing student now mirrors their courses into both classroom_courses and school_courses."],
];

// Active fix queue — every row in KNOWN_ISSUES (§5) is now queued for
// resolution; tracked here rather than duplicated so this table and
// that register can't drift out of sync with each other.
const PENDING_FIXES_STATUS =
  "All items in the Known Issues & Technical Debt Register (§5) are now queued for resolution and are being worked through incrementally, starting with the highest-impact security/trust-boundary gaps (parent result-page ownership checks, badge-awarding trust boundary, inconsistent student-route auth gating) before cosmetic/dead-code items.";

// New initiative, not yet started as of this revision — tracked here so
// the BRD reflects what's actually been asked for, same honesty
// standard as §5.
const PENDING_INITIATIVES = [
  ["Student — Arcade", "Difficulty levels", "Done. All 15 of 15 games now have Easy/Medium/Hard tiers that change real gameplay parameters (spawn rates, physics speed, timers, AI search depth/random-move chance, etc.), picked via a picker shown before launch for every game."],
  ["Student — Arcade", "Deeper gamification (partial)", "DONE: every game now reports its score, awards real XP, and has a per-game leaderboard (top 10 by best score). NOT DONE: streak bonuses and unlockable cosmetics/badges tied specifically to arcade performance."],
  ["Student — Arcade", "More educational games", "Not started. Expand beyond the current 15-game roster with additional subject-aligned mini-games."],
  ["Student — Arcade", "Multiplayer / classroom-activity mode", "Not started — the single biggest lift of this initiative, since no real-time/WebSocket infrastructure exists anywhere in the codebase today. Requires new server-side real-time plumbing, a classroom-session/room concept, and live-scoring UI, none of which currently exist."],
  ["Instructor", "\"Student View\" on Assigned Courses — preview a course exactly as a real student sees it", "Done. A new \"Student View\" button alongside the existing \"Teach\" button, scoped to a classroom the instructor actually teaches. Deliberately reuses the real student dashboard route/controller/template (not a separate lookalike), so every module and lesson shows exactly as a student would see it — video, text, and a fully interactive quiz with real scoring and AI feedback — with nothing persisted under the instructor's own account (verified: zero new quiz/progress/activity rows after a full real quiz submission, while a real student's identical flow still writes everything correctly). The lesson's lab task shows its inline description only; launching the real lab editor is a separate, later piece of work."],
  ["Instructor", "Lesson-as-assignment with auto submission-tracking and automated reminders to school admin, platform admin, teachers and parents (email + WhatsApp)", "Partially done. Shipped: platform admin sets each school's weekly class day(s); instructors bundle one or more lessons (quiz and/or lab) as a classroom task via a new Lesson Tasks tab, with a live per-student completion table; a daily job reminds 4 recipient groups by email 2 days before the school's next class for any task that isn't fully complete yet — the school admin (CC'ing every platform admin), every teacher assigned to a classroom with something pending (one combined email per teacher), and every parent whose own child specifically hasn't finished (never a parent whose child already finished) — each with a link to a real status page for their role; the reminder automatically stops for a school the moment its current term is marked ended (no more class days to nag about), and resumes again once a new term is created and activated. Verified with real sends. NOT done: WhatsApp isn't actually sending yet — the code calls Meta's Cloud API correctly for all 4 recipient groups and fails soft, but needs a real Meta Business/WhatsApp Business account, an approved 4-placeholder message template and live credentials from the client before messages can go out."],
];

const USER_STORY_BLOCKS = [
  {
    role: "Platform Administration", subject: "a Platform Admin",
    stories: [
      { want: "create and edit career pathways, courses, modules, lessons, quizzes and lab tasks", benefit: "the full curriculum stays organized and current without needing a developer" },
      { want: "copy a direct link to a lesson, module or course and send it to a student", benefit: "they can go straight to the right content after logging in, instead of hunting for it themselves" },
      { want: "define an External Project's deliverables checklist and rubric, and toggle whether it's AI-graded", benefit: "teachers can offer real-world project work that fits how much grading effort a task actually needs" },
      { want: "onboard a new school, its terms, classrooms and courses", benefit: "a partner school can get its students learning with the right content and structure from day one" },
      { want: "create user accounts of any role and bulk-import students via CSV", benefit: "large school rosters can be set up quickly instead of one account at a time" },
      { want: "mark a student inactive when they graduate or leave", benefit: "old students stop cluttering classroom/term pickers and login-card exports while their history is preserved" },
      { want: "view revenue, engagement, learning and school-level analytics dashboards", benefit: "I can make informed decisions about where the platform needs investment or attention" },
      { want: "generate an on-demand or automatic monthly/yearly platform report with AI-written commentary", benefit: "stakeholders get a clear, readable summary without me writing it by hand" },
      { want: "generate a pitch deck or AI-drafted partnership proposal for a prospective school, grant, investor or partner", benefit: "business development has ready, on-brand material without a separate design effort" },
      { want: "build an outreach list of schools not yet on the platform and email them a partnership proposal directly", benefit: "business development reaches prospects on its own, without copying contacts into a separate mail tool" },
      { want: "record a school's term quote, partial payments and receipts", benefit: "school billing is tracked accurately alongside the academic terms it pays for" },
      { want: "browse the Lab Gallery, filter/search, and unpublish inappropriate projects", benefit: "the public-facing gallery stays safe and appropriate" },
      { want: "feature a teacher-graded External Project submission in the Gallery and public Showcase", benefit: "standout real-world student work gets the visibility it deserves, on top of teacher grading" },
      { want: "configure the Blockly sprite/background library and the Arduino component catalog", benefit: "students always have an age-appropriate, curated set of building blocks in the labs" },
      { want: "set the certificate template (background, signature) per course", benefit: "every student's completion certificate looks professional and on-brand" },
      { want: "compose and send targeted newsletters and manage homepage announcements", benefit: "the right message reaches the right audience (a school, a classroom, or everyone) without manual list-building" },
      { want: "review and publish visitor-submitted testimonials and feedback", benefit: "the public site only shows content that's been checked first" },
      { want: "attach an existing platform account to a school and classroom instead of creating a duplicate one", benefit: "a student or teacher who already has an account (e.g. signed up independently) doesn't end up with two accounts just to join a school" },
      { want: "temporarily manage a school exactly as its own School Admin, from my own account", benefit: "I can set up or troubleshoot any school — including an online-only program I run myself — without juggling a second login" },
    ],
  },
  {
    role: "Instructor", subject: "an Instructor",
    stories: [
      { want: "create and edit my own courses, modules, lessons, quizzes and assignments", benefit: "I can deliver curriculum I've personally designed to the classrooms I teach" },
      { want: "copy a direct link to a lesson, module or course and send it to a student", benefit: "they can go straight to the right content after logging in, instead of hunting for it themselves" },
      { want: "switch between the schools I'm assigned classrooms in", benefit: "I can manage all my classes from one place even though I work across multiple schools" },
      { want: "release a lesson to a classroom on my own schedule", benefit: "I can pace a class's progress to match how the live sessions are going, on top of each student's own unlocking rules" },
      { want: "award bonus points or coins to a student for a category of achievement", benefit: "I can recognize effort in the moment, within fair daily limits" },
      { want: "download PDF reports for a student, quiz, module or course", benefit: "I can share progress with a school or take records offline" },
      { want: "write a narrative class report for a classroom each term", benefit: "the school admin gets qualitative context, not just numbers, on how the class is doing" },
      { want: "have AI synthesize all of a classroom's class reports into one final report, then regenerate it as I add challenges, suggestions and comments", benefit: "I get a polished term summary without writing it from scratch, and can keep refining it as I think of more to add" },
      { want: "chat one-to-one with my students and moderate my classroom's group chat", benefit: "I can answer questions and keep the classroom conversation on-topic and respectful" },
      { want: "take and export attendance for my classrooms", benefit: "attendance records exist even though I'm not a school's own staff member" },
      { want: "review and grade a queue of assignment submissions from students I teach, seeing the AI's suggested grade first", benefit: "grading is faster while I still make the final call" },
      { want: "review External Project submissions against their rubric and deliverables, and override the AI's score", benefit: "real-world project work gets a fair, human-checked grade" },
    ],
  },
  {
    role: "Teacher", subject: "a Teacher",
    stories: [
      { want: "see a dashboard of my classes' lesson completion, quiz and assignment averages, filterable by classroom and term", benefit: "I can spot how my classes are doing at a glance" },
      { want: "see which students are at risk or need encouragement, and who's leading each classroom", benefit: "I can target my attention where it's needed most" },
      { want: "review and grade a queue of assignment submissions, seeing the AI's suggested grade first", benefit: "grading is faster while I still make the final call" },
      { want: "review External Project submissions against their rubric and deliverables, and override the AI's score", benefit: "real-world project work gets a fair, human-checked grade" },
      { want: "post announcements to my classroom", benefit: "important updates reach every student in the class in one place" },
      { want: "moderate my classroom's group chat (mute, lock, delete messages)", benefit: "I can keep the classroom chat safe and on-topic" },
      { want: "take attendance and export a session or term summary", benefit: "attendance records are accurate and easy to share with the school" },
      { want: "view (though not download) a student's detailed report", benefit: "I can discuss progress with a student or parent without needing offline copies" },
    ],
  },
  {
    role: "School Administration", subject: "a School Admin",
    stories: [
      { want: "approve or reject teachers and students who registered against my school's ID", benefit: "only legitimate members of my school get access" },
      { want: "add students individually or import many via CSV", benefit: "onboarding a new class or term's worth of students doesn't take all day" },
      { want: "create classrooms and assign teachers and students to them", benefit: "my school's structure in the platform matches how it's actually organized" },
      { want: "choose which courses a classroom gets, limited to what's authorised for our current term", benefit: "classes only see content we've agreed to and paid for" },
      { want: "create academic terms and manage which students are enrolled in each", benefit: "our academic calendar and student access line up correctly" },
      { want: "view my school's term quote, record payments, and download a receipt", benefit: "billing for my school is transparent and I can reconcile it myself" },
      { want: "view the end-of-term report cards the platform generated for my classes", benefit: "I get insight into student outcomes without generating reports myself" },
      { want: "take and export attendance for any classroom in my school", benefit: "I have oversight across teachers, not just what one teacher records" },
      { want: "see a read-only 'Inactive' badge on graduated or withdrawn students", benefit: "I know who's current without being able to (or needing to) change that status myself" },
    ],
  },
  {
    role: "Student — Learning", subject: "a Student",
    stories: [
      { want: "see my XP, level, streak and coin balance at a glance", benefit: "I stay motivated and know where I stand" },
      { want: "move through a course's modules and lessons in a guided sequence", benefit: "I build skills in the right order without getting lost or overwhelmed" },
      { want: "take a quiz, see my score, and get an AI explanation on every answer", benefit: "I understand not just what I got wrong but why" },
      { want: "save a module's lessons, pictures, slides and quiz to my phone or laptop and study them with no internet", benefit: "a network outage at school or at home doesn't stop my learning, and quiz answers I give offline are graded when I'm back online" },
      { want: "retake a quiz up to 3 times, with a clear coin-cost and attempt-number warning before each retry", benefit: "I can keep practicing within a fair limit, even though only my first attempt earns XP, and I always know exactly which attempt I'm paying for" },
      { want: "ask an AI Tutor questions grounded in my current lesson or my own code", benefit: "I get help exactly when I'm stuck, without waiting for a teacher" },
      { want: "see 'Recommended for you' suggestions when I score low on something", benefit: "I know exactly what to review next instead of guessing" },
      { want: "reflect on what clicked and what's still fuzzy after a quiz", benefit: "the AI Tutor has better context to help me later" },
    ],
  },
  {
    role: "Student — Labs & Projects", subject: "a Student",
    stories: [
      { want: "build a website in the Web Lab with a live preview across screen sizes", benefit: "I can see exactly how my site will look while I build it" },
      { want: "program a sprite with drag-and-drop blocks in the Blockly Lab", benefit: "I can learn programming logic without fighting text-syntax errors" },
      { want: "write and run real Python instantly in my browser", benefit: "I get immediate feedback without needing anything installed" },
      { want: "keep working on my lab projects (and run Arduino sketches I've run before) when the internet drops", benefit: "my work isn't lost and syncs on its own when the connection returns" },
      { want: "design a circuit and simulate an Arduino sketch without owning real hardware", benefit: "I can learn embedded electronics safely and for free" },
      { want: "see my Arduino project as a moving 3D model (e.g. a smart bin whose lid opens when my code turns the servo) while my sketch runs", benefit: "I can test the whole project, not just the circuit, and see immediately whether my code makes the real thing behave correctly" },
      { want: "build my own 3D model of my project from basic shapes and link each shape to a part of my circuit", benefit: "whatever I'm making — not just the built-in examples — I can see it move and react to my code" },
      { want: "upload my sketch straight to a real Arduino Uno plugged into my computer, without installing the Arduino IDE or any other app", benefit: "once I do own a board, I can take what I built in the simulator and actually run it for real" },
      { want: "submit a lab task attached to a lesson and get AI feedback", benefit: "I know if my work meets the lesson's goal before moving on" },
      { want: "resubmit a lab task up to the attempt limit and see my average score plus every attempt's own score when I view the result", benefit: "I can see whether resubmitting actually improved my work, not just my latest grade" },
      { want: "publish a free-play project to the Gallery, and take it down again later", benefit: "I can share my best work with other students on my own terms" },
      { want: "like and remix other students' published projects", benefit: "I can learn from and build on what my peers made" },
      { want: "review a classmate's submitted lab project with a real working preview", benefit: "I can give meaningful feedback, not just guess from a project name" },
      { want: "submit a real-world project (a file, a zip, or a GitHub link) for a task that goes beyond what any lab can run", benefit: "my more ambitious work still gets graded fairly" },
    ],
  },
  {
    role: "Student — Economy, Social & Account", subject: "a Student",
    stories: [
      { want: "spend coins in the Shop on banners, title tags and an XP boost", benefit: "I can personalize my profile and reward myself for progress" },
      { want: "play Arcade mini-games using coins", benefit: "I get a fun break that still costs something I earned by learning" },
      { want: "chat with my teacher and classmates, and see classroom announcements", benefit: "I stay connected to my class the way I would in person" },
      { want: "approve or decline a parent's request to link to my account", benefit: "I control who gets visibility into my progress" },
      { want: "download my own quiz, module and course reports", benefit: "I can keep a personal record of my achievements" },
      { want: "pay from my wallet (or have a parent pay) to reactivate a locked term", benefit: "I don't permanently lose access just because a term ended" },
      { want: "view and share my certificates and badges", benefit: "I can show off what I've accomplished" },
    ],
  },
  {
    role: "Parent", subject: "a Parent",
    stories: [
      { want: "send a link request to my child using their email", benefit: "I can connect my account to theirs with their knowledge and consent" },
      { want: "see each linked child's level, streak, badges and course completion on one dashboard", benefit: "I can stay involved in their learning without digging through separate screens" },
      { want: "get an alert when a child has been inactive for several days or is falling behind", benefit: "I can step in and encourage them before it becomes a bigger problem" },
      { want: "open a child's detailed quiz or assignment result", benefit: "I can understand exactly where they're struggling or excelling" },
      { want: "fund my child's wallet or pay to reactivate a locked term", benefit: "I can remove a payment barrier to their learning directly" },
      { want: "be the one who decides whether my child's profile and projects are public", benefit: "I control my child's privacy and public exposure, not the school or the student alone" },
      { want: "receive a weekly digest email summarizing all my children's activity", benefit: "I stay informed without having to log in constantly" },
      { want: "compare my children's progress on a family leaderboard", benefit: "learning feels like a shared, friendly family activity" },
    ],
  },
  {
    role: "Public Visitor", subject: "a prospective family or visitor",
    stories: [
      { want: "browse the course catalogue and see what each course covers", benefit: "I can decide if the platform is right for my child before signing up" },
      { want: "see a teaser of real student projects in the public Showcase", benefit: "I can judge the quality of what students actually build here" },
      { want: "read testimonials and submit my own feedback or FAQ question", benefit: "I can learn from other families' experience and get my own questions answered" },
      { want: "register and pay for an event", benefit: "I can join a workshop or session without needing an account first" },
      { want: "sign up as a parent, independent student, or school admin", benefit: "I can get started on the platform in the role that fits me" },
      { want: "sign up as a teacher using my school's School ID", benefit: "I can join my school's existing account once the school admin approves me" },
    ],
  },
];

// ============================================================================
// DOCUMENT
// ============================================================================

const children = [];

// ---------------- COVER ----------------
children.push(
  new Paragraph({ spacing: { before: 900 }, children: [] }),
  new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "JK Technology · JKT Hub", size: 22, color: MUTED })] }),
  new Paragraph({
    alignment: AlignmentType.CENTER, spacing: { before: 200, after: 120 },
    children: [new TextRun({ text: "Platform PRD, BRD & User Stories", bold: true, size: 52, color: BRAND_DARK })],
  }),
  new Paragraph({
    alignment: AlignmentType.CENTER, spacing: { after: 400 },
    children: [new TextRun({ text: "A complete inventory of every feature, for every role, as currently implemented", size: 24, color: BRAND, italics: true })],
  }),
  new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "Prepared: September 23, 2026 · Revised: November 2, 2026", size: 20, color: MUTED })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 700 }, children: [new TextRun({ text: "Repository: edtech_new · Branch: fix/branding-header-audit · Live: acad.jkthub.com", size: 20, color: MUTED })] }),
  calloutBox("How This Document Was Built", [
    "Compiled directly from the codebase — routes, controllers and views across every role — not from memory or assumption. Where something appears broken, unfinished, or inconsistent, it is called out explicitly in §5 (Known Issues) rather than described as a working feature.",
    "Three parts: I) Business Requirements (why the platform exists, for whom, and how it makes money), II) Product Requirements (what every role can actually do today, organized by feature area), III) User Stories (the same functionality restated from each role's own point of view).",
  ]),
  new Paragraph({ children: [new PageBreak()] })
);

// ---------------- PART I: BRD ----------------
children.push(
  new Paragraph({
    alignment: AlignmentType.CENTER, spacing: { after: 500 },
    children: [new TextRun({ text: "PART I — BUSINESS REQUIREMENTS DOCUMENT", bold: true, size: 34, color: BRAND })],
  }),

  heading("1. Executive Summary"),
  bodyPara(
    "JKT Hub is JK Technology's coding-education platform, serving partner schools, independent learners and their parents. It combines structured curriculum (courses, lessons, quizzes) with four hands-on coding environments (Web, Blockly, Python and Arduino labs), AI-assisted tutoring and grading, a game-like progression economy (XP, coins, badges, a shop), and the operational tooling a multi-school B2B education business needs — enrollment, terms, attendance, billing, reporting and content moderation."
  ),
  bodyPara(
    "The platform serves seven distinct roles (Platform Admin, Instructor, Teacher, School Admin, Student, Parent, and anonymous Public Visitors), each with a deliberately scoped set of permissions. This document inventories what has actually been built for each of them."
  ),

  heading("2. Business Objectives"),
  bullet("Deliver coding education to school-enrolled students at scale, through a B2B relationship with partner schools (quotes, terms, classrooms) alongside a direct-to-consumer path for independent students and their parents."),
  bullet("Keep grading and content-delivery costs low by using AI as the first pass for quizzes, lab tasks, assignments and External Projects, with a human (Teacher) always able to override."),
  bullet("Drive engagement and retention through a genuine gamification layer (XP, coins, streaks, badges, a shop, an arcade) rather than education content alone."),
  bullet("Build public-facing proof of outcomes — a Showcase of real student work and shareable achievement pages — as a trust and marketing asset, while protecting minors' privacy behind explicit parental consent."),
  bullet("Give partner schools and parents visibility into progress without giving up platform-side control over curriculum quality and safety (moderation, rubric-based grading, teacher override)."),

  heading("3. Stakeholders & User Roles"),
  bodyPara("Seven roles interact with the platform; their scopes and boundaries are deliberately distinct (fully detailed in Part II, §2):"),
  dataTable(["Role", "Scope", "Summary"], ROLE_TABLE_ROWS, [1800, 2600, 4950]),

  heading("4. Business Model"),
  bullet("School billing: partner schools are quoted and invoiced per term (price × enrolled students), paid in installments, tracked to a balance — the core B2B revenue line."),
  bullet("Direct payments: independent students and parents pay via Paystack (Naira) for paid-course enrollment, wallet top-ups, term reactivation after a lock, and event registration."),
  bullet("Parent training invoices: a separate, ad hoc billing line for parent-facing training/programs, tracked with discounts, due dates and grace periods."),
  bullet("All revenue and payment activity rolls up into the Admin finance dashboard, broken down by source (school payments, parent payments, event payments)."),

  heading("5. Scope"),
  bodyPara([new TextRun({ text: "In scope for this document: ", bold: true, size: 21 }), new TextRun({ text: "every feature currently implemented and reachable in the codebase, across all seven roles, as of the date above.", size: 21 })]),
  bodyPara([new TextRun({ text: "Out of scope: ", bold: true, size: 21 }), new TextRun({ text: "future/proposed features not yet built (e.g. App Inventor Lab, AI Lab — currently just placeholder cards, see §5 of Part II), and infrastructure-level detail (exact schema, line-level code) better suited to engineering design docs than a PRD/BRD.", size: 21 })]),

  heading("6. Key Business Rules"),
  bullet("A student's public visibility (Showcase, achievement/portfolio page) requires explicit consent and is never automatic on publish-to-gallery — a parent or Admin grants it for a school-linked/parent-linked student, while an independent student (no linked parent) may grant it to themselves."),
  bullet("Coins can be bought with wallet money, but never converted back — a one-way economy that protects the real-money wallet from being drained by in-app currency manipulation."),
  bullet("AI grading is always a first pass; a Teacher can always override the score and feedback on assignments and External Projects."),
  bullet("A school's classroom only gets access to courses the platform has explicitly authorised for that school's current term — course access is never open-ended."),
  bullet("When a term ends, incomplete lesson access locks until reactivated (by payment, or free reactivation from Admin) — completed work remains viewable regardless."),
  bullet("Instructors are JKT's own staff and are the only role besides Admin permitted to author curriculum; Teachers (school staff) deliver and grade but never author content."),

  heading("7. Success Metrics"),
  bullet("School retention and term-over-term renewal rate (quote → payment → next term enrolled)."),
  bullet("Student engagement: daily streak participation, lesson completion rate, lab task submission rate."),
  bullet("Grading throughput and quality: AI-graded-vs-teacher-overridden ratio, time from submission to graded status."),
  bullet("Public Showcase conversion: anonymous-visitor-to-signup rate through the teaser-then-login pattern."),
  bullet("Revenue mix and growth across the three payment channels (school, parent/student, event)."),

  heading("8. Assumptions, Dependencies & Third-Party Services"),
  dataTable(
    ["Service", "Used For"],
    [
      ["Paystack", "All payments — wallet top-ups, course enrollment, term reactivation, event registration (Naira only)."],
      ["OpenAI (gpt-4o-mini)", "AI Tutor, grading (assignments/labs/External Projects), quiz generation, report narration."],
      ["Cloudinary", "File/image storage — uploads, certificates, profile pictures, Blockly assets."],
      ["Brevo", "All transactional email (200/day plan limit — see Part II §4)."],
      ["Puppeteer", "Server-side certificate image rendering and PDF report generation."],
      ["Railway (Nixpacks)", "Production hosting, deployed from branch fix/branding-header-audit."],
      ["PostgreSQL", "Primary data store, including session storage (connect-pg-simple)."],
    ],
    [3000, 6350]
  ),

  new Paragraph({ children: [new PageBreak()] })
);

// ---------------- PART II: PRD ----------------
children.push(
  new Paragraph({
    alignment: AlignmentType.CENTER, spacing: { after: 500 },
    children: [new TextRun({ text: "PART II — PRODUCT REQUIREMENTS DOCUMENT", bold: true, size: 34, color: BRAND })],
  }),

  heading("1. Product Overview"),
  bodyPara(
    "JKT Hub is organized around a single core loop — a student progresses through a course's modules and lessons, demonstrating mastery via quizzes, hands-on lab tasks, assignments and (optionally) real-world External Projects — surrounded by the operational layers that make that loop work at scale for a multi-school business: enrollment, terms, grading queues, billing, communication, moderation and analytics."
  ),

  heading("2. Role & Access Model"),
  bodyPara("The three staff-facing roles are easy to conflate; their boundaries are summarized here and detailed fully in the corresponding user-story sections of Part III."),
  dataTable(["Role", "Scope", "Summary"], ROLE_TABLE_ROWS, [1800, 2600, 4950]),
  spacer(200),
  bodyPara([new TextRun({ text: "Key distinction: ", bold: true, size: 21 }), new TextRun({ text: "Instructor is not an admin-permission tier — it is a separate classroom-facing role for JKT's own delivery staff. The confusion arises because instructors share one access check with Admin (ensureInstructorOrAdmin) and sign in through the admin login page; in practice every instructor-facing query is further scoped to that instructor's own courses and assigned classrooms.", size: 21 })]),

  heading("3. Functional Requirements by Module"),
  ...FEATURE_MODULES.flatMap(featureModule),

  new Paragraph({ children: [new PageBreak()] }),
  heading("4. Non-Functional Requirements"),
  ...NFR_ITEMS.flatMap((n) => [h3(n.cat), ...n.items.map((i) => bullet(i))]),

  new Paragraph({ children: [new PageBreak()] }),
  heading("5. Known Issues & Technical Debt Register"),
  bodyPara(
    "Documented here in the interest of an honest PRD — these are gaps found while auditing the live codebase, not hypothetical risks. None of the features above are described as working if this register says otherwise."
  ),
  dataTable(["Area", "Issue", "Impact"], KNOWN_ISSUES, [1400, 3600, 4350]),

  new Paragraph({ children: [new PageBreak()] }),
  heading("6. Pending Work & Near-Term Roadmap"),
  bodyPara(PENDING_FIXES_STATUS),
  spacer(160),
  h3("New Initiative: Arcade Gamification & Multiplayer"),
  bodyPara(
    "Requested next: turn the Arcade from a set of static solo mini-games into a more gamified, more varied, and optionally multiplayer experience usable as a live classroom activity. Below is the shape of the ask as of this revision — design and sequencing to be finalized before implementation."
  ),
  dataTable(["Area", "Item", "Notes"], PENDING_INITIATIVES, [1800, 2200, 5350]),

  new Paragraph({ children: [new PageBreak()] })
);

// ---------------- PART III: USER STORIES ----------------
children.push(
  new Paragraph({
    alignment: AlignmentType.CENTER, spacing: { after: 500 },
    children: [new TextRun({ text: "PART III — USER STORIES", bold: true, size: 34, color: BRAND })],
  }),
  bodyPara(
    "The same functionality from Part II, restated from each role's own point of view in \"As a ___, I want to ___, so that ___\" form, grouped by role in roughly the order features appear in Part II §3."
  ),
  spacer(200),
  ...USER_STORY_BLOCKS.flatMap((b, i) => {
    const out = roleStorySection(b);
    if (i < USER_STORY_BLOCKS.length - 1) out.push(spacer(200));
    return out;
  })
);

// ============================================================================

const doc = new Document({
  styles: {
    default: { document: { run: { font: "Calibri", size: 22, color: DARK_TEXT } } },
    paragraphStyles: [
      {
        id: "Heading1", name: "Heading 1", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { bold: true, size: 30, color: BRAND_DARK, font: "Calibri" },
        paragraph: { spacing: { before: 400, after: 200 }, border: { bottom: { style: BorderStyle.SINGLE, size: 8, color: BRAND } } },
      },
      {
        id: "Heading2", name: "Heading 2", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { bold: true, size: 25, color: BRAND, font: "Calibri" },
        paragraph: { spacing: { before: 280, after: 140 } },
      },
      {
        id: "Heading3", name: "Heading 3", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { bold: true, size: 22, color: BRAND_DARK, font: "Calibri", italics: true },
        paragraph: { spacing: { before: 200, after: 100 } },
      },
    ],
  },
  numbering: {
    config: [
      { reference: "default-bullets", levels: [
        { level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT },
        { level: 1, format: LevelFormat.BULLET, text: "◦", alignment: AlignmentType.LEFT },
      ]},
    ],
  },
  sections: [
    {
      properties: {
        page: {
          size: { width: 12240, height: 15840 },
          margin: { top: 1080, bottom: 1080, left: 1080, right: 1080 },
        },
      },
      children,
    },
  ],
});

const outPath = path.join(__dirname, "jkthub-platform-prd-brd-user-stories.docx");
Packer.toBuffer(doc).then((buf) => {
  fs.writeFileSync(outPath, buf);
  console.log("Wrote", outPath, `(${(buf.length / 1024).toFixed(0)} KB)`);
});
