import { useState } from 'react'
import { AuthProvider, useAuth } from './auth/AuthProvider'
import AdminApprovals from './AdminApprovals'
import AdminAccounts from './AdminAccounts'
import AdminBandCycle from './AdminBandCycle'
import AdminBookingRequests from './AdminBookingRequests'
import AdminHolidayWeeks from './AdminHolidayWeeks'
import AdminIntegrations from './AdminIntegrations'
import BandBidding from './BandBidding'
import WeekCalendar from './WeekCalendar'

const shell = { maxWidth: 900, margin: '4vh auto', padding: 24, fontFamily: 'system-ui, sans-serif', lineHeight: 1.5 }
const button = { padding: '10px 16px', borderRadius: 8, border: 0, background: '#2979d1', color: '#fff', cursor: 'pointer' }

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
    <p>Handle from Telegram: <strong>{user.username ? `@${user.username}` : 'Not set'}</strong></p>
    {!user.username && <p role="status">Set a public Telegram username in Telegram settings, then close and reopen this app before submitting.</p>}
    <form onSubmit={submit}>
      <label htmlFor="display-name">Preferred display name</label><br />
      <input id="display-name" value={name} onChange={event => setName(event.target.value)} required minLength={2} maxLength={80}
        style={{ width: '100%', boxSizing: 'border-box', padding: 10, margin: '8px 0 16px' }} />
      <button style={button} disabled={saving || !user.username}>{saving ? 'Submitting…' : 'Submit for approval'}</button>
    </form>
    {error && <p role="alert">{error}</p>}
  </>
}

function Content() {
  const { loading, user, error, blocked, logout } = useAuth()
  const loginError = new URLSearchParams(window.location.search).get('auth_error')
  return <main style={shell}>
    <h1>Jukebox UAT</h1>
    {loading && <p role="status">Checking your session…</p>}
    {!loading && error && !blocked && <p role="alert">{error}</p>}
    {!loading && loginError && <p role="alert">Telegram login did not complete. Please try again.</p>}
    {!loading && blocked && <p role="status">Your account is {blocked}. Contact an admin if you need help.</p>}
    {!loading && !user && !blocked && <>
      <p>Log in with your Telegram account to request access.</p>
      <a href="/api/auth/telegram/login" style={{ ...button, display: 'inline-block', textDecoration: 'none' }}>Log in with Telegram</a>
    </>}
    {!loading && user?.status === 'onboarding' && <Onboarding />}
    {!loading && user?.status === 'pending' && <>
      <p role="status">Your request is awaiting an admin’s roster check.</p>
      {!user.username && <p>Set a public Telegram username in Telegram settings, then close and reopen this app so the admin can match your handle.</p>}
    </>}
    {!loading && user?.status === 'approved' && <>
      <p>Signed in as {user.display_name} ({user.role}).</p>
      <WeekCalendar />
      <BandBidding />
      {user.role === 'admin' && <><AdminBookingRequests /><AdminHolidayWeeks /><AdminBandCycle /><AdminApprovals /><AdminAccounts /><AdminIntegrations /></>}
    </>}
    {!loading && user && <p><button onClick={logout} style={{ ...button, background: '#4d5966' }}>Log out</button></p>}
  </main>
}

function App() {
  return <AuthProvider><Content /></AuthProvider>
}

export default App
