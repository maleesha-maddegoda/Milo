import { useState } from 'react';
import GlowingFace3D from './components/GlowingFace3D';
import { useLiveVoiceSession } from './hooks/useLiveVoiceSession';

const LANGS = [
  { code: 'en', label: 'EN' },
  { code: 'si', label: 'සිංහල' },
  { code: 'ta', label: 'தமிழ்' },
];

const STATUS_TEXT = {
  idle: 'Tap mic to talk',
  connecting: 'Connecting...',
  listening: 'Listening — tap mic to end',
  speaking: 'Speaking — tap mic to end',
};

export default function App() {
  const [selectedLang, setSelectedLang] = useState('en');
  const voice = useLiveVoiceSession({ language: selectedLang });

  const isActive = voice.status !== 'idle';
  const isConnecting = voice.status === 'connecting';

  const handleMicToggle = () => {
    if (isActive) {
      voice.endSession();
    } else {
      voice.startSession();
    }
  };

  const handleLangChange = (code) => {
    setSelectedLang(code);
    if (isActive) {
      voice.startSession(code);
    }
  };

  return (
    <main className={`stage ${isActive ? 'stage--active' : ''}`}>
      <GlowingFace3D
        status={voice.status}
        getAudioLevels={voice.getAudioLevels}
      />

      <header className="brand-logo" aria-label="Milo AI">
        <div className="brand-logo__mark" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 32 32" fill="none">
            <rect
              x="2"
              y="2"
              width="28"
              height="28"
              rx="8"
              stroke="url(#miloGrad)"
              strokeWidth="1.5"
              strokeOpacity="0.6"
            />
            <path
              d="M8.5 22V10.5L16 18.2L23.5 10.5V22"
              stroke="url(#miloGrad)"
              strokeWidth="2.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="16" cy="9.5" r="1.5" fill="#4dffaa" />
            <defs>
              <linearGradient id="miloGrad" x1="4" y1="4" x2="28" y2="28" gradientUnits="userSpaceOnUse">
                <stop stopColor="#6bffb8" />
                <stop offset="1" stopColor="#00d964" />
              </linearGradient>
            </defs>
          </svg>
        </div>
        <div className="brand-logo__text">
          <span className="brand-logo__name">
            Milo<span className="brand-logo__dot" aria-hidden="true" />
          </span>
          <span className="brand-logo__sub">AI VOICE COMPANION</span>
        </div>
      </header>

      <div className="lang-switch" role="group" aria-label="Language">
        {LANGS.map((l) => (
          <button
            key={l.code}
            type="button"
            className={`lang-switch__btn ${selectedLang === l.code ? 'lang-switch__btn--on' : ''}`}
            onClick={() => handleLangChange(l.code)}
          >
            {l.label}
          </button>
        ))}
      </div>

      <div className="mic-dock">
        {voice.error && (
          <div className="mic-err" role="alert">
            {voice.error}
          </div>
        )}

        <div className="mic-status" role="status" aria-live="polite">
          {STATUS_TEXT[voice.status] || STATUS_TEXT.idle}
        </div>

        <button
          type="button"
          className={`mic-trigger ${isActive ? 'mic-trigger--on' : ''} ${isConnecting ? 'mic-trigger--connecting' : ''}`}
          onClick={handleMicToggle}
          aria-label={isActive ? 'End conversation' : 'Start talking'}
          title={isActive ? 'Press to end conversation' : 'Press to talk'}
        >
          {isConnecting ? (
            <span className="mic-spinner" aria-hidden="true" />
          ) : (
            <svg
              width="26"
              height="26"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="9" y="2" width="6" height="12" rx="3" />
              <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
              <line x1="12" y1="19" x2="12" y2="22" />
              <line x1="8" y1="22" x2="16" y2="22" />
            </svg>
          )}
        </button>
      </div>
    </main>
  );
}
