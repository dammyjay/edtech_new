// services/aiCompanionService.js
//
// AI-written messages for the proactive "AI Companion" feature — short,
// upbeat, student-facing notes for moments that don't already have their
// own AI-generated text (see services/masteryPathService.js's bonus
// signal, which is reused as-is for the quiz-high-score trigger instead
// of generating a second message here). Follows the same shape as every
// other focused AI service in this codebase (e.g. masteryPathService.js's
// buildMessage): one prompt per trigger type, a single askTutor call,
// never throws — a hardcoded fallback pair per type on AI failure.

const { askTutor } = require("../utils/ai");

function promptForTrigger(triggerType, context) {
  if (triggerType === "badge") {
    return `A student just earned a badge called "${context.badgeName}" for completing a module.

Write a short (1-2 sentence), upbeat congratulations message. Talk directly to the student. No preamble, no "Sure, here's...".`;
  }

  if (triggerType === "streak_milestone") {
    return `A student just hit a ${context.streakCount}-day learning streak on an online course platform.

Write a short (1-2 sentence), fun, celebratory message recognizing this specific streak length. Talk directly to the student. No preamble.`;
  }

  if (triggerType === "streak_lapsing") {
    return `A student has a ${context.currentStreak}-day learning streak, but hasn't done anything on the platform yet today — if they don't, the streak breaks.

Write a short (1-2 sentence), warm, encouraging nudge to come back today and keep it going. Not guilt-trippy, just friendly. Talk directly to the student. No preamble.`;
  }

  return null;
}

function titleForTrigger(triggerType, context) {
  if (triggerType === "badge") return "🏅 Badge earned!";
  if (triggerType === "streak_milestone") return `🔥 ${context.streakCount}-day streak!`;
  if (triggerType === "streak_lapsing") return "🔥 Keep your streak alive";
  return "👋 From your AI Companion";
}

function fallbackMessageForTrigger(triggerType, context) {
  if (triggerType === "badge") return `Great work earning the "${context.badgeName}" badge!`;
  if (triggerType === "streak_milestone") return `${context.streakCount} days in a row — that's real consistency, keep it up!`;
  if (triggerType === "streak_lapsing") return "You're on a streak! Do a quick lesson today to keep it going.";
  return "Keep up the great work!";
}

// Returns { title, message } — never throws.
async function buildCompanionMessage({ triggerType, context }) {
  const title = titleForTrigger(triggerType, context);
  const prompt = promptForTrigger(triggerType, context);

  if (!prompt) {
    return { title, message: fallbackMessageForTrigger(triggerType, context) };
  }

  try {
    const answer = await askTutor({ question: prompt, maxTokens: 120 });
    return { title, message: answer.trim() };
  } catch (err) {
    console.error("aiCompanionService buildCompanionMessage error:", err.message);
    return { title, message: fallbackMessageForTrigger(triggerType, context) };
  }
}

module.exports = { buildCompanionMessage };
