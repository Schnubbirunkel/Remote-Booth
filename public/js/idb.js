// Lokale Sicherung im Browser (IndexedDB): jede Spur wird in 1-Sekunden-Häppchen
// gespeichert, bevor sie zum Server geht. Übersteht Abstürze, Neuladen und Netzausfälle.
const DB_NAME = 'podcast-studio';
let dbp = null;

function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('tracks')) d.createObjectStore('tracks', { keyPath: 'trackId' });
        if (!d.objectStoreNames.contains('chunks')) d.createObjectStore('chunks', { keyPath: ['trackId', 'seq'] });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbp;
}

function tx(store, mode, fn) {
  return db().then(d => new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    const r = fn(s);
    if (r && 'onsuccess' in r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

// Nimmt der Browser nichts mehr an (Speicher voll), bleibt das Häppchen im Arbeitsspeicher, damit es noch hochgeladen wird
const memChunks = new Map(); // "trackId|seq" → Daten
const memPatch = new Map();  // trackId → Änderungen, die nicht gespeichert werden konnten
const memTracks = new Map(); // trackId → Spur, die gar nicht angelegt werden konnte
const merged = t => (memPatch.has(t.trackId) ? { ...t, ...memPatch.get(t.trackId) } : t);

export const putTrack = t => tx('tracks', 'readwrite', s => s.put(t));
export const getTrack = id => tx('tracks', 'readonly', s => s.get(id)).then(t => (t ? merged(t) : memTracks.get(id)));
export const allTracks = () => tx('tracks', 'readonly', s => s.getAll()).then(l => [...l.map(merged), ...memTracks.values()]);
// Wie putTrack, scheitert aber nie
export async function keepTrack(t) {
  try { await putTrack(t); return true; } catch (e) { console.warn('Lokale Sicherung nicht möglich', e); memTracks.set(t.trackId, t); return false; }
}
export const putChunk = (trackId, seq, data) => tx('chunks', 'readwrite', s => s.put({ trackId, seq, data }));
// Wie putChunk, scheitert aber nie. Ergebnis: false = liegt nur im Arbeitsspeicher
export async function keepChunk(trackId, seq, data) {
  try { await putChunk(trackId, seq, data); return true; }
  catch (e) { console.warn('Lokale Sicherung nicht möglich', e); memChunks.set(trackId + '|' + seq, data); return false; }
}
export const getChunk = async (trackId, seq) => (memChunks.has(trackId + '|' + seq) ? { trackId, seq, data: memChunks.get(trackId + '|' + seq) }
  : tx('chunks', 'readonly', s => s.get([trackId, seq])));

export async function updateTrack(id, patch) {
  if (memTracks.has(id)) { memTracks.set(id, { ...memTracks.get(id), ...patch }); return memTracks.get(id); }
  const open = memPatch.get(id);
  try { const val = await saveTrack(id, { ...open, ...patch }); if (memPatch.get(id) === open) memPatch.delete(id); return val; }
  catch (e) { console.warn('Lokaler Stand nicht gespeichert', e); memPatch.set(id, { ...memPatch.get(id), ...patch }); return getTrack(id); }
}
async function saveTrack(id, patch) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction('tracks', 'readwrite');
    const s = t.objectStore('tracks');
    const r = s.get(id);
    let val;
    r.onsuccess = () => { if (r.result) { val = { ...r.result, ...patch }; s.put(val); } };
    t.oncomplete = () => resolve(val);
    t.onerror = t.onabort = () => reject(t.error);
  });
}

export async function trackBlob(trackId) {
  const parts = await tx('chunks', 'readonly', s => s.getAll(IDBKeyRange.bound([trackId, 0], [trackId, Infinity])));
  for (const [k, data] of memChunks) if (k.startsWith(trackId + '|')) parts.push({ seq: +k.slice(trackId.length + 1), data });
  parts.sort((a, b) => a.seq - b.seq);
  return new Blob(parts.map(p => p.data), { type: parts[0]?.data?.type || 'audio/mpeg' });
}

export async function deleteTrack(trackId) {
  await tx('chunks', 'readwrite', s => s.delete(IDBKeyRange.bound([trackId, 0], [trackId, Infinity])));
  await tx('tracks', 'readwrite', s => s.delete(trackId));
  memPatch.delete(trackId); memTracks.delete(trackId);
  for (const k of memChunks.keys()) if (k.startsWith(trackId + '|')) memChunks.delete(k);
}

// Solange eine Aufnahme läuft, hält ihr Tab eine Sperre. Fehlt sie, wurde die Aufnahme unterbrochen (neu geladen, abgestürzt).
const lockName = trackId => 'rb-rec-' + trackId;
export async function holdRecording(trackId) {
  if (!navigator.locks) return () => {};
  let release;
  const until = new Promise(r => { release = r; });
  await new Promise(ok => { navigator.locks.request(lockName(trackId), () => { ok(); return until; }).catch(ok); });
  return release;
}
// Beim Öffnen des Raums: Uploads, die der Server abgelehnt hat, noch einmal versuchen (z. B. war das Netzlaufwerk nicht da)
export async function retryOrphans() {
  for (const t of await allTracks()) if (t.orphan && !t.finalized) await updateTrack(t.trackId, { orphan: false });
}
// Unterbrochene Aufnahmen abschließen, damit ihr Upload fertig wird. Ergebnis: true = später noch einmal prüfen
export async function closeInterrupted() {
  if (!navigator.locks) return false;
  const held = new Set((await navigator.locks.query()).held.map(l => l.name));
  let again = false;
  for (const t of await allTracks()) {
    if (t.ended || t.finalized || held.has(lockName(t.trackId))) continue;
    // Spuren ohne Sperre stammen aus einer älteren Version, dort könnte noch ein anderer Tab aufnehmen
    if (!t.locked && Date.now() - t.createdAt - (t.duration || 0) * 1000 < 60000) { again = true; continue; }
    let chunks = t.chunks || 0;
    while (await getChunk(t.trackId, chunks)) chunks++; // gespeichert, aber noch nicht gezählt
    if (!chunks) await deleteTrack(t.trackId); else await updateTrack(t.trackId, { ended: true, chunks });
  }
  return again;
}

let persistAsked = false;
export async function storageInfo() {
  try {
    if (navigator.storage?.persist && !persistAsked) { persistAsked = true; await navigator.storage.persist(); }
    return await navigator.storage.estimate();
  } catch { return null; }
}
