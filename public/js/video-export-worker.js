// Video-Export im Browser: Bilder dekodieren, Perspektiven zusammensetzen, als H.264 encodieren und stückweise hochladen.
// Läuft auf dem Rechner am Schnittplatz, weil der Server dafür zu schwach sein darf. Der Server ergänzt nur den Ton.
//
// Ein einzelner Durchlauf nutzt nur wenige Kerne. Deshalb verteilt dieser Worker Abschnitte auf mehrere Helfer (dieselbe Datei,
// Nachricht „init“). Jeder Abschnitt beginnt mit einem Schlüsselbild, die fertigen Pakete werden in Reihenfolge angehängt.
import { Input, UrlSource, MP4, QTFF, WEBM, MATROSKA, VideoSampleSink, Output, StreamTarget, Mp4OutputFormat, EncodedVideoPacketSource, EncodedPacket } from '/vendor/mediabunny.js';
import { sceneAt, sceneFiles, fadeLevel, compose } from './video-core.js';

const PART = 6 * 1024 * 1024;
const KEY_S = 2, MAX_SEG = 16; // Schlüsselbild-Abstand und Abschnittslänge in Sekunden

let helper = null;
onmessage = async ({ data: d }) => {
  try {
    if (d.type === 'init') { helper = await createHelper(d.plan, d.config); postMessage({ type: 'ready', avcC: helper.avcC }); }
    else if (d.type === 'segment') { const packets = await helper.segment(d.from, d.to); postMessage({ type: 'segment', n: d.n, packets }, packets.map(p => p.data.buffer)); }
    else { await render(d); postMessage({ type: 'done' }); }
  } catch (e) { postMessage({ type: 'error', message: String(e?.message || e) }); }
};

// ---------- Leitung: Abschnitte verteilen, Ergebnis schreiben ----------
async function findConfig({ width, height, fps, bitrate }) {
  const mb = Math.ceil(width / 16) * Math.ceil(height / 16);
  const level = mb <= 3600 ? '1f' : mb <= 8192 ? '28' : '33';
  for (const hardwareAcceleration of ['prefer-hardware', 'no-preference']) for (const profile of ['6400', '4d00', '42e0']) for (const bitrateMode of ['variable', 'constant']) {
    const c = { codec: `avc1.${profile}${level}`, width, height, framerate: fps, bitrate, bitrateMode, latencyMode: 'quality', hardwareAcceleration, avc: { format: 'avc' } };
    try { if ((await VideoEncoder.isConfigSupported(c)).supported) return c; } catch { /* nächste Variante */ }
  }
  throw new Error('Dieser Browser kann kein H.264 encodieren');
}
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

async function render(plan) {
  const { total, fps, height, uploadUrl } = plan;
  const frames = Math.max(1, Math.ceil(total * fps));
  const config = await findConfig(plan);
  const cores = navigator.hardwareConcurrency || 4;
  const want = plan.workers || Math.max(1, Math.min(height > 1080 ? 3 : 6, Math.floor(cores / 2)));
  const count = Math.min(want, Math.ceil(total / (2 * KEY_S)));
  const helpers = await Promise.all(Array.from({ length: count }, () => startHelper(plan, config)));
  // Alle Encoder müssen dieselben Kopfdaten liefern, sonst passen die Abschnitte nicht in eine Spur → dann nur einer
  if (!helpers.every(h => same(h.avcC, helpers[0].avcC))) for (const h of helpers.splice(1)) h.w.terminate();
  postMessage({ type: 'start', hw: config.hardwareAcceleration === 'prefer-hardware' });

  const segS = Math.max(KEY_S, Math.min(MAX_SEG, Math.floor(total / helpers.length / 3 / KEY_S) * KEY_S)), step = Math.round(segS * fps);
  const segs = Math.ceil(frames / step);
  const up = uploader(uploadUrl), t0 = performance.now();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: 2 }), target: new StreamTarget(up.stream) });
  const track = new EncodedVideoPacketSource('avc');
  output.addVideoTrack(track, { frameRate: fps });
  await output.start();
  const meta = { decoderConfig: { codec: config.codec, codedWidth: config.width, codedHeight: config.height, description: helpers[0].avcC } };

  const ready = new Map();
  let next = 0, written = 0, wake = null, failed = null;
  const partial = new Array(helpers.length).fill(0);
  const progress = () => postMessage({ type: 'progress', p: (written * step + (ready.size * step + partial.reduce((a, b) => a + b, 0)) / 2) / frames, // halb gerendert, halb hochgeladen
    uploading: up.busyMs() / (performance.now() - t0 + 1) }); // Anteil der Zeit, in der auf den Upload gewartet wird
  const timer = setInterval(progress, 1000);
  const signal = () => { wake?.(); wake = null; };
  const waiters = [];
  const work = helpers.map(async (h, k) => {
    while (next < segs && !failed) {
      // Nicht beliebig weit vorauslaufen, die fertigen Abschnitte liegen im Arbeitsspeicher
      if (next > written + helpers.length + 1) { await new Promise(r => waiters.push(r)); continue; }
      const n = next++;
      const packets = await h.run(n, n * step, Math.min(frames, (n + 1) * step), done => { partial[k] = done; progress(); });
      partial[k] = 0;
      ready.set(n, packets);
      signal();
    }
  }).map(p => p.catch(e => { failed = e; signal(); }));
  while (written < segs) {
    if (failed) throw failed;
    const packets = ready.get(written);
    if (!packets) { await new Promise(r => { wake = r; }); continue; }
    for (const p of packets) await track.add(new EncodedPacket(p.data, p.key ? 'key' : 'delta', p.t, 1 / fps), meta);
    ready.delete(written++);
    for (const r of waiters.splice(0)) r();
    progress();
  }
  await Promise.all(work);
  for (const h of helpers) h.w.terminate();
  await output.finalize();
  clearInterval(timer);
}

async function startHelper(plan, config) {
  const w = new Worker('/js/video-export-worker.js', { type: 'module' });
  let ok, no, onProgress = null;
  const wait = () => new Promise((a, b) => { ok = a; no = b; });
  w.onmessage = ({ data: d }) => { if (d.type === 'error') no(new Error(d.message)); else if (d.type === 'frame') onProgress?.(d.done); else ok(d); };
  w.onerror = e => no(new Error(e.message || 'Worker'));
  let p = wait();
  w.postMessage({ type: 'init', plan, config });
  const { avcC } = await p;
  return { w, avcC, async run(n, from, to, cb) { onProgress = cb; p = wait(); w.postMessage({ type: 'segment', n, from, to }); return (await p).packets; } };
}

// ---------- Helfer: einen Abschnitt rendern ----------
async function createHelper(plan, config) {
  const { title, fps, width, height, base } = plan;
  const at = i => i / fps;
  const sinks = new Map(), images = new Map(), files = new Map(sceneFiles(plan).map(f => [f.key, f]));
  // Dateien erst öffnen, wenn sie gebraucht werden
  async function sink(key) {
    if (sinks.has(key)) return sinks.get(key);
    const input = new Input({ formats: [MP4, QTFF, WEBM, MATROSKA], source: new UrlSource(new URL(base + files.get(key).path, location.origin).href) });
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('Video nicht lesbar');
    if (!await track.canDecode()) throw new Error('Dieser Browser kann die Aufnahme nicht dekodieren');
    const s = new VideoSampleSink(track);
    sinks.set(key, s);
    return s;
  }
  async function image(key) {
    if (!images.has(key)) {
      const r = await fetch(new URL(base + files.get(key).path, location.origin).href);
      if (!r.ok) throw new Error('Bild nicht lesbar');
      images.set(key, await createImageBitmap(await r.blob()));
    }
    return images.get(key);
  }
  const canvas = new OffscreenCanvas(width, height), g = canvas.getContext('2d', { alpha: false });
  g.imageSmoothingQuality = 'medium';
  let packets = [], avcC = null, error = null;
  const encoder = new VideoEncoder({
    output(chunk, meta) {
      const d = meta?.decoderConfig?.description;
      if (d) {
        const now = new Uint8Array(ArrayBuffer.isView(d) ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d.slice(0));
        if (avcC && !same(avcC, now)) error = new Error('Encoder liefert wechselnde Kopfdaten');
        avcC = now;
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      packets.push({ data, key: chunk.type === 'key', t: chunk.timestamp / 1e6 });
    },
    error(e) { error = e; },
  });
  encoder.configure(config);
  const encode = async (i, keyFrame) => {
    const f = new VideoFrame(canvas, { timestamp: Math.round(at(i) * 1e6), duration: Math.round(1e6 / fps) });
    encoder.encode(f, { keyFrame });
    f.close();
    while (encoder.encodeQueueSize > 4 && !error) await new Promise(r => encoder.addEventListener('dequeue', r, { once: true }));
    if (error) throw error;
  };
  // Probebild: liefert die Kopfdaten des Encoders
  g.fillRect(0, 0, width, height);
  await encode(0, true);
  await encoder.flush();
  packets = [];

  return { avcC, async segment(from, to) {
    // Jede Datei wird nur an den Stellen dekodiert, die in diesem Abschnitt wirklich gezeigt werden
    const need = new Map();
    const scenes = [];
    for (let i = from; i < to; i++) {
      const s = sceneAt(plan, at(i));
      scenes.push(s);
      for (const { file, t } of s) if (file && !file.image) { if (!need.has(file.key)) need.set(file.key, []); need.get(file.key).push(t); }
    }
    const readers = new Map();
    for (const [key, times] of need) readers.set(key, (await sink(key)).samplesAtTimestamps(times));
    let lastPost = performance.now();
    for (let i = from; i < to; i++) {
      const list = [], samples = [];
      for (const { cam, file } of scenes[i - from]) {
        if (file?.image) {
          const img = await image(file.key);
          list.push({ cam, frame: { w: img.width, h: img.height, draw: (c, ...a) => c.drawImage(img, ...a) } });
          continue;
        }
        const s = file ? (await readers.get(file.key).next()).value : null;
        if (s) samples.push(s);
        list.push({ cam, frame: s ? { w: s.displayWidth, h: s.displayHeight, draw: (c, ...a) => s.draw(c, ...a) } : null });
      }
      compose(g, width, height, list, title, fadeLevel(plan, at(i)));
      for (const s of samples) s.close();
      await encode(i, (i - from) % (KEY_S * fps) === 0);
      if (performance.now() - lastPost > 500) { lastPost = performance.now(); postMessage({ type: 'frame', done: i - from }); }
    }
    for (const r of readers.values()) await r.return?.();
    await encoder.flush();
    if (error) throw error;
    const out = packets;
    packets = [];
    return out;
  } };
}

// Das MP4 entsteht streng von vorn nach hinten (fragmentiert), der Server hängt nur an
function uploader(url) {
  let parts = [], size = 0, seq = 0, pos = 0, busy = 0, since = 0;
  const flush = async () => {
    if (!size) return;
    const body = new Blob(parts);
    parts = []; size = 0; since = performance.now();
    for (let n = 0; ; n++) {
      let r = null;
      try { r = await fetch(`${url}/chunk?seq=${seq}`, { method: 'POST', body }); } catch { /* Verbindung weg → erneut */ }
      if (r?.ok) break;
      if ((r && r.status < 500) || r?.status === 507 || n >= 8) throw new Error((await r?.json().catch(() => null))?.error || 'Upload fehlgeschlagen');
      await new Promise(res => setTimeout(res, Math.min(15000, 1000 * 2 ** n)));
    }
    seq++; busy += performance.now() - since; since = 0;
  };
  return { busyMs: () => busy + (since ? performance.now() - since : 0), stream: new WritableStream({
    async write({ data, position }) {
      if (position !== pos) throw new Error('Unerwartete Schreibposition');
      pos += data.byteLength;
      for (let o = 0; o < data.byteLength;) {
        const p = data.slice(o, o + PART - size);
        parts.push(p); size += p.byteLength; o += p.byteLength;
        if (size >= PART) await flush();
      }
    },
    close: flush,
  }) };
}
