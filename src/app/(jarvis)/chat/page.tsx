"use client";

import { SpatialImmersiveWorkspace } from "@/components/jarvis/spatial/spatial-shell";

import {
  JarvisPageHeader,
  JarvisStatusBanner,
} from "@/components/jarvis/jarvis-hud-nav";
import { SaveToObsidianDialog } from "@/components/jarvis/shared/save-to-obsidian-dialog";
import { VoiceStagePanel } from "@/components/jarvis/voice/voice-stage";
import { useChatUiStore } from "@/components/jarvis/chat/chat-ui-store";
import ComposerPanel from "@/components/jarvis/chat/composer-panel";
import ContextDrawerPanel from "@/components/jarvis/chat/context-drawer-panel";
import ConversationsPanel from "@/components/jarvis/chat/conversations-panel";
import { PrivateImportDialog } from "@/components/jarvis/chat/import-dialog";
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
    activeSessionId,
    loadMessages,
    refreshFacts,
  } = workspace;
  const importDialogOpen = useChatUiStore((s) => s.importDialogOpen);
  const importSeedText = useChatUiStore((s) => s.importSeedText);
  const closeImportDialog = useChatUiStore((s) => s.closeImportDialog);

  return (
    <SpatialImmersiveWorkspace title="Chat">
      <div className="jv-chat-stage relative flex h-dvh flex-col overflow-hidden bg-cd-bg text-cd-text">
        <JarvisPageHeader title={assistantName} />

        <div className="relative z-10 mx-auto flex min-h-0 w-full max-w-[1600px] flex-1 gap-4 p-3 sm:px-5">
          {/* Quiet Collapsible Conversation Rail */}
          <ConversationsPanel {...workspace} />

          {/* Centered Conversation Column */}
          <section
            aria-label="Conversation"
            className="flex min-h-0 min-w-0 flex-1 flex-col"
          >
            <ToolbarPanel {...workspace} />

            <JarvisStatusBanner
              notice={notice}
              onDismiss={() => setNotice(null)}
            />

            {voiceDrawerOpen || voice.voiceState !== "idle" ? (
              <div className="mx-auto mb-3 w-full max-w-[72ch]">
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
          </section>

          {/* Optional Contextual Drawer (Memory / Agents / Approvals / Sources) */}
          <ContextDrawerPanel {...workspace} />
        </div>

        <PrivateImportDialog
          open={importDialogOpen}
          seedText={importSeedText}
          sessionId={activeSessionId}
          onClose={closeImportDialog}
          onImported={(summary) => {
            setNotice({
              tone: summary.failedCount > 0 ? "bad" : "ok",
              text: `Imported privately: ${summary.savedCount} saved, ${summary.needsReviewCount} to review, ${summary.failedCount} failed.`,
            });
            void refreshFacts();
            if (activeSessionId) void loadMessages(activeSessionId);
          }}
        />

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
    </SpatialImmersiveWorkspace>
  );
}
