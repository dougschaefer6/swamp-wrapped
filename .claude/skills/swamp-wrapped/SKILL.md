---
name: swamp-wrapped
owner: dougschaefer
description: >-
  Build someone's Swamp Wrapped, a year-in-review story deck of their swamp
  activity (method and workflow runs, top behaviors and workflows, busiest
  month and hour, streaks, favorite CLI commands, published extensions, Lab
  issues, tier climb, leaderboard rank and nearest rivals, Swamp Club tier and
  badges, and a swamp persona), via the
  @dougschaefer/swamp-wrapped workflow, then write personal narration for it.
  Triggers on "swamp wrapped", "my swamp year", "year in review", "wrapped",
  "my swamp stats", "swamp recap".
---

# Swamp Wrapped

The `@dougschaefer/swamp-wrapped` workflow does the deterministic part: it reads
this repository's run history and the signed-in user's public Swamp Club profile
and leaderboard standing, stores the year's aggregates as `stats`, and renders a
self-contained HTML story deck that makes no network requests when opened. This
skill covers the part a workflow cannot: reading the numbers and writing
narration that sounds like someone who knows the person's year, then handing
over the page.

## 1. Make sure the behavior exists

```bash
swamp behavior list swamp-wrapped --json
```

If there is none, create it once. All global arguments have working defaults:

```bash
swamp behavior create @dougschaefer/swamp-wrapped swamp-wrapped
```

Set `--global-arg timeZone=<IANA zone>` if the machine's zone is not the
person's, or `--global-arg repoDir=<path>` to wrap a different repository.

## 2. Run the workflow

```bash
swamp workflow run @dougschaefer/swamp-wrapped --json
```

Inputs worth knowing: `year` (0 means this year), `redactNames` (true when the
page will be shared outside the team), `outputPath` (default
`swamp-wrapped.html`, a relative `.html` path inside the repository),
`includeClub` / `includeLocal`. To wrap another member, run `collect` with
`username`; local history is then left out, since it belongs to whoever is
signed in here. If `collect` fails, read
`swamp report get @swamp/workflow-summary --workflow @dougschaefer/swamp-wrapped --json`
before retrying. It only fails when neither source could be read.

## 3. Read the year

```bash
swamp data query 'behavior("swamp-wrapped") && name == "wrapped-<year>"' --select content
```

Look at `notes` first: it says what could not be read (for example, not signed
in to Swamp Club), which explains a short deck. Then read `local`, `club` and
`persona`. Look for the story the numbers tell: a comeback, an obvious
obsession, a night-owl streak, a big build month.

## 4. Write narration and re-render

Each card has a closing line that the `narration` argument can replace, keyed by
card id: `intro`, `runs`, `top-type`, `top-behaviors`, `top-workflows`,
`months`, `clock`, `streak`, `creators`, `cli`, `builder`, `lab`, `comeback`,
`standing`, `rivals`, `climb`, `points`, `club`, `persona`. Up to 280 characters
each; `closingNote` (up to 600) goes on the summary card.

Rules for the copy:

- Every claim comes from the stats. Never invent a number, a date or a reason
  ("you must have been shipping a release") that the data does not show.
- Short, warm and specific, second person. One sentence per card is plenty.
- Do not repeat the number the card already shows in large type.
- If `redactNames` is on, do not put behavior, workflow or method names in the
  narration either.
- Skip cards where the default line is already good; narration is optional.
- Other members named on the `rivals` and `standing` cards are real people: be
  kind about them, and never guess at why they rank where they do.

```bash
swamp behavior run swamp-wrapped render --json \
  --input 'narration={"runs":"...","comeback":"..."}' \
  --input closingNote='...' --input outputPath=swamp-wrapped.html
```

## 5. Hand it over

Tell the person where the file is (`outputPath`, relative to the repository) and
that it opens in any browser: tap or swipe to advance, arrow keys on a keyboard,
play to auto-advance. If the session can publish HTML pages (for example as a
Claude artifact), offer to publish it; it is one self-contained file with its
fonts embedded. Before publishing or sharing beyond the person, check whether
behavior or workflow names reveal client or internal project names, and
re-render with `redactNames=true` if they do.
