import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import type { SupportedLang } from '../../shared/schemas.ts';
import ar from './ar.json';
import en from './en.json';

const LANG_STORAGE_KEY = 'schoolhub_lang';

function getInitialLanguage(): SupportedLang {
  if (typeof window === 'undefined') {
    return 'en';
  }
  const saved = window.localStorage.getItem(LANG_STORAGE_KEY);
  return saved === 'ar' ? 'ar' : 'en';
}

export function applyDocumentDirection(lang: SupportedLang): void {
  if (typeof document === 'undefined') {
    return;
  }
  const dir = lang === 'ar' ? 'rtl' : 'ltr';
  document.documentElement.dir = dir;
  document.documentElement.lang = lang;
}

const initialLang = getInitialLanguage();
applyDocumentDirection(initialLang);

void i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    ar: { translation: ar },
  },
  lng: initialLang,
  fallbackLng: 'en',
  interpolation: {
    escapeValue: false,
  },
});

export function setAppLanguage(lang: SupportedLang): void {
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(LANG_STORAGE_KEY, lang);
  }
  applyDocumentDirection(lang);
  void i18n.changeLanguage(lang);
}

export default i18n;
