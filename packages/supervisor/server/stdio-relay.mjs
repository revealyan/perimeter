// Ретранслятор stdio-транспорта на сервере: кадры JSON по строкам stdin → websocket 127.0.0.1:<порт supervisor> → stdout.
// Запускается приложением по ssh (ssh -T, без проброса портов): на машине окна нет ни одного слушающего порта
// (владелец 02.12: «у людей DPI-обходы всё ломают»), на сервере — только loopback supervisor'а, как и раньше.
//   node stdio-relay.mjs [порт]      (порт — из PERIMETER_PORT, иначе 8790)
// Нужен Node ≥ 22 (глобальный WebSocket) — в сборке supervisor свой Node, им и запускают.
import { createInterface } from 'node:readline';

const port = process.argv[2] || process.env.PERIMETER_PORT || '8790';
let ws;
try {
  ws = new WebSocket(`ws://127.0.0.1:${port}`);
} catch (e) {
  process.stderr.write(`[relay] этот Node не умеет WebSocket (нужен ≥ 22): ${String(e?.message ?? e)}\n`);
  process.exit(2);
}
/** кадры, пришедшие раньше соединения с supervisor (он мог ещё подниматься) — уйдут сразу после onopen */
const pending = [];
let closing = false; // stdin кончился — окно закрылось: это нормальный выход, а не обрыв
const finish = () => {
  // не рвать соединение, пока оно не открылось: кадры, пришедшие с последним куском stdin, должны уйти и вернуться
  if (ws.readyState === 1) setTimeout(() => ws.close(), 300);
};
ws.onopen = () => { for (const l of pending) ws.send(l); pending.length = 0; if (closing) finish(); };
ws.onmessage = (e) => { if (typeof e.data === 'string') process.stdout.write(`${e.data}\n`); };
ws.onerror = () => process.stderr.write(`[relay] supervisor на 127.0.0.1:${port} не отвечает\n`);
ws.onclose = (e) => {
  if (!closing) process.stderr.write(`[relay] соединение с supervisor закрыто (${e?.code ?? '?'})\n`);
  process.exit(closing ? 0 : 1);
};

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (l) => { if (l.trim() !== '') (ws.readyState === 1 ? ws.send(l) : pending.push(l)); });
rl.on('close', () => { closing = true; finish(); setTimeout(() => process.exit(0), 3000); });
