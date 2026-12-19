import { useEffect, useState } from 'react'
import { apiFetch } from './auth/api'

const button = { padding: '8px 12px', marginTop: 8, borderRadius: 6, border: '1px solid #8a99a8', background: '#fff', cursor: 'pointer' }

export default function AdminAccounts() {
  const [approved, setApproved] = useState([])
  const [suspended, setSuspended] = useState([])
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const refresh = async () => {
    try {
      const [active, paused] = await Promise.all([
        apiFetch('/admin/users?status=approved'), apiFetch('/admin/users?status=suspended')
      ])
      setApproved(active.users)
      setSuspended(paused.users)
      setError('')
    } catch (problem) { setError(problem.message) }
  }
  useEffect(() => { refresh() }, [])

  const change = async (account, action) => {
    if (action === 'suspend' && !window.confirm(`Suspend ${account.display_name}? Their active sessions will end.`)) return
    setBusy(account.id)
    setError('')
    setNotice('')
    try {
      const result = await apiFetch(`/admin/users/${account.id}/status`, {
        method: 'POST', body: JSON.stringify({ action })
      })
      setNotice(`${account.display_name}: ${result.status}.`)
      await refresh()
    } catch (problem) { setError(problem.message) } finally { setBusy(null) }
  }

  const list = (items, action) => items.map(account => <article key={account.id}
    style={{ border: '1px solid #cbd3dc', borderRadius: 8, padding: 12, marginTop: 10 }}>
    <strong>{account.display_name}</strong> ({account.role})
    <div>{account.telegram_username ? `@${account.telegram_username}` : 'No current handle'} · Telegram ID <code>{account.telegram_user_id}</code></div>
    <button style={button} disabled={busy === account.id} onClick={() => change(account, action)}>
      {action === 'suspend' ? 'Suspend account' : 'Restore account'}
    </button>
  </article>)

  return <section aria-labelledby="accounts-title" style={{ marginTop: 32 }}>
    <h2 id="accounts-title">Account status</h2>
    <button style={button} onClick={refresh}>Refresh accounts</button>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <h3>Approved</h3>
    {approved.length ? list(approved, 'suspend') : <p>No approved accounts.</p>}
    <h3>Suspended</h3>
    {suspended.length ? list(suspended, 'restore') : <p>No suspended accounts.</p>}
  </section>
}
