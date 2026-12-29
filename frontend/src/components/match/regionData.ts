import { useEffect, useState } from 'react'

interface Location {
  province: string
  city: string
  districts: string[]
}

/** Only request the current set of choices when the user opens the picker. */
export function useLocations(open: boolean) {
  const [places, setPlaces] = useState<Location[] | null>(null)
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    if (!open || places) return
    const op = new AbortController()
    let active = true
    const timer = window.setTimeout(() => op.abort(), 10000)
    setError(false)
    void fetch('/api/jobs/locations', { signal: op.signal })
      .then(async response => {
        const body = await response.json()
        if (!response.ok || !body.success || !Array.isArray(body.data)) throw new Error()
        if (active) setPlaces(body.data)
      })
      .catch(() => { if (active) setError(true) })
      .finally(() => window.clearTimeout(timer))
    return () => { active = false; window.clearTimeout(timer); op.abort() }
  }, [open, places, retry])

  return { places, error, refresh: () => setRetry(n => n + 1) }
}
