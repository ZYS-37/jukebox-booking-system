import { useEffect, useState } from 'react'
import { apiFetch } from './auth/api'

const actionButton = { padding: '8px 12px', marginRight: 8, marginTop: 8, borderRadius: 6, border: '1px solid #8a99a8', background: '#fff', cursor: 'pointer' }

export default function AdminApprovals() {
  const [requests, setRequests] = useState([])
  const [confirmed, setConfirmed] = useState({})
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const refresh = async () => {
    try {
      const response = await apiFetch('/admin/approval-requests')
      setRequests(response.requests)
      setError('')
    } catch (problem) { setError(problem.message) }
  }
  useEffect(() => { refresh() }, [])

  const decide = async (item, action) => {
    if (action !== 'reject' && !confirmed[item.id]) {
      setError('Confirm the handle against the trusted roster first.')
      return
    }
    setBusy(item.id)
    setError('')
    setNotice('')
    try {
      const result = await apiFetch(`/admin/approval-requests/${item.id}/decision`, {
        method: 'POST', body: JSON.stringify({ action, roster_confirmed: confirmed[item.id] === true })
      })
      setNotice(`${item.display_name}: ${result.status}${result.certified ? ' and MR-certified' : ''}.`)
      await refresh()
    } catch (problem) { setError(problem.message) } finally { setBusy(null) }
  }

  return <section aria-labelledby="approvals-title" style={{ marginTop: 32 }}>
    <h2 id="approvals-title">Pending account approvals</h2>
    <p>Match each last-seen Telegram handle with the trusted roster. The Telegram ID stays linked to the account if the handle changes.</p>
    <button onClick={refresh} style={actionButton}>Refresh</button>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {requests.length === 0 && <p>No pending accounts.</p>}
    {requests.map(item => <article key={item.id} style={{ border: '1px solid #cbd3dc', borderRadius: 8, padding: 16, marginTop: 14 }}>
      <strong>{item.display_name}</strong>
      <div>Telegram handle: <strong>{item.telegram_username ? `@${item.telegram_username}` : 'Not available'}</strong></div>
      <div>Telegram ID: <code>{item.telegram_user_id}</code></div>
      <div>Requested: {new Date(item.created_at).toLocaleString()}</div>
      <label style={{ display: 'block', marginTop: 12 }}>
        <input type="checkbox" checked={confirmed[item.id] === true}
          onChange={event => setConfirmed(previous => ({ ...previous, [item.id]: event.target.checked }))} />
        {' '}I matched this handle to the trusted roster
      </label>
      <div>
        <button style={actionButton} disabled={busy === item.id || !item.telegram_username || !confirmed[item.id]} onClick={() => decide(item, 'approve')}>Approve</button>
        <button style={actionButton} disabled={busy === item.id || !item.telegram_username || !confirmed[item.id]} onClick={() => decide(item, 'approve_certify')}>Approve + certify</button>
        <button style={actionButton} disabled={busy === item.id} onClick={() => decide(item, 'reject')}>Reject</button>
      </div>
    </article>)}
  </section>
}
