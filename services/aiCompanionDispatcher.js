// services/aiCompanionDispatcher.js
//
// Single call site every "AI Companion" hook point uses to actually
// message a student — throttling, message-building and delivery all
// live here so a hook point is always just one fire-and-forget call.
//
// Throttled per TRIGGER TYPE, not globally across the whole companion
// feature — each trigger gets its own notifications.type value
// (ai_companion_badge, ai_companion_streak_milestone, etc.) instead of
// one shared "ai_companion" value, so a badge and a streak milestone on
// the same day can both reach the student (two genuinely different
// exciting moments), while repeats of the SAME kind of event stay
// throttled. type is already free text on notifications — no schema
// change needed for this.
//
// Delivery reuses the existing notification system (utils/notify.js) —
// the in-app bell, web-push, already work for any new `type` value with
// no UI changes.

const pool = require("../models/db");
const { notifyUser, DASHBOARD_URL_BY_ROLE } = require("../utils/notify");
const { buildCompanionMessage } = require("./aiCompanionService");

const THROTTLE_HOURS = 12;

const NOTIFICATION_TYPE = {
  badge: "ai_companion_badge",
  streak_milestone: "ai_companion_streak_milestone",
  streak_lapsing: "ai_companion_streak_lapsing",
  quiz_bonus: "ai_companion_quiz_bonus",
};

async function wasRecentlySent(studentId, notificationType) {
  const res = await pool.query(
    `SELECT 1 FROM notifications
     WHERE user_id = $1 AND type = $2 AND created_at > NOW() - INTERVAL '${THROTTLE_HOURS} hours'
     LIMIT 1`,
    [studentId, notificationType]
  );
  return res.rowCount > 0;
}

// `prebuiltMessage` lets a caller that already generated its own
// AI text (services/masteryPathService.js's quiz-bonus signal) skip a
// second, redundant askTutor call — pass { title, message } directly
// instead of a context object built for buildCompanionMessage.
async function sendCompanionMessage(studentId, triggerType, context, prebuiltMessage) {
  try {
    const notificationType = NOTIFICATION_TYPE[triggerType];
    if (!notificationType) {
      console.error(`aiCompanionDispatcher: unknown triggerType "${triggerType}"`);
      return;
    }

    if (await wasRecentlySent(studentId, notificationType)) return;

    const { title, message } = prebuiltMessage || (await buildCompanionMessage({ triggerType, context }));

    await notifyUser(studentId, {
      type: notificationType,
      title,
      message,
      url: DASHBOARD_URL_BY_ROLE.student,
    });
  } catch (err) {
    console.error(`aiCompanionDispatcher: failed to send "${triggerType}" message to student ${studentId}:`, err.message);
  }
}

module.exports = { sendCompanionMessage };
