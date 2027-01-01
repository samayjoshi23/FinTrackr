import { Injectable, signal } from '@angular/core';

/** Speech to text with the browser's own recogniser. */

interface SpeechResult {
  isFinal: boolean;
  0: { transcript: string };
}
interface Recogniser {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<SpeechResult> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

/** Only languages the rules have words for. */
export const SPEECH_LANGUAGES = [
  { code: 'en-IN', label: 'English' },
  { code: 'hi-IN', label: 'हिन्दी' },
] as const;

const ERRORS: Record<string, string> = {
  'not-allowed': 'Microphone access is off. Allow it in your browser settings, or type instead.',
  'service-not-allowed': "Voice isn't available here. Type instead.",
  'audio-capture': 'No microphone was found. Type instead.',
  network: 'Voice needs an internet connection. Type instead.',
  'language-not-supported': "This language isn't available for voice on your device.",
  'no-speech': "I didn't hear anything. Tap the mic and try again.",
};

/**
 * All recognised text so far. Chrome on Android repeats earlier words in each new result
 * ("paid", "paid 200", …), so a result that starts with the previous one replaces it.
 */
export function joinResults(results: ArrayLike<SpeechResult>): string {
  const parts: string[] = [];
  for (const r of Array.from(results)) {
    const text = r[0].transcript.trim();
    if (!text) continue;
    const last = parts.at(-1);
    if (last !== undefined && text.toLowerCase().startsWith(last.toLowerCase())) parts[parts.length - 1] = text;
    else parts.push(text);
  }
  return parts.join(' ');
}

@Injectable()
export class SpeechReader {
  private readonly api = (() => {
    const w = globalThis as unknown as Record<string, (new () => Recogniser) | undefined>;
    return w['SpeechRecognition'] ?? w['webkitSpeechRecognition'];
  })();
  private active: Recogniser | null = null;

  readonly supported = !!this.api;
  readonly listening = signal(false);
  readonly heard = signal('');
  readonly error = signal('');

  /** Listens until `stop()` or a long pause, then hands over what was heard. */
  start(lang: string, done: (text: string) => void): void {
    if (!this.api || this.active) return;
    const r = new this.api();
    this.active = r;
    this.heard.set('');
    this.error.set('');
    r.lang = lang;
    r.continuous = true;
    r.interimResults = true;
    r.onresult = (e) => {
      if (this.active === r) this.heard.set(joinResults(e.results));
    };
    r.onerror = (e) => {
      if (this.active === r && e.error !== 'aborted') {
        this.error.set(ERRORS[e.error] ?? 'Voice stopped working. Try again, or type instead.');
      }
    };
    r.onend = () => {
      if (this.active !== r) return;
      this.active = null;
      this.listening.set(false);
      const text = this.heard().trim();
      if (text) done(text);
      else if (!this.error()) this.error.set(ERRORS['no-speech']);
    };
    try {
      r.start();
      this.listening.set(true);
    } catch (e) {
      console.error(e);
      this.active = null;
      this.error.set(ERRORS['service-not-allowed']);
    }
  }

  stop(): void {
    this.active?.stop();
  }

  /** Stop and throw away what was heard. */
  cancel(): void {
    const r = this.active;
    this.active = null;
    this.listening.set(false);
    this.heard.set('');
    this.error.set('');
    r?.abort();
  }
}
