import { Component, computed, DestroyRef, effect, inject, input, signal } from '@angular/core';

const BARS = 32;
const TICK_MS = 70;
const QUIET = 0.1;

/** What is shown while the mic is held: the time left, and a sound wave running along below it. */
@Component({
  selector: 'app-recording-bar',
  template: `
    <p
      class="flex items-center gap-2 self-start text-xs leading-none font-semibold tabular-nums"
      [class.text-red-600]="secondsLeft() <= 5"
      role="timer"
      [attr.aria-label]="secondsLeft() + ' seconds left'"
    >
      <span class="h-2 w-2 rounded-full bg-red-600 animate-pulse motion-reduce:animate-none"></span>
      {{ clock() }} left
    </p>
    <div class="flex h-6 items-center justify-between gap-[3px] text-red-600" aria-hidden="true">
      @for (level of levels(); track $index) {
        <span class="min-h-[3px] w-0 max-w-[3px] flex-1 rounded-full bg-current" [style.height.%]="level * 100"></span>
      }
    </div>
  `,
  // The empty third row keeps the wave level with the middle of the mic button.
  host: { class: 'grid grid-rows-[1fr_auto_1fr] gap-1' },
})
export class RecordingBar {
  readonly secondsLeft = input.required<number>();
  readonly speaking = input(false);
  readonly heard = input('');

  protected readonly levels = signal<number[]>(Array(BARS).fill(QUIET));
  protected readonly clock = computed(() => `0:${String(Math.max(0, this.secondsLeft())).padStart(2, '0')}`);
  private loudness: (() => number) | null = null;
  private lastWord = 0;
  private closed = false;
  private stopMic: () => void = () => {};

  constructor() {
    effect(() => {
      if (this.heard()) this.lastWord = Date.now();
    });
    const ticker = setInterval(
      () => this.levels.update((list) => [...list.slice(1), this.loudness?.() ?? this.guess()]),
      TICK_MS,
    );
    inject(DestroyRef).onDestroy(() => {
      this.closed = true;
      clearInterval(ticker);
      this.stopMic();
    });
    void this.measure();
  }

  /** No access to the sound: move while the recogniser says somebody is talking. */
  private guess(): number {
    const talking = this.speaking() || Date.now() - this.lastWord < 500;
    return talking ? 0.3 + Math.random() * 0.7 : QUIET + Math.random() * 0.06;
  }

  /**
   * The real loudness, only in Chrome and Edge on computers. On phones and in Safari a second
   * use of the microphone takes the sound away from the speech recogniser.
   */
  private async measure(): Promise<void> {
    const ua = (navigator as { userAgentData?: { mobile: boolean } }).userAgentData;
    if (!ua || ua.mobile || !navigator.mediaDevices) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const stop = () => stream.getTracks().forEach((t) => t.stop());
      if (this.closed) return stop();
      const audio = new AudioContext();
      this.stopMic = () => {
        stop();
        void audio.close();
      };
      const analyser = audio.createAnalyser();
      analyser.fftSize = 1024;
      audio.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      this.loudness = () => {
        analyser.getFloatTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum, s) => sum + s * s, 0) / samples.length);
        return Math.min(1, Math.max(QUIET, Math.sqrt(rms) * 2));
      };
    } catch {
      /* the recogniser reports microphone problems */
    }
  }
}
