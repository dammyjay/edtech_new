// services/pitchDecks/proposalDeckTemplate.js
//
// Partnership proposal deck — structurally modeled on a real reference
// proposal the admin shared (cover -> agenda -> about -> track record ->
// programs -> deep dives -> curriculum -> benefits -> how-it-works ->
// pricing -> FAQ -> contact -> [optional appendix]). Unlike the 4
// fixed-audience decks (schools/grants/investors/partners), this one is
// built from a `content` object that started as an AI draft but may have
// been reviewed and edited by an admin in the preview step before this
// ever runs — see services/pitchDeckGeneratorService.js. This file does
// no AI calls and makes no database calls; it just renders whatever
// content it's given.

const theme = require("./deckTheme");

// content: { recipientName, tagline, aboutUs, trackRecordStats, trackRecordQuote,
//   programs, programDeepDives, benefits, processSteps, pricing, faq, contacts,
//   images: { aboutUs, trackRecord, closingHighlight } (single-photo slots, URLs or null),
//   galleryPhotos: [{ url, caption }] (optional "Photo Gallery" grid section in the body),
//   appendixPhotos: [{ url, caption }] (optional evidence appendix at the end),
//   appendixLayout: 'grid' | 'twoPerSlide' (default 'grid'),
//   partnerSchoolLogos: [{ name, logoUrl }] (optional "Schools We Partner
//     With" logo wall, real schools.logo_url rows the admin picks),
//   certificatesBadges: { intro (optional AI-drafted paragraph),
//     certificateImageUrl (the real company_info.certificate_background_url,
//     not any specific student's issued certificate), badgeImages: [{ url,
//     label }] (real modules.badge_image designs the admin picks — never a
//     specific student's earned badge), statLine (e.g. "N certificates
//     issued so far") } — whole section omitted if there's no certificate
//     image and no badge images,
//   competitionsExhibitions: { text (optional AI-drafted paragraph, cleared
//     = section omitted), photo (optional, a gallery photo URL the admin
//     picks for this section) },
//   testimonials: { intro (optional AI-drafted framing sentence), items:
//     [{ key, quote, author, role, rating }] } — items are always REAL
//     quotes the admin selects (see getTestimonialPickerAssets in
//     pitchDeckGeneratorService.js), from already-published testimonies/
//     feedback (real name/role/rating) or the in-app student feedback
//     survey's free-text answers (always anonymized — author is always
//     "A Student", no real name, since those were collected for internal
//     quality review, not external publication); the AI never drafts a
//     quote itself. Section omitted entirely when items has no entry with
//     a quote.
//   pricing: optional — omitted (null/undefined) entirely skips the
//     Investment/pricing slide and its Agenda entry, for a proposal that
//     isn't ready to talk numbers yet,
//   programs: [{ title, description, imageUrl }] (imageUrl optional,
//     admin-picked — shown on the HTML/PDF preview's cards; the .pptx
//     export currently renders these cards text-only, see
//     addFeatureGridSlide in deckTheme.js),
//   programDeepDives: [{ title, description, specs, features, imageUrl }]
//     (imageUrl optional, admin-picked per deep-dive page),
//   curriculum: { intro (AI-drafted framing paragraph), introPhoto
//     (optional, admin-picked), courses: [{ title, description,
//     thumbnailUrl }], layout: 'threePerSlide' | 'twoPerSlide' (default
//     'threePerSlide') } (real courses.* rows the admin picks — not
//     AI-invented steps),
//   careerPathways: { intro (AI-drafted "why a real career path matters"
//     paragraph), introPhoto (optional, admin-picked), pathways: [{ title,
//     description, targetAudience, durationEstimate, expectedOutcomes
//     (newline-separated string), thumbnailUrl }] } (real career_pathways
//     rows the admin picks),
//   template: one of theme.TEMPLATE_OPTIONS' keys (default 'heritageGold') —
//     selects the deck's whole visual identity (colors + slide composition),
//     see deckTheme.js's THEMES }
// companyInfo: { company_name, logo_url }
// Every photo/logo/course/pathway slot may be empty (nothing picked) —
// that whole section is simply omitted rather than leaving a broken slide.
// Note: proposalHtmlRenderer.js (the HTML/PDF preview/export) additionally
// falls back to a bundled themed illustration wherever one of these photo
// slots is empty, so its sparser sections never render as bare text on an
// otherwise-empty page. That fallback is HTML/PDF-only — deliberate, see
// this feature's commit message — so this file's output has no equivalent
// for an unset curriculum/pathway/competitions photo slot; it simply omits
// the image column, same as before.
async function buildDeck(content, companyInfo) {
  const pptx = theme.newDeck(companyInfo, content.template);

  // Every photo used anywhere in the deck gets resolved (real dimensions
  // fetched, Cloudinary-optimized) exactly once up front, in parallel —
  // this is what actually fixes cover-crop-vs-stretch (see deckTheme.js's
  // resolvePhoto/addCoverImage) and avoids re-fetching the same image
  // twice if it's reused across slots.
  const images = content.images || {};
  const galleryPhotos = content.galleryPhotos || [];
  const appendixPhotos = content.appendixPhotos || [];
  const curriculum = content.curriculum || {};
  const careerPathways = content.careerPathways || {};
  const partnerSchoolLogos = content.partnerSchoolLogos || [];
  const certificatesBadges = content.certificatesBadges || {};

  const competitionsExhibitions = content.competitionsExhibitions || {};
  const programDeepDives = content.programDeepDives || [];
  const testimonials = content.testimonials || {};

  const [
    aboutUsPhoto, trackRecordPhoto, closingPhoto,
    resolvedGalleryPhotos, resolvedAppendixPhotos,
    resolvedCourses, resolvedPathways, resolvedPartnerLogos,
    resolvedCertificateImage, resolvedBadgeImages,
    curriculumIntroPhoto, careerPathwaysIntroPhoto, competitionsPhoto,
    resolvedDeepDivePhotos,
  ] = await Promise.all([
    theme.resolvePhoto(images.aboutUs),
    theme.resolvePhoto(images.trackRecord),
    theme.resolvePhoto(images.closingHighlight),
    Promise.all(galleryPhotos.map(async (p) => {
      const resolved = await theme.resolvePhoto(p.url);
      return resolved ? { ...resolved, caption: p.caption || "" } : null;
    })),
    Promise.all(appendixPhotos.map(async (p) => {
      const resolved = await theme.resolvePhoto(p.url);
      return resolved ? { ...resolved, caption: p.caption || "" } : null;
    })),
    // course.description / pathway.description / .targetAudience /
    // .expectedOutcomes are authored via CKEditor in the admin UI and
    // stored as HTML, not plain text — stripHtmlToText/Lines convert them
    // to what pptxgenjs's text options actually expect (see deckTheme.js).
    Promise.all((curriculum.courses || []).map(async (c) => ({
      title: c.title || "",
      description: theme.stripHtmlToText(c.description),
      thumbnail: await theme.resolvePhoto(c.thumbnailUrl),
    }))),
    Promise.all((careerPathways.pathways || []).map(async (p) => ({
      title: p.title || "",
      description: theme.stripHtmlToText(p.description),
      targetAudience: theme.stripHtmlToText(p.targetAudience),
      durationEstimate: p.durationEstimate || "",
      expectedOutcomes: theme.stripHtmlToLines(p.expectedOutcomes),
      thumbnail: await theme.resolvePhoto(p.thumbnailUrl),
    }))),
    Promise.all(partnerSchoolLogos.map(async (l) => {
      const resolved = await theme.resolveLogo(l.logoUrl);
      return resolved ? { ...resolved, caption: l.name || "" } : null;
    })),
    theme.resolvePhoto(certificatesBadges.certificateImageUrl),
    Promise.all((certificatesBadges.badgeImages || []).map(async (b) => {
      const resolved = await theme.resolveLogo(b.url);
      return resolved ? { ...resolved, caption: b.label || "" } : null;
    })),
    theme.resolvePhoto(curriculum.introPhoto),
    theme.resolvePhoto(careerPathways.introPhoto),
    theme.resolvePhoto(competitionsExhibitions.photo),
    Promise.all(programDeepDives.map((pd) => theme.resolvePhoto(pd.imageUrl))),
  ]);

  theme.addTitleSlide(pptx, {
    title: "Partnership Proposal",
    subtitle: content.tagline || `Prepared for ${content.recipientName || "Your School"}`,
  });

  const investmentTitle = content.investmentTitle || "Investment";
  const processTitle = content.processTitle || "How a Partnership Works";
  const hasAppendix = resolvedAppendixPhotos.filter(Boolean).length > 0;
  const hasPartnerLogos = resolvedPartnerLogos.filter(Boolean).length > 0;
  const hasCurriculum = resolvedCourses.length > 0;
  const hasCareerPathways = resolvedPathways.length > 0;
  const hasCompetitions = !!competitionsExhibitions.text;
  const hasCertificatesBadges = !!resolvedCertificateImage || resolvedBadgeImages.filter(Boolean).length > 0;
  // Pricing is opt-in — the admin can leave it out entirely (e.g. a grant
  // or partner conversation that isn't ready to talk numbers yet) instead
  // of always needing a placeholder price.
  const hasPricing = !!content.pricing;
  const hasTestimonials = (testimonials.items || []).some((i) => i && i.quote);

  theme.addTocSlide(pptx, "Agenda", [
    "About Us",
    "Our Track Record",
    ...(hasPartnerLogos ? ["Schools We Partner With"] : []),
    "Our Programs",
    "Program Deep Dive",
    ...(hasCurriculum ? ["The Curriculum"] : []),
    ...(hasCareerPathways ? ["Career Pathways"] : []),
    ...(hasCertificatesBadges ? ["Certificates & Badges"] : []),
    ...(hasCompetitions ? ["Competitions & Exhibitions"] : []),
    "Why It Matters",
    processTitle,
    ...(hasPricing ? [investmentTitle] : []),
    "Frequently Asked Questions",
    ...(hasTestimonials ? ["What People Are Saying"] : []),
    "Let's Connect",
    ...(hasAppendix ? ["Appendix — Photo Evidence"] : []),
  ]);

  theme.addParagraphSlide(pptx, "About Us", content.aboutUs || "", {
    quote: null,
    photo: aboutUsPhoto,
  });

  if ((content.trackRecordStats || []).length || content.trackRecordQuote || trackRecordPhoto) {
    theme.addTrackRecordSlide(pptx, "Our Track Record", content.trackRecordStats || [], content.trackRecordQuote || "", trackRecordPhoto);
  }

  if (hasPartnerLogos) {
    theme.addLogoWallSlide(pptx, "Schools We Partner With", resolvedPartnerLogos);
  }

  if ((content.programs || []).length) {
    theme.addFeatureGridSlide(pptx, "Our Programs", content.programs, content.programsIntro || "");
  }

  programDeepDives.forEach((program, i) => {
    theme.addSpecTableSlide(pptx, program.title, program.description, program.specs || [], program.features || [], resolvedDeepDivePhotos[i]);
  });

  if (hasCurriculum) {
    const curriculumColumns = curriculum.layout === "twoPerSlide" ? 2 : 3;
    if (curriculum.intro) {
      theme.addParagraphSlide(pptx, "The Curriculum", curriculum.intro, { quote: null, photo: curriculumIntroPhoto });
    }
    theme.addCourseCardSlides(pptx, "The Curriculum", "", resolvedCourses, { columns: curriculumColumns });
  }

  if (hasCareerPathways) {
    if (careerPathways.intro) {
      theme.addParagraphSlide(pptx, "Career Pathways", careerPathways.intro, { quote: null, photo: careerPathwaysIntroPhoto });
    }
    theme.addPathwaySlides(pptx, "Career Pathways", "", resolvedPathways);
  }

  if (hasCertificatesBadges) {
    if (certificatesBadges.intro) {
      theme.addParagraphSlide(pptx, "Certificates & Badges", certificatesBadges.intro, { quote: null, photo: resolvedCertificateImage });
    }
    if (resolvedCertificateImage) {
      theme.addImageHighlightSlide(pptx, "Certificates We Award", resolvedCertificateImage, certificatesBadges.statLine || "");
    }
    if (resolvedBadgeImages.filter(Boolean).length) {
      theme.addLogoWallSlide(pptx, "Badges Students Can Earn", resolvedBadgeImages, { columns: 4, rows: 2 });
    }
  }

  if (hasCompetitions) {
    theme.addParagraphSlide(pptx, "Competitions & Exhibitions", competitionsExhibitions.text, { quote: null, photo: competitionsPhoto });
  }

  if ((content.benefits || []).length) {
    theme.addFeatureGridSlide(pptx, "Why It Matters", content.benefits);
  }

  // A general "Photo Gallery" section in the body — distinct from the
  // Appendix below: this is a handful of representative photos woven into
  // the narrative flow, while the appendix is meant to be exhaustive
  // evidence at the end.
  if (resolvedGalleryPhotos.filter(Boolean).length) {
    theme.addPhotoGridSlides(pptx, "Photo Gallery", resolvedGalleryPhotos, { columns: 3, rows: 2 });
  }

  if ((content.processSteps || []).length) {
    theme.addProcessSlide(pptx, processTitle, content.processSteps);
  }

  if (content.pricing) {
    theme.addPricingSlide(pptx, investmentTitle, content.pricing);
  }

  if ((content.faq || []).length) {
    theme.addFaqSlides(pptx, "Frequently Asked Questions", content.faq);
  }

  if (hasTestimonials) {
    theme.addTestimonialsSlides(pptx, "What People Are Saying", testimonials.intro || "", testimonials.items);
  }

  if (closingPhoto) {
    theme.addImageHighlightSlide(pptx, "Join Our Learning Community", closingPhoto, "");
  }

  theme.addContactSlide(pptx, {
    preamble: content.connectPreamble || "",
    contacts: content.contacts || [],
    headline: content.closingHeadline || "We'd welcome the opportunity to work with you.",
    cta: `With appreciation, ${content.companyName || companyInfo.company_name || ""}`,
  });

  if (hasAppendix) {
    const layout = content.appendixLayout === "twoPerSlide" ? { columns: 2, rows: 1 } : { columns: 3, rows: 2 };
    theme.addPhotoGridSlides(pptx, "Appendix — Photo Evidence", resolvedAppendixPhotos, layout);
  }

  return pptx.write({ outputType: "nodebuffer" });
}

module.exports = { buildDeck };
