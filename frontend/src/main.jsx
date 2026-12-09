import React, { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Aperture, ChevronLeft, Eye, EyeOff, Github, KeyRound } from 'lucide-react'
import '@fontsource/barlow-condensed/latin-700.css'
import '@fontsource/barlow-condensed/latin-700-italic.css'
import '@fontsource/dm-sans/latin-400.css'
import '@fontsource/dm-sans/latin-600.css'
import '@fontsource/ibm-plex-mono/latin-400.css'
import Landing from './Landing'
import Studio from './Studio'
import { api, Brand, post, Spinner } from './ui'
import './styles.css'

function SignIn({ go, onDemo, onSession, busy, error }) {
  const [oauth, setOauth] = useState(null)
  const [expanded, setExpanded] = useState(false)
  const [value, setValue] = useState('')
  const [show, setShow] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const [localError, setError] = useState(location.search.includes('error=oauth') ? 'GitHub sign-in did not complete. Try again.' : '')
  useEffect(() => { api('/config').then(r => setOauth(r.oauth)).catch(e => setError(e.message)) }, [])
  async function connect(event) {
    event.preventDefault(); setWaiting(true); setError('')
    try { onSession(await post('/auth/token', {token: value})); setValue('') }
    catch (e) { setError(e.message) } finally { setWaiting(false) }
  }
  return <main id="main-content" className="auth-page"><div className="auth-top"><Brand onClick={() => go('/')}/><button className="text-button" onClick={() => go('/')}><ChevronLeft size={16}/> Back to home</button></div>
    <div className="auth-layout"><div className="auth-story"><div className="eyebrow"><i/> REVIEWX STUDIO</div><h1>Your next<br/><em>review.</em></h1></div>
      <section className="auth-card"><Aperture size={36} className="accent"/><h2>Open your studio.</h2><p>Connect GitHub to review a pull request, or explore the workspace with sample code.</p>
        {(localError || error) && <div className="alert" role="alert">{localError || error}</div>}
        {oauth && <a className="button orange wide" href="/api/auth/github"><Github size={18}/> Continue with GitHub</a>}
        <button className={'button wide ' + (oauth ? 'ghost' : 'orange')} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}><KeyRound size={17}/> Connect with a GitHub token</button>
        {expanded && <form className="token-form" onSubmit={connect}><label htmlFor="token">Fine-grained access token</label><div className="input-group"><input id="token" type={show ? 'text':'password'} value={value} onChange={e => setValue(e.target.value)} required minLength={10} autoComplete="off" spellCheck="false" placeholder="github_pat_…"/><button type="button" aria-label={show ? 'Hide token':'Show token'} onClick={() => setShow(!show)}>{show ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div>
          <p>Grant access to your chosen repositories with Contents read and Pull requests read/write for publishing.</p><button className="button orange wide" disabled={waiting}>{waiting ? <Spinner/>:<Github size={16}/>} Connect repository access</button></form>}
        <div className="or"><span/>or<span/></div><p className="signin-note">Have a fine-grained GitHub token? Connect it above to access your repositories.</p>
      </section></div></main>
}

function App() {
  const [path, setPath] = useState(location.pathname)
  const [user, setUser] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [film, setFilm] = useState(() => location.pathname === '/' && !sessionStorage.getItem('rx-intro') && !matchMedia('(prefers-reduced-motion: reduce)').matches)
  const finish = useCallback(() => { sessionStorage.setItem('rx-intro','1'); setFilm(false) }, [])
  const go = useCallback(next => { history.pushState(null,'',next); setPath(next); setError(''); window.scrollTo(0,0) }, [])
  useEffect(() => {
    const pop = () => { setPath(location.pathname); setError(''); setFilm(false) }
    window.addEventListener('popstate',pop)
    return () => window.removeEventListener('popstate',pop)
  }, [])
  useEffect(() => {
    let current = true
    api('/session').then(data => { if(current) { setUser(data); if(path === '/signin') go('/studio') } })
      .catch(e => { if(current && path === '/studio') { if(e.status === 401) {setUser(null); go('/signin')} else setError(e.message) } })
    return () => { current = false }
  }, [path, go])
  function signed(data) { setUser(data); go('/studio') }
  if (path === '/studio') return user
    ? <><a className="skip-link" href="#main-content">Skip to content</a><Studio user={user} updateUser={setUser} home={() => go('/')} signOut={async () => { await post('/logout'); setUser(null); go('/') }}/></>
    : <main id="main-content" className="loading-page">{error ? <><p role="alert">{error}</p><button className="button ghost" onClick={() => location.reload()}>Retry</button></> : <><Spinner/> Opening workspace…</>}</main>
  if (path === '/signin') return <><a className="skip-link" href="#main-content">Skip to content</a><SignIn go={go} onDemo={demo} onSession={signed} busy={busy} error={error}/></>
  return <><a className="skip-link" href="#main-content">Skip to content</a><Landing enter={() => go(user ? '/studio' : '/signin')} message={error} openFilm={film} playFilm={() => setFilm(true)} finishFilm={finish}/></>
}

createRoot(document.getElementById('root')).render(<App/>)
