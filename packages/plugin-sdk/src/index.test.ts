import { describe, expect, it } from "vitest";
import { isBrainPilotVersionCompatible, isBrainPilotVersionRange, isPreviewPluginMessage, parsePluginManifest, parsePublishablePluginManifest, previewerExtensions } from "./index.js";

const base = { id: "org.example.viewer", version: "1.0.0", apiVersion: "1", displayName: "Viewer", description: "Example" };

describe("plugin SDK compatibility", () => {
  it("normalizes legacy previewer extensions", () => {
    const manifest = parsePluginManifest({ ...base, kind: "previewer", contributes: { previewers: [{ id: "main", extensions: [".nii"], entry: "ui/index.html" }] } });
    expect(previewerExtensions(manifest!.contributes!.previewers![0]!)).toEqual([".nii"]);
    expect(manifest!.contributes!.previewers![0]!.match?.extensions).toEqual([".nii"]);
  });

  it("preserves future contribution keys while validating previewers", () => {
    const manifest = parsePluginManifest({ ...base, categories: ["visualization"], contributes: { previewers: [{ id: "main", match: { extensions: [".nwb"] }, entry: "ui/index.html" }], futureFeature: [{ id: "future" }] } });
    expect(manifest?.contributes?.futureFeature).toEqual([{ id: "future" }]);
  });

  it("validates RPC and engine versions", () => {
    expect(isPreviewPluginMessage({ type: "preview/ready", rpcVersion: "1", token: "x" })).toBe(true);
    expect(isPreviewPluginMessage({ type: "preview/ready", rpcVersion: "2", token: "x" })).toBe(false);
    expect(isBrainPilotVersionCompatible(">=0.1.0 <1.0.0", "0.2.0")).toBe(true);
    expect(isBrainPilotVersionCompatible(">=0.2.0", "0.1.0")).toBe(false);
    expect(isBrainPilotVersionRange(">=0.1.1 <0.2.0")).toBe(true);
    expect(isBrainPilotVersionRange("latest")).toBe(false);
    expect(parsePublishablePluginManifest(base)).toBeNull();
    expect(parsePublishablePluginManifest({ ...base, engines: { brainpilot: ">=0.1.1 <0.2.0" } })).not.toBeNull();
  });
});
