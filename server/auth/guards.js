const { readSession } = require('./session')

function sameOrigin(req, res, next) {
  let expected
  try { expected = new URL(process.env.PUBLIC_APP_URL).origin } catch { expected = null }
  if (process.env.NODE_ENV === 'production' && (!expected || req.get('origin') !== expected)) {
    return res.status(403).json({ error: 'Origin not allowed.' })
  }
  next()
}

async function requireAdmin(req, res, next) {
  try {
    const session = await readSession(req)
    if (!session?.user || session.user.status !== 'approved' || session.user.role !== 'admin') {
      return res.status(403).json({ error: 'Approved admin access required.' })
    }
    req.actor = session.user
    next()
  } catch (error) { next(error) }
}

async function requireApproved(req, res, next) {
  try {
    const session = await readSession(req)
    if (!session?.user || session.user.status !== 'approved') {
      return res.status(403).json({ error: 'Approved account required.' })
    }
    req.actor = session.user
    next()
  } catch (error) { next(error) }
}

module.exports = { sameOrigin, requireAdmin, requireApproved }
