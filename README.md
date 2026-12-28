# Swarm

Reply "swarm" under a post. A team of browser agents deep-dives the project, finds the
real repo, reads the code, forks it and designs its own version, live on a dark dashboard.

## What runs

| Agent | Job | Has a live browser |
|---|---|---|
| Scout | What X and the web say about the target | yes |
| Hunter | Finds the official repo and checks it is the real one | yes |
| Mapper | Tears the product down from the outside | yes |
| Reader | Reads the code: built vs promised, licence, red flags | yes |
| Forker | Forks the repo (open licences only), then works the request into its code on a branch | no |
| Builder | Builds the swarm's own version as a working page, looks at it in the browser, tests and improves it | yes |
| Scribe | Writes the dossier | no |
| Learner | Turns the run into lessons for later swarms | no |

Scout, Hunter and Mapper run at the same time, one browser each. Every browser is a real
headless Chromium page streamed to the dashboard. Each run reads the shared brain first
and adds what it learned, so later runs start with more.

## The site

- **The map**: the name, made of bees. Lit dots are real runs, named Swarm v1, v2 and so on in the
  order they were summoned. Hover one to look inside, click to step in; the front page never says
  what a swarm was about. Token use and model names are kept in the data file and never sent to the site.
- **Inside a swarm**: the browser as a whole window at the page's own proportions and colours, live or
  played back. The agents are bees, v1_swarm to v8_swarm; the one reading flies between the real
  links, headings and buttons. The rail on the right slides out on hover to show what each is writing.
- **Database** (`#database`): finds, articles and build outs, wired together. A find links to the
  article it came from, to build outs that used it, and to similar finds (matched on shared uncommon
  words, or on measured colours and typefaces for styles).
- **Build outs**: single pages the Builder writes (model set by `BUILD_MODEL`), with a "Build it again" button in the reader for whoever holds the summon key. Served at `/builds/<run>` in a sealed sandbox with
  no network access.

The bee is `public/bee.svg`, traced from the original artwork; `icon.png` is made from it. Each swarm has its own page at `/v<number>` and its own preview picture at `/v<number>.png`, drawn by `server/card.js`.

## How it learns

After each run the Learner saves three to six lessons. Later agents get the prompting lessons for
their role and can search the rest. `/api/dataset` (needs the summon key) gives the whole database as
JSON Lines; every record says whether it was measured in the browser or written by a model.
Nothing is trained yet. Before training a model on the written records, check the terms of the
model provider that wrote them; the measured records do not have that question.

Recordings live in `DATA_DIR/runs`. Past `PICTURES_MB` (700) the oldest runs lose their pictures.

## Run it

    npm install
    npx playwright-core install chromium-headless-shell
    cp .env.example .env    # fill in ANTHROPIC_API_KEY and ADMIN_KEY
    node --env-file=.env server/index.js

Open http://localhost:3000/summon, paste a link, enter the summon key, press Summon.

## Deploy on Render

`render.yaml` describes the service (Docker, a 1 GB disk for the brain, health check).
Set `ANTHROPIC_API_KEY`; Render generates `ADMIN_KEY`. Everything else is optional.

### Server size

- **Standard (2 GB)**: the default here. Three swarms fly at once, each with its own crew, recording and browser. A page
  that needs too much memory costs only the swarm that opened it (`BROWSER_LIMIT_MB`, `MEMORY_LIMIT_MB`).
- **Starter (512 MB)**: set `plan: starter`, `BROWSERS=1`, `LITE=1` and drop the two limits. One swarm at a time.

`SWARMS_AT_ONCE` can hold it below the number of browsers. A swarm cut off by a restart goes back in line, up to three times.

## Switches (all off until you set them)

- **X**: set `X_CLIENT_ID` and `X_CLIENT_SECRET` from an app in the X console (type: Automated App or bot, callback
  URL `https://<your site>/x/callback`), then open `/x/connect` and approve it as the swarm's own account. The tokens
  stay in one private file on the disk and renew themselves. Older X apps can set `X_API_KEY`, `X_API_SECRET`,
  `X_ACCESS_TOKEN` and `X_ACCESS_SECRET` instead. Anyone who tags the account under a post starts a swarm on that post, and
  the account answers them once with `/v<number>`. A link in the tag itself becomes the target instead.
  Words in the tag ("fork this but add dark mode") become the request the build has to answer, and a
  different request about the same post gets its own swarm.
  Replies are put together in `server/replies.js` from the swarm's own wording. They name a linked repo and the kind of
  thing asked for, and never repeat a person's text.
  Limits: `X_MAX_PER_DAY` (10), `X_MAX_PER_PERSON` (2). Tagging with just "stop" opts a person out.
  A second tag on the same post is pointed at the first swarm. Private people and pile-ons are screened
  out first. `X_LISTEN=0` switches it all off. `X_BEARER_TOKEN` also lets the Scout search X.
- **Forking**: `GITHUB_TOKEN` + `FORK_ENABLED=1`. Only repos with an open licence are forked. Our version is committed to
  `swarm/v<number>/` in the fork; the default branch keeps the original code as it was.
  When the tag asks for something, an agent also works it into the project's own code on the branch `swarm/v<number>`. It can
  only propose edits: `server/code.js` refuses dependency, script, build, licence and secret files, drops changes that no
  longer parse, and makes the one commit. Nothing is run, and no pull request is opened. Use a separate GitHub account for this, with a classic
  token that has only `public_repo`, so the server never holds a key to your own repositories.
- **Scout mode**: `SCOUT=1`. When idle, the swarm works trending GitHub repos by itself.

## Safety built in

- Browsers can only reach the public internet (no localhost or private addresses).
- Forked code is never executed, and no model holds the GitHub key: agents propose files, and the server checks and commits them.
- The swarm never writes `.github/` files into a fork.
- Pages, posts and repos are treated as untrusted data in every agent's instructions.
- `MAX_TASKS_PER_DAY` caps spend; manual summons need `ADMIN_KEY`.

## Test

    node test/run.mjs     # the whole pipeline and the page
    node test/x.mjs       # tags and replies on X
    node test/fork.mjs    # forking
    node test/many.mjs    # several swarms at once

Runs the real server and real Chrome against a local page with a scripted model
(`SWARM_MOCK=1`), so the pipeline, tools, streams and dashboard are exercised without a key.
