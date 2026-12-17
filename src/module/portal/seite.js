// Portal auf hajime-pro.de (GET / und GET /portal): Dashboard und Modulwahl des Vereins. Oberfläche, keine API – darum ohne /v2.
// Die Seite ist nur das Gerüst; Stil und Skript liegen in public/portal/, damit die CSP ohne 'unsafe-inline' für Skripte auskommt.

/** Dateien unter /portal/<datei>: nur diese Namen werden ausgeliefert. */
export const PORTAL_DATEIEN = {
  'portal.css': 'text/css; charset=utf-8',
  'portal.js': 'text/javascript; charset=utf-8',
  'gi.png': 'image/png',
  'gi-hell.png': 'image/png',
  'outfit.woff2': 'font/woff2',
};

/** CSP des Portals; herkuenfte = Adressen der Apps, deren Übersicht das Dashboard abfragt (Dojo Master Pro, Turnier-Manager). */
export const portalCsp = (herkuenfte = []) => `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'${herkuenfte.map((h) => ` ${h}`).join('')}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;
export const PORTAL_CSP = portalCsp();

export const portalseite = `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Hajime Pro – your Judo Software</title>
<link rel="icon" href="/portal/gi.png">
<link rel="stylesheet" href="/portal/portal.css">
<script type="module" src="/portal/portal.js"></script>
</head>
<body>
<header class="kopf" id="kopf" hidden>
  <a class="logo hell" href="/portal#/dashboard"><img src="/portal/gi-hell.png" alt=""><span class="wort"><b>HAJIME PRO</b><span>your Judo Software</span></span></a>
  <nav id="nav"></nav>
  <div class="verein"><label for="vereinWahl">Verein</label> <select id="vereinWahl"></select>
    <button type="button" class="abmelden" id="abmelden">Abmelden</button></div>
</header>
<main id="inhalt"><p class="leise">Anmeldung läuft …</p></main>
<div class="toast" id="toast" role="status" hidden></div>
</body>
</html>`;
