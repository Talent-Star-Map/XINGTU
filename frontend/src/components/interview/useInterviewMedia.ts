import { useEffect, useRef, useState, type RefObject } from 'react'
import { InterviewCapture } from '../../lib/interviewCapture'
import { InterviewRecognition } from '../../lib/interviewRecognition'
import { InterviewVision, type VisionState } from '../../lib/interviewVision'

type Challenge = { session_id: string; challenge_id: string; phrase: string; enrolled: boolean }
type Result = { accepted: boolean; text: string; checkpoint_required?: boolean; reason: string }
type Support = 'loading' | 'available' | 'offline' | 'unsupported'
const waiting = { ready:false, allowed:false, message:'请先检查设备。', faces:0, phone:false }
const audioBase = '/api/interview/audio/'
const reason = (e: unknown, fallback: string) =>
  e instanceof Error && /[\u4e00-\u9fff]/.test(e.message) && e.message.length <= 120 ? e.message : fallback

async function api<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch(audioBase + path, init)
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw new Error(data?.detail || '声音核验服务暂不可用。')
  return data
}

function release(id: string) {
  if (id) void fetch(audioBase + 'session?session_id=' + encodeURIComponent(id), {
    method:'DELETE', keepalive:true,
  }).catch(() => {})
}

export function useInterviewMedia(preview: RefObject<HTMLVideoElement | null>, active: boolean, enabled: boolean,
  onText: (text: string) => void, onActivity: () => void, onBlocked: () => void) {
  const [camera, setCamera] = useState(false)
  const [vision, setVision] = useState<VisionState>(waiting)
  const [challenge, setChallenge] = useState<Challenge | null>(null)
  const [enrolled, setEnrolled] = useState(false)
  const [loading, setLoading] = useState(false)
  const [processing, setProcessing] = useState(false)
  const [error, setError] = useState('')
  const [support, setSupport] = useState<Support>('loading')
  const [attempt, setAttempt] = useState(0)
  const recognition = useRef<InterviewRecognition | null>(null)
  const capture = useRef<InterviewCapture | null>(null), detector = useRef<InterviewVision | null>(null)
  const stream = useRef<MediaStream | null>(null)
  const room = useRef(''), pending = useRef<Challenge | null>(null)
  const generation = useRef(0), working = useRef(false), visionAllowed = useRef(false)
  const aborter = useRef<AbortController | null>(null)
  const callbacks = useRef({ onText, onActivity, onBlocked })
  callbacks.current = { onText, onActivity, onBlocked }
  const mayCapture = useRef(false)
  const canAnswer = useRef(false)
  canAnswer.current = active && enabled && enrolled && !challenge
  mayCapture.current = camera && vision.allowed && (!!challenge || canAnswer.current) && !processing && !loading

  useEffect(() => {
    if (!InterviewRecognition.available() || !navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
      setSupport('unsupported')
      return
    }
    const controller = new AbortController()
    setSupport('loading')
    const timer = window.setTimeout(() => controller.abort(), 8000)
    let current = true
    api<{speaker_configured:boolean; configured:boolean}>('status', {signal:controller.signal})
      .then(info => { if (current) setSupport(info.speaker_configured && info.configured ? 'available' : 'offline') })
      .catch(() => { if (current) setSupport('offline') })
      .finally(() => clearTimeout(timer))
    return () => { current = false; clearTimeout(timer); controller.abort() }
  }, [attempt])

  function stop() {
    generation.current++
    mayCapture.current = false
    aborter.current?.abort()
    working.current = false
    recognition.current?.dispose(); recognition.current = null
    capture.current?.dispose(); capture.current = null
    detector.current?.dispose(); detector.current = null
    stream.current?.getTracks().forEach(t => t.stop())
    if (preview.current) preview.current.srcObject = null
    stream.current = null
    release(room.current)
    room.current = ''; pending.current = null; visionAllowed.current = false
    setCamera(false); setChallenge(null); setEnrolled(false); setProcessing(false); setLoading(false)
    setVision(waiting); setError('')
  }

  function disconnect(mine: number, message: string) {
    if (mine !== generation.current) return
    stop()
    callbacks.current.onBlocked()
    setError(message)
  }

  async function newChallenge(message = '') {
    if (!room.current || working.current) return
    const mine = generation.current
    working.current = true
    setLoading(true); setError(message)
    capture.current?.setEnabled(false); recognition.current?.setEnabled(false)
    const ctrl = new AbortController(); aborter.current = ctrl
    const timer = window.setTimeout(() => ctrl.abort(), 10000)
    try {
      const value = await api<Challenge>('challenge?session_id=' + encodeURIComponent(room.current), {method:'POST', signal:ctrl.signal})
      if (mine !== generation.current || value.session_id !== room.current) return
      pending.current = value; setChallenge(value)
    } catch (e) {
      disconnect(mine, reason(e, '未能取得新口令，请重新检查设备。'))
    } finally {
      clearTimeout(timer)
      if (mine === generation.current) { working.current = false; setLoading(false) }
    }
  }

  async function segment(blob: Blob, mine: number) {
    if (!mayCapture.current || working.current || mine !== generation.current) return
    working.current = true; setProcessing(true); capture.current?.setEnabled(false)
    const phrase = pending.current
    const ctrl = new AbortController(); aborter.current = ctrl
    const timeout = window.setTimeout(() => ctrl.abort(), 45000)
    const current = () => mine === generation.current && visionAllowed.current &&
      !document.hidden && (phrase ? phrase === pending.current : canAnswer.current)
    let refresh = ''
    try {
      const transcript = await recognition.current?.takeFinal() || ''
      if (!current()) return
      if (!transcript) throw new Error('没听清，请检查网络并重新回答。')
      const params = new URLSearchParams({session_id:room.current})
      if (phrase) params.set('challenge_id', phrase.challenge_id)
      const value = await api<Result>('verify?' + params, { method:'POST', body:blob, signal:ctrl.signal,
        headers:{'Content-Type':'audio/wav', 'X-Interview-Transcript':encodeURIComponent(transcript)} })
      if (!current() || ctrl.signal.aborted) return
      if (!value.accepted) {
        const message = value.reason || '没听清，请重试。'
        if (value.checkpoint_required || phrase) refresh = message
        else setError(message)
      } else if (phrase) {
        pending.current = null; setChallenge(null); setEnrolled(true); setError('')
      } else if (value.text) {
        setError(''); callbacks.current.onText(value.text)
      }
    } catch (e) {
      if (current()) {
        const message = reason(e, '声音核验未完成，请重试。')
        if (phrase) refresh = message
        else setError(message)
      }
    } finally {
      clearTimeout(timeout)
      if (mine === generation.current) {
        working.current = false; setProcessing(false)
        if (refresh) { callbacks.current.onBlocked(); void newChallenge(refresh) }
      }
    }
  }

  async function prepare() {
    if (loading || working.current || support !== 'available') return
    stop(); setLoading(true); working.current = true
    const mine = generation.current
    try {
      const media = await navigator.mediaDevices.getUserMedia({ video:{width:640,height:480}, audio:false })
      if (mine !== generation.current) { media.getTracks().forEach(t => t.stop()); return }
      stream.current = media; setCamera(true)
      const video = preview.current
      if (!video) throw new Error('无法打开摄像头预览。')
      media.getVideoTracks()[0].addEventListener('ended', () => disconnect(mine, '摄像头已断开，麦克风已关闭。'), {once:true})
      video.srcObject = media; await video.play()
      if (mine !== generation.current) return
      const det = new InterviewVision(value => {
        if (mine !== generation.current) return
        if (!value.ready) { disconnect(mine, value.message); return }
        if (visionAllowed.current && !value.allowed) pause()
        visionAllowed.current = value.allowed
        setVision(prev => prev.allowed === value.allowed && prev.message === value.message &&
          prev.phone === value.phone && prev.faces === value.faces ? prev : value)
      })
      detector.current = det
      await det.start(video)
      if (mine !== generation.current) return
      const value = await api<Challenge>('session', {method:'POST', signal:AbortSignal.timeout(15000)})
      if (mine !== generation.current) { release(value.session_id); return }
      room.current = value.session_id
      const mic = new InterviewCapture(blob => { void segment(blob, mine) }, () => callbacks.current.onActivity(),
        () => disconnect(mine, '麦克风已断开，摄像头已关闭。'))
      capture.current = mic
      await mic.start()
      if (mine !== generation.current) return
      const asr = new InterviewRecognition(message => disconnect(mine, message))
      recognition.current = asr; asr.setTrack(mic.audioTrack)
      pending.current = value; setChallenge(value)
    } catch (e) {
      if (mine !== generation.current) return
      const message = e instanceof DOMException && e.name === 'NotAllowedError'
        ? '未获得摄像头或麦克风权限，可在浏览器网站设置中允许后再试。'
        : reason(e, '未能打开设备，请检查摄像头、麦克风和网络。')
      stop(); setError(message)
    } finally {
      if (mine === generation.current) { working.current = false; setLoading(false) }
    }
  }

  function pause() {
    visionAllowed.current = false
    capture.current?.setEnabled(false)
    recognition.current?.setEnabled(false)
    aborter.current?.abort()
    callbacks.current.onBlocked()
  }
  useEffect(() => {
    const listen = mayCapture.current && !document.hidden
    capture.current?.setEnabled(listen)
    // takeFinal stops gracefully before the current verified segment is sent.
    if (!processing) recognition.current?.setEnabled(listen)
    else if (!challenge && (!active || !enabled)) aborter.current?.abort()
  }, [camera, vision.allowed, active, enabled, challenge, enrolled, processing, loading])
  useEffect(() => {
    const hidden = () => {
      if (!document.hidden || !stream.current) return
      detector.current?.pause()
      pause()
      setVision({...waiting, message:'切回面试后将继续检查画面。'})
    }
    window.addEventListener('pagehide', stop)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      window.removeEventListener('pagehide', stop)
      document.removeEventListener('visibilitychange', hidden)
      stop()
    }
  }, [])
  return {camera, vision, challenge, enrolled, loading, processing, error, support, recheck:() => setAttempt(v => v + 1),
    prepare, stop, newChallenge:() => newChallenge(),
    allowed:camera && vision.allowed && enrolled && !challenge && !loading,
    listening:mayCapture.current}
}
