import { openDetectors } from './interviewDetectors'

let detectors: Awaited<ReturnType<typeof openDetectors>> | undefined
const send = (message: unknown) => self.postMessage(message)

self.onmessage = async (event: MessageEvent<{ base?:string; frame?:ImageBitmap; now:number }>) => {
  const {base, frame, now} = event.data
  try {
    if (base) {
      detectors = await openDetectors(base)
      send({ready:true})
    } else if (frame && detectors) {
      send(detectors.detect(frame, now))
    }
  } catch {
    send({failed:true})
  } finally {
    frame?.close()
  }
}
