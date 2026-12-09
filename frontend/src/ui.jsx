import React, { useEffect, useRef } from 'react'
import { Aperture, LoaderCircle, X } from 'lucide-react'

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
    <Aperture size={31} strokeWidth={2.4} aria-hidden="true" /> <span>Review<span className="brand-x">X</span></span>
  </a>
}

export function Spinner() {
  return <LoaderCircle size={17} className="spin" aria-hidden="true" />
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
