// Repo Investigator — frontend renderer.
//
// This file only renders what /api/analysis returns, recombined through
// model.js's pure derivation functions. It never invents counts, names,
// relationships, or evidence — every number and label here traces back to
// the investigator's JSON output (or is explicitly marked as not
// established, when the JSON has nothing to say).

let currentAnalysis = null;

const NODE_TYPE_STYLE = {
  http_request: { label: "Request", fill: "#eef2f7", stroke: "#94a3b8" },
  route: { label: "Route", fill: "#eff6ff", stroke: "#93c5fd" },
  controller: { label: "Controller", fill: "#eff6ff", stroke: "#93c5fd" },
  validation: { label: "Validation", fill: "#f5f3ff", stroke: "#c4b5fd" },
  service: { label: "Service", fill: "#f0fdfa", stroke: "#5eead4" },
  repository: { label: "Repository", fill: "#f5f3ff", stroke: "#c4b5fd" },
  database: { label: "Database", fill: "#ecfdf3", stroke: "#86efac" },
  external_service: { label: "External Service", fill: "#fffbeb", stroke: "#fcd34d" },
  response_transform: { label: "Response Transform", fill: "#eef2f7", stroke: "#94a3b8" },
  http_response: { label: "Response", fill: "#eef2f7", stroke: "#94a3b8" },
  other: { label: "Other", fill: "#f3f4f6", stroke: "#d1d5db" },
};
const DEFAULT_NODE_STYLE = { label: "Unknown Type", fill: "#f3f4f6", stroke: "#d1d5db" };

function nodeStyle(type) {
  return NODE_TYPE_STYLE[type] || DEFAULT_NODE_STYLE;
}

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") node.className = v;
      else if (k === "html") node.innerHTML = v;
      else node.setAttribute(k, v);
    }
  }
  (children || []).forEach((c) => {
    if (c === null || c === undefined) return;
    node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  });
  return node;
}

function svgEl(tag, attrs) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  }
  return node;
}

function evidenceBadge(level) {
  const safe = level && typeof level === "string" ? level : "UNKNOWN";
  return el("span", { class: `ev-badge ev-${safe}` }, [safe.replace(/_/g, " ")]);
}

function evidenceList(evidence) {
  if (!evidence || evidence.length === 0) {
    return el("div", { class: "evidence-empty" }, ["No source evidence provided."]);
  }
  const wrap = el("div", { class: "evidence-list" });
  evidence.forEach((e) => {
    const lines =
      e.line_start != null && e.line_end != null
        ? `Lines ${e.line_start}${e.line_end !== e.line_start ? "-" + e.line_end : ""}`
        : "";
    wrap.appendChild(
      el("div", { class: "evidence-item" }, [
        el("span", {}, [
          el("span", { class: "evidence-file" }, [e.file || "unknown file"]),
          lines ? el("span", { class: "evidence-lines" }, [lines]) : null,
        ]),
        el("div", { class: "evidence-explanation" }, [e.explanation || ""]),
      ])
    );
  });
  return wrap;
}

function reasoningToggle(reasoning) {
  if (!reasoning) return null;
  const details = el("details", { class: "reasoning-toggle" });
  details.appendChild(el("summary", {}, ["Why?"]));
  details.appendChild(el("div", { class: "reasoning-body" }, [reasoning]));
  return details;
}

function claimBlock({ label, evidenceLevel, evidence, reasoning }) {
  const wrap = el("div", {});
  wrap.appendChild(
    el("div", { class: "claim-head" }, [
      evidenceBadge(evidenceLevel),
      el("span", { class: "evidence-lines" }, [
        `${(evidence || []).length} evidence source${(evidence || []).length === 1 ? "" : "s"}`,
      ]),
    ])
  );
  if (label) wrap.appendChild(el("p", { class: "claim-text" }, [label]));
  wrap.appendChild(evidenceList(evidence));
  const r = reasoningToggle(reasoning);
  if (r) wrap.appendChild(r);
  return wrap;
}

// ---------------------------------------------------------------------
// Inspector (contextual details panel)
// ---------------------------------------------------------------------

const inspector = document.getElementById("inspector");
const inspectorBody = document.getElementById("inspector-body");
const inspectorKicker = document.getElementById("inspector-kicker");

function openInspector(kicker, contentNode) {
  inspectorKicker.textContent = kicker;
  inspectorBody.innerHTML = "";
  inspectorBody.appendChild(contentNode);
  inspector.hidden = false;
}

document.getElementById("inspector-close").addEventListener("click", () => {
  inspector.hidden = true;
});

function inspectClaim(kicker, item, nameField, descField) {
  const body = el("div", {});
  body.appendChild(el("div", { class: "inspector-title" }, [item[nameField] || "Untitled"]));
  if (descField && item[descField]) {
    body.appendChild(el("p", { class: "inspector-subtitle" }, [item[descField]]));
  }
  body.appendChild(el("div", { class: "inspector-field-label" }, ["Evidence Level"]));
  body.appendChild(evidenceBadge(item.evidence_level));
  body.appendChild(el("div", { class: "inspector-field-label" }, ["Evidence"]));
  body.appendChild(evidenceList(item.evidence));
  if (item.reasoning) {
    body.appendChild(el("div", { class: "inspector-field-label" }, ["Reasoning"]));
    body.appendChild(el("div", { class: "inspector-io" }, [item.reasoning]));
  }
  openInspector(kicker, body);
}

// ---------------------------------------------------------------------
// View switching (also used programmatically by cross-links/chips)
// ---------------------------------------------------------------------

function navigateTo(viewName) {
  const navBtn = document.querySelector(`.nav-item[data-view="${viewName}"]`);
  if (!navBtn) return;
  document.querySelectorAll(".nav-item[data-view]").forEach((b) => b.classList.remove("is-active"));
  navBtn.classList.add("is-active");
  document.querySelectorAll(".view").forEach((v) => (v.hidden = true));
  const target = document.getElementById(`view-${viewName}`);
  if (target) target.hidden = false;
}

document.querySelectorAll(".nav-item[data-view]").forEach((btn) => {
  btn.addEventListener("click", () => navigateTo(btn.dataset.view));
});

// ---------------------------------------------------------------------
// Overview — condensed system summary (text explains the visual; it does
// not replace it). Full evidence lives behind "View evidence", not inline.
// ---------------------------------------------------------------------

function renderSystemSummary(analysis) {
  const wrap = document.getElementById("system-summary");
  wrap.innerHTML = "";
  const r = analysis.repository;
  if (!r) {
    wrap.appendChild(el("div", { class: "empty-note" }, ["No system-level summary available."]));
    return;
  }
  wrap.appendChild(el("div", { class: "system-summary-eyebrow" }, ["System Summary"]));
  wrap.appendChild(el("p", { class: "system-summary-text" }, [r.summary]));
  const meta = el("div", { class: "system-summary-meta" }, [evidenceBadge(r.evidence_level)]);
  const link = el("button", { class: "view-evidence-link" }, ["View evidence"]);
  link.addEventListener("click", () => inspectClaim("SYSTEM SUMMARY", r, "summary", null));
  meta.appendChild(link);
  wrap.appendChild(meta);
}

// ---------------------------------------------------------------------
// Overview — hero logical architecture diagram
// ---------------------------------------------------------------------

let heroGraphHandle = null;

function relationshipsLabel(edge) {
  return [...new Set(edge.items.map((i) => i.relationship).filter(Boolean))].join(", ") || edge.relationship;
}

function inspectLogicalNode(node, analysis) {
  const ref = node.ref;
  const body = el("div", {});
  body.appendChild(el("div", { class: "inspector-title" }, [node.label]));
  body.appendChild(
    el("p", { class: "inspector-subtitle" }, [
      node.ownerKind === "service" ? "Logical component within the application" : nodeStyle(node.type).label,
    ])
  );
  if (ref?.description) {
    body.appendChild(el("div", { class: "inspector-field-label" }, ["Purpose"]));
    body.appendChild(el("div", {}, [ref.description]));
  }

  const arch = Model.logicalArchitecture(analysis);
  const inputs = arch.edges.filter((e) => e.target === node.id).map((e) => arch.nodes.find((n) => n.id === e.source)?.label).filter(Boolean);
  const outputs = arch.edges.filter((e) => e.source === node.id).map((e) => arch.nodes.find((n) => n.id === e.target)?.label).filter(Boolean);

  if (inputs.length) {
    body.appendChild(el("div", { class: "inspector-field-label" }, ["Inputs From"]));
    body.appendChild(el("div", { class: "chip-row" }, inputs.map((i) => el("span", { class: "chip" }, [i]))));
  }
  if (outputs.length) {
    body.appendChild(el("div", { class: "inspector-field-label" }, ["Outputs To"]));
    body.appendChild(el("div", { class: "chip-row" }, outputs.map((o) => el("span", { class: "chip" }, [o]))));
  }

  if (ref) {
    const relFiles = Model.filesOf(ref);
    const relConfig = Model.scanConfigMentions(analysis).filter((m) =>
      m.occurrences.some((o) => relFiles.has(o.file))
    );
    if (relConfig.length) {
      body.appendChild(el("div", { class: "inspector-field-label" }, ["Configuration"]));
      body.appendChild(el("div", { class: "chip-row" }, relConfig.map((c) => el("span", { class: "chip" }, [c.name]))));
    }

    const failures = Model.relatedByFile(relFiles, analysis.reliability_findings);
    body.appendChild(el("div", { class: "inspector-field-label" }, ["Failure Behavior"]));
    if (failures.length) {
      body.appendChild(el("div", { class: "chip-row" }, failures.map((f) => {
        const chip = el("span", { class: "chip" }, [f.title]);
        chip.addEventListener("click", () => inspectClaim("RELIABILITY", f, "title", "description"));
        return chip;
      })));
    } else {
      body.appendChild(el("div", { class: "empty-note" }, ["Not identified in this analysis."]));
    }
  }

  if (ref) {
    body.appendChild(el("div", { class: "inspector-field-label" }, ["Evidence Level"]));
    body.appendChild(evidenceBadge(ref.evidence_level));
    body.appendChild(el("div", { class: "inspector-field-label" }, ["Evidence"]));
    body.appendChild(evidenceList(ref.evidence));
    const r = reasoningToggle(ref.reasoning);
    if (r) body.appendChild(r);
  }

  openInspector((node.ownerKind || "NODE").toUpperCase(), body);
}

function inspectCollapsedEdge(edge, arch) {
  const sourceLabel = arch.nodes.find((n) => n.id === edge.source)?.label || edge.source;
  const targetLabel = arch.nodes.find((n) => n.id === edge.target)?.label || edge.target;
  const body = el("div", {});
  body.appendChild(el("div", { class: "inspector-title" }, [relationshipsLabel(edge)]));
  body.appendChild(el("p", { class: "inspector-subtitle" }, [`${sourceLabel} → ${targetLabel}`]));
  body.appendChild(el("div", { class: "inspector-field-label" }, ["Evidence Level"]));
  body.appendChild(evidenceBadge(edge.evidence_level));
  if (edge.items.length > 1) {
    body.appendChild(
      el("p", { class: "section-subtitle" }, [
        `Collapsed from ${edge.items.length} underlying relationships. Evidence level shown is the most conservative among them.`,
      ])
    );
  }
  edge.items.forEach((item) => {
    body.appendChild(
      el("div", { class: "inspector-field-label" }, [item.relationship || "relates to", " · ", evidenceBadge(item.evidence_level).textContent])
    );
    body.appendChild(evidenceList(item.evidence));
    if (item.reasoning) body.appendChild(el("div", { class: "inspector-io" }, [item.reasoning]));
  });
  openInspector("RELATIONSHIP", body);
}

function renderHeroArchitecture(analysis) {
  const arch = Model.logicalArchitecture(analysis);
  heroGraphHandle = drawFlowGraph({
    svg: document.getElementById("hero-svg"),
    emptyEl: document.getElementById("hero-empty"),
    legendEl: document.getElementById("hero-legend"),
    nodes: arch.nodes,
    edges: arch.edges,
    markerIdPrefix: "hero",
    onNodeClick: (n) => inspectLogicalNode(n, analysis),
    onEdgeClick: (e) => inspectCollapsedEdge(e, arch),
  });
  heroGraphHandle.arch = arch;
}

// ---------------------------------------------------------------------
// "A Typical Data Journey" — reused on Overview (with hero-graph
// highlighting) and on the Data Flow page (standalone).
// ---------------------------------------------------------------------

function renderJourney(panelEl, subtitleEl, analysis, graphHandle, resolveId) {
  graphHandle = graphHandle || heroGraphHandle;
  resolveId = resolveId || ((n, arch) => arch.ownedNodeIds.get(n.id));
  panelEl.innerHTML = "";
  const pipeline = Model.pipelineFlow(analysis);
  if (!pipeline || pipeline.nodes.length === 0) {
    if (subtitleEl) subtitleEl.textContent = "";
    panelEl.appendChild(
      el("div", { class: "pipeline-empty" }, [
        "No background/pipeline flow could be derived from flow_graph — see the System Map for the full request/response graph instead.",
      ])
    );
    return;
  }
  if (subtitleEl) {
    subtitleEl.textContent =
      "Derived from the flow_graph steps that aren't part of a request/response chain. Click a step to see it on the architecture diagram above.";
  }
  const arch = Model.logicalArchitecture(analysis);
  pipeline.nodes.forEach((n, i) => {
    if (i > 0) panelEl.appendChild(el("div", { class: "pipeline-arrow" }, ["↓"]));
    const style = nodeStyle(n.type);
    const row = el("div", { class: "pipeline-step" }, [
      el("span", { class: "pipeline-step-badge" }, [style.label]),
      el("span", { class: "pipeline-step-label" }, [n.label || n.id]),
    ]);
    row.style.cursor = "pointer";
    row.addEventListener("click", () => {
      const targetId = resolveId(n, arch);
      if (targetId && graphHandle && graphHandle.nodeGroups.has(targetId)) {
        graphHandle.setActive(targetId);
        graphHandle.nodeGroups.get(targetId).scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
      } else {
        inspectFlowNode(n);
      }
    });
    panelEl.appendChild(row);
  });
}

// ---------------------------------------------------------------------
// Overview — compact security posture (detail lives on the Findings page)
// ---------------------------------------------------------------------

function renderPostureCompact(analysis) {
  const wrap = document.getElementById("posture-compact");
  wrap.innerHTML = "";
  const findings = analysis.security_findings || [];
  const breakdown = Model.severityBreakdown(findings);
  wrap.appendChild(
    el("span", { class: "posture-total" }, [`${findings.length} security finding${findings.length === 1 ? "" : "s"}`])
  );
  const pills = el("div", { class: "posture-breakdown" });
  ["critical", "high", "medium", "low", "info"].forEach((sev) => {
    if (!breakdown[sev]) return;
    pills.appendChild(
      el("span", { class: "posture-pill sev-badge", "data-severity": sev }, [`${breakdown[sev]} ${sev}`])
    );
  });
  wrap.appendChild(pills);
  const link = el("button", { class: "posture-link" }, ["View security posture →"]);
  link.addEventListener("click", () => navigateTo("findings"));
  wrap.appendChild(link);
}

// ---------------------------------------------------------------------
// Overview — secondary inventory + tech landscape (unchanged from before)
// ---------------------------------------------------------------------

function count(arr) {
  return Array.isArray(arr) ? arr.length : 0;
}

function renderSummaryCards(analysis) {
  const wrap = document.getElementById("summary-cards");
  wrap.innerHTML = "";
  const cards = [
    ["Components", count(analysis.components), "services"],
    ["APIs", count(analysis.apis), "apis"],
    ["Databases", count(analysis.databases), null],
    ["External Services", count(analysis.external_services), "external"],
    ["Dependencies", count(analysis.dependencies), null],
    ["Security", `${count(analysis.security_findings)} finding${count(analysis.security_findings) === 1 ? "" : "s"}`, "findings"],
    ["Reliability", `${count(analysis.reliability_findings)} finding${count(analysis.reliability_findings) === 1 ? "" : "s"}`, "findings"],
  ];
  cards.forEach(([label, value, view]) => {
    const card = el("div", { class: "summary-card" }, [
      el("div", { class: "summary-card-label" }, [label]),
      el("div", { class: "summary-card-value" }, [String(value)]),
    ]);
    if (view) {
      card.style.cursor = "pointer";
      card.addEventListener("click", () => navigateTo(view));
    }
    wrap.appendChild(card);
  });
}

function techCategory(title, items, nameField = "name", descField = "description") {
  const box = el("div", {});
  box.appendChild(el("div", { class: "tech-category-title" }, [title]));
  if (!items || items.length === 0) {
    box.appendChild(el("div", { class: "empty-note" }, [`No ${title.toLowerCase()} identified in repository analysis.`]));
    return box;
  }
  const list = el("div", { class: "tag-list" });
  items.forEach((item) => {
    const tag = el("span", { class: "tech-tag", tabindex: "0" }, [
      el("span", { class: "tech-tag-name" }, [item[nameField] || "Unnamed"]),
      evidenceBadge(item.evidence_level),
    ]);
    tag.addEventListener("click", () => inspectClaim(title, item, nameField, descField));
    tag.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") tag.click();
    });
    list.appendChild(tag);
  });
  box.appendChild(list);
  return box;
}

function renderTechLandscape(analysis) {
  const wrap = document.getElementById("tech-grid");
  wrap.innerHTML = "";
  wrap.appendChild(techCategory("Languages", analysis.languages));
  wrap.appendChild(techCategory("Frameworks", analysis.frameworks));
  wrap.appendChild(techCategory("Dependencies", analysis.dependencies));
  wrap.appendChild(techCategory("Databases", analysis.databases));
  wrap.appendChild(techCategory("External Services", analysis.external_services));
}

// ---------------------------------------------------------------------
// Services
// ---------------------------------------------------------------------

function serviceCard(component, analysis) {
  const rel = Model.componentRelations(component, analysis);
  const card = el("div", { class: "service-card" });
  const header = el("div", { class: "service-card-header" }, [
    el("span", { class: "service-name" }, [component.name]),
    evidenceBadge(component.evidence_level),
  ]);
  const body = el("div", { class: "service-card-body" }, [
    el("div", { class: "service-scope-tag" }, ["Logical component within the application — not necessarily a separately deployed service"]),
    el("div", { class: "service-description" }, [component.description || ""]),
  ]);

  if (component.responsibilities?.length) {
    body.appendChild(el("div", { class: "service-subhead" }, ["Responsibilities"]));
    const ul = el("ul", { class: "responsibility-list" }, component.responsibilities.map((r) => el("li", {}, [r])));
    body.appendChild(ul);
  }

  function chipRow(label, entries, kicker, nameField, descField, view) {
    if (!entries.length) return;
    body.appendChild(el("div", { class: "service-subhead" }, [label]));
    const row = el("div", { class: "chip-row" });
    entries.forEach((e) => {
      const text = nameField === "path" ? `${e.method} ${e.path}` : e[nameField];
      const chip = el("span", { class: "chip" }, [text || "Unnamed"]);
      chip.addEventListener("click", () => {
        if (view) navigateTo(view);
        inspectClaim(kicker, e, nameField, descField);
      });
      row.appendChild(chip);
    });
    body.appendChild(row);
  }

  chipRow("APIs Involved", rel.apis, "API", "path", "description", "apis");
  chipRow("Databases Used", rel.databases, "DATABASE", "name", "description", null);
  chipRow("External Systems Used", rel.externalServices, "EXTERNAL SERVICE", "name", "description", "external");

  body.appendChild(el("div", { class: "service-subhead" }, ["Failure Behavior"]));
  if (rel.reliabilityFindings.length) {
    const row = el("div", { class: "chip-row" });
    rel.reliabilityFindings.forEach((f) => {
      const chip = el("span", { class: "chip" }, [f.title]);
      chip.addEventListener("click", () => inspectClaim("RELIABILITY", f, "title", "description"));
      row.appendChild(chip);
    });
    body.appendChild(row);
  } else {
    body.appendChild(el("div", { class: "empty-note" }, ["Not identified in this analysis."]));
  }

  body.appendChild(el("div", { class: "service-subhead" }, ["Source"]));
  body.appendChild(evidenceList(component.evidence));
  const r = reasoningToggle(component.reasoning);
  if (r) body.appendChild(r);

  card.appendChild(header);
  card.appendChild(body);
  return card;
}

function renderServices(analysis) {
  const wrap = document.getElementById("services-list");
  const items = analysis.components || [];
  function draw(filterText) {
    wrap.innerHTML = "";
    const filtered = filterText
      ? items.filter((c) => (c.name + " " + c.description).toLowerCase().includes(filterText.toLowerCase()))
      : items;
    if (filtered.length === 0) {
      wrap.appendChild(el("div", { class: "empty-note" }, ["No components identified in repository analysis."]));
      return;
    }
    filtered.forEach((c) => wrap.appendChild(serviceCard(c, analysis)));
  }
  draw("");
  document.getElementById("services-filter").addEventListener("input", (ev) => draw(ev.target.value));
}

// ---------------------------------------------------------------------
// APIs
// ---------------------------------------------------------------------

function inspectFlowNode(n) {
  const style = nodeStyle(n.type);
  const body = el("div", {});
  body.appendChild(el("div", { class: "inspector-title" }, [n.label || n.id]));
  body.appendChild(el("p", { class: "inspector-subtitle" }, [style.label]));
  if (n.description) {
    body.appendChild(el("div", { class: "inspector-field-label" }, ["Description"]));
    body.appendChild(el("div", {}, [n.description]));
  }
  if (n.file) {
    body.appendChild(el("div", { class: "inspector-field-label" }, ["Source"]));
    const lines =
      n.line_start != null && n.line_end != null
        ? ` (lines ${n.line_start}${n.line_end !== n.line_start ? "-" + n.line_end : ""})`
        : "";
    body.appendChild(el("div", { class: "evidence-file" }, [n.file + lines]));
  }
  if (n.input) {
    body.appendChild(el("div", { class: "inspector-field-label" }, ["Input"]));
    body.appendChild(el("div", { class: "inspector-io" }, [n.input]));
  }
  if (n.output) {
    body.appendChild(el("div", { class: "inspector-field-label" }, ["Output"]));
    body.appendChild(el("div", { class: "inspector-io" }, [n.output]));
  }
  openInspector(style.label.toUpperCase(), body);
}

function apiCard(api, analysis) {
  const card = el("div", { class: "api-card" });
  card.appendChild(
    el("div", { class: "api-card-header" }, [
      el("span", { class: "api-method" }, [api.method || "?"]),
      el("span", { class: "api-path" }, [api.path || "unknown path"]),
      evidenceBadge(api.evidence_level),
    ])
  );
  card.appendChild(el("div", { class: "api-description" }, [api.description || ""]));

  const flowNodes = Model.apiFlowNodes(api, analysis);
  if (flowNodes.length) {
    card.appendChild(el("div", { class: "service-subhead" }, ["Flow"]));
    const flowRow = el("div", { class: "api-flow" });
    flowNodes.forEach((n, i) => {
      if (i > 0) flowRow.appendChild(el("span", { class: "api-flow-arrow" }, ["→"]));
      const style = nodeStyle(n.type);
      const step = el("div", { class: "api-flow-step" }, [
        el("div", { class: "api-flow-step-type" }, [style.label]),
        el("div", { class: "api-flow-step-label" }, [n.label || n.id]),
      ]);
      step.addEventListener("click", () => inspectFlowNode(n));
      flowRow.appendChild(step);
    });
    card.appendChild(flowRow);
  }

  card.appendChild(el("div", { class: "service-subhead" }, ["Handler"]));
  card.appendChild(el("div", { class: "evidence-file" }, [api.handler || "unknown"]));

  card.appendChild(el("div", { class: "service-subhead" }, ["Evidence"]));
  card.appendChild(evidenceList(api.evidence));
  const r = reasoningToggle(api.reasoning);
  if (r) card.appendChild(r);
  return card;
}

function renderApis(analysis) {
  const wrap = document.getElementById("apis-list");
  const items = analysis.apis || [];
  function draw(filterText) {
    wrap.innerHTML = "";
    const filtered = filterText
      ? items.filter((a) => (a.path + " " + a.description).toLowerCase().includes(filterText.toLowerCase()))
      : items;
    if (filtered.length === 0) {
      wrap.appendChild(el("div", { class: "empty-note" }, ["No APIs identified in repository analysis."]));
      return;
    }
    filtered.forEach((a) => wrap.appendChild(apiCard(a, analysis)));
  }
  draw("");
  document.getElementById("apis-filter").addEventListener("input", (ev) => draw(ev.target.value));
}

// ---------------------------------------------------------------------
// External systems
// ---------------------------------------------------------------------

function renderExternal(analysis) {
  const wrap = document.getElementById("external-list");
  wrap.innerHTML = "";
  const items = analysis.external_services || [];
  if (items.length === 0) {
    wrap.appendChild(el("div", { class: "empty-note" }, ["No external services identified in repository analysis."]));
    return;
  }
  items.forEach((svc) => {
    const rel = {
      reliabilityFindings: Model.relatedByFile(Model.filesOf(svc), analysis.reliability_findings),
    };
    const card = el("div", { class: "service-card" }, [
      el("div", { class: "service-card-header" }, [
        el("span", { class: "service-name" }, [svc.name]),
        evidenceBadge(svc.evidence_level),
      ]),
    ]);
    const body = el("div", { class: "service-card-body" }, [
      el("div", { class: "service-description" }, [svc.description || ""]),
    ]);
    body.appendChild(el("div", { class: "service-subhead" }, ["Failure Behavior"]));
    if (rel.reliabilityFindings.length) {
      const row = el("div", { class: "chip-row" });
      rel.reliabilityFindings.forEach((f) => {
        const chip = el("span", { class: "chip" }, [f.title]);
        chip.addEventListener("click", () => inspectClaim("RELIABILITY", f, "title", "description"));
        row.appendChild(chip);
      });
      body.appendChild(row);
    } else {
      body.appendChild(
        el("div", { class: "empty-note" }, [
          "Not established from repository evidence. Rate limits, retries, and timeouts are only shown above if described in the source.",
        ])
      );
    }
    body.appendChild(el("div", { class: "service-subhead" }, ["Evidence"]));
    body.appendChild(evidenceList(svc.evidence));
    const r = reasoningToggle(svc.reasoning);
    if (r) body.appendChild(r);
    card.appendChild(body);
    wrap.appendChild(card);
  });
}

// ---------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------

function renderConfiguration(analysis) {
  const wrap = document.getElementById("configuration-list");
  wrap.innerHTML = "";
  const mentions = Model.scanConfigMentions(analysis);
  if (mentions.length === 0) {
    wrap.appendChild(
      el("div", { class: "empty-note" }, [
        "No configuration names were identified in this analysis's evidence text. This analysis does not perform dedicated configuration extraction — this list is limited to configuration-shaped names that happened to be mentioned while explaining other evidence.",
      ])
    );
    return;
  }
  wrap.appendChild(
    el("p", { class: "section-subtitle" }, [
      "Names below were found inside evidence explanations already written for other findings — not from a dedicated configuration scan. Values are never shown.",
    ])
  );
  mentions.forEach((m) => {
    const card = el("div", { class: "config-card" }, [el("div", { class: "config-name" }, [m.name])]);
    m.occurrences.forEach((occ) => {
      card.appendChild(
        el("div", { class: "config-occurrence" }, [
          el("div", { class: "config-occurrence-meta" }, [
            `${occ.sectionLabel} · ${occ.file || "unknown file"}${occ.line_start != null ? ` (lines ${occ.line_start}-${occ.line_end})` : ""}`,
          ]),
          el("div", {}, [occ.explanation || ""]),
        ])
      );
    });
    wrap.appendChild(card);
  });
}

// ---------------------------------------------------------------------
// Findings (security + reliability, grouped by severity)
// ---------------------------------------------------------------------

function findingCard(f, kicker) {
  const sev = (f.severity || "info").toLowerCase();
  const card = el("div", { class: "finding-card", "data-severity": sev, tabindex: "0" }, [
    el("div", { class: "finding-head" }, [
      el("span", { class: "sev-badge", "data-severity": sev }, [sev]),
      evidenceBadge(f.evidence_level),
    ]),
    el("div", { class: "finding-title" }, [f.title || "Untitled finding"]),
    el("div", { class: "finding-description" }, [f.description || ""]),
  ]);
  card.addEventListener("click", () => inspectClaim(kicker, f, "title", "description"));
  card.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" || ev.key === " ") card.click();
  });
  return card;
}

function renderFindingsGrouped(containerId, findings, kicker) {
  const wrap = document.getElementById(containerId);
  wrap.innerHTML = "";
  if (!findings || findings.length === 0) {
    wrap.appendChild(el("div", { class: "empty-note" }, ["No findings identified in repository analysis."]));
    return;
  }
  const order = ["critical", "high", "medium", "low", "info"];
  const groups = new Map(order.map((s) => [s, []]));
  findings.forEach((f) => {
    const sev = (f.severity || "info").toLowerCase();
    if (!groups.has(sev)) groups.set(sev, []);
    groups.get(sev).push(f);
  });
  order.forEach((sev) => {
    const items = groups.get(sev) || [];
    if (items.length === 0) return;
    const group = el("div", { class: "severity-group" }, [
      el("div", { class: "severity-group-head" }, [
        el("span", { class: "sev-badge", "data-severity": sev }, [sev]),
        el("span", { class: "severity-group-count" }, [`${items.length} finding${items.length === 1 ? "" : "s"}`]),
      ]),
    ]);
    const list = el("div", { class: "findings-list" });
    items.forEach((f) => list.appendChild(findingCard(f, kicker)));
    group.appendChild(list);
    wrap.appendChild(group);
  });
}

function renderAuthz(analysis) {
  const wrap = document.getElementById("authz-grid");
  wrap.innerHTML = "";
  [
    ["Authentication", analysis.authentication],
    ["Authorization", analysis.authorization],
  ].forEach(([title, data]) => {
    const card = el("div", { class: "authz-card" }, [el("div", { class: "authz-card-title" }, [title])]);
    if (!data) {
      card.appendChild(el("div", { class: "empty-note" }, ["Not analyzed."]));
    } else {
      card.appendChild(
        claimBlock({
          label: data.summary,
          evidenceLevel: data.evidence_level,
          evidence: data.evidence,
          reasoning: data.reasoning,
        })
      );
      const deploymentUnknown = (analysis.unknowns || []).find((u) =>
        /deployment|network exposure/i.test(u.topic || "")
      );
      if (deploymentUnknown) {
        const note = el("div", { class: "unknown-card" }, [
          el("div", { class: "unknown-topic" }, ["Deployment-level " + title.toLowerCase() + ": UNKNOWN"]),
          el("div", { class: "unknown-reason" }, [
            "This only covers what the application code itself does. " + deploymentUnknown.reason,
          ]),
        ]);
        note.style.marginTop = "10px";
        card.appendChild(note);
      }
    }
    wrap.appendChild(card);
  });
}

// ---------------------------------------------------------------------
// Unknowns
// ---------------------------------------------------------------------

function renderUnknowns(analysis) {
  const wrap = document.getElementById("unknowns-list");
  wrap.innerHTML = "";
  const unknowns = analysis.unknowns;
  if (!unknowns || unknowns.length === 0) {
    wrap.appendChild(el("div", { class: "empty-note" }, ["No unresolved unknowns were recorded for this analysis."]));
    return;
  }
  unknowns.forEach((u) => {
    wrap.appendChild(
      el("div", { class: "unknown-card" }, [
        el("div", { class: "unknown-topic" }, [u.topic || "Unspecified"]),
        el("div", { class: "unknown-reason" }, [u.reason || ""]),
      ])
    );
  });
}

// ---------------------------------------------------------------------
// Files examined
// ---------------------------------------------------------------------

function renderFiles(analysis) {
  const wrap = document.getElementById("files-list");
  wrap.innerHTML = "";
  const files = analysis.files_examined || [];
  if (files.length === 0) {
    wrap.appendChild(el("div", { class: "empty-note" }, ["No file access was recorded for this analysis."]));
    return;
  }
  wrap.appendChild(el("p", { class: "section-subtitle" }, [`${files.length} tool calls recorded.`]));
  files.forEach((f) => {
    wrap.appendChild(
      el("div", { class: "file-row" }, [
        el("span", { class: "file-row-tool" }, [f.tool]),
        el("span", { class: "file-row-target" }, [f.target]),
      ])
    );
  });
}

// ---------------------------------------------------------------------
// Flow graph rendering (shared by System Map and Data Flow)
// ---------------------------------------------------------------------

function layoutGraph(nodes, edges) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const outgoing = new Map(nodes.map((n) => [n.id, []]));
  const incomingCount = new Map(nodes.map((n) => [n.id, 0]));

  edges.forEach((e) => {
    if (!byId.has(e.source) || !byId.has(e.target)) return; // ignore dangling refs defensively
    outgoing.get(e.source).push(e.target);
    incomingCount.set(e.target, (incomingCount.get(e.target) || 0) + 1);
  });

  const rank = new Map();
  let frontier = nodes.filter((n) => (incomingCount.get(n.id) || 0) === 0).map((n) => n.id);
  if (frontier.length === 0 && nodes.length > 0) frontier = [nodes[0].id]; // guard against all-cycle graphs
  frontier.forEach((id) => rank.set(id, 0));

  const remainingIndegree = new Map(incomingCount);
  const queue = [...frontier];
  let guard = 0;
  while (queue.length > 0 && guard < nodes.length * nodes.length + 10) {
    guard += 1;
    const current = queue.shift();
    const r = rank.get(current) || 0;
    (outgoing.get(current) || []).forEach((targetId) => {
      const nextRank = r + 1;
      if (!rank.has(targetId) || rank.get(targetId) < nextRank) rank.set(targetId, nextRank);
      remainingIndegree.set(targetId, (remainingIndegree.get(targetId) || 0) - 1);
      if ((remainingIndegree.get(targetId) || 0) <= 0 && !queue.includes(targetId)) {
        queue.push(targetId);
      }
    });
  }
  nodes.forEach((n) => {
    if (!rank.has(n.id)) rank.set(n.id, 0);
  });

  const byRank = new Map();
  nodes.forEach((n) => {
    const r = rank.get(n.id);
    if (!byRank.has(r)) byRank.set(r, []);
    byRank.get(r).push(n);
  });

  const COL_W = 210;
  const ROW_H = 130;
  const NODE_W = 176;
  const NODE_H = 56;
  const MARGIN = 40;

  const maxCols = Math.max(1, ...[...byRank.values()].map((list) => list.length));
  const canvasW = MARGIN * 2 + maxCols * COL_W;

  const positions = new Map();
  [...byRank.keys()].sort((a, b) => a - b).forEach((r) => {
    const list = byRank.get(r);
    const rowWidth = list.length * COL_W;
    const startX = (canvasW - rowWidth) / 2;
    list.forEach((n, i) => {
      positions.set(n.id, {
        x: startX + i * COL_W + (COL_W - NODE_W) / 2,
        y: MARGIN + r * ROW_H,
      });
    });
  });

  const maxRank = Math.max(0, ...[...byRank.keys()]);
  const canvasH = MARGIN * 2 + maxRank * ROW_H + NODE_H;

  return { positions, canvasW, canvasH, NODE_W, NODE_H };
}

function truncate(text, max) {
  if (!text) return "";
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

// markerIdPrefix keeps two independent graphs (System Map / Data Flow) from
// colliding on the same <marker id="arrowhead"> when both exist in the DOM.
// Returns {nodesById, nodeGroups, setActive} — setActive(nodeId|null)
// highlights a node and its directly-connected edges/neighbors and dims
// everything else, reused for both hover and external (journey-step) clicks.
function drawFlowGraph({ svg, emptyEl, legendEl, nodes, edges, markerIdPrefix, onNodeClick, onEdgeClick }) {
  svg.innerHTML = "";
  legendEl.innerHTML = "";

  if (nodes.length === 0) {
    emptyEl.hidden = false;
    svg.setAttribute("width", 0);
    svg.setAttribute("height", 0);
    return { nodesById: new Map(), nodeGroups: new Map(), setActive: () => {} };
  }
  emptyEl.hidden = true;

  const { positions, canvasW, canvasH, NODE_W, NODE_H } = layoutGraph(nodes, edges);
  svg.setAttribute("width", canvasW);
  svg.setAttribute("height", canvasH);
  svg.setAttribute("viewBox", `0 0 ${canvasW} ${canvasH}`);

  const presentTypes = [...new Set(nodes.map((n) => n.type))];
  presentTypes.forEach((t) => {
    const style = nodeStyle(t);
    legendEl.appendChild(
      el("span", { class: "legend-item" }, [
        el("span", { class: "legend-swatch", style: `background:${style.fill};border-color:${style.stroke}` }),
        style.label,
      ])
    );
  });

  const markerId = `${markerIdPrefix}-arrowhead`;
  const defs = svgEl("defs", {});
  const marker = svgEl("marker", {
    id: markerId,
    viewBox: "0 0 10 10",
    refX: "8",
    refY: "5",
    markerWidth: "7",
    markerHeight: "7",
    orient: "auto-start-reverse",
  });
  marker.appendChild(svgEl("path", { d: "M 0 0 L 10 5 L 0 10 z", fill: "#94a3b8" }));
  defs.appendChild(marker);
  svg.appendChild(defs);

  // Adjacency for hover highlighting, built while creating edge elements.
  const neighborsOf = new Map(nodes.map((n) => [n.id, new Set()]));
  const edgeGroupsOf = new Map(nodes.map((n) => [n.id, new Set()]));

  const edgeLayer = svgEl("g", {});
  edges.forEach((e) => {
    const from = positions.get(e.source);
    const to = positions.get(e.target);
    if (!from || !to) return;
    const x1 = from.x + NODE_W / 2;
    const y1 = from.y + NODE_H;
    const x2 = to.x + NODE_W / 2;
    const y2 = to.y;
    const midY = (y1 + y2) / 2;
    const d = `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;

    const level = e.evidence_level || "UNKNOWN";
    const group = svgEl("g", { class: `flow-edge-group flow-edge-${level}`, tabindex: "0" });
    group.appendChild(svgEl("path", { class: "flow-edge-hit", d }));
    group.appendChild(svgEl("path", { class: "flow-edge-path", d, "marker-end": `url(#${markerId})` }));
    if (e.relationship) {
      const label = svgEl("text", { class: "flow-edge-label", x: (x1 + x2) / 2 + 6, y: midY });
      label.textContent = e.relationship;
      group.appendChild(label);
    }
    group.addEventListener("click", () => onEdgeClick(e));
    group.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") onEdgeClick(e);
    });
    edgeLayer.appendChild(group);

    neighborsOf.get(e.source)?.add(e.target);
    neighborsOf.get(e.target)?.add(e.source);
    edgeGroupsOf.get(e.source)?.add(group);
    edgeGroupsOf.get(e.target)?.add(group);
  });
  svg.appendChild(edgeLayer);

  const nodeGroups = new Map();
  const nodeLayer = svgEl("g", {});
  nodes.forEach((n) => {
    const pos = positions.get(n.id);
    if (!pos) return;
    const style = nodeStyle(n.type);
    const group = svgEl("g", { class: "flow-node", transform: `translate(${pos.x}, ${pos.y})`, tabindex: "0" });
    group.appendChild(svgEl("rect", { width: NODE_W, height: NODE_H, rx: 5, fill: style.fill, stroke: style.stroke }));
    const typeLabel = svgEl("text", { class: "node-type-label", x: 10, y: 17 });
    typeLabel.textContent = style.label;
    group.appendChild(typeLabel);
    const nameLabel = svgEl("text", { x: 10, y: 36, "font-weight": "600" });
    nameLabel.textContent = truncate(n.label || n.id, 24);
    group.appendChild(nameLabel);
    const title = svgEl("title", {});
    title.textContent = n.label || n.id;
    group.appendChild(title);
    group.addEventListener("click", () => onNodeClick(n));
    group.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") onNodeClick(n);
    });
    group.addEventListener("mouseenter", () => setActive(n.id));
    group.addEventListener("mouseleave", () => setActive(null));
    nodeLayer.appendChild(group);
    nodeGroups.set(n.id, group);
  });
  svg.appendChild(nodeLayer);

  function setActive(nodeId) {
    if (!nodeId) {
      nodeGroups.forEach((g) => g.classList.remove("is-dimmed", "is-active"));
      edgeLayer.querySelectorAll(".flow-edge-group").forEach((g) => g.classList.remove("is-dimmed", "is-active"));
      return;
    }
    const neighbors = neighborsOf.get(nodeId) || new Set();
    const activeEdges = edgeGroupsOf.get(nodeId) || new Set();
    nodeGroups.forEach((g, id) => {
      const active = id === nodeId || neighbors.has(id);
      g.classList.toggle("is-dimmed", !active);
      g.classList.toggle("is-active", id === nodeId);
    });
    edgeLayer.querySelectorAll(".flow-edge-group").forEach((g) => {
      const active = activeEdges.has(g);
      g.classList.toggle("is-dimmed", !active);
      g.classList.toggle("is-active", active);
    });
  }

  return { nodesById: new Map(nodes.map((n) => [n.id, n])), nodeGroups, setActive };
}

function inspectEdge(e, nodesLookup) {
  const sourceLabel = nodesLookup.get(e.source)?.label || e.source;
  const targetLabel = nodesLookup.get(e.target)?.label || e.target;
  const body = el("div", {});
  body.appendChild(el("div", { class: "inspector-title" }, [e.relationship || "Relationship"]));
  body.appendChild(el("p", { class: "inspector-subtitle" }, [`${sourceLabel} → ${targetLabel}`]));
  body.appendChild(el("div", { class: "inspector-field-label" }, ["Evidence Level"]));
  body.appendChild(evidenceBadge(e.evidence_level));
  body.appendChild(el("div", { class: "inspector-field-label" }, ["Evidence"]));
  body.appendChild(evidenceList(e.evidence));
  if (e.reasoning) {
    body.appendChild(el("div", { class: "inspector-field-label" }, ["Reasoning"]));
    body.appendChild(el("div", { class: "inspector-io" }, [e.reasoning]));
  }
  openInspector("RELATIONSHIP", body);
}

function renderSystemMap(analysis) {
  const flow = analysis.flow_graph || {};
  const nodes = flow.nodes || [];
  const edges = flow.edges || [];
  const graph = drawFlowGraph({
    svg: document.getElementById("map-svg"),
    emptyEl: document.getElementById("map-empty"),
    legendEl: document.getElementById("map-legend"),
    nodes,
    edges,
    markerIdPrefix: "map",
    onNodeClick: inspectFlowNode,
    onEdgeClick: (e) => inspectEdge(e, graph.nodesById),
  });
}

function renderDataFlow(analysis) {
  const flow = analysis.flow_graph || {};
  const systemTypes = new Set(["service", "database", "external_service", "repository"]);
  const allNodes = (flow.nodes || []).filter((n) => systemTypes.has(n.type));
  const nodeIds = new Set(allNodes.map((n) => n.id));
  const allEdges = (flow.edges || []).filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target));

  const graph = drawFlowGraph({
    svg: document.getElementById("dataflow-svg"),
    emptyEl: document.getElementById("dataflow-empty"),
    legendEl: document.getElementById("dataflow-legend"),
    nodes: allNodes,
    edges: allEdges,
    markerIdPrefix: "dataflow",
    onNodeClick: inspectFlowNode,
    onEdgeClick: (e) => inspectEdge(e, graph.nodesById),
  });

  renderJourney(
    document.getElementById("dataflow-journey-panel"),
    null,
    analysis,
    graph,
    (n) => n.id
  );
}

// ---------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------

function setStatus(state, text) {
  const badge = document.getElementById("status-badge");
  badge.textContent = text;
  badge.className = "status-badge" + (state ? ` status-badge--${state}` : "");
}

function renderAll(analysis) {
  // Every render function clears its own container first, so a full
  // re-render on repository switch can never leave a previous repository's
  // content behind. Close the inspector too — a claim/evidence drawer left
  // open across a switch would otherwise show the old repository's data.
  inspector.hidden = true;

  currentAnalysis = analysis;
  heroGraphHandle = null;

  if (analysis._repository_path) {
    document.getElementById("repo-path").textContent = analysis._repository_path;
  } else {
    document.getElementById("repo-path").textContent = "";
  }
  if (analysis._generated_at) {
    document.getElementById("analysis-timestamp").textContent =
      "Analyzed " + new Date(analysis._generated_at).toLocaleString();
  } else {
    document.getElementById("analysis-timestamp").textContent = "";
  }
  setStatus("ok", "Analysis complete");

  renderSystemSummary(analysis);
  renderHeroArchitecture(analysis);
  renderJourney(document.getElementById("journey-panel"), document.getElementById("journey-subtitle"), analysis);
  renderPostureCompact(analysis);
  renderSummaryCards(analysis);
  renderTechLandscape(analysis);

  renderServices(analysis);
  renderApis(analysis);
  renderExternal(analysis);
  renderConfiguration(analysis);

  renderFindingsGrouped("security-findings-grouped", analysis.security_findings, "SECURITY FINDING");
  renderFindingsGrouped("reliability-findings-grouped", analysis.reliability_findings, "RELIABILITY FINDING");
  renderAuthz(analysis);
  renderUnknowns(analysis);
  renderFiles(analysis);

  renderSystemMap(analysis);
  renderDataFlow(analysis);

  navigateTo("overview");
}

// ---------------------------------------------------------------------
// Repository lifecycle: list, switch, add. Each repository's analysis is
// fetched fresh from its own scoped endpoint — nothing here accumulates
// "global" entity state across repositories, so switching can't leak one
// repository's data into another's view.
// ---------------------------------------------------------------------

let repositories = [];
let selectedRepoId = null;
let repoPollHandle = null;

const NON_TERMINAL_STATUSES = new Set(["pending", "validating", "fetching", "analyzing"]);
const ERROR_LIKE_STATUSES = new Set(["failed", "stopped"]);
function isErrorLike(status) {
  return ERROR_LIKE_STATUSES.has(status);
}

function statusDotClass(status) {
  if (status === "failed") return "repo-item-dot--failed";
  if (status === "stopped") return "repo-item-dot--stopped";
  if (NON_TERMINAL_STATUSES.has(status)) return "repo-item-dot--busy";
  return "";
}

function renderRepoList() {
  const wrap = document.getElementById("repo-list");
  wrap.innerHTML = "";
  repositories.forEach((r) => {
    const item = el(
      "div",
      { class: "repo-item" + (r.id === selectedRepoId ? " is-selected" : ""), tabindex: "0", role: "button" },
      [
        el("span", { class: "repo-item-dot " + statusDotClass(r.status) }),
        el("div", { class: "repo-item-text" }, [
          el("div", { class: "repo-item-name" }, [r.name]),
          el("div", { class: "repo-item-meta" }, [
            r.source_type === "github" ? "GitHub · " + r.status : r.status,
          ]),
        ]),
      ]
    );

    const actions = el("div", { class: "repo-item-actions" });
    if (NON_TERMINAL_STATUSES.has(r.status)) {
      const stopBtn = el("button", { class: "repo-item-action", title: "Stop analysis", "aria-label": "Stop analysis" }, ["■"]);
      stopBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        stopRepositoryAnalysis(r.id);
      });
      actions.appendChild(stopBtn);
    }
    if (r.source_type !== "local") {
      const removeBtn = el("button", { class: "repo-item-action repo-item-action--danger", title: "Remove repository", "aria-label": "Remove repository" }, ["✕"]);
      removeBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openRemoveConfirm(r);
      });
      actions.appendChild(removeBtn);
    }
    item.appendChild(actions);

    item.addEventListener("click", () => selectRepository(r.id));
    item.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") selectRepository(r.id);
    });
    wrap.appendChild(item);
  });
}

async function stopRepositoryAnalysis(repoId) {
  try {
    await fetch(`/api/repositories/${repoId}/stop`, { method: "POST" });
  } catch (err) {
    console.error("Failed to stop analysis:", err);
  }
  await refreshRepoList();
  if (selectedRepoId === repoId) {
    await pollRepositoryProgress(repoId);
  }
}

async function refreshRepoList() {
  const res = await fetch("/api/repositories");
  repositories = await res.json();
  renderRepoList();
  const anyBusy = repositories.some((r) => NON_TERMINAL_STATUSES.has(r.status));
  if (anyBusy && !repoPollHandle) {
    repoPollHandle = setInterval(refreshRepoList, 3000);
  } else if (!anyBusy && repoPollHandle) {
    clearInterval(repoPollHandle);
    repoPollHandle = null;
  }
  return repositories;
}

let repoDetailPollHandle = null;
let loadedAnalysisTimestamp = null;

const STAGE_LABELS = {
  validating: "Validating…",
  fetching: "Fetching repository…",
  quick_scan: "Running a quick first pass…",
  deep_scan: "Running the full analysis in the background…",
};

function renderAnalysisBanner(repo, analysis) {
  const banner = document.getElementById("analysis-banner");
  banner.innerHTML = "";
  banner.className = "analysis-banner";

  if (isErrorLike(repo.status)) {
    const verb = repo.status === "stopped" ? "stopped" : "failed";
    banner.classList.add("analysis-banner--failed");
    banner.appendChild(
      el("span", {}, [
        analysis && analysis._partial
          ? `Full analysis ${verb} after this quick preview completed: ${repo.error || "unknown reason"}`
          : `Analysis ${verb}: ${repo.error || "unknown reason"}`,
      ])
    );
    banner.hidden = false;
    return;
  }

  if (analysis && analysis._partial) {
    banner.classList.add("analysis-banner--progress");
    banner.appendChild(el("span", { class: "analysis-banner-dot" }));
    banner.appendChild(
      el("span", {}, [
        `Showing a quick preliminary scan — ${STAGE_LABELS[repo.stage] || "full analysis is still running"} It'll update here automatically when ready.`,
      ])
    );
    banner.hidden = false;
    return;
  }

  banner.hidden = true;
}

async function selectRepository(repoId) {
  const repo = repositories.find((r) => r.id === repoId);
  if (!repo) return;
  selectedRepoId = repoId;
  localStorage.setItem("repoInvestigator.selectedRepoId", repoId);
  renderRepoList();
  document.getElementById("repo-name").textContent = repo.name;

  if (repoDetailPollHandle) {
    clearInterval(repoDetailPollHandle);
    repoDetailPollHandle = null;
  }
  loadedAnalysisTimestamp = null;

  await loadAndRenderCurrent(repo);

  if (NON_TERMINAL_STATUSES.has(repo.status)) {
    repoDetailPollHandle = setInterval(() => pollRepositoryProgress(repoId), 5000);
  }
}

async function loadAndRenderCurrent(repo) {
  let analysis = null;
  try {
    const res = await fetch(`/api/repositories/${repo.id}/analysis`);
    if (res.ok) analysis = await res.json();
  } catch (err) {
    console.error("Failed to load repository analysis:", err);
  }

  if (analysis) {
    loadedAnalysisTimestamp = analysis._generated_at || null;
    setStatus(isErrorLike(repo.status) ? "error" : "ok", statusLabelFor(repo));
    renderAll(analysis);
    renderAnalysisBanner(repo, analysis);
  } else {
    setStatus(isErrorLike(repo.status) ? "error" : null, statusLabelFor(repo));
    document.getElementById("system-summary").innerHTML = "";
    document.getElementById("system-summary").appendChild(
      el("div", { class: "empty-note" }, [
        isErrorLike(repo.status)
          ? `Analysis ${repo.status === "stopped" ? "stopped" : "failed"}: ${repo.error || "unknown reason"}`
          : `Analysis in progress (${repo.stage || repo.status})…`,
      ])
    );
    renderAnalysisBanner(repo, null);
  }
}

async function pollRepositoryProgress(repoId) {
  if (selectedRepoId !== repoId) {
    clearInterval(repoDetailPollHandle);
    repoDetailPollHandle = null;
    return;
  }
  const res = await fetch(`/api/repositories/${repoId}`);
  const freshRepo = await res.json();
  const idx = repositories.findIndex((r) => r.id === repoId);
  if (idx !== -1) repositories[idx] = freshRepo;
  renderRepoList();

  const stillGoing = NON_TERMINAL_STATUSES.has(freshRepo.status);
  if (!stillGoing) {
    clearInterval(repoDetailPollHandle);
    repoDetailPollHandle = null;
  }

  try {
    const aRes = await fetch(`/api/repositories/${repoId}/analysis`);
    if (aRes.ok) {
      const analysis = await aRes.json();
      if (analysis._generated_at !== loadedAnalysisTimestamp) {
        // A newer analysis landed (quick scan finished, or quick scan was
        // just replaced by the full pass) — swap it in without waiting for
        // the user to do anything.
        loadedAnalysisTimestamp = analysis._generated_at || null;
        setStatus(isErrorLike(freshRepo.status) ? "error" : "ok", statusLabelFor(freshRepo));
        renderAll(analysis);
        renderAnalysisBanner(freshRepo, analysis);
        return;
      }
    }
  } catch (err) {
    console.error("Failed to poll repository analysis:", err);
  }

  // No new analysis content yet — still update status text/banner so a
  // failure (with no partial ever having completed) reaches the user.
  renderAnalysisBanner(freshRepo, loadedAnalysisTimestamp ? { _partial: true } : null);
  if (!loadedAnalysisTimestamp) {
    setStatus(isErrorLike(freshRepo.status) ? "error" : null, statusLabelFor(freshRepo));
    if (isErrorLike(freshRepo.status)) {
      document.getElementById("system-summary").innerHTML = "";
      document.getElementById("system-summary").appendChild(
        el("div", { class: "empty-note" }, [
          `Analysis ${freshRepo.status === "stopped" ? "stopped" : "failed"}: ${freshRepo.error || "unknown reason"}`,
        ])
      );
    }
  }
}

function statusLabelFor(repo) {
  const labels = {
    pending: "Queued…",
    validating: "Validating…",
    fetching: "Fetching repository…",
    analyzing: STAGE_LABELS[repo.stage] || "Analyzing…",
    failed: "Analysis failed",
    stopped: "Analysis stopped",
  };
  return labels[repo.status] || repo.status;
}

// ---------------------------------------------------------------------
// Remove Repository confirmation
// ---------------------------------------------------------------------

const removeRepoOverlay = document.getElementById("remove-repo-overlay");
const removeRepoMessage = document.getElementById("remove-repo-message");
let removeRepoTarget = null;

function openRemoveConfirm(repo) {
  removeRepoTarget = repo;
  removeRepoMessage.textContent = `Remove the analysis for "${repo.name}"? This deletes its cloned source and analysis data and cannot be undone.`;
  removeRepoOverlay.hidden = false;
}

document.getElementById("remove-repo-close").addEventListener("click", () => {
  removeRepoOverlay.hidden = true;
});
document.getElementById("remove-repo-cancel").addEventListener("click", () => {
  removeRepoOverlay.hidden = true;
});
removeRepoOverlay.addEventListener("click", (ev) => {
  if (ev.target === removeRepoOverlay) removeRepoOverlay.hidden = true;
});

document.getElementById("remove-repo-confirm").addEventListener("click", async () => {
  if (!removeRepoTarget) return;
  const repoId = removeRepoTarget.id;
  const wasSelected = selectedRepoId === repoId;
  removeRepoOverlay.hidden = true;
  try {
    const res = await fetch(`/api/repositories/${repoId}`, { method: "DELETE" });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      console.error("Failed to remove repository:", data.detail || res.status);
      return;
    }
  } catch (err) {
    console.error("Failed to remove repository:", err);
    return;
  }
  removeRepoTarget = null;
  await refreshRepoList();
  if (wasSelected) {
    if (repoDetailPollHandle) {
      clearInterval(repoDetailPollHandle);
      repoDetailPollHandle = null;
    }
    if (repositories.length > 0) {
      await selectRepository(repositories[0].id);
    } else {
      selectedRepoId = null;
      setStatus("error", "No repositories available");
    }
  }
});

// ---------------------------------------------------------------------
// Add Repository modal
// ---------------------------------------------------------------------

const addRepoOverlay = document.getElementById("add-repo-overlay");
const addRepoUrlInput = document.getElementById("add-repo-url");
const addRepoError = document.getElementById("add-repo-error");
const addRepoProgress = document.getElementById("add-repo-progress");

document.getElementById("repo-add-btn").addEventListener("click", () => {
  addRepoUrlInput.value = "";
  addRepoError.hidden = true;
  addRepoProgress.hidden = true;
  addRepoProgress.innerHTML = "";
  addRepoOverlay.hidden = false;
  addRepoUrlInput.focus();
});
document.getElementById("add-repo-close").addEventListener("click", () => {
  addRepoOverlay.hidden = true;
});
addRepoOverlay.addEventListener("click", (ev) => {
  if (ev.target === addRepoOverlay) addRepoOverlay.hidden = true;
});

const ADD_REPO_STAGES = ["validating", "fetching", "analyzing", "complete"];

function renderAddRepoProgress(repo) {
  addRepoProgress.hidden = false;
  addRepoProgress.innerHTML = "";
  if (isErrorLike(repo.status)) {
    addRepoError.hidden = false;
    addRepoError.textContent = repo.error || "Analysis failed.";
    return;
  }
  const currentIndex = ADD_REPO_STAGES.indexOf(repo.stage);
  ADD_REPO_STAGES.forEach((stage, i) => {
    const done = currentIndex > i || repo.status === "complete";
    const current = i === currentIndex && repo.status !== "complete";
    const icon = done ? "✓" : current ? "●" : "○";
    addRepoProgress.appendChild(
      el("div", { class: "add-repo-stage" + (done ? " is-done" : current ? " is-current" : "") }, [
        el("span", { class: "add-repo-stage-icon" }, [icon]),
        el("span", {}, [stage.charAt(0).toUpperCase() + stage.slice(1)]),
      ])
    );
  });
}

document.getElementById("add-repo-submit").addEventListener("click", async () => {
  const url = addRepoUrlInput.value.trim();
  addRepoError.hidden = true;
  if (!url) {
    addRepoError.hidden = false;
    addRepoError.textContent = "Enter a repository URL.";
    return;
  }
  let data;
  try {
    const res = await fetch("/api/repositories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
    data = await res.json();
    if (!res.ok) {
      addRepoError.hidden = false;
      addRepoError.textContent = data.detail || "Could not add this repository.";
      return;
    }
  } catch (err) {
    addRepoError.hidden = false;
    addRepoError.textContent = "Request failed: " + err.message;
    return;
  }

  const repoId = data.repository.id;
  await refreshRepoList();

  if (data.already_exists && data.repository.status === "complete") {
    addRepoOverlay.hidden = true;
    await selectRepository(repoId);
    return;
  }

  renderAddRepoProgress(data.repository);
  const poll = setInterval(async () => {
    const res = await fetch(`/api/repositories/${repoId}`);
    const repo = await res.json();
    renderAddRepoProgress(repo);
    if (repo.status === "complete" || isErrorLike(repo.status)) {
      clearInterval(poll);
      await refreshRepoList();
      if (repo.status === "complete") {
        addRepoOverlay.hidden = true;
        await selectRepository(repoId);
      }
    }
  }, 2500);
});

// ---------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------

async function bootstrap() {
  setStatus(null, "Loading…");
  await refreshRepoList();
  if (repositories.length === 0) {
    setStatus("error", "No repositories available");
    return;
  }
  const remembered = localStorage.getItem("repoInvestigator.selectedRepoId");
  const initial = repositories.find((r) => r.id === remembered) || repositories[0];
  await selectRepository(initial.id);
}

bootstrap();
