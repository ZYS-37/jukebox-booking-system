import { createContext, useContext, useEffect, useState } from 'react'
import { apiFetch } from './api'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [state, setState] = useState({ loading: true, user: null, error: '', blocked: '' })

  useEffect(() => {
    let active = true
    const start = async () => {
      try {
        const miniApp = window.Telegram?.WebApp
        if (miniApp?.initData) {
          miniApp.ready()
          const session = await apiFetch('/auth/telegram/miniapp', {
            method: 'POST', body: JSON.stringify({ initData: miniApp.initData })
          })
          if (active) setState({ loading: false, user: session.user, error: '', blocked: '' })
          return
        }
        const session = await apiFetch('/session')
        if (active) setState({
          loading: false, user: session.user || null, error: '',
          blocked: session.status || new URLSearchParams(window.location.search).get('account_status') || ''
        })
      } catch (error) {
        if (active) setState({ loading: false, user: null, error: error.message, blocked: error.accountStatus || '' })
      }
    }
    start()
    return () => { active = false }
  }, [])

  const submitProfile = async displayName => {
    const result = await apiFetch('/onboarding', {
      method: 'POST', body: JSON.stringify({ display_name: displayName })
    })
    setState(previous => ({ ...previous, user: result.user }))
  }

  const logout = async () => {
    await apiFetch('/logout', { method: 'POST' })
    setState({ loading: false, user: null, error: '', blocked: '' })
  }

  return <AuthContext.Provider value={{ ...state, submitProfile, logout }}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const value = useContext(AuthContext)
  if (!value) throw new Error('AuthProvider is required.')
  return value
}
