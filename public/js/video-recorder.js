// Optionale Videoaufnahme der eigenen Kamera. Encodiert wird lokal per Hardware, auf Wunsch auch per CPU (siehe video-worker.js),
// danach derselbe Weg wie beim Ton: IndexedDB → Upload-Warteschlange (+ optional Backup-Ordner).
import * as idb from './idb.js';

export const VIDEO_RES = [[720, '720p (HD)'], [1080, '1080p (Full HD)'], [2160, '2160p (4K)']];
export const VIDEO_QUALITY = [['std', 'Standard'], ['high', 'Hoch'], ['max', 'Maximal']];
export const resLabel = r => VIDEO_RES.find(x => x[0] === +r)?.[1] || r + 'p';
// Ungefährer Speicherbedarf je Person und Stunde in GB (gleiche Formel wie im Worker)
export function gbPerHour(res, q, fps = 30) {
  const px = res * res * 16 / 9;
  const bps = { std: 5e6, high: 8e6, max: 14e6 }[q] * Math.pow(px / (1920 * 1080), 0.85) * (fps > 30 ? 1.5 : 1);
  return bps * 3600 / 8 / 1e9;
}

const MIN_FREE = 700e6; // so viel Browser-Speicher bleibt für die Tonspur frei
const newWorker = () => new Worker('/js/video-worker.js', { type: 'module' });
const mainProcessor = () => 'MediaStreamTrackProcessor' in window;

// Welche Auflösungen kann dieses Gerät per Hardware encodieren? { heights: [] = keine, api: Browser kann es grundsätzlich, cpu: ginge auf der CPU }
export function probeVideo(fps = 30) {
  return new Promise(resolve => {
    let w;
    const end = v => { clearTimeout(timer); w?.terminate(); resolve(v); };
    const timer = setTimeout(() => end({ heights: [], api: true }), 8000);
    try {
      w = newWorker();
      w.onerror = () => end({ heights: [], api: false });
      w.onmessage = e => { if (e.data.type === 'probe') end(e.data); };
      w.postMessage({ type: 'probe', fps, mainProcessor: mainProcessor() });
    } catch { end({ heights: [], api: false }); }
  });
}

// Ereignisse: 'started', 'chunk', 'slow' (Rechner kommt nicht hinterher), 'failed' (detail: { code, message })
export class VideoRecorder extends EventTarget {
  constructor(opts) {
    super();
    Object.assign(this, opts); // sessionId, roomId, roomName, name, clientId, audioTrack, res, quality, fps, serverNow, backupDir
    this.trackId = 'v' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
    this.chunks = 0;
    this.writeChain = Promise.resolve();
    this.q = Promise.resolve();
    this.state = 'idle';
  }
  start(track) {
    this.state = 'recording';
    this.worker = newWorker();
    this.doneP = new Promise(r => { this._done = r; });
    this.worker.onmessage = e => {
      const m = e.data;
      this.q = this.q.then(() => this._on(m)).catch(err => {
        console.error('Videoaufnahme', err);
        this._fail(err?.name === 'QuotaExceededError' ? 'storage' : 'encoder', err?.message);
      });
    };
    this.worker.onerror = e => this._fail('encoder', e.message);
    this.worker.postMessage({ type: 'start', res: this.res, quality: this.quality, fps: this.fps, cpu: this.cpu });
    this.setTrack(track);
  }
  // Kamera gewechselt, eingeschaltet oder ausgeschaltet (null)
  setTrack(track) {
    if (this.state !== 'recording' || track === this.track) return;
    this.track = track;
    if (!track) this.worker.postMessage({ type: 'source' });
    else if (mainProcessor()) {
      const readable = new window.MediaStreamTrackProcessor({ track, maxBufferSize: 10 }).readable;
      this.worker.postMessage({ type: 'source', readable }, [readable]);
    } else { // Safari: Kameraspur selbst an den Worker übergeben
      const c = track.clone();
      this.worker.postMessage({ type: 'source', track: c }, [c]);
    }
  }
  async _on(m) {
    if (m.type === 'started') {
      this.unlock = await idb.holdRecording(this.trackId);
      Object.assign(this, { width: m.width, height: m.height });
      await idb.putTrack({
        trackId: this.trackId, kind: 'video', sessionId: this.sessionId, roomId: this.roomId, roomName: this.roomName, name: this.name,
        clientId: this.clientId, audioTrack: this.audioTrack, createdAt: Date.now(), startServerTime: Math.round(this.serverNow(m.epochMs)),
        width: m.width, height: m.height, bitrate: m.bitrate, chunks: 0, uploadedNext: 0, ended: false, finalized: false, duration: 0, registered: false, locked: true,
      });
      await this._openBackup();
      this.dispatchEvent(new Event('started'));
    } else if (m.type === 'chunk') {
      const blob = new Blob([m.data], { type: 'video/mp4' }); // Blob: liegt auf der Platte statt im Arbeitsspeicher
      await idb.putChunk(this.trackId, m.seq, blob);
      this.chunks = m.seq + 1;
      await idb.updateTrack(this.trackId, { chunks: this.chunks, duration: m.duration });
      if (this.writable) this.writeChain = this.writeChain.then(() => this.writable?.write(blob)).catch(err => { console.warn('Video-Backup', err); this.writable = null; });
      this.dispatchEvent(new Event('chunk'));
      if (!this.slow && m.dropped > 60 && m.dropped > m.frames * 0.05) { this.slow = true; this.dispatchEvent(new Event('slow')); }
      if (m.seq % 10 === 0) {
        const e = await navigator.storage?.estimate?.().catch(() => null);
        if (e?.quota && e.quota - e.usage < MIN_FREE) this._fail('storage');
      }
    } else if (m.type === 'error') this._fail(m.code, m.message);
    else if (m.type === 'done') this._done(m);
  }
  async _openBackup() {
    if (!this.backupDir) return;
    try {
      const fh = await this.backupDir.getFileHandle(`${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}_${safe(this.name)}_${this.sessionId}_${this.trackId.slice(-4)}.mp4`, { create: true });
      this.writable = await fh.createWritable();
    } catch (e) { console.warn('Video-Backup nicht möglich', e); }
  }
  _fail(code, message = '') {
    if (this.state !== 'recording') return;
    console.warn('Videoaufnahme beendet:', code, message);
    this.stop();
    this.dispatchEvent(new CustomEvent('failed', { detail: { code, message } }));
  }
  stop() {
    if (this.state === 'recording') { this.state = 'stopping'; this.stopP = this._stop(); }
    return this.stopP;
  }
  async _stop() {
    this.worker.postMessage({ type: 'stop' });
    await Promise.race([this.doneP, new Promise(r => setTimeout(r, 10000))]);
    this.worker.terminate();
    await this.q;
    if (this.chunks) await idb.updateTrack(this.trackId, { ended: true, chunks: this.chunks }).catch(() => {});
    else await idb.deleteTrack(this.trackId).catch(() => {});
    if (this.writable) { await this.writeChain; await this.writable?.close().catch(() => {}); }
    this.unlock?.();
    this.state = 'stopped';
  }
}
const safe = s => String(s).replace(/[^\w\-äöüÄÖÜß ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 30) || 'video';
