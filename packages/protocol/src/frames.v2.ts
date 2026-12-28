// Протокол v2 — срез 0 (docs/design/v2/protocol-v2.md). Черновик схем: только новые кадры и переговоры.
//
// Главные правила (почему — в спецификации, §2 и §12):
//  • конверт кадра не меняется: `v` остаётся 1, как в frames.ts. Версия v2 — «уровень протокола» (поле `proto`
//    в hello), и он согласуется в рукопожатии: старый клиент и старый сервер видят прежний поток;
//  • неизвестный type не роняет приёмник, неизвестные поля отбрасываются (инвариант 5);
//  • новые значения — только в новых полях и новых кадрах; существующие кадры меняются аддитивно.
//
// Общие фигуры (состояния сессии, сводка, карточка разрешения, блоки контента) берутся из frames.js — чтобы
// правда была в одном месте; из index.ts ничего не импортируется (index.ts будет перепродавать этот файл).

import { z } from 'zod';
// Имена своих экспортов не пересекаются с frames.ts: index.ts перепродаёт оба файла через `export *`.
import {
  PROTOCOL_VERSION, EffortLevelSchema, eventHello, eventPermissionRequest, eventSessionCreated, usage, harnessInfoSchema, modelInfoSchema, permissionDiffSchema, permissionOptionSchema, poolStatsSchema, profileInfo, projectInfoSchema, sanitizeLastSeq, serverSettingsSchema,
  type HarnessInfo, type ModelInfoFrame, type PoolStats, type ServerSettings,
} from './frames.js';

// ─── Уровень протокола ─────────────────────────────────────────────────────

/** Поле `v` кадра: конверт. В v2 не меняется. */
export const ENVELOPE_VERSION = PROTOCOL_VERSION;

/** Уровень протокола v2: что клиент просит в `cmd:hello.proto` и что сервер объявляет в ack. */
export const PROTOCOL_LEVEL = 2 as const;
export const MIN_PROTOCOL_LEVEL = 1 as const;
export const PROTOCOL_LEVELS: readonly number[] = [MIN_PROTOCOL_LEVEL, PROTOCOL_LEVEL];

/**
 * Согласование уровня: минимум из того, что говорит клиент, и того, что умеет сервер. Клиент без `proto`
 * (старый окно-клиент) — уровень 1; клиент из будущего (`proto: 7`) — 2; мусор — 1.
 */
export function negotiateLevel(clientProto: unknown, serverMax: number = PROTOCOL_LEVEL): number {
  const c = typeof clientProto === 'number' && Number.isInteger(clientProto) ? clientProto : MIN_PROTOCOL_LEVEL;
  return Math.max(MIN_PROTOCOL_LEVEL, Math.min(c, serverMax));
}

// ─── Лимиты (единое место: сервер режет по ним, тесты проверяют по ним) ─────

/** Кадр на проводе (JSON, UTF-8) — не больше. Больше — режется на странице, батче и кусках. */
export const MAX_FRAME_BYTES = 256 * 1024;
/** Страница истории и хвост снапшота: элементов не больше (default — сколько просить по умолчанию). */
export const FEED_PAGE_DEFAULT = 50;
export const FEED_PAGE_MAX = 200;
/**
 * Бюджет полезной нагрузки страницы под конверт: 256 КБ минус запас на обёртку (страница с элементами на
 * пределе — около 200,2 КБ на проводе).
 */
export const FEED_PAGE_BUDGET_BYTES = 200 * 1024;
/**
 * Один элемент не тяжелее — в страницу всегда влезает хотя бы один. Складывается из подлимитов с запасом:
 * превью JSON (input, result) до 32 КБ каждое + хунки до 48 КБ + текст до 16K символов (≤ 48 КБ) = 160 КБ.
 * Элемент, прошедший полевые лимиты, проходит и этот; проверяется там, где элемент едет по проводу.
 */
export const FEED_ITEM_MAX_BYTES = 176 * 1024;
export const FEED_PREVIEW_MAX_BYTES = 32 * 1024;
export const FEED_EDIT_MAX_BYTES = 48 * 1024;
/** Символов в одном текстовом поле элемента (превью): текст, результат, строка хунка, вывод. */
export const FEED_TEXT_MAX = 16 * 1024;
/** Кусок полной полезной нагрузки (cmd:feed.item): символов не больше — на проводе ≤ 192 КБ при 3-байтных. */
export const FEED_CHUNK_MAX_CHARS = 64 * 1024;
/**
 * Очередь на проводе v2: реплик не больше, текст каждой — превью не длиннее (целиком реплика вернётся элементом
 * user, когда её возьмут). Худший кадр очереди — 50 × 1536 × 3 байта и служебное — меньше кадра.
 */
export const FEED_QUEUE_MAX = 50;
export const FEED_QUEUE_TEXT_MAX = 1536;
/**
 * Бюджет хвоста ленты в снапшоте — меньше страницы истории: рядом едут карточки, печать (до FEED_TEXT_MAX символов,
 * ≤ 48 КБ) и сводка. Худший снапшот: первый элемент на пределе (176 КБ, берётся всегда) + печать 48 КБ + карточки и
 * сводка несколько КБ — около 230 КБ, в кадр влезает.
 */
export const SNAPSHOT_PAGE_BUDGET_BYTES = 160 * 1024;

/** Батч дельт: окно накопления по времени и потолок по размеру. */
export const DELTA_WINDOW_MS = 40;
export const DELTA_WINDOW_MIN_MS = 30;
export const DELTA_WINDOW_MAX_MS = 50;
export const DELTA_BATCH_MAX_BYTES = 32 * 1024;
export const DELTA_BATCH_MAX_PARTS = 2000;

/** Догон из журнала: больше столько журнальных событий — снапшот. */
export const CATCHUP_MAX_EVENTS = 5000;

/** Медленный клиент: мягкий порог (пропускаем дельты) и жёсткий (закрываем). */
export const CLIENT_BUFFER_SOFT_BYTES = 1024 * 1024;
export const CLIENT_BUFFER_HARD_BYTES = 8 * 1024 * 1024;
/** Выше жёсткого дольше этого — закрыть (иначе всплеск страницы истории рвёт живого клиента). */
export const CLIENT_HARD_GRACE_MS = 5_000;

/** Пульс: интервалы и таймауты — обнаружение мёртвого канала не дольше 25 с с каждой стороны. */
export const PING_CLIENT_MS = 10_000;
export const PING_CLIENT_TIMEOUT_MS = 10_000;
export const PING_CLIENT_MISSES_MAX = 2;
export const PING_SERVER_MS = 20_000;
export const PONG_TIMEOUT_MS = 25_000;

/** Вызов рукопожатия (event:auth.challenge): живёт столько и годится один раз. */
export const AUTH_NONCE_TTL_MS = 60_000;

/** Спаривание: столько живёт талон — секрет в ссылке для QR и код сверки. */
export const PAIR_TTL_MS = 5 * 60_000;
/** Секрет ссылки спаривания: случайных байтов (base64url, 43 символа). */
export const PAIR_SECRET_BYTES = 32;

/** Подписок в режиме live/watch на одно соединение — не больше. */
export const SUBSCRIPTION_MAX = 32;

/**
 * Перенос сессии между серверами (этап 2, Э2-6; семантика — бета, wss.ts cmd:session.export/import): транскрипт
 * едет кусками через ручку (файл во временной папке хоста), а не одним кадром — транскрипты бывают десятки и сотни
 * МБ, кадр — 256 КБ.
 */
/** Один перенос — не больше (байт файла транскрипта); тяжелее — err LIMIT на begin. */
export const TRANSFER_MAX_BYTES = 1024 * 1024 * 1024;
/**
 * Кусок переноса: байтов не больше. base64 куска (4/3) с конвертом — около 171 КБ: кадр import.chunk влезает в
 * обычный лимит 256 КБ с запасом, тяжёлым (BULKY) должен быть только импорт одним кадром (v1).
 */
export const TRANSFER_CHUNK_MAX = 128 * 1024;
/** base64 куска: символов не больше (TRANSFER_CHUNK_MAX байт → 174 764). */
export const TRANSFER_CHUNK_MAX_B64 = Math.ceil(TRANSFER_CHUNK_MAX / 3) * 4;
/**
 * Патч незакоммиченных правок в кадре импорта: символов не больше. В import.begin он едет вместе с остальными
 * полями — кадр тяжёлый (BULKY, до maxPayload транспорта), в обычные 256 КБ патч не влезает.
 */
export const TRANSFER_PATCH_MAX_CHARS = 12 * 1024 * 1024;
/** Ручка переноса живёт столько и до release (экспорт) / commit (импорт); потом — HANDLE_EXPIRED. */
export const TRANSFER_TTL_MS = 60 * 60_000;
/** Одновременно открытых переносов у хоста не больше (каждый — файл до TRANSFER_MAX_BYTES). */
export const TRANSFER_MAX = 8;

/** Коды закрытия сокета сервером (кроме 1008 «чужой Origin» из v1). */
export const CLOSE_CODES = {
  /** внешний клиент без ключа устройства или с плохой подписью */
  UNAUTHORIZED: 4401,
  /** устройство отозвано — соединение режется сразу */
  DEVICE_REVOKED: 4402,
  /** клиент не вычитывает: буфер выше жёсткого порога */
  SLOW_CONSUMER: 4403,
  /** поток битых кадров */
  PROTOCOL_ERROR: 4404,
  /** сервер останавливается: подключиться снова */
  SHUTDOWN: 4405,
} as const;

// ─── Конверт ───────────────────────────────────────────────────────────────

const frameBase = z.object({
  v: z.literal(ENVELOPE_VERSION),
  ts: z.number().int().nonnegative(),
});

/** id команды и id элемента ленты: непрозрачная строка. */
const idSchema = z.string().min(1).max(80);
const sessionIdSchema = z.string().uuid();

/** Команда клиент → сервер: подтверждается ack/err по id. */
const cmdBase = frameBase.extend({ id: idSchema });
/** Команда к сессии: в шапке sessionId (как в v1 — панели и команды сессии берут корень из шапки). */
const sessionCmd = cmdBase.extend({ sessionId: sessionIdSchema });

/** Событие сервер → клиент: seq — номер события в потоке сессии (0 — вне потока: рассылка всем). */
const eventBase = frameBase.extend({ seq: z.number().int().nonnegative() });
const sessionEvent = eventBase.extend({ sessionId: sessionIdSchema });

const int = z.number().int().nonnegative();

// ─── Вес кадра ─────────────────────────────────────────────────────────────

const encoder = new TextEncoder();

/** Размер на проводе: JSON в UTF-8 (без сжатия — лимит считается до permessage-deflate). */
export function frameBytes(value: unknown): number {
  return encoder.encode(JSON.stringify(value) ?? '').length;
}

export function fitsFrame(frame: unknown): boolean {
  return frameBytes(frame) <= MAX_FRAME_BYTES;
}

/** Элемент влезает в свой лимит: проверяется там, где элемент едет по проводу (страница, снапшот, upsert). */
export function fitsItem(item: unknown): boolean {
  return frameBytes(item) <= FEED_ITEM_MAX_BYTES;
}

/** Превью JSON на проводе (input, result): сервер режет длинные строки, целиком — cmd:feed.item. */
const previewSchema = z.unknown().refine(
  (v) => frameBytes(v) <= FEED_PREVIEW_MAX_BYTES,
  `превью больше ${FEED_PREVIEW_MAX_BYTES} байт: обрезать, целиком отдать через cmd:feed.item`,
);

/** Список элементов там, где он едет по проводу: каждый — в пределах лимита элемента. */
const feedItems = () => z.array(feedItemSchema).max(FEED_PAGE_MAX).refine(
  (items) => items.every(fitsItem),
  `элемент тяжелее ${FEED_ITEM_MAX_BYTES} байт`,
);

// ─── Устройства: права, реестр, спаривание (срез 2 «Доступ», §3.2–3.4) ──────

export const DEVICE_RIGHTS = ['read', 'write', 'perm', 'admin'] as const;
export const deviceRightSchema = z.enum(DEVICE_RIGHTS);
export type DeviceRight = z.infer<typeof deviceRightSchema>;
const fingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/, 'отпечаток ключа — 64 hex-символа');
/**
 * Права устройства после спаривания: веб и PWA — чтение, запись, разрешение; admin — только после
 * шага-подтверждения (passkey или биометрия), которого пока нет, — поэтому не выдаётся (channels-transport.md §5).
 */
export const DEVICE_DEFAULT_RIGHTS: readonly DeviceRight[] = ['read', 'write', 'perm'];

/** Команды, которым право не нужно: рукопожатие, пульс и присоединение к спариванию (до hello, тайлит секретом ссылки). */
const FREE_COMMANDS = ['cmd:hello', 'cmd:ping', 'cmd:device.pair.join'] as const;
/** Чтение: список, лента, транскрипт, файлы на чтение, сведения об окружении. */
const READ_COMMANDS = [
  'cmd:session.list', 'cmd:session.subscribe', 'cmd:session.unsubscribe', 'cmd:snapshot.get', 'cmd:feed.page', 'cmd:feed.item',
  'cmd:transcript.get', 'cmd:transcript.image', 'cmd:sessions.search', 'cmd:search.query', 'cmd:session.context', 'cmd:session.runtime',
  'cmd:profile.list', 'cmd:profile.models', 'cmd:profile.usage',
  'cmd:project.list', 'cmd:project.inspect',
  'cmd:fs.list', 'cmd:fs.read', 'cmd:git.status', 'cmd:net.ports', 'cmd:sys.stats', 'cmd:env.probe', 'cmd:harness.probe',
  'cmd:device.list',
  // настройки сервера «сколько живут сессии» (22.12): чтение — как sys.stats; правка — admin (строкой ниже)
  'cmd:server.settings',
  // сторожа релизов (23.12, бета): список — чтение; поставить/снять — запись (в сессию приходит реплика)
  'cmd:watch.list',
  // подписка на вебхук GitHub (23.12, бета): чтение статуса — как список сторожей; секрет и подписка — admin (строкой ниже)
  'cmd:hooks.get',
] as const;
/** Запись: реплика, очередь, ход и жизнь сессии, проекты. */
const WRITE_COMMANDS = [
  'cmd:session.new', 'cmd:session.open', 'cmd:message.send', 'cmd:interrupt', 'cmd:session.unqueue', 'cmd:session.stop', 'cmd:session.wake',
  'cmd:session.rename', 'cmd:session.settings', 'cmd:session.archive', 'cmd:session.delete', 'cmd:session.fork', 'cmd:sessions.adopt',
  'cmd:project.new', 'cmd:project.create', 'cmd:project.rename', 'cmd:project.delete', 'cmd:project.mkdir', 'cmd:project.scan',
  'cmd:watch.release', 'cmd:watch.release.stop',
] as const;
/** Разрешение: ответ на карточку. */
const PERM_COMMANDS = ['cmd:permission.respond'] as const;
/** Администрирование названо прямо — чтобы таблица была полной; чего в ней нет, тоже admin (fail-closed). */
const ADMIN_COMMANDS = [
  'cmd:keys.list', 'cmd:keys.create', 'cmd:keys.check',
  'cmd:mcp.list', 'cmd:mcp.add', 'cmd:mcp.remove', 'cmd:mcp.login.start', 'cmd:mcp.catalog.search', 'cmd:mcp.shared', 'cmd:mcp.toggle',
  'cmd:mcp.shared.add', 'cmd:mcp.shared.remove', 'cmd:mcp.preset',
  'cmd:profile.add', 'cmd:profile.remove', 'cmd:profile.update', 'cmd:profile.check',
  'cmd:profile.login.start', 'cmd:profile.login.code', 'cmd:profile.login.cancel', 'cmd:profile.token.start', 'cmd:profile.token.take',
  'cmd:migrate.inventory', 'cmd:migrate.export', 'cmd:migrate.read', 'cmd:migrate.upload', 'cmd:migrate.preview', 'cmd:migrate.import', 'cmd:migrate.drop',
  'cmd:session.export', 'cmd:session.import', 'cmd:storage.set',
  // перенос сессии кусками (этап 2, Э2-6): как экспорт/импорт одним кадром — admin
  'cmd:session.export.begin', 'cmd:session.export.read', 'cmd:session.export.release',
  'cmd:session.import.begin', 'cmd:session.import.chunk', 'cmd:session.import.commit',
  'cmd:term.open', 'cmd:term.attach', 'cmd:term.list', 'cmd:term.input', 'cmd:term.resize', 'cmd:term.close',
  'cmd:rb.open', 'cmd:rb.list', 'cmd:rb.attach', 'cmd:rb.ack', 'cmd:rb.navigate', 'cmd:rb.input', 'cmd:rb.resize', 'cmd:rb.close',
  'cmd:delegate.settings', 'cmd:delegate.settings.set',
  'cmd:server.settings.set',
  // подписка на вебхук GitHub (23.12, бета): секрет сервера наружу (один раз) и адресат реплик — admin-подобное
  'cmd:hooks.subscribe', 'cmd:hooks.unsubscribe', 'cmd:hooks.rotateSecret',
  'cmd:device.pair.start', 'cmd:device.pair.confirm', 'cmd:device.pair.cancel', 'cmd:device.revoke',
] as const;

/** Право на команду по её типу. На уровне протокола право означает одно: отказ `err UNAUTHORIZED`, если его нет. */
const of = (types: readonly string[], right: DeviceRight): Record<string, DeviceRight> => Object.fromEntries(types.map((t) => [t, right]));
export const COMMAND_RIGHTS: Readonly<Record<string, DeviceRight>> = Object.freeze({
  ...of(READ_COMMANDS, 'read'),
  ...of(WRITE_COMMANDS, 'write'),
  ...of(PERM_COMMANDS, 'perm'),
  ...of(ADMIN_COMMANDS, 'admin'),
});

/** Какого права требует команда: null — никакого; незнакомая — admin (внешний канал всегда «вниз по доверию»). */
export function rightFor(type: string): DeviceRight | null {
  if ((FREE_COMMANDS as readonly string[]).includes(type)) return null;
  return COMMAND_RIGHTS[type] ?? 'admin';
}

export const deviceInfoSchema = z.object({
  id: fingerprintSchema,
  name: z.string().min(1).max(60),
  platform: z.string().max(40).optional(),
  rights: z.array(deviceRightSchema).min(1),
  pairedAt: z.number().int(),
  lastSeenAt: z.number().int().optional(),
  /** это соединение — с этого устройства */
  current: z.boolean().optional(),
});
export type DeviceInfo = z.infer<typeof deviceInfoSchema>;
/** Устройств в реестре не больше: спаривание — с пульта, список должен влезать в кадр. */
export const DEVICE_LIST_MAX = 100;
export const deviceListDataSchema = z.object({ devices: z.array(deviceInfoSchema).max(DEVICE_LIST_MAX) });
export type DeviceListData = z.infer<typeof deviceListDataSchema>;

export const cmdDeviceList = cmdBase.extend({ type: z.literal('cmd:device.list') });
export const cmdDeviceRevoke = cmdBase.extend({ type: z.literal('cmd:device.revoke'), deviceId: fingerprintSchema });
/** Начать спаривание (пульт): ack { pairId, url, code, expiresAt } — ссылка для QR и код сверки. */
export const cmdDevicePairStart = cmdBase.extend({ type: z.literal('cmd:device.pair.start'), name: z.string().min(1).max(60).optional() });
/**
 * Устройство присоединяется к спариванию — единственная команда до hello и без ключа: тайлит секретом ссылки и
 * передаёт публичный ключ. Один раз на талон. ack { code, expiresAt }.
 */
export const cmdDevicePairJoin = cmdBase.extend({
  type: z.literal('cmd:device.pair.join'),
  pairId: idSchema,
  secret: z.string().min(16).max(128),
  name: z.string().min(1).max(60).optional(),
  platform: z.string().max(40).optional(),
  /** публичный ключ устройства — SPKI, base64 (device.ts · exportDeviceKey); что это P-256, проверяет сервер импортом */
  pubkey: z.string().min(64).max(160).regex(/^[A-Za-z0-9+/]+={0,2}$/),
});
/** Подтвердить (пульт): ack { device }; права — по умолчанию DEVICE_DEFAULT_RIGHTS, admin не выдаётся (err UNSUPPORTED). */
export const cmdDevicePairConfirm = cmdBase.extend({
  type: z.literal('cmd:device.pair.confirm'), pairId: idSchema,
  rights: z.array(deviceRightSchema).min(1).max(DEVICE_RIGHTS.length).optional(),
});
export const cmdDevicePairCancel = cmdBase.extend({ type: z.literal('cmd:device.pair.cancel'), pairId: idSchema });
export const devicePairDataSchema = z.object({
  pairId: idSchema,
  url: z.string().url().max(500),
  /** короткий код сверки: телефон показывает, владелец сверяет в пульте */
  code: z.string().regex(/^\d{6}$/),
  expiresAt: z.number().int(),
});
export type DevicePairData = z.infer<typeof devicePairDataSchema>;
export const deviceJoinAckDataSchema = z.object({ code: z.string().regex(/^\d{6}$/), expiresAt: z.number().int() });
/** Спаривание — событие пульту (соединениям с правом admin): талон заведён, устройство прислало ключ, подтверждено, отменено. */
export const devicePairEventSchema = z.object({
  pairId: idSchema,
  phase: z.enum(['started', 'joined', 'confirmed', 'cancelled']),
  /** код сверки и срок — пока талон ждёт */
  code: z.string().regex(/^\d{6}$/).optional(),
  expiresAt: int.optional(),
  /** кто присоединился — пульт покажет имя и платформу до подтверждения */
  device: z.object({ name: z.string().min(1).max(60), platform: z.string().max(40).optional() }).optional(),
});
export const eventDevicePair = eventBase.extend({ type: z.literal('event:device.pair'), pair: devicePairEventSchema });
export type EventDevicePair = z.infer<typeof eventDevicePair>;

// ─── Рукопожатие ───────────────────────────────────────────────────────────

/** Кто подключился: имя и версия сборки; features — что умеет клиент (сервер не шлёт лишнего неумеющему). */
export const clientInfoSchema = z.object({
  name: z.string().min(1).max(40),
  version: z.string().min(1).max(40),
  platform: z.string().max(40).optional(),
  features: z.array(z.string().min(1).max(40)).max(50).optional(),
});
export type ClientInfo = z.infer<typeof clientInfoSchema>;

/**
 * Ключ устройства в рукопожатии: устройство = пара ключей (WebCrypto, неотъемлемая), в реестре — отпечаток
 * публичного ключа. Подпись — ECDSA P-256 / SHA-256 (ES256) над UTF-8 `perimeter-hello-v2:<nonce>`; nonce выдаёт
 * сервер кадром event:auth.challenge на этом соединении — один раз и на AUTH_NONCE_TTL_MS. Операции — device.ts.
 */
export const DEVICE_AUTH_MESSAGE = 'perimeter-hello-v2';
export const deviceAuthSchema = z.object({
  /** sha-256 публичного ключа (SPKI), hex */
  device: z.string().regex(/^[a-f0-9]{64}$/, 'отпечаток ключа — 64 hex-символа'),
  nonce: z.string().min(16).max(128),
  alg: z.enum(['ES256']).optional(),
  /**
   * подпись, base64: r‖s (64 байта — как отдаёт WebCrypto, как в JOSE ES256; 88 символов) или DER (до 72 байтов,
   * 96 символов — клиент на node:crypto). Сервер принимает обе (device.ts · verifyDeviceNonce).
   */
  sig: z.string().min(32).max(512),
});
export type DeviceAuth = z.infer<typeof deviceAuthSchema>;

/**
 * cmd:hello v2 — тот же кадр, что в v1, с добавками. Поле proto — высший уровень, который говорит клиент:
 * старый сервер его отбросит (zod вырезает незнакомые поля) и ответит как раньше. auth — только для внешних
 * соединений (за обратным прокси); локальные (ssh-туннель, ретранслятор «без портов») рукопожатие проходят
 * без ключа. lastSeq — подсказка догона уровня 1; на уровне 2 курсоры уходят в cmd:session.subscribe.
 */
export const cmdHelloSchema = cmdBase.extend({
  type: z.literal('cmd:hello'),
  // число, не literal: клиент из будущего с proto: 7 не должен ронять рукопожатие
  proto: z.number().int().min(1).max(1000).optional(),
  lastSeq: z.preprocess(sanitizeLastSeq, z.record(z.string(), z.number().int().nonnegative())),
  client: clientInfoSchema.optional(),
  auth: deviceAuthSchema.optional(),
});
export type CmdHello = z.infer<typeof cmdHelloSchema>;

/**
 * Возможности сервера — ack на hello, аддитивно. Уровень 1 знает только `ping` (0.3.17); остальные — уровень 2.
 * Незнакомая возможность не роняет ack: клиент проверяет `has('имя')`.
 */
export const SERVER_FEATURES = [
  'ping',           // отвечает на cmd:ping (уровень 1, 0.3.17)
  'subscribe',      // cmd:session.subscribe/unsubscribe, режимы live/watch
  'snapshot',       // cmd:snapshot.get
  'feed.versions',  // event:feed.item с версией элемента и готовыми хунками правок
  'feed.pages',     // cmd:feed.page, cmd:feed.item
  'delta.batch',    // event:feed.delta батчами окна 30–50 мс
  'journal',        // журнал на диске: догон без дельт переживает рестарт
  'device.auth',    // ключ устройства в рукопожатии, реестр устройств
  'models',         // ack на hello отдаёт модели аккаунта сервера (models, defaultModel)
  'profiles',       // ack на hello отдаёт профили аккаунтов сервера (profiles), cmd:profile.list — тоже
  'panels',         // терминал, файлы, git, порты (кадры v1)
  'rb',             // удалённый браузер (кадры v1)
  'session.transfer', // перенос сессий: export.begin/read/release, import.begin/chunk/commit (кусками) и export/import одним кадром (v1)
  'harness',         // харнесы codex / ACP в хосте движков (Э3-6): cmd:harness.probe, cmd:session.new { harness }, карточки с вариантами
  'search',          // поиск по своим сессиям хаба (Э3-7a): cmd:search.query — лента и имена, сниппет с подсветкой и маской секретов
] as const;
export type ServerFeature = typeof SERVER_FEATURES[number];

/** Возможности клиента: что он умеет принимать (не то же, что права устройства). */
export const CLIENT_FEATURES = [
  'watch',          // умеет режим watch: фоновой вкладке дельты не нужны
] as const;

/**
 * `event:hello` на уровне 2 — без списков: сессии, профили и проекты приходят своими командами (3.5), список
 * сессий в hello весил мегабайты. Уровню 1 — как в v1, со списками (те же поля, та же схема).
 */
// Списки — в форме v1: уровень 2 их в hello не читает, а от старого сервера они должны разобраться целиком
export const eventHelloV2 = eventHello.extend({
  sessions: eventHello.shape.sessions.optional(),
  profiles: eventHello.shape.profiles.optional(),
  projects: eventHello.shape.projects.optional(),
});
export type EventHelloV2 = z.infer<typeof eventHelloV2>;

/** Кем вошло устройство: так клиент узнаёт свои права и скрывает то, чего ему не положено. */
export const helloDeviceSchema = z.object({
  id: fingerprintSchema,
  name: z.string().min(1).max(60),
  rights: z.array(deviceRightSchema).min(1),
});
export type HelloDevice = z.infer<typeof helloDeviceSchema>;

export const helloAckDataSchema = z.object({
  features: z.array(z.string().min(1).max(40)).max(100).optional(),
  /** уровень, который выбрал сервер; нет поля — сервер уровня 1 */
  proto: z.number().int().positive().optional(),
  /** соединение вошло по ключу устройства — его отпечаток, имя и права; локальному и уровню 1 поля нет */
  device: helloDeviceSchema.optional(),
  /** модели аккаунта сервера (файл моделей установщика): выбор для новой сессии — cmd:session.new { model }; нет поля — модель по умолчанию */
  models: z.array(modelInfoSchema).max(200).optional(),
  /** модель новой сессии, если клиент не выбрал (id из models) */
  defaultModel: z.string().min(1).optional(),
  /** профили аккаунтов сервера (реестр установщика): выбор для новой сессии — cmd:session.new { profile, model }; нет — аккаунт один */
  profiles: z.array(profileInfo).max(50).optional(),
  /** харнесы сервера (Э3-6): возможности, версии, установленность — выбор для новой сессии cmd:session.new { harness }; то же даёт cmd:harness.probe */
  harnesses: z.array(harnessInfoSchema).max(20).optional(),
  /** пул тёплых процессов хоста (ЭП-6): на момент рукопожатия; свежее — cmd:sys.stats; нет пула — поля нет */
  pool: poolStatsSchema.optional(),
  /** настройки сервера «сколько живут сессии» (22.12): с хоста (host.attach.settings); то же даёт cmd:server.settings; старый хост — поля нет */
  settings: serverSettingsSchema.optional(),
});
export type HelloAckData = z.infer<typeof helloAckDataSchema>;
/** Профиль аккаунта сервера в рукопожатии (та же форма, что profileInfo уровня 1). */
export type ProfileInfo = z.infer<typeof profileInfo>;

/** Данные ack на hello: пустой или битый ack — старый сервер (возможностей нет, уровень 1). */
export function helloAck(data: unknown): { level: number; features: string[]; device?: HelloDevice; models?: ModelInfoFrame[]; defaultModel?: string; profiles?: ProfileInfo[]; harnesses?: HarnessInfo[]; pool?: PoolStats; settings?: ServerSettings } {
  const parsed = helloAckDataSchema.safeParse(data);
  if (!parsed.success) return { level: MIN_PROTOCOL_LEVEL, features: [] };
  return {
    level: negotiateLevel(parsed.data.proto), features: parsed.data.features ?? [], ...(parsed.data.device ? { device: parsed.data.device } : {}),
    ...(parsed.data.models && parsed.data.models.length ? { models: parsed.data.models } : {}), ...(parsed.data.defaultModel ? { defaultModel: parsed.data.defaultModel } : {}),
    ...(parsed.data.profiles && parsed.data.profiles.length ? { profiles: parsed.data.profiles } : {}),
    ...(parsed.data.harnesses && parsed.data.harnesses.length ? { harnesses: parsed.data.harnesses } : {}),
    ...(parsed.data.pool ? { pool: parsed.data.pool } : {}),
    ...(parsed.data.settings ? { settings: parsed.data.settings } : {}),
  };
}

/**
 * Вызов рукопожатия: первое, что шлёт сервер внешнему соединению. Уровень 1 его не знает и игнорирует
 * (незнакомый тип), рукопожатие проходит как раньше.
 */
export const eventAuthChallenge = eventBase.extend({
  type: z.literal('event:auth.challenge'),
  nonce: z.string().min(16).max(128),
  ttlMs: int.optional(),
  methods: z.array(z.string().min(1).max(40)).optional(),
});
export type EventAuthChallenge = z.infer<typeof eventAuthChallenge>;

// ─── Сессия: сводка и очередь без тяжёлых payloads ─────────────────────────

/**
 * Реплика в очереди на проводе v2: картинки — числом, не base64 (кадр очереди уходит при каждом изменении,
 * hello и ответ на отправку — мегабайты каждому клиенту, engine-5 из кросс-ревью 06.12).
 */
export const queuedMessageSchemaV2 = z.object({
  id: idSchema,
  /** превью текста; truncated — реплика длиннее, целиком — элементом user, когда её возьмут */
  text: z.string().min(1).max(FEED_QUEUE_TEXT_MAX),
  truncated: z.boolean().optional(),
  /** сколько картинок в реплике; сами картинки — по cmd:feed.item (part: input), когда реплика станет элементом */
  images: int.optional(),
  ts: z.number().int(),
  sent: z.boolean(),
});
export type QueuedMessageV2 = z.infer<typeof queuedMessageSchemaV2>;
const queueV2 = z.array(queuedMessageSchemaV2).max(FEED_QUEUE_MAX);

/**
 * Сводка сессии v2 без очереди — для списка сессий и снапшота: очередь тяжелее и меняется чаще сводки, она едет
 * своим кадром (event:session.queue) и в сводке при создании и изменении сведений. harness — кто крутит сессию
 * (claude | codex | gemini | acp:<id>): строкой в новом поле, не новым значением строгого enum provider.
 */
export const sessionSummarySchemaV2 = eventSessionCreated.shape.session.omit({ queue: true }).extend({
  harness: z.string().min(1).max(80).optional(),
});
export type SessionSummaryV2 = z.infer<typeof sessionSummarySchemaV2>;

/** Сводка с очередью (создание сессии, изменение сведений): очередь — превью без картинок, не больше FEED_QUEUE_MAX реплик. */
export const sessionSummaryWithQueueSchemaV2 = sessionSummarySchemaV2.extend({ queue: queueV2.optional() });
export type SessionSummaryWithQueueV2 = z.infer<typeof sessionSummaryWithQueueSchemaV2>;

/**
 * Очередь на уровне 2 — своей формой: картинки числом, текст превью (в v1 — base64 и текст целиком, кадр очереди
 * мог уйти за мегабайты). Разбирается парсером v2, форма v1 от старого сервера — запасным.
 */
export const eventSessionQueueV2 = eventBase.extend({
  type: z.literal('event:session.queue'),
  sessionId: sessionIdSchema.optional(),
  queue: queueV2,
});
/** Событие создания сессии на уровне 2: сводка с очередью в форме v2. */
export const eventSessionCreatedV2 = eventBase.extend({
  type: z.literal('event:session.created'),
  session: sessionSummaryWithQueueSchemaV2,
});

// ─── Карточка разрешения ───────────────────────────────────────────────────

/** Висящая карточка: форма event:permission.request плюс добавки харнесов (docs/design/harness.md §7). */
export const permissionCardSchema = eventPermissionRequest
  .omit({ v: true, ts: true, seq: true, sessionId: true, type: true, input: true })
  .extend({
    /** ввод — превью до FEED_PREVIEW_MAX_BYTES: агент может подать на разрешение целый файл, кадр — ≤ 256 КБ */
    input: previewSchema,
    kind: z.enum(['tool', 'command', 'file_change', 'network', 'mcp', 'question', 'delegate']).optional(),
    title: z.string().max(400).optional(),
    options: z.array(z.object({ id: z.string().min(1).max(80), label: z.string().min(1).max(200), description: z.string().max(400).optional() })).max(20).optional(),
    timeoutMs: int.optional(),
    diffs: z.array(permissionDiffSchema).max(50).optional(),
    /** когда агент спросил (epoch ms) */
    askedAt: z.number().int(),
    /** seq кадра события permission.request */
    seq: int,
  });
export type PermissionCard = z.infer<typeof permissionCardSchema>;

/**
 * event:permission.request на уровне 2: карточка с добавками харнесов. Разбирается парсером v2 — запасной
 * парсер v1 вырезал бы options/kind/title до того, как они в него переедут. Уровень 1 видит прежний кадр.
 */
export const eventPermissionRequestV2 = sessionEvent.extend({
  type: z.literal('event:permission.request'),
  requestId: z.string().min(1),
  toolName: z.string(),
  input: previewSchema,
  questions: eventPermissionRequest.shape.questions.optional(),
  kind: permissionCardSchema.shape.kind,
  title: permissionCardSchema.shape.title,
  options: permissionCardSchema.shape.options,
  timeoutMs: int.optional(),
  diffs: permissionCardSchema.shape.diffs,
  /** когда агент спросил (epoch ms) — карточка не двигает порядок сессии в сайдбаре; нет — время кадра (ts) */
  askedAt: z.number().int().optional(),
});

// ─── Лента: элементы с версиями ────────────────────────────────────────────

/**
 * Виды элементов — те же слова, что у ленты окна (renderer FeedItem) и читателя журнала (TranscriptItem):
 * user, text, thinking, tool, turn, subagent, permission, error, notice, compact. Из v1 склеены tool-use и
 * tool-result в один tool (результат приклеивает сервер, а не окно); state → notice, permission-log → permission.
 * Одна модель для всех харнесов: адаптер мапит своё в эти виды, окно не знает, кто крутил сессию.
 */
export const FEED_KINDS = ['user', 'text', 'thinking', 'tool', 'turn', 'subagent', 'permission', 'error', 'notice', 'compact'] as const;
export const feedKindSchema = z.enum(FEED_KINDS);

/** id элемента: назначает сервер при рождении блока; символы — чтобы курсор `seq:id` разбирался однозначно. */
export const itemIdSchema = z.string().regex(/^[A-Za-z0-9_.@-]{1,80}$/, 'id элемента: латиница, цифры, _ . @ -');

const textMax = z.string().max(FEED_TEXT_MAX);
const flag = z.boolean().optional();

/** Обязательная часть элемента. */
const feedItemBase = z.object({
  id: itemIdSchema,
  /** версия элемента: 1 при рождении, +1 на каждое изменение; у одного элемента — только рост */
  v: z.number().int().positive(),
  /** seq события, которым элемент родился: порядок в ленте и позиция курсора */
  seq: int,
  ts: z.number().int().nonnegative(),
});

const permissionKindSchema = z.enum(['tool', 'command', 'file_change', 'network', 'mcp', 'question', 'delegate']);

/** Строка хунка: контекст, удалённая или добавленная; текст — превью до FEED_TEXT_MAX. */
export const diffLineSchema = z.object({ t: z.enum(['ctx', 'del', 'add']), text: textMax });
/** Готовый хунок правки (как structuredPatch SDK): сервер считает один раз, окно не делает LCS. */
export const hunkSchema = z.object({
  oldStart: int,
  oldLines: int,
  newStart: int,
  newLines: int,
  lines: z.array(diffLineSchema).max(5000),
});
/** Правка файла: путь и хунки; truncated — хунки обрезаны, целиком — cmd:feed.item (part: diff). */
export const editSchema = z.object({
  path: z.string().min(1).max(1024),
  hunks: z.array(hunkSchema).max(2000),
  added: int,
  removed: int,
  truncated: flag,
}).refine((e) => frameBytes(e) <= FEED_EDIT_MAX_BYTES, `хунки больше ${FEED_EDIT_MAX_BYTES} байт: обрезать с truncated, целиком — cmd:feed.item (part: diff)`);
export type EditHunks = z.infer<typeof editSchema>;

const userItem = feedItemBase.extend({
  kind: z.literal('user'),
  data: z.object({
    text: textMax,
    truncated: flag,
    /** сколько картинок; сами — по cmd:feed.item (part: input) */
    images: int.optional(),
    /** queued — в очереди сервера; sent — агент взял (взятое не убрать); dropped — снята из очереди до взятия */
    status: z.enum(['queued', 'sent', 'dropped']),
    /** реплика делегирования, не человека: в ленте свернута */
    internal: flag,
  }),
});

const textItem = feedItemBase.extend({
  kind: z.literal('text'),
  data: z.object({ text: textMax, truncated: flag }),
});

const thinkingItem = feedItemBase.extend({
  kind: z.literal('thinking'),
  data: z.object({ text: textMax, truncated: flag }),
});

/**
 * Вызов инструмента: рождается в status=running (ввод известен), результат приклеивает вторая версия.
 * input/result — превью JSON (длинные строки обрезаны до FEED_TEXT_MAX); full перечисляет, что доступно целиком.
 */
const toolItem = feedItemBase.extend({
  kind: z.literal('tool'),
  data: z.object({
    callId: z.string().min(1).max(80),
    tool: z.string().min(1).max(200),
    kind: permissionKindSchema.optional(),
    /** человекочитаемое: команда, путь файла */
    title: z.string().max(400).optional(),
    status: z.enum(['running', 'done', 'error']),
    input: previewSchema.optional(),
    result: previewSchema.optional(),
    durationMs: int.optional(),
    edit: editSchema.optional(),
    /** живой вывод команды (хвост) — приходит дельтами kind=output, в финале обрезан до превью */
    output: textMax.optional(),
    /** что обрезано и доступно целиком через cmd:feed.item */
    full: z.array(z.enum(['text', 'input', 'result', 'output', 'diff'])).max(8).optional(),
  }),
});

/** Итог хода: та же форма, что клиент окна хранит в lastResult. */
const turnItem = feedItemBase.extend({
  kind: z.literal('turn'),
  data: z.object({
    subtype: z.string().max(80).optional(),
    interrupted: flag,
    isError: flag,
    costUsd: z.number().nonnegative().optional(),
    /** токены этого хода (вход · кэш · выход): окно суммирует по сессии; после ресинка — из журнала/снапшота */
    usage: usage.optional(),
    numTurns: int.optional(),
    durationMs: int.optional(),
    error: textMax.optional(),
  }),
});

const subagentItem = feedItemBase.extend({
  kind: z.literal('subagent'),
  data: z.object({
    phase: z.enum(['start', 'stop']),
    /** toolUseId вызова, породившего субагента */
    parent: z.string().min(1).max(80),
    agentType: z.string().max(80).optional(),
    title: z.string().max(200).optional(),
    status: z.string().max(80).optional(),
  }),
});

/** Запись о решении по карточке (бывший permission-log). */
const permissionItem = feedItemBase.extend({
  kind: z.literal('permission'),
  data: z.object({
    behavior: z.enum(['allow', 'deny', 'timeout']),
    toolName: z.string().max(200).optional(),
    reason: textMax.optional(),
    /** кто решил: с локального клиента или с устройства */
    from: z.enum(['local', 'device']).optional(),
  }),
});

const errorItem = feedItemBase.extend({
  kind: z.literal('error'),
  data: z.object({ code: z.string().min(1).max(80), text: textMax }),
});

/** Служебная строка («сессия готова · модель · инструментов N»). */
const noticeItem = feedItemBase.extend({
  kind: z.literal('notice'),
  data: z.object({ text: textMax }),
});

/** Сжатие контекста: раскрытая запись с цифрами; изложение (summary) приходит следующей версией. */
const compactItem = feedItemBase.extend({
  kind: z.literal('compact'),
  data: z.object({
    phase: z.enum(['done', 'failed']),
    trigger: z.enum(['manual', 'auto']).optional(),
    preTokens: int.optional(),
    postTokens: int.optional(),
    durationMs: int.optional(),
    error: textMax.optional(),
    summary: textMax.optional(),
    truncated: flag,
  }),
});

export const feedItemSchema = z.discriminatedUnion('kind', [
  userItem, textItem, thinkingItem, toolItem, turnItem, subagentItem, permissionItem, errorItem, noticeItem, compactItem,
]);
export type FeedItem = z.infer<typeof feedItemSchema>;
export type FeedItemOf<K extends FeedItem['kind']> = Extract<FeedItem, { kind: K }>;

/**
 * Правило применения upsert: элемент применяется, только если он новее (v больше) или его ещё нет.
 * Иначе — stale, ничего не меняется: дубль догона, догон поверх живого кадра, повтор после реконнекта.
 */
export type UpsertResult = 'created' | 'updated' | 'stale';
export function applyUpsert(store: Map<string, FeedItem>, incoming: FeedItem): UpsertResult {
  const cur = store.get(incoming.id);
  if (cur === undefined) {
    store.set(incoming.id, incoming);
    return 'created';
  }
  if (incoming.v <= cur.v) return 'stale';
  store.set(incoming.id, incoming);
  return 'updated';
}

/** Элементы ленты по порядку: по seq рождения (он уникален в сессии). */
export function sortFeed<T extends { seq: number }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => a.seq - b.seq);
}

// ─── Курсор, страница истории, снапшот ─────────────────────────────────────

const CURSOR_RE = /^(\d{1,15}):([A-Za-z0-9_.@-]{1,80})$/;

/** Курсор страницы: `seq:id` первого элемента страницы; следующая страница — всё, что старше него. */
export function encodeFeedCursor(seq: number, id: string): string {
  return `${seq}:${id}`;
}

export function decodeFeedCursor(cursor: string): { seq: number; id: string } | null {
  const m = CURSOR_RE.exec(cursor);
  return m ? { seq: Number(m[1]), id: m[2]! } : null;
}

export const feedCursorSchema = z.string().regex(CURSOR_RE, 'курсор страницы: seq:id');

/** Страница истории — ответ cmd:feed.page и хвост снапшота. */
export const feedPageDataSchema = z.object({
  sessionId: sessionIdSchema,
  /** старые → новые; не больше FEED_PAGE_MAX и каждый элемент в пределах лимита элемента */
  items: feedItems(),
  /** курсор следующей, более старой страницы; null — лента показана до начала */
  next: feedCursorSchema.nullable(),
  /** последний seq сессии на момент страницы */
  lastSeq: int,
}).refine(fitsFrame, `страница больше ${MAX_FRAME_BYTES} байт: резать fitFeedPage`);
export type FeedPageData = z.infer<typeof feedPageDataSchema>;

/**
 * Резать страницу по двум лимитам сразу — числу элементов и байтам: первый элемент берётся всегда (элемент
 * по схеме не тяжелее FEED_ITEM_MAX_BYTES, а бюджет страницы больше), дальше — пока страница влезает в кадр.
 * На вход — проекция новыми вперёд; на выходе старые → новые и курсор продолжения.
 */
export function fitFeedPage(
  newestFirst: readonly FeedItem[],
  opts: { limit?: number; budgetBytes?: number } = {},
): { items: FeedItem[]; next: string | null; bytes: number } {
  const limit = Math.min(Math.max(1, opts.limit ?? FEED_PAGE_DEFAULT), FEED_PAGE_MAX);
  const budget = opts.budgetBytes ?? FEED_PAGE_BUDGET_BYTES;
  const taken: FeedItem[] = [];
  let bytes = 2; // []
  for (const it of newestFirst) {
    if (taken.length >= limit) break;
    const add = frameBytes(it) + (taken.length > 0 ? 1 : 0);
    if (taken.length > 0 && bytes + add > budget) break;
    taken.push(it);
    bytes += add;
  }
  const items = taken.reverse();
  const oldest = items[0];
  return { items, next: oldest ? encodeFeedCursor(oldest.seq, oldest.id) : null, bytes };
}

/** Текущая печать сессии: блок, который ещё не стал элементом; itemId — какой элемент родится, дельты продолжают его. */
export const partialSchema = z.object({
  itemId: itemIdSchema,
  kind: z.enum(['text', 'thinking', 'input_json']),
  /** накопленный текст (превью) */
  text: textMax,
  truncated: flag,
});
export type FeedPartial = z.infer<typeof partialSchema>;

/** Какая карточка висит на границе снапшота: сама карточка приходит кадром event:permission.request после ack подписки. */
export const pendingCardSchema = z.object({ requestId: z.string().min(1), seq: int });
export type PendingCard = z.infer<typeof pendingCardSchema>;

/** последний seq сессии: −1 — событий ещё не было (перенесённая или новорождённая сессия) */
const lastSeqSchema = z.number().int().min(-1);

/**
 * Снапшот сессии — способ открыть сессию и вернуться после долгого перерыва. lastSeq — граница: всё с seq ≤
 * lastSeq уже учтено здесь, живые кадры после снапшота идут с seq > lastSeq (−1 — событий ещё не было, как в ack
 * подписки: новорождённую сессию открывают сразу после session.new). Элементы в items — с их версиями:
 * опоздавшие upsertы применяются по правилу applyUpsert (v больше — применить, иначе отбросить).
 * Хвост режется с бюджетом SNAPSHOT_PAGE_BUDGET_BYTES; лимит кадра держит схема.
 */
export const snapshotSchema = z.object({
  sessionId: sessionIdSchema,
  /** −1 — событий ещё не было: новорождённая или перенесённая сессия (как в ack подписки) */
  lastSeq: lastSeqSchema,
  /** без очереди: очередь и сами карточки приходят текущими фактами после ack подписки (спецификация §4.1) */
  session: sessionSummarySchemaV2,
  /** какие карточки висят (клиент гасит те, кого здесь нет); ввод — в кадрах permission.request */
  permissions: z.array(pendingCardSchema).max(50),
  /** хвост ленты, старые → новые */
  items: feedItems(),
  /** более старая страница; null — лента короче хвоста */
  next: feedCursorSchema.nullable(),
  partial: partialSchema.nullable(),
}).refine(fitsFrame, `снапшот больше ${MAX_FRAME_BYTES} байт: хвост резать с бюджетом ${SNAPSHOT_PAGE_BUDGET_BYTES}`);
export type Snapshot = z.infer<typeof snapshotSchema>;

// ─── Подписки ─────────────────────────────────────────────────────────────

/**
 * live — человек смотрит: элементы ленты и батчи дельт; watch — вкладка в фоне: элементы без дельт (лента
 * строится, печати не видно); без подписки — только сигналы (смена состояния, очередь, карточки, итог хода).
 */
export const subscribeModeSchema = z.enum(['live', 'watch']);
export type SubscribeMode = z.infer<typeof subscribeModeSchema>;

export const cmdSessionSubscribe = sessionCmd.extend({
  type: z.literal('cmd:session.subscribe'),
  mode: subscribeModeSchema.default('live'),
  /** последний применённый клиентом seq сессии (журнальный или дельтовый); нет — клиент без состояния */
  since: int.optional(),
});
export const cmdSessionUnsubscribe = sessionCmd.extend({ type: z.literal('cmd:session.unsubscribe') });

/** Чем закончилась подписка: клиент на уровне, догон из журнала или нужен снапшот (и почему). */
export const resumeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('live'), fromSeq: int }),
  z.object({ kind: z.literal('catchup'), fromSeq: int, toSeq: int, events: int }),
  z.object({ kind: z.literal('snapshot'), reason: z.enum(['no-cursor', 'ahead', 'hole', 'too-far', 'no-journal']) }),
]);
export type Resume = z.infer<typeof resumeSchema>;
export type SnapshotReason = Extract<Resume, { kind: 'snapshot' }>['reason'];

export const subscribeAckDataSchema = z.object({
  sessionId: sessionIdSchema,
  mode: subscribeModeSchema,
  lastSeq: lastSeqSchema,
  resume: resumeSchema,
  /** текущая печать (только в live); null — сессия не печатает */
  partial: partialSchema.nullable(),
});
export type SubscribeAckData = z.infer<typeof subscribeAckDataSchema>;

// ─── Журнал на диске и решение «догон или снапшот» ────────────────────────

/** Полезная запись журнала тяжелее — обрезается с пометкой (как в журнале ленты H0.4). */
export const JOURNAL_RECORD_MAX_BYTES = 256 * 1024;

/**
 * Строка журнала `<данные>/feeds/<sessionId>.jsonl` — append, по записи на строку. В журнал идёт всё, что
 * получает seq, кроме дельт, терминала и браузера; реплика человека — запись u со своим seq. Дельты номера
 * получают (единый счётчик потока), но в журнал не пишутся — «дыры» между seq журнала это дельты, не потери.
 */
/**
 * Какой элемент родило или изменило событие: id и итоговая версия. С ними проекция после рестарта хаба собирается
 * из журнала с теми же id и v, без дельт (печать рождает элемент до того, как блок дописан, — id знает только
 * запись; спецификация §14.2, вопрос 10).
 */
const itemRefSchema = z.object({ id: itemIdSchema, v: int });
/**
 * Откуда запись пришла: номер по счётчику хоста движков в его текущем воплощении (host-link.ts), либо `transcript` —
 * история сессии, уложенная в журнал из транскрипта беты (адаптер «бета → хаб», Н3): элементы транскрипта seq беты
 * не несут, поэтому без номера; курсор беты после такой укладки — в x последней её записи (`beta:<n>`).
 */
const sourceRefSchema = z.string().regex(/^([A-Za-z0-9_-]{1,40}:\d{1,12}|transcript)$/, 'источник записи: <id хоста>:<n> | transcript');
/** Источник записей журнала, уложенных из транскрипта беты (без номера seq: элементы транскрипта его не несут). */
export const TRANSCRIPT_SOURCE = 'transcript';
export type SourceRef = z.infer<typeof sourceRefSchema>;

export const journalRecordSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('e'),
    seq: int,
    ts: z.number().int().nonnegative(),
    /** кадр события, как он ушёл в поток (проверен схемой v1 до выдачи seq) */
    f: z.object({ type: z.string().min(1) }).passthrough(),
    iv: itemRefSchema.optional(),
    /** источник записи: `<id хоста движков>:<n>` — по нему хост после обрыва знает, что уже в журнале */
    x: sourceRefSchema.optional(),
  }),
  z.object({
    t: z.literal('u'),
    seq: int,
    ts: z.number().int().nonnegative(),
    text: z.string().max(JOURNAL_RECORD_MAX_BYTES),
    images: int.optional(),
    clientTag: z.string().min(1).max(80).optional(),
    internal: z.boolean().optional(),
    x: sourceRefSchema.optional(),
    status: z.enum(['queued', 'sent', 'dropped']).optional(),
    iv: itemRefSchema.optional(),
  }),
]);
export type JournalRecord = z.infer<typeof journalRecordSchema>;

/** Что сервер знает о журнале сессии к моменту подписки. */
export interface JournalState {
  /** файл читается целиком, без битых строк */
  ok: boolean;
  /** seq первой записи; null — журнала нет */
  firstSeq: number | null;
  /**
   * верхняя граница потерянного хвоста: после kill -9 реестр успел записать lastSeq больше, чем дошло до
   * журнала. Номера из (журнал, hole] не переиспользуются, но их событий в журнале нет — старый курсор не догнать
   */
  hole: number | null;
}

export interface ResumeInput {
  /** курсор клиента; undefined — клиент без состояния */
  since: number | undefined;
  /** текущий последний seq сессии (−1 — событий не было) */
  lastSeq: number;
  journal: JournalState;
  /** сколько журнальных записей лежит в (since, lastSeq] — сервер считает по своей проекции */
  pending: number;
}

/**
 * Решение подписки — чистая функция, одна на сервер и тесты. Порядок проверок существен: сначала всё, из-за
 * чего догонить нельзя в принципе, потом объём, потом «нечего догонять».
 */
export function resumeDecision(i: ResumeInput): Resume {
  const { since, lastSeq, journal } = i;
  if (since === undefined) return { kind: 'snapshot', reason: 'no-cursor' };
  if (since > lastSeq) return { kind: 'snapshot', reason: 'ahead' };
  if (!journal.ok || journal.firstSeq === null) {
    // журнала нет, а события были — их не догнать; событий не было или клиент и так на уровне — live
    if (since >= lastSeq) return { kind: 'live', fromSeq: since };
    return { kind: 'snapshot', reason: 'no-journal' };
  }
  if (journal.hole !== null && since < journal.hole) return { kind: 'snapshot', reason: 'hole' };
  if (since + 1 < journal.firstSeq) return { kind: 'snapshot', reason: 'too-far' };
  if (i.pending > CATCHUP_MAX_EVENTS) return { kind: 'snapshot', reason: 'too-far' };
  if (i.pending === 0 || since >= lastSeq) return { kind: 'live', fromSeq: since };
  return { kind: 'catchup', fromSeq: since, toSeq: lastSeq, events: i.pending };
}

// ─── События v2 ────────────────────────────────────────────────────────────

/** Сводка сессии изменилась (имя, архив, модель, настройки) — всем, вместо «только ack» (proto-6, 06.12). */
export const eventSessionUpdated = eventBase.extend({
  type: z.literal('event:session.updated'),
  session: sessionSummaryWithQueueSchemaV2,
});
export const eventSessionDeleted = eventBase.extend({
  type: z.literal('event:session.deleted'),
  sessionId: sessionIdSchema,
});
/** Проекты изменились (создан, переезд) — всем; hello их больше не тащит. */
export const eventProjects = eventBase.extend({
  type: z.literal('event:projects'),
  projects: z.array(projectInfoSchema),
});

/**
 * Элемент ленты — upsert целиком с версией; только подписчикам (live и watch). seq в шапке — seq события,
 * которым элемент изменился (не меньше seq рождения внутри item). Правило применения — applyUpsert.
 */
export const eventFeedItem = sessionEvent.extend({
  type: z.literal('event:feed.item'),
  item: feedItemSchema.refine(fitsItem, `элемент тяжелее ${FEED_ITEM_MAX_BYTES} байт`),
});
export type EventFeedItem = z.infer<typeof eventFeedItem>;

export const deltaKindSchema = z.enum(['text', 'thinking', 'input_json', 'output']);
export type DeltaKind = z.infer<typeof deltaKindSchema>;
/** Часть батча: дельта одного блока; tool — имя инструмента в первом input_json вызова («готовит Write…»). */
export const deltaPartSchema = z.object({
  itemId: itemIdSchema,
  kind: deltaKindSchema,
  delta: z.string().max(DELTA_BATCH_MAX_BYTES),
  tool: z.string().min(1).max(200).optional(),
});
export type DeltaPart = z.infer<typeof deltaPartSchema>;

/**
 * Батч дельт — только подписчикам в режиме live. seq в шапке — номер последней дельты батча: батч всегда
 * идёт до следующего неделтового события сессии. gap — часть дельт пропущена (медленный клиент, перегрузка):
 * печать неполна, полный блок придёт элементом.
 */
export const eventFeedDelta = sessionEvent.extend({
  type: z.literal('event:feed.delta'),
  parts: z.array(deltaPartSchema).min(1).max(DELTA_BATCH_MAX_PARTS),
  gap: z.boolean().optional(),
});
export type EventFeedDelta = z.infer<typeof eventFeedDelta>;

/** Рамка догона: start — пошли элементы из журнала, end — догон закончен, дальше живое; abort — не вышло, нужен снапшот. */
export const eventFeedSync = sessionEvent.extend({
  type: z.literal('event:feed.sync'),
  phase: z.enum(['start', 'end', 'abort']),
  fromSeq: int.optional(),
  toSeq: int.optional(),
  reason: z.string().max(200).optional(),
});
export type EventFeedSync = z.infer<typeof eventFeedSync>;

// ─── Команды v2 ────────────────────────────────────────────────────────────

/** Снапшот сессии: состояние, очередь, висящие карточки, lastSeq, хвост ленты. limit — элементов в хвосте. */
export const cmdSnapshotGet = sessionCmd.extend({
  type: z.literal('cmd:snapshot.get'),
  limit: z.number().int().positive().max(FEED_PAGE_MAX).optional(),
});

/** Страница истории: до `limit` элементов старее курсора; без курсора — новейшая страница (хвост). */
export const cmdFeedPage = sessionCmd.extend({
  type: z.literal('cmd:feed.page'),
  before: feedCursorSchema.optional(),
  limit: z.number().int().positive().max(FEED_PAGE_MAX).optional(),
});

/** Часть элемента, обрезанная до превью (full у элемента): кусками по offset в символах от начала. */
export const feedPartSchema = z.enum(['text', 'input', 'result', 'output', 'diff']);
export const cmdFeedItem = sessionCmd.extend({
  type: z.literal('cmd:feed.item'),
  itemId: itemIdSchema,
  part: feedPartSchema,
  offset: int.optional(),
});
export const feedChunkDataSchema = z.object({
  sessionId: sessionIdSchema,
  itemId: itemIdSchema,
  part: feedPartSchema,
  offset: int,
  /** всего символов в части */
  total: int,
  chunk: z.string().max(FEED_CHUNK_MAX_CHARS),
  eof: z.boolean(),
});
export type FeedChunkData = z.infer<typeof feedChunkDataSchema>;

/** Профили аккаунтов — отдельным запросом: hello их больше не возит (тяжесть), изменения — event:profiles. */
export const cmdProfileList = cmdBase.extend({ type: z.literal('cmd:profile.list') });

// ─── Поиск по сессиям (этап 3, Э3-7a) ──────────────────────────────────────

/** Где искать: имя сессии, реплики человека, текст агента (ответы, размышления, ошибки), шаги (вызовы инструментов). */
export const SEARCH_KINDS = ['name', 'user', 'text', 'step'] as const;
export const searchKindSchema = z.enum(SEARCH_KINDS);
export type SearchKind = z.infer<typeof searchKindSchema>;
/** Запрос длиннее — кадр не проходит схему (SCHEMA): слов в нём всё равно больше, чем нужно. */
export const SEARCH_QUERY_MAX = 200;
/** Результатов в ответе: по умолчанию и потолок («показать ещё» — новый запрос с большим limit). */
export const SEARCH_LIMIT_DEFAULT = 30;
export const SEARCH_LIMIT_MAX = 100;
/** Сниппет: окно вокруг первого совпадения (знаков) и потолок частей разметки в одном сниппете. */
export const SEARCH_SNIPPET_CHARS = 240;
export const SEARCH_SNIPPET_PARTS_MAX = 64;

/** Поиск по своим сессиям хаба (лента: имена, реплики, ответы, размышления, шаги). Пустой запрос — пустой результат. */
export const cmdSearchQuery = cmdBase.extend({
  type: z.literal('cmd:search.query'),
  query: z.string().max(SEARCH_QUERY_MAX),
  kinds: z.array(searchKindSchema).max(SEARCH_KINDS.length).optional(),
  limit: z.number().int().positive().max(SEARCH_LIMIT_MAX).optional(),
});

/** Часть сниппета: текст или совпавшее слово (подсветка — сервером: он же нормализовал и замаскировал секреты). */
export const searchSnippetPartSchema = z.object({ text: z.string().max(SEARCH_SNIPPET_CHARS), hit: z.boolean() });
export type SearchSnippetPart = z.infer<typeof searchSnippetPartSchema>;

/** Одна находка: элемент ленты сессии (или само имя сессии). */
export const searchHitSchema = z.object({
  sessionId: sessionIdSchema,
  /** имя сессии сейчас (из реестра) */
  name: z.string().max(200),
  projectId: z.string().min(1).max(80).optional(),
  kind: searchKindSchema,
  snippet: z.array(searchSnippetPartSchema).max(SEARCH_SNIPPET_PARTS_MAX),
  /** сколько раз слова запроса встретились в элементе */
  matches: int,
  /** время элемента (ms); у имени — время сведений сессии */
  updatedAt: int,
  /** seq элемента ленты — куда встать при переходе; имени сессии — последнего события */
  seq: int.optional(),
  /** id элемента ленты — чтобы пульт нашёл его в ленте и промотал */
  itemId: itemIdSchema.optional(),
});
export type SearchHit = z.infer<typeof searchHitSchema>;
export const searchDataSchema = z.object({
  results: z.array(searchHitSchema).max(SEARCH_LIMIT_MAX),
  /** находок больше, чем в ответе: «показать ещё» — тот же запрос с большим limit */
  truncated: z.boolean(),
  tookMs: int,
});
export type SearchData = z.infer<typeof searchDataSchema>;

// ─── Перенос сессий между серверами (этап 2, Э2-6) ─────────────────────────

/** Ручка переноса: uuid, файл `<данные хоста>/transfers/<handle>.jsonl` (экспорт) или `.part` (импорт). */
const handleSchema = z.string().uuid();
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/, 'sha256 — 64 hex-символа');
/** base64 куска: стандартный алфавит с паддингом, символов не больше TRANSFER_CHUNK_MAX_B64. */
const chunkBase64 = z.string().min(1).max(TRANSFER_CHUNK_MAX_B64).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/, 'кусок — base64');
const cwdField = z.string().min(1).max(1024);

/** Слова источника о сессии — что нужно цели, чтобы завести её заново: сводка + claudeSessionId и cwd (в сводке их нет). */
export const exportMetaSchema = sessionSummarySchemaV2.extend({
  claudeSessionId: z.string().min(1).max(80),
  cwd: cwdField,
});
export type ExportMeta = z.infer<typeof exportMetaSchema>;

/**
 * Начать экспорт: спокойная сессия (idle, dead, interrupted) — транскрипт копируется в файл ручки, сессия
 * гаснет и помечается «переехала → to» (архив). Коды: SESSION_NOT_FOUND, SESSION_BUSY, EMPTY_SESSION (ещё нет
 * истории), NO_TRANSCRIPT (файл не читается), LIMIT (переносов слишком много).
 */
export const cmdSessionExportBegin = sessionCmd.extend({
  type: z.literal('cmd:session.export.begin'),
  /** метка среды-цели для архивной пометки «переехала → …» */
  to: z.string().min(1).max(120),
});
export const exportBeginDataSchema = z.object({
  handle: handleSchema,
  /** размер файла, байт; цель сверяет после приёма */
  bytes: int,
  /** sha256 файла; цель сверяет после приёма */
  sha256: sha256Schema,
  /** HEAD папки источника — база патча; null — не git-репозиторий */
  headCommit: z.string().min(1).max(80).nullable(),
  /** патч незакоммиченных правок (git diff HEAD --binary источника); нет — правок нет */
  patch: z.string().min(1).max(TRANSFER_PATCH_MAX_CHARS).optional(),
  /** правки были, но патч тяжелее TRANSFER_PATCH_MAX_CHARS — не поехал */
  patchOmitted: z.boolean().optional(),
  /** новые файлы вне git — патчем не едут (цель предупреждает) */
  untracked: z.array(z.string().min(1).max(1024)).max(5000),
  /** слова источника: имя, claudeSessionId, cwd, модель, режим, аккаунт, проект, усилие… */
  meta: exportMetaSchema,
  /** кусок не больше, байт (TRANSFER_CHUNK_MAX) */
  chunkMax: int,
});
export type ExportBeginData = z.infer<typeof exportBeginDataSchema>;

/** Кусок файла ручки: offset с начала, length по умолчанию и не больше chunkMax. Коды: HANDLE_UNKNOWN, HANDLE_EXPIRED. */
export const cmdSessionExportRead = cmdBase.extend({
  type: z.literal('cmd:session.export.read'),
  handle: handleSchema,
  offset: int,
  length: int.max(TRANSFER_CHUNK_MAX).optional(),
});
export const exportReadDataSchema = z.object({ data: chunkBase64, offset: int, bytes: int, eof: z.boolean() });
export type ExportReadData = z.infer<typeof exportReadDataSchema>;

/** Отпустить ручку (файл удалён); повторно — released: false. */
export const cmdSessionExportRelease = cmdBase.extend({ type: z.literal('cmd:session.export.release'), handle: handleSchema });
export const exportReleaseDataSchema = z.object({ released: z.boolean() });

/** Что заводит цель: поля сеанса — как cmd:session.new, плюс источник. */
const importFields = {
  name: z.string().min(1).max(120),
  /** id сессии Claude Code источника — имя файла транскрипта и ключ resume на цели */
  claudeSessionId: z.string().min(1).max(80),
  /** сколько байт придёт кусками (1..TRANSFER_MAX_BYTES) и sha256 файла — сверка на commit */
  bytes: int.min(1).max(TRANSFER_MAX_BYTES),
  sha256: sha256Schema,
  /** проект на цели — id (хост хранит его в реестре); без cwd хост не знает папку — хаб подставляет путь проекта */
  projectId: z.string().min(1).max(80).optional(),
  /** папка сессии на цели; нет — путь проекта (подставляет хаб) или cwd процесса хоста */
  cwd: cwdField.optional(),
  /** имя проекта на цели (связь по имени, как в бете и старом окне): разрешает хаб в projectId и cwd; хосту имя не нужно */
  project: z.string().min(1).max(200).optional(),
  model: z.string().min(1).max(200).optional(),
  permissionMode: z.string().min(1).max(80).optional(),
  /** аккаунт цели; нет на цели — UNKNOWN_PROFILE */
  profile: z.string().min(1).max(80).optional(),
  effort: EffortLevelSchema.optional(),
  ultracode: z.boolean().optional(),
  /** патч незакоммиченных правок источника; применяется только на ту же базу (baseCommit = HEAD цели) */
  patch: z.string().min(1).max(TRANSFER_PATCH_MAX_CHARS).optional(),
  /** HEAD источника (headCommit экспорта); не совпал с HEAD цели — PATCH_BASE_MISMATCH */
  baseCommit: z.string().min(1).max(80).optional(),
  /** новые файлы источника вне git — справочно (патчем не едут) */
  untracked: z.array(z.string().min(1).max(1024)).max(5000).optional(),
  /** откуда приехала — метка среды-источника (плашка в ленте и сайдбаре) */
  movedFrom: z.string().min(1).max(120),
};

/**
 * Начать импорт: проверки, которым не нужно тело (аккаунт цели, проект, база патча), — здесь; транскрипт
 * принимается кусками в файл ручки. Коды: UNKNOWN_PROJECT, UNKNOWN_PROFILE, PATCH_BASE_MISMATCH, LIMIT.
 */
export const cmdSessionImportBegin = cmdBase.extend({ type: z.literal('cmd:session.import.begin'), ...importFields });
export const importBeginDataSchema = z.object({ handle: handleSchema, chunkMax: int });
export type ImportBeginData = z.infer<typeof importBeginDataSchema>;

/** Кусок транскрипта (base64, ≤ chunkMax байт), строго по порядку. Коды: HANDLE_UNKNOWN, HANDLE_EXPIRED, SIZE_MISMATCH. */
export const cmdSessionImportChunk = cmdBase.extend({ type: z.literal('cmd:session.import.chunk'), handle: handleSchema, data: chunkBase64 });
export const importChunkDataSchema = z.object({ received: int });
export type ImportChunkData = z.infer<typeof importChunkDataSchema>;

/**
 * Принять: размер и sha256 сходятся → патч (если был) на ту же базу → транскрипт в папку Claude Code цели с
 * переписанным cwd → сессия остывшей (dead) с movedFrom; клиентам — session.created. Коды: SIZE_MISMATCH,
 * SHA256_MISMATCH, PATCH_BASE_MISMATCH, PATCH_FAILED, IMPORT_FAILED, HANDLE_UNKNOWN, HANDLE_EXPIRED.
 */
export const cmdSessionImportCommit = cmdBase.extend({ type: z.literal('cmd:session.import.commit'), handle: handleSchema });
export const importCommitDataSchema = z.object({ sessionId: sessionIdSchema, session: sessionSummaryWithQueueSchemaV2 });
export type ImportCommitData = z.infer<typeof importCommitDataSchema>;

// ─── Батч дельт: правило накопления, исполняется этим классом ─────────────

export type DeltaReason = 'window' | 'size' | 'block-end' | 'turn-end' | 'before-event' | 'shutdown';
export interface DeltaBatchOut { sessionId: string; parts: DeltaPart[]; reason: DeltaReason }

/**
 * Копит дельты сессии окном (30–50 мс, по умолчанию 40) или до N КБ и отдаёт одним батчем. Сброс раньше окна:
 * конец блока, конец хода и перед любым неделитовым событием сессии — так батч никогда не встаёт после
 * события, случившегося позже его дельт. Таймер один на сессию; окно отсчитывается от первой дельты.
 */
export class DeltaBatcher {
  private pending = new Map<string, { parts: DeltaPart[]; bytes: number; timer: ReturnType<typeof setTimeout> | null }>();
  private readonly windowMs: number;
  private readonly maxBytes: number;

  constructor(
    private readonly send: (batch: DeltaBatchOut) => void,
    opts: { windowMs?: number; maxBytes?: number } = {},
  ) {
    this.windowMs = Math.min(DELTA_WINDOW_MAX_MS, Math.max(DELTA_WINDOW_MIN_MS, opts.windowMs ?? DELTA_WINDOW_MS));
    this.maxBytes = Math.max(1024, opts.maxBytes ?? DELTA_BATCH_MAX_BYTES);
  }

  /** Дельта в батч; батч достиг потолка по байтам — уходит сразу (reason: size). */
  push(sessionId: string, part: DeltaPart): void {
    let p = this.pending.get(sessionId);
    if (!p) {
      p = { parts: [], bytes: 0, timer: null };
      this.pending.set(sessionId, p);
      p.timer = setTimeout(() => this.flush(sessionId, 'window'), this.windowMs);
    }
    p.parts.push(part);
    p.bytes += encoder.encode(part.delta).length;
    if (p.bytes >= this.maxBytes || p.parts.length >= DELTA_BATCH_MAX_PARTS) this.flush(sessionId, 'size');
  }

  /** Сброс одной сессии: конец блока, конец хода, перед неделитовым событием. */
  flush(sessionId: string, reason: DeltaReason): void {
    const p = this.pending.get(sessionId);
    if (!p) return;
    this.pending.delete(sessionId);
    if (p.timer !== null) clearTimeout(p.timer);
    if (p.parts.length > 0) this.send({ sessionId, parts: p.parts, reason });
  }

  flushAll(reason: DeltaReason): void {
    for (const sid of [...this.pending.keys()]) this.flush(sid, reason);
  }

  /** Сессия ушла (удалена, отписка) — несброшенное выбрасывается. */
  drop(sessionId: string): void {
    const p = this.pending.get(sessionId);
    if (!p) return;
    this.pending.delete(sessionId);
    if (p.timer !== null) clearTimeout(p.timer);
  }

  pendingBytes(sessionId: string): number {
    return this.pending.get(sessionId)?.bytes ?? 0;
  }
}

// ─── Ответы и ошибки ───────────────────────────────────────────────────────

/** Коды ошибок v2 (строка: новые значения — без смены схемы; перечень — для окна и тестов). */
export const ERROR_CODES_V2 = [
  'UNAUTHORIZED',     // внешний клиент без ключа устройства или с плохой подписью → закрытие 4401; команда без нужного права
  'DEVICE_REVOKED',   // устройство отозвано → 4402
  'ORIGIN',           // чужой Origin → 1008 до первой команды
  'PAIR_NOT_FOUND',   // талона спаривания нет: истёк, отменён или уже подтверждён
  'PAIR_TAKEN',       // ссылкой спаривания уже воспользовалось другое устройство
  'PAIR_PENDING',     // подтверждение до того, как устройство прислало ключ
  'FRAME_TOO_LARGE',  // входящий кадр больше MAX_FRAME_BYTES
  'SLOW_CONSUMER',    // клиент не вычитывает → 4403
  'NOT_SUBSCRIBED',   // команда или страница к сессии без подписки, где она нужна
  'CURSOR_INVALID',   // курсор страницы не разбирается или старше журнала
  'SESSION_NOT_FOUND',
  'LIMIT',            // слишком много команд, подписок, страниц
  'UNSUPPORTED',      // сервер не объявил нужную возможность
  'RESYNC_NEEDED',    // догон прерван (event:feed.sync abort) — взять снапшот
  'INTERNAL',
  // проекты (этап 2, Э2-4; коды — как в бете, их же шлёт старый supervisor)
  'UNKNOWN_PROJECT',  // проекта с таким id нет (cmd:project.mkdir/rename/delete, cmd:session.new { projectId })
  'PROJECT_EXISTS',   // проект с таким именем уже есть (cmd:project.create)
  'PROJECT_PATH',     // путь проекта не абсолютный, занят файлом, другой репозиторий, нет прав создать папку
  'STORAGE_PATH',     // путь хранилища проектов не годится (cmd:storage.set)
  'GIT_URL',          // адрес репозитория не похож на адрес или не задан
  'GIT_FAILED',       // git clone не удался или не уложился в 10 минут
  'CWD_NOT_FOUND',    // папки сессии (пути проекта) нет на сервере — сессию не запустить
  // перенос сессий между серверами (этап 2, Э2-6; коды — как в бете, их же шлёт старый supervisor)
  'SESSION_BUSY',     // сессия работает (ход, карточка, вопрос) — экспортировать нельзя, дождитесь конца хода
  'EMPTY_SESSION',    // у сессии ещё нет истории (нет claudeSessionId) — переносить нечего
  'NO_TRANSCRIPT',    // файл транскрипта не читается на источнике
  'UNKNOWN_PROFILE',  // аккаунта цели нет на этом сервере (нет profiles.json — только аккаунт по умолчанию)
  'PATCH_BASE_MISMATCH', // HEAD цели не совпал с baseCommit источника — правки не переносятся
  'PATCH_FAILED',     // git apply --check или apply не прошли на цели
  'IMPORT_FAILED',    // транскрипт не записан или сессия не заведена
  'HANDLE_UNKNOWN',   // ручки переноса нет (чужая, уже release/commit, другой хост)
  'HANDLE_EXPIRED',   // ручка жила дольше TRANSFER_TTL_MS — начать заново
  'SIZE_MISMATCH',    // принято байт не столько, сколько заявлено в begin
  'SHA256_MISMATCH',  // контрольная сумма файла не совпала — передача повреждена, начать заново
  // харнесы codex / ACP (этап 3, Э3-6)
  'UNKNOWN_HARNESS',  // харнеса с таким id сервер не знает (cmd:session.new { harness })
  'HARNESS_UNAVAILABLE', // харнес известен, но не установлен на этом сервере (нет бинарника codex / агента ACP)
  // аккаунты из окна (этап 3.5, ЭП-3; коды — как в бете, их же шлёт старый supervisor)
  'PROFILE_EXISTS',     // имя аккаунта занято (cmd:profile.add, login.start нового аккаунта)
  'PROFILE_IN_USE',     // у аккаунта ещё есть сессии (архив в том числе) — удалить нельзя
  'PROFILE_BASE',       // аккаунт самой службы не удаляется
  'PROFILE_ADD_FAILED', // аккаунт не записан (реестр не той формы, папка не создана)
  'PROFILE_UPDATE_FAILED', // правка профиля не записана
  'PROFILE_REMOVE_FAILED', // аккаунт не удалён
  'MODELS_FAILED',      // список моделей не получен (провайдер и Claude Code отказали)
  'LOGIN_FAILED',       // вход в подписку не начался или не удался
  'LOGIN_NOT_NEEDED',   // аккаунт работает по ключу — входить не нужно
  'NO_KEY',             // ключа нет: проверить нечего
  'NO_URL',             // для «Свой адрес» нужен адрес API
  'NO_TOKEN',           // токен подписки ещё не выпущен или уже забран
] as const;
export type ErrorCodeV2 = typeof ERROR_CODES_V2[number];

export const ackFrameSchemaV2 = frameBase.extend({ id: z.string().min(1), ok: z.literal(true), data: z.unknown().optional() });
export const errFrameSchemaV2 = frameBase.extend({
  id: z.string().min(1),
  ok: z.literal(false),
  code: z.string().min(1).max(80),
  message: z.string().max(2000),
  /** подробности: какое ограничение, какой максимум */
  data: z.unknown().optional(),
});
export type ErrFrameV2 = z.infer<typeof errFrameSchemaV2>;
export const ReplyV2Schema = z.discriminatedUnion('ok', [ackFrameSchemaV2, errFrameSchemaV2]);
export type ReplyV2 = z.infer<typeof ReplyV2Schema>;

// ─── Объединение и парсер ──────────────────────────────────────────────────

export const CmdV2Schema = z.discriminatedUnion('type', [
  cmdHelloSchema,
  cmdSessionSubscribe, cmdSessionUnsubscribe, cmdSnapshotGet, cmdFeedPage, cmdFeedItem, cmdProfileList, cmdSearchQuery,
  cmdDeviceList, cmdDeviceRevoke, cmdDevicePairStart, cmdDevicePairJoin, cmdDevicePairConfirm, cmdDevicePairCancel,
  cmdSessionExportBegin, cmdSessionExportRead, cmdSessionExportRelease, cmdSessionImportBegin, cmdSessionImportChunk, cmdSessionImportCommit,
]);
export type CmdV2 = z.infer<typeof CmdV2Schema>;

export const EventV2Schema = z.discriminatedUnion('type', [
  eventAuthChallenge, eventSessionUpdated, eventSessionDeleted, eventProjects,
  eventFeedItem, eventFeedDelta, eventFeedSync, eventDevicePair,
  // общий с уровнем 1, но разбирается здесь: с добавками харнесов
  eventPermissionRequestV2,
]);
export type EventV2 = z.infer<typeof EventV2Schema>;

/** Общие с уровнем 1 кадры в форме v2 (очередь, создание сессии): парсер уровня 2 отдаёт их до запасного. */
export type SharedEventV2 = z.infer<typeof eventSessionQueueV2> | z.infer<typeof eventSessionCreatedV2>;
export type FrameV2 = CmdV2 | EventV2 | ReplyV2 | SharedEventV2 | EventHelloV2;

/** Общие с уровнем 1 кадры в форме v2: парсер уровня 2 пробует их до запасного (v1). */
const SHARED_V2_SCHEMAS: Record<string, z.ZodTypeAny> = {
  'cmd:hello': cmdHelloSchema,
  'event:hello': eventHelloV2,
  'event:permission.request': eventPermissionRequestV2,
  'event:session.queue': eventSessionQueueV2,
  'event:session.created': eventSessionCreatedV2,
} as const;
const SHARED_V2_TYPES: readonly string[] = Object.keys(SHARED_V2_SCHEMAS);

/** Кадры, которые знает только уровень 2 (уровень 1 их игнорирует как незнакомые). */
export const V2_CMD_TYPES: readonly string[] = [
  'cmd:session.subscribe', 'cmd:session.unsubscribe', 'cmd:snapshot.get', 'cmd:feed.page', 'cmd:feed.item',
  'cmd:profile.list', 'cmd:search.query',
  'cmd:device.list', 'cmd:device.revoke', 'cmd:device.pair.start', 'cmd:device.pair.join', 'cmd:device.pair.confirm', 'cmd:device.pair.cancel',
  'cmd:session.export.begin', 'cmd:session.export.read', 'cmd:session.export.release', 'cmd:session.import.begin', 'cmd:session.import.chunk', 'cmd:session.import.commit',
] as const;
export const V2_EVENT_TYPES: readonly string[] = [
  'event:auth.challenge', 'event:session.updated', 'event:session.deleted', 'event:projects',
  'event:feed.item', 'event:feed.delta', 'event:feed.sync', 'event:device.pair',
] as const;

export type ParseResultV2<F = FrameV2> =
  | { ok: true; frame: F }
  | { ok: true; unknownType: string; raw: unknown }
  | { ok: false; code: 'VERSION' | 'SCHEMA'; error: string };

/**
 * Парсер уровня 2: проверяет кадры v2, рукопожатие (cmd:hello с proto/auth, ack/err) и общие кадры в форме v2
 * (карточка, очередь, создание сессии), остальное отдаёт запасному парсеру — им становится parseFrame из
 * frames.js (кадры v1: сессии, панели, профили). Без запасного кадр v1 возвращается как unknownType.
 * Порядок важен: hello разбирается здесь, иначе v1-схема вырежет proto.
 */
export function parseFrameV2<F>(
  raw: unknown,
  fallback?: (raw: unknown) => ParseResultV2<F>,
): ParseResultV2<F | FrameV2> {
  if (typeof raw !== 'object' || raw === null) return { ok: false, code: 'SCHEMA', error: 'кадр не объект' };
  const r = raw as Record<string, unknown>;
  if (r['v'] !== ENVELOPE_VERSION) return { ok: false, code: 'VERSION', error: `неизвестная версия протокола: ${String(r['v'])}` };
  const t = typeof r['type'] === 'string' ? r['type'] : null;
  const isReply = r['ok'] !== undefined;
  if (!t && !isReply) return { ok: false, code: 'SCHEMA', error: 'кадр без type' };
  if (isReply) {
    const parsed = ReplyV2Schema.safeParse(raw);
    return parsed.success ? { ok: true, frame: parsed.data } : { ok: false, code: 'SCHEMA', error: parsed.error.message };
  }
  // общие кадры — сначала формой v2: hello — иначе v1-схема вырежет proto; карточка — options/kind и превью ввода;
  // очередь и создание сессии — картинки числом. Не прошла форма v2 — запасной: у старого сервера та же форма
  // уровня 1 (карточка с вводом больше превью, очередь с base64), новый клиент на пути уровня 1 обязан её принять
  if (SHARED_V2_TYPES.includes(t!)) {
    const parsed = SHARED_V2_SCHEMAS[t!]!.safeParse(raw);
    if (parsed.success) return { ok: true, frame: parsed.data };
    if (fallback) return fallback(raw);
    return { ok: false, code: 'SCHEMA', error: parsed.error.message };
  }
  if (t !== null && (V2_CMD_TYPES.includes(t) || V2_EVENT_TYPES.includes(t))) {
    const parsed = (V2_CMD_TYPES.includes(t) ? CmdV2Schema : EventV2Schema).safeParse(raw);
    return parsed.success ? { ok: true, frame: parsed.data } : { ok: false, code: 'SCHEMA', error: parsed.error.message };
  }
  if (fallback) return fallback(raw);
  return { ok: true, unknownType: t ?? '', raw };
}

