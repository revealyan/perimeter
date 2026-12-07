// Пути к файлам приложения из import.meta.url. URL всегда percent-encoded (пробел → %20, кириллица → %D0%AF…),
// а Electron и файловая система ждут настоящий путь — декодирует fileURLToPath.
// 07.12 (main-2): `.pathname` у пути с пробелом или кириллицей (Windows: C:\Users\Ivan Petrov, C:\Users\Ян; mac: запуск
// из dmg) оставался закодированным — Electron искал «…%20Petrov…preload.mjs», preload не грузился, window.perimeterIPC
// был undefined и окно уходило в стендовый режим: «пустое приложение» без подключений.
import { fileURLToPath } from 'node:url';

/** Абсолютный путь к preload-скрипту окна (рядом с main/index.mjs, в том числе внутри app.asar). importMetaUrl — import.meta.url вызывающего модуля. */
export function preloadPath(importMetaUrl) {
  return fileURLToPath(new URL('./preload.mjs', importMetaUrl));
}
