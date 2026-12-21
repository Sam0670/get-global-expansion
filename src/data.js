// Sample data for the prototype, taken from GE_Next_steps.xlsx.
// Checkpoint codes, one letter per checkpoint (15 in total, same order as the spreadsheet):
//   d = complete, p = in progress, t = not started, u = unknown ("?" in the sheet), n = "No"
window.STAGE_OF_CHECKPOINT = [0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4];
window.FEASIBILITY_AREAS = ["masonic", "legal", "currency", "insurance", "ypp", "language", "sourcing", "people"];

// Countries where JDI already exists (ISO 3166 alpha-2). TO CONFIRM with the team.
// Countries with JDI, used until the robot maps JDI's own site (Bethel Locator: AU, BR, CA, PH, US).
window.SEED_ACTIVE = ["US", "CA", "AU", "BR", "PH"];

window.SEED_JURISDICTIONS = [
  { id: "colombia", iso: "CO", status: "study", stage: 1, cps: "ddptttdtttttttt", lat: 4.6, lon: -74.1 },
  { id: "germany", iso: "DE", status: "study", stage: 3, cps: "dddtddddpptpttt", lat: 51.2, lon: 10.4,
    deputy: "Michael \"Spike\" Porter",
    feas: { masonic: { r: "green" }, legal: { r: "yellow" }, ypp: { r: "yellow" }, people: { r: "yellow" } } },
  { id: "luxembourg", iso: "LU", status: "study", stage: 0, cps: "duutttttttttttt", lat: 49.8, lon: 6.1 },
  { id: "ecuador", iso: "EC", status: "study", stage: 0, cps: "duutttttttttttt", lat: -1.6, lon: -78.3 },
  { id: "baja", iso: "MX", sub: { en: "Baja California", pt: "Baja California", es: "Baja California" }, status: "study", stage: 3, cps: "dddtddddttttttt", lat: 30.8, lon: -115.3,
    deputy: "Bud Riebel (needs to be replaced)" },
  { id: "nsw", iso: "AU", sub: { en: "New South Wales", pt: "Nova Gales do Sul", es: "Nueva Gales del Sur" }, status: "study", stage: 2, cps: "dddtddttttttttt", lat: -32.2, lon: 147.0 },
  { id: "scotland", iso: "GB", sub: { en: "Scotland", pt: "Escócia", es: "Escocia" }, status: "paused", stage: 0, cps: "nnttttttttttttt", lat: 56.8, lon: -4.2,
    paused: "Interest from OES back in 2017(?); no BOT approval for Stage 1." },
  { id: "netherlands", iso: "NL", status: "study", stage: 0, cps: "dnttttttttttttt", lat: 52.2, lon: 5.4 },
  { id: "bolivia", iso: "BO", status: "study", stage: 0, cps: "unttttttttttttt", lat: -16.4, lon: -64.5 },
  { id: "bulgaria", iso: "BG", status: "study", stage: 0, cps: "unttttttttttttt", lat: 42.7, lon: 25.3 },
  { id: "greece", iso: "GR", status: "study", stage: 1, cps: "ddpttddtttttttt", lat: 39.2, lon: 22.0 }
];

window.makeSeedState = function () {
  const today = "2026-12-20";
  return {
    active: [...SEED_ACTIVE],
    jur: SEED_JURISDICTIONS.map(j => ({
      id: j.id, iso: j.iso, sub: j.sub || null, status: j.status, stage: j.stage,
      lat: j.lat, lon: j.lon,
      deputy: j.deputy || "", paused: j.paused || "",
      cps: j.cps.split(""),
      feas: Object.fromEntries(FEASIBILITY_AREAS.map(a => [a, { r: (j.feas && j.feas[a] && j.feas[a].r) || "none", notes: "" }])),
      log: [{ date: today, key: "importedLog" }],
      updated: today
    })),
    // Directory and review queue come from data/*.json (bundled by build.py)
    dir: JSON.parse(JSON.stringify(DIRECTORY_DATA.bodies)),
    queue: [...JSON.parse(JSON.stringify(REVIEW_DATA.items)),
      ...((window.CANDIDATES || {}).candidates || []).map(c => ({ id: c.id, created: c.created, body_id: null, kind: "new_body",
        field: null, current: null, proposed: null, evidence_url: c.evidence_url, evidence_quote: c.evidence_quote,
        source: c.source || "research", status: "pending", payload: c.body }))],
    sources: seedSources(),
    entries: JSON.parse(JSON.stringify((window.RECOGNITION_ENTRIES || {}).entries || []))
  };
};

// Recognition lists (data/recognition_sources.json). countries: [] means every country.
window.seedSources = function () {
  return ((window.RECOGNITION_DATA || {}).sources || []).map(r => ({
    id: r.id, name: r.name, url: r.url || "", site: r.site || "", category: r.category || "masonic", org: r.org || "",
    countries: [...(r.countries || [])], notes: r.notes || "",
    found_url: r.found_url || "", checked: r.checked || null, entry_count: r.entry_count || 0, map_status: r.map_status || ""
  }));
};
