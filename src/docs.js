// Reading feasibility-study documents the team already has (PDF, Word, text) and guessing where
// each part goes on the site. Nothing here saves anything: the import screen shows the guesses and
// a person confirms them. The heavy readers (pdf.js, mammoth) load only when a file is opened.
window.GETDocs = (function () {
  const norm = s => String(s || "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

  // Words that point at each feasibility area (EN, PT, ES), without accents.
  const AREA_WORDS = {
    masonic: ["masonic", "mason", "grand lodge", "grand master", "lodge", "demolay", "eastern star", "oes", "rainbow",
      "maconic", "maconaria", "grande loja", "grao-mestre", "grao mestre", "loja", "masonico", "masoneria", "gran logia",
      "gran maestro", "logia", "recogni", "reconhec", "reconoc", "regular", "permission letter", "carta de permissao"],
    legal: ["legal", "law", "lawyer", "non-profit", "nonprofit", "not-for-profit", "charity", "association", "registration",
      "register", "bank account", "tax", "governed", "self-govern", "statute", "bylaws", "juridic", "lei ", "leis",
      "advogado", "sem fins lucrativos", "associacao", "registro", "conta bancaria", "imposto", "estatuto", "ley ",
      "leyes", "abogado", "sin fines de lucro", "asociacion", "cuenta bancaria", "impuesto", "fundacion", "ong"],
    currency: ["currency", "exchange rate", "ppp", "purchasing power", "dues", "fees", "start-up cost", "startup cost",
      "budget", "p&l", "cost", "usd", "moeda", "cambio", "taxas", "custo", "orcamento", "moneda", "tipo de cambio",
      "cuotas", "costo", "presupuesto"],
    insurance: ["insurance", "liability", "policy", "misconduct", "seguro", "responsabilidade civil", "apolice",
      "responsabilidad civil", "poliza"],
    ypp: ["youth protection", "child protection", "safeguard", "background check", "minor", "privacy", "gdpr",
      "data protection", "protecao a juventude", "protecao da crianca", "protecao infantil", "estatuto da crianca", "eca",
      "antecedentes", "menores", "privacidade", "lgpd", "proteccion de menores", "proteccion infantil", "privacidad",
      "proteccion de datos"],
    language: ["language", "translation", "translate", "interpreter", "idioma", "lingua", "traducao", "traduzir",
      "traduccion", "traducir", "lengua"],
    sourcing: ["sourcing", "supplier", "ritual", "robes", "jewelry", "paraphernalia", "trademark", "shipping", "customs",
      "fornecedor", "rituais", "tunicas", "joias", "paramentos", "marca", "alfandega", "proveedor", "rituales", "tunicas",
      "joyas", "aduana"],
    people: ["people", "pessoas", "personas", "families", "familias", "interested", "interessad", "interesad", "members", "membership", "prospective", "guardian council", "bgc", "bethel guardian", "alumni", "adult",
      "volunteer", "girls", "daughters", "membros", "membras", "conselho guardiao", "voluntari", "meninas", "filhas",
      "miembros", "consejo guardian", "voluntari", "ninas", "hijas", "jovens", "jovenes"]
  };

  // A word must start a word ("recogni" matches "recognized"); short ones ("oes", "ong") must be whole words.
  const wordRe = {};
  const reOf = w => wordRe[w] || (wordRe[w] = new RegExp(`(^|[^a-z])${w.trim().replace(/[.*+?^${}()|[\]\\&]/g, "\\$&")}${w.trim().length <= 4 ? "(?![a-z])" : ""}`, "g"));
  const count = (s, w) => (s.match(reOf(w)) || []).length;

  function guessArea(title, text) {
    const T = norm(title), X = norm(text).slice(0, 4000);
    let best = "", bestScore = 0;
    for (const [area, words] of Object.entries(AREA_WORDS)) {
      let score = 0;
      for (const w of words) {
        if (count(T, w)) score += 5;                            // the heading counts most
        score += Math.min(count(X, w), 4);
      }
      if (score > bestScore) { best = area; bestScore = score; }
    }
    return bestScore >= 3 ? best : "";
  }

  // A rating written in the text ("Rating: green", "Classificação: amarelo", "🟢").
  function guessRating(text) {
    const X = norm(text);
    const m = X.match(/\b(rating|status|classificacao|classificacion|avaliacao|evaluacion|semaforo)\b[^.\n]{0,40}?\b(green|verde|yellow|amarelo|amarillo|red|vermelho|rojo)\b/)
      || X.match(/^\s*(green|verde|yellow|amarelo|amarillo|red|vermelho|rojo)\s*$/m);
    const word = m && (m[2] || m[1]);
    const emoji = /🟢/.test(text) ? "green" : /🟡/.test(text) ? "yellow" : /🔴/.test(text) ? "red" : "";
    if (!word) return emoji;
    if (["green", "verde"].includes(word)) return "green";
    if (["yellow", "amarelo", "amarillo"].includes(word)) return "yellow";
    return "red";
  }

  // Country named in the file name (counts most) or in the text, in English, Portuguese or Spanish.
  let namesCache = null;
  function countryNames(codes) {
    if (namesCache) return namesCache;
    const out = [];
    for (const l of ["en", "pt", "es"]) {
      let dn = null;
      try { dn = new Intl.DisplayNames([l], { type: "region", fallback: "none" }); } catch { continue; }
      for (const c of codes) { const n = dn.of(c); if (n && n.length > 3) out.push([norm(n), c]); }
    }
    namesCache = out.sort((a, b) => b[0].length - a[0].length);
    return namesCache;
  }
  function guessCountry(fileName, text, codes) {
    const score = {};
    const F = " " + norm(fileName).replace(/[_\-.]+/g, " ") + " ", X = " " + norm(text).slice(0, 20000) + " ";
    for (const [name, code] of countryNames(codes)) {
      const re = new RegExp(`[^a-z]${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^a-z]`, "g");
      const inFile = (F.match(re) || []).length, inText = (X.match(re) || []).length;
      if (inFile || inText) score[code] = (score[code] || 0) + inFile * 20 + Math.min(inText, 15);
    }
    const best = Object.entries(score).sort((a, b) => b[1] - a[1])[0];
    return best ? best[0] : "";
  }

  // Blocks [{text, heading}] -> sections [{title, text}].
  function sections(blocks) {
    const out = [];
    let cur = { title: "", text: "" };
    for (const b of blocks) {
      const tx = b.text.replace(/\s+/g, " ").trim();
      if (!tx) continue;
      if (b.heading && tx.length <= 120) {
        if (cur.title || cur.text.trim()) out.push(cur);
        cur = { title: tx, text: "" };
      } else cur.text += (cur.text ? "\n" : "") + tx;
    }
    if (cur.title || cur.text.trim()) out.push(cur);
    // a heading straight after another heading: keep the second as a sub-title of the same section
    const merged = [];
    for (const s of out) {
      const prev = merged[merged.length - 1];
      if (prev && !prev.text.trim()) prev.title = `${prev.title} · ${s.title}`, prev.text = s.text;
      else merged.push(s);
    }
    return merged;
  }

  // Lines that look like headings in plain text: numbered ("2. Legal"), all caps, or short and ending in ':'.
  const looksLikeHeading = line => {
    const l = line.trim();
    if (!l || l.length > 90) return false;
    if (/^(\d+(\.\d+)*[.)]?|[IVX]+\.)\s+\S/.test(l) && l.split(" ").length <= 10) return true;
    if (l.length >= 4 && l === l.toUpperCase() && /[A-ZÀ-Ý]{3}/.test(l)) return true;
    return /:$/.test(l) && l.split(" ").length <= 8;
  };
  const textBlocks = text => text.split(/\r?\n/).map(l => ({ text: l, heading: looksLikeHeading(l) }));

  // ---- readers
  const loaded = {};
  function loadScript(src) {
    return loaded[src] || (loaded[src] = new Promise((ok, fail) => {
      const s = document.createElement("script");
      s.src = src; s.onload = ok; s.onerror = () => fail(new Error("could not load " + src));
      document.head.appendChild(s);
    }));
  }
  const vendor = path => new URL("vendor/" + path, document.baseURI).href;

  async function readPdf(file) {
    const pdfjs = await import(vendor("pdfjs/pdf.min.mjs"));
    pdfjs.GlobalWorkerOptions.workerSrc = vendor("pdfjs/pdf.worker.min.mjs");
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
    const lines = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      let line = null;
      for (const it of content.items) {
        if (!("str" in it)) continue;
        const y = Math.round(it.transform[5]), size = Math.round(Math.abs(it.transform[3]) || it.height || 0);
        const bold = /bold|black|heavy/i.test((content.styles[it.fontName] || {}).fontFamily || "") || /bold/i.test(it.fontName || "");
        if (!line || Math.abs(line.y - y) > 2) {
          if (line) lines.push(line);
          line = { y, size, bold, text: it.str };
        } else { line.text += (it.str.startsWith(" ") || line.text.endsWith(" ") ? "" : " ") + it.str; line.size = Math.max(line.size, size); line.bold = line.bold && bold; }
        if (it.hasEOL) { lines.push(line); line = null; }
      }
      if (line) lines.push(line);
    }
    // body text size = the size that carries the most characters
    const chars = {};
    for (const l of lines) chars[l.size] = (chars[l.size] || 0) + l.text.trim().length;
    const body = +(Object.entries(chars).sort((x, y) => y[1] - x[1])[0] || [10])[0] || 10;
    const blocks = lines.map(l => ({ text: l.text, heading: l.size >= body * 1.15 || (l.bold && l.text.trim().length < 90) || looksLikeHeading(l.text) }));
    return { text: lines.map(l => l.text).join("\n"), blocks };
  }

  async function readDocx(file) {
    await loadScript(vendor("mammoth/mammoth.browser.min.js"));
    const { value } = await window.mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
    const dom = new DOMParser().parseFromString(value, "text/html");
    const blocks = [];
    dom.body.querySelectorAll("br").forEach(br => br.replaceWith("\n"));
    dom.body.querySelectorAll("h1,h2,h3,h4,h5,h6,p,li,tr").forEach(el => {
      if (el.tagName === "P" && el.closest("li,td")) return;
      const text = el.tagName === "TR" ? [...el.children].map(c => c.textContent.trim()).filter(Boolean).join(" | ") : el.textContent;
      const strongText = [...el.querySelectorAll("strong")].map(x => x.textContent).join("").trim();
      const strongOnly = el.tagName === "P" && !!strongText && strongText === el.textContent.trim();
      blocks.push({ text, heading: /^H\d$/.test(el.tagName) || strongOnly || (el.tagName === "P" && looksLikeHeading(text)) });
    });
    return { text: blocks.map(b => b.text).join("\n"), blocks };
  }

  async function read(file) {
    const name = file.name.toLowerCase();
    if (name.endsWith(".pdf") || file.type === "application/pdf") return readPdf(file);
    if (name.endsWith(".docx")) return readDocx(file);
    if (name.endsWith(".txt") || name.endsWith(".md") || (file.type || "").startsWith("text/")) {
      const text = await file.text();
      return { text, blocks: textBlocks(text) };
    }
    throw new Error("unsupported");
  }

  // ---- the team's own form: "Country Feasibility Study", Sections 1–10, scores from 1 to 5
  const TEMPLATE_TARGET = { 1: "profile", 2: "masonic", 3: "legal", 4: "ypp", 5: "currency", 6: "people", 7: "overall", 8: "overall", 9: "overall", 10: "profile" };
  const RECS = [["research", /further research/i], ["stop", /do not proceed|discontinue/i], ["delay", /delay/i], ["proceed", /proceed/i]];
  const checked = l => /^\s*(x|☒|✔|✓|■|\[x\])\s+\S/i.test(l);
  const score5 = n => n >= 4 ? "green" : n === 3 ? "yellow" : "red";

  function fromTemplate(text) {
    const lines = text.split(/\r?\n/).map(l => l.replace(/\s+/g, " ").trim()).filter(Boolean);
    const isSec = n => lines.some(l => new RegExp(`^section\\s+${n}\\s*[—–-]`, "i").test(l));
    if (!isSec(2) || !isSec(4)) return null;
    const sections = [];
    let cur = { title: "", text: "", area: "skip" };
    const push = () => { if (cur.title || cur.text.trim()) sections.push(cur); };
    const lang = [];
    for (const l of lines) {
      const m = l.match(/^section\s+(\d+)\s*[—–-]\s*(.*)$/i);
      if (m) { push(); cur = { title: l, text: "", area: TEMPLATE_TARGET[+m[1]] || "note", num: +m[1] }; continue; }
      if (/^key contact information/i.test(l)) { push(); cur = { title: l, text: "", area: "profile" }; continue; }
      if (/^completed by\b/i.test(l)) { push(); cur = { title: l, text: "", area: "note" }; continue; }
      if (/^_+$/.test(l) || /^\(1\s*[–-]/.test(l) || /:\s*_{3,}\s*$/.test(l)) continue;   // blanks and scale legends
      if (/^\s*☐/.test(l)) continue;                                                          // boxes not ticked
      if (cur.num === 1 && /language/i.test(l)) lang.push(l);
      cur.text += (cur.text ? "\n" : "") + l;
    }
    push();
    if (lang.length) sections.push({ title: "Section 1 — Language(s)", text: lang.join("\n"), area: "language" });
    const rates = {}, overall = { score: "", rec: "" };
    for (const sec of sections) {
      const m = sec.text.match(/(?:level|rating)[^:\n]*:\s*([1-5])\b/i);
      if (m && sec.area !== "overall" && sec.area !== "profile") rates[sec.area] = score5(+m[1]);
      const o = sec.text.match(/overall feasibility rating[^:\n]*:\s*([1-5])\b/i);
      if (o) overall.score = o[1];
      if (sec.num === 9) {
        const pick = sec.text.split("\n").find(checked);
        const r = pick && RECS.find(([, re]) => re.test(pick));
        if (r) overall.rec = r[0];
      }
    }
    return { sections, rates, overall };
  }

  // A section of the team's form, split into answers and observations:
  //   "Is there a recognized Grand Lodge in the country? Yes" -> { q, a: "yes", kind: "yesno" }
  //   "Level of Masonic Support: 3"                          -> { q, a: "3", kind: "scale" }
  //   "Currency used in the country: Colombian Peso (COP)"   -> { q, a: "Colombian Peso (COP)", kind: "text" }
  //   "X Nonprofit registration ..." under "Licenses ...:"    -> { q: "Licenses ...", a: "Nonprofit ...", kind: "check" }
  //   "Comments: ..." and free lines                         -> notes
  const YESNO = { yes: "yes", sim: "yes", "sí": "yes", si: "yes", no: "no", "não": "no", nao: "no",
                  unknown: "unknown", desconhecido: "unknown", desconocido: "unknown", "n/a": "unknown" };
  const COMMENT_RE = /^(comments?|coment[aá]rios?|observa[cç](?:õ|o)es|observaciones|notes?|notas?)$/i;
  const SCALE_Q = /level|rating|capacity|n[ií]vel|avalia|calificaci|score/i;
  // "Describe ...:" / "List ...:" open a free answer: the lines under it are observations, not questions.
  const LIST_Q = /^(if yes, )?(describe|list|explain|descreva|liste|explique|describa|enumere)\b/i;
  // Only what follows "Comments:" is an observation. A "Describe …:" / "List …:" question keeps the lines under it
  // as its (long) answer; any other free text with no question above it is an observation too.
  function parseAnswers(text, skip) {
    const answers = [], notes = [];
    let header = null, cur = null, inComments = false;
    const reset = () => { header = null; cur = null; inComments = false; };
    const addTo = (x, l) => { x.a = x.a ? `${x.a}\n${l}` : l; if (!answers.includes(x)) answers.push(x); };
    for (const raw of text.split("\n")) {
      const l = raw.trim();
      if (!l || (skip && skip.test(l))) continue;
      if (/^section\s+\d+\s*[—–-]/i.test(l)) { reset(); continue; }
      if (/^\(\s*1\s*[–-]/.test(l) || /_{3,}/.test(l) || /^\s*☐/.test(l)) continue;
      let m = l.match(/^(.*?[?:])\s*(yes|no|unknown|sim|n[ãa]o|s[ií]|desconhecido|desconocido|n\/a)\.?\s*$/i)
           || l.match(/^(.*\?.*?)\s+(yes|no|unknown|sim|n[ãa]o|s[ií]|desconhecido|desconocido)\.?\s*$/i);   // "…? (e.g. …) Yes"
      if (m && m[1].length > 3) {
        const q = m[1].replace(/:$/, "").trim(), v = YESNO[m[2].toLowerCase()] || "unknown";
        answers.push(SCALE_Q.test(q) ? { q, a: "", kind: "scale" } : { q, a: v, kind: "yesno" });
        reset(); continue;
      }
      m = l.match(/^(.{3,120}?):\s*([1-5])\s*$/);
      if (m && SCALE_Q.test(m[1])) { answers.push({ q: m[1].trim(), a: m[2], kind: "scale" }); reset(); continue; }
      m = l.match(/^(?:x|☒|✓|✔|\[x\])\s+(.+)$/i);
      if (m && !inComments) { answers.push({ q: header || "", a: m[1].trim(), kind: "check" }); cur = null; continue; }
      if (inComments) { notes.push(l); continue; }
      m = l.match(/^([^:]{2,90}):\s*(.*)$/);
      // Inside a "Describe …" answer, a line "X: y" belongs to the answer unless it is clearly the next
      // question of the form: "Comments:", a short heading, or a short label with a short value.
      const breaks = m && (COMMENT_RE.test(m[1].trim()) || (m[1].trim().length <= 50 && (!m[2].trim() || (m[2].trim().length <= 40 && !/\.$/.test(m[2].trim())))));
      if (m && !/^https?$/i.test(m[1]) && (!(cur && cur.listing) || breaks)) {
        const label = m[1].trim(), value = m[2].trim();
        if (COMMENT_RE.test(label)) { reset(); inComments = true; if (value) notes.push(value); continue; }
        if (!value) { header = label; cur = { q: label, a: "", kind: "long", listing: LIST_Q.test(label) }; continue; }
        if (value.length > 160 || LIST_Q.test(label)) { cur = { q: label, a: value, kind: "long", listing: LIST_Q.test(label) }; answers.push(cur); header = null; continue; }
        answers.push({ q: label, a: value, kind: "text" }); header = null; cur = null; continue;
      }
      if (cur) { addTo(cur, l); continue; }
      notes.push(l);
    }
    answers.forEach(x => { delete x.listing; });
    return { answers: answers.filter(x => x.kind !== "long" || x.a), notes: notes.join("\n").trim() };
  }

  return { read, sections, fromTemplate, parseAnswers, guessArea, guessRating, guessCountry, textBlocks, norm };
})();
