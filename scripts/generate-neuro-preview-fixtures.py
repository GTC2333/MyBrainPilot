#!/usr/bin/env python3
"""Generate tiny, synthetic neuroscience files for preview integration tests.

All values are procedurally generated and contain no participant data. The
fixtures are intentionally small enough to keep in the repository.
"""
from __future__ import annotations

import gzip
import struct
from datetime import datetime, timezone
from pathlib import Path

import h5py
import mne
import numpy as np
from PIL import Image
from pynwb import NWBHDF5IO, NWBFile, TimeSeries


ROOT = Path(__file__).resolve().parents[1] / "data" / "neuro-preview-fixtures"


def write_nifti(path: Path) -> None:
    """Write a minimal NIfTI-1 single-volume float32 image without nibabel."""
    shape = (24, 24, 16)
    x, y, z = np.indices(shape)
    data = np.exp(-((x - 12) ** 2 + (y - 12) ** 2 + (z - 8) ** 2) / 36).astype("<f4")
    header = bytearray(348)
    struct.pack_into("<i", header, 0, 348)
    struct.pack_into("<8h", header, 40, 3, *shape, 1, 1, 1, 1)
    struct.pack_into("<h", header, 70, 16)  # float32
    struct.pack_into("<h", header, 72, 32)
    struct.pack_into("<8f", header, 76, 1.0, 2.0, 2.0, 2.5, 1.0, 1.0, 1.0, 1.0)
    struct.pack_into("<f", header, 108, 352.0)
    header[123] = 2  # millimetres
    struct.pack_into("<h", header, 254, 1)  # sform_code
    struct.pack_into("<4f", header, 280, 2.0, 0.0, 0.0, -24.0)
    struct.pack_into("<4f", header, 296, 0.0, 2.0, 0.0, -24.0)
    struct.pack_into("<4f", header, 312, 0.0, 0.0, 2.5, -20.0)
    header[344:348] = b"n+1\x00"
    with gzip.open(path, "wb") as file:
        file.write(header)
        file.write(b"\x00\x00\x00\x00")
        file.write(data.tobytes(order="F"))


def write_fif(path: Path) -> None:
    sampling_rate = 250.0
    time = np.arange(0, 4, 1 / sampling_rate)
    data = np.vstack([
        15e-6 * np.sin(2 * np.pi * 10 * time),
        12e-6 * np.sin(2 * np.pi * 12 * time + 0.3),
        8e-6 * np.sin(2 * np.pi * 4 * time),
        4e-6 * np.cos(2 * np.pi * 1 * time),
    ])
    info = mne.create_info(["Fz", "Cz", "Pz", "Oz"], sampling_rate, ["eeg"] * 4)
    raw = mne.io.RawArray(data, info, verbose="ERROR")
    raw.set_annotations(mne.Annotations(onset=[1.0, 2.5], duration=[0.0, 0.0], description=["stimulus/A", "stimulus/B"]))
    raw.save(path, overwrite=True, verbose="ERROR")


def eeg_signal() -> tuple[list[str], float, np.ndarray]:
    """Return four synthetic EEG channels in microvolts, 4 seconds at 250 Hz."""
    sampling_rate = 250.0
    time = np.arange(0, 4, 1 / sampling_rate)
    return ["Fz", "Cz", "Pz", "Oz"], sampling_rate, np.vstack([
        15 * np.sin(2 * np.pi * 10 * time),
        12 * np.sin(2 * np.pi * 12 * time + 0.3),
        8 * np.sin(2 * np.pi * 4 * time),
        4 * np.cos(2 * np.pi * 1 * time),
    ])


def fixed(value: str, width: int) -> bytes:
    return value[:width].ljust(width).encode("ascii")


def write_edf(path: Path) -> None:
    """Write a basic EDF file using 16-bit samples (no external EDF writer)."""
    channels, sampling_rate, data = eeg_signal()
    number_of_records, seconds_per_record = 4, 1
    samples_per_record = int(sampling_rate)
    n_signals = len(channels)
    header_bytes = 256 + n_signals * 256
    header = b"".join([
        fixed("0", 8), fixed("Synthetic EEG", 80), fixed("BrainPilot preview", 80),
        fixed("01.01.26", 8), fixed("00.00.00", 8), fixed(str(header_bytes), 8),
        fixed("", 44), fixed(str(number_of_records), 8), fixed(str(seconds_per_record), 8), fixed(str(n_signals), 4),
        b"".join(fixed(name, 16) for name in channels),
        b"".join(fixed("", 80) for _ in channels),
        b"".join(fixed("uV", 8) for _ in channels),
        b"".join(fixed("-100", 8) for _ in channels),
        b"".join(fixed("100", 8) for _ in channels),
        b"".join(fixed("-32768", 8) for _ in channels),
        b"".join(fixed("32767", 8) for _ in channels),
        b"".join(fixed("synthetic", 80) for _ in channels),
        b"".join(fixed(str(samples_per_record), 8) for _ in channels),
        b"".join(fixed("", 32) for _ in channels),
    ])
    assert len(header) == header_bytes
    digital = np.clip(np.rint(data * 32767 / 100), -32768, 32767).astype("<i2")
    with path.open("wb") as file:
        file.write(header)
        for record in range(number_of_records):
            start, end = record * samples_per_record, (record + 1) * samples_per_record
            for channel in digital:
                file.write(channel[start:end].tobytes())


def write_brainvision(directory: Path) -> None:
    """Write a compact valid BrainVision header, marker, and multiplexed data set."""
    channels, sampling_rate, data = eeg_signal()
    eeg_path = directory / "synthetic_eeg.eeg"
    vhdr_path = directory / "synthetic_eeg.vhdr"
    vmrk_path = directory / "synthetic_eeg.vmrk"
    data.T.astype("<f4").tofile(eeg_path)
    channel_lines = "\n".join(f"Ch{index}={name},,1,uV" for index, name in enumerate(channels, start=1))
    vhdr_path.write_text(
        "Brain Vision Data Exchange Header File Version 1.0\n\n"
        "[Common Infos]\n"
        f"DataFile={eeg_path.name}\nMarkerFile={vmrk_path.name}\nDataFormat=BINARY\nDataOrientation=MULTIPLEXED\n"
        f"NumberOfChannels={len(channels)}\nSamplingInterval={int(1_000_000 / sampling_rate)}\n\n"
        "[Binary Infos]\nBinaryFormat=IEEE_FLOAT_32\n\n[Channel Infos]\n"
        f"{channel_lines}\n",
        encoding="utf-8",
    )
    vmrk_path.write_text(
        "Brain Vision Data Exchange Marker File, Version 1.0\n\n"
        "[Common Infos]\n"
        f"DataFile={eeg_path.name}\n\n[Marker Infos]\n"
        "Mk1=Stimulus,S  1,251,1,0\nMk2=Stimulus,S  2,626,1,0\n",
        encoding="utf-8",
    )


def write_nwb(path: Path) -> None:
    nwb = NWBFile(
        session_description="Synthetic preview fixture; no participant data.",
        identifier="brainpilot-neuro-preview-fixture",
        session_start_time=datetime(2026, 1, 1, tzinfo=timezone.utc),
    )
    time = np.arange(500) / 100.0
    nwb.add_acquisition(TimeSeries(
        name="synthetic_voltage",
        data=(20e-6 * np.sin(2 * np.pi * 8 * time)).astype("float32"),
        unit="volts",
        rate=100.0,
        description="Synthetic 8 Hz signal for preview testing.",
    ))
    with NWBHDF5IO(path, "w") as io:
        io.write(nwb)


def write_snirf(path: Path) -> None:
    time = np.arange(100, dtype="float64") / 10.0
    with h5py.File(path, "w") as file:
        file.create_dataset("formatVersion", data=np.bytes_("1.1"))
        nirs = file.create_group("nirs")
        metadata = nirs.create_group("metaDataTags")
        metadata.create_dataset("LengthUnit", data=np.bytes_("mm"))
        metadata.create_dataset("TimeUnit", data=np.bytes_("s"))
        probe = nirs.create_group("probe")
        probe.create_dataset("sourcePos3D", data=np.array([[0.0, 0.0, 0.0]]))
        probe.create_dataset("detectorPos3D", data=np.array([[30.0, 0.0, 0.0]]))
        probe.create_dataset("wavelengths", data=np.array([760.0, 850.0]))
        data = nirs.create_group("data1")
        data.create_dataset("time", data=time)
        data.create_dataset("dataTimeSeries", data=np.column_stack([np.sin(time), np.cos(time)]).astype("float32"))
        for index, wavelength in enumerate((1, 2), start=1):
            measurement = data.create_group(f"measurementList{index}")
            measurement.create_dataset("sourceIndex", data=1)
            measurement.create_dataset("detectorIndex", data=1)
            measurement.create_dataset("wavelengthIndex", data=wavelength)
            measurement.create_dataset("dataType", data=1)
            measurement.create_dataset("dataTypeIndex", data=1)


def write_ome_tiff(path: Path) -> None:
    y, x = np.indices((96, 96))
    pixels = (255 * np.exp(-((x - 48) ** 2 + (y - 48) ** 2) / 420)).astype("uint8")
    ome_xml = """<?xml version=\"1.0\" encoding=\"UTF-8\"?>
<OME xmlns=\"http://www.openmicroscopy.org/Schemas/OME/2016-06\">
  <Image ID=\"Image:0\" Name=\"Synthetic microscopy preview\">
    <Pixels ID=\"Pixels:0\" DimensionOrder=\"XYZCT\" Type=\"uint8\" SizeX=\"96\" SizeY=\"96\" SizeZ=\"1\" SizeC=\"1\" SizeT=\"1\">
      <Channel ID=\"Channel:0:0\" SamplesPerPixel=\"1\"/>
      <TiffData IFD=\"0\"/>
    </Pixels>
  </Image>
</OME>"""
    Image.fromarray(pixels).save(path, format="TIFF", tiffinfo={270: ome_xml})


def main() -> None:
    bids = ROOT / "bids" / "sub-01" / "anat"
    electrophysiology = ROOT / "electrophysiology"
    containers = ROOT / "containers"
    microscopy = ROOT / "microscopy"
    for directory in (bids, electrophysiology, containers, microscopy):
        directory.mkdir(parents=True, exist_ok=True)
    write_nifti(bids / "sub-01_T1w.nii.gz")
    (bids / "sub-01_T1w.json").write_text(
        '{\n  "Modality": "MR",\n  "Manufacturer": "Synthetic",\n  "Description": "Procedurally generated T1w-like volume for preview testing."\n}\n',
        encoding="utf-8",
    )
    write_fif(electrophysiology / "synthetic_eeg_raw.fif")
    write_edf(electrophysiology / "synthetic_eeg.edf")
    write_brainvision(electrophysiology)
    write_nwb(containers / "synthetic_session.nwb")
    write_snirf(containers / "synthetic_fnirs.snirf")
    write_ome_tiff(microscopy / "synthetic_microscopy.ome.tiff")


if __name__ == "__main__":
    main()
