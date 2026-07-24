import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { runNeuroPreview } from "../neuro-preview.js";

const fixtureRoot = resolve(fileURLToPath(new URL("../../../../data/neuro-preview-fixtures/", import.meta.url)));
const fixture = (path: string) => resolve(fixtureRoot, path);

describe("controlled neuroscience preview worker", () => {
  it("returns bounded derived FIF, NWB, and SNIRF previews", async () => {
    const [fif, nwb, snirf] = await Promise.all([
      runNeuroPreview(fixture("electrophysiology/synthetic_eeg_raw.fif")),
      runNeuroPreview(fixture("containers/synthetic_session.nwb")),
      runNeuroPreview(fixture("containers/synthetic_fnirs.snirf")),
    ]);
    expect(fif).toMatchObject({ format: "FIF", channels: expect.arrayContaining(["Fz", "Cz"]), samplingRateHz: 250 });
    expect(fif.samples?.[0]).toHaveLength(1000);
    expect(nwb).toMatchObject({ format: "NWB", metadata: expect.objectContaining({ identifier: "brainpilot-neuro-preview-fixture" }) });
    expect(nwb.samples?.[0]).toHaveLength(500);
    expect(snirf.format).toBe("SNIRF");
    expect(snirf.samplingRateHz).toBeCloseTo(10);
    expect(snirf.samples).toHaveLength(2);
  }, 30_000);
});
