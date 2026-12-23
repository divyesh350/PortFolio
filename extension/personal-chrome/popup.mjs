import { binding, call, home, board } from "./bridge.mjs";
import { reviewJob } from "./review.mjs";

const el = (id) => document.getElementById(id);
const show = (id) => {
  el(id).hidden = false;
};
const notice = (message) => {
  el("notice").textContent = message;
};
function button(id, run) {
  el(id).onclick = async () => {
    el(id).disabled = true;
    notice("Working…");
    try {
      await run();
    } catch (e) {
      notice(e.message);
    } finally {
      if (id !== "fill") el(id).disabled = false;
    }
  };
}
async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const pair = await binding();
  const selected = new URL(tab.url || "about:blank");
  const isJarvis =
    selected.origin === home &&
    ["/browser", "/browser/"].includes(selected.pathname);
  const isJob =
    selected.origin === board &&
    /^\/job-listings-[a-z0-9-]+\/?$/i.test(selected.pathname);
  const send = async (type) => {
    const result = await chrome.runtime.sendMessage({
      type,
      tab: tab.id,
      code: el("code").value.trim().toUpperCase(),
    });
    if (!result?.ok) throw Error(result?.error || "Reconnect to JARVIS.");
  };
  button("open", () => chrome.tabs.create({ url: home + "/browser" }));
  button("connect", async () => {
    if (!/^[A-F0-9]{10}$/.test(el("code").value.trim().toUpperCase()))
      throw Error("Enter the code shown in Browser Copilot.");
    await send("connect");
    location.reload();
  });
  button("poll", async () => {
    await send("poll");
    notice("Checked for requests. New searches open in background tabs.");
  });
  button("stop", async () => {
    try {
      await send("disconnect");
    } finally {
      location.reload();
    }
  });
  el("state").textContent = "Offline";
  el("hint").textContent =
    "Sign in on the JARVIS Browser tab, then click this extension there.";
  if (pair) show("stop");
  if (isJarvis) {
    show("connect");
    show("pairing");
  } else if (!pair) show("open");
  if (!pair) return;
  try {
    await call(pair, "check");
  } catch (e) {
    if (!isJarvis) show("open");
    throw e;
  }
  el("state").textContent = "Connected";
  if (isJarvis)
    el("pairing").hidden = el("connect").hidden = pair.tab === tab.id;
  if (!isJob) {
    el("hint").textContent =
      "Keep the connected JARVIS tab open. Select a Naukri job listing and click the extension to review it.";
    show("commands");
    return;
  }
  show("listing");
  el("hint").textContent =
    "Compare this listing locally. Only save the job link if you want a draft in JARVIS.";
  const inspect = async (profile, approved = null) => {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: reviewJob,
      args: [tab.url, profile, approved],
    });
    if (!result || result.error)
      throw Error(result?.error || "Could not read this listing.");
    return result;
  };
  button("draft", async () => {
    await inspect({});
    const result = await call(
      pair,
      "draft",
      selected.origin + selected.pathname,
    );
    notice(result.message);
  });
  button("review", async () => {
    el("details").hidden = true;
    const profile = await call(pair, "profile");
    const { matches, fields } = await inspect(profile);
    show("details");
    el("skills").textContent =
      matches.join(" · ") || "No matching skill names found.";
    const box = el("fields");
    box.replaceChildren();
    const approved = new Set();
    el("fill").disabled = true;
    for (const field of fields) {
      const label = document.createElement("label");
      const check = document.createElement("input");
      check.type = "checkbox";
      check.onchange = () => {
        if (check.checked) approved.add(field);
        else approved.delete(field);
        el("fill").disabled = !approved.size;
      };
      label.append(check, field.label + " · " + profile[field.key]);
      box.append(label);
    }
    if (!fields.length)
      box.textContent = "No supported blank fields on this page.";
    button("fill", async () => {
      await call(pair, "check");
      const { count } = await inspect(profile, [...approved]);
      box.replaceChildren();
      notice(
        "Filled " +
          count +
          " of " +
          approved.size +
          " selected fields. Verify them on the page.",
      );
    });
    notice("");
  });
}
init().catch((e) => notice(e.message));
