/**
 * Plugin marketplace control plane.
 *
 * This module deliberately manages declarative plugin metadata only. A plugin
 * is not executable merely because it appears in the registry: future UI and
 * compute hosts must consume the enabled contributions through their own
 * capability checks. Keeping installation separate from execution lets local
 * deployments curate a catalogue without granting arbitrary code access to
 * the backend process.
 */
import { promises as fs } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import {
  PLUGIN_API_VERSION,
  SUPPORTED_PLUGIN_PROTOCOLS,
  isSafePluginPath,
  isBrainPilotVersionCompatible,
  parsePluginManifest,
  parsePublishablePluginManifest,
  type LegacyPluginKind,
  type PluginManifest,
  type PluginPermission,
  type PreviewerContribution,
  type EntryContribution,
} from "@brainpilot/plugin-sdk";

const backendVersion = (createRequire(import.meta.url)("../package.json") as { version: string }).version;

export { PLUGIN_API_VERSION, parsePluginManifest } from "@brainpilot/plugin-sdk";
export type PluginKind = LegacyPluginKind;
export type PluginPreviewerContribution = PreviewerContribution;
export type { PluginManifest, PluginPermission } from "@brainpilot/plugin-sdk";

export interface MarketplaceEntry {
  manifest: PluginManifest;
  publisher: string;
  artifact?: { url: string; sha256: string };
  verified?: boolean;
  homepage?: string;
  status?: "test";
  releases?: MarketplaceRelease[];
  compatibility?: PluginCompatibility;
  latestCompatibleVersion?: string;
  source?: { id: string; type: "builtin" | "local" | "https" };
}

export interface MarketplaceSourceStatus {
  id: string;
  type: "builtin" | "local" | "https";
  enabled: boolean;
  status: "ready" | "error";
  pluginCount: number;
  url?: string;
  error?: string;
}

export interface PluginCompatibility {
  brainpilotVersion: string;
  requiredRange?: string;
  declared: boolean;
  compatible: boolean;
  status: "compatible" | "warning" | "incompatible";
  issues: Array<{ code: string; severity: "warning" | "error"; message: string }>;
}

export interface MarketplaceRelease {
  version: string;
  manifest: PluginManifest;
  artifact: { url: string; sha256: string };
  publishedAt: string;
  releaseNotes: string;
}

export interface InstalledPlugin {
  manifest: PluginManifest;
  publisher: string;
  verified: boolean;
  enabled: boolean;
  installedAt: string;
  activeVersion: string;
  previousVersion?: string;
  updatedAt?: string;
  compatibility?: PluginCompatibility;
}

export interface PluginUpdateStatus {
  pluginId: string;
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  previousVersion?: string;
  releaseNotes?: string;
  publishedAt?: string;
}

interface RegistryFile {
  plugins: Record<string, InstalledPlugin>;
}

interface PluginBundle {
  manifest: PluginManifest;
  files?: Array<{ path: string; contentBase64: string }>;
}

export interface EnabledPreviewer {
  pluginId: string;
  pluginVersion: string;
  displayName: string;
  previewer: PluginPreviewerContribution;
}

export interface EnabledPluginApp {
  type: "knowledge-base" | "ui-panel" | "literature-provider" | "workflow";
  pluginId: string;
  pluginVersion: string;
  displayName: string;
  contribution: EntryContribution;
}

interface BuiltinPluginRelease {
  source: string;
  version: string;
  publishedAt: string;
  releaseNotes: string;
}

const BUILTIN_PLUGIN_RELEASES: readonly BuiltinPluginRelease[] = [
  { source: "nifti-viewer", version: "0.1.0", publishedAt: "2026-07-23T00:00:00.000Z", releaseNotes: "Initial NIfTI-1 metadata and central axial slice preview." },
  { source: "nifti-viewer", version: "0.2.0", publishedAt: "2026-07-24T00:00:00.000Z", releaseNotes: "Adds the versioned official update path and clearer preview status metadata." },
  { source: "nifti-viewer", version: "0.3.0", publishedAt: "2026-07-24T00:00:00.000Z", releaseNotes: "Upgrades the official viewer with EDF waveforms, BrainVision headers, TIFF microscopy images, and safe summaries for FIF, NWB, and SNIRF." },
  { source: "nifti-viewer", version: "0.4.0", publishedAt: "2026-07-24T00:00:00.000Z", releaseNotes: "Adds a larger interactive EEG workspace with full-record navigation, time-window zoom, and channel selection; image previews now scale to the available panel width." },
  { source: "nifti-viewer", version: "0.5.0", publishedAt: "2026-07-24T00:00:00.000Z", releaseNotes: "Adds compound-dataset delivery to Preview RPC and renders BrainVision .vhdr, .eeg, and .vmrk selections as one waveform and marker preview." },
  { source: "nifti-viewer", version: "0.6.0", publishedAt: "2026-07-24T00:00:00.000Z", releaseNotes: "Merges the trusted FIF, NWB, and SNIRF worker into the Neuroscience Data Viewer; one plugin now selects browser or worker rendering per format." },
  { source: "nifti-viewer", version: "0.7.0", publishedAt: "2026-07-25T00:00:00.000Z", releaseNotes: "Adds Send current view to chat for interactive EEG previews, including the active time window and selected channels." },
  { source: "file-context-bridge", version: "0.1.0", publishedAt: "2026-07-25T00:00:00.000Z", releaseNotes: "Initial opt-in bridge for dragging a file reference or sharing the active preview focus with an agent." },
  { source: "academic-writing-instructions", version: "0.1.0", publishedAt: "2026-07-28T00:00:00.000Z", releaseNotes: "Initial Agent Instructions Protocol v1 test contribution." },
  { source: "research-methods-skill", version: "0.1.0", publishedAt: "2026-07-23T00:00:00.000Z", releaseNotes: "Initial official release." },
  { source: "brain-atlas-knowledge", version: "0.1.0", publishedAt: "2026-07-23T00:00:00.000Z", releaseNotes: "Initial official release." },
  { source: "research-dashboard", version: "0.1.0", publishedAt: "2026-07-23T00:00:00.000Z", releaseNotes: "Initial official release." },
  { source: "neuroscience-literature", version: "0.1.0", publishedAt: "2026-07-23T00:00:00.000Z", releaseNotes: "Initial official release." },
  { source: "reproducible-workflow", version: "0.1.0", publishedAt: "2026-07-23T00:00:00.000Z", releaseNotes: "Initial official release." },
] as const;

const TEST_PLUGIN_SOURCES = new Set([
  "research-methods-skill",
  "brain-atlas-knowledge",
  "research-dashboard",
  "neuroscience-literature",
  "reproducible-workflow",
  "file-context-bridge",
  "academic-writing-instructions",
]);

export function pluginsDir(dataDir: string): string {
  return path.join(dataDir, "plugins");
}

function registryPath(dataDir: string): string {
  return path.join(pluginsDir(dataDir), "registry.json");
}

function marketplacePath(dataDir: string): string {
  return path.join(pluginsDir(dataDir), "marketplace.json");
}

function marketplaceSourcesPath(dataDir: string): string {
  return path.join(pluginsDir(dataDir), "marketplace-sources.json");
}

function installedVersionPath(dataDir: string, manifest: PluginManifest): string {
  return path.join(pluginsDir(dataDir), "installed", manifest.id, manifest.version);
}

function builtinPluginRoot(source: string): string {
  return fileURLToPath(new URL(`../plugins/${source}`, import.meta.url));
}

async function readBuiltinPluginBundle(release: BuiltinPluginRelease): Promise<Buffer> {
  const root = builtinPluginRoot(release.source);
  const sourceManifest = JSON.parse(await fs.readFile(path.join(root, "manifest.json"), "utf8")) as Record<string, unknown>;
  const manifest = { ...sourceManifest, version: release.version };
  const files: Array<{ path: string; contentBase64: string }> = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      if (entry.name === "manifest.json") continue;
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(absolute);
      else if (entry.isFile()) {
        const relative = path.relative(root, absolute).split(path.sep).join("/");
        const source = await fs.readFile(absolute);
        const content = /\.(?:html|css|js|json|md)$/i.test(relative)
          ? Buffer.from(source.toString("utf8").replaceAll("__BRAINPILOT_PLUGIN_VERSION__", release.version))
          : source;
        files.push({ path: relative, contentBase64: content.toString("base64") });
      }
    }
  };
  await walk(root);
  return Buffer.from(JSON.stringify({ manifest, files }));
}

function builtinArtifactUrl(release: BuiltinPluginRelease): string {
  return `builtin:${release.source}@${release.version}`;
}

function parseVersion(value: string): { core: [number, number, number]; prerelease: string[] } | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value);
  return match ? { core: [Number(match[1]), Number(match[2]), Number(match[3])], prerelease: match[4]?.split(".") ?? [] } : null;
}

export function comparePluginVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) return left.localeCompare(right);
  for (let index = 0; index < 3; index += 1) {
    if (a.core[index] !== b.core[index]) return a.core[index]! - b.core[index]!;
  }
  if (a.prerelease.length === 0 && b.prerelease.length > 0) return 1;
  if (b.prerelease.length === 0 && a.prerelease.length > 0) return -1;
  for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index += 1) {
    const leftPart = a.prerelease[index];
    const rightPart = b.prerelease[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (leftPart === rightPart) continue;
    const leftNumber = /^\d+$/.test(leftPart) ? Number(leftPart) : null;
    const rightNumber = /^\d+$/.test(rightPart) ? Number(rightPart) : null;
    if (leftNumber !== null && rightNumber !== null) return leftNumber - rightNumber;
    if (leftNumber !== null) return -1;
    if (rightNumber !== null) return 1;
    return leftPart.localeCompare(rightPart);
  }
  return 0;
}

async function readJson(file: string): Promise<unknown | null> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as unknown;
  } catch {
    return null;
  }
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await fs.rename(tmp, file);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseMarketplaceEntry(value: unknown): MarketplaceEntry | null {
  if (!isObject(value) || typeof value.publisher !== "string" || !value.publisher.trim()) return null;
  const manifest = parsePublishablePluginManifest(value.manifest);
  if (!manifest) return null;
  let artifact: MarketplaceEntry["artifact"];
  if (value.artifact !== undefined) {
    if (!isObject(value.artifact) || typeof value.artifact.url !== "string" || typeof value.artifact.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(value.artifact.sha256)) return null;
    artifact = { url: value.artifact.url, sha256: value.artifact.sha256.toLowerCase() };
  }
  let releases: MarketplaceRelease[] | undefined;
  if (value.releases !== undefined) {
    if (!Array.isArray(value.releases)) return null;
    releases = [];
    for (const raw of value.releases) {
      if (!isObject(raw) || typeof raw.version !== "string" || typeof raw.publishedAt !== "string" || typeof raw.releaseNotes !== "string") return null;
      const releaseManifest = parsePublishablePluginManifest(raw.manifest);
      if (!releaseManifest || releaseManifest.id !== manifest.id || releaseManifest.version !== raw.version || !isObject(raw.artifact) || typeof raw.artifact.url !== "string" || typeof raw.artifact.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(raw.artifact.sha256)) return null;
      releases.push({ version: raw.version, manifest: releaseManifest, artifact: { url: raw.artifact.url, sha256: raw.artifact.sha256.toLowerCase() }, publishedAt: raw.publishedAt, releaseNotes: raw.releaseNotes });
    }
  }
  return { manifest, publisher: value.publisher.trim(), ...(artifact ? { artifact } : {}), verified: value.verified === true,
    ...(releases?.length ? { releases } : {}),
    ...(value.status === "test" ? { status: "test" as const } : {}),
    ...(typeof value.homepage === "string" ? { homepage: value.homepage } : {}) };
}

interface MarketplaceSourceDefinition { id: string; type: "https"; url: string; enabled: boolean; }

function parseMarketplaceSourceDefinitions(value: unknown): MarketplaceSourceDefinition[] {
  if (!isObject(value) || !Array.isArray(value.sources)) return [];
  return value.sources.flatMap((source) => {
    if (!isObject(source) || typeof source.id !== "string" || !/^[A-Za-z0-9._-]+$/.test(source.id) || source.type !== "https" || typeof source.url !== "string" || !source.url.startsWith("https://")) return [];
    return [{ id: source.id, type: "https" as const, url: source.url, enabled: source.enabled !== false }];
  });
}

async function readMarketplaceSource(raw: unknown, source: MarketplaceEntry["source"]): Promise<MarketplaceEntry[]> {
  if (!isObject(raw) || !Array.isArray(raw.plugins)) return [];
  return raw.plugins.map(parseMarketplaceEntry).filter((entry): entry is MarketplaceEntry => entry !== null).map((entry) => ({ ...entry, source }));
}

function resolveRemoteArtifacts(entry: MarketplaceEntry, catalogueUrl: string): MarketplaceEntry | null {
  const resolveArtifact = (artifact: NonNullable<MarketplaceEntry["artifact"]>): NonNullable<MarketplaceEntry["artifact"]> | null => {
    try {
      const url = new URL(artifact.url, catalogueUrl);
      return url.protocol === "https:" ? { ...artifact, url: url.toString() } : null;
    } catch { return null; }
  };
  const artifact = entry.artifact ? resolveArtifact(entry.artifact) : undefined;
  if (entry.artifact && !artifact) return null;
  const releases = entry.releases?.map((release) => {
    const resolved = resolveArtifact(release.artifact);
    return resolved ? { ...release, artifact: resolved } : null;
  });
  if (releases?.some((release) => release === null)) return null;
  return { ...entry, ...(artifact ? { artifact } : {}), ...(releases ? { releases: releases as MarketplaceRelease[] } : {}) };
}

export async function loadMarketplaceSources(dataDir: string, fetchFn: typeof fetch = fetch): Promise<{ entries: MarketplaceEntry[]; sources: MarketplaceSourceStatus[] }> {
  const entries: MarketplaceEntry[] = [];
  const sources: MarketplaceSourceStatus[] = [];
  const localRaw = await readJson(marketplacePath(dataDir));
  const localEntries = await readMarketplaceSource(localRaw, { id: "local", type: "local" });
  entries.push(...localEntries);
  sources.push({ id: "local", type: "local", enabled: true, status: "ready", pluginCount: localEntries.length });
  const definitions = parseMarketplaceSourceDefinitions(await readJson(marketplaceSourcesPath(dataDir)));
  for (const definition of definitions) {
    if (!definition.enabled) {
      sources.push({ id: definition.id, type: "https", enabled: false, status: "ready", pluginCount: 0, url: definition.url });
      continue;
    }
    try {
      const response = await fetchFn(definition.url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8_000) });
      if (!response.ok) throw new Error(`catalogue request failed (${response.status})`);
      const remoteEntries = (await readMarketplaceSource(await response.json(), { id: definition.id, type: "https" }))
        .map((entry) => resolveRemoteArtifacts(entry, definition.url))
        .filter((entry): entry is MarketplaceEntry => entry !== null);
      entries.push(...remoteEntries);
      sources.push({ id: definition.id, type: "https", enabled: true, status: "ready", pluginCount: remoteEntries.length, url: definition.url });
    } catch (error) {
      sources.push({ id: definition.id, type: "https", enabled: true, status: "error", pluginCount: 0, url: definition.url, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { entries, sources };
}

function deploymentEnvironment(): "local" | "cloud" | "browser" {
  return process.env.BP_LOCAL_MODE === "0" ? "cloud" : "local";
}

function compatibilityFor(manifest: PluginManifest, installed: Record<string, InstalledPlugin> = {}, hostVersion = backendVersion, environment = deploymentEnvironment()): PluginCompatibility {
  const requiredRange = manifest.engines?.brainpilot;
  const issues: PluginCompatibility["issues"] = [];
  if (!isBrainPilotVersionCompatible(requiredRange, hostVersion)) issues.push({ code: "brainpilot-version", severity: "error", message: `Requires BrainPilot ${requiredRange}; current version is ${hostVersion}.` });
  if (manifest.environments?.length && !manifest.environments.includes(environment)) issues.push({ code: "environment", severity: "error", message: `Plugin does not support the ${environment} environment.` });
  for (const [name, required] of Object.entries(manifest.protocols ?? {})) {
    const actual = SUPPORTED_PLUGIN_PROTOCOLS[name as keyof typeof SUPPORTED_PLUGIN_PROTOCOLS];
    if (actual !== required) issues.push({ code: "protocol", severity: "error", message: `Requires ${name} protocol ${required}; host provides ${actual ?? "none"}.` });
  }
  for (const dependency of manifest.dependencies ?? []) {
    const found = installed[dependency.id];
    const severity = dependency.optional ? "warning" as const : "error" as const;
    if (!found) issues.push({ code: "dependency-missing", severity, message: `Dependency ${dependency.id} ${dependency.version} is not installed.` });
    else if (!isBrainPilotVersionCompatible(dependency.version, found.activeVersion)) issues.push({ code: "dependency-version", severity, message: `Dependency ${dependency.id} ${found.activeVersion} does not satisfy ${dependency.version}.` });
    else if (!found.enabled) issues.push({ code: "dependency-disabled", severity, message: `Dependency ${dependency.id} is disabled.` });
  }
  for (const [id, plugin] of Object.entries(installed)) {
    if (!plugin.enabled || id === manifest.id) continue;
    if (manifest.conflicts?.includes(id) || plugin.manifest.conflicts?.includes(manifest.id)) issues.push({ code: "plugin-conflict", severity: "error", message: `Conflicts with enabled plugin ${id}.` });
  }
  const compatible = !issues.some((issue) => issue.severity === "error");
  return {
    brainpilotVersion: hostVersion,
    ...(requiredRange ? { requiredRange } : {}),
    declared: Boolean(requiredRange),
    compatible,
    status: compatible ? issues.length ? "warning" : "compatible" : "incompatible",
    issues,
  };
}

export async function preflightPluginCompatibility(dataDir: string, targetVersion: string, environment: "local" | "cloud" | "browser" = deploymentEnvironment()): Promise<Array<{ pluginId: string; activeVersion: string; enabled: boolean; compatibility: PluginCompatibility }>> {
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(targetVersion)) throw new Error("target BrainPilot version must be SemVer");
  const registry = await readRegistry(dataDir);
  return Object.values(registry.plugins).map((plugin) => ({
    pluginId: plugin.manifest.id,
    activeVersion: plugin.activeVersion,
    enabled: plugin.enabled,
    compatibility: compatibilityFor(plugin.manifest, registry.plugins, targetVersion, environment),
  }));
}

async function readRegistry(dataDir: string): Promise<RegistryFile> {
  const raw = await readJson(registryPath(dataDir));
  if (!isObject(raw) || !isObject(raw.plugins)) return { plugins: {} };
  const plugins: Record<string, InstalledPlugin> = {};
  for (const [id, item] of Object.entries(raw.plugins)) {
    if (!isObject(item)) continue;
    const manifest = parsePluginManifest(item.manifest);
    if (!manifest || manifest.id !== id || typeof item.publisher !== "string" || typeof item.installedAt !== "string") continue;
    const activeVersion = typeof item.activeVersion === "string" ? item.activeVersion : manifest.version;
    if (activeVersion !== manifest.version) continue;
    plugins[id] = {
      manifest,
      publisher: item.publisher,
      verified: item.verified === true,
      enabled: item.enabled === true,
      installedAt: item.installedAt,
      activeVersion,
      ...(typeof item.previousVersion === "string" ? { previousVersion: item.previousVersion } : {}),
      ...(typeof item.updatedAt === "string" ? { updatedAt: item.updatedAt } : {}),
    };
  }
  for (const plugin of Object.values(plugins)) plugin.compatibility = compatibilityFor(plugin.manifest, plugins);
  return { plugins };
}

export async function listMarketplace(dataDir: string): Promise<MarketplaceEntry[]> {
  const { entries: configured } = await loadMarketplaceSources(dataDir);
  const builtinReleases = await Promise.all(BUILTIN_PLUGIN_RELEASES.map(async (release): Promise<MarketplaceRelease> => {
    const bytes = await readBuiltinPluginBundle(release);
    return {
      version: release.version,
      manifest: parseBundle(bytes).manifest,
      artifact: { url: builtinArtifactUrl(release), sha256: createHash("sha256").update(bytes).digest("hex") },
      publishedAt: release.publishedAt,
      releaseNotes: release.releaseNotes,
    };
  }));
  const releaseGroups = new Map<string, MarketplaceRelease[]>();
  for (const release of builtinReleases) {
    const group = releaseGroups.get(release.manifest.id) ?? [];
    group.push(release);
    releaseGroups.set(release.manifest.id, group);
  }
  const builtins = [...releaseGroups.values()].map((releases): MarketplaceEntry => {
    releases.sort((left, right) => comparePluginVersions(right.version, left.version));
    const latest = releases[0]!;
    const source = BUILTIN_PLUGIN_RELEASES.find((release) => release.version === latest.version && release.source && latest.artifact.url === builtinArtifactUrl(release))?.source;
    return { manifest: latest.manifest, publisher: "BrainPilot", verified: true, artifact: latest.artifact, releases, source: { id: "builtin", type: "builtin" }, ...(source && TEST_PLUGIN_SOURCES.has(source) ? { status: "test" as const } : {}) };
  });
  const selected = new Map(builtins.map((entry) => [entry.manifest.id, entry]));
  for (const entry of configured) selected.set(entry.manifest.id, entry);
  const registry = await readRegistry(dataDir);
  return [...selected.values()]
    .map((entry) => {
      const latestCompatibleVersion = compatibleReleases(entry)[0]?.version;
      return {
        ...entry,
        compatibility: compatibilityFor(entry.manifest, registry.plugins),
        ...(latestCompatibleVersion ? { latestCompatibleVersion } : {}),
      };
    });
}

export async function listMarketplaceSourceStatuses(dataDir: string): Promise<MarketplaceSourceStatus[]> {
  const loaded = await loadMarketplaceSources(dataDir);
  return [{ id: "builtin", type: "builtin", enabled: true, status: "ready", pluginCount: new Set(BUILTIN_PLUGIN_RELEASES.map((release) => release.source)).size }, ...loaded.sources];
}

export async function listInstalledPlugins(dataDir: string): Promise<InstalledPlugin[]> {
  const registry = await readRegistry(dataDir);
  for (const plugin of Object.values(registry.plugins)) {
    if (!plugin.enabled) continue;
    if ((plugin.manifest.contributes?.skills?.length ?? 0) > 0) {
      const current = skillProjectionRoot(dataDir, plugin.manifest);
      const legacy = legacySkillProjectionRoot(dataDir, plugin.manifest);
      if (!await pathExists(current) || await pathExists(legacy)) await syncSkillContributions(dataDir, plugin.manifest, true);
    }
    if ((plugin.manifest.contributes?.agentInstructions?.length ?? 0) > 0 && !await pathExists(agentInstructionProjectionRoot(dataDir, plugin.manifest))) {
      await syncAgentInstructionContributions(dataDir, plugin.manifest, true);
    }
  }
  return Object.values(registry.plugins).sort((a, b) => a.manifest.displayName.localeCompare(b.manifest.displayName));
}

/** File-context bridge is opt-in: host drop/focus events are accepted only
 * while this declared marketplace integration is installed and enabled. */
export async function isFileContextBridgeEnabled(dataDir: string): Promise<boolean> {
  return (await listInstalledPlugins(dataDir)).some((plugin) =>
    plugin.enabled && plugin.compatibility?.compatible !== false && plugin.manifest.id === "org.brainpilot.file-context-bridge",
  );
}

async function readArtifact(dataDir: string, artifact: NonNullable<MarketplaceEntry["artifact"]>): Promise<Buffer> {
  const maxBytes = 10 * 1024 * 1024;
  if (artifact.url.startsWith("builtin:")) {
    const identifier = artifact.url.slice("builtin:".length);
    const release = BUILTIN_PLUGIN_RELEASES.find((candidate) => `${candidate.source}@${candidate.version}` === identifier);
    if (!release) throw new Error("unknown built-in plugin artifact");
    return readBuiltinPluginBundle(release);
  }
  if (artifact.url.startsWith("https://")) {
    const response = await fetch(artifact.url);
    if (!response.ok) throw new Error(`plugin artifact download failed (${response.status})`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > maxBytes) throw new Error("plugin artifact exceeds 10 MiB limit");
    return bytes;
  }
  // Local catalogues may use a relative path. Never permit arbitrary absolute
  // paths or traversal: hosted deployments must not turn their marketplace into
  // a host-file read endpoint.
  if (path.isAbsolute(artifact.url) || artifact.url.includes("://")) throw new Error("plugin artifact URL must use https or a relative path");
  const base = path.dirname(marketplacePath(dataDir));
  const target = path.resolve(base, artifact.url);
  if (!target.startsWith(`${base}${path.sep}`)) throw new Error("plugin artifact path escapes marketplace directory");
  const bytes = await fs.readFile(target);
  if (bytes.length > maxBytes) throw new Error("plugin artifact exceeds 10 MiB limit");
  return bytes;
}

function safeBundlePath(value: string): boolean {
  return isSafePluginPath(value);
}

function parseBundle(bytes: Buffer, expected?: PluginManifest): PluginBundle {
  let raw: unknown;
  try { raw = JSON.parse(bytes.toString("utf8")) as unknown; } catch { throw new Error("plugin artifact is not valid JSON"); }
  if (!isObject(raw)) throw new Error("plugin artifact must be an object");
  const manifest = parsePluginManifest(raw.manifest);
  if (!manifest || (expected && (manifest.id !== expected.id || manifest.version !== expected.version))) throw new Error("plugin artifact manifest does not match marketplace entry");
  if (raw.files !== undefined && !Array.isArray(raw.files)) throw new Error("plugin artifact files must be an array");
  const files: PluginBundle["files"] = [];
  for (const file of raw.files ?? []) {
    if (!isObject(file) || typeof file.path !== "string" || typeof file.contentBase64 !== "string") throw new Error("invalid plugin artifact file");
    if (!safeBundlePath(file.path)) throw new Error("plugin artifact file escapes bundle");
    const decoded = Buffer.from(file.contentBase64, "base64");
    if (decoded.length > 5 * 1024 * 1024) throw new Error("plugin artifact file exceeds 5 MiB limit");
    files.push({ path: file.path, contentBase64: file.contentBase64 });
  }
  if (files.length > 200) throw new Error("plugin artifact has too many files");
  return { manifest, files };
}

async function installBundle(dataDir: string, bundle: PluginBundle): Promise<void> {
  const destination = installedVersionPath(dataDir, bundle.manifest);
  try { await fs.access(destination); return; } catch { /* install below */ }
  const temporary = `${destination}.${randomUUID()}.tmp`;
  await fs.mkdir(temporary, { recursive: true, mode: 0o700 });
  try {
    await fs.writeFile(path.join(temporary, "manifest.json"), JSON.stringify(bundle.manifest, null, 2) + "\n", { mode: 0o600 });
    for (const file of bundle.files ?? []) {
      const target = path.resolve(temporary, file.path);
      if (!target.startsWith(`${temporary}${path.sep}`)) throw new Error("plugin artifact file escapes bundle");
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await fs.writeFile(target, Buffer.from(file.contentBase64, "base64"), { mode: 0o600 });
    }
    await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
    await fs.rename(temporary, destination);
  } catch (error) {
    await fs.rm(temporary, { recursive: true, force: true });
    throw error;
  }
}

function releasesForEntry(entry: MarketplaceEntry): MarketplaceRelease[] {
  if (entry.releases?.length) return [...entry.releases].sort((left, right) => comparePluginVersions(right.version, left.version));
  return entry.artifact ? [{
    version: entry.manifest.version,
    manifest: entry.manifest,
    artifact: entry.artifact,
    publishedAt: "",
    releaseNotes: "",
  }] : [];
}

function compatibleReleases(entry: MarketplaceEntry): MarketplaceRelease[] {
  return releasesForEntry(entry).filter((release) => {
    const compatibility = compatibilityFor(release.manifest);
    return !compatibility.issues.some((issue) => ["brainpilot-version", "environment", "protocol"].includes(issue.code) && issue.severity === "error");
  });
}

async function downloadRelease(dataDir: string, release: MarketplaceRelease): Promise<PluginBundle> {
  const bytes = await readArtifact(dataDir, release.artifact);
  const actualHash = createHash("sha256").update(bytes).digest("hex");
  if (actualHash !== release.artifact.sha256) throw new Error("plugin artifact checksum mismatch");
  return parseBundle(bytes, release.manifest);
}

/** Download, verify, and atomically install a JSON Plugin Bundle from the local curated catalogue. */
export async function installPlugin(dataDir: string, id: string, requestedVersion?: string): Promise<InstalledPlugin | null> {
  const entry = (await listMarketplace(dataDir)).find((candidate) => candidate.manifest.id === id);
  if (!entry) return null;
  const releases = releasesForEntry(entry);
  const release = requestedVersion ? releases.find((candidate) => candidate.version === requestedVersion) : compatibleReleases(entry)[0];
  if (!release) throw new Error(requestedVersion ? `plugin version ${requestedVersion} is not available` : "plugin marketplace entry has no compatible downloadable release");
  if (!isBrainPilotVersionCompatible(release.manifest.engines?.brainpilot, backendVersion)) throw new Error(`plugin requires BrainPilot ${release.manifest.engines?.brainpilot}; current version is ${backendVersion}`);
  await installBundle(dataDir, await downloadRelease(dataDir, release));
  const registry = await readRegistry(dataDir);
  const installed: InstalledPlugin = {
    manifest: release.manifest,
    publisher: entry.publisher,
    verified: entry.verified === true,
    enabled: false,
    installedAt: new Date().toISOString(),
    activeVersion: release.version,
  };
  installed.compatibility = compatibilityFor(release.manifest, { ...registry.plugins, [id]: installed });
  registry.plugins[id] = installed;
  await writeJsonAtomic(registryPath(dataDir), registry);
  return installed;
}

function nextUpdate(entry: MarketplaceEntry, currentVersion: string): MarketplaceRelease | undefined {
  return compatibleReleases(entry).find((release) => comparePluginVersions(release.version, currentVersion) > 0);
}

export async function listPluginUpdates(dataDir: string): Promise<PluginUpdateStatus[]> {
  const [registry, marketplace] = await Promise.all([readRegistry(dataDir), listMarketplace(dataDir)]);
  return Object.values(registry.plugins).map((installed) => {
    const entry = marketplace.find((candidate) => candidate.manifest.id === installed.manifest.id);
    const update = entry ? nextUpdate(entry, installed.activeVersion) : undefined;
    return {
      pluginId: installed.manifest.id,
      currentVersion: installed.activeVersion,
      latestVersion: update?.version ?? installed.activeVersion,
      updateAvailable: Boolean(update),
      ...(installed.previousVersion ? { previousVersion: installed.previousVersion } : {}),
      ...(update?.releaseNotes ? { releaseNotes: update.releaseNotes } : {}),
      ...(update?.publishedAt ? { publishedAt: update.publishedAt } : {}),
    };
  });
}

async function readInstalledManifest(dataDir: string, id: string, version: string): Promise<PluginManifest | null> {
  const raw = await readJson(path.join(pluginsDir(dataDir), "installed", id, version, "manifest.json"));
  const manifest = parsePluginManifest(raw);
  return manifest?.id === id && manifest.version === version ? manifest : null;
}

async function pruneInstalledVersions(dataDir: string, id: string, keep: string[]): Promise<void> {
  const root = path.join(pluginsDir(dataDir), "installed", id);
  let versions: string[];
  try { versions = await fs.readdir(root); } catch { return; }
  await Promise.all(versions.filter((version) => !keep.includes(version)).map((version) => fs.rm(path.join(root, version), { recursive: true, force: true })));
}

export async function updatePlugin(dataDir: string, id: string): Promise<InstalledPlugin | null> {
  const registry = await readRegistry(dataDir);
  const installed = registry.plugins[id];
  if (!installed) return null;
  const entry = (await listMarketplace(dataDir)).find((candidate) => candidate.manifest.id === id);
  const release = entry ? nextUpdate(entry, installed.activeVersion) : undefined;
  if (!release) throw new Error("no compatible plugin update is available");
  await installBundle(dataDir, await downloadRelease(dataDir, release));
  if (installed.enabled) await syncDeclarativeContributions(dataDir, installed.manifest, false);
  const previousVersion = installed.activeVersion;
  installed.manifest = release.manifest;
  installed.activeVersion = release.version;
  installed.previousVersion = previousVersion;
  installed.updatedAt = new Date().toISOString();
  installed.compatibility = compatibilityFor(release.manifest, registry.plugins);
  if (installed.enabled) await syncDeclarativeContributions(dataDir, installed.manifest, true);
  await writeJsonAtomic(registryPath(dataDir), registry);
  await pruneInstalledVersions(dataDir, id, [installed.activeVersion, previousVersion]);
  return installed;
}

export async function rollbackPlugin(dataDir: string, id: string): Promise<InstalledPlugin | null> {
  const registry = await readRegistry(dataDir);
  const installed = registry.plugins[id];
  if (!installed) return null;
  if (!installed.previousVersion) throw new Error("plugin has no previous version to restore");
  const previousManifest = await readInstalledManifest(dataDir, id, installed.previousVersion);
  if (!previousManifest) throw new Error("previous plugin version is no longer installed");
  const rollbackCompatibility = compatibilityFor(previousManifest, registry.plugins);
  if (!rollbackCompatibility.compatible) throw new Error(rollbackCompatibility.issues.map((issue) => issue.message).join(" "));
  if (installed.enabled) await syncDeclarativeContributions(dataDir, installed.manifest, false);
  const replacedVersion = installed.activeVersion;
  installed.manifest = previousManifest;
  installed.activeVersion = previousManifest.version;
  installed.previousVersion = replacedVersion;
  installed.updatedAt = new Date().toISOString();
  installed.compatibility = compatibilityFor(previousManifest, registry.plugins);
  if (installed.enabled) await syncDeclarativeContributions(dataDir, installed.manifest, true);
  await writeJsonAtomic(registryPath(dataDir), registry);
  return installed;
}

export async function setPluginEnabled(dataDir: string, id: string, enabled: boolean): Promise<InstalledPlugin | null> {
  const registry = await readRegistry(dataDir);
  const installed = registry.plugins[id];
  if (!installed) return null;
  if (enabled) {
    const prospective = { ...registry.plugins, [id]: { ...installed, enabled: true } };
    const compatibility = compatibilityFor(installed.manifest, prospective);
    if (!compatibility.compatible) throw new Error(compatibility.issues.map((issue) => issue.message).join(" "));
    installed.compatibility = compatibility;
  }
  await syncDeclarativeContributions(dataDir, installed.manifest, enabled);
  installed.enabled = enabled;
  await writeJsonAtomic(registryPath(dataDir), registry);
  return installed;
}

async function syncDeclarativeContributions(dataDir: string, manifest: PluginManifest, enabled: boolean): Promise<void> {
  await syncSkillContributions(dataDir, manifest, enabled);
  await syncAgentInstructionContributions(dataDir, manifest, enabled);
}

async function syncSkillContributions(dataDir: string, manifest: PluginManifest, enabled: boolean): Promise<void> {
  const routerRoot = path.join(dataDir, "bp_template", "skills-router");
  const category = `99_Marketplace_${manifest.id.replace(/[^A-Za-z0-9._-]/g, "_")}`;
  const targetRoot = skillProjectionRoot(dataDir, manifest);
  // Remove the original three-level MVP projection as part of migration.
  const legacyRoot = legacySkillProjectionRoot(dataDir, manifest);
  const removeProjection = async (target: string): Promise<void> => {
    try { await fs.access(target); } catch { return; }
    const disabledRoot = path.join(pluginsDir(dataDir), ".disabled-skills");
    await fs.mkdir(disabledRoot, { recursive: true, mode: 0o700 });
    const detached = path.join(disabledRoot, `${manifest.id}.${randomUUID()}`);
    await fs.rename(target, detached);
    await fs.rm(detached, { recursive: true, force: true });
  };
  if (!enabled) {
    await removeProjection(targetRoot);
    await removeProjection(legacyRoot);
    return;
  }

  const skills = manifest.contributes?.skills ?? [];
  if (skills.length === 0) return;
  await fs.mkdir(routerRoot, { recursive: true, mode: 0o700 });
  const temporary = path.join(routerRoot, `.${category}.${randomUUID()}.tmp`);
  await fs.mkdir(temporary, { recursive: true, mode: 0o700 });
  try {
    const installedRoot = path.resolve(installedVersionPath(dataDir, manifest));
    for (const skill of skills) {
      const entry = path.resolve(installedRoot, skill.entry);
      if (!entry.startsWith(`${installedRoot}${path.sep}`) || path.basename(entry).toLowerCase() !== "skill.md") throw new Error("skill entry must be a safe SKILL.md inside the plugin bundle");
      const sourceDir = path.dirname(entry);
      const targetDir = path.resolve(temporary, skill.id);
      if (!targetDir.startsWith(`${temporary}${path.sep}`)) throw new Error("skill id escapes marketplace category");
      await fs.cp(sourceDir, targetDir, { recursive: true, force: false, errorOnExist: true });
    }
    await removeProjection(targetRoot);
    await fs.rename(temporary, targetRoot);
    await removeProjection(legacyRoot);
  } catch (error) {
    await fs.rm(temporary, { recursive: true, force: true });
    throw error;
  }
}

function skillProjectionRoot(dataDir: string, manifest: PluginManifest): string {
  const category = `99_Marketplace_${manifest.id.replace(/[^A-Za-z0-9._-]/g, "_")}`;
  return path.join(dataDir, "bp_template", "skills-router", category);
}

function legacySkillProjectionRoot(dataDir: string, manifest: PluginManifest): string {
  return path.join(dataDir, "bp_template", "skills-router", "99_Marketplace", manifest.id);
}

async function pathExists(target: string): Promise<boolean> {
  try { await fs.access(target); return true; } catch { return false; }
}

function agentInstructionProjectionRoot(dataDir: string, manifest: PluginManifest): string {
  return path.join(dataDir, "bp_template", "agent-instructions", manifest.id.replace(/[^A-Za-z0-9._-]/g, "_"));
}

async function syncAgentInstructionContributions(dataDir: string, manifest: PluginManifest, enabled: boolean): Promise<void> {
  const targetRoot = agentInstructionProjectionRoot(dataDir, manifest);
  if (!enabled) { await fs.rm(targetRoot, { recursive: true, force: true }); return; }
  const instructions = manifest.contributes?.agentInstructions ?? [];
  if (instructions.length === 0) return;
  const parent = path.dirname(targetRoot);
  const temporary = path.join(parent, `.${path.basename(targetRoot)}.${randomUUID()}.tmp`);
  await fs.mkdir(temporary, { recursive: true, mode: 0o700 });
  try {
    const installedRoot = path.resolve(installedVersionPath(dataDir, manifest));
    for (const instruction of instructions) {
      const source = path.resolve(installedRoot, instruction.entry);
      if (!source.startsWith(`${installedRoot}${path.sep}`)) throw new Error("agent instruction entry escapes plugin bundle");
      const target = path.resolve(temporary, instruction.id);
      if (!target.startsWith(`${temporary}${path.sep}`)) throw new Error("agent instruction id escapes projection");
      await fs.mkdir(target, { recursive: true, mode: 0o700 });
      await fs.copyFile(source, path.join(target, "instructions.md"));
      await fs.writeFile(path.join(target, "metadata.json"), JSON.stringify({
        pluginId: manifest.id,
        contributionId: instruction.id,
        title: instruction.title,
        targets: instruction.targets,
        mode: instruction.mode,
        priority: instruction.priority ?? 0,
      }, null, 2) + "\n", { mode: 0o600 });
    }
    await fs.rm(targetRoot, { recursive: true, force: true });
    await fs.mkdir(parent, { recursive: true, mode: 0o700 });
    await fs.rename(temporary, targetRoot);
  } catch (error) {
    await fs.rm(temporary, { recursive: true, force: true });
    throw error;
  }
}

export async function uninstallPlugin(dataDir: string, id: string): Promise<boolean> {
  const registry = await readRegistry(dataDir);
  const installed = registry.plugins[id];
  if (!installed) return false;
  await syncDeclarativeContributions(dataDir, installed.manifest, false);
  delete registry.plugins[id];
  await writeJsonAtomic(registryPath(dataDir), registry);
  await fs.rm(path.join(pluginsDir(dataDir), "installed", installed.manifest.id), { recursive: true, force: true });
  return true;
}

export async function listEnabledPreviewers(dataDir: string): Promise<EnabledPreviewer[]> {
  const installed = await listInstalledPlugins(dataDir);
  return installed.flatMap((plugin) => plugin.enabled && plugin.compatibility?.compatible !== false
    ? (plugin.manifest.contributes?.previewers ?? [])
      .filter((previewer) => previewer.mode !== "editable" && Boolean(previewer.entry))
      .map((previewer) => ({ pluginId: plugin.manifest.id, pluginVersion: plugin.manifest.version, displayName: plugin.manifest.displayName, previewer }))
    : []);
}

export async function listEnabledPluginApps(dataDir: string): Promise<EnabledPluginApp[]> {
  return (await listInstalledPlugins(dataDir)).flatMap((plugin) => {
    if (!plugin.enabled || plugin.compatibility?.compatible === false) return [];
    const groups: Array<[EnabledPluginApp["type"], EntryContribution[]]> = [
      ["knowledge-base", plugin.manifest.contributes?.knowledgeBases ?? []],
      ["ui-panel", plugin.manifest.contributes?.panels ?? []],
      ["literature-provider", plugin.manifest.contributes?.literatureProviders ?? []],
      ["workflow", plugin.manifest.contributes?.workflows ?? []],
    ];
    return groups.flatMap(([type, entries]) => entries.map((contribution) => ({ type, pluginId: plugin.manifest.id, pluginVersion: plugin.manifest.version, displayName: plugin.manifest.displayName, contribution })));
  });
}

/** Read only the declared UI entry of an enabled plugin. */
export async function readEnabledPluginUi(dataDir: string, id: string, version: string): Promise<string | null> {
  const installed = (await listInstalledPlugins(dataDir)).find((plugin) => plugin.enabled && plugin.compatibility?.compatible !== false && plugin.manifest.id === id && plugin.manifest.version === version);
  if (!installed) return null;
  const entries = new Set((installed.manifest.contributes?.previewers ?? []).map((previewer) => previewer.entry).filter(Boolean));
  // Multi-entry preview plugins retain a conventional UI route for legacy
  // consumers; individual preview hosts always use their declared entry.
  const entry = entries.has("ui/index.html") ? "ui/index.html" : entries.size === 1 ? [...entries][0]! : null;
  if (!entry) return null;
  const root = path.resolve(installedVersionPath(dataDir, installed.manifest));
  const target = path.resolve(root, entry);
  if (!target.startsWith(`${root}${path.sep}`)) return null;
  try { return await fs.readFile(target, "utf8"); } catch { return null; }
}

export async function readEnabledPluginAsset(dataDir: string, id: string, version: string, asset: string): Promise<Buffer | null> {
  const installed = (await listInstalledPlugins(dataDir)).find((plugin) => plugin.enabled && plugin.compatibility?.compatible !== false && plugin.manifest.id === id && plugin.manifest.version === version);
  if (!installed || !isSafePluginPath(asset) || asset === "manifest.json") return null;
  const root = path.resolve(installedVersionPath(dataDir, installed.manifest));
  const target = path.resolve(root, asset);
  if (!target.startsWith(`${root}${path.sep}`)) return null;
  try { return await fs.readFile(target); } catch { return null; }
}
