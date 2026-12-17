// Perimeter v2 на сервере по ssh: разбор статуса/устройств/плана, домен и sslip.io, команды установщика и shim'а
// (что уходит на сервер под root / sudo / пользователем), спаривание — события и подтверждение через stdin.
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { INSTALL_URL, MODEL_VARS, V2ServerInstaller, accountEnvText, accountModelsJson, cleanDomain, localProfiles, parseAccountList, parseDevices, parseStatusV2, parseUninstallPlanV2, probeScript, shimScript, sslipDomain } from './server-install-v2.mjs';

/** Поддельный ssh2-клиент: exec по правилам (match → out/code), stdin — строкой, write — в журнал; скрипт ответа на запись. */
function fakeClient(rules, { onWrite } = {}) {
  const c = { execs: [], stdins: [], writes: [], ended: 0 };
  c.exec = (cmd, cb) => {
    const stream = new EventEmitter();
    stream.stderr = new EventEmitter();
    c.execs.push(cmd);
    stream.write = (data) => { c.writes.push(String(data)); onWrite?.(cmd, String(data), stream); return true; };
    stream.close = () => undefined;
    stream.end = (stdin) => {
      c.stdins.push(String(stdin ?? ''));
      // скрипты уходят через stdin: правило смотрит команду вместе с ним
      const rule = rules.find((r) => r.match.test(`${cmd}\n${stdin ?? ''}`)) ?? { out: '', code: 0 };
      setTimeout(() => {
        if (rule.out) stream.emit('data', Buffer.from(rule.out));
        if (rule.err) stream.stderr.emit('data', Buffer.from(rule.err));
        if (!rule.keepOpen) stream.emit('close', rule.code ?? 0);
      }, rule.delay ?? 0);
    };
    cb(undefined, stream);
  };
  c.end = () => { c.ended += 1; };
  return c;
}

const STATUS_ROOT = 'uid=0\nsudo=no\nmode=system\nssh_user=root\nsvc_user=perimeter\nsvc_home=/home/perimeter\nbase=/home/perimeter/.perimeter-v2\narch=x86_64\nsystemd=yes\nunit_perimeter-v2-host=yes\nunit_perimeter-v2-hub=yes\nunit_perimeter-v2-proxy=yes\nactive_host=active\nactive_hub=active\nactive_proxy=active\ncurrent=app/2.0.0-pre.2\nprevious=app/2.0.0-pre.1\ndomain=perimeter.185.119.17.62.sslip.io\nautoupdate=on\nrunning=2.0.0-pre.2\nbusy=0\n';
const conn = { id: 'c-1', host: '185.119.17.62', port: 22, user: 'root', remotePort: 8792, product: 'v2' };
/** Команда целиком — в кавычках sh: внутренние кавычки экранированы (’\’’); для сравнения возвращаем их. */
const inner = (cmd) => cmd.replaceAll("'\\''", "'");

describe('разбор вывода perimeter-v2', () => {
  it('status → установлено, службы, адрес, версия', () => {
    const st = parseStatusV2(STATUS_ROOT);
    expect(st).toMatchObject({ installed: true, mode: 'system', serviceUser: 'perimeter', base: '/home/perimeter/.perimeter-v2', systemd: true, domain: 'perimeter.185.119.17.62.sslip.io', url: 'https://perimeter.185.119.17.62.sslip.io', autoupdate: true, running: '2.0.0-pre.2', current: 'app/2.0.0-pre.2', previous: 'app/2.0.0-pre.1' });
    expect(st.units).toEqual({ host: true, hub: true, proxy: true });
    expect(st.active).toEqual({ host: 'active', hub: 'active', proxy: 'active' });
    expect(parseStatusV2('mode=user\ndomain=\nautoupdate=off\n')).toMatchObject({ mode: 'user', url: '', autoupdate: false, units: { proxy: false } });
    // аккаунт для сессий: строка account=yes|no (установщик ≥ pre.9); нет строки — нет
    expect(parseStatusV2(`${STATUS_ROOT}account=yes\n`).account).toBe(true);
    expect(parseStatusV2(`${STATUS_ROOT}account=no\n`).account).toBe(false);
    expect(parseStatusV2(STATUS_ROOT).account).toBe(false);
  });
  it('профили этого компьютера: имена, описание, модель, env — только строки; текст окружения — env профиля + модель во всех слотах', () => {
    const file = JSON.stringify({ version: 1, profiles: [
      { name: 'zai', description: 'z.ai GLM · кодинг-план', model: 'glm-5.4', configDir: '/x/.claude', env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'secret-1', BROKEN: 5, EMPTY: '' }, models: [{ id: 'glm-4.6', description: 'быстрая' }, { id: 'glm-5.4' }, { id: 'glm-4.6' }, { id: '' }, { nope: 1 }] },
      { name: 'oauth', description: 'Claude (вход в браузере)', model: 'opus' },
      { description: 'без имени' },
    ] });
    const ps = localProfiles('/nowhere', () => file);
    expect(ps.map((p) => p.name)).toEqual(['zai', 'oauth']);
    expect(ps[0].env).toEqual({ ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'secret-1' });
    expect(ps[1].env).toEqual({});
    // модели профиля — для файла моделей на сервере: без дублей и пустых, модель профиля — первой и по умолчанию
    expect(ps[0].models.map((m) => m.id)).toEqual(['glm-4.6', 'glm-5.4']);
    expect(JSON.parse(accountModelsJson(ps[0]))).toEqual({ default: 'glm-5.4', models: [{ id: 'glm-4.6', description: 'быстрая' }, { id: 'glm-5.4' }] });
    expect(JSON.parse(accountModelsJson({ model: 'm', models: [] }))).toEqual({ default: 'm', models: [{ id: 'm' }] });
    expect(accountModelsJson({ models: [] })).toBe('');
    expect(JSON.parse(accountModelsJson({ model: 'm', models: [{ id: 'x' }] }))).toEqual({ default: 'm', models: [{ id: 'm' }, { id: 'x' }] });
    expect(localProfiles('/nowhere', () => { throw new Error('нет файла'); })).toEqual([]);
    const text = accountEnvText(ps[0]);
    const kv = Object.fromEntries(text.split('\n').map((l) => l.split('=')));
    expect(kv.ANTHROPIC_AUTH_TOKEN).toBe('secret-1');
    expect(kv.ANTHROPIC_BASE_URL).toBe('https://api.z.ai/api/anthropic');
    for (const k of MODEL_VARS) expect(kv[k]).toBe('glm-5.4');
    // свой слот в env профиля не перебивается моделью
    expect(Object.fromEntries(accountEnvText({ model: 'm', env: { ANTHROPIC_DEFAULT_HAIKU_MODEL: 'small' } }).split('\n').map((l) => l.split('=')))).toMatchObject({ ANTHROPIC_MODEL: 'm', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'small' });
    expect(accountEnvText(ps[1])).toBe('ANTHROPIC_MODEL=opus\nANTHROPIC_DEFAULT_SONNET_MODEL=opus\nANTHROPIC_DEFAULT_OPUS_MODEL=opus\nANTHROPIC_DEFAULT_HAIKU_MODEL=opus');
  });
  it('devices --json и uninstall-plan', () => {
    const d = parseDevices('devices.count=1\ndevice={"id":"c0ff","name":"Телефон","platform":"iOS · Chrome","rights":["read","write","perm"]}\n');
    expect(d).toEqual([{ id: 'c0ff', name: 'Телефон', platform: 'iOS · Chrome', rights: ['read', 'write', 'perm'] }]);
    expect(parseDevices('devices.count=0\n')).toEqual([]);
    const plan = parseUninstallPlanV2('base=/home/perimeter/.perimeter-v2\nsize=585M\nsessions=0\nfeeds=0\ndevices=1\nunit_perimeter-v2-host=yes\nunit_perimeter-v2-hub=yes\nunit_perimeter-v2-proxy=yes\nbusy=0\nalways=службы\noptional=данные\n');
    expect(plan).toMatchObject({ base: '/home/perimeter/.perimeter-v2', size: '585M', sessions: false, devices: true, always: 'службы', optional: 'данные' });
    expect(plan.units).toEqual({ host: true, hub: true, proxy: true });
  });
  it('домен: без схемы и пути, мусор — пусто; sslip.io — <имя>.<адрес>.sslip.io', () => {
    expect(cleanDomain(' https://Perimeter.Example.com/pair ')).toBe('perimeter.example.com');
    expect(cleanDomain('perimeter.example.com:8443')).toBe('perimeter.example.com:8443');
    expect(cleanDomain('есть пробел')).toBe('');
    expect(cleanDomain('')).toBe('');
    expect(cleanDomain('<script>')).toBe('');
    expect(sslipDomain('185.119.17.62', () => 'ab12cd')).toBe('ab12cd.185.119.17.62.sslip.io');
    expect(sslipDomain('bad host')).toBe('');
  });
  it('скрипты: зонд сообщает uid и sudo, shim ищет perimeter-v2 у пользователя службы (root) или у себя', () => {
    expect(probeScript('perimeter')).toContain('echo "uid=$(id -u)"');
    expect(probeScript('perimeter')).toContain('sudo -n true');
    expect(shimScript('perimeter')).toContain('d="/home/perimeter/.perimeter-v2"');
    expect(shimScript('perimeter')).toContain('exec "$d/bin/perimeter-v2" "$@"');
    expect(shimScript('perim;eter')).toContain('d="/home/perimeter/.perimeter-v2"');
    expect(shimScript('perimeter')).toContain('exit 3');
  });
});

describe('V2ServerInstaller на поддельном ssh', () => {
  it('статус под root: установлено; соединение закрыто', async () => {
    const c = fakeClient([{ match: /perimeter-v2/, out: STATUS_ROOT }]);
    const inst = new V2ServerInstaller({ connect: async () => c });
    const st = await inst.status(conn);
    expect(st).toMatchObject({ ok: true, installed: true, access: 'root', serviceUser: 'perimeter', domain: 'perimeter.185.119.17.62.sslip.io', running: '2.0.0-pre.2' });
    expect(c.execs[0]).toContain('mktemp'); // скрипт зонда — через stdin, в команде только обёртка
    expect(c.ended).toBe(1);
  });
  it('статус: shim нет → не установлен, но под кем окажемся — известно (root / sudo / user)', async () => {
    const root = new V2ServerInstaller({ connect: async () => fakeClient([{ match: /perimeter-v2/, out: 'uid=0\nsudo=no\nОШИБКА: Perimeter v2 на сервере не установлен\n', code: 3 }]) });
    expect(await root.status(conn)).toEqual({ ok: true, installed: false, access: 'root', serviceUser: 'perimeter', installing: false });
    const sudo = new V2ServerInstaller({ connect: async () => fakeClient([{ match: /perimeter-v2/, out: 'uid=1000\nsudo=yes\nОШИБКА: Perimeter v2 на сервере не установлен\n', code: 3 }]) });
    expect(await sudo.status(conn)).toMatchObject({ ok: true, installed: false, access: 'sudo' });
    const user = new V2ServerInstaller({ connect: async () => fakeClient([{ match: /perimeter-v2/, out: 'uid=1000\nsudo=no\nОШИБКА: Perimeter v2 на сервере не установлен\n', code: 3 }]) });
    expect(await user.status(conn)).toMatchObject({ ok: true, installed: false, access: 'user' });
    expect(await sudo.status({ ...conn, serviceUser: 'pv2' })).toMatchObject({ serviceUser: 'pv2' });
  });
  it('установка под root: одна команда установщика с доменом и пользователем службы, без sudo; ход — построчно', async () => {
    const lines = [];
    const c = fakeClient([{ match: /perimeter-v2/, out: STATUS_ROOT.replace(/domain=[^\n]*\n/, 'domain=\n') }, { match: /install\.sh/, out: 'релиз v2.0.0-pre.2: качаю…\nготово: Perimeter v2 2.0.0-pre.2\n' }]);
    const inst = new V2ServerInstaller({ connect: async () => c });
    const r = await inst.install(conn, { domain: 'https://perimeter.example.com/x' }, (l) => lines.push(l));
    expect(r).toMatchObject({ ok: true, domain: 'perimeter.example.com', access: 'root' });
    expect(r.message).toBe('готово: Perimeter v2 2.0.0-pre.2');
    const cmd = inner(c.execs.find((x) => x.includes('install.sh')));
    expect(cmd).toBe(`sh -c 'curl -fsSL ${INSTALL_URL} | sh -s -- --auto-update --domain 'perimeter.example.com' --user 'perimeter''`);
    expect(cmd).not.toContain('sudo');
    expect(lines[0]).toBe('публичный адрес: https://perimeter.example.com');
  });
  it('установка с sudo: команда под sudo -n и с пользователем службы; без прав — без sudo и без пользователя службы, домен невозможен', async () => {
    const status = (out) => fakeClient([{ match: /perimeter-v2/, out }, { match: /install\.sh/, out: 'готово: Perimeter v2\n' }]);
    const sudo = new V2ServerInstaller({ connect: async () => status('uid=1000\nsudo=yes\nОШИБКА: не установлен\n') });
    const r1 = await sudo.install({ ...conn, user: 'dev' }, { domain: 'a.example.com' });
    expect(r1).toMatchObject({ ok: true, access: 'sudo' });
    const user = new V2ServerInstaller({ connect: async () => status('uid=1000\nsudo=no\nОШИБКА: не установлен\n') });
    expect(await user.install({ ...conn, user: 'dev' }, { domain: 'a.example.com' })).toMatchObject({ ok: false, message: expect.stringContaining('без root') });
    const cu = status('uid=1000\nsudo=no\nОШИБКА: не установлен\n');
    const iu = new V2ServerInstaller({ connect: async () => cu });
    expect(await iu.install({ ...conn, user: 'dev' }, {})).toMatchObject({ ok: true, access: 'user' });
    expect(inner(cu.execs.find((x) => x.includes('install.sh')))).toBe(`sh -c 'curl -fsSL ${INSTALL_URL} | sh -s -- --auto-update'`);
    const cs = status('uid=1000\nsudo=yes\nОШИБКА: не установлен\n');
    const is = new V2ServerInstaller({ connect: async () => cs });
    await is.install({ ...conn, user: 'dev', serviceUser: 'pv2' }, { domain: 'b.example.com' });
    expect(inner(cs.execs.find((x) => x.includes('install.sh')))).toBe(`sudo -n sh -c 'curl -fsSL ${INSTALL_URL} | sh -s -- --auto-update --domain 'b.example.com' --user 'pv2''`);
  });
  it('на сервере, где v2 уже стоит под другим пользователем службы, установщик зовётся с ним, а не с запрошенным', async () => {
    const c = fakeClient([{ match: /status/, out: STATUS_ROOT }, { match: /install\.sh/, out: 'готово\n' }]);
    const inst = new V2ServerInstaller({ connect: async () => c });
    const r = await inst.install({ ...conn, serviceUser: 'other' }, {});
    expect(r.ok).toBe(true);
    expect(inner(c.execs.find((x) => x.includes('install.sh')))).toContain(`--user 'perimeter'`);
  });
  it('окружение аккаунта — файлом 0600 через stdin, установщику --env-file, после — убран', async () => {
    const rules = [{ match: /perimeter-v2/, out: STATUS_ROOT }, { match: /mktemp \/tmp\/perimeter-account/, out: '/tmp/perimeter-account.Ab12Cd\n' }, { match: /install\.sh/, out: 'готово\n' }, { match: /rm -f/, out: '' }];
    const c = fakeClient(rules);
    const inst = new V2ServerInstaller({ connect: async () => c });
    const r = await inst.install(conn, { envText: 'ANTHROPIC_AUTH_TOKEN=fake\n' });
    expect(r.ok).toBe(true);
    const mk = c.execs.find((x) => x.includes('mktemp /tmp/perimeter-account'));
    expect(mk).toContain('umask 077');
    expect(inner(c.execs.find((x) => x.includes('install.sh')))).toContain(`--env-file '/tmp/perimeter-account.Ab12Cd'`);
    expect(c.execs.some((x) => x.includes("rm -f '/tmp/perimeter-account.Ab12Cd'"))).toBe(true);
  });
  it('аккаунт на сервер: профиль → файл 0600 через stdin, `perimeter-v2 account <файл>`, после — убран; null — account -; старый установщик — «обновите»', async () => {
    const out = (extra) => `uid=0\nsudo=no\n${STATUS_ROOT.slice(STATUS_ROOT.indexOf('mode='))}${extra}`;
    const rules = [
      { match: /status/, out: out('account=no\n') },
      { match: /mktemp \/tmp\/perimeter-account/, out: '/tmp/perimeter-account.Xy1234\n' },
      { match: /mktemp \/tmp\/perimeter-models/, out: '/tmp/perimeter-models.Mk1\n' },
      { match: /'account' '\/tmp\/perimeter-account\.Xy1234'/, out: 'файл окружения аккаунта: 2 строк(и) — значения не печатаю\nмодели аккаунта: …/models.json\nготово: аккаунт на сервере — сессии заведутся\n' },
      { match: /rm -f/, out: '' },
    ];
    const c = fakeClient(rules);
    const inst = new V2ServerInstaller({ connect: async () => c });
    const r = await inst.account(conn, { envText: 'ANTHROPIC_AUTH_TOKEN=fake\nANTHROPIC_BASE_URL=https://gw\n', modelsJson: JSON.stringify({ default: 'glm-5.4', models: [{ id: 'glm-5.4' }] }) });
    expect(r).toEqual({ ok: true, message: 'готово: аккаунт на сервере — сессии заведутся' });
    // файл моделей — второй временный файл и второй аргумент; после команды убран
    const mkM = c.execs.find((x) => x.includes('mktemp /tmp/perimeter-models'));
    expect(mkM).toContain('umask 077');
    expect(c.stdins.some((x) => x.includes("'account' '/tmp/perimeter-account.Xy1234' '/tmp/perimeter-models.Mk1'") || x.includes("'account' '/tmp/perimeter-account.Xy1234' '/tmp/perimeter-models."))).toBe(true);
    const mk = c.execs.find((x) => x.includes('mktemp /tmp/perimeter-account'));
    expect(mk).toContain('umask 077');
    // скрипт shim с аргументами уходит через stdin (сам аргумент «account» и файл — в нём)
    expect(c.stdins.some((x) => x.includes("'account' '/tmp/perimeter-account.Xy1234'"))).toBe(true);
    expect(c.execs.some((x) => x.includes("rm -f '/tmp/perimeter-account.Xy1234'"))).toBe(true);
    // убрать: без файла, аргумент «-»; файл окружения не передаётся
    const cr = fakeClient([{ match: /status/, out: out('account=yes\n') }, { match: /'account' '-'/, out: 'аккаунт убран: … удалён\nготово: аккаунта на сервере нет\n' }]);
    const rr = await new V2ServerInstaller({ connect: async () => cr }).account(conn, { envText: null });
    expect(rr).toEqual({ ok: true, message: 'готово: аккаунта на сервере нет' });
    expect(cr.execs.some((x) => x.includes('mktemp /tmp/perimeter-account'))).toBe(false);
    expect(cr.stdins.some((x) => x.includes("'account' '-'"))).toBe(true);
    // на сервере установщик без команды account
    const co = fakeClient([{ match: /status/, out: out('') }, { match: /mktemp \/tmp\/perimeter-account/, out: '/tmp/perimeter-account.Xy1234\n' }, { match: /'account'/, out: 'Perimeter v2: не знаю команду «account» — perimeter-v2 help\n', code: 2 }, { match: /rm -f/, out: '' }]);
    expect(await new V2ServerInstaller({ connect: async () => co }).account(conn, { envText: 'A=b\n' })).toMatchObject({ ok: false, message: expect.stringContaining('Обновить до новейшего') });
    expect(co.execs.some((x) => x.includes("rm -f '/tmp/perimeter-account.Xy1234'"))).toBe(true);
  });
  it('профили на сервере: add — `account add <имя> <env> <модели> <описание>` с двумя файлами 0600, remove, list — разбор строк', async () => {
    const out = (extra) => `uid=0\nsudo=no\n${STATUS_ROOT.slice(STATUS_ROOT.indexOf('mode='))}${extra}`;
    const rules = [
      { match: /status/, out: out('account=yes\nprofiles=1\n') },
      { match: /mktemp \/tmp\/perimeter-account/, out: '/tmp/perimeter-account.A1\n' },
      { match: /mktemp \/tmp\/perimeter-models/, out: '/tmp/perimeter-models.M1\n' },
      { match: /'account' 'add'/, out: 'готово: профиль «zai2» на сервере — сессии с ним заведутся\n' },
      { match: /rm -f/, out: '' },
    ];
    const c = fakeClient(rules);
    const inst = new V2ServerInstaller({ connect: async () => c });
    const r = await inst.account(conn, { action: 'add', name: 'zai2', envText: 'ANTHROPIC_AUTH_TOKEN=x\n', modelsJson: '{"default":"m","models":[{"id":"m"}]}', description: 'второй ключ' });
    expect(r).toEqual({ ok: true, message: 'готово: профиль «zai2» на сервере — сессии с ним заведутся' });
    expect(c.stdins.some((x) => x.includes("'account' 'add' 'zai2' '/tmp/perimeter-account.A1' '/tmp/perimeter-models.M1' 'второй ключ'"))).toBe(true);
    expect(c.execs.some((x) => x.includes("rm -f '/tmp/perimeter-account.A1'"))).toBe(true);
    expect(c.execs.some((x) => x.includes("rm -f '/tmp/perimeter-models.M1'"))).toBe(true);
    // плохое имя — отказ без ssh-команды; remove — `account remove <имя>` без файлов
    const bad = fakeClient([{ match: /status/, out: out('') }]);
    expect(await new V2ServerInstaller({ connect: async () => bad }).account(conn, { action: 'add', name: 'Bad Name', envText: 'A=b' })).toMatchObject({ ok: false, message: expect.stringContaining('латиница') });
    expect(bad.stdins.some((x) => x.includes("'account' 'add'"))).toBe(false);
    const cr = fakeClient([{ match: /status/, out: out('') }, { match: /'account' 'remove' 'zai2'/, out: 'готово: профиль «zai2» убран с сервера\n' }]);
    expect(await new V2ServerInstaller({ connect: async () => cr }).account(conn, { action: 'remove', name: 'zai2' })).toEqual({ ok: true, message: 'готово: профиль «zai2» убран с сервера' });
    expect(await new V2ServerInstaller({ connect: async () => cr }).account(conn, { action: 'remove', name: '' })).toMatchObject({ ok: false });
    // list: аккаунт по умолчанию и профили по табам
    const cl = fakeClient([{ match: /status/, out: out('') }, { match: /'account' 'list'/, out: 'default=аккаунт по умолчанию\nprofile=zai2\tdescription=z.ai второй\tmodel=glm-5.4\tmodels=13\nprofile=bare\tdescription=\tmodel=\tmodels=0\n' }]);
    expect(await new V2ServerInstaller({ connect: async () => cl }).accountList(conn)).toEqual({ ok: true, defaultAccount: true, profiles: [{ name: 'zai2', description: 'z.ai второй', model: 'glm-5.4', models: 13 }, { name: 'bare', description: '', model: '', models: 0 }] });
    expect(parseAccountList('default=нет\n')).toEqual({ defaultAccount: false, profiles: [] });
    expect(parseStatusV2(`${STATUS_ROOT}profiles=2\n`).profiles).toBe(2);
  });
  it('shim-команды: status/devices/uninstall идут perimeter-v2; под sudo — через sudo -n', async () => {
    const rules = [{ match: /status/, out: 'uid=0\nsudo=no\n' }, { match: /'devices'/, out: 'devices.count=1\ndevice={"id":"ab","name":"Т","rights":[]}\n' }];
    const c = fakeClient(rules);
    const inst = new V2ServerInstaller({ connect: async () => c });
    const d = await inst.devices(conn);
    expect(d).toMatchObject({ ok: true, devices: [{ id: 'ab', name: 'Т', rights: [] }] });
    // скрипт shim с аргументами уходит через stdin: "$@" — сами аргументы, "$0" — служебный
    expect(c.execs.at(-1)).toContain('sh -c \'f=$(mktemp)');
    const cs = fakeClient([{ match: /status/, out: 'uid=1000\nsudo=yes\n' }, { match: /'devices'/, out: 'devices.count=0\n' }]);
    expect(await new V2ServerInstaller({ connect: async () => cs }).devices({ ...conn, user: 'dev' })).toMatchObject({ ok: true, devices: [] });
    expect(inst.shimCommand('sudo', 'perimeter', ['devices', '--json'])).toMatch(/^sudo -n sh -c '.*' sh 'devices' '--json'$/);
    expect(inst.shimCommand('root', 'perimeter', ['status'])).toMatch(/^sh -c '.*' sh 'status'$/);
    expect(await new V2ServerInstaller({ connect: async () => fakeClient([{ match: /perimeter-v2/, out: 'uid=0\nsudo=no\n' }]) }).revoke(conn, 'not hex')).toMatchObject({ ok: false });
  });
  it('спаривание: события ticket → joined, подтверждение — «y» в stdin, итог ok', async () => {
    // зонд статуса — по правилу; pair — отдельный поток: выдаёт билет, а на «y» отвечает joined + done
    const c = fakeClient([{ match: /status/, out: STATUS_ROOT }]);
    const origExec = c.exec;
    c.exec = (cmd, cb) => {
      if (!cmd.includes("'pair'")) { origExec(cmd, cb); return; }
      c.execs.push(cmd);
      const stream = new EventEmitter();
      stream.stderr = new EventEmitter();
      setTimeout(() => stream.emit('data', Buffer.from('pair.pairId=p1\npair.url=https://perimeter.185.119.17.62.sslip.io/pair#p=p1&s=s1\npair.code=300484\npair.expiresAt=1\n')), 1);
      stream.write = (data) => {
        c.writes.push(String(data));
        setTimeout(() => { stream.emit('data', Buffer.from('pair.joined=Телефон · PWA\npair.platform=iOS · Safari\npair.rights=read,write,perm\npair.done=ok\npair.origin=https://perimeter.185.119.17.62.sslip.io\n')); stream.emit('close', 0); }, 2);
        return true;
      };
      cb(undefined, stream);
    };
    const inst = new V2ServerInstaller({ connect: async () => c });
    const events = [];
    const r = await inst.pair(conn, { name: 'Телефон', onEvent: (ev) => events.push(ev) });
    expect(r.ok).toBe(true);
    // билет приходит без нашего участия; подтверждаем после joined
    await new Promise((res) => setTimeout(res, 10));
    r.handle.confirm();
    const done = await r.done;
    expect(done).toMatchObject({ ok: true, origin: 'https://perimeter.185.119.17.62.sslip.io' });
    expect(c.writes).toEqual(['y\n']);
    expect(events.map((e) => e.type).filter((t, i, a) => t !== a[i - 1])).toEqual(['ticket', 'joined', 'done']);
    expect(events[1]).toMatchObject({ url: 'https://perimeter.185.119.17.62.sslip.io/pair#p=p1&s=s1', code: '300484' });
    expect(c.execs.at(-1)).toContain("'pair' '--json' 'Телефон'");
  });
  it('спаривание без публичного адреса — отказ с подсказкой; не установлено — отказ', async () => {
    const inst = new V2ServerInstaller({ connect: async () => fakeClient([{ match: /status/, out: STATUS_ROOT.replace(/domain=[^\n]*\n/, 'domain=\n') }]) });
    expect(await inst.pair(conn, {})).toMatchObject({ ok: false, message: expect.stringContaining('Публичный доступ') });
    const none = new V2ServerInstaller({ connect: async () => fakeClient([{ match: /perimeter-v2/, out: 'uid=0\nsudo=no\nОШИБКА: нет\n', code: 3 }]) });
    expect(await none.pair(conn, {})).toMatchObject({ ok: false });
    expect(await none.devices(conn)).toMatchObject({ ok: false });
  });
  it('уход: план и uninstall с флажком данных', async () => {
    const c = fakeClient([{ match: /status/, out: 'uid=0\nsudo=no\n' }, { match: /'uninstall-plan'/, out: 'base=/home/perimeter/.perimeter-v2\nsize=585M\nsessions=1\ndevices=1\nunit_perimeter-v2-host=yes\nalways=службы\n' }, { match: /'uninstall' '1' '0'/, out: 'Perimeter v2 убран с сервера.\n' }]);
    const inst = new V2ServerInstaller({ connect: async () => c });
    const plan = await inst.uninstallPlan(conn);
    expect(plan).toMatchObject({ ok: true, size: '585M', sessions: true, devices: true });
    const r = await inst.uninstall(conn, { keepData: true });
    expect(r).toMatchObject({ ok: true, message: 'Perimeter v2 убран с сервера.' });
    expect(c.execs.at(-1)).toContain('rm -f'); // обёртка runScript; аргументы — в скрипте через stdin
  });
});
