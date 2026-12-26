import json
import os
from pathlib import Path
from fastapi import FastAPI, UploadFile, File, HTTPException
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse

app = FastAPI(title="Dj Nino Neil Pro")

BASE_DIR = Path(__file__).parent
TRACKS_DIR = BASE_DIR / "tracks"
PRESETS_DIR = BASE_DIR / "presets"
STATIC_DIR = BASE_DIR / "static"

TRACKS_DIR.mkdir(exist_ok=True)
PRESETS_DIR.mkdir(exist_ok=True)
STATIC_DIR.mkdir(exist_ok=True)

app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
app.mount("/tracks", StaticFiles(directory=TRACKS_DIR), name="tracks")

@app.get("/")
def index():
    return FileResponse(STATIC_DIR / "index.html")

@app.get("/health")
def health():
    return {"status": "ok", "app": "Dj Nino Neil Pro"}

@app.get("/api/tracks")
def list_tracks():
    exts = {".mp3", ".wav", ".ogg", ".flac", ".m4a"}
    files = [f.name for f in TRACKS_DIR.iterdir() if f.is_file() and f.suffix.lower() in exts]
    return {"tracks": sorted(files)}

@app.post("/api/tracks/upload")
async def upload_track(file: UploadFile = File(...)):
    safe_name = Path(file.filename or "track.mp3").name
    exts = {".mp3", ".wav", ".ogg", ".flac", ".m4a"}
    if Path(safe_name).suffix.lower() not in exts:
        raise HTTPException(status_code=400, detail="Formato de audio no soportado")
    dest = TRACKS_DIR / safe_name
    content = await file.read()
    dest.write_bytes(content)
    return {"status": "uploaded", "filename": safe_name}

@app.post("/api/presets/{name}")
async def save_preset(name: str, data: dict):
    safe_name = "".join(c for c in name if c.isalnum() or c in ("-", "_")) or "default"
    path = PRESETS_DIR / f"{safe_name}.json"
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    return {"status": "saved", "name": safe_name}

@app.get("/api/presets")
def list_presets():
    return {"presets": sorted(p.stem for p in PRESETS_DIR.glob("*.json"))}

@app.get("/api/presets/{name}")
def load_preset(name: str):
    safe_name = "".join(c for c in name if c.isalnum() or c in ("-", "_")) or "default"
    path = PRESETS_DIR / f"{safe_name}.json"
    if not path.exists():
        return {"mapping": {}}
    return json.loads(path.read_text(encoding="utf-8"))

if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", "8000"))
    uvicorn.run("main:app", host="0.0.0.0", port=port)
