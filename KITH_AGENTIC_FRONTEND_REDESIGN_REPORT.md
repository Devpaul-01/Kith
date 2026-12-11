# Kith agentic experience: frontend redesign report

Branch: `feat/ai-agent` (uncommitted working tree). Scope: the Assistant page and everything inside it: conversation, streaming replies, step activity, choices, approval cards, problems, composer, history, plus one app-shell fix (the notification drawer).

## 1. Summary

The Assistant was rebuilt around four goals: replies that stream calmly, an approval card that fits on a phone, a layout that holds from 320px to 1440px, and a design that looks like Kith rather than a generic AI dashboard.

- **Streaming:** replies now render as Markdown while they arrive, with no raw `**`, bare `1.` markers or half-built tables. Text is revealed smoothly. The live reply and the saved reply use the same renderer, so nothing jumps when a reply finishes.
- **Approval card:** at 320px it went from **808px tall** (taller than the 640px screen, with Approve and Reject off-screen) to **345px**, with both buttons in view. On desktop it went from 430px to 293px.
- **Responsive:** every width from 320 to 1440 passes the overflow, clipping, button-visibility and composer checks. Wide tables and code scroll sideways inside their own frames instead of being cut off.
- **Bugs fixed on the way:**
  - The approval card no longer remounts when the saved copy of a reply replaces the optimistic one. This was the cause of the one failing test in the original suite.
  - The closed notification drawer no longer leaks a shadow along the right edge or stays reachable by keyboard.
  - A StrictMode stall in the new smooth-reveal hook was caught by the E2E suite and fixed before delivery.
- **Contracts untouched:** no backend, API, auth, SSE transport or proposal-lifecycle changes. Every business rule is preserved, including the exact typed word `confirm` for tier-4 actions.

## 2. Before-and-after screenshots

All screenshots were taken by Playwright against the real app (Postgres + Supabase-compatible API + Express backend + Vite) running in the sandbox. Full sets are in `docs/redesign-screenshots/before` and `/after`; metrics are in `metrics.json` in each folder.

| View | Before | After |
|---|---|---|
| Approval card, 320px | ![](docs/redesign-screenshots/before/card-320.png) | ![](docs/redesign-screenshots/after/card-320.png) |
| Approval card, 390px | ![](docs/redesign-screenshots/before/card-390.png) | ![](docs/redesign-screenshots/after/card-390.png) |
| Approval card, 1024px | ![](docs/redesign-screenshots/before/card-1024.png) | ![](docs/redesign-screenshots/after/card-1024.png) |
| Approval card, 1280px | ![](docs/redesign-screenshots/before/card-1280.png) | ![](docs/redesign-screenshots/after/card-1280.png) |
| Long Markdown reply, 320px | ![](docs/redesign-screenshots/before/long-320.png) | ![](docs/redesign-screenshots/after/long-320.png) |
| Long Markdown reply, 1280px | ![](docs/redesign-screenshots/before/long-1280.png) | ![](docs/redesign-screenshots/after/long-1280.png) |
| Mid-stream, 1280px | ![](docs/redesign-screenshots/before/streaming-1280.png) | ![](docs/redesign-screenshots/after/streaming-1280.png) |
| Choice list, 1280px | ![](docs/redesign-screenshots/before/selection-1280.png) | ![](docs/redesign-screenshots/after/selection-1280.png) |
| Reply that failed midway, 390px | ![](docs/redesign-screenshots/before/problem-390.png) | ![](docs/redesign-screenshots/after/problem-390.png) |
| Empty conversation, 390px | ![](docs/redesign-screenshots/before/empty-390.png) | ![](docs/redesign-screenshots/after/empty-390.png) |
| Empty conversation, 1280px | ![](docs/redesign-screenshots/before/empty-1280.png) | ![](docs/redesign-screenshots/after/empty-1280.png) |
| Bottom of thread, 1024px | ![](docs/redesign-screenshots/before/bottom-1024.png) | ![](docs/redesign-screenshots/after/bottom-1024.png) |

Approval-card size, measured by the visual spec (width × height in px):

| Viewport | Before | After | Buttons in view before → after |
|---|---|---|---|
| 320 × 640 | 252 × 808 | 288 × 345 | no → yes |
| 360 × 740 | 292 × 748 | 328 × 345 | no → yes |
| 375 × 667 | 307 × 708 | 343 × 345 | no → yes |
| 390 × 844 | 322 × 656 | 358 × 345 | yes → yes |
| 430 × 932 | 362 × 600 | 398 × 301 | yes → yes |
| 768 × 1024 | 684 × 390 | 684 × 261 | yes → yes |
| 1024 × 768 | 428 × 570 | 684 × 253 | yes → yes |
| 1280 × 800 | 652 × 430 | 652 × 293 | yes → yes |
| 1440 × 900 | 684 × 390 | 684 × 253 | yes → yes |

## 3. Design improvements

Kith already had a design language: Plus Jakarta Sans, a blue primary (`#2563EB`), slate text, a light page surface and a violet accent kept for the assistant. The redesign uses only those tokens (`tailwind.config.js`) and adds just four motion keyframes. It adds no new colors, fonts, gradients or glass effects.

- **Replies without bubbles.** Assistant text sits in a readable column of at most 68 characters, beside a small solid violet "K" mark. The mark is hidden on phones, which gives back 36px of width. User messages are compact slate bubbles aligned right.
- **One memorable element, everything else quiet.** The violet caret and the running-step shimmer are the only things that move while the assistant works. Everything else is static.
- **Typography hierarchy.** Headings in replies now step down clearly: 17px semibold for h1/h2, 15px for h3/h4. Body is 15px with a 28px line height. Lists have muted markers, inline code is a soft chip, and links wrap anywhere so long URLs can't push the layout wider.
- **Choice list.** Choices are one divided list with radio indicators and 44px rows instead of separate bordered buttons. The radiogroup semantics and arrow-key navigation are kept.
- **Empty state.** A larger mark, a direct question ("What do you want to know about *workspace*?"), one line on what the assistant can do, and suggestions in a two-column grid from `sm` up.
- **Composer.** A single rounded field with a soft shadow and a visible focus ring, 44px send and stop buttons on touch, and a keyboard hint shown only for fine pointers on `sm` and up.
- **Layout.** The conversation-history column now appears only from 1280px (`xl`). At 1024px it used to squeeze the conversation to about 510px between two sidebars; history is still one tap away in the header sheet.
- **Copy.** Sentence case throughout, verbs on buttons, and errors that say what happened and what to do. Tier labels are "Needs your approval", "Admin action" and "Sensitive action".

## 4. Streaming improvements

New: `src/components/assistant/markdown/blocks.ts`, `src/hooks/useSmoothText.ts`. Rewritten: `MarkdownText.tsx`, `LiveTurn.tsx`, `ActivityLine.tsx`, `StepList.tsx`, `TurnProblem.tsx`, `MessageList.tsx`, `JumpToLatest.tsx`.

- **Block-wise rendering.** `splitBlocks` cuts the reply into top-level Markdown blocks, keeping code fences, lists and tables whole. Each block is memoised, so as tokens arrive only the last block re-renders.
- **Tail repair.** `repairTail` fixes only the block still being written. It closes an open code fence, inline code span or bold run. It drops a trailing syntax-only line (`-`, `1.`, `#`, `>`), shows link text until the URL is complete, and holds a table back until its separator row arrives. The reader never sees broken Markdown.
- **Smooth reveal.** A `requestAnimationFrame` loop reveals the backlog in about 8 frames, so bursts arrive as an even flow and slow streams don't lag. It is disabled under `prefers-reduced-motion`, and finished replies appear at once. Each effect run owns and cancels its own frame; this is the StrictMode fix, covered by a regression test.
- **No settle shift.** Live and saved replies use the same renderer and the same spacing. Rows are keyed by `turn_id:role`, so the optimistic row and the saved row are the same React element.
- **Caret.** A 2px violet caret sits at the end of the deepest text still arriving, including nested list items and quote paragraphs, using CSS `:has()`. It is announced as `aria-busy` while streaming.
- **Activity.** One quiet line shows the current step label, written by the server with no tool arguments or private reasoning. It turns into "Used N steps" when the reply settles and expands into a small timeline with done, failed and running states. Slow turns add "Still working. Larger questions can take up to a minute."
- **Failure midway.** The partial text stays visible above an inline alert with Retry, Edit message and Details. A user who stopped the reply gets a neutral version of the same alert.
- **Auto-scroll.** The existing follow-when-near-bottom logic is kept. The jump-to-latest pill now shows a pulsing dot while a reply streams, messages fade out under the composer instead of being cut by a hard edge, and the composer never covers the last message (asserted at every width).
- **Tables and code.** Tables sit in a sideways-scroll frame with edge shadows that appear only when there is more to scroll (ResizeObserver), and column alignment is honoured. Code blocks scroll sideways and have a copy button that is always visible on touch.

Patterns adapted from 21st.dev "Message Thread" (sticky jump button, compact tool rows, streaming cursor, hover actions), restyled to Kith's tokens, with motion done in CSS rather than adding a motion dependency.

## 5. Proposal card improvements

Rewritten: `ProposalCard.tsx`, `ProposalChanges.tsx`, `ProposalOutcome.tsx`, `TypedConfirmation.tsx`, and `presenters.ts` (new `summaryRows`).

- **Hierarchy.** A 32px tinted status square (shield for pending tiers; check, cross, clock, alert or spinner for other states), then the tier label, then the summary as the title.
- **Progressive disclosure.** The card shows the first 3 non-empty change rows, with long values clamped to 2 lines. "Show N more details" and "Show full details" reveal the rest. Before→after values show a struck-through old value and an arrow. Decided cards collapse to one outcome line plus "Show details".
- **Actions always in reach.** The footer holds the expiry ("Expires 14:05", turning amber as "Expires in 1:42" in the last two minutes) and Reject/Approve. Below 400px the buttons fill a two-column grid; they are 44px tall below `lg` and 36px on desktop. Tier 4 says "Approve, then confirm", then shows the typed-confirmation field. It autofocuses without scrolling, lays out in a column and turns into a row from 480px.
- **Phones.** Details use the card's full width; from `sm` they line up under the title.
- **Everything preserved.** All statuses (pending, awaiting_confirmation, executed, rejected, expired, failed, approval/confirmation/rejection pending, audit_pending with Finish, indeterminate), the load-failure retry, locked notices, expiry handling, screen-reader announcements at 60s and at expiry, `data-testid` and `data-status`.

Structure adapted from 21st.dev "Tool Approval" (icon square, title, status, "View details" disclosure, compact footer, collapse on decision), with the decided-state footer idea taken from Caliper's Tool Approval.

## 6. Responsive improvements

- No horizontal page overflow at 320, 360, 375, 390, 430, 768, 1024, 1280 or 1440. The spec checks page `scrollWidth` and any element past the right edge, excluding deliberate sideways-scroll regions.
- Assistant mark hidden below `sm`, so replies use the full width on phones.
- Wide tables and code scroll inside their own frames; links and user text wrap with `overflow-wrap:anywhere`.
- Touch targets of at least 44px below `lg` on approval buttons, choices, send/stop, problem actions and jump-to-latest. Hover-only controls (copy, conversation menu) are keyed to `pointer:fine` and always visible on touch.
- History column only from `xl`; history opens as an animated sheet below that.
- Composer respects the safe-area inset. The mobile spec checks that it stays on screen when the keyboard takes half the viewport.
- Notification drawer closed state is `invisible translate-x-full shadow-none`, so it has no leaked shadow on the right edge and no off-screen focus stops.

## 7. Libraries and components

No new runtime dependencies. Existing: React, Tailwind, react-markdown + remark-gfm, Radix, lucide-react, date-fns.

21st.dev was used to research patterns before building, and to review code afterwards:

- [Message Thread](https://21st.dev/@mohammadshehadeh/components/message-thread) (id 31661): fetched. Adopted the ResizeObserver follow, sticky jump button, compact activity rows and streaming cursor.
- [Tool Approval](https://21st.dev/@starc007/components/tool-approval) (id 26580): fetched. Adopted the icon square, title and status, details disclosure, compact footer actions and collapse on decision.
- Surveyed for comparison: AI Tool Approval (39558), Approval Card (23595, 36498), Tool Approval by Caliper (47297, decided-state footer), Prompt Input (28187, 31882), Input Bar (12399), Thought Chain (29416), Chain of Thought (28391), Tool Call Inspector (27026), AI Tool Call (23789).
- **21st `check` review** of EmptyConversation, ProposalCard and Composer:
  - 1 error: the textarea's `focus:outline-none`. Accepted on purpose: the visible focus indicator is the form's `focus-within` border and 4px ring, which wraps both the field and the button.
  - 6 suggestions about arbitrary type sizes (13px, 15px, 22px) and hardcoded colours. Kept as deliberate steps between Tailwind's `sm` and `base`. Promoting them to named tokens is a good follow-up.

Skills used: frontend-design (direction, restraint, avoiding templated tells, self-critique via screenshots) and design-superpowers:design (maturity L1: compose from existing tokens, UX heuristics review).

## 8. Testing

All runs were against the real local stack:

- Postgres 16
- `@supabase/lite` serving the Supabase auth and REST API
- the Express API + BullMQ workers with Redis
- Vite

The only substitute is the language model. The repo's own `e2e/support/scripted-model.cjs` stands in for Groq; see limitations.

| Check | Result |
|---|---|
| `npx vitest run tests/agent` | **70 / 70 passed**: 54 existing (2 updated for deliberate copy changes) + 16 new in `tests/agent/streaming.test.tsx` covering block splitting, tail repair, mid-stream rendering, table frame, smooth reveal and the StrictMode regression |
| `npx tsc --noEmit` | no errors in changed files (pre-existing errors elsewhere in the repo are unchanged) |
| `npx vite build` | passes |
| Playwright, all 12 spec files, `chromium` + `mobile` projects | **all passed**. One run covered the first 47 of 72 tests with no failures before the 10-minute shell limit cut it off. A second run covered the remaining specs: 29 / 29 passed, including the visual spec and both assistant mobile specs |
| Baseline before the redesign | 18 / 19 assistant E2E passed; the mobile approval-card test failed on a card remount. It now passes |
| New `e2e/assistant.visual.spec.ts` | Seeds a real workspace, event, tasks, contribution and dispute. Then: the empty state at 9 widths; a list reply; a long Markdown reply screenshotted mid-stream; a choice → approve → executed; a tier-4 dispute → awaiting confirmation; a long event proposal; checks at 9 widths (overflow, buttons in viewport, card inside the screen, touch height, composer below messages); a reply that fails midway. Writes screenshots and `metrics.json` |
| Manual inspection | Screenshots at every width were opened and reviewed. Defects found and fixed this way: the caret dropping to its own line after nested lists, narrow detail values on phones, the phone composer hint row, and screenshots taken mid-transition (the spec now waits for finite animations) |

Test-only additions: scripted-model rules for "long answer" (word-sized tokens with delay), "fail midway" (stream errors after partial text) and "plan a detailed event" (long proposal). `e2e/support/fonts.ts` serves Plus Jakarta Sans locally because Google Fonts is blocked in the sandbox.

## 9. Remaining limitations

- **No real LLM.** No provider key was available, so replies come from the repo's scripted model through the real backend, streaming and proposal pipeline. Real-model pacing, very long tool chains and unusual Markdown from a real model were not exercised.
- **Network interruption** was tested as a stream that errors midway (server side) and as page reloads mid-turn (existing spec). Toggling offline in the browser was not tested.
- **Browsers:** only Chromium (desktop and a mobile-emulated profile). Safari and Firefox were not run. The caret placement uses CSS `:has()` (Safari 15.4+, Firefox 121+); without it, the caret falls back to the end of the list block.
- **Sentry and Google sign-in hosts** are blocked in the sandbox; the resulting console noise is environmental and not from the app.
- **Full-suite timing:** because of the 10-minute shell limit, the full Playwright suite ran in two invocations rather than one.
- **Repo-wide TypeScript errors** outside the assistant (pre-existing) were left alone.
- **Arbitrary type sizes** (13/15/22px) should be promoted to named tokens in `tailwind.config.js` if the team adopts them elsewhere.

## 10. Final assessment

The two highest-priority areas are done and verified in the running app:

- **Streaming** is readable from the first token, stable when it settles, and honest about failure.
- **Responsiveness:** the approval card is less than half its former height on phones, with its actions always in view, and every tested width is free of overflow.

The design stays inside Kith's own tokens and has one intentional accent, so it reads as part of the product rather than a bolted-on chat widget. Every existing behaviour and API contract is preserved, and every existing test passes. The main open risk is behaviour with a real model and in non-Chromium browsers, which should get a pass before release.
