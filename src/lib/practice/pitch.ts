// Browser capture adapted from pitch-trainer/frontend/src/composables/usePitch.js.
// No MediaRecorder or network requests: only voiced MIDI samples leave this module.
export function frequencyToMidi(hz: number) {
  return 69 + 12 * Math.log2(hz / 440);
}

const NOTES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
export function noteName(midi: number) {
  const n = Math.round(midi);
  return NOTES[n % 12] + (Math.floor(n / 12) - 1);
}

/**
 * YIN difference function and cumulative mean normalization. Average adjacent
 * samples down to ~12 kHz for a small, fixed-cost vocal detector on phones.
 * Return null on silence/noise instead of holding the last valid pitch.
 */
export function createVocalDetector(sampleRate: number, frameSize: number) {
  const step = Math.max(1, Math.floor(sampleRate / 12000));
  const rate = sampleRate / step;
  const samples = new Float32Array(Math.floor(frameSize / step));
  const maxLag = Math.min(Math.ceil(rate / 60) + 1, Math.floor(samples.length / 2));
  const differences = new Float32Array(maxLag + 1);
  const normalized = new Float32Array(maxLag + 1);
  normalized[0] = 1;
  return (frame: Float32Array): number | null => {
    let energy = 0;
    for (let i = 0; i < samples.length; i++) {
      let total = 0;
      for (let k = 0; k < step; k++) total += frame[i * step + k];
      const value = total / step;
      samples[i] = value;
      energy += value * value;
    }
    if (energy < samples.length * 0.015 ** 2) return null;
    let cumulative = 0;
    for (let lag = 1; lag <= maxLag; lag++) {
      let difference = 0;
      for (let i = 0; i < samples.length - maxLag; i++) {
        const d = samples[i] - samples[i + lag];
        difference += d * d;
      }
      differences[lag] = difference;
      cumulative += difference;
      normalized[lag] = cumulative ? difference * lag / cumulative : 1;
      // First sufficiently periodic trough, refined with a parabola.
      if (lag < 3) continue;
      const a = normalized[lag - 2], b = normalized[lag - 1], c = normalized[lag];
      if (b >= 0.15 || b >= a || b > c) continue;
      // Refine on the raw differences. Normalization tilts the trough
      // just enough to bias notes on the ±50 cent boundary.
      const left = differences[lag - 2], center = differences[lag - 1], right = differences[lag];
      const period = lag - 1 + (left - right) / (2 * (left + right - 2 * center));
      const hz = rate / period;
      return hz >= 60 && hz <= 1500 ? frequencyToMidi(hz) : null;
    }
    return null;
  };
}

export interface PracticeMic {
  readonly windowMs: number;
  read: (elapsedMs?: number, onPitch?: (ageMs: number, midi: number) => void) => number | null;
  stop: () => void;
}

export async function openMicrophone(signal: AbortSignal, onEnded: () => void): Promise<PracticeMic> {
  const ctx = new AudioContext();
  let stream: MediaStream | undefined;
  const stop = () => {
    signal.removeEventListener('abort', stop);
    stream?.getTracks().forEach(track => track.stop());
    if (ctx.state !== 'closed') void ctx.close().catch(() => {});
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    signal.throwIfAborted();
    await ctx.resume();
    signal.throwIfAborted();
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, autoGainControl: false, noiseSuppression: false },
    });
    // Permission dialogs can outlive the page or the practice session.
    signal.throwIfAborted();
    stream.getAudioTracks()[0].addEventListener('ended', onEnded, { once: true });
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    const frameSize = ctx.sampleRate > 56000 ? 4096 : 2048;
    // A short rolling window lets a delayed UI frame read the actual audio
    // between paints. Never extrapolate a voiced pitch over an unseen gap.
    analyser.fftSize = frameSize * 8;
    source.connect(analyser);
    const buffer = new Float32Array(analyser.fftSize);
    const detect = createVocalDetector(ctx.sampleRate, frameSize);
    const historyMs = (buffer.length - frameSize) * 1000 / ctx.sampleRate;
    return {
      windowMs: frameSize * 1000 / ctx.sampleRate,
      stop,
      read(elapsedMs = 0, onPitch) {
        if (ctx.state !== 'running') return null;
        analyser.getFloatTimeDomainData(buffer);
        const available = Math.max(0, Math.min(elapsedMs - 10, historyMs));
        let current = null;
        for (let age = 20 * Math.floor(available / 20); age >= 0; age -= 20) {
          const end = buffer.length - Math.round(age * ctx.sampleRate / 1000);
          current = detect(buffer.subarray(end - frameSize, end));
          if (current != null) onPitch?.(age, current);
        }
        return current;
      },
    };
  } catch (error) {
    stop();
    throw error;
  }
}
