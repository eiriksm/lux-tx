import { createFeskDecoder } from "./vendor/fesk-rt/fesk-rt.js";

const CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";

function generateId() {
  return Array.from({ length: 4 }, () => CHARS[Math.floor(Math.random() * CHARS.length)]).join("");
}

// Protocol: 64 Hz tick rate, 4 samples per bit, 6 bits per symbol, MSB-first
// Frame: [START 111111] [data symbols…] [CRC] [END 000000]
// Bright = 1, Dark = 0
const TICK_MS = 1000 / 64; // 15.625 ms per tick
const SAMPLES_PER_BIT = 4; // 4 ticks per bit → 62.5 ms per bit
const BITS_PER_SYMBOL = 6;
const START = 0b111111;
const END = 0b000000;
const PAD_SAMPLES = 12; // 187.5 ms of dark lead-in/out

const SYMBOLS = [
  "",
  ..."abcdefghijklmnopqrstuvwxyz",
  " ",
  ..."0123456789",
  ".", ",", "!", "?", "'", "-", ":", ";", "(", ")", "/",
  "@", "#", "&", "+", "=", "_", "~", "*", '"', "%", "\n",
  "A", "B",
  ">",
];

const CHAR_TO_SYMBOL = (() => {
  const table = new Map();
  for (let i = 1; i <= 62; i++) table.set(SYMBOLS[i], i);
  for (let code = 67; code <= 90; code++) {
    table.set(String.fromCharCode(code), table.get(String.fromCharCode(code + 32)));
  }
  return table;
})();

// Text with anything the symbol table can't carry (accents, emoji, other
// scripts…) would lose those characters, so it's sent as unpadded RFC 4648
// base32 of its UTF-8 bytes instead. The alphabet is lowercased to stay
// clear of the dedicated "A"/"B" symbols; the receiver's fesk-rt
// tryDecodeBase32Text() decodes case-insensitively.
const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

function base32Encode(text) {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of new TextEncoder().encode(text)) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

function toWireText(text) {
  return Array.from(text).every((c) => CHAR_TO_SYMBOL.has(c)) ? text : base32Encode(text);
}

function symbolToBits(sym) {
  return Array.from({ length: BITS_PER_SYMBOL }, (_, i) => (sym >> (BITS_PER_SYMBOL - 1 - i)) & 1)
    .map((bit) => bit.toString().repeat(SAMPLES_PER_BIT))
    .join("");
}

function encodeMessage(text) {
  const dataSymbols = Array.from(text)
    .map((c) => CHAR_TO_SYMBOL.get(c) ?? 0)
    .filter((sym) => sym > 0);
  const xor = dataSymbols.reduce((acc, v) => acc ^ v, 0);
  const crc = 1 + (xor % 62);
  const frame = [START, ...dataSymbols, crc, END].map(symbolToBits).join("");
  return "0".repeat(PAD_SAMPLES) + frame + "0".repeat(PAD_SAMPLES);
}

const flash = document.getElementById("flash");
const composer = document.getElementById("composer");
const input = document.getElementById("input");
const timestampBtn = document.getElementById("timestampBtn");
const listenBtn = document.getElementById("listenBtn");
const listenDot = document.getElementById("listenDot");
const listenLabel = document.getElementById("listenLabel");
const channelIdEl = document.getElementById("channelId");
const modeBtn = document.getElementById("modeBtn");
const modeDot = document.getElementById("modeDot");
const modeLabel = document.getElementById("modeLabel");

let listenState = "idle";
let active = false;
const queue = [];
let decoder = null;
let mediaStream = null;
let listenStarting = false;
const pendingResponses = [];
let currentId = "";

// Output mode: "screen" flashes the viewport, "torch" drives the camera's
// flashlight instead (Android Chrome; iOS Safari doesn't expose torch).
let outputMode = "screen";
let modeState = "idle"; // idle | starting | error
let torchTrack = null;
let torchOn = false;

// The flash overlay covers the viewport only while transmitting, so the
// composer keeps a stable, readable background the rest of the time.
function setFlash(bit) {
  if (outputMode === "torch") {
    setTorch(bit === "1");
    return;
  }
  flash.style.backgroundColor = bit === "1" ? "white" : "black";
}

function showFlash() {
  setFlash("0");
  if (outputMode === "screen") flash.classList.remove("hidden");
}

function hideFlash() {
  flash.classList.add("hidden");
  setFlash("0");
}

// setFlash runs every tick but the level only changes on bit boundaries, so
// only hit applyConstraints on an actual edge to keep the camera pipeline quiet.
function setTorch(on) {
  if (!torchTrack || on === torchOn) return;
  torchOn = on;
  torchTrack
    .applyConstraints({ advanced: [{ torch: on }] })
    .catch((err) => console.error("torch toggle failed", err));
}

const MODE_DOT_CLASSES = {
  screen: "bg-white/35",
  starting: "bg-yellow-400 animate-pulse",
  torch: "bg-amber-300 shadow-[0_0_0.4em_#fcd34d]",
  error: "bg-red-500",
};

function renderMode() {
  const look = modeState === "idle" ? outputMode : modeState;
  modeDot.className = `mr-2 h-2.5 w-2.5 rounded-full ${MODE_DOT_CLASSES[look]}`;
  modeBtn.disabled = modeState === "starting" || active;
  modeBtn.setAttribute("aria-pressed", String(outputMode === "torch"));
  modeLabel.textContent =
    modeState === "starting" ? "Starting…" :
    modeState === "error" ? "No torch" :
    outputMode === "torch" ? "Torch" : "Screen";
}

function releaseTorch() {
  torchTrack?.stop();
  torchTrack = null;
  torchOn = false;
}

function useScreen() {
  releaseTorch();
  outputMode = "screen";
  modeState = "idle";
  renderMode();
}

async function useTorch() {
  modeState = "starting";
  renderMode();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" } },
    });
    const [track] = stream.getVideoTracks();
    if (!track?.getCapabilities?.().torch) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error("torch not supported on this camera");
    }
    // The OS can yank the camera (backgrounding, another app); fall back
    // to the screen rather than silently transmitting nothing.
    track.addEventListener("ended", () => {
      if (torchTrack === track) useScreen();
    });
    torchTrack = track;
    torchOn = false;
    await track.applyConstraints({ advanced: [{ torch: false }] });
    outputMode = "torch";
    modeState = "idle";
  } catch (err) {
    console.error("torch unavailable", err);
    releaseTorch();
    outputMode = "screen";
    modeState = "error";
  }
  renderMode();
}

// Tailwind utilities only, so the dot's per-state look lives here.
const LISTEN_DOT_CLASSES = {
  idle: "bg-white/35",
  starting: "bg-yellow-400 animate-pulse",
  listening: "bg-green-500 shadow-[0_0_0.4em_#22c55e] animate-pulse",
  error: "bg-red-500",
};

function renderListenState() {
  listenDot.className = `mr-2 h-2.5 w-2.5 rounded-full ${LISTEN_DOT_CLASSES[listenState]}`;
  listenBtn.disabled = listenState === "starting";
  listenLabel.textContent =
    listenState === "listening" ? "Stop" :
    listenState === "starting" ? "Starting…" :
    listenState === "error" ? "Retry" : "Listen";
}

function setListenState(next) {
  listenState = next;
  renderListenState();
  renderMode();
}

function sendCallback(url, text, response) {
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: currentId, text, response }),
  });
}

function stopListening() {
  decoder?.stop().catch((err) => console.error("decoder.stop failed", err));
  mediaStream?.getTracks().forEach((t) => t.stop());
  decoder = null;
  mediaStream = null;
  setListenState("idle");
}

async function startListening() {
  if (decoder || listenStarting) return;
  listenStarting = true;
  setListenState("starting");
  try {
    const d = createFeskDecoder({
      workletUrl: new URL("/assets/vendor/fesk-rt/mb-fesk-worklet.js", window.location.origin),
    });
    d.events.on("preview", (e) => {
      console.log("[fesk preview]", {
        pipeline: e.pipelineKey,
        text: e.text,
        provisional: e.provisional,
        crcOk: e.crcOk,
        confidence: e.confidence,
      });
    });
    d.events.on("frame", (e) => {
      const result = e.result;
      console.log("[fesk frame]", { pipeline: e.pipelineKey, label: e.label, result });
      if (!result?.ok || !result.crcOk || !result.text) return;
      const next = pendingResponses.shift();
      if (!next) return;
      clearTimeout(next.timer);
      sendCallback(next.callbackUrl, next.text, result.text);
    });
    await d.prepare();
    await d.waitForReady();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: { exact: 1 },
        googEchoCancellation: false,
        googNoiseSuppression: false,
        googAutoGainControl: false,
        googHighpassFilter: false,
      },
    });
    await d.attachStream(stream);
    decoder = d;
    mediaStream = stream;
    setListenState("listening");
  } catch (err) {
    console.error("listen failed", err);
    setListenState("error");
  } finally {
    listenStarting = false;
  }
}

window.addEventListener("beforeunload", () => {
  releaseTorch();
  decoder?.stop();
  mediaStream?.getTracks().forEach((t) => t.stop());
});

function pulse(sequence, text, frameBits, frameSamples, callbackUrl) {
  if (active) {
    queue.push({ sequence, text, frameBits, frameSamples, callbackUrl });
    return;
  }
  active = true;
  renderMode();
  const startedAt = performance.now();
  showFlash();

  sequence.split("").forEach((bit, i) => {
    setTimeout(() => setFlash(bit), i * TICK_MS);
  });

  setTimeout(() => {
    active = false;
    hideFlash();
    renderMode();
    const elapsedMs = performance.now() - startedAt;
    const wireText = toWireText(text);
    const encoded = wireText === text ? "" : ` as base32 "${wireText}"`;
    const log = `transmit "${text}"${encoded}: ${frameSamples} samples (${(elapsedMs / 1000).toFixed(3)}s actual)\n${frameBits}`;
    console.log(log);

    if (callbackUrl) {
      const entry = {
        callbackUrl,
        text,
        timer: setTimeout(() => {
          const idx = pendingResponses.indexOf(entry);
          if (idx < 0) return;
          pendingResponses.splice(idx, 1);
          sendCallback(callbackUrl, text, null);
        }, 60_000),
      };
      pendingResponses.push(entry);
    }

    const next = queue.shift();
    if (next) pulse(next.sequence, next.text, next.frameBits, next.frameSamples, next.callbackUrl);
  }, sequence.length * TICK_MS);
}

function transmit(text, callbackUrl) {
  const seq = encodeMessage(toWireText(text));
  const frame = seq.slice(PAD_SAMPLES, seq.length - PAD_SAMPLES);
  const bits = frame.match(new RegExp(`.{${SAMPLES_PER_BIT}}`, "g")).map((s) => s[0]).join("");
  pulse(seq, text, bits, frame.length, callbackUrl);
}

function send() {
  const text = input.value.trim();
  if (!text) return;
  fetch(`/api/transmit?id=${currentId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  input.value = "";
}

composer.addEventListener("submit", (e) => {
  e.preventDefault();
  send();
});

input.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.shiftKey) return;
  e.preventDefault();
  send();
});

timestampBtn.addEventListener("click", () => {
  const offsetMs = (PAD_SAMPLES + BITS_PER_SYMBOL * SAMPLES_PER_BIT) * TICK_MS;
  fetch(`/api/transmit?id=${currentId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: String(Math.floor((Date.now() + offsetMs) / 1000)) }),
  });
});

listenBtn.addEventListener("click", () => {
  if (listenState === "listening") stopListening();
  else startListening();
});

// Switching mid-frame would split one message across two emitters, so the
// button is disabled while a transmission is running.
modeBtn.addEventListener("click", () => {
  if (outputMode === "torch") useScreen();
  else useTorch();
});

window.addEventListener("keydown", (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  if (e.key === "h") transmit("hi");
});

(function init() {
  const params = new URLSearchParams(window.location.search);
  const next = params.get("id") || generateId();
  currentId = next;
  const url = new URL(window.location.href);
  if (url.searchParams.get("id") !== next) {
    url.searchParams.set("id", next);
    window.history.replaceState({}, "", url.toString());
  }
  channelIdEl.textContent = currentId;

  hideFlash();
  renderListenState();

  // Subscribe straight to the Mercure hub; the topic mirrors TransmitController::topic().
  const hub = new URL(document.body.dataset.mercureHub, window.location.href);
  hub.searchParams.append("match", `transmit/${currentId}`);
  const es = new EventSource(hub);
  es.onmessage = (event) => {
    const { text, callbackUrl } = JSON.parse(event.data);
    transmit(text, callbackUrl);
  };
})();
