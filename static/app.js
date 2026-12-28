const BUILD = "1.9.2";
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const decks = {};
const reported = { A: "", B: "" };

const cvs = { A: { wave: null, platter: null }, B: { wave: null, platter: null } };
function relink() {
  for (const id of ["A", "B"]) {
    if (!cvs[id].wave) cvs[id].wave = document.getElementById("wave-" + id);
    if (!cvs[id].platter) cvs[id].platter = document.getElementById("platter-" + id);
  }
}
relink();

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
    }
  })
  .catch(() => {});

/* ============ contexto ============ */
const ctx = new (window.AudioContext || window.webkitAudioContext)();
const analyser = ctx.createAnalyser();
const specAnalyser = ctx.createAnalyser();
analyser.fftSize = 1024;
specAnalyser.fftSize = 2048;
specAnalyser.smoothingTimeConstant = 0.72;

const recDest = ctx.createMediaStreamDestination();
analyser.connect(recDest);

const echoBus = ctx.createGain();
const echoDelay = ctx.createDelay(1.5);
const echoFb = ctx.createGain();
echoBus.connect(echoDelay).connect(echoFb).connect(echoDelay);
echoDelay.delayTime.value = 0.32;
echoFb.gain.value = 0.35;

let crossMode = "xfade";
let auxOn = false;
let auxSource = null;
let auxStream = null;

/* ============ física ============ */
const SCRATCH_REF = Math.PI * 3;
const SLICE = 0.085;
const ACCEL = 16;
const FRICTION = 2.6;
const BRAKE_FRICTION = 11;
const V_MAX = Math.PI * 14;
const STOP_EPS = 0.12;
const STEADY_TOL = 0.03;
const ANGLE_K = 4.2;

/* ============ diagnóstico ============ */
function diag(deckId, text, isErr = false) {
  const el = document.getElementById(`diag-${deckId}`);
  if (!el) return;
  if (el.textContent === text) return;
  el.textContent = text;
  el.classList.toggle("err", isErr);
}
function report(d, text, err) {
  if (reported[d.id] === text) return;
  reported[d.id] = text;
  diag(d.id, text, true);
  if (err) console.error("[deck " + d.id + "]", text, err);
}
function ink(d) {
  const cv = cvs[d.id]?.wave;
  if (!cv) return -1;
  const g = cv.getContext("2d", { willReadFrequently: true });
  if (!g) return -2;
  const px = g.getImageData(0, 0, cv.width, cv.height).data;
  let n = 0;
  for (let i = 3; i < px.length; i += 4) if (px[i] > 8) n++;
  return n;
}

/* ============ captura global de errores ============ */
addEventListener("error", ev => {
  for (const d of Object.values(decks)) report(d, "JS: " + (ev.message || "error"), true);
});
addEventListener("unhandledrejection", ev => {
  const msg = ev.reason?.message || String(ev.reason || "promesa");
  for (const d of Object.values(decks)) report(d, "PROMESA: " + msg, true);
});

/* ============ desbloqueo ============ */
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

/* ============ deck ============ */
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
  const send = ctx.createGain();
  send.gain.value = 0;

  input.connect(low).connect(mid).connect(high).connect(filter).connect(gain);
  gain.connect(cross);
  filter.connect(send).connect(echoBus);

  const sinkDest = ctx.createMediaStreamDestination();
  cross.connect(sinkDest);
  cross.connect(analyser);
  echoDelay.connect(cross);

  const sinkEl = new Audio();
  sinkEl.srcObject = sinkDest.stream;
  sinkEl.autoplay = true;

  const d = {
    id, buffer: null, peaks: null, srcEl: null, elNode: null, url: null,
    dur: 0, kind: "buffer", source: null, playMode: "stopped", playing: false,
    muted: false, rate: 1, startOffset: 0, startedAt: 0, angle: 0, sinkId: "",
    scr: { mode: "idle", vel: 0, lastA: 0, lastT: 0, nextAt: 0, wasPlaying: false,
           brake: false, afterCue: false, wave: false, dragging: false },
    nodes: { input, low, mid, high, filter, gain, cross, send, sinkDest, sinkEl },
  };
  decks[id] = d;
  return d;
}
makeDeck("A");
makeDeck("B");

setInterval(() => {
  if (document.hidden) return;
  for (const d of Object.values(decks)) {
    try { paintWave(d); } catch (e) { report(d, "onda: " + e.message, e); }
  }
}, 60);

window.__dj = { decks, cvs, paintWave, drawVinyl, redraw, ink, relink };
window.__ink = () => ({ A: ink(decks.A), B: ink(decks.B) });
window.__probe = () => {
  const out = { build: BUILD, decks: Object.keys(decks) };
  for (const d of Object.values(decks)) {
    out[d.id] = {
      id: d.id, dur: d.dur, kind: d.kind, mode: d.scr.mode, playMode: d.playMode,
      pos: pos(d), peaks: d.peaks ? d.peaks.length : null,
      canvas: cvs[d.id]?.wave ? `${cvs[d.id].wave.width}x${cvs[d.id].wave.height}` : "NULL",
      ink: ink(d),
    };
  }
  console.log(JSON.stringify(out, null, 2));
  return out;
};

/* ============ tiempo ============ */
const durationOf = d => d.dur || 0;

const pos = d => {
  if (d.playMode !== "steady") return d.startOffset;
  const p = d.kind === "element" && d.srcEl
    ? d.srcEl.currentTime
    : d.startOffset + (ctx.currentTime - d.startedAt) * d.rate;
  return d.dur ? Math.min(p, d.dur) : p;
};

const fmt = t => {
  t = Math.max(0, t || 0);
  if (!isFinite(t)) t = 0;
  return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
};
const fmtTenths = t => {
  t = Math.max(0, t || 0);
  if (!isFinite(t)) t = 0;
  return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}.${Math.floor((t * 10) % 10)}`;
};

function toast(msg) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), 3000);
}

function setPlayBtn(d, on) {
  const btn = $(`[data-action="play"][data-deck="${d.id}"]`);
  if (!btn) return;
  btn.textContent = on ? "PAUSE" : "PLAY";
  btn.classList.toggle("armed", on);
}

/* ============ porcentajes ============ */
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

/* ============ picos ============ */
function peaksFromBytes(ab, n = 1600) {
  const u8 = new Uint8Array(ab);
  const out = new Float32Array(n);
  const chunk = Math.max(1, Math.floor(u8.length / n));
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let c = 0;
    const start = i * chunk;
    const end = Math.min(start + chunk, u8.length);
    for (let j = start; j < end; j += 5) {
      sum += Math.abs(u8[j] - 128);
      c++;
    }
    out[i] = c ? sum / c / 128 : 0;
  }
  let max = 0;
  for (const v of out) if (v > max) max = v;
  if (max > 0) for (let i = 0; i < n; i++) out[i] /= max;
  const sm = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    sm[i] = (out[Math.max(0, i - 1)] + out[i] * 2 + out[Math.min(n - 1, i + 1)]) / 4;
  }
  return sm;
}

function peaksFromBuffer(buffer, n = 1600) {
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

/* ============ onda ============ */
function prepCanvas(cv) {
  const rect = cv.getBoundingClientRect();
  let w = Math.round(rect.width);
  let h = Math.round(rect.height);
  if (!w) w = cv.width || 640;
  if (!h) h = cv.height || 104;
  const dpr = window.devicePixelRatio || 1;
  const tw = Math.max(1, Math.round(w * dpr));
  const th = Math.max(1, Math.round(h * dpr));
  if (cv.width !== tw) cv.width = tw;
  if (cv.height !== th) cv.height = th;
  const g = cv.getContext("2d", { willReadFrequently: true });
  if (!g) return null;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, w, h };
}

function paintWave(d) {
  const cv = cvs[d.id]?.wave || document.getElementById("wave-" + d.id);
  if (!cv) { report(d, "canvas de onda ausente"); return; }
  cvs[d.id].wave = cv;
  const p = prepCanvas(cv);
  if (!p) { report(d, "canvas sin contexto 2d"); return; }
  const { g, w, h } = p;
  g.clearRect(0, 0, w, h);

  const accent = d.id === "A" ? "#ff8a3d" : "#38d6ff";
  const dur = durationOf(d);
  const top = 14;

  if (dur) {
    let stepSec = 15;
    if (dur < 60) stepSec = 5;
    else if (dur > 600) stepSec = 60;
    g.strokeStyle = "#1f2a34";
    g.beginPath();
    g.moveTo(0, top + 0.5);
    g.lineTo(w, top + 0.5);
    g.stroke();
    g.font = "9px ui-monospace, monospace";
    g.textAlign = "left";
    for (let t = 0; t <= dur; t += stepSec) {
      const x = (t / dur) * w;
      g.fillStyle = "#2a3540";
      g.fillRect(x, top - 4, 1, 4);
      g.fillStyle = "#55636f";
      g.fillText(fmt(t), Math.min(w - 26, x + 3), 10);
    }
  }

  if (!d.peaks || !d.peaks.length) {
    g.fillStyle = "#43525f";
    g.font = "600 10px Inter, sans-serif";
    g.textAlign = "center";
    g.fillText("SIN ONDA — ELIGE UN ARCHIVO", w / 2, top + (h - top) / 2 + 18);
    return;
  }

  const mid = top + (h - top) / 2;
  const amp = (h - top) / 2 - 3;
  const step = d.peaks.length / w;
  const played = dur ? Math.min(1, pos(d) / dur) : 0;

  for (let x = 0; x < w; x++) {
    const v = d.peaks[Math.floor(x * step)] || 0;
    const a = Math.max(1.5, v * amp);
    const on = x / w <= played;
    g.fillStyle = on ? accent : "#3b4a55";
    g.globalAlpha = on ? 0.95 : 0.6;
    g.fillRect(x, mid - a, 1, a * 2);
  }
  g.globalAlpha = 1;

  if (dur) {
    const x = Math.round(played * w);
    g.fillStyle = "rgba(255,255,255,.10)";
    g.fillRect(0, top, x, h - top);
    g.fillStyle = "#ffffff";
    g.fillRect(x, top, 1.5, h - top);
  }
}

/* ============ vinilo ============ */
function drawVinyl(d) {
  const cv = cvs[d.id]?.platter || document.getElementById("platter-" + d.id);
  if (!cv) { report(d, "canvas del plato ausente"); return; }
  cvs[d.id].platter = cv;
  const g = cv.getContext("2d");
  if (!g) { report(d, "plato sin contexto 2d"); return; }
  const c = cv.width / 2;
  const R = c * 0.94;
  g.clearRect(0, 0, cv.width, cv.height);

  g.save();
  g.translate(c, c);
  g.rotate(d.angle);
  g.strokeStyle = "#05070a";
  g.lineWidth = 5;
  g.beginPath();
  g.moveTo(0, -R * 0.3);
  g.lineTo(0, -R * 0.88);
  g.stroke();
  g.restore();

  if (Math.abs(d.scr.vel) > 0.2) {
    g.strokeStyle = d.scr.vel < 0 ? "#ffcc4d" : d.id === "A" ? "#ff8a3d" : "#38d6ff";
    g.lineWidth = 4;
    g.setLineDash(d.scr.mode === "coast" ? [10, 8] : []);
    g.beginPath();
    g.arc(c, c, R * 0.99, 0, Math.PI * 2);
    g.stroke();
    g.setLineDash([]);
  }
  if (d.muted) {
    g.fillStyle = "rgba(255,77,94,.28)";
    g.beginPath();
    g.arc(c, c, R, 0, Math.PI * 2);
    g.fill();
  }
}

function redraw(d) {
  try { paintWave(d); } catch (e) { report(d, "onda: " + e.message, e); }
  try { drawVinyl(d); } catch (e) { report(d, "plato: " + e.message, e); }
}

/* ============ reloj ============ */
function tickClock() {
  for (const d of Object.values(decks)) {
    const dur = durationOf(d);
    const p = Math.min(pos(d), dur || 0);
    const tEl = document.getElementById(`time-${d.id}`);
    const dEl = document.getElementById(`dur-${d.id}`);
    if (tEl) tEl.textContent = fmtTenths(p);
    if (dEl) dEl.textContent = fmt(dur);
  }
}
setInterval(tickClock, 100);

/* ============ prueba manual ============ */
$("#btn-test")?.addEventListener("click", () => {
  for (const d of Object.values(decks)) {
    const cv = cvs[d.id]?.wave;
    if (!cv) { report(d, "canvas ausente en test", true); continue; }
    const g = cv.getContext("2d", { willReadFrequently: true });
    if (!g) { report(d, "sin contexto en test", true); continue; }
    g.clearRect(0, 0, cv.width, cv.height);
    g.fillStyle = "#ff8a3d";
    for (let x = 0; x < cv.width; x++) {
      const a = (Math.sin(x / 18) * 0.5 + 0.5) * (cv.height / 2 - 6);
      g.fillRect(x, cv.height / 2 - a, 1, a * 2);
    }
    const n = ink(d);
    diag(d.id, `TEST: ${n} px · ${cv.width}×${cv.height}`, n < 100);
  }
});

/* ============ posición ============ */
function advance(d, delta) {
  if (!d.dur) return;
  if (d.kind === "element" && d.srcEl) {
    d.srcEl.currentTime = Math.max(0, Math.min(d.dur - 0.02, d.srcEl.currentTime + delta));
    return;
  }
  d.startOffset = Math.max(0, Math.min(d.dur - 0.02, d.startOffset + delta));
}

function cutSource(d) {
  if (d.source) {
    d.startOffset = Math.min(pos(d), d.dur || 0);
    try { d.source.onended = null; } catch {}
    try { d.source.stop(); } catch {}
    d.source = null;
  }
  if (d.kind === "element" && d.srcEl) {
    try { d.srcEl.pause(); } catch {}
  }
}

/* ============ slices ============ */
function pumpScratch(d) {
  const s = d.scr;
  if (d.kind !== "buffer" || !d.buffer) return;
  const now = ctx.currentTime;
  if (now < s.nextAt) return;
  s.nextAt = now + SLICE * 0.62;

  const speed = Math.abs(s.vel);
  if (speed < 0.35) return;

  const rate = Math.min(3, Math.max(0.25, speed / SCRATCH_REF));
  const reverse = s.vel < 0;
  const len = SLICE * rate;
  const offset = reverse ? Math.max(0, d.startOffset - len) : d.startOffset;

  const src = ctx.createBufferSource();
  src.buffer = d.buffer;
  src.playbackRate.value = rate;

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, now);
  env.gain.linearRampToValueAtTime(1, now + 0.008);
  env.gain.setValueAtTime(1, now + Math.max(0.02, SLICE - 0.02));
  env.gain.linearRampToValueAtTime(0.0001, now + SLICE);

  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 8500;
  lp.Q.value = 0.6;

  src.connect(env).connect(lp).connect(d.nodes.input);
  try {
    src.start(now, Math.max(0, Math.min(offset, d.dur - 0.02)), len + 0.03);
  } catch {}
}

/* ============ motor y estados ============ */
function enterSteady(d) {
  if (d.playMode === "steady") return;
  if (!d.dur) return;

  if (d.kind === "element" && d.srcEl) {
    d.srcEl.currentTime = d.startOffset;
    d.srcEl.playbackRate = d.rate;
    d.srcEl.play().catch(() => {});
    d.playMode = "steady";
    d.playing = true;
    d.scr.mode = "steady";
    setPlayBtn(d, true);
    return;
  }
  if (d.startOffset >= d.dur - 0.05) d.startOffset = 0;
  const src = ctx.createBufferSource();
  src.buffer = d.buffer;
  src.playbackRate.value = d.rate;
  src.connect(d.nodes.input);
  src.start(0, d.startOffset);
  src.onended = () => {
    if (d.source !== src || d.playMode !== "steady") return;
    d.playMode = "stopped";
    d.playing = false;
    d.source = null;
    d.scr.mode = "idle";
    d.scr.vel = 0;
    setPlayBtn(d, false);
  };
  d.source = src;
  d.startedAt = ctx.currentTime;
  d.playMode = "steady";
  d.playing = true;
  d.scr.mode = "steady";
  setPlayBtn(d, true);
}

function platterDrive(d, dt) {
  const s = d.scr;
  if (!d.dur) return;

  /* estable: el audio lo lleva la fuente, el plato solo gira en proporción */
  if (s.mode === "steady") {
    d.angle += d.rate * dt * ANGLE_K;
    return;
  }
  /* mano: el ángulo lo mueve el puntero */
  if (s.mode === "hand") {
    d.angle += s.vel * dt;
    return;
  }
  if (s.mode === "motor") {
    const target = d.rate * SCRATCH_REF;
    const diff = target - s.vel;
    s.vel += Math.sign(diff) * Math.min(Math.abs(diff), ACCEL * dt);
    s.vel = Math.max(-V_MAX, Math.min(V_MAX, s.vel));
    d.angle += s.vel * dt;
    advance(d, s.vel * dt);
    if (Math.abs(diff) < Math.abs(target) * STEADY_TOL + 0.02) {
      enterSteady(d);
      return;
    }
    pumpScratch(d);
    return;
  }
  if (s.mode === "coast") {
    s.vel *= Math.exp(-(s.brake ? BRAKE_FRICTION : FRICTION) * dt);
    d.angle += s.vel * dt;
    if (Math.abs(s.vel) < STOP_EPS) {
      s.vel = 0;
      s.mode = "idle";
      if (s.afterCue) {
        s.afterCue = false;
        d.startOffset = 0;
      }
      if (s.wasPlaying && !s.brake) {
        s.wasPlaying = false;
        startDeck(d);
      } else {
        d.playMode = "stopped";
        d.playing = false;
        setPlayBtn(d, false);
      }
      return;
    }
    advance(d, s.vel * dt);
    pumpScratch(d);
  }
}

let lastT = performance.now();
function render() {
  const now = performance.now();
  const dt = Math.min(0.05, (now - lastT) / 1000);
  lastT = now;
  for (const d of Object.values(decks)) {
    if (d.playMode === "steady" && d.dur && pos(d) >= d.dur - 0.05) {
      stopDeck(d, true);
      setPlayBtn(d, false);
    }
    platterDrive(d, dt);
    try { drawVinyl(d); } catch (e) { report(d, "plato: " + e.message, e); }
  }
}

let looping = true;
function frame() {
  try { render(); } catch (err) { console.error("frame", err); }
  if (looping) requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

/* ============ dispositivos ============ */
async function refreshDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  let list = [];
  try { list = await navigator.mediaDevices.enumerateDevices(); } catch { return; }
  const outs = list.filter(d => d.kind === "audiooutput");
  const ins = list.filter(d => d.kind === "audioinput");

  ["sink-a", "sink-b"].forEach(id => {
    const sel = document.getElementById(id);
    if (!sel) return;
    const cur = sel.value;
    sel.innerHTML = '<option value="">Predeterminada</option>';
    outs.forEach(d =>
      sel.append(new Option(d.label || `Salida ${d.deviceId.slice(0, 6)}`, d.deviceId))
    );
    sel.value = cur;
  });

  const inSel = document.getElementById("input-dev");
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
  const now = document.getElementById("routing-now");
  if (!now) return;
  const name = id => document.getElementById(id)?.selectedOptions[0]?.textContent || "Predeterminada";
  now.textContent = `${name("sink-a")} / ${name("sink-b")}`;
}

async function applySink(deckId, deviceId) {
  const d = decks[deckId];
  d.sinkId = deviceId;
  try {
    if (d.nodes.sinkEl.setSinkId) await d.nodes.sinkEl.setSinkId(deviceId || "");
  } catch { toast("El navegador rechazó esa salida"); }
  d.nodes.sinkEl.play().catch(() => {});
  updateRoutingText();
}

$("#sink-a")?.addEventListener("change", e => applySink("A", e.target.value));
$("#sink-b")?.addEventListener("change", e => applySink("B", e.target.value));

async function setAux() {
  if (auxSource) { try { auxSource.disconnect(); } catch {} auxSource = null; }
  if (auxStream) { auxStream.getTracks().forEach(t => t.stop()); auxStream = null; }
  const id = document.getElementById("input-dev")?.value;
  if (!auxOn || !id) return;
  try {
    auxStream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: { exact: id }, echoCancellation: false, noiseSuppression: false },
    });
    auxSource = ctx.createMediaStreamSource(auxStream);
    auxSource.connect(ctx.destination);
    auxSource.connect(analyser);
    toast("Entrada AUX activa");
  } catch { toast("No se pudo abrir la entrada"); }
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

/* ============ mezcla ============ */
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

let masterTrim = 0.9;
function applyMaster() {
  const v = Math.min(1, masterTrim);
  decks.A.nodes.sinkEl.volume = v;
  decks.B.nodes.sinkEl.volume = v;
}
$("#master")?.addEventListener("input", e => {
  masterTrim = +e.target.value;
  applyMaster();
});
applyMaster();

$("#echo-time")?.addEventListener("input", e => {
  echoDelay.delayTime.value = +e.target.value;
});

/* ============ progreso ============ */
function setProg(id, pct) {
  const box = document.getElementById(`prog-${id}`);
  if (!box) return;
  box.classList.add("show");
  if (box.firstElementChild) box.firstElementChild.style.width = `${pct}%`;
  if (pct >= 100) setTimeout(() => box.classList.remove("show"), 1000);
}

function resetDeck(d) {
  stopDeck(d, true);
  d.scr.mode = "idle";
  d.scr.vel = 0;
  if (d.srcEl) {
    try { d.srcEl.pause(); } catch {}
    d.srcEl.removeAttribute("src");
    try { d.srcEl.load(); } catch {}
  }
  if (d.elNode) { try { d.elNode.disconnect(); } catch {} }
  if (d.url) URL.revokeObjectURL(d.url);
  d.srcEl = null;
  d.elNode = null;
  d.url = null;
  d.buffer = null;
  d.peaks = null;
  d.dur = 0;
  d.kind = "buffer";
  d.startOffset = 0;
  d.angle = 0;
  const tEl = document.getElementById(`time-${d.id}`);
  const dEl = document.getElementById(`dur-${d.id}`);
  if (tEl) tEl.textContent = "0:00.0";
  if (dEl) dEl.textContent = "0:00";
  redraw(d);
}

/* ============ ingesta ============ */
async function ingest(d, name, ab) {
  try {
    resetDeck(d);
    const title = document.getElementById(`title-${d.id}`);
    if (title) title.textContent = name;
    reported[d.id] = "";

    d.peaks = peaksFromBytes(ab, 1600);
    redraw(d);
    diag(d.id, `${name} · ${d.peaks.length} puntos · ${ink(d)} px`);

    if (ctx.state !== "running") { try { await ctx.resume(); } catch {} }

    let decoded = false;
    try {
      d.buffer = await ctx.decodeAudioData(ab.slice(0));
      d.kind = "buffer";
      d.dur = d.buffer.duration;
      d.peaks = peaksFromBuffer(d.buffer, 1600);
      decoded = true;
      redraw(d);
    } catch (err) {
      console.warn("decodeAudioData falló:", err?.name || err);
    }

    if (!decoded) {
      try {
        const blob = new Blob([ab]);
        const url = URL.createObjectURL(blob);
        const el = new Audio();
        el.src = url;
        el.preload = "auto";
        await new Promise((ok, fail) => {
          el.onloadedmetadata = ok;
          el.onerror = () => fail(new Error("metadata"));
          setTimeout(fail, 6000);
        });
        d.srcEl = el;
        d.url = url;
        d.kind = "element";
        d.dur = isFinite(el.duration) ? el.duration : 0;
        d.elNode = ctx.createMediaElementSource(el);
        d.elNode.connect(d.nodes.input);
      } catch (err) {
        diag(d.id, `${name} · onda sí, audio no`, true);
      }
    }

    d.startOffset = 0;
    d.angle = 0;
    if (d.kind === "buffer") {
      diag(d.id, `${name} · ${fmt(d.dur)} · ${Math.round(d.buffer.sampleRate / 1000)} kHz · ${ink(d)} px`);
    } else if (d.srcEl) {
      diag(d.id, `${name} · modo compatible · ${fmt(d.dur)}`);
    }
    redraw(d);
    tickClock();
  } catch (err) {
    report(d, "ingesta: " + err.message, err);
  }
}

/* ============ selección de archivo ============ */
function uploadAndPlay(deckId, file) {
  const d = decks[deckId];
  const title = document.getElementById(`title-${d.id}`);
  if (title) title.textContent = file.name;
  diag(deckId, `Leyendo ${file.name}…`);
  setProg(deckId, 3);

  file.arrayBuffer().then(ab => {
    d.peaks = peaksFromBytes(ab, 1600);
    redraw(d);
    diag(deckId, `Subiendo ${file.name}… · ${ink(d)} px`);

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/tracks/upload");
    xhr.upload.onprogress = e => {
      if (!e.lengthComputable) return;
      const pct = 5 + (e.loaded / e.total) * 90;
      setProg(deckId, pct);
      diag(deckId, `Subiendo ${pct.toFixed(0)}%`);
    };
    xhr.onload = async () => {
      if (xhr.status >= 300) {
        setProg(deckId, 100);
        diag(deckId, `Error ${xhr.status} al subir`, true);
        toast(`Subida rechazada (${xhr.status})`);
        return;
      }
      let note = "";
      try {
        const r = JSON.parse(xhr.responseText);
        note = r.persisted ? "guardada en el repo" : "solo en servidor";
      } catch {}
      setProg(deckId, 100);
      await refreshLibrary();
      await ingest(d, file.name, ab);
      toast(`Deck ${deckId}: ${file.name} · ${note}`);
    };
    xhr.onerror = () => {
      diag(deckId, "Error de red al subir", true);
      toast("Error de red al subir");
    };
    const fd = new FormData();
    fd.append("file", file);
    xhr.send(fd
