// services/pitchDeckGeneratorService.js
//
// Orchestrator for the 4 audience-specific pitch deck templates. Fetches
// the relevant analytics slice, generates the AI narrative for that
// audience (services/platformReportAIService.js), dispatches to the
// matching template (services/pitchDecks/*Template.js), and logs the run
// the same way services/reportOrchestratorService.js does for analytics
// reports.

const pool = require("../models/db");
const Sentiment = require("sentiment");
const sentiment = new Sentiment();
const analyticsAggregationService = require("./analyticsAggregationService");
const platformReportAIService = require("./platformReportAIService");
const { getCompanyInfo } = require("../utils/companyInfo");

const schoolsDeckTemplate = require("./pitchDecks/schoolsDeckTemplate");
const grantsDeckTemplate = require("./pitchDecks/grantsDeckTemplate");
const investorsDeckTemplate = require("./pitchDecks/investorsDeckTemplate");
const partnersDeckTemplate = require("./pitchDecks/partnersDeckTemplate");
const proposalDeckTemplate = require("./pitchDecks/proposalDeckTemplate");
const proposalHtmlRenderer = require("./pitchDecks/proposalHtmlRenderer");
const deckTheme = require("./pitchDecks/deckTheme");
const generatePdf = require("../utils/generatePdf");

const TEMPLATES = {
  schools: schoolsDeckTemplate,
  grants: grantsDeckTemplate,
  investors: investorsDeckTemplate,
  partners: partnersDeckTemplate,
};

async function logPitchDeckGeneration({ audience, triggeredByUserId, status, errorMessage }) {
  try {
    await pool.query(
      `
      INSERT INTO report_generation_log
        (report_type, scope, period_label, formats_generated, audience, triggered_by, triggered_by_user_id, status, error_message)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      `,
      ["pitch_deck", "on_demand", null, ["pptx"], audience, "admin", triggeredByUserId || null, status, errorMessage || null]
    );
  } catch (err) {
    console.error("Failed to write report_generation_log for pitch deck:", err.message);
  }
}

async function generatePitchDeck(audience, { triggeredByUserId } = {}) {
  const template = TEMPLATES[audience];
  if (!template) {
    throw new Error(`Unknown pitch deck audience: ${audience}`);
  }

  try {
    const [overview, schools, learning, business, companyInfo] = await Promise.all([
      analyticsAggregationService.getOverviewAnalytics(null),
      analyticsAggregationService.getSchoolsAnalytics(null),
      analyticsAggregationService.getLearningAnalytics(null),
      analyticsAggregationService.getBusinessAnalytics({}),
      getCompanyInfo(),
    ]);

    const platformData = { overview, schools, learning, business };

    if (audience === "investors") {
      platformData.revenueTrend = await analyticsAggregationService.getMonthlyRevenueTrend(12);
    }

    const narrative = await platformReportAIService.generatePitchDeckNarrative(audience, platformData);
    const buffer = await template.buildDeck(platformData, narrative, companyInfo);

    await logPitchDeckGeneration({ audience, triggeredByUserId, status: "success" });

    return {
      buffer,
      filename: `pitch-deck-${audience}.pptx`,
      mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    };
  } catch (err) {
    await logPitchDeckGeneration({ audience, triggeredByUserId, status: "error", errorMessage: err.message });
    throw err;
  }
}

// ---------------------------------------------------------------------
// Partnership proposal — a two-step flow, unlike the one-shot decks above:
// 1. generateProposalPreview() fetches real platform data + an AI draft
//    and returns it as plain JSON (no file built yet) so the admin can
//    review/edit it in the dashboard.
// 2. buildProposalDeckFromContent() takes whatever content the admin
//    actually approved (edits included) and renders the final .pptx from
//    exactly that — no AI call here, so downloading never silently
//    diverges from what was previewed.
// ---------------------------------------------------------------------

async function getProposalPlatformData() {
  const [overview, schools, learning, courses, careerPathways] = await Promise.all([
    analyticsAggregationService.getOverviewAnalytics(null),
    analyticsAggregationService.getSchoolsAnalytics(null),
    analyticsAggregationService.getLearningAnalytics(null),
    pool.query(`
      SELECT title, description, level
      FROM courses
      ORDER BY sort_order, id
      LIMIT 12
    `),
    pool.query(`
      SELECT title, description, target_audience
      FROM career_pathways
      ORDER BY id
      LIMIT 10
    `),
  ]);

  // "Top courses" = highest real enrollment (learning.courses is already
  // sorted by enrollments DESC — see analyticsAggregationService.js's
  // getLearningAnalytics), the same definition the main analytics
  // dashboard already uses for its own "top courses" card. Named here so
  // the AI can reference them by name instead of guessing which courses
  // matter most.
  const topCourses = (learning.courses || [])
    .slice(0, 5)
    .map((c) => c.title);

  return {
    totalUsers: overview.totalUsers,
    totalSchools: schools.totalSchools,
    totalStudents: schools.totalStudents,
    totalTeachers: schools.totalTeachers,
    totalCourses: learning.totalCourses,
    certificatesIssued: overview.certificatesIssued,
    avgQuizScore: overview.avgQuizScore,
    courseCatalog: courses.rows,
    careerPathwayCatalog: careerPathways.rows,
    topCourses,
  };
}

// Full-detail catalogs for the admin picker UI (ids, thumbnails, all
// pathway fields) — kept separate from getProposalPlatformData() above,
// which stays lean since that one gets dumped straight into the AI
// prompt and extra fields there would just be wasted tokens.
async function getCurriculumPickerAssets() {
  const [courses, pathways, schools, badgeModules, learning] = await Promise.all([
    pool.query(`
      SELECT id, title, description, thumbnail_url, level, career_pathway_id
      FROM courses
      ORDER BY sort_order, id
    `),
    pool.query(`
      SELECT id, title, description, thumbnail_url, target_audience, expected_outcomes, duration_estimate
      FROM career_pathways
      ORDER BY id
    `),
    // Excludes schools falling back to the generic default-school.png
    // placeholder (see controllers/userController.js) — that isn't a real
    // partner logo, and showing it in a "Schools We Partner With" wall
    // would defeat the point of the section.
    pool.query(`
      SELECT id, name, logo_url
      FROM schools
      WHERE logo_url IS NOT NULL AND logo_url <> '' AND logo_url NOT LIKE '%default-school%'
      ORDER BY name
    `),
    // Real badge DESIGNS (per-module artwork), not any specific student's
    // earned badge — showing a platform-wide badge actually earns no
    // student's personal data a place in a sales deck.
    pool.query(`
      SELECT id, title, badge_image
      FROM modules
      WHERE badge_image IS NOT NULL AND badge_image <> ''
      ORDER BY id
      LIMIT 12
    `),
    analyticsAggregationService.getLearningAnalytics(null),
  ]);

  // Pre-selection hints for the admin UI — same "top by real enrollment"
  // definition as getProposalPlatformData()'s topCourses, plus whichever
  // career pathways those top courses actually belong to (never an
  // arbitrary/unrelated pathway).
  const suggestedCourseIds = (learning.courses || [])
    .slice(0, 5)
    .map((c) => c.id);
  const topCourseRows = courses.rows.filter((c) => suggestedCourseIds.includes(c.id));
  const suggestedPathwayIds = [
    ...new Set(topCourseRows.map((c) => c.career_pathway_id).filter(Boolean)),
  ];

  return {
    courses: courses.rows,
    careerPathways: pathways.rows,
    partnerSchools: schools.rows,
    badgeModules: badgeModules.rows,
    suggestedCourseIds,
    suggestedPathwayIds,
  };
}

// Real, already-consented, already-admin-approved quotes for the
// proposal's "What People Are Saying" section — never AI-invented. Three
// existing sources:
//   - testimonies: the public "/testimony" submission form, shown on the
//     marketing site only once an admin flips is_published (see
//     routes/adminTestimonyRoutes.js) — no rating/role captured. Already
//     gated behind an explicit admin publish/approve step, so reusing it
//     needs no new consent model.
//   - feedback: the public feedback form, same is_published admin-approval
//     gate, PLUS an existing sentiment-analysis pass at submission time
//     (controllers/adminController.js) — filtered here to
//     sentiment_label = 'positive' so this is specifically the "positive
//     feedback" the admin asked for, not merely the most recent feedback.
//   - survey_answers: the compulsory in-app student feedback survey
//     (controllers/surveyController.js) — free-text answers only
//     (question_type = 'text'). Unlike the two sources above, these were
//     collected for internal quality review, with no is_published gate and
//     no expectation a student's named answer would be quoted in an
//     external sales proposal — many respondents are minors. So these are
//     ALWAYS anonymized here (author fixed to "A Student", no real name
//     ever leaves this function) rather than reusing the student's real
//     name, and "positive" is computed the same way feedback's
//     sentiment_label already is (same `sentiment` package, same > 1
//     threshold) since survey_answers has no sentiment column of its own.
async function getTestimonialPickerAssets() {
  const [testimonies, feedback, surveyAnswers] = await Promise.all([
    pool.query(`
      SELECT id, name, message
      FROM testimonies
      WHERE is_published = true AND message IS NOT NULL AND message <> ''
      ORDER BY created_at DESC
      LIMIT 30
    `),
    pool.query(`
      SELECT id, name, message, rating, user_type
      FROM feedback
      WHERE is_published = true AND sentiment_label = 'positive' AND message IS NOT NULL AND message <> ''
      ORDER BY rating DESC NULLS LAST, created_at DESC
      LIMIT 30
    `),
    pool.query(`
      SELECT sa.id, sa.answer_text
      FROM survey_answers sa
      JOIN survey_questions q ON q.id = sa.question_id
      JOIN survey_submissions ss ON ss.id = sa.submission_id
      WHERE q.question_type = 'text' AND sa.answer_text IS NOT NULL AND length(trim(sa.answer_text)) > 15
      ORDER BY ss.submitted_at DESC
      LIMIT 150
    `),
  ]);

  const testimonyItems = testimonies.rows.map((t) => ({
    key: `testimony-${t.id}`,
    quote: t.message,
    author: t.name || "Anonymous",
    role: "",
    rating: null,
  }));
  const feedbackItems = feedback.rows.map((f) => ({
    key: `feedback-${f.id}`,
    quote: f.message,
    author: f.name || "Anonymous",
    role: f.user_type ? f.user_type.charAt(0).toUpperCase() + f.user_type.slice(1) : "",
    rating: f.rating || null,
  }));
  const surveyItems = surveyAnswers.rows
    .map((row) => ({ row, score: sentiment.analyze(row.answer_text).score }))
    .filter(({ score }) => score > 1)
    .sort((a, b) => b.score - a.score)
    .slice(0, 20)
    .map(({ row }) => ({
      key: `survey-${row.id}`,
      quote: row.answer_text,
      author: "A Student",
      role: "",
      rating: null,
    }));

  return {
    items: [...testimonyItems, ...feedbackItems, ...surveyItems],
    suggestedKeys: [
      ...testimonyItems.slice(0, 3).map((i) => i.key),
      ...feedbackItems.slice(0, 3).map((i) => i.key),
      ...surveyItems.slice(0, 3).map((i) => i.key),
    ],
  };
}

// ---------------------------------------------------------------------
// Gallery image matching — the platform's photos aren't tagged by "what
// kind of moment" (existing categories are mostly school/event names like
// "Vistan School", "Exhibition"), so this does best-effort keyword
// matching against title + category text rather than a clean lookup. It
// only ever SUGGESTS images (surfaced as editable dropdowns in the admin
// UI, see views/admin/dashboard.ejs) — never silently forces a bad match
// into the deck, since a wrong photo would look worse than no photo.
// ---------------------------------------------------------------------

const IMAGE_TAXONOMY = {
  classroom: ["class", "classroom", "lesson", "teaching", "activities", "activity"],
  project: ["project", "algorithm", "circuit", "robot", "app", "build", "demo", "code", "coding"],
  competition: ["competition", "showcase", "exhibition", "contest"],
  certificate: ["certificate", "award", "graduation", "medal"],
  group: ["group", "team", "cohort", "upper class", "senior class"],
  teacherTraining: ["teacher training", "instructor training", "training session"],
};

async function getGalleryImages() {
  const result = await pool.query(`
    SELECT gi.id, gi.title, gi.image_url, gc.name AS category
    FROM gallery_images gi
    LEFT JOIN gallery_categories gc ON gc.id = gi.category_id
    ORDER BY gi.uploaded_at DESC
  `);
  return result.rows;
}

function scoreGalleryImage(image, keywords, recipientName) {
  const haystack = `${image.title || ""} ${image.category || ""}`.toLowerCase();
  let score = 0;
  keywords.forEach((kw) => { if (haystack.includes(kw)) score += 1; });
  if (recipientName && haystack.includes(recipientName.toLowerCase())) score += 5;
  return score;
}

function pickBestGalleryImage(images, keywords, recipientName, usedIds) {
  let best = null;
  let bestScore = 0;
  for (const img of images) {
    if (usedIds.has(img.id)) continue;
    const score = scoreGalleryImage(img, keywords, recipientName);
    if (score > bestScore) {
      best = img;
      bestScore = score;
    }
  }
  return best;
}

// Suggests one photo per slot — About Us (classroom scene), Track Record
// (competition/showcase/certificate moment, falling back to a project
// photo), and a closing highlight (group/team photo, falling back to
// another classroom shot). Each slot avoids reusing an image already
// picked for an earlier slot. Returns null for a slot with no reasonable
// match rather than guessing.
//
// Also pre-selects up to 5 more photos (one per remaining taxonomy
// bucket, still excluding whatever the 3 slots above already used) as
// candidates for the general "Photo Gallery" body section — surfaced in
// the admin UI as a pre-checked subset of that multi-select (see
// views/admin/dashboard.ejs's populateMultiImageSelect), never silently
// baked into the deck without the admin seeing/being able to uncheck them.
async function suggestProposalImages({ recipientName } = {}) {
  const images = await getGalleryImages();
  const usedIds = new Set();

  const aboutUs = pickBestGalleryImage(images, IMAGE_TAXONOMY.classroom, recipientName, usedIds);
  if (aboutUs) usedIds.add(aboutUs.id);

  const trackRecord =
    pickBestGalleryImage(images, [...IMAGE_TAXONOMY.competition, ...IMAGE_TAXONOMY.certificate], recipientName, usedIds) ||
    pickBestGalleryImage(images, IMAGE_TAXONOMY.project, recipientName, usedIds);
  if (trackRecord) usedIds.add(trackRecord.id);

  const closingHighlight =
    pickBestGalleryImage(images, IMAGE_TAXONOMY.group, recipientName, usedIds) ||
    pickBestGalleryImage(images, IMAGE_TAXONOMY.classroom, recipientName, usedIds);
  if (closingHighlight) usedIds.add(closingHighlight.id);

  const suggestedGalleryUrls = [];
  Object.keys(IMAGE_TAXONOMY).forEach((bucket) => {
    const pick = pickBestGalleryImage(images, IMAGE_TAXONOMY[bucket], recipientName, usedIds);
    if (pick) {
      usedIds.add(pick.id);
      suggestedGalleryUrls.push(pick.image_url);
    }
  });

  return {
    aboutUs: aboutUs ? aboutUs.image_url : null,
    trackRecord: trackRecord ? trackRecord.image_url : null,
    closingHighlight: closingHighlight ? closingHighlight.image_url : null,
    suggestedGalleryUrls,
  };
}

const VALID_PROPOSAL_AUDIENCES = ["schools", "grants", "investors", "partners"];

// Contact links aren't in company_info (no phone/social columns there) —
// they're literal values already hardcoded in the site footer
// (views/partials/footer.ejs / userFooter.ejs). Mirroring those same real
// values here means a proposal starts pre-filled with what's already
// public on the platform, rather than an empty form the admin has to fill
// from scratch every time — they can still edit/remove any of these.
function getDefaultProposalContacts(companyInfo) {
  return [
    { label: "Email", value: "jaykirchtechhub@gmail.com" },
    { label: "WhatsApp", value: "https://wa.link/wv7jtg" },
    { label: "Instagram", value: "https://instagram.com/jkt_hub" },
  ];
}

const PROCESS_TITLE = {
  schools: "How a Partnership Works",
  partners: "How a Partnership Works",
  investors: "How We'll Work Together",
  grants: "How the Funding Would Be Used",
};

const PROGRAMS_INTRO = {
  schools: "Ways your school can work with us — pick one, or combine them into a full partnership.",
  partners: "Ways we can work together — pick one, or combine them into a full partnership.",
  investors: "What the platform currently offers and where growth is focused.",
  grants: "Programs this funding would directly support.",
};

const CLOSING_HEADLINE = {
  schools: "We'd welcome the opportunity to partner with your school.",
  partners: "We'd welcome the opportunity to explore this partnership.",
  investors: "We'd welcome the opportunity to discuss this further.",
  grants: "We'd welcome the opportunity to discuss this funding opportunity.",
};

async function generateProposalPreview({ audience = "schools", recipientName, focusNotes, triggeredByUserId } = {}) {
  if (!VALID_PROPOSAL_AUDIENCES.includes(audience)) {
    throw new Error(`Unknown proposal audience: ${audience}`);
  }

  const [platformData, companyInfo] = await Promise.all([
    getProposalPlatformData(),
    getCompanyInfo(),
  ]);

  const [draft, images] = await Promise.all([
    platformReportAIService.generateProposalDraft({
      audience,
      recipientName,
      focusNotes,
      platformData: { ...platformData, companyName: companyInfo.company_name },
    }),
    suggestProposalImages({ recipientName }),
  ]);

  return {
    audience,
    recipientName: recipientName || "",
    companyName: companyInfo.company_name || "",
    tagline: draft.tagline || "",
    aboutUs: draft.aboutUs || "",
    trackRecordStats: [
      { label: "Partner Schools", value: String(platformData.totalSchools) },
      { label: "Students Reached", value: String(platformData.totalStudents) },
      { label: "Certificates Issued", value: String(platformData.certificatesIssued) },
    ],
    trackRecordQuote: draft.trackRecordQuote || "",
    // imageUrl on each program/deep-dive is admin-picked after the fact
    // (see views/admin/dashboard.ejs's per-program image pickers) — the AI
    // never suggests a specific photo for a program.
    programs: (draft.programs || []).map((p) => ({ ...p, imageUrl: null })),
    programsIntro: PROGRAMS_INTRO[audience],
    programDeepDives: (draft.programDeepDives || []).map((pd) => ({ ...pd, imageUrl: null })),
    curriculum: { intro: draft.curriculumIntro || "", courses: [], layout: "threePerSlide", introPhoto: null },
    careerPathways: { intro: draft.careerPathwayIntro || "", pathways: [], introPhoto: null },
    partnerSchoolLogos: [],
    certificatesBadges: {
      intro: draft.certificatesBadgesIntro || "",
      certificateImageUrl: companyInfo.certificate_background_url || null,
      badgeImages: [],
      statLine: platformData.certificatesIssued
        ? `${platformData.certificatesIssued} certificate${platformData.certificatesIssued === 1 ? "" : "s"} issued so far`
        : "",
    },
    // { text, photo } — photo is an optional admin-picked slot (falls back
    // to a themed illustration on the HTML/PDF preview when unset; see
    // proposalHtmlRenderer.js).
    competitionsExhibitions: { text: draft.competitionsExhibitions || "", photo: null },
    // items are always real, admin-picked quotes from already-published
    // testimonies/feedback (see getTestimonialPickerAssets) — the AI only
    // drafts the framing intro sentence, never a quote itself.
    testimonials: { intro: draft.testimonialsIntro || "", items: [] },
    benefits: draft.benefits || [],
    processSteps: draft.processSteps || [],
    processTitle: PROCESS_TITLE[audience],
    faq: draft.faq || [],
    investmentTitle: platformReportAIService.INVESTMENT_SECTION_TITLE[audience],
    pricing: {
      amount: audience === "investors" ? "FUNDING SOUGHT" : audience === "grants" ? "REQUESTED AMOUNT" : "PER PUPIL",
      price: "",
      unit: audience === "investors" || audience === "grants" ? "one-time / as agreed" : "per term",
      note2: "",
      includes: [],
      note: "",
    },
    contacts: getDefaultProposalContacts(companyInfo),
    connectPreamble: "",
    closingHeadline: CLOSING_HEADLINE[audience],
    template: deckTheme.DEFAULT_TEMPLATE_KEY,
    images,
  };
}

async function buildProposalDeckFromContent(content, { triggeredByUserId } = {}) {
  const audience = VALID_PROPOSAL_AUDIENCES.includes(content.audience) ? content.audience : "schools";

  try {
    const companyInfo = await getCompanyInfo();
    const buffer = await proposalDeckTemplate.buildDeck(content, companyInfo);

    await logPitchDeckGeneration({ audience: `proposal-${audience}`, triggeredByUserId, status: "success" });

    return {
      buffer,
      filename: `partnership-proposal-${audience}-${(content.recipientName || "draft").replace(/[^\w-]+/g, "_")}.pptx`,
      mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    };
  } catch (err) {
    await logPitchDeckGeneration({ audience: `proposal-${audience}`, triggeredByUserId, status: "error", errorMessage: err.message });
    throw err;
  }
}

// Used both for the admin's on-screen "Preview" (shown directly in an
// iframe — see routes/adminRoutes.js's proposal/preview-html endpoint) and
// as the exact source rendered to PDF below, so the preview is never a
// lie about what the PDF will look like. Never used for the .pptx export
// (that stays pptxgenjs via proposalDeckTemplate.js, a different rendering
// engine — same content/order, not pixel-identical to the HTML/PDF).
async function buildProposalHtmlPreview(content, companyInfo) {
  return proposalHtmlRenderer.buildHtml(content, companyInfo);
}

async function buildProposalPdfFromContent(content, { triggeredByUserId } = {}) {
  const audience = VALID_PROPOSAL_AUDIENCES.includes(content.audience) ? content.audience : "schools";

  try {
    const companyInfo = await getCompanyInfo();
    const html = await buildProposalHtmlPreview(content, companyInfo);
    const buffer = await generatePdf(html);

    await logPitchDeckGeneration({ audience: `proposal-${audience}`, triggeredByUserId, status: "success" });

    return {
      buffer,
      filename: `partnership-proposal-${audience}-${(content.recipientName || "draft").replace(/[^\w-]+/g, "_")}.pdf`,
      mimeType: "application/pdf",
    };
  } catch (err) {
    await logPitchDeckGeneration({ audience: `proposal-${audience}`, triggeredByUserId, status: "error", errorMessage: err.message });
    throw err;
  }
}

module.exports = {
  generatePitchDeck,
  generateProposalPreview,
  buildProposalDeckFromContent,
  buildProposalHtmlPreview,
  buildProposalPdfFromContent,
  getGalleryImages,
  getCurriculumPickerAssets,
  getTestimonialPickerAssets,
};
