"""Optional weekly web search: finds leads (Grand Lodges, DeMolay, Rainbow) for the places under study.

Off unless a search API key is set as a GitHub secret:
  BRAVE_API_KEY   - Brave Search API (https://brave.com/search/api/)
  TAVILY_API_KEY  - Tavily (https://tavily.com/)
Results only go to the review queue as "web lead" items: a person opens the link and decides.
"""
from __future__ import annotations

import hashlib
import logging
import os
from typing import Callable, Optional

import requests

log = logging.getLogger("robot")

Result = dict  # {"title", "url", "snippet"}
Search = Callable[[str], list[Result]]

# What to look for in each place. {place} is "Scotland, United Kingdom", "Bolivia"...
QUERIES = [
    ("masonic", "Grand Lodge freemasons {place} official"),
    ("demolay", "DeMolay {place}"),
    ("rainbow", "Rainbow Girls {place}"),
]
# Places in pre-study also get searches for the other feasibility areas: links for the person responsible.
PRESTUDY_QUERIES = [
    ("legal", "{place} non-profit association registration law foreign organization"),
    ("ypp", "{place} child protection law minors background check"),
    ("insurance", "{place} general liability insurance non-profit youth organization"),
    ("sourcing", "{place} trademark registration office"),
]
RESULTS_PER_QUERY = 3
MAX_PLACES_PER_RUN = 25   # keeps a run near 75 searches, well inside free monthly quotas


def brave(key: str, session: Optional[requests.Session] = None) -> Search:
    http = session or requests.Session()

    def search(query: str) -> list[Result]:
        r = http.get("https://api.search.brave.com/res/v1/web/search",
                     params={"q": query, "count": RESULTS_PER_QUERY},
                     headers={"X-Subscription-Token": key, "Accept": "application/json"}, timeout=30)
        r.raise_for_status()
        return [{"title": x.get("title", ""), "url": x.get("url", ""), "snippet": x.get("description", "")}
                for x in (r.json().get("web") or {}).get("results", [])]
    return search


def tavily(key: str, session: Optional[requests.Session] = None) -> Search:
    http = session or requests.Session()

    def search(query: str) -> list[Result]:
        r = http.post("https://api.tavily.com/search",
                      json={"query": query, "max_results": RESULTS_PER_QUERY},
                      headers={"Authorization": f"Bearer {key}"}, timeout=30)
        r.raise_for_status()
        return [{"title": x.get("title", ""), "url": x.get("url", ""), "snippet": x.get("content", "")}
                for x in r.json().get("results", [])]
    return search


def from_env() -> Optional[Search]:
    if os.environ.get("BRAVE_API_KEY"):
        return brave(os.environ["BRAVE_API_KEY"])
    if os.environ.get("TAVILY_API_KEY"):
        return tavily(os.environ["TAVILY_API_KEY"])
    return None


def lead_id(url: str) -> str:
    """Same link -> same review item id, so a link is suggested only once, ever."""
    u = url.strip().rstrip("/").lower().replace("http://", "https://").replace("://www.", "://")
    return "web-" + hashlib.sha1(u.encode()).hexdigest()[:16]
