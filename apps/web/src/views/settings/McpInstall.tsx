// Диалог «Добавить MCP-сервер» (этап 3.5, ЭП-5 — порт беты apps/desktop/renderer/src/components/McpInstall.tsx на
// примитивы пульта): вкладки «Каталог» (официальный реестр MCP — поиск и форма из записи), «Из документации» (вставить
// JSON или команду `claude mcp add`), «Вручную» (имя, тип, адрес или команда, заголовки/переменные). Всё сводится к
// конфигу Claude Code и cmd:mcp.add (одному аккаунту) или cmd:mcp.shared.add (всем); секреты только уходят на сервер — в
// состоянии пульта значений нет (черновик живёт в полях формы и очищается закрытием). Ключ аккаунта-шлюза (z.ai)
// подставляет сервер по метке {{account-key}}. Клики — на стенде scripts/mcp-shot.mts в настоящем Chromium.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { LiveSource } from '../../data/live';
import type { ProfileInfo } from '../../lib/client';
import { accountLabelOf, mcpError, nameError, type McpCatalogEntry, type McpConfig, type McpField, type McpServer } from '../../lib/mcp';
import {
  ACCOUNT_KEY, draftToConfig, draftWarnings, emptyDraft, fillTemplate, freeName, parseMcpPaste, previewTemplate, secretish, withAccountKeyMark,
  accountKeyFits, type KV, type McpDraft,
} from '../../lib/mcpInstall';
import { cx } from '../../lib/cx';
import { Icon } from '../../components/Icon';
import { useDismiss } from '../../components/Menu';
import { Btn, Seg } from '../../components/primitives';

/** Куда ставить: add — общим списком (всем или выбранным аккаунтам), иначе — аккаунту profile (cmd:mcp.add). */
export type AddTarget = { kind: 'account'; profile: string } | { kind: 'shared'; profiles?: string[] };
export type AddFn = (name: string, config: McpConfig) => Promise<McpServer[] | null>;

/** Подсказка ключа аккаунта («…UDPw»), если его можно отдать этому серверу (аккаунт на шлюзе с ключом, домен шлюза). */
const accountKeyFor = (p: ProfileInfo | undefined, target: { type: McpDraft['type']; url?: string }): string | undefined =>
  p && p.keyEditable === true && p.keyHint && accountKeyFits(p.gatewayHost, target) ? p.keyHint : undefined;

const KIND: Record<McpCatalogEntry['variants'][number]['kind'], string> = { remote: 'удалённый', npm: 'npm', pypi: 'PyPI', oci: 'Docker' };

/** Тот же адрес/команда уже подключены — под каким именем. */
function sameAs(servers: McpServer[], cfg: McpConfig | string): string | undefined {
  if (typeof cfg === 'string') return undefined;
  const target = cfg.type === 'stdio' ? [cfg.command, ...(cfg.args ?? [])].join(' ') : cfg.url;
  return servers.find((s) => s.target.replace(/\/$/, '') === target.replace(/\/$/, ''))?.name;
}

/** Ставит по очереди; ошибки — по имени; последний ответ — список серверов (null — общий список: серверы вернёт перечитание). */
async function addAll(live: LiveSource, target: AddTarget, list: Array<{ name: string; config: McpConfig }>): Promise<{ servers: McpServer[] | null; errors: Record<string, string> }> {
  let servers: McpServer[] | null = null;
  const errors: Record<string, string> = {};
  for (const x of list) {
    try {
      if (target.kind === 'account') servers = await live.mcpAdd(target.profile, x.name, x.config);
      else { await live.mcpSharedAdd(x.name, x.config, target.profiles); servers = null; }
    } catch (e) { errors[x.name] = mcpError(e); }
  }
  return { servers, errors };
}

const needsAuth = (servers: McpServer[] | null, names: string[]): string[] => (servers ?? []).filter((s) => names.includes(s.name) && s.status === 'needs-auth').map((s) => s.name);

// ─── Поле значения: секрет с глазом и кнопкой «ключ аккаунта» ───────────────

function ValueInput({ value, onChange, secret, label, placeholder, accountKey, keyName }: {
  value: string; onChange: (v: string) => void; secret: boolean; label: string; placeholder?: string;
  /** подсказка ключа аккаунта («…UDPw») — показать кнопку */
  accountKey?: string; keyName: string;
}) {
  const [show, setShow] = useState(false);
  const usesKey = value.includes(ACCOUNT_KEY);
  return (
    <span className="mcp-val">
      <input type={secret && !show && !usesKey ? 'password' : 'text'} className="mono" autoComplete="off" spellCheck={false} value={value} aria-label={label}
        onChange={(e) => onChange(e.target.value)} placeholder={placeholder} data-live="mcp-value" />
      {secret && !usesKey && <Btn sm ghost className="ic" onClick={() => setShow(!show)} aria-label={show ? 'Скрыть' : 'Показать'} title={show ? 'Скрыть' : 'Показать'}><Icon n="eye" s /></Btn>}
      {usesKey && <span className="dim mcp-keytag" title="Подставит сервер; в приложение ключ не приходит"><Icon n="lock" s /> ключ аккаунта{accountKey ? ` ${accountKey}` : ''}</span>}
      {accountKey && !usesKey && (
        <Btn sm ghost onClick={() => onChange(withAccountKeyMark(keyName, value))} title={`Сервер подставит ключ этого аккаунта (${accountKey}) — только серверам домена его шлюза`} data-live="mcp-use-account-key"><Icon n="lock" s /> Ключ аккаунта</Btn>
      )}
    </span>
  );
}

// ─── Каталог ────────────────────────────────────────────────────────────────

function CatalogRow({ e, onPick }: { e: McpCatalogEntry; onPick: () => void }) {
  const kinds = [...new Set(e.variants.map((v) => v.kind))];
  return (
    <button type="button" className="mcp-cat-row" onClick={onPick} data-live="mcp-catalog-row" data-id={e.id}>
      <span className="mcp-cat-head">
        <b>{e.title}</b>
        <span className="dim mcp-pub">{e.publisher}</span>
        {e.deprecated && <span className="mcp-badge warn">устарел</span>}
        <span className="sp" />
        {kinds.map((k) => <span key={k} className={cx('mcp-badge', k === 'remote' && 'remote')}>{KIND[k]}</span>)}
        <Icon n="r" s className="dim" />
      </span>
      {e.description && <span className="mcp-cat-desc">{e.description}</span>}
    </button>
  );
}

function FieldRow({ f, value, onChange, accountKey }: { f: McpField; value: string; onChange: (v: string) => void; accountKey?: string }) {
  return (
    <label className="pfield">
      <span>{f.label}{f.required ? '' : <span className="dim"> · необязательно</span>}</span>
      {f.choices?.length
        ? <select value={value || f.default || ''} onChange={(e) => onChange(e.target.value)} aria-label={f.label} data-live="mcp-choice">{!f.required && <option value="">—</option>}{f.choices.map((c) => <option key={c} value={c}>{c}</option>)}</select>
        : <ValueInput value={value} onChange={onChange} secret={f.secret} label={f.label} keyName={f.key} {...(f.default ? { placeholder: f.default } : {})} {...(f.secret && accountKey ? { accountKey } : {})} />}
      {f.description && <span className="dim aa-hint">{f.description}</span>}
    </label>
  );
}

function CatalogInstall({ live, target, entry, taken, servers, keyProfile, onAdded, onBack }: { live: LiveSource; target: AddTarget; entry: McpCatalogEntry; taken: Set<string>; servers: McpServer[]; keyProfile: ProfileInfo | undefined; onAdded: (names: string[], auth: string[]) => void; onBack: () => void }) {
  const first = entry.variants.find((v) => !v.missing) ?? entry.variants[0]!;
  const [vid, setVid] = useState(first.id);
  const v = entry.variants.find((x) => x.id === vid) ?? first;
  const [name, setName] = useState(() => freeName(entry.suggestedName, taken));
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const cfg = fillTemplate(v.template, v.fields, values);
  const nameErr = nameError(name, taken);
  const key = v.kind === 'remote' ? accountKeyFor(keyProfile, { type: v.template.type, ...(typeof cfg !== 'string' && cfg.type !== 'stdio' ? { url: cfg.url } : { url: v.template.url ?? '' }) }) : undefined;
  const install = async () => {
    if (typeof cfg === 'string' || nameErr || v.missing) return;
    setBusy(true); setErr('');
    const r = await addAll(live, target, [{ name, config: cfg }]);
    setBusy(false);
    if (r.errors[name] || (!r.servers && target.kind === 'account')) { setErr(r.errors[name] ?? 'не добавился'); return; }
    onAdded([name], needsAuth(r.servers, [name]));
  };
  return (
    <form className="aa-key" onSubmit={(e) => { e.preventDefault(); void install(); }} data-live="mcp-catalog-install" data-id={entry.id}>
      <div className="mcp-cat-title">
        <Btn sm ghost className="ic" onClick={onBack} aria-label="К результатам поиска" data-live="catalog-back"><Icon n="back" /></Btn>
        <div className="mcp-main">
          <div><b>{entry.title}</b> {entry.version && <span className="dim">v{entry.version}</span>} {entry.deprecated && <span className="mcp-badge warn">устарел</span>}</div>
          <div className="dim aa-hint">
            {entry.publisher} · <span className="mono">{entry.id}</span>
            {entry.repo && <> · <a href={entry.repo} target="_blank" rel="noreferrer">исходники</a></>}
            {entry.website && <> · <a href={entry.website} target="_blank" rel="noreferrer">сайт</a></>}
          </div>
          {entry.description && <div className="aa-hint">{entry.description}</div>}
        </div>
      </div>
      {entry.variants.length > 1 && (
        <div className="pfield">
          <span>Как подключить</span>
          <div className="aa-chips" role="radiogroup" aria-label="Способ подключения">
            {entry.variants.map((x) => (
              <button key={x.id} type="button" role="radio" aria-checked={x.id === v.id} disabled={!!x.missing} className={cx('aa-chip', x.id === v.id && 'on')} title={x.missing}
                onClick={() => { setVid(x.id); setValues({}); setErr(''); }} data-live="mcp-variant">{x.label}</button>
            ))}
          </div>
          {entry.variants.some((x) => x.missing) && <span className="dim aa-hint">{entry.variants.filter((x) => x.missing).map((x) => `${KIND[x.kind]}: ${x.missing}`).join(' · ')}</span>}
        </div>
      )}
      <label className="pfield"><span>Имя</span>
        <input className="mono" value={name} onChange={(e) => setName(e.target.value)} maxLength={64} aria-label="Имя MCP-сервера" data-live="mcp-name" />
        {nameErr && <span className="err">{nameErr}</span>}
      </label>
      {v.fields.map((f) => <FieldRow key={`${v.id}:${f.key}`} f={f} value={values[f.key] ?? ''} onChange={(x) => setValues({ ...values, [f.key]: x })} {...(key ? { accountKey: key } : {})} />)}
      <div className="mcp-preview">
        <span className="dim">{v.kind === 'remote' ? 'Адрес' : 'Запуск на сервере'}</span>
        <code className="mono">{previewTemplate(v.template, v.fields, values)}</code>
        {sameAs(servers, cfg) && <span className="warn-text">Такой сервер уже подключён — «{sameAs(servers, cfg)}»</span>}
      </div>
      {v.kind !== 'remote' && (
        <div className="aa-banner">Пакет скачается из {KIND[v.kind]} и будет запускаться на сервере при каждой сессии аккаунта — с правами пользователя службы Perimeter. Ставьте от авторов, которым доверяете.</div>
      )}
      <div className="aa-status" role="status" data-live="mcp-add-status">
        {busy ? <><Icon n="refresh" s className="spin" /><span className="txt">Добавляем и проверяем подключение (до минуты)…</span></>
          : typeof cfg === 'string' ? <span className="dim txt">{cfg}</span>
            : <span className="dim txt">После добавления Claude Code проверит подключение; если сервер попросит вход — появится кнопка «Войти»</span>}
      </div>
      {err !== '' && <div className="tnote err" role="alert" data-live="mcp-add-error">{err}</div>}
      <div className="mf"><span className="sp" /><Btn primary type="submit" disabled={busy || typeof cfg === 'string' || !!nameErr || !!v.missing} data-live="mcp-add-submit">{busy ? 'Добавляю…' : 'Добавить'}</Btn></div>
    </form>
  );
}

function CatalogPane(o: { live: LiveSource; target: AddTarget; taken: Set<string>; servers: McpServer[]; keyProfile: ProfileInfo | undefined; onAdded: (names: string[], auth: string[]) => void }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<{ query: string; entries: McpCatalogEntry[]; skipped: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [sel, setSel] = useState<McpCatalogEntry | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    const query = q.trim();
    const my = ++seq.current;
    if (query.length < 2) { setRes(null); setErr(''); setLoading(false); return; }
    setLoading(true);
    const t = setTimeout(() => {
      o.live.mcpCatalogSearch(query).then(
        (r) => { if (seq.current === my) { setRes({ query, ...r }); setErr(''); } },
        (e: unknown) => { if (seq.current === my) setErr(mcpError(e)); },
      ).finally(() => { if (seq.current === my) setLoading(false); });
    }, 400);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  if (sel) return <CatalogInstall live={o.live} target={o.target} entry={sel} taken={o.taken} servers={o.servers} keyProfile={o.keyProfile} onAdded={o.onAdded} onBack={() => setSel(null)} />;
  return (
    <div className="mcp-cat" data-live="mcp-catalog">
      <label className="mcp-search">
        <Icon n="search" s className="dim" />
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Найти сервер: notion, github, postgres, figma…" aria-label="Поиск в каталоге MCP" spellCheck={false} data-live="mcp-catalog-q" />
        {loading && <Icon n="refresh" s className="spin dim" />}
      </label>
      {res === null && err === '' && (
        <div className="dim aa-hint">Официальный каталог MCP (registry.modelcontextprotocol.io) — его ведут авторы протокола. Записи публикуют сами авторы серверов, каталог проверяет только, что имя принадлежит автору, поэтому рядом с названием — кто опубликовал.</div>
      )}
      {err !== '' && <div className="tnote err" role="alert" data-live="mcp-catalog-error">{err}</div>}
      {res !== null && res.entries.length === 0 && !loading && (
        <div className="dim acct-note" data-live="mcp-catalog-empty">По «{res.query}» ничего не нашлось{res.skipped ? ` (ещё ${res.skipped} — в форматах, которые отсюда не ставятся)` : ''}. Попробуйте другое слово или вкладку «Из документации».</div>
      )}
      {res !== null && res.entries.length > 0 && (
        <div className={cx('mcp-cat-list', loading && 'stale')} data-live="mcp-catalog-list">
          {res.entries.map((e) => <CatalogRow key={e.id} e={e} onPick={() => setSel(e)} />)}
        </div>
      )}
      {res !== null && res.skipped > 0 && res.entries.length > 0 && <div className="dim aa-hint">Ещё {res.skipped} — в форматах, которые отсюда не ставятся (mcpb, NuGet).</div>}
    </div>
  );
}

// ─── Черновик: форма сервера (вручную и после вставки) ──────────────────────

function KvRows({ rows, onChange, kind, accountKey }: { rows: KV[]; onChange: (r: KV[]) => void; kind: 'header' | 'env'; accountKey?: string }) {
  const set = (i: number, patch: Partial<KV>): void => onChange(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  return (
    <div className="mcp-kv">
      {rows.map((r, i) => (
        <span key={i} className="mcp-kv-row">
          <input className="mono mcp-kv-name" value={r.name} onChange={(e) => set(i, { name: e.target.value })} placeholder={kind === 'header' ? 'Authorization' : 'API_KEY'} aria-label={kind === 'header' ? 'Заголовок' : 'Переменная'} spellCheck={false} data-live="mcp-kv-name" />
          <ValueInput value={r.value} onChange={(v) => set(i, { value: v })} secret={secretish(r.name)} label="Значение" keyName={r.name} placeholder={kind === 'header' ? 'Bearer …' : 'значение'} {...(accountKey ? { accountKey } : {})} />
          <Btn sm ghost className="ic" onClick={() => onChange(rows.filter((_, k) => k !== i))} aria-label="Убрать"><Icon n="x" s /></Btn>
        </span>
      ))}
      <Btn sm ghost onClick={() => onChange([...rows, { name: '', value: '' }])} data-live="mcp-kv-add"><Icon n="plus" s /> {kind === 'header' ? 'Заголовок' : 'Переменная'}</Btn>
    </div>
  );
}

export function DraftEditor({ d, onChange, taken, keyProfile, compact }: { d: McpDraft; onChange: (d: McpDraft) => void; taken: Set<string>; keyProfile: ProfileInfo | undefined; compact?: boolean }) {
  const nameErr = d.name ? nameError(d.name, taken) : '';
  const key = accountKeyFor(keyProfile, d);
  const warn = draftWarnings(d);
  const set = (patch: Partial<McpDraft>): void => onChange({ ...d, ...patch });
  return (
    <div className={cx('mcp-draft', compact && 'compact')}>
      <div className="row2">
        <label className="pfield"><span>Имя</span>
          <input className="mono" value={d.name} onChange={(e) => set({ name: e.target.value })} maxLength={64} aria-label="Имя MCP-сервера" placeholder="notion" data-live="mcp-name" />
          {nameErr !== '' && <span className="err">{nameErr}</span>}
        </label>
        <div className="pfield"><span>Тип</span>
          <Seg ariaLabel="Тип подключения" options={[['http', 'HTTP'], ['sse', 'SSE'], ['stdio', 'Команда']]} value={d.type} onChange={(t) => set({ type: t })} />
        </div>
        {d.type !== 'stdio'
          ? <label className="pfield grow"><span>Адрес</span><input className="mono" value={d.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://…/mcp" aria-label="Адрес MCP-сервера" spellCheck={false} data-live="mcp-url" /></label>
          : <label className="pfield grow"><span>Команда</span><input className="mono" value={d.command} onChange={(e) => set({ command: e.target.value })} placeholder="npx" aria-label="Команда" spellCheck={false} data-live="mcp-command" /></label>}
      </div>
      {d.type === 'stdio' && (
        <label className="pfield"><span>Аргументы</span><input className="mono" value={d.args} onChange={(e) => set({ args: e.target.value })} placeholder="-y @modelcontextprotocol/server-filesystem /home/yan/projects" aria-label="Аргументы" spellCheck={false} data-live="mcp-args" /></label>
      )}
      <div className="pfield">
        <span>{d.type === 'stdio' ? 'Переменные окружения' : 'Заголовки'}<span className="dim"> · значения уходят только на сервер</span></span>
        {d.type === 'stdio'
          ? <KvRows rows={d.env} onChange={(env) => set({ env })} kind="env" {...(key ? { accountKey: key } : {})} />
          : <KvRows rows={d.headers} onChange={(headers) => set({ headers })} kind="header" {...(key ? { accountKey: key } : {})} />}
      </div>
      {warn.map((w) => <div key={w} className="warn-text aa-hint mcp-warn" data-live="mcp-warning"><Icon n="warn" s />{w}</div>)}
      {d.type === 'stdio' && !compact && <span className="dim aa-hint">Команда запускается на сервере от пользователя службы Perimeter при каждой сессии аккаунта.</span>}
    </div>
  );
}

function ManualPane(o: { live: LiveSource; target: AddTarget; taken: Set<string>; keyProfile: ProfileInfo | undefined; onAdded: (names: string[], auth: string[]) => void }) {
  const [d, setD] = useState<McpDraft>(emptyDraft('http'));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const cfg = draftToConfig(d);
  const nameErr = nameError(d.name, o.taken);
  const add = async () => {
    if (typeof cfg === 'string' || nameErr !== null) return;
    setBusy(true); setErr('');
    const r = await addAll(o.live, o.target, [{ name: d.name, config: cfg }]);
    setBusy(false);
    if (r.errors[d.name] || (!r.servers && o.target.kind === 'account')) { setErr(r.errors[d.name] ?? 'не добавился'); return; }
    o.onAdded([d.name], needsAuth(r.servers, [d.name]));
  };
  const touched = !!(d.name || d.url || d.command);
  return (
    <form className="aa-key" onSubmit={(e) => { e.preventDefault(); void add(); }} data-live="mcp-manual">
      <DraftEditor d={d} onChange={setD} taken={o.taken} keyProfile={o.keyProfile} />
      <div className="aa-status" role="status" data-live="mcp-add-status">
        {busy ? <><Icon n="refresh" s className="spin" /><span className="txt">Добавляем и проверяем подключение (до минуты)…</span></>
          : touched && typeof cfg === 'string' ? <span className="warn-text txt">{cfg}</span>
            : <span className="dim txt">Если сервер попросит вход через свою страницу — кнопка «Войти» появится в списке</span>}
      </div>
      {err !== '' && <div className="tnote err" role="alert" data-live="mcp-add-error">{err}</div>}
      <div className="mf"><span className="sp" /><Btn primary type="submit" disabled={busy || typeof cfg === 'string' || nameErr !== null} data-live="mcp-add-submit">{busy ? 'Добавляю…' : 'Добавить'}</Btn></div>
    </form>
  );
}

const PASTE_HINT = `Например:
{ "mcpServers": { "web-search-prime": { "type": "http", "url": "https://api.z.ai/api/mcp/web_search_prime/mcp", "headers": { "Authorization": "Bearer your_api_key" } } } }

claude mcp add --transport http notion https://mcp.notion.com/mcp

npx -y @upstash/context7-mcp`;

function PastePane(o: { live: LiveSource; target: AddTarget; taken: Set<string>; keyProfile: ProfileInfo | undefined; onAdded: (names: string[], auth: string[]) => void }) {
  const [text, setText] = useState('');
  const [drafts, setDrafts] = useState<McpDraft[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [perr, setPerr] = useState('');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const parse = (t: string) => {
    setText(t);
    setErrors({});
    const r = parseMcpPaste(t);
    const used = new Set(o.taken);
    setDrafts(r.servers.map((d) => { const name = freeName(d.name, used); used.add(name); return { ...d, name }; }));
    setNotes(r.notes);
    setPerr(r.error ?? '');
  };
  const names = drafts.map((d) => d.name);
  const configs = drafts.map((d) => draftToConfig(d));
  const bad = drafts.findIndex((d, i) => typeof configs[i] === 'string' || nameError(d.name, o.taken) !== null || names.indexOf(d.name) !== i);
  const add = async () => {
    if (bad >= 0 || drafts.length === 0) return;
    setBusy(true);
    const r = await addAll(o.live, o.target, drafts.map((d, i) => ({ name: d.name, config: configs[i] as McpConfig })));
    setBusy(false);
    setErrors(r.errors);
    const ok = drafts.filter((d) => r.errors[d.name] === undefined).map((d) => d.name);
    if (Object.keys(r.errors).length === 0 && (r.servers || o.target.kind === 'shared')) { o.onAdded(ok, needsAuth(r.servers, ok)); return; }
    setDrafts(drafts.filter((d) => r.errors[d.name] !== undefined));
  };
  return (
    <form className="aa-key" onSubmit={(e) => { e.preventDefault(); void add(); }} data-live="mcp-paste">
      <label className="pfield"><span>JSON или команда из документации сервера</span>
        <textarea className="mono aa-area mcp-paste" rows={drafts.length ? 4 : 8} value={text} onChange={(e) => parse(e.target.value)} placeholder={PASTE_HINT} spellCheck={false} aria-label="Вставка конфигурации MCP" data-live="mcp-paste-text" />
        <span className="dim aa-hint">Понимаю {'{"mcpServers": …}'} (Claude Desktop, Cursor), {'{"servers": …}'} (VS Code), «claude mcp add …», адрес https://… и строку запуска npx/uvx/docker. Заглушки вроде your_api_key замените ниже.</span>
      </label>
      {perr !== '' && text.trim() !== '' && <div className="warn-text">{perr}</div>}
      {notes.map((n) => <div key={n} className="dim aa-hint">· {n}</div>)}
      {drafts.map((d, i) => (
        <div key={i} className="mcp-draft-card">
          <DraftEditor d={d} onChange={(x) => setDrafts(drafts.map((y, k) => (k === i ? x : y)))} taken={o.taken} keyProfile={o.keyProfile} compact />
          {typeof configs[i] === 'string' && <div className="warn-text aa-hint">{configs[i] as string}</div>}
          {names.indexOf(d.name) !== i && <div className="err aa-hint">имя повторяется во вставке</div>}
          {errors[d.name] !== undefined && <div className="err aa-hint">{errors[d.name]}</div>}
        </div>
      ))}
      <div className="aa-status" role="status" data-live="mcp-add-status">
        {busy && <><Icon n="refresh" s className="spin" /><span className="txt">Добавляем и проверяем подключение (до минуты)…</span></>}
      </div>
      <div className="mf"><span className="sp" /><Btn primary type="submit" disabled={busy || drafts.length === 0 || bad >= 0} data-live="mcp-add-submit">{busy ? 'Добавляю…' : drafts.length > 1 ? `Добавить все (${drafts.length})` : 'Добавить'}</Btn></div>
    </form>
  );
}

export const ADD_TABS: ReadonlyArray<[('catalog' | 'paste' | 'manual'), string]> = [['catalog', 'Каталог'], ['paste', 'Из документации'], ['manual', 'Вручную']];

/**
 * Диалог «Добавить MCP-сервер» (или «Войти: <сервер>»): вкладки каталог / вставка / вручную; цель — аккаунт или все
 * аккаунты (общий список). Закрытие — клик мимо, Esc, кнопка; при закрытии поля с секретами размонтируются.
 */
export function AddMcpDialog({ live, target, servers, taken, keyProfile, login, onClose, onAdded }: {
  live: LiveSource; target: AddTarget; servers: McpServer[]; taken: Set<string>; keyProfile: ProfileInfo | undefined;
  login?: { profile: string; name: string; onDone: () => void }; onClose: () => void; onAdded: (names: string[], auth: string[], shared: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, onClose);
  const [tab, setTab] = useState<(typeof ADD_TABS)[number][0]>('catalog');
  const can = live.can('admin');
  const who = target.kind === 'account' ? accountLabelOf(live.accounts, target.profile) : 'всем аккаунтам';
  const pane = { live, target, taken, servers, keyProfile, onAdded: (names: string[], auth: string[]) => onAdded(names, auth, target.kind === 'shared') };
  return (
    <div className="modal pform aa mcp-dlg" role="dialog" aria-modal="true" aria-label={login ? `Вход: ${login.name}` : 'Добавить MCP-сервер'} ref={ref} data-live="add-mcp-dialog" data-tab={tab}>
      <div className="aa-head">
        <div>
          <h2>{login ? `Вход: ${login.name}` : 'Добавить MCP-сервер'}</h2>
          <p className="sub">{login ? `Аккаунт «${accountLabelOf(live.accounts, login.profile)}` : `Кому: ${who}${target.kind === 'shared' ? ' — выключить у отдельного аккаунта можно в списке' : ''} · ключи и заголовки остаются на сервере`}</p>
        </div>
        <Btn ghost className="ic" onClick={onClose} aria-label="Закрыть" data-live="close-dialog"><Icon n="x" /></Btn>
      </div>
      {login && <McpLoginPanel live={live} profile={login.profile} name={login.name} onDone={login.onDone} />}
      {!login && (
        <>
          <div className="aa-types"><Seg ariaLabel="Откуда сервер" options={ADD_TABS} value={tab} onChange={setTab} /></div>
          {!can && <div className="tnote err">Нет права администратора — MCP-серверы добавляет только администратор.</div>}
          {can && tab === 'catalog' && <CatalogPane {...pane} />}
          {can && tab === 'paste' && <PastePane {...pane} />}
          {can && tab === 'manual' && <ManualPane {...pane} />}
        </>
      )}
      <div className="mf"><span className="sp" /><Btn ghost onClick={onClose} data-live="dialog-cancel">Закрыть</Btn></div>
    </div>
  );
}

/** Вход OAuth в MCP-сервер (cmd:mcp.login.start → ход по loginOf): ссылка — кнопкой, код руками, «Отменить»; done — словами. */
export function McpLoginPanel({ live, profile, name, onDone }: { live: LiveSource; profile: string; name: string; onDone: () => void }) {
  const [loginId, setLoginId] = useState<string | null>(null);
  const [startErr, setStartErr] = useState('');
  const [code, setCode] = useState('');
  const [codeErr, setCodeErr] = useState('');
  const current = useRef<string | null>(null);
  useEffect(() => {
    let on = true;
    setCode(''); setCodeErr(''); setStartErr('');
    void live.mcpLoginStart(profile, name).then((r) => {
      if (!on) { void live.loginCancel(r.loginId).catch(() => undefined); return; }
      current.current = r.loginId;
      setLoginId(r.loginId);
    }, (e: unknown) => { if (on) setStartErr(mcpError(e)); });
    return () => {
      on = false;
      const id = current.current;
      current.current = null;
      // окно закрыли посреди входа — прервать вход на сервере (процесс и вкладка закрываются)
      if (id !== null && !loginOver(live.loginOf(id))) void live.loginCancel(id).catch(() => undefined);
    };
  }, [live, profile, name]); // eslint-disable-line react-hooks/exhaustive-deps
  const sub = useCallback((fn: () => void) => live.subscribe(fn), [live]);
  const get = () => (loginId === null ? null : live.loginOf(loginId) ?? null);
  const ev = useSyncExternalStore(sub, get, get);
  if (startErr !== '') {
    return (
      <>
        <div className="tnote err" role="alert" data-live="mcp-login-error">{startErr}</div>
        <div className="mf"><span className="sp" /><Btn ghost onClick={onDone}>Закрыть</Btn></div>
      </>
    );
  }
  const state = ev?.state;
  if (state === 'done') {
    return (
      <>
        <div className="aa-done" role="status" data-live="mcp-login-done"><Icon n="check" s /><div><b>Вход выполнен — «{name}» подключён</b><div className="dim">доступ сохранён в аккаунте на сервере; сессии аккаунта увидят сервер со следующего запуска</div></div></div>
        <div className="mf"><Btn primary onClick={onDone} data-live="mcp-login-close">Готово</Btn></div>
      </>
    );
  }
  const over = state === 'failed' || state === 'cancelled';
  return (
    <div className="aa-sub" data-live="mcp-login-panel" data-state={ev?.state ?? 'starting'}>
      {ev?.rbError !== undefined && <div className="aa-banner" role="status" data-live="mcp-login-rb-error">Браузер на сервере недоступен ({ev.rbError}) — войдите у себя и вставьте адрес возврата.</div>}
      {state === 'failed' && ev && <div className="tnote err" role="alert" data-live="mcp-login-error">{ev.error || 'вход не удался'}</div>}
      {state === 'cancelled' && <div className="tnote" role="status" data-live="mcp-login-cancelled">Вход прерван.</div>}
      {!over && (
        <>
          <div className="aa-step"><span className="aa-num">1</span><span>Откройте страницу входа — кнопкой (сама не открывается){ev?.rbId ? '. Если страница открылась на сервере сама, вход завершится и без кода.' : ''}</span></div>
          <div className="aa-acts" data-live="mcp-login-acts">
            <Btn sm primary disabled={!ev?.url || !/^https:\/\//.test(ev?.url ?? '')} onClick={() => { if (ev?.url) window.open(ev.url, '_blank', 'noopener'); }} data-live="mcp-login-open"><Icon n="ext" s />Открыть страницу входа</Btn>
            {ev?.url && <button type="button" className="aa-link" onClick={() => { try { void navigator.clipboard?.writeText(ev.url!); } catch { /* буфер недоступен */ } }} data-live="mcp-login-copy">Скопировать ссылку</button>}
            {!ev?.url && <span className="dim">получаем ссылку входа…</span>}
          </div>
          <div className="aa-step"><span className="aa-num">2</span><span>Войдите на сайте сервера — он вернёт адрес с кодом</span></div>
          <div className="aa-step"><span className="aa-num">3</span><span>Вставьте адрес возврата сюда</span></div>
          <form className="aa-code" onSubmit={(e) => { e.preventDefault(); if (loginId !== null && code.trim() !== '') { setCodeErr(''); void live.loginCode(loginId, code.trim()).catch((e2: unknown) => setCodeErr(mcpError(e2))); } }}>
            <input className="mono" value={code} onChange={(e) => setCode(e.target.value)} placeholder="адрес возврата со страницы (http://localhost:…/callback?code=…)" aria-label="Адрес возврата" spellCheck={false} autoComplete="off" data-live="mcp-login-code" />
            <Btn primary type="submit" disabled={loginId === null || code.trim() === '' || ev?.state === 'verifying'} data-live="mcp-login-code-send">{ev?.state === 'verifying' ? 'Проверяю…' : 'Отправить'}</Btn>
          </form>
          {codeErr !== '' && <div className="tnote err" role="alert" data-live="mcp-login-code-error">{codeErr}</div>}
        </>
      )}
      <div className={cx('aa-status', state === 'failed' ? 'bad' : state === 'cancelled' ? '' : 'run')} role="status">
        <span className="dot" />
        <span className="txt" data-live="mcp-login-status">{loginText(ev)}</span>
        <span className="sp" />
        {!over && <Btn sm ghost onClick={() => { if (loginId !== null) void live.loginCancel(loginId).catch(() => undefined); }} data-live="mcp-login-cancel">Отменить</Btn>}
        {over && <Btn sm onClick={onDone} data-live="mcp-login-close">Закрыть</Btn>}
      </div>
    </div>
  );
}

const loginOver = (ev: { state: string } | null | undefined): boolean => ev !== null && ev !== undefined && (ev.state === 'done' || ev.state === 'failed' || ev.state === 'cancelled');
/** Ход входа словами: у MCP — адрес возврата, не код Anthropic. */
function loginText(ev: { state: string; error?: string } | null | undefined): string {
  if (!ev || ev.state === 'starting') return 'Запускаем вход на сервере (claude mcp login)…';
  switch (ev.state) {
    case 'waiting': return 'Ждём входа — на сервере страница открыта сама; завершится и по адресу возврата';
    case 'verifying': return 'Проверяем вход…';
    case 'failed': return ev.error || 'вход не удался';
    case 'cancelled': return 'Вход прерван';
    default: return '';
  }
}
