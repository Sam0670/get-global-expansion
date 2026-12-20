"""Map a recognition list: find it on an official site and read every Grand Lodge on it.

Recognition between Masonic bodies comes from treaties: each Grand Lodge (or a group
of Grand Lodges that recognize one another) publishes the list of bodies it recognizes.
Given only the official site, this module:

1. finds the page (or PDF) with that list, by following the site's links whose text
   or address talks about recognition / fraternal relations, and keeping the page that
   lists the most Masonic bodies;
2. reads every Masonic body on that page (Grand Lodge, Grand Orient, Gran Logia,
   Grande Loja, Grande Loge, Großloge ... in several languages);
3. works out the country of each one, from its name ("Grand Lodge of Ohio" -> US) or
   from the country heading above it on the list.

No AI is involved: it is pattern matching, so a person confirms what it finds
before anything enters the directory.
"""
from __future__ import annotations

import heapq
import io
import json
import re
import unicodedata
from pathlib import Path
from typing import Callable, Optional
from urllib.parse import urljoin, urldefrag, urlparse

from bs4 import BeautifulSoup

# (body, content type) or (None, error)
RawFetch = Callable[[str], tuple[Optional[bytes], str]]

MAX_PAGES = 40          # pages read per site while looking for the list
MIN_ENTRIES = 5         # fewer bodies than this on a page: not a recognition list
MAX_NAME_WORDS = 18

_NAMES = json.loads((Path(__file__).with_name("country_names.json")).read_text(encoding="utf-8"))
COUNTRY_NAMES: dict[str, str] = _NAMES["names"]
AMBIGUOUS: dict[str, list[str]] = _NAMES["ambiguous"]
_ALL_NAMES = sorted({**COUNTRY_NAMES, **AMBIGUOUS}, key=len, reverse=True)
_COUNTRY_RE = re.compile(r"(?<![\w-])(" + "|".join(re.escape(n) for n in _ALL_NAMES) + r")(?![\w-])")

# Words that name a Masonic governing body, lowercase without accents.
_BODY_RE = re.compile(
    r"\b(grand(e)? lodge|grand orient|grande? loge|grand(e)? orient|gran logia|gran oriente|grande loja|"
    r"grande oriente|gross ?loge|grossen? landesloge|grosse loge|grootloge|groot oosten|gran loggia|"
    r"grande loggia|grande oriente|frimurerorden|frimurare ?orden|velika loza|marea loja|wielka loza|"
    r"united grand lodges|national grand lodge|serenissima gran logia)\b")

# Region headings: they end the country of the heading above.
_REGIONS = {"africa", "asia", "europe", "europa", "oceania", "australasia", "americas", "the americas",
            "north america", "south america", "central america", "caribbean", "the caribbean",
            "middle east", "british isles", "america do sul", "america del sur", "america latina",
            "latin america", "asia pacific", "far east", "outros", "others", "other"}

# Link text / address words that point at a recognition list.
_LINK_WORDS = ["recogni", "reconhec", "reconoc", "reconna", "anerkann", "erkende", "riconosc",
               "fraternal relation", "relacoes exteriores", "relaciones exteriores", "relacoes fraternas",
               "relaciones fraternales", "foreign grand lodges", "grand lodges", "grandes lojas",
               "grandes logias", "grandes loges", "amity", "tratado", "treaty", "treaties",
               "potencias", "regular", "relations"]


def norm(text: str) -> str:
    text = unicodedata.normalize("NFD", text or "")
    text = "".join(c for c in text if unicodedata.category(c) != "Mn")
    text = re.sub(r"[\u2019'`\u00b4]", "'", text).replace("\u00df", "ss")
    return re.sub(r"\s+", " ", text).strip().lower()


# ---------------------------------------------------------------- turning a page into lines

def html_lines(html: str) -> list[str]:
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup(["script", "style", "noscript", "svg", "nav", "footer", "header"]):
        tag.decompose()
    text = soup.get_text("\n")
    return [re.sub(r"\s+", " ", line).strip() for line in text.split("\n") if line.strip()]


def pdf_lines(data: bytes) -> list[str]:
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(data))
    lines: list[str] = []
    for page in reader.pages:
        for line in (page.extract_text() or "").split("\n"):
            line = re.sub(r"\s+", " ", line).strip()
            if line:
                lines.append(line)
    return lines


def page_lines(data: bytes, content_type: str) -> list[str]:
    if "pdf" in content_type or data[:5] == b"%PDF-":
        return pdf_lines(data)
    return html_lines(data.decode("utf-8", errors="replace"))


# ---------------------------------------------------------------- countries

def countries_in(text: str) -> list[str]:
    """Country codes named in the text, longest names first, without repeats. Ambiguous names come as 'a|b'."""
    found: list[str] = []
    for m in _COUNTRY_RE.finditer(norm(text)):
        name = m.group(1)
        code = COUNTRY_NAMES.get(name) or "|".join(AMBIGUOUS[name])
        if code not in found:
            found.append(code)
    return found


def _decide(code: str, heading: Optional[str]) -> str:
    if "|" not in code:
        return code
    options = code.split("|")
    return heading if heading in options else ""


def _is_heading(line: str) -> bool:
    n = norm(line)
    return len(n.split()) <= 6 and not _BODY_RE.search(n)


# ---------------------------------------------------------------- reading the list

def _clean_name(segment: str) -> str:
    s = re.sub(r"^[\s\-\u2013\u2022*\u00b7\d.)]+", "", segment)          # bullets and numbering
    s = re.sub(r"\s*\((?:est\.?|founded|fundad[ao]|\d{3,4})[^)]*\)\s*$", "", s, flags=re.I)  # (1813)
    s = re.sub(r"\s*[\d/.\-]{6,}\s*$", "", s)                              # trailing dates
    return s.strip(" ,;:\u2013-")


def extract_entries(lines: list[str]) -> list[dict]:
    """[{"name", "country"}] for every Masonic body on the page. country is '' when unknown."""
    entries: list[dict] = []
    seen: set[tuple[str, str]] = set()
    heading: Optional[str] = None
    for line in lines:
        n = norm(line)
        if not n:
            continue
        if _is_heading(line):
            if n.strip(" :") in _REGIONS:
                heading = None
                continue
            codes = countries_in(line)
            if codes and len(codes) == 1:
                heading = _decide(codes[0], heading) or codes[0].split("|")[0]
            continue
        # A line can hold several bodies (table rows, "Country - Grand Lodge of ...").
        for segment in re.split(r"\s+[\u2013\u2014-]\s+|\s*[|;\t]\s*|\s{3,}", line):
            if not _BODY_RE.search(norm(segment)):
                continue
            name = _clean_name(segment)
            if not name or len(name.split()) > MAX_NAME_WORDS or len(name) > 160:
                continue
            codes = countries_in(name) or countries_in(line)
            country = _decide(codes[0], heading) if codes else (heading or "")
            key = (country, norm(name))
            if key not in seen:
                seen.add(key)
                entries.append({"name": name, "country": country})
    return entries


# ---------------------------------------------------------------- finding the list on a site

def _links(html: str, base: str) -> list[tuple[str, str]]:
    soup = BeautifulSoup(html, "html.parser")
    out = []
    for a in soup.find_all("a", href=True):
        href = urldefrag(urljoin(base, a["href"]))[0]
        if href.startswith(("http://", "https://")):
            out.append((href, a.get_text(" ", strip=True)))
    return out


def _link_score(url: str, text: str) -> int:
    hay = norm(text + " " + url.replace("-", " ").replace("_", " "))
    return sum(3 if w in norm(text) else 1 for w in _LINK_WORDS if w in hay)


def _same_site(a: str, b: str) -> bool:
    ha, hb = urlparse(a).hostname or "", urlparse(b).hostname or ""
    strip = lambda h: h[4:] if h.startswith("www.") else h
    ha, hb = strip(ha), strip(hb)
    return ha == hb or ha.endswith("." + hb) or hb.endswith("." + ha)


def find_list(site: str, fetch: RawFetch, max_pages: int = MAX_PAGES) -> dict:
    """Look through the site for the page that lists the most Masonic bodies.

    Returns {"url", "entries", "pages_read", "error"}; url is '' when no list was found.
    """
    queue: list[tuple[int, int, str]] = [(0, 0, site)]
    seen = {site}
    best = {"url": "", "entries": [], "pages_read": 0, "error": ""}
    while queue and best["pages_read"] < max_pages:
        _, depth, url = heapq.heappop(queue)
        data, ctype = fetch(url)
        best["pages_read"] += 1
        if data is None:
            if url == site:
                best["error"] = ctype
                return best
            continue
        try:
            entries = extract_entries(page_lines(data, ctype))
        except Exception as e:  # a broken PDF must not stop the run
            entries = []
            if url == site:
                best["error"] = str(e)
        if len(entries) > len(best["entries"]):
            best.update(url=url, entries=entries)
        if "html" not in ctype or depth >= 2:
            continue
        for href, text in _links(data.decode("utf-8", errors="replace"), url):
            if href in seen or not _same_site(href, site):
                continue
            score = _link_score(href, text)
            if depth == 1 and score == 0:
                continue  # second level: follow only links that look like the list
            seen.add(href)
            heapq.heappush(queue, (-score, depth + 1, href))  # most promising links first
    if len(best["entries"]) < MIN_ENTRIES:
        best.update(url="", entries=[])
    return best


def read_list(url: str, fetch: RawFetch) -> dict:
    """Read a list whose address is known."""
    data, ctype = fetch(url)
    if data is None:
        return {"url": "", "entries": [], "pages_read": 1, "error": ctype}
    entries = extract_entries(page_lines(data, ctype))
    if len(entries) < MIN_ENTRIES:
        return {"url": "", "entries": [], "pages_read": 1, "error": ""}
    return {"url": url, "entries": entries, "pages_read": 1, "error": ""}


def same_body(a: str, b: str) -> bool:
    """Do two names refer to the same body? Exact match, or one contains the other (long names only)."""
    x, y = norm(a), norm(b)
    if not x or not y:
        return False
    if x == y:
        return True
    short, long_ = sorted((x, y), key=len)
    return len(short) >= 15 and short in long_
