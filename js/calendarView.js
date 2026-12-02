/**
 * Monthly Calendar View renderer:
 * - Click-through month navigation across 2027 (with quick Semester jumps)
 * - Default Mon–Fri grid with a toggle to show weekends (Mon–Sun)
 * - Dedicated left column displaying Year Week (starting at W1 on Jan 1, 2027)
 *   and Adelaide University Semester Week / Mid-Semester Break / Exam labels
 * - Shows selected classes + optional overlay of available classes from chosen
 *   courses, clickable directly on the calendar to select/deselect
 */

import {
  DAY_SHORT,
  MONTH_NAMES,
  MONTH_SHORT,
  formatConflictReason,
  formatMinutesShort,
  getMonthCalendarWeeks,
} from "./schedule.js";
import { escapeHtml } from "./listView.js";

const MAX_PILLS_PER_DAY = 5;

const DEFAULT_COLOR = {
  accent: "#2563eb",
  soft: "#eff6ff",
  border: "#bfdbfe",
  text: "#1e40af",
};

/**
 * Render Monthly Calendar View into container.
 */
export function renderCalendarView(container, ctx) {
  const {
    year = 2027,
    monthIndex,
    showWeekends,
    showAvailableOnCalendar,
    calendarData,
    selectedCourses,
    filteredClasses,
    selectedClasses,
    selectedClassIds,
    conflictMap,
    courseColors,
    onChangeMonth,
    onToggleWeekends,
    onToggleShowAvailable,
    onToggleClass,
    onOpenDayModal,
  } = ctx;

  const weeks = getMonthCalendarWeeks(year, monthIndex, showWeekends, calendarData);
  const dayHeaders = showWeekends ? DAY_SHORT : DAY_SHORT.slice(0, 5);

  // Build date -> sessions map for this month's visible dates
  const visibleDateSet = new Set();
  for (const w of weeks) {
    for (const d of w.days) visibleDateSet.add(d.iso);
  }

  // Always include all selected classes on the calendar; optionally overlay filtered available classes
  const classesToPlotMap = new Map();
  for (const cls of selectedClasses) {
    classesToPlotMap.set(cls.id, cls);
  }
  if (showAvailableOnCalendar) {
    for (const cls of filteredClasses) {
      if (!classesToPlotMap.has(cls.id)) {
        classesToPlotMap.set(cls.id, cls);
      }
    }
  }

  const sessionsByDate = new Map();
  for (const cls of classesToPlotMap.values()) {
    const isSelected = selectedClassIds.has(cls.id);
    const conflicts = !isSelected ? conflictMap.get(cls.id) || [] : [];
    const isConflicting = conflicts.length > 0;

    for (const s of cls.sessions) {
      if (!visibleDateSet.has(s.date)) continue;
      if (!sessionsByDate.has(s.date)) sessionsByDate.set(s.date, []);
      sessionsByDate.get(s.date).push({
        session: s,
        cls,
        isSelected,
        isConflicting,
        conflicts,
      });
    }
  }

  // Sort pills within each day: chronological by start time, selected first on ties
  for (const list of sessionsByDate.values()) {
    list.sort(
      (a, b) =>
        a.session.startMin - b.session.startMin ||
        (a.isSelected === b.isSelected ? 0 : a.isSelected ? -1 : 1) ||
        a.cls.courseCode.localeCompare(b.cls.courseCode) ||
        a.cls.section.localeCompare(b.cls.section)
    );
  }

  // Count selected sessions in this specific month
  let monthSelectedCount = 0;
  for (const w of weeks) {
    for (const d of w.days) {
      if (!d.inMonth) continue;
      const entries = sessionsByDate.get(d.iso) || [];
      monthSelectedCount += entries.filter((e) => e.isSelected).length;
    }
  }

  const monthOptions = MONTH_NAMES.map(
    (name, idx) => `<option value="${idx}" ${idx === monthIndex ? "selected" : ""}>${name} ${year}</option>`
  ).join("");

  const html = `
    <div class="cal-toolbar">
      <div class="cal-toolbar__nav">
        <button type="button" class="btn btn--secondary btn--sm" id="cal-prev-btn" ${monthIndex <= 0 ? "disabled" : ""} aria-label="Previous month">
          ‹ Prev
        </button>
        <select id="cal-month-select" class="cal-month-select" aria-label="Select month">
          ${monthOptions}
        </select>
        <button type="button" class="btn btn--secondary btn--sm" id="cal-next-btn" ${monthIndex >= 11 ? "disabled" : ""} aria-label="Next month">
          Next ›
        </button>
        <div class="cal-quick-jumps">
          <button type="button" class="chip-btn ${monthIndex === 1 ? "is-active" : ""}" data-jump-month="1">S1 Start (Feb)</button>
          <button type="button" class="chip-btn ${monthIndex === 3 ? "is-active" : ""}" data-jump-month="3">S1 Break (Apr)</button>
          <button type="button" class="chip-btn ${monthIndex === 7 ? "is-active" : ""}" data-jump-month="7">S2 Start (Aug)</button>
          <button type="button" class="chip-btn ${monthIndex === 8 ? "is-active" : ""}" data-jump-month="8">S2 Break (Sep)</button>
        </div>
      </div>

      <div class="cal-toolbar__toggles">
        <label class="toggle-check" title="Overlay unselected classes from your chosen courses so you can click directly on the calendar to select them">
          <input type="checkbox" id="cal-show-avail" ${showAvailableOnCalendar ? "checked" : ""} />
          <span>Show available classes</span>
        </label>
        <label class="toggle-check" title="Switch between Mon–Fri and Mon–Sun calendar grid">
          <input type="checkbox" id="cal-show-weekends" ${showWeekends ? "checked" : ""} />
          <span>Show weekends</span>
        </label>
      </div>
    </div>

    <div class="cal-legend">
      <span class="cal-legend__item"><span class="legend-swatch legend-swatch--selected"></span>Selected (click to remove)</span>
      ${
        showAvailableOnCalendar
          ? `
        <span class="cal-legend__item"><span class="legend-swatch legend-swatch--available"></span>Available (click to select)</span>
        <span class="cal-legend__item"><span class="legend-swatch legend-swatch--conflict"></span>Conflicting (click for details)</span>
      `
          : ""
      }
      <span class="cal-legend__spacer"></span>
      <span class="cal-legend__month-stat">
        <strong>${monthSelectedCount}</strong> selected session${monthSelectedCount === 1 ? "" : "s"} in ${MONTH_NAMES[monthIndex]}
      </span>
    </div>

    ${
      selectedCourses.size === 0 && selectedClasses.length === 0
        ? `<div class="cal-hint-banner">Select courses from the left sidebar to overlay available 2027 classes directly on this calendar.</div>`
        : ""
    }

    <div class="cal-grid-wrap">
      <div class="cal-grid ${showWeekends ? "cal-grid--7" : "cal-grid--5"}" role="grid" aria-label="${MONTH_NAMES[monthIndex]} ${year} schedule">
        <div class="cal-header-row" role="row">
          <div class="cal-week-col cal-week-col--header" role="columnheader" title="Year week (W1 starts 1 Jan 2027) and Adelaide University semester week">
            <span>Yr / Sem</span>
          </div>
          ${dayHeaders
            .map(
              (d, idx) =>
                `<div class="cal-day-header ${idx >= 5 ? "is-weekend" : ""}" role="columnheader">${d}</div>`
            )
            .join("")}
        </div>

        ${weeks
          .map((week) => {
            const meta = week.meta || {};
            const kindClass = meta.kind ? `cal-week-row--${meta.kind}` : "";
            const semBadge = meta.shortLabel
              ? `<span class="sem-week-badge sem-week-badge--${escapeHtml(meta.kind || "default")}" title="${escapeHtml(meta.fullLabel || meta.shortLabel)}">${escapeHtml(meta.shortLabel)}</span>`
              : `<span class="sem-week-empty">—</span>`;

            return `
              <div class="cal-week-row ${kindClass}" role="row">
                <div class="cal-week-col" role="rowheader" title="Year Week ${meta.yearWeek || ""}${meta.fullLabel ? ` · ${escapeHtml(meta.fullLabel)}` : ""}">
                  <span class="year-week-num">W${meta.yearWeek ?? ""}</span>
                  ${semBadge}
                </div>
                ${week.days
                  .map((day) => renderDayCell(day, sessionsByDate.get(day.iso) || [], courseColors))
                  .join("")}
              </div>
            `;
          })
          .join("")}
      </div>
    </div>
  `;

  container.innerHTML = html;

  // Bind navigation and toggles
  container.querySelector("#cal-prev-btn")?.addEventListener("click", () => {
    if (monthIndex > 0) onChangeMonth(monthIndex - 1);
  });
  container.querySelector("#cal-next-btn")?.addEventListener("click", () => {
    if (monthIndex < 11) onChangeMonth(monthIndex + 1);
  });
  container.querySelector("#cal-month-select")?.addEventListener("change", (e) => {
    onChangeMonth(Number(e.target.value));
  });
  container.querySelectorAll("[data-jump-month]").forEach((btn) => {
    btn.addEventListener("click", () => onChangeMonth(Number(btn.dataset.jumpMonth)));
  });
  container.querySelector("#cal-show-weekends")?.addEventListener("change", (e) => {
    onToggleWeekends(e.target.checked);
  });
  container.querySelector("#cal-show-avail")?.addEventListener("change", (e) => {
    onToggleShowAvailable(e.target.checked);
  });

  // Bind pill clicks: non-conflicting pills directly toggle class selection; conflicting pills open day details
  container.querySelectorAll("[data-cal-pill-class]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const classId = btn.dataset.calPillClass;
      const isConflict = btn.dataset.calConflict === "true";
      const dateIso = btn.dataset.calDate;
      if (isConflict) {
        onOpenDayModal(dateIso, classId);
      } else {
        onToggleClass(classId);
      }
    });
  });

  // Bind day header / +N more clicks to open Day Detail modal
  container.querySelectorAll("[data-open-day]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      onOpenDayModal(el.dataset.openDay, null);
    });
  });
}

function renderDayCell(day, entries, courseColors) {
  const isWeekend = day.weekday >= 5;
  const dateLabel =
    day.dayOfMonth === 1
      ? `${day.dayOfMonth} ${MONTH_SHORT[day.monthIndex]}`
      : String(day.dayOfMonth);

  const visibleEntries = entries.slice(0, MAX_PILLS_PER_DAY);
  const overflowCount = Math.max(0, entries.length - MAX_PILLS_PER_DAY);

  const pillsHtml = visibleEntries
    .map(({ session, cls, isSelected, isConflicting, conflicts }) => {
      const color = courseColors.get(cls.courseCode) || DEFAULT_COLOR;
      const startStr = formatMinutesShort(session.startMin);
      const shortLoc = shortenLocation(session.location, session.campus);
      const conflictNote = isConflicting ? `CLASH: ${formatConflictReason(conflicts)}` : "";
      const titleTip = [
        `${cls.courseCode} ${cls.section || cls.classType} (#${cls.classNumber})`,
        `${cls.classType} · ${cls.timesSummary}`,
        `${session.campus}${session.location ? ` — ${session.location}` : ""}`,
        isSelected
          ? "Selected — click to remove"
          : isConflicting
            ? conflictNote
            : "Available — click to select",
      ].join("\n");

      const stateCls = isSelected
        ? "cal-pill--selected"
        : isConflicting
          ? "cal-pill--conflict"
          : "cal-pill--available";

      return `
        <button
          type="button"
          class="cal-pill ${stateCls}"
          style="--course-accent:${color.accent}; --course-bg:${color.soft}; --course-border:${color.border}; --course-text:${color.text};"
          data-cal-pill-class="${escapeHtml(cls.id)}"
          data-cal-conflict="${isConflicting ? "true" : "false"}"
          data-cal-date="${escapeHtml(day.iso)}"
          title="${escapeHtml(titleTip)}"
        >
          <span class="cal-pill__top">
            <span class="cal-pill__time">${escapeHtml(startStr)}</span>
            <span class="cal-pill__code">${escapeHtml(cls.courseCode.replace(/^PSYC\s+/i, ""))}</span>
            <span class="cal-pill__sec">${escapeHtml(cls.section || cls.classType.slice(0, 2))}</span>
            <span class="cal-pill__mark">${isSelected ? "✓" : isConflicting ? "⊘" : "+"}</span>
          </span>
          ${
            shortLoc
              ? `<span class="cal-pill__loc">${escapeHtml(shortLoc)}</span>`
              : ""
          }
        </button>
      `;
    })
    .join("");

  return `
    <div
      class="cal-day-cell ${day.inMonth ? "" : "is-outside"} ${isWeekend ? "is-weekend" : ""}"
      role="gridcell"
      data-date="${escapeHtml(day.iso)}"
    >
      <button
        type="button"
        class="cal-day-cell__header"
        data-open-day="${escapeHtml(day.iso)}"
        title="View all classes on ${escapeHtml(day.iso)}"
      >
        <span class="cal-day-num">${escapeHtml(dateLabel)}</span>
        ${
          entries.length > 0
            ? `<span class="cal-day-count" title="${entries.length} class session(s)">${entries.length}</span>`
            : ""
        }
      </button>
      <div class="cal-day-pills">
        ${pillsHtml}
        ${
          overflowCount > 0
            ? `<button type="button" class="cal-more-btn" data-open-day="${escapeHtml(day.iso)}">+${overflowCount} more</button>`
            : ""
        }
      </div>
    </div>
  `;
}

function shortenLocation(location, campus) {
  if (location) {
    if (location.toLowerCase().includes("online")) return "Online";
    // Keep concise building/room e.g. "Helen Mayo South, S127" -> "HMS S127" or room part + short bldg
    if (location.length <= 22) return location;
    const parts = location.split(",").map((p) => p.trim());
    if (parts.length >= 2) {
      const bldg = parts[0].length > 14 ? parts[0].slice(0, 13) + "…" : parts[0];
      return `${bldg}, ${parts[1]}`;
    }
    return location.slice(0, 21) + "…";
  }
  if (campus) {
    if (campus.toLowerCase().includes("online")) return "Online";
    if (campus.includes("City Campus East")) return "City East";
    if (campus.includes("City Campus West")) return "City West";
    if (campus.includes("Magill")) return "Magill";
    return campus;
  }
  return "";
}
