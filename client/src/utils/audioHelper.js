// audioHelper.js
// Utility functions for PCM audio conversion, base64 encoding/decoding, and Web Audio playback

/**
 * Converts Uint8Array bytes to Base64 string
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function encode(bytes) {
  let binary = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Converts Base64 string back to Uint8Array
 * @param {string} base64
 * @returns {Uint8Array}
 */
export function decode(base64) {
  const binaryString = atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

/**
 * Synchronously converts raw 16-bit Linear PCM bytes into a Web Audio AudioBuffer.
 * @param {Uint8Array} data
 * @param {AudioContext} ctx
 * @param {number} sampleRate
 * @param {number} numChannels
 * @returns {AudioBuffer}
 */
export function decodeAudioDataSync(
  data,
  ctx,
  sampleRate = 24000,
  numChannels = 1
) {
  const alignedBuffer = data.buffer.slice(
    data.byteOffset,
    data.byteOffset + data.byteLength
  );
  const dataInt16 = new Int16Array(alignedBuffer);
  const frameCount = dataInt16.length / numChannels;
  const buffer = ctx.createBuffer(numChannels, frameCount, sampleRate);

  for (let channel = 0; channel < numChannels; channel++) {
    const channelData = buffer.getChannelData(channel);
    for (let i = 0; i < frameCount; i++) {
      channelData[i] = dataInt16[i * numChannels + channel] / 32768.0;
    }
  }
  return buffer;
}

/**
 * Converts raw 16-bit Linear PCM bytes into Web Audio API AudioBuffer for playback
 * @param {Uint8Array} data
 * @param {AudioContext} ctx
 * @param {number} sampleRate
 * @param {number} numChannels
 * @returns {Promise<AudioBuffer>}
 */
export async function decodeAudioData(
  data,
  ctx,
  sampleRate = 24000,
  numChannels = 1
) {
  return decodeAudioDataSync(data, ctx, sampleRate, numChannels);
}

/**
 * Converts Float32Array channel data from microphone to 16-bit PCM Uint8Array
 * @param {Float32Array} float32Array
 * @returns {Uint8Array}
 */
export function floatTo16BitPCM(float32Array) {
  const int16 = new Int16Array(float32Array.length);
  for (let i = 0; i < float32Array.length; i++) {
    const s = Math.max(-1, Math.min(1, float32Array[i]));
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return new Uint8Array(int16.buffer);
}

/**
 * Calculate RMS volume level from Float32Array (0 - 100)
 * @param {Float32Array} buffer
 * @returns {number}
 */
export function calculateRMS(buffer) {
  let sum = 0;
  for (let i = 0; i < buffer.length; i++) {
    sum += buffer[i] * buffer[i];
  }
  const rms = Math.sqrt(sum / buffer.length);
  return Math.min(100, Math.round(rms * 100));
}

/**
 * Preferred microphone constraints with browser noise suppression & AEC.
 */
export const VOICE_MEDIA_CONSTRAINTS = {
  audio: {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  },
};

/**
 * Builds a Web Audio filter chain that strips sub-100Hz hum/rumble from voice
 * output and isolates the 250Hz–3500Hz human speech band for VAD measurement.
 */
export function createSpeechBandChain(audioCtx, stream) {
  const source = audioCtx.createMediaStreamSource(stream);

  const voiceHighPass = audioCtx.createBiquadFilter();
  voiceHighPass.type = 'highpass';
  voiceHighPass.frequency.value = 100;
  voiceHighPass.Q.value = 0.707;

  const vadHighPass = audioCtx.createBiquadFilter();
  vadHighPass.type = 'highpass';
  vadHighPass.frequency.value = 250;
  vadHighPass.Q.value = 0.707;

  const vadLowPass = audioCtx.createBiquadFilter();
  vadLowPass.type = 'lowpass';
  vadLowPass.frequency.value = 3500;
  vadLowPass.Q.value = 0.707;

  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0.15;

  source.connect(voiceHighPass);
  voiceHighPass.connect(vadHighPass);
  vadHighPass.connect(vadLowPass);
  vadLowPass.connect(analyser);

  const timeDomainBuf = new Float32Array(analyser.fftSize);

  const getSpeechRms = () => {
    analyser.getFloatTimeDomainData(timeDomainBuf);
    let sum = 0;
    for (let i = 0; i < timeDomainBuf.length; i++) {
      const s = timeDomainBuf[i];
      sum += s * s;
    }
    return Math.sqrt(sum / timeDomainBuf.length);
  };

  return { source, voiceHighPass, analyser, getSpeechRms };
}

/**
 * Adaptive Voice Activity Detector (VAD) with noise-floor learning,
 * hysteresis, onset debounce (ignores short clicks/taps), and silence tail.
 */
export function createAdaptiveVad(options = {}) {
  const {
    minStartRms = 0.018,
    minContinueRms = 0.011,
    noiseMultiplier = 2.6,
    continueMultiplier = 1.7,
    maxNoiseFloor = 0.045,
    onsetMs = 150,
    silenceMs = 850,
    bargeInMultiplier = 1.6,
    bargeInOnsetMs = 240,
    calibrationMs = 450,
  } = options;

  let noiseFloor = 0.008;
  let state = 'idle'; // 'idle' | 'onset' | 'speaking'
  let onsetStart = 0;
  let lastSpeechAt = 0;
  let calibratedUntil = null;

  return {
    reset() {
      noiseFloor = 0.008;
      state = 'idle';
      onsetStart = 0;
      lastSpeechAt = 0;
      calibratedUntil = null;
    },

    process(rms, now, { isAiSpeaking = false } = {}) {
      if (calibratedUntil === null) {
        calibratedUntil = now + calibrationMs;
      }

      const effectiveNoise = Math.min(noiseFloor, maxNoiseFloor);
      const baseStart = Math.max(minStartRms, effectiveNoise * noiseMultiplier);
      const startThreshold = isAiSpeaking ? baseStart * bargeInMultiplier : baseStart;
      const continueThreshold = Math.max(minContinueRms, effectiveNoise * continueMultiplier);
      const requiredOnset = isAiSpeaking ? bargeInOnsetMs : onsetMs;

      if (state === 'idle') {
        if (rms >= startThreshold) {
          state = 'onset';
          onsetStart = now;
          return { event: 'onset', isSpeechActive: false, noiseFloor, startThreshold };
        }

        // Adapt noise floor while silent (skip updating from AI speaker bleed)
        if (!isAiSpeaking) {
          const alpha = now < calibratedUntil ? 0.18 : 0.03;
          noiseFloor = noiseFloor * (1 - alpha) + rms * alpha;
        }
        return { event: 'silence', isSpeechActive: false, noiseFloor, startThreshold };
      }

      if (state === 'onset') {
        if (rms >= continueThreshold) {
          if (now - onsetStart >= requiredOnset) {
            state = 'speaking';
            lastSpeechAt = now;
            return { event: 'speech_start', isSpeechActive: true, noiseFloor, startThreshold };
          }
          return { event: 'onset', isSpeechActive: false, noiseFloor, startThreshold };
        }
        state = 'idle';
        return { event: 'silence', isSpeechActive: false, noiseFloor, startThreshold };
      }

      // state === 'speaking'
      if (rms >= continueThreshold) {
        lastSpeechAt = now;
        return { event: 'speech', isSpeechActive: true, noiseFloor, startThreshold };
      }

      if (now - lastSpeechAt >= silenceMs) {
        state = 'idle';
        return { event: 'speech_end', isSpeechActive: false, noiseFloor, startThreshold };
      }

      return { event: 'speech_tail', isSpeechActive: true, noiseFloor, startThreshold };
    },
  };
}
