const crypto = require('crypto')
const { withTransaction } = require('../db')
const { appendOutboxEvent } = require('../outbox')

class ApprovalError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

const ACTIONS = new Set(['approve', 'reject'])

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
              u.status AS user_status, u.telegram_username
       FROM approval_requests r JOIN users u ON u.id = r.user_id
       WHERE r.id = $1 FOR UPDATE OF r, u`,
      [requestId]
    )
    const request = result.rows[0]
    if (!request) throw new ApprovalError('Approval request not found.', 404)
    if (request.status !== 'pending') {
      return {
        requestId: String(request.id), userId: request.user_id,
        status: request.status, alreadyDecided: true
      }
    }
    if (request.user_status !== 'pending') throw new ApprovalError('Account is no longer pending.', 409)
    if (action !== 'reject' && !request.telegram_username) {
      throw new ApprovalError('Applicant has no Telegram handle to match against the roster.', 409)
    }

    const status = action === 'reject' ? 'rejected' : 'approved'
    await client.query(
      `UPDATE users SET status = $1, updated_at = NOW() WHERE id = $2`,
      [status, request.user_id]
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
    if (status === 'rejected') {
      await client.query('UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL', [request.user_id])
    }
    await appendOutboxEvent(client, {
      type: 'user.approval_decided', aggregateId: request.user_id,
      deduplicationKey: `approval-decision:${request.id}`,
      payload: { requestId: String(request.id), status }
    })
    return { requestId: String(request.id), userId: request.user_id, status, alreadyDecided: false }
  })
}

async function changeAccountStatus({ userId, actorUserId, action, source, reason = null }) {
  if (!/^[1-9]\d*$/.test(String(userId)) || !['suspend', 'restore'].includes(action) ||
      !['web', 'telegram'].includes(source)) {
    throw new ApprovalError('Invalid account status action.')
  }
  const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 500) || null : null
  return withTransaction(async client => {
    const actor = await client.query(
      `SELECT id FROM users WHERE id = $1 AND role = 'admin' AND status = 'approved' FOR UPDATE`,
      [actorUserId]
    )
    if (!actor.rows[0]) throw new ApprovalError('Approved admin access required.', 403)
    const target = await client.query(
      `SELECT id, role, status FROM users WHERE id = $1 FOR UPDATE`, [userId]
    )
    if (!target.rows[0]) throw new ApprovalError('Account not found.', 404)
    const user = target.rows[0]
    const status = action === 'suspend' ? 'suspended' : 'approved'
    if (user.status === status) return { userId: user.id, status, alreadyDecided: true }
    if (user.status !== (action === 'suspend' ? 'approved' : 'suspended')) {
      throw new ApprovalError('Account cannot make this status transition.', 409)
    }
    if (action === 'suspend' && user.role === 'admin' && String(user.id) === String(actorUserId)) {
      const others = await client.query(
        `SELECT id FROM users WHERE role = 'admin' AND status = 'approved' AND id <> $1
         ORDER BY id FOR UPDATE`, [user.id]
      )
      if (!others.rows.length) throw new ApprovalError('Assign another active admin before suspending yourself.', 409)
    }
    await client.query('UPDATE users SET status = $1, updated_at = NOW() WHERE id = $2', [status, user.id])
    if (action === 'suspend') {
      await client.query('UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL', [user.id])
    }
    const audit = await client.query(
      `INSERT INTO approval_events (user_id, actor_user_id, action, source, reason)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [user.id, actorUserId, action === 'suspend' ? 'suspended' : 'restored', source, cleanReason]
    )
    await appendOutboxEvent(client, {
      type: 'user.account_status_changed', aggregateId: user.id,
      deduplicationKey: `account-status:${audit.rows[0].id}`,
      payload: { userId: user.id, status }
    })
    return { userId: user.id, status, alreadyDecided: false }
  })
}

async function changeAdminRole({ userId, actorUserId, action }) {
  if (!/^[1-9]\d*$/.test(String(userId)) || !['grant', 'revoke'].includes(action)) {
    throw new ApprovalError('Invalid admin role action.')
  }
  return withTransaction(async client => {
    const actor = await client.query(
      "SELECT id FROM users WHERE id = $1 AND role = 'admin' AND status = 'approved' FOR UPDATE",
      [actorUserId]
    )
    if (!actor.rows[0]) throw new ApprovalError('Approved admin access required.', 403)
    const target = await client.query(
      'SELECT id, role, status FROM users WHERE id = $1 FOR UPDATE', [userId]
    )
    const user = target.rows[0]
    if (!user) throw new ApprovalError('Account not found.', 404)
    if (user.status !== 'approved') throw new ApprovalError('Only approved accounts can hold admin status.', 409)
    if (action === 'grant' && user.role === 'admin') {
      return { userId: user.id, role: 'admin', alreadyDecided: true }
    }
    if (action === 'revoke' && user.role !== 'admin') {
      return { userId: user.id, role: user.role, alreadyDecided: true }
    }
    if (action === 'revoke' && String(user.id) === String(actorUserId)) {
      const others = await client.query(
        "SELECT id FROM users WHERE role = 'admin' AND status = 'approved' AND id <> $1 " +
          'ORDER BY id FOR UPDATE', [user.id]
      )
      if (!others.rows.length) throw new ApprovalError('Assign another active admin before revoking your own admin status.', 409)
    }
    const leader = action === 'revoke' ? await client.query(
      'SELECT id FROM bands WHERE leader_user_id = $1 AND is_active = TRUE LIMIT 1', [user.id]
    ) : null
    const role = action === 'grant' ? 'admin' : leader?.rows[0] ? 'band' : 'individual'
    await client.query('UPDATE users SET role = $1, updated_at = NOW() WHERE id = $2', [role, user.id])
    await appendOutboxEvent(client, {
      type: 'user.admin_role_changed', aggregateId: user.id,
      deduplicationKey: 'admin-role:' + user.id + ':' + crypto.randomUUID(),
      payload: { userId: user.id, actorUserId, previousRole: user.role, role }
    })
    return { userId: user.id, role, alreadyDecided: false }
  })
}

module.exports = { ApprovalError, decideApproval, changeAccountStatus, changeAdminRole }
