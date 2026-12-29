"""Fetch the pinned model at setup time, never inside the analysis route."""
import shutil
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.request import urlopen

from practice_rmvpe import MODEL_URL, WEIGHTS, verify

if WEIGHTS.exists():
    verify(WEIGHTS)
else:
    WEIGHTS.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=WEIGHTS.parent, delete=False) as tmp:
        try:
            with urlopen(MODEL_URL, timeout=120) as response:
                shutil.copyfileobj(response, tmp)
            tmp.close()
            verify(Path(tmp.name))
            Path(tmp.name).replace(WEIGHTS)
        finally:
            Path(tmp.name).unlink(missing_ok=True)
