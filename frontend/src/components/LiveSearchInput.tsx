import { useRef, useState, type ComponentPropsWithRef } from 'react'
import { isCompositionKey } from '../lib/textInput'

type Props = Omit<ComponentPropsWithRef<'input'>,
  'value' | 'defaultValue' | 'onChange' | 'onCompositionStart' | 'onCompositionEnd'> & {
  value: string
  onValueChange: (text: string) => void
}

/** Uncommitted IME text belongs in the field, not in a request or the results list. */
export default function LiveSearchInput({ value, onValueChange, onKeyDown, onBlur, ...props }: Props) {
  const [draft, setDraft] = useState<string | null>(null)
  const composing = useRef(false)

  function commit(text: string) {
    composing.current = false
    setDraft(null)
    if (text !== value) onValueChange(text)
  }

  return (
    <input {...props} value={draft ?? value}
      onCompositionStart={() => { composing.current = true }}
      onCompositionEnd={e => commit(e.currentTarget.value)}
      onChange={e => {
        if (composing.current || (e.nativeEvent as InputEvent).isComposing) setDraft(e.currentTarget.value)
        else commit(e.currentTarget.value)
      }}
      onKeyDown={e => {
        if (composing.current || isCompositionKey(e.nativeEvent)) e.stopPropagation()
        else onKeyDown?.(e)
      }}
      onBlur={e => {
        composing.current = false
        setDraft(null)
        onBlur?.(e)
      }}
    />
  )
}
