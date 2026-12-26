import { $, $$, esc, api, toast, fmtTime, fmtBytes, confirmDialog, promptDialog, openMenu, copyText, icon, logoHtml } from './common.js';
import { locale } from './i18n.js';
import { renderSetup, openSettings } from './settings-ui.js';

const brand = `${logoHtml}<span>Remote Booth</span>`;
$('#brand').innerHTML = brand;
$('#loginBrand').innerHTML = brand;
$('#newRoomBtn').innerHTML = icon.plus + 'Neuer Raum';

start();

async function start() {
  const cfg = await api('/api/config');
  if (cfg.setupRequired) { $('#setup').classList.remove('hidden'); renderSetup($('#setup'), { ...cfg, brandHtml: brand }); return; }
  if (!cfg.admin) {
    $('#login').classList.remove('hidden');
    $('#loginForm').onsubmit = async e => {
      e.preventDefault();
      try { await api('/api/login', { method: 'POST', body: { password: $('#pw').value } }); location.reload(); }
      catch (err) { toast(err.message, { error: true }); }
    };
    return;
  }
  $('#app').classList.remove('hidden');
  $('#settingsBtn').innerHTML = icon.settings;
  $('#settingsBtn').onclick = () => openSettings();
  if (!window.isSecureContext) {
    $('#hostInfo').innerHTML = '<a class="badge warn" title="Kamera, Mikrofon und Video-Export funktionieren nur über HTTPS. Der Browser warnt beim ersten Mal vor dem Zertifikat, das ist im Heimnetz in Ordnung.">Zu HTTPS wechseln</a>';
    $('#hostInfo a').href = `https://${location.host}/`;
  }
  $('#newRoom').onsubmit = async e => {
    e.preventDefault();
    await api('/api/rooms', { method: 'POST', body: { name: $('#roomName').value.trim() || 'Podcast' } });
    $('#roomName').value = '';
    toast('Raum angelegt');
    load();
  };
  load();
  setInterval(load, 10000);
}

async function load() {
  const [rooms, sessions] = await Promise.all([api('/api/rooms'), api('/api/sessions')]);
  renderRooms(rooms);
  renderSessions(sessions, rooms);
}

function renderRooms(rooms) {
  const box = $('#rooms');
  box.innerHTML = rooms.length ? rooms.map(r => `
    <div class="card room-card" data-id="${esc(r.id)}">
      <div class="row top"><h3 class="grow" translate="no">${esc(r.name)}</h3>${r.peers ? `<span class="badge ok"><span class="dot"></span>${r.peers} online</span>` : ''}
        <button class="btn sm icon ghost" data-a="more" title="Mehr">${icon.more}</button></div>
      <div class="row">
        <a class="btn primary grow" href="/r/${esc(r.id)}">Betreten</a>
        <button class="btn" data-a="copy" title="Einladungslink kopieren">${icon.link}Einladen</button>
      </div>
    </div>`).join('') : '<div class="card empty"><b>Noch kein Raum</b><span>Gib oben einen Namen ein und leg deinen ersten Raum an.</span></div>';
  for (const el of $$('.room-card', box)) {
    const room = rooms.find(r => r.id === el.dataset.id);
    const rename = async () => {
      const name = await promptDialog('Raum umbenennen', room.name);
      if (name) { await api(`/api/rooms/${room.id}`, { method: 'PATCH', body: { name } }); load(); }
    };
    const remove = async () => {
      if (await confirmDialog('Raum löschen? Der Einladungslink wird ungültig. Aufnahmen bleiben erhalten.', { ok: 'Löschen', danger: true })) {
        await api(`/api/rooms/${room.id}`, { method: 'DELETE' }); load();
      }
    };
    $('[data-a=copy]', el).onclick = async () => { await copyText(`${location.origin}/r/${room.id}`); toast('Einladungslink kopiert'); };
    $('[data-a=more]', el).onclick = e => openMenu(e.currentTarget, [
      { icon: icon.edit, label: 'Umbenennen', onClick: rename },
      '-',
      { icon: icon.trash, label: 'Raum löschen', danger: true, onClick: remove },
    ]);
  }
}

function renderSessions(sessions, rooms) {
  const box = $('#sessions');
  box.innerHTML = sessions.length ? sessions.map(s => {
    const { title, room } = sessionTitle(s, rooms);
    const dur = Math.max(0, ...s.tracks.map(t => (t.offset || 0) + (t.duration || 0)));
    const n = recTracks(s).length;
    const date = new Date(s.createdAt).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });
    return `<div class="sess" data-id="${esc(s.id)}">
      <div class="grow">
        <div class="t" translate="no">${esc(title)}</div>
        <div class="muted meta"><span translate="no">${esc([room, date, dur ? fmtTime(dur) : ''].filter(Boolean).join(' · '))}</span> · <span>${n === 1 ? '1 Spur' : n + ' Spuren'}</span></div>
      </div>
      ${sessionBadge(s)}
      <a class="btn" href="/edit/${esc(s.id)}" title="Bearbeiten">${icon.scissors}<span>Bearbeiten</span></a>
      <button class="btn icon ghost" data-a="more" title="Mehr">${icon.more}</button>
    </div>`;
  }).join('') : '<div class="empty"><b>Noch keine Aufnahmen</b><span>Sobald du in einem Raum aufnimmst, erscheint die Aufnahme hier.</span></div>';
  for (const el of $$('.sess', box)) {
    const s = sessions.find(x => x.id === el.dataset.id);
    $('[data-a=more]', el).onclick = e => openMenu(e.currentTarget, sessionMenu(s));
  }
}

const recTracks = s => s.tracks.filter(t => t.kind === 'rec');
const uploaded = t => t.ended && t.nextSeq >= (t.totalChunks || 0);

// Automatisch vergebene Namen („Raum – Datum“) wiederholen nur Raum und Datum → kürzen
function sessionTitle(s, rooms) {
  const room = rooms.find(r => r.id === s.roomId)?.name;
  if (room && s.name.startsWith(room + ' – ') && /^\d/.test(s.name.slice(room.length + 3))) return { title: room, room: '' };
  return { title: s.name, room: room && room !== s.name ? room : '' };
}

// Nur zeigen, was gerade Aufmerksamkeit braucht – fertige Aufnahmen bleiben ohne Hinweis
function sessionBadge(s) {
  const videos = s.videos || [];
  if (s.live) return '<span class="badge rec"><span class="dot pulse"></span>läuft</span>';
  if ([...recTracks(s), ...videos].some(t => !uploaded(t))) return '<span class="badge warn">Upload läuft</span>';
  if (videos.some(v => !v.ready && !v.error)) return '<span class="badge warn">Video wird vorbereitet</span>';
  return '';
}

function sessionMenu(s) {
  const base = `/api/sessions/${encodeURIComponent(s.id)}`;
  const tracks = recTracks(s), videos = s.videos || [];
  return [
    tracks.length && { title: 'Tonspuren herunterladen' },
    ...tracks.map(t => ({
      icon: icon.download, label: t.name, raw: true, href: `${base}/tracks/${encodeURIComponent(t.id)}/audio?download`,
      sub: fmtBytes(t.bytes) + (uploaded(t) ? '' : ' · Upload läuft'),
    })),
    videos.length && { title: 'Videos herunterladen' },
    ...videos.map(v => ({
      icon: icon.cam, label: v.name, raw: true, href: `${base}/videos/${encodeURIComponent(v.id)}/file?download`,
      sub: `${v.height}p · ${fmtBytes(v.size || v.bytes)}${v.ready ? '' : v.error ? ' · Rohdatei' : uploaded(v) ? ' · wird vorbereitet' : ' · Upload läuft'}`,
    })),
    (tracks.length || videos.length) && '-',
    { icon: icon.trash, label: 'Aufnahme löschen', danger: true, onClick: async () => {
      if (await confirmDialog('Aufnahme mit allen Spuren und Exporten endgültig löschen?', { ok: 'Löschen', danger: true })) {
        await api(base, { method: 'DELETE' }); load();
      }
    } },
  ];
}
