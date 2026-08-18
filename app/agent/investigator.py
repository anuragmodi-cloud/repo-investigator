"""Read-only repository analysis engine built on the Claude Agent SDK."""

import json
from pathlib import Path
from typing import Any

from claude_agent_sdk import (
    AssistantMessage,
    ClaudeAgentOptions,
    ResultMessage,
    ToolUseBlock,
    query,
)

from app.models.analysis import ANALYSIS_JSON_SCHEMA

MODEL = "claude-sonnet-4-6"

# The only tools the agent may use, and the only ones it may use them
# without a permission prompt. None of these can modify the filesystem.
READ_ONLY_TOOLS = ["Read", "Glob", "Grep"]

ANALYSIS_PROMPT = """\
Investigate the repository in the current working directory and produce a
structured analysis matching the provided JSON schema.

Rules:
- You are READ-ONLY. You have no tools that can modify, create, or delete
  files, so just focus on reading and understanding the code.
- Every important claim needs evidence: the file it came from, a line range
  if you can identify one, and a short explanation of what the evidence
  shows.
- Never invent APIs, functions, database calls, dependencies, inputs,
  outputs, or relationships you did not actually see in the code. If you
  cannot establish something, put it under "unknowns" instead of guessing.
- For each discovered API, trace its request/response flow as far as the
  evidence allows: HTTP request -> route/controller -> validation ->
  service/business logic -> repository/database -> external service ->
  response transformation -> HTTP response. Represent each step as a
  flow_graph node and each relationship as a flow_graph edge.
- Leave "files_examined" as an empty array — the caller fills it in from
  your actual tool calls.

Evidence levels:
Every evidence_level field must be one of DIRECT, STATICALLY_VERIFIED,
DERIVED, INFERRED, or UNKNOWN. These are not interchangeable levels of
"how sure Claude feels" — they describe a specific relationship between the
claim and what the repository actually contains:

- DIRECT: the repository directly contains the fact. Example: a route
  decorator explicitly declares `@app.get("/api/v1/incidents")`.
- STATICALLY_VERIFIED: a relationship or fact verified deterministically from
  source-code structure (e.g. a function call that source inspection
  confirms is actually made). Do not use this merely because you believe
  something is true — only when the source itself establishes it.
- DERIVED: the conclusion follows from chaining together multiple directly
  observed facts. Example: a route calls a service, the service runs a
  SQLAlchemy query, and the engine is configured for PostgreSQL — therefore
  the endpoint eventually accesses PostgreSQL.
- INFERRED: the repository provides supporting signals, but the conclusion
  cannot be proven from the available source evidence. Example: an unbounded
  wildcard ILIKE query may create a performance risk at scale.
- UNKNOWN: the repository does not contain enough evidence to establish the
  claim. Example: there is no deployment/network configuration, so whether
  the API is publicly reachable from the internet is UNKNOWN.

CRITICAL: Never use DIRECT or STATICALLY_VERIFIED as a generic synonym for
"this is probably true." If a claim is a chain of reasoning, it is DERIVED at
best. If it depends on facts the repository does not contain, it is INFERRED
or UNKNOWN. Always fill in "reasoning" with why that specific evidence_level
applies — for DIRECT, that it is directly observed in the source; for
STATICALLY_VERIFIED, the exact relationship verified; for DERIVED, the chain
of facts; for INFERRED, why it's an inference and what supports it; for
UNKNOWN, why the repository cannot establish it.

Deployment boundary:
You are analyzing repository/source-code evidence, not a deployed system. Do
not claim internet exposure, firewall rules, security groups, load
balancers, WAF, API gateways, VPNs, Kubernetes network policies, production
replicas, production topology, or production observability unless the
repository itself contains explicit deployment/infrastructure configuration
proving it. Otherwise, classify these as UNKNOWN. For example, "no
application-layer authentication was identified" can be DIRECT if the code
supports that; "the API is publicly accessible" should be UNKNOWN unless the
repository contains evidence of actual network exposure.

Flow graph edges:
Only create an edge when source code supports that specific relationship.
Do not create an edge just because two components seem conceptually related.
Good: route_function --CALLS--> service_function, when the source code
contains the actual call (STATICALLY_VERIFIED). Bad: route_function
--DEPENDS_ON--> database, added only because APIs typically depend on a
database. If a relationship is only derived or inferred, still add the edge
but set evidence_level to DERIVED or INFERRED, explain the reasoning, and
attach whatever supporting evidence exists — or omit the edge entirely if
there is no supporting evidence at all.
"""


QUICK_PASS_ADDENDUM = """

Time-boxed pass:
You have a small turn budget for this run. The model does not automatically
know to scale its ambition down for a small budget — it will keep exploring
until the budget runs out and then have nothing valid to submit, which is
worse than a thin-but-valid result. So: prioritize breadth over depth.
Spend at most 2-3 Glob/Grep calls surveying overall structure, then Read
only the handful of files that matter most (e.g. README, the main entry
point, the dependency manifest, one or two obvious core modules). It is
completely fine — expected, even — to leave apis, components,
security_findings, reliability_findings, and flow_graph thin or empty if
you don't have turns left to trace them properly; use "unknowns" for
anything you didn't get to rather than guessing. Producing a valid,
honest-but-shallow result within budget matters far more than being
thorough. Never let this shrink evidence quality for what you do include —
every claim you do make still needs the same evidence and honesty rules
above, just cover less ground.
"""


async def analyze_repository(repo_path: str, max_turns: int = 40, quick: bool = False) -> dict[str, Any]:
    """Run a read-only investigation of the repository at ``repo_path``.

    ``max_turns`` bounds how many tool calls the agent gets. Passing a small
    value alone is not enough for a fast pass to succeed — empirically, the
    model just explores until it runs out of budget and produces nothing,
    since it doesn't know to scale down. Pass ``quick=True`` alongside a
    small ``max_turns`` to append an explicit instruction telling it to
    prioritize breadth over depth and accept a thin-but-valid result; the
    evidence rules and schema themselves are never changed by this.

    Returns a dict matching ``ANALYSIS_JSON_SCHEMA`` in
    ``app.models.analysis``. Raises ``ValueError`` if ``repo_path`` is not a
    directory, and ``RuntimeError`` if the agent run fails or does not
    produce structured output.
    """
    repo = Path(repo_path).expanduser().resolve()
    if not repo.is_dir():
        raise ValueError(f"repo_path is not a directory: {repo}")

    # The SDK's own error text is sometimes a useless placeholder (e.g. the
    # CLI reporting is_error=True with no "errors" list falls back to
    # echoing its subtype, which can literally read "success"). Capturing
    # the subprocess's stderr ourselves is the only reliable way to see
    # what actually went wrong — the SDK deliberately doesn't surface it.
    stderr_lines: list[str] = []

    def _capture_stderr(line: str) -> None:
        stderr_lines.append(line)

    options = ClaudeAgentOptions(
        model=MODEL,
        cwd=str(repo),
        tools=READ_ONLY_TOOLS,
        allowed_tools=READ_ONLY_TOOLS,
        max_turns=max_turns,
        env={"CLAUDE_CODE_MAX_RETRIES": "3"},
        output_format={"type": "json_schema", "schema": ANALYSIS_JSON_SCHEMA},
        stderr=_capture_stderr,
    )

    files_examined: list[dict[str, str]] = []
    result: ResultMessage | None = None
    prompt = ANALYSIS_PROMPT + QUICK_PASS_ADDENDUM if quick else ANALYSIS_PROMPT

    try:
        async for message in query(prompt=prompt, options=options):
            if isinstance(message, AssistantMessage):
                for block in message.content:
                    if isinstance(block, ToolUseBlock) and block.name in READ_ONLY_TOOLS:
                        if _is_within_repo(_tool_target_path(block), repo):
                            files_examined.append(_describe_tool_use(block))
            elif isinstance(message, ResultMessage):
                result = message
    except Exception as exc:
        raise RuntimeError(_diagnose(str(exc), stderr_lines)) from exc

    if result is None:
        raise RuntimeError(_diagnose("Agent run produced no result message.", stderr_lines))
    if result.is_error or result.structured_output is None:
        raise RuntimeError(
            _diagnose(f"Agent run failed: {result.result or result.subtype}", stderr_lines)
        )

    analysis = dict(result.structured_output)
    analysis["files_examined"] = files_examined
    return analysis


def _diagnose(message: str, stderr_lines: list[str]) -> str:
    """Append the tail of captured stderr to an error message, if any was
    captured — the SDK's own error text is often too generic to act on."""
    if not stderr_lines:
        return message
    tail = "\n".join(stderr_lines[-20:])
    return f"{message}\n\n--- last CLI stderr output ---\n{tail}"


def _describe_tool_use(block: ToolUseBlock) -> dict[str, str]:
    """Turn a Read/Glob/Grep tool call into a {tool, target} record."""
    target = (
        block.input.get("file_path")
        or block.input.get("pattern")
        or json.dumps(block.input)
    )
    return {"tool": block.name, "target": str(target)}


def _tool_target_path(block: ToolUseBlock) -> str | None:
    """Extract the filesystem location a Read/Glob/Grep call touched.

    Read uses "file_path"; Glob/Grep use an optional "path" to scope the
    search (absent means "search from cwd"). Returns None when the call
    carries no location at all, which _is_within_repo treats as in-scope
    since it then defaults to cwd.
    """
    return block.input.get("file_path") or block.input.get("path")


def _is_within_repo(target: str | None, repo: Path) -> bool:
    """Whether ``target`` resolves to a location inside ``repo``.

    A missing target (Glob/Grep with no explicit "path") defaults to the
    tool's working directory, which analyze_repository always sets to
    ``repo`` — so that case is in-scope by construction. Everything else is
    resolved (following symlinks, relative paths taken as relative to
    ``repo``) and checked for actual containment, not a filename or
    substring match, so a coincidentally-named file elsewhere can't slip in.
    """
    if target is None:
        return True
    candidate = Path(target)
    if not candidate.is_absolute():
        candidate = repo / candidate
    try:
        resolved = candidate.resolve()
    except OSError:
        return False
    return resolved == repo or resolved.is_relative_to(repo)
