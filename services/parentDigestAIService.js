// services/parentDigestAIService.js
//
// AI-written opening paragraph for the weekly parent digest email
// (cron/parentWeeklyDigest.js) — replaces the static "Here's a quick
// look at how things went this week" line with something warm and
// specific to what each child actually did, strictly grounded in the
// real per-child stats services/parentDigestService.js already
// computes (same "never invent a fact not in the data" discipline as
// services/classFinalReportAIService.js's email-body generator).
// Falls back to the original static line on any AI failure.

const { askTutor } = require("../utils/ai");

const FALLBACK_HTML = "<p>Here's a quick look at how things went this week:</p>";

function formatChildStats(child) {
  const s = child.stats;
  const parts = [];
  if (s.xpThisWeek > 0) parts.push(`earned ${s.xpThisWeek} XP`);
  if (s.lessonsCompleted > 0) parts.push(`completed ${s.lessonsCompleted} lesson${s.lessonsCompleted === 1 ? "" : "s"}`);
  if (s.quizzes.count > 0) parts.push(`took ${s.quizzes.count} quiz${s.quizzes.count === 1 ? "" : "zes"} (avg ${s.quizzes.avgScore}%)`);
  if (s.newBadges.length > 0) parts.push(`earned ${s.newBadges.length} new badge${s.newBadges.length === 1 ? "" : "s"} (${s.newBadges.map((b) => b.badge_name).join(", ")})`);
  if (s.streak.currentStreak > 1) parts.push(`is on a ${s.streak.currentStreak}-day streak`);

  if (!parts.length) return `${child.fullname}: no activity this week.`;
  return `${child.fullname}: ${parts.join("; ")}.`;
}

// Returns an HTML string (a single <p> or two) — never throws.
async function generateDigestMessage({ parentName, children }) {
  const statsText = children.map(formatChildStats).join("\n");

  const prompt = `
Write a short, warm opening for a weekly parent update email on an online learning platform.

PARENT: ${parentName}

THIS WEEK'S REAL ACTIVITY PER CHILD (ground truth — never invent, add, or round these differently; a child with "no activity" should be mentioned gently, not skipped or guilt-tripped):
${statsText}

Write 1-2 short sentences, warm and specific (reference at least one real detail from above per child who had activity), encouraging tone. Talk directly to the parent.

Output plain HTML (one or two <p> tags), no markdown, no greeting ("Hi ${parentName}" is added separately — don't repeat it).

Return ONLY the HTML, no other text.
`;

  try {
    const result = await askTutor({ question: prompt, maxTokens: 200 });
    const cleaned = String(result || "")
      .replace(/```html/gi, "")
      .replace(/```/g, "")
      .trim();
    return cleaned || FALLBACK_HTML;
  } catch (err) {
    console.error("parentDigestAIService generateDigestMessage error:", err.message);
    return FALLBACK_HTML;
  }
}

module.exports = { generateDigestMessage };
