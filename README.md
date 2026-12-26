# Dj Nino Neil Pro 1.2

Consola de mezcla de dos decks en el navegador con Web Audio, Web MIDI y salida por tarjeta.

## Arranque local

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
