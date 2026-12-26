const statusEl = document.getElementById("status-text");
const setStatus = (msg) => { statusEl.textContent = msg; };

class DeckEngine {
  constructor(id, canvasId, sinkSelectId) {
    this.id = id;
    this.canvas = document.getElementById(canvasId);
    this.ctx2d = this.canvas.getContext("2d");
    this.sinkSelect = document.getElementById(sinkSelectId);

    this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    this.mediaDest = this.audioCtx.createMediaStreamDestination();
    this.audioEl = new Audio();
    this.audioEl.srcObject = this.mediaDest.stream;
    this.audioEl.autoplay = true;

    this.buffer = null;
    this.source = null;
    this.playing = false;
    this.offset = 0;
    this.startTime = 0;
    this.pitch = 1.0;
    this.angle = 0;
    this.pointers = new Map();

    this.gainNode = this.audioCtx.createGain();
    this.crossNode = this.audioCtx.createGain();
    this.eqHigh = this.audioCtx.createBiquadFilter();
    this.eqMid = this.audioCtx.createBiquadFilter();
    this.eqLow = this.audioCtx.createBiquadFilter();

    this.eqHigh.type = "highshelf"; this.eqHigh.frequency.value = 3200;
    this.eqMid.type = "peaking";   this.eqMid.frequency.value = 1000; this.eqMid.Q.value = 0.8;
    this.eqLow.type = "lowshelf";  this.eqLow.frequency.value = 220;

    this.eqLow.connect(this.eqMid);
    this.eqMid.connect(this.eqHigh);
    this.eqHigh.connect(this.gainNode);
    this.gainNode.connect(this.crossNode);
    this.crossNode.connect(this.mediaDest);

    this.bindPlatterTouch();
  }

  async setOutputDevice(deviceId) {
    if (typeof this.audioEl.setSinkId === "function" && deviceId) {
      await this.audioEl.setSinkId(deviceId);
    }
  }

  async loadArrayBuffer(arrayBuffer, title) {
    if (this.audioCtx.state === "suspended") await this.audioCtx.resume();
    this.buffer = await this.audioCtx.decodeAudioData(arrayBuffer);
    this.stopSource();
    this.offset = 0;
    document.getElementById(`title-${this.id.toLowerCase()}`).textContent = title;
    setStatus(`Deck ${this.id}: ${title}`);
  }

  stopSource() {
    if (this.source) {
      try { this.source.stop(); } catch {}
      this.source.disconnect();
      this.source = null;
    }
  }

  getPosition() {
    if (!this.buffer) return 0;
    if (!this.playing) return this.offset;
    const elapsed = (this.audioCtx.currentTime - this.startTime) * this.pitch;
    return (this.offset + elapsed) % this.buffer.duration;
  }

  play(fromOffset = null) {
    if (!this.buffer) return;
    if (this.audioCtx.state === "suspended") this.audioCtx.resume();
    this.stopSource();
    this.offset = fromOffset !== null ? fromOffset : this.getPosition();
    const src = this.audioCtx.createBufferSource();
    src.buffer = this.buffer;
    src.playbackRate.value = this.pitch;
    src.loop = true;
    src.connect(this.eqLow);
    src.start(0, this.offset);
    this.source = src;
    this.startTime = this.audioCtx.currentTime;
    this.playing = true;
  }

  pause() {
    if (!this.playing) return;
    this.offset = this.getPosition();
    this.stopSource();
    this.playing = false;
  }

  togglePlay() { this.playing ? this.pause() : this.play(); }

  setPitch(val) {
    const pos = this.getPosition();
    this.pitch = Number(val);
    this.offset = pos;
    this.startTime = this.audioCtx.currentTime;
    if (this.source) this.source.playbackRate.value = this.pitch;
  }

  setEq(band, db) {
    const v = Number(db);
    if (band === "high") this.eqHigh.gain.value = v;
    if (band === "mid") this.eqMid.gain.value = v;
    if (band === "low") this.eqLow.gain.value = v;
  }

  bindPlatterTouch() {
    const getAngle = (e) => {
      const r = this.canvas.getBoundingClientRect();
      const x = e.clientX - (r.left + r.width / 2);
      const y = e.clientY - (r.top + r.height / 2);
      return Math.atan2(y, x);
    };

    this.canvas.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      this.canvas.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, getAngle(e));
    });

    this.canvas.addEventListener("pointermove", (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      const prev = this.pointers.get(e.pointerId);
      const curr = getAngle(e);
      let delta = curr - prev;
      if (delta > Math.PI) delta -= Math.PI * 2;
      if (delta < -Math.PI) delta += Math.PI * 2;
      this.pointers.set(e.pointerId, curr);
      this.angle += delta;

      if (this.buffer) {
        const nextPos = Math.max(0, (this.getPosition() + delta * 0.45) % this.buffer.duration);
        this.offset = nextPos;
        this.startTime = this.audioCtx.currentTime;
        if (this.playing) this.play(nextPos);
      }
    });

    const release = (e) => this.pointers.delete(e.pointerId);
    this.canvas.addEventListener("pointerup", release);
    this.canvas.addEventListener("pointercancel", release);
  }

  draw() {
    if (this.playing) this.angle += 0.025 * this.pitch;
    const ctx = this.ctx2d;
    const w = this.canvas.width, h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate(this.angle);

    ctx.fillStyle = "#12161d";
    ctx.beginPath(); ctx.arc(0, 0, 122, 0, Math.PI * 2); ctx.fill();

    ctx.strokeStyle = "#2b3548";
    for (let r = 45; r < 115; r += 12) {
      ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.stroke();
    }

    ctx.fillStyle = this.id === "A" ? "#ff3b5c" : "#38bdf8";
    ctx.beginPath(); ctx.arc(0, 0, 36, 0, Math.PI * 2); ctx.fill();

    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(36, 0); ctx.lineTo(118, 0); ctx.stroke();
    ctx.restore();
  }
}

const decks = {
  A: new DeckEngine("A", "platter-a", "sink-a"),
  B: new DeckEngine("B", "platter-b", "sink-b"),
};

function applyCrossfader(val) {
  const x = Number(val);
  decks.A.crossNode.gain.value = Math.cos(x * Math.PI * 0.5);
  decks.B.crossNode.gain.value = Math.sin(x * Math.PI * 0.5);
}
applyCrossfader(0.5);

async function loadTrackFromServer(deckId, filename) {
  if (!filename) return;
  const res = await fetch(`/tracks/${encodeURIComponent(filename)}`);
  await decks[deckId].loadArrayBuffer(await res.arrayBuffer(), filename);
}

document.querySelectorAll(".load-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const d = btn.dataset.deck;
    const sel = document.querySelector(`.track-select[data-deck="${d}"]`);
    loadTrackFromServer(d, sel.value);
  });
});

document.querySelectorAll(".file-input").forEach((input) => {
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    if (!file) return;
    await decks[input.dataset.deck].loadArrayBuffer(await file.arrayBuffer(), file.name);
  });
});

document.querySelectorAll(".deck").forEach((sec) => {
  const d = sec.dataset.deck;
  sec.addEventListener("dragover", (e) => { e.preventDefault(); sec.classList.add("drag-over"); });
  sec.addEventListener("dragleave", () => sec.classList.remove("drag-over"));
  sec.addEventListener("drop", async (e) => {
    e.preventDefault();
    sec.classList.remove("drag-over");
    const file = e.dataTransfer?.files?.[0];
    if (file) await decks[d].loadArrayBuffer(await file.arrayBuffer(), file.name);
  });
});

const activePadPointers = new Map();

function runAction(action, deckId, pressed) {
  const deck = decks[deckId];
  if (action === "play" && pressed) {
    deck.togglePlay();
    document.querySelector(`.pad[data-action="play"][data-deck="${deckId}"]`)
      ?.classList.toggle("active", deck.playing);
  }
  if (action === "cue") {
    if (pressed) { deck.pause(); deck.offset = 0; deck.play(0); }
    else { deck.pause(); deck.offset = 0; }
  }
  if (action === "sync" && pressed) {
    const other = decks[deckId === "A" ? "B" : "A"];
    if (other.pitch) {
      deck.setPitch(other.pitch);
      const slider = document.querySelector(`[data-control="pitch"][data-deck="${deckId}"]`);
      if (slider) slider.value = other.pitch;
    }
  }
}

document.querySelectorAll(".pad").forEach((pad) => {
  pad.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    pad.setPointerCapture(e.pointerId);
    activePadPointers.set(e.pointerId, pad);
    pad.classList.add("active");
    runAction(pad.dataset.action, pad.dataset.deck, true);
  });

  const releasePad = (e) => {
    if (!activePadPointers.has(e.pointerId)) return;
    activePadPointers.delete(e.pointerId);
    if (pad.classList.contains("momentary")) {
      pad.classList.remove("active");
      runAction(pad.dataset.action, pad.dataset.deck, false);
    }
  };
  pad.addEventListener("pointerup", releasePad);
  pad.addEventListener("pointercancel", releasePad);
});

document.querySelectorAll('input[type="range"]').forEach((slider) => {
  slider.addEventListener("input", () => {
    const d = slider.dataset.deck;
    if (slider.id === "crossfader") return applyCrossfader(slider.value);
    if (slider.dataset.control === "gain") decks[d].gainNode.gain.value = Number(slider.value);
    if (slider.dataset.control === "pitch") decks[d].setPitch(slider.value);
    if (slider.dataset.eq) decks[d].setEq(slider.dataset.eq, slider.value);
  });
});

async function refreshAudioOutputs() {
  try {
    await navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => s.getTracks().forEach((t) => t.stop()));
  } catch {}
  const devices = await navigator.mediaDevices.enumerateDevices();
  const outs = devices.filter((d) => d.kind === "audiooutput");
  for (const selId of ["sink-a", "sink-b"]) {
    const sel = document.getElementById(selId);
    const prev = sel.value;
    sel.innerHTML = '<option value="">Default</option>';
    outs.forEach((o, i) => {
      const opt = document.createElement("option");
      opt.value = o.deviceId;
      opt.textContent = o.label || `Salida ${i + 1}`;
      sel.appendChild(opt);
    });
    if (prev) sel.value = prev;
  }
}

document.getElementById("sink-a").addEventListener("change", (e) => decks.A.setOutputDevice(e.target.value));
document.getElementById("sink-b").addEventListener("change", (e) => decks.B.setOutputDevice(e.target.value));
document.getElementById("btn-refresh-audio").addEventListener("click", refreshAudioOutputs);

let midiLearn = false;
let pendingTarget = null;
let midiMapping = {};

const learnBtn = document.getElementById("btn-midi-learn");
learnBtn.addEventListener("click", () => {
  midiLearn = !midiLearn;
  pendingTarget = null;
  document.querySelectorAll(".learning").forEach((el) => el.classList.remove("learning"));
  learnBtn.textContent = `MIDI Learn: ${midiLearn ? "ON" : "OFF"}`;
  learnBtn.classList.toggle("active", midiLearn);
});

document.querySelectorAll("[data-midi-target]").forEach((el) => {
  el.addEventListener("click", () => {
    if (!midiLearn) return;
    document.querySelectorAll(".learning").forEach((x) => x.classList.remove("learning"));
    pendingTarget = el.dataset.midiTarget;
    el.classList.add("learning");
    setStatus(`Mueve un control MIDI para: ${pendingTarget}`);
  });
});

function applyMidiTarget(target, normVal, pressed) {
  const el = document.querySelector(`[data-midi-target="${target}"]`);
  if (!el) return;
  if (el.type === "range") {
    const min = Number(el.min), max = Number(el.max);
    el.value = (min + normVal * (max - min)).toFixed(3);
    el.dispatchEvent(new Event("input"));
  } else if (el.dataset.action) {
    runAction(el.dataset.action, el.dataset.deck, pressed);
    el.classList.toggle("active", el.classList.contains("momentary") ? pressed : decks[el.dataset.deck].playing);
  }
}

document.getElementById("btn-midi-init").addEventListener("click", async () => {
  if (!navigator.requestMIDIAccess) return setStatus("Web MIDI no soportado");
  const access = await navigator.requestMIDIAccess();
  let count = 0;
  for (const input of access.inputs.values()) {
    count++;
    input.onmidimessage = (msg) => {
      const [status, data1, data2 = 0] = msg.data;
      const type = status & 0xf0;
      const key = type === 0xb0 ? `cc:${data1}` : `note:${data1}`;
      const pressed = type === 0x90 && data2 > 0;
      const norm = data2 / 127;

      if (midiLearn && pendingTarget && (type === 0xb0 || (type === 0x90 && data2 > 0))) {
        midiMapping[key] = pendingTarget;
        setStatus(`Mapeado ${key} -> ${pendingTarget}`);
        pendingTarget = null;
        document.querySelectorAll(".learning").forEach((x) => x.classList.remove("learning"));
        return;
      }
      const target = midiMapping[key];
      if (target) applyMidiTarget(target, norm, pressed);
    };
  }
  setStatus(`MIDI conectado (${count} entrada/s)`);
});

async function refreshTracksAndPresets() {
  const tRes = await fetch("/api/tracks");
  const { tracks = [] } = await tRes.json();
  document.querySelectorAll(".track-select").forEach((sel) => {
    sel.innerHTML = tracks.map((t) => `<option value="${t}">${t}</option>`).join("");
  });

  const pRes = await fetch("/api/presets");
  const { presets = [] } = await pRes.json();
  const pSel = document.getElementById("preset-select");
  pSel.innerHTML = '<option value="">Cargar preset...</option>' + presets.map((p) => `<option value="${p}">${p}</option>`).join("");
}

document.getElementById("btn-save-preset").addEventListener("click", async () => {
  const name = document.getElementById("preset-name").value.trim() || "default";
  await fetch(`/api/presets/${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mapping: midiMapping }),
  });
  setStatus(`Preset guardado: ${name}`);
  refreshTracksAndPresets();
});

document.getElementById("preset-select").addEventListener("change", async (e) => {
  if (!e.target.value) return;
  const res = await fetch(`/api/presets/${encodeURIComponent(e.target.value)}`);
  const data = await res.json();
  midiMapping = data.mapping || {};
  setStatus(`Preset cargado: ${e.target.value}`);
});

(function loop() {
  decks.A.draw();
  decks.B.draw();
  requestAnimationFrame(loop);
})();

refreshTracksAndPresets();
refreshAudioOutputs();
