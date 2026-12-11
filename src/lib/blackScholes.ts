import type { OptionChainRow, OptionGreeks } from '../types/market.ts';

function erf(x: number): number {
  const sign = x >= 0 ? 1 : -1;
  const ax = Math.abs(x);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;
  const t = 1.0 / (1.0 + p * ax);
  const y = 1.0 - (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t) * Math.exp(-ax * ax);
  return sign * y;
}

function normCdf(x: number): number {
  return 0.5 * (1.0 + erf(x / Math.SQRT2));
}

function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2.0 * Math.PI);
}

export interface BSPriceResult {
  price: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
}

export function blackScholesPrice(
  S: number,
  K: number,
  T: number,
  r: number,
  sigma: number,
  optType: 'CE' | 'PE',
): BSPriceResult {
  if (T <= 0 || sigma <= 0 || S <= 0 || K <= 0) {
    const intrinsic = optType === 'CE' ? Math.max(0, S - K) : Math.max(0, K - S);
    const delta = optType === 'CE' ? (S > K ? 1 : 0) : S < K ? -1 : 0;
    return { price: intrinsic, delta, gamma: 0, theta: 0, vega: 0 };
  }

  const sqrtT = Math.sqrt(T);
  const d1 = (Math.log(S / K) + (r + 0.5 * sigma * sigma) * T) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  const pdfD1 = normPdf(d1);
  const discount = Math.exp(-r * T);

  let price: number;
  let delta: number;
  let theta: number;

  if (optType === 'CE') {
    const cdfD1 = normCdf(d1);
    const cdfD2 = normCdf(d2);
    price = S * cdfD1 - K * discount * cdfD2;
    delta = cdfD1;
    theta = (-S * pdfD1 * sigma / (2 * sqrtT) - r * K * discount * cdfD2) / 365.0;
  } else {
    const cdfNegD1 = normCdf(-d1);
    const cdfNegD2 = normCdf(-d2);
    price = K * discount * cdfNegD2 - S * cdfNegD1;
    delta = normCdf(d1) - 1.0;
    theta = (-S * pdfD1 * sigma / (2 * sqrtT) + r * K * discount * cdfNegD2) / 365.0;
  }

  const gamma = pdfD1 / (S * sigma * sqrtT);
  const vega = (S * pdfD1 * sqrtT) / 100.0; // per 1% IV move

  return { price, delta, gamma, theta, vega };
}

export function calcIvAndGreeks(
  marketPrice: number,
  spot: number,
  strike: number,
  dteYears: number,
  optType: 'CE' | 'PE',
  riskFreeRate = 0.07,
): OptionGreeks {
  const intrinsic = optType === 'CE' ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
  if (dteYears <= 0 || marketPrice <= intrinsic + 0.02 || spot <= 0 || strike <= 0) {
    const fallbackDelta =
      optType === 'CE' ? (spot >= strike ? 1 : 0) : spot <= strike ? -1 : 0;
    return { iv: 0, delta: fallbackDelta, gamma: 0, theta: 0, vega: 0 };
  }

  let sigma = 0.16;
  for (let i = 0; i < 32; i++) {
    const bs = blackScholesPrice(spot, strike, dteYears, riskFreeRate, sigma, optType);
    const diff = bs.price - marketPrice;
    if (Math.abs(diff) < 1e-3) break;
    const rawVega = bs.vega * 100.0;
    if (rawVega < 1e-6) break;
    sigma = Math.max(0.02, Math.min(2.5, sigma - diff / rawVega));
  }

  const finalBs = blackScholesPrice(spot, strike, dteYears, riskFreeRate, sigma, optType);
  return {
    iv: Number((sigma * 100).toFixed(2)),
    delta: Number(finalBs.delta.toFixed(2)),
    gamma: Number(finalBs.gamma.toFixed(5)),
    theta: Number(finalBs.theta.toFixed(2)),
    vega: Number(finalBs.vega.toFixed(2)),
  };
}

export interface MaxPainPoint {
  strike: number;
  callPain: number;
  putPain: number;
  totalPain: number;
}

export function computeMaxPain(
  rows: OptionChainRow[],
  liveOverrides?: Record<string, { oi?: number }>,
): { maxPainStrike: number | null; curve: MaxPainPoint[] } {
  if (!rows.length) return { maxPainStrike: null, curve: [] };

  const curve: MaxPainPoint[] = rows.map((candidate) => {
    const expirySpot = candidate.strike;
    let callPain = 0;
    let putPain = 0;

    for (const r of rows) {
      if (r.CE) {
        const key = `${r.CE.exch}|${r.CE.token}`;
        const oi = liveOverrides?.[key]?.oi ?? r.CE.oi;
        if (expirySpot > r.strike) {
          callPain += (expirySpot - r.strike) * oi;
        }
      }
      if (r.PE) {
        const key = `${r.PE.exch}|${r.PE.token}`;
        const oi = liveOverrides?.[key]?.oi ?? r.PE.oi;
        if (expirySpot < r.strike) {
          putPain += (r.strike - expirySpot) * oi;
        }
      }
    }

    return {
      strike: expirySpot,
      callPain,
      putPain,
      totalPain: callPain + putPain,
    };
  });

  let best = curve[0];
  for (const pt of curve) {
    if (pt.totalPain < best.totalPain) {
      best = pt;
    }
  }
  return { maxPainStrike: best.strike, curve };
}
