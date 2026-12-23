// IPC-мост из main (preload) — подключения VPS и их туннели, проброс портов, уведомления, автозапуск
export {};

declare global {
  /** Подключение VPS — то, что вводят в форме (секретов нет: только путь к ключу). */
  interface PerimeterConnInput {
    name: string;
    host: string;
    /** порт ssh, по умолчанию 22 */
    port?: number;
    user: string;
    /** путь к приватному ключу на этой машине; нет — ~/.ssh/id_ed25519|id_rsa|id_ecdsa и ssh-agent */
    privateKey?: string;
    /** порт supervisor'а на VPS, по умолчанию 8790 */
    remotePort?: number;
    /** под кем работает supervisor при входе под root (установщик, АДР 004); пусто — из юнита службы */
    serviceUser?: string;
    /** 'tcp' (по умолчанию) — локальный порт → ssh-проброс → websocket; 'stdio' — кадры по строкам через ssh-канал, без портов */
    transport?: 'tcp' | 'stdio';
    /** что ставится на сервере: 'v2' — Perimeter v2 (хаб на 8792, пульт v2); 'beta' (по умолчанию) — supervisor */
    product?: 'beta' | 'v2';
    /** публичный адрес пульта v2 (после «Публичного доступа»: свой домен или <имя>.<адрес>.sslip.io) */
    publicDomain?: string;
  }
  /** Статус Perimeter v2 на сервере (perimeter-v2 status): не установлен — installed: false и под кем окажемся. */
  interface PerimeterV2Status {
    ok: boolean;
    message?: string;
    /** root | sudo | user — как команда окажется на сервере */
    access?: 'root' | 'sudo' | 'user';
    serviceUser?: string;
    installing?: boolean;
    installed?: boolean;
    mode?: 'user' | 'system';
    base?: string;
    units?: { host: boolean; hub: boolean; proxy: boolean };
    active?: { host: string; hub: string; proxy: string };
    current?: string;
    previous?: string;
    domain?: string;
    url?: string;
    autoupdate?: boolean;
    /** аккаунт для сессий на сервере передан (data/account.env) — без него сессии не заведутся */
    account?: boolean;
    /** сколько профилей аккаунтов добавлено на сервере */
    profiles?: number;
    running?: string;
    busy?: number;
  }
  /** Устройство из реестра v2 (perimeter-v2 devices). */
  interface PerimeterV2Device { id: string; name: string; platform?: string; rights: string[]; pairedAt?: number; lastSeenAt?: number; current?: boolean }
  /** Ход спаривания из main: ссылка и код → устройство ждёт подтверждения → итог. */
  type PerimeterV2PairEvent =
    | { connId: string; type: 'ticket'; url: string; code: string }
    | { connId: string; type: 'joined'; name: string; platform: string }
    | { connId: string; type: 'done'; ok: boolean; message: string }
    | { connId: string; type: 'failed'; message: string }
    | { connId: string; type: 'log'; line: string };
  /** Подключение VPS с состоянием туннеля. */
  interface PerimeterConnInfo extends PerimeterConnInput {
    /** 'vps' — мигрированное из tunnel.json, новые — 'c-xxxxxx' */
    id: string;
    product: 'beta' | 'v2';
    enabled: boolean;
    /** локальный конец туннеля: 8790 у 'vps', у новых — свободный с 8800 */
    localPort: number;
    transport: 'tcp' | 'stdio';
    /** куда подключаться рендереру: ws://127.0.0.1:<localPort> (tcp) или ipc://<id> (stdio) */
    wsUrl: string;
    /** 'подключён' | 'подключаюсь…' | 'нет связи: …' | 'выключен' */
    status: string;
  }
  /** Проброшенный порт VPS. */
  interface PerimeterForward {
    connId: string;
    remotePort: number;
    localPort: number;
    /** http://127.0.0.1:<localPort> */
    url: string;
  }
  /** Локальная среда v2 (main/v2-local.mjs): статус строкой («не запущен», «запускается…», «запущен · ws://…», «остановлен», «упал (код N): …», «не запущен: …») и адрес хаба (null — не запущен). */
  type PerimeterV2LocalView = { status: string; wsUrl: string | null; hostPort: number | null; hubPort: number | null; version: string | null };
  /** Хаб-адаптер «бета → хаб» (main/beta-hub.mjs, Н2) одной среды: статус строкой (те же строки, что у V2Local), адрес хаба (null — не запущен), где бета (туннель подключения или локальный supervisor «порт»). */
  type PerimeterBetaHubView = { status: string; wsUrl: string | null; hubPort: number | null; upstream: string | null; version: string | null };

  interface Window {
    perimeterIPC?: {
      onTunnelStatus(cb: (status: string) => void): Promise<string>;
      notify(title: string, body: string): void;
      autoLaunch(): Promise<boolean>;
      setAutoLaunch(enabled: boolean): Promise<boolean>;
      localSupervisor(): Promise<string>;
      /** transport: 'stdio' (по умолчанию) — процесс без порта; 'tcp' — websocket на :8791 */
      startLocalSupervisor(transport?: 'stdio' | 'tcp'): Promise<string>;
      stopLocalSupervisor(): Promise<string>;
      /** статус локального supervisor'а (запускается…/запущен/упал…); резолвится текущим */
      onLocalSupervisorStatus(cb: (status: string) => void): Promise<string>;
      // ─── локальная среда v2 («Этот компьютер» на v2, Э2-2) ───
      /** текущий вид { status, wsUrl, hostPort, hubPort, version } */
      v2LocalStatus?(): Promise<PerimeterV2LocalView>;
      /** запустить хост и хаб (один запуск за раз; промис — до запуска хаба или отказа), статус дальше — событием */
      startV2Local?(): Promise<PerimeterV2LocalView>;
      /** остановить оба процесса (и отменить идущий запуск) */
      stopV2Local?(): Promise<PerimeterV2LocalView>;
      /** вид при каждом изменении; резолвится текущим */
      onV2LocalStatus?(cb: (view: PerimeterV2LocalView) => void): Promise<PerimeterV2LocalView>;
      // ─── хаб-адаптер «бета → хаб» (Н2): по одному на среду ('local' или id VPS) ───
      /** текущий вид среды (без хаба — «не запущен») */
      betaHubStatus?(connId: string): Promise<PerimeterBetaHubView>;
      /** запустить (один запуск за раз; промис — до готовности хаба или отказа словами), статус дальше — событием */
      startBetaHub?(connId: string): Promise<PerimeterBetaHubView>;
      /** остановить (и отменить идущий запуск) */
      stopBetaHub?(connId: string): Promise<PerimeterBetaHubView>;
      /** вид при каждом изменении (с connId); резолвится текущим списком видов; dispose() — отписаться */
      onBetaHubStatus?(cb: (view: PerimeterBetaHubView & { connId: string }) => void): Promise<Array<PerimeterBetaHubView & { connId: string }>> & { dispose(): void };
      /** нативный выбор папки на этой машине; null — отменили */
      pickFolder(): Promise<string | null>;
      pathExists(p: string): Promise<boolean>;
      /**
       * Проброс порта VPS через ssh-туннель подключения (без connId — первое подключение) →
       * 'http://127.0.0.1:<local>'; локальный порт — тот же, если свободен; повторно — тот же адрес.
       */
      forwardPort?(remotePort: number, connId?: string): Promise<string>;
      /** снять проброс; false — его не было */
      unforwardPort?(remotePort: number, connId?: string): Promise<boolean>;
      /** текущие пробросы всех подключений */
      forwards?(): Promise<PerimeterForward[]>;
      /** список пробросов при каждом изменении; резолвится текущим; dispose() — отписаться (мост пульта v2, Э3-4) */
      onForwards?(cb: (list: PerimeterForward[]) => void): Promise<PerimeterForward[]> & { dispose(): void };
      /** хост/пользователь/порт ssh первого подключения; null — подключений нет */
      tunnelInfo?(): Promise<{ host: string; user: string; port: number } | null>;
      /** подключения VPS */
      connections?(): Promise<PerimeterConnInfo[]>;
      /** список при любом изменении (в т. ч. статуса туннеля); резолвится текущим */
      onConnections?(cb: (list: PerimeterConnInfo[]) => void): Promise<PerimeterConnInfo[]>;
      /** добавить подключение (сразу включено, туннель поднимается) */
      addConnection?(c: PerimeterConnInput): Promise<PerimeterConnInfo>;
      /** правка; enabled: false — туннель гасится, true — поднимается */
      updateConnection?(id: string, patch: Partial<PerimeterConnInput> & { enabled?: boolean }): Promise<PerimeterConnInfo>;
      /** удалить подключение (туннель и его пробросы гасятся) */
      removeConnection?(id: string): Promise<boolean>;
      /** пробное ssh-подключение и проверка, что на VPS слушает supervisor; ничего не сохраняет */
      testConnection?(c: PerimeterConnInput): Promise<{ ok: boolean; message: string }>;
      /** stdio-транспорт: открыть поток кадров подключения (id VPS или 'local'); ok — кадры можно слать */
      transportOpen?(connId: string): Promise<{ ok: boolean; status: string }>;
      /** туннель подключения пересобрать (ssh в зомби — окно рвёт соединение само и просит main начать заново) */
      transportReset?(connId: string): Promise<{ ok: boolean }>;
      /** кадр (строка JSON) в main, без ответа */
      transportSend?(connId: string, data: string): void;
      /** кадры из main по подключению; возвращает отписку */
      onTransportFrame?(cb: (connId: string, data: string) => void): () => void;
      /** поток закрылся (обрыв ssh, supervisor перезапущен) — клиент переподключится */
      onTransportClose?(cb: (connId: string) => void): () => void;
      appSettings?(): Promise<{ autoServerUpdate: boolean }>;
      /** картинка из буфера обмена ОС (data URL PNG); null — картинки нет */
      clipboardImage?(): Promise<string | null>;
      setAppSettings?(patch: { autoServerUpdate?: boolean }): Promise<{ autoServerUpdate: boolean }>;
      onServerUpdate?(cb: (e: { connId: string; state: 'waiting' | 'updating' | 'done' | 'failed'; message?: string; version?: string }) => void): () => void;
      /** обновление приложения (electron-updater): состояние для окна */
      /** версия приложения синхронно (фолбэк для «Общие») */
      appVersion?(): string;
      updateState?(): Promise<PerimeterUpdateState>;
      updateCheck?(): Promise<PerimeterUpdateState>;
      updateInstall?(): Promise<boolean>;
      onUpdate?(cb: (s: PerimeterUpdateState) => void): () => void;
      /** вход паролем один раз → ключ приложения в authorized_keys; путь ключа — для подключения */
      setupKey?(c: { host: string; port?: number; user: string; password: string }): Promise<{ ok: boolean; message: string; privateKeyPath?: string }>;
      /** нативный выбор файла ключа ssh (открывается в ~/.ssh); null — отменили */
      pickKeyFile?(): Promise<string | null>;
      /** supervisor на сервере (АДР 004): что стоит, версия приложения, что предлагать */
      serverStatus?(connId: string): Promise<import('./lib/serverInstallModel').ServerStatus>;
      /** поставить/обновить supervisor до версии приложения; serviceUser — при входе под root (сохраняется в подключении) */
      serverInstall?(connId: string, serviceUser?: string): Promise<{ ok: boolean; message: string; version?: string }>;
      serverPackages?(connId: string, pkgs: string[]): Promise<{ ok: boolean; message: string }>;
      serverFeature?(connId: string, name: 'git' | 'terminal' | 'browser' | 'docker'): Promise<{ ok: boolean; message: string }>;
      /** вернуть прошлую версию supervisor'а на сервере */
      serverRollback?(connId: string): Promise<{ ok: boolean; message: string }>;
      /** «чистка после себя»: что уйдёт с сервера и сколько весит (только читает) */
      serverUninstallPlan?(connId: string): Promise<{ ok: boolean; message: string } & Partial<import('./lib/serverInstallModel').UninstallPlan>>;
      serverUninstall?(connId: string, opts: { projects: boolean; claudeHome: boolean; docker: boolean; dry: boolean }): Promise<{ ok: boolean; message: string }>;
      /** ход установки/отката строками; возвращает отписку */
      onServerLog?(cb: (m: { connId: string; line: string }) => void): () => void;
      // ─── публичный адрес беты (23.12): Caddy на сервере, наружу только /hooks/* ───
      /** что с публичным адресом: домен (пусто — выключен), порт слушателя вебхуков, Caddy и его служба */
      publicStatus?(connId: string): Promise<{ ok: boolean; message?: string; publicDomain?: string; publicPort?: number; caddy?: boolean; caddyActive?: string; managed?: boolean; plan?: string }>;
      /** включить: свой домен или автоматический <имя>.<ip>.sslip.io; serviceUser — при входе под root */
      publicEnable?(connId: string, opts: { domain?: string; sslip?: boolean }, serviceUser?: string): Promise<{ ok: boolean; message: string; domain: string }>;
      /** выключить: Caddy снят, supervisor перезапущен без слушателя */
      publicDisable?(connId: string): Promise<{ ok: boolean; message: string }>;
      /** «отвечает»: GET https://<домен>/hooks/github без подписи — код слушателя (401/404/405 — Caddy и слушатель на месте) */
      publicCheck?(domain: string): Promise<{ ok: boolean; status?: number; error?: string }>;
      /** какой автоматический адрес получится на сервере (показать до включения) */
      publicSslip?(connId: string): Promise<{ domain: string }>;
      // ─── Perimeter v2 на сервере ───
      /** что стоит и под кем окажемся (perimeter-v2 status) */
      v2Status?(connId: string): Promise<PerimeterV2Status>;
      /** поставить/обновить одной командой; domain — свой домен, sslip — автоматический <имя>.<адрес>.sslip.io; envText — окружение аккаунта Claude */
      v2Install?(connId: string, opts?: { domain?: string; sslip?: boolean; serviceUser?: string; envText?: string }): Promise<{ ok: boolean; message: string; domain?: string }>;
      /** какой автоматический адрес получится (или уже есть) */
      v2SslipDomain?(connId: string): Promise<{ domain: string }>;
      v2PairStart?(connId: string, name?: string): Promise<{ ok: boolean; message?: string }>;
      v2PairConfirm?(connId: string): Promise<{ ok: boolean; message?: string }>;
      v2PairCancel?(connId: string): Promise<{ ok: boolean; message?: string }>;
      onV2Pair?(cb: (ev: PerimeterV2PairEvent) => void): () => void;
      v2Devices?(connId: string): Promise<{ ok: boolean; message?: string; devices?: PerimeterV2Device[] }>;
      v2Revoke?(connId: string, deviceId: string): Promise<{ ok: boolean; message: string }>;
      /** профили аккаунтов этого компьютера (~/.perimeter/profiles.json) — без значений env; transferable — есть env, можно передать на сервер */
      v2Profiles?(): Promise<{ ok: boolean; message?: string; profiles?: Array<{ name: string; description: string; model: string; envKeys: string[]; transferable: boolean; models?: string[] }> }>;
      /** аккаунты для сессий на сервере: default — профиль этого компьютера → аккаунт по умолчанию (null — убрать); add — профиль → профиль на сервере <name>; remove — убрать профиль <name> */
      v2Account?(connId: string, arg: { action?: 'default' | 'add' | 'remove'; profile?: string | null; name?: string } | string | null): Promise<{ ok: boolean; message: string }>;
      /** аккаунт по умолчанию и профили на сервере */
      v2AccountList?(connId: string): Promise<{ ok: boolean; message?: string; defaultAccount?: boolean; profiles?: Array<{ name: string; description: string; model: string; models: number }> }>;
      v2UninstallPlan?(connId: string): Promise<{ ok: boolean; message?: string; base?: string; size?: string; sessions?: boolean; devices?: boolean; always?: string; optional?: string }>;
      v2Uninstall?(connId: string, opts?: { keepData?: boolean }): Promise<{ ok: boolean; message: string }>;
      /** открыть vscode:// или http(s):// во внешнем приложении ОС */
      openExternal?(url: string): Promise<boolean>;
      /** «не засыпать»: держать систему бодрой, пока включено (гасится при выключении) */
      setKeepAwake?(enabled: boolean): Promise<boolean>;
    };
  }
}

/** Обновление приложения (main/updater.mjs). */
type PerimeterUpdateState = {
  state: 'off' | 'idle' | 'checking' | 'latest' | 'available' | 'downloading' | 'ready' | 'error';
  current: string;
  version?: string;
  percent?: number;
  reason?: string;
  message?: string;
  url?: string;
};
