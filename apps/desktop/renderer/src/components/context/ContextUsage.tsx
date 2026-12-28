// «Контекст» сессии: общая часть для любого провайдера (заполнение, сжать сейчас) и то, что умеет только Claude
// (из чего состоит контекст, окно автокомпакта сессии). У Codex общая часть без деталей; провайдер без заполнения
// контекста не увидит и её. Первый ломтик дизайн-системы (кит components/ui) — docs/design/design-system.md.
import type { SessionView, SupervisorClient } from '../../supervisor';
import type { CtxView } from '../../lib/toolFormat';
import { fmtCost, fmtTokens } from '../../lib/toolFormat';
import { sessionCost, sessionUsage } from '../../lib/feedModel';
import type { ProviderInfo } from '../../lib/providers';
import { SlotVariants } from '../../lib/providerSlot';
import { compactOptions, inheritedCompactLabel } from '../../lib/compactWindow';
import { tokensLabel } from '../../lib/outputLimit';
import { EFFORT_LABEL, type EffortLevel } from '../../lib/modelsModel';
import { Button, Card, Note, Ring, Select } from '../ds/kit';

export interface ContextUsageProps {
  session: SessionView;
  client: SupervisorClient;
  ctx: CtxView | null;
  provider: ProviderInfo;
}

const BUSY: ReadonlySet<string> = new Set(['creating', 'initializing', 'working', 'waiting_permission', 'waiting_input']);

/** Для любого провайдера, умеющего показывать заполнение контекста. */
export function ContextUsageGeneric({ session, client, ctx, provider }: ContextUsageProps) {
  const locked = BUSY.has(session.state) || client.status !== 'live';
  return (
    <>
    <Card title="Контекст" icon="gauge" aside={provider.name}>
      {ctx ? (
        <div className="ui-row">
          {/* заполнение — от окна модели (1M — если включён 1M у аккаунта; владелец 01.12: «пишет 81%, хотя ширина контекста 1M»); риска — где автокомпакт; цвет — насколько близко к нему */}
          <Ring
            pct={ctx.pct}
            fill={ctx.toCompact}
            mark={ctx.compactAt !== undefined && ctx.max ? (ctx.compactAt / ctx.max) * 100 : undefined}
            tip={ctx.compactAt !== undefined ? `${ctx.pct}% окна модели${ctx.used !== undefined ? ` · до автокомпакта (${fmtTokens(ctx.compactAt)}) — ${Math.round((ctx.used / ctx.compactAt) * 100)}% пути` : ''}` : `${ctx.pct}% до автокомпакта${ctx.max !== undefined ? ` (окно ${fmtTokens(ctx.max)})` : ''}`}
          >
            {ctx.pct}%
          </Ring>
          <div style={{ minWidth: 0 }}>
            <div>
              {ctx.used !== undefined
                ? <><b>{fmtTokens(ctx.used)}</b>{ctx.max !== undefined && <> <span className="dim">из {fmtTokens(ctx.max)} токенов</span></>}{ctx.compactAt !== undefined && <span className="dim"> · автокомпакт на {fmtTokens(ctx.compactAt)}</span>}{ctx.max !== undefined && !ctx.compactAt && <span className="dim"> · автокомпакт на {fmtTokens(ctx.max)}</span>}</>
                : <span className="dim">контекст этой сессии</span>}
            </div>
            {(ctx.compactAt !== undefined && ctx.used !== undefined ? ctx.used / ctx.compactAt : ctx.pct / 100) >= 0.8 && <Note warn>скоро автосжатие</Note>}
          </div>
        </div>
      ) : (
        <Note>Появится, когда процесс сессии запущен.</Note>
      )}
      {provider.caps.compactNow && (
        <Button full icon="minimize" disabled={locked} onClick={() => void client.compact(session.id)} data-tip="Агент ужмёт историю в выжимку и освободит контекст — идёт ходом, очередь и «Стоп» работают">
          Сжать контекст сейчас
        </Button>
      )}
    </Card>
    <SessionTokens session={session} />
    </>
  );
}

/** Только у Claude: из чего состоит контекст и окно автокомпакта этой сессии. */
export function ClaudeContextDetails({ session, client, ctx }: ContextUsageProps) {
  const profile = session.profile ? client.profiles.find((p) => p.name === session.profile) : undefined;
  const parts = ctx?.parts.filter((p) => p.kind === 'used') ?? [];
  const locked = client.status !== 'live' || BUSY.has(session.state);
  const now = session.autoCompact?.window !== undefined ? tokensLabel(session.autoCompact.window) : 'решает Claude Code';
  return (
    <Card title="Автокомпакт" icon="minimize">
      {parts.length > 0 && (
        <ul className="ui-parts">
          {parts.map((p) => (
            <li key={p.name}>
              <span className="n" title={p.name}>{p.name}</span>
              <span className="b"><span style={{ display: 'block', width: `${ctx?.used ? Math.max(2, (p.tokens / ctx.used) * 100) : 0}%`, height: '100%' }} /></span>
              <span className="v">{fmtTokens(p.tokens)}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="ui-row">
        <span className="dim">окно сессии</span>
        <span className="sp" />
        <Select
          ariaLabel="Окно автокомпакта сессии"
          value={String(session.compactWindow ?? '')}
          disabled={locked}
          onChange={(v) => void client.setSessionSettings(session.id, { compactWindow: v === '' ? null : Number(v) })}
        >
          {compactOptions(session.compactWindow, inheritedCompactLabel(session, profile)).map((o) => <option key={o.label} value={o.value ?? ''}>{o.label}</option>)}
        </Select>
      </div>
      <Note>
        Сейчас: <b>{now}</b>{session.autoCompact?.window !== undefined && <span className="dim"> — {sourceText(session.autoCompact)}.</span>} Свое окно можно задать и самой модели — «Аккаунты и модели».
      </Note>
    </Card>
  );
}

function sourceText(a: NonNullable<SessionView['autoCompact']>): string {
  if (a.source === 'session') return 'задано у сессии';
  if (a.source === 'model') return 'задано у модели';
  if (a.source === 'account') return 'задано у аккаунта';
  return 'решает Claude Code — сжатие у края окна модели';
}

/** Claude: общая часть (с токенами сессии) + свои детали. */
export function ContextUsageClaude(props: ContextUsageProps) {
  return (
    <>
      <ContextUsageGeneric {...props} />
      <ClaudeContextDetails {...props} />
      <LaunchDetails {...props} />
    </>
  );
}

/**
 * Токены сессии целиком по итогам ходов — вход · кэш · запись кэша · выход, рядом со стоимостью (владелец 28.12:
 * «надо выводить, сколько сессия потратила тотал инпут/кэш/аутпут там, где бабки»). Сумма — из usage итогов ходов
 * (каждый итог — за свой ход; сверен с транскриптом). Классификатор авто-режима и повторы шлюза в итоги не входят —
 * об этом подсказка, чтобы с планом z.ai не сверяли в лоб.
 */
function SessionTokens({ session }: { session: SessionView }) {
  const tok = sessionUsage(session.items);
  if (!tok) return null;
  const cost = sessionCost(session);
  return (
    <Card title="Токены сессии" icon="activity" aside={cost !== undefined ? fmtCost(cost) : undefined}>
      <div className="ui-row" data-tip="Некэшированный вход: модель прочитала заново — после простоя (кэш шлюза живёт минуты), сжатия, новой сессии">
        <span className="dim">вход</span><span className="sp" /><span className="mono">{fmtTokens(tok.input)}</span>
      </div>
      <div className="ui-row" data-tip="Чтение из кэша промпта: основная часть расхода длинной сессии — каждый ход перечитывает весь контекст">
        <span className="dim">кэш</span><span className="sp" /><span className="mono">{fmtTokens(tok.cacheRead)}</span>
      </div>
      {tok.cacheCreate > 0 && (
        <div className="ui-row" data-tip="Запись в кэш промпта (у Anthropic — отдельный тариф; шлюзы обычно пишут 0)">
          <span className="dim">запись кэша</span><span className="sp" /><span className="mono">{fmtTokens(tok.cacheCreate)}</span>
        </div>
      )}
      <div className="ui-row" data-tip="Ответы модели: текст, размышления, аргументы инструментов">
        <span className="dim">выход</span><span className="sp" /><span className="mono">{fmtTokens(tok.output)}</span>
      </div>
      <Note>Сумма по {tok.turns} итогам ходов — по ответам модели в ленте. Запросы классификатора авто-режима и повторы на шлюзе в неё не входят.</Note>
    </Card>
  );
}

/**
 * Чем запущена сессия — то, что уходит в Claude Code при старте процесса и раньше не было видно нигде, кроме кода
 * (владелец 01.12: «кроме настроек кода нигде не отображается»): модель с суффиксом 1M, окно, лимит ответа,
 * размышления, усилие. Отдаёт supervisor по cmd:session.runtime.
 */
function LaunchDetails({ session, client }: ContextUsageProps) {
  const rt = client.runtimeBySession.get(session.id);
  const unset = <span className="dim">по умолчанию Claude Code</span>;
  return (
    <Card title="Запуск" icon="settings">
      {rt ? (
        <>
          <div className="ui-row"><span className="dim">модель</span><span className="sp" /><span className="mono">{rt.model ?? unset}</span></div>
          <div className="ui-row"><span className="dim">окно контекста</span><span className="sp" />{rt.window !== undefined ? tokensLabel(rt.window) : unset}</div>
          <div className="ui-row" data-tip="max_tokens запроса: размышления + текст + аргументы инструментов за один ответ. Задаётся у аккаунта — «Аккаунты и модели», действует идущим сессиям сразу">
            <span className="dim">лимит ответа</span><span className="sp" />
            {rt.outputTokens !== null
              ? <><span className="mono">{tokensLabel(rt.outputTokens)}</span> <span className="dim">задан у аккаунта</span></>
              : <>{unset} <span className="dim">· 32K у моделей вне списка Claude Code</span></>}
          </div>
          <div className="ui-row" data-tip="adaptive — модель сама решает, сколько думать, в пределах лимита ответа; бюджет — фиксированный потолок размышлений">
            <span className="dim">размышления</span><span className="sp" />
            {rt.thinking === 'adaptive' ? 'адаптивные' : rt.thinking === 'enabled' ? 'с бюджетом' : unset}
          </div>
          <div className="ui-row"><span className="dim">усилие</span><span className="sp" />
            {rt.effort !== null ? (EFFORT_LABEL[rt.effort as EffortLevel] ?? rt.effort) : unset}
          </div>
        </>
      ) : (
        <Note>{client.status === 'live' ? 'supervisor этой среды старой версии — параметры запуска не отдаёт.' : 'Появится, когда есть связь со средой.'}</Note>
      )}
      <Note>Лимит ответа — потолок одного ответа целиком; размышления в него входят. Усилие и лимит меняются у сессии (пикер в поле ввода) и у аккаунта.</Note>
    </Card>
  );
}

/** Что рисуем по провайдеру: у Claude — своя реализация, у остальных — общая. */
export const CONTEXT_USAGE: SlotVariants<ContextUsageProps> = { generic: ContextUsageGeneric, byProvider: { claude: ContextUsageClaude } };
