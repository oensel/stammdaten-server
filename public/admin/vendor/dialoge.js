// Kopie aus judo-common 0.4.1 (Commit f6edde2), design/dialoge/dialoge.js – nicht hier ändern, Änderungen nur in judo-common.
// Meldungen und Dialoge (Ersatz für alert/confirm/prompt) als Fenster mit farbiger Titelleiste.
// Zentral in judo-common (design/dialoge/), in allen Apps des Verbunds gleich – nicht mehr in Apps kopieren (siehe README.md).
// Keine Abhängigkeit zu Stylesheets oder Skripten der Anwendung; die Dialoge sind <dialog>-Elemente und liegen so
// auch über anderen offenen Dialogen.
(() => {
    const ARTEN = {
        info: { titel: 'Information', icon: 'info', knopf: 'Verstanden' },
        erfolg: { titel: 'Erfolg', icon: 'check_circle_outline', knopf: 'OK' },
        warn: { titel: 'Warnung', icon: 'warning', knopf: 'Verstanden' },
        fehler: { titel: 'Fehler', icon: 'error_outline', knopf: 'Schließen' },
        frage: { titel: 'Rückfrage', icon: 'help_outline' },
        achtung: { titel: 'Achtung', icon: 'warning' },
        loeschen: { titel: 'Nicht umkehrbar', icon: 'delete_outline' },
        eingabe: { titel: 'Eingabe', icon: 'edit' },
        sicherheit: { titel: 'Sicherheit', icon: 'lock' }
    };

    // Die Symbolschrift liegt neben diesem Script.
    const SCHRIFT = new URL('material-icons.woff2', document.currentScript.src).href;

    // Farben nur aus eigenen --hj-Variablen (dunkel über data-theme="dark"); im Zielprojekt überschreibbar.
    const CSS = `
@font-face{font-family:'HJ Dialog Icons';font-style:normal;font-weight:400;font-display:block;src:url('${SCHRIFT}') format('woff2')}
:where(:root){--hj-flaeche:#fff;--hj-text:#1e293b;--hj-rand:#d9d4c7;--hj-feld:#fcf9f2}
:where([data-theme=dark]){--hj-flaeche:#111827;--hj-text:#f3f4f6;--hj-rand:#1f2937;--hj-feld:#0b0f19}
[data-theme=dark] .hj-dialog{color-scheme:dark}
.hj-dialog .material-icons,#materialSnackbar .material-icons{font-family:'HJ Dialog Icons';font-weight:400;font-style:normal;line-height:1;letter-spacing:normal;text-transform:none;white-space:nowrap;direction:ltr;display:inline-block;-webkit-font-smoothing:antialiased;font-feature-settings:'liga'}
.hj-dialog{margin:auto;line-height:normal;box-sizing:border-box;width:min(440px,calc(100% - 32px));max-height:calc(100% - 32px);padding:0;border:1px solid var(--hj-rand);border-radius:8px;overflow:auto;background:var(--hj-flaeche);color:var(--hj-text);box-shadow:0 18px 50px rgba(0,0,0,.35);font-family:Roboto,'Segoe UI',sans-serif;text-align:left;--hj:#2457c5;--hj-knopf:#1e4bb0;--hj-schrift:#fff}
.hj-dialog[open]{display:block;animation:hj-auf .18s ease-out}
.hj-dialog::backdrop{background:rgba(5,8,18,.6);backdrop-filter:blur(3px)}
.hj-dialog[data-art=erfolg]{--hj:#23804a;--hj-knopf:#1f7141}
.hj-dialog[data-art=warn],.hj-dialog[data-art=achtung]{--hj:#e5a50a;--hj-knopf:#95600a;--hj-schrift:#231a00}
.hj-dialog[data-art=fehler]{--hj:#c1303a;--hj-knopf:#b32631}
.hj-dialog[data-art=loeschen]{--hj:#000;--hj-knopf:#b32631}
.hj-titel{display:flex;align-items:center;gap:9px;min-height:38px;padding-left:14px;background:var(--hj);color:var(--hj-schrift);font-size:13px;font-weight:700}
.hj-dialog[data-art=loeschen] .hj-titel{border-bottom:2px solid #c1303a}
.hj-titel .material-icons{font-size:18px}
.hj-titel .hj-artname{flex:1}
.hj-zu{align-self:stretch;width:46px;min-height:38px;margin:0;padding:0;border:0;background:transparent;color:inherit;font:400 20px/1 'Segoe UI',sans-serif;cursor:pointer}
.hj-zu:hover{background:#c42b1c;color:#fff}
.hj-inhalt{padding:20px 22px 18px}
.hj-dialog h2{margin:0 0 6px;padding:0;border:0;font-size:18px;font-weight:700;text-align:left;color:inherit}
.hj-dialog p{margin:0;font-size:14px;line-height:1.55;white-space:pre-line;overflow-wrap:anywhere;color:inherit}
.hj-dialog input{box-sizing:border-box;width:100%;margin:12px 0 0;padding:10px 12px;font-size:15px;border:1px solid var(--hj-rand);border-radius:6px;background:var(--hj-feld);color:inherit}
.hj-fuss{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;padding:12px 16px;border-top:1px solid var(--hj-rand);background:repeating-linear-gradient(45deg,rgba(148,163,184,.08) 0 2px,transparent 2px 8px)}
.hj-knopf{width:auto;margin:0;padding:9px 18px;font:700 13px Roboto,'Segoe UI',sans-serif;border:1px solid var(--hj-rand);border-radius:6px;background:var(--hj-flaeche);color:inherit;cursor:pointer}
.hj-knopf.hj-haupt{background:var(--hj-knopf);border-color:var(--hj-knopf);color:#fff}
.hj-knopf:hover{filter:brightness(1.1)}
.hj-dialog button:focus-visible,.hj-dialog input:focus-visible{outline:2px solid #60a5fa;outline-offset:1px}
.hj-balken{height:4px;margin-top:14px;border-radius:2px;overflow:hidden;background:var(--hj-rand)}
.hj-balken i{display:block;width:35%;height:100%;background:var(--hj);animation:hj-lauf 1.3s ease-in-out infinite}
#materialSnackbar{position:fixed;inset:auto;margin:0;top:90px;left:50%;transform:translateX(-50%);z-index:10000;align-items:center;gap:12px;box-sizing:border-box;max-width:calc(100% - 32px);padding:13px 20px 13px 24px;border:1px solid var(--hj-rand);border-radius:8px;background:var(--hj-flaeche);color:var(--hj-text);box-shadow:0 8px 24px rgba(0,0,0,.25);font:600 14px Roboto,'Segoe UI',sans-serif;--hj:#23804a;overflow:hidden}
#materialSnackbar::before{content:'';position:absolute;left:0;top:0;bottom:0;width:8px;background:var(--hj)}
#materialSnackbar[data-art=info]{--hj:#2457c5}
#materialSnackbar[data-art=warn]{--hj:#e5a50a}
#materialSnackbar[data-art=fehler]{--hj:#c1303a}
#materialSnackbar .material-icons{font-size:20px;color:var(--hj)}
@keyframes hj-auf{from{opacity:0;transform:translateY(8px)}}
@keyframes hj-lauf{from{transform:translateX(-100%)}to{transform:translateX(290%)}}
@media(prefers-reduced-motion:reduce){.hj-dialog,.hj-dialog *{animation:none!important}}`;

    const stil = document.createElement('style');
    stil.textContent = CSS;
    document.head.appendChild(stil);

    // Nur feste Vorlagen als HTML; alle Texte werden per textContent gesetzt.
    function fenster(id, ids, inhalt, fuss, mitKreuz = true) {
        let d = document.getElementById(id);
        if (d) return d;
        d = document.createElement('dialog');
        d.id = id;
        d.className = 'hj-dialog';
        d.setAttribute('aria-labelledby', ids.titel);
        d.innerHTML = `<div class="hj-titel"><span class="material-icons" aria-hidden="true" id="${ids.icon}"></span><span class="hj-artname"></span>${mitKreuz ? '<button type="button" class="hj-zu" aria-label="Schließen">×</button>' : ''}</div>
<form method="dialog"><div class="hj-inhalt"><h2 id="${ids.titel}"></h2><p id="${ids.text}"></p>${inhalt}</div>${fuss}</form>`;
        // Tastendrücke im Dialog dürfen keine Tastenkürzel der Seite auslösen.
        for (const art of ['keydown', 'keyup', 'keypress']) d.addEventListener(art, (e) => e.stopPropagation());
        document.body.appendChild(d);
        return d;
    }

    const fussZeile = (abbrechenId, hauptId) => `<div class="hj-fuss"><button type="button" class="hj-knopf" id="${abbrechenId}"></button><button type="submit" class="hj-knopf hj-haupt" id="${hauptId}"></button></div>`;

    function setzeKopf(d, art, titel, text, icon, artname = ARTEN[art].titel) {
        d.dataset.art = art;
        d.querySelector('.hj-artname').textContent = artname;
        d.querySelector('.hj-titel .material-icons').textContent = icon || ARTEN[art].icon;
        d.querySelector('h2').textContent = titel;
        // Eine Überschrift, die nur die Titelleiste wiederholt, entfällt.
        d.querySelector('h2').hidden = titel.replace(/…$/, '') === artname;
        d.querySelector('p').textContent = text;
    }

    // Gleichzeitige Aufrufe laufen nacheinander, statt sich gegenseitig zu überschreiben.
    let schlange = Promise.resolve();
    function nacheinander(oeffne) {
        const ergebnis = schlange.then(() => new Promise(oeffne));
        schlange = ergebnis.catch(() => {});
        return ergebnis;
    }

    // Öffnet den Dialog; Kreuz, Escape und der Abbrechen-Knopf liefern `abbruch`.
    function zeige(d, { abbruch, bestaetigt, abbrechenKnopf, fokus }, resolve) {
        const ende = new AbortController();
        const { signal } = ende;
        const schliesse = (wert) => {
            ende.abort();
            if (d.open) d.close();
            resolve(wert);
        };
        d.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); schliesse(bestaetigt()); }, { signal });
        d.querySelector('.hj-zu')?.addEventListener('click', () => schliesse(abbruch), { signal });
        abbrechenKnopf?.addEventListener('click', () => schliesse(abbruch), { signal });
        d.addEventListener('cancel', (e) => { e.preventDefault(); schliesse(abbruch); }, { signal });
        d.addEventListener('close', () => { if (!d.open) schliesse(abbruch); }, { signal });
        d.showModal();
        fokus?.focus();
    }

    const confirmFenster = () => fenster('customConfirmModal', { icon: 'modalIcon', titel: 'modalTitle', text: 'modalMessage' }, '', fussZeile('modalCancelBtn', 'modalConfirmBtn'));

    function artDerRueckfrage(titel, icon) {
        if (/delete|block/.test(icon) || /lösch/i.test(titel)) return 'loeschen';
        if (/warning|error|restart|undo|link_off/.test(icon)) return 'achtung';
        return 'frage';
    }

    /**
     * Rückfrage mit zwei Knöpfen; löst mit true/false auf.
     * optionen: art ('frage'|'achtung'|'loeschen'), confirmText, cancelText, compact
     */
    window.zeigeZentraleBestaetigung = (nachricht, titel = 'Aktion bestätigen', icon = 'help_outline', optionen = {}) => nacheinander((resolve) => {
        const d = confirmFenster();
        const art = optionen.art || artDerRueckfrage(titel, icon);
        setzeKopf(d, art, titel, nachricht, icon);
        d.style.maxWidth = optionen.compact ? '340px' : '';
        const ja = d.querySelector('#modalConfirmBtn');
        const nein = d.querySelector('#modalCancelBtn');
        ja.textContent = optionen.confirmText || 'Fortfahren';
        nein.textContent = optionen.cancelText || 'Abbrechen';
        nein.hidden = false;
        zeige(d, { abbruch: false, bestaetigt: () => true, abbrechenKnopf: nein, fokus: art === 'frage' ? ja : nein }, resolve);
    });

    /** Hinweis mit einem Knopf (Ersatz für alert). optionen: art ('info'|'erfolg'|'warn'|'fehler'), titel, knopf */
    window.zeigeHinweis = (nachricht, optionen = {}) => nacheinander((resolve) => {
        const d = confirmFenster();
        const art = optionen.art || 'info';
        setzeKopf(d, art, optionen.titel || ARTEN[art].titel, nachricht);
        d.style.maxWidth = '';
        const ok = d.querySelector('#modalConfirmBtn');
        ok.textContent = optionen.knopf || ARTEN[art].knopf;
        d.querySelector('#modalCancelBtn').hidden = true;
        zeige(d, { abbruch: undefined, bestaetigt: () => undefined, fokus: ok }, resolve);
    });

    /** Ersatz für prompt: löst mit dem eingegebenen Text auf, bei Abbruch oder leerer Eingabe mit null. */
    window.zeigeTextEingabe = (nachricht, titel = 'Eingabe', platzhalter = '', startwert = '', optionen = {}) => nacheinander((resolve) => {
        const d = fenster('customPromptModal', { icon: 'promptModalIcon', titel: 'promptModalTitle', text: 'promptModalMessage' },
            '<input type="text" id="promptModalInput" autocomplete="off" aria-labelledby="promptModalMessage">',
            fussZeile('promptModalCancelBtn', 'promptModalConfirmBtn'));
        d.querySelector('form').id = 'promptModalForm';
        setzeKopf(d, optionen.art || 'eingabe', titel, nachricht);
        const feld = d.querySelector('input');
        feld.placeholder = platzhalter;
        feld.value = startwert;
        feld.autocomplete = optionen.art === 'sicherheit' ? 'one-time-code' : 'off';
        const nein = d.querySelector('#promptModalCancelBtn');
        nein.textContent = 'Abbrechen';
        d.querySelector('#promptModalConfirmBtn').textContent = optionen.confirmText || 'Übernehmen';
        zeige(d, { abbruch: null, bestaetigt: () => feld.value.trim() || null, abbrechenKnopf: nein, fokus: feld }, resolve);
        feld.select();
    });

    // Lade-Fenster für kurze, nicht abbrechbare Aktionen: sperrt die Seite, bis versteckeLadeModal() läuft.
    window.zeigeLadeModal = (nachricht = 'Bitte warten…') => {
        const d = fenster('customLoadingModal', { icon: 'loadingModalIcon', titel: 'loadingModalMessage', text: 'loadingModalText' },
            '<div class="hj-balken"><i></i></div>', '', false);
        if (!d.dataset.art) d.addEventListener('cancel', (e) => e.preventDefault());
        setzeKopf(d, 'info', nachricht, '', 'hourglass_empty', 'Bitte warten');
        if (!d.open) d.showModal();
    };

    window.versteckeLadeModal = () => {
        const d = document.getElementById('customLoadingModal');
        if (d?.open) d.close();
    };

    // Kurzmeldung, verschwindet von selbst. typ: 'success' | 'error' | 'warning' | 'info'
    const TOAST = { success: 'erfolg', error: 'fehler', warning: 'warn', warn: 'warn', info: 'info' };
    let ausblenden = null;
    window.zeigeNotification = (nachricht, typ = 'success') => {
        let leiste = document.getElementById('materialSnackbar');
        if (!leiste) {
            leiste = document.createElement('div');
            leiste.id = 'materialSnackbar';
            leiste.setAttribute('role', 'status');
            leiste.style.display = 'none';
            // Popover im Top Layer: liegt so auch über offenen modalen Dialogen (z-index reicht dafür nicht)
            leiste.setAttribute('popover', 'manual');
            leiste.innerHTML = '<span class="material-icons" aria-hidden="true"></span><span id="snackbarText"></span>';
            document.body.appendChild(leiste);
        }
        const art = TOAST[typ] || 'erfolg';
        leiste.dataset.art = art;
        leiste.querySelector('.material-icons').textContent = ARTEN[art].icon;
        leiste.querySelector('#snackbarText').textContent = nachricht;
        leiste.style.display = 'flex';
        try { if (leiste.matches(':popover-open')) leiste.hidePopover(); leiste.showPopover(); } catch { /* ohne Popover-Unterstützung: z-index genügt */ }
        // Ein älterer Timer würde sonst die neuere Meldung vorzeitig ausblenden.
        clearTimeout(ausblenden);
        ausblenden = setTimeout(() => { leiste.style.display = 'none'; try { leiste.hidePopover(); } catch { /* schon geschlossen */ } }, 4500);
    };
})();
