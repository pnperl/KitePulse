import crypto from 'node:crypto';
import WebSocket from 'ws';
import { calcIvAndGreeks } from '../src/lib/blackScholes.ts';
import {
  INDEX_CONFIGS,
  type CandlePoint,
  type ChartInterval,
  type ExpiryContract,
  type IndexSymbol,
  type OptionChainResponse,
  type OptionChainRow,
  type TickUpdate,
} from '../src/types/market.ts';

const FLATTRADE_API_BASE = 'https://piconnect.flattrade.in/PiConnectAPI/';
const FLATTRADE_AUTH_TOKEN_URL = 'https://authapi.flattrade.in/trade/apitoken';
const FLATTRADE_WS_URL = 'wss://piconnect.flattrade.in/PiConnectWSAPI/';
const IST_OFFSET_SEC = 19800;

// Strictly allowlisted read-only market data endpoints (ZERO order/trading endpoints)
const ALLOWED_READ_ENDPOINTS = new Set([
  'GetQuotes',
  'SearchScrip',
  'GetOptionChain',
  'TPSeries',
  'GetSecurityInfo',
]);

export interface FlattradeTokenExchangeResult {
  ok: boolean;
  token?: string;
  client?: string;
  error?: string;
}

export async function exchangeFlattradeCode(
  code: string,
  apiKey: string,
  apiSecret: string,
): Promise<FlattradeTokenExchangeResult> {
  const cleanCode = code.trim();
  const cleanKey = apiKey.trim();
  const cleanSecret = apiSecret.trim();

  const sig = crypto
    .createHash('sha256')
    .update(`${cleanKey}${cleanCode}${cleanSecret}`, 'utf8')
    .digest('hex');

  const resp = await fetch(FLATTRADE_AUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: cleanKey,
      request_code: cleanCode,
      api_secret: sig,
    }),
  });

  const rawText = await resp.text();
  let data: {
    stat?: string;
    token?: string;
    client?: string;
    emsg?: string;
  } = {};

  try {
    data = JSON.parse(rawText) as typeof data;
  } catch {
    return {
      ok: false,
      error: `Flattrade returned HTTP ${resp.status} (non-JSON response). Verify Redirect URL and Static IP in wall.flattrade.in.`,
    };
  }

  if (!resp.ok || data.stat !== 'Ok' || !data.token) {
    const detail = data.emsg ? `Flattrade rejected token exchange: ${data.emsg}` : '';
    return {
      ok: false,
      error:
        detail ||
        `Flattrade token exchange rejected (HTTP ${resp.status}). Verify FT_API_KEY, FT_API_SECRET, Redirect URL, and Static IP on wall.flattrade.in.`,
    };
  }

  return {
    ok: true,
    token: data.token,
    client: data.client,
  };
}

async function flattradeReadPost<T>(
  endpoint: string,
  payload: Record<string, unknown>,
  jKey: string,
): Promise<T | null> {
  if (!ALLOWED_READ_ENDPOINTS.has(endpoint)) {
    throw new Error(`Endpoint ${endpoint} is not permitted in read-only mode`);
  }

  const body = `jData=${encodeURIComponent(JSON.stringify(payload))}&jKey=${encodeURIComponent(jKey)}`;
  const resp = await fetch(`${FLATTRADE_API_BASE}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });

  if (!resp.ok) return null;
  try {
    return (await resp.json()) as T;
  } catch {
    return null;
  }
}

interface RawQuote {
  stat?: string;
  lp?: string;
  c?: string;
  oi?: string;
  poi?: string;
  v?: string;
  bp1?: string;
  sp1?: string;
}

interface RawSearchResult {
  stat?: string;
  values?: Array<{
    tsym?: string;
    instname?: string;
    token?: string;
    exch?: string;
    exd?: string;
  }>;
}

interface RawChainResult {
  stat?: string;
  emsg?: string;
  values?: Array<{
    strprc: string;
    optt: 'CE' | 'PE';
    exch: string;
    token: string;
    tsym: string;
    ls?: string;
    ti?: string;
  }>;
}

interface RawSecurityInfo {
  stat?: string;
  exd?: string;
}

interface RawCandle {
  time: string;
  into: string;
  inth: string;
  intl: string;
  intc: string;
  intv?: string;
  v?: string;
}

function parseExdDate(exd: string): Date | null {
  if (!exd) return null;
  const cleaned = exd.trim();
  const parsed = Date.parse(cleaned);
  if (!Number.isNaN(parsed)) {
    const dt = new Date(parsed);
    dt.setHours(15, 30, 0, 0);
    return dt;
  }
  return null;
}

function parseFlattradeTimestamp(raw: string): number | null {
  // Format: "DD-MM-YYYY HH:MM:SS"
  const match = raw.match(/^(\d{2})-(\d{2})-(\d{4})\s+(\d{2}):(\d{2}):(\d{2})$/);
  if (!match) return null;
  const [, dd, mm, yyyy, hh, min, ss] = match;
  const utcMs = Date.UTC(
    Number(yyyy),
    Number(mm) - 1,
    Number(dd),
    Number(hh),
    Number(min),
    Number(ss),
  );
  // Flattrade returns IST wall-clock time; Lightweight Charts expects epoch shifted for local axis
  return Math.floor(utcMs / 1000);
}

export class FlattradeStreamManager {
  private ws: WebSocket | null = null;
  private isOpen = false;
  private activeUserId = '';
  private activeJKey = '';
  private subscribedKeys = new Set<string>();
  public tickCache = new Map<string, TickUpdate>();
  private onTickCallback: (tick: TickUpdate) => void;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(onTick: (tick: TickUpdate) => void) {
    this.onTickCallback = onTick;
  }

  public connect(userId: string, jKey: string): void {
    if (this.ws && this.activeJKey === jKey && this.isOpen) return;
    this.disconnect();
    this.activeUserId = userId;
    this.activeJKey = jKey;

    const ws = new WebSocket(FLATTRADE_WS_URL);
    this.ws = ws;

    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          t: 'c',
          uid: userId,
          actid: userId,
          susertoken: jKey,
          source: 'API',
        }),
      );
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as Record<string, string>;
        if (msg['t'] === 'ck' && msg['s'] === 'OK') {
          this.isOpen = true;
          this.subscribe(['NSE|26000', 'NSE|26009', 'NSE|26037', 'BSE|1', ...this.subscribedKeys]);
          return;
        }
        if ((msg['t'] === 'tk' || msg['t'] === 'tf') && msg['e'] && msg['tk']) {
          const key = `${msg['e']}|${msg['tk']}`;
          const prev = this.tickCache.get(key) || { e: msg['e'], tk: msg['tk'] };
          const updated: TickUpdate = {
            ...prev,
            e: msg['e'],
            tk: msg['tk'],
            ...(msg['lp'] !== undefined ? { lp: Number(msg['lp']) } : {}),
            ...(msg['oi'] !== undefined ? { oi: Number(msg['oi']) } : {}),
            ...(msg['v'] !== undefined ? { v: Number(msg['v']) } : {}),
            ...(msg['pc'] !== undefined ? { pc: Number(msg['pc']) } : {}),
            ...(msg['bp1'] !== undefined ? { bp1: Number(msg['bp1']) } : {}),
            ...(msg['sp1'] !== undefined ? { sp1: Number(msg['sp1']) } : {}),
          };
          this.tickCache.set(key, updated);
          this.onTickCallback(updated);
        }
      } catch {
        // Ignore malformed frame
      }
    });

    ws.on('close', () => {
      this.isOpen = false;
      if (this.activeJKey) {
        this.reconnectTimer = setTimeout(() => {
          if (this.activeJKey) this.connect(this.activeUserId, this.activeJKey);
        }, 4000);
      }
    });

    ws.on('error', () => {
      this.isOpen = false;
    });
  }

  public subscribe(instruments: string[]): void {
    const valid = instruments.filter((k) => /^[A-Z]+\|\d+$/.test(k));
    for (const k of valid) this.subscribedKeys.add(k);
    if (this.ws && this.isOpen && valid.length > 0) {
      this.ws.send(JSON.stringify({ t: 't', k: valid.join('#') }));
    }
  }

  public disconnect(): void {
    this.activeJKey = '';
    this.isOpen = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
  }
}

export async function fetchLiveQuote(
  userId: string,
  jKey: string,
  exch: string,
  token: string,
): Promise<RawQuote | null> {
  return flattradeReadPost<RawQuote>(
    'GetQuotes',
    { uid: userId, exch, token },
    jKey,
  );
}

export async function fetchLiveExpiries(
  userId: string,
  jKey: string,
  symbol: IndexSymbol,
): Promise<{
  spot: number;
  spotPrevClose: number;
  atm: number;
  contracts: ExpiryContract[];
}> {
  const cfg = INDEX_CONFIGS[symbol];
  const spotQ = await fetchLiveQuote(userId, jKey, cfg.spotExch, cfg.spotToken);
  const spot = Number(spotQ?.lp || 0);
  const spotPrevClose = Number(spotQ?.c || spot);
  const atm = spot ? Math.round(spot / cfg.step) * cfg.step : 0;

  let search = await flattradeReadPost<RawSearchResult>(
    'SearchScrip',
    { uid: userId, stext: `${symbol} ${atm || ''}`.trim(), exch: cfg.optExch },
    jKey,
  );
  if (!search?.values?.length) {
    search = await flattradeReadPost<RawSearchResult>(
      'SearchScrip',
      { uid: userId, stext: symbol, exch: cfg.optExch },
      jKey,
    );
  }

  const seen = new Set<string>();
  const contracts: ExpiryContract[] = [];
  for (const item of search?.values || []) {
    if ((item.instname === 'OPTIDX' || item.instname === 'OPTFUT') && item.tsym) {
      const prefix = item.tsym.slice(0, 14);
      if (seen.has(prefix)) continue;
      seen.add(prefix);
      const expDt = item.exd ? parseExdDate(item.exd) : null;
      const dteDays = expDt
        ? Math.max(0.25, Number(((expDt.getTime() - Date.now()) / 86400000).toFixed(2)))
        : 5;
      contracts.push({
        tsym: item.tsym,
        label: item.exd || item.tsym,
        expiryDate: item.exd || '',
        dteDays,
        instname: item.instname,
      });
    }
  }

  return { spot, spotPrevClose, atm, contracts: contracts.slice(0, 10) };
}

export async function fetchLiveOptionChain(
  userId: string,
  jKey: string,
  symbol: IndexSymbol,
  refTsymInput: string,
  count: number,
  streamMgr: FlattradeStreamManager,
): Promise<OptionChainResponse> {
  const cfg = INDEX_CONFIGS[symbol];
  const spotQ = await fetchLiveQuote(userId, jKey, cfg.spotExch, cfg.spotToken);
  const spot = Number(spotQ?.lp || 0);
  const spotPrevClose = Number(spotQ?.c || spot);
  const atm = spot ? Math.round(spot / cfg.step) * cfg.step : 0;

  let refTsym = refTsymInput;
  if (!refTsym) {
    const expData = await fetchLiveExpiries(userId, jKey, symbol);
    if (!expData.contracts.length) {
      throw new Error(`No option contracts found for ${symbol}`);
    }
    refTsym = expData.contracts[0].tsym;
  }

  const chainRes = await flattradeReadPost<RawChainResult>(
    'GetOptionChain',
    {
      uid: userId,
      tsym: refTsym,
      exch: cfg.optExch,
      strprc: String(atm),
      cnt: String(count),
    },
    jKey,
  );

  if (!chainRes || chainRes.stat !== 'Ok' || !chainRes.values?.length) {
    throw new Error(chainRes?.emsg || 'Failed to load option chain from Flattrade');
  }

  const first = chainRes.values[0];
  let dteDays = 5;
  let expiryLabel = refTsym;
  const secInfo = await flattradeReadPost<RawSecurityInfo>(
    'GetSecurityInfo',
    { uid: userId, exch: first.exch, token: first.token },
    jKey,
  );
  if (secInfo?.exd) {
    expiryLabel = secInfo.exd;
    const expDt = parseExdDate(secInfo.exd);
    if (expDt) {
      dteDays = Math.max(0.15, Number(((expDt.getTime() - Date.now()) / 86400000).toFixed(2)));
    }
  }
  const dteYears = dteDays / 365.0;

  const strikesMap = new Map<number, OptionChainRow>();
  const subKeys: string[] = [`${cfg.spotExch}|${cfg.spotToken}`];

  // Fetch initial quotes in small parallel batches for speed without hitting rate limits
  const quotes = await Promise.all(
    chainRes.values.map(async (item) => {
      const key = `${item.exch}|${item.token}`;
      subKeys.push(key);
      const cached = streamMgr.tickCache.get(key);
      if (cached && cached.lp !== undefined) {
        return { item, q: null, cached };
      }
      const q = await fetchLiveQuote(userId, jKey, item.exch, item.token);
      return { item, q, cached: null };
    }),
  );

  for (const { item, q, cached } of quotes) {
    const strike = Number(item.strprc);
    const lp = cached?.lp ?? Number(q?.lp || 0);
    const prevClose = Number(q?.c || lp);
    const oi = cached?.oi ?? Number(q?.oi || 0);
    const prevOi = Number(q?.poi || oi);
    const vol = cached?.v ?? Number(q?.v || 0);
    const bid = cached?.bp1 ?? Number(q?.bp1 || lp);
    const ask = cached?.sp1 ?? Number(q?.sp1 || lp);
    const chgPct = prevClose > 0 ? Number((((lp - prevClose) / prevClose) * 100).toFixed(2)) : 0;
    const greeks = calcIvAndGreeks(lp, spot, strike, dteYears, item.optt);

    const row = strikesMap.get(strike) || { strike, CE: null, PE: null };
    row[item.optt] = {
      exch: item.exch,
      token: item.token,
      tsym: item.tsym,
      lp,
      prevClose,
      chgPct,
      oi,
      oiChg: oi - prevOi,
      vol,
      bid,
      ask,
      ...greeks,
    };
    strikesMap.set(strike, row);
  }

  streamMgr.subscribe(subKeys);
  const rows = Array.from(strikesMap.values()).sort((a, b) => a.strike - b.strike);

  return {
    mode: 'live',
    symbol,
    spotExch: cfg.spotExch,
    spotToken: cfg.spotToken,
    spotLabel: cfg.label,
    spot,
    spotPrevClose,
    atm,
    refTsym,
    expiryLabel,
    dteDays,
    rows,
  };
}

export async function fetchLiveCandles(
  userId: string,
  jKey: string,
  exchange: string,
  token: string,
  interval: ChartInterval,
  days: number,
): Promise<CandlePoint[]> {
  const startSec = Math.floor(Date.now() / 1000) - days * 86400;
  const raw = await flattradeReadPost<RawCandle[]>(
    'TPSeries',
    {
      uid: userId,
      exch: exchange,
      token,
      st: String(startSec),
      intrv: interval,
    },
    jKey,
  );

  if (!Array.isArray(raw)) return [];

  const candles: CandlePoint[] = [];
  for (let i = raw.length - 1; i >= 0; i--) {
    const c = raw[i];
    const ts = parseFlattradeTimestamp(c.time);
    if (!ts) continue;
    candles.push({
      time: ts + IST_OFFSET_SEC,
      open: Number(c.into),
      high: Number(c.inth),
      low: Number(c.intl),
      close: Number(c.intc),
      volume: Number(c.intv || c.v || 0),
    });
  }
  return candles;
}
