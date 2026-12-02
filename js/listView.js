/**
 * List View renderer:
 * Displays filtered classes for the user's selected courses with clear location,
 * schedule details, selection toggles, and inline conflict explanations.
 */

import { formatConflictReason } from "./schedule.js";

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Render List View into the target container element.
 */
export function renderListView(container, ctx) {
  const {
    selectedCourses,
    filteredClasses,
    selectedClassIds,
    conflictMap,
    courseColors,
    sortBy,
    totalCoursesCount,
    totalClassesCount,
    onToggleClass,
    onChangeSort,
    onQuickSelectCourse,
  } = ctx;

  // Onboarding empty state if user hasn't picked any courses yet
  if (selectedCourses.size === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state__icon" aria-hidden="true">📅</div>
        <h2>Select the courses you're teaching into</h2>
        <p>
          Choose one or more 2027 Psychology courses from the <strong>Courses</strong> panel on the left
          to view their tutorials, workshops, practicals, and seminars, then select classes without any timetable clashes.
        </p>
        <div class="empty-state__stats">
          <span><strong>${totalCoursesCount}</strong> 2027 PSYC courses</span>
          <span>•</span>
          <span><strong>${totalClassesCount}</strong> scheduled classes</span>
          <span>•</span>
          <span>Direct overlap prevention</span>
        </div>
        <div class="empty-state__quick">
          <span class="muted">Quick start examples:</span>
          <button type="button" class="chip-btn" data-quick-course="PSYC 1000">PSYC 1000</button>
          <button type="button" class="chip-btn" data-quick-course="PSYC 2000">PSYC 2000</button>
          <button type="button" class="chip-btn" data-quick-course="PSYC 3007">PSYC 3007</button>
        </div>
      </div>
    `;
    container.querySelectorAll("[data-quick-course]").forEach((btn) => {
      btn.addEventListener("click", () => onQuickSelectCourse(btn.dataset.quickCourse));
    });
    return;
  }

  const shownCount = filteredClasses.length;
  const selectedInShown = filteredClasses.filter((c) => selectedClassIds.has(c.id)).length;
  const conflictInShown = filteredClasses.filter(
    (c) => !selectedClassIds.has(c.id) && conflictMap.has(c.id)
  ).length;

  const toolbarHtml = `
    <div class="view-subheader">
      <div class="view-subheader__counts">
        <span><strong>${shownCount}</strong> class${shownCount === 1 ? "" : "es"} shown</span>
        <span class="dot">·</span>
        <span class="text-success"><strong>${selectedInShown}</strong> selected</span>
        ${
          conflictInShown > 0
            ? `<span class="dot">·</span><span class="text-danger"><strong>${conflictInShown}</strong> conflicting</span>`
            : ""
        }
      </div>
      <div class="sort-control">
        <label for="list-sort-select">Sort / Group:</label>
        <select id="list-sort-select">
          <option value="course" ${sortBy === "course" ? "selected" : ""}>Grouped by Course &amp; Term</option>
          <option value="day" ${sortBy === "day" ? "selected" : ""}>Day &amp; Time</option>
          <option value="location" ${sortBy === "location" ? "selected" : ""}>Campus &amp; Location</option>
          <option value="section" ${sortBy === "section" ? "selected" : ""}>Section / Class #</option>
        </select>
      </div>
    </div>
  `;

  if (shownCount === 0) {
    container.innerHTML =
      toolbarHtml +
      `
      <div class="empty-state empty-state--compact">
        <h3>No classes match the active filters</h3>
        <p>Try widening the Class Type, Term, Campus, or Search filters above (or uncheck "Hide conflicts").</p>
      </div>
    `;
    bindListControls(container, { onToggleClass, onChangeSort });
    return;
  }

  let bodyHtml = "";

  if (sortBy === "course") {
    // Group by Course -> Term
    const groups = new Map();
    for (const cls of filteredClasses) {
      const key = `${cls.courseCode}|||${cls.term}`;
      if (!groups.has(key)) {
        groups.set(key, {
          courseCode: cls.courseCode,
          courseTitle: cls.courseTitle,
          term: cls.term,
          courseUrl: cls.courseUrl,
          items: [],
        });
      }
      groups.get(key).items.push(cls);
    }

    for (const grp of groups.values()) {
      const color = courseColors.get(grp.courseCode) || DEFAULT_COLOR;
      const selCount = grp.items.filter((c) => selectedClassIds.has(c.id)).length;
      const itemsSorted = [...grp.items].sort(
        (a, b) =>
          a.classType.localeCompare(b.classType) ||
          a.firstDayIndex - b.firstDayIndex ||
          a.firstStartMin - b.firstStartMin ||
          a.section.localeCompare(b.section)
      );

      bodyHtml += `
        <section class="course-group">
          <header class="course-group__header" style="--course-accent:${color.accent}; --course-bg:${color.soft}; --course-border:${color.border};">
            <div class="course-group__title-wrap">
              <span class="course-dot" style="background:${color.accent}"></span>
              <h3 class="course-group__code">${escapeHtml(grp.courseCode)}</h3>
              <span class="course-group__name">${escapeHtml(grp.courseTitle)}</span>
              <span class="pill pill--term">${escapeHtml(grp.term)}</span>
            </div>
            <div class="course-group__meta">
              <span class="pill ${selCount > 0 ? "pill--selected-count" : "pill--muted"}">
                ${selCount} / ${grp.items.length} selected
              </span>
              ${
                grp.courseUrl
                  ? `<a class="icon-link" href="${escapeHtml(grp.courseUrl)}" target="_blank" rel="noopener noreferrer" title="Open official Adelaide University course page">Course page ↗</a>`
                  : ""
              }
            </div>
          </header>
          <div class="class-card-list">
            ${itemsSorted.map((cls) => renderClassCard(cls, { selectedClassIds, conflictMap, color, showCourseCode: false })).join("")}
          </div>
        </section>
      `;
    }
  } else {
    const sorted = [...filteredClasses].sort((a, b) => {
      if (sortBy === "day") {
        return (
          a.term.localeCompare(b.term) ||
          a.firstDayIndex - b.firstDayIndex ||
          a.firstStartMin - b.firstStartMin ||
          a.courseCode.localeCompare(b.courseCode)
        );
      }
      if (sortBy === "location") {
        return (
          a.campusesSummary.localeCompare(b.campusesSummary) ||
          a.locationsSummary.localeCompare(b.locationsSummary) ||
          a.firstDayIndex - b.firstDayIndex ||
          a.firstStartMin - b.firstStartMin
        );
      }
      return (
        a.section.localeCompare(b.section) ||
        a.classNumber.localeCompare(b.classNumber) ||
        a.courseCode.localeCompare(b.courseCode)
      );
    });

    bodyHtml = `
      <div class="class-card-list class-card-list--flat">
        ${sorted
          .map((cls) => {
            const color = courseColors.get(cls.courseCode) || DEFAULT_COLOR;
            return renderClassCard(cls, { selectedClassIds, conflictMap, color, showCourseCode: true });
          })
          .join("")}
      </div>
    `;
  }

  container.innerHTML = toolbarHtml + bodyHtml;
  bindListControls(container, { onToggleClass, onChangeSort });
}

function renderClassCard(cls, { selectedClassIds, conflictMap, color, showCourseCode }) {
  const isSelected = selectedClassIds.has(cls.id);
  const conflicts = !isSelected ? conflictMap.get(cls.id) || [] : [];
  const isConflicting = conflicts.length > 0;
  const conflictMsg = isConflicting ? formatConflictReason(conflicts) : "";

  const stateClass = isSelected
    ? "class-card--selected"
    : isConflicting
      ? "class-card--conflict"
      : "";

  const locationDisplay = cls.locationsSummary
    ? `${escapeHtml(cls.campusesSummary)} · <strong>${escapeHtml(cls.locationsSummary)}</strong>`
    : `<strong>${escapeHtml(cls.campusesSummary || "Location TBA")}</strong>`;

  const sessionCountText =
    cls.sessions.length > 0
      ? `${cls.sessions.length} session${cls.sessions.length === 1 ? "" : "s"} (${cls.totalHours.toFixed(1)}h)`
      : "Dates/times TBA";

  return `
    <article
      class="class-card ${stateClass}"
      style="--course-accent:${color.accent}; --course-bg:${color.soft}; --course-border:${color.border};"
      data-class-id="${escapeHtml(cls.id)}"
    >
      <div class="class-card__main">
        <div class="class-card__action">
          <button
            type="button"
            class="select-toggle ${isSelected ? "is-selected" : ""} ${isConflicting ? "is-conflict" : ""}"
            data-toggle-class="${escapeHtml(cls.id)}"
            ${isConflicting ? "disabled" : ""}
            aria-pressed="${isSelected ? "true" : "false"}"
            title="${
              isConflicting
                ? `Cannot select: clashes with ${escapeHtml(conflictMsg)}`
                : isSelected
                  ? "Remove class from my timetable"
                  : "Select class to teach"
            }"
          >
            ${isSelected ? "✓ Selected" : isConflicting ? "⊘ Clash" : "+ Select"}
          </button>
        </div>

        <div class="class-card__identity">
          <div class="class-card__badges">
            ${
              showCourseCode
                ? `<span class="pill pill--course" style="background:${color.soft}; color:${color.text}; border-color:${color.border};">${escapeHtml(cls.courseCode)}</span>`
                : ""
            }
            <span class="pill pill--type pill--type-${escapeHtml(cls.classType.toLowerCase())}">${escapeHtml(cls.classType)}</span>
            <span class="class-section">${escapeHtml(cls.section || "—")}</span>
            <span class="class-number">#${escapeHtml(cls.classNumber || "TBA")}</span>
            ${showCourseCode ? `<span class="pill pill--term-sm">${escapeHtml(cls.term)}</span>` : ""}
            ${cls.size ? `<span class="class-cap" title="Class capacity">Cap ${escapeHtml(cls.size)}</span>` : ""}
          </div>
          <div class="class-card__location">
            <span class="loc-pin" aria-hidden="true">📍</span>
            <span>${locationDisplay}</span>
          </div>
        </div>

        <div class="class-card__schedule">
          <div class="class-card__daytime">
            <span class="day-label">${escapeHtml(cls.daysSummary)}</span>
            <span class="time-label">${escapeHtml(cls.timesSummary)}</span>
          </div>
          <div class="class-card__dates">
            <span>${escapeHtml(cls.datesSummary)}</span>
            <span class="dot">·</span>
            <span>${escapeHtml(sessionCountText)}</span>
          </div>
        </div>
      </div>

      ${
        isConflicting
          ? `
        <div class="class-card__conflict-banner" role="alert">
          <strong>Time conflict:</strong> Overlaps with ${escapeHtml(conflictMsg)}
        </div>
      `
          : ""
      }
    </article>
  `;
}

function bindListControls(container, { onToggleClass, onChangeSort }) {
  const sortSel = container.querySelector("#list-sort-select");
  if (sortSel) {
    sortSel.addEventListener("change", () => onChangeSort(sortSel.value));
  }
  container.querySelectorAll("[data-toggle-class]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.disabled) return;
      onToggleClass(btn.dataset.toggleClass);
    });
  });
}

const DEFAULT_COLOR = {
  accent: "#2563eb",
  soft: "#eff6ff",
  border: "#bfdbfe",
  text: "#1e40af",
};
