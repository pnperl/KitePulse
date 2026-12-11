import { blackScholesPrice, calcIvAndGreeks } from '../src/lib/blackScholes.ts';
import {
  INDEX_CONFIGS,
  type CandlePoint,
  type ChartInterval,
  type ExpiryContract,
  type ExpiriesResponse,
  type IndexSymbol,
  type OptionChainResponse,
  type OptionChainRow,
  type TickUpdate,
} from '../src/types/market.ts';

interface SampleIndexState {
  spot: number;
  prevClose: number;
  baseIv: number;
}

const SAMPLE_STATE: Record<IndexSymbol, SampleIndexState> = {
  NIFTY: { spot: 24542.65, prevClose: 24418.2, baseIv: 0.138 },
  BANKNIFTY: { spot: 52685.4, prevClose: 52390.15, baseIv: 0.154 },
  FINNIFTY: { spot: 24184.3, prevClose: 24095.5, baseIv: 0.142 },
  SENSEX: { spot: 80846.85, prevClose: 80420.1, baseIv: 0.135 },
  CRUDEOIL: { spot: 7654.0, prevClose: 7628.0, baseIv: 0.34 },
  CRUDEOILM: { spot: 7655.0, prevClose: 7628.0, baseIv: 0.34 },
  NATURALGAS: { spot: 351.7, prevClose: 342.2, baseIv: 0.56 },
  NATGASMINI: { spot: 351.6, prevClose: 342.1, baseIv: 0.56 },
  GOLD: { spot: 129867.0, prevClose: 130082.0, baseIv: 0.17 },
  GOLDM: { spot: 128870.0, prevClose: 128981.0, baseIv: 0.17 },
  SILVER: { spot: 159796.0, prevClose: 160745.0, baseIv: 0.25 },
  SILVERM: { spot: 161051.0, prevClose: 162031.0, baseIv: 0.25 },
  COPPER: { spot: 1169.65, prevClose: 1176.25, baseIv: 0.22 },
  ZINC: { spot: 355.85, prevClose: 356.1, baseIv: 0.21 },
};

const SAMPLE_EXPIRIES: Record<IndexSymbol, Array<{ code: string; label: string; dte: number }>> = {
  NIFTY: [
    { code: '15DEC26', label: '15 Dec 2026 (Weekly)', dte: 5.4 },
    { code: '22DEC26', label: '22 Dec 2026 (Weekly)', dte: 12.4 },
    { code: '29DEC26', label: '29 Dec 2026 (Monthly)', dte: 19.4 },
  ],
  BANKNIFTY: [
    { code: '29DEC26', label: '29 Dec 2026 (Monthly)', dte: 19.4 },
    { code: '28JAN27', label: '28 Jan 2027 (Monthly)', dte: 49.4 },
  ],
  FINNIFTY: [
    { code: '29DEC26', label: '29 Dec 2026 (Monthly)', dte: 19.4 },
    { code: '28JAN27', label: '28 Jan 2027 (Monthly)', dte: 49.4 },
  ],
  SENSEX: [
    { code: '18DEC26', label: '18 Dec 2026 (Weekly)', dte: 8.4 },
    { code: '25DEC26', label: '25 Dec 2026 (Monthly)', dte: 15.4 },
  ],
  CRUDEOIL: [
    { code: '16DEC26', label: '16 Dec 2026 (MCX Opt)', dte: 6.2 },
    { code: '15JAN27', label: '15 Jan 2027 (MCX Opt)', dte: 36.2 },
  ],
  CRUDEOILM: [
    { code: '16DEC26', label: '16 Dec 2026 (MCX Opt)', dte: 6.2 },
    { code: '15JAN27', label: '15 Jan 2027 (MCX Opt)', dte: 36.2 },
  ],
  NATURALGAS: [
    { code: '23DEC26', label: '23 Dec 2026 (MCX Opt)', dte: 13.2 },
    { code: '21JAN27', label: '21 Jan 2027 (MCX Opt)', dte: 42.2 },
  ],
  NATGASMINI: [
    { code: '23DEC26', label: '23 Dec 2026 (MCX Opt)', dte: 13.2 },
    { code: '21JAN27', label: '21 Jan 2027 (MCX Opt)', dte: 42.2 },
  ],
  GOLD: [
    { code: '31DEC26', label: '31 Dec 2026 (MCX Opt)', dte: 21.2 },
    { code: '29JAN27', label: '29 Jan 2027 (MCX Opt)', dte: 50.2 },
  ],
  GOLDM: [
    { code: '29DEC26', label: '29 Dec 2026 (MCX Opt)', dte: 19.2 },
    { code: '29JAN27', label: '29 Jan 2027 (MCX Opt)', dte: 50.2 },
  ],
  SILVER: [
    { code: '28DEC26', label: '28 Dec 2026 (MCX Opt)', dte: 18.2 },
    { code: '25JAN27', label: '25 Jan 2027 (MCX Opt)', dte: 46.2 },
  ],
  SILVERM: [
    { code: '28DEC26', label: '28 Dec 2026 (MCX Opt)', dte: 18.2 },
    { code: '25JAN27', label: '25 Jan 2027 (MCX Opt)', dte: 46.2 },
  ],
  COPPER: [
    { code: '23DEC26', label: '23 Dec 2026 (MCX Opt)', dte: 13.2 },
    { code: '21JAN27', label: '21 Jan 2027 (MCX Opt)', dte: 42.2 },
  ],
  ZINC: [
    { code: '23DEC26', label: '23 Dec 2026 (MCX Opt)', dte: 13.2 },
    { code: '21JAN27', label: '21 Jan 2027 (MCX Opt)', dte: 42.2 },
  ],
};

function seededRandom(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

// Track active simulated contract metadata for streaming sample ticks
interface SampleTokenMeta {
  exch: string;
  token: string;
  symbol: IndexSymbol;
  strike?: number;
  optt?: 'CE' | 'PE';
  dteDays?: number;
  lp: number;
  oi: number;
  vol: number;
}

const sampleTokenRegistry = new Map<string, SampleTokenMeta>();

function makeOptionToken(symbol: IndexSymbol, expIdx: number, strike: number, optt: 'CE' | 'PE'): string {
  const symOffset: Record<IndexSymbol, number> = {
    NIFTY: 40000,
    BANKNIFTY: 50000,
    FINNIFTY: 60000,
    SENSEX: 70000,
    CRUDEOIL: 810000,
    CRUDEOILM: 815000,
    NATURALGAS: 820000,
    NATGASMINI: 825000,
    GOLD: 830000,
    GOLDM: 835000,
    SILVER: 840000,
    SILVERM: 845000,
    COPPER: 850000,
    ZINC: 855000,
  };
  const cfg = INDEX_CONFIGS[symbol];
  const sideOffset = optt === 'CE' ? 1 : 2;
  return String(symOffset[symbol] + expIdx * 3000 + Math.floor(strike / Math.max(1, cfg.step)) * 10 + sideOffset);
}

export function getSampleExpiries(symbol: IndexSymbol): ExpiriesResponse {
  const cfg = INDEX_CONFIGS[symbol];
  const st = SAMPLE_STATE[symbol];
  const atm = Math.round(st.spot / cfg.step) * cfg.step;
  const list = SAMPLE_EXPIRIES[symbol];

  const contracts: ExpiryContract[] = list.map((exp) => ({
    tsym: `${symbol}${exp.code}C${atm}`,
    label: exp.label,
    expiryDate: exp.code,
    dteDays: exp.dte,
    instname: cfg.segment === 'MCX' ? 'OPTFUT' : 'OPTIDX',
  }));

  return {
    mode: 'sample',
    symbol,
    spot: Number(st.spot.toFixed(2)),
    spotPrevClose: st.prevClose,
    atm,
    contracts,
  };
}

export function getSampleOptionChain(
  symbol: IndexSymbol,
  refTsym: string,
  count: number,
): OptionChainResponse {
  const cfg = INDEX_CONFIGS[symbol];
  const st = SAMPLE_STATE[symbol];
  const spot = Number(st.spot.toFixed(2));
  const atm = Math.round(spot / cfg.step) * cfg.step;
  const list = SAMPLE_EXPIRIES[symbol];

  let expIdx = 0;
  if (refTsym) {
    const found = list.findIndex((e) => refTsym.includes(e.code));
    if (found >= 0) expIdx = found;
  }
  const activeExp = list[expIdx];
  const dteYears = activeExp.dte / 365.0;

  // Register spot token
  const spotKey = `${cfg.spotExch}|${cfg.spotToken}`;
  sampleTokenRegistry.set(spotKey, {
    exch: cfg.spotExch,
    token: cfg.spotToken,
    symbol,
    lp: spot,
    oi: 0,
    vol: 0,
  });

  const rows: OptionChainRow[] = [];
  for (let i = -count; i <= count; i++) {
    const strike = atm + i * cfg.step;
    const moneyness = (strike - spot) / spot;

    // Realistic NSE Volatility Smile (put skew higher than call skew)
    const smileSkew =
      moneyness < 0
        ? Math.abs(moneyness) * 1.45 + moneyness * moneyness * 4.5
        : moneyness * 0.45 + moneyness * moneyness * 4.0;
    const ceIv = Math.max(0.08, st.baseIv + smileSkew * 0.65);
    const peIv = Math.max(0.085, st.baseIv + smileSkew * 0.85 + 0.008);

    const ceBs = blackScholesPrice(spot, strike, dteYears, 0.07, ceIv, 'CE');
    const peBs = blackScholesPrice(spot, strike, dteYears, 0.07, peIv, 'PE');

    const ceLp = Number(Math.max(0.55, ceBs.price).toFixed(2));
    const peLp = Number(Math.max(0.55, peBs.price).toFixed(2));

    // Realistic OI distribution: Call walls above ATM, Put support walls below ATM, extra spikes at round 500s
    const roundBonus = strike % (cfg.step * 5) === 0 ? 1.85 : strike % (cfg.step * 2) === 0 ? 1.25 : 0.85;
    const distFromAtm = Math.abs(i);
    const ceBias = i >= 0 ? Math.exp(-Math.pow((i - 3) / 4.2, 2)) : Math.exp(-distFromAtm * 0.35) * 0.45;
    const peBias = i <= 0 ? Math.exp(-Math.pow((i + 3) / 4.2, 2)) : Math.exp(-distFromAtm * 0.35) * 0.45;

    const baseScale = symbol === 'NIFTY' ? 8800000 : symbol === 'BANKNIFTY' ? 3200000 : 1850000;
    const ceOi = Math.round(baseScale * ceBias * roundBonus * (0.78 + seededRandom(strike + 11) * 0.44));
    const peOi = Math.round(baseScale * peBias * roundBonus * (0.78 + seededRandom(strike + 29) * 0.44));

    const ceOiChg = Math.round(ceOi * (seededRandom(strike + 7) * 0.32 - 0.1));
    const peOiChg = Math.round(peOi * (seededRandom(strike + 19) * 0.36 - 0.08));

    const ceVol = Math.round(ceOi * (2.2 + seededRandom(strike + 3) * 3.8));
    const peVol = Math.round(peOi * (2.2 + seededRandom(strike + 13) * 3.8));

    const ceToken = makeOptionToken(symbol, expIdx, strike, 'CE');
    const peToken = makeOptionToken(symbol, expIdx, strike, 'PE');
    const ceTsym = `${symbol}${activeExp.code}C${strike}`;
    const peTsym = `${symbol}${activeExp.code}P${strike}`;

    const cePrevClose = Number(Math.max(0.5, ceLp * (1 - (seededRandom(strike + 41) * 0.18 - 0.09))).toFixed(2));
    const pePrevClose = Number(Math.max(0.5, peLp * (1 - (seededRandom(strike + 53) * 0.18 - 0.09))).toFixed(2));

    const ceGreeks = calcIvAndGreeks(ceLp, spot, strike, dteYears, 'CE');
    const peGreeks = calcIvAndGreeks(peLp, spot, strike, dteYears, 'PE');

    sampleTokenRegistry.set(`${cfg.optExch}|${ceToken}`, {
      exch: cfg.optExch,
      token: ceToken,
      symbol,
      strike,
      optt: 'CE',
      dteDays: activeExp.dte,
      lp: ceLp,
      oi: ceOi,
      vol: ceVol,
    });

    sampleTokenRegistry.set(`${cfg.optExch}|${peToken}`, {
      exch: cfg.optExch,
      token: peToken,
      symbol,
      strike,
      optt: 'PE',
      dteDays: activeExp.dte,
      lp: peLp,
      oi: peOi,
      vol: peVol,
    });

    rows.push({
      strike,
      CE: {
        exch: cfg.optExch,
        token: ceToken,
        tsym: ceTsym,
        lp: ceLp,
        prevClose: cePrevClose,
        chgPct: Number((((ceLp - cePrevClose) / cePrevClose) * 100).toFixed(2)),
        oi: ceOi,
        oiChg: ceOiChg,
        vol: ceVol,
        bid: Number(Math.max(0.05, ceLp - 0.15).toFixed(2)),
        ask: Number((ceLp + 0.15).toFixed(2)),
        ...ceGreeks,
      },
      PE: {
        exch: cfg.optExch,
        token: peToken,
        tsym: peTsym,
        lp: peLp,
        prevClose: pePrevClose,
        chgPct: Number((((peLp - pePrevClose) / pePrevClose) * 100).toFixed(2)),
        oi: peOi,
        oiChg: peOiChg,
        vol: peVol,
        bid: Number(Math.max(0.05, peLp - 0.15).toFixed(2)),
        ask: Number((peLp + 0.15).toFixed(2)),
        ...peGreeks,
      },
    });
  }

  return {
    mode: 'sample',
    symbol,
    spotExch: cfg.spotExch,
    spotToken: cfg.spotToken,
    spotLabel: cfg.label,
    spot,
    spotPrevClose: st.prevClose,
    atm,
    refTsym: `${symbol}${activeExp.code}C${atm}`,
    expiryLabel: activeExp.label,
    dteDays: activeExp.dte,
    rows,
  };
}

export function getSampleCandles(
  exchange: string,
  token: string,
  interval: ChartInterval,
  bars = 110,
): CandlePoint[] {
  const key = `${exchange}|${token}`;
  const meta = sampleTokenRegistry.get(key);
  let anchorPrice = meta?.lp ?? 24542.65;
  if (!meta) {
    for (const cfg of Object.values(INDEX_CONFIGS)) {
      if (cfg.spotToken === token) {
        anchorPrice = SAMPLE_STATE[cfg.symbol].spot;
        break;
      }
    }
  }

  const tfSec = Number(interval) * 60;
  const nowSec = Math.floor(Date.now() / 1000) + 19800; // IST axis
  const endBucket = Math.floor(nowSec / tfSec) * tfSec;

  const isOption = Boolean(meta?.optt);
  const volatility = isOption ? 0.018 : 0.0014;
  const seedBase = Number(token) || 26000;

  // Walk backwards from anchorPrice so the latest bar matches live LTP exactly
  const closes: number[] = new Array(bars);
  closes[bars - 1] = anchorPrice;
  for (let i = bars - 2; i >= 0; i--) {
    const r = seededRandom(seedBase + i * 17 + Number(interval)) - 0.495;
    const prev = closes[i + 1] / (1 + r * volatility);
    closes[i] = Math.max(0.5, Number(prev.toFixed(2)));
  }

  const candles: CandlePoint[] = [];
  for (let i = 0; i < bars; i++) {
    const time = endBucket - (bars - 1 - i) * tfSec;
    const open = i === 0 ? closes[0] : closes[i - 1];
    const close = closes[i];
    const wickScale = Math.max(open, close) * volatility * 0.55;
    const high = Number((Math.max(open, close) + seededRandom(seedBase + i * 31) * wickScale).toFixed(2));
    const low = Number(Math.max(0.05, Math.min(open, close) - seededRandom(seedBase + i * 47) * wickScale).toFixed(2));
    const volBase = isOption ? 185000 : 42000;
    const volume = Math.round(volBase * (0.45 + seededRandom(seedBase + i * 71) * 1.6));
    candles.push({ time, open, high, low, close, volume });
  }
  return candles;
}

let sampleTickCounter = 0;

export function generateSampleTicks(symbol: IndexSymbol): TickUpdate[] {
  sampleTickCounter += 1;
  const cfg = INDEX_CONFIGS[symbol];
  const st = SAMPLE_STATE[symbol];
  const drift = (Math.random() - 0.498) * (cfg.step * 0.14);
  st.spot = Number(Math.max(cfg.step * 2, st.spot + drift).toFixed(2));
  const atm = Math.round(st.spot / cfg.step) * cfg.step;

  const ticks: TickUpdate[] = [
    {
      e: cfg.spotExch,
      tk: cfg.spotToken,
      lp: st.spot,
      pc: Number((((st.spot - st.prevClose) / st.prevClose) * 100).toFixed(2)),
    },
  ];

  // Collect registered contracts for this symbol
  const symContracts: SampleTokenMeta[] = [];
  for (const meta of sampleTokenRegistry.values()) {
    if (meta.symbol === symbol && meta.optt && meta.strike) {
      symContracts.push(meta);
    }
  }

  // Periodically inject an institutional OI writing / short-covering burst near ATM
  let burstToken: string | null = null;
  if (sampleTickCounter % 9 === 0 && symContracts.length > 0) {
    const nearAtm = symContracts.filter((m) => Math.abs((m.strike || 0) - atm) <= cfg.step * 3);
    const pool = nearAtm.length > 0 ? nearAtm : symContracts;
    const chosen = pool[Math.floor(Math.random() * pool.length)];
    if (chosen) {
      burstToken = `${chosen.exch}|${chosen.token}`;
    }
  }

  for (const meta of symContracts) {
    const key = `${meta.exch}|${meta.token}`;
    const isBurst = key === burstToken;
    if (!isBurst && Math.random() > 0.42) continue;

    const dteYears = (meta.dteDays || 6) / 365.0;
    const bs = blackScholesPrice(st.spot, meta.strike!, dteYears, 0.07, st.baseIv, meta.optt!);
    let nextLp: number;
    let oiDelta: number;
    let volDelta: number;

    if (isBurst) {
      const isCovering = Math.random() < 0.25;
      const magnitude = Math.round(Math.max(48000, meta.oi * (0.024 + Math.random() * 0.025)));
      if (isCovering) {
        oiDelta = -magnitude;
        nextLp = Number(Math.max(0.5, meta.lp * (1 + 0.015 + Math.random() * 0.015)).toFixed(2));
      } else {
        oiDelta = magnitude;
        const isLongBuildup = Math.random() < 0.22;
        nextLp = isLongBuildup
          ? Number(Math.max(0.5, meta.lp * (1 + 0.014 + Math.random() * 0.012)).toFixed(2))
          : Number(Math.max(0.5, meta.lp * (1 - 0.008 - Math.random() * 0.012)).toFixed(2));
      }
      volDelta = Math.round(Math.abs(oiDelta) * 2.2);
    } else {
      const microNoise = (Math.random() - 0.5) * Math.max(0.1, meta.lp * 0.004);
      nextLp = Number(Math.max(0.05, meta.lp * 0.7 + bs.price * 0.3 + microNoise).toFixed(2));
      oiDelta = Math.round((Math.random() - 0.46) * 4500);
      volDelta = Math.round(Math.random() * 14500);
    }

    meta.lp = nextLp;
    meta.oi = Math.max(1000, meta.oi + oiDelta);
    meta.vol += volDelta;

    ticks.push({
      e: meta.exch,
      tk: meta.token,
      lp: meta.lp,
      oi: meta.oi,
      v: meta.vol,
      bp1: Number(Math.max(0.05, meta.lp - 0.1).toFixed(2)),
      sp1: Number((meta.lp + 0.1).toFixed(2)),
    });
  }

  return ticks;
}
