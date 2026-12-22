// «Настройки → Ключи GitHub» (Н3) — рендер в строку (без браузера): видимость по возможности `keys`; список открытых
// ключей (бейджи «для GitHub» / «без приватного», отпечаток, открытый ключ целиком, «Скопировать»); устройство без admin
// и телефон — только чтение (без кнопок, с подсказкой); пусто; ошибки словами; итог проверки словами; парсеры форм
// беты (cmd:keys.list / create / check). Живые клики (создание реального ключа ssh-keygen'ом стенда, буфер обмена) —
// на стенде scripts/beta-ui-shot.mts.
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ConsoleProvider } from '../../app/Console';
import { LiveSource } from '../../data/live';
import type { ClientFrame } from '../../lib/client';
import { ClientError } from '../../lib/client';
import { visibleSections } from '../../lib/liveUi';
import { GITHUB_NEW_KEY, githubKeyOf, keyTypeLabel, keysError, parseCreatedKey, parseGithubCheck, parseServerKeys, type ServerKey } from '../../lib/keys';
import { CheckNote, Keys, KeysError, KeyRow, LiveKeys } from './Keys';
import { SettingsPage } from '../SettingsPage';
import { SECTIONS } from '../../data/mock';

const txt = (html: string): string => html.replace(/<!-- -->/g, '');
const SECTIONS_NAME = (id: string): string | undefined => SECTIONS.find((s) => s.id === id)?.name;
const PUB_A = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBotkaAdnbfGkTstX perim@vps';
const PUB_B = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKsecondkeyGGGGGGGG perimeter@vps';
const KEYS: ServerKey[] = [
  { file: 'id_ed25519', type: 'ssh-ed25519', comment: 'perim@vps', fingerprint: 'SHA256:aaaa', publicKey: PUB_A, hasPrivate: true, github: true },
  { file: 'deploy', type: 'ssh-rsa', comment: '', fingerprint: 'SHA256:bbbb', publicKey: PUB_B, hasPrivate: false, github: false },
];
const RAW = [
  { file: 'id_ed25519', type: 'ssh-ed25519', comment: 'perim@vps', fingerprint: 'SHA256:aaaa', publicKey: PUB_A, hasPrivate: true, github: true },
  { file: 'deploy', type: 'ssh-rsa', comment: '', fingerprint: 'SHA256:bbbb', publicKey: PUB_B, hasPrivate: false, github: false },
  { file: 'broken' }, 'junk', null,
];

beforeAll(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('document', { documentElement: { dataset: {} }, body: {}, fonts: { ready: Promise.resolve() } });
  vi.stubGlobal('location', { host: '127.0.0.1:5174', origin: 'http://127.0.0.1:5174', href: 'http://127.0.0.1:5174/', protocol: 'http:', pathname: '/', search: '' });
});

/** Сервер с ключами: cmd:keys.list — по replies; праву admin — keyed-источник с правами. */
async function hub(o: { keys?: ServerKey[] | 'fail'; rights?: ('read' | 'write' | 'admin')[]; features?: string[] } = {}) {
  const sent: ClientFrame[] = [];
  const client = {
    cmd: async (f: ClientFrame) => {
      sent.push(f);
      if (String(f['type']) === 'cmd:keys.list') {
        if (o.keys === 'fail') throw new ClientError('KEYS_FAILED', 'KEYS_FAILED: ssh упал');
        return { ok: true, data: { keys: o.keys ?? RAW } };
      }
      return { ok: true, data: {} };
    },
    subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
    features: o.features ?? ['subscribe', 'keys'], profiles: [],
    ...(o.rights ? { rights: new Set(o.rights) } : {}),
  };
  const source = new LiveSource(client as never, { env: 'vps', ...(o.rights ? { keyed: true } : {}) });
  if (o.keys !== 'fail') await source.loadKeys();
  return { source, sent };
}
const render = (source: LiveSource, ui: React.ReactNode): string => renderToString(<ConsoleProvider live={source}>{ui}</ConsoleProvider>);
const count = (html: string, needle: string): number => html.split(needle).length - 1;

describe('раздел «Ключи GitHub»', () => {
  it('видимость: в живом режиме — только когда сервер объявил keys (последним); в подставном — скрыт, страница — заметка', () => {
    expect(visibleSections(true, { keys: true }).map((s) => s.id)).toEqual(['general', 'appearance', 'access', 'projects', 'keys']);
    expect(visibleSections(true).map((s) => s.id)).not.toContain('keys');
    expect(visibleSections(false).map((s) => s.id)).not.toContain('keys');
    expect(SECTIONS_NAME('keys')).toBe('Ключи GitHub');
    expect(renderToString(<ConsoleProvider><SettingsPage section="keys" /></ConsoleProvider>)).toContain('Ключи читает сервер');
  });

  it('список: строки .pub с бейджами «для GitHub» / «без приватного», отпечаток, тип, открытый ключ целиком и «Скопировать»; беты-форма разбирается терпимо', async () => {
    const { source, sent } = await hub();
    expect(sent.map((f) => f['type'])).toEqual(['cmd:keys.list']);
    expect(source.keys).toHaveLength(2);
    expect(parseServerKeys(RAW)).toEqual(KEYS);
    expect(githubKeyOf(KEYS)?.file).toBe('id_ed25519');
    expect(keyTypeLabel('ssh-ed25519')).toBe('ed25519');
    expect(keyTypeLabel('')).toBe('ключ');
    const html = txt(render(source, <Keys />));
    expect(count(html, 'data-live="key"')).toBe(2);
    expect(html).toContain('~/.ssh/id_ed25519.pub');
    expect(html).toContain('~/.ssh/deploy.pub');
    expect(count(html, 'data-live="key-github"')).toBe(1);
    expect(count(html, 'data-live="key-no-private"')).toBe(1);
    expect(html).toContain('SHA256:aaaa');
    expect(html).toContain('perim@vps · ed25519');
    expect(html).toContain(PUB_A);
    expect(html).toContain(PUB_B);
    expect(count(html, 'data-live="key-copy"')).toBe(2);
    expect(html).toContain('data-live="key-list" data-count="2"');
    // администратору с компьютера — «Создать ключ», «Проверить», ссылка в GitHub, обновить
    expect(html).toContain('data-live="key-create"');
    expect(html).toContain('Создать ключ');
    expect(html).toContain('data-live="key-check"');
    expect(html).toContain('Проверить');
    expect(GITHUB_NEW_KEY).toBe('https://github.com/settings/ssh/new'); // ссылка — в обработчике кнопки, не в href
    expect(html).toContain('добавить ключ в GitHub');
    expect(html).toContain('data-live="key-refresh"');
    expect(html).toContain('пойдёт ключ ~/.ssh/id_ed25519');
    expect(html).not.toContain('только читает');
  });

  it('права: устройство без admin — только чтение: строки с ключами и «Скопировать» (не команда), без создания, проверки и ссылки; UNSUPPORTED/KEYS_FAILED — словами', async () => {
    const { source, sent } = await hub({ rights: ['read'] });
    const html = txt(render(source, <Keys />));
    expect(sent.map((f) => f['type'])).toEqual(['cmd:keys.list']);
    expect(html).toContain('data-admin="0"');
    expect(count(html, 'data-live="key"')).toBe(2);
    expect(html).toContain(PUB_A);
    expect(count(html, 'data-live="key-copy"')).toBe(2); // скопировать открытый ключ — не команда серверу
    expect(html).not.toContain('data-live="key-create"');
    expect(html).not.toContain('data-live="key-check"');
    expect(html).not.toContain('data-live="key-github-link"');
    expect(html).toContain('Ключи читает и создаёт соединение с правом администратора — этот пульт только читает');
    expect(keysError(new ClientError('KEYS_FAILED', 'KEYS_FAILED: ssh-keygen: код 1'))).toBe('ssh-keygen: код 1.');
    expect(keysError(new ClientError('UNAUTHORIZED', 'UNAUTHORIZED: устройству не положено право «admin»', { right: 'admin' }))).toMatch(/администратора/);
    expect(keysError(new ClientError('UNSUPPORTED', 'UNSUPPORTED: сервер не исполняет cmd:keys.list'))).toMatch(/supervisor старой версии/);
    expect(keysError(new ClientError('HOST_UNAVAILABLE', 'HOST_UNAVAILABLE: бета-супервизор не подключён'))).toMatch(/Связи с сервером нет/);
    expect(keysError(new ClientError('HOST_TIMEOUT', 'HOST_TIMEOUT: бета не ответила'))).toMatch(/до 45 с/);
    expect(keysError(new Error('страшное'))).toBe('страшное');
  });

  it('телефон (readOnly): администратор видит список и ключи, но без кнопок создания и проверки — с подсказкой', async () => {
    const { source } = await hub();
    const html = txt(render(source, <Keys readOnly />));
    expect(html).toContain('data-readonly="1"');
    expect(count(html, 'data-live="key"')).toBe(2);
    expect(html).toContain('С телефона ключи только читаются — создать и проверить можно с компьютера');
    expect(html).not.toContain('data-live="key-create"');
    expect(html).not.toContain('data-live="key-check"');
    expect(html).not.toContain('data-live="key-github-link"');
  });

  it('пусто, отказ и итог проверки: ключей нет — подсказка; отказ сервера — role=alert словами; итог GitHub — словами со статусом; без связи — заметка', async () => {
    const empty = await hub({ keys: [] });
    const e = txt(render(empty.source, <Keys />));
    expect(e).toContain('data-live="keys-empty"');
    expect(e).toContain('SSH-ключей у пользователя службы нет — «Создать ключ» заведёт ed25519 в ~/.ssh');
    const { source } = await hub({ keys: 'fail' });
    const denied = render(source, <><KeysError e={new ClientError('KEYS_FAILED', 'KEYS_FAILED: ssh-keygen: код 1')} /><CheckNote check={{ ok: false, message: 'GitHub не знает этот ключ — добавьте открытый ключ в GitHub → Settings → SSH keys', hostKeysAdded: false }} /></>);
    expect(denied).toContain('role="alert"');
    expect(denied).toContain('ssh-keygen: код 1.');
    expect(denied).toContain('data-live="key-check-result" data-ok="0"');
    expect(denied).toContain('GitHub не знает этот ключ');
    const ok = render(source, <CheckNote check={{ ok: true, login: 'yan', message: 'GitHub пускает: вход как yan', hostKeysAdded: true }} />);
    expect(ok).toContain('data-live="key-check-result" data-ok="1"');
    expect(ok).toContain('GitHub пускает: вход как yan');
    expect(ok).toContain('опубликованные GitHub');
    const offline = new LiveSource({ cmd: async () => ({ ok: true }), subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1, features: ['keys'], profiles: [] } as never, { env: 'vps' });
    // локальное соединение без списка ещё: «Читаю ключи…», строк нет
    expect(render(offline, <LiveKeys live={offline} />)).not.toContain('data-live="key-list"');
    expect(render(offline, <LiveKeys live={offline} />)).toContain('data-live="keys-loading"');
  });

  it('формы ответов: cmd:keys.create → ключ; cmd:keys.check → итог; не того вида — пусто', async () => {
    expect(parseCreatedKey(RAW[0])).toEqual(KEYS[0]);
    expect(parseCreatedKey({ nope: 1 })).toBeNull();
    expect(parseGithubCheck({ ok: true, login: 'yan', message: 'GitHub пускает: вход как yan', hostKeysAdded: true })).toEqual({ ok: true, login: 'yan', message: 'GitHub пускает: вход как yan', hostKeysAdded: true });
    expect(parseGithubCheck({ ok: false, message: 'нет связи', hostKeysAdded: false })).toEqual({ ok: false, message: 'нет связи', hostKeysAdded: false });
    expect(parseGithubCheck(null)).toEqual({ ok: false, message: 'GitHub не ответил', hostKeysAdded: false });
    const client = {
      cmd: async (f: ClientFrame) => (String(f['type']) === 'cmd:keys.create' ? { ok: true, data: { key: RAW[0] } } : { ok: true, data: { ok: true, login: 'yan', message: 'пускает', hostKeysAdded: false } }),
      subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1, features: ['keys'], profiles: [],
    };
    const source = new LiveSource(client as never, { env: 'vps' });
    const made = await source.keysCreate();
    expect(made.file).toBe('id_ed25519');
    expect((await source.keysCheck()).login).toBe('yan');
    expect(source.canKeys).toBe(true);
    const row = renderToString(<KeyRow k={KEYS[1]!} copied onCopy={() => undefined} />);
    expect(row).toContain('скопирован');
    expect(row).toContain('data-private="0"');
  });
});

