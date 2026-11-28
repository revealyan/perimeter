import { describe, expect, it } from 'vitest';
import { compactOptions, effectiveLabel, inheritedLabel, sourceLabel, withModelWindow } from './compactWindow';

describe('окно автокомпакта: варианты и подписи', () => {
  it('первый вариант — наследуемый (с чьим окном), затем шаги 200K…800K; нестандартное текущее — на своём месте', () => {
    expect(compactOptions(undefined, 'как у Claude Code').map((o) => o.label)).toEqual(['как у Claude Code', '200K', '300K', '400K', '500K', '600K', '800K']);
    expect(compactOptions(450_000, 'как у модели (400K)').map((o) => o.value)).toEqual([null, 200_000, 300_000, 400_000, 450_000, 500_000, 600_000, 800_000]);
  });

  it('чей уровень выше: у модели и у аккаунта — с окном, у Claude Code — без', () => {
    expect(inheritedLabel({ source: 'model', window: 400_000 })).toBe('как у модели (400K)');
    expect(inheritedLabel({ source: 'account', window: 300_000 })).toBe('как у аккаунта (300K)');
    expect(inheritedLabel({ source: 'claude' })).toBe('как у Claude Code');
  });

  it('действующее окно одной строкой — чьё оно', () => {
    expect(effectiveLabel(undefined)).toBe('решает Claude Code');
    expect(sourceLabel({ source: 'model', window: 400_000 })).toBe('задано у модели');
    expect(sourceLabel(undefined)).toBe('решает Claude Code');
    expect(effectiveLabel({ source: 'session', window: 500_000 })).toBe('500K — задано у сессии');
    expect(effectiveLabel({ source: 'model', window: 400_000 })).toBe('400K — задано у модели');
    expect(effectiveLabel({ source: 'account', window: 300_000 })).toBe('300K — задано у аккаунта');
    expect(effectiveLabel({ source: 'claude' })).toBe('решает Claude Code — сжатие у края окна модели');
  });

  it('карта «модель → окно»: задать, поменять, убрать; чужие записи на месте', () => {
    let m = withModelWindow(undefined, 'glm-5.4', 400_000);
    expect(m).toEqual({ 'glm-5.4': 400_000 });
    m = withModelWindow(m, 'glm-5.3', 300_000);
    m = withModelWindow(m, 'glm-5.4', 600_000);
    expect(m).toEqual({ 'glm-5.4': 600_000, 'glm-5.3': 300_000 });
    m = withModelWindow(m, 'glm-5.4', null);
    expect(m).toEqual({ 'glm-5.3': 300_000 });
    expect(withModelWindow(m, 'glm-5.3', null)).toEqual({});
  });
});
