// Панели хоста движков (этап 3, Э3-1): файлы, git, порты, нагрузка машины. Копия каркаса беты (supervisor/src/panels/
// index.ts) без терминала и браузера (Э3-2, Э3-3): панели — операции на машине с папкой сессии, значит их исполняет хост;
// хаб лишь передаёт кадры (dispatch) и объявляет возможность `panels` из host.attach.features.
// Корень путей — cwd сессии из шапки кадра; ошибки — PanelError с кодом протокола (драйвер превращает её в отказ).

import { statfsSync } from 'node:fs';
import { cpus, freemem, loadavg, totalmem, uptime } from 'node:os';
import type { Cmd } from '@perimeter/protocol';
import { PanelError } from './errors.js';
import { listDir, readFileIn } from './fs.js';
import { gitStatus } from './git.js';
import { listPorts, type ListenPort } from './ports.js';

export { PanelError } from './errors.js';
export * from './paths.js';
export * from './fs.js';
export * from './git.js';
export * from './ports.js';
export * from './textEncoding.js';

/** Команды, которые обслуживает панельный модуль хоста (терминал и браузер — Э3-2, Э3-3). */
export const PANEL_CMD_TYPES = ['cmd:fs.list', 'cmd:fs.read', 'cmd:git.status', 'cmd:net.ports'] as const;
export type PanelCmd = Extract<Cmd, { type: (typeof PANEL_CMD_TYPES)[number] }>;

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

export class PanelService {
  private readonly sessionCwd: PanelServiceOptions['sessionCwd'];
  private readonly ports: () => Promise<ListenPort[]>;
  private readonly freeDisk: (root: string) => number | undefined;
  private readonly machine: () => Omit<SysStats, 'diskFree'>;

  constructor(opts: PanelServiceOptions) {
    this.sessionCwd = opts.sessionCwd;
    this.ports = opts.ports ?? (() => listPorts());
    this.freeDisk = opts.freeDisk ?? freeDiskBytes;
    this.machine = opts.machine ?? machineStats;
  }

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
   * Кадр — уже разобран схемой (fs.list: path по умолчанию '', fs.read: path непустой).
   */
  async handle(f: PanelCmd): Promise<unknown> {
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
    }
  }

  /** Нагрузка машины; диск — там, где лежит diskRoot (cwd сессии, корень хранилища или рабочая папка хоста). */
  stats(diskRoot?: string): SysStats {
    const diskFree = diskRoot !== undefined ? this.freeDisk(diskRoot) : undefined;
    return { ...this.machine(), ...(diskFree !== undefined ? { diskFree } : {}) };
  }

  /** Остановка хоста: терминалов в хосте пока нет (Э3-2) — нечего гасить. */
  async stop(): Promise<void> {}
}
