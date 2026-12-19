const { appendOutboxEvent } = require('../outbox')
function bookingSync(client, bookingId, transition) {
  return appendOutboxEvent(client, { type: 'calendar.booking_sync', aggregateId: bookingId,
    deduplicationKey: `calendar-booking:${bookingId}:${transition}`,
    payload: { bookingId: String(bookingId) } })
}
function blockSync(client, blockId, transition) {
  return appendOutboxEvent(client, { type: 'calendar.block_sync', aggregateId: blockId,
    deduplicationKey: `calendar-block:${blockId}:${transition}`,
    payload: { blockId: String(blockId) } })
}
module.exports = { bookingSync, blockSync }
