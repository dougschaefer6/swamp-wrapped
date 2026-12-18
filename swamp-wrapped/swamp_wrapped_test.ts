import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "jsr:@std/assert@1.0.13";
import { createModelTestContext } from "jsr:@swamp-club/swamp-testing@0.20261211.92";
import {
  model,
  pickRepos,
  resolveSwamp,
  safeOutputPath,
} from "./swamp_wrapped.ts";
import {
  aggregateClub,
  aggregateLocal,
  type ClubProfile,
  collectiveOf,
  humanDuration,
  type LocateAnswer,
  longestStreak,
  type MethodRun,
  pickPersona,
  standingFrom,
  topPercent,
  type WorkflowRun,
} from "./_stats.ts";
import { buildCards, esc, renderPage, type WrappedData } from "./_render.ts";

const methodRuns: MethodRun[] = [
  // 2025 run: ignored for 2026
  m("old", "@acme/thing", "sync", "succeeded", "2025-12-31T23:00:00Z", 10),
  m("db", "@acme/sql", "query", "succeeded", "2026-03-01T14:05:00Z", 1000),
  m("db", "@acme/sql", "query", "succeeded", "2026-03-02T14:10:00Z", 1000),
  m("db", "@acme/sql", "query", "failed", "2026-03-03T14:15:00Z", 500),
  m("sh", "command/shell", "execute", "succeeded", "2026-03-03T02:00:00Z", 50),
  m("vpc", "@swamp/aws/ec2", "sync", "succeeded", "2026-07-10T09:00:00Z", 200),
];

function m(
  modelName: string,
  type: string,
  methodName: string,
  status: string,
  startedAt: string,
  durationMs: number,
): MethodRun {
  return { modelName, type, methodName, status, startedAt, durationMs };
}

const workflowRuns: WorkflowRun[] = [
  wf("deploy", "failed", "2026-04-01T10:00:00Z"),
  wf("deploy", "failed", "2026-04-01T11:00:00Z"),
  wf("deploy", "failed", "2026-04-01T12:00:00Z"),
  wf("deploy", "succeeded", "2026-04-02T10:00:00Z", 90_000),
  wf("nightly", "succeeded", "2026-04-03T03:00:00Z", 5_000, "schedule"),
];

function wf(
  workflowName: string,
  status: string,
  startedAt: string,
  duration = 1000,
  triggerSource = "manual",
): WorkflowRun {
  return { workflowName, status, startedAt, duration, triggerSource };
}

const profile: ClubProfile = {
  username: "marsh",
  name: "Marsh Person",
  memberSince: "March 2026",
  canonicalScore: 5000,
  signInStreak: 12,
  extensionCount: 3,
  tierData: { tierName: "Bog Keeper", ordinal: 12 },
  stats: {
    totalEvents: 1000,
    activeDays: 40,
    eventBreakdown: [{
      name: "cli_invocation",
      total: 1000,
      commands: [
        {
          name: "extension",
          total: 800,
          subcommands: [{ name: "push", count: 500 }, {
            name: "fmt",
            count: 300,
          }],
        },
        {
          name: "data",
          total: 200,
          subcommands: [{ name: "get", count: 200 }],
        },
      ],
    }],
  },
  // Newest first, as Swamp Club returns it; includes a dip and recovery.
  scoreHistory: [
    {
      date: "2026-12-17",
      totalScore: 5000,
      totalEvents: 1000,
      streak: 12,
      tierName: "Bog Keeper",
      tierOrdinal: 12,
    },
    {
      date: "2026-06-01",
      totalScore: 3000,
      totalEvents: 600,
      streak: 20,
      tierName: "Murk Beast",
      tierOrdinal: 10,
    },
    {
      date: "2026-04-02",
      totalScore: 1400,
      totalEvents: 300,
      streak: 2,
      tierName: "Bog Gremlin",
      tierOrdinal: 4,
    },
    {
      date: "2026-04-01",
      totalScore: 1500,
      totalEvents: 290,
      streak: 1,
      tierName: "Marsh Skulker",
      tierOrdinal: 5,
    },
    {
      date: "2025-12-31",
      totalScore: 1000,
      totalEvents: 100,
      streak: 3,
      tierName: "Bog Gremlin",
      tierOrdinal: 4,
    },
  ],
  badges: [
    { name: "Old", awardedAt: "2025-05-01T00:00:00Z" },
    { name: "New <b>", description: "x", awardedAt: "2026-05-01T00:00:00Z" },
    {
      name: "First Bog Keeper",
      awardedAt: "2026-12-01T00:00:00Z",
      exclusive: true,
    },
  ],
  scoreSources: { activity: 3000, extensions: 1500, issues: 500, awards: 0 },
  collectives: [{ slug: "marsh", name: "Marsh Works", role: "owner" }],
  labIssueTotal: 8,
  labShippedCount: 6,
  labIssues: [
    { number: 42, title: "Fix <the> bog", type: "bug", status: "shipped" },
  ],
  extensions: [
    { name: "@marsh/a", pullCount: 50, grade: "A" },
    { name: "@marsh/b", pullCount: 10, grade: "B" },
  ],
  writings: [{
    title: "Post",
    url: "https://example.com",
    verdict: "approved",
  }],
  genesisPass: {
    currentTier: 9,
    totalTiers: 15,
    passXp: 3000,
    hasPremium: true,
    challenges: [{ done: true }, { done: true }, { done: false }],
  },
};

Deno.test("aggregateLocal counts only the chosen year", () => {
  const s = aggregateLocal(methodRuns, workflowRuns, 2026, "UTC");
  assertEquals(s.methodRuns, 5);
  assertEquals(s.methodSucceeded, 4);
  assertEquals(s.methodFailed, 1);
  assertEquals(s.computeMs, 2750);
  assertEquals(s.workflowRuns, 5);
  assertEquals(s.topBehaviors[0], {
    name: "db",
    count: 3,
    detail: "@acme/sql",
  });
  assertEquals(s.topCollectives.map((c) => c.name).sort(), [
    "@acme",
    "@swamp",
    "built-in",
  ]);
  assertEquals(s.byHour[14], 3);
  assertEquals(s.byMonth[2].methodRuns, 4);
  assertEquals(s.longestStreak.days, 3);
  assertEquals(s.firstRun?.behavior, "db");
  assertEquals(s.comeback, {
    name: "deploy",
    failures: 3,
    recoveredAt: "2026-04-02T10:00:00Z",
  });
  assertEquals(s.longestWorkflowRun?.name, "deploy");
  assertEquals(
    s.triggerSources.find((t) => t.name === "schedule")?.count,
    1,
  );
});

Deno.test("aggregateLocal leaves out swamp-wrapped's own runs", () => {
  const own: MethodRun = {
    modelName: "swamp-wrapped",
    type: "@dougschaefer/swamp-wrapped",
    methodName: "collect",
    status: "succeeded",
    startedAt: "2026-05-01T10:00:00Z",
  };
  const ownWf: WorkflowRun = {
    workflowName: "@dougschaefer/swamp-wrapped",
    status: "succeeded",
    startedAt: "2026-05-01T10:00:00Z",
  };
  const s = aggregateLocal([own], [ownWf], 2026, "UTC");
  assertEquals(s.methodRuns, 0);
  assertEquals(s.workflowRuns, 0);
});

Deno.test("aggregateLocal honors the time zone at a year boundary", () => {
  // 23:00 UTC on Dec 31 2025 is already 2026 in Tokyo.
  const tokyo = aggregateLocal(methodRuns, [], 2026, "Asia/Tokyo");
  assertEquals(tokyo.methodRuns, 6);
});

Deno.test("longestStreak finds consecutive days", () => {
  assertEquals(
    longestStreak([
      "2026-01-01",
      "2026-01-02",
      "2026-01-04",
      "2026-01-05",
      "2026-01-06",
    ]),
    { days: 3, start: "2026-01-04", end: "2026-01-06" },
  );
  assertEquals(longestStreak([]).days, 0);
});

Deno.test("collectiveOf labels built-in types", () => {
  assertEquals(collectiveOf("@swamp/aws/ec2"), "@swamp");
  assertEquals(collectiveOf("command/shell"), "built-in");
});

Deno.test("aggregateClub derives year deltas from score history", () => {
  const c = aggregateClub(profile, 2026);
  assertEquals(c.scoreGained, 4000);
  assertEquals(c.eventsThisYear, 900);
  assertEquals(c.bestStreak, 20);
  assertEquals(c.topSubcommands[0], { name: "extension push", count: 500 });
  assertEquals(c.badgesThisYear.map((b) => b.name), [
    "New <b>",
    "First Bog Keeper",
  ]);
  assertEquals(c.badgesThisYear[1].exclusive, true);
  assertEquals(c.topPulls, 60);
  assertEquals(c.gradeA, 1);
  assertEquals(c.genesis, {
    tier: 9,
    totalTiers: 15,
    xp: 3000,
    deedsDone: 2,
    deedsTotal: 3,
    premium: true,
  });
});

Deno.test("aggregateClub reads the tier climb, sources, lab and collectives", () => {
  const c = aggregateClub(profile, 2026);
  assertEquals(c.tierAtStart, "Bog Gremlin");
  // The dip back to Bog Gremlin on Apr 2 is not a new step.
  assertEquals(c.tierClimb.map((t) => `${t.date} ${t.tierName}`), [
    "2026-04-01 Marsh Skulker",
    "2026-06-01 Murk Beast",
    "2026-12-17 Bog Keeper",
  ]);
  assertEquals(c.scoreSources, [
    { name: "Automation", count: 3000 },
    { name: "Extensions", count: 1500 },
    { name: "Lab issues", count: 500 },
  ]);
  assertEquals(c.labFiled, 8);
  assertEquals(c.labRecent[0].title, "Fix <the> bog");
  assertEquals(c.collectives, [{
    name: "Marsh Works",
    slug: "marsh",
    role: "owner",
  }]);
});

const locate: LocateAnswer = {
  boards: {
    alltime: {
      found: true,
      rows: [
        {
          rank: 9,
          username: "heron",
          score: 6000,
          tier: { tierName: "Mire Walker" },
        },
        { rank: 10, username: "marsh", score: 5000, isMatch: true },
        { rank: 11, username: "newt", score: 4900 },
      ],
    },
    streaks: {
      found: true,
      rows: [{ rank: 1, username: "marsh", streak: 12, isMatch: true }],
    },
    week: { found: false, rows: [] },
  },
};

Deno.test("standingFrom finds the rank, board size and neighbours", () => {
  const s = standingFrom(locate, { alltime: 1000, streaks: 50 }, "now");
  assertEquals(s.alltime?.rank, 10);
  assertEquals(s.alltime?.total, 1000);
  assertEquals(s.alltime?.above?.username, "heron");
  assertEquals(s.alltime?.below?.value, 4900);
  assertEquals(s.streaks?.value, 12);
  assertEquals(s.streaks?.above, null);
  assertEquals(s.week, null);
});

Deno.test("topPercent reads small and large ranks", () => {
  assertEquals(topPercent(20, 257_413), "Top 0.01%");
  assertEquals(topPercent(500, 100_000), "Top 0.5%");
  assertEquals(topPercent(30, 1000), "Top 3%");
});

Deno.test("standing, rivals and creators cards use the comparisons", () => {
  const d = data();
  d.club!.standing = standingFrom(locate, { alltime: 1000 }, "now");
  const cards = buildCards(d, opts);
  const rivals = cards.find((c) => c.id === "rivals")!.body;
  assertStringIncludes(rivals, "@newt");
  assertStringIncludes(rivals, "100 points apart");
  assertStringIncludes(
    cards.find((c) => c.id === "standing")!.body,
    "Top 1%",
  );
  const creators = cards.find((c) => c.id === "creators")!.body;
  assert(!creators.includes("built-in"));
  // A collective the person belongs to is their own work, not a creator's.
  const mine = buildCards({ ...d, ownCollectives: ["acme"] }, opts)
    .find((c) => c.id === "creators")!.body;
  assert(creators.includes("@acme"));
  assert(!mine.includes("@acme"));
});

Deno.test("the page never carries the profile's email address", () => {
  const withEmail = { ...profile, email: "someone@example.com" } as
    & ClubProfile
    & { email: string };
  const club = aggregateClub(withEmail, 2026);
  assertEquals(JSON.stringify(club).includes("someone@example.com"), false);
  const d = { ...data(), club };
  assertEquals(renderPage(d, opts).includes("someone@example.com"), false);
});

Deno.test("pickPersona names a prolific lab reporter", () => {
  const club = aggregateClub(
    { ...profile, extensionCount: 0, extensions: [], labShippedCount: 90 },
    2026,
  );
  assertEquals(pickPersona(null, club).id, "lantern-bearer");
});

Deno.test("pickPersona favours a builder with a heavy extension share", () => {
  const p = pickPersona(null, aggregateClub(profile, 2026));
  assertEquals(p.id, "reed-smith");
});

Deno.test("pickPersona falls back when there is little signal", () => {
  assertEquals(pickPersona(null, null).id, "marsh-wanderer");
});

Deno.test("humanDuration picks a readable unit", () => {
  assertEquals(humanDuration(30_000), { value: "30", unit: "seconds" });
  assertEquals(humanDuration(3 * 3_600_000), { value: "3.0", unit: "hours" });
  assertEquals(humanDuration(5 * 86_400_000), { value: "5.0", unit: "days" });
});

function data(): WrappedData {
  const local = aggregateLocal(methodRuns, workflowRuns, 2026, "UTC");
  const club = aggregateClub(profile, 2026);
  return {
    year: 2026,
    generatedAt: "2026-12-17T00:00:00Z",
    timeZone: "UTC",
    username: "marsh",
    local,
    inventory: null,
    club,
    persona: pickPersona(local, club),
    notes: [],
  };
}

const opts = {
  redactNames: false,
  narration: {},
  closingNote: null,
  autoAdvanceSeconds: 7,
};

Deno.test("renderPage escapes profile text and is one document", () => {
  const html = renderPage(data(), {
    ...opts,
    closingNote: "<script>x</script>",
  });
  assert(html.startsWith("<!DOCTYPE html>"));
  assertStringIncludes(html, "New &lt;b&gt;");
  assertStringIncludes(html, "&lt;script&gt;x&lt;/script&gt;");
  assert(!html.includes("New <b>"));
  assertStringIncludes(html, "Fix &lt;the&gt; bog");
  assertStringIncludes(html, 'data-auto="7"');
});

Deno.test("buildCards includes data-driven cards and narration", () => {
  const cards = buildCards(data(), {
    ...opts,
    narration: { runs: "Custom line" },
  });
  const ids = cards.map((c) => c.id);
  for (
    const id of [
      "intro",
      "runs",
      "top-behaviors",
      "comeback",
      "cli",
      "builder",
      "lab",
      "climb",
      "points",
      "club",
      "persona",
      "summary",
    ]
  ) assert(ids.includes(id), `missing ${id}`);
  assertStringIncludes(cards.find((c) => c.id === "runs")!.body, "Custom line");
  assertStringIncludes(
    cards.find((c) => c.id === "climb")!.body,
    "first swamper ever to reach Bog Keeper",
  );
});

Deno.test("a club-only year with no local history still renders", () => {
  const club = aggregateClub(profile, 2026);
  const d: WrappedData = {
    ...data(),
    local: null,
    club,
    persona: pickPersona(null, club),
  };
  const ids = buildCards(d, opts).map((c) => c.id);
  assert(!ids.includes("runs"));
  assert(ids.includes("cli") && ids.includes("summary"));
});

Deno.test("redactNames hides behavior and workflow names only", () => {
  const html = renderPage(data(), { ...opts, redactNames: true });
  assert(!html.includes(">db<"));
  assert(!html.includes(">deploy<"));
  assertStringIncludes(html, "behavior 1");
  assertStringIncludes(html, "@marsh/a");
  assertStringIncludes(html, "data get");
});

Deno.test("esc covers the five HTML metacharacters", () => {
  assertEquals(
    esc(`<a href="x">'&'</a>`),
    "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;",
  );
});

Deno.test("resolveSwamp prefers an explicit binary", () => {
  assertEquals(resolveSwamp("/opt/swamp"), "/opt/swamp");
  // Under plain Deno the exec path is deno, so PATH lookup is used.
  assertEquals(resolveSwamp(), "swamp");
});

Deno.test("collect reads the club profile and stores one year", async () => {
  const seen: string[] = [];
  const server = Deno.serve({ port: 0, onListen: () => {} }, (req) => {
    const path = new URL(req.url).pathname;
    seen.push(path);
    if (path.endsWith("/locate")) return Response.json(locate);
    if (path.endsWith("/page")) {
      return Response.json({ boards: { alltime: { total: 1000 } } });
    }
    return Response.json(profile);
  });
  try {
    const { context, getWrittenResources } = createModelTestContext({
      globalArgs: {
        clubUrl: `http://127.0.0.1:${server.addr.port}`,
        timeZone: "UTC",
        timeoutMs: 5000,
      },
    });
    await model.methods.collect.execute(
      { year: 2026, username: "marsh", includeLocal: false, includeClub: true },
      context as never,
    );
    assertEquals(seen[0], "/api/v1/users/marsh");
    const w = getWrittenResources()[0];
    assertEquals(w.name, "wrapped-2026");
    assertEquals((w.data.club as { username: string }).username, "marsh");
    assertEquals(w.data.local, null);
    assertEquals((w.data.persona as { id: string }).id, "reed-smith");
    // The leaderboard only describes today, so only the current year asks.
    const thisYear = new Date().getUTCFullYear();
    await model.methods.collect.execute(
      {
        year: thisYear,
        username: "marsh",
        includeLocal: false,
        includeClub: true,
      },
      context as never,
    );
    const club = getWrittenResources().filter((r) =>
      r.name.startsWith("wrapped-")
    ).at(-1)!.data.club as {
      standing: { alltime: { rank: number; total: number } } | null;
    };
    assertEquals(club.standing?.alltime.rank, 10);
    assertEquals(club.standing?.alltime.total, 1000);
  } finally {
    await server.shutdown();
  }
});

Deno.test("collect fails clearly when nothing can be read", async () => {
  const server = Deno.serve(
    { port: 0, onListen: () => {} },
    () => new Response("nope", { status: 404 }),
  );
  try {
    const { context } = createModelTestContext({
      globalArgs: {
        clubUrl: `http://127.0.0.1:${server.addr.port}`,
        timeZone: "UTC",
        timeoutMs: 5000,
      },
    });
    await assertRejects(
      () =>
        model.methods.collect.execute(
          {
            year: 2026,
            username: "ghost",
            includeLocal: false,
            includeClub: true,
          },
          context as never,
        ),
      Error,
      "Nothing to wrap for 2026",
    );
  } finally {
    await server.shutdown();
  }
});

Deno.test("profile values of the wrong type never reach the page raw", () => {
  const evil = '"><img src=x onerror=alert(1)>';
  const bad = {
    ...profile,
    signInStreak: evil,
    canonicalScore: evil,
    scoreHistory: [
      ...profile.scoreHistory!,
      {
        date: `2026-<img src=x onerror=alert(2)>`,
        tierName: "Swamp Elder",
        tierOrdinal: 14,
      },
    ],
  } as unknown as ClubProfile;
  const club = aggregateClub(bad, 2026);
  assertEquals(club.signInStreak, null);
  assertEquals(club.score, 5000);
  const html = renderPage({ ...data(), club }, opts);
  assert(!html.includes("<img"));
  assert(!html.includes("onerror"));
});

Deno.test("safeOutputPath keeps the page inside the repository", async () => {
  const root = await Deno.makeTempDir();
  try {
    assert(
      (await safeOutputPath(root, "out/page.html")).endsWith("/out/page.html"),
    );
    for (const bad of ["../x.html", "/etc/x.html", "a/../../x.html", "x.txt"]) {
      await assertRejects(() => safeOutputPath(root, bad));
    }
    await Deno.writeTextFile(`${root}/target.txt`, "keep");
    await Deno.symlink(`${root}/target.txt`, `${root}/link.html`);
    await assertRejects(() => safeOutputPath(root, "link.html"));
    const outside = await Deno.makeTempDir();
    await Deno.symlink(outside, `${root}/out-link`);
    await assertRejects(() => safeOutputPath(root, "out-link/page.html"));
    await Deno.remove(outside, { recursive: true });
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("render rejects a bad outputPath before writing anything", async () => {
  const { context, getWrittenFiles } = createModelTestContext({
    globalArgs: { timeZone: "UTC" },
  }) as unknown as {
    context: Record<string, unknown>;
    getWrittenFiles?: () => unknown[];
  };
  await assertRejects(() =>
    model.methods.render.execute(
      {
        year: 2026,
        redactNames: false,
        narration: {},
        autoAdvanceSeconds: 7,
        outputPath: "page.txt",
      },
      context as never,
    )
  );
  assertEquals(getWrittenFiles?.().length ?? 0, 0);
});

Deno.test("the rendered page makes no network requests", () => {
  const html = renderPage(data(), opts);
  assert(!/https?:\/\/fonts\./.test(html));
  assert(!/<link[^>]+href="http/.test(html));
  assertStringIncludes(html, "data:font/woff2;base64,");
});

const busy: ClubProfile = {
  ...profile,
  stats: {
    totalEvents: 1000,
    activeDays: 40,
    firstSeen: "2026-03-01T00:00:00.000Z",
    eventBreakdown: [{
      name: "cli_invocation",
      total: 1000,
      commands: [
        {
          name: "model",
          total: 700,
          subcommands: [{ name: "method", count: 600 }, {
            name: "method run",
            count: 50,
          }],
        },
        {
          name: "behavior",
          total: 30,
          subcommands: [{ name: "run", count: 30 }],
        },
        {
          name: "workflow",
          total: 90,
          subcommands: [{ name: "run", count: 80 }],
        },
      ],
    }],
  },
};

Deno.test("aggregateClub counts account-wide runs and monthly commands", () => {
  const c = aggregateClub(busy, 2026);
  // "model method" (600) and "model method run" (50) are one command seen at
  // two depths, so the larger stands; behavior run adds 30.
  assertEquals(c.methodInvocations, 630);
  assertEquals(c.workflowInvocations, 80);
  assertEquals(c.allTimeIsThisYear, true);
  // History: 100 before the year, 290 by Apr 1, 300 by Apr 2, 600 by Jun 1,
  // 1000 by Dec 17.
  assertEquals(c.eventsByMonth[3], 200);
  assertEquals(c.eventsByMonth[5], 300);
  assertEquals(c.eventsByMonth[11], 400);
  // Only Apr 2 follows the day before it; counts spanning a gap are no one
  // day's.
  assertEquals(c.busiestDay, { date: "2026-04-02", count: 10 });
  // A member whose history predates the year: all-time is not this year.
  assertEquals(aggregateClub(profile, 2026).allTimeIsThisYear, false);
  // Nor is it once the account has been active after the year ended.
  const later = {
    ...busy,
    scoreHistory: [
      { date: "2027-01-05", totalScore: 6000, totalEvents: 1500 },
      ...busy.scoreHistory!,
    ],
  };
  assertEquals(aggregateClub(later, 2026).allTimeIsThisYear, false);
});

Deno.test("a history that starts mid-way or dips is not miscounted", () => {
  const windowed = aggregateClub({
    ...busy,
    scoreHistory: [
      { date: "2026-09-18", totalEvents: 8000 },
      { date: "2026-09-19", totalEvents: 8100 },
      { date: "2026-09-20", totalEvents: 8050 },
      { date: "2026-09-21", totalEvents: 8100 },
      { date: "2026-13-01", totalEvents: 9000 },
    ],
  }, 2026);
  // The first entry is a baseline, not a day; the dip is not counted twice.
  assertEquals(windowed.eventsByMonth[8], 100);
  assertEquals(windowed.eventsByMonth.length, 12);
  assertEquals(windowed.busiestDay, { date: "2026-09-19", count: 100 });
});

Deno.test("account-wide counts lead when local history is only a part", () => {
  const club = aggregateClub(busy, 2026);
  const cards = buildCards({ ...data(), club }, opts);
  const runs = cards.find((c) => c.id === "runs")!.body;
  assertStringIncludes(runs, "Across every repo and machine");
  assertStringIncludes(runs, ">630<");
  assertStringIncludes(runs, "history of this repo");
  assertStringIncludes(
    cards.find((c) => c.id === "top-behaviors")!.body,
    "Top behaviors in this repo",
  );
  assertStringIncludes(
    cards.find((c) => c.id === "months")!.body,
    "by commands across every repo",
  );
  // Stats stored by the first release, without the new fields, still render.
  const old = JSON.parse(JSON.stringify(data())) as WrappedData;
  for (
    const k of [
      "methodInvocations",
      "workflowInvocations",
      "allTimeIsThisYear",
      "eventsByMonth",
      "busiestDay",
    ]
  ) delete (old.club as unknown as Record<string, unknown>)[k];
  assert(buildCards(old, opts).some((c) => c.id === "runs"));
  // With no local history at all, the profile still gives a runs card.
  const only = buildCards({ ...data(), local: null, club }, opts);
  assert(only.some((c) => c.id === "runs"));
  // Several repositories are named as such.
  const many = buildCards({ ...data(), repoCount: 3 }, opts);
  assertStringIncludes(
    many.find((c) => c.id === "top-behaviors")!.body,
    "your 3 repos on this machine",
  );
  // Local history that accounts for the account's runs needs no label.
  const local = data().local!;
  const whole = {
    ...club,
    allTimeIsThisYear: true,
    methodInvocations: local.methodRuns + 1,
  };
  assertStringIncludes(
    buildCards({ ...data(), club: whole }, opts)
      .find((c) => c.id === "top-behaviors")!.body,
    "Your top behaviors",
  );
});

Deno.test("aggregateLocal counts a run once when repositories overlap", () => {
  const run: MethodRun = {
    id: "r1",
    modelName: "db",
    type: "@acme/sql",
    methodName: "query",
    status: "succeeded",
    startedAt: "2026-05-01T10:00:00Z",
  };
  assertEquals(aggregateLocal([run, run], [], 2026, "UTC").methodRuns, 1);
});

Deno.test("pickRepos takes live workspaces and skips temp folders", () => {
  assertEquals(
    pickRepos("/srv/repos/main", [
      { path: "/srv/repos/main", folder: "ok" },
      { path: "/srv/repos/other", folder: "ok" },
      { path: "/srv/repos/gone", folder: "missing" },
      { path: "/private/tmp/x/scratch", folder: "ok" },
      { path: "/var/folders/ab/T/y", folder: "ok" },
      { path: "C:\\Users\\a\\AppData\\Local\\Temp\\z", folder: "ok" },
    ], ["/srv/repos/extra", "/srv/repos/other"]),
    ["/srv/repos/main", "/srv/repos/other", "/srv/repos/extra"],
  );
  // The primary repository is always read, wherever it lives.
  assertEquals(pickRepos("/tmp/here", [], []), ["/tmp/here"]);
});

Deno.test("the share data cannot break out of its script element", () => {
  const d = data();
  d.persona = { ...d.persona, name: "</script><img src=x onerror=1>" };
  const html = renderPage(d, opts);
  assert(!html.includes("</script><img"));
  assertStringIncludes(html, 'data-save="1920x1080"');
});

Deno.test({
  name: "collect merges several repositories, counting a shared run once",
  ignore: Deno.build.os === "windows",
  fn: async () => {
    // Real path, since collect resolves each repository before reading it.
    const dir = await Deno.realPath(await Deno.makeTempDir());
    const main = `${dir}/main`;
    const other = `${dir}/other`;
    const broken = `${dir}/broken`;
    for (const d of [main, other, broken]) await Deno.mkdir(d);
    const run = (id: string, name: string) => ({
      id,
      modelName: name,
      type: "@acme/sql",
      methodName: "query",
      status: "succeeded",
      startedAt: `${new Date().getUTCFullYear()}-02-03T10:00:00Z`,
      durationMs: 5,
    });
    const answers: Record<string, unknown> = {
      [`behavior history ${main}`]: {
        results: [run("a", "db"), run("b", "db")],
      },
      // "b" is the same run seen from a second repository.
      [`behavior history ${other}`]: {
        results: [run("b", "db"), run("c", "api")],
      },
      "workspace list": {
        workspaces: [
          { path: main, folder: "ok" },
          { path: `${dir}/gone`, folder: "missing" },
        ],
      },
    };
    const bin = `${dir}/swamp`;
    await Deno.writeTextFile(`${dir}/answers.json`, JSON.stringify(answers));
    await Deno.writeTextFile(
      bin,
      `#!/bin/sh
repo=""; prev=""
for a in "$@"; do [ "$prev" = "--repo-dir" ] && repo="$a"; prev="$a"; done
case "$1 $2" in
  "workspace list") key="workspace list" ;;
  "behavior history") key="behavior history $repo" ;;
  *) echo '{"results":[]}'; exit 0 ;;
esac
case "$repo" in *broken) echo boom >&2; exit 3 ;; esac
python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(json.dumps(d.get(sys.argv[2], {"results": []})))' "${dir}/answers.json" "$key"
`,
    );
    await Deno.chmod(bin, 0o755);
    try {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: {
          clubUrl: "http://127.0.0.1:9",
          repoDir: main,
          swampBinary: bin,
          timeZone: "UTC",
          timeoutMs: 20000,
          allWorkspaces: true,
          // Named by hand: the test folders sit under the system temp
          // directory, where registered workspaces are skipped.
          extraRepoDirs: [other, broken],
        },
      });
      await model.methods.collect.execute(
        { includeLocal: true, includeClub: false },
        context as never,
      );
      const d = getWrittenResources().filter((r) =>
        r.name.startsWith("wrapped-")
      ).at(-1)!.data as unknown as WrappedData & {
        notes: string[];
      };
      // a, b, c: the shared run counts once.
      assertEquals(d.local?.methodRuns, 3);
      assertEquals(d.repoCount, 2);
      assertEquals(d.coverage, null);
      assert(d.notes.some((n) => n.includes("broken") && n.includes("boom")));
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test("the upgrade adds the new global arguments once", () => {
  const up = model.upgrades[0].upgradeAttributes as (
    old: Record<string, unknown>,
  ) => Record<string, unknown>;
  assertEquals(up({ timeoutMs: 5 }), {
    timeoutMs: 5,
    allWorkspaces: true,
    extraRepoDirs: [],
  });
  assertEquals(
    up({ allWorkspaces: false, extraRepoDirs: ["/srv/repos/x"] }),
    { allWorkspaces: false, extraRepoDirs: ["/srv/repos/x"] },
  );
});

Deno.test("a local count on the share image always says what it covers", () => {
  // No account-wide figure for the year: the facts fall back to local counts.
  const html = renderPage(data(), opts);
  const share = html.slice(html.indexOf('id="share-data"'));
  assertStringIncludes(share, "Method runs, this repo");
});

/** A bare method context backed by maps, with a fake Swamp Club. */
async function renderHarness() {
  const server = Deno.serve({ port: 0, onListen: () => {} }, (req) => {
    const path = new URL(req.url).pathname;
    if (path.endsWith("/locate")) return Response.json(locate);
    if (path.endsWith("/page")) return Response.json({ boards: {} });
    const name = path.split("/").pop();
    return Response.json({ ...profile, username: name });
  });
  const repoDir = await Deno.realPath(await Deno.makeTempDir());
  const stored = new Map<string, Record<string, unknown>>();
  const pages: string[] = [];
  const context = {
    globalArgs: {
      clubUrl: `http://127.0.0.1:${server.addr.port}`,
      timeZone: "UTC",
      timeoutMs: 5000,
    },
    repoDir,
    logger: { info: () => {}, warning: () => {} },
    writeResource: (
      _spec: string,
      name: string,
      data: Record<string, unknown>,
    ) => {
      stored.set(name, data);
      return Promise.resolve({ name });
    },
    readResource: (name: string) => Promise.resolve(stored.get(name) ?? null),
    createFileWriter: () => ({
      writeText: (t: string) => {
        pages.push(t);
        return Promise.resolve({ name: "page" });
      },
    }),
  };
  const opts = () => stored.get("render-options-2026")!;
  return {
    stored,
    pages,
    repoDir,
    opts,
    collect: (username = "marsh", render?: boolean) =>
      model.methods.collect.execute(
        {
          year: 2026,
          username,
          includeLocal: false,
          includeClub: true,
          render,
        },
        context as never,
      ),
    render: (args: Record<string, unknown>) =>
      model.methods.render.execute({ year: 2026, ...args }, context as never),
    file: (p: string) => Deno.readTextFile(`${repoDir}/${p}`),
    close: async () => {
      await server.shutdown();
      await Deno.remove(repoDir, { recursive: true });
    },
  };
}

Deno.test("collect refreshes a rendered page with its last settings", async () => {
  const h = await renderHarness();
  try {
    // Nothing rendered yet: collect stores the year and leaves the page alone.
    await h.collect();
    assertEquals(h.pages.length, 0);
    await h.render({
      redactNames: true,
      narration: { cli: "Kept line" },
      closingNote: "Kept note",
      outputPath: "out/w.html",
    });
    // A plain collect now rebuilds the same file the same way.
    await Deno.remove(`${h.repoDir}/out/w.html`);
    await h.collect();
    const again = await h.file("out/w.html");
    assertStringIncludes(again, "Kept line");
    assertStringIncludes(again, 'swamp-wrapped:redacted" content="true"');
    // render=false collects only.
    const n = h.pages.length;
    await h.collect("marsh", false);
    assertEquals(h.pages.length, n);
    // Narration from before the numbers changed is dropped; redaction stays.
    h.stored.set("render-options-2026", { ...h.opts(), statsEpoch: 1 });
    await h.collect();
    const fresh = await h.file("out/w.html");
    assert(!fresh.includes("Kept line") && !fresh.includes("Kept note"));
    assertEquals(h.opts().redactNames, true);
    // An ordinary release bump keeps narration.
    await h.render({ narration: { cli: "New line" } });
    h.stored.set("render-options-2026", {
      ...h.opts(),
      renderedWith: "2026.01.01.1",
    });
    await h.collect();
    assertStringIncludes(await h.file("out/w.html"), "New line");
    // Empty values clear the note and the file path.
    await h.render({ closingNote: "", outputPath: "" });
    assertEquals(h.opts().closingNote, null);
    assertEquals(h.opts().outputPath, null);
  } finally {
    await h.close();
  }
});

Deno.test("redaction is only ever turned off on purpose", async () => {
  const h = await renderHarness();
  try {
    await h.collect();
    await h.render({ redactNames: true, outputPath: "share.html" });
    // The workflow's routine run passes false with keepRedaction: stays on.
    await h.render({
      redactNames: false,
      keepRedaction: true,
      outputPath: "share.html",
    });
    assertEquals(h.opts().redactNames, true);
    assertStringIncludes(await h.file("share.html"), 'content="true"');
    // Turning it off on purpose does not reuse the shared file.
    await h.render({ redactNames: false });
    assertEquals(h.opts().redactNames, false);
    assertEquals(h.opts().outputPath, null);
    assertStringIncludes(await h.file("share.html"), 'content="true"');
    // Before settings were remembered, the choice is read off the old page.
    h.stored.delete("render-options-2026");
    await h.render({
      redactNames: false,
      keepRedaction: true,
      outputPath: "share.html",
    });
    assertEquals(h.opts().redactNames, true);
    // A private look does not open the door either: the workflow's next run
    // finds the shared file redacted and keeps it so.
    await h.render({ redactNames: false });
    await h.render({
      redactNames: false,
      keepRedaction: true,
      outputPath: "share.html",
    });
    assertStringIncludes(await h.file("share.html"), 'content="true"');
    // Unreadable settings fail instead of falling back to unredacted, and
    // are replaced once the caller states the redaction choice.
    h.stored.set("render-options-2026", { junk: true });
    await assertRejects(() => h.render({}));
    await h.render({ redactNames: true });
    assertEquals(h.opts().redactNames, true);
  } finally {
    await h.close();
  }
});

Deno.test("one person's settings never dress another's deck", async () => {
  const h = await renderHarness();
  try {
    await h.collect("marsh");
    await h.render({
      redactNames: true,
      narration: { cli: "About marsh" },
      outputPath: "mine.html",
    });
    const mine = await h.file("mine.html");
    // Collecting someone else touches neither my file nor my settings.
    await h.collect("heron");
    assertEquals(await h.file("mine.html"), mine);
    assertEquals(h.opts().username, "marsh");
    assertEquals(h.opts().outputPath, "mine.html");
    assertEquals(h.opts().narration, { cli: "About marsh" });
    // The same name in another case, or a deck with no name on it, is me.
    await h.collect("MARSH");
    assertStringIncludes(await h.file("mine.html"), "About marsh");
    h.stored.set("wrapped-2026", {
      ...h.stored.get("wrapped-2026")!,
      username: null,
      club: null,
    });
    await h.render({});
    assertEquals(h.opts().username, "MARSH");
    assertEquals(h.opts().narration, { cli: "About marsh" });
    // A render that states settings for another name adopts it (a renamed
    // account), starting from nothing of the old one's but redaction.
    await h.collect("heron", false);
    await h.render({ outputPath: "heron.html" });
    assertEquals(h.opts().username, "heron");
    assertEquals(h.opts().narration, {});
    assertEquals(h.opts().redactNames, true);
  } finally {
    await h.close();
  }
});

Deno.test("a remembered path that went bad is named, and stats still store", async () => {
  const h = await renderHarness();
  try {
    await h.collect();
    await h.render({ outputPath: "w.html" });
    await Deno.remove(`${h.repoDir}/w.html`);
    await Deno.mkdir(`${h.repoDir}/w.html`);
    const err = await assertRejects(() => h.render({}));
    assertStringIncludes((err as Error).message, "remembered outputPath");
    // collect reports it and still stores the year.
    h.stored.delete("wrapped-2026");
    await h.collect();
    assert(h.stored.has("wrapped-2026"));
  } finally {
    await h.close();
  }
});

Deno.test("the upgrade chain ends at the model version", () => {
  const last = model.upgrades[model.upgrades.length - 1];
  assertEquals(last.toVersion, model.version);
  const keep = { timeoutMs: 5 };
  assertEquals(
    (last.upgradeAttributes as (o: Record<string, unknown>) => unknown)(keep),
    keep,
  );
});

Deno.test("the extensions card lists every extension its numbers cover", () => {
  const body = buildCards(data(), opts).find((c) => c.id === "builder")!.body;
  // Two extensions in the profile, one graded A.
  assertStringIncludes(body, "Your top 2 alone");
  assertStringIncludes(body, "@marsh/a");
  assertStringIncludes(body, "@marsh/b");
  assertStringIncludes(body, "1 of these 2 carries an A grade.");
  const withGrades = (n: number, a: number) => {
    const d = data();
    d.club = {
      ...d.club!,
      gradeA: a,
      topExtensions: d.club!.topExtensions.slice(0, n),
    };
    return buildCards(d, opts).find((c) => c.id === "builder")!.body;
  };
  assertStringIncludes(withGrades(1, 1), "It carries an A grade.");
  assertStringIncludes(withGrades(2, 2), "Both carry an A grade.");
  // A stored count larger than the list is clamped to it.
  assertStringIncludes(withGrades(2, 8), "Both carry an A grade.");
});
