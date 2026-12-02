/**
 * Main application controller for the 2027 Adelaide University Psychology Teaching Scheduler.
 */

import { parseCSV } from "./csv.js";
import {
  buildCatalogFromRows,
  buildConflictMap,
  formatConflictReason,
  formatIsoFullDate,
  formatMinutes12h,
  getMondayOfWeek,
  getWeekMeta,
} from "./schedule.js";
import {
  buildTextSummary,
  clearSavedState,
  exportSelectedClassesCSV,
  loadState,
  saveState,
} from "./storage.js";
import { escapeHtml, renderListView } from "./listView.js";
import { renderCalendarView } from "./calendarView.js";

const COURSE_PALETTE = [
  { accent: "#2563eb", soft: "#eff6ff", border: "#93c5fd", text: "#1e40af" }, // Blue
  { accent: "#0d9488", soft: "#f0fdfa", border: "#5eead4", text: "#115e59" }, // Teal
  { accent: "#7c3aed", soft: "#f5f3ff", border: "#c4b5fd", text: "#5b21b6" }, // Violet
  { accent: "#d97706", soft: "#fffbeb", border: "#fcd34d", text: "#92400e" }, // Amber
  { accent: "#db2777", soft: "#fdf2f8", border: "#f9a8d4", text: "#9d174d" }, // Pink
  { accent: "#059669", soft: "#ecfdf5", border: "#6ee7b7", text: "#065f46" }, // Emerald
  { accent: "#4f46e5", soft: "#eef2ff", border: "#a5b4fc", text: "#3730a3" }, // Indigo
  { accent: "#ea580c", soft: "#fff7ed", border: "#fdba74", text: "#9a3412" }, // Orange
  { accent: "#0284c7", soft: "#f0f9ff", border: "#7dd3fc", text: "#075985" }, // Sky
  { accent: "#9333ea", soft: "#faf5ff", border: "#d8b4fe", text: "#6b21a8" }, // Purple
];

const app = {
  catalog: null,
  calendarData: null,
  state: null,
  courseSearch: "",
  courseTab: "all", // 'all' | 'selected' | 'ug' | 'pg'
  activeDayModal: null, // { dateIso, focusClassId } | null
  toastTimer: null,
  lastUndo: null,
};

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

async function init() {
  try {
    const [csvText, calendarData] = await Promise.all([loadCsvText(), loadCalendarJson()]);
    const rows = parseCSV(csvText);
    app.catalog = buildCatalogFromRows(rows);
    app.calendarData = calendarData;

    const saved = loadState();
    // Prune any saved IDs that no longer exist in the current CSV
    const validCourses = saved.selectedCourses.filter((c) => app.catalog.courseByCode.has(c));
    const validClasses = saved.selectedClassIds.filter((id) => app.catalog.classById.has(id));
    // Ensure any class's course is also marked as selected
    const courseSet = new Set(validCourses);
    for (const id of validClasses) {
      const cls = app.catalog.classById.get(id);
      if (cls) courseSet.add(cls.courseCode);
    }

    app.state = {
      ...saved,
      selectedCourses: [...courseSet],
      selectedClassIds: validClasses,
    };

    populateStaticFilterOptions();
    bindGlobalEvents();
    renderAll();
  } catch (err) {
    console.error("Failed to initialize scheduler:", err);
    const main = document.getElementById("main-view");
    if (main) {
      main.innerHTML = `
        <div class="empty-state">
          <h2>Could not load 2027 timetable data</h2>
          <p>${escapeHtml(err.message || String(err))}</p>
          <p class="muted">If viewing locally, serve this folder with <code>python3 -m http.server</code>.</p>
        </div>
      `;
    }
  }
}

async function loadCsvText() {
  try {
    const resp = await fetch("data/psyc_2027_classes.csv", { cache: "no-cache" });
    if (resp.ok) return await resp.text();
  } catch {
    // Fall back to offline JS copy if present
  }
  if (typeof window.__PSYC_2027_CSV__ === "string") {
    return window.__PSYC_2027_CSV__;
  }
  throw new Error("Unable to load data/psyc_2027_classes.csv");
}

async function loadCalendarJson() {
  try {
    const resp = await fetch("data/calendar_2027.json", { cache: "no-cache" });
    if (resp.ok) return await resp.json();
  } catch {
    // Fall back to offline JS copy
  }
  if (window.__CALENDAR_2027__) {
    return window.__CALENDAR_2027__;
  }
  return { year: 2027, weeks: {} };
}

// ---------------------------------------------------------------------------
// Derived data & filters
// ---------------------------------------------------------------------------

function getCourseColorMap() {
  const map = new Map();
  app.state.selectedCourses.forEach((code, idx) => {
    map.set(code, COURSE_PALETTE[idx % COURSE_PALETTE.length]);
  });
  return map;
}

function getSelectedClasses() {
  const out = [];
  for (const id of app.state.selectedClassIds) {
    const cls = app.catalog.classById.get(id);
    if (cls) out.push(cls);
  }
  out.sort(
    (a, b) =>
      a.term.localeCompare(b.term) ||
      a.courseCode.localeCompare(b.courseCode) ||
      a.firstDayIndex - b.firstDayIndex ||
      a.firstStartMin - b.firstStartMin
  );
  return out;
}

function getFilteredClasses(conflictMap) {
  const selectedCourseSet = new Set(app.state.selectedCourses);
  const selectedClassSet = new Set(app.state.selectedClassIds);
  const typeSet = new Set(app.state.filters.types);
  const termFilter = app.state.filters.term;
  const campusFilter = app.state.filters.campus;
  const query = (app.state.filters.search || "").trim().toLowerCase();
  const hideConflicts = Boolean(app.state.filters.hideConflicts);

  return app.catalog.classes.filter((cls) => {
    if (!selectedCourseSet.has(cls.courseCode)) return false;
    if (typeSet.size > 0 && !typeSet.has(cls.classType)) return false;
    if (termFilter !== "ALL" && cls.term !== termFilter) return false;
    if (campusFilter !== "ALL" && !cls.campuses.includes(campusFilter)) return false;
    if (hideConflicts && !selectedClassSet.has(cls.id) && conflictMap.has(cls.id)) return false;
    if (query) {
      const hay = [
        cls.courseCode,
        cls.courseTitle,
        cls.classNumber,
        cls.section,
        cls.classType,
        cls.daysSummary,
        cls.timesSummary,
        cls.campusesSummary,
        cls.locationsSummary,
        cls.term,
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
}

// ---------------------------------------------------------------------------
// State mutations
// ---------------------------------------------------------------------------

function persistAndRender() {
  saveState(app.state);
  renderAll();
}

function toggleCourse(courseCode) {
  const idx = app.state.selectedCourses.indexOf(courseCode);
  if (idx === -1) {
    app.state.selectedCourses.push(courseCode);
    // If no classes selected yet and this course is Semester 2 only, jump calendar nicely
    if (app.state.selectedClassIds.length === 0 && app.state.selectedCourses.length === 1) {
      const course = app.catalog.courseByCode.get(courseCode);
      if (course && !course.terms.includes("Semester 1") && course.terms.includes("Semester 2")) {
        app.state.calendarMonth = 7; // August 2027
      }
    }
  } else {
    const removedClasses = app.state.selectedClassIds.filter((id) => {
      const cls = app.catalog.classById.get(id);
      return cls && cls.courseCode === courseCode;
    });
    app.state.selectedCourses.splice(idx, 1);
    if (removedClasses.length > 0) {
      app.state.selectedClassIds = app.state.selectedClassIds.filter(
        (id) => !removedClasses.includes(id)
      );
      showToast(
        `Removed ${courseCode} and ${removedClasses.length} selected class${removedClasses.length === 1 ? "" : "es"}.`,
        () => {
          if (!app.state.selectedCourses.includes(courseCode)) {
            app.state.selectedCourses.push(courseCode);
          }
          const curSet = new Set(app.state.selectedClassIds);
          for (const cid of removedClasses) curSet.add(cid);
          app.state.selectedClassIds = [...curSet];
          persistAndRender();
        }
      );
    }
  }
  persistAndRender();
}

function toggleClass(classId) {
  const cls = app.catalog.classById.get(classId);
  if (!cls) return;

  const idx = app.state.selectedClassIds.indexOf(classId);
  if (idx !== -1) {
    app.state.selectedClassIds.splice(idx, 1);
    persistAndRender();
    if (app.activeDayModal) renderDayModal();
    return;
  }

  // Strictly prevent selecting overlapping classes
  const selectedSet = new Set(app.state.selectedClassIds);
  const conflictMap = buildConflictMap(app.catalog.classes, selectedSet);
  const conflicts = conflictMap.get(classId);
  if (conflicts && conflicts.length > 0) {
    showToast(`Cannot select ${cls.courseCode} ${cls.section}: overlaps ${formatConflictReason(conflicts)}`);
    return;
  }

  app.state.selectedClassIds.push(classId);
  if (!app.state.selectedCourses.includes(cls.courseCode)) {
    app.state.selectedCourses.push(cls.courseCode);
  }
  persistAndRender();
  if (app.activeDayModal) renderDayModal();
}

function clearAllSelections() {
  if (app.state.selectedClassIds.length === 0) return;
  const prevClasses = [...app.state.selectedClassIds];
  app.state.selectedClassIds = [];
  persistAndRender();
  showToast(`Cleared ${prevClasses.length} selected class${prevClasses.length === 1 ? "" : "es"}.`, () => {
    app.state.selectedClassIds = prevClasses;
    persistAndRender();
  });
}

// ---------------------------------------------------------------------------
// Global DOM bindings & static options
// ---------------------------------------------------------------------------

function populateStaticFilterOptions() {
  const termSelect = document.getElementById("filter-term");
  termSelect.innerHTML =
    `<option value="ALL">All Terms</option>` +
    app.catalog.allTerms
      .map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`)
      .join("");
  termSelect.value = app.state.filters.term;

  const campusSelect = document.getElementById("filter-campus");
  campusSelect.innerHTML =
    `<option value="ALL">All Campuses</option>` +
    app.catalog.allCampuses
      .map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`)
      .join("");
  campusSelect.value = app.state.filters.campus;

  document.getElementById("filter-search").value = app.state.filters.search;
  document.getElementById("filter-hide-conflicts").checked = Boolean(
    app.state.filters.hideConflicts
  );
}

function bindGlobalEvents() {
  // View switcher
  document.querySelectorAll("[data-view-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      app.state.viewMode = btn.dataset.viewMode;
      persistAndRender();
    });
  });

  // Top bar actions
  document.getElementById("btn-export-csv").addEventListener("click", () => {
    const selected = getSelectedClasses();
    if (!selected.length) return;
    exportSelectedClassesCSV(selected);
    showToast(`Exported ${selected.length} selected class${selected.length === 1 ? "" : "es"} to CSV.`);
  });

  document.getElementById("btn-copy-summary").addEventListener("click", openSummaryModal);
  document.getElementById("btn-clear-classes").addEventListener("click", clearAllSelections);

  // Mobile sidebar toggle
  const sidebarToggle = document.getElementById("btn-toggle-sidebar");
  if (sidebarToggle) {
    sidebarToggle.addEventListener("click", () => {
      document.body.classList.toggle("sidebar-open");
    });
  }
  document.getElementById("sidebar-backdrop")?.addEventListener("click", () => {
    document.body.classList.remove("sidebar-open");
  });

  // Sidebar course search & tabs
  const courseSearch = document.getElementById("course-search");
  courseSearch.addEventListener("input", (e) => {
    app.courseSearch = e.target.value;
    renderCourseList();
  });

  document.querySelectorAll("[data-course-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      app.courseTab = btn.dataset.courseTab;
      document
        .querySelectorAll("[data-course-tab]")
        .forEach((b) => b.classList.toggle("is-active", b === btn));
      renderCourseList();
    });
  });

  // Main filter strip
  document.getElementById("filter-term").addEventListener("change", (e) => {
    app.state.filters.term = e.target.value;
    persistAndRender();
  });

  document.getElementById("filter-campus").addEventListener("change", (e) => {
    app.state.filters.campus = e.target.value;
    persistAndRender();
  });

  document.getElementById("filter-search").addEventListener("input", (e) => {
    app.state.filters.search = e.target.value;
    saveState(app.state);
    renderMainAndFilters();
  });

  document.getElementById("filter-hide-conflicts").addEventListener("change", (e) => {
    app.state.filters.hideConflicts = e.target.checked;
    persistAndRender();
  });

  // Modal close handlers
  document.querySelectorAll("[data-close-modal]").forEach((el) => {
    el.addEventListener("click", closeModals);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeModals();
  });

  // Summary modal copy + export
  document.getElementById("btn-modal-copy").addEventListener("click", async () => {
    const textarea = document.getElementById("summary-textarea");
    try {
      await navigator.clipboard.writeText(textarea.value);
    } catch {
      textarea.select();
      document.execCommand("copy");
    }
    const btn = document.getElementById("btn-modal-copy");
    btn.textContent = "✓ Copied!";
    setTimeout(() => {
      btn.textContent = "Copy to Clipboard";
    }, 1800);
  });

  document.getElementById("btn-modal-csv").addEventListener("click", () => {
    const selected = getSelectedClasses();
    if (selected.length) exportSelectedClassesCSV(selected);
  });

  document.getElementById("btn-reset-all")?.addEventListener("click", () => {
    if (!window.confirm("Reset all chosen courses, selected classes, and filters?")) return;
    clearSavedState();
    app.state = loadState();
    populateStaticFilterOptions();
    renderAll();
    showToast("All selections and filters reset.");
  });
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function renderAll() {
  renderHeaderStats();
  renderCourseList();
  renderSelectedPanel();
  renderMainAndFilters();
}

function renderHeaderStats() {
  const selected = getSelectedClasses();
  const totalSessions = selected.reduce((sum, c) => sum + c.sessions.length, 0);
  const totalHours = selected.reduce((sum, c) => sum + c.totalHours, 0);

  // Per-course breakdown counts
  const countsByCourse = new Map();
  for (const cls of selected) {
    countsByCourse.set(cls.courseCode, (countsByCourse.get(cls.courseCode) || 0) + 1);
  }
  const colorMap = getCourseColorMap();

  const statsEl = document.getElementById("header-stats");
  if (selected.length === 0) {
    statsEl.innerHTML = `<span class="stat-pill stat-pill--empty">0 classes selected</span>`;
  } else {
    const courseChips = [...countsByCourse.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([code, cnt]) => {
        const col = colorMap.get(code) || COURSE_PALETTE[0];
        return `<span class="stat-course-chip" style="background:${col.soft}; color:${col.text}; border-color:${col.border};">${escapeHtml(code)}: <strong>${cnt}</strong></span>`;
      })
      .join("");

    statsEl.innerHTML = `
      <span class="stat-pill stat-pill--active">
        <strong>${selected.length}</strong> class${selected.length === 1 ? "" : "es"}
        <span class="stat-sep">·</span>
        ${totalSessions} sessions
        <span class="stat-sep">·</span>
        ${totalHours.toFixed(1)}h
      </span>
      <div class="stat-course-chips">${courseChips}</div>
    `;
  }

  // Toggle view buttons
  document.querySelectorAll("[data-view-mode]").forEach((btn) => {
    const active = btn.dataset.viewMode === app.state.viewMode;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });

  // Enable/disable action buttons
  const hasSel = selected.length > 0;
  document.getElementById("btn-export-csv").disabled = !hasSel;
  document.getElementById("btn-copy-summary").disabled = !hasSel;
  document.getElementById("btn-clear-classes").disabled = !hasSel;
}

function renderCourseList() {
  const selectedCourseSet = new Set(app.state.selectedCourses);
  const colorMap = getCourseColorMap();

  // Selected class count per course
  const pickedByCourse = new Map();
  for (const id of app.state.selectedClassIds) {
    const cls = app.catalog.classById.get(id);
    if (cls) pickedByCourse.set(cls.courseCode, (pickedByCourse.get(cls.courseCode) || 0) + 1);
  }

  // Update tab counts
  const tabAll = document.querySelector('[data-course-tab="all"]');
  const tabSel = document.querySelector('[data-course-tab="selected"]');
  if (tabAll) tabAll.textContent = `All (${app.catalog.courses.length})`;
  if (tabSel) tabSel.textContent = `Teaching (${selectedCourseSet.size})`;

  const q = app.courseSearch.trim().toLowerCase();
  const visibleCourses = app.catalog.courses.filter((c) => {
    if (app.courseTab === "selected" && !selectedCourseSet.has(c.courseCode)) return false;
    if (app.courseTab === "ug" && !c.level.toLowerCase().includes("undergrad")) return false;
    if (app.courseTab === "pg" && !c.level.toLowerCase().includes("postgrad")) return false;
    if (q) {
      const hay = `${c.courseCode} ${c.courseTitle} ${c.terms.join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  // Sort chosen courses first when in All tab with no search
  visibleCourses.sort((a, b) => {
    const aSel = selectedCourseSet.has(a.courseCode);
    const bSel = selectedCourseSet.has(b.courseCode);
    if (aSel !== bSel) return aSel ? -1 : 1;
    return a.courseCode.localeCompare(b.courseCode);
  });

  const listEl = document.getElementById("course-list");
  if (visibleCourses.length === 0) {
    listEl.innerHTML = `<div class="sidebar-empty">No matching courses.</div>`;
    return;
  }

  listEl.innerHTML = visibleCourses
    .map((c) => {
      const isChecked = selectedCourseSet.has(c.courseCode);
      const col = colorMap.get(c.courseCode);
      const picked = pickedByCourse.get(c.courseCode) || 0;
      const shortTerms = c.terms
        .map((t) =>
          t
            .replace("Semester ", "S")
            .replace("Term ", "T")
            .replace("Full Year", "FY")
        )
        .join(", ");

      return `
        <label class="course-item ${isChecked ? "is-checked" : ""}" style="${
          col ? `--course-accent:${col.accent}; --course-bg:${col.soft}; --course-border:${col.border};` : ""
        }">
          <input type="checkbox" data-course-toggle="${escapeHtml(c.courseCode)}" ${isChecked ? "checked" : ""} />
          <div class="course-item__body">
            <div class="course-item__top">
              ${col ? `<span class="course-dot" style="background:${col.accent}"></span>` : ""}
              <span class="course-item__code">${escapeHtml(c.courseCode)}</span>
              <span class="course-item__terms">${escapeHtml(shortTerms)}</span>
              ${
                picked > 0
                  ? `<span class="course-item__picked">${picked} picked</span>`
                  : `<span class="course-item__count">${c.classCount} cls</span>`
              }
            </div>
            <div class="course-item__title">${escapeHtml(c.courseTitle)}</div>
          </div>
        </label>
      `;
    })
    .join("");

  listEl.querySelectorAll("[data-course-toggle]").forEach((cb) => {
    cb.addEventListener("change", () => toggleCourse(cb.dataset.courseToggle));
  });
}

function renderSelectedPanel() {
  const selected = getSelectedClasses();
  const colorMap = getCourseColorMap();
  const countBadge = document.getElementById("selected-panel-count");
  countBadge.textContent = String(selected.length);

  const listEl = document.getElementById("selected-classes-list");
  if (selected.length === 0) {
    listEl.innerHTML = `<div class="sidebar-empty">No classes selected yet. Pick classes in the List or Calendar view.</div>`;
    return;
  }

  listEl.innerHTML = selected
    .map((cls) => {
      const col = colorMap.get(cls.courseCode) || COURSE_PALETTE[0];
      const loc = cls.locationsSummary || cls.campusesSummary || "TBA";
      return `
        <div class="selected-mini-card" style="--course-accent:${col.accent};">
          <div class="selected-mini-card__info">
            <div class="selected-mini-card__head">
              <strong>${escapeHtml(cls.courseCode)}</strong>
              <span class="mini-section">${escapeHtml(cls.section || cls.classType)}</span>
              <span class="mini-num">#${escapeHtml(cls.classNumber)}</span>
              <span class="mini-term">${escapeHtml(cls.term.replace("Semester ", "S"))}</span>
            </div>
            <div class="selected-mini-card__time">
              ${escapeHtml(cls.daysSummary)} · ${escapeHtml(cls.timesSummary)}
            </div>
            <div class="selected-mini-card__loc">
              📍 ${escapeHtml(loc)}
            </div>
          </div>
          <button
            type="button"
            class="mini-remove-btn"
            data-remove-selected="${escapeHtml(cls.id)}"
            title="Remove ${escapeHtml(cls.courseCode)} ${escapeHtml(cls.section)}"
            aria-label="Remove class"
          >×</button>
        </div>
      `;
    })
    .join("");

  listEl.querySelectorAll("[data-remove-selected]").forEach((btn) => {
    btn.addEventListener("click", () => toggleClass(btn.dataset.removeSelected));
  });
}

function renderClassTypeChips() {
  const selectedCourseSet = new Set(app.state.selectedCourses);
  const activeTypes = new Set(app.state.filters.types);

  // Count classes per type in selected courses (or entire catalog if none selected)
  const counts = new Map();
  for (const t of app.catalog.allClassTypes) counts.set(t, 0);
  for (const cls of app.catalog.classes) {
    if (selectedCourseSet.size === 0 || selectedCourseSet.has(cls.courseCode)) {
      counts.set(cls.classType, (counts.get(cls.classType) || 0) + 1);
    }
  }

  const wrap = document.getElementById("filter-type-chips");
  wrap.innerHTML = app.catalog.allClassTypes
    .map((type) => {
      const checked = activeTypes.has(type);
      const cnt = counts.get(type) || 0;
      return `
        <label class="type-chip ${checked ? "is-active" : ""}">
          <input type="checkbox" data-filter-type="${escapeHtml(type)}" ${checked ? "checked" : ""} />
          <span>${escapeHtml(type)}</span>
          <span class="type-chip__count">${cnt}</span>
        </label>
      `;
    })
    .join("");

  wrap.querySelectorAll("[data-filter-type]").forEach((cb) => {
    cb.addEventListener("change", () => {
      const t = cb.dataset.filterType;
      const set = new Set(app.state.filters.types);
      if (cb.checked) set.add(t);
      else set.delete(t);
      app.state.filters.types = [...set];
      persistAndRender();
    });
  });
}

function renderMainAndFilters() {
  renderClassTypeChips();

  const selectedCourseSet = new Set(app.state.selectedCourses);
  const selectedClassSet = new Set(app.state.selectedClassIds);
  const conflictMap = buildConflictMap(app.catalog.classes, selectedClassSet);
  const filteredClasses = getFilteredClasses(conflictMap);
  const selectedClasses = getSelectedClasses();
  const courseColors = getCourseColorMap();

  const container = document.getElementById("main-view");

  if (app.state.viewMode === "list") {
    renderListView(container, {
      selectedCourses: selectedCourseSet,
      filteredClasses,
      selectedClassIds: selectedClassSet,
      conflictMap,
      courseColors,
      sortBy: app.state.sortBy,
      totalCoursesCount: app.catalog.courses.length,
      totalClassesCount: app.catalog.classes.length,
      onToggleClass: toggleClass,
      onChangeSort: (sortBy) => {
        app.state.sortBy = sortBy;
        persistAndRender();
      },
      onQuickSelectCourse: (code) => {
        if (app.catalog.courseByCode.has(code) && !app.state.selectedCourses.includes(code)) {
          toggleCourse(code);
        }
      },
    });
  } else {
    renderCalendarView(container, {
      year: 2027,
      monthIndex: app.state.calendarMonth,
      showWeekends: app.state.showWeekends,
      showAvailableOnCalendar: app.state.showAvailableOnCalendar,
      calendarData: app.calendarData,
      selectedCourses: selectedCourseSet,
      filteredClasses,
      selectedClasses,
      selectedClassIds: selectedClassSet,
      conflictMap,
      courseColors,
      onChangeMonth: (m) => {
        app.state.calendarMonth = m;
        persistAndRender();
      },
      onToggleWeekends: (val) => {
        app.state.showWeekends = val;
        persistAndRender();
      },
      onToggleShowAvailable: (val) => {
        app.state.showAvailableOnCalendar = val;
        persistAndRender();
      },
      onToggleClass: toggleClass,
      onOpenDayModal: (dateIso, focusClassId) => {
        app.activeDayModal = { dateIso, focusClassId };
        renderDayModal();
      },
    });
  }
}

// ---------------------------------------------------------------------------
// Modals & Toasts
// ---------------------------------------------------------------------------

function renderDayModal() {
  if (!app.activeDayModal) return;
  const { dateIso, focusClassId } = app.activeDayModal;
  const modal = document.getElementById("day-modal");
  const titleEl = document.getElementById("day-modal-title");
  const subtitleEl = document.getElementById("day-modal-subtitle");
  const bodyEl = document.getElementById("day-modal-body");

  const monIso = getMondayOfWeek(dateIso);
  const weekMeta = getWeekMeta(monIso, app.calendarData);
  titleEl.textContent = formatIsoFullDate(dateIso);
  subtitleEl.textContent = [
    weekMeta.yearWeek ? `Year Week ${weekMeta.yearWeek}` : "",
    weekMeta.fullLabel || "",
  ]
    .filter(Boolean)
    .join(" · ");

  const selectedClassSet = new Set(app.state.selectedClassIds);
  const conflictMap = buildConflictMap(app.catalog.classes, selectedClassSet);
  const filteredClasses = getFilteredClasses(conflictMap);
  const selectedClasses = getSelectedClasses();
  const colorMap = getCourseColorMap();

  const pool = new Map();
  for (const c of selectedClasses) pool.set(c.id, c);
  for (const c of filteredClasses) pool.set(c.id, c);

  const daySessions = [];
  for (const cls of pool.values()) {
    const isSelected = selectedClassSet.has(cls.id);
    const conflicts = !isSelected ? conflictMap.get(cls.id) || [] : [];
    for (const s of cls.sessions) {
      if (s.date !== dateIso) continue;
      daySessions.push({ session: s, cls, isSelected, conflicts });
    }
  }
  daySessions.sort(
    (a, b) =>
      a.session.startMin - b.session.startMin ||
      (a.isSelected === b.isSelected ? 0 : a.isSelected ? -1 : 1) ||
      a.cls.courseCode.localeCompare(b.cls.courseCode)
  );

  if (daySessions.length === 0) {
    bodyEl.innerHTML = `<p class="muted">No selected or filtered classes scheduled on this date.</p>`;
  } else {
    bodyEl.innerHTML = daySessions
      .map(({ session, cls, isSelected, conflicts }) => {
        const col = colorMap.get(cls.courseCode) || COURSE_PALETTE[0];
        const isConflicting = conflicts.length > 0;
        const isFocused = focusClassId === cls.id;
        return `
          <div class="day-modal-item ${isSelected ? "is-selected" : ""} ${isConflicting ? "is-conflict" : ""} ${isFocused ? "is-focused" : ""}" style="--course-accent:${col.accent}; --course-bg:${col.soft}; --course-border:${col.border};">
            <div class="day-modal-item__top">
              <div>
                <span class="day-modal-time">${escapeHtml(formatMinutes12h(session.startMin))} – ${escapeHtml(formatMinutes12h(session.endMin))}</span>
                <span class="pill pill--course" style="background:${col.soft}; color:${col.text}; border-color:${col.border};">${escapeHtml(cls.courseCode)}</span>
                <span class="pill pill--type pill--type-${escapeHtml(cls.classType.toLowerCase())}">${escapeHtml(cls.classType)}</span>
                <strong>${escapeHtml(cls.section || "")}</strong>
                <span class="class-number">#${escapeHtml(cls.classNumber)}</span>
              </div>
              <button
                type="button"
                class="select-toggle ${isSelected ? "is-selected" : ""} ${isConflicting ? "is-conflict" : ""}"
                data-modal-toggle="${escapeHtml(cls.id)}"
                ${isConflicting ? "disabled" : ""}
              >
                ${isSelected ? "✓ Selected" : isConflicting ? "⊘ Clash" : "+ Select"}
              </button>
            </div>
            <div class="day-modal-item__meta">
              <span>📍 ${escapeHtml(session.campus)}${session.location ? ` · <strong>${escapeHtml(session.location)}</strong>` : ""}</span>
              <span class="dot">·</span>
              <span>${escapeHtml(cls.datesSummary)} (${cls.sessions.length} wks)</span>
            </div>
            ${
              isConflicting
                ? `<div class="class-card__conflict-banner"><strong>Time conflict:</strong> Overlaps with ${escapeHtml(formatConflictReason(conflicts))}</div>`
                : ""
            }
          </div>
        `;
      })
      .join("");

    bodyEl.querySelectorAll("[data-modal-toggle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!btn.disabled) toggleClass(btn.dataset.modalToggle);
      });
    });
  }

  modal.hidden = false;
  document.body.classList.add("modal-open");
  modal.querySelector('[role="dialog"]')?.focus();
}

function openSummaryModal() {
  const selected = getSelectedClasses();
  if (!selected.length) return;
  const textarea = document.getElementById("summary-textarea");
  textarea.value = buildTextSummary(selected);
  const modal = document.getElementById("summary-modal");
  modal.hidden = false;
  document.body.classList.add("modal-open");
  modal.querySelector('[role="dialog"]')?.focus();
}

function closeModals() {
  document.getElementById("day-modal").hidden = true;
  document.getElementById("summary-modal").hidden = true;
  document.body.classList.remove("modal-open");
  app.activeDayModal = null;
}

function showToast(message, undoCallback = null) {
  const toast = document.getElementById("toast");
  if (!toast) return;
  clearTimeout(app.toastTimer);
  app.lastUndo = undoCallback;
  toast.innerHTML = `
    <span>${escapeHtml(message)}</span>
    ${undoCallback ? `<button type="button" class="toast-undo-btn" id="toast-undo">Undo</button>` : ""}
  `;
  toast.hidden = false;
  if (undoCallback) {
    toast.querySelector("#toast-undo")?.addEventListener("click", () => {
      toast.hidden = true;
      if (app.lastUndo) {
        const fn = app.lastUndo;
        app.lastUndo = null;
        fn();
      }
    });
  }
  app.toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 5000);
}

init();
