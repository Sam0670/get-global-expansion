(function () {
  const STORE_KEY = "get-prototype-v3";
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
  let state = load() || makeSeedState();
  let lang = (storage && storage.getItem(LANG_KEY)) || guessLang();
  let globe = null;
  let saveTimer = null;

  function load() { try { return storage && JSON.parse(storage.getItem(STORE_KEY)); } catch { return null; } }
  function save() { clearTimeout(saveTimer); saveTimer = setTimeout(() => storage && storage.setItem(STORE_KEY, JSON.stringify(state)), 200); }
  function guessLang() { const l = (navigator.language || "en").slice(0, 2); return I18N[l] ? l : "en"; }
  function today() { return new Date().toISOString().slice(0, 10); }
  function touch(j) { j.updated = today(); save(); }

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
  const statusBadge = s => `<span class="badge badge-${s}">${esc(t("status." + s))}</span>`;

  function sortedJur() {
    const order = { study: 0, paused: 1 };
    return [...state.jur].sort((a, b) => (order[a.status] - order[b.status]) || (b.stage - a.stage) || jurTitle(a).localeCompare(jurTitle(b), lang));
  }

  // What colour each country gets on the globe
  function fillFor(feature) {
    const iso = isoOfFeature(feature);
    if (iso && state.active.includes(iso)) return { color: COLORS.active, opacity: 1 };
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
    if (iso && state.active.includes(iso)) line = t("status.active");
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
      <nav class="nav">
        <a href="#/" class="${route.name === "home" ? "on" : ""}">${esc(t("nav.globe"))}</a>
        <a href="#/pipeline" class="${route.name === "pipeline" ? "on" : ""}">${esc(t("nav.pipeline"))}</a>
        <a href="#/directory" class="${route.name === "directory" ? "on" : ""}">${esc(t("nav.directory"))}</a>
        <a href="#/review" class="${route.name === "review" ? "on" : ""}">${esc(t("nav.review"))}${pendingCount() ? ` <span class="pill">${pendingCount()}</span>` : ""}</a>
      </nav>
      <div class="langs" role="group" aria-label="Language">
        ${["en", "pt", "es"].map(l => `<button data-lang="${l}" class="${l === lang ? "on" : ""}">${l.toUpperCase()}</button>`).join("")}
      </div>`;
    document.getElementById("banner").innerHTML = `<span>${esc(t("banner"))}</span><button id="reset" class="link">${esc(t("reset"))}</button>`;
  }

  function currentRoute() {
    const h = location.hash.replace(/^#\/?/, "");
    if (h.startsWith("j/")) return { name: "detail", id: h.slice(2) };
    if (h === "pipeline") return { name: "pipeline" };
    if (h.startsWith("directory")) {
      const q = new URLSearchParams(h.split("?")[1] || "");
      return { name: "directory", tab: q.get("tab") === "paramasonic" ? "paramasonic" : "masonic", country: q.get("c") || "" };
    }
    if (h === "review") return { name: "review" };
    return { name: "home" };
  }

  function render() {
    if (globe) { globe.destroy(); globe = null; }
    renderShell();
    const r = currentRoute();
    const main = document.getElementById("main");
    if (r.name === "pipeline") main.innerHTML = pipelineView();
    else if (r.name === "detail" && byId(r.id)) main.innerHTML = detailView(byId(r.id));
    else if (r.name === "directory") main.innerHTML = directoryView(r);
    else if (r.name === "review") main.innerHTML = reviewView();
    else { main.innerHTML = homeView(); mountGlobe(); }
    main.focus({ preventScroll: true });
  }

  // ---------- home ----------
  function homeView() {
    const nStudy = state.jur.filter(j => j.status === "study").length;
    const nPaused = state.jur.filter(j => j.status === "paused").length;
    const touched = new Set([...state.active, ...state.jur.map(j => j.iso)]);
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
          ${kpi(state.active.length, "kpi.active", "k-active")}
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
        <h2>${esc(t("activeList"))} <small class="muted">(${esc(t("toConfirm"))})</small></h2>
        <div class="chips">${state.active.map(i => `<span class="chip"><i class="sw" style="background:${COLORS.active}"></i>${esc(countryName(i))}</span>`).join("")}</div>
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
    if (it.iso && state.active.includes(it.iso)) return "active";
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
    const active = iso && state.active.includes(iso);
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
        ${j.log.length ? [...j.log].reverse().map(e => `<li><time>${esc(fmtDate(e.date))}</time><span>${esc(e.key ? t(e.key) : e.text)}</span></li>`).join("")
          : `<li class="muted">${esc(t("noEntries"))}</li>`}
      </ul>
    </section>`;
  }

  // ---------- directory ----------
  const TERM_WARNING_DAYS = 45;
  const bodyById = id => state.dir.find(b => b.id === id);
  const isRecognized = b => Object.values(b.recognition || {}).some(r => r.status === "listed");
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

  function bodyCard(b) {
    const ts = termStatus(b);
    const L = b.leader || {}, C = b.contact || {};
    const pend = pendingFor(b).length;
    const recs = Object.entries(b.recognition || {});
    const icon = { listed: "✓", not_listed: "✗", unknown: "?" };
    return `
    <article class="bcard ${b.category === "masonic" ? (isRecognized(b) ? "b-ok" : "b-no") : ""}" id="b-${esc(b.id)}">
      <div class="bhead">
        <div>${exampleChip(b)}<h3>${esc(b.name)}</h3>
          <small class="muted">${esc(t("type." + b.type))} · ${esc(b.territory || t("national"))}</small></div>
      </div>
      ${b.category === "masonic" ? `<div>${safety(b)}</div>
        <div class="recs">${recs.map(([src, r]) => {
          const label = `${icon[r.status] || "?"} ${esc(src)}`;
          const tip = `${esc(t("rec." + r.status))}${r.checked ? " · " + esc(fmtDate(r.checked)) : ""}`;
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
    const inTab = state.dir.filter(b => b.category === r.tab);
    const countries = [...new Set(state.dir.map(b => b.country))].sort((a, b) => countryName(a).localeCompare(countryName(b), lang));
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
        </div>
        <select data-dir-country data-tab="${r.tab}">
          <option value="">${esc(t("allCountries"))}</option>
          ${countries.map(c => `<option value="${c}" ${c === r.country ? "selected" : ""}>${esc(countryName(c))}</option>`).join("")}
        </select>
      </div>
      ${groups.length ? groups.map(c => {
        const j = state.jur.find(x => x.iso === c && !x.sub);
        return `<h2>${esc(countryName(c))} ${j ? `<a class="small" href="#/j/${j.id}">${esc(t("openDetails"))} →</a>` : ""}</h2>
          <div class="bgrid">${shown.filter(b => b.country === c).map(bodyCard).join("")}</div>`;
      }).join("") : `<p class="muted">${esc(t("noBodies"))}</p>`}
    </section>`;
  }

  // ---------- review queue ----------
  function reviewItem(i) {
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
    if (status === "accepted") b.verified = { date: today(), by: "GET" };
    i.status = status;
    i.resolved = today();
    save();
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
    if (el.id === "reset") { if (confirm(t("resetConfirm"))) { state = makeSeedState(); save(); render(); } return; }
    if (el.hasAttribute("data-close-card")) { document.getElementById("card").hidden = true; return; }
    if (el.dataset.focus) { const j = byId(el.dataset.focus); globe && globe.flyTo(j.lon, j.lat); showCard(j); return; }
    const detail = el.closest(".detail");
    if (!detail) return;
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
    if (!detail || !el.dataset.field) return;
    const j = byId(detail.dataset.id);
    const f = el.dataset.field;
    j[f] = f === "stage" ? +el.value : el.value;
    touch(j);
    if (f === "status" || f === "stage") rerenderDetail();
  });

  document.addEventListener("input", ev => {
    const el = ev.target, detail = el.closest(".detail");
    if (!detail) return;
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
    const j = byId(form.closest(".detail").dataset.id);
    j.log.push({ date: today(), text });
    touch(j); rerenderDetail();
  });

  function rerenderDetail() {
    const y = window.scrollY;
    render();
    window.scrollTo(0, y);
  }

  window.addEventListener("hashchange", () => { render(); window.scrollTo(0, 0); });
  render();
})();
