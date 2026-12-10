import { useState, useRef, useCallback, useEffect } from 'react';
import { decode, decodeAudioDataSync } from '../utils/audioHelper';

const BREATH_CYCLE_MS = 14000; // 4s Inhale + 4s Hold + 6s Exhale
const TTS_API_URL = '/api/chat/tts';

const BREATH_PHASES = [
  { key: 'inhale', label: 'Inhale', startMs: 0, durationMs: 4000, chimeFreq: 432 },
  { key: 'hold', label: 'Hold', startMs: 4000, durationMs: 4000, chimeFreq: 528 },
  { key: 'exhale', label: 'Exhale', startMs: 8000, durationMs: 6000, chimeFreq: 342 },
];

const BREATH_CUES = {
  en: {
    inhale: 'Inhale',
    hold: 'Hold',
    exhale: 'Exhale',
  },
  si: {
    inhale: 'හුස්ම ගන්න',
    hold: 'රඳවා ගන්න',
    exhale: 'හුස්ම පිට කරන්න',
  },
  ta: {
    inhale: 'உள்ளிழுக்கவும்',
    hold: 'நிறுத்தவும்',
    exhale: 'வெளியிடவும்',
  },
};

function getBreathPhase(elapsedMs) {
  const inCycle = elapsedMs % BREATH_CYCLE_MS;
  const cycle = Math.floor(elapsedMs / BREATH_CYCLE_MS) + 1;

  for (const phase of BREATH_PHASES) {
    if (inCycle < phase.startMs + phase.durationMs) {
      const within = inCycle - phase.startMs;
      return {
        key: phase.key,
        label: phase.label,
        secondsLeft: Math.max(1, Math.ceil((phase.durationMs - within) / 1000)),
        progress: within / phase.durationMs,
        cycle,
      };
    }
  }

  return { key: 'inhale', label: 'Inhale', secondsLeft: 4, progress: 0, cycle };
}

/**
 * useGuidedBreathing — 4-4-6 breathing coach that speaks "Inhale", "Hold", "Exhale"
 * at exact phase boundaries until stopped. Pre-caches Gemini TTS clips in Milo's voice
 * with immediate Web Speech API + chime fallback.
 */
export function useGuidedBreathing({ language = 'en' } = {}) {
  const [isBreathing, setIsBreathing] = useState(false);
  const [startedAt, setStartedAt] = useState(0);
  const [breathState, setBreathState] = useState(() => getBreathPhase(0));

  const languageRef = useRef(language);
  useEffect(() => {
    languageRef.current = language;
  }, [language]);

  const isBreathingRef = useRef(false);
  const startedAtRef = useRef(0);
  const phaseTimerRef = useRef(null);
  const uiTimerRef = useRef(null);
  const fetchAbortRef = useRef(null);

  const audioCtxRef = useRef(null);
  const analyserRef = useRef(null);
  const timeBufRef = useRef(null);
  const freqBufRef = useRef(null);
  const activeSourceRef = useRef(null);
  const synthSpeakingRef = useRef(false);
  const ttsCacheRef = useRef(new Map()); // `${lang}:${phaseKey}` -> AudioBuffer

  const ensureAudioContext = useCallback(() => {
    const AudioCtxClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtxClass) return null;

    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      const ctx = new AudioCtxClass({ sampleRate: 24000 });
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.25;
      analyser.connect(ctx.destination);

      audioCtxRef.current = ctx;
      analyserRef.current = analyser;
      timeBufRef.current = new Float32Array(analyser.fftSize);
      freqBufRef.current = new Uint8Array(analyser.frequencyBinCount);
    }

    if (audioCtxRef.current.state === 'suspended') {
      audioCtxRef.current.resume().catch(() => {});
    }

    return audioCtxRef.current;
  }, []);

  const stopActiveVoice = useCallback(() => {
    if (activeSourceRef.current) {
      try {
        activeSourceRef.current.onended = null;
        activeSourceRef.current.stop();
        activeSourceRef.current.disconnect();
      } catch {}
      activeSourceRef.current = null;
    }
    synthSpeakingRef.current = false;
    window.speechSynthesis?.cancel();
  }, []);

  const playSoftChime = useCallback(
    (freq) => {
      try {
        const ctx = ensureAudioContext();
        if (!ctx) return;
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(0.025, now + 0.06);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.75);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.8);
      } catch {}
    },
    [ensureAudioContext]
  );

  const speakFallback = useCallback((text, lang, chimeFreq) => {
    playSoftChime(chimeFreq);

    if (!window.speechSynthesis) return;
    window.speechSynthesis.cancel();

    const voices = window.speechSynthesis.getVoices?.() || [];
    const targetPrefix = lang === 'si' ? 'si' : lang === 'ta' ? 'ta' : 'en';
    const matchingVoice = voices.find((v) =>
      v.lang?.toLowerCase().startsWith(targetPrefix)
    );

    // If browser lacks a Sinhala/Tamil voice, speak English cue rather than staying silent
    const phaseKey =
      Object.keys(BREATH_CUES[lang] || {}).find(
        (k) => BREATH_CUES[lang][k] === text
      ) || 'inhale';
    const speakText =
      targetPrefix !== 'en' && !matchingVoice
        ? BREATH_CUES.en[phaseKey]
        : text;

    const utterance = new SpeechSynthesisUtterance(speakText);
    utterance.lang =
      targetPrefix !== 'en' && !matchingVoice
        ? 'en-US'
        : lang === 'si'
        ? 'si-LK'
        : lang === 'ta'
        ? 'ta-LK'
        : 'en-US';
    if (matchingVoice) {
      utterance.voice = matchingVoice;
    } else {
      const preferredEn = voices.find(
        (v) =>
          v.lang?.toLowerCase().startsWith('en') &&
          (v.name.toLowerCase().includes('natural') ||
            v.name.toLowerCase().includes('david') ||
            v.name.toLowerCase().includes('guy') ||
            v.name.toLowerCase().includes('zira'))
      );
      if (preferredEn) utterance.voice = preferredEn;
    }
    utterance.rate = 0.88;
    utterance.pitch = 0.96;
    utterance.volume = 0.9;

    utterance.onstart = () => {
      if (isBreathingRef.current) synthSpeakingRef.current = true;
    };
    utterance.onend = () => {
      synthSpeakingRef.current = false;
    };
    utterance.onerror = () => {
      synthSpeakingRef.current = false;
    };

    window.speechSynthesis.speak(utterance);
  }, [playSoftChime]);

  const playCueForPhase = useCallback(
    (phase) => {
      if (!isBreathingRef.current) return;
      const lang = languageRef.current || 'en';
      const cues = BREATH_CUES[lang] || BREATH_CUES.en;
      const cueText = cues[phase.key] || phase.label;
      const cacheKey = `${lang}:${phase.key}`;
      const cachedBuffer = ttsCacheRef.current.get(cacheKey);

      stopActiveVoice();

      if (cachedBuffer) {
        const ctx = ensureAudioContext();
        if (ctx && analyserRef.current) {
          try {
            playSoftChime(phase.chimeFreq);
            const src = ctx.createBufferSource();
            src.buffer = cachedBuffer;
            src.connect(analyserRef.current);
            activeSourceRef.current = src;
            src.onended = () => {
              if (activeSourceRef.current === src) {
                activeSourceRef.current = null;
              }
            };
            src.start(0);
            return;
          } catch {}
        }
      }

      speakFallback(cueText, lang, phase.chimeFreq);
    },
    [ensureAudioContext, playSoftChime, speakFallback, stopActiveVoice]
  );

  const preloadTtsCues = useCallback(
    async (lang) => {
      const cues = BREATH_CUES[lang] || BREATH_CUES.en;
      const missing = BREATH_PHASES.filter(
        (p) => !ttsCacheRef.current.has(`${lang}:${p.key}`)
      );
      if (missing.length === 0) return;

      fetchAbortRef.current?.abort();
      const controller = new AbortController();
      fetchAbortRef.current = controller;

      const ctx = ensureAudioContext();
      if (!ctx) return;

      await Promise.all(
        missing.map(async (phase) => {
          const cacheKey = `${lang}:${phase.key}`;
          try {
            const res = await fetch(TTS_API_URL, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                text: `${cues[phase.key]}.`,
                voiceName: 'Puck',
              }),
              signal: controller.signal,
            });
            if (!res.ok) return;
            const { audioBase64 } = await res.json();
            if (!audioBase64 || controller.signal.aborted) return;

            const pcmBytes = decode(audioBase64);
            const audioBuffer = decodeAudioDataSync(pcmBytes, ctx, 24000, 1);
            ttsCacheRef.current.set(cacheKey, audioBuffer);
          } catch {}
        })
      );
    },
    [ensureAudioContext]
  );

  const stopBreathing = useCallback(() => {
    isBreathingRef.current = false;
    clearTimeout(phaseTimerRef.current);
    clearInterval(uiTimerRef.current);
    phaseTimerRef.current = null;
    uiTimerRef.current = null;
    fetchAbortRef.current?.abort();
    fetchAbortRef.current = null;
    stopActiveVoice();
    setIsBreathing(false);
  }, [stopActiveVoice]);

  const startBreathing = useCallback(() => {
    stopBreathing();
    const start = performance.now();
    startedAtRef.current = start;
    isBreathingRef.current = true;
    setStartedAt(start);
    setBreathState(getBreathPhase(0));
    setIsBreathing(true);

    ensureAudioContext();
    preloadTtsCues(languageRef.current || 'en');

    // Exact phase scheduler anchored to start timestamp (zero drift across cycles)
    const schedulePhaseIndex = (stepIndex) => {
      if (!isBreathingRef.current) return;
      const phase = BREATH_PHASES[stepIndex % BREATH_PHASES.length];
      playCueForPhase(phase);

      const nextStep = stepIndex + 1;
      const nextCycle = Math.floor(nextStep / BREATH_PHASES.length);
      const nextPhase = BREATH_PHASES[nextStep % BREATH_PHASES.length];
      const nextTargetMs =
        startedAtRef.current + nextCycle * BREATH_CYCLE_MS + nextPhase.startMs;
      const delayMs = Math.max(0, nextTargetMs - performance.now());

      phaseTimerRef.current = setTimeout(() => {
        schedulePhaseIndex(nextStep);
      }, delayMs);
    };

    schedulePhaseIndex(0);

    uiTimerRef.current = setInterval(() => {
      if (!isBreathingRef.current) return;
      const elapsed = Math.max(0, performance.now() - startedAtRef.current);
      setBreathState(getBreathPhase(elapsed));
    }, 100);
  }, [ensureAudioContext, playCueForPhase, preloadTtsCues, stopBreathing]);

  const toggleBreathing = useCallback(() => {
    if (isBreathingRef.current) {
      stopBreathing();
    } else {
      startBreathing();
    }
  }, [startBreathing, stopBreathing]);

  // If user switches language during breathing, preload new language cues
  useEffect(() => {
    if (isBreathingRef.current) {
      preloadTtsCues(language || 'en');
    }
  }, [language, preloadTtsCues]);

  useEffect(() => {
    return () => {
      stopBreathing();
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        audioCtxRef.current.close().catch(() => {});
      }
      audioCtxRef.current = null;
    };
  }, [stopBreathing]);

  const getBreathingAudioLevels = useCallback(() => {
    let output = 0;
    let low = 0;
    let midHigh = 0;

    if (activeSourceRef.current && analyserRef.current && timeBufRef.current) {
      const analyser = analyserRef.current;
      const buf = timeBufRef.current;
      const freqBuf = freqBufRef.current;

      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      output = Math.min(1, Math.sqrt(sum / buf.length) * 4.5);

      if (freqBuf) {
        analyser.getByteFrequencyData(freqBuf);
        let lowSum = 0;
        const lowEnd = Math.min(8, freqBuf.length);
        for (let i = 1; i < lowEnd; i++) lowSum += freqBuf[i];
        low = lowEnd > 1 ? Math.min(1, (lowSum / ((lowEnd - 1) * 255)) * 1.9) : output;

        let midSum = 0;
        const midStart = 8;
        const midEnd = Math.min(39, freqBuf.length);
        for (let i = midStart; i < midEnd; i++) midSum += freqBuf[i];
        midHigh = midEnd > midStart ? Math.min(1, (midSum / ((midEnd - midStart) * 255)) * 2.4) : output;
      }
    } else if (synthSpeakingRef.current) {
      output = 0.28;
      low = 0.26;
      midHigh = 0.22;
    }

    return { input: 0, output, low, midHigh };
  }, []);

  return {
    isBreathing,
    startedAt,
    breathState,
    startBreathing,
    stopBreathing,
    toggleBreathing,
    getBreathingAudioLevels,
  };
}
