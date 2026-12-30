"""Offline Hibiki Edge 1.1 adapter. stdout carries only newline-delimited job events."""

import json
import os
from functools import lru_cache
from pathlib import Path
import subprocess
import sys
import tempfile
import traceback

import numpy as np
from scipy import signal
import soundfile as sf

HOME = Path(
    os.environ.get("HIBIKI_HOME", Path(__file__).resolve().parents[1] / "data/hibiki")
)
sys.path.insert(0, str(HOME))
from edge.core import SR, Separator, split
from edge.pitch import Tracker


class PairMismatch(ValueError):
    pass


@lru_cache(maxsize=1)
def tracker():
    return Tracker(HOME / "models/pitch", threads=2)


@lru_cache(maxsize=1)
def separator():
    return Separator(HOME / "models/mixed", threads=2)


def decode(src):
    # Permit only the upload formats. Bound decoded duration even for compressed files.
    with tempfile.TemporaryDirectory() as tmp:
        wav = Path(tmp) / "audio.wav"
        subprocess.run(
            [
                "ffmpeg",
                "-nostdin",
                "-v",
                "error",
                "-protocol_whitelist",
                "file",
                "-f",
                {".wav": "wav", ".m4a": "mov", ".mp3": "mp3"}[src.suffix],
                "-i",
                str(src),
                "-map",
                "0:a:0",
                "-t",
                "901",
                "-ar",
                str(SR),
                "-ac",
                "2",
                "-c:a",
                "pcm_f32le",
                str(wav),
            ],
            check=True,
            timeout=180,
        )
        samples, _ = sf.read(wav, dtype="float32", always_2d=True)
        if not SR / 4 <= len(samples) <= 900 * SR or not np.isfinite(samples).all():
            raise ValueError("invalid_audio")
        return np.ascontiguousarray(samples.T)


def paired_vocals(x, b):
    """Fit a fixed sample lag, then a slowly varying robust stereo backing gain."""
    size = min(x.shape[1], b.shape[1])
    if abs(x.shape[1] - b.shape[1]) > SR or size < 2 * SR:
        raise PairMismatch("duration")
    width = min(size, 4 * SR)
    limit = min(SR, width // 4)
    matches = []
    for start in np.linspace(0, size - width, 11, dtype=int):
        a = x[:, start : start + width].mean(0)
        d = b[:, start : start + width].mean(0)
        norm = np.linalg.norm(a) * np.linalg.norm(d)
        if norm < 1e-4:
            continue
        corr = (
            signal.correlate(a, d, method="fft")[width - 1 - limit : width + limit]
            / norm
        )
        i = int(np.argmax(np.abs(corr)))
        if abs(corr[i]) >= 0.42:
            matches.append((i - limit, np.sign(corr[i])))
    if len(matches) < 6:
        raise PairMismatch("low correlation")
    lag, polarity = np.rint(np.median(matches, axis=0)).astype(int)
    if sum(abs(i - lag) <= 2 and p == polarity for i, p in matches) < 0.75 * len(
        matches
    ):
        raise PairMismatch("unstable timing")
    aligned = np.zeros_like(x)
    length = min(x.shape[1] - max(0, lag), b.shape[1] - max(0, -lag))
    aligned[:, max(0, lag) : max(0, lag) + length] = (
        polarity * b[:, max(0, -lag) : max(0, -lag) + length]
    )
    # Estimate gain from both channels together to preserve centered vocals.
    step = SR // 5
    grid = np.arange(0, x.shape[1], step)
    gains = []
    for pos in grid:
        s = slice(max(0, pos - step), pos + step)
        a, d = x[:, s], aligned[:, s]
        gain = 1.0
        for _ in range(3):
            error = a - gain * d
            w = 1 / (1 + error**2 / (np.mean(error**2) + 1e-7))
            gain = np.clip(
                ((w * d * a).sum() + 0.01) / ((w * d * d).sum() + 0.01), 0.4, 2.5
            )
        gains.append(gain)
    for start in range(0, x.shape[1], SR * 10):
        stop = min(x.shape[1], start + SR * 10)
        aligned[:, start:stop] *= np.interp(np.arange(start, stop), grid, gains).astype(
            "f"
        )
    vocal = x - aligned
    if np.linalg.norm(vocal) < 0.001 * np.linalg.norm(x):
        raise PairMismatch("identical inputs")
    return vocal


def encode(folder, x, v):
    # Browser mixer expects vocal left, music right with no AAC mid/side coupling.
    packed = folder / "packed.wav"
    with sf.SoundFile(packed, "w", SR, 2, subtype="FLOAT") as out:
        for i in range(0, x.shape[1], 65536):
            s = slice(i, i + 65536)
            voice = v[:, s].mean(0)
            out.write(np.column_stack((voice, x[:, s].mean(0) - voice)))
    subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-v",
            "error",
            "-i",
            str(packed),
            "-c:a",
            "aac",
            "-aac_ms",
            "0",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            str(folder / "mix.m4a"),
        ],
        check=True,
        timeout=240,
    )


def process(folder, mode, emit):
    x = decode(next(folder.glob("reference.*")))
    emit(progress=5)
    if mode == "paired":
        v = paired_vocals(x, decode(next(folder.glob("backing.*"))))
    elif mode == "auto":
        v = split(
            x,
            separator().windowed,
            25,
            lambda j, n, dt: emit(progress=5 + int(75 * j / n)),
        )
    elif mode == "direct":
        v = x
    else:
        raise ValueError("bad mode")
    emit(progress=82)
    data, _ = tracker().predict(v, SR, 10)
    if mode != "direct":
        emit(progress=92)
        encode(folder, x, v)
    notes = [
        n for n in data["notes"] if n["prob"] > (0.2 if mode == "direct" else 0.03)
    ]
    emit(done=True, engine="rmvpe", notes=notes)


def main():
    for line in sys.stdin:
        job = json.loads(line)

        def emit(**data):
            print(json.dumps(dict(id=job["id"], **data), allow_nan=False), flush=True)

        try:
            process(Path(job["dir"]), job["mode"], emit)
        except PairMismatch:
            emit(error="pair_mismatch")
        except Exception:
            traceback.print_exc(file=sys.stderr)
            emit(error="analysis_failed")


if __name__ == "__main__":
    main()
