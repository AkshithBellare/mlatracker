/**
 * Zod schemas for every record in data/ and every endpoint in api/v1/.
 * Source of truth for the JSON Schema in schema/generated/ and api/v1/types.d.ts.
 * Baseline from AGENT_BRIEF_BACKEND.md §4. Fields may be added, never removed.
 */
import { z } from 'zod';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');
/** Datetimes always carry the IST offset. */
const isoDateTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?\+05:30$/, 'expected YYYY-MM-DDTHH:MM[:SS]+05:30');
const dateOrDateTime = z.union([isoDate, isoDateTime]);
const slug = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'lowercase-kebab-case');
const inr = z.number().nonnegative();

export const Bilingual = z.object({ en: z.string().min(1), kn: z.string().min(1).optional() });

export const SourceKind = z.enum(['news', 'govt', 'affidavit', 'assembly', 'official_social', 'tender', 'rti', 'other']);
export const Source = z.object({
  url: z.string().url().regex(/^https:\/\//),
  publisher: z.string().min(1),
  title: z.string().optional(),
  published: dateOrDateTime.optional(),
  accessed: isoDate,
  archived_url: z.string().url().optional(),
  kind: SourceKind,
  /** Set by check-links.ts. When "dead", the frontend should link to archived_url. */
  link_status: z.enum(['ok', 'dead']).optional(),
  link_checked: isoDate.optional(),
});
const sources = z.array(Source).min(1, 'every record needs at least one source');

/** Who is speaking in a claim: an official record, or the MLA's own statement as reported. */
export const ClaimBasis = z.enum(['official_record', 'mla_statement', 'news_report']);

const reviewed = { updated: isoDate, verified_by: z.string().min(1) };

// ---------------------------------------------------------------- profile
export const Photo = z.object({
  url: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  license: z.string(),
  credit: z.string(),
  source_url: z.string().url(),
  og_url: z.string().optional(),
});

export const OfficialLink = z.object({
  kind: z.enum(['facebook', 'x', 'instagram', 'youtube', 'website', 'assembly', 'other']),
  url: z.string().url(),
  /** How we confirmed the account is his and official. */
  verified_how: z.string().min(1),
});

export const Profile = z.object({
  name: Bilingual,
  name_as_in_affidavit: z.string().optional(),
  party: z.string(),
  party_short: z.string().optional(),
  constituency: z.object({ name: Bilingual, number: z.number().int().optional(), district: z.string(), state: z.string() }),
  assembly: z.string().optional(),
  term_start: isoDate,
  term_end_expected: isoDate,
  photo: Photo.optional(),
  education: z.string().optional(),
  profession: z.string().optional(),
  born: z.string().optional(),
  official_links: z.array(OfficialLink),
  sources,
  ...reviewed,
});

export const Office = z.object({
  address: z.string().optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  phone_official: z.string().optional(),
  email_official: z.string().email().optional(),
  janata_darshan: z.array(
    z.object({
      weekday: z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']),
      start: z.string().regex(/^\d{2}:\d{2}$/),
      end: z.string().regex(/^\d{2}:\d{2}$/),
      note: z.string().optional(),
    }),
  ),
  exceptions: z.array(z.object({ from: isoDate, to: isoDate, reason: z.string() })),
  /** Plain-language note for the frontend when fields are unknown. */
  note: Bilingual.optional(),
  sources,
  ...reviewed,
});

// ---------------------------------------------------------------- elections
export const Election = z.object({
  year: z.number().int(),
  level: z.enum(['assembly', 'lok_sabha', 'local_body', 'other']),
  constituency: z.string(),
  party: z.string(),
  votes: z.number().int().nonnegative().optional(),
  vote_share_pct: z.number().min(0).max(100).optional(),
  margin: z.number().int().optional(),
  result: z.enum(['won', 'lost']),
  runner_up: z.object({ name: z.string(), party: z.string(), votes: z.number().int().optional() }).optional(),
  total_votes_polled: z.number().int().optional(),
  sources,
  ...reviewed,
});

export const Affidavit = z.object({
  year: z.number().int(),
  election: z.string(),
  total_assets_inr: inr.optional(),
  total_liabilities_inr: inr.optional(),
  declared_cases: z.number().int().nonnegative().optional(),
  /** Exactly as declared. No commentary. */
  cases_detail: z
    .array(z.object({ status: z.enum(['pending', 'convicted']), sections: z.array(z.string()), court: z.string().optional(), fir: z.string().optional(), charges_framed: z.boolean().optional() }))
    .optional(),
  education_declared: z.string().optional(),
  profession_declared: z.string().optional(),
  age_declared: z.number().int().optional(),
  source_pdf: z.string().url().optional(),
  /** Why source_pdf is missing, if it is. */
  source_pdf_note: z.string().optional(),
  sources,
  ...reviewed,
});

// ---------------------------------------------------------------- projects
export const ProjectCategory = z.enum(['roads', 'water', 'health', 'education', 'agriculture', 'power', 'transport', 'housing', 'governance', 'culture', 'other']);
export const ProjectStatus = z.enum(['proposed', 'announced', 'sanctioned', 'tendered', 'in_progress', 'completed', 'stalled']);
export const Milestone = z.object({
  stage: z.enum(['proposed', 'announced', 'sanctioned', 'tendered', 'work_started', 'progress_update', 'completed', 'inaugurated', 'stalled', 'other']),
  date: isoDate,
  note: z.string().optional(),
  basis: ClaimBasis,
  sources,
});
export const Project = z.object({
  slug,
  title: Bilingual,
  summary: Bilingual.optional(),
  category: ProjectCategory,
  location: z.object({ name: z.string(), place_id: z.string().optional(), lat: z.number().optional(), lng: z.number().optional() }),
  status: ProjectStatus,
  progress_pct: z.number().min(0).max(100).optional(),
  budget_inr: inr.optional(),
  /** Whether budget_inr comes from an official record or the MLA's own statement. */
  budget_basis: ClaimBasis.optional(),
  funding: z.enum(['mla_lad', 'state', 'central', 'mixed', 'csr', 'unknown']),
  scheme: z.string().optional(),
  department: z.string().optional(),
  contractor: z.string().optional(),
  expected_completion: z.string().optional(),
  mla_role: z.enum(['announced', 'sanctioned_via_mla', 'inaugurated', 'laid_foundation', 'raised_in_assembly', 'proposed', 'other']),
  milestones: z.array(Milestone).min(1),
  photos: z.array(z.object({ url: z.string(), caption: z.string(), date: isoDate, license: z.string(), credit: z.string() })).optional(),
  related_news: z.array(z.string()).optional(),
  sources,
  ...reviewed,
});

// ---------------------------------------------------------------- promises
export const PromiseStatus = z.enum(['delivered', 'in_progress', 'partially_delivered', 'not_started', 'stalled', 'unclear']);
export const PromiseRecord = z.object({
  id: slug,
  text: Bilingual,
  made_on: isoDate,
  made_where: z.enum(['manifesto', 'speech', 'interview', 'assembly', 'social', 'other']),
  category: ProjectCategory,
  status: PromiseStatus,
  evidence: z.array(Source),
  last_reviewed: isoDate,
  related_projects: z.array(slug).optional(),
  mla_response: z.object({ text: z.string(), date: isoDate, source: Source }).optional(),
  sources,
  ...reviewed,
});

// ---------------------------------------------------------------- events
export const EventType = z.enum(['janata_darshan', 'inauguration', 'foundation_stone', 'assembly_session', 'public_meeting', 'review_meeting', 'cultural_religious', 'other']);
export const EventRecord = z.object({
  slug,
  title: Bilingual,
  type: EventType,
  start: dateOrDateTime,
  end: dateOrDateTime.optional(),
  all_day: z.boolean().optional(),
  /** Individual sitting days for multi-day assembly sessions. */
  sitting_days: z.array(isoDate).optional(),
  venue: z.object({ name: z.string(), address: z.string().optional(), place_id: z.string().optional(), lat: z.number().optional(), lng: z.number().optional() }),
  is_public: z.literal(true),
  status: z.enum(['scheduled', 'happened', 'cancelled', 'postponed']),
  outcome: Bilingual.optional(),
  related_projects: z.array(slug).optional(),
  sources,
  ...reviewed,
});

// ---------------------------------------------------------------- news
export const NewsItem = z.object({
  ...reviewed, sources,
  id: z.string().regex(/^[0-9a-f]{40}$/),
  title: z.string().min(1),
  url: z.string().url(),
  canonical_url: z.string().url(),
  publisher: z.string(),
  lang: z.enum(['en', 'kn']),
  published: isoDateTime,
  fetched: isoDateTime,
  excerpt: z.string().optional(),
  topics: z.array(z.string()),
  confidence: z.number().min(0).max(1),
  via: z.enum(['google_news', 'publisher_rss', 'publisher_sitemap', 'publisher_api', 'manual']).optional(),
  related_projects: z.array(z.string()).optional(),
  related_events: z.array(z.string()).optional(),
});

// ---------------------------------------------------------------- record
export const Attendance = z.object({ ...reviewed, session_name: z.string(), from: isoDate, to: isoDate, days_present: z.number().int().optional(), days_sitting: z.number().int().optional(), attendance_pct: z.number().min(0).max(100).optional(), state_average_pct: z.number().min(0).max(100).optional(), sources });
export const Question = z.object({ ...reviewed, date: isoDate, session: z.string(), type: z.enum(['starred', 'unstarred', 'unknown']), subject: Bilingual, department: z.string().optional(), topic: z.string(), answer_url: z.string().url().optional(), sources });
export const Debate = z.object({
  ...reviewed, date: isoDate, session: z.string(), subject: Bilingual, topic: z.string(),
  summary: z.union([z.string(), Bilingual]).optional(),
  video_url: z.string().url().optional(),
  excerpt: z.object({
    original_kn: z.string().min(1),
    translation_en: z.string().min(1).optional(),
    source_url: z.string().url(),
    unedited: z.boolean().optional(),
  }).optional(),
  sources,
}).refine(record => !record.excerpt || record.sources.some(source => source.url === record.excerpt?.source_url), {
  path: ['excerpt', 'source_url'],
  message: 'excerpt must cite a source from this record',
}).refine(record => !record.video_url || record.sources.some(source => source.url === record.video_url), {
  path: ['video_url'],
  message: 'video must cite a source from this record',
});
export const LadFund = z.object({ ...reviewed, fy: z.string().regex(/^\d{4}-\d{2}$/), allocated_inr: inr.optional(), sanctioned_inr: inr.optional(), released_inr: inr.optional(), spent_inr: inr.optional(), works_count: z.number().int().optional(), sources });
export const Committee = z.object({ ...reviewed, name: Bilingual, role: z.string(), from: isoDate.optional(), to: isoDate.optional(), sources });
/** A record file holds the items plus an availability note when nothing is published. */
const recordFile = <T extends z.ZodTypeAny>(item: T) =>
  z.object({ available: z.boolean(), note: z.string().optional(), pending_rti: z.boolean().optional(), items: z.array(item) });
export const AttendanceFile = recordFile(Attendance);
export const QuestionsFile = recordFile(Question);
export const DebatesFile = recordFile(Debate);
export const LadFundFile = recordFile(LadFund);
export const CommitteesFile = recordFile(Committee);

// ---------------------------------------------------------------- facts, corrections
export const Fact = z.object({ slug, text: Bilingual, category: z.enum(['background', 'career', 'assembly', 'other']), sources, ...reviewed });
export const Correction = z.object({ ...reviewed, sources, date: isoDate, item_ref: z.string(), what_changed: z.string(), reason: z.string(), reported_by: z.enum(['citizen', 'mla_office', 'editor']) });
export const CorrectionsFile = z.object({ corrections: z.array(Correction) });

// ---------------------------------------------------------------- config
export const NewsQueries = z.object({
  name_markers: z.array(z.string()).min(1),
  positive_markers: z.array(z.string()),
  negative_markers: z.array(z.string()),
  queries: z.array(z.object({ q: z.string(), langs: z.array(z.enum(['en', 'kn'])) })),
  thresholds: z.object({ publish: z.number(), review: z.number() }),
  /** Google News RSS search is disallowed by news.google.com/robots.txt; stays off unless that changes. */
  google_news_rss: z.boolean().default(false),
  /** Ignore sitemap entries older than this. */
  max_age_days: z.number().int().positive().default(7),
});
export const SourcesConfig = z.object({
  publishers: z.array(z.object({ name: z.string(), domains: z.array(z.string()), lang: z.enum(['en', 'kn', 'mixed']), local: z.boolean(), rss: z.array(z.string().url()).optional(), sitemaps: z.array(z.string().url()).optional(), wordpress_posts: z.array(z.string().url()).optional(), logo_abbr: z.string(), color: z.string(), notes: z.string().optional() })),
});
export const TopicsConfig = z.object({ topics: z.array(z.object({ id: z.string(), label: Bilingual, en: z.array(z.string()), kn: z.array(z.string()) })) });
export const PlacesConfig = z.object({ places: z.array(z.object({ id: z.string(), name: Bilingual, kind: z.enum(['town', 'hobli', 'gram_panchayat', 'village', 'other']), taluk: z.string().optional(), lat: z.number().optional(), lng: z.number().optional(), aliases: z.array(z.string()).optional(), source: z.string().optional() })) });
export const AssemblyConfig = z.object({ session_months: z.array(z.number().int().min(1).max(12)), daily_during_session: z.boolean() });

// ---------------------------------------------------------------- review queue
export const ReviewCandidate = z.object({
  id: z.string(),
  kind: z.enum(['news', 'project', 'project_milestone', 'event', 'promise_update', 'question', 'tender']),
  found: isoDateTime,
  found_by: z.string(),
  headline: z.string(),
  why: z.string(),
  quote: z.string().optional(),
  sources: sources.optional(),
  source: Source,
  /** Ready-to-paste YAML for data/ (a human edits and moves it). */
  suggested_yaml: z.string().optional(),
  suggested_path: z.string().optional(),
  status: z.enum(['unverified']),
});
export const ReviewFile = z.object({ generated: isoDateTime.optional(), items: z.array(ReviewCandidate) });

// ---------------------------------------------------------------- API endpoints (api/v1)
const statusCounts = z.record(z.string(), z.number().int());
export const ApiMeta = z.object({
  next_public_appearance: EventRecord.nullable(),
  schema_version: z.literal(1),
  version: z.string(),
  generated_at: isoDateTime,
  last_updated: z.object({ news: z.string().nullable(), projects: z.string().nullable(), events: z.string().nullable(), promises: z.string().nullable(), record: z.string().nullable(), profile: z.string().nullable() }),
  counts: z.object({
    projects_total: z.number().int(),
    projects_by_status: statusCounts,
    projects_new_30d: z.number().int(),
    promises_total: z.number().int(),
    promises_by_status: statusCounts,
    sources_total: z.number().int(),
    days_in_office: z.number().int(),
    days_left_in_term: z.number().int(),
    funds_sanctioned_inr: z.number().nullable(),
    funds_sanctioned_basis: z.string().nullable(),
    funds_categories: z.number().int(),
    news_total: z.number().int(),
    news_new_today: z.number().int(),
    attendance_pct: z.number().nullable(),
    state_attendance_pct: z.number().nullable(),
    attendance_period: z.string().nullable(),
  }),
  endpoints: z.array(z.string()),
});
export const FacebookPosts = z.array(z.object({
  url: z.string().url().refine((value) => /^https:\/\/www\.facebook\.com\//i.test(value), 'expected a Facebook permalink'),
  published: isoDateTime.optional(),
})).max(10);
export const ApiProfile = z.object({ profile: Profile, office: Office, facts: z.array(Fact), facebook_posts: FacebookPosts.optional() });
export const ApiElections = z.object({ elections: z.array(Election), affidavits: z.array(Affidavit) });
export const ProjectSummary = Project.omit({ milestones: true, photos: true }).extend({
  source_count: z.number().int(),
  last_milestone: Milestone.omit({ sources: true }).nullable(),
});
export const ApiProjects = z.object({ projects: z.array(ProjectSummary), counts: statusCounts, total: z.number().int() });
export const ApiProjectDetail = Project.extend({ related_news_items: z.array(NewsItem) });
export const ApiPromises = z.object({ promises: z.array(PromiseRecord), counts: statusCounts, total: z.number().int() });
export const ApiEvents = z.object({ upcoming: z.array(EventRecord), past: z.array(EventRecord), next_public_appearance: EventRecord.nullable(), in_session_now: EventRecord.nullable() });
export const ApiNews = z.object({
  items: z.array(NewsItem),
  weekly_counts: z.array(z.object({ week_start: isoDate, count: z.number().int() })),
  top_sources: z.array(z.object({ publisher: z.string(), count: z.number().int(), logo_abbr: z.string().optional(), color: z.string().optional() })),
  topic_counts: z.array(z.object({ topic: z.string(), count: z.number().int() })),
  total: z.number().int(),
});
export const ApiNewsYear = z.object({ year: z.number().int(), items: z.array(NewsItem) });
export const ApiRecord = z.object({
  attendance: z.array(Attendance).nullable(),
  questions: z.array(Question).nullable(),
  debates: z.array(Debate).nullable(),
  lad_fund: z.array(LadFund).nullable(),
  committees: z.array(Committee).nullable(),
  state_averages: z.object({ attendance_pct: z.number().nullable(), sources: z.array(Source) }),
  question_topic_counts: z.array(z.object({ topic: z.string(), count: z.number().int() })),
  pending_rti: z.array(z.string()),
  notes: z.record(z.string(), z.string()),
});
export const ApiCorrections = CorrectionsFile;
export const ApiSources = z.object({ sources: z.array(Source.extend({ cited_by: z.array(z.string()) })), total: z.number().int() });

export type Source = z.infer<typeof Source>;
export type Profile = z.infer<typeof Profile>;
export type Office = z.infer<typeof Office>;
export type Election = z.infer<typeof Election>;
export type Affidavit = z.infer<typeof Affidavit>;
export type Project = z.infer<typeof Project>;
export type PromiseRecord = z.infer<typeof PromiseRecord>;
export type EventRecord = z.infer<typeof EventRecord>;
export type NewsItem = z.infer<typeof NewsItem>;
export type Fact = z.infer<typeof Fact>;
export type ReviewCandidate = z.infer<typeof ReviewCandidate>;

/** Endpoint name → schema, used by export-schema.ts and build-api.ts self-checks. */
export const API_SCHEMAS = {
  meta: ApiMeta,
  profile: ApiProfile,
  elections: ApiElections,
  projects: ApiProjects,
  'project-detail': ApiProjectDetail,
  promises: ApiPromises,
  events: ApiEvents,
  news: ApiNews,
  'news-year': ApiNewsYear,
  record: ApiRecord,
  corrections: ApiCorrections,
  sources: ApiSources,
} as const;

/** data/ record schemas, also exported as JSON Schema. */
export const DATA_SCHEMAS = {
  source: Source,
  profile: Profile,
  office: Office,
  election: Election,
  affidavit: Affidavit,
  project: Project,
  promise: PromiseRecord,
  event: EventRecord,
  'news-item': NewsItem,
  fact: Fact,
  correction: Correction,
  'review-file': ReviewFile,
} as const;
