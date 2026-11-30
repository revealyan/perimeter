import { describe, expect, it } from 'vitest';
import { STEPS, initialSteps, markStep, stepNumber, stepOfLine } from './serverSteps';

describe('план «Новый сервер» по журналу установщика', () => {
  it('строки журнала → шаг; служебные строки — не шаг', () => {
    expect(stepOfLine('пользователя perimeter нет — создаю')).toBe('user');
    expect(stepOfLine('ставлю пакеты: git chromium xvfb')).toBe('packages');
    expect(stepOfLine('готово: supervisor 0.2.22 отвечает на 127.0.0.1:8790')).toBe('supervisor');
    expect(stepOfLine('➜ perimeter-server.sh 0.2.22')).toBeNull();
  });
  it('идущий шаг закрывает предыдущие и не трогает последующие', () => {
    const s = markStep(initialSteps(), 'packages');
    expect(s).toMatchObject({ key: 'wait', user: 'done', packages: 'run', supervisor: 'wait' });
    expect(markStep(s, 'user')).toMatchObject({ user: 'run', packages: 'run' });
  });
  it('номер шага: первый идущий, иначе первый ждущий; всё готово — длина плана', () => {
    expect(stepNumber(initialSteps())).toBe(1);
    expect(stepNumber(markStep(initialSteps(), 'supervisor'))).toBe(4);
    const all = Object.fromEntries(STEPS.map((s) => [s.id, 'done'])) as Record<(typeof STEPS)[number]['id'], 'done'>;
    expect(stepNumber(all)).toBe(STEPS.length);
  });
});
