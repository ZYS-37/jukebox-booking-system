const fs = require('fs')
const path = require('path')
const { pool, withTransaction } = require('../db')
const { requireUatEnvironment } = require('./uatGuard')

async function installSchema() {
  requireUatEnvironment()
  const schema = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8')
  await withTransaction(async client => {
    const tables = await client.query(
      'SELECT tablename FROM pg_tables WHERE schemaname = current_schema()'
    )
    if (tables.rows.length) {
      throw new Error('The selected schema is not empty; refusing to install the UAT baseline.')
    }
    await client.query(schema)
  })
}

if (require.main === module) {
  installSchema()
    .then(() => console.log('UAT schema v1 installed. Run db:check-schema next.'))
    .catch(error => { console.error(error.message); process.exitCode = 1 })
    .finally(() => pool.end())
}

module.exports = { installSchema }
