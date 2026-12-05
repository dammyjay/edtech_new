// services/schoolInsightsAIService.js
//
// AI-written weekly insight for a school admin — a short, structured
// headline + a few lines flagging students with zero quiz activity in
// the last 7 days. Grounded strictly in a real, already-computed list of
// flagged students (cron/schoolInsightsWeeklyJob.js) — the AI is only
// asked to frame/summarize that real list, never to invent students or
// figures. Falls back to a safe plain rendering of the real list on any
// AI failure, so the feature never breaks or fabricates.

const { askTutor } = require("../utils/ai");
const { parseJsonResponse } = require("./platformReportAIService");

function plainFallback(flaggedStudents) {
  return {
    headline: `${flaggedStudents.length} student${flaggedStudents.length === 1 ? "" : "s"} with no quiz activity this week`,
    lines: flaggedStudents.map((s) => `${s.fullname} (${s.classroomName}) — no quiz activity in the last 7 days.`),
  };
}

// Returns { headline, lines } — never throws.
async function generateWeeklyInsight({ schoolName, flaggedStudents }) {
  const fallback = plainFallback(flaggedStudents);
  if (!flaggedStudents.length) return fallback;

  const studentsText = flaggedStudents
    .map((s) => `- ${s.fullname} (${s.classroomName})`)
    .join("\n");

  const prompt = `
You are writing a short weekly engagement alert for a school administrator at ${schoolName}.

STUDENTS WITH ZERO QUIZ ACTIVITY IN THE LAST 7 DAYS (ground truth — never invent, add, or remove a name):
${studentsText}

Write:
1. "headline": one short sentence summarizing the situation (mention the count).
2. "lines": an array of short, plain-English notes, one per student listed above (same names, same order), briefly suggesting the school admin check in — vary the phrasing naturally, don't just repeat a template.

Return ONLY JSON, no other text:
{"headline": "", "lines": ["", ""]}
`;

  try {
    const result = await askTutor({ question: prompt, maxTokens: 500 });
    const parsed = parseJsonResponse(result, fallback);
    if (!parsed.headline || !Array.isArray(parsed.lines) || parsed.lines.length !== flaggedStudents.length) {
      return fallback;
    }
    return { headline: parsed.headline, lines: parsed.lines };
  } catch (err) {
    console.error("schoolInsightsAIService generateWeeklyInsight error:", err.message);
    return fallback;
  }
}

module.exports = { generateWeeklyInsight };
