import { useState, useEffect, useCallback } from 'react';
import GlowingFace3D from './components/GlowingFace3D';
import ChatHistory from './components/ChatHistory';
import { useLiveVoiceSession } from './hooks/useLiveVoiceSession';
import { useGuidedBreathing } from './hooks/useGuidedBreathing';

const LANGS = [
  { code: 'en', label: 'EN' },
  { code: 'si', label: 'සිංහල' },
  { code: 'ta', label: 'தமிழ்' },
];

const STATUS_TEXT = {
  idle: 'Tap mic or press Space to talk',
  connecting: 'Connecting...',
  listening: 'Listening — tap mic to end',
  speaking: 'Speaking — tap mic to end',
};

export default function App() {
  const [selectedLang, setSelectedLang] = useState('en');
  const [showCaptions, setShowCaptions] = useState(false);
  const [showTranscript, setShowTranscript] = useState(false);

  const breathing = useGuidedBreathing({ language: selectedLang });
  const voice = useLiveVoiceSession({
    language: selectedLang,
    pauseInput: breathing.isBreathing,
  });

  const isActive = voice.status !== 'idle';
  const isConnecting = voice.status === 'connecting';

  // Live Browser Tab Status
  useEffect(() => {
    let title = 'Milo — AI Voice Companion';
    if (breathing.isBreathing) {
      title = `Breathing (${breathing.breathState.label}) — Milo`;
    } else if (voice.status === 'connecting') {
      title = 'Connecting… — Milo';
    } else if (voice.status === 'speaking') {
      title = 'Speaking… — Milo';
    } else if (voice.status === 'listening') {
      title = 'Listening… — Milo';
    }
    document.title = title;
  }, [voice.status, breathing.isBreathing, breathing.breathState.label]);

  const handleMicToggle = useCallback(() => {
    if (isActive) {
      voice.endSession();
    } else {
      voice.startSession();
    }
  }, [isActive, voice]);

  const handleLangChange = (code) => {
    setSelectedLang(code);
    if (isActive) {
      voice.startSession(code);
    }
  };

  // Global keyboard shortcuts: Space = talk/end, C = captions, B = breathe, Esc = close panels
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) {
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        handleMicToggle();
      } else if (e.code === 'KeyC') {
        e.preventDefault();
        setShowCaptions((v) => !v);
      } else if (e.code === 'KeyB') {
        e.preventDefault();
        breathing.toggleBreathing();
      } else if (e.code === 'Escape') {
        if (showTranscript) {
          setShowTranscript(false);
        } else if (breathing.isBreathing) {
          breathing.stopBreathing();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleMicToggle, breathing, showTranscript]);

  const getFaceAudioLevels = useCallback(() => {
    if (breathing.isBreathing) {
      const b = breathing.getBreathingAudioLevels();
      if (b.output > 0.01) return b;
    }
    return voice.getAudioLevels();
  }, [breathing, voice]);

  const latestCaption = voice.history.length > 0 ? voice.history[voice.history.length - 1] : null;
  const statusLabel = breathing.isBreathing
    ? `Guided 4-4-6 Breathing — ${breathing.breathState.label}`
    : STATUS_TEXT[voice.status] || STATUS_TEXT.idle;

  return (
    <main className={`stage ${isActive ? 'stage--active' : ''} ${breathing.isBreathing ? 'stage--breathing' : ''}`}>
      <GlowingFace3D
        status={voice.status}
        mood={voice.mood}
        breathing={breathing.isBreathing}
        breathingStartedAt={breathing.startedAt}
        getAudioLevels={getFaceAudioLevels}
      />

      <header className="brand-logo" aria-label="Milo AI">
        <div className="brand-logo__mark" aria-hidden="true">
          <img
            src="/milo-face.svg"
            alt=""
            className="brand-logo__face"
            width="40"
            height="40"
          />
        </div>
        <div className="brand-logo__text">
          <span className="brand-logo__name">
            Milo<span className="brand-logo__dot" aria-hidden="true" />
          </span>
          <span className="brand-logo__sub">AI VOICE COMPANION</span>
        </div>
      </header>

      <div className="top-controls">
        <div className="util-bar" role="toolbar" aria-label="Companion tools">
          <button
            type="button"
            className={`util-btn ${breathing.isBreathing ? 'util-btn--on' : ''}`}
            onClick={breathing.toggleBreathing}
            aria-pressed={breathing.isBreathing}
            title="Guided 4-4-6 Breathing Mode (B)"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <circle cx="12" cy="12" r="4" />
            </svg>
            <span>Breathe</span>
          </button>

          <button
            type="button"
            className={`util-btn ${showCaptions ? 'util-btn--on' : ''}`}
            onClick={() => setShowCaptions((v) => !v)}
            aria-pressed={showCaptions}
            title="Toggle Live Captions (C)"
          >
            <span className="util-btn__cc" aria-hidden="true">CC</span>
            <span className="util-btn__label">Captions</span>
          </button>

          <button
            type="button"
            className={`util-btn ${showTranscript ? 'util-btn--on' : ''}`}
            onClick={() => setShowTranscript((v) => !v)}
            aria-pressed={showTranscript}
            title="Toggle Conversation Transcript"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
            <span className="util-btn__label">Transcript</span>
            {voice.history.length > 0 && (
              <span className="util-btn__count">{voice.history.length}</span>
            )}
          </button>
        </div>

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
      </div>

      {showTranscript && (
        <aside className="transcript-drawer" aria-label="Conversation transcript">
          <div className="transcript-drawer__head">
            <div className="transcript-drawer__title">
              <span className="transcript-drawer__dot" aria-hidden="true" />
              <span>Transcript</span>
            </div>
            <button
              type="button"
              className="transcript-drawer__close"
              onClick={() => setShowTranscript(false)}
              aria-label="Close transcript"
              title="Close (Esc)"
            >
              ✕
            </button>
          </div>
          <div className="transcript-drawer__body">
            <ChatHistory history={voice.history} />
          </div>
        </aside>
      )}

      <div className="mic-dock">
        {breathing.isBreathing && (
          <div className={`breathing-hud breathing-hud--${breathing.breathState.key}`} role="status" aria-live="polite">
            <div className="breathing-hud__row">
              <span className="breathing-hud__phase">{breathing.breathState.label}</span>
              <span className="breathing-hud__timer">{breathing.breathState.secondsLeft}s</span>
              <span className="breathing-hud__meta">4-4-6 · Cycle {breathing.breathState.cycle}</span>
              <button
                type="button"
                className="breathing-hud__stop"
                onClick={breathing.stopBreathing}
                aria-label="Stop guided breathing"
              >
                Done
              </button>
            </div>
            <div className="breathing-hud__bar" aria-hidden="true">
              <div
                className="breathing-hud__fill"
                style={{ width: `${Math.round(breathing.breathState.progress * 100)}%` }}
              />
            </div>
          </div>
        )}

        {showCaptions && !showTranscript && (
          <div className="caption-pill" role="status" aria-live="polite">
            {latestCaption ? (
              <>
                <span className="caption-pill__speaker">
                  {latestCaption.role === 'user' ? 'You' : 'Milo'}
                </span>
                <span className="caption-pill__text">{latestCaption.text}</span>
              </>
            ) : (
              <span className="caption-pill__empty">
                {isActive ? 'Live captions active — start speaking…' : 'Tap mic to start live captions'}
              </span>
            )}
          </div>
        )}

        {voice.error && (
          <div className="mic-err" role="alert">
            {voice.error}
          </div>
        )}

        <div className="mic-status" role="status" aria-live="polite">
          {statusLabel}
        </div>

        <button
          type="button"
          className={`mic-trigger ${isActive ? 'mic-trigger--on' : ''} ${isConnecting ? 'mic-trigger--connecting' : ''}`}
          onClick={handleMicToggle}
          aria-label={isActive ? 'End conversation' : 'Start talking'}
          title={isActive ? 'End conversation (Space)' : 'Start talking (Space)'}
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

        <div className="shortcut-hint" aria-hidden="true">
          {isActive ? 'Space end · B breathe · C captions' : 'Space talk · B breathe · C captions'}
        </div>
      </div>
    </main>
  );
}
