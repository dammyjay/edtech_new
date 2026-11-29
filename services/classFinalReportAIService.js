// services/classFinalReportAIService.js
//
// AI synthesis for the instructor-facing "Final Report" — one evolving
// document per (classroom, term), aggregated from every raw
// classroom_reports row in that scope (controllers/instructorController.js's
// generateFinalReport/saveFinalReport). Mirrors
// services/platformReportAIService.js's JSON-in/JSON-out pattern exactly
// (same askTutor primitive, same parseJsonResponse) rather than inventing
// a second convention.
const { askTutor } = require("../utils/ai");
const { parseJsonResponse } = require("./platformReportAIService");

function stripHtml(html) {
  return String(html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

// On a parse failure, fall back to whatever the instructor already had in
// each field (never a generic placeholder) — a malformed AI response must
// never wipe out real content the instructor already wrote, or a prior
// successful generation already produced.
function fallbackFrom(current) {
  return {
    summary: current.summary || "",
    challenges: current.challenges || "",
    suggestions: current.suggestions || "",
    finalComments: current.finalComments || "",
  };
}

async function generateFinalReportSections({ classroomName, termName, termStartDate, termEndDate, rawReports, current }) {
  const sourceReportsText = rawReports.length
    ? rawReports
        .map(
          (r, i) =>
            `--- Report ${i + 1} (by ${r.author_name}, ${new Date(r.report_date).toLocaleDateString()}) ---\nTitle: ${r.title}\n${stripHtml(r.content)}`
        )
        .join("\n\n")
    : "(No individual class reports have been written yet for this classroom and term.)";

  const current4 = fallbackFrom(current);

  const prompt = `
You are an experienced teaching coordinator writing a FINAL TERM REPORT for one classroom, synthesized from the raw progress reports its instructor(s) wrote across the term.

CLASSROOM: ${classroomName}
TERM: ${termName}${termStartDate ? ` (${new Date(termStartDate).toLocaleDateString()} to ${termEndDate ? new Date(termEndDate).toLocaleDateString() : "present"})` : ""}

RAW SOURCE REPORTS WRITTEN THIS TERM (the factual basis — do not invent events that aren't grounded in these):
${sourceReportsText}

THE INSTRUCTOR'S CURRENT DRAFT OF THE FINAL REPORT (this may be empty on a first draft, may contain their own hand-typed notes, or an earlier AI draft — treat everything here as real content to preserve, expand and polish, never silently delete or contradict):
Summary so far: ${current4.summary || "(empty)"}
Challenges so far: ${current4.challenges || "(empty)"}
Suggestions for next time so far: ${current4.suggestions || "(empty)"}
Final comments so far: ${current4.finalComments || "(empty)"}

Write four sections. For each section with existing instructor content, preserve every concrete point they made and rewrite it into fuller, clearer, well-organized prose — never delete or contradict a specific detail they wrote. If a section is empty, draft a short, reasonable starting point for it grounded in the raw source reports above (a brief generic placeholder sentence if the raw reports don't support one, e.g. for a term with no obvious challenges).

1. "summary": The main narrative — 2-4 short paragraphs synthesizing the whole term across all the raw reports: what was covered, how the class progressed, notable events. This is the one section that should always be substantial.
2. "challenges": Specific difficulties or concerns during the term. Keep concise — a few sentences to one short paragraph, grounded only in what the raw reports or the instructor's own notes actually support. Do not invent problems that aren't evidenced.
3. "suggestions": Forward-looking suggestions for next time. Keep concise — a few sentences to one short paragraph.
4. "finalComments": Brief closing remarks — a few sentences.

Output plain prose formatted as simple HTML paragraphs (<p> tags for paragraph breaks) — no markdown syntax (no #, no **, no bullet dashes).

Return ONLY JSON in this exact shape, with no other text:
{"summary": "", "challenges": "", "suggestions": "", "finalComments": ""}
`;

  const result = await askTutor({ question: prompt, maxTokens: 1400 });
  return parseJsonResponse(result, fallbackFrom(current));
}

module.exports = { generateFinalReportSections };
