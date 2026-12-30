import { createContext, useContext } from 'react'

export type JSPage =
  | 'dashboard' | 'skill-graph' | 'resume' | 'resume-center' | 'match' | 'job-detail' | 'diagnosis' | 'learning'
  | 'trend' | 'profile-home' | 'my-skill-graph' | 'quality' | 'messages' | 'ai-chat' | 'interview'

export type ResumeTarget = { title: string; company: string; skills: string[] }

export interface JSNavParams {
  resumeTarget?: ResumeTarget
  matchMode?: 'recommend' | 'browse'
  selectedNodeId?: string
  selectedJobId?: number
  graphSources?: string[]
  interviewRole?: string
  interviewPosting?: { id: number; company?: string }
}

const NavContext = createContext<{
  setPage: (p: JSPage, params?: JSNavParams) => void
  page: JSPage
  workspaceId?: string
  beforeLeave?: { current: (() => Promise<boolean>) | null }
  params: JSNavParams
  updateParams: (params: JSNavParams) => void
}>({ setPage: () => {}, page: 'dashboard', params: {}, updateParams: () => {} })

export const JSNav = {
  Provider: NavContext.Provider,
  use() { return useContext(NavContext) },
}

// 企业端导航
export type EPPage = 'dashboard' | 'board' | 'jobs' | 'talent' | 'market' | 'company' | 'messages'

// 导航参数 — 用于页面间传递上下文
export interface EPNavParams {
  selectedJobId?: number    // 跳转到岗位管理时锚定某个岗位
  filterJobId?: number      // 跳转到人才星时按岗位筛选
  activeTab?: string        // 激活的子 tab
  listPage?: number
  keyword?: string
  autoCompare?: boolean     // 跳转到人才星时自动对比该岗位候选人
}

const EPNavContext = createContext<{
  setPage: (p: EPPage, params?: EPNavParams) => void
  page: EPPage
  params: EPNavParams
  beforeLeave?: {current: (() => Promise<boolean>) | null}
  remember?: (params: EPNavParams) => void
  scroll?: number
}>({ setPage: () => {}, page: 'dashboard', params: {} })

export const EPNav = {
  Provider: EPNavContext.Provider,
  use() { return useContext(EPNavContext) },
}
