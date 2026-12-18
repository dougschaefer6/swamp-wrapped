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
the run history of this repository and of every other repository registered on
the machine (`swamp workspace list`), plus the signed-in user's public Swamp
Club profile and leaderboard standing, stores the year's aggregates as `stats`,
and renders a self-contained HTML story deck that makes no network requests when
opened. This skill covers the part a workflow cannot: reading the numbers and
writing narration that sounds like someone who knows the person's year, then
handing over the page.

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

Before the first run, tell the person that it reads run history from every swamp
repository registered on this machine, not only this one, and that the resulting
totals and top names are stored in this repository's data. If they want only
this repository, set the `allWorkspaces` global argument to `false` first.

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
in to Swamp Club), which explains a short deck. Then read `coverage`.
Account-wide numbers lead the deck, and `coverage.share` is the yardstick for
the local cards: the share of the account's method runs that the repositories
read explain. `collect` already reads every registered workspace, so when the
share is under 0.8 there are repositories it could not see. Find them before
writing anything:

1. Ask the person where they keep their projects, then look there for swamp
   repositories that are not registered (a folder holding `.swamp.yaml`), and
   compare with `swamp workspace list --json`. Do not sweep the whole home
   folder.
2. Show the person the ones you found and ask which are theirs to include. Do
   not add any without asking.
3. Register each with `swamp workspace import <path>`, run the workflow again,
   and read `coverage` again.
4. Stop when the share reaches 0.8, or when nothing more is found. Runs on other
   machines or a serve host never appear locally; say so plainly rather than
   presenting a partial number as the whole year. The cards label their own
   scope when coverage is low.

When `coverage` is null the profile has no account-wide count for that year (the
account is older than the year, or the profile was skipped), so there is no
yardstick: the local cards are labeled with their scope, and the same search for
unregistered repositories is still worth offering. Then read `local`, `club` and
`persona`. Look for the story the numbers tell: a comeback, an obvious
obsession, a night-owl streak, a big build month.

## 4. Write narration and re-render

Render settings are remembered per year and person, so a later run keeps the
narration, the redaction choice and the output path, and `collect` refreshes a
page that was rendered before. Narration and the closing note are dropped when a
release changes what the numbers mean (the run log says so): read the year again
and write them fresh. Redaction never turns off by itself, and the workflow
cannot turn it off; only `render` with `redactNames=false` does, and only do
that when the person asks.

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

Point out the two "Save image" buttons on the last card (tall for a phone, wide
for a desktop): they make a share picture with no behavior or workflow names,
which is the safe thing to post. Tell the person where the file is
(`outputPath`, relative to the repository) and that it opens in any browser: tap
or swipe to advance, arrow keys on a keyboard, play to auto-advance. If the
session can publish HTML pages (for example as a Claude artifact), offer to
publish it; it is one self-contained file with its fonts embedded. For a Claude
artifact, also declare the `downloads` capability on it, so the Save image
buttons can hand the picture to the viewer; without it they do nothing there.
Before publishing or sharing beyond the person, check whether behavior or
workflow names reveal client or internal project names, and re-render with
`redactNames=true` if they do.
