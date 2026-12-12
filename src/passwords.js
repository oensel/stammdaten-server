// Passwort-/PIN-Hashes (argon2id), Startpasswörter, Token-Hashes.
import argon2 from 'argon2';
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { ungueltigFehler } from './errors.js';

export const PW_MIN = 8;
export const PW_MAX = 200;
export const PIN_RE = /^\d{4,6}$/;

export const geheimnisHashen = (s) => argon2.hash(s, { type: argon2.argon2id });
export async function geheimnisPruefen(hash, s) {
  if (!hash) return false;
  try { return await argon2.verify(hash, s); } catch { return false; }
}

// Für unbekannte Benutzer trotzdem einmal argon2 rechnen (gleiche Antwortzeit).
let dummy;
export async function attrappePruefen(s) {
  dummy ||= geheimnisHashen(randomBytes(16).toString('hex'));
  await geheimnisPruefen(await dummy, s);
  return false;
}

export function pruefeNeuesPasswort(pw, benutzername) {
  if (typeof pw !== 'string' || pw.length < PW_MIN) throw ungueltigFehler(`Das Passwort muss mindestens ${PW_MIN} Zeichen haben`, 'passwort_zu_kurz');
  if (pw.length > PW_MAX) throw ungueltigFehler('Das Passwort ist zu lang', 'passwort_zu_lang');
  if (benutzername && pw.toLowerCase() === String(benutzername).toLowerCase()) throw ungueltigFehler('Passwort und Benutzername dürfen nicht gleich sein', 'passwort_schwach');
}

// Startpasswort zum Abtippen: ohne verwechselbare Zeichen (0/O, 1/l/I), 10 Zeichen.
const ALPHA = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const startpasswort = (n = 10) => Array.from({ length: n }, () => ALPHA[randomInt(ALPHA.length)]).join('');

export const neuesToken = () => randomBytes(32).toString('base64url');
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
/** PKCE S256 (RFC 7636): base64url(sha256(code_verifier)). */
export const pkceS256 = (s) => createHash('sha256').update(s).digest('base64url');

// ---- TOTP nach RFC 6238 (HMAC-SHA1, 6 Stellen, 30 s) für den zweiten Faktor des Super-Admins ----
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const SCHRITT_SEK = 30;
const FENSTER = 1; // ±1 Schritt Uhrabweichung

export function base32(buf) {
  let bits = 0; let wert = 0; let out = '';
  for (const b of buf) {
    wert = (wert << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(wert >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits) out += B32[(wert << (5 - bits)) & 31];
  return out;
}
export const base32Dekodieren = (s) => {
  let bits = 0; let wert = 0; const out = [];
  for (const z of s.replace(/=+$/, '')) {
    wert = (wert << 5) | B32.indexOf(z); bits += 5;
    if (bits >= 8) { out.push((wert >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
};

export const neuesGeheimnis = () => base32(randomBytes(20));
export const schrittFuer = (jetzt) => Math.floor(jetzt.getTime() / 1000 / SCHRITT_SEK);

export function code(geheimnis, schritt) {
  const z = Buffer.alloc(8); z.writeBigUInt64BE(BigInt(schritt));
  const h = createHmac('sha1', base32Dekodieren(geheimnis)).update(z).digest();
  const o = h[19] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, '0');
}

/** Liefert den passenden Zeitschritt oder null. Der Aufrufer muss ihn danach als verbraucht eintragen (kein zweites Mal gültig). */
export function pruefeCode(geheimnis, eingabe, jetzt) {
  if (typeof eingabe !== 'string' || !/^\d{6}$/.test(eingabe)) return null;
  const jetztSchritt = schrittFuer(jetzt);
  for (let s = jetztSchritt - FENSTER; s <= jetztSchritt + FENSTER; s++) {
    if (timingSafeEqual(Buffer.from(code(geheimnis, s)), Buffer.from(eingabe))) return s;
  }
  return null;
}

export const otpauthUri = (geheimnis, konto, aussteller) =>
  `otpauth://totp/${encodeURIComponent(aussteller)}:${encodeURIComponent(konto)}?secret=${geheimnis}&issuer=${encodeURIComponent(aussteller)}`;

// Ersatzcodes: 10 Stück, je einmal gültig, gespeichert nur als Hash
const CODE_ALPHA = 'abcdefghjkmnpqrstuvwxyz23456789';
export const neueErsatzCodes = (n = 10) => Array.from({ length: n }, () => {
  const b = randomBytes(10);
  return Array.from(b, (x) => CODE_ALPHA[x % CODE_ALPHA.length]).join('').replace(/(.{5})(.{5})/, '$1-$2');
});

// ---- Judopass-Codes (AD-14): Ed25519-Signatur und AES-256-GCM, getrennt von den Token-Schlüsseln ----
import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, generateKeyPairSync, sign as ed25519Sign, verify as ed25519Verify } from 'node:crypto';

const kekBytes = (hex) => {
  const b = Buffer.from(hex, 'hex');
  if (b.length !== 32) throw new Error('SCHLUESSEL_KEK muss 32 Byte (64 Hex-Zeichen) lang sein');
  return b;
};
const b64 = (b) => Buffer.from(b).toString('base64url');
const unb64 = (s) => Buffer.from(s, 'base64url');

/** Text unter dem KEK ablegen (Judopass-Schlüssel in der Datenbank). */
export function kekVerschluesseln(text, kekHex) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', kekBytes(kekHex), iv);
  const enc = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return `${b64(iv)}.${b64(c.getAuthTag())}.${b64(enc)}`;
}
export function kekEntschluesseln(wert, kekHex) {
  const [iv, tag, enc] = wert.split('.');
  const d = createDecipheriv('aes-256-gcm', kekBytes(kekHex), unb64(iv));
  d.setAuthTag(unb64(tag));
  return Buffer.concat([d.update(unb64(enc)), d.final()]).toString('utf8');
}

export function neuesSignaturPaar() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { oeffentlich: publicKey.export({ type: 'spki', format: 'pem' }), privat: privateKey.export({ type: 'pkcs8', format: 'pem' }), symmetrisch: b64(randomBytes(32)) };
}

/** Code: JP1.<kid>.<verschlüsselter Inhalt>.<Signatur über "JP1.<kid>.<Inhalt>">; der Inhalt ist kompakt und passt in einen Aztec-Code. */
export function codeErzeugen(inhalt, { kid, privat, symmetrisch }) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', unb64(symmetrisch), iv);
  const ct = Buffer.concat([c.update(JSON.stringify(inhalt), 'utf8'), c.final()]);
  const nutzlast = b64(Buffer.concat([iv, c.getAuthTag(), ct]));
  const kopf = `JP1.${kid}.${nutzlast}`;
  return `${kopf}.${b64(ed25519Sign(null, Buffer.from(kopf), createPrivateKey(privat)))}`;
}

/** Prüfung ohne Netz: Signatur mit dem öffentlichen Schlüssel der kid, dann Entschlüsselung. schluessel: { kid: { oeffentlich, symmetrisch } }. */
export function codePruefen(code, schluessel) {
  const teile = String(code).split('.');
  if (teile.length !== 4 || teile[0] !== 'JP1') return { gueltig: false, grund: 'format' };
  const [, kid, nutzlast, sig] = teile;
  const k = Object.hasOwn(schluessel, kid) ? schluessel[kid] : null;
  if (!k) return { gueltig: false, grund: 'schluessel_unbekannt' };
  try {
    if (!ed25519Verify(null, Buffer.from(`JP1.${kid}.${nutzlast}`), createPublicKey(k.oeffentlich), unb64(sig))) return { gueltig: false, grund: 'signatur' };
    const roh = unb64(nutzlast);
    const d = createDecipheriv('aes-256-gcm', unb64(k.symmetrisch), roh.subarray(0, 12));
    d.setAuthTag(roh.subarray(12, 28));
    return { gueltig: true, inhalt: JSON.parse(Buffer.concat([d.update(roh.subarray(28)), d.final()]).toString('utf8')) };
  } catch {
    return { gueltig: false, grund: 'signatur' };
  }
}

/** HMAC-SHA-256 mit dem KEK (Dubletten erkennen, ohne die IBAN zu speichern). */
export const hmacHex = (wert, kekHex) => createHmac('sha256', Buffer.from(kekHex, 'hex')).update(wert).digest('hex');
