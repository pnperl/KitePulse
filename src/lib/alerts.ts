import type { OiAnomalyEvent } from '../types/market.ts';

let audioCtx: AudioContext | null = null;

export function playAnomalyChime(implication: OiAnomalyEvent['implication']): void {
  try {
    const AudioCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    if (!audioCtx) audioCtx = new AudioCtor();
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume();
    }

    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();

    const baseFreq = implication === 'Bullish' ? 660 : implication === 'Bearish' ? 440 : 550;
    const secondFreq = implication === 'Bullish' ? 880 : implication === 'Bearish' ? 350 : 660;

    osc.type = 'sine';
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.setValueAtTime(secondFreq, now + 0.08);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.06, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);

    osc.connect(gain);
    gain.connect(audioCtx.destination);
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
