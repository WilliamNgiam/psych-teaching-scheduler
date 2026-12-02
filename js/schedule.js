/**
 * Core scheduling engine:
 * - Timezone-safe ISO date helpers
 * - Year Week (W1 = week containing 1 Jan 2027) & Semester Week metadata
 * - Grouping CSV rows into atomic classes & expanding recurring/multi-day sessions
 * - Exact date-level overlap conflict detection
 */

export const DAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

export const DAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const DAY_NAME_TO_IDX = {
  monday: 0,
  mon: 0,
  tuesday: 1,
  tue: 1,
  tues: 1,
  wednesday: 2,
  wed: 2,
  thursday: 3,
  thu: 3,
  thur: 3,
  thurs: 3,
  friday: 4,
  fri: 4,
  saturday: 5,
  sat: 5,
  sunday: 6,
  sun: 6,
};

const MS_PER_DAY = 86400000;
const YEAR_2027_W1_MONDAY_UTC = Date.UTC(2026, 11, 28); // Mon 28 Dec 2026 (week containing Fri 1 Jan 2027)

// ---------------------------------------------------------------------------
// Timezone-safe ISO date utilities (all UTC midnight)
// ---------------------------------------------------------------------------

export function parseIsoToUtcMs(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function utcMsToIso(ms) {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function addDaysIso(iso, days) {
  const ms = parseIsoToUtcMs(iso);
  if (ms === null) return "";
  return utcMsToIso(ms + days * MS_PER_DAY);
}

/**
 * Return Monday-based weekday index: 0 = Monday ... 6 = Sunday.
 */
export function weekdayIndex(iso) {
  const ms = parseIsoToUtcMs(iso);
  if (ms === null) return -1;
  const jsDay = new Date(ms).getUTCDay(); // 0 = Sun ... 6 = Sat
  return (jsDay + 6) % 7;
}

export function getMondayOfWeek(iso) {
  const idx = weekdayIndex(iso);
  if (idx < 0) return "";
  return addDaysIso(iso, -idx);
}

/**
 * Year week number for 2027 where Week 1 is the Mon–Sun week containing 1 Jan 2027.
 */
export function getYearWeek2027(iso) {
  const monIso = getMondayOfWeek(iso);
  const monMs = parseIsoToUtcMs(monIso);
  if (monMs === null) return null;
  const diffWeeks = Math.floor((monMs - YEAR_2027_W1_MONDAY_UTC) / (7 * MS_PER_DAY));
  if (diffWeeks < 0) return null;
  return diffWeeks + 1;
}

/**
 * Look up week metadata (Year Week + Adelaide University Semester Week / Break / Exam).
 */
export function getWeekMeta(mondayIso, calendarData) {
  const fromCal = calendarData?.weeks?.[mondayIso];
  if (fromCal) return fromCal;
  return {
    yearWeek: getYearWeek2027(mondayIso),
    monday: mondayIso,
    sunday: addDaysIso(mondayIso, 6),
    term: null,
    shortLabel: "",
    fullLabel: "",
    kind: null,
    semesterWeek: null,
  };
}

/**
 * Build week rows for a monthly calendar view.
 *
 * @param {number} year e.g. 2027
 * @param {number} monthIndex 0 = Jan ... 11 = Dec
 * @param {boolean} showWeekends false = Mon–Fri (5 cols), true = Mon–Sun (7 cols)
 * @param {object} calendarData loaded data/calendar_2027.json
 */
export function getMonthCalendarWeeks(year, monthIndex, showWeekends, calendarData) {
  const firstIso = utcMsToIso(Date.UTC(year, monthIndex, 1));
  const lastIso = utcMsToIso(Date.UTC(year, monthIndex + 1, 0));
  const startMon = getMondayOfWeek(firstIso);
  const endMon = getMondayOfWeek(lastIso);

  const dayCount = showWeekends ? 7 : 5;
  const weeks = [];
  let curMon = startMon;

  while (curMon <= endMon) {
    const days = [];
    let hasInMonthVisibleDay = false;
    for (let i = 0; i < dayCount; i++) {
      const iso = addDaysIso(curMon, i);
      const ms = parseIsoToUtcMs(iso);
      const d = new Date(ms);
      const inMonth = d.getUTCFullYear() === year && d.getUTCMonth() === monthIndex;
      if (inMonth) hasInMonthVisibleDay = true;
      days.push({
        iso,
        dayOfMonth: d.getUTCDate(),
        monthIndex: d.getUTCMonth(),
        year: d.getUTCFullYear(),
        weekday: i,
        inMonth,
      });
    }

    if (hasInMonthVisibleDay) {
      weeks.push({
        mondayIso: curMon,
        meta: getWeekMeta(curMon, calendarData),
        days,
      });
    }
    curMon = addDaysIso(curMon, 7);
  }

  return weeks;
}

// ---------------------------------------------------------------------------
// Time parsing & formatting
// ---------------------------------------------------------------------------

export function parseHHMM(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec((hhmm || "").trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function formatMinutes12h(mins) {
  if (mins === null || mins === undefined || Number.isNaN(mins)) return "";
  const h24 = Math.floor(mins / 60) % 24;
  const m = mins % 60;
  const ampm = h24 >= 12 ? "pm" : "am";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return m === 0 ? `${h12}${ampm}` : `${h12}:${String(m).padStart(2, "0")}${ampm}`;
}

export function formatMinutesShort(mins) {
  if (mins === null || mins === undefined || Number.isNaN(mins)) return "";
  const h24 = Math.floor(mins / 60) % 24;
  const m = mins % 60;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const suffix = h24 >= 12 ? "p" : "a";
  return m === 0 ? `${h12}${suffix}` : `${h12}:${String(m).padStart(2, "0")}${suffix}`;
}

export function formatIsoShortDate(iso) {
  const ms = parseIsoToUtcMs(iso);
  if (ms === null) return iso || "";
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTH_SHORT[d.getUTCMonth()]}`;
}

export function formatIsoFullDate(iso) {
  const ms = parseIsoToUtcMs(iso);
  if (ms === null) return iso || "";
  const d = new Date(ms);
  const wd = DAY_SHORT[(d.getUTCDay() + 6) % 7];
  return `${wd} ${d.getUTCDate()} ${MONTH_SHORT[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

// ---------------------------------------------------------------------------
// Expanding CSV rows into atomic classes & dated sessions
// ---------------------------------------------------------------------------

export function parseWeekdayList(dayOfWeekStr) {
  if (!dayOfWeekStr) return [];
  const out = [];
  for (const part of dayOfWeekStr.split(/[,&/]+/)) {
    const idx = DAY_NAME_TO_IDX[part.trim().toLowerCase()];
    if (idx !== undefined && !out.includes(idx)) {
      out.push(idx);
    }
  }
  return out;
}

/**
 * Expand a single CSV schedule block into concrete ISO dates.
 */
export function expandBlockDates(startIso, endIso, dayOfWeekStr) {
  const startMs = parseIsoToUtcMs(startIso);
  const endMs = parseIsoToUtcMs(endIso || startIso);
  if (startMs === null || endMs === null || endMs < startMs) return [];

  const allowedWeekdays = parseWeekdayList(dayOfWeekStr);
  const dates = [];
  for (let ms = startMs; ms <= endMs; ms += MS_PER_DAY) {
    const iso = utcMsToIso(ms);
    if (allowedWeekdays.length === 0 || allowedWeekdays.includes(weekdayIndex(iso))) {
      dates.push(iso);
    }
  }
  return dates;
}

function uniqueOrdered(arr) {
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    if (item && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

/**
 * Build the complete structured catalog from parsed CSV row objects.
 *
 * @param {Array<Record<string, string>>} rows
 */
export function buildCatalogFromRows(rows) {
  const classMap = new Map();

  for (const row of rows) {
    const courseCode = (row.course_code || "").trim();
    if (!courseCode) continue;
    const term = (row.term || "Unknown").trim();
    const classNumber = (row.class_number || "").trim();
    const section = (row.section || "").trim();
    const classType = (row.class_type || "Other").trim();

    const id = classNumber
      ? `${courseCode}|${term}|${classNumber}`
      : `${courseCode}|${term}|${classType}|${section}`;

    if (!classMap.has(id)) {
      classMap.set(id, {
        id,
        courseCode,
        courseTitle: (row.course_title || "").trim(),
        level: (row.level || "").trim(),
        term,
        campusGroup: (row.campus_group || "").trim(),
        enrolmentGroup: (row.enrolment_group || "").trim(),
        classType,
        classTypeRaw: (row.class_type_raw || classType).trim(),
        classNumber,
        section,
        size: (row.size || "").trim(),
        courseUrl: (row.course_url || "").trim(),
        blocks: [],
        sessions: [],
      });
    }

    const cls = classMap.get(id);
    const startMin = parseHHMM(row.start_time);
    const endMin = parseHHMM(row.end_time);
    const durationMins = row.duration_mins
      ? Number(row.duration_mins)
      : startMin !== null && endMin !== null
        ? Math.max(0, endMin - startMin)
        : 0;

    const block = {
      datesRaw: (row.dates_raw || "").trim(),
      startDate: (row.start_date || "").trim(),
      endDate: (row.end_date || "").trim(),
      dayOfWeek: (row.day_of_week || "").trim(),
      timeRaw: (row.time_raw || "").trim(),
      startTime: (row.start_time || "").trim(),
      endTime: (row.end_time || "").trim(),
      startMin,
      endMin,
      durationMins,
      campus: (row.session_campus || row.campus_group || "").trim(),
      location: (row.location || "").trim(),
    };
    cls.blocks.push(block);

    if (block.startDate && block.startMin !== null && block.endMin !== null) {
      const dates = expandBlockDates(block.startDate, block.endDate, block.dayOfWeek);
      for (const date of dates) {
        cls.sessions.push({
          classId: id,
          courseCode: cls.courseCode,
          courseTitle: cls.courseTitle,
          term: cls.term,
          classType: cls.classType,
          classNumber: cls.classNumber,
          section: cls.section,
          date,
          weekday: weekdayIndex(date),
          startMin: block.startMin,
          endMin: block.endMin,
          startTime: block.startTime,
          endTime: block.endTime,
          durationMins: block.durationMins,
          campus: block.campus,
          location: block.location,
        });
      }
    }
  }

  // Finalize class summaries, deduplicate sessions, and organize courses
  const classes = [];
  const courseMap = new Map();

  for (const cls of classMap.values()) {
    // Deduplicate sessions by date+startMin+endMin
    const seenSess = new Set();
    const dedupSessions = [];
    for (const s of cls.sessions) {
      const key = `${s.date}|${s.startMin}|${s.endMin}`;
      if (!seenSess.has(key)) {
        seenSess.add(key);
        dedupSessions.push(s);
      }
    }
    dedupSessions.sort((a, b) => a.date.localeCompare(b.date) || a.startMin - b.startMin);
    cls.sessions = dedupSessions;

    // Build human-readable summaries
    const days = uniqueOrdered(
      cls.blocks.flatMap((b) => parseWeekdayList(b.dayOfWeek).map((idx) => DAY_NAMES[idx]))
    );
    const shortDays = uniqueOrdered(
      cls.blocks.flatMap((b) => parseWeekdayList(b.dayOfWeek).map((idx) => DAY_SHORT[idx]))
    );
    const times = uniqueOrdered(
      cls.blocks
        .filter((b) => b.startMin !== null && b.endMin !== null)
        .map((b) => `${formatMinutes12h(b.startMin)} – ${formatMinutes12h(b.endMin)}`)
    );
    const dateSpans = uniqueOrdered(
      cls.blocks.map((b) => {
        if (b.datesRaw) return b.datesRaw;
        if (b.startDate && b.endDate && b.startDate !== b.endDate) {
          return `${formatIsoShortDate(b.startDate)} – ${formatIsoShortDate(b.endDate)}`;
        }
        return b.startDate ? formatIsoShortDate(b.startDate) : "";
      })
    );
    const campuses = uniqueOrdered(cls.blocks.map((b) => b.campus));
    const locations = uniqueOrdered(cls.blocks.map((b) => b.location));

    cls.daysSummary = days.length === 1 ? days[0] : shortDays.join(", ") || "TBA";
    cls.timesSummary = times.join(", ") || "TBA";
    cls.datesSummary = dateSpans.join(", ") || "TBA";
    cls.campuses = campuses;
    cls.campusesSummary = campuses.join(" / ") || "TBA";
    cls.locations = locations;
    cls.locationsSummary = locations.join(" / ");
    cls.totalHours = cls.sessions.reduce((sum, s) => sum + s.durationMins / 60, 0);
    cls.hasSchedule = cls.sessions.length > 0;
    cls.firstDayIndex =
      cls.sessions.length > 0
        ? cls.sessions[0].weekday
        : parseWeekdayList(cls.blocks[0]?.dayOfWeek || "")[0] ?? 99;
    cls.firstStartMin =
      cls.sessions.length > 0 ? cls.sessions[0].startMin : cls.blocks[0]?.startMin ?? 9999;

    classes.push(cls);

    if (!courseMap.has(cls.courseCode)) {
      courseMap.set(cls.courseCode, {
        courseCode: cls.courseCode,
        courseTitle: cls.courseTitle,
        level: cls.level,
        courseUrl: cls.courseUrl,
        terms: [],
        campuses: [],
        classTypes: [],
        classes: [],
      });
    }
    const course = courseMap.get(cls.courseCode);
    course.classes.push(cls);
  }

  classes.sort(
    (a, b) =>
      a.courseCode.localeCompare(b.courseCode) ||
      a.term.localeCompare(b.term) ||
      a.classType.localeCompare(b.classType) ||
      a.section.localeCompare(b.section) ||
      a.classNumber.localeCompare(b.classNumber)
  );

  const courses = [...courseMap.values()].sort((a, b) => a.courseCode.localeCompare(b.courseCode));
  for (const c of courses) {
    c.terms = uniqueOrdered(c.classes.map((x) => x.term)).sort();
    c.campuses = uniqueOrdered(c.classes.flatMap((x) => x.campuses)).sort();
    c.classTypes = uniqueOrdered(c.classes.map((x) => x.classType)).sort();
    c.classCount = c.classes.length;
  }

  const classById = new Map(classes.map((c) => [c.id, c]));
  const courseByCode = new Map(courses.map((c) => [c.courseCode, c]));

  const allTerms = uniqueOrdered(classes.map((c) => c.term)).sort(termSortOrder);
  const allCampuses = uniqueOrdered(classes.flatMap((c) => c.campuses)).sort();
  const allClassTypes = uniqueOrdered(classes.map((c) => c.classType)).sort(classTypeSortOrder);

  return {
    classes,
    courses,
    classById,
    courseByCode,
    allTerms,
    allCampuses,
    allClassTypes,
  };
}

function termSortOrder(a, b) {
  const rank = {
    Summer: 1,
    "Term 1": 2,
    "Semester 1": 3,
    Winter: 4,
    "Semester 2": 5,
    "Full Year": 6,
  };
  return (rank[a] || 99) - (rank[b] || 99) || a.localeCompare(b);
}

function classTypeSortOrder(a, b) {
  const rank = { Tutorial: 1, Workshop: 2, Practical: 3, Seminar: 4 };
  return (rank[a] || 99) - (rank[b] || 99) || a.localeCompare(b);
}

// ---------------------------------------------------------------------------
// Conflict detection engine
// ---------------------------------------------------------------------------

/**
 * Return true if two intervals [aStart, aEnd) and [bStart, bEnd) strictly overlap.
 * Adjacent classes (e.g. 9:10–10:00 followed by 10:00–11:00) do NOT overlap.
 */
export function timesOverlap(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

/**
 * Build a fast map from classId -> array of conflict descriptors against
 * the currently selected classes.
 *
 * @param {Array<object>} classes
 * @param {Set<string>} selectedClassIds
 * @returns {Map<string, Array<{ withClass: object, dates: string[], sampleSession: object }>>}
 */
export function buildConflictMap(classes, selectedClassIds) {
  const byDate = new Map();
  const classById = new Map();

  for (const cls of classes) {
    classById.set(cls.id, cls);
    if (!selectedClassIds.has(cls.id)) continue;
    for (const s of cls.sessions) {
      if (!byDate.has(s.date)) byDate.set(s.date, []);
      byDate.get(s.date).push(s);
    }
  }

  const conflictMap = new Map();

  for (const cls of classes) {
    if (!cls.sessions.length) continue;
    const clashByOtherId = new Map();

    for (const s of cls.sessions) {
      const others = byDate.get(s.date);
      if (!others) continue;
      for (const other of others) {
        if (other.classId === cls.id) continue;
        if (timesOverlap(s.startMin, s.endMin, other.startMin, other.endMin)) {
          if (!clashByOtherId.has(other.classId)) {
            clashByOtherId.set(other.classId, {
              withClass: classById.get(other.classId),
              dates: [],
              sampleSession: other,
            });
          }
          const entry = clashByOtherId.get(other.classId);
          if (!entry.dates.includes(s.date)) {
            entry.dates.push(s.date);
          }
        }
      }
    }

    if (clashByOtherId.size > 0) {
      conflictMap.set(cls.id, [...clashByOtherId.values()]);
    }
  }

  return conflictMap;
}

/**
 * Format a concise explanation of why a class cannot be selected.
 */
export function formatConflictReason(conflicts) {
  if (!conflicts || conflicts.length === 0) return "";
  return conflicts
    .map((c) => {
      const w = c.withClass;
      const count = c.dates.length;
      const firstDate = formatIsoFullDate(c.dates[0]);
      const timeStr = `${formatMinutes12h(c.sampleSession.startMin)}–${formatMinutes12h(
        c.sampleSession.endMin
      )}`;
      return `${w.courseCode} ${w.section || w.classType} (#${w.classNumber}) · ${count} ${
        count === 1 ? "date" : "dates"
      } (e.g. ${firstDate}, ${timeStr})`;
    })
    .join("; ");
}
