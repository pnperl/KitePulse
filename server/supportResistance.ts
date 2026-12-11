import {
  INDEX_CONFIGS,
  type CandlePoint,
  type DataMode,
  type IndexSymbol,
  type SrTimeframe,
  type SupportResistanceResponse,
  type TimeframeSrSummary,
  type VerifiedSrLevel,
} from '../src/types/market.ts';

interface SwingPivot {
  price: number;
  timeframe: SrTimeframe;
  kind: 'high' | 'low';
  time: number;
  weight: number;
}

interface ZoneCluster {
  pivots: SwingPivot[];
  weightedSum: number;
  weightTotal: number;
  minPrice: number;
  maxPrice: number;
}

export interface SrOiWallInput {
  strike: number;
  oi: number;
}

export interface ComputeVerifiedSrInput {
  symbol: IndexSymbol;
  mode: DataMode;
  spot: number;
  candlesByTf: Record<SrTimeframe, CandlePoint[]>;
  topCeWalls?: SrOiWallInput[];
  topPeWalls?: SrOiWallInput[];
}

const TF_ORDER: SrTimeframe[] = ['5m', '15m', '1H', '1D'];

const TF_CONFIG: Record<
  SrTimeframe,
  { lookback: number; weight: number; minBarGap: number; zoneMult: number }
> = {
  '5m': { lookback: 3, weight: 1.0, minBarGap: 4, zoneMult: 0.45 },
  '15m': { lookback: 3, weight: 1.6, minBarGap: 3, zoneMult: 0.5 },
  '1H': { lookback: 3, weight: 2.5, minBarGap: 3, zoneMult: 0.55 },
  '1D': { lookback: 2, weight: 3.4, minBarGap: 2, zoneMult: 0.55 },
};

function computeAtr(candles: CandlePoint[], period = 14): number {
  if (candles.length < 3) return 0;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close),
    );
    if (Number.isFinite(tr) && tr >= 0) trs.push(tr);
  }
  if (!trs.length) return 0;
  const slice = trs.slice(-Math.min(period, trs.length));
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

function computeEma(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let ema = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
}

function detectTfTrend(candles: CandlePoint[]): 'Uptrend' | 'Downtrend' | 'Sideways' {
  if (candles.length < 10) return 'Sideways';
  const closes = candles.map((c) => c.close).filter((v) => Number.isFinite(v) && v > 0);
  if (closes.length < 10) return 'Sideways';
  const ema9 = computeEma(closes, 9);
  const ema21 = computeEma(closes, Math.min(21, closes.length));
  if (!ema9 || !ema21 || ema21 <= 0) return 'Sideways';
  const diffPct = ((ema9 - ema21) / ema21) * 100;
  if (diffPct > 0.14) return 'Uptrend';
  if (diffPct < -0.14) return 'Downtrend';
  return 'Sideways';
}

function extractSwingPivots(candles: CandlePoint[], tf: SrTimeframe): SwingPivot[] {
  const cfg = TF_CONFIG[tf];
  const n = candles.length;
  if (n < cfg.lookback * 2 + 1) return [];

  const pivots: SwingPivot[] = [];
  const L = cfg.lookback;

  for (let i = L; i < n - L; i++) {
    const cur = candles[i];
    let isHigh = true;
    let isLow = true;

    for (let j = i - L; j <= i + L; j++) {
      if (j === i) continue;
      if (candles[j].high > cur.high) isHigh = false;
      if (candles[j].low < cur.low) isLow = false;
      if (!isHigh && !isLow) break;
    }

    // Recency multiplier: newer structure carries slightly more weight
    const recencyBoost = 0.8 + 0.4 * (i / Math.max(1, n - 1));

    if (isHigh) {
      pivots.push({
        price: cur.high,
        timeframe: tf,
        kind: 'high',
        time: cur.time,
        weight: cfg.weight * recencyBoost,
      });
    }
    if (isLow) {
      pivots.push({
        price: cur.low,
        timeframe: tf,
        kind: 'low',
        time: cur.time,
        weight: cfg.weight * recencyBoost,
      });
    }
  }

  // Always include major period high & low extrema (excluding the live unclosed bar)
  const settled = candles.slice(0, Math.max(1, n - 1));
  let maxBar = settled[0];
  let minBar = settled[0];
  for (const c of settled) {
    if (c.high > maxBar.high) maxBar = c;
    if (c.low < minBar.low) minBar = c;
  }
  if (maxBar) {
    pivots.push({
      price: maxBar.high,
      timeframe: tf,
      kind: 'high',
      time: maxBar.time,
      weight: cfg.weight * 1.25,
    });
  }
  if (minBar) {
    pivots.push({
      price: minBar.low,
      timeframe: tf,
      kind: 'low',
      time: minBar.time,
      weight: cfg.weight * 1.25,
    });
  }

  return pivots;
}

function formatOiCompact(oi: number): string {
  if (oi >= 1e7) return `${(oi / 1e7).toFixed(2)}Cr`;
  if (oi >= 1e5) return `${(oi / 1e5).toFixed(1)}L`;
  if (oi >= 1e3) return `${(oi / 1e3).toFixed(1)}K`;
  return String(Math.round(oi));
}

function roundForSymbol(price: number, symbol: IndexSymbol): number {
  const step = INDEX_CONFIGS[symbol].step;
  if (step >= 50) return Number(price.toFixed(1));
  return Number(price.toFixed(2));
}

/**
 * Computes mathematically verified Support & Resistance zones across 5m, 15m, 1H, and 1D candles:
 * 1. Extracts fractal swing highs/lows per timeframe.
 * 2. Clusters nearby pivots using an ATR-scaled tolerance band.
 * 3. Verifies every zone against raw candles for distinct non-adjacent touches, wick rejections,
 *    and polarity flips (old resistance becoming support or vice versa).
 * 4. Cross-checks against live Option Chain Call/Put OI walls for chart + OI confluence.
 */
export function computeVerifiedSupportResistance(
  input: ComputeVerifiedSrInput,
): SupportResistanceResponse {
  const { symbol, mode, candlesByTf, topCeWalls = [], topPeWalls = [] } = input;

  // Resolve spot from explicit live spot or latest available close
  let spot = input.spot;
  if (!Number.isFinite(spot) || spot <= 0) {
    for (const tf of TF_ORDER) {
      const arr = candlesByTf[tf];
      if (arr && arr.length > 0) {
        spot = arr[arr.length - 1].close;
        break;
      }
    }
  }
  spot = Number((spot || 0).toFixed(2));

  // Dynamic ATR-scaled clustering tolerance
  const atr15 = computeAtr(candlesByTf['15m'] || [], 14);
  const atr1h = computeAtr(candlesByTf['1H'] || [], 14);
  const refAtr = atr15 > 0 ? atr15 : atr1h > 0 ? atr1h * 0.5 : spot * 0.004;
  const clusterTol = Math.max(spot * 0.0024, Math.min(spot * 0.0068, refAtr * 0.8));
  const touchHalfBand = Math.max(spot * 0.0014, Math.min(spot * 0.0042, clusterTol * 0.58));

  // 1. Collect all fractal swing pivots across all 4 timeframes
  const allPivots: SwingPivot[] = [];
  for (const tf of TF_ORDER) {
    const bars = candlesByTf[tf] || [];
    if (bars.length > 0) {
      allPivots.push(...extractSwingPivots(bars, tf));
    }
  }

  // Sort by price ascending for clean greedy clustering
  allPivots.sort((a, b) => a.price - b.price);

  // 2. Cluster nearby pivots into zones
  const clusters: ZoneCluster[] = [];
  for (const p of allPivots) {
    const last = clusters[clusters.length - 1];
    if (last) {
      const center = last.weightedSum / last.weightTotal;
      if (Math.abs(p.price - center) <= clusterTol) {
        last.pivots.push(p);
        last.weightedSum += p.price * p.weight;
        last.weightTotal += p.weight;
        last.minPrice = Math.min(last.minPrice, p.price);
        last.maxPrice = Math.max(last.maxPrice, p.price);
        continue;
      }
    }
    clusters.push({
      pivots: [p],
      weightedSum: p.price * p.weight,
      weightTotal: p.weight,
      minPrice: p.price,
      maxPrice: p.price,
    });
  }

  // 3. Verify every candidate cluster against raw OHLC candles across all timeframes
  const verifiedCandidates: VerifiedSrLevel[] = [];

  for (const cl of clusters) {
    const center = cl.weightedSum / cl.weightTotal;
    // Drop levels wildly far from spot (> 14% away) so the ladder stays actionable
    if (spot > 0 && Math.abs(center - spot) / spot > 0.14) continue;

    const zLow = Math.min(cl.minPrice, center - touchHalfBand);
    const zHigh = Math.max(cl.maxPrice, center + touchHalfBand);
    const type: 'resistance' | 'support' = center >= spot ? 'resistance' : 'support';

    const pivotTfSet = new Set<SrTimeframe>(cl.pivots.map((p) => p.timeframe));
    const confirmedTfSet = new Set<SrTimeframe>();

    let totalTouches = 0;
    let totalRejections = 0;
    let rejectedFromBelow = 0; // Acted as resistance (price approached from below & rejected down)
    let rejectedFromAbove = 0; // Acted as support (price approached from above & bounced up)
    let lastTestedAt = 0;

    for (const tf of TF_ORDER) {
      const bars = candlesByTf[tf] || [];
      if (bars.length < 6) continue;
      const tfCfg = TF_CONFIG[tf];
      // Tight price-reaction band so only crisp zone tests & rejections count (not wide drift)
      const atrTf = computeAtr(bars, 14);
      const pad = Math.min(
        spot * (tf === '1D' ? 0.0038 : tf === '1H' ? 0.0028 : 0.0018),
        Math.max(spot * 0.0008, atrTf * 0.32),
      );
      const bandLow = center - pad;
      const bandHigh = center + pad;
      const minGap = Math.max(tfCfg.minBarGap * 2, tf === '5m' ? 12 : tf === '15m' ? 8 : tf === '1H' ? 5 : 3);

      let tfTouches = 0;
      let lastTouchIdx = -999;

      for (let i = 2; i < bars.length - 1; i++) {
        const b = bars[i];
        const prev = bars[i - 1];
        const next = bars[i + 1];
        const entersBand = b.low <= bandHigh && b.high >= bandLow;
        if (!entersBand) continue;
        if (i - lastTouchIdx < minGap) continue;

        // Require true rejection: price tests the zone and closes clearly away from it on this or next bar
        const rejectDown =
          b.high >= bandLow &&
          b.close < center &&
          (prev.close < center || b.open < center) &&
          next.close <= bandHigh;
        const rejectUp =
          b.low <= bandHigh &&
          b.close > center &&
          (prev.close > center || b.open > center) &&
          next.close >= bandLow;

        if (rejectDown || rejectUp) {
          tfTouches += 1;
          totalTouches += 1;
          lastTouchIdx = i;
          if (b.time > lastTestedAt) lastTestedAt = b.time;

          if (rejectDown) {
            rejectedFromBelow += 1;
            totalRejections += 1;
          } else {
            rejectedFromAbove += 1;
            totalRejections += 1;
          }
        }
      }

      if (tfTouches >= 2 || (pivotTfSet.has(tf) && tfTouches >= 1)) {
        confirmedTfSet.add(tf);
      }
    }

    const timeframes = TF_ORDER.filter((tf) => confirmedTfSet.has(tf));
    if (timeframes.length === 0) continue;

    // Check Option Chain OI wall confluence within 0.42% on the matching side of spot
    const wallPool = type === 'resistance' ? topCeWalls : topPeWalls;
    let oiConfluence: string | undefined;
    for (const w of wallPool) {
      const sameSide = type === 'resistance' ? w.strike >= spot * 0.998 : w.strike <= spot * 1.002;
      if (sameSide && spot > 0 && Math.abs(w.strike - center) / spot <= 0.0042) {
        const legTag = type === 'resistance' ? 'CE' : 'PE';
        oiConfluence = `${w.strike} ${legTag} Wall · ${formatOiCompact(w.oi)} OI`;
        break;
      }
    }

    const polarityFlip = rejectedFromBelow >= 1 && rejectedFromAbove >= 1;
    const hasHigherTf = timeframes.includes('1H') || timeframes.includes('1D');

    // Verification gate: reject single-touch lower-TF noise without MTF / higher-TF / OI proof
    if (totalTouches < 2 && !hasHigherTf && !oiConfluence) continue;
    if (totalTouches < 2 && timeframes.length < 2 && !timeframes.includes('1D')) continue;

    // Differentiated Composite Verification Score (35-96)
    let score = 22;
    if (timeframes.includes('1D')) score += 18;
    if (timeframes.includes('1H')) score += 14;
    if (timeframes.includes('15m')) score += 8;
    if (timeframes.includes('5m')) score += 4;

    if (timeframes.length >= 3) score += 10;
    else if (timeframes.length === 2) score += 6;

    // Logarithmic touch & rejection depth so levels differentiate cleanly instead of saturating at 99
    score += Math.min(14, Math.round(Math.log2(Math.max(1, totalTouches) + 1) * 3.8));
    if (polarityFlip) score += 6;
    if (oiConfluence) score += 7;

    const strength = Math.max(35, Math.min(96, Math.round(score)));
    const tier: 'Strong' | 'Verified' | 'Minor' =
      strength >= 76 ? 'Strong' : strength >= 56 ? 'Verified' : 'Minor';

    const distPts = Number((center - spot).toFixed(2));
    const distPct = spot > 0 ? Number(((distPts / spot) * 100).toFixed(2)) : 0;

    const proofParts: string[] = [
      `${totalTouches} verified touch${totalTouches === 1 ? '' : 'es'}`,
      `${totalRejections} rejection${totalRejections === 1 ? '' : 's'}`,
      `${timeframes.join(' + ')}`,
    ];
    if (polarityFlip) proofParts.push('S↔R polarity flip');
    if (oiConfluence) proofParts.push(oiConfluence);

    verifiedCandidates.push({
      id: `${type}-${Math.round(center * 100)}`,
      label: '',
      type,
      price: roundForSymbol(center, symbol),
      zoneLow: roundForSymbol(zLow, symbol),
      zoneHigh: roundForSymbol(zHigh, symbol),
      distancePts: distPts,
      distancePct: distPct,
      touches: totalTouches,
      rejections: totalRejections,
      polarityFlip,
      timeframes,
      strength,
      tier,
      oiConfluence,
      lastTestedAt: lastTestedAt || Math.floor(Date.now() / 1000),
      reason: proofParts.join(' · '),
    });
  }

  // Deduplicate any zones that are still too close together by keeping the higher-strength one
  const minSep = Math.max(spot * 0.0032, clusterTol * 0.9);
  const selectTopLevels = (
    list: VerifiedSrLevel[],
    sortNearest: (a: VerifiedSrLevel, b: VerifiedSrLevel) => number,
    prefix: 'R' | 'S',
  ): VerifiedSrLevel[] => {
    // First rank by strength so stronger MTF levels win over nearby minor levels
    const byStrength = [...list].sort((a, b) => b.strength - a.strength);
    const kept: VerifiedSrLevel[] = [];
    for (const lv of byStrength) {
      if (kept.some((k) => Math.abs(k.price - lv.price) < minSep)) continue;
      kept.push(lv);
    }
    // Sort by proximity to live spot (R1 nearest above, S1 nearest below)
    kept.sort(sortNearest);
    return kept.slice(0, 5).map((lv, idx) => ({
      ...lv,
      label: `${prefix}${idx + 1}`,
    }));
  };

  const resistances = selectTopLevels(
    verifiedCandidates.filter((l) => l.type === 'resistance' && l.price > spot * 1.0005),
    (a, b) => a.price - b.price,
    'R',
  );

  const supports = selectTopLevels(
    verifiedCandidates.filter((l) => l.type === 'support' && l.price < spot * 0.9995),
    (a, b) => b.price - a.price,
    'S',
  );

  // Build per-timeframe summaries
  const timeframeSummaries: TimeframeSrSummary[] = TF_ORDER.map((tf) => {
    const bars = candlesByTf[tf] || [];
    const tfRes = resistances.find((r) => r.timeframes.includes(tf));
    const tfSup = supports.find((s) => s.timeframes.includes(tf));
    return {
      timeframe: tf,
      candleCount: bars.length,
      trend: detectTfTrend(bars),
      nearestSupport: tfSup?.price ?? null,
      nearestResistance: tfRes?.price ?? null,
    };
  });

  const nearestResistance = resistances[0] || null;
  const nearestSupport = supports[0] || null;

  let proximityNote = 'Spot is trading mid-range between verified support and resistance.';
  if (nearestResistance && nearestResistance.distancePct <= 0.45) {
    proximityNote = `Caution: Spot is ${nearestResistance.distancePct.toFixed(2)}% below ${nearestResistance.tier} ${nearestResistance.timeframes.join('+')} Resistance (${nearestResistance.price.toLocaleString('en-IN')}) — wait for confirmed breakout before buying CE.`;
  } else if (nearestSupport && Math.abs(nearestSupport.distancePct) <= 0.45) {
    proximityNote = `Caution: Spot is ${Math.abs(nearestSupport.distancePct).toFixed(2)}% above ${nearestSupport.tier} ${nearestSupport.timeframes.join('+')} Support (${nearestSupport.price.toLocaleString('en-IN')}) — bounce risk if shorting / buying PE.`;
  } else if (nearestSupport && nearestResistance) {
    proximityNote = `Verified range: S1 ${nearestSupport.price.toLocaleString('en-IN')} (${nearestSupport.distancePct.toFixed(2)}%) to R1 ${nearestResistance.price.toLocaleString('en-IN')} (+${nearestResistance.distancePct.toFixed(2)}%).`;
  }

  return {
    symbol,
    mode,
    spot,
    updatedAt: Date.now(),
    resistances,
    supports,
    timeframeSummaries,
    nearestSupport,
    nearestResistance,
    proximityNote,
  };
}
