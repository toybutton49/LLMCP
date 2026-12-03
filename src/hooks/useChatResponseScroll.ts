import { useCallback, useEffect, useRef, useState, type RefObject, type UIEvent } from 'react';
import type { WorkspaceMessage } from '../data/seedData';
import { estimateTokenCount } from '../utils/tokens';

const RESPONSE_START_THRESHOLD_PX = 96;

export function shouldFlowComposerBelowMessages(
  messages: WorkspaceMessage[],
  isStreaming: boolean
): boolean {
  const nonSystemMessages = messages.filter((message) => message.role !== 'system');
  if (isStreaming || nonSystemMessages.length === 0 || nonSystemMessages.length > 2) {
    return false;
  }
  const tokens = nonSystemMessages.reduce(
    (total, message) =>
      total + estimateTokenCount(message.reasoningContent || '') + estimateTokenCount(message.content),
    0
  );
  return tokens <= 240;
}

function getLatestResponse(container: HTMLElement): HTMLElement | null {
  const responses = container.querySelectorAll<HTMLElement>('[data-testid="structured-assistant-message"]');
  return responses.item(responses.length - 1);
}

export function getRequiredResponseScrollRunwayHeight(container: HTMLElement): number {
  const response = getLatestResponse(container);
  if (!response) return 0;
  const runway = container.querySelector<HTMLElement>('[data-testid="response-scroll-runway"]');
  const currentRunwayHeight = runway?.getBoundingClientRect().height || 0;
  const requestedTop = Math.max(
    0,
    container.scrollTop +
      response.getBoundingClientRect().top -
      container.getBoundingClientRect().top
  );
  const naturalMaxScroll = Math.max(
    0,
    container.scrollHeight - currentRunwayHeight - container.clientHeight
  );
  return Math.max(0, Math.ceil(requestedTop - naturalMaxScroll));
}

function getLatestResponseScrollTop(container: HTMLElement, response: HTMLElement): number {
  const containerRect = container.getBoundingClientRect();
  const responseRect = response.getBoundingClientRect();
  const requestedTop = Math.max(
    0,
    container.scrollTop + responseRect.top - containerRect.top
  );
  return Math.min(requestedTop, Math.max(0, container.scrollHeight - container.clientHeight));
}

export function scrollToLatestResponseStart(
  container: HTMLElement,
  behavior: ScrollBehavior = 'auto'
): boolean {
  const response = getLatestResponse(container);
  if (!response) return false;
  container.scrollTo({
    top: getLatestResponseScrollTop(container, response),
    behavior
  });
  return true;
}

export function isAtLatestResponseStart(container: HTMLElement): boolean {
  const response = getLatestResponse(container);
  if (!response) return true;
  return Math.abs(container.scrollTop - getLatestResponseScrollTop(container, response))
    <= RESPONSE_START_THRESHOLD_PX;
}

interface UseChatResponseScrollOptions {
  containerRef: RefObject<HTMLDivElement | null>;
  sessionId: string;
  messages: WorkspaceMessage[];
  isStreaming: boolean;
  streamingText: string;
  allowRunway?: boolean;
}

export function useChatResponseScroll({
  containerRef,
  sessionId,
  messages,
  isStreaming,
  streamingText,
  allowRunway = true
}: UseChatResponseScrollOptions) {
  const [followLatestResponse, setFollowLatestResponse] = useState(true);
  const [responseScrollRunwayHeight, setResponseScrollRunwayHeight] = useState(0);
  const previousAnchorRef = useRef('');
  const latestAssistant = [...messages].reverse().find((message) => message.role === 'assistant');
  const latestUser = [...messages].reverse().find((message) => message.role === 'user');
  const responseAnchor = isStreaming
    ? `stream:${sessionId}:${latestUser?.id || messages.length}`
    : latestAssistant
      ? `complete:${sessionId}:${latestAssistant.id}`
      : '';

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !responseAnchor) {
      setResponseScrollRunwayHeight(0);
      return;
    }
    const requiredRunwayHeight = allowRunway
      ? getRequiredResponseScrollRunwayHeight(container)
      : 0;
    if (Math.abs(requiredRunwayHeight - responseScrollRunwayHeight) > 1) {
      setResponseScrollRunwayHeight(requiredRunwayHeight);
      return;
    }
    const isNewResponse = previousAnchorRef.current !== responseAnchor;
    previousAnchorRef.current = responseAnchor;
    if (isNewResponse || followLatestResponse) {
      if (scrollToLatestResponseStart(container)) {
        setFollowLatestResponse(true);
      }
    }
  }, [
    containerRef,
    followLatestResponse,
    allowRunway,
    responseAnchor,
    responseScrollRunwayHeight,
    streamingText
  ]);

  const handleResponseScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    setFollowLatestResponse(isAtLatestResponseStart(event.currentTarget));
  }, []);

  const jumpToLatestResponse = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    setFollowLatestResponse(true);
    scrollToLatestResponseStart(container, 'smooth');
  }, [containerRef]);

  return {
    followLatestResponse,
    handleResponseScroll,
    jumpToLatestResponse,
    responseScrollRunwayHeight
  };
}
