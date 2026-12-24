import "./styles.css";
import { FFmpeg } from "@ffmpeg/ffmpeg";

/* ------------------------------------------------------------------ *
 * Clipr: trim + crop + compress a screen recording into an X-ready
 * MP4, in one export, entirely in the browser.
 *
 * Limits below come from X's official media upload documentation
 * (docs.x.com, "Media upload best practices").
 * ------------------------------------------------------------------ */

const X_LIMITS = {
  maxBytes: 512 * 1024 * 1024, // standard accounts: 512 MB per Post video
  maxDuration: 20 * 60, // standard accounts: up to 20 minutes per Post video
  minDuration: 0.5,
};

// Output shapes use the resolutions X recommends for playback.
const FORMATS = {
  horizontal: { label: "16:9", w: 1280, h: 720, ratio: 16 / 9 },
  vertical: { label: "9:16", w: 720, h: 1280, ratio: 9 / 16 },
  square: { label: "1:1", w: 720, h: 720, ratio: 1 },
};

// Target video bitrates (kbps) per quality level, chosen for screen content.
const QUALITY = {
  high: { bitrate: 5000, label: "High" },
  balanced: { bitrate: 2800, label: "Balanced" },
  small: { bitrate: 1400, label: "Small file" },
};
const AUDIO_KBPS = 128;
const FPS = 30;
const MIN_SELECTION = 0.5;

const $ = (sel) => document.querySelector(sel);
const els = {
  drop: $("#drop"),
  dropCard: $("#drop-card"),
  dropError: $("#drop-error"),
  pick: $("#btn-pick"),
  sample: $("#btn-sample"),
  fileInput: $("#file-input"),
  editor: $("#editor"),
  replace: $("#btn-replace"),
  fileName: $("#file-name"),
  fileStats: $("#file-stats"),
  stage: $("#stage"),
  stageInner: $("#stage-inner"),
  frame: $("#frame"),
  video: $("#video"),
  cropHint: $("#crop-hint"),
  stageBadge: $("#stage-badge"),
  play: $("#btn-play"),
  timeNow: $("#time-now"),
  timeDur: $("#time-dur"),
  scrub: $("#scrub"),
  loop: $("#loop"),
  timeline: $("#timeline"),
  film: $("#film"),
  shadeL: $("#shade-l"),
  shadeR: $("#shade-r"),
  sel: $("#sel"),
  playhead: $("#playhead"),
  hStart: $("#handle-start"),
  hEnd: $("#handle-end"),
  lblStart: $("#lbl-start"),
  lblEnd: $("#lbl-end"),
  lblLen: $("#lbl-len"),
  lenPresets: $("#len-presets"),
  lenNote: $("#len-note"),
  formats: $("#formats"),
  cropCtl: $("#crop-ctl"),
  cropRange: $("#crop-range"),
  cropPresets: $("#crop-presets"),
  cropLabel: $("#crop-label"),
  quality: $("#quality"),
  keepAudio: $("#keep-audio"),
  sumOut: $("#sum-out"),
  sumLen: $("#sum-len"),
  sumSize: $("#sum-size"),
  sumCheck: $("#sum-check"),
  sumOk: $("#sum-ok"),
  exportBtn: $("#btn-export"),
  progress: $("#progress"),
  progLabel: $("#prog-label"),
  progPct: $("#prog-pct"),
  progFill: $("#prog-fill"),
  cancel: $("#btn-cancel"),
  result: $("#result"),
  resBadge: $("#res-badge"),
  resPreview: $("#res-preview"),
  resVideo: $("#res-video"),
  resDur: $("#res-dur"),
  resRes: $("#res-res"),
  resSize: $("#res-size"),
  resCodec: $("#res-codec"),
  download: $("#btn-download"),
  sideError: $("#side-error"),
};

const state = {
  file: null,
  url: null,
  name: "",
  duration: 0,
  width: 0,
  height: 0,
  size: 0,
  hasAudio: null, // null = unknown until probed
  start: 0,
  end: 0,
  format: "horizontal",
  crop: 0.5, // 0..1 along the axis that gets cropped
  quality: "balanced",
  keepAudio: true,
  resultUrl: null,
  exporting: false,
};

/* ---------------------------- helpers ---------------------------- */

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

function fmtTime(t, tenths = true) {
  t = Math.max(0, t);
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  if (!tenths) return m + ":" + String(Math.floor(s)).padStart(2, "0");
  return m + ":" + s.toFixed(1).padStart(4, "0");
}

function fmtBytes(b) {
  if (b < 1024 * 1024) return (b / 1024).toFixed(0) + " KB";
  if (b < 1024 * 1024 * 1024) return (b / (1024 * 1024)).toFixed(b < 10 * 1024 * 1024 ? 2 : 1) + " MB";
  return (b / (1024 * 1024 * 1024)).toFixed(2) + " GB";
}

function baseName(name) {
  return name.replace(/\.[^.]+$/, "").replace(/[^a-z0-9-_]+/gi, "-").replace(/^-+|-+$/g, "") || "clip";
}

/**
 * Computes the crop rectangle in source pixels for the chosen format.
 * The crop keeps as much of the frame as possible and slides along the
 * axis where there is spare room, controlled by state.crop (0..1).
 */
function cropRect() {
  const { width: W, height: H } = state;
  const r = FORMATS[state.format].ratio;
  let cw, ch;
  if (W / H > r) {
    ch = H;
    cw = H * r;
  } else {
    cw = W;
    ch = W / r;
  }
  cw = Math.min(W, even(cw));
  ch = Math.min(H, even(ch));
  const x = even((W - cw) * state.crop);
  const y = even((H - ch) * state.crop);
  return { cw, ch, x: Math.min(x, W - cw), y: Math.min(y, H - ch), axis: W - cw > 1 ? "x" : H - ch > 1 ? "y" : "none" };
}

/**
 * Output size: X's recommended size for the format (1280x720, 720x1280 or
 * 720x720). Smaller crops are scaled up to that size so the file matches what
 * X expects; dimensions are always even.
 */
function outputSize() {
  const f = FORMATS[state.format];
  return { w: f.w, h: f.h };
}

function selectionLength() {
  return Math.max(0, state.end - state.start);
}

/** Estimated output size in bytes from bitrate × duration, plus container overhead. */
function estimateBytes() {
  const len = selectionLength();
  const v = QUALITY[state.quality].bitrate;
  const a = state.hasAudio !== false && state.keepAudio ? AUDIO_KBPS : 0;
  return ((v + a) * 1000 * len) / 8 + 32 * 1024;
}

/* ---------------------------- loading ---------------------------- */

function showError(el, msg) {
  el.textContent = msg;
  el.hidden = !msg;
}

async function loadFile(file, displayName) {
  if (!file) return;
  showError(els.dropError, "");
  const url = URL.createObjectURL(file);
  const v = els.video;
  v.src = url;
  try {
    await new Promise((resolve, reject) => {
      const ok = () => { cleanup(); resolve(); };
      const bad = () => { cleanup(); reject(new Error("decode")); };
      const cleanup = () => {
        v.removeEventListener("loadedmetadata", ok);
        v.removeEventListener("error", bad);
      };
      v.addEventListener("loadedmetadata", ok);
      v.addEventListener("error", bad);
    });
    // Some WebM recordings report Infinity until you seek to the end.
    if (!isFinite(v.duration)) {
      await new Promise((resolve) => {
        const done = () => { v.removeEventListener("timeupdate", done); resolve(); };
        v.addEventListener("timeupdate", done);
        v.currentTime = 1e7;
        setTimeout(done, 3000);
      });
      v.currentTime = 0;
    }
  } catch {
    URL.revokeObjectURL(url);
    showError(els.dropError, "This file could not be opened as a video in your browser. Try an MP4 (H.264), WebM or MOV file.");
    return;
  }
  if (!v.videoWidth || !v.videoHeight || !isFinite(v.duration) || v.duration < X_LIMITS.minDuration) {
    URL.revokeObjectURL(url);
    showError(els.dropError, "This video is too short or has no picture. X needs videos of at least 0.5 seconds.");
    return;
  }

  if (state.url) URL.revokeObjectURL(state.url);
  Object.assign(state, {
    file,
    url,
    name: displayName || file.name || "recording",
    duration: v.duration,
    width: v.videoWidth,
    height: v.videoHeight,
    size: file.size,
    hasAudio: detectAudio(v),
    start: 0,
    end: Math.min(v.duration, X_LIMITS.maxDuration),
    crop: 0.5,
  });
  v.currentTime = 0;
  clearResult();

  els.fileName.textContent = state.name;
  els.fileStats.textContent = fmtTime(state.duration, false) + " · " + state.width + "×" + state.height + " · " + fmtBytes(state.size);
  els.timeDur.textContent = fmtTime(state.duration);
  els.drop.hidden = true;
  els.editor.hidden = false;
  els.progress.hidden = true;
  // A file dropped on the landing page opens the workspace.
  if (appShellEl && appShellEl.hidden) goEditor();

  layoutPreview();
  renderAll();
  buildFilmstrip();
  probeAudio();
}

/** Best-effort audio detection from the media element (not available everywhere). */
function detectAudio(v) {
  if (typeof v.mozHasAudio === "boolean") return v.mozHasAudio;
  if (v.audioTracks && typeof v.audioTracks.length === "number") return v.audioTracks.length > 0;
  if (typeof v.webkitAudioDecodedByteCount === "number" && v.webkitAudioDecodedByteCount > 0) return true;
  return null;
}

async function loadSample() {
  els.sample.disabled = true;
  try {
    const res = await fetch("./samples/orbit-screen-recording.mp4");
    if (!res.ok) throw new Error("sample " + res.status);
    const blob = await res.blob();
    await loadFile(new File([blob], "orbit-screen-recording.mp4", { type: "video/mp4" }));
  } catch (e) {
    showError(els.dropError, "The sample recording could not be loaded.");
  } finally {
    els.sample.disabled = false;
  }
}

/* ---------------------------- preview ---------------------------- */

function layoutPreview() {
  const inner = els.stageInner;
  const availW = inner.clientWidth;
  const availH = inner.clientHeight;
  if (!availW || !availH || !state.width) return;
  const r = FORMATS[state.format].ratio;
  let fw = availW;
  let fh = fw / r;
  if (fh > availH) {
    fh = availH;
    fw = fh * r;
  }
  const frame = els.frame;
  frame.style.width = fw + "px";
  frame.style.height = fh + "px";

  const c = cropRect();
  const scale = fw / c.cw;
  const v = els.video;
  v.style.width = state.width * scale + "px";
  v.style.height = state.height * scale + "px";
  v.style.left = -c.x * scale + "px";
  v.style.top = -c.y * scale + "px";

  frame.classList.toggle("pannable", c.axis !== "none");
  els.cropHint.hidden = c.axis === "none";
  if (c.axis === "y") els.cropHint.lastChild.textContent = "Drag up or down to reposition";
  else els.cropHint.lastChild.textContent = "Drag to reposition";
  frame.dataset.scale = String(scale);
  frame.dataset.axis = c.axis;

  const out = outputSize();
  els.stageBadge.textContent = FORMATS[state.format].label + " · " + out.w + "×" + out.h;
}

/* ---------------------------- rendering ---------------------------- */

function renderTimeline() {
  const d = state.duration || 1;
  const s = (state.start / d) * 100;
  const e = (state.end / d) * 100;
  els.shadeL.style.width = s + "%";
  els.shadeR.style.width = 100 - e + "%";
  els.sel.style.left = s + "%";
  els.sel.style.width = e - s + "%";
  els.hStart.style.left = s + "%";
  els.hEnd.style.left = e + "%";
  els.hStart.setAttribute("aria-valuemax", state.duration.toFixed(1));
  els.hEnd.setAttribute("aria-valuemax", state.duration.toFixed(1));
  els.hStart.setAttribute("aria-valuenow", state.start.toFixed(1));
  els.hEnd.setAttribute("aria-valuenow", state.end.toFixed(1));
  els.hStart.setAttribute("aria-valuetext", fmtTime(state.start));
  els.hEnd.setAttribute("aria-valuetext", fmtTime(state.end));
  els.lblStart.textContent = fmtTime(state.start);
  els.lblEnd.textContent = fmtTime(state.end);
  els.lblLen.textContent = selectionLength().toFixed(1) + " s";
  renderPlayhead();
}

function renderPlayhead() {
  const d = state.duration || 1;
  const t = els.video.currentTime || 0;
  els.playhead.style.left = (t / d) * 100 + "%";
  els.timeNow.textContent = fmtTime(t);
  els.scrub.value = String(Math.round((t / d) * 1000));
}

function renderPresets() {
  const len = selectionLength();
  const full = Math.min(state.duration, X_LIMITS.maxDuration);
  els.lenPresets.querySelectorAll("button").forEach((b) => {
    const p = b.dataset.len;
    if (p === "full") {
      b.disabled = false;
      b.classList.toggle("on", Math.abs(len - full) < 0.05 && state.start < 0.05);
      b.textContent = state.duration > X_LIMITS.maxDuration ? "Max 20 min" : "Full";
    } else {
      const n = Number(p);
      b.disabled = n >= full - 0.05;
      b.classList.toggle("on", Math.abs(len - n) < 0.05);
    }
  });
  els.lenNote.textContent = state.duration > X_LIMITS.maxDuration ? "Capped at X's 20 min limit" : "";
}

function renderFormats() {
  els.formats.querySelectorAll("button").forEach((b) => {
    b.setAttribute("aria-checked", String(b.dataset.format === state.format));
  });
  const c = cropRect();
  const verticalAxis = c.axis === "y";
  els.cropCtl.classList.toggle("disabled", c.axis === "none");
  els.cropRange.disabled = c.axis === "none";
  els.cropRange.value = String(Math.round(state.crop * 100));
  const labels = verticalAxis ? ["Top", "Middle", "Bottom"] : ["Left", "Center", "Right"];
  els.cropPresets.querySelectorAll("button").forEach((b, i) => {
    b.textContent = labels[i];
    b.classList.toggle("on", Math.abs(Number(b.dataset.pos) - state.crop) < 0.01);
  });
  els.cropLabel.textContent = c.axis === "none" ? "No crop needed" : "Crop position";
}

function renderQuality() {
  els.quality.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.q === state.quality));
  els.keepAudio.disabled = state.hasAudio === false;
  els.keepAudio.parentElement.style.opacity = state.hasAudio === false ? 0.5 : 1;
  els.keepAudio.parentElement.title = state.hasAudio === false ? "This recording has no audio track" : "";
}

function renderSummary() {
  const out = outputSize();
  const audio = state.hasAudio !== false && state.keepAudio;
  els.sumOut.textContent = out.w + "×" + out.h + " · H.264" + (audio ? " + AAC" : "") + " MP4";
  els.sumLen.textContent = selectionLength().toFixed(1) + " s";
  els.sumSize.textContent = "≈ " + fmtBytes(estimateBytes());
  const len = selectionLength();
  let msg = "Within X limits";
  let warn = false;
  if (len < X_LIMITS.minDuration) {
    msg = "Too short for X";
    warn = true;
  } else if (estimateBytes() > X_LIMITS.maxBytes) {
    msg = "Over 512 MB";
    warn = true;
  }
  els.sumOk.textContent = msg;
  els.sumCheck.classList.toggle("warn", warn);
}

function renderAll() {
  renderTimeline();
  renderPresets();
  renderFormats();
  renderQuality();
  renderSummary();
}

/* ---------------------------- filmstrip ---------------------------- */

let filmToken = 0;
async function buildFilmstrip() {
  const token = ++filmToken;
  els.film.innerHTML = "";
  const count = window.innerWidth < 640 ? 6 : 12;
  const canvases = [];
  for (let i = 0; i < count; i++) {
    const c = document.createElement("canvas");
    c.width = 160;
    c.height = 90;
    els.film.appendChild(c);
    canvases.push(c);
  }
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  v.src = state.url;
  try {
    await new Promise((res, rej) => {
      v.addEventListener("loadeddata", res, { once: true });
      v.addEventListener("error", rej, { once: true });
    });
    for (let i = 0; i < count; i++) {
      if (token !== filmToken) return;
      const t = ((i + 0.5) / count) * state.duration;
      await new Promise((res) => {
        const done = () => { v.removeEventListener("seeked", done); res(); };
        v.addEventListener("seeked", done);
        v.currentTime = Math.min(t, Math.max(0, state.duration - 0.05));
        setTimeout(done, 1500);
      });
      const c = canvases[i];
      const ctx = c.getContext("2d");
      // cover-fit the frame into the thumbnail
      const vw = v.videoWidth, vh = v.videoHeight;
      const s = Math.max(c.width / vw, c.height / vh);
      ctx.drawImage(v, (c.width - vw * s) / 2, (c.height - vh * s) / 2, vw * s, vh * s);
    }
  } catch {
    /* thumbnails are decorative */
  }
  v.removeAttribute("src");
  v.load();
}

/* ---------------------------- playback ---------------------------- */

function setPlayingUI(playing) {
  els.play.querySelector(".i-play").hidden = playing;
  els.play.querySelector(".i-pause").hidden = !playing;
  els.play.setAttribute("aria-label", playing ? "Pause" : "Play selection");
}

els.play.addEventListener("click", () => {
  const v = els.video;
  if (v.paused) {
    if (v.currentTime < state.start - 0.01 || v.currentTime >= state.end - 0.05) v.currentTime = state.start;
    v.play().catch(() => {});
  } else {
    v.pause();
  }
});
els.video.addEventListener("play", () => setPlayingUI(true));
els.video.addEventListener("pause", () => setPlayingUI(false));

function tick() {
  const v = els.video;
  if (!v.paused) {
    if (v.currentTime >= state.end - 0.02) {
      if (els.loop.checked) {
        v.currentTime = state.start;
      } else {
        v.pause();
        v.currentTime = state.end;
      }
    }
    renderPlayhead();
    requestAnimationFrame(tick);
  }
}
els.video.addEventListener("play", () => requestAnimationFrame(tick));
els.video.addEventListener("seeked", renderPlayhead);
els.video.addEventListener("timeupdate", renderPlayhead);

function seekTo(t) {
  els.video.currentTime = clamp(t, 0, state.duration);
  renderPlayhead();
}
els.scrub.addEventListener("input", () => seekTo((Number(els.scrub.value) / 1000) * state.duration));

/* ---------------------------- trim handles ---------------------------- */

function timelineTime(clientX) {
  const r = els.timeline.getBoundingClientRect();
  return clamp((clientX - r.left) / r.width, 0, 1) * state.duration;
}

function setStart(t) {
  const maxStart = state.end - MIN_SELECTION;
  state.start = clamp(t, Math.max(0, state.end - X_LIMITS.maxDuration), maxStart);
  if (els.video.currentTime < state.start) seekTo(state.start);
}
function setEnd(t) {
  const minEnd = state.start + MIN_SELECTION;
  state.end = clamp(t, minEnd, Math.min(state.duration, state.start + X_LIMITS.maxDuration));
  if (els.video.currentTime > state.end) seekTo(state.end);
}

function dragHandle(handle, which) {
  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const t = timelineTime(ev.clientX);
      if (which === "start") {
        setStart(t);
        seekTo(state.start);
      } else {
        setEnd(t);
        seekTo(Math.max(state.start, state.end - 0.05));
      }
      clearResult();
      renderAll();
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  });
  handle.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 1 : 0.1;
    let delta = 0;
    if (e.key === "ArrowLeft") delta = -step;
    if (e.key === "ArrowRight") delta = step;
    if (!delta) return;
    e.preventDefault();
    if (which === "start") setStart(state.start + delta);
    else setEnd(state.end + delta);
    clearResult();
    renderAll();
  });
}
dragHandle(els.hStart, "start");
dragHandle(els.hEnd, "end");

// Click on the timeline moves the playhead.
els.timeline.addEventListener("pointerdown", (e) => {
  if (e.target.closest(".handle")) return;
  seekTo(timelineTime(e.clientX));
});

els.lenPresets.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b || b.disabled) return;
  const full = Math.min(state.duration, X_LIMITS.maxDuration);
  const n = b.dataset.len === "full" ? full : Number(b.dataset.len);
  if (b.dataset.len === "full") state.start = 0;
  state.end = Math.min(state.duration, state.start + n);
  if (state.end - state.start < n - 0.01) state.start = Math.max(0, state.end - n);
  seekTo(state.start);
  clearResult();
  renderAll();
});

/* ---------------------------- format + crop ---------------------------- */

els.formats.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  state.format = b.dataset.format;
  clearResult();
  layoutPreview();
  renderAll();
});

function setCrop(v) {
  state.crop = clamp(v, 0, 1);
  clearResult();
  layoutPreview();
  renderFormats();
}
els.cropRange.addEventListener("input", () => setCrop(Number(els.cropRange.value) / 100));
els.cropPresets.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b) setCrop(Number(b.dataset.pos));
});

// Drag inside the preview to pan the crop window.
(() => {
  const frame = els.frame;
  let drag = null;
  frame.addEventListener("pointerdown", (e) => {
    const axis = frame.dataset.axis;
    if (axis === "none") return;
    frame.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, crop: state.crop, axis, scale: Number(frame.dataset.scale) || 1 };
    frame.classList.add("panning");
  });
  frame.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const c = cropRect();
    const delta = drag.axis === "x" ? e.clientX - drag.x : e.clientY - drag.y;
    const spare = drag.axis === "x" ? state.width - c.cw : state.height - c.ch;
    if (spare <= 0) return;
    // Dragging the picture to the right reveals what is on the left.
    setCrop(drag.crop - delta / drag.scale / spare);
  });
  const end = () => {
    drag = null;
    frame.classList.remove("panning");
  };
  frame.addEventListener("pointerup", end);
  frame.addEventListener("pointercancel", end);
})();

els.quality.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  state.quality = b.dataset.q;
  clearResult();
  renderAll();
});
els.keepAudio.addEventListener("change", () => {
  state.keepAudio = els.keepAudio.checked;
  clearResult();
  renderSummary();
});

/* ---------------------------- file input ---------------------------- */

els.pick.addEventListener("click", () => els.fileInput.click());
els.replace.addEventListener("click", () => els.fileInput.click());
els.sample.addEventListener("click", loadSample);
els.fileInput.addEventListener("change", () => {
  const f = els.fileInput.files && els.fileInput.files[0];
  if (f) loadFile(f);
  els.fileInput.value = "";
});

let dragDepth = 0;
window.addEventListener("dragenter", (e) => {
  if (![...(e.dataTransfer?.types || [])].includes("Files")) return;
  dragDepth++;
  document.body.classList.add("dragging");
});
window.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) document.body.classList.remove("dragging");
});
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove("dragging");
  const f = e.dataTransfer?.files?.[0];
  if (!f) return;
  if (state.exporting) return;
  if (!/^video\//.test(f.type) && !/\.(mp4|webm|mov|m4v)$/i.test(f.name)) {
    const target = els.editor.hidden ? els.dropError : els.sideError;
    showError(target, "Please drop a video file (MP4, WebM or MOV).");
    return;
  }
  loadFile(f);
});

window.addEventListener("resize", () => layoutPreview());
new ResizeObserver(() => layoutPreview()).observe(els.stage);

/* ---------------------------- FFmpeg ---------------------------- */

let ffmpeg = null;
let ffmpegLoading = null;
const logs = [];

function assetURL(path) {
  return new URL(path, document.baseURI).href;
}

async function getFFmpeg(onStatus) {
  if (ffmpeg && ffmpeg.loaded) return ffmpeg;
  if (ffmpegLoading) return ffmpegLoading;
  ffmpegLoading = (async () => {
    const ff = new FFmpeg();
    ff.on("log", ({ message }) => {
      logs.push(message);
      if (logs.length > 400) logs.shift();
    });
    ff.on("progress", ({ progress }) => {
      if (state.exporting && isFinite(progress)) {
        setProgress(8 + clamp(progress, 0, 1) * 88, "Trimming, cropping and compressing…");
      }
    });
    onStatus && onStatus();
    // Single-threaded core: works on any static host, no special headers needed.
    await ff.load({
      coreURL: assetURL("./ffmpeg/ffmpeg-core.js"),
      wasmURL: assetURL("./ffmpeg/ffmpeg-core.wasm"),
    });
    ffmpeg = ff;
    return ff;
  })();
  try {
    return await ffmpegLoading;
  } finally {
    ffmpegLoading = null;
  }
}

function setProgress(pct, label) {
  pct = clamp(Math.round(pct), 0, 100);
  els.progFill.style.width = pct + "%";
  els.progPct.textContent = pct + "%";
  if (label) els.progLabel.textContent = label;
}

/** Runs ffmpeg -i on the input and reads stream info from its log. */
async function probeAudio() {
  // Probing needs the engine; do it quietly in the background after load.
  try {
    const ff = await getFFmpeg();
    if (state.exporting) return;
    logs.length = 0;
    const inputName = "probe" + extOf(state.name);
    await ff.writeFile(inputName, new Uint8Array(await state.file.arrayBuffer()));
    await ff.exec(["-hide_banner", "-i", inputName]);
    const text = logs.join("\n");
    state.hasAudio = /Stream #\d+:\d+.*: Audio:/.test(text);
    await ff.deleteFile(inputName).catch(() => {});
    renderQuality();
    renderSummary();
  } catch {
    /* keep best-effort detection */
  }
}

function extOf(name) {
  const m = /\.([a-z0-9]{2,5})$/i.exec(name || "");
  return m ? "." + m[1].toLowerCase() : ".mp4";
}

/* ---------------------------- export ---------------------------- */

function clearResult() {
  if (state.resultUrl) {
    URL.revokeObjectURL(state.resultUrl);
    state.resultUrl = null;
  }
  els.result.hidden = true;
}

let cancelled = false;

async function exportForX() {
  if (state.exporting || !state.file) return;
  showError(els.sideError, "");
  clearResult();
  els.video.pause();
  state.exporting = true;
  cancelled = false;
  els.exportBtn.disabled = true;
  els.progress.hidden = false;
  setProgress(1, ffmpeg && ffmpeg.loaded ? "Preparing…" : "Loading video engine (first export only)…");

  const t0 = performance.now();
  let inputName = "input" + extOf(state.name);
  const outputName = "clipr-output.mp4";
  try {
    const ff = await getFFmpeg();
    if (cancelled) throw new Error("cancelled");
    setProgress(5, "Preparing…");
    await ff.writeFile(inputName, new Uint8Array(await state.file.arrayBuffer()));

    // Probe streams for audio and rotation.
    logs.length = 0;
    await ff.exec(["-hide_banner", "-i", inputName]);
    const info = logs.join("\n");
    state.hasAudio = /Stream #\d+:\d+.*: Audio:/.test(info);
    renderQuality();

    const c = cropRect();
    const out = outputSize();
    const len = selectionLength();
    let vkbps = QUALITY[state.quality].bitrate;
    const withAudio = state.hasAudio && state.keepAudio;
    // Keep the estimate safely under X's 512 MB limit.
    const maxKbps = ((X_LIMITS.maxBytes * 0.95 * 8) / 1000 / len) - (withAudio ? AUDIO_KBPS : 0);
    vkbps = Math.max(300, Math.floor(Math.min(vkbps, maxKbps)));

    const filters = [
      "crop=" + c.cw + ":" + c.ch + ":" + c.x + ":" + c.y,
      "scale=" + out.w + ":" + out.h + ":flags=lanczos",
      "fps=" + FPS,
      "setsar=1",
      "format=yuv420p",
    ].join(",");

    const args = [
      "-ss", state.start.toFixed(3),
      "-i", inputName,
      "-t", len.toFixed(3),
      "-map", "0:v:0",
      ...(withAudio ? ["-map", "0:a:0"] : ["-an"]),
      "-vf", filters,
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-profile:v", "high",
      "-b:v", vkbps + "k",
      "-maxrate", Math.round(vkbps * 1.5) + "k",
      "-bufsize", vkbps * 2 + "k",
      ...(withAudio ? ["-c:a", "aac", "-b:a", AUDIO_KBPS + "k", "-ac", "2", "-ar", "44100"] : []),
      "-movflags", "+faststart",
      "-map_metadata", "-1",
      "-y", outputName,
    ];
    setProgress(8, "Trimming, cropping and compressing…");
    const code = await ff.exec(args);
    if (cancelled) throw new Error("cancelled");
    if (code !== 0) throw new Error("encode failed " + code);

    setProgress(97, "Checking the result…");
    const data = await ff.readFile(outputName);
    if (!data || !data.length) throw new Error("empty output");
    const blob = new Blob([data], { type: "video/mp4" });

    // Verify the output by reading it back with the engine.
    logs.length = 0;
    await ff.exec(["-hide_banner", "-i", outputName]);
    const outInfo = logs.join("\n");
    const dm = /Duration: (\d+):(\d+):([\d.]+)/.exec(outInfo);
    const dur = dm ? Number(dm[1]) * 3600 + Number(dm[2]) * 60 + Number(dm[3]) : len;
    const vm = /Video: (\w+)[^\n]*?, (\d{2,5})x(\d{2,5})/.exec(outInfo);
    const am = /Audio: (\w+)/.exec(outInfo);

    await ff.deleteFile(inputName).catch(() => {});
    await ff.deleteFile(outputName).catch(() => {});

    state.resultUrl = URL.createObjectURL(blob);
    els.resVideo.src = state.resultUrl;
    const fmtName = state.format === "horizontal" ? "horizontal" : state.format;
    els.download.href = state.resultUrl;
    els.download.download = "clipr-" + baseName(state.name) + "-" + fmtName + ".mp4";
    els.resDur.textContent = dur.toFixed(1) + " s";
    els.resRes.textContent = vm ? vm[2] + "×" + vm[3] : out.w + "×" + out.h;
    els.resSize.textContent = fmtBytes(blob.size);
    els.resCodec.textContent = vm ? (vm[1] === "h264" ? "H.264" : vm[1]) + (am ? " + " + (am[1] === "aac" ? "AAC" : am[1].toUpperCase()) : "") : "H.264";
    const okForX = blob.size <= X_LIMITS.maxBytes && dur <= X_LIMITS.maxDuration + 0.5 && dur >= X_LIMITS.minDuration;
    els.resBadge.textContent = okForX ? "Within X limits" : "Check limits";
    els.resPreview.classList.toggle("vertical", out.h > out.w);
    els.result.hidden = false;
    setProgress(100, "Done in " + ((performance.now() - t0) / 1000).toFixed(1) + " s");
    window.__cliprLastExport = { size: blob.size, duration: dur, width: vm ? Number(vm[2]) : out.w, height: vm ? Number(vm[3]) : out.h, info: outInfo };
    els.progress.hidden = true;
    if (els.result.getBoundingClientRect().bottom > window.innerHeight) els.result.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (err) {
    if (cancelled || (err && err.message === "cancelled")) {
      els.progress.hidden = true;
    } else {
      console.error(err);
      showError(els.sideError, "The export failed. The video may use a codec this browser engine cannot read, or the file may be too large for browser memory. Try an MP4 (H.264) recording.");
      els.progress.hidden = true;
    }
    if (ffmpeg) {
      await ffmpeg.deleteFile(inputName).catch(() => {});
      await ffmpeg.deleteFile(outputName).catch(() => {});
    }
  } finally {
    state.exporting = false;
    els.exportBtn.disabled = false;
  }
}

els.exportBtn.addEventListener("click", exportForX);
els.cancel.addEventListener("click", () => {
  cancelled = true;
  if (ffmpeg) ffmpeg.terminate();
  ffmpeg = null;
  state.exporting = false;
  els.exportBtn.disabled = false;
  els.progress.hidden = true;
});

/* Debug/testing hook (read-only state snapshot). */
window.__clipr = { state, cropRect, outputSize, estimateBytes };


/* ---------------------------- landing page / workspace views ---------------------------- */
/*
 * The landing page is the default view. The workspace lives at #editor so the
 * browser Back and Forward buttons move between the two views naturally.
 */
const landingEl = $("#landing");
const appShellEl = $("#app-shell");
const menuBtn = $("#lp-menu-btn");
const lpNav = $("#lp-nav");
let currentView = null;

function setMenu(open) {
  if (!menuBtn || !lpNav) return;
  lpNav.classList.toggle("open", open);
  menuBtn.setAttribute("aria-expanded", String(open));
  menuBtn.setAttribute("aria-label", open ? "Close menu" : "Open menu");
  menuBtn.querySelector(".i-menu").hidden = open;
  menuBtn.querySelector(".i-close").hidden = !open;
}

function applyView(view) {
  const editor = view === "editor";
  landingEl.hidden = editor;
  appShellEl.hidden = !editor;
  document.body.classList.toggle("view-editor", editor);
  if (currentView !== view) window.scrollTo(0, 0);
  currentView = view;
  if (editor) {
    // The preview was hidden, so it needs a fresh layout pass.
    requestAnimationFrame(() => layoutPreview());
  }
}

function routeFromHash() {
  const hash = location.hash;
  if (hash === "#editor") {
    applyView("editor");
    return;
  }
  applyView("landing");
  const id = hash.slice(1);
  if (id) {
    const target = document.getElementById(id);
    if (target && landingEl.contains(target)) requestAnimationFrame(() => target.scrollIntoView());
  }
}

function goEditor() {
  if (location.hash !== "#editor") history.pushState(null, "", "#editor");
  applyView("editor");
}

function goHome() {
  if (location.hash) history.pushState(null, "", location.pathname + location.search);
  applyView("landing");
}

document.addEventListener("click", (e) => {
  const openBtn = e.target.closest("[data-open-editor]");
  if (openBtn) {
    e.preventDefault();
    setMenu(false);
    goEditor();
    return;
  }
  const sampleBtn = e.target.closest("[data-try-sample]");
  if (sampleBtn) {
    e.preventDefault();
    setMenu(false);
    goEditor();
    loadSample();
    return;
  }
  const homeLink = e.target.closest("[data-home]");
  if (homeLink) {
    e.preventDefault();
    setMenu(false);
    goHome();
    return;
  }
  const navLink = e.target.closest(".lp-nav a[href^='#']:not([data-open-editor])");
  if (navLink) {
    setMenu(false);
    const id = navLink.getAttribute("href").slice(1);
    const target = document.getElementById(id);
    if (target) {
      e.preventDefault();
      history.pushState(null, "", "#" + id);
      target.scrollIntoView({ behavior: "smooth" });
    }
    return;
  }
  if (lpNav && lpNav.classList.contains("open") && !e.target.closest(".lp-nav") && !e.target.closest("#lp-menu-btn")) setMenu(false);
});

if (menuBtn) menuBtn.addEventListener("click", () => setMenu(!lpNav.classList.contains("open")));
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") setMenu(false);
});
window.addEventListener("popstate", routeFromHash);
window.addEventListener("hashchange", routeFromHash);

routeFromHash();
