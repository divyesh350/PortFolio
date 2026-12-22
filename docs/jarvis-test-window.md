# Test login on the main JARVIS domain

Run from the production checkout. Before deploying the updated main API and web services once, create the directory with `mkdir -p data/test-window && chmod 700 data/test-window`. The API mounts only that directory read-only. Keep it readable by the API process. No staging services are required.

Open a window with a fresh password. Run this on the server and keep the generated password private.

```bash
(umask 077; set -C; printf 'JARVIS_TEST_EMAIL=tester@example.test\nJARVIS_TEST_PASSWORD=%s\n' "$(openssl rand -hex 24)" > data/test-window/.env.staging)
```

Use unquoted values, a unique password of 16–512 characters and file mode 600. Open /login on the JARVIS HTTPS domain in a private window and select **Sign in as a tester**. Redis is required. Each session lasts at most one hour. Testers in the same window share an isolated candidate profile. Use synthetic data only. Owner integrations and production actions stay disabled.

Close the window with `rm data/test-window/.env.staging`. No restart is needed. The next protected request checks the file again. In-flight requests may finish and an open page checks every 15 seconds. Deletion does not erase saved test data. Recreating the file starts a new identity and invalidates previous sessions.

## Workspace checks

- Open Today, add a task and habit, complete them, refresh and reopen them. Calendar entries are demo records without reminders.
- Add a synthetic memory, then start a chat and a research run. Paste source material for research and plain text for resume review. The API runs up to three concurrent in-process jobs per window, with a shared 30 requests per clock hour. Jobs can be interrupted by a restart. The router sees environment keys only, with no owner vault, history, tools or shared routing state. Only catalog entries marked free are eligible. Provider billing and quota depend on the server account. Use free-plan keys.
- Chat dictation and playback use the browser speech APIs. A browser speech service may process audio. This does not benchmark server voice providers.
- Add a candidate profile, then autofill a demo job draft. Gmail, Telegram and job approvals only change local demo state. No external browser, web search, email delivery, file upload or Google access is exercised.
- The latest demo notes and recent conversations can be included in AI prompts. Use fictional data. Reset replaces workspace items, leaving the separate candidate profile intact. Redis records expire after 24 hours of inactivity. Closing the file cuts off access but cannot recall requests already sent.
