// Блок «Supervisor на сервере» (настройки подключения, АДР 004): что написать и какие кнопки показать по статусу
import { fmtBytes } from './toolFormat';
import { countOf } from './ru';
// установщика из main (perimeter-server.sh status). Обновление — только по кнопке (решение владельца 2026-11-13).

/** Статус от main (apps/desktop/main/server-install.mjs → parseStatus + planOf). */
export interface ServerStatus {
  ok: boolean;
  message?: string;
  appVersion?: string;
  /** install — нет установки (или служба из исходников), update — другая версия, ok — та же и отвечает, restart — та же, но не отвечает */
  plan?: 'install' | 'update' | 'ok' | 'restart';
  installing?: boolean;
  /** system — вход под root, системная служба с User=; user — служба systemd самого ssh-пользователя */
  mode?: 'system' | 'user';
  sshUser?: string;
  serviceUser?: string;
  systemd?: boolean;
  /** юнит службы perimeter есть */
  unit?: boolean;
  /** юнит — установщика (запускает ~/.perimeter/server/current/start.sh) */
  managed?: boolean;
  active?: string;
  current?: string;
  previous?: string;
  /** версия, что сейчас отвечает на порту supervisor'а; пусто — никто */
  running?: string;
  /** сессий в работе (ход, карточка разрешения, вопрос) — перезапуск их прервёт */
  busy?: number;
  linger?: string;
  /** недостающие системные пакеты полного функционала (git/xvfb/gcc/make/python3) */
  packagesMissing?: string[];
  /** apt — можно поставить кнопкой; none — только команды для рук */
  pkgManager?: 'apt' | 'none';
  /** возможности сервера группами (новый скрипт сервера); нет — старый, тогда строка «не хватает» */
  features?: Partial<Record<FeatureId, { state: 'ok' | 'missing' | 'manual'; why?: string }>>;
  /** публичный адрес беты (23.12): домен за Caddy ('' — выключен; старый скрипт — тоже ''), порт слушателя вебхуков, Caddy поставлен и его служба */
  publicDomain?: string;
  publicPort?: number;
  caddy?: boolean;
  caddyActive?: string;
}

export type FeatureId = 'git' | 'terminal' | 'browser' | 'docker';

// ─── «чистка после себя»: убрать Perimeter с сервера (владелец 29.11: «ушёл с впс и почисти всё») ──

/** План из main (perimeter-server.sh uninstall-plan → parseUninstallPlan): что на сервере и сколько весит. */
export interface UninstallPlan {
  /** system — служба системная (ставили под root), user — служба systemd самого пользователя */
  mode: 'system' | 'user';
  serviceUser: string;
  serviceHome: string;
  systemd: boolean;
  /** юнит службы perimeter есть */
  unit: boolean;
  /** юнит — установщика (убирается с файлом); чужой — только останавливаем */
  managed: boolean;
  active: string;
  data: boolean;
  dataBytes: number;
  /** папки проектов, которые можно удалить (настоящие, внутри домашней папки пользователя службы) */
  projects: number;
  projectsBytes: number;
  projectPaths: string[];
  /** показываем, не трогаем: вне домашней папки, ссылки, сама домашняя папка */
  projectSkipped: string[];
  claudeHome: boolean;
  claudeHomeBytes: number;
  dockerData: boolean;
  dockerBytes: number;
  /** ключ этого приложения лежит в authorized_keys */
  appKey: boolean;
  running: string;
  /** сессий в работе; null — служба не отвечает */
  busy: number | null;
}

export interface UninstallOption { id: 'projects' | 'claudeHome' | 'docker'; title: string; detail: string; available: boolean }

/** Что уйдёт всегда — строками для окна подтверждения. */
export function uninstallAlways(p: UninstallPlan): string[] {
  return [
    p.unit ? `служба perimeter — ${p.managed ? 'остановить и убрать' : 'юнит не наш: остановить, файл оставить'}` : 'службы на сервере нет — нечего останавливать',
    p.data
      ? `данные Perimeter — ${fmtBytes(p.dataBytes)}: сессии и их история, аккаунты, настройки, журнал размышлений, сборки`
      : 'данных Perimeter на сервере нет',
    ...(p.appKey ? ['ключ этого приложения в ~/.ssh/authorized_keys (свой ключ не трогаем)'] : []),
  ];
}

/** Что можно отметить сверх обязательного. */
export function uninstallOptions(p: UninstallPlan): UninstallOption[] {
  const home = (x: string) => x.replace(/^\/home\/[^/]+|^\/root/, '~');
  return [
    {
      id: 'projects', available: p.projects > 0,
      title: `Папки проектов — ${p.projects} ${p.projects === 1 ? 'папка' : 'папки(ок)'}, ${fmtBytes(p.projectsBytes)}`,
      detail: [...p.projectPaths.map(home), ...(p.projectSkipped.length > 0 ? [`не тронем: ${p.projectSkipped.map(home).join(', ')}`] : [])].join(' · '),
    },
    {
      id: 'claudeHome', available: p.claudeHome,
      title: `Claude Code пользователя службы — ${fmtBytes(p.claudeHomeBytes)}`,
      detail: `${home(p.serviceHome)}/.claude: вход и история сессий вне Perimeter`,
    },
    {
      id: 'docker', available: p.dockerData,
      title: `Данные docker без root — ${fmtBytes(p.dockerBytes)}`,
      detail: 'образы и тома; служба docker пользователя выключается',
    },
  ];
}

/** Почему убирать нельзя прямо сейчас; null — можно. */
export function uninstallBlocked(p: { mode?: string; busy?: number | null } | null | undefined): string | null {
  if (!p || !('mode' in p && p.mode)) return 'план с сервера не получен';
  if ((p.busy ?? 0) > 0) return `на сервере ${countOf(p.busy!, ['идёт ход', 'идут ходы', 'идут ходы'])} — дождитесь конца или нажмите «Стоп»`;
  return null;
}


/** Возможности сервера: пользователь выбирает, что ему нужно, а не пакеты (владелец 2026-11-25). */
export const FEATURES: Array<{ id: FeatureId; label: string; gives: string; note?: string }> = [
  { id: 'git', label: 'Git', gives: 'проекты из git, статус и дифы в «Файлах», worktree воркеров, перенос правок' },
  { id: 'terminal', label: 'Терминал', gives: 'настоящий терминал (pty): цвета, vim, htop, интерактивные команды', note: 'перезапустит supervisor' },
  { id: 'browser', label: 'Браузер на сервере', gives: 'превью и сайты прямо на сервере, вход в аккаунты через браузер (chromium + виртуальный экран)' },
  { id: 'docker', label: 'Docker для агентов', gives: 'окружения: базы и сервисы в контейнерах — без прав root у агентов' },
];

/** Что отметить по умолчанию: всё, чего нет и что ставится кнопкой. */
export const defaultPick = (st: ServerStatus): FeatureId[] => FEATURES.filter((f) => st.features?.[f.id]?.state === 'missing').map((f) => f.id);

/** Нужен ли второй клик «всё равно»: выбранное перезапустит supervisor, а в сессиях идут ходы. */
export const featuresNeedConfirm = (st: ServerStatus, pick: FeatureId[]): boolean => (st.busy ?? 0) > 0 && pick.includes('terminal');

/** Зачем нужен каждый системный пакет (строка предложения в блоке). */
export const PKG_WHY: Record<string, string> = {
  git: 'панель «Файлы» и клон проектов',
  xvfb: 'браузер на сервере без проверок Cloudflare',
  gcc: 'сборка node-pty — терминал с настоящим pty',
  make: 'сборка node-pty — терминал с настоящим pty',
  python3: 'сборка node-pty — терминал с настоящим pty',
};

/** Строка «не хватает» для блока: пакеты с пояснением или готовая команда для рук. */
export function packagesLine(st: ServerStatus): string | null {
  const miss = st.packagesMissing ?? [];
  if (miss.length === 0) return null;
  const why = miss.map((p) => `${p} (${PKG_WHY[p] ?? 'полный функционал'})`).join(', ');
  if (st.pkgManager === 'none') return `Не хватает: ${why}. Пакетный менеджер не apt — поставьте руками.`;
  return `Не хватает: ${why}.`;
}

export interface ServerView {
  tone: 'ok' | 'warn' | 'err' | 'dim';
  /** главная строка */
  text: string;
  /** пояснения ниже */
  notes: string[];
  /** главная кнопка: что сделает установка */
  primary?: string;
  /** кнопка отката (на previous) */
  rollback?: string;
  /** нужно имя пользователя службы (вход под root) */
  askUser: boolean;
}

export const BUSY_WARNING = (n: number): string =>
  `Идут ходы в ${n} ${n === 1 ? 'сессии' : 'сессиях'} — перезапуск службы их прервёт.`;

export function describeServer(st: ServerStatus): ServerView {
  if (!st.ok) return { tone: 'err', text: st.message ?? 'сервер не ответил', notes: [], askUser: false };
  const notes: string[] = [];
  const askUser = st.mode === 'system';
  if (st.systemd === false) {
    return { tone: 'err', text: 'На сервере нет systemd — установщик не может поставить службу.', notes, askUser: false };
  }
  const app = st.appVersion ?? '?';
  const rollback = st.managed && st.previous ? `Откатить на ${st.previous}` : undefined;
  if (st.mode === 'user' && st.managed && st.linger !== undefined && st.linger !== 'yes') {
    notes.push(`linger выключен — служба остановится после выхода из ssh. Один раз под root: loginctl enable-linger ${st.serviceUser ?? st.sshUser ?? ''}`.trim());
  }
  if ((st.busy ?? 0) > 0) notes.push(BUSY_WARNING(st.busy ?? 0));
  const view = (tone: ServerView['tone'], text: string, primary?: string): ServerView => ({
    tone, text, notes, askUser, ...(primary ? { primary } : {}), ...(rollback ? { rollback } : {}),
  });
  switch (st.plan) {
    case 'ok':
      return view('ok', `Стоит ${st.current} — та же версия, что у приложения.`);
    case 'restart':
      return view('warn', `Стоит ${st.current}, но supervisor не отвечает (служба: ${st.active || '?'}).`, 'Переустановить');
    case 'update':
      return view('warn', `На сервере ${st.current}${st.running && st.running !== st.current ? ` (отвечает ${st.running})` : ''}, у приложения ${app}.`, `Обновить до ${app}`);
    default:
      if (st.unit && !st.managed) {
        notes.unshift('Служба perimeter сейчас запущена не установщиком (из исходников). Установка переведёт её на сборку приложения; прежний юнит сохранится рядом (.before-installer).');
        return view('warn', `Служба работает${st.running ? ` (${st.running})` : ''}, но не из установщика.`, `Установить ${app}`);
      }
      return view('dim', 'Supervisor на сервере не установлен.', `Установить ${app}`);
  }
}
