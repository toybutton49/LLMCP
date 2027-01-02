import React, { useEffect, useState } from 'react';
import { VISION_DEFAULTS } from '../../data/runtimeDefaults';
import type { ChatImageAttachment } from '../../utils/chatImages';
import type { MemoryFactInput } from '../../utils/workspaceTypes';
import type { WorkspaceMessage } from '../../data/seedData';
import { ChatComposer } from './ChatComposer';
import { submitChatDraft, type DraftSender } from './submitChatDraft';

interface ChatTurnComposerProps {
  sessionId: string;
  messages: WorkspaceMessage[];
  inputPrompt: string;
  onChangePrompt: (value: string) => void;
  onDraftChange: (sessionId: string, value: string, expected?: string) => void;
  onSendMessage: DraftSender;
  onSaveMemoryCandidate: (candidate: Omit<MemoryFactInput, 'id'>) => void;
  onStopStreaming: () => void;
  isStreaming: boolean;
  busyInOtherChat: boolean;
  isPreparing: boolean;
  sessionUsedTokens: number;
  contextTrimmed: boolean;
  maxContextTokens: number;
  draftRevision: React.MutableRefObject<number>;
  activeSessionRef: React.MutableRefObject<string>;
  submittingRef: React.MutableRefObject<object | null>;
  preparingSessionRef: React.MutableRefObject<string | null>;
  setPreparingSessionId: (value: string | null) => void;
  setSubmitError: (value: string) => void;
  visionReady?: boolean;
}

export function ChatTurnComposer(props: ChatTurnComposerProps) {
  const [attachedImages, setAttachedImages] = useState<ChatImageAttachment[]>([]);
  const visionReady = props.visionReady === true;

  useEffect(() => {
    if (!visionReady && attachedImages.length > 0) setAttachedImages([]);
  }, [visionReady, attachedImages.length]);

  return (
    <ChatComposer
      inputPrompt={props.inputPrompt}
      onChangePrompt={props.onChangePrompt}
      attachedImages={attachedImages}
      onChangeImages={visionReady ? (images) => setAttachedImages(images.slice(0, VISION_DEFAULTS.maxImagesPerTurn)) : undefined}
      onImageError={props.setSubmitError}
      onSubmitPrompt={(event) => {
        event.preventDefault();
        const prompt = props.inputPrompt.trim() || (attachedImages.length > 0 ? VISION_DEFAULTS.defaultImagePrompt : '');
        if (!prompt || props.isStreaming || props.busyInOtherChat || props.preparingSessionRef.current === props.sessionId) return;
        const revision = props.draftRevision.current;
        const sessionId = props.sessionId;
        const submission = {};
        const images = [...attachedImages];
        props.submittingRef.current = submission;
        props.preparingSessionRef.current = sessionId;
        props.setPreparingSessionId(sessionId);
        props.setSubmitError('');
        const release = () => {
          if (props.submittingRef.current === submission) {
            props.submittingRef.current = null;
            props.preparingSessionRef.current = null;
            props.setPreparingSessionId(null);
          }
        };
        void submitChatDraft(prompt, props.onSendMessage, () => {
          if (props.draftRevision.current === revision && props.activeSessionRef.current === sessionId) {
            props.onDraftChange(sessionId, '', props.inputPrompt);
            setAttachedImages([]);
          }
          release();
        }, { sessionId, messages: props.messages, save: props.onSaveMemoryCandidate }, images).catch((error: unknown) => {
          props.setSubmitError(error instanceof Error ? error.message : 'Failed to send message.');
        }).finally(release);
      }}
      onStopStreaming={props.onStopStreaming}
      isStreaming={props.isStreaming}
      busyInOtherChat={props.busyInOtherChat}
      isPreparing={props.isPreparing}
      sessionUsedTokens={props.sessionUsedTokens}
      contextTrimmed={props.contextTrimmed}
      maxContextTokens={props.maxContextTokens}
    />
  );
}
