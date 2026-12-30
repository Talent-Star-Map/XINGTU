import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, ArrowDown, Trash2, X } from 'lucide-react'
import ActionDialog from '../../ActionDialog'
import { isCompositionKey } from '../../../lib/textInput'

/** Only a direct list action requests focus. Autosave, undo and inactive panels leave it alone. */
function useListFocus() {
  const list = useRef<HTMLDivElement>(null)
  const target = useRef<{ index: number; selector: string } | null>(null)
  useLayoutEffect(() => {
    if (!target.current) return
    const { index, selector } = target.current
    target.current = null
    const item = list.current?.children[index]
    const node = item instanceof HTMLButtonElement ? item : item?.querySelector<HTMLElement>(selector)
    if (!node?.getClientRects().length) return
    node.focus({ preventScroll: true })
    node.scrollIntoView({ block: 'nearest', behavior: 'instant' })
  })
  return { list, afterChange: (index: number, selector = 'input,textarea,select') => {
    target.current = { index, selector }
  } }
}

export function RemoveEntry({ name, remove }: { name: string; remove: () => void }) {
  const [open, show] = useState(false)
  return <>
    <button type="button" className="editor-remove" aria-label={`删除${name}`} title={`删除${name}`} onClick={() => show(true)}>
      <Trash2 size={15} />
    </button>
    {open && createPortal(<ActionDialog label={`删除${name}`} onClose={() => show(false)}>
      <div className="cv-confirm">
        <h2>删除{name}？</h2>
        <p>其中的内容会一并移除。在本次编辑中，你可以通过工具栏撤销。</p>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => show(false)}>取消</button>
          <button type="button" data-action="delete" onClick={() => { show(false); remove() }}>确认删除</button>
        </div>
      </div>
    </ActionDialog>, document.body)}
  </>
}

interface ItemsProps<T> {
  name: string
  items: T[]
  blank: () => T
  onChange: (items: T[]) => void
  children: (item: T, change: (patch: Partial<T>) => void) => ReactNode
}

export function EditorItems<T extends { id: string }>({ name, items, blank, onChange, children }: ItemsProps<T>) {
  const { list, afterChange } = useListFocus()

  function move(i: number, offset: -1 | 1) {
    const j = i + offset
    if (j < 0 || j >= items.length) return
    const next = items.slice()
    ;[next[i], next[j]] = [next[j], next[i]]
    afterChange(j, '.editor-item-name')
    onChange(next)
  }

  return <div ref={list} className="space-y-3">
    {items.map((item, i) => {
      const label = name + ' ' + (i + 1)
      return <div key={item.id || i} role="group" aria-label={label} className="editor-item space-y-3">
        <div className="editor-item-tools">
          <span className="editor-item-name" tabIndex={-1}>{label}</span>
          {items.length > 1 && <>
            <button type="button" title={`上移${label}`} disabled={!i} onClick={() => move(i, -1)}><ArrowUp size={16}/></button>
            <button type="button" title={`下移${label}`} disabled={i === items.length - 1} onClick={() => move(i, 1)}><ArrowDown size={16}/></button>
          </>}
          <RemoveEntry name={label} remove={() => {
            afterChange(Math.max(0, Math.min(i, items.length - 2)), '.editor-item-name')
            onChange(items.filter((_, k) => k !== i))
          }}/>
        </div>
        {children(item, patch => onChange(items.map((row, k) => k === i ? { ...row, ...patch } : row)))}
      </div>
    })}
    <button type="button" className="editor-add w-full" onClick={() => {
      afterChange(items.length)
      onChange([...items, blank()])
    }}>+ 添加{name}</button>
  </div>
}

interface LinesProps {
  name: '技能' | '技术' | '亮点'
  values?: string[]
  onChange: (values: string[]) => void
}

export function EntryLines({ name, values = [], onChange }: LinesProps) {
  const { list, afterChange } = useListFocus()

  const [tooMany, setTooMany] = useState(false)
  function add() {
    const empty = values.findIndex(value => !String(value ?? '').trim())
    if (empty !== -1) {
      list.current?.children[empty]?.querySelector('input')?.focus()
      return
    }
    afterChange(values.length)
    onChange([...values, ''])
  }

  return <fieldset className="min-w-0">
    <legend className="mb-1 text-xs text-zinc-500">{name === '技术' ? '技术栈' : name}</legend>
    {tooMany && <p role="alert" className="text-sm">一次可粘贴 100 行。内容未改动，请分批粘贴。</p>}
    <div className="space-y-2" ref={list} onInput={() => { if (tooMany) setTooMany(false) }}>
      {values.map((value, i) => <div className="editor-line" key={i}>
        <input aria-label={name + ' ' + (i + 1)} placeholder={name === '亮点' ? '写下具体工作和结果' : '如 Python'}
          value={value ?? ''} onChange={e => onChange(values.map((v, k) => k === i ? e.target.value : v))}
          onKeyDown={e => {
            if (e.key !== 'Enter' || isCompositionKey(e.nativeEvent)) return
            e.preventDefault()
            if (e.repeat) return
            if (i + 1 < values.length) list.current?.children[i + 1]?.querySelector('input')?.focus()
            else add()
          }}
          onPaste={e => {
            const { selectionStart, selectionEnd } = e.currentTarget
            if (selectionStart !== 0 || selectionEnd !== e.currentTarget.value.length) return
            const rows = e.clipboardData.getData('text/plain').split(/\r\n?|\n/).map(v => v.trim()).filter(Boolean)
            if (rows.length <= 1) return
            e.preventDefault()
            setTooMany(rows.length > 100)
            if (rows.length > 100) return
            afterChange(i + rows.length - 1)
            onChange([...values.slice(0, i), ...rows, ...values.slice(i + 1)])
          }}/>
        <button type="button" className="editor-remove" title={`删除${name} ${i + 1}`} onClick={() => {
          afterChange(i)
          onChange(values.filter((_, k) => k !== i))
        }}><X size={16}/></button>
      </div>)}
      <button type="button" className="editor-add" onClick={add}>+ 添加{name}</button>
    </div>
  </fieldset>
}
