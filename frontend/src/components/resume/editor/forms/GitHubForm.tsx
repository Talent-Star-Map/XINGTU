import { memo } from 'react'
import type { GitHubContent, GitHubRepoItem } from '../../../../types/resume'
import { EditorItems } from '../ItemActions'

const blank = (): GitHubRepoItem => ({
  id: String(Date.now()) + Math.random().toString(36).slice(2, 6),
  repoUrl: '', name: '', stars: 0, language: '', description: '',
})

function GitHubFormImpl({
  content, onChange,
}: { content: GitHubContent; onChange: (c: GitHubContent) => void }) {
  return (
    <EditorItems name="GitHub 仓库" items={content?.items || []} blank={blank}
      onChange={items => onChange({ ...content, items })}>
      {(it, change) => <>
        <div className="grid grid-cols-2 gap-4">
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">仓库 URL</span>
            <input value={it.repoUrl} onChange={(e) => change({ repoUrl: e.target.value })}
              placeholder="https://github.com/..." className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">仓库名</span>
            <input value={it.name} onChange={(e) => change({ name: e.target.value })}
              className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">Stars 数</span>
            <input type="number" value={it.stars} onChange={(e) => change({ stars: Number(e.target.value) || 0 })}
              className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">主语言</span>
            <input value={it.language} onChange={(e) => change({ language: e.target.value })}
              placeholder="如 TypeScript" className="w-full h-9 px-3 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white" />
          </label>
        </div>
        <label className="block space-y-1">
          <span className="text-xs text-zinc-500">描述</span>
          <textarea value={it.description} onChange={(e) => change({ description: e.target.value })}
            rows={2} className="w-full px-3 py-2 rounded-lg border border-zinc-200 text-sm outline-none focus:border-blue-400 bg-white resize-y" />
        </label>
      </>}
    </EditorItems>
  )
}

export const GitHubForm = memo(GitHubFormImpl)
