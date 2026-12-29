"""CPU reference-pitch extraction. No downloads during practice."""
from functools import lru_cache
from hashlib import sha256
from math import gcd
from pathlib import Path
import os

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

MODEL_HASH = "5370e71ac80af8b4b7c793d27efd51fd8bf962de3a7ede0766dac0befa3660fd"
MODEL_URL = "https://huggingface.co/lj1995/VoiceConversionWebUI/resolve/main/rmvpe.onnx"
HOME = Path(os.environ.get("PRACTICE_MODEL_DIR", Path(__file__).resolve().parents[1] / "data/practice-rmvpe"))
WEIGHTS = HOME / "rmvpe.onnx"
SAMPLE_RATE = 16000
HOP = 160
CHUNK = SAMPLE_RATE * 10


def verify(path):
    digest = sha256()
    with path.open("rb") as stream:
        for part in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(part)
    if digest.hexdigest() != MODEL_HASH:
        raise ValueError("Invalid RMVPE weights")


@lru_cache(maxsize=1)
def load_model():
    verify(WEIGHTS)
    from rmvpe_onnx import RMVPE
    return RMVPE(WEIGHTS, device="cpu")


def predict(samples, model, tracker=None):
    # 64 ms centered energy window. Do not carry notes through instrumental breaks.
    padded = np.pad(samples, 512)
    windows = np.lib.stride_tricks.sliding_window_view(padded, 1024)[::HOP]
    rms = np.sqrt(np.einsum("ij,ij->i", windows, windows) / 1024)
    floor = max(1e-5, 0.01 * rms.max())
    notes = []
    for start in range(0, len(samples), CHUNK):
        # Retain one second of context on both sides, emitting each frame once.
        left = max(0, start - SAMPLE_RATE)
        stop = min(len(samples), start + CHUNK)
        _, frequencies, scores, _ = model.predict(samples[left:stop + SAMPLE_RATE], SAMPLE_RATE)
        for index in range((start - left) // HOP, (stop - left + HOP - 1) // HOP):
            frame = left // HOP + index
            hz, score = frequencies[index], scores[index]
            if rms[frame] <= floor or not (0.03 < score <= 1 and 65.406 <= hz <= 2093.01):
                continue
            notes.append({"time": frame / 100, "midi": round(69 + 12 * np.log2(float(hz) / 440), 2),
                          "prob": float(score)})
        if tracker:
            tracker.set(70 + int(28 * stop / len(samples)), "Detecting pitch")
    return notes


def extract_rmvpe(path, tracker=None):
    model = load_model()
    audio, rate = sf.read(path, dtype="float32", always_2d=True)
    divisor = gcd(rate, SAMPLE_RATE)
    mono = resample_poly(audio.mean(axis=1), SAMPLE_RATE // divisor, rate // divisor)
    return predict(mono, model, tracker)
