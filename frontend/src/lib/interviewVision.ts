import DetectorWorker from './interviewVision.worker?worker'
import type { openDetectors } from './interviewDetectors'

export type VisionState = { ready: boolean; allowed: boolean; message: string; faces: number; phone: boolean }
export class PresenceGate {
  private valid = 0
  private badFace = 0
  private badPhone = 0
  private allowed = false
  next(faces: number, phone: boolean): VisionState {
    this.badFace = faces === 1 ? 0 : this.badFace + 1
    this.badPhone = phone ? this.badPhone + 1 : 0
    this.valid = faces === 1 && !phone ? this.valid + 1 : 0
    const blocked = this.badFace >= 2 || this.badPhone >= 2
    if (blocked) this.allowed = false
    else if (this.valid >= 3) this.allowed = true
    return { ready: true, allowed: this.allowed, faces, phone,
      message: this.allowed ? '' : phone ? '检测到疑似手机，请放下手机或手中物品后继续。' : faces > 1 ? '检测到多人，请保持只有本人在画面中。' : faces === 0 ? '未检测到人脸，请回到摄像头前。' : '请保持本人正对摄像头。' }
  }
  reset() { this.valid = 0; this.badFace = 0; this.badPhone = 0; this.allowed = false }
}
type Observation = {faces:number; phone:boolean}
type Result = Observation & {failed?:boolean; ready?:boolean}

export class InterviewVision {
  private worker: Worker | null = null
  private fallback: Awaited<ReturnType<typeof openDetectors>> | null = null
  private timer?: number
  private disposed = false
  private lastTime = -1
  private gate = new PresenceGate()
  private pending?: (error?:Error) => void
  private busySince = 0
  private epoch = 0

  constructor(private update: (state: VisionState) => void) {}

  // Exactly one outstanding command. Never queue old frames behind a slow detector.
  private async ask(data:object, transfer:Transferable[], timeout:number) {
    const worker = this.worker!
    return new Promise<Result>((resolve,reject) => {
      const timer = window.setTimeout(() => finish(new Error('视觉模型未响应，请重新检查设备。')),timeout)
      const finish = (error?:Error, result?: Result) => {
        clearTimeout(timer)
        this.pending = undefined
        worker.onmessage = null; worker.onerror = null
        if (error || !result) reject(error)
        else resolve(result)
      }
      this.pending = finish
      worker.onmessage = ({data}:MessageEvent<Result>) => data.failed ? finish(new Error()) : finish(undefined,data)
      worker.onerror = e => {e.preventDefault(); finish(new Error())}
      try {worker.postMessage(data,transfer)} catch {finish(new Error())}
    })
  }

  async start(video: HTMLVideoElement) {
    const base = new URL(`${import.meta.env.BASE_URL}models/interview/`, window.location.href).href
    if (typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap === 'function') {
      try {
        this.worker = new DetectorWorker()
        await this.ask({base}, [], 30000)
      } catch {
        this.worker?.terminate(); this.worker = null
      }
    }
    if (this.disposed) return
    if (!this.worker) {
      const {openDetectors} = await import('./interviewDetectors')
      if (this.disposed) return
      const detectors = await openDetectors(base)
      if (this.disposed) {detectors.close(); return}
      this.fallback = detectors
    }
    this.update({ready:true,allowed:false,message:'请正对摄像头，保持画面中只有本人。',faces:0,phone:false})
    this.timer = window.setInterval(() => { void this.step(video) },500)
  }

  pause() {
    this.epoch++
    this.gate.reset()
  }

  private async step(video:HTMLVideoElement) {
    if (this.disposed) return
    const now = performance.now()
    if (document.hidden || video.readyState < 2 || video.paused || video.currentTime === this.lastTime ||
        (this.busySince && now - this.busySince > 1200)) {
      this.pause()
      this.update({ready:true,allowed:false,message:'摄像头画面已暂停，请恢复摄像头。',faces:0,phone:false})
      return
    }
    if (this.busySince) return
    this.lastTime = video.currentTime
    this.busySince = now
    const epoch = this.epoch
    try {
      let observation: Observation
      if (this.worker) {
        const frame = await createImageBitmap(video)
        if (this.disposed || this.epoch !== epoch) {frame.close(); return}
        try {observation = await this.ask({frame,now}, [frame], 4500)}
        finally {frame.close()}
      } else {
        observation = this.fallback!.detect(video,now)
      }
      if (!this.disposed && !document.hidden && this.epoch === epoch && !video.paused) {
        this.update(this.gate.next(observation.faces,observation.phone))
      }
    } catch {
      if (!this.disposed && epoch === this.epoch) {
        this.gate.reset()
        this.update({ready:false,allowed:false,message:'画面检测中断，请重新检查设备。',faces:0,phone:false})
      }
    } finally {this.busySince = 0}
  }

  dispose() {
    this.disposed = true
    clearInterval(this.timer)
    this.pending?.(new Error())
    this.worker?.terminate(); this.worker = null
    this.fallback?.close(); this.fallback = null
  }
}
