const express = require("express");
const router = express.Router();
const pool = require("../models/db");
const { ensureAuthenticated } = require("../middlewares/auth");
const {
  claimDailyGreeting,
  getContextLine,
  generateGreetingText,
  getSuggestionsForRole,
} = require("../services/dailyGreetingService");

// Scoped to "/assistant" specifically — see routes/notificationRoutes.js's
// own comment for why a path-less router.use() here would be a real bug
// (this router is mounted at "/" in app.js, so it would otherwise run for
// every request that falls through to it).
router.use("/assistant", ensureAuthenticated);

// Called once per page load by public/js/dailyGreeting.js /
// public/js/voiceAssistant.js — greeting is non-null only on the first
// request of the day for this user, however many pages/logins follow.
router.get("/assistant/context", async (req, res) => {
  try {
    const { id: userId, role } = req.user;
    const suggestions = getSuggestionsForRole(role);

    let greeting = null;
    if (await claimDailyGreeting(userId)) {
      const nameRes = await pool.query(`SELECT fullname FROM users2 WHERE id = $1`, [userId]);
      const fullname = nameRes.rows[0]?.fullname || "";
      const contextLine = await getContextLine(userId, role);
      const text = await generateGreetingText({ fullname, role, contextLine });
      greeting = { text };
    }

    res.json({ success: true, greeting, suggestions, role });
  } catch (err) {
    console.error("Assistant context error:", err.message);
    res.status(500).json({ success: false, greeting: null, suggestions: [] });
  }
});

module.exports = router;
