// git в хосте движков — только для переноса сессий (transfer.ts): HEAD, патч незакоммиченных правок, новые файлы на
// источнике; проверка и применение патча на цели. Та же форма, что GitRunner хаба (storage.ts): тесты подставляют
// свой, по умолчанию — настоящий git.
import { execFile, spawn } from 'node:child_process';

export interface GitResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Запуск git: args без «git»; cwd не обязателен (используем -C); input — stdin (`git apply -`). */
export type GitRunner = (args: string[], opts: { timeoutMs: number; cwd?: string; input?: string }) => Promise<GitResult>;

/** Сведения о папке и патч правок: на большом репозитории diff не должен висеть вечно. */
export const GIT_INFO_TIMEOUT_MS = 30_000;
/** git diff HEAD --binary складывается в память: тяжелее — код 1 (ENOMEM), патч не едет. */
const GIT_MAX_BUFFER = 256 * 1024 * 1024;

/**
 * Настоящий git. GIT_TERMINAL_PROMPT=0 — никаких запросов пароля; для ssh — BatchMode, если владелец не задал
 * свой GIT_SSH_COMMAND (перенос не должен висеть на вопросе git о хосте).
 */
export const realGit: GitRunner = (args, opts) => new Promise((done) => {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  if (env['GIT_SSH_COMMAND'] === undefined) env['GIT_SSH_COMMAND'] = 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new';
  if (opts.input === undefined) {
    execFile('git', args, {
      env, timeout: opts.timeoutMs, windowsHide: true, maxBuffer: GIT_MAX_BUFFER,
      ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
    }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
      done({
        code: e ? (typeof e.code === 'number' ? e.code : null) : 0,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? '') || (e && typeof e.code === 'string' ? `${e.code}: ${e.message}` : ''),
        timedOut: e?.killed === true,
      });
    });
    return;
  }
  // с stdin (git apply -): execFile не умеет, поэтому spawn и пишем в stdin сами
  const child = spawn('git', args, { env, windowsHide: true, ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}) });
  const timer = setTimeout(() => child.kill(), opts.timeoutMs);
  let out = '';
  let errs = '';
  child.stdout.on('data', (d: Buffer) => { out += d.toString('utf8'); });
  child.stderr.on('data', (d: Buffer) => { errs += d.toString('utf8'); });
  child.on('error', (e) => {
    clearTimeout(timer);
    done({ code: null, stdout: out, stderr: errs || e.message, timedOut: false });
  });
  child.on('close', (code, signal) => {
    clearTimeout(timer);
    done({ code: code ?? null, stdout: out, stderr: errs, timedOut: signal !== null });
  });
  child.stdin.on('error', () => undefined); // EPIPE: git умер, не читая stdin — итог придёт в close
  child.stdin.end(opts.input);
});

/** Хвост вывода git для текста ошибки (патч не лёг): последние строки stderr/stdout. */
export function gitTail(r: GitResult, max = 400): string {
  const t = (r.stderr || r.stdout).trim();
  return t.length > max ? `…${t.slice(-max)}` : t;
}
