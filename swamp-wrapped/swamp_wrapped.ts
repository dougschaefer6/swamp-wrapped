import { z } from "npm:zod@4.3.6";
import { dirname, isAbsolute, relative, resolve } from "jsr:@std/path@1.0.8";
import {
  aggregateClub,
  aggregateLocal,
  type ClubProfile,
  type ClubStats,
  localizer,
  type LocalStats,
  type LocateAnswer,
  type MethodRun,
  pickPersona,
  SELF,
  type Standing,
  standingFrom,
  type WorkflowRun,
} from "./_stats.ts";
import { type Inventory, renderPage, type WrappedData } from "./_render.ts";

/** Global arguments: where to read from. Every one has a working default. */
const GlobalArgsSchema = z.object({
  clubUrl: z.string().url().default("https://swamp-club.com").describe(
    "Swamp Club site whose public profile API is read",
  ),
  repoDir: z.string().optional().describe(
    "Repository whose run history is summarized. Defaults to the repository running the method",
  ),
  allWorkspaces: z.boolean().default(true).describe(
    "Also read the run history of every repository registered on this machine (swamp workspace list), so the deck covers all your repositories instead of one. Repositories in temporary folders are skipped",
  ),
  extraRepoDirs: z.array(z.string().min(1)).default([]).describe(
    "More swamp repositories whose run history is added in, for people who work across several. Run history is kept per repository, so one repository shows only part of a year",
  ),
  swampBinary: z.string().optional().describe(
    "Path to the swamp CLI used to read run history. Defaults to the running swamp, then `swamp` on PATH",
  ),
  timeZone: z.string().optional().describe(
    "IANA time zone for days and hours, e.g. America/New_York. Defaults to the machine's zone",
  ),
  timeoutMs: z.number().int().positive().default(120_000).describe(
    "Timeout for each swamp CLI call and the profile request",
  ),
});
type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

/** The stored year: aggregated numbers only, never raw run records. */
const StatsSchema = z.object({
  year: z.number().int(),
  generatedAt: z.string(),
  timeZone: z.string(),
  username: z.string().nullable(),
  repoCount: z.number().int().default(1).describe(
    "How many repositories the local run history was read from",
  ),
  coverage: z.object({
    localMethodRuns: z.number(),
    accountMethodRuns: z.number(),
    share: z.number(),
  }).nullable().default(null).describe(
    "How much of the account-wide method-run count the local history read explains (share is 0 to 1). A low share means more repositories exist than were read. Null when the profile has no account-wide count for the year",
  ),
  local: z.record(z.string(), z.unknown()).nullable().describe(
    "Aggregated method and workflow runs for the year, or null when skipped",
  ),
  inventory: z.record(z.string(), z.unknown()).nullable().describe(
    "Counts of behaviors, workflows, extensions and vaults in the repository now",
  ),
  club: z.record(z.string(), z.unknown()).nullable().describe(
    "The year as the public Swamp Club profile tells it, or null when skipped",
  ),
  ownCollectives: z.array(z.string()).default([]).describe(
    "Collective slugs the signed-in person belongs to, so their own types are not counted as someone else's work",
  ),
  persona: z.object({
    id: z.string(),
    name: z.string(),
    tagline: z.string(),
    why: z.string(),
  }),
  notes: z.array(z.string()).describe(
    "What could not be read and why, so a thin page can be explained",
  ),
});

/**
 * Bumped when a release changes what the numbers mean. Narration written
 * under an older value is dropped, since it may quote figures that changed;
 * an ordinary release leaves narration alone.
 */
const STATS_EPOCH = 2;

/** How the page was last rendered, so any later run can render it again. */
const RenderOptionsSchema = z.object({
  year: z.number().int(),
  renderedWith: z.string().describe("Extension version that rendered it"),
  statsEpoch: z.number().int().default(0),
  username: z.string().nullable().default(null).describe(
    "Whose deck it was, so one person's settings never dress another's",
  ),
  redactNames: z.boolean(),
  narration: z.record(z.string(), z.string()),
  closingNote: z.string().nullable(),
  autoAdvanceSeconds: z.number(),
  outputPath: z.string().nullable(),
});
type StoredRender = z.infer<typeof RenderOptionsSchema>;

/** What a caller asked for; anything left out falls back to the last render. */
interface RenderAsk {
  redactNames?: boolean;
  /** Redaction may be turned on but not off (what the workflow passes). */
  keepRedaction?: boolean;
  narration?: Record<string, string>;
  closingNote?: string;
  autoAdvanceSeconds?: number;
  outputPath?: string;
}

interface Logger {
  info: (msg: string, props?: Record<string, unknown>) => void;
  warning: (msg: string, props?: Record<string, unknown>) => void;
}

interface FileWriter {
  writeText: (text: string) => Promise<unknown>;
}

interface Ctx {
  globalArgs: GlobalArgs;
  repoDir: string;
  logger: Logger;
  writeResource: (
    spec: string,
    instance: string,
    data: Record<string, unknown>,
  ) => Promise<unknown>;
  readResource?: (instance: string) => Promise<Record<string, unknown> | null>;
  createFileWriter: (
    spec: string,
    instance: string,
    overrides?: Record<string, unknown>,
  ) => FileWriter;
}

function defaultTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** The year it is now in `timeZone`. */
function currentYear(timeZone: string): number {
  return Number(
    new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" }).format(
      new Date(),
    ),
  );
}

/**
 * The swamp binary to shell out to. Extensions run inside the swamp process,
 * so the running executable is swamp itself unless this is a bare Deno (as in
 * tests), in which case `swamp` on PATH is used.
 */
export function resolveSwamp(override?: string): string {
  if (override) return override;
  try {
    const exe = Deno.execPath();
    const base = exe.split(/[\\/]/).pop() ?? "";
    if (/^swamp(\.exe)?$/i.test(base)) return exe;
  } catch {
    // no permission to read the exec path; fall through
  }
  return "swamp";
}

/**
 * Run a read-only swamp CLI command with `--json` and parse its output.
 *
 * A method context has no API for run history, so this is the supported way
 * to read it. The subcommands are fixed literals in this file; only the
 * repository path (a global argument) is passed through, as its own argv
 * entry with no shell, so nothing can be injected.
 */
async function swampJson(
  bin: string,
  args: string[],
  repoDir: string | null,
  timeoutMs: number,
): Promise<unknown> {
  const full = [...args, "--json", "--no-telemetry", "--no-color"];
  if (repoDir) full.push("--repo-dir", repoDir);
  // swamp-quality-ignore deno-command
  const cmd = new Deno.Command(bin, {
    args: full,
    stdout: "piped",
    stderr: "piped",
    env: { SWAMP_NO_INBOX_NOTICE: "1" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const out = await cmd.output();
  const text = new TextDecoder().decode(out.stdout).trim();
  if (!out.success) {
    const err = new TextDecoder().decode(out.stderr).trim().slice(0, 300);
    throw new Error(
      `swamp ${args.join(" ")} exited ${out.code}: ${
        err || text.slice(0, 300)
      }`,
    );
  }
  return JSON.parse(text);
}

function results<T>(v: unknown): T[] {
  if (Array.isArray(v)) return v as T[];
  const o = v as { results?: unknown; extensions?: unknown } | null;
  if (Array.isArray(o?.results)) return o.results as T[];
  if (Array.isArray(o?.extensions)) return o.extensions as T[];
  return [];
}

/**
 * Resolve `outputPath` inside the repository: it must be relative, end in
 * .html, stay under `repoDir` and not be a symlink, so a render can never
 * overwrite a file elsewhere.
 */
export async function safeOutputPath(
  repoDir: string,
  outputPath: string,
): Promise<string> {
  if (!/\.html?$/i.test(outputPath)) {
    throw new Error("outputPath must end in .html");
  }
  if (isAbsolute(outputPath)) {
    throw new Error("outputPath must be relative to the repository");
  }
  const root = resolve(repoDir);
  const out = resolve(root, outputPath);
  const rel = relative(root, out);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error("outputPath must stay inside the repository");
  }
  // A symlinked folder on the way must not lead out of the repository: check
  // the real path of the deepest folder that already exists.
  const realRoot = await Deno.realPath(root);
  let dir = dirname(out);
  while (true) {
    try {
      const realDir = await Deno.realPath(dir);
      const r = relative(realRoot, realDir);
      if (r.startsWith("..") || isAbsolute(r)) {
        throw new Error("outputPath must stay inside the repository");
      }
      break;
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound) || dir === root) throw e;
      dir = dirname(dir);
    }
  }
  try {
    const st = await Deno.lstat(out);
    if (st.isSymlink || !st.isFile) {
      throw new Error("outputPath exists and is not a regular file");
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  return out;
}

/** A registered workspace, as `swamp workspace list --json` reports it. */
export interface Workspace {
  path?: string;
  folder?: string;
}

/** Folders that hold throwaway repositories: the system temp directories. */
const TEMP_DIR =
  /^(\/private)?\/(tmp|var\/tmp|var\/folders)\/|\\AppData\\Local\\Temp\\/i;

/**
 * The repositories to read, in order and without repeats: the primary one,
 * then registered workspaces whose folder still exists and is not under a
 * temp directory, then any named by hand.
 */
export function pickRepos(
  primary: string,
  workspaces: Workspace[],
  extras: string[],
): string[] {
  const out = [primary];
  const add = (p: string | undefined) => {
    if (p && !out.includes(p)) out.push(p);
  };
  for (const w of workspaces) {
    if (w.folder === "ok" && w.path && !TEMP_DIR.test(w.path)) add(w.path);
  }
  for (const e of extras) add(e);
  return out;
}

/** GET a public JSON document from Swamp Club. */
async function clubGet<T>(
  clubUrl: string,
  path: string,
  timeoutMs: number,
): Promise<T> {
  const url = new URL(path, clubUrl.endsWith("/") ? clubUrl : `${clubUrl}/`);
  const res = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`GET ${url.pathname} -> HTTP ${res.status}`);
  }
  return await res.json() as T;
}

/** GET the public profile for `username` from Swamp Club. */
function fetchProfile(
  clubUrl: string,
  username: string,
  timeoutMs: number,
): Promise<ClubProfile> {
  return clubGet<ClubProfile>(
    clubUrl,
    `api/v1/users/${encodeURIComponent(username)}`,
    timeoutMs,
  );
}

/**
 * Where `username` sits on the public leaderboards right now, with each
 * board's size from the first page of the full listing.
 */
async function fetchStanding(
  clubUrl: string,
  username: string,
  timeoutMs: number,
): Promise<Standing> {
  const [locate, page] = await Promise.all([
    clubGet<LocateAnswer>(
      clubUrl,
      `api/v1/leaderboard/locate?q=${encodeURIComponent(username)}`,
      timeoutMs,
    ),
    clubGet<{ boards?: Record<string, { total?: number }> }>(
      clubUrl,
      "api/v1/leaderboard/page?board=all&page=1&perPage=1",
      timeoutMs,
    ).catch((): { boards?: Record<string, { total?: number }> } => ({})),
  ]);
  const totals: Record<string, number | null> = {};
  for (const [k, v] of Object.entries(page.boards ?? {})) {
    totals[k] = typeof v?.total === "number" ? v.total : null;
  }
  return standingFrom(locate, totals, new Date().toISOString());
}

/** The remembered render settings for a year, or null when none exist. */
async function readRenderOptions(
  context: Ctx,
  year: number,
  startOver = false,
): Promise<StoredRender | null> {
  if (!context.readResource) return null;
  // A failed read is an error, not "no settings": treating it as none would
  // quietly turn redaction off.
  const raw = await context.readResource(`render-options-${year}`);
  if (!raw) return null;
  const parsed = RenderOptionsSchema.safeParse(raw);
  if (!parsed.success) {
    // Unreadable settings can only be replaced by a caller who states the
    // redaction choice; guessing it would risk un-redacting.
    if (startOver) return null;
    throw new Error(
      `Stored render settings for ${year} are unreadable; run render with redactNames set (true or false) to replace them`,
    );
  }
  return parsed.data;
}

/** Does an existing page file look like it was rendered with redaction on? */
async function looksRedacted(path: string): Promise<boolean> {
  try {
    const html = await Deno.readTextFile(path);
    return html.includes('name="swamp-wrapped:redacted" content="true"') ||
      /<b>(behavior|workflow) 1<\/b>/.test(html);
  } catch {
    return false;
  }
}

/**
 * Render a year's page and remember how. Settings the caller leaves out come
 * from the last render for the same person, so a plain re-run keeps
 * redaction, the output path and the narration. Redaction is never lost by
 * accident: with `keepRedaction` it can only be turned on, a page that was
 * redacted before settings were remembered is recognized from the file, and
 * turning it off on purpose does not reuse the remembered path.
 */
async function renderAndStore(
  context: Ctx,
  stats: WrappedData,
  year: number,
  ask: RenderAsk,
): Promise<unknown[]> {
  const stored = await readRenderOptions(
    context,
    year,
    // A stated choice, not the workflow's defaulted one.
    ask.redactNames !== undefined && !ask.keepRedaction,
  );
  const who = stats.club?.username || stats.username || null;
  // Settings belong to one person's deck. A deck with no name on it (the
  // profile was skipped) is taken to be the same person's; a different
  // person's is rendered once without touching the remembered settings.
  const differs = !!(stored?.username && who &&
    stored.username.toLowerCase() !== who.toLowerCase());
  const prev = differs ? null : stored;
  // A refresh (nothing asked for) of someone else's deck leaves the
  // remembered settings alone; a render with settings of its own adopts the
  // new name, which is how a renamed or switched account moves over.
  const other = differs &&
    Object.values(ask).every((v) => v === undefined);
  const sameEpoch = prev?.statsEpoch === STATS_EPOCH;
  if (prev && !sameEpoch) {
    const dropped = (ask.narration ? 0 : Object.keys(prev.narration).length) +
      (ask.closingNote === undefined && prev.closingNote ? 1 : 0);
    if (dropped) {
      context.logger.info(
        "Narration and closing note written under {old} were dropped because the numbers changed since; ask your agent to write them again",
        { old: prev.renderedWith },
      );
    }
  }
  let outputPath = ask.outputPath ?? prev?.outputPath ?? null;
  if (outputPath === "") outputPath = null;

  // Was this year, or the file about to be replaced, redacted? The stored
  // choice and the page on disk are both asked, so neither a missing record
  // nor an earlier private look can let a routine run un-redact a file.
  let wasRedacted = stored?.redactNames ?? false;
  if (outputPath && (!stored || ask.keepRedaction)) {
    const target = await safeOutputPath(context.repoDir, outputPath).catch(
      () => null,
    );
    if (target && await looksRedacted(target)) wasRedacted = true;
  }
  const redactNames = ask.keepRedaction
    ? (ask.redactNames ?? false) || wasRedacted
    : ask.redactNames ?? wasRedacted;
  if (wasRedacted && !redactNames && ask.outputPath === undefined) {
    // Un-redacting on purpose must not land on the file that was shared.
    if (outputPath) {
      context.logger.info(
        "Redaction turned off: the page was not written to {path}, where the redacted one is; pass outputPath to write it somewhere",
        { path: outputPath },
      );
    }
    outputPath = null;
  }

  const opts: StoredRender = {
    year,
    renderedWith: model.version,
    statsEpoch: STATS_EPOCH,
    username: who ?? prev?.username ?? null,
    redactNames,
    narration: ask.narration ?? (sameEpoch ? prev?.narration : null) ?? {},
    closingNote: (ask.closingNote ??
      (sameEpoch ? prev?.closingNote : null)) || null,
    autoAdvanceSeconds: ask.autoAdvanceSeconds ?? prev?.autoAdvanceSeconds ??
      7,
    outputPath,
  };
  // Check the output path before anything is written.
  let out: string | null = null;
  if (opts.outputPath) {
    try {
      out = await safeOutputPath(context.repoDir, opts.outputPath);
    } catch (e) {
      throw new Error(
        ask.outputPath !== undefined
          ? (e as Error).message
          : `The remembered outputPath ${opts.outputPath} can no longer be used (${
            (e as Error).message
          }); pass outputPath to replace it, or "" to clear it`,
      );
    }
  }
  const html = renderPage(stats, {
    redactNames: opts.redactNames,
    narration: opts.narration,
    closingNote: opts.closingNote,
    autoAdvanceSeconds: opts.autoAdvanceSeconds,
  });
  if (out) {
    await Deno.mkdir(dirname(out), { recursive: true });
    await Deno.writeTextFile(out, html);
    context.logger.info("Swamp Wrapped {year} written to {out}", {
      year,
      out,
    });
  }
  const pageHandle = await context.createFileWriter(
    "page",
    `swamp-wrapped-${year}`,
  ).writeText(html);
  if (other) {
    context.logger.info(
      "Rendered @{who}'s deck once; the settings remembered for @{mine} were left as they are",
      { who, mine: stored?.username },
    );
    return [pageHandle];
  }
  const optsHandle = await context.writeResource(
    "renderOptions",
    `render-options-${year}`,
    opts as unknown as Record<string, unknown>,
  );
  context.logger.info(
    'Swamp Wrapped {year} rendered{redacted} as data swamp-wrapped-{year}; its path is data.latest(<behavior>, "swamp-wrapped-{year}").path',
    { year, redacted: opts.redactNames ? " (names redacted)" : "" },
  );
  return [pageHandle, optsHandle];
}

/**
 * `@dougschaefer/swamp-wrapped` — a year in review for a swamp user, as a
 * deck of story cards in Swamp Club's neon style.
 *
 * `collect` reads method and workflow run history, from this repository and
 * by default every other repository registered on the machine, through
 * the swamp CLI and the person's public Swamp Club profile, and stores one
 * aggregated `stats` record per year. `render` turns that record into a
 * self-contained HTML story deck stored as the `page` file. Nothing is sent
 * anywhere: the only network calls are GETs of the public profile and the
 * public leaderboard.
 */
export const model = {
  type: "@dougschaefer/swamp-wrapped",
  version: "2026.12.17.5",
  upgrades: [
    {
      toVersion: "2026.12.17.2",
      description:
        "Add allWorkspaces (read every registered repository, on by default) and extraRepoDirs (more repositories by path, empty by default)",
      upgradeAttributes: (old: Record<string, unknown>) => ({
        ...old,
        allWorkspaces: old.allWorkspaces ?? true,
        extraRepoDirs: old.extraRepoDirs ?? [],
      }),
    },
    {
      toVersion: "2026.12.17.3",
      description: "Version bump, no change to global arguments",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.17.4",
      description: "Version bump, no change to global arguments",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.17.5",
      description: "Version bump, no change to global arguments",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  globalArguments: GlobalArgsSchema,
  resources: {
    renderOptions: {
      description:
        "How a year's page was last rendered (redaction, narration, closing note, output path), so a later run can render it again the same way",
      schema: RenderOptionsSchema,
      lifetime: "infinite",
      garbageCollection: 5,
    },
    stats: {
      description:
        "One year's aggregated swamp activity: local runs, repository inventory, Swamp Club profile and persona",
      schema: StatsSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
  },
  files: {
    page: {
      description: "The Swamp Wrapped story deck, one self-contained HTML page",
      contentType: "text/html",
      lifetime: "infinite",
      garbageCollection: 10,
    },
  },
  methods: {
    collect: {
      description:
        "Gather one year of swamp activity: method and workflow run history from this repository and, by default, every other repository registered on the machine (via the swamp CLI), counts of behaviors, workflows, extensions and vaults, and the public Swamp Club profile for the signed-in user; store the aggregates as stats, then refresh a page that was rendered before, rewriting its file in the repository if one was written",
      arguments: z.object({
        year: z.number().int().min(0).max(2100).optional().describe(
          "Calendar year to wrap. Omit it, or pass 0, for the current year",
        ),
        username: z.string().regex(/^[A-Za-z0-9_.-]+$/).optional().describe(
          "Swamp Club username. Defaults to the signed-in user from `swamp auth whoami`",
        ),
        render: z.boolean().default(true).describe(
          "Refresh the page once the year is collected, with the settings of its last render, so a re-run leaves an up-to-date page (and file, where one was written). Does nothing until the page has been rendered once",
        ),
        includeLocal: z.boolean().default(true).describe(
          "Read local run history: this repository's, and with allWorkspaces every other repository registered on this machine",
        ),
        includeClub: z.boolean().default(true).describe(
          "Read the public Swamp Club profile",
        ),
      }),
      execute: async (
        args: {
          year?: number;
          username?: string;
          includeLocal: boolean;
          includeClub: boolean;
          render?: boolean;
        },
        context: Ctx,
      ) => {
        const g = context.globalArgs;
        const tz = g.timeZone || defaultTimeZone();
        const year = args.year || currentYear(tz);
        const bin = resolveSwamp(g.swampBinary);
        const repo = g.repoDir || context.repoDir;
        const notes: string[] = [];
        const warn = (msg: string) => {
          notes.push(msg);
          context.logger.warning("{msg}", { msg });
        };
        context.logger.info("Collecting Swamp Wrapped {year} ({tz})", {
          year,
          tz,
        });

        let username = args.username ?? null;
        let club: ClubStats | null = null;
        // Who is signed in: the default username, and the collectives (private
        // ones included) whose types count as the person's own work.
        let ownCollectives: string[] = [];
        let me: string | null = null;
        if (args.includeLocal || (args.includeClub && !username)) {
          try {
            const who = await swampJson(
              bin,
              ["auth", "whoami"],
              null,
              g.timeoutMs,
            ) as {
              authenticated?: boolean;
              username?: string;
              collectives?: unknown;
            };
            me = who.authenticated ? who.username ?? null : null;
            if (!username && args.includeClub) {
              if (me) username = me;
              else warn("Not signed in to Swamp Club; skipping the profile");
            }
            if (me && (!username || me === username)) {
              ownCollectives = Array.isArray(who.collectives)
                ? who.collectives.filter((c): c is string =>
                  typeof c === "string"
                )
                : [];
            }
          } catch (e) {
            if (args.includeClub && !username) {
              warn(`Could not tell who is signed in: ${(e as Error).message}`);
            }
          }
        }
        // Local history belongs to whoever is signed in here. When the wrap is
        // for someone else, leave it out rather than mix this repository's
        // runs into their deck.
        let includeLocal = args.includeLocal;
        if (includeLocal && args.username && me && me !== args.username) {
          includeLocal = false;
          warn(
            `Local history skipped: @${args.username} is not the signed-in user (@${me}), so this repository's runs are not theirs`,
          );
        }

        let local: LocalStats | null = null;
        let inventory: Inventory | null = null;
        let reposRead = 0;
        if (includeLocal) {
          try {
            // Which repositories: this one, every registered workspace, and
            // any named by hand. The same one named two ways is read once.
            let workspaces: Workspace[] = [];
            if (g.allWorkspaces ?? true) {
              try {
                const listed = await swampJson(
                  bin,
                  ["workspace", "list"],
                  null,
                  g.timeoutMs,
                ) as { workspaces?: Workspace[] };
                workspaces = Array.isArray(listed?.workspaces)
                  ? listed.workspaces
                  : [];
              } catch (e) {
                warn(
                  `Registered workspaces could not be listed, so only this repository and any in extraRepoDirs were read: ${
                    (e as Error).message
                  }`,
                );
              }
            }
            const repos: string[] = [];
            for (
              const dir of pickRepos(repo, workspaces, g.extraRepoDirs ?? [])
            ) {
              const real = await Deno.realPath(dir).catch(() => dir);
              if (!repos.includes(real)) repos.push(real);
            }
            const m: MethodRun[] = [];
            const w: WorkflowRun[] = [];
            const failed: string[] = [];
            const at = localizer(tz);
            const inYear = (iso: string | undefined) => {
              try {
                return !!iso && at(iso).year === year;
              } catch {
                return false;
              }
            };
            const readRepo = async (dir: string, index: number) => {
              try {
                const [methods, workflows] = await Promise.all([
                  swampJson(
                    bin,
                    ["behavior", "history", "search"],
                    dir,
                    g.timeoutMs,
                  ),
                  swampJson(
                    bin,
                    ["workflow", "history", "search"],
                    dir,
                    g.timeoutMs,
                  ),
                ]);
                const mr = results<MethodRun>(methods);
                const wr = results<WorkflowRun>(workflows);
                for (const r of mr) m.push(r);
                for (const r of wr) w.push({ ...r, repo: index });
                // A repository counts once it holds a run of its own in the
                // year.
                if (
                  mr.some((r) => r.type !== SELF && inYear(r.startedAt)) ||
                  wr.some((r) => r.workflowName !== SELF && inYear(r.startedAt))
                ) reposRead++;
              } catch (e) {
                failed.push(`${dir} (${(e as Error).message})`);
              }
            };
            // Workspace order, so ties in the top lists fall the same way on
            // every run; four at a time.
            for (let i = 0; i < repos.length; i += 4) {
              await Promise.all(
                repos.slice(i, i + 4).map((dir, j) => readRepo(dir, i + j)),
              );
            }
            if (failed.length === repos.length) {
              throw new Error(failed.join("; "));
            }
            if (failed.length) {
              warn(
                `Run history unavailable for ${failed.length} repositor${
                  failed.length === 1 ? "y" : "ies"
                }: ${failed.join("; ")}`,
              );
            }
            const skipped = workspaces.filter((x) =>
              !(x.path && pickRepos(repo, [x], []).includes(x.path))
            ).length;
            if (skipped) {
              context.logger.info(
                "Skipped {skipped} registered workspaces (temporary folders or missing)",
                { skipped },
              );
            }
            context.logger.info(
              "Read run history from {n} repositories, {used} with runs",
              { n: repos.length - failed.length, used: reposRead },
            );
            local = aggregateLocal(m, w, year, tz);
            context.logger.info(
              "Read {m} method runs and {w} workflow runs; {my} and {wy} fall in {year}",
              {
                m: m.length,
                w: w.length,
                my: local.methodRuns,
                wy: local.workflowRuns,
                year,
              },
            );
          } catch (e) {
            warn(`Run history unavailable: ${(e as Error).message}`);
          }
          try {
            const [b, wf, ex, v] = await Promise.all([
              swampJson(bin, ["behavior", "list"], repo, g.timeoutMs),
              swampJson(bin, ["workflow", "list"], repo, g.timeoutMs),
              swampJson(bin, ["extension", "list"], repo, g.timeoutMs),
              swampJson(bin, ["vault", "list"], repo, g.timeoutMs),
            ]);
            const exts = results<{ pulledAt?: string }>(ex);
            inventory = {
              behaviors: results(b).length,
              workflows: results(wf).length,
              extensions: exts.length,
              extensionsPulledThisYear: exts.filter((e) =>
                e.pulledAt?.startsWith(String(year))
              ).length,
              vaults: results(v).length,
            };
          } catch (e) {
            warn(`Repository inventory unavailable: ${(e as Error).message}`);
          }
        }

        if (args.includeClub) {
          if (username) {
            try {
              const profile = await fetchProfile(
                g.clubUrl,
                username,
                g.timeoutMs,
              );
              club = aggregateClub(profile, year);
            } catch (e) {
              warn(`Swamp Club profile unavailable: ${(e as Error).message}`);
            }
            // The leaderboard only knows today, so only the current year
            // gets a standing.
            if (club && year === currentYear(tz)) {
              try {
                club.standing = await fetchStanding(
                  g.clubUrl,
                  club.username || username,
                  g.timeoutMs,
                );
              } catch (e) {
                warn(`Leaderboard unavailable: ${(e as Error).message}`);
              }
            }
          }
        }

        // What share of the account's method runs the local history explains.
        // Floored, so a stored 0.8 always means the cards read as the year.
        const coverage = local && club?.methodInvocations &&
            club.allTimeIsThisYear
          ? {
            localMethodRuns: local.methodRuns,
            accountMethodRuns: club.methodInvocations,
            share: Math.min(
              1,
              Math.floor((local.methodRuns / club.methodInvocations) * 100) /
                100,
            ),
          }
          : null;
        if (coverage && coverage.share < 0.8) {
          warn(
            `Local run history holds ${coverage.localMethodRuns} method runs, ${
              Math.round(coverage.share * 100)
            }% of the ${coverage.accountMethodRuns} the Swamp Club profile counts across every repository and machine, so the local cards are labeled with their scope. Repositories on other machines never appear in local history; ones on this machine that are not registered workspaces can be added with swamp workspace import or extraRepoDirs`,
          );
        }

        if (!local && !club) {
          throw new Error(
            `Nothing to wrap for ${year}: ${
              notes.join("; ") || "both sources were turned off"
            }`,
          );
        }

        const stats: WrappedData = {
          year,
          generatedAt: new Date().toISOString(),
          timeZone: tz,
          username,
          local,
          repoCount: Math.max(1, reposRead),
          coverage,
          inventory,
          club,
          ownCollectives,
          persona: pickPersona(local, club),
          notes,
        };
        context.logger.info(
          "Collected {year}: local {hasLocal}, Swamp Club {hasClub}, {n} notes",
          { year, hasLocal: !!local, hasClub: !!club, n: notes.length },
        );
        const handle = await context.writeResource(
          "stats",
          `wrapped-${year}`,
          stats as unknown as Record<string, unknown>,
        );
        const handles: unknown[] = [handle];
        if (args.render ?? true) {
          try {
            // Only a page that was rendered before is refreshed; the first
            // render is the person's to ask for, with their own settings.
            if (await readRenderOptions(context, year)) {
              handles.push(...await renderAndStore(context, stats, year, {}));
            } else {
              context.logger.info(
                "Collected {year}. No page has been rendered with this release yet: run render (or the workflow) to build it",
                { year },
              );
            }
          } catch (e) {
            // The year is stored either way. Logged at info: warnings are
            // not shown by default.
            context.logger.info(
              "Collected {year}, but the page was NOT refreshed: {msg}",
              { year, msg: (e as Error).message },
            );
          }
        }
        return { dataHandles: handles };
      },
    },
    render: {
      description:
        "Render a collected year as a self-contained HTML story deck (the page file). Optional narration replaces any card's closing line, so an agent can write personal copy",
      arguments: z.object({
        year: z.number().int().min(0).max(2100).optional().describe(
          "Year to render; collect must have run for it. Omit it, or pass 0, for the current year",
        ),
        keepRedaction: z.boolean().optional().describe(
          "Treat redactNames as on-only: a year rendered with names redacted stays redacted even when redactNames is false. The bundled workflow passes this, so a routine run never un-redacts a page",
        ),
        redactNames: z.boolean().optional().describe(
          "Replace behavior, workflow and method names with neutral labels, for a page you plan to share; types, CLI commands and published extensions stay visible. Left out, the last render's choice is kept (off the first time)",
        ),
        narration: z.record(z.string(), z.string().max(280)).optional()
          .describe(
            "Card id to replacement closing line. Ids: intro, runs, top-type, top-behaviors, top-workflows, months, clock, streak, creators, cli, builder, lab, comeback, standing, rivals, climb, points, club, persona. Left out, the last render's narration is kept unless an older release wrote it; pass {} to clear it",
          ),
        closingNote: z.string().max(600).optional().describe(
          "A short note shown on the summary card; left out, the last one is kept; pass an empty string to clear it",
        ),
        autoAdvanceSeconds: z.number().min(0).max(60).optional().describe(
          "Seconds per card when playing; 0 starts paused with no autoplay. Left out, the last render's value is kept (7 the first time)",
        ),
        outputPath: z.string().optional().describe(
          "Also write the page to this .html path, relative to the repository and inside it (no absolute paths, no .., no symlinks), so it can be opened directly. Left out, the last render's path is kept; pass an empty string to stop writing a file",
        ),
      }),
      execute: async (
        args: RenderAsk & { year?: number },
        context: Ctx,
      ) => {
        const tz = context.globalArgs.timeZone || defaultTimeZone();
        const year = args.year || currentYear(tz);
        context.logger.info("Rendering Swamp Wrapped {year}", { year });
        // A bad output path fails before the stored year is even read.
        if (args.outputPath) {
          await safeOutputPath(context.repoDir, args.outputPath);
        }
        const stats = await context.readResource?.(`wrapped-${year}`);
        if (!stats) {
          throw new Error(
            `No stats for ${year}. Run collect first (with year ${year}).`,
          );
        }
        const handles = await renderAndStore(
          context,
          stats as unknown as WrappedData,
          year,
          args,
        );
        return { dataHandles: handles };
      },
    },
  },
};
