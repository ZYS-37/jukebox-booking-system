import { useEffect, useState } from 'react'
import { apiFetch } from './auth/api'

export default function AdminIntegrations() {
  const [state, setState] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const refresh = async () => {
    try { setState(await apiFetch('/admin/integrations')); setError('') }
    catch (problem) { setError(problem.message) }
  }
  useEffect(() => { refresh() }, [])
  const retry = async id => {
    setBusy(true)
    try { await apiFetch(`/admin/integrations/${id}/retry`, { method: 'POST', body: '{}' }); await refresh() }
    catch (problem) { setError(problem.message) }
    finally { setBusy(false) }
  }
  return <section style={{ marginTop: 32 }} aria-labelledby="integrations-title">
    <h2 id="integrations-title">Integration delivery</h2>
    <p>Calendar: {state?.calendar_configured ? 'configured' : 'awaiting UAT credentials'}.
      Failed delivery can be retried without changing the booking decision.</p>
    <button onClick={refresh}>Refresh delivery status</button>
    {error && <p role="alert">{error}</p>}
    {state && <p>{state.summary.map(item => `${item.status}: ${item.total}`).join(' · ') || 'No outstanding events.'}</p>}
    {state?.events?.length > 0 && <ul>{state.events.map(event => <li key={event.id}
      style={{ overflowWrap: 'anywhere' }}>
      <strong>{event.event_type}</strong> #{event.aggregate_id} · {event.status} · attempts {event.attempts}
      {event.last_error && <span> · {event.last_error}</span>}
      {['failed', 'dead'].includes(event.status) && <button disabled={busy}
        onClick={() => retry(event.id)}>Retry</button>}
    </li>)}</ul>}
  </section>
}
