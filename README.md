# Adelaide University 2027 Psychology Teaching Scheduler

A static, browser-only web application (ready for GitHub Pages) to help psychology teaching staff choose courses and build a conflict-free 2027 teaching timetable across Tutorials, Workshops, Practicals, and Seminars.

## Features

- **Real 2027 Adelaide University Timetable Data (`data/psyc_2027_classes.csv`)**: Scraped across all 2027 `PSYCXXXX` undergraduate and postgraduate courses (72 courses with scheduled classes, 452 unique classes, 973 date-block rows across all terms and campuses).
- **Course & Class Selection**: Pick the courses you're teaching into from the searchable sidebar; track total selected classes, per-course counts, session totals, and hours live in the header.
- **Strict Date-Level Conflict Prevention**: Automatically blocks selecting any class that directly overlaps an already-selected class on any calendar date and explains exactly which selected class and dates clash.
- **List View**: Filter by Class Type (defaults to Tutorials & Workshops; Practicals & Seminars available with one click), Term, Campus, Room/Section/Class #, or hide conflicting classes; sort/group by Course, Day/Time, Location, or Section.
- **Monthly Calendar View**:
  - Click month-by-month across 2027 (plus quick jumps to Semester 1/2 start and mid-semester breaks).
  - Dedicated left-hand **Week Column** displaying **Year Week** (starting at `W1` for the week containing 1 Jan 2027) and official Adelaide University **Semester Weeks** (`S1 W1`–`S1 W12`, `S1 Break`, `S2 W1`–`S2 W12`, `S2 Break`, `SWOT`, `Exam`).
  - Default **Mon–Fri** grid with a **Show weekends** toggle (`Mon–Sun`).
  - Optional overlay of available unselected classes from chosen courses so you can click directly on the calendar to select/deselect classes, plus a **Day Detail** modal for busy days.
- **Auto-Save & Export**: Automatically saves selections in `localStorage`, exports selected classes to CSV, and generates a formatted plain-text summary ready to email to course coordinators.

## Running Locally

Start any static HTTP server from the project root:

```bash
python3 -m http.server 8000
```

Then open [http://localhost:8000](http://localhost:8000) in your browser.

## Deploying to GitHub Pages

1. Push this directory to a GitHub repository.
2. In your repository settings, go to **Settings → Pages**.
3. Under **Build and deployment**, select **Deploy from a branch**, choose `main` and `/ (root)`, and click **Save**.
4. No build step is required — GitHub Pages serves `index.html`, `styles.css`, `js/`, and `data/psyc_2027_classes.csv` directly.

## Refreshing the 2027 Scraped Data

Re-run the zero-dependency Python 3 scraper anytime Adelaide University updates its 2027 class timetables:

```bash
python3 scripts/scrape_psyc_2027.py --refresh
```

This updates `data/psyc_2027_classes.csv`, `data/psyc_2027_classes.js`, and `data/scrape_report.json`.

## Running Tests

```bash
node --test tests/schedule.test.mjs
```
