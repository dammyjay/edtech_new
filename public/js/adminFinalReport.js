// public/js/adminFinalReport.js
//
// Final Report panel on the Platform Admin's School Details > Class Reports
// tab (views/admin/school-details.ejs). Unlike the instructor dashboard,
// this page is a plain server-rendered page (no AJAX innerHTML= section
// swapping), so this script just runs normally — no persistent-script or
// teardown-before-DOM-removal concerns like instructorFinalReport.js has.
//
// Reuses the SAME /instructor/classrooms/:id/terms/:id/final-report
// endpoints the instructor dashboard uses — ensureInstructorOrAdmin already
// permits the admin role, and instructorController.js's
// validateClassroomTermScope looks the classroom up directly for admins
// instead of requiring a classroom_instructors ownership row.

let adminFinalReportEditors = null;
let adminFinalReportHasExisting = false;

function ensureAdminFinalReportEditors() {
  if (adminFinalReportEditors) return;
  adminFinalReportEditors = {
    summary: CKEDITOR.replace("adminFinalReportSummaryField", { height: 220, versionCheck: false }),
    challenges: CKEDITOR.replace("adminFinalReportChallengesField", { height: 140, versionCheck: false }),
    suggestions: CKEDITOR.replace("adminFinalReportSuggestionsField", { height: 140, versionCheck: false }),
    finalComments: CKEDITOR.replace("adminFinalReportCommentsField", { height: 140, versionCheck: false }),
  };
}

function currentAdminFinalReportScope() {
  const classroomId = document.getElementById("adminFinalReportClassroomSelect")?.value;
  const termId = document.getElementById("adminFinalReportTermSelect")?.value;
  return { classroomId, termId };
}

async function onAdminFinalReportScopeChange() {
  const { classroomId, termId } = currentAdminFinalReportScope();
  const btn = document.getElementById("adminFinalReportActionBtn");
  const status = document.getElementById("adminFinalReportStatus");
  if (!classroomId || !termId) {
    btn.disabled = true;
    status.textContent = "";
    return;
  }

  try {
    const res = await fetch(`/instructor/classrooms/${classroomId}/terms/${termId}/final-report`);
    const data = await res.json();
    if (!data.success) {
      status.textContent = "Couldn't check this classroom/term.";
      btn.disabled = true;
      return;
    }
    adminFinalReportHasExisting = !!data.report;
    btn.innerHTML = adminFinalReportHasExisting
      ? '<i class="fa-solid fa-wand-magic-sparkles"></i> View / Regenerate Final Report'
      : '<i class="fa-solid fa-wand-magic-sparkles"></i> Create Final Report';

    if (!adminFinalReportHasExisting && data.rawReportCount === 0) {
      btn.disabled = true;
      status.textContent = "Write at least one class report for this term first.";
    } else {
      btn.disabled = false;
      status.textContent = adminFinalReportHasExisting
        ? `Last updated ${new Date(data.report.updated_at).toLocaleString()}`
        : `${data.rawReportCount} class report(s) available to synthesize.`;
    }
  } catch (err) {
    console.error("Admin final report scope check error:", err);
    status.textContent = "Server error checking this classroom/term.";
    btn.disabled = true;
  }
}

// Called either with no args (the panel's own action button, using
// whatever the selects are currently set to) or with (classroomId, termId)
// from clicking an existing report card — which also has to drive the
// selects so Regenerate/Save act on the right scope.
async function openAdminFinalReportModal(classroomId, termId) {
  if (classroomId !== undefined && termId !== undefined) {
    document.getElementById("adminFinalReportClassroomSelect").value = classroomId;
    document.getElementById("adminFinalReportTermSelect").value = termId;
    await onAdminFinalReportScopeChange();
  } else {
    ({ classroomId, termId } = currentAdminFinalReportScope());
  }
  if (!classroomId || !termId) return;

  ensureAdminFinalReportEditors();
  document.getElementById("adminFinalReportRegenerateLabel").textContent = adminFinalReportHasExisting ? "Regenerate" : "Generate";

  const applyWhenReady = async (report) => {
    const ready = (ed) => (ed.status === "ready" ? Promise.resolve() : new Promise((r) => ed.once("instanceReady", r)));
    await Promise.all(Object.values(adminFinalReportEditors).map(ready));
    adminFinalReportEditors.summary.setData(report?.summary_html || "");
    adminFinalReportEditors.challenges.setData(report?.challenges_html || "");
    adminFinalReportEditors.suggestions.setData(report?.suggestions_html || "");
    adminFinalReportEditors.finalComments.setData(report?.final_comments_html || "");
  };

  if (adminFinalReportHasExisting) {
    try {
      const res = await fetch(`/instructor/classrooms/${classroomId}/terms/${termId}/final-report`);
      const data = await res.json();
      await applyWhenReady(data.success ? data.report : null);
    } catch (err) {
      console.error("Load admin final report error:", err);
    }
  } else {
    await applyWhenReady(null);
  }

  document.getElementById("adminFinalReportModal").style.display = "flex";
}

function readAdminFinalReportFields() {
  Object.values(adminFinalReportEditors).forEach((ed) => ed.updateElement());
  return {
    summary: adminFinalReportEditors.summary.getData(),
    challenges: adminFinalReportEditors.challenges.getData(),
    suggestions: adminFinalReportEditors.suggestions.getData(),
    finalComments: adminFinalReportEditors.finalComments.getData(),
  };
}

async function regenerateAdminFinalReport() {
  const { classroomId, termId } = currentAdminFinalReportScope();
  const current = readAdminFinalReportFields();
  const btn = document.getElementById("adminFinalReportRegenerateBtn");
  const originalHtml = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = "Generating…";

  try {
    const res = await fetch(`/instructor/classrooms/${classroomId}/terms/${termId}/final-report/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ current }),
    });
    const data = await res.json();
    if (!data.success) {
      showAlert(data.message || "Couldn't generate the final report.", "error");
      return;
    }
    adminFinalReportEditors.summary.setData(data.report.summary_html || "");
    adminFinalReportEditors.challenges.setData(data.report.challenges_html || "");
    adminFinalReportEditors.suggestions.setData(data.report.suggestions_html || "");
    adminFinalReportEditors.finalComments.setData(data.report.final_comments_html || "");
    adminFinalReportHasExisting = true;
    document.getElementById("adminFinalReportRegenerateLabel").textContent = "Regenerate";
    showAlert("Final report generated!", "success");
  } catch (err) {
    console.error("Regenerate admin final report error:", err);
    showAlert("Server error generating the final report.", "error");
  } finally {
    btn.disabled = false;
    btn.innerHTML = originalHtml;
  }
}

async function saveAdminFinalReportManually() {
  const { classroomId, termId } = currentAdminFinalReportScope();
  const current = readAdminFinalReportFields();
  const btn = document.getElementById("adminFinalReportSaveBtn");
  const originalText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Saving…";

  try {
    const res = await fetch(`/instructor/classrooms/${classroomId}/terms/${termId}/final-report/save`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(current),
    });
    const data = await res.json();
    if (!data.success) {
      showAlert(data.message || "Couldn't save the final report.", "error");
      return;
    }
    adminFinalReportHasExisting = true;
    showAlert("Final report saved!", "success");
  } catch (err) {
    console.error("Save admin final report error:", err);
    showAlert("Server error saving the final report.", "error");
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
}
