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
<style>
  :root { --rot: #b3261e; --text: #1d1b20; --grau: #605d66; --rand: #cac4d0; --flaeche: #ffffff; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
         color: var(--text); background: #f4f1ec; }
  body::before { content: "柔道"; position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 42vmin; color: rgba(0,0,0,.04); z-index: -1; }
  .karte { width: min(420px, 94vw); background: var(--flaeche); border-radius: 16px; box-shadow: 0 8px 32px rgba(0,0,0,.12); padding: 28px; }
  .kopf { display: flex; align-items: center; gap: 12px; margin-bottom: 18px; }
  .kopf img { width: 44px; height: 44px; object-fit: contain; }
  .kopf h1 { font-size: 1.25rem; margin: 0; }
  .kopf p { margin: 2px 0 0; color: var(--grau); font-size: .9rem; }
  .reiter { display: flex; border-bottom: 1px solid var(--rand); margin-bottom: 18px; }
  .reiter button { flex: 1; background: none; border: 0; padding: 10px; font: inherit; cursor: pointer; color: var(--grau); border-bottom: 3px solid transparent; }
  .reiter button[aria-selected="true"] { color: var(--text); border-bottom-color: var(--rot); font-weight: 600; }
  label { display: block; font-size: .9rem; margin: 12px 0 4px; }
  input { width: 100%; padding: 10px 12px; font: inherit; border: 1px solid var(--rand); border-radius: 8px; }
  input:focus { outline: 2px solid var(--rot); outline-offset: 1px; }
  button.haupt { width: 100%; margin-top: 18px; padding: 12px; font: inherit; font-weight: 600; color: #fff; background: var(--rot); border: 0; border-radius: 8px; cursor: pointer; }
  button.haupt:disabled { opacity: .6; cursor: wait; }
  button.neben { width: 100%; margin-top: 10px; padding: 10px; font: inherit; background: none; border: 1px solid var(--rand); border-radius: 8px; cursor: pointer; }
  .hinweis { color: var(--grau); font-size: .85rem; margin-top: 10px; }
  .fehler { color: var(--rot); font-size: .9rem; margin-top: 12px; min-height: 1.2em; }
  .links { display: flex; justify-content: space-between; margin-top: 14px; font-size: .85rem; }
  a { color: var(--rot); }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<main class="karte">
  <div class="kopf"><img id="symbol" alt="" hidden><div><h1 id="titel">Anmelden</h1><p id="untertitel">Judo-Verbund</p></div></div>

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
        $('untertitel').textContent = 'weiter zu ' + a.name; document.title = 'Anmelden – ' + a.name;
        if (a.symbol && /^(https:|\\/)/.test(a.symbol)) { $('symbol').src = a.symbol; $('symbol').hidden = false; }
      } catch (e) { $('formAnmelden').hidden = true; $('reiter').hidden = true; fehler(e.message); return; }
    }
    if (modus === 'registrieren' || qrToken) tab(true);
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
