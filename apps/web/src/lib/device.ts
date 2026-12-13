// Ключ устройства пульта (срез 2 «Доступ», docs/design/v2/protocol-v2.md §3.2): пара ключей WebCrypto P-256 —
// приватный неисвлекаемый, живёт в IndexedDB этого браузера, по ключу на каждый хаб. Рукопожатие — подпись вызова
// (protocol/device.ts); здесь — хранение, имя устройства и подписывающий объект для клиента (lib/client.ts).
import { deviceFingerprint, exportDeviceKey, generateDeviceKey, signDeviceNonce } from '@perimeter/protocol';

export interface DeviceKey {
  /** с каким хабом спарено: host сокета хаба (wss://домен/ws → домен) */
  hub: string;
  /** отпечаток публичного ключа — так устройство названо в реестре хаба */
  fingerprint: string;
  name: string;
  platform?: string;
  keys: CryptoKeyPair;
  createdAt: number;
}

export interface KeyStore {
  get(hub: string): Promise<DeviceKey | null>;
  put(key: DeviceKey): Promise<void>;
  delete(hub: string): Promise<void>;
}

/** В памяти: тесты и окружение без IndexedDB. */
export function memoryKeyStore(): KeyStore & { all(): DeviceKey[] } {
  const map = new Map<string, DeviceKey>();
  return {
    get: (hub) => Promise.resolve(map.get(hub) ?? null),
    put: (key) => { map.set(key.hub, key); return Promise.resolve(); },
    delete: (hub) => { map.delete(hub); return Promise.resolve(); },
    all: () => [...map.values()],
  };
}

/**
 * IndexedDB: база `perimeter`, хранилище `devices`, ключ — host хаба. CryptoKey кладётся как есть: ключ
 * остаётся неисвлекаемым и переживает перезагрузку; нет IndexedDB (приватный режим без хранилища) — не сохраняется.
 */
export function indexedDbKeyStore(name = 'perimeter'): KeyStore {
  let dbp: Promise<IDBDatabase> | null = null;
  const db = (): Promise<IDBDatabase> => {
    if (dbp) return dbp;
    dbp = new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open(name, 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('devices', { keyPath: 'hub' }); };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error ?? new Error('IndexedDB не открылась'));
      r.onblocked = () => reject(new Error('IndexedDB занята другой вкладкой'));
    });
    return dbp;
  };
  const tx = async (mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest): Promise<unknown> => {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction('devices', mode);
      const req = run(t.objectStore('devices'));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB: операция не прошла'));
    });
  };
  return {
    get: async (hub) => (await tx('readonly', (s) => s.get(hub)) as DeviceKey | undefined) ?? null,
    put: (key) => tx('readwrite', (s) => s.put(key)).then(() => undefined),
    delete: (hub) => tx('readwrite', (s) => s.delete(hub)).then(() => undefined),
  };
}

/** Адрес сокета хаба → ключ хранилища: источник без пути (wss://домен/ws → домен). */
export function hubKeyOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

/** Платформа из User-Agent: «iOS · Safari», «Android · Chrome», «macOS · Chrome» — для списка устройств в пульте. */
export function platformLabel(ua: string): string {
  const has = (s: string): boolean => ua.includes(s);
  const browser = has('Edg/') ? 'Edge' : has('OPR/') || has('Opera') ? 'Opera' : has('SamsungBrowser/') ? 'Samsung Internet' : has('CriOS/') ? 'Chrome'
    : has('Firefox/') || has('FxiOS/') ? 'Firefox' : has('Chrome/') ? 'Chrome' : has('Safari/') ? 'Safari' : '';
  const os = has('iPhone') || has('iPad') || has('iPod') ? 'iOS' : has('Android') ? 'Android' : has('Windows') ? 'Windows' : has('Mac OS X') ? 'macOS' : has('Linux') ? 'Linux' : '';
  return [os, browser].filter(Boolean).join(' · ');
}

/** Имя по умолчанию: телефон и планшет узнаём по User-Agent, остальное — «этот браузер»; в спаривании можно поменять. */
export function defaultDeviceName(ua: string): string {
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return /iPad|Tablet|Android(?!.*Mobile)/i.test(ua) ? 'Планшет · PWA' : 'Телефон · PWA';
  return 'Этот браузер';
}

/** Ключ этого браузера для хаба; нет — null. Битая запись (не тот ключ) — как нет. */
export async function loadDeviceKey(store: KeyStore, hub: string): Promise<DeviceKey | null> {
  const key = await store.get(hub).catch(() => null);
  if (!key) return null;
  try {
    if (await deviceFingerprint(await exportDeviceKey(key.keys.publicKey)) !== key.fingerprint) return null;
  } catch {
    return null;
  }
  return key;
}

/** Есть ключ для хаба — его; нет — создаём (неизвлекаемый) и запоминаем. */
export async function ensureDeviceKey(store: KeyStore, hub: string, o: { name?: string; ua?: string } = {}): Promise<DeviceKey> {
  const existing = await loadDeviceKey(store, hub);
  if (existing) return existing;
  const ua = o.ua ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  const platform = platformLabel(ua);
  const keys = await generateDeviceKey();
  const key: DeviceKey = {
    hub, fingerprint: await deviceFingerprint(await exportDeviceKey(keys.publicKey)),
    name: o.name?.trim() || defaultDeviceName(ua), ...(platform ? { platform } : {}), keys, createdAt: Date.now(),
  };
  await store.put(key).catch(() => undefined); // не сохранился — работает до перезагрузки страницы
  return key;
}

/** Подписывающий объект для клиента: отпечаток — в auth.device, подпись — над вызовом. */
export interface DeviceSigner {
  readonly fingerprint: string;
  readonly name: string;
  sign(nonce: string): Promise<string>;
}

export function signerOf(key: DeviceKey): DeviceSigner {
  return { fingerprint: key.fingerprint, name: key.name, sign: (nonce) => signDeviceNonce(key.keys.privateKey, nonce) };
}
