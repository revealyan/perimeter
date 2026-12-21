// Задачи сессии (этап 3, Э3-7b): список задач, как в Claude Code Desktop — инструменты TaskCreate / TaskUpdate /
// TaskList / TaskGet. Константа и правило — копия беты (supervisor/src/session/tasks.ts, supervisor.ts · toolOptions):
// в режиме SDK Claude Code даёт эти инструменты только старым моделям (claude-*-4-x и раньше); явное перечисление в
// allowedTools включает их любой модели (проверено подставным шлюзом 23.11) и заодно не спрашивает разрешения — они
// ничего не меняют вне сессии. Выключение — tasks: false у профиля (ЭП-3) или PERIMETER_TASKS=0 в окружении хоста.
// Как поднять Claude Code сессии (claudeLaunch) — здесь же, а не в скрипте host-main.ts: так подставная фабрика теста
// и стенда проходит тот же путь, что настоящий хост, и видит allowedTools у Claude-сессии.
// Делегирование (этап 3.5, ЭП-1): третий аргумент launch — LaunchExtras драйвера (driver.ts): mcpServers родителю, readonly воркеру.
// Аккаунты (этап 3.5, ЭП-3 — паритет с бетой, supervisor.ts · buildOptions): флаги профиля из реестра (profiles.ts):
//   - tasks: false — без списка задач; nativeAgents: false — нативные Task/Agent спрятаны (disallowedTools);
//   - ultracode: false — кнопки нет, слово «ultracode» не срабатывает (ultracodeKeyword: false), у шлюзов — по умолчанию;
//   - outputTokens по усилию — CLAUDE_CODE_MAX_OUTPUT_TOKENS оверлеем настроек (outputTokensEnv);
//   - окно автокомпакта: сессии → аккаунта (compactWindow) → Claude Code;
//   - модель по умолчанию — запись профиля, если клиент не выбрал;
//   - изоляция кредов: аккаунт со своим env не наследует ключ/адрес службы (ACCOUNT_CRED_ENV); аккаунт без своей
//     CLAUDE_CONFIG_DIR живёт в общей папке — чужой settings.json гасим оверлеем запуска (routingEnv → launchSettings).
import { dirname } from 'node:path';
import type { SdkSessionOptions } from '@perimeter/engine';
import { defaultLaunchSettingsDir, launchSettingsDir } from '@perimeter/engine';
import { routingEnvOverlay, sharedSettingsEnv, withoutCreds, type ProfileEnvs } from './profiles.js';
import type { LaunchExtras, SessionSeed } from './driver.js';

export const TASK_TOOLS = ['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet'] as const;
export const TASKS_ENV = 'PERIMETER_TASKS';
/** Нативные субагенты Claude Code, которые прячут аккаунтам с nativeAgents: false (как в бете). */
export const NATIVE_AGENT_TOOLS = ['Task', 'Agent'] as const;

/** Инструменты списка задач в Options фабрики Claude: по умолчанию allowedTools с TaskCreate/TaskUpdate/TaskList/TaskGet; PERIMETER_TASKS=0 — пусто. */
export function taskTools(env: Record<string, string | undefined> = process.env): { allowedTools?: string[] } {
  return env[TASKS_ENV] === '0' ? {} : { allowedTools: [...TASK_TOOLS] };
}

export interface ClaudeLaunchDeps {
  /** окружение процесса сессии: аккаунт + env профиля (host-main: accountLaunchEnv); нет — собирается из profiles/baseEnv */
  envOf?: (seed: SessionSeed) => Record<string, string>;
  /** окружение хоста — откуда читается PERIMETER_TASKS (по умолчанию — процесс) */
  env?: Record<string, string | undefined>;
  /** реестр профилей: флаги запуска, env аккаунта и изоляция кредов (нет — как без профиля) */
  profiles?: ProfileEnvs;
  /** окружение процесса хоста — основа env сессии (нет profiles — не нужно) */
  baseEnv?: Record<string, string>;
  /** общая папка Claude Code службы: её settings.json гасится оверлеем у аккаунтов без своей папки */
  sharedConfigDir?: string;
  /** каталог файлов оверлея запуска (нет — <данные>/launch рядом с реестром профилей, иначе ~/.perimeter/launch) */
  launchDir?: string;
}

/**
 * Окружение процесса аккаунта: окружение хоста + env профиля поверх. Аккаунт со своим env НЕ наследует креды и адрес
 * службы (ACCOUNT_CRED_ENV — урок 07.12: иначе CLI кладёт в запрос оба заголовка и шлёт на адрес службы). routingEnv —
 * оверлей запуска для аккаунта без своей CLAUDE_CONFIG_DIR: чужие ключи из settings.json общей папки гасятся значениями
 * аккаунта (нет — пустой строкой: Claude Code читает её как «не задано»). Возвращает то же, что probeOptions беты.
 */
export function accountLaunchEnv(deps: { profiles: ProfileEnvs; baseEnv: Record<string, string>; sharedConfigDir?: string }, name: string | undefined): { env: Record<string, string>; routingEnv?: Record<string, string> } {
  const penv = deps.profiles.envFor(name);
  const base = penv === undefined ? deps.baseEnv : withoutCreds(deps.baseEnv);
  const env = { ...base, ...(penv ?? {}) };
  const shared = sharedSettingsEnv(penv, deps.sharedConfigDir);
  return { env, ...(routingEnvOverlay(shared, env) !== undefined ? { routingEnv: routingEnvOverlay(shared, env)! } : {}) };
}

/**
 * Как поднять Claude Code сессии: параметры сессии (папка, модель, режим, усилие, окно), resume — по claudeSessionId,
 * окружение аккаунта, инструменты списка задач и флаги профиля (ЭП-3). extra (ЭП-1) — от драйвера: mcpServers (инструмент
 * делегирования родителю) и readonly (воркер без worktree); подставная фабрика без него поднимает ту же сессию без
 * делегирования. Флаги берутся при каждом запуске процесса — правка профиля действует со следующим процессом
 * (лимит ответа — сразу: driver.applyFlags).
 */
export function claudeLaunch(deps: ClaudeLaunchDeps): (seed: SessionSeed, resume: boolean, extra?: LaunchExtras) => SdkSessionOptions {
  const hostEnv = deps.env ?? process.env;
  const profiles = deps.profiles;
  return (seed, resume, extra): SdkSessionOptions => {
    const name = seed.profile;
    // окружение аккаунта (своя — без кредов службы) и оверлей общей settings.json; явный envOf (тесты, стенд) — как есть
    const launchEnv = profiles ? accountLaunchEnv({ profiles, baseEnv: deps.baseEnv ?? {}, sharedConfigDir: deps.sharedConfigDir }, name) : undefined;
    const env = deps.envOf !== undefined ? deps.envOf(seed) : launchEnv?.env ?? {};
    const tasks = profiles?.tasksAllowed(name) ?? true;
    const nativeAgents = profiles?.nativeAgentsAllowed(name) ?? true;
    const ultracodeOk = profiles?.ultracodeAllowed(name) ?? true;
    const outputTokens = profiles?.outputTokens(name, seed.effort);
    const window = seed.compactWindow ?? profiles?.compactWindowOf(name);
    const model = seed.model ?? profiles?.view(name)?.model;
    const routingEnv = launchEnv?.routingEnv;
    return {
      cwd: seed.cwd,
      ...(model !== undefined ? { model } : {}),
      ...(seed.permissionMode !== undefined ? { permissionMode: seed.permissionMode as SdkSessionOptions['permissionMode'] } : {}),
      ...(seed.effort !== undefined ? { effort: seed.effort } : {}),
      ...(window !== undefined ? { window } : {}),
      ...(resume && seed.claudeSessionId !== undefined ? { resume: seed.claudeSessionId } : {}),
      env,
      ...(tasks ? taskTools(hostEnv) : {}),
      ...(!nativeAgents ? { disallowedTools: [...NATIVE_AGENT_TOOLS] } : {}),
      ...(outputTokens !== undefined ? { outputTokens } : {}),
      ...(seed.ultracode === true && ultracodeOk ? { ultracode: true } : {}),
      ...(!ultracodeOk ? { ultracodeKeyword: false } : {}),
      ...(routingEnv !== undefined ? { routingEnv, launchSettings: { dir: deps.launchDir ?? defaultLaunchDir(profiles), key: seed.id } } : {}),
      ...(extra?.mcpServers !== undefined ? { mcpServers: extra.mcpServers } : {}),
      ...(extra?.readonly === true ? { readonly: true } : {}),
    };
  };
}

/** Каталог файлов оверлея запуска по умолчанию: рядом с реестром профилей (<данные>/launch); реестра нет — как у движка (~/.perimeter/launch). */
function defaultLaunchDir(profiles: ProfileEnvs | undefined): string {
  const reg = profiles?.registryFile;
  return reg !== undefined ? launchSettingsDir(dirname(reg)) : defaultLaunchSettingsDir();
}
