import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { comparePluginVersions, parsePluginManifest } from "../src/plugins.js";
import type { Orchestrator, RuntimeHandle } from "../src/orchestrator.js";

function orchestrator(): Orchestrator {
  return {
    ensureRuntime: async (): Promise<RuntimeHandle> => ({ baseUrl: "http://runtime.test" }),
    health: async () => true,
    stopRuntime: async () => {},
  };
}

const nifti = {
  id: "org.brainpilot.nifti-viewer",
  version: "1.0.0",
  apiVersion: "1",
  displayName: "NIfTI Viewer",
  description: "Read-only preview for NIfTI neuroimaging files.",
  kind: "previewer",
  permissions: ["read:workspace", "compute:worker"],
  contributes: {
    previewers: [{ id: "nifti", extensions: [".nii", ".nii.gz"], priority: 100, mode: "readonly", entry: "ui/index.html" }],
  },
};

describe("plugin marketplace control plane", () => {
  it("orders stable and prerelease plugin versions", () => {
    expect(comparePluginVersions("0.2.0", "0.1.9")).toBeGreaterThan(0);
    expect(comparePluginVersions("1.0.0", "1.0.0-beta.2")).toBeGreaterThan(0);
    expect(comparePluginVersions("1.0.0-beta.10", "1.0.0-beta.2")).toBeGreaterThan(0);
  });

  it("rejects manifests with unsupported permissions or malformed extensions", () => {
    expect(parsePluginManifest({ ...nifti, permissions: ["root"] })).toBeNull();
    expect(parsePluginManifest({ ...nifti, contributes: { previewers: [{ id: "nifti", extensions: ["nii"], entry: "ui/index.html" }] } })).toBeNull();
  });

  it("lists a curated marketplace and installs/enables/uninstalls metadata", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "bp-plugins-"));
    await mkdir(path.join(dataDir, "plugins"), { recursive: true });
    const bundle = Buffer.from(JSON.stringify({ manifest: nifti, files: [{ path: "ui/index.html", contentBase64: Buffer.from("<main>NIfTI</main>").toString("base64") }] }));
    await writeFile(path.join(dataDir, "plugins", "nifti.bundle.json"), bundle);
    await writeFile(path.join(dataDir, "plugins", "marketplace.json"), JSON.stringify({
      plugins: [{ manifest: nifti, publisher: "BrainPilot", verified: true, artifact: { url: "nifti.bundle.json", sha256: createHash("sha256").update(bundle).digest("hex") } }],
    }));
    const app = createApp({ orchestrator: orchestrator(), dataDir, serveWeb: false });

    const market = await app.request("/api/plugins/marketplace");
    expect(market.status).toBe(200);
    expect(await market.json()).toEqual(expect.arrayContaining([expect.objectContaining({ publisher: "BrainPilot", manifest: expect.objectContaining({ id: nifti.id }) })]));

    const install = await app.request("/api/plugins/install", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: nifti.id }),
    });
    expect(install.status).toBe(201);
    expect(await install.json()).toEqual(expect.objectContaining({ enabled: false, verified: true }));
    expect(await readFile(path.join(dataDir, "plugins", "installed", nifti.id, nifti.version, "ui", "index.html"), "utf8")).toBe("<main>NIfTI</main>");

    const enable = await app.request(`/api/plugins/${nifti.id}/enabled`, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: true }),
    });
    expect(enable.status).toBe(200);
    expect(await enable.json()).toEqual(expect.objectContaining({ enabled: true }));

    const installed = await app.request("/api/plugins/installed");
    expect(await installed.json()).toEqual([expect.objectContaining({ manifest: expect.objectContaining({ id: nifti.id }), enabled: true })]);

    expect((await app.request(`/api/plugins/${nifti.id}`, { method: "DELETE" })).status).toBe(204);
    expect(await (await app.request("/api/plugins/installed")).json()).toEqual([]);
  });

  it("installs the built-in NIfTI viewer and serves UI only while enabled", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "bp-nifti-plugin-"));
    const app = createApp({ orchestrator: orchestrator(), dataDir, serveWeb: false });
    const id = "org.brainpilot.nifti-viewer";

    const market = await (await app.request("/api/plugins/marketplace")).json() as Array<{ manifest: { id: string; version: string } }>;
    const entry = market.find((item) => item.manifest.id === id);
    expect(entry).toBeDefined();
    const version = entry!.manifest.version;

    expect((await app.request(`/api/plugins/${id}/${version}/ui`)).status).toBe(404);
    expect((await app.request("/api/plugins/install", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }),
    })).status).toBe(201);
    expect((await app.request(`/api/plugins/${id}/${version}/ui`)).status).toBe(404);
    expect((await app.request(`/api/plugins/${id}/enabled`, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: true }),
    })).status).toBe(200);

    const previewers = await (await app.request("/api/plugins/enabled-previewers")).json() as Array<{ pluginId: string; previewer: { match: { extensions: string[] } } }>;
    expect(previewers).toEqual(expect.arrayContaining([
      expect.objectContaining({ pluginId: id, previewer: expect.objectContaining({ match: { extensions: [".nii", ".nii.gz"] } }) }),
      expect.objectContaining({ pluginId: id, previewer: expect.objectContaining({ match: { extensions: [".edf", ".vhdr", ".eeg", ".vmrk"] } }) }),
      expect.objectContaining({ pluginId: id, previewer: expect.objectContaining({ id: "worker-neuro", entry: "ui/worker.html" }) }),
    ]));
    const ui = await app.request(`/api/plugins/${id}/${version}/ui`);
    expect(ui.status).toBe(200);
    expect(ui.headers.get("content-security-policy")).toContain("connect-src 'none'");
    expect(await ui.text()).toContain("Neuroscience Data Viewer");
    expect((await app.request(`/api/plugins/${id}/${version}/assets/ui/index.html`)).status).toBe(200);
  });

  it("updates and rolls back an official plugin without losing its enabled state", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "bp-plugin-update-"));
    const app = createApp({ orchestrator: orchestrator(), dataDir, serveWeb: false });
    const id = "org.brainpilot.nifti-viewer";

    const market = await (await app.request("/api/plugins/marketplace")).json() as Array<{ manifest: { id: string; version: string }; releases: Array<{ version: string; releaseNotes: string }> }>;
    const entry = market.find((item) => item.manifest.id === id)!;
    expect(entry.manifest.version).toBe("0.6.0");
    expect(entry.releases.map((release) => release.version)).toEqual(["0.6.0", "0.5.0", "0.4.0", "0.3.0", "0.2.0", "0.1.0"]);

    expect((await app.request("/api/plugins/install", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, version: "0.1.0" }),
    })).status).toBe(201);
    await app.request(`/api/plugins/${id}/enabled`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: true }) });

    const updates = await (await app.request("/api/plugins/updates")).json() as Array<{ pluginId: string; currentVersion: string; latestVersion: string; updateAvailable: boolean }>;
    expect(updates).toContainEqual(expect.objectContaining({ pluginId: id, currentVersion: "0.1.0", latestVersion: "0.6.0", updateAvailable: true }));

    const update = await app.request(`/api/plugins/${id}/update`, { method: "POST" });
    expect(update.status).toBe(200);
    expect(await update.json()).toEqual(expect.objectContaining({ activeVersion: "0.6.0", previousVersion: "0.1.0", enabled: true }));
    expect(await (await app.request(`/api/plugins/${id}/0.6.0/assets/ui/index.html`)).text()).toContain("v0.6.0");
    expect((await app.request(`/api/plugins/${id}/0.1.0/assets/ui/index.html`)).status).toBe(404);

    const rollback = await app.request(`/api/plugins/${id}/rollback`, { method: "POST" });
    expect(rollback.status).toBe(200);
    expect(await rollback.json()).toEqual(expect.objectContaining({ activeVersion: "0.1.0", previousVersion: "0.6.0", enabled: true }));
    expect(await (await app.request(`/api/plugins/${id}/0.1.0/assets/ui/index.html`)).text()).toContain("v0.1.0");
  });

  it("runs one minimal contribution for every built-in plugin type", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "bp-all-plugin-types-"));
    const app = createApp({ orchestrator: orchestrator(), dataDir, serveWeb: false });
    const ids = [
      "org.brainpilot.nifti-viewer",
      "org.brainpilot.research-methods-skill",
      "org.brainpilot.brain-atlas-knowledge",
      "org.brainpilot.research-dashboard",
      "org.brainpilot.neuroscience-literature",
      "org.brainpilot.reproducible-workflow",
    ];
    const market = await (await app.request("/api/plugins/marketplace")).json() as Array<{ manifest: { id: string }; status?: string }>;
    expect(market.find((entry) => entry.manifest.id === "org.brainpilot.nifti-viewer")?.status).toBeUndefined();
    expect(market.filter((entry) => entry.status === "test").map((entry) => entry.manifest.id).sort()).toEqual(ids.slice(1).sort());
    for (const id of ids) {
      expect((await app.request("/api/plugins/install", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) })).status).toBe(201);
      expect((await app.request(`/api/plugins/${id}/enabled`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: true }) })).status).toBe(200);
    }
    const apps = await (await app.request("/api/plugins/enabled-apps")).json() as Array<{ type: string; contribution: { entry: string } }>;
    expect(new Set(apps.map((app) => app.type))).toEqual(new Set(["knowledge-base", "ui-panel", "literature-provider", "workflow"]));
    for (const appEntry of apps) expect(appEntry.contribution.entry).toBe("ui/index.html");
    // One plugin owns browser-native and worker-derived format families.
    expect((await (await app.request("/api/plugins/enabled-previewers")).json() as unknown[]).length).toBe(4);
    const skill = await readFile(path.join(dataDir, "bp_template", "skills-router", "99_Marketplace", "org.brainpilot.research-methods-skill", "reproducibility-checklist", "SKILL.md"), "utf8");
    expect(skill).toContain("name: reproducibility-checklist");
  });
});
