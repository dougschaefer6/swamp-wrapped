# @dougschaefer/swamp-wrapped

Your year in [swamp](https://github.com/swamp-club/swamp), told as a deck of
neon full-screen story cards in the look of Swamp Club, with the black HUD grid,
blocky display numbers and bracketed panels you know from the site. It reads
method and workflow run history from your swamp repositories along with your
public Swamp Club profile and leaderboard standing, and turns them into one
self-contained HTML page that opens in any browser and makes no network requests
of its own. The deck covers:

- how many methods and workflows you ran, how often they succeeded, and how many
  hours of work swamp did for you
- your number one behavior type and collective, top five behaviors, the method
  you had on repeat, and your top five workflows
- your busiest month and day, your peak hour and favorite weekday
- your longest run streak and your Swamp Club sign-in streak
- the collectives whose behavior types you ran most, which is to say the
  builders you rely on
- your most-used CLI commands, from the Swamp Club event breakdown
- the extensions you published and how often your top ones were pulled
- the Lab issues you filed and how many of them shipped
- your all-time, weekly and streak leaderboard ranks, how far into the top you
  sit, and the members directly above and below you
- your tier climb through the year, and any "first to reach a tier" badge
- where your Swamp Club points came from: automation, extensions, Lab issues,
  writing, badges and awards
- your tier, the badges you earned this year (rare ones highlighted), your
  collectives, showcases and Genesis pass deeds
- the workflow that failed the most times in a row before it finally ran clean
- a swamp persona that fits the year, such as The Night Heron, The Reed Smith or
  The Lantern Bearer
- a closing summary card with two "Save image" buttons, tall for a phone and
  wide for a desktop, that draw a share picture with no behavior or workflow
  names on it

The numbers are only half of it. An agent can read the stored year and write
personal narration for any card, and the bundled `swamp-wrapped` skill walks it
through doing that without inventing anything the data doesn't show.

I built this as a fan project, so it is not an official Swamp Club page, and it
reads the same public profile and leaderboard endpoints the Swamp Club site uses
for its own pages. Those endpoints are not yet documented (Lab #5891 proposes
documenting the profile one), which means a change on the Swamp Club side can
thin out a deck until the extension catches up. When a source can't be read,
`collect` records why and carries on with what it has.

## Installation

```bash
swamp extension pull @dougschaefer/swamp-wrapped
```

## Quick start

```bash
swamp behavior create @dougschaefer/swamp-wrapped swamp-wrapped
swamp workflow run @dougschaefer/swamp-wrapped
open swamp-wrapped.html
```

Tap or swipe to advance, use the arrow keys on a keyboard, or press play. Each
card also has its own address, so `swamp-wrapped.html#rivals` opens straight to
the rivals card.

## Who it works for

Anyone with swamp gets a deck, and how full it is depends on what can be read.
Signed in to Swamp Club, `collect` wraps your own profile and your own run
history. With `username` set to someone else, it wraps that public profile and
leaves local run history out, because those runs belong to whoever is signed in
here and mixing them into another person's deck would put your behavior and
workflow names under their name. If you are not signed in at all, `username` is
taken at your word and local history is included. In a repository with no run
history the local cards are simply left out, and a brand-new member still gets a
short, sensible deck from the profile alone.

## Account-wide first

swamp keeps run history per repository, while your Swamp Club profile counts
commands from every repository and machine you use. Most people expect their
whole year, so the account-wide figures lead: the headline run count, the
busiest month and the streak come from your profile whenever it has them. The
cards that need run-level detail (top type, top behaviors, top workflows, peak
hour, favorite creators and the comeback) can only come from local history, so
`collect` reads every repository registered on the machine, the ones
`swamp workspace list` shows, and merges them, counting a run that appears in
two of them once. Repositories in temporary folders are skipped. Be aware of
what that means: behavior and workflow names from every registered repository
can appear in the deck, and the totals and top names are stored in the data of
the repository you run it from. Set `allWorkspaces` to `false` to read only that
one.

The account-wide count then works as a yardstick for the local search. The
stored year records, as `coverage`, what share of the account's method runs the
local history explains. At 80% or more the local cards are your year and read
that way. Below that they are labeled with their scope ("in this repo", "in your
3 repos on this machine"), `notes` says so, and the bundled skill has the agent
look for swamp repositories that are not registered yet and offer to add them.
Repositories on other machines never appear in local history, so for someone who
runs swamp in several places the label stays, and that is the honest answer.

## Setup

Every global argument has a working default, so most people never set any of
them; `timeZone` is the one worth checking, since it decides which day and hour
each run lands on.

| Global argument | Default                  | Purpose                                                       |
| --------------- | ------------------------ | ------------------------------------------------------------- |
| `clubUrl`       | `https://swamp-club.com` | Swamp Club site whose public profile and leaderboard are read |
| `repoDir`       | the running repository   | Repository whose run history is summarized                    |
| `allWorkspaces` | `true`                   | Read every repository registered on this machine              |
| `extraRepoDirs` | `[]`                     | More swamp repositories to read, by path                      |
| `swampBinary`   | the running swamp        | swamp CLI used to read history, then `swamp` on `PATH`        |
| `timeZone`      | the machine's zone       | IANA zone for days and hours, e.g. `America/New_York`         |
| `timeoutMs`     | `120000`                 | Timeout for each CLI call and each Swamp Club request         |

## Methods

`collect` gathers one calendar year. It runs `swamp behavior history search`,
`swamp workflow history search` and the `list` commands for behaviors,
workflows, extensions and vaults, all with `--json` against `repoDir`, asks
`swamp auth whoami` who you are (unless `username` is given), and fetches your
profile and leaderboard standing from Swamp Club. Only aggregates are stored, as
the `stats` resource named `wrapped-<year>`, and neither raw run records nor the
whole profile are kept; the profile's email field in particular never makes it
into the stored year. Either source can be turned off with `includeLocal` or
`includeClub`, and if one fails the reason goes into `notes` while the other is
still used, so the method fails only when neither could be read.

```bash
swamp behavior run swamp-wrapped collect --input year=2026
```

Once a year's page has been rendered, `collect` refreshes it when it finishes,
with the settings of that last render, and rewrites the file if one was written;
pass `render=false` to collect only. Before the first render it leaves the page
alone.

To bring a deck made with an earlier release up to date, run
`swamp extension update @dougschaefer/swamp-wrapped` and then the workflow once.
Earlier releases did not remember render settings, so that first run uses the
workflow's inputs; the one thing it works out for itself is redaction, which it
reads off the existing page file and keeps on. If your shared file is not
`swamp-wrapped.html`, pass the same `outputPath` you used before, so the right
file is checked.

`render` turns a collected year into the page, stored as the `page` file named
`swamp-wrapped-<year>`, and also written to `outputPath` when you give one.
`outputPath` has to be a relative `.html` path that stays inside the repository
and isn't a symlink, and it is checked before anything is written.

| Argument             | Default            | Purpose                                                         |
| -------------------- | ------------------ | --------------------------------------------------------------- |
| `year`               | this year          | Year to render; `collect` must have run for it                  |
| `redactNames`        | last, else `false` | Replace behavior, workflow and method names with neutral labels |
| `narration`          | last, else `{}`    | Card id to a replacement closing line (up to 280 characters)    |
| `closingNote`        | last, else none    | A short note for the summary card                               |
| `autoAdvanceSeconds` | last, else `7`     | Seconds per card when playing; `0` starts paused                |
| `outputPath`         | last, else none    | Also write the page to this `.html` path inside the repository  |

Whatever `render` is given is remembered per year and per person, as the
`renderOptions` resource named `render-options-<year>`, and anything left out
the next time is taken from there. Pass `narration={}`, `closingNote=""` or
`outputPath=""` to clear one. Narration and the closing note are dropped when a
release changes what the numbers mean, since they may quote figures that moved,
and the run log says so.

Settings stay with the person they were made for. Refreshing a deck collected
for someone else leaves yours untouched; a `render` that states settings for a
different name starts a new record under that name, which is also how a renamed
account carries on.

Redaction is only ever turned off on purpose. The workflow can turn it on but
never off, so a routine run cannot replace a redacted page with an unredacted
one. It checks both the remembered choice and the file it is about to replace.
To undo it, run `render` with `redactNames=false`; that render does not reuse
the remembered file path unless you pass `outputPath` again, so the file you
shared is not overwritten by accident.

Card ids for `narration` are `intro`, `runs`, `top-type`, `top-behaviors`,
`top-workflows`, `months`, `clock`, `streak`, `creators`, `cli`, `builder`,
`lab`, `comeback`, `standing`, `rivals`, `climb`, `points`, `club` and
`persona`. Cards with nothing to show are left out rather than shown empty.

```bash
swamp behavior run swamp-wrapped render \
  --input 'narration={"comeback":"Seven tries. Worth it."}' \
  --input outputPath=swamp-wrapped.html
```

### Sharing it

The quickest way to share is the pair of "Save image" buttons on the last card.
They draw a 1080 by 1920 or 1920 by 1080 picture in the browser, from your
persona, tier and headline numbers only, and either download it or, on a phone,
hand it to the share sheet. Nothing is uploaded, and no behavior or workflow
name is ever on it.

Sharing the whole page takes a little more care.

Behavior and workflow names often carry client or project names, so render with
`redactNames=true` before you post a page anywhere. Behaviors, workflows and
methods become "behavior 1", "workflow 2" and so on, while behavior types,
collectives, CLI commands and published extensions stay visible, since those are
already public or generic. The rivals and leaderboard cards name the members
next to you, which is public leaderboard information, but it is worth a look
before sharing all the same.

## Workflow

`@dougschaefer/swamp-wrapped` runs `collect` then `render` and writes
`swamp-wrapped.html`, skipping `render` when `collect` fails. Its inputs are
`behavior` (default `swamp-wrapped`), `year` (`0` for this year),
`includeLocal`, `includeClub`, `redactNames`, `autoAdvanceSeconds` and
`outputPath`.

```bash
swamp workflow run @dougschaefer/swamp-wrapped \
  --input redactNames=true --input outputPath=out/wrapped-public.html
```

## Skill

The bundled `swamp-wrapped` skill tells an agent how to run the workflow, read
the stored year, write narration that only claims what the data shows, and
re-render. Ask your agent for "my swamp wrapped".

## What the numbers mean

Each figure comes from one of two places, local run history or your Swamp Club
profile, and the two have different limits that are worth knowing before you
quote a number.

- The headline method and workflow counts are runs started from the CLI on every
  repository and machine, as Swamp Club counts them, when that figure is larger
  than local history and your account's first activity falls in the wrapped
  year. Runs that a workflow starts as its steps are not CLI commands, and the
  profile figure counts every start, failed ones included, so the two measure
  slightly different things.
- Success rates, durations, hours and the top lists come from local run history,
  so they cover only what the repositories read still hold. If history has been
  pruned, the first card says "Since <date> you ran" instead of "This year you
  ran". swamp-wrapped's own runs are left out.
- Command counts, active days, streaks, points, badges and extension pulls come
  from your public Swamp Club profile. Year-scoped points and events are the
  difference between the year's last daily score entry and the last one before
  it began. The profile lists only your top five extensions, so the pull figure
  covers those five.
- Leaderboard ranks and rivals describe the moment `collect` ran, so they appear
  only on a wrap of the current year. Lab totals and points by source are
  all-time figures, because the profile gives them no dates, and a wrap of a
  past year still shows today's tier, score and streak.
- When you are signed in, collectives you belong to (private ones included)
  count as your own work rather than as a creator you rely on.
- Days and hours use `timeZone`.

## Development

```bash
~/.swamp/deno/deno check swamp-wrapped/swamp_wrapped.ts
~/.swamp/deno/deno test -A swamp-wrapped/swamp_wrapped_test.ts
```

## License

MIT. See [LICENSE.txt](LICENSE.txt). The rendered page embeds the Orbitron and
Chakra Petch fonts, which are licensed under the SIL Open Font License 1.1; see
[FONTS-OFL.txt](FONTS-OFL.txt).
