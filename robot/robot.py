"""GET directory robot.

Runs on a schedule (GitHub Actions, weekly). It never edits directory.json.
It only adds suggestions to review_queue.json, which a person accepts or
rejects on the site. Checks:

1. Leaders' terms: a term that has ended, or ends within TERM_WARNING_DAYS.
2. Official sites: the watched page changed, or keeps failing to load.
   With an Anthropic API key, Claude reads a changed page and suggests the
   new leader / official contact, quoting the sentence it relied on.
3. Recognition lists: from each source's official site (or the list's own
   address) it finds the list, reads every Masonic body on it with its country
   (recognition.py), and saves that map. A body of the directory that leaves,
   or joins, a list that covers its country becomes a suggestion.
4. Research: bodies in data/candidates.json go to the review queue once.
5. Web leads (optional, with BRAVE_API_KEY or TAVILY_API_KEY): searches the web
   for each place under study and puts new links in the review queue (websearch.py).

Where it reads and writes:
    * the shared database (Supabase) when SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set;
    * otherwise the JSON files in data/.

Usage:
    python robot/robot.py --data data            # AI on if ANTHROPIC_API_KEY is set
    python robot/robot.py --data data --no-ai
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import logging
import os
import re
import sys
import time
import unicodedata
import urllib.robotparser
import uuid
from pathlib import Path
from typing import Callable, Optional

import requests
from bs4 import BeautifulSoup

sys.path.insert(0, str(Path(__file__).resolve().parent))
import recognition as rec  # noqa: E402
import websearch  # noqa: E402

log = logging.getLogger("get-robot")

TERM_WARNING_DAYS = 45
FAILURES_BEFORE_ALERT = 3
MAX_PAGE_CHARS = 150_000  # longer pages are flagged for a person instead of sent to the AI
USER_AGENT = "GET-directory-robot/1.0 (checks official pages once a week)"

# ---------------------------------------------------------------- helpers

def norm(text: str) -> str:
    """Lowercase, strip accents and collapse spaces, for name comparisons."""
    text = unicodedata.normalize("NFD", text or "")
    text = "".join(c for c in text if unicodedata.category(c) != "Mn")
    return re.sub(r"\s+", " ", text).strip().lower()


def visible_text(html: str) -> str:
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup(["script", "style", "noscript", "svg"]):
        tag.decompose()
    return re.sub(r"\s+", " ", soup.get_text(" ")).strip()


def digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def fetch_text(url: str) -> tuple[Optional[str], Optional[str]]:
    """Return (visible text, None) or (None, error message)."""
    try:
        r = requests.get(url, timeout=30, headers={"User-Agent": USER_AGENT})
        r.raise_for_status()
    except requests.RequestException as e:
        return None, str(e)
    return visible_text(r.text), None


_robots: dict[str, urllib.robotparser.RobotFileParser] = {}


def _allowed(url: str) -> bool:
    """Respect the site's robots.txt."""
    from urllib.parse import urlparse
    root = "{0.scheme}://{0.netloc}".format(urlparse(url))
    if root not in _robots:
        rp = urllib.robotparser.RobotFileParser()
        try:
            r = requests.get(root + "/robots.txt", timeout=15, headers={"User-Agent": USER_AGENT})
            rp.parse(r.text.splitlines() if r.status_code == 200 else [])
        except requests.RequestException:
            rp.parse([])
        _robots[root] = rp
    return _robots[root].can_fetch(USER_AGENT, url)


def fetch_raw(url: str) -> tuple[Optional[bytes], str]:
    """Return (bytes, content type) or (None, error message). Pauses 1 s between requests."""
    if not _allowed(url):
        return None, "blocked by robots.txt"
    time.sleep(1)
    try:
        r = requests.get(url, timeout=30, headers={"User-Agent": USER_AGENT})
        r.raise_for_status()
    except requests.RequestException as e:
        return None, str(e)
    return r.content[:15_000_000], r.headers.get("Content-Type", "").lower()


def parse_date(value: str) -> Optional[dt.date]:
    try:
        return dt.date.fromisoformat(value) if value else None
    except ValueError:
        return None


def load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def save_json(path: Path, data: dict) -> None:
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


# ---------------------------------------------------------------- AI extraction (optional)

EXTRACTION_SCHEMA = {
    "type": "object",
    "properties": {
        "leader_name": {"anyOf": [{"type": "string"}, {"type": "null"}]},
        "leader_title": {"anyOf": [{"type": "string"}, {"type": "null"}]},
        "term_start": {"anyOf": [{"type": "string"}, {"type": "null"}]},
        "term_end": {"anyOf": [{"type": "string"}, {"type": "null"}]},
        "official_email": {"anyOf": [{"type": "string"}, {"type": "null"}]},
        "official_phone": {"anyOf": [{"type": "string"}, {"type": "null"}]},
        "evidence_quote": {"anyOf": [{"type": "string"}, {"type": "null"}]},
    },
    "required": ["leader_name", "leader_title", "term_start", "term_end",
                 "official_email", "official_phone", "evidence_quote"],
    "additionalProperties": False,
}

EXTRACTION_PROMPT = """You read one page from the official website of a Masonic or para-Masonic body.

Body: {name}
Country: {country}
Top officer we are looking for: {title}

Report who currently holds that office according to THIS PAGE ONLY, and the body's
official (institutional) contact email and phone if the page shows them.
Rules:
- Use only what the page states. If something is not on the page, return null.
- Do not return personal phone numbers or personal emails; institutional ones only.
- Dates as YYYY-MM-DD when the page gives them, otherwise null.
- evidence_quote: copy, word for word, the short sentence from the page that names the officer.

Page text:
<page>
{text}
</page>"""


def make_ai_extractor() -> Callable[[dict, str], Optional[dict]]:
    """Build the Claude-based extractor. Needs ANTHROPIC_API_KEY."""
    import anthropic

    client = anthropic.Anthropic()
    model = os.environ.get("GET_ROBOT_MODEL", "claude-opus-5-5")

    def extract(body: dict, text: str) -> Optional[dict]:
        prompt = EXTRACTION_PROMPT.format(
            name=body["name"], country=body["country"],
            title=body.get("leader", {}).get("title") or "top officer", text=text)
        try:
            response = client.beta.messages.create(
                model=model,
                max_tokens=16000,
                betas=["server-side-fallback-2026-07-01"],
                fallbacks="default",
                output_config={"effort": "low", "format": {"type": "json_schema", "schema": EXTRACTION_SCHEMA}},
                messages=[{"role": "user", "content": prompt}],
            )
        except anthropic.RateLimitError:
            log.warning("AI rate limited for %s; will retry next run", body["id"])
            return None
        except anthropic.APIStatusError as e:
            log.warning("AI error %s for %s: %s", e.status_code, body["id"], e.message)
            return None
        except anthropic.APIConnectionError:
            log.warning("AI unreachable for %s", body["id"])
            return None
        if response.stop_reason != "end_turn":
            log.warning("AI stopped with %s for %s", response.stop_reason, body["id"])
            return None
        raw = "".join(b.text for b in response.content if b.type == "text")
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            log.warning("AI returned invalid JSON for %s", body["id"])
            return None

    return extract


# ---------------------------------------------------------------- storage

class JsonStore:
    """data/*.json files (used when no database is configured, and by the tests)."""

    def __init__(self, data_dir: Path):
        self.data_dir = Path(data_dir)

    def load(self) -> tuple[dict, dict, dict, dict, list]:
        d = self.data_dir
        entries = d / "recognition_entries.json"
        return (load_json(d / "directory.json"), load_json(d / "recognition_sources.json"),
                load_json(d / "review_queue.json"), load_json(d / "robot_state.json"),
                load_json(entries)["entries"] if entries.exists() else [])

    def known_ids(self, ids: list[str], queue: dict) -> set[str]:
        return {i["id"] for i in queue["items"]} & set(ids)

    def places(self) -> list[dict]:
        """Jurisdictions under study: [{"id", "iso", "sub"}]. The JSON files have none unless jurisdictions.json exists."""
        path = self.data_dir / "jurisdictions.json"
        rows = load_json(path).get("jurisdictions", []) if path.exists() else []
        return [r for r in rows if r.get("status") in ("study", "prestudy")]

    def save_prestudies(self, rows: list[dict]) -> None:
        pass  # the site reads data/prestudies.json directly

    def save(self, queue: dict, new_items: list[dict], state: dict, mapped: Optional[dict] = None) -> None:
        save_json(self.data_dir / "review_queue.json", queue)
        save_json(self.data_dir / "robot_state.json", state)
        if not mapped:
            return
        path = self.data_dir / "recognition_sources.json"
        sources = load_json(path)
        for s in sources["sources"]:
            if s["id"] in mapped:
                s.update(mapped[s["id"]]["meta"])
        save_json(path, sources)
        path = self.data_dir / "recognition_entries.json"
        entries = load_json(path)["entries"] if path.exists() else []
        for sid, m in mapped.items():
            if m["entries"] is not None:
                entries = [e for e in entries if e["source_id"] != sid] + m["entries"]
        save_json(path, {"_readme": "Written by the robot: every body found on each recognition list, with its country.",
                         "entries": entries})


class SupabaseStore:
    """The shared database, through its REST API, with the service role key (bypasses row level security)."""

    STATE_KEY = "main"

    def __init__(self, url: str, key: str, rest_base: Optional[str] = None, session: Optional[requests.Session] = None):
        self.base = (rest_base or url.rstrip("/") + "/rest/v1").rstrip("/")
        self.http = session or requests.Session()
        self.http.headers.update({"apikey": key, "Content-Type": "application/json"})
        if not key.startswith("sb_"):  # legacy JWT keys also go in Authorization; new sb_secret_ keys must not
            self.http.headers["Authorization"] = f"Bearer {key}"

    def _get(self, path: str) -> list:
        r = self.http.get(f"{self.base}/{path}", timeout=30)
        r.raise_for_status()
        return r.json()

    def _post(self, path: str, rows, prefer: str) -> None:
        if isinstance(rows, list):  # a bulk insert needs the same keys in every row
            keys = {k for row in rows for k in row}
            rows = [{k: row.get(k) for k in keys} for row in rows]
        r = self.http.post(f"{self.base}/{path}", json=rows, headers={"Prefer": prefer}, timeout=30)
        if r.status_code >= 400:
            log.error("database refused %s: %s", path.split("?")[0], r.text[:500])
        r.raise_for_status()

    def load(self) -> tuple[dict, dict, dict, dict, list]:
        state_rows = self._get(f"robot_state?key=eq.{self.STATE_KEY}&select=value")
        return (
            {"bodies": self._get("bodies?select=*")},
            {"sources": self._get("recognition_sources?select=*")},
            {"items": self._get("review_items?select=*&status=eq.pending")},
            state_rows[0]["value"] if state_rows else {},
            self._get("recognition_entries?select=*"),
        )

    def known_ids(self, ids: list[str], queue: dict) -> set[str]:
        """Review items with these ids, whatever their status (accepted / rejected ones included)."""
        if not ids:
            return set()
        found: set[str] = set()
        for i in range(0, len(ids), 100):  # keeps the address short
            rows = self._get("review_items?select=id&id=in.(" + ",".join(ids[i:i + 100]) + ")")
            found |= {r["id"] for r in rows}
        return found

    def places(self) -> list[dict]:
        return self._get("jurisdictions?select=id,iso,sub,status&status=in.(study,prestudy)&order=id")

    def save_prestudies(self, rows: list[dict]) -> None:
        if not rows:
            return
        try:
            self._post("prestudies?on_conflict=iso", rows, "resolution=merge-duplicates,return=minimal")
        except requests.HTTPError as e:  # table missing until supabase/schema.sql is run again
            log.warning("pre-studies not saved (%s): run supabase/schema.sql in Supabase", e)

    def save(self, queue: dict, new_items: list[dict], state: dict, mapped: Optional[dict] = None) -> None:
        if new_items:
            self._post("review_items", new_items, "return=minimal")
        self._post("robot_state", {"key": self.STATE_KEY, "value": state}, "resolution=merge-duplicates,return=minimal")
        for sid, m in (mapped or {}).items():
            r = self.http.patch(f"{self.base}/recognition_sources", params={"id": f"eq.{sid}"}, json=m["meta"], timeout=30)
            r.raise_for_status()
            if m["entries"] is None:
                continue
            if m["entries"]:
                self._post("recognition_entries?on_conflict=source_id,country,name", m["entries"],
                           "resolution=merge-duplicates,return=minimal")
            today = m["meta"]["checked"]
            r = self.http.delete(f"{self.base}/recognition_entries",
                                 params={"source_id": f"eq.{sid}", "last_seen": f"lt.{today}"}, timeout=30)
            r.raise_for_status()


# ---------------------------------------------------------------- the robot

class Robot:
    def __init__(self, store, today: dt.date,
                 fetch: Callable[[str], tuple[Optional[str], Optional[str]]] = fetch_text,
                 extractor: Optional[Callable[[dict, str], Optional[dict]]] = None,
                 fetch_bytes: Callable[[str], tuple[Optional[bytes], str]] = fetch_raw,
                 candidates: Optional[Path] = None, search: Optional[websearch.Search] = None,
                 prestudies: Optional[Path] = None):
        self.store = store if hasattr(store, "load") else JsonStore(store)  # a folder path still works
        self.today = today
        self.fetch = fetch
        self.extractor = extractor
        self.fetch_bytes = fetch_bytes
        self.candidates = candidates  # data/candidates.json: bodies found by research
        self.search = search          # optional web search (websearch.py)
        self.prestudies = prestudies  # data/prestudies.json: drafts compiled from public sources
        self.directory, self.sources, self.queue, self.state, self.entries = self.store.load()
        self.mapped: dict[str, dict] = {}
        self.state.setdefault("pages", {})
        self.state.setdefault("recognition", {})
        self.added: list[dict] = []

    # -- queue
    def suggest(self, body: dict, kind: str, field: Optional[str] = None, current=None, proposed=None,
                evidence_url: str = "", evidence_quote: str = "", source: str = "robot") -> None:
        for item in self.queue["items"]:
            if (item["status"] == "pending" and item["body_id"] == body["id"]
                    and item["kind"] == kind and item.get("proposed") == proposed):
                return  # already waiting for review
        item = {
            "id": uuid.uuid4().hex[:12], "created": self.today.isoformat(), "body_id": body["id"],
            "kind": kind, "field": field, "current": current, "proposed": proposed,
            "evidence_url": evidence_url, "evidence_quote": evidence_quote,
            "source": source, "status": "pending",
        }
        self.queue["items"].append(item)
        self.added.append(item)
        log.info("suggestion: %s %s %s", body["id"], kind, proposed or "")

    # -- 1. terms
    def check_terms(self, body: dict) -> None:
        leader = body.get("leader") or {}
        end = parse_date(leader.get("term_end", ""))
        if not end:
            return
        if end < self.today:
            self.suggest(body, "term_expired", "leader.name", current=leader.get("name"))
        elif (end - self.today).days <= TERM_WARNING_DAYS:
            self.suggest(body, "term_expiring", "leader.name", current=leader.get("name"))

    # -- 2. official sites
    def check_site(self, body: dict) -> None:
        url = body.get("watch_url") or body.get("website")
        if not url:
            return
        page = self.state["pages"].setdefault(url, {"hash": None, "checked": None, "failures": 0})
        text, error = self.fetch(url)
        page["checked"] = self.today.isoformat()
        if text is None:
            page["failures"] += 1
            log.info("could not load %s (%s)", url, error)
            if page["failures"] >= FAILURES_BEFORE_ALERT:
                self.suggest(body, "site_unreachable", evidence_url=url, evidence_quote=error or "")
            return
        page["failures"] = 0
        new_hash = digest(text)
        changed = page["hash"] is not None and page["hash"] != new_hash
        first_look = page["hash"] is None
        page["hash"] = new_hash
        if not (changed or first_look):
            return

        if self.extractor is None or len(text) > MAX_PAGE_CHARS:
            if changed:
                self.suggest(body, "site_changed", evidence_url=url)
            return

        info = self.extractor(body, text)
        if not info:
            if changed:
                self.suggest(body, "site_changed", evidence_url=url)
            return
        quote = info.get("evidence_quote") or ""
        leader = body.get("leader") or {}
        new_name = info.get("leader_name")
        if new_name and norm(new_name) != norm(leader.get("name", "")):
            self.suggest(body, "leader_change", "leader.name", current=leader.get("name") or None,
                         proposed=new_name, evidence_url=url, evidence_quote=quote, source="robot+ai")
        contact = body.get("contact") or {}
        for key, field in (("official_email", "email"), ("official_phone", "phone")):
            value = info.get(key)
            if value and norm(value) != norm(contact.get(field, "")):
                self.suggest(body, "contact_change", f"contact.{field}", current=contact.get(field) or None,
                             proposed=value, evidence_url=url, evidence_quote=quote, source="robot+ai")

    # -- 3. recognition lists
    def map_sources(self) -> None:
        """Find and read each source's list; keep the old map when the new one looks wrong."""
        today = self.today.isoformat()
        for source in self.sources["sources"]:
            sid, url, site = source["id"], source.get("url") or "", source.get("site") or ""
            if not (url or site):
                log.info("recognition source %s has no site or list address yet; skipped", sid)
                continue
            kind = "paramasonic" if source.get("category") == "paramasonic" else "masonic"
            result = (rec.read_list(url, self.fetch_bytes, kind) if url
                      else rec.find_list(site, self.fetch_bytes, kind=kind))
            previous = [e for e in self.entries if e["source_id"] == sid]
            meta = {"checked": today, "found_url": result["url"] or source.get("found_url") or ""}
            new_entries = None
            if not result["entries"]:
                meta["map_status"] = "unreachable" if result["error"] else "not_found"
                log.warning("recognition source %s: no list found (%s)", sid, result["error"] or f"{result['pages_read']} pages read")
            elif previous and len(result["entries"]) < len(previous) / 2:
                meta["map_status"] = "shrunk"
                log.warning("recognition source %s: list shrank from %d to %d; kept the old one",
                            sid, len(previous), len(result["entries"]))
            else:
                meta["map_status"] = "ok"
                first = {(e["country"], e["name"]): e.get("first_seen") or today for e in previous}
                new_entries = [{"source_id": sid, "country": e["country"], "name": e["name"],
                                "first_seen": first.get((e["country"], e["name"]), today), "last_seen": today}
                               for e in result["entries"]]
                self.entries = [e for e in self.entries if e["source_id"] != sid] + new_entries
                log.info("recognition source %s: %d bodies on %s", sid, len(new_entries), result["url"])
            meta["entry_count"] = len(new_entries if new_entries is not None else previous)
            self.mapped[sid] = {"meta": meta, "entries": new_entries}
            source.update(meta)

    def check_recognition(self) -> None:
        masonic = [b for b in self.directory["bodies"] if b.get("category") == "masonic" and not b.get("example")]
        for source in self.sources["sources"]:
            if source.get("category") == "paramasonic":
                continue  # organizations' maps say where they work, not who is recognized
            sid = source["id"]
            countries = set(source.get("countries") or [])  # empty = every country
            entries = [e for e in self.entries if e["source_id"] == sid]
            evidence = source.get("found_url") or source.get("url") or source.get("site") or ""
            haystack = None
            if not entries:
                if not source.get("url"):
                    continue
                text, error = self.fetch(source["url"])
                if text is None:
                    log.warning("could not load recognition list %s (%s)", sid, error)
                    continue
                haystack = norm(text)
            for body in masonic:
                if countries and body.get("country") not in countries:
                    continue
                names = [body["name"], *body.get("aliases", [])]
                if entries:
                    present = any(rec.matches_entry(names, body.get("territory", ""), e["name"], body.get("country", "")) for e in entries
                                  if e["country"] in (body.get("country"), ""))
                else:
                    present = any(norm(n) and norm(n) in haystack for n in names)
                status = (body.get("recognition", {}).get(sid) or {}).get("status", "unknown")
                if status == "listed" and not present:
                    self.suggest(body, "recognition_lost", f"recognition.{sid}", current="listed",
                                 proposed="not_listed", evidence_url=evidence)
                elif status != "listed" and present:
                    self.suggest(body, "recognition_found", f"recognition.{sid}", current=status,
                                 proposed="listed", evidence_url=evidence)

    # -- 4. research
    def import_candidates(self, path: Path) -> None:
        """Bodies found by research (data/candidates.json) go to the review queue once."""
        if not path.exists():
            return
        candidates = load_json(path).get("candidates", [])
        known = self.store.known_ids([c["id"] for c in candidates], self.queue)
        for c in candidates:
            if c["id"] in known:
                continue
            item = {"id": c["id"], "created": c.get("created") or self.today.isoformat(), "body_id": None,
                    "kind": "new_body", "field": None, "current": None, "proposed": None,
                    "evidence_url": c.get("evidence_url", ""), "evidence_quote": c.get("evidence_quote", ""),
                    "source": c.get("source", "research"), "status": "pending", "payload": c["body"]}
            self.queue["items"].append(item)
            self.added.append(item)
            log.info("research suggestion: %s (%s)", c["body"]["name"], c["body"]["country"])

    # -- 5. web leads
    @staticmethod
    def place_name(p: dict) -> str:
        country = rec.ENGLISH.get(p["iso"], p["iso"])
        sub = (p.get("sub") or {}).get("en", "") if isinstance(p.get("sub"), dict) else ""
        return f"{sub}, {country}" if sub else country

    def web_leads(self) -> None:
        places = self.store.places()
        if not places:
            return
        # a different slice of places each week when there are more than MAX_PLACES_PER_RUN
        start = self.state.get("web_offset", 0) % len(places)
        chosen = (places[start:] + places[:start])[:websearch.MAX_PLACES_PER_RUN]
        self.state["web_offset"] = start + len(chosen)
        found: list[dict] = []
        for p in chosen:
            place = self.place_name(p)
            queries = [(t, q, "masonic") for t, q in websearch.QUERIES]
            if p.get("status") == "prestudy":
                queries += [(a, q, a) for a, q in websearch.PRESTUDY_QUERIES]
            for topic, q, area in queries:
                query = q.format(place=place)
                try:
                    results = self.search(query)
                except Exception as e:  # quota, network: stop quietly, try again next week
                    log.warning("web search stopped: %s", e)
                    self._add_leads(found)
                    return
                for r in results:
                    if r.get("url", "").startswith("http"):
                        found.append({"id": websearch.lead_id(r["url"]), "place": p, "topic": topic, "area": area,
                                      "query": query, **r})
        self._add_leads(found)

    def _add_leads(self, found: list[dict]) -> None:
        known = self.store.known_ids(sorted({f["id"] for f in found}), self.queue)
        for f in found:
            if f["id"] in known:
                continue
            known.add(f["id"])
            item = {"id": f["id"], "created": self.today.isoformat(), "body_id": None, "kind": "web_lead",
                    "field": None, "current": None, "proposed": None, "evidence_url": f["url"],
                    "evidence_quote": (f.get("snippet") or "")[:500], "source": "web_search", "status": "pending",
                    "payload": {"title": f.get("title", "")[:300], "country": f["place"]["iso"],
                                "jurisdiction": f["place"]["id"], "topic": f["topic"], "area": f["area"],
                                "query": f["query"]}}
            self.queue["items"].append(item)
            self.added.append(item)
            log.info("web lead: %s (%s)", f["url"], f["query"])

    def run(self) -> list[dict]:
        for body in self.directory["bodies"]:
            if body.get("example"):
                continue  # fictional placeholders: nothing real to check
            self.check_terms(body)
            self.check_site(body)
        self.map_sources()
        self.check_recognition()
        for a, b in rec.duplicates([x for x in self.directory["bodies"] if not x.get("example")]):
            log.warning("possible duplicate in the directory (%s): %r [%s] = %r [%s]", a.get("country"),
                        a.get("name"), a.get("territory") or "national", b.get("name"), b.get("territory") or "national")
        if self.candidates:
            self.import_candidates(self.candidates)
        if self.search:
            self.web_leads()
        if self.prestudies and self.prestudies.exists():
            rows = [{"iso": x["iso"], "areas": x.get("areas", {}), "summary": x.get("summary", ""),
                     "updated": x.get("updated") or self.today.isoformat()}
                    for x in load_json(self.prestudies).get("prestudies", [])]
            self.store.save_prestudies(rows)
            log.info("pre-studies: %d", len(rows))
        self.store.save(self.queue, self.added, self.state, self.mapped)
        return self.added


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", default="data", type=Path)
    ap.add_argument("--today", help="YYYY-MM-DD (default: today)")
    ap.add_argument("--no-ai", action="store_true", help="never call the Anthropic API")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")

    today = dt.date.fromisoformat(args.today) if args.today else dt.date.today()
    use_ai = not args.no_ai and bool(os.environ.get("ANTHROPIC_API_KEY"))
    log.info("AI extraction %s", "on" if use_ai else "off")
    url, key = os.environ.get("SUPABASE_URL"), os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    store = SupabaseStore(url, key) if url and key else JsonStore(args.data)
    log.info("storage: %s", "database (Supabase)" if url and key else f"JSON files in {args.data}")
    robot = Robot(store, today, extractor=make_ai_extractor() if use_ai else None,
                  candidates=Path(__file__).resolve().parent.parent / "data" / "candidates.json",
                  search=websearch.from_env(),
                  prestudies=Path(__file__).resolve().parent.parent / "data" / "prestudies.json")
    log.info("web search %s", "on" if robot.search else "off (no BRAVE_API_KEY / TAVILY_API_KEY)")
    added = robot.run()
    log.info("%d new suggestion(s)", len(added))
    return 0


if __name__ == "__main__":
    sys.exit(main())
