/**
 * localStorage persistence and export formatters (CSV + copyable text summary).
 */

import { toCSV, downloadTextFile } from "./csv.js";

const STORAGE_KEY = "adelaide_psyc_2027_scheduler_v1";

export const DEFAULT_PERSISTED_STATE = {
  selectedCourses: [],
  selectedClassIds: [],
  filters: {
    types: ["Tutorial", "Workshop"],
    term: "ALL",
    campus: "ALL",
    search: "",
    hideConflicts: false,
  },
  viewMode: "list",
  calendarMonth: 1, // Feb 2027 (0-indexed) — Semester 1 start
  showWeekends: false,
  showAvailableOnCalendar: true,
  sortBy: "course",
};

/**
 * Load saved scheduler state from localStorage with safe fallback defaults.
 */
export function loadState() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredCloneSafe(DEFAULT_PERSISTED_STATE);
    const parsed = JSON.parse(raw);
    return {
      ...structuredCloneSafe(DEFAULT_PERSISTED_STATE),
      ...parsed,
      filters: {
        ...DEFAULT_PERSISTED_STATE.filters,
        ...(parsed.filters || {}),
        types: Array.isArray(parsed.filters?.types)
          ? parsed.filters.types
          : [...DEFAULT_PERSISTED_STATE.filters.types],
      },
      selectedCourses: Array.isArray(parsed.selectedCourses) ? parsed.selectedCourses : [],
      selectedClassIds: Array.isArray(parsed.selectedClassIds) ? parsed.selectedClassIds : [],
    };
  } catch {
    return structuredCloneSafe(DEFAULT_PERSISTED_STATE);
  }
}

/**
 * Persist scheduler state to localStorage.
 */
export function saveState(state) {
  try {
    const payload = {
      selectedCourses: [...state.selectedCourses],
      selectedClassIds: [...state.selectedClassIds],
      filters: {
        types: [...state.filters.types],
        term: state.filters.term,
        campus: state.filters.campus,
        search: state.filters.search,
        hideConflicts: Boolean(state.filters.hideConflicts),
      },
      viewMode: state.viewMode,
      calendarMonth: state.calendarMonth,
      showWeekends: Boolean(state.showWeekends),
      showAvailableOnCalendar: Boolean(state.showAvailableOnCalendar),
      sortBy: state.sortBy,
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota or privacy mode errors gracefully
  }
}

export function clearSavedState() {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore
  }
}

function structuredCloneSafe(obj) {
  return JSON.parse(JSON.stringify(obj));
}

/**
 * Export selected classes as an RFC-4180 CSV file.
 *
 * @param {Array<object>} selectedClasses
 */
export function exportSelectedClassesCSV(selectedClasses) {
  const columns = [
    "course_code",
    "course_title",
    "term",
    "class_type",
    "class_number",
    "section",
    "days",
    "times",
    "dates",
    "session_count",
    "total_hours",
    "campus",
    "location",
    "size",
    "course_url",
  ];

  const rows = selectedClasses.map((cls) => ({
    course_code: cls.courseCode,
    course_title: cls.courseTitle,
    term: cls.term,
    class_type: cls.classType,
    class_number: cls.classNumber,
    section: cls.section,
    days: cls.daysSummary,
    times: cls.timesSummary,
    dates: cls.datesSummary,
    session_count: cls.sessions.length,
    total_hours: cls.totalHours.toFixed(2),
    campus: cls.campusesSummary,
    location: cls.locationsSummary,
    size: cls.size,
    course_url: cls.courseUrl,
  }));

  const csvText = toCSV(rows, columns);
  const stamp = new Date().toISOString().slice(0, 10);
  downloadTextFile(`selected_psyc_2027_classes_${stamp}.csv`, csvText);
}

/**
 * Build a readable plain-text summary grouped by Term and Course,
 * suitable for pasting into an email to a course coordinator.
 *
 * @param {Array<object>} selectedClasses
 * @returns {string}
 */
export function buildTextSummary(selectedClasses) {
  if (!selectedClasses.length) {
    return "No classes currently selected.";
  }

  const totalSessions = selectedClasses.reduce((sum, c) => sum + c.sessions.length, 0);
  const totalHours = selectedClasses.reduce((sum, c) => sum + c.totalHours, 0);

  const lines = [
    "Adelaide University 2027 Psychology Teaching Selections",
    `Total: ${selectedClasses.length} class${selectedClasses.length === 1 ? "" : "es"} · ${totalSessions} sessions · ${totalHours.toFixed(1)} hrs`,
    "",
  ];

  // Group by Term -> Course
  const byTerm = new Map();
  for (const cls of selectedClasses) {
    if (!byTerm.has(cls.term)) byTerm.set(cls.term, new Map());
    const byCourse = byTerm.get(cls.term);
    if (!byCourse.has(cls.courseCode)) byCourse.set(cls.courseCode, []);
    byCourse.get(cls.courseCode).push(cls);
  }

  const sortedTerms = [...byTerm.keys()].sort();
  for (const term of sortedTerms) {
    lines.push(`=== ${term} ===`);
    const byCourse = byTerm.get(term);
    const sortedCourses = [...byCourse.keys()].sort();
    for (const code of sortedCourses) {
      const list = byCourse.get(code);
      const title = list[0]?.courseTitle || "";
      lines.push(`${code} — ${title} (${list.length} class${list.length === 1 ? "" : "es"})`);
      for (const cls of list) {
        const loc = cls.locationsSummary
          ? `${cls.campusesSummary} (${cls.locationsSummary})`
          : cls.campusesSummary || "TBA";
        lines.push(
          `  • ${cls.classType} ${cls.section || ""} (#${cls.classNumber}) | ${cls.daysSummary} ${cls.timesSummary} | ${cls.datesSummary} [${cls.sessions.length} wks] | ${loc}`
        );
      }
      lines.push("");
    }
  }

  return lines.join("\n").trim() + "\n";
}
