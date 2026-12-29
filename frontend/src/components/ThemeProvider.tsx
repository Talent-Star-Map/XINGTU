import { createContext, useContext, useState, useLayoutEffect, ReactNode } from 'react'

type Theme = 'dark' | 'light'

const ThemeContext = createContext<{
  theme: Theme
  toggle: () => void
}>({ theme: 'dark', toggle: () => {} })

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(() => {
    return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
  })

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
    document.documentElement.style.colorScheme = theme
  }, [theme])

  useLayoutEffect(() => {
    const system = window.matchMedia('(prefers-color-scheme: dark)')
    const sync = () => {
      try {
        const saved = localStorage.getItem('xingtu_theme')
        setTheme(saved === 'light' || saved === 'dark' ? saved : system.matches ? 'dark' : 'light')
      } catch { /* A private browser can still switch for this visit. */ }
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'xingtu_theme' || event.key === null) sync()
    }
    sync()
    system.addEventListener('change', sync)
    window.addEventListener('storage', onStorage)
    return () => {
      system.removeEventListener('change', sync)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  function toggle() {
    const next = theme === 'dark' ? 'light' : 'dark'
    setTheme(next)
    try { localStorage.setItem('xingtu_theme', next) } catch { /* optional preference */ }
  }

  return (
    <ThemeContext.Provider value={{ theme, toggle }}>
      {children}
    </ThemeContext.Provider>
  )
}

export const useTheme = () => useContext(ThemeContext)
