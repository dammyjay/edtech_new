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
    curriculum: CKEDITOR.replace("adminFinalReportCurriculumField", { height: 140, versionCheck: false }),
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
  const pdfBtn = document.getElementById("adminFinalReportPdfBtn");
  const emailBtn = document.getElementById("adminFinalReportEmailBtn");
  const status = document.getElementById("adminFinalReportStatus");
  if (!classroomId || !termId) {
    btn.disabled = true;
    pdfBtn.style.display = "none";
    emailBtn.style.display = "none";
    status.textContent = "";
    return;
  }

  try {
    const res = await fetch(`/instructor/classrooms/${classroomId}/terms/${termId}/final-report`);
    const data = await res.json();
    if (!data.success) {
      status.textContent = "Couldn't check this classroom/term.";
      btn.disabled = true;
      pdfBtn.style.display = "none";
      emailBtn.style.display = "none";
      return;
    }
    adminFinalReportHasExisting = !!data.report;
    btn.innerHTML = adminFinalReportHasExisting
      ? '<i class="fa-solid fa-wand-magic-sparkles"></i> View / Regenerate Final Report'
      : '<i class="fa-solid fa-wand-magic-sparkles"></i> Create Final Report';
    pdfBtn.style.display = adminFinalReportHasExisting ? "" : "none";
    emailBtn.style.display = adminFinalReportHasExisting ? "" : "none";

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
    pdfBtn.style.display = "none";
    emailBtn.style.display = "none";
  }
}

async function populateAdminFinalReportCourseSelect(existingCourseId, existingStopLessonId) {
  const { classroomId, termId } = currentAdminFinalReportScope();
  const select = document.getElementById("adminFinalReportCourseSelect");
  select.innerHTML = '<option value="">— No course / skip curriculum tracking —</option>';

  try {
    const res = await fetch(`/instructor/classrooms/${classroomId}/terms/${termId}/courses`);
    const data = await res.json();
    if (!data.success) return;
    data.courses.forEach((c) => {
      const opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = c.title;
      select.appendChild(opt);
    });

    const toSelect = existingCourseId || (data.courses.length === 1 ? data.courses[0].id : "");
    if (toSelect) {
      select.value = toSelect;
      await onAdminFinalReportCourseChange(existingStopLessonId);
    }
  } catch (err) {
    console.error("Load classroom courses error:", err);
  }
}

async function onAdminFinalReportCourseChange(existingStopLessonId) {
  const { classroomId, termId } = currentAdminFinalReportScope();
  const courseId = document.getElementById("adminFinalReportCourseSelect").value;
  const stopSelect = document.getElementById("adminFinalReportStopLessonSelect");

  if (!courseId) {
    stopSelect.innerHTML = '<option value="">Select a course first…</option>';
    stopSelect.disabled = true;
    return;
  }

  try {
    const res = await fetch(`/instructor/classrooms/${classroomId}/terms/${termId}/courses/${courseId}/curriculum`);
    const data = await res.json();
    if (!data.success) return;

    stopSelect.innerHTML = "";
    data.modules.forEach((mod) => {
      const group = document.createElement("optgroup");
      group.label = mod.title;
      mod.lessons.forEach((lesson) => {
        const opt = document.createElement("option");
        opt.value = lesson.id;
        opt.textContent = lesson.title;
        group.appendChild(opt);
      });
      stopSelect.appendChild(group);
    });
    stopSelect.disabled = false;

    const toSelect = existingStopLessonId || data.suggestedStopLessonId;
    if (toSelect) stopSelect.value = toSelect;
  } catch (err) {
    console.error("Load course curriculum error:", err);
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
    adminFinalReportEditors.curriculum.setData(report?.curriculum_covered_html || "");
    adminFinalReportEditors.summary.setData(report?.summary_html || "");
    adminFinalReportEditors.challenges.setData(report?.challenges_html || "");
    adminFinalReportEditors.suggestions.setData(report?.suggestions_html || "");
    adminFinalReportEditors.finalComments.setData(report?.final_comments_html || "");
  };

  let report = null;
  if (adminFinalReportHasExisting) {
    try {
      const res = await fetch(`/instructor/classrooms/${classroomId}/terms/${termId}/final-report`);
      const data = await res.json();
      report = data.success ? data.report : null;
    } catch (err) {
      console.error("Load admin final report error:", err);
    }
  }
  await applyWhenReady(report);
  await populateAdminFinalReportCourseSelect(report?.course_id, report?.stopped_lesson_id);

  document.getElementById("adminFinalReportModal").style.display = "flex";
}

function readAdminFinalReportFields() {
  Object.values(adminFinalReportEditors).forEach((ed) => ed.updateElement());
  return {
    curriculumCovered: adminFinalReportEditors.curriculum.getData(),
    summary: adminFinalReportEditors.summary.getData(),
    challenges: adminFinalReportEditors.challenges.getData(),
    suggestions: adminFinalReportEditors.suggestions.getData(),
    finalComments: adminFinalReportEditors.finalComments.getData(),
    courseId: document.getElementById("adminFinalReportCourseSelect").value || null,
    stoppedLessonId: document.getElementById("adminFinalReportStopLessonSelect").value || null,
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
      body: JSON.stringify({ current, courseId: current.courseId, stoppedLessonId: current.stoppedLessonId }),
    });
    const data = await res.json();
    if (!data.success) {
      showAlert(data.message || "Couldn't generate the final report.", "error");
      return;
    }
    adminFinalReportEditors.curriculum.setData(data.report.curriculum_covered_html || "");
    adminFinalReportEditors.summary.setData(data.report.summary_html || "");
    adminFinalReportEditors.challenges.setData(data.report.challenges_html || "");
    adminFinalReportEditors.suggestions.setData(data.report.suggestions_html || "");
    adminFinalReportEditors.finalComments.setData(data.report.final_comments_html || "");
    adminFinalReportHasExisting = true;
    document.getElementById("adminFinalReportRegenerateLabel").textContent = "Regenerate";
    document.getElementById("adminFinalReportPdfBtn").style.display = "";
    document.getElementById("adminFinalReportEmailBtn").style.display = "";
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
    document.getElementById("adminFinalReportPdfBtn").style.display = "";
    document.getElementById("adminFinalReportEmailBtn").style.display = "";
    showAlert("Final report saved!", "success");
  } catch (err) {
    console.error("Save admin final report error:", err);
    showAlert("Server error saving the final report.", "error");
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
}

function downloadAdminFinalReportPdf() {
  const { classroomId, termId } = currentAdminFinalReportScope();
  if (!classroomId || !termId) return;
  window.open(`/instructor/classrooms/${classroomId}/terms/${termId}/final-report/pdf`, "_blank");
}

// Email Final Report to School — the AI drafts subject+body, shown here
// for the admin to read/edit before anything actually sends (see the
// "Send flow" decision in instructorController.js's generateFinalReportEmailDraft/
// sendFinalReportEmail: a preview step, not a one-click blind send, since
// this reaches a real school inbox).
// Same CKEditor-ready-wait shape ensureAdminFinalReportEditors' fields use
// below — `bodyHtml` is sent to a real school inbox as actual HTML (see
// controllers/instructorController.js's sendFinalReportEmail), so editing
// it in a plain textarea meant looking at raw `<p>` tags instead of
// formatted text.
function ensureEmailFinalReportEditor() {
  if (CKEDITOR.instances.emailFinalReportBodyField) return CKEDITOR.instances.emailFinalReportBodyField;
  return CKEDITOR.replace("emailFinalReportBodyField", { height: 200, versionCheck: false });
}

async function openEmailFinalReportModal() {
  const { classroomId, termId } = currentAdminFinalReportScope();
  if (!classroomId || !termId) return;

  document.getElementById("emailFinalReportModal").style.display = "flex";
  document.getElementById("emailFinalReportLoading").style.display = "";
  document.getElementById("emailFinalReportForm").style.display = "none";

  try {
    const res = await fetch(`/instructor/classrooms/${classroomId}/terms/${termId}/final-report/email/draft`, {
      method: "POST",
    });
    const data = await res.json();
    if (!data.success) {
      showAlert(data.message || "Couldn't draft the email.", "error");
      document.getElementById("emailFinalReportModal").style.display = "none";
      return;
    }
    document.getElementById("emailFinalReportRecipients").textContent =
      data.recipients.map((r) => `${r.fullname} <${r.email}>`).join(", ");
    document.getElementById("emailFinalReportSubject").value = data.subject;

    const editor = ensureEmailFinalReportEditor();
    const ready = editor.status === "ready" ? Promise.resolve() : new Promise((r) => editor.once("instanceReady", r));
    await ready;
    editor.setData(data.bodyHtml || "");

    document.getElementById("emailFinalReportLoading").style.display = "none";
    document.getElementById("emailFinalReportForm").style.display = "";
  } catch (err) {
    console.error("Draft final report email error:", err);
    showAlert("Server error drafting the email.", "error");
    document.getElementById("emailFinalReportModal").style.display = "none";
  }
}

async function sendFinalReportEmailConfirmed() {
  const { classroomId, termId } = currentAdminFinalReportScope();
  const subject = document.getElementById("emailFinalReportSubject").value;
  const editor = ensureEmailFinalReportEditor();
  editor.updateElement();
  const bodyHtml = editor.getData();
  const btn = document.getElementById("emailFinalReportSendBtn");
  const originalHtml = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = "Sending…";

  try {
    const res = await fetch(`/instructor/classrooms/${classroomId}/terms/${termId}/final-report/email/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subject, bodyHtml }),
    });
    const data = await res.json();
    if (!data.success) {
      showAlert(data.message || "Couldn't send the email.", "error");
      return;
    }
    showAlert(`Final report emailed to ${data.sentCount} school admin(s)!`, "success");
    document.getElementById("emailFinalReportModal").style.display = "none";
  } catch (err) {
    console.error("Send final report email error:", err);
    showAlert("Server error sending the email.", "error");
  } finally {
    btn.disabled = false;
    btn.innerHTML = originalHtml;
  }
}
