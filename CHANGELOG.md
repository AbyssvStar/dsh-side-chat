# Changelog

## Unreleased

- Add “Discuss pending question” while DSH waits on an `ask_user_question` or plan review; it opens a side chat seeded with the question and every option without answering or sending anything.
- Show a per-turn side-chat badge on the main line, limited to non-archived side chats with an exact known fork point; clicking focuses an open side chat or reopens it.
- Add a reviewed “Sync main line” action that reads only main-line prose after a side chat's inherited prefix, injects it into that side chat without sending a turn, and suppresses duplicate unchanged digests.

## 0.3.0

- Add a real headless Chrome smoke harness for consultation, forking, carry review, and carry-and-continue.
- Add a compare-side-by-side guide entry that opens a second fork in the other right-sidebar pane when space allows.
- Add “Ask both” to a comparison pair: one question becomes one independent turn in each side chat, with partial-send failures attributed to the recipient.
- Add a separate-questions mode to “Ask both”, so each side chat can receive a different phrasing while still producing one independent turn each.
- Label a comparison side chat distinctly so its session row remains distinguishable when both were opened within the same minute.
- Let either side chat of a comparison pair be marked as the preferred answer without changing the session or carrying anything back.
- Persist a comparison preference across reloads, clear it by choosing the same answer again, and scope it to that exact pair of sessions.
- Let one side of a comparison pair switch to an available model that differs from its sibling's, using DSH's own model directory.
- Let a comparison pair export both last answers as one Markdown file, including the main line, fork point, and current preference, without sending a turn or changing either session.
- Let either tab carry the preferred comparison answer through the normal editable review, so choosing a winner no longer means first switching to that pane.

## 0.2.0

- Add an editable carry-back review before changing the main line.
- Let the review choose a main draft or background context; Shift preselects context.
- Let the review switch between the generated summary and the original last answer.
- Support Escape to cancel the review without touching the parent.
- Add an explicit “carry and continue” action backed by the mounted parent composer submit bridge.
- Enforce consultation mode before a new side-chat Agent is announced, and make it a default-deny allowlist for unknown tools.
- Add per-side-chat consultation mode, defaulting to read-only and requiring an explicit switch before side-effecting tools run.
- List recent non-archived side chats in the right-sidebar entry and reopen them without navigating the main window.
- Offer an explicit second confirmation before replacing an occupied main draft.

## 0.1.1

- Keep an occupied main-line draft instead of treating `preserved` as a broken composer.
- Carry a selection back only when it comes from the current side chat.
- Accept only a summary from a newer turn; fail explicitly on timeout instead of carrying a stale answer.
- Restore side-chat origins with a null fork point and use the extension priority band for the third-party tab.
- Show the live session title in the side-chat tab.
- Clarify the implemented scope and carry-back boundaries in both READMEs and the design blueprint.

## 0.1.0

- Initial public release: fork from a completed turn, full chat in the right sidebar, selection to side chat, carry conclusion back to the main composer, background-context carry, blank side chats, archive prompt, and title activity pulse.
