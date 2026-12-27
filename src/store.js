// Where the data lives.
//  * cloud: Supabase (shared by the whole team, with sign-in). Used when src/config.js is filled in.
//  * local: this browser only (demo mode). Used when src/config.js is empty.
window.createStore = function () {
  const cfg = window.GET_CONFIG || {};
  const cloud = Boolean(cfg.supabaseUrl && cfg.supabaseAnonKey && window.supabase);
  const LOCAL_KEY = "get-prototype-v3";
  let onError = () => {};

  // ---------- local (demo) mode ----------
  if (!cloud) {
    const storage = (() => { try { localStorage.setItem("_t", "1"); localStorage.removeItem("_t"); return localStorage; } catch { return null; } })();
    let timer = null, state = null;
    const saveAll = () => { clearTimeout(timer); timer = setTimeout(() => storage && storage.setItem(LOCAL_KEY, JSON.stringify(state)), 200); };
    return {
      mode: "local",
      onError(cb) { onError = cb; },
      async init() { return { user: null, role: "admin" }; },
      async load() {
        try { state = storage && JSON.parse(storage.getItem(LOCAL_KEY)); } catch { state = null; }
        state = state || makeSeedState();
        if (!state.sources) state.sources = seedSources(); // saved before sources existed
        if (!state.entries) state.entries = JSON.parse(JSON.stringify((window.RECOGNITION_ENTRIES || {}).entries || []));
        state.jur.forEach(j => { if (j.assignee === undefined) j.assignee = ""; });
        state.prestudies = JSON.parse(JSON.stringify((window.PRESTUDIES || {}).prestudies || []));
        state.members = [];
        return state;
      },
      reset() { state = makeSeedState(); saveAll(); return state; },
      saveJur: saveAll, addLog: saveAll, saveBody: saveAll, saveItem: saveAll,
      saveSource: async () => saveAll(), removeSource: async () => saveAll(),
      removeBody: saveAll,
      createJur: async () => saveAll(), removeJur: async () => saveAll(),
      // Demo mode keeps no files: only the extracted text is used.
      uploadDoc: async () => null, listDocs: async () => [], docUrl: async () => null,
      pending: () => false,
      ask: async () => ({ error: "not_configured" }),
      setPassword: async () => null
    };
  }

  // ---------- cloud mode (Supabase) ----------
  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: { flowType: "pkce", persistSession: true, detectSessionInUrl: true }
  });
  let me = null;
  let inFlight = 0;
  const timers = {};

  async function run(promise, what) {
    inFlight++;
    try {
      const { data, error } = await promise;
      if (error) throw error;
      return data;
    } catch (e) {
      onError(what, e);
      throw e;
    } finally { inFlight--; }
  }

  // The database returns at most 1000 rows per request: read long tables page by page.
  async function allRows(query) {
    let rows = [];
    for (let from = 0; ; from += 1000) {
      const page = await run(query().range(from, from + 999), "load");
      rows = rows.concat(page);
      if (page.length < 1000) return rows;
    }
  }

  const jurRow = j => ({
    id: j.id, iso: j.iso, sub: j.sub, status: j.status, stage: j.stage, lat: j.lat, lon: j.lon,
    deputy: j.deputy || "", paused: j.paused || "", cps: j.cps, feas: j.feas,
    ...(hasAssignee ? { assignee: j.assignee || "" } : {}), updated: j.updated, updated_by: me
  });
  let hasAssignee = true;   // false until the database has the 2026-12 columns (supabase/schema.sql)
  const BODY_FIELDS = ["id", "example", "country", "category", "type", "name", "aliases", "territory", "website",
    "watch_url", "leader", "contact", "recognition", "verified"];
  const ITEM_FIELDS = ["id", "example", "created", "body_id", "kind", "field", "current", "proposed",
    "evidence_url", "evidence_quote", "source", "status", "resolved", "resolved_by", "payload"];
  const SOURCE_FIELDS = ["id", "name", "url", "site", "category", "org", "countries", "notes"];
  const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]));

  return {
    mode: "cloud",
    client: sb,
    onError(cb) { onError = cb; },

    async init() {
      // Coming back from the e-mail link, the client exchanges ?code=… for a session by itself
      // (getSession waits for that); then the code is removed from the address bar.
      const { data } = await sb.auth.getSession();
      const url = new URL(location.href);
      if (url.searchParams.has("code")) {
        url.searchParams.delete("code");
        history.replaceState(null, "", url.pathname + url.search + url.hash);
      }
      const user = data.session && data.session.user;
      if (!user) return { user: null, role: null };
      me = (user.email || "").toLowerCase();
      const { data: role } = await sb.rpc("my_role");
      // Signed in through the e-mail link (first access or forgotten password): ask for a new password.
      let viaLink = false;
      try {
        const claims = JSON.parse(atob(data.session.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
        viaLink = (claims.amr || []).some(m => m.method === "otp" || m.method === "magiclink");
      } catch {}
      const hasPassword = !viaLink && !!(user.user_metadata && user.user_metadata.has_password);
      return { user: { email: me, hasPassword }, role: role || null };
    },

    async signIn(email) {
      const redirect = location.origin + location.pathname;
      const { error } = await sb.auth.signInWithOtp({ email: email.trim().toLowerCase(), options: { emailRedirectTo: redirect } });
      return error;
    },
    async signInPassword(email, password) {
      const { error } = await sb.auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
      if (!error) await sb.auth.updateUser({ data: { has_password: true } });
      return error;
    },
    async setPassword(password) {
      const { error } = await sb.auth.updateUser({ password, data: { has_password: true } });
      return error;
    },
    async signOut() { await sb.auth.signOut(); },

    async load() {
      const [active, jur, log, dir, queue, sources, entries, prestudies, members] = await Promise.all([
        run(sb.from("active_countries").select("iso"), "load"),
        run(sb.from("jurisdictions").select("*"), "load"),
        run(sb.from("activity_log").select("jurisdiction_id,date,text,key,author,created_at").order("created_at"), "load"),
        run(sb.from("bodies").select("*"), "load"),
        run(sb.from("review_items").select("*").order("created"), "load"),
        run(sb.from("recognition_sources").select("*").order("id"), "load"),
        allRows(() => sb.from("recognition_entries").select("source_id,country,name,first_seen").order("source_id").order("country").order("name")),
        // tables added later: an older database without them still loads
        sb.from("prestudies").select("*").then(r => r.data || []),
        sb.from("members").select("email,name,role").order("email").then(r => r.data || [])
      ]);
      hasAssignee = !jur.length || "assignee" in jur[0];
      return {
        active: active.map(r => r.iso),
        jur: jur.map(r => ({ ...r, log: log.filter(l => l.jurisdiction_id === r.id).map(l => ({ date: l.date, text: l.text, key: l.key, author: l.author })) })),
        dir, queue,
        sources: sources.map(r => ({ ...r, countries: r.countries || [], notes: r.notes || "", url: r.url || "", site: r.site || "" })),
        entries, prestudies, members
      };
    },

    // First run: copy the sample data (spreadsheet + data/*.json) into the empty database.
    async importSeed(seed) {
      await run(sb.from("active_countries").upsert(seed.active.map(iso => ({ iso }))), "import");
      await run(sb.from("jurisdictions").upsert(seed.jur.map(jurRow)), "import");
      const logs = seed.jur.flatMap(j => j.log.map(l => ({ jurisdiction_id: j.id, date: l.date, text: l.text || null, key: l.key || null })));
      if (logs.length) await run(sb.from("activity_log").insert(logs), "import");
      await run(sb.from("bodies").upsert(seed.dir.map(b => pick(b, BODY_FIELDS))), "import");
      await run(sb.from("recognition_sources").upsert(seed.sources.map(r => pick(r, SOURCE_FIELDS))), "import");
      await run(sb.from("review_items").upsert(seed.queue.map(i => pick(i, ITEM_FIELDS))), "import");
    },

    // Typing in a text box saves at most once per 0.7 s per jurisdiction.
    saveJur(j) {
      clearTimeout(timers[j.id]);
      inFlight++;
      timers[j.id] = setTimeout(() => {
        inFlight--;
        // update, not upsert: the person responsible may change the row but not create one
        const { id, ...row } = jurRow(j);
        run(sb.from("jurisdictions").update(row).eq("id", id).select("id"), "save")
          .then(rows => { if (!rows.length) onError("save", new Error("no permission for this country")); })
          .catch(() => {});
      }, 700);
    },
    addLog(j, entry) {
      return run(sb.from("activity_log").insert({ jurisdiction_id: j.id, date: entry.date, text: entry.text }), "save").catch(() => {});
    },
    // Admins only (the database refuses anyone else).
    createJur(j) { return run(sb.from("jurisdictions").insert(jurRow(j)), "save"); },
    removeJur(id) { return run(sb.from("jurisdictions").delete().eq("id", id), "save"); },
    // Original study files: private bucket "documents", one folder per jurisdiction.
    async uploadDoc(jid, file) {
      const safe = file.name.normalize("NFD").replace(/[^\w.-]+/g, "_").slice(-80);
      const path = `${jid}/${new Date().toISOString().slice(0, 10)}_${Math.random().toString(36).slice(2, 6)}_${safe}`;
      await run(sb.storage.from("documents").upload(path, file, { contentType: file.type || undefined }), "save");
      return path;
    },
    async listDocs(jid) {
      const { data } = await sb.storage.from("documents").list(jid, { sortBy: { column: "name", order: "desc" } });
      return (data || []).filter(f => f.name && !f.name.startsWith(".")).map(f => ({ name: f.name, path: `${jid}/${f.name}` }));
    },
    async docUrl(path) {
      const { data } = await sb.storage.from("documents").createSignedUrl(path, 600);
      return data && data.signedUrl;
    },
    saveBody(b) { return run(sb.from("bodies").upsert(pick(b, BODY_FIELDS)), "save").catch(() => {}); },
    removeBody(id) { return run(sb.from("bodies").delete().eq("id", id), "save").catch(() => {}); },
    saveItem(i) {
      return run(sb.from("review_items").update({ status: i.status, resolved: i.resolved, resolved_by: me, body_id: i.body_id || null }).eq("id", i.id), "save").catch(() => {});
    },
    saveSource(s) { return run(sb.from("recognition_sources").upsert(pick(s, SOURCE_FIELDS)), "save"); },
    removeSource(id) { return run(sb.from("recognition_sources").delete().eq("id", id), "save"); },
    pending: () => inFlight > 0,
    // The assistant runs as the Supabase Edge Function "ask" (supabase/functions/ask).
    async ask(payload) {
      const { data, error } = await sb.functions.invoke("ask", { body: payload });
      if (!error) return data;
      let code = "failed";
      try { const j = await error.context.json(); code = j.error || code; } catch (_) {
        if (/Failed to send|NetworkError|not found|404/i.test(String(error.message))) code = "not_deployed";
      }
      if (error.context && error.context.status === 404) code = "not_deployed";
      return { error: code };
    },
    me: () => me,

    // Team (admins only; the database refuses anyone else)
    listMembers() { return run(sb.from("members").select("*").order("email"), "load"); },
    saveMember(m) { return run(sb.from("members").upsert({ email: m.email.trim().toLowerCase(), role: m.role, name: m.name || "" }), "save"); },
    removeMember(email) { return run(sb.from("members").delete().eq("email", email), "save"); }
  };
};
