# Dj Nino Neil Pro

App web DJ multitouch y universal (Web Audio API + Web MIDI Learn + `setSinkId`) servida con FastAPI, lista para GitHub y Render.

## Ejecutar en local
```bash
pip install -r requirements.txt
uvicorn main:app --reload
```
Abre `http://127.0.0.1:8000`.

## Publicar en GitHub y Render
1. Sube esta carpeta a un repositorio en GitHub.
2. En Render, crea un **Web Service** conectado al repo (o usa `render.yaml` con Blueprint).
3. Build Command: `pip install -r requirements.txt`
4. Start Command: `uvicorn main:app --host 0.0.0.0 --port $PORT`

Nota: En el plan gratuito de Render el sistema de archivos es efímero; para conservar pistas y presets de forma permanente usa almacenamiento externo o carga archivos locales directo en cada deck.
