/** Controlled local neuroscience preview worker.
 *
 * This intentionally returns bounded, derived JSON only. The browser plugin
 * never gets a Python capability or an arbitrary filesystem handle.
 */
import { spawn } from "node:child_process";

export type NeuroPreview = {
  format: "FIF" | "NWB" | "SNIRF";
  channels?: string[];
  samplingRateHz?: number;
  durationSeconds?: number;
  samples?: number[][];
  metadata: Record<string, string | number | string[]>;
  limitations: string[];
};

const SCRIPT = String.raw`
import json, sys
import numpy as np

path = sys.argv[1]
suffix = path.lower()
def bounded(data, maximum=4000, channels=8):
    data = np.asarray(data)[:channels]
    step = max(1, int(np.ceil(data.shape[-1] / maximum)))
    return data[..., ::step].astype(float).tolist()

if suffix.endswith('.fif'):
    import mne
    raw = mne.io.read_raw_fif(path, preload=False, verbose='ERROR')
    n = min(len(raw.ch_names), 8)
    step = max(1, int(np.ceil(raw.n_times / 4000)))
    data = raw.get_data(picks=list(range(n)), start=0, stop=raw.n_times)[:, ::step]
    result = {'format':'FIF','channels':raw.ch_names[:n],'samplingRateHz':float(raw.info['sfreq']),
      'durationSeconds':round(raw.n_times/raw.info['sfreq'], 4),'samples':data.astype(float).tolist(),
      'metadata':{'channelCount':len(raw.ch_names),'annotations':len(raw.annotations),'previewChannels':n},
      'limitations':['Derived waveform is downsampled to at most 4,000 points; use analysis tools for full-resolution data.']}
elif suffix.endswith('.nwb'):
    from pynwb import NWBHDF5IO
    with NWBHDF5IO(path, 'r', load_namespaces=True) as io:
        nwb=io.read(); series=next(iter(nwb.acquisition.values()), None)
        result={'format':'NWB','metadata':{'identifier':nwb.identifier,'sessionDescription':nwb.session_description,
          'acquisitions':list(nwb.acquisition.keys()),'processingModules':list(nwb.processing.keys())},
          'limitations':['First numeric acquisition only; ROI/image collections require a dedicated viewer.']}
        if series is not None and hasattr(series, 'data'):
            values=np.asarray(series.data[:]); data=values if values.ndim>1 else values[None,:]
            result.update({'channels':[getattr(series,'name','acquisition')], 'samplingRateHz':float(getattr(series,'rate',0) or 0),
              'durationSeconds':round(data.shape[-1]/float(getattr(series,'rate',1) or 1),4), 'samples':bounded(data)})
elif suffix.endswith('.snirf'):
    import h5py
    with h5py.File(path,'r') as f:
        d=f['nirs/data1']; values=np.asarray(d['dataTimeSeries'][:]).T; times=np.asarray(d['time'][:]); rate=float(1/np.median(np.diff(times))) if len(times)>1 else 0
        result={'format':'SNIRF','channels':[f'Measurement {i+1}' for i in range(values.shape[0])], 'samplingRateHz':rate,
          'durationSeconds':round(float(times[-1]-times[0]),4) if len(times)>1 else 0, 'samples':bounded(values),
          'metadata':{'measurements':values.shape[0],'samples':values.shape[1],'formatVersion':f['formatVersion'][()].decode() if hasattr(f['formatVersion'][()],'decode') else str(f['formatVersion'][()])},
          'limitations':['Signal is raw SNIRF data; optical-density/HbO/HbR conversion is not applied.']}
else: raise ValueError('Unsupported neuro worker format')
print(json.dumps(result, default=str, allow_nan=False))
`;

export async function runNeuroPreview(file: string, timeoutMs = 15_000): Promise<NeuroPreview> {
  return new Promise((resolve, reject) => {
    const child = spawn("python3", ["-c", SCRIPT, file], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("neuro preview worker timed out")); }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk; });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`neuro preview worker failed: ${stderr.trim() || code}`));
      try { resolve(JSON.parse(stdout) as NeuroPreview); } catch { reject(new Error("neuro preview worker returned invalid JSON")); }
    });
  });
}
