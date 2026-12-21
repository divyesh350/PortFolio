# Dependable Assistant Upgrade — Browser Evidence (Mocked API)

> **Important:** All screenshots and DOM measurements in this directory were captured via headless Google Chrome (Chrome DevTools Protocol) against a **production Next.js build (`next start`) backed by a local synthetic mock API** (`127.0.0.1:8009`). They verify responsive layout, wrapping, windowing, visual hierarchy, and error recovery states using synthetic data only — they do **not** represent live LLM provider output, live database queries, or live browser automation.

## Captured Scenarios

| File                           | Viewport | What it verifies                                                                              |
| ------------------------------ | -------- | --------------------------------------------------------------------------------------------- |
| `chat-1440-collapsed.png`      | 1440×900 | Restrained 3-zone monochrome `/chat`, cash-flow planning reply, SQL code block, memory badges |
| `chat-1440-expanded.png`       | 1440×900 | Expanded 18k-character synthetic paste card with scroll offset preserved                      |
| `chat-1440-agents.png`         | 1440×900 | Context Drawer open on **Agents** tab with running/completed background tasks                 |
| `chat-1440-error-recovery.png` | 1440×900 | Recoverable `503` failure bubble with Edit / Retry / Copy while preserving the user draft     |
| `chat-768.png`                 | 768×1024 | Tablet layout, collapsed long-paste charcoal card, wrapped long URL                           |
| `chat-390.png`                 | 390×844  | Mobile viewport, zero horizontal overflow                                                     |
| `chat-360.png`                 | 360×800  | Narrow mobile viewport, Copy button header bar above `<pre>`, concise placeholder             |
| `brain-facts-1440.png`         | 1440×900 | `/brain` **Facts & Privacy** view with sticky nav bar, review queue, and Forget by topic      |
| `today-1440.png`               | 1440×900 | `/today` Neural Core canvas preserved on monochrome command deck                              |
| `today-390.png`                | 390×844  | Mobile `/today` under `prefers-reduced-motion: reduce` (notes portrait sphere aspect ratio)   |

## Measurements (`metrics.json`)

- **Horizontal overflow (`scrollWidth - innerWidth`):** `0px` across all checked viewports (`1440`, `768`, `390`, `360`).
- **500-message transcript windowing:** `80` rendered `<article>` nodes out of `500` persisted messages (`hasLoadEarlier: true`, `1,528` total DOM nodes).
