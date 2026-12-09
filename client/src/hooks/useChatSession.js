import { useState, useRef, useCallback, useEffect } from 'react';
import {
  VOICE_MEDIA_CONSTRAINTS,
  createSpeechBandChain,
  createAdaptiveVad,
  decode,
  decodeAudioData,
} from '../utils/audioHelper';

const AUDIO_API_URL = '/api/chat';
const TEXT_API_URL  = '/api/chat/text';
const TTS_API_URL   = '/api/chat/tts';
const SILENT_RECYCLE_MS = 5000;
const MIN_BLOB_BYTES = 800;

function detectSpeechLang(text, fallbackLang = 'en') {
  if (/[\u0D80-\u0DFF]/.test(text)) return 'si';
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta';
  return fallbackLang || 'en';
}

/**
 * useChatSession — manages text + hands-free voice chat:
 *   - Ephemeral conversation history (flushed on End Session)
 *   - Noise-filtered adaptive VAD (auto-detects speech end, ignores background noise)
 *   - Auto-send audio blob to backend and optionally loop listening after TTS reply
 *   - Text message → backend
 *   - SpeechSynthesis TTS playback with timeout fallback (Windows fix)
 */
export function useChatSession({ soundEnabled = true, language = 'en' } = {}) {
  // ── State ────────────────────────────────────────────────────────
  const [status, setStatus] = useState('idle'); // idle | active | listening | recording | processing | speaking
  const [history, setHistory] = useState([]);
  const [error, setError] = useState(null);
  const [isSpeaking, setIsSpeaking] = useState(false);

  // ── Refs ─────────────────────────────────────────────────────────
  const mediaRecorderRef    = useRef(null);
  const audioChunksRef      = useRef([]);
  const streamRef           = useRef(null);
  const audioCtxRef         = useRef(null);
  const rafRef              = useRef(null);
  const vadRef              = useRef(null);
  const ttsTimerRef         = useRef(null);
  const ttsAudioCtxRef      = useRef(null);
  const ttsSourceRef        = useRef(null);
  const ttsAbortRef         = useRef(null);
  const handsFreeRef        = useRef(false);
  const hasSpeechRef        = useRef(false);
  const historyRef          = useRef([]);
  const statusRef           = useRef('idle');
  const soundEnabledRef     = useRef(soundEnabled);
  const languageRef         = useRef(language);
  const startListeningRef   = useRef(null);

  useEffect(() => { historyRef.current = history; }, [history]);
  useEffect(() => { statusRef.current = status; }, [status]);
  useEffect(() => { soundEnabledRef.current = soundEnabled; }, [soundEnabled]);
  useEffect(() => { languageRef.current = language; }, [language]);

  const teardownAudio = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    rafRef.current = null;

    if (vadRef.current) {
      vadRef.current.reset();
      vadRef.current = null;
    }

    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec._discard = true;
      try { rec.stop(); } catch {}
    }
    mediaRecorderRef.current = null;
    audioChunksRef.current = [];
    hasSpeechRef.current = false;

    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }

    if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
      audioCtxRef.current.close().catch(() => {});
    }
    audioCtxRef.current = null;
  }, []);

  const stopTtsPlayback = useCallback(() => {
    clearTimeout(ttsTimerRef.current);
    window.speechSynthesis?.cancel();
    if (ttsAbortRef.current) {
      ttsAbortRef.current.abort();
      ttsAbortRef.current = null;
    }
    if (ttsSourceRef.current) {
      try {
        ttsSourceRef.current.onended = null;
        ttsSourceRef.current.stop();
        ttsSourceRef.current.disconnect();
      } catch {}
      ttsSourceRef.current = null;
    }
    if (ttsAudioCtxRef.current && ttsAudioCtxRef.current.state !== 'closed') {
      ttsAudioCtxRef.current.close().catch(() => {});
    }
    ttsAudioCtxRef.current = null;
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      handsFreeRef.current = false;
      teardownAudio();
      stopTtsPlayback();
    };
  }, [teardownAudio, stopTtsPlayback]);

  // ── TTS: Gemini TTS for Sinhala/Tamil (and missing browser voices) ─
  const speak = useCallback(async (text) => {
    const finishSpeech = () => {
      stopTtsPlayback();
      setIsSpeaking(false);
      if (handsFreeRef.current) {
        startListeningRef.current?.();
      } else {
        setStatus('active');
      }
    };

    if (!soundEnabledRef.current || !text?.trim()) {
      finishSpeech();
      return;
    }

    stopTtsPlayback();
    const replyLang = detectSpeechLang(text, languageRef.current);
    const voices = window.speechSynthesis?.getVoices?.() || [];
    const matchingVoice = voices.find((v) =>
      v.lang?.toLowerCase().startsWith(replyLang)
    );

    // Use Gemini TTS whenever replying in Sinhala/Tamil or browser has no matching voice
    const shouldUseGeminiTts =
      replyLang === 'si' || replyLang === 'ta' || (voices.length > 0 && !matchingVoice);

    if (shouldUseGeminiTts) {
      const controller = new AbortController();
      ttsAbortRef.current = controller;
      setIsSpeaking(true);
      setStatus('speaking');

      try {
        const res = await fetch(TTS_API_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text }),
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`TTS error ${res.status}`);

        const { audioBase64 } = await res.json();
        if (controller.signal.aborted) return;

        const AudioCtxClass = window.AudioContext || window.webkitAudioContext;
        const ctx = new AudioCtxClass({ sampleRate: 24000 });
        if (ctx.state === 'suspended') await ctx.resume();
        ttsAudioCtxRef.current = ctx;

        const pcmBytes = decode(audioBase64);
        const audioBuffer = await decodeAudioData(pcmBytes, ctx, 24000, 1);

        if (controller.signal.aborted) return;

        const src = ctx.createBufferSource();
        src.buffer = audioBuffer;
        src.connect(ctx.destination);
        ttsSourceRef.current = src;

        src.onended = finishSpeech;
        src.start(0);
        return;
      } catch (err) {
        if (err.name === 'AbortError') return;
        console.warn('[TTS] Gemini TTS unavailable, falling back:', err.message);
        if (replyLang !== 'en' && !matchingVoice) {
          finishSpeech();
          return;
        }
      }
    }

    if (!window.speechSynthesis) {
      finishSpeech();
      return;
    }

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang   = replyLang === 'si' ? 'si-LK' : replyLang === 'ta' ? 'ta-LK' : 'en-US';
    utterance.rate   = 0.95;
    utterance.pitch  = 1.05;
    utterance.volume = 1;

    const trySpeak = () => {
      const availVoices = window.speechSynthesis.getVoices();
      const preferred = availVoices.find(v =>
        v.lang.toLowerCase().startsWith(replyLang) &&
        (v.name.toLowerCase().includes('zira') ||
         v.name.toLowerCase().includes('samantha') ||
         v.name.toLowerCase().includes('karen') ||
         v.name.toLowerCase().includes('victoria') ||
         v.name.toLowerCase().includes('female'))
      ) || availVoices.find(v => v.lang.toLowerCase().startsWith(replyLang));
      if (preferred) utterance.voice = preferred;

      utterance.onstart = () => {
        setIsSpeaking(true);
        setStatus('speaking');
        const estimatedMs = Math.max(text.split(' ').length * 500, 4000) + 4000;
        ttsTimerRef.current = setTimeout(finishSpeech, estimatedMs);
      };
      utterance.onend   = finishSpeech;
      utterance.onerror = finishSpeech;

      window.speechSynthesis.speak(utterance);
    };

    if (window.speechSynthesis.getVoices().length > 0) {
      trySpeak();
    } else {
      window.speechSynthesis.onvoiceschanged = () => {
        window.speechSynthesis.onvoiceschanged = null;
        trySpeak();
      };
      setTimeout(trySpeak, 500);
    }
  }, [stopTtsPlayback]);

  // ── Shared: handle API response ───────────────────────────────────
  const handleResponse = useCallback((emotion, reply, userTurnId, userText) => {
    setHistory(prev => [
      ...prev.filter(h => h.id !== userTurnId),
      { id: userTurnId, role: 'user', text: userText, emotion },
      { id: Date.now() + 1, role: 'ai', text: reply, emotion },
    ]);
    speak(reply);
  }, [speak]);

  // ── Upload recorded audio blob ────────────────────────────────────
  const uploadAudioBlob = useCallback(async (blob, mimeType) => {
    setStatus('processing');

    const userTurnId = Date.now();
    setHistory(prev => [...prev, {
      id: userTurnId,
      role: 'user',
      text: '🎤 Listening…',
      isPlaceholder: true,
    }]);

    try {
      const formData = new FormData();
      formData.append('audio', blob, 'recording.webm');
      formData.append('mimeType', mimeType);

      const textHistory = historyRef.current
        .filter(h => !h.isPlaceholder)
        .map(h => ({ role: h.role, text: h.text }));
      formData.append('history', JSON.stringify(textHistory));
      formData.append('language', languageRef.current || 'en');

      const res = await fetch(AUDIO_API_URL, { method: 'POST', body: formData });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Server error ${res.status}`);
      }

      const { emotion, reply } = await res.json();
      handleResponse(emotion, reply, userTurnId, '🎤 Voice message');
    } catch (err) {
      setError(`Something went wrong: ${err.message}`);
      setHistory(prev => prev.filter(h => h.id !== userTurnId));
      if (handsFreeRef.current) {
        setTimeout(() => {
          if (handsFreeRef.current) startListeningRef.current?.();
        }, 1500);
      } else {
        setStatus('active');
      }
    }
  }, [handleResponse]);

  // ── Start Hands-Free Listening with Noise-Filtered VAD ────────────
  const startListening = useCallback(async () => {
    teardownAudio();
    setError(null);

    try {
      const stream = await navigator.mediaDevices.getUserMedia(VOICE_MEDIA_CONSTRAINTS);
      streamRef.current = stream;

      const AudioCtxClass = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtxClass();
      if (ctx.state === 'suspended') await ctx.resume();
      audioCtxRef.current = ctx;

      const { getSpeechRms } = createSpeechBandChain(ctx, stream);
      const vad = createAdaptiveVad({
        minStartRms: 0.018,
        minContinueRms: 0.011,
        noiseMultiplier: 2.6,
        continueMultiplier: 1.7,
        onsetMs: 160,
        silenceMs: 900,
      });
      vadRef.current = vad;

      const mimeType =
        MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' :
        MediaRecorder.isTypeSupported('audio/webm')             ? 'audio/webm' :
        MediaRecorder.isTypeSupported('audio/ogg;codecs=opus')  ? 'audio/ogg;codecs=opus' :
        'audio/mp4';

      let windowStartedAt = performance.now();

      const createAndStartRecorder = () => {
        const recorder = new MediaRecorder(stream, { mimeType });
        audioChunksRef.current = [];
        hasSpeechRef.current = false;
        windowStartedAt = performance.now();

        recorder.ondataavailable = (e) => {
          if (e.data.size > 0 && !recorder._discard) {
            audioChunksRef.current.push(e.data);
          }
        };

        recorder.onstop = async () => {
          if (recorder._discard) return;

          const hadSpeech = hasSpeechRef.current;
          const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType || mimeType });

          teardownAudio();

          if (!hadSpeech || blob.size < MIN_BLOB_BYTES) {
            if (handsFreeRef.current) {
              startListeningRef.current?.();
            } else {
              setStatus(historyRef.current.length > 0 ? 'active' : 'idle');
            }
            return;
          }

          await uploadAudioBlob(blob, recorder.mimeType || mimeType);
        };

        recorder.start(100);
        mediaRecorderRef.current = recorder;
        return recorder;
      };

      createAndStartRecorder();
      setStatus('listening');

      const tick = () => {
        if (!streamRef.current || !audioCtxRef.current) return;

        const now = performance.now();
        const rms = getSpeechRms();
        const { event } = vad.process(rms, now);

        if (event === 'speech_start') {
          hasSpeechRef.current = true;
          setStatus('recording');
        } else if (event === 'speech_end' && hasSpeechRef.current) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
          const rec = mediaRecorderRef.current;
          if (rec && rec.state !== 'inactive') {
            rec.stop();
          }
          return;
        } else if (
          event === 'silence' &&
          !hasSpeechRef.current &&
          now - windowStartedAt > SILENT_RECYCLE_MS
        ) {
          // Keep silent pre-roll short while preserving a valid WebM header
          const oldRec = mediaRecorderRef.current;
          if (oldRec && oldRec.state !== 'inactive') {
            oldRec._discard = true;
            try { oldRec.stop(); } catch {}
          }
          createAndStartRecorder();
        }

        rafRef.current = requestAnimationFrame(tick);
      };

      rafRef.current = requestAnimationFrame(tick);
    } catch (err) {
      handsFreeRef.current = false;
      teardownAudio();
      const msg = err.name === 'NotAllowedError'
        ? 'Microphone access was denied. Please allow microphone permissions and try again.'
        : `Could not start listening: ${err.message}`;
      setError(msg);
      setStatus(historyRef.current.length > 0 ? 'active' : 'idle');
    }
  }, [teardownAudio, uploadAudioBlob]);

  useEffect(() => {
    startListeningRef.current = startListening;
  }, [startListening]);

  // ── Send Text Message ────────────────────────────────────────────
  const sendTextMessage = useCallback(async (text) => {
    if (!text.trim()) return;
    if (statusRef.current === 'recording' || statusRef.current === 'processing') return;

    if (statusRef.current === 'listening') {
      handsFreeRef.current = false;
      teardownAudio();
    }

    setError(null);
    setStatus('processing');

    const userTurnId = Date.now();
    setHistory(prev => [...prev, {
      id: userTurnId,
      role: 'user',
      text: text.trim(),
    }]);

    try {
      const textHistory = historyRef.current
        .filter(h => !h.isPlaceholder)
        .map(h => ({ role: h.role, text: h.text }));

      const res = await fetch(TEXT_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text.trim(),
          history: textHistory,
          language: languageRef.current || 'en',
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Server error ${res.status}`);
      }

      const { emotion, reply } = await res.json();
      handleResponse(emotion, reply, userTurnId, text.trim());
    } catch (err) {
      setError(`Something went wrong: ${err.message}`);
      setHistory(prev => prev.filter(h => h.id !== userTurnId));
      setStatus(historyRef.current.length > 0 ? 'active' : 'idle');
    }
  }, [handleResponse, teardownAudio]);

  // ── Toggle Mic Tap ───────────────────────────────────────────────
  const handleMicTap = useCallback(() => {
    const cur = statusRef.current;
    if (cur === 'processing') return;

    if (cur === 'speaking') {
      handsFreeRef.current = false;
      stopTtsPlayback();
      setIsSpeaking(false);
      setStatus(historyRef.current.length > 0 ? 'active' : 'idle');
      return;
    }

    if (cur === 'listening') {
      // Close hands-free mic without sending silence
      handsFreeRef.current = false;
      teardownAudio();
      setStatus(historyRef.current.length > 0 ? 'active' : 'idle');
      return;
    }

    if (cur === 'recording') {
      // Stop immediately, send current speech, and turn off continuous loop
      handsFreeRef.current = false;
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      const rec = mediaRecorderRef.current;
      if (rec && rec.state !== 'inactive') {
        rec.stop();
      }
      return;
    }

    // Start hands-free listening
    handsFreeRef.current = true;
    startListening();
  }, [startListening, teardownAudio]);

  // ── End Session ──────────────────────────────────────────────────
  const endSession = useCallback(() => {
    handsFreeRef.current = false;
    teardownAudio();
    stopTtsPlayback();

    setHistory([]);
    setError(null);
    setIsSpeaking(false);
    setStatus('idle');
  }, [teardownAudio, stopTtsPlayback]);

  return {
    status,
    history,
    error,
    isSpeaking,
    handleMicTap,
    sendTextMessage,
    endSession,
  };
}
