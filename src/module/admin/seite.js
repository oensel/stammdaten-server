// Super-Admin-Konsole des Judo-Verbunds: Oberfläche unter GET /admin (keine API, darum ohne /v2).
// Die Seite selbst ist nur das Gerüst; Stil und Skript liegen in public/admin/ (konsole.css, konsole.js), damit die
// Content-Security-Policy ohne 'unsafe-inline' für Skripte auskommt. Meldungen, Rückfragen und Eingaben kommen aus
// judo-common (public/admin/vendor/dialoge.js), nie alert/confirm/prompt.

/** Dateien unter /admin/<datei> und /admin/vendor/<datei>: nur diese Namen werden ausgeliefert. */
export const ADMIN_DATEIEN = {
  'konsole.css': 'text/css; charset=utf-8',
  'konsole.js': 'text/javascript; charset=utf-8',
};
export const ADMIN_VENDOR_DATEIEN = {
  'dialoge.js': 'text/javascript; charset=utf-8',
  'material-icons.woff2': 'font/woff2',
  'LICENSE-material-icons.txt': 'text/plain; charset=utf-8',
  'benutzermenue.js': 'text/javascript; charset=utf-8',
  'benutzermenue.css': 'text/css; charset=utf-8',
};

export const ADMIN_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export const adminseite = `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<title>Stammdaten-Konsole – Judo-Verbund</title>
<link rel="stylesheet" href="/admin/konsole.css">
<link rel="stylesheet" href="/admin/vendor/benutzermenue.css">
<script src="/admin/vendor/dialoge.js"></script>
<script type="module" src="/admin/konsole.js"></script>
</head>
<body>
<header class="kopf">
  <button type="button" class="nav-knopf" id="navKnopf" aria-expanded="false" aria-controls="nav" aria-label="Navigation öffnen">&#9776;</button>
  <a class="marke" href="/admin#/uebersicht">
    <img class="hell" src="/anmelden/logo/stammdaten-konsole.png" alt="">
    <img class="dunkel" src="/anmelden/logo/stammdaten-konsole-dunkel.png" alt="">
    <span><b>Stammdaten-Konsole</b><small>Super-Admin · Judo-Verbund</small></span>
  </a>
  <form class="suche" id="globaleSuche" role="search">
    <label class="nur-sr" for="sucheFeld">Globale Suche</label>
    <input id="sucheFeld" type="search" placeholder="Suchen: Verein, Benutzer, Stammdaten …" autocomplete="off">
  </form>
  <div id="benutzermenue"></div>
</header>
<div class="rahmen">
  <nav id="nav" class="nav" aria-label="Bereiche"></nav>
  <main id="inhalt" tabindex="-1"><p class="leise">Anmeldung läuft …</p></main>
</div>
</body>
</html>`;
