#!/usr/bin/env python3
"""
Scrape all 2027 Adelaide University Psychology (PSYCXXXX) courses and export
tutorials, workshops, practicals, and seminars into data/psyc_2027_classes.csv.

Pure Python 3 standard library (no external dependencies required).

Usage:
  python3 scripts/scrape_psyc_2027.py                # Fetch missing pages + parse
  python3 scripts/scrape_psyc_2027.py --parse-only   # Parse from local cache only
  python3 scripts/scrape_psyc_2027.py --refresh      # Re-fetch everything from live site
"""

from __future__ import annotations

import argparse
import concurrent.futures
import csv
import datetime as dt
import html as html_lib
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sys
import time
import urllib.error
import urllib.request
from typing import Dict, List, Optional, Tuple

BASE_URL = "https://adelaide.edu.au"
SITEMAP_URL = f"{BASE_URL}/sitemap.xml"
COURSES_2027_INDEX_URL = f"{BASE_URL}/study/courses/2027/"
CALENDAR_URL = f"{BASE_URL}/students/manage-study/academic-calendar/"

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / "data"
DEFAULT_CACHE_DIR = Path("/tmp/adelaide_2027_cache")

USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
)

# Void HTML elements that never have closing tags
VOID_TAGS = {
    "area", "base", "br", "col", "embed", "hr", "img", "input",
    "link", "meta", "param", "source", "track", "wbr",
}

MONTHS = {
    "jan": 1, "january": 1,
    "feb": 2, "february": 2,
    "mar": 3, "march": 3,
    "apr": 4, "april": 4,
    "may": 5,
    "jun": 6, "june": 6,
    "jul": 7, "july": 7,
    "aug": 8, "august": 8,
    "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10,
    "nov": 11, "november": 11,
    "dec": 12, "december": 12,
}

# Component types to include in the teaching scheduler CSV
INCLUDED_CLASS_TYPES = {"Tutorial", "Workshop", "Practical", "Seminar"}

CSV_COLUMNS = [
    "course_code",
    "course_title",
    "level",
    "term",
    "campus_group",
    "enrolment_group",
    "class_type",
    "class_type_raw",
    "class_number",
    "section",
    "size",
    "dates_raw",
    "start_date",
    "end_date",
    "day_of_week",
    "time_raw",
    "start_time",
    "end_time",
    "duration_mins",
    "session_campus",
    "location",
    "course_url",
]


# ---------------------------------------------------------------------------
# Minimal DOM parser using stdlib HTMLParser
# ---------------------------------------------------------------------------

class Node:
    __slots__ = ("tag", "attrs", "children", "parent", "text_parts")

    def __init__(self, tag: str, attrs: Dict[str, str], parent: Optional["Node"] = None):
        self.tag = tag
        self.attrs = attrs
        self.children: List["Node"] = []
        self.parent = parent
        self.text_parts: List[str] = []

    def classes(self) -> List[str]:
        return self.attrs.get("class", "").split()

    def has_class(self, cls: str) -> bool:
        return cls in self.classes()

    def get_text(self, sep: str = " ") -> str:
        parts: List[str] = []

        def walk(n: Node) -> None:
            for item in n.text_parts:
                parts.append(item)
            for child in n.children:
                if child.tag not in ("script", "style"):
                    walk(child)

        # Preserve interleaving order accurately via ordered children?
        # For our text extraction, we store text nodes as pseudo-nodes with tag='#text'.
        return _collect_text(self, sep)

    def find_all(
        self,
        tag: Optional[str] = None,
        cls: Optional[str] = None,
        id_val: Optional[str] = None,
        recursive: bool = True,
    ) -> List["Node"]:
        out: List[Node] = []
        for child in self.children:
            if child.tag == "#text":
                continue
            match = True
            if tag is not None and child.tag != tag:
                match = False
            if match and cls is not None and not child.has_class(cls):
                match = False
            if match and id_val is not None and child.attrs.get("id") != id_val:
                match = False
            if match:
                out.append(child)
            if recursive:
                out.extend(child.find_all(tag=tag, cls=cls, id_val=id_val, recursive=True))
        return out

    def find(
        self,
        tag: Optional[str] = None,
        cls: Optional[str] = None,
        id_val: Optional[str] = None,
        recursive: bool = True,
    ) -> Optional["Node"]:
        matches = self.find_all(tag=tag, cls=cls, id_val=id_val, recursive=recursive)
        return matches[0] if matches else None


def _collect_text(node: Node, sep: str = " ") -> str:
    tokens: List[str] = []

    def walk(n: Node) -> None:
        if n.tag == "#text":
            t = n.attrs.get("text", "")
            if t:
                tokens.append(t)
            return
        if n.tag in ("script", "style"):
            return
        for c in n.children:
            walk(c)

    walk(node)
    raw = sep.join(tokens)
    return re.sub(r"\s+", " ", raw).strip()


class SimpleDOMParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.root = Node("#root", {})
        self.stack: List[Node] = [self.root]

    def handle_starttag(self, tag: str, attrs: List[Tuple[str, Optional[str]]]) -> None:
        tag = tag.lower()
        attr_dict = {k.lower(): (v if v is not None else "") for k, v in attrs}
        node = Node(tag, attr_dict, parent=self.stack[-1])
        self.stack[-1].children.append(node)
        if tag not in VOID_TAGS:
            self.stack.append(node)

    def handle_startendtag(self, tag: str, attrs: List[Tuple[str, Optional[str]]]) -> None:
        tag = tag.lower()
        attr_dict = {k.lower(): (v if v is not None else "") for k, v in attrs}
        node = Node(tag, attr_dict, parent=self.stack[-1])
        self.stack[-1].children.append(node)

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        if tag in VOID_TAGS:
            return
        # Unwind stack to nearest matching open tag
        for idx in range(len(self.stack) - 1, 0, -1):
            if self.stack[idx].tag == tag:
                del self.stack[idx:]
                return

    def handle_data(self, data: str) -> None:
        if data:
            txt = Node("#text", {"text": data}, parent=self.stack[-1])
            self.stack[-1].children.append(txt)


def parse_dom(html_text: str) -> Node:
    parser = SimpleDOMParser()
    parser.feed(html_text)
    parser.close()
    return parser.root


# ---------------------------------------------------------------------------
# HTTP fetching with caching & retries
# ---------------------------------------------------------------------------

def fetch_url(url: str, timeout: int = 25, retries: int = 3) -> Tuple[int, str, str]:
    """Return (status_code, final_url, body_text)."""
    last_err: Optional[Exception] = None
    for attempt in range(retries):
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": USER_AGENT,
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Accept-Language": "en-AU,en;q=0.9",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                status = getattr(resp, "status", 200)
                final_url = resp.geturl()
                raw = resp.read()
                text = raw.decode("utf-8", errors="replace")
                return status, final_url, text
        except urllib.error.HTTPError as exc:
            if exc.code in (404, 410):
                return exc.code, url, ""
            last_err = exc
            time.sleep(0.8 * (attempt + 1))
        except Exception as exc:
            last_err = exc
            time.sleep(0.8 * (attempt + 1))
    raise RuntimeError(f"Failed to fetch {url}: {last_err}")


def fetch_cached(
    url: str,
    cache_path: Path,
    meta_path: Path,
    refresh: bool = False,
    parse_only: bool = False,
) -> Tuple[int, str, str]:
    if not refresh and meta_path.exists():
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        status = int(meta.get("status", 0))
        final_url = meta.get("final_url", url)
        body = cache_path.read_text(encoding="utf-8") if cache_path.exists() else ""
        return status, final_url, body

    if parse_only:
        return 0, url, ""

    cache_path.parent.mkdir(parents=True, exist_ok=True)
    status, final_url, body = fetch_url(url)
    meta_path.write_text(
        json.dumps({"url": url, "final_url": final_url, "status": status}, indent=2),
        encoding="utf-8",
    )
    if status == 200 and body:
        cache_path.write_text(body, encoding="utf-8")
    elif cache_path.exists():
        cache_path.unlink()
    return status, final_url, body


# ---------------------------------------------------------------------------
# Date, time, and class-type normalization
# ---------------------------------------------------------------------------

def normalize_class_type(raw_title: str) -> Tuple[str, str]:
    """
    Convert headings like 'Enrolment class: Tutorial' or 'Related class: Workshop'
    into (normalized_class_type, clean_raw_label).
    """
    clean = re.sub(r"\s+", " ", raw_title).strip()
    label = re.sub(r"^(?:Enrolment|Related)\s+class\s*:\s*", "", clean, flags=re.I).strip()
    low = label.lower()

    if "tutorial" in low:
        return "Tutorial", label
    if "workshop" in low:
        return "Workshop", label
    if "practical" in low or "laboratory" in low or low == "lab" or "computer lab" in low:
        return "Practical", label
    if "seminar" in low:
        return "Seminar", label
    if "lecture" in low:
        return "Lecture", label
    return label or "Other", label


def parse_single_date(text: str, default_year: int = 2027) -> Optional[dt.date]:
    s = re.sub(r"\s+", " ", text).strip()
    if not s:
        return None
    # e.g. '26 Feb' or '26 Feb 2027' or '26 February 2027'
    m = re.match(r"^(\d{1,2})\s+([A-Za-z]+)(?:\s+(\d{4}))?$", s)
    if m:
        day = int(m.group(1))
        mon_str = m.group(2).lower()
        year = int(m.group(3)) if m.group(3) else default_year
        mon = MONTHS.get(mon_str)
        if mon:
            return dt.date(year, mon, day)
    # e.g. '26/02/2027'
    m2 = re.match(r"^(\d{1,2})/(\d{1,2})/(\d{4})$", s)
    if m2:
        return dt.date(int(m2.group(3)), int(m2.group(2)), int(m2.group(1)))
    return None


def parse_date_range(dates_raw: str, default_year: int = 2027) -> Tuple[str, str]:
    s = re.sub(r"\s+", " ", dates_raw).strip()
    if not s:
        return "", ""
    # Split on hyphen/en-dash/em-dash
    parts = re.split(r"\s*[-–—]\s*", s, maxsplit=1)
    if len(parts) == 2:
        d1 = parse_single_date(parts[0], default_year)
        d2 = parse_single_date(parts[1], default_year)
        if d1 and d2:
            # Handle rare year-crossing (e.g. Nov 2027 - Jan 2028)
            if d2 < d1 and not re.search(r"\d{4}", parts[1]):
                d2 = dt.date(d1.year + 1, d2.month, d2.day)
            return d1.isoformat(), d2.isoformat()
    else:
        d1 = parse_single_date(parts[0], default_year)
        if d1:
            return d1.isoformat(), d1.isoformat()
    return "", ""


def parse_single_time(text: str) -> Optional[int]:
    """Return minutes since midnight, e.g. '9:10am' -> 550, '1pm' -> 780."""
    s = re.sub(r"\s+", "", text).lower()
    m = re.match(r"^(\d{1,2})(?::(\d{2}))?(am|pm)$", s)
    if not m:
        # 24h fallback e.g. 14:10
        m24 = re.match(r"^(\d{1,2}):(\d{2})$", s)
        if m24:
            return int(m24.group(1)) * 60 + int(m24.group(2))
        return None
    hour = int(m.group(1))
    minute = int(m.group(2) or 0)
    ampm = m.group(3)
    if ampm == "am":
        if hour == 12:
            hour = 0
    else:
        if hour != 12:
            hour += 12
    return hour * 60 + minute


def fmt_hhmm(mins: int) -> str:
    return f"{mins // 60:02d}:{mins % 60:02d}"


def parse_time_range(time_raw: str) -> Tuple[str, str, str]:
    """Return (start_HHMM, end_HHMM, duration_mins_str)."""
    s = re.sub(r"\s+", " ", time_raw).strip()
    if not s:
        return "", "", ""
    parts = re.split(r"\s*[-–—]\s*", s, maxsplit=1)
    if len(parts) != 2:
        return "", "", ""
    t1 = parse_single_time(parts[0])
    t2 = parse_single_time(parts[1])
    if t1 is None or t2 is None:
        return "", "", ""
    dur = t2 - t1 if t2 >= t1 else (t2 + 1440 - t1)
    return fmt_hhmm(t1), fmt_hhmm(t2), str(dur)


# ---------------------------------------------------------------------------
# Course page parser
# ---------------------------------------------------------------------------

def extract_meta(root: Node) -> Dict[str, str]:
    meta: Dict[str, str] = {}
    for m in root.find_all("meta"):
        key = m.attrs.get("property") or m.attrs.get("name")
        val = m.attrs.get("content", "")
        if key and val and key not in meta:
            meta[key] = html_lib.unescape(val).strip()
    return meta


def parse_card_value(card_text: str, prefix: str) -> str:
    cleaned = re.sub(r"\s+", " ", card_text).strip()
    return re.sub(rf"^{re.escape(prefix)}\s*", "", cleaned, flags=re.I).strip()


def direct_children_with_class(node: Node, cls: str) -> List[Node]:
    return [c for c in node.children if c.tag != "#text" and c.has_class(cls)]


def get_accordion_title(container: Node) -> Tuple[str, str]:
    """Return (heading_tag, title_text) for an accordion container."""
    for child in container.children:
        if child.tag in ("h2", "h3", "h4", "h5", "h6") and child.has_class("cmp-course-accordion--container-title"):
            span = child.find("span", cls="cmp-course-accordion__title")
            text = span.get_text() if span else child.get_text()
            return child.tag, text
    return "", ""


def get_accordion_content(container: Node) -> Optional[Node]:
    for child in container.children:
        if child.tag == "div" and child.has_class("cmp-course-accordion--container-content"):
            return child
    return None


def parse_course_html(slug: str, url: str, html_text: str) -> Tuple[Dict, List[Dict[str, str]]]:
    """
    Parse a single 2027 course page HTML.
    Returns (course_summary_dict, list_of_all_session_rows_including_excluded).
    """
    root = parse_dom(html_text)
    meta = extract_meta(root)

    h1 = root.find("h1")
    course_title = meta.get("og:title") or (h1.get_text() if h1 else "")
    area_cat = meta.get("areaCatalogue", "")
    if not area_cat:
        # Derive from slug e.g. psyc-3007 -> PSYC 3007
        m = re.match(r"^([a-z]+)-(\d{4})$", slug, re.I)
        area_cat = f"{m.group(1).upper()} {m.group(2)}" if m else slug.upper()
    level = meta.get("studyLevel") or meta.get("keywords") or ""
    page_year = meta.get("year", "")

    avail_section = root.find("section", id_val="availability")
    avail_root = (
        avail_section.find("div", id_val="course-availability-data")
        if avail_section
        else root.find("div", id_val="course-availability-data")
    )

    all_rows: List[Dict[str, str]] = []
    component_types_seen: Dict[str, int] = {}
    terms_seen: List[str] = []

    if avail_root is not None:
        # Level 1: Term containers (h3 -> Semester 1, Semester 2, etc.)
        for term_container in direct_children_with_class(avail_root, "cmp-course-accordion--container"):
            _, term_title = get_accordion_title(term_container)
            if not term_title:
                continue
            terms_seen.append(term_title)
            term_content = get_accordion_content(term_container)
            if term_content is None:
                continue

            # Walk nested accordions inside term_content tracking campus / group / class type
            def walk_accordions(
                node: Node,
                campus_group: str = "",
                enrolment_group: str = "",
                class_type_heading: str = "",
            ) -> None:
                # If this node directly contains session cards, parse them!
                sessions = [
                    c for c in node.children
                    if c.tag == "div" and c.has_class("cmp-course-accordion--container-session")
                ]
                if sessions:
                    norm_type, raw_type = normalize_class_type(class_type_heading)
                    component_types_seen[f"{norm_type} ({raw_type})"] = (
                        component_types_seen.get(f"{norm_type} ({raw_type})", 0) + len(sessions)
                    )
                    for sess in sessions:
                        class_number = ""
                        section = ""
                        size = ""
                        for card in sess.find_all("div", cls="cmp-course-accordion--card"):
                            h6 = card.find("h6", cls="cmp-course-accordion--card-text")
                            if not h6:
                                continue
                            ct = h6.get_text()
                            low = ct.lower()
                            if low.startswith("class number"):
                                class_number = parse_card_value(ct, "Class number")
                            elif low.startswith("section"):
                                section = parse_card_value(ct, "Section")
                            elif low.startswith("size"):
                                size = parse_card_value(ct, "Size")

                        table = sess.find("table", cls="cmp-data-table")
                        tbody = table.find("tbody") if table else None
                        trs = tbody.find_all("tr", recursive=False) if tbody else []

                        if not trs:
                            all_rows.append({
                                "course_code": area_cat,
                                "course_title": course_title,
                                "level": level,
                                "term": term_title,
                                "campus_group": campus_group,
                                "enrolment_group": enrolment_group,
                                "class_type": norm_type,
                                "class_type_raw": raw_type,
                                "class_number": class_number,
                                "section": section,
                                "size": size,
                                "dates_raw": "",
                                "start_date": "",
                                "end_date": "",
                                "day_of_week": "",
                                "time_raw": "",
                                "start_time": "",
                                "end_time": "",
                                "duration_mins": "",
                                "session_campus": campus_group,
                                "location": "",
                                "course_url": url,
                            })
                            continue

                        for tr in trs:
                            tds = tr.find_all("td", recursive=False)
                            vals = [td.get_text() for td in tds]
                            while len(vals) < 6:
                                vals.append("")
                            dates_raw, day_of_week, time_raw, sess_campus, location, _instr = vals[:6]
                            if dates_raw in ("-", "–", "—"):
                                dates_raw = ""
                            if time_raw in ("-", "–", "—"):
                                time_raw = ""
                            # Clean empty comma-only placeholders like "," or ", "
                            location = re.sub(r"^[\s,]+|[\s,]+$", "", location)
                            sess_campus = re.sub(r"^[\s,]+|[\s,]+$", "", sess_campus)
                            start_date, end_date = parse_date_range(dates_raw, default_year=2027)
                            start_time, end_time, duration_mins = parse_time_range(time_raw)

                            all_rows.append({
                                "course_code": area_cat,
                                "course_title": course_title,
                                "level": level,
                                "term": term_title,
                                "campus_group": campus_group,
                                "enrolment_group": enrolment_group,
                                "class_type": norm_type,
                                "class_type_raw": raw_type,
                                "class_number": class_number,
                                "section": section,
                                "size": size,
                                "dates_raw": dates_raw,
                                "start_date": start_date,
                                "end_date": end_date,
                                "day_of_week": day_of_week,
                                "time_raw": time_raw,
                                "start_time": start_time,
                                "end_time": end_time,
                                "duration_mins": duration_mins,
                                "session_campus": sess_campus or campus_group,
                                "location": location,
                                "course_url": url,
                            })
                    return

                # Recurse into child containers / wrapper divs, tracking sibling campus & group headings
                cur_campus = campus_group
                cur_group = enrolment_group
                for child in node.children:
                    if child.tag == "#text":
                        continue
                    if child.tag in ("h3", "h4") and child.has_class("cmp-course-accordion__class-details-campustitle"):
                        cur_campus = child.get_text()
                        cur_group = ""
                        continue
                    if child.has_class("cmp-course-accordion--group"):
                        grp_h = child.find("h4", cls="cmp-course-accordion--group-title", recursive=False)
                        grp_title = grp_h.get_text() if grp_h else cur_group
                        walk_accordions(child, cur_campus, grp_title, class_type_heading)
                        continue
                    if child.has_class("cmp-course-accordion--container"):
                        htag, title = get_accordion_title(child)
                        content = get_accordion_content(child)
                        if content is None:
                            continue
                        next_campus = cur_campus
                        next_group = cur_group
                        next_ctype = class_type_heading

                        low_title = title.lower()
                        if htag == "h3" and low_title == "class details":
                            pass
                        elif htag == "h5" or "enrolment class" in low_title or "related class" in low_title:
                            next_ctype = title
                        elif re.match(r"^group\s+\d+", low_title):
                            next_group = title
                        elif htag == "h4":
                            if not next_campus:
                                next_campus = title
                            elif not next_group:
                                next_group = title
                            else:
                                next_ctype = title
                        walk_accordions(content, next_campus, next_group, next_ctype)
                    elif child.tag in ("div", "section"):
                        walk_accordions(child, cur_campus, cur_group, class_type_heading)

            walk_accordions(term_content)

    summary = {
        "slug": slug,
        "course_code": area_cat,
        "course_title": course_title,
        "level": level,
        "page_year": page_year,
        "url": url,
        "terms": terms_seen,
        "total_rows_all_types": len(all_rows),
        "component_types": component_types_seen,
    }
    return summary, all_rows


# ---------------------------------------------------------------------------
# Main workflow
# ---------------------------------------------------------------------------

def discover_psyc_slugs(
    cache_dir: Path,
    refresh: bool = False,
    parse_only: bool = False,
) -> List[str]:
    slugs = set()

    # 1. Sitemap XML (use /tmp/sitemap.xml if already fetched earlier)
    sitemap_cache = cache_dir / "sitemap.xml"
    sitemap_meta = cache_dir / "sitemap.meta.json"
    if not sitemap_cache.exists() and Path("/tmp/sitemap.xml").exists():
        cache_dir.mkdir(parents=True, exist_ok=True)
        sitemap_cache.write_text(Path("/tmp/sitemap.xml").read_text(encoding="utf-8"), encoding="utf-8")
        sitemap_meta.write_text(
            json.dumps({"url": SITEMAP_URL, "final_url": SITEMAP_URL, "status": 200}),
            encoding="utf-8",
        )

    status, _, sitemap_xml = fetch_cached(
        SITEMAP_URL, sitemap_cache, sitemap_meta, refresh=refresh, parse_only=parse_only
    )
    if status == 200 and sitemap_xml:
        for m in re.finditer(r"/study/courses/(?:2027/)?(psyc-\d{4})/?", sitemap_xml, re.I):
            slugs.add(m.group(1).lower())

    # 2. Also fetch the 2027 courses index page to check for any extra links
    idx_cache = cache_dir / "courses_2027_index.html"
    idx_meta = cache_dir / "courses_2027_index.meta.json"
    idx_status, _, idx_html = fetch_cached(
        COURSES_2027_INDEX_URL, idx_cache, idx_meta, refresh=refresh, parse_only=parse_only
    )
    if idx_status == 200 and idx_html:
        for m in re.finditer(r"/study/courses/(?:2027/)?(psyc-\d{4})/?", idx_html, re.I):
            slugs.add(m.group(1).lower())

    # 3. Also fetch the academic calendar page for Step 2 verification
    cal_cache = cache_dir / "academic_calendar.html"
    cal_meta = cache_dir / "academic_calendar.meta.json"
    fetch_cached(CALENDAR_URL, cal_cache, cal_meta, refresh=refresh, parse_only=parse_only)

    return sorted(slugs)


def main() -> int:
    parser = argparse.ArgumentParser(description="Scrape 2027 Adelaide University PSYC courses.")
    parser.add_argument("--cache-dir", type=Path, default=DEFAULT_CACHE_DIR)
    parser.add_argument("--parse-only", action="store_true", help="Parse cached HTML without network access")
    parser.add_argument("--refresh", action="store_true", help="Re-fetch all pages from live website")
    parser.add_argument("--workers", type=int, default=10, help="Concurrent fetch threads")
    args = parser.parse_args()

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    courses_cache = args.cache_dir / "courses"
    courses_cache.mkdir(parents=True, exist_ok=True)

    slugs = discover_psyc_slugs(args.cache_dir, refresh=args.refresh, parse_only=args.parse_only)
    print(f"Discovered {len(slugs)} candidate PSYCXXXX course slugs.")

    def fetch_one(slug: str) -> Tuple[str, int, str, str]:
        url = f"{BASE_URL}/study/courses/2027/{slug}/"
        html_path = courses_cache / f"{slug}.html"
        meta_path = courses_cache / f"{slug}.meta.json"
        try:
            st, final_url, body = fetch_cached(
                url, html_path, meta_path, refresh=args.refresh, parse_only=args.parse_only
            )
            return slug, st, final_url, body
        except Exception as exc:
            return slug, -1, url, f"ERROR: {exc}"

    results: List[Tuple[str, int, str, str]] = []
    if args.parse_only:
        for slug in slugs:
            results.append(fetch_one(slug))
    else:
        with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
            futs = [pool.submit(fetch_one, slug) for slug in slugs]
            done = 0
            for fut in concurrent.futures.as_completed(futs):
                results.append(fut.result())
                done += 1
                if done % 50 == 0 or done == len(slugs):
                    print(f"  Fetched {done}/{len(slugs)} pages...")

    results.sort(key=lambda x: x[0])

    included_rows: List[Dict[str, str]] = []
    all_component_counts: Dict[str, int] = {}
    included_component_counts: Dict[str, int] = {}
    terms_counts: Dict[str, int] = {}
    campus_counts: Dict[str, int] = {}
    courses_offered_2027 = []
    courses_not_found = []
    courses_no_timetable = []
    fetch_errors = []
    non_2027_pages = []
    parse_warnings = []

    for slug, status, final_url, body in results:
        if status == 404 or status == 410:
            courses_not_found.append(slug)
            continue
        if status <= 0:
            fetch_errors.append({"slug": slug, "status": status, "error": body})
            continue

        summary, rows = parse_course_html(slug, f"{BASE_URL}/study/courses/2027/{slug}/", body)
        if summary["page_year"] and summary["page_year"] != "2027":
            non_2027_pages.append({"slug": slug, "page_year": summary["page_year"], "final_url": final_url})
            continue

        if not summary["terms"] and not rows:
            courses_no_timetable.append(summary)
            continue

        courses_offered_2027.append(summary)
        for comp_label, count in summary["component_types"].items():
            all_component_counts[comp_label] = all_component_counts.get(comp_label, 0) + count

        for row in rows:
            if row["class_type"] in INCLUDED_CLASS_TYPES:
                # Warn on missing parsed date/time if raw text exists
                if row["dates_raw"] and not row["start_date"]:
                    parse_warnings.append({"slug": slug, "field": "dates_raw", "value": row["dates_raw"]})
                if row["time_raw"] and not row["start_time"]:
                    parse_warnings.append({"slug": slug, "field": "time_raw", "value": row["time_raw"]})
                included_rows.append(row)
                included_component_counts[row["class_type"]] = included_component_counts.get(row["class_type"], 0) + 1
                terms_counts[row["term"]] = terms_counts.get(row["term"], 0) + 1
                campus_counts[row["session_campus"]] = campus_counts.get(row["session_campus"], 0) + 1

    # Deduplicate exact duplicate rows if any and sort cleanly
    seen_row_keys = set()
    deduped_rows: List[Dict[str, str]] = []
    for r in included_rows:
        key = tuple(r[c] for c in CSV_COLUMNS)
        if key not in seen_row_keys:
            seen_row_keys.add(key)
            deduped_rows.append(r)

    deduped_rows.sort(
        key=lambda r: (
            r["course_code"],
            r["term"],
            r["class_type"],
            r["section"],
            r["class_number"],
            r["start_date"],
            r["start_time"],
        )
    )

    csv_path = DATA_DIR / "psyc_2027_classes.csv"
    with csv_path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=CSV_COLUMNS)
        writer.writeheader()
        writer.writerows(deduped_rows)

    # Also write offline JS fallback so index.html works when opened directly via file://
    csv_text = csv_path.read_text(encoding="utf-8")
    js_path = DATA_DIR / "psyc_2027_classes.js"
    js_path.write_text(
        "// Auto-generated offline fallback copy of data/psyc_2027_classes.csv\n"
        f"window.__PSYC_2027_CSV__ = {json.dumps(csv_text)};\n",
        encoding="utf-8",
    )

    unique_courses_in_csv = sorted({r["course_code"] for r in deduped_rows})
    unique_classes_in_csv = sorted({(r["course_code"], r["term"], r["class_number"]) for r in deduped_rows})

    report = {
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "candidate_slugs": len(slugs),
        "courses_offered_2027_with_availability": len(courses_offered_2027),
        "courses_with_included_classes": len(unique_courses_in_csv),
        "unique_included_classes": len(unique_classes_in_csv),
        "total_csv_rows": len(deduped_rows),
        "courses_not_found_in_2027": len(courses_not_found),
        "courses_no_timetable": len(courses_no_timetable),
        "non_2027_pages": non_2027_pages,
        "fetch_errors": fetch_errors,
        "all_component_types_seen": dict(sorted(all_component_counts.items())),
        "included_rows_by_class_type": dict(sorted(included_component_counts.items())),
        "included_rows_by_term": dict(sorted(terms_counts.items())),
        "included_rows_by_campus": dict(sorted(campus_counts.items())),
        "parse_warnings": parse_warnings[:50],
        "courses_in_csv": unique_courses_in_csv,
        "courses_not_found_slugs": courses_not_found,
        "courses_no_timetable_slugs": [c["slug"] for c in courses_no_timetable],
    }

    report_path = DATA_DIR / "scrape_report.json"
    report_path.write_text(json.dumps(report, indent=2), encoding="utf-8")

    print("\n=== Scrape Summary ===")
    print(f"Candidate PSYCXXXX slugs:          {len(slugs)}")
    print(f"Offered in 2027 (w/ availability): {len(courses_offered_2027)}")
    print(f"Courses with Tut/WS/Prac/Sem:      {len(unique_courses_in_csv)}")
    print(f"Unique classes (by class_number):  {len(unique_classes_in_csv)}")
    print(f"Total CSV schedule-block rows:     {len(deduped_rows)}")
    print(f"404 / Not offered in 2027:         {len(courses_not_found)}")
    print(f"Fetch errors:                      {len(fetch_errors)}")
    print(f"Parse warnings:                    {len(parse_warnings)}")
    print(f"All component types seen:          {all_component_counts}")
    print(f"Written: {csv_path}")
    print(f"Written: {report_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
