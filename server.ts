import 'dotenv/config';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { WebSocket, WebSocketServer } from 'ws';
import {
  evaluateAlgoCycle,
  generateAiPaperOrderPrompt,
  runAiMarketScan,
} from './server/aiTradeAdvisor.ts';
import {
  fetchAlternateCandles,
  fetchAlternateExpiries,
  fetchAlternateOptionChain,
  fetchYahooDailyCandles,
  pollAlternateTicks,
  refreshContractLiveQuote,
} from './server/alternateFeeds.ts';
import { computeVerifiedSupportResistance } from './server/supportResistance.ts';
import {
  FlattradeStreamManager,
  exchangeFlattradeCode,
  fetchLiveCandles,
  fetchLiveExpiries,
  fetchLiveOptionChain,
} from './server/flattradeClient.ts';
import {
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  consumeAnyActiveNonce,
  consumeOAuthNonce,
  createOAuthNonce,
  deleteFlattradeSession,
  getFlattradeSession,
  getLastAuthError,
  getRedirectUri,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  saveFlattradeSession,
  setLastAuthError,
} from './server/oauthHelpers.ts';
import { OiAnomalyEngine } from './server/oiAnomalyEngine.ts';
import {
  generateSampleTicks,
  getSampleCandles,
  getSampleExpiries,
  getSampleOptionChain,
} from './server/sampleMarket.ts';
import {
  INDEX_CONFIGS,
  type AnomalySensitivity,
  type ChartInterval,
  type DataMode,
  type IndexSymbol,
  type OiAnomalyEvent,
  type TickUpdate,
} from './src/types/market.ts';

const FLATTRADE_LOGIN_URL = 'https://auth.flattrade.in/';
const VALID_INTERVALS = new Set<ChartInterval>(['1', '5', '15', '60']);
const VALID_EXCHANGES = new Set(['NSE', 'NFO', 'BSE', 'BFO', 'MCX']);
const VALID_SENSITIVITIES = new Set<AnomalySensitivity>(['conservative', 'balanced', 'aggressive']);
const VALID_MODES = new Set<DataMode>(['groww', 'yahoo', 'live', 'sample']);

const app = express();
app.set('trust proxy', 1);
app.use(express.json());
app.use(cookieParser());

const BASE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/',
};

const STATE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/auth/callback',
};

interface BrowserClientMeta {
  ws: WebSocket;
  mode: DataMode;
  symbol: IndexSymbol;
  expiry?: string;
  positionSymbols: IndexSymbol[];
}

const browserClients = new Set<BrowserClientMeta>();
const anomalyEngine = new OiAnomalyEngine();

function broadcastAnomaly(mode: DataMode, event: OiAnomalyEvent): void {
  const payload = JSON.stringify({ type: 'anomaly', mode, data: event });
  for (const client of browserClients) {
    if (
      client.mode === mode &&
      client.symbol === event.symbol &&
      client.ws.readyState === WebSocket.OPEN
    ) {
      client.ws.send(payload);
    }
  }
}

function broadcastLiveTick(tick: TickUpdate): void {
  const payload = JSON.stringify({ type: 'tick', mode: 'live', data: tick });
  for (const client of browserClients) {
    if (client.mode === 'live' && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(payload);
    }
  }
  const anomaly = anomalyEngine.processTick(tick);
  if (anomaly) {
    broadcastAnomaly('live', anomaly);
  }
}

const streamManager = new FlattradeStreamManager(broadcastLiveTick);

function parseSymbol(raw: unknown): IndexSymbol {
  const upper = String(raw || 'NIFTY').toUpperCase();
  if (upper in INDEX_CONFIGS) return upper as IndexSymbol;
  return 'NIFTY';
}

function parseInterval(raw: unknown): ChartInterval {
  const val = String(raw || '5') as ChartInterval;
  return VALID_INTERVALS.has(val) ? val : '5';
}

function parseDataMode(raw: unknown): DataMode {
  const val = String(raw || 'groww').toLowerCase() as DataMode;
  return VALID_MODES.has(val) ? val : 'groww';
}

// --- 1. FLATTRADE OAUTH ROUTES (POPUP FLOW) ---

app.get('/api/auth/status', (req, res) => {
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getFlattradeSession(sid);
  const configured = Boolean(
    process.env['FT_API_KEY']?.trim() &&
      process.env['FT_API_SECRET']?.trim() &&
      process.env['FT_USER_ID']?.trim(),
  );

  res.json({
    connected: Boolean(session),
    configured,
    userId: session?.userId || '',
    callbackUrl: getRedirectUri('/auth/callback'),
    lastError: session ? null : getLastAuthError(),
  });
});

app.get('/api/auth/url', (_req, res) => {
  const apiKey = (process.env['FT_API_KEY'] || '').trim();
  const apiSecret = (process.env['FT_API_SECRET'] || '').trim();
  const userId = (process.env['FT_USER_ID'] || '').trim();

  if (!apiKey || !apiSecret || !userId) {
    res.status(400).json({
      error:
        'Configure FT_USER_ID, FT_API_KEY, and FT_API_SECRET in Settings > Secrets before connecting Flattrade.',
    });
    return;
  }

  setLastAuthError(null);
  const nonce = createOAuthNonce();
  res.cookie(STATE_COOKIE_NAME, nonce, {
    ...STATE_COOKIE_OPTIONS,
    maxAge: 10 * 60 * 1000,
  });

  // Flattrade auth portal requires ?app_key=<API_KEY> (NOT ?app=)
  const url = `${FLATTRADE_LOGIN_URL}?app_key=${encodeURIComponent(apiKey)}`;
  res.json({ url });
});

app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
  const codeRaw = req.query['code'] ?? req.query['request_code'];
  const code = typeof codeRaw === 'string' ? codeRaw.trim() : undefined;
  const clientParam = typeof req.query['client'] === 'string' ? req.query['client'].trim() : undefined;
  const cookieNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

  res.clearCookie(STATE_COOKIE_NAME, STATE_COOKIE_OPTIONS);

  if (!code) {
    const msg = 'Flattrade did not return an authorization code. Verify your Redirect URL on wall.flattrade.in.';
    setLastAuthError(msg);
    res.status(400).type('html').send(renderOAuthCallbackHtml(false, msg));
    return;
  }

  const cookieVerified = consumeOAuthNonce(cookieNonce);
  const serverPendingVerified = !cookieVerified ? consumeAnyActiveNonce() : false;

  if (!cookieVerified && !serverPendingVerified) {
    const msg = 'Flattrade OAuth session expired. Please click Connect Flattrade again.';
    setLastAuthError(msg);
    res.status(400).type('html').send(renderOAuthCallbackHtml(false, msg));
    return;
  }

  const apiKey = (process.env['FT_API_KEY'] || '').trim();
  const apiSecret = (process.env['FT_API_SECRET'] || '').trim();
  const expectedUserId = (process.env['FT_USER_ID'] || '').trim();

  try {
    const result = await exchangeFlattradeCode(code, apiKey, apiSecret);
    if (!result.ok || !result.token) {
      const msg = result.error || 'Flattrade token exchange failed.';
      setLastAuthError(msg);
      res.status(400).type('html').send(renderOAuthCallbackHtml(false, msg));
      return;
    }

    const returnedClient = (result.client || clientParam || '').trim();
    if (
      !cookieVerified &&
      expectedUserId &&
      returnedClient &&
      returnedClient.toUpperCase() !== expectedUserId.toUpperCase()
    ) {
      const msg = `Logged-in Flattrade client (${returnedClient}) does not match configured FT_USER_ID (${expectedUserId}).`;
      setLastAuthError(msg);
      res.status(403).type('html').send(renderOAuthCallbackHtml(false, msg));
      return;
    }

    const userId = returnedClient || expectedUserId;
    const sessionId = crypto.randomBytes(32).toString('hex');
    saveFlattradeSession(sessionId, result.token, userId);
    setLastAuthError(null);

    streamManager.connect(userId, result.token);

    res.cookie(SESSION_COOKIE_NAME, sessionId, {
      ...BASE_COOKIE_OPTIONS,
      maxAge: 24 * 60 * 60 * 1000,
    });
    res.type('html').send(renderOAuthCallbackHtml(true));
  } catch (err) {
    console.error('Flattrade OAuth callback error:', err);
    const msg = 'Unable to reach Flattrade token endpoint (authapi.flattrade.in).';
    setLastAuthError(msg);
    res.status(500).type('html').send(renderOAuthCallbackHtml(false, msg));
  }
});

app.post('/api/auth/logout', (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  deleteFlattradeSession(sid);
  streamManager.disconnect();
  res.clearCookie(SESSION_COOKIE_NAME, BASE_COOKIE_OPTIONS);
  res.json({ ok: true });
});

// --- 2. STRICTLY READ-ONLY MARKET DATA & ANALYTICS ENDPOINTS (ZERO ORDER ROUTES) ---

app.get('/api/expiries', async (req, res) => {
  const symbol = parseSymbol(req.query['symbol']);
  const requestedMode = parseDataMode(req.query['mode']);
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getFlattradeSession(sid);

  if (requestedMode === 'groww' || requestedMode === 'yahoo') {
    try {
      const altData = await fetchAlternateExpiries(symbol, requestedMode);
      res.json(altData);
      return;
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? `${requestedMode === 'groww' ? 'Groww' : 'Yahoo'} feed error: ${err.message}`
            : 'Failed to fetch expiries from alternate feed',
      });
      return;
    }
  }

  if (requestedMode === 'live') {
    if (!session) {
      res.status(401).json({ error: 'Connect Flattrade to load live broker expiries.' });
      return;
    }
    try {
      const liveData = await fetchLiveExpiries(session.userId, session.jKey, symbol);
      res.json({ mode: 'live', symbol, ...liveData });
      return;
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to fetch live expiries',
      });
      return;
    }
  }

  res.json(getSampleExpiries(symbol));
});

app.get('/api/option-chain', async (req, res) => {
  const symbol = parseSymbol(req.query['symbol']);
  const refTsym = typeof req.query['ref_tsym'] === 'string' ? req.query['ref_tsym'].slice(0, 48) : '';
  const count = Math.min(20, Math.max(4, Number(req.query['count'] || 10)));
  const requestedMode = parseDataMode(req.query['mode']);
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getFlattradeSession(sid);

  if (requestedMode === 'groww' || requestedMode === 'yahoo') {
    try {
      const chain = await fetchAlternateOptionChain(symbol, requestedMode, refTsym, count);
      anomalyEngine.registerChainSnapshot(chain);
      res.json(chain);
      return;
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? `${requestedMode === 'groww' ? 'Groww' : 'Yahoo'} option chain error: ${err.message}`
            : 'Failed to load option chain from alternate feed',
      });
      return;
    }
  }

  if (requestedMode === 'live') {
    if (!session) {
      res.status(401).json({ error: 'Connect Flattrade to load live broker option chain.' });
      return;
    }
    try {
      streamManager.connect(session.userId, session.jKey);
      const chain = await fetchLiveOptionChain(
        session.userId,
        session.jKey,
        symbol,
        refTsym,
        count,
        streamManager,
      );
      anomalyEngine.registerChainSnapshot(chain);
      res.json(chain);
      return;
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to load live option chain',
      });
      return;
    }
  }

  const sampleChain = getSampleOptionChain(symbol, refTsym, count);
  anomalyEngine.registerChainSnapshot(sampleChain);
  res.json(sampleChain);
});

app.get('/api/signals', async (req, res) => {
  const symbol = parseSymbol(req.query['symbol']);
  const refTsym = typeof req.query['ref_tsym'] === 'string' ? req.query['ref_tsym'].slice(0, 48) : '';
  const count = Math.min(20, Math.max(4, Number(req.query['count'] || 10)));
  const requestedMode = parseDataMode(req.query['mode']);
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getFlattradeSession(sid);

  try {
    let chain;
    if (requestedMode === 'groww' || requestedMode === 'yahoo') {
      chain = await fetchAlternateOptionChain(symbol, requestedMode, refTsym, count);
    } else if (requestedMode === 'live') {
      if (!session) {
        res.status(401).json({ error: 'Connect Flattrade to compute live broker signals.' });
        return;
      }
      chain = await fetchLiveOptionChain(
        session.userId,
        session.jKey,
        symbol,
        refTsym,
        count,
        streamManager,
      );
    } else {
      chain = getSampleOptionChain(symbol, refTsym, count);
    }

    anomalyEngine.registerChainSnapshot(chain);
    const snapshot = anomalyEngine.generateSignalsSnapshot(chain);
    res.json({
      ...snapshot,
      sensitivity: anomalyEngine.getSensitivity(),
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to compute option signals',
    });
  }
});

app.post('/api/anomalies/sensitivity', (req, res) => {
  if (req.cookies?.[SESSION_COOKIE_NAME] && !isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }
  const raw = String(req.body?.sensitivity || '') as AnomalySensitivity;
  if (!VALID_SENSITIVITIES.has(raw)) {
    res.status(400).json({ error: 'Sensitivity must be conservative, balanced, or aggressive' });
    return;
  }
  anomalyEngine.setSensitivity(raw);
  res.json({ sensitivity: anomalyEngine.getSensitivity() });
});

app.post('/api/anomalies/clear', (req, res) => {
  if (req.cookies?.[SESSION_COOKIE_NAME] && !isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }
  const symbol = req.body?.symbol ? parseSymbol(req.body.symbol) : undefined;
  anomalyEngine.clearAnomalies(symbol);
  res.json({ ok: true });
});

function calcSimpleEma(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let ema = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
}

function calcSimpleRsi(values: number[], period = 14): number | null {
  if (values.length <= period) return null;
  let gains = 0;
  let losses = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    if (diff > 0) gains += diff;
    else losses += Math.abs(diff);
  }
  if (losses === 0) return 100;
  const rs = gains / losses;
  return Number((100 - 100 / (1 + rs)).toFixed(1));
}

const srCache = new Map<
  string,
  { expiresAt: number; data: import('./src/types/market.ts').SupportResistanceResponse }
>();

async function getVerifiedSupportResistanceForSymbol(
  symbol: IndexSymbol,
  mode: DataMode,
  liveSpotOverride?: number,
): Promise<import('./src/types/market.ts').SupportResistanceResponse> {
  const cacheKey = `${symbol}|${mode}`;
  const now = Date.now();
  const cached = srCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }

  const chainCtx = anomalyEngine.getLatestChainContext(symbol);
  const cfg = INDEX_CONFIGS[symbol];
  const spotExch = chainCtx?.spotExch || cfg.spotExch;
  const spotToken = chainCtx?.spotToken || cfg.spotToken;
  const effectiveSource: 'groww' | 'yahoo' = mode === 'yahoo' ? 'yahoo' : 'groww';

  const safeFetch = async <T>(p: Promise<T>, fallback: T, timeoutMs = 4500): Promise<T> => {
    try {
      const res = await Promise.race([
        p,
        new Promise<T>((resolve) => setTimeout(() => resolve(fallback), timeoutMs)),
      ]);
      return res;
    } catch {
      return fallback;
    }
  };

  let c5m: import('./src/types/market.ts').CandlePoint[] = [];
  let c15m: import('./src/types/market.ts').CandlePoint[] = [];
  let c1h: import('./src/types/market.ts').CandlePoint[] = [];
  let c1d: import('./src/types/market.ts').CandlePoint[] = [];

  if (mode === 'sample') {
    c5m = getSampleCandles(spotExch, spotToken, '5');
    c15m = getSampleCandles(spotExch, spotToken, '15');
    c1h = getSampleCandles(spotExch, spotToken, '60');
    c1d = c1h;
  } else {
    [c5m, c15m, c1h, c1d] = await Promise.all([
      safeFetch(fetchAlternateCandles(effectiveSource, spotExch, spotToken, '5', 5, symbol), []),
      safeFetch(fetchAlternateCandles(effectiveSource, spotExch, spotToken, '15', 5, symbol), []),
      safeFetch(fetchAlternateCandles(effectiveSource, spotExch, spotToken, '60', 30, symbol), []),
      safeFetch(fetchYahooDailyCandles(symbol, '3mo'), []),
    ]);
  }

  // Fallback to sample candles only if all live timeframes failed
  if (!c5m.length && !c15m.length && !c1h.length && !c1d.length) {
    c15m = getSampleCandles(spotExch, spotToken, '15');
    c1h = getSampleCandles(spotExch, spotToken, '60');
  }

  const latestSpot =
    (liveSpotOverride && liveSpotOverride > 0 ? liveSpotOverride : 0) ||
    chainCtx?.spot ||
    c5m[c5m.length - 1]?.close ||
    c15m[c15m.length - 1]?.close ||
    c1h[c1h.length - 1]?.close ||
    c1d[c1d.length - 1]?.close ||
    0;

  const data = computeVerifiedSupportResistance({
    symbol,
    mode,
    spot: latestSpot,
    candlesByTf: {
      '5m': c5m,
      '15m': c15m,
      '1H': c1h,
      '1D': c1d,
    },
    topCeWalls: chainCtx?.topCeWalls || [],
    topPeWalls: chainCtx?.topPeWalls || [],
  });

  srCache.set(cacheKey, { expiresAt: now + 45_000, data });
  return data;
}

app.get('/api/support-resistance', async (req, res) => {
  const symbol = parseSymbol(req.query['symbol']);
  const requestedMode = parseDataMode(req.query['mode'] ?? 'groww');
  const spotParam = Number(req.query['spot']);

  try {
    const result = await getVerifiedSupportResistanceForSymbol(
      symbol,
      requestedMode,
      Number.isFinite(spotParam) && spotParam > 0 ? spotParam : undefined,
    );
    res.json(result);
  } catch (err) {
    console.error('Support/Resistance calculation error:', err);
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to compute verified S&R levels',
    });
  }
});

async function buildAiTrendContext(
  symbol: IndexSymbol,
  mode: DataMode,
): Promise<import('./src/types/market.ts').AiMarketTrendContext | undefined> {
  const chainCtx = anomalyEngine.getLatestChainContext(symbol);
  const cfg = INDEX_CONFIGS[symbol];
  const spotExch = chainCtx?.spotExch || cfg.spotExch;
  const spotToken = chainCtx?.spotToken || cfg.spotToken;

  let spotChange3hPct: number | null = null;
  let ema9VsEma21Pct: number | null = null;
  let rsi14: number | null = null;
  let srData: import('./src/types/market.ts').SupportResistanceResponse | null = null;

  try {
    const candlePromise =
      mode === 'groww' || mode === 'yahoo'
        ? fetchAlternateCandles(mode, spotExch, spotToken, '15', 2, symbol)
        : Promise.resolve(getSampleCandles(spotExch, spotToken, '15'));

    const [candles, srRes] = await Promise.all([
      Promise.race([
        candlePromise,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500)),
      ]),
      Promise.race([
        getVerifiedSupportResistanceForSymbol(symbol, mode),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
      ]),
    ]);
    srData = srRes;

    if (candles && candles.length >= 12) {
      const closes = candles.map((c) => c.close).filter((v) => Number.isFinite(v) && v > 0);
      if (closes.length >= 12) {
        const latest = closes[closes.length - 1];
        const prev3h = closes[Math.max(0, closes.length - 13)];
        if (prev3h > 0) {
          spotChange3hPct = Number((((latest - prev3h) / prev3h) * 100).toFixed(2));
        }
        const ema9 = calcSimpleEma(closes, 9);
        const ema21 = calcSimpleEma(closes, Math.min(21, closes.length));
        if (ema9 && ema21 && ema21 > 0) {
          ema9VsEma21Pct = Number((((ema9 - ema21) / ema21) * 100).toFixed(2));
        }
        rsi14 = calcSimpleRsi(closes, 14);
      }
    }
  } catch {
    // Non-fatal: proceed with chain context even if candle fetch times out
  }

  const spotDayPct = chainCtx?.spotDayPct ?? 0;
  let intradayTrend: 'Uptrend' | 'Downtrend' | 'Sideways' = 'Sideways';
  if (
    ((ema9VsEma21Pct ?? 0) > 0.12 && (spotChange3hPct ?? 0) > 0.18) ||
    (spotDayPct >= 0.65 && (ema9VsEma21Pct ?? 0) >= -0.05) ||
    (spotChange3hPct !== null && spotChange3hPct >= 0.55)
  ) {
    intradayTrend = 'Uptrend';
  } else if (
    ((ema9VsEma21Pct ?? 0) < -0.12 && (spotChange3hPct ?? 0) < -0.18) ||
    (spotDayPct <= -0.65 && (ema9VsEma21Pct ?? 0) <= 0.05) ||
    (spotChange3hPct !== null && spotChange3hPct <= -0.55)
  ) {
    intradayTrend = 'Downtrend';
  }

  return {
    intradayTrend,
    spotDayPct,
    spotChange3hPct,
    ema9VsEma21Pct,
    rsi14,
    resistanceWall: chainCtx?.resistanceWall ?? null,
    supportWall: chainCtx?.supportWall ?? null,
    maxPain: chainCtx?.maxPain ?? null,
    netPutCallOiChg: chainCtx?.netPutCallOiChg ?? null,
    avgChainIv: chainCtx?.avgChainIv ?? null,
    verifiedResistance: srData?.nearestResistance
      ? {
          price: srData.nearestResistance.price,
          distancePct: srData.nearestResistance.distancePct,
          timeframes: srData.nearestResistance.timeframes,
          touches: srData.nearestResistance.touches,
          tier: srData.nearestResistance.tier,
        }
      : null,
    verifiedSupport: srData?.nearestSupport
      ? {
          price: srData.nearestSupport.price,
          distancePct: srData.nearestSupport.distancePct,
          timeframes: srData.nearestSupport.timeframes,
          touches: srData.nearestSupport.touches,
          tier: srData.nearestSupport.tier,
        }
      : null,
  };
}

async function loadNextExpiryOptionChain(
  symbol: IndexSymbol,
  requestedMode: DataMode,
  session: ReturnType<typeof getFlattradeSession>,
  currentRefTsym: string,
): Promise<import('./src/types/market.ts').OptionChainResponse | null> {
  try {
    let expContracts: import('./src/types/market.ts').ExpiryContract[] = [];
    if (requestedMode === 'groww' || requestedMode === 'yahoo') {
      const altExp = await fetchAlternateExpiries(symbol, requestedMode);
      expContracts = altExp.contracts || [];
    } else if (requestedMode === 'live' && session) {
      const liveExp = await fetchLiveExpiries(session.userId, session.jKey, symbol);
      expContracts = liveExp.contracts || [];
    } else {
      expContracts = getSampleExpiries(symbol).contracts || [];
    }

    const nextExp =
      expContracts.find(
        (c) => Number.isFinite(c.dteDays) && c.dteDays >= 2 && c.tsym !== currentRefTsym,
      ) ||
      expContracts.find((c) => c.tsym !== currentRefTsym && Number.isFinite(c.dteDays) && c.dteDays > 1);

    if (!nextExp) return null;

    let rolledChain: import('./src/types/market.ts').OptionChainResponse | null = null;
    if (requestedMode === 'groww' || requestedMode === 'yahoo') {
      rolledChain = await fetchAlternateOptionChain(symbol, requestedMode, nextExp.tsym, 10, true);
      if (/fallback|est/i.test(rolledChain.sourceLabel || '')) {
        rolledChain = await fetchAlternateOptionChain(symbol, requestedMode, nextExp.tsym, 10, true);
      }
    } else if (requestedMode === 'live' && session) {
      rolledChain = await fetchLiveOptionChain(
        session.userId,
        session.jKey,
        symbol,
        nextExp.tsym,
        10,
        streamManager,
      );
    } else {
      rolledChain = getSampleOptionChain(symbol, nextExp.tsym, 10);
    }

    if (
      rolledChain &&
      rolledChain.rows.length > 0 &&
      (requestedMode === 'sample' || !/fallback|est/i.test(rolledChain.sourceLabel || ''))
    ) {
      return rolledChain;
    }
    return null;
  } catch {
    return null;
  }
}

app.post('/api/paper/ai-prompt', async (req, res) => {
  if (req.cookies?.[SESSION_COOKIE_NAME] && !isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }

  const body = req.body as Record<string, unknown> | undefined;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ error: 'Invalid request body' });
    return;
  }

  const symbol = parseSymbol(body['symbol']);
  const requestedMode = parseDataMode(body['dataMode'] ?? 'groww');
  const exch = String(body['exch'] || INDEX_CONFIGS[symbol].optExch).toUpperCase();
  const token = String(body['token'] || '').trim();
  const tsym = String(body['tsym'] || '').trim().slice(0, 64);
  const optt = body['optt'] === 'PE' ? 'PE' : 'CE';
  const strike = Number(body['strike']);
  const ltp = Number(body['ltp']);
  const spot = Number(body['spot']);

  if (!VALID_EXCHANGES.has(exch) || !tsym || !Number.isFinite(strike) || strike <= 0 || !Number.isFinite(ltp) || ltp <= 0) {
    res.status(400).json({ error: 'Valid contract, strike, and positive LTP are required for AI analysis.' });
    return;
  }

  const rawImplication = String(body['signalImplication'] || 'Neutral');
  const signalImplication: 'Bullish' | 'Bearish' | 'Neutral' =
    rawImplication === 'Bullish' ? 'Bullish' : rawImplication === 'Bearish' ? 'Bearish' : 'Neutral';

  const rawBias = String(body['marketBias'] || 'Neutral-Range');
  const marketBias: 'Bullish' | 'Bearish' | 'Neutral-Range' =
    rawBias === 'Bullish' ? 'Bullish' : rawBias === 'Bearish' ? 'Bearish' : 'Neutral-Range';

  const rawCandidates = Array.isArray(body['candidates']) ? body['candidates'] : [];
  const candidates = rawCandidates
    .slice(0, 16)
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const c = item as Record<string, unknown>;
      const cExch = String(c['exch'] || exch).toUpperCase();
      const cToken = String(c['token'] || '').trim().slice(0, 20);
      const cTsym = String(c['tsym'] || '').trim().slice(0, 64);
      const cStrike = Number(c['strike']);
      const cOptt: 'CE' | 'PE' = c['optt'] === 'PE' ? 'PE' : 'CE';
      const cLtp = Number(c['ltp']);
      if (
        !VALID_EXCHANGES.has(cExch) ||
        !cTsym ||
        !Number.isFinite(cStrike) ||
        cStrike <= 0 ||
        !Number.isFinite(cLtp) ||
        cLtp <= 0
      ) {
        return null;
      }
      return {
        exch: cExch,
        token: cToken,
        tsym: cTsym,
        strike: cStrike,
        optt: cOptt,
        ltp: cLtp,
        oi: Number.isFinite(Number(c['oi'])) ? Number(c['oi']) : 0,
        oiChg: Number.isFinite(Number(c['oiChg'])) ? Number(c['oiChg']) : 0,
        iv: Number.isFinite(Number(c['iv'])) ? Number(c['iv']) : undefined,
        delta: Number.isFinite(Number(c['delta'])) ? Number(c['delta']) : undefined,
        theta: Number.isFinite(Number(c['theta'])) ? Number(c['theta']) : undefined,
      };
    })
    .filter((c): c is NonNullable<typeof c> => c !== null);

  const rawDteDays = Number.isFinite(Number(body['dteDays'])) ? Number(body['dteDays']) : 5;
  const manualOverride = Boolean(body['manualOverride']);

  try {
    let effExch = exch;
    let effToken = token.slice(0, 20);
    let effTsym = tsym;
    let effStrike = strike;
    let effOptt: 'CE' | 'PE' = optt === 'PE' ? 'PE' : 'CE';
    let effLtp = ltp;
    let effDteDays = rawDteDays;
    let effIv = Number.isFinite(Number(body['iv'])) ? Number(body['iv']) : undefined;
    let effDelta = Number.isFinite(Number(body['delta'])) ? Number(body['delta']) : undefined;
    let effTheta = Number.isFinite(Number(body['theta'])) ? Number(body['theta']) : undefined;
    let effOi = Number.isFinite(Number(body['oi'])) ? Number(body['oi']) : undefined;
    let effOiChg = Number.isFinite(Number(body['oiChg'])) ? Number(body['oiChg']) : undefined;
    let effSpot = Number.isFinite(spot) && spot > 0 ? spot : strike;
    let effLotSize = Number.isFinite(Number(body['lotSize'])) ? Number(body['lotSize']) : INDEX_CONFIGS[symbol].lotSize;
    let effCandidates: import('./src/types/market.ts').AiCandidateContract[] = candidates;
    let rolledPaperNote: string | null = null;

    // Never skip when DTE < 2: automatically switch to the next expiry (>= 2 DTE) option chain
    if (!manualOverride && effDteDays < 2) {
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const session = requestedMode === 'live' ? getFlattradeSession(sid) : null;
      const rolledChain = await loadNextExpiryOptionChain(symbol, requestedMode, session, '');
      if (rolledChain && rolledChain.rows.length > 0) {
        const atmIdx = rolledChain.rows.findIndex((r) => r.strike === rolledChain.atm);
        const center = atmIdx >= 0 ? atmIdx : Math.floor(rolledChain.rows.length / 2);
        const nearSlice = rolledChain.rows.slice(
          Math.max(0, center - 4),
          Math.min(rolledChain.rows.length, center + 5),
        );
        const nextCandidates: import('./src/types/market.ts').AiCandidateContract[] = [];
        for (const r of nearSlice) {
          if (r.CE && r.CE.lp > 0) {
            nextCandidates.push({
              exch: r.CE.exch,
              token: r.CE.token,
              tsym: r.CE.tsym,
              strike: r.strike,
              optt: 'CE',
              ltp: r.CE.lp,
              oi: r.CE.oi,
              oiChg: r.CE.oiChg,
              iv: r.CE.iv,
              delta: r.CE.delta,
              theta: r.CE.theta,
            });
          }
          if (r.PE && r.PE.lp > 0) {
            nextCandidates.push({
              exch: r.PE.exch,
              token: r.PE.token,
              tsym: r.PE.tsym,
              strike: r.strike,
              optt: 'PE',
              ltp: r.PE.lp,
              oi: r.PE.oi,
              oiChg: r.PE.oiChg,
              iv: r.PE.iv,
              delta: r.PE.delta,
              theta: r.PE.theta,
            });
          }
        }
        if (nextCandidates.length > 0) {
          effCandidates = nextCandidates;
          effDteDays = rolledChain.dteDays;
          effSpot = rolledChain.spot > 0 ? rolledChain.spot : effSpot;
          effLotSize = rolledChain.lotSize || effLotSize;
          const sameSide = nextCandidates.filter((c) => c.optt === effOptt);
          const matched =
            sameSide.find((c) => c.strike === effStrike) ||
            (sameSide.length > 0
              ? sameSide.reduce((best, cur) =>
                  Math.abs(cur.strike - effStrike) < Math.abs(best.strike - effStrike) ? cur : best,
                )
              : nextCandidates[0]);
          if (matched) {
            effExch = matched.exch;
            effToken = matched.token;
            effTsym = matched.tsym;
            effStrike = matched.strike;
            effOptt = matched.optt;
            effLtp = matched.ltp;
            effIv = matched.iv;
            effDelta = matched.delta;
            effTheta = matched.theta;
            effOi = matched.oi;
            effOiChg = matched.oiChg;
          }
          rolledPaperNote = `Auto-selected next expiry ${rolledChain.expiryLabel} (${rolledChain.dteDays.toFixed(1)} DTE) instead of <2 DTE near expiry.`;
        }
      }
    }

    const trendContext = await buildAiTrendContext(symbol, requestedMode);
    const plan = await generateAiPaperOrderPrompt({
      symbol,
      exch: effExch,
      token: effToken,
      tsym: effTsym,
      strike: effStrike,
      optt: effOptt,
      ltp: effLtp,
      spot: effSpot,
      pcr: Number.isFinite(Number(body['pcr'])) ? Number(body['pcr']) : 1,
      lotSize: effLotSize,
      lots: Number.isFinite(Number(body['lots'])) ? Number(body['lots']) : 1,
      dteDays: effDteDays,
      iv: effIv,
      delta: effDelta,
      theta: effTheta,
      oi: effOi,
      oiChg: effOiChg,
      signalCategory: String(body['signalCategory'] || 'Live Market Signal').slice(0, 80),
      signalSummary: String(body['signalSummary'] || `${effStrike} ${effOptt} active strike`).slice(0, 240),
      signalImplication,
      marketBias,
      candidates: effCandidates,
      manualOverride,
      trendContext,
    });
    if (rolledPaperNote) {
      plan.strikeSelectionNote = plan.strikeSelectionNote
        ? `${rolledPaperNote} ${plan.strikeSelectionNote}`
        : rolledPaperNote;
    }
    res.json(plan);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to generate AI order analysis.';
    const lower = message.toLowerCase();
    const isQuota = lower.includes('daily request quota') || lower.includes('billing-enabled');
    const isUnavailable = lower.includes('high demand') || lower.includes('temporarily');
    if (isQuota) {
      res.status(429).json({ error: message });
    } else if (isUnavailable) {
      res.status(503).json({ error: message });
    } else {
      console.error('AI Paper Order Prompt error:', err);
      res.status(500).json({ error: message });
    }
  }
});

app.post('/api/ai-scan', async (req, res) => {
  if (req.cookies?.[SESSION_COOKIE_NAME] && !isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }

  const body = req.body as Record<string, unknown> | undefined;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ error: 'Invalid request body' });
    return;
  }

  const symbol = parseSymbol(body['symbol']);
  const requestedMode = parseDataMode(body['dataMode'] ?? 'groww');
  const rawSpot = Number(body['spot']);
  const rawPrevClose = Number(body['spotPrevClose']);
  const rawPcr = Number(body['pcr']);
  const rawBias = String(body['marketBias'] || 'Neutral-Range');
  const marketBias: 'Bullish' | 'Bearish' | 'Neutral-Range' =
    rawBias === 'Bullish' ? 'Bullish' : rawBias === 'Bearish' ? 'Bearish' : 'Neutral-Range';

  const rawRtDir = String(body['realtimeDirection'] || 'NEUTRAL').toUpperCase();
  const realtimeDirection: 'BULL' | 'BEAR' | 'NEUTRAL' =
    rawRtDir === 'BULL' ? 'BULL' : rawRtDir === 'BEAR' ? 'BEAR' : 'NEUTRAL';
  const realtimeBullPct = Number.isFinite(Number(body['realtimeBullPct']))
    ? Math.max(0, Math.min(100, Number(body['realtimeBullPct'])))
    : 50;

  const optExchDefault = INDEX_CONFIGS[symbol].optExch;
  const rawCandidates = Array.isArray(body['candidates']) ? body['candidates'] : [];
  const candidates = rawCandidates
    .slice(0, 16)
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const c = item as Record<string, unknown>;
      const cExch = String(c['exch'] || optExchDefault).toUpperCase();
      const cToken = String(c['token'] || '').trim().slice(0, 20);
      const cTsym = String(c['tsym'] || '').trim().slice(0, 64);
      const cStrike = Number(c['strike']);
      const cOptt: 'CE' | 'PE' = c['optt'] === 'PE' ? 'PE' : 'CE';
      const cLtp = Number(c['ltp']);
      if (
        !VALID_EXCHANGES.has(cExch) ||
        !cTsym ||
        !Number.isFinite(cStrike) ||
        cStrike <= 0 ||
        !Number.isFinite(cLtp) ||
        cLtp <= 0
      ) {
        return null;
      }
      return {
        exch: cExch,
        token: cToken,
        tsym: cTsym,
        strike: cStrike,
        optt: cOptt,
        ltp: cLtp,
        oi: Number.isFinite(Number(c['oi'])) ? Number(c['oi']) : 0,
        oiChg: Number.isFinite(Number(c['oiChg'])) ? Number(c['oiChg']) : 0,
        iv: Number.isFinite(Number(c['iv'])) ? Number(c['iv']) : undefined,
        delta: Number.isFinite(Number(c['delta'])) ? Number(c['delta']) : undefined,
        theta: Number.isFinite(Number(c['theta'])) ? Number(c['theta']) : undefined,
      };
    })
    .filter((c): c is NonNullable<typeof c> => c !== null);

  try {
    const [trendContext, supportResistance] = await Promise.all([
      buildAiTrendContext(symbol, requestedMode),
      Promise.race([
        getVerifiedSupportResistanceForSymbol(
          symbol,
          requestedMode,
          Number.isFinite(rawSpot) && rawSpot > 0 ? rawSpot : undefined,
        ),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3500)),
      ]),
    ]);

    const effectiveSpot =
      Number.isFinite(rawSpot) && rawSpot > 0
        ? rawSpot
        : supportResistance?.spot || 0;
    const effectivePrevClose =
      Number.isFinite(rawPrevClose) && rawPrevClose > 0 ? rawPrevClose : effectiveSpot;

    const recentAnomalies = anomalyEngine.getAnomalies(symbol).slice(0, 6);
    const result = await runAiMarketScan(
      {
        symbol,
        dataMode: requestedMode,
        spot: effectiveSpot,
        spotPrevClose: effectivePrevClose,
        pcr: Number.isFinite(rawPcr) && rawPcr > 0 ? rawPcr : 1,
        marketBias,
        realtimeBullPct,
        realtimeDirection,
        candidates,
        forceRefresh: Boolean(body['forceRefresh']),
      },
      {
        trendContext,
        supportResistance,
        recentAnomalies,
      },
    );
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to complete AI market scan.';
    const lower = message.toLowerCase();
    const isQuota = lower.includes('daily request quota') || lower.includes('billing-enabled');
    const isUnavailable = lower.includes('high demand') || lower.includes('temporarily');
    if (isQuota) {
      res.status(429).json({ error: message });
    } else if (isUnavailable) {
      res.status(503).json({ error: message });
    } else {
      console.error('AI Market Scan error:', err);
      res.status(500).json({ error: message });
    }
  }
});

app.post('/api/algo/evaluate', async (req, res) => {
  if (req.cookies?.[SESSION_COOKIE_NAME] && !isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }

  const body = req.body as Record<string, unknown> | undefined;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ error: 'Invalid request body' });
    return;
  }

  const symbol = parseSymbol(body['symbol']);
  const requestedMode = parseDataMode(body['dataMode'] ?? 'groww');
  const rawCfg = (body['config'] ?? {}) as Record<string, unknown>;
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getFlattradeSession(sid);

  const config = {
    intervalMinutes: Math.max(1, Math.min(240, Math.round(Number(rawCfg['intervalMinutes']) || 30))),
    lotsPerTrade: Math.max(1, Math.min(25, Math.round(Number(rawCfg['lotsPerTrade']) || 1))),
    maxOpenPositions: Math.max(1, Math.min(6, Math.round(Number(rawCfg['maxOpenPositions']) || 2))),
    minConfidencePct: Math.max(50, Math.min(90, Math.round(Number(rawCfg['minConfidencePct']) || 65))),
    maxSlPct: Math.max(6, Math.min(25, Math.round(Number(rawCfg['maxSlPct']) || 15))),
    targetPct: Math.max(12, Math.min(60, Math.round(Number(rawCfg['targetPct']) || 28))),
    maxHoldMinutes: Math.max(15, Math.min(360, Math.round(Number(rawCfg['maxHoldMinutes']) || 90))),
    allowAutoEntry: rawCfg['allowAutoEntry'] !== false,
    allowAutoExit: rawCfg['allowAutoExit'] !== false,
    rollExpiryUnder2Dte: rawCfg['rollExpiryUnder2Dte'] !== false,
  };

  const rawPositions = Array.isArray(body['openPositions']) ? body['openPositions'] : [];
  const openPositions = rawPositions
    .slice(0, 12)
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const p = item as Record<string, unknown>;
      const exch = String(p['exch'] || INDEX_CONFIGS[symbol].optExch).toUpperCase();
      const token = String(p['token'] || '').trim().slice(0, 20);
      const tsym = String(p['tsym'] || '').trim().slice(0, 64);
      const posSym = parseSymbol(p['symbol'] ?? symbol);
      const key = String(p['key'] || `${exch}|${token}`).slice(0, 40);
      if (!VALID_EXCHANGES.has(exch) || !tsym) return null;
      return {
        key,
        symbol: posSym,
        exch,
        token,
        tsym,
        strike: Number.isFinite(Number(p['strike'])) ? Number(p['strike']) : undefined,
        optt: p['optt'] === 'PE' ? ('PE' as const) : p['optt'] === 'CE' ? ('CE' as const) : undefined,
        side: p['side'] === 'SELL' ? ('SELL' as const) : ('BUY' as const),
        qty: Math.max(1, Math.round(Number(p['qty']) || 1)),
        avgPrice: Number(p['avgPrice']) || 0,
        liveLtp: Number(p['liveLtp']) || 0,
        unrealizedPnlRs: Number(p['unrealizedPnlRs']) || 0,
        unrealizedPnlPct: Number(p['unrealizedPnlPct']) || 0,
        stopLoss: Number.isFinite(Number(p['stopLoss'])) ? Number(p['stopLoss']) : undefined,
        target: Number.isFinite(Number(p['target'])) ? Number(p['target']) : undefined,
        heldMinutes: Math.max(0, Math.round(Number(p['heldMinutes']) || 0)),
        entryLogic: typeof p['entryLogic'] === 'string' ? p['entryLogic'].slice(0, 300) : undefined,
      };
    })
    .filter((p): p is NonNullable<typeof p> => p !== null);

  const totalOpenPositions = Math.max(
    openPositions.length,
    Math.round(Number(body['totalOpenPositions']) || openPositions.length),
  );
  const availableMargin = Number.isFinite(Number(body['availableMargin']))
    ? Number(body['availableMargin'])
    : 500000;

  try {
    // 1. Load brand-new uncached option chain for this symbol server-side so multi-symbol algo works on real live prices
    let chain: import('./src/types/market.ts').OptionChainResponse;
    if (requestedMode === 'groww' || requestedMode === 'yahoo') {
      chain = await fetchAlternateOptionChain(symbol, requestedMode, '', 10, true);
      if (/fallback|est/i.test(chain.sourceLabel || '')) {
        // Retry once to ensure we get the live exchange chain instead of parity estimate
        chain = await fetchAlternateOptionChain(symbol, requestedMode, '', 10, true);
      }
    } else if (requestedMode === 'live' && session) {
      chain = await fetchLiveOptionChain(
        session.userId,
        session.jKey,
        symbol,
        '',
        10,
        streamManager,
      );
    } else {
      chain = getSampleOptionChain(symbol, '', 10);
    }
    anomalyEngine.registerChainSnapshot(chain);

    // Build lookup map of fresh live exchange LTPs from near-expiry chain first so existing open positions never lose live pricing
    const freshLegLtpByKey = new Map<string, number>();
    const freshLegLtpByTsym = new Map<string, number>();
    const indexChainLegs = (targetChain: import('./src/types/market.ts').OptionChainResponse) => {
      for (const r of targetChain.rows) {
        if (r.CE && r.CE.lp > 0) {
          freshLegLtpByKey.set(`${r.CE.exch}|${r.CE.token}`, r.CE.lp);
          freshLegLtpByTsym.set(r.CE.tsym, r.CE.lp);
        }
        if (r.PE && r.PE.lp > 0) {
          freshLegLtpByKey.set(`${r.PE.exch}|${r.PE.token}`, r.PE.lp);
          freshLegLtpByTsym.set(r.PE.tsym, r.PE.lp);
        }
      }
    };
    indexChainLegs(chain);

    // Never skip on DTE < 2: automatically switch to the next expiry (>= 2 DTE) option chain
    let rolledExpiryNote: string | null = null;
    if (config.rollExpiryUnder2Dte && Number.isFinite(chain.dteDays) && chain.dteDays < 2) {
      const rolledChain = await loadNextExpiryOptionChain(
        symbol,
        requestedMode,
        session,
        chain.refTsym || '',
      );
      if (rolledChain && rolledChain.rows.length > 0) {
        rolledExpiryNote = `Auto-rolled to next expiry ${rolledChain.expiryLabel} (${rolledChain.dteDays.toFixed(1)} DTE) from near-expiry ${chain.expiryLabel} (${chain.dteDays.toFixed(1)} DTE).`;
        chain = rolledChain;
        indexChainLegs(chain);
        anomalyEngine.registerChainSnapshot(chain);
      }
    }

    const isSyntheticFallback =
      requestedMode !== 'sample' && /fallback|est/i.test(chain.sourceLabel || '');

    const syncedOpenPositions = openPositions.map((p) => {
      const freshLtp = freshLegLtpByKey.get(p.key) ?? freshLegLtpByTsym.get(p.tsym);
      if (!freshLtp || freshLtp <= 0) return p;
      const signedQty = p.side === 'BUY' ? p.qty : -p.qty;
      const unrealizedPnlRs = Number((signedQty * (freshLtp - p.avgPrice)).toFixed(2));
      const cap = p.avgPrice * p.qty;
      const unrealizedPnlPct = cap > 0 ? Number(((unrealizedPnlRs / cap) * 100).toFixed(2)) : 0;
      return {
        ...p,
        liveLtp: freshLtp,
        unrealizedPnlRs,
        unrealizedPnlPct,
      };
    });

    // 2. Compute live PCR, chain bias & near-ATM liquid candidate legs
    let totalCeOi = 0;
    let totalPeOi = 0;
    let totalCeOiChg = 0;
    let totalPeOiChg = 0;
    const candidates: import('./src/types/market.ts').AiCandidateContract[] = [];
    const atmIdx = chain.rows.findIndex((r) => r.strike === chain.atm);
    const center = atmIdx >= 0 ? atmIdx : Math.floor(chain.rows.length / 2);
    const nearSlice = chain.rows.slice(Math.max(0, center - 4), Math.min(chain.rows.length, center + 5));

    for (const r of chain.rows) {
      if (r.CE) {
        totalCeOi += r.CE.oi || 0;
        totalCeOiChg += r.CE.oiChg || 0;
      }
      if (r.PE) {
        totalPeOi += r.PE.oi || 0;
        totalPeOiChg += r.PE.oiChg || 0;
      }
    }
    for (const r of nearSlice) {
      if (r.CE && r.CE.lp > 0) {
        candidates.push({
          exch: r.CE.exch,
          token: r.CE.token,
          tsym: r.CE.tsym,
          strike: r.strike,
          optt: 'CE',
          ltp: r.CE.lp,
          oi: r.CE.oi,
          oiChg: r.CE.oiChg,
          iv: r.CE.iv,
          delta: r.CE.delta,
          theta: r.CE.theta,
        });
      }
      if (r.PE && r.PE.lp > 0) {
        candidates.push({
          exch: r.PE.exch,
          token: r.PE.token,
          tsym: r.PE.tsym,
          strike: r.strike,
          optt: 'PE',
          ltp: r.PE.lp,
          oi: r.PE.oi,
          oiChg: r.PE.oiChg,
          iv: r.PE.iv,
          delta: r.PE.delta,
          theta: r.PE.theta,
        });
      }
    }

    const pcr = totalCeOi > 0 ? Number((totalPeOi / totalCeOi).toFixed(2)) : 1;
    const netPutCallOiChg = totalPeOiChg - totalCeOiChg;
    const marketBias: 'Bullish' | 'Bearish' | 'Neutral-Range' =
      pcr >= 1.12 || (pcr >= 1.02 && netPutCallOiChg > 0)
        ? 'Bullish'
        : pcr <= 0.85 || (pcr <= 0.96 && netPutCallOiChg < 0)
          ? 'Bearish'
          : 'Neutral-Range';

    // 3. Enrich with live 3h trend & verified MTF S&R
    const [trendContext, supportResistance] = await Promise.all([
      buildAiTrendContext(symbol, requestedMode),
      Promise.race([
        getVerifiedSupportResistanceForSymbol(symbol, requestedMode, chain.spot),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3500)),
      ]),
    ]);

    const recentAnomalies = anomalyEngine.getAnomalies(symbol).slice(0, 6);
    const effectiveConfig = isSyntheticFallback ? { ...config, allowAutoEntry: false } : config;
    const result = await evaluateAlgoCycle(
      {
        symbol,
        dataMode: requestedMode,
        config: effectiveConfig,
        openPositions: syncedOpenPositions,
        totalOpenPositions,
        availableMargin,
      },
      {
        chain,
        pcr,
        marketBias,
        netPutCallOiChg,
        candidates,
        trendContext,
        supportResistance,
        recentAnomalies,
      },
    );

    if (rolledExpiryNote) {
      result.guardrailNotes = [...result.guardrailNotes, rolledExpiryNote];
    }

    if (isSyntheticFallback) {
      result.guardrailNotes = [
        ...result.guardrailNotes,
        `Blocked auto-entry: live exchange chain unavailable (${chain.sourceLabel}); will not trade on parity estimates.`,
      ];
    }

    // 4. Post-AI execution quote refresh: re-fetch exact uncached live exchange LTP right at execution time
    //    so 3-15s of AI reasoning never causes a stale fill price.
    const isActionable =
      result.decision === 'ENTER_BUY_CE' ||
      result.decision === 'ENTER_BUY_PE' ||
      result.decision === 'EXIT_POSITION';

    if (
      isActionable &&
      result.selectedExch &&
      result.selectedToken &&
      (requestedMode === 'groww' || requestedMode === 'yahoo')
    ) {
      try {
        const freshQuote = await refreshContractLiveQuote(
          symbol,
          requestedMode,
          result.selectedExch,
          result.selectedToken,
          result.selectedTsym || undefined,
          chain.refTsym || '',
        );
        if (freshQuote && freshQuote.ltp > 0) {
          if (
            !freshQuote.isLiveExchange &&
            (result.decision === 'ENTER_BUY_CE' || result.decision === 'ENTER_BUY_PE')
          ) {
            result.decision = 'WAIT';
            result.guardrailNotes = [
              ...result.guardrailNotes,
              'Blocked auto-entry: live exchange quote refresh fell back to parity estimate.',
            ];
          } else {
            result.selectedLtp = freshQuote.ltp;
            result.spot = freshQuote.spot;
            result.evaluatedAt = freshQuote.quotedAt;
            if (result.decision === 'ENTER_BUY_CE' || result.decision === 'ENTER_BUY_PE') {
              result.slPrice = Math.max(
                0.05,
                Number((freshQuote.ltp * (1 - result.slPct / 100)).toFixed(2)),
              );
              result.targetPrice = Number(
                (freshQuote.ltp * (1 + result.targetPct / 100)).toFixed(2),
              );
            }
          }
        }
      } catch {
        // Retain initial force-fresh chain quote if post-AI micro-refresh times out
      }
    } else if (
      isActionable &&
      result.selectedExch &&
      result.selectedToken &&
      requestedMode === 'live' &&
      session
    ) {
      try {
        const latestLiveChain = await fetchLiveOptionChain(
          session.userId,
          session.jKey,
          symbol,
          chain.refTsym || '',
          10,
          streamManager,
        );
        for (const r of latestLiveChain.rows) {
          for (const leg of [r.CE, r.PE]) {
            if (
              leg &&
              leg.lp > 0 &&
              ((leg.exch === result.selectedExch && leg.token === result.selectedToken) ||
                (result.selectedTsym && leg.tsym === result.selectedTsym))
            ) {
              result.selectedLtp = leg.lp;
              result.spot = latestLiveChain.spot;
              result.evaluatedAt = Date.now();
              if (result.decision === 'ENTER_BUY_CE' || result.decision === 'ENTER_BUY_PE') {
                result.slPrice = Math.max(
                  0.05,
                  Number((leg.lp * (1 - result.slPct / 100)).toFixed(2)),
                );
                result.targetPrice = Number(
                  (leg.lp * (1 + result.targetPct / 100)).toFixed(2),
                );
              }
              break;
            }
          }
        }
      } catch {
        // Keep initial live broker chain quote
      }
    }

    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to complete Algo F&O evaluation.';
    const lower = message.toLowerCase();
    const isQuota = lower.includes('daily request quota') || lower.includes('billing-enabled');
    const isUnavailable = lower.includes('high demand') || lower.includes('temporarily');
    if (isQuota) {
      res.status(429).json({ error: message });
    } else if (isUnavailable) {
      res.status(503).json({ error: message });
    } else {
      console.error('Algo F&O evaluation error:', err);
      res.status(500).json({ error: message });
    }
  }
});

// Fast live quote checker for open paper positions (powers 10s + tab-wake hard SL/Target enforcement across all symbols & expiries)
app.post('/api/paper/check-brackets', async (req, res) => {
  const body = req.body as Record<string, unknown> | undefined;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ error: 'Invalid request body' });
    return;
  }

  const requestedMode = parseDataMode(body['mode'] ?? 'groww');
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getFlattradeSession(sid);
  const rawPositions = Array.isArray(body['positions']) ? body['positions'] : [];

  const positions = rawPositions
    .slice(0, 12)
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const p = item as Record<string, unknown>;
      const sym = parseSymbol(p['symbol'] ?? 'NIFTY');
      const exch = String(p['exch'] || INDEX_CONFIGS[sym].optExch).toUpperCase();
      const token = String(p['token'] || '').trim().slice(0, 24);
      const tsym = String(p['tsym'] || '').trim().slice(0, 64);
      const key = String(p['key'] || `${exch}|${token}`).slice(0, 48);
      if (!VALID_EXCHANGES.has(exch) || (!token && !tsym)) return null;
      return { key, symbol: sym, exch, token, tsym };
    })
    .filter((p): p is NonNullable<typeof p> => p !== null);

  if (positions.length === 0) {
    res.json({ quotes: {}, quotedAt: Date.now() });
    return;
  }

  const bySymbol = new Map<IndexSymbol, typeof positions>();
  for (const p of positions) {
    const arr = bySymbol.get(p.symbol) ?? [];
    arr.push(p);
    bySymbol.set(p.symbol, arr);
  }

  const quotes: Record<string, import('./src/types/market.ts').TickUpdate> = {};

  await Promise.all(
    Array.from(bySymbol.entries())
      .slice(0, 6)
      .map(async ([sym, posList]) => {
        try {
          let chain: import('./src/types/market.ts').OptionChainResponse;
          if (requestedMode === 'groww' || requestedMode === 'yahoo') {
            chain = await fetchAlternateOptionChain(sym, requestedMode, '', 12, true);
            if (/fallback|est/i.test(chain.sourceLabel || '')) {
              return;
            }
          } else if (requestedMode === 'live' && session) {
            chain = await fetchLiveOptionChain(
              session.userId,
              session.jKey,
              sym,
              '',
              12,
              streamManager,
            );
          } else {
            chain = getSampleOptionChain(sym, '', 12);
          }

          const byKey = new Map<string, import('./src/types/market.ts').OptionLeg>();
          const byTsym = new Map<string, import('./src/types/market.ts').OptionLeg>();
          const addRows = (c: import('./src/types/market.ts').OptionChainResponse) => {
            for (const row of c.rows) {
              if (row.CE && row.CE.lp > 0) {
                byKey.set(`${row.CE.exch}|${row.CE.token}`, row.CE);
                byTsym.set(row.CE.tsym, row.CE);
              }
              if (row.PE && row.PE.lp > 0) {
                byKey.set(`${row.PE.exch}|${row.PE.token}`, row.PE);
                byTsym.set(row.PE.tsym, row.PE);
              }
            }
          };
          addRows(chain);

          // If any open position is on a rolled next expiry (not found in near expiry), check next expiry too
          const hasUnmatched = posList.some(
            (p) => !byKey.has(p.key) && !(p.tsym && byTsym.has(p.tsym)),
          );
          if (hasUnmatched) {
            try {
              let expContracts: import('./src/types/market.ts').ExpiryContract[] = [];
              if (requestedMode === 'groww' || requestedMode === 'yahoo') {
                expContracts = (await fetchAlternateExpiries(sym, requestedMode)).contracts || [];
              } else if (requestedMode === 'live' && session) {
                expContracts = (await fetchLiveExpiries(session.userId, session.jKey, sym)).contracts || [];
              } else {
                expContracts = getSampleExpiries(sym).contracts || [];
              }
              const nextExp = expContracts.find((e) => e.tsym !== chain.refTsym && e.dteDays >= 2) || expContracts[1];
              if (nextExp) {
                let nextChain: import('./src/types/market.ts').OptionChainResponse | null = null;
                if (requestedMode === 'groww' || requestedMode === 'yahoo') {
                  nextChain = await fetchAlternateOptionChain(sym, requestedMode, nextExp.tsym, 12, true);
                  if (/fallback|est/i.test(nextChain.sourceLabel || '')) nextChain = null;
                } else if (requestedMode === 'live' && session) {
                  nextChain = await fetchLiveOptionChain(session.userId, session.jKey, sym, nextExp.tsym, 12, streamManager);
                } else {
                  nextChain = getSampleOptionChain(sym, nextExp.tsym, 12);
                }
                if (nextChain) addRows(nextChain);
              }
            } catch {
              // Ignore secondary expiry lookup failure
            }
          }

          for (const p of posList) {
            const leg = byKey.get(p.key) ?? (p.tsym ? byTsym.get(p.tsym) : undefined);
            if (leg && leg.lp > 0) {
              quotes[p.key] = {
                e: p.exch,
                tk: p.token,
                lp: leg.lp,
                oi: leg.oi,
                v: leg.vol,
                pc: leg.chgPct,
                bp1: leg.bid,
                sp1: leg.ask,
              };
            }
          }
        } catch {
          // Skip transient upstream fetch error on individual symbol
        }
      }),
  );

  res.json({ quotes, quotedAt: Date.now() });
});

app.get('/api/candles', async (req, res) => {
  const exchange = String(req.query['exchange'] || 'NSE').toUpperCase();
  const token = String(req.query['token'] || '26000');
  const interval = parseInterval(req.query['interval']);
  const days = Math.min(10, Math.max(1, Number(req.query['days'] || 3)));
  const requestedMode = parseDataMode(req.query['mode']);
  const hintSymbol = req.query['symbol'] ? parseSymbol(req.query['symbol']) : undefined;

  if (!VALID_EXCHANGES.has(exchange) || !/^\d{1,12}$/.test(token)) {
    res.status(400).json({ error: 'Invalid exchange or token parameter' });
    return;
  }

  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getFlattradeSession(sid);

  if (requestedMode === 'groww' || requestedMode === 'yahoo') {
    try {
      const candles = await fetchAlternateCandles(
        requestedMode,
        exchange,
        token,
        interval,
        days,
        hintSymbol,
      );
      res.json({ mode: requestedMode, candles });
      return;
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to fetch alternate chart candles',
      });
      return;
    }
  }

  if (requestedMode === 'live') {
    if (!session) {
      res.status(401).json({ error: 'Connect Flattrade to load live broker candles.' });
      return;
    }
    try {
      const candles = await fetchLiveCandles(
        session.userId,
        session.jKey,
        exchange,
        token,
        interval,
        days,
      );
      res.json({ mode: 'live', candles });
      return;
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to fetch historical candles',
      });
      return;
    }
  }

  res.json({ mode: 'sample', candles: getSampleCandles(exchange, token, interval) });
});

// --- 3. SERVER BOOTSTRAP + WEBSOCKET TICK & ANOMALY RELAY ---

async function startServer() {
  const port = Number(process.env['PORT'] || 3000);

  if (process.env['NODE_ENV'] !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve('dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws) => {
    const meta: BrowserClientMeta = {
      ws,
      mode: 'groww',
      symbol: 'NIFTY',
      positionSymbols: [],
    };
    browserClients.add(meta);

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          action?: string;
          mode?: DataMode;
          symbol?: string;
          expiry?: string;
          positionSymbols?: string[];
          instruments?: string[];
        };
        if (msg.action === 'configure') {
          if (msg.mode && VALID_MODES.has(msg.mode)) meta.mode = msg.mode;
          if (msg.symbol) meta.symbol = parseSymbol(msg.symbol);
          if (typeof msg.expiry === 'string') meta.expiry = msg.expiry.slice(0, 32);
          if (Array.isArray(msg.positionSymbols)) {
            const unique = new Set<IndexSymbol>();
            for (const s of msg.positionSymbols) {
              unique.add(parseSymbol(s));
              if (unique.size >= 6) break;
            }
            meta.positionSymbols = Array.from(unique);
          }
        } else if (msg.action === 'subscribe' && Array.isArray(msg.instruments)) {
          streamManager.subscribe(msg.instruments);
        }
      } catch {
        // Ignore invalid WS messages
      }
    });

    ws.on('close', () => {
      browserClients.delete(meta);
    });
  });

  // Sample mode tick + OI anomaly streamer (polls active symbol + all open position symbols)
  setInterval(() => {
    const activeSampleSymbols = new Set<IndexSymbol>();
    for (const client of browserClients) {
      if (client.mode === 'sample' && client.ws.readyState === WebSocket.OPEN) {
        activeSampleSymbols.add(client.symbol);
        for (const ps of client.positionSymbols) {
          activeSampleSymbols.add(ps);
        }
      }
    }
    for (const sym of activeSampleSymbols) {
      const ticks = generateSampleTicks(sym);
      const batchPayload = JSON.stringify({ type: 'ticks', mode: 'sample', data: ticks });
      for (const client of browserClients) {
        if (
          client.mode === 'sample' &&
          (client.symbol === sym || client.positionSymbols.includes(sym)) &&
          client.ws.readyState === WebSocket.OPEN
        ) {
          client.ws.send(batchPayload);
        }
      }
      // Run real OI anomaly detector over every sample tick
      for (const t of ticks) {
        const anomaly = anomalyEngine.processTick(t);
        if (anomaly) {
          broadcastAnomaly('sample', anomaly);
        }
      }
    }
  }, 1100);

  // Alternate real-data live poller (Groww / Yahoo) — polls every 5s for active symbol + all open position symbols
  let altPollInFlight = false;
  setInterval(async () => {
    if (altPollInFlight) return;
    const targets = new Map<
      string,
      { mode: 'groww' | 'yahoo'; symbol: IndexSymbol; expiry?: string }
    >();
    for (const client of browserClients) {
      if (
        (client.mode === 'groww' || client.mode === 'yahoo') &&
        client.ws.readyState === WebSocket.OPEN
      ) {
        const activeKey = `${client.mode}|${client.symbol}|${client.expiry || ''}`;
        if (!targets.has(activeKey)) {
          targets.set(activeKey, { mode: client.mode, symbol: client.symbol, expiry: client.expiry });
        }
        for (const ps of client.positionSymbols) {
          // Only skip if active poll already targets this symbol's default/near expiry
          if (ps === client.symbol && !client.expiry) continue;
          const posKey = `${client.mode}|${ps}|`;
          if (!targets.has(posKey) && targets.size < 8) {
            targets.set(posKey, { mode: client.mode, symbol: ps, expiry: undefined });
          }
        }
      }
    }
    if (targets.size === 0) return;

    altPollInFlight = true;
    try {
      for (const target of targets.values()) {
        try {
          const ticks = await pollAlternateTicks(target.symbol, target.mode, target.expiry, 10);
          const batchPayload = JSON.stringify({ type: 'ticks', mode: target.mode, data: ticks });
          for (const client of browserClients) {
            if (client.mode !== target.mode || client.ws.readyState !== WebSocket.OPEN) continue;
            const matchesActive =
              client.symbol === target.symbol && (client.expiry || '') === (target.expiry || '');
            const matchesPosition = client.positionSymbols.includes(target.symbol);
            if (matchesActive || matchesPosition) {
              client.ws.send(batchPayload);
            }
          }
          for (const t of ticks) {
            const anomaly = anomalyEngine.processTick(t);
            if (anomaly) {
              broadcastAnomaly(target.mode, anomaly);
            }
          }
        } catch {
          // Ignore transient upstream timeout on background poll
        }
      }
    } finally {
      altPollInFlight = false;
    }
  }, 5000);

  server.listen(port, '0.0.0.0', () => {
    console.log(`KitePulse Read-Only Options Data Server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
