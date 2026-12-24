# Agent Brief: Research & Backend for "What's My MLA Doing?"

> **How to use this file:** give it to a coding agent as its task, with this repo
> (`mlatracker/`) as the working directory. It is self-contained. Read it fully
> before starting.

---

## 0. Your mission (TL;DR)

You are building the **data backend** for a citizen transparency website that tracks
the public work of **Ashok Kumar Rai, MLA for Puttur Assembly Constituency
(Dakshina Kannada district, Karnataka, India)**. The site is called
**"What's My MLA Doing?"** and will appear at **`putturcity.com/mla`**.

You have two jobs:

1. **Research.** Find, verify and record everything publicly known about the MLA's
   work: profile, election history, affidavit, projects, promises, events, assembly
   record and news. Every fact must have a source.
2. **Backend.** Build the data repository, its schemas, and the **scripts and scheduled
   jobs that keep the data updated automatically**. The output is a
   static JSON "API" that a separate frontend (built later by another agent in the
   putturcity.com repo) will read.

**You are NOT building the website's UI.** Do not write Astro/React pages or CSS.
The visual design already exists in `../putturcity/docs/mla-mockups/index.html` and the
product plan in `../putturcity/puttur_mla_plan.md`. Read both for context: your data must be able to fill every element in
the mockups.

---

## 1. Hard rules (do not break these)

1. **No fabrication. Ever.** If you cannot find a source for something, leave it
   out or mark it `status: "unverified"` in the review queue. Never fill a field
   with a plausible guess. Numbers, dates, names and amounts must come from a source.
   The mockup's sample data is **fake**: do not copy any of it.
2. **Every record has `sources[]`**, each with `url`, `publisher`, `accessed` date and,
   where possible, an `archived_url` (Wayback Machine).
3. **Only about the MLA.** No general facts about Puttur, no tourism, and no other
   politicians unless the item is about the MLA's own work. If an item isn't about what
   *he* said, did, attended, funded, raised or declared, it does not belong.
4. **Public information only.** No private schedule, no live location, no home
   address, no personal phone numbers, and nothing about family members beyond what
   is in his election affidavit. Official office contacts are fine.
5. **Neutral wording.** Describe; don't judge. "Announced", "sanctioned", "completed"
   and "no update since" are fine. "Failed", "great achievement" and "scam" are not.
   Allegations appear only if they are in court records or his own affidavit, and
   are worded exactly as declared.
6. **Copyright.** For news, store only the headline, a ≤ 40-word excerpt of
   your own or the publisher's meta description, and the link. Never store full article
   text. Images go in only if they are clearly licensed (CC) or our own.
7. **Scraping etiquette.** Respect `robots.txt` and terms of service. Rate-limit
   to ≤ 1 request/sec per host with a descriptive User-Agent (`WhatsMyMLADoingBot/1.0
   (+https://putturcity.com/mla/about)`). **Never bypass CAPTCHAs, logins or
   paywalls.** Do not scrape Facebook, Instagram or X. If a source can't be
   automated within these rules, document a manual procedure instead.
8. **Humans approve anything new.** Automated jobs may publish news items that pass
   the confidence filter. Anything else they find (new projects, events, promise
   status changes) goes to a **review queue as a pull request**, never straight to
   published data.

---

## 2. Architecture

```
┌───────────────────────── mlatracker repo (YOU BUILD THIS) ────────────────────────┐
│                                                                                    │
│  data/            curated, human-reviewed YAML (source of truth)                   │
│  review/          machine-found candidates waiting for human approval              │
│  scripts/         fetchers, validators, compilers (TypeScript, Node 22)            │
│  schema/          Zod schemas → exported JSON Schema + TS types                    │
│  api/v1/          COMPILED static JSON output (generated, committed)               │
│  .github/workflows/  scheduled jobs                                                │
│                                                                                    │
│   fetchers ──► review/ or data/news ──► validate ──► build-api ──► api/v1/*.json   │
└──────────────────────────────────────────────┬─────────────────────────────────────┘
                                               │ published via GitHub Pages
                                               │ (https://<user>.github.io/mlatracker/api/v1/)
                                               │ + repository_dispatch webhook
                                               ▼
                         putturcity.com repo (OTHER agent, Vite + Vercel): its workflow
                         sync-mla-data.yml copies api/v1 into data/mla/, commits, and
                         Vercel redeploys putturcity.com/mla
```

- **Language:** TypeScript on Node 22. Use `tsx` to run scripts and `pnpm`.
- **Libraries (suggested):** `zod` + `zod-to-json-schema`, `yaml`, `fast-xml-parser`,
  `undici` (fetch), `cheerio` (HTML parsing), `p-limit`, `date-fns-tz` (all times
  are `Asia/Kolkata`), `ics` (calendar), `feed` (RSS), and `vitest` for tests.
- **Storage:** plain files in git. No database. Git history is the audit log.
- **Publishing:** GitHub Pages serves `api/v1/`. After each data change, a workflow
  sends a `repository_dispatch` (`event_type: mla-data-updated`) to the putturcity.com repo
  (`AkshithBellare/putturcity`). Its sync workflow pulls the JSON and Vercel redeploys. Make the
  target repo and token configurable through Actions secrets (`FRONTEND_REPO`,
  `FRONTEND_DISPATCH_TOKEN`). If they aren't set, skip the step and don't fail.

---

## 3. Repository layout to create

```
mlatracker/
├─ AGENT_BRIEF_BACKEND.md                         (exists, do not delete)
├─ package.json, tsconfig.json, .nvmrc, README.md
├─ schema/
│  ├─ index.ts                 Zod schemas (see §4)
│  └─ generated/*.schema.json  exported JSON Schema (via script)
├─ data/                       SOURCE OF TRUTH, human-reviewed
│  ├─ profile.yaml
│  ├─ elections.yaml
│  ├─ affidavits/2023.yaml
│  ├─ projects/<slug>.yaml
│  ├─ promises/<id>.yaml
│  ├─ events/<yyyy-mm-dd>-<slug>.yaml
│  ├─ record/{attendance,questions,debates,lad-fund,committees}.yaml
│  ├─ facts/<slug>.yaml
│  ├─ media/                   mla-portrait.jpg (+ OG version), copied to api/v1/media/ on build
│  ├─ office.yaml              office hours, janata darshan schedule, official contacts
│  ├─ news/<yyyy>/<yyyy-mm>.json   machine-collected, append-only
│  ├─ corrections.yaml         public corrections log
│  └─ config/
│     ├─ news-queries.yaml     search queries EN + KN
│     ├─ sources.yaml          whitelisted publishers, RSS URLs, logos, colours
│     ├─ topics.yaml           topic keyword dictionary EN + KN
│     └─ places.yaml           gram panchayats / hoblis / towns in the constituency, with lat/lng
├─ review/                     candidates for a human to check (machine-written)
│  ├─ news-lowconfidence.json
│  ├─ events-candidates.json
│  ├─ projects-candidates.json
│  └─ promise-updates.json
├─ scripts/
│  ├─ lib/{http.ts,archive.ts,dedupe.ts,kannada.ts,topics.ts,log.ts}
│  ├─ fetch-news.ts
│  ├─ fetch-assembly.ts
│  ├─ fetch-tenders.ts
│  ├─ extract-candidates.ts    (optional LLM step, see §6.5)
│  ├─ archive-sources.ts
│  ├─ check-links.ts
│  ├─ validate.ts
│  ├─ build-api.ts
│  └─ export-schema.ts
├─ api/v1/                     GENERATED, do not hand-edit
├─ docs/
│  ├─ DATA_CONTRACT.md         for the frontend agent (see §7)
│  ├─ RESEARCH_REPORT.md       what you found, gaps, confidence (see §5.9)
│  ├─ MANUAL_UPDATES.md        how a human adds and updates data by hand
│  └─ SOURCES.md               every source used, what it's good for, how often it updates
├─ tests/
└─ .github/workflows/
   ├─ news-daily.yml
   ├─ assembly-weekly.yml
   ├─ tenders-weekly.yml
   ├─ links-weekly.yml
   ├─ validate-pr.yml
   └─ build-publish.yml
```

---

## 4. Data schemas (implement in `schema/index.ts` with Zod)

Use these as the baseline. You may add fields; don't remove any. All dates are ISO 8601,
and datetimes carry `+05:30`. Every content type has `sources: Source[]` with
`min(1)`, plus `updated` (date) and `verified_by` (string, a human's initials, set at review).

```ts
Source      = { url, publisher, title?, published?, accessed, archived_url?, kind: 'news'|'govt'|'affidavit'|'assembly'|'official_social'|'tender'|'rti'|'other' }
Bilingual   = { en: string, kn?: string }

Profile     = { name: Bilingual, party, constituency: { name: Bilingual, number?, district, state },
                term_start, term_end_expected,
                photo?: { url, width, height, license, credit, source_url, og_url? },
                education?, profession?, born?, official_links: { kind, url }[], sources }

Election    = { year, constituency, party, votes?, vote_share_pct?, margin?, result: 'won'|'lost',
                runner_up?: { name, party, votes? }, sources }

Affidavit   = { year, total_assets_inr?, total_liabilities_inr?, declared_cases?: number,
                education_declared?, profession_declared?, source_pdf, sources }

Project     = { slug, title: Bilingual, summary?: Bilingual, category: 'roads'|'water'|'health'|'education'|'agriculture'|'power'|'transport'|'housing'|'governance'|'other',
                location: { name, place_id?, lat?, lng? },
                status: 'announced'|'sanctioned'|'tendered'|'in_progress'|'completed'|'stalled',
                progress_pct?, budget_inr?, funding: 'mla_lad'|'state'|'central'|'mixed'|'csr'|'unknown',
                scheme?, department?, contractor?, expected_completion?,
                mla_role: 'announced'|'sanctioned_via_mla'|'inaugurated'|'laid_foundation'|'raised_in_assembly'|'other',
                milestones: { stage, date, note?, sources }[],
                photos?: { url, caption, date, license, credit }[],
                related_news?: string[] /* news ids */, sources, updated }

Promise     = { id, text: Bilingual, made_on, made_where: 'manifesto'|'speech'|'interview'|'assembly'|'social'|'other',
                category, status: 'delivered'|'in_progress'|'partially_delivered'|'not_started'|'stalled'|'unclear',
                evidence: Source[], last_reviewed, mla_response?: { text, date, source }, sources }

Event       = { slug, title: Bilingual, type: 'janata_darshan'|'inauguration'|'foundation_stone'|'assembly_session'|'public_meeting'|'review_meeting'|'cultural_religious'|'other',
                start, end?, all_day?: boolean, venue: { name, address?, place_id?, lat?, lng? },
                is_public: true /* literal, private events are never stored */,
                status: 'scheduled'|'happened'|'cancelled'|'postponed', outcome?: Bilingual, sources }

Office      = { address, lat?, lng?, phone_official?, email_official?,
                janata_darshan: { weekday, start, end, note? }[], exceptions: { from, to, reason }[], sources }

NewsItem    = { id /* sha1(canonical_url) */, title, url, canonical_url, publisher, lang: 'en'|'kn',
                published, fetched, excerpt?, topics: string[], confidence: number /* 0..1 */,
                related_projects?: string[], related_events?: string[] }

Attendance  = { session_name, from, to, days_present?, days_sitting?, sources }
Question    = { date, session, type: 'starred'|'unstarred', subject: Bilingual, department?, topic, answer_url?, sources }
LadFund     = { fy /* "2024-25" */, allocated_inr?, sanctioned_inr?, released_inr?, spent_inr?, works_count?, sources }
Fact        = { slug, text: Bilingual, category: 'background'|'career'|'assembly'|'other', sources }
Correction  = { date, item_ref, what_changed, reason, reported_by: 'citizen'|'mla_office'|'editor' }
```

`scripts/validate.ts` must fail CI if:
- the schema doesn't match,
- a record has no sources,
- a source URL isn't `https`,
- there are duplicate slugs or ids,
- an Event has `is_public !== true`,
- a NewsItem `excerpt` is over 40 words,
- or a Project/Promise status changed without a new source being added.

---

## 5. Research tasks

Work through these in order. Put the results in `data/` and record every source.
Where only partial data exists, store what exists and list the gaps in
`docs/RESEARCH_REPORT.md`. **Reliability ranking:** government, ECI and affidavit records
first, then the official assembly site, then established newspapers, then the MLA's
official social accounts (for his own announcements only). Wikipedia can point you to sources but is
never itself a source.

### 5.1 Identity and profile
- Confirm his full name exactly as in the ECI affidavit, the Kannada spelling, party,
  constituency name and number, and the date of oath.
- Sources: **ECI affidavit portal** (affidavit.eci.gov.in), **MyNeta**
  (myneta.info → Karnataka 2023 → Puttur), **Karnataka Legislative Assembly**
  (kla.kar.nic.in member listing), ECI results (results.eci.gov.in, May 2023).
- Find his **official** social media accounts and confirm they're official (verified
  badge, linked from a govt or party page, or cited by a major newspaper). Store the
  links only. Don't scrape them.
- **Name disambiguation:** "Ashok Rai" and "Ashok Kumar Rai" are common names. Build
  `data/config/news-queries.yaml` with positive markers (Puttur / ಪುತ್ತೂರು,
  MLA / ಶಾಸಕ, Dakshina Kannada / ದಕ್ಷಿಣ ಕನ್ನಡ, Uppinangady, constituency place
  names) and negative markers for namesakes you come across.

### 5.1a Photo of the MLA (required: the site shows his photo in the hero and on the profile)
- Find a portrait you can **legally republish**, in this order of preference:
  1. **Wikimedia Commons** (CC-BY / CC-BY-SA / public domain). Record the exact licence and author.
  2. An **official government portrait**, e.g. on the Karnataka Legislative Assembly member page or a
     Government of Karnataka / DIPR release. Record the page URL and the credit line, and note
     in the report that it's used with attribution as an official public image.
  3. The MLA's **official social account or office**: *don't download it*. Instead, draft a
     short permission request in `docs/PHOTO_REQUEST.md` for the owner to send.
- Never use a news-agency or newspaper photo, or a cropped screenshot of one.
- Store the file as `data/media/mla-portrait.jpg` (square crop, face centred, ≥ 600×600,
  under 120 KB) plus a 1200×630 OG-friendly version. Record it in
  `profile.photo = { url, width, height, license, credit, source_url, og_url }`.
- If nothing suitable exists, leave `profile.photo` empty (the frontend falls back to a
  monogram) and say so in the research report.

### 5.2 Election history
- Every election he has contested, at any level you can verify (Assembly, and any
  earlier local-body or Lok Sabha contests). Record year, party, votes, margin
  and result, with ECI or State Election Commission sources.
- 2023 Puttur result: winner, runner-up and margin, from ECI.

### 5.3 Affidavit (2023 and any earlier)
- Assets, liabilities, declared criminal cases (count and IPC/BNS sections as declared),
  education and profession, **exactly as declared**. Link the affidavit PDF and the
  MyNeta page. Don't interpret or comment.

### 5.4 Projects (the biggest task)
Goal: **every development work since May 2023** that he announced, sanctioned,
laid the foundation for, inaugurated, or raised in the assembly.
- Search news archives in English and Kannada: Udayavani, Vijaya Karnataka,
  Prajavani, Daijiworld, Mangalorean.com, The Hindu (Mangaluru), Deccan Herald,
  Times of India (Mangaluru), Star of Mysore/Mangaluru outlets, Varthabharathi.
  Kannada search terms: `ಅಶೋಕ್ ಕುಮಾರ್ ರೈ`, `ಶಾಸಕ ಅಶೋಕ್ ರೈ`, `ಪುತ್ತೂರು ಶಾಸಕ`,
  plus `ಶಂಕುಸ್ಥಾಪನೆ` (foundation stone), `ಉದ್ಘಾಟನೆ` (inauguration),
  `ಅನುದಾನ` (grant), `ಮಂಜೂರು` (sanctioned), `ಕಾಮಗಾರಿ` (works).
- Government sources: Karnataka government orders, PWD / RDPR / KRIDL / Minor
  Irrigation announcements, the Jal Jeevan Mission dashboard, the Karnataka
  **e-Procurement** portal (search "Puttur"; read §6.3 for rules), and Dakshina Kannada
  district (dk.nic.in) press releases.
- Merge duplicates: one project often appears in many articles. Build its
  milestone timeline from them.
- Set `mla_role` honestly. Many works are state schemes he merely inaugurated, so
  say exactly that.
- Geocode locations against `data/config/places.yaml`, which you build from the
  constituency's GP/hobli list (Census/LGD directory, OSM). If a location is
  uncertain, leave lat/lng empty.

### 5.5 Promises
- His **own** campaign commitments (2023 speeches, interviews, and local manifesto
  items specific to Puttur), plus public commitments made since then ("will
  complete X by Y").
- **Do not** list the INC's state-wide "guarantees" as his personal promises. You may
  note them in the report as context only.
- For each promise, find the evidence for its current status. If you can't tell, use
  `status: "unclear"`.

### 5.6 Events and availability
- Janata darshan / public grievance days: when, where and how often, from news or
  official announcements. Put this in `data/office.yaml`.
- Upcoming public events (next 60 days) and notable past ones (inaugurations,
  meetings), from news and official announcements only.
- Karnataka Legislative Assembly session calendar (kla.kar.nic.in), so the
  site can show when he's in Bengaluru or Belagavi.

### 5.7 Assembly record
- Questions he asked (starred and unstarred), from KLA proceedings and question lists.
  Record the subject, department and date.
- Debates and discussions he took part in, if they're findable.
- Attendance: check whether KLA publishes it. If not, record that, and draft an
  **RTI application text** in `docs/RTI_DRAFTS.md` for a human to file. Do the same for
  MLA LAD fund details if they aren't published (Planning Department / district
  office).
- Committee memberships.

### 5.8 Facts ("Did you know")
- 5–10 sourced, neutral, interesting facts **about him**: his background, career
  milestones and notable assembly moments. No facts about the town.

### 5.9 Research report (`docs/RESEARCH_REPORT.md`)
- A summary table: each section, how many items were found, sources used, and confidence (high/medium/low).
- **Gaps:** what couldn't be found, and the suggested way to get it (RTI, office visit, asking the MLA's office).
- **Conflicts:** where sources disagree, with both values and links.
- A list of every item stored with `status: "unverified"` or placed in `review/`.

> **Checkpoint:** after §5, commit and stop for a short human review **if you are
> running interactively**. If you're running unattended, continue, but make sure the
> report is complete.

---

## 6. Update scripts and scheduled jobs

Each script must: be idempotent, write a structured log line per run (counts
added/skipped/failed), exit non-zero on real failure, support `--dry-run`, and
have at least one unit test with saved fixtures (no live network in tests).

### 6.1 `fetch-news.ts`: daily
1. Run every query in `news-queries.yaml` against **Google News RSS**
   (`https://news.google.com/rss/search?q=<q>&hl=en-IN&gl=IN&ceid=IN:en` and the
   `hl=kn&ceid=IN:kn` variant), plus publisher RSS feeds from `sources.yaml`.
2. Resolve Google News redirect links to the publisher's canonical URL where possible,
   then **dedupe** by canonical URL and by normalised title (lowercase, strip
   punctuation, Kannada-aware via `scripts/lib/kannada.ts`, Jaccard ≥ 0.8).
3. **Score confidence** (0–1): mentions him by name *and* a positive marker → high.
   Name only → low. A negative marker → drop. A whitelisted local publisher adds a boost.
4. Items with confidence ≥ 0.7 are appended to `data/news/<yyyy>/<yyyy-mm>.json`. Items between 0.4
   and 0.7 go to `review/news-lowconfidence.json`. Items below 0.4 are dropped and logged.
5. Tag topics with `topics.yaml`.
6. Never overwrite existing items. The file is append-only, and corrections go through the
   corrections log.

### 6.2 `fetch-assembly.ts`: weekly, and daily during sessions
- Scrape the KLA site for the session calendar, and for questions and proceedings that
  mention him, **only if robots.txt and the site's structure allow it**. New
  questions go to `review/`; session dates go straight to `data/events/` as
  `assembly_session` events, since those are low-risk factual government data.
- If it can't be automated, implement it as a "check and notify" step (open an issue with
  links) and document the manual steps in `MANUAL_UPDATES.md`.

### 6.3 `fetch-tenders.ts`: weekly
- Search the public Karnataka e-Procurement listings for "Puttur" works. **If the
  portal needs a CAPTCHA or login, do not automate it.** Replace the script with a
  documented manual monthly check. New matches go to `review/projects-candidates.json`.

### 6.4 `archive-sources.ts`: daily, after the other jobs
- For every source URL without `archived_url`, call the Wayback Machine Save Page Now API
  (≤ 1 per 5 s) and store the snapshot URL.

### 6.5 `extract-candidates.ts`: daily, optional LLM step
- For each new high-confidence news item, use Claude via the Anthropic API to
  extract **candidate** project milestones, events with future dates, and promise
  status signals, as strict JSON with a quote span from the excerpt for each claim.
  Use a current Claude model (e.g. `claude-sonnet-5-5`). The key comes from the `ANTHROPIC_API_KEY`
  secret. If the secret is missing, skip the step cleanly.
- Output goes **only** to `review/*.json`, never to `data/`. A human approves.
- Put the prompt in `scripts/prompts/extract.md`, and tell the model to return nothing
  rather than guess.

### 6.6 `check-links.ts`: weekly
- HEAD/GET every source URL. When a link is dead, switch display to `archived_url` and open an
  issue listing the failures.

### 6.7 `validate.ts` and `build-api.ts`
- `validate` runs the rules in §4.
- `build-api` compiles `data/` into `api/v1/` (see §7). It also generates
  `events.ics` and `feed.xml` (RSS of news + project updates), and
  `meta.json` with counts and `last_updated` timestamps per section.

### 6.8 Review flow (GitHub Actions)
> Changed 2026-12-24 at the owner's request: scheduled jobs no longer open pull requests. See README, "What the scheduled jobs publish".

- The fetch jobs commit `data/news/**` directly when it passes validation, and put
  everything in `review/**` on a branch `review/<date>`, opening a **pull request**
  with a human-readable summary: each candidate, its source link, and the
  suggested YAML.
- To approve, a human moves the YAML into `data/` (or edits it) and merges.
- `validate-pr.yml` runs validate and the tests on every PR.
- `build-publish.yml` runs on push to `main`. It runs build-api, deploys to
  GitHub Pages, and sends a `repository_dispatch` (`event_type: mla-data-updated`) to
  the frontend repo.

### 6.9 Schedules (UTC cron; IST = UTC+5:30)
| Workflow | Cron | IST |
|---|---|---|
| news-daily (fetch-news → extract-candidates → archive-sources) | `30 0 * * *` | 06:00 daily |
| assembly-weekly | `0 2 * * 1` (+ daily during session months, via a config flag) | Mon 07:30 |
| tenders-weekly | `0 3 * * 3` | Wed 08:30 |
| links-weekly | `0 4 * * 0` | Sun 09:30 |

All workflows also allow `workflow_dispatch`.

---

## 7. Output: the data contract (`api/v1/`) for the frontend agent

Write `docs/DATA_CONTRACT.md`. It's the **only** thing the putturcity.com frontend agent
will read about the backend, so make it complete: every endpoint, its shape (link
to the JSON Schema), sample payloads, how often it updates, and how the
frontend triggers a rebuild. Also export TypeScript types to `api/v1/types.d.ts`.

| Endpoint | Contents |
|---|---|
| `meta.json` | version, generated_at, last_updated per section, counts (projects by status, promises by status, sources total, days_in_office) |
| `profile.json` | Profile (incl. `photo` with licence + credit) + Office + official links + facts |
| `elections.json` | Election[] + Affidavit[] |
| `projects.json` | Project[] (summary fields) |
| `projects/<slug>.json` | full Project with milestones and related news |
| `promises.json` | Promise[] + status counts |
| `events.json` | upcoming (next 90 days) + past (last 12 months) + next_public_appearance |
| `events.ics` | public calendar feed |
| `news.json` | latest 200 items + weekly mention counts (last 12 weeks) + top sources + topic counts |
| `news/<yyyy>.json` | yearly archive |
| `record.json` | attendance, questions, debates, LAD fund, committees, state averages where sourced |
| `corrections.json` | corrections log |
| `sources.json` | every source cited (for the site's "Sources" page and its count) |
| `feed.xml` | RSS |

`meta.json` and `profile.json` must be enough to fill the mockup's home-page hero,
stat tiles and "Next public appearance" card. Check each mockup element against
the endpoints, and list the element → field mapping in the contract.

---

## 8. Definition of done

- [ ] `pnpm install && pnpm validate && pnpm build:api && pnpm test` passes on a clean checkout.
- [ ] `data/` contains the researched profile, elections, affidavit, and as many
      projects, promises, events, record items and facts as can be **sourced**. Every record
      has ≥ 1 source, and ≥ 80 % of sources have an `archived_url`.
- [ ] `api/v1/` is generated, and every file matches its JSON Schema.
- [ ] All workflows in §6.9 exist and pass when run with `workflow_dispatch --dry-run`.
- [ ] `docs/DATA_CONTRACT.md`, `docs/RESEARCH_REPORT.md`, `docs/MANUAL_UPDATES.md`,
      `docs/SOURCES.md` and (if needed) `docs/RTI_DRAFTS.md` are written.
- [ ] `README.md` explains setup, the secrets to configure (`ANTHROPIC_API_KEY`,
      `FRONTEND_REPO`, `FRONTEND_DISPATCH_TOKEN`, all optional), and how to run each script.
- [ ] No fake or sample data anywhere in `data/` or `api/`.
- [ ] The final message summarises: items found per section, the biggest gaps, anything
      that needs a human decision, and the secrets and settings the owner must set in GitHub
      (enable Pages, add secrets).

## 9. Things to ask the owner rather than decide yourself
- Whether to file the RTI requests you drafted.
- Whether to contact the MLA's office for a right-of-reply channel and official event feeds.
- Any item where sources conflict and the choice changes the meaning.
- Whether to enable the paid LLM extraction step (§6.5).
