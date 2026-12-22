// Optionale Helfer im Editor: Transkription, Textansicht, Pausen schneiden, Kapitel, Schnittvorschläge.
//
// Es gibt nur EINE Bearbeitung (die Clip-Liste des Editors). Der Text wird bei jeder Änderung neu daraus abgeleitet:
// Wörter gehören zur Originalaufnahme, sichtbar ist, was in einem Clip liegt. Ein Schnitt im Text ist ein normaler
// Schnitt auf den Spuren und umgekehrt – samt Rückgängig, Auswahl und Abspielposition.
// Jede Person hat ihre eigene Spur und wird einzeln transkribiert, deshalb werden Sprecher nie vermischt.
import { $, $$, esc, api, toast, fmtTime, modal, icon, copyText } from './common.js';
import { t as tr_, currentLang } from './i18n.js';
import { openAiSettings } from './ai-settings.js';

const norm = w => String(w).toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '');
const LANGS = [['', 'Automatisch erkennen'], ['de', 'Deutsch'], ['en', 'Englisch'], ['fr', 'Französisch'], ['es', 'Spanisch'], ['it', 'Italienisch'], ['nl', 'Niederländisch'], ['pl', 'Polnisch'], ['pt', 'Portugiesisch'], ['tr', 'Türkisch']];
const TYPES = { false_start: 'Versprecher', repeat: 'Wiederholung', filler: 'Füllwort', off_topic: 'Nebenbei' };

// ed: Zugriff auf den Editor (Zustand und Werkzeuge), siehe setupAssist-Aufruf in editor.js
export function setupAssist(ed) {
  const { sid } = ed;
  let cfg = null;
  let transcripts = {}, transcriptsAt = 0;
  let on = false, dirty = true;
  let words = [];      // Wörter in Anzeigereihenfolge
  let byTime = [];     // dieselben nach Startzeit
  let turns = [];      // Redebeiträge: { lane, spk, who, color, words }
  let els = [];        // Wort-Elemente (gleicher Index wie words)
  let echoes = 0, showEcho = false;
  let pick = null;     // Auswahl aus dem Text: { from, to, sel }
  let curEl = null, userScroll = 0;

  // ---------- Text aus den Clips ableiten ----------
  const speakerName = (tr, src, spk) => (spk == null ? tr.name : transcripts[src]?.speakers?.[spk] || `${tr.name} · ${tr_('Sprecher {n}', { n: spk + 1 })}`);

  function build() {
    dirty = false;
    if (!echoSet) findEcho();
    const lanes = [];
    for (const tr of ed.tracks) {
      const e = ed.edl.tracks[tr.id] || {};
      const list = [];
      if (!e.mute) for (const c of ed.clipIndex.get(tr.id) || []) {
        const T = transcripts[c.src]?.words;
        if (!T) continue;
        const a = c.in, b = c.in + c.len;
        let lo = 0, hi = T.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (T[mid][1] <= a) lo = mid + 1; else hi = mid; }
        for (let i = lo; i < T.length && T[i][0] < b; i++) {
          const m = (T[i][0] + T[i][1]) / 2;
          if (m < a || m >= b) continue;
          const s = c.start + Math.max(a, T[i][0]) - a, x = c.start + Math.min(b, T[i][1]) - a;
          list.push({ s, e: x, w: T[i][2], spk: T[i][3] ?? null, src: c.src, i, lane: tr.id, tr, clip: c, echo: echoSet.has(c.src + '|' + i), mute: !!e.env?.length && ed.envGainAt(e.env, (s + x) / 2) < 0.002 });
        }
      }
      list.sort((p, q) => p.s - q.s);
      list.forEach((w, k) => { w.prev = list[k - 1] || null; w.next = list[k + 1] || null; });
      if (list.length) lanes.push(list);
    }
    byTime = lanes.flat().sort((p, q) => p.s - q.s);
    echoes = byTime.filter(w => w.echo).length;
    turns = makeTurns(byTime.filter(w => showEcho || !w.echo));
    words = turns.flatMap(u => u.words);
    words.forEach((w, k) => { w.k = k; });
  }

  // Übersprechen: Hört ein Mikrofon die andere Person mit, steht derselbe Satz doppelt im Transkript.
  // Ausgeblendet wird ein Wort, wenn gleichzeitig eine andere Spur spricht und es dort dasselbe, lautere Wort gibt
  // oder es weit unter dem Pegel der sprechenden Person liegt. Verglichen werden die Originalaufnahmen,
  // damit sich die Zuordnung durch Schnitte nicht ändert.
  let echoSet = null;
  function findEcho() {
    echoSet = new Set();
    const all = [];
    let n = 0;
    for (const [id, T] of Object.entries(transcripts)) {
      const src = ed.sources.get(id);
      if (src?.t.kind !== 'rec' || !src.peaks.length) continue;
      n++;
      const list = T.words.map((w, i) => {
        let m = 0;
        for (let k = Math.floor(w[0] * src.pps); k < Math.min(src.peaks.length, Math.ceil(w[1] * src.pps)); k++) if (src.peaks[k] > m) m = src.peaks[k];
        return { id, i, s: w[0] + (src.t.offset || 0), e: w[1] + (src.t.offset || 0), n: norm(w[2]), db: 20 * Math.log10(Math.max(0.5, m) / 255) };
      });
      const s = list.map(w => w.db).sort((a, b) => a - b);
      const top = s.length ? s[Math.floor(s.length * 0.95)] : 0; // üblicher Pegel der Person, auch wenn sie wenig sagt
      for (const w of list) { w.rel = w.db - top; all.push(w); }
    }
    if (n < 2) return;
    all.sort((a, b) => a.s - b.s);
    all.forEach((w, i) => {
      for (let d = -1; d <= 1 && !w.echo; d += 2) for (let j = i + d; j >= 0 && j < all.length && Math.abs(all[j].s - w.s) < 1.2; j += d) {
        const o = all[j];
        if (o.id === w.id || o.echo) continue;
        const same = Math.abs(o.s - w.s) < 0.4 && w.n && o.n === w.n && (w.rel < o.rel - 5 || w.db < o.db - 10);
        const quiet = ((w.rel < -16 && o.rel > w.rel + 12) || w.db < o.db - 20) && Math.min(o.e, w.e) - Math.max(o.s, w.s) > 0;
        if (same || quiet) { w.echo = true; echoSet.add(w.id + '|' + w.i); break; }
      }
    });
  }

  // Redebeiträge bilden: Zwischenrufe unterbrechen den Satz des anderen nur in dessen Sprechpausen
  function makeTurns(list) {
    const open = new Map(), all = [];
    let lastStart = null;
    for (const w of list) {
      const key = w.lane + '|' + w.spk;
      let u = open.get(key);
      const last = u && u.words[u.words.length - 1];
      const gap = last ? w.s - last.e : 0;
      const interrupted = lastStart && lastStart !== u && lastStart.words[0].s > (u ? u.words[0].s : 0);
      if (!u || gap > 1.2 || (gap > 0.3 && interrupted)) {
        u = { lane: w.lane, spk: w.spk, tr: w.tr, src: w.src, words: [] };
        open.set(key, u); all.push(u); lastStart = u;
      }
      u.words.push(w);
    }
    all.sort((a, b) => a.words[0].s - b.words[0].s);
    const out = [];
    for (const u of all) {
      const p = out[out.length - 1], l = p && p.words[p.words.length - 1];
      const long = p && p.words.length > 70 && /[.!?…]$/.test(l.w);
      if (p && p.lane === u.lane && p.spk === u.spk && !long && u.words[0].s - l.e < 4) p.words.push(...u.words); else out.push(u);
    }
    for (const u of out) u.who = speakerName(u.tr, u.src, u.spk);
    return out;
  }

  // Schnittbereich für aufeinanderfolgende Wörter einer Spur: bis zum nächsten Wort, ohne Nachbarn anzuschneiden
  function rangeOf(first, last) {
    const a = Math.max(first.prev ? Math.min(first.s, first.prev.e) : 0, first.s - 0.03);
    const n = last.next;
    const b = n && n.s - last.e < 0.35 ? Math.max(last.e, n.s - 0.02) : last.e + 0.05;
    return [a, b];
  }
  // Auswahl in Abschnitte je Spur zerlegen (zusammenhängende Wörter)
  function runs(list) {
    const lanes = new Map();
    for (const w of list) { if (!lanes.has(w.lane)) lanes.set(w.lane, []); lanes.get(w.lane).push(w); }
    const out = [];
    for (const [lane, l] of lanes) {
      l.sort((p, q) => p.s - q.s);
      let first = l[0], last = l[0];
      for (const w of l.slice(1)) { if (last.next === w) last = w; else { out.push([lane, ...rangeOf(first, last)]); first = last = w; } }
      out.push([lane, ...rangeOf(first, last)]);
    }
    return out;
  }
  const othersTalking = (lane, a, b) => byTime.filter(w => w.lane !== lane && !w.echo && !w.mute && Math.min(w.e, b) - Math.max(w.s, a) > 0.04);

  // ---------- Textansicht ----------
  const view = $('#textView'), body = $('#tvBody');
  // Transkripte aus Versionen vor 1.4.2: Zeiten eigener Server und geschätzte Zeiten konnten weit daneben liegen
  const badTiming = T => !!T && !T.v && (T.approx || T.provider === 'custom');
  $('#tvOld').onclick = () => openTranscribe();
  function render() {
    if (dirty) build();
    const has = Object.keys(transcripts).length > 0;
    $('#tvEcho').classList.toggle('hidden', !echoes);
    $('#tvEcho').textContent = showEcho ? 'Übersprechen ausblenden' : `${echoes} Wörter Übersprechen ausgeblendet`;
    const missing = usedSources().filter(s => s.t.kind === 'rec' && !transcripts[s.t.id]);
    $('#tvMissing').classList.toggle('hidden', !has || !missing.length);
    $('#tvMissing').textContent = `Ohne Transkript: ${missing.map(s => s.t.name).join(', ')}`;
    $('#tvApprox').classList.toggle('hidden', !Object.values(transcripts).some(x => x.approx));
    $('#tvOld').classList.toggle('hidden', !usedSources().some(s => badTiming(transcripts[s.t.id])));
    if (!words.length) {
      els = [];
      body.innerHTML = `<div class="tv-empty"><h2>${has ? 'Kein Text in dieser Bearbeitung' : 'Noch kein Transkript'}</h2>
        <p class="muted">${has ? 'Die transkribierten Stellen sind herausgeschnitten oder stummgeschaltet.' : 'Transkribiere die Aufnahme, dann kannst du hier Wörter löschen und schneidest damit alle Spuren synchron. Jede Person steht mit eigenem Namen im Text.'}</p>
        ${has ? '' : `<button class="btn primary" data-go>${icon.mic}Transkribieren …</button>`}</div>`;
      const b = $('[data-go]', body); if (b) b.onclick = openTranscribe;
      return;
    }
    const top = body.scrollTop;
    const chapters = (ed.edl.markers || []).filter(m => m.chapter).sort((a, b) => a.t - b.t);
    let c = 0, end = 0;
    const html = [];
    for (const u of turns) {
      const t0 = u.words[0].s;
      while (c < chapters.length && chapters[c].t <= t0 + 0.05) html.push(`<h3 class="tv-ch" translate="no">${esc(chapters[c].label)}<small>${fmtTime(chapters[c++].t)}</small></h3>`);
      html.push(`<div class="tv-turn" translate="no" style="--c:${esc(u.tr.color)}"><div class="tv-who"><button data-lane="${esc(u.lane)}" data-src="${esc(u.src)}" data-spk="${u.spk ?? ''}">${esc(u.who)}</button><a data-t="${t0}">${fmtTime(t0)}</a></div><p>`);
      for (const w of u.words) {
        if (w.s - end >= 1 && end > 0) html.push(`<button class="tv-gap" data-a="${end}" data-b="${w.s}">${(w.s - end).toFixed(1)} s</button>`);
        end = Math.max(end, w.e);
        html.push(`<span class="w${w.mute ? ' mut' : ''}${w.echo ? ' echo' : ''}">${esc(w.w)} </span>`);
      }
      html.push('</p></div>');
    }
    body.innerHTML = html.join('');
    els = $$('.w', body);
    els.forEach((el, k) => { el._k = k; });
    curEl = null;
    body.scrollTop = top;
    paintSel();
    tick();
  }

  function paintSel() {
    if (!on) return;
    const s = ed.sel;
    const range = s && Math.abs(s.b - s.a) > 0.01 ? [Math.min(s.a, s.b), Math.max(s.a, s.b)] : null;
    if (pick && pick.sel !== s) pick = null;
    const lanes = range && !pick ? ed.selLaneSet() : null;
    let n = 0;
    els.forEach((el, k) => {
      const w = words[k], mid = (w.s + w.e) / 2;
      const hit = pick ? k >= pick.from && k <= pick.to : !!range && mid >= range[0] && mid <= range[1] && lanes.has(w.lane);
      if (hit) n++;
      if (hit !== !!el._sel) { el._sel = hit; el.classList.toggle('sel', hit); }
    });
    $('#tvCut').disabled = !range;
    $('#tvSolo').disabled = !n;
    $('#tvFix').disabled = n !== 1;
    $('#tvInfo').textContent = range ? (n === 1 ? '1 Wort' : `${n} Wörter`) + ` · ${(range[1] - range[0]).toFixed(1)} s` : '';
  }
  const selectedWords = () => words.filter((w, k) => els[k]?._sel);

  // Browser-Textauswahl (Maus, Tastatur, Touch) auf ganze Wörter übertragen und zur Auswahl des Editors machen
  function fromBrowserSelection() {
    const g = getSelection();
    if (!on || !g.rangeCount || g.isCollapsed) return;
    const r = g.getRangeAt(0);
    if (!body.contains(r.commonAncestorContainer)) return;
    const len = k => words[k].w.length;
    const before = k => { const n = els[k].firstChild; return r.comparePoint(n, len(k)) < 0 || (r.startContainer === n && r.startOffset >= len(k)); };
    const after = k => { const n = els[k].firstChild; return r.comparePoint(n, 0) > 0 || (r.endContainer === n && r.endOffset === 0); };
    let lo = 0, hi = els.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (before(m)) lo = m + 1; else hi = m; }
    const from = lo; hi = els.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (after(m)) hi = m; else lo = m + 1; }
    const to = lo - 1;
    if (to < from) return;
    if (pick && pick.from === from && pick.to === to && pick.sel === ed.sel) return;
    const rs = runs(words.slice(from, to + 1));
    const sel = { a: Math.min(...rs.map(x => x[1])), b: Math.max(...rs.map(x => x[2])), time: true };
    pick = { from, to, sel };
    ed.setSel(sel);
  }
  function clearSel() { pick = null; getSelection().removeAllRanges(); ed.setSel(null); }

  function cutSelection() {
    const s = ed.sel;
    if (!s) return;
    const a = Math.min(s.a, s.b), b = Math.max(s.a, s.b);
    const chosen = new Set(selectedWords());
    const lost = byTime.filter(w => !w.echo && !w.mute && !chosen.has(w) && (w.s + w.e) / 2 > a && (w.s + w.e) / 2 < b);
    getSelection().removeAllRanges(); pick = null;
    ed.deleteEdit('rippleAll');
    if (lost.length) toast(`Auch geschnitten, weil gleichzeitig gesprochen – ${[...new Set(lost.map(w => speakerName(w.tr, w.src, w.spk)))].join(', ')}: ${lost.length === 1 ? '1 Wort' : `${lost.length} Wörter`}. Rückgängig mit Strg+Z.`, { ms: 6000 });
  }
  function silenceSelection() {
    const list = selectedWords();
    if (!list.length) return;
    ed.snapshot();
    for (const [lane, a, b] of runs(list)) ed.removeRange(a, b, new Set([lane]), false);
    pick = null; getSelection().removeAllRanges(); ed.setSel(null);
    ed.changed(false);
    toast(list.length === 1 ? '1 Wort nur bei diesem Sprecher entfernt (Lücke bleibt)' : `${list.length} Wörter nur bei diesem Sprecher entfernt (Lücke bleibt)`);
  }
  async function fixWord() {
    const w = selectedWords()[0];
    if (!w) return;
    const text = prompt('Wort korrigieren (ändert nur den Text, nicht den Ton)', w.w);
    if (!text || !text.trim() || text.trim() === w.w) return;
    try {
      const r = await api(`/api/sessions/${sid}/transcripts/${w.src}`, { method: 'PATCH', body: { word: { i: w.i, text } } });
      transcriptsAt = r.at;
      transcripts[w.src].words[w.i][2] = text.replace(/\s+/g, ' ').trim();
      dirty = true; render();
    } catch (e) { toast(e.message, { error: true }); }
  }
  async function renameSpeaker(b) {
    const tr = ed.tracks.find(x => x.id === b.dataset.lane);
    if (b.dataset.spk === '') { await ed.renameTrack(tr); return; }
    const spk = +b.dataset.spk, name = prompt('Name des Sprechers', transcripts[b.dataset.src]?.speakers?.[spk] || '');
    if (name == null) return;
    try {
      const r = await api(`/api/sessions/${sid}/transcripts/${b.dataset.src}`, { method: 'PATCH', body: { speaker: { id: spk, name } } });
      transcriptsAt = r.at;
      const T = transcripts[b.dataset.src];
      T.speakers = { ...T.speakers, [spk]: name.trim() };
      dirty = true; render();
    } catch (e) { toast(e.message, { error: true }); }
  }

  // Wort unter dem Abspielkopf hervorheben und beim Abspielen mitlaufen
  function wordAt(t) {
    let lo = 0, hi = byTime.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (byTime[m].s <= t + 0.02) lo = m + 1; else hi = m; }
    for (let i = lo - 1; i >= Math.max(0, lo - 12); i--) if (byTime[i].k != null && t < byTime[i].e + 0.25) return byTime[i];
    return null;
  }
  function nearest(t) {
    let best = null;
    for (const w of words) { const d = t < w.s ? w.s - t : t > w.e ? t - w.e : 0; if (!best || d < best[0]) best = [d, w]; }
    return best && best[1];
  }
  function tick() {
    if (!on || dirty) return;
    const w = wordAt(ed.playhead), el = w ? els[w.k] : null;
    if (el === curEl) return;
    curEl?.classList.remove('cur');
    curEl = el;
    if (!el) return;
    el.classList.add('cur');
    if (ed.playing && performance.now() - userScroll > 2500) reveal(el);
  }
  function reveal(el) {
    const r = el.getBoundingClientRect(), v = body.getBoundingClientRect();
    if (r.top < v.top + 40 || r.bottom > v.bottom - 60) body.scrollTop += r.top - v.top - v.height * 0.35;
  }

  // Wechsel zwischen Spuren und Text: Stand, Auswahl, Abspielposition und laufende Wiedergabe bleiben
  function setMode(text) {
    if (on === text) return;
    on = text;
    try { localStorage.setItem('rb_view_' + sid, on ? 'text' : 'tracks'); } catch { /* privat */ }
    document.body.classList.toggle('text-mode', on);
    view.classList.toggle('hidden', !on);
    $('#modeTracks').classList.toggle('active', !on); $('#modeText').classList.toggle('active', on);
    $('#modeTracks').setAttribute('aria-pressed', String(!on)); $('#modeText').setAttribute('aria-pressed', String(on));
    const s = ed.sel, t = s ? Math.min(s.a, s.b) : ed.playhead;
    if (on) {
      render();
      const w = pick ? words[pick.from] : nearest(t);
      if (w && els[w.k]) reveal(els[w.k]);
    } else {
      getSelection().removeAllRanges();
      ed.reveal(t);
    }
  }

  $('#modeTracks').onclick = () => setMode(false);
  $('#modeText').onclick = () => setMode(true);
  $('#aiBtn').innerHTML = icon.wand + '<span>Assistent</span>';
  $('#aiBtn').onclick = () => {
    const r = $('#aiBtn').getBoundingClientRect();
    ed.contextMenu(r.left, r.bottom + 6, [
      { title: 'Alles optional' },
      { label: 'Pausen schneiden …', icon: icon.scissors, action: openGaps },
      { label: 'Transkribieren …', icon: icon.mic, action: openTranscribe },
      { label: 'Füllwörter finden …', icon: icon.chat, action: openFillers },
      { label: 'Schnittvorschläge der KI …', icon: icon.wand, action: openSuggestions },
      { label: 'Kapitel …', icon: icon.flag, action: openChapters },
      '-',
      { label: 'KI-Einstellungen …', icon: icon.settings, action: () => openAiSettings({ onSaved: c => { cfg = c; } }) },
    ]);
  };
  for (const b of $$('#textView .tv-bar button')) b.addEventListener('mousedown', e => e.preventDefault()); // Textauswahl behalten
  $('#tvCut').onclick = cutSelection;
  $('#tvSolo').onclick = silenceSelection;
  $('#tvFix').onclick = fixWord;
  $('#tvEcho').onclick = () => { showEcho = !showEcho; dirty = true; render(); };
  document.addEventListener('selectionchange', fromBrowserSelection);
  body.addEventListener('wheel', () => { userScroll = performance.now(); }, { passive: true });
  body.addEventListener('touchmove', () => { userScroll = performance.now(); }, { passive: true });
  body.addEventListener('click', e => {
    const who = e.target.closest('.tv-who button'), gap = e.target.closest('.tv-gap'), time = e.target.closest('.tv-who a'), el = e.target.closest('.w');
    if (who) return renameSpeaker(who);
    if (time) { clearSel(); return ed.seek(+time.dataset.t); }
    if (gap) {
      // Pause anwählen: etwas Luft bleibt stehen
      getSelection().removeAllRanges(); pick = null;
      return ed.setSel({ a: +gap.dataset.a + 0.15, b: +gap.dataset.b - 0.15, time: true });
    }
    if (!getSelection().isCollapsed) return;
    if (e.shiftKey && el && (pick || curEl)) return;
    if (ed.sel) clearSel();
    if (el) ed.seek(words[el._k].s);
  });

  // ---------- Transkription ----------
  const usedSources = () => { const ids = new Set((ed.edl.clips || []).map(c => c.src)); return [...ed.sources.values()].filter(s => ids.has(s.t.id)); };
  async function loadTranscripts() {
    const r = await api(`/api/sessions/${sid}/transcripts`);
    transcripts = r.tracks; transcriptsAt = r.at;
    dirty = true; echoSet = null;
    if (on) render();
  }
  const getCfg = async () => (cfg = cfg || await api('/api/ai/config'));
  // Fehlt die Einrichtung, führt der Weg direkt in die Einstellungen und danach zurück
  async function needAi(kind, again) {
    const c = await getCfg();
    if (c[kind].ready) return true;
    openAiSettings({ onSaved: n => { const was = cfg?.[kind].ready; cfg = n; if (!was && n[kind].ready) toast(kind === 'stt' ? 'Transkription ist eingerichtet' : 'Text-KI ist eingerichtet'); } });
    toast(kind === 'stt' ? 'Für die Transkription zuerst einen Anbieter einrichten.' : 'Für diese Funktion zuerst eine Text-KI einrichten.', { ms: 5000 });
    return false;
  }

  async function openTranscribe() {
    try { if (!await needAi('stt')) return; } catch (e) { return toast(e.message, { error: true }); }
    const p = cfg.stt.providers.find(x => x.id === cfg.stt.provider);
    const list = usedSources();
    if (!list.length) return toast('Keine Spur mit Audio vorhanden.', { error: true });
    let lang = ''; try { lang = localStorage.getItem('rb_stt_lang') || ''; } catch { /* privat */ }
    const m = modal(`<h2>Transkribieren</h2><div class="col" style="gap:14px">
      <div class="as-list">${list.map(s => {
    const T = transcripts[s.t.id], part = T && T.coverage < 0.6, short = T && (T.bytes !== s.t.bytes || part), old = short || badTiming(T);
    return `<div class="as-row"><label class="check grow"><input type="checkbox" data-id="${esc(s.t.id)}" ${s.t.kind === 'rec' && (!T || old) ? 'checked' : ''}><span><b translate="no">${esc(s.t.name)}</b> <span class="muted">${fmtTime(s.dur)}</span></span></label>
          ${T ? `<span class="badge ${old ? 'warn' : 'ok'}">${part ? `nur ${Math.round(T.coverage * 100)} % erkannt` : short ? 'unvollständig' : old ? 'ungenaue Zeiten' : 'transkribiert'}</span>` : ''}
          ${p.diarize ? `<label class="check muted" title="Für Aufnahmen, in denen mehrere Personen auf einer Spur sprechen"><input type="checkbox" data-multi="${esc(s.t.id)}">mehrere Sprecher</label>` : ''}</div>`;
  }).join('')}</div>
      <label class="field">Sprache<select data-lang>${LANGS.map(([c, n]) => `<option value="${c}" ${c === lang ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <div class="hint">Jede Spur wird einzeln erkannt, deshalb ist immer klar, wer spricht. ${p.diarize ? 'Sprechen mehrere Personen auf derselben Spur, wähle dort „mehrere Sprecher“.' : 'Sprechen mehrere Personen auf derselben Spur, können ElevenLabs, Deepgram und Mistral sie trennen.'}</div>
      <div class="hint">Das Audio wird an ${esc(p.name)} gesendet, Stille wird vorher entfernt. Erneutes Transkribieren überschreibt Korrekturen am Text, deine Schnitte bleiben.</div>
      <div class="row" style="justify-content:flex-end;gap:8px"><button class="btn" data-x>Abbrechen</button><button class="btn primary" data-go>Transkription starten</button></div></div>`);
    $('[data-x]', m).onclick = () => m.close();
    $('[data-go]', m).onclick = async () => {
      const tracks = $$('[data-id]:checked', m).map(x => ({ id: x.dataset.id, diarize: !!$(`[data-multi="${x.dataset.id}"]`, m)?.checked }));
      if (!tracks.length) return toast('Bitte mindestens eine Spur auswählen.', { error: true });
      const language = $('[data-lang]', m).value;
      try { localStorage.setItem('rb_stt_lang', language); } catch { /* privat */ }
      try { await api(`/api/sessions/${sid}/transcribe`, { method: 'POST', body: { tracks, language } }); } catch (e) { return toast(e.message, { error: true }); }
      m.close(); pollTranscribe();
    };
  }
  let pollTimer = null;
  async function pollTranscribe(initial = false) {
    clearTimeout(pollTimer);
    const chip = $('#aiJob');
    let j;
    try { j = await api(`/api/sessions/${sid}/transcribe`); } catch { pollTimer = setTimeout(pollTranscribe, 3000); return; }
    const running = j.state === 'running';
    chip.classList.toggle('hidden', !running);
    if (running) {
      $('span', chip).textContent = `Transkription ${Math.round(j.progress * 100)} %`;
      chip.title = j.step;
      pollTimer = setTimeout(pollTranscribe, 1200);
      return;
    }
    if (initial) return;
    if (j.state === 'idle') return toast('Transkription wurde unterbrochen (Server neu gestartet).', { error: true });
    await loadTranscripts().catch(e => toast(e.message, { error: true }));
    if (j.state === 'cancelled') return toast('Transkription abgebrochen.');
    if (j.state === 'error') return toast('Transkription fehlgeschlagen: ' + j.error, { error: true, ms: 10000 });
    if (j.failed?.length) return toast(`Nicht alle Spuren wurden transkribiert – ${j.failed[0].name}: ${j.failed[0].error}`, { error: true, ms: 10000 });
    const low = usedSources().filter(s => transcripts[s.t.id]?.coverage < 0.6);
    if (low.length) toast(`Bei „${low[0].t.name}“ hat der Anbieter nur ${Math.round(transcripts[low[0].t.id].coverage * 100)} % der Sprache erkannt. Hilft Wiederholen nicht, probiere eine feste Sprache oder ein anderes Modell.`, { error: true, ms: 12000 });
    else toast('Transkript fertig');
    setMode(true);
  }
  $('#aiJob button').onclick = () => api(`/api/sessions/${sid}/transcribe`, { method: 'DELETE' }).catch(e => toast(e.message, { error: true }));

  // ---------- Pausen schneiden (ohne KI, aus den Wellenformen) ----------
  function sourceThreshold(src) {
    if (src._thr == null) {
      const s = Uint8Array.from(src.peaks).sort(), q = p => 20 * Math.log10(Math.max(0.5, s[Math.min(s.length - 1, Math.floor(p * s.length))] || 0) / 255);
      const top = q(0.98);
      src._thr = Math.min(Math.max(q(0.1) + 8, top - 32, -46), top - 10);
      src._thrBytes = src.t.bytes;
    }
    return src._thr;
  }
  function findGaps({ lanes, min, keep, sens }) {
    const total = ed.edl.clips.reduce((x, c) => Math.max(x, c.start + c.len), 0);
    const N = Math.ceil(total * 100), loud = new Uint8Array(N);
    for (const tr of ed.tracks) {
      const e = ed.edl.tracks[tr.id] || {};
      if (e.mute) continue;
      for (const c of ed.clipIndex.get(tr.id) || []) {
        const i0 = Math.max(0, Math.floor(c.start * 100)), i1 = Math.min(N, Math.ceil((c.start + c.len) * 100));
        const src = ed.sources.get(c.src);
        if (!lanes.has(tr.id) || !src?.peaks.length) { loud.fill(1, i0, i1); continue; }
        const thr = 255 * Math.pow(10, (sourceThreshold(src) - sens) / 20);
        for (let i = i0; i < i1; i++) {
          if (loud[i]) continue;
          const v = src.peaks[Math.floor((c.in + i / 100 - c.start) * src.pps)] || 0;
          if (v > thr && !(e.env?.length && ed.envGainAt(e.env, i / 100) < 0.002)) loud[i] = 1;
        }
      }
    }
    const out = [];
    for (let i = 0; i < N;) {
      if (loud[i]) { i++; continue; }
      let j = i;
      // einzelne Knackser (unter 30 ms) beenden eine Pause nicht
      while (j < N) { if (!loud[j]) { j++; continue; } let k = j; while (k < N && loud[k] && k - j < 3) k++; if (k - j < 3 && k < N) j = k; else break; }
      const a = i / 100, b = j / 100;
      if (b - a >= min && b - a > keep + 0.05) out.push([a + (i ? keep / 2 : 0), b - (j < N ? keep / 2 : 0)]);
      i = Math.max(j, i + 1);
    }
    return out;
  }
  // Bereiche aus allen Spuren schneiden; Marker und Kapitel rücken mit
  function cutRanges(list) {
    const lanes = new Set(ed.edl.laneOrder);
    for (const [a, b] of [...list].sort((x, y) => y[0] - x[0])) {
      ed.removeRange(a, b, lanes, true);
      for (const m of ed.edl.markers) if (m.t > a) m.t = Math.max(a, m.t - (b - a));
      ed.shiftPlayhead(a, b);
    }
  }
  function openGaps() {
    if (!ed.edl.clips?.length) return toast('Keine Spur mit Audio vorhanden.', { error: true });
    const speech = ed.tracks.filter(tr => ed.edl.tracks[tr.id]?.kind === 'rec');
    const first = new Set((speech.length ? speech : ed.tracks).map(tr => tr.id));
    let pref = { min: 1, keep: 0.4, sens: 0 };
    try { pref = { ...pref, ...JSON.parse(localStorage.getItem('rb_gaps') || '{}') }; } catch { /* Vorgabe */ }
    const m = modal(`<h2>Pausen schneiden</h2><div class="col" style="gap:14px">
      <p class="muted st-note">Schneidet Stellen heraus, an denen niemand spricht. Alle Spuren bleiben synchron. Funktioniert ohne KI.</p>
      <label class="field"><span>Pausen ab <b data-o="min"></b></span><input type="range" data-k="min" min="0.4" max="4" step="0.1" value="${pref.min}"></label>
      <label class="field"><span>So viel Pause bleibt stehen: <b data-o="keep"></b></span><input type="range" data-k="keep" min="0" max="1.5" step="0.05" value="${pref.keep}"></label>
      <label class="field"><span>Empfindlichkeit für leise Stimmen: <b data-o="sens"></b></span><input type="range" data-k="sens" min="-12" max="12" step="1" value="${pref.sens}"></label>
      <div class="field">Sprecherspuren<div class="as-list">${ed.tracks.map(tr => `<label class="check as-row"><input type="checkbox" data-lane="${esc(tr.id)}" ${first.has(tr.id) ? 'checked' : ''}><span translate="no">${esc(tr.name)}</span></label>`).join('')}</div></div>
      <div class="hint">Wo Clips auf nicht ausgewählten Spuren liegen (z. B. Musik), wird nichts geschnitten.</div>
      <div class="as-sum" data-sum></div>
      <div class="row" style="justify-content:flex-end;gap:8px"><button class="btn" data-x>Abbrechen</button><button class="btn primary" data-go>Pausen schneiden</button></div></div>`);
    let gaps = [], timer = null;
    const read = () => { for (const k of ['min', 'keep', 'sens']) pref[k] = +$(`[data-k=${k}]`, m).value; };
    const update = () => {
      read();
      $('[data-o=min]', m).textContent = pref.min.toFixed(1) + ' s'; $('[data-o=keep]', m).textContent = pref.keep.toFixed(2) + ' s';
      $('[data-o=sens]', m).textContent = (pref.sens > 0 ? '+' : '') + pref.sens + ' dB';
      gaps = findGaps({ ...pref, lanes: new Set($$('[data-lane]:checked', m).map(x => x.dataset.lane)) });
      const sum = gaps.reduce((n, [a, b]) => n + b - a, 0);
      $('[data-sum]', m).textContent = gaps.length ? (gaps.length === 1 ? '1 Pause' : `${gaps.length} Pausen`) + ` · Aufnahme wird ${sum < 60 ? sum.toFixed(1) + ' s' : fmtTime(sum)} kürzer` : 'Keine Pausen gefunden';
      $('[data-go]', m).disabled = !gaps.length;
    };
    m.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(update, 60); });
    update();
    $('[data-x]', m).onclick = () => m.close();
    $('[data-go]', m).onclick = () => {
      clearTimeout(timer); update();
      if (!gaps.length) return;
      try { localStorage.setItem('rb_gaps', JSON.stringify(pref)); } catch { /* privat */ }
      ed.snapshot(); ed.setSel(null); cutRanges(gaps); ed.changed();
      m.close();
      toast(gaps.length === 1 ? '1 Pause geschnitten' : `${gaps.length} Pausen geschnitten`);
    };
  }

  // ---------- Vorschläge (Füllwörter ohne KI, Versprecher und Wiederholungen mit KI) ----------
  const FILL_DE = /^(ä+h+m*|ö+h+m*|ehm+|hm+)$/, FILL_EN = /^(u+h+m*|u+m+|erm+|er|hm+)$/;
  const isFiller = w => (/^en/i.test(transcripts[w.src]?.language || '') ? FILL_EN : FILL_DE).test(norm(w.w));
  const needText = () => { if (dirty) build(); if (words.some(w => !w.echo)) return true; toast('Dafür wird zuerst ein Transkript gebraucht.', { ms: 5000 }); openTranscribe(); return false; };
  function openFillers() {
    if (!needText()) return;
    const items = words.filter(w => !w.echo && !w.mute && isFiller(w)).map(w => ({ words: [w], type: 'filler', reason: '' }));
    if (!items.length) return toast('Keine Füllwörter gefunden.');
    reviewCuts('Füllwörter', items);
  }
  const textTurns = () => turns.map(u => ({ ...u, words: u.words.filter(w => !w.echo && !w.mute) })).filter(u => u.words.length);
  const uiLang = () => (currentLang() === 'de' ? 'de' : 'en');

  async function runJob(title, payload) {
    const { id } = await api('/api/ai/jobs', { method: 'POST', body: payload });
    let closed = false, finished = false;
    const m = modal(`<h2>${esc(title)}</h2><div class="col" style="gap:14px"><div class="muted" data-s>Die KI liest das Transkript …</div><div class="progress as-busy"><i></i></div>
      <div class="row" style="justify-content:flex-end"><button class="btn" data-x>Abbrechen</button></div></div>`, { onClose: () => { closed = true; if (!finished) api(`/api/ai/jobs/${id}`, { method: 'DELETE' }).catch(() => {}); } });
    $('[data-x]', m).onclick = () => m.close();
    try {
      for (let fails = 0; ;) {
        await new Promise(r => setTimeout(r, 1200));
        if (closed) return null;
        let j;
        try { j = await api(`/api/ai/jobs/${id}`); fails = 0; } catch (e) { if (e.status || ++fails > 10) throw e; continue; }
        if (closed) return null;
        if (j.state === 'error') throw new Error(j.error);
        if (j.state === 'cancelled') return null;
        if (j.state === 'done') return j.result;
        $('.progress i', m).style.width = Math.max(8, j.progress * 100) + '%';
      }
    } finally { finished = true; if (!closed) m.close(); }
  }

  async function openSuggestions() {
    if (!needText()) return;
    try {
      if (!await needAi('llm')) return;
      const us = textTurns();
      const res = await runJob('Schnittvorschläge der KI', { kind: 'suggestions', lang: uiLang(), lines: us.map(u => ({ t: u.words[0].s, who: u.who, text: u.words.map(w => w.w).join(' ') })) });
      if (!res) return;
      const items = [], used = new Set();
      for (const r of res) {
        const u = us[r.line], q = r.quote.split(/\s+/).map(norm).filter(Boolean);
        const list = u.words.filter(w => norm(w.w));
        if (!q.length) continue;
        for (let i = 0; i + q.length <= list.length; i++) {
          if (!q.every((x, k) => norm(list[i + k].w) === x) || used.has(list[i])) continue;
          const from = u.words.indexOf(list[i]), to = u.words.indexOf(list[i + q.length - 1]);
          const ws = u.words.slice(from, to + 1);
          if (ws.some(w => used.has(w))) break;
          ws.forEach(w => used.add(w));
          items.push({ words: ws, type: r.type, reason: r.reason });
          break;
        }
      }
      if (!items.length) return toast('Die KI hat nichts zum Schneiden gefunden.');
      reviewCuts('Schnittvorschläge der KI', items);
    } catch (e) { toast(e.message, { error: true, ms: 8000 }); }
  }

  const keyOf = w => `${w.lane}|${w.src}|${w.i}|${w.clip.id}`;
  function reviewCuts(title, items) {
    items.sort((a, b) => a.words[0].s - b.words[0].s);
    const ctx = it => {
      const f = it.words[0], l = it.words[it.words.length - 1], pre = [], post = [];
      for (let w = f.prev; w && pre.length < 5 && f.s - w.e < 6; w = w.prev) pre.unshift(w.w);
      for (let w = l.next; w && post.length < 5 && w.s - l.e < 6; w = w.next) post.push(w.w);
      return `${esc(pre.join(' '))} <del>${esc(it.words.map(w => w.w).join(' '))}</del> ${esc(post.join(' '))}`;
    };
    const m = modal(`<h2>${esc(title)}</h2><div class="col" style="gap:12px">
      <div class="row"><label class="check grow"><input type="checkbox" data-all checked>Alle auswählen</label><span class="muted" data-n></span></div>
      <div class="as-list as-cuts">${items.map((it, i) => {
    const w = it.words[0], [a, b] = rangeOf(w, it.words[it.words.length - 1]);
    it.solo = othersTalking(w.lane, a, b).length > 0;
    return `<div class="as-row"><input type="checkbox" data-i="${i}" checked aria-label="Auswählen"><button class="btn sm icon" data-play="${i}" title="Stelle anhören">${icon.play}</button>
        <div class="grow"><div class="as-meta"><b translate="no" style="color:${esc(w.tr.color)}">${esc(speakerName(w.tr, w.src, w.spk))}</b> <span class="mono">${fmtTime(w.s)}</span> <span>${TYPES[it.type]}</span>${it.solo ? ' <span class="badge" title="Jemand anderes spricht gleichzeitig. Es wird nur dieser Sprecher entfernt, die Zeit bleibt gleich.">überlappt</span>' : ''}</div>
        <div translate="no">${ctx(it)}</div>${it.reason ? `<div class="muted" translate="no" style="font-size:12px">${esc(it.reason)}</div>` : ''}</div></div>`;
  }).join('')}</div>
      <div class="row" style="justify-content:flex-end;gap:8px"><button class="btn" data-x>Abbrechen</button><button class="btn primary" data-go>Ausgewählte schneiden</button></div></div>`, { onClose: () => { if (ed.playing) ed.pause(); } });
    m.querySelector('.modal').classList.add('settings');
    const count = () => { const n = $$('[data-i]:checked', m).length; $('[data-n]', m).textContent = `${n} von ${items.length}`; $('[data-go]', m).disabled = !n; $('[data-all]', m).checked = n === items.length; };
    count();
    m.addEventListener('change', e => { if (e.target.matches('[data-all]')) for (const x of $$('[data-i]', m)) x.checked = e.target.checked; count(); });
    for (const b of $$('[data-play]', m)) b.onclick = () => { const w = items[+b.dataset.play].words; ed.setSel(null); ed.seek(Math.max(0, w[0].s - 1.5)); ed.playUntil(w[w.length - 1].e + 1.2); };
    $('[data-x]', m).onclick = () => m.close();
    $('[data-go]', m).onclick = () => {
      if (dirty) build();
      const now = new Map(byTime.map(w => [keyOf(w), w]));
      const ripple = [], solo = [];
      for (const x of $$('[data-i]:checked', m)) {
        const ws = items[+x.dataset.i].words.map(w => now.get(keyOf(w))).filter(Boolean);
        if (!ws.length) continue;
        for (const [lane, a, b] of runs(ws)) (othersTalking(lane, a, b).length ? solo : ripple).push([a, b, lane]);
      }
      if (!ripple.length && !solo.length) { m.close(); return toast('Diese Stellen gibt es in der Bearbeitung nicht mehr.', { error: true }); }
      ed.snapshot(); ed.setSel(null);
      for (const [a, b, lane] of solo) ed.removeRange(a, b, new Set([lane]), false);
      const merged = [];
      for (const [a, b] of ripple.sort((p, q) => p[0] - q[0])) { const l = merged[merged.length - 1]; if (l && a <= l[1]) l[1] = Math.max(l[1], b); else merged.push([a, b]); }
      cutRanges(merged);
      ed.changed();
      m.close();
      const n = ripple.length + solo.length;
      toast(n === 1 ? '1 Stelle geschnitten' : `${n} Stellen geschnitten`);
    };
  }

  // ---------- Kapitel ----------
  function openChapters() {
    const get = () => ed.edl.markers.filter(x => x.chapter).sort((a, b) => a.t - b.t);
    const m = modal(`<h2>Kapitel</h2><div class="col" style="gap:14px">
      <p class="muted st-note">Kapitel stehen im Editor als Marker, wandern bei Schnitten mit und werden beim Export in die MP3 geschrieben (sichtbar in vielen Podcast-Apps).</p>
      <div class="as-list" data-list></div>
      <div class="row wrap"><button class="btn sm" data-add>${icon.plus}Kapitel bei ${fmtTime(ed.playhead)}</button><button class="btn sm" data-ai>${icon.wand}Von der KI setzen lassen</button><button class="btn sm" data-copy>Als Text kopieren</button></div>
      <div class="row" style="justify-content:flex-end"><button class="btn primary" data-x>Fertig</button></div></div>`);
    const list = $('[data-list]', m);
    const show = () => {
      const cs = get();
      $('[data-copy]', m).disabled = !cs.length;
      list.innerHTML = cs.map((c, i) => `<div class="as-row"><a class="mono" data-go="${i}">${fmtTime(c.t)}</a><input type="text" class="grow" data-i="${i}" maxlength="80" aria-label="Titel des Kapitels"><button class="btn sm icon" data-del="${i}" title="Entfernen">${icon.x}</button></div>`).join('') || '<div class="muted" style="padding:10px">Noch keine Kapitel.</div>';
      for (const x of $$('[data-i]', list)) { x.value = cs[+x.dataset.i].label; x.onchange = () => { const v = x.value.trim(); if (!v) { x.value = cs[+x.dataset.i].label; return; } ed.snapshot(); cs[+x.dataset.i].label = v; ed.changed(false); }; }
      for (const x of $$('[data-del]', list)) x.onclick = () => { ed.snapshot(); const c = cs[+x.dataset.del]; ed.edl.markers = ed.edl.markers.filter(y => y !== c); ed.changed(false); show(); };
      for (const x of $$('[data-go]', list)) x.onclick = () => ed.seek(cs[+x.dataset.go].t);
    };
    show();
    $('[data-x]', m).onclick = () => m.close();
    $('[data-add]', m).onclick = () => {
      ed.snapshot();
      ed.edl.markers.push({ t: ed.playhead, label: tr_('Kapitel {n}', { n: get().length + 1 }), chapter: true });
      ed.edl.markers.sort((a, b) => a.t - b.t);
      ed.changed(false); show();
    };
    $('[data-copy]', m).onclick = async () => { if (await copyText(get().map(c => `${fmtTime(c.t)} ${c.label}`).join('\n'))) toast('Kapitel kopiert'); };
    $('[data-ai]', m).onclick = async () => {
      m.close();
      if (!needText()) return;
      try {
        if (!await needAi('llm')) return;
        const at = JSON.stringify(ed.edl.clips);
        const res = await runJob('Kapitel', { kind: 'chapters', lines: textTurns().map(u => ({ t: u.words[0].s, who: u.who, text: u.words.map(w => w.w).join(' ') })) });
        if (!res) return;
        if (at !== JSON.stringify(ed.edl.clips)) return toast('Die Bearbeitung hat sich inzwischen geändert. Bitte die Kapitel noch einmal setzen lassen.', { error: true, ms: 7000 });
        ed.snapshot();
        ed.edl.markers = ed.edl.markers.filter(x => !x.chapter).concat(res.map((c, i) => ({ t: i ? c.t : 0, label: c.title, chapter: true }))).sort((a, b) => a.t - b.t);
        ed.changed(false);
        toast(res.length === 1 ? '1 Kapitel gesetzt' : `${res.length} Kapitel gesetzt`);
        openChapters();
      } catch (e) { toast(e.message, { error: true, ms: 8000 }); }
    };
  }

  // ---------- Start ----------
  let wantText = false; try { wantText = localStorage.getItem('rb_view_' + sid) === 'text'; } catch { /* privat */ }
  loadTranscripts().catch(e => toast(e.message, { error: true })).finally(() => { if (wantText) setMode(true); });
  pollTranscribe(true);

  return {
    get textMode() { return on; },
    // Bearbeitung geändert (egal in welcher Ansicht, auch Rückgängig oder anderes Gerät)
    changed() { dirty = true; if (on) render(); },
    tick, paintSel,
    // Text zu einer Stelle blättern (Klick in die Übersicht)
    show(t) { const w = on && !dirty && nearest(t); userScroll = 0; if (w && els[w.k]) reveal(els[w.k]); },
    checkRemote(r) { if ((r.transcriptsAt || 0) > transcriptsAt) loadTranscripts().catch(() => {}); },
    // true = Taste ist erledigt
    onKey(e) {
      const mod = e.ctrlKey || e.metaKey;
      if ((e.key === 't' || e.key === 'T') && !mod && !e.altKey) { setMode(!on); return true; }
      if (!on) return false;
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); if (mod || e.altKey) silenceSelection(); else cutSelection(); return true; }
      if (e.key === 'Escape') { clearSel(); return true; }
      if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); const r = document.createRange(); r.selectNodeContents(body); const g = getSelection(); g.removeAllRanges(); g.addRange(r); return true; }
      return false;
    },
  };
}
