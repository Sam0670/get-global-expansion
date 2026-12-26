// GET assistant: answers team questions with web search and sources.
// Deploy: Supabase dashboard → Edge Functions → "Deploy a new function" named "ask", paste this file.
// Secret (Edge Functions → Secrets), one of:
//   GEMINI_API_KEY    – free key from aistudio.google.com (Gemini with Google Search). Optional: GEMINI_MODEL.
//   ANTHROPIC_API_KEY – paid key from platform.claude.com (Claude with web search). Optional: CLAUDE_MODEL, CLAUDE_EFFORT.
// When both are set, Gemini is used.
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const LANG: Record<string, string> = { en: "English", pt: "Brazilian Portuguese", es: "Spanish" };

const SYSTEM = `You are the research assistant of the Global Expansion Team (GET) of Job's Daughters International (JDI),
a Masonic-sponsored youth organization for girls. The team studies countries before opening Bethels:
Masonic support and recognition (treaties of mutual recognition between Grand Lodges), para-Masonic youth
groups (DeMolay, Rainbow, others), legal and nonprofit rules, youth protection, finances, language and people.

How to answer:
- Search the web when the question needs facts. Prefer official sources (Grand Lodge and organization sites,
  government sites) and say which source each fact comes from.
- Never invent names of people, lodges or organizations. If you could not confirm something, say so plainly
  and say what the team could check, and with whom.
- Facts about who leads a body (Grand Master, national representative) change often: give the year of the source.
- The site data in the message comes from the team's own database. It may be incomplete; when the web disagrees,
  point out the difference instead of choosing silently.
- Be concise: a short answer first, then details if useful. Plain text, short paragraphs or simple lists.`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method" }, 405);

  const geminiKey = Deno.env.get("GEMINI_API_KEY");
  const claudeKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!geminiKey && !claudeKey) return json({ error: "not_configured" }, 503);

  // Only signed-in team members may ask: each question costs money.
  const auth = req.headers.get("Authorization") ?? "";
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: auth } },
  });
  const { data: role, error: roleErr } = await sb.rpc("my_role");
  if (roleErr || !role) return json({ error: "forbidden" }, 403);

  let body: { question?: string; history?: { q: string; a: string }[]; context?: string; lang?: string };
  try { body = await req.json(); } catch { return json({ error: "bad_request" }, 400); }
  const question = String(body.question ?? "").trim().slice(0, 2000);
  if (!question) return json({ error: "bad_request" }, 400);
  const history = (Array.isArray(body.history) ? body.history : []).slice(-6);
  const context = String(body.context ?? "").slice(0, 12000);
  const lang = LANG[body.lang ?? ""] ?? "the language of the question";

  // One user message carries the site data, the earlier exchanges and the question.
  const parts = [];
  if (context) parts.push(`<site_data>\n${context}\n</site_data>`);
  if (history.length) {
    parts.push("<earlier_conversation>\n" + history.map((h) =>
      `Q: ${String(h.q).slice(0, 2000)}\nA: ${String(h.a).slice(0, 4000)}`).join("\n\n") + "\n</earlier_conversation>");
  }
  parts.push(`Answer in ${lang}.\n\nQuestion: ${question}`);

  const prompt = parts.join("\n\n");
  try {
    return json(geminiKey ? await askGemini(geminiKey, prompt) : await askClaude(claudeKey!, prompt));
  } catch (e) {
    const code = e instanceof AskError ? e.code : "failed";
    console.error("ask failed", code, e instanceof Error ? e.message : e);
    const status = { bad_key: 502, busy: 429, limit: 429, no_credit: 402, refusal: 200 }[code as string] ?? 502;
    return json({ error: code }, status);
  }
});

class AskError extends Error { constructor(public code: string, msg = code) { super(msg); } }

// ---------- Gemini (free tier) with Google Search grounding ----------
async function askGemini(key: string, prompt: string) {
  const models = [Deno.env.get("GEMINI_MODEL") || "gemini-flash-latest", "gemini-2.5-flash"];
  let last = "";
  for (const model of [...new Set(models)]) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        tools: [{ googleSearch: {} }],
      }),
    });
    const data = await r.json().catch(() => ({}));
    if (r.ok) {
      const cand = (data.candidates ?? [])[0];
      if (!cand) throw new AskError("refusal", JSON.stringify(data.promptFeedback ?? {}));
      const text = (cand.content?.parts ?? []).map((p: { text?: string }) => p.text ?? "").join("").trim();
      if (!text) throw new AskError("refusal", cand.finishReason ?? "empty");
      const sources = new Map<string, string>();
      for (const c of cand.groundingMetadata?.groundingChunks ?? []) {
        if (c.web?.uri && !sources.has(c.web.uri)) sources.set(c.web.uri, c.web.title || c.web.uri);
      }
      return { answer: text, sources: [...sources].map(([url, title]) => ({ url, title })), model };
    }
    last = `${r.status} ${JSON.stringify(data.error ?? data).slice(0, 300)}`;
    if (r.status === 404) continue;                                   // model not offered: try the next one
    if (r.status === 429) throw new AskError("limit", last);          // free daily/minute limit reached
    if (r.status === 400 && /API_KEY_INVALID|API key not valid/i.test(last)) throw new AskError("bad_key", last);
    if (r.status === 401 || r.status === 403) throw new AskError("bad_key", last);
    throw new AskError("failed", last);
  }
  throw new AskError("failed", last);
}

// ---------- Claude (paid) with web search ----------
async function askClaude(key: string, prompt: string) {
  const client = new Anthropic({ apiKey: key });
  const params: Record<string, unknown> = {
    model: Deno.env.get("CLAUDE_MODEL") || "claude-opus-5-6",
    max_tokens: 16000,
    system: SYSTEM,
    output_config: { effort: Deno.env.get("CLAUDE_EFFORT") || "medium" },
    tools: [{ type: "web_search_20260318", name: "web_search", max_uses: 5 }],
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    messages: [{ role: "user", content: prompt }],
  };

  try {
    // deno-lint-ignore no-explicit-any
    const messages: any[] = params.messages as any[];
    // deno-lint-ignore no-explicit-any
    let res: any;
    for (let i = 0; i < 4; i++) {
      // deno-lint-ignore no-explicit-any
      res = await client.beta.messages.create({ ...params, messages } as any);
      if (res.stop_reason !== "pause_turn") break;
      messages.push({ role: "assistant", content: res.content });   // resume the server-side search loop
    }
    if (res.stop_reason === "refusal") throw new AskError("refusal");

    let text = "";
    const sources = new Map<string, string>();
    for (const b of res.content) {
      if (b.type !== "text") continue;
      text += b.text;
      for (const c of b.citations ?? []) {
        if (c.type === "web_search_result_location" && c.url && !sources.has(c.url)) sources.set(c.url, c.title || c.url);
      }
    }
    return { answer: text.trim(), sources: [...sources].map(([url, title]) => ({ url, title })), model: res.model };
  } catch (e) {
    if (e instanceof AskError) throw e;
    const status = e instanceof Anthropic.APIError ? e.status ?? 500 : 500;
    const msg = e instanceof Error ? e.message : String(e);
    if (status === 401) throw new AskError("bad_key", msg);
    if (status === 429) throw new AskError("busy", msg);
    if (status === 400 && /credit|billing/i.test(msg)) throw new AskError("no_credit", msg);
    throw new AskError("failed", msg);
  }
}
