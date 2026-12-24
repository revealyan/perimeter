// Настройки страницей в рабочей области («Смесь», экраны 07–10): шапка «Настройки» + селектор сервера, вкладки
// Серверы · Аккаунты и модели · Окружение · Переезд · Общие. Сервер во вкладке — выбранный в селекторе
// (и карточка в «Серверах» — тот же). Esc закрывает (слушает App, как и для других страниц). Раньше было модальным окном.
import { useEffect, useState } from 'react';
import type { ClientSet, EnvId } from '../../supervisor';
import { envLabel } from '../../supervisor';
import { connections, localEntry, type BetaUi } from '../../connections';
import { Icon, type IconName } from '../Icon';
import { ServersSettings } from './ServersSettings';
import { GeneralSettings } from './GeneralSettings';
import { AccountsSettings } from '../AccountsSettings';
import { EnvPage } from '../EnvPage';
import { McpSettings } from '../McpSettings';
import { ProjectsSettings } from '../ProjectsSettings';
import { MigrateTab } from '../MigrateTab';
import { DelegateSettings } from './DelegateSettings';
import type { ComposerStyle } from '../../lib/composerModel';

export type SettingsTab = 'servers' | 'accounts' | 'env' | 'migrate' | 'general';
type Tab = SettingsTab;
const isTab = (v: string): v is SettingsTab => TABS.some((t) => t.id === v);
const TABS: Array<{ id: Tab; label: string; icon: IconName }> = [
  { id: 'servers', label: 'Серверы', icon: 'server' },
  { id: 'accounts', label: 'Аккаунты и модели', icon: 'bot' },
  { id: 'env', label: 'Окружение', icon: 'gauge' },
  { id: 'migrate', label: 'Переезд', icon: 'arrowLeftRight' },
  { id: 'general', label: 'Общие', icon: 'settings' },
];

export function SettingsPage({ clients, initial, composerStyle, onComposerStyle, onClose, onOpenConsole, onUiPicked }: {
  /** сервер v2: закрыть настройки и показать пульт v2 этого сервера в рабочей области */
  onOpenConsole?: (id: EnvId) => void;
  /** «Общие → Интерфейс» переключили: окно закрывает настройки и (на «новый») открывает пульт в рабочей области */
  onUiPicked?: (ui: BetaUi) => void;
  clients: ClientSet;
  /** открыть сразу: вкладка настроек, сервер или «Новый сервер» */
  initial?: EnvId | 'add' | SettingsTab;
  composerStyle: ComposerStyle;
  onComposerStyle: (v: ComposerStyle) => void;
  onClose: () => void;
}) {
  // Esc страницы слушает App (окно): одна логика на все страницы поверх рабочей области, с учётом диалогов поверх
  const [, tick] = useState(0);
  useEffect(() => connections.subscribe(() => tick((t) => t + 1)), []);
  const list = [...connections.list.filter((c) => c.kind === 'vps'), ...connections.list.filter((c) => c.kind === 'local')];
  const [tab, setTab] = useState<Tab>(() => (typeof initial === 'string' && isTab(initial) ? initial : initial ? 'servers' : 'general'));
  /** сервер в селекторе шапки; «Серверы» — та же выборка, 'new' — новый сервер */
  const [envSel, setEnv] = useState<EnvId | 'new'>(initial === 'add' ? 'new' : typeof initial === 'string' && list.some((c) => c.id === initial) ? initial : list[0]?.id ?? 'new');
  // настройки уже открыты, а их позвали снова с другим `initial` (палитра Ctrl+K «Настройки → Серверы», строка сайдбара
  // «настройки сервера →»): следуем за ним — вкладка и сервер, а не держим первые (24.12, поймано стендом)
  useEffect(() => {
    if (initial === undefined) return;
    setTab(typeof initial === 'string' && isTab(initial) ? initial : initial ? 'servers' : 'general');
    if (initial === 'add') setEnv('new');
    else if (typeof initial === 'string' && !isTab(initial)) setEnv(initial);
  }, [initial]);
  // выбранной записи больше нет («этот компьютер» переключили с v2 на бету — id сменился, local-v2 → local): показываем
  // локальную запись, а не форму нового сервера
  const env: EnvId | 'new' = envSel !== 'new' && !list.some((c) => c.id === envSel) ? (localEntry()?.id ?? envSel) : envSel;
  const selConn = list.find((c) => c.id === env);
  // Esc в мастере «Новый сервер» — назад к списку серверов, а не из настроек целиком. Слушаем document: App слушает
  // окно (позже) и по preventDefault видит, что Esc уже разобран
  const firstEnv = list[0]?.id;
  const wizard = tab === 'servers' && env === 'new' && firstEnv !== undefined;
  useEffect(() => {
    if (!wizard) return;
    const h = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.modal')) return; // диалог поверх — его Esc
      e.preventDefault();
      e.stopPropagation();
      setEnv(firstEnv!);
    };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [wizard, firstEnv]);

  return (
    <section className="spage" aria-label="Настройки">
      <header className="spage-head">
        <h2>Настройки</h2>
        {list.length > 0 && (
          <select className="ui-select spage-env" value={env} aria-label="Сервер" onChange={(e) => setEnv(e.target.value as EnvId | 'new')}>
            {list.map((c) => <option key={c.id} value={c.id}>{envLabel(c.id)}</option>)}
            {tab === 'servers' && <option value="new">Новый сервер…</option>}
          </select>
        )}
        <span className="spacer" />
        <kbd className="kbd-hint">Esc</kbd>
        <button type="button" className="ui-btn ghost" onClick={onClose} aria-label="Закрыть настройки" data-tip="Закрыть (Esc)"><Icon name="x" size={14} /></button>
      </header>
      <nav className="spage-tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`spage-tab ${tab === t.id ? 'on' : ''}`} onClick={() => setTab(t.id)}>
            <Icon name={t.icon} size={14} /> {t.label}
          </button>
        ))}
      </nav>
      <div className="spage-body">
        {tab === 'servers' && (
          <ServersSettings
            clients={clients}
            conns={list}
            selected={env}
            onSelect={setEnv}
            onMigrate={(e) => { setEnv(e); setTab('migrate'); }}
            onAccounts={(e) => { setEnv(e); setTab('accounts'); }}
            {...(onOpenConsole ? { onOpenConsole } : {})}
          />
        )}
        {tab === 'accounts' && selConn && <AccountsSettings clients={clients} envs={[selConn.id]} initialEnv={selConn.id} />}
        {tab === 'env' && selConn && (
          <div className="spage-form">
            <EnvPage clients={clients} conns={[selConn]} />
            {clients.get(selConn.id).status === 'live' && (
              <>
                <div className="ui-card"><div className="ui-h"><span>MCP</span></div><McpSettings client={clients.get(selConn.id)} /></div>
                <DelegateSettings client={clients.get(selConn.id)} />
                <div className="ui-card"><div className="ui-h"><span>Проекты</span></div><ProjectsSettings clients={clients} envs={[selConn.id]} initialEnv={selConn.id} /></div>
              </>
            )}
          </div>
        )}
        {tab === 'migrate' && selConn && <MigrateTab clients={clients} conns={list} here={selConn.id} onServers={() => setTab('servers')} />}
        {tab === 'general' && <GeneralSettings composerStyle={composerStyle} onComposerStyle={onComposerStyle} {...(onUiPicked ? { onUiPicked } : {})} />}
      </div>
    </section>
  );
}

