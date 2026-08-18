"""JSON Schema for structured repository-analysis output.

Passed to ``ClaudeAgentOptions.output_format`` so the Claude Agent SDK
validates and returns the agent's findings as JSON matching this shape,
instead of us having to parse free-form text.
"""

from typing import Any

_EVIDENCE = {
    "type": "object",
    "additionalProperties": False,
    "required": ["file", "line_start", "line_end", "explanation"],
    "properties": {
        "file": {
            "type": "string",
            "description": "Path to the source file, relative to the repository root.",
        },
        "line_start": {
            "type": ["integer", "null"],
            "description": "1-indexed starting line number, or null if not available.",
        },
        "line_end": {
            "type": ["integer", "null"],
            "description": "1-indexed ending line number, or null if not available.",
        },
        "explanation": {
            "type": "string",
            "description": "What this evidence shows and why it supports the claim.",
        },
    },
}

_EVIDENCE_LEVEL = {
    "type": "string",
    "enum": ["DIRECT", "STATICALLY_VERIFIED", "DERIVED", "INFERRED", "UNKNOWN"],
    "description": (
        "DIRECT: the repository directly contains the fact being claimed "
        "(e.g. a route decorator like @app.get('/api/v1/incidents') literally "
        "declares the route). "
        "STATICALLY_VERIFIED: a relationship or fact verified deterministically "
        "from source-code structure (e.g. a function call that source "
        "inspection confirms is actually made). Never use this just because "
        "it seems true — only when the source itself establishes it. "
        "DERIVED: the conclusion follows from chaining together multiple "
        "directly observed facts (e.g. a route calls a service, the service "
        "runs a SQLAlchemy query, the engine is configured for PostgreSQL, "
        "therefore the endpoint eventually accesses PostgreSQL). "
        "INFERRED: the repository provides supporting signals but the "
        "conclusion cannot be proven from the available source evidence "
        "(e.g. an unbounded wildcard ILIKE query may create a performance "
        "risk at scale). "
        "UNKNOWN: the repository does not contain enough evidence to "
        "establish the claim (e.g. no deployment/network configuration "
        "exists, so internet exposure is UNKNOWN)."
    ),
}

_REASONING = {
    "type": "string",
    "description": (
        "Why this evidence_level applies. DIRECT: note that it is directly "
        "observed in the source. STATICALLY_VERIFIED: state the exact "
        "source-code relationship that was verified. DERIVED: state the "
        "chain of directly observed facts that produces the conclusion. "
        "INFERRED: state why this is an inference rather than a proven fact, "
        "and what evidence supports it. UNKNOWN: state why the repository "
        "does not contain enough information to establish the claim."
    ),
}

# A generic {name, description, evidence_level, evidence, reasoning} shape
# reused for every simple list section (languages, frameworks, entry_points,
# dependencies, databases, external_services).
_CLAIM = {
    "type": "object",
    "additionalProperties": False,
    "required": ["name", "description", "evidence_level", "evidence", "reasoning"],
    "properties": {
        "name": {"type": "string"},
        "description": {"type": "string"},
        "evidence_level": _EVIDENCE_LEVEL,
        "evidence": {"type": "array", "items": _EVIDENCE},
        "reasoning": _REASONING,
    },
}

# A {summary, evidence_level, evidence, reasoning} shape for narrative
# sections (repository, architecture, authentication, authorization).
_SUMMARY = {
    "type": "object",
    "additionalProperties": False,
    "required": ["summary", "evidence_level", "evidence", "reasoning"],
    "properties": {
        "summary": {"type": "string"},
        "evidence_level": _EVIDENCE_LEVEL,
        "evidence": {"type": "array", "items": _EVIDENCE},
        "reasoning": _REASONING,
    },
}

_FINDING = {
    "type": "object",
    "additionalProperties": False,
    "required": [
        "title",
        "description",
        "severity",
        "evidence_level",
        "evidence",
        "reasoning",
    ],
    "properties": {
        "title": {"type": "string"},
        "description": {"type": "string"},
        "severity": {
            "type": "string",
            "enum": ["critical", "high", "medium", "low", "info"],
        },
        "evidence_level": _EVIDENCE_LEVEL,
        "evidence": {"type": "array", "items": _EVIDENCE},
        "reasoning": _REASONING,
    },
}

_COMPONENT = {
    "type": "object",
    "additionalProperties": False,
    "required": [
        "name",
        "description",
        "responsibilities",
        "evidence_level",
        "evidence",
        "reasoning",
    ],
    "properties": {
        "name": {"type": "string"},
        "description": {"type": "string"},
        "responsibilities": {"type": "array", "items": {"type": "string"}},
        "evidence_level": _EVIDENCE_LEVEL,
        "evidence": {"type": "array", "items": _EVIDENCE},
        "reasoning": _REASONING,
    },
}

_API_ENDPOINT = {
    "type": "object",
    "additionalProperties": False,
    "required": [
        "method",
        "path",
        "handler",
        "description",
        "evidence_level",
        "evidence",
        "reasoning",
        "flow_node_ids",
    ],
    "properties": {
        "method": {
            "type": "string",
            "description": "HTTP method, e.g. GET/POST, or 'unknown'.",
        },
        "path": {"type": "string"},
        "handler": {
            "type": "string",
            "description": "Route handler function or file:function that serves this endpoint.",
        },
        "description": {"type": "string"},
        "evidence_level": _EVIDENCE_LEVEL,
        "evidence": {"type": "array", "items": _EVIDENCE},
        "reasoning": _REASONING,
        "flow_node_ids": {
            "type": "array",
            "items": {"type": "string"},
            "description": (
                "IDs of nodes in flow_graph.nodes that trace this endpoint's "
                "request/response path, in order."
            ),
        },
    },
}

_FLOW_NODE = {
    "type": "object",
    "additionalProperties": False,
    "required": [
        "id",
        "type",
        "label",
        "description",
        "file",
        "line_start",
        "line_end",
        "input",
        "output",
    ],
    "properties": {
        "id": {"type": "string"},
        "type": {
            "type": "string",
            "enum": [
                "http_request",
                "route",
                "controller",
                "validation",
                "service",
                "repository",
                "database",
                "external_service",
                "response_transform",
                "http_response",
                "other",
            ],
        },
        "label": {"type": "string"},
        "description": {"type": "string"},
        "file": {"type": ["string", "null"]},
        "line_start": {"type": ["integer", "null"]},
        "line_end": {"type": ["integer", "null"]},
        "input": {
            "type": ["string", "null"],
            "description": "Description of the data this step receives.",
        },
        "output": {
            "type": ["string", "null"],
            "description": "Description of the data this step produces.",
        },
    },
}

_FLOW_EDGE = {
    "type": "object",
    "additionalProperties": False,
    "required": [
        "source",
        "target",
        "relationship",
        "evidence_level",
        "evidence",
        "reasoning",
    ],
    "properties": {
        "source": {"type": "string", "description": "id of the source flow node."},
        "target": {"type": "string", "description": "id of the target flow node."},
        "relationship": {
            "type": "string",
            "description": "e.g. 'calls', 'validates', 'queries', 'returns_to'.",
        },
        "evidence_level": _EVIDENCE_LEVEL,
        "evidence": {"type": "array", "items": _EVIDENCE},
        "reasoning": _REASONING,
    },
}

_FILE_EXAMINED = {
    "type": "object",
    "additionalProperties": False,
    "required": ["tool", "target"],
    "properties": {
        "tool": {"type": "string", "enum": ["Read", "Glob", "Grep"]},
        "target": {"type": "string"},
    },
}

_UNKNOWN = {
    "type": "object",
    "additionalProperties": False,
    "required": ["topic", "reason"],
    "properties": {
        "topic": {"type": "string"},
        "reason": {"type": "string"},
    },
}

ANALYSIS_JSON_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": [
        "repository",
        "architecture",
        "languages",
        "frameworks",
        "entry_points",
        "apis",
        "components",
        "dependencies",
        "databases",
        "external_services",
        "authentication",
        "authorization",
        "security_findings",
        "reliability_findings",
        "files_examined",
        "unknowns",
        "flow_graph",
    ],
    "properties": {
        "repository": _SUMMARY,
        "architecture": _SUMMARY,
        "languages": {"type": "array", "items": _CLAIM},
        "frameworks": {"type": "array", "items": _CLAIM},
        "entry_points": {"type": "array", "items": _CLAIM},
        "apis": {"type": "array", "items": _API_ENDPOINT},
        "components": {"type": "array", "items": _COMPONENT},
        "dependencies": {"type": "array", "items": _CLAIM},
        "databases": {"type": "array", "items": _CLAIM},
        "external_services": {"type": "array", "items": _CLAIM},
        "authentication": _SUMMARY,
        "authorization": _SUMMARY,
        "security_findings": {"type": "array", "items": _FINDING},
        "reliability_findings": {"type": "array", "items": _FINDING},
        # Filled in by analyze_repository() from the actual tool calls made
        # during the run, not by the model itself. The model can leave this
        # empty; whatever it returns here is overwritten by the caller.
        "files_examined": {"type": "array", "items": _FILE_EXAMINED},
        "unknowns": {"type": "array", "items": _UNKNOWN},
        "flow_graph": {
            "type": "object",
            "additionalProperties": False,
            "required": ["nodes", "edges"],
            "properties": {
                "nodes": {"type": "array", "items": _FLOW_NODE},
                "edges": {"type": "array", "items": _FLOW_EDGE},
            },
        },
    },
}
