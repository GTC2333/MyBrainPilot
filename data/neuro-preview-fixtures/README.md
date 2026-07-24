# Neuroscience preview fixtures

These files are deliberately tiny, synthetic fixtures for testing the file-preview plugin. They do not contain participant, clinical, or experimental data.

| File | Format | Expected preview |
| --- | --- | --- |
| `bids/sub-01/anat/sub-01_T1w.nii.gz` | NIfTI-1, gzipped | voxel metadata and three orthogonal slices |
| `bids/sub-01/anat/sub-01_T1w.json` | BIDS sidecar | JSON text preview and sidecar discovery |
| `electrophysiology/synthetic_eeg_raw.fif` | MNE-FIF | four EEG traces and two annotations |
| `electrophysiology/synthetic_eeg.edf` | EDF | four EEG traces in a conventional interchange format |
| `electrophysiology/synthetic_eeg.vhdr` plus `.eeg` and `.vmrk` | BrainVision | four EEG traces and two stimulus markers; keep all three files together |
| `containers/synthetic_session.nwb` | NWB/HDF5 | session and acquisition metadata |
| `containers/synthetic_fnirs.snirf` | SNIRF/HDF5 | HDF5 tree and fNIRS metadata |
| `microscopy/synthetic_microscopy.ome.tiff` | OME-TIFF | image metadata and microscopy thumbnail |

Regenerate all binary fixtures with:

```bash
python3 scripts/generate-neuro-preview-fixtures.py
```
