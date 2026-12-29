import CareerChat from './CareerChat'
import CompanionGeneralChat from './CompanionGeneralChat'
import { useHasCareerWorkspace } from './CareerProvider'
export default function CompanionChat({ active, signedIn }: { active: boolean; signedIn: boolean }) {
  const seeker = useHasCareerWorkspace()
  if (!seeker) return <CompanionGeneralChat active={active} authenticated={signedIn} />
  return active ? <div className="h-[420px] max-h-[65dvh]"><CareerChat compact/></div> : null
}
