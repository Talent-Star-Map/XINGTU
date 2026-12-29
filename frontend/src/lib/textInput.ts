/** Some input methods finalize composition immediately before the confirming keydown. */
export function isCompositionKey(event: KeyboardEvent) {
  return event.isComposing || event.keyCode === 229
}
