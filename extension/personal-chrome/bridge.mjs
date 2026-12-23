export const home = "https://jarvis.mezudion.com";
export const board = "https://www.naukri.com";

export function destination(task) {
  if (task?.kind === "home") return board + "/";
  if (task?.kind !== "search") throw Error("Unsupported request");
  const slug = (part) => {
    if (typeof part !== "string" || !/^[a-z0-9][a-z0-9 .-]{0,55}$/.test(part))
      throw Error("Invalid search");
    return part.replace(/\./g, "").replace(/[ -]+/g, "-").replace(/-$/, "");
  };
  return board + "/" + slug(task.role) + "-jobs-in-" + slug(task.city);
}

export async function binding() {
  return (await chrome.storage.session.get("binding")).binding;
}

// Isolated world, main frame only. Never grant a remote caller a script or URL primitive.
export async function call(pair, action, jobUrl) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId: pair.tab },
    args: [home, pair.device || "", action, jobUrl || "", pair.code || ""],
    func: async (origin, device, op, url, code) => {
      if (
        location.origin !== origin ||
        !/^\/browser\/?$/.test(location.pathname)
      )
        return { error: "Keep the connected JARVIS Browser tab open." };
      const request = async (path, body) => {
        const response = await fetch(origin + "/api/browser/" + path, {
          method: body ? "POST" : "GET",
          mode: "same-origin",
          credentials: "same-origin",
          redirect: "error",
          cache: "no-store",
          headers: {
            "Content-Type": "application/json",
            "X-Jarvis-Desktop": "1",
          },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) throw Error(String(response.status));
        return response.json();
      };
      try {
        if (op === "profile" || op === "draft") {
          await request("personal-chrome", { action: "check", device });
          if (op === "draft") {
            const draft = await request("jobs/draft-url", { jobUrl: url });
            return {
              message: draft.ok
                ? "Draft saved. Review it in Jobs & Tracker."
                : draft.reply || "Check your candidate profile.",
            };
          }
          const {
            fullName,
            email,
            phone,
            location: city,
            linkedinUrl,
            githubUrl,
            portfolioUrl,
            currentTitle,
            skills,
          } = await request("candidate-profile");
          return {
            fullName,
            email,
            phone,
            city,
            linkedinUrl,
            githubUrl,
            portfolioUrl,
            currentTitle,
            skills,
          };
        }
        return await request("personal-chrome", { action: op, device, code });
      } catch (err) {
        return {
          error: ["401", "403"].includes(err.message)
            ? "Sign in and reconnect on your JARVIS Browser tab."
            : "JARVIS unavailable. Check your deployment and connection.",
        };
      }
    },
  });
  if (!result || result.error)
    throw Error(result?.error || "Reconnect on the JARVIS Browser tab.");
  return result;
}
