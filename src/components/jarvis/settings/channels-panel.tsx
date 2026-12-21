import type { SettingsWorkspace } from "./use-settings-workspace";
export default function ChannelsPanel({
  channelBusy,
  checkConnection,
  connectionResult,
}: SettingsWorkspace) {
  return (
    <>
      <section className="space-y-3 rounded-xl border border-cd-line bg-cd-surface/85 p-5">
        <h2 className="text-sm font-medium">
          Google and Telegram connection checks
        </h2>
        <p className="text-xs text-cd-muted">
          Save Telegram credentials in the vault, then send /start to your bot.
          Use your private chat ID. For incoming /status and /tasks commands,
          add a webhook secret and connect the bot.
        </p>
        <div className="flex flex-wrap gap-2">
          {(["workspace", "status", "send", "unlink", "connect"] as const).map(
            (action) => (
              <button
                key={action}
                type="button"
                className="rounded-lg border border-cd-line px-3 py-2 text-xs disabled:opacity-50"
                disabled={channelBusy}
                onClick={() => void checkConnection(action)}
              >
                {
                  {
                    workspace: "Check Workspace",
                    status: "Check Telegram",
                    send: "Verify chat",
                    unlink: "Unlink",
                    connect: "Connect webhook",
                  }[action]
                }
              </button>
            ),
          )}
        </div>
        <p role="status" className="text-sm">
          {channelBusy ? "Checking…" : connectionResult}
        </p>
      </section>
    </>
  );
}
