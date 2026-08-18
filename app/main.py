"""FastAPI application shell for the Repo Investigator UI.

Serves the static frontend and exposes investigator output as JSON. Does
not run analysis synchronously itself — ``app.repositories`` schedules
``analyze_repository()`` (app/agent/investigator.py, unmodified) as a
background job per repository and this module just serves whatever it
persists.
"""

import json
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from app import repositories

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "app" / "static"
ANALYSIS_FILE = BASE_DIR / "output" / "analysis.json"

app = FastAPI(title="Repo Investigator")


@app.on_event("startup")
def _startup() -> None:
    repositories.ensure_seed_repository()
    repositories.recover_interrupted_repositories()


@app.get("/api/analysis")
def get_analysis() -> dict:
    """Return the most recent investigator output, unmodified.

    Preserved exactly as before for backward compatibility. Prefer
    ``GET /api/repositories/{id}/analysis`` for repository-scoped access.
    """
    if not ANALYSIS_FILE.exists():
        raise HTTPException(
            status_code=404,
            detail=(
                "No analysis output found at output/analysis.json. "
                "Run analyze_repository() and save its result there first."
            ),
        )
    with ANALYSIS_FILE.open() as f:
        return json.load(f)


class AddRepositoryRequest(BaseModel):
    url: str


@app.get("/api/repositories")
def list_repositories() -> list[dict]:
    return repositories.list_repositories()


@app.post("/api/repositories")
async def add_repository(body: AddRepositoryRequest) -> dict:
    """Validate a public GitHub URL, register the repository, and schedule
    a background clone + analyze job. Returns immediately with status
    "pending" (or the existing record if this repository was already
    analyzed) — the frontend polls GET /api/repositories/{id} for progress.
    """
    try:
        return await repositories.create_and_analyze(body.url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.get("/api/repositories/{repo_id}")
def get_repository(repo_id: str) -> dict:
    repo = repositories.get_repository(repo_id)
    if repo is None:
        raise HTTPException(status_code=404, detail="Repository not found.")
    return repo


@app.post("/api/repositories/{repo_id}/stop")
async def stop_repository(repo_id: str) -> dict:
    """Hard-stop a running analysis. Kills the clone subprocess if it was
    still fetching, cancels the in-process analysis task otherwise, and
    marks the repository "stopped" (retryable, distinct from "failed")."""
    repo = repositories.get_repository(repo_id)
    if repo is None:
        raise HTTPException(status_code=404, detail="Repository not found.")
    updated = await repositories.stop_repository(repo_id)
    if updated is None:
        raise HTTPException(status_code=409, detail="Nothing is currently running for this repository.")
    return updated


@app.delete("/api/repositories/{repo_id}")
async def delete_repository(repo_id: str) -> dict:
    """Remove a repository and its analysis entirely. Stops any in-flight
    analysis first. The built-in local sample repository can't be removed
    this way."""
    try:
        removed = await repositories.delete_repository(repo_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    if not removed:
        raise HTTPException(status_code=404, detail="Repository not found.")
    return {"removed": True}


@app.get("/api/repositories/{repo_id}/analysis")
def get_repository_analysis(repo_id: str) -> dict:
    """Serve whatever analysis exists on disk for this repository, whether
    that's the full result or a quick-scan preview written while the deep
    pass is still running — the JSON itself carries "_partial" so the
    frontend can show that state honestly. Only a repository with no
    analysis on disk at all (nothing written yet, or a failure before the
    quick pass finished) 404s.
    """
    repo = repositories.get_repository(repo_id)
    if repo is None:
        raise HTTPException(status_code=404, detail="Repository not found.")
    analysis = repositories.get_analysis_for(repo)
    if analysis is None:
        raise HTTPException(
            status_code=409,
            detail=f"No analysis available yet (status: {repo['status']}).",
        )
    return analysis


@app.get("/")
def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html", headers={"Cache-Control": "no-cache"})


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.middleware("http")
async def _no_cache_static(request, call_next):
    """This app is under active development and StaticFiles' default
    (heuristic, no explicit Cache-Control) caching lets browsers skip
    revalidation entirely — force a revalidation check on every request so
    an edited file is never served stale during a dev session."""
    response = await call_next(request)
    if request.url.path.startswith("/static/"):
        response.headers["Cache-Control"] = "no-cache"
    return response
