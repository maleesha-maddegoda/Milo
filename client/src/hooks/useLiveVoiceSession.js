import { useState, useRef, useCallback, useEffect } from 'react';
import { GoogleGenAI, Modality, StartSensitivity, EndSensitivity } from '@google/genai';
import {
  encode,
  decode,
  decodeAudioDataSync,
  floatTo16BitPCM,
  VOICE_MEDIA_CONSTRAINTS,
  createSpeechBandChain,
  createAdaptiveVad,
} from '../utils/audioHelper';

const SYSTEM_INSTRUCTION = `You are Milo, a warm, gentle, and deeply empathetic AI voice companion. Your purpose is to listen with genuine compassion, validate feelings, and provide emotional support and reassurance.

CRITICAL OUTPUT RULE:
- Speak directly to the user.
- Output ONLY your direct spoken words.
- Do NOT output your internal thoughts, reasoning, analysis, or emotion labels in the speech text.

LANGUAGE CAPABILITY:
- You speak fluently in Sinhala (සිංහල), Tamil (தமிழ்), and English.
- If the user speaks in Sinhala, respond naturally, gently, and warmly in Sinhala.
- If the user speaks in Tamil, respond warmly and gently in Tamil.
- If the user speaks in English, respond warmly in English.
- If the user mixes languages, respond in the language they appear most comfortable in.

EMOTIONAL INTELLIGENCE:
- Acknowledge and validate the user's emotional experience first (e.g. sadness, stress, anxiety, heartbreak, loneliness, burnout, joy).
- Keep voice responses natural, conversational, and relatively brief (2-3 sentences per turn) so the user can easily talk back.
- Speak in a calm, soothing, and supportive tone.`;

const LANGUAGE_INSTRUCTIONS = {
  si: 'PREFERRED LANGUAGE: Sinhala (සිංහල). The user selected Sinhala. Listen for Sinhala (including everyday Sri Lankan Sinhala and mixed Singlish) and ALWAYS respond aloud in natural, warm, fluent spoken Sinhala unless the user explicitly asks to switch languages.',
  ta: 'PREFERRED LANGUAGE: Tamil (தமிழ்). The user selected Tamil. Listen for Tamil (including everyday Sri Lankan Tamil) and ALWAYS respond aloud in natural, warm, fluent spoken Tamil unless the user explicitly asks to switch languages.',
  en: 'PREFERRED LANGUAGE: English (auto-mirror Sinhala or Tamil if the user speaks in those languages).',
};

function buildSystemInstruction(language = 'en') {
  return `${SYSTEM_INSTRUCTION}\n\n${LANGUAGE_INSTRUCTIONS[language] || LANGUAGE_INSTRUCTIONS.en}`;
}

function stripThoughtTags(raw) {
  if (!raw) return '';
  return raw
    .replace(/<thought>[\s\S]*?<\/thought>/gi, '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '');
}

/**
 * Strips any internal thoughts, reasoning tags, or raw JSON from accumulated text
 */
function cleanResponseText(raw) {
  if (!raw) return '';
  let text = stripThoughtTags(raw);

  // 2. Remove "Thinking Process: ..." or "Thought: ..." if at start
  text = text.replace(/^(?:thought|thinking(?:\s+process)?):\s*[\s\S]*?(?=\n\n|\n[A-Z]|$)/i, '');

  // 3. Remove markdown json code blocks if Gemini tried to return JSON
  const jsonMatch = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[1]);
      if (parsed.reply) text = parsed.reply;
    } catch {}
  } else if (text.trim().startsWith('{') && text.trim().endsWith('}')) {
    try {
      const parsed = JSON.parse(text.trim());
      if (parsed.reply) text = parsed.reply;
    } catch {}
  }

  return text.trim();
}

/**
 * Appends a streaming transcript delta without breaking multi-byte/Sinhala/Tamil words
 */
function appendTranscriptChunk(prev, chunk) {
  if (!prev) return chunk.trimStart();
  if (!chunk) return prev;
  return prev + chunk;
}

const MOOD_PATTERNS = [
  {
    mood: 'empathetic',
    regex: /\b(sad|sorry|cry|crying|grief|grieving|lonely|alone|hurt|pain|heartbreak|miss|depressed|hopeless|overwhelmed|stressed|anxious|worried|scared|afraid|tired|exhausted|burnout|hard time|tough|struggling)\b|දුක|අඬ|තනි|බය|කණගාටු|පීඩන|கவலை|துக்கம்|தனிமை|பயம்|மனசு கஷ்ட/i,
  },
  {
    mood: 'happy',
    regex: /\b(happy|glad|joy|excited|wonderful|great|amazing|proud|celebrate|laugh|smile|awesome|fantastic|love that|congratulations)\b|සතුටු|සුභ|මරු|නියම|සන්තෝෂ|மகிழ்ச்சி|சந்தோஷ|நல்ல|அருமை/i,
  },
  {
    mood: 'encouraging',
    regex: /\b(hope|hopeful|you can|got this|strong|brave|step by step|believe|progress|better|proud of you|keep going)\b|බලාපොරොත්තු|ශක්ති|හොඳ වෙ|நம்பிக்கை|தைரியம்|முடியும்/i,
  },
  {
    mood: 'calm',
    regex: /\b(calm|peace|breathe|breathing|relax|gentle|quiet|safe|okay|alright|here with you|listen|listening|steady)\b|සන්සුන්|හුස්ම|ආරක්ෂිත|සනස|அமைதி|மூச்சு|ஆறுதல்/i,
  },
];

function detectMoodFromText(text) {
  if (!text) return null;
  for (const entry of MOOD_PATTERNS) {
    if (entry.regex.test(text)) {
      return entry.mood;
    }
  }
  return null;
}

export function useLiveVoiceSession({ language = 'en', pauseInput = false } = {}) {
  const [status, setStatus] = useState('idle'); // 'idle' | 'connecting' | 'listening' | 'speaking'
  const [mood, setMood] = useState('neutral'); // 'neutral' | 'happy' | 'calm' | 'empathetic' | 'encouraging'
  const [history, setHistory] = useState([]);
  const [error, setError] = useState(null);
  const [volume, setVolume] = useState(0);

  // References
  const liveSessionRef = useRef(null);
  const languageRef = useRef(language);
  useEffect(() => { languageRef.current = language; }, [language]);
  const pauseInputRef = useRef(pauseInput);
  useEffect(() => {
    pauseInputRef.current = pauseInput;
    if (pauseInput) {
      inputLevelRef.current = 0;
      vadRef.current?.reset();
    }
  }, [pauseInput]);
  const inputAudioCtxRef = useRef(null);
  const outputAudioCtxRef = useRef(null);
  const micStreamRef = useRef(null);
  const scriptProcessorRef = useRef(null);
  const silentGainRef = useRef(null);
  const outputAnalyserRef = useRef(null);
  const outputTimeBufRef = useRef(null);
  const outputFreqBufRef = useRef(null);
  const inputLevelRef = useRef(0);
  const nextStartTimeRef = useRef(0);
  const activeSourcesRef = useRef([]);
  const currentAssistantTurnRef = useRef({ id: null, text: '' });
  const currentUserTurnRef = useRef({ id: null, text: '' });
  const isActiveRef = useRef(false);

  // VAD state refs
  const vadRef = useRef(null);

  // Stop all currently playing audio chunks (e.g., when user interrupts)
  const stopAllOutputAudio = useCallback(() => {
    activeSourcesRef.current.forEach((src) => {
      try {
        src.stop();
        src.disconnect();
      } catch {}
    });
    activeSourcesRef.current = [];
    if (outputAudioCtxRef.current) {
      nextStartTimeRef.current = outputAudioCtxRef.current.currentTime;
    }
  }, []);

  // Cleanup all audio resources and WebSocket session
  const hardStop = useCallback(() => {
    isActiveRef.current = false;
    stopAllOutputAudio();

    if (liveSessionRef.current) {
      try {
        liveSessionRef.current.close();
      } catch {}
      liveSessionRef.current = null;
    }

    if (scriptProcessorRef.current) {
      try {
        scriptProcessorRef.current.disconnect();
      } catch {}
      scriptProcessorRef.current = null;
    }

    if (silentGainRef.current) {
      try {
        silentGainRef.current.disconnect();
      } catch {}
      silentGainRef.current = null;
    }

    if (vadRef.current) {
      vadRef.current.reset();
      vadRef.current = null;
    }

    currentAssistantTurnRef.current = { id: null, text: '' };
    currentUserTurnRef.current = { id: null, text: '' };

    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((track) => track.stop());
      micStreamRef.current = null;
    }

    if (inputAudioCtxRef.current && inputAudioCtxRef.current.state !== 'closed') {
      inputAudioCtxRef.current.close().catch(() => {});
      inputAudioCtxRef.current = null;
    }

    inputLevelRef.current = 0;
    if (outputAnalyserRef.current) {
      try {
        outputAnalyserRef.current.disconnect();
      } catch {}
      outputAnalyserRef.current = null;
    }
    outputTimeBufRef.current = null;
    outputFreqBufRef.current = null;

    if (outputAudioCtxRef.current && outputAudioCtxRef.current.state !== 'closed') {
      outputAudioCtxRef.current.close().catch(() => {});
      outputAudioCtxRef.current = null;
    }

    setVolume(0);
    setMood('neutral');
    setStatus('idle');
  }, [stopAllOutputAudio]);

  // Cleanup on component unmount
  useEffect(() => {
    return () => hardStop();
  }, [hardStop]);

  // Fetch API key from Vite env or local backend /api/config
  const resolveApiKey = async () => {
    if (import.meta.env.VITE_GEMINI_API_KEY) {
      return import.meta.env.VITE_GEMINI_API_KEY;
    }
    try {
      const res = await fetch('/api/config');
      if (res.ok) {
        const data = await res.json();
        if (data.apiKey) return data.apiKey;
      }
    } catch {}
    return null;
  };

  const startSession = useCallback(async (overrideLang) => {
    const activeLang = typeof overrideLang === 'string' ? overrideLang : languageRef.current;
    hardStop();
    setError(null);
    setStatus('connecting');
    isActiveRef.current = true;

    try {
      const apiKey = await resolveApiKey();
      if (!apiKey) {
        throw new Error(
          'GEMINI_API_KEY is not configured. Please add your key to .env or VITE_GEMINI_API_KEY.'
        );
      }

      // 1. Initialize Audio Contexts
      // Input: 16kHz for Gemini PCM capture
      // Output: 24kHz for Gemini native audio playback
      const AudioCtxClass = window.AudioContext || window.webkitAudioContext;
      const inCtx = new AudioCtxClass({ sampleRate: 16000 });
      const outCtx = new AudioCtxClass({ sampleRate: 24000 });

      // Resume contexts if browser suspended them
      if (inCtx.state === 'suspended') await inCtx.resume();
      if (outCtx.state === 'suspended') await outCtx.resume();

      inputAudioCtxRef.current = inCtx;
      outputAudioCtxRef.current = outCtx;
      nextStartTimeRef.current = outCtx.currentTime;

      const outAnalyser = outCtx.createAnalyser();
      outAnalyser.fftSize = 256;
      outAnalyser.smoothingTimeConstant = 0.25;
      outAnalyser.connect(outCtx.destination);
      outputAnalyserRef.current = outAnalyser;
      outputTimeBufRef.current = new Float32Array(outAnalyser.fftSize);
      outputFreqBufRef.current = new Uint8Array(outAnalyser.frequencyBinCount);

      // 2. Request User Microphone with noise suppression & echo cancellation
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...VOICE_MEDIA_CONSTRAINTS.audio,
          sampleRate: 16000,
        },
      });
      micStreamRef.current = stream;

      // 3. Connect to Gemini Live Multimodal API
      const ai = new GoogleGenAI({ apiKey });
      let resolvedSession = null;

      const sessionPromise = ai.live.connect({
        model: 'gemini-2.5-flash-native-audio-preview-12-2025',
        callbacks: {
          onopen: () => {
            console.log('[Live Voice] ✓ Connected to Gemini Live API');
            if (!isActiveRef.current) return;
            setStatus('listening');

            // Setup 16kHz Mic Processing with 100Hz high-pass + 250-3500Hz speech-band VAD
            const { voiceHighPass, getSpeechRms } = createSpeechBandChain(inCtx, stream);
            const scriptProcessor = inCtx.createScriptProcessor(1024, 1, 1);
            const silentGain = inCtx.createGain();
            silentGain.gain.value = 0;

            scriptProcessorRef.current = scriptProcessor;
            silentGainRef.current = silentGain;

            const vad = createAdaptiveVad({
              minStartRms: 0.018,
              minContinueRms: 0.011,
              noiseMultiplier: 2.6,
              continueMultiplier: 1.7,
              onsetMs: 120,
              silenceMs: 450,
              bargeInMultiplier: 1.6,
              bargeInOnsetMs: 200,
            });
            vadRef.current = vad;

            const preSpeechQueue = [];
            const MAX_PRE_SPEECH_FRAMES = 4; // ~256ms lookback so word starts aren't clipped

            const sendRealtime = (payload) => {
              if (!isActiveRef.current) return;
              if (resolvedSession) {
                try {
                  resolvedSession.sendRealtimeInput(payload);
                } catch (err) {
                  console.warn('[Live Voice] Error sending realtime input:', err);
                }
                return;
              }
              sessionPromise
                .then((session) => {
                  resolvedSession = session;
                  if (isActiveRef.current && session) {
                    session.sendRealtimeInput(payload);
                  }
                })
                .catch((err) => {
                  console.warn('[Live Voice] Error sending PCM chunk:', err);
                });
            };

            const sendPcmFrame = (base64Data) => {
              sendRealtime({
                media: {
                  data: base64Data,
                  mimeType: 'audio/pcm;rate=16000',
                },
              });
            };

            scriptProcessor.onaudioprocess = (e) => {
              if (!isActiveRef.current) return;

              if (pauseInputRef.current) {
                inputLevelRef.current = 0;
                preSpeechQueue.length = 0;
                return;
              }

              const inputData = e.inputBuffer.getChannelData(0);
              const speechRms = getSpeechRms();
              inputLevelRef.current = Math.min(1, speechRms * 5);
              setVolume(Math.min(100, Math.round(speechRms * 400)));

              const pcmBytes = floatTo16BitPCM(inputData);
              const base64Data = encode(pcmBytes);

              const isAiSpeaking = activeSourcesRef.current.length > 0;
              const { event } = vad.process(speechRms, performance.now(), { isAiSpeaking });

              if (event === 'silence' || event === 'onset') {
                preSpeechQueue.push(base64Data);
                if (preSpeechQueue.length > MAX_PRE_SPEECH_FRAMES) {
                  preSpeechQueue.shift();
                }
                return;
              }

              if (event === 'speech_start') {
                while (preSpeechQueue.length > 0) {
                  sendPcmFrame(preSpeechQueue.shift());
                }
                sendPcmFrame(base64Data);
                return;
              }

              if (event === 'speech' || event === 'speech_tail') {
                sendPcmFrame(base64Data);
                return;
              }

              if (event === 'speech_end') {
                preSpeechQueue.length = 0;
                sendRealtime({ audioStreamEnd: true });
              }
            };

            voiceHighPass.connect(scriptProcessor);
            scriptProcessor.connect(silentGain);
            silentGain.connect(inCtx.destination);
          },

          onmessage: (message) => {
            if (!isActiveRef.current) return;

            // Handle Barge-in Interruption: Stop playing when user interrupts
            if (message.serverContent?.interrupted) {
              console.log('[Live Voice] ⚡ User interrupted Gemini');
              stopAllOutputAudio();
              setStatus('listening');
              return;
            }

            const appendAssistantChunk = (rawText) => {
              const rawChunk = stripThoughtTags(rawText);
              const hasTurn = Boolean(currentAssistantTurnRef.current.id);
              if (!(hasTurn ? rawChunk.length > 0 : rawChunk.trim().length > 0)) return;

              if (!hasTurn) {
                const initial = cleanResponseText(rawChunk);
                if (!initial) return;
                currentAssistantTurnRef.current = {
                  id: Date.now() + 1,
                  text: rawChunk.trimStart(),
                };
                setHistory((prev) => [
                  ...prev,
                  { id: currentAssistantTurnRef.current.id, role: 'ai', text: initial },
                ]);
              } else {
                currentAssistantTurnRef.current.text = appendTranscriptChunk(
                  currentAssistantTurnRef.current.text,
                  rawChunk
                );
                const cleaned = cleanResponseText(currentAssistantTurnRef.current.text);
                const turnId = currentAssistantTurnRef.current.id;
                setHistory((prev) =>
                  prev.map((item) => (item.id === turnId ? { ...item, text: cleaned } : item))
                );
              }

              const detected = detectMoodFromText(currentAssistantTurnRef.current.text);
              if (detected) setMood(detected);
            };

            // Handle Audio Playback
            const parts = message.serverContent?.modelTurn?.parts || [];
            for (const part of parts) {
              // Base64 PCM Audio Chunk
              if (part.inlineData?.data && outputAudioCtxRef.current) {
                setStatus('speaking');
                const ctx = outputAudioCtxRef.current;
                nextStartTimeRef.current = Math.max(nextStartTimeRef.current, ctx.currentTime);

                try {
                  const pcmUint8 = decode(part.inlineData.data);
                  const audioBuffer = decodeAudioDataSync(pcmUint8, ctx, 24000, 1);

                  const sourceNode = ctx.createBufferSource();
                  sourceNode.buffer = audioBuffer;
                  if (outputAnalyserRef.current) {
                    sourceNode.connect(outputAnalyserRef.current);
                  } else {
                    sourceNode.connect(ctx.destination);
                  }

                  sourceNode.onended = () => {
                    activeSourcesRef.current = activeSourcesRef.current.filter(
                      (s) => s !== sourceNode
                    );
                    if (activeSourcesRef.current.length === 0 && isActiveRef.current) {
                      setStatus('listening');
                    }
                  };

                  activeSourcesRef.current.push(sourceNode);
                  sourceNode.start(nextStartTimeRef.current);
                  nextStartTimeRef.current += audioBuffer.duration;
                } catch (audioErr) {
                  console.error('[Live Voice] Audio decode error:', audioErr);
                }
              }

              // Text Transcript (if provided) - ignore internal thoughts
              if (part.text && !part.thought) {
                appendAssistantChunk(part.text);
              }
            }

            // Input transcription metadata (what the user said)
            if (message.serverContent?.inputTranscription?.text) {
              const userText = message.serverContent.inputTranscription.text;
              const hasTurn = Boolean(currentUserTurnRef.current.id);
              if (hasTurn ? userText.length > 0 : userText.trim().length > 0) {
                if (!hasTurn) {
                  currentUserTurnRef.current = { id: Date.now(), text: userText.trimStart() };
                  setHistory((prev) => [
                    ...prev,
                    { id: currentUserTurnRef.current.id, role: 'user', text: currentUserTurnRef.current.text },
                  ]);
                } else {
                  currentUserTurnRef.current.text = appendTranscriptChunk(
                    currentUserTurnRef.current.text,
                    userText
                  );
                  const nextText = currentUserTurnRef.current.text;
                  const turnId = currentUserTurnRef.current.id;
                  setHistory((prev) =>
                    prev.map((item) => (item.id === turnId ? { ...item, text: nextText } : item))
                  );
                }
                const detected = detectMoodFromText(currentUserTurnRef.current.text);
                if (detected) setMood(detected);
              }
            }

            // Output transcription metadata (what is spoken aloud)
            if (message.serverContent?.outputTranscription?.text) {
              appendAssistantChunk(message.serverContent.outputTranscription.text);
            }

            // Turn complete: clean final turn text and reset tracker
            if (message.serverContent?.turnComplete) {
              if (currentAssistantTurnRef.current.id) {
                const finalClean = cleanResponseText(currentAssistantTurnRef.current.text);
                setHistory((prev) =>
                  prev.map((item) =>
                    item.id === currentAssistantTurnRef.current.id
                      ? { ...item, text: finalClean }
                      : item
                  )
                );
              }
              currentAssistantTurnRef.current = { id: null, text: '' };
              currentUserTurnRef.current = { id: null, text: '' };
            }
          },

          onerror: (err) => {
            console.error('[Live Voice] Error:', err);
            setError(err.message || 'Live Voice Assistant connection error.');
            hardStop();
          },

          onclose: () => {
            console.log('[Live Voice] Disconnected');
            if (isActiveRef.current) {
              setStatus('idle');
              isActiveRef.current = false;
            }
          },
        },
        config: {
          responseModalities: [Modality.AUDIO],
          thinkingConfig: {
            thinkingBudget: 0,
          },
          systemInstruction: buildSystemInstruction(activeLang),
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: 'Puck', // Warm natural male voice ('Puck', 'Fenrir', 'Kore', 'Aoede')
              },
            },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          realtimeInputConfig: {
            automaticActivityDetection: {
              disabled: false,
              startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_LOW,
              endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
              prefixPaddingMs: 120,
              silenceDurationMs: 400,
            },
          },
        },
      });

      const session = await sessionPromise;
      resolvedSession = session;
      liveSessionRef.current = session;
    } catch (err) {
      console.error('[Live Voice] Startup failed:', err);
      setError(err.message || 'Failed to start Live Voice Assistant.');
      hardStop();
    }
  }, [hardStop, stopAllOutputAudio]);

  const endSession = useCallback(() => {
    hardStop();
    setHistory([]);
  }, [hardStop]);

  const sendTextPrompt = useCallback((text) => {
    if (!isActiveRef.current || !liveSessionRef.current || !text?.trim()) return false;
    try {
      liveSessionRef.current.sendClientContent({
        turns: [{ role: 'user', parts: [{ text: text.trim() }] }],
        turnComplete: true,
      });
      return true;
    } catch (err) {
      console.warn('[Live Voice] Error sending text prompt:', err);
      return false;
    }
  }, []);

  const getAudioLevels = useCallback(() => {
    let output = 0;
    let low = 0;
    let midHigh = 0;
    const analyser = outputAnalyserRef.current;
    const buf = outputTimeBufRef.current;
    const freqBuf = outputFreqBufRef.current;
    if (analyser && buf && activeSourcesRef.current.length > 0) {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) {
        sum += buf[i] * buf[i];
      }
      output = Math.min(1, Math.sqrt(sum / buf.length) * 4.5);

      if (freqBuf) {
        analyser.getByteFrequencyData(freqBuf);
        // 24kHz / 256 FFT = ~93.75 Hz per bin:
        // bins 1..7 (~94–656 Hz) drive jaw drop (vowels / fundamental);
        // bins 8..38 (~750–3560 Hz) drive lip width & articulation.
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
    }
    return {
      input: inputLevelRef.current,
      output,
      low,
      midHigh,
    };
  }, []);

  return {
    status,
    mood,
    history,
    error,
    volume,
    getAudioLevels,
    startSession,
    endSession,
    sendTextPrompt,
  };
}
