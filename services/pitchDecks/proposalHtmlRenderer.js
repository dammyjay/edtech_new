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
// WHICH sections appear — only on how each one is drawn. One deliberate,
// documented exception: the bundled illustration fallback (see
// illustrationSvg() below) only exists on this HTML/PDF path — the .pptx
// export simply omits a slot's visual when no real photo is picked, same
// as before. That's a rendering-detail difference (the "not pixel
// identical" trade-off already established above), not a content/order
// one — no slide is added or removed by it.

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

// Draws one isometric "cube" (3 parallelogram faces: top/left/right) at
// top-point (cx, cy) — the standard 30° isometric construction used
// throughout the illustrations below, which is what actually sells the
// "3D" read (vs. the old flat rotated-square approach): a lighter top
// face catching the light, a mid-tone left face, a darker right face.
function isoBlock(cx, cy, dx, h, topColor, leftColor, rightColor, opacity = 1) {
  const dy = dx * 0.577;
  const top = `${cx},${cy} ${cx + dx},${cy + dy} ${cx},${cy + 2 * dy} ${cx - dx},${cy + dy}`;
  const left = `${cx - dx},${cy + dy} ${cx},${cy + 2 * dy} ${cx},${cy + 2 * dy + h} ${cx - dx},${cy + dy + h}`;
  const right = `${cx},${cy + 2 * dy} ${cx + dx},${cy + dy} ${cx + dx},${cy + dy + h} ${cx},${cy + 2 * dy + h}`;
  return `
    <g opacity="${opacity}">
      <polygon points="${left}" fill="${leftColor}"/>
      <polygon points="${right}" fill="${rightColor}"/>
      <polygon points="${top}" fill="${topColor}"/>
    </g>
  `;
}

function softShadow(cx, cy, rx, ry, ink, id) {
  return `
    <defs><filter id="${id}" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="9"/></filter></defs>
    <ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${ink}" opacity="0.14" filter="url(#${id})"/>
  `;
}

// A small bundled set of clean, professional isometric "flat 3D"
// illustration fillers (not real photos; originally hand-built, taking
// only the general style popular in modern pitch decks as inspiration —
// no copied asset) used whenever a section has a visual slot but no real
// photo was picked — recolored per-theme so they never clash with real
// brand colors. Picking by `seed % 3` just varies which of the 3 shows up
// across a given deck's several empty slots, so they don't all look
// identical if more than one section goes without a real photo.
function illustrationSvg(t, seed = 0) {
  const a = `#${t.accent}`;
  const a2 = `#${t.accent2 || t.accent}`;
  const a3 = `#${t.accent3 || t.accent2 || t.accent}`;
  const ink = `#${t.ink}`;
  const variant = Math.abs(seed) % 3;
  const uid = `ill${Math.abs(seed)}`;

  if (variant === 0) {
    // Isometric stacked learning blocks — evokes building/coding blocks,
    // with a floating accent cube and soft sparkle dots for polish.
    return `
      <svg viewBox="0 0 400 400" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:100%;">
        <defs>
          <radialGradient id="bg-${uid}" cx="50%" cy="45%" r="60%">
            <stop offset="0%" stop-color="${a2}" stop-opacity="0.16"/>
            <stop offset="100%" stop-color="${a2}" stop-opacity="0"/>
          </radialGradient>
        </defs>
        <circle cx="200" cy="200" r="190" fill="url(#bg-${uid})"/>
        ${softShadow(200, 330, 110, 20, ink, `sh-${uid}`)}
        ${isoBlock(130, 230, 55, 70, a2, a, a3)}
        ${isoBlock(235, 190, 48, 60, lighten(a2), a2, a)}
        ${isoBlock(170, 110, 34, 44, "#FFFFFF", a2, a)}
        <circle cx="330" cy="150" r="9" fill="${a3}" opacity="0.8"/>
        <circle cx="70" cy="150" r="6" fill="${a2}" opacity="0.6"/>
        <circle cx="320" cy="280" r="5" fill="${a}" opacity="0.55"/>
      </svg>
    `;
  }

  if (variant === 1) {
    // Isometric ascending platforms with a pennant on top — evokes
    // progress / a career pathway heading somewhere, not just a line
    // chart. A dashed motion arc adds a sense of direction.
    return `
      <svg viewBox="0 0 400 400" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:100%;">
        <defs>
          <radialGradient id="bg-${uid}" cx="55%" cy="40%" r="65%">
            <stop offset="0%" stop-color="${a}" stop-opacity="0.14"/>
            <stop offset="100%" stop-color="${a}" stop-opacity="0"/>
          </radialGradient>
        </defs>
        <circle cx="210" cy="200" r="195" fill="url(#bg-${uid})"/>
        <path d="M95 250 Q 170 190 230 150 Q 270 125 305 95" fill="none" stroke="${a3}" stroke-width="3" stroke-dasharray="2 10" stroke-linecap="round" opacity="0.55"/>
        ${softShadow(195, 345, 130, 18, ink, `sh-${uid}`)}
        ${isoBlock(110, 280, 58, 36, lighten(a), a, a3, 0.95)}
        ${isoBlock(205, 230, 58, 58, lighten(a2), a2, a, 0.97)}
        ${isoBlock(300, 165, 58, 86, "#FFFFFF", a2, a)}
        <g transform="translate(300 70)">
          <rect x="-3" y="0" width="6" height="46" fill="${a3}"/>
          <path d="M0 2 L34 14 L0 26 Z" fill="${a3}"/>
        </g>
        <circle cx="60" cy="130" r="7" fill="${a2}" opacity="0.6"/>
        <circle cx="340" cy="230" r="5" fill="${a3}" opacity="0.5"/>
      </svg>
    `;
  }

  // Isometric achievement medallion with ribbon + laurel — evokes
  // certificates/competitions without implying any specific student's
  // real earned badge.
  return `
    <svg viewBox="0 0 400 400" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:100%;">
      <defs>
        <radialGradient id="bg-${uid}" cx="50%" cy="42%" r="62%">
          <stop offset="0%" stop-color="${a2}" stop-opacity="0.15"/>
          <stop offset="100%" stop-color="${a2}" stop-opacity="0"/>
        </radialGradient>
        <linearGradient id="medal-${uid}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${lighten(a2)}"/>
          <stop offset="100%" stop-color="${a2}"/>
        </linearGradient>
      </defs>
      <circle cx="200" cy="210" r="190" fill="url(#bg-${uid})"/>
      ${softShadow(200, 330, 100, 18, ink, `sh-${uid}`)}
      <path d="M150 195 L118 320 L168 298 L198 338 L228 298 L278 320 L246 195 Z" fill="${a3}" opacity="0.88"/>
      <path d="M90 170 Q 60 200 85 240" fill="none" stroke="${a}" stroke-width="10" stroke-linecap="round" opacity="0.7"/>
      <path d="M310 170 Q 340 200 315 240" fill="none" stroke="${a}" stroke-width="10" stroke-linecap="round" opacity="0.7"/>
      <ellipse cx="200" cy="175" rx="92" ry="92" fill="${a}"/>
      <ellipse cx="200" cy="168" rx="92" ry="92" fill="url(#medal-${uid})"/>
      <circle cx="200" cy="168" r="70" fill="none" stroke="#FFFFFF" stroke-width="3" opacity="0.55"/>
      <path d="M164 168 l26 26 l52 -56" fill="none" stroke="#fff" stroke-width="13" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="310" cy="120" r="7" fill="${a3}" opacity="0.7"/>
      <circle cx="90" cy="110" r="5" fill="${a}" opacity="0.6"/>
    </svg>
  `;
}

// Lightens a hex color by blending it toward white — used for the
// "catching the light" top face of an isometric block / medallion
// highlight, which is most of what makes these read as 3D rather than flat.
function lighten(hex, amount = 0.45) {
  const h = hex.replace("#", "");
  const r = parseInt(h.substring(0, 2), 16);
  const g = parseInt(h.substring(2, 4), 16);
  const b = parseInt(h.substring(4, 6), 16);
  const mix = (c) => Math.round(c + (255 - c) * amount);
  return `#${[mix(r), mix(g), mix(b)].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

// Returns ready-to-place HTML for a "real photo, or themed illustration
// filler" visual slot — never a bare empty cell.
function visualHtml(url, theme, seed) {
  return url ? `<img src="${escapeHtml(url)}" />` : `<div class="illustration">${illustrationSvg(theme, seed)}</div>`;
}

function slide(title, bodyHtml, { cls = "", titleCls = "" } = {}) {
  return `
    <section class="slide ${cls}">
      ${title ? `<h2 class="slide-title ${titleCls}">${escapeHtml(title)}</h2>` : ""}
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

// "Section intro" slides — a short framing paragraph (or pull-quote) next
// to a real photo or a themed illustration filler — used for every
// sparse, single-paragraph section (About Us, Curriculum/Pathway/
// Certificates intros, Competitions) so none of them ever renders as a
// lone sentence floating над mostly-empty whitespace. Larger, bolder
// title treatment (see .slide-title-feature) marks these as deliberate
// section openers rather than data slides.
function introSlideHtml(title, text, { photo, quote, theme, seed = 0 } = {}) {
  const textHtml = quote
    ? `<blockquote class="pull-quote">"${nl2br(quote)}"</blockquote>`
    : `<div class="body-text">${nl2br(text)}</div>`;
  const body = `<div class="split-row"><div class="split-text">${textHtml}</div><div class="split-photo">${visualHtml(photo, theme, seed)}</div></div>`;
  return slide(title, body, { titleCls: "slide-title-feature" });
}

// Merges what used to be up to 3 near-empty "Our Track Record" slides
// (stats grid, pull-quote, photo highlight) into one well-filled slide —
// stats across the top, quote and photo/illustration sharing the bottom.
function trackRecordSlideHtml(title, stats, quote, photo, theme, seed) {
  const cells = (stats || [])
    .map((s) => `<div class="stat-cell"><div class="stat-value">${escapeHtml(s.value)}</div><div class="stat-label">${escapeHtml(s.label)}</div></div>`)
    .join("");
  const body = `
    ${stats && stats.length ? `<div class="stat-row">${cells}</div>` : ""}
    <div class="split-row" style="margin-top:24px;">
      <div class="split-text">${quote ? `<blockquote class="pull-quote">"${nl2br(quote)}"</blockquote>` : ""}</div>
      <div class="split-photo">${visualHtml(photo, theme, seed)}</div>
    </div>
  `;
  return slide(title, body, { titleCls: "slide-title-feature" });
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

// "Our Programs" / "Why It Matters" cards — image at the top when the
// admin picked one for that program (see pitchDeckGeneratorService.js's
// programs[].imageUrl), otherwise just the text (no illustration filler
// here — these are small repeating cards, not a single section-opening
// visual, so a filler image per card would look busy rather than helpful).
function featureGridSlideHtml(title, items, intro) {
  const cards = items
    .map(
      (item) => `<div class="feature-card">
        ${item.imageUrl ? `<img class="feature-card-img" src="${escapeHtml(item.imageUrl)}" />` : ""}
        <div class="feature-card-body">
          <h4>${escapeHtml(item.title)}</h4>
          <p>${nl2br(item.description)}</p>
        </div>
      </div>`
    )
    .join("");
  return slide(title, `${intro ? `<p class="section-intro">${escapeHtml(intro)}</p>` : ""}<div class="feature-grid">${cards}</div>`);
}

// Program "deep dive" page — spec table + feature checklist on the left,
// a real photo (if the admin picked one for this program) or a themed
// illustration on the right, instead of a table alone on an otherwise
// bare page.
function specTableSlideHtml(title, description, specs, features, imageUrl, theme, seed) {
  const specRows = (specs || [])
    .map((s) => `<tr><td class="spec-label">${escapeHtml(s.label)}</td><td>${escapeHtml(s.value)}</td></tr>`)
    .join("");
  const featureItems = (features || []).map((f) => `<li>${escapeHtml(f)}</li>`).join("");
  const left = `
    ${description ? `<p class="section-intro">${escapeHtml(description)}</p>` : ""}
    <table class="spec-table">${specRows}</table>
    ${featureItems ? `<ul class="feature-list">${featureItems}</ul>` : ""}
  `;
  const body = `<div class="split-row"><div class="split-text">${left}</div><div class="split-photo">${visualHtml(imageUrl, theme, seed)}</div></div>`;
  return slide(title, body);
}

function courseCardsSlideHtml(title, intro, courses, { columns = 3 } = {}, theme, seed) {
  const usable = courses.filter(Boolean);
  if (!usable.length) return "";
  const introHtml = intro ? introSlideHtml(title, intro, { theme, seed }) : "";
  const groups = chunk(usable, columns);
  const slides = groups
    .map((group, i) => {
      const slideTitle = groups.length > 1 ? `${title} (${i + 1}/${groups.length})` : title;
      const cards = group
        .map(
          (c) => `<div class="course-card">
            ${c.thumbnailUrl ? `<img src="${escapeHtml(c.thumbnailUrl)}" />` : ""}
            <div class="course-card-body">
              <h4>${escapeHtml(c.title)}</h4>
              <p>${escapeHtml(c.description)}</p>
            </div>
          </div>`
        )
        .join("");
      return slide(slideTitle, `<div class="course-grid cols-${columns}">${cards}</div>`);
    })
    .join("");
  return introHtml + slides;
}

function pathwaySlideHtml(pathway, theme, seed) {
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
      <div class="split-photo">${visualHtml(pathway.thumbnailUrl, theme, seed)}</div>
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

// Quote-card grid of REAL testimonials/feedback the admin picked (see
// pitchDeckGeneratorService.js's getTestimonialPickerAssets — never an
// AI-invented quote). Star rating only rendered when the source actually
// captured one (testimonies never do; feedback sometimes does).
function testimonialsSlideHtml(title, intro, items) {
  const usable = (items || []).filter((i) => i && i.quote);
  if (!usable.length) return "";
  return chunk(usable, 4)
    .map((group, i, groups) => {
      const slideTitle = groups.length > 1 ? `${title} (${i + 1}/${groups.length})` : title;
      const cards = group
        .map((item) => {
          const stars = item.rating ? `<div class="testimonial-rating">${"★".repeat(Math.round(item.rating))}${"☆".repeat(Math.max(0, 5 - Math.round(item.rating)))}</div>` : "";
          const attribution = [item.author, item.role].filter(Boolean).join(" · ");
          return `<div class="testimonial-card">
            ${stars}
            <blockquote>"${nl2br(item.quote)}"</blockquote>
            ${attribution ? `<div class="testimonial-author">${escapeHtml(attribution)}</div>` : ""}
          </div>`;
        })
        .join("");
      const introHtml = i === 0 && intro ? `<p class="section-intro">${escapeHtml(intro)}</p>` : "";
      return slide(slideTitle, `${introHtml}<div class="testimonial-grid">${cards}</div>`);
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

// Per-theme "style" token (card/flat/block/organic) — same 4 treatments
// proposalDeckTemplate.js's pptxgenjs shapes already branch on — mirrored
// here so switching the Deck Template dropdown visibly changes the
// preview, not just its title font.
function styleTokens(t) {
  const radius = `${t.radius || 0}in`;
  const shadow = t.shadow ? "0 6px 18px rgba(0,0,0,0.12)" : "none";

  if (t.style === "flat") {
    return {
      cardBg: "transparent", cardBorder: `2px solid #${t.line}`, cardRadius: "0", cardShadow: "none",
      cardText: `#${t.ink}`, cardMuted: `#${t.muted}`, numberColor: `#${t.accent2 || t.accent}`,
      barAccent: `#${t.line}`,
    };
  }
  if (t.style === "block") {
    return {
      cardBg: `#${t.ink}`, cardBorder: "none", cardRadius: "0", cardShadow: "none",
      cardText: `#${t.bg}`, cardMuted: `#${t.accentLight}`, numberColor: `#${t.accent2 || t.accent}`,
      barAccent: `#${t.accent2 || t.accent}`,
    };
  }
  if (t.style === "organic") {
    return {
      cardBg: `#${t.panel}`, cardBorder: "none", cardRadius: radius, cardShadow: shadow,
      cardText: `#${t.ink}`, cardMuted: `#${t.muted}`, numberColor: `#${t.accent2 || t.accent}`,
      barAccent: `#${t.accent3 || t.accent2 || t.accent}`,
    };
  }
  // "card" (default/heritageGold)
  return {
    cardBg: `#${t.panel}`, cardBorder: `1px solid #${t.line}`, cardRadius: radius, cardShadow: shadow,
    cardText: `#${t.ink}`, cardMuted: `#${t.muted}`, numberColor: `#${t.accent}`,
    barAccent: `#${t.accent}`,
  };
}

function cssForTheme(t) {
  const tok = styleTokens(t);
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
    .slide-title-feature {
      font-size: 38px; border-bottom: none; padding-bottom: 0; margin-bottom: 22px;
      padding-left: 18px; border-left: 6px solid ${tok.barAccent};
    }
    .slide-body { flex: 1 1 auto; overflow: hidden; display: flex; flex-direction: column; min-height: 0; }
    .body-text { font-size: 15px; line-height: 1.6; white-space: pre-wrap; }
    .section-intro { font-size: 14px; font-style: italic; color: #${t.muted}; margin: 0 0 14px; flex: 0 0 auto; }
    .pull-quote { font-size: 22px; font-style: italic; font-weight: 600; color: #${t.accent}; line-height: 1.55; }

    .illustration { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; }
    .illustration svg { width: 80%; height: 80%; }

    .cover-slide {
      background: #${t.ink}; color: #${t.white}; justify-content: center; align-items: flex-start; padding: 1in 0.9in;
    }
    .cover-eyebrow { color: #${t.accentLight}; font-size: 13px; letter-spacing: 2px; margin-bottom: 20px; }
    .cover-title { font-family: "${t.displayFont}", Georgia, serif; font-size: 44px; font-weight: 800; margin: 0 0 24px; line-height: 1.25; }
    .cover-company { font-size: 15px; color: #${t.accentLight}; }

    .toc-list { list-style: none; margin: 0; padding: 0; columns: 2; column-gap: 40px; font-size: 16px; }
    .toc-list li { display: flex; align-items: baseline; gap: 10px; padding: 8px 0; border-bottom: 1px solid #${t.line}; }
    .toc-num { color: #${t.accent}; font-weight: 700; font-family: "${t.displayFont}", Georgia, serif; }

    .split-row { display: flex; gap: 28px; flex: 1 1 auto; min-height: 0; }
    .split-text { flex: 1 1 55%; overflow: hidden; display: flex; flex-direction: column; justify-content: center; }
    .split-photo { flex: 1 1 45%; }
    .split-photo img { width: 100%; height: 100%; object-fit: cover; border-radius: ${tok.cardRadius}; }

    .stat-row { display: flex; gap: 20px; flex: 0 0 auto; }
    .stat-cell {
      flex: 1; text-align: center; background: ${tok.cardBg}; border: ${tok.cardBorder};
      border-radius: ${tok.cardRadius}; box-shadow: ${tok.cardShadow}; padding: 24px 10px;
    }
    .stat-value { font-family: "${t.displayFont}", Georgia, serif; font-size: 34px; font-weight: 800; color: ${tok.numberColor}; }
    .stat-label { font-size: 12px; color: ${tok.cardMuted}; letter-spacing: 1px; margin-top: 8px; text-transform: uppercase; }

    .highlight-photo-wrap { flex: 1 1 auto; min-height: 0; position: relative; border-radius: ${tok.cardRadius}; overflow: hidden; }
    .highlight-photo-wrap img { width: 100%; height: 100%; object-fit: cover; }
    .highlight-caption { position: absolute; bottom: 0; left: 0; right: 0; background: rgba(0,0,0,0.6); color: #fff; padding: 10px 16px; font-size: 13px; font-style: italic; }

    .logo-grid { display: grid; grid-template-columns: repeat(4, 1fr); grid-auto-rows: 1fr; gap: 20px; flex: 1 1 auto; min-height: 0; }
    .logo-tile { background: ${tok.cardBg}; border: ${tok.cardBorder}; border-radius: ${tok.cardRadius}; box-shadow: ${tok.cardShadow}; padding: 14px; text-align: center; display:flex; flex-direction:column; justify-content:center; }
    .logo-tile img { max-width: 100%; max-height: 80px; object-fit: contain; margin: 0 auto; }
    .logo-caption { font-size: 11px; color: ${tok.cardMuted}; margin-top: 8px; }

    .feature-grid { display: grid; grid-template-columns: repeat(2, 1fr); grid-auto-rows: 1fr; gap: 16px; flex: 1 1 auto; min-height: 0; }
    .feature-card {
      background: ${tok.cardBg}; border: ${tok.cardBorder}; border-radius: ${tok.cardRadius}; box-shadow: ${tok.cardShadow};
      overflow: hidden; display: flex; flex-direction: column;
      border-left: ${t.style === "card" ? `4px solid #${t.accent}` : tok.cardBorder};
    }
    .feature-card-img { width: 100%; height: 38%; object-fit: cover; flex: 0 0 auto; }
    .feature-card-body { padding: 14px 16px; flex: 1 1 auto; display: flex; flex-direction: column; justify-content: center; min-height: 0; }
    .feature-card h4 { margin: 0 0 6px; font-family: "${t.displayFont}", Georgia, serif; color: ${tok.cardText}; font-size: 15px; }
    .feature-card p { margin: 0; font-size: 12.5px; color: ${tok.cardMuted}; line-height: 1.5; }

    .spec-table { width: 100%; border-collapse: collapse; margin-bottom: 16px; flex: 0 0 auto; }
    .spec-table td { padding: 10px 8px; border-bottom: 1px solid #${t.line}; font-size: 13px; }
    .spec-label { color: #${t.accent}; font-weight: 700; width: 220px; text-transform: uppercase; font-size: 11px; }
    .feature-list { margin: 0; padding-left: 20px; font-size: 13px; line-height: 1.7; flex: 0 0 auto; }

    .course-grid { display: grid; gap: 16px; grid-auto-rows: 1fr; flex: 1 1 auto; min-height: 0; }
    .course-grid.cols-2 { grid-template-columns: repeat(2, 1fr); }
    .course-grid.cols-3 { grid-template-columns: repeat(3, 1fr); }
    .course-card { background: ${tok.cardBg}; border: ${tok.cardBorder}; border-radius: ${tok.cardRadius}; box-shadow: ${tok.cardShadow}; overflow: hidden; display: flex; flex-direction: column; }
    .course-card img { width: 100%; height: 40%; object-fit: cover; flex: 0 0 auto; }
    .course-card-body { padding: 10px 12px 12px; flex: 1 1 auto; display: flex; flex-direction: column; justify-content: center; min-height: 0; }
    .course-card h4 { margin: 0 0 4px; font-size: 14px; font-family: "${t.displayFont}", Georgia, serif; color: ${tok.cardText}; }
    .course-card p { margin: 0; font-size: 11px; color: ${tok.cardMuted}; line-height: 1.5; }

    .meta-row { display: flex; gap: 10px; margin-top: 10px; font-size: 13px; }
    .meta-label { color: #${t.accent}; font-weight: 700; font-size: 11px; letter-spacing: 0.5px; }
    .checklist { list-style: none; margin: 8px 0 0; padding: 0; font-size: 13px; line-height: 1.8; }
    .checklist li::before { content: "✓ "; color: #2E7D4F; font-weight: 700; }

    .photo-grid { display: grid; gap: 14px; grid-auto-rows: 1fr; flex: 1 1 auto; min-height: 0; }
    .photo-grid.cols-3 { grid-template-columns: repeat(3, 1fr); }
    .photo-tile { position: relative; border-radius: ${tok.cardRadius}; overflow: hidden; }
    .photo-tile img { width: 100%; height: 100%; object-fit: cover; }
    .photo-caption { position: absolute; bottom: 0; left: 0; right: 0; background: rgba(0,0,0,0.55); color: #fff; font-size: 10.5px; padding: 4px 8px; }

    .process-list { display: flex; flex-direction: column; justify-content: space-evenly; gap: 14px; flex: 1 1 auto; min-height: 0; }
    .process-step { display: flex; align-items: flex-start; gap: 16px; }
    .process-num { background: #${t.accent}; color: #${t.white}; font-weight: 800; border-radius: 50%; width: 36px; height: 36px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; font-family: "${t.displayFont}", Georgia, serif; }
    .process-step h4 { margin: 0 0 4px; font-size: 14px; }
    .process-step p { margin: 0; font-size: 12.5px; color: #${t.muted}; }

    .pricing-row { display: flex; gap: 24px; flex: 1 1 auto; min-height: 0; align-items: stretch; }
    .pricing-card { flex: 0 0 300px; background: #${t.ink}; color: #${t.white}; border-radius: ${tok.cardRadius}; padding: 24px; text-align: center; }
    .pricing-amount-label { font-size: 11px; letter-spacing: 1px; color: #${t.accentLight}; }
    .pricing-price { font-family: "${t.displayFont}", Georgia, serif; font-size: 38px; font-weight: 800; margin: 10px 0; color: #${t.accentLight}; }
    .pricing-unit { font-size: 12px; }
    .pricing-note2 { font-size: 10px; margin-top: 10px; color: #${t.accentLight}; }
    .pricing-includes { flex: 1; }
    .pricing-banner { margin-top: 18px; font-size: 12px; font-style: italic; background: ${tok.cardBg}; border: ${tok.cardBorder}; border-radius: ${tok.cardRadius}; padding: 10px 14px; flex: 0 0 auto; }

    .faq-list { display: grid; grid-template-columns: repeat(2, 1fr); grid-auto-rows: 1fr; gap: 16px; flex: 1 1 auto; min-height: 0; }
    .faq-item h4 { margin: 0 0 4px; font-size: 13.5px; color: #${t.accent}; }
    .faq-item p { margin: 0; font-size: 12px; color: #${t.ink}; line-height: 1.5; }

    .testimonial-grid { display: grid; grid-template-columns: repeat(2, 1fr); grid-auto-rows: 1fr; gap: 18px; flex: 1 1 auto; min-height: 0; }
    .testimonial-card {
      background: ${tok.cardBg}; border: ${tok.cardBorder}; border-radius: ${tok.cardRadius}; box-shadow: ${tok.cardShadow};
      padding: 18px 20px; display: flex; flex-direction: column; justify-content: center; min-height: 0;
      border-left: ${t.style === "card" ? `4px solid #${t.accent}` : tok.cardBorder};
    }
    .testimonial-rating { color: #${t.accent2 || t.accent}; font-size: 14px; letter-spacing: 2px; margin-bottom: 6px; }
    .testimonial-card blockquote { margin: 0; font-size: 14px; font-style: italic; line-height: 1.55; color: ${tok.cardText}; }
    .testimonial-author { margin-top: 10px; font-size: 12px; font-weight: 700; color: ${tok.cardMuted}; text-transform: uppercase; letter-spacing: 0.5px; }

    .closing-slide { background: #${t.ink}; color: #${t.white}; }
    .closing-slide .slide-title { color: #${t.white}; border-bottom-color: rgba(255,255,255,0.2); }
    .contact-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-top: 16px; flex: 0 0 auto; }
    .contact-card { background: rgba(255,255,255,0.06); border-radius: ${tok.cardRadius}; padding: 14px; }
    .contact-value { font-size: 14px; font-weight: 700; margin-top: 4px; }
    .closing-band { margin-top: 40px; text-align: center; flex: 1 1 auto; display: flex; flex-direction: column; justify-content: center; }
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
  const competitions = content.competitionsExhibitions || {};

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
  const hasCompetitions = !!competitions.text;
  const hasCertificatesBadges = !!certificatesBadges.certificateImageUrl || badgeImages.length > 0;
  const hasPricing = !!content.pricing;
  const testimonials = content.testimonials || {};
  const hasTestimonials = (testimonials.items || []).some((i) => i && i.quote);

  let seed = 0; // increments once per illustration placed, so repeated fallbacks cycle through variants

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
    ...(hasTestimonials ? ["What People Are Saying"] : []),
    "Let's Connect",
    ...(hasAppendix ? ["Appendix — Photo Evidence"] : []),
  ]);

  body += introSlideHtml("About Us", content.aboutUs || "", { photo: images.aboutUs, theme, seed: seed++ });

  if ((content.trackRecordStats || []).length || content.trackRecordQuote || images.trackRecord) {
    body += trackRecordSlideHtml("Our Track Record", content.trackRecordStats || [], content.trackRecordQuote || "", images.trackRecord, theme, seed++);
  }

  if (hasPartnerLogos) {
    body += logoWallSlideHtml("Schools We Partner With", partnerSchoolLogos);
  }

  if ((content.programs || []).length) {
    body += featureGridSlideHtml("Our Programs", content.programs, content.programsIntro || "");
  }

  (content.programDeepDives || []).forEach((program) => {
    body += specTableSlideHtml(program.title, program.description, program.specs || [], program.features || [], program.imageUrl, theme, seed++);
  });

  if (hasCurriculum) {
    const curriculumColumns = curriculum.layout === "twoPerSlide" ? 2 : 3;
    body += courseCardsSlideHtml("The Curriculum", curriculum.intro || "", resolvedCourses, { columns: curriculumColumns }, theme, seed++);
  }

  if (hasCareerPathways) {
    if (careerPathways.intro) body += introSlideHtml("Career Pathways", careerPathways.intro, { photo: careerPathways.introPhoto, theme, seed: seed++ });
    resolvedPathways.forEach((p) => { body += pathwaySlideHtml(p, theme, seed++); });
  }

  if (hasCertificatesBadges) {
    if (certificatesBadges.intro) {
      body += introSlideHtml("Certificates & Badges", certificatesBadges.intro, { photo: certificatesBadges.certificateImageUrl, theme, seed: seed++ });
    }
    if (certificatesBadges.certificateImageUrl) {
      body += imageHighlightSlideHtml("Certificates We Award", certificatesBadges.certificateImageUrl, certificatesBadges.statLine || "");
    }
    if (badgeImages.length) {
      body += logoWallSlideHtml("Badges Students Can Earn", badgeImages);
    }
  }

  if (hasCompetitions) {
    body += introSlideHtml("Competitions & Exhibitions", competitions.text, { photo: competitions.photo, theme, seed: seed++ });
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

  if (hasTestimonials) {
    body += testimonialsSlideHtml("What People Are Saying", testimonials.intro || "", testimonials.items);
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

// imageHighlightSlideHtml is also used above for "Certificates We Award"
// / closing photo — a single real photo filling the whole body; no
// illustration fallback since both call sites already gate on the photo
// existing.
function imageHighlightSlideHtml(title, imageUrl, caption) {
  return slide(
    title,
    `<div class="highlight-photo-wrap"><img src="${escapeHtml(imageUrl)}" />${caption ? `<div class="highlight-caption">${escapeHtml(caption)}</div>` : ""}</div>`
  );
}

module.exports = { buildHtml };
