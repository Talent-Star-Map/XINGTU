const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const directory = path.resolve(__dirname, '..')
const config = JSON.parse(fs.readFileSync(path.join(directory, 'sites.json'), 'utf8'))
const origin = 'http://127.0.0.1:15185'
const event = () => {
  const listeners = []
  return { addListener(callback) { listeners.push(callback) }, emit(...args) { listeners.forEach(f => f(...args)) } }
}
const tick = () => new Promise(resolve => setImmediate(resolve))
function worker() {
  const tabs = []
  const calls = { focus: [], created: [], notifications: [], ports: [] }
  const chrome = {
    runtime: {
      getURL: url => url, onMessage: event(), onStartup: event(),
      connectNative() {
        const port = { onMessage: event(), onDisconnect: event(), postMessage() {}, disconnect() { port.closed = true } }
        calls.ports.push(port)
        return port
      },
    },
    tabs: {
      onUpdated: event(), query: async () => [...tabs],
      sendMessage: async (id, state) => calls.notifications.push([id, state.available]),
      update: async id => calls.focus.push(id), create: async ({url}) => calls.created.push(url),
    },
    windows: { onRemoved: event(), getAll: async () => [], update: async () => {} },
    action: { onClicked: event() },
  }
  const context = vm.createContext({ chrome, fetch: async () => ({ json: async () => config }),
    URL, Promise, setTimeout(fn, ms) { return setTimeout(fn, ms).unref() }, clearTimeout })
  vm.runInContext(fs.readFileSync(path.join(directory, 'background.js'), 'utf8'), context)
  function ask(type='xingtu-page-ready', url=origin+'/') {
    return new Promise(resolve => chrome.runtime.onMessage.emit({type},{tab:{id:1,url},frameId:0},r=>resolve(r.available)))
  }
  return {tabs, chrome, calls, ask}
}

test('Opening the workspace leaves documents alone, including while they are active', async () => {
  const {tabs, chrome, calls, ask} = worker()
  tabs.push({id: 1, windowId: 7, url: origin+'/'})
  const ready = ask()
  await tick()
  calls.ports[0].onMessage.emit({type:'ready'})
  assert.equal(await ready,true)
  await tick()
  for (const route of ['share/one','print/two','resume-reader']) {
    tabs.unshift({id: 2, windowId: 8, url: origin+'/'+route, active: true})
    calls.ports[0].onMessage.emit({type:'open-star-map'})
    await tick()
    assert.equal(calls.focus.at(-1),1)
    tabs.shift()
  }
  tabs[0].url = origin+'/share/example'
  chrome.action.onClicked.emit()
  await tick()
  assert.equal(calls.created.length,1)
  assert.equal(calls.focus.length,3)
})

test('A late ready packet from the previous desktop cannot suppress the webpage', async () => {
  const {chrome, calls, ask} = worker()
  const first = ask()
  await tick()
  calls.ports[0].onDisconnect.emit()
  assert.equal(await first,false)
  calls.ports[0].onMessage.emit({type:'ready'})
  assert.equal(await ask('xingtu-page-status'),false)
  assert.equal(calls.ports.length,1)
  const second = ask()
  await tick()
  calls.ports[1].onMessage.emit({type:'ready'})
  assert.equal(await second,true)
  chrome.windows.onRemoved.emit(7)
  await tick()
  assert.equal(calls.ports[1].closed,true)
})

test('Only one handshake for simultaneous tabs and no background starts on status reads', async () => {
  const {calls, ask} = worker()
  assert.equal(await ask('xingtu-page-status'), false)
  assert.equal(await ask('xingtu-page-ready', origin+'/share/private'), false)
  assert.equal(calls.ports.length, 0)
  const both = [ask(), ask('xingtu-page-ready', origin+'/login/enterprise')]
  await tick()
  assert.equal(calls.ports.length, 1)
  calls.ports[0].onMessage.emit({type:'ready'})
  assert.deepEqual(await Promise.all(both), [true,true])
})

test('A missing host leaves the website usable and does not poison later attempts', async () => {
  const {chrome, ask, calls} = worker()
  const connect = chrome.runtime.connectNative
  chrome.runtime.connectNative = () => { throw new Error('unavailable') }
  assert.equal(await ask(),false)
  chrome.runtime.connectNative = connect
  const again = ask()
  await tick()
  calls.ports[0].onMessage.emit({type:'ready'})
  assert.equal(await again,true)
})

test('A late status reply cannot overwrite a more recent desktop handoff', async () => {
  const window = { addEventListener() {}, postMessage(message) { changes.push(message.available) } }
  window.top = window
  const changes = []
  let complete
  const chrome = {runtime:{ onMessage:event(), sendMessage(){ return new Promise(done=>{ complete = done }) } }}
  const context = vm.createContext({ chrome, window, location: new URL(origin), URL, Promise })
  vm.runInContext(fs.readFileSync(path.join(directory, 'content.js'), 'utf8'), context)
  chrome.runtime.onMessage.emit({type:'xingtu-desktop-state',available:true})
  complete({available:false})
  await tick()
  assert.deepEqual(changes,[true])
})
