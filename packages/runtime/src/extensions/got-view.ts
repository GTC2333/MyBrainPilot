/**
 * Principal GoT context extension.
 *
 * It injects one compact, deterministic view of TraceGraphV2 before every LLM
 * call. The rewrite is applied to Pi's copied context only: no tagged view is
 * appended to history/events, so it cannot accumulate or be persisted.
 */
import type {
  TraceDependency,
  TraceGraphV2,
  TraceNodeV2,
} from "@brainpilot/protocol";

export const DEFAULT_GOT_VIEW_MAX_TOKENS = 800;
export const GOT_VIEW_OPEN = "<got_view";
export const GOT_VIEW_CLOSE = "</got_view>";

export interface GotViewRender {
  text: string;
  revision: number;
  estimatedTokens: number;
  omitted: {
    nodes: number;
    dependencies: number;
    semanticLinks: number;
    episodes: number;
    artifacts: number;
  };
}

export function estimateGotViewTokens(text: string): number {
  return Math.ceil(text.length / 3.5);
}

/** Environment resolution is exported so deployments and tests share policy. */
export function resolveGotViewMaxTokens(
  configured?: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const candidate = configured ?? Number(env.BP_GOT_VIEW_MAX_TOKENS);
  if (!Number.isFinite(candidate) || candidate <= 0) return DEFAULT_GOT_VIEW_MAX_TOKENS;
  // Keep enough room for a syntactically valid empty tag, while honoring small
  // explicit budgets with progressively more compact deterministic fallbacks.
  return Math.max(16, Math.min(8_000, Math.trunc(candidate)));
}

export function principalGotViewEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BP_GOT_PRINCIPAL_VIEW !== "0";
}

/** Backwards-compatible public spelling used by SessionManager configuration. */
export const isPrincipalGotViewEnabled = principalGotViewEnabled;

function byId<T extends { id: string }>(a: T, b: T): number {
  return a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
}

function nodeLabel(node: TraceNodeV2): string {
  return `${node.title} (${node.id}; ${node.status}; confidence=${node.confidence ?? "unassessed"})`;
}

function dependencyLabel(edge: TraceDependency, nodes: Map<string, TraceNodeV2>): string {
  const from = nodes.get(edge.prerequisiteId);
  const to = nodes.get(edge.dependentId);
  return `${from?.title ?? edge.prerequisiteId} → ${to?.title ?? edge.dependentId} [${edge.confidence}; ${edge.origin}]${edge.reason ? `: ${edge.reason}` : ""}`;
}

interface Candidate {
  section: string;
  line: string;
  nodes?: string[];
  dependencies?: string[];
  semanticLinks?: string[];
  episodes?: string[];
  artifacts?: string[];
}

interface Included {
  nodes: Set<string>;
  dependencies: Set<string>;
  semanticLinks: Set<string>;
  episodes: Set<string>;
  artifacts: Set<string>;
}

function emptyIncluded(): Included {
  return { nodes: new Set(), dependencies: new Set(), semanticLinks: new Set(), episodes: new Set(), artifacts: new Set() };
}

function addCandidate(included: Included, candidate: Candidate): void {
  for (const id of candidate.nodes ?? []) included.nodes.add(id);
  for (const id of candidate.dependencies ?? []) included.dependencies.add(id);
  for (const id of candidate.semanticLinks ?? []) included.semanticLinks.add(id);
  for (const id of candidate.episodes ?? []) included.episodes.add(id);
  for (const id of candidate.artifacts ?? []) included.artifacts.add(id);
}

function cloneIncluded(included: Included): Included {
  return {
    nodes: new Set(included.nodes),
    dependencies: new Set(included.dependencies),
    semanticLinks: new Set(included.semanticLinks),
    episodes: new Set(included.episodes),
    artifacts: new Set(included.artifacts),
  };
}

function topologicalOfficialSpine(
  nodes: TraceNodeV2[],
  dependencies: TraceDependency[],
): Array<{ node: TraceNodeV2; incoming: TraceDependency[] }> {
  const active = dependencies.filter((edge) => edge.state === "active").sort(byId);
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const indegree = new Map(nodes.map((node) => [node.id, 0]));
  const outgoing = new Map<string, TraceDependency[]>();
  const incoming = new Map<string, TraceDependency[]>();
  for (const edge of active) {
    if (!nodeMap.has(edge.prerequisiteId) || !nodeMap.has(edge.dependentId)) continue;
    indegree.set(edge.dependentId, (indegree.get(edge.dependentId) ?? 0) + 1);
    outgoing.set(edge.prerequisiteId, [...(outgoing.get(edge.prerequisiteId) ?? []), edge]);
    incoming.set(edge.dependentId, [...(incoming.get(edge.dependentId) ?? []), edge]);
  }
  const available = nodes.filter((node) => (indegree.get(node.id) ?? 0) === 0).sort(byId);
  const output: Array<{ node: TraceNodeV2; incoming: TraceDependency[] }> = [];
  while (available.length > 0) {
    const node = available.shift()!;
    output.push({ node, incoming: (incoming.get(node.id) ?? []).sort(byId) });
    for (const edge of (outgoing.get(node.id) ?? []).sort(byId)) {
      const degree = (indegree.get(edge.dependentId) ?? 1) - 1;
      indegree.set(edge.dependentId, degree);
      if (degree === 0 && nodeMap.has(edge.dependentId)) {
        available.push(nodeMap.get(edge.dependentId)!);
        available.sort(byId);
      }
    }
  }
  // Invariant enforcement rejects cycles, but this deterministic fallback keeps
  // a view usable if a malformed external V2 file slips through.
  for (const node of nodes.slice().sort(byId)) {
    if (!output.some((item) => item.node.id === node.id)) output.push({ node, incoming: (incoming.get(node.id) ?? []).sort(byId) });
  }
  return output;
}

function compose(
  graph: TraceGraphV2,
  selected: Candidate[],
  included: Included,
): GotViewRender {
  const grouped = new Map<string, string[]>();
  for (const candidate of selected) grouped.set(candidate.section, [...(grouped.get(candidate.section) ?? []), candidate.line]);
  const omitted = {
    nodes: Math.max(0, graph.nodes.length - included.nodes.size),
    dependencies: Math.max(0, graph.dependencies.length - included.dependencies.size),
    semanticLinks: Math.max(0, graph.semanticLinks.length - included.semanticLinks.size),
    episodes: Math.max(0, graph.episodes.length - included.episodes.size),
    artifacts: Math.max(0, graph.artifacts.length - included.artifacts.size),
  };
  const sections = [
    "Episode overview",
    "Official spine",
    "Frontier / blockers",
    "Failures / superseded nodes",
    "Unresolved proposed dependencies",
    "Recent artifacts",
  ];
  const lines = [
    `<got_view revision="${graph.revision}">`,
    "Edge legend: active=official prerequisite→dependent; proposed=candidate; semantic=non-dependency context.",
  ];
  for (const section of sections) {
    lines.push(`${section}:`);
    const entries = grouped.get(section) ?? [];
    if (entries.length === 0) lines.push("- none");
    else lines.push(...entries.map((entry) => `- ${entry}`));
  }
  lines.push(`Omitted: nodes=${omitted.nodes}, dependencies=${omitted.dependencies}, semanticLinks=${omitted.semanticLinks}, episodes=${omitted.episodes}, artifacts=${omitted.artifacts}.`);
  lines.push(GOT_VIEW_CLOSE);
  const text = lines.join("\n");
  return { text, revision: graph.revision, estimatedTokens: estimateGotViewTokens(text), omitted };
}

/**
 * Stable, no-clock projection for Principal prompts. All ordering uses IDs or
 * persisted graph values; it never reads wall time, random values, or live
 * agent status. The status extension is intentionally separate and volatile.
 */
export function renderPrincipalGotView(graph: TraceGraphV2, maxTokens = DEFAULT_GOT_VIEW_MAX_TOKENS): GotViewRender {
  const rootNodeId = graph.meta.rootNodeId;
  const activeIds = new Set(graph.nodes.filter((node) => !node.revoked && node.id !== rootNodeId).map((node) => node.id));
  graph = {
    ...graph,
    nodes: graph.nodes.filter((node) => activeIds.has(node.id)),
    dependencies: graph.dependencies.filter((edge) => activeIds.has(edge.prerequisiteId) && activeIds.has(edge.dependentId)),
    semanticLinks: [],
    artifacts: graph.artifacts.filter((artifact) => !artifact.producerNodeId || activeIds.has(artifact.producerNodeId)),
  };
  const nodes = graph.nodes.slice().sort(byId);
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const candidates: Candidate[] = [];
  const episodeMembers = new Map<string, TraceNodeV2[]>();
  for (const node of nodes) {
    if (node.primaryEpisodeId) episodeMembers.set(node.primaryEpisodeId, [...(episodeMembers.get(node.primaryEpisodeId) ?? []), node]);
  }
  for (const episode of graph.episodes.slice().sort(byId)) {
    const members = (episodeMembers.get(episode.id) ?? []).slice().sort(byId);
    candidates.push({
      section: "Episode overview",
      line: `${episode.title} (${members.length} primary node${members.length === 1 ? "" : "s"})`,
      episodes: [episode.id],
      nodes: members.map((node) => node.id),
    });
  }

  for (const { node, incoming } of topologicalOfficialSpine(nodes, graph.dependencies)) {
    const inbound = incoming.length ? ` ← ${incoming.map((edge) => nodeMap.get(edge.prerequisiteId)?.title ?? edge.prerequisiteId).join(", ")}` : "";
    candidates.push({
      section: "Official spine",
      line: `${nodeLabel(node)}${inbound}`,
      nodes: [node.id, ...incoming.map((edge) => edge.prerequisiteId)],
      dependencies: incoming.map((edge) => edge.id),
    });
  }

  const active = graph.dependencies.filter((edge) => edge.state === "active");
  const blockers = new Map<string, TraceDependency[]>();
  for (const edge of active) {
    const prerequisite = nodeMap.get(edge.prerequisiteId);
    const dependent = nodeMap.get(edge.dependentId);
    if (prerequisite && dependent && prerequisite.status !== "completed") {
      blockers.set(dependent.id, [...(blockers.get(dependent.id) ?? []), edge]);
    }
  }
  for (const node of nodes.filter((node) => node.status === "pending" || node.status === "running" || blockers.has(node.id))) {
    const edges = (blockers.get(node.id) ?? []).sort(byId);
    const blockedBy = edges.length ? ` blocked by ${edges.map((edge) => nodeMap.get(edge.prerequisiteId)?.title ?? edge.prerequisiteId).join(", ")}` : "";
    candidates.push({
      section: "Frontier / blockers",
      line: `${nodeLabel(node)}${blockedBy}`,
      nodes: [node.id, ...edges.map((edge) => edge.prerequisiteId)],
      dependencies: edges.map((edge) => edge.id),
    });
  }

  const superseded = new Set(graph.semanticLinks.filter((link) => link.type === "supersedes").map((link) => link.toId));
  for (const node of nodes.filter((node) => node.status === "error" || superseded.has(node.id))) {
    candidates.push({
      section: "Failures / superseded nodes",
      line: `${nodeLabel(node)}${node.errorMessage ? `: ${node.errorMessage}` : superseded.has(node.id) ? ": superseded" : ""}`,
      nodes: [node.id],
      semanticLinks: graph.semanticLinks.filter((link) => link.toId === node.id && link.type === "supersedes").map((link) => link.id),
    });
  }

  for (const edge of graph.dependencies.filter((edge) => edge.state === "proposed").slice().sort(byId)) {
    candidates.push({
      section: "Unresolved proposed dependencies",
      line: dependencyLabel(edge, nodeMap),
      nodes: [edge.prerequisiteId, edge.dependentId],
      dependencies: [edge.id],
    });
  }

  const artifactOrder = graph.artifacts.slice().sort((a, b) => {
    const aCreated = a.createdAt ?? "";
    const bCreated = b.createdAt ?? "";
    if (aCreated !== bCreated) return aCreated < bCreated ? 1 : -1;
    return byId(a, b);
  });
  for (const artifact of artifactOrder) {
    const producer = artifact.producerNodeId ? nodeMap.get(artifact.producerNodeId)?.title ?? artifact.producerNodeId : "unattributed";
    candidates.push({
      section: "Recent artifacts",
      line: `${artifact.path} [${artifact.kind}; ${artifact.exists}; producer=${producer}]`,
      nodes: artifact.producerNodeId ? [artifact.producerNodeId] : [],
      artifacts: [artifact.id],
    });
  }

  const budget = resolveGotViewMaxTokens(maxTokens, {});
  const selected: Candidate[] = [];
  let included = emptyIncluded();
  // Pick in fixed semantic order. Rebuild on every candidate because the
  // omitted-count line also changes as rows become visible.
  for (const candidate of candidates) {
    const nextIncluded = cloneIncluded(included);
    addCandidate(nextIncluded, candidate);
    const tentative = compose(graph, [...selected, candidate], nextIncluded);
    if (tentative.estimatedTokens <= budget) {
      selected.push(candidate);
      included = nextIncluded;
    }
  }
  let rendered = compose(graph, selected, included);
  if (rendered.estimatedTokens <= budget) return rendered;

  // This only occurs with an unusually tiny configured budget. Preserve a
  // syntactically complete, deterministic marker over a malformed truncation.
  const fullMinimal = [
    `<got_view revision="${graph.revision}">`,
    "Edge legend: active=official; proposed=candidate; semantic=non-dependency.",
    `Omitted: nodes=${graph.nodes.length}, dependencies=${graph.dependencies.length}, semanticLinks=${graph.semanticLinks.length}, episodes=${graph.episodes.length}, artifacts=${graph.artifacts.length}.`,
    GOT_VIEW_CLOSE,
  ].join("\n");
  const compactMinimal = [
    `<got_view revision="${graph.revision}">`,
    "Omitted: budget.",
    GOT_VIEW_CLOSE,
  ].join("\n");
  const bareMinimal = `<got_view revision="${graph.revision}"></got_view>`;
  const minimal = [fullMinimal, compactMinimal, bareMinimal]
    .find((candidate) => estimateGotViewTokens(candidate) <= budget) ?? bareMinimal;
  rendered = {
    text: minimal,
    revision: graph.revision,
    estimatedTokens: estimateGotViewTokens(minimal),
    omitted: { nodes: graph.nodes.length, dependencies: graph.dependencies.length, semanticLinks: graph.semanticLinks.length, episodes: graph.episodes.length, artifacts: graph.artifacts.length },
  };
  return rendered;
}

interface PiContextMessage {
  role: string;
  content: Array<{ type: string; text?: string }>;
}

interface PiExtensionApi {
  on(
    event: "context",
    handler: (e: { messages: PiContextMessage[] }) => { messages: PiContextMessage[] } | void,
  ): void;
}

export interface GotViewExtensionDeps {
  /** Preferred pre-rendered callback; useful for tests and alternate hosts. */
  renderView?: () => GotViewRender;
  /** Standard runtime path: read the current canonical graph at context time. */
  getGraph?: () => TraceGraphV2;
  maxTokens?: number;
  onInjected?: (view: Pick<GotViewRender, "revision" | "estimatedTokens">) => void;
}

/** True for any prior host-injected GoT message, including a stale revision. */
export function isGotViewMessage(message: PiContextMessage): boolean {
  return message.content.some((part) => {
    const text = part.text ?? "";
    return part.type === "text" && text.includes(GOT_VIEW_OPEN) && text.includes(GOT_VIEW_CLOSE);
  });
}

/**
 * Builds the extension factory. It always strips stale tags and appends exactly
 * one tail message. Pi gives handlers a copied context, so this is ephemeral.
 */
export function makeGotViewExt(deps: GotViewExtensionDeps): (pi: PiExtensionApi) => void {
  return (pi) => {
    pi.on("context", (event) => {
      const stripped = event.messages.filter((message) => !isGotViewMessage(message));
      const view = deps.renderView
        ? deps.renderView()
        : renderPrincipalGotView(deps.getGraph?.() ?? emptyGraph(), resolveGotViewMaxTokens(deps.maxTokens, {}));
      stripped.push({ role: "user", content: [{ type: "text", text: view.text }] });
      deps.onInjected?.({ revision: view.revision, estimatedTokens: view.estimatedTokens });
      return { messages: stripped };
    });
  };
}

function emptyGraph(): TraceGraphV2 {
  return {
    schemaVersion: "2.0",
    revision: 0,
    meta: { sessionId: "" },
    nodes: [],
    dependencies: [],
    semanticLinks: [],
    episodes: [],
    artifacts: [],
  };
}
