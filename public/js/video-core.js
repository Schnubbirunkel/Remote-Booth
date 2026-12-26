// Gemeinsame Rechenregeln für Video im Editor: Vorschau (Hauptthread) und Export (Worker) nutzen denselben Code,
// damit das fertige Video genau so aussieht wie die Vorschau.
//
// Es gibt keine eigene Schnittliste für das Bild: Welche Stelle eines Videos zu sehen ist, ergibt sich immer aus den
// Ton-Clips der Person (edl.clips). Zusätzlich gespeichert werden nur die Perspektivwechsel, und zwar verankert an einer
// Stelle der Originalaufnahme. So wandern sie bei jedem Schnitt mit, egal ob in den Spuren oder im Text geschnitten wird.
//   edl.video = { cuts: [{ id, src, at, view }], inserts: [{ id, media, from, to }] }
//   view: 'auto' | 'grid' | Kennung der Person.
//   inserts: eigene Bilder und Videos, die über den Kameras liegen. from/to sind Anker { src, at, off }; mit sound (Audiodatei
//   aus demselben Video) gibt es keine Anker, dann läuft das Bild genau dort, wo die Ton-Clips dieser Datei liegen.

const EPS = 0.0005;

// Eine „Kamera“ je Person: ihre Videos und die Ton-Clips, aus denen sich deren Lage im Schnitt ergibt
export function buildCams(edl, session) {
  const audio = new Map((session.tracks || []).map(t => [t.id, t]));
  const cams = new Map();
  for (const v of session.videos || []) {
    const a = v.ready && audio.get(v.audioTrack);
    if (!a) continue;
    const key = v.clientId || v.name || v.id;
    if (!cams.has(key)) cams.set(key, { key, name: v.name, color: '#7c8cff', videos: [], clips: [] });
    // shift: Tonzeit + shift = Videozeit
    cams.get(key).videos.push({ id: v.id, src: v.audioTrack, shift: (a.offset || 0) - (v.offset || 0), dur: v.duration || Infinity, width: v.width, height: v.height });
  }
  const order = edl.laneOrder || [];
  for (const cam of cams.values()) {
    const srcs = new Set(cam.videos.map(v => v.src));
    cam.clips = (edl.clips || []).filter(c => srcs.has(c.src) && edl.tracks[c.lane]).map(c => ({ start: c.start, len: c.len, in: c.in, src: c.src, lane: c.lane, mute: !!edl.tracks[c.lane].mute, ...clipFades(c) }))
      .sort((x, y) => x.start - y.start || x.mute - y.mute);
    const first = cam.clips.find(c => !c.mute) || cam.clips[0];
    if (!first) continue;
    cam.li = order.indexOf(first.lane);
    cam.name = edl.tracks[first.lane].name || cam.name;
    cam.color = edl.tracks[first.lane].color || cam.color;
    cam.end = Math.max(...cam.clips.map(c => c.start + c.len));
    cam.ends = []; // größtes Clip-Ende bis zu diesem Index: beendet die Rückwärtssuche früh
    cam.clips.reduce((m, c, i) => (cam.ends[i] = Math.max(m, c.start + c.len)), 0);
  }
  return [...cams.values()].filter(c => c.clips.length).sort((a, b) => a.li - b.li);
}

// Zeiträume des Gesprächs. Davor, danach und in längeren Lücken (Musik, Einspieler) wird kein Kamerabild gezeigt,
// das eigentlich weggeschnitten ist.
const PAUSE = 1.5;
export function talkRanges(cams) {
  const out = [];
  for (const c of cams.flatMap(c => c.clips).sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last && c.start - last[1] <= PAUSE) last[1] = Math.max(last[1], c.start + c.len); else out.push([c.start, c.start + c.len]);
  }
  return out;
}
export const inTalk = (talk, t) => talk.some(([a, b]) => t >= a - 0.01 && t <= b);

// Letzter Clip, der bei t schon begonnen hat (binäre Suche), bzw. -1
function lastStarted(clips, t) {
  let lo = 0, hi = clips.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (clips[m].start <= t + EPS) lo = m + 1; else hi = m; }
  return lo - 1;
}
export function camClip(cam, t) {
  const n = lastStarted(cam.clips, t);
  let hit = null;
  for (let i = n; i >= 0 && cam.ends[i] > t + EPS; i--) {
    const c = cam.clips[i];
    if (t < c.start + c.len - EPS && (!hit || (hit.mute && !c.mute))) { hit = c; if (!c.mute) break; }
  }
  return { clip: hit, near: hit || cam.clips[Math.max(0, n)] };
}
// Welche Stelle welcher Videodatei gehört zur Schnittzeit t? In Lücken (z. B. ein nur bei dieser Person gelöschtes Wort)
// läuft das Bild weiter. null = dort gibt es kein Bild.
export function camTime(cam, t) {
  const { near } = camClip(cam, t);
  const x = near.in + (t - near.start);
  for (const v of cam.videos) {
    if (v.src !== near.src) continue;
    const vt = x + v.shift;
    if (vt >= -0.05 && vt < v.dur) return { v, t: Math.max(0, vt) };
  }
  return null;
}

// ---------- Perspektivwechsel ----------
// Anker für die Schnittzeit t: möglichst ein Clip, der dort läuft, sonst der nächste folgende
export function anchorAt(edl, t) {
  const clips = (edl.clips || []).filter(c => edl.tracks[c.lane]);
  const rec = clips.filter(c => edl.tracks[c.lane].kind === 'rec');
  const list = rec.length ? rec : clips;
  let c = list.find(c => c.start <= t + EPS && c.start + c.len > t + EPS);
  if (c) return { src: c.src, at: c.in + Math.max(0, t - c.start) };
  c = list.filter(c => c.start > t).sort((a, b) => a.start - b.start)[0];
  return c ? { src: c.src, at: c.in } : null;
}
const clipsBySrc = edl => {
  const m = new Map();
  for (const c of edl.clips || []) { if (!m.has(c.src)) m.set(c.src, []); m.get(c.src).push(c); }
  return m;
};
// Anker → heutige Schnittzeit. Ist die Stelle herausgeschnitten, gilt der Wechsel ab dem, was danach kommt.
function anchorTime(bySrc, cut) {
  let next = null, inside = null;
  for (const c of bySrc.get(cut.src) || []) {
    if (cut.at >= c.in - EPS && cut.at < c.in + c.len - EPS) { if (!inside || c.start < inside.start) inside = c; }
    else if (c.in > cut.at && (!next || c.in < next.in)) next = c;
  }
  return inside ? inside.start + Math.max(0, cut.at - inside.in) : next ? next.start : null;
}
export function resolveCuts(edl) {
  const bySrc = clipsBySrc(edl);
  const list = [];
  for (const cut of edl.video?.cuts || []) {
    const t = anchorTime(bySrc, cut);
    if (t != null) list.push({ t, cut });
  }
  list.sort((a, b) => a.t - b.t || a.cut.at - b.cut.at);
  // Rutschen durch einen Schnitt mehrere Wechsel auf dieselbe Stelle, gilt der letzte
  return list.filter((x, i) => !list[i + 1] || list[i + 1].t - x.t > 0.02);
}

// ---------- Eigene Bilder und Videos ----------
// Anker für beliebige Stellen, auch in Musik oder Stille (off = Abstand zum nächstgelegenen Clip)
function looseAnchor(edl, t) {
  const clips = (edl.clips || []).filter(c => edl.tracks[c.lane]);
  const on = clips.filter(c => c.start <= t + EPS && c.start + c.len > t + EPS);
  let c = on.find(c => edl.tracks[c.lane].kind === 'rec') || on[0];
  if (c) return { src: c.src, at: c.in + Math.max(0, t - c.start) };
  c = clips.filter(c => c.start > t).sort((a, b) => a.start - b.start)[0];
  if (c) return { src: c.src, at: c.in, off: t - c.start };
  c = clips.sort((a, b) => b.start + b.len - a.start - a.len)[0];
  return c ? { src: c.src, at: c.in + c.len - 0.002, off: t - (c.start + c.len) + 0.002 } : null;
}
// Das Ende hängt am letzten Stück davor, damit es beim Kürzen und Verschieben bei diesem bleibt
const TAIL = 0.004;
export function insertAnchors(edl, a, b) {
  const from = looseAnchor(edl, a), to = looseAnchor(edl, b - TAIL);
  return from && to ? { from, to: { ...to, off: (to.off || 0) + TAIL } } : null;
}
// Erste (oberste) Spur, die zu einer Kamera gehört. Was in Spuren darüber liegt, ist vor der Kamera zu sehen, alles darunter dahinter.
export const cameraLane = cams => Math.min(Infinity, ...cams.map(c => c.li));
// Eingefügtes gehört zur Spur, an deren Ton es hängt (eigener Ton oder Musik). Ohne so eine Spur liegt es vorn.
// Ergebnis nach Ebenen sortiert, Vorderstes zuletzt. levels: Deckkraft über der Kamera, [{ a, b, v0, v1 }]
const BED = 10, SOFT = 0.6; // so lange darf Musik mit Bild ins Gespräch reichen, bevor sie als Musikbett gilt; weicher Wechsel ohne Fade
export function layerInserts(edl, inserts, cams, talk) {
  const order = new Map((edl.laneOrder || []).map((id, i) => [id, i])), cam = cameraLane(cams);
  const music = (edl.clips || []).filter(c => edl.tracks[c.lane]?.kind === 'extra' && !edl.tracks[c.lane].mute);
  for (const i of inserts) {
    i.lane = i.clip?.lane || null;
    i.z = i.lane ? order.get(i.lane) : -1;
    i.behind = i.lane ? i.z > cam : !!i.ins.back;
    i.tie = i.ins.sound || i.ins.follow || null;
    // Woran es hängt, bzw. frei Platziertes: jede Musik, die dort gerade läuft
    const clips = i.clip ? [i.clip] : music.filter(c => c.start < i.b && c.start + c.len > i.a);
    delete i.clip;
    const levels = i.levels = [], add = (a, b, v0, v1) => { if (b - a > 0.01) levels.push({ a, b, v0, v1 }); };
    // Außerhalb des Gesprächs ist unter dem Bild nur Schwarz: Es blendet mit seinem eigenen Ton
    if (i.tie) for (const c of clips) {
      const { fi, fo } = clipFades(c), e = c.start + c.len, free = (a, b) => !talk.some(([ts, te]) => ts < b && te > a);
      if (fi >= MIN_FADE && free(c.start, c.start + fi)) add(c.start, c.start + fi, 0, 1);
      if (fo >= MIN_FADE && free(e - fo, e)) add(e - fo, e, 1, 0);
    }
    for (const [ts, te] of talk) {
      if (te <= i.a || ts >= i.b) continue;
      let softIn = false, softOut = false;
      // Weicher Übergang zwischen Eingefügtem und Kamera, genau so lange, wie die Musik ein- oder ausblendet
      for (const c of clips) {
        const { fi, fo } = clipFades(c), e = c.start + c.len;
        const outAt = e - fo, inTo = c.start + fi;
        if (fo >= MIN_FADE && i.b > outAt && i.b < e + 0.3 && ts < e && te > outAt && (!i.behind || e - ts <= Math.max(BED, 2 * fo))) {
          if (i.behind) add(ts, outAt, 1, 1);
          add(Math.max(ts, outAt), Math.min(e, i.b), 1, 0);
          softOut = true;
        }
        if (fi >= MIN_FADE && i.a < inTo && i.a > c.start - 0.3 && te > c.start && ts < inTo && (!i.behind || te - c.start <= Math.max(BED, 2 * fi))) {
          add(Math.max(c.start, i.a), Math.min(te, inTo), 0, 1);
          if (i.behind) add(inTo, te, 1, 1);
          softIn = true;
        }
      }
      if (!i.behind) continue;
      add(ts, te, 0, 0);
      // Blendet das Gespräch selbst ein oder aus, gibt das die Länge vor
      const own = (x, k) => Math.max(SOFT, ...cams.flatMap(c => c.clips).filter(c => Math.abs((k === 'fi' ? c.start : c.start + c.len) - x) < 0.05).map(c => c[k]));
      if (!softOut && i.a < ts) add(ts, Math.min(i.b, te, ts + own(ts, 'fi')), 1, 0);
      if (!softIn && i.b > te) add(Math.max(i.a, ts, te - own(te, 'fo')), te, 0, 1);
    }
  }
  return inserts.sort((x, y) => y.z - x.z);
}
export function insertLevel(i, t) {
  const on = (i.levels || []).filter(l => t >= l.a - EPS && t <= l.b);
  if (!on.length) return 1;
  const v = on.map(l => l.v0 + (l.v1 - l.v0) * Math.max(0, Math.min(1, (t - l.a) / (l.b - l.a))));
  return i.behind ? Math.max(...v) : Math.min(...v);
}
// Zeiten, in denen Bild und Kamera weich ineinander übergehen (dort blendet nichts nach Schwarz)
const dissolves = inserts => inserts.flatMap(i => (i.levels || []).filter(l => l.v0 !== l.v1));

// [{ a, b, x, ins, m }]: im Schnitt von a bis b zu sehen, x = Stelle in der Datei bei a
export function resolveInserts(edl, media) {
  const byId = new Map((media || []).map(m => [m.id, m])), bySrc = clipsBySrc(edl), out = [];
  const time = k => {
    const t = anchorTime(bySrc, k), l = bySrc.get(k.src);
    return t != null ? t + (k.off || 0) : l ? Math.max(...l.map(c => c.start + c.len)) : null;
  };
  for (const ins of edl.video?.inserts || []) {
    const m = byId.get(ins.media);
    if (!m) continue;
    const tied = ins.sound || ins.follow; // eigener Ton bzw. die Musik, der das Bild folgt
    if (tied) { for (const c of (bySrc.get(tied) || []).filter(c => edl.tracks[c.lane])) out.push({ a: c.start, b: c.start + c.len, x: c.in, ins, m, clip: c }); continue; }
    const a = time(ins.from), b = time(ins.to);
    if (a != null && b - a > 0.05) out.push({ a: Math.max(0, a), b, x: 0, ins, m });
  }
  return out;
}
const mediaFile = m => ({ key: 'm' + m.id, path: `media/${m.id}/file`, image: m.kind === 'image' });

// Was ist zur Schnittzeit t zu sehen? [{ cam, file, t }], leer = Titelbild. Kürzere Videos laufen in Schleife.
export function sceneAt({ cams, shots, talk, inserts }, t) {
  const on = inserts.filter(i => t >= i.a - EPS && t < i.b - EPS).map(i => ({ i, alpha: insertLevel(i, t) })).filter(x => x.alpha > 0.002 || !inTalk(talk, t)); // ganz ausgeblendet ohne Kamera darunter = Schwarz
  // Eingefügtes mit eigener Größe (box) oder mitten im Übergang liegt über dem Bild, das sonst zu sehen wäre (over)
  const full = on.findLastIndex(({ i, alpha }) => !i.ins.box && alpha > 0.998);
  const base = full < 0 ? camScene({ cams, shots, talk }, t) : [insertScene(on[full].i, t)];
  return [...base, ...on.slice(full + 1).map(({ i, alpha }) => ({ ...insertScene(i, t), over: true, box: i.ins.box, alpha }))];
}
const insertScene = (x, t) => ({ cam: { name: x.m.name, fit: true }, insert: x.ins.id, file: mediaFile(x.m), t: x.m.kind === 'image' ? 0 : Math.max(0, x.x + t - x.a) % Math.max(0.1, x.m.duration || Infinity) });
function camScene({ cams, shots, talk }, t) {
  if (!cams.length || !inTalk(talk, t)) return [];
  return camsFor(shotAt(shots, t)?.view, cams).map(cam => {
    const c = camTime(cam, t);
    return { cam, file: c && camFile(c.v), t: c?.t };
  });
}
const camFile = v => ({ key: v.id, path: `videos/${v.id}/file`, image: false });
export const sceneFiles = ({ cams, inserts }) => [...new Map([...cams.flatMap(c => c.videos.map(camFile)), ...inserts.map(i => mediaFile(i.m))].map(f => [f.key, f])).values()];

// ---------- Automatik: wer spricht, ist im Bild ----------
const STEP = 0.25, HOLD = 2.5, CONFIRM = 3;
// sources: Map Audiodatei → { peaks, pps }. Ergebnis: [{ t, view }]
export function autoShots(cams, sources, total) {
  if (!cams.length) return [];
  const n = Math.ceil(total / STEP) + 1;
  const levels = cams.map(cam => {
    const raw = new Float32Array(n);
    for (const c of cam.clips) {
      const s = sources.get(c.src);
      if (c.mute || !s?.peaks.length) continue;
      for (let i = Math.max(0, Math.floor(c.start / STEP)); i < n && i * STEP < c.start + c.len; i++) {
        const a = c.in + Math.max(0, i * STEP - c.start), b = Math.min(c.in + c.len, a + STEP);
        let pk = 0;
        for (let k = Math.floor(a * s.pps), e = Math.min(s.peaks.length, b * s.pps); k < e; k++) if (s.peaks[k] > pk) pk = s.peaks[k];
        if (pk > raw[i]) raw[i] = pk;
      }
    }
    // Leise und laute Mikrofone vergleichbar machen
    const sorted = raw.filter(v => v > 0).sort();
    const ref = sorted[Math.floor(sorted.length * 0.95)] || 1;
    const out = new Float32Array(n);
    let sum = 0;
    for (let i = -2; i < n; i++) { // gleitendes Mittel über 5 Schritte, mittig
      if (i + 2 < n) sum += Math.min(1.5, raw[i + 2] / ref);
      if (i - 3 >= 0) sum -= Math.min(1.5, raw[i - 3] / ref);
      if (i >= 0) out[i] = Math.max(0, sum / 5);
    }
    return out;
  });
  const has = (k, i) => !!camTime(cams[k], i * STEP);
  const best = i => { let b = -1; for (let k = 0; k < cams.length; k++) if (has(k, i) && (b < 0 || levels[k][i] > levels[b][i])) b = k; return b; };
  // Start: wer als Erstes deutlich spricht
  let cur = -1;
  for (let i = 0; i < n && cur < 0; i++) { const b = best(i); if (b >= 0 && levels[b][i] > 0.2) cur = b; }
  if (cur < 0) cur = 0;
  const shots = [{ t: 0, view: cams[cur].key }];
  let last = 0, cand = -1, count = 0;
  for (let i = 1; i < n; i++) {
    const b = best(i);
    if (b < 0) continue;
    if (!has(cur, i)) { cur = b; last = i; count = 0; shots.push({ t: i * STEP, view: cams[b].key }); continue; }
    if (b === cur || levels[b][i] < 0.15 || levels[b][i] < 1.5 * levels[cur][i]) { count = 0; continue; }
    if (b !== cand) { cand = b; count = 0; }
    count++;
    if (count >= CONFIRM && (i - last) * STEP >= HOLD) {
      const at = Math.max(last + HOLD / STEP, i - count + 1);
      cur = b; last = at; count = 0;
      shots.push({ t: at * STEP, view: cams[b].key });
    }
  }
  return shots;
}

// Vollständige Bildfolge: [{ a, b, view, cut, auto }] lückenlos von 0 bis total; view ist hier nie 'auto'
export function buildShots(edl, cams, sources, total) {
  const known = new Set(cams.map(c => c.key));
  const cuts = resolveCuts(edl).filter(x => x.t < total && (x.cut.view === 'auto' || x.cut.view === 'grid' || known.has(x.cut.view)));
  const segs = [];
  if (!cuts.length || cuts[0].t > 0.02) segs.push({ a: 0, view: 'auto', cut: null });
  for (const x of cuts) segs.push({ a: x.t, view: x.cut.view, cut: x.cut });
  segs.forEach((s, i) => { s.b = segs[i + 1]?.a ?? total; });
  let auto = null;
  const shots = [];
  for (const s of segs) {
    if (s.view !== 'auto') { shots.push({ ...s, auto: false }); continue; }
    auto = auto || autoShots(cams, sources, total);
    const inner = [];
    auto.forEach((x, i) => {
      const a = Math.max(s.a, x.t), b = Math.min(s.b, auto[i + 1]?.t ?? total);
      if (b <= a) return;
      const p = inner[inner.length - 1];
      if (p && (b - a < 1 || p.view === x.view)) p.b = b;                                   // Bildblitze vermeiden
      else if (p && p.b - p.a < 1) { p.view = x.view; p.b = b; }
      else inner.push({ a, b, view: x.view, cut: s.cut, auto: true });
    });
    shots.push(...inner);
  }
  return { segs, shots };
}
export function shotAt(list, t) {
  let lo = 0, hi = list.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (list[m].a <= t + EPS) lo = m + 1; else hi = m; }
  return list[Math.max(0, lo - 1)] || null;
}
// Kameras, die für eine Perspektive gebraucht werden
export const camsFor = (view, cams) => (view === 'grid' ? cams : cams.filter(c => c.key === view));

// ---------- Bildblenden zu den Ton-Fades ----------
// Ein Fade-out im Ton blendet das Bild nach Schwarz, ein Fade-in aus Schwarz, jeweils genauso lang. Ist daneben noch etwas
// zu hören (jemand spricht weiter, Musik unter dem Gespräch), bleibt das Bild hell. Stumme Spuren zählen dabei nicht.
const MIN_FADE = 0.25; // kürzere Fades sind nur gegen Knackser
const loud = new WeakMap(); // Pegel lauter Stellen je Aufnahme, einmal berechnet
function clipFades(c) {
  const fi = Math.max(0, +c.fadeIn || 0), fo = Math.max(0, +c.fadeOut || 0), k = fi + fo > c.len ? c.len / (fi + fo) : 1;
  return { fi: fi * k, fo: fo * k };
}
const ramp = (c, t) => Math.max(0, Math.min(1, c.fi ? (t - c.start) / c.fi : 1, c.fo ? (c.start + c.len - t) / c.fo : 1));
// ends: Ein- und Ausblenden des ganzen Exports in Sekunden. Ergebnis: { dips, gaps } für fadeLevel()
export function buildFades(edl, sources, total, ends = {}, inserts = []) {
  const soft = dissolves(inserts), ties = new Set(inserts.map(i => i.tie).filter(Boolean));
  // Jeder Fade gilt nur für das eigene Bild. Liegt gerade Eingefügtes darüber, bleibt das vom Fade eines Sprechers unberührt,
  // und was an einem Ton hängt, richtet sich allein nach diesem (Deckkraft in layerInserts).
  const covered = (c, a, b) => inserts.some(i => (i.tie || c.rec) && [0.05, 0.5, 0.95].some(k => { const t = a + (b - a) * k; return t >= i.a && t < i.b && !i.ins.box && insertLevel(i, t) > 0.02; }));
  const clips = (edl.clips || []).filter(c => edl.tracks[c.lane] && !edl.tracks[c.lane].mute).map(c => {
    return { start: c.start, len: c.len, in: c.in, src: c.src, rec: edl.tracks[c.lane].kind === 'rec', ...clipFades(c) };
  }).sort((x, y) => x.start - y.start);
  const audible = (c, a, b) => {
    const s = sources.get(c.src);
    if (!s?.peaks.length) return true;
    if (!loud.has(s.peaks)) { const v = s.peaks.filter(p => p > 0).sort(); loud.set(s.peaks, v[Math.floor(v.length * 0.95)] || 1); }
    const lim = loud.get(s.peaks) * 0.2;
    for (let k = Math.max(0, Math.floor((c.in + a - c.start) * s.pps)), e = Math.min(s.peaks.length, (c.in + b - c.start) * s.pps); k < e; k++) if (s.peaks[k] > lim) return true;
    return false;
  };
  const dips = [];
  for (const c of clips) for (const out of [false, true]) {
    const len = out ? c.fo : c.fi;
    if (len < MIN_FADE) continue;
    const a = out ? c.start + c.len - len : c.start, b = a + len, parts = [c];
    const tied = ties.has(c.src);
    let bright = (!tied && soft.some(l => l.a < b && l.b > a)) || (!tied && covered(c, a, b));
    if (!bright) for (const o of clips) {
      if (o.start >= b) break;
      if (o.start + o.len <= a) continue;
      const x = Math.max(a, o.start), y = Math.min(b, o.start + o.len);
      if (o === c || y - x < 0.05 || !audible(o, x, y)) continue;
      // Blendet der andere Clip gerade in die Gegenrichtung, ist es eine Überblendung
      const cross = out ? o.fi > MIN_FADE && o.start + o.fi > a && o.start < b : o.fo > MIN_FADE && o.start + o.len - o.fo < b && o.start + o.len > a;
      if (cross) { bright = true; break; }
      parts.push(o);
    }
    if (!bright) dips.push({ a, b, out, tied, parts: parts.map(({ start, len, fi, fo }) => ({ start, len, fi, fo })) });
  }
  if (ends.fadeIn > 0) dips.push({ a: 0, b: ends.fadeIn, parts: [{ start: 0, len: total, fi: ends.fadeIn, fo: 0 }] });
  if (ends.fadeOut > 0) dips.push({ a: Math.max(0, total - ends.fadeOut), b: total, parts: [{ start: 0, len: total, fi: 0, fo: ends.fadeOut }] });
  // Nach einem Fade-out bleibt es schwarz, bis wieder etwas zu hören ist, vor einem Fade-in ab dem letzten Ton
  const gaps = [];
  const edge = (c, t, dir) => { // nächste hörbare Stelle des Clips ab t in Richtung dir
    const s = sources.get(c.src), from = dir > 0 ? Math.max(t, c.start) : Math.min(t, c.start + c.len);
    if (!s?.peaks.length || (dir > 0 ? c.fi : c.fo) >= MIN_FADE) return from;
    audible(c, from, from); // Schwelle bereitstellen
    const lim = loud.get(s.peaks) * 0.2, k0 = Math.floor((c.in + from - c.start) * s.pps), lo = Math.floor(c.in * s.pps), hi = Math.min(s.peaks.length, (c.in + c.len) * s.pps);
    for (let k = dir > 0 ? k0 : k0 - 1; k >= lo && k < hi; k += dir) if (s.peaks[k] > lim) return c.start + k / s.pps - c.in;
    return null;
  };
  for (const d of dips) {
    if (d.out == null) continue;
    const t = d.out ? d.b : d.a;
    if (Math.max(...d.parts.map(c => (t >= c.start - EPS && t <= c.start + c.len + EPS ? ramp(c, t) : 0))) > 0.02) continue;
    let x = d.out ? total : 0;
    for (const c of clips) {
      if (c.start >= (d.out ? x : t - EPS)) break;
      if (c.start + c.len <= (d.out ? t + EPS : x)) continue;
      const e = edge(c, t, d.out ? 1 : -1);
      if (e != null) x = d.out ? Math.min(x, e) : Math.max(x, e);
    }
    if (Math.abs(x - t) > 0.01) gaps.push({ a: Math.min(x, t), b: Math.max(x, t) });
  }
  return { dips, gaps };
}
// Helligkeit des Bildes zur Schnittzeit t (0 = schwarz)
export function fadeLevel({ fades, inserts }, t) {
  let v = 1;
  for (const d of fades.dips) {
    if (d.tied || t < d.a || t > d.b) continue; // tied: nur für das Schwarz danach und davor (gaps)
    let m = 0;
    for (const c of d.parts) if (t >= c.start - EPS && t <= c.start + c.len + EPS) m = Math.max(m, ramp(c, t));
    v = Math.min(v, m);
  }
  if (v > 0 && fades.gaps.some(g => t >= g.a - EPS && t < g.b) && !inserts.some(i => t >= i.a && t < i.b)) v = 0;
  return v;
}

// ---------- Lage eingefügter Bilder und Videos ----------
// box = { x, y, s }: Mitte als Anteil von Breite und Höhe, s = Größe (1 = so groß, dass alles ins Bild passt)
export function boxRect(box, f, W, H) {
  const k = Math.min(W / f.w, H / f.h) * box.s, w = f.w * k, h = f.h * k;
  return { x: box.x * W - w / 2, y: box.y * H - h / 2, w, h };
}
const ratio = (f, W, H) => { const a = W / f.w, b = H / f.h; return Math.max(a, b) / Math.min(a, b); };
// Kameras dürfen etwas beschnitten werden, Eingefügtes (fit) behält sein Seitenverhältnis
export const fills = (f, W, H, fit = false) => ratio(f, W, H) < (fit ? 1.01 : 1.35);
// Das ganze Bild, ausgedrückt als box (Ausgangspunkt beim Verschieben)
export const fullBox = () => ({ x: 0.5, y: 0.5, s: 1 });
// Ausschnitt der Quelle, der die Fläche W × H ganz füllt
export function coverRect(f, W, H) {
  const k = Math.max(W / f.w, H / f.h), w = W / k, h = H / k;
  return { x: (f.w - w) / 2, y: (f.h - h) / 2, w, h };
}

// ---------- Bild zusammensetzen ----------
// frames: Liste { cam, frame }, frame = { w, h, draw(g, sx, sy, sw, sh, dx, dy, dw, dh) } oder null
export function compose(g, W, H, frames, title, level = 1) {
  if (level > 0.002) layout(g, W, H, frames, title);
  if (level < 0.998) { g.fillStyle = `rgba(0,0,0,${1 - level})`; g.fillRect(0, 0, W, H); }
}
function layout(g, W, H, all, title) {
  g.fillStyle = '#0b0e15';
  g.fillRect(0, 0, W, H);
  const base = all.filter(f => !f.over);
  if (!base.length && all.some(f => !f.box)) { g.fillStyle = '#000'; g.fillRect(0, 0, W, H); } // blendet aus Schwarz ein oder nach Schwarz aus
  else scene(g, W, H, base, title);
  for (const { cam, frame, over, box, alpha } of all) if (over) {
    g.globalAlpha = alpha;
    if (frame) {
      const r = boxRect(box || fullBox(), frame, W, H);
      if (!box) { g.fillStyle = '#0b0e15'; for (const s of [0, 1]) { g.fillRect(s * (r.x + r.w), 0, r.x, H); g.fillRect(0, s * (r.y + r.h), W, r.y); } } // Ränder neben dem Bild
      frame.draw(g, 0, 0, frame.w, frame.h, r.x, r.y, r.w, r.h);
    } else text(g, cam.name, (box?.x ?? 0.5) * W, (box?.y ?? 0.5) * H, W * 0.3, H * 0.04);
    g.globalAlpha = 1;
  }
}
function scene(g, W, H, frames, title) {
  const n = frames.length;
  if (!n) { text(g, title, W / 2, H / 2, W * 0.8, H * 0.075); return; }
  const gap = n > 1 ? Math.max(2, Math.round(H / 180)) : 0;
  const rows = n <= 2 ? 1 : 2, perRow = Math.ceil(n / rows);
  frames.forEach(({ cam, frame }, i) => {
    const r = Math.floor(i / perRow), inRow = r === rows - 1 ? n - perRow * (rows - 1) : perRow;
    const w = (W - gap * (inRow - 1)) / inRow, h = (H - gap * (rows - 1)) / rows;
    tile(g, cam, frame, (i % perRow) * (w + gap), r * (h + gap), w, h, n === 1);
  });
}
function tile(g, cam, f, x, y, w, h, single) {
  if (!f) {
    g.fillStyle = '#161c29'; g.fillRect(x, y, w, h);
    text(g, cam.name, x + w / 2, y + h / 2, w * 0.8, Math.min(h * 0.09, w * 0.12), cam.color);
    return;
  }
  const kw = w / f.w, kh = h / f.h;
  // Kacheln füllen; allein im Bild nur bei ähnlichem Seitenverhältnis beschneiden (Hochkant-Kameras bleiben ganz sichtbar)
  if (!single || fills(f, w, h, cam.fit)) {
    const c = coverRect(f, w, h);
    f.draw(g, c.x, c.y, c.w, c.h, x, y, w, h);
  } else {
    const k = Math.min(kw, kh);
    f.draw(g, 0, 0, f.w, f.h, x + (w - f.w * k) / 2, y + (h - f.h * k) / 2, f.w * k, f.h * k);
  }
}
function text(g, s, x, y, max, size, color = '#e9ecf3') {
  g.fillStyle = color; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = `600 ${Math.round(size)}px system-ui, sans-serif`;
  g.fillText(String(s || ''), x, y, max);
}
