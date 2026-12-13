// QR ссылки спаривания: сетка и растр — в протоколе (packages/protocol/src/qr.ts: ими пользуется и серверный CLI pair,
// который печатает QR в терминал). Здесь — перепродажа, чтобы пульт импортировал как раньше.
export { qrGrid, qrRaster, type QrGrid } from '@perimeter/protocol';
