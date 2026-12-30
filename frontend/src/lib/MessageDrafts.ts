import { createContext, useContext } from 'react'

// One map per mounted login. Late acknowledgements retain only that session's map.
export type Draft = { value: string; company?: string; pending?: Promise<void>; warning?: string; afterId?: number }
export const MessageDrafts = createContext<Map<string, Draft> | null>(null)
export function useMessageDrafts() {
  const drafts = useContext(MessageDrafts)
  if (!drafts) throw new Error('Expected a signed-in message workspace')
  return drafts
}
