import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TraceGraph, TraceNode } from "@brainpilot/protocol";
import { TraceDocumentV2Schema } from "@brainpilot/protocol";
import { GraphOfTrace } from "../trace.js";

function legacyNode(id: string, createdAt: string, parents: TraceNode["parents"] = []): TraceNode {
  return {
    id,
    title: id,
    type: "task",
    status: "completed",
    parents,
    artifacts: [],
    parentIds: parents.map((parent) => parent.id),
    childIds: [],
    createdAt,
    updatedAt: createdAt,
    toolCalls: [],
  };
}

function v1Graph(): TraceGraph {
  const a = legacyNode("a", "2026-01-01T00:00:00.000Z");
  const b = legacyNode("b", "2026-01-01T00:01:00.000Z", [{ id: "a", relation: "depends_on" }]);
  const c = legacyNode("c", "2026-01-01T00:02:00.000Z", [{ id: "b", relation: "delegated" }]);
  const d = legacyNode("d", "2026-01-01T00:03:00.000Z", [{ id: "c", relation: "necessitated_by" }]);
  const e = legacyNode("e", "2026-01-01T00:04:00.000Z", [{ id: "d", relation: "follows" }]);
  const f = legacyNode("f", "2026-01-01T00:05:00.000Z", [{ id: "e", relation: "restored_from" }]);
  return { meta: { sessionId: "s", createdAt: "2026-01-01T00:00:00.000Z" }, nodes: [a, b, c, d, e, f] };
}

describe("TraceGraphV2 storage and migration", () => {
  it("creates one protected session root and uses it as the confirmed fallback parent", () => {
    const graph = new GraphOfTrace("s");
    const initial = graph.getGraphV2();
    const rootId = initial.meta.rootNodeId!;
    expect(initial.nodes).toEqual([
      expect.objectContaining({ id: rootId, type: "session_start", reviewConclusion: "approved", revoked: false, parents: [] }),
    ]);

    const evidence = graph.createNode({ title: "Evidence" });
    const conclusion = graph.createNode({ title: "Conclusion" });
    expect(graph.getNode(evidence.id)?.parentIds).toEqual([rootId]);
    expect(graph.getNode(conclusion.id)?.parentIds).toEqual([rootId]);
    expect(graph.listPendingAuditTargets().some((target) => target.nodeId === rootId)).toBe(false);
    expect(graph.updateNode(rootId, { title: "Changed" })).toBeUndefined();
    expect(graph.review(rootId, "reject", "not allowed", { type: "agent", name: "auditor" })).toBe(false);
    expect(graph.getCausalRollbackPlan(rootId)).toBeUndefined();

    expect(graph.proposeCausalParent(conclusion.id, evidence.id, "The conclusion consumes this evidence.", { type: "agent", name: "trace" })).toBe(true);
    expect(graph.getNode(conclusion.id)?.parentIds).toEqual([rootId]);
    expect(graph.review(conclusion.id, "approve", "Direct evidentiary support confirmed.", { type: "agent", name: "auditor" }, evidence.id)).toBe(true);
    expect(graph.getNode(conclusion.id)?.parentIds).toEqual([evidence.id]);

    expect(graph.review(conclusion.id, "uncertain", "Support is no longer confirmed.", { type: "agent", name: "auditor" }, evidence.id)).toBe(true);
    expect(graph.getNode(conclusion.id)?.parentIds).toEqual([rootId]);
  });

  it("repairs rootless and cyclic canonical V2 data into one root-reachable active DAG", () => {
    const graph = new GraphOfTrace("s");
    graph.load({
      schemaVersion: "2.0",
      revision: 4,
      meta: { sessionId: "s", createdAt: "2026-01-01T00:00:00.000Z" },
      nodes: [
        { id: "a", title: "A", type: "task", status: "completed", toolCalls: [], artifactIds: [], episodeTags: [], records: [], parents: [{ nodeId: "b", conclusion: "confirmed" }], executionResult: "completed", revoked: false, reviewConclusion: "approved" },
        { id: "b", title: "B", type: "task", status: "completed", toolCalls: [], artifactIds: [], episodeTags: [], records: [], parents: [{ nodeId: "a", conclusion: "confirmed" }], executionResult: "completed", revoked: false, reviewConclusion: "approved" },
        { id: "orphan", title: "Orphan", type: "task", status: "completed", toolCalls: [], artifactIds: [], episodeTags: [], records: [], parents: [{ nodeId: "missing", conclusion: "confirmed" }], executionResult: "completed", revoked: false, reviewConclusion: "approved" },
      ],
      dependencies: [], semanticLinks: [], episodes: [], artifacts: [],
    });

    const normalized = graph.getGraphV2();
    const rootId = normalized.meta.rootNodeId!;
    const activeParents = new Map(normalized.nodes.map((node) => [
      node.id,
      node.parents.filter((parent) => parent.conclusion === "confirmed").map((parent) => parent.nodeId),
    ]));
    const reachesRoot = (start: string): boolean => {
      const seen = new Set<string>();
      const visit = (id: string): boolean => {
        if (id === rootId) return true;
        if (seen.has(id)) return false;
        seen.add(id);
        return (activeParents.get(id) ?? []).some(visit);
      };
      return visit(start);
    };
    expect(normalized.nodes.filter((node) => node.id !== rootId).every((node) => reachesRoot(node.id))).toBe(true);
    expect(normalized.nodes.flatMap((node) => node.parents).some((parent) => parent.reason?.includes("confirmed cycle rejected"))).toBe(true);
    expect(graph.getNode("orphan")?.parentIds).toEqual([rootId]);
  });

  it("normalizes V1 in memory without writing, then makes one backup and atomically writes V2 on mutation", async () => {
    const root = await mkdtemp(join(tmpdir(), "bp-trace-v2-"));
    const tracePath = join(root, "trace.json");
    const original = v1Graph();
    await writeFile(tracePath, JSON.stringify(original, null, 2), "utf8");
    const graph = new GraphOfTrace("s", tracePath);
    graph.load(JSON.parse(await readFile(tracePath, "utf8")));

    expect(await readFile(tracePath, "utf8")).toBe(JSON.stringify(original, null, 2));
    await expect(readFile(join(root, "trace.v1.json.bak"), "utf8")).rejects.toThrow();

    const normalized = graph.getGraphV2();
    expect(normalized.schemaVersion).toBe("2.0");
    expect(normalized.revision).toBe(0);
    expect(normalized.nodes.every((node) => Array.isArray(node.parents) && !("parentIds" in node) && !("childIds" in node))).toBe(true);
    expect(normalized.nodes.find((node) => node.id === "b")?.parents).toContainEqual(expect.objectContaining({ nodeId: "a", conclusion: "uncertain" }));
    expect(normalized.dependencies).toEqual(expect.arrayContaining([
      expect.objectContaining({ prerequisiteId: "a", dependentId: "b", origin: "legacy", state: "proposed" }),
      expect.objectContaining({ prerequisiteId: "b", dependentId: "c", origin: "host", state: "active" }),
      expect.objectContaining({ prerequisiteId: "c", dependentId: "d", origin: "legacy", state: "proposed" }),
    ]));
    expect(normalized.semanticLinks).toEqual([]);
    const secondRead = new GraphOfTrace("s");
    secondRead.load(original);
    expect(secondRead.getGraphV2()).toEqual(normalized);

    graph.createNode({ title: "first V2 write" });
    await graph.flush();
    const persisted = JSON.parse(await readFile(tracePath, "utf8")) as Record<string, unknown>;
    expect(persisted.schemaVersion).toBe("2.0");
    expect(JSON.stringify(persisted)).not.toContain('"parentIds"');
    expect(JSON.stringify(persisted)).not.toContain('"childIds"');
    expect(JSON.stringify(persisted)).toContain('"parents"');
    expect(persisted).not.toHaveProperty("dependencies");
    expect(persisted).not.toHaveProperty("semanticLinks");
    expect(TraceDocumentV2Schema.safeParse(persisted).success).toBe(true);
    expect(JSON.parse(await readFile(join(root, "trace.v1.json.bak"), "utf8"))).toEqual(original);

    graph.createNode({ title: "second V2 write" });
    await graph.flush();
    expect(JSON.parse(await readFile(join(root, "trace.v1.json.bak"), "utf8"))).toEqual(original);
    await rm(root, { recursive: true, force: true });
  });

  it("persists the append-only modification log and recovers it after restart", async () => {
    const root = await mkdtemp(join(tmpdir(), "bp-trace-changes-"));
    const tracePath = join(root, "trace.json");
    const graph = new GraphOfTrace("s", tracePath);
    const node = graph.createNode({
      title: "Model ablation",
      changeActor: { type: "agent", name: "trace" },
    });
    graph.review(node.id, "approve", "evidence is sufficient", { type: "agent", name: "auditor" });
    await graph.flush();

    const rawLog = await readFile(join(root, "trace-changes.jsonl"), "utf8");
    expect(rawLog.trim().split("\n")).toHaveLength(2);
    expect(rawLog).toContain('"action":"node_created"');
    expect(rawLog).toContain('"action":"node_reviewed"');
    const logLines = rawLog.trim().split("\n");
    await writeFile(join(root, "trace-changes.jsonl"), `${logLines[0]}\n{torn append\n${logLines[1]}\n`, "utf8");

    const restored = new GraphOfTrace("s", tracePath);
    restored.load(JSON.parse(await readFile(tracePath, "utf8")));
    await restored.recoverChanges();
    expect(restored.getChanges()).toEqual([
      expect.objectContaining({ action: "node_created", actor: { type: "agent", name: "trace" } }),
      expect.objectContaining({ action: "node_reviewed", actor: { type: "agent", name: "auditor" } }),
    ]);
    await rm(root, { recursive: true, force: true });
  });

  it("re-evaluates confidence on every Trace update and rejects stale audit writes", () => {
    const graph = new GraphOfTrace("s");
    const node = graph.createNode({
      title: "Model ablation",
      confidence: "low",
      confidenceReason: "Only one incomplete run is available.",
      changeActor: { type: "agent", name: "trace" },
    });
    const firstTarget = graph.listPendingAuditTargets().find((target) => target.nodeId === node.id && !target.parentNodeId)!;

    graph.updateNode(node.id, {
      summary: "Three seeds now agree.",
      confidence: "high",
      confidenceReason: "Three recorded seeds and their checkpoints agree.",
    }, { type: "agent", name: "trace" });

    expect(graph.getNodeV2(node.id)).toMatchObject({
      confidence: "high",
      confidenceReason: "Three recorded seeds and their checkpoints agree.",
      reviewConclusion: "unreviewed",
    });
    expect(graph.review(node.id, "approve", "stale", { type: "agent", name: "auditor" }, undefined, firstTarget.fingerprint)).toBe(false);
    const latestTarget = graph.listPendingAuditTargets().find((target) => target.nodeId === node.id && !target.parentNodeId)!;
    expect(graph.review(node.id, "approve", "records support the node", { type: "agent", name: "auditor" }, undefined, latestTarget.fingerprint)).toBe(true);
    expect(graph.getChanges()).toContainEqual(expect.objectContaining({
      action: "node_updated",
      reason: "Three recorded seeds and their checkpoints agree.",
    }));
  });

  it("recovers an embedded pending change without creating a third journal file", async () => {
    const root = await mkdtemp(join(tmpdir(), "bp-trace-pending-"));
    const tracePath = join(root, "trace.json");
    const pending = {
      id: "change_pending",
      revision: 1,
      actor: { type: "agent", name: "trace" },
      action: "node_created",
      target: { nodeId: "n" },
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    await writeFile(tracePath, JSON.stringify({
      schemaVersion: "2.0",
      revision: 1,
      meta: { sessionId: "s" },
      nodes: [{ id: "n", title: "N", type: "task", status: "completed", toolCalls: [], artifactIds: [], episodeTags: [], parents: [] }],
      episodes: [],
      artifacts: [],
      pendingChanges: [pending],
    }), "utf8");
    const graph = new GraphOfTrace("s", tracePath);
    graph.load(JSON.parse(await readFile(tracePath, "utf8")));
    await graph.recoverChanges();
    expect(graph.getChanges()).toContainEqual(expect.objectContaining({ id: "change_pending" }));
    expect((await readFile(join(root, "trace-changes.jsonl"), "utf8"))).toContain("change_pending");
    expect(JSON.parse(await readFile(tracePath, "utf8"))).not.toHaveProperty("pendingChanges");
    await rm(root, { recursive: true, force: true });
  });

  it("rejects dependency cycles and does not use chronology to reverse the declared direction", () => {
    const graph = new GraphOfTrace("s");
    graph.load({
      meta: { sessionId: "s" },
      nodes: [
        legacyNode("earlier", "2026-01-01T00:00:00.000Z"),
        legacyNode("later", "2026-01-02T00:00:00.000Z"),
      ],
    });
    // No timestamp heuristic: the source remains the prerequisite explicitly supplied.
    expect(graph.addRelation("later", "earlier", "this is an explicit dependency")).toBe(true);
    expect(graph.getNodeV2("earlier")?.parents).toContainEqual(expect.objectContaining({ nodeId: "later", conclusion: "candidate" }));
    expect(graph.getNode("earlier")?.parentIds).not.toContain("later");
    expect(graph.proposeDependency({ prerequisiteId: "earlier", dependentId: "later", origin: "trace" }).ok).toBe(false);
  });

  it("keeps Trace inference low, upgrades only independent reports, and uses rejected tombstones", () => {
    const graph = new GraphOfTrace("s");
    const a = graph.createNode({ title: "A" });
    const b = graph.createNode({ title: "B" });
    const c = graph.createNode({ title: "C" });

    const first = graph.proposeDependency({ prerequisiteId: a.id, dependentId: b.id, origin: "trace", evidence: [{ source: "trace", kind: "trace_inference" }] });
    expect(first.dependency).toMatchObject({ confidence: "low", state: "proposed" });
    const repeated = graph.proposeDependency({ prerequisiteId: a.id, dependentId: b.id, origin: "trace", evidence: [{ source: "trace", kind: "trace_inference" }] });
    expect(repeated.dependency).toMatchObject({ confidence: "low", state: "proposed" });
    graph.proposeDependency({ prerequisiteId: a.id, dependentId: b.id, origin: "agent_report", evidence: [{ source: "expert-one", kind: "report" }] });
    const independent = graph.proposeDependency({ prerequisiteId: a.id, dependentId: b.id, origin: "agent_report", evidence: [{ source: "expert-two", kind: "report" }] });
    expect(independent.dependency).toMatchObject({ confidence: "medium", state: "proposed" });

    const host = graph.proposeDependency({
      prerequisiteId: c.id,
      dependentId: b.id,
      origin: "host",
      evidence: [{ source: "subagent-manager", kind: "delegation", deterministic: true }],
    });
    expect(host.dependency).toMatchObject({ confidence: "high", state: "active" });
    const rejected = graph.decideDependency(host.dependency!.id, "reject", "user declined");
    expect(rejected).toMatchObject({ state: "rejected" });
    expect(graph.proposeDependency({
      prerequisiteId: c.id,
      dependentId: b.id,
      origin: "host",
      evidence: [{ source: "subagent-manager", kind: "delegation", deterministic: true }],
    })).toMatchObject({ ok: false, reason: "dependency was rejected" });
  });

  it("records artifacts without manufacturing causality and allows episode-only curation", () => {
    const graph = new GraphOfTrace("s");
    const producer = graph.createNode({
      title: "producer",
      artifactOutputs: [{ path: "result.csv", type: "data", blobHash: "abc" }],
    });
    const artifact = graph.getGraphV2().artifacts[0]!;
    const consumer = graph.createNode({
      title: "consumer",
      artifactInputs: [{ id: artifact.id, path: artifact.path }],
    });
    const inferred = graph.getGraphV2().dependencies.find((edge) => edge.prerequisiteId === producer.id && edge.dependentId === consumer.id);
    expect(inferred).toBeUndefined();

    const first = graph.createEpisode({ title: "Acquire" });
    const second = graph.createEpisode({ title: "Use" });
    graph.assignEpisode(producer.id, first.id, ["data"]);
    graph.assignEpisode(consumer.id, second.id, ["analysis"]);
    const dependencyCount = graph.getGraphV2().dependencies.length;
    graph.mergeEpisodes(first.id, [second.id]);
    expect(graph.getNodeV2(consumer.id)?.primaryEpisodeId).toBe(first.id);
    expect(graph.getGraphV2().dependencies).toHaveLength(dependencyCount);
    const split = graph.splitEpisode(first.id, [{ title: "Consumer", nodeIds: [consumer.id] }])!;
    expect(graph.getNodeV2(consumer.id)?.primaryEpisodeId).toBe(split[0]!.id);
    expect(graph.getNodeV2(producer.id)?.primaryEpisodeId).toBeUndefined();
    const detail = graph.getNodeDetail(consumer.id)!;
    expect(detail.artifacts).toContainEqual(expect.objectContaining({ id: artifact.id, path: "result.csv" }));
    expect(detail.episode).toMatchObject({ id: split[0]!.id });
  });

  it("keeps Git as evidence only and computes rollback from Auditor-confirmed parents", () => {
    const graph = new GraphOfTrace("s");
    const a = graph.createNode({ title: "A" });
    graph.attachCheckpoint(a.id, {
      id: "cp-a", commitId: "a".repeat(40), status: "ready", capturedAt: "2026-01-01T00:00:00.000Z", skippedCount: 0,
    }, [{ path: "result.txt", status: "added", binary: false, resultBlobId: "1".repeat(40) }]);
    const a2 = graph.createNode({ title: "A2" });
    graph.attachCheckpoint(a2.id, {
      id: "cp-a2", commitId: "b".repeat(40), status: "ready", capturedAt: "2026-01-01T00:01:00.000Z", skippedCount: 0,
    }, [{ path: "a2.txt", status: "added", binary: false, resultBlobId: "2".repeat(40) }]);
    const b = graph.createNode({ title: "B" });
    graph.attachCheckpoint(b.id, {
      id: "cp-b", commitId: "c".repeat(40), status: "ready", capturedAt: "2026-01-01T00:02:00.000Z", skippedCount: 0,
    }, [{ path: "result.txt", status: "modified", binary: false, baseBlobId: "1".repeat(40), resultBlobId: "3".repeat(40) }]);

    expect(graph.getGraphV2().dependencies.find((edge) => edge.prerequisiteId === a.id && edge.dependentId === b.id)).toBeUndefined();
    expect(graph.proposeCausalParent(a2.id, a.id, "same research branch", { type: "agent", name: "trace" })).toBe(true);
    expect(graph.review(a2.id, "approve", "direct continuation", { type: "agent", name: "auditor" }, a.id)).toBe(true);
    expect(graph.proposeCausalParent(b.id, a.id, "Git evidence suggests the result was reused", { type: "agent", name: "trace" })).toBe(true);
    expect(graph.review(b.id, "approve", "confirmed from records and Git evidence", { type: "agent", name: "auditor" }, a.id)).toBe(true);
    expect(graph.getCausalRollbackPlan(a.id)).toEqual({
      affectedNodeIds: [a2.id, b.id],
      checkpointIds: ["cp-a2", "cp-b"],
    });
    expect(graph.getCausalRollbackPlan(a2.id)).toEqual({ affectedNodeIds: [], checkpointIds: [] });
  });
});
