// Video-Export im Browser: Bilder dekodieren, Perspektiven zusammensetzen, als H.264 encodieren und stückweise hochladen.
// Läuft auf dem Rechner am Schnittplatz, weil der Server dafür zu schwach sein darf. Der Server ergänzt nur den Ton.
import { Input, UrlSource, MP4, VideoSampleSink, Output, StreamTarget, Mp4OutputFormat, CanvasSource, Quality, canEncodeVideo } from '/vendor/mediabunny.js';
import { camTime, camsFor, shotAt, compose } from './video-core.js';

const PART = 6 * 1024 * 1024;

onmessage = async ({ data }) => {
  try { await render(data); postMessage({ type: 'done' }); }
  catch (e) { postMessage({ type: 'error', message: String(e?.message || e) }); }
};

async function render({ cams, shots, talk, total, title, fps, width, height, bitrate, videoUrl, uploadUrl }) {
  const frames = Math.max(1, Math.ceil(total * fps));
  const at = i => i / fps;
  // Welche Kameras sind in Bild i zu sehen? (vor und nach dem Gespräch: Titelbild)
  const visible = i => {
    const t = at(i);
    return t < talk[0] - 0.01 || t > talk[1] ? [] : camsFor(shotAt(shots, t).view, cams);
  };
  // Jede Videodatei wird nur an den Stellen dekodiert, die wirklich gezeigt werden
  const readers = new Map();
  for (const v of cams.flatMap(c => c.videos)) {
    const input = new Input({ formats: [MP4], source: new UrlSource(new URL(videoUrl.replace('*', v.id), location.origin).href) });
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('Video nicht lesbar');
    if (!await track.canDecode()) throw new Error('Dieser Browser kann die Aufnahme nicht dekodieren');
    const times = (function* () {
      for (let i = 0; i < frames; i++) for (const cam of visible(i)) { const x = camTime(cam, at(i)); if (x?.v.id === v.id) yield x.t; }
    })();
    readers.set(v.id, new VideoSampleSink(track).samplesAtTimestamps(times));
  }

  const hw = await canEncodeVideo('avc', { width, height, quality: new Quality({ bitrate }), hardwareAcceleration: 'prefer-hardware' }).catch(() => false);
  postMessage({ type: 'start', hw });
  const canvas = new OffscreenCanvas(width, height), g = canvas.getContext('2d', { alpha: false });
  g.imageSmoothingQuality = 'medium';
  const up = uploader(uploadUrl);
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: 2 }), target: new StreamTarget(up.stream) });
  const source = new CanvasSource(canvas, { codec: 'avc', quality: new Quality({ bitrate }), keyFrameInterval: 2, hardwareAcceleration: hw ? 'prefer-hardware' : 'no-preference' });
  output.addVideoTrack(source, { frameRate: fps });
  await output.start();
  let lastPost = 0;
  for (let i = 0; i < frames; i++) {
    const list = [], samples = [];
    for (const cam of visible(i)) {
      const x = camTime(cam, at(i));
      const s = x ? (await readers.get(x.v.id).next()).value : null;
      if (s) samples.push(s);
      list.push({ cam, frame: s ? { w: s.displayWidth, h: s.displayHeight, draw: (c, ...a) => s.draw(c, ...a) } : null });
    }
    compose(g, width, height, list, title);
    for (const s of samples) s.close();
    await source.add(at(i), 1 / fps);
    if (performance.now() - lastPost > 500) { lastPost = performance.now(); postMessage({ type: 'progress', p: i / frames }); }
  }
  await output.finalize();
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
