# Repo Investigator

An evidence-backed **system-understanding tool**, not a code-analysis report. Point it at a repository and it produces a visual architecture map — services, databases, external systems, data flow, APIs — where every claim traces back to an exact source file and line range, with an explicit confidence level.

Built for people who need to understand how an unfamiliar system works without reading its source code first: PMs, TPMs, implementation managers, CX/ops, and engineers who just want a fast orientation.

## Why it's different from "AI summarizes your repo"

Every non-trivial claim in the UI carries a **classification** describing exactly how it was established:

| Level | Meaning |
|---|---|
| `DIRECT` | The repository directly contains the fact (e.g. a route decorator literally declares the endpoint). |
| `STATICALLY_VERIFIED` | A relationship verified from source-code structure (e.g. a confirmed function call). |
| `DERIVED` | The conclusion follows from chaining several directly-observed facts. |
| `INFERRED` | The repository provides supporting signal, but the conclusion can't be proven from source alone (e.g. "this pattern could be a performance risk at scale"). |
| `UNKNOWN` | The repository doesn't contain enough evidence to establish the claim at all. |

The UI never lets an inference read as a proven fact, and it's explicit about the boundary between what *application code* establishes versus what would require *deployment* evidence it doesn't have (e.g. "no application-level authentication was found" is not the same claim as "this API is publicly reachable").

Click "Why?" on any claim, node, or relationship in the UI to see its evidence: file, line range, and the reasoning behind the classification.

## How it works

1. **Analysis engine** (`app/agent/investigator.py`) — a read-only agent built on the [Claude Agent SDK](https://github.com/anthropics/claude-agent-sdk-python). It's restricted to the `Read`, `Glob`, and `Grep` tools only (no `Bash`, no write access), so it structurally cannot modify the repository it's inspecting. It walks the target repo and produces structured JSON matching the schema in `app/models/analysis.py`.
2. **Repository lifecycle** (`app/repositories.py`) — a small registry (`data/repositories.json`, gitignored) that lets you analyze and switch between multiple repositories without their analyses mixing. Adding a public GitHub URL triggers: validate → `git clone --depth 1` (read-only, no install/build/hook steps, no code execution) → run the analysis engine → persist the result under its own `analysis_id`.
3. **Frontend** (`app/static/`) — plain HTML/CSS/vanilla JS, no build step. `model.js` derives a collapsed, human-scale architecture view (services/databases/external systems, ~5-15 nodes) from the engine's file-level output; `app.js` renders it as an interactive graph with hover-to-trace-relationships and click-to-inspect-evidence.

```
Repository → git clone (read-only) → Claude Agent SDK investigation
    → evidence-backed structured JSON → visual system map + drawers
```

## Setup

```bash
cd repo-investigator
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
```

Create a `.env` file with your Anthropic API key:

```
ANTHROPIC_API_KEY=sk-ant-...
```

(You only need this to *analyze new repositories*. The included sample analysis in `output/analysis.json` works without a key.)

## Running

```bash
.venv/bin/uvicorn app.main:app --reload --port 8791
```

Open **http://localhost:8791**.

## Using it

- The sidebar's **Repository** switcher lists every analyzed repository. Click one to load its analysis — nothing from another repository leaks in.
- **+ Add repository** accepts a public GitHub URL (`https://github.com/org/repo`). Private repos, non-GitHub hosts, and local paths are rejected. Progress (validating → fetching → analyzing → complete) is shown live.
- **Overview** — what the system does, its high-level architecture diagram, a typical data journey, and compact security/reliability posture.
- **System Map** — the full request/response and pipeline graph.
- **Services / APIs / Data Flow / External Services / Configuration** — drill into specifics; each still traces back to evidence.
- **Findings / Unknowns / Files** — security & reliability findings grouped by severity, an explicit list of what the analysis *couldn't* establish (and why), and every file the engine actually read.

## Project structure

```
app/
  agent/investigator.py   # the read-only analysis engine (Claude Agent SDK)
  models/analysis.py      # JSON Schema for structured analysis output
  repositories.py         # repository registry + public-repo onboarding
  main.py                 # FastAPI app (serves the frontend + JSON API)
  static/                 # frontend: index.html, app.js, model.js, styles.css
output/analysis.json      # sample analysis, included as demo data
test_agent.py             # minimal Claude Agent SDK smoke test
```

## Security notes

- The analysis engine has no `Bash` tool and no write access — it can only read files.
- Public-repo onboarding only clones (`git clone --depth 1`); it never runs install scripts, build steps, or repository-provided hooks, and never executes repository code.
- `GIT_TERMINAL_PROMPT=0` means a private or nonexistent repository fails immediately instead of prompting for credentials — this is how "public repositories only" is enforced.
- Configuration values discovered in evidence are shown by **name only** — actual secret values are never rendered.

## Known limitations

- Single-user, local-first design: the repository registry is a JSON file with a simple lock, not built for concurrent multi-user access.
- The System Map has no zoom/pan/search yet; it relies on the collapsed high-level view staying small.
- No automatic cleanup of cloned repositories under `data/repos/`.
