export const PLUGIN_API_VERSION = "1" as const;
export const PREVIEW_RPC_VERSION = "1" as const;
export const AGENT_INSTRUCTIONS_PROTOCOL_VERSION = "1" as const;
export const KNOWLEDGE_SERVICE_PROTOCOL_VERSION = "1" as const;
export const LITERATURE_SERVICE_PROTOCOL_VERSION = "1" as const;

export const SUPPORTED_PLUGIN_PROTOCOLS = {
  preview: PREVIEW_RPC_VERSION,
  agentInstructions: AGENT_INSTRUCTIONS_PROTOCOL_VERSION,
  knowledgeService: KNOWLEDGE_SERVICE_PROTOCOL_VERSION,
  literatureService: LITERATURE_SERVICE_PROTOCOL_VERSION,
} as const;

export type PluginCategory = "skills" | "knowledge" | "visualization" | "analysis" | "workflow" | "other";
export type LegacyPluginKind = "skill-pack" | "knowledge-base" | "previewer" | "ui-panel" | "literature-provider" | "workflow";
export type PluginPermission = "read:workspace" | "read:data" | "compute:worker" | "compute:container" | "network";
export type PluginEnvironment = "local" | "cloud" | "browser";

export interface PluginDependency {
  id: string;
  version: string;
  optional?: boolean;
}

export interface PreviewDatasetRule {
  kind: "stem-siblings";
  companions: string[];
  required?: string[];
}

export interface PreviewerMatch {
  extensions?: string[];
  mimeTypes?: string[];
  dataset?: string | PreviewDatasetRule;
}

export interface PreviewerContribution {
  id: string;
  match?: PreviewerMatch;
  /** Legacy v0 form; normalized into match.extensions by parsePluginManifest. */
  extensions?: string[];
  priority?: number;
  mode?: "readonly" | "editable";
  delivery?: "whole" | "range" | "derived";
  entry: string;
}

export interface EntryContribution { id: string; title: string; entry: string; }
export interface SkillContribution extends EntryContribution { description?: string; }
export interface KnowledgeBaseContribution extends EntryContribution { format?: "html" | "markdown" | "json"; }
export interface PanelContribution extends EntryContribution { placement?: "marketplace" | "workspace"; }
export interface LiteratureProviderContribution extends EntryContribution { format?: "html" | "csl-json"; }
export interface WorkflowContribution extends EntryContribution { format?: "html" | "json"; }
export interface AgentInstructionContribution extends EntryContribution {
  targets: string[];
  mode: "append";
  priority?: number;
}

export interface PluginContributions extends Record<string, unknown> {
  previewers?: PreviewerContribution[];
  commands?: unknown[];
  panels?: PanelContribution[];
  skills?: SkillContribution[];
  knowledgeBases?: KnowledgeBaseContribution[];
  literatureProviders?: LiteratureProviderContribution[];
  computeProviders?: unknown[];
  workflows?: WorkflowContribution[];
  agentInstructions?: AgentInstructionContribution[];
}

export interface PluginManifest {
  id: string;
  version: string;
  apiVersion: typeof PLUGIN_API_VERSION;
  displayName: string;
  description: string;
  categories?: PluginCategory[];
  /** Retained for v0 bundle compatibility; new plugins should use categories + contributes. */
  kind?: LegacyPluginKind;
  engines?: { brainpilot?: string };
  protocols?: Record<string, string>;
  environments?: PluginEnvironment[];
  dependencies?: PluginDependency[];
  conflicts?: string[];
  permissions?: PluginPermission[];
  contributes?: PluginContributions;
}

export interface PreviewFileDescriptor {
  name: string;
  size: number;
  mime?: string;
  handle?: string;
}

/** A host-selected sibling file for a compound dataset (for example BrainVision). */
export interface PreviewCompanionFile extends PreviewFileDescriptor { buffer?: ArrayBuffer; }
export interface PreviewDatasetDescriptor { kind: string; primaryHandle: string; members: PreviewFileDescriptor[]; }

export type PreviewHostToPluginMessage =
  | { type: "preview/initialize"; rpcVersion: typeof PREVIEW_RPC_VERSION; token: string; theme?: "light" | "dark" }
  | { type: "preview/open"; rpcVersion: typeof PREVIEW_RPC_VERSION; token: string; requestId: string; file: PreviewFileDescriptor; buffer: ArrayBuffer; companions?: PreviewCompanionFile[]; dataset?: PreviewDatasetDescriptor; derived?: unknown }
  | { type: "preview/range-result"; rpcVersion: typeof PREVIEW_RPC_VERSION; token: string; requestId: string; handle: string; offset: number; totalSize: number; buffer: ArrayBuffer }
  | { type: "preview/dispose"; rpcVersion: typeof PREVIEW_RPC_VERSION; token: string };

export type PreviewPluginToHostMessage =
  | { type: "preview/ready"; rpcVersion: typeof PREVIEW_RPC_VERSION; token: string }
  | { type: "preview/rendered"; rpcVersion: typeof PREVIEW_RPC_VERSION; token: string; requestId: string; metadata?: Record<string, unknown> }
  | { type: "preview/error"; rpcVersion: typeof PREVIEW_RPC_VERSION; token: string; requestId?: string; message: string }
  | { type: "preview/resize"; rpcVersion: typeof PREVIEW_RPC_VERSION; token: string; height: number }
  | { type: "preview/read-range"; rpcVersion: typeof PREVIEW_RPC_VERSION; token: string; requestId: string; handle: string; offset: number; length: number };

export interface KnowledgeServiceCapabilities {
  protocolVersion: typeof KNOWLEDGE_SERVICE_PROTOCOL_VERSION;
  collections?: boolean;
  documentRetrieval?: boolean;
  citations: boolean;
}

export interface KnowledgeQueryRequest { query: string; collectionId?: string; limit?: number; }
export interface ServiceCitation { id: string; title: string; url?: string; authors?: string[]; publishedAt?: string; }
export interface KnowledgeQueryResult { text: string; score?: number; citation: ServiceCitation; }
export type LiteratureSubscriptionState = "unsubscribed" | "subscribed" | "connected" | "enabled";
export interface LiteratureSearchRequest { query: string; limit?: number; }
export interface LiteratureSearchResult { citation: ServiceCitation; abstract?: string; }

const ID = /^[a-z0-9]+(?:[._-][a-z0-9]+)+$/;
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const KINDS = new Set<LegacyPluginKind>(["skill-pack", "knowledge-base", "previewer", "ui-panel", "literature-provider", "workflow"]);
const CATEGORIES = new Set<PluginCategory>(["skills", "knowledge", "visualization", "analysis", "workflow", "other"]);
const PERMISSIONS = new Set<PluginPermission>(["read:workspace", "read:data", "compute:worker", "compute:container", "network"]);
const ENVIRONMENTS = new Set<PluginEnvironment>(["local", "cloud", "browser"]);

function object(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }
function stringArray(value: unknown): string[] | null { return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : null; }
export function isSafePluginPath(value: string): boolean { return Boolean(value) && !value.startsWith("/") && !value.startsWith("\\") && !/^[A-Za-z]:/.test(value) && !value.split(/[\\/]/).includes(".."); }
export function previewerExtensions(value: PreviewerContribution): string[] { return value.match?.extensions ?? value.extensions ?? []; }

export function parsePluginManifest(value: unknown): PluginManifest | null {
  if (!object(value)) return null;
  const { id, version, apiVersion, displayName, description } = value;
  if (typeof id !== "string" || !ID.test(id) || typeof version !== "string" || !VERSION.test(version) || apiVersion !== PLUGIN_API_VERSION || typeof displayName !== "string" || !displayName.trim() || typeof description !== "string" || !description.trim()) return null;
  const kind = value.kind === undefined ? undefined : value.kind;
  if (kind !== undefined && (typeof kind !== "string" || !KINDS.has(kind as LegacyPluginKind))) return null;
  const categories = value.categories === undefined ? undefined : stringArray(value.categories);
  if (categories?.some((category) => !CATEGORIES.has(category as PluginCategory))) return null;
  const permissions = value.permissions === undefined ? undefined : stringArray(value.permissions);
  if (permissions?.some((permission) => !PERMISSIONS.has(permission as PluginPermission))) return null;
  let contributes: PluginContributions | undefined;
  if (value.contributes !== undefined) {
    if (!object(value.contributes)) return null;
    contributes = { ...value.contributes };
    if (value.contributes.previewers !== undefined) {
      if (!Array.isArray(value.contributes.previewers)) return null;
      const previewers: PreviewerContribution[] = [];
      for (const raw of value.contributes.previewers) {
        if (!object(raw) || typeof raw.id !== "string" || !raw.id.trim() || typeof raw.entry !== "string" || !isSafePluginPath(raw.entry)) return null;
        if (raw.mode !== undefined && raw.mode !== "readonly" && raw.mode !== "editable") return null;
        if (raw.delivery !== undefined && raw.delivery !== "whole" && raw.delivery !== "range" && raw.delivery !== "derived") return null;
        if (raw.priority !== undefined && (typeof raw.priority !== "number" || !Number.isFinite(raw.priority))) return null;
        const legacy = raw.extensions === undefined ? undefined : stringArray(raw.extensions);
        if (raw.extensions !== undefined && !legacy) return null;
        let match: PreviewerMatch | undefined;
        if (raw.match !== undefined) {
          if (!object(raw.match)) return null;
          const extensions = raw.match.extensions === undefined ? undefined : stringArray(raw.match.extensions);
          const mimeTypes = raw.match.mimeTypes === undefined ? undefined : stringArray(raw.match.mimeTypes);
          if ((raw.match.extensions !== undefined && !extensions) || (raw.match.mimeTypes !== undefined && !mimeTypes)) return null;
          let dataset: PreviewerMatch["dataset"];
          if (typeof raw.match.dataset === "string") dataset = raw.match.dataset;
          else if (raw.match.dataset !== undefined) {
            if (!object(raw.match.dataset) || raw.match.dataset.kind !== "stem-siblings") return null;
            const companions = stringArray(raw.match.dataset.companions);
            const required = raw.match.dataset.required === undefined ? undefined : stringArray(raw.match.dataset.required);
            if (!companions || companions.some((suffix) => !suffix.startsWith(".")) || (raw.match.dataset.required !== undefined && !required)) return null;
            dataset = { kind: "stem-siblings", companions, ...(required ? { required } : {}) };
          }
          match = { ...(extensions ? { extensions } : {}), ...(mimeTypes ? { mimeTypes } : {}), ...(dataset ? { dataset } : {}) };
        }
        const extensions = match?.extensions ?? legacy ?? [];
        if (extensions.length === 0 || extensions.some((extension) => !extension.startsWith("."))) return null;
        previewers.push({ id: raw.id, entry: raw.entry, match: { ...match, extensions }, ...(typeof raw.priority === "number" ? { priority: raw.priority } : {}), ...(raw.mode ? { mode: raw.mode as "readonly" | "editable" } : {}), ...(raw.delivery ? { delivery: raw.delivery as PreviewerContribution["delivery"] } : {}) });
      }
      contributes.previewers = previewers;
    }
    const entryGroups = [
      ["skills", false], ["knowledgeBases", true], ["panels", true], ["literatureProviders", true], ["workflows", true],
    ] as const;
    for (const [key, titleRequired] of entryGroups) {
      const group = value.contributes[key];
      if (group === undefined) continue;
      if (!Array.isArray(group)) return null;
      const normalized: Array<Record<string, unknown>> = [];
      for (const item of group) {
        if (!object(item) || typeof item.id !== "string" || !item.id.trim() || typeof item.entry !== "string" || !isSafePluginPath(item.entry)) return null;
        const title = typeof item.title === "string" && item.title.trim() ? item.title.trim() : titleRequired ? null : item.id;
        if (!title) return null;
        normalized.push({ ...item, id: item.id, title, entry: item.entry });
      }
      contributes[key] = normalized as never;
    }
    if (value.contributes.agentInstructions !== undefined) {
      if (!Array.isArray(value.contributes.agentInstructions)) return null;
      const instructions: AgentInstructionContribution[] = [];
      for (const item of value.contributes.agentInstructions) {
        if (!object(item) || typeof item.id !== "string" || !item.id.trim() || typeof item.title !== "string" || !item.title.trim() || typeof item.entry !== "string" || !isSafePluginPath(item.entry)) return null;
        const targets = stringArray(item.targets);
        if (!targets?.length || targets.some((target) => !target.trim()) || item.mode !== "append") return null;
        if (item.priority !== undefined && (typeof item.priority !== "number" || !Number.isFinite(item.priority))) return null;
        instructions.push({ id: item.id, title: item.title.trim(), entry: item.entry, targets, mode: "append", ...(typeof item.priority === "number" ? { priority: item.priority } : {}) });
      }
      contributes.agentInstructions = instructions;
    }
  }
  const engines = object(value.engines) && typeof value.engines.brainpilot === "string" ? { brainpilot: value.engines.brainpilot } : undefined;
  let protocols: Record<string, string> | undefined;
  if (value.protocols !== undefined) {
    if (!object(value.protocols)) return null;
    protocols = {};
    for (const [name, version] of Object.entries(value.protocols)) {
      if (!name.trim() || typeof version !== "string" || !version.trim()) return null;
      protocols[name] = version.trim();
    }
  }
  const environments = value.environments === undefined ? undefined : stringArray(value.environments);
  if (environments?.some((environment) => !ENVIRONMENTS.has(environment as PluginEnvironment))) return null;
  let dependencies: PluginDependency[] | undefined;
  if (value.dependencies !== undefined) {
    if (!Array.isArray(value.dependencies)) return null;
    dependencies = [];
    for (const dependency of value.dependencies) {
      if (!object(dependency) || typeof dependency.id !== "string" || !ID.test(dependency.id) || typeof dependency.version !== "string" || !isBrainPilotVersionRange(dependency.version) || (dependency.optional !== undefined && typeof dependency.optional !== "boolean")) return null;
      dependencies.push({ id: dependency.id, version: dependency.version, ...(dependency.optional === true ? { optional: true } : {}) });
    }
  }
  const conflicts = value.conflicts === undefined ? undefined : stringArray(value.conflicts);
  if (conflicts?.some((conflict) => !ID.test(conflict))) return null;
  return { id, version, apiVersion: PLUGIN_API_VERSION, displayName: displayName.trim(), description: description.trim(), ...(categories ? { categories: [...new Set(categories)] as PluginCategory[] } : {}), ...(kind ? { kind: kind as LegacyPluginKind } : {}), ...(engines ? { engines } : {}), ...(protocols ? { protocols } : {}), ...(environments ? { environments: [...new Set(environments)] as PluginEnvironment[] } : {}), ...(dependencies ? { dependencies } : {}), ...(conflicts ? { conflicts: [...new Set(conflicts)] } : {}), ...(permissions ? { permissions: [...new Set(permissions)] as PluginPermission[] } : {}), ...(contributes ? { contributes } : {}) };
}

/** Marketplace publication is stricter than legacy installation parsing. */
export function parsePublishablePluginManifest(value: unknown): PluginManifest | null {
  const manifest = parsePluginManifest(value);
  return manifest?.engines?.brainpilot && isBrainPilotVersionRange(manifest.engines.brainpilot) ? manifest : null;
}

export function isPreviewPluginMessage(value: unknown): value is PreviewPluginToHostMessage {
  if (!object(value) || value.rpcVersion !== PREVIEW_RPC_VERSION || typeof value.token !== "string" || typeof value.type !== "string") return false;
  if (value.type === "preview/read-range") return typeof value.requestId === "string" && typeof value.handle === "string" && typeof value.offset === "number" && value.offset >= 0 && typeof value.length === "number" && value.length > 0;
  return value.type === "preview/ready" || value.type === "preview/rendered" || value.type === "preview/error" || value.type === "preview/resize";
}

function versionTuple(version: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function compareVersion(left: string, right: string): number {
  const a = versionTuple(left); const b = versionTuple(right);
  if (!a || !b) return Number.NaN;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

const ENGINE_RANGE_CLAUSE = /^(>=|<=|>|<|=|\^|~)?(\d+\.\d+\.\d+)$/;

export function isBrainPilotVersionRange(range: string | undefined): range is string {
  return Boolean(range?.trim()) && range!.trim().split(/\s+/).every((clause) => ENGINE_RANGE_CLAUSE.test(clause));
}

/** Minimal engine-range support for exact, >=, >, <=, < and whitespace-AND ranges. */
export function isBrainPilotVersionCompatible(range: string | undefined, current: string): boolean {
  if (!range?.trim()) return true;
  return range.trim().split(/\s+/).every((clause) => {
    const match = ENGINE_RANGE_CLAUSE.exec(clause);
    if (!match) return false;
    const operator = match[1] ?? "="; const target = match[2]!; const compared = compareVersion(current, target);
    if (!Number.isFinite(compared)) return false;
    if (operator === ">=") return compared >= 0; if (operator === ">") return compared > 0;
    if (operator === "<=") return compared <= 0; if (operator === "<") return compared < 0;
    if (operator === "^") {
      const now = versionTuple(current)!; const base = versionTuple(target)!;
      return compared >= 0 && (base[0] > 0 ? now[0] === base[0] : base[1] > 0 ? now[0] === 0 && now[1] === base[1] : now[0] === 0 && now[1] === 0 && now[2] === base[2]);
    }
    if (operator === "~") return compared >= 0 && versionTuple(current)!.slice(0, 2).join(".") === versionTuple(target)!.slice(0, 2).join(".");
    return compared === 0;
  });
}
