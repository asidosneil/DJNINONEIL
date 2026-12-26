const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const ctx = new (window.AudioContext || window.webkitAudioContext)();
const master = ctx.createGain();
const limiter = ctx.createDynamicsCompressor();
const analyser = ctx.createAnalyser();
const monitor = ctx.createGain();
analyser.fftSize = 512;

master.connect(limiter).connect(analyser).connect(monitor).connect(ctx.destination);
const recDest = ctx.createMediaStreamDestination();
analyser.connect(recDest);

const echoBus = ctx.createGain();
const echoDelay = ctx.createDelay(1.5);
const echoFb = ctx.createGain();
echoBus.connect(echoDelay).connect(echoFb).connect(echoDelay);
echoDelay.connect(master);

const decks = {};
let crossMode = "xfade";
let auxOn = false, auxSource = null;

function makeDeck(id) {
  const input = ctx.createGain();
  const low = ctx.createBiquadFilter(); low.type = "lowshelf"; low.frequency.value = 180;
  const mid = ctx.createBiquadFilter(); mid.type = "peaking"; mid.frequency.value = 1200; mid.Q.value = 1;
  const high = ctx.createBiquadFilter(); high.type = "highshelf"; high.frequency.value = 6000;
  const filter = ctx.createBiquadFilter(); filter.type = "lowpass"; filter.frequency.value = 20000;
  const gain = ctx.createGain();
  const cross = ctx.createGain();
  const gate = ctx.createGain();
  const send = ctx.createGain(); send.gain.value = 0;

  input.connect(low).connect(mid).connect(high).connect(filter).connect(gain);
  gain.connect(cross);
  cross.connect(gate).connect(master);
  filter.connect(send).connect(echoBus);

  const sinkDest = ctx.createMediaStreamDestination();
  cross.connect(sinkDest);

  const audioEl = new Audio();
  audioEl.srcObject = sinkDest.stream;
  audioEl.autoplay = true;
  audioEl.play().catch(() => {});

  const d = {
    id, buffer: null, peaks: null, source: null, playing: false, muted: false,
    rate: 1, startOffset: 0, startedAt: 0, angle: 0, sinkId: "",
    nodes: { input, low, mid, high, filter, gain, cross, gate, send, sinkDest, audioEl },
  };
  decks[id] = d;
  return d;
}
makeDeck("A");
makeDeck("B");

const pos = d => d.playing ? d.startOffset + (ctx.currentTime - d.startedAt) * d.rate : d.startOffset;
const fmt = t => { t = Math.max(0, t || 0); return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`; };

function toast(msg) {
  const el = document.createElement("div");
  el.className = "toast"; el.textContent = msg;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), 2600);
}

/* ---------- readouts de porcentaje ---------- */
function fmtVal(el) {
  const v = +el.value, min = +el.min, max = +el.max;
  if (el.dataset.fmt === "bipolar") {
    const c = el.dataset.center ? +el.dataset.center : 0;
    const ref = v >= c ? (max - c) : (c - min);
    const p = ref ? Math.round(((v - c) / ref) * 100) : 0;
    return (p > 0 ? "+" : "") + p + "%";
  }
  return Math.round(((v - min) / (max - min)) * 100) + "%";
}
function paint(el) {
  const out = $(`#out-${el.dataset.midiTarget}`);
  if (out) out.textContent = fmtVal(el);
}
$$("input[data-fmt]").forEach(el => {
  paint(el);
  el.addEventListener("input", () => paint(el));
});

/* ---------- ruteo de audio ---------- */
async function refreshDevices() {
  let devices = [];
  try { devices = await navigator.mediaDevices.enumerateDevices(); } catch {}
  const outs = devices.filter(d => d.kind === "audiooutput");
  const ins = devices.filter(d => d.kind === "audioinput");
  ["sink-a", "sink-b"].forEach(id => {
    const sel = $("#" + id);
    const cur = sel.value;
    sel.innerHTML = '<option value="">Predeterminada</option>';
    outs.forEach(d => sel.append(new Option(d.label || `Salida ${d.deviceId.slice(0, 6)}`, d.deviceId)));
    sel.value = cur;
  });
  const inSel = $("#input-dev");
  const curIn = inSel.value;
  inSel.innerHTML = '<option value="">Sin entrada</option>';
  ins.forEach(d => inSel.append(new Option(d.label || `Entrada ${d.deviceId.slice(0, 6)}`, d.deviceId)));
  inSel.value = curIn;
  updateRoutingText();
}

function updateRoutingText() {
  const name = id => {
    const sel = $("#" + id);
    return sel.selectedOptions[0]?.textContent || "Predeterminada";
  };
  $("#routing-now").textContent = `${name("sink-a")} / ${name("sink-b")}`;
}

async function applySink(deckId, deviceId) {
  const d = decks[deckId];
  d.sinkId = deviceId;
  const el = d.nodes.audioEl;
  if (el.setSinkId) {
    try { await el.setSinkId(deviceId || ""); } catch { toast("El navegador rechazó esa salida"); }
  }
  d.nodes.gate.gain.value = deviceId ? 0 : 1;
  updateRoutingText();
}

["sink-a", "sink-b"].forEach(id =>
  $("#" + id).addEventListener("change", e => {
    const deckId = id === "sink-a" ? "A" : "B";
    applySink(deckId, e.target.value);
    toast(`Deck ${deckId} → ${e.target.selectedOptions[0].textContent}`);
  })
);

async function setAux() {
  if (auxSource) { auxSource.disconnect(); auxSource = null; }
  const id = $("#input-dev").value;
  if (!auxOn || !id) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: { exact: id }, echoCancellation: false, noiseSuppression: false },
    });
    auxSource = ctx.createMediaStreamSource(stream);
    auxSource.connect(master);
    toast("Entrada AUX activa");
  } catch { toast("No se pudo abrir la entrada"); }
}

$("#btn-aux").addEventListener("click", e => {
  auxOn = !auxOn;
  e.target.textContent = auxOn ? "AUX ON" : "AUX OFF";
  e.target.classList.toggle("active", auxOn);
  setAux();
});
$("#input-dev").addEventListener("change", setAux);
$("#btn-devices").addEventListener("click", async () => {
  try { await navigator.mediaDevices.getUserMedia({ audio: true }); } catch {}
  refreshDevices();
});

/* ---------- crossfader y modo ---------- */
function applyCross() {
  const x = +$("#crossfader").value;
  const a = crossMode === "both" ? 1 : Math.cos(x * Math.PI / 2);
  const b = crossMode === "both" ? 1 : Math.sin(x * Math.PI / 2);
  decks.A.nodes.cross.gain.value = decks.A.muted ? 0 : a;
  decks.B.nodes.cross.gain.value = decks.B.muted ? 0 : b;
}
$("#crossfader").addEventListener("input", applyCross);
$("#mode-xfade").addEventListener("click", () => {
  crossMode = "xfade";
  $("#mode-xfade").classList.add("active"); $("#mode-both").classList.remove("active");
  applyCross();
});
$("#mode-both").addEventListener("click", () => {
  crossMode = "both";
  $("#mode-both").classList.add("active"); $("#mode-xfade").classList.remove("active");
  applyCross();
});
applyCross();

$$(".mute").forEach(b =>
  b.addEventListener("click", () => {
    const d = decks[b.dataset.mute];
    d.muted = !d.muted;
    b.classList.toggle("on", d.muted);
    applyCross();
  })
);

$("#master").addEventListener("input", e => { master.gain.value = +e.target.value; });
master.gain.value = 0.9;
$("#echo-time").addEventListener("input", e => { echoDelay.delayTime.value = +e.target.value; });
echoDelay.delayTime.value = 0.32;
echoFb.gain.value = 0.42;

/* ---------- dibujo ---------- */
function drawWave(d) {
  const cv = $(`#wave-${d.id}`);
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (!w) return;
  cv.width = w * dpr; cv.height = h * dpr;
  const g = cv.getContext("2d");
  g.scale(dpr, dpr);
  g.clearRect(0, 0, w, h);
  const accent = d.id === "A" ? "#ff8a3d" : "#38d6ff";
  const dur = d.buffer?.duration || 0;
  const prog = dur ? Math.min(1, pos(d) / dur) : 0;

  if (!d.peaks) {
    g.fillStyle = "#1c232b";
    g.fillRect(0, h / 2 - 1, w, 2);
    return;
  }
  const mid = h / 2, step = d.peaks.length / w;
  for (let x = 0; x < w; x++) {
    const p = d.peaks[Math.floor(x * step)] || 0;
    const amp = Math.max(1, p * (h / 2 - 3));
    g.fillStyle = x / w <= prog ? accent : "#2b3540";
    g.fillRect(x, mid - amp, 1, amp * 2);
  }
  g.fillStyle = "#fff";
  g.fillRect(Math.round(prog * w), 0, 1.5, h);
}

function drawVinyl(d) {
  const cv = $(`#platter-${d.id}`);
  const g = cv.getContext("2d");
  const c = cv.width / 2, R = c * 0.94;
  g.clearRect(0, 0, cv.width, cv.height);

  const grad = g.createRadialGradient(c, c, R * 0.15, c, c, R);
  grad.addColorStop(0, "#1b2229");
  grad.addColorStop(1, "#0a0d11");
  g.fillStyle = grad;
  g.beginPath(); g.arc(c, c, R, 0, Math.PI * 2); g.fill();

  g.strokeStyle = "#20272f"; g.lineWidth = 1;
  for (let r = R * 0.28; r < R * 0.96; r += 5) {
    g.beginPath(); g.arc(c, c, r, 0, Math.PI * 2); g.stroke();
  }

  g.save();
  g.translate(c, c);
  g.rotate(d.angle);
  const accent = d.id === "A" ? "#ff8a3d" : "#38d6ff";
  g.fillStyle = accent;
  g.beginPath(); g.arc(0, 0, R * 0.24, 0, Math.PI * 2); g.fill();
  g.fillStyle = "#05070a";
  g.beginPath(); g.arc(0, 0, R * 0.035, 0, Math.PI * 2); g.fill();
  g.strokeStyle = "#05070a"; g.lineWidth = 4;
  g.beginPath(); g.moveTo(0, -R * 0.26); g.lineTo(0, -R * 0.86); g.stroke();
  g.restore();

  if (d.muted) {
    g.fillStyle = "rgba(255,77,94,.28)";
    g.beginPath(); g.arc(c, c, R, 0, Math.PI * 2); g.fill();
  }
}

function frame() {
  const now = performance.now();
  const dt = Math.min(0.05, (now - (frame.last || now)) / 1000);
  frame.last = now;

  for (const d of Object.values(decks)) {
    if (!d.buffer) continue;
    const dur = d.buffer.duration;
    const p = Math.min(pos(d), dur);
    if (d.playing && p >= dur - 0.02) stopDeck(d);
    d.angle += d.rate * dt * 4.2;
    $(`#time-${d.id}`).textContent = fmt(p);
    $(`#dur-${d.id}`).textContent = fmt(dur);
    $(`#line-${d.id}`).style.width = `${dur ? (p / dur) * 100 : 0}%`;
    drawWave(d);
    drawVinyl(d);
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

/* ---------- carga con progreso ---------- */
function setProg(id, pct) {
  const box = $(`#prog-${id}`);
  box.classList.add("show");
  box.firstElementChild.style.width = `${pct}%`;
  if (pct >= 100) setTimeout(() => box.classList.remove("show"), 900);
}

function uploadFile(deckId, file) {
  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/api/tracks/upload");
  xhr.upload.onprogress = e => {
    if (e.lengthComputable) setProg(deckId, (e.loaded / e.total) * 96);
  };
  xhr.onload = async () => {
    if (xhr.status >= 300) return toast("Subida rechazada");
    setProg(deckId, 100);
    await refreshLibrary();
    loadTrack(decks[deckId], file.name);
  };
  xhr.onerror = () => toast("Error de red al subir");
  const fd = new FormData();
  fd.append("file", file);
  xhr.send(fd);
}

$$(".file-input").forEach(inp =>
  inp.addEventListener("change", () => {
    const f = inp.files?.[0];
    if (f) uploadFile(inp.dataset.deck, f);
  })
);

async function loadTrack(d, name) {
  stopDeck(d);
  setProg(d.id, 8);
  const res = await fetch(`/tracks/${encodeURIComponent(name)}`);
  if (!res.ok) return toast("No se pudo descargar la track");
  setProg(d.id, 45);
  try {
    d.buffer = await ctx.decodeAudioData(await res.arrayBuffer());
  } catch {
    return toast("Formato no decodificable");
  }
  setProg(d.id, 80);
  d.startOffset = 0;
  d.angle = 0;
  $(`#title-${d.id}`).textContent = name;
  try {
    const pk = await fetch(`/api/tracks/${encodeURIComponent(name)}/peaks`);
    d.peaks = pk.ok ? (await pk.json()).peaks : null;
  } catch { d.peaks = null; }
  setProg(d.id, 100);
  toast(`Deck ${d.id}: ${name}`);
}

async function refreshLibrary() {
  const res = await fetch("/api/tracks");
  const { tracks } = await res.json();
  $$(".track-select").forEach(sel => {
    const cur = sel.value;
    sel.innerHTML = "";
    tracks.forEach(t => sel.append(new Option(`${t.name} · ${fmt(t.duration)}`, t.name)));
    if (cur) sel.value = cur;
  });
  const grid = $("#crate-grid");
  grid.innerHTML = "";
  tracks.forEach(t => {
    const item = document.createElement("div");
    item.className = "crate-item";
    item.innerHTML = `<div class="vinyl-mini"></div>
      <div class="crate-name">${t.name}</div>
      <div class="deck-pick"><button data-d="A">A</button><button data-d="B">B</button></div>`;
    item.querySelectorAll("button").forEach(b =>
      b.addEventListener("click", () => loadTrack(decks[b.dataset.d], t.name))
    );
    grid.append(item);
  });
  if (!tracks.length) grid.innerHTML = '<span style="font-size:11px;color:#78848f">Caja vacía</span>';
}

$$(".load-btn").forEach(btn =>
  btn.addEventListener("click", () => {
    const sel = $(`.track-select[data-deck="${btn.dataset.deck}"]`);
    if (sel.value) loadTrack(decks[btn.dataset.deck], sel.value);
  })
);
$("#btn-refresh-crate").addEventListener("click", refreshLibrary);

/* ---------- transporte ---------- */
function startDeck(d) {
  if (!d.buffer) return toast(`Deck ${d.id} vacío`);
  if (ctx.state === "suspended") ctx.resume();
  if (d.startOffset >= d.buffer.duration - 0.02) d.startOffset = 0;
  const src = ctx.createBufferSource();
  src.buffer = d.buffer;
  src.playbackRate.value = d.rate;
  src.connect(d.nodes.input);
  src.start(0, d.startOffset);
  src.onended = () => { if (d.source === src) d.playing = false; };
  d.source = src;
  d.startedAt = ctx.currentTime;
  d.playing = true;
  const btn = $(`[data-action="play"][data-deck="${d.id}"]`);
  btn.textContent = "PAUSE";
  btn.classList.add("armed");
  $("#led-state").classList.add("on");
}

function stopDeck(d) {
  if (d.source) {
    d.startOffset = Math.min(pos(d), d.buffer?.duration || 0);
    try { d.source.onended = null; d.source.stop(); } catch {}
    d.source = null;
  }
  d.playing = false;
  const btn = $(`[data-action="play"][data-deck="${d.id}"]`);
  if (btn) { btn.textContent = "PLAY"; btn.classList.remove("armed"); }
}

function toggleDeck(d) { d.playing ? stopDeck(d) : startDeck(d); }
function cueDeck(d) { if (d.buffer) { stopDeck(d); d.startOffset = 0; } }

$$(".pad").forEach(pad => {
  const d = () => decks[pad.dataset.deck];
  if (pad.dataset.action === "play") pad.addEventListener("click", () => toggleDeck(d()));
  if (pad.dataset.action === "cue") pad.addEventListener("pointerdown", () => cueDeck(d()));
  if (pad.dataset.action === "sync") {
    pad.addEventListener("click", () => {
      const other = pad.dataset.deck === "A" ? decks.B : decks.A;
      if (!other.buffer || !other.playing || !d().buffer) return toast("Necesitas el otro deck sonando");
      d().rate = d().buffer.duration / other.buffer.duration;
      const pitch = $(`input[data-control="pitch"][data-deck="${d().id}"]`);
      pitch.value = Math.min(1.5, Math.max(0.5, d().rate));
      paint(pitch);
      if (d().source) d().source.playbackRate.value = d().rate;
      toast(`Deck ${d().id} sincronizado al ${Math.round(d().rate * 100)}%`);
    });
  }
});

/* ---------- controles ---------- */
$$("input[data-control]").forEach(el => {
  el.addEventListener("input", () => {
    const d = decks[el.dataset.deck], v = +el.value;
    if (el.dataset.control === "gain") d.nodes.gain.gain.value = v;
    if (el.dataset.control === "pitch") {
      d.rate = v;
      if (d.source) d.source.playbackRate.value = v;
    }
    if (el.dataset.control === "filter") {
      if (v < 0) { d.nodes.filter.type = "lowpass"; d.nodes.filter.frequency.value = 20000 * Math.pow(0.0015, -v); }
      else if (v > 0) { d.nodes.filter.type = "highpass"; d.nodes.filter.frequency.value = 30 * Math.pow(40, v); }
      else { d.nodes.filter.type = "lowpass"; d.nodes.filter.frequency.value = 20000; }
    }
    if (el.dataset.control === "echo") d.nodes.send.gain.value = v * 0.9;
  });
});

$$("input[data-eq]").forEach(el =>
  el.addEventListener("input", () => {
    decks[el.dataset.deck].nodes[el.dataset.eq].gain.value = +el.value;
  })
);

/* ---------- scratch (vinilo + onda) ---------- */
function scratchSurface(el, deckId) {
  const d = () => decks[deckId];
  let dragging = false, lastAngle = 0, lastTick = 0, wasPlaying = false;

  const angleAt = e => {
    const r = el.getBoundingClientRect();
    return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2));
  };

  const begin = e => {
    if (!d().buffer) return;
    dragging = true;
    wasPlaying = d().playing;
    stopDeck(d());
    lastAngle = angleAt(e);
    el.setPointerCapture?.(e.pointerId);
  };

  const move = e => {
    if (!dragging) return;
    const a = angleAt(e);
    let delta = a - lastAngle;
    if (delta > Math.PI) delta -= Math.PI * 2;
    if (delta < -Math.PI) delta += Math.PI * 2;
    lastAngle = a;
    const deck = d();
    deck.startOffset = Math.max(0, Math.min(deck.buffer.duration - 0.02, deck.startOffset + delta * 0.12));
    deck.angle += delta;
    if (ctx.currentTime - lastTick > 0.06) {
      lastTick = ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = deck.buffer;
      src.playbackRate.value = Math.max(0.3, Math.min(3, Math.abs(delta) * 28));
      src.connect(deck.nodes.input);
      src.start(0, deck.startOffset, 0.08);
    }
  };

  const end = () => {
    if (!dragging) return;
    dragging = false;
    if (wasPlaying) startDeck(d());
  };

  el.addEventListener("pointerdown", begin);
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
}

$$(".platter").forEach(cv => scratchSurface(cv, cv.dataset.midiTarget.endsWith("a") ? "A" : "B"));

$$(".wave").forEach(cv => {
  const d = () => decks[cv.dataset.deck];
  let down = false, wasPlaying = false;
  const seek = e => {
    if (!d().buffer) return;
    const r = cv.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    stopDeck(d());
    d().startOffset = ratio * d().buffer.duration;
  };
  cv.addEventListener("pointerdown", e => {
    if (!d().buffer) return;
    down = true; wasPlaying = d().playing;
    cv.setPointerCapture(e.pointerId);
    seek(e);
  });
  cv.addEventListener("pointermove", e => { if (down) seek(e); });
  cv.addEventListener("pointerup", () => {
    if (!down) return;
    down = false;
    if (wasPlaying) startDeck(d());
  });
});

/* ---------- VU ---------- */
const vuData = new Uint8Array(analyser.fftSize);
(function vu() {
  analyser.getByteTimeDomainData(vuData);
  let peak = 0;
  for (const v of vuData) peak = Math.max(peak, Math.abs(v - 128) / 128);
  $("#vu").style.width = `${Math.min(100, peak * 130)}%`;
  requestAnimationFrame(vu);
})();

/* ---------- grabación ---------- */
let recorder = null, chunks = [];
$("#btn-record").addEventListener("click", () => {
  if (recorder) return recorder.stop();
  recorder = new MediaRecorder(recDest.stream);
  chunks = [];
  recorder.ondataavailable = e => chunks.push(e.data);
  recorder.onstop = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(chunks, { type: "audio/webm" }));
    a.download = `sesion-${Date.now()}.webm`;
    a.click();
    recorder = null;
    $("#btn-record").classList.remove("active");
    $("#led-state").classList.remove("rec");
    toast("Sesión guardada");
  };
  recorder.start();
  $("#btn-record").classList.add("active");
  $("#led-state").classList.add("rec");
  toast("Grabando sesión...");
});

/* ---------- presets ---------- */
const MAPPABLE = $$("[data-midi-target]");
async function refreshPresets() {
  const { presets } = await (await fetch("/api/presets")).json();
  const sel = $("#preset-select");
  sel.innerHTML = '<option value="">Cargar preset...</option>';
  presets.forEach(p => sel.append(new Option(p, p)));
}
function snapshot() {
  const map = {};
  MAPPABLE.forEach(el => { map[el.dataset.midiTarget] = el.type === "range" ? +el.value : true; });
  return { mapping: map };
}
$("#btn-save-preset").addEventListener("click", async () => {
  const name = $("#preset-name").value.trim() || "default";
  await fetch(`/api/presets/${encodeURIComponent(name)}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(snapshot()),
  });
  refreshPresets();
  toast(`Preset "${name}" guardado`);
});
$("#preset-select").addEventListener("change", async e => {
  if (!e.target.value) return;
  const data = await (await fetch(`/api/presets/${encodeURIComponent(e.target.value)}`)).json();
  Object.entries(data.mapping || {}).forEach(([t, v]) => {
    const el = $(`[data-midi-target="${t}"]`);
    if (el?.type === "range") { el.value = v; el.dispatchEvent(new Event("input")); paint(el); }
  });
  toast(`Preset "${e.target.value}" cargado`);
});
$("#btn-del-preset").addEventListener("click", async () => {
  const name = $("#preset-select").value;
  if (!name) return toast("Elige un preset");
  await fetch(`/api/presets/${encodeURIComponent(name)}`, { method: "DELETE" });
  refreshPresets();
  toast("Preset borrado");
});

/* ---------- MIDI + detección de mixer ---------- */
let midiLearn = false, learnTarget = null;
const midiMap = {};

function setModeChip(label, isMixer) {
  const chip = $("#chip-mode");
  chip.textContent = label;
  chip.classList.toggle("mixer", isMixer);
  chip.classList.toggle("online", !isMixer);
}

async function initMidi() {
  if (!navigator.requestMIDIAccess) {
    setModeChip("MODO ONLINE", false);
    return toast("Web MIDI no soportado");
  }
  try {
    const access = await navigator.requestMIDIAccess();
    const names = [...access.inputs.values()].map(i => i.name).filter(Boolean);
    [...access.inputs.values()].forEach(i => { i.onmidimessage = onMidi; });
    if (names.length) setModeChip(`MIXER: ${names[0].slice(0, 22)}`, true);
    else setModeChip("MODO ONLINE", false);
    toast(names.length ? `${names.length} controlador(es) detectado(s)` : "Sin controlador: modo online");
  } catch {
    setModeChip("MODO ONLINE", false);
  }
}

$("#btn-midi-init").addEventListener("click", initMidi);
$("#btn-midi-learn").addEventListener("click", e => {
  midiLearn = !midiLearn;
  e.target.textContent = `MIDI Learn: ${midiLearn ? "ON" : "OFF"}`;
  e.target.classList.toggle("active", midiLearn);
  learnTarget = null;
  if (midiLearn) toast("Toca un control y mueve el fader del hardware");
});

MAPPABLE.forEach(el => el.addEventListener("pointerdown", () => { if (midiLearn) learnTarget = el; }));

function onMidi(msg) {
  const [status, cc, val] = msg.data;
  if ((status & 0xf0) !== 0xb0) return;
  if (midiLearn && learnTarget) {
    midiMap[cc] = learnTarget.dataset.midiTarget;
    toast(`CC ${cc} → ${learnTarget.dataset.midiTarget}`);
    learnTarget = null;
    return;
  }
  const target = midiMap[cc];
  if (!target) return;
  const el = $(`[data-midi-target="${target}"]`);
  if (el?.type === "range") {
    el.value = (val / 127) * (+el.max - +el.min) + +el.min;
    el.dispatchEvent(new Event("input"));
    paint(el);
  }
}

/* ---------- atajos ---------- */
addEventListener("keydown", e => {
  if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
  const k = e.key.toLowerCase();
  if (k === "q") toggleDeck(decks.A);
  if (k === "p") toggleDeck(decks.B);
  if (k === "a") cueDeck(decks.A);
  if (k === "l") cueDeck(decks.B);
  if (k === "r") $("#btn-record").click();
  if (k === "arrowleft" || k === "arrowright") {
    const cf = $("#crossfader");
    cf.value = Math.min(1, Math.max(0, +cf.value + (k === "arrowleft" ? -0.03 : 0.03)));
    cf.dispatchEvent(new Event("input"));
    paint(cf);
  }
});

/* ---------- init ---------- */
refreshLibrary();
refreshPresets();
refreshDevices();
initMidi();
document.addEventListener("pointerdown", () => ctx.state === "suspended" && ctx.resume(), { once: true });
