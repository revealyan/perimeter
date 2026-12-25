// Настройки сессии на лету (25.12): чистые функции выбора (модель сессии в списке аккаунта, усилия, режимы, патч для
// cmd:session.settings) и источник: sessionSettings шлёт кадр хабу и применяет ответ сводки в строку списка сразу;
// create новой сессии уносит усилие и режим.
import { describe, expect, it } from 'vitest';
import { baseModelId, busyForAccount, DEFAULT_PERMISSION_MODE, effortsFor, findModel, modeLabel, modelLabel, PERMISSION_MODES, profileModels, settingsErrorText, settingsPatch, effortLabel, profileLabel } from './sessionSettings';
import { LiveSource } from '../data/live';
import type { ProfileInfo } from './client';

const yan: ProfileInfo = { name: 'yan', displayName: 'Claude · подписка', model: 'sonnet', models: [{ id: 'claude-sonnet-5-5', efforts: ['low', 'medium', 'high'] }, { id: 'claude-opus-5-5', label: 'Opus', efforts: ['low', 'high'] }] };
const zai: ProfileInfo = { name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3', models: [{ id: 'glm-5.3' }, { id: 'glm-5.3-flash', efforts: ['low', 'high'] }], effortFallback: true };

describe('выбор модели и усилия', () => {
  it('findModel: полный id сессии → псевдоним списка и наоборот (сводка держит «sonnet», список — «claude-sonnet-5-5»); [1m] — окно, не часть id; нет — undefined', () => {
    expect(findModel(yan, 'sonnet')?.id).toBe('claude-sonnet-5-5');
    expect(findModel(yan, 'claude-sonnet-5-5[1m]')?.id).toBe('claude-sonnet-5-5');
    expect(findModel(yan, 'opus')?.id).toBe('claude-opus-5-5');
    expect(findModel(yan, 'gpt')).toBeUndefined();
    expect(findModel(undefined, 'sonnet')).toBeUndefined();
    expect(baseModelId('glm-5.3[1M]')).toBe('glm-5.3');
  });
  it('profileModels: список аккаунта; нет списка — модель по умолчанию и обычные имена; effortsFor: уровни модели по порядку, без сведений — стандартные только при effortFallback, иначе пусто', () => {
    expect(profileModels(yan).map((m) => m.id)).toEqual(['claude-sonnet-5-5', 'claude-opus-5-5']);
    expect(profileModels({ name: 'x', model: 'foo' }).map((m) => m.id)).toEqual(['foo', 'sonnet', 'opus', 'haiku']);
    expect(effortsFor(yan, 'sonnet')).toEqual(['low', 'medium', 'high']);
    expect(effortsFor(yan, 'claude-opus-5-5')).toEqual(['low', 'high']);
    expect(effortsFor(zai, 'glm-5.3')).toEqual(['low', 'medium', 'high', 'xhigh', 'max']); // без сведений, но effortFallback — стандартные
    expect(effortsFor(zai, 'glm-5.3-flash')).toEqual(['low', 'high']);
    expect(effortsFor({ name: 'x', model: 'foo' }, 'foo')).toEqual([]); // подсказка без списка — усилия нет
    expect(effortsFor({ ...zai, effortFallback: false }, 'glm-5.3')).toEqual([]);
    expect(effortsFor(undefined, undefined)).toEqual([]);
  });
  it('подписи: модель — label списка, иначе id; усилие — словами, null — «по умолчанию»; режим — по списку, незнакомый — как есть', () => {
    expect(modelLabel(findModel(yan, 'opus'), 'claude-opus-5-5')).toBe('Opus');
    expect(modelLabel(undefined, 'sonnet')).toBe('sonnet');
    expect(modelLabel(undefined, '')).toBe('модель по умолчанию');
    expect(effortLabel('high')).toBe('высокое');
    expect(effortLabel(null)).toBe('по умолчанию');
    expect(modeLabel('acceptEdits')).toBe('Правки без спроса');
    expect(modeLabel('custom')).toBe('custom');
    expect(modeLabel(undefined)).toBe('—');
    expect(profileLabel({ name: 'yan', displayName: ' Claude ' })).toBe('Claude');
    expect(profileLabel({ name: 'yan' })).toBe('yan');
    expect(PERMISSION_MODES.map((m) => m.id)).toEqual(['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']);
    expect(DEFAULT_PERMISSION_MODE).toBe('acceptEdits');
    expect(busyForAccount('run')).toBe(true);
    expect(busyForAccount('wait')).toBe(true);
    expect(busyForAccount('idle')).toBe(false);
  });
});

describe('settingsPatch: что менять', () => {
  it('только разница: та же модель в другом написании ([1m]) — не меняется; усилие undefined — не трогаем, null — «по умолчанию»; режим сводки без поля — acceptEdits; совпало всё — null', () => {
    expect(settingsPatch({ profile: 'yan', model: 'sonnet', effort: 'high', permissionMode: 'default' }, { model: 'opus' })).toEqual({ model: 'opus' });
    expect(settingsPatch({ model: 'sonnet' }, { model: 'sonnet[1m]' })).toBeNull();
    expect(settingsPatch({ model: 'sonnet' }, { model: 'claude-opus-5-5', permissionMode: 'plan' })).toEqual({ model: 'claude-opus-5-5', permissionMode: 'plan' });
    expect(settingsPatch({ effort: 'high' }, { effort: null })).toEqual({ effort: null });
    expect(settingsPatch({ effort: 'high' }, { effort: 'high' })).toBeNull();
    expect(settingsPatch({}, { permissionMode: 'acceptEdits' })).toBeNull();
    expect(settingsPatch({ permissionMode: 'acceptEdits' }, { permissionMode: 'acceptEdits' })).toBeNull();
    expect(settingsPatch({}, { profile: 'zai' })).toEqual({ profile: 'zai' });
    expect(settingsPatch({ profile: 'yan' }, { profile: 'yan', effort: undefined })).toBeNull();
  });
  it('отказ хаба словами: BUSY при смене аккаунта — «между ходами… для новых сессий»; иначе — текст хоста без кода', () => {
    expect(settingsErrorText(new Error('BUSY: смена аккаунта возможна только между ходами (idle/dead)'), { profile: 'zai' })).toContain('для новых сессий');
    expect(settingsErrorText(new Error('EFFORT_UNSUPPORTED: усилие xhigh модели нет'), { effort: 'xhigh' })).toBe('Настройки сессии не применились: усилие xhigh модели нет');
    expect(settingsErrorText(new Error('BUSY: …'), { model: 'opus' })).not.toContain('для новых сессий');
  });
});

describe('источник: sessionSettings и create', () => {
  const sid = '11111111-1111-4111-8111-111111111111';
  function live(reply: Record<string, unknown> | Error) {
    const sent: Array<Record<string, unknown>> = [];
    const client = {
      cmd: async (f: Record<string, unknown>) => {
        sent.push(f);
        if (f['type'] === 'cmd:session.list') return { ok: true, data: { sessions: [{ id: sid, name: 's', state: 'idle', profile: 'yan', model: 'sonnet', permissionMode: 'default', effort: 'high' }] } };
        if (f['type'] === 'cmd:session.new') return { ok: true, data: { sessionId: sid } };
        if (f['type'] === 'cmd:session.settings') { if (reply instanceof Error) throw reply; return { ok: true, data: { session: reply } }; }
        return { ok: true, data: {} };
      },
      subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
    };
    const source = new LiveSource(client, { env: 'vps' });
    return { source, sent };
  }
  it('sessionSettings: кадр cmd:session.settings с sessionId и патчем без пустых полей; ответ сводки применяется в строку сразу (модель, режим, усилие)', async () => {
    const { source, sent } = live({ id: sid, state: 'idle', profile: 'yan', model: 'claude-opus-5-5', permissionMode: 'plan', effort: null });
    await source.start();
    const before = source.sessions[0]!;
    expect(before).toMatchObject({ profileId: 'yan', modelId: 'sonnet', permissionMode: 'default', effort: 'high', model: 'yan · sonnet' });
    const seen: string[] = [];
    const off = source.subscribe((c) => { if (c.rows) seen.push('rows'); });
    await source.sessionSettings(sid, { model: 'claude-opus-5-5', permissionMode: 'plan', effort: null });
    off();
    expect(sent.find((f) => f['type'] === 'cmd:session.settings')).toEqual({ type: 'cmd:session.settings', sessionId: sid, model: 'claude-opus-5-5', permissionMode: 'plan', effort: null });
    expect(source.sessions[0]).toMatchObject({ profileId: 'yan', modelId: 'claude-opus-5-5', model: 'yan · claude-opus-5-5', permissionMode: 'plan' });
    expect(source.sessions[0]!.effort).toBeUndefined();
    expect(seen).toContain('rows');
  });
  it('sessionSettings: отказ хоста — бросает (пульт покажет словами), строка не меняется', async () => {
    const { source } = live(new Error('BUSY: смена аккаунта возможна только между ходами (idle/dead)'));
    await source.start();
    await expect(source.sessionSettings(sid, { profile: 'zai' })).rejects.toThrow('BUSY');
    expect(source.sessions[0]!.profileId).toBe('yan');
  });
  it('create: усилие уходит в cmd:session.new (null/undefined — без поля), режим — так же', async () => {
    const { source, sent } = live({});
    await source.start();
    await source.create('привет', { model: 'opus', effort: 'high', permissionMode: 'plan' });
    expect(sent.find((f) => f['type'] === 'cmd:session.new')).toMatchObject({ model: 'opus', effort: 'high', permissionMode: 'plan' });
    await source.create('ещё', { effort: null });
    const frames = sent.filter((f) => f['type'] === 'cmd:session.new');
    expect(frames[1]).not.toHaveProperty('effort');
    expect(frames[1]).not.toHaveProperty('permissionMode');
  });
});
