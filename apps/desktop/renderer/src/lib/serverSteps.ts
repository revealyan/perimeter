// «Новый сервер» («Смесь», экран 10): план из шести шагов и как по журналу установщика понять, какой идёт.
// Чистые функции без React.
export const STEPS = [
  { id: 'key', title: 'Ключ приложения', detail: 'кладётся в authorized_keys, пароль больше не нужен' },
  { id: 'user', title: 'Пользователь службы', detail: 'perimeter, без sudo, linger включен' },
  { id: 'packages', title: 'Пакеты', detail: 'git · build-essential · chromium · xvfb · docker.io' },
  { id: 'supervisor', title: 'Supervisor и служба', detail: 'perimeter.service · порт 8790 на loopback' },
  { id: 'docker', title: 'Docker для агентов', detail: 'rootless под пользователем службы' },
  { id: 'account', title: 'Аккаунт', detail: 'вход в Claude Code с этого компьютера одной кнопкой' },
] as const;
export type StepId = (typeof STEPS)[number]['id'];
export type StepState = 'wait' | 'run' | 'done';

export const initialSteps = (): Record<StepId, StepState> => ({ key: 'wait', user: 'wait', packages: 'wait', supervisor: 'wait', docker: 'wait', account: 'wait' });

/** Какой шаг идёт по строке журнала установщика (вывод perimeter-server.sh); null — служебная строка. */
export function stepOfLine(line: string): StepId | null {
  if (/пользовател|linger|loginctl/i.test(line)) return 'user';
  if (/apt|пакет|chromium|xvfb|\bgit\b|устанавл/i.test(line)) return 'packages';
  if (/supervisor|служб|юнит|systemd|отвеч/i.test(line)) return 'supervisor';
  return null;
}

/** Шаг идёт; все предыдущие после ключа (его отметает подключение, не установщик) — готовые: установщик не возвращается назад. */
export function markStep(states: Record<StepId, StepState>, id: StepId): Record<StepId, StepState> {
  const order = STEPS.map((s) => s.id);
  const next = { ...states };
  for (const k of order.slice(1, order.indexOf(id))) next[k] = 'done';
  next[id] = 'run';
  return next;
}

/** Номер шага для строки «Шаг N из 6»: первый идущий, иначе первый ждущий; все готовы — длина плана. */
export function stepNumber(states: Record<StepId, StepState>): number {
  const run = STEPS.find((s) => states[s.id] === 'run') ?? STEPS.find((s) => states[s.id] === 'wait');
  return run ? STEPS.findIndex((s) => s.id === run.id) + 1 : STEPS.length;
}
