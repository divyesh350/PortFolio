import { binding, call, destination } from "./bridge.mjs";

async function forget() {
  await chrome.alarms.clear("desktop");
  await chrome.storage.session.remove("binding");
  await chrome.action.setBadgeText({ text: "" });
}
async function poll() {
  const pair = await binding();
  if (!pair) return forget();
  const { task } = await call(pair, "poll");
  if (!task || (await binding())?.device !== pair.device) return;
  let status = "failed";
  try {
    const url = destination(task);
    await call(pair, "check");
    if ((await binding())?.device !== pair.device) return;
    await chrome.tabs.create({ url, active: false });
    status = "opened";
  } finally {
    await call(pair, status);
  }
}
async function connect(tab) {
  const { device } = await call({ tab }, "pair");
  if (!/^[a-f0-9]{64}$/.test(device)) throw Error("Pairing failed");
  await chrome.storage.session.set({ binding: { tab, device } });
  await chrome.alarms.create("desktop", { periodInMinutes: 0.5 });
  await chrome.action.setBadgeText({ text: "ON" });
}
async function disconnect() {
  const pair = await binding();
  await forget();
  if (pair) await call(pair, "disconnect");
}
chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (sender.url !== chrome.runtime.getURL("popup.html")) return;
  const action =
    msg.type === "connect"
      ? connect(msg.tab)
      : msg.type === "disconnect"
        ? disconnect()
        : poll();
  action.then(
    () => respond({ ok: true }),
    (e) => respond({ error: e.message }),
  );
  return true;
});
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== "desktop") return;
  try {
    await poll();
    if (await binding()) await chrome.action.setBadgeText({ text: "ON" });
  } catch {
    await chrome.action.setBadgeText({ text: "!" });
  }
});
chrome.tabs.onRemoved.addListener(async (id) => {
  if ((await binding())?.tab === id) await forget();
});
