// public/js/attendanceGridRenderer.js
//
// "Whole term at a glance" attendance grid — shared by the instructor
// Attendance tab (views/instructor/sections/attendance.ejs) and the
// platform admin School Details > Attendance tab (views/admin/school-details.ejs).
// Both call loadAttendanceGrid() with their own select/container element
// ids and their own role-scoped endpoint; the actual table-building logic
// (renderAttendanceGrid) lives here once so the two surfaces can never
// visually drift apart.

async function loadAttendanceGrid({ classroomSelectId, termSelectId, containerId, endpoint }) {
  const classroomId = document.getElementById(classroomSelectId)?.value;
  const termId = document.getElementById(termSelectId)?.value;
  const container = document.getElementById(containerId);
  if (!container) return;

  if (!classroomId || !termId) {
    container.innerHTML = '<p style="color:#999;">Pick a classroom and a term, then click View.</p>';
    return;
  }

  container.innerHTML = '<p style="color:#999;">Loading…</p>';

  try {
    const res = await fetch(`${endpoint}?classroom_id=${classroomId}&term_id=${termId}`);
    const data = await res.json();
    if (!data.success) {
      container.innerHTML = `<p style="color:#c00;">${escapeAttendanceGridHtml(data.message || "Couldn't load attendance.")}</p>`;
      return;
    }
    renderAttendanceGrid(container, data);
  } catch (err) {
    console.error("Load attendance grid error:", err);
    container.innerHTML = '<p style="color:#c00;">Server error loading attendance.</p>';
  }
}

function escapeAttendanceGridHtml(str) {
  const div = document.createElement("div");
  div.textContent = str == null ? "" : String(str);
  return div.innerHTML;
}

function attendanceGridStatusCell(status, sessionStatus) {
  if (sessionStatus !== "held") {
    const labels = { holiday: "🎉 Holiday", no_class: "📭 No Class", cancelled: "❌ Cancelled" };
    return `<span class="att-cell att-cell--nonheld" title="${labels[sessionStatus] || sessionStatus}">–</span>`;
  }
  if (status === "present") return '<span class="att-cell att-cell--present" title="Present">✅</span>';
  if (status === "absent") return '<span class="att-cell att-cell--absent" title="Absent">❌</span>';
  if (status === "late") return '<span class="att-cell att-cell--late" title="Late">⏰</span>';
  return '<span class="att-cell att-cell--unmarked" title="Not marked">–</span>';
}

function renderAttendanceGrid(container, data) {
  const { weeks, rows } = data;

  if (!rows.length) {
    container.innerHTML = '<p style="color:#999;">No students are enrolled in this classroom for this term yet.</p>';
    return;
  }

  const totalSessions = weeks.reduce((sum, w) => sum + w.sessions.length, 0);
  if (!totalSessions) {
    container.innerHTML = '<p style="color:#999;">No attendance has been taken yet for this classroom and term.</p>';
    return;
  }

  const weekHeaderCells = weeks
    .map((w) => `<th colspan="${w.sessions.length}" class="att-week-header">Week ${w.weekNumber}</th>`)
    .join("");

  const dateHeaderCells = weeks
    .flatMap((w) =>
      w.sessions.map((s) => {
        const d = new Date(s.date);
        const label = d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
        return `<th class="att-date-header" title="${s.sessionStatus}">${label}</th>`;
      })
    )
    .join("");

  const bodyRows = rows
    .map((row) => {
      const cells = weeks
        .flatMap((w) => w.sessions.map((s) => `<td>${attendanceGridStatusCell(row.cellsBySessionId[s.id], s.sessionStatus)}</td>`))
        .join("");
      const percentColor = row.percent === null ? "#999" : row.percent >= 80 ? "#1a7f37" : row.percent >= 50 ? "#b36b00" : "#c00";
      return `<tr><td class="att-student-name">${escapeAttendanceGridHtml(row.fullname)}</td>${cells}<td style="font-weight:700; color:${percentColor};">${
        row.percent === null ? "–" : row.percent + "%"
      }</td></tr>`;
    })
    .join("");

  container.innerHTML = `
    <div class="att-grid-legend">
      <span>✅ Present</span><span>❌ Absent</span><span>⏰ Late</span><span>– Not marked</span><span>🎉 Holiday · 📭 No Class · ❌ Cancelled</span>
    </div>
    <div class="att-grid-scroll">
      <table class="att-grid-table">
        <thead>
          <tr><th rowspan="2" class="att-student-name-header">Student</th>${weekHeaderCells}<th rowspan="2">%</th></tr>
          <tr>${dateHeaderCells}</tr>
        </thead>
        <tbody>${bodyRows}</tbody>
      </table>
    </div>
  `;
}
