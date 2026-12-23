import { binding, call, destination } from "./bridge.mjs";

let socket;
let heartbeat;
let reconnect;
let delay = 1000;
function stopSocket() {
  clearTimeout(reconnect);
  clearInterval(heartbeat);
  const previous = socket;
  socket = undefined;
  previous?.close();
}
function listen(pair) {
  if (typeof WebSocket === "undefined" || !chrome.runtime.id || socket) return;
  const current = new WebSocket("wss://jarvis.mezudion.com/ws/browser-agent");
  socket = current;
  current.onopen = () => {
    if (socket !== current) return;
    current.send(JSON.stringify({ type: "hello", token: pair.device }));
    heartbeat = setInterval(() => {
      if (current.readyState === WebSocket.OPEN)
        current.send(JSON.stringify({ type: "ping" }));
    }, 10000);
  };
  current.onmessage = async (event) => {
    if (socket !== current) return;
    const frame = JSON.parse(event.data);
    delay = 1000;
    if (frame.type === "pending")
      await poll().catch(() => chrome.action.setBadgeText({ text: "!" }));
  };
  current.onclose = async (event) => {
    if (socket !== current) return;
    clearInterval(heartbeat);
    socket = undefined;
    if ((await binding())?.device !== pair.device) return;
    if (event.code === 1008) return forget();
    reconnect = setTimeout(async () => {
      const latest = await binding();
      if (latest?.device === pair.device) listen(latest);
    }, delay);
    delay = Math.min(delay * 2, 30000);
  };
}

async function forget() {
  stopSocket();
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
async function connect(tab, code) {
  const { device } = await call({ tab, code }, "pair");
  if (!/^[a-f0-9]{64}$/.test(device)) throw Error("Pairing failed");
  await chrome.storage.session.set({ binding: { tab, device } });
  stopSocket();
  listen({ device, tab });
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
      ? connect(msg.tab, msg.code)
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
    const pair = await binding();
    if (pair) listen(pair);
    if (socket?.readyState !== 1) await poll();
    if (await binding()) await chrome.action.setBadgeText({ text: "ON" });
  } catch {
    await chrome.action.setBadgeText({ text: "!" });
  }
});
chrome.tabs.onRemoved.addListener(async (id) => {
  if ((await binding())?.tab === id) await forget();
});
