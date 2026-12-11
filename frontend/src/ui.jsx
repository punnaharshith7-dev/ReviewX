import React, { useEffect, useRef } from 'react'
import { LoaderCircle, X } from 'lucide-react'

export async function api(path, options = {}) {
  const response = await fetch('/api' + path, {
    ...options, headers: { 'Content-Type': 'application/json', 'X-ReviewX-Request': 'studio', ...options.headers },
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || data === null) {
    const error = new Error(typeof data?.detail === 'string' ? data.detail : 'The workspace could not complete this request. Check the API connection and try again.')
    error.status = response.status
    throw error
  }
  return data
}

export const post = (path, body = {}) => api(path, { method: 'POST', body: JSON.stringify(body) })

export function Brand({ onClick }) {
  return <a className="brand" href="/" onClick={event => { if (onClick) { event.preventDefault(); onClick() } }} aria-label="ReviewX home">
    <span className="brand-mark" aria-hidden="true"/><span>Review<span className="brand-x">X</span></span>
  </a>
}

export function LensMark({size=31}) {
  return <svg className="lens-mark" width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" fill="none">
    <circle cx="20" cy="20" r="17" stroke="currentColor" strokeWidth="2.4"/>
    <path d="M20 7.5 28.7 12.4 26.5 22.4 18.2 19.7Z" fill="currentColor" opacity=".96"/>
    <path d="M32.8 13 32.9 23 24 27.7 23.5 18.8Z" fill="currentColor" opacity=".76"/>
    <path d="M30.8 29.5 22.2 34.5 14.8 27.4 23.4 23.9Z" fill="currentColor" opacity=".62"/>
    <circle cx="20" cy="20" r="3.2" fill="#17110e" stroke="currentColor" strokeWidth="1.6"/>
  </svg>
}

export function Spinner() {
  return <LoaderCircle size={17} className="spin" aria-hidden="true" />
}

export function Skeleton({ variant = 'rows', count = 3 }) {
  return <div className={'skeleton-stack skeleton-'+variant} role="status" aria-label="Loading content">
    {Array.from({length:count},(_,i)=><div className="skeleton-item" key={i}><i/><span><b/><small/></span></div>)}
  </div>
}

export function toast(message, type = 'success') {
  window.dispatchEvent(new CustomEvent('reviewx:toast',{detail:{message,type}}))
}

export function ToastViewport() {
  const [items,setItems]=React.useState([])
  useEffect(()=>{
    const add=event=>{
      const id=Date.now()+Math.random()
      setItems(current=>[...current.slice(-2),{id,...event.detail}])
      window.setTimeout(()=>setItems(current=>current.filter(item=>item.id!==id)),3600)
    }
    window.addEventListener('reviewx:toast',add)
    return()=>window.removeEventListener('reviewx:toast',add)
  },[])
  return <div className="toast-viewport" aria-live="polite" aria-atomic="false">{items.map(item=><div className={'toast toast-'+item.type} key={item.id}><span>{item.type==='error'?'!':'✓'}</span><p>{item.message}</p><button aria-label="Dismiss notification" onClick={()=>setItems(current=>current.filter(x=>x.id!==item.id))}>×</button></div>)}</div>
}

export function Dialog({ title, close, children }) {
  const ref = useRef(null)
  useEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} aria-labelledby="dialog-title" onCancel={close} onClick={e => { if (e.target === ref.current) close() }}>
    <div className="dialog-body"><div className="row-between"><h2 id="dialog-title">{title}</h2><button className="icon-button" aria-label="Close dialog" onClick={close}><X size={20}/></button></div>{children}</div>
  </dialog>
}
