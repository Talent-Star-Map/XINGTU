import CareerChat from './CareerChat'
import CompanionGeneralChat from './CompanionGeneralChat'
export default function CompanionChat({ active, signedIn }: { active: boolean; signedIn: boolean }) {
  let seeker = false
  try { seeker = signedIn && localStorage.getItem('xingtu_role') === 'jobseeker' }
  catch { /* Guest mode remains available. */ }
  if (!seeker) return <CompanionGeneralChat active={active} authenticated={signedIn} />
  return <div className="h-[420px] max-h-[65vh]"><CareerChat compact active={active}/></div>
}
