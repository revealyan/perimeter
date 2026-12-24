// Родитель не спит, пока есть дети (владелец, 24.12): сессия-родитель, у которой есть живые воркеры делегирования
// (parentSessionId === id, процесс есть — не dead/error и не в архиве), не гасится по таймеру простоя — процесс остаётся
// тёплым, чтобы итог воркера обработался сразу; гасится, когда детей не осталось (или все dead), — обычный простой
// с этого момента. makeRoom такого родителя кандидатом не считает. Здесь — таймеры (и настоящие задержки: короткий простой).
import { describe, expect, it } from 'vitest';
import { SessionManager, type LiveLimits, type SavedSession } from './session/manager.js';
import type { QueryLike, SdkMsg, SdkUserInput } from './session/types.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Процесс как у CLI в стриминговом режиме: initialize отвечен через readyMs, без ввода ничего не шлёт; на каждое
 * сообщение — init (первый раз), ответ и итог хода. hold — ход висит, пока его не отпустят (interrupt или close —
 * настоящему CLI close тоже заканчивает ход), чтобы stop() закрывал процесс, а не ждал вечно.
 */
function cli(log: string[], name: string, opts: { readyMs?: number; hold?: boolean } = {}) {
  let release: (() => void) | null = null;
  return (input: AsyncIterable<SdkUserInput>): QueryLike => {
    log.push(`start ${name}`);
    async function* run(): AsyncGenerator<SdkMsg> {
      let first = true;
      for await (const m of input) {
        log.push(`${name} ← ${String(m.message.content)}`);
        if (first) yield { type: 'system', subtype: 'init', session_id: `c-${name}`, tools: [], mcp_servers: [], model: 'm', permissionMode: 'default' } as SdkMsg;
        first = false;
        yield { type: 'assistant', message: { id: `a-${name}`, content: [{ type: 'text', text: 'ок' }] } } as SdkMsg;
        if (opts.hold) await new Promise<void>((r) => { release = r; });
        yield { type: 'result', subtype: 'success' } as SdkMsg;
      }
    }
    const g = run();
    return {
      [Symbol.asyncIterator]: () => g,
      interrupt: async () => { release?.(); },
      close: async () => { log.push(`close ${name}`); release?.(); await g.return(undefined); },
      initializationResult: () => sleep(opts.readyMs ?? 5).then(() => ({})),
    };
  };
}

/** Реестр: родитель p и (по желанию) воркер w под ним; воркер — hold (ход висит), если его запустят. */
function restored(ids: SavedSession[], limits: LiveLimits = {}, idleTimeoutMs = 0) {
  const log: string[] = [];
  const m = new SessionManager(idleTimeoutMs, limits);
  m.restore(ids, (sid) => cli(log, sid, { hold: sid === 'w' }));
  return { m, log };
}
const saved = (id: string, parent?: string): SavedSession => ({ id, name: id, claudeSessionId: `c-${id}`, cwd: '/tmp', lastSeq: -1, ...(parent ? { parentSessionId: parent, agentOf: 'delegate_to_agent' } : {}) });
/** Поднять сессию без хода и дождаться «готова». */
async function woken(m: SessionManager, id: string): Promise<void> {
  m.wake(id);
  await sleep(30);
  expect(m.get(id)?.state).toBe('idle');
}

describe('родитель не спит, пока есть дети — простой', () => {
  it('родитель с работающим ребёнком не гасится по таймеру простоя (перестоял несколько сроков); ребёнок dead — гасится обычным простоем, отсчёт с его завершения', async () => {
    const { m, log } = restored([saved('p'), saved('w', 'p')], {}, 80);
    await woken(m, 'p');
    await woken(m, 'w');
    m.send('w', 'долгий ход');
    await sleep(30);
    expect(m.get('w')?.state).toBe('working');
    await sleep(300); // почти четыре срока простоя — родитель жив
    expect(m.get('p')?.state).toBe('idle');
    expect(log).not.toContain('close p');
    await m.stop('w');
    expect(m.get('w')?.state).toBe('dead');
    await sleep(40); // меньше срока с момента завершения ребёнка — ещё жив
    expect(m.get('p')?.state).toBe('idle');
    await sleep(160); // срок прошёл — погашен
    expect(m.get('p')?.state).toBe('dead');
    expect(log).toContain('close p');
  });

  it('ребёнок dead (никогда не поднимался / упал) — родителя не держит: обычный простой', async () => {
    const { m } = restored([saved('p'), saved('w', 'p')], {}, 60);
    await woken(m, 'p');
    await sleep(200);
    expect(m.get('w')?.state).toBe('dead');
    expect(m.get('p')?.state).toBe('dead');
  });

  it('воркер заведён у уже простаивающего родителя: тикавший таймер снят, родитель жив, пока воркер работает; итог воркера обрабатывается тёплым процессом (сообщение — в тот же процесс)', async () => {
    const { m, log } = restored([saved('p')], {}, 80);
    await woken(m, 'p');
    await sleep(40); // таймер родителя тикает
    const w = m.create({ name: 'воркер', cwd: '/tmp', parentSessionId: 'p', agentOf: 'delegate_to_agent', factory: cli(log, 'w', { hold: true }) });
    m.send(w, 'ход');
    await sleep(30);
    expect(m.get(w)?.state).toBe('working');
    await sleep(250);
    expect(m.get('p')?.state).toBe('idle');
    expect(log).not.toContain('close p');
    // итог воркера — internal-репликой родителю: тот же процесс, без «start p» заново
    const starts = log.filter((l) => l === 'start p').length;
    m.send('p', '[воркер «воркер» · 1 с · ходов 1] готово', undefined, { internal: true });
    await sleep(40);
    expect(m.get('p')?.state).toBe('idle');
    expect(log.filter((l) => l === 'start p').length).toBe(starts);
    await m.stop(w);
    await sleep(200);
    expect(m.get('p')?.state).toBe('dead'); // детей не осталось — обычный простой с этого момента
  });

  it('настройка простоя на ходу (setIdleTimeout) родителя с живым ребёнком не касается', async () => {
    const { m } = restored([saved('p'), saved('w', 'p')], {}, 10_000);
    await woken(m, 'p');
    await woken(m, 'w');
    m.send('w', 'долгий ход');
    await sleep(30);
    m.setIdleTimeout(50);
    await sleep(200);
    expect(m.get('p')?.state).toBe('idle');
    m.setIdleTimeout(0);
    await m.stop('w');
  });

  it('архивный ребёнок не держит: родитель гасится по обычному простою с момента архива (сам ребёнок ещё жив — спокойный, свой срок не встал)', async () => {
    const { m } = restored([saved('p'), saved('w', 'p')], {}, 200);
    await woken(m, 'p');
    await woken(m, 'w'); // живой, спокойный — держит
    await sleep(120);
    expect(m.get('p')?.state).toBe('idle');
    expect(m.get('w')?.state).toBe('idle');
    m.setArchived('w', true);
    await sleep(100);
    expect(m.get('p')?.state).toBe('idle'); // меньше срока с момента архива
    await sleep(180);
    expect(m.get('p')?.state).toBe('dead');
  });

  it('удаление последнего ребёнка — простой родителя с этого момента', async () => {
    const { m } = restored([saved('p'), saved('w', 'p')], {}, 200);
    await woken(m, 'p');
    await woken(m, 'w');
    await sleep(120);
    expect(m.get('p')?.state).toBe('idle');
    expect(m.deleteSession('w')).toBe('ok');
    await sleep(100);
    expect(m.get('p')?.state).toBe('idle');
    await sleep(180);
    expect(m.get('p')?.state).toBe('dead');
  });
});

describe('родитель не спит, пока есть дети — лимит живых', () => {
  it('makeRoom не выбирает родителя с живым ребёнком: гасится другая простаивающая, даже если её трогали позже', async () => {
    const { m, log } = restored([saved('p'), saved('b'), saved('c')], { maxLive: 3 });
    await woken(m, 'p'); // тронута раньше всех — без правила гасить бы её
    await woken(m, 'b');
    const w = m.create({ name: 'воркер', cwd: '/tmp', parentSessionId: 'p', agentOf: 'delegate_to_agent', factory: cli(log, 'w', { hold: true }) });
    m.send(w, 'ход');
    await sleep(30);
    expect(m.liveCount()).toBe(3);
    expect(m.wake('c')).toBe('woken');
    await sleep(40);
    expect(m.get('b')?.state).toBe('dead');
    expect(m.get('p')?.state).toBe('idle');
    expect(m.get(w)?.state).toBe('working');
    expect(m.get('c')?.state).toBe('idle');
    await m.stop(w);
  });

  it('гасить некого, кроме родителя с детьми, — limit (его не трогаем даже ради места)', async () => {
    const { m, log } = restored([saved('p'), saved('b')], { maxLive: 2 });
    await woken(m, 'p');
    const w = m.create({ name: 'воркер', cwd: '/tmp', parentSessionId: 'p', agentOf: 'delegate_to_agent', factory: cli(log, 'w', { hold: true }) });
    m.send(w, 'ход');
    await sleep(30);
    expect(m.liveCount()).toBe(2);
    expect(m.wake('b')).toBe('limit');
    expect(m.get('p')?.state).toBe('idle');
    await m.stop(w);
  });
});
