// Video im Editor (nur sichtbar, wenn die Aufnahme Videos hat): Vorschau, Perspektivwechsel und Export.
// Der Ton-Schnitt weiß davon nichts: Das Bild wird immer aus den Ton-Clips abgeleitet (siehe video-core.js).
import { $, $$, esc, api, toast, fmtTime, fmtBytes, modal, confirmDialog, icon } from './common.js';
import { t as tr_ } from './i18n.js';
import { buildCams, talkRange, camTime, anchorAt, buildShots, shotAt, camsFor, compose } from './video-core.js';

const FPS = 30;
const RATE = { std: 6e6, high: 12e6 }; // bei 1080p
const AUTO = '#8b93a7', GRID = '#4cc9f0';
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
      <div class="vid-h"><b>Perspektive</b> <span class="muted" id="vidScope"></span></div>
      <div class="vid-views" id="vidViews"></div>
      <div class="muted vid-note" id="vidNote"></div>
      <div class="grow"></div>
      <div class="row"><button class="btn sm primary" id="vidExport">${icon.download}<span>Video exportieren</span></button></div>
    </div>`;
  const strip = document.createElement('div');
  strip.className = 'camrow hidden'; strip.id = 'camRow';
  strip.innerHTML = '<div class="camlabel">Kamera</div><canvas id="camCv"></canvas><div class="ovpad"></div>';
  $('#ovrow').before(row);
  $('#ovrow').after(strip);
  const cv = $('#vidCv'), g = cv.getContext('2d', { alpha: false }), sc = $('#camCv');

  let open = false, dirty = true, cams = [], shots = [], segs = [], talk = [0, 0], uiKey = '';
  const players = new Map(); // Video-ID → { el, failed }
  const pref = v => { try { if (v === undefined) return localStorage.getItem('rb_video'); localStorage.setItem('rb_video', v); } catch { /* privat */ } return null; };
  const videos = () => ed.session.videos || [];

  // ---------- Datenstand ----------
  function refresh() {
    dirty = false;
    cams = buildCams(ed.edl, ed.session);
    talk = talkRange(cams);
    ({ segs, shots } = buildShots(ed.edl, cams, ed.sources, ed.total()));
    for (const [id, p] of players) if (!cams.some(c => c.videos.some(v => v.id === id))) { p.el.removeAttribute('src'); p.el.load(); players.delete(id); }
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
    $('#vidNote').textContent = [
      ...pending.map(v => tr_(`Video von ${v.name} wird noch vorbereitet`)),
      ...bad.map(v => tr_(`Video von ${v.name} ist nicht nutzbar`)),
      ...(cams.length && !pending.length && !bad.length ? [tr_('Das Bild folgt jedem Schnitt in den Spuren und im Text.')] : []),
      ...(!cams.length && !pending.length && !bad.length ? [tr_('Zu den Videos liegt kein Ton mehr im Schnitt.')] : []),
    ].join(' · ');
    $('#vidExport').disabled = !cams.length;
    uiKey = '';
  }

  // ---------- Perspektive wechseln ----------
  const cuts = () => ((ed.edl.video = ed.edl.video || { cuts: [] }).cuts);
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
  function player(v) {
    let p = players.get(v.id);
    if (!p) {
      const el = document.createElement('video');
      el.muted = true; el.playsInline = true; el.preload = 'auto';
      p = { el, failed: false };
      el.onseeked = el.onloadeddata = () => { if (!ed.playing) tick(); };
      el.onerror = () => { if (el.getAttribute('src') && !p.failed) { p.failed = true; toast(tr_('Dieser Browser kann das Video nicht abspielen.'), { error: true }); tick(); } };
      el.src = `/api/sessions/${sid}/videos/${v.id}/file`;
      players.set(v.id, p);
    }
    return p;
  }
  const visible = t => (!cams.length || t < talk[0] - 0.01 || t > talk[1] ? [] : camsFor(shotAt(shots, t)?.view, cams));
  function follow(p, target, playing) {
    const el = p.el;
    if (p.failed) return;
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
    if (dirty) refresh();
    const t = ed.playhead, now = visible(t);
    const used = new Set();
    // Kameras, die gleich ins Bild kommen, laufen schon mit – so ist der Wechsel ohne Ruckler
    const run = ed.playing ? [...new Set([...now, ...visible(t + 1.2)])] : now;
    for (const cam of run) {
      const x = camTime(cam, t);
      if (!x) continue;
      used.add(x.v.id);
      follow(player(x.v), x.t, ed.playing);
    }
    for (const [id, p] of players) if (!used.has(id) && !p.el.paused) p.el.pause();
    paint(t, now);
    const seg = segAt(t), shot = shotAt(shots, t), r = range();
    const key = [seg?.view, shot?.view, r ? 1 : 0].join('|');
    if (key !== uiKey) {
      uiKey = key;
      for (const b of $$('[data-v]', row)) { b.classList.toggle('on', b.dataset.v === seg?.view); b.classList.toggle('live', !!shot?.auto && b.dataset.v === shot.view); }
      $('#vidScope').textContent = tr_(r ? 'für die Auswahl' : 'ab der Abspielposition');
    }
    drawStrip();
  }
  function paint(t, now) {
    const h = Math.max(90, cv.clientHeight), H = Math.min(1080, Math.round(h * Math.min(2, devicePixelRatio || 1) / 2) * 2), W = Math.round(H * 16 / 18) * 2;
    let waiting = false;
    const frames = now.map(cam => {
      const x = camTime(cam, t), p = x && player(x.v);
      if (!p || p.failed) return { cam, frame: null };
      if (p.el.readyState < 2) { waiting = true; return { cam, frame: null }; }
      return { cam, frame: { w: p.el.videoWidth, h: p.el.videoHeight, draw: (c, ...a) => c.drawImage(p.el, ...a) } };
    });
    if (waiting && cv.width === W && cv.height === H) return; // letztes Bild stehen lassen, bis das neue da ist
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    compose(g, W, H, frames, ed.session.name);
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
    c.fillStyle = '#fff';
    for (const s of segs) if (s.cut) { const x = X(s.a); if (x > -3 && x < w + 3) c.fillRect(Math.round(x) - 1, 1, 2.5, h - 2); }
    c.fillRect(Math.round(X(dragLine ?? ed.playhead)), 0, 1.5, h);
  }
  const timeAt = e => Math.max(0, Math.min(ed.total(), (e.clientX - sc.getBoundingClientRect().left + ed.scrollLeft) / ed.pps));
  const edgeAt = t => segs.filter(s => s.cut).map(s => ({ s, d: Math.abs(s.a - t) * ed.pps })).sort((a, b) => a.d - b.d).find(x => x.d < 7)?.s;
  sc.onpointermove = e => { if (dragLine == null) sc.style.cursor = edgeAt(timeAt(e)) ? 'ew-resize' : 'pointer'; };
  sc.onpointerdown = e => {
    if (e.button !== 0) return;
    const t0 = timeAt(e), edge = edgeAt(t0), x0 = e.clientX;
    let moved = false;
    sc.setPointerCapture(e.pointerId);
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
      <div class="hint">Dein Rechner rendert das Bild, der Server ergänzt den Ton mit den Einstellungen aus „Exportieren“. Lass diesen Tab so lange offen, weiterschneiden kannst du trotzdem.</div>
      <div class="col hidden" data-prog style="gap:6px"><div class="row"><span data-step class="grow muted"></span><span data-pct class="mono"></span></div><div class="progress"><i></i></div></div>
      <div class="row" style="justify-content:flex-end;gap:8px"><button class="btn danger hidden" data-cancel>Abbrechen</button><button class="btn" data-x>Schließen</button><button class="btn primary" data-go>${icon.download}Export starten</button></div>
    </div>`);
    const read = () => ({ height: +$('[data-k=height]', m).value, q: $('[data-k=q]', m).value });
    const size = () => { $('[data-size]', m).textContent = tr_(`Länge ${fmtTime(outTotal())}, ungefähr ${fmtBytes((rate(read()) + 192e3) / 8 * outTotal())}`); };
    for (const s of $$('select', m)) s.onchange = size;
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
      plan.talk = talkRange(plan.cams);
      plan.shots = buildShots(edl, plan.cams, ed.sources, total).shots.map(({ a, b, view }) => ({ a, b, view }));
      const { id } = await api(`/api/sessions/${sid}/render`, { method: 'POST', body: { edl } });
      j.id = id;
      if (j.cancelled) throw new Error('cancelled');
      await new Promise((resolve, reject) => {
        j.reject = reject;
        const w = j.worker = new Worker('/js/video-export-worker.js', { type: 'module' });
        w.onerror = e => reject(new Error(e.message || 'Worker'));
        w.onmessage = ({ data: d }) => {
          if (d.type === 'start') { j.at = performance.now(); j.step = d.hw ? 'Bild wird gerendert (Hardware)' : 'Bild wird gerendert (Prozessor)'; }
          else if (d.type === 'progress') j.p = d.p;
          else if (d.type === 'done') resolve();
          else if (d.type === 'error') reject(new Error(d.message));
          showJob();
        };
        w.postMessage({ ...plan, videoUrl: `/api/sessions/${sid}/videos/*/file`, uploadUrl: `/api/sessions/${sid}/render/${id}` });
      });
      j.worker.terminate(); j.worker = null;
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
  async function cancel() {
    if (!job || !await confirmDialog('Video-Export abbrechen?', { ok: 'Export abbrechen', cancel: 'Weiter exportieren', danger: true }) || !job) return;
    job.cancelled = true;
    job.reject?.(new Error('cancelled'));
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
  function showButton() { btn.classList.toggle('hidden', !videos().length); }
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
      dirty = true; if (!ed.playing) tick();
    } catch { /* nächster Versuch */ }
    waitReady();
  }
  showJob(); showButton();
  if (videos().length && pref() !== '0') setOpen(true, false);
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
