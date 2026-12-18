// Super-Admin-Konsole (Oberfläche zu /v2/admin/*). Anmeldung: zentrale Anmeldung des Stammdaten-Servers
// (Authorization-Code mit PKCE, Client "stammdaten-konsole", Rücksprung <Herkunft>/admin), Token nur im sessionStorage dieses Tabs.
// Meldungen und Eingaben ausschließlich über die Dialoge aus judo-common (vendor/dialoge.js).
import { benutzermenueEinrichten } from '/admin/vendor/benutzermenue.js';

const CLIENT = 'stammdaten-konsole';
const RUECK = location.origin + '/admin';
const SP = { pkce: 'sd_konsole_pkce', access: 'sd_konsole_access', refresh: 'sd_konsole_refresh' };
const GROESSE = 50;
const ANWENDUNGEN = { 'kyu-manager-pro': 'Kyu-Manager Pro', 'dojo-master-pro': 'Dojo Master Pro', 'hajime-pro': 'Hajime Pro' };
/** Anwendungen, die die Konsole gar nicht zeigt */
const AUSGEBLENDET = ['dan-manager-pro', 'hajime-portal'];
const sichtbar = (schluessel) => !AUSGEBLENDET.includes(schluessel);

const $ = (s, w = document) => w.querySelector(s);
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);
const euro = (cent) => (Number(cent || 0) / 100).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const zeit = (s) => { if (!s) return '–'; const d = new Date(s); return Number.isNaN(d.getTime()) ? esc(s) : d.toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }); };
const nurWert = (v) => (v == null ? '–' : v);

const dunkel = matchMedia('(prefers-color-scheme: dark)');
const thema = () => { document.documentElement.dataset.theme = dunkel.matches ? 'dark' : 'light'; };
thema(); dunkel.addEventListener('change', thema);

// ---------- Anmeldung ----------
const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const zufall = (n) => b64(crypto.getRandomValues(new Uint8Array(n)));
async function anmeldungStarten() {
  const verifier = zufall(48); const state = zufall(24);
  sessionStorage.setItem(SP.pkce, JSON.stringify({ verifier, state }));
  const ch = b64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const u = new URL('/anmelden', location.origin);
  u.search = new URLSearchParams({ client: CLIENT, redirect_uri: RUECK, state, code_challenge: ch }).toString();
  location.replace(u.href);
}
const tokenSpeichern = (d) => {
  sessionStorage.setItem(SP.access, d.access_token);
  if (d.refresh_token) sessionStorage.setItem(SP.refresh, d.refresh_token);
};
async function codeEinloesen(p) {
  let g = null;
  try { g = JSON.parse(sessionStorage.getItem(SP.pkce) || 'null'); } catch { /* defekt = fehlt */ }
  sessionStorage.removeItem(SP.pkce);
  history.replaceState(null, '', '/admin' + (location.hash || ''));
  if (p.get('error') || !g || p.get('state') !== g.state) throw new Error('Die Anmeldung wurde abgebrochen oder ist abgelaufen.');
  const r = await fetch('/v2/anmeldung/token', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client: CLIENT, code: p.get('code'), redirect_uri: RUECK, code_verifier: g.verifier }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.detail || d.title || 'Anmeldung fehlgeschlagen.');
  tokenSpeichern(d);
}
async function tokenErneuern() {
  const refresh = sessionStorage.getItem(SP.refresh);
  if (!refresh) return false;
  const r = await fetch('/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: refresh, client_id: CLIENT }) });
  if (!r.ok) return false;
  tokenSpeichern(await r.json());
  return true;
}
async function abmelden() {
  const refresh = sessionStorage.getItem(SP.refresh);
  try { if (refresh) await fetch('/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: refresh }) }); } catch { /* offline: lokal trotzdem beenden */ }
  Object.values(SP).forEach((k) => sessionStorage.removeItem(k));
  $('#nav').hidden = true;
  $('#inhalt').innerHTML = '<div class="karte mitte"><h1>Abgemeldet</h1><p class="leise">Die Sitzung wurde beendet.</p><button type="button" id="neuAnmelden">Erneut anmelden</button></div>';
  $('#neuAnmelden').addEventListener('click', anmeldungStarten);
}

// ---------- API ----------
class ApiFehler extends Error { constructor(status, daten) { super(daten?.detail || daten?.title || `Fehler ${status}`); this.status = status; this.daten = daten; } }
async function api(methode, pfad, { body, header = {}, roh = false } = {}, erneuert = false) {
  const h = { Authorization: `Bearer ${sessionStorage.getItem(SP.access) || ''}`, ...header };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const r = await fetch(`/v2/admin/${pfad}`, { method: methode, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  if (r.status === 401 && !erneuert) {
    if (await tokenErneuern()) return api(methode, pfad, { body, header, roh }, true);
    await anmeldungStarten();
    return new Promise(() => {});
  }
  const daten = r.status === 204 ? null : await r.json().catch(() => null);
  if (!r.ok) throw new ApiFehler(r.status, daten);
  return roh ? { daten, etag: r.headers.get('ETag') } : daten;
}
const fehlerZeigen = (e, titel) => zeigeHinweis(e instanceof ApiFehler ? e.message : 'Der Server ist nicht erreichbar.', { art: 'fehler', titel: titel || 'Aktion fehlgeschlagen' });
const mitLaden = async (text, f) => { zeigeLadeModal(text); try { return await f(); } finally { versteckeLadeModal(); } };
const abfrage = (obj) => new URLSearchParams(Object.entries(obj).filter(([, v]) => v !== '' && v != null)).toString();
const grundErfragen = (text, titel) => zeigeTextEingabe(text, titel || 'Begründung', 'Begründung (Pflicht, wird protokolliert)', '', { confirmText: 'Weiter' });

// ---------- Rahmen ----------
const BEREICHE = [
  ['uebersicht', 'Übersicht', 'dashboard'], ['vereine', 'Vereine & Verbände', 'groups'], ['benutzer', 'Benutzer & Rechte', 'manage_accounts'],
  ['abrechnung', 'Abrechnung', 'receipt_long'], ['stammdaten', 'Stammdaten', 'storage'], ['audit', 'Audit-Log', 'history'],
  ['super-admins', 'Super-Admins', 'admin_panel_settings'],
];
const symbol = (name) => `<span class="material-icons" aria-hidden="true">${name}</span>`;
let aktuell = ''; let katalogCache = null;
const nav = $('#nav');
nav.innerHTML = BEREICHE.map(([k, t, s]) => `<a href="#/${k}" data-bereich="${k}">${symbol(s)}<span>${esc(t)}</span></a>`).join('');
$('#navKnopf').addEventListener('click', () => {
  const offen = nav.classList.toggle('offen');
  $('#navKnopf').setAttribute('aria-expanded', String(offen));
});
nav.addEventListener('click', () => { nav.classList.remove('offen'); $('#navKnopf').setAttribute('aria-expanded', 'false'); });
$('#globaleSuche').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('#sucheFeld').value.trim();
  const ziel = ['vereine', 'benutzer', 'stammdaten', 'audit'].includes(aktuell) ? aktuell : 'benutzer';
  const neu = `#/${ziel}${q ? `?suche=${encodeURIComponent(q)}` : ''}`;
  if (location.hash === neu) route(); else location.hash = neu;
});

function routeAnalysieren() {
  const [pfad, qs = ''] = location.hash.replace(/^#\/?/, '').split('?');
  return { bereich: pfad || 'uebersicht', q: new URLSearchParams(qs) };
}
async function route() {
  const { bereich, q } = routeAnalysieren();
  const b = BEREICHE.find(([k]) => k === bereich) || BEREICHE[0];
  aktuell = b[0];
  nav.querySelectorAll('a').forEach((a) => (a.dataset.bereich === aktuell ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  const inhalt = $('#inhalt');
  $('#sucheFeld').value = q.get('suche') || '';
  inhalt.innerHTML = `<h1>${esc(b[1])}</h1><p class="leise" role="status">Wird geladen …</p>`;
  try { await SEITEN[aktuell](inhalt, q.get('suche') || ''); } catch (e) {
    if (e instanceof ApiFehler && e.status === 404) { keinZugriff(); return; }
    inhalt.innerHTML = `<h1>${esc(b[1])}</h1><p class="fehler" role="alert">${esc(e instanceof ApiFehler ? e.message : 'Der Server ist nicht erreichbar.')}</p>`;
  }
  inhalt.focus({ preventScroll: true });
}
function keinZugriff() {
  nav.hidden = true;
  $('#inhalt').innerHTML = '<div class="karte mitte"><h1>Kein Zugriff</h1><p>Dieses Konto ist kein Super-Admin des Judo-Verbunds.</p><button type="button" id="andereKonto" class="zweit">Mit anderem Konto anmelden</button></div>';
  $('#andereKonto').addEventListener('click', abmelden);
}

// ---------- Bausteine ----------
function tabelle(spalten, zeilen, { leer = 'Keine Einträge.', id, fuss } = {}) {
  if (!zeilen.length) return `<p class="leise">${esc(leer)}</p>`;
  return `<div class="tabelle" tabindex="0" role="region" aria-label="Tabelle, horizontal scrollbar"><table><thead><tr>${spalten.map((s) => `<th scope="col"${s.zahl ? ' class="zahl"' : ''}>${esc(s.titel)}</th>`).join('')}</tr></thead>
    <tbody>${zeilen.map((z) => `<tr${id ? ` data-id="${esc(id(z))}"` : ''}>${spalten.map((s) => `<td${s.zahl ? ' class="zahl"' : ''}>${s.html(z)}</td>`).join('')}</tr>`).join('')}</tbody>${fuss || ''}</table></div>`;
}
function blaettern(gesamt, seite, name) {
  const max = Math.max(1, Math.ceil(gesamt / GROESSE));
  return `<div class="seiten"><button type="button" class="zweit" data-seite="${seite - 1}" ${seite <= 1 ? 'disabled' : ''}>Zurück</button>
    <span>Seite ${seite} von ${max} · ${gesamt} ${esc(name)}</span><button type="button" class="zweit" data-seite="${seite + 1}" ${seite >= max ? 'disabled' : ''}>Weiter</button></div>`;
}
/** Bepreisung: je Anwendung der am Stichtag (JJJJ-MM-TT) gültige Eintrag */
const preisAm = (eintraege, anwendung, tag) => eintraege.filter((p) => p.anwendung === anwendung && p.gueltig_ab <= tag).sort((a, b) => (a.gueltig_ab < b.gueltig_ab ? 1 : -1))[0] || null;
const heuteTag = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const chips = (arr, f = (x) => x) => (arr && arr.length ? arr.map((x) => `<span class="chip">${esc(f(x))}</span>`).join('') : '<span class="leise">–</span>');
const appName = (k) => ANWENDUNGEN[k] || k;
// Listen kommen als { eintraege, gesamt } oder (älter) als bloßes Array
const eintraegeVon = (r) => (Array.isArray(r) ? r : (r?.eintraege || []));
async function katalog() { return katalogCache || (katalogCache = eintraegeVon(await api('GET', 'rechte-katalog'))); }

function suchzeile(wert, platzhalter) {
  return `<form class="werkzeug einzeilig" data-form="suche" role="search"><label><span>Suche</span><input type="search" name="suche" value="${esc(wert)}" placeholder="${esc(platzhalter)}"></label><button type="submit">Suchen</button></form>`;
}
/** Popup für Details: eigene Ebene unter den zentralen Dialogen (Rückfrage, Begründung bleiben darüber). Schließt mit ×, Esc oder Klick daneben. */
let offenesPopup = null;
window.addEventListener('hashchange', () => offenesPopup?.zu());
function popup(titel, { breit = false } = {}) {
  offenesPopup?.zu();
  const vorher = document.activeElement;
  const ebene = document.createElement('div'); ebene.className = 'popup-ebene';
  ebene.innerHTML = `<section class="popup karte${breit ? ' breit' : ''}" role="dialog" aria-modal="true" aria-labelledby="popupTitel"><div class="detail-kopf"><h2 id="popupTitel">${esc(titel)}</h2><button type="button" class="icon-knopf" data-schliessen title="Schließen" aria-label="Schließen"><span class="material-icons" aria-hidden="true">close</span></button></div><div class="popup-inhalt"></div></section>`;
  const zu = () => { if (offenesPopup?.ebene === ebene) offenesPopup = null; ebene.remove(); document.removeEventListener('keydown', taste); document.body.classList.remove('popup-offen'); vorher?.focus?.(); };
  const taste = (e) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) zu(); };
  ebene.addEventListener('mousedown', (e) => { if (e.target === ebene) zu(); });
  $('[data-schliessen]', ebene).addEventListener('click', zu);
  document.addEventListener('keydown', taste);
  document.body.append(ebene); document.body.classList.add('popup-offen');
  $('[data-schliessen]', ebene).focus();
  offenesPopup = { ebene, zu };
  return { inhalt: $('.popup-inhalt', ebene), titel: (t) => { $('#popupTitel', ebene).textContent = t; }, zu };
}
/** Detailspalte: erst sichtbar, wenn ein Eintrag gewählt ist; bis dahin bekommt die Tabelle die volle Breite. */
function detailZeigen(host, an = true) { host.querySelector('.zweispaltig')?.classList.toggle('mit-detail', an); }
function liste(host, { pfad, suche, spalten, name, id, leer, auswahl }) {
  let seite = 1; let treffer = [];
  const inhalt = host.querySelector('[data-liste]');
  async function laden() {
    const r = await api('GET', `${pfad}?${abfrage({ suche, seite, groesse: GROESSE })}`);
    treffer = r.eintraege || [];
    inhalt.innerHTML = tabelle(spalten, treffer, { leer, id }) + blaettern(r.gesamt ?? treffer.length, seite, name);
    inhalt.querySelectorAll('[data-seite]').forEach((b) => b.addEventListener('click', () => { seite = Number(b.dataset.seite); laden().catch(fehlerZeigen); }));
    if (auswahl) inhalt.querySelectorAll('tbody tr').forEach((tr) => {
      tr.tabIndex = 0;
      const waehlen = () => { inhalt.querySelectorAll('tr.gewaehlt').forEach((x) => x.classList.remove('gewaehlt')); tr.classList.add('gewaehlt'); detailZeigen(host); auswahl(treffer.find((t) => String(id(t)) === tr.dataset.id)); };
      tr.addEventListener('click', waehlen);
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); waehlen(); } });
    });
  }
  host.querySelector('[data-form=suche]').addEventListener('submit', (e) => { e.preventDefault(); suche = new FormData(e.target).get('suche').trim(); seite = 1; laden().catch(fehlerZeigen); });
  return laden();
}

// ---------- Übersicht ----------
async function uebersicht(host) {
  const u = await api('GET', 'uebersicht');
  const k = (v, t, s, ziel) => `<a class="kennzahl" href="${ziel}">${symbol(s)}<b>${v == null ? '–' : esc(v)}</b><span>${esc(t)}</span></a>`;
  const aufgabe = (ziel, text, wert) => `<li><a href="${ziel}"><span>${esc(text)}</span><b class="zaehler${wert ? ' offen' : ''}">${esc(nurWert(wert))}</b></a></li>`;
  const a = u.aufgaben || {};
  const off = u.offeneForderungen || {};
  host.innerHTML = `<h1>Übersicht</h1>
    <div class="raster">${k(u.vereine, 'Vereine', 'groups', '#/vereine')}${k(u.benutzer, 'Benutzer', 'manage_accounts', '#/benutzer')}${k(u.personen, 'Mitglieder', 'person', '#/stammdaten?art=personen')}
    ${k(off.anzahl == null ? null : `${off.anzahl} · ${euro(off.summe_cent)}`, 'Offene Forderungen', 'receipt_long', '#/abrechnung')}</div>
    <div class="spalten">
    <section class="karte"><h2>Anwendungen</h2><ul class="liste zeilen">${(u.anwendungen || []).filter((x) => sichtbar(x.schluessel)).map((x) => `<li><span class="punkt${x.aktiv ? '' : ' aus'}"></span><span>${esc(ANWENDUNGEN[x.schluessel] || x.name || x.schluessel)}</span><span class="status${x.aktiv ? '' : ' aus'}">${x.aktiv ? 'aktiv' : 'inaktiv'}</span></li>`).join('') || '<li class="leise">Keine Angaben.</li>'}</ul></section>
    <section class="karte"><h2>Offene Aufgaben</h2><ul class="liste zeilen aufgaben">
      ${aufgabe('#/benutzer', 'Offene Einladungen', a.einladungen_offen)}${aufgabe('#/stammdaten?art=personen', 'Dubletten prüfen', a.dubletten)}${aufgabe('#/audit', 'Abgleichfehler (24 h)', a.abgleich_fehler_24h)}</ul></section></div>
    <section class="karte" id="systemstatus"><div class="detail-kopf"><h2>Systemstatus</h2><button type="button" class="icon-knopf" data-neu title="Neu prüfen" aria-label="Systemstatus neu prüfen"><span class="material-icons" aria-hidden="true">refresh</span></button></div>
      <ul class="liste zeilen dienste" aria-live="polite"><li class="leise">Wird geprüft …</li></ul></section>`;
  const sk = $('#systemstatus', host);
  const laden = () => systemstatusLaden(sk).catch((e) => { $('.dienste', sk).innerHTML = `<li class="fehler">${esc(e instanceof ApiFehler ? e.message : 'Der Server ist nicht erreichbar.')}</li>`; });
  $('[data-neu]', sk).addEventListener('click', laden);
  laden();
}
const STATUS_TEXT = { ok: 'in Betrieb', gestoert: 'gestört', unbekannt: 'unbekannt' };
const dauer = (s) => (s == null ? '–' : s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 172800 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} Tagen`);
const groesse = (b) => (b == null ? '–' : b < 1048576 ? `${Math.round(b / 1024)} KB` : b < 1073741824 ? `${(b / 1048576).toFixed(0)} MB` : `${(b / 1073741824).toFixed(1)} GB`);
async function systemstatusLaden(sk) {
  const liste = $('.dienste', sk); liste.innerHTML = '<li class="leise">Wird geprüft …</li>';
  const s = await api('GET', 'system-status');
  const zeile = (symbolName, name, st, detail) => `<li><span class="material-icons dienst-symbol" aria-hidden="true">${symbolName}</span><span class="dienst-name">${esc(name)}</span><span class="dienst-detail leise">${detail}</span><span class="status${st === 'ok' ? '' : st === 'unbekannt' ? ' unbekannt' : ' aus'}">${STATUS_TEXT[st] || esc(st)}</span></li>`;
  const d = s.datenbank || {}; const a = s.api || {}; const w = s.worker || {};
  liste.innerHTML = [
    zeile('storage', 'Datenbank (Stammdaten)', d.status, d.status === 'ok' ? `PostgreSQL ${esc(d.version)} · ${groesse(d.groesse_bytes)} · ${esc(d.verbindungen)} Verbindungen · Schema ${esc((d.migration || '–').replace(/\.sql$/, ''))}` : esc(d.fehler || '')),
    zeile('dns', 'API-Server', a.status, `läuft seit ${dauer(a.laufzeit_s)} · Node ${esc(a.node)} · ${esc(a.speicher_mb)} MB`),
    zeile('schedule', 'Worker (Hintergrundjobs)', w.status, w.status === 'unbekannt' ? esc(w.hinweis || '') : `letztes Lebenszeichen vor ${dauer(w.alter_s)}${w.jobs != null ? ` · ${esc(w.jobs)} Jobs` : ''}${w.fehler ? ` · <b>${esc(w.fehler)} fehlgeschlagen</b>` : ''}`),
    ...(s.anwendungen || []).filter((x) => sichtbar(x.schluessel)).map((x) => zeile('apps', `Backend ${appName(x.schluessel)}`, x.status, `${esc(x.url)} · ${x.http ? `HTTP ${esc(x.http)}` : esc(x.fehler || '')}`)),
  ].join('') + `<li class="klein leise">Geprüft ${zeit(s.geprueft_am)}. Die Datenbanken der Fachanwendungen sind von hier nicht einsehbar; ihr Backend gilt als in Betrieb, wenn es antwortet.</li>`;
}

// ---------- Vereine ----------
/** Verbandspfad: nur die beiden untersten benannten Ebenen, der ganze Pfad im Tooltip */
function verbandKurz(pfad) {
  if (!pfad) return '<span class="leise">–</span>';
  const teile = pfad.split(' › ').filter((t) => !/^Ohne /.test(t));
  return `<span title="${esc(pfad)}">${esc(teile.slice(-2).join(' › ') || pfad)}</span>`;
}
async function vereine(host, suche) {
  // vergeben werden nur bepreiste Anwendungen (ohne die Konsole selbst)
  const preise = await api('GET', 'preise').catch(() => ({ anwendungen: [], eintraege: [] }));
  const apps = preise.anwendungen.map((a) => a.schluessel).filter(sichtbar);
  host.innerHTML = `<h1>Vereine & Verbände</h1>${suchzeile(suche, 'Vereinsname')}<div data-liste></div>`;
  const waehlen = (v) => {
    const fenster = popup(v.name); const detail = fenster.inhalt;
    $('.popup-ebene').addEventListener('click', (e) => { if (e.target.closest('[data-schliessen]')) host.querySelectorAll('tr.gewaehlt').forEach((x) => x.classList.remove('gewaehlt')); });
    const tag = heuteTag();
    detail.innerHTML = `<p class="pfad">${esc(v.verband_pfad || '–')}</p>
      <dl class="eckdaten"><div><dt>Mitglieder</dt><dd>${esc(nurWert(v.mitglieder))}</dd></div><div><dt>Admins</dt><dd>${esc(nurWert(v.admins))}</dd></div></dl>
      <h3 class="abschnitt">Registrierte Anwendungen</h3>
      <div class="chip-gruppe">${apps.map((s) => { const p = preisAm(preise.eintraege, s, tag); return `<label class="chip-schalter"><input type="checkbox" data-app="${esc(s)}" ${(v.anwendungen || []).includes(s) ? 'checked' : ''}><span>${esc(appName(s))}<small>${p ? `${euro(p.preis_cent)} / Monat` : 'ohne Preis'}</small></span></label>`; }).join('') || '<span class="leise">Keine bepreisten Anwendungen.</span>'}</div>
      <p class="leise klein">Abgerechnet wird je registrierter Anwendung der Monatspreis aus der Bepreisung (Seite Abrechnung).</p>`;
    detail.querySelectorAll('[data-app]').forEach((cb) => cb.addEventListener('change', async () => {
      const an = cb.checked; const s = cb.dataset.app;
      const ok = await zeigeZentraleBestaetigung(`${appName(s)} für „${v.name}“ ${an ? 'registrieren' : 'entfernen'}? Das wirkt sich auf die Abrechnung aus.`, an ? 'Anwendung registrieren' : 'Anwendung entfernen', an ? 'add_circle_outline' : 'remove_circle_outline', { confirmText: an ? 'Registrieren' : 'Entfernen' });
      if (!ok) { cb.checked = !an; return; }
      try {
        await mitLaden('Wird gespeichert …', () => api(an ? 'PUT' : 'DELETE', `vereine/${encodeURIComponent(v.id)}/anwendungen/${encodeURIComponent(s)}`));
        v.anwendungen = an ? [...new Set([...(v.anwendungen || []), s])] : (v.anwendungen || []).filter((x) => x !== s);
        zeigeNotification('Gespeichert.');
        const zelle = host.querySelector(`tr[data-id="${CSS.escape(String(v.id))}"] td:nth-child(4)`);
        if (zelle) zelle.innerHTML = chips((v.anwendungen || []).filter(sichtbar), appName);
      } catch (e) { cb.checked = !an; fehlerZeigen(e); }
    }));
  };
  await liste(host, { pfad: 'vereine', suche, name: 'Vereine', id: (v) => v.id, auswahl: waehlen, leer: 'Keine Vereine gefunden.', spalten: [
    { titel: 'Name', html: (v) => `<b>${esc(v.name)}</b>` }, { titel: 'Verband', html: (v) => verbandKurz(v.verband_pfad) },
    { titel: 'Mitglieder', zahl: true, html: (v) => esc(nurWert(v.mitglieder)) }, { titel: 'Anwendungen', html: (v) => chips((v.anwendungen || []).filter(sichtbar), appName) },
    { titel: 'Admins', zahl: true, html: (v) => esc(nurWert(v.admins)) }] });
}

// ---------- Benutzer & Rechte ----------
async function benutzer(host, suche) {
  host.innerHTML = `<h1>Benutzer & Rechte</h1>${suchzeile(suche, 'Name oder E-Mail')}<div class="zweispaltig"><div data-liste></div><aside class="seitenleiste" data-detail aria-live="polite"><p class="leise">Benutzer wählen, um Rechte zu vergeben.</p></aside></div>`;
  const detail = $('[data-detail]', host);
  const schliessen = '<button type="button" class="icon-knopf" data-schliessen title="Schließen" aria-label="Detail schließen"><span class="material-icons" aria-hidden="true">close</span></button>';
  detail.addEventListener('click', (e) => { if (e.target.closest('[data-schliessen]')) { detailZeigen(host, false); host.querySelectorAll('tr.gewaehlt').forEach((x) => x.classList.remove('gewaehlt')); } });
  const waehlen = async (b0) => {
    let b = b0;
    try { b = await api('GET', `benutzer/${encodeURIComponent(b0.id)}`); } catch (e) { return fehlerZeigen(e); }
    const kat = await katalog().catch(() => []);
    const kontexte = b.kontexte || [];
    detail.innerHTML = `<section class="karte"><div class="detail-kopf"><h2>${esc(b.name)}</h2>${schliessen}</div><p class="leise">${esc(b.email || '')}${b.super_admin ? ' · <span class="chip super">Super-Admin</span>' : ''}<br>Zuletzt angemeldet: ${zeit(b.zuletzt_angemeldet)} · Zwei-Faktor: ${b.zwei_faktor ? 'ja' : 'nein'}<br>ID: <code>${esc(b.id)}</code></p>
      <form id="rechteForm" class="formular"><h2>Recht vergeben</h2>
      ${kontexte.length ? kontexte.map((k, i) => `<fieldset><legend>${esc(k.name)} <span class="leise">(${esc(k.art)}${k.rolle ? ', ' + esc(k.rolle) : ''})</span></legend><div class="rechte">${kat.map((r) => `<label><input type="checkbox" data-k="${i}" data-recht="${esc(r.schluessel)}" ${(k.rechte || []).includes(r.schluessel) ? 'checked' : ''}> ${esc(r.text || r.schluessel)}</label>`).join('')}</div></fieldset>`).join('') : '<p class="leise">Dieser Benutzer gehört keinem Verein oder Verband an.</p>'}
      <label>Begründung (Pflicht)<textarea name="grund" rows="2" required placeholder="Warum wird das geändert?"></textarea></label>
      <button type="submit" ${kontexte.length ? '' : 'disabled'}>Rechte speichern</button></form>
      <hr style="border:0;border-top:1px solid var(--rand);margin:14px 0">
      <button type="button" class="zweit" id="alsBenutzer">Als Benutzer ansehen</button></section>`;
    $('#rechteForm', detail).addEventListener('submit', async (e) => {
      e.preventDefault();
      const grund = new FormData(e.target).get('grund').trim();
      if (!grund) { zeigeHinweis('Bitte eine Begründung angeben.', { art: 'warn' }); return; }
      const aenderungen = [];
      detail.querySelectorAll('[data-recht]').forEach((cb) => {
        const k = kontexte[Number(cb.dataset.k)]; const hat = (k.rechte || []).includes(cb.dataset.recht);
        if (cb.checked !== hat) aenderungen.push({ k, recht: cb.dataset.recht, setzen: cb.checked });
      });
      if (!aenderungen.length) { zeigeNotification('Keine Änderungen.', 'info'); return; }
      const ok = await zeigeZentraleBestaetigung(`${aenderungen.length} Rechteänderung(en) für ${b.name} speichern?`, 'Rechte ändern', 'lock_open', { confirmText: 'Speichern' });
      if (!ok) return;
      try {
        await mitLaden('Rechte werden gespeichert …', async () => {
          for (const a of aenderungen) await api(a.setzen ? 'PUT' : 'DELETE', `benutzer/${encodeURIComponent(b.id)}/rechte/${encodeURIComponent(a.recht)}`, { body: { kontext: { art: a.k.art, id: a.k.id }, grund } });
        });
        zeigeNotification('Rechte gespeichert.');
      } catch (err) { await fehlerZeigen(err); }
      waehlen(b0);
    });
    $('#alsBenutzer', detail).addEventListener('click', () => alsBenutzer(b));
  };
  await liste(host, { pfad: 'benutzer', suche, name: 'Benutzer', id: (b) => b.id, auswahl: waehlen, leer: 'Keine Benutzer gefunden.', spalten: [
    { titel: 'Name', html: (b) => `<b>${esc(b.name)}</b>${b.super_admin ? '<br><span class="chip super">Super-Admin</span>' : ''}<br><span class="leise klein">${esc(b.email || '')}</span>` },
    { titel: 'Zugehörigkeit', html: (b) => chips(b.kontexte, (k) => `${k.name}${k.rolle ? ' · ' + k.rolle : ''}`) },
    { titel: '2FA', html: (b) => (b.zwei_faktor ? '<span class="status">ja</span>' : '<span class="status aus">nein</span>') }, { titel: 'Zuletzt angemeldet', html: (b) => zeit(b.zuletzt_angemeldet) },
    { titel: 'Ansicht', html: (b) => (b.super_admin
      ? `<button type="button" class="icon-knopf" disabled title="Super-Admins können nicht angesehen werden" aria-label="Als ${esc(b.name)} ansehen (bei Super-Admins nicht möglich)"><span class="material-icons" aria-hidden="true">visibility_off</span></button>`
      : `<button type="button" class="icon-knopf" data-als="${esc(b.id)}" title="Als Benutzer ansehen" aria-label="Als ${esc(b.name)} ansehen"><span class="material-icons" aria-hidden="true">visibility</span></button>`) }] });
  // gleicher Ablauf wie in der Seitenleiste (alsBenutzer); der Klick wählt nicht zusätzlich die Zeile
  $('[data-liste]', host).addEventListener('click', (e) => {
    const k = e.target.closest('[data-als]'); if (!k) return;
    e.stopPropagation();
    const zeile = k.closest('tr'); alsBenutzer({ id: k.dataset.als, name: zeile.querySelector('b')?.textContent || 'Benutzer' });
  }, true);
  $('[data-liste]', host).addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('[data-als]')) e.stopPropagation(); }, true);
}

async function alsBenutzer(b) {
  const nennung = Object.entries(ANWENDUNGEN).map(([s, n]) => `${s} (${n})`).join(', ');
  const anwendung = await zeigeTextEingabe(`Anwendung, in der „${b.name}“ angesehen werden soll: ${nennung}`, 'Als Benutzer ansehen', 'Anwendung', 'hajime-pro', { confirmText: 'Weiter' });
  if (!anwendung) return;
  const app = anwendung.trim();
  if (!Object.keys(ANWENDUNGEN).includes(app)) { await zeigeHinweis(`Unbekannte Anwendung. Erlaubt: ${Object.keys(ANWENDUNGEN).join(', ')}.`, { art: 'warn' }); return; }
  const grund = await grundErfragen('Die Ansicht gilt höchstens 30 Minuten und wird mit Ihrem Namen protokolliert. Bitte Begründung angeben.', 'Als Benutzer ansehen');
  if (!grund) return;
  try {
    const r = await mitLaden('Ansicht wird vorbereitet …', () => api('POST', 'ansicht-als', { body: { benutzer_id: b.id, anwendung: app, grund } }));
    $('#inhalt').insertAdjacentHTML('afterbegin', `<div class="warnband" role="alert"><span>Ansicht als ${esc(b.name)} (${esc(appName(app))}) – gilt bis ${zeit(r.gueltig_bis)}, höchstens 30 Minuten, und wird protokolliert.</span><button type="button" class="zweit" id="bandZu">Hinweis schließen</button></div>`);
    $('#bandZu').addEventListener('click', (e) => e.target.closest('.warnband').remove());
    if (r.start_url) {
      if (!window.open(r.start_url, '_blank', 'noopener')) await zeigeHinweis('Das neue Fenster wurde blockiert. Bitte Pop-ups für diese Seite erlauben und erneut versuchen.', { art: 'warn' });
    } else {
      await zeigeTextEingabe(`Für diese Anwendung gibt es keine Startadresse. Zugangs-Token zum Einfügen in die App (gültig bis ${zeit(r.gueltig_bis)}):`, 'Zugangs-Token', '', r.zugangs_token, { art: 'sicherheit', confirmText: 'Fertig' });
    }
  } catch (e) { fehlerZeigen(e); }
}

// ---------- Turniere & Events: Preise je Stufe ----------
const STUFENNAME = { randori: 'Randori', dojo: 'Dojo', shiai: 'Shiai', arena: 'Arena' };
const centAus = (v) => (String(v).trim() === '' ? null : Math.round(Number(String(v).replace(',', '.')) * 100));
const zahlAus = (v) => (String(v).trim() === '' ? null : Number(v));
const euroFeld = (c) => (c == null ? '' : (c / 100).toFixed(2));
const euroOder = (c, leer) => (c == null ? leer : euro(c));
async function turnierpreiseEinrichten(host) {
  const f = $('#tpForm', host); const liste = $('[data-turnierpreise]', host);
  let stand = { stufen: [], eintraege: [] };
  const aktuell = (stufe) => stand.eintraege.find((p) => p.stufe === stufe && p.gueltig_ab <= heuteTag());
  // Beim Wechsel der Stufe stehen deren gültige Werte im Formular: ändern, Monat wählen, festlegen
  const vorbelegen = () => {
    const p = aktuell(f.stufe.value); if (!p) return;
    f.grund.value = euroFeld(p.grund_cent); f.je.value = euroFeld(p.je_teilnehmer_cent); f.max.value = p.max_teilnehmer ?? ''; f.deckel.value = euroFeld(p.deckel_turnier_cent);
    f.rabattAb.value = p.rabatt_ab_turnier ?? ''; f.rabatt.value = p.rabatt_prozent; f.jahr.value = euroFeld(p.deckel_jahr_cent);
  };
  async function laden() {
    stand = await api('GET', 'turnierpreise'); const tag = heuteTag();
    const wahl = f.stufe.value;
    f.stufe.innerHTML = stand.stufen.map((s) => `<option value="${esc(s)}">${esc(STUFENNAME[s] || s)}</option>`).join('');
    if (wahl) f.stufe.value = wahl;
    vorbelegen();
    const status = (p) => (p.gueltig_ab > tag ? '<span class="status geplant">geplant</span>' : aktuell(p.stufe)?.id === p.id ? '<span class="status">aktuell</span>' : '<span class="status aus">abgelöst</span>');
    liste.innerHTML = tabelle([{ titel: 'Stufe', html: (p) => `<b>${esc(STUFENNAME[p.stufe] || p.stufe)}</b>` }, { titel: 'Gültig ab', html: (p) => esc(p.gueltig_ab.slice(0, 7).split('-').reverse().join('/')) },
      { titel: 'Status', html: status }, { titel: 'Max. Teiln.', zahl: true, html: (p) => esc(p.max_teilnehmer ?? 'unbegrenzt') },
      { titel: 'Grundpauschale', zahl: true, html: (p) => euro(p.grund_cent) }, { titel: 'Je Teilnehmer', zahl: true, html: (p) => euro(p.je_teilnehmer_cent) },
      { titel: 'Deckel / Turnier', zahl: true, html: (p) => euroOder(p.deckel_turnier_cent, '–') },
      { titel: 'Rabatt', html: (p) => (p.rabatt_ab_turnier && p.rabatt_prozent ? `${esc(p.rabatt_prozent)} % ab dem ${esc(p.rabatt_ab_turnier)}. Turnier` : '–') },
      { titel: 'Jahresdeckel', zahl: true, html: (p) => euroOder(p.deckel_jahr_cent, '–') },
      { titel: '', html: (p) => `<button type="button" class="icon-knopf" data-loeschen="${esc(p.id)}" title="Preis löschen" aria-label="Preis ${esc(STUFENNAME[p.stufe])} ab ${esc(p.gueltig_ab)} löschen"><span class="material-icons" aria-hidden="true">delete_outline</span></button>` }],
    stand.eintraege, { leer: 'Noch keine Turnierpreise festgelegt.' });
    liste.querySelectorAll('[data-loeschen]').forEach((b) => b.addEventListener('click', async () => {
      const p = stand.eintraege.find((x) => x.id === b.dataset.loeschen);
      const grund = await grundErfragen(`Turnierpreis ${STUFENNAME[p.stufe]} ab ${p.gueltig_ab} löschen? Bitte Begründung angeben.`, 'Preis löschen');
      if (!grund) return;
      try { await mitLaden('Wird gelöscht …', () => api('DELETE', `turnierpreise/${encodeURIComponent(p.id)}`, { body: { grund } })); zeigeNotification('Turnierpreis gelöscht.'); await laden(); } catch (e) { fehlerZeigen(e); }
    }));
  }
  f.stufe.addEventListener('change', vorbelegen);
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {
      stufe: f.stufe.value, gueltig_ab: `${f.ab.value}-01`, grund_cent: centAus(f.grund.value), je_teilnehmer_cent: centAus(f.je.value), max_teilnehmer: zahlAus(f.max.value),
      deckel_turnier_cent: centAus(f.deckel.value), rabatt_ab_turnier: zahlAus(f.rabattAb.value), rabatt_prozent: zahlAus(f.rabatt.value) ?? 0, deckel_jahr_cent: centAus(f.jahr.value),
    };
    const grund = await grundErfragen(`${STUFENNAME[body.stufe]} ab ${f.ab.value}: ${euro(body.grund_cent)} Grundpauschale, ${euro(body.je_teilnehmer_cent)} je Teilnehmer. Bitte Begründung angeben.`, 'Turnierpreis festlegen');
    if (!grund) return;
    try { await mitLaden('Wird gespeichert …', () => api('PUT', 'turnierpreise', { body: { ...body, grund } })); zeigeNotification('Turnierpreis gespeichert.'); await laden(); } catch (err) { fehlerZeigen(err); }
  });
  await laden();
}

// ---------- Abrechnung ----------
async function abrechnung(host) {
  const heute = new Date(); const std = `${heute.getFullYear()}-${String(heute.getMonth() + 1).padStart(2, '0')}`;
  host.innerHTML = `<h1>Abrechnung</h1>
    <section class="karte" id="bepreisung"><h2>Bepreisung je Anwendung</h2><p class="leise">Ein Preis gilt ab dem gewählten Monat bis zum nächsten Eintrag derselben Anwendung.</p>
      <form class="werkzeug einzeilig" id="preisForm"><label>Anwendung<select name="anwendung" required></select></label><label>Preis (€)<input type="number" name="preis" min="0" step="0.01" required placeholder="5,00"></label><label>Gültig ab<input type="month" name="ab" value="${std}" required></label><button type="submit">Preis festlegen</button></form>
      <div data-preise aria-live="polite"></div></section>
    <section class="karte" id="turnierpreise"><h2>Turniere &amp; Events: Preise je Stufe</h2><p class="leise">Turniere &amp; Events ist für alle Vereine aktiv; Kosten entstehen je Turnier am Turniertag. Ein Preis gilt ab dem gewählten Monat bis zum nächsten Eintrag derselben Stufe. Leere Felder: kein Deckel, unbegrenzt bzw. kein Rabatt.</p>
      <form class="werkzeug" id="tpForm">
        <label>Stufe<select name="stufe" required></select></label><label>Gültig ab<input type="month" name="ab" value="${std}" required></label>
        <label>Grundpauschale (€)<input type="number" name="grund" min="0" step="0.01" required></label><label>Je Teilnehmer (€)<input type="number" name="je" min="0" step="0.01" required></label>
        <label>Max. Teilnehmer<input type="number" name="max" min="1" step="1" placeholder="unbegrenzt"></label><label>Deckel je Turnier (€)<input type="number" name="deckel" min="0" step="0.01" placeholder="keiner"></label>
        <label>Rabatt ab Turnier Nr.<input type="number" name="rabattAb" min="1" step="1" placeholder="kein Rabatt"></label><label>Rabatt (%)<input type="number" name="rabatt" min="0" max="100" step="1" value="0" required></label>
        <label>Jahresdeckel (€)<input type="number" name="jahr" min="0" step="0.01" placeholder="keiner"></label>
        <button type="submit">Preis festlegen</button></form>
      <div data-turnierpreise aria-live="polite"></div></section>
    <h2>Abrechnungslauf</h2>
    <form class="werkzeug einzeilig" id="abrForm"><label>Monat<input type="month" name="monat" value="${std}" required></label><button type="submit">Probelauf</button><button type="button" id="abrLauf" disabled>Forderungen erzeugen</button></form>
    <div data-ergebnis aria-live="polite"><p class="leer-hinweis">Monat wählen und „Probelauf“ starten: Die Vorschau zeigt je Verein die Positionen, ohne etwas zu buchen.</p></div>`;
  const form = $('#abrForm', host); const erg = $('[data-ergebnis]', host); let monat = null;
  const pForm = $('#preisForm', host); const pListe = $('[data-preise]', host);
  async function preiseLaden() {
    const r = await api('GET', 'preise'); const tag = heuteTag();
    const auswahl = pForm.anwendung.value;
    pForm.anwendung.innerHTML = r.anwendungen.filter((a) => sichtbar(a.schluessel)).map((a) => `<option value="${esc(a.schluessel)}">${esc(appName(a.schluessel))}</option>`).join('');
    if (auswahl) pForm.anwendung.value = auswahl;
    const status = (p) => (p.gueltig_ab > tag ? '<span class="status geplant">geplant</span>' : preisAm(r.eintraege, p.anwendung, tag)?.id === p.id ? '<span class="status">aktuell</span>' : '<span class="status aus">abgelöst</span>');
    pListe.innerHTML = tabelle([{ titel: 'Anwendung', html: (p) => `<b>${esc(appName(p.anwendung))}</b>` }, { titel: 'Gültig ab', html: (p) => esc(p.gueltig_ab.slice(0, 7).split('-').reverse().join('/')) },
      { titel: 'Status', html: status }, { titel: 'Preis / Monat', zahl: true, html: (p) => euro(p.preis_cent) },
      { titel: '', html: (p) => `<button type="button" class="icon-knopf" data-loeschen="${esc(p.id)}" title="Preis löschen" aria-label="Preis ${esc(appName(p.anwendung))} ab ${esc(p.gueltig_ab)} löschen"><span class="material-icons" aria-hidden="true">delete_outline</span></button>` }],
    r.eintraege.filter((p) => sichtbar(p.anwendung)), { leer: 'Noch keine Preise festgelegt.' });
    pListe.querySelectorAll('[data-loeschen]').forEach((b) => b.addEventListener('click', async () => {
      const p = r.eintraege.find((x) => x.id === b.dataset.loeschen);
      const grund = await grundErfragen(`Preis für ${appName(p.anwendung)} ab ${p.gueltig_ab} (${euro(p.preis_cent)}) löschen? Bitte Begründung angeben.`, 'Preis löschen');
      if (!grund) return;
      try { await mitLaden('Wird gelöscht …', () => api('DELETE', `preise/${encodeURIComponent(p.id)}`, { body: { grund } })); zeigeNotification('Preis gelöscht.'); await preiseLaden(); } catch (e) { fehlerZeigen(e); }
    }));
  }
  pForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const anwendung = pForm.anwendung.value; const preis_cent = Math.round(Number(String(pForm.preis.value).replace(',', '.')) * 100); const gueltig_ab = `${pForm.ab.value}-01`;
    const grund = await grundErfragen(`${appName(anwendung)} ab ${pForm.ab.value}: ${euro(preis_cent)} pro Monat. Bitte Begründung angeben.`, 'Preis festlegen');
    if (!grund) return;
    try { await mitLaden('Wird gespeichert …', () => api('PUT', 'preise', { body: { anwendung, preis_cent, gueltig_ab, grund } })); zeigeNotification('Preis gespeichert.'); pForm.preis.value = ''; await preiseLaden(); } catch (err) { fehlerZeigen(err); }
  });
  preiseLaden().catch(fehlerZeigen);
  turnierpreiseEinrichten(host).catch(fehlerZeigen);
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); monat = new FormData(form).get('monat');
    try {
      const v = eintraegeVon(await mitLaden('Probelauf wird berechnet …', () => api('GET', `abrechnung/vorschau?monat=${encodeURIComponent(monat)}`)));
      const summe = v.reduce((s, x) => s + (x.summe_cent || 0), 0);
      erg.innerHTML = tabelle([{ titel: 'Verein', html: (x) => `<b>${esc(x.name)}</b>` },
        { titel: 'Positionen', html: (x) => (x.positionen || []).map((p) => `<span class="chip">${esc(appName(p.anwendung))}: ${euro(p.betrag_cent)}</span>`).join('') || '<span class="leise">–</span>' },
        { titel: 'Summe', zahl: true, html: (x) => euro(x.summe_cent) }], v, { leer: 'Für diesen Monat entstehen keine Forderungen.', fuss: `<tfoot><tr><td colspan="2">Gesamt (${v.length} Vereine)</td><td class="zahl">${euro(summe)}</td></tr></tfoot>` });
      const lauf = $('#abrLauf', host); lauf.disabled = !v.length; lauf.dataset.summe = summe; lauf.dataset.anzahl = v.length;
    } catch (err) { fehlerZeigen(err); }
  });
  $('#abrLauf', host).addEventListener('click', async (e) => {
    const { summe, anzahl } = e.target.dataset;
    const ok = await zeigeZentraleBestaetigung(`Für ${monat} werden ${anzahl} Forderungen über insgesamt ${euro(summe)} erzeugt. Das lässt sich nicht automatisch zurücknehmen.`, 'Forderungen erzeugen?', 'warning', { art: 'achtung', confirmText: 'Forderungen erzeugen' });
    if (!ok) return;
    const grund = await grundErfragen('Bitte Begründung für den Abrechnungslauf angeben.', 'Abrechnungslauf');
    if (!grund) return;
    try {
      const r = await mitLaden('Forderungen werden erzeugt …', () => api('POST', 'abrechnung/lauf', { body: { monat, grund } }));
      await zeigeHinweis(`Forderungen für ${monat} wurden erzeugt.${r && r.erzeugt != null ? ` Anzahl: ${r.erzeugt}.` : ''}`, { art: 'erfolg' });
      e.target.disabled = true;
    } catch (err) { fehlerZeigen(err); }
  });
}

// ---------- Stammdaten ----------
const FELDNAMEN = { vorname: 'Vorname', nachname: 'Nachname', geburtsdatum: 'Geburtsdatum', geschlecht: 'Geschlecht', nationalitaet: 'Nationalität', strasse: 'Straße', plz: 'PLZ', ort: 'Ort', land: 'Land',
  email: 'E-Mail', telefon: 'Telefon', heimatverein_id: 'Heimatverein (ID)', benutzer_id: 'Benutzerkonto (ID)', zusammengefuehrt_in: 'Zusammengeführt in', aenderungs_nr: 'Version', name: 'Name', kurzname: 'Kurzname',
  vereinsnummer: 'Vereinsnummer', verband_id: 'Verband (ID)', aufgeloest_am: 'Aufgelöst am', registrierung_status: 'Registrierung', verband_pfad: 'Verbandspfad', typ: 'Typ', uebergeordnet_id: 'Übergeordnet (ID)',
  verein_id: 'Verein (ID)', trainingszeiten: 'Trainingszeiten', sortierung: 'Sortierung', person_id: 'Mitglied (ID)', mitglied: 'Mitglied', art: 'Art', stufe: 'Stufe', datum: 'Datum', urkunden_nr: 'Urkunden-Nr.', pruefer: 'Prüfer',
  quelle: 'Quelle', lizenzart_id: 'Lizenzart (ID)', schluessel: 'Schlüssel', art_name: 'Lizenzart', nummer: 'Nummer', bezeichnung: 'Bezeichnung', gueltig_von: 'Gültig von', gueltig_bis: 'Gültig bis', widerrufen_am: 'Widerrufen am', id: 'ID' };
const leer_ = '<span class="leise">–</span>';
const datum = (d) => (d ? esc(new Date(d).toLocaleDateString('de-DE')) : leer_);
function alter(d) {
  if (!d) return null; const g = new Date(d); const h = new Date();
  return h.getFullYear() - g.getFullYear() - ((h.getMonth() < g.getMonth() || (h.getMonth() === g.getMonth() && h.getDate() < g.getDate())) ? 1 : 0);
}
const GESCHLECHT = { m: 'männlich', w: 'weiblich', d: 'divers', maennlich: 'männlich', weiblich: 'weiblich', divers: 'divers' };
/** Listenspalten je Objektart; ohne Eintrag zeigt die Liste Name und gekürzte ID. */
const SPALTEN_JE_ART = {
  personen: [
    { titel: 'Mitglied', html: (x) => `<b>${esc([x.nachname, x.vorname].filter(Boolean).join(', '))}</b>${x.zusammengefuehrt_in ? '<br><span class="chip">zusammengeführt</span>' : ''}` },
    { titel: 'Geboren', html: (x) => (x.geburtsdatum ? `<span class="nowrap">${datum(x.geburtsdatum)}</span><br><span class="leise klein">${alter(x.geburtsdatum)} Jahre${x.geschlecht ? ' · ' + esc(GESCHLECHT[String(x.geschlecht).toLowerCase()] || x.geschlecht) : ''}</span>` : leer_) },
    { titel: 'Anschrift', html: (x) => ((x.strasse || x.ort) ? `${esc(x.strasse || '')}<br><span class="leise klein">${esc([x.plz, x.ort].filter(Boolean).join(' '))}${x.land && x.land !== 'DE' ? ' · ' + esc(x.land) : ''}</span>` : leer_) },
    { titel: 'Kontakt', html: (x) => ((x.email || x.telefon) ? `${x.email ? `<a href="mailto:${esc(x.email)}">${esc(x.email)}</a>` : ''}${x.telefon ? `<br><span class="leise klein">${esc(x.telefon)}</span>` : ''}` : leer_) },
    { titel: 'Konto', html: (x) => (x.benutzer_id ? '<span class="status">verknüpft</span>' : '<span class="leise klein">kein Konto</span>') },
  ],
  vereine: [
    { titel: 'Verein', html: (x) => `<b>${esc(x.name)}</b>${x.kurzname ? `<br><span class="leise klein">${esc(x.kurzname)}</span>` : ''}` },
    { titel: 'Nr.', html: (x) => esc(x.vereinsnummer || '–') }, { titel: 'Ort', html: (x) => esc(x.ort || '–') },
    { titel: 'Verband', html: (x) => verbandKurz(x.verband_pfad) },
    { titel: 'Status', html: (x) => (x.aufgeloest_am ? `<span class="status aus">aufgelöst ${datum(x.aufgeloest_am)}</span>` : esc(x.registrierung_status || '–')) },
  ],
  graduierungen: [
    { titel: 'Mitglied', html: (x) => (x.mitglied ? `<b>${esc(x.mitglied)}</b>` : leer_) },
    { titel: 'Graduierung', html: (x) => `<b>${esc(x.stufe ?? '')}. ${esc(x.art || '')}</b>` }, { titel: 'Datum', html: (x) => datum(x.datum) },
    { titel: 'Prüfer / Ort', html: (x) => esc([x.pruefer, x.ort].filter(Boolean).join(' · ') || '–') }, { titel: 'Urkunde', html: (x) => esc(x.urkunden_nr || '–') },
  ],
  lizenzen: [
    { titel: 'Mitglied', html: (x) => (x.mitglied ? `<b>${esc(x.mitglied)}</b>` : leer_) },
    { titel: 'Lizenz', html: (x) => `<b>${esc(x.art_name || x.bezeichnung || x.schluessel || '')}</b>${x.nummer ? `<br><span class="leise klein">Nr. ${esc(x.nummer)}</span>` : ''}` },
    { titel: 'Gültig', html: (x) => `<span class="nowrap">${datum(x.gueltig_von)} – ${datum(x.gueltig_bis)}</span>` },
    { titel: 'Status', html: (x) => (x.widerrufen_am ? '<span class="status aus">widerrufen</span>' : (x.gueltig_bis && new Date(x.gueltig_bis) < new Date() ? '<span class="status aus">abgelaufen</span>' : '<span class="status">gültig</span>')) },
  ],
};
async function stammdaten(host, suche) {
  const t = await api('GET', 'stammdaten/tabellen');
  // Gruppen pflegen die Vereine selbst; die Konsole führt sie nicht auf
  const arten = eintraegeVon(t).filter((a) => a.art !== 'gruppen');
  if (!arten.length) { host.innerHTML = '<h1>Stammdaten</h1><p class="leise">Keine bearbeitbaren Tabellen.</p>'; return; }
  const gewuenscht = routeAnalysieren().q.get('art');
  let art = arten.find((a) => a.art === gewuenscht) || arten[0];
  host.innerHTML = `<h1>Stammdaten</h1><div class="reiter" role="tablist" aria-label="Objektarten">${arten.map((a) => `<button type="button" role="tab" data-art="${esc(a.art)}">${esc(a.name || a.art)}${a.schreibgeschuetzt ? ' <span class="material-icons" aria-hidden="true" title="nur lesen">lock</span><span class="sr">(nur lesen)</span>' : ''}</button>`).join('')}</div>
    <div role="tabpanel"><form class="werkzeug einzeilig" id="stSuche" role="search">
      <label data-vereinswahl hidden><span>Verein</span><input type="search" name="verein" list="stVereine" placeholder="Verein wählen …" autocomplete="off"></label><datalist id="stVereine"></datalist>
      <label><span>Suche in <span data-artname></span></span><input type="search" name="suche" value="${esc(suche)}"></label><button type="submit">Suchen</button></form>
    <div data-liste></div></div>`;
  const liste_ = $('[data-liste]', host); let detail;
  // Graduierungen und Lizenzen erscheinen erst, wenn ein Verein gewählt ist
  const NACH_VEREIN = new Set(['graduierungen', 'lizenzen']);
  const vereinsfeld = $('[name="verein"]', host); const vereinsliste = $('#stVereine', host); let vereinsTreffer = new Map(); let vereinId = null;
  let vzeit;
  vereinsfeld.addEventListener('input', () => {
    const name = vereinsfeld.value.trim();
    if (vereinsTreffer.has(name)) { vereinId = vereinsTreffer.get(name); laden().catch(fehlerZeigen); return; }
    clearTimeout(vzeit);
    vzeit = setTimeout(async () => {
      const r = eintraegeVon(await api('GET', `vereine?${abfrage({ suche: name, groesse: 20 })}`).catch(() => []));
      vereinsTreffer = new Map(r.map((v) => [v.name, v.id]));
      vereinsliste.innerHTML = r.map((v) => `<option value="${esc(v.name)}">${esc(verbandKurz(v.verband_pfad).replace(/<[^>]+>/g, ''))}</option>`).join('');
    }, 250);
  });
  const kopfName = (z) => z.name || z.bezeichnung || z.titel || [z.vorname, z.nachname].filter(Boolean).join(' ') || z.kurzname || z.id;
  async function laden() {
    host.querySelectorAll('[data-art]').forEach((b) => { const an = b.dataset.art === art.art; b.setAttribute('aria-selected', String(an)); b.tabIndex = an ? 0 : -1; });
    $('[data-artname]', host).textContent = art.name || art.art;
    const mitVerein = NACH_VEREIN.has(art.art);
    $('[data-vereinswahl]', host).hidden = !mitVerein;
    if (mitVerein && !vereinId) { liste_.innerHTML = `<p class="leer-hinweis">Bitte zuerst einen Verein wählen: Angezeigt werden dann die ${esc(art.name)} seiner Mitglieder.</p>`; return; }
    const s = $('#stSuche [name="suche"]', host).value.trim();
    const r = await api('GET', `stammdaten/${encodeURIComponent(art.art)}?${abfrage({ suche: s, groesse: GROESSE, ...(mitVerein ? { verein_id: vereinId } : {}) })}`);
    const z = r.eintraege || [];
    liste_.innerHTML = tabelle(SPALTEN_JE_ART[art.art] || [{ titel: 'Eintrag', html: (x) => `<b>${esc(kopfName(x))}</b>` }, { titel: 'ID', html: (x) => `<span class="leise">${esc(String(x.id).slice(0, 8))}</span>` }], z, { id: (x) => x.id, leer: 'Keine Einträge.' }) + `<p class="leise">${esc(r.gesamt ?? z.length)} Einträge${(r.gesamt ?? 0) > z.length ? ` (die ersten ${z.length} angezeigt – Suche verfeinern)` : ''}</p>`;
    liste_.querySelectorAll('tbody tr').forEach((tr) => {
      tr.tabIndex = 0;
      const w = () => { liste_.querySelectorAll('tr.gewaehlt').forEach((x) => x.classList.remove('gewaehlt')); tr.classList.add('gewaehlt'); eintrag(tr.dataset.id); };
      tr.addEventListener('click', w); tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); w(); } });
    });
  }
  async function eintrag(id) {
    let r;
    try { r = await api('GET', `stammdaten/${encodeURIComponent(art.art)}/${encodeURIComponent(id)}`, { roh: true }); } catch (e) { return fehlerZeigen(e); }
    const d = r.daten; const etag = r.etag;
    const feld = (f) => {
      const w = d[f.name]; const dis = f.nur_lesen ? 'disabled' : ''; const pf = f.pflicht ? 'required' : '';
      const kopf = `${esc(FELDNAMEN[f.name] || f.name)}${f.pflicht ? ' *' : ''}${f.nur_lesen ? ' <span class="material-icons schloss" aria-hidden="true" title="Nur lesen">lock</span><span class="sr">(nur lesen)</span>' : ''}`;
      if (f.typ === 'boolean') return `<label class="schalter"><input type="checkbox" name="${esc(f.name)}" ${w ? 'checked' : ''} ${dis}><span class="feld-kopf">${kopf}</span></label>`;
      if (f.typ === 'json' || f.typ === 'jsonb' || (w && typeof w === 'object')) return `<label><span class="feld-kopf">${kopf}</span><textarea name="${esc(f.name)}" rows="3" ${dis}>${esc(w == null ? '' : JSON.stringify(w))}</textarea></label>`;
      const t = /int|zahl|number/.test(f.typ) ? 'number' : (f.typ === 'date' || f.typ === 'datum') ? 'date' : 'text';
      return `<label><span class="feld-kopf">${kopf}</span><input type="${t}" name="${esc(f.name)}" value="${esc(w == null ? '' : w)}" ${dis} ${pf}></label>`;
    };
    if (!detail?.isConnected) { const f = popup(kopfName(d), { breit: true }); detail = f.inhalt; detail.closest('.popup-ebene').addEventListener('click', (e) => { if (e.target.closest('[data-schliessen]')) liste_.querySelectorAll('tr.gewaehlt').forEach((x) => x.classList.remove('gewaehlt')); }); }
    detail.closest('.popup').querySelector('h2').textContent = kopfName(d);
    detail.innerHTML = `${art.schreibgeschuetzt ? `<p class="hinweis"><strong>${esc(art.hinweis || 'Quelle: DokuMe – Änderung nur dort')}</strong></p>` : ''}<form id="stForm" class="formular">${art.felder.map(feld).join('')}${art.schreibgeschuetzt ? '' : '<button type="submit">Speichern</button>'}</form>
      <p><button type="button" class="link" id="stHist">Historie anzeigen</button></p><div data-hist></div>`;
    $('#stHist', detail).addEventListener('click', async () => {
      try {
        const h = await api('GET', `stammdaten/${encodeURIComponent(art.art)}/${encodeURIComponent(id)}/historie`);
        const z = Array.isArray(h) ? h : (h.eintraege || []);
        $('[data-hist]', detail).innerHTML = z.length ? `<ul class="liste">${z.map((x) => `<li style="padding:6px 0;border-bottom:1px solid var(--rand);font-size:13px">${zeit(x.zeitpunkt || x.zeit || x.erstellt_am)} · ${esc(x.akteur || '')}<br><span class="leise">${esc(x.grund || '')}</span></li>`).join('')}</ul>` : '<p class="leise">Keine Historie.</p>';
      } catch (e) { fehlerZeigen(e); }
    });
    $('#stForm', detail).addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target); const felder = {};
      for (const f of art.felder) {
        if (f.nur_lesen) continue;
        const el = e.target.elements[f.name]; let w;
        if (f.typ === 'boolean') w = el.checked;
        else if (el.tagName === 'TEXTAREA') {
          const t = String(fd.get(f.name) || '').trim();
          try { w = t ? JSON.parse(t) : null; } catch { await zeigeHinweis(`Feld „${f.name}“ enthält kein gültiges JSON.`, { art: 'warn' }); return; }
        } else if (el.type === 'number') w = fd.get(f.name) === '' ? null : Number(fd.get(f.name));
        else w = fd.get(f.name) === '' ? null : fd.get(f.name);
        if (JSON.stringify(w) !== JSON.stringify(d[f.name] ?? null)) felder[f.name] = w;
      }
      if (!Object.keys(felder).length) { zeigeNotification('Keine Änderungen.', 'info'); return; }
      const grund = await grundErfragen(`Geändert: ${Object.keys(felder).join(', ')}. Bitte Begründung angeben.`, 'Stammdaten ändern');
      if (!grund) return;
      try {
        await mitLaden('Wird gespeichert …', () => api('PATCH', `stammdaten/${encodeURIComponent(art.art)}/${encodeURIComponent(id)}`, { body: { felder, grund }, header: { 'If-Match': etag } }));
        zeigeNotification('Gespeichert.'); eintrag(id); laden().catch(() => {});
      } catch (err) {
        if (err instanceof ApiFehler && err.status === 412) {
          const neu = await zeigeZentraleBestaetigung('Der Eintrag wurde zwischenzeitlich geändert. Neu laden? Ihre Eingaben gehen dabei verloren.', 'Zwischenzeitlich geändert', 'warning', { art: 'achtung', confirmText: 'Neu laden' });
          if (neu) eintrag(id);
        } else fehlerZeigen(err);
      }
    });
  }
  const reiter = [...host.querySelectorAll('[data-art]')];
  const wechseln = (b) => { art = arten.find((a) => a.art === b.dataset.art); history.replaceState(null, '', `#/stammdaten?art=${encodeURIComponent(art.art)}`); laden().catch(fehlerZeigen); };
  reiter.forEach((b, i) => {
    b.addEventListener('click', () => wechseln(b));
    // Pfeiltasten wie bei Reitern üblich
    b.addEventListener('keydown', (e) => {
      const n = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!n) return;
      const ziel = reiter[(i + n + reiter.length) % reiter.length]; ziel.focus(); wechseln(ziel);
    });
  });
  $('#stSuche', host).addEventListener('submit', (e) => { e.preventDefault(); laden().catch(fehlerZeigen); });
  await laden();
}

// ---------- Audit ----------
async function audit(host, suche) {
  host.innerHTML = `<h1>Audit-Log</h1><form class="werkzeug einzeilig" id="auForm"><label>Akteur<input name="akteur" value="${esc(suche)}" placeholder="Name oder ID"></label><label>Aktion<input name="aktion" placeholder="z. B. recht_vergeben"></label><label>Von<input type="date" name="von"></label><label>Bis<input type="date" name="bis"></label><button type="submit">Filtern</button></form><div data-liste aria-live="polite"></div>`;
  const ziel = $('[data-liste]', host);
  let seite = 1;
  const aktionText = (a) => esc(String(a || '').replace(/_/g, ' '));
  const kurzId = (id) => (id ? `<code title="${esc(id)}">${esc(String(id).slice(0, 8))}</code>` : '');
  const aenderung = (x) => {
    if (x.alt == null && x.neu == null) return '<span class="leise">–</span>';
    const block = (t, w) => (w == null ? '' : `<div><b>${t}</b><pre>${esc(JSON.stringify(w, null, 2))}</pre></div>`);
    return `<details><summary>anzeigen</summary><div class="diff">${block('vorher', x.alt)}${block('nachher', x.neu)}</div></details>`;
  };
  const spalten = [
    { titel: 'Zeitpunkt', html: (x) => `<span class="nowrap">${zeit(x.zeitpunkt)}</span>` },
    { titel: 'Akteur', html: (x) => `${esc(nurWert(x.akteur))}${x.vertreten_durch ? `<br><span class="leise klein">vertreten durch ${esc(x.vertreten_durch)}</span>` : ''}` },
    { titel: 'Aktion', html: (x) => `<span class="chip">${aktionText(x.aktion)}</span>${x.anwendung ? `<br><span class="leise klein">${esc(appName(x.anwendung))}</span>` : ''}` },
    { titel: 'Objekt', html: (x) => `${esc(String(x.objekt_art || '').replace(/_/g, ' '))} ${kurzId(x.objekt_id)}` },
    { titel: 'Grund', html: (x) => (x.grund ? esc(x.grund) : '<span class="leise">–</span>') },
    { titel: 'Änderung', html: aenderung },
  ];
  async function laden() {
    const f = Object.fromEntries(new FormData($('#auForm', host)));
    const r = await api('GET', `audit?${abfrage({ ...f, seite, groesse: GROESSE })}`);
    const z = Array.isArray(r) ? r : (r.eintraege || []);
    ziel.innerHTML = tabelle(spalten, z, { leer: 'Keine Einträge für diese Filter.' }) + blaettern(r.gesamt ?? z.length, seite, 'Einträge');
    ziel.querySelectorAll('[data-seite]').forEach((b) => b.addEventListener('click', () => { seite = Number(b.dataset.seite); laden().catch(fehlerZeigen); }));
  }
  $('#auForm', host).addEventListener('submit', (e) => { e.preventDefault(); seite = 1; laden().catch(fehlerZeigen); });
  await laden();
}

// ---------- Super-Admins ----------
async function superAdmins(host) {
  const z = await api('GET', 'super-admins'); const eintraege = Array.isArray(z) ? z : (z.eintraege || []);
  const ich = tokenClaims().sub;
  host.innerHTML = `<h1>Super-Admins</h1><p class="leise">Der erste Super-Admin wird direkt in der Datenbank angelegt; weitere ernennen Sie hier.</p>
    <p><button type="button" id="saNeu">Super-Admin ernennen</button></p>
    ${tabelle([{ titel: 'Name', html: (x) => `<b>${esc(x.name || x.benutzername || x.benutzer_id)}</b>` }, { titel: 'E-Mail', html: (x) => (x.email && x.email !== (x.name || x.benutzername) ? esc(x.email) : '<span class="leise">–</span>') },
      { titel: 'Seit', html: (x) => zeit(x.seit || x.ernannt_am || x.erstellt_am) },
      { titel: '', zahl: true, html: (x) => ((x.benutzer_id || x.id) === ich
        ? '<span class="leise klein" title="Das eigene Recht entzieht ein anderer Super-Admin">Sie selbst</span>'
        : `<button type="button" class="zweit" data-entziehen="${esc(x.benutzer_id || x.id)}" data-name="${esc(x.name || '')}">Entziehen</button>`) }], eintraege, { leer: 'Keine Super-Admins.' })}
    <section class="karte" id="saSuche" hidden><div class="detail-kopf"><h2>Super-Admin ernennen</h2><button type="button" class="icon-knopf" data-schliessen title="Schließen" aria-label="Suche schließen"><span class="material-icons" aria-hidden="true">close</span></button></div>
      <form class="werkzeug einzeilig" role="search"><label>Benutzer suchen<input type="search" name="suche" placeholder="Name oder E-Mail" autocomplete="off"></label><button type="submit">Suchen</button></form><div data-treffer aria-live="polite"></div></section>`;
  const box = $('#saSuche', host); const treffer = $('[data-treffer]', box); const feld = $('input', box);
  const bereits = new Set(eintraege.map((x) => x.benutzer_id || x.id));
  let zeitgeber;
  async function suchen() {
    const s = feld.value.trim();
    if (s.length < 2) { treffer.innerHTML = '<p class="leise">Mindestens zwei Zeichen eingeben.</p>'; return; }
    const r = eintraegeVon(await api('GET', `benutzer?${abfrage({ suche: s, groesse: 10 })}`));
    treffer.innerHTML = tabelle([
      { titel: 'Benutzer', html: (b) => `<b>${esc(b.name)}</b><br><span class="leise klein">${esc(b.email || '')}</span>` },
      { titel: 'Zugehörigkeit', html: (b) => chips(b.kontexte, (k) => `${k.name}${k.rolle ? ' · ' + k.rolle : ''}`) },
      { titel: '', zahl: true, html: (b) => (b.super_admin || bereits.has(b.id) ? '<span class="chip super">Super-Admin</span>'
        : b.aktiv === false ? '<span class="status aus">inaktiv</span>'
          : `<button type="button" data-ernennen="${esc(b.id)}" data-name="${esc(b.name)}">Ernennen</button>`) }], r, { leer: 'Kein Benutzer gefunden.' });
  }
  $('#saNeu', host).addEventListener('click', () => { box.hidden = false; feld.focus(); });
  $('[data-schliessen]', box).addEventListener('click', () => { box.hidden = true; });
  $('form', box).addEventListener('submit', (e) => { e.preventDefault(); suchen().catch(fehlerZeigen); });
  feld.addEventListener('input', () => { clearTimeout(zeitgeber); zeitgeber = setTimeout(() => suchen().catch(fehlerZeigen), 300); });
  treffer.addEventListener('click', async (e) => {
    const k = e.target.closest('[data-ernennen]'); if (!k) return;
    const ok = await zeigeZentraleBestaetigung(`${k.dataset.name} erhält vollen Zugriff auf alle Stammdaten, Rechte und die Abrechnung.`, 'Super-Admin ernennen?', 'admin_panel_settings', { art: 'achtung', confirmText: 'Weiter' });
    if (!ok) return;
    const grund = await grundErfragen('Bitte Begründung für die Ernennung angeben.', 'Super-Admin ernennen'); if (!grund) return;
    try { await mitLaden('Wird gespeichert …', () => api('POST', 'super-admins', { body: { benutzer_id: k.dataset.ernennen, grund } })); zeigeNotification('Super-Admin ernannt.'); route(); } catch (err) { fehlerZeigen(err); }
  });
  host.querySelectorAll('[data-entziehen]').forEach((b) => b.addEventListener('click', async () => {
    const ok = await zeigeZentraleBestaetigung(`Die Super-Admin-Rechte von ${b.dataset.name || 'diesem Benutzer'} werden entzogen.`, 'Super-Admin entziehen?', 'delete_outline', { art: 'loeschen', confirmText: 'Entziehen' });
    if (!ok) return;
    const grund = await grundErfragen('Bitte Begründung für den Entzug angeben.', 'Super-Admin entziehen'); if (!grund) return;
    try { await mitLaden('Wird gespeichert …', () => api('DELETE', `super-admins/${encodeURIComponent(b.dataset.entziehen)}`, { body: { grund } })); zeigeNotification('Super-Admin-Recht entzogen.'); route(); }
    catch (e) { if (e instanceof ApiFehler && e.status === 409) zeigeHinweis(e.message || 'Das Recht kann nicht entzogen werden.', { art: 'warn' }); else fehlerZeigen(e); }
  }));
}

const SEITEN = { uebersicht, vereine, benutzer, abrechnung, stammdaten, audit, 'super-admins': superAdmins };

// ---------- Start ----------
function tokenClaims() {
  try { return JSON.parse(decodeURIComponent(escape(atob(sessionStorage.getItem(SP.access).split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))))); } catch { return {}; }
}
function tokenName() {
  const c = tokenClaims();
  return c.name || c.preferred_username || c.benutzername || c.email || 'Super-Admin';
}
async function start() {
  const p = new URLSearchParams(location.search);
  if (p.get('code') || p.get('error')) {
    try { await codeEinloesen(p); } catch (e) {
      $('#inhalt').innerHTML = `<div class="karte mitte"><h1>Anmeldung fehlgeschlagen</h1><p class="fehler" role="alert">${esc(e.message)}</p><button type="button" id="nochmal">Erneut versuchen</button></div>`;
      $('#nochmal').addEventListener('click', anmeldungStarten); return;
    }
  }
  if (!sessionStorage.getItem(SP.access)) { await anmeldungStarten(); return; }
  benutzermenueEinrichten($('#benutzermenue'), { name: tokenName(), rolle: 'Super-Admin', vereinsname: 'Super-Admin', onKonto: () => zeigeHinweis('Konto, Passwort und Zwei-Faktor verwalten Sie in einer der Anwendungen des Verbunds.', { titel: 'Mein Konto' }), onAbmelden: abmelden });
  window.addEventListener('hashchange', route);
  await route();
}
start();
