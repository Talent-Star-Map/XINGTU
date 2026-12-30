const config = fetch(chrome.runtime.getURL('sites.json')).then(r => r.json())
let connection = null
let siteOrigin = ''

function site(raw, sites) {
  try {
    const url = new URL(raw)
    if (!sites.origins.includes(url.origin)) return null
    const path = decodeURIComponent(url.pathname).replace(/\/+/g, '/')
    return /^\/(print|share|resume-reader)(\/|$)/i.test(path) ? null : url.origin
  } catch { return null }
}

async function starTabs() {
  const sites = await config
  const tabs = await chrome.tabs.query({ url: sites.origins.map(o => o + '/*') })
  return tabs.filter(tab => site(tab.url, sites))
}

async function broadcast() {
  const tabs = await starTabs()
  const state = { type: 'xingtu-desktop-state', available: connection?.ready === true }
  for (const tab of tabs) chrome.tabs.sendMessage(tab.id, state).catch(() => {})
}

async function openStarMap(tabs) {
  const active = tabs.find(t => t.active) || tabs.find(t => new URL(t.url).origin === siteOrigin) || tabs[0]
  if (active) {
    try {
      await chrome.tabs.update(active.id, { active: true })
      await chrome.windows.update(active.windowId, { focused: true })
      return
    } catch { /* Tab closed while the tray action was queued. */ }
  }
  await chrome.tabs.create({ url: siteOrigin ? siteOrigin + '/' : (await config).defaultSite })
}

function disconnect(current) {
  if (!current || connection !== current) return
  connection = null
  clearTimeout(current.timer)
  current.finish(false)
  try { current.port.disconnect() } catch { /* Already disconnected. */ }
  void broadcast()
}

function ensureNative(origin) {
  siteOrigin = origin
  if (connection) {
    const current = connection
    try { current.port.postMessage({ type: 'site-active', origin }) }
    catch { disconnect(current); return false }
    return current.result
  }

  // Every tab awaiting the same native handshake observes the same result.
  // Events from a replaced or timed-out port cannot take over a newer session.
  let port
  try { port = chrome.runtime.connectNative('com.xingtu.companion') }
  catch { return false }
  const current = { port, ready: false }
  current.result = new Promise(resolve => { current.finish = resolve })
  connection = current
  current.timer = setTimeout(() => disconnect(current), 12000)
  port.onMessage.addListener(message => {
    if (current !== connection) return
    if (message?.type === 'ready' && !current.ready) {
      clearTimeout(current.timer)
      current.ready = true
      current.finish(true)
      void broadcast()
    } else if (message?.type === 'open-star-map' && current.ready) {
      void starTabs().then(openStarMap)
    }
  })
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError
    disconnect(current)
  })
  try { port.postMessage({ type: 'connect', origin }) }
  catch { disconnect(current) }
  return current.result
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!['xingtu-page-ready', 'xingtu-page-status'].includes(message?.type) ||
      !sender.tab || sender.frameId !== 0) return false
  void config.then(sites => {
    const origin = site(sender.tab.url, sites)
    if (!origin) return false
    return message.type === 'xingtu-page-status' ? connection?.ready === true : ensureNative(origin)
  }).then(available => reply({ available }), () => reply({ available: false }))
  return true
})

chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (change.status !== 'complete' || !tab.url) return
  void config.then(sites => {
    const origin = site(tab.url, sites)
    if (origin) ensureNative(origin)
  })
})
chrome.windows.onRemoved.addListener(() => {
  const current = connection
  void chrome.windows.getAll({ windowTypes: ['normal'] }).then(windows => {
    if (!windows.length) disconnect(current)
  })
})
chrome.runtime.onStartup.addListener(() => {
  void starTabs().then(tabs => { if (tabs.length) ensureNative(new URL(tabs[0].url).origin) })
})
chrome.action.onClicked.addListener(() => {
  void starTabs().then(tabs => {
    if (tabs.length) ensureNative(new URL(tabs[0].url).origin)
    return openStarMap(tabs)
  })
})
