/**
 * Contract tests for the browser half.
 *
 * There is no browser in this environment, so the bundle is executed against a
 * hand-written stand-in for the client runtime: the real `lib/client.js` runs,
 * registers into recording services, and the assertions check exactly what it
 * hands to the Host and to the shell. This catches API-shaped mistakes (wrong
 * service, wrong argument names, unparsable addresses) without a DOM.
 */

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const CLIENT = fileURLToPath(new URL('../lib/client.js', import.meta.url))

/** Cache-buster: every load must re-execute the bundle in a fresh module. */
let run = 0

/** What the host handoff route answers on the next call. */
let handoff = { status: 200, body: { ok: true, text: 'the answer', turn: 0 } }

/** What the host context route answers on the next call. */
let context = { status: 200, body: { ok: true, sessionId: 'session-parent' } }

/** What the host sync route answers, or a function of its URL. */
let sync = { status: 200, body: { ok: true, forkPoint: 3, turns: 1, entries: [{ turn: 1, seq: 4, text: 'main-line progress' }], cursor: 4, hasMore: false, text: 'main-line progress', truncated: false } }

/** Every handoff URL the bundle asked for. */
let handoffs = []

/** Every request the bundle made, with its init. */
let requests = []

/** localStorage entries the next load should find already written. */
let seedStorage = undefined

/** Hook calls the fake React saw since the last reset, in order. */
let hookCalls = []

/**
 * A DOM element double that records listeners and children.
 *
 * The bundle is a browser script, so the selection widget needs a document to
 * build itself in. This stands in for the little of `Document`/`Element` it
 * touches, and lets a test fire the listener the real page would fire.
 *
 * @returns {object} element double.
 */
function createElementStub() {
  const element = {
    dataset: {},
    style: {},
    attributes: {},
    listeners: {},
    children: [],
    className: '',
    textContent: '',
    hidden: false,
    disabled: false,
    offsetWidth: 96,
    offsetHeight: 28,
    nodeType: 1,
    setAttribute(name, value) {
      this.attributes[name] = String(value)
    },
    append(...nodes) {
      this.children.push(...nodes)
    },
    addEventListener(type, handler) {
      this.listeners[type] = [...(this.listeners[type] ?? []), handler]
    },
    removeEventListener(type, handler) {
      this.listeners[type] = (this.listeners[type] ?? []).filter((candidate) => candidate !== handler)
    },
    remove() {},
    focus() {
      if (this.ownerDocument !== undefined) this.ownerDocument.activeElement = this
    },
    contains() {
      return false
    },
    fire(type, event) {
      for (const handler of this.listeners[type] ?? []) handler(event)
    },
  }
  return element
}

/**
 * Reset the browser-ish globals a fresh load installs.
 * @returns {{storage: Map<string, string>}} the shared localStorage backing map.
 */
function installBrowserStubs() {
  const storage = new Map()
  globalThis.localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
  }
  handoffs = []
  requests = []
  sync = { status: 200, body: { ok: true, forkPoint: 3, turns: 1, entries: [{ turn: 1, seq: 4, text: 'main-line progress' }], cursor: 4, hasMore: false, text: 'main-line progress', truncated: false } }
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    requests.push({ url: target, init })
    if (target.startsWith('/side-chat/handoff')) handoffs.push(target)
    const reply =
      target.startsWith('/side-chat/context') ? context
        : target.startsWith('/side-chat/sync')
          ? typeof sync === 'function' ? sync(target) : sync
          : typeof handoff === 'function' ? handoff() : handoff
    return {
      ok: reply.status < 400,
      status: reply.status,
      async text() {
        return reply.body === undefined ? '' : JSON.stringify(reply.body)
      },
    }
  }
  return { storage }
}

/**
 * Load the bundle and return its plugin exports.
 * @returns {Promise<{apply: Function, inject: string[], loads: object[], ctx: object}>}
 */
async function loadPlugin() {
  const source = await readFile(CLIENT, 'utf8')
  const loads = []
  const { storage } = installBrowserStubs()
  if (seedStorage !== undefined) {
    for (const [key, value] of Object.entries(seedStorage)) storage.set(key, value)
    seedStorage = undefined
  }
  globalThis.window = { __ModuleLoader__: { load: (definition) => loads.push(definition) } }
  const body = createElementStub()
  const documentStub = Object.assign(createElementStub(), {
    getElementById: () => null,
    createElement: () => {
      const element = createElementStub()
      element.ownerDocument = documentStub
      return element
    },
    head: createElementStub(),
    body,
    activeElement: body,
  })
  body.ownerDocument = documentStub
  documentStub.head.ownerDocument = documentStub
  globalThis.document = documentStub
  globalThis.innerWidth = 1280
  globalThis.innerHeight = 800
  globalThis.getSelection = () => undefined
  run += 1
  await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(source)}#${run}`)

  assert.equal(loads.length, 1, 'bundle must register exactly one module')
  const [definition] = loads
  const react = {
    useState: (value) => {
      hookCalls.push('useState')
      return [value, () => {}]
    },
    useCallback: (fn) => {
      hookCalls.push('useCallback')
      return fn
    },
    useEffect: (effect) => {
      hookCalls.push('useEffect')
      return effect()
    },
    useSyncExternalStore: (_subscribe, read) => {
      hookCalls.push('useSyncExternalStore')
      return read()
    },
    createElement: () => null,
  }
  const jsxRuntime = {
    jsx: (type, props) => ({ type, props }),
    jsxs: (type, props) => ({ type, props }),
    Fragment: 'Fragment',
  }
  const registry = {
    react,
    'react/jsx-runtime': jsxRuntime,
  }
  const plugin = definition.factory((name) => {
    assert.ok(name in registry, `bundle required unknown module "${name}"`)
    return registry[name]
  })

  const state = createContext()
  plugin.apply(state.ctx)
  return { ...plugin, loads, ctx: state, storage }
}

/**
 * Recording stand-in for the client root context.
 * @returns {object} fake ctx.
 */
function createContext() {
  const calls = {
    fork: [],
    create: [],
    openResource: [],
    retain: [],
    release: [],
    binding: [],
    draft: [],
    prompt: [],
    tabsIn: [],
    focus: [],
    rename: [],
    archive: [],
    sessionsSnapshot: 0,
  }
  const state = {
    calls,
    resources: undefined,
    tab: undefined,
    slots: [],
    closeHandlers: {},
    dictionaries: undefined,
    styleMounted: false,
    services: {},
    bindings: {},
    summaries: {},
    sessionsSnapshot: undefined,
    archivedSessionIds: [],
    draftResult: 'applied',
    mountedSession: undefined,
    openTabs: [],
    activeTab: undefined,
    forkOpenedTabs: false,
    promptResult: { ok: true, value: { accepted: true } },
  }
  let nextId = 0
  const ctx = {
    effect(fn, _label) {
      return fn()
    },
    get(name) {
      return state.services[name]
    },
    locale: {
      register(namespace, dictionaries) {
        state.dictionaries = { namespace, dictionaries }
        return () => {}
      },
      bind() {
        return (key, params) => (params === undefined ? key : `${key}:${JSON.stringify(params)}`)
      },
    },
    resources: {
      register(provider) {
        state.resources = provider
        return () => {}
      },
    },
    sidebarRightTabs: {
      register(definition) {
        state.tab = definition
        return () => {}
      },
    },
    sidebarRight: {
      openResource(address, options) {
        calls.openResource.push({ address, options })
      },
      mounted: {
        getSnapshot: () => state.mountedSession,
      },
      tabsIn(sessionId) {
        calls.tabsIn.push(sessionId)
        return state.openTabs
      },
      active: () => state.activeTab,
      focus(tabId) {
        calls.focus.push(tabId)
      },
      registerCloseHandler(kind, handler) {
        state.closeHandlers[kind] = handler
        return () => {}
      },
    },
    uiWorkspace: {
      async archiveSession(sessionId, options) {
        calls.archive.push({ sessionId, options })
      },
    },
    workspaces: {
      list: {
        getSnapshot: () => ({ archivedSessionIds: state.archivedSessionIds }),
      },
    },
    slots: {
      inject(name, factory) {
        return factory()
      },
      register(definition, component) {
        state.slots.push({ definition, component })
        return () => {}
      },
    },
    sessions: {
      list: {
        getSnapshot: () => {
          calls.sessionsSnapshot += 1
          return state.sessionsSnapshot ?? (state.sessionsSnapshot = { byId: state.summaries })
        },
        subscribe: () => () => {},
      },
      async fork(options) {
        calls.fork.push(options)
        nextId += 1
        const childId = `session-child-${nextId}`
        if (state.forkOpenedTabs) {
          state.openTabs = [
            ...state.openTabs,
            {
              id: `tab-${nextId}`,
              kind: 'sidechat',
              contentId: `dsh-resource://sidechat/session/${childId}?parent=${options.sessionId}&at=${options.atSeq}`,
            },
          ]
        }
        return childId
      },
      async create(options) {
        calls.create.push(options)
        nextId += 1
        return `session-blank-${nextId}`
      },
      retain(target, options) {
        calls.retain.push({ target, options })
        return {
          sessionId: target,
          release() {
            calls.release.push(target)
          },
        }
      },
      binding(id) {
        calls.binding.push(id)
        return state.bindings[id]
      },
      async using(target, options, operation) {
        return operation({
          sessionId: target,
          options,
          binding: {
            session: {
              async prompt(content, mode) {
                calls.prompt.push({ target, content, mode })
                return state.promptResult
              },
              async rename(title) {
                calls.rename.push({ sessionId: target, title })
                return { ok: true, value: { title, seq: 1 } }
              },
            },
          },
        })
      },
    },
  }
  state.ctx = ctx
  return state
}

/**
 * Install a stand-in `conversation` service whose draft accepts (or refuses) text.
 * @param {object} state - fake context state.
 * @returns {object} the recording draft sink.
 */
function installConversation(state) {
  const sink = { drafts: [], notices: [] }
  state.services.conversation = {
    input: {
      for() {
        return {
          notify(level, text) {
            sink.notices.push({ level, text })
          },
        }
      },
      requestDraftInitialization(binding, options) {
        sink.drafts.push({ binding, options })
        return state.draftResult
      },
    },
  }
  return sink
}

/**
 * The turn-footer registration the plugin made.
 * @param {object} state - fake context state.
 * @returns {object} slot registration.
 */
function turnTail(state) {
  const entry = state.slots.find(
    (slot) => slot.definition.name === 'conversation.chat.turnTail',
  )
  assert.ok(entry, 'expected a conversation.chat.turnTail registration')
  return entry.definition
}

test('registers one resource protocol, one tab kind, and one turn-footer entry', async () => {
  const { apply: _apply, inject, ctx } = await loadPlugin()
  const state = ctx

  assert.equal(state.resources.protocol, 'sidechat')
  assert.equal(state.tab.kind, 'sidechat')
  assert.equal(state.tab.priority, 'extension', 'third-party tab types use the extension band')
  assert.deepEqual(state.tab.patterns, ['dsh-resource://sidechat/session/**'])
  assert.equal(state.dictionaries.namespace, 'sideChat')
  assert.ok(inject.includes('sidebarRight'))
  assert.ok(inject.includes('sessions'))

  const definitions = state.slots.map((slot) => slot.definition.name)
  assert.deepEqual(definitions.sort(), [
    'conversation.chat.turnTail',
    'conversation.composer.dock',
    'conversation.session.header.actions',
    'sidebar.right.pane.tab',
    'sidebar.right.pane.tab.title',
    'sidebar.right.tab.guide.entry',
    'sidechat.conversation',
  ])

  const pane = state.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  assert.equal(pane.definition.key, 'dsh-side-chat')
  assert.deepEqual(pane.definition.children, {
    'sidechat.conversation': { kind: 'single', scope: 'session' },
  })

  const title = state.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab.title')
  assert.equal(title.definition.key, 'dsh-side-chat', 'the chip dispatches by the same key')
  assert.equal(title.definition.inject().sessions, state.ctx.sessions)
})

/** Wait until a new editable review card appears beyond the cards already present. */
async function waitForReview(previous = 0) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const reviews = globalThis.document.body.children.filter((element) =>
      element.className.startsWith('dsc-dialog dsc-review') &&
      typeof element.children?.[0]?.textContent === 'string' &&
      element.children[0].textContent !== 'action.carryDraftOccupied' &&
      element.children?.some((child) => child.className === 'dsc-dialog-actions')
    )
    const review = reviews.length > previous ? reviews.at(-1) : undefined
    if (review !== undefined) return review
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('review card did not appear')
}

/** Wait until the second confirmation for replacing an occupied draft appears. */
async function waitForReplacementConfirmation() {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const review = globalThis.document.body.children.find((element) =>
      element.className.startsWith('dsc-dialog dsc-review') && element.children?.[0]?.textContent === 'action.carryDraftOccupied'
    )
    if (review !== undefined) return review
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('replacement confirmation did not appear')
}

/** Let the queued selection scan run. */
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 5))
}

/**
 * Answer the first handoff with the answer that was already there, and every
 * later one with what the summarise turn wrote.
 *
 * The carry-back reads once before asking for a summary and then polls, so a
 * fixed response would look like "nothing changed" and the poll would run to its
 * timeout.
 *
 * @param {string} before - the answer already on disk.
 * @param {string} after - the summary the side chat produces.
 * @returns {() => object} handoff responder.
 */
function handoffThen(before, after) {
  let reads = 0
  const first = typeof before === 'string' ? { text: before, turn: 1 } : before
  const latest = typeof after === 'string' ? { text: after, turn: 2 } : after
  return () => {
    reads += 1
    return {
      status: 200,
      body: {
        ok: true,
        text: reads === 1 ? first.text : latest.text,
        turn: reads === 1 ? first.turn : latest.turn,
      },
    }
  }
}

/**
 * Pretend the page has text highlighted.
 * @param {{insideSideChat?: boolean}} options - where the selection sits.
 */
function selectText(options = {}) {
  globalThis.getSelection = () => ({
    isCollapsed: false,
    toString: () => '  pick this passage  ',
    anchorNode: {
      nodeType: 3,
      parentElement: { closest: () => (options.insideSideChat === true ? {} : null) },
    },
    getRangeAt: () => ({
      getBoundingClientRect: () => ({ right: 200, bottom: 120, top: 100, left: 50, width: 150, height: 20 }),
    }),
  })
}

test('the selection widget shows up over text, and not over a side chat', async () => {
  const { ctx } = await loadPlugin()
  const widget = globalThis.document.body.children[0]
  assert.equal(widget.className, 'dsc-selection')
  assert.equal(widget.hidden, true, 'nothing is selected yet')

  selectText()
  globalThis.document.fire('selectionchange')
  await settle()
  assert.equal(widget.hidden, false)

  selectText({ insideSideChat: true })
  globalThis.document.fire('selectionchange')
  await settle()
  assert.equal(widget.hidden, true, 'a side chat does not offer to quote itself')
})

test('the widget leaves again when the selection is dropped', async () => {
  const { ctx } = await loadPlugin()
  const widget = globalThis.document.body.children[0]
  assert.equal(widget.style.display, 'none', 'display is what the browser obeys')

  selectText()
  globalThis.document.fire('selectionchange')
  await settle()
  assert.equal(widget.style.display, 'inline-flex')

  // Clicking somewhere harmless collapses the selection to nothing.
  globalThis.getSelection = () => ({ isCollapsed: true, toString: () => '' })
  globalThis.document.fire('selectionchange')
  await settle()
  assert.equal(widget.hidden, true)
  assert.equal(widget.style.display, 'none', 'the attribute alone would leave it on screen')
})

test('the stylesheet hides the widget even without the inline display', async () => {
  await loadPlugin()
  const rule = globalThis.document.head.children.find(
    (element) => element.id === 'dsh-side-chat-styles',
  )
  assert.ok(rule !== undefined, 'styles are mounted')
  assert.match(rule.textContent, /\.dsc-selection\[hidden\] \{\s*display: none;?\s*\}/)
})

test('the comparison toolbar wraps instead of overflowing a narrow sidebar', async () => {
  await loadPlugin()
  const style = globalThis.document.head.children.find((element) => element.id === 'dsh-side-chat-styles')
  assert.ok(style !== undefined, 'styles are mounted')
  assert.match(style.textContent, /\.dsc-tab-toolbar \{[\s\S]*?flex-wrap: wrap;[\s\S]*?\}/)
})
test('a highlighted passage lands in the open side chat composer', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  state_mounted(ctx, 'session-parent')
  ctx.openTabs = [
    {
      id: 'tab-1',
      kind: 'sidechat',
      contentId: 'dsh-resource://sidechat/session/session-child-1?parent=session-parent&at=7',
    },
  ]
  ctx.activeTab = { id: 'tab-1' }
  ctx.bindings['session-child-1'] = { sessionId: 'session-child-1' }

  selectText()
  globalThis.document.fire('selectionchange')
  await settle()
  globalThis.document.body.children[0].fire('click', { preventDefault() {} })
  await settle()

  assert.deepEqual(ctx.calls.fork, [], 'an open side chat is reused, not forked again')
  assert.deepEqual(ctx.calls.focus, ['tab-1'])
  assert.equal(sink.drafts.length, 1)
  assert.deepEqual(sink.drafts[0].options, {
    prompt: `selection.prompt\n\npick this passage`,
    clearPreviousDraft: false,
  })
})

test('without an open side chat the passage starts one at the latest turn', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  state_mounted(ctx, 'session-parent')
  ctx.bindings['session-child-1'] = { sessionId: 'session-child-1' }

  selectText()
  globalThis.document.fire('selectionchange')
  await settle()
  globalThis.document.body.children[0].fire('click', { preventDefault() {} })
  await settle()

  assert.deepEqual(ctx.calls.fork, [{ sessionId: 'session-parent', increaseTitle: false }])
  const [{ address }] = ctx.calls.openResource
  assert.equal(address, 'dsh-resource://sidechat/session/session-child-1?parent=session-parent')
  assert.equal(sink.drafts.length, 1)
  assert.equal(sink.drafts[0].options.prompt, `selection.prompt\n\npick this passage`)
})

/**
 * Point the sidebar at one on-screen session.
 * @param {object} ctx - fake context.
 * @param {string} sessionId - session the user is looking at.
 */
function state_mounted(ctx, sessionId) {
  ctx.mountedSession = sessionId
}

test('accepts only its own addresses', async () => {
  const { ctx } = await loadPlugin()
  const { canOpen } = ctx.tab
  assert.equal(canOpen('dsh-resource://sidechat/session/session-a?parent=session-p&at=12'), true)
  // A side chat started from a selection has no fork point, so `at` is optional.
  assert.equal(canOpen('dsh-resource://sidechat/session/session-a?parent=session-p'), true)
  assert.equal(canOpen('dsh-resource://sidechat/session/session-a?parent=session-p&at=abc'), false)
  // A blank side chat is a plain session with nothing to come back from.
  assert.equal(canOpen('dsh-resource://sidechat/session/session-a'), true)
  assert.equal(canOpen('dsh-resource://subagentchat/session/session-a?parent=session-p&mode=x'), false)
  assert.equal(canOpen('dsh-resource://sidechat/turn/session-a?parent=session-p&at=1'), false)
  assert.equal(canOpen('https://example.com/sidechat/session/a?parent=p&at=1'), false)
  assert.equal(canOpen('not a url'), false)
})

test('the sidebar guide offers a branch and a blank side chat', async () => {
  const { ctx } = await loadPlugin()

  assert.deepEqual(
    ctx.tab.guide.map((entry) => entry.id),
    ['branch', 'comparison', 'blank'],
  )

  const guide = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.tab.guide.entry')
  assert.equal(guide.definition.key, 'dsh-side-chat')
  ctx.summaries['session-parent'] = { cwd: 'D:/work' }
  const injected = guide.definition.inject('session-parent')

  const blank = await injected.openBlank()
  await settle()

  assert.deepEqual(ctx.calls.create, [{ cwd: 'D:/work' }], 'a blank chat starts where the user is')
  assert.equal(
    ctx.calls.openResource.at(-1).address,
    `dsh-resource://sidechat/session/${encodeURIComponent(blank)}`,
    'no parent means no carry-back, which is the point',
  )
  assert.match(ctx.calls.rename.at(-1).title, /^chat.prefix\d{2}-\d{2} \d{2}:\d{2}$/)
})

test('the guide can fork the same turn into a second pane', async () => {
  const { ctx } = await loadPlugin()
  const guide = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.tab.guide.entry')
  const injected = guide.definition.inject('session-parent')

  const childId = await injected.openCompare(42)
  await settle()

  assert.deepEqual(ctx.calls.fork, [
    { sessionId: 'session-parent', atSeq: 42, increaseTitle: false },
  ])
  assert.equal(
    ctx.calls.openResource.at(-1).address,
    `dsh-resource://sidechat/session/${encodeURIComponent(childId)}?parent=session-parent&at=42`,
  )
  assert.deepEqual(
    ctx.calls.openResource.at(-1).options,
    { preferNewPane: true },
    'comparison asks the sidebar to split when its own width and pane budget allow it',
  )
})

test('the guide lists only reopenable children of the current main line', async () => {
  const { ctx: state } = await loadPlugin()
  const guide = state.slots.find((slot) => slot.definition.name === 'sidebar.right.tab.guide.entry')
  state.summaries['session-child-1'] = { displayTitle: '侧聊 · 第一项', parentId: 'session-parent', running: false }
  state.summaries['session-child-2'] = { displayTitle: '已归档', parentId: 'session-parent', running: false }
  state.summaries['session-child-3'] = { displayTitle: '另一个主线', parentId: 'session-other', running: false }
  state.summaries['session-child-4'] = { displayTitle: '子代理', parentId: 'session-parent', origin: 'subagent', running: false }
  state.archivedSessionIds = ['session-child-2']
  const injected = guide.definition.inject('session-parent')
  assert.deepEqual(injected.history.map((item) => item.sessionId), ['session-child-1'])
  injected.openHistory(injected.history[0])
  assert.equal(state.calls.openResource.at(-1).address, 'dsh-resource://sidechat/session/session-child-1?parent=session-parent')
})


test('a pending user question opens a seeded discussion side chat without answering it', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  ctx.bindings['session-child-1'] = { sessionId: 'session-child-1' }
  const action = ctx.slots.find((slot) => slot.definition.name === 'conversation.session.header.actions')
  const injected = action.definition.inject('session-parent')
  const pending = {
    key: 'question:session-parent:call-1',
    kind: 'question',
    sessionId: 'session-parent',
    questions: [
      {
        id: 'storage',
        header: '存储',
        question: '用 JSON 还是 SQLite？',
        detail: '当前数据量很小，但以后可能并发写入。',
        options: [
          { label: 'JSON', description: '实现简单，迁移成本低' },
          { label: 'SQLite', description: '并发和查询更稳，但依赖原生模块' },
        ],
      },
    ],
  }

  const childId = await injected.discuss('session-parent', pending)
  assert.equal(childId, 'session-child-1')
  assert.deepEqual(ctx.calls.fork, [{ sessionId: 'session-parent', increaseTitle: false }])
  assert.equal(sink.drafts.length, 1)
  const prompt = sink.drafts[0].options.prompt
  assert.match(prompt, /用 JSON 还是 SQLite/)
  assert.match(prompt, /当前数据量很小/)
  assert.match(prompt, /JSON: 实现简单/)
  assert.match(prompt, /SQLite: 并发和查询更稳/)
  assert.match(prompt, /question\.promptAsk/)
  assert.equal(ctx.calls.prompt.length, 0, 'the pending question is not answered or sent automatically')

  assert.equal(await injected.discuss('session-parent', pending), childId)
  assert.equal(ctx.calls.fork.length, 1, 'the same pending question reuses its discussion side chat')
  assert.equal(sink.drafts.length, 1, 'reopening does not duplicate the seeded draft')
})

test('the question discussion action is visible only while a question is pending', async () => {
  const { ctx } = await loadPlugin()
  const action = ctx.slots.find((slot) => slot.definition.name === 'conversation.session.header.actions')
  const status = (pending) => (selector) => selector(new Map([['session-parent', { pendingInteraction: pending }]]))
  const pending = {
    key: 'question:session-parent:call-1',
    kind: 'question',
    sessionId: 'session-parent',
    questions: [{ id: 'q', question: '选哪一个？', options: [{ label: 'A' }, { label: 'B' }] }],
  }
  let discussed
  const button = action.component({
    sessionId: 'session-parent',
    useSessionStatus: status(pending),
    discuss: async (sessionId, question) => { discussed = { sessionId, question } },
    t: (key) => key,
  })
  assert.equal(button.props.className, 'dsc-question-action')
  assert.equal(button.props.children[1].props.children, 'question.discuss')
  await button.props.onClick({ preventDefault() {}, stopPropagation() {} })
  assert.deepEqual(discussed, { sessionId: 'session-parent', question: pending })

  assert.equal(action.component({
    sessionId: 'session-parent',
    useSessionStatus: status(undefined),
    discuss: async () => {},
    t: (key) => key,
  }), null)
})

test('the guide capsule tells its three questions apart', async () => {
  const { ctx } = await loadPlugin()
  const guide = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.tab.guide.entry')
  const { component } = guide

  const branch = component({ t: (key) => key, entryId: 'branch', title: 'branch', description: 'follow' })
  const compare = component({ t: (key) => key, entryId: 'comparison', title: 'compare', description: 'two panes' })
  const blank = component({ t: (key) => key, entryId: 'blank', title: 'blank', description: 'nothing' })

  assert.equal(branch.props['data-sidebar-right-guide-entry'], 'sidechat')
  assert.equal(compare.props['data-sidebar-right-guide-entry'], 'sidechat-compare')
  assert.equal(blank.props['data-sidebar-right-guide-entry'], 'sidechat-blank')
})

test('a failed action leaves a readable status and waits for an explicit retry', async () => {
  const { ctx } = await loadPlugin()
  let attempts = 0
  const guide = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.tab.guide.entry')
  const entry = guide.component({
    t: (key) => key,
    entryId: 'branch',
    title: 'branch',
    description: 'follow the main line',
    openNew: async () => {
      attempts += 1
      throw new Error('fork offline')
    },
  })

  await entry.props.onClick()
  const statuses = globalThis.document.body.children.filter((child) => child.className === 'dsc-action-status')
  assert.equal(statuses.length, 1)
  const status = statuses[0]
  assert.equal(status.attributes.role, 'alert')
  assert.equal(status.attributes['data-dsc-own'], '')
  assert.match(status.children[1].textContent, /action\.openFailed/)
  assert.match(status.children[1].textContent, /fork offline/)
  assert.equal(attempts, 1, 'showing the error must not retry by itself')

  const retry = status.children[2].children.find((button) => button.textContent === 'status.retry')
  assert.ok(retry, 'the status offers an explicit retry')
  retry.fire('click', {})
  await settle()
  assert.equal(attempts, 2)
  assert.ok(
    globalThis.document.body.children.filter((child) => child.className === 'dsc-action-status').length > 1,
    'a failed retry reports the new failure instead of disappearing',
  )
})

test('shift-clicking a turn opens the comparison in the second pane', async () => {
  const { ctx } = await loadPlugin()
  const injected = turnTail(ctx).inject('session-parent')

  const childId = await injected.run(42, { compare: true })
  await settle()

  assert.deepEqual(ctx.calls.fork, [
    { sessionId: 'session-parent', atSeq: 42, increaseTitle: false },
  ])
  assert.equal(
    ctx.calls.openResource.at(-1).address,
    `dsh-resource://sidechat/session/${encodeURIComponent(childId)}?parent=session-parent&at=42`,
  )
  assert.deepEqual(ctx.calls.openResource.at(-1).options, { preferNewPane: true })
})

test('forking a turn opens a sidebar resource and never a workspace session', async () => {
  const { ctx } = await loadPlugin()
  const definition = turnTail(ctx)

  const injected = definition.inject('session-parent')
  assert.equal(injected.mode, 'open')
  assert.equal(typeof injected.run, 'function')

  const childId = await injected.run(42, { compare: false })

  assert.deepEqual(ctx.calls.fork, [
    { sessionId: 'session-parent', atSeq: 42, increaseTitle: false },
  ])
  assert.equal(ctx.calls.openResource.length, 1)
  const [{ address }] = ctx.calls.openResource
  assert.equal(
    address,
    `dsh-resource://sidechat/session/${encodeURIComponent(childId)}?parent=session-parent&at=42`,
  )
  assert.equal(childId, 'session-child-1')
})

test('carry-back quotes only the highlighted passage when there is one', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }

  const childId = await turnTail(ctx).inject('session-parent').run(5)
  handoff = { status: 200, body: { ok: true, text: 'a long answer\nwith several lines', turn: 0 } }
  globalThis.getSelection = () => ({
    toString: () => '  with several lines  ',
    anchorNode: { nodeType: 1, closest: () => ({}) },
  })

  try {
    const pending = turnTail(ctx).inject(childId).run(0)
    const review = await waitForReview()
    review.children[6].children[2].fire('click', {})
    assert.equal(await pending, 'drafted')
    assert.equal(
      sink.drafts[0].options.prompt,
      '侧聊里引用的内容：\n\nwith several lines',
    )
    assert.doesNotMatch(sink.drafts[0].options.prompt, /a long answer/)
  } finally {
    delete globalThis.getSelection
  }
})

test('carry-back ignores a selection made outside the side chat', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }

  const childId = await turnTail(ctx).inject('session-parent').run(5)
  handoff = handoffThen('the whole answer', 'a short summary')
  globalThis.getSelection = () => ({
    toString: () => 'unrelated main-line text',
    anchorNode: { nodeType: 1, closest: () => null },
  })

  try {
    const pending = turnTail(ctx).inject(childId).run(0)
    const review = await waitForReview()
    review.children[6].children[2].fire('click', {})
    assert.equal(await pending, 'drafted')
    assert.equal(sink.drafts[0].options.prompt, `侧聊的结论：\n\na short summary`)
    assert.doesNotMatch(sink.drafts[0].options.prompt, /unrelated main-line text/)
  } finally {
    delete globalThis.getSelection
  }
})

test('carry-back summarises the side chat before carrying it', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }

  const childId = await turnTail(ctx).inject('session-parent').run(5)
  handoff = handoffThen('the whole answer', 'a short summary')
  globalThis.getSelection = () => ({ toString: () => '   ' })

  try {
    const pending = turnTail(ctx).inject(childId).run(0)
    const review = await waitForReview()
    review.children[6].children[2].fire('click', {})
    assert.equal(await pending, 'drafted')
    assert.equal(sink.drafts[0].options.prompt, '侧聊的结论：\n\na short summary')
    assert.equal(ctx.calls.prompt.length, 1, 'the side chat is asked for a summary first')
    assert.equal(ctx.calls.prompt[0].target, childId)
    assert.deepEqual(ctx.calls.prompt[0].content, [
      { type: 'text', text: 'carry.summaryPrompt' },
    ])
  } finally {
    delete globalThis.getSelection
  }
})

test('carry-back rejects an older answer that merely changed on disk', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }

  const childId = await turnTail(ctx).inject('session-parent').run(3)
  handoff = handoffThen({ text: 'old answer', turn: 4 }, { text: 'unrelated old answer', turn: 4 })

  const originalNow = Date.now
  let now = 0
  Date.now = () => now
  const originalSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = (callback) => {
    now += 121000
    callback()
    return 0
  }

  try {
    await assert.rejects(turnTail(ctx).inject(childId).run(0), /action.carryTimedOut/)
    assert.equal(sink.drafts.length, 0)
  } finally {
    Date.now = originalNow
    globalThis.setTimeout = originalSetTimeout
  }
})

test('carry-back accepts a summary from a newer turn', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }

  const childId = await turnTail(ctx).inject('session-parent').run(3)
  handoff = handoffThen({ text: 'old answer', turn: 4 }, { text: 'fresh summary', turn: 5 })

  const pending = turnTail(ctx).inject(childId).run(0)
  const review = await waitForReview()
  review.children[6].children[2].fire('click', {})
  assert.equal(await pending, 'drafted')
  assert.equal(sink.drafts[0].options.prompt, '侧聊的结论：\n\nfresh summary')
})

test('a side chat with a null fork point survives a reload', async () => {
  const first = await loadPlugin()
  first.storage.set('dsh.side-chat.v1', JSON.stringify({
    'session-child-1': { parentSessionId: 'session-parent', atSeq: null },
  }))

  seedStorage = { 'dsh.side-chat.v1': first.storage.get('dsh.side-chat.v1') }
  const reloaded = await loadPlugin()
  assert.equal(turnTail(reloaded.ctx).inject('session-child-1').mode, 'carry')
})

test('a 0.2 origin map remains readable when 0.3 adds comparison state', async () => {
  seedStorage = {
    'dsh.side-chat.v1': JSON.stringify({
      'session-old-child': { parentSessionId: 'session-old-parent', atSeq: 42 },
      'session-old-latest': { parentSessionId: 'session-old-parent', atSeq: null },
    }),
  }
  const { ctx } = await loadPlugin()
  assert.equal(turnTail(ctx).inject('session-old-child').mode, 'carry')
  assert.equal(turnTail(ctx).inject('session-old-latest').mode, 'carry')
  assert.equal(turnTail(ctx).inject('session-unrelated').mode, 'open')
})
test('a side chat offers carry-back from its own turns, across a reload', async () => {
  const first = await loadPlugin()
  const childId = await turnTail(first.ctx).inject('session-parent').run(7)
  assert.equal(turnTail(first.ctx).inject(childId).mode, 'carry')

  // A page reload rebuilds the plugin from storage alone.
  seedStorage = { 'dsh.side-chat.v1': first.storage.get('dsh.side-chat.v1') }
  const reloaded = await loadPlugin()
  const injected = turnTail(reloaded.ctx).inject(childId)
  assert.equal(injected.mode, 'carry')
  assert.equal(turnTail(reloaded.ctx).inject('session-unrelated').mode, 'open')
})

test('carry-back reviews the summary before putting it in the main composer', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }
  const childId = await turnTail(ctx).inject('session-parent').run(3)
  handoff = handoffThen('old answer', 'new conclusion')
  const pending = turnTail(ctx).inject(childId).run(0)
  const review = await waitForReview()
  review.children[6].children[2].fire('click', {})
  assert.equal(await pending, 'drafted')
  assert.equal(sink.drafts.length, 1)
  assert.equal(sink.drafts[0].options.prompt, `侧聊的结论：\n\nnew conclusion`)
})


test('carry-back can cancel a review without touching the main line', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }
  const childId = await turnTail(ctx).inject('session-parent').run(3)
  handoff = handoffThen('old answer', 'new conclusion')
  const pending = turnTail(ctx).inject(childId).run(0)
  const review = await waitForReview()
  review.children[6].children[0].fire('click', {})
  assert.equal(await pending, 'cancelled')
  assert.equal(sink.drafts.length, 0)
})


test('escape cancels the carry review', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }
  const childId = await turnTail(ctx).inject('session-parent').run(3)
  handoff = handoffThen('old answer', 'new conclusion')
  const pending = turnTail(ctx).inject(childId).run(0)
  await waitForReview()
  globalThis.document.fire('keydown', { key: 'Escape', stopPropagation() {} })
  assert.equal(await pending, 'cancelled')
  assert.equal(sink.drafts.length, 0)
})

test('carry-back writes the edited review text', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }
  const childId = await turnTail(ctx).inject('session-parent').run(3)
  handoff = handoffThen('old answer', 'new conclusion')
  const pending = turnTail(ctx).inject(childId).run(0)
  const review = await waitForReview()
  review.children[4].value = 'edited conclusion'
  review.children[6].children[2].fire('click', {})
  assert.equal(await pending, 'drafted')
  assert.equal(sink.drafts[0].options.prompt, 'edited conclusion')
})


test('the review can switch from the summary to the original answer', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }
  const childId = await turnTail(ctx).inject('session-parent').run(3)
  handoff = handoffThen('old answer', 'new conclusion')
  const pending = turnTail(ctx).inject(childId).run(0)
  const review = await waitForReview()
  const sources = review.children[2]
  assert.equal(sources.children.length, 2)
  sources.children[1].fire('click', {})
  review.children[6].children[2].fire('click', {})
  assert.equal(await pending, 'drafted')
  assert.equal(sink.drafts[0].options.prompt, `侧聊的结论：\n\nold answer`)
  assert.equal(review.children[3].textContent, 'review.original')
})

test('an occupied main draft can be kept or explicitly replaced', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  ctx.draftResult = 'preserved'
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }
  const childId = await turnTail(ctx).inject('session-parent').run(3)
  handoff = handoffThen('conclusion', '结论')

  const pending = turnTail(ctx).inject(childId).run(0)
  const review = await waitForReview()
  review.children[6].children[2].fire('click', {})
  const confirmation = await waitForReplacementConfirmation()
  confirmation.children[2].children[0].fire('click', {})

  assert.equal(await pending, 'cancelled')
  assert.equal(sink.drafts.length, 1, 'only the initial draft attempt happened')
  assert.equal(sink.drafts[0].options.clearPreviousDraft, false)
})

test('an occupied main draft is replaced only after explicit confirmation', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }
  const childId = await turnTail(ctx).inject('session-parent').run(3)
  handoff = handoffThen('conclusion', '结论')

  const original = ctx.services.conversation?.input
  let calls = 0
  ctx.services.conversation = {
    input: {
      requestDraftInitialization(binding, options) {
        calls += 1
        sink.drafts.push({ binding, options })
        return calls === 1 ? 'preserved' : 'applied'
      },
    },
  }
  const pending = turnTail(ctx).inject(childId).run(0)
  const review = await waitForReview()
  review.children[6].children[2].fire('click', {})
  const confirmation = await waitForReplacementConfirmation()
  confirmation.children[2].children[1].fire('click', {})

  assert.equal(await pending, 'drafted')
  assert.equal(sink.drafts.length, 2)
  assert.equal(sink.drafts[0].options.clearPreviousDraft, false)
  assert.equal(sink.drafts[1].options.clearPreviousDraft, true)
  ctx.services.conversation = original
})

test('carry-back reports an empty side chat instead of drafting nothing', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }

  const childId = await turnTail(ctx).inject('session-parent').run(3)
  handoff = { status: 200, body: { ok: true, text: '   ', turn: null } }

  await assert.rejects(turnTail(ctx).inject(childId).run(0), /no answer yet/)
  assert.equal(sink.drafts.length, 0)
  assert.deepEqual(ctx.calls.prompt, [])
})

test('an unreachable host route is reported as a status, not as a JSON error', async () => {
  const { ctx } = await loadPlugin()
  installConversation(ctx)
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }

  const childId = await turnTail(ctx).inject('session-parent').run(3)
  // A plugin whose host half never registered the route answers an empty 404.
  handoff = { status: 404, body: undefined }

  await assert.rejects(
    turnTail(ctx).inject(childId).run(0),
    /carry-back: HTTP 404 with an empty body — the host half of dsh-side-chat may not be running/,
  )
})

test('shift carry-back opens the review with background context preferred', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }

  const childId = await turnTail(ctx).inject('session-parent').run(3)
  handoff = handoffThen('use a Map, not an array', '用 Map，不要用数组')
  context = { status: 200, body: { ok: true, sessionId: 'session-parent' } }

  const pending = turnTail(ctx).inject(childId).run(0, { inject: true })
  const review = await waitForReview()
  const contextButton = review.children[6].children[1]
  assert.match(contextButton.className, /dsc-review-context-preferred/)
  contextButton.fire('click', {})
  const result = await pending

  assert.equal(result, 'injected')
  const post = requests.find((request) => request.url === '/side-chat/context')
  assert.ok(post, 'the context route should be called')
  assert.equal(post.init.method, 'POST')
  assert.equal(post.init.credentials, 'same-origin')
  assert.equal(post.init.headers['Content-Type'], 'application/json')
  assert.equal(post.init.headers['X-Side-Chat'], '1')
  assert.deepEqual(JSON.parse(post.init.body), {
    sessionId: 'session-parent',
    text: '侧聊的结论：\n\n用 Map，不要用数组',
    parent: childId,
  })
  assert.equal(sink.drafts.length, 0, 'context needs no composer')
  assert.deepEqual(
    ctx.calls.prompt.filter((call) => call.target === 'session-parent'),
    [],
    'and it does not start a turn on the main line',
  )
})


test('a cold main line makes context carry fail instead of waking it', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }

  const childId = await turnTail(ctx).inject('session-parent').run(3)
  handoff = handoffThen('conclusion', '结论')
  context = { status: 409, body: { ok: false, error: 'the session is not live; use the draft instead' } }

  const pending = turnTail(ctx).inject(childId).run(0, { inject: true })
  const review = await waitForReview()
  review.children[6].children[1].fire('click', {})
  await assert.rejects(pending, /not live/)

  assert.equal(sink.drafts.length, 0, 'shift means context, not a silent change of carrier')
  assert.deepEqual(
    ctx.calls.prompt.filter((call) => call.target === 'session-parent'),
    [],
  )
})

test('the tab title follows the catalog display title and running state', async () => {
  const { ctx } = await loadPlugin()
  const title = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.tab.pane.title')
    ?? ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab.title')
  ctx.summaries['session-child-7'] = {
    displayTitle: '侧聊 · 实时标题',
    running: true,
  }
  const element = title.component({
    ...title.definition.inject(),
    useTabInfo: () => ({ tab: { title: 'Side chat', contentId: 'dsh-resource://sidechat/session/session-child-7' } }),
  })
  assert.match(element.props.className, /dsc-title-running/)
  assert.equal(element.props.children[1].props.children, '侧聊 · 实时标题')
})

test('carry and continue uses the parent composer submit bridge', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }
  let submitted = 0
  const bridge = ctx.slots.find((slot) => slot.definition.name === 'conversation.composer.dock')
  bridge.component({
    sessionId: 'session-parent',
    inputActions: { submit() { submitted += 1 } },
  })
  assert.equal(submitted, 0, 'registering the bridge must not submit anything')
  assert.equal(bridge.component({ sessionId: 'session-other', inputActions: {} }), null)
  assert.equal(submitted, 0, 'a different session\'s bridge stays separate')

  const childId = await turnTail(ctx).inject('session-parent').run(3)
  handoff = handoffThen('old answer', 'continue with this')
  const pending = turnTail(ctx).inject(childId).run(0)
  const review = await waitForReview()
  review.children[6].children[3].fire('click', {})

  assert.equal(await pending, 'continued')
  assert.equal(sink.drafts.length, 1)
  assert.equal(sink.drafts[0].options.prompt, '侧聊的结论：\n\ncontinue with this')
  assert.equal(submitted, 1, 'the stock composer submit must run exactly once')
})

test('carry and continue fails before drafting when no composer is mounted', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }
  const childId = await turnTail(ctx).inject('session-parent').run(3)
  handoff = handoffThen('old answer', 'do not leave a surprise draft')
  const pending = turnTail(ctx).inject(childId).run(0)
  const review = await waitForReview()
  review.children[6].children[3].fire('click', {})

  await assert.rejects(pending, /carryNoComposer/)
  assert.equal(sink.drafts.length, 0, 'a failed continuation must not write a draft')
})

test('a turn badge counts only side chats from that exact non-archived turn', async () => {
  const { ctx } = await loadPlugin()
  const first = await turnTail(ctx).inject('session-parent').run(7)
  const second = await turnTail(ctx).inject('session-parent').run(7)
  const archived = await turnTail(ctx).inject('session-parent').run(7)
  const otherTurn = await turnTail(ctx).inject('session-parent').run(9)
  ctx.mountedSession = 'session-parent'
  ctx.summaries[first] = { displayTitle: 'first side', parentId: 'session-parent', running: true }
  ctx.summaries[second] = { displayTitle: 'second side', parentId: 'session-parent', running: false }
  ctx.summaries[archived] = { displayTitle: 'archived side', parentId: 'session-parent', running: false }
  ctx.summaries[otherTurn] = { displayTitle: 'other turn', parentId: 'session-parent', running: false }
  ctx.archivedSessionIds = [archived]
  const injected = turnTail(ctx).inject('session-parent')
  const atSeven = injected.sessionsAtTurn(7)
  assert.deepEqual(atSeven.map((entry) => entry.sessionId), [first, second])
  assert.equal(atSeven.filter((entry) => entry.running).length, 1)
  assert.deepEqual(injected.sessionsAtTurn(9).map((entry) => entry.sessionId), [otherTurn])
  assert.deepEqual(injected.sessionsAtTurn(8), [])
})

test('turn badges reuse one side-chat index for each sessions snapshot', async () => {
  const { ctx } = await loadPlugin()
  const first = await turnTail(ctx).inject('session-parent').run(7)
  const second = await turnTail(ctx).inject('session-parent').run(7)
  const third = await turnTail(ctx).inject('session-parent').run(9)
  ctx.summaries[first] = { displayTitle: 'first', parentId: 'session-parent' }
  ctx.summaries[second] = { displayTitle: 'second', parentId: 'session-parent' }
  ctx.summaries[third] = { displayTitle: 'third', parentId: 'session-parent' }

  let scans = 0
  const snapshot = {
    byId: ctx.summaries,
    get ids() {
      scans += 1
      return Object.keys(this.byId)
    },
  }
  ctx.ctx.sessions.list.getSnapshot = () => snapshot
  const injected = turnTail(ctx).inject('session-parent')
  scans = 0

  assert.deepEqual(injected.sessionsAtTurn(7).map((entry) => entry.sessionId), [first, second])
  assert.deepEqual(injected.sessionsAtTurn(9).map((entry) => entry.sessionId), [third])
  assert.deepEqual(injected.sessionsAtTurn(8), [])
  assert.equal(scans, 1, 'all turn badges on one snapshot share a single catalog scan')
})

test('a turn badge reopens a closed side chat and focuses an open one', async () => {
  const { ctx } = await loadPlugin()
  const childId = await turnTail(ctx).inject('session-parent').run(7)
  ctx.mountedSession = 'session-parent'
  ctx.summaries[childId] = { displayTitle: 'side', parentId: 'session-parent', running: false }
  let injected = turnTail(ctx).inject('session-parent')
  injected.openTurnSideChat({ sessionId: childId, parentSessionId: 'session-parent', atSeq: 7 })
  assert.deepEqual(ctx.calls.openResource.at(-1), {
    address: `dsh-resource://sidechat/session/${childId}?parent=session-parent&at=7`,
    options: undefined,
  })
  ctx.openTabs = [{ id: 'tab-existing', kind: 'sidechat', navigation: { address: `dsh-resource://sidechat/session/${childId}?parent=session-parent&at=7` } }]
  injected = turnTail(ctx).inject('session-parent')
  injected.openTurnSideChat({ sessionId: childId, parentSessionId: 'session-parent', atSeq: 7 })
  assert.equal(ctx.calls.focus.at(-1), 'tab-existing')
})
test('a side chat previews and injects main-line progress only after confirmation', async () => {
  context = { status: 200, body: { ok: true, sessionId: 'session-child-1' } }
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }
  const childId = await turnTail(ctx).inject('session-parent').run(7)
  ctx.mountedSession = 'session-parent'
  const tabSlot = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  const injected = tabSlot.definition.inject()
  const pending = injected.syncMainLine(childId)
  const review = await waitForReview()
  const editor = review.children.find((child) => child.className === 'dsc-review-editor')
  const confirm = review.children
    .find((child) => child.className === 'dsc-dialog-actions')
    ?.children.find((child) => child.textContent === 'sync.confirm')
  const meta = review.children.find((child) => typeof child.textContent === 'string' && child.textContent.includes('sync.turns'))
  assert.ok(meta, 'sync review shows the number of new turns')
  assert.ok(editor, 'sync review has an editor')
  assert.ok(confirm, 'sync review has a confirmation button')
  editor.value = 'edited main-line digest'
  confirm.fire('click', {})
  assert.equal(await pending, 'synced')
  assert.equal(requests.filter((request) => request.url.startsWith('/side-chat/sync')).length, 1)
  assert.deepEqual(
    requests.at(-1).init.body,
    JSON.stringify({ sessionId: childId, text: 'edited main-line digest', parent: 'session-parent' }),
  )
  assert.equal(sink.drafts.length, 0, 'sync must not touch the main composer')
})

test('a side chat refuses to inject the same unchanged digest twice', async () => {
  context = { status: 200, body: { ok: true, sessionId: 'session-child-1' } }
  localStorage.removeItem('dsh.side-chat.sync.v2')
  const { ctx } = await loadPlugin()
  const childId = await turnTail(ctx).inject('session-parent').run(7)
  ctx.mountedSession = 'session-parent'
  const tabSlot = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  const injected = tabSlot.definition.inject()
  const first = injected.syncMainLine(childId)
  const review = await waitForReview()
  const confirm = review.children
    .find((child) => child.className === 'dsc-dialog-actions')
    ?.children.find((child) => child.textContent === 'sync.confirm')
  assert.ok(confirm, 'sync review has a confirmation button')
  confirm.fire('click', {})
  assert.equal(await first, 'synced')
  await assert.rejects(injected.syncMainLine(childId), /sync\.already/)
  const reads = requests.filter((request) => request.url.startsWith('/side-chat/sync'))
  assert.equal(reads.length, 2)
  assert.doesNotMatch(reads[0].url, /after=/)
  assert.match(reads[1].url, /after=4/)
  assert.equal(requests.filter((request) => request.url.startsWith('/side-chat/context')).length, 1)
})

test('a later main-line turn advances the sync watermark without replaying old progress', async () => {
  context = { status: 200, body: { ok: true, sessionId: 'session-child-1' } }
  const { ctx } = await loadPlugin()
  sync = (url) => {
    const after = new URL(url, 'http://localhost').searchParams.get('after')
    return after === null
      ? { status: 200, body: { ok: true, forkPoint: 3, turns: 1, entries: [{ turn: 2, seq: 4, text: 'first update' }], cursor: 4, hasMore: false, text: 'first update', truncated: false } }
      : { status: 200, body: { ok: true, forkPoint: 3, turns: 1, entries: [{ turn: 3, seq: 7, text: 'second update' }], cursor: 7, hasMore: false, text: 'second update', truncated: false } }
  }
  installConversation(ctx)
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }
  const childId = await turnTail(ctx).inject('session-parent').run(7)
  ctx.mountedSession = 'session-parent'
  const injected = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab').definition.inject()

  for (const expected of ['first update', 'second update']) {
    const previous = globalThis.document.body.children.filter((child) => child.className.startsWith('dsc-dialog dsc-review')).length
    const pending = injected.syncMainLine(childId)
    const review = await waitForReview(previous)
    const editor = review.children.find((child) => child.className === 'dsc-review-editor')
    assert.equal(editor.value, expected)
    review.children.find((child) => child.className === 'dsc-dialog-actions')
      .children.find((child) => child.textContent === 'sync.confirm')
      .fire('click', {})
    assert.equal(await pending, 'synced')
  }

  const reads = requests.filter((request) => request.url.startsWith('/side-chat/sync'))
  assert.doesNotMatch(reads[0].url, /after=/)
  assert.match(reads[1].url, /after=4/)
  const writes = requests.filter((request) => request.url.startsWith('/side-chat/context'))
  assert.deepEqual(writes.map((request) => JSON.parse(request.init.body).text), ['first update', 'second update'])
})
test('a comparison pair sends one question to both side chats', async () => {
  const { ctx } = await loadPlugin()
  const first = await turnTail(ctx).inject('session-parent').run(7)
  const second = await turnTail(ctx).inject('session-parent').run(7)
  ctx.mountedSession = 'session-parent'
  // Host `tabsIn` returns bare TabRecords: the address lives in `contentId`,
  // there is no `navigation` field. Pairing must not depend on one.
  ctx.openTabs = [
    { id: 'tab-1', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${first}?parent=session-parent&at=7` },
    { id: 'tab-2', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${second}?parent=session-parent&at=7` },
  ]

  const tabSlot = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  const injected = tabSlot.definition.inject()
  assert.equal(injected.parallelWith(first), second)
  assert.equal(injected.parallelWith(second), first)
  await injected.sendParallel(first, 'which design is smaller?')

  assert.deepEqual(
    ctx.calls.prompt.map((call) => call.target),
    [first, second],
    'both side chats receive exactly one turn',
  )
  assert.deepEqual(
    ctx.calls.prompt.map((call) => call.content),
    [
      [{ type: 'text', text: 'which design is smaller?' }],
      [{ type: 'text', text: 'which design is smaller?' }],
    ],
  )
  assert.deepEqual(ctx.calls.prompt.map((call) => call.mode), ['queue', 'queue'])
})

test('a comparison pair can send a different question to each side', async () => {
  const { ctx } = await loadPlugin()
  const first = await turnTail(ctx).inject('session-parent').run(7)
  const second = await turnTail(ctx).inject('session-parent').run(7)
  ctx.mountedSession = 'session-parent'
  ctx.openTabs = [
    { id: 'tab-1', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${first}?parent=session-parent&at=7` },
    { id: 'tab-2', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${second}?parent=session-parent&at=7` },
  ]

  const tabSlot = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  const injected = tabSlot.definition.inject()
  await injected.sendParallel(second, 'the second phrasing', 'the first phrasing')

  assert.deepEqual(ctx.calls.prompt.map((call) => call.target), [second, first])
  assert.deepEqual(ctx.calls.prompt.map((call) => call.content), [
    [{ type: 'text', text: 'the second phrasing' }],
    [{ type: 'text', text: 'the first phrasing' }],
  ])
  assert.deepEqual(ctx.calls.prompt.map((call) => call.mode), ['queue', 'queue'])
})
test('a partially delivered parallel question names the side chat that failed', async () => {
  const { ctx } = await loadPlugin()
  const first = await turnTail(ctx).inject('session-parent').run(7)
  const second = await turnTail(ctx).inject('session-parent').run(7)
  ctx.mountedSession = 'session-parent'
  ctx.openTabs = [
    { id: 'tab-1', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${first}?parent=session-parent&at=7` },
    { id: 'tab-2', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${second}?parent=session-parent&at=7` },
  ]

  const original = ctx.ctx.sessions.using
  ctx.ctx.sessions.using = async (target, options, operation) => {
    if (target !== second) return original(target, options, operation)
    return operation({
      binding: {
        session: {
          async prompt() {
            return { ok: false, error: { code: 'busy', message: 'already running' } }
          },
        },
      },
    })
  }

  const tabSlot = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  try {
    await assert.rejects(
      tabSlot.definition.inject().sendParallel(first, 'question'),
      (error) => error.message.includes('parallel.partial') && error.message.includes(second),
    )
    assert.equal(ctx.calls.prompt.filter((call) => call.target === first).length, 1)
  } finally {
    ctx.ctx.sessions.using = original
  }
})

test('a comparison pair exports both answers as Markdown through the ownership-checked read', async () => {
  const { ctx } = await loadPlugin()
  const first = await turnTail(ctx).inject('session-parent').run(7)
  const second = await turnTail(ctx).inject('session-parent').run(7)
  ctx.mountedSession = 'session-parent'
  ctx.openTabs = [
    { id: 'tab-1', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${first}?parent=session-parent&at=7` },
    { id: 'tab-2', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${second}?parent=session-parent&at=7` },
  ]
  handoff = (() => {
    let reads = 0
    return () => {
      reads += 1
      return {
        status: 200,
        body: { ok: true, text: reads === 1 ? 'first conclusion' : 'second conclusion', turn: reads },
      }
    }
  })()
  const tabSlot = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  const injected = tabSlot.definition.inject()
  injected.preferParallel(second)
  const payload = await injected.exportComparison(first)

  assert.equal(payload.filename, 'dsh-side-chat-compare-session-parent-7.md')
  assert.match(payload.markdown, /# parallel\.exportTitle/)
  assert.match(payload.markdown, /session-parent/)
  assert.match(payload.markdown, new RegExp(`## ${second}(?: · parallel\\.exportPreferred)?`))
  assert.match(payload.markdown, /first conclusion/)
  assert.match(payload.markdown, /second conclusion/)
  assert.deepEqual(
    handoffs.map((url) => new URL(url, 'http://localhost').searchParams.get('child')),
    [first, second],
    'both answers were read through the ownership-checked handoff route',
  )
  assert.deepEqual(ctx.calls.prompt, [], 'export never sends a model turn')
  assert.deepEqual(ctx.calls.draft, [], 'export never writes a draft')
})

test('an export from the latest turn names the fork point latest', async () => {
  const { ctx } = await loadPlugin()
  const first = await turnTail(ctx).inject('session-parent').run()
  const second = await turnTail(ctx).inject('session-parent').run()
  ctx.mountedSession = 'session-parent'
  ctx.openTabs = [
    { id: 'tab-1', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${first}?parent=session-parent` },
    { id: 'tab-2', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${second}?parent=session-parent` },
  ]
  const tabSlot = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  const payload = await tabSlot.definition.inject().exportComparison(first)
  assert.equal(payload.filename, 'dsh-side-chat-compare-session-parent-latest.md')
  assert.match(payload.markdown, /parallel\.exportLatest/)
  assert.doesNotMatch(payload.markdown, /undefined/)
})

test('comparison export keeps an unanswered side labelled instead of dropping it', async () => {
  const { ctx } = await loadPlugin()
  const first = await turnTail(ctx).inject('session-parent').run(7)
  const second = await turnTail(ctx).inject('session-parent').run(7)
  ctx.mountedSession = 'session-parent'
  ctx.openTabs = [
    { id: 'tab-1', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${first}?parent=session-parent&at=7` },
    { id: 'tab-2', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${second}?parent=session-parent&at=7` },
  ]
  handoff = (() => {
    let reads = 0
    return () => {
      reads += 1
      if (reads === 1) return { status: 200, body: { ok: true, text: '', turn: null } }
      return { status: 200, body: { ok: true, text: 'only conclusion', turn: 2 } }
    }
  })()
  const tabSlot = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  const payload = await tabSlot.definition.inject().exportComparison(first)
  assert.match(payload.markdown, /parallel\.exportNoAnswer/)
  assert.match(payload.markdown, /only conclusion/)
})

test('a comparison pair keeps one preferred answer without changing either session', async () => {
  const { ctx } = await loadPlugin()
  const first = await turnTail(ctx).inject('session-parent').run(7)
  const second = await turnTail(ctx).inject('session-parent').run(7)
  ctx.mountedSession = 'session-parent'
  ctx.openTabs = [
    { id: 'tab-1', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${first}?parent=session-parent&at=7` },
    { id: 'tab-2', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${second}?parent=session-parent&at=7` },
  ]

  const tabSlot = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  const injected = tabSlot.definition.inject()
  assert.equal(injected.preferredWith(first), '')
  injected.preferParallel(first)
  assert.equal(injected.preferredWith(first), first)
  assert.equal(injected.preferredWith(second), first)
  injected.preferParallel(second)
  assert.equal(injected.preferredWith(first), second)
  assert.equal(injected.preferredWith(second), second)
  injected.preferParallel(second)
  assert.equal(injected.preferredWith(first), '', 'clicking the chosen answer again clears the choice')
  assert.equal(injected.preferredWith(second), '')
  assert.deepEqual(ctx.calls.prompt, [], 'preferring an answer sends nothing')
  assert.deepEqual(ctx.calls.draft, [], 'preferring an answer writes no draft')
})

test('a preferred comparison answer carries back through review from either pane', async () => {
  const { ctx } = await loadPlugin()
  const sink = installConversation(ctx)
  const first = await turnTail(ctx).inject('session-parent').run(7)
  const second = await turnTail(ctx).inject('session-parent').run(7)
  ctx.mountedSession = 'session-parent'
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }
  ctx.openTabs = [
    { id: 'tab-1', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${first}?parent=session-parent&at=7` },
    { id: 'tab-2', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${second}?parent=session-parent&at=7` },
  ]
  // A selection inside the pane must not replace the preferred side's own
  // conclusion when this action is used from the sibling pane.
  globalThis.getSelection = () => ({
    toString: () => 'unrelated selected text',
    anchorNode: { nodeType: 3, parentElement: { closest: () => ({}) } },
  })
  handoff = handoffThen('old answer', 'preferred conclusion')
  const tabSlot = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  const injected = tabSlot.definition.inject()
  injected.preferParallel(second)
  const pending = injected.carryPreferred(first, { inject: false })
  const review = await waitForReview()
  review.children[6].children[2].fire('click', {})
  assert.equal(await pending, 'drafted')
  assert.equal(ctx.calls.prompt.length, 1)
  assert.equal(ctx.calls.prompt[0].target, second, 'the preferred side chat supplies the summary')
  assert.deepEqual(ctx.calls.prompt[0].content, [{ type: 'text', text: 'carry.summaryPrompt' }])
  assert.equal(sink.drafts.length, 1)
  assert.equal(sink.drafts[0].options.prompt, `侧聊的结论：\n\npreferred conclusion`)
})

test('preferred carry fails clearly when the pair has no choice', async () => {
  const { ctx } = await loadPlugin()
  const first = await turnTail(ctx).inject('session-parent').run(7)
  const second = await turnTail(ctx).inject('session-parent').run(7)
  ctx.mountedSession = 'session-parent'
  ctx.openTabs = [
    { id: 'tab-1', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${first}?parent=session-parent&at=7` },
    { id: 'tab-2', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${second}?parent=session-parent&at=7` },
  ]
  const tabSlot = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  await assert.rejects(tabSlot.definition.inject().carryPreferred(first), /parallel\.noPreferred/)
  assert.deepEqual(ctx.calls.prompt, [], 'nothing is sent without a preferred side chat')
  assert.deepEqual(ctx.calls.draft, [])
})
test('a comparison preference survives a reload and stays pair-scoped', async () => {
  const firstLoad = await loadPlugin()
  const first = await turnTail(firstLoad.ctx).inject('session-parent').run(7)
  const second = await turnTail(firstLoad.ctx).inject('session-parent').run(7)
  firstLoad.ctx.mountedSession = 'session-parent'
  firstLoad.ctx.openTabs = [
    { id: 'tab-1', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${first}?parent=session-parent&at=7` },
    { id: 'tab-2', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${second}?parent=session-parent&at=7` },
  ]
  const firstSlot = firstLoad.ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  firstSlot.definition.inject().preferParallel(first)

  seedStorage = {
    'dsh.side-chat.v1': firstLoad.storage.get('dsh.side-chat.v1'),
    'dsh.side-chat.prefer.v1': firstLoad.storage.get('dsh.side-chat.prefer.v1'),
  }
  const reloaded = await loadPlugin()
  reloaded.ctx.mountedSession = 'session-parent'
  reloaded.ctx.openTabs = [
    { id: 'tab-1', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${first}?parent=session-parent&at=7` },
    { id: 'tab-2', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${second}?parent=session-parent&at=7` },
  ]
  const reloadedSlot = reloaded.ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  assert.equal(reloadedSlot.definition.inject().preferredWith(first), first)

  const third = await turnTail(reloaded.ctx).inject('session-parent').run(7)
  const fourth = await turnTail(reloaded.ctx).inject('session-parent').run(7)
  reloaded.ctx.openTabs = []
  const otherFirst = await turnTail(reloaded.ctx).inject('session-other').run(7)
  const otherSecond = await turnTail(reloaded.ctx).inject('session-other').run(7)
  reloaded.ctx.openTabs = [
    { id: 'tab-3', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${otherFirst}?parent=session-other&at=7` },
    { id: 'tab-4', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${otherSecond}?parent=session-other&at=7` },
  ]
  assert.equal(
    reloadedSlot.definition.inject().preferredWith(otherFirst),
    '',
    'a newly opened pair does not inherit an older preference',
  )
})

test('a comparison pair can switch one side chat to a different available model', async () => {
  const { ctx } = await loadPlugin()
  const first = await turnTail(ctx).inject('session-parent').run(7)
  const second = await turnTail(ctx).inject('session-parent').run(7)
  ctx.mountedSession = 'session-parent'
  ctx.openTabs = [
    { id: 'tab-1', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${first}?parent=session-parent&at=7` },
    { id: 'tab-2', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${second}?parent=session-parent&at=7` },
  ]
  const selections = []
  const groups = [
    { id: 'provider-a', name: 'Provider A', models: [{ id: 'model-a', name: 'Model A' }, { id: 'model-b', name: 'Model B' }] },
  ]
  ctx.services.modelDirectories = {
    directoryFor(sessionId) {
      return {
        async load() {
          return {
            current: { provider: 'provider-a', model: 'model-a' },
            groups,
          }
        },
        async select(selection) {
          selections.push({ sessionId, selection })
          return { ok: true, value: undefined }
        },
      }
    },
  }

  const tabSlot = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  await tabSlot.definition.inject().switchModel(first)
  assert.deepEqual(selections, [
    { sessionId: first, selection: { provider: 'provider-a', model: 'model-b' } },
  ], 'the selected model differs from the sibling and uses this side chat model directory')
  assert.deepEqual(ctx.calls.prompt, [], 'switching a model sends no message')
})

test('comparison model switching fails clearly without the model service', async () => {
  const { ctx } = await loadPlugin()
  const first = await turnTail(ctx).inject('session-parent').run(7)
  const second = await turnTail(ctx).inject('session-parent').run(7)
  ctx.mountedSession = 'session-parent'
  ctx.openTabs = [
    { id: 'tab-1', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${first}?parent=session-parent&at=7` },
    { id: 'tab-2', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${second}?parent=session-parent&at=7` },
  ]

  const tabSlot = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  await assert.rejects(tabSlot.definition.inject().switchModel(first), /modelUnavailable/)
})

test('a lone side chat does not advertise a comparison control', async () => {
  const { ctx } = await loadPlugin()
  const childId = await turnTail(ctx).inject('session-parent').run(4)
  ctx.mountedSession = 'session-parent'
  ctx.openTabs = [
    { id: 'tab-1', kind: 'sidechat', contentId: `dsh-resource://sidechat/session/${childId}?parent=session-parent&at=4` },
  ]

  const tabSlot = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  const injected = tabSlot.definition.inject()
  assert.equal(injected.parallelWith(childId), '')
  assert.equal(injected.preferredWith(childId), '')
  assert.throws(() => injected.preferParallel(childId), /comparison partner/)
})

test('the side-chat tab exposes a consultation control for the selected child only', async () => {
  const { ctx } = await loadPlugin()
  const tabSlot = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  const t = (key) => `T:${key}`
  const element = tabSlot.component({
    useResource: () => ({ value: { childSessionId: 'session-child-1', reference: {} } }),
    useTabInfo: () => ({ tab: { contentId: 'dsh-resource://sidechat/session/session-child-1' } }),
    SessionProvider: () => null,
    renderSlot: () => null,
    t,
  })
  assert.equal(element.props.children[0].props.className, 'dsc-tab-toolbar')
  assert.equal(element.props.children[0].props.children[0].type.name, 'SideChatModeControl')
  assert.equal(element.props.children[0].props.children[0].props.sessionId, 'session-child-1')

  const control = element.props.children[0].props.children[0]
  assert.equal(control.props.t, t, 'the locale lookup reaches the access control')
  const button = control.type(control.props)
  assert.equal(button.props.title, 'T:mode.consultHint', 'the hint is translated, not a raw namespace key')
  assert.equal(
    button.props.children[1].props.children,
    'T:mode.consult',
    'the badge is translated, not a hardcoded "sideChat:" prefix',
  )
})

test('the side-chat tab keeps its hook order when a lone chat joins a pair', async () => {
  const { ctx } = await loadPlugin()
  const tabSlot = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  const props = {
    useResource: () => ({ value: { childSessionId: 'session-child-1', reference: {} } }),
    useTabInfo: () => ({ tab: { contentId: 'dsh-resource://sidechat/session/session-child-1' } }),
    SessionProvider: () => null,
    renderSlot: () => null,
    parallelWith: () => '',
    parallelKey: () => '',
  }

  hookCalls = []
  tabSlot.component(props)
  const lone = hookCalls.length

  // The same mounted tab learns about its sibling later: a conditional hook
  // here would change the hook count between renders and blank the pane.
  props.parallelWith = () => 'session-sibling'
  props.parallelKey = () => 'pair|session-child-1|session-sibling'
  hookCalls = []
  tabSlot.component(props)

  assert.ok(lone > 0, 'the preference hook runs even for a lone side chat')
  assert.equal(hookCalls.length, lone, 'joining a pair must not change the number of hooks')
})

test('the side-chat tab keeps its hook order while its resource is missing', async () => {
  const { ctx } = await loadPlugin()
  const tabSlot = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  let value
  const props = {
    useResource: () => ({ value }),
    useTabInfo: () => ({ tab: { contentId: 'dsh-resource://sidechat/session/session-child-1' } }),
    SessionProvider: () => null,
    renderSlot: () => null,
    parallelWith: () => '',
    parallelKey: () => '',
  }

  // Opening a second pane re-claims the resource: this tab renders once with no
  // value, then again with one. An early return before the hooks would change
  // the hook count and crash the body (React #310).
  hookCalls = []
  assert.equal(tabSlot.component(props), null)
  const loading = hookCalls.length

  value = { childSessionId: 'session-child-1', reference: {} }
  hookCalls = []
  tabSlot.component(props)

  assert.ok(loading > 0, 'hooks run even while the resource is missing')
  assert.equal(hookCalls.length, loading, 'a resource that appears later must not add hooks')
})

test('the side-chat tab keeps the access control outside the embedded conversation', async () => {
  const { ctx } = await loadPlugin()
  const tabSlot = ctx.slots.find((slot) => slot.definition.name === 'sidebar.right.pane.tab')
  const element = tabSlot.component({
    useResource: () => ({ value: { childSessionId: 'session-child-1', reference: {} } }),
    useTabInfo: () => ({ tab: { contentId: 'dsh-resource://sidechat/session/session-child-1' } }),
    SessionProvider: () => null,
    renderSlot: () => null,
  })
  assert.equal(element.props.children[0].props.className, 'dsc-tab-toolbar')
  assert.equal(element.props.children[0].props.children[0].type.name, 'SideChatModeControl')
  assert.deepEqual(element.props.children[1].props.session, {})
})

test('opening a side chat registers consultation before the tab paints', async () => {
  const { ctx } = await loadPlugin()
  const controller = new AbortController()
  const iterator = ctx.resources.open(
    'dsh-resource://sidechat/session/session-child-9?parent=session-parent',
    { signal: controller.signal },
  )
  await iterator.next()

  const registration = requests.find((request) =>
    request.url === '/side-chat/mode' && JSON.parse(request.init.body).sessionId === 'session-child-9',
  )
  assert.ok(registration, 'the resource must register its child as consultation')
  assert.equal(registration.init.method, 'POST')
  assert.equal(registration.init.headers['X-Side-Chat'], '1')
  assert.deepEqual(JSON.parse(registration.init.body), {
    sessionId: 'session-child-9',
    mode: 'consult',
  })
  assert.equal(ctx.calls.retain.length, 1, 'the tab is retained only after the policy request settles')
  controller.abort()
  await iterator.next()
})

test('the resource provider retains the child for the tab lifetime and releases it', async () => {
  const { ctx } = await loadPlugin()
  const controller = new AbortController()
  const iterator = ctx.resources.open(
    'dsh-resource://sidechat/session/session-child-9?parent=session-parent&at=3',
    { signal: controller.signal },
  )

  const first = await iterator.next()
  assert.equal(first.done, false)
  assert.equal(first.value.ok, true)
  assert.equal(first.value.value.childSessionId, 'session-child-9')
  assert.equal(first.value.value.parentSessionId, 'session-parent')
  assert.equal(first.value.value.atSeq, 3)
  assert.deepEqual(ctx.calls.retain, [
    {
      target: 'session-child-9',
      options: { source: 'sidebarChat', signal: controller.signal },
    },
  ])
  assert.equal(first.value.value.reference.sessionId, 'session-child-9')

  controller.abort()
  const last = await iterator.next()
  assert.equal(last.done, true)
  assert.deepEqual(ctx.calls.release, ['session-child-9'])
})

test('an invalid address is rejected before anything is retained', async () => {
  const { ctx } = await loadPlugin()
  const iterator = ctx.resources.open('dsh-resource://sidechat/session/x/extra', {
    signal: new AbortController().signal,
  })
  await assert.rejects(iterator.next(), /invalid side-chat address/)
  assert.deepEqual(ctx.calls.retain, [])
})

test('a fresh side chat is renamed so its row can be told apart', async () => {
  const { ctx } = await loadPlugin()

  const childId = await turnTail(ctx).inject('session-parent').run(3)
  await settle()

  assert.equal(ctx.calls.rename.length, 1)
  assert.equal(ctx.calls.rename[0].sessionId, childId)
  assert.match(ctx.calls.rename[0].title, /\d{2}-\d{2} \d{2}:\d{2}$/)
})

test('a comparison pair has distinguishable rows even within one minute', async () => {
  const { ctx } = await loadPlugin()
  ctx.mountedSession = 'session-parent'
  ctx.forkOpenedTabs = true

  const first = await turnTail(ctx).inject('session-parent').run(3)
  const second = await turnTail(ctx).inject('session-parent').run(3)
  await settle()

  assert.equal(ctx.calls.rename.length, 2)
  const titles = ctx.calls.rename.map((call) => call.title)
  assert.deepEqual(
    titles.map((title) => title.replace(/\d{2}-\d{2} \d{2}:\d{2}$/, '')),
    ['chat.prefix', 'chat.parallelPrefix'],
    'the first side chat keeps its default prefix and the additional comparison side chat is distinguishable',
  )
  assert.equal(ctx.calls.rename[0].sessionId, first)
  assert.equal(ctx.calls.rename[1].sessionId, second)
})

test('closing a side chat asks in the sidebar, then archives it', async () => {
  const { ctx } = await loadPlugin()
  ctx.closeHandlers.sidechat('session-parent', {
    id: 'tab-1',
    navigation: {
      address: 'dsh-resource://sidechat/session/session-child-1?parent=session-parent&at=7',
    },
  })

  const dialog = globalThis.document.body.children.find((element) => element.className === 'dsc-dialog')
  assert.ok(dialog, 'the question belongs to the page, not to a blocking browser prompt')
  assert.equal(dialog.attributes.role, 'dialog')
  assert.equal(dialog.children[0].textContent, 'close.archiveTitle')
  assert.deepEqual(
    dialog.children[2].children.map((button) => button.textContent),
    ['close.keep', 'close.archive'],
  )

  dialog.children[2].children[1].fire('click', {})
  await settle()

  assert.deepEqual(ctx.calls.archive, [
    { sessionId: 'session-child-1', options: { stopActivity: true } },
  ])
})

test('a dialog keeps tab focus inside and returns it to the opener', async () => {
  const { ctx } = await loadPlugin()
  const trigger = createElementStub()
  trigger.ownerDocument = globalThis.document
  trigger.focus()
  ctx.closeHandlers.sidechat('session-parent', {
    id: 'tab-1',
    navigation: { address: 'dsh-resource://sidechat/session/session-child-1?parent=session-parent&at=7' },
  })

  const dialog = globalThis.document.body.children.find((element) => element.className === 'dsc-dialog')
  assert.ok(dialog)
  const title = dialog.children[0]
  assert.match(dialog.attributes['aria-labelledby'], /^dsc-side-chat-dialog-/)
  assert.equal(title.attributes.id, dialog.attributes['aria-labelledby'])
  const buttons = dialog.children[2].children
  assert.equal(globalThis.document.activeElement, buttons[1], 'focus starts on the primary dialog action')

  const tab = { key: 'Tab', preventDefault() { this.prevented = true } }
  globalThis.document.fire('keydown', tab)
  assert.equal(globalThis.document.activeElement, buttons[0], 'Tab wraps from the last control to the first')
  assert.equal(tab.prevented, true)

  const back = { key: 'Tab', shiftKey: true, preventDefault() { this.prevented = true } }
  globalThis.document.fire('keydown', back)
  assert.equal(globalThis.document.activeElement, buttons[1], 'Shift+Tab wraps in the other direction')
  assert.equal(back.prevented, true)

  globalThis.document.fire('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} })
  assert.equal(globalThis.document.activeElement, trigger, 'closing restores the control that opened the dialog')
})

test('declining the archive question leaves the side chat listed', async () => {
  const { ctx } = await loadPlugin()
  ctx.closeHandlers.sidechat('session-parent', {
    id: 'tab-1',
    navigation: {
      address: 'dsh-resource://sidechat/session/session-child-1?parent=session-parent&at=7',
    },
  })

  const dialog = globalThis.document.body.children.find((element) => element.className === 'dsc-dialog')
  dialog.children[2].children[0].fire('click', {})
  await settle()

  assert.deepEqual(ctx.calls.archive, [])
})

test('a second close replaces the question instead of stacking one on top', async () => {
  const { ctx } = await loadPlugin()
  const close = (childId) =>
    ctx.closeHandlers.sidechat('session-parent', {
      id: `tab-${childId}`,
      contentId: `dsh-resource://sidechat/session/${childId}?parent=session-parent`,
    })

  close('session-child-1')
  close('session-child-2')
  await settle()

  const dialogs = globalThis.document.body.children.filter((element) => element.className === 'dsc-dialog')
  const stale = dialogs.at(-2)
  const live = dialogs.at(-1)

  // The replaced card is inert: its buttons still exist, but the question is gone.
  stale.children[2].children[1].fire('click', {})
  await settle()
  assert.deepEqual(ctx.calls.archive, [])

  live.children[2].children[1].fire('click', {})
  await settle()

  assert.deepEqual(ctx.calls.archive, [
    { sessionId: 'session-child-2', options: { stopActivity: true } },
  ])
})

test('a fork this browser never opened still offers carry-back', async () => {
  const { ctx } = await loadPlugin()
  // No stored origin: the sideless path is a fork the built-in Branch command made.
  ctx.summaries['session-child-9'] = { parentId: 'session-parent', running: false }

  assert.equal(turnTail(ctx).inject('session-child-9').mode, 'carry', 'the shipped parentId shape must survive a reload')
  assert.equal(turnTail(ctx).inject('session-top').mode, 'open', 'a top-level line opens a side chat')
})

test('a subagent child does not offer carry-back', async () => {
  const { ctx } = await loadPlugin()
  ctx.summaries['session-child-9'] = {
    parentId: 'session-parent',
    origin: 'subagent',
    running: false,
  }

  assert.equal(turnTail(ctx).inject('session-child-9').mode, 'open')
})

test('a composer bound to an older generation is reported, not spoken over', async () => {
  const { ctx } = await loadPlugin()
  installConversation(ctx)
  ctx.bindings['session-parent'] = { sessionId: 'session-parent' }
  const childId = await turnTail(ctx).inject('session-parent').run(3)

  const broken = ctx.services.conversation.input.requestDraftInitialization
  ctx.services.conversation.input.requestDraftInitialization = () => {
    throw new Error('binding belongs to a previous generation')
  }
  handoff = handoffThen('conclusion', '结论')

  try {
    const pending = turnTail(ctx).inject(childId).run(0)
    const review = await waitForReview()
    review.children[6].children[2].fire('click', {})
    await assert.rejects(pending, /action.carryNoComposer/)
    assert.deepEqual(
      ctx.calls.prompt.filter((call) => call.target === 'session-parent'),
      [],
    )
  } finally {
    ctx.services.conversation.input.requestDraftInitialization = broken
  }
})
