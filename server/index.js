const express = require('express')
const helmet = require('helmet')
require('dotenv').config()
const { pool } = require('./db')
const authRoutes = require('./auth/routes')
const approvalRoutes = require('./approval/routes')
const telegramWebhook = require('./telegramWebhook')
const { dispatchOutbox } = require('./outboxWorker')
const biddingRoutes = require('./bidding/routes')
const bookingRoutes = require('./booking/routes')
const holidayRoutes = require('./holiday/routes')
const blockRoutes = require('./booking/blockRoutes')
const integrationRoutes = require('./integrations/routes')
const { expirePending } = require('./booking/service')
const { queueReminders } = require('./booking/reminders')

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
app.use('/api/admin', approvalRoutes)
app.use('/api/telegram', telegramWebhook)
app.use('/api', biddingRoutes)
app.use('/api', bookingRoutes)
app.use('/api', holidayRoutes)
app.use('/api', blockRoutes)
app.use('/api', integrationRoutes)

app.get('/api/internal/outbox', async (req, res, next) => {
  if (!process.env.CRON_SECRET || req.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(403).json({ error: 'Forbidden.' })
  }
  try {
    const expired = await expirePending(40)
    const reminders = await queueReminders(40)
    res.json({ expired, reminders, processed: await dispatchOutbox({ limit: 20 }) })
  } catch (error) { next(error) }
})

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
