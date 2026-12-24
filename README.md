# What's My MLA Doing?

Static data backend for the Puttur MLA record on putturcity.com/mla. Editors maintain data/, automation publishes validated news and queues everything uncertain in review/, and the compiler emits api/v1/. Start with the [frontend contract](docs/DATA_CONTRACT.md), [research report](docs/RESEARCH_REPORT.md) and [editor guide](docs/MANUAL_UPDATES.md).

## Local setup

Use a current Node 22 patch and pnpm 10.12.1. Run pnpm install --frozen-lockfile, then pnpm typecheck, pnpm validate, pnpm build:api, pnpm export:schema and pnpm test. Tests use saved fixtures and local data.

| Command (prefix with pnpm) | Purpose |
|---|---|
| fetch:news | Discover news from enabled publisher feeds and queue uncertain matches |
| add:news --file=entries.json | Import manually checked news |
| fetch:assembly | Compare KLA document links with the saved baseline |
| fetch:tenders | Print the manual KPPP checklist, or pass --import=file.csv |
| extract:candidates | Optional excerpt-based draft extraction |
| archive:sources | Resolve or request Wayback captures. Use --no-save for lookup only |
| check:links | Check cited URLs and generate the dead-link report |
| review:summary | Print candidate evidence and suggested edits |
| guard:automated | Check that pending data changes are ones automation may publish |
| validate | Validate records, references and changes against the Git base |
| typecheck / test | Check TypeScript / run offline Vitest |
| build:api / export:schema | Generate endpoint payloads and feeds / publish schemas and declarations |

Use --dry-run for a preview. Network readers may still perform lookups. Extraction skips paid calls in preview. No credentials are needed for a local build.

## GitHub setup

Enable Pages with **GitHub Actions** as its source, and enable Issues. The workflows declare the write access they need, so main must accept pushes from GitHub Actions. They never open pull requests. Scheduled runs use UTC. Manual runs default to the dry_run input, so untick it to publish.

### What the scheduled jobs publish

| Workflow | Pushed to main | Reported as an issue |
|---|---|---|
| news-daily | Matching news at or above the publish threshold in data/config/news-queries.yaml, and archive links | News that needs a check, and possible projects |
| assembly-weekly (daily in session months) | The list of Assembly documents already seen | New documents, or one open manual checklist while the KLA site blocks the collector |
| links-weekly | Link status of cited sources | Dead links |
| facebook-daily | Post links | Nothing |

Before each news, Assembly or links push, pnpm validate and pnpm guard:automated must pass. The guard stands in for the earlier human review. It rejects any change to a project, promise, event, fact or Assembly record other than archive and link metadata, any edit to or removal of published news, and any new news item that scores below the threshold or contains allegation wording. Unverified candidates are kept in review/, which the API never reads. Nobody reads a news headline before it appears, so correct or remove a wrong match by editing data/news/ on main.

A push that changes data/ starts build-publish.yml, which validates again, refreshes api/v1 and deploys Pages.

Configure optional backend secrets FRONTEND_REPO (AkshithBellare/putturcity) and FRONTEND_DISPATCH_TOKEN (target-repository contents write permission for repository dispatch). Set MLA_API_BASE in the frontend repository to the deployed URL ending in /mlatracker/api/v1. Its sync workflow copies the validated files and Vercel redeploys. Without the dispatch secrets the frontend still syncs twice a day, at 06:30 and 19:30 IST. For owner-approved paid extraction only, set both the ANTHROPIC_API_KEY secret and the EXTRACTION_MODEL variable to an enabled model ID. With either absent extraction skips.
