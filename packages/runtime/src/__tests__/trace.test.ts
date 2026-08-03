/**
 * GraphOfTrace (#79) — onChange emission, chaining, and restore.
 */
import { describe, it, expect } from "vitest";
import { GraphOfTrace } from "../trace.js";
import type { TraceChangeOp } from "../trace.js";
import type { TraceNode } from "@brainpilot/protocol";

describe("GraphOfTrace onChange (#79)", () => {
  it("fires onChange on create / update / relation", () => {
    const events: Array<{ op: TraceChangeOp; id: string }> = [];
    const g = new GraphOfTrace("s", undefined, (op, node) => events.push({ op, id: node.id }));

    const a = g.createNode({ title: "A" });
    const b = g.createNode({ title: "B" });
    g.updateNode(a.id, { status: "completed" });
    g.addRelation(a.id, b.id, "because");

    expect(events).toEqual([
      { op: "created", id: a.id },
      { op: "created", id: b.id },
      { op: "updated", id: a.id },
      { op: "updated", id: b.id }, // addRelation emits on the `to` node
    ]);
  });

  it("createChainedNode no longer manufactures chronology edges", () => {
    const g = new GraphOfTrace("s");
    const first = g.createChainedNode({ title: "root", agent: "principal" });
    const sessionRootId = g.getGraphV2().meta.rootNodeId!;
    expect(first.parentIds).toEqual([sessionRootId]);
    expect(first.metadata?.auto).toBe(true);

    const next = g.createChainedNode({ title: "next", agent: "principal" });
    expect(next.parentIds).toEqual([sessionRootId]);
    expect(g.getNode(first.id)!.childIds).not.toContain(next.id);
  });

  it("getLastNodeId tracks the most recent create", () => {
    const g = new GraphOfTrace("s");
    expect(g.getLastNodeId()).toBeUndefined();
    const a = g.createNode({ title: "A" });
    expect(g.getLastNodeId()).toBe(a.id);
    const b = g.createNode({ title: "B" });
    expect(g.getLastNodeId()).toBe(b.id);
  });

  it("keeps every checkpoint when multiple trace events merge into one node", () => {
    const g = new GraphOfTrace("s");
    const node = g.createNode({ title: "Merged work" });
    const base = { status: "ready" as const, capturedAt: "2026-07-21T00:00:00.000Z", skippedCount: 0 };
    g.attachCheckpoint(node.id, { ...base, id: "c1", commitId: "a" });
    g.attachCheckpoint(node.id, { ...base, id: "c2", commitId: "b" });
    g.attachCheckpoint(node.id, { ...base, id: "c1", commitId: "a2" });
    expect(g.getNode(node.id)?.checkpoints?.map((item) => [item.id, item.commitId])).toEqual([
      ["c1", "a2"],
      ["c2", "b"],
    ]);
  });

  it("keeps a depends_on edge prerequisite→dependent when given correctly", () => {
    const g = new GraphOfTrace("s");
    const survey: TraceNode = {
      id: "survey", title: "survey", type: "task", status: "completed",
      parents: [], artifacts: [], parentIds: [], childIds: [],
      createdAt: "2026-01-01T11:20:18.000Z", updatedAt: "2026-01-01T11:20:18.000Z",
      toolCalls: [],
    };
    const synthesis: TraceNode = { ...survey, id: "synthesis", title: "synthesis", createdAt: "2026-01-01T11:24:55.000Z", updatedAt: "2026-01-01T11:24:55.000Z" };
    g.load({ meta: { sessionId: "s" }, nodes: [survey, synthesis] });

    // Correct direction: survey (earlier) is prerequisite of synthesis (later).
    expect(g.addRelation("survey", "synthesis", "synthesis builds on the survey")).toBe(true);
    expect(g.getNode("synthesis")!.parentIds).not.toContain("survey");
    expect(g.review("synthesis", "approve", "audited", { type: "agent", name: "auditor" }, "survey")).toBe(true);
    expect(g.getNode("synthesis")!.parentIds).toContain("survey");
    expect(g.getNode("survey")!.childIds).toContain("synthesis");
  });

  it("keeps explicit dependency direction and never infers it from chronology", () => {
    const g = new GraphOfTrace("s");
    // Chain: survey -> synthesis -> audit, each created later than the last.
    const mk = (id: string, ts: string): TraceNode => ({
      id, title: id, type: "task", status: "completed",
      parents: [], artifacts: [], parentIds: [], childIds: [],
      createdAt: ts, updatedAt: ts, toolCalls: [],
    });
    g.load({
      meta: { sessionId: "s" },
      nodes: [
        mk("survey", "2026-01-01T11:20:18.000Z"),
        mk("synthesis", "2026-01-01T11:24:55.000Z"),
        mk("audit", "2026-01-01T11:31:22.000Z"),
      ],
    });

    // The caller explicitly states synthesis -> survey. V2 does not use time
    // order as dependency evidence and must not silently reverse it.
    expect(g.addRelation("synthesis", "survey", "synthesis depends on survey")).toBe(true);
    expect(g.review("survey", "approve", "audited", { type: "agent", name: "auditor" }, "synthesis")).toBe(true);
    expect(g.getNode("survey")!.parentIds).toContain("synthesis");
    expect(g.getNode("synthesis")!.childIds).toContain("survey");

    // The second explicit relation is also retained in the requested direction.
    expect(g.addRelation("audit", "synthesis", "audit depends on synthesis")).toBe(true);
    expect(g.review("synthesis", "approve", "audited", { type: "agent", name: "auditor" }, "audit")).toBe(true);
    expect(g.getNode("synthesis")!.parentIds).toContain("audit");
    expect(g.getNode("audit")!.childIds).toContain("synthesis");
  });

  it("does not turn non-causal legacy relations into parents", () => {
    const g = new GraphOfTrace("s");
    const mk = (id: string, ts: string): TraceNode => ({
      id, title: id, type: "task", status: "completed",
      parents: [], artifacts: [], parentIds: [], childIds: [],
      createdAt: ts, updatedAt: ts, toolCalls: [],
    });
    g.load({
      meta: { sessionId: "s" },
      nodes: [mk("early", "2026-01-01T00:00:00.000Z"), mk("late", "2026-01-02T00:00:00.000Z")],
    });
    // A 'parent' edge from the later node is a legitimate hierarchy link; the
    // chronology guard only applies to depends_on and must leave this as-is.
    expect(g.addRelation("late", "early", "hierarchy", "parent")).toBe(true);
    expect(g.getNode("early")!.parentIds).not.toContain("late");
  });

  it("load() tracks the latest node without using it as a causal parent", () => {
    const g = new GraphOfTrace("s");
    const older: TraceNode = {
      id: "n1", title: "older", type: "task", status: "completed",
      parents: [], artifacts: [], parentIds: [], childIds: [],
      createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
      toolCalls: [],
    };
    const newer: TraceNode = { ...older, id: "n2", title: "newer", createdAt: "2026-02-01T00:00:00.000Z" };
    g.load({ meta: { sessionId: "s" }, nodes: [older, newer] });
    expect(g.getLastNodeId()).toBe("n2");
    const chained = g.createChainedNode({ title: "after-restore" });
    expect(chained.parentIds).toEqual([g.getGraphV2().meta.rootNodeId]);
  });
});
