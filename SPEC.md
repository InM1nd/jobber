# Jobber — SPEC

Working rules for agents are in `AGENTS.md`. "no test" marks an invariant with no automated test yet.

## §G Goal

Find the jobs worth applying to, help apply, and track every application to a reply, for one owner and invited users,
inside Telegram and the browser (`README.md`). Free code rules do most of the filtering; Gemini scores only the best few.
The user decides and sends everything themselves.

## §C Constraints

- Stack: Next.js 16 App Router with `cacheComponents` (`next.config.ts`), React 19, TypeScript, Prisma 5 on Supabase Postgres, grammY, zod, vitest (`package.json`).
- Hosting: Vercel, region `dub1`, functions up to 60 s. Vercel Cron is the only scheduler (`vercel.json`). There are no queues or workers;
  state lives in Postgres, with `CronJob` rows used as a key-value store (`prisma/schema.prisma`).
- AI: Gemini over REST (`lib/ai/gemini.ts`). Flash-lite is the default. Flash is only for `verify`, or for `smart` when `GEMINI_FLASH_FALLBACK=true`.
  The shared key has a daily budget (`lib/ai/budget.ts`) and per-user quotas (`dailyLimits`, `lib/ai/limiter.ts`). A user's own key gets higher quotas.
- Users: invite-only, except the owner (`signInWithTelegram`, `lib/data/service.ts`). The agent API, MCP, morning drafts and scrapers act only for the owner.
- Privacy: the browser never reads the DB, and RLS is on for every table (`supabase/migrations/*`). Stored keys are AES-256-GCM encrypted
  (`lib/crypto/encryption.ts`). `seed-data/` is gitignored. Scraped text is scrubbed of contact details (`scrubPersonal`).
- Never sends anything to employers. Letters, form drafts, follow-ups and reply drafts are drafts only (`lib/apply/drafts.ts`, `lib/replies/handle.ts`).
- Schema changes are SQL files in `supabase/migrations/`, run by hand before the deploy that needs them (`README.md`).

## §I Interfaces

**Agent API** (`lib/agent/api.ts`). Send `Authorization: Bearer <key>`. Keys must be at least 24 characters.
`AGENT_API_KEY` has full access. `AGENT_API_KEY_CLAUDE` is GET/HEAD only unless `AGENT_API_KEY_CLAUDE_WRITE=true`, and otherwise gets 403 `read_only`.
Errors: no key configured → 503, bad key → 401, no `OWNER_TELEGRAM_ID` user → 404.
- `POST /api/agent/jobs`: one job or `{items ≤25, source}`. Each item needs `url`, `text`, or title + company + description.
  Each returns `created|duplicate` with `jobId`, `matchId`, `tracked`, or `{error, retry}`. Then one scoring request runs unless `score:false`.
- `GET /api/agent/jobs?jobIds=a,b` (up to 100): `state` is `queued|skipped|scored`, with score, reasons, flags and link.
- `GET /api/agent/local-sources`: the owner's sources Vercel can't fetch (`LOCAL_SCRAPE_TYPES`, default `scrape:devjobs,scrape:stepstone`, never fetched from Vercel, plus scrapers and careers pages whose last fetch was blocked). `POST {sourceId, jobs ≤120}` stores what the local runner (`scripts/scheduler/local-scrape.mts`) fetched for one of them through `ingestSource`.
- `GET /api/agent/applications`: filters `status, q, company, role, url, updatedSince, limit`.
  `POST` upserts one row or `{items ≤200}`, deduping on the normalized URL, then company + role.
- `GET|PATCH /api/agent/applications/{id}`: PATCH accepts `status, appliedAt, followUpAt, notes, appendNote, nextAction, skipReason`.
- `GET|POST /api/agent/applications/{id}/prepare`: GET returns saved form drafts. POST generates drafts and never submits (`lib/apply/prepare.ts`).

**MCP.** Remote, stateless Streamable HTTP (`lib/agent/mcp.ts`): `POST /api/mcp/{token}`, where the token is `MCP_URL_TOKEN` or the Claude key,
or `POST /api/mcp` with Bearer Claude key. OPTIONS → 204 with CORS. GET/HEAD/DELETE → 405. Bad auth → 404. `AGENT_API_KEY` is not accepted.
- Read tools: `list_applications`, `get_application`, `get_profile`, `list_matches`, `get_match`.
- Write tools, only with the write flag: `upsert_application`, `update_status`, `decide_match` (`{id, decision: apply|skip|later, reason?}` through `decide()`,
  reason one of `SKIP_REASONS`), and `save_cover_letter` (returns fact-guard flags).
  `upsert_cv` (add, or replace by id; labels unique per user ignoring case; up to 6), `delete_cv` (never the last CV) and
  `update_profile` (strict partial patch; arrays replace) in `lib/profile/write.ts`. They keep `profile.cvText` equal to the oldest CV
  and run the same re-score / source rebuild as the app's own forms.
- Stdio server `mcp/src/index.ts` (`JOBBER_API_URL`, `JOBBER_API_KEY`) has `list_applications`, `get_application`, `upsert_application`
  and `update_status`, which call the agent API.

**Security invariants** (`lib/security/routes.test.ts` checks the first one on every route).
- Every API handler authenticates first: `requireUser`, `checkAgentAuth`, `cronAuthorized`, `handleMcp` or the Telegram webhook secret; public ones are listed in that test with a reason.
- Secrets compare in constant time and fail closed when unset (`lib/auth/secret-compare.ts`; `TELEGRAM_WEBHOOK_SECRET`, `CRON_SECRET` ≥ 16 chars).
- New accounts need an invite, checked and used up on the server in one transaction (`createWithInvite`), for Telegram and email alike.
  Email sign-in matches by Supabase id, then a confirmed real email; never a `@users.jobber.local` placeholder.
- Cookie-authenticated writes from another origin get 403 (`proxy.ts`, `lib/auth/csrf.ts`).
- A user's job pool is their own `sourceIds` only, never sources matched by company name (`poolWhere`). ATS slugs are validated before they reach a URL (`validSlug`).
- PostgREST is closed: RLS on, no policies (`008_lock_postgrest.sql`). The app uses Prisma only.
- Sessions carry `User.sessionVersion`; "Sign out everywhere" (`/api/auth/logout`) and unlinking bump it. Signed tokens use an HKDF key separate from the AES key.
- Bot sign-in uses number matching (the tab shows a code, the bot asks for it, a wrong tap cancels); the bot's one-time link asks before it signs in, and the email-link callback never sets a session.
- `safeFetchText` checks addresses again at connect time (DNS rebinding). Deleted API keys lose their ciphertext.

 Each needs `Authorization: Bearer $CRON_SECRET`.
- 08:00 and 14:00 `/api/cron/fetch-jobs`: fetches sources not fetched in 20 h, 6 at a time, within a 50 s budget.
  `?all=1`, `?only=<type>` and `?recheck=1` override this. Also runs a weekly careers-page recheck, the daily digest, and a source health report on Mondays.
- 09:00 and 15:00 `/api/cron/match-jobs`: up to 20 users, 6 scoring requests each, then the Flash check (`verifyTop`).
- 09:40 `/api/cron/agent-drafts`: the liveness check (about 45 s, once a day), then letters for the best new matches, plus a Telegram note (`lib/agent/drafts.ts`);
  for the owner the autopilot shortlist and its morning message instead.
- 10:00 `/api/cron/follow-ups`: Telegram reminders for due applications.
- `/api/cron/perf` is not scheduled. It is a timing probe that returns numbers only.

**Telegram.**
- `POST /api/telegram` is the grammY webhook (`lib/telegram/bot.ts`). Commands: `/start` (invite, `login_`, `link_`), `/help`, `/matches`, `/profile`, `/reminders`.
  Text of 80+ characters is read as an employer reply. Buttons: `A:` (Sent / Подался, moves to applied), `S:` (Не моё, shows skip reasons), `R:` (skip with a reason), `U:` (Undo), `L:` (approve web login).
  On a message with several items, a button edits only its own item's rows (`replaceRows`, `lib/telegram/autopilot.ts`).
- `POST /api/auth/telegram {initData, invite?}` checks initData (`lib/telegram/init-data.ts`), then signs in or returns 403 `invite`.
- `/api/auth/telegram-bot` with `/auth/telegram-link` signs a browser in through the bot (`lib/auth/bot-login.ts`).
- Session cookie `jobber_session`: HMAC-signed with `ENCRYPTION_KEY`, valid 30 days, httpOnly (`lib/auth/session.ts`).

## §V Invariants

- V1. Dedupe key is company | title | first place word, ignoring case, accents, legal suffixes, Group/Services/Holding/Österreich, gender markers
  (with or without parentheses), title tails naming the place, remote or the company, and postcodes; Wien = Vienna. A recruiter repost "Role @ Employer" (or "Role at Employer" from a recruiter or board) is stored as the employer's job (`hiringCompany`). Tested in `lib/jobs/dedupe.test.ts`.
- V2. URL key drops www, tracking parameters and hash. It is null for generic careers pages, search URLs, HN and manual jobs. `dedupe.test.ts`.
- V3. Ingest stores a posting once across all sources, by `dedupeKey` or `urlKey` (`lib/jobs/ingest.ts`). A copy held only by a switched-off
  source moves to the live source that sees it now (`pickAdoptions`), so it stays in that source's users' pool. `lib/jobs/ingest.test.ts`.
- V4. Jobs are never deleted. Missing jobs close (`isActive=false`) only for `FULL_LIST_TYPES` when 0 < seen (whole reply) < the board's page size.
  A source's newer copy of a posting another source stored first closes too (`pickNewerTwins`). `lib/search/quality.test.ts`.
  Other boards close by liveness (`lib/jobs/liveness.ts`, run daily first thing in agent-drafts, `checkLiveness`): a job unseen 21+ days whose source
  fetched fine since and posted (else stored) 45+ days ago closes; JSearch closes posted 30+ days ago; manual, agent and careers jobs never close by age.
  Then up to `LIVENESS_PER_RUN` (30) top-match postings unseen for 3 days, owner first, are opened with `safeFetchText`: 404/410, an EN/DE closed
  marker in the visible text, or a redirect to a home/careers/search page closes; a page showing the title touches `updatedAt` (last seen);
  errors, 401/403/429/5xx, bot checks and pages without the title are unknown, retried after 3 days (CronJob `liveness:checked`), never closed.
  On Vercel, boards that block it (`needsLocalFetch`) are skipped. Matches show "seen … · posted …" (`seenPosted`). `lib/jobs/liveness.test.ts`, `lib/text.test.ts`.
- V5. A match is hidden when its job is inactive, when a tracker row has the same company and exactly the same role (any status), or when a row
  with status applied, interview, on_hold, offer or rejected has the same URL or a close company + role. A hidden copy hides its copies
  from other boards. Copies of one vacancy (same link or company + title) show once, the copy closest to the employer. Another role at a
  tracked company shows with a note (`trackerVerdict`, `filterTracked`, `notTracked` in `lib/tracker/link.ts`). `lib/tracker/link.test.ts`.
- V6. The pre-filter drops, before any AI call: excluded companies, avoid words, old ads, internships and part-time, non-engineering titles,
  titles that miss the target roles, seniority more than one level off, German-required ads for non-German users, region-locked remote,
  and location tiers the user does not accept. `lib/jobs/prefilter.test.ts`, `lib/search/rubric.test.ts`.
- V7. Only jobs with `preScore` ≥ `AI_PRESCORE_MIN` (40) go to AI, except agent picks. At most `AI_TOP_CANDIDATES` (24) per run, 12 per request (`lib/search/score.ts`). No test.
- V8. Score weights are role .30, skills .30, seniority .15, location .10, language .07, salary .08.
  Role < 40 caps the total at role + 12. Skills < 30 caps it at skills + 20. For a mid or junior profile, an ad asking more than 5 years
  caps the total at 65 (`levelCap`); up to 5 years is fine at any title. Location: city 100, country 85, remote 78 (55 for the owner, `REMOTE_SCORE`). `rubric.test.ts`.
- V9. Code decides requirement coverage; the model cannot add a skill the CV lacks. `lib/search/requirements.test.ts`.
- V10. A truncated AI reply keeps its complete results; the other jobs stay queued. `quality.test.ts` (`salvageResults`).
- V11. Shared budget per Pacific day, defaults: lite 480 for onboarding and 400 for everything else; Flash 18. `rubric.test.ts` ("keeps a reserve").
- V12. Per-user quotas are counted per UTC day. The fallback is 20 score requests, or 240 with the user's own key. `lib/ai/limiter.test.ts`.
  The owner has no per-user quota (`isUnlimited`, no test).
- V13. Tier `verify` uses Flash only. Other tiers use lite unless the fallback flag is set. `quality.test.ts`.
- V14. Only changes to scored profile fields trigger a re-score, and the order of list entries doesn't matter. `quality.test.ts` (`scoringChanged`).
- V15. Calibration uses at most 3 interview, 4 applied and 5 skipped decisions, skips with a reason first, and is empty with fewer than 2 decisions.
  It reads decisions from every channel (tracker statuses set in the app, Telegram or MCP; match skips), one per job, and never a closed job skipped
  without a reason. Skips are examples for the scorer, never title rules.
  `quality.test.ts`, `lib/search/digest.test.ts`.
- V16. The fact guard flags names, acronyms, numbers, links and credentials that no source backs, a strong verb ("led", "built") where the
  sources tell the same work with a weak one ("contributed", "used"), and a level title ("Senior … Engineer") no source names. It stays quiet
  on backed facts and never rewrites. `lib/ai/fact-guard.test.ts`. Form drafts check text answers only. `lib/apply/apply.test.ts`.
- V17. A replaced letter is kept as a version, up to 12. Outputs from an older prompt version are stale. `lib/apply/letter.test.ts`.
  Letter prompts (`letterSystem`, `draftStyle`, the Claude handoff) treat structure, length, greeting and sign-off as defaults: the candidate's
  writing rules and any reference letter in them win (`LETTER_RULES_WIN`); a reference letter is a style model, never copied. The letter and form
  fact guards count the writing rules and facts as sources. `lib/llm/matcher.test.ts`, `lib/apply/apply.test.ts`.
- V18. Agent jobs need a link, text or a full ad; a description under 150 characters counts as incomplete. `lib/agent/jobs.test.ts`.
  At most 25 items per call, and agent picks never create tracker rows (`app/api/agent/jobs/route.ts`, `lib/agent/jobs.ts`). No test.
- V19. The Claude key cannot write unless the write flag is set, through the API (403) or MCP (error, no change). Keys under 24 characters are ignored (`lib/agent/api.ts`, `lib/agent/mcp.ts`). No test.
- V20. safe-fetch allows only http(s), ports 80/443/8080/8443, no credentials in the URL, and only public IPs. It re-checks every redirect
  (4 at most) and caps the body size. `lib/net/safe-fetch.test.ts`.
- V21. Telegram initData must carry a valid HMAC, be at most 24 h old and at most 5 min in the future. `lib/telegram/init-data.test.ts`.
- V22. Bot login tokens are signed, single-use and expire after 5 min. `lib/auth/bot-login.test.ts`.
- V23. Encryption is AES-256-GCM with a fresh IV each time; tampered data fails to decrypt. `lib/crypto/encryption.test.ts`.
- V24. The digest goes out once per UTC day, from the first match-jobs run after scoring, only to users with `alertFrequency` "daily", never to the owner on autopilot (`ownerOnAutopilot`). It includes
  untracked matches from the last 24 h with score ≥ `alertThreshold` (default 70), at most 10 (`lib/telegram/digests.ts`, `lib/telegram/bot.ts`). No test.
- V25. Moving to applied without dates sets `appliedAt` to now and `followUpAt` to +7 days (`followUpDates`). Each due `applied` row
  gets one reminder; `followUpSent` blocks repeats (`app/api/cron/follow-ups/route.ts`). No test.
- V26. Autopilot (owner, `AUTOPILOT` not off): once a day in agent-drafts, up to `AUTOPILOT_MAX_PER_DAY` (8) active, untracked matches from the last 7 days
  with score ≥ `AUTOPILOT_MIN_SCORE` (75), not skipped or put off ("later", 3 days), and with no tracker row for the posting (`findApplication`), get a letter
  and a `to_apply` row (source `autopilot`) through `decide()`. Nothing archives them by time. A skip on a match moves its open row (To apply / Check listing)
  to Skip; Undo restores it and deletes only an untouched row it created. Agents still add vacancies only to the job pool (V18); this is the app's own shortlist.
  `lib/agent/drafts.test.ts`, `lib/telegram/autopilot.test.ts`, `lib/agent/mcp.test.ts`.
- V27. For employer replies, code decides any status change. An application id is trusted only if the company matches. A reply with scam signs
  (gift cards or crypto, fees, a job without an interview, a chat app, a free-mail sender) changes no status; a request for bank or ID details only warns (`scamSignals`, `holdsStatus`). `lib/replies/classify.test.ts`.
- V28. Scrapers run only with `OWNER_SCRAPERS` plus the allowlist (or `SCRAPER_ALLOW_ALL`), and scraped text is scrubbed. `lib/scrapers/scrapers.test.ts`.
- V29. The onboarding search plan keeps only companies from the verified seed list. `lib/ai/cv-profile.test.ts`.
- V30. Claude runs inside `runAi` for a user with their own Anthropic key (ApiKey `anthropic`, own-key quota), else for the owner with
  `ANTHROPIC_API_KEY`: score model for score/parse, write model for writes; no sampling params;
  structured JSON for scores; any API error or refusal falls back to Gemini, billing/auth errors pause Claude for an hour (`lib/ai/claude.ts`).
  Code applies the facts: over 5 years caps, a remote role closed to Austria and required German C1+ (candidate below C1) are filtered; an ad merely written in German or asking B2 is scored, not dropped (owner, 2026-12-03).
  `lib/ai/claude.test.ts`, `lib/ai/run.test.ts`, `rubric.test.ts`.
- V31. Company briefs and interview prep run only on Claude for the owner. A brief uses at most 5 web searches and is stored in `aiMeta.brief`;
  letters get it as research, never as a fact source. A prep pack is written once per application (CronJob `prep:<id>`) and appended to its
  notes with fact-guard flags. `lib/apply/brief.test.ts`, `lib/tracker/interview-prep.test.ts`.
- V32. Each fetch-jobs run refetches sources older than `?due=` / `FETCH_DUE_HOURS` (default 4 h, 1-48 h; `dueAfterMs`). JSearch keeps its
  20 h + monthly guard (`JSEARCH_MONTHLY_LIMIT`, default 180 of the free plan's hard 200, spent at an even daily pace, `paceAllows`;
  keyword slots follow the limit, `jsearchSlotCount`; a city slot alternates city and country, `date_posted` covers the rotation, `jsearchParams`;
  mirror sites rank below every board as apply links, `urlRank`, `lib/sources/jsearch.test.ts`), scrapers `SCRAPER_FRESH_HOURS`. fetch-jobs, match-jobs, owner-score and discovery hold a CronJob lock, so overlapping
  calls skip; agent letters run once per UTC day (`takeDailyRun`). `lib/jobs/schedule.test.ts`.
- V33. MCP `list_matches` never writes: tracker matching is in memory (`dropTracked`); owner-score links applications.
- V34. Owner-only extra sources: DEVjobs.at technology pages (robots.txt allows path pages) and 'careers' sources from
  `lib/companies/careers-pages.json`, read at most once a day each through `safeFetchText`; careers pages never close jobs.
  `lib/scrapers/scrapers.test.ts`, `lib/sources/careers.test.ts`. WeAreDevelopers is read through its Markdown pages; re-posts whose apply link is careerjet are skipped.
  DEVjobs.at is fetched with node:https (its Cloudflare rule rejects Node's fetch). Sources that block Vercel are fetched by the owner's machine (`/api/agent/local-sources`). `lib/agent/local-sources.test.ts`.
- V35. Shown matches scored under older code rules are re-checked once per `RULES_VERSION` (owner-score, `scripts/reevaluate-matches.mts`): pre-filter, facts verdict,
  and the total from the stored role/skills sub-scores with today's deterministic ones and the years cap. No AI; a newly filtered match keeps its score and moves to Skipped. `lib/search/reevaluate.test.ts`.
- V36. Every Claude request adds its estimated USD (list prices; cache reads 0.1x, writes 1.25x; web search $0.01) to AiUsage `usd:<feature>` (micro-dollars, UTC day),
  also when it fails after spending. Features: scoring, writing, research, discovery. `lib/ai/cost.test.ts`, `lib/ai/run.test.ts`.
- V37. The owner watches every seed board with an Austrian presence, except excluded companies (`austrianCompanies`, `rebuildSources`). Discovery runs 1 and 2 of a day rotate Austria segments, run 3 is EU-remote. `lib/companies/seed.test.ts`, `discover.test.ts`.
- V38. Country boards: EURES (EU/EEA + CH, keyless POST search, title words of all the user's keywords in one OR query, country filter, up to 3×50 newest) and
  4dayweek.io (`country=` = offices there or remote open to it, tech categories, ≤2×100) make one source row per country, not per keyword (`COUNTRY_BOARDS`,
  `sourceSpecs`). Their jobs end with a credit line (`viaLine`: "via EURES", "via 4dayweek.io"). A 4dayweek remote role lists its allowed countries
  as "Remote (Austria, …)" so the pre-filter drops roles closed to the user's country. JOIN reads `island-page-data` (list + newest 10 job pages)
  and fails loudly when a company page has none. `lib/sources/eures.test.ts`, `fourdayweek.test.ts`, `join.test.ts`, `parsers.test.ts`.
- V39. Job text is stored without invisible characters (zero-width, bidi, Unicode tags, soft hyphen, BOM), and `stripHtml` drops CSS-hidden elements.
  An ad with lines aimed at AI tools or words in mixed alphabets gets a red flag; nothing is blocked (`lib/jobs/posting-guard.ts`). `posting-guard.test.ts`.
- V40. Without a source range, the salary sub-score reads the ad (`adPay`): a figure under 15k is monthly and counts × 14; a collective-agreement
  minimum is a floor: 100 at or above the user's minimum, 70 below it. `lib/sources/salary.test.ts`, `rubric.test.ts`.
- V41. A requirement is `stated` only when code finds the model's quote in the ad; unstated ones are marked, with no effect on the score. `requirements.test.ts`.
- V42. Advisory checks with no effect on the score: sub-scores resting on a default show "not stated" (`unknownParts`); 3+ of 6 role basics missing
  lists questions to ask (`lib/tracker/role-clarity.ts`); the funnel splits replies by score band (`scoreBands`, judged from 20 scored applications).
  `rubric.test.ts`, `role-clarity.test.ts`, `funnel.test.ts`.
- V43. Form drafts reuse the newest hand-edited answer to the same question from the user's other applications, never letters or "why us" answers
  (`lib/apply/saved-answers.ts`). Prep packs name story themes without a story ("Story:" + "Tags:" in the writing rules) and read "Debrief:" note
  lines from applications at the same company (`lib/tracker/stories.ts`). `saved-answers.test.ts`, `stories.test.ts`.

## §T Tasks

| id | status | goal | cites |
|---|---|---|---|
| T1 | x | MVP: job matching, tracking, Telegram digests | bb7d0c3 |
| T2 | x | Telegram Mini App sign-in, SDK only inside Telegram | 92c9eac, f3bda4f, 572e250 |
| T3 | x | Supabase poolers, Telegram owner, one account for Telegram and web | 56603f3, 5b02fef |
| T4 | x | Sign in on the web through the bot | 8bb27ab |
| T5 | x | Shared Gemini with quotas, CV-first onboarding, verified seed list, rule pre-filter | ba02134 |
| T6 | x | Flash-lite + shared budget, own key, guided form, multiple CVs | 717281f |
| T7 | x | Owner-only Austrian scrapers, add job by link | 77549f7, 21f40d4, 3818c23 |
| T8 | x | Faster pipeline: per-host parallel fetch, pre-score ranking, batches of 12 | 2efc11b |
| T9 | x | Agent API for applications, sheet import | a115184, dd6ddc9 |
| T10 | x | Tracker v2, follow-ups, hide tracked jobs from Matches | 8b4bbf1, f0b1baf, db28a35, 49b5301, 156d762, 26bf449 |
| T11 | x | Owner unlimited, shared key pool | a637679 |
| T12 | x | Read-only Claude key, stdio MCP, remote MCP | 5d86c06, 2900743, b3f4feb |
| T13 | x | Fetch every due source per run, second daily slot, weekly recheck | e2d4ca6, e29d4b0 |
| T14 | x | Prepare application from real ATS form questions | 0b74cf8, 194b8b5 |
| T15 | x | Perf: `dub1`, lighter queries, perf probe | de9d378, 2abff6a |
| T16 | x | Facts, fact guard, requirement matching, letter versions, replies, HN source | 2191cda |
| T17 | x | Sharper scoring, agent drafts, funnel, SSRF-safe fetch, interview calendar | 127b6e1 |
| T18 | x | JSearch source with the user's own key | fee2457 |
| T19 | x | Past interviews in the funnel, quiet days | 2fa3b4b |
| T20 | x | Agent jobs go to the job pool, not the tracker | e82d564 |
| T21 | x | Closed jobs, re-scoring, Flash check, skip reasons, source health | f41b12e |
| T22 | x | Review deck | f03fc55, 672a37a |
| T23 | x | UX and visual pass across all screens | ec587bd … d931b7d |
| T24 | > | `AGENTS.md` and `SPEC.md` for coding agents | branch `docs/agents-spec` |
| T25 |  | End the temporary `SCRAPER_ALLOW_ALL` and go back to the allowlist | `lib/scrapers/index.ts`, 43f03ea |
| T26 | > | Match hygiene: tracker by meaning, cross-board dedupe, years cap, JSearch rotation, digest after scoring | branch `feat/match-hygiene` |
| T27 | > | Claude for the owner (and own Anthropic keys), owner-score cron, job facts | branches `feat/claude-owner`, `feat/coverage` |
| T28 | > | Search expansion: agent job answers, discovery, karriere.at home office, DEVjobs.at, careers pages | `feat/search-expansion`, `feat/coverage` |
| T29 | > | Conversion: company brief, interview prep | `feat/conversion` |
| T30 | > | Local scheduler (systemd user timers), per-run fetch threshold, cron locks | `feat/coverage` |
| T32 | > | More sources: JOIN fix, EURES, 4dayweek.io, remote-company list, Jooble country host | `feat/more-sources` |
| T34 | > | Letter style from the candidate's rules, liveness check for stale jobs, owner autopilot instead of the Review deck | `feat/letter-style`, `feat/stale-jobs`, `feat/autopilot` |
| T33 | > | Ideas from career-ops, job-agent, ResumeSkills: posting guard, scam signs, replies by score, unknown sub-scores, role clarity, fact-guard verbs and titles, requirement quotes, Austrian pay, saved answers, story gaps and debriefs | `feat/career-ops-ideas` |
| T31 | > | Austria coverage: re-check old matches, recruiter reposts, local runner + DEVjobs fix, WeAreDevelopers, Austrian seed boards watched, Claude spend | `feat/austria-coverage` |

## §B Bug log

| id | date | cause | fix | invariant |
|---|---|---|---|---|
| B1 | 2026-10-11 | `@types/node` ^20 clashed with vitest's peer deps, so `npm install` failed without `--legacy-peer-deps` | bumped to ^22 (bb53ab0) | — |
| B2 | 2026-10-11 | the webhook route read the body before grammY, so every Telegram update failed | pass the request straight to grammY (5de647a) | — (pitfall in `AGENTS.md`) |
| B3 | 2026-10-11 | not stated; a bundle of fixes | dropped OpenRouter, explicit email-sent state, removed Telegram MainButton, instant tab navigation, PWA, theme (905e3ef) | — |
| B4 | 2026-10-12 | `pdf-parse` needs a pdf.js worker and canvas that Vercel didn't bundle, so CV upload failed | `unpdf` in `lib/pdf.ts`, clearer errors (aca2643) | — |
| B5 | 2026-12-03 | FFG's careers page (www.ffg.at/karriere) only links a Haufe Umantis portal, so the careers reader found 0 jobs | its entry reads `karriere.ffg.at/Jobs/1`; Umantis list shape tested | V34 (`lib/sources/careers.test.ts`) |
| B6 | 2026-12-03 | DEVjobs.at rows were labelled by keyword, so "frontend" and "javascript" made two rows for the JavaScript page | `scraperSpecs`: one row per page (`pageKey`, `anyCity`); older rows for the same page are switched off | V34 (`lib/scrapers/scrapers.test.ts`) |
| B7 | 2026-12-03 | the pre-filter missed German web titles ("Softwareentwickler für Webanwendungen", bare "SoftwareentwicklerIn") | `germanWebTitle` passes them for web profiles; Embedded/C++/SAP/Java/.NET-only stay out; `RULES_VERSION` bumped | V35 (`lib/jobs/prefilter.test.ts`) |
| B8 | 2026-12-03 | the new per-page DEVjobs.at rows (B6) saw only jobs the old, switched-off rows held, so they stored 0 and the owner's pool (`profile.sourceIds`) showed none | ingest moves such copies onto the live source (`pickAdoptions`) | V3 (`lib/jobs/ingest.test.ts`) |
| B9 | 2026-12-03 | StepStone.at never answers Vercel (all 6 rows timed out after 45 s, 0 jobs ever); the same page loads in under 1 s from a home connection | `scrape:stepstone` joins `LOCAL_SCRAPE_TYPES`; ingest and fetch-jobs skip local types | V34 (`lib/agent/local-sources.test.ts`) |
| B10 | 2026-12-03 | JSearch: 7 requests gave 3 jobs. Queries were narrow (target-role phrasings like "product designer + frontend" in "Vienna, Austria", past week), 2 slots used 90 of 200 requests, and unknown mirror hosts (jobs.lilylifestyle.co.uk) ranked as the employer's site, above LinkedIn | slots from the monthly limit, city/country alternation, cleaned keywords, `date_posted` per rotation, even pace, mirror rank 0 | V32 (`lib/sources/jsearch.test.ts`) |
| B11 | 2026-12-03 | JOIN returned 0 jobs without an error: company pages no longer carry `__NEXT_DATA__` (jobs moved to `<script id="island-page-data">`), and `verify-seed.mjs` had no `join` check, so JOIN candidates never reached `seed.json` | parse `pageData.jobs` + job pages (`parseJoinPage`, `parseJoinJob`), throw when the data block is missing, `join` case in `verify-seed.mjs` | V38 (`lib/sources/join.test.ts`) |
