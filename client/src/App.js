import { useEffect, useState } from 'react'
import { AuthProvider, useAuth } from './auth/AuthProvider'
import AdminApprovals from './AdminApprovals'
import AdminAccounts from './AdminAccounts'
import AdminBands from './AdminBands'
import AdminBandCycle from './AdminBandCycle'
import AdminBookingRequests from './AdminBookingRequests'
import AdminHolidayWeeks from './AdminHolidayWeeks'
import AdminIntegrations from './AdminIntegrations'
import BandBidding from './BandBidding'
import WeekCalendar from './WeekCalendar'
import Blobs from './components/Blobs'
import Mascot from './assets/mascot.svg'
import './App.css'

const greetings = ['Ready to rock? 🎸', 'Make some music! 🎵', 'Welcome back, rockstar! 🌟', 'Time to jam! 🥁', 'Book some slots today! 🎹']

function Greeting() {
  const [text, setText] = useState('')
  const [index, setIndex] = useState(0)
  const [deleting, setDeleting] = useState(false)
  const [reducedMotion, setReducedMotion] = useState(false)
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setReducedMotion(media.matches)
    update()
    media.addEventListener?.('change', update)
    return () => media.removeEventListener?.('change', update)
  }, [])
  useEffect(() => {
    if (reducedMotion) return
    const greeting = greetings[index]
    const delay = !deleting && text.length === greeting.length ? 1500 : deleting ? 35 : 75
    const timer = setTimeout(() => {
      if (!deleting && text.length === greeting.length) setDeleting(true)
      else if (deleting && text.length === 0) { setDeleting(false); setIndex(previous => (previous + 1) % greetings.length) }
      else setText(greeting.slice(0, text.length + (deleting ? -1 : 1)))
    }, delay)
    return () => clearTimeout(timer)
  }, [text, index, deleting, reducedMotion])
  return <p className="jukebox-greeting">{reducedMotion ? greetings[0] : text}<span className="jukebox-cursor" aria-hidden="true">|</span></p>
}

function Onboarding() {
  const { user, submitProfile } = useAuth()
  const [name, setName] = useState(user.display_name === 'Telegram user' ? '' : user.display_name)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const submit = async event => {
    event.preventDefault()
    setError('')
    setSaving(true)
    try { await submitProfile(name) } catch (problem) { setError(problem.message) } finally { setSaving(false) }
  }
  return <>
    <h2>Complete your profile</h2>
    <p>Admins will match your Telegram handle against the trusted resident roster. No email is needed.</p>
    <p className="jukebox-handle">Telegram handle <strong>{user.username ? '@' + user.username : 'Not set'}</strong></p>
    {!user.username && <p className="jukebox-notice" role="status">Set a public Telegram username in Telegram settings, then close and reopen this app before submitting.</p>}
    <form onSubmit={submit} className="jukebox-profile-form">
      <label htmlFor="display-name">Preferred display name</label>
      <input id="display-name" value={name} onChange={event => setName(event.target.value)} required minLength={2} maxLength={80}
        />
      <button className="jukebox-button" disabled={saving || !user.username}>{saving ? 'Submitting…' : 'Submit for approval'}</button>
    </form>
    {error && <p className="jukebox-error" role="alert">{error}</p>}
  </>
}

function Content() {
  const { loading, user, error, blocked, logout } = useAuth()
  const loginError = new URLSearchParams(window.location.search).get('auth_error')
  return <div className="jukebox-app">
    <div className="jukebox-background" aria-hidden="true"><Blobs /></div>
    {loading || blocked || user?.status !== 'approved' ? <main className="jukebox-login">
      <section className="jukebox-card jukebox-brand-card" aria-label="Jukebox">
        <h1>Jukebox</h1><img src={Mascot} alt="Jukebox mascot" /><Greeting />
      </section>
      <section className="jukebox-card jukebox-login-card" aria-label="Account access">
        {loading && <><h2>Getting ready</h2><p role="status">Checking your session…</p></>}
        {!loading && blocked && <><div className="jukebox-state-icon" aria-hidden="true">🔒</div><h2>Account {blocked}</h2><p role="status">Contact an admin if you need help.</p></>}
        {!loading && !blocked && user?.status === 'onboarding' && <Onboarding />}
        {!loading && !blocked && user?.status === 'pending' && <><div className="jukebox-state-icon" aria-hidden="true">⏳</div><h2>Account pending</h2><p role="status">Your request is awaiting an admin’s roster check.</p>{!user.username && <p>Set a public Telegram username in Telegram settings, then close and reopen this app so the admin can match your handle.</p>}</>}
        {!loading && !user && !blocked && <><h2>Welcome to the practice room</h2><p>Sign in with Telegram to request access and book a slot.</p><a className="jukebox-button jukebox-login-action" href="/api/auth/telegram/login">Log in with Telegram</a><p className="jukebox-small">Your Telegram account keeps your bookings and requests together.</p></>}
        {!loading && error && !blocked && <p className="jukebox-error" role="alert">{error}</p>}
        {!loading && loginError && <p className="jukebox-error" role="alert">Telegram login did not complete. Please try again.</p>}
        {!loading && user && <button className="jukebox-button jukebox-button-secondary jukebox-logout" onClick={logout}>Log out</button>}
      </section>
    </main> : <main className="jukebox-dashboard">
      <header className="jukebox-dashboard-header jukebox-card">
        <div className="jukebox-dashboard-brand"><img src={Mascot} alt="" /><div><span className="jukebox-eyebrow">Practice room</span><h1>Jukebox</h1><p>Ready to jam, {user.display_name}?</p></div></div>
        <div className="jukebox-header-actions"><span className="jukebox-role">{user.role}</span><button className="jukebox-button jukebox-button-secondary" onClick={logout}>Log out</button></div>
      </header>
      <nav className="jukebox-quick-nav" aria-label="Page sections"><a href="#calendar">Calendar</a><a href="#bands">Band bidding</a>{user.role === 'admin' && <a href="#admin-tools">Admin tools</a>}</nav>
      <div className="jukebox-dashboard-sections">
        <div id="calendar"><WeekCalendar /></div>
        <div id="bands"><BandBidding /></div>
        {user.role === 'admin' && <div id="admin-tools" className="jukebox-admin-sections"><div className="jukebox-admin-heading"><span className="jukebox-eyebrow">Management</span><h2>Admin tools</h2></div><AdminBookingRequests /><AdminHolidayWeeks /><AdminBands /><AdminBandCycle /><AdminApprovals /><AdminAccounts /><AdminIntegrations /></div>}
      </div>
    </main>}
  </div>
}

function App() {
  return <AuthProvider><Content /></AuthProvider>
}

export default App
