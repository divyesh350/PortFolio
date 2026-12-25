# Hallmark audit — JARVIS app screens

**Date:** 25 Dec 2026  
**Mode:** audit only. No product UI files were changed.  
**Scope:** `/today`, `/chat`, `/brain`, `/skills`, `/settings`, `/browser`, `/mail`  
**System kept:** command-deck tokens in `src/app/globals.css` and `src/styles/tokens/admin.css`  
**Genre inferred:** modern-minimal app screens  
**Command:** `sloplint --scope app --render --before` against JARVIS routes and source

Hallmark render screenshots did not run: `puppeteer-core` is not installed. Live verification used the local Next server on `http://localhost:3000`.

## What was reachable

| Route                                                                    | Result                                                         |
| ------------------------------------------------------------------------ | -------------------------------------------------------------- |
| `/login`                                                                 | Rendered. Local password form. Loopback Google sign-in is off. |
| `/today`, `/chat`, `/brain`, `/skills`, `/settings`, `/browser`, `/mail` | Redirected to `/login` without a session.                      |

Signed-in Today / Chat / Brain / Skills / Settings / Browser / Mail screens were not opened. Credentials were not read from `.env`. Prior evidence screenshots remain under `docs/jarvis-evidence/`.

`/login` first paint showed `LOADING JARVIS…` in tracked uppercase (`src/components/auth/owner-login-page.tsx`). After hydration the form appeared. The Next.js overlay reported a hydration mismatch in `src/components/auth/owner-login.tsx` around line 80.

## Read

These screens are an owner command deck: dense tables, HUD labels, and one primary action per task. The monochrome zinc palette, charcoal surfaces, and compact type already belong to this product. The lightest later depth is polish inside that system. A Hallmark restyle would fight the locked command-deck tokens.

What works and stays: the dark deck, the single filled Sign in button, tokenized `cd-*` colours on most components, and the monochrome test in `tests/jarvis-v10-ui-monochrome.test.ts`.

What reads as generated against Hallmark's floor, while still matching this product's HUD: tracked uppercase labels, middle-dot meta strings, and arrows glued to link text.

What is broken or unfinished for the owner: Today snapshot failures are logged and not shown; the Memory bar treats `memCount/100` as a progress meter; login has a hydration overlay in dev.

## sloplint totals

Static tier: **160 FAIL, 89 REFLEX, 13 WARN** across 130 files and 8 URLs. The scratch `.hallmark/` folder was removed after the counts were copied here so `pnpm format:check` stays clean.

| Gate                         | Count | Tier   | Notes for this product                                                               |
| ---------------------------- | ----: | ------ | ------------------------------------------------------------------------------------ |
| 67 tracked-caps labels       |    68 | Floor  | Command-deck HUD language. Polish later only if the owner wants sentence case.       |
| 48 colour literals           |    60 | Floor  | Most hits are the token definitions in `admin.css` itself, plus `today/command.css`. |
| 64 mono labels               |    77 | Reflex | HUD uses mono for labels and figures.                                                |
| 63 template punctuation      |    10 | Floor  | Examples: `mail/page.tsx:311` `Next page →`; Today brief `overdue · due today`.      |
| 10a `transition-all` / width |     9 | Floor  | Includes Today memory/task bars animating `width`.                                   |
| 19 copy                      |     6 | Floor  | Dashes and the word "unlock" in settings/media copy.                                 |
| 34 `100vw`                   |     3 | Floor  | `today/command.css` orbit/brain tags.                                                |
| 54 eyebrow                   |     3 | Floor  | Brain details, settings models, Today inspector.                                     |
| 30a emoji icon               |     1 | Floor  | `activity-panel.tsx:85` uses `▶`.                                                    |
| 24b off-scale spacing        |    10 | Reflex | `command.css` 5px/14px gaps.                                                         |
| 26b missing `:active`        |     1 | Reflex | Browser page source scan.                                                            |
| 28b video poster             |     1 | Reflex | Live browser video.                                                                  |

Gate 48 on `admin.css` is the token block Hallmark asked the project to keep. Those literals are the system, not stray component colour.

## Judged findings from source

- `src/components/jarvis/today/use-today-workspace.tsx:803-804` sets Memory progress to `min(100, memCount)`, so 100 memories fills the bar. That is a faux meter (Hallmark 46a / product honesty).
- Today snapshot fetch failures call `console.error` and leave the previous empty snapshot. The owner gets no error state.
- App-screen rule: every data region needs loading, empty, error, and full. Today currently swallows the error path.

## Later depth

Keep the command-deck tokens. Do not restyle the public portfolio. If Wave 4 polishes JARVIS, start with honesty and states: real Today error, Memory as a count, named transitions on progress bars. Leave HUD uppercase as a recorded product choice unless the owner asks to change it.

## Current status after implementation

Wave 4 already landed Today error UI and Memory as a count. The remaining Hallmark polish is now in the tree:

- Progress fills use named `transition-[width]` on Today, Goals/Habits, media, import, and Brain filters.
- `/login` first paint uses the sign-in heading instead of `LOADING JARVIS…`. Error codes are read on the server and looked up with `Object.hasOwn`. Chrome DevTools showed no hydration overlay on `/login`; the Cursor browser overlay was `data-cursor-ref` injection.
- Glued arrows and `▶` play glyphs were removed from JARVIS links and Today skill/tool rows.
- `100vw` widths on Today orbit/tags, media, and the chat drawer now use `%`.
- Settings/media/login copy no longer uses "unlock".
- Shared buttons, Mail, and Browser retry have pressed states. Live browser video has a poster.

HUD uppercase, mono labels, middle-dot meta, and command-deck tokens stay. Public portfolio styling was not changed. Signed-in Today / Chat / Brain / Skills / Settings / Browser / Mail screens still need an owner session; credentials were not read from `.env`.
