import { describe, expect, it } from "vitest";
import { fileContextPrompt } from "../contexts/fileContext";

describe("file context prompt", () => {
  it("keeps a durable path and serializes active preview focus", () => {
    const prompt = fileContextPrompt([{
      path: "/data/eeg/recording.edf", name: "recording.edf", size: 9280,
      focus: { kind: "time-window", startSeconds: 1.5, endSeconds: 2.5, channels: ["Cz", "Pz"] },
    }]);
    expect(prompt).toContain('path="/data/eeg/recording.edf"');
    expect(prompt).toContain('"startSeconds":1.5');
    expect(prompt).toContain('"channels":["Cz","Pz"]');
  });
});
