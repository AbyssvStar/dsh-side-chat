/* global React, ReactDOM */
window.__sideChatHarnessLoadId = crypto.randomUUID()
;(async () => {

  const status = document.getElementById('status')
  const plugin = window.__loadedModule?.factory((name) => {
    if (name === 'react') return React
    if (name === 'react/jsx-runtime') {
      return {
        jsx: React.createElement,
        jsxs: React.createElement,
        Fragment: React.Fragment,
      }
    }
    throw new Error(`browser harness: unknown module ${name}`)
  })
  if (plugin === undefined) throw new Error('browser harness: client bundle did not load')

  const calls = {
    fork: [],
    create: [],
    openResource: [],
    focus: [],
    archive: [],
    prompt: [],
    drafts: [],
    draftResults: [],
    submits: 0,
  }
  let childSessionId = ''
  let forkCount = 0
  let closeHandler
  const slots = []
  const staticSidebarTabs = [
    {
      id: 'tab-child',
      kind: 'sidechat',
      contentId: 'dsh-resource://sidechat/session/session-child-browser?parent=session-main',
    },
    {
      id: 'tab-secondary',
      kind: 'sidechat',
      contentId: 'dsh-resource://sidechat/session/session-side-browser?parent=session-main',
    },
  ]
  let sidebarTabs = staticSidebarTabs
  const summaries = {
    'session-main': { displayTitle: 'Main', running: false, cwd: 'D:/work' },
  }
  const ctx = {
    effect(factory) {
      return factory()
    },
    get(name) {
      if (name !== 'conversation') return undefined
      return {
        input: {
          requestDraftInitialization(binding, options) {
            calls.drafts.push({ binding, options })
            return calls.draftResults.shift() ?? 'applied'
          },
        },
      }
    },
    locale: {
      register() {
        return () => {}
      },
      bind() {
        return (key) => key
      },
    },
    resources: {
      register(provider) {
        window.resourceProvider = provider
        return () => {}
      },
    },
    sidebarRightTabs: {
      register() {
        return () => {}
      },
    },
    sidebarRight: {
      mounted: { getSnapshot: () => 'session-main' },
      tabsIn: () => sidebarTabs,
      active: () => ({ id: 'tab-secondary' }),
      focus(id) {
        calls.focus.push(id)
      },
      openResource(address, options) {
        calls.openResource.push({ address, options })
      },
      registerCloseHandler(_kind, handler) {
        closeHandler = handler
        return () => {}
      },
    },
    slots: {
      inject(_name, factory) {
        return factory()
      },
      register(definition, component) {
        slots.push({ definition, component })
        return () => {}
      },
    },
    uiWorkspace: {
      async archiveSession(sessionId, options) {
        calls.archive.push({ sessionId, options })
      },
    },
    workspaces: {
      list: { getSnapshot: () => ({ archivedSessionIds: [] }) },
    },
    sessions: {
      list: {
        getSnapshot: () => ({ ids: Object.keys(summaries), byId: summaries }),
        subscribe: () => () => {},
      },
      async fork(options) {
        calls.fork.push(options)
        forkCount += 1
        childSessionId = forkCount === 1 ? 'session-child-browser' : `session-child-browser-${forkCount}`
        summaries[childSessionId] = {
          displayTitle: forkCount === 1 ? '侧聊 · browser' : `侧聊 · browser ${forkCount}`,
          parentId: 'session-main',
          running: false,
        }
        return childSessionId
      },
      async create(options) {
        calls.create.push(options)
        summaries['session-blank-browser'] = {
          displayTitle: '侧聊 · blank browser',
          running: false,
          blank: true,
        }
        return 'session-blank-browser'
      },
      retain(target) {
        return { sessionId: target, release() {} }
      },
      binding(id) {
        return typeof id === 'string' && id !== '' ? { sessionId: id } : undefined
      },
      async using(target, _options, operation) {
        return operation({
          binding: {
            session: {
              async prompt(content, mode) {
                calls.prompt.push({ target, content, mode })
                return { ok: true, value: { accepted: true } }
              },
              async rename(title) {
                return { ok: true, value: { title, seq: 1 } }
              },
            },
          },
        })
      },
    },
  }

  plugin.apply(ctx)
  const byName = (name) => {
    const entry = slots.find((candidate) => candidate.definition.name === name)
    if (entry === undefined) throw new Error(`browser harness: missing slot ${name}`)
    return entry
  }
  const waitFor = async (predicate, label, timeout = 4000) => {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      const value = predicate()
      if (value) return value
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    throw new Error(`browser harness: timeout waiting for ${label}`)
  }

  const roots = new Map()
  const mount = (id, element) => {
    let root = roots.get(id)
    if (root === undefined) {
      root = ReactDOM.createRoot(document.getElementById(id))
      roots.set(id, root)
    }
    root.render(element)
    return root
  }

  window.__runSideChatE2E = async () => {
    status.textContent = 'running'
    await fetch('/__test/reset', { method: 'POST' })
    calls.fork.length = 0
    calls.openResource.length = 0
    calls.prompt.length = 0
    calls.drafts.length = 0
    calls.draftResults.length = 0
    calls.submits = 0

    const pane = byName('sidebar.right.pane.tab')
    const paneInjected = byName('sidebar.right.pane.tab').definition.inject()
    mount('mode-root', React.createElement(pane.component, {
      useResource: () => ({
        value: {
          childSessionId: 'session-child-browser',
          origin: { parentSessionId: 'session-main' },
          reference: { sessionId: 'session-child-browser' },
        },
      }),
      useTabInfo: () => ({
        tab: { contentId: 'dsh-resource://sidechat/session/session-child-browser?parent=session-main' },
      }),
      SessionProvider: ({ children }) => React.createElement('div', { className: 'fake-session' }, children),
      renderSlot: () => React.createElement('div', { className: 'fake-conversation' }, 'conversation-body'),
      t: (key) => key,
      ...paneInjected,
    }))

    const syncReadsBefore = (await fetch('/__test/state').then((response) => response.json())).syncReads
    const syncControl = await waitFor(
      () => document.querySelector('#mode-root .dsc-sync-control'),
      'main-line sync control',
    )
    syncControl.click()
    await new Promise((resolve) => setTimeout(resolve, 250))
    const syncState = await fetch('/__test/state').then((response) => response.json())
    if (document.querySelector('.dsc-sync[data-dsc-own]') === null) {
      throw new Error(`browser harness: sync failed before review (reads=${syncState.syncReads}, title=${syncControl.title})`)
    }
    const syncReview = await waitFor(
      () => document.querySelector('.dsc-sync[data-dsc-own]'),
      'main-line sync review',
      4000,
    )
    const syncConfirm = Array.from(syncReview.querySelectorAll('.dsc-dialog-actions button')).find(
      (button) => button.textContent === 'sync.confirm',
    )
    if (syncConfirm === undefined) throw new Error('browser harness: sync confirmation missing')
    syncConfirm.click()
    await waitFor(
      () => document.querySelector('#mode-root .dsc-sync-control')?.dataset.state === 'done',
      'main-line sync done',
      3000,
    )
    const syncReadsAfter = (await fetch('/__test/state').then((response) => response.json())).syncReads
    if (syncReadsAfter !== syncReadsBefore + 1) throw new Error('browser harness: sync was not fetched once')

    const modeButton = await waitFor(
      () => document.querySelector('#mode-root .dsc-mode-control'),
      'consultation control',
    )
    if (modeButton.dataset.mode !== 'consult') throw new Error('browser harness: mode did not begin as consult')
    if (document.querySelector('#mode-root .fake-conversation') === null) {
      throw new Error('browser harness: conversation was not mounted')
    }
    modeButton.click()
    await waitFor(() => modeButton.dataset.mode === 'write', 'write mode')

    // Access is per session: a fresh side chat starts read-only even when the
    // previous one was explicitly allowed to write.
    mount('mode-secondary-root', React.createElement(pane.component, {
      useResource: () => ({
        value: {
          childSessionId: 'session-side-browser',
          reference: { sessionId: 'session-side-browser' },
        },
      }),
      useTabInfo: () => ({
        tab: { contentId: 'dsh-resource://sidechat/session/session-side-browser?parent=session-main' },
      }),
      SessionProvider: ({ children }) => React.createElement('div', { className: 'fake-session' }, children),
      renderSlot: () => React.createElement('div', { className: 'fake-conversation' }, 'conversation-body'),
    }))
    const secondaryMode = await waitFor(
      () => document.querySelector('#mode-secondary-root .dsc-mode-control'),
      'secondary consultation control',
    )
    await waitFor(() => secondaryMode.dataset.mode === 'consult', 'secondary consultation mode')
    secondaryMode.click()
    await waitFor(() => secondaryMode.dataset.mode === 'write', 'secondary write mode')
    modeButton.click()
    await waitFor(() => modeButton.dataset.mode === 'consult', 'consult mode')

    const turnTail = byName('conversation.chat.turnTail').definition
    const open = turnTail.inject('session-main')
    if (open.mode !== 'open') throw new Error('browser harness: main tail did not open')
    mount('main-action-root', React.createElement(byName('conversation.chat.turnTail').component, {
      seq: 7,
      t: (key) => key,
      mode: open.mode,
      run: open.run,
    }))
    const openButton = await waitFor(
      () => document.querySelector('#main-action-root .dsc-turn-action'),
      'open action',
    )
    openButton.click()
    await waitFor(() => calls.openResource.length === 1, 'sidebar resource')
    if (!calls.openResource[0].address.includes('session-child-browser')) {
      throw new Error('browser harness: resource address did not name the child')
    }

    const carry = turnTail.inject(childSessionId)
    if (carry.mode !== 'carry') throw new Error('browser harness: child tail did not carry')

    const bridge = byName('conversation.composer.dock')
    mount('composer-root', React.createElement(bridge.component, {
      sessionId: 'session-main',
      inputActions: {
        submit() {
          calls.submits += 1
        },
      },
    }))

    mount('carry-root', React.createElement(byName('conversation.chat.turnTail').component, {
      seq: 0,
      t: (key) => key,
      mode: carry.mode,
      run: carry.run,
    }))
    const carryButton = await waitFor(
      () => document.querySelector('#carry-root .dsc-turn-action'),
      'carry action',
    )
    carryButton.click()
    const review = await waitFor(
      () => document.querySelector('.dsc-review[data-dsc-own]'),
      'carry review',
      6000,
    )
    const buttons = Array.from(review.querySelectorAll('.dsc-dialog-actions button'))
    const continueButton = buttons.find((button) => button.textContent === 'review.continue')
    if (continueButton === undefined) throw new Error('browser harness: continue action missing')
    continueButton.click()
    await waitFor(() => calls.submits === 1, 'composer submit', 3000)
    if (calls.drafts.length !== 1) throw new Error('browser harness: draft was not initialized once')
    if (!calls.drafts[0].options.prompt.includes('侧聊的结论')) {
      throw new Error('browser harness: expected the composed side-chat conclusion')
    }
    status.textContent = 'passed'

    // Second path: an occupied parent draft must ask before replacing it.
    await fetch('/__test/reset', { method: 'POST' })
    const occupied = turnTail.inject(childSessionId)
    calls.drafts.length = 0
    calls.draftResults.push('preserved', 'applied')
    mount('carry-root', React.createElement(byName('conversation.chat.turnTail').component, {
      key: 'occupied',
      seq: 0,
      t: (key) => key,
      mode: occupied.mode,
      run: occupied.run,
    }))
    const occupiedAction = await waitFor(
      () => document.querySelector('#carry-root .dsc-turn-action'),
      'occupied carry action',
    )
    occupiedAction.click()
    const occupiedReview = await waitFor(
      () => document.querySelector('.dsc-review[data-dsc-own]'),
      'occupied carry review',
      6000,
    )
    const occupiedButtons = Array.from(occupiedReview.querySelectorAll('.dsc-dialog-actions button'))
    const occupiedDraft = occupiedButtons.find((button) => button.textContent === 'review.draft')
    if (occupiedDraft === undefined) throw new Error('browser harness: occupied draft action missing')
    occupiedDraft.click()
    const confirmation = await waitFor(
      () => Array.from(document.querySelectorAll('.dsc-review[data-dsc-own]')).find(
        (card) => card.textContent.includes('review.draftOccupied'),
      ),
      'draft replacement confirmation',
      4000,
    )
    const confirmationButtons = Array.from(confirmation.querySelectorAll('.dsc-dialog-actions button'))
    const replace = confirmationButtons.find((button) => button.textContent === 'review.replaceDraft')
    if (replace === undefined) throw new Error('browser harness: replace draft action missing')
    replace.click()
    await waitFor(() => calls.drafts.length === 2, 'explicit draft replacement', 3000)
    if (calls.drafts[0].options.clearPreviousDraft !== false || calls.drafts[1].options.clearPreviousDraft !== true) {
      throw new Error('browser harness: occupied draft was not replaced through the explicit path')
    }

    // Third path: a reload rebuilds the plugin; the stored origin must still
    // turn the child's turn action into carry-back.
    const stored = localStorage.getItem('dsh.side-chat.v1')
    if (stored === null || !stored.includes('session-child-browser')) {
      throw new Error('browser harness: origin was not persisted')
    }
    return {
      mode: modeButton.dataset.mode,
      fork: calls.fork,
      openResource: calls.openResource,
      prompt: calls.prompt,
      drafts: calls.drafts.length,
      submits: calls.submits,
    }
  }

  window.__runSideChatQuestionE2E = async () => {
    await fetch('/__test/reset', { method: 'POST' })
    forkCount = 0
    calls.fork.length = 0
    calls.openResource.length = 0
    calls.focus.length = 0
    calls.drafts.length = 0
    calls.prompt.length = 0
    const entry = byName('conversation.session.header.actions')
    const injected = entry.definition.inject('session-main')
    const pending = {
      key: 'question:session-main:call-browser',
      kind: 'question',
      sessionId: 'session-main',
      questions: [
        {
          id: 'storage',
          header: '存储',
          question: '用 JSON 还是 SQLite？',
          detail: '以后可能有并发写入。',
          options: [
            { label: 'JSON', description: '简单' },
            { label: 'SQLite', description: '并发更稳' },
          ],
        },
      ],
    }
    const usePending = (selector) => selector(new Map([['session-main', { pendingInteraction: pending }]]))
    mount('question-root', React.createElement(entry.component, {
      sessionId: 'session-main',
      useSessionStatus: usePending,
      t: (key) => key,
      ...injected,
    }))
    const button = await waitFor(
      () => document.querySelector('#question-root .dsc-question-action'),
      'pending question discussion action',
    )
    button.click()
    await waitFor(() => calls.drafts.length === 1, 'question discussion draft', 4000)
    const prompt = calls.drafts[0].options.prompt
    if (!prompt.includes('用 JSON 还是 SQLite')) throw new Error('browser harness: question text missing from discussion draft')
    if (!prompt.includes('JSON: 简单') || !prompt.includes('SQLite: 并发更稳')) {
      throw new Error('browser harness: question options missing from discussion draft')
    }
    if (calls.prompt.length !== 0) throw new Error('browser harness: pending question was answered automatically')
    await waitFor(() => button.dataset.state === 'done', 'question discussion done')
    button.click()
    await waitFor(() => calls.focus.includes('tab-child'), 'question discussion reuse focus')
    if (calls.fork.length !== 1) throw new Error('browser harness: question discussion forked more than once')
    if (calls.drafts.length !== 1) throw new Error('browser harness: question discussion duplicated its draft')

    mount('question-empty-root', React.createElement(entry.component, {
      sessionId: 'session-main',
      useSessionStatus: (selector) => selector(new Map()),
      t: (key) => key,
      ...injected,
    }))
    await new Promise((resolve) => setTimeout(resolve, 30))
    if (document.querySelector('#question-empty-root .dsc-question-action') !== null) {
      throw new Error('browser harness: question discussion action rendered without a pending question')
    }
    return { fork: calls.fork.length, drafts: calls.drafts.length, focus: calls.focus.length }
  }

  window.__runSideChatBadgeE2E = async () => {
    await fetch('/__test/reset', { method: 'POST' })
    calls.focus.length = 0
    calls.openResource.length = 0

    const turnTail = byName('conversation.chat.turnTail').definition
    const open = turnTail.inject('session-main')
    mount('badge-root', React.createElement(byName('conversation.chat.turnTail').component, {
      seq: 7,
      t: (key) => key,
      mode: open.mode,
      run: open.run,
    }))
    if (document.querySelector('#badge-root .dsc-fork-badge') !== null) {
      throw new Error('browser harness: empty turn unexpectedly had a side-chat badge')
    }
    summaries['session-child-browser'] = {
      displayTitle: 'side chat with a badge',
      parentId: 'session-main',
      running: true,
    }
    sidebarTabs = [
      {
        id: 'tab-child',
        kind: 'sidechat',
        navigation: { address: 'dsh-resource://sidechat/session/session-child-browser?parent=session-main&at=7' },
      },
    ]
    const injected = turnTail.inject('session-main')
    mount('badge-root', React.createElement(byName('conversation.chat.turnTail').component, {
      key: 'badge',
      seq: 7,
      t: (key) => key,
      mode: open.mode,
      sessionsAtTurn: injected.sessionsAtTurn,
      openTurnSideChat: injected.openTurnSideChat,
      run: open.run,
    }))
    const badge = await waitFor(
      () => document.querySelector('#badge-root .dsc-fork-badge'),
      'turn side-chat badge',
    )
    if (!badge.textContent.includes('action.forkBadge') || !badge.textContent.includes('action.forkBadgeRunning')) {
      throw new Error('browser harness: turn badge did not show count and running state')
    }
    badge.click()
    await waitFor(() => calls.focus.includes('tab-child'), 'turn badge focused existing side chat')
    return { count: 1, focus: calls.focus, openResource: calls.openResource.length }
  }

  window.__runSideChatReloadE2E = async () => {
    await fetch('/__test/reset', { method: 'POST' })
    calls.prompt.length = 0
    calls.drafts.length = 0
    calls.submits = 0
    const turnTail = byName('conversation.chat.turnTail').definition
    const carry = turnTail.inject('session-child-browser')
    if (carry.mode !== 'carry') throw new Error('browser harness: reload lost the stored origin')
    const bridge = byName('conversation.composer.dock')
    mount('composer-root', React.createElement(bridge.component, {
      sessionId: 'session-main',
      inputActions: {
        submit() {
          calls.submits += 1
        },
      },
    }))
    mount('carry-root', React.createElement(byName('conversation.chat.turnTail').component, {
      key: 'after-reload',
      seq: 0,
      t: (key) => key,
      mode: carry.mode,
      run: carry.run,
    }))
    const action = await waitFor(
      () => document.querySelector('#carry-root .dsc-turn-action'),
      'carry action after reload',
    )
    action.click()
    const review = await waitFor(
      () => document.querySelector('.dsc-review[data-dsc-own]'),
      'carry review after reload',
      6000,
    )
    const button = Array.from(review.querySelectorAll('.dsc-dialog-actions button')).find(
      (candidate) => candidate.textContent === 'review.continue',
    )
    if (button === undefined) throw new Error('browser harness: continue action missing after reload')
    button.click()
    await waitFor(() => calls.submits === 1, 'composer submit after reload', 3000)
    if (calls.drafts.length !== 1) throw new Error('browser harness: reload draft was not initialized once')
    if (!calls.drafts[0].options.prompt.includes('侧聊的结论')) {
      throw new Error('browser harness: reload lost the composed side-chat conclusion')
    }
    return {
      mode: carry.mode,
      drafts: calls.drafts.length,
      submits: calls.submits,
    }
  }

  window.__runSideChatSidebarE2E = async () => {
    await fetch('/__test/reset', { method: 'POST' })
    calls.fork.length = 0
    calls.create.length = 0
    calls.openResource.length = 0
    calls.focus.length = 0
    calls.archive.length = 0
    calls.prompt.length = 0
    calls.drafts.length = 0
    calls.submits = 0
    summaries['session-child-browser'] = {
      displayTitle: '侧聊 · browser',
      parentId: 'session-main',
      running: false,
    }
    sidebarTabs = staticSidebarTabs

    // Shift-clicking a finished turn uses the same comparison placement; a
    // plain click keeps its existing behaviour.
    const turnTail = byName('conversation.chat.turnTail').definition
    const open = turnTail.inject('session-main')
    mount('main-action-root', React.createElement(byName('conversation.chat.turnTail').component, {
      key: 'shift-compare',
      seq: 9,
      t: (key) => key,
      mode: open.mode,
      run: open.run,
    }))
    const shiftButton = await waitFor(
      () => document.querySelector('#main-action-root .dsc-turn-action'),
      'shift comparison action',
    )
    shiftButton.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))
    await waitFor(
      () => calls.fork.some((call) => call.atSeq === 9) && calls.openResource.some((call) => call.options?.preferNewPane === true),
      'shift comparison fork',
    )
    calls.fork.length = 0
    calls.openResource.length = 0

    const guide = byName('sidebar.right.tab.guide.entry')
    const injected = guide.definition.inject('session-main')
    if (!injected.history.some((entry) => entry.sessionId === 'session-child-browser')) {
      throw new Error('browser harness: guide did not list the child side chat')
    }

    mount('guide-branch-root', React.createElement(guide.component, {
      t: (key) => key,
      entryId: 'branch',
      title: 'branch',
      description: 'follow the main line',
      openNew: injected.openNew,
      openBlank: injected.openBlank,
    }))
    const branch = await waitFor(
      () => document.querySelector('#guide-branch-root .dsc-guide-entry'),
      'branch guide entry',
    )
    branch.click()
    await waitFor(() => calls.fork.length === 1, 'guide fork')
    if (calls.fork[0].sessionId !== 'session-main') {
      throw new Error('browser harness: guide forked the wrong session')
    }

    mount('guide-compare-root', React.createElement(guide.component, {
      t: (key) => key,
      entryId: 'comparison',
      title: 'compare',
      description: 'two panes',
      openNew: injected.openNew,
      openBlank: injected.openBlank,
      openCompare: injected.openCompare,
    }))
    const compare = await waitFor(
      () => document.querySelector('#guide-compare-root .dsc-guide-entry'),
      'comparison guide entry',
    )
    if (compare.dataset.sidebarRightGuideEntry !== 'sidechat-compare') {
      throw new Error('browser harness: comparison kept the branch marker')
    }
    compare.click()
    await waitFor(
      () => calls.openResource.some((call) => call.options?.preferNewPane === true),
      'comparison placement',
    )

    mount('guide-blank-root', React.createElement(guide.component, {
      t: (key) => key,
      entryId: 'blank',
      title: 'blank',
      description: 'no context',
      openNew: injected.openNew,
      openBlank: injected.openBlank,
      history: injected.history,
      openHistory: injected.openHistory,
    }))
    const historyItem = await waitFor(
      () => document.querySelector('#guide-blank-root .dsc-guide-history-item'),
      'recent side chat',
    )
    historyItem.click()
    await waitFor(() => calls.openResource.length === 3, 'reopen recent side chat')
    if (!calls.openResource.at(-1).address.includes('session-child-browser')) {
      throw new Error('browser harness: recent side chat opened the wrong resource')
    }
    const blank = document.querySelector('#guide-blank-root .dsc-guide-entry')
    blank.click()
    await waitFor(() => calls.create.length === 1, 'blank guide entry')
    if (calls.create[0].cwd !== 'D:/work') {
      throw new Error('browser harness: blank side chat did not inherit the workspace')
    }

    // Select ordinary page text: the document-level helper must put it into the
    // currently active side chat, not fork another one.
    calls.drafts.length = 0
    const source = document.getElementById('selection-source')
    const range = document.createRange()
    range.selectNodeContents(source)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    const selectionButton = await waitFor(
      () => document.querySelector('.dsc-selection'),
      'selection helper',
    )
    await waitFor(() => selectionButton.style.display !== 'none', 'visible selection helper')
    selectionButton.click()
    await waitFor(() => calls.drafts.length === 1, 'selection draft')
    if (!calls.focus.includes('tab-secondary')) {
      throw new Error('browser harness: selection did not focus the active side chat')
    }
    if (!calls.drafts[0].options.prompt.includes('pick this passage')) {
      throw new Error('browser harness: selection text did not reach the composer')
    }

    // Closing a side chat first offers keep/archive; only archive touches the
    // workspace, with activity stopped explicitly.
    closeHandler('session-main', sidebarTabs[0])
    const keepDialog = await waitFor(
      () => Array.from(document.querySelectorAll('.dsc-dialog')).find(
        (card) => card.textContent.includes('close.archivePrompt'),
      ),
      'archive question',
    )
    const keep = Array.from(keepDialog.querySelectorAll('button')).find(
      (candidate) => candidate.textContent === 'close.keep',
    )
    keep.click()
    await new Promise((resolve) => setTimeout(resolve, 30))
    if (calls.archive.length !== 0) throw new Error('browser harness: keep archived the side chat')

    closeHandler('session-main', sidebarTabs[0])
    const archiveDialog = await waitFor(
      () => Array.from(document.querySelectorAll('.dsc-dialog')).find(
        (card) => card.textContent.includes('close.archivePrompt'),
      ),
      'second archive question',
    )
    const archive = Array.from(archiveDialog.querySelectorAll('button')).find(
      (candidate) => candidate.textContent === 'close.archive',
    )
    archive.click()
    await waitFor(() => calls.archive.length === 1, 'archive action')
    if (calls.archive[0].sessionId !== 'session-child-browser') {
      throw new Error('browser harness: archived the wrong side chat')
    }
    if (calls.archive[0].options?.stopActivity !== true) {
      throw new Error('browser harness: archive did not stop side-chat activity')
    }
    return {
      fork: calls.fork.length,
      compare: calls.openResource.some((call) => call.options?.preferNewPane === true),
      create: calls.create.length,
      openResource: calls.openResource.length,
      focus: calls.focus,
      archive: calls.archive,
      drafts: calls.drafts.length,
    }
  }
  window.__runSideChatParallelReloadE2E = async () => {
    calls.prompt.length = 0
    const first = 'session-child-browser'
    const second = 'session-child-browser-2'
    sidebarTabs = [
      {
        id: 'parallel-first',
        kind: 'sidechat',
        contentId: `dsh-resource://sidechat/session/${first}?parent=session-main`,
      },
      {
        id: 'parallel-second',
        kind: 'sidechat',
        contentId: `dsh-resource://sidechat/session/${second}?parent=session-main`,
      },
    ]
    const stored = localStorage.getItem('dsh.side-chat.prefer.v1')
    if (stored === null || !stored.includes(second)) {
      throw new Error('browser harness: comparison preference was not persisted')
    }
    const tab = byName('sidebar.right.pane.tab')
    const tabInjected = tab.definition.inject()
    const modelSelections = []
    const modelGroups = [
      { id: 'provider-a', name: 'Provider A', models: [{ id: 'model-a', name: 'Model A' }, { id: 'model-b', name: 'Model B' }] },
    ]
    const originalGet = ctx.get.bind(ctx)
    ctx.get = (name) => {
      if (name !== 'modelDirectories') return originalGet(name)
      return {
        directoryFor(sessionId) {
          return {
            async load() {
              return { current: { provider: 'provider-a', model: 'model-a' }, groups: modelGroups }
            },
            async select(selection) {
              modelSelections.push({ sessionId, selection })
              return { ok: true, value: undefined }
            },
          }
        },
      }
    }
    if (tabInjected.preferredWith(first) !== second) {
      throw new Error('browser harness: reload lost the comparison preference')
    }
    mount('parallel-root', React.createElement(tab.component, {
      useResource: () => ({ value: { childSessionId: second, reference: { sessionId: second } } }),
      useTabInfo: () => ({ tab: { contentId: `dsh-resource://sidechat/session/${second}?parent=session-main` } }),
      SessionProvider: ({ children }) => React.createElement('div', { className: 'fake-session' }, children),
      renderSlot: () => React.createElement('div', { className: 'fake-conversation' }, 'conversation-body'),
      t: (key) => key,
      ...tabInjected,
    }))
    const control = await waitFor(
      () => document.querySelector('#parallel-root .dsc-preference-control'),
      'restored preference control',
    )
    if (control.dataset.preferred === undefined) {
      throw new Error('browser harness: reloaded preference was not painted')
    }
    control.click()
    await waitFor(
      () => document.querySelector('#parallel-root .dsc-preference-control')?.dataset.preferred === undefined,
      'cleared restored preference',
    )
    if (tabInjected.preferredWith(first) !== '') {
      throw new Error('browser harness: clicking the preferred answer did not clear it')
    }
    return { preferred: '', prompts: calls.prompt.length }
  }

  window.__runSideChatParallelE2E = async () => {
    await fetch('/__test/reset', { method: 'POST' })
    forkCount = 0
    childSessionId = ''
    calls.fork.length = 0
    calls.openResource.length = 0
    calls.prompt.length = 0

    const guide = byName('sidebar.right.tab.guide.entry')
    const guideInjected = guide.definition.inject('session-main')
    const first = await guideInjected.openNew()
    const second = await guideInjected.openCompare()
    if (first === second) throw new Error('browser harness: comparison reused the first side chat')

    sidebarTabs = [
      {
        id: 'parallel-first',
        kind: 'sidechat',
        contentId: `dsh-resource://sidechat/session/${first}?parent=session-main`,
      },
      {
        id: 'parallel-second',
        kind: 'sidechat',
        contentId: `dsh-resource://sidechat/session/${second}?parent=session-main`,
      },
    ]

    const tab = byName('sidebar.right.pane.tab')
    const tabInjected = tab.definition.inject()
    const modelSelections = []
    const modelGroups = [
      { id: 'provider-a', name: 'Provider A', models: [{ id: 'model-a', name: 'Model A' }, { id: 'model-b', name: 'Model B' }] },
    ]
    const originalGet = ctx.get.bind(ctx)
    ctx.get = (name) => {
      if (name !== 'modelDirectories') return originalGet(name)
      return {
        directoryFor(sessionId) {
          return {
            async load() {
              return { current: { provider: 'provider-a', model: 'model-a' }, groups: modelGroups }
            },
            async select(selection) {
              modelSelections.push({ sessionId, selection })
              return { ok: true, value: undefined }
            },
          }
        },
      }
    }
    mount('parallel-sibling-root', React.createElement(tab.component, {
      useResource: () => ({
        value: {
          childSessionId: second,
          reference: { sessionId: second },
        },
      }),
      useTabInfo: () => ({
        tab: { contentId: `dsh-resource://sidechat/session/${second}?parent=session-main` },
      }),
      SessionProvider: ({ children }) => React.createElement('div', { className: 'fake-session' }, children),
      renderSlot: () => React.createElement('div', { className: 'fake-conversation' }, 'conversation-body'),
      t: (key) => key,
      ...tabInjected,
    }))
    mount('parallel-root', React.createElement(tab.component, {
      useResource: () => ({
        value: {
          childSessionId: first,
          reference: { sessionId: first },
        },
      }),
      useTabInfo: () => ({
        tab: { contentId: `dsh-resource://sidechat/session/${first}?parent=session-main` },
      }),
      SessionProvider: ({ children }) => React.createElement('div', { className: 'fake-session' }, children),
      renderSlot: () => React.createElement('div', { className: 'fake-conversation' }, 'conversation-body'),
      t: (key) => key,
      ...tabInjected,
    }))

    const trigger = await waitFor(
      () => document.querySelector('#parallel-root .dsc-parallel-control'),
      'parallel send control',
    )
    const toolbar = trigger.closest('.dsc-tab-toolbar')
    if (toolbar === null) throw new Error('browser harness: comparison toolbar missing')
    if (getComputedStyle(toolbar).flexWrap !== 'wrap') {
      throw new Error('browser harness: comparison toolbar does not wrap in a narrow pane')
    }
    if (toolbar.getBoundingClientRect().right > window.innerWidth + 1) {
      throw new Error('browser harness: comparison toolbar extends past the viewport')
    }
    if (trigger.title !== second) {
      throw new Error('browser harness: parallel control found the wrong sibling')
    }
    trigger.click()
    const dialog = await waitFor(
      () => document.querySelector('.dsc-dialog.dsc-parallel'),
      'parallel question dialog',
    )
    const modeButtons = Array.from(dialog.querySelectorAll('.dsc-parallel-mode'))
    const separateMode = modeButtons.find((button) => button.textContent === 'parallel.separateMode')
    if (separateMode === undefined) throw new Error('browser harness: separate-question mode missing')
    separateMode.click()
    const editors = Array.from(dialog.querySelectorAll('textarea'))
    const send = Array.from(dialog.querySelectorAll('.dsc-dialog-actions button')).find(
      (button) => button.textContent === 'parallel.send',
    )
    if (editors.length !== 2) throw new Error('browser harness: separate-question editors missing')
    if (send === undefined) throw new Error('browser harness: parallel send action missing')
    send.click()
    if (calls.prompt.length !== 0) throw new Error('browser harness: an empty separate question was sent')
    if (!dialog.querySelector('.dsc-review-error')?.textContent.includes('parallel.empty')) {
      throw new Error('browser harness: an empty separate question was not rejected visibly')
    }
    editors[0].value = 'first half of the pair'
    send.click()
    if (calls.prompt.length !== 0) throw new Error('browser harness: only one separate question was sent')
    if (!dialog.querySelector('.dsc-review-error')?.textContent.includes('parallel.empty')) {
      throw new Error('browser harness: a missing sibling question was not rejected visibly')
    }
    editors[1].value = 'second half of the pair'
    send.click()
    await waitFor(() => calls.prompt.length === 2, 'two separately filled prompts', 3000)
    const targets = calls.prompt.map((call) => call.target)
    if (targets[0] !== first || targets[1] !== second) {
      throw new Error(`browser harness: parallel prompts went to ${targets.join(', ')}`)
    }
    const contents = calls.prompt.map((call) => call.content?.[0]?.text)
    if (contents[0] !== 'first half of the pair' || contents[1] !== 'second half of the pair') {
      throw new Error(`browser harness: parallel prompts did not keep both questions (${contents.join(' | ')})`)
    }
    for (const call of calls.prompt) {
      if (call.mode !== 'queue') throw new Error('browser harness: parallel prompt did not queue')
    }
    await waitFor(
      () => document.querySelector('#parallel-root .dsc-parallel-control')?.dataset.state === 'separate-done',
      'parallel control done state',
    )

    // Preference is local comparison state: picking this side chat flips its
    // badge, and the sibling reflects the same single choice when opened.
    const preference = await waitFor(
      () => document.querySelector('#parallel-root .dsc-preference-control'),
      'preference control',
    )
    if (tabInjected.preferredWith(first) !== '') {
      throw new Error('browser harness: a new pair started already preferred')
    }
    preference.click()
    await waitFor(
      () => document.querySelector('#parallel-root .dsc-preference-control')?.dataset.preferred !== undefined,
      'preference selected state',
    )
    if (tabInjected.preferredWith(first) !== first) {
      throw new Error('browser harness: preference did not select the current side chat')
    }
    if (tabInjected.preferredWith(second) !== first) {
      throw new Error('browser harness: preference did not propagate to the sibling')
    }
    if (calls.prompt.length !== 2) {
      throw new Error('browser harness: preference started another turn')
    }
    const modelTrigger = await waitFor(
      () => document.querySelector('#parallel-root .dsc-comparison-model-control'),
      'comparison model control',
    )
    modelTrigger.click()
    await waitFor(() => modelSelections.length === 1, 'comparison model selection', 3000)
    if (modelSelections[0].sessionId !== first || modelSelections[0].selection.model !== 'model-b') {
      throw new Error('browser harness: comparison model switch used the wrong session or kept the sibling model')
    }
    await waitFor(
      () => document.querySelector('#parallel-root .dsc-comparison-model-control')?.dataset.state === 'done',
      'comparison model done',
    )
    // Both mounted tabs must reflect one choice live. Picking the sibling flips
    // the first pane off without reopening it.
    const siblingPreference = await waitFor(
      () => document.querySelector('#parallel-sibling-root .dsc-preference-control'),
      'sibling preference control',
    )
    if (siblingPreference.dataset.preferred !== undefined) {
      throw new Error('browser harness: the sibling started already preferred')
    }
    siblingPreference.click()
    await waitFor(
      () => document.querySelector('#parallel-sibling-root .dsc-preference-control')?.dataset.preferred !== undefined,
      'sibling preference selected',
      4000,
    )
    await waitFor(
      () => document.querySelector('#parallel-root .dsc-preference-control')?.dataset.preferred === undefined,
      'sibling preference cleared the first pane',
      4000,
    )

    // Export is a browser-only read: capture the Blob the control hands to
    // Chrome instead of allowing a real download, and make sure the temporary
    // object URL is released once the anchor has been clicked.
    const exportTrigger = await waitFor(
      () => document.querySelector('#parallel-root .dsc-export-control'),
      'comparison export control',
    )
    const originalCreateObjectURL = URL.createObjectURL
    const originalRevokeObjectURL = URL.revokeObjectURL
    const originalAnchorClick = HTMLAnchorElement.prototype.click
    let exportedBlob
    let exportedFilename = ''
    const createdUrls = []
    const revokedUrls = []
    URL.createObjectURL = (blob) => {
      exportedBlob = blob
      const objectUrl = originalCreateObjectURL.call(URL, blob)
      createdUrls.push(objectUrl)
      return objectUrl
    }
    URL.revokeObjectURL = (objectUrl) => {
      revokedUrls.push(objectUrl)
      return originalRevokeObjectURL.call(URL, objectUrl)
    }
    HTMLAnchorElement.prototype.click = function click() {
      exportedFilename = this.download
    }
    try {
      exportTrigger.click()
      await waitFor(
        () => document.querySelector('#parallel-root .dsc-export-control')?.dataset.state === 'done',
        'comparison export done state',
        3000,
      )
    } finally {
      URL.createObjectURL = originalCreateObjectURL
      URL.revokeObjectURL = originalRevokeObjectURL
      HTMLAnchorElement.prototype.click = originalAnchorClick
    }
    if (exportedBlob === undefined) throw new Error('browser harness: comparison export created no Blob')
    const exportedMarkdown = await exportedBlob.text()
    if (exportedFilename !== 'dsh-side-chat-compare-session-main-latest.md') {
      throw new Error(`browser harness: unexpected export filename ${exportedFilename}`)
    }
    if (!exportedMarkdown.includes(first) || !exportedMarkdown.includes(second)) {
      throw new Error('browser harness: comparison export omitted a session id')
    }
    if (!exportedMarkdown.includes('old answer') || !exportedMarkdown.includes('browser conclusion')) {
      throw new Error('browser harness: comparison export omitted an answer')
    }
    if (!exportedMarkdown.includes(`## ${second} · parallel.exportPreferred`)) {
      throw new Error('browser harness: comparison export lost the preferred answer')
    }
    if (createdUrls.length !== 1 || !revokedUrls.includes(createdUrls[0])) {
      throw new Error('browser harness: comparison export leaked its object URL')
    }
    // The preferred carry uses the same reviewed path from either pane. It
    // should summarise the chosen side chat, then write a draft without sending.
    calls.drafts.length = 0
    calls.submits = 0
    const bridge = byName('conversation.composer.dock')
    mount('composer-root', React.createElement(bridge.component, {
      sessionId: 'session-main',
      inputActions: {
        submit() {
          calls.submits += 1
        },
      },
    }))
    const carryPreferredTrigger = await waitFor(
      () => document.querySelector('#parallel-root .dsc-preferred-carry-control'),
      'preferred carry control',
    )
    const promptsBeforeCarry = calls.prompt.length
    if (promptsBeforeCarry !== 2) throw new Error('browser harness: comparison export started another turn')
    // The fixture keys its reply off the read count, so restart it before the
    // carry has its own baseline and summary reads.
    await fetch('/__test/reset', { method: 'POST' })
    carryPreferredTrigger.click()
    const preferredReview = await waitFor(
      () => document.querySelector('.dsc-review[data-dsc-own]'),
      'preferred carry review',
      6000,
    )
    const preferredDraft = Array.from(preferredReview.querySelectorAll('.dsc-dialog-actions button')).find(
      (button) => button.textContent === 'review.draft',
    )
    if (preferredDraft === undefined) throw new Error('browser harness: preferred carry draft action missing')
    preferredDraft.click()
    await waitFor(() => calls.drafts.length === 1, 'preferred carry draft', 3000)
    if (calls.prompt.length !== promptsBeforeCarry + 1 || calls.prompt.at(-1).target !== second) {
      throw new Error('browser harness: preferred carry summarised the wrong side chat')
    }
    if (calls.submits !== 0) throw new Error('browser harness: preferred carry sent without confirmation')
    if (!calls.drafts[0].options.prompt.includes('browser conclusion')) {
      throw new Error('browser harness: preferred carry used the wrong conclusion')
    }
    return {

      first,
      second,
      targets,
      prompts: calls.prompt.length,
      state: document.querySelector('#parallel-root .dsc-parallel-control').dataset.state,
      preferred: tabInjected.preferredWith(first),
      preferenceState: document.querySelector('#parallel-sibling-root .dsc-preference-control').dataset.preferred,
      modelSelection: modelSelections[0],
      modelState: document.querySelector('#parallel-root .dsc-comparison-model-control').dataset.state,
      exportState: document.querySelector('#parallel-root .dsc-export-control').dataset.state,
      exportFilename: exportedFilename,
      exportedMarkdown,
      preferredCarryState: document.querySelector('#parallel-root .dsc-preferred-carry-control').dataset.state,
      preferredCarryDrafts: calls.drafts.length,
      preferredCarrySubmits: calls.submits,
    }
  }
})().catch((error) => {
  document.getElementById('status').textContent = `failed: ${error instanceof Error ? error.stack : String(error)}`
  window.__sideChatE2EStartupError = error instanceof Error ? error.stack : String(error)
})
