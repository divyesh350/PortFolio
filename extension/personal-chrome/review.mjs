// Serialized by chrome.scripting. Never return page text or existing input values.
export function reviewJob(expected, profile, approved) {
  if (
    location.origin !== "https://www.naukri.com" ||
    !/^\/job-listings-[a-z0-9-]+\/?$/i.test(location.pathname) ||
    location.href !== expected
  )
    return { error: "Select a Naukri job listing and reopen the popup." };
  const visible = (el) =>
    el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    el.getBoundingClientRect().width > 2 &&
    el.getBoundingClientRect().height > 2;
  if (
    /access denied|verify (?:that )?you are human|unusual traffic|are you a robot|enter (?:the )?otp/i.test(
      document.title + " " + document.body.innerText,
    ) ||
    [
      ...document.querySelectorAll(
        'input[type=password],input[autocomplete="one-time-code"],iframe[src*="captcha"]',
      ),
    ].some(visible)
  )
    return {
      error:
        "Complete verification yourself or resolve site access before continuing.",
    };
  const labels = new Map([
    ["full name", "fullName"],
    ["email", "email"],
    ["email address", "email"],
    ["email id", "email"],
    ["mobile number", "phone"],
    ["phone number", "phone"],
    ["current city", "city"],
    ["current job title", "currentTitle"],
    ["linkedin url", "linkedinUrl"],
    ["github url", "githubUrl"],
    ["portfolio url", "portfolioUrl"],
  ]);
  const fields = [];
  const candidates = [];
  for (const input of document.querySelectorAll("input")) {
    if (
      !["text", "tel", "email", "url"].includes(input.type) ||
      input.value ||
      input.readOnly ||
      input.matches(":disabled") ||
      input.closest("[inert],[aria-hidden=true],[hidden]") ||
      !visible(input)
    )
      continue;
    const label = (
      input.labels?.[0]?.innerText ||
      input.getAttribute("aria-label") ||
      input.placeholder ||
      ""
    )
      .trim()
      .toLowerCase()
      .replace(/[\s*:]+$/, "");
    const key = labels.get(label);
    if (
      !key ||
      !profile[key] ||
      (input.maxLength >= 0 && profile[key].length > input.maxLength)
    )
      continue;
    candidates.push({ key, label, input });
  }
  let count = 0;
  for (const { key, label, input } of candidates) {
    if (candidates.filter((c) => c.key === key).length !== 1) continue;
    fields.push({ key, label });
    if (
      !approved?.some((f) => f.key === key && f.label === label) ||
      input.value ||
      location.href !== expected ||
      !input.isConnected ||
      !visible(input)
    )
      continue;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    ).set.call(input, profile[key]);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    count++;
  }
  const content = (
    document.querySelector("main") || document.body
  ).innerText.toLowerCase();
  const matches = (profile.skills || [])
    .filter(
      (s) =>
        typeof s === "string" &&
        s.trim().length > 1 &&
        content.includes(s.trim().toLowerCase()),
    )
    .slice(0, 12);
  return { fields, count, matches };
}
