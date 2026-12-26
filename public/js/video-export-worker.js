// Video-Export im Browser: Bilder dekodieren, Perspektiven zusammensetzen, als H.264 encodieren und stückweise hochladen.
// Läuft auf dem Rechner am Schnittplatz, weil der Server dafür zu schwach sein darf. Der Server ergänzt nur den Ton.
//
// Ein einzelner Durchlauf nutzt nur wenige Kerne. Deshalb verteilt dieser Worker Abschnitte auf mehrere Helfer (dieselbe Datei,
// Nachricht „init“). Jeder Abschnitt beginnt mit einem Schlüsselbild, die fertigen Pakete werden in Reihenfolge angehängt.
// Wie viele Helfer sich lohnen, wird gemessen: Manche Browser (z. B. Brave) nennen aus Datenschutzgründen eine falsche Kernzahl.
import { Input, CustomSource, BlobSource, EncodedPacketSink, EncodedAudioPacketSource, MP4, QTFF, WEBM, MATROSKA, VideoSampleSink, Output, StreamTarget, Mp4OutputFormat, EncodedVideoPacketSource, EncodedPacket } from '/vendor/mediabunny.js';
import { sceneAt, sceneFiles, fadeLevel, compose, fills, coverRect } from './video-core.js';

const PART = 6 * 1024 * 1024;
const PROBE_MS = 3000;
const KEY_S = 2, MAX_SEG = 16; // Schlüsselbild-Abstand und Abschnittslänge in Sekunden

let helper = null;
onmessage = async ({ data: d }) => {
  if (d.type === 'data') { const r = reads.get(d.id); reads.delete(d.id); if (d.error) r.no(new Error(d.error)); else r.ok(d.reply); return; }
  if (d.type === 'sound') { soundReady(d.url); return; }
  try {
    if (d.type === 'init') { helper = await createHelper(d.plan, d.config); postMessage({ type: 'ready', avcC: helper.avcC }); }
    else if (d.type === 'segment') { const { packets, spent } = await helper.segment(d.from, d.to); postMessage({ type: 'segment', n: d.n, packets, spent }, packets.map(p => p.data.buffer)); }
    else { const file = await render(d); postMessage({ type: 'done', file }); }
  } catch (e) { postMessage({ type: 'error', message: String(e?.message || e) }); }
};

// ---------- Aufnahmen lesen ----------
// Der Browser erlaubt nur wenige Verbindungen zum Server. Lüden alle Helfer selbst, stünde der Upload in der Schlange und
// vieles käme mehrfach über die Leitung. Deshalb lädt nur die Leitung, in Blöcken und mit gemeinsamem Zwischenspeicher.
const BLOCK = 2 * 1024 * 1024, BLOCKS = 96, LANES = 3;
const sizes = new Map(), blocks = new Map(), queue = [];
let loading = 0;
const pause = ms => new Promise(r => setTimeout(r, ms));
async function fetchRange(url, start, end) {
  for (let n = 0; ; n++) {
    let r = null;
    try {
      r = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` } });
      if (r.status === 206) { sizes.set(url, +r.headers.get('Content-Range').split('/')[1]); return await r.arrayBuffer(); }
    } catch { r = null; /* Verbindung weg → erneut */ }
    if ((r && r.status < 500) || n >= 6) throw new Error('Aufnahme konnte nicht geladen werden');
    await pause(Math.min(15000, 1000 * 2 ** n));
  }
}
function pump() {
  while (loading < LANES && queue.length) {
    const { url, i, ok, no } = queue.shift();
    loading++;
    fetchRange(url, i * BLOCK, Math.min((i + 1) * BLOCK, sizes.get(url) ?? Infinity)).then(ok, no).finally(() => { loading--; pump(); });
  }
}
function block(url, i) {
  const key = `${i} ${url}`;
  let b = blocks.get(key);
  if (b) blocks.delete(key); // zuletzt Benutztes nach hinten
  else {
    b = new Promise((ok, no) => queue.push({ url, i, ok, no }));
    b.catch(() => blocks.delete(key));
    pump();
  }
  blocks.set(key, b);
  if (blocks.size > BLOCKS) blocks.delete(blocks.keys().next().value);
  return b;
}
async function sizeOf(url) {
  if (!sizes.has(url)) await block(url, 0);
  return sizes.get(url);
}
async function readBytes(url, start, end) {
  const out = new Uint8Array(end - start), first = Math.floor(start / BLOCK), last = Math.floor((end - 1) / BLOCK);
  const parts = await Promise.all(Array.from({ length: last - first + 1 }, (_, k) => block(url, first + k)));
  parts.forEach((b, k) => {
    const at = (first + k) * BLOCK, a = Math.max(start, at), z = Math.min(end, at + b.byteLength);
    out.set(new Uint8Array(b, a - at, z - a), a - start);
  });
  if ((last + 1) * BLOCK < sizes.get(url) && queue.length < LANES) block(url, last + 1).catch(() => {}); // schon einmal das Nächste holen
  return out;
}
// Helfer fragen die Leitung
const reads = new Map();
let readId = 0;
const ask = m => new Promise((ok, no) => { const id = ++readId; reads.set(id, { ok, no }); postMessage({ type: 'read', id, ...m }); });
const open = (path, local) => {
  const url = new URL(path, location.origin).href;
  return new Input({ formats: [MP4, QTFF, WEBM, MATROSKA], source: new CustomSource({
    getSize: () => (local ? sizeOf(url) : ask({ url })),
    read: (start, end) => (local ? readBytes(url, start, end) : ask({ url, start, end })),
    maxCacheSize: 32 * 1024 * 1024, prefetchProfile: 'network',
  }) });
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
// Einzelne Kameras gehen unverändert in den Encoder, zusammengesetzte Bilder kommen von der Zeichenfläche. Beides muss denselben
// Farbraum haben, sonst passen die Kopfdaten nicht zusammen. Gewählt wird der Farbraum der Kamera, die am längsten allein im
// Bild ist. Lohnt es sich nicht (fast nur Kacheln) oder encodiert die Grafikkarte, geht alles über die Zeichenfläche (null).
async function pickColor(plan) {
  const solo = new Map();
  for (const s of plan.shots) if (plan.cams.length === 1 || s.view !== 'grid') solo.set(s.view, (solo.get(s.view) || 0) + s.b - s.a);
  const [view, secs] = [...solo].sort((a, b) => b[1] - a[1])[0] || [];
  const cam = plan.cams.find(c => c.key === view) || plan.cams[0];
  if (!cam || !(secs > plan.total * 0.15)) return null;
  try {
    const input = open(`${plan.base}videos/${cam.videos[0].id}/file`, true);
    const track = await input.getPrimaryVideoTrack();
    const sample = await new VideoSampleSink(track, { hardwareAcceleration: 'prefer-software' }).getSample(await track.getFirstTimestamp());
    const f = sample.toVideoFrame(), color = f.colorSpace.toJSON();
    f.close(); sample.close(); input.dispose();
    return LUMA[color.matrix] && color.primaries && color.transfer ? color : null;
  } catch { return null; }
}
const LUMA = { bt709: [0.2126, 0.0722], smpte170m: [0.299, 0.114], bt470bg: [0.299, 0.114] };
const sameColor = (a, b) => ['primaries', 'transfer', 'matrix', 'fullRange'].every(k => a[k] === b[k]);
// RGB-Bild der Zeichenfläche → I420 im gewünschten Farbraum
function toYuv(px, bgr, W, H, out, { matrix, fullRange }) {
  const [kr, kb] = LUMA[matrix], kg = 1 - kr - kb, ONE = 1 << 16;
  const ys = (fullRange ? 1 : 219 / 255) * ONE, cs = (fullRange ? 1 : 224 / 255) * ONE, y0 = (fullRange ? 0.5 : 16.5) * ONE, c0 = 128.5 * ONE;
  const yr = Math.round(kr * ys), yg = Math.round(kg * ys), yb = Math.round(kb * ys);
  // Farbanteile aus der Summe von 2 × 2 Bildpunkten
  const ub = Math.round(cs / 8), ur = Math.round(-kr / (1 - kb) * cs / 8), ug = -ub - ur;
  const vr = ub, vb = Math.round(-kb / (1 - kr) * cs / 8), vg = -vr - vb;
  const R = bgr ? 2 : 0, B = 2 - R, cw = W >> 1, U = W * H, V = U + cw * (H >> 1), max = 255 * ONE;
  for (let y = 0; y < H; y += 2) {
    let p = y * W * 4, q = p + W * 4, o = y * W, o2 = o + W, c = (y >> 1) * cw;
    for (let x = 0; x < cw; x++, p += 8, q += 8, o += 2, o2 += 2, c++) {
      const r1 = px[p + R], g1 = px[p + 1], b1 = px[p + B], r2 = px[p + 4 + R], g2 = px[p + 5], b2 = px[p + 4 + B];
      const r3 = px[q + R], g3 = px[q + 1], b3 = px[q + B], r4 = px[q + 4 + R], g4 = px[q + 5], b4 = px[q + 4 + B];
      out[o] = (y0 + yr * r1 + yg * g1 + yb * b1) >> 16; out[o + 1] = (y0 + yr * r2 + yg * g2 + yb * b2) >> 16;
      out[o2] = (y0 + yr * r3 + yg * g3 + yb * b3) >> 16; out[o2 + 1] = (y0 + yr * r4 + yg * g4 + yb * b4) >> 16;
      const r = r1 + r2 + r3 + r4, gg = g1 + g2 + g3 + g4, b = b1 + b2 + b3 + b4;
      out[U + c] = Math.min(max, c0 + ur * r + ug * gg + ub * b) >> 16; out[V + c] = Math.min(max, c0 + vr * r + vg * gg + vb * b) >> 16;
    }
  }
}
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

async function render(plan) {
  const { total, fps, height, uploadUrl } = plan;
  const frames = Math.max(1, Math.ceil(total * fps));
  const config = await findConfig(plan);
  plan.color = config.hardwareAcceleration === 'prefer-hardware' ? null : await pickColor(plan);
  const most = Math.min(height > 1080 ? 5 : 10, Math.ceil(total / (2 * KEY_S)));
  const count = Math.min(most, plan.workers || Math.max(3, Math.min(6, Math.floor((navigator.hardwareConcurrency || 4) / 2))));
  const helpers = await Promise.all(Array.from({ length: count }, () => startHelper(plan, config)));
  // Alle Encoder müssen dieselben Kopfdaten liefern, sonst passen die Abschnitte nicht in eine Spur → dann nur einer
  if (!helpers.every(h => same(h.avcC, helpers[0].avcC))) for (const h of helpers.splice(1)) h.w.terminate();
  postMessage({ type: 'start', hw: config.hardwareAcceleration === 'prefer-hardware' });

  const segS = Math.max(KEY_S, Math.min(MAX_SEG, Math.floor(total / helpers.length / 3 / KEY_S) * KEY_S)), step = Math.round(segS * fps);
  const segs = Math.ceil(frames / step);
  const up = plan.local ? await localFile(plan.local + '-bild') : uploader(uploadUrl), t0 = performance.now();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: 2 }), target: new StreamTarget(up.stream) });
  const track = new EncodedVideoPacketSource('avc');
  output.addVideoTrack(track, { frameRate: fps });
  await output.start();
  const meta = { decoderConfig: { codec: config.codec, codedWidth: config.width, codedHeight: config.height, description: helpers[0].avcC } };

  const ready = new Map();
  let next = 0, written = 0, wake = null, failed = null;
  const partial = helpers.map(() => 0), spent = { read: 0, draw: 0, encode: 0 };
  let encoded = 0, idle = 0; // fertige Bilder aller Helfer, Wartezeit auf das Schreiben
  const progress = () => postMessage({ type: 'progress', p: (written * step + (ready.size * step + partial.reduce((a, b) => a + b, 0)) / 2) / frames, // halb gerendert, halb hochgeladen
    uploading: idle / helpers.length / (performance.now() - t0 + 1), // Anteil der Zeit, in der Helfer auf den Upload warten
    helpers: helpers.length, spent });
  const timer = setInterval(progress, 1000);
  const signal = () => { wake?.(); wake = null; };
  const waiters = [];
  const run = async (h, k) => {
    while (next < segs && !failed) {
      // Nicht beliebig weit vorauslaufen, die fertigen Abschnitte liegen im Arbeitsspeicher
      if (next > written + helpers.length + 1) { const t = performance.now(); await new Promise(r => waiters.push(r)); idle += performance.now() - t; continue; }
      const n = next++;
      const to = Math.min(frames, (n + 1) * step);
      const { packets, spent: ms } = await h.run(n, n * step, to, done => { partial[k] = done; progress(); });
      partial[k] = 0; encoded += to - n * step;
      for (const key in spent) spent[key] += ms[key];
      ready.set(n, packets);
      signal();
    }
  };
  const guard = p => p.catch(e => { failed = e; signal(); });
  const work = helpers.map((h, k) => guard(run(h, k)));
  // Solange ein weiterer Helfer spürbar etwas bringt und nicht der Upload bremst, kommt einer dazu
  const grow = async () => {
    const count = () => encoded + partial.reduce((a, b) => a + b, 0);
    const measure = async () => { const a = count(), t = performance.now(); await new Promise(r => setTimeout(r, PROBE_MS)); return (count() - a) / (performance.now() - t); };
    await measure(); // Anlauf nicht mitmessen
    let best = await measure();
    while (helpers.length < most && !failed && next + helpers.length < segs && idle / helpers.length / (performance.now() - t0) < 0.2) {
      const h = await startHelper(plan, config);
      if (written >= segs || failed || !same(h.avcC, helpers[0].avcC)) { h.w.terminate(); break; }
      partial.push(0); helpers.push(h);
      work.push(guard(run(h, helpers.length - 1)));
      await measure();
      const now = await measure();
      if (now < best * 1.06) break;
      best = now;
    }
  };
  if (!plan.workers) grow().catch(() => { /* dann bleibt es bei den vorhandenen */ });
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
  return plan.local ? withSound(plan, up) : null;
}

// ---------- Nur zum Herunterladen: Das Video entsteht auf diesem Computer, der Server liefert nur den Ton ----------
let soundReady;
const sound = new Promise(r => { soundReady = r; });
// Datei im privaten Speicher des Browsers (Platte, nicht Arbeitsspeicher)
async function localFile(name) {
  const h = await (await navigator.storage.getDirectory()).getFileHandle(name, { create: true }), io = await h.createSyncAccessHandle();
  io.truncate(0);
  return { stream: new WritableStream({ write({ data, position }) { io.write(data, { at: position }); }, close() { io.flush(); io.close(); }, abort() { io.close(); } }), file: () => h.getFile() };
}
async function withSound(plan, picture) {
  postMessage({ type: 'mux' });
  const url = await sound, r = await fetch(new URL(url, location.origin).href);
  if (!r.ok) throw new Error('Ton konnte nicht geladen werden');
  const inputs = [await picture.file(), await r.blob()].map(b => new Input({ formats: [MP4], source: new BlobSource(b) }));
  const vt = await inputs[0].getPrimaryVideoTrack(), at = await inputs[1].getPrimaryAudioTrack();
  const out = await localFile(plan.local);
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new StreamTarget(out.stream, { chunked: true }) });
  const v = new EncodedVideoPacketSource('avc'), a = new EncodedAudioPacketSource('aac');
  output.addVideoTrack(v, { frameRate: plan.fps });
  output.addAudioTrack(a);
  output.setMetadataTags({ title: plan.title });
  await output.start();
  const vm = { decoderConfig: await vt.getDecoderConfig() }, am = { decoderConfig: await at.getDecoderConfig() };
  const vs = new EncodedPacketSink(vt).packets(), as = new EncodedPacketSink(at).packets();
  let p = (await vs.next()).value, q = (await as.next()).value;
  while (p || q) {
    if (p && (!q || p.timestamp <= q.timestamp)) { await v.add(p, vm); p = (await vs.next()).value; if (!p) v.close(); }
    else { if (q.timestamp >= 0) await a.add(q, am); q = (await as.next()).value; if (!q) a.close(); } // vor 0 liegt nur der Vorlauf des Encoders
  }
  await output.finalize();
  for (const i of inputs) i.dispose();
  return out.file();
}

async function startHelper(plan, config) {
  const w = new Worker('/js/video-export-worker.js', { type: 'module' });
  let ok, no, onProgress = null;
  const wait = () => new Promise((a, b) => { ok = a; no = b; });
  w.onmessage = ({ data: d }) => { if (d.type === 'error') no(new Error(d.message)); else if (d.type === 'frame') onProgress?.(d.done); else if (d.type === 'read') serve(d); else ok(d); };
  const serve = async ({ id, url, start, end }) => {
    try {
      const reply = start == null ? await sizeOf(url) : await readBytes(url, start, end);
      w.postMessage({ type: 'data', id, reply }, reply.buffer ? [reply.buffer] : []);
    } catch (e) { w.postMessage({ type: 'data', id, error: String(e?.message || e) }); }
  };
  w.onerror = e => no(new Error(e.message || 'Worker'));
  let p = wait();
  w.postMessage({ type: 'init', plan, config });
  const { avcC } = await p;
  return { w, avcC, async run(n, from, to, cb) { onProgress = cb; p = wait(); w.postMessage({ type: 'segment', n, from, to }); return p; } };
}

// ---------- Helfer: einen Abschnitt rendern ----------
async function createHelper(plan, config) {
  const { title, fps, width, height, base, color } = plan;
  const at = i => i / fps;
  const soft = config.hardwareAcceleration !== 'prefer-hardware';
  const sinks = new Map(), images = new Map(), files = new Map(sceneFiles(plan).map(f => [f.key, f]));
  // Dateien erst öffnen, wenn sie gebraucht werden
  async function sink(key) {
    if (sinks.has(key)) return sinks.get(key);
    const input = open(base + files.get(key).path, false);
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('Video nicht lesbar');
    if (!await track.canDecode()) throw new Error('Dieser Browser kann die Aufnahme nicht dekodieren');
    // Encodiert der Prozessor, dann soll er auch dekodieren und zeichnen: Jedes Bild einzeln von der Grafikkarte zurückzuholen
    // ist ein Nadelöhr, durch das alle Helfer nacheinander müssten
    const s = new VideoSampleSink(track, soft ? { hardwareAcceleration: 'prefer-software' } : {});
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
  const canvas = new OffscreenCanvas(width, height), g = canvas.getContext('2d', { alpha: false, willReadFrequently: soft });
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
  // Füllt eine einzelne Kamera das Bild, geht es ohne Umweg über die Zeichenfläche in den Encoder (mehrfach schneller)
  function direct(s, fit) {
    if (!color || s.rotation || s.flip || !fills({ w: s.displayWidth, h: s.displayHeight }, width, height, fit)) return null;
    const src = s.toVideoFrame(), v = src.visibleRect;
    try {
      if (!sameColor(src.colorSpace, color)) return null;
      if (Math.abs(src.displayWidth / src.displayHeight - v.width / v.height) > 0.01) return null; // keine quadratischen Pixel
      const c = coverRect({ w: v.width, h: v.height }, width, height), even = x => Math.round(x / 2) * 2;
      const visibleRect = { x: v.x + even(c.x), y: v.y + even(c.y), width: Math.min(v.width - even(c.x), even(c.w)), height: Math.min(v.height - even(c.y), even(c.h)) };
      return new VideoFrame(src, { visibleRect, displayWidth: width, displayHeight: height });
    } catch { return null; } finally { src.close(); }
  }
  let rgb = null, yuv = null;
  async function drawn() {
    const f = new VideoFrame(canvas, { timestamp: 0 });
    if (!color) return f;
    rgb ||= new Uint8Array(f.allocationSize()); yuv ||= new Uint8Array(width * height * 1.5);
    const bgr = f.format.startsWith('BGR');
    await f.copyTo(rgb);
    f.close();
    toYuv(rgb, bgr, width, height, yuv, color);
    return new VideoFrame(yuv, { format: 'I420', codedWidth: width, codedHeight: height, timestamp: 0, colorSpace: color });
  }
  const encode = async (i, keyFrame, frame) => {
    const f = new VideoFrame(frame, { timestamp: Math.round(at(i) * 1e6), duration: Math.round(1e6 / fps) });
    frame.close();
    encoder.encode(f, { keyFrame });
    f.close();
    while (encoder.encodeQueueSize > 4 && !error) await new Promise(r => encoder.addEventListener('dequeue', r, { once: true }));
    if (error) throw error;
  };
  // Probebild: liefert die Kopfdaten des Encoders
  g.fillRect(0, 0, width, height);
  await encode(0, true, await drawn());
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
    const spent = { read: 0, draw: 0, encode: 0 };
    let lastPost = performance.now(), mark = lastPost;
    const lap = key => { const t = performance.now(); spent[key] += t - mark; mark = t; };
    for (let i = from; i < to; i++) {
      const list = [], samples = [];
      for (const { file, ...s } of scenes[i - from]) {
        if (file?.image) {
          const img = await image(file.key);
          list.push({ ...s, frame: { w: img.width, h: img.height, draw: (c, ...a) => c.drawImage(img, ...a) } });
          continue;
        }
        const v = file ? (await readers.get(file.key).next()).value : null;
        if (v) samples.push(v);
        list.push({ ...s, frame: v ? { w: v.displayWidth, h: v.displayHeight, draw: (c, ...a) => v.draw(c, ...a) } : null });
      }
      lap('read');
      const level = fadeLevel(plan, at(i));
      let frame = list.length === 1 && samples.length === 1 && !list[0].over && level > 0.998 ? direct(samples[0], list[0].cam.fit) : null;
      if (!frame) { compose(g, width, height, list, title, level); frame = await drawn(); }
      for (const s of samples) s.close();
      lap('draw');
      await encode(i, (i - from) % (KEY_S * fps) === 0, frame);
      lap('encode');
      if (performance.now() - lastPost > 500) { lastPost = performance.now(); postMessage({ type: 'frame', done: i - from }); }
    }
    for (const r of readers.values()) await r.return?.();
    await encoder.flush();
    lap('encode');
    if (error) throw error;
    const out = packets;
    packets = [];
    return { packets: out, spent };
  } };
}

// Das MP4 entsteht streng von vorn nach hinten (fragmentiert), der Server hängt nur an
function uploader(url) {
  let parts = [], size = 0, seq = 0, pos = 0;
  const flush = async () => {
    if (!size) return;
    const body = new Blob(parts);
    parts = []; size = 0;
    for (let n = 0; ; n++) {
      let r = null;
      try { r = await fetch(`${url}/chunk?seq=${seq}`, { method: 'POST', body }); } catch { /* Verbindung weg → erneut */ }
      if (r?.ok) break;
      if ((r && r.status < 500) || r?.status === 507 || n >= 8) throw new Error((await r?.json().catch(() => null))?.error || 'Upload fehlgeschlagen');
      await new Promise(res => setTimeout(res, Math.min(15000, 1000 * 2 ** n)));
    }
    seq++;
  };
  return { stream: new WritableStream({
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
