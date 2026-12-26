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

import warnings

from bs4 import BeautifulSoup, XMLParsedAsHTMLWarning

warnings.filterwarnings("ignore", category=XMLParsedAsHTMLWarning)

# (body, content type) or (None, error)
RawFetch = Callable[[str], tuple[Optional[bytes], str]]

MAX_PAGES = 40          # pages read per site while looking for the list
MIN_ENTRIES = 5         # fewer bodies than this on a page: not a recognition list
MAX_NAME_WORDS = 18

_NAMES = json.loads((Path(__file__).with_name("country_names.json")).read_text(encoding="utf-8"))
COUNTRY_NAMES: dict[str, str] = _NAMES["names"]
AMBIGUOUS: dict[str, list[str]] = _NAMES["ambiguous"]
ENGLISH: dict[str, str] = _NAMES.get("english", {})     # ISO code -> English name
STATES: set[str] = set(_NAMES.get("states", []))   # state / province names (not countries)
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

# Names that give the country without naming it: "Grande Loge Nationale Française", "Grand Orient Paulista".
_ADJECTIVES = {"francaise": "FR", "francais": "FR", "paulista": "BR", "brasileira": "BR", "brasileiro": "BR",
               "mexicana": "MX", "mexicano": "MX", "colombiana": "CO", "argentina": "AR", "chilena": "CL",
               "peruana": "PE", "boliviana": "BO", "ecuatoriana": "EC", "paraguaya": "PY", "uruguaya": "UY",
               "venezolana": "VE", "espanola": "ES", "portuguesa": "PT", "italiana": "IT", "belge": "BE",
               "luxembourgeoise": "LU", "suisse": "CH", "helvetia": "CH", "hellenique": "GR"}
_ADJ_RE = re.compile(r"(?<![\w-])(" + "|".join(_ADJECTIVES) + r")(?![\w-])")


def countries_in(text: str) -> list[str]:
    """Country codes named in the text, longest names first, without repeats. Ambiguous names come as 'a|b'."""
    found: list[str] = []
    for m in _COUNTRY_RE.finditer(norm(text)):
        name = m.group(1)
        code = COUNTRY_NAMES.get(name) or "|".join(AMBIGUOUS[name])
        if code not in found:
            found.append(code)
    if not found:
        found = list(dict.fromkeys(_ADJECTIVES[m.group(1)] for m in _ADJ_RE.finditer(norm(text))))
    return found


def _fill_from_neighbours(entries: list[dict]) -> None:
    """Lists are often in country order with no country headings. An entry whose name gives no country
    and that sits between two entries of the same country (unknowns in between skipped) is of that country."""
    known = [i for i, e in enumerate(entries) if e["country"]]
    for i, e in enumerate(entries):
        if e["country"]:
            continue
        before = next((entries[j]["country"] for j in reversed(known) if j < i), "")
        after = next((entries[j]["country"] for j in known if j > i), "")
        if before and before == after:
            e["country"] = before
            e["country_guessed"] = True


def _decide(code: str, heading: Optional[str]) -> str:
    if "|" not in code:
        return code
    options = code.split("|")
    return heading if heading in options else ""


# A heading with one of these words starts a new part of the list: the country before it no longer applies.
_REGION_WORDS = re.compile(r"\b(america|americas|indies|caribbean|caribe|africa|asia|australasia|oceania|europe|europa|"
                           r"middle east|recognised|recognized|reconhecidas|reconocidas)\b")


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
            if n.strip(" :") in _REGIONS or (_REGION_WORDS.search(n) and not countries_in(line)):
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
    _fill_from_neighbours(entries)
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


def _link_score(url: str, text: str, kind: str = "masonic") -> int:
    hay = norm(text + " " + url.replace("-", " ").replace("_", " "))
    words = _LINK_WORDS if kind == "masonic" else _ORG_LINK_WORDS
    return sum(3 if w in norm(text) else 1 for w in words if w in hay)


def _same_site(a: str, b: str) -> bool:
    ha, hb = urlparse(a).hostname or "", urlparse(b).hostname or ""
    strip = lambda h: h[4:] if h.startswith("www.") else h
    ha, hb = strip(ha), strip(hb)
    return ha == hb or ha.endswith("." + hb) or hb.endswith("." + ha)


def find_list(site: str, fetch: RawFetch, max_pages: int = MAX_PAGES, kind: str = "masonic") -> dict:
    """Look through the site for the page that lists the most Masonic bodies.

    Returns {"url", "entries", "pages_read", "error"}; url is '' when no list was found.
    """
    queue: list[tuple[int, int, str]] = [(0, 0, site)]
    seen = {site}
    best = {"url": "", "entries": [], "pages_read": 0, "error": ""}
    best_rank: tuple = ()
    while queue and best["pages_read"] < max_pages:
        neg_score, depth, url = heapq.heappop(queue)
        data, ctype = fetch(url)
        best["pages_read"] += 1
        if data is None:
            if url == site:
                best["error"] = ctype
                return best
            continue
        try:
            entries = EXTRACTORS[kind](page_lines(data, ctype))
        except Exception as e:  # a broken PDF must not stop the run
            entries = []
            if url == site:
                best["error"] = str(e)
        # Recognition lists: the page with the most bodies. Organizations: many pages name countries
        # (leaders, committees ...), so the page reached by the most "locations"-like link wins.
        if len(entries) >= MINIMUM[kind]:
            rank = (len(entries),) if kind == "masonic" else (-neg_score, len(entries))
            if rank > best_rank:
                best_rank = rank
                best.update(url=url, entries=entries)
        elif not best_rank and len(entries) > len(best["entries"]):
            best.update(url=url, entries=entries)
        if "html" not in ctype or depth >= 2:
            continue
        for href, text in _links(data.decode("utf-8", errors="replace"), url):
            if href in seen or not _same_site(href, site):
                continue
            score = _link_score(href, text, kind)
            if depth == 1 and score == 0:
                continue  # second level: follow only links that look like the list
            seen.add(href)
            heapq.heappush(queue, (-score, depth + 1, href))  # most promising links first
    if len(best["entries"]) < MINIMUM[kind]:
        best.update(url="", entries=[])
    return best


def read_list(url: str, fetch: RawFetch, kind: str = "masonic") -> dict:
    """Read a list whose address is known."""
    data, ctype = fetch(url)
    if data is None:
        return {"url": "", "entries": [], "pages_read": 1, "error": ctype}
    entries = EXTRACTORS[kind](page_lines(data, ctype))
    if len(entries) < MINIMUM[kind]:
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


# Names of the same body in different languages: "Gran Logia de Colombia" = "Grand Lodge of Colombia".
# Mirrored in src/app.js (canonTokens / matchesEntry): keep the two in step.
_PHRASES = [
    (r"\b(gran(de)?s? (logias?|lojas?|loges?|loggia|loggie)|grand (lodges?|loges?)|gross(e)? ?logen?|groot ?loge|velika loza|wielka loza|marea loja)\b", " grandlodge "),
    (r"\b(gran(de)? oriente|grand orient|groot oosten|grande orient)\b", " grandorient "),
]
_WORDS = {"nacional": "national", "nationale": "national", "nazionale": "national", "unida": "united", "unidas": "united",
          "unie": "united", "unidos": "united", "vereinigte": "united", "serenisima": "serene", "serenissima": "serene",
          "occidental": "western", "ocidental": "western", "occidentale": "western", "oriental": "eastern",
          "reguliere": "regular", "regolare": "regular",
          "distrito": "district", "republica": "republic", "simbolica": "symbolic", "symbolique": "symbolic",
          "soberana": "sovereign", "souveraine": "sovereign", "york": "york"}
_IGNORE = set("of de del do da dos das la las los el the di du des y e and et und van der in en at em no na a al au aux "
              "ancient antient free accepted masons masonic freemasons maconica masonica masonico af am fam aam f m muy "
              "respetable respeitavel venerable most worshipful right von der die zu alten freien angenommenen maurer state estado etat stato provincia province d l".split())


def _city_split(name: str) -> tuple[str, str]:
    """"Grand Lodge of Colombia at Barranquilla" -> ("grand lodge of colombia", "barranquilla")."""
    n = re.sub(r"\s*[(\[][^)\]]*[)\]]", " ", norm(name)).strip()     # (Legal), [Washington DC]: not part of the name
    m = re.search(r",?\s(?:at|en|em|in|con sede en|com sede em)\s+([a-z][a-z .'-]+)$", n)
    return (n[:m.start()].strip(), m.group(1).strip()) if m else (n, "")


def _country_code(m: re.Match) -> str:
    name = m.group(1)
    return f" cc{COUNTRY_NAMES[name].lower()} " if name in COUNTRY_NAMES and name not in STATES else name


def canon_tokens(name: str, country: str = "") -> frozenset:
    """The words that tell a body apart, in one language. The body's own country is left out:
    "Grande Oriente do Brasil" and "Grand Orient of Brazil" are both {grandorient} within Brazil."""
    n = re.sub(r"[^a-z0-9 ]+", " ", _city_split(name)[0])
    n = _COUNTRY_RE.sub(_country_code, n)          # Brasil / Brazil / Brésil -> ccbr
    for pat, rep in _PHRASES:
        n = re.sub(pat, rep, n)
    own = f"cc{country.lower()}" if country else ""
    return frozenset(_WORDS.get(w, w) for w in n.split() if w not in _IGNORE and w != own)


def matches_entry(names: list[str], territory: str, entry: str, country: str = "") -> bool:
    """Is the list entry `entry` this body (its names in any language, and its territory/city)?"""
    if any(norm(n) == norm(entry) for n in names):
        return True
    e_tokens, e_city = canon_tokens(entry, country), _city_split(entry)[1]
    if not e_tokens:
        return False
    terr = norm(territory or "")
    for n in names:
        b_tokens, b_city = canon_tokens(n, country), _city_split(n)[1] or terr
        if not b_tokens:
            continue
        if e_city:
            # the list names a city: the body must be the one of that city
            if e_city not in b_city and e_city not in " ".join(norm(x) for x in names):
                continue
            if e_tokens <= b_tokens or b_tokens <= e_tokens:
                return True
        elif e_tokens == b_tokens:
            return True
    return False


def _city_of(body: dict) -> str:
    c = norm(body.get("territory") or "") or next((_city_split(n)[1] for n in _names(body) if _city_split(n)[1]), "")
    return "" if c in ("national", "nacional", "nationale", "nazionale") else c


def _names(body: dict) -> list[str]:
    return [body.get("name", ""), *body.get("aliases", [])]


def same_entity(a: dict, b: dict) -> bool:
    """Are two directory bodies the same one, added twice? Mirrors sameAs in src/app.js."""
    if a is b or a.get("country") != b.get("country") or a.get("category") != b.get("category"):
        return False
    ca, cb = _city_of(a), _city_of(b)
    if ca and cb and ca not in cb and cb not in ca:
        return False
    iso = a.get("country", "")
    return (any(matches_entry(_names(a), a.get("territory", ""), n, iso) for n in _names(b))
            or any(matches_entry(_names(b), b.get("territory", ""), n, iso) for n in _names(a)))


def duplicates(bodies: list[dict]) -> list[tuple[dict, dict]]:
    pairs = []
    for i, a in enumerate(bodies):
        for b in bodies[i + 1:]:
            if same_entity(a, b):
                pairs.append((a, b))
    return pairs


# ---------------------------------------------------------------- para-masonic organizations
# For an international organization (DeMolay, Rainbow, Job's Daughters ...) the robot maps the
# countries where it works, from the page that lists its locations / jurisdictions, and the name
# of its national body in a country when the page gives it.

_ORG_LINK_WORDS = ["locator", "location", "where we are", "onde estamos", "donde estamos", "find a",
                   "jurisdiction", "jurisdic", "countries", "paises", "international", "internacional",
                   "chapters", "capitulos", "assemblies", "assembleias", "asambleas", "bethels", "worldwide",
                   "around the world", "contact", "grand", "supreme"]

_ORG_BODY_RE = re.compile(
    r"\b(supreme council|supremo conselho|supremo consejo|grand council|grande conselho|gran consejo|"
    r"grand assembly|grande assembleia|gran asamblea|grand guardian council|grande conselho guardiao|"
    r"gran consejo guardian|executive officer|oficial executivo|oficial ejecutivo|supreme deputy|"
    r"deputado supremo|diputad[oa] suprem[oa]|national office|escritorio nacional)\b")


def _only_country(line: str, states: bool = False) -> Optional[str]:
    """The country code if the line is just a country name, else None.
    With states=True a state alone ("Baja California") also counts, for its country."""
    n = norm(line).strip(" :.-\u2013*\u2022")
    if n not in COUNTRY_NAMES or (n in STATES and not states):
        return None
    return COUNTRY_NAMES[n]


def extract_presence(lines: list[str]) -> list[dict]:
    """[{"name", "country"}]: one entry per country listed on the page (name ''), plus the
    national bodies named on it ("Supreme Council of DeMolay for Brazil")."""
    entries: list[dict] = []
    seen: set[tuple[str, str]] = set()
    heading: Optional[str] = None

    def add(country: str, name: str) -> None:
        if country and (country, norm(name)) not in seen:
            seen.add((country, norm(name)))
            entries.append({"name": name, "country": country})

    for line in lines:
        # "Argentina | Aruba | Baja California | Bolivia": a list on one line
        parts = [x for x in re.split(r"\s*[|,;\u2022\u00b7]\s*", line) if x.strip()]
        codes = [_only_country(x, states=len(parts) > 2) for x in parts]
        if len(parts) > 2 and sum(1 for c in codes if c) >= len(parts) * 0.6:
            for c in codes:
                if c:
                    add(c, "")
            continue
        code = _only_country(line)
        if code:
            heading = code
            add(code, "")
            continue
        if _ORG_BODY_RE.search(norm(line)) and len(line.split()) <= MAX_NAME_WORDS:
            codes = [c for c in countries_in(line) if "|" not in c]
            country = codes[0] if codes else heading
            if country:
                add(country, "")
                add(country, _clean_name(line))
    return entries


EXTRACTORS = {"masonic": extract_entries, "paramasonic": extract_presence}
MINIMUM = {"masonic": MIN_ENTRIES, "paramasonic": 3}   # countries, for organizations
