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


def kinds(robot):
    return [i["kind"] for i in robot.added]


def test_term_expired_and_expiring(data_dir):
    d = data_dir([
        body(id="a", watch_url="", website="", leader={"name": "X", "term_end": "2026-12-01"}),
        body(id="b", watch_url="", website="", leader={"name": "Y", "term_end": "2027-01-10"}),
        body(id="c", watch_url="", website="", leader={"name": "Z", "term_end": "2027-12-31"}),
    ])
    r = R.Robot(d, TODAY, fetch=fake_fetch({}))
    r.run()
    assert {(i["body_id"], i["kind"]) for i in r.added} == {("a", "term_expired"), ("b", "term_expiring")}


def test_examples_are_skipped(data_dir):
    d = data_dir([body(example=True, leader={"name": "X", "term_end": "2020-01-01"})])
    r = R.Robot(d, TODAY, fetch=fake_fetch({}))
    assert r.run() == []


def test_site_change_without_ai(data_dir):
    url = "https://gl.test/gm"
    d = data_dir([body()])
    R.Robot(d, TODAY, fetch=fake_fetch({url: "<p>Grand Master Ana Souza</p>"})).run()  # first look: baseline only
    r = R.Robot(d, TODAY, fetch=fake_fetch({url: "<p>Grand Master Bruno Lima</p>"}))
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
        assert R.Robot(d, TODAY, fetch=fake_fetch({})).run() == []
    r = R.Robot(d, TODAY, fetch=fake_fetch({}))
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

    r = R.Robot(d, TODAY, fetch=fake_fetch({url: "<p>Bruno Lima was installed as Grand Master.</p>"}), extractor=extractor)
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
    r = R.Robot(d, TODAY, fetch=fake_fetch({"https://gl.test/gm": "<p>José</p>"}), extractor=extractor)
    assert r.run() == []


def test_duplicate_suggestions_are_not_repeated(data_dir):
    d = data_dir([body(watch_url="", website="", leader={"name": "X", "term_end": "2026-12-01"})])
    R.Robot(d, TODAY, fetch=fake_fetch({})).run()
    r = R.Robot(d, TODAY, fetch=fake_fetch({}))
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
    r = R.Robot(d, TODAY, fetch=fake_fetch({"https://list.test": page}))
    r.run()
    assert {(i["body_id"], i["kind"]) for i in r.added} == {("gone", "recognition_lost"), ("new", "recognition_found")}


def test_source_only_checks_its_countries(data_dir):
    src = [{"id": "GLX", "url": "https://list.test", "countries": ["CO", "EC"]}]
    d = data_dir([
        body(id="co", country="CO", name="Gran Logia de Colombia", aliases=[], watch_url="", website="", recognition={}),
        body(id="de", country="DE", name="Grand Lodge of Germany", aliases=[], watch_url="", website="", recognition={}),
    ], sources=src)
    page = "<p>Gran Logia de Colombia</p><p>Grand Lodge of Germany</p>"
    r = R.Robot(d, TODAY, fetch=fake_fetch({"https://list.test": page}))
    r.run()
    assert [(i["body_id"], i["kind"]) for i in r.added] == [("co", "recognition_found")]


def test_source_without_url_is_skipped(data_dir):
    d = data_dir([body(watch_url="", website="")], sources=[{"id": "CMI", "url": ""}])
    assert R.Robot(d, TODAY, fetch=fake_fetch({})).run() == []


def test_real_data_files_are_valid_and_robot_runs(tmp_path):
    """The repository's data/ files load and the robot runs on them offline."""
    import shutil
    src = Path(__file__).resolve().parents[2] / "data"
    for f in src.glob("*.json"):
        shutil.copy(f, tmp_path / f.name)
    R.Robot(tmp_path, TODAY, fetch=fake_fetch({})).run()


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
    r = R.Robot(store, TODAY, fetch=fake_fetch({}))
    r.run()
    tables = [p[0] for p in sess.posts]
    assert tables == ["review_items", "robot_state"]
    assert sess.posts[0][1][0]["kind"] == "term_expired"
    assert "merge-duplicates" in sess.posts[1][2]


def test_supabase_new_secret_key_is_not_sent_as_bearer():
    sess = FakeSession({})
    R.SupabaseStore("https://abc.supabase.co", "sb_secret_xyz", session=sess)
    assert sess.headers["apikey"] == "sb_secret_xyz" and "Authorization" not in sess.headers
