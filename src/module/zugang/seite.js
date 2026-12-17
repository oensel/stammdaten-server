// Zentrale Anmelde- und Registrierseite (docs/zentrale-anmeldung.md): die einzige Anmeldemaske des Verbunds.
// Hajime Pro, Dojo Master Pro und Kyu-Manager Pro leiten hierher um: GET /anmelden?client=<app>&redirect_uri=<url>&state=<s>[&code_challenge=<S256>]
// Die Seite meldet an (oder übernimmt die laufende Sitzung über das Cookie), erzwingt die Prüfer-PIN und springt mit ?code=&state= zurück.

export const anmeldeseite = `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Anmelden – Judo-Verbund</title>
<meta name="color-scheme" content="light dark">
<style>
  /* Farben wie Hajime Pro / Dojo Master Pro / Kyu-Manager Pro: Dojo-Blau, Reispapier mit Gewebemuster; dunkel nach dem Betriebssystem */
  :root {
    color-scheme: light;
    --bg: #fcf9f2; --karte: #ffffff; --primaer: #1e3a8a; --primaer-hover: #172554; --text: #1e293b; --grau: #64748b; --rand: #d9d4c7;
    --feld: #ffffff; --fehler: #b91c1c; --marke: #14234f; --schatten: 0 10px 30px rgba(30, 58, 138, .06); --zeichen: rgba(30, 58, 138, .05);
    --gewebe: rgba(217, 212, 199, .15); --verlauf: linear-gradient(90deg, #fcf9f2, #fbf7ed);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      color-scheme: dark;
      --bg: #0b0f19; --karte: #111827; --primaer: #3b82f6; --primaer-hover: #60a5fa; --text: #f3f4f6; --grau: #9ca3af; --rand: #1f2937;
      --feld: #0b1220; --fehler: #f87171; --marke: #ffffff; --schatten: 0 12px 40px rgba(0, 0, 0, .5); --zeichen: rgba(255, 255, 255, .035);
      --gewebe: rgba(31, 41, 55, .4); --verlauf: linear-gradient(90deg, #0b0f19, #090c14);
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; font-family: Roboto, "Segoe UI", system-ui, sans-serif; color: var(--text);
         background: repeating-linear-gradient(45deg, var(--gewebe) 0, var(--gewebe) 2px, transparent 2px, transparent 10px),
                     repeating-linear-gradient(-45deg, var(--gewebe) 0, var(--gewebe) 2px, transparent 2px, transparent 10px), var(--verlauf); }
  body::before { content: "柔道"; position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 42vmin; color: var(--zeichen); z-index: -1; pointer-events: none; }
  .karte { width: min(420px, 94vw); background: var(--karte); border: 2px solid var(--rand); border-radius: 4px; box-shadow: var(--schatten); padding: 28px; }
  /* Wortbildmarke wie in den Apps: Symbol, Name, gesperrter Untertitel */
  .marke { display: flex; align-items: center; justify-content: center; gap: .8em; font-size: 17.4px; margin: 0 0 22px; }
  .marke img { flex: none; width: 3.2em; height: 3.3em; object-fit: contain; }
  .marke div { width: max-content; }
  .marke b { display: block; font-size: 1em; font-weight: 900; text-transform: uppercase; color: var(--marke); line-height: 1; white-space: nowrap; }
  .marke small { display: block; margin-top: .45em; font-size: .52em; letter-spacing: .3em; text-transform: uppercase; color: var(--grau); font-weight: 700; line-height: 1; white-space: nowrap; }
  .reiter { display: flex; border-bottom: 2px solid var(--rand); margin-bottom: 18px; }
  .reiter button { flex: 1; background: none; border: 0; padding: 10px; font: inherit; cursor: pointer; color: var(--grau); border-bottom: 3px solid transparent; margin-bottom: -2px; }
  .reiter button[aria-selected="true"] { color: var(--primaer); border-bottom-color: var(--primaer); font-weight: 700; }
  label { display: block; font-size: .85rem; font-weight: 700; color: var(--grau); margin: 12px 0 4px; }
  input { width: 100%; padding: 10px 12px; font: inherit; color: var(--text); background: var(--feld); border: 2px solid var(--rand); border-radius: 4px; }
  input:focus { outline: none; border-color: var(--primaer); }
  button.haupt { width: 100%; margin-top: 18px; padding: 12px; font: inherit; font-weight: 700; color: #fff; background: var(--primaer); border: 0; border-radius: 4px; cursor: pointer; }
  button.haupt:hover { background: var(--primaer-hover); }
  button.haupt:disabled { opacity: .6; cursor: wait; }
  button.neben { width: 100%; margin-top: 10px; padding: 10px; font: inherit; color: var(--text); background: none; border: 2px solid var(--rand); border-radius: 4px; cursor: pointer; }
  .hinweis, p { color: var(--grau); font-size: .9rem; }
  .fehler { color: var(--fehler); font-size: .9rem; font-weight: 700; margin-top: 12px; min-height: 1.2em; }
  .links { display: flex; justify-content: space-between; margin-top: 14px; font-size: .85rem; }
  a { color: var(--primaer); }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<main class="karte">
  <h1 class="marke"><picture id="logo" hidden><source id="logoDunkel" media="(prefers-color-scheme: dark)"><img id="logoHell" alt=""></picture><div><b id="titel">Judo-Verbund</b><small id="untertitel">Anmeldung</small></div></h1>

  <div class="reiter" role="tablist" id="reiter">
    <button type="button" role="tab" id="tabAnmelden" aria-selected="true">Anmelden</button>
    <button type="button" role="tab" id="tabRegistrieren" aria-selected="false">Registrieren</button>
  </div>

  <form id="formAnmelden" autocomplete="on">
    <label for="kennung">Benutzername oder E-Mail</label>
    <input id="kennung" name="username" autocomplete="username" autocapitalize="none" required>
    <label for="passwort">Passwort</label>
    <input id="passwort" name="password" type="password" autocomplete="current-password" required>
    <div id="codeGruppe" hidden>
      <label for="faktor">Code aus der Authenticator-App</label>
      <input id="faktor" inputmode="numeric" autocomplete="one-time-code">
    </div>
    <button class="haupt" type="submit">Anmelden</button>
    <div class="links"><a href="#" id="vergessen">Passwort vergessen?</a><a href="/datenschutz" target="_blank" rel="noopener">Datenschutz</a></div>
  </form>

  <form id="formRegistrieren" hidden>
    <div id="regQr" hidden>
      <label for="regVorname">Vorname</label><input id="regVorname" autocomplete="given-name">
      <label for="regNachname">Nachname</label><input id="regNachname" autocomplete="family-name">
      <label for="regBenutzer">Benutzername</label><input id="regBenutzer" autocapitalize="none" autocomplete="username">
    </div>
    <div id="regDokume">
      <p class="hinweis">Registriert wird über dein DokuMe-Konto. Dafür brauchst du die Browser-Erweiterung des Verbunds.</p>
      <label for="regEmail">E-Mail-Adresse (für die Anmeldung hier)</label><input id="regEmail" type="email" autocapitalize="none" autocomplete="email">
    </div>
    <label for="regPasswort">Passwort (mindestens 8 Zeichen)</label><input id="regPasswort" type="password" autocomplete="new-password">
    <label for="regPasswort2">Passwort wiederholen</label><input id="regPasswort2" type="password" autocomplete="new-password">
    <button class="haupt" type="submit" id="regKnopf">Registrieren</button>
  </form>

  <form id="formVergessen" hidden>
    <p>Neues Passwort über dein DokuMe-Konto: Du bestätigst dich in DokuMe (Browser-Erweiterung des Verbunds). Das neue Passwort gilt erst nach <span id="vgStunden">24</span> Stunden;
       bis dahin bleibt das alte gültig, und du bekommst eine Mail, mit der du die Änderung abbrechen kannst.</p>
    <label for="vgPasswort">Neues Passwort (mindestens 8 Zeichen)</label><input id="vgPasswort" type="password" autocomplete="new-password">
    <label for="vgPasswort2">Neues Passwort wiederholen</label><input id="vgPasswort2" type="password" autocomplete="new-password">
    <button class="haupt" type="submit">Weiter zu DokuMe</button>
    <button class="neben" type="button" id="vgZurueck">Zurück zur Anmeldung</button>
  </form>

  <div id="warten" hidden>
    <p id="wartenText">Bitte schließe die Registrierung im DokuMe-Fenster ab. Diese Seite wartet und meldet dich danach an.</p>
    <button class="neben" type="button" id="wartenAbbrechen">Abbrechen</button>
  </div>

  <form id="formPin" hidden>
    <p id="pinText">Als Kyu-Prüfer brauchst du eine PIN. Du gibst sie in der Halle vor jeder Prüfung ein, auch ohne Internet.</p>
    <label for="pin">PIN (4 bis 8 Ziffern)</label><input id="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="8">
    <label for="pin2">PIN wiederholen</label><input id="pin2" type="password" inputmode="numeric" autocomplete="off" maxlength="8">
    <div id="pinPwGruppe">
      <label for="pinPasswort">Passwort zur Bestätigung</label><input id="pinPasswort" type="password" autocomplete="current-password">
    </div>
    <button class="haupt" type="submit">PIN speichern</button>
    <button class="neben" type="button" id="pinSpaeter" hidden>Zurück zur App</button>
  </form>

  <div id="fertig" hidden><p id="fertigText">Gespeichert.</p></div>
  <p class="fehler" id="fehler" role="alert"></p>
</main>
<script>
(() => {
  const $ = (id) => document.getElementById(id);
  const p = new URLSearchParams(location.search);
  const client = p.get('client') || '';
  const ruecksprung = p.get('redirect_uri') || '';
  const zustand = p.get('state') || '';
  const challenge = p.get('code_challenge') || '';
  const modus = p.get('modus') || 'anmelden'; // anmelden | registrieren | pin
  const qrToken = p.get('token') || '';
  // Wortbildmarke je App; Logos liefert der Stammdaten-Server selbst (/anmelden/logo/<app>[-dunkel].png). Unbekannt: neutraler Kopf.
  const MARKEN = {
    'hajime-pro': ['Hajime Pro', 'Judo Tournament Manager'],
    'dojo-master-pro': ['Dojo Master Pro', 'Judo Club Manager'],
    'kyu-manager-pro': ['Kyu-Manager Pro', 'Kyu-Ausbildung'],
  };
  if (Object.prototype.hasOwnProperty.call(MARKEN, client)) {
    $('titel').textContent = MARKEN[client][0]; $('untertitel').textContent = MARKEN[client][1];
    $('logoHell').src = '/anmelden/logo/' + client + '.png'; $('logoDunkel').srcset = '/anmelden/logo/' + client + '-dunkel.png';
    $('logo').hidden = false; document.title = 'Anmelden – ' + MARKEN[client][0];
  }
  // Stammdaten-Konsole: nur Super-Admins (der Server stellt anderen keinen Code aus); darum ohne Registrierung und ohne Passwort vergessen über DokuMe
  const nurSuperAdmin = client === 'stammdaten-konsole';
  if (nurSuperAdmin) {
    $('titel').textContent = 'Stammdaten-Konsole'; $('untertitel').textContent = 'Nur für Super-Admins';
    $('logoHell').src = '/anmelden/logo/stammdaten-konsole.png'; $('logoDunkel').srcset = '/anmelden/logo/stammdaten-konsole-dunkel.png';
    $('logo').hidden = false; document.title = 'Anmelden – Stammdaten-Konsole';
    for (const id of ['reiter', 'vergessen']) $(id).style.display = 'none';
  }
  let accessToken = null; let passwortImSpeicher = null; let dokume = null;

  const fehler = (t) => { $('fehler').textContent = t || ''; };
  const zeige = (id) => { for (const x of ['formAnmelden', 'formRegistrieren', 'formVergessen', 'warten', 'formPin', 'fertig']) $(x).hidden = x !== id; $('reiter').hidden = !['formAnmelden', 'formRegistrieren'].includes(id); fehler(''); };
  const tab = (reg) => { $('tabAnmelden').setAttribute('aria-selected', String(!reg)); $('tabRegistrieren').setAttribute('aria-selected', String(reg)); zeige(reg ? 'formRegistrieren' : 'formAnmelden'); };
  $('tabAnmelden').onclick = () => tab(false);
  $('tabRegistrieren').onclick = () => tab(true);

  async function rufe(pfad, { methode = 'POST', daten, bearer } = {}) {
    const r = await fetch(pfad, { method: methode, credentials: 'same-origin', headers: { ...(daten ? { 'Content-Type': 'application/json' } : {}), ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}) }, body: daten ? JSON.stringify(daten) : undefined });
    let b = {}; try { b = await r.json(); } catch { b = {}; }
    if (!r.ok) { const e = new Error(b.detail || b.message || b.title || ('Fehler ' + r.status)); e.status = r.status; e.code = b.code || b.fehler || b.error; throw e; }
    return b;
  }
  const claims = (t) => JSON.parse(decodeURIComponent(escape(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))));

  async function zurApp() {
    const c = await rufe('/v2/anmeldung/code', { daten: { client, redirect_uri: ruecksprung, ...(challenge ? { code_challenge: challenge, code_challenge_method: 'S256' } : {}) }, bearer: accessToken });
    const u = new URL(ruecksprung);
    u.searchParams.set('code', c.code);
    if (zustand) u.searchParams.set('state', zustand);
    location.replace(u.href);
  }

  async function angemeldet(antwort) {
    accessToken = antwort.access_token;
    const c = claims(accessToken);
    if (c.muss_passwort_aendern) { fehler('Bitte lege zuerst ein eigenes Passwort fest (Link aus der Mail).'); zeige('formAnmelden'); return; }
    if (c.pin_pflicht || modus === 'pin') {
      zeige('formPin');
      $('pinPwGruppe').hidden = !!passwortImSpeicher;
      $('pinSpaeter').hidden = !!c.pin_pflicht;
      if (!c.pin_pflicht) $('pinText').textContent = 'Neue Prüfer-PIN festlegen. Die alte PIN gilt in den Apps bis zum nächsten Abgleich.';
      $('pin').focus();
      return;
    }
    await zurApp();
  }

  $('formAnmelden').onsubmit = async (ev) => {
    ev.preventDefault(); fehler('');
    const knopf = ev.submitter; if (knopf) knopf.disabled = true;
    try {
      const daten = { benutzername: $('kennung').value.trim(), passwort: $('passwort').value, client_id: client, client_typ: 'web' };
      if (!$('codeGruppe').hidden && $('faktor').value.trim()) daten.code = $('faktor').value.trim();
      const r = await rufe('/auth/login', { daten });
      if (r.zweiter_faktor === 'einrichten') { fehler('Bitte zuerst den zweiten Faktor in der Verwaltung einrichten.'); return; }
      passwortImSpeicher = daten.passwort;
      await angemeldet(r);
    } catch (e) {
      if (/faktor|code/i.test(e.code || '') && $('codeGruppe').hidden) { $('codeGruppe').hidden = false; $('faktor').focus(); fehler('Bitte den Code aus der Authenticator-App eingeben.'); }
      else fehler(e.message);
    } finally { if (knopf) knopf.disabled = false; }
  };

  $('formPin').onsubmit = async (ev) => {
    ev.preventDefault(); fehler('');
    const pin = $('pin').value;
    if (!/^[0-9]{4,8}$/.test(pin)) return fehler('Die PIN besteht aus 4 bis 8 Ziffern.');
    if (pin !== $('pin2').value) return fehler('Die beiden PINs stimmen nicht überein.');
    try {
      await rufe('/v2/pruefer-pin', { methode: 'PUT', daten: { pin, passwort: passwortImSpeicher || $('pinPasswort').value }, bearer: accessToken });
      passwortImSpeicher = null;
      await zurApp();
    } catch (e) { fehler(e.message); }
  };
  $('pinSpaeter').onclick = () => zurApp().catch((e) => fehler(e.message));

  /* Registrierung: mit QR-Code eines Vereins (?token=) direkt, sonst über DokuMe und die Browser-Erweiterung */
  $('regQr').hidden = !qrToken; $('regDokume').hidden = !!qrToken;
  window.addEventListener('message', (e) => { if (e.source === window && e.origin === location.origin && e.data && e.data.typ === 'kmp-dokume-da') $('regKnopf').textContent = 'Weiter zu DokuMe'; });
  window.postMessage({ typ: 'kmp-dokume-hallo' }, location.origin);

  async function nachRegistrierungAnmelden(benutzername, passwort) {
    passwortImSpeicher = passwort;
    await angemeldet(await rufe('/auth/login', { daten: { benutzername, passwort, client_id: client, client_typ: 'web' } }));
  }

  $('formRegistrieren').onsubmit = async (ev) => {
    ev.preventDefault(); fehler('');
    const pw = $('regPasswort').value;
    if (pw.length < 8) return fehler('Das Passwort braucht mindestens 8 Zeichen.');
    if (pw !== $('regPasswort2').value) return fehler('Die Passwörter stimmen nicht überein.');
    try {
      if (qrToken) {
        const benutzername = $('regBenutzer').value.trim();
        await rufe('/v2/auth/registrieren', { daten: { token: qrToken, benutzername, vorname: $('regVorname').value.trim(), nachname: $('regNachname').value.trim(), passwort: pw } });
        return await nachRegistrierungAnmelden(benutzername, pw);
      }
      const email = $('regEmail').value.trim();
      const fenster = window.open('about:blank', '_blank');
      const a = await rufe('/v2/registrierung/start', { daten: { anwendung: client, benutzername: email, passwort: pw } });
      window.postMessage({ typ: 'kmp-dokume-auftrag', art: 'registrierung', auftrag: a.auftrag, gueltig_bis: a.gueltig_bis, ziel: new URL('/v2/registrierung/dokume', location.href).href }, location.origin);
      if (fenster) fenster.location.href = 'https://djb.dokume.app/'; else window.open('https://djb.dokume.app/', '_blank');
      dokume = { email, pw, auftrag: a.auftrag, timer: setInterval(warte, 2000) };
      $('wartenText').textContent = 'Bitte schließe die Registrierung im DokuMe-Fenster ab. Diese Seite wartet und meldet dich danach an.';
      zeige('warten');
    } catch (e) { fehler(e.message); }
  };
  async function warte() {
    if (!dokume) return;
    try {
      const s = await rufe('/v2/registrierung/stand?auftrag=' + encodeURIComponent(dokume.auftrag), { methode: 'GET' });
      if (s.status === 'offen') return;
      const d = dokume; clearInterval(d.timer); dokume = null;
      if (s.status === 'fertig' && d.vergessen) {
        zeige('fertig');
        const ab = s.wirksam_ab ? new Date(s.wirksam_ab).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : 'in 24 Stunden';
        $('fertigText').textContent = 'Dein neues Passwort gilt ab ' + ab + ' Uhr. Bis dahin gilt dein bisheriges Passwort. Wenn zum Konto eine E-Mail-Adresse hinterlegt ist, bekommst du eine Mail mit einem Link zum Abbrechen.';
      } else if (s.status === 'fertig') await nachRegistrierungAnmelden(d.email, d.pw);
      else { tab(!d.vergessen); fehler('Die Anfrage ist abgelaufen. Bitte erneut starten.'); }
    } catch (e) { fehler(e.message); }
  }
  $('wartenAbbrechen').onclick = () => { if (dokume) clearInterval(dokume.timer); dokume = null; tab(true); };
  /* Passwort vergessen: über DokuMe, wirksam erst nach der Wartezeit (Server: dokumeZuruecksetzenStunden, Standard 24 h) */
  $('vergessen').onclick = (ev) => { ev.preventDefault(); zeige('formVergessen'); $('reiter').hidden = true; };
  $('vgZurueck').onclick = () => tab(false);
  $('formVergessen').onsubmit = async (ev) => {
    ev.preventDefault(); fehler('');
    const pw = $('vgPasswort').value;
    if (pw.length < 8) return fehler('Das Passwort braucht mindestens 8 Zeichen.');
    if (pw !== $('vgPasswort2').value) return fehler('Die Passwörter stimmen nicht überein.');
    try {
      const fenster = window.open('about:blank', '_blank');
      const a = await rufe('/v2/passwort-vergessen/dokume', { daten: { passwort_neu: pw } });
      window.postMessage({ typ: 'kmp-dokume-auftrag', art: 'passwort', auftrag: a.auftrag, gueltig_bis: a.gueltig_bis, ziel: new URL('/v2/registrierung/dokume', location.href).href }, location.origin);
      if (fenster) fenster.location.href = 'https://djb.dokume.app/'; else window.open('https://djb.dokume.app/', '_blank');
      dokume = { vergessen: true, auftrag: a.auftrag, timer: setInterval(warte, 2000) };
      $('wartenText').textContent = 'Bitte bestätige im DokuMe-Fenster, dass du das neue Passwort willst. Diese Seite wartet.';
      zeige('warten');
    } catch (e) { fehler(e.message); }
  };

  async function start() {
    if (!client || !ruecksprung) { $('formAnmelden').hidden = true; $('reiter').hidden = true; fehler('Bitte die Anmeldung aus einer App heraus öffnen.'); return; }
    {
      try {
        const a = await rufe('/v2/anmeldung/client?client=' + encodeURIComponent(client) + '&redirect_uri=' + encodeURIComponent(ruecksprung), { methode: 'GET' });
        if (!Object.prototype.hasOwnProperty.call(MARKEN, client)) document.title = 'Anmelden – ' + a.name;
      } catch (e) { $('formAnmelden').hidden = true; $('reiter').hidden = true; fehler(e.message); return; }
    }
    if (!nurSuperAdmin && (modus === 'registrieren' || qrToken)) tab(true);
    // Laufende Sitzung (Cookie) übernehmen: keine erneute Eingabe
    try { await angemeldet(await rufe('/oauth/token', { daten: { grant_type: 'refresh_token', client_id: client } })); }
    catch { /* keine Sitzung: Maske bleibt */ }
  }
  start();
})();
</script>
</body>
</html>
`;
