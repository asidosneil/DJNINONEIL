const BUILD = "1.3.0";
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const decks = {};

/* ================= verificación de build ================= */
console.log("[Dj Nino Neil Pro] build cliente", BUILD);
fetch("/api/version")
  .then(r => r.json())
  .then(v => {
    const el = $("#build");
    if (!el) return;
    el.textContent = `build ${v.build}`;
    if (v.version !== BUILD) {
      el.classList.add("stale");
      el.textContent = `build ${v.build} · servidor ${v.version}`;
      console.warn("Servidor y cliente no coinciden:", v.version, BUILD);
    }
  })
  .catch(() => {});

/* ================= contexto y cadena maestra ================= */
const ctx = new (window.AudioContext || window.webkitAudioContext)();
const master = ctx.createGain();
const limiter = ctx.createDynamicsCompressor();
const analyser = ctx.createAnalyser();
const specAnalyser = ctx.createAnalyser();
const monitor = ctx.createGain();

analyser.fftSize = 1024;
specAnalyser.fftSize = 2048;
specAnalyser.smoothingTimeConstant = 0.72;

master.connect(limiter);
limiter.connect(analyser);
analyser.connect(monitor);
monitor.connect(ctx.destination);
analyser.connect(specAnalyser);

const recDest = ctx.createMediaStreamDestination();
analyser.connect(recDest);

const echoBus = ctx.createGain();
const echoDelay = ctx.createDelay(1.5);
const echoFb = ctx.createGain();
echoBus.connect(echoDelay).connect(echoFb).connect(echoDelay);
echoDelay.connect(master);

let crossMode = "xfade";
let auxOn = false;
let auxSource = null;
let auxStream = null;

/* ================= desbloqueo ================= */
function unlock() {
  if (ctx.state !== "running") ctx.resume();
  Object.values(decks).forEach(d => d.nodes.sinkEl.play().catch(() => {}));
  if (ctx.state === "running") $("#unlock").classList.add("hide");
}
["pointerdown", "keydown", "touchstart"].forEach(ev =>
  addEventListener(ev, unlock, { passive: true })
);
ctx.onstatechange = () => {
  if (ctx.state === "running") $("#unlock").classList.add("hide");
};
$("#unlock").addEventListener("click", unlock);
if (ctx.state === "running") $("#unlock").classList.add("hide");

/* ================= deck ================= */
function makeDeck(id) {
  const input = ctx.createGain();
  const low = ctx.createBiquadFilter();
  low.type = "lowshelf";
  low.frequency.value = 180;
  const mid = ctx.createBiquadFilter();
  mid.type = "peaking";
  mid.frequency.value = 1200;
  mid.Q.value = 1;
  const high = ctx.createBiquadFilter();
  high.type = "highshelf";
  high.frequency.value = 6000;
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = 20000;
  const gain = ctx.createGain();
  const cross = ctx.createGain();
  const gate = ctx.createGain();
  const send = ctx.createGain();
  send.gain.value = 0;

  input.connect(low).connect(mid).connect(high).connect(filter).connect(gain);
  gain.connect(cross);
  cross.connect(gate).connect(master);
  filter.connect(send).connect(echoBus);

  const sinkDest = ctx.createMediaStreamDestination();
  cross.connect(sinkDest);

  const sinkEl = new Audio();
  sinkEl.srcObject = sinkDest.stream;
  sinkEl.autoplay = true;

  const d = {
    id,
    buffer: null,
    peaks: null,
    srcEl: null,
    elNode: null,
    url: null,
    kind: "buffer",
    source: null,
    playing: false,
    muted: false,
    rate: 1,
    startOffset: 0,
    startedAt: 0,
    angle: 0,
    sinkId: "",
    nodes: { input, low, mid, high, filter, gain, cross, gate, send, sinkDest, sinkEl },
  };
  decks[id] = d;
  return d;
}
makeDeck("A");
makeDeck("B");

const durationOf = d => d.buffer?.duration || d.srcEl?.duration || 0;

const pos = d =>
  d.kind === "element"
    ? d.srcEl?.currentTime || 0
    : d.playing
      ? d.startOffset + (ctx.currentTime - d.startedAt) * d.rate
      : d.startOffset;

const fmt = t => {
  t = Math.max(0, t || 0);
  if (!isFinite(t)) t = 0;
  return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
};

function toast(msg) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), 2800);
}

function diag(deckId, text, isErr = false) {
  const el = $(`#diag-${deckId}`);
  if (!el) return;
  el.textContent = text;
  el.classList.toggle("err", isErr);
}

/* ================= porcentajes ================= */
function fmtVal(el) {
  const v = +el.value;
  const min = +el.min;
  const max = +el.max;
  if (el.dataset.fmt === "bipolar") {
    const c = el.dataset.center ? +el.dataset.center : 0;
    const ref = v >= c ? max - c : c - min;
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

/* ================= dispositivos ================= */
async function refreshDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  let list = [];
  try {
    list = await navigator.mediaDevices.enumerateDevices();
  } catch {
    return;
  }
  const outs = list.filter(d => d.kind === "audiooutput");
  const ins = list.filter(d => d.kind === "audioinput");

  ["sink-a", "sink-b"].forEach(id => {
    const sel = $("#" + id);
    if (!sel) return;
    const cur = sel.value;
    sel.innerHTML = '<option value="">Predeterminada</option>';
    outs.forEach(d =>
      sel.append(new Option(d.label || `Salida ${d.deviceId.slice(0, 6)}`, d.deviceId))
    );
    sel.value = cur;
  });

  const inSel = $("#input-dev");
  if (inSel) {
    const curIn = inSel.value;
    inSel.innerHTML = '<option value="">Sin entrada</option>';
    ins.forEach(d =>
      inSel.append(new Option(d.label || `Entrada ${d.deviceId.slice(0, 6)}`, d.deviceId))
    );
    inSel.value = curIn;
  }
  updateRoutingText();
}

function updateRoutingText() {
  const now = $("#routing-now");
  if (!now) return;
  const name = id => $("#" + id)?.selectedOptions[0]?.textContent || "Predeterminada";
  now.textContent = `${name("sink-a")} / ${name("sink-b")}`;
}

async function applySink(deckId, deviceId) {
  const d = decks[deckId];
  d.sinkId = deviceId;
  try {
    if (d.nodes.sinkEl.setSinkId) await d.nodes.sinkEl.setSinkId(deviceId || "");
  } catch {
    toast("El navegador rechazó esa salida");
  }
  d.nodes.gate.gain.value = deviceId ? 0 : 1;
  d.nodes.sinkEl.play().catch(() => {});
  updateRoutingText();
}

$("#sink-a")?.addEventListener("change", e => applySink("A", e.target.value));
$("#sink-b")?.addEventListener("change", e => applySink("B", e.target.value));

async function setAux() {
  if (auxSource) {
    try { auxSource.disconnect(); } catch {}
    auxSource = null;
  }
  if (auxStream) {
    auxStream.getTracks().forEach(t => t.stop());
    auxStream = null;
  }
  const id = $("#input-dev")?.value;
  if (!auxOn || !id) return;
  try {
    auxStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: { exact: id },
        echoCancellation: false,
        noiseSuppression: false,
      },
    });
    auxSource = ctx.createMediaStreamSource(auxStream);
    auxSource.connect(master);
    toast("Entrada AUX activa");
  } catch {
    toast("No se pudo abrir la entrada");
  }
}

$("#btn-aux")?.addEventListener("click", e => {
  auxOn = !auxOn;
  e.target.textContent = auxOn ? "AUX ON" : "AUX OFF";
  e.target.classList.toggle("active", auxOn);
  setAux();
});
$("#input-dev")?.addEventListener("change", setAux);
$("#btn-devices")?.addEventListener("click", async () => {
  try { await navigator.mediaDevices.getUserMedia({ audio: true }); } catch {}
  refreshDevices();
});

/* ================= mezcla ================= */
function applyCross() {
  const x = +($("#crossfader")?.value ?? 0.5);
  const a = crossMode === "both" ? 1 : Math.cos((x * Math.PI) / 2);
  const b = crossMode === "both" ? 1 : Math.sin((x * Math.PI) / 2);
  decks.A.nodes.cross.gain.value = decks.A.muted ? 0 : a;
  decks.B.nodes.cross.gain.value = decks.B.muted ? 0 : b;
}
$("#crossfader")?.addEventListener("input", applyCross);
$("#mode-xfade")?.addEventListener("click", () => {
  crossMode = "xfade";
  $("#mode-xfade").classList.add("active");
  $("#mode-both").classList.remove("active");
  applyCross();
});
$("#mode-both")?.addEventListener("click", () => {
  crossMode = "both";
  $("#mode-both").classList.add("active");
  $("#mode-xfade").classList.remove("active");
  applyCross();
});
applyCross();

$$(".mute").forEach(btn =>
  btn.addEventListener("click", () => {
    const d = decks[btn.dataset.mute];
    d.muted = !d.muted;
    btn.classList.toggle("on", d.muted);
    applyCross();
  })
);

$("#master")?.addEventListener("input", e => {
  master.gain.value = +e.target.value;
});
master.gain.value = 0.9;

$("#echo-time")?.addEventListener("input", e => {
  echoDelay.delayTime.value = +e.target.value;
});
echoDelay.delayTime.value = 0.32;
echoFb.gain.value = 0.42;

/* ================= dibujo ================= */
function computePeaks(buffer, n = 1200) {
  const ch = buffer.getChannelData(0);
  const step = Math.max(1, Math.floor(ch.length / n));
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let m = 0;
    const end = Math.min((i + 1) * step, ch.length);
    for (let j = i * step; j < end; j++) m = Math.max(m, Math.abs(ch[j]));
    out[i] = m;
  }
  let max = 0;
  for (const v of out) if (v > max) max = v;
  if (max > 0) for (let i = 0; i < out.length; i++) out[i] /= max;
  return out;
}

function drawWave(d) {
  const cv = $(`#wave-${d.id}`);
  if (!cv) return;
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth || cv.width;
  const h = cv.clientHeight || cv.height;
  if (!w || !h) return;
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  const g = cv.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);

  const accent = d.id === "A" ? "#ff8a3d" : "#38d6ff";
  const dur = durationOf(d);
  const prog = dur ? Math.min(1, pos(d) / dur) : 0;

  if (!d.peaks || !d.peaks.length) {
    g.fillStyle = "#243040";
    g.fillRect(0, h / 2 - 1, w, 2);
    return;
  }
  const mid = h / 2;
  const step = d.peaks.length / w;
  for (let x = 0; x < w; x++) {
    const p = d.peaks[Math.floor(x * step)] || 0;
    const amp = Math.max(1.5, p * (h / 2 - 3));
    g.fillStyle = x / w <= prog ? accent : "#33414f";
    g.fillRect(x, mid - amp, 1, amp * 2);
  }
  g.fillStyle = "#ffffff";
  g.fillRect(Math.round(prog * w), 0, 1.5, h);
}

function drawVinyl(d) {
  const cv = $(`#platter-${d.id}`);
  if (!cv) return;
  const g = cv.getContext("2d");
  const c = cv.width / 2;
  const R = c * 0.94;
  g.clearRect(0, 0, cv.width, cv.height);

  const grad = g.createRadialGradient(c, c, R * 0.15, c, c, R);
  grad.addColorStop(0, "#242c35");
  grad.addColorStop(1, "#0c1014");
  g.fillStyle = grad;
  g.beginPath();
  g.arc(c, c, R, 0, Math.PI * 2);
  g.fill();

  g.strokeStyle = "#2f3944";
  g.lineWidth = 1.4;
  for (let r = R * 0.3; r < R * 0.97; r += 5) {
    g.beginPath();
    g.arc(c, c, r, 0, Math.PI * 2);
    g.stroke();
  }

  g.save();
  g.translate(c, c);
  g.rotate(d.angle);
  const accent = d.id === "A" ? "#ff8a3d" : "#38d6ff";
  g.fillStyle = accent;
  g.beginPath();
  g.arc(0, 0, R * 0.26, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "#05070a";
  g.beginPath();
  g.arc(0, 0, R * 0.04, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = "#05070a";
  g.lineWidth = 5;
  g.beginPath();
  g.moveTo(0, -R * 0.28);
  g.lineTo(0, -R * 0.9);
  g.stroke();
  g.restore();

  if (!d.buffer && !d.srcEl) {
    g.fillStyle = "rgba(255,255,255,.28)";
    g.font = "bold 15px Inter, sans-serif";
    g.textAlign = "center";
    g.fillText("SIN TRACK", c, c + 4);
  }
  if (d.muted) {
    g.fillStyle = "rgba(255,77,94,.26)";
    g.beginPath();
    g.arc(c, c, R, 0, Math.PI * 2);
    g.fill();
  }
}

function render() {
  for (const d of Object.values(decks)) {
    const dur = durationOf(d);
    const p = Math.min(pos(d), dur || 0);
    if (d.playing && dur && p >= dur - 0.03) stopDeck(d);
    if (d.playing) d.angle += d.rate * 0.016 * 4.2;

    const tEl = $(`#time-${d.id}`);
    const dEl = $(`#dur-${d.id}`);
    const lEl = $(`#line-${d.id}`);
    if (tEl) tEl.textContent = fmt(p);
    if (dEl) dEl.textContent = fmt(dur);
    if (lEl) lEl.style.width = `${dur ? (p / dur) * 100 : 0}%`;

    drawWave(d);
    drawVinyl(d);
  }
}

let looping = true;
function frame() {
  try {
    render();
  } catch (err) {
    console.error("frame", err);
  }
  if (looping) requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

setInterval(() => {
  if (document.hidden) return;
  looping = false;
  requestAnimationFrame(() => {
    looping = true;
    frame();
  });
}, 2000);

render();

/* ================= carga ================= */
function setProg(id, pct) {
  const box = $(`#prog-${id}`);
  if (!box) return;
  box.classList.add("show");
  if (box.firstElementChild) box.firstElementChild.style.width = `${pct}%`;
  if (pct >= 100) setTimeout(() => box.classList.remove("show"), 900);
}

function resetDeck(d) {
  stopDeck(d);
  if (d.srcEl) {
    try { d.srcEl.pause(); } catch {}
    d.srcEl.removeAttribute("src");
    try { d.srcEl.load(); } catch {}
  }
  if (d.elNode) {
    try { d.elNode.disconnect(); } catch {}
  }
  if (d.url) URL.revokeObjectURL(d.url);
  d.srcEl = null;
  d.elNode = null;
  d.url = null;
  d.buffer = null;
  d.peaks = null;
  d.kind = "buffer";
  d.startOffset = 0;
  d.angle = 0;
  const tEl = $(`#time-${d.id}`);
  const dEl = $(`#dur-${d.id}`);
  const lEl = $(`#line-${d.id}`);
  if (tEl) tEl.textContent = "0:00";
  if (dEl) dEl.textContent = "0:00";
  if (lEl) lEl.style.width = "0%";
}

function uploadFile(deckId, file) {
  diag(deckId, `Subiendo ${file.name}…`);
  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/api/tracks/upload");
  xhr.upload.onprogress = e => {
    if (!e.lengthComputable) return;
    const pct = (e.loaded / e.total) * 96;
    setProg(deckId, pct);
    diag(deckId, `Subiendo ${pct.toFixed(0)}%`);
  };
  xhr.onload = async () => {
    if (xhr.status >= 300) {
      diag(deckId, `Error ${xhr.status} al subir`, true);
      toast(`Subida rechazada (${xhr.status})`);
      return;
    }
    setProg(deckId, 100);
    await refreshLibrary();
    loadTrack(decks[deckId], file.name);
  };
  xhr.onerror = () => {
    diag(deckId, "Error de red al subir", true);
    toast("Error de red al subir");
  };
  const fd = new FormData();
  fd.append("file", file);
  xhr.send(fd);
}

$$(".file-input").forEach(inp =>
  inp.addEventListener("change", () => {
    const f = inp.files?.[0];
    if (f) uploadFile(inp.dataset.deck, f);
    inp.value = "";
  })
);

async function loadTrack(d, name) {
  resetDeck(d);
  const title = $(`#title-${d.id}`);
  if (title) title.textContent = name;
  diag(d.id, `Abriendo ${name}…`);
  setProg(d.id, 10);

  let res;
  try {
    res = await fetch(`/tracks/${encodeURIComponent(name)}`);
  } catch {
    diag(d.id, "Sin conexión con el servidor", true);
    toast("Sin conexión con el servidor");
    return;
  }
  if (!res.ok) {
    diag(d.id, `HTTP ${res.status} al leer el archivo`, true);
    toast(`No se pudo leer la track (${res.status})`);
    return;
  }
  setProg(d.id, 40);

  const blob = await res.blob();
  setProg(d.id, 65);
  const ab = await blob.arrayBuffer();

  try {
    d.buffer = await ctx.decodeAudioData(ab);
    d.kind = "buffer";
    d.peaks = computePeaks(d.buffer, 1400);
  } catch {
    try {
      const url = URL.createObjectURL(blob);
      const el = new Audio();
      el.src = url;
      el.preload = "auto";
      el.crossOrigin = "anonymous";
      await new Promise((ok, fail) => {
        el.onloadedmetadata = ok;
        el.onerror = () => fail(new Error("metadata"));
        setTimeout(fail, 6000);
      });
      d.srcEl = el;
      d.url = url;
      d.kind = "element";
      d.elNode = ctx.createMediaElementSource(el);
      d.elNode.connect(d.nodes.input);
      d.peaks = new Float32Array(600).fill(0.32);
      diag(d.id, `${name} · modo compatible`);
    } catch {
      diag(d.id, "El navegador no puede reproducir este archivo", true);
      setProg(d.id, 100);
      toast("Formato no reproducible");
      return;
    }
  }

  d.startOffset = 0;
  d.angle = 0;
  if (d.kind === "buffer") {
    diag(
      d.id,
      `${name} · ${fmt(d.buffer.duration)} · ${Math.round(d.buffer.sampleRate / 1000)} kHz`
    );
  }
  setProg(d.id, 100);

  drawWave(d);
  drawVinyl(d);
  const dEl = $(`#dur-${d.id}`);
  if (dEl) dEl.textContent = fmt(durationOf(d));
  requestAnimationFrame(() => {
    drawWave(d);
    drawVinyl(d);
  });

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
  if (!grid) return;
  grid.innerHTML = "";
  if (!tracks.length) {
    grid.innerHTML = '<span style="font-size:11px;color:#78848f">Caja vacía</span>';
    return;
  }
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
}

$$(".load-btn").forEach(btn =>
  btn.addEventListener("click", () => {
    const sel = $(`.track-select[data-deck="${btn.dataset.deck}"]`);
    if (sel?.value) loadTrack(decks[btn.dataset.deck], sel.value);
  })
);
$("#btn-refresh-crate")?.addEventListener("click", refreshLibrary);

/* ================= transporte ================= */
async function startDeck(d) {
  const ready = d.buffer || (d.kind === "element" && d.srcEl);
  if (!ready) {
    toast(`Deck ${d.id} vacío`);
    return;
  }
  if (ctx.state !== "running") await ctx.resume();
  d.nodes.sinkEl.play().catch(() => {});

  if (d.kind === "element") {
    d.srcEl.playbackRate = d.rate;
    await d.srcEl.play().catch(() => toast("El navegador bloqueó la reproducción"));
  } else {
    if (d.startOffset >= d.buffer.duration - 0.02) d.startOffset = 0;
    const src = ctx.createBufferSource();
    src.buffer = d.buffer;
    src.playbackRate.value = d.rate;
    src.connect(d.nodes.input);
    src.start(0, d.startOffset);
    src.onended = () => {
      if (d.source === src) d.playing = false;
    };
    d.source = src;
    d.startedAt = ctx.currentTime;
  }
  d.playing = true;
  const btn = $(`[data-action="play"][data-deck="${d.id}"]`);
  if (btn) {
    btn.textContent = "PAUSE";
    btn.classList.add("armed");
  }
  $("#led-state")?.classList.add("on");
}

function stopDeck(d) {
  if (d.kind === "element" && d.srcEl) {
    try { d.srcEl.pause(); } catch {}
  } else if (d.source) {
    d.startOffset = Math.min(pos(d), durationOf(d));
    try { d.source.onended = null; } catch {}
    try { d.source.stop(); } catch {}
    d.source = null;
  }
  d.playing = false;
  const btn = $(`[data-action="play"][data-deck="${d.id}"]`);
  if (btn) {
    btn.textContent = "PLAY";
    btn.classList.remove("armed");
  }
}

function toggleDeck(d) {
  d.playing ? stopDeck(d) : startDeck(d);
}

function seekTo(d, t) {
  const dur = durationOf(d);
  if (!dur) return;
  const target = Math.max(0, Math.min(t, dur - 0.02));
  if (d.kind === "element" && d.srcEl) {
    d.srcEl.currentTime = target;
  } else {
    d.startOffset = target;
    if (d.playing) {
      stopDeck(d);
      startDeck(d);
    }
  }
}

function cueDeck(d) {
  if (!d.buffer && !d.srcEl) return;
  stopDeck(d);
  seekTo(d, 0);
}

function jumpDeck(d, secs) {
  if (!d.buffer && !d.srcEl) return;
  seekTo(d, pos(d) + secs);
  drawWave(d);
}

$$(".pad").forEach(pad => {
  const d = () => decks[pad.dataset.deck];
  const act = pad.dataset.action;
  if (act === "play") pad.addEventListener("click", () => toggleDeck(d()));
  if (act === "cue") pad.addEventListener("pointerdown", () => cueDeck(d()));
  if (act === "stop") pad.addEventListener("click", () => cueDeck(d()));
  if (act === "back") pad.addEventListener("click", () => jumpDeck(d(), -10));
  if (act === "fwd") pad.addEventListener("click", () => jumpDeck(d(), 10));
  if (act === "sync") {
    pad.addEventListener("click", () => {
      const other = pad.dataset.deck === "A" ? decks.B : decks.A;
      const a = durationOf(d());
      const b = durationOf(other);
      if (!a || !b || !other.playing) {
        toast("Necesitas el otro deck sonando");
        return;
      }
      d().rate = a / b;
      const pitch = $(`input[data-control="pitch"][data-deck="${d().id}"]`);
      if (pitch) {
        pitch.value = Math.min(1.5, Math.max(0.5, d().rate));
        paint(pitch);
      }
      if (d().source) d().source.playbackRate.value = d().rate;
      if (d().srcEl) d().srcEl.playbackRate = d().rate;
      toast(`Deck ${d().id} sincronizado al ${Math.round(d().rate * 100)}%`);
    });
  }
});

/* ================= controles ================= */
$$("input[data-control]").forEach(el => {
  el.addEventListener("input", () => {
    const d = decks[el.dataset.deck];
    const v = +el.value;
    if (el.dataset.control === "gain") d.nodes.gain.gain.value = v;
    if (el.dataset.control === "pitch") {
      d.rate = v;
      if (d.source) d.source.playbackRate.value = v;
      if (d.srcEl) d.srcEl.playbackRate = v;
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

$$("input[data-eq]").forEach(el =>
  el.addEventListener("input", () => {
    decks[el.dataset.deck].nodes[el.dataset.eq].gain.value = +el.value;
  })
);

/* ================= scratch ================= */
function scratchSurface(el, deckId) {
  const d = () => decks[deckId];
  let dragging = false;
  let lastAngle = 0;
  let lastTick = 0;
  let wasPlaying = false;

  const angleAt = e => {
    const r = el.getBoundingClientRect();
    return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2));
  };

  el.addEventListener("pointerdown", e => {
    const deck = d();
    if (!deck.buffer && !deck.srcEl) return;
    dragging = true;
    wasPlaying = deck.playing;
    stopDeck(deck);
    lastAngle = angleAt(e);
    el.setPointerCapture?.(e.pointerId);
  });

  el.addEventListener("pointermove", e => {
    if (!dragging) return;
    const a = angleAt(e);
    let delta = a - lastAngle;
    if (delta > Math.PI) delta -= Math.PI * 2;
    if (delta < -Math.PI) delta += Math.PI * 2;
    lastAngle = a;

    const deck = d();
    const speed = Math.max(0.3, Math.min(3, Math.abs(delta) * 28));

    if (deck.kind === "element" && deck.srcEl) {
      deck.srcEl.playbackRate = speed;
      deck.srcEl.currentTime = Math.max(0, deck.srcEl.currentTime + delta * 0.12);
      if (deck.srcEl.paused) deck.srcEl.play().catch(() => {});
      deck.angle += delta;
      return;
    }
    const dur = deck.buffer.duration;
    deck.startOffset = Math.max(0, Math.min(dur - 0.02, deck.startOffset + delta * 0.12));
    deck.angle += delta;
    if (ctx.currentTime - lastTick > 0.06) {
      lastTick = ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = deck.buffer;
      src.playbackRate.value = speed;
      src.connect(deck.nodes.input);
      src.start(0, deck.startOffset, 0.08);
    }
  });

  const end = () => {
    if (!dragging) return;
    dragging = false;
    if (wasPlaying) startDeck(d());
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
}
$$(".platter").forEach(cv => scratchSurface(cv, cv.dataset.deck));

$$(".wave").forEach(cv => {
  const d = () => decks[cv.dataset.deck];
  let down = false;
  let wasPlaying = false;

  const seek = e => {
    const deck = d();
    const dur = durationOf(deck);
    if (!dur) return;
    const r = cv.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    seekTo(deck, ratio * dur);
  };

  cv.addEventListener("pointerdown", e => {
    const deck = d();
    if (!deck.buffer && !deck.srcEl) return;
    down = true;
    wasPlaying = deck.playing;
    cv.setPointerCapture(e.pointerId);
    stopDeck(deck);
    seek(e);
  });
  cv.addEventListener("pointermove", e => {
    if (down) seek(e);
  });
  cv.addEventListener("pointerup", () => {
    if (!down) return;
    down = false;
    if (wasPlaying) startDeck(d());
  });
});

/* ================= VU y espectro ================= */
const timeData = new Uint8Array(analyser.fftSize);
(function vu() {
  try {
    analyser.getByteTimeDomainData(timeData);
    let peak = 0;
    for (const v of timeData) peak = Math.max(peak, Math.abs(v - 128) / 128);
    const el = $("#vu");
    if (el) el.style.width = `${Math.min(100, peak * 130)}%`;
  } catch {}
  requestAnimationFrame(vu);
})();

const specData = new Uint8Array(specAnalyser.frequencyBinCount);
const specCv = $("#spectrum");
const specG = specCv?.getContext("2d");
const BARS = 48;
const peaksHold = new Float32Array(BARS);

(function spectrum() {
  if (specG) {
    try {
      specAnalyser.getByteFrequencyData(specData);
      const w = specCv.width;
      const h = specCv.height;
      specG.clearRect(0, 0, w, h);

      const grad = specG.createLinearGradient(0, h, 0, 0);
      grad.addColorStop(0, "#ff8a3d");
      grad.addColorStop(0.55, "#ffcc4d");
      grad.addColorStop(1, "#38d6ff");
      const barW = w / BARS;

      for (let i = 0; i < BARS; i++) {
        const idx = Math.floor(Math.pow(i / BARS, 1.75) * (specData.length * 0.72));
        const val = (specData[idx] / 255) * h;
        peaksHold[i] = Math.max(peaksHold[i] - h * 0.012, val);
        specG.fillStyle = grad;
        specG.fillRect(i * barW + 1, h - val, barW - 2, val);
        specG.fillStyle = "rgba(255,255,255,.65)";
        specG.fillRect(i * barW + 1, h - peaksHold[i] - 2, barW - 2, 2);
      }
    } catch {}
  }
  requestAnimationFrame(spectrum);
})();

/* ================= grabación ================= */
let recorder = null;
let chunks = [];
$("#btn-record")?.addEventListener("click", () => {
  if (recorder) {
    recorder.stop();
    return;
  }
  if (ctx.state !== "running") {
    toast("Activa el audio primero");
    return;
  }
  recorder = new MediaRecorder(recDest.stream);
  chunks = [];
  recorder.ondataavailable = e => chunks.push(e.data);
  recorder.onstop = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(chunks, { type: "audio/webm" }));
    a.download = `sesion-${Date.now()}.webm`;
    a.click();
    recorder = null;
    $("#btn-record")?.classList.remove("active");
    $("#led-state")?.classList.remove("rec");
    toast("Sesión guardada");
  };
  recorder.start();
  $("#btn-record")?.classList.add("active");
  $("#led-state")?.classList.add("rec");
  toast("Grabando sesión...");
});

/* ================= presets ================= */
const MAPPABLE = $$("[data-midi-target]");

async function refreshPresets() {
  const { presets } = await (await fetch("/api/presets")).json();
  const sel = $("#preset-select");
  if (!sel) return;
  sel.innerHTML = '<option value="">Cargar preset...</option>';
  presets.forEach(p => sel.append(new Option(p, p)));
}

$("#btn-save-preset")?.addEventListener("click", async () => {
  const name = $("#preset-name")?.value.trim() || "default";
  const map = {};
  MAPPABLE.forEach(el => {
    map[el.dataset.midiTarget] = el.type === "range" ? +el.value : true;
  });
  await fetch(`/api/presets/${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mapping: map }),
  });
  refreshPresets();
  toast(`Preset "${name}" guardado`);
});

$("#preset-select")?.addEventListener("change", async e => {
  if (!e.target.value) return;
  const data = await (await fetch(`/api/presets/${encodeURIComponent(e.target.value)}`)).json();
  Object.entries(data.mapping || {}).forEach(([t, v]) => {
    const el = $(`[data-midi-target="${t}"]`);
    if (el?.type === "range") {
      el.value = v;
      el.dispatchEvent(new Event("input"));
      paint(el);
    }
  });
  toast(`Preset "${e.target.value}" cargado`);
});

$("#btn-del-preset")?.addEventListener("click", async () => {
  const name = $("#preset-select")?.value;
  if (!name) {
    toast("Elige un preset");
    return;
  }
  await fetch(`/api/presets/${encodeURIComponent(name)}`, { method: "DELETE" });
  refreshPresets();
  toast("Preset borrado");
});

/* ================= MIDI ================= */
let midiLearn = false;
let learnTarget = null;
const midiMap = {};

function setModeChip(label, isMixer) {
  const chip = $("#chip-mode");
  if (!chip) return;
  chip.textContent = label;
  chip.classList.toggle("mixer", isMixer);
  chip.classList.toggle("online", !isMixer);
}

async function initMidi() {
  if (!navigator.requestMIDIAccess) {
    setModeChip("MODO ONLINE", false);
    return;
  }
  try {
    const access = await navigator.requestMIDIAccess();
    const names = [...access.inputs.values()].map(i => i.name).filter(Boolean);
    [...access.inputs.values()].forEach(i => {
      i.onmidimessage = onMidi;
    });
    if (names.length) setModeChip(`MIXER: ${names[0].slice(0, 22)}`, true);
    else setModeChip("MODO ONLINE", false);
  } catch {
    setModeChip("MODO ONLINE", false);
  }
}

$("#btn-midi-init")?.addEventListener("click", initMidi);
$("#btn-midi-learn")?.addEventListener("click", e => {
  midiLearn = !midiLearn;
  e.target.textContent = `MIDI Learn: ${midiLearn ? "ON" : "OFF"}`;
  e.target.classList.toggle("active", midiLearn);
  learnTarget = null;
  if (midiLearn) toast("Toca un control y mueve el fader del hardware");
});

MAPPABLE.forEach(el =>
  el.addEventListener("pointerdown", () => {
    if (midiLearn) learnTarget = el;
  })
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
  if (el?.type === "range") {
    el.value = (val / 127) * (+el.max - +el.min) + +el.min;
    el.dispatchEvent(new Event("input"));
    paint(el);
  }
}

/* ================= atajos ================= */
addEventListener("keydown", e => {
  if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
  const k = e.key.toLowerCase();
  if (k === "q") toggleDeck(decks.A);
  if (k === "p") toggleDeck(decks.B);
  if (k === "s") cueDeck(decks.A);
  if (k === "a") cueDeck(decks.A);
  if (k === "l") cueDeck(decks.B);
  if (k === "j") jumpDeck(decks.A, -10);
  if (k === "k") jumpDeck(decks.A, 10);
  if (k === "r") $("#btn-record")?.click();
  if (k === "arrowleft" || k === "arrowright") {
    const cf = $("#crossfader");
    if (!cf) return;
    cf.value = Math.min(1, Math.max(0, +cf.value + (k === "arrowleft" ? -0.03 : 0.03)));
    cf.dispatchEvent(new Event("input"));
    paint(cf);
  }
});

/* ================= init ================= */
refreshLibrary();
refreshPresets();
refreshDevices();
initMidi();
