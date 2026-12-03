// public/js/instructorFinalReport.js
//
// Final Report panel on the Class Reports tab (views/instructor/sections/
// class_reports.ejs). Loaded persistently from views/instructor/dashboard.ejs
// for the same reason instructorDashboard.js documents at its own top:
// loadSection()'s innerHTML= swap never executes injected <script> tags.

let finalReportEditors = null; // { curriculum, summary, challenges, suggestions, finalComments } CKEDITOR instances
let finalReportHasExisting = false;
let finalReportSuggestedStopLessonId = null;

function initFinalReportPanel() {
  // Nothing to do on section load — the CKEditor instances are created
  // lazily when the modal actually opens (ensureFinalReportEditors),
  // same lazy pattern ensureReportEditor() uses for the class-report
  // composer right above this panel.
}

function ensureFinalReportEditors() {
  if (finalReportEditors) return;
  finalReportEditors = {
    curriculum: CKEDITOR.replace("finalReportCurriculumField", { height: 140, versionCheck: false }),
    summary: CKEDITOR.replace("finalReportSummaryField", { height: 220, versionCheck: false }),
    challenges: CKEDITOR.replace("finalReportChallengesField", { height: 140, versionCheck: false }),
    suggestions: CKEDITOR.replace("finalReportSuggestionsField", { height: 140, versionCheck: false }),
    finalComments: CKEDITOR.replace("finalReportCommentsField", { height: 140, versionCheck: false }),
  };
}

function destroyFinalReportEditors() {
  if (!finalReportEditors) return;
  Object.values(finalReportEditors).forEach((ed) => {
    try {
      ed.destroy(true);
    } catch (err) {
      // same tolerance as destroyClassReportEditor — a destroy() call on
      // an editor whose DOM is already gone can throw harmlessly.
    }
  });
  finalReportEditors = null;
}

function currentFinalReportScope() {
  const classroomId = document.getElementById("finalReportClassroomSelect")?.value;
  const termId = document.getElementById("finalReportTermSelect")?.value;
  return { classroomId, termId };
}

async function onFinalReportScopeChange() {
  const { classroomId, termId } = currentFinalReportScope();
  const btn = document.getElementById("finalReportActionBtn");
  const pdfBtn = document.getElementById("finalReportPdfBtn");
  const status = document.getElementById("finalReportStatus");
  if (!classroomId || !termId) {
    btn.disabled = true;
    pdfBtn.style.display = "none";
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
      return;
    }
    finalReportHasExisting = !!data.report;
    btn.innerHTML = finalReportHasExisting
      ? '<i class="fa-solid fa-wand-magic-sparkles"></i> View / Regenerate Final Report'
      : '<i class="fa-solid fa-wand-magic-sparkles"></i> Create Final Report';
    pdfBtn.style.display = finalReportHasExisting ? "" : "none";

    if (!finalReportHasExisting && data.rawReportCount === 0) {
      btn.disabled = true;
      status.textContent = "Write at least one class report for this term first.";
    } else {
      btn.disabled = false;
      status.textContent = finalReportHasExisting
        ? `Last updated ${new Date(data.report.updated_at).toLocaleString()}`
        : `${data.rawReportCount} class report(s) available to synthesize.`;
    }
  } catch (err) {
    console.error("Final report scope check error:", err);
    status.textContent = "Server error checking this classroom/term.";
    btn.disabled = true;
    pdfBtn.style.display = "none";
  }
}

// Click-through from the "every final report at a glance" browsing grid
// — sets the scope selects to match the clicked card, then opens it
// exactly as if the instructor had picked that classroom/term by hand.
async function openExistingFinalReport(classroomId, termId) {
  document.getElementById("finalReportClassroomSelect").value = classroomId;
  document.getElementById("finalReportTermSelect").value = termId;
  await onFinalReportScopeChange();
  await openFinalReportModal();
}

async function populateFinalReportCourseSelect(existingCourseId, existingStopLessonId) {
  const { classroomId, termId } = currentFinalReportScope();
  const select = document.getElementById("finalReportCourseSelect");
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

    // Default: the existing report's own course if it has one, otherwise
    // auto-pick when the classroom only has exactly one course assigned —
    // no point making the instructor pick from a list of one.
    const toSelect = existingCourseId || (data.courses.length === 1 ? data.courses[0].id : "");
    if (toSelect) {
      select.value = toSelect;
      await onFinalReportCourseChange(existingStopLessonId);
    }
  } catch (err) {
    console.error("Load classroom courses error:", err);
  }
}

async function onFinalReportCourseChange(existingStopLessonId) {
  const { classroomId, termId } = currentFinalReportScope();
  const courseId = document.getElementById("finalReportCourseSelect").value;
  const stopSelect = document.getElementById("finalReportStopLessonSelect");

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
    finalReportSuggestedStopLessonId = data.suggestedStopLessonId;

    const toSelect = existingStopLessonId || data.suggestedStopLessonId;
    if (toSelect) stopSelect.value = toSelect;
  } catch (err) {
    console.error("Load course curriculum error:", err);
  }
}

async function openFinalReportModal() {
  const { classroomId, termId } = currentFinalReportScope();
  if (!classroomId || !termId) return;

  ensureFinalReportEditors();
  document.getElementById("finalReportRegenerateLabel").textContent = finalReportHasExisting ? "Regenerate" : "Generate";

  const applyWhenReady = async (report) => {
    const ready = (ed) => (ed.status === "ready" ? Promise.resolve() : new Promise((r) => ed.once("instanceReady", r)));
    await Promise.all(Object.values(finalReportEditors).map(ready));
    finalReportEditors.curriculum.setData(report?.curriculum_covered_html || "");
    finalReportEditors.summary.setData(report?.summary_html || "");
    finalReportEditors.challenges.setData(report?.challenges_html || "");
    finalReportEditors.suggestions.setData(report?.suggestions_html || "");
    finalReportEditors.finalComments.setData(report?.final_comments_html || "");
  };

  let report = null;
  if (finalReportHasExisting) {
    try {
      const res = await fetch(`/instructor/classrooms/${classroomId}/terms/${termId}/final-report`);
      const data = await res.json();
      report = data.success ? data.report : null;
    } catch (err) {
      console.error("Load final report error:", err);
    }
  }
  await applyWhenReady(report);
  await populateFinalReportCourseSelect(report?.course_id, report?.stopped_lesson_id);

  document.getElementById("finalReportModal").style.display = "flex";
}

function closeFinalReportModal() {
  document.getElementById("finalReportModal").style.display = "none";
}

function readFinalReportFields() {
  Object.values(finalReportEditors).forEach((ed) => ed.updateElement());
  return {
    curriculumCovered: finalReportEditors.curriculum.getData(),
    summary: finalReportEditors.summary.getData(),
    challenges: finalReportEditors.challenges.getData(),
    suggestions: finalReportEditors.suggestions.getData(),
    finalComments: finalReportEditors.finalComments.getData(),
    courseId: document.getElementById("finalReportCourseSelect").value || null,
    stoppedLessonId: document.getElementById("finalReportStopLessonSelect").value || null,
  };
}

async function regenerateFinalReport() {
  const { classroomId, termId } = currentFinalReportScope();
  const current = readFinalReportFields();

  await withButtonLoading("#finalReportRegenerateBtn", "Generating…", async () => {
    try {
      const res = await fetch(`/instructor/classrooms/${classroomId}/terms/${termId}/final-report/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          current,
          courseId: current.courseId,
          stoppedLessonId: current.stoppedLessonId,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        showAlert(data.message || "Couldn't generate the final report.", "error");
        return;
      }
      finalReportEditors.curriculum.setData(data.report.curriculum_covered_html || "");
      finalReportEditors.summary.setData(data.report.summary_html || "");
      finalReportEditors.challenges.setData(data.report.challenges_html || "");
      finalReportEditors.suggestions.setData(data.report.suggestions_html || "");
      finalReportEditors.finalComments.setData(data.report.final_comments_html || "");
      finalReportHasExisting = true;
      document.getElementById("finalReportRegenerateLabel").textContent = "Regenerate";
      document.getElementById("finalReportPdfBtn").style.display = "";
      showAlert("Final report generated!", "success");
    } catch (err) {
      console.error("Regenerate final report error:", err);
      showAlert("Server error generating the final report.", "error");
    }
  });
}

async function saveFinalReportManually() {
  const { classroomId, termId } = currentFinalReportScope();
  const current = readFinalReportFields();

  await withButtonLoading("#finalReportSaveBtn", "Saving…", async () => {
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
      finalReportHasExisting = true;
      document.getElementById("finalReportPdfBtn").style.display = "";
      showAlert("Final report saved!", "success");
    } catch (err) {
      console.error("Save final report error:", err);
      showAlert("Server error saving the final report.", "error");
    }
  });
}

function downloadFinalReportPdf() {
  const { classroomId, termId } = currentFinalReportScope();
  if (!classroomId || !termId) return;
  window.open(`/instructor/classrooms/${classroomId}/terms/${termId}/final-report/pdf`, "_blank");
}
