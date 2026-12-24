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
| Forker | Forks the repo (open licences only, plain code, no model) | no |
| Builder | Designs the swarm's own version; writes SWARM.md into the fork | no |
| Scribe | Writes the dossier | no |

Scout, Hunter and Mapper run at the same time, one browser each. Every browser is a real
headless Chromium page streamed to the dashboard. Each run reads the shared brain first
and adds what it learned, so later runs start with more.

## The dashboard

Black is the machine at rest, white is the machine at work.

- **The swarm**: 3,400 dots shared between the agents. Working agents pull most of them in; with
  nothing to do they spell the name.
- **Hooks**: brackets and lines sit on the real links, headings and buttons in the page each
  browser has open, found by the server and sent with every frame.
- **Agent columns**: the model's output, streamed as it is written.
- **Counters**: measured tokens, pages, requests and tool calls, kept across restarts.

## Run it

    npm install
    npx playwright-core install chromium-headless-shell
    cp .env.example .env    # fill in ANTHROPIC_API_KEY and ADMIN_KEY
    node --env-file=.env server/index.js

Open http://localhost:3000, paste a link, enter the summon key, press Summon.

## Deploy on Render

`render.yaml` describes the service (Docker, a 1 GB disk for the brain, health check).
Set `ANTHROPIC_API_KEY`; Render generates `ADMIN_KEY`. Everything else is optional.

### Server size

- **Starter (512 MB)**: the default here. One browser that the agents take turns with, `LITE=1`. If a
  page would use too much memory it is dropped and the agent is told to try a lighter one.
- **Standard (2 GB)**: set `plan: standard`, `BROWSERS=3`, `LITE=0`. Three agents browse at once.

## Switches (all off until you set them)

- **X listener**: `X_BEARER_TOKEN` + `X_HANDLE`. A summon is a reply that tags the swarm
  account and says "swarm"; the post being replied to becomes the target.
- **X replies**: `X_AUTO_REPLY=1` plus the four OAuth keys. Posts the dossier link back.
- **Forking**: `GITHUB_TOKEN` + `FORK_ENABLED=1`. Only repos with an open licence are forked.
- **Scout mode**: `SCOUT=1`. When idle, the swarm works trending GitHub repos by itself.

## Safety built in

- Browsers can only reach the public internet (no localhost or private addresses).
- Forked code is never executed. The swarm reads it and writes files through the GitHub API.
- The swarm never writes `.github/` files into a fork.
- Pages, posts and repos are treated as untrusted data in every agent's instructions.
- `MAX_TASKS_PER_DAY` caps spend; manual summons need `ADMIN_KEY`.

## Test

    node test/run.mjs

Runs the real server and real Chrome against a local page with a scripted model
(`SWARM_MOCK=1`), so the pipeline, tools, streams and dashboard are exercised without a key.
