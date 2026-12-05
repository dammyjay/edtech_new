// services/voiceCommandAIService.js
//
// AI fallback for the voice assistant (public/js/voiceAssistant.js) when
// plain keyword matching finds nothing — handles speech-to-text typos/
// mis-hearings and phrasing that doesn't literally share a word with any
// destination's label (e.g. "I want to check on fees" -> "Quotes").
//
// Strictly grounded: the AI is only ever allowed to pick one of the
// EXACT labels it's given (services/dailyGreetingService.js's
// ROLE_SUGGESTIONS, the same real, verified-to-exist destinations the
// greeting and keyword matcher already use) or say none fit — it never
// invents a URL or a destination that doesn't exist. The caller
// (routes/assistantRoutes.js) re-validates the returned label against
// the real list before trusting it, so even a malformed AI reply can
// never navigate a user somewhere that isn't real.

const { askTutor } = require("../utils/ai");

// Returns the matched label (an exact string from `suggestions`) or
// null — never throws, never returns anything not in the given list.
async function matchVoiceCommand({ transcript, suggestions }) {
  if (!suggestions || !suggestions.length) return null;

  const labelList = suggestions.map((s) => s.label).join("\n");

  const prompt = `
A user spoke a voice command on a learning platform, transcribed by speech-to-text (which may contain mis-heard words or typos — guess their real intent).

WHAT THEY SAID: "${transcript}"

REAL DESTINATIONS AVAILABLE RIGHT NOW (the ONLY valid answers — never invent one not listed here):
${labelList}

Which one destination did they most likely mean? Reply with ONLY the exact destination text from the list above, character-for-character, and nothing else. If none of them are a reasonable match, reply with exactly: NONE
`;

  try {
    const result = await askTutor({ question: prompt, maxTokens: 30 });
    const cleaned = String(result || "").replace(/```/g, "").trim();
    if (!cleaned || cleaned.toUpperCase() === "NONE") return null;

    // Exact-match only against the real list — an AI reply that doesn't
    // precisely match a given label is treated as no match, never
    // coerced/guessed into one.
    const match = suggestions.find((s) => s.label === cleaned);
    return match ? match.label : null;
  } catch (err) {
    console.error("voiceCommandAIService matchVoiceCommand error:", err.message);
    return null;
  }
}

module.exports = { matchVoiceCommand };
