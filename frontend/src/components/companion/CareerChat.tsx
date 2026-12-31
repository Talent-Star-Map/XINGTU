import { isCompositionKey } from '../../lib/textInput'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown, ArrowUp, ArrowUpRight, BriefcaseBusiness, FilePenLine, FolderGit2, History,
  Loader2, Maximize2, Minimize2, MessageSquarePlus, NotebookText, Paperclip, RotateCw, Search, TrendingUp, X,
} from 'lucide-react'
import CareerMemoryFact from './CareerMemoryFact'
import { petAsset } from '../../lib/companion'
import { useCareerView } from './CareerProvider'
import { draftUrl } from '../../lib/resumeLinks'
import { MessageRow, Results } from './CareerResults'
import './career-chat.css'

const prompts = [
  { text: '根据目标岗位帮我制作一份简历', icon: FilePenLine, detail: '选择岗位，整理已有经历' },
  { text: '帮我找适合我的真实岗位', icon: BriefcaseBusiness, detail: '对照个人技能查看招聘信息' },
  { text: 'Python 后端岗位需要哪些核心技能？', icon: Search, detail: '了解岗位要求' },
  { text: '近期岗位的技能要求有哪些变化？', icon: TrendingUp, detail: '查看岗位趋势' },
]

export default function CareerChat({ compact = false }: { compact?: boolean }) {
  const session = useCareerView()
  const live = useRef(session)
  live.current = session
  const { threads, tid, select, refresh, newThread, messages, status, events, failure, fail,
    busy, loading, draft, update, send, uploading, uploadFiles, removeFile,
    stoppable, stopping, stopNote, cancel,
    memory, setMemory, loadMemory, remember, setting, toggleRemember } = session
  const filePicker = useRef<HTMLInputElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const lastSent = useRef('')
  const log = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const [below, showBelow] = useState(false)
  const [repo, toggleRepo] = useState(false)
  const [slow, setSlow] = useState(false)
  const [expanded, expand] = useState(false)
  const [longDraft, setLongDraft] = useState(false)
  useLayoutEffect(() => {
    const el = field.current
    if (!el || compact) return
    if (!draft.text) { expand(false); setLongDraft(false); return }
    if (!expanded) setLongDraft(el.scrollHeight > el.clientHeight + 1)
  }, [compact, draft.text, expanded])
  useEffect(() => {
    const el = field.current
    if (!el || compact) return
    const observer = new ResizeObserver(() => {
      if (!expanded) setLongDraft(!!el.value && el.scrollHeight > el.clientHeight + 1)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [compact, expanded])
  const disabled = busy || uploading || loading || setting || !tid
  const failedFiles = draft.files.filter(item => item.state === 'failed').length
  const sendingBlocked = disabled || !!failedFiles || !draft.text.trim()
  const empty = !messages.length && !busy && !loading && !failure && !events.length

  const last = messages[messages.length - 1]
  const awaitingMemory = last?.metadata?.events?.some(e => e.event === 'questions' && e.confirm_memory)
  const needsReview = (f: any) => f.status === 'conflict' ||
    (f.status === 'candidate' && ['project', 'education', 'work'].includes(f.kind))
  const history = useMemo(() => messages.map(item =>
    <MessageRow key={item.id} item={item} session={live} disabled={disabled} latest={item === last}/>), [messages, disabled, last])

  useEffect(() => {
    if (!busy) { setSlow(false); return }
    const timer = setTimeout(() => setSlow(true), 6500)
    return () => clearTimeout(timer)
  }, [busy])

  useLayoutEffect(() => {
    stick.current = true
    showBelow(false)
    expand(false)
    toggleRepo(false)
  }, [tid])

  // Do not jump to the bottom when a person has scrolled up to check an earlier answer.
  useLayoutEffect(() => {
    const el = log.current
    if (!el || empty) return
    const latest = messages[messages.length - 1]
    if (latest?.role === 'user' && latest.id !== lastSent.current) {
      lastSent.current = latest.id
      stick.current = true
      showBelow(false)
    }
    if (!stick.current) {
      if (latest?.role !== 'user' || failure) showBelow(true)
      return
    }
    // Long lists open at the first match. A short reply stays next to the question.
    const answer = el.querySelector<HTMLElement>('.career-log > .from-assistant:last-child')
    if (answer && !failure && !events.length && answer.offsetHeight > el.clientHeight - 48) {
      el.scrollTop = Math.max(0, answer.offsetTop - 42)
    } else el.scrollTop = el.scrollHeight
  }, [empty, events, messages, status, failure, slow, memory])

  function jump() {
    stick.current = true
    showBelow(false)
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }

  const canStart = !loading && !uploading && !setting && !!tid && (!empty || !!draft.text || !!draft.files.length || !!draft.github)
  return <section className={'career' + (compact ? ' is-compact' : '')} aria-label="智能助手">
    <div className="career-head">
      {!compact && <div className="career-identity">
        <span className="xiaogui-portrait"><img src={petAsset('idle')} alt=""/></span>
        <strong>智能助手</strong>
      </div>}
      <div className="career-tools">
        {!compact && (threads.length > 1 || (!tid && threads.length > 0)) && <label className="career-history" title="历史对话">
          <History size={17}/><span>历史对话</span>
          <select aria-label="选择对话" value={tid} disabled={loading || uploading || setting}
            onChange={e => { const thread = threads.find(t => t.id === e.target.value); if (thread) void select(thread) }}>
            {!tid && <option value="" disabled>新对话</option>}
            {threads.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}
          </select>
        </label>}
        {canStart && <button onClick={newThread} aria-label="新对话"><MessageSquarePlus size={17}/><span>新对话</span></button>}
        {tid && <button aria-label="个人记忆" aria-expanded={!!memory}
          onClick={() => memory ? setMemory(null) : void loadMemory()}><NotebookText size={17}/><span>个人记忆</span></button>}
        {compact && <a href="#/ai-chat">展开<ArrowUpRight size={14}/></a>}
      </div>
    </div>

    <div className="career-transcript">
    <div className="career-scroll" ref={log} onScroll={e => {
      const el = e.currentTarget
      stick.current = el.scrollHeight - el.clientHeight - el.scrollTop < 36
      if (stick.current) showBelow(false)
    }}>
      {loading && <p role="status">{!tid && threads.length ? '正在新建对话，可以先输入内容…' : '正在读取对话…'}</p>}
      {empty && <div className="career-welcome">
        <h2>你好，我是小星</h2>
        {!compact && <p>从一份岗位简历开始，或直接告诉我你的求职计划。</p>}
        <div className="career-prompts">
          {prompts.map(({ text, icon: Icon, detail }) => <button key={text} disabled={disabled}
            onClick={() => { jump(); void send({ text }) }}>
            <Icon size={20} aria-hidden="true"/>
            <div><strong>{text}</strong>{!compact && <small>{detail}</small>}</div>
            <ArrowUpRight size={16} aria-hidden="true"/>
          </button>)}
        </div>
      </div>}
      <div className="career-log" role="log" aria-label="对话记录" aria-live="polite">
        {history}
        {!!events.length && <Results items={events} session={live} disabled={disabled}/>}
      </div>
      {busy && !failure && <div role="status" className="career-progress">
        <Loader2 className="animate-spin" size={17}/><div>{status || '正在整理…'}
          {slow && <p>可以先去别处，回来时会恢复进度。</p>}
          {stopNote && <p>{stopNote}</p>}</div>
        {stoppable && <button type="button" className="career-link career-stop" disabled={stopping}
          onClick={() => void cancel()}>{stopping ? '正在停止…' : '停止'}</button>}
      </div>}
      {failure && <div role="alert" className="career-error">
        <p>{failure.message}</p>
        <div className="career-row">
          {failure.making && <a className="career-button" href={draftUrl(failure.job)}>用已有资料起草</a>}
          {failure.retry && <button className="career-link" disabled={disabled} onClick={() => { jump(); void send(undefined, failure.retry) }}>
            <RotateCw size={15}/>重试
          </button>}
          {failure.restoreText && !draft.text && <button className="career-link" onClick={() => {
            update({ text: failure.restoreText || '' })
            fail(undefined)
            field.current?.focus()
          }}>填回原问题</button>}
          {failure.recover && <button className="career-link" onClick={() => void refresh()}>重新连接</button>}
          {failure.retryCreation && <button className="career-link" onClick={newThread}>重试新建</button>}
          {!failure.retry && !failure.recover && !failure.retryCreation && <button className="career-link" onClick={() => fail(undefined)}>知道了</button>}
        </div>
      </div>}
    </div>

    {below && <button className="career-below" onClick={jump}><ArrowDown size={16}/>查看最新消息</button>}
    </div>
    {memory && <aside className="career-memory" aria-label="个人记忆">
      <div className="career-row"><strong>个人记忆</strong><button className="career-link" onClick={() => setMemory(null)}>关闭</button></div>
      <label><input type="checkbox" checked={remember} disabled={disabled} onChange={e => void toggleRemember(e.target.checked)}/>
        从本次对话提取待确认记忆</label>
      <p>聊天资料经你确认后才用于简历。关闭提取会保留已有记忆。</p>
      {!memory.length && <p>暂时没有待核对的资料。</p>}
      {awaitingMemory && !memory.some(needsReview) &&
        <button className="career-button" disabled={disabled} onClick={() => {
          setMemory(null)
          jump()
          void send({ text: '继续制作' })
        }}>继续制作</button>}
      {memory.map(f => <CareerMemoryFact key={f.id} fact={f} onUpdate={loadMemory} onError={() => fail({ message:'记忆未更新，请重试。' })}/>)}
    </aside>}
    <form className="career-composer" onSubmit={e => {
      e.preventDefault()
      if (sendingBlocked) return
      jump()
      toggleRepo(false)
      void send()
    }}>
      <div className="career-materials">
      {!!draft.files.length && <div className="career-files">
        {draft.files.map(item => <span key={item.key} className={'is-' + item.state}>
          <span>
            <span title={item.name}>{item.name}</span>
            {item.state === 'failed' && <small>{item.reason}</small>}
            {item.state === 'ready' && item.truncated && <small>仅读取前 1.2 万字</small>}
          </span>
          {item.state === 'failed' && item.file && (
            <button type="button" disabled={disabled} aria-label={'重试上传' + item.name}
              onClick={() => void uploadFiles(null, item)}>重试</button>
          )}
          <button type="button" aria-label={'移除' + item.name} onClick={() => removeFile(item)}><X size={16}/></button>
        </span>)}
      </div>}
      {!!draft.files.length && <p role="status">{uploading ? '正在上传…'
        : failedFiles ? `有 ${failedFiles} 份资料未就绪，请重试或移除后发送。`
        : '文件仅用于本次提问，1 小时后失效。'}</p>}
      {(repo || draft.github) && <div className="career-repo">
        <input type="url" value={draft.github} onChange={e => update({ github: e.target.value })} maxLength={300}
          placeholder="GitHub 公开仓库链接，只读不执行" aria-label="GitHub 仓库"/>
        <button type="button" aria-label="移除仓库" onClick={() => { toggleRepo(false); update({ github: '' }) }}><X size={17}/></button>
      </div>}
      </div>
      <textarea className={expanded ? 'is-expanded' : ''} ref={field} value={draft.text} onChange={e => update({ text: e.target.value })} maxLength={4000}
        rows={compact ? 1 : 2} aria-label="和小星对话" placeholder={busy ? '可以先写下一个问题…' : '输入岗位、技能或你的经历…'}
        onKeyDown={e => {
          if (e.key === 'Enter' && !isCompositionKey(e.nativeEvent) && !e.repeat && !e.shiftKey && !e.altKey && !busy
              && window.matchMedia('(pointer: fine)').matches) {
            e.preventDefault()
            e.currentTarget.form?.requestSubmit()
          }
        }}/>
      <div className="career-compose-tools">
        <input ref={filePicker} type="file" multiple hidden accept=".pdf,.docx,.txt,.md,.csv,.png,.jpg,.jpeg,.webp"
          onChange={e => { void uploadFiles(e.target.files); e.target.value = '' }}/>
        <button type="button" disabled={disabled || draft.files.length >= 4} aria-label="添加文档或图片" title="最多 4 个文件，每个 10 MB"
          onClick={() => filePicker.current?.click()}><Paperclip size={17}/><span>添加资料</span></button>
        {!compact && <button type="button" aria-label={draft.github ? '移除 GitHub 仓库链接' : repo ? '收起仓库输入框' : '添加 GitHub 仓库'}
          aria-expanded={repo || !!draft.github} onClick={() => {
            if (draft.github) { update({ github: '' }); toggleRepo(false) }
            else toggleRepo(!repo)
          }}><FolderGit2 size={17}/><span>{draft.github ? '移除链接' : repo ? '收起' : '项目仓库'}</span></button>}
        {!compact && (longDraft || expanded) && <button type="button" aria-expanded={expanded}
          aria-label={expanded ? '收起输入框' : '展开输入框'} title={expanded ? '收起输入框' : '展开输入框'}
          onClick={() => { expand(!expanded); field.current?.focus() }}>
          {expanded ? <Minimize2 size={16}/> : <Maximize2 size={16}/>}
        </button>}
        <button className="career-send" type="submit" disabled={sendingBlocked} aria-label="发送">
          <ArrowUp size={19}/></button>
      </div>
    </form>
  </section>
}
