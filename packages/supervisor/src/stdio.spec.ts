// stdio-транспорт (владелец 02.12: «альтернативный транспорт без IP — у людей DPI-обходы всё ломают»):
// supervisor принимает кадры JSON по строкам потока (attachStream) и отвечает строками — без порта;
// на сервере ретранслятор stdio-relay.mjs (свой Node сборки) ходит по stdin/stdout ↔ websocket loopback.

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION, type Frame } from '@perimeter/protocol';
import { SessionManager } from './session/manager.js';
import { ProfileRegistry } from './profiles.js';
import { ProjectStore } from './projects.js';
import { WssServer } from './wss.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  for (const stop of stops.splice(0)) await stop();
});
const stops: Array<() => Promise<void>> = [];

function makeServer() {
  const manager = new SessionManager();
  const dir = mkdtempSync(join(tmpdir(), 'cc-stdio-')); dirs.push(dir);
  const projects = new ProjectStore(join(dir, 'projects.json'));
  const server = new WssServer(manager, { port: 0, profiles: new ProfileRegistry([]), projects, resumeFactory: () => { throw new Error('не нужно'); }, sessionFactory: () => { throw new Error('не нужно'); } });
  stops.push(() => server.stop());
  return { manager, server, projects };
}

/** строки из потока → кадры; помнит всё пришедшее */
class Lines {
  frames: Frame[] = [];
  constructor(stream: NodeJS.ReadableStream) {
    let buf = '';
    stream.on('data', (d: Buffer | string) => {
      buf += String(d);
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) this.frames.push(JSON.parse(l) as Frame); }
    });
  }
  private typeOf(f: Frame): string | undefined { return 'type' in f ? f.type : 'reply'; }
  /** type 'reply' — кадр-ответ (ack/err) по id; иначе событие по типу */
  async wait<T = Frame>(type: string, id?: string, ms = 4000): Promise<T> {
    const hit = () => this.frames.find((f) => this.typeOf(f) === type && (id === undefined || ('id' in f && f.id === id)));
    const found = hit();
    if (found) return found as T;
    for (let i = 0; i < ms / 30; i++) { await sleep(30); const f = hit(); if (f) return f as T; }
    throw new Error(`нет ${type}: ${this.frames.map((x) => this.typeOf(x) ?? '?').join(',')}`);
  }
}

describe('stdio-транспорт supervisor', () => {
  it('attachStream: hello и команды по строкам, широковещательные события тому же «сокету», конец входа = разрыв', async () => {
    const { server, projects } = makeServer();
    const input = new PassThrough();
    const output = new PassThrough();
    const lines = new Lines(output);
    server.attachStream(input, output);
    input.write(`${JSON.stringify({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h', type: 'cmd:hello', lastSeq: {} })}\n`);
    const hello = await lines.wait<{ type: string; sessions: unknown[]; profiles: Array<{ name: string }> }>('event:hello');
    expect(hello.sessions).toEqual([]);
    expect(hello.profiles.map((p) => p.name)).toEqual(['default']);
    // команда с ответом тому же клиенту
    input.write(`${JSON.stringify({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'p1', type: 'cmd:project.new', name: 'app', path: join(dirs[0]!, 'app') })}\n`);
    const ack = await lines.wait<{ id: string; ok: boolean; data: { project: { id: string } } }>('reply', 'p1');
    expect(ack.ok).toBe(true);
    expect(projects.list().map((p) => p.name)).toEqual(['app']);
    // вторая строка без перевода в конце + пустая строка — не мешают
    input.write('\n');
    input.write(`${JSON.stringify({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'l', type: 'cmd:project.list' })}`);
    input.write('\n');
    const list = await lines.wait<{ id: string; data: { projects: Array<{ name: string }> } }>('reply', 'l');
    expect(list.data.projects.map((p) => p.name)).toEqual(['app']);
    // клиент ушёл: вход кончился — соединение закрыто, как обычный разрыв websocket
    input.end();
    await sleep(50);
    expect((server as unknown as { clients: Set<unknown> }).clients.size).toBe(0);
  });

  it('stdio-relay.mjs: stdin → websocket loopback → stdout; конец stdin — процесс выходит', async () => {
    const { server } = makeServer();
    const port = await server.start();
    const relay = spawn(process.execPath, [join(import.meta.dirname, '..', 'server', 'stdio-relay.mjs'), String(port)], { stdio: ['pipe', 'pipe', 'pipe'] });
    let err = '';
    relay.stderr!.on('data', (d) => { err += String(d); });
    const lines = new Lines(relay.stdout!);
    relay.stdin!.write(`${JSON.stringify({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h', type: 'cmd:hello', lastSeq: {} })}\n`);
    const hello = await lines.wait<{ type: string; server: { version: string } }>('event:hello');
    expect(hello.server.version).toEqual(expect.any(String));
    expect(err).toBe('');
    relay.stdin!.end();
    const code = await new Promise<number | null>((r) => relay.on('exit', r));
    expect(code).toBe(0);
  }, 15_000);

  it('stdio-relay.mjs: supervisor не слушает порт — пишет в stderr и выходит с кодом 1', async () => {
    const relay = spawn(process.execPath, [join(import.meta.dirname, '..', 'server', 'stdio-relay.mjs'), '1'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let err = '';
    relay.stderr!.on('data', (d) => { err += String(d); });
    const code = await new Promise<number | null>((r) => relay.on('exit', r));
    expect(code).toBe(1);
    expect(err).toMatch(/не отвечает|закрыто/);
  }, 15_000);
});
