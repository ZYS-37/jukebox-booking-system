const express = require('express')
const helmet = require('helmet')
require('dotenv').config()
const { pool } = require('./db')
const authRoutes = require('./auth/routes')

const app = express()
app.set('trust proxy', 1)
app.use(helmet())
app.use(express.json({ limit: '1mb' }))

app.get('/api/ping', (req, res) => {
  res.json({ ok: true })
})

app.get('/api/ready', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1'
    )
    if (result.rows[0]?.version !== 1) {
      return res.status(503).json({ ready: false })
    }
    return res.json({ ready: true, schema_version: 1 })
  } catch (error) {
    console.error('Readiness check failed:', error)
    return res.status(503).json({ ready: false })
  }
})

app.use('/api', authRoutes)

app.use((err, req, res, next) => {
  console.error(err)
  res.status(500).json({ error: 'An unexpected server error occurred.' })
})

if (require.main === module) {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is required to start the UAT API.')
    process.exit(1)
  }
  const port = Number(process.env.PORT) || 3001
  app.listen(port, () => console.log(`UAT API listening on port ${port}`))
}

module.exports = app
