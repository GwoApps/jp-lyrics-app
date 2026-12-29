"""Local bridge to pitch-trainer. Run through npm run pitch:serve."""
import asyncio
import logging
import os
import subprocess
import tempfile
import time
from pathlib import Path

from fastapi import FastAPI, HTTPException, UploadFile
from fastapi.responses import StreamingResponse, FileResponse
import librosa
import numpy as np
import soundfile as sf
from practice_rmvpe import extract_rmvpe
import main as trainer  # sibling pitch-trainer/backend, supplied by the launcher

# Keep the worker cache separate even when launched from a trainer checkout.
ENGINE = os.environ.get("PRACTICE_PITCH_ENGINE", "rmvpe")
if ENGINE not in {"rmvpe", "pyin"}:
    raise ValueError("PRACTICE_PITCH_ENGINE must be rmvpe or pyin")
trainer.CACHE_DIR = Path("cache") / ("practice_mix_v2_" + ENGINE)
trainer.CACHE_DIR.mkdir(parents=True, exist_ok=True)
trainer.UPLOAD_DIR = Path("uploads/practice_mix_v1")
trainer.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(docs_url=None, redoc_url=None)
app.get("/api/health")(trainer.health)


@app.post("/api/upload")
async def upload(file: UploadFile):
    # A pitch-only cache hit must not make trainer.upload discard the input
    # needed for a new split. Never queue uploads behind long CPU jobs.
    for item in trainer.CACHE_DIR.glob("*.json"):
        packed = mix_path(item.stem)
        modified = item.stat().st_mtime
        if not packed.exists() or time.time() - modified > 3600:
            item.unlink(missing_ok=True)
            packed.unlink(missing_ok=True)
    return await trainer.upload(file)


@app.get("/api/stems/{file_id}")
def stems_file(file_id: str):
    if len(file_id) != 64 or any(c not in "0123456789abcdef" for c in file_id):
        raise HTTPException(status_code=400)
    path = mix_path(file_id)
    if not path.is_file():
        raise HTTPException(status_code=404)
    return FileResponse(path, media_type="audio/mp4")


# Keep one CPU separation job active. The stream can disconnect without
# cancelling that job, and another client can then reuse the cached melody.
worker = asyncio.Lock()


def clean_demo(path: Path, *, isolated=False):
    """A highly periodic solo demo may be removed by the source separator.

    Require high confidence across 90% of the audible frames. A silent lead-in
    or a breath must not change the decision or move the original timestamps.
    Test a short prefix before analyzing a whole mixed song.
    """
    def detect(seconds=None):
        samples, rate = librosa.load(str(path), sr=trainer.SR, mono=True, duration=seconds)
        # Both librosa functions use centered 2048-sample frames, hop 512.
        rms = librosa.feature.rms(y=samples)[0]
        audible = rms > max(1e-5, float(rms.max()) * 0.01)
        if not audible.any():
            return []
        frequency, voiced, prob = librosa.pyin(
            samples, fmin=trainer.FMIN, fmax=trainer.FMAX, sr=rate
        )
        if not isolated and np.mean((voiced & (prob >= 0.9))[audible]) < 0.9:
            return None
        return frequency, voiced & audible, prob

    if not isolated and librosa.get_duration(path=str(path)) > 8 and detect(4) is None:
        return None
    result = detect()
    if not result:
        return result
    frequency, voiced, prob = result
    times = librosa.frames_to_time(np.arange(len(frequency)), sr=trainer.SR)
    return [
        {"time": round(float(t), 3), "midi": round(float(librosa.hz_to_midi(f)), 2), "prob": round(float(p), 2)}
        for t, f, active, p in zip(times, frequency, voiced, prob)
        if active and p >= 0.5 and np.isfinite(f)
    ]


def mix_path(file_id):
    return trainer.CACHE_DIR / (file_id + ".m4a")


def encode_mix(original, vocal_path, destination):
    # Pack the stems into one timeline. Avoid AAC mid/side coupling so a
    # muted channel stays quiet. The browser re-centres both mono channels.
    with sf.SoundFile(vocal_path) as vocals:
        rate = vocals.samplerate
        source, _ = librosa.load(str(original), sr=rate, mono=True)
        with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
            packed = Path(tmp) / "channels.wav"
            with sf.SoundFile(packed, "w", rate, 2, subtype="FLOAT") as output:
                pos = 0
                for block in vocals.blocks(65536, always_2d=True, dtype="float32"):
                    voice = block.mean(axis=1)
                    dry = source[pos:pos + len(voice)]
                    if len(dry) < len(voice):
                        dry = np.pad(dry, (0, len(voice) - len(dry)))
                    output.write(np.column_stack((voice, dry - voice)))
                    pos += len(voice)
            if not pos or abs(pos - len(source)) > rate // 20:
                raise ValueError("unaligned stems")
            result = Path(tmp) / "mix.m4a"
            subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-i", str(packed),
                            "-c:a", "aac", "-aac_ms", "0", "-b:a", "192k",
                            "-movflags", "+faststart", str(result)], check=True, timeout=600)
            result.replace(destination)


def reference_pitch(vocal, original, tracker):
    if ENGINE == "rmvpe":
        try:
            notes = extract_rmvpe(vocal, tracker)
            if notes:
                return notes, "rmvpe"
        except Exception:
            logging.exception("RMVPE unavailable, falling back to pYIN")
    # Keep the original clean-demo fallback if separation removed a solo voice.
    return clean_demo(vocal, isolated=True) or clean_demo(original) or [], "pyin"


def split_track(path, file_id, tracker):
    with tempfile.TemporaryDirectory() as tmp:
        vocal = Path(tmp) / "vocals.wav"
        trainer.separate_vocals(str(path), str(vocal), tracker)
        tracker.set(62, "Encoding stems")
        encode_mix(path, vocal, mix_path(file_id))
        tracker.set(70, "Detecting pitch")
        try:
            return reference_pitch(vocal, path, tracker)
        except Exception:
            logging.exception("Pitch unavailable, keeping stems")
            return [], "pyin"


def extract(file_id, tracker, stems=False):
    cached = trainer.load_cache(file_id)
    if cached is not None and (not stems or (cached.get("stems") and mix_path(file_id).exists())):
        return cached
    path = next(trainer.UPLOAD_DIR.glob(file_id + ".*"), None)
    if path is None:
        raise FileNotFoundError("missing upload")
    try:
        tracker.set(5, "Checking input")
        if stems:
            notes, engine = split_track(path, file_id, tracker)
        else:
            notes = clean_demo(path)
            if notes is None:
                notes = trainer.extract_melody(str(path), tracker)
        result = {"count": len(notes), "notes": notes}
        if stems:
            result["engine"] = engine
            result["stems"] = True
        if notes or stems:
            trainer.save_cache(file_id, result)
        return result
    finally:
        path.unlink(missing_ok=True)


@app.get("/api/extract-melody-progress/{file_id}")
async def progress(file_id: str, stems: bool = False):
    if len(file_id) != 64 or any(c not in "0123456789abcdef" for c in file_id):
        raise HTTPException(status_code=400, detail="invalid file id")
    tracker = trainer.ProgressTracker()

    async def run():
        async with worker:
            try:
                return await asyncio.to_thread(extract, file_id, tracker, stems)
            except Exception:
                logging.exception("Pitch extraction failed")
                return None

    async def events():
        job = asyncio.create_task(run())
        while not job.done():
            with tracker.lock:
                value = min(99, tracker.progress)
            yield trainer.sse_event("processing", value, "")
            await asyncio.wait([job], timeout=0.5)
        result = job.result()
        if result is None:
            yield trainer.sse_event("error", 100, "", done=True)
        else:
            yield trainer.sse_event("complete", 100, "", done=True, notes=result)

    return StreamingResponse(events(), media_type="text/event-stream")
