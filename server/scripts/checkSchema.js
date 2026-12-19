const { pool } = require('../db')

const requiredTables = [
  'schema_migrations', 'users', 'sessions', 'approval_requests', 'approval_events',
  'bands', 'band_members', 'booking_weeks', 'bidding_windows', 'bids',
  'allocation_runs', 'allocation_results', 'booking_requests', 'bookings',
  'booking_events', 'bot_action_tokens', 'outbox_events', 'system_settings'
]

async function checkSchema(client = pool) {
  const tables = await client.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = current_schema()`
  )
  const present = new Set(tables.rows.map(row => row.tablename))
  const missing = requiredTables.filter(name => !present.has(name))
  if (missing.length) throw new Error(`Missing tables: ${missing.join(', ')}`)

  const version = await client.query(
    'SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1'
  )
  if (version.rows[0]?.version !== 1) throw new Error('Expected schema version 1.')

  const columns = await client.query(
    `SELECT table_name, column_name FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name IN ('users', 'bookings')`
  )
  const columnSet = new Set(columns.rows.map(row => `${row.table_name}.${row.column_name}`))
  for (const required of ['users.telegram_user_id', 'bookings.slot_date', 'bookings.slot_time']) {
    if (!columnSet.has(required)) throw new Error(`Missing column: ${required}`)
  }
  for (const legacy of [
    'users.email', 'users.password', 'bookings.slot_category',
    'bookings.band_confirmation_status', 'bookings.band_confirmation_deadline'
  ]) {
    if (columnSet.has(legacy)) throw new Error(`Legacy column remains: ${legacy}`)
  }

  const indexes = await client.query(
    `SELECT indexname FROM pg_indexes WHERE schemaname = current_schema()`
  )
  const indexSet = new Set(indexes.rows.map(row => row.indexname))
  for (const name of ['bookings_one_confirmed_per_slot', 'booking_weeks_monday_unique']) {
    if (!indexSet.has(name)) throw new Error(`Missing required index: ${name}`)
  }
  const constraints = await client.query(
    `SELECT conname FROM pg_constraint WHERE conrelid = 'users'::regclass`)
  if (!constraints.rows.some(row => row.conname === 'users_approved_certified')) {
    throw new Error('Missing approved-account certification constraint.')
  }
  return { version: 1, tableCount: requiredTables.length }
}

if (require.main === module) {
  checkSchema()
    .then(result => console.log(`Schema v${result.version}: ${result.tableCount} tables verified.`))
    .catch(error => { console.error(error.message); process.exitCode = 1 })
    .finally(() => pool.end())
}

module.exports = { checkSchema, requiredTables }
