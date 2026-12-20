import { useEffect, useState } from 'react'
import { apiFetch } from './auth/api'
import { labelledDate } from './dateLabels'

export default function AdminBookingRequests() {
  const [requests, setRequests] = useState([])
  const [reasons, setReasons] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const refresh = async () => {
    try { setRequests((await apiFetch('/admin/booking-requests')).requests); setError('') }
    catch (problem) { setError(problem.message) }
  }
  useEffect(() => { refresh() }, [])
  const groups = new Map()
  for (const request of requests) {
    const key = `${request.slot_date} ${request.slot_time}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(request)
  }
  const decide = async (request, action) => {
    const reason = (reasons[request.id] || '').trim()
    if (action === 'reject' && reason.length < 3) { setError('Enter a rejection reason of at least three characters.'); return }
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await apiFetch(`/admin/booking-requests/${request.id}/decision`, {
        method: 'POST', body: JSON.stringify({ action, reason })
      })
      setNotice(`Request #${request.id}: ${result.status}.`)
      await refresh()
    } catch (problem) { setError(problem.message) }
    finally { setBusy(false) }
  }
  return <section style={{ marginTop: 32 }} aria-labelledby="admin-booking-requests-title">
    <h2 id="admin-booking-requests-title">Booking request queue</h2>
    <p>Competing requests share a slot. Approving one makes the others unavailable.</p>
    <button onClick={refresh}>Refresh queue</button>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!groups.size && <p>No pending future requests.</p>}
    {[...groups].map(([slot, entries]) => <article key={slot}
      style={{ border: '1px solid #aabbd0', borderRadius: 8, padding: 12, marginTop: 12 }}>
      <h3 style={{ marginTop: 0 }}>{labelledDate(entries[0].slot_date)} {entries[0].slot_time} Singapore time · {entries.length} request{entries.length === 1 ? '' : 's'}</h3>
      {entries.map(request => <div key={request.id}
        style={{ borderTop: '1px solid #d5dfe9', padding: '10px 0', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ flex: '1 1 180px', minWidth: 0, overflowWrap: 'anywhere' }}><strong>{request.display_name}</strong>
          {request.band_name && <> for <strong>{request.band_name}</strong></>}<br />
          <small>{request.booking_type === 'band' ? 'Band' : 'Individual'} request · {request.telegram_username ? `@${request.telegram_username}` : `Telegram ID ${request.telegram_user_id}`} · #{request.id}</small>
        </div>
        <input aria-label={`Reason for request ${request.id}`} placeholder="Reason for rejection"
          value={reasons[request.id] || ''} onChange={e => setReasons(previous => ({ ...previous, [request.id]: e.target.value }))}
          style={{ flex: '1 1 180px', minWidth: 0, padding: 8 }} />
        <button disabled={busy} onClick={() => decide(request, 'approve')}>Approve</button>
        <button disabled={busy} onClick={() => decide(request, 'reject')}>Reject</button>
      </div>)}
    </article>)}
  </section>
}
