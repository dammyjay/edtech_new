// services/pitchDecks/proposalHtmlRenderer.js
//
// Parallel HTML renderer for the same `content` object proposalDeckTemplate.js
// turns into a .pptx. Two reasons this exists as its own file rather than
// reusing that one:
//   1. True pixel-perfect PowerPoint rendering of a .pptx needs a
//      conversion engine (LibreOffice/unoconv) this app can't guarantee is
//      installed on every host it's deployed to.
//   2. Puppeteer (already a dependency — see utils/generatePdf.js) can
//      turn plain HTML into a PDF directly, with no such engine, and that
//      same HTML can be shown live in an admin preview iframe.
// So this file is the single source of truth for BOTH the "Preview" modal
// (views/admin/dashboard.ejs, served as-is) and the PDF export
// (services/pitchDeckGeneratorService.js's buildProposalPdfFromContent,
// which pipes this HTML through utils/generatePdf.js) — whatever the admin
// previews is byte-for-byte what becomes the PDF. It is NOT pixel-identical
// to the .pptx export (a different rendering engine, pptxgenjs, builds
// that one) — same content, order and theme colors, different exact layout
// math. That trade-off is deliberate; see the "Preview method" decision in
// this feature's commit message.
//
// Mirrors proposalDeckTemplate.js's buildDeck() slide sequence and
// conditionals as closely as possible so the two never silently diverge on
// WHICH sections appear — only on how each one is drawn.

const deckTheme = require("./deckTheme");

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function nl2br(str) {
  return escapeHtml(str).replace(/\n/g, "<br>");
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function slide(title, bodyHtml, { cls = "" } = {}) {
  return `
    <section class="slide ${cls}">
      ${title ? `<h2 class="slide-title">${escapeHtml(title)}</h2>` : ""}
      <div class="slide-body">${bodyHtml}</div>
    </section>
  `;
}

function titleSlideHtml(content) {
  const subtitle = content.tagline || `Prepared for ${content.recipientName || "Your School"}`;
  return `
    <section class="slide cover-slide">
      <div class="cover-eyebrow">PARTNERSHIP PROPOSAL</div>
      <h1 class="cover-title">${escapeHtml(subtitle)}</h1>
      <div class="cover-company">${escapeHtml(content.companyName || "")}</div>
    </section>
  `;
}

function tocSlideHtml(items) {
  const list = items
    .map((item, i) => `<li><span class="toc-num">${String(i + 1).padStart(2, "0")}</span>${escapeHtml(item)}</li>`)
    .join("");
  return slide("Agenda", `<ol class="toc-list">${list}</ol>`);
}

function paragraphSlideHtml(title, text, { photo, quote } = {}) {
  const textHtml = quote
    ? `<blockquote class="pull-quote">"${nl2br(quote)}"</blockquote>`
    : `<div class="body-text">${nl2br(text)}</div>`;
  const body = photo
    ? `<div class="split-row"><div class="split-text">${textHtml}</div><div class="split-photo"><img src="${escapeHtml(photo)}" /></div></div>`
    : textHtml;
  return slide(title, body);
}

function statSlideHtml(title, stats) {
  const cells = stats
    .map((s) => `<div class="stat-cell"><div class="stat-value">${escapeHtml(s.value)}</div><div class="stat-label">${escapeHtml(s.label)}</div></div>`)
    .join("");
  return slide(title, `<div class="stat-row">${cells}</div>`);
}

function imageHighlightSlideHtml(title, imageUrl, caption) {
  return slide(
    title,
    `<div class="highlight-photo-wrap"><img src="${escapeHtml(imageUrl)}" />${caption ? `<div class="highlight-caption">${escapeHtml(caption)}</div>` : ""}</div>`
  );
}

function logoWallSlideHtml(title, items) {
  const usable = items.filter(Boolean);
  if (!usable.length) return "";
  return chunk(usable, 8)
    .map((group, i, groups) => {
      const slideTitle = groups.length > 1 ? `${title} (${i + 1}/${groups.length})` : title;
      const tiles = group
        .map((item) => `<div class="logo-tile"><img src="${escapeHtml(item.url)}" />${item.caption ? `<div class="logo-caption">${escapeHtml(item.caption)}</div>` : ""}</div>`)
        .join("");
      return slide(slideTitle, `<div class="logo-grid">${tiles}</div>`);
    })
    .join("");
}

function featureGridSlideHtml(title, items, intro) {
  const cards = items
    .map((item) => `<div class="feature-card"><h4>${escapeHtml(item.title)}</h4><p>${nl2br(item.description)}</p></div>`)
    .join("");
  return slide(title, `${intro ? `<p class="section-intro">${escapeHtml(intro)}</p>` : ""}<div class="feature-grid">${cards}</div>`);
}

function specTableSlideHtml(title, description, specs, features) {
  const specRows = (specs || [])
    .map((s) => `<tr><td class="spec-label">${escapeHtml(s.label)}</td><td>${escapeHtml(s.value)}</td></tr>`)
    .join("");
  const featureItems = (features || []).map((f) => `<li>${escapeHtml(f)}</li>`).join("");
  return slide(
    title,
    `${description ? `<p class="section-intro">${escapeHtml(description)}</p>` : ""}
     <table class="spec-table">${specRows}</table>
     ${featureItems ? `<ul class="feature-list">${featureItems}</ul>` : ""}`
  );
}

function courseCardsSlideHtml(title, intro, courses, { columns = 3 } = {}) {
  const usable = courses.filter(Boolean);
  if (!usable.length) return "";
  const introHtml = intro ? paragraphSlideHtml(title, intro) : "";
  const groups = chunk(usable, columns);
  const slides = groups
    .map((group, i) => {
      const slideTitle = groups.length > 1 ? `${title} (${i + 1}/${groups.length})` : title;
      const cards = group
        .map(
          (c) => `<div class="course-card">
            ${c.thumbnailUrl ? `<img src="${escapeHtml(c.thumbnailUrl)}" />` : ""}
            <h4>${escapeHtml(c.title)}</h4>
            <p>${escapeHtml(c.description)}</p>
          </div>`
        )
        .join("");
      return slide(slideTitle, `<div class="course-grid cols-${columns}">${cards}</div>`);
    })
    .join("");
  return introHtml + slides;
}

function pathwaySlideHtml(pathway) {
  const outcomes = (pathway.expectedOutcomes || []).filter(Boolean);
  const metaRows = [
    pathway.targetAudience ? { label: "Who it's for", value: pathway.targetAudience } : null,
    pathway.durationEstimate ? { label: "Typical duration", value: pathway.durationEstimate } : null,
  ].filter(Boolean);

  const body = `
    <div class="split-row">
      <div class="split-text">
        ${pathway.description ? `<div class="body-text">${escapeHtml(pathway.description)}</div>` : ""}
        ${metaRows.map((m) => `<div class="meta-row"><span class="meta-label">${escapeHtml(m.label).toUpperCase()}</span><span>${escapeHtml(m.value)}</span></div>`).join("")}
        ${outcomes.length ? `<div class="meta-label" style="margin-top:14px;">WHERE THIS CAN LEAD</div><ul class="checklist">${outcomes.map((o) => `<li>${escapeHtml(o)}</li>`).join("")}</ul>` : ""}
      </div>
      ${pathway.thumbnailUrl ? `<div class="split-photo"><img src="${escapeHtml(pathway.thumbnailUrl)}" /></div>` : ""}
    </div>
  `;
  return slide(pathway.title || "Career Pathway", body);
}

function photoGridSlideHtml(title, photos, { columns = 3, rows = 2 } = {}) {
  const usable = photos.filter(Boolean);
  if (!usable.length) return "";
  const perSlide = columns * rows;
  return chunk(usable, perSlide)
    .map((group, i, groups) => {
      const slideTitle = groups.length > 1 ? `${title} (${i + 1}/${groups.length})` : title;
      const tiles = group
        .map((p) => `<div class="photo-tile"><img src="${escapeHtml(p.url)}" />${p.caption ? `<div class="photo-caption">${escapeHtml(p.caption)}</div>` : ""}</div>`)
        .join("");
      return slide(slideTitle, `<div class="photo-grid cols-${columns}">${tiles}</div>`);
    })
    .join("");
}

function processSlideHtml(title, steps) {
  const items = steps
    .map(
      (s, i) => `<div class="process-step">
        <div class="process-num">${String(i + 1).padStart(2, "0")}</div>
        <div><h4>${escapeHtml(s.title)}</h4><p>${escapeHtml(s.description)}</p></div>
      </div>`
    )
    .join("");
  return slide(title, `<div class="process-list">${items}</div>`);
}

function pricingSlideHtml(title, pricing) {
  const includes = (pricing.includes || []).map((i) => `<li>${escapeHtml(i)}</li>`).join("");
  return slide(
    title,
    `<div class="pricing-row">
      <div class="pricing-card">
        <div class="pricing-amount-label">${escapeHtml((pricing.amount || "").toUpperCase())}</div>
        <div class="pricing-price">${escapeHtml(pricing.price || "")}</div>
        <div class="pricing-unit">${escapeHtml(pricing.unit || "")}</div>
        ${pricing.note2 ? `<div class="pricing-note2">${escapeHtml(pricing.note2)}</div>` : ""}
      </div>
      <div class="pricing-includes">
        <div class="meta-label">WHAT'S INCLUDED</div>
        <ul class="checklist">${includes}</ul>
      </div>
    </div>
    ${pricing.note ? `<div class="pricing-banner">${escapeHtml(pricing.note)}</div>` : ""}`
  );
}

function faqSlideHtml(title, faqItems) {
  return chunk(faqItems, 4)
    .map((group, i, groups) => {
      const slideTitle = groups.length > 1 ? `${title} (${i + 1}/${groups.length})` : title;
      const items = group
        .map((f) => `<div class="faq-item"><h4>${escapeHtml(f.question)}</h4><p>${escapeHtml(f.answer)}</p></div>`)
        .join("");
      return slide(slideTitle, `<div class="faq-list">${items}</div>`);
    })
    .join("");
}

function contactSlideHtml({ preamble, contacts, headline, cta }) {
  const items = (contacts || [])
    .map((c) => `<div class="contact-card"><div class="meta-label">${escapeHtml((c.label || "").toUpperCase())}</div><div class="contact-value">${escapeHtml(c.value)}</div></div>`)
    .join("");
  return `
    <section class="slide closing-slide">
      <h2 class="slide-title">Let's Connect</h2>
      <div class="slide-body">
        ${preamble ? `<p class="section-intro">${escapeHtml(preamble)}</p>` : ""}
        <div class="contact-grid">${items}</div>
        <div class="closing-band">
          <div class="closing-headline">${escapeHtml(headline)}</div>
          <div class="closing-cta">${escapeHtml(cta)}</div>
        </div>
      </div>
    </section>
  `;
}

function cssForTheme(t) {
  return `
    @page { size: 13.333in 7.5in; margin: 0; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: "${t.bodyFont}", Calibri, Arial, sans-serif; color: #${t.ink}; background: #${t.bg}; }
    .slide {
      width: 13.333in; height: 7.5in; page-break-after: always;
      padding: 0.55in 0.65in; position: relative; overflow: hidden;
      display: flex; flex-direction: column; background: #${t.bg}; color: #${t.ink};
    }
    .slide:last-of-type { page-break-after: auto; }
    .slide-title {
      font-family: "${t.displayFont}", Georgia, serif; color: #${t.accent};
      font-size: 26px; margin: 0 0 16px; padding-bottom: 10px; border-bottom: 2px solid #${t.line};
      flex-shrink: 0;
    }
    .slide-body { flex: 1 1 auto; overflow: hidden; }
    .body-text { font-size: 15px; line-height: 1.6; white-space: pre-wrap; }
    .section-intro { font-size: 14px; font-style: italic; color: #${t.muted}; margin: 0 0 14px; }
    .pull-quote { font-size: 20px; font-style: italic; font-weight: 600; color: #${t.accent}; line-height: 1.5; }

    .cover-slide {
      background: #${t.ink}; color: #${t.white}; justify-content: center; align-items: flex-start; padding: 1in 0.9in;
    }
    .cover-eyebrow { color: #${t.accentLight}; font-size: 13px; letter-spacing: 2px; margin-bottom: 20px; }
    .cover-title { font-family: "${t.displayFont}", Georgia, serif; font-size: 44px; font-weight: 800; margin: 0 0 24px; line-height: 1.25; }
    .cover-company { font-size: 15px; color: #${t.accentLight}; }

    .toc-list { list-style: none; margin: 0; padding: 0; columns: 2; column-gap: 40px; font-size: 16px; }
    .toc-list li { display: flex; align-items: baseline; gap: 10px; padding: 8px 0; border-bottom: 1px solid #${t.line}; }
    .toc-num { color: #${t.accent}; font-weight: 700; font-family: "${t.displayFont}", Georgia, serif; }

    .split-row { display: flex; gap: 28px; height: 100%; }
    .split-text { flex: 1 1 55%; }
    .split-photo { flex: 1 1 45%; }
    .split-photo img { width: 100%; height: 100%; object-fit: cover; border-radius: 10px; }

    .stat-row { display: flex; gap: 20px; margin-top: 30px; }
    .stat-cell { flex: 1; text-align: center; background: #${t.panel}; border: 1px solid #${t.line}; border-radius: 10px; padding: 24px 10px; }
    .stat-value { font-family: "${t.displayFont}", Georgia, serif; font-size: 34px; font-weight: 800; color: #${t.accent}; }
    .stat-label { font-size: 12px; color: #${t.muted}; letter-spacing: 1px; margin-top: 8px; text-transform: uppercase; }

    .highlight-photo-wrap { height: 100%; position: relative; border-radius: 12px; overflow: hidden; }
    .highlight-photo-wrap img { width: 100%; height: 100%; object-fit: cover; }
    .highlight-caption { position: absolute; bottom: 0; left: 0; right: 0; background: rgba(0,0,0,0.6); color: #fff; padding: 10px 16px; font-size: 13px; font-style: italic; }

    .logo-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 20px; }
    .logo-tile { background: #${t.panel}; border: 1px solid #${t.line}; border-radius: 10px; padding: 14px; text-align: center; height: 140px; display:flex; flex-direction:column; justify-content:center; }
    .logo-tile img { max-width: 100%; max-height: 80px; object-fit: contain; margin: 0 auto; }
    .logo-caption { font-size: 11px; color: #${t.muted}; margin-top: 8px; }

    .feature-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 16px; }
    .feature-card { background: #${t.panel}; border: 1px solid #${t.line}; border-radius: 10px; padding: 16px; }
    .feature-card h4 { margin: 0 0 6px; font-family: "${t.displayFont}", Georgia, serif; color: #${t.ink}; font-size: 15px; }
    .feature-card p { margin: 0; font-size: 12.5px; color: #${t.muted}; line-height: 1.5; }

    .spec-table { width: 100%; border-collapse: collapse; margin-bottom: 16px; }
    .spec-table td { padding: 10px 8px; border-bottom: 1px solid #${t.line}; font-size: 13px; }
    .spec-label { color: #${t.accent}; font-weight: 700; width: 220px; text-transform: uppercase; font-size: 11px; }
    .feature-list { margin: 0; padding-left: 20px; font-size: 13px; line-height: 1.7; }

    .course-grid { display: grid; gap: 16px; }
    .course-grid.cols-2 { grid-template-columns: repeat(2, 1fr); }
    .course-grid.cols-3 { grid-template-columns: repeat(3, 1fr); }
    .course-card { background: #${t.panel}; border: 1px solid #${t.line}; border-radius: 10px; overflow: hidden; display: flex; flex-direction: column; }
    .course-card img { width: 100%; height: 110px; object-fit: cover; }
    .course-card h4 { margin: 10px 12px 4px; font-size: 14px; font-family: "${t.displayFont}", Georgia, serif; }
    .course-card p { margin: 0 12px 12px; font-size: 11px; color: #${t.muted}; line-height: 1.5; }

    .meta-row { display: flex; gap: 10px; margin-top: 10px; font-size: 13px; }
    .meta-label { color: #${t.accent}; font-weight: 700; font-size: 11px; letter-spacing: 0.5px; }
    .checklist { list-style: none; margin: 8px 0 0; padding: 0; font-size: 13px; line-height: 1.8; }
    .checklist li::before { content: "✓ "; color: #2E7D4F; font-weight: 700; }

    .photo-grid { display: grid; gap: 14px; }
    .photo-grid.cols-3 { grid-template-columns: repeat(3, 1fr); }
    .photo-tile { position: relative; border-radius: 8px; overflow: hidden; height: 190px; }
    .photo-tile img { width: 100%; height: 100%; object-fit: cover; }
    .photo-caption { position: absolute; bottom: 0; left: 0; right: 0; background: rgba(0,0,0,0.55); color: #fff; font-size: 10.5px; padding: 4px 8px; }

    .process-list { display: flex; flex-direction: column; gap: 14px; margin-top: 10px; }
    .process-step { display: flex; align-items: flex-start; gap: 16px; }
    .process-num { background: #${t.accent}; color: #${t.white}; font-weight: 800; border-radius: 50%; width: 36px; height: 36px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; font-family: "${t.displayFont}", Georgia, serif; }
    .process-step h4 { margin: 0 0 4px; font-size: 14px; }
    .process-step p { margin: 0; font-size: 12.5px; color: #${t.muted}; }

    .pricing-row { display: flex; gap: 24px; margin-top: 10px; }
    .pricing-card { flex: 0 0 300px; background: #${t.ink}; color: #${t.white}; border-radius: 12px; padding: 24px; text-align: center; }
    .pricing-amount-label { font-size: 11px; letter-spacing: 1px; color: #${t.accentLight}; }
    .pricing-price { font-family: "${t.displayFont}", Georgia, serif; font-size: 34px; font-weight: 800; margin: 10px 0; color: #${t.accentLight}; }
    .pricing-unit { font-size: 12px; }
    .pricing-note2 { font-size: 10px; margin-top: 10px; color: #${t.accentLight}; }
    .pricing-includes { flex: 1; }
    .pricing-banner { margin-top: 18px; font-size: 12px; font-style: italic; background: #${t.panel}; border: 1px solid #${t.line}; border-radius: 8px; padding: 10px 14px; }

    .faq-list { display: grid; grid-template-columns: repeat(2, 1fr); gap: 16px; }
    .faq-item h4 { margin: 0 0 4px; font-size: 13.5px; color: #${t.accent}; }
    .faq-item p { margin: 0; font-size: 12px; color: #${t.ink}; line-height: 1.5; }

    .closing-slide { background: #${t.ink}; color: #${t.white}; }
    .closing-slide .slide-title { color: #${t.white}; border-bottom-color: rgba(255,255,255,0.2); }
    .contact-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-top: 16px; }
    .contact-card { background: rgba(255,255,255,0.06); border-radius: 10px; padding: 14px; }
    .contact-value { font-size: 14px; font-weight: 700; margin-top: 4px; }
    .closing-band { margin-top: 40px; text-align: center; }
    .closing-headline { font-size: 20px; font-weight: 700; }
    .closing-cta { font-size: 13px; color: #${t.accentLight}; margin-top: 8px; }
  `;
}

// Mirrors proposalDeckTemplate.js's buildDeck() section-by-section —
// same conditionals, same order — just emitting HTML instead of pptxgenjs
// calls. Keep the two in sync if a section's presence/absence logic
// changes in one.
async function buildHtml(content, companyInfo) {
  const theme = deckTheme.resolveTheme(content.template);

  const images = content.images || {};
  const galleryPhotos = (content.galleryPhotos || []).map((p) => ({ url: p.url, caption: p.caption || "" }));
  const appendixPhotos = (content.appendixPhotos || []).map((p) => ({ url: p.url, caption: p.caption || "" }));
  const curriculum = content.curriculum || {};
  const careerPathways = content.careerPathways || {};
  const partnerSchoolLogos = (content.partnerSchoolLogos || []).map((l) => ({ url: l.logoUrl, caption: l.name || "" }));
  const certificatesBadges = content.certificatesBadges || {};
  const badgeImages = (certificatesBadges.badgeImages || []).map((b) => ({ url: b.url, caption: b.label || "" }));

  const resolvedCourses = (curriculum.courses || []).map((c) => ({
    title: c.title || "",
    description: deckTheme.stripHtmlToText(c.description),
    thumbnailUrl: c.thumbnailUrl || null,
  }));
  const resolvedPathways = (careerPathways.pathways || []).map((p) => ({
    title: p.title || "",
    description: deckTheme.stripHtmlToText(p.description),
    targetAudience: deckTheme.stripHtmlToText(p.targetAudience),
    durationEstimate: p.durationEstimate || "",
    expectedOutcomes: deckTheme.stripHtmlToLines(p.expectedOutcomes),
    thumbnailUrl: p.thumbnailUrl || null,
  }));

  const investmentTitle = content.investmentTitle || "Investment";
  const processTitle = content.processTitle || "How a Partnership Works";
  const hasAppendix = appendixPhotos.length > 0;
  const hasPartnerLogos = partnerSchoolLogos.length > 0;
  const hasCurriculum = resolvedCourses.length > 0;
  const hasCareerPathways = resolvedPathways.length > 0;
  const hasCompetitions = !!content.competitionsExhibitions;
  const hasCertificatesBadges = !!certificatesBadges.certificateImageUrl || badgeImages.length > 0;
  const hasPricing = !!content.pricing;

  let body = "";
  body += titleSlideHtml(content);
  body += tocSlideHtml([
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
    "Let's Connect",
    ...(hasAppendix ? ["Appendix — Photo Evidence"] : []),
  ]);

  body += paragraphSlideHtml("About Us", content.aboutUs || "", { photo: images.aboutUs });

  if ((content.trackRecordStats || []).length) {
    body += statSlideHtml("Our Track Record", content.trackRecordStats);
  }
  if (content.trackRecordQuote) {
    body += paragraphSlideHtml("Our Track Record", content.trackRecordQuote, { quote: content.trackRecordQuote });
  }
  if (images.trackRecord) {
    body += imageHighlightSlideHtml("Our Track Record", images.trackRecord, "");
  }

  if (hasPartnerLogos) {
    body += logoWallSlideHtml("Schools We Partner With", partnerSchoolLogos);
  }

  if ((content.programs || []).length) {
    body += featureGridSlideHtml("Our Programs", content.programs, content.programsIntro || "");
  }

  (content.programDeepDives || []).forEach((program) => {
    body += specTableSlideHtml(program.title, program.description, program.specs || [], program.features || []);
  });

  if (hasCurriculum) {
    const curriculumColumns = curriculum.layout === "twoPerSlide" ? 2 : 3;
    body += courseCardsSlideHtml("The Curriculum", curriculum.intro || "", resolvedCourses, { columns: curriculumColumns });
  }

  if (hasCareerPathways) {
    if (careerPathways.intro) body += paragraphSlideHtml("Career Pathways", careerPathways.intro);
    resolvedPathways.forEach((p) => { body += pathwaySlideHtml(p); });
  }

  if (hasCertificatesBadges) {
    if (certificatesBadges.intro) {
      body += paragraphSlideHtml("Certificates & Badges", certificatesBadges.intro);
    }
    if (certificatesBadges.certificateImageUrl) {
      body += imageHighlightSlideHtml("Certificates We Award", certificatesBadges.certificateImageUrl, certificatesBadges.statLine || "");
    }
    if (badgeImages.length) {
      body += logoWallSlideHtml("Badges Students Can Earn", badgeImages);
    }
  }

  if (content.competitionsExhibitions) {
    body += paragraphSlideHtml("Competitions & Exhibitions", content.competitionsExhibitions);
  }

  if ((content.benefits || []).length) {
    body += featureGridSlideHtml("Why It Matters", content.benefits);
  }

  if (galleryPhotos.length) {
    body += photoGridSlideHtml("Photo Gallery", galleryPhotos, { columns: 3, rows: 2 });
  }

  if ((content.processSteps || []).length) {
    body += processSlideHtml(processTitle, content.processSteps);
  }

  if (hasPricing) {
    body += pricingSlideHtml(investmentTitle, content.pricing);
  }

  if ((content.faq || []).length) {
    body += faqSlideHtml("Frequently Asked Questions", content.faq);
  }

  if (images.closingHighlight) {
    body += imageHighlightSlideHtml("Join Our Learning Community", images.closingHighlight, "");
  }

  body += contactSlideHtml({
    preamble: content.connectPreamble || "",
    contacts: content.contacts || [],
    headline: content.closingHeadline || "We'd welcome the opportunity to work with you.",
    cta: `With appreciation, ${content.companyName || companyInfo.company_name || ""}`,
  });

  if (hasAppendix) {
    const layout = content.appendixLayout === "twoPerSlide" ? { columns: 2, rows: 1 } : { columns: 3, rows: 2 };
    body += photoGridSlideHtml("Appendix — Photo Evidence", appendixPhotos, layout);
  }

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<title>Partnership Proposal${content.recipientName ? ` — ${escapeHtml(content.recipientName)}` : ""}</title>
<style>${cssForTheme(theme)}</style>
</head>
<body>
${body}
</body>
</html>`;
}

module.exports = { buildHtml };
