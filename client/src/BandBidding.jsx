import { useEffect, useState } from 'react'
import { apiFetch } from './auth/api'
import { labelledDate, weekday } from './dateLabels'

const TIMES = ['07:00', '09:00', '11:00', '13:00', '15:00', '17:00', '19:00', '21:00']
const button = { padding: '8px 12px', marginTop: 10, borderRadius: 6, border: '1px solid #8193a7', background: '#fff', cursor: 'pointer' }
const input = { padding: 8, margin: '4px 8px', maxWidth: '100%' }

export default function BandBidding() {
  const [bands, setBands] = useState([])
  const [weeks, setWeeks] = useState([])
  const [bandId, setBandId] = useState('')
  const [week, setWeek] = useState('')
  const [choices, setChoices] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const refresh = async () => {
    try {
      const [bandData, weekData] = await Promise.all([apiFetch('/bands/mine'), apiFetch('/booking-weeks')])
      setBands(bandData.bands)
      setWeeks(weekData.weeks.filter(item => item.mode === 'normal' && item.phase === 'band_bidding'))
      if (!bandId && bandData.bands[0]) setBandId(String(bandData.bands[0].id))
      if (!week) setWeek(weekData.weeks.find(item => item.bidding_open)?.week || '')
      setError('')
    } catch (problem) { setError(problem.message) }
  }
  useEffect(() => { refresh() }, [])
  useEffect(() => {
    if (!bandId || !week) return
    let active = true
    apiFetch(`/bands/${bandId}/bids/${week}`).then(data => {
      if (active) setChoices(data.bids.length === 3
        ? data.bids.map(bid => ({ slot_date: bid.slot_date, slot_time: bid.slot_time }))
        : TIMES.slice(0, 3).map(time => ({ slot_date: week, slot_time: time })))
    }).catch(problem => { if (active) setError(problem.message) })
    return () => { active = false }
  }, [bandId, week])

  const selectedWeek = weeks.find(item => item.week === week)
  const updateChoice = (index, field, value) => setChoices(previous => previous.map((choice, i) =>
    i === index ? { ...choice, [field]: value } : choice))
  const submit = async event => {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await apiFetch(`/bands/${bandId}/bids/${week}`, {
        method: 'PUT', body: JSON.stringify({ choices })
      })
      setNotice('Your three ranked band bids were saved.')
    } catch (problem) { setError(problem.message) } finally { setBusy(false) }
  }

  return <section aria-labelledby="bidding-title" style={{ marginTop: 32 }}>
    <h2 id="bidding-title">Band bidding</h2>
    <p>Choose three different slots for one Monday-to-Sunday week. Rank 1 is your strongest preference. Bids close Thursday at 12:00 Singapore time before that week.</p>
    <button style={button} onClick={refresh}>Refresh weeks and bands</button>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {bands.length === 0 ? <p>You are not currently the leader of an active band.</p> : <>
      <div>
        <label>Band{' '}<select style={input} value={bandId} onChange={event => setBandId(event.target.value)}>
          {bands.map(band => <option key={band.id} value={band.id}>{band.name} ({band.band_type})</option>)}
        </select></label>
        <label>Target week{' '}<select style={input} value={week} onChange={event => setWeek(event.target.value)}>
          <option value="">Choose an open week</option>
          {weeks.map(item => <option key={item.week} value={item.week}>{labelledDate(item.week)} — {item.bidding_open ? 'open' : 'closed'}</option>)}
        </select></label>
      </div>
      {selectedWeek && <p>Bidding: <strong>{selectedWeek.bidding_open ? 'Open' : 'Closed'}</strong>. Deadline: {new Date(selectedWeek.deadline).toLocaleString('en-SG', { timeZone: 'Asia/Singapore' })} Singapore time.</p>}
      {week && choices.length === 3 && <form onSubmit={submit}>
        {choices.map((choice, index) => <div key={index}>
          <strong>Rank {index + 1}</strong>{' '}
          <input style={input} type="date" aria-label={`Rank ${index + 1} date`} value={choice.slot_date}
            onChange={event => updateChoice(index, 'slot_date', event.target.value)} required />
          <span className="band-bid-weekday" aria-live="polite">{weekday(choice.slot_date)}</span>
          <select style={input} aria-label={`Rank ${index + 1} time`} value={choice.slot_time}
            onChange={event => updateChoice(index, 'slot_time', event.target.value)}>
            {TIMES.map(time => <option key={time} value={time}>{time}</option>)}
          </select>
        </div>)}
        <button style={button} disabled={busy || !selectedWeek?.bidding_open}>Save ranked bids</button>
      </form>}
    </>}
  </section>
}
