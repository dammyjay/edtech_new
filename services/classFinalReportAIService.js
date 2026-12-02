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
// picked yet): { courseName, groups: [{ moduleTitle, objectives,
// learningOutcomes, projects: [title,...], lessons: [title,...] }] } — the
// real, ordered module/lesson data up to wherever the instructor indicated
// the class stopped, including each module's actual objectives/learning
// outcomes (modules table) and project title (module_assignments — the
// platform's real "project per module" feature), from
// services/classroomCurriculumService.js. Passed as ground truth the AI
// must not go beyond, so "what's been covered" can never invent a skill,
// topic or project the class didn't actually reach.
function formatCurriculumContext(curriculumContext) {
  if (!curriculumContext || !curriculumContext.groups?.length) {
    return "(No course/stopping point has been selected for this report — skip curriculum specifics.)";
  }
  const lines = curriculumContext.groups.map((g) => {
    const parts = [`- Module: ${g.moduleTitle}`, `  Lessons covered: ${g.lessons.join(", ")}`];
    if (g.objectives) parts.push(`  Objectives: ${g.objectives}`);
    if (g.learningOutcomes) parts.push(`  Learning outcomes: ${g.learningOutcomes}`);
    if (g.projects?.length) parts.push(`  Project(s): ${g.projects.join(", ")}`);
    return parts.join("\n");
  });
  return `Course: ${curriculumContext.courseName}\n${lines.join("\n")}`;
}

// attendanceContext (optional — null when no sessions have been taken yet):
// { sessionsHeld, averagePercent, lowAttendanceStudents: [{fullname,percent}] }
// from services/attendanceGridService.js's getAttendanceSummary — real,
// computed numbers, never AI-estimated.
function formatAttendanceContext(attendanceContext) {
  if (!attendanceContext || !attendanceContext.sessionsHeld) {
    return "(No attendance sessions have been recorded yet for this classroom and term — skip attendance specifics.)";
  }
  const lines = [
    `Sessions held: ${attendanceContext.sessionsHeld}`,
    `Average attendance: ${attendanceContext.averagePercent === null ? "not enough data" : attendanceContext.averagePercent + "%"}`,
  ];
  if (attendanceContext.lowAttendanceStudents?.length) {
    lines.push(
      `Students with notably low attendance (below 70%): ${attendanceContext.lowAttendanceStudents
        .map((s) => `${s.fullname} (${s.percent}%)`)
        .join(", ")}`
    );
  }
  return lines.join("\n");
}

async function generateFinalReportSections({
  classroomName,
  termName,
  termStartDate,
  termEndDate,
  rawReports,
  current,
  curriculumContext,
  attendanceContext,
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
  const attendanceText = formatAttendanceContext(attendanceContext);

  const prompt = `
You are an experienced teaching coordinator writing a FINAL TERM REPORT for one classroom, synthesized from the raw progress reports its instructor(s) wrote across the term. This report should be RICH and DETAILED, not a thin summary — a reader who was never in the classroom should come away understanding specifically what was taught, what students can now do, how attendance was, what went well, what didn't, and what to do differently next time.

CLASSROOM: ${classroomName}
TERM: ${termName}${termStartDate ? ` (${new Date(termStartDate).toLocaleDateString()} to ${termEndDate ? new Date(termEndDate).toLocaleDateString() : "present"})` : ""}

CURRICULUM ACTUALLY COVERED THIS TERM, IN ORDER — including each module's real objectives, learning outcomes and project (ground truth — never mention a module/lesson/outcome/project not grounded in this, and never imply the class went further than this):
${curriculumText}

ATTENDANCE THIS TERM (ground truth, real computed numbers — never invent or round these differently):
${attendanceText}

RAW SOURCE REPORTS WRITTEN THIS TERM (the factual basis — do not invent events that aren't grounded in these):
${sourceReportsText}

THE CURRENT DRAFT OF THE FINAL REPORT (this may be empty on a first draft, may contain hand-typed notes, or an earlier AI draft — treat everything here as real content to preserve, expand and polish, never silently delete or contradict):
Curriculum covered so far: ${current5.curriculumCovered || "(empty)"}
Summary so far: ${current5.summary || "(empty)"}
Challenges so far: ${current5.challenges || "(empty)"}
Suggestions for next time so far: ${current5.suggestions || "(empty)"}
Final comments so far: ${current5.finalComments || "(empty)"}

Write five sections. For each section with existing content, preserve every concrete point already made and rewrite it into fuller, richer, well-organized prose — never delete or contradict a specific detail. If a section is empty, draft a thorough, reasonable starting point grounded in the curriculum, attendance and raw source reports above. Favor HTML bullet lists (<ul><li>) over dense paragraphs wherever a section lists more than one distinct point — this report should read as detailed and well-organized, not terse.

1. "curriculumCovered": A DETAILED account of what the class has actually learned so far, as an HTML bullet list, one <li> per module (bold the module name with <strong>), and under each module a nested <ul> with: the specific skills/outcomes students gained (drawn from that module's real objectives/learning outcomes above — rephrase in plain language, don't just dump the raw list), the lessons covered, and the project they completed if one is listed (name it and describe in one sentence what it involved, grounded only in its title — never invent project details beyond the title given). If no curriculum list was given, write one short sentence noting that no course/stopping point was set for this report, with no bullets.
2. "summary": The main narrative — 3-5 substantial paragraphs synthesizing the whole term across all the raw reports: how the class progressed, notable events, and a brief mention of overall attendance (referencing the real numbers above when attendance data exists). This is the richest section — always detailed, never thin.
3. "challenges": Specific difficulties or concerns during the term, as an HTML bullet list (one <li> per distinct challenge) whenever more than one exists — grounded only in what the raw reports, current notes, or the attendance figures above (e.g. a named student's low attendance) actually support. Do not invent problems that aren't evidenced.
4. "suggestions": Forward-looking suggestions for next time, as an HTML bullet list (one <li> per distinct suggestion) whenever more than one applies — specific and actionable, tied to the challenges or curriculum pace above where relevant.
5. "finalComments": Closing remarks — 2-4 sentences, no bullets, but still substantive rather than generic.

Output plain HTML only — <p> for paragraphs, <ul><li> (nested <ul> where noted) for bullet lists, <strong> for emphasis — no markdown syntax (no #, no **, no bullet dashes).

Return ONLY JSON in this exact shape, with no other text:
{"curriculumCovered": "", "summary": "", "challenges": "", "suggestions": "", "finalComments": ""}
`;

  const result = await askTutor({ question: prompt, maxTokens: 2600 });
  return parseJsonResponse(result, fallbackFrom(current));
}

module.exports = { generateFinalReportSections };
