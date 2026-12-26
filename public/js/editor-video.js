// Video im Editor (nur sichtbar, wenn die Aufnahme Videos hat): Vorschau, Perspektivwechsel und Export.
// Der Ton-Schnitt weiß davon nichts: Das Bild wird immer aus den Ton-Clips abgeleitet (siehe video-core.js).
import { $, $$, esc, api, toast, fmtTime, fmtBytes, modal, confirmDialog, icon } from './common.js';
import { t as tr_ } from './i18n.js';
import { buildCams, talkRanges, inTalk, anchorAt, insertAnchors, resolveInserts, layerInserts, cameraLane, buildShots, shotAt, sceneAt, insertLevel, buildFades, fadeLevel, compose, boxRect, fullBox } from './video-core.js';

const FPS = 30;
const RATE = { std: 6e6, high: 12e6 }; // bei 1080p
const AUTO = '#8b93a7', GRID = '#4cc9f0', INSERT = '#ffb547';
const IMAGES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'];
const SIZES = [['s', 'Klein'], ['m', 'Mittel'], ['l', 'Groß']];
const newId = () => 'v' + Math.random().toString(36).slice(2, 10);

export function setupVideo(ed) {
  const sid = ed.sid;
  const btn = document.createElement('button');
  btn.className = 'btn sm hidden'; btn.id = 'videoBtn'; btn.title = tr_('Video: Vorschau, Perspektiven und Export');
  $('#poolBtn').after(btn);
  const row = document.createElement('section');
  row.className = 'vid hidden'; row.id = 'vidRow';
  row.innerHTML = `<canvas id="vidCv"></canvas>
    <div class="vid-side">
      <div class="vid-h"><span class="grow"><b>Perspektive</b> <span class="muted" id="vidScope"></span></span><div class="seg" id="vidSize" role="group" aria-label="Bildgröße">${SIZES.map(([k, n]) => `<button data-size="${k}" title="Größe des Videobilds">${n}</button>`).join('')}</div></div>
      <div class="vid-views" id="vidViews"></div>
      <div class="muted vid-note" id="vidNote"></div>
      <div class="grow"></div>
      <div class="row wrap" style="gap:8px"><label class="btn sm" id="vidAdd"><input type="file" hidden accept="video/*,${IMAGES.join(',')}">${icon.plus}<span>Bild oder Video einfügen</span></label><button class="btn sm primary" id="vidExport">${icon.download}<span>Video exportieren</span></button></div>
    </div>`;
  const strip = document.createElement('div');
  strip.className = 'camrow hidden'; strip.id = 'camRow';
  strip.innerHTML = '<div class="camlabel">Kamera</div><canvas id="camCv"></canvas><div class="ovpad"></div>';
  $('#ovrow').before(row);
  $('#ovrow').after(strip);
  strip.addEventListener('wheel', ed.onWheel, { passive: false });
  const cv = $('#vidCv'), g = cv.getContext('2d', { alpha: false }), sc = $('#camCv');

  let open = false, dirty = true, cams = [], shots = [], segs = [], talk = [], inserts = [], fades = { dips: [], gaps: [] }, uiKey = '', note = '';
  const players = new Map(); // Datei → { el, failed, image }
  const pref = v => { try { if (v === undefined) return localStorage.getItem('rb_video'); localStorage.setItem('rb_video', v); } catch { /* privat */ } return null; };
  const videos = () => ed.session.videos || [];
  const usable = () => videos().some(v => !v.error); // ohne brauchbares Video bleibt das Fenster ganz weg

  // ---------- Datenstand ----------
  function refresh() {
    dirty = false;
    cams = buildCams(ed.edl, ed.session);
    talk = talkRanges(cams);
    inserts = layerInserts(ed.edl, resolveInserts(ed.edl, ed.session.media), cams, talk);
    ({ segs, shots } = buildShots(ed.edl, cams, ed.sources, ed.total()));
    fades = buildFades(ed.edl, ed.sources, ed.total(), {}, inserts);
    const keep = new Set([...cams.flatMap(c => c.videos.map(v => v.id)), ...inserts.map(i => 'm' + i.m.id)]);
    for (const [key, p] of players) if (!keep.has(key)) { p.el.removeAttribute('src'); p.el.load?.(); players.delete(key); }
    renderViews();
  }
  const names = view => (view === 'auto' ? tr_('Automatik') : view === 'grid' ? tr_('Alle') : cams.find(c => c.key === view)?.name || '');
  const color = view => (view === 'auto' ? AUTO : view === 'grid' ? GRID : cams.find(c => c.key === view)?.color || AUTO);
  const range = () => { const s = ed.sel; return !ed.playing && s && Math.abs(s.b - s.a) > 0.05 ? [Math.min(s.a, s.b), Math.max(s.a, s.b)] : null; };

  function renderViews() {
    const pending = videos().filter(v => !v.ready && !v.error), bad = videos().filter(v => v.error);
    const list = cams.length ? [['auto', 'A', tr_('Zeigt immer die Person, die gerade spricht')], ['grid', 'G', tr_('Alle gleichzeitig')], ...cams.map((c, i) => [c.key, i < 9 ? String(i + 1) : '', ''])] : [];
    $('#vidViews').innerHTML = list.map(([v, k, tip]) => `<button class="btn sm" data-v="${esc(v)}" title="${esc(tip)}"><i style="background:${esc(color(v))}"></i><span translate="no">${esc(names(v))}</span>${k ? `<span class="kbd">${k}</span>` : ''}</button>`).join('');
    for (const b of $$('[data-v]', row)) b.onclick = () => { choose(b.dataset.v); b.blur(); };
    note = [
      ...pending.map(v => tr_(`Video von ${v.name} wird noch vorbereitet`)),
      ...bad.map(v => tr_(`Video von ${v.name} ist nicht nutzbar`)),
      ...(cams.length && !pending.length && !bad.length ? [tr_('Das Bild folgt jedem Schnitt in den Spuren und im Text.')] : []),
      ...(!cams.length && !pending.length && !bad.length ? [tr_('Zu den Videos liegt kein Ton mehr im Schnitt.')] : []),
    ].join(' · ');
    $('#vidExport').disabled = !cams.length;
    uiKey = '';
  }

  // ---------- Perspektive wechseln ----------
  const cuts = () => {
    const v = ed.edl.video = ed.edl.video || { cuts: [] };
    if (!v.inserts?.length) v.v = 1; // nichts aus älteren Versionen zu übernehmen
    return v.cuts;
  };
  const segAt = t => shotAt(segs, t);
  function add(t, view) { const a = anchorAt(ed.edl, t); if (a) cuts().push({ id: newId(), ...a, view }); }
  // Wechsel auf die Perspektive, die ohnehin schon läuft, sind überflüssig
  function tidy() {
    refresh();
    const drop = new Set(segs.filter((s, i) => s.cut && (i ? segs[i - 1].view : 'auto') === s.view).map(s => s.cut.id));
    if (drop.size) { ed.edl.video.cuts = cuts().filter(c => !drop.has(c.id)); refresh(); }
  }
  function edit(fn) { ed.snapshot(); fn(); tidy(); ed.touch(); ed.redraw(); }
  function choose(view) {
    const r = range();
    if (r) return setRange(r[0], r[1], view);
    const t = ed.playhead, s = segAt(t);
    if (!s || s.view === view) return;
    edit(() => { if (s.cut && t - s.a < 0.15) s.cut.view = view; else add(t, view); });
  }
  function setRange(a, b, view) {
    const after = segAt(b)?.view || 'auto', exact = segs.some(s => s.cut && Math.abs(s.a - b) < 0.02);
    edit(() => {
      const gone = new Set(segs.filter(s => s.cut && s.a >= a - 0.02 && s.a < b - 0.02).map(s => s.cut.id));
      ed.edl.video.cuts = cuts().filter(c => !gone.has(c.id));
      add(a, view);
      if (!exact && b < ed.total() - 0.05) add(b, after);
    });
  }
  const setSeg = (s, view) => edit(() => { if (s.cut) s.cut.view = view; else add(s.a, view); });
  const removeSeg = s => edit(() => { ed.edl.video.cuts = cuts().filter(c => c !== s.cut); });

  // ---------- Vorschau ----------
  function player(f) {
    let p = players.get(f.key);
    if (!p && f.image) {
      const el = new Image();
      p = { el, failed: false, image: true };
      el.onload = () => { if (!ed.playing) tick(); };
      el.onerror = () => { p.failed = true; };
      el.src = `/api/sessions/${sid}/${f.path}`;
      players.set(f.key, p);
    }
    if (!p) {
      const el = document.createElement('video');
      el.muted = true; el.playsInline = true; el.preload = 'auto';
      p = { el, failed: false };
      el.onseeked = el.onloadeddata = () => { if (!ed.playing) tick(); };
      el.onerror = () => { if (el.getAttribute('src') && !p.failed) { p.failed = true; toast(tr_('Dieser Browser kann das Video nicht abspielen.'), { error: true }); tick(); } };
      el.src = `/api/sessions/${sid}/${f.path}`;
      players.set(f.key, p);
    }
    return p;
  }
  const scene = t => sceneAt({ cams, shots, talk, inserts }, t);
  // Vorderstes Eingefügtes, das bei t wirklich zu sehen ist
  const shown = t => { const id = scene(t).findLast(s => s.insert)?.insert; return id && inserts.findLast(i => i.ins.id === id && t >= i.a && t < i.b); };
  function follow(p, target, playing) {
    const el = p.el;
    if (p.failed || p.image) return;
    if (!playing) {
      if (!el.paused) el.pause();
      if (!el.seeking && Math.abs(el.currentTime - target) > 0.015) el.currentTime = target;
      return;
    }
    const drift = el.currentTime - target;
    if (!el.seeking && Math.abs(drift) > 0.2) el.currentTime = target + 0.08; // etwas voraus, das Springen kostet Zeit
    else el.playbackRate = Math.abs(drift) > 0.03 ? 1 - Math.max(-0.12, Math.min(0.12, drift)) : 1;
    if (el.paused) el.play().catch(() => {});
  }
  function tick() {
    if (!open) return;
    if (dirty) { refresh(); migrate(); if (dirty) refresh(); }
    const t = ed.playhead, now = scene(t);
    const used = new Set();
    // Kameras, die gleich ins Bild kommen, laufen schon mit – so ist der Wechsel ohne Ruckler
    for (const s of now) if (s.file) { used.add(s.file.key); follow(player(s.file), s.t, ed.playing); }
    if (ed.playing) for (const s of scene(t + 1.2)) {
      if (!s.file || used.has(s.file.key)) continue;
      const cont = s.t - 1.2; // läuft die Datei schon vor ihrem Auftritt, dann mitlaufen lassen, sonst am Anfang bereitstellen
      used.add(s.file.key);
      follow(player(s.file), Math.max(0, cont), cont > 0);
    }
    for (const [key, p] of players) if (!used.has(key) && !p.image && !p.el.paused) p.el.pause();
    paint(t, now);
    const seg = segAt(t), shot = shotAt(shots, t), r = range(), ins = !!now.findLast(s => s.insert);
    cv.classList.toggle('editable', ins && !ed.playing);
    const key = [seg?.view, shot?.view, r ? 1 : 0, ins].join('|');
    if (key !== uiKey) {
      uiKey = key;
      for (const b of $$('[data-v]', row)) { b.classList.toggle('on', b.dataset.v === seg?.view); b.classList.toggle('live', !!shot?.auto && b.dataset.v === shot.view); }
      $('#vidNote').textContent = ins ? tr_('Eingefügtes im Bild ziehen zum Verschieben, an den Ecken für die Größe.') : note;
      $('#vidScope').textContent = tr_(r ? 'für die Auswahl' : 'ab der Abspielposition');
    }
    drawStrip();
  }
  function paint(t, now) {
    const h = Math.max(90, cv.clientHeight), H = Math.min(1080, Math.round(h * Math.min(2, devicePixelRatio || 1) / 2) * 2), W = Math.round(H * 16 / 18) * 2;
    let waiting = false;
    const frames = now.map(({ file, ...s }) => {
      const p = file && player(file);
      if (!p || p.failed) return { ...s, frame: null };
      if (p.image) {
        if (!p.el.naturalWidth) { waiting = true; return { ...s, frame: null }; }
        return { ...s, frame: { w: p.el.naturalWidth, h: p.el.naturalHeight, draw: (c, ...a) => c.drawImage(p.el, ...a) } };
      }
      if (p.el.readyState < 2) { waiting = true; return { ...s, frame: null }; }
      return { ...s, frame: { w: p.el.videoWidth, h: p.el.videoHeight, draw: (c, ...a) => c.drawImage(p.el, ...a) } };
    });
    if (waiting && cv.width === W && cv.height === H) return; // letztes Bild stehen lassen, bis das neue da ist
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    compose(g, W, H, frames, ed.session.name, fadeLevel({ fades, inserts }, t));
    drawHandles(W, H);
  }

  // ---------- Eingefügtes im Bild verschieben und in der Größe ändern ----------
  let hover = false, dragBox = null;
  // Das oberste eingefügte Bild oder Video an der Abspielposition: { x, f, box, r } in Bildpunkten der Zeichenfläche
  function active(W = cv.width, H = cv.height) {
    const t = ed.playhead, x = shown(t);
    if (!x) return null;
    const p = players.get('m' + x.m.id), f = { w: p?.el.naturalWidth || p?.el.videoWidth || x.m.width, h: p?.el.naturalHeight || p?.el.videoHeight || x.m.height };
    if (!f.w || !f.h) return null;
    const box = x.ins.box || fullBox();
    return { x, f, box, r: boxRect(box, f, W, H) };
  }
  // Ecken, auch wenn das Bild über den Rand hinausragt, immer greifbar
  function corners({ r }, W, H) {
    const pad = 9 * cv.height / Math.max(1, cv.clientHeight), X = v => Math.max(pad, Math.min(W - pad, v)), Y = v => Math.max(pad, Math.min(H - pad, v));
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => ({ sx, sy, x: X(sx < 0 ? r.x : r.x + r.w), y: Y(sy < 0 ? r.y : r.y + r.h) }));
  }
  function drawHandles(W, H) {
    const a = (hover || dragBox) && !ed.playing && active(W, H);
    if (!a) return;
    const k = H / Math.max(1, cv.clientHeight), c = corners(a, W, H);
    g.save();
    if (dragBox) { // Hilfslinien, sobald es genau mittig sitzt
      g.strokeStyle = GRID; g.lineWidth = 1.5 * k; g.beginPath();
      if (a.box.x === 0.5) { g.moveTo(W / 2, 0); g.lineTo(W / 2, H); }
      if (a.box.y === 0.5) { g.moveTo(0, H / 2); g.lineTo(W, H / 2); }
      g.stroke();
    }
    g.strokeStyle = INSERT; g.lineWidth = 1.5 * k; g.shadowColor = 'rgba(0,0,0,.6)'; g.shadowBlur = 3 * k;
    g.strokeRect(c[0].x, c[0].y, c[2].x - c[0].x, c[2].y - c[0].y);
    g.fillStyle = '#fff';
    for (const p of c) { g.beginPath(); g.arc(p.x, p.y, 5 * k, 0, 7); g.fill(); g.stroke(); }
    g.restore();
  }
  // Zeiger → Bildpunkt (das Bild kann in der Fläche Ränder haben)
  function pointAt(e) {
    const b = cv.getBoundingClientRect(), k = Math.min(b.width / cv.width, b.height / cv.height);
    return { x: (e.clientX - b.left - (b.width - cv.width * k) / 2) / k, y: (e.clientY - b.top - (b.height - cv.height * k) / 2) / k, k };
  }
  function boxHit(e) {
    const a = active();
    if (!a) return null;
    const p = pointAt(e), reach = (e.pointerType === 'touch' ? 24 : 14) / p.k;
    const corner = corners(a, cv.width, cv.height).find(c => Math.hypot(c.x - p.x, c.y - p.y) < reach);
    if (corner) return { a, p, corner };
    return p.x >= a.r.x && p.x <= a.r.x + a.r.w && p.y >= a.r.y && p.y <= a.r.y + a.r.h ? { a, p } : null;
  }
  cv.onpointermove = e => {
    if (dragBox) return;
    const hit = !ed.playing && boxHit(e);
    cv.style.cursor = !hit ? '' : hit.corner ? (hit.corner.sx === hit.corner.sy ? 'nwse-resize' : 'nesw-resize') : 'move';
    if (!hover) { hover = true; if (!ed.playing) tick(); }
  };
  cv.onpointerleave = () => { hover = false; if (!ed.playing) tick(); };
  cv.onpointerdown = e => {
    const hit = e.button === 0 && !ed.playing && boxHit(e);
    if (!hit) return;
    e.preventDefault();
    cv.setPointerCapture(e.pointerId);
    const { a: { x: { ins }, f, box, r }, p: p0, corner } = hit, before = ins.box, W = cv.width, H = cv.height, x0 = e.clientX, y0 = e.clientY;
    const snap = 12 / p0.k, round = v => Math.round(v * 10000) / 10000;
    let moved = false;
    const move = m => {
      if (!moved && Math.hypot(m.clientX - x0, m.clientY - y0) < 3) return;
      moved = true; dragBox = true;
      const p = pointAt(m);
      const free = m.ctrlKey || m.metaKey; // mit Strg ohne Einrasten
      let { x, y, s } = box;
      if (corner) {
        // Die gegenüberliegende Ecke bleibt stehen
        const ox = corner.sx < 0 ? r.x + r.w : r.x, oy = corner.sy < 0 ? r.y + r.h : r.y, dx = corner.sx * r.w, dy = corner.sy * r.h;
        let k = ((p.x - p0.x + dx) * dx + (p.y - p0.y + dy) * dy) / (dx * dx + dy * dy);
        // Einrasten, wenn eine gezogene Kante den Bildrand erreicht oder die Mitte auf der Bildmitte liegt. Wer weiterzieht, kommt darüber hinaus.
        const near = [[(corner.sx < 0 ? 0 : W) - ox, dx], [(corner.sy < 0 ? 0 : H) - oy, dy], [W - 2 * ox, dx], [H - 2 * oy, dy]]
          .map(([want, size]) => ({ k: want / size, d: Math.abs(want - size * k) })).filter(c => c.k > 0 && c.d < snap).sort((q, w) => q.d - w.d)[0];
        if (near && !free) k = near.k;
        k = Math.max(0.1 / s, Math.min(5 / s, k));
        s *= k; x = (ox + dx * k / 2) / W; y = (oy + dy * k / 2) / H;
      } else {
        const fit = (pos, size, full) => { // an Rand und Mitte einrasten
          const hits = [0, full - size, (full - size) / 2].map(v => ({ v, d: Math.abs(v - pos) })).sort((q, w) => q.d - w.d)[0];
          return !free && hits.d < snap ? hits.v : pos;
        };
        // Ein Rest bleibt immer im Bild, sonst wäre es nicht mehr zu greifen
        const keep = (pos, size, full) => Math.max(Math.min(full, size) * 0.2 - size, Math.min(full - Math.min(full, size) * 0.2, pos));
        x = (keep(fit(r.x + p.x - p0.x, r.w, W), r.w, W) + r.w / 2) / W; y = (keep(fit(r.y + p.y - p0.y, r.h, H), r.h, H) + r.h / 2) / H;
      }
      ins.box = { x: round(x), y: round(y), s: round(s) };
      tick();
    };
    const end = m => {
      cv.removeEventListener('pointermove', move); cv.removeEventListener('pointerup', end); cv.removeEventListener('pointercancel', end);
      dragBox = null;
      const next = ins.box;
      if (before) ins.box = before; else delete ins.box;
      if (moved && m.type === 'pointerup') setBox(ins, next); else tick();
    };
    cv.addEventListener('pointermove', move); cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
  };
  // Ebene: Die Spur entscheidet. Eingefügtes ohne eigene Spur merkt sich nur, ob es hinter der Kamera liegt.
  function moveLayer(s, back) {
    const { lane } = s, list = ed.edl.laneOrder;
    if (!lane) return edit(() => { const cur = ed.edl.video.inserts.find(i => i.id === s.ins.id); if (back) cur.back = true; else delete cur.back; });
    edit(() => laneTo(list, lane, back));
    ed.changed();
  }
  // Spur direkt über die oberste bzw. unter die unterste Kamera-Spur legen
  function laneTo(list, lane, back) {
    const ids = cams.map(c => list[c.li]);
    list.splice(list.indexOf(lane), 1);
    const at = ids.map(id => list.indexOf(id)).filter(i => i >= 0);
    list.splice(back ? Math.max(-1, ...at) + 1 : Math.min(list.length, ...at), 0, lane);
  }
  // Anteil, der mitten im Gespräch liegt
  const talking = (a, b) => talk.reduce((n, [x, y]) => n + Math.max(0, Math.min(b, y) - Math.max(a, x)), 0) / Math.max(0.01, b - a);
  // Vor 1.11 lag Eingefügtes immer vorn. Was über dem Gespräch gedacht war, behält das, seine Spur rückt dafür einmalig nach oben.
  function migrate() {
    const v = ed.edl.video;
    if (!v?.inserts?.length || v.v || !cams.length) return;
    v.v = 1;
    // Bilder, die über einer Musik liegen, folgen ihr ab jetzt samt Fades
    for (const i of inserts) {
      if (i.ins.sound || i.ins.follow || i.ins.box) continue;
      const m = musicAt(i.a, i.b);
      if (!m || covers(m, i.a, i.b) < 0.5 * Math.max(m.len, i.b - i.a) || talking(m.start, m.start + m.len) > 0.5) continue;
      i.ins.follow = m.src; delete i.ins.from; delete i.ins.to; dirty = true;
    }
    const up = new Set(inserts.filter(i => i.behind && i.lane && (i.ins.box || talking(i.a, i.b) > 0.5)).map(i => i.lane));
    for (const lane of up) laneTo(ed.edl.laneOrder, lane, false);
    if (up.size) ed.changed(); else ed.touch();
  }
  const setBox = (ins, box) => edit(() => { const cur = ed.edl.video.inserts.find(i => i.id === ins.id); if (cur) { if (box) cur.box = box; else delete cur.box; } });
  // Klein in der Ecke unten rechts, mit etwas Abstand zum Rand
  function cornerBox(m) {
    const s = 0.35, r = boxRect({ x: 0, y: 0, s }, { w: m.width || 16, h: m.height || 9 }, 16, 9);
    return { x: 1 - (r.w / 2 + 0.4) / 16, y: 1 - (r.h / 2 + 0.4) / 9, s };
  }

  // ---------- Kameraspur über der Zeitachse ----------
  let dragLine = null;
  function drawStrip() {
    if (strip.classList.contains('hidden') || !sc.offsetParent) return;
    $('.camlabel', strip).style.width = $('#heads').offsetWidth + 'px';
    const dpr = devicePixelRatio || 1, w = sc.clientWidth, h = sc.clientHeight;
    if (sc.width !== Math.round(w * dpr) || sc.height !== Math.round(h * dpr)) { sc.width = Math.round(w * dpr); sc.height = Math.round(h * dpr); }
    const c = sc.getContext('2d'), X = t => t * ed.pps - ed.scrollLeft;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    c.font = '600 11px system-ui, sans-serif'; c.textBaseline = 'middle'; c.textAlign = 'left';
    for (const s of shots) {
      const a = X(s.a), b = X(s.b);
      if (b < 0 || a > w) continue;
      const xa = Math.max(-4, a), xb = Math.min(w + 4, b);
      c.globalAlpha = s.auto ? 0.28 : 0.6;
      c.fillStyle = color(s.view);
      c.fillRect(xa, 3, Math.max(1, xb - xa - 1), h - 6);
      c.globalAlpha = 1;
      if (xb - xa > 46) {
        c.save(); c.beginPath(); c.rect(xa, 0, xb - xa - 6, h); c.clip();
        c.fillStyle = s.auto ? '#b9c0d0' : '#fff'; c.fillText(names(s.view), Math.max(xa, 0) + 7, h / 2 + 0.5); c.restore();
      }
    }
    for (const s of inserts) {
      const a = X(s.a), b = X(s.b);
      if (b < 0 || a > w) continue;
      const xa = Math.max(-4, a), xb = Math.min(w + 4, b);
      // Die Höhe zeigt, wie deutlich es zu sehen ist: schräg = weicher Übergang, nichts = die Kamera liegt davor
      const T = x => (x + ed.scrollLeft) / ed.pps, y = x => h - 3 - (h - 6) * insertLevel(s, Math.min(s.b, Math.max(s.a, T(x))));
      const solid = [];
      for (let x = xa; x < xb; x += 2) if (y(x) < h / 2) solid.push(x);
      c.save();
      c.beginPath(); c.roundRect(xa, 3, Math.max(2, xb - xa), h - 6, 5); c.clip();
      c.beginPath(); c.moveTo(xa, h - 3);
      for (let x = xa; x < xb; x += 2) c.lineTo(x, y(x));
      c.lineTo(xb, y(xb - 0.01)); c.lineTo(xb, h - 3); c.closePath();
      c.fillStyle = '#0b0e15'; c.fill(); c.fillStyle = INSERT; c.globalAlpha = 0.75; c.fill();
      c.restore();
      if (solid.length > 20) { c.save(); c.beginPath(); c.rect(xa, 0, solid[solid.length - 1] - xa - 6, h); c.clip(); c.fillStyle = '#1d1503'; c.fillText(s.m.name, Math.max(solid[0], 0) + 8, h / 2 + 0.5); c.restore(); }
    }
    c.fillStyle = '#fff';
    for (const s of segs) if (s.cut) { const x = X(s.a); if (x > -3 && x < w + 3) c.fillRect(Math.round(x) - 1, 1, 2.5, h - 2); }
    c.fillRect(Math.round(X(dragLine ?? ed.playhead)), 0, 1.5, h);
  }
  const timeAt = e => Math.max(0, Math.min(ed.total(), (e.clientX - sc.getBoundingClientRect().left + ed.scrollLeft) / ed.pps));
  const edgeAt = t => segs.filter(s => s.cut).map(s => ({ s, d: Math.abs(s.a - t) * ed.pps })).sort((a, b) => a.d - b.d).find(x => x.d < 7)?.s;
  // Eigenes Bild/Video unter dem Zeiger: Kante oder Fläche
  function insertHit(t) {
    const s = inserts.findLast(i => t > i.a - 5 / ed.pps && t < i.b + 5 / ed.pps && insertLevel(i, Math.max(i.a, Math.min(i.b, t))) > 0.02 || (t >= i.a && t < i.b && i.levels.some(l => t >= l.a && t <= l.b && l.v0 !== l.v1)));
    if (!s) return null;
    const px = Math.min(7, (s.b - s.a) * ed.pps / 4);
    return { s, part: s.ins.sound || s.ins.follow ? 'locked' : (t - s.a) * ed.pps < px ? 'a' : (s.b - t) * ed.pps < px ? 'b' : 'move' };
  }
  function insertDown(e, { s, part }) {
    const t0 = timeAt(e), x0 = e.clientX;
    let moved = false, a = s.a, b = s.b;
    const move = m => {
      if (!moved && Math.abs(m.clientX - x0) < 4) return;
      moved = true;
      if (part === 'locked') return;
      const t = timeAt(m), total = ed.total();
      if (part === 'a') a = Math.max(0, Math.min(t, s.b - 0.2));
      else if (part === 'b') b = Math.min(total, Math.max(t, s.a + 0.2));
      else { const d = Math.max(-s.a, Math.min(total - s.b, t - t0)); a = s.a + d; b = s.b + d; }
      dragLine = part === 'b' ? b : a;
      drawStrip();
    };
    const end = m => {
      sc.removeEventListener('pointermove', move); sc.removeEventListener('pointerup', end); sc.removeEventListener('pointercancel', end);
      dragLine = null;
      if (m.type === 'pointerup') {
        if (!moved) insertMenu(m.clientX, m.clientY, s);
        else if (part === 'locked') toast(tr_(s.ins.sound ? 'Dieses Video hängt an seiner Tonspur. Verschiebe oder kürze es dort.' : 'Dieses Bild folgt seiner Musik. Klick darauf, um es zu lösen.'));
        else { const k = insertAnchors(ed.edl, a, b); if (k) edit(() => Object.assign(s.ins, k)); }
      }
      drawStrip();
    };
    sc.addEventListener('pointermove', move); sc.addEventListener('pointerup', end); sc.addEventListener('pointercancel', end);
  }
  function insertMenu(x, y, s) {
    const music = musicAt(s.a, s.b);
    ed.contextMenu(x, y, [
      { title: `${s.m.name} · ${fmtTime(s.a, true)} – ${fmtTime(s.b, true)}` },
      { label: 'Hierher springen', icon: icon.play, action: () => ed.seek(s.a) },
      { label: 'Ganzes Bild', icon: icon.cam, disabled: !s.ins.box, action: () => setBox(s.ins, null) },
      { label: 'Klein über der Kamera', icon: icon.cam, action: () => { if (ed.playhead < s.a || ed.playhead >= s.b) ed.seek(s.a); setBox(s.ins, cornerBox(s.m)); if (s.behind) moveLayer(s, false); } },
      { label: s.behind ? 'Vor die Kamera' : 'Hinter die Kamera', icon: icon.back.replace('<svg', `<svg style="transform:rotate(${s.behind ? 90 : -90}deg)"`), action: () => moveLayer(s, !s.behind) },
      ...(s.ins.follow ? [{ label: 'Von der Musik lösen', icon: icon.wave, action: () => { const k = insertAnchors(ed.edl, s.a, s.b); if (k) edit(() => { delete s.ins.follow; Object.assign(s.ins, k); }); } }] : []),
      ...(!s.ins.follow && !s.ins.sound && music ? [{ label: 'An die Musik hängen', icon: icon.wave, action: () => edit(() => { s.ins.follow = music.src; delete s.ins.from; delete s.ins.to; }) }] : []),
      ...(s.m.hasAudio && !s.ins.sound ? [{ label: 'Ton des Videos dazunehmen', icon: icon.wave, action: () => withSound(s.ins, s.m, s.a) }] : []),
      '-',
      { label: s.ins.sound ? 'Bild entfernen (Ton bleibt)' : 'Entfernen', icon: icon.trash, danger: true, action: () => edit(() => { ed.edl.video.inserts = ed.edl.video.inserts.filter(i => i !== s.ins); }) },
    ]);
  }

  // Musik-Clip, der den Bereich am meisten überdeckt
  const covers = (c, a, b) => Math.max(0, Math.min(b, c.start + c.len) - Math.max(a, c.start));
  const musicAt = (a, b) => ed.edl.clips.filter(c => ed.edl.tracks[c.lane]?.kind === 'extra' && covers(c, a, b) > 0.01).sort((p, q) => covers(q, a, b) - covers(p, a, b))[0];

  // ---------- Eigenes Bild oder Video einfügen ----------
  // Musik, der ein neues Bild folgen soll: der markierte Musik-Clip an der Abspielposition, sonst die Musik in einer Gesprächspause
  function musicFor(t) {
    if (range()) return null;
    const on = ed.edl.clips.filter(c => ed.edl.tracks[c.lane]?.kind === 'extra' && c.start <= t + 0.01 && c.start + c.len > t);
    const c = on.find(c => ed.selClips.has(c.id)) || (!inTalk(talk, t) && on.sort((p, q) => q.len - p.len)[0]);
    return c && !(ed.edl.video?.inserts || []).some(i => i.follow === c.src || i.sound === c.src) ? c : null;
  }
  // Wohin? Auswahl, sonst die Lücke im Gespräch an der Abspielposition (dort läuft meist Musik), sonst ab der Abspielposition
  function target(t, len) {
    const r = range();
    if (r) return r;
    if (!inTalk(talk, t)) {
      let a = 0, b = ed.total();
      for (const [x, y] of talk) { if (y < t) a = Math.max(a, y); if (x > t) b = Math.min(b, x); }
      const music = ed.edl.clips.filter(c => ed.edl.tracks[c.lane]?.kind === 'extra' && c.start <= t + 0.01 && c.start + c.len > t).sort((p, q) => q.len - p.len)[0];
      if (music) return [Math.max(a, music.start), Math.min(b, music.start + music.len)];
      return [t, Math.min(b, t + len)];
    }
    return [t, Math.min(ed.total(), t + len)];
  }
  // Kann dieser Browser die Datei zeigen? → { kind, width, height, duration }
  function inspect(file) {
    const image = file.type.startsWith('image/'), url = URL.createObjectURL(file);
    return new Promise((resolve, reject) => {
      const el = image ? new Image() : document.createElement('video');
      const no = () => reject(new Error(tr_('Dieses Format kann der Browser nicht zeigen. Am sichersten sind MP4 (H.264), WebM, JPG und PNG.')));
      if (image && !IMAGES.includes(file.type)) return no();
      setTimeout(no, 15000);
      el.onerror = no;
      if (image) el.onload = () => resolve({ kind: 'image', width: el.naturalWidth, height: el.naturalHeight, duration: 0 });
      else { el.muted = true; el.preload = 'auto'; el.onloadeddata = () => (el.videoWidth && Number.isFinite(el.duration) ? resolve({ kind: 'video', width: el.videoWidth, height: el.videoHeight, duration: el.duration }) : no()); }
      el.src = url;
    }).finally(() => URL.revokeObjectURL(url));
  }
  let adding = false;
  async function insertFile(file, at = null) {
    if (!file || adding) return;
    adding = true;
    const label = $('#vidAdd span');
    let id = null;
    try {
      const info = await inspect(file);
      ({ id } = await api(`/api/sessions/${sid}/media`, { method: 'POST', body: { name: file.name, size: file.size, type: file.type } }));
      const PART = 6 * 1024 * 1024;
      for (let o = 0, seq = 0; o < file.size; o += PART, seq++) {
        label.textContent = tr_(`Lädt hoch … ${Math.floor(o / file.size * 100)} %`);
        for (let n = 0; ; n++) {
          try { await api(`/api/sessions/${sid}/media/${id}/chunk?seq=${seq}`, { method: 'POST', body: file.slice(o, o + PART) }); break; }
          catch (e) { if ((e.status && e.status < 500) || e.status === 507 || n >= 5) throw e; await new Promise(r => setTimeout(r, 1000 * 2 ** n)); }
        }
      }
      const m = await api(`/api/sessions/${sid}/media/${id}/end`, { method: 'POST', body: info });
      id = null;
      ed.session.media = [...(ed.session.media || []), m];
      if (dirty) refresh();
      const t = at ?? ed.playhead, tied = musicFor(t), music = tied || (!inTalk(talk, t) && !range() && musicAt(t, t + 0.05));
      const [a, b] = target(t, m.kind === 'image' ? 5 : m.duration);
      const ins = { id: newId(), media: m.id, ...(tied ? { follow: tied.src } : insertAnchors(ed.edl, a, b)) };
      if (!tied && !ins.from) return;
      const put = () => edit(() => { (ed.edl.video.inserts = ed.edl.video.inserts || []).push(ins); });
      cuts(); // legt edl.video an
      put();
      // Über Musik zählt nur das Bild. Sonst fragen, ob der Ton des Videos mitkommen soll.
      if (m.hasAudio && !music && await confirmDialog('Soll auch der Ton des Videos zu hören sein?', { ok: 'Mit Ton', cancel: 'Nur Bild' })) await withSound(ins, m, a);
    } catch (e) {
      if (id) api(`/api/sessions/${sid}/media/${id}`, { method: 'DELETE' }).catch(() => {});
      toast(e.message, { error: true, ms: 9000 });
    } finally { adding = false; label.textContent = tr_('Bild oder Video einfügen'); }
  }
  // Ton des Videos als eigene Spur anlegen, das Bild hängt danach an diesen Clips
  async function withSound(ins, m, a) {
    try {
      const t = await api(`/api/sessions/${sid}/media/${m.id}/sound`, { method: 'POST', body: { clientId: ed.clientId } });
      await ed.addSourceClip(t, null, a);
      const cur = (ed.edl.video?.inserts || []).find(i => i.id === ins.id);
      if (!cur) return;
      cur.sound = t.id; delete cur.follow; delete cur.from; delete cur.to;
      refresh();
      // Mitten im Gespräch soll es zu sehen sein: Spur über die Kameras legen
      const s = inserts.find(i => i.ins === cur);
      if (s?.behind && talking(s.a, s.b) > 0.5) { laneTo(ed.edl.laneOrder, s.lane, false); ed.changed(); }
      ed.touch(); ed.redraw();
    } catch (e) { toast(e.message, { error: true, ms: 9000 }); }
  }
  $('#vidAdd input').onchange = e => { insertFile(e.target.files[0]); e.target.value = ''; };
  for (const el of [row, strip]) {
    const drop = on => e => { if (![...e.dataTransfer.types].includes('Files')) return; e.preventDefault(); e.stopPropagation(); el.classList.toggle('dropping', on); };
    el.addEventListener('dragover', drop(true));
    el.addEventListener('dragleave', drop(false));
    el.addEventListener('drop', e => { drop(false)(e); if (e.dataTransfer.files[0]) insertFile(e.dataTransfer.files[0], el === strip ? timeAt(e) : null); });
  }

  sc.onpointermove = e => { const hit = dragLine == null && insertHit(timeAt(e)); if (hit) sc.style.cursor = hit.part === 'move' ? 'grab' : hit.part === 'locked' ? 'pointer' : 'ew-resize'; else if (dragLine == null) sc.style.cursor = edgeAt(timeAt(e)) ? 'ew-resize' : 'pointer'; };
  sc.onpointerdown = e => {
    if (e.button !== 0) return;
    const t0 = timeAt(e), edge = edgeAt(t0), x0 = e.clientX;
    let moved = false;
    sc.setPointerCapture(e.pointerId);
    const hit = insertHit(t0);
    if (hit) return insertDown(e, hit);
    const move = m => { if (edge && (moved || Math.abs(m.clientX - x0) > 3)) { moved = true; dragLine = timeAt(m); drawStrip(); } };
    const end = m => {
      sc.removeEventListener('pointermove', move); sc.removeEventListener('pointerup', end); sc.removeEventListener('pointercancel', end);
      dragLine = null;
      if (moved && m.type === 'pointerup') {
        const a = anchorAt(ed.edl, timeAt(m));
        if (a) edit(() => Object.assign(edge.cut, a));
      } else if (m.type === 'pointerup') menu(m.clientX, m.clientY, edge || segAt(t0));
      drawStrip();
    };
    sc.addEventListener('pointermove', move); sc.addEventListener('pointerup', end); sc.addEventListener('pointercancel', end);
  };
  function menu(x, y, s) {
    if (!s) return;
    ed.contextMenu(x, y, [
      { title: `${fmtTime(s.a, true)} – ${fmtTime(s.b, true)}` },
      ...['auto', 'grid', ...cams.map(c => c.key)].map(v => ({ label: names(v), icon: `<i class="sw" style="background:${esc(color(v))}"></i>`, disabled: v === s.view, action: () => setSeg(s, v) })),
      '-',
      { label: 'Hierher springen', icon: icon.play, action: () => ed.seek(s.a) },
      { label: 'Wechsel entfernen', icon: icon.trash, danger: true, disabled: !s.cut, action: () => removeSeg(s) },
    ]);
  }

  // ---------- Export: Bild rendert dieser Rechner, den Ton ergänzt der Server ----------
  let job = null, dlg = null;
  const opt = Object.assign({ height: 1080, q: 'std' }, (() => { try { return JSON.parse(localStorage.getItem('rb_vexport') || '{}'); } catch { return {}; } })());
  const rate = o => Math.round(RATE[o.q === 'high' ? 'high' : 'std'] * Math.pow(o.height / 1080, 1.7));
  const outTotal = () => Math.max(0, ...ed.edl.clips.filter(c => ed.edl.tracks[c.lane] && !ed.edl.tracks[c.lane].mute).map(c => c.start + c.len));
  function openExport() {
    if (dirty) refresh();
    if (!cams.length) return;
    if (!window.isSecureContext) return toast(tr_('Ohne HTTPS schaltet der Browser den Video-Encoder ab. Ruf dieselbe Adresse mit https:// statt http:// auf.'), { error: true, ms: 10000 });
    if (!window.VideoEncoder || !window.OffscreenCanvas) return toast(tr_('Dieser Browser kann kein Video exportieren. Nimm einen aktuellen Chrome, Edge oder Brave.'), { error: true, ms: 8000 });
    const best = Math.max(...cams.flatMap(c => c.videos.map(v => Math.min(v.width, v.height) || 720)));
    const sizes = [720, 1080, 2160].filter(h => h === 720 || h <= best * 1.01);
    const pick = sizes.includes(opt.height) ? opt.height : sizes[sizes.length - 1];
    const m = dlg = modal(`<h2>Video exportieren</h2><div class="col" style="gap:14px">
      <div class="row" style="gap:12px">
        <label class="field grow">Auflösung<select data-k="height">${sizes.map(h => `<option value="${h}" ${h === pick ? 'selected' : ''}>${h === 2160 ? '4K' : h + 'p'}</option>`).join('')}</select></label>
        <label class="field grow">Qualität<select data-k="q"><option value="std" ${opt.q !== 'high' ? 'selected' : ''}>Standard</option><option value="high" ${opt.q === 'high' ? 'selected' : ''}>Hoch</option></select></label>
      </div>
      <div class="muted" data-size></div>
      ${ed.exportTarget.html(true)}
      <div class="hint">Dein Rechner rendert das Bild, der Server ergänzt den Ton mit den Einstellungen aus „Exportieren“. Lass diesen Tab so lange offen, weiterschneiden kannst du trotzdem.</div>
      <div class="col hidden" data-prog style="gap:6px"><div class="row"><span data-step class="grow muted"></span><span data-pct class="mono"></span></div><div class="progress"><i></i></div><div class="muted" data-speed style="font-size:12.5px"></div></div>
      <div class="row" style="justify-content:flex-end;gap:8px"><button class="btn danger hidden" data-cancel>Abbrechen</button><button class="btn" data-x>Schließen</button><button class="btn primary" data-go>${icon.download}Export starten</button></div>
    </div>`);
    const read = () => ({ height: +$('[data-k=height]', m).value, q: $('[data-k=q]', m).value });
    const size = () => { $('[data-size]', m).textContent = tr_(`Länge ${fmtTime(outTotal())}, ungefähr ${fmtBytes((rate(read()) + 192e3) / 8 * outTotal())}`); };
    for (const s of $$('select[data-k]', m)) s.onchange = size;
    ed.exportTarget.wire(m);
    size();
    $('[data-x]', m).onclick = () => m.close();
    $('[data-cancel]', m).onclick = cancel;
    $('[data-go]', m).onclick = () => { Object.assign(opt, read()); try { localStorage.setItem('rb_vexport', JSON.stringify(opt)); } catch { /* privat */ } start(); };
    showJob();
  }
  async function start() {
    if (job) return;
    const total = outTotal();
    if (!(total > 0)) return toast(tr_('Keine Spuren mit Audio vorhanden.'), { error: true });
    const j = job = { p: 0, step: 'Vorbereiten …', at: 0 };
    showJob();
    try {
      const edl = JSON.parse(JSON.stringify(ed.edl)); // Stand von jetzt, spätere Schnitte ändern diesen Export nicht mehr
      const plan = { cams: buildCams(edl, ed.session), total, fps: FPS, height: opt.height, width: Math.round(opt.height * 16 / 9 / 2) * 2, bitrate: rate(opt), title: ed.session.name };
      plan.talk = talkRanges(plan.cams);
      plan.inserts = layerInserts(edl, resolveInserts(edl, ed.session.media), plan.cams, plan.talk);
      plan.fades = buildFades(edl, ed.sources, total, ed.exportFades, plan.inserts); // samt Ein-/Ausblenden aus den Ton-Einstellungen
      plan.shots = buildShots(edl, plan.cams, ed.sources, total).shots.map(({ a, b, view }) => ({ a, b, view }));
      const local = ed.download && await localSpace((plan.bitrate + 192e3) / 8 * total) ? `rb-export-${Date.now()}` : null;
      const { id } = await api(`/api/sessions/${sid}/render`, { method: 'POST', body: { edl } });
      j.id = id;
      if (j.cancelled) throw new Error('cancelled');
      const file = await new Promise((resolve, reject) => {
        j.reject = reject;
        const w = j.worker = new Worker('/js/video-export-worker.js', { type: 'module' });
        w.onerror = e => reject(new Error(e.message || 'Worker'));
        w.onmessage = ({ data: d }) => {
          if (d.type === 'start') { j.at = performance.now(); j.step = d.hw ? 'Bild wird gerendert (Hardware)' : 'Bild wird gerendert (Prozessor)'; }
          else if (d.type === 'progress') Object.assign(j, { p: Math.min(1, d.p), speed: recent(j, Math.min(1, d.p) * total), uploading: d.uploading, helpers: d.helpers, spent: d.spent });
          else if (d.type === 'mux') { j.p = 1; j.step = 'Ton wird dazugefügt'; }
          else if (d.type === 'done') resolve(d.file);
          else if (d.type === 'error') reject(new Error(d.message));
          showJob();
        };
        if (local) soundFor(j, id).then(url => w.postMessage({ type: 'sound', url }), reject);
        w.postMessage({ ...plan, local, base: `/api/sessions/${sid}/`, uploadUrl: `/api/sessions/${sid}/render/${id}` });
      });
      j.worker.terminate(); j.worker = null;
      if (local) {
        const a = document.createElement('a'), url = URL.createObjectURL(file);
        a.href = url; a.download = `${(ed.session.name || 'Video').replace(/[\\/:*?"<>|]+/g, ' ').trim()}.mp4`;
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 3600e3);
        api(`/api/sessions/${sid}/render/${id}`, { method: 'DELETE' }).catch(() => {});
        toast(tr_('Export fertig – der Download startet.'), { ms: 8000 });
        job = null; showJob();
        dlg?.close();
        return;
      }
      j.p = 1; j.step = 'Ton wird gemischt'; showJob();
      // Läuft gerade noch ein Ton-Export, danach anhängen
      for (;;) {
        if (j.cancelled) throw new Error('cancelled');
        try { await ed.startExport({ singleTracks: false, video: id }); break; }
        catch (e) { if (e.status !== 409) throw e; await new Promise(r => setTimeout(r, 3000)); }
      }
      job = null; showJob();
      dlg?.close();
    } catch (e) {
      j.worker?.terminate();
      job = null; showJob();
      if (j.id) api(`/api/sessions/${sid}/render/${j.id}`, { method: 'DELETE' }).catch(() => {});
      if (j.cancelled) toast(tr_('Export abgebrochen.'));
      else toast(tr_('Export fehlgeschlagen: ' + e.message), { error: true, ms: 10000 });
    }
  }
  // Reicht der private Speicher des Browsers für Bild und fertiges Video? Sonst läuft der Download über den Server.
  // Dateien früherer Exporte werden dabei aufgeräumt, sobald deren Download sicher vorbei ist.
  async function localSpace(bytes) {
    try {
      const dir = await navigator.storage.getDirectory();
      for await (const name of dir.keys()) if (/^rb-export-\d+/.test(name) && Date.now() - parseInt(name.slice(10), 10) > 3600e3) await dir.removeEntry(name).catch(() => {});
      const { quota = 0, usage = 0 } = await navigator.storage.estimate();
      return quota - usage > bytes * 2.3 + 50e6;
    } catch { return false; }
  }
  // Der Server mischt den Ton, während hier schon das Bild rendert
  async function soundFor(j, id) {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    for (;;) {
      if (j.cancelled) throw new Error('cancelled');
      try { await ed.postExport({ singleTracks: false, video: id, sound: true, download: true }); break; } catch (e) { if (e.status !== 409) throw e; await wait(3000); }
    }
    for (;;) {
      await wait(1500);
      if (j.cancelled) { api(`/api/sessions/${sid}/export`, { method: 'DELETE' }).catch(() => {}); throw new Error('cancelled'); }
      const s = await api(`/api/sessions/${sid}/export`).catch(() => null);
      if (!s) continue;
      if (s.sound !== id || s.state === 'done') return `/api/sessions/${sid}/render/${id}/sound`;
      if (s.state !== 'running') throw new Error(s.error || s.step);
    }
  }
  async function cancel() {
    if (!job || !await confirmDialog('Video-Export abbrechen?', { ok: 'Export abbrechen', cancel: 'Weiter exportieren', danger: true }) || !job) return;
    job.cancelled = true;
    job.reject?.(new Error('cancelled'));
  }
  // Tempo der letzten 20 Sekunden statt des Mittelwerts seit dem Start
  function recent(j, done) {
    const now = performance.now(), h = j.seen = j.seen || [{ t: j.at, done: 0 }];
    if (now - h[h.length - 1].t > 500) h.push({ t: now, done });
    while (h.length > 2 && now - h[1].t > 20000) h.shift();
    return (done - h[0].done) * 1000 / Math.max(1, now - h[0].t);
  }
  // Was kostet gerade die meiste Zeit?
  function slow({ uploading, spent: s }) {
    if (uploading > 0.3) return tr_('wartet überwiegend auf den Upload zum Server');
    const all = s ? s.read + s.draw + s.encode : 0;
    if (!all) return '';
    return tr_(s.read > all / 2 ? 'am längsten dauert das Lesen der Aufnahmen' : s.encode > all / 2 ? 'am längsten dauert das Encodieren' : '');
  }
  function showJob() {
    const pct = Math.floor((job?.p || 0) * 100);
    btn.innerHTML = icon.cam + `<span>${job ? `Video ${pct} %` : 'Video'}</span>`;
    const e = $('#vidExport');
    e.innerHTML = icon.download + `<span>${job ? `Video ${pct} %` : 'Video exportieren'}</span>`;
    const m = dlg;
    if (!m?.isConnected) return;
    $('[data-go]', m).disabled = !!job;
    for (const s of $$('select', m)) s.disabled = !!job;
    $('[data-prog]', m).classList.toggle('hidden', !job);
    $('[data-cancel]', m).classList.toggle('hidden', !job);
    $('[data-x]', m).textContent = job ? 'Im Hintergrund weiter' : 'Schließen';
    if (!job) return;
    const el = job.at ? (performance.now() - job.at) / 1000 : 0, rest = el > 8 && job.p > 0.01 && job.p < 1 ? el * (1 - job.p) / job.p : 0;
    $('[data-step]', m).textContent = tr_(job.step) + (rest ? ` · ${tr_(rest < 90 ? `noch ca. ${Math.max(5, Math.round(rest / 5) * 5)} s` : `noch ca. ${Math.ceil(rest / 60)} min`)}` : '');
    $('[data-speed]', m).textContent = el < 4 || !job.speed || job.p >= 1 ? '' : [tr_(`${job.speed.toFixed(1)}-fache Geschwindigkeit`), tr_(`${job.helpers} Abschnitte gleichzeitig`), slow(job)].filter(Boolean).join(' · ');
    $('[data-pct]', m).textContent = pct + ' %';
    $('.progress i', m).style.width = pct + '%';
  }
  addEventListener('beforeunload', e => { if (job) e.preventDefault(); });

  // ---------- Ein/Aus ----------
  function setOpen(v, remember = true) {
    open = v;
    if (remember) pref(v ? '1' : '0');
    btn.classList.toggle('on', v); btn.setAttribute('aria-pressed', String(v));
    row.classList.toggle('hidden', !v); strip.classList.toggle('hidden', !v);
    if (!v) for (const p of players.values()) p.el.pause();
    dirty = true;
    if (v) tick();
  }
  function showButton() { btn.classList.toggle('hidden', !usable()); if (open && !usable()) setOpen(false, false); }
  // Feste Größen. Bei „Groß“ macht der Detailbereich unten Platz, Spuren und Zeitachse bleiben immer sichtbar.
  function setSize(k, byUser = true) {
    row.dataset.size = k;
    for (const b of $$('[data-size]', row)) { b.classList.toggle('active', b.dataset.size === k); b.setAttribute('aria-pressed', String(b.dataset.size === k)); }
    if (!byUser) return;
    try { localStorage.setItem('rb_video_size', k); } catch { /* privat */ }
    if (k === 'l') ed.showList(false);
    window.dispatchEvent(new Event('resize')); // Zeitachse an die neue Höhe anpassen
  }
  for (const b of $$('#vidSize [data-size]')) b.onclick = () => { setSize(b.dataset.size); b.blur(); };
  setSize((() => { try { const k = localStorage.getItem('rb_video_size'); return SIZES.some(s => s[0] === k) ? k : 's'; } catch { return 's'; } })(), false);
  btn.onclick = () => { setOpen(!open); btn.blur(); };
  $('#vidExport').onclick = openExport;
  new ResizeObserver(() => { if (open && !ed.playing) tick(); }).observe(row);

  // Frisch aufgenommene Videos werden auf dem Server noch fertig verpackt
  async function waitReady() {
    if (!videos().some(v => !v.ready && !v.error)) return;
    await new Promise(r => setTimeout(r, 15000));
    try {
      const s = await api(`/api/sessions/${sid}`);
      ed.session.videos = s.videos;
      dirty = true; showButton(); if (!ed.playing) tick();
    } catch { /* nächster Versuch */ }
    waitReady();
  }
  showJob(); showButton();
  if (usable() && pref() !== '0') setOpen(true, false);
  waitReady();

  return {
    changed() { dirty = true; showButton(); },
    tick,
    onKey(e) {
      if (!open || !cams.length || e.ctrlKey || e.metaKey || e.altKey) return false;
      const k = e.key.toLowerCase(), v = k === 'a' ? 'auto' : k === 'g' ? 'grid' : /^[1-9]$/.test(k) ? cams[+k - 1]?.key : null;
      if (!v) return false;
      choose(v);
      return true;
    },
  };
}
