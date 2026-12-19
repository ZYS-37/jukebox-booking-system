require('dotenv').config({ quiet: true })
const { requireUatEnvironment } = require('./uatGuard')
const { telegramCall } = require('../telegramApi')

async function run() {
  requireUatEnvironment()
  const origin = process.env.API_PUBLIC_URL
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET
  if (!origin || !secret || !/^[A-Za-z0-9_-]{16,256}$/.test(secret)) {
    throw new Error('Set API_PUBLIC_URL and a valid TELEGRAM_WEBHOOK_SECRET in ignored server/.env.')
  }
  const url = new URL('/api/telegram/webhook', origin).toString()
  if (!url.startsWith('https://')) throw new Error('Webhook URL must use HTTPS.')
  await telegramCall('setWebhook', {
    url, secret_token: secret, allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: false
  })
  const info = await telegramCall('getWebhookInfo', {})
  if (info.url !== url) throw new Error('Telegram reported a different webhook URL.')
  console.log(`Webhook registered: ${info.url}`)
  console.log(`Pending Telegram updates: ${info.pending_update_count}`)
  if (info.last_error_message) console.warn(`Telegram last error: ${info.last_error_message}`)
}

run().catch(error => { console.error(error.message); process.exitCode = 1 })
