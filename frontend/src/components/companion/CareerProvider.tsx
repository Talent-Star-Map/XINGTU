import { createContext, useContext, useLayoutEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { useCareerSession, type CareerSession } from './useCareerSession'

const Chat = createContext<CareerSession | null>(null)
const Viewers = createContext<Dispatch<SetStateAction<number>> | null>(null)

// The signed-in shell is keyed by account token. Only the active view mounts
// a transcript, but the current turn and unsent material survive view changes.
export function CareerProvider({ children }: { children: ReactNode }) {
  const [views, setViews] = useState(0)
  const session = useCareerSession(views > 0)
  return <Viewers.Provider value={setViews}>
    <Chat.Provider value={session}>{children}</Chat.Provider>
  </Viewers.Provider>
}

export function useCareerView() {
  const session = useContext(Chat)
  const views = useContext(Viewers)
  useLayoutEffect(() => {
    if (!views) return
    views(n => n + 1)
    return () => views(n => n - 1)
  }, [views])
  if (!session) throw new Error('Missing career workspace')
  return session
}

export function useHasCareerWorkspace() {
  return !!useContext(Viewers)
}
