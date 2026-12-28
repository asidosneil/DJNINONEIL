"""
Dj Nino Neil Pro — backend v1.8.1
"""
from __future__ import annotations

import array
import base64
import hashlib
import json
import math
import os
import random
import shutil
import subprocess
import urllib.error
import urllib.request
import wave as wavelib
from pathlib import Path
from urllib.parse import quote

from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

APP_NAME = "Dj Nino Neil Pro"
APP_VERSION = "1.8.1"
BUILD = "2026-12-28.3"

BASE_DIR = Path(__file__).parent
DATA_DIR = Path(os.environ.get("DATA_DIR", BASE_DIR))
TRACKS_DIR = DATA_DIR / "tracks"
PRESETS_DIR = DATA_DIR / "presets"
CACHE_DIR = DATA_DIR / ".cache"
STATIC_DIR = BASE_DIR / "static"

for _d in (TRACKS_DIR, PRESETS_DIR, CACHE_DIR, STATIC_DIR):
    _d.mkdir(parents=True, exist_ok=True)

AUDIO_EXTS = {".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac", ".opus"}
MAX_UPLOAD_MB = int(os.environ.get("MAX_UPLOAD_MB", "80"))

GITHUB_TOKEN = os.environ.get("GITHUB_TOKEN", "")
GITHUB_REPO = os.environ.get("GITHUB_REPO", "")
GITHUB_BRANCH = os.environ.get("GITHUB_BRANCH", "main")
GITHUB_PATH = os.environ.get("GITHUB_PATH", "tracks")

app = FastAPI(title=f"{APP_NAME} {APP_VERSION}")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def no_cache(request, call_next):
    response = await call_next(request)
    path = request.url.path
    if path == "/" or path.startswith("/static/") or path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
app.mount("/tracks", StaticFiles(directory=TRACKS_DIR), name="tracks")


def _safe_name(raw: str, fallback: str = "track") -> str:
    name = Path(raw or fallback).name.strip()
    name = "".join(c for c in name if c.isalnum() or c in (" ", "-", "_", "."))
    return name or fallback


def _track_path(name: str) -> Path:
    path = TRACKS_DIR / _safe_name(name)
    if not path.is_file():
        raise HTTPException(404, "Track no encontrada")
    return path


def _preset_path(name: str) -> Path:
    safe = "".join(c for c in name if c.isalnum() or c in ("-", "_")) or "default"
    return PRESETS_DIR / f"{safe}.json"


def _github_headers() -> dict:
    return {
        "Authorization": f"Bearer {GITHUB_TOKEN}",
        "Accept": "application/vnd.github+json",
        "User-Agent": "dj-nino-neil",
        "X-GitHub-Api-Version": "2022-11-28",
    }


def _github_commit(path: Path) -> tuple[bool, str]:
    if not GITHUB_TOKEN or not GITHUB_REPO:
        return False, "github no configurado"
    url = (
        f"https://api.github.com/repos/{GITHUB_REPO}/contents/"
        f"{GITHUB_PATH}/{quote(path.name)}"
    )
    payload = {
        "message": f"track: {path.name}",
        "content": base64.b64encode(path.read_bytes()).decode("ascii"),
        "branch": GITHUB_BRANCH,
    }
    try:
        req = urllib.request.Request(url, headers=_github_headers())
        with urllib.request.urlopen(req, timeout=20) as resp:
            payload["sha"] = json.loads(resp.read())["sha"]
    except urllib.error.HTTPError as exc:
        if exc.code != 404:
            return False, f"consulta {exc.code}"
    except Exception as exc:
        return False, f"consulta {type(exc).__name__}"

    try:
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            method="PUT",
            headers={**_github_headers(), "Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=40) as resp:
            if resp.status in (200, 201):
                return True, "commit ok"
            return False, f"status {resp.status}"
    except urllib.error.HTTPError as exc:
        return False, f"commit {exc.code}"
    except Exception as exc:
        return False, f"commit {type(exc).__name__}"


def _wav_peaks(path: Path, points: int) -> list[float]:
    with wavelib.open(str(path), "rb") as w:
        channels = w.getnchannels()
        width = w.getsampwidth()
        frames = w.getnframes()
        if width not in (1, 2, 4) or frames < 2:
            raise ValueError("wav no soportado")
        step = max(1, frames // points)
        peaks: list[float] = []
        for i in range(points):
            w.setpos(min(frames - 1, i * step))
            raw = w.readframes(min(step, 8192))
            if not raw:
                break
            if width == 1:
                vals = [abs(b - 128) for b in raw[::channels]]
                peak = max(vals) / 128 if vals else 0.0
            elif width == 2:
                arr = array.array("h")
                arr.frombytes(raw[: len(raw) // 2 * 2])
                peak = max((abs(v) for v in arr[::channels]), default=0) / 32768
            else:
                arr = array.array("i")
                arr.frombytes(raw[: len(raw) // 4 * 4])
                peak = max((abs(v) for v in arr[::channels]), default=0) / 2147483648
            peaks.append(round(min(1.0, peak), 4))
        if not peaks:
            raise ValueError("wav vacío")
        return peaks


def _ffmpeg_peaks(path: Path, points: int) -> list[float]:
    if not shutil.which("ffmpeg"):
        raise RuntimeError("sin ffmpeg")
    proc = subprocess.run(
        ["ffmpeg", "-v", "quiet", "-i", str(path), "-ac", "1", "-ar", "8000",
         "-f", "f32le", "-"],
        capture_output=True, timeout=180,
    )
    raw = proc.stdout
    raw = raw[: len(raw) - (len(raw) % 4)]
    samples = array.array("f")
    samples.frombytes(raw)
    total = len(samples)
    if total == 0:
        raise ValueError("decode vacío")
    step = max(1, total // points)
    peaks: list[float] = []
    for start in range(0, total, step):
        block = samples[start:start + step]
        peaks.append(round(min(1.0, max((abs(v) for v in block), default=0.0)), 4))
        if len(peaks) >= points:
            break
    return peaks


def _synthetic_peaks(name: str, points: int) -> list[float]:
    seed = int(hashlib.md5(name.encode("utf-8")).hexdigest()[:8], 16)
    rnd = random.Random(seed)
    out: list[float] = []
    for i in range(points):
        env = 0.5 + 0.5 * abs(math.sin(i / max(1, points / 64) * math.pi))
        out.append(round(min(1.0, env * rnd.uniform(0.45, 1.0)), 4))
    return out


def _peaks(path: Path, points: int) -> tuple[list[float], str]:
    points = max(64, min(points, 4000))
    cache = CACHE_DIR / f"{path.name}.{points}.json"
    if cache.is_file():
        try:
            return json.loads(cache.read_text(encoding="utf-8")), "cache"
        except Exception:
            cache.unlink(missing_ok=True)

    for source, fn in (("ffmpeg", _ffmpeg_peaks), ("wav", _wav_peaks)):
        try:
            peaks = fn(path, points)
            cache.write_text(json.dumps(peaks), encoding="utf-8")
            return peaks, source
        except Exception:
            continue

    return _synthetic_peaks(path.name, points), "synthetic"


def _duration(path: Path) -> float | None:
    try:
        from mutagen import File as MFile
        media = MFile(str(path))
        if media is not None and media.info is not None:
            return round(float(media.info.length), 3)
    except Exception:
        pass
    if path.suffix.lower() == ".wav":
        try:
            with wavelib.open(str(path), "rb") as w:
                return round(w.getnframes() / float(w.getframerate()), 3)
        except Exception:
            pass
    if shutil.which("ffprobe"):
        try:
            out = subprocess.run(
                ["ffprobe", "-v", "quiet", "-show_entries", "format=duration",
                 "-of", "default=nw=1:nk=1", str(path)],
                capture_output=True, text=True, timeout=25,
            )
            return round(float(out.stdout.strip()), 3)
        except Exception:
            pass
    return None


@app.get("/")
def index():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/lab")
def lab():
    return FileResponse(STATIC_DIR / "lab.html")


@app.get("/health")
def health():
    return {"status": "ok", "app": APP_NAME, "version": APP_VERSION, "build": BUILD}


@app.get("/api/version")
def version():
    return {"app": APP_NAME, "version": APP_VERSION, "build": BUILD}


@app.get("/api/config")
def config():
    return {
        "persist": bool(GITHUB_TOKEN and GITHUB_REPO),
        "repo": GITHUB_REPO or None,
        "max_upload_mb": MAX_UPLOAD_MB,
    }


@app.get("/api/tracks")
def list_tracks():
    out = []
    for f in sorted(TRACKS_DIR.iterdir()):
        if f.is_file() and f.suffix.lower() in AUDIO_EXTS:
            st = f.stat()
            out.append({
                "name": f.name,
                "size": st.st_size,
                "mtime": int(st.st_mtime),
                "duration": _duration(f),
            })
    return {"tracks": out}


@app.post("/api/tracks/upload", status_code=201)
async def upload_track(file: UploadFile = File(...)):
    safe = _safe_name(file.filename or "track.mp3")
    if Path(safe).suffix.lower() not in AUDIO_EXTS:
        raise HTTPException(415, "Formato de audio no soportado")
    dest = TRACKS_DIR / safe
    tmp = dest.with_suffix(dest.suffix + ".part")
    limit = MAX_UPLOAD_MB * 1024 * 1024
    size = 0
    with tmp.open("wb") as fh:
        while chunk := await file.read(1 << 20):
            size += len(chunk)
            if size > limit:
                fh.close()
                tmp.unlink(missing_ok=True)
                raise HTTPException(413, f"Máximo {MAX_UPLOAD_MB} MB")
            fh.write(chunk)
    tmp.replace(dest)
    for old in CACHE_DIR.glob(f"{safe}.*.json"):
        old.unlink(missing_ok=True)

    persisted, note = _github_commit(dest)
    return {
        "status": "uploaded",
        "filename": safe,
        "size": size,
        "persisted": persisted,
        "note": note,
    }


@app.delete("/api/tracks/{name}")
def delete_track(name: str):
    path = _track_path(name)
    for old in CACHE_DIR.glob(f"{path.name}.*.json"):
        old.unlink(missing_ok=True)
    path.unlink()
    return {"status": "deleted", "filename": path.name}


@app.get("/api/tracks/{name}/peaks")
def track_peaks(name: str, points: int = Query(1600, ge=64, le=4000)):
    peaks, source = _peaks(_track_path(name), points)
    return {"peaks": peaks, "source": source}


@app.get("/api/presets")
def list_presets():
    return {"presets": sorted(p.stem for p in PRESETS_DIR.glob("*.json"))}


@app.get("/api/presets/{name}")
def load_preset(name: str):
    path = _preset_path(name)
    if not path.is_file():
        return {"mapping": {}}
    return json.loads(path.read_text(encoding="utf-8"))


@app.post("/api/presets/{name}")
def save_preset(name: str, data: dict):
    path = _preset_path(name)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    return {"status": "saved", "name": path.stem}


@app.delete("/api/presets/{name}")
def delete_preset(name: str):
    path = _preset_path(name)
    if not path.is_file():
        raise HTTPException(404, "Preset no encontrado")
    path.unlink()
    return {"status": "deleted", "name": path.stem}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=int(os.environ.get("PORT", "8000")))
