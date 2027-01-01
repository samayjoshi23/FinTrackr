import { TestBed } from '@angular/core/testing';
import { MAX_SECONDS, SpeechReader } from './speech.reader';

type Handler = ((e?: unknown) => void) | null;

class FakeRecogniser {
  static all: FakeRecogniser[] = [];
  static last = () => FakeRecogniser.all.at(-1)!;
  onstart: Handler = null;
  onresult: Handler = null;
  onerror: Handler = null;
  onend: Handler = null;
  start = vi.fn();
  stop = vi.fn(() => this.onend?.());
  abort = vi.fn();
  constructor() {
    FakeRecogniser.all.push(this);
  }
  hear(...parts: string[]) {
    this.onresult?.({ results: parts.map((transcript) => ({ isFinal: true, 0: { transcript } })) });
  }
}

describe('speech reader', () => {
  let speech: SpeechReader;
  const done = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('SpeechRecognition', FakeRecogniser);
    FakeRecogniser.all = [];
    done.mockReset();
    TestBed.configureTestingModule({ providers: [SpeechReader] });
    speech = TestBed.inject(SpeechReader);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('hands over what was heard once the button is let go, last word included', () => {
    speech.hold('en-IN', done);
    FakeRecogniser.last().onstart?.();
    FakeRecogniser.last().hear('lunch');
    speech.release();
    expect(speech.state()).toBe('finishing');
    FakeRecogniser.last().hear('lunch 200');
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    expect(done.mock.calls).toEqual([['lunch 200']]);
    expect(speech.state()).toBe('off');
  });

  it('keeps listening through pauses while the button is held', () => {
    speech.hold('en-IN', done);
    FakeRecogniser.last().onstart?.();
    FakeRecogniser.last().hear('lunch 200');
    vi.advanceTimersByTime(4000);
    FakeRecogniser.last().onend?.(); // a phone stopping after a pause
    expect(FakeRecogniser.all).toHaveLength(2);
    expect(done).not.toHaveBeenCalled();
    FakeRecogniser.last().onstart?.();
    FakeRecogniser.last().hear('petrol 300');
    expect(speech.heard()).toBe('lunch 200 petrol 300');
    speech.release();
    vi.advanceTimersByTime(300);
    expect(done.mock.calls).toEqual([['lunch 200 petrol 300']]);
  });

  it('counts down from 30 and stops by itself at zero', () => {
    speech.hold('en-IN', done);
    vi.advanceTimersByTime(5000);
    expect(speech.secondsLeft()).toBe(MAX_SECONDS); // not before the microphone is on
    FakeRecogniser.last().onstart?.();
    FakeRecogniser.last().hear('lunch 200');
    vi.advanceTimersByTime(12_000);
    expect(speech.secondsLeft()).toBe(18);
    vi.advanceTimersByTime(18_000);
    expect(speech.state()).toBe('finishing');
    vi.advanceTimersByTime(300);
    expect(done).toHaveBeenCalledTimes(1);
    speech.hold('en-IN', done);
    expect(speech.secondsLeft()).toBe(MAX_SECONDS);
  });

  it('leaves the microphone question open when the finger is lifted to answer it', () => {
    speech.hold('en-IN', done);
    speech.release();
    vi.advanceTimersByTime(60_000);
    expect(FakeRecogniser.last().abort).not.toHaveBeenCalled();
    FakeRecogniser.last().onstart?.();
    expect(FakeRecogniser.last().abort).toHaveBeenCalled();
    expect(speech.state()).toBe('off');
    expect(speech.error()).toContain('Hold the mic');
    expect(done).not.toHaveBeenCalled();
  });

  it('says so when the microphone is refused, and does not start again', () => {
    speech.hold('en-IN', done);
    FakeRecogniser.last().onerror?.({ error: 'not-allowed' });
    FakeRecogniser.last().onend?.();
    expect(FakeRecogniser.all).toHaveLength(1);
    expect(speech.state()).toBe('off');
    expect(speech.error()).toContain('Microphone access is off');
  });

  it('finishes even if the browser never reports the end', () => {
    speech.hold('en-IN', done);
    FakeRecogniser.last().onstart?.();
    FakeRecogniser.last().hear('chai 20');
    FakeRecogniser.last().stop.mockImplementation(() => undefined);
    speech.release();
    vi.advanceTimersByTime(3300);
    expect(done.mock.calls).toEqual([['chai 20']]);
  });
});
