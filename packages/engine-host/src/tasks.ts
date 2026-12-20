// Задачи сессии (этап 3, Э3-7b): список задач, как в Claude Code Desktop — инструменты TaskCreate / TaskUpdate /
// TaskList / TaskGet. Константа и правило — копия беты (supervisor/src/session/tasks.ts, supervisor.ts · toolOptions):
// в режиме SDK Claude Code даёт эти инструменты только старым моделям (claude-*-4-x и раньше); явное перечисление в
// allowedTools включает их любой модели (проверено подставным шлюзом 23.11) и заодно не спрашивает разрешения — они
// ничего не меняют вне сессии. Выключение — PERIMETER_TASKS=0 в окружении хоста (по умолчанию включено).
// Нативные Task/Agent (субагенты) не прячем: в бете их прячет настройка nativeAgents (по умолчанию выкл у шлюзов), в v2
// профили — только env, флага нет — не вводим.
// Как поднять Claude Code сессии (claudeLaunch) — здесь же, а не в скрипте host-main.ts: так подставная фабрика теста
// и стенда проходит тот же путь, что настоящий хост, и видит allowedTools у Claude-сессии.
// Делегирование (этап 3.5, ЭП-1): третий аргумент launch — LaunchExtras драйвера (driver.ts): родителю — MCP-сервер
// инструмента delegate_to_agent (Options.mcpServers только этого query), воркеру без worktree — readonly.
import type { SdkSessionOptions } from '@perimeter/engine';
import type { LaunchExtras, SessionSeed } from './driver.js';

export const TASK_TOOLS = ['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet'] as const;
export const TASKS_ENV = 'PERIMETER_TASKS';

/** Инструменты списка задач в Options фабрики Claude: по умолчанию allowedTools с TaskCreate/TaskUpdate/TaskList/TaskGet; PERIMETER_TASKS=0 — пусто. */
export function taskTools(env: Record<string, string | undefined> = process.env): { allowedTools?: string[] } {
  return env[TASKS_ENV] === '0' ? {} : { allowedTools: [...TASK_TOOLS] };
}

export interface ClaudeLaunchDeps {
  /** окружение процесса сессии: аккаунт + env профиля (host-main: envOf) */
  envOf: (seed: SessionSeed) => Record<string, string>;
  /** окружение хоста — откуда читается PERIMETER_TASKS (по умолчанию — процесс) */
  env?: Record<string, string | undefined>;
}

/**
 * Как поднять Claude Code сессии: параметры сессии (папка, модель, режим, усилие, окно), resume — по claudeSessionId,
 * окружение аккаунта и инструменты списка задач. resume=false у seed с claudeSessionId — новая сессия в той же папке.
 * extra (ЭП-1) — от драйвера: mcpServers (инструмент делегирования родителю) и readonly (воркер без worktree);
 * подставная фабрика без него поднимает ту же сессию без делегирования.
 */
export function claudeLaunch(deps: ClaudeLaunchDeps): (seed: SessionSeed, resume: boolean, extra?: LaunchExtras) => SdkSessionOptions {
  const env = deps.env ?? process.env;
  return (seed, resume, extra): SdkSessionOptions => ({
    cwd: seed.cwd,
    ...(seed.model !== undefined ? { model: seed.model } : {}),
    ...(seed.permissionMode !== undefined ? { permissionMode: seed.permissionMode as SdkSessionOptions['permissionMode'] } : {}),
    ...(seed.effort !== undefined ? { effort: seed.effort } : {}),
    ...(seed.compactWindow !== undefined ? { window: seed.compactWindow } : {}),
    ...(resume && seed.claudeSessionId !== undefined ? { resume: seed.claudeSessionId } : {}),
    env: deps.envOf(seed),
    ...taskTools(env),
    ...(extra?.mcpServers !== undefined ? { mcpServers: extra.mcpServers } : {}),
    ...(extra?.readonly === true ? { readonly: true } : {}),
  });
}
