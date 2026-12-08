// public/js/instructorDashboard.js
//
// Loaded ONCE, persistently, from the instructor dashboard shell
// (views/instructor/dashboard.ejs) — not from any of the individual
// views/instructor/sections/*.ejs files. That matters: loadSection()
// below swaps #main-content's innerHTML on every tab click, and a
// browser never executes <script> tags that arrive via innerHTML= (the
// same fact already documented in public/js/attendance.js's own
// comment, which is why THAT file also lives in the persistent shell
// rather than inside sections/attendance.ejs). Every section-specific
// piece of interactive JS this dashboard needs — the award modal, the
// class-report CKEditor composer, sortable tables, the reply box — is
// defined here for the same reason, and reached from the swapped-in
// HTML via plain onclick="..." attributes (which DO still work after
// innerHTML=, since the browser evaluates them at click time against
// the global scope) or via afterSectionLoad()'s explicit re-init calls
// below (the same pattern the old shell already used for
// bindSchoolSelector(), just consolidated into one place instead of
// being defined twice).

let currentSection = "dashboard";

// Small shared helper for "disable + spinner" button states on
// one-off form submissions (award, class report save/delete) — the
// section-level loading state above covers whole-page navigation, this
// covers a single in-place async action.
async function withButtonLoading(selector, label, fn) {
  const btn = document.querySelector(selector);
  const original = btn ? btn.innerHTML : null;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span class="instructor-spinner small" style="border-color:rgba(255,255,255,0.4); border-top-color:#fff; vertical-align:middle; margin-right:6px;"></span> ${label}`;
  }
  try {
    await fn();
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = original;
    }
  }
}

// loadSection() auto-fires once for the Dashboard tab on initial script
// load (see the bare loadSection(currentSection) call near the bottom of
// this file), and a user (or an automated script) switching tabs again
// before that first fetch resolves starts a SECOND, overlapping call.
// Without tracking which call is the most recent, whichever fetch
// happens to resolve last wins and overwrites #main-content — including
// a slower initial Dashboard load finishing AFTER a quick follow-up tab
// click, silently reverting the user back to Dashboard's HTML (and
// wiping out whatever the newer tab's own markup, like a modal, had
// just been swapped in). Standard "ignore stale async responses" guard.
let loadSectionRequestId = 0;

async function loadSection(section) {
  const requestId = ++loadSectionRequestId;
  // A live CKEditor instance (from the class-report composer) keeps
  // internal references to its own DOM (iframe, floating toolbars) that
  // #main-content's innerHTML= is about to rip out from under it —
  // CKEditor doesn't know that happened, so its next internal
  // reposition/cleanup pass throws ("getClientRect on null", etc.).
  // destroy() itself isn't fully synchronous for every internal
  // teardown step (a known CKEditor 4 quirk), so give it a real tick
  // before tearing the DOM out from under it, instead of assuming
  // destroy() returning means it's actually done.
  // Same detached-DOM CKEditor teardown risk as classReportEditor above,
  // for the Final Report panel's 4 editors (public/js/instructorFinalReport.js).
  if (classReportEditor || (typeof finalReportEditors !== "undefined" && finalReportEditors)) {
    destroyClassReportEditor();
    if (typeof destroyFinalReportEditors === "function") destroyFinalReportEditors();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  const baseSection = section.split("?")[0];
  const schoolSelect = document.getElementById("schoolSelect");
  const schoolId = schoolSelect ? schoolSelect.value : null;

  let url = `/instructor/section/${section}`;
  if (schoolId && !section.includes("school_id")) {
    url += (section.includes("?") ? "&" : "?") + `school_id=${schoolId}`;
  }

  currentSection = baseSection;

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === baseSection);
  });

  const main = document.getElementById("main-content");
  main.innerHTML = `
    <div class="instructor-loading">
      <div class="instructor-spinner"></div>
      <p>Loading…</p>
    </div>
  `;

  try {
    const res = await fetch(url);
    if (requestId !== loadSectionRequestId) return; // superseded by a newer loadSection() call
    if (!res.ok) {
      main.innerHTML = `
        <div class="instructor-empty">
          <i class="fa-solid fa-triangle-exclamation"></i>
          <p>Couldn't load this section (${res.status}). Please try again.</p>
        </div>
      `;
      return;
    }
    const html = await res.text();
    if (requestId !== loadSectionRequestId) return; // superseded by a newer loadSection() call
    main.innerHTML = html;
    afterSectionLoad(baseSection);
  } catch (err) {
    if (requestId !== loadSectionRequestId) return; // superseded by a newer loadSection() call
    console.error("Load section error:", err);
    main.innerHTML = `
      <div class="instructor-empty">
        <i class="fa-solid fa-triangle-exclamation"></i>
        <p>Couldn't load this section — check your connection and try again.</p>
      </div>
    `;
  }
}

function afterSectionLoad(section) {
  bindSchoolSelector();
  bindSortableTables();
  if (section === "students") refreshAwardBudget();
  if (section === "class_reports") initClassReportsSection();
  if (section === "schools") renderAnalyticsCharts();
  // attendance.js (loaded persistently, same reason as this file) owns
  // loadAttendanceHistory() — auto-populate the table the moment the
  // tab opens instead of waiting for the instructor to click Refresh.
  if (section === "attendance" && typeof loadAttendanceHistory === "function") {
    loadAttendanceHistory();
  }
  // Same reason as attendance above — these sections' own inline
  // <script> tags used to silently never run (main.innerHTML= never
  // executes embedded scripts), so their init now lives in
  // instructorArcadeSession.js / instructorReminders.js instead,
  // called explicitly here.
  if (section === "arcade_session" && typeof initArcadeSessionSection === "function") {
    initArcadeSessionSection();
  }
  if (section === "reminders" && typeof loadInstructorReminders === "function") {
    loadInstructorReminders();
  }
}

function bindSchoolSelector() {
  const schoolSelect = document.getElementById("schoolSelect");
  if (!schoolSelect || schoolSelect.dataset.bound) return;
  schoolSelect.dataset.bound = "true";
  schoolSelect.addEventListener("change", async () => {
    await fetch("/instructor/set-school", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ school_id: schoolSelect.value }),
    });
    loadSection(currentSection);
  });
}

// Same client-side sort adminHeader.ejs already ships for every other
// dashboard's .sortable-table, extracted so it can be re-run after each
// AJAX section swap — adminHeader's own copy only ever runs once, on the
// page's initial DOMContentLoaded, before #main-content even has real
// content in it (it's still showing "Loading dashboard…" at that point).
function bindSortableTables(root) {
  (root || document).querySelectorAll(".sortable-table").forEach((table) => {
    if (table.dataset.sortBound) return;
    table.dataset.sortBound = "true";

    const headers = table.querySelectorAll("thead th");
    headers.forEach((header, columnIndex) => {
      header.classList.add("sortable");
      let ascending = true;

      header.addEventListener("click", () => {
        const tbody = table.querySelector("tbody");
        const rows = Array.from(tbody.querySelectorAll("tr"));

        headers.forEach((h) => h.classList.remove("sort-asc", "sort-desc"));

        rows.sort((a, b) => {
          const aText = a.children[columnIndex]?.innerText.trim() || "";
          const bText = b.children[columnIndex]?.innerText.trim() || "";

          const aNum = parseFloat(aText.replace(/[^\d.-]/g, ""));
          const bNum = parseFloat(bText.replace(/[^\d.-]/g, ""));
          if (!isNaN(aNum) && !isNaN(bNum)) return ascending ? aNum - bNum : bNum - aNum;

          const aDate = Date.parse(aText);
          const bDate = Date.parse(bText);
          if (!isNaN(aDate) && !isNaN(bDate)) return ascending ? aDate - bDate : bDate - aDate;

          return ascending ? aText.localeCompare(bText) : bText.localeCompare(aText);
        });

        tbody.innerHTML = "";
        rows.forEach((row) => tbody.appendChild(row));
        header.classList.add(ascending ? "sort-asc" : "sort-desc");
        ascending = !ascending;
      });
    });
  });
}

// =====================================================================
// Reply-to-message box (dashboard section's "Recent Messages")
// =====================================================================

function openReplyBox(receiverId, name) {
  const box = document.getElementById("replyBox");
  if (!box) return;
  box.style.display = "block";
  document.getElementById("replyToName").textContent = name;
  document.getElementById("replyReceiverId").value = receiverId;
}

function closeReplyBox() {
  const box = document.getElementById("replyBox");
  if (!box) return;
  box.style.display = "none";
  document.getElementById("replyMessage").value = "";
}

async function sendReply() {
  const receiverId = document.getElementById("replyReceiverId").value;
  const message = document.getElementById("replyMessage").value.trim();
  if (!message) return showAlert("Please type a message.", "warning");

  try {
    const res = await fetch("/instructor/instructor/chat/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ receiverId, message }),
    });
    const data = await res.json();
    if (data.success) {
      showAlert("Reply sent!", "success");
      closeReplyBox();
      loadSection(currentSection);
    } else {
      showAlert(data.message || "Couldn't send reply.", "error");
    }
  } catch (err) {
    console.error("Reply error:", err);
    showAlert("Server error sending reply.", "error");
  }
}

// =====================================================================
// GAMIFIED POINTS/COINS — award modal (views/instructor/sections/students.ejs)
// =====================================================================

let selectedAwardCategory = null;
let selectedAwardStudentId = null;
let selectedAwardClassroomId = null;

function openAwardModal(studentId, classroomId, studentName) {
  selectedAwardStudentId = studentId;
  selectedAwardClassroomId = classroomId;
  selectedAwardCategory = null;

  const nameEl = document.getElementById("awardModalStudentName");
  if (nameEl) nameEl.textContent = studentName;
  document.querySelectorAll(".award-category-chip").forEach((chip) => chip.classList.remove("selected"));
  const noteEl = document.getElementById("awardNote");
  if (noteEl) noteEl.value = "";

  document.getElementById("awardModal").style.display = "flex";
  refreshAwardBudget();
}

function closeAwardModal() {
  const modal = document.getElementById("awardModal");
  if (modal) modal.style.display = "none";
}

function selectAwardCategory(key, chipEl) {
  selectedAwardCategory = key;
  document.querySelectorAll(".award-category-chip").forEach((chip) => chip.classList.remove("selected"));
  chipEl.classList.add("selected");
}

async function refreshAwardBudget() {
  try {
    const res = await fetch(
      `/instructor/awards/recent${selectedAwardClassroomId ? "?classroom_id=" + selectedAwardClassroomId : ""}`
    );
    const data = await res.json();
    if (!data.success) return;

    const { spentToday, remaining, budget } = data.budget;
    const pct = budget > 0 ? Math.min(100, Math.round((spentToday / budget) * 100)) : 0;
    const fillEl = document.getElementById("awardBudgetFill");
    if (fillEl) fillEl.style.width = pct + "%";
    const labelEl = document.getElementById("awardBudgetLabel");
    if (labelEl) labelEl.textContent = `${spentToday} / ${budget} coins awarded today (${remaining} left)`;

    renderRecentAwards(data.awards || []);
  } catch (err) {
    console.error("Award budget refresh error:", err);
  }
}

function renderRecentAwards(awards) {
  const list = document.getElementById("recentAwardsList");
  if (!list) return;
  if (!awards.length) {
    list.innerHTML = "<p style='color:#999; font-size:13px;'>No awards given yet — pick a student and recognize their work!</p>";
    return;
  }
  list.innerHTML = awards
    .map(
      (a) => `
      <li>
        <span>${a.categoryLabel} — <strong>${a.student_name}</strong>${a.classroom_name ? " (" + a.classroom_name + ")" : ""}</span>
        <span class="award-amount">+${a.amount} 🪙</span>
      </li>`
    )
    .join("");
}

async function submitAward() {
  if (!selectedAwardCategory) {
    showAlert("Pick a category first.", "warning");
    return;
  }
  const noteEl = document.getElementById("awardNote");
  const note = noteEl ? noteEl.value.trim() : "";

  await withButtonLoading("#awardModal .btn-award", "Awarding…", async () => {
    try {
      const res = await fetch(`/instructor/students/${selectedAwardStudentId}/award`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category: selectedAwardCategory, classroom_id: selectedAwardClassroomId, note }),
      });
      const data = await res.json();
      if (data.success) {
        showAlert(`🎉 Awarded ${data.amount} coins for "${data.category}"!`, "success");
        closeAwardModal();
        loadSection(currentSection);
      } else {
        showAlert(data.message || "Couldn't award points.", "error");
      }
    } catch (err) {
      console.error("Submit award error:", err);
      showAlert("Server error awarding points.", "error");
    }
  });
}

// =====================================================================
// ADD STUDENT — self-serve student creation
// (views/instructor/sections/students.ejs + classes.ejs, both carry a
// copy of #addStudentModal since only one section is ever in the DOM at
// once — same reason #awardModal above only lives in students.ejs)
// =====================================================================

function openAddStudentModal(presetClassroomId) {
  const modal = document.getElementById("addStudentModal");
  if (!modal) return;

  const nameEl = document.getElementById("addStudentName");
  if (nameEl) nameEl.value = "";
  const classroomEl = document.getElementById("addStudentClassroom");
  if (classroomEl && presetClassroomId) classroomEl.value = presetClassroomId;

  document.getElementById("addStudentFormStep").style.display = "";
  document.getElementById("addStudentResultStep").style.display = "none";

  modal.style.display = "flex";
}

function closeAddStudentModal() {
  const modal = document.getElementById("addStudentModal");
  if (modal) modal.style.display = "none";
  // Refresh so the new student / updated classroom count show up
  // immediately, same as closeAwardModal's reload above.
  loadSection(currentSection);
}

async function submitAddStudent() {
  const fullname = document.getElementById("addStudentName").value.trim();
  const classroomId = document.getElementById("addStudentClassroom").value;
  const termId = document.getElementById("addStudentTerm").value;

  if (!fullname) {
    showAlert("Enter the student's full name.", "warning");
    return;
  }
  if (!classroomId) {
    showAlert("Choose a classroom.", "warning");
    return;
  }

  await withButtonLoading("#addStudentFormStep .btn-award", "Creating…", async () => {
    try {
      const res = await fetch("/instructor/students/add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fullname, classroom_id: classroomId, term_id: termId || null }),
      });
      const data = await res.json();
      if (!data.success) {
        showAlert(data.message || "Couldn't create student.", "error");
        return;
      }

      if (data.warning) showAlert(data.warning, "warning");

      document.getElementById("resultEmail").textContent = data.credentials.email;
      document.getElementById("resultPassword").textContent = data.credentials.password;
      document.getElementById("resultPin").textContent = data.credentials.pin;
      document.getElementById("resultAvatar").src = data.credentials.avatarUrl;

      document.getElementById("addStudentFormStep").style.display = "none";
      document.getElementById("addStudentResultStep").style.display = "";
    } catch (err) {
      console.error("Submit add student error:", err);
      showAlert("Server error creating student.", "error");
    }
  });
}

// Client-side row filter for the Students table — same idiom as
// views/admin/school-details.ejs's filterUsers(), specialized to this
// page's fixed element ids.
function filterInstructorStudents() {
  const searchEl = document.getElementById("studentSearch");
  const classroomEl = document.getElementById("studentClassroomFilter");
  const table = document.getElementById("studentsTable");
  if (!table) return;

  const searchText = (searchEl ? searchEl.value : "").toLowerCase();
  const filterClass = (classroomEl ? classroomEl.value : "").toLowerCase();
  const body = table.tBodies[0];
  if (!body) return;

  Array.from(body.rows).forEach((tr) => {
    if (!tr.dataset.name) return; // the "No students found" placeholder row
    const nameText = (tr.dataset.name || "").toLowerCase();
    const emailText = (tr.dataset.email || "").toLowerCase();
    const classText = (tr.dataset.classroom || "").toLowerCase();

    const matchClass = filterClass === "" || classText === filterClass;
    const matchSearch = nameText.includes(searchText) || emailText.includes(searchText);

    tr.style.display = matchClass && matchSearch ? "" : "none";
  });
}

// =====================================================================
// CLASSROOM ANALYTICS — Chart.js (views/instructor/sections/schools.ejs)
// =====================================================================

let analyticsCharts = [];

function renderAnalyticsCharts() {
  const dataEl = document.getElementById("analyticsChartData");
  if (!dataEl || typeof Chart === "undefined") return;

  // Destroy any previous instances before reusing the same canvas ids —
  // Chart.js throws "Canvas is already in use" otherwise, and every
  // section swap creates fresh <canvas> elements anyway.
  analyticsCharts.forEach((c) => c.destroy());
  analyticsCharts = [];

  let payload;
  try {
    payload = JSON.parse(dataEl.textContent);
  } catch (err) {
    console.error("Analytics chart data parse error:", err);
    return;
  }

  const genderEl = document.getElementById("genderChart");
  if (genderEl) {
    analyticsCharts.push(
      new Chart(genderEl, {
        type: "doughnut",
        data: {
          labels: payload.genderLabels,
          datasets: [{ data: payload.genderCounts, backgroundColor: ["#36A2EB", "#FF6384", "#FFCE56"] }],
        },
      })
    );
  }

  const progressEl = document.getElementById("progressChart");
  if (progressEl) {
    analyticsCharts.push(
      new Chart(progressEl, {
        type: "bar",
        data: {
          labels: ["0–49%", "50–74%", "75–100%"],
          datasets: [
            {
              label: "Number of Students",
              data: [payload.progressDist.low, payload.progressDist.mid, payload.progressDist.high],
              backgroundColor: ["#e74c3c", "#f39c12", "#27ae60"],
            },
          ],
        },
        options: { responsive: true, plugins: { legend: { display: false } } },
      })
    );
  }

  const quizEl = document.getElementById("quizChart");
  if (quizEl) {
    analyticsCharts.push(
      new Chart(quizEl, {
        type: "bar",
        data: {
          labels: payload.studentNames,
          datasets: [{ label: "Avg Quiz Score", data: payload.studentQuizAvgs, backgroundColor: "#2980b9" }],
        },
        options: { responsive: true, plugins: { legend: { display: false } } },
      })
    );
  }
}

// =====================================================================
// CLASS REPORTS — CKEditor composer (views/instructor/sections/classReports.ejs)
// =====================================================================

let classReportEditor = null;
let editingReportId = null;

function initClassReportsSection() {
  // CKEditor itself is only created lazily when the compose/edit modal
  // actually opens (ensureReportEditor) — nothing to do on section load.

  // Final Report panel (public/js/instructorFinalReport.js, loaded
  // persistently from instructor/dashboard.ejs) — guarded with typeof so
  // this file never hard-depends on that sibling script existing.
  if (typeof initFinalReportPanel === "function") initFinalReportPanel();
}

function ensureReportEditor() {
  if (classReportEditor) return;
  // versionCheck:false — CKEditor 4's own "this version is insecure"
  // self-check schedules an async notification (a real network request,
  // resolving well after CKEDITOR.replace() itself returns) that tries
  // to lay itself out against the editor's toolbar. In a page that
  // swaps this editor's whole DOM away on the next tab click (this one),
  // that notification can still be in flight when it happens, and
  // throws trying to position itself against elements that are already
  // gone. This is CKEditor's own documented flag for turning that
  // specific check off — not a workaround for anything this app does.
  classReportEditor = CKEDITOR.replace("reportContentField", { height: 280, versionCheck: false });
}

// Safe to call even if no instance exists, or if its DOM is already
// gone (CKEDITOR.instances is a plain lookup by name, and .destroy()
// itself tolerates a detached DOM — it's only the LATER, unsolicited
// internal callbacks that don't).
function destroyClassReportEditor() {
  if (!classReportEditor) return;
  try {
    classReportEditor.destroy(true);
  } catch (err) {
    // Already-detached DOM can make destroy() itself throw — the goal
    // here is just making sure nothing keeps a dangling reference.
  }
  classReportEditor = null;
}

function openNewReportModal() {
  editingReportId = null;
  document.getElementById("reportModalTitle").textContent = "📝 New Class Report";
  document.getElementById("reportTitleInput").value = "";
  document.getElementById("reportDateInput").value = new Date().toISOString().split("T")[0];
  document.getElementById("reportTermSelect").value = "";
  const classroomRow = document.getElementById("reportClassroomRow");
  if (classroomRow) classroomRow.hidden = false;

  ensureReportEditor();
  const clear = () => classReportEditor.setData("");
  if (classReportEditor.status === "ready") clear();
  else classReportEditor.once("instanceReady", clear);

  document.getElementById("classReportModal").style.display = "flex";
}

async function openEditReportModal(id) {
  try {
    const res = await fetch(`/instructor/class-reports/${id}`);
    const data = await res.json();
    if (!data.success) {
      showAlert(data.message || "Couldn't load this report.", "error");
      return;
    }

    editingReportId = id;
    document.getElementById("reportModalTitle").textContent = "✏️ Edit Class Report";
    document.getElementById("reportTitleInput").value = data.report.title;
    document.getElementById("reportDateInput").value = (data.report.report_date || "").toString().split("T")[0];
    document.getElementById("reportTermSelect").value = data.report.term_id || "";
    const classroomRow = document.getElementById("reportClassroomRow");
    if (classroomRow) classroomRow.hidden = true; // classroom isn't changeable once created

    ensureReportEditor();
    const setData = () => classReportEditor.setData(data.report.content || "");
    if (classReportEditor.status === "ready") setData();
    else classReportEditor.once("instanceReady", setData);

    document.getElementById("classReportModal").style.display = "flex";
  } catch (err) {
    console.error("Open edit report error:", err);
    showAlert("Server error loading report.", "error");
  }
}

function closeClassReportModal() {
  const modal = document.getElementById("classReportModal");
  if (modal) modal.style.display = "none";
}

async function openViewReportModal(id) {
  try {
    const res = await fetch(`/instructor/class-reports/${id}`);
    const data = await res.json();
    if (!data.success) {
      showAlert(data.message || "Couldn't load this report.", "error");
      return;
    }

    const r = data.report;
    document.getElementById("viewReportTitle").textContent = `📄 ${r.title}`;
    const metaParts = [
      `<span><i class="fa-solid fa-school"></i> ${r.classroom_name}</span>`,
      r.term_name ? `<span><i class="fa-solid fa-calendar"></i> ${r.term_name}</span>` : "",
      `<span><i class="fa-solid fa-clock"></i> ${new Date(r.report_date).toLocaleDateString()}</span>`,
    ].filter(Boolean);
    document.getElementById("viewReportMeta").innerHTML = metaParts.join("");
    document.getElementById("viewReportContent").innerHTML = r.content || "";

    document.getElementById("viewReportModal").style.display = "flex";
  } catch (err) {
    console.error("Open view report error:", err);
    showAlert("Server error loading report.", "error");
  }
}

function closeViewReportModal() {
  const modal = document.getElementById("viewReportModal");
  if (modal) modal.style.display = "none";
}

async function submitClassReport() {
  const title = document.getElementById("reportTitleInput").value.trim();
  const reportDate = document.getElementById("reportDateInput").value || null;
  const classroomSelect = document.getElementById("reportClassroomSelect");
  const classroomId = classroomSelect ? classroomSelect.value : null;
  const termId = document.getElementById("reportTermSelect").value || null;

  if (classReportEditor) classReportEditor.updateElement();
  const content = document.getElementById("reportContentField").value.trim();

  if (!title || !content) {
    showAlert("Please add a title and write something in the report.", "warning");
    return;
  }
  if (!editingReportId && !classroomId) {
    showAlert("Please select a classroom.", "warning");
    return;
  }

  const url = editingReportId ? `/instructor/class-reports/${editingReportId}/edit` : "/instructor/class-reports";
  await withButtonLoading("#classReportModal .btn-primary", "Saving…", async () => {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, content, classroom_id: classroomId, report_date: reportDate, term_id: termId }),
      });
      const data = await res.json();
      if (data.success) {
        showAlert(editingReportId ? "Report updated!" : "Report saved!", "success");
        closeClassReportModal();
        loadSection("class_reports");
      } else {
        showAlert(data.message || "Couldn't save the report.", "error");
      }
    } catch (err) {
      console.error("Submit class report error:", err);
      showAlert("Server error saving report.", "error");
    }
  });
}

async function deleteClassReportConfirm(id) {
  const ok = await showConfirm("Delete this class report? This can't be undone.", {
    confirmText: "Delete",
    type: "danger",
  });
  if (!ok) return;

  try {
    const res = await fetch(`/instructor/class-reports/${id}/delete`, { method: "POST" });
    const data = await res.json();
    if (data.success) {
      showAlert("Report deleted.", "success");
      loadSection("class_reports");
    } else {
      showAlert(data.message || "Couldn't delete report.", "error");
    }
  } catch (err) {
    console.error("Delete class report error:", err);
    showAlert("Server error deleting report.", "error");
  }
}

// =====================================================================
// Lesson Tasks — assign lesson(s) (quiz and/or lab) to a classroom as a
// task. taskableCoursesData is embedded server-side as a JSON <script>
// (never executes, read via .textContent — the established convention
// for passing server data into this persistently-loaded shell script).
// =====================================================================

function openLessonTaskModal() {
  const modal = document.getElementById("lessonTaskModal");
  if (!modal) return;
  document.getElementById("taskClassroomSelect").value = "";
  document.getElementById("taskCourseSelect").innerHTML = '<option value="">Select a classroom first…</option>';
  document.getElementById("taskLessonList").innerHTML = '<span style="color:#999;">Select a course to see its lessons.</span>';
  document.getElementById("taskTitleInput").value = "";
  document.getElementById("taskInstructionsInput").value = "";
  modal.style.display = "flex";
}

function closeLessonTaskModal() {
  const modal = document.getElementById("lessonTaskModal");
  if (modal) modal.style.display = "none";
}

function getTaskableCourses() {
  const el = document.getElementById("taskableCoursesData");
  if (!el) return [];
  try {
    return JSON.parse(el.textContent);
  } catch {
    return [];
  }
}

function onTaskClassroomChange() {
  const classroomId = document.getElementById("taskClassroomSelect").value;
  const courseSelect = document.getElementById("taskCourseSelect");
  document.getElementById("taskLessonList").innerHTML = '<span style="color:#999;">Select a course to see its lessons.</span>';

  if (!classroomId) {
    courseSelect.innerHTML = '<option value="">Select a classroom first…</option>';
    return;
  }

  const courses = getTaskableCourses().filter((c) => c.classroomIds.map(String).includes(classroomId));
  if (courses.length === 0) {
    courseSelect.innerHTML = '<option value="">No courses assigned to this classroom</option>';
    return;
  }
  courseSelect.innerHTML =
    '<option value="">Select a course…</option>' +
    courses.map((c) => `<option value="${c.id}">${c.title}</option>`).join("");
}

function onTaskCourseChange() {
  const courseId = document.getElementById("taskCourseSelect").value;
  const list = document.getElementById("taskLessonList");
  if (!courseId) {
    list.innerHTML = '<span style="color:#999;">Select a course to see its lessons.</span>';
    return;
  }

  const course = getTaskableCourses().find((c) => String(c.id) === courseId);
  const modules = course?.modules || [];
  if (modules.length === 0) {
    list.innerHTML = '<span style="color:#999;">This course has no lessons yet.</span>';
    return;
  }

  list.innerHTML = modules
    .map(
      (m) => `
      <div style="margin-bottom:6px;">
        <strong>${m.title}</strong>
        ${(m.lessons || [])
          .map(
            (l) => `
          <label style="display:block; margin:4px 0 4px 12px;">
            <input type="checkbox" name="taskLessonId" value="${l.id}"> ${l.title}
          </label>`
          )
          .join("")}
      </div>`
    )
    .join("");
}

async function submitLessonTask() {
  const classroomId = document.getElementById("taskClassroomSelect").value;
  const title = document.getElementById("taskTitleInput").value.trim();
  const instructions = document.getElementById("taskInstructionsInput").value.trim();
  const lessonIds = Array.from(document.querySelectorAll('#taskLessonList input[name="taskLessonId"]:checked')).map(
    (cb) => cb.value
  );

  if (!classroomId) {
    showAlert("Please select a classroom.", "warning");
    return;
  }
  if (!title) {
    showAlert("Please give this task a title.", "warning");
    return;
  }
  if (lessonIds.length === 0) {
    showAlert("Please select at least one lesson.", "warning");
    return;
  }

  await withButtonLoading("#lessonTaskModal .btn-primary", "Assigning…", async () => {
    try {
      const res = await fetch("/instructor/lesson-tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ classroomId, lessonIds, title, instructions }),
      });
      const data = await res.json();
      if (data.success) {
        showAlert("Task assigned!", "success");
        closeLessonTaskModal();
        loadSection("lesson_tasks");
      } else {
        showAlert(data.message || "Couldn't assign this task.", "error");
      }
    } catch (err) {
      console.error("Submit lesson task error:", err);
      showAlert("Server error assigning task.", "error");
    }
  });
}

function openTaskStatusModal(task) {
  document.getElementById("taskStatusTitle").textContent = `📋 ${task.title}`;
  const metaParts = [
    `<span><i class="fa-solid fa-school"></i> ${task.classroom_name}</span>`,
    `<span><i class="fa-solid fa-book"></i> ${(task.lessons || []).map((l) => l.title).join(", ")}</span>`,
    task.due_class_date
      ? `<span><i class="fa-solid fa-calendar"></i> Due by ${new Date(task.due_class_date).toLocaleDateString()}</span>`
      : "",
  ].filter(Boolean);
  document.getElementById("taskStatusMeta").innerHTML = metaParts.join("");

  const totalLessons = (task.lessons || []).length;
  document.getElementById("taskStatusBody").innerHTML = (task.students || [])
    .map(
      (s) => `
    <tr>
      <td>${s.fullname}</td>
      <td>${s.completedCount} / ${totalLessons}</td>
      <td>${s.completedAll ? '<span class="jk-pill" style="background:#DFF3E3; color:#1E7B3C;">✅ Done</span>' : '<span class="jk-pill">⏳ Pending</span>'}</td>
    </tr>`
    )
    .join("");

  document.getElementById("taskStatusModal").style.display = "flex";
}

function closeTaskStatusModal() {
  const modal = document.getElementById("taskStatusModal");
  if (modal) modal.style.display = "none";
}

// =====================================================================
// Sidebar toggle (mobile) — same fixed off-canvas + hamburger pattern
// as the rest of the app's dashboards (views/partials/sidenav.ejs).
// =====================================================================

function initSidebarToggle() {
  const sidenav = document.getElementById("instructorSidenav");
  const toggleBtn = document.getElementById("instructorToggleBtn");
  if (!sidenav || !toggleBtn) return;

  toggleBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const isOpen = sidenav.classList.toggle("active");
    toggleBtn.setAttribute("aria-expanded", isOpen);
  });

  // Close after picking a tab, but only on mobile — on desktop the
  // sidebar is always visible and this would be a no-op anyway.
  sidenav.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (window.innerWidth <= 900) {
        sidenav.classList.remove("active");
        toggleBtn.setAttribute("aria-expanded", "false");
      }
    });
  });

  document.addEventListener("click", (e) => {
    if (
      window.innerWidth <= 900 &&
      sidenav.classList.contains("active") &&
      !sidenav.contains(e.target) &&
      e.target !== toggleBtn
    ) {
      sidenav.classList.remove("active");
      toggleBtn.setAttribute("aria-expanded", "false");
    }
  });

  window.addEventListener("resize", () => {
    if (window.innerWidth > 900) {
      sidenav.classList.remove("active");
      toggleBtn.setAttribute("aria-expanded", "false");
    }
  });
}

// =====================================================================
// Boot
// =====================================================================

// This <script> tag is loaded from the shell's <head>-ish area, before
// the sidebar/tab buttons exist in the DOM yet (they're rendered further
// down the page) — so the tab-button binding has to wait for
// DOMContentLoaded too, not just the initial loadSection() call.
window.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => loadSection(btn.dataset.tab));
  });
  initSidebarToggle();
  // Lets a link straight into a section (e.g. ?section=lesson_tasks —
  // an email reminder link, or the voice assistant) load that section
  // directly instead of always landing on the Dashboard tab — same
  // ?section= bootstrap views/teacher/partials/teacher_sidenav.ejs and
  // views/school-admin/dashboard.ejs already have; this was the one
  // piece instructor was missing even though every section it names is
  // already a real, working destination server-side.
  const sectionFromUrl = new URLSearchParams(location.search).get("section");
  loadSection(sectionFromUrl || currentSection);
});
