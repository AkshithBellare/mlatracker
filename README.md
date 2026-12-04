# What's My MLA Doing?

Static data backend for the Puttur MLA record on putturcity.com/mla. Editors maintain data/, automation proposes changes in review/, and the compiler emits api/v1/. Start with the [frontend contract](docs/DATA_CONTRACT.md), [research report](docs/RESEARCH_REPORT.md) and [editor guide](docs/MANUAL_UPDATES.md).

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
| validate | Validate records, references and changes against the Git base |
| typecheck / test | Check TypeScript / run offline Vitest |
| build:api / export:schema | Generate endpoint payloads and feeds / publish schemas and declarations |

Use --dry-run for a preview. Network readers may still perform lookups. Extraction skips paid calls in preview. No credentials are needed for a local build.

## GitHub setup

Enable Pages with **GitHub Actions** as its source. Permit the update workflows to write data, create issues and open pull requests. Protect editorial merges with human review. Confirm branch rules permit the daily news writer and the workflow that refreshes generated API files. Enable Issues for the manual-check and broken-link notices, and allow GitHub Actions to create pull requests. Scheduled runs use UTC. Manual runs default to the dry_run input. First review the seed records marked unreviewed and the archive coverage in the report.

Configure optional backend secrets FRONTEND_REPO (AkshithBellare/putturcity) and FRONTEND_DISPATCH_TOKEN (target-repository contents write permission for repository dispatch). Set MLA_API_BASE in the frontend repository to the deployed URL ending in /mlatracker/api/v1. Its sync workflow copies the validated files and Vercel redeploys. For owner-approved paid extraction only, set both the ANTHROPIC_API_KEY secret and the EXTRACTION_MODEL variable to an enabled model ID. With either absent extraction skips.
