const { randomInt, randomUUID } = require('crypto')
const { pool, withTransaction } = require('../db')
const { appendOutboxEvent } = require('../outbox')
const { requireUatEnvironment } = require('./uatGuard')

async function verifyOutbox() {
  requireUatEnvironment()
  const marker = `slice0-check:${randomUUID()}`
  const firstTelegramId = String(4000000000000000n + BigInt(randomInt(1000000000)))
  const secondTelegramId = String(BigInt(firstTelegramId) + 1n)
  const committedKey = `${marker}:committed`
  const rolledBackKey = `${marker}:rolled-back`

  try {
    await withTransaction(async client => {
      const user = await client.query(
        `INSERT INTO users (telegram_user_id, display_name)
         VALUES ($1, 'Outbox commit check') RETURNING id`,
        [firstTelegramId]
      )
      await appendOutboxEvent(client, {
        type: 'slice0.verified', aggregateId: user.rows[0].id,
        deduplicationKey: committedKey, payload: { marker }
      })
    })

    const committed = await pool.query(
      `SELECT (SELECT COUNT(*)::int FROM users WHERE telegram_user_id = $1) AS users,
              (SELECT COUNT(*)::int FROM outbox_events WHERE deduplication_key = $2) AS events`,
      [firstTelegramId, committedKey]
    )
    if (committed.rows[0].users !== 1 || committed.rows[0].events !== 1) {
      throw new Error('Committed user and outbox event were not both persisted.')
    }

    try {
      await withTransaction(async client => {
        const user = await client.query(
          `INSERT INTO users (telegram_user_id, display_name)
           VALUES ($1, 'Outbox rollback check') RETURNING id`,
          [secondTelegramId]
        )
        await appendOutboxEvent(client, {
          type: 'slice0.verified', aggregateId: user.rows[0].id,
          deduplicationKey: rolledBackKey, payload: { marker }
        })
        throw new Error('Expected rollback')
      })
      throw new Error('Forced transaction failure did not propagate.')
    } catch (error) {
      if (error.message !== 'Expected rollback') throw error
    }

    const rolledBack = await pool.query(
      `SELECT (SELECT COUNT(*)::int FROM users WHERE telegram_user_id = $1) AS users,
              (SELECT COUNT(*)::int FROM outbox_events WHERE deduplication_key = $2) AS events`,
      [secondTelegramId, rolledBackKey]
    )
    if (rolledBack.rows[0].users !== 0 || rolledBack.rows[0].events !== 0) {
      throw new Error('Forced failure did not roll back both writes.')
    }
  } finally {
    await withTransaction(async client => {
      await client.query(
        'DELETE FROM outbox_events WHERE deduplication_key IN ($1, $2)',
        [committedKey, rolledBackKey]
      )
      await client.query(
        'DELETE FROM users WHERE telegram_user_id IN ($1, $2)',
        [firstTelegramId, secondTelegramId]
      )
    })
  }
}

if (require.main === module) {
  verifyOutbox()
    .then(() => console.log('Outbox commit and rollback verified; test rows removed.'))
    .catch(error => { console.error(error.message); process.exitCode = 1 })
    .finally(() => pool.end())
}

module.exports = { verifyOutbox }
