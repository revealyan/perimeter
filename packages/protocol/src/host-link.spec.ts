// Схемы канала «хост движков ↔ хаб» (host-link.ts): записи потока по номеру источника, рукопожатие и команды, панель
// с потоком (Э3-2, Э3-3): hub.command.client (подписчик), host.panel {client, frame, reliable?} — только события панелей v1 (seq 0,
// без sessionId), hub.detach {client}, hub.hello.hubId (воплощение хаба). Чужие поля отбрасываются, чужой тип — не кадр.
import { describe, expect, it } from 'vitest';
import { eventTermExit, eventTermOutput } from './frames.js';
import { HOST_BATCH_MAX, HOST_LINK_ERRORS, hostLinkFrameSchema, hostPanelEventSchema, hostRecordSchema, type HostLinkFrame } from './host-link.js';

const ts = 1794300000000;
const ok = (f: unknown): HostLinkFrame => hostLinkFrameSchema.parse(f);
const bad = (f: unknown): boolean => !hostLinkFrameSchema.safeParse(f).success;

describe('канал хост↔хаб: записи потока', () => {
  it('e/d/u/q/m/gap/x — с положительным n; e — любой объект, d — kind из списка; без n или n = 0 — не запись', () => {
    for (const r of [
      { n: 1, k: 'e', draft: { type: 'event:turn.result' } },
      { n: 2, k: 'd', kind: 'text', text: 'привет' },
      { n: 3, k: 'd', kind: 'input_json', text: '{', tool: 'Edit' },
      { n: 4, k: 'u', text: 'реплика' },
      { n: 5, k: 'q', ref: 4, status: 'sent' },
      { n: 6, k: 'gap' },
      { n: 7, k: 'x' },
    ]) expect(hostRecordSchema.safeParse(r).success, JSON.stringify(r)).toBe(true);
    for (const r of [{ k: 'e', draft: {} }, { n: 0, k: 'gap' }, { n: 1 }, { n: 1, k: 'd', kind: 'nope', text: '' }, { n: 1, k: 'zzz' }]) expect(hostRecordSchema.safeParse(r).success, JSON.stringify(r)).toBe(false);
    expect(hostRecordSchema.safeParse({ n: 8, k: 'm', session: { id: '4265f11d-e860-47ad-9b54-306e22e68390', name: 'y', state: 'idle', needs: null } }).success).toBe(true);
    expect(hostRecordSchema.safeParse({ n: 8, k: 'm', session: { id: 'не-uuid', name: 'y', state: 'idle', needs: null } }).success).toBe(false);
  });
});

describe('канал хост↔хаб: кадры', () => {
  it('рукопожатие: hub.hello с токеном и версией, hubId необязателен (старый хаб); host.attach с сессиями; hub.resume курсорами', () => {
    expect(ok({ v: 1, ts, type: 'hub.hello', token: 't', version: '1' })).toMatchObject({ type: 'hub.hello', token: 't', version: '1' });
    expect(ok({ v: 1, ts, type: 'hub.hello', token: 't', version: '1', hubId: 'a1b2c3' })).toMatchObject({ hubId: 'a1b2c3' });
    expect(bad({ v: 1, ts, type: 'hub.hello', token: 't' })).toBe(true);
    expect(bad({ v: 1, ts, type: 'hub.hello', token: 't', version: '1', hubId: '' })).toBe(true);
    const session = { id: '4265f11d-e860-47ad-9b54-306e22e68390', name: 's', state: 'idle', needs: null };
    expect(ok({ v: 1, ts, type: 'host.attach', hostId: 'h', version: '1', sessions: [{ session, buffered: 3 }], features: ['panels'] })).toMatchObject({ hostId: 'h', features: ['panels'], sessions: [{ buffered: 3 }] });
    expect(ok({ v: 1, ts, type: 'hub.resume', cursors: { s1: 5 } })).toEqual({ v: 1, ts, type: 'hub.resume', cursors: { s1: 5 } });
    expect(ok({ v: 1, ts, type: 'hub.ack', sessionId: 's1', n: 5 })).toMatchObject({ type: 'hub.ack', n: 5 });
    const batch = ok({ v: 1, ts, type: 'host.batch', sessionId: 's1', live: true, items: [{ n: 1, k: 'gap' }] });
    expect(batch.type === 'host.batch' && batch.items[0]!.k).toBe('gap');
  });

  it('пул тёплых процессов (ЭП-6): host.attach с pool — добавка (без неё — как раньше); host.pool {pool} — отдельный кадр; битный pool — кадр мимо', () => {
    const attach = ok({ v: 1, ts, type: 'host.attach', hostId: 'h', version: '1', sessions: [], pool: { warm: 1, target: 2 } });
    expect(attach.type === 'host.attach' && attach.pool).toEqual({ warm: 1, target: 2 });
    const plain = ok({ v: 1, ts, type: 'host.attach', hostId: 'h', version: '1', sessions: [] });
    expect(plain.type === 'host.attach' && plain.pool).toBeUndefined();
    expect(ok({ v: 1, ts, type: 'host.pool', pool: { warm: 0, target: 2 } })).toEqual({ v: 1, ts, type: 'host.pool', pool: { warm: 0, target: 2 } });
    expect(bad({ v: 1, ts, type: 'host.pool', pool: { warm: 'x', target: 2 } })).toBe(true);
    expect(bad({ v: 1, ts, type: 'host.pool' })).toBe(true);
    expect(bad({ v: 1, ts, type: 'host.attach', hostId: 'h', version: '1', sessions: [], pool: { warm: 'x', target: 2 } })).toBe(true);
  });

  it('настройки сервера (22.12): host.attach с settings — добавка (без неё — как раньше, старый хост); host.settings {settings} — отдельный кадр; битные — кадр мимо', () => {
    const settings = { idleTimeoutMs: 15 * 60_000, warmIdleMs: 600_000, warmMinFreeMb: 300, warmHeavyMb: 0 };
    const attach = ok({ v: 1, ts, type: 'host.attach', hostId: 'h', version: '1', sessions: [], settings });
    expect(attach.type === 'host.attach' && attach.settings).toEqual(settings);
    const plain = ok({ v: 1, ts, type: 'host.attach', hostId: 'h', version: '1', sessions: [] });
    expect(plain.type === 'host.attach' && plain.settings).toBeUndefined();
    expect(ok({ v: 1, ts, type: 'host.settings', settings })).toEqual({ v: 1, ts, type: 'host.settings', settings });
    expect(bad({ v: 1, ts, type: 'host.settings' })).toBe(true);
    expect(bad({ v: 1, ts, type: 'host.settings', settings: { idleTimeoutMs: -1 } })).toBe(true);
    expect(bad({ v: 1, ts, type: 'host.attach', hostId: 'h', version: '1', sessions: [], settings: { idleTimeoutMs: 24 * 60 * 60_000 + 1 } })).toBe(true);
  });

  it('команда и ответ: hub.command {id, frame} с необязательным client (подписчик панели); host.reply ok/err', () => {
    const cmd = ok({ v: 1, ts, type: 'hub.command', id: 'h1', frame: { type: 'cmd:term.open', sessionId: 'x', cols: 80, rows: 24 } });
    expect(cmd).toMatchObject({ type: 'hub.command', id: 'h1', frame: { type: 'cmd:term.open', cols: 80 } });
    expect(cmd.type === 'hub.command' ? cmd.client : 'есть').toBeUndefined();
    expect(ok({ v: 1, ts, type: 'hub.command', id: 'h1', frame: {}, client: 'c7' })).toMatchObject({ client: 'c7' });
    expect(bad({ v: 1, ts, type: 'hub.command', id: 'h1', frame: {}, client: '' })).toBe(true);
    expect(bad({ v: 1, ts, type: 'hub.command', id: 'h1' })).toBe(true); // без кадра
    expect(ok({ v: 1, ts, type: 'host.reply', id: 'h1', ok: true, data: { termId: 't' } })).toMatchObject({ ok: true, data: { termId: 't' } });
    expect(ok({ v: 1, ts, type: 'host.reply', id: 'h1', ok: false, code: 'TERM_NOT_FOUND', message: 'нет' })).toMatchObject({ ok: false, code: 'TERM_NOT_FOUND' });
    expect(bad({ v: 1, ts, type: 'host.reply', id: 'h1' })).toBe(true);
  });

  it('панель с потоком (Э3-2): host.panel {client, frame} — frame только событие панели v1 (term.output/exit, rb.*) с seq 0; hub.detach {client}; прочее в frame — не кадр', () => {
    const out = ok({ v: 1, ts, type: 'host.panel', client: 'c7', frame: { v: 1, ts, seq: 0, type: 'event:term.output', termId: 't1', data: 'привет' } });
    expect(out).toEqual({ v: 1, ts, type: 'host.panel', client: 'c7', frame: eventTermOutput.parse({ v: 1, ts, seq: 0, type: 'event:term.output', termId: 't1', data: 'привет' }) });
    expect(ok({ v: 1, ts, type: 'host.panel', client: 'c7', frame: { v: 1, ts, seq: 0, type: 'event:term.exit', termId: 't1', code: null } })).toMatchObject({ frame: { type: 'event:term.exit', code: null } });
    expect(ok({ v: 1, ts, type: 'host.panel', client: 'c7', frame: { v: 1, ts, seq: 0, type: 'event:rb.state', rbId: 'r', url: 'https://x', title: '', loading: false } })).toMatchObject({ frame: { type: 'event:rb.state' } });
    // Э3-3: кадр браузера по подтверждению — reliable: true (хаб его медленному клиенту не пропускает); не булево — не кадр
    expect(ok({ v: 1, ts, type: 'host.panel', client: 'c7', reliable: true, frame: { v: 1, ts, seq: 0, type: 'event:rb.frame', rbId: 'r', data: '/9j/', width: 640, height: 480 } })).toMatchObject({ reliable: true, frame: { type: 'event:rb.frame', width: 640 } });
    expect(bad({ v: 1, ts, type: 'host.panel', client: 'c7', reliable: 'yes', frame: { v: 1, ts, seq: 0, type: 'event:rb.exit', rbId: 'r' } })).toBe(true);
    // поток сессии, команда, ответ — не панель: кадр канала не разбирается
    for (const frame of [
      { v: 1, ts, seq: 3, type: 'event:term.output', termId: 't1', data: 'с номером' },
      { v: 1, ts, seq: 0, type: 'event:session.state', state: 'idle' },
      { v: 1, ts, seq: 0, type: 'event:feed.item', item: {} },
      { type: 'event:term.output', termId: 't1', data: 'без конверта' },
      { v: 1, ts, seq: 0, type: 'event:term.output', termId: 't1' },
    ]) expect(bad({ v: 1, ts, type: 'host.panel', client: 'c7', frame }), JSON.stringify(frame)).toBe(true);
    expect(bad({ v: 1, ts, type: 'host.panel', frame: { v: 1, ts, seq: 0, type: 'event:term.exit', termId: 't1', code: 0 } })).toBe(true);
    expect(hostPanelEventSchema.safeParse(eventTermExit.parse({ v: 1, ts, seq: 0, type: 'event:term.exit', termId: 't1', code: 0 })).success).toBe(true);
    expect(hostPanelEventSchema.safeParse(eventTermOutput.parse({ v: 1, ts, seq: 0, type: 'event:term.output', termId: 't1', data: 'ok' })).success).toBe(true);
    expect(hostPanelEventSchema.safeParse({ v: 1, ts, seq: 0, type: 'event:session.state', state: 'idle' }).success).toBe(false);
    expect(hostPanelEventSchema.safeParse({ v: 1, ts, seq: 1, type: 'event:term.output', termId: 't1', data: 'с номером' }).success).toBe(false); // в v1 номер любой ≥ 0 — здесь строго 0
    expect(ok({ v: 1, ts, type: 'hub.detach', client: 'c7' })).toEqual({ v: 1, ts, type: 'hub.detach', client: 'c7' });
    expect(bad({ v: 1, ts, type: 'hub.detach' })).toBe(true);
    expect(bad({ v: 1, ts, type: 'hub.detach', client: '' })).toBe(true);
  });

  it('константы: HOST_BATCH_MAX = 2000 (столько же вмещает host.batch), ошибки канала', () => {
    expect(HOST_BATCH_MAX).toBe(2000);
    expect(HOST_LINK_ERRORS).toEqual({ HOST_UNAVAILABLE: 'HOST_UNAVAILABLE', HOST_TIMEOUT: 'HOST_TIMEOUT' });
    expect(bad({ v: 2, ts, type: 'hub.detach', client: 'c' })).toBe(true);
    expect(bad({ v: 1, type: 'hub.detach', client: 'c' })).toBe(true);
  });
});
