"""Local bridge to pitch-trainer. Run through npm run pitch:serve."""
import asyncio
import logging
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse
import librosa
import numpy as np
import main as trainer  # sibling pitch-trainer/backend, supplied by the launcher

app = FastAPI(docs_url=None, redoc_url=None)
app.get("/api/health")(trainer.health)
app.post("/api/upload")(trainer.upload)
# Keep one CPU separation job active. The stream can disconnect without
# cancelling that job, and another client can then reuse the cached melody.
worker = asyncio.Lock()


def clean_demo(path: Path):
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
        if np.mean((voiced & (prob >= 0.9))[audible]) < 0.9:
            return None
        return frequency, voiced & audible, prob

    duration = librosa.get_duration(path=str(path))
    if duration > 8 and detect(4) is None:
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


def extract(file_id, tracker):
    cached = trainer.load_cache(file_id)
    if cached is not None:
        return cached
    path = next(trainer.UPLOAD_DIR.glob(file_id + ".*"), None)
    if path is None:
        raise FileNotFoundError("missing upload")
    try:
        tracker.set(5, "Checking input")
        notes = clean_demo(path)
        if notes is None:
            notes = trainer.extract_melody(str(path), tracker)
        result = {"count": len(notes), "notes": notes}
        if notes:
            trainer.save_cache(file_id, result)
        return result
    finally:
        path.unlink(missing_ok=True)


@app.get("/api/extract-melody-progress/{file_id}")
async def progress(file_id: str):
    if len(file_id) != 64 or any(c not in "0123456789abcdef" for c in file_id):
        raise HTTPException(status_code=400, detail="invalid file id")
    tracker = trainer.ProgressTracker()

    async def run():
        async with worker:
            try:
                return await asyncio.to_thread(extract, file_id, tracker)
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
