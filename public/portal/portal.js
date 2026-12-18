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

// Logo der App wie auf der Anmeldeseite
const bild = (m) => `<span class="bild logo"><img src="/anmelden/logo/${encodeURIComponent(m.schluessel)}.png?v=2" alt=""></span>`;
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

/**
 * Übersicht direkt aus einer App (Dojo Master Pro, Turnier-Manager): dasselbe Stammdaten-Token, die App prüft es selbst.
 * Liefert die Antwort oder { fehler }; ein Fehler einer App lässt das übrige Dashboard stehen.
 */
async function appAbruf(basis, pfad, nochmal = true) {
  try {
    const kopf = { Authorization: 'Bearer ' + sessionStorage.getItem(SP.access) };
    const verein = localStorage.getItem(LS_VEREIN);
    if (verein) kopf['X-Verein'] = verein;
    const r = await fetch(new URL(pfad, basis).href, { headers: kopf, signal: AbortSignal.timeout(8000) });
    if (r.status === 401 && nochmal && await tokenErneuern()) return appAbruf(basis, pfad, false);
    const d = await r.json().catch(() => null);
    return r.ok ? d : { fehler: d?.fehler || d?.error || 'nicht erreichbar' };
  } catch { return { fehler: 'nicht erreichbar' }; }
}

// ---------- Zustand und Ansichten ----------
let stand = null; // Antwort von GET /v2/portal
let ausApps = {};  // { verwaltung, turniere } aus Dojo Master Pro und dem Turnier-Manager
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
  // Allgemeine Kennzahlen oben: Mitglieder (mit Verwaltung & Finanzen oder Training & Prüfung), Kontostand (Verwaltung & Finanzen,
  // nur wenn Dojo Master Pro ihn liefert), Prüfungen des laufenden Jahres (Training & Prüfung)
  const hat = (s) => stand.module.some((m) => m.schluessel === s && m.gebucht);
  const v = ausApps.verwaltung; const k = v && !v.fehler ? v.kontostand : null;
  const kyu = stand.module.find((m) => m.schluessel === 'kyu-manager-pro' && m.gebucht);
  const jahr = new Date().getFullYear();
  const pruefungen = kyu?.daten?.find((d) => d.titel === `Prüfungen ${jahr}`);
  const kz = (titel, wert, zusatz = '', klasse = '') => `<div class="kz${klasse}"><span>${esc(titel)}</span><b>${wert}</b>${zusatz}</div>`;
  const kennzahlen = [
    stand.kennzahlen.mitglieder != null && (hat('dojo-master-pro') || hat('kyu-manager-pro')) ? kz('Aktive Mitglieder', esc(stand.kennzahlen.mitglieder)) : '',
    k && Number.isFinite(k.cent) ? kz('Kontostand', esc(euro(k.cent)), k.stand ? `<small>Stand ${esc(new Date(k.stand).toLocaleDateString('de-DE'))}${k.konten > 1 ? ` · ${esc(k.konten)} Konten` : ''}</small>` : '', k.cent < 0 ? ' minus' : '') : '',
    pruefungen ? kz(`Prüfungen ${jahr}`, esc(pruefungen.wert)) : '',
  ].join('');
  const kachel = (m) => {
    const b = MODULE[m.schluessel]; const url = einstieg(m);
    if (m.gebucht && m.schluessel === 'dojo-master-pro') return verwaltungsKachel(m, b, url);
    // Der Pfeil öffnet die App im neuen Tab; die Anmeldung dort läuft über dasselbe SSO-Cookie
    const pfeil = m.gebucht && url ? `<a class="pfeil" href="${esc(url)}" target="_blank" rel="noopener" title="${esc(m.name)} im neuen Tab öffnen" aria-label="${esc(m.name)} öffnen">→</a>` : '';
    const kopf = `<header>${bild(m)}<h3>${esc(m.name)}</h3>${pfeil}</header>`;
    if (m.gebucht) {
      const tk = m.schluessel === 'hajime-pro' ? turnierKennzahlen() : { werte: [], planer: null };
      const daten = [...(m.daten ?? []), ...tk.werte].map((k) => `<div class="wert"><b>${esc(k.wert)}</b><span>${esc(k.titel)}${k.cent ? ` · ${euro(k.cent)}` : ''}</span></div>`).join('');
      return `<section class="kachel">${kopf}${daten ? `<div class="werte">${daten}</div>` : ''}${planerHtml(tk.planer)}
        <ul>${b.punkte.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></section>`;
    }
    return `<section class="kachel gesperrt">${kopf}<div class="gesperrt-inhalt">${esc(m.name)} ist für deinen Verein nicht gebucht.
      ${admin ? `<a class="knopf" href="#/module">Hinzubuchen · ${euro(m.preis_cent)}/Monat</a>` : '<span class="klein">Frag deinen Vereins-Admin.</span>'}</div></section>`;
  };
  $('#inhalt').innerHTML = `<h1>Willkommen</h1>
    <p class="unterzeile">${esc(stand.verein.name)} · Das Wichtigste aus allen gebuchten Modulen</p>
    ${kennzahlen ? `<div class="kennzahlen">${kennzahlen}</div>` : ''}
    <div class="raster">${stand.module.map(kachel).join('')}</div>`;
  // Kreisdiagramme: Prozent per CSSOM setzen (die CSP verbietet style-Attribute)
  document.querySelectorAll('.ring[data-p]').forEach((e) => e.style.setProperty('--p', e.dataset.p));
}

// ---------- Verwaltung & Finanzen: Kalender und offene Punkte ----------
const WOCHENTAG = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const tagText = (t) => { const d = new Date(`${t}T12:00:00`); return `${WOCHENTAG[d.getDay()]} ${d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })}`; };
const uhrzeit = (b) => { const m = String(b || '').match(/[T ](\d{2}:\d{2})/); return m && m[1] !== '00:00' ? m[1] : ''; };

/** Kalender aus drei Quellen: Termine (Dojo Master Pro), Prüfungen (Training & Prüfung), Turniere (Turnier-Manager). */
function kalenderEintraege() {
  const v = ausApps.verwaltung; const e = [];
  for (const t of (v && !v.fehler && v.termine) || []) e.push({ datum: t.datum || String(t.beginn).slice(0, 10), zeit: t.ganztaegig ? '' : uhrzeit(t.beginn), titel: t.titel, ort: t.ort, art: 'termin', marke: t.kategorie || 'Termin' });
  for (const p of stand.verwaltung?.pruefungen || []) e.push({ datum: p.datum, zeit: '', titel: p.titel, ort: p.ort, art: 'pruefung', marke: 'Prüfung' });
  const tu = ausApps.turniere;
  for (const t of (tu && !tu.fehler && tu.turniere) || []) e.push({ datum: t.datum, zeit: '', titel: t.bezeichnung, ort: t.ort, art: 'turnier', marke: t.ausrichter ? 'Turnier · Ausrichter' : 'Turnier' });
  return e.filter((x) => x.datum).sort((a, b) => (a.datum + a.zeit).localeCompare(b.datum + b.zeit)).slice(0, 14);
}

/**
 * Kachel Turnier- und Event-Manager aus den eigenen (ausgerichteten) anstehenden Turnieren: Anzahl ab einem Turnier,
 * gemeldete Teilnehmer erst, wenn welche gemeldet sind, und der Fortschritt des Event-Planers über alle Turniere mit Aufgaben.
 */
function turnierKennzahlen() {
  const t = ausApps.turniere;
  if (!t || t.fehler || !Array.isArray(t.turniere)) return { werte: [], planer: null };
  const eigene = t.turniere.filter((x) => x.ausrichter);
  if (!eigene.length) return { werte: [], planer: null };
  const werte = [{ titel: eigene.length === 1 ? 'Zukünftiges Turnier' : 'Zukünftige Turniere', wert: eigene.length }];
  const teilnehmer = eigene.reduce((n, x) => n + (Number(x.teilnehmer) || 0), 0);
  if (teilnehmer > 0) werte.push({ titel: 'Gemeldete Teilnehmer', wert: teilnehmer });
  const mitPlaner = eigene.filter((x) => Number(x.orga?.gesamt) > 0);
  if (!mitPlaner.length) return { werte, planer: null };
  const erledigt = mitPlaner.reduce((n, x) => n + (Number(x.orga.erledigt) || 0), 0);
  const gesamt = mitPlaner.reduce((n, x) => n + Number(x.orga.gesamt), 0);
  return { werte, planer: { prozent: Math.round((erledigt * 100) / gesamt), erledigt, gesamt, naechstes: mitPlaner[0] } };
}
function planerHtml(p) {
  if (!p) return '';
  const n = p.naechstes;
  const wann = n.datum ? new Date(`${n.datum}T12:00:00`).toLocaleDateString('de-DE') : '';
  return `<div class="planer"><div class="ring" data-p="${p.prozent}" role="img" aria-label="${p.prozent} Prozent der Aufgaben erledigt"><div><b>${p.prozent}&nbsp;%</b><span>erledigt</span></div></div>
    <div class="planer-text"><b>Event-Planer</b><span>${esc(p.erledigt)} von ${esc(p.gesamt)} Aufgaben erledigt</span><small>Nächstes: ${esc(n.bezeichnung)}${wann ? ` · ${esc(wann)}` : ''}</small></div></div>`;
}

// Einstieg je App: Hajime Pro zeigt unter / die Landing-Page, darum dort /login.html; die anderen Apps starten unter /.
// Jede App bekommt den im Portal gewählten Verein als ?verein= mit (App-Wechsel), sonst öffnet sie den zuletzt dort aktiven.
const EINSTIEG = { 'hajime-pro': '/login.html' };
function einstieg(m) {
  const basis = sichereUrl(m.url);
  if (!basis) return basis;
  const u = new URL(EINSTIEG[m.schluessel] ?? '/', basis);
  const verein = localStorage.getItem(LS_VEREIN);
  if (verein) u.searchParams.set('verein', verein);
  return u.href;
}

function verwaltungsKachel(m, b, url) {
  const pfeil = url ? `<a class="pfeil" href="${esc(url)}" target="_blank" rel="noopener" title="${esc(m.name)} im neuen Tab öffnen" aria-label="${esc(m.name)} öffnen">→</a>` : '';
  const v = ausApps.verwaltung;
  const laedt = v === undefined;
  const eintraege = kalenderEintraege();
  // Agenda: je Tag eine Zeile, links Wochentag und Datum, rechts die Termine des Tages (Uhrzeit nur, wenn es eine gibt)
  const tage = [];
  for (const x of eintraege) { if (tage.at(-1)?.datum !== x.datum) tage.push({ datum: x.datum, liste: [] }); tage.at(-1).liste.push(x); }
  const kalender = tage.map((t) => {
    const d = new Date(`${t.datum}T12:00:00`);
    const termine = t.liste.map((x) => `<li class="eintrag ${x.art}"><span class="was">${x.zeit ? `<span class="zeit">${esc(x.zeit)}</span>` : ''}${esc(x.titel)}${x.ort ? `<small>${esc(x.ort)}</small>` : ''}</span><span class="marke-k">${esc(x.marke)}</span></li>`).join('');
    return `<li class="tag"><div class="datum" title="${esc(tagText(t.datum))}"><span>${esc(WOCHENTAG[d.getDay()])}</span><b>${esc(d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }))}</b></div><ul>${termine}</ul></li>`;
  }).join('');
  const quellenFehler = [v?.fehler && 'Dojo Master Pro', ausApps.turniere?.fehler && 'Turnier-Manager'].filter(Boolean);
  const lizenzen = stand.verwaltung?.lizenzen;
  const punkt = (titel, wert, zusatz = '') => (wert == null ? '' : `<li class="${wert ? 'offen' : ''}"><b>${esc(wert)}</b><span>${titel}${zusatz}</span></li>`);
  const ok = v && !v.fehler;
  const offen = [
    punkt('Mails im Eingang', ok ? v.mails : null),
    punkt('Offene Mitgliedsanträge', ok ? v.antraege : null),
    punkt('Anwärteranfragen', ok ? v.anwaerter : null),
    punkt('Auslaufende Lizenzen', lizenzen ? lizenzen.length : null, ' <small>(90 Tage)</small>'),
  ].join('');
  return `<section class="kachel breit"><header>${bild(m)}<h3>${esc(m.name)}</h3>${pfeil}</header>
    <div class="verwaltung">
      <div class="kalender"><h4>Kalender <small>nächste 30 Tage</small></h4>
        ${laedt ? '<p class="klein">Wird geladen …</p>' : kalender ? `<ul class="agenda">${kalender}</ul>` : '<p class="klein">Keine anstehenden Termine.</p>'}
        ${v?.eingerichtet === false ? '<p class="klein">Dojo Master Pro ist für den Verein noch nicht eingerichtet: Öffne es einmal als Vereins-Admin.</p>' : ''}
        ${quellenFehler.length ? `<p class="klein">Nicht erreichbar: ${esc(quellenFehler.join(', '))}.</p>` : ''}</div>
      <div class="offen"><h4>Zu erledigen</h4>${offen ? `<ul class="punkte">${offen}</ul>` : `<p class="klein">${laedt ? 'Wird geladen …' : 'Nichts für deine Rolle.'}</p>`}</div>
    </div></section>`;
}

function modulwahl() {
  const admin = stand.darf_buchen;
  if (!admin) { location.hash = '#/dashboard'; return; }
  const vorher = Object.fromEntries(stand.module.map((m) => [m.schluessel, m.gebucht]));
  if (!Object.keys(wahl).length) wahl = { ...vorher };
  // Stand neben dem Schalter; eine Änderung steht farbig an derselben Stelle, damit die Karten nicht verrutschen
  const standText = (m) => (!vorher[m.schluessel] && wahl[m.schluessel] ? '<span class="neu">Wird gebucht</span>'
    : vorher[m.schluessel] && !wahl[m.schluessel] ? '<span class="weg">Wird abbestellt</span>'
      : `<span>${wahl[m.schluessel] ? 'Gebucht' : 'Nicht gebucht'}</span>`);
  const gewaehlt = stand.module.filter((m) => wahl[m.schluessel]);
  const summe = (l) => l.reduce((s, m) => s + (m.preis_cent ?? 0), 0);
  const alt = summe(stand.module.filter((m) => vorher[m.schluessel])); const neu = summe(gewaehlt);
  const dazu = stand.module.filter((m) => !vorher[m.schluessel] && wahl[m.schluessel]);
  const weg = stand.module.filter((m) => vorher[m.schluessel] && !wahl[m.schluessel]);
  const geaendert = dazu.length + weg.length > 0;
  const namen = (l) => l.map((m) => `<b>${esc(m.name)}</b>`).join(' und ');
  const verein = `<b>${esc(stand.verein.name)}</b>`;
  const differenz = neu - alt;
  const betrag = differenz ? ` · ${differenz > 0 ? '+' : '−'} ${euro(Math.abs(differenz))} / Monat` : '';
  // Text der Bestätigung und des Knopfs je nach Änderung: buchen, abbestellen oder beides
  const art = !geaendert ? null : dazu.length && weg.length ? 'aendern' : dazu.length ? 'buchen' : 'abbestellen';
  const text = {
    buchen: { ok1: `Ich bestätige die kostenpflichtige Buchung von ${namen(dazu)} für ${verein} zum angezeigten Monatspreis.`, knopf: `Kostenpflichtig buchen${betrag}`, fertig: 'Buchung bestätigt.' },
    abbestellen: { ok1: `Ich bestätige, dass ${namen(weg)} für ${verein} abbestellt wird. Der Zugang über das Portal endet damit.`, knopf: `Abbestellen${betrag}`, fertig: 'Abbestellung bestätigt.' },
    aendern: { ok1: `Ich bestätige für ${verein} die Buchung von ${namen(dazu)} und die Abbestellung von ${namen(weg)}; künftig ${euro(neu)} im Monat.`, knopf: `Änderung bestätigen${betrag}`, fertig: 'Änderung bestätigt.' },
  }[art];
  const fuss = (m) => (m.immer_aktiv
    ? `<div class="modul-preis"><b>Kosten je Turnier</b><a href="/preise" target="_blank" rel="noopener">Preisliste</a></div>
       <div class="modul-stand immer"><span>Immer aktiv</span><small>ohne Monatsgebühr</small></div>`
    : `<div class="modul-preis"><b>${euro(m.preis_cent)}</b><span>pro Monat</span></div>
       <label class="schalter">${standText(m)}<input type="checkbox" data-modul="${esc(m.schluessel)}"${wahl[m.schluessel] ? ' checked' : ''}><span class="bahn"></span></label>`);
  $('#inhalt').innerHTML = `<h1>Module für ${esc(stand.verein.name)}</h1>
    <p class="unterzeile">Wähle die Module, die dein Verein nutzen möchte. Du kannst jederzeit Module dazunehmen oder abwählen.</p>
    <div class="module">${stand.module.map((m) => {
      const b = MODULE[m.schluessel];
      return `<article class="modul${wahl[m.schluessel] || m.immer_aktiv ? ' gewaehlt' : ''}">
        <div class="modul-kopf">${bild(m)}<div><h3>${esc(m.name)}</h3><small>${esc(b.unter)}</small></div></div>
        <ul>${b.punkte.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
        <div class="modul-fuss">${fuss(m)}</div>
      </article>`;
    }).join('')}</div>
    <div class="zusammenfassung">
      <div><h3>Deine Auswahl</h3>
        <table><tbody>${gewaehlt.map((m) => `<tr${m.immer_aktiv ? ' class="leise"' : ''}><td>${esc(m.name)}</td><td>${m.immer_aktiv ? 'je Turnier' : euro(m.preis_cent)}</td></tr>`).join('') || '<tr><td colspan="2" class="klein">Kein Modul gewählt.</td></tr>'}</tbody>
        <tfoot><tr><td>Monatlich gesamt</td><td>${euro(neu)}</td></tr></tfoot></table>
        ${geaendert ? `<p class="diff">Bisher ${euro(alt)} · künftig <b>${euro(neu)}</b> im Monat.</p>` : ''}
      </div>
      <div class="bestaetigen">
        ${geaendert ? `
        <label><input type="checkbox" id="ok1"><span>${text.ok1}</span></label>
        <label><input type="checkbox" id="ok2"><span>Ich bin berechtigt, für den Verein Verträge abzuschließen und zu kündigen. Abrechnung monatlich über den Verband.</span></label>
        <button type="button" class="knopf" id="buchen" disabled>${esc(text.knopf)}</button>`
    : '<p class="hinweis">Keine Änderungen. Schalte ein Modul an oder ab, um die Buchung zu ändern.</p>'}
      </div>
    </div>`;
  document.querySelectorAll('[data-modul]').forEach((c) => c.addEventListener('change', () => { wahl[c.dataset.modul] = c.checked; modulwahl(); }));
  if (!geaendert) return;
  const pruefe = () => { $('#buchen').disabled = !($('#ok1').checked && $('#ok2').checked); };
  $('#ok1').addEventListener('change', pruefe); $('#ok2').addEventListener('change', pruefe);
  $('#buchen').addEventListener('click', async () => {
    $('#buchen').disabled = true;
    try {
      await api('/portal/module', { methode: 'PUT', daten: { module: Object.keys(wahl).filter((k) => wahl[k]), bestaetigt: true } });
      // Neue Module stehen erst im erneuerten Token (aud) – sonst lehnen die Apps die Abfrage ab
      await tokenErneuern();
      wahl = {}; stand = await api('/portal'); appsLaden();
      toast(text.fertig);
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

/** Übersichten der gebuchten Apps nachladen; das Dashboard steht vorher schon (Kacheln zeigen „Wird geladen …“). */
async function appsLaden() {
  ausApps = {};
  const modul = (s) => stand.module?.find((m) => m.schluessel === s && m.gebucht && sichereUrl(m.url));
  const dojo = modul('dojo-master-pro'); const turnier = modul('hajime-pro');
  if (!dojo && !turnier) return;
  // Verwaltung nur mit Dojo Master Pro; Turniere für den Kalender und die Kachel des Turnier-Managers
  const [verwaltung, turniere] = await Promise.all([dojo ? appAbruf(dojo.url, '/api/portal/verwaltung') : null, turnier ? appAbruf(turnier.url, '/api/portal/turniere') : null]);
  ausApps = { ...(verwaltung ? { verwaltung } : {}), ...(turniere ? { turniere } : {}) };
  if (!location.hash.startsWith('#/module')) zeichnen();
}

async function laden() {
  stand = await api('/portal');
  if (stand.verein) localStorage.setItem(LS_VEREIN, stand.verein.verein_id);
  zeichnen();
  appsLaden();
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
