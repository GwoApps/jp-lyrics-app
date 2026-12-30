"""Fetch only pinned Hibiki Edge assets in the disposable Docker build stage."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
from pathlib import Path
import shutil

from huggingface_hub import hf_hub_download


REPO = "Siubeng/Hibiki-Edge"
REVISION = "c84cfa4919e05e063f7817de9b32cab6137848eb"
CHECKSUM = "af96428a7ba34fc996d2a04aecf64bd18e8b09be86f86a05141e066907058024"


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def fetch():
    token = Path("/run/secrets/hf_token").read_text().strip()
    if not token:
        raise RuntimeError("Empty Hugging Face build secret")
    root = Path("/release")
    root.mkdir()

    def download(name, expected):
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        try:
            cached = hf_hub_download(REPO, name, revision=REVISION, token=token)
        except Exception:
            # Do not print authentication details or transient signed URLs in build logs.
            raise RuntimeError(f"Cannot download {name}. Check Hub access and network.") from None
        shutil.copyfile(cached, path)
        if digest(path) != expected:
            raise RuntimeError(f"Checksum mismatch for {name}")
        return path

    manifest = download("SHA256SUMS", CHECKSUM)
    with ThreadPoolExecutor(max_workers=4) as pool:
        jobs = []
        for line in manifest.read_text().splitlines():
            expected, name = line.split("  ", 1)
            if name.startswith(("models/", "edge/")) or name in ("LICENSE", "THIRD_PARTY.md"):
                jobs.append(pool.submit(download, name, expected))
        for job in jobs:
            job.result()
    manifest.unlink()
    print(f"Verified {len(jobs)} files from {REPO}@{REVISION}")


if __name__ == "__main__":
    fetch()
