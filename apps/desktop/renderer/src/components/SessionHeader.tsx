// Шапка сессии («Смесь»): проект / имя, состояние; справа — «Изменения», «Инструменты» и показ панели.
// Выбор «аккаунт · модель» и режима переехал в поле ввода (SessionPickers) — как в Claude Code.
// Воркер делегирования (24.12): «субагент родителя <имя> →» — явно и кликом в ленту родителя.
import type { SessionView, SupervisorClient } from '../supervisor';
import { envLabel } from '../supervisor';
import type { PanelTab } from '../lib/panelLayout';
import { STATE_LABEL } from './labels';
import { isWaking } from '../lib/wake';
import { useRef } from 'react';
import { Icon, type IconName } from './Icon';
import { ProjectTag } from './ui';

// режимы и их подписи нужны и вне поля ввода (создание сессии, сводка, строка статуса)
export { MODES, modeLabel } from './SessionPickers';

/** Мини-иконки панелей: подписи и клавиши — одни на шапку, панель и меню. */
export const PANEL_META: Record<PanelTab, { icon: IconName; label: string; key?: string }> = {
  changes: { icon: 'diff', label: 'Изменения', key: 'Ctrl Shift D' },
  terminal: { icon: 'terminal', label: 'Терминал', key: 'Ctrl `' },
  files: { icon: 'folder', label: 'Файлы', key: 'Ctrl Shift E' },
  browser: { icon: 'globe', label: 'Браузер', key: 'Ctrl Shift B' },
  ports: { icon: 'plug2', label: 'Порты' },
  tasks: { icon: 'listChecks', label: 'Задачи', key: 'Ctrl Shift T' },
  context: { icon: 'gauge', label: 'Контекст' },
};
const TOOLS: PanelTab[] = ['terminal', 'files', 'browser', 'ports'];

/** Подпись строки воркера в шапке: «субагент родителя <имя>»; родителя нет в реестре — «родитель скрыт». */
export function subagentOf(session: Pick<SessionView, 'parentSessionId'>, client: Pick<SupervisorClient, 'sessions'>): string {
  return `субагент родителя ${session.parentSessionId !== undefined ? client.sessions.get(session.parentSessionId)?.name ?? 'родитель скрыт' : ''}`;
}

export function SessionHeader({ session, client, projectName, panelOpen, panelTab, hasChanges, onTab, onTogglePanel, onOpenSession }: {
  session: SessionView;
  client: SupervisorClient;
  projectName?: string | undefined;
  panelOpen: boolean;
  panelTab: PanelTab;
  hasChanges: boolean;
  onTab: (t: PanelTab) => void;
  onTogglePanel: () => void;
  /** открыть другую сессию этой среды (воркер → лента родителя) */
  onOpenSession?: (id: string) => void;
}) {

  const lastTool = useRef<PanelTab>('terminal');
  // просыпается по выбору — не «запускается» (это для новой сессии и после сообщения)
  const waking = isWaking(session, Date.now());
  // сжатие контекста — не «думает»: /compact уже отработал, идёт само сжатие
  const stateLabel = session.compacting ? 'сжимает контекст' : waking ? 'просыпается' : STATE_LABEL[session.state] ?? session.state;
  // «Смесь»: действия по частоте — «Изменения» и «Инструменты» (последняя из терминал/файлы/браузер/порты); «Задачи» и
  // «Контекст» — уже вкладками в доке, «Перенести» — редкое, из шапки ушло
  const toolsOn = panelOpen && TOOLS.includes(panelTab);
  const changesOn = panelOpen && panelTab === 'changes';
  if (TOOLS.includes(panelTab)) lastTool.current = panelTab;
  return (
    <header className="topbar">
      <div className="topbar-title">
        <span className="topbar-project"><ProjectTag name={projectName} /></span>
        <span className="topbar-slash">/</span>
        <span className="topbar-name" title={session.name}>{session.name}</span>
        <span className={`badge st-${waking ? 'dead' : session.state}`} data-tip={stateLabel}><span className="badge-dot" /><span className="badge-text">{stateLabel}</span></span>
        {/* воркер делегирования: «субагент родителя <имя> →» — кнопка в ленту родителя */}
        {session.parentSessionId !== undefined && (
          <button type="button" className="topbar-subagent" data-live="worker-of" data-worker-of={session.parentSessionId} data-tip="Сессию завёл родитель инструментом делегирования — открыть его ленту" onClick={() => onOpenSession?.(session.parentSessionId!)}>
            <Icon name="fork" size={12} />{subagentOf(session, client)}<Icon name="arrowRight" size={12} />
          </button>
        )}
      </div>
      <div className="topbar-controls">
        <button className={`ui-btn hdr-btn ${changesOn ? 'is-on' : ''}`} aria-pressed={changesOn} onClick={() => onTab('changes')} data-tip="Правки агента по файлам" data-key="Ctrl Shift D">
          <Icon name="diff" size={14} /><span>Изменения</span>{hasChanges && <span className="icon-dot" />}
        </button>
        <button className={`ui-btn hdr-btn ${toolsOn ? 'is-on' : ''}`} aria-pressed={toolsOn} onClick={() => onTab(lastTool.current)} data-tip="Терминал, файлы, браузер и порты">
          <Icon name="terminal" size={14} /><span>Инструменты</span><Icon name="chevronDown" size={14} />
        </button>
        <button className={`icon-btn panel-toggle ${panelOpen ? 'on' : ''}`} aria-pressed={panelOpen} aria-label="Панель" data-tip={panelOpen ? 'Скрыть панель' : 'Показать панель'} data-key="Ctrl \" onClick={onTogglePanel}>
          <Icon name="panelRight" />
        </button>
      </div>
    </header>
  );
}
