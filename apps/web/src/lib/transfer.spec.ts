// Перенос сессии (этап 2, Э2-7) — чистая механика на фейковых сторонах: последовательность кадров (begin → read×N →
// import.begin → chunk×N → commit → release), байты и прогресс, eof, кусок по меньшему chunkMax, слова источника в
// import.begin, ошибки по кодам словами с именем стороны, PATCH_BASE_MISMATCH — предупреждение и повтор без патча,
// отказ по правам и возможности до первого кадра, отмена — release на источнике, ответы не той формы.
import { describe, expect, it } from 'vitest';
import { TRANSFER_CHUNK_MAX } from '@perimeter/protocol';
import { ClientError, type ClientFrame } from './client';
import { bytesOfBase64, bytesText, TransferError, transferErrorText, transferProgressText, transferSession, TRANSFER_BEGIN_TIMEOUT_MS, TRANSFER_CHUNK_TIMEOUT_MS, type TransferProgress, type TransferSide } from './transfer';

type Handler = (f: ClientFrame, o?: { timeoutMs?: number }) => ClientFrame | Promise<ClientFrame>;

/** Фейковая сторона: всё отправленное — в frames (с таймаутом), отвечает обработчиком; отказ — ClientError из обработчика. */
class Side implements TransferSide {
  readonly frames: Array<{ f: ClientFrame; o?: { timeoutMs?: number } }> = [];
  admin = true;
  features: string[] = ['subscribe', 'session.transfer'];
  constructor(readonly name: string, private handler: Handler) {}
  cmd = async (f: ClientFrame, o?: { timeoutMs?: number }): Promise<ClientFrame> => {
    this.frames.push({ f, ...(o ? { o } : {}) });
    return this.handler(f, o);
  };
  types = (): string[] => this.frames.map((x) => String(x.f['type']));
  of = (type: string): ClientFrame[] => this.frames.filter((x) => x.f['type'] === type).map((x) => x.f);
}

const sha = (n: number): string => n.toString(16).padStart(64, '0');
/** Источник с файлом из n байт: куски по chunkMax, eof на последнем; патч и untracked — по желанию. */
function source(n: number, o: { chunkMax?: number; patch?: string | null; untracked?: string[]; busy?: boolean } = {}): { side: Side; file: Buffer } {
  const file = Buffer.alloc(n);
  for (let i = 0; i < n; i++) file[i] = (i * 7 + 3) % 251;
  const chunkMax = o.chunkMax ?? TRANSFER_CHUNK_MAX;
  const side = new Side('Этот компьютер', (f) => {
    switch (f['type']) {
      case 'cmd:session.export.begin': {
        if (o.busy) throw new ClientError('SESSION_BUSY', 'SESSION_BUSY: сессия работает — дождитесь конца хода');
        return { ok: true, data: { handle: 'h-src', bytes: n, sha256: sha(n), headCommit: 'c0ffee', ...(o.patch ? { patch: o.patch } : {}), untracked: o.untracked ?? [], meta: { id: 's-1', name: 'Разбор', state: 'dead', needs: null, claudeSessionId: 'claude-1', cwd: '/src/proj', model: 'glm-5.4', permissionMode: 'acceptEdits', effort: 'high', archived: true, movedTo: 'Полигон' }, chunkMax } };
      }
      case 'cmd:session.export.read': {
        const offset = Number(f['offset']);
        const length = Math.min(Number(f['length'] ?? chunkMax), n - offset);
        const data = file.subarray(offset, offset + length).toString('base64');
        return { ok: true, data: { data, offset, bytes: n, eof: offset + length >= n } };
      }
      case 'cmd:session.export.release': return { ok: true, data: { released: true } };
      default: throw new ClientError('UNSUPPORTED', `UNSUPPORTED: ${String(f['type'])}`);
    }
  });
  return { side, file };
}

/** Цель: принимает куски строго по порядку (счётчик — по числу байт base64), commit — когда всё принято; отказы — по коду на шаге. */
function target(o: { chunkMax?: number; fail?: { type: string; code: string; times?: number; data?: unknown }; wrongReceived?: number } = {}): Side {
  let received = 0;
  let fails = o.fail?.times ?? 1;
  return new Side('Полигон', (f) => {
    if (o.fail && o.fail.type === f['type'] && fails > 0) {
      fails--;
      throw new ClientError(o.fail.code, `${o.fail.code}: сервер так сказал`, o.fail.data);
    }
    switch (f['type']) {
      case 'cmd:session.import.begin': received = 0; return { ok: true, data: { handle: 'h-dst', chunkMax: o.chunkMax ?? TRANSFER_CHUNK_MAX } };
      case 'cmd:session.import.chunk': {
        received += bytesOfBase64(String(f['data']));
        return { ok: true, data: { received: o.wrongReceived ?? received } };
      }
      case 'cmd:session.import.commit': return { ok: true, data: { sessionId: 'new-1', session: { id: 'new-1', name: 'Разбор', state: 'dead', needs: null, movedFrom: 'Этот компьютер' } } };
      default: throw new ClientError('UNSUPPORTED', `UNSUPPORTED: ${String(f['type'])}`);
    }
  });
}

const run = (from: TransferSide, to: TransferSide, extra: Partial<Parameters<typeof transferSession>[0]> = {}) => {
  const progress: TransferProgress[] = [];
  const p = transferSession({ from, to, sessionId: 's-1', target: {}, onProgress: (x) => progress.push(x), ...extra });
  return { p, progress };
};
/** Ожидаем отказ: промис должен отвергнуться — иначе тест провален. */
const refuse = (p: Promise<unknown>): Promise<TransferError> => p.then(() => { throw new Error('ожидался отказ, а перенос удался'); }, (e: unknown) => e as TransferError);

describe('transferSession — кадры, байты, прогресс', () => {
  it('begin → read×N (по chunkMax) → import.begin словами источника → chunk×N → commit → release; куски склеиваются в файл источника', async () => {
    const n = 2 * TRANSFER_CHUNK_MAX + 1000;
    const { side: from, file } = source(n, { patch: 'diff --git a/x', untracked: ['new.txt'] });
    const to = target();
    const { p, progress } = run(from, to, { target: { projectId: 'p-demo', model: 'glm-5.4' } });
    const r = await p;
    expect(from.types()).toEqual(['cmd:session.export.begin', 'cmd:session.export.read', 'cmd:session.export.read', 'cmd:session.export.read', 'cmd:session.export.release']);
    expect(to.types()).toEqual(['cmd:session.import.begin', 'cmd:session.import.chunk', 'cmd:session.import.chunk', 'cmd:session.import.chunk', 'cmd:session.import.commit']);
    // export.begin: метка цели — в to; ручка источника отпущена после commit
    expect(from.of('cmd:session.export.begin')[0]).toMatchObject({ type: 'cmd:session.export.begin', sessionId: 's-1', to: 'Полигон' });
    expect(from.of('cmd:session.export.release')[0]).toMatchObject({ handle: 'h-src' });
    // чтения: offset растёт по размеру куска, length — chunkMax источника, последний — остаток
    const reads = from.of('cmd:session.export.read');
    expect(reads.map((x) => [x['offset'], x['length']])).toEqual([[0, TRANSFER_CHUNK_MAX], [TRANSFER_CHUNK_MAX, TRANSFER_CHUNK_MAX], [2 * TRANSFER_CHUNK_MAX, 1000]]);
    // куски — те же base64, что отдал источник, по порядку; склеиваются в исходный файл
    const sent = to.of('cmd:session.import.chunk').map((x) => x['data']);
    expect(sent).toEqual(reads.map((_, i) => file.subarray(i * TRANSFER_CHUNK_MAX, Math.min(n, (i + 1) * TRANSFER_CHUNK_MAX)).toString('base64')));
    expect(Buffer.concat(sent.map((s) => Buffer.from(String(s), 'base64'))).equals(file)).toBe(true);
    expect(to.of('cmd:session.import.chunk').every((x) => x['handle'] === 'h-dst')).toBe(true);
    // import.begin: имя и claudeSessionId — из meta источника, проект и модель — выбор на цели, режим и усилие — источника, патч с базой и untracked, movedFrom — метка источника
    expect(to.of('cmd:session.import.begin')[0]).toEqual({
      type: 'cmd:session.import.begin', name: 'Разбор', claudeSessionId: 'claude-1', bytes: n, sha256: sha(n), projectId: 'p-demo', model: 'glm-5.4',
      permissionMode: 'acceptEdits', effort: 'high', patch: 'diff --git a/x', baseCommit: 'c0ffee', untracked: ['new.txt'], movedFrom: 'Этот компьютер',
    });
    expect(to.of('cmd:session.import.commit')[0]).toEqual({ type: 'cmd:session.import.commit', handle: 'h-dst' });
    // прогресс: этапы и байты (export 0/0, каждый кусок — read после чтения и write после приёма, commit в конце)
    expect(progress).toEqual([
      { phase: 'export', bytes: 0, total: 0 },
      { phase: 'read', bytes: TRANSFER_CHUNK_MAX, total: n }, { phase: 'write', bytes: TRANSFER_CHUNK_MAX, total: n },
      { phase: 'read', bytes: 2 * TRANSFER_CHUNK_MAX, total: n }, { phase: 'write', bytes: 2 * TRANSFER_CHUNK_MAX, total: n },
      { phase: 'read', bytes: n, total: n }, { phase: 'write', bytes: n, total: n },
      { phase: 'commit', bytes: n, total: n },
    ]);
    // итог: id и сводка с цели, байты, предупреждение о новых файлах вне git
    expect(r).toMatchObject({ sessionId: 'new-1', bytes: n, withoutPatch: false, session: { id: 'new-1', state: 'dead', movedFrom: 'Этот компьютер' } });
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain('new.txt');
    // таймауты: начало и commit — минуты, куски — обычная команда с запасом
    expect(from.frames[0]!.o?.timeoutMs).toBe(TRANSFER_BEGIN_TIMEOUT_MS);
    expect(from.frames[1]!.o?.timeoutMs).toBe(TRANSFER_CHUNK_TIMEOUT_MS);
    expect(to.frames.at(-1)!.o?.timeoutMs).toBe(TRANSFER_BEGIN_TIMEOUT_MS);
  });

  it('eof приходит с последним куском; кусок — по меньшему chunkMax сторон; без проекта/модели на цели — полей нет; без правок — патча нет', async () => {
    const n = 100_000;
    const { side: from, file } = source(n);
    const to = target({ chunkMax: 30_000 });
    const r = await run(from, to).p;
    const reads = from.of('cmd:session.export.read');
    expect(reads.map((x) => x['length'])).toEqual([30_000, 30_000, 30_000, 10_000]);
    expect(reads).toHaveLength(4);
    expect(to.of('cmd:session.import.chunk')).toHaveLength(4);
    const sent = to.of('cmd:session.import.chunk').map((x) => String(x['data']));
    expect(Buffer.concat(sent.map((s) => Buffer.from(s, 'base64'))).equals(file)).toBe(true);
    const begin = to.of('cmd:session.import.begin')[0]!;
    expect(begin).not.toHaveProperty('projectId');
    expect(begin).not.toHaveProperty('model');
    expect(begin).not.toHaveProperty('profile');
    expect(begin).not.toHaveProperty('patch');
    expect(begin).not.toHaveProperty('baseCommit');
    expect(begin).not.toHaveProperty('untracked');
    expect(begin).toMatchObject({ permissionMode: 'acceptEdits', effort: 'high', movedFrom: 'Этот компьютер' });
    expect(r.warnings).toEqual([]);
    expect(from.types().at(-1)).toBe('cmd:session.export.release');
  });

  it('профиль и модель — только по выбору на цели (мета источника их не навязывает: на цели может не быть); выбор на цели сильнее слов источника', async () => {
    const { side: from } = source(10);
    const to = target({ chunkMax: 64 });
    await run(from, to, { target: { projectId: 'p-x', profile: 'zai2', model: 'm2', permissionMode: 'plan', effort: 'low' } }).p;
    const begin = to.of('cmd:session.import.begin')[0]!;
    expect(begin).toMatchObject({ projectId: 'p-x', profile: 'zai2', model: 'm2', permissionMode: 'plan', effort: 'low' });
    const to2 = target();
    await run(from, to2, { target: { profile: 'acc' } }).p;
    const b2 = to2.of('cmd:session.import.begin')[0]!;
    expect(b2).toMatchObject({ profile: 'acc' });
    expect(b2).not.toHaveProperty('model');
  });

  it('файл в один байт: один кусок, eof сразу', async () => {
    const { side: from } = source(1);
    const to = target();
    const r = await run(from, to).p;
    expect(from.types()).toEqual(['cmd:session.export.begin', 'cmd:session.export.read', 'cmd:session.export.release']);
    expect(to.types()).toEqual(['cmd:session.import.begin', 'cmd:session.import.chunk', 'cmd:session.import.commit']);
    expect(r.bytes).toBe(1);
  });
});

describe('transferSession — ошибки словами', () => {
  it('SESSION_BUSY на источнике: слова «дождитесь конца хода», ни одного кадра цели, release не нужен (ручки нет)', async () => {
    const { side: from } = source(10, { busy: true });
    const to = target();
    const e = await refuse(run(from, to).p);
    expect(e).toBeInstanceOf(TransferError);
    expect((e as TransferError).code).toBe('SESSION_BUSY');
    expect((e as TransferError).side).toBe('from');
    expect((e as TransferError).message).toBe('Сессия работает — дождитесь конца хода и перенесите снова.');
    expect(from.types()).toEqual(['cmd:session.export.begin']);
    expect(to.types()).toEqual([]);
  });

  it('UNKNOWN_PROFILE на import.begin: слова с именем цели; ручка источника отпущена', async () => {
    const { side: from } = source(500);
    const to = target({ fail: { type: 'cmd:session.import.begin', code: 'UNKNOWN_PROFILE' } });
    const e = await refuse(run(from, to, { target: { profile: 'nope' } }).p);
    expect((e as TransferError).code).toBe('UNKNOWN_PROFILE');
    expect((e as TransferError).message).toBe('Такого профиля нет на цели «Полигон» — выберите другой или оставьте профиль по умолчанию.');
    expect((e as TransferError).detail).toBe('сервер так сказал');
    expect(from.types()).toEqual(['cmd:session.export.begin', 'cmd:session.export.release']);
    expect(to.types()).toEqual(['cmd:session.import.begin']);
    expect(transferErrorText(e)).toBe((e as TransferError).message);
  });

  it('SHA256_MISMATCH на commit: слова про битый файл, куски ушли, release на источнике', async () => {
    const { side: from } = source(1000);
    const to = target({ fail: { type: 'cmd:session.import.commit', code: 'SHA256_MISMATCH' } });
    const e = await refuse(run(from, to).p);
    expect(e.code).toBe('SHA256_MISMATCH');
    expect(e.message).toBe('Транскрипт пришёл на цели «Полигон» битым (контрольная сумма не сошлась) — повторите перенос.');
    expect(e.side).toBe('to');
    expect(to.types()).toEqual(['cmd:session.import.begin', 'cmd:session.import.chunk', 'cmd:session.import.commit']);
    expect(from.types().at(-1)).toBe('cmd:session.export.release');
  });

  it('счётчик цели не сошлся с отправленным — SIZE_MISMATCH словами, перенос остановлен', async () => {
    const { side: from } = source(1000);
    const to = target({ wrongReceived: 999 });
    const e = await refuse(run(from, to).p);
    expect(e.code).toBe('SIZE_MISMATCH');
    expect(e.message).toContain('Цель приняла');
    expect(to.types()).not.toContain('cmd:session.import.commit');
    expect(from.types().at(-1)).toBe('cmd:session.export.release');
  });

  it('источник отдал меньше заявленного (eof раньше) — слова; пустой кусок — слова; ответ не той формы — слова', async () => {
    const short = new Side('Этот компьютер', (f) => {
      if (f['type'] === 'cmd:session.export.begin') return { ok: true, data: { handle: 'h', bytes: 100, sha256: sha(100), headCommit: null, untracked: [], meta: { name: 'x', claudeSessionId: 'c' }, chunkMax: 64 } };
      if (f['type'] === 'cmd:session.export.read') return { ok: true, data: { data: Buffer.alloc(50).toString('base64'), offset: 0, bytes: 100, eof: true } };
      if (f['type'] === 'cmd:session.export.release') return { ok: true, data: { released: true } };
      throw new ClientError('UNSUPPORTED', 'x');
    });
    const e = await refuse(run(short, target()).p);
    expect(e.code).toBe('SIZE_MISMATCH');
    expect(e.message).toContain('файл изменился');
    const empty = new Side('Этот компьютер', (f) => {
      if (f['type'] === 'cmd:session.export.begin') return { ok: true, data: { handle: 'h', bytes: 100, sha256: sha(100), headCommit: null, untracked: [], meta: { name: 'x', claudeSessionId: 'c' }, chunkMax: 64 } };
      if (f['type'] === 'cmd:session.export.read') return { ok: true, data: { data: '', offset: 0, bytes: 100, eof: false } };
      return { ok: true, data: {} };
    });
    const e2 = await refuse(run(empty, target()).p);
    expect(e2.code).toBe('BAD_REPLY');
    expect(e2.message).toContain('пустой кусок');
    const broken = new Side('Этот компьютер', (f) => (f['type'] === 'cmd:session.export.begin' ? { ok: true, data: { bytes: 100, sha256: sha(100), meta: { name: 'x', claudeSessionId: 'c' } } } : { ok: true, data: {} }));
    const e3 = await refuse(run(broken, target()).p);
    expect(e3.code).toBe('BAD_REPLY');
    expect(e3.message).toBe('Ответ источника «Этот компьютер» не той формы: нет ручки, размера, суммы или слов сессии');
    // commit без сессии — тоже не той формы, уже с именем цели
    const noSession = new Side('Полигон', (f) => (f['type'] === 'cmd:session.import.begin' ? { ok: true, data: { handle: 'i', chunkMax: 64 } } : { ok: true, data: { received: 10 } }));
    const e4 = await refuse(run(source(10).side, noSession).p);
    expect(e4.code).toBe('BAD_REPLY');
    expect(e4.message).toBe('Ответ цели «Полигон» не той формы: нет перенесённой сессии');
  });

  it('транспорт: TIMEOUT и CLOSED — слова со стороной; POST-отказ не по коду — как есть', async () => {
    const slow = new Side('Полигон', (f) => { if (f['type'] === 'cmd:project.list') throw new ClientError('TIMEOUT', 'TIMEOUT: сервер не ответил'); throw new ClientError('CLOSED', 'CLOSED: соединение оборвалось'); });
    const e = await refuse(run(source(10).side, slow).p);
    expect(e.code).toBe('CLOSED');
    expect(e.message).toBe('Соединение с целью «Полигон» оборвалось — попробуйте ещё раз.');
    const slowFrom = new Side('Этот компьютер', () => { throw new ClientError('TIMEOUT', 'TIMEOUT: x'); });
    const e2 = await refuse(run(slowFrom, target()).p);
    expect(e2.code).toBe('TIMEOUT');
    expect(e2.message).toBe('Источник «Этот компьютер» не ответил вовремя — связь медленная. Попробуйте ещё раз.');
    const weird = new Side('Полигон', () => { throw new Error('boom'); });
    const e3 = await refuse(run(source(10).side, weird).p);
    expect(e3.message).toBe('Не получилось отправить на цели «Полигон»: boom.');
    expect(transferErrorText(new Error('x'))).toBe('x');
    expect(transferErrorText(Object.assign(new Error('stop'), { name: 'AbortError' }))).toBe('Перенос отменён.');
  });
});

describe('transferSession — патч правок', () => {
  it('PATCH_BASE_MISMATCH на цели: предупреждение, повтор без патча и базы — сессия перенесена', async () => {
    const { side: from } = source(300_000, { patch: 'diff', untracked: [] });
    const to = target({ fail: { type: 'cmd:session.import.begin', code: 'PATCH_BASE_MISMATCH', times: 1 } });
    const r = await run(from, to).p;
    // первый проход остановился на import.begin (кусков не было), второй — целиком: 3 куска по 128 КБ и commit
    expect(to.types()).toEqual(['cmd:session.import.begin', 'cmd:session.import.begin', 'cmd:session.import.chunk', 'cmd:session.import.chunk', 'cmd:session.import.chunk', 'cmd:session.import.commit']);
    const [first, second] = to.of('cmd:session.import.begin');
    expect(first).toMatchObject({ patch: 'diff', baseCommit: 'c0ffee' });
    expect(second).not.toHaveProperty('patch');
    expect(second).not.toHaveProperty('baseCommit');
    expect(second).toMatchObject({ name: 'Разбор', claudeSessionId: 'claude-1', movedFrom: 'Этот компьютер' });
    expect(r.withoutPatch).toBe(true);
    expect(r.warnings).toEqual(['Ветки разошлись (HEAD цели не совпал с базой правок источника): незакоммиченные правки не перенесены, сессия — перенесена.']);
    expect(r.sessionId).toBe('new-1');
    expect(r.bytes).toBe(300_000);
    // ручка источника читалась только во втором проходе, отпущена один раз
    expect(from.of('cmd:session.export.read')).toHaveLength(3);
    expect(from.of('cmd:session.export.release')).toHaveLength(1);
  });

  it('PATCH_FAILED на commit: то же — повтор без патча, в предупреждении — слова сервера', async () => {
    const { side: from } = source(100, { patch: 'diff' });
    const to = target({ fail: { type: 'cmd:session.import.commit', code: 'PATCH_FAILED', times: 1 } });
    const r = await run(from, to).p;
    expect(to.of('cmd:session.import.begin')).toHaveLength(2);
    expect(to.of('cmd:session.import.begin')[1]).not.toHaveProperty('patch');
    expect(r.withoutPatch).toBe(true);
    expect(r.warnings[0]).toBe('Незакоммиченные правки не перенесены (сервер так сказал), сессия — перенесена.');
  });

  it('патча не было — отказ цели не повторяется', async () => {
    const { side: from } = source(100);
    const to = target({ fail: { type: 'cmd:session.import.begin', code: 'PATCH_BASE_MISMATCH' } });
    const e = await refuse(run(from, to).p);
    expect(e.code).toBe('PATCH_BASE_MISMATCH');
    expect(to.types()).toEqual(['cmd:session.import.begin']);
  });

  it('patchOmitted и untracked — предупреждения в итоге', async () => {
    const big = new Side('Этот компьютер', (f) => {
      if (f['type'] === 'cmd:session.export.begin') return { ok: true, data: { handle: 'h', bytes: 3, sha256: sha(3), headCommit: null, patchOmitted: true, untracked: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], meta: { name: 'x', claudeSessionId: 'c' }, chunkMax: 64 } };
      if (f['type'] === 'cmd:session.export.read') return { ok: true, data: { data: Buffer.from('abc').toString('base64'), offset: 0, bytes: 3, eof: true } };
      return { ok: true, data: { released: true } };
    });
    const r = await run(big, target()).p;
    expect(r.warnings).toEqual(['Незакоммиченные правки тяжелее 12 МиБ — не поехали.', 'Новые файлы вне git не поехали (патчем их не возят): a, b, c, d, e и ещё 2.']);
    expect(r.withoutPatch).toBe(false);
  });
});

describe('transferSession — права, возможность, отмена', () => {
  it('нет права admin на источнике или цели — отказ до первого кадра, слова', async () => {
    const { side: from } = source(10);
    const to = target();
    const e = await refuse(run({ ...from, admin: false }, to).p);
    expect(e.code).toBe('NO_ADMIN');
    expect(e.message).toBe('Нужно право администратора на источнике «Этот компьютер» — перенос доступен из окна приложения.');
    const e2 = await refuse(run(from, { ...to, admin: false }).p);
    expect(e2.code).toBe('NO_ADMIN');
    expect(e2.message).toBe('Нужно право администратора на цели «Полигон» — перенос доступен из окна приложения.');
    expect(from.types()).toEqual([]);
    expect(to.types()).toEqual([]);
  });

  it('нет возможности session.transfer (старый v2) — отказ словами на той стороне', async () => {
    const { side: from } = source(10);
    const to = target();
    const e = await refuse(run({ ...from, features: ['subscribe'] }, to).p);
    expect(e.code).toBe('NO_TRANSFER');
    expect(e.message).toBe('Источник «Этот компьютер» не умеет перенос сессий (Perimeter v2 старой версии).');
    const e2 = await refuse(run(from, { ...to, features: [] }).p);
    expect(e2.message).toBe('Цель «Полигон» не умеет перенос сессий (Perimeter v2 старой версии).');
    expect(from.types()).toEqual([]);
  });

  it('отмена после первого куска: сразу Aborted словами, commit цели не ушёл, ручка источника отпущена', async () => {
    const n = 300_000;
    const { side: from } = source(n);
    const to = target();
    const ac = new AbortController();
    let writes = 0;
    const toHooked: TransferSide = { ...to, cmd: async (f, o) => { const r = await to.cmd(f, o); if (f['type'] === 'cmd:session.import.chunk' && ++writes === 1) ac.abort(); return r; } };
    const e = await refuse(run(from, toHooked, { signal: ac.signal }).p);
    expect(e.code).toBe('ABORTED');
    expect(e.message).toContain('Перенос отменён');
    expect(e.message).toContain('осталась в архиве');
    expect(from.of('cmd:session.export.read')).toHaveLength(1);
    expect(to.types()).toEqual(['cmd:session.import.begin', 'cmd:session.import.chunk']);
    expect(from.types().at(-1)).toBe('cmd:session.export.release');
    // отмена, пришедшая пока кусок читался: следующий кадр цели не уходит
    const ac2 = new AbortController();
    let reads = 0;
    const fromHooked: TransferSide = { ...from, cmd: async (f, o) => { const r = await from.cmd(f, o); if (f['type'] === 'cmd:session.export.read' && ++reads === 1) ac2.abort(); return r; } };
    const e2 = await refuse(run(fromHooked, to, { signal: ac2.signal }).p);
    expect(e2.code).toBe('ABORTED');
    expect(to.types().filter((t) => t === 'cmd:session.import.begin')).toHaveLength(2);
    expect(to.types().at(-1)).toBe('cmd:session.import.begin');
    expect(from.types().at(-1)).toBe('cmd:session.export.release');
  });

  it('отмена до начала — ни одного кадра', async () => {
    const { side: from } = source(10);
    const to = target();
    const ac = new AbortController();
    ac.abort();
    const e = await refuse(run(from, to, { signal: ac.signal }).p);
    expect(e.code).toBe('ABORTED');
    expect(from.types()).toEqual([]);
    expect(to.types()).toEqual([]);
  });
});

describe('тексты переноса', () => {
  it('байты и этапы с именами сред', () => {
    expect(bytesText(0)).toBe('0 байт');
    expect(bytesText(512)).toBe('512 байт');
    expect(bytesText(256 * 1024)).toBe('256 КБ');
    expect(bytesText(1_440 * 1024)).toBe('1,4 МБ');
    expect(bytesText(3 * 1024 ** 3)).toBe('3,00 ГБ');
    expect(transferProgressText({ phase: 'export', bytes: 0, total: 0 }, 'Этот компьютер', 'Полигон')).toBe('Готовлю на «Этот компьютер»…');
    expect(transferProgressText({ phase: 'read', bytes: 128 * 1024, total: 700 * 1024 }, 'Этот компьютер', 'Полигон')).toBe('Читаю с «Этот компьютер» · 128 КБ из 700 КБ');
    expect(transferProgressText({ phase: 'write', bytes: 700 * 1024, total: 700 * 1024 }, 'Этот компьютер', 'Полигон')).toBe('Пишу на «Полигон» · 700 КБ');
    expect(transferProgressText({ phase: 'write', bytes: 256 * 1024, total: 700 * 1024 }, 'A', 'B')).toBe('Пишу на «B» · 256 КБ из 700 КБ');
    expect(transferProgressText({ phase: 'commit', bytes: 1, total: 1 }, 'A', 'B')).toBe('Завожу сессию на «B»…');
    // байты больше total не показываем
    expect(transferProgressText({ phase: 'read', bytes: 800 * 1024, total: 700 * 1024 }, 'A', 'B')).toBe('Читаю с «A» · 700 КБ из 700 КБ');
    expect(bytesOfBase64('abcd')).toBe(3);
    expect(bytesOfBase64('abc=')).toBe(2);
    expect(bytesOfBase64('ab==')).toBe(1);
  });
});
