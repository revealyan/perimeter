// Панели хоста движков (этап 3, Э3-1: файлы, git, порты, нагрузка машины; Э3-2: терминал). Копия каркаса беты
// (supervisor/src/panels/index.ts) без браузера (Э3-3): панели — операции на машине с папкой сессии, значит их исполняет
// хост; хаб лишь передаёт кадры (dispatch) и объявляет возможность `panels` из host.attach.features.
// Корень путей — cwd сессии из шапки кадра; ошибки — PanelError с кодом протокола (драйвер превращает её в отказ).
// Терминал — панель с потоком: подписчик каждого терминала — соединение клиента хаба (id из hub.command.client), по
// одному sink на клиента; кадры event:term.output/exit уходят хабу записью host.panel (EngineHost.panel), клиент ушёл
// (hub.detach) — отписывается (terminals.unsubscribe), терминалы живут дальше.

import { statfsSync } from 'node:fs';
import { cpus, freemem, loadavg, totalmem, uptime } from 'node:os';
import type { Cmd } from '@perimeter/protocol';
import { PanelError } from './errors.js';
import { listDir, readFileIn } from './fs.js';
import { gitStatus } from './git.js';
import { listPorts, type ListenPort } from './ports.js';
import { TerminalManager, type TermSubscriber } from './terminal.js';

export { PanelError } from './errors.js';
export * from './paths.js';
export * from './fs.js';
export * from './git.js';
export * from './ports.js';
export * from './textEncoding.js';
export * from './terminal.js';

/** Команды, которые обслуживает панельный модуль хоста (браузер — Э3-3). */
export const PANEL_CMD_TYPES = ['cmd:fs.list', 'cmd:fs.read', 'cmd:git.status', 'cmd:net.ports', 'cmd:term.open', 'cmd:term.attach', 'cmd:term.list', 'cmd:term.input', 'cmd:term.resize', 'cmd:term.close'] as const;
export type PanelCmd = Extract<Cmd, { type: (typeof PANEL_CMD_TYPES)[number] }>;
export type TermCmd = Extract<PanelCmd, { type: `cmd:term.${string}` }>;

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
   * Куда уходят кадры потока терминала подписчику: EngineHost.panel (host.panel → хаб → соединение клиента).
   * Нет — кадры пропадают (сервис в отрыве от хоста: тесты терминала без сокетов).
   */
  send?: (client: string, raw: string, kind: 'output' | 'exit') => void;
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

/** Подписчик терминалов для клиента: sink на соединение; клиент ушёл (detach) — закрыт, кадры в него не идут. */
export class ClientSink implements TermSubscriber {
  closed = false;
  constructor(readonly client: string, private readonly sendTo: PanelServiceOptions['send']) {}
  /** Готовый JSON-кадр терминала (terminal.ts) — хабу записью host.panel. */
  send(raw: string, kind: 'output' | 'exit'): void {
    if (this.closed) return;
    this.sendTo?.(this.client, raw, kind);
  }
}

export class PanelService {
  readonly terminals: TerminalManager;
  private readonly sessionCwd: PanelServiceOptions['sessionCwd'];
  private readonly ports: () => Promise<ListenPort[]>;
  private readonly freeDisk: (root: string) => number | undefined;
  private readonly machine: () => Omit<SysStats, 'diskFree'>;
  private send: PanelServiceOptions['send'];
  /** по клиенту — его sink (подписчик всех его терминалов); у ушедшего запись убирается, sink остаётся закрытым в терминале до отписки */
  private readonly sinks = new Map<string, ClientSink>();

  constructor(opts: PanelServiceOptions) {
    this.sessionCwd = opts.sessionCwd;
    this.terminals = opts.terminals ?? new TerminalManager();
    this.ports = opts.ports ?? (() => listPorts());
    this.freeDisk = opts.freeDisk ?? freeDiskBytes;
    this.machine = opts.machine ?? machineStats;
    this.send = opts.send;
  }

  /** Куда уходят кадры потока терминала подписчику: драйвер подключает сюда EngineHost.panel (host.panel → хаб). */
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
   * Кадр — уже разобран схемой (fs.list: path по умолчанию '', fs.read: path непустой). Команды терминала требуют
   * клиента (subscriber) — без него BAD_REQUEST: хаб всегда присылает id соединения (hub.command.client).
   */
  async handle(f: PanelCmd, subscriber?: TermSubscriber): Promise<unknown> {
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
    }
  }

  /** Sink клиента (соединения хаба): один на клиента — все его терминала подписывают его. */
  sinkOf(client: string): ClientSink {
    let s = this.sinks.get(client);
    if (!s) { s = new ClientSink(client, this.send); this.sinks.set(client, s); }
    return s;
  }

  /** Клиент ушёл (hub.detach): закрыть его sink и отписать от всех терминалов — они живут дальше. */
  detach(client: string): void {
    const s = this.sinks.get(client);
    if (!s) return;
    this.sinks.delete(client);
    s.closed = true;
    this.terminals.unsubscribe(s);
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

  /** Остановка хоста: терминалы гасятся (деревья процессов), ждём выхода не дольше 3 с. */
  async stop(): Promise<void> {
    this.sinks.clear();
    await this.terminals.stopAll();
  }
}
