const BUILD = "1.9.5";
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const byId = (base, deckId) => document.getElementById(`${base}-${String(deckId).toLowerCase()}`);

const decks = {};
const reported = { A: "", B: "" };

const cvs = { A: { wave: null, platter: null }, B: { wave: null, platter: null } };
function relink() {
  for (const id of ["A", "B"]) {
    cvs[id].wave = byId("wave", id);
    cvs[id].platter = byId("platter", id);
  }
}
relink();

console.log("[Dj Nino Neil Pro] build cliente", BUILD, "canvas:", !!cvs.A.wave, !!cvs.B.wave);

/* ============ chip de audio ============ */
function setAudioChip(state) {
  const c = document.getElementById("audio-chip");
  if (!c) return;
  if (state === "ok") { c.textContent = "AUDIO OK"; c.className = "chip ok"; }
  else if (state === "bad") { c.textContent = "AUDIO BLOQUEADO"; c.className = "chip bad"; }
  else { c.textContent = "AUDIO: TOCA"; c.className = "chip"; }
}
setAudioChip("idle");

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
  const el = byId("diag", deckId);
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

/* ============ errores globales ============ */
addEventListener("error", ev => {
  for (const d of Object.values(decks)) report(d, "JS: " + (ev.message || "error"), true);
});
addEventListener("unhandledrejection", ev => {
  const msg = ev.reason?.message || String(ev.reason || "promesa");
  for (const d of Object.values(decks)) report(d, "PROMESA: " + msg, true);
});

/* ============ activación de audio, sin capa ============ */
function wakeAudio() {
  if (ctx.state === "running") {
    setAudioChip("ok");
    Object.values(decks).forEach(d => d.nodes?.sinkEl?.play().catch(() => {}));
    return Promise.resolve();
  }
  return ctx.resume()
    .then(() => {
      setAudioChip("ok");
      Object.values(decks).forEach(d => d.nodes?.sinkEl?.play().catch(() => {}));
    })
    .catch(err => {
      setAudioChip("bad");
      console.warn("resume:", err?.message || err);
    });
}

["pointerdown", "keydown", "touchstart", "click"].forEach(ev =>
  addEventListener(ev, () => { wakeAudio(); }, { passive: true })
);

ctx.onstatechange = () => {
  setAudioChip(ctx.state === "running" ? "ok" : "idle");
};
setAudioChip(ctx.state === "running" ? "ok" : "idle");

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

window.__dj = { decks, cvs, paintWave, drawVinyl, redraw, ink, relink, wakeAudio, byId };
window.__ink = () => ({ A: ink(decks.A), B: ink(decks.B) });
window.__probe = () => {
  const out = { build: BUILD, ctxState: ctx.state, decks: Object.keys(decks) };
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
  if (!cvs[d.id].wave) cvs[d.id].wave = byId("wave", d.id);
  const cv = cvs[d.id].wave;
  if (!cv) { report(d, "canvas de onda ausente"); return; }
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
  if (!cvs[d.id].platter) cvs[d.id].platter = byId("platter", d.id);
  const cv = cvs[d.id].platter;
  if (!cv) { report(d, "canvas del plato ausente"); return; }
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
    const tEl = byId("time", d.id);
    const dEl = byId("dur", d.id);
    if (tEl) tEl.textContent = fmtTenths(p);
    if (dEl) dEl.textContent = fmt(dur);
  }
}
setInterval(tickClock, 100);

/* ============ prueba manual ============ */
$("#btn-test")?.addEventListener("click", () => {
  for (const d of Object.values(decks)) {
    if (!cvs[d.id].wave) cvs[d.id].wave = byId("wave", d.id);
    const cv = cvs[d.id].wave;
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

/* ============ motor ============ */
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

  if (s.mode === "steady") {
    d.angle += d.rate * dt * ANGLE_K;
    return;
  }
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
  const box = byId("prog", id);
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
  const tEl = byId("time", d.id);
  const dEl = byId("dur", d.id);
  if (tEl) tEl.textContent = "0:00.0";
  if (dEl) dEl.textContent = "0:00";
  redraw(d);
}

/* ============ ingesta ============ */
async function ingest(d, name, ab) {
  try {
    resetDeck(d);
    const title = byId("title", d.id);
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
  const title = byId("title", d.id);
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
    xhr.send(fd);
  }).catch(err => report(d, "lectura local: " + err.message, err));
}

$$(".file-input").forEach(inp =>
  inp.addEventListener("change", () => {
    const f = inp.files?.[0];
    if (f) uploadAndPlay(inp.dataset.deck, f);
    inp.value = "";
  })
);

/* ============ cargar desde biblioteca ============ */
async function loadTrack(d, name) {
  const title = byId("title", d.id);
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
  setProg(d.id, 55);
  const ab = await res.arrayBuffer();
  setProg(d.id, 80);
  await ingest(d, name, ab);
  setProg(d.id, 100);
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

  const grid = document.getElementById("crate-grid");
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

/* ============ transporte ============ */
function startDeck(d) {
  if (!d.buffer && !d.srcEl) { toast(`Deck ${d.id} vacío`); return; }
  if (!d.dur) { toast(`Deck ${d.id} sin duración`); return; }
  wakeAudio();
  cutSource(d);
  d.scr.mode = "motor";
  d.scr.brake = false;
  d.scr.afterCue = false;
  d.scr.wasPlaying = false;
  if (Math.abs(d.scr.vel) < 0.4) d.scr.vel = d.rate * 0.35;
  d.playMode = "spinning";
  d.playing = true;
  setPlayBtn(d, true);
  document.getElementById("led-state")?.classList.add("on");
}

function stopDeck(d, silent) {
  cutSource(d);
  d.scr.mode = "idle";
  d.scr.vel = 0;
  d.playMode = "stopped";
  d.playing = false;
  if (!silent) setPlayBtn(d, false);
}

function pauseDeck(d) {
  if (d.playMode === "stopped" && d.scr.mode === "idle") return;
  cutSource(d);
  d.scr.wasPlaying = false;
  d.scr.brake = true;
  d.scr.mode = "coast";
  d.playMode = "spinning";
  d.playing = false;
  setPlayBtn(d, false);
}

function cueDeck(d) {
  if (!d.buffer && !d.srcEl) return;
  cutSource(d);
  d.scr.wasPlaying = false;
  d.scr.brake = true;
  d.scr.afterCue = true;
  d.scr.mode = "coast";
  d.playMode = "spinning";
  d.playing = false;
  setPlayBtn(d, false);
}

function toggleDeck(d) {
  const moving = d.playMode === "steady" || d.scr.mode === "motor";
  if (moving) pauseDeck(d);
  else startDeck(d);
}

function seekTo(d, t) {
  if (!d.dur) return;
  const target = Math.max(0, Math.min(t, d.dur - 0.05));
  if (d.kind === "element" && d.srcEl) {
    d.srcEl.currentTime = target;
  } else {
    d.startOffset = target;
    if (d.playMode === "steady") {
      cutSource(d);
      d.playMode = "spinning";
      d.scr.mode = "motor";
      d.scr.vel = d.rate * SCRATCH_REF;
      enterSteady(d);
    }
  }
  paintWave(d);
  tickClock();
}

function jumpDeck(d, secs) {
  if (!d.buffer && !d.srcEl) return;
  seekTo(d, pos(d) + secs);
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
      const a = d().dur;
      const b = other.dur;
      if (!a || !b || other.playMode !== "steady") {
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

/* ============ controles ============ */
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

/* ============ superficies ============ */
function scratchStart(d, angle, isWave) {
  if (!d.buffer && !d.srcEl) return;
  const s = d.scr;
  s.wasPlaying = d.playMode === "steady" || s.mode === "motor";
  cutSource(d);
  s.mode = "hand";
  s.dragging = true;
  s.wave = !!isWave;
  s.brake = false;
  s.afterCue = false;
  s.vel = 0;
  s.lastA = angle;
  s.lastT = performance.now();
  s.nextAt = 0;
  d.playMode = "spinning";
  d.playing = false;
  setPlayBtn(d, false);
}

function scratchMove(d, angle) {
  const s = d.scr;
  if (!s.dragging) return;
  const now = performance.now();
  const dt = Math.max(0.008, (now - s.lastT) / 1000);
  let delta = angle - s.lastA;
  if (s.wave) delta = angle;
  else {
    if (delta > Math.PI) delta -= Math.PI * 2;
    if (delta < -Math.PI) delta += Math.PI * 2;
  }
  s.lastA = angle;
  s.lastT = now;
  s.vel = Math.max(-V_MAX, Math.min(V_MAX, delta / dt));
  advance(d, (s.vel / SCRATCH_REF) * dt * 0.9);
  pumpScratch(d);
}

function scratchEnd(d) {
  const s = d.scr;
  if (!s.dragging) return;
  s.dragging = false;
  s.wave = false;
  s.brake = false;
  if (s.wasPlaying) {
    s.wasPlaying = false;
    startDeck(d);
    return;
  }
  s.mode = "coast";
  d.playMode = "spinning";
  d.playing = false;
}

function platterSurface(cv, deckId) {
  const d = () => decks[deckId];
  const angleAt = e => {
    const r = cv.getBoundingClientRect();
    return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2));
  };
  cv.addEventListener("pointerdown", e => {
    if (!d().buffer && !d().srcEl) return;
    cv.setPointerCapture?.(e.pointerId);
    scratchStart(d(), angleAt(e), false);
  });
  cv.addEventListener("pointermove", e => {
    if (d().scr.dragging) scratchMove(d(), angleAt(e));
  });
  const end = () => scratchEnd(d());
  cv.addEventListener("pointerup", end);
  cv.addEventListener("pointercancel", end);
}
$$(".platter").forEach(cv => platterSurface(cv, cv.dataset.deck));

function waveSurface(cv, deckId) {
  const d = () => decks[deckId];
  const ratioAt = e => {
    const r = cv.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  };
  let lastX = 0;
  cv.addEventListener("pointerdown", e => {
    const deck = d();
    if (!deck.buffer && !deck.srcEl) return;
    cv.setPointerCapture(e.pointerId);
    scratchStart(deck, 0, true);
    const target = ratioAt(e) * deck.dur;
    if (deck.kind === "element" && deck.srcEl) deck.srcEl.currentTime = target;
    else deck.startOffset = Math.max(0, Math.min(target, deck.dur - 0.05));
    lastX = e.clientX;
    paintWave(deck);
    tickClock();
  });
  cv.addEventListener("pointermove", e => {
    const deck = d();
    if (!deck.scr.dragging) return;
    if (!deck.dur) return;
    const dx = e.clientX - lastX;
    lastX = e.clientX;
    const target = ratioAt(e) * deck.dur;
    if (deck.kind === "element" && deck.srcEl) deck.srcEl.currentTime = target;
    else deck.startOffset = Math.max(0, Math.min(target, deck.dur - 0.05));
    deck.scr.vel = dx * 26;
    pumpScratch(deck);
    paintWave(deck);
    tickClock();
  });
  const end = () => scratchEnd(d());
  cv.addEventListener("pointerup", end);
  cv.addEventListener("pointercancel", end);
}
$$(".wave").forEach(cv => waveSurface(cv, cv.dataset.deck));

const ro = new ResizeObserver(entries => {
  for (const entry of entries) {
    const id = entry.target.dataset.deck;
    if (id && decks[id]) paintWave(decks[id]);
  }
});
$$(".wave").forEach(cv => ro.observe(cv));

/* ============ VU y espectro ============ */
const timeData = new Uint8Array(analyser.fftSize);
(function vu() {
  try {
    analyser.getByteTimeDomainData(timeData);
    let peak = 0;
    for (const v of timeData) peak = Math.max(peak, Math.abs(v - 128) / 128);
    const el = document.getElementById("vu");
    if (el) el.style.width = `${Math.min(100, peak * 130)}%`;
  } catch {}
  requestAnimationFrame(vu);
})();

const specData = new Uint8Array(specAnalyser.frequencyBinCount);
const specCv = document.getElementById("spectrum");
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

/* ============ grabación ============ */
let recorder = null;
let chunks = [];
$("#btn-record")?.addEventListener("click", () => {
  if (recorder) { recorder.stop(); return; }
  if (ctx.state !== "running") { toast("Activa el audio primero"); return; }
  recorder = new MediaRecorder(recDest.stream);
  chunks = [];
  recorder.ondataavailable = e => chunks.push(e.data);
  recorder.onstop = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(chunks, { type: "audio/webm" }));
    a.download = `sesion-${Date.now()}.webm`;
    a.click();
    recorder = null;
    document.getElementById("btn-record")?.classList.remove("active");
    document.getElementById("led-state")?.classList.remove("rec");
    toast("Sesión guardada");
  };
  recorder.start();
  $("#btn-record")?.classList.add("active");
  document.getElementById("led-state")?.classList.add("rec");
  toast("Grabando sesión...");
});

/* ============ presets ============ */
const MAPPABLE = $$("[data-midi-target]");

async function refreshPresets() {
  const { presets } = await (await fetch("/api/presets")).json();
  const sel = document.getElementById("preset-select");
  if (!sel) return;
  sel.innerHTML = '<option value="">Cargar preset...</option>';
  presets.forEach(p => sel.append(new Option(p, p)));
}

$("#btn-save-preset")?.addEventListener("click", async () => {
  const name = document.getElementById("preset-name")?.value.trim() || "default";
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
  const name = document.getElementById("preset-select")?.value;
  if (!name) { toast("Elige un preset"); return; }
  await fetch(`/api/presets/${encodeURIComponent(name)}`, { method: "DELETE" });
  refreshPresets();
  toast("Preset borrado");
});

/* ============ MIDI ============ */
let midiLearn = false;
let learnTarget = null;
const midiMap = {};

function setModeChip(label, isMixer) {
  const chip = document.getElementById("chip-mode");
  if (!chip) return;
  chip.textContent = label;
  chip.classList.toggle("mixer", isMixer);
  chip.classList.toggle("online", !isMixer);
}

async function initMidi() {
  if (!navigator.requestMIDIAccess) { setModeChip("MODO ONLINE", false); return; }
  try {
    const access = await navigator.requestMIDIAccess();
    const names = [...access.inputs.values()].map(i => i.name).filter(Boolean);
    [...access.inputs.values()].forEach(i => { i.onmidimessage = onMidi; });
    if (names.length) setModeChip(`MIXER: ${names[0].slice(0, 22)}`, true);
    else setModeChip("MODO ONLINE", false);
  } catch { setModeChip("MODO ONLINE", false); }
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
  if (el?.type === "range") {
    el.value = (val / 127) * (+el.max - +el.min) + +el.min;
    el.dispatchEvent(new Event("input"));
    paint(el);
  }
}

/* ============ atajos ============ */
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
    const cf = document.getElementById("crossfader");
    if (!cf) return;
    cf.value = Math.min(1, Math.max(0, +cf.value + (k === "arrowleft" ? -0.03 : 0.03)));
    cf.dispatchEvent(new Event("input"));
    paint(cf);
  }
});

/* ============ init ============ */
setTimeout(relink, 300);
refreshLibrary();
refreshPresets();
refreshDevices();
initMidi();
redraw(decks.A);
redraw(decks.B);
tickClock();
