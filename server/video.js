// Optionale Videospuren (H.264 im MP4, von den Teilnehmern lokal per Hardware encodiert).
// Der Server encodiert kein Video: Er hängt die Häppchen aneinander und verpackt die fertige Datei
// am Ende neu (Video 1:1 kopiert, eigene Tonspur synchron dazu) – das schafft auch ein kleiner i3.
// Ablage: s.videos in der meta.json, getrennt von s.tracks, damit Ton-Schnitt und Ton-Export unberührt bleiben.
'use strict';
const fs = require('fs');
const path = require('path');

const RES = [720, 1080, 2160], QUALITY = ['std', 'high', 'max'];
const MIN_FREE = 1e9;           // Platz, der für Tonspuren frei bleibt
const STALE_MS = 30 * 60000;    // so lange ohne neue Daten → Teilnehmer kommt vermutlich nicht wieder

// Einstellung eines Raums: { on, res, q }
function roomVideo(v) {
  return { on: !!v?.on, res: RES.includes(+v?.res) ? +v.res : 1080, q: QUALITY.includes(v?.q) ? v.q : 'high' };
}

function create({ store, audio, send, readBody, readJson, sendFile, safeName, isLive }) {
  const file = (s, v) => path.join(store.sessionDir(s.id), v.file);
  const raw = (s, v) => path.join(store.sessionDir(s.id), v.raw);
  const complete = t => t.ended && t.nextSeq >= (t.totalChunks || 0);
  const find = (s, id) => (s.videos || []).find(v => v.id === id);
  const queue = [];
  let working = false;

  // Upload durch Teilnehmer: /api/sessions/<id>/videos/…  (Zugriff ist bereits geprüft)
  async function upload(req, res, url, s, p) {
    const m = req.method;
    if (!p[3] && m === 'POST') {
      const b = await readJson(req);
      const id = String(b.trackId || '').replace(/[^\w-]/g, '').slice(0, 40);
      if (!id) return send(res, 400, { error: 'trackId fehlt' });
      let v = find(s, id);
      if (!v) {
        v = {
          id, name: String(b.name || 'Teilnehmer').slice(0, 60), clientId: String(b.clientId || '').slice(0, 40),
          audioTrack: String(b.audioTrack || '').slice(0, 40), raw: `${id}.part.mp4`, file: `${id}.mp4`,
          startServerTime: +b.startServerTime || Date.now(), width: +b.width || 0, height: +b.height || 0, bitrate: +b.bitrate || 0,
          bytes: 0, nextSeq: 0, ended: false, ready: false, duration: null, lastAt: Date.now(),
        };
        v.offset = (v.startServerTime - s.startAt) / 1000;
        (s.videos = s.videos || []).push(v);
        fs.writeFileSync(raw(s, v), Buffer.alloc(0));
        store.saveSession(s);
      }
      return send(res, 200, { next: v.nextSeq });
    }
    const v = find(s, p[3]);
    if (!v) return send(res, 404, { error: 'Video nicht gefunden' });
    if (p[4] === 'chunk' && m === 'POST') {
      const seq = parseInt(url.searchParams.get('seq'), 10);
      const data = await readBody(req);
      if (seq !== v.nextSeq || complete(v)) return send(res, 200, { next: v.nextSeq });
      let free = Infinity;
      try { const st = fs.statfsSync(store.sessionDir(s.id)); free = st.bavail * st.bsize; } catch { /* unbekannt */ }
      if (free < MIN_FREE) return send(res, 507, { error: 'Zu wenig Speicherplatz auf dem Server für Video' });
      const f = raw(s, v);
      if (fs.statSync(f).size !== v.bytes) fs.truncateSync(f, v.bytes); // abgebrochener Schreibvorgang
      fs.appendFileSync(f, data);
      v.bytes += data.length; v.nextSeq++; v.lastAt = Date.now(); v.ready = false; v.error = '';
      store.saveSession(s);
      return send(res, 200, { next: v.nextSeq });
    }
    if (p[4] === 'end' && m === 'POST') {
      const b = await readJson(req);
      if (!complete(v)) {
        v.ended = true; v.totalChunks = +b.totalChunks || v.nextSeq; v.duration = +b.duration || null; v.lastAt = Date.now();
        store.saveSession(s);
      }
      check(s);
      return send(res, 200, { ok: true, complete: complete(v) });
    }
    return send(res, 404, { error: 'Unbekannter Endpunkt' });
  }

  // Nur Admin: ansehen/herunterladen, löschen
  function admin(req, res, url, s, p) {
    const v = find(s, p[3]);
    if (!v) return send(res, 404, { error: 'Video nicht gefunden' });
    if (p[4] === 'file' && (req.method === 'GET' || req.method === 'HEAD')) {
      const dl = url.searchParams.has('download') ? { 'Content-Disposition': `attachment; filename="${safeName(s.name)}-${safeName(v.name)}.mp4"` } : {};
      return sendFile(req, res, v.ready ? file(s, v) : raw(s, v), dl);
    }
    if (!p[4] && req.method === 'DELETE') {
      s.videos = s.videos.filter(x => x !== v);
      for (const f of [file(s, v), raw(s, v)]) fs.rmSync(f, { force: true });
      store.saveSession(s);
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'Unbekannter Endpunkt' });
  }

  // Eigene Bilder und Videos für den Editor: /api/sessions/<id>/media/…  (s.media, Dateien liegen im Aufnahmeordner)
  const TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'video/mp4', 'video/webm', 'video/quicktime', 'video/x-matroska'];
  const loading = new Map(); // noch nicht fertig hochgeladen: id → { id, sid, name, type, size, seq, bytes }
  const mediaFile = (s, m) => path.join(store.sessionDir(s.id), `media-${m.id}.bin`);
  async function media(req, res, url, s, p) {
    const m = req.method;
    if (!p[3] && m === 'POST') {
      const b = await readJson(req);
      const type = String(b.type || '').toLowerCase();
      if (!TYPES.includes(type)) return send(res, 400, { error: 'Dieses Format wird nicht unterstützt. Am sichersten sind MP4 (H.264), WebM, JPG und PNG.' });
      let free = Infinity;
      try { const st = fs.statfsSync(store.sessionDir(s.id)); free = st.bavail * st.bsize; } catch { /* unbekannt */ }
      if (free < MIN_FREE + (+b.size || 0)) return send(res, 507, { error: 'Zu wenig Speicherplatz auf dem Server für Video' });
      const x = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8), sid: s.id, name: String(b.name || 'Video').replace(/\.[^.]*$/, '').slice(0, 80) || 'Video', type, size: +b.size || 0, seq: 0, bytes: 0 };
      fs.writeFileSync(mediaFile(s, x), Buffer.alloc(0));
      loading.set(x.id, x);
      return send(res, 200, { id: x.id });
    }
    const up = loading.get(p[3]);
    if (up && up.sid === s.id) {
      const f = mediaFile(s, up);
      if (p[4] === 'chunk' && m === 'POST') {
        const seq = parseInt(url.searchParams.get('seq'), 10), data = await readBody(req);
        if (seq < up.seq) return send(res, 200, { next: up.seq });
        if (seq !== up.seq || up.bytes + data.length > up.size) return send(res, 409, { error: 'Upload fehlgeschlagen' });
        if (fs.statSync(f).size !== up.bytes) fs.truncateSync(f, up.bytes);
        fs.appendFileSync(f, data);
        up.bytes += data.length; up.seq++;
        return send(res, 200, { next: up.seq });
      }
      if (p[4] === 'end' && m === 'POST') {
        const b = await readJson(req);
        if (up.bytes !== up.size) return send(res, 409, { error: 'Upload fehlgeschlagen' });
        const kind = up.type.startsWith('image/') ? 'image' : 'video';
        const x = { id: up.id, name: up.name, type: up.type, kind, size: up.size, width: +b.width || 0, height: +b.height || 0, duration: Math.max(0, +b.duration || 0), hasAudio: false };
        if (kind === 'video') try {
          let out = '';
          await audio.run('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', f], { onStdout: d => (out += d) });
          x.hasAudio = !!out.trim();
        } catch { /* ohne Ton weiter */ }
        loading.delete(up.id);
        (s.media = s.media || []).push(x);
        store.saveSession(s);
        return send(res, 200, x);
      }
      if (!p[4] && m === 'DELETE') { loading.delete(up.id); fs.rmSync(f, { force: true }); return send(res, 200, { ok: true }); }
    }
    const x = (s.media || []).find(i => i.id === p[3]);
    if (!x) return send(res, 404, { error: 'Datei nicht gefunden' });
    if (p[4] === 'file' && (m === 'GET' || m === 'HEAD')) return sendFile(req, res, mediaFile(s, x), { 'Content-Type': x.type });
    // Ton des Videos als zusätzliche Tonspur
    if (p[4] === 'sound' && m === 'POST') {
      const b = await readJson(req), id = 'x' + x.id;
      const old = s.tracks.find(t => t.id === id);
      if (old) return send(res, 200, old);
      const t = { id, kind: 'extra', name: x.name.slice(0, 60), file: id + '.mp3', offset: 0, bytes: 0, ended: true, duration: null };
      const f = store.trackFile(s, t);
      try {
        await audio.runFf(['-hide_banner', '-loglevel', 'error', '-y', '-i', mediaFile(s, x), '-map', '0:a:0', '-af', 'aresample=async=1:first_pts=0', '-ar', '48000', '-c:a', 'libmp3lame', '-b:a', '192k', f]);
        t.bytes = fs.statSync(f).size;
        t.duration = await audio.probeDuration(f);
      } catch (e) { fs.rmSync(f, { force: true }); return send(res, 400, { error: 'Der Ton des Videos konnte nicht gelesen werden' }); }
      s.tracks.push(t);
      s.rev = (s.rev || 0) + 1; s.revBy = String(b.clientId || ''); s.revAt = Date.now();
      store.saveSession(s);
      return send(res, 200, t);
    }
    return send(res, 404, { error: 'Unbekannter Endpunkt' });
  }

  // Geschnittenes Video aus dem Editor: Der Browser rendert das Bild und lädt es stückweise hoch, der Export mischt den
  // Ton dazu. Gearbeitet wird mit der Bearbeitung vom Start, weitere Schnitte währenddessen stören also nicht.
  const renders = new Map(); // Aufnahme → { id, file, edl, seq, bytes }
  const renderFile = (s, name) => path.join(store.sessionDir(s.id), name);
  const soundName = name => name.replace('.part.mp4', '.m4a');
  function dropRender(s) {
    const r = renders.get(s.id);
    renders.delete(s.id);
    const name = r?.name || s.renderFile;
    if (!name) return;
    for (const f of [name, soundName(name)]) fs.rmSync(renderFile(s, f), { force: true });
    delete s.renderFile;
    store.saveSession(s);
  }
  async function render(req, res, url, s, p) {
    const m = req.method;
    if (!p[3] && m === 'POST') {
      const b = await readJson(req, 16 * 1024 * 1024);
      if (b.edl?.version !== 2) return send(res, 400, { error: 'Bearbeitung fehlt' });
      dropRender(s);
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      const r = { id, name: `render-${id}.part.mp4`, edl: b.edl, seq: 0, bytes: 0 };
      fs.writeFileSync(renderFile(s, r.name), Buffer.alloc(0));
      renders.set(s.id, r);
      s.renderFile = r.name; // zum Aufräumen nach einem Neustart
      store.saveSession(s);
      return send(res, 200, { id });
    }
    const r = renders.get(s.id);
    if (!r || r.id !== p[3]) return send(res, 404, { error: 'Video-Export wurde abgebrochen oder neu gestartet' });
    if (p[4] === 'chunk' && m === 'POST') {
      const seq = parseInt(url.searchParams.get('seq'), 10);
      const data = await readBody(req);
      await r.writing; // eine Wiederholung kann eintreffen, während der erste Versuch noch schreibt
      if (seq < r.seq) return send(res, 200, { next: r.seq }); // Wiederholung nach verlorener Antwort
      if (seq !== r.seq) return send(res, 409, { error: 'Video-Export: Teil fehlt' });
      let free = Infinity;
      try { const st = fs.statfsSync(store.sessionDir(s.id)); free = st.bavail * st.bsize; } catch { /* unbekannt */ }
      if (free < MIN_FREE) return send(res, 507, { error: 'Zu wenig Speicherplatz auf dem Server für Video' });
      const f = renderFile(s, r.name);
      if (fs.statSync(f).size !== r.bytes) fs.truncateSync(f, r.bytes);
      // Nicht blockierend: Auf langsamen Platten stünde sonst der ganze Server still
      const write = fs.promises.appendFile(f, data).then(() => { r.bytes += data.length; r.seq++; });
      r.writing = write.catch(() => {});
      await write;
      return send(res, 200, { next: r.seq });
    }
    // Nur der Ton, wenn das Video auf dem Rechner am Schnittplatz fertiggestellt wird
    if (p[4] === 'sound' && m === 'GET') return sendFile(req, res, renderFile(s, soundName(r.name)));
    if (!p[4] && m === 'DELETE') { dropRender(s); return send(res, 200, { ok: true }); }
    return send(res, 404, { error: 'Unbekannter Endpunkt' });
  }
  const getRender = (s, id, sound = false) => { const r = renders.get(s.id); return r && r.id === id && (r.bytes || sound) ? { file: renderFile(s, r.name), edl: r.edl, sound: sound ? renderFile(s, soundName(r.name)) : null } : null; };
  const soundOnly = (mix, out, job) => audio.runFf(['-hide_banner', '-loglevel', 'error', '-y', '-i', mix, '-map', '0:a:0', '-c:a', 'aac', '-b:a', '192k', '-f', 'mp4', out], job);
  // Bild (unverändert) und fertigen Mix samt Kapiteln in eine Datei
  const muxRender = (file, mix, out, job) => audio.runFf(['-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-i', mix,
    '-map', '0:v:0', '-map', '1:a:0', '-map_metadata', '1', '-map_chapters', '1', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-f', 'mp4', out], job);

  // Fertige Videos in die Warteschlange stellen (nach Upload-Ende von Bild oder Ton, beim Start und regelmäßig)
  function check(s) {
    for (const v of s.videos || []) {
      if (v.ready || v.error || !v.bytes || queue.some(q => q.v === v)) continue;
      const stale = !isLive(s) && Date.now() - (v.lastAt || 0) > STALE_MS;
      const a = v.audioTrack && s.tracks.find(t => t.id === v.audioTrack);
      if (stale || (complete(v) && (!v.audioTrack || (a && complete(a))))) queue.push({ s, v });
    }
    work();
  }
  async function work() {
    if (working) return;
    working = true;
    while (queue.length) {
      const { s, v } = queue[0];
      try { await finish(s, v); } catch (e) {
        console.error(`Video ${v.id}:`, e.message);
        v.error = String(e.message).slice(0, 300); // Rohdatei bleibt erhalten und ist weiter abrufbar
        if (store.getSession(s.id) === s) try { store.saveSession(s); } catch { /* Ordner nicht erreichbar */ }
      }
      queue.shift();
    }
    working = false;
  }
  async function finish(s, v) {
    const src = raw(s, v), tmp = file(s, v) + '.tmp', bytes = v.bytes;
    const a = s.tracks.find(t => t.id === v.audioTrack);
    const aFile = a && store.trackFile(s, a);
    const withAudio = !!aFile && fs.existsSync(aFile) && fs.statSync(aFile).size > 0;
    // Bild beginnt immer bei 0; der Ton wird passend gekürzt bzw. mit Stille aufgefüllt (keine Edit-Listen nötig)
    const d = withAudio ? (a.startServerTime - v.startServerTime) / 1000 : 0;
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', src,
      ...(withAudio ? [...(d < 0 ? ['-ss', (-d).toFixed(3)] : []), '-i', aFile] : []),
      '-map', '0:v:0', '-c:v', 'copy',
      ...(withAudio ? ['-map', '1:a:0', '-c:a', 'aac', '-b:a', '192k', ...(d > 0 ? ['-af', `adelay=${Math.round(d * 1000)}:all=1`] : [])] : []),
      '-movflags', '+faststart', '-f', 'mp4', tmp];
    try {
      await audio.runFf(args);
      if (store.getSession(s.id) !== s || !s.videos.includes(v)) return; // inzwischen gelöscht
      if (v.bytes !== bytes) return; // es kamen noch Daten nach → später erneut
      if (fs.statSync(tmp).size < bytes * 0.9) throw new Error('Datei unvollständig');
      fs.renameSync(tmp, file(s, v));
      v.ready = true; v.size = fs.statSync(file(s, v)).size; v.hasAudio = withAudio;
      store.saveSession(s);
      if (complete(v)) fs.rmSync(src, { force: true }); // sonst aufheben: Der Teilnehmer könnte noch Daten nachliefern
      console.log(`Video ${s.id}/${v.id}: ready (${(v.size / 1e6).toFixed(0)} MB)`);
    } finally { fs.rmSync(tmp, { force: true }); }
  }

  const checkAll = () => { for (const s of store.sessions.values()) check(s); };
  setTimeout(() => { for (const s of store.sessions.values()) if (s.renderFile && !renders.has(s.id)) try { dropRender(s); } catch { /* Ordner nicht erreichbar */ } checkAll(); }, 5000);
  setInterval(checkAll, 10 * 60000);
  return { upload, admin, check, media, render, getRender, dropRender, muxRender, soundOnly };
}

module.exports = { create, roomVideo };
