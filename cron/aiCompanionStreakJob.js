// cron/aiCompanionStreakJob.js
//
// Daily AI Companion check: celebrates a student hitting a streak
// milestone, and nudges a student whose streak is about to lapse (active
// yesterday, nothing yet today). Modeled directly on
// cron/spacedReviewNudge.js's shape (query -> loop -> notify), but uses
// services/streakService.js's live getStudentStreak instead of a single
// date-matched query, since a streak isn't a one-time dated event.
//
// Scoped to students with any activity in the last 2 days, rather than
// every student ever — bounds the loop to people a streak message could
// plausibly apply to, instead of querying/checking every account on the
// platform daily.

const cron = require("node-cron");
const pool = require("../models/db");
const { getStudentStreak } = require("../services/streakService");
const { sendCompanionMessage } = require("../services/aiCompanionDispatcher");

const MILESTONES = [3, 7, 14, 30, 60, 100];

async function runAiCompanionStreakJob() {
  try {
    const studentsRes = await pool.query(
      `SELECT DISTINCT user_id FROM user_lesson_progress
       WHERE completed_at >= NOW() - INTERVAL '2 days'`
    );

    console.log(`AI Companion streak job: checking ${studentsRes.rows.length} recently-active student(s).`);

    for (const { user_id: studentId } of studentsRes.rows) {
      try {
        const { currentStreak, lastActiveDate } = await getStudentStreak(studentId);
        if (currentStreak <= 0) continue;

        if (MILESTONES.includes(currentStreak)) {
          sendCompanionMessage(studentId, "streak_milestone", { streakCount: currentStreak }).catch((err) =>
            console.error(`AI Companion streak milestone failed for student ${studentId}:`, err.message)
          );
          continue;
        }

        // Lapsing: last real activity was yesterday, nothing recorded yet
        // today (getStudentStreak keeps a streak "alive" through today
        // until midnight, so this is the "do something today or lose it"
        // window, not an already-broken streak).
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const lastActive = new Date(lastActiveDate);
        lastActive.setHours(0, 0, 0, 0);
        const daysSinceActive = Math.round((today - lastActive) / (24 * 60 * 60 * 1000));

        if (daysSinceActive === 1 && currentStreak >= 3) {
          sendCompanionMessage(studentId, "streak_lapsing", { currentStreak }).catch((err) =>
            console.error(`AI Companion streak lapsing nudge failed for student ${studentId}:`, err.message)
          );
        }
      } catch (err) {
        console.error(`AI Companion streak job failed for student ${studentId}:`, err.message);
      }
    }

    console.log("AI Companion streak job run complete.");
  } catch (err) {
    console.error("AI Companion streak job failed:", err);
  }
}

// 20:00 every day
cron.schedule("0 20 * * *", runAiCompanionStreakJob);

module.exports = { runAiCompanionStreakJob };
