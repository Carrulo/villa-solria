'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslations } from 'next-intl';

interface CookiePreferences {
  necessary: boolean;
  analytics: boolean;
  marketing: boolean;
  timestamp: string;
}

const STORAGE_KEY = 'villa-solria-cookie-consent';
const REOPEN_EVENT = 'villa-solria-reopen-cookies';

function getStoredPreferences(): CookiePreferences | null {
  if (typeof window === 'undefined') return null;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return null;
    return JSON.parse(stored);
  } catch {
    return null;
  }
}

function savePreferences(prefs: CookiePreferences) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));

  // Dispatch event so analytics/marketing scripts can react
  window.dispatchEvent(new CustomEvent('cookie-consent-updated', { detail: prefs }));
}

export default function CookieConsent() {
  const t = useTranslations('cookies');
  const [visible, setVisible] = useState(false);
  const [showCustomize, setShowCustomize] = useState(false);
  const [analytics, setAnalytics] = useState(false);
  const [marketing, setMarketing] = useState(false);

  const handleClose = useCallback(() => {
    setVisible(false);
    setShowCustomize(false);
  }, []);

  useEffect(() => {
    const existing = getStoredPreferences();
    if (!existing) {
      setVisible(true);
    }

    const handleReopen = () => {
      const current = getStoredPreferences();
      if (current) {
        setAnalytics(current.analytics);
        setMarketing(current.marketing);
      }
      setVisible(true);
    };

    window.addEventListener(REOPEN_EVENT, handleReopen);
    return () => window.removeEventListener(REOPEN_EVENT, handleReopen);
  }, []);

  const acceptAll = () => {
    savePreferences({
      necessary: true,
      analytics: true,
      marketing: true,
      timestamp: new Date().toISOString(),
    });
    handleClose();
  };

  const rejectAll = () => {
    savePreferences({
      necessary: true,
      analytics: false,
      marketing: false,
      timestamp: new Date().toISOString(),
    });
    handleClose();
  };

  const saveCustom = () => {
    savePreferences({
      necessary: true,
      analytics,
      marketing,
      timestamp: new Date().toISOString(),
    });
    handleClose();
  };

  // Tell the rest of the page how tall the banner is, so the booking bar and
  // the WhatsApp button move up instead of hiding behind it.
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = document.documentElement;
    const box = boxRef.current;
    if (!visible || !box) return;
    const sync = () => root.style.setProperty('--dock', `${box.offsetHeight}px`);
    const observer = new ResizeObserver(sync);
    observer.observe(box);
    sync();
    return () => {
      observer.disconnect();
      root.style.removeProperty('--dock');
    };
  }, [visible]);

  if (!visible) return null;

  // Accepting and refusing get the same button: neither is the "right" one.
  const choice =
    'min-h-11 flex-1 whitespace-nowrap rounded-lg bg-white px-3 text-sm font-semibold text-gray-900 transition-colors hover:bg-gray-200 sm:flex-none sm:px-5';

  return (
    <div
      ref={boxRef}
      role="region"
      aria-label={t('title')}
      className="fixed inset-x-0 bottom-0 z-60 max-h-[80vh] overflow-y-auto bg-gray-900 px-4 py-3 text-white"
    >
      <div className="mx-auto max-w-5xl">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:gap-6">
          <p className="flex-1 text-xs leading-relaxed text-gray-200 sm:text-sm">
            {t('description')}{' '}
            {!showCustomize && (
              <button
                type="button"
                onClick={() => setShowCustomize(true)}
                className="font-medium text-white underline underline-offset-2"
              >
                {t('customize')}
              </button>
            )}
          </p>
          {!showCustomize && (
            <div className="flex gap-2">
              <button type="button" onClick={rejectAll} className={choice}>
                {t('rejectAll')}
              </button>
              <button type="button" onClick={acceptAll} className={choice}>
                {t('acceptAll')}
              </button>
            </div>
          )}
        </div>
          {/* Customize panel */}
          {showCustomize && (
            <div className="space-y-3 mt-3 mb-3 border-t border-white/10 pt-4">
              {/* Necessary - always on */}
              <label className="flex items-center justify-between">
                <div>
                  <span className="text-sm font-medium">{t('necessary')}</span>
                  <p className="text-xs text-gray-300 mt-0.5">{t('necessaryDesc')}</p>
                </div>
                <div className="relative">
                  <input type="checkbox" checked disabled className="sr-only peer" />
                  <div className="w-10 h-5.5 bg-sand/80 rounded-full" />
                  <div className="absolute top-0.5 left-[1.125rem] w-4.5 h-4.5 bg-white rounded-full shadow" />
                </div>
              </label>

              {/* Analytics */}
              <label className="flex items-center justify-between cursor-pointer group">
                <div>
                  <span className="text-sm font-medium">{t('analytics')}</span>
                  <p className="text-xs text-gray-300 mt-0.5">{t('analyticsDesc')}</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={analytics}
                  onClick={() => setAnalytics(!analytics)}
                  className={`relative w-10 h-[22px] rounded-full transition-colors ${
                    analytics ? 'bg-sand/80' : 'bg-white/20'
                  }`}
                >
                  <span
                    className={`absolute top-[2px] w-[18px] h-[18px] bg-white rounded-full shadow transition-transform ${
                      analytics ? 'translate-x-[20px]' : 'translate-x-[2px]'
                    }`}
                  />
                </button>
              </label>

              {/* Marketing */}
              <label className="flex items-center justify-between cursor-pointer group">
                <div>
                  <span className="text-sm font-medium">{t('marketing')}</span>
                  <p className="text-xs text-gray-300 mt-0.5">{t('marketingDesc')}</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={marketing}
                  onClick={() => setMarketing(!marketing)}
                  className={`relative w-10 h-[22px] rounded-full transition-colors ${
                    marketing ? 'bg-sand/80' : 'bg-white/20'
                  }`}
                >
                  <span
                    className={`absolute top-[2px] w-[18px] h-[18px] bg-white rounded-full shadow transition-transform ${
                      marketing ? 'translate-x-[20px]' : 'translate-x-[2px]'
                    }`}
                  />
                </button>
              </label>
            </div>
          )}

          {showCustomize && (
            <button type="button" onClick={saveCustom} className={choice}>
              {t('save')}
            </button>
          )}
      </div>
    </div>
  );
}
