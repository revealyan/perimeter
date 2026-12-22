// «Ключи GitHub» пульта (Н3, 22.12) — чистые функции: формы ответов cmd:keys.list / create / check (те же, что у беты,
// packages/supervisor/src/serverKeys.ts, и хоста v2 — driver.ts · keys), разбор ответов, ошибки словами по кодам.
// Пользуются источник (data/live.ts) и раздел настроек (views/settings/Keys.tsx); тесты — без браузера. Секретов здесь
// нет: сервер отдаёт только открытые части ключей (~/.ssh/*.pub), приватные ключи машину не покидают.
import { ClientError } from './client';

/** Возможность в ack на hello: cmd:keys.* исполняет бета (всегда) или хост v2 (ЭП-7) — по ней пульт показывает раздел «Ключи GitHub». */
export const KEYS_FEATURE = 'keys';
/** Куда идти с открытым ключом. */
export const GITHUB_NEW_KEY = 'https://github.com/settings/ssh/new';

/** Открытый SSH-ключ пользователя службы (cmd:keys.list → { keys }). */
export interface ServerKey {
  /** имя файла в ~/.ssh (без .pub) */
  file: string;
  type: string;
  comment: string;
  /** SHA256:… как у ssh-keygen -l */
  fingerprint: string;
  /** строка открытого ключа целиком — её копируют в GitHub */
  publicKey: string;
  /** приватная часть рядом есть (без неё ключ для входа бесполезен) */
  hasPrivate: boolean;
  /** ssh возьмёт его для github.com (IdentityFile из ssh -G) */
  github: boolean;
}

/** Итог проверки входа в GitHub с сервера (cmd:keys.check) — не KeyCheck аккаунта (lib/accounts.ts: проверка ключа API). */
export interface GithubCheck { ok: boolean; login?: string; message: string; hostKeysAdded: boolean }

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Список ключей из ack: строки формы беты; не того вида — пропускаются. */
export function parseServerKeys(v: unknown): ServerKey[] {
  if (!Array.isArray(v)) return [];
  const out: ServerKey[] = [];
  for (const k of v) {
    if (typeof k !== 'object' || k === null) continue;
    const o = k as Record<string, unknown>;
    if (typeof o['file'] !== 'string' || typeof o['publicKey'] !== 'string') continue;
    out.push({
      file: o['file'], type: str(o['type']), comment: str(o['comment']), fingerprint: str(o['fingerprint']), publicKey: o['publicKey'],
      hasPrivate: o['hasPrivate'] === true, github: o['github'] === true,
    });
  }
  return out;
}

/** Ключ из ack cmd:keys.create ({ key }); нет — null. */
export function parseCreatedKey(v: unknown): ServerKey | null {
  const k = parseServerKeys([v]);
  return k[0] ?? null;
}

/** Итог проверки из ack cmd:keys.check. */
export function parseGithubCheck(v: unknown): GithubCheck {
  const o = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
  return { ok: o['ok'] === true, ...(typeof o['login'] === 'string' ? { login: o['login'] } : {}), message: str(o['message']) || (o['ok'] === true ? 'GitHub пускает' : 'GitHub не ответил'), hostKeysAdded: o['hostKeysAdded'] === true };
}

/** Отказ словами (по кодам беты и хаба). */
export function keysError(e: unknown): string {
  if (!(e instanceof ClientError)) return String((e as Error)?.message ?? e);
  const msg = e.message.replace(/^[A-Z_]+: /, '').trim();
  const tail = msg && !msg.endsWith('.') ? `${msg}.` : msg;
  switch (e.code) {
    case 'KEYS_FAILED': return tail || 'Команда не удалась — попробуйте ещё раз.';
    case 'UNAUTHORIZED': return 'Недоступно по правам: ключи сервера читает и создаёт только соединение с правом администратора (телефон — только читает).';
    case 'UNSUPPORTED': return 'Сервер не умеет работу с ключами — supervisor старой версии, обновите его.';
    case 'HOST_UNAVAILABLE': return 'Связи с сервером нет — ключи покажутся, когда подключение поднимется.';
    case 'HOST_TIMEOUT': return 'Сервер не ответил вовремя — проверка GitHub идёт до 45 с, повторите.';
    case 'TIMEOUT': return 'Сервер не ответил вовремя — связь медленная. Попробуйте ещё раз.';
    case 'CLOSED': return 'Соединение с сервером оборвалось — попробуйте ещё раз.';
    default: return tail || 'Команда не удалась.';
  }
}

/** Сортировка как у сервера: первым — тот, что пойдёт в GitHub. */
export const githubKeyOf = (keys: readonly ServerKey[]): ServerKey | undefined => keys.find((k) => k.github);

/** Подпись типа ключа без префикса («ed25519», «rsa»). */
export const keyTypeLabel = (type: string): string => type.replace(/^ssh-/, '') || 'ключ';
