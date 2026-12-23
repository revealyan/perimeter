// Мост main↔рендерер (contextIsolation): подключения VPS и их туннели, проброс портов, уведомления, автозапуск.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('perimeterIPC', {
  onTunnelStatus(cb) {
    ipcRenderer.on('perimeter:tunnel-status', (_e, status) => cb(status));
    return ipcRenderer.invoke('perimeter:tunnel-status');
  },
  notify(title, body) {
    if (localStorage.getItem('perimeter:notify') === 'off') return;
    ipcRenderer.invoke('perimeter:notify', { title, body });
  },
  autoLaunch() {
    return ipcRenderer.invoke('perimeter:auto-launch');
  },
  setAutoLaunch(enabled) {
    return ipcRenderer.invoke('perimeter:set-auto-launch', enabled);
  },
  localSupervisor() {
    return ipcRenderer.invoke('perimeter:local-supervisor');
  },
  /** transport: 'stdio' (по умолчанию) | 'tcp' */
  startLocalSupervisor(transport) {
    return ipcRenderer.invoke('perimeter:start-local-supervisor', transport);
  },
  // ─── stdio-транспорт: кадры окна ↔ main по IPC (ни одного локального порта) ───
  /** открыть поток кадров подключения (connId — id VPS или 'local'); → { ok, status } */
  transportOpen(connId) {
    return ipcRenderer.invoke('perimeter:transport-open', { connId });
  },
  /** туннель VPS пересобрать (окно рвёт соединение само: ssh в зомби) → { ok } */
  transportReset(connId) {
    return ipcRenderer.invoke('perimeter:transport-reset', { connId });
  },
  /** кадр (строка JSON) в main — без ответа */
  transportSend(connId, data) {
    if (typeof data === 'string' && data) ipcRenderer.send('perimeter:transport-send', { connId, data });
  },
  onTransportFrame(cb) {
    const h = (_e, arg) => cb(String(arg?.connId ?? ''), String(arg?.data ?? ''));
    ipcRenderer.on('perimeter:transport-frame', h);
    return () => ipcRenderer.removeListener('perimeter:transport-frame', h);
  },
  onTransportClose(cb) {
    const h = (_e, arg) => cb(String(arg?.connId ?? ''));
    ipcRenderer.on('perimeter:transport-close', h);
    return () => ipcRenderer.removeListener('perimeter:transport-close', h);
  },
  stopLocalSupervisor() {
    return ipcRenderer.invoke('perimeter:stop-local-supervisor');
  },
  onLocalSupervisorStatus(cb) {
    ipcRenderer.on('perimeter:local-sup-status', (_e, status) => cb(status));
    return ipcRenderer.invoke('perimeter:local-supervisor');
  },
  // ─── локальная среда v2 («Этот компьютер» на v2): вид { status, wsUrl, hostPort, hubPort, version } ───
  v2LocalStatus() {
    return ipcRenderer.invoke('perimeter:v2-local-status');
  },
  startV2Local() {
    return ipcRenderer.invoke('perimeter:start-v2-local');
  },
  stopV2Local() {
    return ipcRenderer.invoke('perimeter:stop-v2-local');
  },
  /** подписка на изменения вида + текущий вид */
  onV2LocalStatus(cb) {
    ipcRenderer.on('perimeter:v2-local-status', (_e, view) => cb(view));
    return ipcRenderer.invoke('perimeter:v2-local-status');
  },
  // ─── хаб-адаптер «бета → хаб» (Н2): по одному на среду — 'local' или id VPS; вид { status, wsUrl, hubPort, upstream, version } ───
  betaHubStatus(connId) {
    return ipcRenderer.invoke('perimeter:beta-hub-status', { connId });
  },
  startBetaHub(connId) {
    return ipcRenderer.invoke('perimeter:start-beta-hub', { connId });
  },
  stopBetaHub(connId) {
    return ipcRenderer.invoke('perimeter:stop-beta-hub', { connId });
  },
  /** событие вида с connId; резолвится текущим списком видов [{ connId, …вид }]; dispose() — отписаться */
  onBetaHubStatus(cb) {
    const h = (_e, v) => cb(v);
    ipcRenderer.on('perimeter:beta-hub-status', h);
    const current = ipcRenderer.invoke('perimeter:beta-hubs');
    current.dispose = () => { ipcRenderer.removeListener('perimeter:beta-hub-status', h); };
    return current;
  },
  pickFolder() {
    return ipcRenderer.invoke('perimeter:pick-folder');
  },
  pathExists(p) {
    return ipcRenderer.invoke('perimeter:path-exists', p);
  },
  // ─── подключения VPS (как в Happy): несколько, у каждого свой ssh-туннель ───
  connections() {
    return ipcRenderer.invoke('perimeter:connections');
  },
  onConnections(cb) {
    ipcRenderer.on('perimeter:connections', (_e, list) => cb(list));
    return ipcRenderer.invoke('perimeter:connections');
  },
  addConnection(c) {
    return ipcRenderer.invoke('perimeter:add-connection', c);
  },
  updateConnection(id, patch) {
    return ipcRenderer.invoke('perimeter:update-connection', { id, patch });
  },
  removeConnection(id) {
    return ipcRenderer.invoke('perimeter:remove-connection', id);
  },
  /** настройки приложения (автообновление supervisor'а на серверах) */
  appSettings() { return ipcRenderer.invoke('perimeter:app-settings'); },
  clipboardImage() { return ipcRenderer.invoke('perimeter:clipboard-image'); },
  setAppSettings(patch) { return ipcRenderer.invoke('perimeter:set-app-settings', patch); },
  /** ход автообновления supervisor'а на сервере: waiting | updating | done | failed */
  onServerUpdate(cb) {
    const h = (_e, ev) => cb(ev);
    ipcRenderer.on('perimeter:server-update', h);
    return () => ipcRenderer.removeListener('perimeter:server-update', h);
  },
  /** обновление приложения: состояние, подписка, проверить сейчас, перезапустить и поставить */
  updateState() { return ipcRenderer.invoke('perimeter:update-state'); },
  /** версия приложения синхронно — для «Общие», если состояние обновления от main не пришло */
  appVersion() { return ipcRenderer.sendSync('perimeter:app-version'); },
  updateCheck() { return ipcRenderer.invoke('perimeter:update-check'); },
  updateInstall() { return ipcRenderer.invoke('perimeter:update-install'); },
  onUpdate(cb) {
    const h = (_e, s) => cb(s);
    ipcRenderer.on('perimeter:update', h);
    return () => ipcRenderer.removeListener('perimeter:update', h);
  },
  /** вход паролем один раз → ключ приложения на сервере; пароль дальше не живёт */
  setupKey(c) {
    return ipcRenderer.invoke('perimeter:setup-key', c);
  },
  testConnection(c) {
    return ipcRenderer.invoke('perimeter:test-connection', c);
  },
  pickKeyFile() {
    return ipcRenderer.invoke('perimeter:pick-key-file');
  },
  // ─── проброс портов (как в VS Code Remote SSH) ───
  forwardPort(remotePort, connId) {
    return ipcRenderer.invoke('perimeter:forward-port', { remotePort, ...(connId ? { connId } : {}) });
  },
  unforwardPort(remotePort, connId) {
    return ipcRenderer.invoke('perimeter:unforward-port', { remotePort, ...(connId ? { connId } : {}) });
  },
  forwards() {
    return ipcRenderer.invoke('perimeter:forwards');
  },
  // резолвится текущим списком; dispose() — отписаться (мост пульта v2 пересоздаётся при смене среды, Э3-4)
  onForwards(cb) {
    const listener = (_e, list) => cb(list);
    ipcRenderer.on('perimeter:forwards', listener);
    const current = ipcRenderer.invoke('perimeter:forwards');
    current.dispose = () => { ipcRenderer.removeListener('perimeter:forwards', listener); };
    return current;
  },
  // ─── supervisor на сервере (АДР 004): статус, установка/обновление, откат, ход установки ───
  serverStatus(connId) {
    return ipcRenderer.invoke('perimeter:server-status', connId);
  },
  serverInstall(connId, serviceUser) {
    return ipcRenderer.invoke('perimeter:server-install', { id: connId, ...(serviceUser !== undefined ? { serviceUser } : {}) });
  },
  serverRollback(connId) {
    return ipcRenderer.invoke('perimeter:server-rollback', connId);
  },
  /** поставить возможность сервера: git | terminal | browser | docker */
  serverFeature(connId, name) {
    return ipcRenderer.invoke('perimeter:server-feature', { id: connId, name });
  },
  serverPackages(connId, pkgs) {
    return ipcRenderer.invoke('perimeter:server-packages', { id: connId, pkgs });
  },
  /** «чистка после себя»: что уйдёт с сервера (только читает) */
  serverUninstallPlan(connId) {
    return ipcRenderer.invoke('perimeter:server-uninstall-plan', connId);
  },
  /** убрать Perimeter с сервера; dry — сухой прогон (перечислить, ничего не удаляя) */
  serverUninstall(connId, opts) {
    return ipcRenderer.invoke('perimeter:server-uninstall', { id: connId, ...opts });
  },
  // ─── публичный адрес беты (23.12): Caddy на сервере, наружу только /hooks/* → слушатель вебхуков supervisor'а ───
  /** что с публичным адресом: { ok, publicDomain, publicPort, caddy, caddyActive, managed, plan } */
  publicStatus(connId) {
    return ipcRenderer.invoke('perimeter:public-status', connId);
  },
  /** включить: свой домен или автоматический <имя>.<ip>.sslip.io (sslip) */
  publicEnable(connId, opts, serviceUser) {
    return ipcRenderer.invoke('perimeter:public-enable', { id: connId, domain: opts?.domain ?? '', sslip: opts?.sslip === true, ...(serviceUser !== undefined ? { serviceUser } : {}) });
  },
  /** выключить: Caddy снят, supervisor без слушателя */
  publicDisable(connId) {
    return ipcRenderer.invoke('perimeter:public-disable', { id: connId });
  },
  /** отвечает ли адрес: GET https://<домен>/hooks/github без подписи → код слушателя (401/404/405 — на месте) */
  publicCheck(domain) {
    return ipcRenderer.invoke('perimeter:public-check', { domain: String(domain ?? '') });
  },
  /** какой автоматический адрес получится на сервере (показать до включения) */
  publicSslip(connId) {
    return ipcRenderer.invoke('perimeter:public-sslip', connId);
  },
  onServerLog(cb) {
    const h = (_e, m) => cb(m);
    ipcRenderer.on('perimeter:server-log', h);
    return () => ipcRenderer.removeListener('perimeter:server-log', h);
  },
  // ─── Perimeter v2 на сервере: установка одной командой, публичный адрес, спаривание по QR, устройства, уход ───
  v2Status(connId) {
    return ipcRenderer.invoke('perimeter:v2-status', connId);
  },
  /** domain — свой домен; sslip: true — автоматический <имя>.<адрес>.sslip.io; envText — окружение аккаунта Claude */
  v2Install(connId, opts) {
    return ipcRenderer.invoke('perimeter:v2-install', { id: connId, ...(opts ?? {}) });
  },
  v2SslipDomain(connId) {
    return ipcRenderer.invoke('perimeter:v2-sslip', connId);
  },
  v2PairStart(connId, name) {
    return ipcRenderer.invoke('perimeter:v2-pair-start', { id: connId, name });
  },
  v2PairConfirm(connId) {
    return ipcRenderer.invoke('perimeter:v2-pair-confirm', connId);
  },
  v2PairCancel(connId) {
    return ipcRenderer.invoke('perimeter:v2-pair-cancel', connId);
  },
  /** ход спаривания: ticket (ссылка и код) → joined (устройство ждёт подтверждения) → done | failed */
  onV2Pair(cb) {
    const h = (_e, ev) => cb(ev);
    ipcRenderer.on('perimeter:v2-pair', h);
    return () => ipcRenderer.removeListener('perimeter:v2-pair', h);
  },
  v2Devices(connId) {
    return ipcRenderer.invoke('perimeter:v2-devices', connId);
  },
  v2Revoke(connId, deviceId) {
    return ipcRenderer.invoke('perimeter:v2-revoke', { id: connId, deviceId });
  },
  /** профили аккаунтов этого компьютера — без значений env */
  v2Profiles() {
    return ipcRenderer.invoke('perimeter:v2-profiles');
  },
  /** аккаунты для сессий на сервере: default (профиль по имени → аккаунт по умолчанию; null — убрать), add (профиль → профиль на сервере <name>), remove (name) */
  v2Account(connId, arg) {
    return ipcRenderer.invoke('perimeter:v2-account', { id: connId, ...(typeof arg === 'string' || arg === null ? { profile: arg } : arg) });
  },
  v2AccountList(connId) {
    return ipcRenderer.invoke('perimeter:v2-account-list', connId);
  },
  v2UninstallPlan(connId) {
    return ipcRenderer.invoke('perimeter:v2-uninstall-plan', connId);
  },
  v2Uninstall(connId, opts) {
    return ipcRenderer.invoke('perimeter:v2-uninstall', { id: connId, ...(opts ?? {}) });
  },
  tunnelInfo() {
    return ipcRenderer.invoke('perimeter:tunnel-info');
  },
  openExternal(url) {
    return ipcRenderer.invoke('perimeter:open-external', url);
  },
  /** «Не засыпать»: держит систему бодрой, пока рендерер не выключит (сессии закончили работу). */
  setKeepAwake(enabled) {
    return ipcRenderer.invoke('perimeter:keep-awake', enabled);
  },
});
