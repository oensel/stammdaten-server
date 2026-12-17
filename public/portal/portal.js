// Portal hajime-pro.de: Dashboard und Modulwahl des Vereins (Oberfläche zu /v2/portal).
// Anmeldung: zentrale Anmeldung des Stammdaten-Servers (Authorization-Code mit PKCE, Client "hajime-portal",
// Rücksprung <Herkunft>/portal). Token nur im sessionStorage dieses Tabs; die Sitzung selbst hält das sd_refresh-Cookie.

const CLIENT = 'hajime-portal';
const RUECK = location.origin + '/portal';
const SP = { pkce: 'hp_portal_pkce', access: 'hp_portal_access', refresh: 'hp_portal_refresh' };
const LS_VEREIN = 'hp_portal_verein';

/** Beschreibung je Modul (Schlüssel der Anwendung → Kürzel, Untertitel, Leistungen). */
const MODULE = {
  'dojo-master-pro': { kurz: 'VF', klasse: 'vf', unter: 'Der ganze Verein an einem Ort', punkte: ['Mitglieder verwalten, Beitragsstruktur frei gestalten', 'Bankanbindung mit automatischer Verbuchung von Rechnungen', 'Mahnwesen', 'Spendenbescheinigungen inklusive Verbuchung', 'Kompletter Mail-Client für den Verein', 'App für Trainer: Fahrten und Zeiten erfassen'] },
  'hajime-pro': { kurz: 'TE', klasse: 'te', unter: 'Spart enorm viel Zeit bei jedem Turnier', punkte: ['Turniere komplett planen und durchführen', 'Wiegen per App', 'Helfer-Planer für alle Unterstützer', 'Urkunden direkt drucken', 'App für Zuschauer und Kämpfer'] },
  'kyu-manager-pro': { kurz: 'TP', klasse: 'tp', unter: 'Für das Tablet auf oder an der Matte', punkte: ['Teilnehmer der Trainingsgruppe im Überblick', 'Geführte Modul- und vollständige Prüfungen', 'Komplettes, aktuelles Prüfungsprogramm', 'DokuMe-Integration', 'Lernzugang für Schüler'] },
};

const $ = (s) => document.querySelector(s);
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);
const euro = (cent) => (cent == null ? '–' : (Number(cent) / 100).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' }));
const sichereUrl = (u) => { try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : null; } catch { return null; } };

// ---------- Anmeldung (wie die Konsole) ----------
const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const zufall = (n) => b64(crypto.getRandomValues(new Uint8Array(n)));
async function anmeldungStarten() {
  const verifier = zufall(48); const state = zufall(24);
  sessionStorage.setItem(SP.pkce, JSON.stringify({ verifier, state, hash: location.hash }));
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
  history.replaceState(null, '', '/portal' + (g?.hash || '#/dashboard'));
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
  location.replace('/anmelden?' + new URLSearchParams({ client: CLIENT, redirect_uri: RUECK }).toString());
}

async function api(pfad, { methode = 'GET', daten } = {}, nochmal = true) {
  const kopf = { Authorization: 'Bearer ' + sessionStorage.getItem(SP.access) };
  const verein = localStorage.getItem(LS_VEREIN);
  if (verein) kopf['X-Verein'] = verein;
  if (daten !== undefined) kopf['Content-Type'] = 'application/json';
  const r = await fetch('/v2' + pfad, { method: methode, headers: kopf, body: daten === undefined ? undefined : JSON.stringify(daten) });
  if (r.status === 401 && nochmal && await tokenErneuern()) return api(pfad, { methode, daten }, false);
  if (r.status === 401) { await anmeldungStarten(); throw new Error('Anmeldung abgelaufen.'); }
  // gespeicherter Verein gehört nicht (mehr) zum Konto: Standardverein nehmen
  if (r.status === 404 && verein && nochmal) { localStorage.removeItem(LS_VEREIN); return api(pfad, { methode, daten }, false); }
  const d = r.status === 204 ? null : await r.json().catch(() => null);
  if (!r.ok) throw new Error(d?.detail || d?.title || 'Der Server hat die Anfrage abgelehnt.');
  return d;
}

// ---------- Zustand und Ansichten ----------
let stand = null; // Antwort von GET /v2/portal
let wahl = {};    // Modulwahl in der Ansicht „Module“

function toast(text) {
  const t = $('#toast'); t.textContent = text; t.hidden = false;
  clearTimeout(toast.zeit); toast.zeit = setTimeout(() => { t.hidden = true; }, 3000);
}
function fehlerZeigen(e) { $('#inhalt').innerHTML = `<div class="fehlerbox">${esc(e.message)}</div>`; }

function kopfZeichnen(ansicht) {
  $('#kopf').hidden = false;
  const admin = stand.darf_buchen;
  $('#nav').innerHTML = [['dashboard', 'Dashboard', true], ['module', 'Module', admin]]
    .filter(([, , zeigen]) => zeigen).map(([id, text]) => `<a href="#/${id}"${id === ansicht ? ' class="an"' : ''}>${text}</a>`).join('');
  $('#vereinWahl').innerHTML = stand.vereine.map((v) => `<option value="${esc(v.verein_id)}"${v.verein_id === stand.verein?.verein_id ? ' selected' : ''}>${esc(v.name || 'Verein')}</option>`).join('');
  $('#vereinWahl').disabled = stand.vereine.length < 2;
  $('#vereinWahl').hidden = $('label[for=vereinWahl]').hidden = !stand.vereine.length;
}

function ohneVerein() {
  $('#inhalt').innerHTML = `<h1>Willkommen bei Hajime Pro</h1>
    <p class="unterzeile">Dein Konto ist noch keinem Verein zugeordnet.</p>
    <div class="hinweisbox">Verbinde dein Konto über DokuMe mit deinem Verein: Melde dich ab und registriere dich mit der Browser-Erweiterung erneut,
    oder lass dich von deinem Verein freischalten.</div>`;
}

function dashboard() {
  const admin = stand.darf_buchen;
  const gebucht = stand.module.filter((m) => m.gebucht);
  const kennzahlen = [
    stand.kennzahlen.mitglieder != null ? `<div class="kz"><span>Aktive Mitglieder</span><b>${esc(stand.kennzahlen.mitglieder)}</b></div>` : '',
    `<div class="kz"><span>Gebuchte Module</span><b>${gebucht.length} von ${stand.module.length}</b></div>`,
    admin ? `<div class="kz"><span>Monatlich</span><b>${euro(gebucht.reduce((s, m) => s + (m.preis_cent ?? 0), 0))}</b></div>` : '',
  ].join('');
  const kachel = (m) => {
    const b = MODULE[m.schluessel]; const url = sichereUrl(m.url);
    // Der Pfeil öffnet die App im neuen Tab; die Anmeldung dort läuft über dasselbe SSO-Cookie
    const pfeil = m.gebucht && url ? `<a class="pfeil" href="${esc(url)}" target="_blank" rel="noopener" title="${esc(m.name)} im neuen Tab öffnen" aria-label="${esc(m.name)} öffnen">→</a>` : '';
    const kopf = `<header><span class="bild ${b.klasse}">${b.kurz}</span><h3>${esc(m.name)}</h3>${pfeil}</header>`;
    if (m.gebucht) {
      const daten = (m.daten ?? []).map((k) => `<div class="wert"><b>${esc(k.wert)}</b><span>${esc(k.titel)}${k.cent ? ` · ${euro(k.cent)}` : ''}</span></div>`).join('');
      return `<section class="kachel">${kopf}${daten ? `<div class="werte">${daten}</div>` : ''}
        <ul>${b.punkte.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></section>`;
    }
    return `<section class="kachel gesperrt">${kopf}<div class="gesperrt-inhalt">${esc(m.name)} ist für deinen Verein nicht gebucht.
      ${admin ? `<a class="knopf" href="#/module">Hinzubuchen · ${euro(m.preis_cent)}/Monat</a>` : '<span class="klein">Frag deinen Vereins-Admin.</span>'}</div></section>`;
  };
  $('#inhalt').innerHTML = `<h1>Willkommen</h1>
    <p class="unterzeile">${esc(stand.verein.name)} · Das Wichtigste aus allen gebuchten Modulen</p>
    <div class="leiste-module">${stand.module.map((m) => `<span class="chip${m.gebucht ? '' : ' aus'}">${m.gebucht ? '✓' : '+'} ${esc(m.name)}</span>`).join('')}
      ${admin ? '<a class="link" href="#/module">Module verwalten</a>' : ''}</div>
    <div class="kennzahlen">${kennzahlen}</div>
    <div class="raster">${stand.module.map(kachel).join('')}</div>`;
}

function modulwahl() {
  const admin = stand.darf_buchen;
  if (!admin) { location.hash = '#/dashboard'; return; }
  const vorher = Object.fromEntries(stand.module.map((m) => [m.schluessel, m.gebucht]));
  if (!Object.keys(wahl).length) wahl = { ...vorher };
  const marke = (m) => (vorher[m.schluessel] && wahl[m.schluessel] ? '<span class="marke aktiv">gebucht</span>'
    : !vorher[m.schluessel] && wahl[m.schluessel] ? '<span class="marke neu">neu</span>'
      : vorher[m.schluessel] ? '<span class="marke weg">wird abbestellt</span>' : '');
  const gewaehlt = stand.module.filter((m) => wahl[m.schluessel]);
  const summe = (l) => l.reduce((s, m) => s + (m.preis_cent ?? 0), 0);
  const alt = summe(stand.module.filter((m) => vorher[m.schluessel])); const neu = summe(gewaehlt);
  const dazu = stand.module.filter((m) => !vorher[m.schluessel] && wahl[m.schluessel]);
  const weg = stand.module.filter((m) => vorher[m.schluessel] && !wahl[m.schluessel]);
  const geaendert = dazu.length + weg.length > 0;
  $('#inhalt').innerHTML = `<h1>Module für ${esc(stand.verein.name)}</h1>
    <p class="unterzeile">Wähle die Module, die dein Verein nutzen möchte. Du kannst jederzeit Module dazunehmen oder abwählen.</p>
    <div class="module">${stand.module.map((m) => {
      const b = MODULE[m.schluessel];
      return `<article class="modul${wahl[m.schluessel] ? ' gewaehlt' : ''}">
        <div class="modul-kopf"><span class="bild ${b.klasse}">${b.kurz}</span><div><h3>${esc(m.name)}</h3><small>${esc(b.unter)}</small></div>${marke(m)}</div>
        <ul>${b.punkte.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
        <div class="preis">${euro(m.preis_cent)} <small>pro Monat</small></div>
        <label class="schalter">${wahl[m.schluessel] ? 'Gebucht' : 'Nicht gebucht'}<input type="checkbox" data-modul="${esc(m.schluessel)}"${wahl[m.schluessel] ? ' checked' : ''}><span class="bahn"></span></label>
      </article>`;
    }).join('')}</div>
    <div class="zusammenfassung">
      <div><h3>Deine Auswahl</h3>
        <table><tbody>${gewaehlt.map((m) => `<tr><td>${esc(m.name)}</td><td>${euro(m.preis_cent)}</td></tr>`).join('') || '<tr><td colspan="2" class="klein">Kein Modul gewählt.</td></tr>'}</tbody>
        <tfoot><tr><td>Monatlich gesamt</td><td>${euro(neu)}</td></tr></tfoot></table>
        <p class="diff">${geaendert ? `Bisher ${euro(alt)} · künftig <b>${euro(neu)}</b> im Monat.${dazu.length ? ` Neu: ${esc(dazu.map((m) => m.name).join(', '))}.` : ''}${weg.length ? ` Abbestellt: ${esc(weg.map((m) => m.name).join(', '))}.` : ''}` : ''}</p>
      </div>
      <div class="bestaetigen">
        <label><input type="checkbox" id="ok1"${geaendert ? '' : ' disabled'}> Ich bestätige die kostenpflichtige Buchung der gewählten Module für den Verein <b>${esc(stand.verein.name)}</b> zum angezeigten Monatspreis.</label>
        <label><input type="checkbox" id="ok2"${geaendert ? '' : ' disabled'}> Ich bin berechtigt, für den Verein Verträge abzuschließen. Abrechnung monatlich über den Verband.</label>
        <button type="button" class="knopf rot" id="buchen" disabled>Kostenpflichtig bestätigen</button>
        <span class="klein">${geaendert ? 'Bitte beide Punkte bestätigen.' : 'Keine Änderungen.'}</span>
      </div>
    </div>`;
  document.querySelectorAll('[data-modul]').forEach((c) => c.addEventListener('change', () => { wahl[c.dataset.modul] = c.checked; modulwahl(); }));
  const pruefe = () => { $('#buchen').disabled = !($('#ok1').checked && $('#ok2').checked); };
  $('#ok1').addEventListener('change', pruefe); $('#ok2').addEventListener('change', pruefe);
  $('#buchen').addEventListener('click', async () => {
    $('#buchen').disabled = true;
    try {
      await api('/portal/module', { methode: 'PUT', daten: { module: Object.keys(wahl).filter((k) => wahl[k]), bestaetigt: true } });
      wahl = {}; stand = await api('/portal');
      toast('Buchung bestätigt.');
      location.hash = '#/dashboard';
    } catch (e) { toast(e.message); pruefe(); }
  });
}

function zeichnen() {
  const ansicht = (location.hash.match(/^#\/(\w+)/) || [])[1] || 'dashboard';
  kopfZeichnen(ansicht);
  if (!stand.verein) { ohneVerein(); return; }
  if (ansicht === 'module') modulwahl(); else dashboard();
}

async function laden() {
  stand = await api('/portal');
  if (stand.verein) localStorage.setItem(LS_VEREIN, stand.verein.verein_id);
  zeichnen();
}

async function start() {
  $('#abmelden').addEventListener('click', abmelden);
  $('#vereinWahl').addEventListener('change', async (e) => { localStorage.setItem(LS_VEREIN, e.target.value); wahl = {}; try { await laden(); } catch (f) { fehlerZeigen(f); } });
  window.addEventListener('hashchange', () => { if (stand) zeichnen(); });
  const p = new URLSearchParams(location.search);
  if (p.has('code') || p.has('error')) await codeEinloesen(p);
  if (!sessionStorage.getItem(SP.access) && !(await tokenErneuern())) { await anmeldungStarten(); return; }
  await laden();
}
start().catch(fehlerZeigen);
