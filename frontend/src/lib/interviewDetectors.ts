import { FaceDetector, FilesetResolver, ObjectDetector } from '@mediapipe/tasks-vision'

export async function openDetectors(base: string) {
  const files = await FilesetResolver.forVisionTasks(base + 'wasm')
  const face = await FaceDetector.createFromOptions(files, {
    baseOptions:{modelAssetPath:base + 'face.tflite', delegate:'CPU'},
    runningMode:'VIDEO', minDetectionConfidence:.65,
  })
  try {
    const objects = await ObjectDetector.createFromOptions(files, {
      baseOptions:{modelAssetPath:base + 'objects.tflite', delegate:'CPU'},
      runningMode:'VIDEO', scoreThreshold:.65, categoryAllowlist:['cell phone'],
    })
    return {
      detect(input:ImageBitmap | HTMLVideoElement, now:number) {
        const faces = face.detectForVideo(input, now).detections.length
        const phone = objects.detectForVideo(input, now).detections.length > 0
        return {faces, phone}
      },
      close() { face.close(); objects.close() },
    }
  } catch (e) {
    face.close()
    throw e
  }
}
