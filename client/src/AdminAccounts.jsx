import { useEffect, useRef, useState } from 'react'
import { apiFetch } from './auth/api'
import { useAuth } from './auth/AuthProvider'

const button = { padding: '8px 12px', marginTop: 8, borderRadius: 6, border: '1px solid #8a99a8', background: '#fff', cursor: 'pointer' }

export default function AdminAccounts() {
  const { user } = useAuth()
  const [approved, setApproved] = useState([])
  const [suspended, setSuspended] = useState([])
  const [search, setSearch] = useState('')
  const requestId = useRef(0)
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const refresh = async (term = search) => {
    const currentRequest = ++requestId.current
    const query = term.trim() ? '&q=' + encodeURIComponent(term.trim()) : ''
    try {
      const [active, paused] = await Promise.all([
        apiFetch('/admin/users?status=approved' + query),
        apiFetch('/admin/users?status=suspended' + query)
      ])
      if (currentRequest !== requestId.current) return
      setApproved(active.users)
      setSuspended(paused.users)
      setError('')
    } catch (problem) { if (currentRequest === requestId.current) setError(problem.message) }
  }
  useEffect(() => {
    requestId.current += 1
    const timer = setTimeout(() => refresh(search), search ? 250 : 0)
    return () => clearTimeout(timer)
  }, [search])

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
  const changeRole = async account => {
    const action = account.role === 'admin' ? 'revoke' : 'grant'
    if (!window.confirm(`${action === 'grant' ? 'Grant' : 'Revoke'} admin status ${action === 'grant' ? 'to' : 'from'} ${account.display_name}?`)) return
    setBusy(account.id)
    setError('')
    setNotice('')
    try {
      const result = await apiFetch(`/admin/users/${account.id}/admin-role`, {
        method: 'POST', body: JSON.stringify({ action })
      })
      if (Number(account.id) === Number(user.id)) { window.location.reload(); return }
      setNotice(`${account.display_name}: ${result.role}. They can refresh the app to see the change.`)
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
    {action === 'suspend' && <button style={{ ...button, marginLeft: 8 }} disabled={busy === account.id}
      onClick={() => changeRole(account)}>{account.role === 'admin' ? 'Revoke admin' : 'Grant admin'}</button>}
  </article>)

  return <section aria-labelledby="accounts-title" style={{ marginTop: 32 }}>
    <h2 id="accounts-title">Account status</h2>
    <div className="account-search">
      <label htmlFor="account-search">Search name or Telegram handle (optional)</label>
      <input id="account-search" type="search" value={search}
        onChange={event => setSearch(event.target.value)} maxLength={80}
        placeholder="e.g. @username or display name" />
    </div>
    <button style={button} onClick={() => refresh()}>Refresh accounts</button>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <h3>Approved ({approved.length})</h3>
    {approved.length ? list(approved, 'suspend') : <p>{search ? 'No approved accounts match this search.' : 'No approved accounts.'}</p>}
    <h3>Suspended ({suspended.length})</h3>
    {suspended.length ? list(suspended, 'restore') : <p>{search ? 'No suspended accounts match this search.' : 'No suspended accounts.'}</p>}
  </section>
}
