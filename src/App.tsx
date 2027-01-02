import { Suspense, lazy, useState, useEffect } from 'react';
import { Menu, Plus } from 'lucide-react';
import { Sidebar } from './components/layout/Sidebar';
import { ChatView } from './components/ChatView';
import { useWorkspaceState } from './hooks/useWorkspaceState';
import { useChatController } from './hooks/useChatController';
import { useAppHandlers } from './hooks/useAppHandlers';
import { StatusNoticeBanner } from './components/layout/StatusNoticeBanner';
import { RouterReadinessBanner } from './components/layout/RouterReadinessBanner';
import { DuplicateDirectiveModal } from './components/memory/DuplicateDirectiveModal';
import { useDynamicViewport } from './hooks/useDynamicViewport';
import { loadChatDrafts, pruneChatDrafts, saveChatDrafts } from './utils/chatDraftStorage';

const MemoryAndPromptsView = lazy(() =>
  import('./components/MemoryAndPromptsView').then((module) => ({ default: module.MemoryAndPromptsView }))
);
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((module) => ({ default: module.SettingsView }))
);
const UsageAnalyticsView = lazy(() =>
  import('./components/analytics/UsageAnalyticsView').then((module) => ({ default: module.UsageAnalyticsView }))
);

export default function App() {
  useDynamicViewport();
  const ws = useWorkspaceState();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [chatDrafts, setChatDrafts] = useState<Record<string, string>>(() => loadChatDrafts());

  const chat = useChatController({
    activeSession: ws.activeSession,
    activeMessages: ws.activeMessages,
    setMessagesBySession: ws.setMessagesBySession,
    setSessions: ws.setSessions,
    setActiveSessionId: ws.setActiveSessionId,
    setStatusNotice: ws.setStatusNotice,
    activeModelId: ws.activeModelId,
    defaultTemperature: ws.defaultTemperature,
    topP: ws.topP,
    maxTokens: ws.maxTokens,
    repeatPenalty: ws.repeatPenalty,
    thinkingEnabled: ws.thinkingEnabled,
    reasoningEffort: ws.reasoningEffort,
    thinkingBudget: ws.thinkingBudget,
    modelTtlSeconds: ws.modelTtlSeconds,
    memories: ws.memories
  });

  const handlers = useAppHandlers(ws);

  useEffect(() => {
    saveChatDrafts(chatDrafts);
  }, [chatDrafts]);

  useEffect(() => {
    if (!ws.isHydrated) return;
    setChatDrafts((previous) => {
      const pruned = pruneChatDrafts(previous, ws.sessions.map((session) => session.id));
      const previousIds = Object.keys(previous);
      const prunedIds = Object.keys(pruned);
      if (previousIds.length === prunedIds.length) {
        let unchanged = true;
        for (const sessionId of previousIds) {
          if (!(sessionId in pruned) || previous[sessionId] !== pruned[sessionId]) {
            unchanged = false;
            break;
          }
        }
        if (unchanged) return previous;
      }
      return pruned;
    });
  }, [ws.isHydrated, ws.sessions]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && key === 'b') {
        e.preventDefault();
        ws.setSidebarCollapsed((prev) => !prev);
      } else if (mod && e.key === ',') {
        e.preventDefault();
        ws.setActiveTab('gateway');
      } else if (mod && key === 'k') {
        e.preventDefault();
        ws.setSidebarCollapsed(false);
        setTimeout(() => {
          document.getElementById('sidebar-chat-filter-input')?.focus();
        }, 30);
      } else if (e.altKey && !mod && key === 'n') {
        e.preventDefault();
        ws.handleNewSession();
        ws.setActiveTab('chat');
      } else if (mod && key === '/') {
        e.preventDefault();
        ws.setActiveTab('chat');
        setTimeout(() => {
          document.querySelector<HTMLTextAreaElement>('[aria-label="Prompt input"]')?.focus();
        }, 30);
      } else if (e.key === 'Escape' && chat.isStreaming) {
        e.preventDefault();
        chat.handleStopStreaming();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [ws, chat.isStreaming, chat.handleStopStreaming]);

  if (!ws.isHydrated) {
    return (
      <div role={ws.hydrationError ? 'alert' : 'status'} className="p-6 space-y-3">
        <p>{ws.hydrationError || 'Loading workspace...'}</p>
        {ws.hydrationError && (
          <button type="button" className="px-3 py-1.5 rounded border" onClick={() => window.location.reload()}>
            Reload
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      className="app-viewport-shell flex overflow-hidden bg-stone-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 font-sans antialiased"
    >
      <Sidebar
        activeTab={ws.activeTab}
        onSelectTab={ws.setActiveTab}
        sessions={ws.sessions}
        activeSessionId={ws.activeSession.id}
        onSelectSession={ws.setActiveSessionId}
        onNewSession={ws.handleNewSession}
        onRenameSession={ws.handleRenameSession}
        onDeleteSession={ws.handleDeleteSession}
        messagesBySession={ws.messagesBySession}
        onTogglePin={ws.handleTogglePinSession}
        searchQuery={ws.searchQuery}
        onSearchChange={ws.setSearchQuery}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        collapsed={ws.sidebarCollapsed}
        onToggleCollapse={() => ws.setSidebarCollapsed((c) => !c)}
        activeMemoryCount={ws.memories.filter((m) => m.isActive).length}
        activeModelId={ws.activeSession.modelId || ws.activeModelId}
      />

      <div className="flex flex-col flex-1 h-full min-w-0 overflow-hidden relative">
        <div className="mobile-safe-area-top mobile-app-topbar lg:hidden flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shrink-0">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Open navigation menu"
            className="p-1.5 rounded-md text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
          >
            <Menu className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={() => {
              ws.handleNewSession();
              ws.setActiveTab('chat');
            }}
            aria-label="New Chat"
            className="p-1.5 rounded-md text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>

        {ws.statusNotices.length > 0 && (
          <div className="max-h-[35vh] overflow-y-auto shrink-0">
            {ws.statusNotices.map((notice) => (
              <StatusNoticeBanner key={notice.id} notice={notice} onDismiss={ws.dismissStatusNotice} />
            ))}
          </div>
        )}
        <RouterReadinessBanner />
        {handlers.pendingDuplicate && (
          <DuplicateDirectiveModal pending={handlers.pendingDuplicate} onResolve={handlers.resolvePendingDuplicate} />
        )}

        <main className="flex-1 flex min-h-0 overflow-hidden">
          <Suspense fallback={<div role="status" className="m-auto p-6 text-zinc-500">Loading view...</div>}>
          {ws.activeTab === 'chat' && (
            <ChatView
              inputPrompt={chatDrafts[ws.activeSession.id] || ''}
              onDraftChange={(sessionId, value, expected) => setChatDrafts((previous) => {
                if (expected !== undefined && (previous[sessionId] || '') !== expected) return previous;
                return { ...previous, [sessionId]: value };
              })}
              thinkingEnabled={ws.thinkingEnabled}
              reasoningEffort={ws.reasoningEffort}
              session={ws.activeSession}
              messages={ws.activeMessages}
              providers={ws.providers}
              providersLoaded={ws.providersLoaded}
              activeProviderId="llamacpp"
              activeModelId={ws.activeModelId}
              branding={ws.branding}
              memories={ws.memories}
              isStreaming={chat.isStreaming}
              busyInOtherChat={chat.busyInOtherChat}
              streamingText={chat.streamingText}
              streamingStatus={chat.streamingStatus}
              liveToolResults={chat.liveToolResults}
              liveMemoryProbes={chat.liveMemoryProbes}
              liveMemoryHits={chat.liveMemoryHits}
              liveMemoryProbeSummary={chat.liveMemoryProbeSummary}
              liveMemoryCandidate={chat.liveMemoryCandidate}
              onDismissMemoryCandidate={chat.dismissMemoryCandidate}
              onSendMessage={chat.handleSendMessage}
              onStopStreaming={chat.handleStopStreaming}
              onDeleteMessage={chat.handleDeleteMessage}
              onEditMessage={chat.handleEditMessage}
              onForkSession={chat.handleForkSession}
              onRegenerateLastResponse={chat.handleRegenerateLastResponse}
              onContinueGeneration={chat.handleContinueGeneration}
              onSaveMemoryCandidate={handlers.handleAddMemory}
              onUpdateSession={ws.handleUpdateSession}
              onClearSessionMessages={chat.handleClearSessionMessages}
              maxContextTokens={ws.maxContextTokens}
              onOpenAnalyticsTab={() => ws.setActiveTab('analytics')}
              onOpenSettingsTab={() => ws.setActiveTab('gateway')}
              onVerifyWithWeb={chat.handleVerifyWithWeb}
              ttsModelId={ws.ttsModelId}
              ttsVoice={ws.ttsVoice}
              ttsSpeed={ws.ttsSpeed}
            />
          )}

          {ws.activeTab === 'memory' && (
            <MemoryAndPromptsView
              memories={ws.memories}
              onAddMemory={handlers.handleAddMemory}
              onUpdateMemory={handlers.handleUpdateMemory}
              onToggleMemory={handlers.handleToggleMemory}
              onDeleteMemory={handlers.handleDeleteMemory}
              onImportMemories={handlers.handleImportMemories}
            />
          )}

          {ws.activeTab === 'analytics' && (
            <UsageAnalyticsView
              sessions={ws.sessions}
              activeSessionId={ws.activeSession.id}
              messagesBySession={ws.messagesBySession}
              activeModelId={ws.activeSession.modelId || ws.activeModelId}
              activeMemoryCount={ws.memories.filter((m) => m.isActive).length}
            />
          )}

          {ws.activeTab === 'gateway' && (
            <SettingsView
              providers={ws.providers}
              activeModelId={ws.activeModelId}
              activeChatModelId={ws.activeModelId || ws.activeSession.modelId}
              defaultTemperature={ws.defaultTemperature}
              onApplyGlobalWorkflowSettings={ws.handleApplyGlobalWorkflowSettings}
              modelTtlSeconds={ws.modelTtlSeconds}
              onUpdateModelTtl={ws.setModelTtlSeconds}
              memoryEmbeddingConfig={ws.memoryEmbeddingConfig}
              onSelectGlobalProviderAndModel={ws.handleSelectGlobalProviderAndModel}
              onSelectActiveChatModel={(modelId) => {
                ws.setSessions((prev) => prev.map((s) => ({ ...s, modelId: '' })));
                ws.setActiveModelId(modelId);
              }}
              onUpdateMemoryEmbeddingConfig={(updates) =>
                ws.setMemoryEmbeddingConfig((prev) => ({ ...prev, ...updates }))
              }
              onRefreshProviders={ws.refreshProviders}
              onExportWorkspaceJson={handlers.handleExportWorkspaceJson}
              onImportWorkspaceJson={handlers.handleImportWorkspaceJson}
              ttsModelId={ws.ttsModelId}
              ttsVoice={ws.ttsVoice}
              ttsSpeed={ws.ttsSpeed}
              onUpdateTtsSettings={(updates) => {
                if (typeof updates.ttsModelId === 'string') ws.setTtsModelId(updates.ttsModelId);
                if (typeof updates.ttsVoice === 'string') ws.setTtsVoice(updates.ttsVoice);
                if (typeof updates.ttsSpeed === 'number') ws.setTtsSpeed(updates.ttsSpeed);
              }}
            />
          )}
          </Suspense>
        </main>
      </div>
    </div>
  );
}
