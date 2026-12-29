// Playwright fixture. Only local, bundled media. Never grant access to physical devices.
(() => {
  const qa = window.interviewQA = { tracks: [], cameraCalls: 0, micCalls: 0, starts: 0, blank: false }
  let mixer, buffer, output
  Object.defineProperty(navigator, 'mediaDevices', {value: {
    async getUserMedia(options) {
      if (options.video) {
        qa.cameraCalls++
        if (qa.deny) throw new DOMException('Test denied', 'NotAllowedError')
        const img = new Image()
        img.src = '/media/interview/interviewer-idle.jpg'
        await img.decode()
        const canvas = document.createElement('canvas')
        canvas.width = 640; canvas.height = 480
        const ctx = canvas.getContext('2d')
        const video = canvas.captureStream(15), track = video.getVideoTracks()[0]
        qa.tracks.push(track)
        const timer = setInterval(() => {
          if (track.readyState === 'ended') { clearInterval(timer); return }
          ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 640, 480)
          if (!qa.blank) ctx.drawImage(img, 185, 0, 270, 480)
        }, 55)
        return video
      }
      if (!options.audio) throw new Error('Unexpected device request')
      qa.micCalls++
      if (qa.denyMic) throw new DOMException('Test denied', 'NotAllowedError')
      if (!mixer) mixer = new AudioContext({sampleRate:48000, sinkId:{type:'none'}})
      await mixer.resume()
      if (!buffer) buffer = await mixer.decodeAudioData(await (await fetch('/media/interview/interviewer-720p.mp4')).arrayBuffer())
      output = mixer.createMediaStreamDestination()
      qa.tracks.push(output.stream.getAudioTracks()[0])
      return output.stream
    },
  }})
  window.SpeechRecognition = class {
    start(track) { qa.asr = this; qa.starts++; qa.processed = track?.kind === 'audio' }
    stop() { if (qa.asr === this) qa.asr = null; this.onend?.() }
    abort() { this.stop() }
  }
  qa.say = (text, seconds = 5.8) => {
    if (!qa.asr || !output) throw new Error('Recognizer not listening')
    const result = [{transcript: text}]
    result.isFinal = true
    qa.asr.onresult({resultIndex: 0, results: [result]})
    const sample = mixer.createBufferSource()
    sample.buffer = buffer
    sample.connect(output)
    sample.start(0, 0, seconds)
  }
  qa.disconnect = kind => {
    const track = qa.tracks.find(t => t.kind === kind && t.readyState === 'live')
    track.stop()
    track.dispatchEvent(new Event('ended'))
  }
  Object.defineProperty(window, 'speechSynthesis', {value:{
    getVoices: () => [{name:'Microsoft Huihui', lang:'zh-CN', voiceURI:'huihui'}],
    addEventListener(){}, removeEventListener(){}, cancel(){},
    speak(u){setTimeout(() => u.onstart?.(), 0); setTimeout(() => u.onend?.(), 55)}
  }})
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text } }
})()
