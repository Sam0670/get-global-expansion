(function () {
  const LANG_KEY = "get-lang";
  const CP_CYCLE = ["t", "p", "d", "u", "n"];
  const CP_STATE = { d: "done", p: "progress", t: "todo", u: "unknown", n: "no" };
  const COLORS = {
    active: "#9b6bdf",
    paused: "#d0625a",
    prestudy: "#7fb3e6",
    none: "#2d4163",
    study: ["#fbe7a4", "#f7cc66", "#f0ad3a", "#e58a29", "#d4691b"]
  };
  const NUM_FALLBACK = { Kosovo: "XK" };
  const FEATURES = topojson.feature(WORLD, WORLD.objects.countries).features;
  const norm = s => String(s || "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();
  const englishNames = (() => { try { return new Intl.DisplayNames(["en"], { type: "region" }); } catch { return null; } })();

  // ---------- state ----------
  const storage = (() => { try { localStorage.setItem("_t", "1"); localStorage.removeItem("_t"); return localStorage; } catch { return null; } })();
  const store = createStore();          // Supabase when src/config.js is filled in, else this browser only
  let state = { active: [], jur: [], dir: [], queue: [], sources: [], entries: [], prestudies: [], members: [] };
  let lang = (storage && storage.getItem(LANG_KEY)) || guessLang();
  let globe = null;
  let screen = "loading";               // loading | login | noaccess | setpw | import | app
  let session = { user: null, role: null };
  let loginMsg = "";

  const cloud = store.mode === "cloud";
  const canEdit = () => !cloud || session.role === "admin" || session.role === "editor";
  const isAdmin = () => cloud && session.role === "admin";
  const canAdmin = () => !cloud || isAdmin();   // demo mode: everything is allowed
  const myEmail = () => (session.user && session.user.email) || "";
  // A country is changed only by an admin and its person responsible.
  const canEditJur = j => !cloud || isAdmin() || (!!j.assignee && j.assignee === myEmail() && !!session.role);
  const memberName = email => { const m = (state.members || []).find(x => x.email === email); return m && m.name ? m.name : email; };
  const prestudyOf = iso => (state.prestudies || []).find(p => p.iso === iso);
  function guessLang() { const l = (navigator.language || "en").slice(0, 2); return I18N[l] ? l : "en"; }
  function today() { return new Date().toISOString().slice(0, 10); }
  function touch(j) { j.updated = today(); store.saveJur(j); }

  function toast(msg) {
    let el = document.getElementById("toast");
    if (!el) { el = document.createElement("div"); el.id = "toast"; el.setAttribute("role", "alert"); document.body.appendChild(el); }
    el.textContent = msg; el.classList.add("show");
    clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove("show"), 6000);
  }
  store.onError((what, e) => {
    toast(`${t(what === "load" ? "errLoad" : "errSave")} (${e && e.message ? e.message : e})`);
  });

  // ---------- helpers ----------
  const t = k => (I18N[lang][k] ?? I18N.en[k] ?? k);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let regionNames = null;
  function countryName(iso, fallback) {
    try { regionNames = regionNames && regionNames._lang === lang ? regionNames : Object.assign(new Intl.DisplayNames([lang], { type: "region" }), { _lang: lang }); return regionNames.of(iso); }
    catch { return fallback || iso; }
  }
  const subName = j => j.sub ? (j.sub[lang] || j.sub.en) : null;
  const jurTitle = j => subName(j) || countryName(j.iso);
  const jurSubtitle = j => j.sub ? `${t("subnational")} · ${countryName(j.iso)}` : t("country");
  const fmtDate = d => { try { return new Intl.DateTimeFormat(lang, { dateStyle: "medium" }).format(new Date(d + "T12:00:00")); } catch { return d; } };
  const doneCount = j => j.cps.filter(c => c === "d").length;
  // Next step ("what, by when") and "no update for a while": kept inside feas, so no database change is needed.
  const STALE_DAYS = 30;
  const daysBetween = (a, b) => Math.round((new Date(b + "T12:00:00") - new Date(a + "T12:00:00")) / 864e5);
  const nextOf = j => (j.feas && j.feas.next) || {};
  const dueState = j => { const n = nextOf(j); if (!n.due) return ""; const d = daysBetween(today(), n.due); return d < 0 ? "late" : d <= 7 ? "soon" : "ok"; };
  const isStale = j => j.status !== "paused" && !!j.updated && daysBetween(j.updated, today()) > STALE_DAYS;
  const nextChip = j => { const n = nextOf(j); if (!n.text && !n.due) return "";
    return `<small class="nextchip due-${dueState(j)}">➜ ${esc(n.text || t("next.noText"))}${n.due ? ` · ${esc(fmtDate(n.due))}` : ""}${dueState(j) === "late" ? ` · ${esc(t("next.late"))}` : ""}</small>`; };
  const staleChip = j => isStale(j) ? `<small class="stalechip">⏸ ${esc(t("next.stale").replace("{n}", daysBetween(j.updated, today())))}</small>` : "";
  const queueCountry = i => (i.payload || {}).country || ((state.dir.find(b => b.id === i.body_id) || {}).country) || "";
  const draftsOf = j => FEASIBILITY_AREAS.filter(a => j.feas[a] && j.feas[a].draft).length;
  function nextCheckpoint(j) {
    for (let s = 0; s <= 4; s++) for (let i = 0; i < 15; i++)
      if (STAGE_OF_CHECKPOINT[i] === s && j.cps[i] !== "d") return i;
    return -1;
  }
  const hasUnknown = j => j.cps.includes("u");
  const colorOf = j => j.status === "study" ? COLORS.study[j.stage] : COLORS[j.status] || COLORS.none;
  const isoOfFeature = f => NUM2ISO[f.id] || NUM_FALLBACK[f.properties.name] || null;
  const byId = id => state.jur.find(j => j.id === id);
  // Countries with JDI: from JDI's own site when the robot has mapped it, else the list typed in.
  const jdiSource = () => (state.sources || []).find(s => s.org === "jdi" && (state.entries || []).some(e => e.source_id === s.id));
  function activeIsos() {
    const src = jdiSource();
    return src ? [...new Set(state.entries.filter(e => e.source_id === src.id).map(e => e.country))] : state.active;
  }
  const statusBadge = s => `<span class="badge badge-${s}">${esc(t("status." + s))}</span>`;

  function sortedJur() {
    const order = { study: 0, prestudy: 1, paused: 2 };
    return [...state.jur].sort((a, b) => (order[a.status] - order[b.status]) || (b.stage - a.stage) || jurTitle(a).localeCompare(jurTitle(b), lang));
  }

  // ---------- globe views: Job's Daughters, Masonry, para-Masonic ----------
  let mapMode = (() => { try { return localStorage.getItem("get-map-mode") || "jdi"; } catch { return "jdi"; } })();
  const MAP_COLORS = { masonic: "#d9b44a", masonicNo: "#6b7488", para: ["#7fd1c0", "#3fae9a", "#1f7f6f"] };
  // Recognized Masonic bodies of a country: on a recognition list that covers it, or recognized in the directory.
  function recognizedIn(iso) {
    const names = [];
    const add = n => { if (n && !names.some(x => nnorm(x) === nnorm(n) || matchesEntry([x], "", n, iso))) names.push(n); };
    for (const b of state.dir) if (b.country === iso && b.category === "masonic" && isRecognized(b)) add(b.name);
    for (const s of sourcesFor(iso)) for (const e of entriesOf(s.id)) if (e.country === iso) add(e.name);
    return names;
  }
  // Para-Masonic organizations present in a country (Job's Daughters has its own view).
  function parasIn(iso) {
    const types = new Set(state.dir.filter(b => b.country === iso && b.category === "paramasonic" && b.type !== "jdi").map(b => b.type));
    for (const src of (state.sources || []).filter(x => isOrg(x) && x.org !== "jdi"))
      if (entriesOf(src.id).some(e => e.country === iso)) types.add(ORG_TYPE[src.org] || "other");
    return [...types];
  }
  let masonicCache = null, paraCache = null;
  function mapStats() {
    if (!masonicCache) {
      masonicCache = {}; paraCache = {};
      const isos = new Set([...state.dir.map(b => b.country), ...(state.entries || []).map(e => e.country)].filter(Boolean));
      for (const iso of isos) {
        const r = recognizedIn(iso); if (r.length) masonicCache[iso] = r;
        else if (state.dir.some(b => b.country === iso && b.category === "masonic")) masonicCache[iso] = [];
        const p = parasIn(iso); if (p.length) paraCache[iso] = p;
      }
      setTimeout(() => { masonicCache = paraCache = null; }, 0);   // recomputed on the next render
    }
    return { masonic: masonicCache, para: paraCache };
  }
  const paraColor = n => MAP_COLORS.para[Math.min(n, 3) - 1];
  const paraNames = types => types.map(x => t("type." + x)).join(", ");

  // Country labels when zoomed in: the name, then (closer) a summary, then (closest) the details.
  const short = (x, n = 34) => x.length > n ? x.slice(0, n - 1) + "…" : x;
  function labelFor(feature, level) {
    const iso = isoOfFeature(feature);
    const name = iso ? countryName(iso, feature.properties.name) : feature.properties.name;
    if (level < 2 || !iso) return { name };
    const lines = [];
    if (mapMode === "masonic") {
      const r = mapStats().masonic[iso];
      if (r) lines.push(r.length ? t(r.length === 1 ? "map.recognized1" : "map.recognizedN").replace("{n}", r.length) : t("map.noneRecognized"));
      if (level >= 3 && r) { r.slice(0, 3).forEach(n => lines.push(short(n))); if (r.length > 3) lines.push(t("map.andMore").replace("{n}", r.length - 3)); }
    } else if (mapMode === "para") {
      const p = mapStats().para[iso];
      if (p) { if (level >= 3) p.forEach(x => lines.push(t("type." + x))); else lines.push(short(paraNames(p), 40)); }
    } else {
      const js = state.jur.filter(j => j.iso === iso);
      if (activeIsos().includes(iso)) lines.push(t("status.active"));
      if (level < 3) { if (js.length) lines.push(js.length === 1 ? `${t("status." + js[0].status)}${js[0].status === "study" ? " · " + t("stageShort." + js[0].stage) : ""}` : `${js.length} ${t("jurisdictions")}`); }
      else js.slice(0, 3).forEach(j => lines.push(short(`${j.sub ? subName(j) + ": " : ""}${j.status === "study" ? t("stageShort." + j.stage) : t("status." + j.status)}`)));
      if (level >= 3 && js[0] && js[0].assignee) lines.push(short("★ " + memberName(js[0].assignee)));
    }
    return { name, lines };
  }

  // What colour each country gets on the globe
  function fillFor(feature) {
    const iso = isoOfFeature(feature);
    if (mapMode === "masonic") {
      const r = iso && mapStats().masonic[iso];
      return { color: !r ? COLORS.none : r.length ? MAP_COLORS.masonic : MAP_COLORS.masonicNo, opacity: 1 };
    }
    if (mapMode === "para") {
      const p = iso && mapStats().para[iso];
      return { color: p ? paraColor(p.length) : COLORS.none, opacity: 1 };
    }
    if (iso && activeIsos().includes(iso)) return { color: COLORS.active, opacity: 1 };
    const js = state.jur.filter(j => j.iso === iso);
    const whole = js.find(j => !j.sub);
    if (whole) return { color: colorOf(whole), opacity: 1 };
    if (js.length) return { color: colorOf(js[0]), opacity: 1, partial: true };
    return { color: COLORS.none, opacity: 1 };
  }

  function tooltipFor(target) {
    if (target.type === "pin") {
      const j = byId(target.pin.id);
      return `<strong>${esc(jurTitle(j))}</strong><br>${esc(t("status." + j.status))}${j.status === "study" ? " · " + esc(t("stageShort." + j.stage)) : ""}`;
    }
    const iso = isoOfFeature(target.feature);
    const name = iso ? countryName(iso, target.feature.properties.name) : target.feature.properties.name;
    if (mapMode === "masonic") {
      const r = iso && mapStats().masonic[iso];
      return `<strong>${esc(name)}</strong><br>${!r ? esc(t("map.noMasonic")) : r.length
        ? esc(t(r.length === 1 ? "map.recognized1" : "map.recognizedN").replace("{n}", r.length)) : esc(t("map.noneRecognized"))}`;
    }
    if (mapMode === "para") {
      const p = iso && mapStats().para[iso];
      return `<strong>${esc(name)}</strong><br>${p ? esc(paraNames(p)) : esc(t("map.noPara"))}`;
    }
    let line = t("status.none");
    if (iso && activeIsos().includes(iso)) line = t("status.active");
    else {
      const js = state.jur.filter(j => j.iso === iso);
      if (js.length) line = js.map(j => `${j.sub ? esc(subName(j)) + ": " : ""}${esc(t("status." + j.status))}`).join("<br>");
    }
    return `<strong>${esc(name)}</strong><br>${line}`;
  }

  // ---------- shell ----------
  function renderShell() {
    document.documentElement.lang = lang;
    document.title = `GET · ${t("tagline")}`;
    const route = currentRoute();
    document.getElementById("topbar").innerHTML = `
      <a class="brand" href="#/">
        <span class="brand-mark" aria-hidden="true">${GETLogo(48)}</span>
        <span class="brand-text"><strong>${esc(t("appTitle"))}</strong><small>${esc(t("tagline"))}</small></span>
      </a>
      ${screen !== "app" ? `<span class="nav"></span>` : `<nav class="nav">
        <a href="#/" class="${route.name === "home" ? "on" : ""}">${esc(t("nav.globe"))}</a>
        <a href="#/me" class="${route.name === "me" ? "on" : ""}">${esc(t("nav.me"))}${myLateCount() ? ` <span class="pill late">${myLateCount()}</span>` : ""}</a>
        <a href="#/pipeline" class="${route.name === "pipeline" ? "on" : ""}">${esc(t("nav.pipeline"))}</a>
        <a href="#/directory" class="${route.name === "directory" ? "on" : ""}">${esc(t("nav.directory"))}</a>
        <a href="#/review" class="${route.name === "review" ? "on" : ""}">${esc(t("nav.review"))}${pendingCount() ? ` <span class="pill">${pendingCount()}</span>` : ""}</a>
        ${isAdmin() ? `<a href="#/team" class="${route.name === "team" ? "on" : ""}">${esc(t("nav.team"))}</a>` : ""}
      </nav>`}
      ${session.user ? `<div class="me" title="${esc(session.user.email)}">
          ${session.role ? `<span class="me-role">${esc(t("role." + session.role))}</span>` : ""}
          <button id="signout" class="link">${esc(t("signOut"))}</button></div>` : ""}
      <div class="langs" role="group" aria-label="Language">
        ${["en", "pt", "es"].map(l => `<button data-lang="${l}" class="${l === lang ? "on" : ""}">${l.toUpperCase()}</button>`).join("")}
      </div>`;
    const banner = document.getElementById("banner");
    banner.hidden = cloud && (canEdit() || screen !== "app");
    banner.innerHTML = cloud ? `<span>${esc(t("readOnlyBanner"))}</span>`
      : `<span>${esc(t("banner"))}</span><button id="reset" class="link">${esc(t("reset"))}</button>`;
  }

  function currentRoute() {
    const h = location.hash.replace(/^#\/?/, "");
    if (h.startsWith("j/")) return { name: "detail", id: h.slice(2) };
    if (h === "pipeline") return { name: "pipeline" };
    if (h.startsWith("directory")) {
      const q = new URLSearchParams(h.split("?")[1] || "");
      const tab = ["paramasonic", "sources"].includes(q.get("tab")) ? q.get("tab") : "masonic";
      return { name: "directory", tab, country: q.get("c") || "" };
    }
    if (h === "review") return { name: "review" };
    if (/^pre\/[A-Z]{2}$/.test(h)) return { name: "pre", iso: h.slice(4) };
    if (h.startsWith("print/")) return { name: "print", id: h.slice(6) };
    if (h.startsWith("import")) return { name: "import", jid: new URLSearchParams(h.split("?")[1] || "").get("j") || "" };
    if (h === "team") return { name: "team" };
    if (h === "me") return { name: "me" };
    if (h === "password") return { name: "password" };
    return { name: "home" };
  }

  function render() {
    if (globe) { globe.destroy(); globe = null; }
    renderShell();
    const r = currentRoute();
    const main = document.getElementById("main");
    document.body.classList.toggle("readonly", !canEdit());
    if (screen !== "app") { main.innerHTML = gateView(); main.focus({ preventScroll: true }); updateChat(); return; }
    if (r.name === "pipeline") main.innerHTML = pipelineView();
    else if (r.name === "detail" && byId(r.id)) { main.innerHTML = detailView(byId(r.id)); loadDocs(byId(r.id)); }
    else if (r.name === "pre") main.innerHTML = prestudyView(r.iso);
    else if (r.name === "print") { main.innerHTML = r.id === "summary" ? summaryView() : printView(r.id); afterPrintRender(); }
    else if (r.name === "import") main.innerHTML = importView(r.jid);
    else if (r.name === "directory") main.innerHTML = directoryView(r);
    else if (r.name === "review") main.innerHTML = reviewView();
    else if (r.name === "me") main.innerHTML = myView();
    else if (r.name === "password") main.innerHTML = passwordView();
    else if (r.name === "team" && isAdmin()) { main.innerHTML = `<section class="team"><p class="muted">${esc(t("loading"))}</p></section>`; renderTeam(); }
    else { main.innerHTML = homeView(); fitHome(); mountGlobe(); }
    main.focus({ preventScroll: true });
    updateChat();
  }

  // ---------- home ----------
  function homeView() {
    const nStudy = state.jur.filter(j => j.status === "study").length;
    const nPaused = state.jur.filter(j => j.status === "paused").length;
    const touched = new Set([...activeIsos(), ...state.jur.map(j => j.iso)]);
    const nNone = Object.values(NUM2ISO).filter(i => !touched.has(i)).length;
    const kpi = (n, k, cls) => `<div class="kpi ${cls}"><span class="kpi-n">${n}</span><span class="kpi-l">${esc(t(k))}</span></div>`;

    return `
    <section class="home">
      <div class="globe-panel">
        <div class="search" role="search">
          <input id="search" type="search" autocomplete="off" placeholder="${esc(t("searchPlaceholder"))}"
            aria-label="${esc(t("searchPlaceholder"))}" aria-controls="search-results" aria-expanded="false">
          <ul id="search-results" class="search-results" role="listbox" hidden></ul>
        </div>
        <div class="mapmodes" role="tablist">${["jdi", "masonic", "para"].map(m =>
          `<button role="tab" aria-selected="${mapMode === m}" class="${mapMode === m ? "on" : ""}" data-map-mode="${m}">${esc(t("map." + m))}</button>`).join("")}</div>
        <div id="globe" class="globe"></div>
        <p class="globe-hint">${esc(t("globeHint"))}</p>
        ${mapMode === "masonic" ? `<div class="legend">
          <h3>${esc(t("map.masonic"))}</h3>
          <div class="lg"><i style="background:${MAP_COLORS.masonic}"></i>${esc(t("map.lgRecognized"))}</div>
          <div class="lg"><i style="background:${MAP_COLORS.masonicNo}"></i>${esc(t("map.lgNotRecognized"))}</div>
          <div class="lg"><i style="background:${COLORS.none}"></i>${esc(t("map.lgNoData"))}</div>
        </div>` : mapMode === "para" ? `<div class="legend">
          <h3>${esc(t("map.para"))}</h3>
          ${[1, 2, 3].map(n => `<div class="lg"><i style="background:${paraColor(n)}"></i>${esc(t("map.lgOrgs" + n))}</div>`).join("")}
          <div class="lg"><i style="background:${COLORS.none}"></i>${esc(t("map.lgNoData"))}</div>
        </div>` : `<div class="legend">
          <h3>${esc(t("legend"))}</h3>
          <div class="lg"><i style="background:${COLORS.active}"></i>${esc(t("status.active"))}</div>
          <div class="lg"><span class="ramp">${COLORS.study.map(c => `<i style="background:${c}"></i>`).join("")}</span>${esc(t("legendStudy"))}</div>
          <div class="lg"><i style="background:${COLORS.prestudy}"></i>${esc(t("status.prestudy"))}</div>
          <div class="lg"><i style="background:${COLORS.paused}"></i>${esc(t("status.paused"))}</div>
          <div class="lg"><i style="background:${COLORS.none}"></i>${esc(t("status.none"))}</div>
          <div class="lg"><i class="dot"></i>${esc(t("legendPin"))}</div>
          <div class="lg"><i class="hatch"></i>${esc(t("legendPartial"))}</div>
        </div>`}
        <div id="card" class="globe-card" hidden></div>
      </div>
      <aside class="side">
        <div class="kpis">
          ${kpi(activeIsos().length, "kpi.active", "k-active")}
          ${kpi(nStudy, "kpi.study", "k-study")}
          ${kpi(nPaused, "kpi.paused", "k-paused")}
          ${kpi(nNone, "kpi.none", "k-none")}
        </div>
        <h2>${esc(t("tracked"))}</h2>
        <ul class="jlist">
          ${sortedJur().map(j => `
            <li><button class="jrow" data-focus="${j.id}">
              <i class="sw" style="background:${colorOf(j)}"></i>
              <span class="jname">${esc(jurTitle(j))}${j.sub ? `<small>${esc(countryName(j.iso))}</small>` : ""}</span>
              <span class="jmeta">${j.status !== "study" ? esc(t("status." + j.status)) : esc(t("stageShort." + j.stage))}${j.assignee && j.assignee === myEmail() ? ` <span class="mine" title="${esc(t("assignedToYou"))}">★</span>` : ""}${hasUnknown(j) ? ` <span class="warn" title="${esc(t("needsVerify"))}">?</span>` : ""}</span>
            </button></li>`).join("")}
        </ul>
        <h2>${esc(t("activeList"))} <small class="muted">(${jdiSource() ? `<a href="${esc(jdiSource().found_url || jdiSource().site)}" target="_blank" rel="noopener">${esc(t("activeFromJdi"))} ↗</a>` : esc(t("toConfirm"))})</small></h2>
        <div class="chips">${activeIsos().map(i => `<span class="chip"><i class="sw" style="background:${COLORS.active}"></i>${esc(countryName(i))}</span>`).join("")}</div>
      </aside>
    </section>`;
  }

  // The home page fills exactly the space under the top bar (and the demo banner, when shown).
  function fitHome() {
    const home = document.querySelector(".home");
    if (!home) return;
    const top = home.getBoundingClientRect().top + window.scrollY;
    document.documentElement.style.setProperty("--home-h", Math.max(420, window.innerHeight - top) + "px");
  }
  window.addEventListener("resize", fitHome);

  function mountGlobe() {
    const pins = mapMode !== "jdi" ? [] : state.jur.map(j => ({ id: j.id, lat: j.lat, lon: j.lon, color: colorOf(j) }));
    globe = createGlobe(document.getElementById("globe"), {
      pins, fillFor, tooltipFor, labelFor,
      onPin: p => showCard(byId(p.id)),
      onCountry: f => {
        const iso = isoOfFeature(f);
        if (mapMode !== "jdi") return showModeCard(iso, f.properties.name);
        const js = state.jur.filter(j => j.iso === iso);
        if (js.length === 1) showCard(js[0]);
        else showCountryCard(iso, f.properties.name, js);
      }
    });
  }

  function showCard(j) {
    const card = document.getElementById("card");
    const n = doneCount(j);
    card.innerHTML = `
      <button class="x" data-close-card aria-label="${esc(t("close"))}">×</button>
      <small class="muted">${esc(jurSubtitle(j))}</small>
      <h3>${esc(jurTitle(j))}</h3>
      <p>${statusBadge(j.status)} ${j.status === "study" ? `<span class="stage-tag">${esc(t("stage." + j.stage))}</span>` : ""}</p>
      <div class="bar"><span style="width:${n / 15 * 100}%;background:${colorOf(j)}"></span></div>
      <p class="muted small">${n} ${esc(t("of"))} 15 ${esc(t("checkpointsDone"))}${hasUnknown(j) ? ` · <span class="warn-text">${esc(t("needsVerify"))}</span>` : ""}</p>
      ${j.deputy ? `<p class="small"><strong>${esc(t("supremeDeputy"))}:</strong> ${esc(j.deputy)}</p>` : ""}
      ${j.assignee ? `<p class="small"><strong>${esc(t("assignee"))}:</strong> ${esc(memberName(j.assignee))}</p>` : ""}
      ${j.status === "paused" && j.paused ? `<p class="small"><strong>${esc(t("pausedReason"))}:</strong> ${esc(j.paused)}</p>` : ""}
      ${bodiesLine(j.iso)}
      <a class="btn" href="#/j/${j.id}">${esc(t("openDetails"))} →</a>`;
    card.hidden = false;
  }

  // ---------- search ----------
  // Every country on the map plus every tracked jurisdiction, searchable in the
  // current language and in English, ignoring accents.
  function searchItems() {
    const items = [];
    for (const f of FEATURES) {
      const iso = isoOfFeature(f);
      const name = iso ? countryName(iso, f.properties.name) : f.properties.name;
      const en = iso && englishNames ? englishNames.of(iso) : f.properties.name;
      items.push({ kind: "country", iso, feature: f, name, keys: [norm(name), norm(en)] });
    }
    for (const j of state.jur) if (j.sub) {
      items.push({ kind: "jur", j, name: jurTitle(j), sub: countryName(j.iso), keys: [norm(jurTitle(j)), norm(j.sub.en)] });
    }
    return items;
  }

  function statusOfItem(it) {
    if (it.kind === "jur") return it.j.status;
    if (it.iso && activeIsos().includes(it.iso)) return "active";
    const js = state.jur.filter(j => j.iso === it.iso && !j.sub);
    return js.length ? js[0].status : "none";
  }

  let searchHits = [], searchSel = 0;
  function runSearch(q) {
    const list = document.getElementById("search-results");
    const input = document.getElementById("search");
    const nq = norm(q);
    if (!nq) { list.hidden = true; input.setAttribute("aria-expanded", "false"); return; }
    searchHits = searchItems()
      .map(it => ({ it, rank: it.keys.some(k => k.startsWith(nq)) ? 0 : it.keys.some(k => k.includes(nq)) ? 1 : 9 }))
      .filter(x => x.rank < 9)
      .sort((a, b) => a.rank - b.rank || a.it.name.localeCompare(b.it.name, lang))
      .slice(0, 8).map(x => x.it);
    searchSel = 0;
    list.innerHTML = searchHits.length ? searchHits.map((it, i) => {
      const st = statusOfItem(it);
      return `<li role="option" data-hit="${i}" class="${i === 0 ? "sel" : ""}" aria-selected="${i === 0}">
        <span class="hit-name">${esc(it.name)}${it.sub ? `<small>${esc(it.sub)}</small>` : ""}</span>
        ${statusBadge(st)}</li>`;
    }).join("") : `<li class="muted empty">${esc(t("noResults"))}</li>`;
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
  }

  function pickHit(i) {
    const it = searchHits[i];
    if (!it) return;
    const input = document.getElementById("search");
    input.value = it.name;
    document.getElementById("search-results").hidden = true;
    if (it.kind === "jur") { globe.select(null); globe.flyTo(it.j.lon, it.j.lat); showCard(it.j); return; }
    const [lon, lat] = mainCentroid(it.feature);
    globe.flyTo(lon, lat, 3.5);
    globe.select(it.feature);
    if (mapMode !== "jdi") return showModeCard(it.iso, it.feature.properties.name);
    const js = state.jur.filter(j => j.iso === it.iso);
    if (js.length === 1 && !js[0].sub) showCard(js[0]);
    else showCountryCard(it.iso, it.feature.properties.name, js);
  }

  // Centre of the largest piece of a country (so France points to Europe, not French Guiana)
  function mainCentroid(f) {
    if (f.geometry.type !== "MultiPolygon") return d3.geoCentroid(f);
    const parts = f.geometry.coordinates.map(c => ({ type: "Polygon", coordinates: c }));
    parts.sort((a, b) => d3.geoArea(b) - d3.geoArea(a));
    return d3.geoCentroid(parts[0]);
  }

  document.addEventListener("input", ev => { if (ev.target.id === "search") runSearch(ev.target.value); });
  document.addEventListener("keydown", ev => {
    if (ev.target.id !== "search") return;
    const items = document.querySelectorAll("#search-results [data-hit]");
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      if (!items.length) return;
      searchSel = (searchSel + (ev.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items.forEach((li, i) => { li.classList.toggle("sel", i === searchSel); li.setAttribute("aria-selected", i === searchSel); });
    } else if (ev.key === "Enter") { ev.preventDefault(); pickHit(searchSel); }
    else if (ev.key === "Escape") { document.getElementById("search-results").hidden = true; }
  });
  document.addEventListener("click", ev => {
    const li = ev.target.closest("[data-hit]");
    if (li) { pickHit(+li.dataset.hit); return; }
    const list = document.getElementById("search-results");
    if (list && !ev.target.closest(".search")) list.hidden = true;
  });

  // Card for a country in the Masonry / para-Masonic views: what is there, without the long lists.
  function showModeCard(iso, fallback) {
    const card = document.getElementById("card");
    const name = iso ? countryName(iso, fallback) : fallback;
    let body;
    if (mapMode === "masonic") {
      const r = (iso && mapStats().masonic[iso]) || null;
      const shown = r ? r.slice(0, 6) : [];
      body = !r ? `<p class="muted small">${esc(t("map.noMasonic"))}</p>` : !r.length ? `<p class="small">${esc(t("map.noneRecognized"))}</p>`
        : `<p><span class="badge" style="background:${MAP_COLORS.masonic};color:#2b2100">${esc(t(r.length === 1 ? "map.recognized1" : "map.recognizedN").replace("{n}", r.length))}</span></p>
           <ul class="mini">${shown.map(n => `<li>${esc(n)}</li>`).join("")}${r.length > shown.length ? `<li class="muted">${esc(t("map.andMore").replace("{n}", r.length - shown.length))}</li>` : ""}</ul>`;
      body += iso ? `<a class="btn ghost" href="#/directory?tab=masonic&c=${iso}">${esc(t("bodiesHere"))} →</a>` : "";
    } else {
      const p = (iso && mapStats().para[iso]) || [];
      const mine = state.dir.filter(b => b.country === iso && b.category === "paramasonic" && b.type !== "jdi");
      body = p.length ? `<ul class="mini">${p.map(x => { const b = mine.find(y => y.type === x);
          return `<li><strong>${esc(t("type." + x))}</strong>${b && b.name !== t("type." + x) ? ` <small class="muted">· ${esc(b.name)}</small>` : ""}</li>`; }).join("")}</ul>`
        : `<p class="muted small">${esc(t("map.noPara"))}</p>`;
      body += iso ? `<a class="btn ghost" href="#/directory?tab=paramasonic&c=${iso}">${esc(t("bodiesHere"))} →</a>` : "";
    }
    card.innerHTML = `<button class="x" data-close-card aria-label="${esc(t("close"))}">×</button>
      <small class="muted">${esc(t("map." + mapMode))}</small><h3>${esc(name)}</h3>${body}`;
    card.hidden = false;
  }

  function showCountryCard(iso, fallback, js) {
    const card = document.getElementById("card");
    const active = iso && activeIsos().includes(iso);
    card.innerHTML = `
      <button class="x" data-close-card aria-label="${esc(t("close"))}">×</button>
      <small class="muted">${esc(t("country"))}</small>
      <h3>${esc(iso ? countryName(iso, fallback) : fallback)}</h3>
      <p>${statusBadge(active ? "active" : js.length ? js[0].status : "none")}</p>
      ${js.length ? `<ul class="mini">${js.map(j => `<li><a href="#/j/${j.id}">${esc(jurTitle(j))}</a> · ${esc(t("status." + j.status))}</li>`).join("")}</ul>`
        : active ? "" : `<p class="muted small">${esc(t("noJdiYet"))}</p>`}
      ${bodiesLine(iso)}
      ${iso && !js.length && !active ? `<a class="btn ghost" href="#/pre/${iso}">${esc(t(prestudyOf(iso) ? "openPrestudy" : "seeCountryFacts"))} →</a>` : ""}`;
    card.hidden = false;
  }

  // ---------- pipeline ----------
  function pipelineView() {
    const cols = [{ title: t("status.prestudy"), items: state.jur.filter(j => j.status === "prestudy"), color: COLORS.prestudy }];
    cols.push(...[0, 1, 2, 3, 4].map(s => ({ title: t("stage." + s), items: state.jur.filter(j => j.status === "study" && j.stage === s), color: COLORS.study[s] })));
    cols.push({ title: t("pausedCol"), items: state.jur.filter(j => j.status === "paused"), color: COLORS.paused });
    return `
    <section class="pipeline">
      ${cols.map(c => `
        <div class="col">
          <h3><i class="sw" style="background:${c.color}"></i>${esc(c.title)} <span class="count">${c.items.length}</span></h3>
          ${c.items.map(j => {
            const n = doneCount(j);
            return `<a class="pcard" href="#/j/${j.id}">
              <strong>${esc(jurTitle(j))}</strong>
              ${j.sub ? `<small class="muted">${esc(countryName(j.iso))}</small>` : ""}
              <div class="bar"><span style="width:${n / 15 * 100}%;background:${colorOf(j)}"></span></div>
              <small class="muted">${n}/15${hasUnknown(j) ? ` · <span class="warn-text">${esc(t("needsVerify"))}</span>` : ""}</small>
              ${j.deputy ? `<small>${esc(t("supremeDeputy"))}: ${esc(j.deputy)}</small>` : ""}
              <small class="${j.assignee ? "" : "muted"}">${esc(t("assignee"))}: ${j.assignee ? esc(memberName(j.assignee)) + (j.assignee === myEmail() ? " ★" : "") : esc(t("nobodyYet"))}</small>
              ${nextChip(j)}${staleChip(j)}${draftsOf(j) ? `<small class="draftchip">🐐 ${esc(t("draft.count").replace("{n}", draftsOf(j)))}</small>` : ""}
            </a>`;
          }).join("")}
        </div>`).join("")}
    </section>
    <div class="pipe-tools">
      ${canAdmin() ? newJurForm() : ""}
      <div class="pipe-export">
        <h3>${esc(t("archiveTitle"))}</h3>
        <p class="muted small">${esc(t("archiveHelp"))}</p>
        <a class="btn" href="#/print/summary">📋 ${esc(t("sum.btn"))}</a>
        <a class="btn ghost" href="#/print/all">⤓ ${esc(t("exportAllPdf"))}</a>
        <button class="btn ghost" data-backup>⤓ ${esc(t("backupJson"))}</button>
        <a class="btn ghost" href="#/import">📄 ${esc(t("importDocs"))}</a>
      </div>
    </div>`;
  }

  // ---------- detail ----------
  // What the site already knows about a country, per feasibility area (computed, never stored).
  function autoFacts(iso, area) {
    const f = (window.COUNTRY_FACTS || {})[iso] || {};
    const dn = type => { try { return new Intl.DisplayNames([lang], { type }); } catch { return null; } };
    if (area === "language" && (f.lang || []).length) {
      const L = dn("language");
      return [t("factLanguages") + ": " + f.lang.map(c => (L && L.of(c)) || c).join(", ")];
    }
    if (area === "currency" && (f.cur || []).length) {
      const C = dn("currency");
      return [t("factCurrency") + ": " + f.cur.map(c => `${(C && C.of(c)) || c} (${c})`).join(", ")];
    }
    if (area === "masonic") {
      const bs = state.dir.filter(b => b.country === iso && b.category === "masonic");
      const out = [];
      if (bs.length) out.push(t("factBodies").replace("{n}", bs.length).replace("{r}", bs.filter(isRecognized).length));
      const listed = listedIn(iso);
      if (listed.length) out.push(t("factListed").replace("{n}", listed.length).replace("{names}", listed.slice(0, 4).map(r => r.name).join("; ") + (listed.length > 4 ? "…" : "")));
      const orgs = orgsFor(iso).filter(s => entriesOf(s.id).some(e => e.country === iso)).map(s => t("type." + (s.org || "other")));
      if (orgs.length) out.push(t("factOrgs") + ": " + orgs.join(", "));
      return out;
    }
    return [];
  }

  function areaExtras(iso, area, editable, j) {
    const facts = autoFacts(iso, area);
    const ps = prestudyOf(iso);
    const d = ps && ps.areas && ps.areas[area];
    const leads = state.queue.filter(i => i.kind === "web_lead" && i.status !== "rejected" && (i.payload || {}).country === iso && (i.payload || {}).area === area);
    if (!facts.length && !(d && d.text) && !leads.length) return "";
    return `<div class="extras">
      ${facts.length ? `<div class="facts"><span class="xlabel">${esc(t("autoFacts"))}</span><ul>${facts.map(x => `<li>${esc(x)}</li>`).join("")}</ul></div>` : ""}
      ${d && d.text ? `<details class="draft" ${j && j.status === "prestudy" && !(j.feas[area].notes || "").trim() ? "open" : ""}>
        <summary><span class="xlabel">${esc(t("prestudyDraft"))}</span> <small class="muted">${esc(fmtDate(ps.updated))}</small></summary>
        <p>${esc(d.text).replace(/\n/g, "<br>")}</p>
        ${(d.sources || []).length ? `<ul class="srcs">${d.sources.map(x => `<li><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title || x.url)} ↗</a></li>`).join("")}</ul>` : ""}
        ${editable && j ? `<button class="btn ghost small" data-use-draft="${area}">${esc(t("useDraft"))}</button>` : ""}
      </details>` : ""}
      ${leads.length ? `<details class="draft"><summary><span class="xlabel">${esc(t("webLinks"))}</span> <small class="muted">${leads.length}</small></summary>
        <ul class="srcs">${leads.map(i => `<li><a href="${esc(i.evidence_url)}" target="_blank" rel="noopener">${esc((i.payload || {}).title || i.evidence_url)} ↗</a></li>`).join("")}</ul></details>` : ""}
    </div>`;
  }

  // A country nobody tracks yet: what the site knows, and the pre-study if there is one.
  function prestudyView(iso) {
    const ps = prestudyOf(iso);
    const js = state.jur.filter(j => j.iso === iso);
    return `
    <section class="detail prestudy-page">
      <a href="#/" class="back">← ${esc(t("back"))}</a>
      <header class="dhead"><div>
        <small class="muted">${esc(t("country"))}</small>
        <h1>${esc(countryName(iso))}</h1>
        <p class="muted small">${ps ? esc(t("prestudyFrom")) + " " + esc(fmtDate(ps.updated)) : esc(t("noPrestudy"))}</p>
      </div>
      <div class="dactions">
        ${js.map(j => `<a class="btn ghost" href="#/j/${j.id}">${esc(jurTitle(j))} →</a>`).join("")}
        ${canAdmin() && !js.length ? `<button class="btn" data-start-prestudy="${iso}">${esc(t("startPrestudy"))}</button>
          <button class="btn ghost" data-start-prestudy-bodinho="${iso}">🐐 ${esc(t("draft.start"))}</button>` : ""}
      </div></header>
      ${ps && ps.summary ? `<p class="prenote">${esc(ps.summary)}</p>` : ""}
      <div class="feas">
        ${FEASIBILITY_AREAS.map(a => `<div class="farea"><h4>${esc(t("area." + a))}</h4>
          <ul class="qs">${t("area." + a + ".q").map(q => `<li>${esc(q)}</li>`).join("")}</ul>
          ${areaExtras(iso, a, false, null) || `<p class="muted small">${esc(t("nothingYet"))}</p>`}</div>`).join("")}
      </div>
      <h2>${esc(t("bodiesHere"))} <a class="small" href="#/directory?c=${iso}">${esc(t("seeDirectory"))} →</a></h2>
      ${bodiesMini(iso)}
    </section>`;
  }

  function newJurForm() {
    return `<form class="newjur" data-new-jur>
      <h3>${esc(t("addCountry"))}</h3>
      <div class="srcgrid">
        <label>${esc(t("country"))}<select name="iso" required><option value=""></option>
          ${allCountryCodes().map(c => `<option value="${c}">${esc(countryName(c))}</option>`).join("")}</select></label>
        <label>${esc(t("subRegion"))}<input name="sub" placeholder="${esc(t("subRegionHelp"))}"></label>
        <label>${esc(t("status"))}<select name="status">
          ${["prestudy", "study"].map(s => `<option value="${s}">${esc(t("status." + s))}</option>`).join("")}</select></label>
        <label>${esc(t("assignee"))}${cloud ? `<select name="assignee"><option value="">${esc(t("nobodyYet"))}</option>
          ${(state.members || []).map(m => `<option value="${esc(m.email)}">${esc(m.name ? `${m.name} · ${m.email}` : m.email)}</option>`).join("")}</select>`
          : `<input name="assignee" type="email" placeholder="name@example.org">`}</label>
      </div>
      <button class="btn" type="submit">${esc(t("addCountryBtn"))}</button>
    </form>`;
  }

  function makeJur(iso, subEn, status, assignee) {
    const f = FEATURES.find(x => isoOfFeature(x) === iso);
    const [lon, lat] = f ? mainCentroid(f) : [0, 0];
    const slug = norm(`${englishNames ? englishNames.of(iso) : iso} ${subEn || ""}`).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    let id = slug, k = 2;
    while (byId(id)) id = `${slug}-${k++}`;
    return {
      id, iso, sub: subEn ? { en: subEn, pt: subEn, es: subEn } : null, status, stage: 0,
      lat: Math.round(lat * 10) / 10, lon: Math.round(lon * 10) / 10, deputy: "", paused: "",
      cps: Array(15).fill("t"), assignee: assignee || "",
      feas: Object.fromEntries(FEASIBILITY_AREAS.map(a => [a, { r: "none", notes: "" }])),
      log: [{ date: today(), key: "createdLog", author: myEmail() }], updated: today()
    };
  }
  async function addJur(j) {
    try { await store.createJur(j); } catch { return; }
    state.jur.push(j);
    location.hash = `#/j/${j.id}`;
  }

  // The team's form has two parts besides the feasibility areas: the country profile and the overall evaluation.
  const RECS = ["proceed", "research", "delay", "stop"];
  function ensureExtras(j) {
    j.feas.profile = j.feas.profile || { notes: "" };
    j.feas.overall = j.feas.overall || { notes: "", score: "", rec: "" };
    return cleanImported(j);
  }
  // Text imported before answers were understood ("[From document …]" + "Section 3 — …" + every question):
  // split it into answers and observations, once. Returns true when something changed.
  function cleanImported(j) {
    let changed = false;
    for (const a of ["profile", "overall", ...FEASIBILITY_AREAS]) {
      const f = j.feas[a];
      if (!f || !/^section\s+\d+\s*[—–-]/im.test(f.notes || "")) continue;
      let text = f.notes;
      const head = text.match(/^\[[^\]:]+:\s*(.+?)\s*·\s*(\d{4}-\d{2}-\d{2})\]\s*$/m);
      if (head && !f.imported) f.imported = { name: head[1], date: head[2] };
      text = text.replace(/^\[[^\]\n]*·\s*\d{4}-\d{2}-\d{2}\]\s*$/gm, "");
      let contacts = "";
      const k = text.search(/^key contact information\s*$/im);
      if (k >= 0) { contacts = text.slice(k).replace(/^key contact information\s*/i, "").trim(); text = text.slice(0, k); }
      const p = GETDocs.parseAnswers(text, /^(?:x|☒)\s+(proceed|conduct further|delay|do not proceed)/i);
      const list = [...(f.answers || [])];
      for (const x of p.answers.filter(x => !/overall feasibility rating/i.test(x.q)))
        if (!list.some(y => y.q === x.q && y.kind === x.kind && (x.kind !== "check" || y.a === x.a))) list.push(x);
      if (contacts && !list.some(y => /^key contact/i.test(y.q))) list.push({ q: "Key Contact Information", a: contacts, kind: "long" });
      f.answers = list;
      const seen = new Set();
      const ls = p.notes.split("\n").map(l => l.trim());
      f.notes = ls.filter(n => { if (!n) return true; if (seen.has(n) || ls.some(o => o !== n && o.length > n.length && o.includes(n))) return false; seen.add(n); return true; }).join("\n").trim();
      changed = true;
    }
    return changed;
  }
  // Answers taken from a study document: Yes / No / Unknown, a 1–5 score, a short text, or a ticked option.
  function answersBlock(area, f, dis) {
    const list = f.answers || [];
    if (!list.length) return "";
    let lastQ = null;
    return `<dl class="answers">${list.map((x, i) => {
      const id = `${area}:${i}`;
      if (x.kind === "check") {
        const head = x.q && x.q !== lastQ ? `<dt class="acheck-q">${esc(x.q)}</dt>` : "";
        lastQ = x.q;
        return `${head}<dd class="acheck">✓ <input data-ans="${id}" value="${esc(x.a)}" ${dis}></dd>`;
      }
      lastQ = null;
      const ctl = x.kind === "yesno"
        ? `<select data-ans="${id}" class="ans-${esc(x.a)}" ${dis}>${["yes", "no", "unknown"].map(v => `<option value="${v}" ${x.a === v ? "selected" : ""}>${esc(t("ans." + v))}</option>`).join("")}</select>`
        : x.kind === "scale"
        ? `<select data-ans="${id}" ${dis}>${["", "1", "2", "3", "4", "5"].map(v => `<option value="${v}" ${String(x.a) === v ? "selected" : ""}>${v ? v + "/5" : t("ans.unknown")}</option>`).join("")}</select>`
        : x.kind === "long"
        ? `<textarea data-ans="${id}" rows="${Math.min(8, Math.max(2, String(x.a).split("\n").length + (String(x.a).length > 120 ? 2 : 0)))}" ${dis}>${esc(x.a)}</textarea>`
        : `<input data-ans="${id}" value="${esc(x.a)}" ${dis}>`;
      return `<div class="arow arow-${x.kind === "long" ? "text" : x.kind}"><dt>${esc(x.q)}</dt><dd>${ctl}</dd></div>`;
    }).join("")}</dl>`;
  }
  const importedLine = f => f.imported ? `<p class="imported">📄 ${esc(t("importedFrom").replace("{name}", f.imported.name).replace("{date}", fmtDate(f.imported.date)))}</p>` : "";
  const answerText = x => x.kind === "yesno" ? t("ans." + x.a) : x.kind === "scale" ? (x.a ? x.a + "/5" : t("ans.unknown")) : x.a;

  function profileBlock(j, dis) {
    const p = j.feas.profile;
    return `<div class="xblock"><h2>${esc(t("profileTitle"))} <small class="muted">${esc(t("profileHint"))}</small></h2>
      ${answersBlock("profile", p, dis)}
      <textarea data-notes="profile" rows="${Math.min(16, Math.max(3, (p.notes || "").split("\n").length + 1))}" placeholder="${esc(t("profilePlaceholder"))}" ${dis}>${esc(p.notes)}</textarea>${importedLine(p)}</div>`;
  }
  function overallBlock(j, dis) {
    const o = j.feas.overall;
    return `<div class="xblock overall"><h2>${esc(t("overallTitle"))}</h2>
      <div class="dfields">
        <label>${esc(t("overallScore"))}<select data-overall="score" ${dis}>${["", "1", "2", "3", "4", "5"].map(v => `<option value="${v}" ${String(o.score || "") === v ? "selected" : ""}>${esc(v ? `${v} · ${t("score." + v)}` : "—")}</option>`).join("")}</select></label>
        <label class="wide">${esc(t("recTitle"))}<select data-overall="rec" ${dis}>${["", ...RECS].map(v => `<option value="${v}" ${(o.rec || "") === v ? "selected" : ""}>${esc(v ? t("recom." + v) : "—")}</option>`).join("")}</select></label>
      </div>
      ${answersBlock("overall", o, dis)}
      <textarea data-notes="overall" rows="${Math.min(14, Math.max(3, (o.notes || "").split("\n").length + 1))}" placeholder="${esc(t("overallPlaceholder"))}" ${dis}>${esc(o.notes)}</textarea>${importedLine(o)}</div>`;
  }

  function assigneeField(j) {
    if (!canAdmin()) return `<label>${esc(t("assignee"))}<input value="${esc(j.assignee ? memberName(j.assignee) : t("nobodyYet"))}" disabled></label>`;
    const ms = state.members || [];
    const opts = ms.some(m => m.email === j.assignee) || !j.assignee ? ms : [...ms, { email: j.assignee, name: "" }];
    return `<label>${esc(t("assignee"))}
      ${cloud ? `<select data-assignee>
        <option value="">${esc(t("nobodyYet"))}</option>
        ${opts.map(m => `<option value="${esc(m.email)}" ${m.email === j.assignee ? "selected" : ""}>${esc(m.name ? `${m.name} · ${m.email}` : m.email)}</option>`).join("")}
      </select>` : `<input data-assignee-text type="email" value="${esc(j.assignee)}" placeholder="name@example.org">`}</label>`;
  }

  function detailView(j) {
    const n = doneCount(j);
    const stages = [0, 1, 2, 3, 4];
    const ed = canEditJur(j), dis = ed ? "" : "disabled";
    if (ensureExtras(j) && ed) setTimeout(() => touch(j), 0);   // save the cleaned-up text
    return `
    <section class="detail ${ed ? "" : "locked"}" data-id="${j.id}">
      <div class="dtop">
        <a href="#/" class="back">← ${esc(t("back"))}</a>
        <div class="dactions">
          <a class="btn ghost small" href="#/print/${j.id}">⤓ ${esc(t("downloadPdf"))}</a>
          ${ed ? `<a class="btn ghost small" href="#/import?j=${j.id}">📄 ${esc(t("importDoc"))}</a>` : ""}
          ${ed ? `<button class="btn ghost small" data-bodinho-draft ${draftBusy[j.id] ? "disabled" : ""}>🐐 ${esc(t("draft.btn"))}</button>` : ""}
          ${canAdmin() ? `<button class="btn ghost small danger" data-jur-remove="${j.id}">${esc(t("removeCountry"))}</button>` : ""}
        </div>
      </div>
      ${ed ? "" : `<p class="lockmsg">🔒 ${esc(j.assignee ? t("lockedTo").replace("{name}", memberName(j.assignee)) : t("lockedNobody"))}</p>`}
      <header class="dhead">
        <div>
          <small class="muted">${esc(jurSubtitle(j))}</small>
          <h1>${esc(jurTitle(j))}</h1>
          <p class="muted small">${esc(t("lastUpdated"))}: ${esc(fmtDate(j.updated))}</p>
        </div>
        <div class="dfields">
          <label>${esc(t("status"))}
            <select data-field="status" ${dis}>
              ${["prestudy", "study", "paused"].map(s => `<option value="${s}" ${j.status === s ? "selected" : ""}>${esc(t("status." + s))}</option>`).join("")}
            </select></label>
          <label>${esc(t("currentStage"))}
            <select data-field="stage" ${dis}>
              ${stages.map(s => `<option value="${s}" ${j.stage === s ? "selected" : ""}>${esc(t("stage." + s))}</option>`).join("")}
            </select></label>
          <label>${esc(t("supremeDeputy"))}
            <input data-field="deputy" value="${esc(j.deputy)}" placeholder="${esc(t("none"))}" ${dis}></label>
          ${assigneeField(j)}
          ${j.status === "paused" ? `<label class="wide">${esc(t("pausedReason"))}
            <input data-field="paused" value="${esc(j.paused)}" ${dis}></label>` : ""}
        </div>
      </header>
      <div class="nextstep">
        <label class="wide">➜ ${esc(t("next.label"))}<input data-next="text" value="${esc(nextOf(j).text || "")}" placeholder="${esc(t("next.placeholder"))}" ${dis}></label>
        <label>${esc(t("next.due"))}<input type="date" data-next="due" value="${esc(nextOf(j).due || "")}" ${dis}></label>
        <div class="nextflags">${dueState(j) === "late" ? `<span class="nextchip due-late">${esc(t("next.late"))}</span>` : dueState(j) === "soon" ? `<span class="nextchip due-soon">${esc(t("next.soon"))}</span>` : ""}${staleChip(j)}</div>
      </div>
      ${draftBusy[j.id] ? `<p class="prenote draftbusy">🐐 ${esc(t("draft.busy"))}<span class="dots"></span></p>` : ""}
      ${j.status === "prestudy" ? `<p class="prenote">${esc(t("prestudyIntro"))}${ed && !draftsOf(j) && !draftBusy[j.id] ? ` <button class="link" data-bodinho-draft>🐐 ${esc(t("draft.btn"))}</button>` : ""}</p>` : ""}

      <div class="progress-summary">
        <div class="bar big"><span style="width:${n / 15 * 100}%;background:${colorOf(j)}"></span></div>
        <span>${n} ${esc(t("of"))} 15 ${esc(t("checkpointsDone"))}</span>
      </div>

      ${profileBlock(j, dis)}

      <h2>${esc(t("checkpoints"))} <small class="muted">${esc(t("checkpointsHint"))}</small></h2>
      <div class="stages">
        ${stages.map(s => `
          <div class="stage ${j.stage === s && j.status === "study" ? "current" : ""}">
            <h4><i class="sw" style="background:${COLORS.study[s]}"></i>${esc(t("stage." + s))}</h4>
            ${STAGE_OF_CHECKPOINT.map((st, i) => st !== s ? "" : `
              <button class="cp cp-${CP_STATE[j.cps[i]]}" data-cp="${i}" ${dis}>
                <span class="cp-icon" aria-hidden="true"></span>
                <span class="cp-text">${esc(t("cp." + i))}<small>${esc(t("cps." + CP_STATE[j.cps[i]]))}</small></span>
              </button>`).join("")}
          </div>`).join("")}
      </div>

      <h2>${esc(t("feasibility"))} <small class="muted">${esc(t("feasibilityHint"))}</small></h2>
      <div class="feas">
        ${FEASIBILITY_AREAS.map(a => {
          const f = j.feas[a];
          return `
          <div class="farea rate-${f.r}">
            <h4>${esc(t("area." + a))}</h4>
            <div class="rates" role="group">
              ${["green", "yellow", "red", "none"].map(r => `<button data-area="${a}" data-rate="${r}" class="rb rb-${r} ${f.r === r ? "on" : ""}" ${dis}>${esc(t("rate." + r))}</button>`).join("")}
            </div>
            ${(f.answers || []).length ? "" : `<ul class="qs">${t("area." + a + ".q").map(q => `<li>${esc(q)}</li>`).join("")}</ul>`}
            ${answersBlock(a, f, dis)}
            <textarea data-notes="${a}" rows="${Math.min(14, Math.max(3, (f.notes || "").split("\n").length + 1))}" placeholder="${esc(t((f.answers || []).length ? "obsPlaceholder" : "notesPlaceholder"))}" ${dis}>${esc(f.notes)}</textarea>
            ${importedLine(f)}
            ${draftBlock(a, f, ed)}
            ${areaExtras(j.iso, a, ed, j)}
          </div>`;
        }).join("")}
      </div>

      ${overallBlock(j, dis)}

      <h2>${esc(t("bodiesHere"))} <a class="small" href="#/directory?c=${j.iso}">${esc(t("seeDirectory"))} →</a></h2>
      ${bodiesMini(j.iso)}

      <h2>${esc(t("documents"))}</h2>
      <div class="docs" data-docs="${j.id}"><p class="muted small">${esc(cloud ? t("loading") : t("docsDemo"))}</p></div>

      <h2>${esc(t("activity"))}</h2>
      ${ed ? `<form class="logform" data-log>
        <input name="text" placeholder="${esc(t("writeNote"))}" autocomplete="off">
        <button class="btn" type="submit">${esc(t("add"))}</button>
      </form>` : ""}
      <ul class="log">
        ${j.log.length ? [...j.log].reverse().map(e => `<li><time>${esc(fmtDate(e.date))}</time><span>${esc(e.key ? t(e.key) : e.text)}${e.author ? ` <small class="muted">· ${esc(e.author)}</small>` : ""}</span></li>`).join("")
          : `<li class="muted">${esc(t("noEntries"))}</li>`}
      </ul>
    </section>`;
  }

  // ---------- directory ----------
  const TERM_WARNING_DAYS = 45;
  const bodyById = id => state.dir.find(b => b.id === id);
  // A recognition list counts only for the countries it was set to cover (none set = every country).
  const sourceApplies = (s, iso) => !(s.countries || []).length || s.countries.includes(iso);
  const isOrg = s => s.category === "paramasonic";
  const sourcesFor = iso => (state.sources || []).filter(s => !isOrg(s) && sourceApplies(s, iso));
  const orgsFor = iso => (state.sources || []).filter(s => isOrg(s) && sourceApplies(s, iso));
  // Same body? Exact name, or one name inside the other (long names only). Mirrors robot/recognition.py.
  function sameBody(a, b) {
    const x = norm(a).replace(/\s+/g, " "), y = norm(b).replace(/\s+/g, " ");
    if (!x || !y) return false;
    if (x === y) return true;
    const [s, l] = x.length <= y.length ? [x, y] : [y, x];
    return s.length >= 15 && l.includes(s);
  }
  // Names of the same body in different languages and with a city: "Gran Logia Nacional de Colombia"
  // (Barranquilla) = "Grand Lodge of Colombia at Barranquilla". Mirrors robot/recognition.py matches_entry.
  const nnorm = x => norm(x).replace(/ß/g, "ss").replace(/[’'`´]/g, "'").replace(/\s+/g, " ");
  const NAME_PHRASES = [
    [/\b(gran(de)?s? (logias?|lojas?|loges?|loggia|loggie)|grand (lodges?|loges?)|gross(e)? ?logen?|groot ?loge|velika loza|wielka loza|marea loja)\b/g, " grandlodge "],
    [/\b(gran(de)? oriente|grand orient|groot oosten|grande orient)\b/g, " grandorient "]];
  const NAME_WORDS = { nacional: "national", nationale: "national", nazionale: "national", unida: "united", unidas: "united",
    unie: "united", unidos: "united", vereinigte: "united", serenisima: "serene", serenissima: "serene", occidental: "western",
    ocidental: "western", occidentale: "western", oriental: "eastern", reguliere: "regular", regolare: "regular",
    distrito: "district", republica: "republic", simbolica: "symbolic", symbolique: "symbolic", soberana: "sovereign", souveraine: "sovereign" };
  const NAME_IGNORE = new Set(("of de del do da dos das la las los el the di du des y e and et und van der in en at em no na a al au aux " +
    "ancient antient free accepted masons masonic freemasons maconica masonica masonico af am fam aam f m muy " +
    "respetable respeitavel venerable most worshipful right von der die zu alten freien angenommenen maurer state estado etat stato provincia province d l").split(" "));
  let countryRe = null; const countryOfName = {};
  function countryPattern() {
    if (countryRe) return countryRe;
    for (const l of ["en", "pt", "es", "fr", "de", "it", "nl"]) {
      let dn; try { dn = new Intl.DisplayNames([l], { type: "region", fallback: "none" }); } catch { continue; }
      for (const c of allCountryCodes()) { const n = dn.of(c); if (n && n.length > 3) countryOfName[nnorm(n).replace(/[^a-z0-9 ]+/g, " ").trim()] = c; }
    }
    const names = Object.keys(countryOfName).sort((a, b) => b.length - a.length).map(n => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    countryRe = new RegExp(`(?<![\\w-])(${names.join("|")})(?![\\w-])`, "g");
    return countryRe;
  }
  function citySplit(name) {
    const n = nnorm(name).replace(/\s*[(\[][^)\]]*[)\]]/g, " ").trim();   // (Legal), [Washington DC]: not part of the name
    const m = n.match(/,?\s(?:at|en|em|in|con sede en|com sede em)\s+([a-z][a-z .'-]+)$/);
    return m ? [n.slice(0, m.index).trim(), m[1].trim()] : [n, ""];
  }
  function canonTokens(name, iso) {
    let n = citySplit(name)[0].replace(/[^a-z0-9 ]+/g, " ");
    n = n.replace(countryPattern(), x => ` cc${countryOfName[x].toLowerCase()} `);
    for (const [re, r] of NAME_PHRASES) n = n.replace(re, r);
    const own = iso ? "cc" + iso.toLowerCase() : "";   // the body's own country tells nothing apart
    return new Set(n.split(/\s+/).filter(w => w && !NAME_IGNORE.has(w) && w !== own).map(w => NAME_WORDS[w] || w));
  }
  const subset = (a, b) => [...a].every(x => b.has(x));
  function matchesEntry(names, territory, entry, iso) {
    if (names.some(n => nnorm(n) === nnorm(entry))) return true;
    const eTok = canonTokens(entry, iso), eCity = citySplit(entry)[1];
    if (!eTok.size) return false;
    const terr = nnorm(territory || "");
    for (const n of names) {
      const bTok = canonTokens(n, iso), bCity = citySplit(n)[1] || terr;
      if (!bTok.size) continue;
      if (eCity) {
        if (!bCity.includes(eCity) && !names.map(nnorm).join(" ").includes(eCity)) continue;
        if (subset(eTok, bTok) || subset(bTok, eTok)) return true;
      } else if (eTok.size === bTok.size && subset(eTok, bTok)) return true;
    }
    return false;
  }
  const bodyMatches = (b, entryName) => matchesEntry(bodyNames(b), b.territory, entryName, b.country);
  // Two bodies of the directory that are the same one (added twice, under two names).
  // Bodies of two different cities are never the same one.
  const cityOf = x => { const c = nnorm(x.territory || "") || bodyNames(x).map(n => citySplit(n)[1]).find(Boolean) || "";
    return /^(national|nacional|nationale|nazionale)$/.test(c) ? "" : c; };
  const sameAs = (a, b) => a !== b && a.country === b.country && a.category === b.category
    && !(cityOf(a) && cityOf(b) && !cityOf(a).includes(cityOf(b)) && !cityOf(b).includes(cityOf(a)))
    && (bodyNames(b).some(n => bodyMatches(a, n)) || bodyNames(a).some(n => bodyMatches(b, n)));
  const duplicatesOf = b => state.dir.filter(x => sameAs(b, x));

  const entriesOf = sid => (state.entries || []).filter(e => e.source_id === sid);
  const bodyNames = b => [b.name, ...(b.aliases || [])];
  // Lists the robot has mapped decide by themselves; the others use what a person recorded.
  function recStatus(b, s) {
    const es = entriesOf(s.id);
    if (es.length) return es.some(e => (e.country === b.country || !e.country) && bodyMatches(b, e.name)) ? "listed" : "not_listed";
    return ((b.recognition || {})[s.id] || {}).status || "unknown";
  }
  const isRecognized = b => sourcesFor(b.country).some(s => recStatus(b, s) === "listed");
  // Bodies found on the lists that count for this country.
  function listedIn(iso) {
    const byName = new Map();
    for (const s of sourcesFor(iso)) for (const e of entriesOf(s.id)) {
      if (e.country !== iso) continue;
      const key = norm(e.name);
      const row = byName.get(key) || { name: e.name, sources: [] };
      row.sources.push(s);
      byName.set(key, row);
    }
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name, lang));
  }
  const pendingFor = b => state.queue.filter(i => i.status === "pending" && i.body_id === b.id);
  function pendingCount() { return state.queue.filter(i => i.status === "pending").length; }
  function termStatus(b) {
    const end = b.leader && b.leader.term_end;
    if (!end) return "unknown";
    const days = (new Date(end + "T12:00:00") - new Date(today() + "T12:00:00")) / 864e5;
    return days < 0 ? "expired" : days <= TERM_WARNING_DAYS ? "expiring" : "ok";
  }
  const exampleChip = b => b.example ? `<span class="chip-example">${esc(t("example"))}</span>` : "";
  const safety = b => isRecognized(b)
    ? `<span class="safe safe-ok">✓ ${esc(t("safeOk"))}</span>`
    : `<span class="safe safe-no">⛔ ${esc(t("safeNo"))}</span>`;

  function bodiesLine(iso) {
    const bs = state.dir.filter(b => b.country === iso);
    if (!bs.length) return "";
    const m = bs.filter(b => b.category === "masonic");
    return `<p class="small"><a href="#/directory?c=${iso}">${m.filter(isRecognized).length}/${m.length} ${esc(t("recognizedCount"))} · ${esc(t("bodiesHere"))} →</a></p>`;
  }

  function bodiesMini(iso) {
    const bs = state.dir.filter(b => b.country === iso);
    if (!bs.length) return `<p class="muted small">${esc(t("noBodies"))}</p>`;
    return `<ul class="bmini">${bs.map(b => `<li>
      <span>${exampleChip(b)} <strong>${esc(b.name)}</strong> <small class="muted">${esc(t("type." + b.type))}</small></span>
      ${b.category === "masonic" ? safety(b) : `<span class="term term-${termStatus(b)}">${esc(t("term." + termStatus(b)))}</span>`}
    </li>`).join("")}</ul>`;
  }

  // ---------- editing a body ----------
  let editingBody = null;
  const TYPES = { masonic: ["grand_lodge", "grand_orient", "other"], paramasonic: ["demolay", "rainbow", "jdi", "apj", "oes", "amaranth", "other"] };
  function bodyForm(b) {
    const L = b.leader || {}, C = b.contact || {};
    const f = (name, label, value, type = "text", cls = "") => `<label class="${cls}">${esc(label)}<input name="${name}" type="${type}" value="${esc(value || "")}"></label>`;
    return `
    <form class="bcard bform" data-body-form="${esc(b.id)}" id="b-${esc(b.id)}">
      <h3>${esc(t("editBody"))}</h3>
      <div class="srcgrid">
        ${f("name", t("bName"), b.name, "text", "wide")}
        <label>${esc(t("bType"))}<select name="type">${TYPES[b.category].map(x => `<option value="${x}" ${x === b.type ? "selected" : ""}>${esc(t("type." + x))}</option>`).join("")}</select></label>
        ${f("territory", t("bTerritory"), b.territory)}
        ${f("aliases", t("bAliases"), (b.aliases || []).join("; "), "text", "wide")}
        ${f("website", t("officialSite"), b.website, "url", "wide")}
        ${f("watch_url", t("bWatch"), b.watch_url, "url", "wide")}
        ${f("leader_title", t("bLeaderTitle"), L.title)}
        ${f("leader_name", t("bLeaderName"), L.name)}
        ${f("term_start", t("bTermStart"), L.term_start, "date")}
        ${f("term_end", t("bTermEnd"), L.term_end, "date")}
        ${f("email", "E-mail", C.email, "email")}
        ${f("phone", t("phone"), C.phone)}
      </div>
      <p class="small muted">${esc(t("bAliasesHelp"))}</p>
      <div class="srcactions">
        <button class="btn" type="submit">${esc(t("srcSave"))}</button>
        <button class="btn ghost" type="button" data-body-cancel>${esc(t("cancel"))}</button>
        <button class="link danger" type="button" data-body-delete="${esc(b.id)}">${esc(t("bDelete"))}</button>
      </div>
    </form>`;
  }

  document.addEventListener("click", ev => {
    const el = ev.target.closest("[data-body-edit], [data-body-cancel], [data-body-delete]");
    if (!el || !canEdit()) return;
    if (el.dataset.bodyEdit) editingBody = el.dataset.bodyEdit;
    else if (el.hasAttribute("data-body-cancel")) editingBody = null;
    else {
      if (!confirm(t("bDeleteConfirm"))) return;
      const id = el.dataset.bodyDelete;
      state.dir = state.dir.filter(b => b.id !== id);
      state.queue = state.queue.filter(i => i.body_id !== id || i.kind === "new_body");
      store.removeBody(id);
      editingBody = null;
    }
    const y = window.scrollY; render(); window.scrollTo(0, y);
  });
  document.addEventListener("submit", ev => {
    const form = ev.target;
    if (!form.dataset || !form.dataset.bodyForm) return;
    ev.preventDefault();
    if (!canEdit()) return;
    const b = bodyById(form.dataset.bodyForm);
    if (!b) return;
    const v = n => form.elements[n].value.trim();
    if (!v("name")) return;
    Object.assign(b, {
      name: v("name"), type: v("type"), territory: v("territory"), website: v("website"), watch_url: v("watch_url"),
      aliases: v("aliases").split(";").map(x => x.trim()).filter(Boolean),
      leader: { ...(b.leader || {}), title: v("leader_title"), name: v("leader_name"), term_start: v("term_start"), term_end: v("term_end") },
      contact: { ...(b.contact || {}), email: v("email"), phone: v("phone") },
      verified: { date: today(), by: (store.me && store.me()) || "GET" }
    });
    store.saveBody(b);
    editingBody = null;
    toast(t("srcSaved"));
    const y = window.scrollY; render(); window.scrollTo(0, y);
  });

  function bodyCard(b) {
    if (editingBody === b.id && canEdit()) return bodyForm(b);
    const ts = termStatus(b);
    const L = b.leader || {}, C = b.contact || {};
    const pend = pendingFor(b).length;
    const recs = sourcesFor(b.country).map(s => {
      const manual = (b.recognition || {})[s.id] || {};
      const mapped = entriesOf(s.id).length > 0;
      return [s, mapped ? { status: recStatus(b, s), checked: s.checked, source: s.found_url || s.url } : { status: "unknown", ...manual }];
    });
    const icon = { listed: "✓", not_listed: "✗", unknown: "?" };
    return `
    <article class="bcard ${b.category === "masonic" ? (isRecognized(b) ? "b-ok" : "b-no") : ""}" id="b-${esc(b.id)}">
      <div class="bhead">
        <div>${exampleChip(b)}<h3>${esc(b.name)}</h3>
          <small class="muted">${esc(t("type." + b.type))} · ${esc(b.territory || t("national"))}</small></div>
        ${canEdit() ? `<button class="link small" data-body-edit="${esc(b.id)}">✎ ${esc(t("edit"))}</button>` : ""}
      </div>
      ${b.category === "masonic" ? `<div>${safety(b)}</div>
        <div class="recs">${recs.length ? "" : `<span class="small muted">${esc(t("srcNoneHere"))} <a href="#/directory?tab=sources">${esc(t("tab.sources"))} →</a></span>`}${recs.map(([src, r]) => {
          const label = `${icon[r.status] || "?"} ${esc(src.id)}`;
          const tip = `${esc(src.name)} · ${esc(t("rec." + r.status))}${r.checked ? " · " + esc(fmtDate(r.checked)) : ""}`;
          return r.source ? `<a class="rec rec-${r.status}" href="${esc(r.source)}" target="_blank" rel="noopener" title="${tip}">${label}</a>`
            : `<span class="rec rec-${r.status}" title="${tip}">${label}</span>`;
        }).join("")}</div>` : ""}
      <dl>
        <dt>${esc(L.title || t("leader"))}</dt><dd>${esc(L.name || t("none"))}</dd>
        <dt>${esc(t("term"))}</dt><dd>${L.term_start || L.term_end ? `${esc(L.term_start ? fmtDate(L.term_start) : "?")} – ${esc(L.term_end ? fmtDate(L.term_end) : "?")}` : esc(t("none"))}
          <span class="term term-${ts}">${esc(t("term." + ts))}</span></dd>
        ${C.email ? `<dt>E-mail</dt><dd><a href="mailto:${esc(C.email)}">${esc(C.email)}</a></dd>` : ""}
        ${C.phone ? `<dt>${esc(t("phone"))}</dt><dd>${esc(C.phone)}</dd>` : ""}
      </dl>
      <div class="bfoot">
        ${b.website ? `<a href="${esc(b.website)}" target="_blank" rel="noopener">${esc(t("officialSite"))} ↗</a>` : "<span></span>"}
        <span class="muted small">${b.verified && b.verified.date ? `${esc(t("verifiedOn"))} ${esc(fmtDate(b.verified.date))}` : esc(t("neverVerified"))}</span>
      </div>
      ${pend ? `<a class="pend" href="#/review">${pend} ${esc(t("pendingReviews"))} →</a>` : ""}
      ${duplicatesOf(b).map(d => `<div class="dupwarn">⚠ ${esc(t("dupWarn"))} <a href="#b-${esc(d.id)}">${esc(d.name)}</a>${d.territory ? ` (${esc(d.territory)})` : ""}.
        ${canEdit() ? `<button class="btn ghost small" data-merge="${esc(b.id)}" data-merge-from="${esc(d.id)}">${esc(t("dupMerge"))}</button>` : ""}</div>`).join("")}
    </article>`;
  }

  // Two cards that are the same body: keep this one, take the other's names and any field this one lacks.
  document.addEventListener("click", ev => {
    const el = ev.target.closest("[data-merge]");
    if (!el || !canEdit()) return;
    const keep = bodyById(el.dataset.merge), drop = bodyById(el.dataset.mergeFrom);
    if (!keep || !drop) return;
    if (!confirm(t("dupConfirm").replace("{keep}", keep.name).replace("{drop}", drop.name))) return;
    const names = new Set(bodyNames(keep).map(nnorm));
    keep.aliases = [...(keep.aliases || [])];
    for (const n of bodyNames(drop)) if (!names.has(nnorm(n))) { keep.aliases.push(n); names.add(nnorm(n)); }
    if (!keep.territory || keep.territory === t("national")) keep.territory = drop.territory || keep.territory;
    for (const f of ["website", "watch_url"]) if (!keep[f]) keep[f] = drop[f] || "";
    for (const f of ["leader", "contact"]) {
      keep[f] = { ...(keep[f] || {}) };
      for (const [k, v] of Object.entries(drop[f] || {})) if (v && !keep[f][k]) keep[f][k] = v;
    }
    keep.recognition = { ...(drop.recognition || {}), ...(keep.recognition || {}) };
    keep.verified = { date: today(), by: (store.me && store.me()) || "GET" };
    state.dir = state.dir.filter(x => x !== drop);
    state.queue = state.queue.filter(i => i.body_id !== drop.id || i.kind === "new_body");
    store.saveBody(keep);
    store.removeBody(drop.id);
    const y = window.scrollY; render(); window.scrollTo(0, y);
  });

  function directoryView(r) {
    if (r.tab === "sources") return sourcesView();
    const inTab = state.dir.filter(b => b.category === r.tab);
    // Countries with something to show first, then every other country.
    const tabSources = new Set((state.sources || []).filter(s => isOrg(s) === (r.tab === "paramasonic")).map(s => s.id));
    const withData = new Set([...state.dir.filter(b => b.category === r.tab).map(b => b.country),
      ...(state.entries || []).filter(e => tabSources.has(e.source_id)).map(e => e.country).filter(Boolean)]);
    const countries = allCountryCodes();
    const shown = r.country ? inTab.filter(b => b.country === r.country) : inTab;
    const groups = [...new Set(shown.map(b => b.country))].sort((a, b) => countryName(a).localeCompare(countryName(b), lang));
    const link = (tab, c) => `#/directory?tab=${tab}${c ? "&c=" + c : ""}`;
    return `
    <section class="dir">
      <h1>${esc(t("dirTitle"))}</h1>
      <p class="muted">${esc(t("dirIntro"))}</p>
      <div class="rule">⚠️ ${esc(t("dirRule"))}</div>
      ${state.dir.some(b => b.example) ? `<p class="small muted">${esc(t("examplesNote"))}</p>` : ""}
      <div class="dir-tools">
        <div class="tabs">
          <a href="${link("masonic", r.country)}" class="${r.tab === "masonic" ? "on" : ""}">${esc(t("tab.masonic"))}</a>
          <a href="${link("paramasonic", r.country)}" class="${r.tab === "paramasonic" ? "on" : ""}">${esc(t("tab.paramasonic"))}</a>
          <a href="#/directory?tab=sources">${esc(t("tab.sources"))}</a>
        </div>
        <select data-dir-country data-tab="${r.tab}">
          <option value="">${esc(t("allCountries"))}</option>
          ${withData.size ? `<optgroup label="${esc(t("withData"))}">${countries.filter(c => withData.has(c)).map(c => `<option value="${c}" ${c === r.country ? "selected" : ""}>${esc(countryName(c))}</option>`).join("")}</optgroup>` : ""}
          <optgroup label="${esc(t("allCountries"))}">${countries.filter(c => !withData.has(c)).map(c => `<option value="${c}" ${c === r.country ? "selected" : ""}>${esc(countryName(c))}</option>`).join("")}</optgroup>
        </select>
      </div>
      ${dupBlock(inTab, r.country)}
      ${r.tab === "masonic" ? listsBlock(r.country) : orgsBlock(r.country)}
      ${groups.length ? groups.map(c => {
        const j = state.jur.find(x => x.iso === c && !x.sub);
        return `<h2>${esc(countryName(c))} ${j ? `<a class="small" href="#/j/${j.id}">${esc(t("openDetails"))} →</a>` : ""}</h2>
          <div class="bgrid">${shown.filter(b => b.country === c).map(bodyCard).join("")}</div>`;
      }).join("") : (r.country ? "" : `<p class="muted">${esc(t("noBodies"))}</p>`)}
    </section>`;
  }

  // Every pair of cards that look like the same body, across the whole tab (or one country).
  function dupBlock(bodies, iso) {
    const list = bodies.filter(b => !iso || b.country === iso), pairs = [];
    list.forEach((a, i) => list.slice(i + 1).forEach(b => { if (sameAs(a, b)) pairs.push([a, b]); }));
    if (!pairs.length) return "";
    const lbl = b => `<a href="#/directory?tab=${b.category}&c=${b.country}">${esc(b.name)}</a>${b.territory ? ` <span class="muted">(${esc(b.territory)})</span>` : ""}`;
    return `<div class="dupbox"><strong>⚠ ${esc(t("dupTitle").replace("{n}", pairs.length))}</strong>
      <p class="small muted">${esc(t("dupHelp"))}</p>
      <ul>${pairs.map(([a, b]) => `<li>${esc(countryName(a.country))}: ${lbl(a)} = ${lbl(b)}</li>`).join("")}</ul></div>`;
  }

  // "On the recognition lists": what the robot found for a country, and a button to add it to the directory.
  function listsBlock(iso) {
    const masonicEntries = (state.entries || []).filter(e => { const s = state.sources.find(x => x.id === e.source_id); return s && !isOrg(s); });
    if (!iso) {
      if (!masonicEntries.length) return "";
      const miss = canEdit() ? missingFromDir("").length : 0;
      return `<p class="small muted">${esc(t("listsSummary").replace("{n}", masonicEntries.length).replace("{c}", new Set(masonicEntries.map(e => e.country).filter(Boolean)).size))}
        ${miss ? ` <button class="btn small" data-add-all="">+ ${esc(t("listsAddAll").replace("{n}", miss))}</button>` : ` · ✓ ${esc(t("allInDir"))}`}${pendingNewLink("masonic")}</p>`;
    }
    const rows = listedIn(iso);
    const mine = state.dir.filter(b => b.country === iso && b.category === "masonic");
    const noSource = !sourcesFor(iso).length;
    return `
    <div class="lists">
      <h2>${esc(t("listsTitle"))} · ${esc(countryName(iso))}
        ${canEdit() && missingFromDir(iso).length > 1 ? `<button class="btn small" data-add-all="${iso}">+ ${esc(t("listsAddAll").replace("{n}", missingFromDir(iso).length))}</button>` : ""}</h2>
      ${noSource ? `<p class="small muted">${esc(t("srcNoneHere"))} <a href="#/directory?tab=sources">${esc(t("tab.sources"))} →</a></p>`
        : !sourcesFor(iso).some(src => entriesOf(src.id).length) ? `<p class="small muted">⏳ ${esc(t("listsWaiting"))} <a href="#/directory?tab=sources">${esc(t("tab.sources"))} →</a></p>`
        : !rows.length ? `<p class="small muted">${esc(t("listsNone"))}</p>`
        : `<ul class="lrows">${rows.map(row => {
            const inDir = mine.find(b => bodyMatches(b, row.name));
            return `<li><span><strong>${esc(row.name)}</strong>
              ${row.sources.map(s => `<a class="rec rec-listed" href="${esc(s.found_url || s.url || s.site)}" target="_blank" rel="noopener" title="${esc(s.name)}">✓ ${esc(s.id)}</a>`).join("")}</span>
              ${inDir ? `<a class="small" href="#b-${esc(inDir.id)}">${esc(t("listsInDir"))}</a>`
                : canEdit() ? `<button class="btn ghost small" data-add-entry="${esc(row.name)}" data-iso="${iso}">+ ${esc(t("listsAdd"))}</button>` : ""}
            </li>`;
          }).join("")}</ul>`}
    </div>`;
  }

  // Para-masonic organizations: where each one works (mapped from its official site).
  const ORG_TYPE = { demolay: "demolay", rainbow: "rainbow", jdi: "jdi", apj: "apj", oes: "oes", amaranth: "amaranth" };
  function orgsBlock(iso) {
    const orgs = (state.sources || []).filter(isOrg);
    if (!orgs.length) return "";
    if (!iso) {
      const miss = canEdit() ? missingOrgs("").length : 0;
      return `<div class="lists"><h2>${esc(t("orgsTitle"))}
        ${miss ? `<button class="btn small" data-add-all-orgs="">+ ${esc(t("listsAddAll").replace("{n}", miss))}</button>` : ""}</h2>
        <p class="small muted">${miss ? pendingNewLink("paramasonic").replace(/^ · /, "") : `✓ ${esc(t("allInDir"))}${pendingNewLink("paramasonic")}`}</p><ul class="lrows">${orgs.map(s => {
        const fromRobot = [...new Set(entriesOf(s.id).map(e => e.country))];
        const fromDir = [...new Set(state.dir.filter(b => b.category === "paramasonic" && b.type === (ORG_TYPE[s.org] || "other")).map(b => b.country))];
        const cs = fromRobot.length ? fromRobot : fromDir;
        const pend = state.queue.filter(i => i.status === "pending" && i.kind === "new_body" && (i.payload || {}).type === (ORG_TYPE[s.org] || "other")).length;
        const why = !s.checked ? t("orgsWaiting") : fromRobot.length ? "" : t(s.map_status === "unreachable" ? "orgsBlocked" : "orgsNotRead");
        return `<li><span><strong>${esc(s.name)}</strong> <small class="muted">${cs.length
          ? `${esc(t(cs.length === 1 ? "orgsIn1" : "orgsIn").replace("{n}", cs.length))}: ${cs.map(c => `<a href="#/directory?tab=paramasonic&c=${c}">${esc(countryName(c))}</a>`).join(", ")}${fromRobot.length ? "" : " · " + esc(t("orgsFromDir"))}`
          : ""}${why ? `<br>${esc(why)}` : ""}${pend ? ` · <a href="#/review">${pend} ${esc(t("orgsPending"))} →</a>` : ""}</small></span></li>`;
      }).join("")}</ul></div>`;
    }
    const here = orgsFor(iso);
    const mine = state.dir.filter(b => b.country === iso && b.category === "paramasonic");
    return `
    <div class="lists">
      <h2>${esc(t("orgsTitle"))} · ${esc(countryName(iso))}
        ${canEdit() && missingOrgs(iso).length > 1 ? `<button class="btn small" data-add-all-orgs="${iso}">+ ${esc(t("listsAddAll").replace("{n}", missingOrgs(iso).length))}</button>` : ""}</h2>
      <ul class="lrows">${here.map(s => {
        const es = entriesOf(s.id).filter(e => e.country === iso);
        const mapped = entriesOf(s.id).length > 0;
        const named = es.filter(e => e.name);
        const link = s.found_url || s.url || s.site;
        const inDirHere = mine.find(b => b.type === (ORG_TYPE[s.org] || "other"));
        const status = !mapped ? (inDirHere ? `<span class="rec rec-listed">✓ ${esc(t("orgsPresent"))}</span>`
            : `<span class="small muted">${esc(t(!s.checked ? "orgsWaiting" : s.map_status === "unreachable" ? "orgsBlocked" : "orgsNotRead"))}</span>`)
          : es.length ? `<a class="rec rec-listed" href="${esc(link)}" target="_blank" rel="noopener">✓ ${esc(t("orgsPresent"))}</a>`
          : `<span class="rec rec-not_listed">✗ ${esc(t("orgsAbsent"))}</span>`;
        const inDir = mine.find(b => b.type === (ORG_TYPE[s.org] || "other"));
        const add = es.length && !inDir && canEdit()
          ? `<button class="btn ghost small" data-add-org="${esc(s.id)}" data-iso="${iso}" data-name="${esc(named[0] ? named[0].name : "")}">+ ${esc(t("listsAdd"))}</button>`
          : inDir ? `<a class="small" href="#b-${esc(inDir.id)}">${esc(t("listsInDir"))}</a>` : "";
        return `<li><span><strong>${esc(s.name)}</strong> ${status}
          ${named.map(e => `<br><small>${esc(e.name)}</small>`).join("")}</span>${add}</li>`;
      }).join("")}</ul>
    </div>`;
  }

  document.addEventListener("click", ev => {
    const el = ev.target.closest("[data-add-org]");
    if (!el || !canEdit()) return;
    const s = state.sources.find(x => x.id === el.dataset.addOrg), iso = el.dataset.iso;
    addOrgBody(s, iso, el.dataset.name);
    toast(t("listsAdded"));
    const y = window.scrollY; render(); window.scrollTo(0, y);
  });

  function addOrgBody(s, iso, name) {
    const b = {
      id: `${iso.toLowerCase()}-${s.id.toLowerCase()}-${Math.random().toString(36).slice(2, 6)}`, example: false,
      country: iso, category: "paramasonic", type: ORG_TYPE[s.org] || "other", name: name || `${s.name} · ${countryName(iso)}`,
      aliases: [], territory: "", website: s.found_url || s.site || "", watch_url: "", leader: {}, contact: {}, recognition: {}, verified: {}
    };
    state.dir.push(b);
    store.saveBody(b);
    return b;
  }
  function pendingNewLink(category) {
    const n = state.queue.filter(i => i.status === "pending" && i.kind === "new_body" && ((i.payload || {}).category || "masonic") === category).length;
    return n ? ` · <a href="#/review">${esc(t("pendingNew").replace("{n}", n))} →</a>` : "";
  }
  // Countries where an organization's own site says it works, but the directory has no card for it yet.
  function missingOrgs(iso) {
    const out = [];
    for (const s of (state.sources || []).filter(isOrg)) {
      const type = ORG_TYPE[s.org] || "other";
      const byCountry = new Map();
      for (const e of entriesOf(s.id)) if (e.country && (!iso || e.country === iso) && sourceApplies(s, e.country) && !byCountry.has(e.country)) byCountry.set(e.country, e.name || "");
      for (const [c, name] of byCountry)
        if (!state.dir.some(b => b.country === c && b.category === "paramasonic" && b.type === type)) out.push([s, c, name]);
    }
    return out;
  }
  document.addEventListener("click", ev => {
    const el = ev.target.closest("[data-add-all-orgs]");
    if (!el || !canEdit()) return;
    const todo = missingOrgs(el.dataset.addAllOrgs || "");
    if (!todo.length || !confirm(t("orgsAddAllConfirm").replace("{n}", todo.length))) return;
    for (const [s, c, name] of todo) addOrgBody(s, c, name);
    toast(t("listsAddedN").replace("{n}", todo.length));
    const y = window.scrollY; render(); window.scrollTo(0, y);
  });

  document.addEventListener("click", ev => {
    const el = ev.target.closest("[data-add-entry]");
    if (!el || !canEdit()) return;
    const iso = el.dataset.iso, name = el.dataset.addEntry;
    const row = listedIn(iso).find(r => r.name === name);
    if (!row) return;
    addFromList(iso, row);
    toast(t("listsAdded"));
    const y = window.scrollY; render(); window.scrollTo(0, y);
  });

  function addFromList(iso, row) {
    const name = row.name;
    const slug = norm(name).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
    const city = citySplit(name)[1];
    const b = {
      id: `${iso.toLowerCase()}-${slug}-${Math.random().toString(36).slice(2, 6)}`, example: false,
      country: iso, category: "masonic", type: /orient|oriente/i.test(name) ? "grand_orient" : "grand_lodge",
      name, aliases: [], territory: city ? city.replace(/\b\w/g, c => c.toUpperCase()) : "", website: "", watch_url: "", leader: {}, contact: {},
      recognition: Object.fromEntries(row.sources.map(s => [s.id, { status: "listed", checked: today(), source: s.found_url || s.url || "" }])),
      verified: {}
    };
    state.dir.push(b);
    store.saveBody(b);
    return b;
  }
  // Bodies on the recognition lists that are not in the directory yet (one country, or all).
  function missingFromDir(iso) {
    const isos = iso ? [iso] : [...new Set((state.entries || []).filter(e => { const s = (state.sources || []).find(x => x.id === e.source_id); return s && !isOrg(s); })
      .map(e => e.country).filter(Boolean))];
    const out = [];
    for (const c of isos) {
      const mine = state.dir.filter(b => b.country === c && b.category === "masonic");
      for (const row of listedIn(c)) if (!mine.some(b => bodyMatches(b, row.name))) out.push([c, row]);
    }
    return out;
  }
  document.addEventListener("click", ev => {
    const el = ev.target.closest("[data-add-all]");
    if (!el || !canEdit()) return;
    const todo = missingFromDir(el.dataset.addAll || "");
    if (!todo.length) return;
    if (!confirm(t("listsAddAllConfirm").replace("{n}", todo.length))) return;
    for (const [c, row] of todo) addFromList(c, row);
    toast(t("listsAddedN").replace("{n}", todo.length));
    const y = window.scrollY; render(); window.scrollTo(0, y);
  });

  // ---------- recognition sources ----------
  // Which official lists count, and for which countries. Edited by admins and editors.
  const NOT_COUNTRIES = new Set(["EU", "EZ", "UN", "QO", "ZZ", "XA", "XB"]);
  let allIsoCache = null;
  function allCountryCodes() {
    if (!allIsoCache) {
      const names = (() => { try { return new Intl.DisplayNames(["en"], { type: "region", fallback: "none" }); } catch { return null; } })();
      const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ", out = new Set(Object.values(NUM2ISO));
      if (names) for (const a of A) for (const b of A) { const c = a + b; if (!NOT_COUNTRIES.has(c) && names.of(c)) out.add(c); }
      out.add("XK");
      allIsoCache = [...out];
    }
    return [...allIsoCache].sort((a, b) => countryName(a).localeCompare(countryName(b), lang));
  }
  const srcDrafts = {};   // unsaved edits, by source id ("" = the new-source form)
  const draftOf = id => srcDrafts[id] || (srcDrafts[id] = id
    ? JSON.parse(JSON.stringify(state.sources.find(s => s.id === id)))
    : { id: "", name: "", url: "", site: "", category: "masonic", org: "", countries: [], notes: "" });

  function sourceForm(id) {
    const d = draftOf(id), isNew = !id, ro = canEdit() ? "" : "disabled";
    const chosen = new Set(d.countries);
    return `
    <form class="srcform ${isNew ? "srcnew" : ""}" data-src="${esc(id)}">
      ${isNew ? `<h3>${esc(t("srcNew"))}</h3>` : `<div class="srchead"><h3><span class="rec rec-listed">${esc(d.id)}</span> ${esc(d.name)} <small class="muted">${esc(t("srcKind." + (d.category || "masonic")))}</small></h3>
        ${d.url || d.site ? "" : `<span class="small warn-text">${esc(t("srcNoUrl"))}</span>`}</div>${isNew ? "" : sourceStatus(state.sources.find(s => s.id === id))}`}
      <div class="srcgrid">
        ${isNew ? `<label>${esc(t("srcCode"))}<input name="id" required maxlength="20" placeholder="GLCOL" value="${esc(d.id)}" ${ro}></label>` : ""}
        <label>${esc(t("srcKind"))}<select name="category" ${ro}>
          ${["masonic", "paramasonic"].map(c => `<option value="${c}" ${(d.category || "masonic") === c ? "selected" : ""}>${esc(t("srcKind." + c))}</option>`).join("")}</select></label>
        ${(d.category || "masonic") === "paramasonic" ? `<label>${esc(t("srcOrg"))}<select name="org" ${ro}>
          ${["demolay", "rainbow", "jdi", "apj", "oes", "amaranth", "other"].map(o => `<option value="${o}" ${(d.org || "other") === o ? "selected" : ""}>${esc(t("type." + o))}</option>`).join("")}</select></label>` : ""}
        <label>${esc(t("srcName"))}<input name="name" required value="${esc(d.name)}" ${ro}></label>
        <label class="wide">${esc(t("srcSite"))}<input name="site" type="url" placeholder="https://" value="${esc(d.site || "")}" ${ro}></label>
        <label class="wide">${esc(t("srcUrl"))}<input name="url" type="url" placeholder="https://" value="${esc(d.url)}" ${ro}></label>
        <div class="wide"><span class="lbl">${esc(t("srcCountries"))}</span>
          <div class="cchips">
            ${d.countries.length ? d.countries.map(c => `<span class="cchip">${esc(countryName(c))}${ro ? "" : ` <button type="button" class="link" data-src-uncountry="${esc(c)}" aria-label="${esc(t("srcRemove"))}">×</button>`}</span>`).join("")
              : `<span class="cchip all">${esc(t("allCountries"))}</span>`}
            ${ro ? "" : `<select data-src-country><option value="">${esc(t("srcAddCountry"))}</option>
              ${allCountryCodes().filter(c => !chosen.has(c)).map(c => `<option value="${c}">${esc(countryName(c))}</option>`).join("")}</select>`}
          </div></div>
        <label class="wide">${esc(t("srcNotes"))}<textarea name="notes" rows="2" ${ro}>${esc(d.notes)}</textarea></label>
      </div>
      ${ro ? "" : `<div class="srcactions">
        <button class="btn" type="submit">${esc(isNew ? t("srcAdd") : t("srcSave"))}</button>
        ${isNew ? "" : `<button type="button" class="link danger" data-src-delete="${esc(id)}">${esc(t("srcDelete"))}</button>`}
      </div>`}
    </form>`;
  }

  // What the robot found for a source, and the bodies it mapped (by country).
  function sourceStatus(s) {
    if (!s) return "";
    const es = entriesOf(s.id);
    const when = s.checked ? ` · ${esc(t("srcChecked"))} ${esc(fmtDate(s.checked))}` : "";
    let line;
    if (!s.checked) line = `<p class="srcstat st-wait">⏳ ${esc(t((s.url || s.site) ? "srcWaiting" : "srcNoUrl"))}</p>`;
    else if (s.map_status === "ok" || (es.length && s.map_status !== "shrunk")) line = `<p class="srcstat st-ok">✓ ${esc(t(isOrg(s) ? "srcFoundOrg" : "srcFound").replace("{n}", es.length).replace("{c}", new Set(es.map(e => e.country).filter(Boolean)).size))}
      ${s.found_url ? `<a href="${esc(s.found_url)}" target="_blank" rel="noopener">${esc(t("srcOpen"))} ↗</a>` : ""}${when}</p>`;
    else if (s.map_status === "shrunk") line = `<p class="srcstat st-warn">⚠️ ${esc(t("srcShrunk"))}${when}</p>`;
    else if (s.map_status === "unreachable") line = `<p class="srcstat st-warn">⚠️ ${esc(t(isOrg(s) ? "srcBlockedOrg" : "srcUnreachable"))}${when}</p>`;
    else line = `<p class="srcstat st-warn">⚠️ ${esc(t("srcNotFound"))}${when}</p>`;
    if (!es.length) return line;
    const byCountry = {};
    for (const e of es) (byCountry[e.country] = byCountry[e.country] || []).push(e);
    const order = Object.keys(byCountry).sort((a, b) => (a ? countryName(a) : "~").localeCompare(b ? countryName(b) : "~", lang));
    return line + `<details class="srcmap"><summary>${esc(t("srcSeeMap"))}</summary>
      ${order.map(c => `<div class="srcc"><strong>${c ? `<a href="#/directory?tab=masonic&c=${c}">${esc(countryName(c))}</a>` : esc(t("srcNoCountry"))}</strong>
        <ul>${byCountry[c].filter(e => e.name).map(e => `<li>${esc(e.name)}</li>`).join("")}</ul></div>`).join("")}
    </details>`;
  }

  function sourcesView() {
    return `
    <section class="dir">
      <h1>${esc(t("dirTitle"))}</h1>
      <div class="dir-tools"><div class="tabs">
        <a href="#/directory?tab=masonic">${esc(t("tab.masonic"))}</a>
        <a href="#/directory?tab=paramasonic">${esc(t("tab.paramasonic"))}</a>
        <a href="#/directory?tab=sources" class="on">${esc(t("tab.sources"))}</a>
      </div></div>
      <p class="muted">${esc(t("srcIntro"))}</p>
      <div class="srclist">${(state.sources || []).map(s => sourceForm(s.id)).join("")}</div>
      ${canEdit() ? sourceForm("") : ""}
    </section>`;
  }

  function rerenderKeepScroll() { const y = window.scrollY; render(); window.scrollTo(0, y); }
  const srcFormOf = el => el.closest("form.srcform");

  document.addEventListener("input", ev => {
    const form = srcFormOf(ev.target), name = ev.target.name;
    if (!form || !canEdit() || !["id", "name", "url", "site", "notes", "category", "org"].includes(name)) return;
    draftOf(form.dataset.src)[name] = ev.target.value;
    if (name === "category") rerenderKeepScroll();
  });
  document.addEventListener("change", ev => {
    const el = ev.target, form = srcFormOf(el);
    if (!form || !el.hasAttribute("data-src-country") || !el.value || !canEdit()) return;
    const d = draftOf(form.dataset.src);
    if (!d.countries.includes(el.value)) d.countries.push(el.value);
    rerenderKeepScroll();
  });
  document.addEventListener("click", ev => {
    const el = ev.target.closest("[data-src-uncountry], [data-src-delete]");
    if (!el || !canEdit()) return;
    if (el.dataset.srcUncountry) {
      const d = draftOf(srcFormOf(el).dataset.src);
      d.countries = d.countries.filter(c => c !== el.dataset.srcUncountry);
      rerenderKeepScroll();
      return;
    }
    const id = el.dataset.srcDelete;
    if (!confirm(t("srcDeleteConfirm"))) return;
    Promise.resolve(store.removeSource(id)).then(() => {
      state.sources = state.sources.filter(s => s.id !== id);
      delete srcDrafts[id];
      rerenderKeepScroll();
    }).catch(() => {});
  });
  document.addEventListener("submit", ev => {
    const form = ev.target;
    if (!form.matches || !form.matches("form.srcform")) return;
    ev.preventDefault();
    if (!canEdit()) return;
    const key = form.dataset.src, d = draftOf(key);
    const row = {
      id: key || String(d.id || "").trim().toUpperCase(),
      name: String(d.name || "").trim(), url: String(d.url || "").trim(), site: String(d.site || "").trim(),
      category: d.category || "masonic", org: (d.category === "paramasonic" ? d.org || "other" : ""),
      countries: [...d.countries], notes: String(d.notes || "").trim()
    };
    if (!key) {
      if (!/^[A-Z0-9-]{2,20}$/.test(row.id)) { toast(t("srcCodeBad")); return; }
      if (state.sources.some(s => s.id === row.id)) { toast(t("srcCodeTaken")); return; }
    }
    if (!row.name) return;
    const i = state.sources.findIndex(s => s.id === row.id);
    const before = state.sources.slice();
    if (i >= 0) state.sources[i] = { ...state.sources[i], ...row }; else state.sources.push(row);
    Promise.resolve(store.saveSource(row)).then(() => {
      delete srcDrafts[key];
      toast(t("srcSaved"));
      rerenderKeepScroll();
    }).catch(() => { state.sources = before; });
  });

  // ---------- review queue ----------
  // A body found by research (a person or a web search), waiting to enter the directory.
  function newBodyItem(i) {
    const nb = i.payload || {};
    const L = nb.leader || {};
    const resolved = i.status !== "pending";
    const dup = state.dir.find(b => b.country === nb.country && (bodyMatches(b, nb.name || "") || (nb.aliases || []).some(a => bodyMatches(b, a))));
    return `
    <article class="ritem ${resolved ? "done" : ""} rk-new_body" data-item="${esc(i.id)}">
      <header>
        <span class="rkind">${esc(t("kind.new_body"))}</span>
        <span class="muted small">${esc(t("createdOn"))} ${esc(fmtDate(i.created))} · ${esc(t("src." + i.source))}</span>
      </header>
      <h3>${esc(nb.name)} <small class="muted">${esc(countryName(nb.country))}${nb.territory ? " · " + esc(nb.territory) : ""} · ${esc(t("type." + nb.type))}</small></h3>
      <dl class="nbdl">
        ${nb.website ? `<dt>${esc(t("officialSite"))}</dt><dd><a href="${esc(nb.website)}" target="_blank" rel="noopener">${esc(nb.website)} ↗</a></dd>` : ""}
        ${L.name ? `<dt>${esc(L.title || t("leader"))}</dt><dd>${esc(L.name)}</dd>` : ""}
        ${nb.contact && nb.contact.email ? `<dt>E-mail</dt><dd>${esc(nb.contact.email)}</dd>` : ""}
      </dl>
      ${i.evidence_quote ? `<blockquote>“${esc(i.evidence_quote)}”</blockquote>` : ""}
      ${nb.note ? `<p class="small warn-text">${esc(nb.note)}</p>` : ""}
      ${i.evidence_url ? `<p class="small"><a href="${esc(i.evidence_url)}" target="_blank" rel="noopener">${esc(t("source"))}: ${esc(i.evidence_url)} ↗</a></p>` : ""}
      ${dup && !resolved ? `<p class="small muted">${esc(t("alreadyInDir"))}</p>` : ""}
      ${resolved ? `<p class="small muted">${esc(t("status." + i.status))} · ${esc(fmtDate(i.resolved || i.created))}</p>`
        : `<div class="ractions"><button class="btn" data-accept-new="${esc(i.id)}">${esc(t("acceptNew"))}</button>
            <button class="btn ghost" data-reject-new="${esc(i.id)}">${esc(t("reject"))}</button></div>`}
    </article>`;
  }

  document.addEventListener("click", ev => {
    const el = ev.target.closest("[data-accept-new], [data-reject-new]");
    if (!el || !canEdit()) return;
    const i = state.queue.find(x => x.id === (el.dataset.acceptNew || el.dataset.rejectNew));
    if (!i) return;
    if (el.dataset.acceptNew) acceptNewBody(i);
    else { i.status = "rejected"; i.resolved = today(); store.saveItem(i); }
    const y = window.scrollY; render(); window.scrollTo(0, y);
  });

  // A suggested new body becomes a card. If the directory already has it (under any name), link to that one.
  function acceptNewBody(i) {
    const nb = i.payload || {};
    const same = state.dir.find(x => x.country === nb.country && x.category === (nb.category || "masonic") && (
      (nb.category === "paramasonic" && x.type === nb.type) || bodyMatches(x, nb.name || "") || (nb.aliases || []).some(a => bodyMatches(x, a))));
    if (same) {
      const names = new Set(bodyNames(same).map(nnorm));
      same.aliases = [...(same.aliases || []), ...[nb.name, ...(nb.aliases || [])].filter(n => n && !names.has(nnorm(n)))];
      if (!same.website && nb.website) same.website = nb.website;
      store.saveBody(same);
      i.body_id = same.id;
    } else {
      const b = {
        id: `${String(nb.country || "xx").toLowerCase()}-${norm(nb.name).replace(/[^a-z0-9]+/g, "-").slice(0, 40)}-${Math.random().toString(36).slice(2, 6)}`,
        example: false, country: nb.country, category: nb.category || "masonic", type: nb.type || "other",
        name: nb.name, aliases: nb.aliases || [], territory: nb.territory || "", website: nb.website || "", watch_url: "",
        leader: nb.leader || {}, contact: nb.contact || {}, recognition: {},
        verified: { date: today(), by: (store.me && store.me()) || "GET" }
      };
      state.dir.push(b);
      store.saveBody(b);
      i.body_id = b.id;
    }
    i.status = "accepted";
    i.resolved = today();
    store.saveItem(i);
  }

  // "Accept all" in Review: every suggested new body, or every recognition change, at once.
  const BULK = {
    new: i => i.kind === "new_body",
    rec: i => (i.kind === "recognition_found" || i.kind === "recognition_lost") && i.field && i.field.startsWith("recognition.") && bodyById(i.body_id)
  };
  document.addEventListener("click", ev => {
    const el = ev.target.closest("[data-accept-all]");
    if (!el || !canEdit()) return;
    const kind = el.dataset.acceptAll;
    const items = state.queue.filter(i => i.status === "pending" && BULK[kind](i));
    if (!items.length || !confirm(t("acceptAllConfirm").replace("{n}", items.length))) return;
    for (const i of items) {
      if (kind === "new") { acceptNewBody(i); continue; }
      const b = bodyById(i.body_id), src = i.field.split(".")[1];
      b.recognition = b.recognition || {};
      b.recognition[src] = { ...(b.recognition[src] || {}), status: i.proposed, checked: today(), source: i.evidence_url || (b.recognition[src] || {}).source || "" };
      b.verified = { date: today(), by: (store.me && store.me()) || "GET" };
      i.status = "accepted"; i.resolved = today();
      store.saveBody(b); store.saveItem(i);
    }
    toast(t("acceptedN").replace("{n}", items.length));
    render();
  });

  // A link found by the robot's web search, for a place under study. A person opens it and decides.
  function webLeadItem(i) {
    const p = i.payload || {};
    const resolved = i.status !== "pending";
    const jur = state.jur.find(j => j.id === p.jurisdiction);
    let host = "";
    try { host = new URL(i.evidence_url).hostname.replace(/^www\./, ""); } catch (e) { /* bad link */ }
    return `
    <article class="ritem ${resolved ? "done" : ""} rk-web_lead" data-item="${esc(i.id)}">
      <header>
        <span class="rkind">${esc(t("kind.web_lead"))} · ${esc(I18N.en["lead." + (p.topic || "masonic")] ? t("lead." + (p.topic || "masonic")) : t("area." + p.topic))}</span>
        <span class="muted small">${esc(t("createdOn"))} ${esc(fmtDate(i.created))} · ${esc(t("src.web_search"))}</span>
      </header>
      <h3><a href="${esc(i.evidence_url)}" target="_blank" rel="noopener">${esc(p.title || i.evidence_url)} ↗</a>
        <small class="muted">${esc(host)}</small></h3>
      <p class="small muted">${jur ? `<a href="#/j/${esc(jur.id)}">${esc(jurTitle(jur))}</a>` : esc(countryName(p.country))} · ${esc(t("leadQuery"))}: “${esc(p.query || "")}”</p>
      ${i.evidence_quote ? `<blockquote>${esc(i.evidence_quote)}</blockquote>` : ""}
      ${resolved ? `<p class="small muted">${esc(t("lead." + i.status))} · ${esc(fmtDate(i.resolved || i.created))}</p>`
        : `<p class="small muted">${esc(t("leadHelp"))}</p>
          <div class="ractions"><button class="btn" data-lead-keep="${esc(i.id)}">${esc(t("leadKeep"))}</button>
            <button class="btn ghost" data-lead-dismiss="${esc(i.id)}">${esc(t("leadDismiss"))}</button></div>`}
    </article>`;
  }

  document.addEventListener("click", ev => {
    const el = ev.target.closest("[data-lead-keep], [data-lead-dismiss]");
    if (!el || !canEdit()) return;
    const i = state.queue.find(x => x.id === (el.dataset.leadKeep || el.dataset.leadDismiss));
    if (!i) return;
    i.status = el.dataset.leadKeep ? "accepted" : "rejected";
    i.resolved = today();
    store.saveItem(i);
    const y = window.scrollY; render(); window.scrollTo(0, y);
  });

  function reviewItem(i) {
    if (i.kind === "new_body") return newBodyItem(i);
    if (i.kind === "web_lead") return webLeadItem(i);
    const b = bodyById(i.body_id);
    if (!b) return "";
    const isProposal = i.proposed != null;
    const isTerm = i.kind.startsWith("term_");
    let body = "";
    if (isProposal) {
      const fmt = v => i.kind.startsWith("recognition") ? t("rec." + v) : (v ?? t("none"));
      body = `<p class="change"><span class="old">${esc(fmt(i.current))}</span> → <strong>${esc(fmt(i.proposed))}</strong>
        <small class="muted">(${esc(i.field)})</small></p>
        ${i.evidence_quote ? `<blockquote>“${esc(i.evidence_quote)}”</blockquote>` : ""}
        ${i.kind === "recognition_lost" ? `<p class="small warn-text">${esc(t("explain.recognition_lost"))}</p>` : ""}`;
    } else {
      const ex = isTerm ? "explain.term" : "explain." + i.kind;
      body = `<p class="small">${esc(t(ex))}</p>
        ${i.kind === "site_unreachable" && i.evidence_quote ? `<p class="small muted"><code>${esc(i.evidence_quote)}</code></p>` : ""}`;
    }
    const resolved = i.status !== "pending";
    return `
    <article class="ritem ${resolved ? "done" : ""} rk-${i.kind}" data-item="${esc(i.id)}">
      <header>
        <span class="rkind">${esc(t("kind." + i.kind))}</span>
        <span class="muted small">${esc(t("createdOn"))} ${esc(fmtDate(i.created))} · ${esc(t("src." + i.source))}${i.example ? " · " + esc(t("example")) : ""}</span>
      </header>
      <h3><a href="#/directory?tab=${b.category}&c=${b.country}">${esc(b.name)}</a> <small class="muted">${esc(countryName(b.country))}</small></h3>
      ${body}
      ${i.evidence_url ? `<p class="small"><a href="${esc(i.evidence_url)}" target="_blank" rel="noopener">${esc(t("source"))}: ${esc(i.evidence_url)} ↗</a></p>` : ""}
      ${resolved ? `<p class="small muted">${esc(t("status." + i.status))} · ${esc(fmtDate(i.resolved || i.created))}</p>`
        : isProposal ? `<div class="ractions"><button class="btn" data-accept="${esc(i.id)}">${esc(t("accept"))}</button>
            <button class="btn ghost" data-reject="${esc(i.id)}">${esc(t("reject"))}</button></div>`
        : `<form class="rform" data-verify="${esc(i.id)}">
            <label>${esc(t("newLeader"))}<input name="name" value="${esc((b.leader || {}).name || "")}"></label>
            <label>${esc(t("newTermEnd"))}<input name="term_end" type="date" value="${esc((b.leader || {}).term_end || "")}"></label>
            <button class="btn" type="submit">${esc(t("saveVerified"))}</button>
            <button class="btn ghost" type="button" data-reject="${esc(i.id)}">${esc(t("reject"))}</button>
          </form>`}
    </article>`;
  }

  function reviewView() {
    const pending = state.queue.filter(i => i.status === "pending");
    const done = state.queue.filter(i => i.status !== "pending").reverse();
    return `
    <section class="review">
      <h1>${esc(t("reviewTitle"))}</h1>
      <p class="muted">${esc(t("reviewIntro"))}</p>
      ${canEdit() ? (() => { const nNew = pending.filter(BULK.new).length, nRec = pending.filter(BULK.rec).length;
        return nNew || nRec ? `<div class="bulkbar">
          ${nNew ? `<button class="btn" data-accept-all="new">✓ ${esc(t("acceptAllNew").replace("{n}", nNew))}</button>` : ""}
          ${nRec ? `<button class="btn" data-accept-all="rec">✓ ${esc(t("acceptAllRec").replace("{n}", nRec))}</button>` : ""}
          <span class="small muted">${esc(t("acceptAllHelp"))}</span></div>` : ""; })() : ""}
      ${pending.length ? pending.map(reviewItem).join("") : `<p class="empty-state">${esc(t("nothingPending"))}</p>`}
      ${done.length ? `<details class="resolved"><summary>${esc(t("resolved"))} (${done.length})</summary>${done.map(reviewItem).join("")}</details>` : ""}
    </section>`;
  }

  function setPath(obj, path, value) {
    const keys = path.split(".");
    let o = obj;
    keys.slice(0, -1).forEach(k => { o[k] = o[k] || {}; o = o[k]; });
    o[keys.at(-1)] = value;
  }

  function resolveItem(id, status, apply) {
    const i = state.queue.find(x => x.id === id);
    const b = i && bodyById(i.body_id);
    if (!i || !b) return;
    if (apply) apply(b, i);
    if (!canEdit()) return;
    if (status === "accepted") b.verified = { date: today(), by: (store.me && store.me()) || "GET" };
    i.status = status;
    i.resolved = today();
    if (status === "accepted") store.saveBody(b);
    store.saveItem(i);
    const y = window.scrollY; render(); window.scrollTo(0, y);
  }

  document.addEventListener("click", ev => {
    const el = ev.target.closest("[data-accept], [data-reject]");
    if (!el) return;
    if (el.dataset.accept) resolveItem(el.dataset.accept, "accepted", (b, i) => {
      if (i.field.startsWith("recognition.")) {
        const src = i.field.split(".")[1];
        b.recognition[src] = { ...(b.recognition[src] || {}), status: i.proposed, checked: today(), source: i.evidence_url || (b.recognition[src] || {}).source || "" };
      } else setPath(b, i.field, i.proposed);
    });
    else resolveItem(el.dataset.reject, "rejected");
  });
  document.addEventListener("submit", ev => {
    const form = ev.target;
    if (!form.dataset.verify) return;
    ev.preventDefault();
    resolveItem(form.dataset.verify, "accepted", b => {
      b.leader = { ...(b.leader || {}), name: form.elements["name"].value.trim(), term_end: form.elements["term_end"].value };
    });
  });
  document.addEventListener("change", ev => {
    const el = ev.target;
    if (!el.hasAttribute("data-dir-country")) return;
    location.hash = `#/directory?tab=${el.dataset.tab}${el.value ? "&c=" + el.value : ""}`;
  });

  // ---------- events ----------
  document.addEventListener("click", ev => {
    const el = ev.target.closest("button, [data-close-card]");
    if (!el) return;
    if (el.dataset.lang) { lang = el.dataset.lang; storage && storage.setItem(LANG_KEY, lang); render(); return; }
    if (el.id === "reset") { if (confirm(t("resetConfirm"))) { state = store.reset(); render(); } return; }
    if (el.id === "signout") { store.signOut().then(() => location.reload()); return; }
    if (el.id === "import-seed") { importSeed(el); return; }
    if (el.hasAttribute("data-close-card")) { document.getElementById("card").hidden = true; return; }
    if (el.dataset.mapMode) { mapMode = el.dataset.mapMode; try { localStorage.setItem("get-map-mode", mapMode); } catch {} render(); return; }
    if (el.dataset.focus) { const j = byId(el.dataset.focus); globe && globe.flyTo(j.lon, j.lat); showCard(j); return; }
    if (el.dataset.startPrestudy && canAdmin()) { addJur(makeJur(el.dataset.startPrestudy, "", "prestudy", "")); return; }
    if (el.dataset.startPrestudyBodinho && canAdmin()) {
      const nj = makeJur(el.dataset.startPrestudyBodinho, "", "prestudy", "");
      addJur(nj).then(() => { if (byId(nj.id)) generateDraft(byId(nj.id)); });
      return;
    }
    if (el.hasAttribute("data-backup")) { downloadBackup(); return; }
    const detail = el.closest(".detail");
    const j = detail && byId(detail.dataset.id);
    if (!j) return;
    if (el.dataset.jurRemove && canAdmin()) {
      if (!confirm(t("removeCountryConfirm").replace("{name}", jurTitle(j)))) return;
      store.removeJur(j.id).then(() => { state.jur = state.jur.filter(x => x !== j); location.hash = "#/pipeline"; }).catch(() => {});
      return;
    }
    if (!canEditJur(j)) return;
    if (el.dataset.useDraft) {
      const a = el.dataset.useDraft, d = prestudyOf(j.iso).areas[a];
      const src = (d.sources || []).map(x => `- ${x.title || x.url}: ${x.url}`).join("\n");
      const text = `${d.text}${src ? `\n${t("draftSources")}:\n${src}` : ""}`;
      j.feas[a].notes = (j.feas[a].notes || "").trim() ? `${j.feas[a].notes.trim()}\n\n${text}` : text;
      touch(j); rerenderDetail(); return;
    }
    if (el.dataset.cp) {
      const i = +el.dataset.cp;
      j.cps[i] = CP_CYCLE[(CP_CYCLE.indexOf(j.cps[i]) + 1) % CP_CYCLE.length];
      touch(j); rerenderDetail(); return;
    }
    if (el.dataset.rate) { j.feas[el.dataset.area].r = el.dataset.rate; touch(j); rerenderDetail(); }
  });

  document.addEventListener("change", ev => {
    const el = ev.target, detail = el.closest(".detail");
    const j = detail && byId(detail.dataset.id);
    if (j && (el.hasAttribute("data-assignee") || el.hasAttribute("data-assignee-text")) && canAdmin()) {
      j.assignee = el.value.trim().toLowerCase();
      const entry = { date: today(), text: `${t("assignee")}: ${j.assignee ? memberName(j.assignee) : t("nobodyYet")}`, author: myEmail() };
      j.log.push(entry); store.addLog(j, entry);
      touch(j); rerenderDetail(); return;
    }
    if (j && el.dataset.overall && canEditJur(j)) { ensureExtras(j); j.feas.overall[el.dataset.overall] = el.value; touch(j); return; }
    if (!j || !el.dataset.field || !canEditJur(j)) return;
    const f = el.dataset.field;
    j[f] = f === "stage" ? +el.value : el.value;
    touch(j);
    if (f === "status" || f === "stage") rerenderDetail();
  });

  document.addEventListener("input", ev => {
    const el = ev.target, detail = el.closest(".detail");
    const j = detail && byId(detail.dataset.id);
    if (!j || !canEditJur(j)) return;
    if (el.dataset.notes) { j.feas[el.dataset.notes].notes = el.value; touch(j); }
    else if (el.dataset.ans) { const [a, i] = el.dataset.ans.split(":"); const x = (j.feas[a].answers || [])[+i]; if (x) { x.a = el.value; if (x.kind === "yesno") el.className = "ans-" + el.value; touch(j); } }
    else if (el.dataset.field === "deputy" || el.dataset.field === "paused") { j[el.dataset.field] = el.value; touch(j); }
  });

  document.addEventListener("submit", ev => {
    const form = ev.target;
    if (!form.hasAttribute("data-log")) return;
    ev.preventDefault();
    const text = form.text.value.trim();
    if (!text) return;
    const j = byId(form.closest(".detail").dataset.id);
    if (!j || !canEditJur(j)) return;
    const entry = { date: today(), text, author: (store.me && store.me()) || "" };
    j.log.push(entry);
    store.addLog(j, entry);
    touch(j); rerenderDetail();
  });

  document.addEventListener("submit", ev => {
    const form = ev.target;
    if (!form.hasAttribute("data-new-jur")) return;
    ev.preventDefault();
    if (!canAdmin()) return;
    const f = form.elements;
    if (!f["iso"].value) return;
    addJur(makeJur(f["iso"].value, f["sub"].value.trim(), f["status"].value, f["assignee"].value.trim().toLowerCase()));
  });

  // Everything the team can read, in one file: kept apart from the site in case it goes down.
  function downloadBackup() {
    const data = { exported: new Date().toISOString(), by: myEmail(), active: state.active, jurisdictions: state.jur,
      bodies: state.dir, recognition_sources: state.sources, prestudies: state.prestudies };
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: "application/json" }));
    a.download = `GET-backup-${today()}.json`;
    document.body.appendChild(a); a.click(); a.remove();
  }

  async function loadDocs(j) {
    const box = document.querySelector(`[data-docs="${j.id}"]`);
    if (!box || !cloud) return;
    let docs = [];
    try { docs = await store.listDocs(j.id); } catch { docs = []; }
    if (!document.body.contains(box)) return;
    box.innerHTML = docs.length ? `<ul class="doclist">${docs.map(d => `<li><button class="link" data-doc="${esc(d.path)}">📄 ${esc(d.name.replace(/^\d{4}-\d\d-\d\d_\w{4}_/, ""))}</button>
        <small class="muted">${esc(fmtDate(d.name.slice(0, 10)))}</small></li>`).join("")}</ul>`
      : `<p class="muted small">${esc(t("noDocs"))}</p>`;
  }
  document.addEventListener("click", async ev => {
    const el = ev.target.closest("[data-doc]");
    if (!el) return;
    const url = await store.docUrl(el.dataset.doc);
    if (url) window.open(url, "_blank", "noopener");
  });

  // ---------- PDF (print view) ----------
  // A designed document, one per country or all of them: the browser saves it as PDF.
  const RATE_COLOR = { green: "#2f9e6a", yellow: "#e0a422", red: "#d0625a", none: "#a7a3b8" };
  const CP_MARK = { d: "✓", p: "◐", t: "○", u: "?", n: "✕" };
  const chip = r => `<span class="pchip" style="background:${RATE_COLOR[r] || RATE_COLOR.none}">${esc(t("rate." + (r || "none")))}</span>`;

  function printCover(title, kicker, sub, meta) {
    return `<section class="pcover">
      <div class="pc-brand">${GETLogo(92)}<div><strong>Global Expansion Team</strong><span>Job's Daughters International</span></div></div>
      <div class="pc-mid">
        <span class="pc-kicker">${esc(kicker)}</span>
        <h1>${esc(title)}</h1>
        ${sub ? `<p class="pc-sub">${esc(sub)}</p>` : ""}
      </div>
      ${meta ? `<dl class="pc-meta">${meta.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join("")}</dl>` : ""}
      <p class="pc-foot">${esc(t("pdfGenerated").replace("{date}", fmtDate(today())))}${myEmail() ? ` · ${esc(myEmail())}` : ""} · ${esc(t("pdfInternal"))}</p>
    </section>`;
  }

  function printAnswers(f) {
    const list = (f.answers || []).filter(x => x.a !== "" || x.kind === "scale");
    if (!list.length) return "";
    return `<table class="panswers">${list.map(x => `<tr><td>${esc(x.kind === "check" ? (x.q || "✓") : x.q)}</td><td class="pa-${x.kind === "yesno" ? x.a : x.kind}">${esc(x.kind === "check" ? "✓ " + x.a : answerText(x))}</td></tr>`).join("")}</table>`;
  }
  function printJur(j, withCover) {
    const n = doneCount(j);
    const stageTxt = j.status === "study" ? t("stage." + j.stage) : "—";
    const meta = [
      [t("status"), esc(t("status." + j.status))], [t("currentStage"), esc(stageTxt)],
      [t("checkpoints"), `${n} / 15`], [t("supremeDeputy"), esc(j.deputy || "—")],
      [t("assignee"), esc(j.assignee ? memberName(j.assignee) : "—")], [t("lastUpdated"), esc(fmtDate(j.updated))]];
    const bodies = state.dir.filter(b => b.country === j.iso);
    const log = [...j.log].reverse().slice(0, 40);
    return `<article class="pdoc">
      ${withCover ? printCover(jurTitle(j), t("pdfKicker"), jurSubtitle(j), meta)
        : `<header class="pband"><span class="pc-kicker">${esc(t("pdfKicker"))}</span><h1>${esc(jurTitle(j))}</h1><p>${esc(jurSubtitle(j))}</p>
            <dl class="pband-meta">${meta.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join("")}</dl></header>`}
      <section class="psec">
        ${(() => { ensureExtras(j); const o = j.feas.overall; return o.score || o.rec ? `<div class="poverall">
          ${o.score ? `<div><span class="pbig">${esc(o.score)}<small>/5</small></span><span>${esc(t("overallScore"))}<br><strong>${esc(t("score." + o.score))}</strong></span></div>` : ""}
          ${o.rec ? `<div><span>${esc(t("recTitle"))}<br><strong>${esc(t("recom." + o.rec))}</strong></span></div>` : ""}</div>` : ""; })()}
        ${(j.feas.profile.notes || "").trim() || (j.feas.profile.answers || []).length ? `<h2>${esc(t("profileTitle"))}</h2>${printAnswers(j.feas.profile)}${(j.feas.profile.notes || "").trim() ? `<div class="pnotes">${esc(j.feas.profile.notes.trim())}</div>` : ""}` : ""}
        <h2>${esc(t("pdfSummary"))}</h2>
        <table class="ptable"><thead><tr><th>${esc(t("feasibility"))}</th><th>${esc(t("pdfRating"))}</th><th>${esc(t("pdfHighlights"))}</th></tr></thead>
          <tbody>${FEASIBILITY_AREAS.map(a => { const f = j.feas[a]; const ls = (f.notes || "").split("\n").map(x => x.trim()).filter(x => x && !x.startsWith("["));
            const com = ls.find(x => /^(comments?|coment[aá]rios?|observa[cç][oõ]es)\s*:\s*\S/i.test(x));
            const prose = ls.filter(x => x.length >= 40 && !/^section\s+\d/i.test(x) && !/\?\s*(yes|no|unknown|sim|não)?$/i.test(x) && !/:\s*$/.test(x));
            const first = com ? com.replace(/^[^:]+:\s*/, "") : prose.reduce((a, b) => b.length > a.length ? b : a, "");
            return `<tr><td><strong>${esc(t("area." + a))}</strong></td><td>${chip(f.r)}</td><td class="small">${esc(first.slice(0, 180))}${first.length > 180 ? "…" : ""}</td></tr>`; }).join("")}</tbody></table>
        <h2>${esc(t("checkpoints"))}</h2>
        <div class="pstages">${[0, 1, 2, 3, 4].map(st => `<div class="pstage"><h4><i style="background:${COLORS.study[st]}"></i>${esc(t("stage." + st))}</h4>
          <ul>${STAGE_OF_CHECKPOINT.map((x, i) => x !== st ? "" : `<li class="pcp-${CP_STATE[j.cps[i]]}"><b>${CP_MARK[j.cps[i]]}</b>${esc(t("cp." + i))}</li>`).join("")}</ul></div>`).join("")}</div>
        <p class="plegend">${["d", "p", "t", "u", "n"].map(c => `<span><b>${CP_MARK[c]}</b> ${esc(t("cps." + CP_STATE[c]))}</span>`).join("")}</p>
      </section>
      <section class="psec pbreak">
        <h2>${esc(t("feasibility"))}</h2>
        ${FEASIBILITY_AREAS.map(a => { const f = j.feas[a]; const facts = autoFacts(j.iso, a);
          return `<div class="parea"><h3>${esc(t("area." + a))} ${chip(f.r)}</h3>
            <ul class="pqs">${t("area." + a + ".q").map(q => `<li>${esc(q)}</li>`).join("")}</ul>
            ${facts.length ? `<p class="pfacts">${facts.map(esc).join(" · ")}</p>` : ""}
            ${printAnswers(f)}
            ${(f.notes || "").trim() ? `<div class="pnotes">${esc(f.notes.trim())}</div>` : (f.answers || []).length ? "" : `<p class="pempty">${esc(t("pdfNoNotes"))}</p>`}
          </div>`; }).join("")}
        ${(j.feas.overall.notes || "").trim() || (j.feas.overall.answers || []).length ? `<div class="parea"><h3>${esc(t("overallTitle"))}</h3>${printAnswers(j.feas.overall)}${(j.feas.overall.notes || "").trim() ? `<div class="pnotes">${esc(j.feas.overall.notes.trim())}</div>` : ""}</div>` : ""}
      </section>
      <section class="psec">
        <h2>${esc(t("bodiesHere"))}</h2>
        ${bodies.length ? `<table class="ptable"><thead><tr><th>${esc(t("bName"))}</th><th>${esc(t("bType"))}</th><th>${esc(t("leader"))}</th><th>${esc(t("officialSite"))}</th></tr></thead>
          <tbody>${bodies.map(b => `<tr><td><strong>${esc(b.name)}</strong>${b.category === "masonic" && isRecognized(b) ? ` <span class="pok">✓ ${esc(t("rec.listed"))}</span>` : ""}</td>
            <td>${esc(t("type." + b.type))}</td><td>${esc([(b.leader || {}).title, (b.leader || {}).name].filter(Boolean).join(": ") || "—")}</td>
            <td class="small">${esc(b.website || "—")}</td></tr>`).join("")}</tbody></table>` : `<p class="pempty">${esc(t("noBodies"))}</p>`}
        <h2>${esc(t("activity"))}</h2>
        ${log.length ? `<table class="ptable plog"><tbody>${log.map(e => `<tr><td class="nowrap">${esc(fmtDate(e.date))}</td><td>${esc(e.key ? t(e.key) : e.text)}${e.author ? ` <span class="muted">· ${esc(e.author)}</span>` : ""}</td></tr>`).join("")}</tbody></table>`
          : `<p class="pempty">${esc(t("noEntries"))}</p>`}
      </section>
    </article>`;
  }

  function printView(id) {
    const all = id === "all";
    const list = all ? sortedJur() : [byId(id)].filter(Boolean);
    if (!list.length) return `<section class="importer"><p>${esc(t("notFound"))}</p></section>`;
    const toc = all ? printCover(t("pdfAllTitle"), t("pdfAllKicker"), `${list.length} ${t("pdfCountries")}`, null)
      + `<section class="psec ptoc"><h2>${esc(t("pdfContents"))}</h2><table class="ptable"><tbody>${list.map(j => `<tr><td><strong>${esc(jurTitle(j))}</strong>${j.sub ? ` <span class="muted">${esc(countryName(j.iso))}</span>` : ""}</td>
          <td>${esc(t("status." + j.status))}${j.status === "study" ? " · " + esc(t("stageShort." + j.stage)) : ""}</td><td>${doneCount(j)} / 15</td>
          <td>${FEASIBILITY_AREAS.map(a => `<i class="pdot" style="background:${RATE_COLOR[j.feas[a].r] || RATE_COLOR.none}" title="${esc(t("area." + a))}"></i>`).join("")}</td></tr>`).join("")}</tbody></table></section>` : "";
    return `
    <div class="ptoolbar">
      <a href="${all ? "#/pipeline" : `#/j/${list[0].id}`}" class="back">← ${esc(t("back"))}</a>
      <button class="btn" data-print>⤓ ${esc(t("pdfSave"))}</button>
      <span class="muted small">${esc(t("pdfHint"))}</span>
    </div>
    <div class="paper">${toc}${list.map(j => printJur(j, !all)).join("")}</div>`;
  }
  function afterPrintRender() {
    const r = currentRoute();
    const j = byId(r.id);
    document.title = r.id === "all" ? `GET - ${t("pdfAllTitle")} - ${today()}`
      : r.id === "summary" ? `GET - ${t("sum.title")} - ${today()}` : `GET - ${j ? jurTitle(j) : ""} - ${today()}`;
  }
  document.addEventListener("click", ev => { if (ev.target.closest("[data-print]")) window.print(); });

  // ---------- importing study documents ----------
  // Each file is read in the browser, cut into sections, and every section gets a guessed area.
  // A person checks the guesses; only then is anything written.
  const imp = { files: [] };
  const IMPORT_TARGETS = () => ["profile", ...FEASIBILITY_AREAS, "overall", "note", "skip"];
  const targetName = a => a === "note" ? t("importAsNote") : a === "skip" ? t("importSkip") : a === "profile" ? t("profileTitle") : a === "overall" ? t("overallTitle") : t("area." + a);
  function importView(jid) {
    const j = jid && byId(jid);
    const editable = state.jur.filter(canEditJur);
    return `
    <section class="importer">
      <a href="${j ? `#/j/${j.id}` : "#/pipeline"}" class="back">← ${esc(t("back"))}</a>
      <h1>${esc(t("importDocs"))}${j ? ` · ${esc(jurTitle(j))}` : ""}</h1>
      <p class="muted">${esc(t("importIntro"))}</p>
      ${!editable.length && !canAdmin() ? `<p class="lockmsg">🔒 ${esc(t("importNoCountry"))}</p>` : `
      <label class="dropzone" data-drop>
        <input type="file" data-import-files multiple accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain">
        <strong>${esc(t("importPick"))}</strong><span class="muted small">${esc(t("importFormats"))}</span>
      </label>`}
      ${imp.files.map((f, k) => importCard(f, k, jid)).join("")}
    </section>`;
  }

  function importCard(f, k, jid) {
    if (f.status === "reading") return `<article class="impcard"><h3>📄 ${esc(f.name)}</h3><p class="muted">${esc(t("importReading"))}</p></article>`;
    if (f.status === "error") return `<article class="impcard"><h3>📄 ${esc(f.name)}</h3><p class="warn-text">${esc(t("importError"))} (${esc(f.error)})</p></article>`;
    if (f.status === "done") return `<article class="impcard done"><h3>✓ ${esc(f.name)}</h3><p>${esc(t("importDone"))} <a href="#/j/${esc(f.doneId)}">${esc(jurTitle(byId(f.doneId)) || "")} →</a></p></article>`;
    const options = state.jur.filter(canEditJur).map(j => `<option value="${esc(j.id)}" ${f.target === j.id ? "selected" : ""}>${esc(jurTitle(j))}${j.sub ? ` (${esc(countryName(j.iso))})` : ""}</option>`);
    if (canAdmin()) options.push(`<option value="new" ${f.target === "new" ? "selected" : ""}>${esc(t("importNewCountry"))}</option>`);
    const rated = FEASIBILITY_AREAS.filter(a => f.sections.some(s => s.area === a));
    return `
    <article class="impcard" data-imp="${k}">
      <header><h3>📄 ${esc(f.name)}</h3><button class="link small" data-imp-drop="${k}">${esc(t("remove"))}</button></header>
      <div class="srcgrid">
        <label>${esc(t("importTo"))}<select data-imp-target="${k}" ${jid ? "disabled" : ""}>
          <option value="">—</option>${options.join("")}</select></label>
        ${f.target === "new" ? `<label>${esc(t("country"))}<select data-imp-iso="${k}"><option value=""></option>
          ${allCountryCodes().map(c => `<option value="${c}" ${f.iso === c ? "selected" : ""}>${esc(countryName(c))}</option>`).join("")}</select></label>` : `<span></span>`}
        <label>${esc(t("importMode"))}<select data-imp-mode="${k}">
          ${["append", "replace"].map(m => `<option value="${m}" ${f.mode === m ? "selected" : ""}>${esc(t("importMode." + m))}</option>`).join("")}</select></label>
      </div>
      ${f.template ? `<p class="prenote small">✓ ${esc(t("importTemplate"))}</p>` : ""}
      <p class="muted small">${esc(t("importSections").replace("{n}", f.sections.length))}</p>
      <table class="impsecs">
        <thead><tr><th>${esc(t("importSection"))}</th><th>${esc(t("importGoesTo"))}</th></tr></thead>
        <tbody>${f.sections.map((s, i) => `<tr class="${s.area === "skip" ? "skip" : ""}">
          <td><details><summary><strong>${esc(s.title || t("importNoTitle"))}</strong> <small class="muted">${esc(s.text.slice(0, 110))}${s.text.length > 110 ? "…" : ""}</small></summary>
            <p class="small pre">${esc(s.text)}</p></details></td>
          <td><select data-imp-sec="${k}:${i}">${IMPORT_TARGETS().map(a => `<option value="${a}" ${s.area === a ? "selected" : ""}>${esc(targetName(a))}</option>`).join("")}</select></td>
        </tr>`).join("")}</tbody>
      </table>
      ${rated.length ? `<div class="imprates"><span class="xlabel">${esc(t("importRatings"))}</span>
        ${rated.map(a => `<label>${esc(t("area." + a))}<select data-imp-rate="${k}:${a}">
          ${["", "green", "yellow", "red"].map(r => `<option value="${r}" ${(f.rates[a] || "") === r ? "selected" : ""}>${esc(r ? t("rate." + r) : t("importKeepRating"))}</option>`).join("")}</select></label>`).join("")}
        ${f.overall && (f.overall.score || f.overall.rec) ? `<label>${esc(t("overallScore"))}<select data-imp-oscore="${k}">${["", "1", "2", "3", "4", "5"].map(v => `<option value="${v}" ${f.overall.score === v ? "selected" : ""}>${esc(v ? `${v} · ${t("score." + v)}` : t("importKeepRating"))}</option>`).join("")}</select></label>
          <label>${esc(t("recTitle"))}<select data-imp-orec="${k}">${["", ...RECS].map(v => `<option value="${v}" ${f.overall.rec === v ? "selected" : ""}>${esc(v ? t("recom." + v) : t("importKeepRating"))}</option>`).join("")}</select></label>` : ""}</div>` : ""}
      <button class="btn" data-imp-apply="${k}" ${f.target && (f.target !== "new" || f.iso) ? "" : "disabled"}>${esc(t("importApply"))}</button>
    </article>`;
  }

  function rerenderKeep() { const y = window.scrollY; render(); window.scrollTo(0, y); }

  async function addImportFiles(files) {
    const jid = currentRoute().jid;
    for (const file of files) {
      const f = { name: file.name, file, status: "reading", sections: [], rates: {}, mode: "append", target: jid || "", iso: "" };
      imp.files.push(f);
      rerenderKeep();
      try {
        const { text, blocks } = await GETDocs.read(file);
        if (!text.trim()) throw new Error(t("importEmpty"));
        const tpl = GETDocs.fromTemplate(text);
        if (tpl) { f.template = true; f.mode = "replace"; f.sections = tpl.sections; f.rates = tpl.rates; f.overall = tpl.overall; }
        else f.sections = GETDocs.sections(blocks).map(s => ({ ...s, area: GETDocs.guessArea(s.title, s.text) || "note" }));
        if (!tpl) for (const s of f.sections) {
          const r = FEASIBILITY_AREAS.includes(s.area) && GETDocs.guessRating(`${s.title}\n${s.text}`);
          if (r && !f.rates[s.area]) f.rates[s.area] = r;
        }
        if (!jid) {
          const iso = GETDocs.guessCountry(file.name, text, allCountryCodes());
          const j = iso && state.jur.find(x => x.iso === iso && canEditJur(x));
          f.target = j ? j.id : iso && canAdmin() ? "new" : "";
          f.iso = iso;
        }
        f.status = "ready";
      } catch (e) {
        f.status = "error"; f.error = e.message === "unsupported" ? t("importFormats") : e.message;
      }
      rerenderKeep();
    }
  }

  async function applyImport(f, button) {
    button.disabled = true;
    let j = f.target === "new" ? null : byId(f.target);
    if (f.target === "new") {
      if (!canAdmin() || !f.iso) return;
      j = state.jur.find(x => x.iso === f.iso && !x.sub) || null;
      if (!j) { j = makeJur(f.iso, "", "prestudy", ""); try { await store.createJur(j); } catch { button.disabled = false; return; } state.jur.push(j); }
    }
    if (!j || !canEditJur(j)) { button.disabled = false; return; }
    ensureExtras(j);
    for (const a of ["profile", "overall", ...FEASIBILITY_AREAS]) {
      const parts = f.sections.filter(s => s.area === a);
      if (!parts.length) continue;
      const answers = [], notes = [];
      for (const sec of parts) {
        if (/^key contact/i.test(sec.title || "")) { answers.push({ q: sec.title, a: sec.text.trim(), kind: "long" }); continue; }
        const p = GETDocs.parseAnswers(sec.text, sec.num === 9 ? /./ : null);
        answers.push(...p.answers.filter(x => !/overall feasibility rating/i.test(x.q)));
        if (p.notes) notes.push(p.notes);
      }
      const fa = j.feas[a], old = (fa.notes || "").trim(), text = notes.filter(Boolean).join("\n\n");
      if (f.mode === "replace" || !old) { fa.notes = text; fa.answers = answers; }
      else {
        if (text) fa.notes = `${old}\n\n${text}`;
        const list = [...(fa.answers || [])];
        for (const x of answers) { const i = list.findIndex(y => y.q && y.q === x.q && y.kind === x.kind && x.kind !== "check"); if (i >= 0) list[i] = x; else list.push(x); }
        fa.answers = list;
      }
      fa.imported = { name: f.name, date: today() };
      if (f.rates[a]) fa.r = f.rates[a];
    }
    if (f.overall && f.overall.score) j.feas.overall.score = f.overall.score;
    if (f.overall && f.overall.rec) j.feas.overall.rec = f.overall.rec;
    let path = null;
    try { path = await store.uploadDoc(j.id, f.file); } catch { /* the text is still imported */ }
    const entries = f.sections.filter(s => s.area === "note").map(s => ({ date: today(), text: `${s.title ? s.title + ": " : ""}${s.text}`.slice(0, 2000), author: myEmail() }));
    entries.push({ date: today(), text: `${t("importedDoc")}: ${f.name}${path ? "" : cloud ? ` (${t("importNoFile")})` : ""}`, author: myEmail() });
    for (const e of entries) { j.log.push(e); store.addLog(j, e); }
    touch(j);
    f.status = "done"; f.doneId = j.id; f.file = null;
    rerenderKeep();
  }

  document.addEventListener("change", ev => {
    const el = ev.target;
    if (el.hasAttribute("data-import-files")) { addImportFiles([...el.files]); el.value = ""; return; }
    const pick = (attr) => el.getAttribute(attr);
    if (pick("data-imp-target") !== null) { imp.files[+pick("data-imp-target")].target = el.value; rerenderKeep(); }
    else if (pick("data-imp-iso") !== null) { imp.files[+pick("data-imp-iso")].iso = el.value; rerenderKeep(); }
    else if (pick("data-imp-mode") !== null) { imp.files[+pick("data-imp-mode")].mode = el.value; }
    else if (pick("data-imp-sec") !== null) { const [k, i] = pick("data-imp-sec").split(":").map(Number); imp.files[k].sections[i].area = el.value; rerenderKeep(); }
    else if (pick("data-imp-oscore") !== null) { imp.files[+pick("data-imp-oscore")].overall.score = el.value; }
    else if (pick("data-imp-orec") !== null) { imp.files[+pick("data-imp-orec")].overall.rec = el.value; }
    else if (pick("data-imp-rate") !== null) { const [k, a] = pick("data-imp-rate").split(":"); imp.files[+k].rates[a] = el.value; }
  });
  document.addEventListener("click", ev => {
    const el = ev.target.closest("[data-imp-apply], [data-imp-drop]");
    if (!el) return;
    if (el.dataset.impDrop) { imp.files.splice(+el.dataset.impDrop, 1); rerenderKeep(); return; }
    applyImport(imp.files[+el.dataset.impApply], el);
  });
  document.addEventListener("dragover", ev => { if (ev.target.closest("[data-drop]")) { ev.preventDefault(); ev.target.closest("[data-drop]").classList.add("over"); } });
  document.addEventListener("dragleave", ev => { const d = ev.target.closest("[data-drop]"); if (d) d.classList.remove("over"); });
  document.addEventListener("drop", ev => {
    const d = ev.target.closest("[data-drop]");
    if (!d) return;
    ev.preventDefault(); d.classList.remove("over");
    addImportFiles([...ev.dataTransfer.files]);
  });

  function rerenderDetail() {
    const y = window.scrollY;
    render();
    window.scrollTo(0, y);
  }

  // ---------- sign-in, access and first-run screens ----------
  function gateView() {
    if (screen === "loading") return `<section class="gate"><p class="muted">${esc(t("loading"))}</p></section>`;
    if (screen === "login") return `
      <section class="gate">
        <div class="gate-card">
          <span class="brand-mark big" aria-hidden="true">${GETLogo(84)}</span>
          <h1>${esc(t("loginTitle"))}</h1>
          <form id="login-form">
            <label for="login-email">E-mail</label>
            <input id="login-email" name="email" type="email" required autocomplete="username" placeholder="name@example.org">
            <label for="login-password">${esc(t("pw.label"))}</label>
            <input id="login-password" name="password" type="password" autocomplete="current-password">
            <button class="btn" type="submit">${esc(t("pw.signIn"))}</button>
            <button class="link" type="button" id="login-link">${esc(t("pw.useLink"))}</button>
          </form>
          ${loginMsg ? `<p class="login-msg">${esc(loginMsg)}</p>` : ""}
        </div>
      </section>`;
    if (screen === "noaccess") return `
      <section class="gate"><div class="gate-card">
        <h1>${esc(t("noAccessTitle"))}</h1>
        <p>${esc(t("noAccessText"))}</p>
        <p class="muted small">${esc(session.user ? session.user.email : "")}</p>
      </div></section>`;
    if (screen === "setpw") return passwordView(true);
    if (screen === "import") return `
      <section class="gate"><div class="gate-card">
        <h1>${esc(t("importTitle"))}</h1>
        <p>${esc(t("importText"))}</p>
        <button class="btn" id="import-seed">${esc(t("importButton"))}</button>
      </div></section>`;
    return "";
  }

  document.addEventListener("submit", async ev => {
    if (ev.target.id !== "login-form") return;
    ev.preventDefault();
    const email = ev.target.elements["email"].value;
    const password = ev.target.elements["password"].value;
    if (!password) { sendLoginLink(ev.target); return; }
    ev.target.querySelectorAll("button").forEach(b => b.disabled = true);
    const error = await store.signInPassword(email, password);
    if (error) { loginMsg = /invalid/i.test(error.message) ? t("pw.wrong") : `${t("loginError")} (${error.message})`; render(); }
    else location.reload();
  });
  async function sendLoginLink(form) {
    const email = form.elements["email"];
    if (!email.value || !email.checkValidity()) { email.reportValidity(); return; }
    form.querySelectorAll("button").forEach(b => b.disabled = true);
    const error = await store.signIn(email.value);
    loginMsg = error ? `${t("loginError")} (${error.message})` : t("linkSent");
    render();
  }
  document.addEventListener("click", ev => {
    if (ev.target.id === "login-link") sendLoginLink(ev.target.closest("form"));
  });
  document.addEventListener("submit", async ev => {
    if (ev.target.id !== "pw-form") return;
    ev.preventDefault();
    const [a, b] = [ev.target.elements["pw1"].value, ev.target.elements["pw2"].value];
    const msg = ev.target.querySelector(".login-msg");
    msg.hidden = false;
    if (a.length < 6) { msg.textContent = t("pw.short"); return; }
    if (a !== b) { msg.textContent = t("pw.mismatch"); return; }
    ev.target.querySelector("button").disabled = true;
    const error = await store.setPassword(a);
    ev.target.querySelector("button").disabled = false;
    if (error) { msg.textContent = `${t("pw.failed")} (${error.message})`; return; }
    if (screen === "setpw") {
      session.user.hasPassword = true;
      try { state = await store.load(); } catch { return; }
      screen = !state.jur.length && !state.dir.length && canEdit() ? "import" : "app";
      render(); return;
    }
    ev.target.reset();
    msg.textContent = t("pw.saved");
  });

  async function importSeed(button) {
    button.disabled = true;
    try {
      await store.importSeed(makeSeedState());
      state = await store.load();
      screen = "app";
      render();
    } catch { button.disabled = false; }
  }

  // ---------- team (admins) ----------
  async function renderTeam() {
    let members = [];
    try { members = await store.listMembers(); } catch { return; }
    const main = document.getElementById("main");
    if (currentRoute().name !== "team") return;
    const roleSelect = (name, value, attrs = "") => `<select name="${name}" ${attrs}>
      ${["admin", "editor", "viewer"].map(r => `<option value="${r}" ${r === value ? "selected" : ""}>${esc(t("role." + r))}</option>`).join("")}</select>`;
    main.innerHTML = `
      <section class="team">
        <h1>${esc(t("teamTitle"))}</h1>
        <p class="muted">${esc(t("teamIntro"))}</p>
        <ul class="roles-help">
          <li><strong>${esc(t("role.admin"))}</strong> · ${esc(t("roleHelp.admin"))}</li>
          <li><strong>${esc(t("role.editor"))}</strong> · ${esc(t("roleHelp.editor"))}</li>
          <li><strong>${esc(t("role.viewer"))}</strong> · ${esc(t("roleHelp.viewer"))}</li>
        </ul>
        <form id="member-add" class="member-add">
          <input name="email" type="email" required placeholder="E-mail">
          <input name="name" placeholder="${esc(t("memberName"))}">
          ${roleSelect("role", "editor")}
          <button class="btn" type="submit">${esc(t("addMember"))}</button>
        </form>
        <table class="members">
          <thead><tr><th>E-mail</th><th>${esc(t("memberName"))}</th><th>${esc(t("memberRole"))}</th><th></th></tr></thead>
          <tbody>${members.map(m => `<tr data-member="${esc(m.email)}" data-name="${esc(m.name)}">
            <td>${esc(m.email)}</td><td>${esc(m.name)}</td>
            <td>${roleSelect("role", m.role, m.email === session.user.email ? "disabled" : "data-member-role")}</td>
            <td>${m.email === session.user.email ? `<small class="muted">${esc(t("you"))}</small>`
              : `<button class="link danger" data-member-remove="${esc(m.email)}">${esc(t("remove"))}</button>`}</td>
          </tr>`).join("")}</tbody>
        </table>
      </section>`;
  }

  document.addEventListener("submit", async ev => {
    if (ev.target.id !== "member-add") return;
    ev.preventDefault();
    const f = ev.target.elements;
    try { await store.saveMember({ email: f["email"].value, name: f["name"].value, role: f["role"].value }); toast(t("memberSaved")); } catch {}
    renderTeam();
  });
  document.addEventListener("change", async ev => {
    if (!ev.target.hasAttribute("data-member-role")) return;
    const row = ev.target.closest("tr");
    try { await store.saveMember({ email: row.dataset.member, name: row.dataset.name, role: ev.target.value }); toast(t("memberSaved")); } catch {}
    renderTeam();
  });
  document.addEventListener("click", async ev => {
    const el = ev.target.closest("[data-member-remove]");
    if (!el) return;
    if (!confirm(t("removeConfirm").replace("{email}", el.dataset.memberRemove))) return;
    try { await store.removeMember(el.dataset.memberRemove); } catch {}
    renderTeam();
  });

  // ---------- Bodinho's drafts (pre-study written by the assistant, checked by a person) ----------
  const draftBusy = {};
  function draftBlock(a, f, ed) {
    const d = f.draft; if (!d) return "";
    return `<div class="draftbox">
      <div class="dhead2">${GOAT}<div><strong>${esc(t("draft.title"))}</strong><span class="small muted"> · ${esc(fmtDate(d.date))} · ${esc(t("draft.check"))}</span></div></div>
      <div class="dtext">${chatFormat(d.text)}</div>
      ${(d.sources || []).length ? `<div class="csrc"><span class="small muted">${esc(t("chat.sources"))}</span>${d.sources.map(x => `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title || x.url)}</a>`).join("")}</div>` : ""}
      ${ed ? `<div class="draftbtns"><button class="btn small" data-draft-use="${a}">✓ ${esc(t("draft.use"))}</button><button class="btn ghost small" data-draft-drop="${a}">${esc(t("draft.drop"))}</button></div>` : ""}
    </div>`;
  }
  const withSources = (text, sources) => text.trim() + ((sources || []).length ? `\n${t("chat.sources")} ${sources.map(x => x.url).join(" ")}` : "");

  async function generateDraft(j) {
    if (draftBusy[j.id] || !canEditJur(j)) return;
    draftBusy[j.id] = true; render();
    const areas = FEASIBILITY_AREAS.map(a => ({ id: a, title: I18N.en["area." + a], questions: I18N.en["area." + a + ".q"] || [] }));
    let res;
    try { res = await store.ask({ mode: "prestudy", country: `${jurTitle(j)} (${countryName(j.iso, j.iso)})`, areas, context: chatContext(j.iso), lang }); }
    catch { res = { error: "failed" }; }
    draftBusy[j.id] = false;
    const fresh = byId(j.id) || j;
    if (!res || res.error) { toast(t("chat.err." + ((res && res.error) || "failed")) || t("chat.err.failed")); render(); return; }
    let n = 0;
    for (const a of FEASIBILITY_AREAS) {
      const sec = (res.sections || {})[a];
      if (!sec || !sec.text) continue;
      fresh.feas[a].draft = { text: sec.text, sources: sec.sources || [], date: today() }; n++;
    }
    const entry = { date: today(), text: "🐐 " + t("draft.log").replace("{n}", n), author: myEmail() };
    fresh.log.push(entry); store.addLog(fresh, entry);
    touch(fresh); render();
    toast(t("draft.done").replace("{n}", n));
  }

  document.addEventListener("click", ev => {
    const el = ev.target.closest && ev.target.closest("[data-bodinho-draft],[data-draft-use],[data-draft-drop]");
    if (!el) return;
    const d = el.closest(".detail"), j = d && byId(d.dataset.id);
    if (!j || !canEditJur(j)) return;
    if (el.hasAttribute("data-bodinho-draft")) {
      const has = draftsOf(j);
      if (confirm(t(has ? "draft.confirmAgain" : "draft.confirm"))) generateDraft(j);
      return;
    }
    const a = el.dataset.draftUse || el.dataset.draftDrop, f = j.feas[a];
    if (!f || !f.draft) return;
    if (el.dataset.draftUse) {
      f.notes = (f.notes ? f.notes.trim() + "\n\n" : "") + withSources(f.draft.text, f.draft.sources);
      const entry = { date: today(), text: "🐐 " + t("draft.usedLog").replace("{area}", t("area." + a)), author: myEmail() };
      j.log.push(entry); store.addLog(j, entry);
    }
    delete f.draft;
    touch(j); const y = window.scrollY; render(); window.scrollTo(0, y);
  });

  // Next step fields.
  document.addEventListener("change", ev => {
    const el = ev.target; if (!el.dataset || !el.dataset.next) return;
    const d = el.closest(".detail"), j = d && byId(d.dataset.id);
    if (!j || !canEditJur(j)) return;
    const before = nextOf(j).text || "";
    const n = { ...nextOf(j), [el.dataset.next]: el.value.trim() };
    j.feas.next = n;
    if (n.text && n.text !== before) {
      const entry = { date: today(), text: `➜ ${t("next.label")}: ${n.text}${n.due ? ` (${fmtDate(n.due)})` : ""}`, author: myEmail() };
      j.log.push(entry); store.addLog(j, entry);
    }
    touch(j); const y = window.scrollY; render(); window.scrollTo(0, y);
  });

  // ---------- "My countries" ----------
  const myJurs = () => cloud ? state.jur.filter(j => j.assignee && j.assignee === myEmail()) : state.jur;
  function myLateCount() { return screen === "app" ? myJurs().filter(j => dueState(j) === "late").length : 0; }
  function passwordView(first) {
    return `<section class="gate"><div class="gate-card">
      <h1>${esc(t(first ? "pw.firstTitle" : "pw.title"))}</h1>
      <form id="pw-form">
        <input type="email" autocomplete="username" value="${esc(session.user ? session.user.email : "")}" hidden>
        <label for="pw1">${esc(t("pw.new"))}</label>
        <input id="pw1" name="pw1" type="password" autocomplete="new-password" minlength="6" required>
        <label for="pw2">${esc(t("pw.again"))}</label>
        <input id="pw2" name="pw2" type="password" autocomplete="new-password" minlength="6" required>
        <button class="btn" type="submit">${esc(t("pw.save"))}</button>
        <p class="login-msg" hidden></p>
      </form>
      ${first ? "" : `<p><a href="#/">← ${esc(t("nav.globe"))}</a></p>`}
    </div></section>`;
  }

  function myView() {
    const rank = j => dueState(j) === "late" ? 0 : dueState(j) === "soon" ? 1 : isStale(j) ? 2 : draftsOf(j) ? 3 : 4;
    const list = [...myJurs()].sort((a, b) => rank(a) - rank(b) || (nextOf(a).due || "9").localeCompare(nextOf(b).due || "9"));
    const orphans = canAdmin() ? state.jur.filter(j => !j.assignee) : [];
    const card = j => {
      const cp = nextCheckpoint(j), unrated = FEASIBILITY_AREAS.filter(a => (j.feas[a] || {}).r === "none" || !(j.feas[a] || {}).r).length;
      const rev = state.queue.filter(i => i.status === "pending" && queueCountry(i) === j.iso).length;
      return `<a class="mycard" href="#/j/${j.id}">
        <div class="mytop"><strong>${esc(jurTitle(j))}</strong><span class="muted small">${esc(j.status === "study" ? t("stageShort." + j.stage) : t("status." + j.status))} · ${doneCount(j)}/15</span></div>
        ${nextChip(j) || `<small class="muted">➜ ${esc(t("next.none"))}</small>`}${staleChip(j)}
        <ul class="mytodo">
          ${cp >= 0 ? `<li>☐ ${esc(t("my.nextCp"))}: <strong>${esc(t("cp." + cp))}</strong> <span class="muted">(${esc(t("cps." + CP_STATE[j.cps[cp]]))})</span></li>` : ""}
          ${unrated ? `<li>☐ ${esc(t("my.unrated").replace("{n}", unrated))}</li>` : ""}
          ${draftsOf(j) ? `<li>🐐 ${esc(t("draft.count").replace("{n}", draftsOf(j)))}</li>` : ""}
          ${rev ? `<li>☐ ${esc(t("my.review").replace("{n}", rev))}</li>` : ""}
          ${hasUnknown(j) ? `<li>? ${esc(t("needsVerify"))}</li>` : ""}
        </ul></a>`;
    };
    return `<section class="mine-page">
      <h1>${esc(t("nav.me"))}</h1>
      <p class="muted">${esc(cloud ? t("my.intro") : t("my.demo"))}</p>
      ${list.length ? `<div class="mygrid">${list.map(card).join("")}</div>` : `<p class="prenote">${esc(t("my.none"))}</p>`}
      ${orphans.length ? `<h2>${esc(t("my.orphans"))}</h2><p class="muted small">${esc(t("my.orphansHelp"))}</p>
        <div class="orphans">${orphans.map(j => `<a class="btn ghost small" href="#/j/${j.id}">${esc(jurTitle(j))}</a>`).join("")}</div>` : ""}
    </section>`;
  }

  // ---------- meeting summary (one page for the GET / BOT meeting) ----------
  const SINCE_KEY = "get-meeting-since";
  function summarySince() {
    try { const v = localStorage.getItem(SINCE_KEY); if (v) return v; } catch {}
    const d = new Date(); d.setDate(d.getDate() - 30); return d.toISOString().slice(0, 10);
  }
  function summaryView() {
    const since = summarySince();
    const js = sortedJur();
    const changed = js.map(j => ({ j, log: j.log.filter(e => e.date >= since && e.key !== "createdLog") })).filter(x => x.log.length);
    const created = js.filter(j => j.log.some(e => e.key === "createdLog" && e.date >= since));
    const nexts = js.filter(j => nextOf(j).text || nextOf(j).due).sort((a, b) => (nextOf(a).due || "9").localeCompare(nextOf(b).due || "9"));
    const attention = js.filter(j => isStale(j) || hasUnknown(j) || FEASIBILITY_AREAS.some(a => (j.feas[a] || {}).r === "red"));
    const accepted = state.queue.filter(i => i.status === "accepted" && (i.resolved || "") >= since);
    const pending = state.queue.filter(i => i.status === "pending").length;
    const recs = js.filter(j => j.feas.overall && (j.feas.overall.rec || j.feas.overall.score));
    const kpi = (n, k) => `<div><dt>${esc(t(k))}</dt><dd>${n}</dd></div>`;
    const stageOf = j => j.status === "study" ? t("stageShort." + j.stage) : t("status." + j.status);
    return `
    <div class="ptoolbar">
      <a href="#/pipeline" class="back">← ${esc(t("back"))}</a>
      <label class="small">${esc(t("sum.since"))} <input type="date" data-summary-since value="${esc(since)}"></label>
      <button class="btn" data-print>⤓ ${esc(t("pdfSave"))}</button>
      <span class="muted small">${esc(t("sum.hint"))}</span>
    </div>
    <div class="paper">
      <header class="pband"><span class="pc-kicker">${esc(t("sum.kicker"))}</span><h1>${esc(t("sum.title"))}</h1>
        <p>${esc(t("sum.period").replace("{from}", fmtDate(since)).replace("{to}", fmtDate(today())))}</p>
        <dl class="pband-meta">${kpi(js.filter(j => j.status === "study").length, "sum.kStudy")}${kpi(js.filter(j => j.status === "prestudy").length, "sum.kPre")}${kpi(js.filter(j => j.status === "paused").length, "sum.kPaused")}${kpi(activeIsos().length, "sum.kActive")}${kpi(created.length, "sum.kNew")}${kpi(pending, "sum.kPending")}</dl>
      </header>
      <section class="psec">
        <h2>${esc(t("sum.changed"))}</h2>
        ${changed.length ? `<table class="ptable"><tbody>${changed.map(({ j, log }) => `<tr><td class="nowrap"><strong>${esc(jurTitle(j))}</strong><br><span class="muted small">${esc(stageOf(j))}</span></td>
          <td><ul class="plist">${log.slice(-6).map(e => `<li><span class="muted">${esc(fmtDate(e.date))}</span> ${esc(e.key ? t(e.key) : e.text)}</li>`).join("")}${log.length > 6 ? `<li class="muted">+${log.length - 6}</li>` : ""}</ul></td></tr>`).join("")}</tbody></table>`
          : `<p class="muted">${esc(t("sum.nothing"))}</p>`}
        <h2>${esc(t("sum.next"))}</h2>
        ${nexts.length ? `<table class="ptable"><tbody>${nexts.map(j => `<tr><td class="nowrap"><strong>${esc(jurTitle(j))}</strong></td><td>${esc(nextOf(j).text || "—")}</td>
          <td class="nowrap ${dueState(j) === "late" ? "late-text" : ""}">${nextOf(j).due ? esc(fmtDate(nextOf(j).due)) : "—"}${dueState(j) === "late" ? " · " + esc(t("next.late")) : ""}</td>
          <td class="small">${j.assignee ? esc(memberName(j.assignee)) : `<span class="muted">${esc(t("nobodyYet"))}</span>`}</td></tr>`).join("")}</tbody></table>`
          : `<p class="muted">${esc(t("sum.noNext"))}</p>`}
        <h2>${esc(t("sum.attention"))}</h2>
        ${attention.length ? `<ul class="plist">${attention.map(j => `<li><strong>${esc(jurTitle(j))}</strong>: ${[
            isStale(j) ? t("next.stale").replace("{n}", daysBetween(j.updated, today())) : "",
            hasUnknown(j) ? t("needsVerify") : "",
            ...FEASIBILITY_AREAS.filter(a => (j.feas[a] || {}).r === "red").map(a => `${t("area." + a)}: ${t("rate.red")}`)].filter(Boolean).map(esc).join(" · ")}</li>`).join("")}</ul>`
          : `<p class="muted">${esc(t("sum.allGood"))}</p>`}
        <h2>${esc(t("sum.directory"))}</h2>
        <p>${esc(t("sum.accepted").replace("{n}", accepted.length))} · ${esc(t("sum.pending").replace("{n}", pending))}</p>
        ${accepted.length ? `<ul class="plist">${accepted.slice(0, 12).map(i => `<li>${esc(t("kind." + i.kind) || i.kind)}${queueCountry(i) ? ` · ${esc(countryName(queueCountry(i)))}` : ""}${i.proposed ? `: ${esc(String(typeof i.proposed === "string" ? i.proposed : (i.payload || {}).name || "").slice(0, 90))}` : (i.payload || {}).name ? `: ${esc((i.payload || {}).name)}` : ""}</li>`).join("")}${accepted.length > 12 ? `<li class="muted">+${accepted.length - 12}</li>` : ""}</ul>` : ""}
        ${recs.length ? `<h2>${esc(t("sum.recs"))}</h2><table class="ptable"><tbody>${recs.map(j => `<tr><td><strong>${esc(jurTitle(j))}</strong></td>
          <td>${j.feas.overall.rec ? esc(t("recom." + j.feas.overall.rec)) : "—"}</td><td>${j.feas.overall.score ? esc(j.feas.overall.score) + "/5" : ""}</td></tr>`).join("")}</tbody></table>` : ""}
      </section>
    </div>`;
  }
  document.addEventListener("change", ev => {
    if (!ev.target.matches || !ev.target.matches("[data-summary-since]")) return;
    try { localStorage.setItem(SINCE_KEY, ev.target.value); } catch {}
    render();
  });

  // ---------- assistant (chat) ----------
  // A floating panel on every page. Questions go to the Supabase Edge Function "ask" (Claude with web search),
  // with the current country's data from the site as context. Conversations stay in this browser, per country.
  const CHAT_KEY = "get-chat", CHAT_OK_KEY = "get-chat-privacy-ok";
  // Bodinho, the team's goat.
  const GOAT = `<svg class="goat" viewBox="0 0 64 64" aria-hidden="true">
    <path d="M22 20 C14 10 10 14 9 6 C16 9 22 10 26 17Z M42 20 C50 10 54 14 55 6 C48 9 42 10 38 17Z" fill="#cfa86a" stroke="#7a5a2e" stroke-width="1.5"/>
    <ellipse cx="13" cy="30" rx="9" ry="4.5" transform="rotate(-20 13 30)" fill="#fff" stroke="#3a2b5c" stroke-width="2"/>
    <ellipse cx="51" cy="30" rx="9" ry="4.5" transform="rotate(20 51 30)" fill="#fff" stroke="#3a2b5c" stroke-width="2"/>
    <ellipse cx="13" cy="30" rx="5" ry="2" transform="rotate(-20 13 30)" fill="#f6c6d8"/>
    <ellipse cx="51" cy="30" rx="5" ry="2" transform="rotate(20 51 30)" fill="#f6c6d8"/>
    <path d="M27 50 L32 62 L37 50Z" fill="#eadfca" stroke="#3a2b5c" stroke-width="2" stroke-linejoin="round"/>
    <ellipse cx="32" cy="35" rx="15" ry="17" fill="#fff" stroke="#3a2b5c" stroke-width="2"/>
    <ellipse cx="32" cy="45" rx="10" ry="7" fill="#f3e3ec" stroke="#3a2b5c" stroke-width="1.5"/>
    <ellipse cx="28.5" cy="44" rx="1.4" ry="2" fill="#3a2b5c"/><ellipse cx="35.5" cy="44" rx="1.4" ry="2" fill="#3a2b5c"/>
    <path d="M29 48.5 Q32 50.5 35 48.5" fill="none" stroke="#3a2b5c" stroke-width="1.5" stroke-linecap="round"/>
    <circle cx="25.5" cy="32" r="3.2" fill="#3a2b5c"/><circle cx="38.5" cy="32" r="3.2" fill="#3a2b5c"/>
    <circle cx="26.5" cy="31" r="1" fill="#fff"/><circle cx="39.5" cy="31" r="1" fill="#fff"/>
    <ellipse cx="21" cy="38" rx="2.5" ry="1.4" fill="#f6c6d8" opacity=".8"/><ellipse cx="43" cy="38" rx="2.5" ry="1.4" fill="#f6c6d8" opacity=".8"/>
  </svg>`;
  const chatPrivacyOk = () => { try { return localStorage.getItem(CHAT_OK_KEY) === "1"; } catch { return false; } };
  // Contacts and personal details stay out of what is sent to the AI.
  const scrub = txt => String(txt)
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[e-mail]")
    .replace(/(\+?\d[\d\s().-]{7,}\d)/g, "[phone]")
    .replace(/https?:\/\/(wa\.me|chat\.whatsapp\.com|whatsapp\.com)\S*/gi, "[WhatsApp]");
  let chatOpen = false, chatBusy = false, chatSaving = -1;
  const chatLoad = () => { try { return JSON.parse(localStorage.getItem(CHAT_KEY)) || {}; } catch { return {}; } };
  const chatSave = all => { try { localStorage.setItem(CHAT_KEY, JSON.stringify(all)); } catch {} };

  function chatIso() {
    const r = currentRoute();
    if (r.name === "detail" && byId(r.id)) return byId(r.id).iso;
    if (r.name === "pre") return r.iso;
    if (r.name === "directory" && r.country) return r.country;
    return "";
  }

  // What the site knows about the country, as plain text for the assistant.
  function chatContext(iso) {
    if (!iso) return "";
    const out = [`Country: ${countryName(iso, iso)} (${iso})`];
    for (const j of state.jur.filter(x => x.iso === iso)) {
      out.push(`\nJurisdiction "${jurTitle(j)}" · status: ${j.status}${j.stage != null ? ` · stage: ${j.stage}` : ""}`);
      for (const a of ["profile", ...FEASIBILITY_AREAS, "overall"]) {
        const f = j.feas && j.feas[a]; if (!f) continue;
        const ans = (f.answers || []).filter(x => x.a && !/contact|completed by|contato|contacto/i.test(x.q || ""))
          .map(x => `  - ${x.q ? x.q + ": " : ""}${scrub(String(x.a).slice(0, 300))}`);
        const notes = (f.notes || "").trim();
        if (!ans.length && !notes && !f.r) continue;
        out.push(`[${I18N.en["area." + a] || a}]${f.r ? ` rating: ${f.r}` : ""}`, ...ans, ...(notes ? [`  Notes: ${scrub(notes.slice(0, 1200))}`] : []));
      }
    }
    const bodies = state.dir.filter(b => b.country === iso);
    if (bodies.length) {
      out.push("\nDirectory (bodies the team registered):");
      for (const b of bodies.slice(0, 40)) out.push(`- ${b.name}${b.territory ? ` (${b.territory})` : ""} · ${b.category}${b.type ? "/" + b.type : ""}` +
        `${b.category === "masonic" ? (isRecognized(b) ? " · recognized" : " · not recognized") : ""}${b.website ? ` · ${b.website}` : ""}${b.leader ? ` · leader: ${scrub(typeof b.leader === "string" ? b.leader : JSON.stringify(b.leader))}` : ""}`);
    }
    return out.join("\n");
  }

  function chatFormat(text) {
    return esc(text)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/(https?:\/\/[^\s<)]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>')
      .replace(/\n/g, "<br>");
  }

  function chatHtml() {
    const iso = chatIso(), key = iso || "general", list = chatLoad()[key] || [];
    const where = iso ? countryName(iso, iso) : t("chat.general");
    const targets = iso ? state.jur.filter(j => j.iso === iso && canEditJur(j)) : [];
    const ok = chatPrivacyOk();
    return `<button class="chat-fab" data-chat-toggle aria-expanded="${chatOpen}">${GOAT}<span>${esc(t("chat.button"))}</span></button>
      ${chatOpen ? `<section class="chat-panel" role="dialog" aria-label="${esc(t("chat.title"))}">
        <header><div class="chat-who">${GOAT}<div><strong>${esc(t("chat.title"))}</strong><span class="small muted"> · ${esc(where)}</span></div></div>
          <div>${list.length ? `<button class="link small" data-chat-clear>${esc(t("chat.clear"))}</button>` : ""}
          <button class="link" data-chat-toggle aria-label="${esc(t("chat.close"))}">✕</button></div></header>
        ${ok ? "" : `<div class="chat-privacy"><strong>🔒 ${esc(t("chat.privacyTitle"))}</strong>
          <ul>${t("chat.privacy").map(x => `<li>${esc(x)}</li>`).join("")}</ul>
          <button class="btn" data-chat-ok>${esc(t("chat.privacyOk"))}</button></div>`}
        <div class="chat-log" id="chat-log" ${ok ? "" : "hidden"}>
          ${list.map((m, i) => `<div class="cq">${esc(m.q)}</div>
            <div class="crow">${GOAT}<div class="ca ${m.error ? "err" : ""}">${m.error ? esc(t("chat.err." + m.error) || t("chat.err.failed")) : chatFormat(m.a)}
              ${(m.sources || []).length ? `<div class="csrc"><span class="small muted">${esc(t("chat.sources"))}</span>${m.sources.map(x =>
                `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title || x.url)}</a>`).join("")}</div>` : ""}
              <div class="cact">${m.a ? `<button class="link small" data-chat-copy="${i}">${esc(t("chat.copy"))}</button>` : ""}
              ${m.a && targets.length ? (m.saved ? `<span class="small ok-text">✓ ${esc(t("chat.savedIn").replace("{area}", m.saved))}</span>` : `<button class="link small" data-chat-save="${i}">📥 ${esc(t("chat.save"))}</button>`) : ""}</div>
              ${chatSaving === i ? `<div class="csave">
                ${targets.length > 1 ? `<select id="chat-save-j">${targets.map(j => `<option value="${esc(j.id)}">${esc(jurTitle(j))}</option>`).join("")}</select>` : `<input type="hidden" id="chat-save-j" value="${esc(targets[0].id)}">`}
                <select id="chat-save-a">${["profile", ...FEASIBILITY_AREAS, "overall"].map(a => `<option value="${a}">${esc(targetName(a))}</option>`).join("")}</select>
                <button class="btn small" data-chat-save-go="${i}">${esc(t("chat.saveGo"))}</button></div>` : ""}
              </div></div>`).join("")}
          ${chatBusy ? `<div class="crow">${GOAT}<div class="ca muted">${esc(t("chat.thinking"))}<span class="dots"></span></div></div>` : ""}
        </div>
        <form class="chat-form" data-chat-form>
          <textarea id="chat-q" rows="2" placeholder="${esc(t("chat.placeholder"))}" ${chatBusy || !ok ? "disabled" : ""}></textarea>
          <button class="btn" ${chatBusy || !ok ? "disabled" : ""}>${esc(t("chat.send"))}</button>
        </form>
        <p class="chat-warn small muted">${esc(t("chat.warn"))}</p>
      </section>` : ""}`;
  }

  function updateChat() {
    let el = document.getElementById("chat");
    if (!el) { el = document.createElement("div"); el.id = "chat"; document.body.appendChild(el); }
    const hide = screen !== "app" || currentRoute().name === "print";
    el.hidden = hide;
    if (hide) return;
    const typed = document.getElementById("chat-q"), keep = typed ? typed.value : "";
    el.innerHTML = chatHtml();
    const q = document.getElementById("chat-q");
    if (q) { q.value = keep; if (!chatBusy) q.focus({ preventScroll: true }); }
    const log = document.getElementById("chat-log"); if (log) log.scrollTop = log.scrollHeight;
  }

  function chatSaveAnswer(i) {
    const key = chatIso() || "general", all = chatLoad(), m = (all[key] || [])[i];
    const j = byId((document.getElementById("chat-save-j") || {}).value), a = (document.getElementById("chat-save-a") || {}).value;
    if (!m || !j || !a || !canEditJur(j)) return;
    ensureExtras(j);
    const f = j.feas[a];
    f.notes = (f.notes ? f.notes.trim() + "\n\n" : "") + withSources(m.a, m.sources);
    const entry = { date: today(), text: "🐐 " + t("chat.savedLog").replace("{area}", targetName(a)), author: myEmail() };
    j.log.push(entry); store.addLog(j, entry);
    touch(j);
    m.saved = targetName(a); chatSave(all); chatSaving = -1;
    toast(t("chat.savedIn").replace("{area}", targetName(a)));
    if (currentRoute().name === "detail") { const y = window.scrollY; render(); window.scrollTo(0, y); } else updateChat();
  }

  async function chatAsk(question) {
    const iso = chatIso(), key = iso || "general";
    const all = chatLoad(), list = all[key] = all[key] || [];
    const history = list.filter(m => m.a).slice(-4).map(m => ({ q: m.q, a: m.a }));
    const entry = { q: question, a: "", sources: [], at: new Date().toISOString() };
    list.push(entry); if (list.length > 30) list.splice(0, list.length - 30);
    chatSave(all); chatBusy = true;
    document.getElementById("chat-q").value = ""; updateChat();
    let res;
    try { res = await store.ask({ question, history, context: chatContext(iso), lang }); }
    catch { res = { error: "failed" }; }
    if (!res || res.error) entry.error = (res && res.error) || "failed";
    else { entry.a = res.answer || ""; entry.sources = res.sources || []; }
    const again = chatLoad(); again[key] = list; chatSave(again);
    chatBusy = false; updateChat();
  }

  document.addEventListener("click", ev => {
    const el = ev.target.closest && ev.target.closest("[data-chat-toggle],[data-chat-clear],[data-chat-copy],[data-chat-ok],[data-chat-save],[data-chat-save-go]");
    if (!el) return;
    if (el.dataset.chatSave !== undefined && !el.hasAttribute("data-chat-save-go")) { chatSaving = chatSaving === +el.dataset.chatSave ? -1 : +el.dataset.chatSave; updateChat(); return; }
    if (el.hasAttribute("data-chat-save-go")) { chatSaveAnswer(+el.dataset.chatSaveGo); return; }
    if (el.hasAttribute("data-chat-ok")) { try { localStorage.setItem(CHAT_OK_KEY, "1"); } catch {} updateChat(); return; }
    if (el.hasAttribute("data-chat-toggle")) { chatOpen = !chatOpen; updateChat(); return; }
    const key = chatIso() || "general", all = chatLoad();
    if (el.hasAttribute("data-chat-clear")) { if (confirm(t("chat.clearConfirm"))) { delete all[key]; chatSave(all); updateChat(); } return; }
    const m = (all[key] || [])[+el.dataset.chatCopy];
    if (m && navigator.clipboard) navigator.clipboard.writeText(m.a + (m.sources || []).map(x => `\n${x.url}`).join("")).then(() => toast(t("chat.copied")));
  });
  document.addEventListener("submit", ev => {
    if (!ev.target.matches || !ev.target.matches("[data-chat-form]")) return;
    ev.preventDefault();
    const q = document.getElementById("chat-q").value.trim();
    if (q && !chatBusy) chatAsk(q);
  });
  document.addEventListener("keydown", ev => {
    if (ev.target.id === "chat-q" && ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault(); ev.target.form.requestSubmit();
    }
  });

  // ---------- start ----------
  async function boot() {
    render();
    try {
      session = await store.init();
    } catch (e) {
      toast(`${t("errLoad")} (${e.message || e})`);
      return;
    }
    if (cloud && !session.user) { screen = "login"; render(); return; }
    if (cloud && !session.role) { screen = "noaccess"; render(); return; }
    if (cloud && !session.user.hasPassword) { screen = "setpw"; render(); return; }
    try { state = await store.load(); } catch { return; }
    screen = cloud && !state.jur.length && !state.dir.length && canEdit() ? "import" : "app";
    render();
  }

  // When the tab comes back into view, fetch what teammates changed (unless something is being typed or saved).
  document.addEventListener("visibilitychange", async () => {
    if (!cloud || screen !== "app" || document.visibilityState !== "visible" || store.pending()) return;
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    try { state = await store.load(); const y = window.scrollY; render(); window.scrollTo(0, y); } catch {}
  });

  window.addEventListener("hashchange", () => { render(); window.scrollTo(0, 0); });
  boot();

})();
