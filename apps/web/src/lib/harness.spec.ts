// Э3-6: харнесы в пульте — выбор для новой сессии (harnessChoices/harnessLabel), пометки строк, ответ на карточку
// харнеса вариантом (pickDecisionId), отказ хоста словами.
import { describe, expect, it } from 'vitest';
import type { FeedPermission } from '../data/types';
import { harnessChoices, harnessLabel, HARNESS_FEATURE } from './liveUi';
import { harnessErrorText, pickDecisionId } from '../app/Console';

const list = [
  { id: 'claude', name: 'Claude Code', installed: true },
  { id: 'codex', name: 'Codex', installed: true, detail: 'из PERIMETER_CODEX_BIN' },
  { id: 'gemini', name: 'Gemini CLI', installed: false },
  { id: 'acp:opencode', name: 'OpenCode', installed: true },
];

describe('выбор харнеса и пометки', () => {
  it('harnessChoices — все харнесы сервера в его порядке, с установленностью и пояснением; harnessLabel — Claude пусто, незнакомый — id', () => {
    expect(harnessChoices(list)).toEqual([
      { id: 'claude', label: 'Claude Code', installed: true },
      { id: 'codex', label: 'Codex', installed: true, detail: 'из PERIMETER_CODEX_BIN' },
      { id: 'gemini', label: 'Gemini CLI', installed: false },
      { id: 'acp:opencode', label: 'OpenCode', installed: true },
    ]);
    expect(harnessLabel(null, list)).toBe('');
    expect(harnessLabel('claude', list)).toBe('');
    expect(harnessLabel('codex', list)).toBe('Codex');
    expect(harnessLabel('acp:unknown', list)).toBe('unknown');
    expect(HARNESS_FEATURE).toBe('harness');
  });

  it('pickDecisionId: у карточки с вариантами — явный id; allow/deny/always → первый разрешающий / отказной / «до конца сессии»; у Claude — только behavior', () => {
    const card: Pick<FeedPermission, 'options'> = { options: [{ id: 'accept', label: 'Разрешить' }, { id: 'acceptForSession', label: 'До конца сессии' }, { id: 'decline', label: 'Отклонить' }] };
    expect(pickDecisionId(card, 'acceptForSession')).toEqual({ behavior: 'allow', id: 'acceptForSession' });
    expect(pickDecisionId(card, 'decline')).toEqual({ behavior: 'deny', id: 'decline' });
    expect(pickDecisionId(card, 'allow')).toEqual({ behavior: 'allow', id: 'accept' });
    expect(pickDecisionId(card, 'always')).toEqual({ behavior: 'allow', id: 'acceptForSession' });
    expect(pickDecisionId(card, 'deny')).toEqual({ behavior: 'deny', id: 'decline' });
    const acp: Pick<FeedPermission, 'options'> = { options: [{ id: 'allow_once', label: 'Разрешить' }, { id: 'allow_always', label: 'Всегда разрешать' }, { id: 'reject_once', label: 'Отклонить' }, { id: 'reject_always', label: 'Всегда отклонять' }] };
    expect(pickDecisionId(acp, 'allow_always')).toEqual({ behavior: 'allow', id: 'allow_always' });
    expect(pickDecisionId(acp, 'deny')).toEqual({ behavior: 'deny', id: 'reject_once' });
    expect(pickDecisionId(acp, 'reject_always')).toEqual({ behavior: 'deny', id: 'reject_always' });
    expect(pickDecisionId({ options: undefined }, 'allow')).toEqual({ behavior: 'allow' });
    expect(pickDecisionId({}, 'deny')).toEqual({ behavior: 'deny' });
  });

  it('отказ хоста на session.new { harness } — словами, с именем харнеса; без харнеса — как «не отправилось»', () => {
    expect(harnessErrorText(new Error('HARNESS_UNAVAILABLE: Codex не найден: задайте PERIMETER_CODEX_BIN'), 'codex')).toBe('Сессия «codex» не завелась: Codex не найден: задайте PERIMETER_CODEX_BIN');
    expect(harnessErrorText(new Error('UNKNOWN_HARNESS: харнес «nope» серверу не известен'), 'nope')).toBe('Сессия «nope» не завелась: харнес «nope» серверу не известен');
    expect(harnessErrorText(new Error('INTERNAL: упало'), null)).toBe('Не отправилось: упало');
  });
});
