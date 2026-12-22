// Точка входа supervisor'а (systemd-юнит в T6).
// Запуск: PERIMETER_PORT=8790 tsx packages/supervisor/src/main.ts

import { startSupervisor } from './supervisor.js';
import { SUPERVISOR_VERSION } from './version.js';

// stdio-транспорт: stdout — только кадры, весь журнал — в stderr (иначе первая строка лога сломала бы поток)
const transport = process.env.PERIMETER_TRANSPORT === 'stdio' ? 'stdio' : 'tcp';
if (transport === 'stdio') console.log = console.info = console.error;

const port = Number(process.env.PERIMETER_PORT ?? 8790);
const host = process.env.PERIMETER_HOST ?? '127.0.0.1';
const model = process.env.PERIMETER_MODEL ?? 'glm-5.3[1m]';
const permissionMode = (process.env.PERIMETER_PERMISSION_MODE ?? 'acceptEdits') as
  'acceptEdits' | 'default' | 'plan' | 'auto' | 'dontAsk' | 'bypassPermissions';

const stateFile = process.env.PERIMETER_STATE;
const profilesFile = process.env.PERIMETER_PROFILES;
const projectsFile = process.env.PERIMETER_PROJECTS;
const idleTimeoutMs = Number(process.env.PERIMETER_IDLE_TIMEOUT_MS ?? 15 * 60_000); // 0 = выкл
// настройка из окна «Останавливать процесс после простоя» (22.12): ~/.perimeter/server-settings.json — важнее env, переживает рестарт
const serverSettingsFile = process.env.PERIMETER_SERVER_SETTINGS_FILE;
const poolSize = Number(process.env.PERIMETER_POOL_SIZE ?? 1);
// тёплые процессы аккаунтов: «all» или «yan,zai»; по умолчанию — только аккаунт supervisor'а
const poolProfiles = process.env.PERIMETER_POOL_PROFILES;
const poolProfileSize = Number(process.env.PERIMETER_POOL_PROFILE_SIZE ?? 1);
const { stop } = await startSupervisor({
  port, host, model, permissionMode, idleTimeoutMs, poolSize, poolProfileSize,
  ...(poolProfiles ? { poolProfiles } : {}),
  ...(stateFile ? { stateFile } : {}),
  ...(profilesFile ? { profilesFile } : {}),
  ...(projectsFile ? { projectsFile } : {}),
  ...(serverSettingsFile ? { serverSettingsFile } : {}),
  transport,
});
if (transport === 'stdio') console.log(`perimeter-supervisor v${SUPERVISOR_VERSION}: stdio (кадры JSON по строкам stdin → stdout)`);
else console.log(`perimeter-supervisor v${SUPERVISOR_VERSION}: ws://${host}:${port} (только локально; снаружи — через SSH-туннель)`);

// stdio: окно закрылось (stdin кончился) — гасим всё, что подняли, и выходим; иначе сирора с сессиями жил бы дальше
if (transport === 'stdio') process.stdin.on('end', () => { console.log('stdin закрыт — останавливаемся'); void stop().finally(() => process.exit(0)); });

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    console.log(`${sig} — останавливаемся`);
    void stop().finally(() => process.exit(0));
  });
}
