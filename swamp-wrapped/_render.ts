/**
 * Renders a Swamp Wrapped year as one self-contained HTML page: a deck of
 * full-height story cards that swipe sideways, with progress bars, tap and
 * arrow-key navigation, optional auto-advance and a closing summary card.
 * Every value from swamp or Swamp Club is escaped or coerced to a number
 * here, so the page's own script only handles navigation and motion. Fonts
 * are embedded; opening the page makes no network requests.
 */

import {
  type ClubStats,
  humanDuration,
  localizer,
  type LocalStats,
  type Persona,
  type Ranked,
  type Rival,
  topPercent,
} from "./_stats.ts";
import {
  CHAKRA_PETCH_600_WOFF2_HEX,
  fontDataUrl,
  ORBITRON_WOFF2_HEX,
} from "./_fonts.ts";

/** What the page is built from: the stored `stats` resource. */
export interface WrappedData {
  year: number;
  generatedAt: string;
  timeZone: string;
  username: string | null;
  /** How much of the account-wide run count local history explains. */
  coverage?: {
    localMethodRuns: number;
    accountMethodRuns: number;
    share: number;
  } | null;
  /** How many repositories the local history was read from. */
  repoCount?: number;
  local: LocalStats | null;
  inventory: Inventory | null;
  club: ClubStats | null;
  /** Collective slugs the person belongs to, private ones included. */
  ownCollectives?: string[];
  persona: Persona;
  notes: string[];
}

/** Counts of what the repository holds right now. */
export interface Inventory {
  behaviors: number;
  workflows: number;
  extensions: number;
  extensionsPulledThisYear: number;
  vaults: number;
}

/** Options the `render` method passes through. */
export interface RenderOptions {
  /**
   * Replace behavior, workflow and method names with neutral labels. Types,
   * collectives, CLI commands and published extensions stay visible.
   */
  redactNames: boolean;
  /** Per-card replacement for the card's closing line, keyed by card id. */
  narration: Record<string, string>;
  /** A short personal note for the summary card. */
  closingNote: string | null;
  /** Seconds before a card advances by itself; 0 turns it off. */
  autoAdvanceSeconds: number;
}

/** A card's neon: the main accent and a second colour for names. */
interface Theme {
  accent: string;
  alt: string;
}

/** Swamp Club's palette: neon on near-black. */
const THEMES = {
  cyan: { accent: "#22d3ee", alt: "#f472b6" },
  green: { accent: "#4ade80", alt: "#fb923c" },
  violet: { accent: "#a78bfa", alt: "#22d3ee" },
  orange: { accent: "#fb923c", alt: "#f472b6" },
  sky: { accent: "#38bdf8", alt: "#fbbf24" },
  amber: { accent: "#fbbf24", alt: "#22d3ee" },
  pink: { accent: "#f472b6", alt: "#4ade80" },
  magenta: { accent: "#e879f9", alt: "#fbbf24" },
  teal: { accent: "#2dd4bf", alt: "#f472b6" },
  red: { accent: "#f87171", alt: "#fbbf24" },
} satisfies Record<string, Theme>;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** Escape text for HTML element content and quoted attributes. */
export function esc(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * JSON safe to place inside a script element: no character that could end
 * the element or start markup survives unescaped.
 */
export function jsonForScript(v: unknown): string {
  return JSON.stringify(v).replace(
    /[<>&\u2028\u2029]/g,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}

/** A large number shortened for a tight spot: 19.6M, 950K. */
export function compact(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}K`;
  return num(n);
}

/** A whole number with thousands separators. */
export function num(n: number | null | undefined): string {
  return typeof n === "number" && Number.isFinite(n)
    ? Math.round(n).toLocaleString("en-US")
    : "0";
}

function pct(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}

/** "2026-03-04" → "March 4"; anything else → "" (never echoed raw). */
function dayLabel(date: unknown): string {
  const m = typeof date === "string"
    ? /^\d{4}-(\d{2})-(\d{2})$/.exec(date)
    : null;
  const mo = m ? Number(m[1]) : 0;
  return m && mo >= 1 && mo <= 12 ? `${MONTHS[mo - 1]} ${Number(m[2])}` : "";
}

/** An ISO instant → "March 4" in the page's time zone. */
function isoDay(iso: unknown, timeZone: string): string {
  if (typeof iso !== "string" || Number.isNaN(Date.parse(iso))) return "";
  const p = localizer(timeZone)(iso);
  return dayLabel(
    `${p.year}-${String(p.month).padStart(2, "0")}-${
      String(p.day).padStart(2, "0")
    }`,
  );
}

/** A count for a `data-count` attribute: always a plain whole number. */
function countAttr(v: unknown): string {
  return typeof v === "number" && Number.isFinite(v)
    ? String(Math.round(v))
    : "0";
}

function hourLabel(h: number): string {
  if (h === 0) return "midnight";
  if (h === 12) return "noon";
  return h < 12 ? `${h}am` : `${h - 12}pm`;
}

/** Builds neutral stand-ins for names when the page will be shared. */
class Redactor {
  private maps = new Map<string, Map<string, string>>();
  constructor(private on: boolean) {}
  /** The display name for `name` within `kind`, numbered in first-seen order. */
  name(kind: string, name: string): string {
    if (!this.on) return name;
    let m = this.maps.get(kind);
    if (!m) this.maps.set(kind, m = new Map());
    let label = m.get(name);
    if (!label) m.set(name, label = `${kind} ${m.size + 1}`);
    return label;
  }
}

interface Card {
  id: string;
  theme: keyof typeof THEMES;
  label: string;
  body: string;
}

function rankList(
  items: Ranked[],
  r: Redactor,
  kind: string,
  unit: string,
): string {
  if (!items.length) return "";
  return `<ol class="rank">${
    items.map((it, i) =>
      `<li><span class="pos">${i + 1}</span><span class="who"><b>${
        esc(r.name(kind, it.name))
      }</b>${
        it.detail ? `<small>${esc(it.detail)}</small>` : ""
      }</span><span class="ct">${num(it.count)}<small>${
        esc(unit)
      }</small></span></li>`
    ).join("")
  }</ol>`;
}

/** Method keys are "behavior · method"; redact each half on its own. */
function rankMethods(items: Ranked[], r: Redactor): Ranked[] {
  return items.map((it) => {
    const [b, m] = it.name.split(" · ");
    return {
      ...it,
      name: m ? `${r.name("behavior", b)} · ${r.name("method", m)}` : it.name,
    };
  });
}

function line(
  id: string,
  fallback: string,
  o: RenderOptions,
): string {
  const t = o.narration[id];
  return `<p class="say">${esc(t && t.trim() ? t.trim() : fallback)}</p>`;
}

/** How many of the listed extensions carry an A grade, as a sentence. */
function gradeLine(gradeA: number, listed: number): string | null {
  // Never more than are listed, whatever an older stored count says.
  const a = Math.min(gradeA, listed);
  if (a <= 0) return null;
  if (listed === 1) return "It carries an A grade.";
  if (a === listed) {
    return `${listed === 2 ? "Both" : `All ${num(listed)}`} carry an A grade.`;
  }
  return `${num(a)} of these ${num(listed)} carr${
    a === 1 ? "ies" : "y"
  } an A grade.`;
}

/** Build the ordered card list from whatever data is present. */
export function buildCards(d: WrappedData, o: RenderOptions): Card[] {
  const r = new Redactor(o.redactNames);
  // Commands, published extensions and lab issues are public; never redacted.
  const open = new Redactor(false);
  const L = d.local;
  const C = d.club;
  const cards: Card[] = [];
  const who = C?.username || d.username;

  cards.push({
    id: "intro",
    theme: "cyan",
    label: "Year in review",
    body: `<p class="kick">${who ? `@${esc(who)}` : "Your swamp"}${
      C?.tierName ? ` · ${esc(C.tierName)}` : ""
    }</p>
<h1 class="mega">${esc(d.year)}</h1>
<h2 class="title"><span class="a">Swamp</span> <span class="b">Wrapped</span></h2>
${
      line(
        "intro",
        C?.memberSince
          ? `In the swamp since ${C.memberSince}. Here's what you built, ran and broke this year.`
          : "Here's what you built, ran and broke this year.",
        o,
      )
    }
<p class="hint">▶ Tap, swipe or press → to begin</p>`,
  });

  // Run history is kept per repository, so local counts cover only the
  // repositories that were read. When Swamp Club's account-wide count is
  // available and larger, it leads and the local figure is named as a part.
  const repoN = d.repoCount ?? 1;
  const here = repoN > 1 ? `your ${repoN} repos on this machine` : "this repo";
  // When local history accounts for nearly all the account's runs, it is the
  // person's year and needs no scope label.
  const covered = !!(C && L && C.allTimeIsThisYear && C.methodInvocations &&
    Math.floor((L.methodRuns / C.methodInvocations) * 100) >= 80);
  const scopeTag = repoN > 1 ? `${repoN} repos` : "this repo";
  const scoped = (yours: string, bare: string) =>
    covered ? yours : `${bare} in ${here}`;
  const wide = C && C.allTimeIsThisYear && C.methodInvocations &&
      C.methodInvocations > (L?.methodRuns ?? 0)
    ? C.methodInvocations
    : null;
  if (wide && C) {
    const t = L && L.methodRuns > 0 ? humanDuration(L.computeMs) : null;
    cards.push({
      id: "runs",
      theme: "green",
      label: "Method runs",
      body: `<p class="kick">Across every repo and machine you ran</p>
<p class="big" data-count="${countAttr(wide)}">${num(wide)}</p>
<p class="unit">methods</p>
${
        C.workflowInvocations
          ? `<p class="chip">${num(C.workflowInvocations)} workflow runs</p>`
          : ""
      }
${
        L && t
          ? `<p class="sub">${
            num(L.methodRuns)
          } method runs are in the history of ${here}: ${
            pct(L.methodSucceeded, L.methodRuns)
          }% succeeded, ${t.value} ${t.unit} of work.</p>`
          : ""
      }
${
        line(
          "runs",
          "Counted by Swamp Club from the commands that started them.",
          o,
        )
      }`,
    });
  } else if (L && L.methodRuns > 0) {
    const t = humanDuration(L.computeMs);
    cards.push({
      id: "runs",
      theme: "green",
      label: "Method runs",
      body: `<p class="kick">${
        L.firstRun && isoDay(L.firstRun.at, d.timeZone) &&
          !isoDay(L.firstRun.at, d.timeZone).startsWith("January")
          ? `Since ${isoDay(L.firstRun.at, d.timeZone)}${
            covered ? "" : `, in ${here},`
          } you ran`
          : `This year${covered ? "" : `, in ${here},`} you ran`
      }</p>
<p class="big" data-count="${countAttr(L.methodRuns)}">${num(L.methodRuns)}</p>
<p class="unit">methods</p>
<p class="chip">${pct(L.methodSucceeded, L.methodRuns)}% succeeded</p>
${
        line(
          "runs",
          `That's ${t.value} ${t.unit} of swamp doing the work so you didn't have to.`,
          o,
        )
      }`,
    });
  }

  if (L && L.methodRuns > 0) {
    const top = L.topTypes[0];
    if (top) {
      cards.push({
        id: "top-type",
        theme: "violet",
        label: "Top type",
        body: `<p class="kick">${
          scoped("Your number one type", "Number one type")
        }</p>
<p class="name">${esc(top.name)}</p>
<p class="chip">${num(top.count)} runs</p>
${
          L.topCollectives.length > 1
            ? `<p class="sub">Top collectives: ${
              L.topCollectives.slice(0, 3).map((c) =>
                `<b>${esc(c.name)}</b> ${num(c.count)}`
              ).join(" · ")
            }</p>`
            : ""
        }
${
          line(
            "top-type",
            `You drove ${num(L.distinctTypes)} types across ${
              num(L.distinctBehaviors)
            } behaviors.`,
            o,
          )
        }`,
      });
    }

    cards.push({
      id: "top-behaviors",
      theme: "orange",
      label: "Top behaviors",
      body: `<p class="kick">${
        scoped("Your top behaviors", "Top behaviors")
      }</p>
${rankList(L.topBehaviors, r, "behavior", "runs")}
${
        L.topMethods[0]
          ? line(
            "top-behaviors",
            `On repeat: ${rankMethods(L.topMethods.slice(0, 1), r)[0].name}, ${
              num(L.topMethods[0].count)
            } times.`,
            o,
          )
          : ""
      }`,
    });
  }

  if (L && L.workflowRuns > 0) {
    const longest = L.longestWorkflowRun;
    const lt = longest ? humanDuration(longest.durationMs) : null;
    cards.push({
      id: "top-workflows",
      theme: "sky",
      label: "Top workflows",
      body: `<p class="kick">${num(L.workflowRuns)} workflow runs${
        covered ? "" : ` in ${here}`
      }. The hits:</p>
${rankList(L.topWorkflows, r, "workflow", "runs")}
${
        line(
          "top-workflows",
          `${pct(L.workflowSucceeded, L.workflowRuns)}% finished clean${
            longest && lt && longest.durationMs > 0
              ? `. Longest haul: ${
                r.name("workflow", longest.name)
              }, ${lt.value} ${lt.unit}`
              : ""
          }.`,
          o,
        )
      }`,
    });
  }

  // Months: the account-wide command history when Swamp Club has it, since
  // one repository's history can miss most of a year.
  const clubMonths = C && C.eventsByMonth?.some((v) => v > 0)
    ? C.eventsByMonth
    : null;
  const localMonths = L && L.methodRuns + L.workflowRuns > 0
    ? L.byMonth.map((m) => m.methodRuns + m.workflowRuns)
    : null;
  const totals = clubMonths ?? localMonths;
  if (totals) {
    const max = Math.max(...totals, 1);
    const peak = totals.indexOf(max);
    const big = clubMonths ? C?.busiestDay : L?.busiestDay;
    cards.push({
      id: "months",
      theme: "amber",
      label: "Busiest month",
      body: `<p class="kick">${
        clubMonths
          ? "Your busiest month, by commands across every repo"
          : `Busiest month in ${here}`
      }</p>
<p class="name">${MONTHS[peak]}</p>
<div class="bars" role="img" aria-label="${
        clubMonths ? "Commands per month" : "Runs per month"
      }">${
        totals.map((v, i) =>
          `<div class="bar${i === peak ? " on" : ""}"><i style="height:${
            Math.max(2, Math.round((v / max) * 100))
          }%"></i><span>${MONTHS[i][0]}</span></div>`
        ).join("")
      }</div>
${
        line(
          "months",
          big && dayLabel(big.date)
            ? `Your single biggest day was ${dayLabel(big.date)}: ${
              num(big.count)
            } ${clubMonths ? "commands" : "runs"}.`
            : "",
          o,
        )
      }`,
    });
  }

  if (L && L.methodRuns + L.workflowRuns > 0) {
    const h = L.byHour;
    const hmax = Math.max(...h, 1);
    const peakH = h.indexOf(hmax);
    const wd = [...L.byWeekday].sort((a, b) => b.count - a.count)[0];
    const fullDay: Record<string, string> = {
      Mon: "Mondays",
      Tue: "Tuesdays",
      Wed: "Wednesdays",
      Thu: "Thursdays",
      Fri: "Fridays",
      Sat: "Saturdays",
      Sun: "Sundays",
    };
    cards.push({
      id: "clock",
      theme: "cyan",
      label: "When you swamp",
      body: `<p class="kick">${scoped("Your peak hour", "Peak hour")}</p>
<p class="name">${hourLabel(peakH)}</p>
<div class="bars hours" role="img" aria-label="Method runs by hour of day">${
        h.map((v, i) =>
          `<div class="bar${i === peakH ? " on" : ""}"><i style="height:${
            Math.max(2, Math.round((v / hmax) * 100))
          }%"></i><span>${i % 6 === 0 ? hourLabel(i) : ""}</span></div>`
        ).join("")
      }</div>
${
        line(
          "clock",
          wd && wd.count > 0
            ? `${
              fullDay[wd.day] ?? wd.day
            } were your thing. Times are ${d.timeZone}.`
            : `Times are ${d.timeZone}.`,
          o,
        )
      }`,
    });
  }

  // Streak: Swamp Club's account-wide streak leads when it beats the run
  // streak found in the local history, which is only part of the picture.
  const localStreak = L && L.longestStreak.days > 1 ? L.longestStreak : null;
  const clubStreak = Math.max(C?.bestStreak ?? 0, C?.signInStreak ?? 0);
  if (clubStreak > (localStreak?.days ?? 0)) {
    cards.push({
      id: "streak",
      theme: "pink",
      label: "Streak",
      body: `<p class="kick">Your best Swamp Club streak</p>
<p class="big" data-count="${countAttr(clubStreak)}">${num(clubStreak)}</p>
<p class="unit">${clubStreak === 1 ? "day" : "days in a row"}</p>
${
        C?.signInStreak && C.signInStreak >= clubStreak
          ? `<p class="chip">Still going</p>`
          : ""
      }
${
        localStreak
          ? `<p class="sub">Longest run streak in ${here}: ${
            num(localStreak.days)
          } days, ${dayLabel(localStreak.start)} to ${
            dayLabel(localStreak.end)
          }.</p>`
          : ""
      }
${line("streak", "The swamp noticed.", o)}`,
    });
  } else if (localStreak) {
    cards.push({
      id: "streak",
      theme: "pink",
      label: "Streak",
      body: `<p class="kick">${
        scoped("Your longest run streak", "Longest run streak")
      }</p>
<p class="big" data-count="${countAttr(localStreak.days)}">${
        num(localStreak.days)
      }</p>
<p class="unit">days in a row</p>
<p class="sub">${dayLabel(localStreak.start)} to ${
        dayLabel(localStreak.end)
      }, across ${num(L?.activeDays)} active days this year.</p>
${line("streak", "The swamp noticed.", o)}`,
    });
  }

  if (L) {
    // Whose work you ran: collectives other than your own and swamp's
    // built-in types.
    const mine = new Set([
      "built-in",
      ...(who ? [`@${who}`] : []),
      ...(C?.collectives ?? []).map((c) => `@${c.slug}`),
      ...(d.ownCollectives ?? []).map((c) => `@${c}`),
    ]);
    const creators = L.topCollectives.filter((c) => !mine.has(c.name))
      .slice(0, 4);
    if (creators.length && creators[0].count > 0) {
      cards.push({
        id: "creators",
        theme: "teal",
        label: "Favorite creators",
        body: `<p class="kick">${
          scoped("The builders you ran most", "The builders you ran most")
        }</p>
<p class="name">${esc(creators[0].name)}</p>
<p class="chip">${num(creators[0].count)} runs of their types</p>
${rankList(creators.slice(1), open, "collective", "runs")}
${
          line(
            "creators",
            creators.length > 1
              ? `Your swamp runs on other people's work too: ${creators.length} collectives in your top rotation.`
              : "Somebody built that. You put it to work.",
            o,
          )
        }`,
      });
    }
  }

  if (C && C.totalEvents) {
    const top = C.topSubcommands[0];
    cards.push({
      id: "cli",
      theme: "green",
      label: "Commands",
      body: `<p class="kick">You and your agents ran</p>
<p class="big" data-count="${countAttr(C.eventsThisYear ?? C.totalEvents)}">${
        num(C.eventsThisYear ?? C.totalEvents)
      }</p>
<p class="unit">swamp commands</p>
${
        top
          ? `<p class="sub">Most played: <code>swamp ${esc(top.name)}</code>, ${
            num(top.count)
          } times.</p>`
          : ""
      }
${rankList(C.topSubcommands.slice(1, 5), open, "command", "")}
${
        line(
          "cli",
          C.activeDays ? `Active on ${num(C.activeDays)} days.` : "",
          o,
        )
      }`,
    });
  }

  if (C && C.extensionsPublished > 0) {
    cards.push({
      id: "builder",
      theme: "orange",
      label: "Extensions",
      body: `<p class="kick">You shipped</p>
<p class="big" data-count="${countAttr(C.extensionsPublished)}">${
        num(C.extensionsPublished)
      }</p>
<p class="unit">extension${C.extensionsPublished === 1 ? "" : "s"}</p>
${
        C.topExtensions.length > 1
          ? `<p class="sub">Your top ${C.topExtensions.length} alone were pulled ${
            num(C.topPulls)
          } times.</p>`
          : C.topPulls
          ? `<p class="sub">Pulled ${num(C.topPulls)} times.</p>`
          : ""
      }
${rankList(C.topExtensions, open, "extension", "pulls")}
${
        line(
          "builder",
          gradeLine(C.gradeA, C.topExtensions.length) ??
            "Other people are running your code.",
          o,
        )
      }`,
    });
  }

  if (C && C.labFiled > 0) {
    const shown = C.labRecent.slice(0, 3);
    cards.push({
      id: "lab",
      theme: "red",
      label: "The Lab",
      body: `<p class="kick">In the Lab you've filed</p>
<p class="big" data-count="${countAttr(C.labFiled)}">${num(C.labFiled)}</p>
<p class="unit">issue${C.labFiled === 1 ? "" : "s"}</p>
${C.labShipped ? `<p class="chip">${num(C.labShipped)} shipped</p>` : ""}
${
        shown.length
          ? `<ul class="issues">${
            shown.map((i) =>
              `<li><span class="tag">${esc(i.type)}</span><span>#${
                esc(i.number)
              } ${esc(i.title)}</span><em>${esc(i.status)}</em></li>`
            ).join("")
          }</ul>`
          : ""
      }
${
        line(
          "lab",
          C.labShipped
            ? `${
              pct(C.labShipped, C.labFiled)
            }% of what you reported made it into swamp.`
            : "Every report makes the swamp a little less murky.",
          o,
        )
      }`,
    });
  }

  if (L?.comeback) {
    const cb = L.comeback;
    cards.push({
      id: "comeback",
      theme: "teal",
      label: "Comeback",
      body: `<p class="kick">${
        covered ? "Comeback of the year" : `Comeback of the year, in ${here}`
      }</p>
<p class="name">${esc(r.name("workflow", cb.name))}</p>
<p class="big" data-count="${countAttr(cb.failures)}">${num(cb.failures)}</p>
<p class="unit">failures in a row</p>
${
        line(
          "comeback",
          `Then it ran clean on ${
            isoDay(cb.recoveredAt, d.timeZone)
          }. You didn't give up on it.`,
          o,
        )
      }`,
    });
  }

  const S = C?.standing;
  if (S?.alltime) {
    const a = S.alltime;
    const others: string[] = [];
    if (S.week) {
      others.push(
        `This week #${num(S.week.rank)}${
          S.week.total ? ` of ${num(S.week.total)}` : ""
        }`,
      );
    }
    if (S.streaks) {
      others.push(
        `Streaks #${num(S.streaks.rank)}${
          S.streaks.total ? ` of ${num(S.streaks.total)}` : ""
        }`,
      );
    }
    cards.push({
      id: "standing",
      theme: "green",
      label: "Leaderboard",
      body: `<p class="kick">On the all-time leaderboard you're</p>
<p class="big">#${num(a.rank)}</p>
${a.total ? `<p class="unit">of ${num(a.total)} swampers</p>` : ""}
${a.total ? `<p class="chip">${topPercent(a.rank, a.total)}</p>` : ""}
${others.length ? `<p class="sub">${esc(others.join(" · "))}</p>` : ""}
${
        line(
          "standing",
          a.above
            ? `Next up: @${a.above.username}, ${
              num(a.above.value - a.value)
            } points ahead.`
            : "Nobody above you. The whole swamp is looking up.",
          o,
        )
      }`,
    });

    const rows: Array<[Rival | null, boolean]> = [
      [a.above, false],
      [{
        username: who ?? "you",
        rank: a.rank,
        value: a.value,
        tierName: C?.tierName ?? null,
      }, true],
      [a.below, false],
    ];
    const near = [a.above, a.below].filter((x): x is Rival => !!x)
      .sort((x, y) =>
        Math.abs(x.value - a.value) - Math.abs(y.value - a.value)
      )[0];
    if (near) {
      cards.push({
        id: "rivals",
        theme: "pink",
        label: "Rivals",
        body: `<p class="kick">${
          Math.abs(near.value - a.value) <= a.value * 0.05
            ? "Your score twin"
            : "Your nearest rival"
        }</p>
<p class="name">@${esc(near.username)}</p>
<p class="chip">${num(Math.abs(near.value - a.value))} points apart</p>
<ol class="rank rivals">${
          rows.filter(([r]) => r).map(([r, me]) => {
            const x = r as Rival;
            const diff = x.value - a.value;
            return `<li${me ? ' class="me"' : ""}><span class="pos">#${
              num(x.rank)
            }</span><span class="who"><b>@${esc(x.username)}</b>${
              x.tierName ? `<small>${esc(x.tierName)}</small>` : ""
            }</span><span class="ct">${compact(x.value)}<small>${
              me ? "you" : diff > 0 ? `+${compact(diff)}` : `−${compact(-diff)}`
            }</small></span></li>`;
          }).join("")
        }</ol>
${
          line(
            "rivals",
            Math.abs(near.value - a.value) <= a.value * 0.1
              ? near.value > a.value
                ? `Close enough to catch. @${near.username} sits one place above you.`
                : `@${near.username} is right on your tail, one place below.`
              : near.value > a.value
              ? `@${near.username} holds the next place up. Plenty of swamp left to cover.`
              : `@${near.username} is next in line, a long way back.`,
            o,
          )
        }`,
      });
    }
  }

  if (C && C.tierClimb.length > (C.tierAtStart ? 0 : 1)) {
    const climb = C.tierClimb;
    const promotions = climb.length - (C.tierAtStart ? 0 : 1);
    const from = C.tierAtStart ?? climb[0].tierName;
    const to = climb[climb.length - 1].tierName;
    // Keep the ladder short: the start, a gap marker, then the latest steps.
    const steps = climb.length > 7
      ? [climb[0], null, ...climb.slice(-5)]
      : climb;
    const first = C.badgesThisYear.find((b) =>
      b.exclusive && /^First /.test(b.name)
    );
    cards.push({
      id: "climb",
      theme: "amber",
      label: "Tier climb",
      body: `<p class="kick">You climbed</p>
<p class="big" data-count="${countAttr(promotions)}">${num(promotions)}</p>
<p class="unit">tier${promotions === 1 ? "" : "s"}</p>
<ol class="ladder">${
        steps.map((s, i) =>
          s
            ? `<li${i === steps.length - 1 ? ' class="on"' : ""}><b>${
              esc(s.tierName)
            }</b><span>${dayLabel(s.date)}</span></li>`
            : `<li class="gap" aria-hidden="true"><b>⋮</b></li>`
        ).join("")
      }</ol>
${
        line(
          "climb",
          first
            ? `You were the first swamper ever to reach ${
              first.name.replace(/^First /, "")
            }.`
            : `From ${from} to ${to}.`,
          o,
        )
      }`,
    });
  }

  if (C && C.score && C.scoreSources.length > 1) {
    const max = C.scoreSources[0].count || 1;
    const lead = C.scoreSources[0];
    cards.push({
      id: "points",
      theme: "magenta",
      label: "Score",
      body: `<p class="kick">Your Swamp Club score</p>
<p class="big" data-count="${countAttr(C.score)}">${num(C.score)}</p>
<p class="unit">points</p>
<ul class="hbars" role="img" aria-label="Points by source">${
        C.scoreSources.map((s) =>
          `<li><span>${esc(s.name)}</span><i style="--w:${
            Math.max(1, Math.round((s.count / max) * 100))
          }%"></i><b>${compact(s.count)}</b></li>`
        ).join("")
      }</ul>
${
        line(
          "points",
          `${lead.name} brought in ${pct(lead.count, C.score)}% of it.`,
          o,
        )
      }`,
    });
  }

  if (C && (C.tierName || C.badgesThisYear.length)) {
    const shown = [...C.badgesThisYear]
      .sort((a, b) => Number(b.exclusive) - Number(a.exclusive))
      .slice(0, 8);
    const more = C.badgesThisYear.length - shown.length;
    const g = C.genesis;
    cards.push({
      id: "club",
      theme: "violet",
      label: "Swamp Club",
      body: `<p class="kick">In Swamp Club you're a</p>
<p class="name">${esc(C.tierName ?? "Swamper")}</p>
${
        C.scoreGained && C.score && C.scoreGained !== C.score
          ? `<p class="chip">${num(C.scoreGained)} points this year</p>`
          : C.tierOrdinal
          ? `<p class="chip">Tier ${num(C.tierOrdinal)}</p>`
          : ""
      }
${
        shown.length
          ? `<p class="sub">${num(C.badgesThisYear.length)} badge${
            C.badgesThisYear.length === 1 ? "" : "s"
          } earned this year</p><ul class="badges">${
            shown.map((b) =>
              `<li${b.exclusive ? ' class="x"' : ""} title="${
                esc(b.description)
              }">${b.exclusive ? "★ " : ""}${esc(b.name)}</li>`
            ).join("")
          }${more > 0 ? `<li>+${num(more)} more</li>` : ""}</ul>`
          : ""
      }
${
        C.collectives.length
          ? `<p class="sub">Collectives: ${
            C.collectives.slice(0, 4).map((c) =>
              `<b>${esc(c.name)}</b> <small>${esc(c.role)}</small>`
            ).join(" · ")
          }</p>`
          : ""
      }
${
        g && g.deedsTotal
          ? `<div class="meter"><p><span>Genesis · tier ${num(g.tier)}/${
            num(g.totalTiers)
          }</span><span>${num(g.deedsDone)}/${
            num(g.deedsTotal)
          } deeds</span></p><i style="--w:${
            pct(g.deedsDone, g.deedsTotal)
          }%"></i></div>`
          : ""
      }
${
        line(
          "club",
          [
            C.writingsThisYear.length
              ? `${num(C.writingsThisYear.length)} writing${
                C.writingsThisYear.length === 1 ? "" : "s"
              } approved.`
              : "",
            C.showcaseTitles[0] ? `Showcased: “${C.showcaseTitles[0]}”.` : "",
          ].filter(Boolean).join(" "),
          o,
        )
      }`,
    });
  }

  cards.push({
    id: "persona",
    theme: "magenta",
    label: "Your swamp persona",
    body: `<p class="kick">Your swamp persona</p>
<p class="name xl">${esc(d.persona.name)}</p>
<p class="sub">${esc(d.persona.tagline)}</p>
${line("persona", d.persona.why, o)}`,
  });

  const facts: Array<[string, string]> = [];
  // These facts also go on the share image, so a local count never appears
  // there without saying what it covers.
  const localTag = covered ? "" : `, ${scopeTag}`;
  if (wide) {
    facts.push(["Method runs", num(wide)]);
    if (C?.workflowInvocations) {
      facts.push(["Workflow runs", num(C.workflowInvocations)]);
    }
  } else {
    if (L?.methodRuns) {
      facts.push([`Method runs${localTag}`, num(L.methodRuns)]);
    }
    if (L?.workflowRuns) {
      facts.push([`Workflow runs${localTag}`, num(L.workflowRuns)]);
    }
  }
  if (C?.eventsThisYear || C?.totalEvents) {
    facts.push(["Commands", num(C.eventsThisYear ?? C.totalEvents)]);
  }
  const bestStreak = Math.max(clubStreak, localStreak?.days ?? 0);
  if (bestStreak) facts.push(["Best streak", `${num(bestStreak)} days`]);
  if (C?.extensionsPublished) {
    facts.push(["Extensions", num(C.extensionsPublished)]);
  }
  if (C?.labShipped) facts.push(["Lab shipped", num(C.labShipped)]);
  if (C?.tierName) facts.push(["Tier", C.tierName]);
  if (C?.standing?.alltime) {
    facts.push(["Leaderboard", `#${num(C.standing.alltime.rank)}`]);
  }
  const tops = (title: string, items: Ranked[], kind: string) =>
    items.length
      ? `<div><h3>${esc(title)}</h3><ol>${
        items.slice(0, 3).map((i) => `<li>${esc(r.name(kind, i.name))}</li>`)
          .join("")
      }</ol></div>`
      : "";
  const topCmds = C && !L?.methodRuns
    ? tops("Top commands", C.topSubcommands, "command").replace(
      /<li>/g,
      "<li>swamp ",
    )
    : "";
  cards.push({
    id: "summary",
    theme: "cyan",
    label: "Summary",
    body: `<p class="kick">${who ? `@${esc(who)} · ` : ""}Swamp Wrapped ${
      esc(d.year)
    }</p>
<p class="name">${esc(d.persona.name)}</p>
<div class="panel">
<div class="tops">${
      tops(
        covered
          ? "Top behaviors"
          : `Top behaviors, ${repoN > 1 ? `${repoN} repos` : "this repo"}`,
        L?.topBehaviors ?? [],
        "behavior",
      )
    }${
      tops(
        covered
          ? "Top workflows"
          : `Top workflows, ${repoN > 1 ? `${repoN} repos` : "this repo"}`,
        L?.topWorkflows ?? [],
        "workflow",
      )
    }${topCmds}</div>
<dl class="facts">${
      facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`)
        .join("")
    }</dl>
</div>
${o.closingNote ? `<p class="note">${esc(o.closingNote)}</p>` : ""}
<p class="share"><button type="button" data-save="1080x1920">Save image · tall</button><button type="button" data-save="1920x1080">Save image · wide</button></p>
<p class="foot"><span>Fan-made with @dougschaefer/swamp-wrapped · not an official Swamp Club page</span><button type="button" id="replay">Replay</button></p>
<script type="application/json" id="share-data">${
      jsonForScript({
        year: d.year,
        who: who ?? "",
        tier: C?.tierName ?? "",
        persona: d.persona.name,
        tagline: d.persona.tagline,
        facts,
      })
    }</script>`,
  });

  return cards;
}

/** The two display fonts, embedded so the page makes no requests. */
const FONTS =
  `@font-face{font-family:"Orbitron";font-style:normal;font-weight:500 900;font-display:swap;src:url(${
    fontDataUrl(ORBITRON_WOFF2_HEX)
  }) format("woff2")}` +
  `@font-face{font-family:"Chakra Petch";font-style:normal;font-weight:600;font-display:swap;src:url(${
    fontDataUrl(CHAKRA_PETCH_600_WOFF2_HEX)
  }) format("woff2")}`;

const CSS = `
:root{color-scheme:dark;--hud:"Chakra Petch",ui-sans-serif,system-ui,sans-serif;--disp:"Orbitron","Chakra Petch",ui-sans-serif,sans-serif;--mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace}
*{box-sizing:border-box;min-width:0}
html,body{height:100%;margin:0}
body{background:#000;color:#e5e7eb;font:16px/1.5 "Inter",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;overflow:hidden;display:grid;place-items:center}
.deck{position:relative;width:min(100vw,calc(100vh * .5625),520px);height:min(100vh,calc(100vw / .5625),924px);width:min(100vw,calc(100dvh * .5625),520px);height:min(100dvh,calc(100vw / .5625),924px);overflow:hidden;border:1px solid rgb(255 255 255 / .12);box-shadow:0 0 70px rgb(34 211 238 / .14)}
.track{display:flex;height:100%;overflow-x:auto;overflow-y:hidden;scroll-snap-type:x mandatory;scrollbar-width:none;overscroll-behavior-x:contain}
.track::-webkit-scrollbar{display:none}
.card{flex:0 0 100%;height:100%;scroll-snap-align:start;scroll-snap-stop:always;position:relative;overflow-x:hidden;overflow-y:auto;scrollbar-width:none;container-type:size;color:#f3f4f6;padding:clamp(112px,16vh,150px) clamp(20px,6vw,34px) clamp(28px,5vh,48px);display:flex;flex-direction:column;justify-content:flex-start;gap:clamp(6px,1.4cqh,14px);
background:radial-gradient(110% 60% at 100% 0%,color-mix(in srgb,var(--accent) 20%,transparent),transparent 62%),radial-gradient(90% 45% at 0% 100%,color-mix(in srgb,var(--alt) 10%,transparent),transparent 70%),linear-gradient(rgb(255 255 255 / .045) 1px,transparent 1px) 0 0/28px 28px,linear-gradient(90deg,rgb(255 255 255 / .045) 1px,transparent 1px) 0 0/28px 28px,#040706}
.card::-webkit-scrollbar{display:none}
.deck::after{content:"";position:absolute;inset:0;z-index:2;pointer-events:none;background:repeating-linear-gradient(transparent 0 3px,rgb(0 0 0 / .09) 3px 4px)}
.card>*{position:relative;z-index:1;margin:0}
.card>.hud{position:absolute;top:clamp(62px,9.5cqh,80px);left:clamp(20px,7cqw,34px);right:clamp(20px,7cqw,34px);display:flex;align-items:center;gap:10px;font:600 12px/1 var(--hud);letter-spacing:.28em;text-transform:uppercase;color:#fff}
.hud b{color:var(--accent);font-weight:600;letter-spacing:.12em}
.hud::after{content:"";flex:1;height:1px;background:rgb(255 255 255 / .18)}
.card>.ghost{position:absolute;right:0;bottom:0;overflow:hidden;height:50cqw;z-index:0;font:900 56cqw/1 var(--disp);letter-spacing:-.04em;color:transparent;-webkit-text-stroke:1px color-mix(in srgb,var(--accent) 28%,transparent);pointer-events:none;user-select:none}
.kick{font:600 clamp(13px,4cqw,18px)/1.3 var(--hud);letter-spacing:.16em;text-transform:uppercase;color:#d1d5db}
.mega{font:900 31cqw/.9 var(--disp);color:#fff;letter-spacing:-.02em;text-shadow:0 0 28px color-mix(in srgb,var(--accent) 60%,transparent)}
.title{font:900 11.5cqw/1 var(--disp);text-transform:uppercase;letter-spacing:.02em}
.title .a{color:#2ee6d6;text-shadow:3px 3px 0 #d946ef}
.title .b{display:block;color:#b8679f;text-shadow:3px 3px 0 #f472d0}
.big{font-family:var(--disp);font-weight:900;font-size:min(24cqw,calc(100cqw / var(--n,4)),140px);line-height:.95;color:var(--accent);text-shadow:0 0 24px color-mix(in srgb,var(--accent) 55%,transparent);font-variant-numeric:tabular-nums;white-space:nowrap}
.unit{font:600 clamp(16px,5.6cqw,26px)/1.1 var(--hud);letter-spacing:.2em;text-transform:uppercase;color:#fff}
.name{font:800 clamp(22px,8.6cqw,50px)/1.08 var(--disp);color:var(--accent);text-shadow:0 0 18px color-mix(in srgb,var(--accent) 40%,transparent);overflow-wrap:anywhere}
.name.xl{font-size:clamp(26px,10.5cqw,60px)}
.sub{font-size:clamp(14px,4.1cqw,18px);color:#d1d5db}
.sub b{color:#fff;font-weight:600}
.sub small{font:600 10px var(--hud);letter-spacing:.18em;text-transform:uppercase;color:var(--accent)}
.say{font-size:clamp(15px,4.4cqw,19px);color:#f3f4f6;max-width:36ch;border-left:2px solid var(--accent);padding-left:12px}
.chip{align-self:flex-start;font:600 clamp(12px,3.4cqw,14px)/1 var(--hud);letter-spacing:.18em;text-transform:uppercase;color:var(--accent);border:1px solid var(--accent);background:color-mix(in srgb,var(--accent) 10%,transparent);padding:9px 12px;box-shadow:0 0 14px color-mix(in srgb,var(--accent) 25%,transparent)}
.chip::before{content:"◆ "}
.hint{font:600 12px var(--hud);letter-spacing:.24em;text-transform:uppercase;color:#4ade80;margin-top:2cqh}
code{font-family:var(--mono);color:#4ade80;background:#08130e;border:1px solid rgb(255 255 255 / .14);padding:1px 6px;overflow-wrap:anywhere}
.rank{list-style:none;padding:0;display:grid}
.rank li{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:14px;align-items:center;padding-block:clamp(6px,1.3cqh,11px);border-bottom:1px solid rgb(255 255 255 / .09)}
.pos{font:600 clamp(16px,5cqw,22px)/1 var(--hud);color:var(--accent);min-width:1em}
.who b{display:block;font-weight:600;font-size:clamp(15px,4.6cqw,20px);line-height:1.15;color:var(--alt);overflow-wrap:anywhere}
.who small{display:block;font-size:12px;color:#9ca3af;overflow-wrap:anywhere}
.ct{font:600 clamp(14px,4.2cqw,18px)/1.1 var(--hud);color:#fbbf24;font-variant-numeric:tabular-nums;text-align:right}
.ct small{display:block;font-size:10px;letter-spacing:.2em;text-transform:uppercase;color:#9ca3af}
.bars{display:flex;align-items:flex-end;gap:3px;height:clamp(90px,25cqh,230px);margin-block:1cqh;border-bottom:1px solid rgb(255 255 255 / .25)}
.bar{flex:1;height:100%;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:5px}
.bar i{display:block;width:100%;background:rgb(255 255 255 / .1);border-top:1px solid rgb(255 255 255 / .35)}
.bar.on i{background:var(--accent);border-color:#fff;box-shadow:0 0 18px var(--accent)}
.bar span{font:600 11px var(--hud);letter-spacing:.08em;text-transform:uppercase;color:#9ca3af;height:14px;white-space:nowrap;transform:translateY(20px)}
.bars{margin-bottom:calc(1cqh + 18px)}
.hours{gap:2px}
.hbars{list-style:none;padding:0;display:grid;gap:8px}
.hbars li{display:grid;grid-template-columns:7.5em minmax(0,1fr) 3.6em;gap:10px;align-items:center;font:600 12px/1 var(--hud);letter-spacing:.12em;text-transform:uppercase;color:#d1d5db}
.hbars i{display:block;height:10px;width:var(--w);background:var(--accent);box-shadow:0 0 12px color-mix(in srgb,var(--accent) 50%,transparent)}
.hbars b{color:#fbbf24;text-align:right;font-weight:600;letter-spacing:.04em}
.ladder{list-style:none;padding:0;margin:0;display:flex;flex-direction:column-reverse;border-left:1px solid rgb(255 255 255 / .2);margin-left:5px}
.ladder li{display:flex;justify-content:space-between;gap:10px;align-items:baseline;padding:5px 0 5px 16px;position:relative;font:600 clamp(12px,3.6cqw,15px)/1.2 var(--hud);letter-spacing:.12em;text-transform:uppercase;color:#9ca3af}
.ladder li::before{content:"";position:absolute;left:-5px;top:50%;width:9px;height:9px;margin-top:-4.5px;background:#040706;border:1px solid rgb(255 255 255 / .45)}
.ladder li.on{color:var(--accent)}
.ladder li.on::before{background:var(--accent);border-color:#fff;box-shadow:0 0 12px var(--accent)}
.ladder li.gap::before{display:none}
.ladder li span{font-size:11px;letter-spacing:.14em;color:#6b7280}
.rivals li.me{background:color-mix(in srgb,var(--accent) 12%,transparent);border:1px solid var(--accent);padding-inline:10px;box-shadow:0 0 16px color-mix(in srgb,var(--accent) 25%,transparent)}
.rivals li.me .who b{color:#fff}
.issues{list-style:none;padding:0;display:grid;gap:8px}
.issues li{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 10px;font-size:clamp(13px,3.7cqw,15px);line-height:1.3;border-bottom:1px solid rgb(255 255 255 / .09);padding-bottom:8px}
.issues li>span:nth-child(2){overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.issues .tag{font:600 10px/1 var(--hud);letter-spacing:.18em;text-transform:uppercase;color:var(--accent);border:1px solid currentColor;padding:4px 6px;align-self:start}
.issues em{grid-column:2;font:600 10px var(--hud);font-style:normal;letter-spacing:.2em;text-transform:uppercase;color:#fbbf24}
.badges{list-style:none;padding:0;display:flex;flex-wrap:wrap;gap:6px}
.badges li{font:600 11px/1 var(--hud);letter-spacing:.14em;text-transform:uppercase;color:#a5f3fc;border:1px solid rgb(34 211 238 / .55);background:rgb(34 211 238 / .06);padding:6px 9px}
.badges li.x{color:#fde68a;border-color:#fbbf24;background:rgb(251 191 36 / .1);box-shadow:0 0 12px rgb(251 191 36 / .35)}
.meter p{display:flex;justify-content:space-between;margin:0 0 6px;font:600 11px var(--hud);letter-spacing:.2em;text-transform:uppercase;color:#d1d5db}
.meter i{display:block;height:8px;background:linear-gradient(90deg,var(--accent) var(--w),rgb(255 255 255 / .1) var(--w));box-shadow:0 0 14px color-mix(in srgb,var(--accent) 35%,transparent);border:1px solid rgb(255 255 255 / .15)}
.panel{position:relative;border:1px solid rgb(255 255 255 / .14);background:rgb(0 0 0 / .45);padding:clamp(12px,3.5cqw,18px);display:grid;gap:14px}
.panel::before,.panel::after{content:"";position:absolute;width:12px;height:12px;border:2px solid var(--accent)}
.panel::before{top:-2px;left:-2px;border-right:0;border-bottom:0}
.panel::after{bottom:-2px;right:-2px;border-left:0;border-top:0}
.tops{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.tops:empty{display:none}
.tops h3{margin:0 0 6px;font:600 11px var(--hud);letter-spacing:.2em;text-transform:uppercase;color:var(--accent)}
.tops ol{margin:0;padding-left:1.2em;font-weight:600;font-size:clamp(13px,3.8cqw,16px);color:var(--alt);overflow-wrap:anywhere}
.facts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 14px;margin:0}
.facts dt{font:600 10px var(--hud);letter-spacing:.2em;text-transform:uppercase;color:#9ca3af}
.facts dd{margin:2px 0 0;font:800 clamp(15px,5cqw,24px)/1.1 var(--disp);color:#fff;overflow-wrap:anywhere}
.note{font-size:clamp(14px,4cqw,17px);color:#f3f4f6;border-left:2px solid var(--alt);padding-left:12px}
.foot{font:600 10px/1.5 var(--hud);letter-spacing:.16em;text-transform:uppercase;color:#6b7280;display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.share{display:flex;gap:8px;flex-wrap:wrap}
.share button{font:600 11px var(--hud);letter-spacing:.16em;text-transform:uppercase;color:#22d3ee;background:rgb(8 51 68 / .45);border:1px solid #22d3ee;min-height:44px;padding:0 14px;cursor:pointer}
.share button:hover{color:#fff;border-color:#fff}
.foot button{font:600 12px var(--hud);letter-spacing:.2em;text-transform:uppercase;color:#4ade80;background:rgb(5 46 22 / .5);border:1px solid #22c55e;min-height:44px;padding:0 18px;cursor:pointer}
.prog{position:absolute;top:0;left:0;right:0;z-index:3;display:flex;gap:3px;padding:12px 12px 0}
.prog span{flex:1;height:3px;background:rgb(255 255 255 / .2);overflow:hidden}
.prog span i{display:block;height:100%;width:0;background:#4ade80;box-shadow:0 0 8px #4ade80}
.prog span.done i{width:100%}
.ctl{position:absolute;top:20px;right:10px;z-index:3;display:flex;gap:6px}
.ctl button{min-height:40px;min-width:40px;padding:0;border:1px solid rgb(255 255 255 / .25);color:#fff;font:600 16px var(--hud);background:rgb(0 0 0 / .55);cursor:pointer}
.ctl button:hover,.foot button:hover{border-color:#4ade80;color:#4ade80}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
:focus-visible{outline:2px solid #4ade80;outline-offset:2px}
@media (pointer:coarse){.ctl button{min-height:44px;min-width:44px}}
@media (prefers-reduced-motion:no-preference){
.card.live>.kick,.card.live>.big,.card.live>.name,.card.live>.mega,.card.live>.title{animation:rise .55s cubic-bezier(.2,.8,.2,1) both}
.card.live>.big,.card.live>.name,.card.live>.mega{animation:rise .55s cubic-bezier(.2,.8,.2,1) .1s both,flick .7s steps(1) .1s both}
.card.live>.ghost{animation:drift 10s ease-in-out infinite alternate}
.card.live .bar.on i,.card.live .hbars i{animation:grow .8s cubic-bezier(.2,.8,.2,1) both}
@keyframes rise{from{transform:translateY(22px);opacity:0}}
@keyframes flick{0%{filter:brightness(2.4)}12%{filter:brightness(.5)}22%{filter:brightness(1.8)}34%{filter:brightness(.7)}48%,100%{filter:none}}
@keyframes drift{to{transform:translate3d(-3%,-2%,0)}}
@keyframes grow{from{clip-path:inset(100% 0 0 0)}}
.track{scroll-behavior:smooth}
}
@media print{.share{display:none}}
@media print{body{overflow:visible;display:block;background:#000}.deck{width:100%;height:auto;box-shadow:none;border:0}.track{display:block;overflow:visible}.card{height:100vh;break-after:page;-webkit-print-color-adjust:exact;print-color-adjust:exact}.prog,.ctl{display:none}}
`;

const SCRIPT = `{
const track=document.querySelector('.track');
const cards=[...track.children];
const prog=document.querySelector('.prog');
const playBtn=document.getElementById('play');
const auto=Number(document.body.dataset.auto)||0;
const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
let cur=0,timer=null,start=0,paused=auto<=0,raf=0;
prog.innerHTML=cards.map(()=>'<span><i></i></span>').join('');
const bars=[...prog.children];
// Where card i starts, measured, not assumed: with fractional display
// scaling a card is not a whole number of pixels wide.
const pos=i=>cards[i].offsetLeft-cards[0].offsetLeft;
const nearest=()=>{let b=0,d=Infinity;for(let i=0;i<cards.length;i++){const k=Math.abs(pos(i)-track.scrollLeft);if(k<d){d=k;b=i}}return b};
const jump=i=>{track.style.scrollBehavior='auto';track.scrollLeft=pos(i);track.style.scrollBehavior=''};
let fixes=0,fixCard=-1;
const go=i=>{i=Math.max(0,Math.min(cards.length-1,i));fixes=0;track.scrollTo({left:pos(i),behavior:reduce?'auto':'smooth'})};
const fmt=n=>Math.round(n).toLocaleString('en-US');
const count=card=>{if(reduce)return;for(const el of card.querySelectorAll('[data-count]')){const to=Number(el.dataset.count);if(!(to>0))continue;const t0=performance.now();const step=t=>{const k=Math.min(1,(t-t0)/1100);el.textContent=fmt(to*(1-(1-k)**3));if(k<1)requestAnimationFrame(step)};requestAnimationFrame(step)}};
const tick=()=>{cancelAnimationFrame(raf);const bar=bars[cur].firstChild;if(paused||!auto){bar.style.width='';return}const el=performance.now()-start;const k=Math.min(1,el/(auto*1000));bar.style.width=(k*100)+'%';if(k>=1){if(cur<cards.length-1)go(cur+1);else{paused=true;sync()}return}raf=requestAnimationFrame(tick)};
const sync=()=>{bars.forEach((b,i)=>{b.classList.toggle('done',i<cur);b.firstChild.style.width=i<cur?'100%':''});playBtn.textContent=paused?'▶':'❚❚';playBtn.setAttribute('aria-label',paused?'Play':'Pause');start=performance.now();tick()};
// Scroll snapping should leave the track on a card. Where a browser lets it
// rest between two (seen in Firefox on Linux), put it on the nearer one.
// At most three tries per card, so a browser that pulls the track back does
// not turn the correction into a jitter.
const onSettle=()=>{if(touching)return;const i=nearest();if(Math.abs(track.scrollLeft-pos(i))>1){if(i!==fixCard){fixCard=i;fixes=0}if(fixes<3){fixes++;jump(i)}}else{fixes=0}if(i===cur&&cards[i].classList.contains('live'))return;cards[cur].classList.remove('live');cur=i;cards[cur].classList.add('live');document.getElementById('where').textContent='Card '+(cur+1)+' of '+cards.length+': '+cards[cur].getAttribute('aria-label');count(cards[cur]);sync()};
let st=0,touching=false;const settleSoon=()=>{clearTimeout(st);st=setTimeout(onSettle,90)};
track.addEventListener('scroll',settleSoon,{passive:true});
track.addEventListener('touchstart',()=>{touching=true},{passive:true});
for(const ev of ['touchend','touchcancel'])track.addEventListener(ev,e=>{touching=!!(e.touches&&e.touches.length);if(!touching){fixes=0;settleSoon()}},{passive:true});
track.addEventListener('click',e=>{if(e.target.closest('a,button'))return;const r=track.getBoundingClientRect();go(e.clientX-r.left<r.width*.3?cur-1:cur+1)});
addEventListener('keydown',e=>{if(e.target&&e.target.closest&&e.target.closest('button,a'))return;if(e.key==='ArrowRight'||e.key===' '){e.preventDefault();go(cur+1)}else if(e.key==='ArrowLeft'){e.preventDefault();go(cur-1)}else if(e.key==='Home')go(0);else if(e.key==='End')go(cards.length-1)});
playBtn.addEventListener('click',()=>{paused=!paused;if(!paused&&cur===cards.length-1)go(0);sync()});
document.getElementById('prev').addEventListener('click',()=>go(cur-1));
document.getElementById('next').addEventListener('click',()=>go(cur+1));
const rp=document.getElementById('replay');if(rp)rp.addEventListener('click',()=>{paused=auto<=0;go(0)});
document.addEventListener('visibilitychange',()=>{if(document.hidden&&!paused){paused=true;sync()}});
const shareEl=document.getElementById('share-data');
// Inside a Claude artifact the viewer blocks plain downloads and offers its
// own save; it resolves later, or never, so the buttons work without it.
let hostSave=null;try{if(window.claude&&typeof window.claude.use==='function')window.claude.use('downloads').then(n=>{hostSave=n||null},()=>{})}catch(e){}
const drawShare=(W,H)=>{
const D=JSON.parse(shareEl.textContent);const wide=W>H;
const cv=document.createElement('canvas');cv.width=W;cv.height=H;const x=cv.getContext('2d');
const disp='"Orbitron","Chakra Petch",sans-serif',hud='"Chakra Petch",sans-serif';
x.fillStyle='#040706';x.fillRect(0,0,W,H);
const glow=(cx,cy,r,c)=>{const g=x.createRadialGradient(cx,cy,0,cx,cy,r);g.addColorStop(0,c);g.addColorStop(1,'rgba(0,0,0,0)');x.fillStyle=g;x.fillRect(0,0,W,H)};
glow(W,0,Math.max(W,H)*.6,'rgba(34,211,238,.22)');glow(0,H,Math.max(W,H)*.5,'rgba(244,114,182,.12)');
x.strokeStyle='rgba(255,255,255,.045)';x.lineWidth=1;
for(let i=0;i<=W;i+=60){x.beginPath();x.moveTo(i+.5,0);x.lineTo(i+.5,H);x.stroke()}
for(let j=0;j<=H;j+=60){x.beginPath();x.moveTo(0,j+.5);x.lineTo(W,j+.5);x.stroke()}
const text=(t,px,py,font,size,color,o)=>{o=o||{};let s=size;x.letterSpacing=(o.ls||0)+'px';
for(;;){x.font=(o.w||600)+' '+s+'px '+font;if(!o.max||x.measureText(t).width<=o.max||s<=14)break;s-=2}
x.shadowColor=o.glow||'transparent';x.shadowBlur=o.glow?s*.35:0;x.shadowOffsetX=0;x.shadowOffsetY=0;
if(o.off){x.shadowColor='transparent';x.fillStyle=o.off;x.fillText(t,px+s*.045,py+s*.045)}
x.fillStyle=color;x.fillText(t,px,py);x.shadowBlur=0;return s};
x.textBaseline='alphabetic';
const pad=wide?110:90;const colW=wide?W*.5-pad-40:W-pad*2;let y=wide?190:230;
text('[ SWAMP WRAPPED '+D.year+' ]',pad,y-90,hud,wide?26:30,'#22d3ee',{ls:8,max:colW});
const kick=((D.who?'@'+D.who:'')+(D.who&&D.tier?'  ·  ':'')+D.tier).toUpperCase();
if(kick)text(kick,pad,y,hud,wide?32:38,'#d1d5db',{ls:5,max:colW});
const ys=wide?210:270;y+=ys*.95;text(String(D.year),pad-6,y,disp,ys,'#fff',{w:900,glow:'rgba(34,211,238,.75)',max:colW});
const ts=wide?92:118;y+=ts*1.15;text('SWAMP',pad,y,disp,ts,'#2ee6d6',{w:900,off:'#d946ef',max:colW});
y+=ts*1.02;text('WRAPPED',pad,y,disp,ts,'#b8679f',{w:900,off:'#f472d0',max:colW});
y+=wide?110:140;text('YOUR SWAMP PERSONA',pad,y,hud,wide?24:28,'#9ca3af',{ls:7});
y+=wide?78:96;const ps=text(D.persona,pad,y,disp,wide?64:80,'#e879f9',{w:800,glow:'rgba(232,121,249,.5)',max:colW});
if(D.tagline){y+=ps*.75+10;text(D.tagline,pad,y,hud,wide?26:32,'#d1d5db',{max:colW,w:400})}
const facts=D.facts.slice(0,8);if(facts.length){
const px0=wide?W*.5+40:pad,pw=wide?W*.5-pad-40:W-pad*2;
const rows=Math.ceil(facts.length/2);const rh=wide?170:150;
const ph=rows*rh+70;const py0=wide?(H-ph)/2:Math.min(y+90,H-ph-150);
x.fillStyle='rgba(0,0,0,.45)';x.fillRect(px0,py0,pw,ph);x.strokeStyle='rgba(255,255,255,.14)';x.strokeRect(px0+.5,py0+.5,pw,ph);
x.strokeStyle='#22d3ee';x.lineWidth=4;const b=26;
x.beginPath();x.moveTo(px0,py0+b);x.lineTo(px0,py0);x.lineTo(px0+b,py0);x.stroke();
x.beginPath();x.moveTo(px0+pw-b,py0+ph);x.lineTo(px0+pw,py0+ph);x.lineTo(px0+pw,py0+ph-b);x.stroke();
facts.forEach((f,i)=>{const cx=px0+44+(i%2)*(pw/2-10),cy=py0+78+Math.floor(i/2)*rh;
text(String(f[0]).toUpperCase(),cx,cy,hud,wide?22:24,'#9ca3af',{ls:5,max:pw/2-70});
text(String(f[1]),cx,cy+(wide?64:60),disp,wide?52:50,'#fff',{w:800,max:pw/2-70})})}
text('MADE WITH @DOUGSCHAEFER/SWAMP-WRAPPED  ·  FAN-MADE, NOT AN OFFICIAL SWAMP CLUB PAGE',pad,H-(wide?60:80),hud,wide?18:20,'#6b7280',{ls:3,max:W-pad*2});
return cv};
const saveShare=async btn=>{
if(btn.disabled)return;btn.disabled=true;const label=btn.textContent;
try{await saveImage(btn)}catch(e){btn.textContent='Could not save';setTimeout(()=>{btn.textContent=label},2500)}
btn.disabled=false};
const saveImage=async btn=>{
const wh=btn.dataset.save.split('x').map(Number);
try{await document.fonts.load('900 40px Orbitron');await document.fonts.load('600 20px "Chakra Petch"')}catch(e){}
const cv=drawShare(wh[0],wh[1]);
const blob=await new Promise(r=>cv.toBlob(r,'image/png'));if(!blob)throw new Error('no image');
const name='swamp-wrapped-'+JSON.parse(shareEl.textContent).year+'-'+(wh[0]>wh[1]?'wide':'tall')+'.png';
if(hostSave){try{await hostSave.save({filename:name,data:blob});return}catch(e){if(e&&e.code==='declined')return;throw e}}
const file=new File([blob],name,{type:'image/png'});
if(matchMedia('(pointer:coarse)').matches&&navigator.canShare&&navigator.canShare({files:[file]})){try{await navigator.share({files:[file]});return}catch(e){if(e&&e.name==='AbortError')return}}
const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),4000)};
if(shareEl)for(const b of document.querySelectorAll('[data-save]'))b.addEventListener('click',()=>saveShare(b));
const ro=new ResizeObserver(()=>jump(cur));ro.observe(track);
const deep=cards.findIndex(c=>'#'+c.id===location.hash);if(deep>0){cur=deep;jump(deep);requestAnimationFrame(()=>jump(deep))}
cards[cur].classList.add('live');document.getElementById('where').textContent='Card '+(cur+1)+' of '+cards.length;count(cards[cur]);sync();
}`;

/** Give each big number its character count, so long ones shrink to fit. */
function sizeBig(body: string): string {
  return body.replace(
    /<p class="big"([^>]*)>([^<]*)<\/p>/g,
    (_m, attrs: string, text: string) =>
      `<p class="big"${attrs} style="--n:${
        Math.max(3, text.length)
      }">${text}</p>`,
  );
}

/** Render the full page. */
export function renderPage(d: WrappedData, o: RenderOptions): string {
  const cards = buildCards(d, o);
  const who = d.club?.username || d.username;
  const title = `Swamp Wrapped ${d.year}`;
  const body = cards.map((c, i) => {
    const t: Theme = THEMES[c.theme];
    const n = String(i + 1).padStart(2, "0");
    return `<section class="card" id="${
      esc(c.id)
    }" aria-roledescription="slide" aria-label="${
      esc(c.label)
    }" style="--accent:${t.accent};--alt:${t.alt}"><span class="ghost" aria-hidden="true">${n}</span><header class="hud"><b>[${n}]</b>${
      esc(c.label)
    }</header>${sizeBig(c.body)}</section>`;
  }).join("\n");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="claude:search" content="A Swamp Wrapped year-in-review: a deck of neon, Swamp Club-styled full-screen story cards summarizing a year of swamp automation, with method and workflow run counts, top behaviors and workflows, busiest month and hour, streaks, CLI command favorites, published extensions and Swamp Club standing. Swipe, tap or use arrow keys to move between cards, in the style of a year-end recap.">
<meta name="generator" content="@dougschaefer/swamp-wrapped">
<meta name="swamp-wrapped:redacted" content="${
    o.redactNames ? "true" : "false"
  }">
<style>${FONTS}${CSS}</style>
</head>
<body data-auto="${Math.max(0, Math.round(o.autoAdvanceSeconds))}">
<main class="deck" aria-roledescription="carousel" aria-label="${
    esc(who ? `${title} for @${who}` : title)
  }">
<div class="prog" aria-hidden="true"></div>
<div class="ctl"><button type="button" id="prev" aria-label="Previous card">‹</button><button type="button" id="play" aria-label="Play">▶</button><button type="button" id="next" aria-label="Next card">›</button></div>
<p class="sr" id="where" aria-live="polite"></p>
<div class="track" tabindex="0">
${body}
</div>
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
