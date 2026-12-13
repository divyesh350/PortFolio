# JARVIS Obsidian plugin (v15)

Community-style Obsidian plugin distributed as a ZIP from the tenant API (`GET /api/jarvis/obsidian-plugin/download`). It is **not** imported by the Next.js app — keep all plugin code in this folder.

## Contents

| File            | Role                                                        |
| --------------- | ----------------------------------------------------------- |
| `manifest.json` | Obsidian plugin manifest (`id`, `version`, min app version) |
| `main.js`       | Plugin entry (vault commands, JARVIS bridge hooks)          |
| `styles.css`    | Optional chrome aligned with admin monochrome tokens        |

## Install (operator)

1. On **`APP_HOST`**, create a scoped `JarvisApiToken` (`jvp_…`) with plugin entitlements (see [jarvis-v15-flagship-os-prd.md](../../docs/jarvis-v15-flagship-os-prd.md)).
2. Download the ZIP via authenticated `GET /api/jarvis/obsidian-plugin/download`.
3. Unzip into your vault `.obsidian/plugins/jarvis/` or install via Obsidian “Load unpacked plugin”.

Owner Obsidian (`divyesh.mezudion.com` `/obsidian/*`) uses the container UI; this plugin targets **tenant** vault editing on `jarvis.mezudion.com`.

## Specs

- [docs/jarvis-v15-flagship-os-prd.md](../../docs/jarvis-v15-flagship-os-prd.md) — M4 power-user doors
- [docs/DOCUMENTATION-INDEX.md](../../docs/DOCUMENTATION-INDEX.md)
