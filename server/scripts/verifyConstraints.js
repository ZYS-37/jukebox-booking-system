const { randomInt } = require('crypto')
const { pool } = require('../db')
const { requireUatEnvironment } = require('./uatGuard')

async function expectUniqueViolation(client, statement, values, savepoint) {
  await client.query(`SAVEPOINT ${savepoint}`)
  try {
    await client.query(statement, values)
    throw new Error(`Expected unique violation at ${savepoint}.`)
  } catch (error) {
    if (error.code !== '23505') throw error
  } finally {
    await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`)
  }
}

async function verifyConstraints() {
  requireUatEnvironment()
  const client = await pool.connect()
  const telegramId = String(4000000000000000n + BigInt(randomInt(1000000000)))
  await client.query('BEGIN')
  try {
    const user = await client.query(
      `INSERT INTO users (telegram_user_id, display_name)
       VALUES ($1, 'Constraint check') RETURNING id`,
      [telegramId]
    )
    await expectUniqueViolation(
      client,
      `INSERT INTO users (telegram_user_id, display_name)
       VALUES ($1, 'Duplicate constraint check')`,
      [telegramId],
      'duplicate_telegram_id'
    )

    const slotDate = '2300-01-01'
    const slotTime = '07:00'
    const bookingStatement =
      `INSERT INTO bookings (booking_type, user_id, slot_date, slot_time)
       VALUES ('individual', $1, $2, $3)`
    await client.query(bookingStatement, [user.rows[0].id, slotDate, slotTime])
    await expectUniqueViolation(
      client, bookingStatement, [user.rows[0].id, slotDate, slotTime],
      'duplicate_confirmed_slot'
    )
    return { telegramUnique: true, confirmedSlotUnique: true }
  } finally {
    await client.query('ROLLBACK')
    client.release()
  }
}

if (require.main === module) {
  verifyConstraints()
    .then(() => console.log('Telegram ID and confirmed-slot uniqueness verified; test rows rolled back.'))
    .catch(error => { console.error(error.message); process.exitCode = 1 })
    .finally(() => pool.end())
}

module.exports = { verifyConstraints }
