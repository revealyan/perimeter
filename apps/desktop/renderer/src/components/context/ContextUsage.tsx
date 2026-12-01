// «Контекст» сессии: общая часть для любого провайдера (заполнение, сжать сейчас) и то, что умеет только Claude
// (из чего состоит контекст, окно автокомпакта сессии). У Codex общая часть без деталей; провайдер без заполнения
// контекста не увидит и её. Первый ломтик дизайн-системы (кит components/ui) — docs/design/design-system.md.
import type { SessionView, SupervisorClient } from '../../supervisor';
import type { CtxView } from '../../lib/toolFormat';
import { fmtTokens } from '../../lib/toolFormat';
import type { ProviderInfo } from '../../lib/providers';
import { SlotVariants } from '../../lib/providerSlot';
import { compactOptions, inheritedCompactLabel } from '../../lib/compactWindow';
import { tokensLabel } from '../../lib/outputLimit';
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

/** Claude: общая часть + свои детали. */
export function ContextUsageClaude(props: ContextUsageProps) {
  return (
    <>
      <ContextUsageGeneric {...props} />
      <ClaudeContextDetails {...props} />
    </>
  );
}

/** Что рисуем по провайдеру: у Claude — своя реализация, у остальных — общая. */
export const CONTEXT_USAGE: SlotVariants<ContextUsageProps> = { generic: ContextUsageGeneric, byProvider: { claude: ContextUsageClaude } };
