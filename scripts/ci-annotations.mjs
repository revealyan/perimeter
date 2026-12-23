// Диагностика набора под Windows: vitest кладёт отчёт в JSON, этот скрипт печатает упавшие тесты аннотациями GitHub
// (`::error file=…,line=…::…`) — по 10 на вызов (лимит GitHub на шаг), чтобы видеть полный список без логов
// (логи джобов дают 403). Запуск: node scripts/ci-annotations.mjs <report.json> <номер десятки>
import { readFileSync } from 'node:fs';

const [file, sliceArg] = process.argv.slice(2);
const summaryOnly = sliceArg === 'summary';
const slice = Number(sliceArg ?? 0);
let report;
try { report = JSON.parse(readFileSync(file, 'utf8')); } catch { console.log('нет отчёта'); process.exit(0); }

const failed = [];
for (const r of report.testResults ?? []) {
  for (const a of r.assertionResults ?? []) {
    if (a.status === 'failed' || a.status === 'timedOut') failed.push({ file: r.name, title: a.fullName ?? a.title, msg: a.failureMessages?.[0] ?? '' });
  }
  if ((r.status === 'failed' || r.status === 'timedOut') && !(r.assertionResults ?? []).some((a) => a.status === 'failed')) {
    failed.push({ file: r.name, title: 'набор файла упал целиком (ошибка вне теста)', msg: r.message ?? '' });
  }
}
if (slice === 0 || summaryOnly) console.log(`::notice title=итог::тестов ${report.numTotalTests}, упало ${failed.length} (файлов ${report.numFailedTestSuites ?? '?'})`);
if (summaryOnly) process.exit(0);
// диффы «Expected/Received» JSON-отчёт не несёт — берём блоки из текстового вывода (default reporter), если он есть
const blocks = new Map();
try {
  const text = readFileSync(file.replace(/\.json$/, '') + '.txt', 'utf8').replace(/\u001b\[[0-9;]*m/g, '');
  const start = text.search(/Failed Tests \d+/);
  if (start >= 0) {
    const body = text.slice(start, text.search(/\nTest Files\s/));
    const parts = body.split(/\n(?=\s*FAIL\s)/);
    for (const b of parts) { const m = /FAIL\s+(\S+)/.exec(b); if (m) blocks.set(m[1].replace(/.*[\\/]perimeter[\\/]/, ''), b.replace(/\s+/g, ' ').slice(0, 1400)); }
  }
} catch { /* текстового вывода нет */ }
for (const f of failed.slice(slice * 10, slice * 10 + 10)) {
  const line = /\.(?:ts|tsx|mjs):(\d+):\d+/.exec(f.msg.split('\n').slice(0, 3).join('\n'))?.[1] ?? '';
  const where = line ? `file=${f.file.replace(/.*[\\/]perimeter[\\/]/, '')},line=${line}` : `file=${f.file.replace(/.*[\\/]perimeter[\\/]/, '')}`;
  const msg = f.msg.split('\n').filter((l) => l.trim() !== '').slice(0, 4).join(' ⏎ ').slice(0, 700);
  const rel = f.file.replace(/.*[\\/]perimeter[\\/]/, '');
  const block = blocks.get(rel);
  const diff = block ? block.slice(block.indexOf(f.title.slice(0, 40)) >= 0 ? block.indexOf(f.title.slice(0, 40)) : 0).slice(0, 1200) : '';
  console.log(`::error ${where}::${f.title.slice(0, 160)} — ${msg}${diff ? ` ⏎⏎ БЛОК: ${diff}` : ''}`.slice(0, 3900));
}
