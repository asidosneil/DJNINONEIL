const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const ctx = new (window.AudioContext || window.webkitAudioContext)();
const master = ctx.createGain();
const limiter = ctx.createDynamicsCompressor();
const analyser = ctx.createAnalyser();
analyser.fftSize = 512;

master.connect(limiter).connect(analyser).connect(ctx.destination);
const streamDest = ctx.createMediaStreamDestination();
limiter.connect(streamDest);

const echoBus = ctx.createGain();
const echoDelay = ctx.createDelay(1.5);
const echoFb = ctx.createGain();
echoBus.connect(echoDelay).connect(echoFb).connect(echoDelay);
echoDelay.connect(master);

const decks = {};

function makeDeck(id) {
  const input = ctx.createGain();
  const low = ctx.createBiquadFilter();
  low.type = "lowshelf"; low.frequency.value = 180;
  const mid = ctx.createBiquadFilter();
  mid.type = "peaking"; mid.frequency.value = 1200; mid.Q.value = 1;
  const high = ctx.createBiquadFilter();
  high.type = "highshelf"; high.frequency.value = 6000;
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass"; filter.frequency.value = 20000;
  const gain = ctx.createGain();
  const cross = ctx.createGain();
  const send = ctx.createGain(); send.gain.value = 0;

  input.connect(low).connect(mid).connect(high).connect(filter).connect(gain);
  gain.connect(cross).connect(master);
  filter.connect(send).connect(echoBus);

  const d = {
    id, buffer: null, peaks: null, source: null, playing: false,
    rate: 1, startOffset: 0, startedAt: 0, nodes: { input, low, mid, high, filter, gain, cross, send },
  };
  decks[id] = d;
  return d;
}
makeDeck("A");
makeDeck("B");

function position(d) {
  return d.playing
    ? d.startOffset + (ctx.currentTime - d.startedAt) * d.rate
    : d.startOffset;
}

function fmt(t) {
  t = Math.max(0, t || 0);
  return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
}

function toast(msg) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), 2600);
}

/* ---------- crossfader / master ---------- */
function applyCrossfader() {
  const x = +$("#crossfader").value;
  decks.A.nodes.cross.gain.value = Math.cos(x * Math.PI / 2);
  decks.B.nodes.cross.gain.value = Math.sin(x * Math.PI / 2);
}
$("#crossfader").addEventListener("input", applyCrossfader);
applyCrossfader();

$("#master").addEventListener("input", e => { master.gain.value = +e.target.value; });
master.gain.value = 0.9;

$("#echo-time").addEventListener("input", e => { echoDelay.delayTime.value = +e.target.value; });
echoDelay.delayTime.value = 0.32;
echoFb.gain.value = 0.42;

/* ---------- waveform ---------- */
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
  const prog = dur ? Math.min(1, position(d) / dur) : 0;

  if (!d.peaks) {
    g.fillStyle = "#1c232b";
    g.fillRect(0, h / 2 - 1, w, 2);
    return;
  }
  const mid = h / 2;
  const step = d.peaks.length / w;
  for (let x = 0; x < w; x++) {
    const p = d.peaks[Math.floor(x * step)] || 0;
    const amp = Math.max(1, p * (h / 2 - 3));
    g.fillStyle = x / w <= prog ? accent : "#2b3540";
    g.fillRect(x, mid - amp, 1, amp * 2);
  }
  g.fillStyle = "#fff";
  g.fillRect(Math.round(prog * w), 0, 1.5, h);
}

function drawPlatter(d) {
  const cv = $(`#platter-${d.id}`);
  const g = cv.getContext("2d");
  const c = cv.width / 2;
  g.clearRect(0, 0, cv.width, cv.height);
  const accent = d.id === "A" ? "#ff8a3d" : "#38d6ff";
  const dur = d.buffer?.duration || 1;
  const ang = (position(d) / dur) * Math.PI * 2 * 8;
  g.save();
  g.translate(c, c);
  g.rotate(ang);
  g.strokeStyle = accent;
  g.globalAlpha = 0.85;
  g.lineWidth = 4;
  g.beginPath(); g.moveTo(0, -c * 0.34); g.lineTo(0, -c * 0.72); g.stroke();
  g.restore();
  g.globalAlpha = 1;
  g.strokeStyle = "#2b3540";
  g.lineWidth = 2;
  g.beginPath(); g.arc(c, c, c * 0.86, 0, Math.PI * 2); g.stroke();
  g.beginPath(); g.arc(c, c, c * 0.22, 0, Math.PI * 2); g.stroke();
  if (d.playing) {
    g.fillStyle = accent;
    g.beginPath(); g.arc(c, c, 7, 0, Math.PI * 2); g.fill();
  }
}

function frame() {
  for (const d of Object.values(decks)) {
    if (!d.buffer) continue;
    const dur = d.buffer.duration;
    const pos = Math.min(position(d), dur);
    if (d.playing && pos >= dur - 0.02) stopDeck(d);
    $(`#time-${d.id}`).textContent = fmt(pos);
    $(`#dur-${d.id}`).textContent = fmt(dur);
    drawWave(d);
    drawPlatter(d);
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

/* ---------- carga ---------- */
async function loadTrack(d, name) {
  stopDeck(d);
  const res = await fetch(`/tracks/${encodeURIComponent(name)}`);
  if (!res.ok) return toast("No se pudo descargar la track");
  d.buffer = await ctx.decodeAudioData(await res.arrayBuffer());
  d.startOffset = 0;
  $(`#title-${d.id}`).textContent = name;
  const pk = await fetch(`/api/tracks/${encodeURIComponent(name)}/peaks`);
  d.peaks = pk.ok ? (await pk.json()).peaks : null;
  toast(`Deck ${d.id}: ${name}`);
}

async function refreshLibrary() {
  const res = await fetch("/api/tracks");
  const { tracks } = await res.json();
  $$(".track-select").forEach(sel => {
    sel.innerHTML = "";
    tracks.forEach(t => {
      const o = document.createElement("option");
      o.value = t.name;
      o.textContent = `${t.name} · ${fmt(t.duration)}`;
      sel.append(o);
    });
  });
}

$$(".load-btn").forEach(btn =>
  btn.addEventListener("click", () => {
    const id = btn.dataset.deck;
    const sel = $(`.track-select[data-deck="${id}"]`);
    if (sel.value) loadTrack(decks[id], sel.value);
  })
);

$$(".file-input").forEach(inp =>
  inp.addEventListener("change", async () => {
    const file = inp.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch("/api/tracks/upload", { method: "POST", body: fd });
    if (!res.ok) return toast("Subida rechazada");
    await refreshLibrary();
    loadTrack(decks[inp.dataset.deck], file.name);
  })
);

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
  $(`[data-action="play"][data-deck="${d.id}"]`).classList.add("armed");
  $("#led-state").classList.add("on");
}

function stopDeck(d) {
  if (d.source) {
    d.startOffset = position(d);
    try { d.source.onended = null; d.source.stop(); } catch {}
    d.source = null;
  }
  d.playing = false;
  $(`[data-action="play"][data-deck="${d.id}"]`).classList.remove("armed");
}

function toggleDeck(d) { d.playing ? stopDeck(d) : startDeck(d); }

function cueDeck(d) {
  if (!d.buffer) return;
  stopDeck(d);
  d.startOffset = 0;
}

$$(".pad").forEach(pad => {
  const d = () => decks[pad.dataset.deck];
  const act = pad.dataset.action;
  if (act === "play") pad.addEventListener("click", () => toggleDeck(d()));
  if (act === "cue") {
    pad.addEventListener("pointerdown", () => cueDeck(d()));
  }
  if (act === "sync") {
    pad.addEventListener("click", () => {
      const other = pad.dataset.deck === "A" ? decks.B : decks.A;
      if (!other.buffer || !other.playing) return toast("El otro deck no suena");
      const dur = d().buffer?.duration;
      if (!dur) return;
      d().rate = d().buffer.duration / other.buffer.duration;
      const pitch = $(`input[data-control="pitch"][data-deck="${d().id}"]`);
      pitch.value = Math.min(1.5, Math.max(0.5, d().rate));
      if (d().source) d().source.playbackRate.value = d().rate;
      pad.classList.add("armed");
      setTimeout(() => pad.classList.remove("armed"), 350);
      toast(`Deck ${d().id} sincronizado`);
    });
  }
});

/* ---------- controles ---------- */
$$('input[data-control]').forEach(el => {
  el.addEventListener("input", () => {
    const d = decks[el.dataset.deck];
    const v = +el.value;
    if (el.dataset.control === "gain") d.nodes.gain.gain.value = v;
    if (el.dataset.control === "pitch") {
      d.rate = v;
      if (d.source) d.source.playbackRate.value = v;
    }
    if (el.dataset.control === "filter") {
      if (v < 0) {
        d.nodes.filter.type = "lowpass";
        d.nodes.filter.frequency.value = 20000 * Math.pow(0.0015, -v);
      } else if (v > 0) {
        d.nodes.filter.type = "highpass";
        d.nodes.filter.frequency.value = 30 * Math.pow(40, v);
      } else {
        d.nodes.filter.type = "lowpass";
        d.nodes.filter.frequency.value = 20000;
      }
    }
    if (el.dataset.control === "echo") d.nodes.send.gain.value = v * 0.9;
  });
});

$$('input[data-eq]').forEach(el => {
  el.addEventListener("input", () => {
    decks[el.dataset.deck].nodes[el.dataset.eq].gain.value = +el.value;
  });
});

/* ---------- seek en waveform ---------- */
$$(".wave").forEach(cv => {
  cv.addEventListener("pointerdown", e => {
    const d = decks[cv.dataset.deck];
    if (!d.buffer) return;
    const r = cv.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const wasPlaying = d.playing;
    stopDeck(d);
    d.startOffset = ratio * d.buffer.duration;
    if (wasPlaying) startDeck(d);
  });
});

/* ---------- scratch ---------- */
$$(".platter").forEach(cv => {
  const d = () => decks[cv.dataset.deck];
  let dragging = false, lastAngle = 0, lastTick = 0;
  const angleOf = e => {
    const r = cv.getBoundingClientRect();
    return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2));
  };
  cv.addEventListener("pointerdown", e => {
    if (!d().buffer) return;
    dragging = true;
    cv.setPointerCapture(e.pointerId);
    lastAngle = angleOf(e);
    stopDeck(d());
  });
  cv.addEventListener("pointermove", e => {
    if (!dragging) return;
    const a = angleOf(e);
    let delta = a - lastAngle;
    if (delta > Math.PI) delta -= Math.PI * 2;
    if (delta < -Math.PI) delta += Math.PI * 2;
    lastAngle = a;
    const deck = d();
    deck.startOffset = Math.max(0, Math.min(deck.buffer.duration - 0.02,
      deck.startOffset + delta * 0.09));
    if (ctx.currentTime - lastTick > 0.07) {
      lastTick = ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = deck.buffer;
      src.playbackRate.value = Math.max(0.25, Math.min(3, Math.abs(delta) * 26));
      src.connect(deck.nodes.input);
      src.start(0, deck.startOffset, 0.09);
    }
  });
  const end = () => { dragging = false; };
  cv.addEventListener("pointerup", end);
  cv.addEventListener("pointercancel", end);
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
  if (recorder) {
    recorder.stop();
    return;
  }
  recorder = new MediaRecorder(streamDest.stream);
  chunks = [];
  recorder.ondataavailable = e => chunks.push(e.data);
  recorder.onstop = () => {
    const blob = new Blob(chunks, { type: "audio/webm" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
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
  toast("Grabando...");
});

/* ---------- presets ---------- */
async function refreshPresets() {
  const { presets } = await (await fetch("/api/presets")).json();
  const sel = $("#preset-select");
  sel.innerHTML = '<option value="">Cargar preset...</option>';
  presets.forEach(p => sel.append(new Option(p, p)));
}

const MAPPABLE = $$("[data-midi-target]");

function snapshot() {
  const map = {};
  MAPPABLE.forEach(el => {
    const t = el.dataset.midiTarget;
    map[t] = el.type === "range" ? +el.value : el.tagName === "CANVAS" ? true : el.value;
  });
  return { mapping: map };
}

function applyPreset(data) {
  const map = data.mapping || {};
  MAPPABLE.forEach(el => {
    const t = el.dataset.midiTarget;
    if (!(t in map)) return;
    if (el.type === "range") {
      el.value = map[t];
      el.dispatchEvent(new Event("input"));
    }
  });
}

$("#btn-save-preset").addEventListener("click", async () => {
  const name = $("#preset-name").value.trim() || "default";
  await fetch(`/api/presets/${encodeURIComponent(name)}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(snapshot()),
  });
  await refreshPresets();
  toast(`Preset "${name}" guardado`);
});

$("#preset-select").addEventListener("change", async e => {
  if (!e.target.value) return;
  applyPreset(await (await fetch(`/api/presets/${encodeURIComponent(e.target.value)}`)).json());
  toast(`Preset "${e.target.value}" cargado`);
});

$("#btn-del-preset").addEventListener("click", async () => {
  const name = $("#preset-select").value;
  if (!name) return toast("Elige un preset");
  await fetch(`/api/presets/${encodeURIComponent(name)}`, { method: "DELETE" });
  await refreshPresets();
  toast(`Preset "${name}" borrado`);
});

/* ---------- MIDI ---------- */
let midiLearn = false, learnTarget = null;
const midiMap = {};

$("#btn-midi-init").addEventListener("click", async () => {
  if (!navigator.requestMIDIAccess) return toast("Web MIDI no soportado");
  const access = await navigator.requestMIDIAccess();
  [...access.inputs.values()].forEach(inp => {
    inp.onmidimessage = onMidi;
  });
  toast("MIDI conectado");
});

$("#btn-midi-learn").addEventListener("click", e => {
  midiLearn = !midiLearn;
  e.target.textContent = `MIDI Learn: ${midiLearn ? "ON" : "OFF"}`;
  e.target.classList.toggle("active", midiLearn);
  learnTarget = null;
  if (midiLearn) toast("Toca un control y luego muévelo en tu hardware");
});

MAPPABLE.forEach(el =>
  el.addEventListener("pointerdown", () => { if (midiLearn) learnTarget = el; })
);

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
  if (el && el.type === "range") {
    el.value = (val / 127) * (+el.max - +el.min) + +el.min;
    el.dispatchEvent(new Event("input"));
  }
}

/* ---------- atajos ---------- */
addEventListener("keydown", e => {
  if (e.target.tagName === "INPUT") return;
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
  }
});

/* ---------- init ---------- */
$("#btn-refresh-audio").addEventListener("click", refreshLibrary);
refreshLibrary();
refreshPresets();
document.addEventListener("pointerdown", () => ctx.state === "suspended" && ctx.resume(), { once: true });
