import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseCSV, toCSV } from "../js/csv.js";
import {
  buildCatalogFromRows,
  buildConflictMap,
  expandBlockDates,
  formatConflictReason,
  getMonthCalendarWeeks,
  getYearWeek2027,
  timesOverlap,
} from "../js/schedule.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const csvText = fs.readFileSync(path.join(ROOT, "data/psyc_2027_classes.csv"), "utf-8");
const calendarData = JSON.parse(
  fs.readFileSync(path.join(ROOT, "data/calendar_2027.json"), "utf-8")
);

test("CSV parser handles quoted commas, escaped quotes, and CRLF", () => {
  const sample = 'a,b,c\r\n"Helen Mayo South, S127","say ""hi""",123\r\nplain,ok,456\n';
  const parsed = parseCSV(sample);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].a, "Helen Mayo South, S127");
  assert.equal(parsed[0].b, 'say "hi"');
  assert.equal(parsed[0].c, "123");
  const roundtrip = parseCSV(toCSV(parsed, ["a", "b", "c"]));
  assert.deepEqual(roundtrip, parsed);
});

test("Real 2027 PSYC CSV loads cleanly and expands PSYC 3007 TU15 (#26681) across mid-semester break", () => {
  const rows = parseCSV(csvText);
  assert.ok(rows.length > 900, `Expected >900 rows, got ${rows.length}`);

  const catalog = buildCatalogFromRows(rows);
  assert.ok(catalog.courses.length >= 70, `Expected >=70 courses, got ${catalog.courses.length}`);

  const tu15 = catalog.classById.get("PSYC 3007|Semester 1|26681");
  assert.ok(tu15, "PSYC 3007 Semester 1 class 26681 should exist");
  assert.equal(tu15.section, "TU15");
  assert.equal(tu15.classType, "Tutorial");
  assert.equal(tu15.locationsSummary, "Helen Mayo South, S127");
  assert.equal(tu15.campusesSummary, "Adelaide City Campus East");
  // 8 Fridays before break (26 Feb .. 16 Apr) + 4 Fridays after break (7 May .. 28 May) = 12
  assert.equal(tu15.sessions.length, 12);
  assert.equal(tu15.sessions[0].date, "2027-02-26");
  assert.equal(tu15.sessions[7].date, "2027-04-16");
  assert.equal(tu15.sessions[8].date, "2027-05-07");
  assert.equal(tu15.sessions[11].date, "2027-05-28");
  assert.ok(!tu15.sessions.some((s) => s.date === "2027-04-23" || s.date === "2027-04-30"));
});

test("expandBlockDates supports multi-day intensive classes", () => {
  const dates = expandBlockDates("2027-01-11", "2027-01-17", "Monday, Wednesday, Friday");
  assert.deepEqual(dates, ["2027-01-11", "2027-01-13", "2027-01-15"]);
});

test("Year Week starts at 1 on Jan 1, 2027 and aligns with Semester 1 & Semester 2 calendar", () => {
  assert.equal(getYearWeek2027("2027-01-01"), 1);
  assert.equal(getYearWeek2027("2027-01-03"), 1);
  assert.equal(getYearWeek2027("2027-01-04"), 2);
  assert.equal(getYearWeek2027("2027-02-22"), 9);

  // Feb 2027: W9 should be S1 W1
  const febWeeks = getMonthCalendarWeeks(2027, 1, false, calendarData);
  const w9 = febWeeks.find((w) => w.meta.yearWeek === 9);
  assert.ok(w9, "Week 9 should appear in Feb 2027");
  assert.equal(w9.meta.shortLabel, "S1 W1");

  // May 2027 starts on Saturday May 1; in Mon-Fri view, first row should be Mon 3 May (W19 / S1 W9)
  const mayWeekdays = getMonthCalendarWeeks(2027, 4, false, calendarData);
  assert.equal(mayWeekdays[0].mondayIso, "2027-05-03");
  assert.equal(mayWeekdays[0].meta.yearWeek, 19);
  assert.equal(mayWeekdays[0].meta.shortLabel, "S1 W9");
  assert.equal(mayWeekdays[0].days.length, 5);

  // In Mon-Sun view, May 2027 starts on W18 (Apr 26 - May 2, containing Sat May 1 & Sun May 2)
  const mayAllDays = getMonthCalendarWeeks(2027, 4, true, calendarData);
  assert.equal(mayAllDays[0].mondayIso, "2027-04-26");
  assert.equal(mayAllDays[0].meta.shortLabel, "S1 Break");
  assert.equal(mayAllDays[0].days.length, 7);

  // Aug 2027: Mon 2 Aug = W32 / S2 W1
  const augWeekdays = getMonthCalendarWeeks(2027, 7, false, calendarData);
  assert.equal(augWeekdays[0].mondayIso, "2027-08-02");
  assert.equal(augWeekdays[0].meta.yearWeek, 32);
  assert.equal(augWeekdays[0].meta.shortLabel, "S2 W1");
});

test("Conflict engine catches exact date/time overlaps while permitting adjacent & different-term classes", () => {
  assert.equal(timesOverlap(550, 600, 600, 660), false); // 9:10-10:00 vs 10:00-11:00
  assert.equal(timesOverlap(550, 600, 570, 630), true); // 9:10-10:00 vs 9:30-10:30

  const syntheticRows = [
    {
      course_code: "PSYC 1000",
      course_title: "Intro",
      level: "Undergraduate",
      term: "Semester 1",
      campus_group: "City East",
      class_type: "Tutorial",
      class_number: "10001",
      section: "TU01",
      start_date: "2027-02-26",
      end_date: "2027-03-12",
      day_of_week: "Friday",
      start_time: "09:10",
      end_time: "10:00",
      duration_mins: "50",
      session_campus: "City East",
      location: "Room A",
    },
    {
      // Overlaps 10001 on all 3 Fridays (9:30-10:30 overlaps 9:10-10:00)
      course_code: "PSYC 3007",
      course_title: "Methods",
      level: "Undergraduate",
      term: "Semester 1",
      campus_group: "City East",
      class_type: "Tutorial",
      class_number: "20001",
      section: "TU02",
      start_date: "2027-02-26",
      end_date: "2027-03-12",
      day_of_week: "Friday",
      start_time: "09:30",
      end_time: "10:30",
      duration_mins: "60",
      session_campus: "City East",
      location: "Room B",
    },
    {
      // Back-to-back after 10001 (10:00-11:00) -> NO conflict
      course_code: "PSYC 3007",
      course_title: "Methods",
      level: "Undergraduate",
      term: "Semester 1",
      campus_group: "City East",
      class_type: "Tutorial",
      class_number: "20002",
      section: "TU03",
      start_date: "2027-02-26",
      end_date: "2027-03-12",
      day_of_week: "Friday",
      start_time: "10:00",
      end_time: "11:00",
      duration_mins: "60",
      session_campus: "City East",
      location: "Room C",
    },
    {
      // Same day & time, but in Semester 2 -> NO conflict
      course_code: "PSYC 2000",
      course_title: "Sem 2 Course",
      level: "Undergraduate",
      term: "Semester 2",
      campus_group: "City East",
      class_type: "Tutorial",
      class_number: "30001",
      section: "TU01",
      start_date: "2027-08-06",
      end_date: "2027-08-20",
      day_of_week: "Friday",
      start_time: "09:10",
      end_time: "10:00",
      duration_mins: "50",
      session_campus: "City East",
      location: "Room D",
    },
  ];

  const cat = buildCatalogFromRows(syntheticRows);
  const selected = new Set(["PSYC 1000|Semester 1|10001"]);
  const conflicts = buildConflictMap(cat.classes, selected);

  assert.ok(conflicts.has("PSYC 3007|Semester 1|20001"), "Overlapping class must conflict");
  assert.equal(conflicts.get("PSYC 3007|Semester 1|20001")[0].dates.length, 3);
  const msg = formatConflictReason(conflicts.get("PSYC 3007|Semester 1|20001"));
  assert.match(msg, /PSYC 1000 TU01 \(#10001\)/);
  assert.match(msg, /3 dates/);

  assert.equal(conflicts.has("PSYC 3007|Semester 1|20002"), false, "Back-to-back should not conflict");
  assert.equal(conflicts.has("PSYC 2000|Semester 2|30001"), false, "Sem 2 should not conflict with Sem 1");
});
