"""Tests for the directory robot. No network and no API calls: fetch and the AI are faked."""
import datetime as dt
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import robot as R  # noqa: E402

TODAY = dt.date(2026, 12, 20)


def body(**over):
    b = {
        "id": "gl-x", "country": "XX", "category": "masonic", "type": "grand_lodge",
        "name": "Grand Lodge of Testland", "aliases": ["Gran Logia de Testlandia"],
        "website": "https://gl.test", "watch_url": "https://gl.test/gm",
        "leader": {"title": "Grand Master", "name": "Ana Souza", "term_start": "2025-01-01", "term_end": "2027-06-30"},
        "contact": {"email": "office@gl.test", "phone": ""},
        "recognition": {"CGMNA": {"status": "listed"}},
    }
    b.update(over)
    return b


@pytest.fixture
def data_dir(tmp_path):
    def make(bodies, sources=None, state=None):
        (tmp_path / "directory.json").write_text(json.dumps({"bodies": bodies}))
        (tmp_path / "recognition_sources.json").write_text(json.dumps({"sources": sources or []}))
        (tmp_path / "review_queue.json").write_text(json.dumps({"items": []}))
        (tmp_path / "robot_state.json").write_text(json.dumps(state or {"pages": {}, "recognition": {}}))
        return tmp_path
    return make


def fake_fetch(pages):
    def fetch(url):
        if url in pages:
            return R.visible_text(pages[url]), None
        return None, "connection refused"
    return fetch


def fake_bytes(pages):
    def fetch(url):
        if url in pages:
            return pages[url].encode("utf-8"), "text/html; charset=utf-8"
        return None, "connection refused"
    return fetch


def kinds(robot):
    return [i["kind"] for i in robot.added]


def test_term_expired_and_expiring(data_dir):
    d = data_dir([
        body(id="a", watch_url="", website="", leader={"name": "X", "term_end": "2026-12-01"}),
        body(id="b", watch_url="", website="", leader={"name": "Y", "term_end": "2027-01-10"}),
        body(id="c", watch_url="", website="", leader={"name": "Z", "term_end": "2027-12-31"}),
    ])
    r = R.Robot(d, TODAY, fetch=fake_fetch({}), fetch_bytes=fake_bytes({}))
    r.run()
    assert {(i["body_id"], i["kind"]) for i in r.added} == {("a", "term_expired"), ("b", "term_expiring")}


def test_examples_are_skipped(data_dir):
    d = data_dir([body(example=True, leader={"name": "X", "term_end": "2020-01-01"})])
    r = R.Robot(d, TODAY, fetch=fake_fetch({}), fetch_bytes=fake_bytes({}))
    assert r.run() == []


def test_site_change_without_ai(data_dir):
    url = "https://gl.test/gm"
    d = data_dir([body()])
    R.Robot(d, TODAY, fetch=fake_fetch({url: "<p>Grand Master Ana Souza</p>"}), fetch_bytes=fake_bytes({url: "<p>Grand Master Ana Souza</p>"})).run()  # first look: baseline only
    r = R.Robot(d, TODAY, fetch=fake_fetch({url: "<p>Grand Master Bruno Lima</p>"}), fetch_bytes=fake_bytes({url: "<p>Grand Master Bruno Lima</p>"}))
    r.run()
    assert kinds(r) == ["site_changed"]


def test_unchanged_site_is_quiet(data_dir):
    url = "https://gl.test/gm"
    d = data_dir([body()])
    page = {url: "<p>Grand Master Ana Souza</p><script>var t=1</script>"}
    R.Robot(d, TODAY, fetch=fake_fetch(page)).run()
    r = R.Robot(d, TODAY, fetch=fake_fetch(page))
    assert r.run() == []


def test_unreachable_after_three_failures(data_dir):
    d = data_dir([body()])
    for _ in range(2):
        assert R.Robot(d, TODAY, fetch=fake_fetch({}), fetch_bytes=fake_bytes({})).run() == []
    r = R.Robot(d, TODAY, fetch=fake_fetch({}), fetch_bytes=fake_bytes({}))
    r.run()
    assert kinds(r) == ["site_unreachable"]


def test_ai_suggests_leader_and_contact_with_quote(data_dir):
    url = "https://gl.test/gm"
    d = data_dir([body()])

    def extractor(b, text):
        assert "Bruno" in text
        return {"leader_name": "Bruno Lima", "leader_title": "Grand Master", "term_start": None, "term_end": None,
                "official_email": "secretaria@gl.test", "official_phone": None,
                "evidence_quote": "Bruno Lima was installed as Grand Master."}

    r = R.Robot(d, TODAY, fetch=fake_fetch({url: "<p>Bruno Lima was installed as Grand Master.</p>"}), fetch_bytes=fake_bytes({url: "<p>Bruno Lima was installed as Grand Master.</p>"}), extractor=extractor)
    r.run()
    by_kind = {i["kind"]: i for i in r.added}
    assert by_kind["leader_change"]["proposed"] == "Bruno Lima"
    assert by_kind["leader_change"]["current"] == "Ana Souza"
    assert by_kind["leader_change"]["evidence_quote"].startswith("Bruno Lima")
    assert by_kind["contact_change"]["proposed"] == "secretaria@gl.test"


def test_ai_same_leader_ignores_accents_and_case(data_dir):
    d = data_dir([body(leader={"title": "Grand Master", "name": "José Álvares"})])
    extractor = lambda b, t: {"leader_name": "JOSE ALVARES", "official_email": None, "official_phone": None,
                              "evidence_quote": "x"}
    r = R.Robot(d, TODAY, fetch=fake_fetch({"https://gl.test/gm": "<p>José</p>"}), fetch_bytes=fake_bytes({"https://gl.test/gm": "<p>José</p>"}), extractor=extractor)
    assert r.run() == []


def test_duplicate_suggestions_are_not_repeated(data_dir):
    d = data_dir([body(watch_url="", website="", leader={"name": "X", "term_end": "2026-12-01"})])
    R.Robot(d, TODAY, fetch=fake_fetch({}), fetch_bytes=fake_bytes({})).run()
    r = R.Robot(d, TODAY, fetch=fake_fetch({}), fetch_bytes=fake_bytes({}))
    assert r.run() == []
    assert len(json.loads((d / "review_queue.json").read_text())["items"]) == 1


def test_recognition_lost_and_found(data_dir):
    src = [{"id": "CGMNA", "url": "https://list.test"}]
    d = data_dir([
        body(id="kept", watch_url="", website=""),
        body(id="gone", name="Grand Lodge of Elsewhere", aliases=[], watch_url="", website=""),
        body(id="new", name="Grand Lodge of Newland", aliases=[], watch_url="", website="",
             recognition={"CGMNA": {"status": "not_listed"}}),
    ], sources=src)
    page = "<ul><li>GRAN LOGIA DE TESTLANDIA</li><li>Grand Lodge of Newland</li></ul>"
    r = R.Robot(d, TODAY, fetch=fake_fetch({"https://list.test": page}), fetch_bytes=fake_bytes({"https://list.test": page}))
    r.run()
    assert {(i["body_id"], i["kind"]) for i in r.added} == {("gone", "recognition_lost"), ("new", "recognition_found")}


def test_source_only_checks_its_countries(data_dir):
    src = [{"id": "GLX", "url": "https://list.test", "countries": ["CO", "EC"]}]
    d = data_dir([
        body(id="co", country="CO", name="Gran Logia de Colombia", aliases=[], watch_url="", website="", recognition={}),
        body(id="de", country="DE", name="Grand Lodge of Germany", aliases=[], watch_url="", website="", recognition={}),
    ], sources=src)
    page = "<p>Gran Logia de Colombia</p><p>Grand Lodge of Germany</p>"
    r = R.Robot(d, TODAY, fetch=fake_fetch({"https://list.test": page}), fetch_bytes=fake_bytes({"https://list.test": page}))
    r.run()
    assert [(i["body_id"], i["kind"]) for i in r.added] == [("co", "recognition_found")]


def test_source_without_url_is_skipped(data_dir):
    d = data_dir([body(watch_url="", website="")], sources=[{"id": "CMI", "url": ""}])
    assert R.Robot(d, TODAY, fetch=fake_fetch({}), fetch_bytes=fake_bytes({})).run() == []


def test_real_data_files_are_valid_and_robot_runs(tmp_path):
    """The repository's data/ files load and the robot runs on them offline."""
    import shutil
    src = Path(__file__).resolve().parents[2] / "data"
    for f in src.glob("*.json"):
        shutil.copy(f, tmp_path / f.name)
    R.Robot(tmp_path, TODAY, fetch=fake_fetch({}), fetch_bytes=fake_bytes({})).run()


# ---------------------------------------------------------------- SupabaseStore (fake HTTP)

class FakeResponse:
    def __init__(self, data=None, status=200):
        self.data, self.status_code = data, status

    def json(self):
        return self.data

    def raise_for_status(self):
        if self.status_code >= 400:
            raise R.requests.HTTPError(str(self.status_code))


class FakeSession:
    def __init__(self, tables):
        self.headers, self.tables, self.posts = {}, tables, []

    def get(self, url, timeout):
        table = url.rsplit("/", 1)[1].split("?")[0]
        return FakeResponse(self.tables.get(table, []))

    def post(self, url, json, headers, timeout):
        self.posts.append((url.rsplit("/", 1)[1], json, headers["Prefer"]))
        return FakeResponse()


def test_supabase_store_reads_and_writes_suggestions():
    sess = FakeSession({"bodies": [body(watch_url="", website="", leader={"name": "X", "term_end": "2026-12-01"})]})
    store = R.SupabaseStore("https://abc.supabase.co", "legacy.jwt.key", session=sess)
    assert sess.headers["Authorization"] == "Bearer legacy.jwt.key"
    r = R.Robot(store, TODAY, fetch=fake_fetch({}), fetch_bytes=fake_bytes({}))
    r.run()
    tables = [p[0] for p in sess.posts]
    assert tables == ["review_items", "robot_state"]
    assert sess.posts[0][1][0]["kind"] == "term_expired"
    assert "merge-duplicates" in sess.posts[1][2]


def test_supabase_new_secret_key_is_not_sent_as_bearer():
    sess = FakeSession({})
    R.SupabaseStore("https://abc.supabase.co", "sb_secret_xyz", session=sess)
    assert sess.headers["apikey"] == "sb_secret_xyz" and "Authorization" not in sess.headers


# ---------------------------------------------------------------- mapping recognition lists

LIST_PAGE = """<html><body><h1>Grand Lodges in amity</h1>
<h2>Americas</h2><h3>Argentina</h3><ul><li>Gran Logia de la Argentina de Libres y Aceptados Masones</li></ul>
<h3>Brazil</h3><ul><li>Grande Oriente do Brasil</li><li>Grande Loja Maçônica do Estado de São Paulo</li></ul>
<h3>Colombia</h3><ul><li>Gran Logia Nacional de Colombia (1922)</li></ul>
<h3>United States of America</h3><ul><li>Grand Lodge of Ohio</li><li>Grand Lodge of Georgia</li></ul>
<h2>Europe</h2><p>Germany – United Grand Lodges of Germany</p><p>Grand Lodge of Scotland</p>
</body></html>"""
HOME = """<html><body><a href="/about">About us</a><a href="/news">News</a>
<a href="/about/fraternal-relations">Fraternal relations</a><a href="https://other.test/x">Elsewhere</a></body></html>"""


def test_extracts_bodies_with_their_country():
    from recognition import extract_entries, html_lines
    got = {(e["country"], e["name"]) for e in extract_entries(html_lines(LIST_PAGE))}
    assert got == {
        ("AR", "Gran Logia de la Argentina de Libres y Aceptados Masones"),
        ("BR", "Grande Oriente do Brasil"), ("BR", "Grande Loja Maçônica do Estado de São Paulo"),
        ("CO", "Gran Logia Nacional de Colombia"),
        ("US", "Grand Lodge of Ohio"), ("US", "Grand Lodge of Georgia"),
        ("DE", "United Grand Lodges of Germany"), ("GB", "Grand Lodge of Scotland"),
    }


def test_finds_the_list_from_the_home_page(data_dir):
    pages = {"https://gl.test/": HOME, "https://gl.test/about": "<p>History</p>",
             "https://gl.test/news": "<p>Grand Lodge of Testland news</p>",
             "https://gl.test/about/fraternal-relations": LIST_PAGE}
    d = data_dir([], sources=[{"id": "GLT", "name": "GL Test", "url": "", "site": "https://gl.test/"}])
    r = R.Robot(d, TODAY, fetch=fake_fetch(pages), fetch_bytes=fake_bytes(pages))
    r.run()
    src = json.loads((d / "recognition_sources.json").read_text())["sources"][0]
    assert src["found_url"] == "https://gl.test/about/fraternal-relations"
    assert src["map_status"] == "ok" and src["entry_count"] == 8
    entries = json.loads((d / "recognition_entries.json").read_text())["entries"]
    assert {e["source_id"] for e in entries} == {"GLT"}
    assert ("CO", "Gran Logia Nacional de Colombia") in {(e["country"], e["name"]) for e in entries}


def test_site_without_a_list(data_dir):
    pages = {"https://gl.test/": HOME}
    d = data_dir([], sources=[{"id": "GLT", "name": "GL Test", "url": "", "site": "https://gl.test/"}])
    R.Robot(d, TODAY, fetch=fake_fetch(pages), fetch_bytes=fake_bytes(pages)).run()
    src = json.loads((d / "recognition_sources.json").read_text())["sources"][0]
    assert src["map_status"] == "not_found" and src["entry_count"] == 0


def test_shrunken_list_keeps_the_old_map(data_dir):
    url = "https://gl.test/list"
    states = ["Ohio", "Iowa", "Utah", "Texas", "Maine", "Idaho", "Kansas", "Nevada", "Oregon", "Vermont", "Alaska", "Hawaii"]
    page = lambda names: "".join(f"<p>Grand Lodge of {n}</p>" for n in names)
    d = data_dir([], sources=[{"id": "GLT", "name": "GL Test", "url": url}])
    R.Robot(d, TODAY, fetch=fake_fetch({}), fetch_bytes=fake_bytes({url: page(states)})).run()
    R.Robot(d, TODAY + dt.timedelta(days=7), fetch=fake_fetch({}), fetch_bytes=fake_bytes({url: page(states[:5])})).run()
    src = json.loads((d / "recognition_sources.json").read_text())["sources"][0]
    assert src["map_status"] == "shrunk" and src["entry_count"] == 12
    assert len(json.loads((d / "recognition_entries.json").read_text())["entries"]) == 12
    R.Robot(d, TODAY + dt.timedelta(days=14), fetch=fake_fetch({}), fetch_bytes=fake_bytes({url: page(states[:10])})).run()
    src = json.loads((d / "recognition_sources.json").read_text())["sources"][0]
    assert src["map_status"] == "ok" and src["entry_count"] == 10
    first = {e["name"]: e["first_seen"] for e in json.loads((d / "recognition_entries.json").read_text())["entries"]}
    assert first["Grand Lodge of Ohio"] == TODAY.isoformat()


def test_directory_body_leaving_a_mapped_list(data_dir):
    url = "https://gl.test/list"
    gl = body(id="co", country="CO", name="Gran Logia Nacional de Colombia", aliases=[], watch_url="", website="",
              recognition={"GLT": {"status": "listed"}})
    other = body(id="de", country="DE", name="Grand Lodge of Germany Old", aliases=[], watch_url="", website="",
                 recognition={"GLT": {"status": "listed"}})
    d = data_dir([gl, other], sources=[{"id": "GLT", "name": "GL Test", "url": url}])
    r = R.Robot(d, TODAY, fetch=fake_fetch({}), fetch_bytes=fake_bytes({url: LIST_PAGE}))
    r.run()
    assert [(i["body_id"], i["kind"]) for i in r.added] == [("de", "recognition_lost")]


ORG_HOME = """<a href="/leaders">Our Leaders</a><a href="/locator">Bethel Locator</a>"""
ORG_LEADERS = """<p>Committees</p><p>Ana</p><p>Bolivia</p><p>Mike</p><p>Germany</p><p>Bud</p><p>Paraguay</p>
<p>Rosa</p><p>Philippines</p><p>Kelen</p><p>Brazil</p><p>Tom</p><p>Canada</p><p>Ohio</p>"""
ORG_LOCATOR = """<h2>Our Locations</h2><p>Australia</p><p>Brazil</p><p>Canada</p><p>Philippines</p><p>United States</p>
<p>Supremo Conselho da Ordem DeMolay para o Brasil</p>"""


def test_organization_countries_come_from_the_locations_page(data_dir):
    pages = {"https://org.test/": ORG_HOME, "https://org.test/leaders": ORG_LEADERS, "https://org.test/locator": ORG_LOCATOR}
    d = data_dir([], sources=[{"id": "ORG", "name": "Org", "category": "paramasonic", "org": "demolay",
                               "url": "", "site": "https://org.test/"}])
    R.Robot(d, TODAY, fetch=fake_fetch(pages), fetch_bytes=fake_bytes(pages)).run()
    src = json.loads((d / "recognition_sources.json").read_text())["sources"][0]
    assert src["found_url"] == "https://org.test/locator"
    entries = json.loads((d / "recognition_entries.json").read_text())["entries"]
    assert sorted({e["country"] for e in entries}) == ["AU", "BR", "CA", "PH", "US"]
    assert ("BR", "Supremo Conselho da Ordem DeMolay para o Brasil") in {(e["country"], e["name"]) for e in entries}


def test_a_state_name_alone_is_not_a_country():
    from recognition import extract_presence
    got = {e["country"] for e in extract_presence(["Ohio", "Georgia", "Queensland", "Chile"])}
    assert got == {"CL"}


def test_demolay_style_list_on_one_line():
    from recognition import extract_presence, html_lines
    page = ("<h2>Jurisdictions</h2><p>Argentina | Aruba | Baja California | Bolivia | Bulgaria | Ecuador | France | "
            "Germany | Greece | Italy | Japan | Paraguay | Peru | Romania | Serbia | South Africa | Uruguay</p>"
            "<h2>Independent Supreme Councils</h2><p>Australia</p><p>Philippines</p><p>Canada</p><p>Brazil</p>")
    got = {e["country"] for e in extract_presence(html_lines(page))}
    assert {"MX", "BO", "BG", "EC", "DE", "GR", "AU", "BR"} <= got
    assert "US" not in got


def test_research_candidates_enter_the_queue_once(data_dir, tmp_path):
    cand = tmp_path / "candidates.json"
    cand.write_text(json.dumps({"candidates": [{"id": "r-1", "evidence_url": "https://x.test", "evidence_quote": "q",
                                                "body": {"name": "Grand Lodge of Testland", "country": "XX",
                                                         "category": "masonic", "type": "grand_lodge"}}]}))
    d = data_dir([])
    r = R.Robot(d, TODAY, fetch=fake_fetch({}), fetch_bytes=fake_bytes({}), candidates=cand)
    r.run()
    assert [(i["id"], i["kind"], i["payload"]["name"]) for i in r.added] == [("r-1", "new_body", "Grand Lodge of Testland")]
    q = json.loads((d / "review_queue.json").read_text())
    q["items"][0]["status"] = "rejected"
    (d / "review_queue.json").write_text(json.dumps(q))
    r = R.Robot(d, TODAY, fetch=fake_fetch({}), fetch_bytes=fake_bytes({}), candidates=cand)
    assert r.run() == []


def test_web_leads_for_places_under_study(data_dir):
    d = data_dir([])
    (d / "jurisdictions.json").write_text(json.dumps({"jurisdictions": [
        {"id": "bo", "iso": "BO", "sub": None, "status": "study"},
        {"id": "gb-sct", "iso": "GB", "sub": {"en": "Scotland"}, "status": "study"},
        {"id": "py", "iso": "PY", "sub": None, "status": "paused"}]}))
    asked = []

    def search(q):
        asked.append(q)
        return [{"title": "GL", "url": "https://gl.test/", "snippet": "s"},          # same link for every query
                {"title": q, "url": "https://x.test/" + q.replace(" ", "-"), "snippet": ""},
                {"title": "bad", "url": "javascript:x", "snippet": ""}]
    r = R.Robot(d, TODAY, fetch=fake_fetch({}), fetch_bytes=fake_bytes({}), search=search)
    r.run()
    assert len(asked) == 6                                   # 2 places under study x 3 topics; paused skipped
    assert "Grand Lodge freemasons Scotland, United Kingdom official" in asked
    leads = [i for i in r.added if i["kind"] == "web_lead"]
    assert len(leads) == 7                                   # gl.test once + 6 distinct links
    assert {i["payload"]["country"] for i in leads} == {"BO", "GB"}
    # next week: the same links are not suggested again
    r = R.Robot(d, TODAY, fetch=fake_fetch({}), fetch_bytes=fake_bytes({}), search=search)
    r.run()
    assert [i for i in r.added if i["kind"] == "web_lead"] == []


def test_web_search_failure_keeps_what_was_found(data_dir):
    d = data_dir([])
    (d / "jurisdictions.json").write_text(json.dumps({"jurisdictions": [
        {"id": "bo", "iso": "BO", "sub": None, "status": "study"}]}))
    calls = []

    def search(q):
        calls.append(q)
        if len(calls) > 1:
            raise RuntimeError("429 quota")
        return [{"title": "t", "url": "https://gl.test/a", "snippet": ""}]
    r = R.Robot(d, TODAY, fetch=fake_fetch({}), fetch_bytes=fake_bytes({}), search=search)
    r.run()
    assert [i["evidence_url"] for i in r.added] == ["https://gl.test/a"]


def test_web_lead_id_ignores_www_and_slash():
    import websearch
    assert websearch.lead_id("http://www.gl.test/a/") == websearch.lead_id("https://gl.test/a")


def test_database_bulk_insert_has_the_same_keys_in_every_row():
    sent = []

    class Resp:
        status_code, text = 201, ""
        def raise_for_status(self): pass

    class Session:
        headers = {}
        def post(self, url, json=None, headers=None, timeout=None):
            sent.append(json)
            return Resp()
    s = R.SupabaseStore("https://db.test", "sb_secret_x", session=Session())
    s._post("review_items", [{"id": "a", "kind": "recognition_found"}, {"id": "b", "kind": "new_body", "payload": {}}],
            "return=minimal")
    assert [sorted(r) for r in sent[0]] == [["id", "kind", "payload"]] * 2
    assert sent[0][0]["payload"] is None


def test_prestudy_places_get_area_searches_and_drafts_are_synced(data_dir, tmp_path):
    d = data_dir([])
    (d / "jurisdictions.json").write_text(json.dumps({"jurisdictions": [
        {"id": "py", "iso": "PY", "sub": None, "status": "prestudy"}]}))
    pre = tmp_path / "pre.json"
    pre.write_text(json.dumps({"prestudies": [{"iso": "PY", "summary": "s", "areas": {"legal": {"text": "t", "sources": []}}}]}))
    asked = []

    def search(q):
        asked.append(q)
        return [{"title": q, "url": "https://x.test/" + q.replace(" ", "-"), "snippet": ""}]
    saved = []
    store = R.JsonStore(d)
    store.save_prestudies = saved.extend
    r = R.Robot(store, TODAY, fetch=fake_fetch({}), fetch_bytes=fake_bytes({}), search=search, prestudies=pre)
    r.run()
    assert len(asked) == 7                                   # 3 masonic + 4 area searches
    areas = {i["payload"]["area"] for i in r.added if i["kind"] == "web_lead"}
    assert areas == {"masonic", "legal", "ypp", "insurance", "sourcing"}
    assert saved and saved[0]["iso"] == "PY" and saved[0]["areas"]["legal"]["text"] == "t"



def test_name_matching_across_languages():
    """A list in English must find a body recorded under its own-language name (and city)."""
    from recognition import matches_entry as m
    yes = [(["Gran Logia Nacional de Colombia"], "Barranquilla", "Grand Lodge of Colombia at Barranquilla"),
           (["Gran Logia de Colombia"], "Bogotá", "Grand Lodge of Colombia at Bogota"),
           (["Grande Oriente do Brasil"], "", "Grand Orient of Brazil"),
           (["Gran Logia del Ecuador"], "", "Grand Lodge of Ecuador"),
           (["Grand Lodge of Scotland"], "", "Grand Lodge of Antient Free and Accepted Masons of Scotland"),
           (["Vereinigte Großlogen von Deutschland"], "", "United Grand Lodges of Germany")]
    no = [(["Gran Logia de Colombia"], "Bogotá", "Grand Lodge of Colombia at Barranquilla"),
          (["Serenísima Gran Logia Nacional de Colombia"], "Cartagena", "Grand Lodge of Colombia at Barranquilla"),
          (["Grand Lodge of Greece"], "", "National Grand Lodge of Greece"),
          (["Grande Loja Maçônica do Estado de São Paulo"], "São Paulo", "Grand Lodge of Brazil")]
    for names, terr, entry in yes:
        assert m(names, terr, entry), (names, entry)
    for names, terr, entry in no:
        assert not m(names, terr, entry), (names, entry)


def test_country_from_neighbours_and_adjectives():
    """UGLE lists bodies by region, in country order, with no country headings."""
    from recognition import extract_entries, html_lines
    page = """<h2>South America</h2><p>Grand Orient of Brazil</p><p>Grand Orient Paulista</p><p>Grand Lodge of the State of Bahia</p>
    <p>Grand Lodge of Colombia at Cartagena</p><p>Grand Lodge Benjamin Herrera</p><p>Grand Lodge Oriental of Colombia</p>
    <p>Grand Lodge of Los Andes</p><p>Grand Lodge of Ecuador</p>
    <h2>Europe</h2><p>Grande Loge Nationale Française</p>"""
    got = {e["name"]: e["country"] for e in extract_entries(html_lines(page))}
    assert got["Grand Orient Paulista"] == "BR"
    assert got["Grand Lodge Benjamin Herrera"] == "CO"
    assert got["Grand Lodge of Los Andes"] == ""          # between Colombia and Ecuador: not guessed
    assert got["Grande Loge Nationale Française"] == "FR"


def test_duplicates_in_directory():
    from recognition import duplicates
    mk = lambda n, t="", c="CO": {"name": n, "territory": t, "country": c, "category": "masonic"}
    a, b, c = mk("Gran Logia Nacional de Colombia", "Barranquilla"), mk("Grand Lodge of Colombia at Barranquilla"), mk("Gran Logia de Colombia", "Bogotá")
    d, e = mk("Grand Lodge of Greece", c="GR"), mk("Grand Lodge of Greece", c="GR")
    assert duplicates([a, b, c, d, e]) == [(a, b), (d, e)]
