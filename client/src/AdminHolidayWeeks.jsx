import { useEffect, useState } from 'react'
import { apiFetch } from './auth/api'

const addDays = (day, amount) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + amount * 86400000).toISOString().slice(0, 10)
const isMonday = day => /^\d{4}-\d{2}-\d{2}$/.test(day) &&
  new Date(`${day}T00:00:00Z`).getUTCDay() === 1
const button = { padding: '8px 12px', margin: '4px 8px 4px 0', borderRadius: 6,
  border: '1px solid #8193a7', background: '#fff', cursor: 'pointer' }

export default function AdminHolidayWeeks() {
  const [monday, setMonday] = useState('')
  const [count, setCount] = useState(1)
  const [weeks, setWeeks] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const chosen = isMonday(monday) && Number.isInteger(Number(count)) &&
    Number(count) >= 1 && Number(count) <= 12
    ? Array.from({ length: Number(count) }, (_, index) => addDays(monday, index * 7)) : []
  const refresh = async () => {
    try { setWeeks((await apiFetch('/booking-weeks')).weeks); setError('') }
    catch (problem) { setError(problem.message) }
  }
  useEffect(() => { refresh() }, [])
  const release = async () => {
    if (!chosen.length || !window.confirm(`Release holiday weeks: ${chosen.join(', ')}?`)) return
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await apiFetch('/admin/booking-weeks/holiday-release',
        { method: 'POST', body: JSON.stringify({ weeks: chosen }) })
      setNotice(`Released ${result.weeks.length} selected week(s).`)
      await refresh()
    } catch (problem) { setError(problem.message) }
    finally { setBusy(false) }
  }
  const close = async week => {
    if (!window.confirm(`Close holiday week ${week} to new requests? Existing bookings remain.`)) return
    setBusy(true); setError(''); setNotice('')
    try {
      await apiFetch(`/admin/booking-weeks/${week}/close`, { method: 'POST', body: '{}' })
      setNotice(`Closed ${week} to new requests.`)
      await refresh()
    } catch (problem) { setError(problem.message) }
    finally { setBusy(false) }
  }
  return <section aria-labelledby="holiday-weeks-title" style={{ marginTop: 32 }}>
    <h2 id="holiday-weeks-title">Holiday booking weeks</h2>
    <p>Release exact future Monday-to-Sunday weeks. Individual and band requests need admin approval.</p>
    <label>First Monday{' '}<input type="date" value={monday}
      onChange={event => setMonday(event.target.value)} style={{ padding: 8, maxWidth: '100%' }} /></label>{' '}
    <label>Number of weeks{' '}<input type="number" min="1" max="12" step="1" value={count}
      onChange={event => setCount(event.target.value)}
      style={{ width: 66, padding: 8 }} /></label>
    {monday && !isMonday(monday) && <p role="alert">Choose a Monday.</p>}
    {chosen.length > 0 && <p>Selected: {chosen.map(week => `${week}–${addDays(week, 6)}`).join(', ')}</p>}
    <button style={button} disabled={busy || !chosen.length} onClick={release}>Release selected weeks</button>
    <button style={button} onClick={refresh}>Refresh weeks</button>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <h3>Holiday weeks</h3>
    {weeks.filter(item => item.mode === 'holiday').map(item =>
      <div key={item.week} style={{ border: '1px solid #cbd3dc', borderRadius: 8,
        padding: 10, marginTop: 8 }}>
        <strong>{item.week}–{addDays(item.week, 6)}</strong> · {item.phase.replaceAll('_', ' ')}
        {item.phase === 'holiday_released' &&
          <div><button style={button} disabled={busy} onClick={() => close(item.week)}>
            Close to new requests
          </button></div>}
      </div>)}
  </section>
}
