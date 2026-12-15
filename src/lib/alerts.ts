import type { AlgoChimePreset } from '../types/algo.ts';
import type { OiAnomalyEvent } from '../types/market.ts';

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  try {
    const AudioCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return null;
    if (!audioCtx) audioCtx = new AudioCtor();
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume();
    }
    return audioCtx;
  } catch {
    return null;
  }
}

export const ALGO_CHIME_PRESETS: Array<{
  id: AlgoChimePreset;
  label: string;
  description: string;
}> = [
  { id: 'classic', label: 'Classic', description: 'Clean dual-tone trading chime' },
  { id: 'bell', label: 'Warm Bell', description: 'Soft resonant bell harmonics' },
  { id: 'pulse', label: 'Crisp Pulse', description: 'Short high-clarity desk ping' },
  { id: 'radar', label: 'Radar Sweep', description: '3-note directional arpeggio' },
  { id: 'chime', label: 'Soft Chord', description: 'Gentle harmonic triad alert' },
  { id: 'off', label: 'Muted', description: 'No audio chime' },
];

export type AlgoChimeEventType = 'entry' | 'exit_profit' | 'exit_loss';

function scheduleTone(
  ctx: AudioContext,
  opts: {
    type: OscillatorType;
    freq: number;
    startOffset: number;
    duration: number;
    peakGain: number;
  },
): void {
  const now = ctx.currentTime + opts.startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = opts.type;
  osc.frequency.setValueAtTime(opts.freq, now);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.001, opts.peakGain), now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + opts.duration);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + opts.duration + 0.02);
}

export function playAlgoTradeChime(
  eventType: AlgoChimeEventType,
  preset: AlgoChimePreset = 'classic',
  volume = 0.6,
): void {
  if (preset === 'off') return;
  const ctx = getAudioContext();
  if (!ctx) return;

  const vol = Math.max(0.1, Math.min(1, volume));
  const peak = 0.11 * vol;

  try {
    if (preset === 'classic') {
      const notes =
        eventType === 'entry'
          ? [587.33, 880] // D5 -> A5
          : eventType === 'exit_profit'
            ? [659.25, 987.77, 1318.5] // E5 -> B5 -> E6
            : [493.88, 369.99]; // B4 -> F#4
      notes.forEach((freq, idx) => {
        scheduleTone(ctx, {
          type: 'sine',
          freq,
          startOffset: idx * 0.09,
          duration: 0.22,
          peakGain: peak,
        });
      });
    } else if (preset === 'bell') {
      const base =
        eventType === 'entry' ? 784 : eventType === 'exit_profit' ? 1046.5 : 523.25;
      const second =
        eventType === 'entry' ? 1174.66 : eventType === 'exit_profit' ? 1318.5 : 392;
      scheduleTone(ctx, { type: 'triangle', freq: base, startOffset: 0, duration: 0.36, peakGain: peak });
      scheduleTone(ctx, { type: 'sine', freq: base * 2, startOffset: 0, duration: 0.22, peakGain: peak * 0.35 });
      scheduleTone(ctx, { type: 'triangle', freq: second, startOffset: 0.12, duration: 0.4, peakGain: peak * 0.9 });
    } else if (preset === 'pulse') {
      const seq =
        eventType === 'entry'
          ? [920, 1180]
          : eventType === 'exit_profit'
            ? [1040, 1380]
            : [540, 410];
      seq.forEach((freq, idx) => {
        scheduleTone(ctx, {
          type: 'square',
          freq,
          startOffset: idx * 0.075,
          duration: 0.09,
          peakGain: peak * 0.42,
        });
      });
    } else if (preset === 'radar') {
      const arp =
        eventType === 'entry'
          ? [523.25, 659.25, 783.99]
          : eventType === 'exit_profit'
            ? [659.25, 880, 1174.66, 1318.5]
            : [659.25, 523.25, 392];
      arp.forEach((freq, idx) => {
        scheduleTone(ctx, {
          type: 'triangle',
          freq,
          startOffset: idx * 0.07,
          duration: 0.16,
          peakGain: peak * 0.85,
        });
      });
    } else if (preset === 'chime') {
      const chord =
        eventType === 'entry'
          ? [523.25, 659.25, 783.99] // C major
          : eventType === 'exit_profit'
            ? [587.33, 739.99, 880, 1174.66] // D major bright
            : [440, 523.25, 622.25]; // A diminished alert
      chord.forEach((freq, idx) => {
        scheduleTone(ctx, {
          type: 'sine',
          freq,
          startOffset: idx * 0.025,
          duration: 0.45,
          peakGain: peak * 0.55,
        });
      });
    }
  } catch {
    // Ignore audio context restrictions
  }
}

export function dispatchAlgoTradeNotification(opts: {
  title: string;
  body: string;
  tag?: string;
}): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  try {
    new Notification(opts.title, {
      body: opts.body,
      tag: opts.tag || `kitepulse-algo-${Date.now()}`,
    });
  } catch {
    // Ignore notification dispatch failures inside restricted iframes
  }
}

export function playAnomalyChime(implication: OiAnomalyEvent['implication']): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    const baseFreq = implication === 'Bullish' ? 660 : implication === 'Bearish' ? 440 : 550;
    const secondFreq = implication === 'Bullish' ? 880 : implication === 'Bearish' ? 350 : 660;

    osc.type = 'sine';
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.setValueAtTime(secondFreq, now + 0.08);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.06, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.26);
  } catch {
    // Ignore audio context restrictions
  }
}

export function dispatchBrowserAnomalyNotification(event: OiAnomalyEvent): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  try {
    new Notification(`${event.symbol} · ${event.category}`, {
      body: `${event.summary} | LTP ₹${event.ltp.toFixed(2)} (${event.implication})`,
      tag: `${event.symbol}-${event.strike}-${event.optt}`,
    });
  } catch {
    // Ignore notification dispatch failures inside restricted iframes
  }
}
