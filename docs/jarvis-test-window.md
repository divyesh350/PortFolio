# Test login on the main JARVIS domain

Run from the production checkout. Before deploying the updated main API, worker and web services once, create the directory with `mkdir -p data/test-window && chmod 700 data/test-window`. The API mounts only that directory read-only. Keep it readable by the API process. No staging services are required.

Open a window with a fresh password. Run this on the server and keep the generated password private.

```bash
(umask 077; set -C; printf 'JARVIS_TEST_EMAIL=tester@example.test\nJARVIS_TEST_PASSWORD=%s\n' "$(openssl rand -hex 24)" > data/test-window/.env.staging)
```

Use unquoted values, a unique password of 16–512 characters and file mode 600. Open /login on the JARVIS HTTPS domain in a private window and select **Sign in as a tester**. Redis is required. Each session lasts at most one hour. Testers in the same window share an isolated candidate profile. Use synthetic data only. Owner integrations and production actions stay disabled.

Close the window with `rm data/test-window/.env.staging`. No restart is needed. The next protected request checks the file again. In-flight requests may finish and an open page checks every 15 seconds. Deletion does not erase saved test data. Recreating the file starts a new identity and invalidates previous sessions.

## Workspace checks

- Open Today, add a task and habit, complete them, refresh and reopen them. Calendar entries are demo records without reminders.
- Add a synthetic memory, then start a chat and a research run. Paste source material for research and plain text for resume review. The API runs up to three concurrent in-process jobs per window, with a shared 30 requests per clock hour. Jobs can be interrupted by a restart. The API resolves allowlisted credentials from the main admin vault and falls back to the main server environment. The model receives no owner history or tools. Tester inference uses only catalog entries marked free on Groq, NVIDIA and OpenRouter, excluding Google models and the automatic OpenRouter router. Provider billing and quota depend on the server account. Use free-plan keys.
- Chat dictation and playback use the browser speech APIs. A browser speech service may process audio. This does not benchmark server voice providers.
- Add a candidate profile, then autofill a demo job draft. Gmail, Telegram and job approvals only change local demo state. These drafts do not trigger external actions. Google accounts, Gemini and Google Workspace are excluded.
- The latest demo notes and recent conversations can be included in AI prompts. Use fictional data. Reset replaces workspace items, leaving the separate candidate profile intact. Redis records expire after 24 hours of inactivity. Closing the file cuts off access but cannot recall requests already sent.

## Live provider checks

Keep only JARVIS_TEST_EMAIL and JARVIS_TEST_PASSWORD in the tester file. Rotate any password that was shared in chat before deployment. No API key belongs in the tester file. The server reads credentials using the same resolver as the main app. Never share the main environment file.

Open Provider checks and run a single check or the configured set. Each check is limited to three starts per clock hour across testers. Calls use real quota and can incur costs under the provider account's plan. Stopping the sequence cannot recall an in-flight call. An unavailable check indicates a missing dependency. Ready means a credential was found or the local worker check can be attempted. Only a completed check verifies a response.

| Service                                | Operation                                                                                                                                     |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Groq, OpenRouter, NVIDIA               | Short inference through the free-tier router                                                                                                  |
| Mistral, OpenAI, Anthropic, DeepSeek   | Authenticated model list only, no paid inference                                                                                              |
| Cartesia, ElevenLabs, Fish Audio, Murf | Generate a fixed phrase and play the sample in the browser. Time measures full response, not first playback                                   |
| Groq Whisper                           | Transcribe the first configured speech provider's synthetic sample and check the words                                                        |
| Firecrawl, Tavily                      | Search for Python documentation. Web search also accepts a synthetic query and tries Firecrawl then Tavily before asking a model to summarize |
| Telegram                               | Verify bot identity without sending or reading messages                                                                                       |
| Browserless                            | Render fixed HTML                                                                                                                             |
| Anchor                                 | Verify session API access without returning session data or launching a session                                                               |
| Local Chromium                         | Existing worker fills and submits an offline form in a fresh browser                                                                          |

The tester workspace does not exercise every production workflow. PDF ingestion, microphone streaming to the backend, personal browser sessions, real applications, outbound delivery, owner dashboard records and long-term owner memory stay outside the test window.
