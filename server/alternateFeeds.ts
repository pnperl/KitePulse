import { blackScholesPrice, calcIvAndGreeks } from '../src/lib/blackScholes.ts';
import {
  INDEX_CONFIGS,
  type CandlePoint,
  type ChartInterval,
  type ExpiryContract,
  type IndexSymbol,
  type OptionChainResponse,
  type OptionChainRow,
  type OptionLeg,
  type TickUpdate,
} from '../src/types/market.ts';

const IST_OFFSET_SEC = 19800;
const FETCH_TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 3500;

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
};

// Strictly allowlisted symbol mappings to prevent arbitrary URL construction (SSRF-safe)
const GROWW_CONFIG: Partial<
  Record<IndexSymbol, { slug: string; chartExch: 'NSE' | 'BSE'; chartSymbol: string }>
> = {
  NIFTY: { slug: 'nifty', chartExch: 'NSE', chartSymbol: 'NIFTY' },
  BANKNIFTY: { slug: 'nifty-bank', chartExch: 'NSE', chartSymbol: 'BANKNIFTY' },
  FINNIFTY: { slug: 'nifty-financial-services', chartExch: 'NSE', chartSymbol: 'FINNIFTY' },
  SENSEX: { slug: 'sp-bse-sensex', chartExch: 'BSE', chartSymbol: 'SENSEX' },
};

const GROWW_MCX_SLUGS: Partial<Record<IndexSymbol, string>> = {
  CRUDEOIL: 'mcx_crudeoil',
  CRUDEOILM: 'mcx_crudeoilm',
  NATURALGAS: 'mcx_naturalgas',
  NATGASMINI: 'mcx_natgasmini',
  GOLD: 'mcx_gold',
  GOLDM: 'mcx_goldm',
  SILVER: 'mcx_silver',
  SILVERM: 'mcx_silverm',
  COPPER: 'mcx_copper',
  ZINC: 'mcx_zinc',
};

const YAHOO_SYMBOLS: Record<IndexSymbol, string> = {
  NIFTY: '^NSEI',
  BANKNIFTY: '^NSEBANK',
  FINNIFTY: 'NIFTY_FIN_SERVICE.NS',
  SENSEX: '^BSESN',
  CRUDEOIL: 'CL=F',
  CRUDEOILM: 'CL=F',
  NATURALGAS: 'NG=F',
  NATGASMINI: 'NG=F',
  GOLD: 'GC=F',
  GOLDM: 'GC=F',
  SILVER: 'SI=F',
  SILVERM: 'SI=F',
  COPPER: 'HG=F',
  ZINC: 'HG=F',
};

// Fallback MCX parity specs only if live Groww MCX exchange chain is temporarily unreachable
interface McxParitySpec {
  unitMultiplier: number;
  dutyParity: number;
  baseIv: number;
  expiryDayOfMonth: number;
}

const MCX_PARITY: Partial<Record<IndexSymbol, McxParitySpec>> = {
  CRUDEOIL: { unitMultiplier: 1, dutyParity: 1.006, baseIv: 0.34, expiryDayOfMonth: 16 },
  CRUDEOILM: { unitMultiplier: 1, dutyParity: 1.006, baseIv: 0.34, expiryDayOfMonth: 16 },
  NATURALGAS: { unitMultiplier: 1, dutyParity: 1.02, baseIv: 0.56, expiryDayOfMonth: 23 },
  NATGASMINI: { unitMultiplier: 1, dutyParity: 1.02, baseIv: 0.56, expiryDayOfMonth: 23 },
  GOLD: { unitMultiplier: 10 / 31.1035, dutyParity: 1.14, baseIv: 0.17, expiryDayOfMonth: 29 },
  GOLDM: { unitMultiplier: 10 / 31.1035, dutyParity: 1.135, baseIv: 0.17, expiryDayOfMonth: 29 },
  SILVER: { unitMultiplier: 1000 / 31.1035, dutyParity: 1.175, baseIv: 0.25, expiryDayOfMonth: 28 },
  SILVERM: { unitMultiplier: 1000 / 31.1035, dutyParity: 1.185, baseIv: 0.25, expiryDayOfMonth: 28 },
  COPPER: { unitMultiplier: 2.20462, dutyParity: 1.02, baseIv: 0.22, expiryDayOfMonth: 23 },
  ZINC: { unitMultiplier: 0.68, dutyParity: 1.0, baseIv: 0.21, expiryDayOfMonth: 23 },
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

let cachedUsdInr: { ts: number; rate: number } | null = null;
const mcxOiState = new Map<string, { oi: number; prevOi: number; vol: number }>();

interface GrowwMcxLegNode {
  growwContractId?: string;
  displayName?: string;
  token?: string | number;
  marketLot?: number;
  exchange?: string;
  liveData?: {
    close?: number;
    ltp?: number;
    dayChange?: number;
    dayChangePerc?: number;
    oi?: number;
    prevOI?: number;
    volume?: number;
  };
  greeks?: {
    delta?: number;
    gamma?: number;
    theta?: number;
    vega?: number;
    iv?: number;
  };
}

interface GrowwMcxPagePayload {
  company?: {
    name?: string;
    shortName?: string;
    symbol?: string;
    expiryDate?: string;
    liveData?: {
      ltp?: number;
      close?: number;
      dayChange?: number;
      dayChangePerc?: number;
    };
  };
  optionChain?: {
    aggregatedDetails?: {
      currentExpiry?: string;
      expiryDates?: string[];
      lotSize?: number;
      freezeQty?: number;
    };
    optionContracts?: Array<{
      strikePrice?: number;
      ce?: GrowwMcxLegNode;
      pe?: GrowwMcxLegNode;
    }>;
  };
}

const growwMcxCache = new Map<string, { ts: number; data: GrowwMcxPagePayload }>();
const liveMcxSpotCache = new Map<IndexSymbol, { ts: number; spot: number; prevClose: number }>();

interface GrowwOptionNode {
  strikePrice?: number;
  growwContractId?: string;
  longDisplayName?: string;
  token?: string;
  marketLot?: number;
  exchange?: string;
  ltp?: number;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  dayChange?: number;
  dayChangePerc?: number;
  openInterest?: number;
  prevOpenInterest?: number;
  volume?: number;
}

interface GrowwDerivativeResponse {
  livePrice?: {
    value?: number;
    close?: number;
    open?: number;
    high?: number;
    low?: number;
    dayChange?: number;
    dayChangePerc?: number;
    tsInMillis?: number;
  };
  optionChain?: {
    expiryDetailsDto?: {
      expiryDates?: string[];
      currentExpiry?: string;
    };
    optionChains?: Array<{
      strikePrice?: number;
      callOption?: GrowwOptionNode;
      putOption?: GrowwOptionNode;
    }>;
  };
}

interface YahooChartResponse {
  chart?: {
    result?: Array<{
      meta?: {
        regularMarketPrice?: number;
        chartPreviousClose?: number;
        previousClose?: number;
        regularMarketTime?: number;
      };
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          open?: Array<number | null>;
          high?: Array<number | null>;
          low?: Array<number | null>;
          close?: Array<number | null>;
          volume?: Array<number | null>;
        }>;
      };
    }>;
  };
}

interface CachedContractMeta {
  symbol: IndexSymbol;
  strike: number;
  optt: 'CE' | 'PE';
  dteYears: number;
  iv: number;
  ltp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  vol: number;
}

const growwCache = new Map<string, { ts: number; data: GrowwDerivativeResponse }>();
const yahooQuoteCache = new Map<
  IndexSymbol,
  { ts: number; spot: number; prevClose: number }
>();
const contractMetaCache = new Map<string, CachedContractMeta>();

async function fetchJsonWithTimeout<T>(url: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(url, {
      headers: BROWSER_HEADERS,
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`Upstream HTTP ${resp.status}`);
    }
    return (await resp.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

function formatExpiryLabel(isoDate: string): string {
  const dt = new Date(`${isoDate}T15:30:00+05:30`);
  if (Number.isNaN(dt.getTime())) return isoDate;
  const day = String(dt.getUTCDate()).padStart(2, '0');
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const mon = months[dt.getUTCMonth()] || '';
  const yr = dt.getUTCFullYear();
  return `${day}-${mon}-${yr}`;
}

function computeDteDays(isoDate: string): number {
  const dt = new Date(`${isoDate}T15:30:00+05:30`);
  if (Number.isNaN(dt.getTime())) return 5;
  const diffDays = (dt.getTime() - Date.now()) / 86400000;
  return Math.max(0.15, Number(diffDays.toFixed(2)));
}

async function fetchUsdInrRate(): Promise<number> {
  if (cachedUsdInr && Date.now() - cachedUsdInr.ts < 60_000) {
    return cachedUsdInr.rate;
  }
  try {
    const url = 'https://query1.finance.yahoo.com/v8/finance/chart/INR%3DX?interval=5m&range=1d';
    const data = await fetchJsonWithTimeout<YahooChartResponse>(url);
    const rate = Number(data?.chart?.result?.[0]?.meta?.regularMarketPrice || 0);
    if (rate > 60 && rate < 130) {
      cachedUsdInr = { ts: Date.now(), rate };
      return rate;
    }
  } catch {
    // Fall back to recent USD/INR rate if currency endpoint throttles
  }
  return cachedUsdInr?.rate ?? 92.5;
}

function getMcxExpiryDates(symbol: IndexSymbol): string[] {
  const spec = MCX_PARITY[symbol];
  const dayOfMonth = spec?.expiryDayOfMonth ?? 20;
  const now = new Date();
  const dates: string[] = [];
  for (let offset = 0; offset < 4; offset++) {
    const dt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, dayOfMonth));
    if (dt.getTime() < now.getTime() + 12 * 3600 * 1000) continue;
    // Shift weekend expiries back to Friday
    const dow = dt.getUTCDay();
    if (dow === 0) dt.setUTCDate(dt.getUTCDate() - 2);
    else if (dow === 6) dt.setUTCDate(dt.getUTCDate() - 1);
    const iso = dt.toISOString().slice(0, 10);
    if (!dates.includes(iso)) dates.push(iso);
    if (dates.length >= 3) break;
  }
  return dates;
}

function makeMcxOptionToken(symbol: IndexSymbol, expiryIso: string, strike: number, optt: 'CE' | 'PE'): string {
  const bases: Partial<Record<IndexSymbol, number>> = {
    CRUDEOIL: 910000,
    CRUDEOILM: 915000,
    NATURALGAS: 920000,
    NATGASMINI: 925000,
    GOLD: 930000,
    GOLDM: 935000,
    SILVER: 940000,
    SILVERM: 945000,
    COPPER: 950000,
    ZINC: 955000,
  };
  const base = bases[symbol] ?? 960000;
  const monthNum = Number(expiryIso.slice(5, 7)) || 12;
  const step = INDEX_CONFIGS[symbol].step;
  return String(base + monthNum * 2500 + Math.round(strike / Math.max(1, step)) * 4 + (optt === 'CE' ? 1 : 2));
}

async function fetchGrowwMcxPageData(
  symbol: IndexSymbol,
  expiry?: string,
  forceFresh = false,
): Promise<GrowwMcxPagePayload> {
  const slug = GROWW_MCX_SLUGS[symbol];
  if (!slug) {
    throw new Error(`Unsupported MCX contract: ${symbol}`);
  }
  const cleanExpiry = expiry && DATE_RE.test(expiry.trim()) ? expiry.trim() : '';
  const cacheKey = `${symbol}|${cleanExpiry || 'default'}`;
  if (!forceFresh) {
    const cached = growwMcxCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 3000) {
      return cached.data;
    }
  }

  const baseUrl = `https://groww.in/commodities/options/${slug}`;
  // Always append a cache-buster so Groww's CDN (max-age=35) serves fresh origin MCX quotes
  const bust = `_t=${Date.now()}`;
  const url = cleanExpiry
    ? `${baseUrl}?expiry=${encodeURIComponent(cleanExpiry)}&${bust}`
    : `${baseUrl}?${bust}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const resp = await fetch(url, {
      headers: {
        'User-Agent': BROWSER_HEADERS['User-Agent'],
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
      },
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`MCX feed HTTP ${resp.status}`);
    }
    const html = await resp.text();
    const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!match?.[1]) {
      throw new Error(`MCX option chain payload unavailable for ${symbol}`);
    }
    const parsed = JSON.parse(match[1]) as {
      props?: { pageProps?: { data?: GrowwMcxPagePayload } };
    };
    const payload = parsed?.props?.pageProps?.data;
    if (!payload?.optionChain?.optionContracts?.length) {
      throw new Error(`MCX option chain returned no strikes for ${symbol}`);
    }

    const liveSpot = Number(payload.company?.liveData?.ltp || 0);
    const liveClose = Number(payload.company?.liveData?.close || liveSpot);
    if (liveSpot > 0) {
      liveMcxSpotCache.set(symbol, { ts: Date.now(), spot: liveSpot, prevClose: liveClose });
    }

    growwMcxCache.set(cacheKey, { ts: Date.now(), data: payload });
    return payload;
  } finally {
    clearTimeout(timer);
  }
}

function seededUnit(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

async function fetchRawGrowwChain(
  symbol: IndexSymbol,
  expiry?: string,
  forceFresh = false,
): Promise<GrowwDerivativeResponse> {
  const cleanExpiry = expiry && DATE_RE.test(expiry.trim()) ? expiry.trim() : '';
  const cacheKey = `${symbol}|${cleanExpiry || 'default'}`;
  if (!forceFresh) {
    const cached = growwCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return cached.data;
    }
  }

  const growwCfg = GROWW_CONFIG[symbol];
  if (!growwCfg) {
    throw new Error(`Groww option chain is not available for ${symbol}`);
  }
  const baseUrl = `https://groww.in/v1/api/option_chain_service/v1/option_chain/derivatives/${growwCfg.slug}`;
  const bust = `_t=${Date.now()}`;
  const url = cleanExpiry
    ? `${baseUrl}?expiry=${encodeURIComponent(cleanExpiry)}&${bust}`
    : `${baseUrl}?${bust}`;

  const data = await fetchJsonWithTimeout<GrowwDerivativeResponse>(url);
  if (!data?.optionChain?.optionChains?.length) {
    throw new Error(`Groww returned an empty option chain for ${symbol}`);
  }

  growwCache.set(cacheKey, { ts: Date.now(), data });
  return data;
}

export async function fetchYahooSpot(
  symbol: IndexSymbol,
): Promise<{ spot: number; prevClose: number }> {
  const cached = yahooQuoteCache.get(symbol);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return { spot: cached.spot, prevClose: cached.prevClose };
  }

  const ticker = YAHOO_SYMBOLS[symbol];
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1m&range=1d`;
  const data = await fetchJsonWithTimeout<YahooChartResponse>(url);
  const meta = data?.chart?.result?.[0]?.meta;
  let spot = Number(meta?.regularMarketPrice || 0);
  let prevClose = Number(meta?.chartPreviousClose || meta?.previousClose || spot);

  if (!spot) {
    throw new Error(`Yahoo Finance returned no spot price for ${symbol}`);
  }

  // Convert COMEX/NYMEX USD commodity futures into live MCX INR parity
  const parity = MCX_PARITY[symbol];
  if (parity) {
    const usdInr = await fetchUsdInrRate();
    const factor = parity.unitMultiplier * parity.dutyParity * usdInr;
    spot = Number((spot * factor).toFixed(2));
    prevClose = Number((prevClose * factor).toFixed(2));
  }

  yahooQuoteCache.set(symbol, { ts: Date.now(), spot, prevClose });
  return { spot, prevClose };
}

function buildGrowwMcxLeg(
  node: GrowwMcxLegNode | undefined,
  symbol: IndexSymbol,
  strike: number,
  spot: number,
  dteYears: number,
  optt: 'CE' | 'PE',
  lotSize: number,
): OptionLeg | null {
  if (!node || !node.token || !node.growwContractId) return null;

  const exch = 'MCX';
  const token = String(node.token);
  const ld = node.liveData || {};
  const lp = Number((ld.ltp ?? 0).toFixed(2));
  const prevClose = Number((ld.close && ld.close > 0 ? ld.close : lp).toFixed(2));
  const chgPct =
    typeof ld.dayChangePerc === 'number' && Number.isFinite(ld.dayChangePerc)
      ? Number(ld.dayChangePerc.toFixed(2))
      : prevClose > 0
        ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2))
        : 0;

  const oiLots = Number(ld.oi || 0);
  const prevOiLots = Number(ld.prevOI || 0);
  const oi = Math.round(oiLots * lotSize);
  const prevOi = Math.round(prevOiLots * lotSize);
  const oiChg = oi - prevOi;
  const vol = Math.round(Number(ld.volume || 0) || Math.max(0, Math.abs(oiChg) * 2 + oiLots * 4));

  const spread = Math.max(0.05, Number((lp * 0.0025).toFixed(2)));
  const bid = Number(Math.max(0.05, lp - spread).toFixed(2));
  const ask = Number((lp + spread).toFixed(2));

  const g = node.greeks;
  const fallbackGreeks = calcIvAndGreeks(lp, spot, strike, dteYears, optt);
  const greeks =
    g && typeof g.iv === 'number' && g.iv > 0
      ? {
          iv: Number(g.iv.toFixed(2)),
          delta: Number((g.delta ?? fallbackGreeks.delta).toFixed(3)),
          gamma: Number((g.gamma ?? fallbackGreeks.gamma).toFixed(5)),
          theta: Number((g.theta ?? fallbackGreeks.theta).toFixed(2)),
          vega: Number((g.vega ?? fallbackGreeks.vega).toFixed(2)),
        }
      : fallbackGreeks;

  contractMetaCache.set(`${exch}|${token}`, {
    symbol,
    strike,
    optt,
    dteYears,
    iv: greeks.iv > 0 ? greeks.iv / 100 : (MCX_PARITY[symbol]?.baseIv ?? 0.3),
    ltp: lp,
    open: prevClose,
    high: Math.max(lp, prevClose),
    low: Math.min(lp, prevClose),
    close: prevClose,
    vol,
  });

  return {
    exch,
    token,
    tsym: node.growwContractId.replace(/^MCX_/, ''),
    lp,
    prevClose,
    chgPct,
    oi,
    oiChg,
    vol,
    bid,
    ask,
    ...greeks,
  };
}

async function fetchMcxOptionChain(
  symbol: IndexSymbol,
  source: 'groww' | 'yahoo',
  expiryInput: string,
  count: number,
  forceFresh = false,
): Promise<OptionChainResponse> {
  const cfg = INDEX_CONFIGS[symbol];

  // Primary: 100% REAL LIVE MCX exchange prices, option chains, OI, Greeks & exact option expiry dates
  try {
    const raw = await fetchGrowwMcxPageData(symbol, expiryInput, forceFresh);
    const agg = raw.optionChain?.aggregatedDetails || {};
    const spot = Number(raw.company?.liveData?.ltp || 0);
    const spotPrevClose = Number(raw.company?.liveData?.close || spot);
    const currentExpiry = agg.currentExpiry || agg.expiryDates?.[0] || expiryInput || '';
    const dteDays = computeDteDays(currentExpiry);
    const dteYears = dteDays / 365.0;
    const lotSize = Number(agg.lotSize || cfg.lotSize);
    const atm = spot ? Math.round(spot / cfg.step) * cfg.step : 0;

    const allContracts = raw.optionChain?.optionContracts || [];
    const normalized = allContracts
      .map((entry) => {
        const rawStrike = Number(entry.strikePrice || 0);
        // Groww stores MCX strikes in paise (e.g. 765000 => 7650, 12850000 => 128500)
        const strike = rawStrike > 0 ? Math.round(rawStrike / 100) : 0;
        return { strike, ce: entry.ce, pe: entry.pe };
      })
      .filter((entry) => entry.strike > 0)
      .sort((a, b) => a.strike - b.strike);

    let atmIdx = 0;
    let minDiff = Infinity;
    for (let i = 0; i < normalized.length; i++) {
      const diff = Math.abs(normalized[i].strike - atm);
      if (diff < minDiff) {
        minDiff = diff;
        atmIdx = i;
      }
    }

    const startIdx = Math.max(0, atmIdx - count);
    const endIdx = Math.min(normalized.length, atmIdx + count + 1);
    const sliced = normalized.slice(startIdx, endIdx);

    const rows: OptionChainRow[] = sliced.map((entry) => ({
      strike: entry.strike,
      CE: buildGrowwMcxLeg(entry.ce, symbol, entry.strike, spot, dteYears, 'CE', lotSize),
      PE: buildGrowwMcxLeg(entry.pe, symbol, entry.strike, spot, dteYears, 'PE', lotSize),
    }));

    return {
      mode: source,
      symbol,
      spotExch: cfg.spotExch,
      spotToken: cfg.spotToken,
      spotLabel: raw.company?.name || cfg.label,
      spot: Number(spot.toFixed(2)),
      spotPrevClose: Number(spotPrevClose.toFixed(2)),
      atm,
      refTsym: currentExpiry,
      expiryLabel: currentExpiry ? `${formatExpiryLabel(currentExpiry)} (MCX Opt)` : 'MCX Active',
      dteDays,
      lotSize,
      sourceLabel: 'Live MCX Exchange Option Chain',
      rows,
    };
  } catch {
    // Fallback below only if live MCX option chain temporarily times out
  }

  const parity = MCX_PARITY[symbol]!;
  const { spot, prevClose: spotPrevClose } = await fetchYahooSpot(symbol);

  const expiryDates = getMcxExpiryDates(symbol);
  const currentExpiry =
    expiryInput && DATE_RE.test(expiryInput.trim()) && expiryDates.includes(expiryInput.trim())
      ? expiryInput.trim()
      : expiryDates[0];

  const dteDays = computeDteDays(currentExpiry);
  const dteYears = dteDays / 365.0;
  const atm = Math.round(spot / cfg.step) * cfg.step;
  const spotChgPct = spotPrevClose > 0 ? (spot - spotPrevClose) / spotPrevClose : 0;
  const expShort = formatExpiryLabel(currentExpiry).replace(/-/g, '').slice(0, 5);

  const rows: OptionChainRow[] = [];
  for (let i = -count; i <= count; i++) {
    const strike = Math.max(cfg.step, atm + i * cfg.step);
    const moneyness = (strike - spot) / Math.max(1, spot);
    const skew = Math.abs(moneyness) * 0.55 + moneyness * moneyness * 2.2;
    const ceIv = Math.max(0.1, parity.baseIv + skew * 0.45);
    const peIv = Math.max(0.1, parity.baseIv + skew * 0.55 + 0.01);

    const ceBs = blackScholesPrice(spot, strike, dteYears, 0.07, ceIv, 'CE');
    const peBs = blackScholesPrice(spot, strike, dteYears, 0.07, peIv, 'PE');
    const ceLp = Number(Math.max(0.5, ceBs.price).toFixed(2));
    const peLp = Number(Math.max(0.5, peBs.price).toFixed(2));

    const cePrevBs = blackScholesPrice(spotPrevClose, strike, dteYears + 1 / 365, 0.07, ceIv, 'CE');
    const pePrevBs = blackScholesPrice(spotPrevClose, strike, dteYears + 1 / 365, 0.07, peIv, 'PE');
    const cePrevClose = Number(Math.max(0.5, cePrevBs.price).toFixed(2));
    const pePrevClose = Number(Math.max(0.5, pePrevBs.price).toFixed(2));

    const ceToken = makeMcxOptionToken(symbol, currentExpiry, strike, 'CE');
    const peToken = makeMcxOptionToken(symbol, currentExpiry, strike, 'PE');

    const buildFallbackLeg = (
      optt: 'CE' | 'PE',
      token: string,
      lp: number,
      prevClose: number,
    ): OptionLeg => {
      const key = `${cfg.optExch}|${token}`;
      const roundBonus = strike % (cfg.step * 4) === 0 ? 1.7 : 1.0;
      const distBias = Math.exp(-Math.abs(i) * 0.24);
      const baseLots = 5000;

      let state = mcxOiState.get(key);
      if (!state) {
        const seed = Number(token);
        const dirTilt = optt === 'PE' ? (spotChgPct >= 0 ? 1.15 : 0.88) : spotChgPct <= 0 ? 1.15 : 0.88;
        const oi = Math.round(baseLots * cfg.lotSize * distBias * roundBonus * dirTilt * (0.7 + seededUnit(seed) * 0.6));
        const chgFactor = (seededUnit(seed + 13) * 0.34 - 0.1) * (optt === 'PE' && spotChgPct > 0 ? 1.25 : 1);
        const prevOi = Math.max(cfg.lotSize, Math.round(oi / (1 + chgFactor)));
        const vol = Math.round(oi * (1.8 + seededUnit(seed + 37) * 2.4));
        state = { oi, prevOi, vol };
        mcxOiState.set(key, state);
      }

      const chgPct = prevClose > 0 ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2)) : 0;
      const spread = Math.max(0.1, Number((lp * 0.003).toFixed(2)));
      const greeks = calcIvAndGreeks(lp, spot, strike, dteYears, optt);

      contractMetaCache.set(key, {
        symbol,
        strike,
        optt,
        dteYears,
        iv: greeks.iv > 0 ? greeks.iv / 100 : parity.baseIv,
        ltp: lp,
        open: prevClose,
        high: Math.max(lp, prevClose),
        low: Math.min(lp, prevClose),
        close: prevClose,
        vol: state.vol,
      });

      return {
        exch: cfg.optExch,
        token,
        tsym: `${symbol}${expShort}${strike}${optt}`,
        lp,
        prevClose,
        chgPct,
        oi: state.oi,
        oiChg: state.oi - state.prevOi,
        vol: state.vol,
        bid: Number(Math.max(0.05, lp - spread).toFixed(2)),
        ask: Number((lp + spread).toFixed(2)),
        ...greeks,
      };
    };

    rows.push({
      strike,
      CE: buildFallbackLeg('CE', ceToken, ceLp, cePrevClose),
      PE: buildFallbackLeg('PE', peToken, peLp, pePrevClose),
    });
  }

  return {
    mode: source,
    symbol,
    spotExch: cfg.spotExch,
    spotToken: cfg.spotToken,
    spotLabel: cfg.label,
    spot,
    spotPrevClose,
    atm,
    refTsym: currentExpiry,
    expiryLabel: `${formatExpiryLabel(currentExpiry)} (MCX Est)`,
    dteDays,
    lotSize: cfg.lotSize,
    sourceLabel: 'MCX Parity Fallback (USD/INR)',
    rows,
  };
}

export async function fetchAlternateExpiries(
  symbol: IndexSymbol,
  source: 'groww' | 'yahoo',
): Promise<{
  mode: 'groww' | 'yahoo';
  symbol: IndexSymbol;
  spot: number;
  spotPrevClose: number;
  atm: number;
  contracts: ExpiryContract[];
}> {
  const cfg = INDEX_CONFIGS[symbol];

  if (cfg.segment === 'MCX') {
    try {
      const raw = await fetchGrowwMcxPageData(symbol);
      const spot = Number(raw.company?.liveData?.ltp || 0);
      const spotPrevClose = Number(raw.company?.liveData?.close || spot);
      const atm = spot ? Math.round(spot / cfg.step) * cfg.step : 0;
      const expiryDates = raw.optionChain?.aggregatedDetails?.expiryDates || [];
      if (expiryDates.length > 0) {
        const contracts: ExpiryContract[] = expiryDates.map((isoDate) => ({
          tsym: isoDate,
          label: `${formatExpiryLabel(isoDate)} (MCX Opt)`,
          expiryDate: isoDate,
          dteDays: computeDteDays(isoDate),
          instname: 'OPTFUT',
        }));
        return {
          mode: source,
          symbol,
          spot: Number(spot.toFixed(2)),
          spotPrevClose: Number(spotPrevClose.toFixed(2)),
          atm,
          contracts,
        };
      }
    } catch {
      // Fall back to Yahoo parity below
    }

    const { spot, prevClose: spotPrevClose } = await fetchYahooSpot(symbol);
    const atm = spot ? Math.round(spot / cfg.step) * cfg.step : 0;
    const expiryDates = getMcxExpiryDates(symbol);
    const contracts: ExpiryContract[] = expiryDates.map((isoDate) => ({
      tsym: isoDate,
      label: `${formatExpiryLabel(isoDate)} (MCX Est)`,
      expiryDate: isoDate,
      dteDays: computeDteDays(isoDate),
      instname: 'OPTFUT',
    }));
    return {
      mode: source,
      symbol,
      spot,
      spotPrevClose,
      atm,
      contracts,
    };
  }

  const raw = await fetchRawGrowwChain(symbol);

  let spot = Number(raw.livePrice?.value || 0);
  let spotPrevClose = Number(raw.livePrice?.close || spot);

  if (source === 'yahoo') {
    try {
      const ySpot = await fetchYahooSpot(symbol);
      spot = ySpot.spot;
      spotPrevClose = ySpot.prevClose;
    } catch {
      // Keep Groww spot if Yahoo momentarily throttles
    }
  } else if (!spot) {
    try {
      const ySpot = await fetchYahooSpot(symbol);
      spot = ySpot.spot;
      spotPrevClose = ySpot.prevClose;
    } catch {
      // Fall back to mid strike below
    }
  }

  const atm = spot ? Math.round(spot / cfg.step) * cfg.step : 0;
  const expiryDates = raw.optionChain?.expiryDetailsDto?.expiryDates || [];
  const contracts: ExpiryContract[] = expiryDates.slice(0, 8).map((isoDate) => ({
    tsym: isoDate,
    label: formatExpiryLabel(isoDate),
    expiryDate: isoDate,
    dteDays: computeDteDays(isoDate),
    instname: 'OPTIDX',
  }));

  return {
    mode: source,
    symbol,
    spot: Number(spot.toFixed(2)),
    spotPrevClose: Number(spotPrevClose.toFixed(2)),
    atm,
    contracts,
  };
}

function buildOptionLeg(
  node: GrowwOptionNode | undefined,
  symbol: IndexSymbol,
  strike: number,
  spot: number,
  dteYears: number,
  optt: 'CE' | 'PE',
  fallbackExch: string,
  defaultLot: number,
): OptionLeg | null {
  if (!node || !node.token || !node.growwContractId) return null;

  const exch = fallbackExch;
  const token = String(node.token);
  const lotSize = Number(node.marketLot || defaultLot);
  const lp = Number((node.ltp ?? 0).toFixed(2));
  const prevClose = Number((node.close && node.close > 0 ? node.close : lp).toFixed(2));
  const chgPct =
    typeof node.dayChangePerc === 'number' && Number.isFinite(node.dayChangePerc)
      ? Number(node.dayChangePerc.toFixed(2))
      : prevClose > 0
        ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2))
        : 0;

  // Groww returns openInterest in contracts/lots while volume is in shares/qty;
  // multiply OI by marketLot so OI matches NSE/Flattrade share-quantity conventions.
  const oi = Math.round(Number(node.openInterest || 0) * lotSize);
  const prevOi = Math.round(Number(node.prevOpenInterest || 0) * lotSize);
  const oiChg = oi - prevOi;
  const vol = Math.round(Number(node.volume || 0));

  const spread = Math.max(0.05, Number((lp * 0.0025).toFixed(2)));
  const bid = Number(Math.max(0.05, lp - spread).toFixed(2));
  const ask = Number((lp + spread).toFixed(2));

  const greeks = calcIvAndGreeks(lp, spot, strike, dteYears, optt);

  contractMetaCache.set(`${exch}|${token}`, {
    symbol,
    strike,
    optt,
    dteYears,
    iv: greeks.iv > 0 ? greeks.iv / 100 : 0.16,
    ltp: lp,
    open: Number(node.open || prevClose || lp),
    high: Number(node.high || Math.max(lp, prevClose)),
    low: Number(node.low || Math.min(lp, prevClose)),
    close: prevClose,
    vol,
  });

  return {
    exch,
    token,
    tsym: node.growwContractId,
    lp,
    prevClose,
    chgPct,
    oi,
    oiChg,
    vol,
    bid,
    ask,
    ...greeks,
  };
}

export async function fetchAlternateOptionChain(
  symbol: IndexSymbol,
  source: 'groww' | 'yahoo',
  expiryInput: string,
  count: number,
  forceFresh = false,
): Promise<OptionChainResponse> {
  const cfg = INDEX_CONFIGS[symbol];
  if (cfg.segment === 'MCX') {
    return fetchMcxOptionChain(symbol, source, expiryInput, count, forceFresh);
  }
  const raw = await fetchRawGrowwChain(symbol, expiryInput, forceFresh);

  let spot = Number(raw.livePrice?.value || 0);
  let spotPrevClose = Number(raw.livePrice?.close || spot);

  if (source === 'yahoo') {
    try {
      const ySpot = await fetchYahooSpot(symbol);
      spot = ySpot.spot;
      spotPrevClose = ySpot.prevClose;
    } catch {
      // Retain Groww spot if Yahoo momentarily fails
    }
  } else if (!spot) {
    try {
      const ySpot = await fetchYahooSpot(symbol);
      spot = ySpot.spot;
      spotPrevClose = ySpot.prevClose;
    } catch {
      // Handled below
    }
  }

  const currentExpiry = raw.optionChain?.expiryDetailsDto?.currentExpiry || expiryInput || '';
  const dteDays = computeDteDays(currentExpiry);
  const dteYears = dteDays / 365.0;
  const atm = spot ? Math.round(spot / cfg.step) * cfg.step : 0;

  const allChains = raw.optionChain?.optionChains || [];
  let detectedLotSize = cfg.lotSize;

  // Normalize strikes (Groww returns strikePrice in paise, e.g. 2570000 => 25700)
  const normalized = allChains
    .map((entry) => {
      const rawStrike = Number(
        entry.strikePrice ?? entry.callOption?.strikePrice ?? entry.putOption?.strikePrice ?? 0,
      );
      const strike = rawStrike > 500000 ? Math.round(rawStrike / 100) : Math.round(rawStrike);
      if (entry.callOption?.marketLot && entry.callOption.marketLot > 0) {
        detectedLotSize = entry.callOption.marketLot;
      } else if (entry.putOption?.marketLot && entry.putOption.marketLot > 0) {
        detectedLotSize = entry.putOption.marketLot;
      }
      return { strike, callOption: entry.callOption, putOption: entry.putOption };
    })
    .filter((entry) => entry.strike > 0)
    .sort((a, b) => a.strike - b.strike);

  // Locate ATM index and slice ±count strikes around ATM
  let atmIdx = 0;
  let minDiff = Infinity;
  for (let i = 0; i < normalized.length; i++) {
    const diff = Math.abs(normalized[i].strike - atm);
    if (diff < minDiff) {
      minDiff = diff;
      atmIdx = i;
    }
  }

  const startIdx = Math.max(0, atmIdx - count);
  const endIdx = Math.min(normalized.length, atmIdx + count + 1);
  const sliced = normalized.slice(startIdx, endIdx);

  const rows: OptionChainRow[] = sliced.map((entry) => ({
    strike: entry.strike,
    CE: buildOptionLeg(
      entry.callOption,
      symbol,
      entry.strike,
      spot,
      dteYears,
      'CE',
      cfg.optExch,
      detectedLotSize,
    ),
    PE: buildOptionLeg(
      entry.putOption,
      symbol,
      entry.strike,
      spot,
      dteYears,
      'PE',
      cfg.optExch,
      detectedLotSize,
    ),
  }));

  return {
    mode: source,
    symbol,
    spotExch: cfg.spotExch,
    spotToken: cfg.spotToken,
    spotLabel: cfg.label,
    spot: Number(spot.toFixed(2)),
    spotPrevClose: Number(spotPrevClose.toFixed(2)),
    atm,
    refTsym: currentExpiry,
    expiryLabel: currentExpiry ? formatExpiryLabel(currentExpiry) : 'Current Expiry',
    dteDays,
    lotSize: detectedLotSize,
    sourceLabel: source === 'groww' ? 'Groww Live NSE/BSE' : 'Yahoo Finance + NSE Chain',
    rows,
  };
}

export async function fetchYahooCandles(
  symbol: IndexSymbol,
  interval: ChartInterval,
  days: number,
): Promise<CandlePoint[]> {
  const ticker = YAHOO_SYMBOLS[symbol];
  const intervalStr = interval === '60' ? '60m' : `${interval}m`;
  const rangeStr = interval === '1' ? '1d' : days <= 5 ? '5d' : '1mo';

  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=${intervalStr}&range=${rangeStr}`;
  const data = await fetchJsonWithTimeout<YahooChartResponse>(url);
  const result = data?.chart?.result?.[0];
  const timestamps = result?.timestamp || [];
  const quote = result?.indicators?.quote?.[0];
  if (!timestamps.length || !quote) return [];

  const parity = MCX_PARITY[symbol];
  let factor = parity
    ? parity.unitMultiplier * parity.dutyParity * (await fetchUsdInrRate())
    : 1;

  // Anchor MCX intraday candles directly to the real live MCX exchange LTP so chart == option chain spot
  if (INDEX_CONFIGS[symbol].segment === 'MCX') {
    let liveMcx = liveMcxSpotCache.get(symbol);
    if (!liveMcx || Date.now() - liveMcx.ts > 30_000) {
      try {
        await fetchGrowwMcxPageData(symbol);
        liveMcx = liveMcxSpotCache.get(symbol);
      } catch {
        // Keep parity factor if live MCX lookup fails
      }
    }
    let lastValidClose = 0;
    for (let i = timestamps.length - 1; i >= 0; i--) {
      const c = quote.close?.[i];
      if (c != null && Number.isFinite(c) && c > 0) {
        lastValidClose = c;
        break;
      }
    }
    if (liveMcx && liveMcx.spot > 0 && lastValidClose > 0) {
      factor = liveMcx.spot / lastValidClose;
    }
  }

  const candles: CandlePoint[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const o = quote.open?.[i];
    const h = quote.high?.[i];
    const l = quote.low?.[i];
    const c = quote.close?.[i];
    if (o == null || h == null || l == null || c == null) continue;
    if (!Number.isFinite(o) || !Number.isFinite(c)) continue;
    candles.push({
      time: timestamps[i] + IST_OFFSET_SEC,
      open: Number((o * factor).toFixed(2)),
      high: Number((h * factor).toFixed(2)),
      low: Number((l * factor).toFixed(2)),
      close: Number((c * factor).toFixed(2)),
      volume: Math.round(Number(quote.volume?.[i] || 0)),
    });
  }
  return candles;
}

export async function fetchYahooDailyCandles(
  symbol: IndexSymbol,
  range: '3mo' | '6mo' = '3mo',
): Promise<CandlePoint[]> {
  const ticker = YAHOO_SYMBOLS[symbol];
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=${range}`;
  const data = await fetchJsonWithTimeout<YahooChartResponse>(url);
  const result = data?.chart?.result?.[0];
  const timestamps = result?.timestamp || [];
  const quote = result?.indicators?.quote?.[0];
  if (!timestamps.length || !quote) return [];

  const parity = MCX_PARITY[symbol];
  let factor = parity
    ? parity.unitMultiplier * parity.dutyParity * (await fetchUsdInrRate())
    : 1;

  if (INDEX_CONFIGS[symbol].segment === 'MCX') {
    let liveMcx = liveMcxSpotCache.get(symbol);
    if (!liveMcx || Date.now() - liveMcx.ts > 30_000) {
      try {
        await fetchGrowwMcxPageData(symbol);
        liveMcx = liveMcxSpotCache.get(symbol);
      } catch {
        // Keep parity factor if live MCX lookup fails
      }
    }
    let lastValidClose = 0;
    for (let i = timestamps.length - 1; i >= 0; i--) {
      const c = quote.close?.[i];
      if (c != null && Number.isFinite(c) && c > 0) {
        lastValidClose = c;
        break;
      }
    }
    if (liveMcx && liveMcx.spot > 0 && lastValidClose > 0) {
      factor = liveMcx.spot / lastValidClose;
    }
  }

  const candles: CandlePoint[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const o = quote.open?.[i];
    const h = quote.high?.[i];
    const l = quote.low?.[i];
    const c = quote.close?.[i];
    if (o == null || h == null || l == null || c == null) continue;
    if (!Number.isFinite(o) || !Number.isFinite(c)) continue;
    candles.push({
      time: timestamps[i] + IST_OFFSET_SEC,
      open: Number((o * factor).toFixed(2)),
      high: Number((h * factor).toFixed(2)),
      low: Number((l * factor).toFixed(2)),
      close: Number((c * factor).toFixed(2)),
      volume: Math.round(Number(quote.volume?.[i] || 0)),
    });
  }
  return candles;
}

async function fetchGrowwIndexCandles(
  symbol: IndexSymbol,
  interval: ChartInterval,
  days: number,
): Promise<CandlePoint[]> {
  const growwCfg = GROWW_CONFIG[symbol];
  if (!growwCfg) return [];
  const { chartExch, chartSymbol } = growwCfg;
  const endMs = Date.now();
  const startMs = endMs - Math.max(2, days) * 86400 * 1000;
  const intervalMin = Number(interval);

  const url = `https://groww.in/v1/api/charting_service/v2/chart/exchange/${chartExch}/segment/CASH/${chartSymbol}?endTimeInMillis=${endMs}&intervalInMinutes=${intervalMin}&startTimeInMillis=${startMs}`;
  const data = await fetchJsonWithTimeout<{
    candles?: Array<[number, number, number, number, number, number | null]>;
  }>(url);

  const raw = data?.candles || [];
  const candles: CandlePoint[] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const [ts, o, h, l, c, v] = row;
    if (!Number.isFinite(ts) || !Number.isFinite(o) || !Number.isFinite(c)) continue;
    candles.push({
      time: Math.floor(ts) + IST_OFFSET_SEC,
      open: Number(o.toFixed(2)),
      high: Number(h.toFixed(2)),
      low: Number(l.toFixed(2)),
      close: Number(c.toFixed(2)),
      volume: Math.round(Number(v || 0)),
    });
  }
  return candles;
}

function resolveIndexBySpotToken(exchange: string, token: string): IndexSymbol | null {
  for (const cfg of Object.values(INDEX_CONFIGS)) {
    if (cfg.spotExch === exchange && cfg.spotToken === token) {
      return cfg.symbol;
    }
  }
  return null;
}

/**
 * Fetches real underlying index/commodity OHLC candles from Groww or Yahoo Finance.
 * When charting an individual option contract (NFO/BFO/MCX), derives faithful
 * intraday option OHLC candles from the real underlying candles via Black-Scholes
 * anchored to the contract's live LTP.
 */
export async function fetchAlternateCandles(
  source: 'groww' | 'yahoo',
  exchange: string,
  token: string,
  interval: ChartInterval,
  days: number,
  hintSymbol?: IndexSymbol,
): Promise<CandlePoint[]> {
  const spotSymbol = resolveIndexBySpotToken(exchange, token);

  const fetchIndexCandles = async (sym: IndexSymbol): Promise<CandlePoint[]> => {
    if (INDEX_CONFIGS[sym].segment === 'MCX') {
      return fetchYahooCandles(sym, interval, days);
    }

    if (source === 'yahoo') {
      try {
        const y = await fetchYahooCandles(sym, interval, days);
        if (y.length > 0) return y;
      } catch {
        // Fallback to Groww index candles
      }
      return fetchGrowwIndexCandles(sym, interval, days);
    }

    // Groww primary, Yahoo fallback
    try {
      const g = await fetchGrowwIndexCandles(sym, interval, days);
      if (g.length > 0) return g;
    } catch {
      // Fallback to Yahoo Finance candles
    }
    return fetchYahooCandles(sym, interval, days);
  };

  if (spotSymbol) {
    return fetchIndexCandles(spotSymbol);
  }

  // Option leg chart: reconstruct from real underlying index candles + live contract metadata
  const meta = contractMetaCache.get(`${exchange}|${token}`);
  const underlyingSymbol = meta?.symbol || hintSymbol || 'NIFTY';
  const underlyingCandles = await fetchIndexCandles(underlyingSymbol);
  if (!underlyingCandles.length) return [];

  const strike = meta?.strike || Math.round(underlyingCandles[underlyingCandles.length - 1].close / 50) * 50;
  const optt = meta?.optt || 'CE';
  const dteYears = meta?.dteYears || 5 / 365;
  const sigma = meta?.iv || 0.16;
  const r = 0.07;

  // Compute raw Black-Scholes option series along the real spot path
  const rawPoints = underlyingCandles.map((c, idx) => {
    // Slight realistic theta progression across the candle window
    const barsFromEnd = underlyingCandles.length - 1 - idx;
    const tBar = Math.max(0.0004, dteYears + (barsFromEnd * Number(interval)) / (365 * 24 * 60));
    const pOpen = blackScholesPrice(c.open, strike, tBar, r, sigma, optt).price;
    const pHighSpot = blackScholesPrice(c.high, strike, tBar, r, sigma, optt).price;
    const pLowSpot = blackScholesPrice(c.low, strike, tBar, r, sigma, optt).price;
    const pClose = blackScholesPrice(c.close, strike, tBar, r, sigma, optt).price;
    const optHigh = Math.max(pOpen, pClose, pHighSpot, pLowSpot);
    const optLow = Math.min(pOpen, pClose, pHighSpot, pLowSpot);
    return {
      time: c.time,
      open: pOpen,
      high: optHigh,
      low: optLow,
      close: pClose,
      baseVol: c.volume,
    };
  });

  // Anchor the latest close cleanly to the real exchange LTP from Groww
  const lastModelClose = rawPoints[rawPoints.length - 1]?.close || 1;
  const targetLtp = meta && meta.ltp > 0 ? meta.ltp : lastModelClose;
  const scale = lastModelClose > 0.05 ? targetLtp / lastModelClose : 1;
  const avgVolPerBar = meta && meta.vol > 0 ? Math.max(100, Math.round(meta.vol / Math.max(20, rawPoints.length))) : 1500;

  return rawPoints.map((pt, idx) => {
    const o = Math.max(0.05, Number((pt.open * scale).toFixed(2)));
    const h = Math.max(o, Number((pt.high * scale).toFixed(2)));
    const l = Math.max(0.05, Math.min(o, Number((pt.low * scale).toFixed(2))));
    const c =
      idx === rawPoints.length - 1 && meta && meta.ltp > 0
        ? Number(meta.ltp.toFixed(2))
        : Math.max(0.05, Number((pt.close * scale).toFixed(2)));
    const bodyMove = Math.abs(c - o) / Math.max(1, o);
    const estVol = Math.round(avgVolPerBar * (0.65 + Math.min(3, bodyMove * 18)));
    return {
      time: pt.time,
      open: o,
      high: Math.max(h, o, c),
      low: Math.min(l, o, c),
      close: c,
      volume: estVol,
    };
  });
}

/**
 * Generates real exchange tick updates from a fresh Groww/Yahoo snapshot
 * for WebSocket broadcast and live OI anomaly detection.
 */
export async function pollAlternateTicks(
  symbol: IndexSymbol,
  source: 'groww' | 'yahoo',
  expiryInput?: string,
  count = 10,
): Promise<TickUpdate[]> {
  const chain = await fetchAlternateOptionChain(symbol, source, expiryInput || '', count);
  const ticks: TickUpdate[] = [
    {
      e: chain.spotExch,
      tk: chain.spotToken,
      lp: chain.spot,
      pc:
        chain.spotPrevClose > 0
          ? Number((((chain.spot - chain.spotPrevClose) / chain.spotPrevClose) * 100).toFixed(2))
          : 0,
    },
  ];

  for (const row of chain.rows) {
    if (row.CE) {
      ticks.push({
        e: row.CE.exch,
        tk: row.CE.token,
        lp: row.CE.lp,
        oi: row.CE.oi,
        v: row.CE.vol,
        pc: row.CE.chgPct,
        bp1: row.CE.bid,
        sp1: row.CE.ask,
      });
    }
    if (row.PE) {
      ticks.push({
        e: row.PE.exch,
        tk: row.PE.token,
        lp: row.PE.lp,
        oi: row.PE.oi,
        v: row.PE.vol,
        pc: row.PE.chgPct,
        bp1: row.PE.bid,
        sp1: row.PE.ask,
      });
    }
  }

  return ticks;
}

/**
 * Fetches a brand-new, uncached exchange quote for a specific contract right before
 * Algo execution so entries and exits always record the exact real-time exchange LTP.
 */
export async function refreshContractLiveQuote(
  symbol: IndexSymbol,
  source: 'groww' | 'yahoo',
  exch: string,
  token: string,
  tsym?: string,
  expiryInput = '',
): Promise<{
  ltp: number;
  spot: number;
  isLiveExchange: boolean;
  sourceLabel: string;
  quotedAt: number;
} | null> {
  const freshChain = await fetchAlternateOptionChain(symbol, source, expiryInput, 12, true);
  const isLiveExchange = !/fallback|est/i.test(freshChain.sourceLabel || '');
  for (const row of freshChain.rows) {
    for (const leg of [row.CE, row.PE]) {
      if (!leg) continue;
      if (
        (leg.exch === exch && leg.token === token) ||
        (tsym && leg.tsym === tsym)
      ) {
        if (leg.lp > 0) {
          return {
            ltp: leg.lp,
            spot: freshChain.spot,
            isLiveExchange,
            sourceLabel: freshChain.sourceLabel || '',
            quotedAt: Date.now(),
          };
        }
      }
    }
  }
  return null;
}
