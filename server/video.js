// Optionale Videospuren (H.264 im MP4, von den Teilnehmern lokal per Hardware encodiert).
// Der Server encodiert kein Video: Er hängt die Häppchen aneinander und verpackt die fertige Datei
// am Ende neu (Video 1:1 kopiert, eigene Tonspur synchron dazu) – das schafft auch ein kleiner i3.
// Ablage: s.videos in der meta.json, getrennt von s.tracks, damit Editor und Export unberührt bleiben.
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
  setTimeout(checkAll, 5000);
  setInterval(checkAll, 10 * 60000);
  return { upload, admin, check };
}

module.exports = { create, roomVideo };
