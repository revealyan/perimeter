// Docker для агентов без root (копия supervisor/src/dockerEnv.ts · rootlessDockerHost — этап 3.5, ЭП-7): dockerd живёт
// службой systemd пользователя службы, сокет — /run/user/<uid>/docker.sock. Хосту v2 адрес нужен для cmd:env.probe
// (status docker: демон отвечает / rootless); ensureDockerHost (выставить DOCKER_HOST процессу supervisor'а) не переносили —
// сессиям v2 переменную никто не выставляет.
import { existsSync } from 'node:fs';

/** Адрес rootless docker этого пользователя, если он есть и DOCKER_HOST не задан явно. */
export function rootlessDockerHost(
  env: NodeJS.ProcessEnv = process.env,
  uid: number | undefined = process.getuid?.(),
  exists: (p: string) => boolean = existsSync,
): string | undefined {
  if (env['DOCKER_HOST']) return undefined;
  if (uid === undefined) return undefined; // Windows — не наш случай
  const sock = `/run/user/${uid}/docker.sock`;
  return exists(sock) ? `unix://${sock}` : undefined;
}
