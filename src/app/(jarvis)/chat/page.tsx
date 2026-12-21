"use client";
import {
  JarvisPageHeader,
  JarvisStatusBanner,
} from "@/components/jarvis/jarvis-hud-nav";
import { SaveToObsidianDialog } from "@/components/jarvis/shared/save-to-obsidian-dialog";
import { VoiceStagePanel } from "@/components/jarvis/voice/voice-stage";

import ComposerPanel from "@/components/jarvis/chat/composer-panel";
import ConversationsPanel from "@/components/jarvis/chat/conversations-panel";
import ToolbarPanel from "@/components/jarvis/chat/toolbar-panel";
import TranscriptPanel from "@/components/jarvis/chat/transcript-panel";
import { useChatWorkspace } from "@/components/jarvis/chat/use-chat-workspace";
export default function JarvisChatPage() {
  const workspace = useChatWorkspace();
  const {
    assistantName,
    notice,
    setNotice,
    voiceDrawerOpen,
    voice,
    activeRuns,
    liveEvents,
    saveDialogTarget,
    setSaveDialogTarget,
    setMessages,
  } = workspace;
  return (
    <div className="relative flex min-h-screen flex-col bg-cd-bg text-cd-text">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 opacity-20"
        style={{
          backgroundImage:
            "radial-gradient(rgba(233,233,231,0.16) 1px, transparent 1px)",
          backgroundSize: "24px 24px",
        }}
      />
      <JarvisPageHeader title={assistantName} />

      <div className="relative z-10 mx-auto flex w-full max-w-7xl flex-1 gap-4 px-3 py-4 sm:px-6">
        {/* Multi-Session Sidebar */}
        <ConversationsPanel {...workspace} />

        {/* Main Chat Pane */}
        <main className="flex min-w-0 flex-1 flex-col">
          <ToolbarPanel {...workspace} />

          <JarvisStatusBanner
            notice={notice}
            onDismiss={() => setNotice(null)}
          />

          {voiceDrawerOpen || voice.voiceState !== "idle" ? (
            <div className="mb-4">
              <VoiceStagePanel
                voiceState={voice.voiceState}
                bars={voice.bars}
                interimTranscript={voice.interimTranscript}
                lastTranscript={voice.lastTranscript}
                error={voice.error}
                speakEnabled={voice.speakEnabled}
                liveMode={voice.liveMode}
                pausePhase={voice.pausePhase}
                voiceEngineLabel={voice.voiceEngineLabel}
                liveActionLabel={
                  activeRuns.length > 0 && liveEvents.length > 0
                    ? (() => {
                        const latest = liveEvents[liveEvents.length - 1];
                        return latest?.toolName
                          ? `Executing ${latest.toolName} · ${latest.summary}`
                          : latest?.summary || null;
                      })()
                    : null
                }
                autoSendCapMs={voice.autoSendCapMs}
                captionStatus={voice.captionStatus}
                usingServerTranscription={voice.usingServerTranscription}
                lastEndpointReason={voice.lastEndpointReason}
                onToggleSpeak={() => voice.setSpeakEnabled((s) => !s)}
                onToggleLiveMode={() => voice.setLiveMode((m) => !m)}
                onToggleListening={voice.toggleListening}
                onSendNow={voice.stopListeningAndSend}
                onStopPlayback={voice.stopPlayback}
                onStopAll={voice.stopAll}
                canRetryAudio={voice.canRetryAudio}
                onRetryAudio={voice.retryLastAudio}
                onEditTranscript={voice.editAndResendTranscript}
              />
            </div>
          ) : null}

          <TranscriptPanel {...workspace} />

          <ComposerPanel {...workspace} />
        </main>
      </div>

      <SaveToObsidianDialog
        open={Boolean(saveDialogTarget)}
        content={saveDialogTarget?.content ?? ""}
        promptHint={saveDialogTarget?.promptHint}
        onClose={() => setSaveDialogTarget(null)}
        onSaved={(saved) => {
          if (!saveDialogTarget) return;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === saveDialogTarget.messageId
                ? {
                    ...m,
                    metadata: {
                      ...m.metadata,
                      notesSaved: [
                        ...(m.metadata?.notesSaved ?? []),
                        {
                          relativePath: saved.relativePath,
                          projectLink: saved.projectTitle
                            ? { projectTitle: saved.projectTitle }
                            : null,
                        },
                      ],
                    },
                  }
                : m,
            ),
          );
        }}
      />
    </div>
  );
}
