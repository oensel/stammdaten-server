// Kopie aus judo-common 0.4.1 (Commit f6edde2), design/benutzermenue.js – nicht hier ändern, Änderungen nur in judo-common.
/* Benutzer-Menü oben rechts, gleich in allen Apps des Verbunds (Kyu-Manager Pro, Dojo Master Pro, Hajime Pro).
   Framework-frei, ohne Abhängigkeiten: läuft in Vite und als roh ausgeliefertes <script type="module">.
   Aussehen: benutzermenue.css (Hell/Dunkel über html[data-theme]). Alle Nutzerdaten werden escaped.

   Verwendung:
     import { benutzermenueEinrichten } from '.../judo-common/design/benutzermenue.js';
     const menue = benutzermenueEinrichten(document.getElementById('benutzermenue'), {
       name: 'Bastian Haas', rolle: 'Trainer + Prüfer',
       vereine: [{ id: 'v1', name: 'Judo Club Senden', deaktiviert: false, hinweis: '' }], verein: 'v1',
       vereinsname: 'Judo Club Senden',   // optional: Text im Knopf, wenn er nicht aus vereine/verein folgt (z.B. „Super-Admin“)
       apps: [{ schluessel, name, url }], app: 'hajime-pro',
       appVerein: '<uuid>',               // Stammdaten-ID des aktiven Vereins: geht beim App-Wechsel als ?verein= mit
       eintraege: [{ id: 'nachrichten', text: 'Nachrichten', symbol: 'nachricht', zaehler: 3 }],
       onVerein(id) {}, onApp(app) {}, onKonto() {}, onAbmelden() {}, onEintrag(id) {},
     });
     menue.aktualisieren({ ...neueDaten });   // z.B. neuer Zähler
*/

const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
export const SYMBOL = {
  verein: svg('<path d="M4 21V9l8-5 8 5v12"/><path d="M9 21v-6h6v6"/>'),
  runter: svg('<path d="M6 9l6 6 6-6"/>'),
  konto: svg('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>'),
  abmelden: svg('<path d="M9 4H5v16h4"/><path d="M16 8l4 4-4 4M20 12H9"/>'),
  nachricht: svg('<path d="M4 5h16v11H8l-4 4z"/>'),
};

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);

/** HTML des Menüs (rein, testbar). d = Daten wie bei benutzermenueEinrichten. */
export function benutzermenueHtml(d) {
  if (!d || !d.name) return '';
  const vereine = Array.isArray(d.vereine) ? d.vereine : [];
  const aktiv = vereine.find((v) => String(v.id) === String(d.verein));
  const vname = esc(d.vereinsname || (aktiv && aktiv.name) || '');
  const name = esc(d.name);
  const opt = (wert, text, sel, aus, titel) =>
    `<option value="${esc(wert)}"${sel ? ' selected' : ''}${aus ? ' disabled' : ''}${titel ? ` title="${esc(titel)}"` : ''}>${esc(text)}</option>`;
  const apps = (d.apps || []).filter((a) => a && a.schluessel && a.url);
  const zaehler = (n) => (n ? `<span class="jbm-zaehler">${esc(n > 99 ? '99+' : n)}</span>` : '');
  const gesamt = (d.eintraege || []).reduce((s, e) => s + (Number(e.zaehler) || 0), 0);
  const unter = [d.rolle, vname ? (d.vereinsname || (aktiv && aktiv.name)) : ''].filter(Boolean).map(esc).join(' · ');
  return `<button type="button" class="jbm-knopf" aria-haspopup="menu" aria-expanded="false" title="Konto">${SYMBOL.verein.replace('<svg', '<svg class="jbm-vi"')}<span class="jbm-text"><span class="jbm-oben">${vname || name}</span>${vname ? `<span class="jbm-unten">${name}</span>` : ''}</span>${zaehler(gesamt)}${SYMBOL.runter}</button>
  <div class="jbm-menue" role="menu"><div class="jbm-kopf">${name}<small>${unter}</small></div>
    ${vereine.length > 1 ? `<label class="jbm-feld"><small>Verein</small><select data-jbm="verein" aria-label="Verein">${vereine.map((v) => opt(v.id, v.name || v.id, String(v.id) === String(d.verein), v.deaktiviert && String(v.id) !== String(d.verein), v.hinweis)).join('')}</select></label>` : ''}
    ${apps.length > 1 ? `<label class="jbm-feld"><small>App</small><select data-jbm="app" aria-label="App">${apps.map((a) => opt(a.schluessel, a.name || a.schluessel, a.schluessel === d.app)).join('')}</select></label>` : ''}
    ${(d.eintraege || []).map((e) => `<button type="button" role="menuitem" data-jbm="eintrag" data-id="${esc(e.id)}">${SYMBOL[e.symbol] || SYMBOL.konto}<span>${esc(e.text)}</span>${zaehler(e.zaehler)}</button>`).join('')}
    <button type="button" role="menuitem" data-jbm="konto">${SYMBOL.konto}<span>Mein Konto</span></button>
    <button type="button" role="menuitem" data-jbm="abmelden">${SYMBOL.abmelden}<span>Abmelden</span></button></div>`;
}

/** Menü in die Hülle (beliebiges Element) zeichnen und bedienbar machen. Rückgabe: { aktualisieren(daten), schliessen() } */
export function benutzermenueEinrichten(huelle, daten) {
  let d = daten || {};
  huelle.classList.add('jbm');
  const schliessen = () => {
    huelle.classList.remove('offen');
    const k = huelle.querySelector('.jbm-knopf');
    if (k) k.setAttribute('aria-expanded', 'false');
  };
  const zeichnen = () => {
    const offen = huelle.classList.contains('offen');
    huelle.innerHTML = benutzermenueHtml(d);
    huelle.hidden = !huelle.innerHTML;
    huelle.classList.toggle('offen', offen && !huelle.hidden);
  };
  huelle.addEventListener('click', (e) => {
    const knopf = e.target.closest('.jbm-knopf');
    if (knopf) {
      const offen = huelle.classList.toggle('offen');
      knopf.setAttribute('aria-expanded', String(offen));
      return;
    }
    const b = e.target.closest('button[data-jbm]');
    if (!b) return;
    schliessen();
    if (b.dataset.jbm === 'konto' && d.onKonto) d.onKonto();
    else if (b.dataset.jbm === 'abmelden' && d.onAbmelden) d.onAbmelden();
    else if (b.dataset.jbm === 'eintrag' && d.onEintrag) d.onEintrag(b.dataset.id);
  });
  huelle.addEventListener('change', (e) => {
    const s = e.target.closest('select[data-jbm]');
    if (!s) return;
    if (s.dataset.jbm === 'verein' && String(s.value) !== String(d.verein) && d.onVerein) d.onVerein(s.value);
    if (s.dataset.jbm === 'app' && s.value !== d.app) {
      const app = (d.apps || []).find((a) => a.schluessel === s.value);
      if (d.onApp) d.onApp(app); else if (app) location.href = appLink(app, d.appVerein);
    }
  });
  document.addEventListener('click', (e) => { if (!huelle.contains(e.target)) schliessen(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') schliessen(); });
  zeichnen();
  return { aktualisieren(neu) { d = { ...d, ...neu }; zeichnen(); }, schliessen };
}

/** Link zu einer anderen App des Verbunds; der aktive Verein (Stammdaten-ID) geht als ?verein= mit. */
export function appLink(app, verein, basis = typeof location !== 'undefined' ? location.href : 'http://localhost/') {
  if (!app || !app.url) return '';
  try { const u = new URL(app.url, basis); if (verein) u.searchParams.set('verein', verein); return u.toString(); } catch { return ''; }
}

/** ?verein=<uuid> aus der Adresse lesen (Ankunft nach einem App-Wechsel) und aus der Adresszeile entfernen. */
export function vereinAusAdresse() {
  try {
    const u = new URL(location.href), v = u.searchParams.get('verein');
    if (!v) return null;
    u.searchParams.delete('verein');
    history.replaceState(history.state, '', u.pathname + u.search + u.hash);
    return v;
  } catch { return null; }
}

/** Apps für den Umschalter: GET {Stammdaten}/v2/anwendungen/umschalter → [{schluessel, name, url}]; Cache bei Netzfehler. */
export async function anwendungenLaden(stammdatenUrl) {
  const SCHLUESSEL = 'judo-anwendungen';
  const gespeichert = () => { try { return JSON.parse(localStorage.getItem(SCHLUESSEL)) || []; } catch { return []; } };
  if (!stammdatenUrl) return gespeichert();
  try {
    const r = await fetch(String(stammdatenUrl).replace(/\/+$/, '') + '/v2/anwendungen/umschalter', { credentials: 'include' });
    if (r.ok) {
      const j = await r.json().catch(() => null);
      if (Array.isArray(j)) { try { localStorage.setItem(SCHLUESSEL, JSON.stringify(j)); } catch { /* ohne Speicher */ } return j; }
    }
  } catch { /* offline */ }
  return gespeichert();
}
