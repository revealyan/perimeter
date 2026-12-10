// Хаб — сеть, реестр, журнал ленты и проектор (срез 1). Пока без транспорта: ядро потока сессии.
export { SessionStream, type HubClient, type StreamOptions, type Draft, type EmitResult } from './stream.js';
export { Projector, toolKind, isSignal, type Effect, type ItemRef } from './projector.js';
export { fileEdit, editOf, linesOf, type Hunk, type DiffLine, type EditInfo } from './hunks.js';
export { journalPath, readJournal, appendJournal, deleteJournal, healJournal, toLine, parseLine, type Loaded } from './journal.js';
