import { openMicrophone, type PracticeMic } from './pitch.ts';
import type { Interval, PitchPoint, Segment } from './model.ts';
import { compareTake, scoreLine, type LineResult } from './scoring.ts';

export interface Plan extends Interval {
  speed: number;
  repeats: number;
  rest: number;
  alternate: boolean;
  octaveDown: boolean;
  latencyMs: number;
  segments: Segment[];
  reference: PitchPoint[];
  delta: number;
  conditions: string;
}

export interface PlayerState {
  state: 'idle' | 'starting' | 'checking' | 'playing' | 'scrubbing' | 'rest' | 'paused' | 'ended';
  phase: 'listen' | 'sing' | 'preview';
  error: 'micError' | 'playError' | null;
  measuring: boolean;
  micOpen: boolean;
  position: number;
  actual: number | null;
  round: number;
  wait: number;
  resultsRound: number;
  results: LineResult[];
}

export const initialPlayer: PlayerState = {
  state: 'idle', phase: 'sing', error: null, measuring: false, micOpen: false,
  position: 0, actual: null, round: 1, wait: 0, resultsRound: 0, results: [],
};

/** Owns the one HTML audio clock used by lyrics, chart, loops and mic capture.
 * Only low-frequency snapshots go through React. Never infer playback from
 * elapsed wall time (seeks, slow playback and buffering all break that). */
export class PracticePlayer {
  readonly audio: HTMLAudioElement;
  readonly notify: (state: PlayerState) => void;
  readonly previous = new Map<string, number>();
  state: PlayerState = initialPlayer;
  trace: PitchPoint[] = [];
  private plan: Plan | null = null;
  private controller?: AbortController;
  private mic?: PracticeMic;
  private tickId = 0;
  private restUntil = 0;
  private lastPaint = 0;
  private lastSample = 0;
  private passStart = 0;
  private pausedInRest = false;
  private needsCheck: boolean;

  constructor(audio: HTMLAudioElement, notify: (state: PlayerState) => void, checkMic = false) {
    this.needsCheck = checkMic;
    this.audio = audio;
    this.notify = notify;
    audio.addEventListener('ended', this.ended);
    audio.addEventListener('pause', this.interrupted);
    audio.addEventListener('error', this.playFailed);
    document.addEventListener('visibilitychange', this.visibility);
    window.addEventListener('pagehide', this.pause);
  }

  private update(patch: Partial<PlayerState>) {
    this.state = { ...this.state, ...patch };
    this.notify(this.state);
  }

  private visibility = () => {
    if (document.hidden) this.pause();
  };

  private ended = () => {
    if (this.state.state === 'playing' && this.audio.ended) this.finishPass();
  };

  private interrupted = () => {
    if (this.audio.paused && !this.audio.ended && this.state.state === 'playing') this.pause();
  };

  private playFailed = () => {
    this.stop();
    this.update({ error: 'playError' });
  };

  private release() {
    cancelAnimationFrame(this.tickId);
    this.controller?.abort();
    this.controller = undefined;
    this.mic = undefined;
    this.audio.pause();
    this.audio.muted = false;
  }

  destroy() {
    this.release();
    this.audio.removeEventListener('ended', this.ended);
    this.audio.removeEventListener('pause', this.interrupted);
    this.audio.removeEventListener('error', this.playFailed);
    document.removeEventListener('visibilitychange', this.visibility);
    window.removeEventListener('pagehide', this.pause);
    this.previous.clear();
  }

  stop(position = this.state.position) {
    this.release();
    this.plan = null;
    this.trace = [];
    this.update({ ...initialPlayer, position });
  }

  pause = () => {
    if (!['starting', 'checking', 'playing', 'scrubbing', 'rest'].includes(this.state.state)) return;
    const wait = this.state.state === 'rest' ? Math.max(0, this.restUntil - performance.now()) : this.state.wait;
    this.pausedInRest = this.state.state === 'rest' || wait > 0;
    this.release();
    this.update({ state: 'paused', actual: null, micOpen: false, wait });
  };

  start(plan: Plan, mode: 'measure' | 'play' | 'preview', round = 1, from = plan.start) {
    const position = from >= plan.start && from < plan.end ? from : plan.start;
    this.stop(position);
    this.plan = plan;
    this.update({
      round, measuring: mode === 'measure',
      phase: mode === 'preview' ? 'preview' : plan.alternate ? 'listen' : 'sing',
    });
    void this.play(position);
  }

  /** Hold the audio clock and sampling loop once for the whole gesture.
   * Keep the current stream until release, pause or backgrounding. */
  beginScrub() {
    const { state } = this.state;
    if (state !== 'playing' && state !== 'rest') return;
    cancelAnimationFrame(this.tickId);
    this.update({
      state: 'scrubbing', actual: null,
      position: state === 'playing' ? this.audio.currentTime * 1000 : this.state.position,
      wait: state === 'rest' ? Math.max(1, this.restUntil - performance.now()) : 0,
    });
    this.audio.pause();
  }

  /** A cancelled gesture must preserve the take, including its score history. */
  finishScrub(position: number | null, duration: number) {
    if (document.hidden) return this.pause();
    const { state, wait } = this.state;
    const resume = state === 'scrubbing';
    if (position == null) {
      if (resume && wait) this.rest(wait);
      else if (resume) void this.play();
      return;
    }
    const plan = this.plan;
    if (!plan || (state !== 'scrubbing' && state !== 'paused') || position >= duration) {
      this.stop(position);
      this.audio.currentTime = position / 1000;
      return;
    }
    if (position < plan.start || position >= plan.end) {
      // Outside the exercise, listen freely without measuring or changing
      // the selected line / A–B loop that the next practice will use.
      this.release();
      this.plan = { ...plan, start: 0, end: duration, alternate: false };
      this.update({ phase: 'preview', measuring: false, micOpen: false });
    }
    this.pausedInRest = false;
    this.seek(position);
    this.update({ position, actual: null, wait: 0 });
    if (resume) void this.play();
  }

  // A take may have begun while the reference was being extracted. The
  // component remounts for file or offset changes, so this is the same clock.
  setReference(reference: PitchPoint[]) {
    if (this.plan) this.plan = { ...this.plan, reference };
  }

  restart() {
    if (!this.plan) return;
    this.start(this.plan, this.state.phase === 'preview' ? 'preview' : this.state.measuring ? 'measure' : 'play', this.state.round);
  }

  resume() {
    if (!this.plan || this.state.state !== 'paused') return;
    if (this.pausedInRest) this.rest(this.state.wait);
    else void this.play();
  }

  confirmMic() {
    if (this.state.state !== 'checking') return;
    this.needsCheck = false;
    cancelAnimationFrame(this.tickId);
    this.update({ actual: null });
    void this.play();
  }

  private seek(position: number) {
    this.trace = [];
    this.passStart = position;
    this.audio.currentTime = position / 1000;
  }

  private async play(from?: number) {
    const plan = this.plan;
    if (!plan) return;
    // The mic stays open during a drag. Wait for one fresh detector window
    // before accepting pitches, including samples recovered by a delayed tick.
    const warmup = this.state.state === 'scrubbing' && this.mic ? this.mic.windowMs * plan.speed : 0;
    if (from != null) this.seek(from);
    this.audio.preservesPitch = true;
    this.audio.playbackRate = plan.speed;
    this.audio.muted = plan.alternate && this.state.phase === 'sing';
    this.update({ state: 'starting', wait: 0, error: null, position: this.audio.currentTime * 1000 });
    const controller = this.controller ??= new AbortController();
    if (this.state.measuring && !this.mic) {
      try {
        const mic = await openMicrophone(controller.signal, () => {
          if (controller.signal.aborted) return;
          this.pause();
          this.update({ error: 'micError' });
        });
        if (controller.signal.aborted) return;
        this.mic = mic;
        this.update({ micOpen: true });
        if (this.needsCheck) {
          this.update({ state: 'checking' });
          this.tickId = requestAnimationFrame(this.tick);
          return;
        }
      } catch {
        if (!controller.signal.aborted) {
          this.stop();
          this.update({ error: 'micError' });
        }
        return;
      }
    }
    try {
      await this.audio.play();
      if (controller.signal.aborted) return;
      // Reset the sampling boundary on every play/resume, including after
      // listening, so the mic buffer never contributes paused or preview audio.
      this.lastSample = this.audio.currentTime * 1000 + warmup;
      this.update({ state: 'playing' });
      this.tickId = requestAnimationFrame(this.tick);
    } catch {
      if (!controller.signal.aborted) this.playFailed();
    }
  }

  private tick = (now: number) => {
    const plan = this.plan;
    if (!plan) return;
    if (this.state.state === 'checking') {
      if (now - this.lastPaint >= 80) {
        this.lastPaint = now;
        this.update({ actual: this.mic?.read() ?? null });
      }
    } else if (this.state.state === 'rest') {
      const wait = this.restUntil - now;
      if (wait <= 0) return this.skipRest();
      if (now - this.lastPaint >= 80) {
        this.lastPaint = now;
        this.update({ wait });
      }
    } else if (this.state.state === 'playing') {
      const position = this.audio.currentTime * 1000;
      if (position >= plan.end || this.audio.ended) return this.finishPass();
      this.capture(plan, position);
      if (now - this.lastPaint >= 65) {
        this.lastPaint = now;
        const last = this.trace.at(-1);
        const actual = last && Math.abs(position - plan.latencyMs * plan.speed - last[0]) <= 50 ? last[1] : null;
        this.update({ position, actual });
      }
    } else return;
    this.tickId = requestAnimationFrame(this.tick);
  };

  private capture(plan: Plan, position: number) {
    if (!this.mic || this.state.phase !== 'sing' || this.audio.seeking || position < plan.start) return;
    const elapsed = (position - this.lastSample) / plan.speed;
    if (elapsed < 10) return;
    this.lastSample = position;
    this.mic.read(elapsed, (ageMs, midi) => {
      const time = position - (plan.latencyMs + ageMs) * plan.speed;
      if (time >= this.passStart && time < plan.end) this.trace.push([time, midi]);
    });
  }

  private finishPass() {
    const plan = this.plan;
    if (!plan) return;
    cancelAnimationFrame(this.tickId);
    this.capture(plan, this.audio.currentTime * 1000);
    this.audio.pause();
    const { phase, measuring, round } = this.state;
    this.update({ position: plan.end, actual: null });
    if (phase === 'sing' && measuring && plan.reference.length) {
      // Skipped and partly skipped lines are not complete attempts. The next
      // repeat starts from the original selection and scores all lines again.
      const results = plan.segments.filter(segment => segment.start >= this.passStart).map(segment =>
        scoreLine(segment, plan.reference, this.trace, plan.delta, plan.octaveDown));
      this.update({ resultsRound: round, results: compareTake(results, plan.conditions, this.previous) });
    }
    if (phase === 'preview' || (phase === 'sing' && plan.repeats && round >= plan.repeats)) {
      this.release();
      this.update({ state: 'ended', micOpen: false });
    } else {
      this.rest(plan.rest * 1000);
    }
  }

  private rest(wait: number) {
    this.restUntil = performance.now() + wait;
    this.update({ state: 'rest', wait });
    if (wait > 0) this.tickId = requestAnimationFrame(this.tick);
    else this.skipRest();
  }

  skipRest() {
    if (this.state.state !== 'rest' || !this.plan) return;
    cancelAnimationFrame(this.tickId);
    if (this.state.phase === 'listen') this.update({ phase: 'sing' });
    else this.update({ phase: this.plan.alternate ? 'listen' : 'sing', round: this.state.round + 1 });
    void this.play(this.plan.start);
  }
}
