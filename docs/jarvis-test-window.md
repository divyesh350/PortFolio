# Test login on the main JARVIS domain

Run from the production checkout. Before deploying the updated main API and web services once, create the directory with `mkdir -p data/test-window && chmod 700 data/test-window`. The API mounts only that directory read-only. Keep it readable by the API process. No staging services are required.

Open a window with a fresh password. Run this on the server and keep the generated password private.

```bash
(umask 077; set -C; printf 'JARVIS_TEST_EMAIL=tester@example.test\nJARVIS_TEST_PASSWORD=%s\n' "$(openssl rand -hex 24)" > data/test-window/.env.staging)
```

Use unquoted values, a unique password of 16–512 characters and file mode 600. Open /login on the JARVIS HTTPS domain in a private window and select **Sign in as a tester**. Redis is required. Each session lasts at most one hour. Testers in the same window share an isolated candidate profile. Use synthetic data only. Owner integrations, uploads, chat, voice and job actions are unavailable to testers.

Close the window with `rm data/test-window/.env.staging`. No restart is needed. The next protected request checks the file again. In-flight requests may finish and an open page checks every 15 seconds. Deletion does not erase saved test data. Recreating the file starts a new identity and invalidates previous sessions.
