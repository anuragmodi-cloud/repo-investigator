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

# A repository is analyzed in two passes so the UI has something to show
# quickly instead of a blank wait on a large repo: a fast, shallow "quick
# scan" is persisted and made viewable as soon as it's ready, then a full
# pass keeps running in the background and replaces it. Both passes use the
# exact same unmodified investigator and schema — a shallow pass just means
# fewer files read, never different or less honest evidence.
QUICK_SCAN_MAX_TURNS = 18
FULL_SCAN_MAX_TURNS = 40

_write_lock = asyncio.Lock()

# Cloning can happen freely in parallel, but the actual analyze_repository()
# calls all share one ANTHROPIC_API_KEY — running several at once (e.g. two
# repositories added back to back) makes both compete for the same rate
# limit and can starve each other into very long retry-backoff loops rather
# than actually going faster. Serializing them keeps each one's throughput
# predictable; a later iteration could raise this once per-key rate limits
# are actually measured instead of assumed.
_analysis_semaphore = asyncio.Semaphore(1)

# Handles for in-flight background jobs, so a stop request has something to
# actually cancel. Never persisted — only meaningful within this process.
_running_tasks: dict[str, asyncio.Task] = {}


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
            "partial_available": False,
            "error": None,
            "created_at": analysis.get("_generated_at") or _now(),
            "updated_at": analysis.get("_generated_at") or _now(),
        }
    )
    _save_registry(repos)


def recover_interrupted_repositories() -> None:
    """Background jobs are in-process asyncio tasks — a server restart (or
    crash) abandons any in-flight clone/analysis with nothing left to ever
    update its status, leaving it stuck showing "analyzing" forever and
    unretryable (the in-progress check would think it's still running).
    Call on every startup so an interrupted repository always becomes
    retryable instead of permanently stuck.
    """
    repos = _load_registry()
    changed = False
    for r in repos:
        if r.get("status") in _IN_PROGRESS_STATUSES:
            r["status"] = "failed"
            r["stage"] = "failed"
            r["error"] = "Interrupted by a server restart. Retry to try again."
            r["updated_at"] = _now()
            changed = True
    if changed:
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
    """A failed or user-stopped attempt for this identity, if any, so
    create_and_analyze can retry in place instead of accumulating dead
    records."""
    identity = identity.lower()
    for r in _load_registry():
        if (
            r.get("source_type") == "github"
            and (r.get("name") or "").lower() == identity
            and r.get("status") in ("failed", "stopped")
        ):
            return r
    return None


_IN_PROGRESS_STATUSES = {"pending", "validating", "fetching", "analyzing"}


def find_in_progress_by_identity(identity: str) -> dict[str, Any] | None:
    """An already-running attempt for this identity, if any — without this,
    submitting the same URL twice while it's still analyzing spawns a
    second concurrent clone+analysis instead of just pointing at the one
    already in flight."""
    identity = identity.lower()
    for r in _load_registry():
        if (
            r.get("source_type") == "github"
            and (r.get("name") or "").lower() == identity
            and r.get("status") in _IN_PROGRESS_STATUSES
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

    in_progress = find_in_progress_by_identity(identity)
    if in_progress is not None:
        return {"repository": in_progress, "already_exists": True}

    retry_target = find_retryable_by_identity(identity)
    if retry_target is not None:
        repo_id = retry_target["id"]
        repo_dir = REPOS_DIR / repo_id
        src_dir = Path(retry_target["local_path"])
        await _update_repo(repo_id, status="pending", stage="validating", error=None, partial_available=False)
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
            "partial_available": False,
            "error": None,
            "created_at": _now(),
            "updated_at": _now(),
        }
        async with _write_lock:
            repos = _load_registry()
            repos.append(record)
            _save_registry(repos)

    task = asyncio.create_task(_run_onboarding_job(repo_id, clone_url, repo_dir, src_dir))
    _running_tasks[repo_id] = task
    return {"repository": record, "already_exists": False}


def _stamp_and_save(result: dict[str, Any], src_dir: Path, analysis_path: Path, *, partial: bool) -> None:
    result["_generated_at"] = _now()
    result["_repository_path"] = str(src_dir)
    result["_partial"] = partial
    with analysis_path.open("w") as f:
        json.dump(result, f, indent=2)


async def _run_onboarding_job(repo_id: str, clone_url: str, repo_dir: Path, src_dir: Path) -> None:
    """Clone (read-only, no code execution), then run the investigator in
    two passes. Every stage transition is persisted so status survives a
    page refresh mid-run. Wrapped so a stop request (task.cancel()) is
    handled explicitly rather than just abandoning the subprocess/task.
    """
    analysis_path = repo_dir / "analysis.json"
    active_proc: asyncio.subprocess.Process | None = None

    try:
        try:
            await _update_repo(repo_id, status="fetching", stage="fetching")
            repo_dir.mkdir(parents=True, exist_ok=True)
            if src_dir.exists():
                # A retry after a previous failed attempt — git clone refuses
                # a non-empty destination, so start clean. src_dir always
                # lives under our own generated repo_id directory, never
                # anywhere else, so this can't remove anything outside our
                # workspace.
                shutil.rmtree(src_dir)

            # --depth 1 bounds history size; --no-tags avoids pulling extra
            # refs; GIT_TERMINAL_PROMPT=0 makes a private/nonexistent repo
            # fail immediately instead of hanging on a credential prompt —
            # this is how "public only" is enforced, since we never pass
            # credentials. "--" stops anything in clone_url from being
            # parsed as a flag. Nothing here executes repository-provided
            # code: git clone only writes files to src_dir; no
            # install/build/hook step runs, and the investigator that reads
            # src_dir only has Read/Glob/Grep tools.
            env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
            active_proc = await asyncio.create_subprocess_exec(
                "git", "clone", "--depth", "1", "--single-branch", "--no-tags",
                "--", clone_url, str(src_dir),
                env=env,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
            try:
                _, stderr = await asyncio.wait_for(active_proc.communicate(), timeout=CLONE_TIMEOUT_SECONDS)
            except asyncio.TimeoutError:
                active_proc.kill()
                raise RuntimeError(f"Repository fetch timed out after {CLONE_TIMEOUT_SECONDS}s.")
            returncode = active_proc.returncode
            active_proc = None
            if returncode != 0:
                raise RuntimeError(
                    "Could not fetch this repository over an unauthenticated connection. "
                    "Only public GitHub repositories are supported. "
                    f"({stderr.decode(errors='replace').strip()[:300]})"
                )
        except Exception as exc:  # noqa: BLE001 — surfaced to the UI, not swallowed
            await _update_repo(repo_id, status="failed", stage="failed", error=str(exc)[:4000])
            return

        await _update_repo(repo_id, status="analyzing", stage="queued")
        async with _analysis_semaphore:
            await _update_repo(repo_id, stage="quick_scan")
            try:
                quick_result = await analyze_repository(str(src_dir), max_turns=QUICK_SCAN_MAX_TURNS, quick=True)
                _stamp_and_save(quick_result, src_dir, analysis_path, partial=True)
                await _update_repo(repo_id, stage="deep_scan", partial_available=True, quick_scan_error=None)
            except Exception as exc:  # noqa: BLE001
                # A failed quick pass only means no preview is available
                # yet — the full pass below still gets its own chance, and
                # any failure there is what actually surfaces to the user
                # as the repository's error. Must NOT be silently absorbed
                # though — logged and recorded so a quick-scan-only failure
                # is still diagnosable.
                print(f"[repositories] quick scan failed for {repo_id}: {exc}", flush=True)
                await _update_repo(repo_id, stage="deep_scan", quick_scan_error=str(exc)[:2000])

            try:
                full_result = await analyze_repository(str(src_dir), max_turns=FULL_SCAN_MAX_TURNS)
                _stamp_and_save(full_result, src_dir, analysis_path, partial=False)
                await _update_repo(repo_id, status="complete", stage="complete", error=None, partial_available=False)
            except Exception as exc:  # noqa: BLE001 — surfaced to the UI, not swallowed
                # If the quick pass succeeded, its result is still on disk
                # and still servable — only the status/error reflect that
                # the deep pass failed.
                await _update_repo(repo_id, status="failed", stage="failed", error=str(exc)[:4000])
    except asyncio.CancelledError:
        # A stop request. Kill a still-running clone subprocess explicitly —
        # cancelling our own await doesn't automatically kill the OS
        # process, it would otherwise keep running as an orphan.
        if active_proc is not None and active_proc.returncode is None:
            active_proc.kill()
        await _update_repo(repo_id, status="stopped", stage="stopped", error="Stopped by user.")
        raise
    finally:
        _running_tasks.pop(repo_id, None)


async def stop_repository(repo_id: str) -> dict[str, Any] | None:
    """Cancel a running analysis. Returns the repository's updated record,
    or None if nothing was actually running for it (a stale UI click, or it
    already finished on its own).
    """
    task = _running_tasks.get(repo_id)
    if task is None or task.done():
        return None
    task.cancel()
    try:
        await task
    except asyncio.CancelledError:
        pass  # expected — this is our own cancellation propagating back
    return get_repository(repo_id)


async def delete_repository(repo_id: str) -> bool:
    """Remove a repository and its analysis entirely. Stops any in-flight
    analysis first so files aren't deleted out from under it. Raises
    ValueError for the built-in local sample repository, which isn't
    something a user "added" and shouldn't be removable from here — its
    analysis file (output/analysis.json) is checked into the project.
    Returns False if the repository didn't exist.
    """
    repo = get_repository(repo_id)
    if repo is None:
        return False
    if repo.get("source_type") == "local":
        raise ValueError("The built-in sample repository can't be removed.")

    await stop_repository(repo_id)

    async with _write_lock:
        repos = [r for r in _load_registry() if r["id"] != repo_id]
        _save_registry(repos)

    repo_dir = REPOS_DIR / repo_id
    if repo_dir.exists():
        shutil.rmtree(repo_dir, ignore_errors=True)
    return True
