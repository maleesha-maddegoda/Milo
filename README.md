<div align="center">

# Milo — 3D AI Voice Companion

<p align="center">
  <strong>A real-time, glowing 3D holographic AI voice companion powered by React, Three.js, and the Google Gemini Live API.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/React-18.3-61DAFB?style=for-the-badge&logo=react&logoColor=black" alt="React 18" />
  <img src="https://img.shields.io/badge/Three.js-0.187-000000?style=for-the-badge&logo=threedotjs&logoColor=white" alt="Three.js" />
  <img src="https://img.shields.io/badge/Vite-5.4-646CFF?style=for-the-badge&logo=vite&logoColor=white" alt="Vite 5" />
  <img src="https://img.shields.io/badge/Node.js-Express-339933?style=for-the-badge&logo=node.js&logoColor=white" alt="Node.js Express" />
  <img src="https://img.shields.io/badge/Gemini_Live-Native_Audio-4285F4?style=for-the-badge&logo=google&logoColor=white" alt="Google Gemini Live" />
  <img src="https://img.shields.io/badge/Languages-EN%20%7C%20SI%20%7C%20TA-00e676?style=for-the-badge" alt="Trilingual EN SI TA" />
</p>

<p align="center">
  <em>Hands-free, empathetic voice conversations with real-time 3D lip-sync and native trilingual fluency in English, Sinhala, and Tamil.</em>
</p>

</div>

---

## Overview

**Milo** is a low-latency multimodal voice companion built around an interactive, emerald-lit 3D holographic avatar. Instead of turn-based text boxes, Milo streams 16 kHz microphone audio directly over WebSockets to **Gemini Live** (`gemini-2.5-flash-native-audio-preview-12-2025`), receives 24 kHz native speech audio in real time, and animates a sculpted Three.js face with audio-driven jaw/lip sync, blinking, and barge-in interruption support.

---

## Key Features

- **3D Holographic Avatar (`GlowingFace3D`)** — Real-time Three.js sculpted head with glowing cyber-emerald lighting, dynamic jaw weights, Catmull-Rom lip geometry, blinking, and audio-level reactivity across `idle`, `connecting`, `listening`, and `speaking` states.
- **Ultra-Low-Latency Voice Streaming** — Connects directly to the Gemini Live WebSocket API with `thinkingBudget: 0` disabled reasoning overhead and synchronous 24 kHz PCM decoding for near-instant spoken replies.
- **Noise-Filtered Adaptive VAD & Barge-In** — Isolates the `250 Hz – 3500 Hz` human speech band behind a `100 Hz` high-pass filter, continuously adapts to background room noise, buffers pre-speech frames so opening syllables aren't clipped, and supports natural mid-sentence interruption.
- **Trilingual Native Fluency** — Instant top-bar switcher between **English (`EN`)**, **Sinhala (`සිංහල`)**, and **Tamil (`தமிழ்`)**, with cultural awareness for colloquial Sri Lankan phrasing and automatic language mirroring.
- **Zero-Retention Privacy** — Conversations live strictly in ephemeral browser memory during an active session; no chat transcripts or audio recordings are persisted to disk or a database.
- **REST Fallback API** — Express backend provides `/api/config` key resolution plus `/api/chat`, `/api/chat/text`, and `/api/chat/tts` endpoints with automatic Gemini model fallback.

---

## Architecture

```
  Microphone (16 kHz)
         │
         ▼
  Web Audio Filter Chain (100 Hz HPF + 250–3500 Hz Speech Band)
         │
         ▼
  Adaptive VAD + Pre-Speech Buffer ──► Gemini Live WebSocket
         ▲                             (gemini-2.5-flash-native-audio-preview-12-2025)
         │                                    │
    Barge-In Detection                        ▼ (24 kHz PCM Audio)
         │                             Synchronous AudioBuffer Playback
         └──────────────────────────┬─────────┘
                                    ▼
                        Three.js Holographic Face
                     (Lip-Sync, Jaw Motion & Glow)
```

---

## Tech Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 18, Vite 5, Three.js, Custom CSS3 |
| **Audio & Voice** | Web Audio API (`AudioContext`, `BiquadFilterNode`, `AnalyserNode`), 16-bit Linear PCM (16 kHz in / 24 kHz out), Adaptive VAD |
| **AI & Streaming** | `@google/genai` SDK, Gemini Live Multimodal API, Gemini 2.5 Flash / TTS fallback chain |
| **Backend** | Node.js, Express 4, Multer (in-memory upload), CORS, Dotenv |

---

## Getting Started

### Prerequisites

- **Node.js** v18 or higher ([nodejs.org](https://nodejs.org/))
- A **Google Gemini API Key** from [Google AI Studio](https://aistudio.google.com/app/apikey)

### 1. Clone the Repository

```bash
git clone https://github.com/maleesha-maddegoda/Milo.git
cd Milo
```

### 2. Configure Environment Variables

Create a `.env` file in the project root from `.env.example`:

```bash
# macOS / Linux
cp .env.example .env

# Windows (PowerShell)
Copy-Item .env.example .env
```

Update `.env` with your Gemini API key:

```env
GEMINI_API_KEY=your_gemini_api_key_here
PORT=3001
```

### 3. Start the Backend Server

```bash
cd server
npm install
npm run dev
```

> Backend runs at `http://localhost:3001` (exposes `/api/health`, `/api/config`, and `/api/chat/*`).

### 4. Start the Frontend Client

In a separate terminal:

```bash
cd client
npm install
npm run dev
```

> Open **`http://localhost:5173`** in your browser, allow microphone access, select `EN`, `සිංහල`, or `தமிழ்`, and tap the mic button to start talking to Milo.

---

## Trilingual Support

| Language | Selector | Capabilities |
|---|---|---|
| **English** | `EN` | Empathetic voice companion; auto-mirrors if you switch to Sinhala or Tamil |
| **සිංහල (Sinhala)** | `සිංහල` | Understands natural & colloquial Sri Lankan Sinhala / Singlish and replies aloud in warm Sinhala |
| **தமிழ் (Tamil)** | `தமிழ்` | Understands natural & colloquial Sri Lankan Tamil and replies aloud in warm Tamil |

---

## Project Structure

```text
Milo/
├── client/                              # React + Vite + Three.js frontend
│   ├── public/                          # Static visual assets
│   ├── src/
│   │   ├── components/
│   │   │   ├── GlowingFace3D.jsx        # Sculpted 3D holographic head & lip-sync renderer
│   │   │   ├── ChatHistory.jsx          # Optional transcript history component
│   │   │   ├── EmotionBadge.jsx         # Emotion tag badge component
│   │   │   ├── MicButton.jsx            # Microphone trigger button
│   │   │   └── WaveAnimation.jsx        # Audio waveform visual component
│   │   ├── hooks/
│   │   │   ├── useLiveVoiceSession.js   # Active Gemini Live WebSocket & audio loop
│   │   │   ├── useChatSession.js        # Turn-based voice/text + Gemini TTS hook
│   │   │   └── useContinuousSession.js  # Continuous REST voice loop hook
│   │   ├── utils/
│   │   │   └── audioHelper.js           # PCM encode/decode, speech-band filter & adaptive VAD
│   │   ├── App.jsx                      # Main stage, brand header, language switch & mic dock
│   │   ├── index.css                    # Cyber-emerald dark UI & animations
│   │   └── main.jsx                     # React entry point
│   ├── index.html
│   └── vite.config.js                   # Vite dev server with /api proxy to :3001
├── server/                              # Express API server
│   ├── routes/
│   │   └── chat.js                      # /api/chat, /api/chat/text, /api/chat/tts
│   ├── services/
│   │   └── geminiService.js             # Gemini prompt config, TTS & model fallback chain
│   └── index.js                         # Express app, /api/health & /api/config
├── .env.example                         # Environment variable template
├── .gitignore
└── README.md
```

---

## Safety Disclaimer

> [!NOTE]
> **Milo** is an AI voice companion created for emotional support, active listening, and everyday companionship. It is **not** a licensed therapist, medical professional, or crisis intervention service. If you or someone else is in immediate distress or crisis, please contact local emergency services or a qualified healthcare professional.

---

## License

Released under the **MIT License**.
