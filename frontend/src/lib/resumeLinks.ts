export const resumeUrl = (id: number) => '#/resume-center?resumeId=' + id
export const importUrl = '#/resume-center?import=1'
export const draftUrl = (job = '') => '#/resume-center?compose=profile&job=' + encodeURIComponent(job)
