import en from './en.mjs';
import ja from './ja.mjs';

const dictionaries = Object.freeze({ en, ja });
const storageKey = 'agenzer.locale';
let activeLocale = 'ja';

function browserStorage() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

export function getLocale(storage = browserStorage()) {
  try { activeLocale = storage?.getItem(storageKey) === 'en' ? 'en' : 'ja'; }
  catch { activeLocale = 'ja'; }
  return activeLocale;
}

export function setLocale(locale, storage = browserStorage()) {
  activeLocale = locale === 'en' ? 'en' : 'ja';
  try { storage?.setItem(storageKey, activeLocale); } catch { /* Use this tab's in-memory preference. */ }
  return activeLocale;
}

export function translate(key, values = {}, locale = getLocale()) {
  const template = dictionaries[locale]?.[key] ?? dictionaries.en[key] ?? key;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, name) => String(values[name] ?? `{${name}}`));
}

export function eventLabel(eventType, locale = getLocale()) {
  const type = String(eventType || 'UNKNOWN');
  return translate(dictionaries[locale]?.[`eventLabels.${type}`] ? `eventLabels.${type}` : 'eventLabels.fallback', {}, locale);
}

export function eventDisplay(event, locale = getLocale()) {
  const type = String(event?.event_type || 'UNKNOWN');
  const tool = event?.payload?.tool_name;
  const key = ({ TOOL_REQUESTED: 'tool.requested', TOOL_STARTED: 'tool.started', TOOL_COMPLETED: 'tool.completed', TOOL_FAILED: 'tool.failed' })[type];
  return tool && key ? translate(key, { tool }, locale) : eventLabel(type, locale);
}

export function statusLabel(value, context = 'generic', locale = getLocale()) {
  const raw = String(value ?? '').trim();
  const normalized = raw.toUpperCase().replace(/[ -]+/g, '_');
  if (!raw || normalized === 'UNKNOWN') return translate(`statusContext.${context}`, {}, locale);
  const key = `status.${normalized}`;
  return dictionaries[locale]?.[key] || dictionaries.en[key] || raw;
}

export function formatDate(value, style = 'dateTime', locale = getLocale()) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value ?? '—');
  const options = style === 'time'
    ? { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short' }
    : style === 'date'
      ? { year: 'numeric', month: '2-digit', day: '2-digit' }
      : { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short' };
  return new Intl.DateTimeFormat(locale === 'ja' ? 'ja-JP' : 'en-US', options).format(date);
}

export const supportedLocales = Object.freeze(['ja', 'en']);
