// Videoaufnahme in einem eigenen Thread: Kamerabilder → H.264 über den Hardware-Encoder (WebCodecs) → MP4-Häppchen.
// Meldet der Browser keinen Hardware-Encoder, wird nur dann auf der CPU encodiert, wenn die Person das selbst eingeschaltet hat (opt.cpu).
import { initSegment, fragment, TIMESCALE } from './mp4-mux.js';

const HW = 'prefer-hardware', CPU = 'prefer-software';
const CPU_MAX = 1080;          // höchste Auflösung auf der CPU
const HEIGHTS = [2160, 1080, 720];
const KEY_US = 2e6;            // alle 2 s ein Schlüsselbild
const MAX_BYTES = 4e6;         // Häppchen nicht größer als ca. 4 MB (Upload-Grenze des Servers: 8 MB)
const MAX_QUEUE = 8;           // Encoder kommt nicht hinterher → Bild auslassen statt Speicher füllen
const RATE = { std: 5e6, high: 8e6, max: 14e6 }; // bei 1080p / 30 fps
// H.264-Level: [Makroblöcke pro Bild, Makroblöcke pro Sekunde, Kennung]
const LEVELS = [[3600, 108000, '1f'], [5120, 216000, '20'], [8192, 245760, '28'], [8704, 522240, '2a'], [36864, 983040, '33'], [36864, 2073600, '34']];

const even = v => Math.max(2, Math.round(v / 2) * 2);
function bitrate(w, h, fps, q) {
  return Math.round((RATE[q] || RATE.high) * Math.pow(w * h / (1920 * 1080), 0.85) * (fps > 30 ? 1.5 : 1));
}
// Kurze Bildseite auf die gewünschte Auflösung begrenzen (nie hochskalieren)
function fit(w, h, res) {
  const k = Math.min(1, res / Math.min(w, h));
  return { width: even(w * k), height: even(h * k) };
}
// Hardware-Encoder unterscheiden sich stark: Viele (vor allem unter Windows und Linux) können z. B. nur konstante
// Bitrate, und der Browser meldet dann die ganze Einstellung als „nicht unterstützt“. Deshalb alle Varianten probieren.
const MODES = [['variable', 'quality'], ['constant', 'quality'], ['variable', 'realtime'], ['constant', 'realtime']];
async function findConfig(size, fps, q, accel = HW) {
  if (accel === CPU) fps = Math.min(fps, 30);
  return await findAt(size, fps, q, accel) || (fps > 30 ? await findAt(size, 30, q, accel) : null);
}
async function findAt(size, fps, q, accel) {
  const mb = Math.ceil(size.width / 16) * Math.ceil(size.height / 16);
  const level = LEVELS.find(l => mb <= l[0] && mb * fps <= l[1]);
  if (!level) return null;
  for (const profile of ['6400', '4d00', '42e0']) { // High, Main, Constrained Baseline
    for (const [bitrateMode, latencyMode] of accel === CPU ? [...MODES].reverse() : MODES) { // CPU: „realtime“ zuerst, das ist sparsamer
      const cfg = { codec: `avc1.${profile}${level[2]}`, ...size, framerate: fps, bitrate: bitrate(size.width, size.height, fps, q),
        bitrateMode, latencyMode, hardwareAcceleration: accel, avc: { format: 'avc' } };
      try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg; } catch { /* nächste Variante */ }
    }
  }
  return null;
}

let opt = null, encoder = null, config = null, canvas = null, g2d = null;
let gen = 0, reader = null, ownTrack = null, blackTimer = null;
let t0 = null, lastUs = -1, lastKeyUs = -Infinity;
let head = null, dtsQueue = [], pend = [], pendBytes = 0, seq = 0, endTicks = 0, dropped = 0, frames = 0;
let stopping = false, failed = false;
const now = () => (performance.timeOrigin + performance.now()) * 1000; // µs
const ticks = us => Math.round(us * TIMESCALE / 1e6);

function fail(code, message = '') {
  if (failed || stopping) return;
  failed = true;
  releaseSource();
  flush(true);
  postMessage({ type: 'error', code, message, chunks: seq, duration: endTicks / TIMESCALE });
}

function onChunk(chunk, meta) {
  if (meta?.decoderConfig?.description && !head) {
    const d = meta.decoderConfig.description;
    head = initSegment({ width: config.width, height: config.height, avcC: ArrayBuffer.isView(d) ? d.slice() : d.slice(0) });
  }
  const data = new Uint8Array(chunk.byteLength);
  chunk.copyTo(data);
  const key = chunk.type === 'key';
  // Dekodierzeiten = Eingangszeiten in Reihenfolge; stimmt auch, falls der Encoder B-Bilder umsortiert
  // („realtime“ sortiert nie um, darf aber Bilder auslassen – dort gilt die Bildzeit)
  const s = { data, key, dts: ticks(config.latencyMode === 'realtime' ? chunk.timestamp : dtsQueue.shift() ?? chunk.timestamp), pts: ticks(chunk.timestamp), duration: 0 };
  const last = pend[pend.length - 1];
  if (last) last.duration = Math.max(1, s.dts - last.dts);
  if (last && (key || pendBytes > MAX_BYTES)) flush(false);
  pend.push(s); pendBytes += data.byteLength;
}
function flush(final) {
  if (!pend.length || !head) return;
  if (final) pend[pend.length - 1].duration = Math.max(1, Math.min(TIMESCALE * 2, ticks(now() - t0) - pend[pend.length - 1].dts));
  const last = pend[pend.length - 1];
  endTicks = last.dts + last.duration;
  const frag = fragment(seq + 1, pend);
  const out = seq === 0 ? new Uint8Array(head.byteLength + frag.byteLength) : frag;
  if (seq === 0) { out.set(head, 0); out.set(frag, head.byteLength); }
  pend = []; pendBytes = 0;
  postMessage({ type: 'chunk', seq: seq++, data: out.buffer, duration: endTicks / TIMESCALE, dropped, frames }, [out.buffer]);
}

let setupP = null;
const setup = (w, h) => (setupP ||= doSetup(w, h));
async function doSetup(w, h) {
  for (const res of [opt.res, ...HEIGHTS.filter(x => x < opt.res)]) {
    config = await findConfig(fit(w, h, res), opt.fps, opt.quality);
    if (config) break;
  }
  if (!config && opt.cpu) for (const res of HEIGHTS.filter(x => x <= Math.min(CPU_MAX, opt.res))) {
    config = await findConfig(fit(w, h, res), opt.fps, opt.quality, CPU);
    if (config) break;
  }
  if (!config) { fail('nohw'); return false; }
  if (stopping) return false;
  encoder = new VideoEncoder({ output: onChunk, error: e => fail('encoder', e.message) });
  encoder.configure(config);
  return true;
}
function draw(paint) {
  if (!canvas) { canvas = new OffscreenCanvas(config.width, config.height); g2d = canvas.getContext('2d', { alpha: false }); }
  g2d.fillStyle = '#000';
  g2d.fillRect(0, 0, config.width, config.height);
  if (paint) paint();
  return canvas;
}
function encode(source, us) {
  if (encoder.encodeQueueSize > MAX_QUEUE) { dropped++; return; }
  if (opt.fps > config.framerate && lastUs >= 0 && us - lastUs < 0.75e6 / config.framerate) return; // Encoder schafft nur 30 fps
  us = Math.max(lastUs + 1000, Math.round(us));
  const f = new VideoFrame(source, { timestamp: us });
  const keyFrame = us - lastKeyUs >= KEY_US;
  if (keyFrame) lastKeyUs = us;
  lastUs = us;
  if (config.latencyMode !== 'realtime') dtsQueue.push(us);
  try { encoder.encode(f, { keyFrame }); frames++; } catch (e) { fail('encoder', e.message); } finally { f.close(); }
}

async function pump(readable, my) {
  const rd = reader = readable.getReader();
  let base = Infinity, n = 0;
  try {
    for (;;) {
      const { value: frame, done } = await rd.read();
      if (done) break;
      if (my !== gen || failed || stopping) { frame.close(); break; }
      try {
        const w = frame.displayWidth, h = frame.displayHeight;
        // Aufnahmezeitpunkt des Bildes: vom Browser gemeldet oder sonst die Ankunftszeit
        const cap = frame.metadata?.().captureTime;
        const arrived = Math.min(now(), cap > 0 ? (performance.timeOrigin + cap) * 1000 : Infinity);
        if (!encoder && !(await setup(w, h))) break;
        if (t0 == null) {
          t0 = arrived;
          postMessage({ type: 'started', epochMs: Date.now() - Math.max(0, now() - t0) / 1000, width: config.width, height: config.height, bitrate: config.bitrate });
        }
        // Die ersten Bilder kommen oft verspätet an → kleinste Verzögerung der ersten 60 Bilder zählt (Lippensynchronität)
        if (n++ < 60) base = Math.min(base, arrived - frame.timestamp);
        if (w === config.width && h === config.height) encode(frame, base + frame.timestamp - t0);
        else { // andere Größe (Kamerawechsel, Handy gedreht): einpassen, nicht verzerren
          const k = Math.min(config.width / w, config.height / h), dw = w * k, dh = h * k;
          encode(draw(() => g2d.drawImage(frame, (config.width - dw) / 2, (config.height - dh) / 2, dw, dh)), base + frame.timestamp - t0);
        }
      } finally { frame.close(); }
    }
  } catch (e) { if (my === gen) fail('source', e.message); }
  rd.cancel().catch(() => {});
}
function releaseSource() {
  gen++;
  clearInterval(blackTimer); blackTimer = null;
  reader?.cancel().catch(() => {}); reader = null;
  ownTrack?.stop(); ownTrack = null;
}

onmessage = async ({ data: m }) => {
  if (m.type === 'probe') {
    const ok = [];
    const api = !!self.VideoEncoder && !!(m.mainProcessor || self.MediaStreamTrackProcessor);
    // Direkt nach dem Browserstart kennt der Grafikprozess seine Encoder evtl. noch nicht → einmal nachfragen
    for (let i = 0; api && !ok.length && i < 2; i++) {
      if (i) await new Promise(r => setTimeout(r, 1500));
      for (const res of HEIGHTS) if (await findConfig({ width: res * 16 / 9, height: res }, m.fps, 'high')) ok.push(res);
    }
    const cpu = api && !ok.length && !!(await findConfig({ width: 1920, height: 1080 }, 30, 'high', CPU));
    postMessage({ type: 'probe', heights: ok, api, cpu });
  } else if (m.type === 'start') opt = m;
  else if (m.type === 'source') {
    releaseSource();
    if (failed || stopping) { m.track?.stop(); return; }
    if (m.track) ownTrack = m.track;
    const readable = m.readable || (m.track && new MediaStreamTrackProcessor({ track: m.track, maxBufferSize: 10 }).readable);
    if (readable) pump(readable, gen);
    else if (encoder) { // Kamera aus: Schwarzbild statt eingefrorenem letzten Bild
      const black = () => { if (!failed && !stopping) encode(draw(), now() - t0); };
      black();
      blackTimer = setInterval(black, 1000);
    }
  } else if (m.type === 'stop') {
    if (stopping) return;
    releaseSource();
    stopping = true;
    try { if (encoder?.state === 'configured') await encoder.flush(); } catch { /* bisherige Häppchen bleiben */ }
    if (!failed) flush(true);
    try { encoder?.close(); } catch { /* schon zu */ }
    postMessage({ type: 'done', chunks: seq, duration: endTicks / TIMESCALE, dropped, frames });
  }
};
