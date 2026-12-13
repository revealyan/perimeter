// Ключ устройства (срез 2 «Доступ», docs/design/v2/protocol-v2.md §3.2): пара ключей WebCrypto P-256, отпечаток
// публичного ключа, вызов-подпись в рукопожатии и ссылка спаривания. Только WebCrypto (globalThis.crypto) — один
// файл работает в браузере пульта, в хабе на Node и в тестах; node:crypto здесь не импортируется (протокол
// импортирует пульт). Схемы кадров устройств — в frames.v2.ts; здесь — операции над ключом.
import { DEVICE_AUTH_MESSAGE, PAIR_SECRET_BYTES } from './frames.v2.js';

/** Пара ключей устройства: приватный — неисвлекаемый, только подпись; публичный — проверка и экспорт. */
export async function generateDeviceKey(): Promise<CryptoKeyPair> {
  const algo: EcKeyGenParams = { name: 'ECDSA', namedCurve: 'P-256' };
  return (await crypto.subtle.generateKey(algo, false, ['sign', 'verify'])) as CryptoKeyPair;
}

/** Размер координаты P-256 в подписи r‖s. */
const R_LEN = 32;

const enc = new TextEncoder();

export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** base64 → байты; не base64 — null. */
export function base64ToBytes(b64: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 === 1) return null;
  try {
    const s = atob(b64);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/** Публичный ключ устройства на проводе и в реестре: SPKI, DER, base64 (91 байт → 124 символа). */
export async function exportDeviceKey(publicKey: CryptoKey): Promise<string> {
  return bytesToBase64(new Uint8Array(await crypto.subtle.exportKey('spki', publicKey)));
}

/** Импорт публичного ключа устройства для проверки: не SPKI P-256 — исключение (хаб превращает его в отказ). */
export function importDeviceKey(spki: string | Uint8Array): Promise<CryptoKey> {
  const der = typeof spki === 'string' ? base64ToBytes(spki) : spki;
  if (!der) return Promise.reject(new Error('публичный ключ устройства — не base64'));
  return crypto.subtle.importKey('spki', der as BufferSource, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
}

const hex = (bytes: Uint8Array): string => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Отпечаток устройства — sha-256 публичного ключа (SPKI), 64 hex-символа: по нему устройство в реестре. */
export async function deviceFingerprint(spki: string | Uint8Array): Promise<string> {
  const der = typeof spki === 'string' ? base64ToBytes(spki) : spki;
  if (!der) throw new Error('публичный ключ устройства — не base64');
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', der as BufferSource)));
}

/** Что подписывает устройство: UTF-8 `perimeter-hello-v2:<nonce>`. */
export function deviceAuthMessage(nonce: string): Uint8Array {
  return enc.encode(`${DEVICE_AUTH_MESSAGE}:${nonce}`);
}

/** Подпись вызова: ECDSA P-256 / SHA-256 в форме r‖s (64 байта, base64) — как отдаёт WebCrypto и как в JOSE ES256. */
export async function signDeviceNonce(privateKey: CryptoKey, nonce: string): Promise<string> {
  return bytesToBase64(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, deviceAuthMessage(nonce) as BufferSource)));
}

/**
 * DER-подпись ECDSA (SEQUENCE of two INTEGER) → r‖s. Сервер принимает и её: клиент на node:crypto подписывает в DER.
 * Не разобралась — null.
 */
export function derToRaw(der: Uint8Array): Uint8Array | null {
  if (der.length < 8 || der[0] !== 0x30 || der[1] !== der.length - 2) return null;
  const read = (i: number): [Uint8Array, number] | null => (der[i] !== 0x02 ? null : [der.subarray(i + 2, i + 2 + der[i + 1]!), i + 2 + der[i + 1]!]);
  const r = read(2);
  const s = r ? read(r[1]) : null;
  if (!r || !s || s[1] !== der.length) return null;
  const fit = (v: Uint8Array): Uint8Array | null => {
    let start = 0;
    while (start < v.length - 1 && v[start] === 0) start++; // ведущий ноль знака
    if (v.length - start > R_LEN) return null;
    const out = new Uint8Array(R_LEN);
    out.set(v.subarray(start), R_LEN - (v.length - start));
    return out;
  };
  const rr = fit(r[0]);
  const ss = fit(s[0]);
  if (!rr || !ss) return null;
  const out = new Uint8Array(2 * R_LEN);
  out.set(rr, 0);
  out.set(ss, R_LEN);
  return out;
}

/**
 * Проверка вызова: подпись над `perimeter-hello-v2:<nonce>` публичным ключом устройства (SPKI, base64).
 * Форма подписи — r‖s (64 байта) или DER. Любая беда — false, не исключение: отказ рукопожатия — одна дорога.
 */
export async function verifyDeviceNonce(spki: string, nonce: string, sig: string): Promise<boolean> {
  const raw = base64ToBytes(sig);
  if (!raw) return false;
  const sigBytes = raw.length === 2 * R_LEN ? raw : derToRaw(raw);
  if (!sigBytes) return false;
  try {
    const key = await importDeviceKey(spki);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, sigBytes as BufferSource, deviceAuthMessage(nonce) as BufferSource);
  } catch {
    return false;
  }
}

// ─── Ссылка спаривания ─────────────────────────────────────────────────────

/** Секрет ссылки спаривания: 32 случайных байта base64url — перебрать нельзя, в журналах прокси его нет (фрагмент). */
export function newPairSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(PAIR_SECRET_BYTES));
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function isValidPairSecret(s: unknown): s is string {
  return typeof s === 'string' && /^[A-Za-z0-9_-]{43}$/.test(s);
}

/**
 * Ссылка для QR: `<публичный адрес пульта>/pair#p=<pairId>&s=<секрет>`. Всё секретное — во фрагменте: фрагмент
 * не уходит в HTTP-запросах, значит его нет в журналах обратного прокси; страница читает его из location.hash.
 */
export function pairLinkUrl(publicOrigin: string, pairId: string, secret: string): string {
  // адрес — в канонической форме: путь и слэш долой, кириллический домен — punycode, как его видит браузер
  let origin = publicOrigin.replace(/\/+$/, '');
  try { origin = new URL(publicOrigin).origin; } catch { /* не адрес — как записали */ }
  return `${origin}/pair#${new URLSearchParams({ p: pairId, s: secret }).toString()}`;
}

/** Фрагмент (или вся ссылка) спаривания → pairId и секрет; не ссылка спаривания — null. */
export function parsePairLink(hashOrUrl: string): { pairId: string; secret: string } | null {
  const hash = hashOrUrl.includes('#') ? hashOrUrl.slice(hashOrUrl.indexOf('#') + 1) : '';
  const q = new URLSearchParams(hash);
  const pairId = q.get('p');
  const secret = q.get('s');
  return pairId && secret ? { pairId, secret } : null;
}

/** Код сверки — шесть цифр с ведущими нулями: телефон показывает, владелец сверяет в пульте. */
export function formatPairCode(n: number): string {
  return String(Math.trunc(n) % 1_000_000).padStart(6, '0');
}
