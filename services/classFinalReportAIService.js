// services/classFinalReportAIService.js
//
// AI synthesis for the instructor/admin-facing "Final Report" — one
// evolving document per (classroom, term), aggregated from every raw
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

// On a parse failure, fall back to whatever was already in each field
// (never a generic placeholder) — a malformed AI response must never wipe
// out real content the author already wrote, or a prior successful
// generation already produced.
function fallbackFrom(current) {
  return {
    curriculumCovered: current.curriculumCovered || "",
    summary: current.summary || "",
    challenges: current.challenges || "",
    suggestions: current.suggestions || "",
    finalComments: current.finalComments || "",
  };
}

// curriculumContext (optional — null when no course/stop-lesson has been
// picked yet): { courseName, groups: [{ moduleTitle, lessons: [title, ...] }] }
// — the real, ordered module/lesson titles up to wherever the instructor
// indicated the class stopped, from services/classroomCurriculumService.js.
// Passed as ground truth the AI must not go beyond, so "what's been
// covered" can never invent a topic the class didn't actually reach.
function formatCurriculumContext(curriculumContext) {
  if (!curriculumContext || !curriculumContext.groups?.length) {
    return "(No course/stopping point has been selected for this report — skip curriculum specifics.)";
  }
  const lines = curriculumContext.groups.map(
    (g) => `- Module: ${g.moduleTitle}\n  Lessons: ${g.lessons.join(", ")}`
  );
  return `Course: ${curriculumContext.courseName}\n${lines.join("\n")}`;
}

async function generateFinalReportSections({
  classroomName,
  termName,
  termStartDate,
  termEndDate,
  rawReports,
  current,
  curriculumContext,
}) {
  const sourceReportsText = rawReports.length
    ? rawReports
        .map(
          (r, i) =>
            `--- Report ${i + 1} (by ${r.author_name}, ${new Date(r.report_date).toLocaleDateString()}) ---\nTitle: ${r.title}\n${stripHtml(r.content)}`
        )
        .join("\n\n")
    : "(No individual class reports have been written yet for this classroom and term.)";

  const current5 = fallbackFrom(current);
  const curriculumText = formatCurriculumContext(curriculumContext);

  const prompt = `
You are an experienced teaching coordinator writing a FINAL TERM REPORT for one classroom, synthesized from the raw progress reports its instructor(s) wrote across the term.

CLASSROOM: ${classroomName}
TERM: ${termName}${termStartDate ? ` (${new Date(termStartDate).toLocaleDateString()} to ${termEndDate ? new Date(termEndDate).toLocaleDateString() : "present"})` : ""}

CURRICULUM ACTUALLY COVERED THIS TERM, IN ORDER (ground truth — never mention a module/lesson not listed here, and never imply the class went further than this):
${curriculumText}

RAW SOURCE REPORTS WRITTEN THIS TERM (the factual basis — do not invent events that aren't grounded in these):
${sourceReportsText}

THE CURRENT DRAFT OF THE FINAL REPORT (this may be empty on a first draft, may contain hand-typed notes, or an earlier AI draft — treat everything here as real content to preserve, expand and polish, never silently delete or contradict):
Curriculum covered so far: ${current5.curriculumCovered || "(empty)"}
Summary so far: ${current5.summary || "(empty)"}
Challenges so far: ${current5.challenges || "(empty)"}
Suggestions for next time so far: ${current5.suggestions || "(empty)"}
Final comments so far: ${current5.finalComments || "(empty)"}

Write five sections. For each section with existing content, preserve every concrete point already made and rewrite it into fuller, clearer, well-organized prose — never delete or contradict a specific detail. If a section is empty, draft a short, reasonable starting point grounded in the curriculum list and raw source reports above (a brief generic placeholder sentence where neither supports one).

1. "curriculumCovered": A clear account of what the class has actually learned so far, grouped by module, as an HTML bullet list (<ul><li>...</li></ul>) of the modules/lessons from the curriculum list above — one <li> per module naming the lessons covered under it. If no curriculum list was given, write one short sentence noting that no course/stopping point was set for this report, with no bullets.
2. "summary": The main narrative — 2-4 short paragraphs synthesizing the whole term across all the raw reports: how the class progressed, notable events. This is the one section that should always be substantial.
3. "challenges": Specific difficulties or concerns during the term. Use a short HTML bullet list when there's more than one distinct point, otherwise a sentence or two — grounded only in what the raw reports or current notes actually support. Do not invent problems that aren't evidenced.
4. "suggestions": Forward-looking suggestions for next time. Use a short HTML bullet list when there's more than one distinct point, otherwise a sentence or two.
5. "finalComments": Brief closing remarks — a few sentences, no bullets.

Output plain HTML only — <p> for paragraphs, <ul><li> for bullet lists — no markdown syntax (no #, no **, no bullet dashes).

Return ONLY JSON in this exact shape, with no other text:
{"curriculumCovered": "", "summary": "", "challenges": "", "suggestions": "", "finalComments": ""}
`;

  const result = await askTutor({ question: prompt, maxTokens: 1700 });
  return parseJsonResponse(result, fallbackFrom(current));
}

module.exports = { generateFinalReportSections };
