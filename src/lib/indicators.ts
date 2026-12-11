import type { CandlePoint } from '../types/market.ts';

export interface LinePoint {
  time: number;
  value: number;
}

export interface BollingerOutput {
  upper: LinePoint[];
  middle: LinePoint[];
  lower: LinePoint[];
}

export interface MacdOutput {
  macd: LinePoint[];
  signal: LinePoint[];
  histogram: Array<{ time: number; value: number; color: string }>;
}

export function computeHeikinAshi(candles: CandlePoint[]): CandlePoint[] {
  if (!candles.length) return [];
  const out: CandlePoint[] = [];

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const haClose = (c.open + c.high + c.low + c.close) / 4;
    const prev = i > 0 ? out[i - 1] : null;
    const haOpen = prev ? (prev.open + prev.close) / 2 : (c.open + c.close) / 2;
    const haHigh = Math.max(c.high, haOpen, haClose);
    const haLow = Math.min(c.low, haOpen, haClose);

    out.push({
      time: c.time,
      open: Number(haOpen.toFixed(2)),
      high: Number(haHigh.toFixed(2)),
      low: Number(haLow.toFixed(2)),
      close: Number(haClose.toFixed(2)),
      volume: c.volume,
    });
  }
  return out;
}

export function computeEma(candles: CandlePoint[], period: number): LinePoint[] {
  if (candles.length < period || period <= 0) return [];
  const k = 2 / (period + 1);
  const out: LinePoint[] = [];

  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += candles[i].close;
  }
  let ema = sum / period;
  out.push({ time: candles[period - 1].time, value: Number(ema.toFixed(2)) });

  for (let i = period; i < candles.length; i++) {
    ema = candles[i].close * k + ema * (1 - k);
    out.push({ time: candles[i].time, value: Number(ema.toFixed(2)) });
  }
  return out;
}

export function computeVwap(candles: CandlePoint[]): LinePoint[] {
  if (!candles.length) return [];
  const out: LinePoint[] = [];
  let cumPv = 0;
  let cumVol = 0;
  let currentDay = -1;

  for (const c of candles) {
    // Reset VWAP on new trading day (time is IST shifted epoch seconds)
    const dayKey = Math.floor(c.time / 86400);
    if (dayKey !== currentDay) {
      cumPv = 0;
      cumVol = 0;
      currentDay = dayKey;
    }
    const typical = (c.high + c.low + c.close) / 3;
    const vol = Math.max(1, c.volume);
    cumPv += typical * vol;
    cumVol += vol;
    out.push({ time: c.time, value: Number((cumPv / cumVol).toFixed(2)) });
  }
  return out;
}

export function computeBollingerBands(
  candles: CandlePoint[],
  period = 20,
  mult = 2,
): BollingerOutput {
  const upper: LinePoint[] = [];
  const middle: LinePoint[] = [];
  const lower: LinePoint[] = [];
  if (candles.length < period) return { upper, middle, lower };

  for (let i = period - 1; i < candles.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      sum += candles[j].close;
    }
    const mean = sum / period;

    let sqSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = candles[j].close - mean;
      sqSum += diff * diff;
    }
    const std = Math.sqrt(sqSum / period);
    const t = candles[i].time;

    middle.push({ time: t, value: Number(mean.toFixed(2)) });
    upper.push({ time: t, value: Number((mean + mult * std).toFixed(2)) });
    lower.push({ time: t, value: Number((mean - mult * std).toFixed(2)) });
  }
  return { upper, middle, lower };
}

export function computeRsi(candles: CandlePoint[], period = 14): LinePoint[] {
  if (candles.length <= period) return [];
  const out: LinePoint[] = [];

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    if (diff >= 0) gainSum += diff;
    else lossSum += -diff;
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  const firstRsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  out.push({ time: candles[period].time, value: Number(firstRsi.toFixed(2)) });

  for (let i = period + 1; i < candles.length; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    const rsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    out.push({ time: candles[i].time, value: Number(rsi.toFixed(2)) });
  }
  return out;
}

export function computeMacd(
  candles: CandlePoint[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9,
): MacdOutput {
  const fast = computeEma(candles, fastPeriod);
  const slow = computeEma(candles, slowPeriod);
  if (!fast.length || !slow.length) return { macd: [], signal: [], histogram: [] };

  const fastMap = new Map<number, number>();
  for (const p of fast) fastMap.set(p.time, p.value);

  const macdLine: LinePoint[] = [];
  for (const s of slow) {
    const fv = fastMap.get(s.time);
    if (fv !== undefined) {
      macdLine.push({ time: s.time, value: Number((fv - s.value).toFixed(2)) });
    }
  }

  if (macdLine.length < signalPeriod) {
    return { macd: macdLine, signal: [], histogram: [] };
  }

  const k = 2 / (signalPeriod + 1);
  let sum = 0;
  for (let i = 0; i < signalPeriod; i++) sum += macdLine[i].value;
  let sig = sum / signalPeriod;

  const signal: LinePoint[] = [];
  const histogram: Array<{ time: number; value: number; color: string }> = [];

  for (let i = signalPeriod - 1; i < macdLine.length; i++) {
    if (i > signalPeriod - 1) {
      sig = macdLine[i].value * k + sig * (1 - k);
    }
    const histVal = Number((macdLine[i].value - sig).toFixed(2));
    signal.push({ time: macdLine[i].time, value: Number(sig.toFixed(2)) });
    histogram.push({
      time: macdLine[i].time,
      value: histVal,
      color: histVal >= 0 ? 'rgba(16, 185, 129, 0.55)' : 'rgba(244, 63, 94, 0.55)',
    });
  }

  return { macd: macdLine, signal, histogram };
}
