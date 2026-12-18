// Живой прогон переноса сессий между серверами (этап 2, Э2-6): источник и цель — два хоста движков и два хаба,
// каждый своим процессом (host-main.ts, hub-main.ts) во временных HOME, данных и папках Claude Code; клиент — ws
// уровня 2 (+ рукопожатие уровня 1 для v1-формы). Движок ни разу не запускается: сессии на источнике заведены
// реестром на диске (sessions.json) с синтетическим транскриптом и остаются остывшими, на цели заводятся остывшими.
// Шаги: v2 — export.begin → read кусками → release (sha256 сходится) → import.begin/chunk/commit с проектом и
// патчем правок → session.created, файл на месте с переписанным cwd, патч лёг; v1 — cmd:session.export (уровень 1)
// → cmd:session.import (уровень 1, проект по имени) → файл на месте; отказы; SIGTERM всем по PID → порты свободны,
// каталоги переносов убраны.
// Запуск (из корня репозитория): npx tsx packages/engine-host/scripts/e2e-transfer.ts     Код выхода 0 — всё сошлось.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { transcriptPath } from '@perimeter/engine';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const home = mkdtempSync(join(tmpdir(), 'pm-e2e-transfer-'));
const side = (name: string) => {
  const h = join(home, name);
  const data = join(h, 'data');
  mkdirSync(data, { recursive: true });
  return { home: h, data, claude: join(h, '.claude') };
};
const src = side('src');
const dst = side('dst');
const srcProj = join(src.home, 'proj');
const dstProj = join(dst.home, 'proj');
const srcSid = randomUUID();
const srcSid2 = randomUUID();
const claudeA = 'claude-e2e-a';
const claudeB = 'claude-e2e-b';

const freePort = (): Promise<number> => new Promise((resolve) => {
  const srv = createServer();
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); });
});
const portOpen = (port: number): Promise<boolean> => new Promise((resolve) => {
  const s = connect({ port, host: '127.0.0.1' });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
  s.setTimeout(1000, () => { s.destroy(); resolve(false); });
});
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const sha256 = (buf: Buffer): string => createHash('sha256').update(buf).digest('hex');

// ─── источник: git-репозиторий с коммитом, незакоммиченной правкой и новым файлом; реестр с двумя сессиями; транскрипты ───
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 'e2e', GIT_AUTHOR_EMAIL: 'e2e@t', GIT_COMMITTER_NAME: 'e2e', GIT_COMMITTER_EMAIL: 'e2e@t', GIT_AUTHOR_DATE: '2026-12-18T00:00:00Z', GIT_COMMITTER_DATE: '2026-12-18T00:00:00Z' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env: GIT_ENV }).trim();
mkdirSync(srcProj, { recursive: true });
execFileSync('git', ['init', '-q', '-b', 'main', srcProj], { env: GIT_ENV });
writeFileSync(join(srcProj, 'a.txt'), 'один\nдва\nтри\n');
git(srcProj, 'add', '.');
git(srcProj, 'commit', '-q', '-m', 'init');
const head = git(srcProj, 'rev-parse', 'HEAD');
writeFileSync(join(srcProj, 'a.txt'), 'один\nДВА\nтри\n'); // незакоммиченная правка — поедет патчем
writeFileSync(join(srcProj, 'new.txt'), 'новый файл вне git\n'); // патчем не едет — только предупреждением
// цель: тот же коммит (клон), без правок источника — патч ляжет на ту же базу
execFileSync('git', ['clone', '-q', srcProj, dstProj], { env: GIT_ENV });
git(dstProj, 'checkout', '-q', '--', '.');
if (git(dstProj, 'rev-parse', 'HEAD') !== head) throw new Error('клон получил другой HEAD — патч не сверить');

/** Синтетический транскрипт: записи с cwd источника; не-JSON строка — переживёт перенос как есть. */
function transcript(cwd: string, lines: number, pad: number): string {
  const out: string[] = [];
  for (let i = 0; i < lines; i++) {
    out.push(JSON.stringify({ type: i % 2 ? 'assistant' : 'user', cwd, sessionId: claudeA, timestamp: new Date(1_700_000_000_000 + i).toISOString(), message: { role: i % 2 ? 'assistant' : 'user', content: `реплика ${i} ${'я'.repeat(pad)}` } }));
    if (i === 1) out.push('не json — строка переживёт перенос как есть');
  }
  return `${out.join('\n')}\n`;
}
const textA = transcript(srcProj, 1500, 400); // ~ 700 КБ — несколько кусков по 128 КБ
const textB = transcript(srcProj, 12, 0);
const put = (cfg: string, cwd: string, id: string, text: string): string => { const f = transcriptPath(cfg, cwd, id); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); return f; };
put(src.claude, srcProj, claudeA, textA);
put(src.claude, srcProj, claudeB, textB);
writeFileSync(join(src.data, 'sessions.json'), JSON.stringify({ version: 1, sessions: [
  { id: srcSid, name: 'Разбор', cwd: srcProj, claudeSessionId: claudeA, model: 'glm-5.4', permissionMode: 'acceptEdits' },
  { id: srcSid2, name: 'Второй', cwd: srcProj, claudeSessionId: claudeB },
] }));

// ─── процессы ───
const srcHostPort = await freePort();
const srcHubPort = await freePort();
const dstHostPort = await freePort();
const dstHubPort = await freePort();
const baseEnv = (s: { home: string; data: string; claude: string }) => ({
  PATH: process.env.PATH ?? '', HOME: s.home, LANG: 'C.UTF-8', CLAUDE_CONFIG_DIR: s.claude, PERIMETER_DATA: s.data, PERIMETER_IDLE_MS: '0',
});
const children: ChildProcess[] = [];
/** Поднять процесс и дождаться его строки готовности; возвращает накопленный вывод. */
const up = (script: string, env: Record<string, string>, ready: RegExp): Promise<{ proc: ChildProcess; out: () => string }> => {
  let text = '';
  const proc = spawn(process.execPath, [...process.execArgv, '--import', 'tsx', join(repo, script)], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(proc);
  for (const s of [proc.stdout!, proc.stderr!]) s.on('data', (d: Buffer) => { text += d.toString(); });
  const t0 = Date.now();
  return (async () => {
    while (!ready.test(text)) {
      if (Date.now() - t0 > 90_000) throw new Error(`${script}: не поднялся за 90 с; вывод:\n${text}`);
      if (proc.exitCode !== null) throw new Error(`${script}: вышел с кодом ${proc.exitCode}; вывод:\n${text}`);
      await sleep(100);
    }
    return { proc, out: () => text };
  })();
};
const down = (proc: ChildProcess): Promise<void> => new Promise((resolve) => {
  if (proc.exitCode !== null || proc.signalCode !== null) return resolve();
  proc.once('exit', () => resolve());
  proc.kill('SIGTERM');
});

const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = ''): void => { results.push([name, ok, info]); };
let failed = false;

type Frame = Record<string, unknown> & { id?: string; type?: string; ok?: boolean; code?: string; message?: string; data?: Record<string, unknown> };
/** Клиент на настоящем сокете: кадры — в frames, ответ на команду — по id. */
class Client {
  readonly frames: Frame[] = [];
  private n = 0;
  private pending = new Map<string, { res: (f: Frame) => void; rej: (e: Error) => void; timer: NodeJS.Timeout }>();
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      const f = JSON.parse(String(d)) as Frame;
      this.frames.push(f);
      const p = f.id ? this.pending.get(f.id) : undefined;
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(f.id!);
      p.res(f);
    });
  }
  static open(url: string): Promise<Client> {
    return new Promise((res, rej) => {
      const ws = new WebSocket(url);
      ws.once('open', () => res(new Client(ws)));
      ws.once('error', rej);
    });
  }
  cmd(frame: object, timeoutMs = 15_000): Promise<Frame> {
    const id = `e${++this.n}`;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { if (this.pending.delete(id)) rej(new Error(`нет ответа на ${JSON.stringify(frame).slice(0, 200)}`)); }, timeoutMs);
      this.pending.set(id, { res, rej, timer });
      this.ws.send(JSON.stringify({ v: 1, ts: Date.now(), id, ...frame }));
    });
  }
  hello(proto?: number): Promise<Frame> { return this.cmd({ type: 'cmd:hello', lastSeq: {}, ...(proto !== undefined ? { proto } : {}) }); }
  of(type: string): Frame[] { return this.frames.filter((f) => f.type === type); }
  async until(what: string, test: () => boolean, ms = 5000): Promise<void> {
    const end = Date.now() + ms;
    while (!test()) {
      if (Date.now() > end) throw new Error(`не дождался: ${what}`);
      await sleep(20);
    }
  }
  close(): void { this.ws.close(); }
}
const dataOf = (f: Frame): Record<string, unknown> => f.data ?? {};
const sessionOf = (list: Frame, id: string): Record<string, unknown> | undefined => (dataOf(list)['sessions'] as Array<Record<string, unknown>> | undefined)?.find((s) => s['id'] === id);
const records = (file: string): Array<Record<string, unknown>> => readFileSync(file, 'utf8').split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l) as Record<string, unknown>);

let srcHost: ChildProcess | null = null;
let srcHub: ChildProcess | null = null;
let dstHost: ChildProcess | null = null;
let dstHub: ChildProcess | null = null;
const clients: Client[] = [];
try {
  srcHost = (await up('packages/engine-host/scripts/host-main.ts', { ...baseEnv(src), PERIMETER_HOST_PORT: String(srcHostPort) }, /\[host\] канал .* сессий в реестре 2/)).proc;
  srcHub = (await up('packages/hub/scripts/hub-main.ts', { ...baseEnv(src), PERIMETER_HUB_PORT: String(srcHubPort), PERIMETER_HOST_URL: `ws://127.0.0.1:${srcHostPort}` }, /\[hub\] порт/)).proc;
  dstHost = (await up('packages/engine-host/scripts/host-main.ts', { ...baseEnv(dst), PERIMETER_HOST_PORT: String(dstHostPort) }, /\[host\] канал .* сессий в реестре 0/)).proc;
  dstHub = (await up('packages/hub/scripts/hub-main.ts', { ...baseEnv(dst), PERIMETER_HUB_PORT: String(dstHubPort), PERIMETER_HOST_URL: `ws://127.0.0.1:${dstHostPort}`, PERIMETER_PROJECTS_ROOT: join(dst.home, 'store') }, /\[hub\] порт/)).proc;
  check('источник и цель поднялись: хост источника вернул 2 сессии из реестра, хост цели — пуст; хабы связались с хостами', existsSync(join(src.data, 'host-token')) && existsSync(join(dst.data, 'host-token')));

  // ─── v2-форма: клиент уровня 2 ───
  const s = await Client.open(`ws://127.0.0.1:${srcHubPort}`);
  clients.push(s);
  let hello = await s.hello(2);
  for (let i = 0; i < 20 && !(dataOf(hello)['features'] as string[] | undefined)?.includes('session.transfer'); i++) { await sleep(100); hello = await s.hello(2); } // хаб мог ответить до host.attach
  check('источник, уровень 2: ack proto 2 с возможностью session.transfer (объявил хост)', hello.ok === true && dataOf(hello)['proto'] === 2 && (dataOf(hello)['features'] as string[]).includes('session.transfer'), `${hello.code ?? ''} возможностей ${(dataOf(hello)['features'] as string[] | undefined)?.length}`);
  const list0 = await s.cmd({ type: 'cmd:session.list' });
  check('на источнике две остывшие сессии из реестра (dead)', list0.ok === true && sessionOf(list0, srcSid)?.['state'] === 'dead' && sessionOf(list0, srcSid2)?.['state'] === 'dead', JSON.stringify(dataOf(list0)['sessions'] && (dataOf(list0)['sessions'] as unknown[]).length));

  const busy = await s.cmd({ type: 'cmd:session.export.begin', sessionId: randomUUID(), to: 'полигон' });
  check('export.begin чужой сессии → SESSION_NOT_FOUND', busy.ok === false && busy.code === 'SESSION_NOT_FOUND', `${busy.code}`);

  const begin = await s.cmd({ type: 'cmd:session.export.begin', sessionId: srcSid, to: 'полигон' }, 30_000);
  const b = dataOf(begin) as { handle?: string; bytes?: number; sha256?: string; headCommit?: string | null; patch?: string; untracked?: string[]; meta?: Record<string, unknown>; chunkMax?: number };
  check('v2 export.begin → handle, bytes, sha256, headCommit, патч незакоммиченной правки, untracked, meta, chunkMax 128 КБ', begin.ok === true && typeof b.handle === 'string' && b.bytes === Buffer.byteLength(textA) && b.sha256 === sha256(Buffer.from(textA)) && b.headCommit === head && typeof b.patch === 'string' && b.patch.includes('-два\n+ДВА') && JSON.stringify(b.untracked) === JSON.stringify(['new.txt']) && b.meta?.claudeSessionId === claudeA && b.meta?.cwd === srcProj && b.chunkMax === 128 * 1024, begin.ok ? `${b.bytes} байт, sha ${b.sha256?.slice(0, 12)}…, head ${b.headCommit?.slice(0, 7)}, патч ${b.patch?.length} симв.` : `${begin.code}: ${begin.message}`);
  check('источник пометил сессию: архив, «переехала → полигон», dead', sessionOf(await s.cmd({ type: 'cmd:session.list' }), srcSid)?.['archived'] === true && sessionOf(await s.cmd({ type: 'cmd:session.list' }), srcSid)?.['movedTo'] === 'полигон');
  const transferFiles = readdirSync(join(src.data, 'transfers'));
  check('файл ручки — <данные>/transfers/<handle>.jsonl, 0600; каталог 0700', transferFiles.includes(`${b.handle}.jsonl`) && (statSync(join(src.data, 'transfers', `${b.handle}.jsonl`)).mode & 0o777) === 0o600 && (statSync(join(src.data, 'transfers')).mode & 0o777) === 0o700, transferFiles.join(','));

  const got: Buffer[] = [];
  let offset = 0;
  let eof = false;
  let reads = 0;
  while (!eof) {
    const piece = dataOf(await s.cmd({ type: 'cmd:session.export.read', handle: b.handle, offset, length: 100_000 }));
    const chunk = Buffer.from(String(piece['data']), 'base64');
    got.push(chunk);
    offset += chunk.length;
    eof = piece['eof'] === true;
    reads++;
  }
  const file = Buffer.concat(got);
  check(`v2 export.read кусками (${reads} чтений по ≤ 100 КБ): файл сходится побайтово, sha256 сходится`, file.equals(Buffer.from(textA)) && sha256(file) === b.sha256 && offset === b.bytes, `${file.length} байт`);
  const rel = dataOf(await s.cmd({ type: 'cmd:session.export.release', handle: b.handle }));
  const gone = await s.cmd({ type: 'cmd:session.export.read', handle: b.handle, offset: 0 });
  check('export.release → released: true, файл убран; чтение после — HANDLE_UNKNOWN', rel['released'] === true && !existsSync(join(src.data, 'transfers', `${b.handle}.jsonl`)) && gone.code === 'HANDLE_UNKNOWN', `${gone.code}`);

  const t = await Client.open(`ws://127.0.0.1:${dstHubPort}`);
  clients.push(t);
  const tHello = await t.hello(2);
  check('цель, уровень 2: ack proto 2 с session.transfer', tHello.ok === true && (dataOf(tHello)['features'] as string[]).includes('session.transfer'));
  const made = await t.cmd({ type: 'cmd:project.new', name: 'demo', path: dstProj, model: 'glm-5.4' });
  const project = dataOf(made)['project'] as { id: string; path: string } | undefined;
  check('цель: проект «demo» с папкой клона (cmd:project.new)', made.ok === true && project?.path === dstProj, made.ok ? project?.id ?? '' : `${made.code}: ${made.message}`);

  const early = await t.cmd({ type: 'cmd:session.import.begin', name: 'X', claudeSessionId: 'x', bytes: 10, sha256: 'a'.repeat(64), projectId: project?.id ?? '', patch: b.patch, baseCommit: '0'.repeat(40), movedFrom: 'источник' });
  const noProfile = await t.cmd({ type: 'cmd:session.import.begin', name: 'X', claudeSessionId: 'x', bytes: 10, sha256: 'a'.repeat(64), projectId: project?.id ?? '', profile: 'нет-такого', movedFrom: 'источник' });
  const noProject = await t.cmd({ type: 'cmd:session.import.begin', name: 'X', claudeSessionId: 'x', bytes: 10, sha256: 'a'.repeat(64), project: 'нет-такого', movedFrom: 'источник' });
  check('цель, отказы до передачи: чужая база патча → PATCH_BASE_MISMATCH; чужой профиль → UNKNOWN_PROFILE; чужой проект по имени → UNKNOWN_PROJECT', early.code === 'PATCH_BASE_MISMATCH' && noProfile.code === 'UNKNOWN_PROFILE' && noProject.code === 'UNKNOWN_PROJECT', `${early.code}, ${noProfile.code}, ${noProject.code}`);

  const ib = await t.cmd({ type: 'cmd:session.import.begin', name: String(b.meta?.['name']), claudeSessionId: claudeA, bytes: b.bytes, sha256: b.sha256, projectId: project?.id, patch: b.patch, baseCommit: b.headCommit, ...(b.meta?.['model'] !== undefined ? { model: String(b.meta?.['model']) } : {}), ...(b.meta?.['permissionMode'] !== undefined ? { permissionMode: String(b.meta?.['permissionMode']) } : {}), movedFrom: 'источник' });
  const handle = String(dataOf(ib)['handle'] ?? '');
  check('v2 import.begin → handle, chunkMax', ib.ok === true && typeof handle === 'string' && handle.length === 36 && dataOf(ib)['chunkMax'] === 128 * 1024, ib.ok ? handle : `${ib.code}: ${ib.message}`);
  const tooEarly = await t.cmd({ type: 'cmd:session.import.commit', handle });
  check('commit до кусков → SIZE_MISMATCH { received: 0, bytes }', tooEarly.code === 'SIZE_MISMATCH' && JSON.stringify(tooEarly.data) === JSON.stringify({ received: 0, bytes: b.bytes }), `${tooEarly.code} ${JSON.stringify(tooEarly.data)}`);
  let received = 0;
  let chunks = 0;
  const chunkMax = Number(dataOf(ib)['chunkMax']);
  while (received < Number(b.bytes)) {
    const piece = file.subarray(received, received + chunkMax);
    const r = dataOf(await t.cmd({ type: 'cmd:session.import.chunk', handle, data: piece.toString('base64') }));
    received = Number(r['received']);
    chunks++;
  }
  check(`v2 import.chunk × ${chunks} (по 128 КБ): received дошёл до bytes`, received === b.bytes, `${received}`);
  const commit = await t.cmd({ type: 'cmd:session.import.commit', handle });
  const c = dataOf(commit) as { sessionId?: string; session?: Record<string, unknown> } | undefined;
  const newSid = String(c?.sessionId ?? '');
  check('v2 import.commit → { sessionId, session }: остывшая (dead) с movedFrom, projectId, моделью и режимом источника', commit.ok === true && c?.session?.['state'] === 'dead' && c?.session?.['movedFrom'] === 'источник' && c?.session?.['projectId'] === project?.id && c?.session?.['model'] === 'glm-5.4' && c?.session?.['permissionMode'] === 'acceptEdits', commit.ok ? `${newSid}` : `${commit.code}: ${commit.message}`);
  await t.until('session.created на цели', () => t.of('event:session.created').some((f) => (f['session'] as { id?: string })?.id === newSid));
  const tList = await t.cmd({ type: 'cmd:session.list' });
  check('цель: session.created пришёл клиенту, сессия в session.list', tList.ok === true && sessionOf(tList, newSid)?.['movedFrom'] === 'источник' && (dataOf(tList)['sessions'] as unknown[]).length === 1);
  const dstFile = transcriptPath(dst.claude, dstProj, claudeA);
  const recs = existsSync(dstFile) ? records(dstFile) : [];
  check('транскрипт на цели: <CLAUDE_CONFIG_DIR цели>/projects/<слаг cwd цели>/<claudeSessionId>.jsonl, все записи с cwd цели, ни одной с cwd источника, не-JSON строка цела', existsSync(dstFile) && recs.length === 1500 && recs.every((x) => x['cwd'] === dstProj) && readFileSync(dstFile, 'utf8').includes('не json — строка переживёт перенос как есть'), dstFile);
  check('патч лёг на ту же базу: a.txt на цели правлен как на источнике; новый файл вне git не поехал (только предупреждение)', readFileSync(join(dstProj, 'a.txt'), 'utf8') === 'один\nДВА\nтри\n' && !existsSync(join(dstProj, 'new.txt')));
  check('файл приёма убран, каталог переносов на цели пуст', readdirSync(join(dst.data, 'transfers')).length === 0);
  const sub = await t.cmd({ type: 'cmd:session.subscribe', sessionId: newSid });
  check('новорождённая на цели: подписка даёт lastSeq −1', sub.ok === true && (dataOf(sub)['lastSeq'] as number) === -1);

  // ─── v1-форма: старое окно (уровень 1) ───
  const old = await Client.open(`ws://127.0.0.1:${srcHubPort}`);
  clients.push(old);
  const h1 = await old.hello();
  const exp = await old.cmd({ type: 'cmd:session.export', sessionId: srcSid2, to: 'полигон' }, 30_000);
  const e = dataOf(exp) as { transcript?: string; headCommit?: string | null; patch?: string | null; untracked?: string[]; meta?: Record<string, unknown> };
  check('v1 (уровень 1): cmd:session.export → транскрипт целиком, headCommit, тот же патч правок, untracked, meta', h1.ok === true && exp.ok === true && e.transcript === textB && e.headCommit === head && typeof e.patch === 'string' && e.patch.includes('-два\n+ДВА') && JSON.stringify(e.untracked) === JSON.stringify(['new.txt']), exp.ok ? `${e.transcript?.length} симв.` : `${exp.code}: ${exp.message}`);
  const oldT = await Client.open(`ws://127.0.0.1:${dstHubPort}`);
  clients.push(oldT);
  await oldT.hello();
  const imp = await oldT.cmd({ type: 'cmd:session.import', name: String(e.meta?.['name']), claudeSessionId: claudeB, transcript: String(e.transcript), movedFrom: 'источник', project: 'demo' }, 30_000);
  const newSid2 = String(dataOf(imp)['sessionId'] ?? '');
  check('v1 (уровень 1): cmd:session.import с именем проекта (хаб разрешает в projectId и cwd) → { sessionId, session }', imp.ok === true && newSid2.length === 36 && (dataOf(imp)['session'] as { projectId?: string } | undefined)?.projectId === project?.id, imp.ok ? newSid2 : `${imp.code}: ${imp.message}`);
  await oldT.until('session.created уровню 1', () => oldT.of('event:session.created').some((f) => (f['session'] as { id?: string })?.id === newSid2));
  const dstFileB = transcriptPath(dst.claude, dstProj, claudeB);
  const recsB = existsSync(dstFileB) ? records(dstFileB) : [];
  check('v1: транскрипт на цели с переписанным cwd; session.created пришёл старому окну', recsB.length === 12 && recsB.every((x) => x['cwd'] === dstProj));
  // реестр на диске пишется с коалесценцией (200 мс) и flush на остановке — ждём файл, а не читаем сразу
  const waitSeeds = async (file: string, what: (s: Array<Record<string, unknown>>) => boolean, name: string): Promise<Array<Record<string, unknown>>> => {
    const end = Date.now() + 5000;
    for (;;) {
      const parsed = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { sessions: Array<Record<string, unknown>> }).sessions : [];
      if (what(parsed)) return parsed;
      if (Date.now() > end) throw new Error(`не дождался: ${name} (${file})`);
      await sleep(50);
    }
  };
  const seeds = await waitSeeds(join(dst.data, 'sessions.json'), (s) => s.filter((x) => x['movedFrom'] === 'источник').length === 2, 'реестр цели с двумя импортированными');
  check('реестр цели на диске: обе импортированные сессии с movedFrom (и projectId у обеих)', seeds.every((x) => typeof x['projectId'] === 'string'), JSON.stringify(seeds.map((x) => [x['id'] === newSid, x['id'] === newSid2, x['movedFrom'], typeof x['projectId']])));
  const srcSeeds = await waitSeeds(join(src.data, 'sessions.json'), (s) => s.length === 2 && s.every((x) => x['archived'] === true), 'реестр источника с архивными пометками');
  check('реестр источника на диске: обе сессии архивны с пометкой «переехала → полигон»', srcSeeds.every((x) => x['movedTo'] === 'полигон'));
} catch (e) {
  failed = true;
  check('прогон дошёл до конца', false, e instanceof Error ? e.message : String(e));
} finally {
  for (const c of clients) c.close();
  for (const proc of [srcHub, srcHost, dstHub, dstHost]) if (proc) await down(proc);
  await sleep(300);
  const free = !(await portOpen(srcHostPort)) && !(await portOpen(srcHubPort)) && !(await portOpen(dstHostPort)) && !(await portOpen(dstHubPort));
  check('SIGTERM всем четырём по PID: процессы вышли, порты свободны, каталоги переносов убраны (clear() на остановке хоста)', children.every((p) => p.exitCode !== null || p.signalCode !== null) && free && !existsSync(join(src.data, 'transfers')) && !existsSync(join(dst.data, 'transfers')), `коды ${children.map((p) => `${p.exitCode ?? p.signalCode}`).join(', ')}`);
  rmSync(home, { recursive: true, force: true });
  for (const [name, ok, info] of results) { if (!ok) failed = true; console.log(`${ok ? '  ok  ' : 'FAIL  '} ${name}${info ? ` — ${info}` : ''}`); }
  console.log(failed ? '\nИТОГ: не сошлось' : `\nИТОГ: всё сошлось (${results.length} проверок)`);
  process.exit(failed ? 1 : 0);
}
