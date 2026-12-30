import { useEffect, useRef, useState } from 'react'
import type { UsageValues } from './types'

export function usePersistentState<T>(key: string, initial: T, deserialize?: (raw: string) => T): [T, (value: T | ((previous: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = window.localStorage.getItem(key)
      if (raw !== null) return deserialize ? deserialize(raw) : JSON.parse(raw) as T
    } catch { /* use default */ }
    return initial
  })
  useEffect(() => {
    try { window.localStorage.setItem(key, JSON.stringify(value)) } catch { /* ignore */ }
  }, [key, value])
  return [value, setValue]
}

/** Returns an actively ticking duration. The server value is treated as the base; the delta is added while running. */
export function useLiveDuration(usage: UsageValues | null | undefined): number {
  const baseRef = useRef(usage?.activeMs || 0)
  const stampRef = useRef(Date.now())
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    baseRef.current = usage?.activeMs || 0
    stampRef.current = Date.now()
    setNow(Date.now())
  }, [usage?.activeMs])
  useEffect(() => {
    if (!usage?.running) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [usage?.running])
  return Math.max(0, baseRef.current + (usage?.running ? Math.max(0, now - stampRef.current) : 0))
}

/** Resizable splitter: returns a width and a mousedown handler. */
export function useDragWidth(initial: number, min: number, max: number, direction: 'left' | 'right' = 'left'): [number, (event: React.MouseEvent) => void] {
  const [width, setWidth] = useState(initial)
  const startRef = useRef({ x: 0, width })
  const onMouseDown = (event: React.MouseEvent) => {
    event.preventDefault()
    startRef.current = { x: event.clientX, width }
    const onMove = (move: MouseEvent) => {
      const delta = (move.clientX - startRef.current.x) * (direction === 'left' ? 1 : -1)
      setWidth(Math.min(max, Math.max(min, startRef.current.width + delta)))
    }
    const onUp = () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      document.body.classList.remove('resizing')
    }
    document.body.classList.add('resizing')
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }
  return [width, onMouseDown]
}

export function useNow(active: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(timer)
  }, [active, intervalMs])
  return now
}
