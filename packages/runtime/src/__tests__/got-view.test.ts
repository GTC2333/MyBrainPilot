import { describe, expect, it } from "vitest";
import type { TraceGraphV2 } from "@brainpilot/protocol";
import {
  isGotViewMessage,
  makeGotViewExt,
  principalGotViewEnabled,
  renderPrincipalGotView,
} from "../extensions/got-view.js";
import { makeAgentStatusExt } from "../extensions/agent-status.js";

function graph(): TraceGraphV2 {
  return {
    schemaVersion: "2.0",
    revision: 7,
    meta: { sessionId: "s", createdAt: "2026-01-01T00:00:00.000Z" },
    nodes: [
      { id: "a", title: "Collect evidence", type: "task", status: "completed", toolCalls: [], artifactIds: ["artifact-a"], episodeTags: [] },
      { id: "b", title: "Analyze evidence", type: "task", status: "running", toolCalls: [], artifactIds: [], primaryEpisodeId: "episode-1", episodeTags: ["analysis"] },
      { id: "c", title: "Failed alternative", type: "task", status: "error", toolCalls: [], artifactIds: [], episodeTags: [], errorMessage: "input missing" },
    ],
    dependencies: [
      { id: "active", prerequisiteId: "a", dependentId: "b", origin: "host", confidence: "high", state: "active", evidence: [{ source: "registry", kind: "artifact_producer_consumer", deterministic: true }] },
      { id: "candidate", prerequisiteId: "b", dependentId: "c", origin: "trace", confidence: "low", state: "proposed", reason: "possible follow-up", evidence: [{ source: "trace", kind: "trace_inference" }] },
    ],
    semanticLinks: [
      { id: "supersede", fromId: "b", toId: "c", type: "supersedes" },
    ],
    episodes: [{ id: "episode-1", title: "Analysis" }],
    artifacts: [{ id: "artifact-a", producerNodeId: "a", path: "evidence.csv", kind: "data", exists: "present", verificationStatus: "reserved", role: "output", createdAt: "2026-01-01T00:00:00.000Z" }],
  };
}

describe("deterministic Principal GoT view", () => {
  it("is byte-identical for one revision and stays within its configured budget", () => {
    const first = renderPrincipalGotView(graph(), 800);
    const second = renderPrincipalGotView(graph(), 800);
    expect(first).toEqual(second);
    expect(first.text).toMatch(/^<got_view revision="7">/);
    expect(first.text).toContain("Edge legend:");
    expect(first.text).toContain("Episode overview:");
    expect(first.text).toContain("Official spine:");
    expect(first.text).toContain("Frontier / blockers:");
    expect(first.text).toContain("Failures / superseded nodes:");
    expect(first.text).toContain("Unresolved proposed dependencies:");
    expect(first.text).toContain("Recent artifacts:");
    expect(first.text).toContain("Omitted:");
    expect(first.text).toContain("</got_view>");
    expect(first.estimatedTokens).toBeLessThanOrEqual(800);

    const bounded = renderPrincipalGotView(graph(), 180);
    expect(bounded.estimatedTokens).toBeLessThanOrEqual(180);
    const tiny = renderPrincipalGotView(graph(), 32);
    expect(tiny.estimatedTokens).toBeLessThanOrEqual(32);
    expect(tiny.text).toMatch(/^<got_view revision="7">/);
  });

  it("strips stale tagged views from copied context and appends exactly one non-persistent tail", () => {
    let handler: ((event: { messages: Array<{ role: string; content: Array<{ type: string; text?: string }> }> }) => { messages: Array<{ role: string; content: Array<{ type: string; text?: string }> }> } | void) | undefined;
    const pi = {
      on(event: "context", callback: typeof handler) {
        expect(event).toBe("context");
        handler = callback;
      },
    };
    const injected: Array<{ revision: number; estimatedTokens: number }> = [];
    makeGotViewExt({ getGraph: graph, maxTokens: 800, onInjected: (view) => injected.push(view) })(pi);
    const original = [
      { role: "user", content: [{ type: "text", text: "actual user request" }] },
      { role: "user", content: [{ type: "text", text: '<got_view revision="1">\nstale\n</got_view>' }] },
    ];
    const first = handler!({ messages: original })!;
    const taggedFirst = first.messages.filter(isGotViewMessage);
    expect(taggedFirst).toHaveLength(1);
    expect(first.messages.at(-1)).toEqual(taggedFirst[0]);
    expect(first.messages.at(-1)?.content[0]?.text).toContain('revision="7"');
    // The context extension returned a replacement; it never modifies history.
    expect(original).toHaveLength(2);
    expect(original[1]?.content[0]?.text).toContain('revision="1"');

    const second = handler!({ messages: first.messages })!;
    expect(second.messages.filter(isGotViewMessage)).toHaveLength(1);
    expect(second.messages.at(-1)?.content[0]?.text).toBe(first.messages.at(-1)?.content[0]?.text);
    expect(injected).toEqual([
      expect.objectContaining({ revision: 7 }),
      expect.objectContaining({ revision: 7 }),
    ]);
  });

  it("remains the tail when the later live-status extension refreshes", () => {
    type Context = { messages: Array<{ role: string; content: Array<{ type: string; text?: string }> }> };
    const handlers: Array<(event: Context) => { messages: Context["messages"] } | void> = [];
    const pi = { on: (_event: "context", handler: (event: Context) => { messages: Context["messages"] } | void) => handlers.push(handler) };
    makeGotViewExt({ getGraph: graph })(pi);
    makeAgentStatusExt({ renderStatus: () => "<internal_agent_status>\nlive\n</internal_agent_status>" })(pi);
    let context: Context = { messages: [{ role: "user", content: [{ type: "text", text: "task" }] }] };
    for (const handler of handlers) context = handler(context) ?? context;
    expect(context.messages.filter(isGotViewMessage)).toHaveLength(1);
    expect(context.messages.at(-1)?.content[0]?.text).toMatch(/^<got_view revision="7">/);
    expect(context.messages.at(-2)?.content[0]?.text).toMatch(/^<internal_agent_status>/);
  });

  it("honors the Principal kill switch", () => {
    expect(principalGotViewEnabled({ BP_GOT_PRINCIPAL_VIEW: "0" })).toBe(false);
    expect(principalGotViewEnabled({ BP_GOT_PRINCIPAL_VIEW: "1" })).toBe(true);
  });
});
