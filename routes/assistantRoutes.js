const express = require("express");
const router = express.Router();
const pool = require("../models/db");
const { ensureAuthenticated } = require("../middlewares/auth");
const { ensureCsrfToken, verifyCsrfToken } = require("../middlewares/csrf");
const {
  claimDailyGreeting,
  getContextLine,
  generateGreetingText,
  getSuggestionsForRole,
  getAllDestinationsForRole,
} = require("../services/dailyGreetingService");
const { matchVoiceCommand } = require("../services/voiceCommandAIService");

// Scoped to "/assistant" specifically — see routes/notificationRoutes.js's
// own comment for why a path-less router.use() here would be a real bug
// (this router is mounted at "/" in app.js, so it would otherwise run for
// every request that falls through to it).
router.use("/assistant", ensureAuthenticated, ensureCsrfToken, verifyCsrfToken);

// Called once per page load by public/js/dailyGreeting.js /
// public/js/voiceAssistant.js — greeting is non-null only on the first
// request of the day for this user, however many pages/logins follow.
router.get("/assistant/context", async (req, res) => {
  try {
    const { id: userId, role } = req.user;
    const suggestions = getSuggestionsForRole(role);
    const allDestinations = getAllDestinationsForRole(role);

    let greeting = null;
    if (await claimDailyGreeting(userId)) {
      const nameRes = await pool.query(`SELECT fullname FROM users2 WHERE id = $1`, [userId]);
      const fullname = nameRes.rows[0]?.fullname || "";
      const contextLine = await getContextLine(userId, role);
      const text = await generateGreetingText({ fullname, role, contextLine });
      greeting = { text };
    }

    res.json({ success: true, greeting, suggestions, allDestinations, role });
  } catch (err) {
    console.error("Assistant context error:", err.message);
    res.status(500).json({ success: false, greeting: null, suggestions: [] });
  }
});

// Called by public/js/voiceAssistant.js only when its own plain keyword
// match against the role's COMPREHENSIVE real destination list
// (getAllDestinationsForRole — every verified-real page for this role,
// not just the small greeting-popup list) found nothing — handles
// speech-to-text typos/mis-hearings and phrasing with no literal
// word-overlap. The AI is only ever allowed to pick one of the exact
// labels it's given; re-validated here (not just trusted from the
// service) before ever being treated as a real match, so a malformed AI
// reply can never resolve to a URL that isn't one of this role's real,
// already-verified destinations.
router.post("/assistant/match-command", async (req, res) => {
  try {
    const { role } = req.user;
    const transcript = String(req.body.transcript || "").slice(0, 300);
    if (!transcript.trim()) return res.json({ success: true, match: null });

    const allDestinations = getAllDestinationsForRole(role);
    const matchedLabel = await matchVoiceCommand({ transcript, suggestions: allDestinations });
    const match = matchedLabel ? allDestinations.find((s) => s.label === matchedLabel) : null;

    res.json({ success: true, match: match || null });
  } catch (err) {
    console.error("Assistant match-command error:", err.message);
    res.status(500).json({ success: false, match: null });
  }
});

module.exports = router;
