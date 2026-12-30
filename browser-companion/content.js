(() => {
  if (window.top !== window || /^\/(print|share|resume-reader)(\/|$)/i.test(location.pathname)) return
  let sequence = 0
  const notify = available => window.postMessage({ type: 'xingtu-desktop-state', available }, location.origin)
  async function ask(type) {
    const request = ++sequence
    try {
      const result = await chrome.runtime.sendMessage({ type })
      if (request === sequence) notify(result?.available === true)
    } catch {
      if (request === sequence) notify(false)
    }
  }
  chrome.runtime.onMessage.addListener(message => {
    if (message?.type === 'xingtu-desktop-state') {
      ++sequence
      notify(message.available === true)
    }
  })
  window.addEventListener('message', event => {
    if (event.source === window && event.origin === location.origin &&
        event.data?.type === 'xingtu-desktop-status-request') void ask('xingtu-page-status')
  })
  void ask('xingtu-page-ready')
})()
