// Отказ на команду: код уйдёт клиенту как есть (драйвер и перенос сессий бросают его вместо INTERNAL).
export class Refusal extends Error {
  constructor(readonly code: string, message: string, readonly data?: unknown) { super(message); }
}
