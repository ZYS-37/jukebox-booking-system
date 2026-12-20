import { useEffect, useState } from 'react'
import { apiFetch } from './auth/api'
import { useAuth } from './auth/AuthProvider'
import { labelledDate } from './dateLabels'
import './BookingCalendar.css'

const TIMES = ['07:00', '09:00', '11:00', '13:00', '15:00', '17:00', '19:00', '21:00']
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const addDays = (day, amount) => new Date(Date.parse(`${day}T00:00:00Z`) + amount * 86400000).toISOString().slice(0, 10)
const key = (date, time) => `${date}:${time}`
const canRequestIndividual = (weekState, date, time) =>
  ((weekState?.phase === 'individual_open' && weekState.mode === 'normal') ||
    (weekState?.phase === 'holiday_released' && weekState.mode === 'holiday')) &&
  Date.parse(`${date}T${time}:00+08:00`) - Date.now() >= 72 * 3600000
const canRequestHolidayBand = (weekState, date, time) =>
  weekState?.mode === 'holiday' && weekState.phase === 'holiday_released' &&
  Date.parse(`${date}T${time}:00+08:00`) > Date.now()

export default function BookingCalendar() {
  const { user } = useAuth()
  const [weeks, setWeeks] = useState([])
  const [week, setWeek] = useState('')
  const [bookings, setBookings] = useState([])
  const [pendingRequests, setPendingRequests] = useState([])
  const [blocks, setBlocks] = useState([])
  const [requests, setRequests] = useState([])
  const [bands, setBands] = useState([])
  const [selectedBandId, setSelectedBandId] = useState('')
  const [selected, setSelected] = useState(null)
  const [blockDate, setBlockDate] = useState('')
  const [blockTimes, setBlockTimes] = useState([])
  const [blockLabel, setBlockLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const loadWeeks = async () => {
    try {
      const [states, own] = await Promise.all([apiFetch('/booking-weeks'), apiFetch('/bands/mine')])
      setWeeks(states.weeks)
      setBands(own.bands)
      setSelectedBandId(current => current || String(own.bands[0]?.id || ''))
      setWeek(current => current || states.weeks.find(item => item.phase === 'individual_open')?.week || states.weeks[0]?.week || '')
    } catch (problem) { setError(problem.message) }
  }
  const refresh = async () => {
    if (!week) return
    try {
      const [slots, mine] = await Promise.all([
        apiFetch(`/bookings?week=${week}`), apiFetch(`/booking-requests/mine?week=${week}`)
      ])
      setBookings(slots.bookings)
      setPendingRequests(slots.pending_requests || [])
      setBlocks(slots.blocks || [])
      setRequests(mine.requests)
      setError('')
    } catch (problem) { setError(problem.message) }
  }
  useEffect(() => { loadWeeks() }, [])
  useEffect(() => { refresh() }, [week])
  const act = async (path, body = {}) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await apiFetch(path, { method: 'POST', body: JSON.stringify(body) })
      await refresh()
      setNotice(result.blocks ? `${result.blocks.length} slot(s) blocked for ${blockLabel.trim()}.` :
        result.status === 'pending' ? 'Request submitted. An admin will decide it.' :
          result.status ? `Slot ${result.status.replaceAll('_', ' ')}.` : 'Schedule updated.')
      return result
    } catch (problem) { setError(problem.message); return null }
    finally { setBusy(false) }
  }
  const state = weeks.find(item => item.week === week)
  const dates = week ? Array.from({ length: 7 }, (_, i) => addDays(week, i)) : []
  const bookingBySlot = new Map(bookings.map(item => [key(item.slot_date, item.slot_time), item]))
  const blockBySlot = new Map(blocks.map(item => [key(item.slot_date, item.slot_time), item]))
  const pendingBySlot = new Map()
  for (const request of pendingRequests) {
    const slot = key(request.slot_date, request.slot_time)
    if (!pendingBySlot.has(slot)) pendingBySlot.set(slot, [])
    pendingBySlot.get(slot).push(request)
  }
  const ownBandIds = new Set(bands.map(item => Number(item.id)))
  const selectedBooking = selected && bookingBySlot.get(key(selected.date, selected.time))
  const selectedBlock = selected && blockBySlot.get(key(selected.date, selected.time))
  const selectedPending = selected ? pendingBySlot.get(key(selected.date, selected.time)) || [] : []
  const ownPending = selected ? requests.filter(item => item.status === 'pending' &&
    item.slot_date === selected.date && item.slot_time === selected.time &&
    Date.parse(`${item.slot_date}T${item.slot_time}:00+08:00`) > Date.now()) : []
  const eligible = selected && !selectedBooking && !selectedBlock && !ownPending.some(item => item.booking_type === 'individual') &&
    canRequestIndividual(state, selected.date, selected.time)
  const bandEligible = selected && !selectedBooking && !selectedBlock && selectedBandId &&
    !ownPending.some(item => item.booking_type === 'band' &&
      Number(item.band_id) === Number(selectedBandId)) &&
    canRequestHolidayBand(state, selected.date, selected.time)
  const createBlock = async () => {
    if (!blockDate || !blockTimes.length || !blockLabel.trim()) return
    if (!window.confirm(`Block ${blockDate} at ${blockTimes.join(', ')} for ${blockLabel.trim()}?`)) return
    const result = await act('/admin/slot-blocks', { slot_date: blockDate,
      slot_times: blockTimes, label: blockLabel })
    if (result) { setBlockTimes([]); setBlockLabel('') }
  }
  const approvedRequests = requests.filter(request =>
    request.status === 'approved' && request.booking_status === 'confirmed' &&
    Date.parse(request.slot_date + 'T' + request.slot_time + ':00+08:00') > Date.now())
  const activePendingRequests = requests.filter(request =>
    request.status === 'pending' &&
    Date.parse(request.slot_date + 'T' + request.slot_time + ':00+08:00') > Date.now())
  const otherRequests = requests.filter(request =>
    !approvedRequests.includes(request) && !activePendingRequests.includes(request))
  const requestGroups = [
    ['Approved bookings', approvedRequests],
    ['Pending bookings', activePendingRequests],
    ['Other bookings', otherRequests]
  ]
  return <section className="booking-calendar" aria-labelledby="booking-calendar-title">
    <div className="booking-calendar-heading">
      <div><h2 id="booking-calendar-title">Practice room calendar</h2>
        <p>Choose a slot, then request it. Requests await admin approval.</p></div>
      <button onClick={() => { loadWeeks(); refresh() }}>Refresh</button>
    </div>
    <label className="booking-week-label">Week of{' '}
      <select value={week} onChange={e => { setWeek(e.target.value); setSelected(null); setBlockDate(''); setBlockTimes([]) }}>
        <option value="">Choose a week</option>
        {weeks.map(item => <option key={item.week} value={item.week}>{item.week} · {item.phase.replaceAll('_', ' ')}</option>)}
      </select>
    </label>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {state && <p className="booking-week-phase">Week status: {state.phase.replaceAll('_', ' ')}. Times are Singapore time.</p>}
    {week && <div className="booking-legend" aria-label="Slot status legend">
      <span><i className="booking-legend-swatch booking-slot-available" />Available</span>
      <span><i className="booking-legend-swatch booking-slot-pending" />Requested</span>
      <span><i className="booking-legend-swatch booking-slot-mine" />My booking</span>
      <span><i className="booking-legend-swatch booking-slot-band" />Band booking</span>
      <span><i className="booking-legend-swatch booking-slot-blocked" />Event block</span>
      <span><i className="booking-legend-swatch booking-slot-booked" />Other booking / closed</span>
    </div>}
    {week && <p className="booking-scroll-hint">Scroll sideways to see the full week.</p>}
    {week && <div className="booking-grid-scroll"><div className="booking-grid" role="grid" aria-label={`Practice slots for week of ${week}`}>
      <div className="booking-grid-corner" />
      {dates.map((date, i) => <div className="booking-grid-day" key={date}>{DAYS[i]}<small>{date.slice(5)}</small></div>)}
      {TIMES.map(time => <div className="booking-grid-row" key={time}>
        <div className="booking-grid-time">{time}</div>
        {dates.map(date => {
          const booking = bookingBySlot.get(key(date, time))
          const block = blockBySlot.get(key(date, time))
          const pending = pendingBySlot.get(key(date, time)) || []
          const open = !block && (canRequestIndividual(state, date, time) ||
            (bands.length > 0 && canRequestHolidayBand(state, date, time))
          )
          const mine = booking?.booking_type === 'individual' && Number(booking.user_id) === Number(user.id)
          const holder = booking?.booked_for || booking?.band_name || 'Booked'
          const kind = block ? 'blocked' : booking ? mine ? 'mine' : booking.booking_type === 'band' ? 'band' : 'booked' :
            pending.length ? 'pending' : open ? 'available' : 'closed'
          const status = block ? 'Blocked' : booking ? 'Confirmed' : pending.length ? `Requested (${pending.length})` : open ? 'Available' : 'Closed'
          const names = block ? block.label : booking ? holder : pending.map(item => item.requester_name).join(', ')
          return <button type="button" role="gridcell" key={date}
            className={`booking-slot booking-slot-${kind}`}
            aria-pressed={selected?.date === date && selected?.time === time}
            aria-label={`${date} at ${time}: ${status}${names ? ` for ${names}` : ''}`}
            title={names ? `${status}: ${names}` : status}
            onClick={() => setSelected({ date, time })}>
            <span className="booking-slot-status">{status}</span>
            {names && <span className="booking-slot-names">{names}</span>}
          </button>
        })}
      </div>)}
    </div></div>}
    {selected && <div className="booking-selection">
      <h3>{labelledDate(selected.date)} at {selected.time}</h3>
      {selectedBooking && <p>Confirmed for <strong>{selectedBooking.booked_for || selectedBooking.band_name || 'Booked'}</strong>.</p>}
      {selectedBlock && <p>Blocked for <strong>{selectedBlock.label}</strong>.</p>}
      {selectedBlock && user.role === 'admin' && <button disabled={busy} onClick={() => {
        if (window.confirm(`Remove the ${selectedBlock.label} event block?`))
          act(`/admin/slot-blocks/${selectedBlock.id}/remove`)
      }}>Remove block</button>}
      {!selectedBooking && selectedPending.length > 0 && <div>
        <p>{selectedPending.length} pending request{selectedPending.length === 1 ? '' : 's'}. Requests do not hold this slot.</p>
        <ul>{selectedPending.map((item, index) => <li key={index}>{item.requester_name}</li>)}</ul>
      </div>}
      {ownPending.length > 0 && <p>Your pending request{ownPending.length === 1 ? '' : 's'}: {ownPending.map(item =>
        item.band_name || 'Individual').join(', ')}.</p>}
      {eligible && <button disabled={busy} onClick={() => act('/individual-booking-requests',
        { slot_date: selected.date, slot_time: selected.time })}>Request slot</button>}
      {state?.mode === 'holiday' && bands.length > 0 && !selectedBooking && !selectedBlock &&
        <div><label>Request for band{' '}<select value={selectedBandId}
          onChange={event => setSelectedBandId(event.target.value)}>
          {bands.map(band => <option key={band.id} value={band.id}>{band.name}</option>)}
        </select></label>{' '}
        {bandEligible && <button disabled={busy} onClick={() => act('/holiday-booking-requests',
          { band_id: Number(selectedBandId), slot_date: selected.date, slot_time: selected.time })}>
          Request for band
        </button>}</div>}
      {ownPending.map(item => <button key={item.id} disabled={busy}
        onClick={() => act(`/booking-requests/${item.id}/withdraw`)}>
        Withdraw {item.band_name || 'individual'} request
      </button>)}
      {selectedBooking?.booking_type === 'individual' && Number(selectedBooking.user_id) === Number(user.id) && user.role !== 'admin' &&
        <button disabled={busy} onClick={() => { if (window.confirm('Cancel this booking?')) act(`/bookings/${selectedBooking.id}/cancel`) }}>Cancel booking</button>}
      {selectedBooking && user.role === 'admin' &&
        <button disabled={busy} onClick={() => {
          const reason = window.prompt('Reason for admin cancellation (at least three characters):')
          if (reason !== null) act(`/bookings/${selectedBooking.id}/cancel`, { reason })
        }}>Cancel booking as admin</button>}
      {selectedBooking?.booking_type === 'band' && ownBandIds.has(Number(selectedBooking.band_id)) &&
        <button disabled={busy} onClick={() => { if (window.confirm('Release this band slot?')) act(`/bookings/${selectedBooking.id}/release`) }}>Release slot</button>}
      {!eligible && !bandEligible && !selectedBooking && !selectedBlock && ownPending.length === 0 &&
        <p>This slot is not open for a new request.</p>}
    </div>}
    {user.role === 'admin' && week && <div className="booking-selection">
      <h3>Block slots for an event</h3>
      <p>Select a future date and its two-hour slots. Existing confirmed bookings cannot be blocked.</p>
      <label>Date{' '}<input type="date" value={blockDate} min={dates[0]} max={dates[6]}
        onChange={event => { setBlockDate(event.target.value); setBlockTimes([]) }} /></label>
      <div className="booking-block-times">
        {TIMES.map(time => <label key={time}><input type="checkbox" checked={blockTimes.includes(time)}
          disabled={!blockDate || Boolean(bookingBySlot.get(key(blockDate, time))) ||
            Boolean(blockBySlot.get(key(blockDate, time)))}
          onChange={event => setBlockTimes(current => event.target.checked
            ? [...current, time].sort() : current.filter(item => item !== time))} /> {time}</label>)}
      </div>
      <label>Event label{' '}<input type="text" maxLength="120" value={blockLabel}
        onChange={event => setBlockLabel(event.target.value)} placeholder="e.g. Orientation event" /></label>{' '}
      <button disabled={busy || !blockDate || !blockTimes.length || blockLabel.trim().length < 2}
        onClick={createBlock}>Block selected slots</button>
    </div>}
    <h3>My requests</h3>
    {requests.length ? requestGroups.map(([title, items]) => <div className="booking-request-group" key={title}>
      <h4>{title} <span>({items.length})</span></h4>
      {items.length ? <ul className="booking-request-list">{items.map(request =>
        <li key={request.id}><strong>{labelledDate(request.slot_date)} {request.slot_time}</strong> · {request.band_name || 'Individual'} · {request.status.replaceAll('_', ' ')}
          {request.status === 'approved' && request.booking_status && request.booking_status !== 'confirmed' &&
            <span> · booking {request.booking_status.replaceAll('_', ' ')}</span>}
          {request.decision_reason && <span> · {request.decision_reason}</span>}
          {request.status === 'pending' && Date.parse(request.slot_date + 'T' + request.slot_time + ':00+08:00') > Date.now() &&
            <button disabled={busy} onClick={() => act('/booking-requests/' + request.id + '/withdraw')}>Withdraw</button>}
        </li>)}</ul> : <p>None this week.</p>}
    </div>) : <p>No requests for this week.</p>}
  </section>
}
