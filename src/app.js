(function () {
  const LANG_KEY = "get-lang";
  const CP_CYCLE = ["t", "p", "d", "u", "n"];
  const CP_STATE = { d: "done", p: "progress", t: "todo", u: "unknown", n: "no" };
  const COLORS = {
    active: "#9b6bdf",
    paused: "#d0625a",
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
  let state = { active: [], jur: [], dir: [], queue: [], sources: [], entries: [] };
  let lang = (storage && storage.getItem(LANG_KEY)) || guessLang();
  let globe = null;
  let screen = "loading";               // loading | login | noaccess | import | app
  let session = { user: null, role: null };
  let loginMsg = "";

  const cloud = store.mode === "cloud";
  const canEdit = () => !cloud || session.role === "admin" || session.role === "editor";
  const isAdmin = () => cloud && session.role === "admin";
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
  const hasUnknown = j => j.cps.includes("u");
  const colorOf = j => j.status === "study" ? COLORS.study[j.stage] : COLORS[j.status];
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
    const order = { study: 0, paused: 1 };
    return [...state.jur].sort((a, b) => (order[a.status] - order[b.status]) || (b.stage - a.stage) || jurTitle(a).localeCompare(jurTitle(b), lang));
  }

  // What colour each country gets on the globe
  function fillFor(feature) {
    const iso = isoOfFeature(feature);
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
        <span class="brand-mark" aria-hidden="true">GET</span>
        <span class="brand-text"><strong>${esc(t("appTitle"))}</strong><small>${esc(t("tagline"))}</small></span>
      </a>
      ${screen !== "app" ? `<span class="nav"></span>` : `<nav class="nav">
        <a href="#/" class="${route.name === "home" ? "on" : ""}">${esc(t("nav.globe"))}</a>
        <a href="#/pipeline" class="${route.name === "pipeline" ? "on" : ""}">${esc(t("nav.pipeline"))}</a>
        <a href="#/directory" class="${route.name === "directory" ? "on" : ""}">${esc(t("nav.directory"))}</a>
        <a href="#/review" class="${route.name === "review" ? "on" : ""}">${esc(t("nav.review"))}${pendingCount() ? ` <span class="pill">${pendingCount()}</span>` : ""}</a>
        ${isAdmin() ? `<a href="#/team" class="${route.name === "team" ? "on" : ""}">${esc(t("nav.team"))}</a>` : ""}
      </nav>`}
      ${session.user ? `<div class="me" title="${esc(session.user.email)}">
          <span class="me-email">${esc(session.user.email)}</span>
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
    if (h === "team") return { name: "team" };
    return { name: "home" };
  }

  function render() {
    if (globe) { globe.destroy(); globe = null; }
    renderShell();
    const r = currentRoute();
    const main = document.getElementById("main");
    document.body.classList.toggle("readonly", !canEdit());
    if (screen !== "app") { main.innerHTML = gateView(); main.focus({ preventScroll: true }); return; }
    if (r.name === "pipeline") main.innerHTML = pipelineView();
    else if (r.name === "detail" && byId(r.id)) main.innerHTML = detailView(byId(r.id));
    else if (r.name === "directory") main.innerHTML = directoryView(r);
    else if (r.name === "review") main.innerHTML = reviewView();
    else if (r.name === "team" && isAdmin()) { main.innerHTML = `<section class="team"><p class="muted">${esc(t("loading"))}</p></section>`; renderTeam(); }
    else { main.innerHTML = homeView(); mountGlobe(); }
    main.focus({ preventScroll: true });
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
        <div id="globe" class="globe"></div>
        <p class="globe-hint">${esc(t("globeHint"))}</p>
        <div class="legend">
          <h3>${esc(t("legend"))}</h3>
          <div class="lg"><i style="background:${COLORS.active}"></i>${esc(t("status.active"))}</div>
          <div class="lg"><span class="ramp">${COLORS.study.map(c => `<i style="background:${c}"></i>`).join("")}</span>${esc(t("legendStudy"))}</div>
          <div class="lg"><i style="background:${COLORS.paused}"></i>${esc(t("status.paused"))}</div>
          <div class="lg"><i style="background:${COLORS.none}"></i>${esc(t("status.none"))}</div>
          <div class="lg"><i class="dot"></i>${esc(t("legendPin"))}</div>
          <div class="lg"><i class="hatch"></i>${esc(t("legendPartial"))}</div>
        </div>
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
              <span class="jmeta">${j.status === "paused" ? esc(t("status.paused")) : esc(t("stageShort." + j.stage))}${hasUnknown(j) ? ` <span class="warn" title="${esc(t("needsVerify"))}">?</span>` : ""}</span>
            </button></li>`).join("")}
        </ul>
        <h2>${esc(t("activeList"))} <small class="muted">(${jdiSource() ? `<a href="${esc(jdiSource().found_url || jdiSource().site)}" target="_blank" rel="noopener">${esc(t("activeFromJdi"))} ↗</a>` : esc(t("toConfirm"))})</small></h2>
        <div class="chips">${activeIsos().map(i => `<span class="chip"><i class="sw" style="background:${COLORS.active}"></i>${esc(countryName(i))}</span>`).join("")}</div>
      </aside>
    </section>`;
  }

  function mountGlobe() {
    const pins = state.jur.map(j => ({ id: j.id, lat: j.lat, lon: j.lon, color: colorOf(j) }));
    globe = createGlobe(document.getElementById("globe"), {
      pins, fillFor, tooltipFor,
      onPin: p => showCard(byId(p.id)),
      onCountry: f => {
        const iso = isoOfFeature(f);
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
    globe.flyTo(lon, lat);
    globe.select(it.feature);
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
      ${bodiesLine(iso)}`;
    card.hidden = false;
  }

  // ---------- pipeline ----------
  function pipelineView() {
    const cols = [0, 1, 2, 3, 4].map(s => ({ title: t("stage." + s), items: state.jur.filter(j => j.status === "study" && j.stage === s), color: COLORS.study[s] }));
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
            </a>`;
          }).join("")}
        </div>`).join("")}
    </section>`;
  }

  // ---------- detail ----------
  function detailView(j) {
    const n = doneCount(j);
    const stages = [0, 1, 2, 3, 4];
    return `
    <section class="detail" data-id="${j.id}">
      <a href="#/" class="back">← ${esc(t("back"))}</a>
      <header class="dhead">
        <div>
          <small class="muted">${esc(jurSubtitle(j))}</small>
          <h1>${esc(jurTitle(j))}</h1>
          <p class="muted small">${esc(t("lastUpdated"))}: ${esc(fmtDate(j.updated))}</p>
        </div>
        <div class="dfields">
          <label>${esc(t("status"))}
            <select data-field="status">
              ${["study", "paused"].map(s => `<option value="${s}" ${j.status === s ? "selected" : ""}>${esc(t("status." + s))}</option>`).join("")}
            </select></label>
          <label>${esc(t("currentStage"))}
            <select data-field="stage">
              ${stages.map(s => `<option value="${s}" ${j.stage === s ? "selected" : ""}>${esc(t("stage." + s))}</option>`).join("")}
            </select></label>
          <label>${esc(t("supremeDeputy"))}
            <input data-field="deputy" value="${esc(j.deputy)}" placeholder="${esc(t("none"))}"></label>
          ${j.status === "paused" ? `<label class="wide">${esc(t("pausedReason"))}
            <input data-field="paused" value="${esc(j.paused)}"></label>` : ""}
        </div>
      </header>

      <div class="progress-summary">
        <div class="bar big"><span style="width:${n / 15 * 100}%;background:${colorOf(j)}"></span></div>
        <span>${n} ${esc(t("of"))} 15 ${esc(t("checkpointsDone"))}</span>
      </div>

      <h2>${esc(t("checkpoints"))} <small class="muted">${esc(t("checkpointsHint"))}</small></h2>
      <div class="stages">
        ${stages.map(s => `
          <div class="stage ${j.stage === s && j.status === "study" ? "current" : ""}">
            <h4><i class="sw" style="background:${COLORS.study[s]}"></i>${esc(t("stage." + s))}</h4>
            ${STAGE_OF_CHECKPOINT.map((st, i) => st !== s ? "" : `
              <button class="cp cp-${CP_STATE[j.cps[i]]}" data-cp="${i}">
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
              ${["green", "yellow", "red", "none"].map(r => `<button data-area="${a}" data-rate="${r}" class="rb rb-${r} ${f.r === r ? "on" : ""}">${esc(t("rate." + r))}</button>`).join("")}
            </div>
            <ul class="qs">${t("area." + a + ".q").map(q => `<li>${esc(q)}</li>`).join("")}</ul>
            <textarea data-notes="${a}" rows="3" placeholder="${esc(t("notesPlaceholder"))}">${esc(f.notes)}</textarea>
          </div>`;
        }).join("")}
      </div>

      <h2>${esc(t("bodiesHere"))} <a class="small" href="#/directory?c=${j.iso}">${esc(t("seeDirectory"))} →</a></h2>
      ${bodiesMini(j.iso)}

      <h2>${esc(t("activity"))}</h2>
      <form class="logform" data-log>
        <input name="text" placeholder="${esc(t("writeNote"))}" autocomplete="off">
        <button class="btn" type="submit">${esc(t("add"))}</button>
      </form>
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
  const entriesOf = sid => (state.entries || []).filter(e => e.source_id === sid);
  const bodyNames = b => [b.name, ...(b.aliases || [])];
  // Lists the robot has mapped decide by themselves; the others use what a person recorded.
  function recStatus(b, s) {
    const es = entriesOf(s.id);
    if (es.length) return es.some(e => (e.country === b.country || !e.country) && bodyNames(b).some(n => sameBody(n, e.name))) ? "listed" : "not_listed";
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
    </article>`;
  }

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
      ${r.tab === "masonic" ? listsBlock(r.country) : orgsBlock(r.country)}
      ${groups.length ? groups.map(c => {
        const j = state.jur.find(x => x.iso === c && !x.sub);
        return `<h2>${esc(countryName(c))} ${j ? `<a class="small" href="#/j/${j.id}">${esc(t("openDetails"))} →</a>` : ""}</h2>
          <div class="bgrid">${shown.filter(b => b.country === c).map(bodyCard).join("")}</div>`;
      }).join("") : (r.country ? "" : `<p class="muted">${esc(t("noBodies"))}</p>`)}
    </section>`;
  }

  // "On the recognition lists": what the robot found for a country, and a button to add it to the directory.
  function listsBlock(iso) {
    const masonicEntries = (state.entries || []).filter(e => { const s = state.sources.find(x => x.id === e.source_id); return s && !isOrg(s); });
    if (!iso) return masonicEntries.length
      ? `<p class="small muted">${esc(t("listsSummary").replace("{n}", masonicEntries.length).replace("{c}", new Set(masonicEntries.map(e => e.country).filter(Boolean)).size))}</p>` : "";
    const rows = listedIn(iso);
    const mine = state.dir.filter(b => b.country === iso && b.category === "masonic");
    const noSource = !sourcesFor(iso).length;
    return `
    <div class="lists">
      <h2>${esc(t("listsTitle"))} · ${esc(countryName(iso))}</h2>
      ${noSource ? `<p class="small muted">${esc(t("srcNoneHere"))} <a href="#/directory?tab=sources">${esc(t("tab.sources"))} →</a></p>`
        : !sourcesFor(iso).some(src => entriesOf(src.id).length) ? `<p class="small muted">⏳ ${esc(t("listsWaiting"))} <a href="#/directory?tab=sources">${esc(t("tab.sources"))} →</a></p>`
        : !rows.length ? `<p class="small muted">${esc(t("listsNone"))}</p>`
        : `<ul class="lrows">${rows.map(row => {
            const inDir = mine.find(b => bodyNames(b).some(n => sameBody(n, row.name)));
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
      return `<div class="lists"><h2>${esc(t("orgsTitle"))}</h2><ul class="lrows">${orgs.map(s => {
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
      <h2>${esc(t("orgsTitle"))} · ${esc(countryName(iso))}</h2>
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
    const name = el.dataset.name || `${s.name} · ${countryName(iso)}`;
    const b = {
      id: `${iso.toLowerCase()}-${s.id.toLowerCase()}-${Math.random().toString(36).slice(2, 6)}`, example: false,
      country: iso, category: "paramasonic", type: ORG_TYPE[s.org] || "other", name, aliases: [], territory: "",
      website: s.found_url || s.site || "", watch_url: "", leader: {}, contact: {}, recognition: {}, verified: {}
    };
    state.dir.push(b);
    store.saveBody(b);
    toast(t("listsAdded"));
    const y = window.scrollY; render(); window.scrollTo(0, y);
  });

  document.addEventListener("click", ev => {
    const el = ev.target.closest("[data-add-entry]");
    if (!el || !canEdit()) return;
    const iso = el.dataset.iso, name = el.dataset.addEntry;
    const row = listedIn(iso).find(r => r.name === name);
    if (!row) return;
    const slug = norm(name).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
    const b = {
      id: `${iso.toLowerCase()}-${slug}-${Math.random().toString(36).slice(2, 6)}`, example: false,
      country: iso, category: "masonic", type: /orient|oriente/i.test(name) ? "grand_orient" : "grand_lodge",
      name, aliases: [], territory: "", website: "", watch_url: "", leader: {}, contact: {},
      recognition: Object.fromEntries(row.sources.map(s => [s.id, { status: "listed", checked: today(), source: s.found_url || s.url || "" }])),
      verified: {}
    };
    state.dir.push(b);
    store.saveBody(b);
    toast(t("listsAdded"));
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
    const dup = state.dir.find(b => b.country === nb.country && sameBody(b.name, nb.name || ""));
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
    if (el.dataset.acceptNew) {
      const nb = i.payload || {};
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
    i.status = el.dataset.acceptNew ? "accepted" : "rejected";
    i.resolved = today();
    store.saveItem(i);
    const y = window.scrollY; render(); window.scrollTo(0, y);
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
        <span class="rkind">${esc(t("kind.web_lead"))} · ${esc(t("lead." + (p.topic || "masonic")))}</span>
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
    if (el.dataset.focus) { const j = byId(el.dataset.focus); globe && globe.flyTo(j.lon, j.lat); showCard(j); return; }
    const detail = el.closest(".detail");
    if (!detail || !canEdit()) return;
    const j = byId(detail.dataset.id);
    if (el.dataset.cp) {
      const i = +el.dataset.cp;
      j.cps[i] = CP_CYCLE[(CP_CYCLE.indexOf(j.cps[i]) + 1) % CP_CYCLE.length];
      touch(j); rerenderDetail(); return;
    }
    if (el.dataset.rate) { j.feas[el.dataset.area].r = el.dataset.rate; touch(j); rerenderDetail(); }
  });

  document.addEventListener("change", ev => {
    const el = ev.target, detail = el.closest(".detail");
    if (!detail || !el.dataset.field || !canEdit()) return;
    const j = byId(detail.dataset.id);
    const f = el.dataset.field;
    j[f] = f === "stage" ? +el.value : el.value;
    touch(j);
    if (f === "status" || f === "stage") rerenderDetail();
  });

  document.addEventListener("input", ev => {
    const el = ev.target, detail = el.closest(".detail");
    if (!detail || !canEdit()) return;
    const j = byId(detail.dataset.id);
    if (el.dataset.notes) { j.feas[el.dataset.notes].notes = el.value; touch(j); }
    else if (el.dataset.field === "deputy" || el.dataset.field === "paused") { j[el.dataset.field] = el.value; touch(j); }
  });

  document.addEventListener("submit", ev => {
    const form = ev.target;
    if (!form.hasAttribute("data-log")) return;
    ev.preventDefault();
    const text = form.text.value.trim();
    if (!text) return;
    if (!canEdit()) return;
    const j = byId(form.closest(".detail").dataset.id);
    const entry = { date: today(), text, author: (store.me && store.me()) || "" };
    j.log.push(entry);
    store.addLog(j, entry);
    touch(j); rerenderDetail();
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
          <span class="brand-mark big" aria-hidden="true">GET</span>
          <h1>${esc(t("loginTitle"))}</h1>
          <p class="muted">${esc(t("loginIntro"))}</p>
          <form id="login-form">
            <label for="login-email">E-mail</label>
            <input id="login-email" name="email" type="email" required autocomplete="email" placeholder="name@example.org">
            <button class="btn" type="submit">${esc(t("sendLink"))}</button>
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
    const button = ev.target.querySelector("button");
    button.disabled = true;
    const error = await store.signIn(email);
    loginMsg = error ? `${t("loginError")} (${error.message})` : t("linkSent");
    render();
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
