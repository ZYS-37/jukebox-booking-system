require('dotenv').config({ quiet: true })
const { pool, withTransaction } = require('../db')
const { bookingSync, blockSync } = require('../calendar/outbox')
const { requireUatEnvironment } = require('./uatGuard')

async function queueBackfill() {
  requireUatEnvironment()
  return withTransaction(async client => {
    const bookings = await client.query('SELECT id, status FROM bookings ORDER BY id')
    const blocks = await client.query('SELECT id, removed_at FROM slot_blocks ORDER BY id')
    for (const booking of bookings.rows) await bookingSync(client, booking.id, `backfill-${booking.status}`)
    for (const block of blocks.rows) await blockSync(client, block.id,
      block.removed_at ? 'backfill-removed' : 'backfill-active')
    return { bookings: bookings.rows.length, blocks: blocks.rows.length }
  })
}
if (require.main === module) queueBackfill()
  .then(result => console.log(`Queued Calendar reconciliation for ${result.bookings} bookings and ${result.blocks} blocks.`))
  .catch(error => { console.error(error.message); process.exitCode = 1 })
  .finally(() => pool.end())
module.exports = { queueBackfill }
