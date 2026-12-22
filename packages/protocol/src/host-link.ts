// Внутренний канал «хост движков ↔ хаб» (срез 1, шаг 3): не клиентский протокол, в спецификации его нет.
//
// Хост держит движки и счётчик источника — номер n по каждой сессии, по порядку; каждая запись потока (кадр
// движка, печать, реплика человека, сводка) уходит хабу с этим номером. Хаб — арбитр seq и писатель журнала
// (§7.2, §14.2 вопрос 5): применяет записи по порядку, номер источника кладёт в журнал (`x`) и подтверждает
// по n. Хаба нет — записи ждут в буфере хоста; хаб вернулся (пусть другой воплощение) — хост шлёт после
// курсора из журнала, ничего не теряя и не удваивая. Не влезло в буфер — запись gap: у сессии hole.
// Удаление сессии — запись x, последняя (срез 1, шаг 4). Хост — ещё и менеджер сессий: команда клиента
// (реплика, карточка, стоп, создание) идёт хабом к хосту — hub.command.
//
// Панели с потоком (этап 3, Э3-2: терминал; Э3-3: удалённый браузер) — вне потока сессий и журнала (protocol-v2.md §1.1):
// команда панели уходит хосту с подписчиком — hub.command {id, frame, client}, где client — id соединения клиента
// хаба; хост шлёт кадры события (v1, seq 0, адресация по termId/rbId) записью host.panel {client, frame}, хаб
// маршрутизирует её соединению client, пока оно живо; клиент ушёл — hub.detach {client}, хост отписывает его
// от всех потоков панелей. Сменилось воплощение хаба (hub.hello {hubId}) — прежних клиентов нет, хост отписывает всех.
// Кадр браузера по подтверждению (host.panel.reliable) медленному клиенту хаб не пропускает — его ждут.
//
// Транспорт: WebSocket на 127.0.0.1, хост — сервер, хаб — клиент (переподключается сам). Пароль общий.
import { z } from 'zod';
import { eventMcp, eventProfileLogin, eventProfiles, eventRbExit, eventRbFrame, eventRbState, eventTermExit, eventTermOutput, eventUsage, poolStatsSchema, serverSettingsSchema } from './frames.js';
import { sessionSummaryWithQueueSchemaV2 } from './frames.v2.js';

const base = z.object({ v: z.literal(1), ts: z.number().int().nonnegative() });
const sid = z.string().min(1).max(80);
const n = z.number().int().positive();
const id = z.string().min(1).max(80);

/** Запись потока сессии. n — номер источника: растёт по сессии, в журнале — `x`. */
export const hostRecordSchema = z.discriminatedUnion('k', [
  /** кадр события от движка (без конверта: seq, ts, sessionId навешивает хаб) */
  z.object({ n, k: z.literal('e'), draft: z.record(z.unknown()) }),
  /** печать: дельта текста, размышления или ввода вызова */
  z.object({ n, k: z.literal('d'), kind: z.enum(['text', 'thinking', 'input_json']), text: z.string(), tool: z.string().min(1).max(200).optional() }),
  /** реплика человека: элемент user и запись журнала с одним id */
  z.object({ n, k: z.literal('u'), text: z.string(), images: n.optional(), clientTag: z.string().min(1).max(80).optional(), internal: z.boolean().optional() }),
  /** реплика взята агентом или снята из очереди; ref — номер записи u */
  z.object({ n, k: z.literal('q'), ref: n, status: z.enum(['sent', 'dropped']) }),
  /** сводка сессии (реестр): состояние, имя, модель, очередь */
  z.object({ n, k: z.literal('m'), session: sessionSummaryWithQueueSchemaV2 }),
  /** буфер хоста переполнился: события до этой записи потеряны — у сессии hole */
  z.object({ n, k: z.literal('gap') }),
  /** сессия удалена — запись последняя: хаб снимает её с реестра и убирает поток с журналом (срез 1, шаг 4) */
  z.object({ n, k: z.literal('x') }),
]);
export type HostRecord = z.infer<typeof hostRecordSchema>;

/**
 * Кадр панели вне потока сессий (protocol-v2.md §1.1, §4.2): события v1 терминала и удалённого браузера —
 * `seq: 0` (здесь — строго 0: кадр с номером в канал панелей не входит), без sessionId, адресация по termId/rbId.
 * Таким кадром хост шлёт подписчику вывод терминала (host.panel).
 */
const panelSeq = { seq: z.literal(0) };
export const hostPanelEventSchema = z.union([
  eventTermOutput.extend(panelSeq), eventTermExit.extend(panelSeq), eventRbFrame.extend(panelSeq), eventRbState.extend(panelSeq), eventRbExit.extend(panelSeq),
]);
export type HostPanelEvent = z.infer<typeof hostPanelEventSchema>;

/**
 * Кадр аккаунтов всем клиентам (этап 3.5, ЭП-3): профили изменились (event:profiles), лимиты аккаунта (event:usage),
 * ход входа в подписку (event:profile.login) — формы v1 с `seq: 0`, вне потока сессий и журнала; хаб рассылает
 * кадр всем прошедшим рукопожатие на обоих уровнях (старое окно читает их как в бете, пульт уровня 2 — запасным
 * парсером v1). Таким кадром хост шлёт host.broadcast. ЭП-5: event:mcp — MCP-серверы изменились (клиент перечитывает).
 */
const broadcastSeq = { seq: z.literal(0) };
export const hostBroadcastEventSchema = z.union([eventProfiles.extend(broadcastSeq), eventUsage.extend(broadcastSeq), eventProfileLogin.extend(broadcastSeq), eventMcp.extend(broadcastSeq)]);
export type HostBroadcastEvent = z.infer<typeof hostBroadcastEventSchema>;

export const hostLinkFrameSchema = z.discriminatedUnion('type', [
  /** hubId — воплощение хаба (свежее при каждом старте процесса): сменилось — прежних клиентов нет, хост отписывает всех подписчиков панелей */
  base.extend({ type: z.literal('hub.hello'), token: z.string().min(1).max(400), version: z.string().max(80), hubId: z.string().min(1).max(40).optional() }),
  /** хаб знает журнал: по каждой сессии — последний номер источника, который в нём есть (для этого воплощения хоста) */
  base.extend({ type: z.literal('hub.resume'), cursors: z.record(sid, n) }),
  /** client — соединение клиента хаба, от которого пришла команда: подписчик потока панели (cmd:term.*), остальным командам не нужен */
  base.extend({ type: z.literal('hub.command'), id, frame: z.record(z.unknown()), client: id.optional() }),
  /** соединение клиента хаба ушло: хост отписывает его от всех потоков панелей (терминалы живут дальше) */
  base.extend({ type: z.literal('hub.detach'), client: id }),
  /** записи по n включительно применены и в журнале */
  base.extend({ type: z.literal('hub.ack'), sessionId: sid, n }),
  base.extend({
    type: z.literal('host.attach'),
    hostId: z.string().min(1).max(40),
    version: z.string().max(80),
    /** что умеет хост (возможности уровня 2: session.transfer…) — хаб прибавляет их к своим в ack на hello */
    features: z.array(z.string().min(1).max(40)).max(50).optional(),
    /** пул тёплых процессов (ЭП-6) на момент представления: хаб отдаёт его в hello; изменилось — host.pool */
    pool: poolStatsSchema.optional(),
    /** настройки сервера «сколько живут сессии» (22.12) на момент представления: хаб отдаёт их в hello уровня 1 и ack уровня 2; изменились — host.settings */
    settings: serverSettingsSchema.optional(),
    /** живые сессии хоста: сводка и первый номер, ещё ждущий в буфере */
    sessions: z.array(z.object({ session: sessionSummaryWithQueueSchemaV2, buffered: n.optional() })),
  }),
  /** пул тёплых процессов изменился (ЭП-6): тёплый готов / забран / пересоздан — хаб показывает свежее в hello уровня 1 и ack уровня 2 */
  base.extend({ type: z.literal('host.pool'), pool: poolStatsSchema }),
  /** настройки сервера изменились (22.12, cmd:server.settings.set на хосте): хаб показывает свежие в hello уровня 1 и ack уровня 2 */
  base.extend({ type: z.literal('host.settings'), settings: serverSettingsSchema }),
  /** записи сессии по порядку; live — буфер исчерпан, дальше пойдёт сразу */
  base.extend({ type: z.literal('host.batch'), sessionId: sid, live: z.boolean(), items: z.array(hostRecordSchema).max(2000) }),
  base.extend({ type: z.literal('host.reply'), id, ok: z.boolean(), data: z.unknown().optional(), code: z.string().max(80).optional(), message: z.string().max(2000).optional() }),
  /** кадр панели подписчику: вне потока сессий и журнала, seq 0 внутри frame; хаб маршрутизирует соединению client, пока оно живо */
  /**
   * кадр панели подписчику: вне потока сессий и журнала, seq 0 внутри frame; хаб маршрутизирует соединению client,
   * пока оно живо. reliable (Э3-3): кадр браузера по подтверждению (подписка с ackFrames) — медленному клиенту хаб
   * его не пропускает, как в бете (в пути не больше одного кадра, клиент ждёт именно его)
   */
  base.extend({ type: z.literal('host.panel'), client: id, frame: hostPanelEventSchema, reliable: z.boolean().optional() }),
  /** кадр аккаунтов всем клиентам (ЭП-3): event:profiles / event:usage / event:profile.login; MCP изменились (ЭП-5): event:mcp — v1, seq 0 внутри frame */
  base.extend({ type: z.literal('host.broadcast'), frame: hostBroadcastEventSchema }),
]);
export type HostLinkFrame = z.infer<typeof hostLinkFrameSchema>;

export const HOST_LINK_ERRORS = {
  /** хоста нет — команда движку не исполнит никто */
  HOST_UNAVAILABLE: 'HOST_UNAVAILABLE',
  /** хост взял команду и не ответил вовремя */
  HOST_TIMEOUT: 'HOST_TIMEOUT',
} as const;

/** Сколько записей одним кадром: столько же вмещает буферный кадр host.batch. */
export const HOST_BATCH_MAX = 2000;
