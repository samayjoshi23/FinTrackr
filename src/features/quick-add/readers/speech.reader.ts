import { DestroyRef, inject, Injectable, signal } from '@angular/core';

/** Speech to text with the browser's own recogniser, for as long as the mic button is held. */

interface SpeechResult {
  isFinal: boolean;
  0: { transcript: string };
}
interface Recogniser {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onspeechend: (() => void) | null;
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

export const MAX_SECONDS = 30;
/** People let go on their last word, which is often the amount. */
const TAIL_MS = 300;
/** Some browsers never report the end. */
const END_WAIT_MS = 3000;
/** A session that ends sooner than this didn't work, so it isn't started again. */
const SHORTEST_SESSION_MS = 250;

const HOLD = 'Hold the mic while you speak.';
const ERRORS: Record<string, string> = {
  'not-allowed': 'Microphone access is off. Allow it in your browser settings, or type instead.',
  'service-not-allowed': "Voice isn't available here. Type instead.",
  'audio-capture': 'No microphone was found. Type instead.',
  network: 'Voice needs an internet connection. Type instead.',
  'language-not-supported': "This language isn't available for voice on your device.",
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

/** `starting`: waiting for the microphone. `finishing`: let go, the last words are still coming. */
export type SpeechState = 'off' | 'starting' | 'listening' | 'finishing';

@Injectable()
export class SpeechReader {
  private readonly api = (() => {
    const w = globalThis as unknown as Record<string, (new () => Recogniser) | undefined>;
    return w['SpeechRecognition'] ?? w['webkitSpeechRecognition'];
  })();
  private active: Recogniser | null = null;
  private done: (text: string) => void = () => {};
  private lang = '';
  /** Heard before the recogniser stopped by itself and was started again. */
  private earlier = '';
  private countdown?: ReturnType<typeof setInterval>;
  private timer?: ReturnType<typeof setTimeout>;

  readonly supported = !!this.api;
  readonly state = signal<SpeechState>('off');
  readonly secondsLeft = signal(MAX_SECONDS);
  /** Somebody is talking right now. */
  readonly speaking = signal(false);
  readonly heard = signal('');
  readonly error = signal('');

  constructor() {
    inject(DestroyRef).onDestroy(() => this.cancel());
  }

  /** Listens until `release()` or the time limit, then hands over what was heard. */
  hold(lang: string, done: (text: string) => void): void {
    if (!this.api || this.state() !== 'off') return;
    this.lang = lang;
    this.done = done;
    this.earlier = '';
    this.heard.set('');
    this.error.set('');
    this.secondsLeft.set(MAX_SECONDS);
    this.state.set('starting');
    this.listen();
  }

  release(): void {
    const state = this.state();
    if (state !== 'starting' && state !== 'listening') return;
    this.stopClock();
    this.state.set('finishing');
    // Not started yet: the browser may be asking for the microphone, and stopping now would
    // close that question. `onstart` ends it instead.
    if (state === 'starting') return;
    this.timer = setTimeout(() => {
      this.active?.stop();
      this.timer = setTimeout(() => this.finish(), END_WAIT_MS);
    }, TAIL_MS);
  }

  /** Stop and throw away what was heard. */
  cancel(): void {
    const r = this.active;
    this.turnOff();
    this.heard.set('');
    this.error.set('');
    r?.abort();
  }

  private listen(): void {
    const r = new this.api!();
    const began = Date.now();
    let failed = false;
    this.active = r;
    r.lang = this.lang;
    r.continuous = true;
    r.interimResults = true;
    r.onstart = () => {
      if (this.active !== r) return;
      if (this.state() === 'starting') {
        this.state.set('listening');
        this.startClock();
      } else if (this.state() === 'finishing') {
        r.abort();
        this.finish();
      }
    };
    r.onspeechstart = () => this.active === r && this.speaking.set(true);
    r.onspeechend = () => this.active === r && this.speaking.set(false);
    r.onresult = (e) => {
      if (this.active === r) this.heard.set([this.earlier, joinResults(e.results)].filter(Boolean).join(' '));
    };
    r.onerror = (e) => {
      if (this.active !== r || e.error === 'aborted' || e.error === 'no-speech') return;
      failed = true;
      this.error.set(ERRORS[e.error] ?? 'Voice stopped working. Try again, or type instead.');
    };
    r.onend = () => {
      if (this.active !== r) return;
      // Phones stop after every pause, also while the button is still held.
      if (this.state() === 'listening' && !failed && Date.now() - began >= SHORTEST_SESSION_MS) {
        this.earlier = this.heard();
        this.speaking.set(false);
        this.listen();
      } else {
        this.finish();
      }
    };
    try {
      r.start();
    } catch (e) {
      console.error(e);
      this.error.set(ERRORS['service-not-allowed']);
      this.finish();
    }
  }

  private finish(): void {
    if (this.state() === 'off') return;
    this.turnOff();
    const text = this.heard().trim();
    if (text) this.done(text);
    else if (!this.error()) this.error.set(`I didn't hear anything. ${HOLD}`);
  }

  private turnOff(): void {
    this.active = null;
    this.stopClock();
    clearTimeout(this.timer);
    this.speaking.set(false);
    this.state.set('off');
  }

  private startClock(): void {
    this.countdown = setInterval(() => {
      this.secondsLeft.update((s) => s - 1);
      if (this.secondsLeft() <= 0) this.release();
    }, 1000);
  }

  private stopClock(): void {
    clearInterval(this.countdown);
  }
}
