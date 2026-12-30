// Record, then transcribe into the composer for the person to edit. Nothing is sent to the assistant.
import { useEffect, useRef, useState } from 'react';
import { draftInComposer } from '@/lib/composerDraft';
import showToast from '@/lib/toast';
import { agentService } from '@/services/agent.service';
import { NEW_CONVERSATION, useAgentTurnStore } from '@/store/agentTurnStore';
import { parseApiError } from '@/utils/errors';

export const MAX_RECORDING_SECONDS = 90;
export type VoiceState = 'idle' | 'starting' | 'recording' | 'transcribing';

export const voiceSupported = () => typeof window !== 'undefined' && typeof window.MediaRecorder === 'function'
  && Boolean(navigator.mediaDevices?.getUserMedia);

export function useVoiceInput(workspaceId: string, draftKey: string) {
  const [state, setState] = useState<VoiceState>('idle');
  const [seconds, setSeconds] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  // Bumped to abandon whatever is in progress.
  const attempt = useRef(0);
  // Where the transcript goes, and the last finished reply when recording began.
  const current = useRef({ workspaceId, draftKey });
  const since = useRef(0);

  const release = (active: MediaRecorder | null) => active?.stream.getTracks().forEach((track) => track.stop());

  const cancel = () => {
    attempt.current += 1;
    const active = recorder.current;
    recorder.current = null;
    if (active && active.state !== 'inactive') active.stop();
    release(active);
    setState('idle');
  };

  const stop = () => { if (recorder.current?.state === 'recording') recorder.current.stop(); };

  const start = async () => {
    if (state !== 'idle') return;
    const own = ++attempt.current;
    since.current = useAgentTurnStore.getState().settled?.sequence ?? 0;
    setState('starting');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      if (own !== attempt.current) return;
      setState('idle');
      showToast.error('Allow microphone access to record a message.');
      return;
    }
    if (own !== attempt.current) { stream.getTracks().forEach((track) => track.stop()); return; }

    const chunks: Blob[] = [];
    const unsupported = () => {
      stream.getTracks().forEach((track) => track.stop());
      recorder.current = null;
      setState('idle');
      showToast.error("This browser couldn't record audio.");
    };
    let active: MediaRecorder;
    try {
      // A low bitrate is plenty for speech and keeps the upload small.
      active = new MediaRecorder(stream, { audioBitsPerSecond: 32_000 });
    } catch {
      unsupported();
      return;
    }
    active.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    active.onstop = async () => {
      release(active);
      if (own !== attempt.current) return;
      recorder.current = null;
      const audio = new Blob(chunks, { type: active.mimeType || chunks[0]?.type || 'audio/webm' });
      setState('transcribing');
      try {
        const { text } = await agentService.transcribe(workspaceId, audio);
        if (own !== attempt.current) return;
        if (text) draftInComposer(current.current.draftKey, text);
        else showToast.error("No speech was heard. Try again.");
      } catch (error) {
        if (own !== attempt.current) return;
        const { code, message } = parseApiError(error);
        showToast.error(code.startsWith('AGENT_') || code === 'RATE_LIMITED' ? message : "The recording couldn't be transcribed.");
      }
      setState('idle');
    };
    recorder.current = active;
    try {
      active.start();
    } catch {
      unsupported();
      return;
    }
    setSeconds(0);
    setState('recording');
  };

  useEffect(() => {
    if (state !== 'recording') return undefined;
    const timer = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [state]);
  useEffect(() => { if (seconds >= MAX_RECORDING_SECONDS) stop(); }, [seconds]);

  // Leaving the conversation drops the recording and turns the microphone off. A new chat
  // getting its address once its first reply is saved is not leaving it.
  useEffect(() => {
    const was = current.current;
    current.current = { workspaceId, draftKey };
    if (was.workspaceId === workspaceId && was.draftKey === draftKey) return;
    const { settled } = useAgentTurnStore.getState();
    const named = was.workspaceId === workspaceId && was.draftKey === NEW_CONVERSATION
      && settled?.requestedConversationId === null && settled.conversationId === draftKey
      && settled.sequence !== since.current;
    if (!named) cancel();
  }, [workspaceId, draftKey]);
  useEffect(() => cancel, []);

  return { state, seconds, start, stop, cancel };
}
