import { PetMotionMachine, clipTravel, type MotionAction, type MotionPack, type MotionSnapshot } from '../frontend/src/lib/companionMotion'
import { PetVideoDeck } from '../frontend/src/lib/companionVideo'

type DesktopConfig = { assetBase: string; manifest: string; review: boolean; diagnostics: boolean; reviewPlaybackRate: number; size: string; bounds: { x: number; width: number }; workArea: { x: number; width: number } }
declare global {
  interface Window {
    xiaoxingDesktop: {
      config(): Promise<DesktopConfig>
      moveBy(dx: number, dy: number): void
      drag(phase: 'start' | 'move' | 'end', cursor?: { x: number; y: number }): void
      passthrough(ignore: boolean): void
      corner(): void
      size(value: string): void
      hide(): void
      quit(): void
      openStarMap(): Promise<boolean>
    }
  }
}
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const api = window.xiaoxingDesktop
const panel = $('panel'), character = $<HTMLButtonElement>('character'), portrait = $<HTMLImageElement>('portrait'), message = $('message')
const pause = $<HTMLInputElement>('pause'), wander = $<HTMLInputElement>('wander')
let machine: PetMotionMachine | null = null, deck: PetVideoDeck | null = null
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
let userPaused = false
let open = false, dragging = false, wanderTimer: ReturnType<typeof setTimeout> | undefined
let pointer: { id: number; x: number; y: number; moved: boolean } | null = null
let travelToken = 0, lastTravel = 0, dirty = true, hitFrame = 0
let hover: { x: number; y: number } | undefined
let fit: Animation | undefined
let dragFrame = 0
let cursor: { x: number; y: number } | undefined
let ignored: boolean | undefined
let config: DesktopConfig
let diagnosticTimer: ReturnType<typeof setInterval> | undefined
let diagnosticClip: { id: string; token: number; loadAt: number; readyAt: number; movementPixels: number; lastFrameAt: number; lastMediaTime: number; frameCallbacks: number; maxFrameGapMs: number; maxMediaJump: number; longTasks: number; maxLongTaskMs: number; hiddenAtStart: boolean; focusAtStart: boolean } | null = null
let diagnosticLongTaskObserver: PerformanceObserver | undefined
const diagnosticHistory: { id: string; token: number; duration: number; rate: number; loadMs: number; elapsedMs: number; totalFrames: number; droppedFrames: number; movementPixels: number }[] = []
const canvas = document.createElement('canvas'); canvas.width = canvas.height = 128
const context = canvas.getContext('2d', { willReadFrequently: true })!
const labels: Record<MotionAction, string> = { idle: '陪着你', wave: '嗨，今天也一起加油。', eat: '开饭啦。', sleep: '我眯一会儿，点「叫醒」就好。', 'walk-left': '我去旁边走两步。', 'walk-right': '我去旁边走两步。' }
try {
  const prefs = JSON.parse(localStorage.getItem('xiaoxing-desktop') || 'null')
  userPaused = prefs?.paused === true
  wander.checked = prefs?.wander === true
} catch { /* Optional preferences. */ }

function save() { try { localStorage.setItem('xiaoxing-desktop', JSON.stringify({ paused: userPaused, wander: wander.checked })) } catch {} }
function pausePlayback() {
  const paused = pause.checked || dragging || document.hidden
  machine?.setPaused(paused)
  if (!paused && machine?.snapshot().phase === 'stopped') machine.start()
}
function syncMotion() {
  pause.checked = userPaused || reduced.matches
  if (pause.checked) fit?.cancel()
  pause.disabled = reduced.matches
  $('pause-caption').textContent = reduced.matches ? '跟随系统 · 已暂停动画' : '安静模式 · 暂停动画'
  wander.disabled = pause.checked
  document.querySelectorAll<HTMLButtonElement>('[data-action], #wake').forEach(button => {
    button.disabled = pause.checked || !machine
  })
  pausePlayback()
  scheduleWander()
}
function scheduleWander() {
  clearTimeout(wanderTimer)
  const state = machine?.snapshot()
  if (wander.checked && !open && !dragging && state?.action === 'idle' && state.phase === 'playing' && !state.paused) wanderTimer = setTimeout(() => void walk(), 26000)
}
function togglePanel(next = !open) {
  const restoreFocus = panel.contains(document.activeElement) || document.activeElement === document.body
  if (open === next) return
  const resize = !dragging && !pause.checked && innerHeight < innerWidth + 400
  const height = resize ? character.getBoundingClientRect().height : 0
  fit?.cancel()
  open = next; panel.hidden = !open; character.setAttribute('aria-expanded', String(open))
  if (height && character.offsetHeight && Math.abs(height - character.offsetHeight) > 1) {
    fit = character.animate([{transform: `scale(${height / character.offsetHeight})`}, {transform: 'none'}],
      {duration: 140, easing: 'cubic-bezier(.2,0,0,1)'})
  }
  if (open) { setIgnore(false); $('close').focus({ preventScroll: true }) }
  else {
    if (restoreFocus) character.focus({ preventScroll: true })
    if (!dragging && hover) setIgnore(!hitCharacter(hover.x, hover.y))
  }
  scheduleWander()
}
async function walk() {
  const state = await api.config()
  if (pause.checked || dragging || document.hidden) return
  const left = state.bounds.x + state.bounds.width / 2 > state.workArea.x + state.workArea.width / 2
  machine?.request(left ? 'walk-left' : 'walk-right')
  togglePanel(false)
}
function showState(state: MotionSnapshot) {
  message.textContent = state.error ? '动作播放失败，可以重新载入。' : state.paused && pause.checked ? '已暂停动画' : (state.queued ? '等这个动作做完就来。' : labels[state.action])
  $('wake').hidden = state.action !== 'sleep'
  $('retry').hidden = state.phase !== 'error'
  document.body.dataset.phase = state.phase
  document.body.dataset.clip = state.clip || ''
  scheduleWander()
}
function setIgnore(ignore: boolean) {
  const next = open ? false : ignore
  if (ignored === next) return
  api.passthrough(next)
  ignored = next
}
// The tray restores native mouse handling even when the pointer has not moved.
window.addEventListener('focus', () => { ignored = undefined })
function hitCharacter(x: number, y: number): boolean {
  const rect = character.getBoundingClientRect()
  if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return false
  const media = deck?.currentVideo() || portrait
  const width = media instanceof HTMLVideoElement ? media.videoWidth : media.naturalWidth
  const height = media instanceof HTMLVideoElement ? media.videoHeight : media.naturalHeight
  if (!width || !height) return true
  if (dirty) {
    const scale = Math.min(128 / width, 128 / height)
    context.clearRect(0, 0, 128, 128)
    context.drawImage(media, (128 - width * scale) / 2, (128 - height * scale) / 2, width * scale, height * scale)
    dirty = false
  }
  try { return context.getImageData(Math.min(127, Math.floor((x - rect.left) / rect.width * 128)), Math.min(127, Math.floor((y - rect.top) / rect.height * 128)), 1, 1).data[3] > 12 }
  catch { return true }
}
document.addEventListener('pointermove', event => {
  if (dragging) return
  hover = { x: event.clientX, y: event.clientY }
  if (hitFrame) return
  hitFrame = requestAnimationFrame(() => {
    hitFrame = 0
    if (!dragging && !open && hover) setIgnore(!hitCharacter(hover.x, hover.y))
  })
})
document.addEventListener('pointerleave', () => {
  hover = undefined
  if (!dragging) setIgnore(true)
})
character.addEventListener('pointerdown', event => {
  if (event.button !== 0 || pointer) return
  fit?.cancel()
  character.setPointerCapture(event.pointerId)
  pointer = { id: event.pointerId, x: event.screenX, y: event.screenY, moved: false }
  dragging = true; setIgnore(false); api.drag('start', { x: event.screenX, y: event.screenY }); pausePlayback(); clearTimeout(wanderTimer)
})
function sendCursor() {
  dragFrame = 0
  if (cursor) api.drag('move', cursor)
  cursor = undefined
}
character.addEventListener('pointermove', event => {
  if (!pointer || event.pointerId !== pointer.id) return
  if (Math.hypot(event.screenX - pointer.x, event.screenY - pointer.y) > 5) pointer.moved = true
  if (!pointer.moved) return
  if (open) togglePanel(false)
  cursor = { x: event.screenX, y: event.screenY }
  if (!dragFrame) dragFrame = requestAnimationFrame(sendCursor)
})
function endDrag(release?: PointerEvent) {
  if (!pointer) return
  const moved = pointer.moved
  cancelAnimationFrame(dragFrame)
  if (release && moved) cursor = { x: release.screenX, y: release.screenY }
  sendCursor()
  pointer = null; dragging = false
  api.drag('end')
  pausePlayback()
  if (release && !moved) togglePanel()
  scheduleWander()
}
character.addEventListener('pointerup', event => {
  if (pointer?.id !== event.pointerId) return
  endDrag(event)
  if (character.hasPointerCapture(event.pointerId)) character.releasePointerCapture(event.pointerId)
})
const cancelDrag = (event: PointerEvent) => { if (pointer?.id === event.pointerId) endDrag() }
character.addEventListener('pointercancel', cancelDrag)
character.addEventListener('lostpointercapture', cancelDrag)
window.addEventListener('blur', () => endDrag())
character.addEventListener('click', event => { if (event.detail === 0) togglePanel() })
character.addEventListener('keydown', event => {
  const moves: Record<string, [number, number]> = { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] }
  if (moves[event.key]) { event.preventDefault(); api.moveBy(...moves[event.key]) }
})
document.addEventListener('keydown', event => { if (event.key === 'Escape') togglePanel(false) })
document.querySelectorAll<HTMLButtonElement>('[data-action]').forEach(button => button.onclick = () => {
  if (button.dataset.action === 'walk') void walk()
  else { machine?.request(button.dataset.action as MotionAction); togglePanel(false) }
})
$('wake').onclick = () => { machine?.request('idle'); togglePanel(false) }
$('retry').onclick = () => {
  if (open && document.activeElement === $('retry')) $('close').focus({preventScroll: true})
  if (machine && !pause.checked) machine.restart()
  else if (machine) message.textContent = '恢复动画后可以重新载入。'
  else void boot()
}
$('close').onclick = () => togglePanel(false)
$('corner').onclick = () => { api.corner(); togglePanel(false) }
$('hide').onclick = () => { togglePanel(false); api.hide() }
$('quit').onclick = () => api.quit()
$('open-site').onclick = () => { void api.openStarMap().then(opened => { if (opened) togglePanel(false); else message.textContent = '请先打开星图页面。' }) }
pause.onchange = () => { userPaused = pause.checked; syncMotion(); save() }
reduced.addEventListener('change', syncMotion)
syncMotion()
wander.onchange = () => { save(); scheduleWander() }
document.addEventListener('visibilitychange', () => { pausePlayback(); scheduleWander() })
document.querySelectorAll<HTMLButtonElement>('[data-size]').forEach(button => button.onclick = () => {
  api.size(button.dataset.size!)
  document.querySelectorAll<HTMLButtonElement>('[data-size]').forEach(item => item.setAttribute('aria-pressed', String(item === button)))
  dirty = true
})

async function start() {
  document.querySelectorAll<HTMLButtonElement>('[data-action]').forEach(button => button.disabled = true)
  config = await api.config()
  if (config.diagnostics && !diagnosticTimer) {
    if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
      diagnosticLongTaskObserver = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          if (diagnosticClip && entry.startTime >= diagnosticClip.loadAt) {
            diagnosticClip.longTasks++
            diagnosticClip.maxLongTaskMs = Math.max(diagnosticClip.maxLongTaskMs, entry.duration)
          }
        }
      })
      diagnosticLongTaskObserver.observe({ type: 'longtask' })
    }
    const diagnostic = document.createElement('output')
    diagnostic.setAttribute('aria-label', '绘制诊断')
    Object.assign(diagnostic.style, { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clipPath: 'inset(50%)' })
    document.body.append(diagnostic)
    diagnosticTimer = setInterval(() => {
      const current = deck?.currentVideo()
      diagnostic.textContent = JSON.stringify({ viewport: [innerWidth, innerHeight], character: [character.clientWidth, character.clientHeight], video: current ? [current.clientWidth, current.clientHeight, current.videoWidth, current.videoHeight, current.currentTime, current.readyState] : null, videoRate: current?.playbackRate ?? null, videoDuration: current?.duration ?? null, videoQuality: current ? { totalFrames: current.getVideoPlaybackQuality().totalVideoFrames, droppedFrames: current.getVideoPlaybackQuality().droppedVideoFrames } : null, lastCompletedClips: diagnosticHistory, panelWidth: panel.clientWidth, phase: document.body.dataset.phase, motion: machine?.snapshot(), focus: document.activeElement?.id || document.activeElement?.textContent?.trim().slice(0, 20) })
    }, 250)
  }
  document.querySelector<HTMLButtonElement>(`[data-size="${config.size}"]`)?.setAttribute('aria-pressed', 'true')
  $('badge').hidden = !config.review
  const response = await fetch(config.manifest)
  if (!response.ok) throw new Error('连续动作素材尚未就绪。')
  const pack: { id: string; name: string; approved: boolean; motion: MotionPack } = await response.json()
  if (!config.review && (pack.id !== 'xiaoxing' || pack.approved !== true)) throw new Error('小星动作还在验收中。')
  if (config.review) $('badge').textContent = `${pack.name} · 素材验证`
  machine = new PetMotionMachine(pack.motion, event => {
    if (event.type === 'play') {
      travelToken = event.token; lastTravel = 0
      if (config.diagnostics) diagnosticClip = { id: event.id, token: event.token, loadAt: performance.now(), readyAt: 0, movementPixels: 0, lastFrameAt: 0, lastMediaTime: 0, frameCallbacks: 0, maxFrameGapMs: 0, maxMediaJump: 0, longTasks: 0, maxLongTaskMs: 0, hiddenAtStart: document.hidden, focusAtStart: document.hasFocus() }
      void deck!.play(event.clip, event.token)
    }
    else if (event.type === 'finish-loop') deck!.finishLoop(event.token)
    else if (event.type === 'pause') { if (diagnosticClip) diagnosticClip.lastFrameAt = 0; deck!.setPaused(event.paused) }
    else if (event.type === 'state') showState(event.state)
    else if (event.type === 'dispose') deck!.dispose()
  })
  deck = new PetVideoDeck($('video'), config.assetBase, {
    ready: token => {
      if (diagnosticClip?.token === token && !diagnosticClip.readyAt) diagnosticClip.readyAt = performance.now()
      portrait.hidden = true; machine!.ready(token); dirty = true
    },
    ended: token => {
      const v = deck!.currentVideo(), info = diagnosticClip
      if (v && info?.token === token && info.id !== 'idle' && info.id !== 'idle-blink') {
        const quality = v.getVideoPlaybackQuality()
        const record = { id: info.id, token, duration: v.duration, rate: v.playbackRate, loadMs: info.readyAt - info.loadAt, elapsedMs: performance.now() - info.readyAt, totalFrames: quality.totalVideoFrames, droppedFrames: quality.droppedVideoFrames, movementPixels: info.movementPixels, frameCallbacks: info.frameCallbacks, maxFrameGapMs: info.maxFrameGapMs, maxMediaJump: info.maxMediaJump, longTasks: info.longTasks, maxLongTaskMs: info.maxLongTaskMs, hiddenAtStart: info.hiddenAtStart, hiddenAtEnd: document.hidden, focusAtStart: info.focusAtStart, focusAtEnd: document.hasFocus() }
        diagnosticHistory.push(record)
        if (diagnosticHistory.length > 12) diagnosticHistory.shift()
        console.info('PET_PLAYBACK_TRACE ' + JSON.stringify({ at: new Date().toISOString(), ...record }))
      }
      machine!.ended(token)
    },
    failed: (token, error) => machine!.failed(token, error),
    frame: (token, clip, mediaTime) => {
      dirty = true
      const info = diagnosticClip
      if (info?.token === token && info.readyAt && !machine!.snapshot().paused) {
        const now = performance.now()
        if (info.lastFrameAt) {
          info.maxFrameGapMs = Math.max(info.maxFrameGapMs, now - info.lastFrameAt)
          info.maxMediaJump = Math.max(info.maxMediaJump, mediaTime - info.lastMediaTime)
        }
        info.lastFrameAt = now; info.lastMediaTime = mediaTime; info.frameCallbacks++
      }
      if (token !== travelToken || dragging || document.hidden || pause.checked) return
      const next = clipTravel(clip, mediaTime, 1)
      const delta = (next - lastTravel) * character.clientHeight
      lastTravel = next
      if (diagnosticClip?.token === token) diagnosticClip.movementPixels += delta
      if (delta) api.moveBy(delta, 0)
    },
  }, config.review ? config.reviewPlaybackRate : 1, 'buffered', pack.motion.clips[pack.motion.actions.idle[0]].src)
  syncMotion()
}

async function boot() {
  $('retry').hidden = true
  message.textContent = '正在准备动作…'
  try {
    await start()
  } catch {
    message.textContent = '暂时无法加载动作，仍可打开星图。'
    document.body.dataset.phase = 'unavailable'
    $('retry').hidden = false
  }
}
void boot()
window.addEventListener('beforeunload', () => { cancelAnimationFrame(hitFrame); cancelAnimationFrame(dragFrame); reduced.removeEventListener('change', syncMotion); clearTimeout(wanderTimer); clearInterval(diagnosticTimer); diagnosticLongTaskObserver?.disconnect(); machine?.dispose(); deck?.dispose() })
