# GET · Global Expansion Team site (prototype)

Trilingual (EN / PT / ES) tracker for the Global Expansion Team: rotating globe, pipeline by stage,
one page per country or jurisdiction, and a directory of recognized Masonic and para-Masonic bodies
kept up to date by a weekly robot.

## Open it

**Live site:** https://sam0670.github.io/get-global-expansion/

`dist/get-prototype.html` is the whole site in one file: it also works when opened straight from disk.

Until the database is set up, the site runs in **demo mode**: changes are saved only in your browser. In this prototype,
changes are saved only in that browser.

## Layout

| Path | What it is |
|---|---|
| `index.html`, `src/` | The site (plain HTML/CSS/JS, no build tools needed) |
| `src/i18n.js`, `src/i18n-directory.js` | All interface text in English, Portuguese and Spanish |
| `src/data.js` | Jurisdictions imported from `GE_Next_steps.xlsx` (starting data) |
| `src/config.js` | Address and public key of the shared database. Empty = demo mode |
| `src/store.js` | Reads and saves data: Supabase when configured, else this browser only |
| `supabase/schema.sql` | Database tables and access rules |
| `data/directory.json` | Masonic / para-Masonic bodies per country (**entries with `example: true` are fictional**) |
| `data/recognition_sources.json` | Recognition sources: each one's official site (or list address) and the countries it counts for |
| `data/recognition_entries.json` | Written by the robot: every body found on each list, with its country |
| `data/review_queue.json` | Suggestions written by the robot, waiting for a person |
| `robot/` | The weekly robot (Python) and its tests |
| `.github/workflows/robot.yml` | Runs the robot every Monday on GitHub Actions |
| `build.py` | Rebuilds `dist/get-prototype.html` (`python build.py`) |

## Studies: who edits, pre-studies, documents, PDF

- **Person responsible.** An admin names one team member per country (on the country page, or when adding a
  country on the Pipeline page). Only the admins and that person can change the country; the rest of the team reads it.
- **Pre-study.** A country can start as a pre-study. `data/prestudies.json` holds drafts per feasibility area,
  each with its sources, compiled from public information; the robot copies them to the database. On the country
  page each area shows the draft, what the site already knows (official languages and currency from CLDR, the
  Grand Lodges on the recognition lists), and links found by the robot's web search. The person responsible
  copies what holds into the notes and completes it.
- **Importing existing studies.** *Pipeline → Import study documents* (or *Import document* on a country) reads
  PDF, Word (.docx) or text files in the browser (`src/docs.js`, with pdf.js and mammoth from `vendor/`),
  splits them by headings, guesses the area of each part and any rating written in it. Nothing is saved until a
  person checks the guesses and clicks *Import*. The original file is kept in the private storage bucket `documents`.
- **PDF.** *PDF* on a country, or *All studies (PDF)* on the Pipeline page, opens a print layout with the GET logo
  (`src/logo.js`); the browser's *Save as PDF* makes the file, to keep in Drive or send to someone outside the
  site. *Data backup (JSON)* downloads everything the team can read.

## The robot

It **never changes the directory by itself**. Every week it adds suggestions to the review queue:

- a leader's term has ended or ends within 45 days;
- an official page changed, or failed to load 3 weeks in a row;
- each recognition source: it finds the list on the source's official site, reads every Masonic body
  on it and works out its country (`robot/recognition.py`, no AI), so the site shows, per country,
  the recognized bodies; and a body of the directory that left or joined a list becomes a suggestion;
- with an Anthropic API key (repository secret `ANTHROPIC_API_KEY`): who the leader is now and the
  official contact, read from the changed page, with the sentence quoted as evidence.
- bodies found by research (`data/candidates.json`) enter the queue once;
- optional web search (secret `BRAVE_API_KEY` or `TAVILY_API_KEY`): for each place under study it
  searches "Grand Lodge", "DeMolay" and "Rainbow Girls" plus the place, and each new link becomes a
  "web lead" in the review queue (`robot/websearch.py`; at most 25 places, about 75 searches, a week).

Run it by hand:

```bash
pip install -r robot/requirements.txt pytest
python -m pytest -q robot/tests
python robot/robot.py --data data --no-ai
```

## The assistant (chat)

The "Ask" button opens a chat on every page. Questions go to the Supabase Edge Function `ask`
(`supabase/functions/ask/index.ts`), which asks Gemini (free key) or Claude (paid key) with web search and returns the answer with its sources.
On a country page, the site sends what it knows about that country along with the question.
Only signed-in team members can use it; conversations stay in each person's browser.

The assistant also writes pre-study drafts ("Automatic draft" on a country page): one draft per feasibility area,
with sources, shown apart from the notes until the person responsible uses or discards it.
Answers in the chat can be saved into a study area ("Save to study").

Set it up once (admin):
1. Supabase → Edge Functions → Deploy a new function → via Editor. Name it `ask`, paste `supabase/functions/ask/index.ts`, deploy.
2. Supabase → Edge Functions → Secrets, add one key:
   - `GEMINI_API_KEY`: free key from aistudio.google.com (daily limits; on the free tier Google may use what is sent
     to improve its products). Optional: `GEMINI_MODEL` (default `gemini-flash-latest`).
   - or `ANTHROPIC_API_KEY`: paid key from platform.claude.com. Optional: `CLAUDE_MODEL` (default `claude-opus-5-6`), `CLAUDE_EFFORT`.

## Set up the database (once)

The shared database is a free [Supabase](https://supabase.com) project. Team members sign in with a
link sent to their e-mail (no passwords), and only e-mails on the Team list can see anything.

1. **Create the project.** On supabase.com: *Start your project* → sign in with GitHub → *New project*.
   Name it `get-global-expansion`, pick the region closest to most of the team, and save the database
   password somewhere safe (you will rarely need it).
2. **Create the tables.** *SQL Editor* → *New query* → paste all of `supabase/schema.sql` → *Run*.
3. **Make yourself the first admin.** In a new query, with your own e-mail:
   ```sql
   insert into members (email, role, name) values ('you@example.org', 'admin', 'Your name');
   ```
4. **Tell Supabase where the site lives.** *Authentication* → *URL Configuration*: set *Site URL* to
   `https://sam0670.github.io/get-global-expansion/` and add the same address under *Redirect URLs*.
5. **Connect the site.** *Project Settings* → *API Keys* (or *API*): copy the **Project URL** and the
   **publishable / anon** key into `src/config.js`, then run `python build.py`. Both are meant to be
   public: the database rules decide what each signed-in person can do.
6. **Connect the robot.** In GitHub: *Settings* → *Secrets and variables* → *Actions* → *New repository
   secret*: `SUPABASE_URL` (the Project URL) and `SUPABASE_SERVICE_ROLE_KEY` (the **secret** /
   service_role key). **Never** put the secret key in a file or a chat: it bypasses every access rule.
7. **First sign-in.** Open the site, type your e-mail, click the link you receive. The first time, the
   site offers to copy the starting data into the empty database.

Add the rest of the team on the site's **Team** page: *admin* manages the team, *editor* edits,
*viewer* only reads.

Supabase's built-in e-mail sender is limited to a few sign-in e-mails per hour, which is enough for a
small team; for more, connect your own e-mail service under *Authentication* → *SMTP*.
