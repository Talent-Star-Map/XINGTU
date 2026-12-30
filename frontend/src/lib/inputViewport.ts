// A soft keyboard or window resize can leave the caret behind a dialog footer.
// Follow only a visible field, never one the user has scrolled away from.
export function keepInputInView() {
  if (typeof IntersectionObserver === 'undefined') return
  let field: HTMLInputElement | HTMLTextAreaElement | null = null
  let visible = false
  let frame = 0
  const viewport = window.visualViewport
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.target !== field) continue
      if (!field.isConnected) return blur()
      visible = entry.isIntersecting
    }
  })
  const blur = () => {
    observer.disconnect()
    cancelAnimationFrame(frame)
    frame = 0
    field = null
  }
  const focus = () => {
    blur()
    const node = document.activeElement
    if (!(node instanceof HTMLTextAreaElement ||
      (node instanceof HTMLInputElement && /^(text|search|email|password|tel|url|number)$/.test(node.type)))) return
    field = node
    visible = true
    observer.observe(node)
  }
  const resize = () => {
    if (frame || !field || !visible || document.hidden || (viewport && viewport.scale !== 1)) return
    frame = requestAnimationFrame(() => {
      frame = 0
      if (field && field === document.activeElement && (!viewport || viewport.scale === 1)) {
        field.scrollIntoView({block:'nearest', inline:'nearest', behavior:'instant'})
      }
    })
  }
  document.addEventListener('focusin', focus)
  document.addEventListener('focusout', blur)
  window.addEventListener('resize', resize)
  viewport?.addEventListener('resize', resize)
  focus()
  return () => {
    blur()
    document.removeEventListener('focusin', focus)
    document.removeEventListener('focusout', blur)
    window.removeEventListener('resize', resize)
    viewport?.removeEventListener('resize', resize)
  }
}
