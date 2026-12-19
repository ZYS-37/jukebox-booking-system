const { withTransaction } = require('../db')
const { appendOutboxEvent } = require('../outbox')

class ApprovalError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

const ACTIONS = new Set(['approve', 'approve_certify', 'reject'])

async function decideApproval({ requestId, actorUserId, action, source, rosterConfirmed, reason = null, botTokenHash = null }) {
  if (!/^[1-9]\d*$/.test(String(requestId)) || !ACTIONS.has(action) || !['web', 'telegram'].includes(source)) {
    throw new ApprovalError('Invalid approval decision.')
  }
  if (action !== 'reject' && rosterConfirmed !== true) {
    throw new ApprovalError('Confirm the Telegram handle against the trusted roster before approval.')
  }
  const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 500) || null : null
  return withTransaction(async client => {
    const actor = await client.query(
      `SELECT id FROM users WHERE id = $1 AND role = 'admin' AND status = 'approved' FOR UPDATE`,
      [actorUserId]
    )
    if (!actor.rows[0]) throw new ApprovalError('Approved admin access required.', 403)

    if (source === 'telegram') {
      if (!botTokenHash) throw new ApprovalError('Invalid approval button.', 403)
      const token = await client.query(
        `SELECT id, action_type, subject_id, consumed_at, expires_at
         FROM bot_action_tokens WHERE token_hash = $1 FOR UPDATE`, [botTokenHash]
      )
      const item = token.rows[0]
      if (!item || item.action_type !== action || String(item.subject_id) !== String(requestId) ||
          item.consumed_at || new Date(item.expires_at).getTime() <= Date.now()) {
        throw new ApprovalError('This approval button has expired or was already used.', 409)
      }
      await client.query('UPDATE bot_action_tokens SET consumed_at = NOW() WHERE id = $1', [item.id])
    }

    const result = await client.query(
      `SELECT r.id, r.user_id, r.status, r.decided_by,
              u.status AS user_status, u.telegram_username, u.is_mr_certified
       FROM approval_requests r JOIN users u ON u.id = r.user_id
       WHERE r.id = $1 FOR UPDATE OF r, u`,
      [requestId]
    )
    const request = result.rows[0]
    if (!request) throw new ApprovalError('Approval request not found.', 404)
    if (request.status !== 'pending') {
      return {
        requestId: String(request.id), userId: request.user_id,
        status: request.status, certified: request.is_mr_certified, alreadyDecided: true
      }
    }
    if (request.user_status !== 'pending') throw new ApprovalError('Account is no longer pending.', 409)
    if (action !== 'reject' && !request.telegram_username) {
      throw new ApprovalError('Applicant has no Telegram handle to match against the roster.', 409)
    }

    const status = action === 'reject' ? 'rejected' : 'approved'
    const certified = action === 'approve_certify'
    await client.query(
      `UPDATE users SET status = $1, is_mr_certified = $2, updated_at = NOW() WHERE id = $3`,
      [status, certified, request.user_id]
    )
    await client.query(
      `UPDATE approval_requests SET status = $1, decided_by = $2, decision_reason = $3,
         decided_at = NOW() WHERE id = $4`,
      [status, actorUserId, cleanReason, request.id]
    )
    await client.query(
      `INSERT INTO approval_events (request_id, user_id, actor_user_id, action, source, reason)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [request.id, request.user_id, actorUserId, status, source, cleanReason]
    )
    if (certified) {
      await client.query(
        `INSERT INTO approval_events (request_id, user_id, actor_user_id, action, source, reason)
         VALUES ($1, $2, $3, 'certified', $4, $5)`,
        [request.id, request.user_id, actorUserId, source, cleanReason]
      )
    }
    if (status === 'rejected') {
      await client.query('UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL', [request.user_id])
    }
    await appendOutboxEvent(client, {
      type: 'user.approval_decided', aggregateId: request.user_id,
      deduplicationKey: `approval-decision:${request.id}`,
      payload: { requestId: String(request.id), status, certified }
    })
    return { requestId: String(request.id), userId: request.user_id, status, certified, alreadyDecided: false }
  })
}

module.exports = { ApprovalError, decideApproval }
