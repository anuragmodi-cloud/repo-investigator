// Repo Investigator — derivation layer.
//
// Pure functions that turn the investigator's raw analysis JSON into the
// concepts a PM/TPM/Implementation Manager actually asks about (services,
// data flow, "how does this work"). Every function here only recombines and
// cross-references data that already exists in the JSON — it never invents
// a name, a relationship, or a count. Where the JSON doesn't contain
// something (e.g. deployment config), the caller is expected to render an
// honest "not established" state rather than call into this file to fake it.

const SEVERITY_ORDER = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

function severityRank(sev) {
  return SEVERITY_ORDER[(sev || "info").toLowerCase()] ?? 5;
}

function filesOf(item) {
  return new Set((item?.evidence || []).map((e) => e.file).filter(Boolean));
}

function setIntersects(a, b) {
  for (const x of a) if (b.has(x)) return true;
  return false;
}

// ---------------------------------------------------------------------
// Cross-referencing components <-> apis / external_services / databases
// via shared evidence file paths. This is a conservative heuristic: two
// items are "related" only if their evidence literally points at the same
// source file, never based on name similarity or proximity.
// ---------------------------------------------------------------------

function relatedByFile(subjectFiles, candidates) {
  return (candidates || []).filter((c) => setIntersects(subjectFiles, filesOf(c)));
}

function componentRelations(component, analysis) {
  const files = filesOf(component);
  return {
    apis: relatedByFile(files, analysis.apis),
    externalServices: relatedByFile(files, analysis.external_services),
    databases: relatedByFile(files, analysis.databases),
    reliabilityFindings: relatedByFile(files, analysis.reliability_findings),
    securityFindings: relatedByFile(files, analysis.security_findings),
  };
}

// ---------------------------------------------------------------------
// flow_graph structural helpers
// ---------------------------------------------------------------------

function nodesById(flowGraph) {
  return new Map((flowGraph?.nodes || []).map((n) => [n.id, n]));
}

// Weakly-connected components of the flow graph (ignores edge direction).
function connectedComponents(flowGraph) {
  const nodes = flowGraph?.nodes || [];
  const edges = flowGraph?.edges || [];
  const adj = new Map(nodes.map((n) => [n.id, new Set()]));
  edges.forEach((e) => {
    if (!adj.has(e.source) || !adj.has(e.target)) return;
    adj.get(e.source).add(e.target);
    adj.get(e.target).add(e.source);
  });
  const seen = new Set();
  const components = [];
  nodes.forEach((n) => {
    if (seen.has(n.id)) return;
    const group = [];
    const stack = [n.id];
    seen.add(n.id);
    while (stack.length) {
      const id = stack.pop();
      group.push(id);
      (adj.get(id) || []).forEach((next) => {
        if (!seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      });
    }
    components.push(group);
  });
  return components;
}

// The background/pipeline flow: the largest connected component that does
// NOT start from an http_request node (i.e. isn't one of the per-API
// request/response chains). Works for any repo shaped this way; if no such
// component exists (e.g. a repo with only request/response flows), returns
// null rather than guessing.
function pipelineFlow(analysis) {
  const flow = analysis.flow_graph;
  const byId = nodesById(flow);
  const components = connectedComponents(flow);
  const candidates = components.filter(
    (ids) => !ids.some((id) => byId.get(id)?.type === "http_request")
  );
  if (candidates.length === 0) return null;
  const largest = candidates.reduce((a, b) => (b.length > a.length ? b : a));
  const idSet = new Set(largest);
  const subEdges = (flow.edges || []).filter((e) => idSet.has(e.source) && idSet.has(e.target));
  // Order by simple topological rank so the chain reads start-to-end.
  const indeg = new Map(largest.map((id) => [id, 0]));
  subEdges.forEach((e) => indeg.set(e.target, (indeg.get(e.target) || 0) + 1));
  const roots = largest.filter((id) => (indeg.get(id) || 0) === 0);
  const outAdj = new Map(largest.map((id) => [id, []]));
  subEdges.forEach((e) => outAdj.get(e.source)?.push(e.target));
  // Depth-first per root: walks each root's whole chain before moving to the
  // next root, so independent stages (which the graph has no sequencing
  // edge between) render as contiguous groups instead of interleaved —
  // a display-order choice only, it doesn't assert an order the evidence
  // doesn't support.
  const order = [];
  const visited = new Set();
  const stack = [...(roots.length ? roots : [largest[0]])].reverse();
  while (stack.length) {
    const id = stack.pop();
    if (visited.has(id)) continue;
    visited.add(id);
    order.push(byId.get(id));
    const next = outAdj.get(id) || [];
    for (let i = next.length - 1; i >= 0; i -= 1) stack.push(next[i]);
  }
  largest.forEach((id) => {
    if (!visited.has(id)) order.push(byId.get(id));
  });
  return { nodes: order.filter(Boolean), edges: subEdges };
}

// The ordered flow_graph nodes for one API endpoint, using its own
// flow_node_ids (already produced by the investigator for this purpose).
function apiFlowNodes(api, analysis) {
  const byId = nodesById(analysis.flow_graph);
  return (api.flow_node_ids || []).map((id) => byId.get(id)).filter(Boolean);
}

// ---------------------------------------------------------------------
// "Important things to know" — ranks existing findings/unknowns, does not
// generate new ones.
// ---------------------------------------------------------------------

function importantThings(analysis) {
  const items = [];

  const topSecurity = [...(analysis.security_findings || [])].sort(
    (a, b) => severityRank(a.severity) - severityRank(b.severity)
  )[0];
  if (topSecurity) {
    items.push({
      kind: "Security",
      severity: topSecurity.severity,
      title: topSecurity.title,
      detail: topSecurity.description,
      evidence_level: topSecurity.evidence_level,
      source: topSecurity,
      view: "findings",
    });
  }

  const topReliability = [...(analysis.reliability_findings || [])].sort(
    (a, b) => severityRank(a.severity) - severityRank(b.severity)
  )[0];
  if (topReliability) {
    items.push({
      kind: "Reliability",
      severity: topReliability.severity,
      title: topReliability.title,
      detail: topReliability.description,
      evidence_level: topReliability.evidence_level,
      source: topReliability,
      view: "findings",
    });
  }

  if ((analysis.external_services || []).length > 0) {
    const names = analysis.external_services.map((s) => s.name).join(", ");
    items.push({
      kind: "External Dependencies",
      title: `Depends on ${analysis.external_services.length} external system${analysis.external_services.length === 1 ? "" : "s"}`,
      detail: names,
      evidence_level: "DIRECT",
      view: "external",
    });
  }

  if (analysis.authentication && /no .*(auth)/i.test(analysis.authentication.summary || "")) {
    items.push({
      kind: "Security",
      title: "No application-level authentication detected",
      detail: analysis.authentication.summary,
      evidence_level: analysis.authentication.evidence_level,
      source: analysis.authentication,
      view: "findings",
    });
  }

  const pipeline = pipelineFlow(analysis);
  if (pipeline && pipeline.nodes.length > 2) {
    items.push({
      kind: "Architecture",
      title: `A ${pipeline.nodes.length}-step background pipeline moves data through the system`,
      detail: pipeline.nodes.map((n) => n.label).join(" → "),
      evidence_level: "DERIVED",
      view: "dataflow",
    });
  }

  if ((analysis.unknowns || []).length > 0) {
    const u = analysis.unknowns[0];
    items.push({
      kind: "Unknown",
      title: u.topic,
      detail: u.reason,
      evidence_level: "UNKNOWN",
      view: "unknowns",
    });
  }

  return items.slice(0, 6);
}

// ---------------------------------------------------------------------
// Configuration — the analysis JSON has no dedicated configuration section,
// so this scans evidence explanation/reasoning text (text the model already
// wrote and grounded in a specific file) for environment-variable-shaped
// tokens, and reports back to the exact evidence item that mentioned them.
// If nothing is found, callers must show an honest empty state — this
// function does not fabricate a result.
// ---------------------------------------------------------------------

const ENV_TOKEN_RE = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+){1,6}\b/g;
const KNOWN_NON_CONFIG_TOKENS = new Set([
  "DIRECT",
  "STATICALLY_VERIFIED",
  "DERIVED",
  "INFERRED",
  "UNKNOWN",
  "HTTP_REQUEST",
  "HTTP_RESPONSE",
]);

function scanConfigMentions(analysis) {
  const found = new Map(); // token -> [{file, line_start, line_end, explanation, sectionLabel}]

  function scanEvidenceArray(evidence, sectionLabel) {
    (evidence || []).forEach((e) => {
      const text = e.explanation || "";
      const tokens = new Set((text.match(ENV_TOKEN_RE) || []).filter((t) => !KNOWN_NON_CONFIG_TOKENS.has(t)));
      tokens.forEach((t) => {
        if (!found.has(t)) found.set(t, []);
        found.get(t).push({ ...e, sectionLabel });
      });
    });
  }

  const sections = [
    ["dependencies", "Dependency"],
    ["external_services", "External Service"],
    ["security_findings", "Security Finding"],
    ["reliability_findings", "Reliability Finding"],
    ["components", "Component"],
  ];
  sections.forEach(([key, label]) => {
    (analysis[key] || []).forEach((item) => scanEvidenceArray(item.evidence, label));
  });
  if (analysis.authentication) scanEvidenceArray(analysis.authentication.evidence, "Authentication");
  if (analysis.authorization) scanEvidenceArray(analysis.authorization.evidence, "Authorization");

  return [...found.entries()].map(([name, occurrences]) => ({ name, occurrences }));
}

// ---------------------------------------------------------------------
// Logical architecture — collapses the file-level flow_graph up to the
// components / databases / external_services the investigator already
// identified, so the top-level diagram shows ~5-15 meaningful nodes
// instead of every route/validation/repository step. A flow node is
// "owned" by whichever component/database/external_service shares its
// evidence file (or, for database/external_service-typed flow nodes with
// no file, a name/label match). Flow nodes that can't be matched to any
// owner are simply not represented at this level — they're still visible
// in the full System Map. Edges are only created when at least one real
// flow_graph edge connects two different owners; the underlying edges
// (with their own relationship/evidence_level/evidence) are preserved on
// the collapsed edge so nothing is summarized away, only grouped.
// ---------------------------------------------------------------------

const CONFIDENCE_RANK = { DIRECT: 0, STATICALLY_VERIFIED: 0, DERIVED: 1, INFERRED: 2, UNKNOWN: 3 };

function weakestLevel(levels) {
  let worst = "DIRECT";
  let worstRank = -1;
  levels.forEach((l) => {
    const r = CONFIDENCE_RANK[l] ?? 3;
    if (r > worstRank) {
      worstRank = r;
      worst = l;
    }
  });
  return worst;
}

function logicalArchitecture(analysis) {
  const flow = analysis.flow_graph || {};
  const flowNodes = flow.nodes || [];
  const flowEdges = flow.edges || [];

  const owners = [];
  (analysis.components || []).forEach((c, i) =>
    owners.push({ id: `component:${i}`, kind: "service", name: c.name, ref: c, files: filesOf(c) })
  );
  (analysis.databases || []).forEach((d, i) =>
    owners.push({ id: `database:${i}`, kind: "database", name: d.name, ref: d, files: filesOf(d) })
  );
  (analysis.external_services || []).forEach((x, i) =>
    owners.push({ id: `external:${i}`, kind: "external", name: x.name, ref: x, files: filesOf(x) })
  );

  const nodeOwner = new Map();
  flowNodes.forEach((n) => {
    if (!n.file) return;
    const owner = owners.find((o) => o.files.has(n.file));
    if (owner) nodeOwner.set(n.id, owner.id);
  });
  // database/external_service-typed nodes with no evidence file of their own
  // (common for "the database" as a concept) — fall back to a label match
  // against the corresponding owner's name.
  flowNodes.forEach((n) => {
    if (nodeOwner.has(n.id)) return;
    const kind = n.type === "database" ? "database" : n.type === "external_service" ? "external" : null;
    if (!kind || !n.label) return;
    const owner = owners.find(
      (o) => o.kind === kind && (n.label.includes(o.name) || o.name.includes(n.label.split(" ")[0]))
    );
    if (owner) nodeOwner.set(n.id, owner.id);
  });

  const edgeMap = new Map();
  flowEdges.forEach((e) => {
    const a = nodeOwner.get(e.source);
    const b = nodeOwner.get(e.target);
    if (!a || !b || a === b) return;
    const key = `${a}|${b}`;
    if (!edgeMap.has(key)) edgeMap.set(key, { source: a, target: b, items: [] });
    edgeMap.get(key).items.push(e);
  });

  const nodeTypeFor = (kind) => (kind === "service" ? "service" : kind === "database" ? "database" : "external_service");

  const nodes = owners.map((o) => ({
    id: o.id,
    type: nodeTypeFor(o.kind),
    label: o.name,
    ownerKind: o.kind,
    ref: o.ref,
  }));

  const edges = [...edgeMap.values()].map((v) => {
    const levels = v.items.map((i) => i.evidence_level || "UNKNOWN");
    const relationships = [...new Set(v.items.map((i) => i.relationship).filter(Boolean))];
    return {
      source: v.source,
      target: v.target,
      relationship: relationships[0] || "RELATES_TO",
      evidence_level: weakestLevel(levels),
      items: v.items,
    };
  });

  return { nodes, edges, ownedNodeIds: nodeOwner };
}

function severityBreakdown(findings) {
  const counts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  (findings || []).forEach((f) => {
    const sev = (f.severity || "info").toLowerCase();
    if (counts[sev] === undefined) counts[sev] = 0;
    counts[sev] += 1;
  });
  return counts;
}

window.Model = {
  severityRank,
  filesOf,
  relatedByFile,
  componentRelations,
  nodesById,
  connectedComponents,
  pipelineFlow,
  apiFlowNodes,
  importantThings,
  scanConfigMentions,
  logicalArchitecture,
  severityBreakdown,
};
