# Puttur MLA static API v1

Fetch UTF-8 files relative to MLA_API_BASE, typically https://akshithbellare.github.io/mlatracker/api/v1/. Each JSON response is an object. Accept schema_version 1. Check required keys before replacing a cached copy. Field-level types, required fields, enums and nested objects are in the linked draft-07 schemas and [generated TypeScript declarations](../api/v1/types.d.ts). English text is required in bilingual objects. Fall back to en when kn is absent.

| Path and live-shaped example in the repository | Envelope and use | Schema |
|---|---|---|
| [meta.json](../api/v1/meta.json) | schema_version, version, generated_at, last_updated, counts, endpoints, next_public_appearance | [Meta](../api/v1/schema/meta.schema.json) |
| [profile.json](../api/v1/profile.json) | profile, office, facts, optional facebook_posts. Official links and photo are inside profile | [Profile response](../api/v1/schema/profile.schema.json) |
| [elections.json](../api/v1/elections.json) | elections and affidavits arrays, newest election first | [Elections](../api/v1/schema/elections.schema.json) |
| [projects.json](../api/v1/projects.json) | projects, counts by status, total. Summaries include last_milestone and source_count | [Project list](../api/v1/schema/projects.schema.json) |
| [projects/SLUG.json](../api/v1/projects/puttur-government-medical-college.json) | Full project at the root, with ordered milestones, sources and related_news_items | [Project detail](../api/v1/schema/project-detail.schema.json) |
| [promises.json](../api/v1/promises.json) | promises, counts by status, total. Each promise has its evidence and last review date | [Promises](../api/v1/schema/promises.schema.json) |
| [events.json](../api/v1/events.json) | upcoming through 90 days, past through 365 days, nullable next_public_appearance and in_session_now | [Events](../api/v1/schema/events.schema.json) |
| [news.json](../api/v1/news.json) | items (latest 200 by publication), total, weekly_counts (12 Monday-start weeks), top_sources, topic_counts | [News](../api/v1/schema/news.schema.json) |
| [news/YYYY.json](../api/v1/news/2023.json) | year and all items published in that year | [Annual archive](../api/v1/schema/news-year.schema.json) |
| [record.json](../api/v1/record.json) | attendance, questions, debates, lad_fund, committees, state_averages, question_topic_counts, pending_rti, notes | [Assembly record](../api/v1/schema/record.schema.json) |
| [corrections.json](../api/v1/corrections.json) | corrections array. Current payload is `{"corrections":[]}` | [Corrections](../api/v1/schema/corrections.schema.json) |
| [sources.json](../api/v1/sources.json) | sources deduplicated by original URL, cited_by references and total | [Source directory](../api/v1/schema/sources.schema.json) |
| [events.ics](../api/v1/events.ics) | RFC 5545 public calendar, event slug as stable UID prefix. Assembly sitting days are represented as all-day recurrences | iCalendar text |
| [feed.xml](../api/v1/feed.xml) | RSS 2.0, up to 100 news and project milestone entries | RSS XML |

News and Assembly records carry sources, updated and verified_by. News sources carry citation metadata alongside the existing url and canonical_url fields. Use canonical_url for identity and sources for attribution. A dead citation with archived_url can display the archived link. Preserve the original URL in the audit trail. A capture can be older than the current page. News fetched dates describe collection, and published dates describe reporting. Records marked verified_by = unreviewed still require human editorial sign-off.

## Homepage and detail pages

| Screen element | Fields and rendering |
|---|---|
| Hero identity, seat, party, portrait | profile.profile.name, constituency, party, photo. Without photo show the monogram. With photo show credit and licence |
| Term progress | profile.profile.term_start, term_end_expected and meta.counts.days_in_office / days_left_in_term. End date is an estimate |
| Stat tiles and freshness | meta.counts.projects_total, projects_new_30d, funds_sanctioned_inr with funds_sanctioned_basis, attendance_pct with attendance_period and state_attendance_pct, sources_total, news_total and news_new_today. last_updated is section-specific |
| Next appearance, public calendar, office card | meta.next_public_appearance or events.next_public_appearance. Null means no verified scheduled appearance. Use events.upcoming, sitting_days and profile.office.janata_darshan, exceptions and email_official for their distinct purposes |
| News digest, trend, filters | news.items, weekly_counts, top_sources, topic_counts, lang, publisher and topics |
| Projects to watch, status filters, map | projects.projects, counts and last_milestone. Use location or venue coordinates only when present. A locality pin is approximate |
| Project drawer | projects/SLUG.json supplies mla_role, milestones and their sources, budget_inr, budget_basis, optional photos and related_news_items |
| Promise tracker | promises.promises[].text, status, evidence, made_on and last_reviewed. An unclear status is a valid result |
| Attendance, funds, questions and committees | record.attendance with covered dates, state_averages, lad_fund, question_topic_counts and questions, debates, committees. Render notes for unavailable sections |
| Profile facts, timeline and elections | profile.facts, elections.elections, elections.affidavits, public event dates and dated project milestones. Affidavit declarations refer to the filing year |
| Source and correction pages | sources.sources[].cited_by and corrections.corrections |

Amounts are rupees. The sanctioned funds tile uses only budgets backed by an official sanction record. It is null when no tracked amount qualifies. Project details retain sourced statements and estimates with budget_basis. Status counts omit absent categories. Missing amounts, dates and coordinates represent unknown values. Dates use YYYY-MM-DD. Datetimes use IST (+05:30). Media paths, when supplied, resolve against the API base. Empty schedules do not imply office availability.

## Delivery

A main-branch update builds and deploys the Pages artifact. Daily news collection starts at 06:00 IST, the KLA check at 07:30 on Mondays and configured session-month days, tenders at 08:30 on Wednesdays, and links at 09:30 on Sundays. Collection times do not guarantee a new record. Editorial changes appear after approval and deployment. With both dispatch secrets configured, deployment sends repository_dispatch with event_type mla-data-updated to AkshithBellare/putturcity. Its sync-mla-data.yml reads MLA_API_BASE, checks schema_version and the required envelopes, and copies data and feeds for Vercel. It also supports manual sync and a scheduled fallback.

## Facebook updates

The backend includes up to ten public Facebook post and Reel permalinks in `profile.json` under `facebook_posts`, newest first. Each API-fetched row has an IST publication timestamp. The initial four manually captured rows have permalinks only. The overview shows the three newest available posts. The dedicated MLA Posts page (`/mla/posts`) loads up to ten embeds as they approach the viewport, separate from MLA News, and keeps a direct link for each post.

The `Refresh MLA Facebook posts` workflow is scheduled daily at 06:15 IST and supports a manual dry run. It uses the published-posts and video-reels Graph API endpoints for Page `1528166434074762`. Changed snapshots flow through the existing API publication and frontend sync. API failures leave the last saved list in place and fail the Facebook job independently of the daily news collection.

For automatic refresh, someone with authorized access to Rai’s Facebook Page should use [Meta’s Graph API Explorer](https://developers.facebook.com/tools/explorer/) with a Meta app to test a Page access token. Test `/1528166434074762/published_posts?fields=id,created_time,permalink_url,is_hidden,privacy&limit=25` and `/1528166434074762/video_reels?fields=id,created_time&limit=25` with `pages_read_engagement` and any additional permissions Meta prompts for. For a Page the app does not manage, Meta offers [Page Public Content Access](https://developers.facebook.com/docs/resp-plat-initiatives/appreview/tutorial/rejection-guide/) through App Review. Verify Reel access separately before relying on that route. Store the working token as the backend repository's GitHub Actions secret `MLA_FACEBOOK_PAGE_TOKEN`. The workflow needs no frontend credentials, and the secret stays out of the API output.
