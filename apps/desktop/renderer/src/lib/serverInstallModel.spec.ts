// Блок «Supervisor на сервере»: подписи и кнопки по статусу установщика (АДР 004).
import { describe, expect, it } from 'vitest';
import { BUSY_WARNING, describeServer, packagesLine, uninstallAlways, uninstallBlocked, uninstallOptions, type ServerStatus, type UninstallPlan } from './serverInstallModel';

const base: ServerStatus = {
  ok: true, appVersion: '0.1.0-cccccccc', mode: 'system', sshUser: 'root', serviceUser: 'yan', systemd: true,
  unit: true, managed: true, active: 'active', current: '0.1.0-cccccccc', previous: '0.1.0-bbbbbbbb', running: '0.1.0-cccccccc', busy: 0,
};

describe('describeServer', () => {
  it('та же версия и отвечает — «актуально», без главной кнопки, откат есть', () => {
    const v = describeServer({ ...base, plan: 'ok' });
    expect(v.tone).toBe('ok');
    expect(v.primary).toBeUndefined();
    expect(v.rollback).toBe('Откатить на 0.1.0-bbbbbbbb');
  });

  it('другая версия — «Обновить до <версия приложения>»; отвечает не та — видно', () => {
    const v = describeServer({ ...base, plan: 'update', current: '0.1.0-aaaaaaaa', running: '0.1.0-bbbbbbbb' });
    expect(v.primary).toBe('Обновить до 0.1.0-cccccccc');
    expect(v.text).toContain('отвечает 0.1.0-bbbbbbbb');
  });

  it('служба из исходников — «Установить», пояснение про прежний юнит, отката нет', () => {
    const v = describeServer({ ...base, plan: 'install', managed: false, current: '', previous: '', running: '0.1.0' });
    expect(v.primary).toBe('Установить 0.1.0-cccccccc');
    expect(v.notes[0]).toContain('.before-installer');
    expect(v.rollback).toBeUndefined();
    expect(v.askUser).toBe(true);
  });

  it('ничего нет — «не установлен»; вход не под root — имя не спрашиваем', () => {
    const v = describeServer({ ...base, plan: 'install', mode: 'user', unit: false, managed: false, current: '', previous: '' });
    expect(v.text).toBe('Supervisor на сервере не установлен.');
    expect(v.askUser).toBe(false);
  });

  it('идут ходы — предупреждение; linger выключен у службы пользователя — подсказка', () => {
    expect(describeServer({ ...base, plan: 'update', current: 'x', busy: 2 }).notes).toContain(BUSY_WARNING(2));
    expect(BUSY_WARNING(1)).toContain('1 сессии');
    const v = describeServer({ ...base, plan: 'ok', mode: 'user', sshUser: 'dev', serviceUser: 'dev', linger: 'no' });
    expect(v.notes.join(' ')).toContain('loginctl enable-linger dev');
  });

  it('та же версия молчит — «Переустановить»; нет systemd или ssh — ошибка без кнопок', () => {
    expect(describeServer({ ...base, plan: 'restart', running: '', active: 'failed' })).toMatchObject({ tone: 'warn', primary: 'Переустановить' });
    const noSystemd = describeServer({ ...base, systemd: false });
    expect(noSystemd.tone).toBe('err');
    expect(noSystemd.primary).toBeUndefined();
    expect(describeServer({ ok: false, message: 'ключ не подошёл' })).toMatchObject({ tone: 'err', text: 'ключ не подошёл' });
  });

  it('packagesLine: недостающие с пояснением; не-apt — команда для рук; всё есть — null', () => {
    expect(packagesLine({ ...base })).toBeNull();
    expect(packagesLine({ ...base, packagesMissing: ['git', 'xvfb'] })).toContain('git (панель «Файлы»');
    expect(packagesLine({ ...base, packagesMissing: ['git'], pkgManager: 'none' })).toContain('поставьте руками');
  });
});

describe('возможности сервера группами', () => {
  it('по умолчанию отмечено то, чего нет и что ставится кнопкой; терминал при идущих ходах — переспросить', async () => {
    const { defaultPick, featuresNeedConfirm } = await import('./serverInstallModel');
    const st = { ok: true, busy: 1, features: { git: { state: 'ok' as const }, terminal: { state: 'missing' as const }, browser: { state: 'manual' as const, why: 'snap' }, docker: { state: 'missing' as const } } };
    expect(defaultPick(st)).toEqual(['terminal', 'docker']);
    expect(featuresNeedConfirm(st, ['terminal'])).toBe(true);
    expect(featuresNeedConfirm(st, ['docker'])).toBe(false);
    expect(featuresNeedConfirm({ ...st, busy: 0 }, ['terminal'])).toBe(false);
  });
});

describe('чистка после себя: что уйдёт с сервера', () => {
  const plan: UninstallPlan = {
    mode: 'system', serviceUser: 'yan', serviceHome: '/home/yan', systemd: true, unit: true, managed: true, active: 'active',
    data: true, dataBytes: 1_100_000_000, projects: 2, projectsBytes: 20_000_000,
    projectPaths: ['/home/yan/projects/perimeter', '/home/yan/rag-toy'], projectSkipped: ['/etc', '/home/yan/link'],
    claudeHome: true, claudeHomeBytes: 56_000_000, dockerData: false, dockerBytes: 0, appKey: true, running: '0.2.17', busy: 0,
  };

  it('обязательное — строками: служба (наша — с файлом), данные с размером, ключ приложения', () => {
    expect(uninstallAlways(plan)).toEqual([
      'служба perimeter — остановить и убрать',
      'данные Perimeter — 1.0 ГБ: сессии и их история, аккаунты, настройки, журнал размышлений, сборки',
      'ключ этого приложения в ~/.ssh/authorized_keys (свой ключ не трогаем)',
    ]);
    expect(uninstallAlways({ ...plan, unit: true, managed: false, data: false, appKey: false })).toEqual([
      'служба perimeter — юнит не наш: остановить, файл оставить',
      'данных Perimeter на сервере нет',
    ]);
  });

  it('галки — только то, что на сервере есть; пропускаемое показываем', () => {
    const o = uninstallOptions(plan);
    expect(o.map((x) => [x.id, x.available])).toEqual([['projects', true], ['claudeHome', true], ['docker', false]]);
    expect(o[0]!.detail).toBe('~/projects/perimeter · ~/rag-toy · не тронем: /etc, ~/link');
    expect(o[1]!.detail).toContain('~/.claude');
  });

  it('нельзя без плана и пока на сервере идут ходы', () => {
    expect(uninstallBlocked(null)).toBe('план с сервера не получен');
    expect(uninstallBlocked({})).toBe('план с сервера не получен'); // ответ без плана (ошибка ssh)
    expect(uninstallBlocked(plan)).toBeNull();
    expect(uninstallBlocked({ ...plan, busy: 1 })).toBe('на сервере 1 идёт ход — дождитесь конца или нажмите «Стоп»');
    expect(uninstallBlocked({ ...plan, busy: null })).toBeNull();
  });
});
