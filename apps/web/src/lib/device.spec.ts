// Ключ устройства в браузере: хранилище, имя и платформа, подписывающий объект.
import { describe, expect, it } from 'vitest';
import { deviceFingerprint, exportDeviceKey, verifyDeviceNonce } from '@perimeter/protocol';
import { defaultDeviceName, ensureDeviceKey, hubKeyOf, loadDeviceKey, memoryKeyStore, platformLabel, signerOf } from './device';

describe('ключ устройства', () => {
  it('платформа и имя по User-Agent', () => {
    expect(platformLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1')).toBe('iOS · Safari');
    expect(platformLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/142.0.0.0 Mobile/15E148 Safari/604.1')).toBe('iOS · Chrome');
    expect(platformLabel('Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36')).toBe('Android · Chrome');
    expect(platformLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0')).toBe('Windows · Edge');
    expect(platformLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15')).toBe('macOS · Safari');
    expect(platformLabel('Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0')).toBe('Linux · Firefox');
    expect(platformLabel('curl/8.0')).toBe('');
    expect(defaultDeviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Mobile/15E148 Safari/604.1')).toBe('Телефон · PWA');
    expect(defaultDeviceName('Mozilla/5.0 (Linux; Android 16; Pixel 9) Mobile Safari/537.36')).toBe('Телефон · PWA');
    expect(defaultDeviceName('Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X) Safari/604.1')).toBe('Планшет · PWA');
    expect(defaultDeviceName('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) Safari/605.1.15')).toBe('Этот браузер');
  });

  it('ключ хаба — host сокета; ключ один на хаб: повторный вызов возвращает тот же, другой хаб — другой', async () => {
    expect(hubKeyOf('wss://perimeter.example/ws')).toBe('perimeter.example');
    expect(hubKeyOf('ws://127.0.0.1:8792')).toBe('127.0.0.1:8792');
    const store = memoryKeyStore();
    const a = await ensureDeviceKey(store, 'perimeter.example', { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Mobile/15E148 Safari/604.1' });
    expect(a).toMatchObject({ hub: 'perimeter.example', name: 'Телефон · PWA', platform: 'iOS · Safari' });
    expect(a.keys.privateKey.extractable).toBe(false);
    expect(a.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(await ensureDeviceKey(store, 'perimeter.example')).toEqual(a);
    expect(await loadDeviceKey(store, 'perimeter.example')).toEqual(a);
    const b = await ensureDeviceKey(store, 'other.example', { name: '  Планшет  ', ua: 'curl/8' });
    expect(b).toMatchObject({ name: 'Планшет' });
    expect(b).not.toHaveProperty('platform');
    expect(b.fingerprint).not.toBe(a.fingerprint);
    expect(store.all()).toHaveLength(2);
    await store.delete('perimeter.example');
    expect(await loadDeviceKey(store, 'perimeter.example')).toBeNull();
  });

  it('подписывающий объект: отпечаток — тот, подпись проверяется ключом устройства', async () => {
    const key = await ensureDeviceKey(memoryKeyStore(), 'h', { ua: 'curl/8' });
    const signer = signerOf(key);
    expect(signer.fingerprint).toBe(key.fingerprint);
    const sig = await signer.sign('вызов');
    expect(await verifyDeviceNonce(await exportDeviceKey(key.keys.publicKey), 'вызов', sig)).toBe(true);
    expect(await verifyDeviceNonce(await exportDeviceKey(key.keys.publicKey), 'другой', sig)).toBe(false);
    expect(await deviceFingerprint(await exportDeviceKey(key.keys.publicKey))).toBe(key.fingerprint);
  });

  it('битая запись — как нет ключа: отпечаток не сходится с ключом', async () => {
    const store = memoryKeyStore();
    const key = await ensureDeviceKey(store, 'h', { ua: 'curl/8' });
    const other = await ensureDeviceKey(store, 'h2', { ua: 'curl/8' });
    store.put({ ...key, keys: other.keys });
    expect(await loadDeviceKey(store, 'h')).toBeNull();
    store.put({ ...key, keys: {} as CryptoKeyPair });
    expect(await loadDeviceKey(store, 'h')).toBeNull();
    expect(await loadDeviceKey({ ...store, get: async () => { throw new Error('IndexedDB нет'); } }, 'h')).toBeNull();
  });
});
