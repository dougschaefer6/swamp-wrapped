import { z } from "npm:zod@4.3.6";
import { dirname, isAbsolute, relative, resolve } from "jsr:@std/path@1.0.8";
import {
  aggregateClub,
  aggregateLocal,
  type ClubProfile,
  type ClubStats,
  type LocalStats,
  type LocateAnswer,
  type MethodRun,
  pickPersona,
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

/**
 * `@dougschaefer/swamp-wrapped` — a year in review for a swamp user, as a
 * deck of story cards in Swamp Club's neon style.
 *
 * `collect` reads the repository's method and workflow run history through
 * the swamp CLI and the person's public Swamp Club profile, and stores one
 * aggregated `stats` record per year. `render` turns that record into a
 * self-contained HTML story deck stored as the `page` file. Nothing is sent
 * anywhere: the only network calls are GETs of the public profile and the
 * public leaderboard.
 */
export const model = {
  type: "@dougschaefer/swamp-wrapped",
  version: "2026.12.17.1",
  globalArguments: GlobalArgsSchema,
  resources: {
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
        "Gather one year of swamp activity: method and workflow run history from the repository (via the swamp CLI), counts of behaviors, workflows, extensions and vaults, and the public Swamp Club profile for the signed-in user; store the aggregates as stats",
      arguments: z.object({
        year: z.number().int().min(0).max(2100).optional().describe(
          "Calendar year to wrap. Omit it, or pass 0, for the current year",
        ),
        username: z.string().regex(/^[A-Za-z0-9_.-]+$/).optional().describe(
          "Swamp Club username. Defaults to the signed-in user from `swamp auth whoami`",
        ),
        includeLocal: z.boolean().default(true).describe(
          "Read this repository's run history",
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
        if (includeLocal) {
          try {
            const [methods, workflows] = await Promise.all([
              swampJson(
                bin,
                ["behavior", "history", "search"],
                repo,
                g.timeoutMs,
              ),
              swampJson(
                bin,
                ["workflow", "history", "search"],
                repo,
                g.timeoutMs,
              ),
            ]);
            const m = results<MethodRun>(methods);
            const w = results<WorkflowRun>(workflows);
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
        return { dataHandles: [handle] };
      },
    },
    render: {
      description:
        "Render a collected year as a self-contained HTML story deck (the page file). Optional narration replaces any card's closing line, so an agent can write personal copy",
      arguments: z.object({
        year: z.number().int().min(0).max(2100).optional().describe(
          "Year to render; collect must have run for it. Omit it, or pass 0, for the current year",
        ),
        redactNames: z.boolean().default(false).describe(
          "Replace behavior, workflow and method names with neutral labels, for a page you plan to share; types, CLI commands and published extensions stay visible",
        ),
        narration: z.record(z.string(), z.string().max(280)).default({})
          .describe(
            "Card id to replacement closing line. Ids: intro, runs, top-type, top-behaviors, top-workflows, months, clock, streak, creators, cli, builder, lab, comeback, standing, rivals, climb, points, club, persona",
          ),
        closingNote: z.string().max(600).optional().describe(
          "A short note shown on the summary card",
        ),
        autoAdvanceSeconds: z.number().min(0).max(60).default(7).describe(
          "Seconds per card when playing; 0 starts paused with no autoplay",
        ),
        outputPath: z.string().optional().describe(
          "Also write the page to this .html path, relative to the repository and inside it (no absolute paths, no .., no symlinks), so it can be opened directly",
        ),
      }),
      execute: async (
        args: {
          year?: number;
          redactNames: boolean;
          narration: Record<string, string>;
          closingNote?: string;
          autoAdvanceSeconds: number;
          outputPath?: string;
        },
        context: Ctx,
      ) => {
        const tz = context.globalArgs.timeZone || defaultTimeZone();
        const year = args.year || currentYear(tz);
        context.logger.info("Rendering Swamp Wrapped {year}", { year });
        // Check the output path before anything is written.
        const out = args.outputPath
          ? await safeOutputPath(context.repoDir, args.outputPath)
          : null;
        const stats = await context.readResource?.(`wrapped-${year}`);
        if (!stats) {
          throw new Error(
            `No stats for ${year}. Run collect first (with year ${year}).`,
          );
        }
        const html = renderPage(stats as unknown as WrappedData, {
          redactNames: args.redactNames,
          narration: args.narration ?? {},
          closingNote: args.closingNote ?? null,
          autoAdvanceSeconds: args.autoAdvanceSeconds,
        });
        const writer = context.createFileWriter(
          "page",
          `swamp-wrapped-${year}`,
        );
        const handle = await writer.writeText(html);
        if (out) {
          await Deno.mkdir(dirname(out), { recursive: true });
          await Deno.writeTextFile(out, html);
          context.logger.info("Swamp Wrapped {year} written to {out}", {
            year,
            out,
          });
        }
        context.logger.info(
          'Swamp Wrapped {year} rendered as data swamp-wrapped-{year}; its path is data.latest(<behavior>, "swamp-wrapped-{year}").path',
          { year },
        );
        return { dataHandles: [handle] };
      },
    },
  },
};
