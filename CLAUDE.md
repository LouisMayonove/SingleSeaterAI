# Working on SingleSeaterAI

Neural-network drivers that learn to race in a 2D physics simulation in the browser. Plain HTML and
JavaScript, no build step, no dependencies. Start with `README.md`, then `docs/status.md` (where the
project stands, next steps) and `docs/files.md` (what every file is for).

* Self-checks: `node tools/check.mjs` (a few seconds); run them before every commit that touches code.
* Startup check: `node tools/smoke.mjs` (about 15 s, needs Chrome or Chromium); run it after changing a page or moving files.
* App and experiment viewer: `npm run serve` (port 8000 by default; `node tools/serve.mjs <port>`).
* UI work follows `docs/ui.md` (no trademarks, no dependencies, works at 390 px).

## Several agents at once

The user often runs more than one Claude Code session on this project at the same time, each on its
own part. The rules below keep them from breaking each other's work.

### One folder and one branch per session

Each session works in its own git worktree, on its own branch, and never commits from another
session's folder. `SingleSeaterAI` is on `ui-phase`. Any other session makes its own
worktree next to it (`git worktree add ../SingleSeaterAI-<topic> -b <topic> main`) and removes it,
with its branch, once the work is merged or dropped (`git worktree remove`, `git branch -d`). Keep a
dropped result as a tag (`archive/<topic>`) rather than a branch. Run `git worktree list` to see
the folders in use.

`main` is the published app: every push to `main` deploys GitHub Pages. To commit to `main`, use a
worktree of `main` (or merge your branch into it there), never a folder another session is using.

### Committing

* Before committing: `git branch --show-current` and `git status --short`. A folder's branch and
  working tree can change between two of your commands if another session shares it.
* Stage only the files you changed: `git add <path>`. Never `git commit -a`, `git add -A` or
  `git add .`: they sweep in another session's unfinished work (this broke the published app once).
* After pushing `main`, check the app still starts.

### Who owns which files

| Part | Files |
|---|---|
| Backend | `web/js/rl/`, `physics.js`, `race.js`, `track.js`, `tracks.js`, `limits.js`, `brain.js`, `config.js`, `setup.js`, `rng.js`, `worker.js`, `pool.js`, `store.js`, `session.js`, `blame.js`, `tracklimits.js`, `parts.js`, `gametracks.js`, `gametraining.js`, `speedworker.js`, `pace.worker.js`, `web/speed.html`, `tools/`, `experiments/`, `docs/status.md`, `docs/experiments.md`, `docs/engine-plan.md`, `docs/training.md`, `docs/physics.md`, `docs/tracks.md` |
| Frontend | `web/index.html`, `web/lab.html`, `web/css/`, `web/js/main.js`, `web/js/screens/`, `web/js/guide/`, `web/js/shared/`, `web/js/tabs/`, `render.js`, `docs/ui.md`, `docs/redesign.md` |
| Shared, edit with care | `web/js/app.js` (the lab), `web/js/plan.js` (season lengths and time estimates), `web/js/util.js`, `web/js/chart.js` (lab and experiment viewer), `web/js/rl/report.js` (the lab's text from the training history, and lap formatting for the app), `docs/files.md`, `README.md` |

Edit a file of the other part, or a shared one, only when your task needs it, keep the change small,
and say so in the commit message.

### What the frontend reads from the backend

Changing any of these can break the app's tabs without an error in the backend's own checks; call it
out in the commit message and tell the other session:

* the training history and records kept by `TeamTrainer` (`web/js/rl/teams.js`) and summarised by `report.js`;
* the saved network state (`PPO.state()` in `web/js/rl/ppo.js`) and the run file (`web/js/store.js`);
* the driver's inputs and their labels (`OBS_SIZE`, `OBS_LABELS` and the preview constants in `web/js/brain.js`);
* the track data (`Track` fields in `web/js/track.js`, `web/tracks/*.json`).

### Integrating

Merge into `main` in small steps, then bring `main` into your branch (`git merge main`), so branches
never drift far apart. Resolve conflicts in shared files with the other session rather than by
overwriting.

### Processes and ports

* Each session uses its own server port: the experiment viewer is served on 8000 from
  the backend session's worktree; use another port (8001, 8002, ...) for anything else.
* Stop only processes you started, by their process id. Do not use broad `pkill -f` patterns: they can
  kill another session's server, or the shell running the command itself.
* Experiments: at most 8 training runs at once (8 cores); logs and checkpoints live in
  `SingleSeaterAI/experiments/logs` and `checkpoints`, which the other worktrees link to.

### Talking to the other session

Sessions on this machine can message each other (SendMessage). Use it for the changes listed above, and
when one session needs a file the other owns.
