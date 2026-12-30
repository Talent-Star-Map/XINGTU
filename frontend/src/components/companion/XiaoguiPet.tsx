import { isCompositionKey } from '../../lib/textInput'
import { lazy, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { useLocation } from 'react-router-dom'
import { Hand, Moon, Utensils, Footprints, Minimize2, X, RotateCcw, PanelTop, PictureInPicture2 } from 'lucide-react'
import { clampPetPosition, PET_DEFAULTS, PET_LABELS, PET_SIZES, PET_PANEL_SCALES, PET_STORAGE_KEY, petAsset, readPetPreferences, type PetAction, type PetPreferences, type Point } from '../../lib/companion'
import PetMotionSurface, { displayPetAction, type PetCommand, type PetMotionAvailability } from './PetMotionSurface'
import type { MotionSnapshot } from '../../lib/companionMotion'
import { useDesktopCompanion } from '../../lib/companionBridge'
import './xiaogui.css'
import PageBoundary from '../PageBoundary'

const CompanionChat = lazy(() => import('./CompanionChat'))

export function PetSprite({ action, animated = true }: { action: PetAction; animated?: boolean }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <span className="xiaogui-fallback" role="img" aria-label="小星">✦</span>
  if (animated) return <PetMotionSurface command={{ action: action === 'walk' ? 'walk-left' : action, sequence: 0 }} />
  return <span className={`xiaogui-sprite xiaogui-sprite--${action}`}>
    <img src={petAsset(action)} alt="" draggable={false} onError={() => setFailed(true)} />
  </span>
}

function PetPortrait() {
  return <span className="xiaogui-portrait"><img src={petAsset('idle')} alt="" draggable={false} /></span>
}

const ACTIONS = [
  { action: 'wave', label: '打招呼', icon: Hand, message: '嗨！今天也一起探索星图吧。' },
  { action: 'eat', label: '喂饭', icon: Utensils, message: '开饭啦！吃饱才有力气陪你。' },
  { action: 'sleep', label: '睡觉', icon: Moon, message: '我眯一会儿，点击「叫醒」就好。' },
  { action: 'walk', label: '散步', icon: Footprints, message: '活动一下，换个位置陪你。' },
] as const

function loadPreferences() {
  try {
    const raw = localStorage.getItem(PET_STORAGE_KEY)
    const preferences = readPetPreferences(raw)
    // Move the previous default corner once, while keeping manually chosen positions.
    if (raw && JSON.parse(raw)?.layoutVersion !== 2 && preferences.position?.x === 24) preferences.position = null
    return preferences
  } catch { return { ...PET_DEFAULTS } }
}

function petViewport() {
  const scale = (parseFloat(getComputedStyle(document.documentElement).zoom) || 1) * (parseFloat(getComputedStyle(document.body).zoom) || 1)
  const visual = window.visualViewport
  return { width: window.innerWidth / scale, height: Math.min(visual?.height ?? innerHeight, innerHeight) / scale,
    top: (visual?.offsetTop || 0) / scale, scale }
}

function clampToViewport(point: Point, size: number): Point {
  const view = petViewport()
  return clampPetPosition(point, view.width, view.height, size)
}

function defaultPosition(size: number): Point {
  const view = petViewport()
  return clampPetPosition({ x: view.width - size - 24, y: view.height - size - 26 }, view.width, view.height, size)
}

const smallScreen = '(max-width: 820px), (max-height: 440px)'

export default function XiaoguiPet({ workspace, guestDock }: { workspace?: string; guestDock?: boolean }) {
  const { pathname } = useLocation()
  const dockPage = guestDock ? pathname : workspace
  const inHeader = !!dockPage
  const focusedTask = /^jobseeker\/(ai-chat|resume-center|interview|messages)$/.test(workspace ?? '')
  const [small, setSmall] = useState(() => matchMedia(smallScreen).matches)
  // A deliberate float belongs only to this page. Never restore it over another task.
  const [floatingOn, setFloatingOn] = useState<string>()
  const docked = inHeader && (small || floatingOn !== dockPage)
  const desktopCompanion = useDesktopCompanion()
  const [preferences, setPreferences] = useState<PetPreferences>(loadPreferences)
  const [position, setPosition] = useState<Point>(() => clampToViewport(preferences.position || defaultPosition(PET_SIZES[preferences.size]), PET_SIZES[preferences.size]))
  const [action, setAction] = useState<PetAction>('idle')
  const [command, setCommand] = useState<PetCommand>({ action: 'idle', sequence: 0 })
  const [motion, setMotion] = useState<PetMotionAvailability>({ ready: false, error: null })
  const [retry, setRetry] = useState(0)
  const [queued, setQueued] = useState(false)
  const [panelHeight, setPanelHeight] = useState(490)
  const [open, setOpen] = useState(false)
  const [panelMode, setPanelMode] = useState<'chat' | 'actions'>('chat')
  const [dragging, setDragging] = useState(false)
  const [bubble, setBubble] = useState('')
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [pageVisible, setPageVisible] = useState(!document.hidden)
  const drag = useRef<{ pointer: number; x: number; y: number; origin: Point; last: Point } | null>(null)
  const bubbleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const root = useRef<HTMLDivElement>(null)
  const dock = useRef<HTMLButtonElement>(null)
  const moved = useRef(false)
  const focusTab = useRef(false)
  const focusTrigger = useRef(false)
  const size = PET_SIZES[preferences.size]
  const effectiveSize = docked ? 36 : preferences.collapsed ? 52 : size
  const [view, setView] = useState(petViewport)
  const panelBase = Math.max(1, Math.min(360, view.width - 24))
  const panelScale = docked || panelBase < 360 ? 1 : Math.max(1, Math.min(PET_PANEL_SCALES[preferences.size], (view.width - 24) / panelBase))
  // A desktop handshake must not close a live conversation or cancel a drag.
  const yieldToDesktop = desktopCompanion && !open && !dragging
  const enabled = (!!workspace || !small) && !focusedTask && !yieldToDesktop && !/^\/(print|share|resume-reader)(\/|$)/.test(pathname)
  const chatActive = enabled && open && (docked || !preferences.collapsed) && panelMode === 'chat'
  const [chatVisited, setChatVisited] = useState(false)
  useEffect(() => {
    if (chatActive) setChatVisited(true)
  }, [chatActive])
  const paused = reduced || preferences.paused === true
  const animated = !paused && pageVisible

  const speak = useCallback((message: string) => {
    clearTimeout(bubbleTimer.current)
    setBubble(message)
    bubbleTimer.current = setTimeout(() => setBubble(''), 4500)
  }, [])

  const perform = useCallback((next: PetAction, message: string) => {
    if (!motion.ready) return
    const direction = position.x + size / 2 > petViewport().width / 2 ? 'walk-left' : 'walk-right'
    setCommand(current => ({ action: next === 'walk' ? direction : next, sequence: current.sequence + 1 }))
    speak(message)
  }, [motion.ready, position.x, size, speak])

  const motionState = useCallback((state: MotionSnapshot) => {
    setAction(displayPetAction(state.action))
    setQueued(state.queued !== null)
  }, [])
  const travel = useCallback((delta: number) => {
    if (!docked && animated && !drag.current) setPosition(p => clampPetPosition({ x: p.x + delta, y: p.y }, view.width, view.height, size))
  }, [size, docked, animated, view])

  useEffect(() => () => { clearTimeout(bubbleTimer.current) }, [])

  useLayoutEffect(() => {
    if (floatingOn && (floatingOn !== dockPage || small || !enabled)) {
      setFloatingOn(undefined)
      setBubble('')
      if (floatingOn !== dockPage) setOpen(false)
    }
    if (focusTrigger.current && enabled) {
      focusTrigger.current = false
      const trigger = docked ? dock.current : root.current?.querySelector<HTMLButtonElement>('.xiaogui-character')
      trigger?.focus({ preventScroll: true })
    }
  }, [docked, floatingOn, dockPage, small, enabled])

  const placeOnPage = (floating: boolean) => {
    if (floating) {
      setPreferences(p => p.collapsed ? { ...p, collapsed: false } : p)
      setPosition(p => clampToViewport(p, size))
    }
    focusTrigger.current = true
    setOpen(false)
    setBubble('')
    setFloatingOn(floating ? dockPage : undefined)
  }

  useEffect(() => {
    if (!enabled || (preferences.collapsed && !docked)) {
      setOpen(false)
      setCommand(current => ({ action: 'idle', sequence: current.sequence + 1 }))
      setAction('idle')
      setQueued(false)
    }
  }, [enabled, preferences.collapsed, docked])

  useEffect(() => {
    if (dragging) return
    const timer = window.setTimeout(() => {
      try { localStorage.setItem(PET_STORAGE_KEY, JSON.stringify({ ...preferences, position, layoutVersion: 2 })) } catch { /* Optional */ }
    }, 180)
    return () => clearTimeout(timer)
  }, [preferences, position, dragging])

  useEffect(() => {
    const media = matchMedia(smallScreen)
    const resize = () => {
      const next = petViewport()
      setView(old => old.width === next.width && old.height === next.height && old.top === next.top &&
        old.scale === next.scale ? old : next)
      setSmall(media.matches)
      if (!media.matches) setPosition(p => clampPetPosition(p, next.width, next.height, effectiveSize))
    }
    resize()
    window.addEventListener('resize', resize)
    window.visualViewport?.addEventListener('resize', resize)
    window.visualViewport?.addEventListener('scroll', resize)
    const zoom = new MutationObserver(resize)
    zoom.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-auth-layout'] })
    return () => {
      window.removeEventListener('resize', resize)
      window.visualViewport?.removeEventListener('resize', resize)
      window.visualViewport?.removeEventListener('scroll', resize)
      zoom.disconnect()
    }
  }, [effectiveSize])

  useEffect(() => {
    const visibility = () => setPageVisible(!document.hidden)
    document.addEventListener('visibilitychange', visibility)
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const motion = () => setReduced(media.matches)
    media.addEventListener('change', motion)
    return () => { document.removeEventListener('visibilitychange', visibility); media.removeEventListener('change', motion) }
  }, [])

  const closePanel = useCallback(() => {
    setOpen(false)
    const trigger = docked ? dock.current : root.current?.querySelector<HTMLButtonElement>('.xiaogui-character')
    if (desktopCompanion) {
      // The companion trigger itself will disappear after handoff.
      const next = dock.current?.parentElement?.nextElementSibling
      const target = next instanceof HTMLButtonElement ? next : next?.querySelector('button')
      target?.focus({ preventScroll: true })
    } else trigger?.focus({ preventScroll: true })
  }, [docked, desktopCompanion])

  useEffect(() => {
    if (!open) return
    const outside = (event: Event) => {
      const target = event.target as Node
      if (!root.current?.contains(target) && !dock.current?.contains(target)) setOpen(false)
    }
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !isCompositionKey(event)) closePanel()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open, closePanel])

  useLayoutEffect(() => {
    if (!open) return
    const panel = root.current?.querySelector<HTMLElement>('#xiaogui-panel-content')
    if (!panel) return
    if (focusTab.current) {
      panel.querySelector<HTMLButtonElement>('[role=tab][aria-selected=true]')?.focus({ preventScroll: true })
      focusTab.current = false
    }
    const measure = () => setPanelHeight(panel.getBoundingClientRect().height / petViewport().scale)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(panel)
    return () => observer.disconnect()
  }, [open, panelMode, panelScale, docked, view.height])

  useEffect(() => {
    if (docked || !motion.ready || !preferences.wander || preferences.collapsed || !animated || dragging || open || action !== 'idle' || queued || !enabled) return
    const timer = setTimeout(() => {
      perform('walk', '我去旁边走两步。')
    }, 26000)
    return () => clearTimeout(timer)
  }, [docked, motion.ready, preferences.wander, preferences.collapsed, animated, dragging, open, action, queued, enabled, perform])

  useLayoutEffect(() => {
    if (docked || !enabled) {
      drag.current = null
      setDragging(false)
    }
    if ((!dragging || docked || !enabled) && root.current) root.current.style.translate = ''
  }, [dragging, docked, enabled, position])

  const pointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !event.isPrimary || drag.current) return
    moved.current = false
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, origin: position, last: position }
  }
  const pointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const start = drag.current
    if (!start || start.pointer !== event.pointerId || !root.current) return
    if (!moved.current) {
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 5) return
      moved.current = true
      setDragging(true)
      setOpen(false)
      setBubble('')
    }
    const dx = (event.clientX - start.x) / view.scale, dy = (event.clientY - start.y) / view.scale
    const next = clampPetPosition({ x: start.origin.x + dx, y: start.origin.y + dy }, view.width, view.height, effectiveSize)
    start.last = next
    // During capture the panel is closed. Only composite the moving pet;
    // commit its fixed position once, after the pointer is released.
    root.current.style.translate = `${next.x - position.x}px ${next.y - position.y}px`
  }
  const pointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    const start = drag.current
    if (start?.pointer !== event.pointerId) return
    drag.current = null
    if (moved.current) {
      setPosition(start.last)
      setDragging(false)
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }
  const toggle = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (event.detail > 0 && moved.current) { moved.current = false; return }
    if (preferences.collapsed) { setPreferences(p => ({ ...p, collapsed: false })); speak('小星回来啦！'); return }
    if (open) return closePanel()
    focusTab.current = event.detail === 0
    setOpen(true)
  }
  const switchTab = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const chat = event.key === 'Home' || (event.key !== 'End' && panelMode === 'actions')
    setPanelMode(chat ? 'chat' : 'actions')
    const id = chat ? '#xiaogui-chat-tab' : '#xiaogui-actions-tab'
    event.currentTarget.querySelector<HTMLButtonElement>(id)?.focus({ preventScroll: true })
  }
  const keyboardMove = (event: KeyboardEvent<HTMLButtonElement>) => {
    const offsets: Record<string, Point> = { ArrowLeft: { x: -20, y: 0 }, ArrowRight: { x: 20, y: 0 }, ArrowUp: { x: 0, y: -20 }, ArrowDown: { x: 0, y: 20 } }
    const delta = offsets[event.key]
    if (!delta) return
    event.preventDefault()
    setPosition(p => clampToViewport({ x: p.x + delta.x, y: p.y + delta.y }, effectiveSize))
  }
  const doAction = (next: PetAction, message: string) => {
    perform(next, message)
    if (!docked) setOpen(false)
  }

  if (!enabled && !chatVisited) return null
  const panelWidth = panelBase * panelScale
  const panelLeft = Math.max(12, Math.min(position.x + effectiveSize / 2 - panelWidth / 2, view.width - panelWidth - 12)) - position.x
  const actualPanelHeight = Math.min(panelHeight, view.height - 24)
  const fitTop = (top: number) => Math.max(12, Math.min(top, view.height - actualPanelHeight - 12))
  let panelX = position.x + panelLeft, panelTop = fitTop(position.y - actualPanelHeight - 12)
  if (position.x - panelWidth - 12 >= 12) {
    panelX = position.x - panelWidth - 12
    panelTop = fitTop(position.y + effectiveSize - actualPanelHeight)
  } else if (position.x + effectiveSize + panelWidth + 24 <= view.width) {
    panelX = position.x + effectiveSize + 12
    panelTop = fitTop(position.y + effectiveSize - actualPanelHeight)
  } else if (position.y < actualPanelHeight + 24) panelTop = fitTop(position.y + effectiveSize + 12)
  if (docked) {
    panelX = Math.max(12, view.width - panelWidth - 12)
    panelTop = fitTop(74)
  }
  const pet = <div ref={root} hidden={!enabled} className={`xiaogui-pet${docked ? ' is-panel-host' : ''}${dragging ? ' is-dragging' : ''}${animated ? '' : ' is-paused'}`} style={docked ? undefined : { left: position.x, top: position.y, width: effectiveSize, height: effectiveSize, '--pet-size': `${size}px` } as CSSProperties}>
    <div className="xiaogui-live" role="status" aria-live="polite">{bubble}</div>
    {!docked && bubble && !open && !preferences.collapsed && <div className={`xiaogui-bubble ${position.y < 100 ? 'below' : ''}`} aria-hidden="true" style={{ left: panelLeft, width: panelWidth }}>{bubble}</div>}
    <section id="xiaogui-panel-content" hidden={!open || (!docked && preferences.collapsed)} data-short={view.height < 480 || undefined} className={`xiaogui-panel${panelMode === 'chat' ? ' xiaogui-panel--chat' : ''}`} aria-label="小星互动面板" style={{ position: 'fixed', left: panelX, top: panelTop + view.top, width: panelBase, maxHeight: (view.height - 24) / panelScale, transform: `scale(${panelScale})`, transformOrigin: 'top left' }}>
      <header><span className="xiaogui-avatar"><PetPortrait /></span><div><strong>小星</strong><span>{queued ? '等这个动作做完就来' : PET_LABELS[action]} · 你的星图伙伴</span></div><button aria-label="关闭互动面板" onClick={closePanel}><X size={16} /></button></header>
      <div className="xiaogui-tabs" role="tablist" aria-label="小星功能" onKeyDown={switchTab}>
        <button id="xiaogui-chat-tab" role="tab" tabIndex={panelMode === 'chat' ? 0 : -1} aria-selected={panelMode === 'chat'} aria-controls="xiaogui-chat-content" onClick={() => setPanelMode('chat')}>和小星聊天</button>
        <button id="xiaogui-actions-tab" role="tab" tabIndex={panelMode === 'actions' ? 0 : -1} aria-selected={panelMode === 'actions'} aria-controls="xiaogui-actions-content" onClick={() => setPanelMode('actions')}>日常互动</button>
      </div>
      <div id="xiaogui-chat-content" role="tabpanel" aria-labelledby="xiaogui-chat-tab" hidden={panelMode !== 'chat'}>
        {(chatActive || chatVisited) && <PageBoundary workspace><CompanionChat active={chatActive} signedIn={!!workspace} /></PageBoundary>}
      </div>
      <div id="xiaogui-actions-content" role="tabpanel" aria-labelledby="xiaogui-actions-tab" hidden={panelMode !== 'actions'}>
      {docked && enabled && open && panelMode === 'actions' && <div className="xiaogui-sample"><PetMotionSurface key={retry} command={command} paused={!animated} onState={motionState} onTravel={travel} onAvailability={setMotion} /></div>}
      <div className="xiaogui-actions">
        {ACTIONS.map(item => <button key={item.action} disabled={paused || !motion.ready} onClick={() => doAction(item.action, item.message)} aria-pressed={action === item.action}><item.icon size={19} /><span>{item.label}</span></button>)}
      </div>
      {motion.error && <><p role="status">{motion.error}</p><button className="xiaogui-wake" onClick={() => setRetry(value => value + 1)}>重新加载动作</button></>}
      {action === 'sleep' && <button className="xiaogui-wake" disabled={paused || !motion.ready} onClick={() => doAction('idle', '睡醒啦！继续陪你。')}>叫醒小星</button>}
      {!docked && <><div className="xiaogui-size"><span>显示大小</span><div>{(['small', 'medium', 'large'] as const).map((key, i) => <button key={key} aria-pressed={preferences.size === key} onClick={() => setPreferences(p => ({ ...p, size: key }))}>{['小', '中', '大'][i]}</button>)}</div></div>
      <label className="xiaogui-setting"><span>偶尔自己散步</span><input type="checkbox" disabled={paused} checked={preferences.wander} onChange={event => setPreferences(p => ({ ...p, wander: event.target.checked }))} /></label>
      </>}
      <label className="xiaogui-setting"><span>{reduced ? '跟随系统 · 已暂停动画' : '安静模式 · 暂停动画'}</span><input type="checkbox" disabled={reduced} checked={paused} onChange={event => {
        const value = event.currentTarget.checked
        setPreferences(p => ({ ...p, paused: value }))
      }} /></label>
      {inHeader && !small && <button type="button" className="xiaogui-wake" onClick={() => placeOnPage(docked)}>
        {docked ? <><PictureInPicture2 size={16} />仅在本页悬浮</> : <><PanelTop size={16} />收回导航栏</>}
      </button>}
      {!docked && <><footer><button onClick={() => { setPosition(defaultPosition(size)); setOpen(false) }}><RotateCcw size={14} />回到角落</button><button onClick={() => { setPreferences(p => ({ ...p, collapsed: true })); setOpen(false); setBubble('') }}><Minimize2 size={14} />收起</button></footer>
      <p>拖动换位置，也可聚焦后按方向键移动</p></>}
      </div>
    </section>
    {!docked && enabled && <button className={`xiaogui-character${preferences.collapsed ? ' is-collapsed' : ''}`} aria-label={preferences.collapsed ? '展开小星桌宠' : `小星：${PET_LABELS[action]}，点击互动，拖动可移动`} aria-expanded={open} aria-controls={open ? 'xiaogui-panel-content' : undefined} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp} onLostPointerCapture={pointerUp} onClick={toggle} onKeyDown={keyboardMove}>
      {preferences.collapsed ? <><PetPortrait /><span>小星</span></> : <PetMotionSurface key={retry} command={command} paused={!animated || dragging} onState={motionState} onTravel={travel} onAvailability={setMotion} />}
    </button>}
  </div>
  return <>
    {inHeader && enabled && <div className="xiaogui-pet is-docked">
      <button ref={dock} className="xiaogui-dock" aria-controls={docked && open ? 'xiaogui-panel-content' : undefined}
        aria-label={docked ? '小星互动' : '收回小星到导航栏'} title={docked ? '小星互动' : '收回小星到导航栏'}
        aria-expanded={docked ? open : undefined} onClick={event => {
          if (!docked) return placeOnPage(false)
          if (open) return closePanel()
          focusTab.current = event.detail === 0
          setOpen(true)
        }}>{docked ? <PetPortrait /> : <PanelTop size={18} aria-hidden="true" />}</button>
    </div>}
    {createPortal(pet, document.body)}
  </>
}
