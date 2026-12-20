# Personal Chrome for JARVIS

Open a Naukri search from Browser Copilot on your phone, then review a listing on your Mac. Your Chrome profile handles the Naukri login. JARVIS cannot see or control your whole Chrome window.

## Connect the Mac

1. Deploy the FastAPI changes with the existing Redis service. No migration or new environment variable is required. The extension targets https://jarvis.mezudion.com/browser.
2. In Chrome 120 or newer, open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked** and select `extension/personal-chrome` or the extracted release folder containing `manifest.json`. Pin JARVIS Personal Chrome.
3. Sign in to JARVIS, open **Browser** and click the extension on that tab. Choose **Connect this Mac**. Leave that tab open and keep the Mac awake. Use the same JARVIS account on the phone.
4. Sign in to Naukri normally in that Chrome profile. Complete any verification in person. If access is denied, stop and resolve it with Naukri.

## Send a request

Enter a command in **Browser → Live Dock → Browser Copilot**. These commands run in Browser Copilot only.

- **Open Naukri on my Mac**
- **Search Naukri for Node.js jobs in Bangalore on my Mac**
- **Personal Chrome status**
- **Disconnect Personal Chrome**

Chrome checks for work roughly every 30 seconds. The extension also offers **Check for requests**. Look for a new background tab on your Mac. An opened tab confirms Chrome created the tab, not that Naukri accepted the request. Search links use a role and city slug. If Naukri changes its URLs or filters, use the site's search controls.

## Review a listing

Open an individual www.naukri.com/job-listings-… page, click the extension and choose **Review with my job profile**. The popup compares skill names with visible page text locally. It previews supported blank fields with exact labels. Select the values you want to share, then choose **Fill selected fields**. The site can read them immediately. Review the form and submit manually. Custom controls, iframes, uploads and screening questions require manual input.

**Save job URL to Jobs & Tracker** sends the listing URL without query parameters or fragment to the existing draft endpoint. Complete your candidate profile and resume if prompted. Verify the generated role, company and note. Drafting does not record a submission. Update your status in Jobs & Tracker after applying.

## Access and recovery

- The extension requests temporary access when you click it. No all-sites permission, cookie export, remote debugging port or background page scraping. The connected JARVIS tab makes same-origin authenticated requests. No credentials need to be copied into the extension.
- One pairing per account lasts up to eight hours. Pairing again replaces it. One pending request expires after two minutes and is collected at most once. Offline detection can lag by 100 seconds. A network interruption can lose a collected request. Check your tabs before retrying.
- **Disconnect** revokes pairing. Closing the connected tab or restarting Chrome clears local access. If the badge shows **!**, check the signed-in tab, Redis and deployment, then reconnect. Disconnecting leaves existing tabs and drafts in place.
- No unattended applications, CAPTCHA handling, arbitrary navigation, live stream, or third-party control of the Mac. Use only where permitted.

## Checks

Run `node --test tests/personal-chrome.test.mjs` and `bash scripts/verify-backend.sh --check`. For a manual smoke test, pair, send a search from a second device, verify the new tab, preview an empty field, then disconnect and check that a new request reports offline.
