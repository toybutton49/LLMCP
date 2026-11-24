import { useCallback, useEffect, useRef, useState } from 'react';
import type { MemoryFactInput, ToolInvocationResult } from '../utils/workspaceTypes';
import type { VectorProbeHit, VectorProbeSummary } from '../utils/memory/octoVectorTypes';
import type { MemoryProbeRecord } from '../data/seedData';

export function useChatStreamingState() {
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingSessionId, setStreamingSessionId] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const [streamingStatus, setStreamingStatus] = useState('');
  const [liveToolResults, setLiveToolResults] = useState<ToolInvocationResult[]>([]);
  const [liveMemoryProbes, setLiveMemoryProbes] = useState<MemoryProbeRecord[]>([]);
  const [liveMemoryHits, setLiveMemoryHits] = useState<VectorProbeHit[]>([]);
  const [liveMemoryProbeSummary, setLiveMemoryProbeSummary] = useState<VectorProbeSummary | null>(null);
  const [liveMemorySessionId, setLiveMemorySessionId] = useState<string | null>(null);
  const [liveMemoryCandidate, setLiveMemoryCandidate] = useState<{
    sessionId: string;
    candidate: Omit<MemoryFactInput, 'id'>;
  } | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const streamCancelledByClearRef = useRef(false);
  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
    };
  }, []);
  const handleStopStreaming = useCallback(() => {
    streamAbortRef.current?.abort();
  }, []);
  const dismissMemoryCandidate = useCallback(() => setLiveMemoryCandidate(null), []);

  return {
    isStreaming,
    setIsStreaming,
    streamingSessionId,
    setStreamingSessionId,
    streamingText,
    setStreamingText,
    streamingStatus,
    setStreamingStatus,
    liveToolResults,
    setLiveToolResults,
    liveMemoryProbes,
    setLiveMemoryProbes,
    liveMemoryHits,
    setLiveMemoryHits,
    liveMemoryProbeSummary,
    setLiveMemoryProbeSummary,
    liveMemorySessionId,
    setLiveMemorySessionId,
    liveMemoryCandidate,
    setLiveMemoryCandidate,
    streamAbortRef,
    streamCancelledByClearRef,
    handleStopStreaming,
    dismissMemoryCandidate
  };
}
