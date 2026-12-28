import { useEffect, useState } from 'react'

type Menu = 'account' | 'navigation'

// Only one header menu can own focus. Closing never swallows the next pointer action.
export function useHeaderMenus() {
  const [menu, setMenu] = useState<Menu | null>(null)
  useEffect(() => {
    if (!menu) return
    const selector = '[data-header-menu="' + menu + '"]'
    const outside = (e: Event) => {
      if (e.target instanceof Element && !e.target.closest(selector)) setMenu(null)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      setMenu(null)
      document.querySelector<HTMLElement>('button' + selector)?.focus({ preventScroll: true })
    }
    const breakpoint = window.matchMedia('(min-width: 80rem)')
    const collapse = () => setMenu(null)
    breakpoint.addEventListener('change', collapse)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      breakpoint.removeEventListener('change', collapse)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [menu])
  return {
    mobileMenu: menu === 'navigation',
    profileOpen: menu === 'account',
    setMobileMenu: (open: boolean) => setMenu(open ? 'navigation' : null),
    setProfileOpen: (open: boolean) => setMenu(open ? 'account' : null),
  }
}
