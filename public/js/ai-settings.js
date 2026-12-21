// KI-Einstellungen: Anbieter, Modell und eigener API-Schlüssel (für Transkription und für Kapitel/Vorschläge getrennt)
import { $, esc, api, toast, modal } from './common.js';
import { t } from './i18n.js';

const TASKS = {
  stt: { title: 'Transkription (Sprache zu Text)', hint: 'Gebraucht für das Transkript und die Textansicht. Das Audio der ausgewählten Spuren wird an diesen Anbieter gesendet.' },
  llm: { title: 'Text-KI (Kapitel und Schnittvorschläge)', hint: 'Bekommt nur den Text des Transkripts, kein Audio.' },
};

export async function openAiSettings({ onSaved } = {}) {
  let cfg;
  try { cfg = await api('/api/ai/config'); } catch (e) { return toast(e.message, { error: true }); }
  const block = kind => `<fieldset class="col st-group" data-kind="${kind}"><legend>${TASKS[kind].title}</legend>
      <p class="muted st-note">${TASKS[kind].hint}</p>
      <label class="field">Anbieter<select data-provider><option value="">Aus</option>${cfg[kind].providers.map(p =>
    `<option value="${p.id}" ${p.id === cfg[kind].provider ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
      <div class="col" data-more>
        <label class="field" data-urlrow>Adresse<input type="text" data-url value="${esc(cfg[kind].url)}" placeholder="http://192.168.1.10:8000/v1" spellcheck="false" autocapitalize="off"></label>
        <p class="muted st-note" data-urlrow>${kind === 'stt' ? 'Jeder Server mit OpenAI-Schnittstelle, z. B. ein eigener Whisper-Server.' : 'Jeder Server mit OpenAI-Schnittstelle, z. B. Ollama oder LM Studio.'}</p>
        <label class="field">API-Schlüssel<input type="password" data-key autocomplete="off" spellcheck="false"></label>
        <label class="field">Modell<input type="text" data-model list="ai-models-${kind}" value="${esc(cfg[kind].model)}" spellcheck="false" autocapitalize="off"></label>
        <datalist id="ai-models-${kind}"></datalist>
        <p class="muted st-note" data-note></p>
        <div class="row"><button type="button" class="btn sm" data-test>Speichern und testen</button><span class="muted grow" data-result style="font-size:12.5px"></span></div>
      </div>
    </fieldset>`;
  const m = modal(`<h2>KI-Einstellungen</h2>
    <div class="col" style="gap:18px">
      <p class="muted st-note">Alles hier ist optional. Du nutzt deinen eigenen Zugang; die Kosten rechnet der Anbieter direkt mit dir ab. Die Schlüssel bleiben auf deinem Server.</p>
      ${block('stt')}${block('llm')}
    </div>
    <div class="row" style="justify-content:flex-end;margin-top:16px;gap:8px"><button class="btn" data-x>Abbrechen</button><button class="btn primary" data-save>Speichern</button></div>`);
  m.querySelector('.modal').classList.add('settings');
  const root = kind => $(`[data-kind=${kind}]`, m);
  const prov = kind => cfg[kind].providers.find(p => p.id === $('[data-provider]', root(kind)).value);
  const loadModels = async kind => {
    try {
      const list = await api(`/api/ai/models/${kind}`);
      $('datalist', root(kind)).innerHTML = list.map(x => `<option value="${esc(x)}"></option>`).join('');
    } catch { /* Liste ist nur eine Hilfe */ }
  };
  const update = (kind, switched) => {
    const el = root(kind), p = prov(kind);
    $('[data-more]', el).classList.toggle('hidden', !p);
    if (!p) return;
    for (const u of el.querySelectorAll('[data-urlrow]')) u.classList.toggle('hidden', !p.custom);
    if (switched) { $('[data-model]', el).value = ''; $('[data-key]', el).value = ''; $('datalist', el).innerHTML = ''; $('[data-result]', el).textContent = ''; }
    $('[data-key]', el).placeholder = p.hasKey ? t('gespeichert – leer lassen, um ihn zu behalten') : p.custom ? t('nur falls nötig') : '';
    $('[data-model]', el).placeholder = p.model || '';
    $('[data-note]', el).textContent = kind === 'stt' && p.id === 'openai'
      ? 'OpenAI liefert genaue Wortzeiten nur mit whisper-1 und schaltet dieses Modell am 26.02.2027 ab. Danach nutzt Remote Booth gpt-transcribe; die Wortzeiten sind dann geschätzt und Schnitte im Text etwas ungenauer.'
      : kind === 'stt' && p.id === 'mistral' ? 'Mistral liefert nur Satzzeiten. Die Wortzeiten werden geschätzt, Schnitte im Text sind etwas ungenauer.' : '';
  };
  const body = () => Object.fromEntries(['stt', 'llm'].map(kind => {
    const el = root(kind);
    return [kind, { provider: $('[data-provider]', el).value, model: $('[data-model]', el).value, url: $('[data-url]', el).value, key: $('[data-key]', el).value }];
  }));
  const save = async only => {
    const b = body();
    cfg = await api('/api/ai/config', { method: 'PATCH', body: only ? { [only]: b[only] } : b });
    onSaved && onSaved(cfg);
  };
  for (const kind of ['stt', 'llm']) {
    const el = root(kind);
    $('[data-provider]', el).onchange = () => update(kind, true);
    update(kind);
    if (cfg[kind].ready) loadModels(kind);
    $('[data-test]', el).onclick = async () => {
      const btn = $('[data-test]', el), out = $('[data-result]', el);
      btn.disabled = true; out.textContent = 'Teste …'; out.style.color = '';
      try {
        await save(kind);
        $('[data-key]', el).value = ''; update(kind);
        loadModels(kind);
        await api(`/api/ai/test/${kind}`, { method: 'POST' });
        out.textContent = 'Funktioniert ✓'; out.style.color = 'var(--ok)';
      } catch (e) { out.textContent = e.message; out.style.color = '#ff8a96'; }
      btn.disabled = false;
    };
  }
  $('[data-x]', m).onclick = () => m.close();
  $('[data-save]', m).onclick = async () => {
    try { await save(); m.close(); toast('KI-Einstellungen gespeichert'); } catch (e) { toast(e.message, { error: true }); }
  };
}
