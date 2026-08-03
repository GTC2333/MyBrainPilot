import { promises as fs } from "node:fs";
import path from "node:path";
import {
  KNOWLEDGE_SERVICE_PROTOCOL_VERSION,
  LITERATURE_SERVICE_PROTOCOL_VERSION,
  type KnowledgeQueryRequest,
  type KnowledgeQueryResult,
  type LiteratureSubscriptionState,
  type LiteratureSearchRequest,
  type LiteratureSearchResult,
} from "@brainpilot/plugin-sdk";
import { listInstalledPlugins, pluginsDir } from "./plugins.js";

export type PluginServiceKind = "knowledge" | "literature";
export type PluginServiceStatus = "disconnected" | "connected" | "error";

export interface PluginServiceConnection {
  pluginId: string;
  contributionId: string;
  kind: PluginServiceKind;
  baseUrl: string;
  enabled: boolean;
  status: PluginServiceStatus;
  subscription?: LiteratureSubscriptionState;
  capabilities?: Record<string, unknown>;
  checkedAt?: string;
  error?: string;
}

interface ServiceRegistry { connections: Record<string, PluginServiceConnection>; }

function registryPath(dataDir: string): string { return path.join(pluginsDir(dataDir), "services.json"); }
function key(pluginId: string, contributionId: string): string { return `${pluginId}:${contributionId}`; }
function object(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }

async function readRegistry(dataDir: string): Promise<ServiceRegistry> {
  try {
    const raw = JSON.parse(await fs.readFile(registryPath(dataDir), "utf8")) as unknown;
    if (!object(raw) || !object(raw.connections)) return { connections: {} };
    const connections: ServiceRegistry["connections"] = {};
    for (const [id, value] of Object.entries(raw.connections)) {
      if (!object(value) || typeof value.pluginId !== "string" || typeof value.contributionId !== "string" || (value.kind !== "knowledge" && value.kind !== "literature") || typeof value.baseUrl !== "string") continue;
      connections[id] = {
        pluginId: value.pluginId, contributionId: value.contributionId, kind: value.kind, baseUrl: value.baseUrl,
        enabled: value.enabled === true, status: value.status === "connected" || value.status === "error" ? value.status : "disconnected",
        ...(value.kind === "literature" && typeof value.subscription === "string" ? { subscription: value.subscription as LiteratureSubscriptionState } : {}),
        ...(object(value.capabilities) ? { capabilities: value.capabilities } : {}),
        ...(typeof value.checkedAt === "string" ? { checkedAt: value.checkedAt } : {}),
        ...(typeof value.error === "string" ? { error: value.error } : {}),
      };
    }
    return { connections };
  } catch { return { connections: {} }; }
}

async function writeRegistry(dataDir: string, registry: ServiceRegistry): Promise<void> {
  const file = registryPath(dataDir);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(registry, null, 2) + "\n", { mode: 0o600 });
  await fs.rename(temporary, file);
}

async function contributionKind(dataDir: string, pluginId: string, contributionId: string): Promise<PluginServiceKind | null> {
  const plugin = (await listInstalledPlugins(dataDir)).find((candidate) => candidate.manifest.id === pluginId);
  if (!plugin) return null;
  if (plugin.manifest.contributes?.knowledgeBases?.some((item) => item.id === contributionId)) return "knowledge";
  if (plugin.manifest.contributes?.literatureProviders?.some((item) => item.id === contributionId)) return "literature";
  return null;
}

export async function listPluginServiceConnections(dataDir: string): Promise<PluginServiceConnection[]> {
  return Object.values((await readRegistry(dataDir)).connections).sort((a, b) => key(a.pluginId, a.contributionId).localeCompare(key(b.pluginId, b.contributionId)));
}

export async function removePluginServiceConnections(dataDir: string, pluginId: string): Promise<void> {
  const registry = await readRegistry(dataDir);
  for (const id of Object.keys(registry.connections)) if (registry.connections[id]?.pluginId === pluginId) delete registry.connections[id];
  await writeRegistry(dataDir, registry);
}

export async function configurePluginService(dataDir: string, pluginId: string, contributionId: string, baseUrl: string): Promise<PluginServiceConnection> {
  const kind = await contributionKind(dataDir, pluginId, contributionId);
  if (!kind) throw new Error("installed plugin does not declare this knowledge/literature contribution");
  let normalized: URL;
  try { normalized = new URL(baseUrl); } catch { throw new Error("service baseUrl must be a valid HTTP(S) URL"); }
  if (normalized.protocol !== "http:" && normalized.protocol !== "https:") throw new Error("service baseUrl must use HTTP(S)");
  const registry = await readRegistry(dataDir);
  const existing = registry.connections[key(pluginId, contributionId)];
  const connection: PluginServiceConnection = {
    pluginId, contributionId, kind, baseUrl: normalized.toString().replace(/\/$/, ""), enabled: false, status: "disconnected",
    ...(kind === "literature" ? { subscription: existing?.subscription ?? "unsubscribed" } : {}),
  };
  registry.connections[key(pluginId, contributionId)] = connection;
  await writeRegistry(dataDir, registry);
  return connection;
}

export async function setLiteratureSubscription(dataDir: string, pluginId: string, contributionId: string, subscribed: boolean): Promise<PluginServiceConnection> {
  const registry = await readRegistry(dataDir);
  const connection = registry.connections[key(pluginId, contributionId)];
  if (!connection || connection.kind !== "literature") throw new Error("literature service is not configured");
  connection.subscription = subscribed ? "subscribed" : "unsubscribed";
  connection.enabled = false;
  if (!subscribed) connection.status = "disconnected";
  await writeRegistry(dataDir, registry);
  return connection;
}

export async function connectPluginService(dataDir: string, pluginId: string, contributionId: string, fetchFn: typeof fetch = fetch): Promise<PluginServiceConnection> {
  const registry = await readRegistry(dataDir);
  const connection = registry.connections[key(pluginId, contributionId)];
  if (!connection) throw new Error("plugin service is not configured");
  if (connection.kind === "literature" && connection.subscription === "unsubscribed") throw new Error("literature service must be subscribed before connecting");
  const protocolVersion = connection.kind === "knowledge" ? KNOWLEDGE_SERVICE_PROTOCOL_VERSION : LITERATURE_SERVICE_PROTOCOL_VERSION;
  try {
    const [health, capabilities] = await Promise.all([
      fetchFn(`${connection.baseUrl}/health`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8_000) }),
      fetchFn(`${connection.baseUrl}/capabilities`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8_000) }),
    ]);
    if (!health.ok || !capabilities.ok) throw new Error(`service probe failed (${health.status}/${capabilities.status})`);
    const advertised = await capabilities.json() as unknown;
    if (!object(advertised) || advertised.protocolVersion !== protocolVersion) throw new Error(`service must advertise protocolVersion ${protocolVersion}`);
    connection.capabilities = advertised;
    connection.status = "connected";
    connection.checkedAt = new Date().toISOString();
    delete connection.error;
    if (connection.kind === "literature") connection.subscription = "connected";
  } catch (error) {
    connection.status = "error";
    connection.checkedAt = new Date().toISOString();
    connection.enabled = false;
    connection.error = error instanceof Error ? error.message : String(error);
  }
  await writeRegistry(dataDir, registry);
  return connection;
}

export async function setPluginServiceEnabled(dataDir: string, pluginId: string, contributionId: string, enabled: boolean): Promise<PluginServiceConnection> {
  const registry = await readRegistry(dataDir);
  const connection = registry.connections[key(pluginId, contributionId)];
  if (!connection) throw new Error("plugin service is not configured");
  if (enabled && connection.status !== "connected") throw new Error("plugin service must be connected before enabling");
  connection.enabled = enabled;
  if (connection.kind === "literature") connection.subscription = enabled ? "enabled" : "connected";
  await writeRegistry(dataDir, registry);
  return connection;
}

export async function queryKnowledgeService(dataDir: string, pluginId: string, contributionId: string, request: KnowledgeQueryRequest, fetchFn: typeof fetch = fetch): Promise<KnowledgeQueryResult[]> {
  const registry = await readRegistry(dataDir);
  const connection = registry.connections[key(pluginId, contributionId)];
  if (!connection || !connection.enabled || connection.kind !== "knowledge") throw new Error("knowledge service is not enabled");
  if (!request.query.trim()) throw new Error("query is required");
  const response = await fetchFn(`${connection.baseUrl}/query`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(request), signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`knowledge query failed (${response.status})`);
  const raw = await response.json() as unknown;
  if (!Array.isArray(raw)) throw new Error("knowledge query response must be an array");
  return raw.flatMap((item): KnowledgeQueryResult[] => object(item) && typeof item.text === "string" && object(item.citation) && typeof item.citation.id === "string" && typeof item.citation.title === "string"
    ? [{ text: item.text, ...(typeof item.score === "number" ? { score: item.score } : {}), citation: { id: item.citation.id, title: item.citation.title, ...(typeof item.citation.url === "string" ? { url: item.citation.url } : {}) } }]
    : []);
}

export async function searchLiteratureService(dataDir: string, pluginId: string, contributionId: string, request: LiteratureSearchRequest, fetchFn: typeof fetch = fetch): Promise<LiteratureSearchResult[]> {
  const registry = await readRegistry(dataDir);
  const connection = registry.connections[key(pluginId, contributionId)];
  if (!connection || !connection.enabled || connection.kind !== "literature") throw new Error("literature service is not enabled");
  if (!request.query.trim()) throw new Error("query is required");
  const response = await fetchFn(`${connection.baseUrl}/search`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(request), signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`literature search failed (${response.status})`);
  const raw = await response.json() as unknown;
  if (!Array.isArray(raw)) throw new Error("literature search response must be an array");
  return raw.flatMap((item): LiteratureSearchResult[] => object(item) && object(item.citation) && typeof item.citation.id === "string" && typeof item.citation.title === "string"
    ? [{ citation: { id: item.citation.id, title: item.citation.title, ...(typeof item.citation.url === "string" ? { url: item.citation.url } : {}) }, ...(typeof item.abstract === "string" ? { abstract: item.abstract } : {}) }]
    : []);
}
