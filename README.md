# Jobber

Jobber is a job-search assistant that lives in a Telegram Mini App (and a normal browser). One Next.js app on Vercel holds the UI, the Telegram bot webhook, the cron jobs and a private API for agents. Data lives in Supabase Postgres.

It collects vacancies from public job APIs, company ATS boards and an outside agent (Grok Bot), filters and scores them against your profile, shows the best ones in **Matches**, and keeps everything you act on in the **Tracker** — with cover letters, form answers, follow-up reminders and employer replies handled for you.

The owner tests it first. Friends get in with an invite code. Nobody has to paste keys: AI runs server-side on one shared Gemini key with per-user daily quotas (an own free Gemini key lifts them).

## How it works

```
 Sources ─┐
 (ATS boards, keyword boards,   ┌───────────┐   rules    ┌──────────┐  AI score   ┌─────────┐   you decide   ┌─────────┐
  JSearch, scrapers, HN)        │ Job pool  │──────────▶│ pre-score │───────────▶│ Matches │──────────────▶│ Tracker │
 Grok Bot ─ /api/agent/jobs ───▶│ (deduped) │  (free)    └──────────┘  (Gemini)   └─────────┘                └─────────┘
 "Add job by link" ────────────▶└───────────┘                                         │                         │
                                                                     Telegram digest ◀┘     follow-ups, replies,┘
                                                                                             interviews, drafts
```

1. **Fetch.** `cron/fetch-jobs` (08:00 and 14:00 UTC) pulls every due source in parallel within a time budget. Jobs are stored once in `Job`, deduped by posting link and by company + title + place. On company ATS boards (Greenhouse, Lever, Ashby, Workable, Personio, Recruitee, Teamtailor, BambooHR) a job that disappears from the board is marked inactive: it leaves Matches, digests and drafts, and the tracker says "Listing taken down".
2. **Filter (free).** `lib/jobs/prefilter.ts` drops clear mismatches before any AI call: role family, seniority, required German level, on-site city, region-locked remote, excluded companies and keywords, job age. A deterministic pre-score ranks the rest; skipped jobs are listed with the reason and a "Score anyway" button.
3. **Score (AI).** `cron/match-jobs` (09:00 and 15:00 UTC) sends the best candidates to Gemini flash-lite, 12 jobs per request (`lib/search/score.ts`, `rubric.ts`). The model rates role fit and skills and lists the job's key requirements; code rates seniority, location tier, language (CEFR) and salary; weights 30/30/15/10/7/8, and a low role fit caps the total. Your recent tracker decisions — including *why* you skipped something — calibrate the model (`calibration.ts`). Then the newest strong matches (≥ 70) get a second look with Flash (`rescore.ts`, shared Flash budget ≈ 18/day).
4. **Re-score.** Changing the profile fields the rules or scorer read (roles, level, skills, languages, place, exclusions, scoring rules) or adding/removing a CV re-checks skipped jobs and re-scores the 24 best shown matches. They stay visible, marked "re-scoring soon", until then.
5. **Alert.** A daily Telegram digest for scores above your threshold; instant alerts if you chose them.
6. **Act.** In the Tracker: cover letter and application-form drafts, follow-up reminders, forwarded employer replies, interviews to the calendar.

## The Tracker (your main board)

`/dashboard/tracker` is the board where applications live. Each row is one `Application` in Supabase.

**Statuses:** To apply → Check listing → Applied → Interview → On hold → Offer, plus Rejected and Skip. Tabs group them (active / closed); a funnel card shows applied → reply → interview → offer rates and applications per week.

**Who writes to it** (all through the server; the browser never talks to Supabase directly):

| Writer | How |
| --- | --- |
| You, in the app | "I'll apply" / "Not for me" on a match (`/api/matches/<id>/decide`), "Add" form, status pill, dates, priority, notes, skip reason (`/api/applications`) |
| Telegram bot | "✅ Sent" on apply packs, "Подался" / "Не моё" + skip reason on the morning shortlist, status buttons and Undo, forwarded employer replies (`lib/replies`) |
| Cron | Follow-up reminders (`cron/follow-ups`), agent drafts and the owner's autopilot shortlist (`cron/agent-drafts`) |
| Grok Bot | Status changes on real events via `PATCH /api/agent/applications/<id>` (new vacancies go to `/api/agent/jobs`, not here) |
| Claude (MCP) | `list_applications`, `get_application`, `get_profile`, `list_matches`, `get_match`, `upsert_application`, `update_status`, `decide_match`, `save_cover_letter`, `upsert_cv`, `delete_cv`, `update_profile` (writes only with `AGENT_API_KEY_CLAUDE_WRITE=true`) |

**Linking.** An application is linked to the matching `Job` (same normalized URL, or same company + role; `lib/tracker/link.ts`). The link hides that job from Matches once you applied, shows its fit score and requirement coverage on the tracker card, and tells you when the company takes the listing down.

**Skip reasons.** When a row is Skip, the card offers Level / Stack / Language / Location / Salary / Company / Role type / Contract. The reason is kept as a `Skipped: …` line in the notes and teaches the scoring what to avoid.

**Autopilot → Tracker (owner).** After the morning scoring, agent-drafts closes dead postings, then shortlists up to `AUTOPILOT_MAX_PER_DAY` (8) active matches from the last 7 days at `AUTOPILOT_MIN_SCORE` (75) or above that the tracker doesn't cover yet. Each gets a cover letter and a tracker row *To apply* (source `autopilot`, linked to the job). Telegram then sends one message: "N vacancies today, letters ready", a line per item (company · role · score · seen/posted), a link to the tracker, and per item **Подался** (moves to Applied, with Undo) and **Не моё** (asks a skip reason, sets Skip). Rows leave *To apply* only when you change them (app, Telegram, MCP) or their job closes; nothing archives them by time. The owner gets this message instead of the daily digest. `AUTOPILOT=off` turns it off. On any match, *I'll apply* / *Not for me* (app) and `decide_match` (MCP) make the same decisions, with Undo.

## Data (Supabase)

The app talks to Postgres through Prisma over the Supabase transaction pooler (`DATABASE_URL`) and bypasses RLS; RLS is on so the public Supabase API can't read anyone's rows. `ApiKey`, invite codes and cron rows have no client policy at all.

| Table | What it holds |
| --- | --- |
| `User` | Telegram id / email, invites |
| `Profile` | The guided profile: roles, level, skills, languages, place, salary, exclusions, scoring rules, facts, alert settings, which sources to search |
| `Cv` | Several labelled CVs; scoring picks the best one per job |
| `JobSource` | One row per ATS board, keyword search, scraper query or agent ("Found by Grok") |
| `Job` | The shared, deduped job pool (`isActive` = still listed) |
| `JobMatch` | One job scored for one user: score, sub-scores, reasons, red flags, requirements, letter + versions (`aiMeta`), CV advice. `filtered` = skipped by rules or queued for AI |
| `Application` | The tracker |
| `AiUsage`, `GlobalAiUsage` | Per-user and shared daily AI counters |
| `SearchRun`, `CronJob` | Onboarding search progress, cron state and backoff |

## Getting vacancies from Grok Bot (agent API)

The owner's agent sends what it finds to the **job pool**, not the tracker; Jobber dedupes, filters and scores it like any other source and shows it in Matches as "found by Grok" with the agent's note. Agent picks skip the pre-score cut and go first in the scoring queue (the hard rules still apply).

- `POST /api/agent/jobs` — one vacancy or `{items:[…]}` (≤ 25). Best with `title + company + description` (no page fetch, no AI extraction); a bare `url` works too.
- `GET /api/agent/jobs?jobIds=…` — queued / skipped (+ reason) / scored (+ score) for jobs sent earlier.
- `GET|POST /api/agent/applications`, `GET|PATCH /api/agent/applications/<id>` — read the tracker, change status on real events (`skipReason` supported).

Auth: `Authorization: Bearer $AGENT_API_KEY`. Full request examples: [`mcp/README.md`](mcp/README.md).

A single item answers `{jobId, matchId, score, duplicateOf?, skipped?}` at the top level (score is `null` while the job waits in the queue).

Prompt snippet for the Grok desktop bot (paste into its instructions; keep the key in its secret settings, not in the prompt):

```text
When you find a job posting that fits me (Vienna or Austria hybrid; remote only if Austria/EU is eligible, also via EOR;
mid-level frontend / product / full-stack engineer, TypeScript, React, Next.js; English; German A2; contract/B2B is fine),
send it to Jobber, one request per job:

POST https://<jobber-host>/api/agent/jobs
Authorization: Bearer <AGENT_API_KEY>
Content-Type: application/json
{"url": "<the employer's own posting link if you have it, else the board link>",
 "title": "<job title>", "company": "<company>", "location": "<city/remote as stated>",
 "description": "<the full ad text, copied, at least a few paragraphs>",
 "note": "<one line: why it fits me>"}

If you only have the link, send {"url": "...", "note": "..."}; if the page is blocked, send {"text": "<the whole ad>", "url": "...", "note": "..."}.
The reply has jobId, matchId and score (0-100, or null if still queued); duplicateOf means Jobber already had it.
Never apply anywhere and never send anything to the employer.
``` The same file sets up the Claude MCP connector (stdio server in `mcp/`, or the remote endpoint `/api/mcp`).

## Features at a glance

- Telegram sign-in from Mini App `initData` (HMAC with the bot token, 24 h max age), signed-cookie session; web sign-in through the bot; email magic link still works.
- CV-first onboarding: PDF or text → structured profile (zod-validated) → editable "Here's what I understood" card → search plan built only from verified boards (`lib/companies/seed.json`) → first fetch + score in small serverless-safe steps with a progress card.
- Guided profile form (source of truth), several CVs, "Facts about me", writing rules, company watch list with ATS auto-detection.
- Sources: Greenhouse, Lever, Ashby, Workable, Personio, Recruitee, SmartRecruiters, Teamtailor/RSS, BambooHR, Workday; keyword boards Remotive, Jobicy, Himalayas, Arbeitnow, RemoteOK, We Work Remotely, Working Nomads, The Muse, Bundesagentur, Adzuna, Jooble, HN "Who is hiring?"; country boards EURES (the EU job portal incl. AMS, via the European Labour Authority) and 4dayweek.io (offices and remote roles open to the country, via 4dayweek.io), one row per country with all keywords; JOIN company pages; JSearch (Google for Jobs: LinkedIn, Indeed…) with each user's own key; owner-only Austrian scrapers (karriere.at incl. Austria-wide home office, StepStone, derStandard, DEVjobs.at, WeAreDevelopers over its Markdown pages) and a daily check of Austrian companies' own careers pages (`lib/companies/careers-pages.json`, JSON-LD or job links); Grok Bot. LinkedIn is not scraped (ToS): it arrives through JSearch and LinkedIn alert emails forwarded to `/api/agent/jobs`.
- Matches: score with breakdown, requirement coverage, red flags, best CV, "via LinkedIn" / "found by Grok", Flash double-check note.
- Writing: cover letters with versions, paragraph rewrites and refine chips; tailored-CV advice that only quotes the real CV; application-form drafts from real ATS questions; a fact guard flags names, numbers and links nothing backs up. Agent drafts write letters for the best new matches each morning (never sent).
- Company research (owner on Claude): a "Research" button on a match brings product, recent news, stack and who hires from a few web searches; letters use it for "why this company". When an application moves to interview, a prep pack (likely questions mapped to your own stories, questions to ask) is appended to its notes once.
- Replies: forward an employer email to the bot → status, note, next step and interview time are updated (with Undo) and a draft answer comes back; interviews to Google Calendar / `.ics`.
- Weekly source-health report to the owner (Mondays): sources that fail, went stale or have no open jobs.
- SSRF-safe fetching of user links; AES-256-GCM for stored keys; demo mode without Supabase.

## AI budget

Flash-lite does everything by default; Flash is used only for the daily double-check of top matches (and as an optional fallback with `GEMINI_FLASH_FALLBACK=true`).

| | Default |
| --- | --- |
| Shared daily budget | `GEMINI_RPD_LITE`=500, `GEMINI_RPD_FLASH`=20, margin `GEMINI_RPD_MARGIN`=20, `GEMINI_ONBOARDING_RESERVE`=80 |
| Per user, shared key | `AI_DAILY_SCORE_CALLS`=6 (×12 jobs), `AI_DAILY_WRITES`=4, `AI_DAILY_CV_PARSES`=5 |
| Per user, own key | `AI_BYO_DAILY_SCORE_CALLS`=80, `AI_BYO_DAILY_WRITES`=60, `AI_BYO_DAILY_CV_PARSES`=20 |
| Scoring | `AI_PRESCORE_MIN`=40, `AI_TOP_CANDIDATES`=24 per run, `AI_RESCORE_TOP`=24, `AI_VERIFY_MIN`=70, `AI_VERIFY_TOP`=5 (0 = off) |

### The owner on Claude

With an Anthropic key saved in Settings (any user), or `ANTHROPIC_API_KEY` for the owner, AI work runs on Claude through `runAi` (`lib/ai/claude.ts`): scoring and page parsing on `CLAUDE_MODEL_SCORE` (default `claude-haiku-5-5`, effort `CLAUDE_EFFORT_SCORE`=low), letters, form drafts, CV advice, follow-ups and reply reading on `CLAUDE_MODEL_WRITE` (default `claude-sonnet-5-5`, effort `CLAUDE_EFFORT_WRITE`=medium). Scores come back as structured JSON and also carry the ad's minimum years, whether Austria is eligible, the work language and the contract type; code then caps ads over 5 years and drops remote roles closed to Austria and required German C1+ (an ad written in German, or asking B2, is still scored). `/api/cron/owner-score` scores up to `OWNER_SCORE_MAX_JOBS`=300 queued jobs right after each fetch. Any Claude error falls back to Gemini; billing and auth errors pause Claude for an hour. Each call logs its token usage (`claude <kind> model=… in=… out=…`) and adds an estimated cost to the user's day (`lib/ai/cost.ts`: list prices, web search $10/1,000), shown in **Settings → AI & keys** as today / this month per feature (scoring, writing, research, discovery). It is an estimate: **set a hard monthly spend limit in the Anthropic Console**.

When code-side scoring rules change (location tiers, caps, pre-filter, facts verdict), bump `RULES_VERSION` (`lib/search/reevaluate.ts`): owner-score then re-checks the owner's shown matches once, without AI, in 40 s slices. By hand: `DATABASE_URL=… OWNER_TELEGRAM_ID=… npx tsx scripts/reevaluate-matches.mts [--apply]`.

## Cron (vercel.json, UTC)

| Time | Route | What |
| --- | --- | --- |
| 08:00 | `/api/cron/fetch-jobs` | Fetch due sources, close taken-down jobs |
| 08:10 | `/api/cron/owner-score` | The owner's scoring on Claude (300 s; does nothing without `ANTHROPIC_API_KEY`) |
| 09:00 | `/api/cron/match-jobs` | Filter + score, Flash double-check, then the daily digest and the Monday source report |
| 06:00 | `/api/cron/discover-companies` | New companies for the owner's watch list (Claude + web search, ≤10 searches, ATS boards only); up to 3 runs a day with the local scheduler: runs 1 and 2 rotate through five Austria segments, run 3 is EU-remote. Also adds Austrian seed boards the owner doesn't watch yet |
| 09:40 | `/api/cron/agent-drafts` | Letters for the best new matches (owner; on Claude each one researches the company first), then missing interview prep packs |
| 10:00 | `/api/cron/follow-ups` | Telegram follow-up reminders |
| 14:00 | `/api/cron/fetch-jobs?slot=2` | Second fetch |
| 14:10 | `/api/cron/owner-score?slot=2` | The owner's scoring on Claude |
| 15:00 | `/api/cron/match-jobs?slot=2` | Score the second fetch |

Every cron route requires `Authorization: Bearer $CRON_SECRET` (Vercel Cron sends it).

### Local scheduler (more often than Vercel allows)

Vercel's plan limits how often crons run. `scripts/scheduler/` runs them from your own machine (WSL Ubuntu with systemd) with systemd **user** timers; the Vercel crons stay as a fallback. Every endpoint guards itself (a lock per cron, a daily counter for discovery and letters, per-source freshness for fetching), so double calls are harmless.

| Timer (Vienna time) | Calls |
| --- | --- |
| `jobber-fetch` 07, 10, 13, 16, 19, 22:00 | `fetch-jobs?due=2` |
| `jobber-owner-score` +10 min | `owner-score` |
| `jobber-match` +25 min | `match-jobs` (everyone else; the first run sends the digest) |
| `jobber-agent-drafts` 08:40 | `agent-drafts` (letters once a day, interview prep) |
| `jobber-follow-ups` 09:00 | `follow-ups` |
| `jobber-discover` 08:30, 13:30, 18:30 | `discover-companies` (3 runs a day max) |
| `jobber-local-scrape` 07:02, 16:02 | fetches the sources Vercel can't reach (DEVjobs.at, StepStone.at, careers pages answering 403) from this machine and sends the jobs to `/api/agent/local-sources`; needs `AGENT_API_KEY` in `cron.env` |

```bash
scripts/scheduler/install.sh                 # copies jobber-cron to ~/.local/bin, units to ~/.config/systemd/user, creates ~/.config/jobber/cron.env (600)
nano ~/.config/jobber/cron.env               # JOBBER_URL=https://<your app>.vercel.app  and  CRON_SECRET=<the value set on Vercel>
jobber-cron fetch                            # one manual call to check the URL and secret (expect HTTP 200)
systemctl --user enable --now jobber-fetch.timer jobber-owner-score.timer jobber-match.timer \
  jobber-agent-drafts.timer jobber-follow-ups.timer jobber-discover.timer
echo 'AGENT_API_KEY=<the value set on Vercel>' >> ~/.config/jobber/cron.env   # for the local scraper only
systemctl --user enable --now jobber-local-scrape.timer   # runs scripts/scheduler/local-scrape.mts from this checkout
systemctl --user list-timers 'jobber-*'      # next runs
journalctl --user -u 'jobber-cron@*' -f      # output
loginctl enable-linger "$USER"               # keep user timers running without an open session (WSL itself must be running)
```

Turn it off with `systemctl --user disable --now 'jobber-*.timer'`. Never commit `cron.env`.

## Setup

### 1. Install

```bash
npm install
```

### 2. Supabase

1. Create a project at [supabase.com](https://supabase.com).
2. **Authentication → Providers → Email**: keep email enabled (magic links).
3. **Authentication → URL configuration**: add `https://<your-domain>/auth/callback` and `http://127.0.0.1:43123/auth/callback`.
4. Copy the project URL, anon key and service role key, and both pooler strings from **Project Settings → Database**.

### 3. Database

In the Supabase **SQL Editor**, paste `supabase/setup.sql` once (full schema + RLS; safe to run again). On an existing database, run the migrations you don't have yet, in order — each is idempotent:

`002_shared_ai_onboarding` → `003_guided_form_multi_cv` → `004_speedup_prescore` → `005_agent_api` → `006_profile_facts` → `007_interview_quiet` → `008_lock_postgrest` → `009_session_version`

The app never pushes the schema itself. **Run new migrations before deploying code that needs them** — Prisma selects every column, so a missing one breaks pages.

### 4. Environment

```bash
cp .env.example .env.local
```

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Supabase transaction pooler, port 6543, `?pgbouncer=true` (all queries) |
| `DIRECT_URL` | Supabase session pooler, port 5432 (read by `prisma generate`) |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Browser auth (email sign-in) |
| `SUPABASE_SERVICE_ROLE_KEY` | Reserved for server tasks |
| `ENCRYPTION_KEY` | 64 hex chars (`openssl rand -hex 32`), encrypts stored keys |
| `TELEGRAM_BOT_TOKEN` | From BotFather; also the HMAC key for `initData` |
| `NEXT_PUBLIC_TELEGRAM_BOT_USERNAME`, `TELEGRAM_MINI_APP_SHORT_NAME` | Bot username (no @) and Mini App short name |
| `CRON_SECRET` | Random string; Vercel Cron sends it as a Bearer token |
| `NEXT_PUBLIC_APP_URL` | Public origin, no trailing slash |
| `OWNER_TELEGRAM_ID` | Owner's numeric Telegram id: opens without invite, mints invites, owns the agent API. **Required for the agent API.** |
| `SEED_INVITE_CODE` | Optional; first user with it becomes owner when `OWNER_TELEGRAM_ID` is empty |
| `DEMO_MODE` | `false` once Supabase is set |
| `GEMINI_API_KEY` (or `GEMINI_API_KEYS`) | Shared AI key(s), server-side only. `GEMINI_MODEL_LITE`, `GEMINI_MODEL` pick models |
| `AGENT_API_KEY` | Grok Bot's key for `/api/agent/*` (full access) |
| `AGENT_API_KEY_CLAUDE`, `AGENT_API_KEY_CLAUDE_WRITE`, `MCP_URL_TOKEN` | Claude connector: read-only key, opt-in writes, secret MCP URL |
| `AGENT_DRAFTS`, `AGENT_DRAFTS_ALL`, `AGENT_DRAFTS_PER_DAY`, `AGENT_DRAFTS_MIN_SCORE` | Morning letter drafts |
| `AUTOPILOT`, `AUTOPILOT_MIN_SCORE`, `AUTOPILOT_MAX_PER_DAY` | Owner's morning shortlist (on unless `off`; 75; 8) |
| `LIVENESS_PER_RUN` | Posting pages the daily liveness check opens (30) |
| `ANTHROPIC_API_KEY`, `CLAUDE_MODEL_SCORE`, `CLAUDE_MODEL_WRITE`, `CLAUDE_EFFORT_SCORE`, `CLAUDE_EFFORT_WRITE`, `OWNER_SCORE_MAX_JOBS`, `DISCOVER_MAX_NEW`, `DISCOVER_MAX_SEARCHES`, `FETCH_DUE_HOURS` | Optional: the owner's AI on Claude (see "The owner on Claude") |
| `JSEARCH_API_KEY`, `JSEARCH_HOST`, `JSEARCH_MONTHLY_LIMIT`, `JSEARCH_KEYWORDS`, `JSEARCH_PAGES`, `JSEARCH_SOURCE` | JSearch (owner key; users add their own in Settings). Limit default 180 (free plan: 200, hard cap), spent evenly; keyword slots default to what the limit pays for; each extra page costs one request |
| `ADZUNA_APP_ID`, `ADZUNA_APP_KEY`, `JOOBLE_API_KEY`, `JOOBLE_HOST`, `HN_SOURCE`, `EURES_SOURCE`, `FOURDAYWEEK_SOURCE` | Optional boards. Adzuna searches `/jobs/at/search`; a Jooble key is per country site (at.jooble.org/api/about) and requests go to the country host unless `JOOBLE_HOST` is set; EURES and 4dayweek.io need no key (`off` disables) |
| `OWNER_SCRAPERS`, `SCRAPER_*`, `LOCAL_SCRAPE_TYPES` | Owner-only Austrian scrapers and their limits; source types the local runner always fetches and Vercel never does (default `scrape:devjobs,scrape:stepstone`) |

### 5. Your profile (kept out of git)

`seed-data/` is gitignored. Put your profile markdown, writing rules and optional watch list there, then:

```bash
npm run seed
```

The script seeds job sources and writes the profile onto the `OWNER_TELEGRAM_ID` user (open the Mini App once first if that user doesn't exist yet). Without a watch list it uses `examples/company_watchlist.json`.

### 6. Telegram

`NEXT_PUBLIC_APP_URL` must be HTTPS for Telegram.

1. [@BotFather](https://t.me/botfather) → `/newbot` → token into `TELEGRAM_BOT_TOKEN`.
2. `/newapp` → Web App URL `https://YOUR_DOMAIN/dashboard/matches`; the short name into `TELEGRAM_MINI_APP_SHORT_NAME`.
3. `/setcommands`:
   ```
   start - Open Jobber
   help - Show commands
   matches - Recent scores
   profile - Profile summary
   reminders - Follow-ups that are due
   ```
4. After deploy, point the webhook at the app:
   ```bash
   curl -X POST "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
     -H "Content-Type: application/json" \
     -d "{\"url\":\"https://YOUR_DOMAIN/api/telegram\",\"secret_token\":\"$TELEGRAM_WEBHOOK_SECRET\"}"
   ```
   `TELEGRAM_WEBHOOK_SECRET` (16+ characters of `[A-Za-z0-9_-]`, e.g. `openssl rand -hex 32`) must be set in Vercel too:
   the webhook answers 503 without it and 401 to any update that doesn't carry it.
   ```bash
   # check: the reply must show no last_error_message
   curl "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/getWebhookInfo"
   ```

Web sign-in uses the bot too: "Sign in with Telegram" opens `t.me/<bot>?start=login_<token>`. Invite links look like `https://t.me/<bot>/<shortname>?startapp=CODE`.

### 7. AI keys

Nothing to paste for users: the shared `GEMINI_API_KEY` runs everything within the quotas above. In **Settings**, a user can add their own free Gemini key (checked with `models.list`, stored AES-256-GCM encrypted) for bigger limits, their own Anthropic key (checked with `models.list`; scoring, letters, company research and interview prep then run on Claude with the own-key limits — set a spend limit in the Claude Console), and a JSearch key for LinkedIn/Indeed results. The owner can paste their key there too, which makes `ANTHROPIC_API_KEY` optional.

### 8. Vercel

Set every variable in the Vercel project (Production; Preview if you use it). Region `dub1`, next to Supabase eu-west-1. Pushing to `main` deploys production.

### 9. Run locally

```bash
npm run dev     # http://127.0.0.1:43123
```

Without Supabase variables the app runs in demo mode with sample data kept in memory.

## Tests

```bash
npm test
npm run typecheck
npm run build
```

To see what reaches the scoring step, run `npx tsx scripts/preview-prefilter.mts "Product Manager"`.
This checks a US profile against the daily sample of 500 US jobs from The [Jobs API](https://thejobsapi.com/).
Only the sample is fetched. The role stays local. Compare the number passing with the exact phrase count
to spot broad matches before using Gemini. A different title can still be a good match.
No keys, database, JSearch or Jooble requests are needed.

Unit tests cover the parsers for every source, dedupe, the pre-filter, the rubric and requirement matching, AI-reply salvage, calibration and skip reasons, closing taken-down jobs, re-score triggers, source health, the agent API input, encryption, Telegram auth and the tracker helpers. They don't call live boards or model APIs; `scripts/verify-sources.mts` and `scripts/verify-seed.mjs` check sources live.

## Project map

- `app/(dashboard)/dashboard` — Matches, Tracker, Profile, Settings, Onboarding
- `app/api/cron` — fetch, match, agent drafts, follow-ups
- `app/api/agent`, `app/api/mcp` — agent API and remote MCP endpoint; `mcp/` — stdio MCP server
- `app/api/telegram` — grammY webhook; `lib/telegram` — bot, Mini App auth
- `lib/sources`, `lib/scrapers` — one adapter per source; `lib/jobs` — ingest, dedupe, pre-filter, add-by-link, source health
- `lib/search` — scoring pipeline, rubric, requirements, calibration, re-score
- `lib/ai` — Gemini client, limiter, budgets, quotas, prompt metadata, fact guard
- `lib/apply` — letters, form drafts; `lib/replies` — employer replies; `lib/tracker` — linking, funnel, follow-ups, skip reasons
- `lib/agent` — agent API, agent jobs, MCP tools, drafts
- `prisma/schema.prisma` — tables; `supabase/` — SQL schema and migrations
