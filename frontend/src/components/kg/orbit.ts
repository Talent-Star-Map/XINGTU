import { Matrix4, PerspectiveCamera } from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'

interface Scene {
  resize: (width:number, height:number) => void
  draw: (matrix:Matrix4, camera:PerspectiveCamera, zoom:number) => void
  pick: (x:number, y:number, touch:boolean) => number
  select: (index:number) => void
  playing: (on:boolean) => void
  hover?: (index:number) => void
  reset?: () => void
}

export type Orbit = ReturnType<typeof mountOrbit>
const depth = 3.8
export const halfHeightAt = (z:number) => (depth-z) * Math.tan(21*Math.PI/180)

/** One camera, pointer owner and frame scheduler per mounted view. Both graphs
 * keep perspective coordinates. Text and hit targets stay in CSS pixels. */
export function mountOrbit(el:HTMLCanvasElement, ctx:CanvasRenderingContext2D, scene:Scene) {
  const camera = new PerspectiveCamera(42,1,.05,50)
  camera.position.set(0,0,depth)
  const controls = new OrbitControls(camera,el)
  controls.enablePan = false
  controls.enableDamping = false
  controls.minDistance = 1.6
  controls.maxDistance = 7
  controls.autoRotateSpeed = .46
  controls.saveState()
  const media = matchMedia('(prefers-reduced-motion: reduce)')
  const matrix = new Matrix4()
  let width=0, height=0, scale=0
  let frame=0, live=true, visible=true, previous=0, drawing=false
  const contacts = new Set<number>()
  let press: {x:number; y:number; id:number; index:number} | null=null

  function refresh() {
    if (!drawing && live && visible && !document.hidden && !frame) frame=requestAnimationFrame(draw)
  }
  function draw(time:number) {
    frame=0
    if (!live || !visible || document.hidden || !width || !height) return
    drawing=true
    controls.update(previous ? Math.min(Math.max(time-previous,0)/1000,.04) : 0)
    previous=time
    camera.updateMatrixWorld()
    matrix.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
    ctx.clearRect(0,0,width,height)
    scene.draw(matrix,camera,depth/camera.position.length())
    drawing=false
    if (controls.autoRotate) refresh()
  }
  function resize() {
    const dpr=Math.min(devicePixelRatio || 1,2)
    if (width===el.clientWidth && height===el.clientHeight && scale===dpr) return
    width=el.clientWidth
    height=el.clientHeight
    scale=dpr
    if (!width || !height) return
    el.width=Math.round(width*dpr)
    el.height=Math.round(height*dpr)
    ctx.setTransform(dpr,0,0,dpr,0,0)
    scene.resize(width,height)
    // Setting the backing size clears the entire canvas. Repaint before the next presentation.
    cancelAnimationFrame(frame)
    draw(performance.now())
  }
  function rotate(on:boolean) {
    controls.autoRotate=on
    scene.playing(on)
    previous=0
    if (on) leave()
    refresh()
  }
  function stop() { if (controls.autoRotate) rotate(false) }
  function pick(e:PointerEvent) {
    const rect=el.getBoundingClientRect()
    return scene.pick(e.clientX-rect.left,e.clientY-rect.top,e.pointerType==='touch')
  }
  function down(e:PointerEvent) {
    contacts.add(e.pointerId)
    stop()
    press=contacts.size===1 && e.button===0 ? {x:e.clientX,y:e.clientY,id:e.pointerId,index:pick(e)} : null
    leave()
  }
  function move(e:PointerEvent) {
    if (press && Math.hypot(press.x-e.clientX,press.y-e.clientY)>6) press=null
    if (scene.hover && !contacts.size && e.pointerType!=='touch' && !controls.autoRotate) scene.hover(pick(e))
  }
  function release(e:PointerEvent) {
    contacts.delete(e.pointerId)
    if (press && press.id===e.pointerId && e.type==='pointerup' && press.index>=0 &&
        Math.hypot(press.x-e.clientX,press.y-e.clientY)<=6) scene.select(press.index)
    press=null
  }
  function leave() { scene.hover?.(-1) }
  function visibility() {
    previous=0
    if (document.hidden || !visible) {
      cancelAnimationFrame(frame)
      frame=0
      press=null
      contacts.clear()
    } else refresh()
  }
  const observer=new ResizeObserver(resize)
  const monitor=new IntersectionObserver(([entry]) => { visible=entry.isIntersecting; visibility() })
  observer.observe(el)
  monitor.observe(el)
  controls.addEventListener('change',refresh)
  controls.addEventListener('start',stop)
  media.addEventListener('change',stop)
  document.addEventListener('visibilitychange',visibility)
  el.addEventListener('pointerdown',down)
  el.addEventListener('pointermove',move)
  el.addEventListener('pointerup',release)
  el.addEventListener('pointercancel',release)
  el.addEventListener('pointerleave',leave)
  resize()
  return {
    rotate, refresh,
    zoom(factor:number) { stop(); camera.position.multiplyScalar(factor); controls.update(); refresh() },
    reset() { stop(); controls.reset(); scene.reset?.(); refresh() },
    dispose() {
      live=false
      observer.disconnect()
      monitor.disconnect()
      cancelAnimationFrame(frame)
      controls.removeEventListener('change',refresh)
      controls.removeEventListener('start',stop)
      controls.dispose()
      media.removeEventListener('change',stop)
      document.removeEventListener('visibilitychange',visibility)
      el.removeEventListener('pointerdown',down)
      el.removeEventListener('pointermove',move)
      el.removeEventListener('pointerup',release)
      el.removeEventListener('pointercancel',release)
      el.removeEventListener('pointerleave',leave)
    },
  }
}
