// Настройки: раздел — строкой сайдбара; каждая страница собрана из одних и тех же строк (заголовок, плитки,
// переключатель, сегмент, выбор, таблица) — так новые секции встают так же, как старые.
// readOnly — страница открыта на телефоне: настройки сервера («сколько живут сессии») только читаются.
import type { JSX } from 'react';
import type { SectionId } from '../data/mock';
import { Appearance } from './settings/Appearance';
import { Accounts } from './settings/Accounts';
import { Envs } from './settings/Envs';
import { StatusSection } from './settings/StatusSection';
import { Voice } from './settings/Voice';
import { Archive } from './settings/Archive';
import { Access } from './settings/Access';
import { General } from './settings/General';
import { Layer } from './settings/Layer';
import { Projects } from './settings/Projects';
import { Agents } from './settings/Agents';
import { Mcp } from './settings/Mcp';
import { Keys } from './settings/Keys';

const PAGES: Record<SectionId, (p: { readOnly?: boolean }) => JSX.Element> = {
  general: General, appearance: Appearance, accounts: Accounts, envs: Envs, status: StatusSection, voice: Voice, archive: Archive, access: Access, layer: Layer, projects: Projects, agents: Agents, mcp: Mcp, keys: Keys,
};

export function SettingsPage({ section, readOnly = false }: { section: SectionId; readOnly?: boolean }) {
  const Page = PAGES[section];
  return <Page readOnly={readOnly} />;
}
