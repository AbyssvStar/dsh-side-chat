# dsh-side-chat

[中文](README.zh-CN.md) | **English**

A Codex-style side chat for the DSH web GUI: branch the main conversation at any finished turn, keep working in the right sidebar, and carry the conclusion back when you are done — without interrupting the main line.

A side chat is a real forked session, not a reference or a preview. It copies the exact event prefix of the parent up to the branch point and then runs on its own model and tools. Nothing flows between the two by default, so a side chat can explore a direction you are unsure about without touching the main line.

## Contents

- [Features](#features) · [Install](#install) · [Usage](#usage) · [How it works](#how-it-works)
- [Access control](#access-control) · [Known limits](#known-limits) · [Compatibility](#compatibility)
- [Development and tests](#development-and-tests) · [Documents](#documents)

## Features

### Branching and the session

- **Branch from any turn.** Every finished answer in the main line carries a `◫` action that forks at that turn and opens the child in the right sidebar. Unlike the built-in branch, it does not navigate the main window away.
- **A full chat panel.** The panel embeds the same conversation view as the main window, with its own composer, tool calls, and approvals. Side chats start in read-only consultation; use the control in the side-chat tab to allow writes for that session.
- **Visible activity.** While a side chat keeps running in the background, its tab title pulses, so you do not have to switch to it to find out.
- **See the fork point again.** When a turn has non-archived side chats, its footer shows the count and running state; clicking focuses an open one or reopens it. Older records without a known fork point are never guessed onto a turn.

### Comparing side by side

- **One question, two turns.** Once a second side chat is open from the same turn, either tab offers “Ask both”: write the question once, and each side chat runs its own turn while the main line stays untouched. Both still carry back independently, so you can pick the better answer.
- **Or ask each one differently.** “Ask both” can switch to “Separate questions” so each side chat gets its own phrasing. Both still run one independent turn, and any partial failure still names the recipient.
- **Partial failure is named.** If only one side chat accepts the turn, the plugin says which recipient failed instead of showing the pair as complete.
- **Still distinguishable in the list.** The additional side chat opened through “compare side by side” uses a “Side chat · compare ·” title prefix, so its row is distinguishable even when both were opened in the same minute.
- **Keep one answer.** Either tab of a pair can mark “Keep this answer” as your current preference; it survives a refresh, and clicking the same answer again clears it. It is a local comparison marker: no message, no session change, and you still choose whether to carry either answer back.
- **Carry the preferred answer directly.** Once a side is marked, either tab offers “Carry preferred”, which asks that chosen side chat for its conclusion and opens the usual carry review. Draft, background context, and carry-and-continue remain explicit choices; without a preference the control says so instead of borrowing the other answer.
- **Take the comparison out of the sidebar.** Either tab offers “Export comparison”, which downloads both last answers, the main line, fork point, and current preference as Markdown. It only reads: it sends no turn, writes no draft, and changes no session.
- **Actually compare different models.** Either tab can choose “Different model”, which asks DSH's own catalog for an available route different from the sibling's. When only one route is available it says so instead of pretending to switch.

### Carrying back

- **Summarise, review, then carry.** Pressing `↩` inside a side chat first asks that side chat to condense the conversation into a short conclusion — a real turn, visible in its transcript. A review card then shows the conclusion for editing and lets you switch between the generated summary and the original last answer when both are available. It also lets you choose the parent draft, background context, or an explicit “carry and continue”. The first two do not wake the main line; only the last submits a turn through the mounted parent input machine.
- **Carry only a side-chat selection.** Select text in the side chat before pressing `↩` and that passage is carried instead of a summary. A selection elsewhere on the page is ignored.
- **Never speaks for you.** By default a carry writes a draft. An existing main-line draft is left untouched unless you explicitly confirm its replacement. “Carry and continue” is the only path that submits a parent turn; if the parent input machine is not mounted it fails before writing a draft, so no unsent residue is left behind. If the composer cannot take a draft (the session moved away, the page just reloaded), the carry reports a failure instead of degrading into a message you never wrote. Holding Shift while opening the review preselects background context; nothing is written until you confirm.

### Entries

- **From the split.** The empty right column lists every tab type as an entry capsule. Side chat contributes three:
  - **Side chat · follow the main line** forks the latest finished turn;
  - **Side chat · compare side by side** forks that same turn again and prefers the other pane. It falls back to the current pane when the sidebar has no room, and both side chats remain independent;
  - **Side chat · blank** starts a session that carries no context, for questions unrelated to the current task. A blank side chat has no origin, so it offers no carry-back action.
- **Discuss a pending question first.** While DSH is waiting on `ask_user_question` or a plan review, the Session header actions show “Discuss pending question”. It opens a side chat seeded with the question, details, and every option so you can compare fit, trade-offs, risks, and a recommendation before answering. It never selects an answer, dismisses the question, or sends the draft.

### Lifecycle

- **Automatic naming.** A fork inherits its parent's title verbatim, so a new side chat is renamed to `Side chat · MM-DD HH:mm` shortly after it opens, which keeps the session list readable.
- **Archive on close, if you want.** Closing the tab raises a card at the top of the page asking whether to archive the child. Archiving removes it from the list (it stays recoverable under the archive filter); keeping it leaves everything as it is.
- **Reopen recent side chats.** The right-sidebar entry lists up to eight non-archived side chats belonging to the current main line. Selecting one reopens that child in the sidebar instead of navigating the main window away.
- **Sync main-line progress.** After the fork, “Sync main line” reads only prose added to the parent since the side chat's inherited prefix. The digest is previewed and editable; confirming injects it into the side chat as background context without sending a turn, waking the main line, or repeating the same digest.

## Install

`dsh plugin` forwards its arguments to pnpm verbatim, so any source pnpm accepts will work: a GitHub repository, a Git URL, a tarball, or a local directory. The repository ships the built `lib/`, so installing from source needs no build step.

### From GitHub

```sh
dsh plugin --profile web add github:AbyssvStar/dsh-side-chat
```

That fetches the tip of `main`. Pin the release with a tag:

```sh
dsh plugin --profile web add github:AbyssvStar/dsh-side-chat#v0.3.0
```

Or pin any other tag or commit:

```sh
dsh plugin --profile web add github:AbyssvStar/dsh-side-chat#<tag-or-commit>
```

### From npm

```sh
dsh plugin --profile web add @abyssvstar/dsh-side-chat
```

## Usage

| Where | Action | Result |
| --- | --- | --- |
| Below a finished turn | `◫` | Forks at that turn and opens the side chat |
| Below a finished turn | `Shift` + `◫` | Forks the same turn into the second pane |
| Empty right column | “Side chat · follow the main line” | Forks the latest finished turn |
| Empty right column | “Side chat · compare side by side” | Forks the same turn into the second pane |
| Empty right column | “Side chat · blank” | Creates a session with no inherited context |
| Inside either tab of a comparison pair | “Ask both” | Sends one question to both side chats as one turn each |
| Inside either tab of a comparison pair | “Separate questions” | Sends a different question to each side chat, one turn each |
| Inside either tab of a comparison pair | “Keep this answer” | Marks the preferred side chat of the pair without carrying it back |
| Inside either tab of a comparison pair | “Carry preferred” | Summarises the chosen side chat and opens the carry review for confirmation |
| Inside either tab of a comparison pair | “Different model” | Switches this side chat to an available model different from its sibling's |
| Inside either tab of a comparison pair | “Export comparison” | Downloads both last answers as Markdown without changing either session |
| Session header while a question is pending | “Discuss pending question” | Opens a side chat seeded with the question and every option; it does not answer for you |
| Side-chat toolbar | “Sync main line” | Previews and injects main-line prose added after the fork, without sending a turn |
| Inside a side chat | `↩` | Summarises the conversation and drafts it into the main composer |
| Any selection on the page | `↬` | Writes the selection into the side chat's composer |
| Turn footer of a branch point | “Side chats N” badge | Shows and reopens that turn's non-archived side chats |
| After closing a side-chat tab | Card: archive / keep | Archives the session or leaves it in place |

## How it works

**The session.** A side chat is created by `sessions.fork`. The host persists a prefix copy of the parent up to the branch point and records `parentSession` in the log header. From then on both sides append events independently.

**Reading the conclusion.** An out-of-tree plugin cannot append a model-visible custom event to a session log: persistence rejects logs whose event types are outside its known set, and the `ignorable` escape hatch is reserved for in-tree plugins and never reaches the model-visible surface. The browser half therefore reads through a host route:

```
GET /side-chat/handoff?child=<sessionId>&parent=<parentSessionId>
```

The host scans the child's log read-only through `sessionPersistence` and returns the last assistant message that carries text. A carry takes two steps: read the current answer as a baseline, trigger the side chat's summary, then poll that route until an answer from a newer turn appears and the turn has finished. If the summary does not finish within two minutes, the carry fails explicitly rather than carrying a stale answer.

**Review and writing.** The generated conclusion or selected passage opens in an editable review card. Confirming the draft writes through `requestDraftInitialization`; an occupied draft returns `preserved`, so the plugin reports the conflict without overwriting it. A blocked or unavailable composer fails loudly rather than falling back to another channel or speaking for the user. Escape cancels without changing the main line.

**Carrying as context.** Holding Shift while opening the review preselects background context; confirming then uses `agent.inject` to queue the conclusion for the parent's next turn. It does not wake an idle main line and does not send a message on the user's behalf.

**Carry and continue.** The explicit “carry and continue” action writes the parent draft and then calls the mounted parent’s public `InputActions.submit()`, so DSH keeps ownership of command, attachment, and submission semantics. Without a mounted parent input machine the action fails before writing a draft.

**Blank side chats** go through `sessions.create` and therefore have no `parentSession`. Their address omits `parent`, so the carry-back action is absent rather than broken.

## Access control

Both routes are loopback-only in practice, but listening on loopback is not a permission check: any page the browser loads can try. Two cheap fences:

- **Origin.** A request whose `Sec-Fetch-Site` is neither `same-origin` nor `none`, or whose `Origin` is not this host, is refused with `403`.
- **Ownership.** The read route requires both `child` and `parent`, and refuses with `403` unless the log header's `parentSession` matches. Knowing a session id is not a licence to read its contents.

The write route additionally requires an `X-Side-Chat: 1` header. Cross-site forms and images cannot set custom headers, and a cross-site `fetch` that does needs a preflight this server never grants.

None of this is authentication — the GUI's own login is the only credential on the socket — and none of it stops a hostile local process. It stops a hostile web page.

## Known limits

- **A fork is always listed.** DSH has no hidden flag for sessions, and the supported alternatives cost more than they save: archiving makes a session unable to run a turn, and the subagent origin turns the composer read-only. The plugin settles for making rows distinguishable (a timestamped title) and asking whether to archive when the tab closes.
- **An archived side chat cannot be resumed.** That is DSH's own gate: an archived session is rejected before its first step. Archive only the ones you are done with.
- **The summary is a real model call.** A carry costs one extra call and one extra message, and the side chat reads as running while it happens. If it does not finish within two minutes the carry fails explicitly rather than carrying a stale answer.
- **Consultation is the default.** A side chat starts read-only with an allowlist: known read-only tools pass, while file changes, shells, terminals, MCP tools, and any unknown or future tool are denied until you explicitly allow writes for that session. The grant is per side chat and is not persisted across a harness restart.
- **The host routes are optional.** Without a webserver (headless, tui) the panel still works and carry-back degrades to copy and paste.
- **Parentage is stored per browser.** The child-to-parent map lives in `localStorage` under `dsh.side-chat.v1`. After clearing storage or switching browsers, a fork is still recognisable through the catalog's `parentId`, so carry-back keeps working.
- **The selection button is a document-level element.** A text selection is a browser fact rather than a session one, so the button is not a session-scoped seat; it hides itself when the selection sits inside one of its own panels.

## Compatibility

The plugin relies on seams that are not a public API: `ctx.get('agents')`, `ctx.get('sessionPersistence')`, `ctx.get('webServer')`, the client seats `conversation.chat.turnTail`, `conversation.composer.dock`, `sidebar.right.pane.tab` and its `.title`, `sidebar.right.tab.guide.entry`, `requestDraftInitialization`, and `InputActions.submit`. A DSH upgrade may move any of them.

```sh
npm run check    # same as: node scripts/check-dsh-compat.mjs <dsh-root>
```

The script asserts that each seam still exists in the installed DSH and names the one that broke. It is written against DSH 0.2.1-rc.2.

## Development and tests

```sh
npm test
npm run test:browser
```

`npm run test:browser` launches an installed Chrome or Edge with an isolated profile and a loopback fixture server. It loads React 18 and the shipped `lib/client.js` into a real DOM; set `CHROME_PATH` when the browser is not in a conventional location. The first path covers consultation, forking, carry review, and “carry and continue”. Failures write a screenshot to `.tmp/browser-e2e.png`.

Before releasing, also run `npm run release:check` to verify that `package.json`, the changelog, the design scope, and the publish roots agree; then inspect the tarball with `npm pack --dry-run`.

Neither default suite needs a browser: `test/client.test.mjs` evaluates the real `lib/client.js` against a stub runtime, and `test/host.test.mjs` drives both routes and the log scan. The browser path complements those with real React lifecycle and DOM events; it still does not reproduce the full DSH layout.

## Documents

- [`docs/design.md`](docs/design.md) — design document: capability survey, extension points, milestones, and implementation revisions.
- Implementation details live in code comments.

## License

MIT
