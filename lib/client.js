/**
 * dsh-side-chat — browser half.
 *
 * Codex-style side chat on top of the stock DSH pieces:
 *
 *   - a side chat IS a forked session (`sessions.fork` with the closing seq of
 *     the turn the user clicked), so it inherits the whole prefix and can use
 *     every tool; it just never takes over the main window;
 *   - the fork is rendered in the right sidebar by a `dsh-resource://sidechat/…`
 *     tab, reusing the stock conversation renderer instead of a second chat UI;
 *   - the main line is never touched: the fork is a copy, not a view.
 *
 * The only behavioural difference from the built-in Branch command is the last
 * step — Branch calls `uiWorkspace.openSession(child)`; we open a sidebar
 * resource instead.
 */

window.__ModuleLoader__.load({
  id: '@abyssvstar/dsh-side-chat',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const { jsx, Fragment } = require('react/jsx-runtime')

    //#region contract

    /** Dictionary namespace owned by this plugin. */
    const NS = 'sideChat'
    /** Stable ids; the tab key and the slot key must match. */
    const PLUGIN_ID = 'dsh-side-chat'
    const KIND = 'sidechat'
    const PROTOCOL = 'sidechat'
    /** Address prefix of one side-chat tab: `dsh-resource://sidechat/session/<child>?parent=…&at=…`. */
    const PREFIX = `dsh-resource://${PROTOCOL}/session/`
    /** Child slot rendered inside the tab body. */
    const SURFACE = 'sidechat.conversation'
    /** localStorage key of the child → origin map, so a reload keeps `carry back` working. */
    const STORE_KEY = 'dsh.side-chat.v1'
    /** localStorage key for comparison preferences, kept separate from origins. */
    const PREFERENCE_KEY = 'dsh.side-chat.prefer.v1'
    /** localStorage key for the last confirmed main-line event cursor, per side chat and fork point. */
    const SYNC_KEY = 'dsh.side-chat.sync.v2'
    /** Host route serving a side chat's last answer. */
    const HANDOFF_URL = '/side-chat/handoff'
    const CONTEXT_URL = '/side-chat/context'
    const MODE_URL = '/side-chat/mode'
    const SYNC_URL = '/side-chat/sync'

    /**
     * Which session each open side chat was forked from.
     * @type {Map<string, {parentSessionId: string, atSeq: number | null}>}
     */
    const origins = new Map()
    /** Side chat opened to discuss one pending user question. */
    const questionDiscussions = new Map()
    /** Pending-question prompts already inserted into their discussion drafts. */
    const questionDrafts = new Set()
    /** Bumped whenever origins changes, so a cached catalog index cannot keep stale fork points. */
    let originRevision = 0
    /**
     * Parent/fork-point index for one immutable sessions.list snapshot.
     * @type {WeakMap<object, {revision: number, byParent: Map<string, object[]>}>}
     */
    const sideChatIndexes = new WeakMap()
    /**
     * Submit bridge for a parent Session whose composer is mounted. A session
     * dock registers its own public InputActions here; carrying back with
     * "continue" uses the stock input machine instead of bypassing it.
     * @type {Map<string, {submit: () => void}>}
     */
    const composerActions = new Map()
    /**
     * Sync watermarks confirmed in this page, kept ahead of localStorage so a
     * storage failure cannot make the same batch look new twice.
     * @type {Map<string, number>}
     */
    const syncCursors = new Map()
    /**
     * Which side chat of each comparison pair the user currently prefers.
     *
     * This is presentation state, not a session fact: marking a winner must
     * not append an event, wake a model, or change the next carry. The key is
     * the pair's shared origin, so a newly opened pair starts unmarked.
     *
     * @type {Map<string, string>}
     */
    const preferredParallel = new Map()
    /** Subscribers re-read the pair preference when either member changes it. */
    /**
     * Follow one comparison pair's preference from this tab.
     *
     * @param {Map<string, string>} preferences - shared pair preference map.
     * @param {string} pairKey - pair origin key; empty listens to nothing.
     * @returns {string} preferred session id for this pair.
     */
    function usePreferredParallel(preferences, pairKey) {
      const subscribe = React.useCallback((notify) => {
        const listener = () => notify()
        preferredListeners.add(listener)
        return () => preferredListeners.delete(listener)
      }, [])
      const read = React.useCallback(() => preferences.get(pairKey) ?? '', [preferences, pairKey])
      return React.useSyncExternalStore(subscribe, read, read)
    }

    const preferredListeners = new Set()
    /**
     * Publish one pair-preference change to every mounted tab.
     *
     * The two members are separate tab bodies, so a local state in one cannot
     * unselect the other. A tiny shared subscription keeps the "one preferred"
     * invariant visible immediately in both panes.
     *
     * @param {string} pairKey - comparison pair whose preference changed.
     */
    function notifyPreferred(pairKey) {
      for (const listener of preferredListeners) listener(pairKey)
    }

    /** Services this plugin reads. */
    const inject = [
      'sessions',
      'resources',
      'sidebarRight',
      'sidebarRightTabs',
      'slots',
      'locale',
      'uiWorkspace',
      'workspaces',
    ]

    //#endregion

    //#region dictionary

    const zh = {
      'tab.title': '侧聊',
      'chat.prefix': '侧聊 · ',
      'guide.branchTitle': '侧聊 · 接着主线',
      'guide.branchDescription': '从主线最新一轮分出一条，原地追问，主线不受影响',
      'guide.blankTitle': '侧聊 · 空白',
      'guide.blankDescription': '不带任何上下文，直接开一个在旁边问',
      'guide.compareTitle': '侧聊 · 并排对比',
      'guide.compareDescription': '再从最新一轮分出一条，优先放进右侧另一格；各自独立，挑一条带回',
      'chat.parallelPrefix': '侧聊 · 对比 · ',
      'close.archiveTitle': '关闭侧聊',
      'close.archivePrompt': '这个侧聊已经关掉了。要顺手归档吗？归档后它就不再占着会话列表。',
      'close.archive': '归档',
      'close.keep': '留着',
      'close.archived': '已归档',
      'close.archiveFailed': '归档失败',
      'question.discuss': '讨论待答问题',
      'question.open': '侧聊已打开',
      'question.hint': '在侧聊里比较当前问题每个选项的适用场景、优点、缺点和风险；不会替你作答',
      'question.failed': '讨论侧聊打开失败',
      'question.draftFailed': '侧聊已打开，但问题没有放进草稿，请重试',
      'question.promptIntro': '我正在 DSH 里回答下面这个问题。请在侧聊里帮我分析每个选项的适用场景、优点、缺点和风险。不要替我提交答案。',
      'question.promptAsk': '最后请给出建议答案和理由；如果信息不足，请先说明还需要确认什么。',
      'question.detail': '补充说明',
      'question.options': '选项',
      'question.multi': '可多选',
      'status.retry': '重试',
      'status.dismiss': '关闭',
      'status.retryFailed': '重试仍然失败',
      'carry.summaryPrompt': [
        '把刚才这段对话的结论整理成一小段可以直接带回主线的文字。',
        '只留结论、决定，以及主线需要知道的约束和坑；不要复述过程，不要客套，不要标题和列表。',
        '直接给正文，尽量三百字以内。',
      ].join('\n'),
      'action.open': '侧聊',
      'action.openHint': '从这一轮分出一条侧聊；按住 Shift 点击会再分一条放进右侧另一格进行对比',
      'action.openFailed': '侧聊创建失败，请重试',
      'action.forkBadge': '侧聊',
      'action.forkBadgeHint': '这一轮已有侧聊；点击聚焦或重新打开',
      'action.forkBadgeRunning': '正在运行',
      'action.forkBadgeUnavailable': '找不到可重新打开的侧聊',
      'action.carry': '带回主线',
      'action.carryHint': '先让侧聊把结论总结成一段，再放进主线的输入框，由你决定发不发',
      'action.carryFailed': '带回失败',
      'action.carryFailedEmpty': '这个侧聊还没有可以带回的结论',
      'action.carryDrafted': '已放进主线输入框',
      'action.carryInjected': '已作为背景放进主线上下文',
      'action.summarizing': '正在总结…',
      'action.carryNoComposer': '主线的输入框没准备好，先切回主线再点一次',
      'action.carryDraftOccupied': '主线已经有草稿。先清空或发送它，再把侧聊结论带回来；没有覆盖你的草稿',
      'action.carryTimedOut': '侧聊的总结没有在两分钟内完成。为避免带回旧答案，请稍后再试',
      'review.title': '带回主线',
      'review.body': '先检查侧聊结论。你可以编辑文字，再选择放进主线草稿，或作为背景上下文排入下一轮。',
      'review.source': '侧聊结论',
      'review.placeholder': '侧聊结论',
      'review.draft': '放进主线草稿',
      'review.context': '作为背景上下文',
      'review.continue': '带回并继续',
      'review.cancel': '取消',
      'review.empty': '带回的内容不能为空',
      'review.draftOccupied': '主线已经有草稿。继续会替换它；确认前不会改动。',
      'review.replaceDraft': '替换现有草稿',
      'review.unavailable': '无法打开带回预览，请重试',
      'review.summary': '侧聊总结',
      'review.original': '最后回答原文',
      'review.selection': '侧聊选中的片段',
      'mode.consult': '咨询模式',
      'mode.write': '允许修改',
      'mode.consultHint': '只读咨询：不改文件、不执行有副作用命令；点击允许修改',
      'mode.writeHint': '允许修改当前工作目录；点击切回只读咨询',
      'mode.failed': '权限切换失败',
      'selection.send': '带去侧聊',
      'selection.hint': '把选中的内容放进侧聊的输入框继续追问',
      'selection.prompt': '关于这段内容：',
      'selection.failed': '没送过去',
      'selection.busy': '侧聊的输入框还没准备好，请重试',
      'sync.action': '同步主线',
      'sync.title': '同步主线最新进展',
      'sync.body': '下面只包含这条侧聊分叉后主线新增的文字进展。确认后会作为背景上下文写进当前侧聊；不会发送回合，也不会唤醒主线。',
      'sync.empty': '分叉后主线还没有新的文字进展',
      'sync.confirm': '写入侧聊上下文',
      'sync.cancel': '取消',
      'sync.done': '已同步',
      'sync.failed': '同步失败',
      'sync.already': '这段主线进展已经同步过，没有新的变化',
      'sync.turns': '新增进展',
      'sync.more': '还有后续进展，本次确认后可以再次同步',
      'parallel.title': '双发到并排侧聊',
      'parallel.body': '这条问题会作为一轮同时发给这两条侧聊；主线不动，结果分别留在各自侧聊里。',
      'parallel.placeholder': '两条侧聊都要回答的问题',
      'parallel.send': '双发',
      'parallel.cancel': '取消',
      'parallel.sent': '已双发',
      'parallel.missing': '找不到同一轮的并排侧聊',
      'parallel.empty': '问题不能为空',
      'parallel.partial': '只发出去了一部分',
      'parallel.sameMode': '同一问题',
      'parallel.separateMode': '分别提问',
      'parallel.separateHint': '两边问不同的问题；仍各跑一轮，任一条失败都会指出是哪一条',
      'parallel.questionForBoth': '两边都要问的问题',
      'parallel.currentSide': '当前侧聊的问题',
      'parallel.siblingSide': '另一侧聊的问题',
      'parallel.sentSeparate': '已分别发送',
      'parallel.failed': '双发失败',
      'parallel.pick': '保留这版',
      'parallel.picked': '这是保留的版本',
      'parallel.preferredHint': '把这一条作为这对侧聊的保留版本；不会改变会话，也不会写回主线',
      'parallel.carryPreferred': '带回保留版',
      'parallel.carryPreferredHint': '先从保留的那条侧聊总结结论，再打开带回预览；仍由你选择草稿、背景或继续',
      'parallel.noPreferred': '两条侧聊都还没有选保留版本',
      'parallel.switchModel': '换个模型',
      'parallel.switched': '已为这格换模型',
      'parallel.noModel': '目录里没有第二个可用模型',
      'parallel.modelUnavailable': '当前环境没有模型选择服务',
      'parallel.modelHint': '给这一格选一个与另一条不同的可用模型；仍由 DSH 的模型目录与权限校验',
      'parallel.export': '导出对比',
      'parallel.exported': '已导出',
      'parallel.exportHint': '把这一对侧聊的最后回答导出为 Markdown；只读，不改任何会话',
      'parallel.exportFailed': '导出失败',
      'parallel.exportEmpty': '两条侧聊还没有可导出的回答',
      'parallel.exportTitle': '侧聊对比',
      'parallel.exportMainLine': '主线',
      'parallel.exportForkPoint': '分叉点',
      'parallel.exportPreferred': '保留的版本',
      'parallel.exportNoPreferred': '未选择保留版本',
      'parallel.exportNoAnswer': '（这条侧聊还没有回答）',
      'parallel.exportLatest': '最新一轮',
      'selection.noSession': '当前没有打开的会话',
    }

    const en = {
      'tab.title': 'Side chat',
      'chat.prefix': 'Side chat · ',
      'guide.branchTitle': 'Side chat · follow the main line',
      'guide.branchDescription': 'Branch the latest turn and keep asking beside it; the main line stays untouched',
      'guide.blankTitle': 'Side chat · blank',
      'guide.blankDescription': 'Start one with no context carried over',
      'guide.compareTitle': 'Side chat · compare side by side',
      'guide.compareDescription': 'Branch the latest turn again into the other pane; keep both independent and carry back the winner',
      'chat.parallelPrefix': 'Side chat · compare · ',
      'close.archiveTitle': 'Close side chat',
      'close.archivePrompt': 'This side chat is closed. Archive it as well? Archived sessions stop taking up room in the conversation list.',
      'close.archive': 'Archive',
      'close.keep': 'Keep',
      'close.archived': 'Archived',
      'close.archiveFailed': 'Could not archive the side chat',
      'question.discuss': 'Discuss pending question',
      'question.open': 'Side chat open',
      'question.hint': 'Compare each option’s fit, benefits, drawbacks, and risks in a side chat; the question is not answered for you',
      'question.failed': 'Could not open the discussion side chat',
      'question.draftFailed': 'The side chat opened, but the question was not placed in its draft; try again',
      'question.promptIntro': 'I am answering the following pending question in DSH. In a side chat, help me compare each option’s fit, benefits, drawbacks, and risks. Do not submit an answer for me.',
      'question.promptAsk': 'Finish with a recommended answer and the reason. If information is missing, say what still needs to be checked first.',
      'question.detail': 'Details',
      'question.options': 'Options',
      'question.multi': 'Select one or more',
      'status.retry': 'Retry',
      'status.dismiss': 'Dismiss',
      'status.retryFailed': 'Retry failed again',
      'carry.summaryPrompt': [
        'Condense this conversation into a short passage that can be carried back to the main line.',
        'Keep only the conclusion, the decisions, and any constraint or trap the main line needs to know.',
        'Do not retell the process, do not add pleasantries, no headings or bullet lists.',
        'Reply with the passage itself, ideally under 300 words.',
      ].join('\n'),
      'action.open': 'Side chat',
      'action.openHint': 'Branch this turn into a side chat; Shift-click also forks it into the other pane for comparison',
      'action.openFailed': 'Could not open a side chat — try again',
      'action.forkBadge': 'side chats',
      'action.forkBadgeHint': 'Side chats from this turn; click to focus or reopen one',
      'action.forkBadgeRunning': 'running',
      'action.forkBadgeUnavailable': 'no side chat from this turn can be reopened',
      'action.carry': 'Carry back',
      'action.carryHint': 'Summarise this side chat, then put the conclusion into the main composer for you to send',
      'action.carryFailed': 'Carry-back failed',
      'action.carryFailedEmpty': 'this side chat has no answer yet',
      'action.carryDrafted': 'Put into the main composer',
      'action.carryInjected': 'Queued as background context on the main line',
      'action.summarizing': 'Summarising…',
      'action.carryNoComposer': 'the main composer was not ready — switch to the main line and try again',
      'action.carryDraftOccupied': 'the main composer already has a draft — clear or send it before carrying back; your draft was not overwritten',
      'action.carryTimedOut': 'the side chat did not finish summarising within two minutes; to avoid carrying back a stale answer, retry later',
      'review.title': 'Carry back',
      'review.body': 'Review the side-chat conclusion first. Edit it, then choose the main composer or background context for the next turn.',
      'review.source': 'Side-chat conclusion',
      'review.placeholder': 'Side-chat conclusion',
      'review.draft': 'Put in main draft',
      'review.context': 'Use as background context',
      'review.continue': 'Carry and continue',
      'review.cancel': 'Cancel',
      'review.empty': 'The carried text cannot be empty',
      'review.draftOccupied': 'The main composer already has a draft. Continuing replaces it; nothing changes until you confirm.',
      'review.replaceDraft': 'Replace main draft',
      'review.unavailable': 'Could not open the carry review; try again',
      'review.summary': 'Side-chat summary',
      'review.original': 'Original last answer',
      'review.selection': 'Selected side-chat passage',
      'mode.consult': 'Consultation',
      'mode.write': 'Allow writes',
      'mode.consultHint': 'Read-only consultation: no file changes or side-effecting commands. Click to allow writes.',
      'mode.writeHint': 'Writes are allowed in this shared working directory. Click to return to read-only consultation.',
      'mode.failed': 'Could not switch access',
      'selection.send': 'Ask in side chat',
      'selection.hint': 'Put the highlighted passage into a side chat composer and take it from there',
      'selection.prompt': 'About this passage:',
      'selection.failed': 'Could not send it',
      'selection.busy': 'the side chat composer was not ready yet',
      'sync.action': 'Sync main line',
      'sync.title': 'Sync latest main-line progress',
      'sync.body': 'Only main-line prose written after this side chat forked is shown. Confirming injects it as background context into this side chat; it sends no turn and wakes neither line.',
      'sync.empty': 'the main line has no new prose since this fork',
      'sync.confirm': 'Add to side-chat context',
      'sync.cancel': 'Cancel',
      'sync.done': 'Synced',
      'sync.failed': 'Sync failed',
      'sync.already': 'this digest was already synced and has not changed',
      'sync.turns': 'new progress',
      'sync.more': 'more progress remains; sync again after this batch',
      'parallel.title': 'Ask both side chats',
      'parallel.body': 'This question goes to both side chats as one turn each. The main line stays untouched, and each answer stays in its own side chat.',
      'parallel.placeholder': 'Question for both side chats',
      'parallel.send': 'Ask both',
      'parallel.cancel': 'Cancel',
      'parallel.sent': 'Sent to both',
      'parallel.missing': 'no parallel side chat from the same turn was found',
      'parallel.empty': 'the question cannot be empty',
      'parallel.partial': 'only part of the question was sent',
      'parallel.sameMode': 'Same question',
      'parallel.separateMode': 'Separate questions',
      'parallel.separateHint': 'Ask each side chat something different; each still runs one turn, and a partial failure names the recipient',
      'parallel.questionForBoth': 'Question for both side chats',
      'parallel.currentSide': 'Question for this side chat',
      'parallel.siblingSide': 'Question for the other side chat',
      'parallel.sentSeparate': 'Sent separately',
      'parallel.failed': 'Could not ask both side chats',
      'parallel.pick': 'Keep this answer',
      'parallel.picked': 'Preferred answer',
      'parallel.preferredHint': 'Mark this side chat as the preferred answer for the pair; it changes no session and carries nothing back by itself',
      'parallel.carryPreferred': 'Carry preferred',
      'parallel.carryPreferredHint': 'Summarise the preferred side chat and open the carry review; you still choose draft, context, or continue',
      'parallel.noPreferred': 'neither side chat has a preferred answer yet',
      'parallel.switchModel': 'Different model',
      'parallel.switched': 'Model changed here',
      'parallel.noModel': 'the catalog has no second available model',
      'parallel.modelUnavailable': 'model selection is unavailable in this deployment',
      'parallel.modelHint': 'Pick a different available model for this side chat; DSH still owns the catalog and permission checks',
      'parallel.export': 'Export comparison',
      'parallel.exported': 'Exported',
      'parallel.exportHint': 'Download the pair as Markdown; read-only and changes no session',
      'parallel.exportFailed': 'Export failed',
      'parallel.exportEmpty': 'neither side chat has an answer to export yet',
      'parallel.exportTitle': 'Side-chat comparison',
      'parallel.exportMainLine': 'Main line',
      'parallel.exportForkPoint': 'Fork point',
      'parallel.exportPreferred': 'Preferred answer',
      'parallel.exportNoPreferred': 'No preferred answer selected',
      'parallel.exportNoAnswer': '(this side chat has no answer yet)',
      'parallel.exportLatest': 'latest turn',
      'selection.noSession': 'no session is open right now',
    }

    //#region action-status

    /** The one page-level action failure currently visible. */
    let actionStatus

    /** One readable message for an error of unknown shape. */
    function errorMessage(error) {
      return error instanceof Error && error.message !== '' ? error.message : String(error)
    }

    /** Take down the current action status, if any. */
    function dismissActionStatus() {
      if (actionStatus === undefined) return
      const close = actionStatus
      actionStatus = undefined
      close()
    }

    /**
     * Announce one failed action without blocking the page or auto-running it again.
     * Retry is an explicit user choice; a successful retry simply clears the message.
     *
     * @param {(key: string) => string} t - locale lookup.
     * @param {string} message - what failed, including the host or UI reason.
     * @param {(() => unknown) | undefined} [onRetry] - explicit retry action.
     */
    function showActionStatus(t, message, onRetry) {
      const doc = globalThis.document
      if (doc === undefined || typeof doc.createElement !== 'function' || doc.body === undefined) {
        console.error(`dsh-side-chat: ${message}`)
        return
      }
      dismissActionStatus()
      const card = doc.createElement('div')
      const icon = doc.createElement('span')
      const text = doc.createElement('p')
      const actions = doc.createElement('div')
      card.className = 'dsc-action-status'
      card.setAttribute('role', 'alert')
      card.setAttribute('aria-live', 'assertive')
      card.setAttribute('aria-atomic', 'true')
      card.setAttribute('data-dsc-own', '')
      icon.className = 'dsc-action-status-icon'
      icon.setAttribute('aria-hidden', 'true')
      icon.textContent = '!'
      text.className = 'dsc-action-status-text'
      text.textContent = message
      actions.className = 'dsc-action-status-actions'
      let close
      if (typeof onRetry === 'function') {
        const retry = doc.createElement('button')
        retry.type = 'button'
        retry.className = 'dsc-action-status-button dsc-action-status-retry'
        retry.textContent = t('status.retry')
        retry.addEventListener('click', () => {
          close()
          Promise.resolve()
            .then(onRetry)
            .catch((error) => {
              showActionStatus(t, `${t('status.retryFailed')} — ${errorMessage(error)}`, onRetry)
            })
        })
        actions.append(retry)
      }
      const dismiss = doc.createElement('button')
      dismiss.type = 'button'
      dismiss.className = 'dsc-action-status-button'
      dismiss.textContent = t('status.dismiss')
      actions.append(dismiss)
      card.append(icon, text, actions)
      close = () => {
        if (actionStatus === close) actionStatus = undefined
        card.remove()
      }
      dismiss.addEventListener('click', close)
      doc.body.append(card)
      actionStatus = close
    }

    //#region dialog-focus

    /** Monotonic ids keep each dialog title independently addressable. */
    let dialogSequence = 0

    /**
     * Install the shared keyboard and focus contract for one modal card.
     *
     * The returned cleanup is idempotent: close handlers can be called by a
     * button, Escape, or a replaced prompt, and only the first call may move
     * focus back to the control that opened the dialog.
     *
     * @param {Document} doc - current document.
     * @param {HTMLElement} card - dialog container.
     * @param {HTMLElement} title - dialog heading.
     * @param {HTMLElement} initial - control to focus first.
     * @param {HTMLElement[]} focusables - controls in visual order.
     * @param {() => void} onEscape - cancel/close callback.
     * @returns {() => void} cleanup that removes listeners and restores focus.
     */
    function installDialogFocus(doc, card, title, initial, focusables, onEscape) {
      const previous = doc.activeElement
      const id = 'dsc-side-chat-dialog-' + String(++dialogSequence)
      title.setAttribute('id', id)
      card.setAttribute('aria-labelledby', id)
      const available = () => focusables.filter((node) =>
        node !== undefined && node.hidden !== true && node.disabled !== true
      )
      const onKey = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault?.()
          event.stopPropagation()
          onEscape()
          return
        }
        if (event.key !== 'Tab') return
        const controls = available()
        if (controls.length === 0) {
          event.preventDefault?.()
          return
        }
        const index = controls.indexOf(doc.activeElement)
        if (event.shiftKey && index <= 0) {
          event.preventDefault?.()
          controls[controls.length - 1].focus()
          return
        }
        if (!event.shiftKey && (index < 0 || index === controls.length - 1)) {
          event.preventDefault?.()
          controls[0].focus()
        }
      }
      doc.addEventListener('keydown', onKey, true)
      initial?.focus()
      let released = false
      return () => {
        if (released) return
        released = true
        doc.removeEventListener('keydown', onKey, true)
        if (previous !== null && previous !== undefined && previous.isConnected !== false && typeof previous.focus === 'function') {
          previous.focus()
        }
      }
    }

    //#endregion

    //#region address

    /**
     * Build the resource address of one side-chat tab.
     * @param {string} childSessionId - the forked (or freshly created) session.
     * @param {string | undefined} parentSessionId - the session it came from; absent for a blank side chat.
     * @param {number | null} atSeq - closing seq of the turn the fork was taken from, or null for the latest turn.
     * @returns {string} `dsh-resource://sidechat/session/<child>?parent=…&at=…`
     */
    function buildAddress(childSessionId, parentSessionId, atSeq) {
      const query = new URLSearchParams()
      if (typeof parentSessionId === 'string' && parentSessionId !== '') {
        query.set('parent', parentSessionId)
      }
      // A side chat started from a selection is forked at whatever turn was
      // latest, so it has no fork point to record.
      if (Number.isFinite(atSeq)) query.set('at', String(atSeq))
      const suffix = query.toString()
      return `${PREFIX}${encodeURIComponent(childSessionId)}${suffix === '' ? '' : `?${suffix}`}`
    }

    /**
     * Parse a side-chat address.
     * @param {string} value - candidate address.
     * @returns {{address: string, childSessionId: string, parentSessionId: string | null, atSeq: number | null} | undefined}
     */
    function parseAddress(value) {
      let url
      try {
        url = new URL(value)
      } catch {
        return undefined
      }
      if (url.protocol !== 'dsh-resource:') return undefined
      if (url.hostname.toLowerCase() !== PROTOCOL) return undefined
      const parts = url.pathname.split('/').filter(Boolean)
      if (parts.length !== 2 || parts[0] !== 'session') return undefined
      const parentParam = url.searchParams.get('parent')
      const atParam = url.searchParams.get('at')
      let atSeq = null
      if (atParam !== null && atParam.trim() !== '') {
        const at = Number(atParam)
        if (!Number.isFinite(at)) return undefined
        atSeq = at
      }
      return {
        address: value,
        childSessionId: decodeURIComponent(parts[1]),
        // A blank side chat has no origin; the address simply omits it.
        parentSessionId: parentParam === null || parentParam === '' ? null : parentParam,
        atSeq,
      }
    }

    //#endregion

    //#region address lookup

    /**
     * The side chat a sidebar tab is showing.
     *
     * A tab record read through `useTabInfo` exposes its address under
     * `navigation`, while the bare records `tabsIn` returns (and the ones a
     * close handler receives) only carry the content id; both spell the same
     * address, so try both before giving up.
     *
     * @param {object} tab - a tab record from `tabsIn`, `active`, or a close handler.
     * @returns {{childSessionId: string, parentSessionId: string, atSeq: number | null} | undefined}
     */
    function addressOf(tab) {
      const fromNavigation = parseAddress(String(tab?.navigation?.address ?? ''))
      if (fromNavigation !== undefined) return fromNavigation
      return parseAddress(String(tab?.contentId ?? ''))
    }

    //#endregion

    //#region resource

    /**
     * Resolve a side-chat address into a retained session reference, for as long
     * as the tab that shows it stays open.
     * @param {object} sessions - the client `sessions` service.
     * @returns {object} resource provider for `ctx.resources.register`.
     */
    function resourceProvider(sessions) {
      return {
        protocol: PROTOCOL,
        async *open(address, { signal }) {
          const parsed = parseAddress(address)
          if (parsed === undefined) {
            throw new Error(`dsh-side-chat: invalid side-chat address "${address}"`)
          }
          if (signal.aborted) return
          await registerConsultation(parsed.childSessionId)
          if (signal.aborted) return
          const reference = sessions.retain(parsed.childSessionId, {
            source: 'sidebarChat',
            signal,
          })
          try {
            yield { ok: true, value: { ...parsed, reference } }
            await waitForAbort(signal)
          } finally {
            reference.release()
          }
        },
      }
    }

    /**
     * Resolve once `signal` aborts; the resource stays retained until then.
     * @param {AbortSignal} signal - resource lifetime signal.
     * @returns {Promise<void>}
     */
    function waitForAbort(signal) {
      return new Promise((resolve) => {
        if (signal.aborted) {
          resolve()
          return
        }
        signal.addEventListener('abort', () => resolve(), { once: true })
      })
    }

    //#endregion

    //#region fork

    /**
     * Fork a turn into a side chat and show it in the right sidebar.
     *
     * Deliberately does NOT call `uiWorkspace.openSession`: the fork must not
     * take over the main window, that is the whole difference from Branch.
     *
     * @param {object} ctx - client root context.
     * @param {string} parentSessionId - session the turn belongs to.
     * @param {number} atSeq - closing seq of the turn.
     * @param {(key: string) => string} [t] - dictionary lookup for the tab title.
     * @returns {Promise<string>} the forked session id.
     */
    async function openSideChat(ctx, parentSessionId, atSeq, t, placement) {
      const options = { sessionId: parentSessionId, increaseTitle: false }
      // Omitting `atSeq` asks the host for the latest completed turn.
      if (Number.isFinite(atSeq)) options.atSeq = atSeq
      const childSessionId = await ctx.sessions.fork(options)
      rememberOrigin(childSessionId, parentSessionId, atSeq)
      await registerConsultation(childSessionId)
      ctx.sidebarRight.openResource(
        buildAddress(childSessionId, parentSessionId, atSeq),
        placement,
      )
      // Fire and forget: a title is cosmetic, the tab is already open.
      void labelSideChat(ctx, childSessionId, t)
      return childSessionId
    }

    /**
     * Fork the same turn into a second right-sidebar pane for comparison.
     *
     * `preferNewPane` is the sidebar's own fallback-safe placement: it splits
     * only when the two-pane budget and the width rule allow it, otherwise the
     * side chat still opens in the current pane.
     *
     * @param {object} ctx - client root context.
     * @param {string} parentSessionId - main-line session.
     * @param {number | null} atSeq - closing seq, or null for the latest turn.
     * @param {(key: string) => string} [t] - dictionary lookup.
     * @returns {Promise<string>} the second side-chat session.
     */
    function openParallelSideChat(ctx, parentSessionId, atSeq, t) {
      return openSideChat(ctx, parentSessionId, atSeq, t, { preferNewPane: true })
    }

    /**
     * Open a side chat that carries nothing over from the main line.
     *
     * Not every question beside your work is a follow-up: sometimes it is "what
     * does this regex do", and paying for the main line's history — and letting
     * it shape the answer — is wrong. A blank side chat is an ordinary new
     * session placed in the sidebar: it has no origin, no carry-back button, and
     * no relationship with the line it was opened from beyond the directory the
     * two share.
     *
     * @param {object} ctx - client root context.
     * @param {string | undefined} cwd - directory to start in, normally the current session's.
     * @param {(key: string) => string} [t] - dictionary lookup for the tab title.
     * @returns {Promise<string>} the created session id.
     */
    async function openBlankSideChat(ctx, cwd, t) {
      const options = typeof cwd === 'string' && cwd !== '' ? { cwd } : {}
      const childSessionId = await ctx.sessions.create(options)
      await registerConsultation(childSessionId)
      ctx.sidebarRight.openResource(buildAddress(childSessionId, undefined, null))
      void labelSideChat(ctx, childSessionId, t)
      return childSessionId
    }

    /** Compose the reviewable seed placed in a question-discussion side chat. */
    function questionPrompt(pending, t) {
      const lines = [t('question.promptIntro'), '']
      for (let index = 0; index < pending.questions.length; index += 1) {
        const question = pending.questions[index]
        if (question === null || typeof question !== 'object') continue
        const heading = typeof question.header === 'string' && question.header.trim() !== ''
          ? question.header.trim() + ' — ' + String(question.question ?? '')
          : String(question.question ?? '')
        lines.push('Q' + String(index + 1) + ': ' + heading)
        if (typeof question.detail === 'string' && question.detail.trim() !== '') {
          lines.push(t('question.detail') + ': ' + question.detail.trim())
        }
        if (Array.isArray(question.options) && question.options.length > 0) {
          lines.push(t('question.options') + ':')
          for (const option of question.options) {
            if (option === null || typeof option !== 'object') continue
            const label = String(option.label ?? '').trim()
            const description = typeof option.description === 'string' ? option.description.trim() : ''
            lines.push('- ' + label + (description === '' ? '' : ': ' + description))
          }
        }
        if (question.multiSelect === true) lines.push(t('question.multi'))
        lines.push('')
      }
      lines.push(t('question.promptAsk'))
      return lines.join('\n').slice(0, MAX_QUESTION_PROMPT)
    }

    /** Re-focus an existing discussion side chat, or reopen its sidebar resource. */
    function revealQuestionDiscussion(ctx, parentSessionId, childSessionId) {
      const tabs = typeof ctx.sidebarRight?.tabsIn === 'function'
        ? ctx.sidebarRight.tabsIn(parentSessionId)
        : []
      for (const tab of tabs ?? []) {
        if (tab?.kind !== KIND) continue
        const parsed = addressOf(tab)
        if (parsed?.childSessionId !== childSessionId) continue
        ctx.sidebarRight.focus(tab.id)
        return
      }
      const origin = origins.get(childSessionId)
      ctx.sidebarRight.openResource(buildAddress(childSessionId, parentSessionId, origin?.atSeq ?? null))
    }

    /**
     * Open or reuse one side chat for a pending question. The prompt is only a
     * draft: the user still decides whether to send it, and the pending answer
     * itself is never touched.
     */
    async function discussQuestion(ctx, parentSessionId, pending, t) {
      const key = String(parentSessionId) + '|' + String(pending.key ?? pending.callId ?? pending.questions.map((question) => question.id).join(','))
      let childSessionId = questionDiscussions.get(key)
      if (childSessionId === undefined) {
        childSessionId = await openSideChat(ctx, parentSessionId, undefined, t)
        questionDiscussions.set(key, childSessionId)
      } else {
        revealQuestionDiscussion(ctx, parentSessionId, childSessionId)
      }
      if (!questionDrafts.has(key)) {
        const drafted = await draftInto(ctx, childSessionId, questionPrompt(pending, t))
        if (!drafted) throw new Error(t('question.draftFailed'))
        questionDrafts.add(key)
      }
      return childSessionId
    }

    /**
     * Register the safe policy as soon as a side-chat session is known.
     *
     * The tab mounts a control that also queries this route, but registering at
     * creation and resource-open time closes the window between a fresh or
     * restored Agent and the first painted composer. Failure is non-fatal:
     * profiles without the host route still render the tab.
     *
     * @param sessionId - child session to mark as consultation.
     * @returns {Promise<void>} resolves after the host records or refuses the policy.
     */
    async function registerConsultation(sessionId) {
      if (typeof sessionId !== 'string' || sessionId === '') return
      await fetch(MODE_URL, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'X-Side-Chat': '1' },
        body: JSON.stringify({ sessionId, mode: 'consult' }),
      }).catch(() => {})
    }

    /**
     * Give a fresh fork a title that says what it is.
     *
     * A fork inherits its parent's title verbatim, so the session list fills up
     * with rows that are impossible to tell apart. Stamping the moment the side
     * chat was branched makes each row distinguishable at a glance. The rename is
     * best effort: a side chat that keeps the inherited title still works.
     *
     * @param {object} ctx - client root context.
     * @param {string} childSessionId - the forked session.
     * @param {(key: string) => string} [t] - dictionary lookup for the prefix.
     * @returns {Promise<void>} resolves whether or not the rename landed.
     */
    async function labelSideChat(ctx, childSessionId, t) {
      // A fork copies its parent's durable title, so a handful of side chats fills
      // the list with identical rows. `sessions.using` is the supported way to
      // reach a session handle (`binding.session`), and that handle is what owns
      // `rename`; there is no service-level rename to call instead.
      //
      // Comparison pairs are often opened within the same minute, where a
      // minute stamp alone is identical. Marking both members of the pair from
      // their origin keeps their rows distinguishable after the sidebar closes.
      if (typeof ctx.sessions.using !== 'function') return
      const origin = origins.get(childSessionId)
      const paired = origin !== undefined && origins.size > 1 && [...origins.keys()].some((id) => id !== childSessionId && parallelSibling(ctx, id) === childSessionId)
      const prefix = typeof t === 'function'
        ? t(paired ? 'chat.parallelPrefix' : 'chat.prefix')
        : paired ? 'Side chat · compare · ' : 'Side chat · '
      const title = `${prefix}${clockLabel(new Date())}`
      try {
        await ctx.sessions.using(childSessionId, { source: 'sidebarChat' }, async (reference) => {
          const session = reference?.binding?.session
          if (typeof session?.rename !== 'function') return undefined
          const result = await session.rename(title)
          if (result?.ok !== true) console.warn('dsh-side-chat: rename failed', result)
          return undefined
        })
      } catch (error) {
        // A title is cosmetic: never let it fail the open.
        console.warn('dsh-side-chat: rename failed', error)
      }
    }

    /**
     * Render a wall-clock moment as `MM-DD HH:mm`, the smallest stamp that stays
     * readable in a narrow session row.
     * @param {Date} moment - when the side chat was branched.
     * @returns {string} the stamp.
     */
    function clockLabel(moment) {
      const pad = (value) => String(value).padStart(2, '0')
      const date = `${pad(moment.getMonth() + 1)}-${pad(moment.getDate())}`
      return `${date} ${pad(moment.getHours())}:${pad(moment.getMinutes())}`
    }

    //#endregion

    //#region origins

    /**
     * Record where a side chat came from, so its turn footer can offer
     * `carry back` even after a reload rebuilt the sidebar tabs.
     * @param {string} childSessionId - forked session.
     * @param {string} parentSessionId - session it came from.
     * @param {number | null} atSeq - closing seq of the turn, or null when there is none.
     */
    function rememberOrigin(childSessionId, parentSessionId, atSeq) {
      origins.set(childSessionId, { parentSessionId, atSeq })
      originRevision += 1
      try {
        const stored = {}
        for (const [child, origin] of origins) stored[child] = origin
        globalThis.localStorage?.setItem(STORE_KEY, JSON.stringify(stored))
      } catch {
        // A browser with storage disabled still works; the map is in memory.
      }
    }

    /** Reload the child → origin map written by an earlier page load. */
    function restoreOrigins() {
      let parsed
      try {
        const raw = globalThis.localStorage?.getItem(STORE_KEY)
        if (typeof raw !== 'string' || raw === '') return
        parsed = JSON.parse(raw)
      } catch {
        return
      }
      if (parsed === null || typeof parsed !== 'object') return
      for (const [child, origin] of Object.entries(parsed)) {
        if (origin === null || typeof origin !== 'object') continue
        if (typeof origin.parentSessionId !== 'string' || origin.parentSessionId === '') continue
        if (origin.atSeq !== null && origin.atSeq !== undefined && (typeof origin.atSeq !== 'number' || !Number.isFinite(origin.atSeq))) continue
        origins.set(child, { parentSessionId: origin.parentSessionId, atSeq: origin.atSeq ?? null })
        originRevision += 1
      }
    }

    /**
     * Where a session was forked from, when this browser opened it as a side chat.
     *
     * The forward map only knows side chats this browser opened. Any other fork —
     * one made by the built-in Branch command, or one this browser opened before
     * the map existed — is still a fork, and its catalog row names the parent:
     * that is enough to offer `carry back`, which is what the user wanted from
     * the row in the first place. Subagent children are excluded: their parent
     * line is a delegation, not a conversation that could take a conclusion back.
     *
     * @param {object} ctx - client root context.
     * @param {string} sessionId - candidate session.
     * @returns {{parentSessionId: string, atSeq: number | null} | undefined}
     */
    function originOf(ctx, sessionId) {
      const known = origins.get(sessionId)
      if (known !== undefined) return known
      const summary = ctx.sessions.list?.getSnapshot()?.byId?.[sessionId]
      if (summary === undefined || summary === null) return undefined
      if (summary.origin === 'subagent') return undefined
      // DSH's client catalog exposes lineage as `parentId`; accept the old
      // field only as a compatibility fallback.
      const parent = typeof summary.parentId === 'string' ? summary.parentId : summary.parentSessionId
      if (typeof parent !== 'string' || parent === '') return undefined
      return { parentSessionId: parent, atSeq: null }
    }

    //#endregion

    //#region retirement

    /** The archive question currently on screen, if any. */
    let archivePrompt

    /**
     * Take down whatever archive question is on screen.
     *
     * Two closes in a row must not stack two questions about two different
     * sessions on top of each other: the second one wins, and the first is
     * simply dropped unanswered (which means "keep").
     */
    function dismissArchivePrompt() {
      if (archivePrompt === undefined) return
      const open = archivePrompt
      archivePrompt = undefined
      open()
    }

    /**
     * Ask, in the sidebar's own idiom, whether a closed side chat should be archived.
     *
     * `window.confirm` blocks the whole page and looks like a browser warning; a
     * panel that belongs to the sidebar keeps the question where the thing being
     * decided lives. The tab is already gone by the time the close handler runs,
     * so this is an offer about a closed chat, not a veto: ignoring it keeps the
     * session exactly where it was.
     *
     * @param {(key: string) => string} t - dictionary lookup.
     * @param {(choice: 'archive' | 'keep') => void} decide - called once, with the answer.
     * @returns {void}
     */
    function askArchive(t, decide) {
      const doc = globalThis.document
      if (doc === undefined || typeof doc.createElement !== 'function') {
        decide('keep')
        return
      }
      dismissArchivePrompt()
      const card = doc.createElement('div')
      card.className = 'dsc-dialog'
      card.setAttribute('role', 'dialog')
      card.setAttribute('aria-modal', 'true')
      card.setAttribute('data-dsc-own', '')
      const title = doc.createElement('p')
      title.className = 'dsc-dialog-title'
      title.textContent = t('close.archiveTitle')
      const body = doc.createElement('p')
      body.className = 'dsc-dialog-body'
      body.textContent = t('close.archivePrompt')
      const actions = doc.createElement('div')
      actions.className = 'dsc-dialog-actions'
      const keep = doc.createElement('button')
      keep.type = 'button'
      keep.className = 'dsc-dialog-button'
      keep.textContent = t('close.keep')
      const archive = doc.createElement('button')
      archive.type = 'button'
      archive.className = 'dsc-dialog-button dsc-dialog-primary'
      archive.textContent = t('close.archive')
      actions.append(keep, archive)
      card.append(title, body, actions)

      let settled = false
      let releaseFocus = () => {}
      const close = () => {
        if (settled) return
        settled = true
        releaseFocus()
        card.remove()
        if (archivePrompt === close) archivePrompt = undefined
      }
      const choose = (choice) => {
        // A replaced card keeps its buttons; they must not answer for a
        // question that is no longer on screen.
        if (settled) return
        close()
        decide(choice)
      }
      keep.addEventListener('click', () => choose('keep'))
      archive.addEventListener('click', () => choose('archive'))
      doc.body.append(card)
      archivePrompt = close
      releaseFocus = installDialogFocus(doc, card, title, archive, [keep, archive], () => choose('keep'))
    }

    /**
     * Offer to archive the side chat whose tab was just closed.
     *
     * A side chat is a real session, and a fork never disappears on its own: every
     * one the user is done with stays in the workspace list and buries the
     * conversations they come back to. Closing the tab is the one moment they have
     * clearly stopped using it, so that is when we ask. Declining leaves the
     * session exactly where it was.
     *
     * @param {object} ctx - client root context.
     * @param {string} childSessionId - the side chat whose tab was closed.
     * @param {(key: string) => string} [t] - dictionary lookup for the question.
     * @returns {void}
     */
    function retireSideChat(ctx, childSessionId, t) {
      const ask = typeof t === 'function' ? t : (key) => key
      askArchive(ask, (choice) => {
        if (choice !== 'archive') return
        if (typeof ctx.uiWorkspace?.archiveSession !== 'function') return
        const archive = () => ctx.uiWorkspace.archiveSession(childSessionId, { stopActivity: true })
        void archive().catch((error) => {
          console.warn('dsh-side-chat: archive failed', error)
          showActionStatus(ask, ask('close.archiveFailed') + ' — ' + errorMessage(error), archive)
        })
      })
    }

    //#endregion

    /**
     * Build or reuse the parent/fork-point index for the current catalog snapshot.
     * @param {object} ctx - client root context.
     * @returns {{byParent: Map<string, object[]>}} side chats grouped by parent.
     */
    function sideChatIndex(ctx) {
      const list = ctx.sessions?.list?.getSnapshot?.()
      if (list === null || typeof list !== 'object') return { byParent: new Map() }
      const cached = sideChatIndexes.get(list)
      if (cached !== undefined && cached.revision === originRevision) return cached
      const byParent = new Map()
      const listed = list.ids
      const ids = Array.isArray(listed) ? listed : Object.keys(list.byId ?? {})
      for (const id of ids) {
        const summary = list.byId?.[id]
        if (summary === undefined || summary === null) continue
        if (summary.origin === 'subagent' || summary.blank === true) continue
        const known = origins.get(id)
        const catalogParent = typeof summary.parentId === 'string' ? summary.parentId : summary.parentSessionId
        if (typeof catalogParent !== 'string' || catalogParent === '') continue
        const parent = known?.parentSessionId ?? catalogParent
        const rows = byParent.get(parent) ?? []
        rows.push({
          sessionId: id,
          title: summary.displayTitle || summary.title || id,
          parentSessionId: parent,
          atSeq: known?.atSeq ?? null,
          running: summary.running === true,
          archived: summary.archived === true || summary.archived === 'true',
        })
        byParent.set(parent, rows)
      }
      const index = { revision: originRevision, byParent }
      sideChatIndexes.set(list, index)
      return index
    }

    /**
     * Side chats that belong to one parent and can still be reopened.
     *
     * Archived sessions are excluded: DSH refuses their first turn, so a dead
     * history row would be worse than no row. The catalogs are the authority;
     * localStorage supplies the fork point when it is known.
     *
     * @param {object} ctx - client root context.
     * @param {string} parentSessionId - current main-line session.
     * @returns {Array<{sessionId: string, title: string, parentSessionId: string, atSeq: number | null, running: boolean}>} rows.
     */
    function sideChatHistory(ctx, parentSessionId) {
      const archived = new Set(ctx.workspaces?.list?.getSnapshot?.()?.archivedSessionIds ?? [])
      const rows = sideChatIndex(ctx).byParent.get(parentSessionId) ?? []
      return rows
        .filter((row) => !archived.has(row.sessionId) && row.archived !== true)
        .slice(0, 8)
    }

    /**
     * Side chats for one exact main-line turn, for that turn's badge.
     *
     * This is deliberately stricter than the recent-history list: `atSeq` must
     * match a real number, and `null`/unknown fork points are not guessed onto
     * a turn. Archived sessions are excluded because DSH will not resume them.
     *
     * @param {object} ctx - client root context.
     * @param {string} parentSessionId - main-line session.
     * @param {number} atSeq - closing sequence of the turn.
     * @returns {Array<{sessionId: string, title: string, parentSessionId: string, atSeq: number, running: boolean}>}
     */
    function sideChatsAtTurn(ctx, parentSessionId, atSeq) {
      if (!Number.isFinite(atSeq)) return []
      return sideChatHistory(ctx, parentSessionId)
        .filter((entry) => entry.atSeq === atSeq)
        .slice(0, 8)
    }

    /**
     * Focus an open side chat or reopen it in the right sidebar.
     *
     * @param {object} ctx - client root context.
     * @param {{sessionId: string, parentSessionId: string, atSeq: number | null}} entry - side chat row.
     * @returns {void}
     */
    function openExistingSideChat(ctx, entry) {
      const tabs = typeof ctx.sidebarRight?.tabsIn === 'function'
        ? ctx.sidebarRight.tabsIn(entry.parentSessionId)
        : []
      for (const tab of tabs ?? []) {
        if (tab?.kind !== KIND) continue
        const parsed = parseAddress(String(tab.navigation?.address ?? ''))
        if (parsed?.childSessionId !== entry.sessionId) continue
        ctx.sidebarRight.focus(tab.id)
        return
      }
      ctx.sidebarRight.openResource(buildAddress(entry.sessionId, entry.parentSessionId, entry.atSeq))
    }

    //#region carry-back

    /** A carry that found an occupied main draft, not a broken composer. */
    class CarryConflict extends Error {}

    /**
     * Explain an answer that carried no body at all.
     *
     * An empty 404 is not a route refusing us: it is the webserver's own
     * fallback saying it never heard of this path, which in practice means the
     * Node process predates the half that registered it.
     *
     * @param {number} status - HTTP status of an empty response.
     * @returns {string} text for the failure message.
     */
    function emptyBodyDetail(status) {
      const base = `HTTP ${status} with an empty body`
      return status === 404 ? `${base} — the host half of dsh-side-chat may not be running; restart dsh web` : base
    }

    /**
     * Turn a host reply into its JSON body, or into a reason a user can act on.
     *
     * A route that is not there answers with an empty 404, and the first version
     * of this code surfaced that as `Unexpected end of JSON input`, which says
     * nothing about what went wrong. The status and the body head travel in the
     * message instead, so the button's tooltip is a diagnosis.
     *
     * @param {object} response - fetch response.
     * @param {string} what - the operation, for the message.
     * @returns {Promise<any>} the parsed body of a successful reply.
     */
    async function readReply(response, what) {
      const raw = await response.text()
      let body
      if (raw !== '') {
        try {
          body = JSON.parse(raw)
        } catch {
          body = undefined
        }
      }
      if (response.ok !== true || body?.ok !== true) {
        const detail =
          typeof body?.error === 'string'
            ? body.error
            : raw === ''
              ? emptyBodyDetail(response.status)
              : `HTTP ${response.status}: ${raw.slice(0, 200)}`
        throw new Error(`${what}: ${detail}`)
      }
      return body
    }

    /**
     * Ask the host for a side chat's newest answer text.
     *
     * The parent travels with the request because the host proves ownership
     * before it reads: a session id alone is not a licence to read its prose.
     *
     * @param {string} childSessionId - side chat to read.
     * @param {string} parentSessionId - session this side chat was forked from.
     * @returns {Promise<{text: string, turn: number | null}>}
     */
    async function fetchAnswer(childSessionId, parentSessionId) {
      const url = `${HANDOFF_URL}?child=${encodeURIComponent(childSessionId)}&parent=${encodeURIComponent(parentSessionId)}`
      const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store' })
      const body = await readReply(response, 'carry-back')
      if (typeof body.text !== 'string' || body.text.trim() === '') {
        throw new Error('this side chat has no answer yet')
      }
      return { text: body.text, turn: typeof body.turn === 'number' ? body.turn : null }
    }

    /** How long a side chat gets to answer the summarise request before we carry what is already there. */
    const SUMMARY_TIMEOUT_MS = 120000

    /** How often the carry-back looks for the summary while the side chat writes it. */
    const SUMMARY_POLL_MS = 1500

    /**
     * Wait a while without a timer dependency.
     * @param {number} ms - how long.
     * @returns {Promise<void>}
     */
    function sleep(ms) {
      return new Promise((resolve) => {
        setTimeout(resolve, ms)
      })
    }

    /**
     * Whether a session is mid-turn right now.
     *
     * The catalog row is the only running indicator the client has, and it is
     * what the sidebar title pulses off, so the same source decides when a
     * summary is finished.
     *
     * @param {object} ctx - client root context.
     * @param {string} sessionId - session to inspect.
     * @returns {boolean}
     */
    function isRunning(ctx, sessionId) {
      const row = ctx.sessions?.list?.getSnapshot?.()?.byId?.[sessionId]
      return row?.running === true
    }

    /**
     * Ask a side chat to condense itself, and wait for the condensed answer.
     *
     * A long side chat is a bad thing to paste into a main line: the reasoning
     * that got there is already spent, and only the conclusion still matters.
     * So the carry is two steps — the side chat writes the conclusion, then that
     * conclusion travels. The extra turn is visible in the side chat on purpose;
     * it is the model's own summary, not the plugin's.
     *
     * @param {object} ctx - client root context.
     * @param {string} childSessionId - side chat to condense.
     * @param {string} parentSessionId - session it was forked from, for the host's ownership check.
     * @param {{text: string, turn: number | null}} before - the answer that was there before asking.
     * @param {object} t - locale lookup.
     * @returns {Promise<string>} the summary.
     */
    async function summarize(ctx, childSessionId, parentSessionId, before, t) {
      await ctx.sessions.using(childSessionId, { source: 'sidebarChat' }, async (reference) => {
        const outcome = await reference.binding.session.prompt(
          [{ type: 'text', text: t('carry.summaryPrompt') }],
          'queue',
        )
        if (outcome?.ok !== true) {
          throw new Error(`the side chat refused to summarise: ${describeResult(outcome)}`)
        }
        return undefined
      })
      const deadline = Date.now() + SUMMARY_TIMEOUT_MS
      while (Date.now() < deadline) {
        await sleep(SUMMARY_POLL_MS)
        if (isRunning(ctx, childSessionId)) continue
        const answer = await fetchAnswer(childSessionId, parentSessionId).catch((error) => {
          console.warn('dsh-side-chat: summary not readable yet', error)
          return undefined
        })
        const nextTurn = answer !== undefined && before.turn !== null && answer.turn !== null
          ? answer.turn > before.turn
          : answer !== undefined && answer.text !== before.text
        if (answer !== undefined && answer.text.trim() !== '' && nextTurn) return answer.text
      }
      throw new Error(t('action.carryTimedOut'))
    }

    /**
     * The other side chat forked from the same turn.
     *
     * A comparison pair is identified by origin, not by adjacency on screen:
     * the sidebar may have other tabs between them, either pane may be
     * collapsed, and only the open resource records know which child came from
     * where.
     *
     * @param {object} ctx - client root context.
     * @param {string} childSessionId - side chat whose sibling is wanted.
     * @returns {string} sibling session id, or empty when this is not a pair.
     */
    /**
     * Stable key for one comparison pair.
     *
     * Both session ids are part of the key. Two pairs forked from the same
     * parent at the same turn are distinct, and a newly opened pair must not
     * inherit an older pair's preferred answer.
     *
     * @param {string} childSessionId - first member.
     * @param {string} siblingSessionId - second member.
     * @returns {string}
     */
    function parallelPairKey(childSessionId, siblingSessionId) {
      return [childSessionId, siblingSessionId].sort().join('|')
    }

    /**
     * Pair key for one side chat, or empty when this browser never opened it.
     *
     * @param {object} ctx - client root context.
     * @param {string} childSessionId - side chat to key.
     * @returns {string}
     */
    function parallelKeyOf(ctx, childSessionId) {
      const sibling = parallelSibling(ctx, childSessionId)
      if (sibling !== '') return parallelPairKey(childSessionId, sibling)
      for (const pairKey of preferredParallel.keys()) {
        if (pairKey.split('|').includes(childSessionId)) return pairKey
      }
      return ''
    }

    /**
     * Which member of the pair is currently preferred, if any.
     *
     * @param {object} ctx - client root context.
     * @param {string} childSessionId - side chat to inspect.
     * @returns {string} preferred session id, or empty.
     */
    function preferredParallelOf(ctx, childSessionId) {
      for (const [pairKey, preferred] of preferredParallel) {
        const members = pairKey.split('|')
        if (members.includes(childSessionId) && (preferred === childSessionId || members.includes(preferred))) {
          return preferred
        }
      }
      const pairKey = parallelKeyOf(ctx, childSessionId)
      return pairKey === '' ? '' : preferredParallel.get(pairKey) ?? ''
    }

    /**
     * Toggle one member of a comparison pair as the preferred answer.
     *
     * Clicking the currently preferred member again clears the choice; clicking
     * the other member moves it. This remains presentation state and does not
     * touch either side chat.
     *
     * @param {object} ctx - client root context.
     * @param {string} childSessionId - side chat the user picked.
     * @returns {string} the preferred session id, or empty when cleared.
     */
    function preferParallel(ctx, childSessionId) {
      const pairKey = parallelKeyOf(ctx, childSessionId)
      if (pairKey === '') throw new Error('this side chat has no comparison partner')
      if (preferredParallel.get(pairKey) === childSessionId) preferredParallel.delete(pairKey)
      else preferredParallel.set(pairKey, childSessionId)
      persistPreferences()
      notifyPreferred(pairKey)
      return preferredParallel.get(pairKey) ?? ''
    }

    /**
     * Carry the pair's preferred answer through the normal reviewed carry path.
     *
     * This is called from either pane, so it deliberately ignores the current
     * browser selection: that selection may belong to the other side chat. The
     * preferred side chat still supplies its own last answer and summary.
     *
     * @param {object} ctx - client root context.
     * @param {string} childSessionId - either member of the comparison pair.
     * @param {{inject?: boolean}} [options] - review defaults, notably Shift context.
     * @param {(key: string) => string} t - dictionary lookup.
     * @param {Map<string, {submit: () => void}>} composerActions - mounted parent InputActions.
     * @returns {Promise<'drafted' | 'continued' | 'injected' | 'cancelled'>}
     */
    async function carryPreferred(ctx, childSessionId, options, t, composerActions) {
      const preferred = preferredParallelOf(ctx, childSessionId)
      if (preferred === '') throw new Error(t('parallel.noPreferred'))
      const origin = origins.get(preferred)
      if (origin === undefined) throw new Error(t('parallel.noPreferred'))
      return carryBack(ctx, preferred, origin, { ...options, selection: false }, t, composerActions)
    }
    /** Persist the comparison preference map; failure leaves memory intact. */
    function persistPreferences() {
      try {
        const stored = {}
        for (const [pairKey, preferred] of preferredParallel) stored[pairKey] = preferred
        globalThis.localStorage?.setItem(PREFERENCE_KEY, JSON.stringify(stored))
      } catch {
        // A browser with storage disabled still keeps the in-memory choice.
      }
    }

    /** Reload a comparison preference map written by an earlier page load. */
    function restorePreferences() {
      let parsed
      try {
        const raw = globalThis.localStorage?.getItem(PREFERENCE_KEY)
        if (typeof raw !== 'string' || raw === '') return
        parsed = JSON.parse(raw)
      } catch {
        return
      }
      if (parsed === null || typeof parsed !== 'object') return
      for (const [pairKey, preferred] of Object.entries(parsed)) {
        if (pairKey === '' || typeof preferred !== 'string' || preferred === '') continue
        preferredParallel.set(pairKey, preferred)
      }
    }

    function parallelSibling(ctx, childSessionId) {
      const origin = origins.get(childSessionId)
      if (origin === undefined) return ''
      // Only side chats currently open in the right column can form a visible
      // comparison. A third fork of the same turn, or a fork that exists only
      // in the session list, must not be assigned to an unrelated pair.
      const tabs = typeof ctx.sidebarRight?.tabsIn === 'function'
        ? ctx.sidebarRight.tabsIn(origin.parentSessionId)
        : []
      const peers = []
      for (const tab of tabs ?? []) {
        if (tab?.kind !== KIND) continue
        const parsed = addressOf(tab)
        if (parsed === undefined) continue
        const other = origins.get(parsed.childSessionId)
        if (other === undefined) continue
        if (other.parentSessionId === origin.parentSessionId && other.atSeq === origin.atSeq) {
          peers.push(parsed.childSessionId)
        }
      }
      if (peers.length !== 2 || !peers.includes(childSessionId)) return ''
      return peers.find((id) => id !== childSessionId) ?? ''
    }

    /**
     * Queue one turn on one side chat through the same session prompt path the
     * summary uses.
     *
     * @param {object} ctx - client root context.
     * @param {string} sessionId - recipient side chat.
     * @param {string} text - question body.
     * @returns {Promise<void>}
     */
    async function promptSideChat(ctx, sessionId, text) {
      await ctx.sessions.using(sessionId, { source: 'sidebarChat' }, async (reference) => {
        const outcome = await reference.binding.session.prompt(
          [{ type: 'text', text }],
          'queue',
        )
        if (outcome?.ok !== true) {
          throw new Error(`the side chat refused the question: ${describeResult(outcome)}`)
        }
        return undefined
      })
    }

    /**
     * Choose a routable model different from the sibling's current model.
     *
     * A comparison that uses the same model twice is usually just sampling
     * noise. The plugin does not keep its own model list: it asks the native
     * per-session directory for the available groups and submits the choice
     * through the same select path as the composer's model seat.
     *
     * @param {object} ctx - client root context.
     * @param {string} sessionId - side chat whose model should change.
     * @param {string} siblingSessionId - the other side chat to differ from.
     * @param {(key: string) => string} t - dictionary lookup.
     * @returns {Promise<string>} the chosen `provider/model` pair.
     */
    async function switchComparisonModel(ctx, sessionId, siblingSessionId, t) {
      const directories = typeof ctx.get === 'function' ? ctx.get('modelDirectories') : undefined
      if (directories === undefined || typeof directories.directoryFor !== 'function') {
        throw new Error(t('parallel.modelUnavailable'))
      }
      const own = directories.directoryFor(sessionId)
      const sibling = directories.directoryFor(siblingSessionId)
      const ownState = await own.load()
      const siblingState = await sibling.load()
      const siblingCurrent = siblingState.current
      const ownCurrent = ownState.current
      const candidates = []
      for (const group of ownState.groups) {
        for (const model of group.models) {
          if (siblingCurrent !== null && siblingCurrent.provider === group.id && siblingCurrent.model === model.id) continue
          candidates.push({
            provider: group.id,
            model: model.id,
            ...(model.reasoning?.defaultEffort === undefined
              ? {}
              : { reasoningEffort: model.reasoning.defaultEffort }),
          })
        }
      }
      // Prefer a route that also differs from this pane's current model. The
      // first click on a fresh pair must visibly change this side, not submit
      // the exact value already shown by its composer model seat.
      const chosen = candidates.find((candidate) =>
        ownCurrent === null || ownCurrent.provider !== candidate.provider || ownCurrent.model !== candidate.model
      ) ?? candidates[0]
      if (chosen === undefined) throw new Error(t('parallel.noModel'))
      const result = await own.select(chosen)
      if (result?.ok !== true) {
        throw new Error(`${result?.error?.code ?? 'model selection failed'}: ${result?.error?.message ?? 'unknown error'}`)
      }
      return `${chosen.provider}/${chosen.model}`
    }

    /**
     * Build a Markdown snapshot of one comparison pair.
     *
     * Both answers come through the ownership-checked handoff route; the export
     * itself never writes a session. A missing answer stays labelled instead
     * of failing the whole comparison, because one side may still be running.
     *
     * @param {object} ctx - client root context.
     * @param {string} childSessionId - either member of the pair.
     * @param {(key: string) => string} t - dictionary lookup.
     * @returns {Promise<{filename: string, markdown: string}>} download payload.
     */
    async function exportComparison(ctx, childSessionId, t) {
      const sibling = parallelSibling(ctx, childSessionId)
      if (sibling === '') throw new Error(t('parallel.missing'))
      const origin = origins.get(childSessionId)
      if (origin === undefined) throw new Error(t('parallel.missing'))
      const preferred = preferredParallelOf(ctx, childSessionId)
      const members = [childSessionId, sibling]
      const answers = await Promise.all(members.map(async (sessionId) => {
        try {
          const answer = await fetchAnswer(sessionId, origin.parentSessionId)
          return { sessionId, answer }
        } catch (error) {
          if (error instanceof Error && /no answer yet/.test(error.message)) return { sessionId, answer: undefined }
          throw error
        }
      }))
      if (answers.every(({ answer }) => answer === undefined)) throw new Error(t('parallel.exportEmpty'))
      const stamp = new Date().toISOString()
      const lines = [
        `# ${t('parallel.exportTitle')}`,
        '',
        `- ${t('parallel.exportMainLine')}: \`${origin.parentSessionId}\``,
        `- ${t('parallel.exportForkPoint')}: ${Number.isFinite(origin.atSeq) ? `\`${origin.atSeq}\`` : t('parallel.exportLatest')}`,
        `- ${t('parallel.exportPreferred')}: ${
          preferred === '' ? t('parallel.exportNoPreferred') : `\`${preferred}\``
        }`,
        `- Exported: ${stamp}`,
        '',
      ]
      for (const { sessionId, answer } of answers) {
        const label = preferred !== '' && preferred === sessionId
          ? `${sessionId} · ${t('parallel.exportPreferred')}`
          : sessionId
        lines.push(`## ${label}`, '')
        if (answer === undefined) lines.push(t('parallel.exportNoAnswer'), '')
        else lines.push(answer.text.trim(), '', `_turn: ${answer.turn ?? t('parallel.exportLatest')}_`, '')
      }
      const safe = origin.parentSessionId.replace(/[^A-Za-z0-9._-]+/g, '-')
      const fork = Number.isFinite(origin.atSeq) ? String(origin.atSeq) : 'latest'
      return {
        filename: `dsh-side-chat-compare-${safe}-${fork}.md`,
        markdown: lines.join('\n'),
      }
    }
    /**
     * Ask both side chats in a comparison pair the same question.
     *
     * This is intentionally two independent turns, not shared state: each side
     * chat keeps its own model, transcript, tools, and carry-back path. If one
     * accepts and the other refuses, the error names the recipient that failed
     * instead of pretending both succeeded.
     *
     * @param {object} ctx - client root context.
     * @param {string} sourceSessionId - side chat the control was pressed in.
     * @param {string} text - question body.
     * @param {(key: string) => string} t - dictionary lookup.
     * @returns {Promise<string>} the sibling session id.
     */
    async function askBothSideChats(ctx, sourceSessionId, text, t, siblingText) {
      const sibling = parallelSibling(ctx, sourceSessionId)
      if (sibling === '') throw new Error(t('parallel.missing'))
      const question = text.trim()
      if (question === '') throw new Error(t('parallel.empty'))
      const separate = typeof siblingText === 'string'
      const siblingQuestion = separate ? siblingText.trim() : question
      if (separate && siblingQuestion === '') throw new Error(t('parallel.empty'))
      const recipients = [sourceSessionId, sibling]
      const failures = []
      await Promise.all(recipients.map(async (sessionId) => {
        try {
          await promptSideChat(ctx, sessionId, sessionId === sibling ? siblingQuestion : question)
        } catch (error) {
          failures.push({ sessionId, error })
        }
      }))
      if (failures.length > 0) {
        const detail = failures
          .map(({ sessionId, error }) => `${sessionId}: ${error instanceof Error ? error.message : String(error)}`)
          .join('; ')
        throw new Error(`${t('parallel.partial')} — ${detail}`)
      }
      return sibling
    }

    /**
     * Ask one or two questions for a comparison pair.
     *
     * The default remains the symmetric "Ask both" flow. The second mode lets
     * the user give each side chat a different prompt, which is useful for
     * comparing two phrasings. Both modes still produce one independent turn
     * per side chat.
     *
     * @param {(key: string) => string} t - dictionary lookup.
     * @returns {Promise<{source: string, sibling?: string} | undefined>} questions, or undefined on cancel.
     */
    function promptParallelQuestions(t) {
      const doc = globalThis.document
      const make = (tag) => {
        const node = typeof doc?.createElement === 'function' ? doc.createElement(tag) : undefined
        return node !== undefined && typeof node.addEventListener === 'function' && typeof node.setAttribute === 'function'
          ? node
          : undefined
      }
      const card = make('div')
      const title = make('h2')
      const body = make('p')
      const tabs = make('div')
      const sameTab = make('button')
      const separateTab = make('button')
      const fields = make('div')
      const firstLabel = make('label')
      const secondLabel = make('label')
      const editor = make('textarea')
      const siblingEditor = make('textarea')
      const error = make('p')
      const actions = make('div')
      const cancel = make('button')
      const send = make('button')
      const nodes = [
        card, title, body, tabs, sameTab, separateTab, fields,
        firstLabel, secondLabel, editor, siblingEditor, error, actions, cancel, send,
      ]
      if (nodes.some((node) => node === undefined)) return Promise.resolve(undefined)
      return new Promise((resolve) => {
        let separate = false
        const setMode = (next) => {
          separate = next
          sameTab.setAttribute('aria-pressed', String(!next))
          separateTab.setAttribute('aria-pressed', String(next))
          sameTab.dataset.active = next ? undefined : ''
          separateTab.dataset.active = next ? '' : undefined
          body.textContent = next ? t('parallel.separateHint') : t('parallel.body')
          firstLabel.hidden = !next
          secondLabel.hidden = !next
          siblingEditor.hidden = !next
          editor.setAttribute('aria-label', t(next ? 'parallel.currentSide' : 'parallel.questionForBoth'))
          firstLabel.textContent = t('parallel.currentSide')
          secondLabel.textContent = t('parallel.siblingSide')
          siblingEditor.setAttribute('aria-label', t('parallel.siblingSide'))
          error.textContent = ''
          ;(next ? siblingEditor : editor).focus()
        }
        card.className = 'dsc-dialog dsc-parallel'
        card.setAttribute('role', 'dialog')
        card.setAttribute('aria-modal', 'true')
        card.setAttribute('data-dsc-own', '')
        title.className = 'dsc-dialog-title'
        title.textContent = t('parallel.title')
        body.className = 'dsc-dialog-body'
        tabs.className = 'dsc-parallel-modes'
        for (const [button, active, label, next] of [
          [sameTab, true, 'parallel.sameMode', false],
          [separateTab, false, 'parallel.separateMode', true],
        ]) {
          button.type = 'button'
          button.className = 'dsc-parallel-mode'
          button.textContent = t(label)
          button.setAttribute('aria-pressed', String(active))
          button.dataset.active = active ? '' : undefined
          button.addEventListener('click', () => setMode(next))
        }
        tabs.append(sameTab, separateTab)
        fields.className = 'dsc-parallel-fields'
        firstLabel.className = 'dsc-parallel-label'
        secondLabel.className = 'dsc-parallel-label'
        editor.className = 'dsc-review-editor'
        siblingEditor.className = 'dsc-review-editor'
        editor.rows = 5
        siblingEditor.rows = 5
        fields.append(firstLabel, editor, secondLabel, siblingEditor)
        error.className = 'dsc-review-error'
        error.setAttribute('role', 'alert')
        actions.className = 'dsc-dialog-actions'
        cancel.type = 'button'
        cancel.className = 'dsc-dialog-button'
        cancel.textContent = t('parallel.cancel')
        send.type = 'button'
        send.className = 'dsc-dialog-button dsc-dialog-primary'
        send.textContent = t('parallel.send')
        actions.append(cancel, send)
        card.append(title, body, tabs, fields, error, actions)
        doc.body.append(card)
        let settled = false
        let releaseFocus = () => {}
        const finish = (value) => {
          if (settled) return
          settled = true
          releaseFocus()
          card.remove()
          resolve(value)
        }
        const choose = () => {
          const text = editor.value.trim()
          if (text === '') {
            error.textContent = t('parallel.empty')
            editor.focus()
            return
          }
          if (separate) {
            const sibling = siblingEditor.value.trim()
            if (sibling === '') {
              error.textContent = t('parallel.empty')
              siblingEditor.focus()
              return
            }
            finish({ source: text, sibling })
            return
          }
          finish({ source: text })
        }
        cancel.addEventListener('click', () => finish(undefined))
        send.addEventListener('click', choose)
        setMode(false)
        releaseFocus = installDialogFocus(
          doc,
          card,
          title,
          editor,
          [sameTab, separateTab, editor, siblingEditor, cancel, send],
          () => finish(undefined),
        )
      })
    }
    /**
     * Wrap an answer as something the main line can act on.
     *
     * The fork point is recorded as a log seq, not a turn index, so the note
     * names no round: a wrong number reads as a wrong citation.
     *
     * @param {string} text - answer body.
     * @returns {string} composer text.
     */
    function composeNote(text) {
      return `侧聊的结论：\n\n${text.trim()}`
    }

    /**
     * Wrap a hand-picked passage as something the main line can act on.
     * @param {string} text - selected passage.
     * @returns {string} composer text.
     */
    function composeQuote(text) {
      return `侧聊里引用的内容：\n\n${text.trim()}`
    }

    /** Only a passage selected inside a side chat belongs to its conclusion. */
    const SIDE_CHAT_SELECTION = '.dsc-surface'

    /** Longest selection carried back verbatim; past this it is a document, not a quote. */
    const MAX_SELECTION = 4000

    /** Upper bound on a pending-question discussion seed. */
    const MAX_QUESTION_PROMPT = 8000

    /**
     * Read the passage the user highlighted, if any.
     *
     * Selection is a browser-wide fact, not a per-tab one, so this can pick up
     * text from any pane. That is the intent: quoting what you are looking at
     * works the same whether it sits in the side chat or beside it.
     *
     * @returns {string} trimmed selection, empty when there is none.
     */
    function selectedText(source) {
      try {
        const selection = globalThis.getSelection?.()
        const text = typeof selection?.toString === 'function' ? selection.toString() : ''
        if (typeof text !== 'string') return ''
        if (source !== undefined) {
          const node = selection?.anchorNode
          const element = node === null || node === undefined
            ? null
            : node.nodeType === 1 ? node : node.parentElement
          if (element === null || typeof element?.closest !== 'function') return ''
          if (element.closest(source) === null) return ''
        }
        const trimmed = text.trim()
        return trimmed.length > MAX_SELECTION ? trimmed.slice(0, MAX_SELECTION) : trimmed
      } catch {
        return ''
      }
    }

    /**
     * Wrap a highlighted passage as a question for a side chat.
     * @param {string} text - selected passage.
     * @param {Function} t - locale lookup.
     * @returns {string} composer text.
     */
    function composeAsk(text, t) {
      return `${t('selection.prompt')}

${text.trim()}`
    }

    /**
     * Put a passage into the composer of the side chat on screen, or of a new one.
     *
     * The passage goes to the draft rather than straight out: the user asked to
     * move text, not to ask a question, so they finish the sentence.
     *
     * @param {object} ctx - client root context.
     * @param {string} text - selected passage.
     * @param {Function} t - locale lookup.
     * @returns {Promise<string>} the side chat that received it.
     */
    async function sendSelectionToSideChat(ctx, text, t) {
      const sessionId = ctx.sidebarRight?.mounted?.getSnapshot?.()
      if (typeof sessionId !== 'string' || sessionId === '') {
        throw new Error(t('selection.noSession'))
      }
      const open = typeof ctx.sidebarRight.tabsIn === 'function' ? ctx.sidebarRight.tabsIn(sessionId) : []
      const mine = (open ?? []).filter((tab) => tab?.kind === KIND)
      const active = typeof ctx.sidebarRight.active === 'function' ? ctx.sidebarRight.active() : undefined
      const target = mine.find((tab) => active !== undefined && tab.id === active.id) ?? mine[mine.length - 1]
      let childSessionId =
        target === undefined ? '' : addressOf(target)?.childSessionId ?? ''
      if (childSessionId === '') {
        childSessionId = await openSideChat(ctx, sessionId, null)
      } else {
        ctx.sidebarRight.focus?.(target.id)
      }
      const prompt = composeAsk(text, t)
      if (await draftInto(ctx, childSessionId, prompt)) return childSessionId
      throw new Error(t('selection.busy'))
    }

    /**
     * Write into one session's composer, retrying while its body mounts.
     *
     * A tab opened a moment ago has no composer yet, and
     * `requestDraftInitialization` answers `blocked` for a session that is not
     * currently retained by a mounted scope. Retrying briefly is the difference
     * between "sent it" and "nothing happened".
     *
     * @param {object} ctx - client root context.
     * @param {string} childSessionId - side chat whose composer should take the text.
     * @param {string} prompt - composer text.
     * @returns {Promise<boolean>} whether the draft landed.
     */
    async function draftInto(ctx, childSessionId, prompt) {
      const conversation = typeof ctx.get === 'function' ? ctx.get('conversation') : undefined
      const input = conversation?.input
      if (input === undefined) return false
      for (let attempt = 0; attempt < 10; attempt += 1) {
        try {
          const binding = ctx.sessions.binding(childSessionId)
          const outcome = await input.requestDraftInitialization(binding, { prompt, clearPreviousDraft: false })
          if (outcome === 'applied') return true
        } catch {
          // The tab body is still mounting; try again below.
        }
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
      return false
    }

    /**
     * Offer "send this passage to a side chat" next to any text selection.
     *
     * Selection is a document-level fact, so this is a document-level widget
     * rather than a slot: it has to work over the main line, over tool output,
     * and over a side chat's own transcript. A selection made *inside* a side
     * chat is ignored, since sending a side chat its own text is not a move.
     *
     * @param {object} ctx - client root context.
     * @param {Function} t - locale lookup.
     * @returns {Function} disposer.
     */
    function startSelectionHelper(ctx, t) {
      const doc = globalThis.document
      if (doc === undefined || typeof doc.createElement !== 'function' || typeof globalThis.getSelection !== 'function') {
        return () => {}
      }
      const button = doc.createElement('button')
      button.type = 'button'
      button.className = 'dsc-selection'
      button.setAttribute('data-dsc-own', '')
      button.title = t('selection.hint')
      button.hidden = true
      // An author rule that lays the button out beats the user agent's
      // `[hidden] { display: none }`, so the attribute alone would leave the
      // button on screen after the selection is gone. `display` is the thing
      // the browser actually obeys here.
      button.style.display = 'none'
      const icon = doc.createElement('span')
      icon.className = 'dsc-selection-icon'
      icon.setAttribute('aria-hidden', 'true')
      icon.textContent = '↪'
      const label = doc.createElement('span')
      label.textContent = t('selection.send')
      button.append(icon, label)
      doc.body.append(button)

      let text = ''
      const hide = () => {
        button.hidden = true
        button.style.display = 'none'
        text = ''
      }
      const place = () => {
        const selection = globalThis.getSelection()
        if (selection === null || selection === undefined || selection.isCollapsed === true) return hide()
        const value = typeof selection.toString === 'function' ? selection.toString().trim() : ''
        if (value === '') return hide()
        const anchor = selection.anchorNode
        const element = anchor === null || anchor === undefined ? null : anchor.nodeType === 1 ? anchor : anchor.parentElement
        if (element !== null && typeof element?.closest === 'function' && element.closest('.dsc-surface, [data-dsc-own]') !== null) {
          return hide()
        }
        text = value.length > MAX_SELECTION ? value.slice(0, MAX_SELECTION) : value
        let rect
        try {
          rect = selection.getRangeAt(0).getBoundingClientRect()
        } catch {
          return hide()
        }
        button.hidden = false
        button.style.display = 'inline-flex'
        const width = button.offsetWidth || 96
        const height = button.offsetHeight || 28
        const viewportWidth = globalThis.innerWidth || 1024
        const viewportHeight = globalThis.innerHeight || 768
        const left = Math.min(Math.max(8, rect.right - width), viewportWidth - width - 8)
        const below = rect.bottom + 6
        const top = below + height > viewportHeight ? Math.max(8, rect.top - height - 6) : below
        button.style.left = `${Math.round(left)}px`
        button.style.top = `${Math.round(top)}px`
      }
      const schedule = () => {
        if (typeof globalThis.requestAnimationFrame === 'function') {
          globalThis.requestAnimationFrame(place)
        } else {
          setTimeout(place, 0)
        }
      }

      let busy = false
      const send = async () => {
        if (busy || text === '') return
        dismissActionStatus()
        busy = true
        button.disabled = true
        try {
          await sendSelectionToSideChat(ctx, text, t)
          hide()
        } catch (error) {
          console.error('dsh-side-chat: selection failed', error)
          const reason = errorMessage(error)
          button.title = t('selection.failed') + ' — ' + reason
          showActionStatus(t, t('selection.failed') + ' — ' + reason, send)
        } finally {
          busy = false
          button.disabled = false
        }
      }
      const onClick = (event) => {
        event.preventDefault()
        return send()
      }
      // Keep the selection alive: a mousedown that moves focus would collapse it.
      const onMouseDown = (event) => event.preventDefault()

      doc.addEventListener('selectionchange', schedule)
      doc.addEventListener('mouseup', schedule)
      globalThis.addEventListener?.('scroll', hide, true)
      button.addEventListener('mousedown', onMouseDown)
      button.addEventListener('click', onClick)

      return () => {
        doc.removeEventListener('selectionchange', schedule)
        doc.removeEventListener('mouseup', schedule)
        globalThis.removeEventListener?.('scroll', hide, true)
        button.removeEventListener('mousedown', onMouseDown)
        button.removeEventListener('click', onClick)
        button.remove()
      }
    }

    /**
     * Read the main-line digest behind one exact side-chat fork.
     *
     * The host checks ownership and returns only the main line after the
     * side chat's inherited prefix. A missing webserver leaves the panel usable
     * and the action reports the host error instead of guessing locally.
     *
     * @param {string} childSessionId - side chat being synced.
     * @param {string} parentSessionId - its main-line parent.
     * @returns {Promise<{text: string, turns: number, forkPoint: number, entries: Array<{turn: number | null, seq: number, text: string}>, cursor: number, hasMore: boolean, truncated: boolean}>}
     */
    async function fetchMainProgress(childSessionId, parentSessionId, after) {
      const cursor = Number.isSafeInteger(after) ? `&after=${after}` : ''
      const url = `${SYNC_URL}?child=${encodeURIComponent(childSessionId)}&parent=${encodeURIComponent(parentSessionId)}${cursor}`
      const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store' })
      const body = await readReply(response, 'main-line sync')
      if (
        typeof body.text !== 'string' ||
        typeof body.forkPoint !== 'number' ||
        !Number.isSafeInteger(body.cursor) ||
        !Array.isArray(body.entries)
      ) {
        throw new Error('the host returned an invalid sync payload')
      }
      if (body.text.trim() === '') throw new Error('sync.empty')
      return {
        text: body.text,
        turns: typeof body.turns === 'number' ? body.turns : 0,
        forkPoint: body.forkPoint,
        entries: body.entries,
        cursor: body.cursor,
        hasMore: body.hasMore === true,
        truncated: body.truncated === true || body.hasMore === true,
      }
    }

    /** Stable localStorage key for one side chat's main-line watermark. */
    function syncKey(childSessionId, parentSessionId, forkPoint) {
      return `${childSessionId}|${parentSessionId}|${forkPoint}`
    }

    /** Read the persisted set of confirmed sync digests. */
    function readSynced() {
      try {
        const parsed = JSON.parse(globalThis.localStorage?.getItem(SYNC_KEY) ?? '{}')
        return parsed !== null && typeof parsed === 'object' ? parsed : {}
      } catch {
        return {}
      }
    }

    /** The newest main-line event sequence already confirmed for this side chat. */
    function readSyncCursor(key) {
      const inPage = syncCursors.get(key)
      if (Number.isSafeInteger(inPage)) return inPage
      const value = readSynced()[key]
      if (Number.isSafeInteger(value)) return value
      if (value !== null && typeof value === 'object' && Number.isSafeInteger(value.cursor)) return value.cursor
      return undefined
    }

    /** Persist one confirmed sync watermark; storage failure keeps the in-page result. */
    function rememberSyncCursor(key, cursor) {
      syncCursors.set(key, cursor)
      try {
        const synced = readSynced()
        synced[key] = { cursor }
        globalThis.localStorage?.setItem(SYNC_KEY, JSON.stringify(synced))
      } catch {
        // In-memory state still prevents a second click in this page.
      }
    }

    /**
     * Preview and inject the main-line digest into a side chat.
     *
     * @param {object} ctx - client root context.
     * @param {string} childSessionId - side chat being synced.
     * @param {object} t - locale lookup.
     * @param {string} [parentSessionId] - fallback parent carried by the resource address.
     * @returns {Promise<'synced' | 'cancelled'>}
     */
    async function syncMainLine(ctx, childSessionId, t, parentSessionId) {
      const origin = originOf(ctx, childSessionId) ?? (typeof parentSessionId === 'string' && parentSessionId !== '' ? { parentSessionId, atSeq: null } : undefined)
      if (origin === undefined) throw new Error(t('parallel.missing'))
      const key = syncKey(childSessionId, origin.parentSessionId, origin.atSeq ?? 'latest')
      const after = readSyncCursor(key)
      const progress = await fetchMainProgress(childSessionId, origin.parentSessionId, after)
      if (after !== undefined && progress.cursor <= after) throw new Error(t('sync.already'))
      const reviewed = await reviewSync(t, progress)
      if (reviewed === undefined) return 'cancelled'
      await postContext(childSessionId, reviewed, origin.parentSessionId)
      rememberSyncCursor(key, progress.cursor)
      return 'synced'
    }

    /**
     * Ask the host to queue a note on the main line's model-facing context.
     *
     * The host owns this because only it can reach a live agent, and only the
     * agent can persist a `user/message` the model will see next turn. Nothing
     * is woken: an idle main line stays idle until the user speaks.
     *
     * @param {string} sessionId - main-line session that should learn the note.
     * @param {string} text - note body.
     * @param {string} parentSessionId - side chat this note came from, for provenance.
     * @returns {Promise<void>} resolves once the host accepted the note.
     */
    async function postContext(sessionId, text, parentSessionId) {
      const response = await fetch(CONTEXT_URL, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        // The marker is what forces a cross-site caller into a preflight this
        // server never grants; without it the host refuses the write.
        headers: { 'Content-Type': 'application/json', 'X-Side-Chat': '1' },
        body: JSON.stringify({ sessionId, text, parent: parentSessionId }),
      })
      await readReply(response, 'context injection')
    }

    /**
     * Show a carry for review before it changes the parent.
     *
     * The summary has already been produced; this overlay owns only the final
     * decision. Closing it is a cancel, not a reason to discard the result:
     * the next carry regenerates the review from the same side chat.
     *
     * @param {object} t - locale lookup.
     * @param {string} initial - generated note or quoted selection.
     * @param {string} sourceKey - dictionary key naming where it came from.
     * @returns {Promise<{text: string, inject: boolean} | undefined>} decision, or undefined on cancel.
     */
    /**
     * Ask before replacing a draft that the user already owns.
     *
     * The public draft API cannot read or append an existing draft, so an
     * occupied composer has only two safe choices: leave it alone or explicitly
     * replace it. Replacement never happens without this second confirmation.
     *
     * @param {object} t - locale lookup.
     * @returns {Promise<boolean>} whether the user chose replacement.
     */
    function confirmDraftReplacement(t) {
      const doc = globalThis.document
      if (doc === undefined || typeof doc.createElement !== 'function') return Promise.resolve(false)
      const card = doc.createElement('div')
      const title = doc.createElement('h2')
      const body = doc.createElement('p')
      const actions = doc.createElement('div')
      const cancel = doc.createElement('button')
      const replace = doc.createElement('button')
      if ([card, title, body, actions, cancel, replace].some((node) =>
        node === undefined || typeof node.addEventListener !== 'function' || typeof node.setAttribute !== 'function'
      )) return Promise.resolve(false)
      card.className = 'dsc-dialog dsc-review'
      card.setAttribute('role', 'dialog')
      card.setAttribute('aria-modal', 'true')
      card.setAttribute('data-dsc-own', '')
      title.className = 'dsc-dialog-title'
      title.textContent = t('action.carryDraftOccupied')
      body.className = 'dsc-dialog-body'
      body.textContent = t('review.draftOccupied')
      actions.className = 'dsc-dialog-actions'
      cancel.type = 'button'
      cancel.className = 'dsc-dialog-button'
      cancel.textContent = t('review.cancel')
      replace.type = 'button'
      replace.className = 'dsc-dialog-button dsc-dialog-primary'
      replace.textContent = t('review.replaceDraft')
      actions.append(cancel, replace)
      card.append(title, body, actions)
      doc.body.append(card)
      return new Promise((resolve) => {
        let settled = false
        let releaseFocus = () => {}
        const finish = (choice) => {
          if (settled) return
          settled = true
          releaseFocus()
          card.remove()
          resolve(choice)
        }
        cancel.addEventListener('click', () => finish(false))
        replace.addEventListener('click', () => finish(true))
        releaseFocus = installDialogFocus(doc, card, title, replace, [cancel, replace], () => finish(false))
      })
    }

    /**
     * Review a main-line digest before it enters a side chat.
     *
     * @param {object} t - locale lookup.
     * @param {{text: string, turns: number, hasMore: boolean, truncated: boolean}} progress - host digest.
     * @returns {Promise<string | undefined>} edited digest, or undefined on cancel.
     */
    function reviewSync(t, progress) {
      const doc = globalThis.document
      const make = (tag) => {
        const node = typeof doc?.createElement === 'function' ? doc.createElement(tag) : undefined
        return node !== undefined && typeof node.addEventListener === 'function' && typeof node.setAttribute === 'function'
          ? node
          : undefined
      }
      const card = make('div')
      const title = make('h2')
      const body = make('p')
      const meta = make('p')
      const editor = make('textarea')
      const error = make('p')
      const actions = make('div')
      const cancel = make('button')
      const confirm = make('button')
      const nodes = [card, title, body, meta, editor, error, actions, cancel, confirm]
      if (nodes.some((node) => node === undefined)) return Promise.resolve(undefined)
      return new Promise((resolve) => {
        card.className = 'dsc-dialog dsc-review dsc-sync'
        card.setAttribute('role', 'dialog')
        card.setAttribute('aria-modal', 'true')
        card.setAttribute('data-dsc-own', '')
        title.className = 'dsc-dialog-title'
        title.textContent = t('sync.title')
        body.className = 'dsc-dialog-body'
        body.textContent = t('sync.body')
        meta.className = 'dsc-review-label'
        meta.textContent = `${t('sync.turns')}: ${progress.turns}${progress.truncated ? ` · ${t('sync.more')}` : ''}`
        editor.className = 'dsc-review-editor'
        editor.value = progress.text
        editor.rows = 10
        editor.setAttribute('aria-label', t('sync.title'))
        error.className = 'dsc-review-error'
        error.setAttribute('role', 'alert')
        actions.className = 'dsc-dialog-actions'
        cancel.type = 'button'
        cancel.className = 'dsc-dialog-button'
        cancel.textContent = t('sync.cancel')
        confirm.type = 'button'
        confirm.className = 'dsc-dialog-button dsc-dialog-primary'
        confirm.textContent = t('sync.confirm')
        actions.append(cancel, confirm)
        card.append(title, body, meta, editor, error, actions)
        doc.body.append(card)
        let settled = false
        let releaseFocus = () => {}
        const finish = (value) => {
          if (settled) return
          settled = true
          releaseFocus()
          card.remove()
          resolve(value)
        }
        const choose = () => {
          const value = editor.value.trim()
          if (value === '') {
            error.textContent = t('sync.empty')
            editor.focus()
            return
          }
          finish(value)
        }
        cancel.addEventListener('click', () => finish(undefined))
        confirm.addEventListener('click', choose)
        releaseFocus = installDialogFocus(
          doc,
          card,
          title,
          editor,
          [editor, cancel, confirm],
          () => finish(undefined),
        )
      })
    }

    function reviewCarry(t, initial, sourceKey, preferContext, alternatives = []) {
      const doc = globalThis.document
      const make = (tag) => {
        const node = typeof doc?.createElement === 'function' ? doc.createElement(tag) : undefined
        return node !== undefined && typeof node.addEventListener === 'function' && typeof node.setAttribute === 'function'
          ? node
          : undefined
      }
      const card = make('div')
      const title = make('h2')
      const body = make('p')
      const label = make('p')
      const editor = make('textarea')
      const error = make('p')
      const actions = make('div')
      const cancel = make('button')
      const draft = make('button')
      const context = make('button')
      const continueAfter = make('button')
      if ([card, title, body, label, editor, error, actions, cancel, draft, context, continueAfter].some((node) => node === undefined)) {
        return Promise.resolve(undefined)
      }
      return new Promise((resolve) => {
        card.className = 'dsc-dialog dsc-review'
        card.setAttribute('role', 'dialog')
        card.setAttribute('aria-modal', 'true')
        card.setAttribute('data-dsc-own', '')
        title.className = 'dsc-dialog-title'
        title.textContent = t('review.title')
        body.className = 'dsc-dialog-body'
        body.textContent = t('review.body')
        label.className = 'dsc-review-label'
        label.textContent = t(sourceKey)
        const sourceActions = make('div')
        const sourceButtons = alternatives.map((alternative) => {
          const button = make('button')
          button.type = 'button'
          button.className = 'dsc-review-source'
          button.textContent = t(alternative.sourceKey)
          button.addEventListener('click', () => {
            label.textContent = t(alternative.sourceKey)
            editor.value = alternative.text
            for (const candidate of sourceActions.children ?? []) {
              candidate.attributes = candidate.attributes ?? {}
              if (candidate === button) candidate.attributes['data-active'] = ''
              else delete candidate.attributes['data-active']
            }
          })
          return button
        })
        sourceActions.className = 'dsc-review-sources'
        sourceActions.append(...sourceButtons)
        editor.className = 'dsc-review-editor'
        editor.value = initial
        editor.rows = 9
        editor.setAttribute('aria-label', t('review.placeholder'))
        error.className = 'dsc-review-error'
        error.setAttribute('role', 'alert')
        actions.className = 'dsc-dialog-actions'
        cancel.type = 'button'
        cancel.className = 'dsc-dialog-button'
        cancel.textContent = t('review.cancel')
        draft.type = 'button'
        draft.className = 'dsc-dialog-button dsc-dialog-primary'
        draft.textContent = t('review.draft')
        context.type = 'button'
        context.className = preferContext ? 'dsc-dialog-button dsc-review-context-preferred' : 'dsc-dialog-button'
        context.textContent = t('review.context')
        continueAfter.type = 'button'
        continueAfter.className = 'dsc-dialog-button'
        continueAfter.textContent = t('review.continue')
        actions.append(cancel, context, draft, continueAfter)
        card.append(title, body, sourceActions, label, editor, error, actions)
        doc.body.append(card)

        let settled = false
        let releaseFocus = () => {}
        const finish = (choice) => {
          if (settled) return
          settled = true
          releaseFocus()
          card.remove()
          resolve(choice)
        }
        const choose = (inject) => {
          const text = editor.value.trim()
          if (text === '') {
            error.textContent = t('review.empty')
            editor.focus()
            return
          }
          finish({ text, inject, submit: false })
        }
        cancel.addEventListener('click', () => finish(undefined))
        context.addEventListener('click', () => choose(true))
        draft.addEventListener('click', () => choose(false))
        continueAfter.addEventListener('click', () => {
          const text = editor.value.trim()
          if (text === '') {
            error.textContent = t('review.empty')
            editor.focus()
            return
          }
          finish({ text, inject: false, submit: true })
        })
        releaseFocus = installDialogFocus(
          doc,
          card,
          title,
          editor,
          [...sourceButtons, editor, cancel, context, draft, continueAfter],
          () => finish(undefined),
        )
      })
    }

    /**
     * Carry a side chat's conclusion back into the main line.
     *
     * The summary is generated first, then reviewed by the user. The review can
     * edit the text and choose the parent draft, background context, or an
     * explicit send. Only the last choice starts a main-line turn.
     *
     * @param {object} ctx - client root context.
     * @param {string} childSessionId - side chat to carry back.
     * @param {{parentSessionId: string, atSeq: number | null}} origin - fork origin.
     * @param {{inject?: boolean, selection?: boolean}} [options] - initial carrier preference.
     * @param {object} t - locale lookup.
     * @param {Map<string, {submit: () => void}>} composerActions - mounted parent InputActions.
     * @returns {Promise<'drafted' | 'continued' | 'injected' | 'cancelled'>}
     */
    async function carryBack(ctx, childSessionId, origin, options, t, composerActions) {
      const parentSessionId = origin.parentSessionId
      const selection = options?.selection === false ? '' : selectedText(SIDE_CHAT_SELECTION)
      let text
      let sourceKey
      let alternatives = []
      if (selection !== '') {
        text = composeQuote(selection)
        sourceKey = 'review.selection'
      } else {
        const answer = await fetchAnswer(childSessionId, parentSessionId)
        const summary = await summarize(ctx, childSessionId, parentSessionId, answer, t)
        text = composeNote(summary)
        sourceKey = 'review.summary'
        alternatives = [
          { sourceKey: 'review.summary', text: composeNote(summary) },
          { sourceKey: 'review.original', text: composeNote(answer.text) },
        ]
      }

      const reviewed = await reviewCarry(t, text, sourceKey, options?.inject === true, alternatives)
      if (reviewed === undefined) return 'cancelled'
      text = reviewed.text
      if (reviewed.inject) {
        await postContext(parentSessionId, text, childSessionId)
        return 'injected'
      }
      // Do not write the draft when a continuation was requested but no
      // mounted composer can submit it: leaving a surprise draft behind after
      // an explicit failure is worse than changing nothing.
      if (reviewed.submit === true) {
        const actions = composerActions.get(parentSessionId)
        if (actions === undefined || typeof actions.submit !== 'function') {
          throw new Error(t('action.carryNoComposer'))
        }
      }

      const conversation = typeof ctx.get === 'function' ? ctx.get('conversation') : undefined
      const binding = ctx.sessions.binding?.(parentSessionId)
      if (conversation?.input !== undefined && binding !== undefined) {
        let result
        try {
          result = conversation.input.requestDraftInitialization(binding, {
            prompt: text,
            clearPreviousDraft: false,
          })
        } catch (error) {
          console.warn('dsh-side-chat: draft init failed', error)
          throw new Error(t('action.carryNoComposer'))
        }
        if (result === 'applied') {
          if (reviewed.submit !== true) return 'drafted'
          const actions = composerActions.get(parentSessionId)
          if (actions === undefined || typeof actions.submit !== 'function') {
            throw new Error(t('action.carryNoComposer'))
          }
          actions.submit()
          return 'continued'
        }
        if (result === 'blocked') throw new Error(t('action.carryNoComposer'))
        if (result === 'preserved') {
          const shouldReplace = await confirmDraftReplacement(t)
          if (!shouldReplace) return 'cancelled'
          let replaced
          try {
            replaced = conversation.input.requestDraftInitialization(binding, {
              prompt: text,
              clearPreviousDraft: true,
            })
          } catch (error) {
            console.warn('dsh-side-chat: draft replacement failed', error)
            throw new Error(t('action.carryNoComposer'))
          }
          if (replaced === 'applied') {
            if (reviewed.submit !== true) return 'drafted'
            const actions = composerActions.get(parentSessionId)
            if (actions === undefined || typeof actions.submit !== 'function') {
              throw new Error(t('action.carryNoComposer'))
            }
            actions.submit()
            return 'continued'
          }
          if (replaced === 'blocked') throw new Error(t('action.carryNoComposer'))
          throw new Error(t('action.carryDraftOccupied'))
        }
      }
      throw new Error(t('action.carryNoComposer'))
    }

    /**
     * Render a failed remote result as one readable line.
     * @param {unknown} outcome - remote result.
     * @returns {string}
     */
    function describeResult(outcome) {
      const error = outcome?.error
      if (error !== null && typeof error === 'object' && typeof error.code === 'string') {
        return typeof error.message === 'string' ? `${error.code}: ${error.message}` : error.code
      }
      return JSON.stringify(outcome)
    }

    //#endregion

    //#region surface

    /**
     * Right-sidebar tab body: retain the forked session, scope it, render the
     * stock conversation surface inside it.
     * @param {object} props - slot kit.
     * @returns {object | null} React node.
     */
    function SideChatTab({
      useResource,
      useTabInfo,
      SessionProvider,
      renderSlot,
      parallelWith,
      sendParallel,
      preferredWith,
      preferParallel: prefer,
      parallelKey,
      switchModel,
      exportComparison: exportCompare,
      carryPreferred: carryPreferredAction,
      syncMainLine: syncAction = undefined,
      t = (key) => key,
    }) {
      const info = useTabInfo()
      const resource = useResource(info.tab.contentId)
      const value = resource.value
      // Rules of Hooks: every hook runs before the early return. A side chat's
      // resource is briefly missing while a second pane claims it (opening a
      // comparison pair), and returning early first would change this tab's
      // hook count between renders and crash the body — React error #310.
      const sessionId =
        value === undefined || value === null
          ? ''
          : value.childSessionId ?? value.reference?.sessionId ?? ''
      const sourceSessionId = value?.origin?.parentSessionId ?? value?.parentSessionId ?? origins.get(sessionId)?.parentSessionId ?? ''
      const siblingSessionId = typeof parallelWith === 'function' ? parallelWith(sessionId) : ''
      const pairKey = typeof parallelKey === 'function' ? parallelKey(sessionId) : ''
      const preferredSessionId = usePreferredParallel(preferredParallel, pairKey)
      if (value === undefined || value === null) return null
      const preferred = preferredSessionId === sessionId
      return jsx('div', {
        className: 'dsc-surface',
        children: [
          jsx('div', {
            key: 'toolbar',
            className: 'dsc-tab-toolbar',
            children: [
              jsx(SideChatModeControl, {
                key: 'mode',
                sessionId,
                t,
              }),
              typeof syncAction !== 'function'
                ? null
                : jsx(SideChatSyncControl, {
                    key: 'sync',
                    t,
                    sessionId,
                    sync: (childId) => syncAction(childId, sourceSessionId),
                  }),
              siblingSessionId === ''
                ? null
                : jsx(SideChatParallelControl, {
                    key: 'parallel',
                    t,
                    sessionId,
                    siblingSessionId,
                    send: sendParallel,
                    prefer,
                  }),
              siblingSessionId === ''
                ? null
                : jsx(SideChatPreferenceControl, {
                    key: 'preferred',
                    t,
                    sessionId,
                    preferred,
                    prefer,
                  }),
              siblingSessionId === '' || typeof switchModel !== 'function'
                ? null
                : jsx(SideChatComparisonModelControl, {
                    key: 'model',
                    t,
                    sessionId,
                    switchModel,
                  }),
              siblingSessionId === '' || typeof carryPreferredAction !== 'function'
                ? null
                : jsx(SideChatPreferredCarryControl, {
                    key: 'carry-preferred',
                    t,
                    sessionId,
                    carryPreferred: carryPreferredAction,
                  }),
              siblingSessionId === '' || typeof exportCompare !== 'function'
                ? null
                : jsx(SideChatExportControl, {
                    key: 'export',
                    t,
                    sessionId,
                    exportComparison: exportCompare,
                  }),
            ],
          }),
          jsx(SessionProvider, {
            key: 'session',
            session: value.reference,
            children: jsx(Fragment, {
              children: renderSlot(SURFACE, {}),
            }),
          }),
        ],
      })
    }

    /**
     * Header action shown only while the current Session is waiting on a user
     * question. It opens a side chat seeded with the full question and options.
     */
    function SideChatQuestionAction({ sessionId, useSessionStatus, discuss, t }) {
      const [state, setState] = React.useState('idle')
      const pending = typeof useSessionStatus === 'function'
        ? useSessionStatus((snapshot) => snapshot?.get?.(sessionId)?.pendingInteraction)
        : undefined
      if (
        typeof sessionId !== 'string' ||
        pending === undefined ||
        !Array.isArray(pending.questions) ||
        pending.questions.length === 0 ||
        typeof discuss !== 'function'
      ) return null
      const run = async () => {
        dismissActionStatus()
        if (state === 'busy') return
        setState('busy')
        try {
          await discuss(sessionId, pending)
          setState('done')
        } catch (error) {
          console.error('dsh-side-chat: pending question discussion failed', error)
          setState('failed')
          showActionStatus(t, t('question.failed') + ' — ' + errorMessage(error), () => discuss(sessionId, pending))
        }
      }
      const onClick = (event) => {
        event.preventDefault()
        event.stopPropagation()
        return run()
      }
      return jsx('button', {
        type: 'button',
        className: 'dsc-question-action',
        'data-state': state,
        'data-dsc-question-discussion': '',
        title: t('question.hint'),
        'aria-label': t('question.hint'),
        onClick,
        children: [
          jsx('span', { key: 'icon', className: 'dsc-question-action-icon', 'aria-hidden': 'true', children: '◫' }),
          jsx('span', { key: 'label', children: state === 'done' ? t('question.open') : t('question.discuss') }),
        ],
      })
    }

    /**
     * Per-side-chat access control.
     *
     * Consultation is the safe default. The host checks the current mode on
     * mount and owns enforcement; this component never assumes that a previous
     * browser session still has write access.
     *
     * @param {{sessionId?: string, t?: Function}} props - side-chat identity.
     * @returns {object | null} React node.
     */

    function SideChatModeControl({ sessionId, t = (key) => key }) {
      const [mode, setMode] = React.useState('consult')
      const [busy, setBusy] = React.useState(false)
      const [failure, setFailure] = React.useState('')
      React.useEffect(() => {
        let alive = true
        if (typeof sessionId !== 'string' || sessionId === '') return undefined
        fetch(MODE_URL + '?sessionId=' + encodeURIComponent(sessionId), {
          credentials: 'same-origin',
          cache: 'no-store',
        })
          .then((response) => readReply(response, 'access mode'))
          .then((body) => {
            if (alive && (body.mode === 'consult' || body.mode === 'write')) setMode(body.mode)
          })
          .catch(() => {})
        return () => {
          alive = false
        }
      }, [sessionId])
      if (typeof sessionId !== 'string' || sessionId === '') return null
      const toggle = () => {
        if (busy) return
        setBusy(true)
        setFailure('')
        const next = mode === 'write' ? 'consult' : 'write'
        fetch(MODE_URL, {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json', 'X-Side-Chat': '1' },
          body: JSON.stringify({ sessionId, mode: next }),
        })
          .then((response) => readReply(response, 'access mode'))
          .then((body) => setMode(body.mode))
          .catch((error) => {
            const reason = errorMessage(error)
            setFailure(reason)
            showActionStatus(t, t('mode.failed') + ' — ' + reason, toggle)
          })
          .finally(() => setBusy(false))
      }
      return jsx('button', {
        type: 'button',
        className: 'dsc-mode-control',
        'data-mode': mode,
        disabled: busy,
        title: failure === '' ? t(mode === 'write' ? 'mode.writeHint' : 'mode.consultHint') : failure,
        onClick: toggle,
        children: [
          jsx('span', { key: 'icon', className: 'dsc-mode-icon', 'aria-hidden': 'true', children: mode === 'write' ? '✎' : '◌' }),
          jsx('span', { key: 'label', children: t(mode === 'write' ? 'mode.write' : 'mode.consult') }),
        ],
      })
    }

    /**
     * Send one written question to this side chat and its comparison sibling.
     *
     * The control lives at the tab level because a comparison pair spans two
     * tabs, not one conversation. It renders only when the second tab is open
     * and its origin proves it came from the same turn.
     *
     * @param {{t: Function, sessionId: string, siblingSessionId: string, send: Function}} props - comparison pair.
     * @returns {object | null} React node.
     */
    function SideChatParallelControl({ t, sessionId, siblingSessionId, send }) {
      const [state, setState] = React.useState('idle')
      const [failure, setFailure] = React.useState('')
      const deliver = async (questions) => {
        if (state === 'busy') return
        setState('busy')
        setFailure('')
        try {
          await send(sessionId, questions.source, questions.sibling)
          setState(questions.sibling === undefined ? 'done' : 'separate-done')
        } catch (error) {
          console.error('dsh-side-chat: parallel send failed', error)
          const reason = errorMessage(error)
          setFailure(reason)
          setState('failed')
          // A partial send may already have reached one side. Retry must reopen
          // the review, not resend the old question automatically.
          showActionStatus(t, t('parallel.failed') + ' — ' + reason, begin)
        }
      }
      const begin = async () => {
        dismissActionStatus()
        if (state === 'busy') return
        const questions = await promptParallelQuestions(t)
        if (questions === undefined) return
        await deliver(questions)
      }
      const onClick = (event) => {
        event.preventDefault()
        event.stopPropagation()
        return begin()
      }
      const label = state === 'done'
        ? t('parallel.sent')
        : state === 'separate-done'
          ? t('parallel.sentSeparate')
          : state === 'failed'
            ? t('parallel.failed')
            : t('parallel.send')
      const reason = failure === '' ? siblingSessionId : failure
      return jsx('button', {
        type: 'button',
        className: 'dsc-parallel-control',
        'data-state': state,
        disabled: state === 'busy',
        title: reason,
        onClick,
        children: [
          jsx('span', { key: 'icon', className: 'dsc-parallel-icon', 'aria-hidden': 'true', children: '⇄' }),
          jsx('span', { key: 'label', children: label }),
        ],
      })
    }

    /**
     * Pull the latest main-line progress into this side chat, after a review.
     *
     * @param {{t: Function, sessionId: string, sync: Function}} props - side-chat identity.
     * @returns {object} React node.
     */
    function SideChatSyncControl({ t, sessionId, sync }) {
      const [state, setState] = React.useState('idle')
      const [failure, setFailure] = React.useState('')
      const run = async () => {
        dismissActionStatus()
        if (state === 'busy') return
        setState('busy')
        setFailure('')
        try {
          const result = await sync(sessionId)
          setState(result === 'cancelled' ? 'idle' : 'done')
        } catch (error) {
          console.error('dsh-side-chat: main-line sync failed', error)
          const reason = errorMessage(error)
          setFailure(reason)
          setState('failed')
          showActionStatus(t, t('sync.failed') + ' — ' + reason, run)
        }
      }
      const onClick = (event) => {
        event.preventDefault()
        event.stopPropagation()
        return run()
      }
      return jsx('button', {
        type: 'button',
        className: 'dsc-sync-control',
        'data-state': state,
        disabled: state === 'busy',
        title: failure === '' ? t('sync.body') : failure,
        onClick,
        children: [
          jsx('span', { key: 'icon', className: 'dsc-sync-icon', 'aria-hidden': 'true', children: '⟳' }),
          jsx('span', { key: 'label', children: state === 'done' ? t('sync.done') : t('sync.action') }),
        ],
      })
    }

    /**
     * Mark this member of a comparison pair as the preferred answer.
     *
     * A preference is a reading aid, not a result: it does not write into the
     * side chat, wake the main line, or alter what the carry-back review will
     * offer. Keeping it separate is what makes switching back and forth safe.
     *
     * @param {{t: Function, sessionId: string, preferred: boolean, prefer: Function}} props - pair member.
     * @returns {object | null} React node.
     */
    function SideChatPreferenceControl({ t, sessionId, preferred, prefer }) {
      const chosen = preferred === true
      const onClick = React.useCallback((event) => {
        event.preventDefault()
        event.stopPropagation()
        if (typeof prefer !== 'function') return
        prefer(sessionId)
      }, [prefer, sessionId])
      return jsx('button', {
        type: 'button',
        className: chosen ? 'dsc-preference-control dsc-preference-chosen' : 'dsc-preference-control',
        'data-preferred': chosen ? '' : undefined,
        disabled: typeof prefer !== 'function',
        title: t('parallel.preferredHint'),
        onClick,
        children: [
          jsx('span', { key: 'icon', className: 'dsc-preference-icon', 'aria-hidden': 'true', children: chosen ? '✓' : '☆' }),
          jsx('span', { key: 'label', children: chosen ? t('parallel.picked') : t('parallel.pick') }),
        ],
      })
    }

    /**
     * Carry the pair's preferred answer, from either pane.
     *
     * The actual summary and review stay in the shared carry-back path. This
     * control only decides which member to start from and visibly reports the
     * absence of a preference instead of silently carrying the other pane.
     *
     * @param {{t: Function, sessionId: string, carryPreferred: Function}} props - pair member.
     * @returns {object} React node.
     */
    function SideChatPreferredCarryControl({ t, sessionId, carryPreferred }) {
      const [state, setState] = React.useState('idle')
      const [failure, setFailure] = React.useState('')
      const run = async (inject) => {
        dismissActionStatus()
        if (state === 'busy') return
        setState('busy')
        setFailure('')
        try {
          const result = await carryPreferred(sessionId, { inject })
          setState(result === 'cancelled' ? 'idle' : 'done')
        } catch (error) {
          console.error('dsh-side-chat: preferred carry failed', error)
          const reason = errorMessage(error)
          setFailure(reason)
          setState('failed')
          showActionStatus(t, t('action.carryFailed') + ' — ' + reason, () => run(inject))
        }
      }
      const onClick = (event) => {
        event.preventDefault()
        event.stopPropagation()
        return run(event.shiftKey === true)
      }
      return jsx('button', {
        type: 'button',
        className: 'dsc-preferred-carry-control',
        'data-state': state,
        disabled: state === 'busy',
        title: failure === '' ? t('parallel.carryPreferredHint') : failure,
        onClick,
        children: [
          jsx('span', { key: 'icon', className: 'dsc-preferred-carry-icon', 'aria-hidden': 'true', children: '↩' }),
          jsx('span', { key: 'label', children: t('parallel.carryPreferred') }),
        ],
      })
    }

    /**
     * Ask DSH for a different available model on this side chat.
     *
     * The native composer model seat remains the detailed picker. This compact
     * control is only for the comparison action: make the two panes differ
     * with one click, while keeping selection and failures authoritative in
     * DSH's own model directory.
     *
     * @param {{t: Function, sessionId: string, switchModel: Function}} props - pair member.
     * @returns {object | null} React node.
     */
    function SideChatComparisonModelControl({ t, sessionId, switchModel }) {
      const [state, setState] = React.useState('idle')
      const [failure, setFailure] = React.useState('')
      const run = async () => {
        dismissActionStatus()
        if (state === 'busy') return
        setState('busy')
        setFailure('')
        try {
          await switchModel(sessionId)
          setState('done')
        } catch (error) {
          console.error('dsh-side-chat: comparison model switch failed', error)
          const reason = errorMessage(error)
          setFailure(reason)
          setState('failed')
          showActionStatus(t, t('parallel.modelUnavailable') + ' — ' + reason, run)
        }
      }
      const onClick = (event) => {
        event.preventDefault()
        event.stopPropagation()
        return run()
      }
      const label = state === 'done'
        ? t('parallel.switched')
        : state === 'failed'
          ? t('parallel.switchModel')
          : t('parallel.switchModel')
      return jsx('button', {
        type: 'button',
        className: 'dsc-comparison-model-control',
        'data-state': state,
        disabled: state === 'busy',
        title: failure === '' ? t('parallel.modelHint') : failure,
        onClick,
        children: [
          jsx('span', { key: 'icon', className: 'dsc-comparison-model-icon', 'aria-hidden': 'true', children: '◇' }),
          jsx('span', { key: 'label', children: label }),
        ],
      })
    }

    /**
     * Download the two current answers as one Markdown comparison.
     *
     * Links are still the least surprising browser primitive for a text file
     * download and need no host route of their own. The handler creates and
     * tears down the temporary object URL so repeated exports do not leak.
     *
     * @param {{t: Function, sessionId: string, exportComparison: Function}} props - pair member.
     * @returns {object | null} React node.
     */
    function SideChatExportControl({ t, sessionId, exportComparison }) {
      const [state, setState] = React.useState('idle')
      const [failure, setFailure] = React.useState('')
      const run = async () => {
        dismissActionStatus()
        if (state === 'busy') return
        setState('busy')
        setFailure('')
        try {
          const payload = await exportComparison(sessionId)
          const doc = globalThis.document
          const url = globalThis.URL
          const blob = globalThis.Blob
          if (doc === undefined || typeof doc.createElement !== 'function' || url === undefined || blob === undefined) {
            throw new Error(t('parallel.exportFailed'))
          }
          const file = new blob([payload.markdown], { type: 'text/markdown;charset=utf-8' })
          const objectUrl = url.createObjectURL?.(file)
          if (typeof objectUrl !== 'string') throw new Error(t('parallel.exportFailed'))
          try {
            const link = doc.createElement('a')
            link.href = objectUrl
            link.download = payload.filename
            doc.body.append(link)
            link.click()
            link.remove()
          } finally {
            url.revokeObjectURL?.(objectUrl)
          }
          setState('done')
        } catch (error) {
          console.error('dsh-side-chat: comparison export failed', error)
          const reason = errorMessage(error)
          setFailure(reason)
          setState('failed')
          showActionStatus(t, t('parallel.exportFailed') + ' — ' + reason, run)
        }
      }
      const onClick = (event) => {
        event.preventDefault()
        event.stopPropagation()
        return run()
      }
      return jsx('button', {
        type: 'button',
        className: 'dsc-export-control',
        'data-state': state,
        disabled: state === 'busy',
        title: failure === '' ? t('parallel.exportHint') : failure,
        onClick,
        children: [
          jsx('span', { key: 'icon', className: 'dsc-export-icon', 'aria-hidden': 'true', children: '⇩' }),
          jsx('span', { key: 'label', children: state === 'done' ? t('parallel.exported') : t('parallel.export') }),
        ],
      })
    }
    /**
     * Conversation surface for a side chat: same factory as the main window, in
     * its `embedded` variant, pinned to the Chat view.
     * @param {object} props - slot kit.
     * @returns {object} React node.
     */
    function SideChatConversation({
      sessionId,
      useSession,
      useConversation,
      useSessions,
      renderFactorySlot,
    }) {
      const session = useSession((value) => value)
      const active = useConversation((value) => value).activeTargets.size > 0
      const shellPhase =
        active || (!session.blank && !session.awaitingFirstTurn) || session.running
          ? 'active'
          : session.promptAttempted
            ? 'engaging'
            : 'blank'
      const summaryBlank = useSessions((state) => state.byId[sessionId]?.blank)
      const settling =
        shellPhase === 'blank' && session.openState === 'loading' && summaryBlank !== true
      const hero =
        shellPhase === 'blank' && (session.openState === 'open' || summaryBlank === true)
      return renderFactorySlot(
        'conversation.content',
        {
          variant: 'embedded',
          phase: settling ? 'settling' : hero ? 'hero' : 'active',
          hero,
        },
        { slots: { views: SideChatChatView } },
      )
    }

    /**
     * Bridge the parent composer's public InputActions while it is mounted.
     *
     * A dock is a session-scope list entry: it appears only for the session
     * whose composer exists, so its actions are exactly the submit machine the
     * user sees. The registration is keyed by session and removed on unmount.
     *
     * @param {{sessionId?: string, inputActions?: object}} props - session scope.
     * @returns {null} no visible content.
     */
    function SideChatComposerBridge({ sessionId, inputActions }) {
      React.useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId === '') return undefined
        if (inputActions === undefined || inputActions === null) return undefined
        composerActions.set(sessionId, inputActions)
        return () => {
          if (composerActions.get(sessionId) === inputActions) composerActions.delete(sessionId)
        }
      }, [sessionId, inputActions])
      return null
    }

    /**
     * Pin the embedded conversation to the Chat view (no editor / no diff view).
     * @param {object} props - factory slot kit.
     * @returns {object} React node.
     */
    function SideChatChatView(props) {
      return jsx(Fragment, {
        children: props.renderSlot('conversation.session', { view: 'chat' }),
      })
    }

    /**
     * Which message a finished carry reports, per carrier.
     *
     * The user picks the carrier with the modifier key, and there is no silent
     * degradation any more: a carry either lands in the composer or arrives as
     * background context, and anything else is reported as a failure instead of
     * being turned into a message the user never wrote.
     */
    const CARRY_LABELS = {
      drafted: 'action.carryDrafted',
      continued: 'review.continue',
      injected: 'action.carryInjected',
      cancelled: 'action.carry',
    }

    /**
     * Per-turn entry point, rendered in the turn footer next to Branch.
     *
     * In the main line it opens a side chat from that turn; inside a side chat
     * it carries this chat's conclusion back into the main line.
     *
     * @param {object} props - slot kit plus the injected action.
     * @returns {object} React node.
     */
    function SideChatTurnAction({ seq, t, mode, sessionsAtTurn = [], openTurnSideChat, run }) {
      const [state, setState] = React.useState('idle')
      const [outcome, setOutcome] = React.useState(undefined)
      const [failure, setFailure] = React.useState('')
      const turnChats = typeof sessionsAtTurn === 'function'
        ? sessionsAtTurn(seq)
        : Array.isArray(sessionsAtTurn) ? sessionsAtTurn : []
      const running = turnChats.filter((entry) => entry.running === true).length
      const count = turnChats.length
      const badgeLabel = count === 0
        ? ''
        : `${t('action.forkBadge')} ${count}${running > 0 ? ` · ${running} ${t('action.forkBadgeRunning')}` : ''}`
      const badgeHint = count === 1
        ? turnChats[0].title
        : count > 1
          ? t('action.forkBadgeHint')
          : t('action.forkBadgeUnavailable')
      const openBadge = React.useCallback((event) => {
        event.preventDefault()
        event.stopPropagation()
        if (turnChats.length === 0 || typeof openTurnSideChat !== 'function') return
        try {
          openTurnSideChat(turnChats[0])
        } catch (error) {
          console.error('dsh-side-chat: reopen side chat failed', error)
          showActionStatus(t, t('action.openFailed') + ' — ' + errorMessage(error), () => openTurnSideChat(turnChats[0]))
        }
      }, [openTurnSideChat, turnChats])
      const execute = React.useCallback(
        async (options) => {
          dismissActionStatus()
          if (state === 'busy') return
          setState('busy')
          setOutcome(undefined)
          setFailure('')
          try {
            const result = await run(seq, options)
            if (result === 'cancelled') {
              setState('idle')
              return
            }
            setOutcome(result)
            setState('done')
          } catch (error) {
            // The reason has to reach the user: a failed carry is otherwise
            // indistinguishable from a button that does nothing.
            console.error('dsh-side-chat: action failed', error)
            const reason = errorMessage(error)
            const titleKey = mode === 'carry' ? 'action.carryFailed' : 'action.openFailed'
            setFailure(reason)
            setState('failed')
            showActionStatus(t, t(titleKey) + ' — ' + reason, () => execute(options))
          }
        },
        [mode, run, seq, state, t],
      )
      const onClick = React.useCallback(
        (event) => {
          event.preventDefault()
          event.stopPropagation()
          return execute({ inject: event.shiftKey === true, compare: event.shiftKey === true })
        },
        [execute],
      )
      const carrying = mode === 'carry'
      const label =
        state === 'done'
          ? t(CARRY_LABELS[outcome] ?? 'action.carryDrafted')
          : state === 'failed'
            ? t(carrying ? 'action.carryFailed' : 'action.openFailed')
            : state === 'busy' && carrying
              ? t('action.summarizing')
              : t(carrying ? 'action.carry' : 'action.open')
      const reason =
        state === 'failed'
          ? t(carrying ? 'action.carryFailed' : 'action.openFailed')
          : t(carrying ? 'action.carryHint' : 'action.openHint')
      const title = failure === '' ? reason : `${reason} — ${failure}`
      const action = jsx('button', {
        type: 'button',
        className: 'dsc-turn-action',
        'data-failed': state === 'failed' ? '' : undefined,
        'data-done': state === 'done' ? '' : undefined,
        disabled: state === 'busy',
        title,
        onClick,
        children: [
          jsx('span', {
            key: 'icon',
            className: 'dsc-turn-action-icon',
            'aria-hidden': 'true',
            children: carrying ? '↩' : '◫',
          }),
          jsx('span', { key: 'label', children: label }),
        ],
      })
      if (count === 0) return action
      return jsx('div', {
        className: 'dsc-turn-actions',
        children: [
          action,
          jsx('button', {
            key: 'badge',
            type: 'button',
            className: 'dsc-fork-badge',
            'data-running': running > 0 ? '' : undefined,
            title: badgeHint,
            onClick: openBadge,
            children: [
              jsx('span', { key: 'icon', className: 'dsc-fork-badge-icon', 'aria-hidden': 'true', children: '⑂' }),
              jsx('span', { key: 'label', children: badgeLabel }),
            ],
          }),
        ],
      })
    }

    /**
     * The right sidebar's own door into a side chat.
     *
     * The empty right column already lists every tab type as an entry capsule
     * (terminal, files, previews). Side chat belongs in that row: the user asked
     * for it next to the terminal workspace, so that a question can start in the
     * split without a trip through a turn footer first.
     *
     * Two capsules, because the two questions are different. Following the main
     * line is the default and inherits the conversation up to now; a blank one
     * is for everything else, and inherits nothing.
     *
     * @param {object} props - slot kit (the entry's own title and description) plus the injected launchers.
     * @returns {object} React node.
     */
    function SideChatGuide({
      t,
      entryId,
      title,
      description,
      openNew,
      openBlank,
      openCompare,
      history = [],
      openHistory = () => {},
    }) {
      const [state, setState] = React.useState('idle')
      const blank = entryId === 'blank'
      const compare = entryId === 'comparison'
      const launch = blank ? openBlank : compare ? openCompare : openNew
      const onPick = React.useCallback(async () => {
        dismissActionStatus()
        if (state === 'busy') return
        setState('busy')
        try {
          await launch()
          setState('idle')
        } catch (error) {
          console.error('dsh-side-chat: open failed', error)
          setState('failed')
          showActionStatus(t, t('action.openFailed') + ' — ' + errorMessage(error), onPick)
        }
      }, [launch, state, t])
      const body = state === 'failed' ? t('action.openFailed') : description
      const entry = jsx('button', {
        type: 'button',
        className: 'dsc-guide-entry',
        'data-sidebar-right-guide-entry': blank ? `${KIND}-blank` : compare ? `${KIND}-compare` : KIND,
        'data-failed': state === 'failed' ? '' : undefined,
        disabled: state === 'busy',
        title: body,
        onClick: onPick,
        children: [
          jsx('span', {
            key: 'icon',
            className: 'dsc-guide-entry-icon',
            'aria-hidden': 'true',
            children: compare ? '⇆' : '◫',
          }),
          jsx('span', {
            key: 'text',
            className: 'dsc-guide-entry-text',
            children: [
              jsx('span', { key: 'title', className: 'dsc-guide-entry-title', children: title }),
              jsx('span', {
                key: 'description',
                className: 'dsc-guide-entry-description',
                children: body,
              }),
            ],
          }),
        ],
      })
      if (!blank || history.length === 0) return entry
      return jsx(Fragment, {
        children: [
          entry,
          jsx('section', {
            key: 'history',
            className: 'dsc-guide-history',
            children: [
              jsx('h3', { key: 'title', className: 'dsc-guide-history-title', children: t('guide.historyTitle') }),
              jsx('p', { key: 'description', className: 'dsc-guide-history-description', children: t('guide.historyDescription') }),
              jsx('div', {
                key: 'items',
                className: 'dsc-guide-history-items',
                children: history.map((item) => jsx('button', {
                  key: item.sessionId,
                  type: 'button',
                  className: 'dsc-guide-history-item',
                  title: item.title,
                  onClick: () => openHistory(item),
                  children: item.title,
                })),
              }),
            ],
          }),
        ],
      })
    }

    //#endregion

    //#region styles

    const STYLE_ID = 'dsh-side-chat-styles'

    const CSS = `
.dsc-surface {
  display: flex;
  flex-direction: column;
  block-size: 100%;
  min-block-size: 0;
}
.dsc-question-action {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  border: 1px solid var(--dsw-alias-state-business-primary, #4d7cfe);
  border-radius: 999px;
  background: color-mix(in oklab, var(--dsw-alias-state-business-primary, #4d7cfe) 10%, transparent);
  color: var(--dsw-alias-label-primary, inherit);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.dsc-question-action:hover:not(:disabled) {
  background: color-mix(in oklab, var(--dsw-alias-state-business-primary, #4d7cfe) 18%, transparent);
}
.dsc-question-action:disabled {
  cursor: progress;
}
.dsc-question-action[data-state="done"] {
  color: var(--dsw-alias-label-secondary, inherit);
}
.dsc-question-action[data-state="failed"] {
  border-color: var(--dsh-color-danger, #d9534f);
}
.dsc-question-action-icon {
  font-size: 12px;
  line-height: 1;
}
.dsc-sync-control {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border: 1px solid var(--dsw-alias-border-l3, #3a3f4b);
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.dsc-sync-control:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, #2c313b);
}
.dsc-sync-control[data-state="done"] {
  border-color: var(--dsw-alias-brand-primary, #4d7cfe);
}
.dsc-sync-control[data-state="failed"] {
  border-color: var(--dsh-color-danger, #d9534f);
}
.dsc-sync-control:disabled {
  cursor: progress;
}
.dsc-tab-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  margin: 6px 8px 0;
}
.dsc-parallel-modes {
  display: flex;
  gap: 6px;
}
.dsc-parallel-mode {
  padding: 3px 9px;
  border: 1px solid var(--dsw-alias-border-l3, #3a3f4b);
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.dsc-parallel-mode[data-active] {
  border-color: var(--dsw-alias-brand-primary, #4d7cfe);
  color: var(--dsw-alias-label-primary, inherit);
}
.dsc-parallel-fields {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.dsc-parallel-label {
  color: var(--dsw-alias-label-tertiary, inherit);
  font-size: 11px;
}
.dsc-parallel-label[hidden],
.dsc-parallel-fields > textarea[hidden] {
  display: none;
}
.dsc-parallel-control {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border: 1px solid var(--dsw-alias-border-l3, #3a3f4b);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-1, #22262e);
  color: var(--dsw-alias-label-secondary, inherit);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.dsc-parallel-control:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, #2c313b);
}
.dsc-parallel-control[data-state="done"] {
  border-color: var(--dsw-alias-brand-primary, #4d7cfe);
  color: var(--dsw-alias-label-primary, inherit);
}
.dsc-parallel-control[data-state="failed"] {
  border-color: var(--dsh-color-danger, #d9534f);
}
.dsc-parallel-control:disabled {
  cursor: progress;
}
.dsc-export-control {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border: 1px solid var(--dsw-alias-border-l3, #3a3f4b);
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.dsc-export-control:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, #2c313b);
}
.dsc-export-control[data-state=done] {
  border-color: var(--dsw-alias-brand-primary, #4d7cfe);
  color: var(--dsw-alias-label-primary, inherit);
}
.dsc-export-control[data-state=failed] {
  border-color: var(--dsh-color-danger, #d9534f);
}
.dsc-export-control:disabled {
  cursor: progress;
}
.dsc-preferred-carry-control {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border: 1px solid var(--dsw-alias-border-l3, #3a3f4b);
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.dsc-preferred-carry-control:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, #2c313b);
}
.dsc-preferred-carry-control[data-state="done"] {
  border-color: var(--dsw-alias-brand-primary, #4d7cfe);
  color: var(--dsw-alias-label-primary, inherit);
}
.dsc-preferred-carry-control[data-state="failed"] {
  border-color: var(--dsh-color-danger, #d9534f);
}
.dsc-preferred-carry-control:disabled {
  cursor: progress;
}
.dsc-comparison-model-control {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border: 1px solid var(--dsw-alias-border-l3, #3a3f4b);
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.dsc-comparison-model-control:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, #2c313b);
}
.dsc-comparison-model-control[data-state="done"] {
  border-color: var(--dsw-alias-brand-primary, #4d7cfe);
  color: var(--dsw-alias-label-primary, inherit);
}
.dsc-comparison-model-control[data-state="failed"] {
  border-color: var(--dsh-color-danger, #d9534f);
}
.dsc-comparison-model-control:disabled {
  cursor: progress;
}
.dsc-preference-control {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border: 1px solid var(--dsw-alias-border-l3, #3a3f4b);
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.dsc-preference-control:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, #2c313b);
}
.dsc-preference-control[data-preferred] {
  border-color: var(--dsw-alias-brand-primary, #4d7cfe);
  color: var(--dsw-alias-label-primary, inherit);
}
.dsc-preference-control:disabled {
  cursor: not-allowed;
}
.dsc-mode-control {
  display: inline-flex;
  align-items: center;
  align-self: flex-end;
  gap: 5px;
  margin: 6px 8px 0;
  padding: 3px 8px;
  border: 1px solid var(--dsw-alias-border-l3, #3a3f4b);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-1, #22262e);
  color: var(--dsw-alias-label-secondary, inherit);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.dsc-mode-control:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, #2c313b);
}
.dsc-mode-control[data-mode="write"] {
  border-color: var(--dsw-alias-brand-primary, #4d7cfe);
  color: var(--dsw-alias-label-primary, inherit);
}
.dsc-mode-control:disabled {
  cursor: progress;
  opacity: 0.6;
}
.dsc-turn-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.dsc-fork-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 6px;
  border: 1px solid var(--dsw-alias-border-l3, #3a3f4b);
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  font: inherit;
  font-size: 11px;
  line-height: 20px;
  cursor: pointer;
}
.dsc-fork-badge:hover {
  background: color-mix(in oklab, currentColor 10%, transparent);
}
.dsc-fork-badge[data-running] {
  border-color: var(--dsw-alias-brand-primary, #4d7cfe);
  color: var(--dsw-alias-label-primary, inherit);
}
.dsc-fork-badge-icon {
  font-size: 12px;
  line-height: 1;
}
.dsc-turn-action {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 12px;
  line-height: 20px;
  opacity: 0.72;
  cursor: pointer;
}
.dsc-turn-action:hover:not(:disabled) {
  background: color-mix(in oklab, currentColor 10%, transparent);
  opacity: 1;
}
.dsc-turn-action:disabled {
  cursor: progress;
  opacity: 0.5;
}
.dsc-turn-action[data-failed] {
  color: var(--dsh-color-danger, #d9534f);
  opacity: 1;
}
.dsc-guide-entry {
  display: flex;
  align-items: center;
  gap: 14px;
  box-sizing: border-box;
  inline-size: 100%;
  min-block-size: 56px;
  padding: 14px 20px;
  border: 0.5px solid var(--dsw-alias-border-l3, #3a3f4b);
  border-radius: var(--dsl-guide-entry-radius, 12px);
  background: var(--dsw-alias-bg-layer-1, #22262e);
  color: var(--dsw-alias-label-primary, inherit);
  font: inherit;
  text-align: start;
  cursor: pointer;
}
.dsc-guide-history {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-block-start: 12px;
}
.dsc-guide-history-title {
  margin: 0;
  color: var(--dsw-alias-label-secondary, inherit);
  font-size: 12px;
  font-weight: 600;
}
.dsc-guide-history-description {
  margin: 0;
  color: var(--dsw-alias-label-tertiary, inherit);
  font-size: 11px;
}
.dsc-guide-history-items {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.dsc-guide-history-item {
  overflow: hidden;
  padding: 6px 10px;
  border: 1px solid var(--dsw-alias-border-l3, #3a3f4b);
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  font: inherit;
  font-size: 12px;
  text-align: start;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.dsc-guide-history-item:hover {
  background: var(--dsw-alias-interactive-bg-hover, #2c313b);
}
.dsc-guide-entry:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, #2c313b);
}
.dsc-guide-entry:disabled {
  cursor: progress;
  opacity: 0.72;
}
.dsc-guide-entry[data-failed] {
  color: var(--dsh-color-danger, #d9534f);
}
.dsc-guide-entry-icon {
  flex: none;
  inline-size: 26px;
  font-size: 20px;
  line-height: 1;
  text-align: center;
  color: var(--dsw-alias-label-secondary, inherit);
}
.dsc-guide-entry-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 3px;
  min-inline-size: 0;
}
.dsc-guide-entry-title {
  font-size: 14px;
  line-height: 1.4;
}
.dsc-guide-entry-description {
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary, inherit);
  font-size: 11px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsc-action-status {
  position: fixed;
  z-index: 80;
  inset-block-end: 18px;
  inset-inline: 0;
  box-sizing: border-box;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-inline: auto;
  inline-size: min(560px, calc(100vw - 32px));
  padding: 11px 12px;
  border: 1px solid var(--dsh-color-danger, #d9534f);
  border-radius: 10px;
  background: var(--dsw-alias-bg-elevated, #22262e);
  color: var(--dsw-alias-label-primary, #e6e8ee);
  box-shadow: 0 8px 28px rgb(0 0 0 / 32%);
  font-size: 12px;
}
.dsc-action-status-icon {
  flex: none;
  display: inline-grid;
  place-items: center;
  inline-size: 18px;
  block-size: 18px;
  border-radius: 999px;
  background: var(--dsh-color-danger, #d9534f);
  color: #fff;
  font-weight: 700;
}
.dsc-action-status-text {
  flex: 1;
  min-inline-size: 0;
  margin: 0;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.dsc-action-status-actions {
  flex: none;
  display: flex;
  gap: 6px;
}
.dsc-action-status-button {
  padding: 3px 9px;
  border: 1px solid var(--dsw-alias-border-l3, #3a3f4b);
  border-radius: 7px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.dsc-action-status-button:hover {
  background: var(--dsw-alias-interactive-bg-hover, #2c313b);
}
.dsc-action-status-retry {
  border-color: var(--dsh-color-danger, #d9534f);
}
.dsc-dialog {
  position: fixed;
  z-index: 70;
  inset-block-start: 16px;
  inset-inline: 0;
  margin-inline: auto;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 6px;
  inline-size: 320px;
  max-inline-size: calc(100vw - 40px);
  padding: 14px 16px;
  border: 1px solid var(--dsw-alias-border-l3, #3a3f4b);
  border-radius: var(--dsw-radius-xl, 14px);
  background: var(--dsw-alias-bg-layer-1, #22262e);
  color: var(--dsw-alias-label-primary, #e6e8ee);
  box-shadow: 0 10px 30px rgb(0 0 0 / 32%);
  font: inherit;
}
.dsc-dialog-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}
.dsc-dialog-body {
  margin: 0;
  color: var(--dsw-alias-label-secondary, inherit);
  font-size: 12px;
  line-height: 1.5;
}
.dsc-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-block-start: 4px;
}
.dsc-review {
  inset-block-start: 12vh;
  inline-size: min(560px, calc(100vw - 40px));
  gap: 10px;
}
.dsc-review-sources {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.dsc-review-source {
  padding: 3px 8px;
  border: 1px solid var(--dsw-alias-border-l3, #3a3f4b);
  border-radius: 999px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.dsc-review-source:hover,
.dsc-review-source[data-active] {
  border-color: var(--dsw-alias-brand-primary, #4d7cfe);
  background: color-mix(in oklab, var(--dsw-alias-brand-primary, #4d7cfe) 12%, transparent);
}
.dsc-review-label {
  margin: 0;
  color: var(--dsw-alias-label-tertiary, inherit);
  font-size: 11px;
}
.dsc-review-editor {
  box-sizing: border-box;
  inline-size: 100%;
  min-block-size: 150px;
  resize: vertical;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l3, #3a3f4b);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1, #22262e);
  color: var(--dsw-alias-label-primary, #e6e8ee);
  font: inherit;
  font-size: 12px;
  line-height: 1.5;
}
.dsc-review-editor:focus {
  outline: 2px solid var(--dsw-alias-brand-primary, #4d7cfe);
  outline-offset: 1px;
}
.dsc-review-context-preferred {
  border-color: var(--dsw-alias-brand-primary, #4d7cfe);
}
.dsc-review-error {
  min-block-size: 1.5em;
  margin: 0;
  color: var(--dsh-color-danger, #d9534f);
  font-size: 12px;
}
.dsc-dialog-button {
  padding: 5px 12px;
  border: 1px solid var(--dsw-alias-border-l3, #3a3f4b);
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.dsc-dialog-button:hover {
  background: var(--dsw-alias-interactive-bg-hover, #2c313b);
}
.dsc-dialog-primary {
  border-color: var(--dsw-alias-brand-primary, #4d7cfe);
  background: var(--dsw-alias-brand-primary, #4d7cfe);
  color: #fff;
}
.dsc-dialog-primary:hover {
  background: var(--dsw-alias-brand-primary-hover, #5f8aff);
}
.dsc-selection {
  position: fixed;
  z-index: 60;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border: 1px solid var(--dsw-alias-border-default, #3a3f4b);
  border-radius: 6px;
  background: var(--dsw-alias-bg-elevated, #22262e);
  color: var(--dsw-alias-text-default, #e6e8ee);
  font-size: 12px;
  line-height: 1.2;
  cursor: pointer;
  box-shadow: 0 4px 14px rgb(0 0 0 / 28%);
}

.dsc-selection[hidden] {
  display: none;
}

.dsc-selection:hover:not(:disabled) {
  background: var(--dsw-alias-bg-hover, #2c313b);
}

.dsc-selection:disabled {
  opacity: 0.55;
  cursor: progress;
}

.dsc-selection-icon {
  font-size: 13px;
  line-height: 1;
}

.dsc-turn-action-icon {
  font-size: 13px;
  line-height: 1;
}
.dsc-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-inline-size: 0;
}
.dsc-title > span:last-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsc-title-dot {
  inline-size: 6px;
  block-size: 6px;
  border-radius: 999px;
  background: currentColor;
  opacity: 0;
  flex: none;
}
.dsc-title-running .dsc-title-dot {
  opacity: 0.8;
  animation: dsc-pulse 1.4s ease-in-out infinite;
}
@media (prefers-reduced-motion: reduce) {
  .dsc-title-running .dsc-title-dot {
    animation: none;
  }
}
@keyframes dsc-pulse {
  0%,
  100% {
    opacity: 0.25;
  }
  50% {
    opacity: 0.9;
  }
}
`

    /** Mount the plugin stylesheet once. */
    function mountStyles() {
      if (document.getElementById(STYLE_ID) !== null) return
      const tag = document.createElement('style')
      tag.id = STYLE_ID
      tag.dataset.plugin = PLUGIN_ID
      tag.dataset.pluginCss = 'true'
      tag.textContent = CSS
      document.head.append(tag)
    }

    /** Drop the plugin stylesheet. */
    function unmountStyles() {
      document.getElementById(STYLE_ID)?.remove()
    }

    //#endregion

    //#region plugin

    /**
     * Register the side-chat resource type, its sidebar tab, its conversation
     * surface, and the per-turn entry point.
     * @param {object} ctx - client root context.
     */
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'side-chat: dictionaries')
      const t = ctx.locale.bind(NS)

      ctx.effect(
        () => ctx.resources.register(resourceProvider(ctx.sessions)),
        'side-chat: resource',
      )

      ctx.effect(
        () =>
          ctx.sidebarRightTabs.register({
            id: PLUGIN_ID,
            kind: KIND,
            patterns: [`${PREFIX}**`],
            priority: 'extension',
            canOpen: (address) => parseAddress(address) !== undefined,
            title: () => t('tab.title'),
            guide: [
              {
                id: 'branch',
                order: 10,
                title: () => t('guide.branchTitle'),
                description: () => t('guide.branchDescription'),
              },
              {
                id: 'comparison',
                order: 15,
                title: () => t('guide.compareTitle'),
                description: () => t('guide.compareDescription'),
              },
              {
                id: 'blank',
                order: 20,
                title: () => t('guide.blankTitle'),
                description: () => t('guide.blankDescription'),
              },
            ],
          }),
        'side-chat: sidebar type',
      )

      ctx.slots.inject('sidebar.right.tab.guide.entry', () =>
        ctx.slots.register(
          {
            name: 'sidebar.right.tab.guide.entry',
            key: PLUGIN_ID,
            locale: NS,
            inject: (sessionId) => ({
              openNew: (atSeq) => openSideChat(ctx, sessionId, atSeq, t),
              openCompare: (atSeq) => openParallelSideChat(ctx, sessionId, atSeq, t),
              openBlank: () =>
                openBlankSideChat(ctx, ctx.sessions.list?.getSnapshot()?.byId?.[sessionId]?.cwd, t),
              history: sideChatHistory(ctx, sessionId),
              openHistory: (entry) => {
                ctx.sidebarRight.openResource(buildAddress(entry.sessionId, entry.parentSessionId, entry.atSeq))
              },
            }),
          },
          SideChatGuide,
        ),
      )

      ctx.slots.inject('sidebar.right.pane.tab', () =>
        ctx.slots.register(
          {
            name: 'sidebar.right.pane.tab',
            key: PLUGIN_ID,
            children: { [SURFACE]: { kind: 'single', scope: 'session' } },
            inject: () => ({
              parallelWith: (childSessionId) => parallelSibling(ctx, childSessionId),
              sendParallel: (childSessionId, text, siblingText) => askBothSideChats(ctx, childSessionId, text, t, siblingText),
              preferredWith: (childSessionId) => preferredParallelOf(ctx, childSessionId),
              preferParallel: (childSessionId) => preferParallel(ctx, childSessionId),
              parallelKey: (childSessionId) => parallelKeyOf(ctx, childSessionId),
              switchModel: (childSessionId) => {
                const sibling = parallelSibling(ctx, childSessionId)
                if (sibling === '') throw new Error('this side chat has no comparison partner')
                return switchComparisonModel(ctx, childSessionId, sibling, t)
              },
              exportComparison: (childSessionId) => exportComparison(ctx, childSessionId, t),
              carryPreferred: (childSessionId, options) => carryPreferred(ctx, childSessionId, options, t, composerActions),
              syncMainLine: (childSessionId, parentSessionId) => syncMainLine(ctx, childSessionId, t, parentSessionId),
              t,
            }),
          },
          SideChatTab,
        ),
      )

      ctx.slots.inject('sidebar.right.pane.tab.title', () =>
        ctx.slots.register(
          {
            name: 'sidebar.right.pane.tab.title',
            key: PLUGIN_ID,
            inject: () => ({ sessions: ctx.sessions }),
          },
          SideChatTitle,
        ),
      )

      ctx.slots.inject(SURFACE, () =>
        ctx.slots.register({ name: SURFACE }, SideChatConversation),
      )

      ctx.slots.inject('conversation.composer.dock', () =>
        ctx.slots.register(
          {
            name: 'conversation.composer.dock',
            id: PLUGIN_ID + '-composer-bridge',
            order: 100,
            locale: NS,
          },
          SideChatComposerBridge,
        ),
      )

      ctx.slots.inject('conversation.session.header.actions', () =>
        ctx.slots.register(
          {
            name: 'conversation.session.header.actions',
            id: PLUGIN_ID + '-question-discussion',
            order: 80,
            locale: NS,
            inject: (sessionId) => ({
              discuss: (currentSessionId, pending) => discussQuestion(ctx, currentSessionId, pending, t),
            }),
          },
          SideChatQuestionAction,
        ),
      )

      ctx.slots.inject('conversation.chat.turnTail', () =>
        ctx.slots.register(
          {
            name: 'conversation.chat.turnTail',
            id: PLUGIN_ID,
            locale: NS,
            inject: (sessionId) => {
              const origin = originOf(ctx, sessionId)
              if (origin !== undefined) {
                return {
                  mode: 'carry',
                  run: (atSeq, options) => carryBack(ctx, sessionId, origin, options, t, composerActions),
                }
              }
              return {
                mode: 'open',
                sessionsAtTurn: (seq) => sideChatsAtTurn(ctx, sessionId, seq),
                openTurnSideChat: (entry) => openExistingSideChat(ctx, entry),
                run: (atSeq, options) =>
                  options?.compare === true
                    ? openParallelSideChat(ctx, sessionId, atSeq, t)
                    : openSideChat(ctx, sessionId, atSeq, t),
              }
            },
          },
          SideChatTurnAction,
        ),
      )

      ctx.effect(
        () =>
          ctx.sidebarRight.registerCloseHandler(KIND, (sessionId, tab) => {
            const parsed = addressOf(tab)
            if (parsed === undefined) return
            void retireSideChat(ctx, parsed.childSessionId, t)
          }),
        'side-chat: close handler',
      )

      restoreOrigins()
      restorePreferences()
      mountStyles()
      ctx.effect(() => () => unmountStyles(), 'side-chat: styles')
      ctx.effect(() => startSelectionHelper(ctx, t), 'side-chat: selection helper')
    }

    //#endregion

    //#region live title

    /**
     * Follow one catalog row as it changes.
     *
     * A side chat keeps working while its tab is collapsed or behind another
     * one, so the chip has to say so on its own: the catalog row is the only
     * place that knows, and it is a live snapshot rather than a value.
     *
     * @param {object} list - `sessions.list`, an observable snapshot.
     * @param {string} id - session to follow; empty follows nothing.
     * @returns {object | undefined} the row, or undefined when it is not listed.
     */
    function useSummary(list, id) {
      const subscribe = React.useCallback((notify) => list.subscribe(notify), [list])
      const read = React.useCallback(() => list.getSnapshot().byId[id], [list, id])
      return React.useSyncExternalStore(subscribe, read, read)
    }

    /**
     * Draw one side chat's chip: its captured title, plus a pulse while the
     * side chat is still running.
     * @param {{ useTabInfo: () => object, sessions: object }} props - slot kit plus the injected service.
     * @returns {object} React element.
     */
    function SideChatTitle({ useTabInfo, sessions }) {
      const { tab } = useTabInfo()
      const parsed = addressOf(tab)
      const summary = useSummary(sessions.list, parsed === undefined ? '' : parsed.childSessionId)
      const running = summary !== undefined && summary.running === true
      return jsx('span', {
        className: running ? 'dsc-title dsc-title-running' : 'dsc-title',
        children: [
          jsx('span', { key: 'dot', className: 'dsc-title-dot', 'aria-hidden': 'true' }),
          jsx('span', { key: 'label', children: summary?.displayTitle || summary?.title || tab.title }),
        ],
      })
    }

    //#endregion

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
