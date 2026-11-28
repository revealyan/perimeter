// e2e: /compact через настоящий движок + менеджер и настоящий CLI (подставной шлюз, без токенов) —
// события сжатия, состояния сессии и итог хода.   npx tsx scripts/e2e-compact.ts
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Event } from '@perimeter/protocol';
import { SessionManager } from '../src/session/manager.js';
import { sdkFactory } from '../src/session/sdk.js';
import { startFakeGateway } from './fake-gateway.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const home = mkdtempSync(join(tmpdir(), 'e2e-compact-'));
const cwd = join(home, 'proj'); mkdirSync(cwd);
const gw = await startFakeGateway({ reply: 'ок' });
const env: Record<string, string> = {
  ...process.env as Record<string, string>,
  HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), ANTHROPIC_BASE_URL: gw.url, ANTHROPIC_AUTH_TOKEN: 'fake', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
};
delete env['ANTHROPIC_API_KEY'];

const m = new SessionManager();
const events: Event[] = [];
m.subscribe((e) => events.push(e));
const id = m.create({ factory: sdkFactory({ cwd, env, model: 'claude-sonnet-4-5', permissionMode: 'default' }) });
const waitFor = async (pred: () => boolean, ms = 30_000) => {
  const t = Date.now();
  while (!pred()) {
    if (Date.now() - t > ms) throw new Error('таймаут ожидания');
    await sleep(50);
  }
};
const results = () => events.filter((e) => e.type === 'event:turn.result').length;

// init приходит только после первого сообщения — даём процессу подняться (как в probe-wake)
await sleep(2500);
m.send(id, 'привет');
await waitFor(() => results() >= 1);
await sleep(200);
const mark = events.length;
m.send(id, '/compact');
await waitFor(() => results() >= 2, 60_000).catch((err: unknown) => {
  console.log('не дождались второго итога:', String(err));
  for (const e of events.slice(mark)) if (e.type === 'event:error' || e.type === 'event:session.state') console.log('  ', e.type, JSON.stringify(e).slice(0, 200));
  throw err;
});
await sleep(500);

let ok = true;
const expectSeq = ['start', 'done', 'summary'];
const got = events.slice(mark).filter((e): e is Extract<Event, { type: 'event:context.compact' }> => e.type === 'event:context.compact');
for (const e of events.slice(mark)) {
  if (e.type === 'event:stream.delta' || e.type === 'event:message.assistant') continue;
  const { sessionId: _s, seq: _q, v: _v, ts: _t, ...rest } = e as unknown as Record<string, unknown>;
  console.log(e.type, JSON.stringify(rest).slice(0, 240));
}
const phases = got.map((e) => e.phase);
const states = events.slice(mark).filter((e) => e.type === 'event:session.state').map((e) => (e as { state: string }).state);
const last = events.filter((e) => e.type === 'event:turn.result').at(-1) as Extract<Event, { type: 'event:turn.result' }>;
const done = got.find((e) => e.phase === 'done');
const summary = got.find((e) => e.phase === 'summary');
const check = (name: string, cond: boolean) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`); if (!cond) ok = false; };
check(`фазы сжатия ${JSON.stringify(phases)}`, JSON.stringify(phases) === JSON.stringify(expectSeq));
check(`done с цифрами: trigger=${done?.trigger} pre=${done?.preTokens} post=${done?.postTokens} dur=${done?.durationMs}`, done?.trigger === 'manual' && done.preTokens !== undefined && done.postTokens !== undefined && done.durationMs !== undefined);
check(`изложение без вступления и system-reminder (${summary?.summary.length} симв.)`, summary !== undefined && !/This session is being continued|system-reminder/.test(summary.summary));
check(`состояния ${JSON.stringify(states)}`, JSON.stringify(states) === JSON.stringify(['working', 'idle']));
check(`итог хода не ошибочный (isError=${last.isError}, subtype=${last.subtype})`, last.isError !== true && last.subtype === 'success');
await m.stop(id);
await gw.close();
process.exit(ok ? 0 : 1);
