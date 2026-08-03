import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import {
  configurePluginService,
  connectPluginService,
  queryKnowledgeService,
  searchLiteratureService,
  setLiteratureSubscription,
  setPluginServiceEnabled,
} from "../src/plugin-services.js";
import type { Orchestrator, RuntimeHandle } from "../src/orchestrator.js";

const orchestrator = (): Orchestrator => ({ ensureRuntime: async (): Promise<RuntimeHandle> => ({ baseUrl: "http://runtime.test" }), health: async () => true, stopRuntime: async () => {} });

function serviceFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const target = String(url);
  if (target.endsWith("/health")) return Promise.resolve(Response.json({ status: "ok" }));
  if (target.endsWith("/capabilities")) return Promise.resolve(Response.json({ protocolVersion: "1", citations: true }));
  if (target.endsWith("/query") && init?.method === "POST") return Promise.resolve(Response.json([{ text: "Hippocampal evidence", score: 0.9, citation: { id: "paper-1", title: "A study", url: "https://example.test/paper-1" } }]));
  if (target.endsWith("/search") && init?.method === "POST") return Promise.resolve(Response.json([{ abstract: "An abstract", citation: { id: "paper-2", title: "Another study" } }]));
  return Promise.resolve(new Response("missing", { status: 404 }));
}

describe("plugin-backed service connections", () => {
  it("connects and queries an enabled knowledge service", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "bp-knowledge-service-"));
    const app = createApp({ orchestrator: orchestrator(), dataDir, serveWeb: false });
    await app.request("/api/plugins/install", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "org.brainpilot.brain-atlas-knowledge" }) });
    const configured = await configurePluginService(dataDir, "org.brainpilot.brain-atlas-knowledge", "atlas-basics", "https://knowledge.example.test/");
    expect(configured.status).toBe("disconnected");
    expect((await connectPluginService(dataDir, configured.pluginId, configured.contributionId, serviceFetch as typeof fetch)).status).toBe("connected");
    await setPluginServiceEnabled(dataDir, configured.pluginId, configured.contributionId, true);
    const results = await queryKnowledgeService(dataDir, configured.pluginId, configured.contributionId, { query: "hippocampus" }, serviceFetch as typeof fetch);
    expect(results[0]?.citation).toEqual(expect.objectContaining({ id: "paper-1", title: "A study" }));
  });

  it("requires a literature subscription before connecting", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "bp-literature-service-"));
    const app = createApp({ orchestrator: orchestrator(), dataDir, serveWeb: false });
    await app.request("/api/plugins/install", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "org.brainpilot.neuroscience-literature" }) });
    const configured = await configurePluginService(dataDir, "org.brainpilot.neuroscience-literature", "sample-papers", "https://literature.example.test");
    await expect(connectPluginService(dataDir, configured.pluginId, configured.contributionId, serviceFetch as typeof fetch)).rejects.toThrow(/subscribed/);
    await setLiteratureSubscription(dataDir, configured.pluginId, configured.contributionId, true);
    const connected = await connectPluginService(dataDir, configured.pluginId, configured.contributionId, serviceFetch as typeof fetch);
    expect(connected.subscription).toBe("connected");
    expect((await setPluginServiceEnabled(dataDir, configured.pluginId, configured.contributionId, true)).subscription).toBe("enabled");
    expect((await searchLiteratureService(dataDir, configured.pluginId, configured.contributionId, { query: "memory" }, serviceFetch as typeof fetch))[0]?.citation.id).toBe("paper-2");
  });
});
