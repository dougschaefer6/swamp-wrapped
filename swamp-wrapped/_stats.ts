/**
 * Pure aggregation for Swamp Wrapped. Nothing here does I/O: the model feeds
 * it the JSON that `swamp ... --json` and the Swamp Club profile API return,
 * so every number on the page can be tested against captured fixtures.
 */

/** One method run, as `swamp behavior history search --json` lists it. */
export interface MethodRun {
  id?: string;
  modelName: string;
  type: string;
  methodName: string;
  status: string;
  startedAt: string;
  durationMs?: number | null;
}

/** One workflow run, as `swamp workflow history search --json` lists it. */
export interface WorkflowRun {
  runId?: string;
  /** Which repository the run came from, when several are merged. */
  repo?: number;
  workflowName: string;
  status: string;
  startedAt: string;
  duration?: number | null;
  triggerSource?: string | null;
}

/** A name with a count, the shape of every top-N list on the page. */
export interface Ranked {
  name: string;
  count: number;
  /** Optional second label, such as a behavior's type. */
  detail?: string;
}

/** Local calendar parts of an instant in the chosen time zone. */
interface LocalParts {
  year: number;
  month: number; // 1-12
  day: string; // YYYY-MM-DD
  hour: number; // 0-23
  weekday: number; // 0 = Monday
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/**
 * Build a converter from ISO timestamps to local calendar parts. Formatters
 * are expensive, so one is made per call and reused for every run.
 */
export function localizer(timeZone: string): (iso: string) => LocalParts {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
    weekday: "short",
  });
  return (iso: string) => {
    const parts: Record<string, string> = {};
    for (const p of fmt.formatToParts(new Date(iso))) parts[p.type] = p.value;
    const year = Number(parts.year);
    const month = Number(parts.month);
    return {
      year,
      month,
      day: `${parts.year}-${parts.month}-${parts.day}`,
      hour: Number(parts.hour) % 24,
      weekday: Math.max(0, WEEKDAYS.indexOf(parts.weekday)),
    };
  };
}

/** Count occurrences and return the top `n`, largest first, ties by name. */
export function topN(
  counts: Map<string, number>,
  n: number,
  detail?: Map<string, string>,
): Ranked[] {
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n)
    .map(([name, count]) => {
      const d = detail?.get(name);
      return d ? { name, count, detail: d } : { name, count };
    });
}

function bump(m: Map<string, number>, k: string, by = 1): void {
  m.set(k, (m.get(k) ?? 0) + by);
}

/** The collective of a type such as `@swamp/aws/ec2`, or "built-in". */
export function collectiveOf(type: string): string {
  const m = /^@([^/]+)\//.exec(type);
  return m ? `@${m[1]}` : "built-in";
}

/**
 * The longest run of consecutive calendar days in a set of `YYYY-MM-DD`
 * strings, with its first and last day.
 */
export function longestStreak(
  days: Iterable<string>,
): { days: number; start: string | null; end: string | null } {
  const sorted = [...new Set(days)].sort();
  let best = {
    days: 0,
    start: null as string | null,
    end: null as string | null,
  };
  let runStart = 0;
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0) {
      const prev = Date.parse(`${sorted[i - 1]}T00:00:00Z`);
      const cur = Date.parse(`${sorted[i]}T00:00:00Z`);
      if (cur - prev !== 86_400_000) runStart = i;
    }
    const len = i - runStart + 1;
    if (len > best.days) {
      best = { days: len, start: sorted[runStart], end: sorted[i] };
    }
  }
  return best;
}

/** Everything the page says about the local repository's year. */
export interface LocalStats {
  methodRuns: number;
  methodSucceeded: number;
  methodFailed: number;
  computeMs: number;
  workflowRuns: number;
  workflowSucceeded: number;
  workflowFailed: number;
  workflowMs: number;
  distinctBehaviors: number;
  distinctTypes: number;
  topBehaviors: Ranked[];
  topMethods: Ranked[];
  topTypes: Ranked[];
  topCollectives: Ranked[];
  topWorkflows: Ranked[];
  byMonth: Array<{ month: number; methodRuns: number; workflowRuns: number }>;
  byHour: number[];
  byWeekday: Array<{ day: string; count: number }>;
  busiestDay: { date: string; count: number } | null;
  activeDays: number;
  longestStreak: { days: number; start: string | null; end: string | null };
  firstRun: { at: string; behavior: string; method: string } | null;
  longestWorkflowRun: { name: string; durationMs: number; at: string } | null;
  comeback: { name: string; failures: number; recoveredAt: string } | null;
  triggerSources: Ranked[];
}

/** This extension's own type and workflow: a wrap never counts itself. */
export const SELF = "@dougschaefer/swamp-wrapped";

/**
 * Aggregate one calendar year of local method and workflow runs. Runs outside
 * `year` (in `timeZone`), and swamp-wrapped's own runs, are ignored.
 */
export function aggregateLocal(
  methodRuns: MethodRun[],
  workflowRuns: WorkflowRun[],
  year: number,
  timeZone: string,
): LocalStats {
  const at = localizer(timeZone);
  const behaviors = new Map<string, number>();
  const behaviorType = new Map<string, string>();
  const methods = new Map<string, number>();
  const types = new Map<string, number>();
  const collectives = new Map<string, number>();
  const workflows = new Map<string, number>();
  const triggers = new Map<string, number>();
  const perDay = new Map<string, number>();
  const byMonth = Array.from({ length: 12 }, (_, i) => ({
    month: i + 1,
    methodRuns: 0,
    workflowRuns: 0,
  }));
  const byHour = new Array<number>(24).fill(0);
  const byWeekday = new Array<number>(7).fill(0);

  let mOk = 0, mFail = 0, computeMs = 0, mCount = 0;
  let first: { at: string; behavior: string; method: string } | null = null;

  const seenRuns = new Set<string>();
  for (const r of methodRuns) {
    if (!r.startedAt || r.type === SELF) continue;
    if (r.id) {
      if (seenRuns.has(r.id)) continue;
      seenRuns.add(r.id);
    }
    const p = at(r.startedAt);
    if (p.year !== year) continue;
    mCount++;
    if (r.status === "succeeded") mOk++;
    else if (r.status === "failed") mFail++;
    computeMs += Math.max(0, r.durationMs ?? 0);
    bump(behaviors, r.modelName);
    behaviorType.set(r.modelName, r.type);
    bump(methods, `${r.modelName} · ${r.methodName}`);
    bump(types, r.type);
    bump(collectives, collectiveOf(r.type));
    bump(perDay, p.day);
    byMonth[p.month - 1].methodRuns++;
    byHour[p.hour]++;
    byWeekday[p.weekday]++;
    if (!first || r.startedAt < first.at) {
      first = { at: r.startedAt, behavior: r.modelName, method: r.methodName };
    }
  }

  let wOk = 0, wFail = 0, workflowMs = 0, wCount = 0;
  let longest: { name: string; durationMs: number; at: string } | null = null;
  const wfChrono: WorkflowRun[] = [];
  for (const r of workflowRuns) {
    if (r.workflowName === SELF) continue;
    if (r.runId) {
      if (seenRuns.has(r.runId)) continue;
      seenRuns.add(r.runId);
    }
    if (!r.startedAt) continue;
    const p = at(r.startedAt);
    if (p.year !== year) continue;
    wCount++;
    if (r.status === "succeeded") wOk++;
    else if (r.status === "failed") wFail++;
    const d = Math.max(0, r.duration ?? 0);
    workflowMs += d;
    bump(workflows, r.workflowName);
    bump(triggers, r.triggerSource || "manual");
    bump(perDay, p.day);
    byMonth[p.month - 1].workflowRuns++;
    if (!longest || d > longest.durationMs) {
      longest = { name: r.workflowName, durationMs: d, at: r.startedAt };
    }
    wfChrono.push(r);
  }

  // The comeback: the workflow that failed the most times in a row before
  // it finally succeeded.
  wfChrono.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  // Keyed per repository: two repositories can each have a "deploy", and one
  // failing must not pair with the other succeeding.
  const wfKey = (r: WorkflowRun) => `${r.repo ?? 0}\u0000${r.workflowName}`;
  const streakFails = new Map<string, number>();
  let comeback: LocalStats["comeback"] = null;
  for (const r of wfChrono) {
    if (r.status === "failed") {
      bump(streakFails, wfKey(r));
    } else if (r.status === "succeeded") {
      const f = streakFails.get(wfKey(r)) ?? 0;
      if (f >= 2 && (!comeback || f > comeback.failures)) {
        comeback = {
          name: r.workflowName,
          failures: f,
          recoveredAt: r.startedAt,
        };
      }
      streakFails.set(wfKey(r), 0);
    }
  }

  let busiest: LocalStats["busiestDay"] = null;
  for (const [date, count] of perDay) {
    if (!busiest || count > busiest.count) busiest = { date, count };
  }

  return {
    methodRuns: mCount,
    methodSucceeded: mOk,
    methodFailed: mFail,
    computeMs,
    workflowRuns: wCount,
    workflowSucceeded: wOk,
    workflowFailed: wFail,
    workflowMs,
    distinctBehaviors: behaviors.size,
    distinctTypes: types.size,
    topBehaviors: topN(behaviors, 5, behaviorType),
    topMethods: topN(methods, 5),
    topTypes: topN(types, 5),
    topCollectives: topN(collectives, 10),
    topWorkflows: topN(workflows, 5),
    byMonth,
    byHour,
    byWeekday: byWeekday.map((count, i) => ({ day: WEEKDAYS[i], count })),
    busiestDay: busiest,
    activeDays: perDay.size,
    longestStreak: longestStreak(perDay.keys()),
    firstRun: first,
    longestWorkflowRun: longest,
    comeback,
    triggerSources: topN(triggers, 5),
  };
}

/** The slice of the public Swamp Club profile that the page uses. */
export interface ClubProfile {
  username?: string;
  name?: string | null;
  memberSince?: string | null;
  canonicalScore?: number | null;
  activityScore?: number | null;
  signInStreak?: number | null;
  extensionCount?: number | null;
  labShippedCount?: number | null;
  labIssueTotal?: number | null;
  tierData?: { tierName?: string; ordinal?: number } | null;
  /** Points by where they came from (activity, extensions, issues, ...). */
  scoreSources?: Record<string, number> | null;
  collectives?: Array<{ name?: string; slug?: string; role?: string }>;
  labIssues?: Array<
    { number?: number; title?: string; type?: string; status?: string }
  >;
  stats?: {
    totalEvents?: number;
    activeDays?: number;
    firstSeen?: string;
    eventBreakdown?: Array<{
      name: string;
      total: number;
      commands?: Array<{
        name: string;
        total: number;
        subcommands?: Array<{ name: string; count: number }>;
      }>;
    }>;
  } | null;
  scoreHistory?:
    | Array<{
      date: string;
      totalScore?: number;
      totalEvents?: number;
      streak?: number;
      tierName?: string;
      tierOrdinal?: number;
    }>
    | null;
  badges?: Array<{
    name: string;
    description?: string;
    awardedAt?: string;
    exclusive?: boolean;
  }>;
  extensions?: Array<{
    name: string;
    pullCount?: number;
    grade?: string | null;
    updatedAt?: string;
  }>;
  writings?: Array<{
    title: string;
    url?: string;
    verdict?: string;
    createdAtIso?: string;
  }>;
  showcases?: Array<{ title?: string; status?: string; createdAt?: string }>;
  genesisPass?: {
    currentTier?: number;
    totalTiers?: number;
    passXp?: number;
    hasPremium?: boolean;
    challenges?: Array<{ done?: boolean }>;
  } | null;
}

/** Everything the page says about the person's Swamp Club year. */
export interface ClubStats {
  username: string;
  displayName: string | null;
  memberSince: string | null;
  tierName: string | null;
  tierOrdinal: number | null;
  score: number | null;
  scoreGained: number | null;
  totalEvents: number | null;
  eventsThisYear: number | null;
  activeDays: number | null;
  signInStreak: number | null;
  bestStreak: number | null;
  topCommands: Ranked[];
  topSubcommands: Ranked[];
  badgesThisYear: Array<
    {
      name: string;
      description: string;
      awardedAt: string;
      /** Only one member can hold it, such as "First Bog Keeper". */
      exclusive: boolean;
    }
  >;
  badgeCount: number;
  extensionsPublished: number;
  /** Pulls across the extensions the profile lists (its top five). */
  topPulls: number;
  topExtensions: Ranked[];
  gradeA: number;
  writingsThisYear: Array<{ title: string; url: string | null }>;
  showcases: number;
  showcaseTitles: string[];
  labShipped: number;
  /** Lab issues filed, all time: the profile gives no dates. */
  labFiled: number;
  /** The few most recent lab issues the profile previews. */
  labRecent: Array<
    { number: number; title: string; type: string; status: string }
  >;
  collectives: Array<{ name: string; slug: string; role: string }>;
  /**
   * Method and workflow runs started from the CLI on every machine and
   * repository the account has used, all time. Null when the profile has no
   * command breakdown.
   */
  methodInvocations: number | null;
  workflowInvocations: number | null;
  /**
   * True when the account's first recorded activity falls in the wrapped
   * year, so its all-time counts are this year's counts.
   */
  allTimeIsThisYear: boolean;
  /** Commands per calendar month of the year, from the daily history. */
  eventsByMonth: number[];
  /** The day with the most commands in the year. */
  busiestDay: { date: string; count: number } | null;
  /** Where the person sits on the leaderboards; filled in by `collect`. */
  standing: Standing | null;
  /** Score by source, all time, largest first. */
  scoreSources: Ranked[];
  /** Each new highest tier reached during the year, in order. */
  tierClimb: Array<{ tierName: string; ordinal: number; date: string }>;
  /** The tier held going into the year, or null for a first-year member. */
  tierAtStart: string | null;
  genesis:
    | {
      tier: number;
      totalTiers: number;
      xp: number;
      deedsDone: number;
      deedsTotal: number;
      premium: boolean;
    }
    | null;
}

/** A neighbour on a leaderboard. */
export interface Rival {
  username: string;
  rank: number;
  /** Points, or streak days on the streaks board. */
  value: number;
  tierName: string | null;
}

/** One board: the person's place, the board's size and the two neighbours. */
export interface BoardSpot {
  rank: number;
  total: number | null;
  value: number;
  above: Rival | null;
  below: Rival | null;
}

/** Leaderboard standing as Swamp Club reports it at collection time. */
export interface Standing {
  asOf: string;
  alltime: BoardSpot | null;
  week: BoardSpot | null;
  streaks: BoardSpot | null;
}

/** The leaderboard `locate` answer: a window of rows around the person. */
export interface LocateAnswer {
  boards?: Record<string, {
    found?: boolean;
    rows?: Array<{
      rank?: number;
      username?: string;
      score?: number;
      streak?: number;
      tier?: { tierName?: string } | null;
      isMatch?: boolean;
    }>;
  }>;
}

/**
 * Turn the leaderboard window around a person into their standing: rank,
 * board size and the members directly above and below.
 */
export function standingFrom(
  locate: LocateAnswer,
  totals: Record<string, number | null>,
  asOf: string,
): Standing {
  const spot = (key: string): BoardSpot | null => {
    const b = locate.boards?.[key];
    const rows = (b?.rows ?? []).filter((r) =>
      typeof r.rank === "number" && r.username
    ).sort((x, y) => (x.rank as number) - (y.rank as number));
    const i = rows.findIndex((r) => r.isMatch);
    if (!b?.found || i < 0) return null;
    const valueOf = (r: typeof rows[number]) =>
      numOrNull(key === "streaks" ? r.streak : r.score) ?? 0;
    const rival = (r: typeof rows[number] | undefined): Rival | null =>
      r
        ? {
          username: r.username as string,
          rank: r.rank as number,
          value: valueOf(r),
          tierName: r.tier?.tierName ?? null,
        }
        : null;
    return {
      rank: rows[i].rank as number,
      total: totals[key] ?? null,
      value: valueOf(rows[i]),
      above: rival(rows[i - 1]),
      below: rival(rows[i + 1]),
    };
  };
  return {
    asOf,
    alltime: spot("alltime"),
    week: spot("week"),
    streaks: spot("streaks"),
  };
}

/** "Top 0.01%", "Top 3%": how high a rank sits on a board of `total`. */
export function topPercent(rank: number, total: number): string {
  const p = (rank / total) * 100;
  if (p < 0.1) return `Top ${Math.max(0.01, Math.ceil(p * 100) / 100)}%`;
  if (p < 1) return `Top ${Math.ceil(p * 10) / 10}%`;
  return `Top ${Math.ceil(p)}%`;
}

/** A finite number, or null: profile values are not trusted to be numbers. */
function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** A plain text value, or null. */
function strOrNull(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Readable names for the profile's score sources. */
const SOURCE_LABELS: Record<string, string> = {
  activity: "Automation",
  extensions: "Extensions",
  issues: "Lab issues",
  engagement: "Engagement",
  feed: "Writing",
  badges: "Badges",
  awards: "Awards",
};

/**
 * Walk the dated history oldest first and keep each day a higher tier than
 * any before it was reached, so a dip and recovery counts once.
 */
function climbOf(
  history: Array<{ date: string; tierName?: string; tierOrdinal?: number }>,
  year: number,
): {
  climb: Array<{ tierName: string; ordinal: number; date: string }>;
  start: string | null;
} {
  const sorted = [...history].sort((a, b) => a.date.localeCompare(b.date));
  const yearStr = String(year);
  let best = -1;
  let start: string | null = null;
  const climb: Array<{ tierName: string; ordinal: number; date: string }> = [];
  for (const h of sorted) {
    if (
      typeof h.tierOrdinal !== "number" || typeof h.tierName !== "string" ||
      !h.tierName || !ISO_DAY.test(h.date)
    ) continue;
    if (h.date < `${yearStr}-01-01`) {
      if (h.tierOrdinal > best) {
        best = h.tierOrdinal;
        start = h.tierName;
      }
      continue;
    }
    if (!h.date.startsWith(yearStr)) break;
    if (h.tierOrdinal > best) {
      best = h.tierOrdinal;
      climb.push({
        tierName: h.tierName,
        ordinal: h.tierOrdinal,
        date: h.date,
      });
    }
  }
  return { climb, start };
}

/** The last history entry dated on or before `date` (YYYY-MM-DD). */
function lastOnOrBefore<T extends { date: string }>(
  rows: T[],
  date: string,
): T | null {
  let found: T | null = null;
  for (const r of rows) {
    if (r.date <= date && (!found || r.date > found.date)) found = r;
  }
  return found;
}

/**
 * Reduce a Swamp Club profile to one year's story. Year-scoped numbers come
 * from the daily score history: the year's last entry minus the entry before
 * the year began.
 */
export function aggregateClub(p: ClubProfile, year: number): ClubStats {
  const yearStr = String(year);
  const history = (Array.isArray(p.scoreHistory) ? p.scoreHistory : [])
    .filter((h) => typeof h?.date === "string" && ISO_DAY.test(h.date));
  const end = lastOnOrBefore(history, `${yearStr}-12-31`);
  const before = lastOnOrBefore(history, `${year - 1}-12-31`);
  const delta = (k: "totalScore" | "totalEvents"): number | null => {
    const e = end?.[k];
    if (typeof e !== "number") return null;
    const b = before?.[k];
    return e - (typeof b === "number" ? b : 0);
  };
  const inYear = history.filter((h) => h.date.startsWith(yearStr));
  const bestStreak = inYear.reduce(
    (m, h) => Math.max(m, typeof h.streak === "number" ? h.streak : 0),
    0,
  );

  const commands = new Map<string, number>();
  const subs = new Map<string, number>();
  for (const kind of p.stats?.eventBreakdown ?? []) {
    for (const c of kind.commands ?? []) {
      bump(commands, c.name, c.total);
      for (const s of c.subcommands ?? []) {
        bump(subs, `${c.name} ${s.name}`, s.count);
      }
    }
  }

  // Runs started from the CLI, whichever spelling of the command was used.
  const sub = (cmd: string, name: string) => subs.get(`${cmd} ${name}`) ?? 0;
  // Telemetry has recorded the same command at two depths ("model method" and
  // "model method run"); take the larger of each pair so none counts twice.
  const methodInvocations =
    Math.max(sub("model", "method"), sub("model", "method run")) +
    sub("behavior", "run") +
    Math.max(sub("behavior", "method"), sub("behavior", "method run"));
  const workflowInvocations = sub("workflow", "run");

  // Daily command counts: the history is cumulative, so each day's count is
  // its total less the previous entry's.
  const asc = [...history].sort((a, b) => a.date.localeCompare(b.date));
  const firstSeen = (strOrNull(p.stats?.firstSeen) ?? "").slice(0, 10);
  const eventsByMonth = new Array<number>(12).fill(0);
  let busiestDay: { date: string; count: number } | null = null;
  let prevDate = "";
  let prevTotal = 0;
  for (const h of asc) {
    const total = numOrNull(h.totalEvents);
    if (total === null) continue;
    // The first entry is a day's worth only when it is the account's first
    // day; otherwise the history starts mid-way and its total is a baseline.
    const known = prevDate !== "" || h.date === firstSeen;
    const day = known ? Math.max(0, total - prevTotal) : 0;
    const consecutive = prevDate === "" ||
      Date.parse(h.date) - Date.parse(prevDate) === 86_400_000;
    prevDate = h.date;
    prevTotal = Math.max(total, prevTotal);
    const month = Number(h.date.slice(5, 7));
    if (!h.date.startsWith(yearStr) || month < 1 || month > 12) continue;
    eventsByMonth[month - 1] += day;
    // A count spanning a gap belongs to several days, so it is no one day's.
    if (consecutive && known && (!busiestDay || day > busiestDay.count)) {
      busiestDay = { date: h.date, count: day };
    }
  }
  // All-time counts stand in for the year only when the account both began
  // and was last active inside it.
  const lastDate = asc[asc.length - 1]?.date ?? "";
  const allTimeIsThisYear = firstSeen.startsWith(yearStr) &&
    lastDate.startsWith(yearStr);

  const exts = p.extensions ?? [];
  const pulls = new Map<string, number>();
  for (const e of exts) pulls.set(e.name, numOrNull(e.pullCount) ?? 0);

  const badgesThisYear = (p.badges ?? [])
    .filter((b) => b.awardedAt?.startsWith(yearStr))
    .sort((a, b) => (a.awardedAt ?? "").localeCompare(b.awardedAt ?? ""))
    .map((b) => ({
      name: b.name,
      description: b.description ?? "",
      awardedAt: b.awardedAt ?? "",
      exclusive: b.exclusive === true,
    }));

  const sources = new Map<string, number>();
  for (const [k, v] of Object.entries(p.scoreSources ?? {})) {
    if (typeof v === "number" && v > 0) {
      bump(sources, SOURCE_LABELS[k] ?? k, v);
    }
  }
  const { climb, start } = climbOf(history, year);
  const approvedShowcases = (p.showcases ?? []).filter((s) =>
    s.status !== "rejected"
  );

  const gp = p.genesisPass;
  return {
    username: strOrNull(p.username) ?? "",
    displayName: strOrNull(p.name),
    memberSince: strOrNull(p.memberSince),
    tierName: strOrNull(p.tierData?.tierName) ?? strOrNull(end?.tierName),
    tierOrdinal: numOrNull(p.tierData?.ordinal),
    score: numOrNull(p.canonicalScore) ?? numOrNull(end?.totalScore),
    scoreGained: delta("totalScore"),
    totalEvents: numOrNull(p.stats?.totalEvents),
    eventsThisYear: delta("totalEvents"),
    activeDays: numOrNull(p.stats?.activeDays),
    signInStreak: numOrNull(p.signInStreak),
    bestStreak: bestStreak || null,
    topCommands: topN(commands, 5),
    topSubcommands: topN(subs, 5),
    badgesThisYear,
    badgeCount: (p.badges ?? []).length,
    extensionsPublished: numOrNull(p.extensionCount) ?? exts.length,
    topPulls: [...pulls.values()].reduce((a, b) => a + b, 0),
    topExtensions: topN(pulls, 5),
    gradeA: exts.filter((e) => e.grade === "A").length,
    writingsThisYear: (p.writings ?? [])
      .filter((w) => w.verdict !== "rejected")
      .filter((w) => !w.createdAtIso || w.createdAtIso.startsWith(yearStr))
      .map((w) => ({ title: w.title, url: w.url ?? null })),
    showcases: approvedShowcases.length,
    showcaseTitles: approvedShowcases
      .map((s) => s.title ?? "")
      .filter(Boolean),
    labShipped: numOrNull(p.labShippedCount) ?? 0,
    labFiled: numOrNull(p.labIssueTotal) ?? 0,
    labRecent: (p.labIssues ?? [])
      .filter((i) => typeof i.number === "number" && i.title)
      .map((i) => ({
        number: i.number as number,
        title: i.title as string,
        type: i.type ?? "issue",
        status: i.status ?? "open",
      })),
    collectives: (p.collectives ?? [])
      .filter((c) => c.name || c.slug)
      .map((c) => ({
        name: c.name || c.slug || "",
        slug: c.slug ?? "",
        role: c.role ?? "member",
      })),
    scoreSources: topN(sources, 8),
    methodInvocations: methodInvocations || null,
    workflowInvocations: workflowInvocations || null,
    allTimeIsThisYear,
    eventsByMonth,
    busiestDay: busiestDay && busiestDay.count > 0 ? busiestDay : null,
    standing: null,
    tierClimb: climb,
    tierAtStart: start,
    genesis: gp && typeof gp.currentTier === "number"
      ? {
        tier: gp.currentTier,
        totalTiers: numOrNull(gp.totalTiers) ?? gp.currentTier,
        xp: numOrNull(gp.passXp) ?? 0,
        deedsDone: (gp.challenges ?? []).filter((c) => c?.done).length,
        deedsTotal: (gp.challenges ?? []).length,
        premium: gp.hasPremium === true,
      }
      : null,
  };
}

/** A swamp persona: the closing "you are..." card. */
export interface Persona {
  id: string;
  name: string;
  tagline: string;
  why: string;
}

/**
 * Pick the persona that fits the year best. Each candidate scores how far its
 * signal sits above what an even spread would give; the highest wins, and an
 * explorer persona is the fallback.
 */
export function pickPersona(
  local: LocalStats | null,
  club: ClubStats | null,
): Persona {
  const scored: Array<Persona & { score: number }> = [];
  const cmdShare = (name: string): number => {
    if (!club || !club.totalEvents) return 0;
    const c = club.topCommands.find((x) => x.name === name);
    return c ? c.count / club.totalEvents : 0;
  };

  if (local && local.methodRuns + local.workflowRuns > 0) {
    const h = local.byHour;
    const all = h.reduce((a, b) => a + b, 0) || 1;
    const night = [22, 23, 0, 1, 2, 3, 4].reduce((a, i) => a + h[i], 0) / all;
    const dawn = [5, 6, 7, 8].reduce((a, i) => a + h[i], 0) / all;
    scored.push({
      id: "night-heron",
      name: "The Night Heron",
      tagline: "You hunt while the marsh sleeps.",
      why: `${
        Math.round(night * 100)
      }% of your runs landed between 10pm and 5am.`,
      score: night / (7 / 24),
    });
    scored.push({
      id: "dawn-egret",
      name: "The Dawn Egret",
      tagline: "First light, first run.",
      why: `${Math.round(dawn * 100)}% of your runs started before 9am.`,
      score: dawn / (4 / 24),
    });
    const scheduled = local.triggerSources
      .filter((t) => t.name !== "manual")
      .reduce((a, t) => a + t.count, 0);
    if (local.workflowRuns > 0) {
      const s = scheduled / local.workflowRuns;
      scored.push({
        id: "clockwork-gator",
        name: "The Clockwork Gator",
        tagline: "You built a swamp that runs itself.",
        why: `${Math.round(s * 100)}% of your workflow runs fired without you.`,
        score: s * 2.2,
      });
    }
    scored.push({
      id: "bog-cartographer",
      name: "The Bog Cartographer",
      tagline: "Every channel mapped, every type tried.",
      why:
        `You drove ${local.distinctTypes} behavior types across ${local.distinctBehaviors} behaviors.`,
      score: Math.min(local.distinctTypes / 20, 2.5),
    });
  }
  if (club) {
    const ext = cmdShare("extension");
    if (club.extensionsPublished > 0) {
      scored.push({
        id: "reed-smith",
        name: "The Reed Smith",
        tagline: "You don't use the swamp. You forge it.",
        why:
          `${club.extensionsPublished} extensions published; your top ${club.topExtensions.length} alone were pulled ${
            club.topPulls.toLocaleString("en-US")
          } times.`,
        score: ext * 2 + Math.min(club.extensionsPublished / 10, 1.5),
      });
    }
    if (club.labShipped > 0) {
      scored.push({
        id: "lantern-bearer",
        name: "The Lantern Bearer",
        tagline: "You find what's broken in the dark, then light it up.",
        why: `${club.labFiled.toLocaleString("en-US")} lab issues filed, ${
          club.labShipped.toLocaleString("en-US")
        } of them shipped.`,
        score: Math.min(club.labShipped / 20, 3),
      });
    }
    const data = cmdShare("data");
    scored.push({
      id: "mud-diver",
      name: "The Mud Diver",
      tagline: "If it's in the data, you've read it.",
      why: `${
        Math.round(data * 100)
      }% of your commands were data reads and queries.`,
      score: data * 4,
    });
    const wf = cmdShare("workflow");
    scored.push({
      id: "current-weaver",
      name: "The Current Weaver",
      tagline: "You think in DAGs.",
      why: `${Math.round(wf * 100)}% of your commands drove workflows.`,
      score: wf * 8,
    });
    const vault = cmdShare("vault");
    scored.push({
      id: "keeper-of-the-deep",
      name: "The Keeper of the Deep",
      tagline: "Secrets go in. Nothing leaks out.",
      why: `${Math.round(vault * 100)}% of your commands touched vaults.`,
      score: vault * 20,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  if (!best || best.score < 1) {
    return {
      id: "marsh-wanderer",
      name: "The Marsh Wanderer",
      tagline: "Curious, unhurried, always exploring.",
      why: "Your year didn't fit one mould, and that's the point.",
    };
  }
  const { score: _s, ...persona } = best;
  return persona;
}

/** Format milliseconds as the largest sensible unit, e.g. "41.2 hours". */
export function humanDuration(ms: number): { value: string; unit: string } {
  const s = ms / 1000;
  if (s < 90) return { value: s.toFixed(0), unit: "seconds" };
  const m = s / 60;
  if (m < 90) return { value: m.toFixed(0), unit: "minutes" };
  const h = m / 60;
  if (h < 72) return { value: h.toFixed(1), unit: "hours" };
  return { value: (h / 24).toFixed(1), unit: "days" };
}
