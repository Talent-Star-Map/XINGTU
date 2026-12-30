import { Component, Suspense, useDeferredValue, useEffect, useState, type ReactNode } from 'react'

function Loading() {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 100)
    return () => window.clearTimeout(timer)
  }, [])
  return visible ? <div role="status" className="xt-page-status xt-page-loading">正在打开页面…</div> : null
}

const loading = <Loading />

/** Let the next route replace the loading status as soon as its imports resolve.
 * Only defer the initial mount. Keep edits and input updates synchronous. */
function Opening({ children }: { children: ReactNode }) {
  const ready = useDeferredValue(true, false)
  return ready ? children : loading
}

/** Scope failures to one route. Never automatically reload over a draft in a sibling. */
export default class PageBoundary extends Component<{ children: ReactNode, workspace?: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (this.state.failed) {
      return (
        <section className="xt-page-status" role="alert">
          <h2>这个页面暂时无法打开</h2>
          <p>{this.props.workspace
            ? '可以切换到其他页面。重新加载前，请先保存其他页面中的修改。'
            : '请检查网络连接，然后重新加载。'}</p>
          <button type="button" onClick={() => window.location.reload()}>重新加载</button>
        </section>
      )
    }
    return (
      <Suspense fallback={loading}>
        {this.props.workspace ? <Opening>{this.props.children}</Opening> : this.props.children}
      </Suspense>
    )
  }
}
