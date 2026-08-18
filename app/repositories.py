"""Repository registry and public-repository onboarding.

Introduces Repository as a first-class entity so multiple analyses can be
stored and loaded without mixing state. This module does not touch the
investigator (app/agent/investigator.py) or its schema
(app/models/analysis.py) — it only orchestrates *when* and *where*
analyze_repository() runs, and where its result is persisted. The
investigator itself is already read-only (Read/Glob/Grep only, no Bash) —
this module's job is to get a public repository onto local disk safely
before handing it to that unmodified engine.
"""

import asyncio
import json
import os
import re
import shutil
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from dotenv import load_dotenv

from app.agent.investigator import analyze_repository

# analyze_repository() needs ANTHROPIC_API_KEY. Every manual invocation in
# this project's dev workflow (test_agent.py, ad-hoc scripts) explicitly
# loads .env first; the FastAPI server never did, so it silently fell back
# to whatever ambient auth the host happened to have — a real inconsistency
# that caused hard-to-reproduce failures. Loading here guarantees the same
# key is used regardless of how the server process was started.
load_dotenv()

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
REPOS_DIR = DATA_DIR / "repos"
REGISTRY_FILE = DATA_DIR / "repositories.json"

# Only https://github.com/org/repo(.git) is accepted. org/repo are validated
# against a safe character set, but note they are NEVER used to build a
# filesystem path — every on-disk directory is named after a freshly
# generated uuid (repo_id), so there is no path-traversal surface here even
# though the regex alone wouldn't rule out "..".
GITHUB_URL_RE = re.compile(
    r"^https://github\.com/(?P<org>[A-Za-z0-9_.-]+)/(?P<repo>[A-Za-z0-9_.-]+?)(\.git)?/?$"
)

CLONE_TIMEOUT_SECONDS = 120

_write_lock = asyncio.Lock()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _load_registry() -> list[dict[str, Any]]:
    if not REGISTRY_FILE.exists():
        return []
    with REGISTRY_FILE.open() as f:
        return json.load(f)


def _save_registry(repos: list[dict[str, Any]]) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with REGISTRY_FILE.open("w") as f:
        json.dump(repos, f, indent=2)


def ensure_seed_repository() -> None:
    """Register the pre-existing analysis (output/analysis.json) as the
    first repository, without touching or re-running it. Safe to call on
    every startup — only acts the first time.
    """
    repos = _load_registry()
    if any(r["id"] == "repo_1" for r in repos):
        return
    existing_analysis = BASE_DIR / "output" / "analysis.json"
    if not existing_analysis.exists():
        return
    with existing_analysis.open() as f:
        analysis = json.load(f)
    repo_path = analysis.get("_repository_path") or "existing-repository"
    repos.append(
        {
            "id": "repo_1",
            "name": Path(repo_path).name,
            "source_type": "local",
            "source_url": None,
            "local_path": repo_path,
            "analysis_path": str(existing_analysis.relative_to(BASE_DIR)),
            "status": "complete",
            "stage": "complete",
            "error": None,
            "created_at": analysis.get("_generated_at") or _now(),
            "updated_at": analysis.get("_generated_at") or _now(),
        }
    )
    _save_registry(repos)


def list_repositories() -> list[dict[str, Any]]:
    return _load_registry()


def get_repository(repo_id: str) -> dict[str, Any] | None:
    return next((r for r in _load_registry() if r["id"] == repo_id), None)


def get_analysis_for(repo: dict[str, Any]) -> dict[str, Any] | None:
    path = BASE_DIR / repo["analysis_path"]
    if not path.exists():
        return None
    with path.open() as f:
        return json.load(f)


def normalize_github_url(raw: str) -> tuple[str, str] | None:
    """Returns (identity 'org/repo', clone_url), or None if unsupported."""
    m = GITHUB_URL_RE.match(raw.strip())
    if not m:
        return None
    org, repo = m.group("org"), m.group("repo")
    return f"{org}/{repo}", f"https://github.com/{org}/{repo}.git"


def find_by_identity(identity: str) -> dict[str, Any] | None:
    """Only a completed analysis counts as "already analyzed" — a failed or
    still-running attempt shouldn't block retrying the same repository."""
    identity = identity.lower()
    for r in _load_registry():
        if (
            r.get("source_type") == "github"
            and (r.get("name") or "").lower() == identity
            and r.get("status") == "complete"
        ):
            return r
    return None


def find_retryable_by_identity(identity: str) -> dict[str, Any] | None:
    """A failed attempt for this identity, if any, so create_and_analyze can
    retry in place instead of accumulating dead records."""
    identity = identity.lower()
    for r in _load_registry():
        if (
            r.get("source_type") == "github"
            and (r.get("name") or "").lower() == identity
            and r.get("status") == "failed"
        ):
            return r
    return None


async def _update_repo(repo_id: str, **fields: Any) -> None:
    async with _write_lock:
        repos = _load_registry()
        for r in repos:
            if r["id"] == repo_id:
                r.update(fields)
                r["updated_at"] = _now()
        _save_registry(repos)


async def create_and_analyze(url: str) -> dict[str, Any]:
    """Validate the URL, register a pending repository, and schedule the
    background clone+analyze job. Raises ValueError for unsupported URLs.
    Returns {"repository": ..., "already_exists": bool} — the caller opens
    the existing one instead of starting a duplicate analysis.
    """
    normalized = normalize_github_url(url)
    if normalized is None:
        raise ValueError(
            "Only public GitHub repository URLs are currently supported "
            "(https://github.com/org/repo)."
        )
    identity, clone_url = normalized

    existing = find_by_identity(identity)
    if existing is not None:
        return {"repository": existing, "already_exists": True}

    retry_target = find_retryable_by_identity(identity)
    if retry_target is not None:
        repo_id = retry_target["id"]
        repo_dir = REPOS_DIR / repo_id
        src_dir = Path(retry_target["local_path"])
        await _update_repo(repo_id, status="pending", stage="validating", error=None)
        record = get_repository(repo_id)
    else:
        repo_id = f"repo_{uuid.uuid4().hex[:10]}"
        repo_dir = REPOS_DIR / repo_id
        src_dir = repo_dir / "src"
        record = {
            "id": repo_id,
            "name": identity,
            "source_type": "github",
            "source_url": f"https://github.com/{identity}",
            "local_path": str(src_dir),
            "analysis_path": str((repo_dir / "analysis.json").relative_to(BASE_DIR)),
            "status": "pending",
            "stage": "validating",
            "error": None,
            "created_at": _now(),
            "updated_at": _now(),
        }
        async with _write_lock:
            repos = _load_registry()
            repos.append(record)
            _save_registry(repos)

    asyncio.create_task(_run_onboarding_job(repo_id, clone_url, repo_dir, src_dir))
    return {"repository": record, "already_exists": False}


async def _run_onboarding_job(repo_id: str, clone_url: str, repo_dir: Path, src_dir: Path) -> None:
    """Clone (read-only, no code execution) then hand off to the unmodified
    investigator. Every stage transition is persisted so status survives a
    page refresh mid-run.
    """
    try:
        await _update_repo(repo_id, status="fetching", stage="fetching")
        repo_dir.mkdir(parents=True, exist_ok=True)
        if src_dir.exists():
            # A retry after a previous failed attempt — git clone refuses a
            # non-empty destination, so start clean. src_dir always lives
            # under our own generated repo_id directory, never anywhere
            # else, so this can't remove anything outside our workspace.
            shutil.rmtree(src_dir)

        # --depth 1 bounds history size; --no-tags avoids pulling extra
        # refs; GIT_TERMINAL_PROMPT=0 makes a private/nonexistent repo fail
        # immediately instead of hanging on a credential prompt — this is
        # how "public only" is enforced, since we never pass credentials.
        # "--" stops anything in clone_url from being parsed as a flag.
        # Nothing here executes repository-provided code: git clone only
        # writes files to src_dir; no install/build/hook step runs, and the
        # investigator that reads src_dir only has Read/Glob/Grep tools.
        env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
        proc = await asyncio.create_subprocess_exec(
            "git", "clone", "--depth", "1", "--single-branch", "--no-tags",
            "--", clone_url, str(src_dir),
            env=env,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        try:
            _, stderr = await asyncio.wait_for(proc.communicate(), timeout=CLONE_TIMEOUT_SECONDS)
        except asyncio.TimeoutError:
            proc.kill()
            raise RuntimeError(f"Repository fetch timed out after {CLONE_TIMEOUT_SECONDS}s.")
        if proc.returncode != 0:
            raise RuntimeError(
                "Could not fetch this repository over an unauthenticated connection. "
                "Only public GitHub repositories are supported. "
                f"({stderr.decode(errors='replace').strip()[:300]})"
            )

        await _update_repo(repo_id, status="analyzing", stage="analyzing")
        result = await analyze_repository(str(src_dir))
        result["_generated_at"] = _now()
        result["_repository_path"] = str(src_dir)

        await _update_repo(repo_id, stage="building analysis")
        analysis_path = repo_dir / "analysis.json"
        with analysis_path.open("w") as f:
            json.dump(result, f, indent=2)

        await _update_repo(repo_id, status="complete", stage="complete", error=None)
    except Exception as exc:  # noqa: BLE001 — surfaced to the UI, not swallowed
        await _update_repo(repo_id, status="failed", stage="failed", error=str(exc)[:500])
