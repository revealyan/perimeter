// Панели хоста движков (этап 3, Э3-1: файлы, git, порты, нагрузка машины; Э3-2: терминал; Э3-3: удалённый браузер).
// Копия каркаса беты (supervisor/src/panels/index.ts): панели — операции на машине с папкой сессии, значит их исполняет
// хост; хаб лишь передаёт кадры (dispatch) и объявляет возможность `panels`/`rb` из host.attach.features.
// Корень путей — cwd сессии из шапки кадра; ошибки — PanelError с кодом протокола (драйвер превращает её в отказ).
// Терминал и браузер — панели с потоком: подписчик каждого — соединение клиента хаба (id из hub.command.client), по
// одному sink на клиента; кадры event:term.output/exit и event:rb.frame/state/exit уходят хабу записью host.panel
// (EngineHost.panel), клиент ушёл (hub.detach) — отписывается (unsubscribe), терминалы и браузеры живут дальше.

import { statfsSync } from 'node:fs';
import { cpus, freemem, loadavg, totalmem, uptime } from 'node:os';
import type { Cmd } from '@perimeter/protocol';
import { PanelError } from './errors.js';
import { listDir, readFileIn } from './fs.js';
import { gitStatus } from './git.js';
import { listPorts, type ListenPort } from './ports.js';
import { RemoteBrowserManager, type RbSubscriber } from './rbrowser.js';
import { TerminalManager, type TermSubscriber } from './terminal.js';

export { PanelError } from './errors.js';
export * from './paths.js';
export * from './fs.js';
export * from './git.js';
export * from './ports.js';
export * from './textEncoding.js';
export * from './terminal.js';
export * from './rbrowser.js';

/** Команды, которые обслуживает панельный модуль хоста. */
export const PANEL_CMD_TYPES = ['cmd:fs.list', 'cmd:fs.read', 'cmd:git.status', 'cmd:net.ports', 'cmd:term.open', 'cmd:term.attach', 'cmd:term.list', 'cmd:term.input', 'cmd:term.resize', 'cmd:term.close',
  'cmd:rb.open', 'cmd:rb.list', 'cmd:rb.attach', 'cmd:rb.ack', 'cmd:rb.navigate', 'cmd:rb.input', 'cmd:rb.resize', 'cmd:rb.close'] as const;
export type PanelCmd = Extract<Cmd, { type: (typeof PANEL_CMD_TYPES)[number] }>;
export type TermCmd = Extract<PanelCmd, { type: `cmd:term.${string}` }>;
export type RbCmd = Extract<PanelCmd, { type: `cmd:rb.${string}` }>;

export function isPanelCmd(f: Cmd): f is PanelCmd {
  return (PANEL_CMD_TYPES as readonly string[]).includes(f.type);
}

/** Нагрузка машины — форма ответа беты (supervisor/src/wss.ts cmd:sys.stats): окно читает те же поля. */
export interface SysStats {
  /** средняя загрузка за минуту (null — ОС не отдала) */
  load1: number | null;
  cores: number;
  memTotal: number;
  memFree: number;
  uptimeSec: number;
  /** свободно на диске, где лежит diskRoot (нет — statfs не удался: папки нет, не та платформа) */
  diskFree?: number;
}

export interface PanelServiceOptions {
  /** cwd сессии; undefined у сессии без cwd; null — сессии нет */
  sessionCwd: (sessionId: string) => string | undefined | null;
  /** источник портов (подменяется в тестах) */
  ports?: () => Promise<ListenPort[]>;
  /** свободное место на диске по пути (по умолчанию statfs; тесты подставляют) */
  freeDisk?: (root: string) => number | undefined;
  /** показатели машины (по умолчанию node:os; тесты подставляют) */
  machine?: () => Omit<SysStats, 'diskFree'>;
  /** терминалы (по умолчанию — свой TerminalManager; тесты дают с pipe-режимом и коротким простоем) */
  terminals?: TerminalManager;
  /**
   * Удалённый браузер (Э3-3): нет — браузера на этом хосте нет, все cmd:rb.* → RB_UNAVAILABLE, возможность `rb` не
   * объявляется. host-main даёт менеджер с профилем PERIMETER_RB_PROFILE (иначе <данные>/rb-profile), тесты — с
   * настоящим Chromium или фейковым CDP.
   */
  rbrowser?: RemoteBrowserManager;
  /**
   * Куда уходят кадры потока терминала и браузера подписчику: EngineHost.panel (host.panel → хаб → соединение клиента).
   * Нет — кадры пропадают (сервис в отрыве от хоста: тесты терминала без сокетов). reliable — кадр браузера по
   * подтверждению (подписка с ackFrames): медленному клиенту хаб его не пропускает, как в бете.
   */
  send?: (client: string, raw: string, kind: 'output' | 'exit' | 'frame' | 'state', reliable?: boolean) => void;
}

/** Показатели машины: процессор, память, время в работе (node:os) — как cmd:sys.stats беты. */
export function machineStats(): Omit<SysStats, 'diskFree'> {
  return { load1: loadavg()[0] ?? null, cores: cpus().length, memTotal: totalmem(), memFree: freemem(), uptimeSec: Math.floor(uptime()) };
}

/** Свободное место на диске, где лежит root (как storage.ts беты: bavail × bsize; нет — undefined). */
export function freeDiskBytes(root: string): number | undefined {
  try {
    const s = statfsSync(root);
    const n = Number(s.bavail) * Number(s.bsize);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Подписчик терминалов и удалённого браузера для клиента: sink на соединение; клиент ушёл (detach) — закрыт, кадры в
 * него не идут. Один sink на клиента — все его терминалы и браузеры подписывают его.
 */
export class ClientSink implements TermSubscriber, RbSubscriber {
  closed = false;
  constructor(readonly client: string, private readonly sendTo: PanelServiceOptions['send']) {}
  /** Готовый JSON-кадр терминала (terminal.ts) — хабу записью host.panel. */
  send(raw: string, kind: 'output' | 'exit' | 'frame' | 'state', reliable?: boolean): void {
    if (this.closed) return;
    this.sendTo?.(this.client, raw, kind, reliable);
  }
}

export class PanelService {
  readonly terminals: TerminalManager;
  /** удалённый браузер (Э3-3); undefined — на хосте его нет */
  readonly rbrowser: RemoteBrowserManager | undefined;
  private readonly sessionCwd: PanelServiceOptions['sessionCwd'];
  private readonly ports: () => Promise<ListenPort[]>;
  private readonly freeDisk: (root: string) => number | undefined;
  private readonly machine: () => Omit<SysStats, 'diskFree'>;
  private send: PanelServiceOptions['send'];
  /** по клиенту — его sink (подписчик всех его терминалов и браузеров); у ушедшего запись убирается, sink остаётся закрытым до отписки */
  private readonly sinks = new Map<string, ClientSink>();

  constructor(opts: PanelServiceOptions) {
    this.sessionCwd = opts.sessionCwd;
    this.terminals = opts.terminals ?? new TerminalManager();
    this.rbrowser = opts.rbrowser;
    this.ports = opts.ports ?? (() => listPorts());
    this.freeDisk = opts.freeDisk ?? freeDiskBytes;
    this.machine = opts.machine ?? machineStats;
    this.send = opts.send;
  }

  /** Куда уходят кадры потока терминала и браузера подписчику: драйвер подключает сюда EngineHost.panel (host.panel → хаб). */
  route(send: NonNullable<PanelServiceOptions['send']>): void { this.send = send; }

  /** Корень панели: cwd сессии из шапки кадра. */
  rootOf(sessionId: string | undefined): string {
    const sid = sessionId ?? '';
    const cwd = this.sessionCwd(sid);
    if (cwd === null) throw new PanelError('SESSION_NOT_FOUND', `нет сессии ${sid}`);
    if (cwd === undefined || cwd === '') throw new PanelError('NO_CWD', 'у сессии нет папки (cwd)');
    return cwd;
  }

  /**
   * Выполнить команду панели → данные ack. Ошибки — PanelError (код протокола) или исключение (INTERNAL).
   * Кадр — уже разобран схемой (fs.list: path по умолчанию '', fs.read: path непустой). Команды терминала и браузера
   * требуют клиента (subscriber) — без него BAD_REQUEST: хаб всегда присылает id соединения (hub.command.client).
   */
  async handle(f: PanelCmd, subscriber?: ClientSink): Promise<unknown> {
    switch (f.type) {
      case 'cmd:fs.list':
        return listDir(this.rootOf(f.sessionId), f.path);
      case 'cmd:fs.read':
        return readFileIn(this.rootOf(f.sessionId), f.path, f.maxBytes);
      case 'cmd:git.status':
        return gitStatus(this.rootOf(f.sessionId));
      case 'cmd:net.ports':
        // порты — свойство машины, а не сессии: шапка не обязательна
        return { ports: await this.ports() };
      case 'cmd:term.open': {
        if (!subscriber) throw new PanelError('BAD_REQUEST', 'терминал открывает клиент: нет подписчика');
        const root = this.rootOf(f.sessionId);
        return this.terminals.open({
          sessionId: f.sessionId!, root, cols: f.cols, rows: f.rows, subscriber,
          ...(f.cwd !== undefined ? { cwd: f.cwd } : {}),
        });
      }
      case 'cmd:term.attach':
        if (!subscriber) throw new PanelError('BAD_REQUEST', 'терминал подключает клиент: нет подписчика');
        return this.terminals.attach(f.termId, subscriber, f.sessionId);
      case 'cmd:term.list':
        this.rootOrMissing(f.sessionId);
        return { terms: this.terminals.list(f.sessionId ?? '') };
      case 'cmd:term.input':
        this.terminals.input(f.termId, f.data, f.sessionId);
        return undefined;
      case 'cmd:term.resize':
        this.terminals.resize(f.termId, f.cols, f.rows, f.sessionId);
        return undefined;
      case 'cmd:term.close':
        this.terminals.close(f.termId, f.sessionId);
        return undefined;
      // ─── удалённый браузер (Э3-3): свойство машины, сессия не нужна; подписчик — соединение клиента ───
      case 'cmd:rb.open': {
        if (!subscriber) throw new PanelError('BAD_REQUEST', 'браузер открывает клиент: нет подписчика');
        return this.rb().open({
          width: f.width, height: f.height, subscriber,
          ...(f.ackFrames ? { ackFrames: true } : {}),
          ...(f.url !== undefined ? { url: f.url } : {}),
          ...(f.quality !== undefined ? { quality: f.quality } : {}),
        });
      }
      case 'cmd:rb.list': return { browsers: this.rb().list() };
      case 'cmd:rb.attach':
        if (!subscriber) throw new PanelError('BAD_REQUEST', 'браузер подключает клиент: нет подписчика');
        return this.rb().attach(f.rbId, subscriber, f.ackFrames === true);
      case 'cmd:rb.ack':
        // кадр показан — отпускает следующий (подписка с ackFrames); ответ хабу — пустой (в бете ответа не было)
        if (subscriber) this.rb().frameAck(f.rbId, subscriber);
        return undefined;
      case 'cmd:rb.navigate':
        await this.rb().navigate(f.rbId, { ...(f.url !== undefined ? { url: f.url } : {}), ...(f.action !== undefined ? { action: f.action } : {}) });
        return undefined;
      case 'cmd:rb.input':
        await this.rb().input(f.rbId, f.input);
        return undefined;
      case 'cmd:rb.resize':
        await this.rb().resize(f.rbId, f.width, f.height);
        return undefined;
      case 'cmd:rb.close':
        await this.rb().close(f.rbId);
        return undefined;
    }
  }

  /** Менеджер браузера; на хосте без браузера (не найден Chromium, не настроен) — RB_UNAVAILABLE, как в бете при незапуске. */
  private rb(): RemoteBrowserManager {
    if (!this.rbrowser) throw new PanelError('RB_UNAVAILABLE', 'удалённый браузер на этом хосте не настроен: нет Chromium (поставьте chromium и xvfb или укажите PERIMETER_CHROMIUM)');
    return this.rbrowser;
  }

  /** Sink клиента (соединения хаба): один на клиента — все его терминала подписывают его. */
  sinkOf(client: string): ClientSink {
    let s = this.sinks.get(client);
    if (!s) { s = new ClientSink(client, this.send); this.sinks.set(client, s); }
    return s;
  }

  /** Клиент ушёл (hub.detach): закрыть его sink и отписать от всех терминалов и браузеров — они живут дальше. */
  detach(client: string): void {
    const s = this.sinks.get(client);
    if (!s) return;
    this.sinks.delete(client);
    s.closed = true;
    this.terminals.unsubscribe(s);
    this.rbrowser?.unsubscribe(s);
  }

  /** Другое воплощение хаба: прежних клиентов нет — отписать всех. */
  detachAll(): void {
    for (const client of [...this.sinks.keys()]) this.detach(client);
  }

  /** Нагрузка машины; диск — там, где лежит diskRoot (cwd сессии, корень хранилища или рабочая папка хоста). */
  stats(diskRoot?: string): SysStats {
    const diskFree = diskRoot !== undefined ? this.freeDisk(diskRoot) : undefined;
    return { ...this.machine(), ...(diskFree !== undefined ? { diskFree } : {}) };
  }

  /** Для list: сессия обязана существовать, а cwd не нужен (терминалов без cwd не бывает — будет пусто). */
  private rootOrMissing(sessionId: string | undefined): void {
    if (this.sessionCwd(sessionId ?? '') === null) throw new PanelError('SESSION_NOT_FOUND', `нет сессии ${sessionId ?? ''}`);
  }

  /** Остановка хоста: терминалы гасятся (деревья процессов, ждём выхода не дольше 3 с), браузеры — все (ждём выхода процесса ≤ 3 с). */
  async stop(): Promise<void> {
    this.sinks.clear();
    await this.terminals.stopAll();
    await this.rbrowser?.stopAll();
  }
}
