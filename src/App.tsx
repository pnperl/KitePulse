import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bot,
  Briefcase,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Eye,
  EyeOff,
  Moon,
  RefreshCw,
  Server,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Table2,
} from 'lucide-react';
import { AlgoTraderView } from './components/AlgoTraderView.tsx';
import { GreeksLabView } from './components/GreeksLabView.tsx';
import { LivePositionRail } from './components/LivePositionRail.tsx';
import { MetricsBar, type MarketSummaryMetrics } from './components/MetricsBar.tsx';
import { OiAnalyticsView } from './components/OiAnalyticsView.tsx';
import { OptionChainTable } from './components/OptionChainTable.tsx';
import { PaperTradingView, type SignalPromptSeed } from './components/PaperTradingView.tsx';
import { RealtimeDirectionBar } from './components/RealtimeDirectionBar.tsx';
import { SignalsAlertsView } from './components/SignalsAlertsView.tsx';
import { SupportResistancePanel } from './components/SupportResistancePanel.tsx';
import { TradingChartPanel } from './components/TradingChartPanel.tsx';
import { VpsDeployView } from './components/VpsDeployView.tsx';
import {
  dispatchAlgoTradeNotification,
  dispatchBrowserAnomalyNotification,
  playAlgoTradeChime,
  playAnomalyChime,
} from './lib/alerts.ts';
import {
  appendAlgoCycleLog,
  loadAlgoState,
  saveAlgoState,
  syncClosedPaperTradesIntoAlgo,
} from './lib/algoTrader.ts';
import { computeMaxPain } from './lib/blackScholes.ts';
import { isTrustedOAuthOrigin } from './lib/formatters.ts';
import {
  cancelPaperOrder,
  clearPaperTradeLog,
  computeAccountSummary,
  createInitialPaperAccount,
  exitPaperPosition,
  loadPaperAccount,
  processPaperTicks,
  savePaperAccount,
  squareOffAllPaperPositions,
  submitPaperOrder,
  updatePositionBracket,
  type PlaceOrderInput,
} from './lib/paperTrading.ts';
import {
  EQUITY_INDEX_SYMBOLS,
  INDEX_CONFIGS,
  MCX_MORE_SYMBOLS,
  MCX_PRIMARY_SYMBOLS,
  type AiMarketScanResponse,
  type AnomalySensitivity,
  type AuthStatus,
  type BuySetupSuggestion,
  type CandlePoint,
  type ChartInterval,
  type ChartTarget,
  type DataMode,
  type ExpiryContract,
  type ExpiriesResponse,
  type IndexSymbol,
  type MarketSegment,
  type OiAnomalyEvent,
  type OptionChainResponse,
  type SignalsSnapshot,
  type SupportResistanceResponse,
  type TickUpdate,
} from './types/market.ts';
import type {
  AlgoConfig,
  AlgoCycleLog,
  AlgoEngineState,
  AlgoEvaluationResponse,
  AlgoOpenPositionSnapshot,
  AlgoTradeRecord,
} from './types/algo.ts';
import type {
  PaperAccountState,
  PaperContract,
  PaperPosition,
  PaperSide,
} from './types/paper.ts';

type NavTab = 'chain' | 'paper' | 'algo' | 'signals' | 'analytics' | 'deploy';
type AnalyticsSubTab = 'oi' | 'greeks';

const STRIKE_COUNTS = [8, 12, 16];

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('chain');
  const [analyticsSubTab, setAnalyticsSubTab] = useState<AnalyticsSubTab>('oi');
  const [isDark, setIsDark] = useState(true);

  // Market selection state
  const [symbol, setSymbol] = useState<IndexSymbol>('NIFTY');
  const [strikeCount, setStrikeCount] = useState<number>(10);
  const [expiries, setExpiries] = useState<ExpiryContract[]>([]);
  const [expiriesLoadedKey, setExpiriesLoadedKey] = useState<string>('');
  const [selectedRefTsym, setSelectedRefTsym] = useState<string>('');
  const [chain, setChain] = useState<OptionChainResponse | null>(null);
  const [chainLoading, setChainLoading] = useState<boolean>(true);
  const [chainError, setChainError] = useState<string | null>(null);

  // Collapsible Focus Controls (all sections collapsible on mobile & laptop)
  const [controlsOpenMobile, setControlsOpenMobile] = useState<boolean>(false);
  const [tapeOpen, setTapeOpen] = useState<boolean>(true);
  const [railOpen, setRailOpen] = useState<boolean>(true);
  const [setupStripOpen, setSetupStripOpen] = useState<boolean>(true);
  const [srPanelOpen, setSrPanelOpen] = useState<boolean>(true);
  const [chainPanelOpen, setChainPanelOpen] = useState<boolean>(true);
  const [chartPanelOpen, setChartPanelOpen] = useState<boolean>(true);

  // Auth & Feed Mode state
  const [authStatus, setAuthStatus] = useState<AuthStatus>({
    connected: false,
    configured: false,
    userId: '',
    callbackUrl: `${window.location.origin}/auth/callback`,
  });
  const [dataMode, setDataMode] = useState<DataMode>(() => {
    try {
      const saved = window.localStorage.getItem('kitepulse_data_source_v1') as DataMode | null;
      if (saved === 'groww' || saved === 'yahoo' || saved === 'sample') return saved;
    } catch {
      // Ignore storage errors
    }
    return 'groww';
  });
  const [connecting, setConnecting] = useState<boolean>(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  // Chart state
  const [activeChart, setActiveChart] = useState<ChartTarget | null>(null);
  const [chartInterval, setChartInterval] = useState<ChartInterval>('5');
  const [candles, setCandles] = useState<CandlePoint[]>([]);
  const [chartLoading, setChartLoading] = useState<boolean>(false);

  // Live ticks state
  const [liveTicks, setLiveTicks] = useState<Record<string, TickUpdate>>({});
  const [prevTicks, setPrevTicks] = useState<Record<string, number>>({});
  const [lastTickAt, setLastTickAt] = useState<number | null>(null);

  // OI Anomaly Detection & CE/PE Buying Setups state
  const [anomalies, setAnomalies] = useState<OiAnomalyEvent[]>([]);
  const [suggestions, setSuggestions] = useState<BuySetupSuggestion[]>([]);
  const [marketBias, setMarketBias] = useState<'Bullish' | 'Bearish' | 'Neutral-Range'>(
    'Neutral-Range',
  );
  const [signalsLoading, setSignalsLoading] = useState<boolean>(false);
  const [sensitivity, setSensitivity] = useState<AnomalySensitivity>('balanced');
  const [latestBannerAnomaly, setLatestBannerAnomaly] = useState<OiAnomalyEvent | null>(null);
  const [quickSetupLogicOpen, setQuickSetupLogicOpen] = useState<boolean>(false);

  // Multi-Timeframe Verified Support & Resistance state
  const [supportResistance, setSupportResistance] = useState<SupportResistanceResponse | null>(null);
  const [srLoading, setSrLoading] = useState<boolean>(false);
  const srReqSeqRef = useRef<number>(0);

  // Paper Trading Account State (persisted locally — zero real broker orders)
  const [paperAccount, setPaperAccount] = useState<PaperAccountState>(() => loadPaperAccount());
  const [draftPaperContract, setDraftPaperContract] = useState<PaperContract | null>(null);
  const [draftPaperSide, setDraftPaperSide] = useState<PaperSide>('BUY');
  const [focusedSignal, setFocusedSignal] = useState<SignalPromptSeed | null>(null);
  const [paperEventToast, setPaperEventToast] = useState<string | null>(null);

  // Autonomous Algo-F&O Trader State (persisted locally, scheduled every N variable minutes)
  const [algoState, setAlgoState] = useState<AlgoEngineState>(() => loadAlgoState('NIFTY'));
  const [algoRunning, setAlgoRunning] = useState<boolean>(false);
  const [algoRunningSymbol, setAlgoRunningSymbol] = useState<IndexSymbol | null>(null);
  const [algoLastError, setAlgoLastError] = useState<string | null>(null);
  const algoInFlightRef = useRef<boolean>(false);
  const algoStateRef = useRef<AlgoEngineState>(algoState);
  const paperAccountRef = useRef<PaperAccountState>(paperAccount);
  const liveTicksRef = useRef<Record<string, TickUpdate>>(liveTicks);
  const dataModeRef = useRef<DataMode>(dataMode);

  useEffect(() => {
    algoStateRef.current = algoState;
    saveAlgoState(algoState);
  }, [algoState]);

  useEffect(() => {
    paperAccountRef.current = paperAccount;
  }, [paperAccount]);

  useEffect(() => {
    liveTicksRef.current = liveTicks;
  }, [liveTicks]);

  useEffect(() => {
    dataModeRef.current = dataMode;
  }, [dataMode]);

  // Notification preferences
  const [browserAlertsEnabled, setBrowserAlertsEnabled] = useState<boolean>(false);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(false);
  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | 'unsupported'
  >(() =>
    typeof window !== 'undefined' && 'Notification' in window
      ? Notification.permission
      : 'unsupported',
  );

  // Persist paper account on every state change & reconcile any SL/Target/Manual exits into Algo Trade Log
  useEffect(() => {
    savePaperAccount(paperAccount);
    const openKeys = new Set(
      paperAccount.positions.filter((p) => p.netQty !== 0).map((p) => p.key),
    );
    setAlgoState((prev) => syncClosedPaperTradesIntoAlgo(prev, openKeys, paperAccount.closedTrades));
  }, [paperAccount]);

  // Keep refs for WS callback access without reconnecting WS
  const browserAlertsRef = useRef(browserAlertsEnabled);
  const soundEnabledRef = useRef(soundEnabled);
  useEffect(() => {
    browserAlertsRef.current = browserAlertsEnabled;
  }, [browserAlertsEnabled]);
  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  // OAuth popup, toast & WebSocket refs
  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showPaperToast = useCallback((msg: string, ms = 4000) => {
    setPaperEventToast(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setPaperEventToast(null);
      toastTimerRef.current = null;
    }, ms);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Sync Tailwind v4 dark class on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
  }, [isDark]);

  // Run live Paper Trading fill & SL/Target monitor safely via functional updater
  useEffect(() => {
    let triggeredEvent: string | null = null;
    let closedAlgoEvents: Array<{ tsym: string; exitReason: string; netPnl: number }> = [];
    setPaperAccount((prev) => {
      const hasOpenOrders = prev.orders.some((o) => o.status === 'OPEN');
      const hasBrackets = prev.positions.some(
        (p) => p.netQty !== 0 && (p.stopLoss !== undefined || p.target !== undefined),
      );
      if (!hasOpenOrders && !hasBrackets) return prev;
      const { nextState, events } = processPaperTicks(prev, liveTicks);
      if (events.length > 0) {
        triggeredEvent = events[0];
        const newClosedCount = nextState.closedTrades.length - prev.closedTrades.length;
        if (newClosedCount > 0) {
          const openAlgoKeys = new Set(
            algoStateRef.current.trades
              .filter((t) => t.status === 'OPEN')
              .map((t) => t.tsym),
          );
          closedAlgoEvents = nextState.closedTrades
            .slice(0, newClosedCount)
            .filter((ct) => openAlgoKeys.has(ct.tsym))
            .map((ct) => ({
              tsym: ct.tsym,
              exitReason: ct.exitReason,
              netPnl: ct.netPnl,
            }));
        }
        paperAccountRef.current = nextState;
        return nextState;
      }
      return prev;
    });
    if (triggeredEvent) {
      showPaperToast(triggeredEvent, 4500);
    }
    if (closedAlgoEvents.length > 0) {
      const cfg = algoStateRef.current.config;
      if (cfg.notifyOnExit) {
        const first = closedAlgoEvents[0];
        const tone = first.netPnl >= 0 ? 'exit_profit' : 'exit_loss';
        playAlgoTradeChime(tone, cfg.chimePreset, cfg.chimeVolume);
        if (cfg.browserNotifyAlgo) {
          dispatchAlgoTradeNotification({
            title: `Algo Exit · ${first.exitReason}`,
            body: `${first.tsym} closed (${first.netPnl >= 0 ? '+' : ''}₹${Math.round(first.netPnl).toLocaleString('en-IN')})`,
            tag: `algo-exit-${first.tsym}`,
          });
        }
      }
    }
  }, [liveTicks, showPaperToast]);

  // Always-on 10s + tab-wake background quote monitor for all open positions (enforces SL/Target even across expiries/tabs)
  const openPositionSignature = paperAccount.positions
    .filter((p) => p.netQty !== 0)
    .map((p) => p.key)
    .sort()
    .join(',');

  useEffect(() => {
    if (!openPositionSignature) return;
    let cancelled = false;
    let inFlight = false;

    const pollBracketQuotes = async () => {
      if (cancelled || inFlight) return;
      const openPositions = paperAccountRef.current.positions.filter((p) => p.netQty !== 0);
      if (openPositions.length === 0) return;

      inFlight = true;
      try {
        const resp = await fetch('/api/paper/check-brackets', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            mode: dataModeRef.current,
            positions: openPositions.map((p) => ({
              key: p.key,
              symbol: p.symbol,
              exch: p.exch,
              token: p.token,
              tsym: p.tsym,
            })),
          }),
        });
        if (!resp.ok || cancelled) return;
        const payload = (await resp.json()) as { quotes?: Record<string, TickUpdate> };
        const quotes = payload.quotes;
        if (!quotes || Object.keys(quotes).length === 0 || cancelled) return;

        const merged = { ...liveTicksRef.current, ...quotes };
        liveTicksRef.current = merged;
        setLiveTicks((prev) => ({ ...prev, ...quotes }));
      } catch {
        // Ignore transient network hiccups; next 10s cycle retries automatically
      } finally {
        inFlight = false;
      }
    };

    void pollBracketQuotes();
    const timer = window.setInterval(() => {
      void pollBracketQuotes();
    }, 10_000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void pollBracketQuotes();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [openPositionSignature]);

  const stopPopupPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const fetchAuthStatus = useCallback(async (expectConnected = false) => {
    try {
      const resp = await fetch('/api/auth/status', { credentials: 'include' });
      if (!resp.ok) return;
      const status = (await resp.json()) as AuthStatus;
      setAuthStatus(status);
      if (status.connected) {
        setDataMode('live');
        setAuthNotice(null);
      } else if (status.lastError) {
        setAuthNotice(status.lastError);
      } else if (expectConnected) {
        setAuthNotice(
          'Flattrade login completed, but your browser blocked the session cookie inside the preview iframe. Allow third-party cookies for this preview or open the app URL in a direct browser tab.',
        );
      }
    } catch {
      // Retain default sample mode if server is warming up
    }
  }, []);

  useEffect(() => {
    fetchAuthStatus();
  }, [fetchAuthStatus]);

  // Listen for OAuth popup completion messages (strict same-origin + popup handle check)
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (!popupRef.current || event.source !== popupRef.current) return;

      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPopupPolling();
        popupRef.current = null;
        setConnecting(false);
        setAuthNotice(null);
        fetchAuthStatus(true);
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPopupPolling();
        popupRef.current = null;
        setConnecting(false);
        setAuthNotice(event.data.error || 'Flattrade authentication failed.');
      }
    };

    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      stopPopupPolling();
    };
  }, [fetchAuthStatus, stopPopupPolling]);

  const handleConnectFlattrade = async () => {
    setAuthNotice(null);
    setConnecting(true);
    try {
      const resp = await fetch('/api/auth/url', { credentials: 'include' });
      const data = (await resp.json()) as { url?: string; error?: string };
      if (!resp.ok || !data.url) {
        setConnecting(false);
        setAuthNotice(
          data.error ||
            'Configure FT_USER_ID, FT_API_KEY, and FT_API_SECRET in Settings > Secrets.',
        );
        return;
      }

      const popup = window.open(data.url, 'flattrade_oauth', 'width=600,height=720');
      if (!popup) {
        setConnecting(false);
        setAuthNotice('Please allow popups for this site to sign in to Flattrade.');
        return;
      }

      popupRef.current = popup;
      stopPopupPolling();
      pollTimerRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPopupPolling();
        popupRef.current = null;
        setConnecting(false);
        await fetchAuthStatus(false);
      }, 500);
    } catch {
      setConnecting(false);
      setAuthNotice('Unable to start Flattrade OAuth flow.');
    }
  };

  const handleDisconnect = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
      setAuthStatus((prev) => ({ ...prev, connected: false, userId: '' }));
      setSelectedRefTsym('');
      setDataMode('groww');
      setAuthNotice(null);
    } catch {
      setAuthNotice('Unable to disconnect session.');
    }
  };

  const handleSelectDataMode = (nextMode: DataMode) => {
    if (nextMode === 'live' && !authStatus.connected) {
      handleConnectFlattrade();
      return;
    }
    setSelectedRefTsym('');
    setExpiries([]);
    setDataMode(nextMode);
    if (nextMode !== 'live') {
      try {
        window.localStorage.setItem('kitepulse_data_source_v1', nextMode);
      } catch {
        // Ignore storage errors
      }
    }
  };

  const handleToggleBrowserAlerts = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setNotificationPermission('unsupported');
      return;
    }
    if (Notification.permission === 'granted') {
      setBrowserAlertsEnabled((prev) => !prev);
      return;
    }
    if (Notification.permission === 'denied') {
      setNotificationPermission('denied');
      return;
    }
    try {
      const perm = await Notification.requestPermission();
      setNotificationPermission(perm);
      if (perm === 'granted') {
        setBrowserAlertsEnabled(true);
      }
    } catch {
      // Ignore permission prompt errors inside sandboxed iframes
    }
  };

  const handleToggleAlgoBrowserAlerts = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setNotificationPermission('unsupported');
      return;
    }
    if (Notification.permission === 'granted') {
      handleUpdateAlgoConfig({ browserNotifyAlgo: !algoStateRef.current.config.browserNotifyAlgo });
      return;
    }
    if (Notification.permission === 'denied') {
      setNotificationPermission('denied');
      return;
    }
    try {
      const perm = await Notification.requestPermission();
      setNotificationPermission(perm);
      if (perm === 'granted') {
        handleUpdateAlgoConfig({ browserNotifyAlgo: true });
      }
    } catch {
      // Ignore permission prompt errors inside sandboxed iframes
    }
  };

  const currentExpiryKey = `${symbol}|${dataMode}`;

  // Load expiries whenever index or dataMode changes
  useEffect(() => {
    let cancelled = false;
    async function loadExpiries() {
      setChainLoading(true);
      setChainError(null);
      setExpiries([]);
      setSelectedRefTsym('');
      try {
        const resp = await fetch(`/api/expiries?symbol=${symbol}&mode=${dataMode}`, {
          credentials: 'include',
        });
        const data = (await resp.json()) as ExpiriesResponse & { error?: string };
        if (cancelled) return;
        if (!resp.ok) {
          setChainError(data.error || 'Failed to load expiries');
          setChainLoading(false);
          return;
        }
        setExpiries(data.contracts);
        setSelectedRefTsym(data.contracts[0]?.tsym || '');
        setExpiriesLoadedKey(`${symbol}|${dataMode}`);
      } catch {
        if (!cancelled) {
          setChainError('Network error loading expiries.');
          setChainLoading(false);
        }
      }
    }
    loadExpiries();
    return () => {
      cancelled = true;
    };
  }, [symbol, dataMode]);

  // Load Option Chain once expiries match the active (symbol, dataMode)
  const loadOptionChain = useCallback(async () => {
    if (expiriesLoadedKey !== currentExpiryKey) return;
    setChainLoading(true);
    setChainError(null);
    try {
      const qs = new URLSearchParams({
        symbol,
        ref_tsym: selectedRefTsym,
        count: String(strikeCount),
        mode: dataMode,
      });
      const resp = await fetch(`/api/option-chain?${qs.toString()}`, {
        credentials: 'include',
      });
      const data = (await resp.json()) as OptionChainResponse & { error?: string };
      if (!resp.ok) {
        setChainError(data.error || 'Failed to load option chain');
        setChainLoading(false);
        return;
      }

      setChain(data);
      setChainLoading(false);

      const seeded: Record<string, TickUpdate> = {
        [`${data.spotExch}|${data.spotToken}`]: {
          e: data.spotExch,
          tk: data.spotToken,
          lp: data.spot,
        },
      };
      for (const r of data.rows) {
        if (r.CE) {
          seeded[`${r.CE.exch}|${r.CE.token}`] = {
            e: r.CE.exch,
            tk: r.CE.token,
            lp: r.CE.lp,
            oi: r.CE.oi,
            v: r.CE.vol,
          };
        }
        if (r.PE) {
          seeded[`${r.PE.exch}|${r.PE.token}`] = {
            e: r.PE.exch,
            tk: r.PE.token,
            lp: r.PE.lp,
            oi: r.PE.oi,
            v: r.PE.vol,
          };
        }
      }
      setLiveTicks((prev) => ({ ...prev, ...seeded }));
      setPrevTicks({});
    } catch {
      setChainError('Network error loading option chain.');
      setChainLoading(false);
    }
  }, [symbol, selectedRefTsym, strikeCount, dataMode, expiriesLoadedKey, currentExpiryKey]);

  useEffect(() => {
    loadOptionChain();
  }, [loadOptionChain]);

  // Load CE/PE Buying Setups & Anomaly History from backend
  const loadSignals = useCallback(async () => {
    if (expiriesLoadedKey !== currentExpiryKey) return;
    setSignalsLoading(true);
    try {
      const qs = new URLSearchParams({
        symbol,
        ref_tsym: selectedRefTsym,
        count: String(strikeCount),
        mode: dataMode,
      });
      const resp = await fetch(`/api/signals?${qs.toString()}`, {
        credentials: 'include',
      });
      if (!resp.ok) {
        setSignalsLoading(false);
        return;
      }
      const data = (await resp.json()) as SignalsSnapshot & {
        sensitivity?: AnomalySensitivity;
      };
      setSuggestions(data.suggestions || []);
      setMarketBias(data.marketBias || 'Neutral-Range');
      setAnomalies(data.anomalies || []);
      if (data.sensitivity) setSensitivity(data.sensitivity);
      setSignalsLoading(false);
    } catch {
      setSignalsLoading(false);
    }
  }, [symbol, selectedRefTsym, strikeCount, dataMode, expiriesLoadedKey, currentExpiryKey]);

  useEffect(() => {
    loadSignals();
  }, [loadSignals]);

  const handleSensitivityChange = async (next: AnomalySensitivity) => {
    setSensitivity(next);
    try {
      await fetch('/api/anomalies/sensitivity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ sensitivity: next }),
      });
    } catch {
      // Ignore transient error
    }
  };

  const handleClearAnomalies = async () => {
    setAnomalies([]);
    setLatestBannerAnomaly(null);
    try {
      await fetch('/api/anomalies/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ symbol }),
      });
    } catch {
      // Ignore transient error
    }
  };

  // Reset chart to current index/commodity spot when symbol changes
  useEffect(() => {
    const cfg = INDEX_CONFIGS[symbol];
    setActiveChart({
      exch: cfg.spotExch,
      token: cfg.spotToken,
      tsym: cfg.label,
      subtitle:
        cfg.segment === 'MCX'
          ? `${cfg.spotExch} Commodity (${cfg.unitLabel || 'INR'})`
          : `${cfg.spotExch} Index Spot`,
    });
    setDraftPaperContract(null);
    setFocusedSignal(null);
    setLatestBannerAnomaly(null);
    setQuickSetupLogicOpen(false);
  }, [symbol]);

  // Load candles for the active chart target
  useEffect(() => {
    if (!activeChart) return;
    let cancelled = false;
    async function loadCandles() {
      setChartLoading(true);
      try {
        const qs = new URLSearchParams({
          exchange: activeChart!.exch,
          token: activeChart!.token,
          interval: chartInterval,
          days: '3',
          mode: dataMode,
          symbol,
        });
        const resp = await fetch(`/api/candles?${qs.toString()}`, {
          credentials: 'include',
        });
        const data = (await resp.json()) as { candles?: CandlePoint[] };
        if (!cancelled) {
          setCandles(data.candles || []);
          setChartLoading(false);
        }
      } catch {
        if (!cancelled) {
          setCandles([]);
          setChartLoading(false);
        }
      }
    }
    loadCandles();
    return () => {
      cancelled = true;
    };
  }, [activeChart, chartInterval, dataMode, symbol]);

  // Unique symbols for all active open paper positions + enabled Algo watchlist (so P&L and Algo ticks stay continuously live across symbol switches)
  const openPositionSymbols = useMemo<IndexSymbol[]>(() => {
    const unique = new Set<IndexSymbol>();
    for (const p of paperAccount.positions) {
      if (p.netQty !== 0) unique.add(p.symbol);
    }
    if (algoState.config.enabled) {
      for (const s of algoState.config.symbols) {
        unique.add(s);
      }
    }
    return Array.from(unique);
  }, [paperAccount.positions, algoState.config.enabled, algoState.config.symbols]);

  const openPositionSymbolsKey = openPositionSymbols.join(',');
  const wsConfigRef = useRef({
    mode: dataMode,
    symbol,
    expiry: selectedRefTsym,
    positionSymbols: openPositionSymbols,
  });

  useEffect(() => {
    wsConfigRef.current = {
      mode: dataMode,
      symbol,
      expiry: selectedRefTsym,
      positionSymbols: openPositionSymbols,
    };
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          action: 'configure',
          mode: dataMode,
          symbol,
          expiry: selectedRefTsym,
          positionSymbols: openPositionSymbols,
        }),
      );
    }
  }, [dataMode, symbol, selectedRefTsym, openPositionSymbolsKey, openPositionSymbols]);

  // Persistent browser WebSocket to Express tick & OI anomaly relay (no reconnect drops on symbol switch)
  useEffect(() => {
    let closedByCleanup = false;
    let reconnectTimer: number | null = null;

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        const latest = wsConfigRef.current;
        ws.send(
          JSON.stringify({
            action: 'configure',
            mode: latest.mode,
            symbol: latest.symbol,
            expiry: latest.expiry,
            positionSymbols: latest.positionSymbols,
          }),
        );
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as {
            type: 'tick' | 'ticks' | 'anomaly';
            mode: DataMode;
            data: TickUpdate | TickUpdate[] | OiAnomalyEvent;
          };

          if (msg.type === 'anomaly') {
            const event = msg.data as OiAnomalyEvent;
            setAnomalies((prev) => {
              if (prev.some((a) => a.id === event.id)) return prev;
              return [event, ...prev].slice(0, 50);
            });
            setLatestBannerAnomaly(event);
            if (browserAlertsRef.current) {
              dispatchBrowserAnomalyNotification(event);
            }
            if (soundEnabledRef.current) {
              playAnomalyChime(event.implication);
            }
            return;
          }

          const incoming: TickUpdate[] =
            msg.type === 'ticks' && Array.isArray(msg.data)
              ? msg.data
              : msg.type === 'tick' && !Array.isArray(msg.data)
                ? [msg.data as TickUpdate]
                : [];
          if (!incoming.length) return;

          setLastTickAt(Date.now());
          setLiveTicks((prev) => {
            const next = { ...prev };
            const prevLpUpdates: Record<string, number> = {};
            for (const t of incoming) {
              const key = `${t.e}|${t.tk}`;
              if (prev[key]?.lp !== undefined && t.lp !== undefined && prev[key].lp !== t.lp) {
                prevLpUpdates[key] = prev[key].lp!;
              }
              next[key] = { ...prev[key], ...t };
            }
            if (Object.keys(prevLpUpdates).length > 0) {
              setPrevTicks((p) => ({ ...p, ...prevLpUpdates }));
            }
            return next;
          });
        } catch {
          // Ignore malformed WS message
        }
      };

      ws.onclose = () => {
        if (!closedByCleanup) {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };
    };

    connect();
    return () => {
      closedByCleanup = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, []);

  // Paper Trading Action Handlers
  const handleOpenPaperTicket = (contract: PaperContract, side: PaperSide) => {
    setDraftPaperContract(contract);
    setDraftPaperSide(side);
    setActiveChart({
      exch: contract.exch,
      token: contract.token,
      tsym: contract.tsym,
      subtitle: `${contract.strike ?? ''} ${contract.optt ?? ''} · Lot ${contract.lotSize}`.trim(),
    });
    setActiveTab('paper');
  };

  const handleOpenAiPromptForAnomaly = (ev: OiAnomalyEvent) => {
    const cfg = INDEX_CONFIGS[ev.symbol] || INDEX_CONFIGS[symbol];
    if (ev.symbol !== symbol) {
      setSymbol(ev.symbol);
    }
    const row = chain?.rows.find((r) => r.strike === ev.strike);
    const leg = ev.optt === 'CE' ? row?.CE : row?.PE;
    const key = `${ev.exch}|${ev.token}`;
    const lp = liveTicks[key]?.lp ?? leg?.lp ?? ev.ltp;

    const seed: SignalPromptSeed = {
      id: `anom-${ev.id}`,
      symbol: ev.symbol,
      exch: ev.exch,
      token: ev.token,
      tsym: ev.tsym,
      strike: ev.strike,
      optt: ev.optt,
      ltp: lp,
      category: ev.category,
      summary: ev.summary,
      implication: ev.implication === 'Volatile' ? 'Neutral' : ev.implication,
      oi: liveTicks[key]?.oi ?? leg?.oi ?? ev.oiAfter,
      oiChg: leg?.oiChg ?? ev.oiDelta,
      iv: leg?.iv,
      delta: leg?.delta,
      theta: leg?.theta,
      autoRun: true,
    };

    setFocusedSignal(seed);
    setDraftPaperContract({
      symbol: ev.symbol,
      exch: ev.exch,
      token: ev.token,
      tsym: ev.tsym,
      strike: ev.strike,
      optt: ev.optt,
      expiryLabel: chain?.expiryLabel || '',
      lotSize: chain?.lotSize ?? cfg.lotSize,
      ltp: lp,
    });
    setDraftPaperSide('BUY');
    setActiveChart({
      exch: ev.exch,
      token: ev.token,
      tsym: ev.tsym,
      subtitle: `${ev.strike} ${ev.optt} · ${ev.category}`,
    });
    setActiveTab('paper');
  };

  const handleAskAiDirectionForScan = (scan: AiMarketScanResponse) => {
    if (
      !scan.suggestedStrike ||
      !scan.suggestedOptt ||
      !scan.suggestedTsym ||
      !scan.suggestedExch ||
      !scan.suggestedToken ||
      !scan.suggestedLtp
    ) {
      return;
    }
    const cfg = INDEX_CONFIGS[scan.symbol] || INDEX_CONFIGS[symbol];
    const row = chain?.rows.find((r) => r.strike === scan.suggestedStrike);
    const leg = scan.suggestedOptt === 'CE' ? row?.CE : row?.PE;
    const key = `${scan.suggestedExch}|${scan.suggestedToken}`;
    const lp = liveTicks[key]?.lp ?? leg?.lp ?? scan.suggestedLtp;

    const seed: SignalPromptSeed = {
      id: `scan-${scan.symbol}-${scan.scannedAt}`,
      symbol: scan.symbol,
      exch: scan.suggestedExch,
      token: scan.suggestedToken,
      tsym: scan.suggestedTsym,
      strike: scan.suggestedStrike,
      optt: scan.suggestedOptt,
      ltp: lp,
      category: `AI Scan (${scan.direction})`,
      summary: scan.headline,
      implication: scan.direction === 'BULL' ? 'Bullish' : scan.direction === 'BEAR' ? 'Bearish' : 'Neutral',
      oi: liveTicks[key]?.oi ?? leg?.oi,
      oiChg: leg?.oiChg,
      iv: leg?.iv,
      delta: leg?.delta,
      theta: leg?.theta,
      autoRun: true,
    };

    setFocusedSignal(seed);
    setDraftPaperContract({
      symbol: scan.symbol,
      exch: scan.suggestedExch,
      token: scan.suggestedToken,
      tsym: scan.suggestedTsym,
      strike: scan.suggestedStrike,
      optt: scan.suggestedOptt,
      expiryLabel: chain?.expiryLabel || '',
      lotSize: chain?.lotSize ?? cfg.lotSize,
      ltp: lp,
    });
    setDraftPaperSide('BUY');
    setActiveChart({
      exch: scan.suggestedExch,
      token: scan.suggestedToken,
      tsym: scan.suggestedTsym,
      subtitle: `${scan.suggestedStrike} ${scan.suggestedOptt} · AI Scan`,
    });
    setActiveTab('paper');
  };

  const handleQuickChartTrade = (side: PaperSide) => {
    if (!activeChart || !chain) return;
    const cfg = INDEX_CONFIGS[symbol];
    for (const r of chain.rows) {
      if (r.CE && r.CE.token === activeChart.token && r.CE.exch === activeChart.exch) {
        const lp = liveTicks[`${r.CE.exch}|${r.CE.token}`]?.lp ?? r.CE.lp;
        handleOpenPaperTicket(
          {
            symbol,
            exch: r.CE.exch,
            token: r.CE.token,
            tsym: r.CE.tsym,
            strike: r.strike,
            optt: 'CE',
            expiryLabel: chain.expiryLabel,
            lotSize: chain.lotSize ?? cfg.lotSize,
            ltp: lp,
          },
          side,
        );
        return;
      }
      if (r.PE && r.PE.token === activeChart.token && r.PE.exch === activeChart.exch) {
        const lp = liveTicks[`${r.PE.exch}|${r.PE.token}`]?.lp ?? r.PE.lp;
        handleOpenPaperTicket(
          {
            symbol,
            exch: r.PE.exch,
            token: r.PE.token,
            tsym: r.PE.tsym,
            strike: r.strike,
            optt: 'PE',
            expiryLabel: chain.expiryLabel,
            lotSize: chain.lotSize ?? cfg.lotSize,
            ltp: lp,
          },
          side,
        );
        return;
      }
    }
  };

  const handlePlacePaperOrder = (input: PlaceOrderInput) => {
    const result = submitPaperOrder(paperAccount, input, liveTicks);
    if (result.ok) {
      setPaperAccount(result.nextState);
    }
    return { ok: result.ok, message: result.message };
  };

  const handleExitPaperPosition = (pos: PaperPosition) => {
    setPaperAccount((prev) => exitPaperPosition(prev, pos, liveTicks, 'Manual'));
    showPaperToast(`Exited ${pos.tsym}`, 3500);
  };

  const handleSquareOffAll = () => {
    setPaperAccount((prev) => squareOffAllPaperPositions(prev, liveTicks));
    showPaperToast('All paper positions squared off.', 3500);
  };

  const handleCancelPaperOrder = (orderId: string) => {
    setPaperAccount((prev) => cancelPaperOrder(prev, orderId));
  };

  const handleUpdateBracket = (posKey: string, sl?: number, target?: number) => {
    setPaperAccount((prev) => updatePositionBracket(prev, posKey, sl, target));
  };

  const handleResetPaperAccount = (startingCapital: number) => {
    setPaperAccount(createInitialPaperAccount(startingCapital));
    showPaperToast(`Paper capital reset to ₹${startingCapital.toLocaleString('en-IN')}`, 3500);
  };

  const handleEraseTradeLog = () => {
    setPaperAccount((prev) => clearPaperTradeLog(prev));
    showPaperToast('Recorded paper trade log erased (open positions kept intact).', 3500);
  };

  // --- AUTONOMOUS AI ALGO-F&O TRADER ENGINE ---
  const runAlgoEvaluationCycle = useCallback(async () => {
    if (algoInFlightRef.current) return;
    algoInFlightRef.current = true;
    setAlgoRunning(true);
    setAlgoLastError(null);

    try {
      const currentAlgo = algoStateRef.current;
      const cfg = currentAlgo.config;
      const watchlist = cfg.symbols.length > 0 ? cfg.symbols : [symbol];

      for (let symIdx = 0; symIdx < watchlist.length; symIdx++) {
        const sym = watchlist[symIdx];
        if (symIdx > 0) {
          await new Promise((resolve) => setTimeout(resolve, 1200));
        }
        setAlgoRunningSymbol(sym);
        const currentPaper = paperAccountRef.current;
        const currentTicks = liveTicksRef.current;
        const summary = computeAccountSummary(currentPaper, currentTicks);
        const now = Date.now();

        const openPosSnapshots: AlgoOpenPositionSnapshot[] = currentPaper.positions
          .filter((p) => p.netQty !== 0 && p.symbol === sym)
          .map((p) => {
            const ltp = currentTicks[p.key]?.lp ?? p.avgPrice;
            const side: 'BUY' | 'SELL' = p.netQty > 0 ? 'BUY' : 'SELL';
            const absQty = Math.abs(p.netQty);
            const unrealizedPnlRs = p.netQty * (ltp - p.avgPrice);
            const cap = p.avgPrice * absQty;
            const unrealizedPnlPct = cap > 0 ? Number(((unrealizedPnlRs / cap) * 100).toFixed(2)) : 0;
            const heldMinutes = Math.max(0, Math.round((now - p.openedAt) / 60_000));
            const openAlgoRec = algoStateRef.current.trades.find(
              (t) => t.status === 'OPEN' && t.posKey === p.key,
            );
            return {
              key: p.key,
              symbol: p.symbol,
              exch: p.exch,
              token: p.token,
              tsym: p.tsym,
              strike: p.strike,
              optt: p.optt,
              side,
              qty: absQty,
              avgPrice: p.avgPrice,
              liveLtp: ltp,
              unrealizedPnlRs: Number(unrealizedPnlRs.toFixed(2)),
              unrealizedPnlPct,
              stopLoss: p.stopLoss,
              target: p.target,
              heldMinutes,
              entryLogic: openAlgoRec?.entryLogic,
            };
          });

        const totalOpenCount = currentPaper.positions.filter((p) => p.netQty !== 0).length;

        try {
          const payload = JSON.stringify({
            symbol: sym,
            dataMode: dataModeRef.current,
            config: {
              intervalMinutes: cfg.intervalMinutes,
              lotsPerTrade: cfg.lotsPerTrade,
              maxOpenPositions: cfg.maxOpenPositions,
              minConfidencePct: cfg.minConfidencePct,
              maxSlPct: cfg.maxSlPct,
              targetPct: cfg.targetPct,
              maxHoldMinutes: cfg.maxHoldMinutes,
              allowAutoEntry: cfg.allowAutoEntry,
              allowAutoExit: cfg.allowAutoExit,
              rollExpiryUnder2Dte: cfg.rollExpiryUnder2Dte,
            },
            openPositions: openPosSnapshots,
            totalOpenPositions: totalOpenCount,
            availableMargin: summary.availableMargin,
          });

          let resp = await fetch('/api/algo/evaluate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: payload,
          });
          if (resp.status === 503) {
            await new Promise((resolve) => setTimeout(resolve, 3500));
            resp = await fetch('/api/algo/evaluate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              credentials: 'include',
              body: payload,
            });
          }

          const data = (await resp.json()) as AlgoEvaluationResponse & { error?: string };
          if (!resp.ok) {
            const errMsg = data.error || `Algo evaluation failed for ${sym}`;
            setAlgoLastError(errMsg);
            const errLog: AlgoCycleLog = {
              id: `cyc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              timestamp: Date.now(),
              symbol: sym,
              spot: 0,
              pcr: 1,
              marketDirection: 'NEUTRAL',
              confidencePct: 0,
              decision: 'WAIT',
              actionTaken: `Scan Error: ${errMsg}`,
              acted: false,
              entryLogic: errMsg,
              exitLogic: 'Will retry automatically on next scheduled cycle.',
              conditionsChecked: [],
              guardrailNotes: [],
              error: errMsg,
            };
            setAlgoState((prev) => ({
              ...prev,
              cycleLogs: appendAlgoCycleLog(prev.cycleLogs, errLog),
            }));
            continue;
          }

          let actionTaken = 'No Trade (WAIT)';
          let acted = false;
          let createdTrade: AlgoTradeRecord | null = null;
          let closedPosKey: string | null = null;
          let closedExitInfo: {
            exitAt: number;
            exitPrice: number;
            exitSpot: number;
            exitReason: 'Algo AI Exit' | 'Algo Time-Stop' | 'Stop-Loss Hit' | 'Target Hit';
            exitLogic: string;
            exitFactors: string[];
            netPnlRs: number;
            netPnlPct: number;
            holdMinutes: number;
          } | null = null;

          // 1. AUTO-ENTRY EXECUTION
          if (
            (data.decision === 'ENTER_BUY_CE' || data.decision === 'ENTER_BUY_PE') &&
            cfg.allowAutoEntry &&
            data.selectedExch &&
            data.selectedToken &&
            data.selectedTsym &&
            data.selectedStrike &&
            data.selectedOptt &&
            data.selectedLtp &&
            data.selectedLtp > 0
          ) {
            const posKey = `${data.selectedExch}|${data.selectedToken}`;
            // Always prioritize the fresh post-AI server execution quote over potentially stale local ticks
            const liveFillRef = Number(data.selectedLtp.toFixed(2));
            const freshTick: TickUpdate = {
              ...liveTicksRef.current[posKey],
              e: data.selectedExch,
              tk: data.selectedToken,
              lp: liveFillRef,
            };
            const mergedTicks: Record<string, TickUpdate> = {
              ...liveTicksRef.current,
              [posKey]: freshTick,
            };
            liveTicksRef.current = mergedTicks;
            setLiveTicks((prev) => ({ ...prev, [posKey]: freshTick }));

            const liveSl = Math.max(0.05, Number((liveFillRef * (1 - data.slPct / 100)).toFixed(2)));
            const liveTgt = Number((liveFillRef * (1 + data.targetPct / 100)).toFixed(2));

            const orderRes = submitPaperOrder(
              paperAccountRef.current,
              {
                contract: {
                  symbol: sym,
                  exch: data.selectedExch,
                  token: data.selectedToken,
                  tsym: data.selectedTsym,
                  strike: data.selectedStrike,
                  optt: data.selectedOptt,
                  expiryLabel: data.expiryLabel,
                  lotSize: data.lotSize,
                  ltp: liveFillRef,
                },
                side: 'BUY',
                product: 'MIS',
                orderType: 'MARKET',
                lots: cfg.lotsPerTrade,
                limitPrice: liveFillRef,
                stopLoss: liveSl,
                target: liveTgt,
                note: `[Algo AI ${data.confidencePct}%] ${data.entryLogic.slice(0, 120)}`,
              },
              mergedTicks,
            );

            if (orderRes.ok) {
              paperAccountRef.current = orderRes.nextState;
              setPaperAccount(orderRes.nextState);
              const filledOrder = orderRes.nextState.orders[0];
              const execPrice = filledOrder?.execPrice ?? liveFillRef;
              const qty = cfg.lotsPerTrade * data.lotSize;
              acted = true;
              actionTaken = `Entered BUY ${cfg.lotsPerTrade}L ${data.selectedStrike} ${data.selectedOptt} @ ₹${execPrice.toFixed(2)} (SL ₹${liveSl.toFixed(2)} / TGT ₹${liveTgt.toFixed(2)})`;
              createdTrade = {
                id: `atrd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                status: 'OPEN',
                symbol: sym,
                posKey,
                exch: data.selectedExch,
                token: data.selectedToken,
                tsym: data.selectedTsym,
                strike: data.selectedStrike,
                optt: data.selectedOptt,
                side: 'BUY',
                lots: cfg.lotsPerTrade,
                qty,
                entryAt: Date.now(),
                entryPrice: execPrice,
                entrySpot: data.spot,
                entryConfidencePct: data.confidencePct,
                entryDirection: data.marketDirection,
                plannedSlPrice: liveSl,
                plannedTargetPrice: liveTgt,
                entryLogic: data.entryLogic,
                entryFactors: data.entryFactors,
                plannedExitLogic: data.exitLogic,
                exitFactors: data.exitFactors,
              };
              showPaperToast(`Algo Entered: ${data.selectedTsym} @ ₹${execPrice.toFixed(2)}`, 5000);
              if (cfg.notifyOnEntry) {
                playAlgoTradeChime('entry', cfg.chimePreset, cfg.chimeVolume);
                if (cfg.browserNotifyAlgo) {
                  dispatchAlgoTradeNotification({
                    title: `Algo Entered · ${sym} ${data.selectedOptt}`,
                    body: `BUY ${cfg.lotsPerTrade}L ${data.selectedTsym} @ ₹${execPrice.toFixed(2)} (SL ₹${liveSl.toFixed(2)} / TGT ₹${liveTgt.toFixed(2)})`,
                    tag: `algo-entry-${data.selectedTsym}`,
                  });
                }
              }
            } else {
              actionTaken = `Entry blocked: ${orderRes.message}`;
            }
          }
          // 2. AUTO-EXIT EXECUTION
          else if (data.decision === 'EXIT_POSITION' && cfg.allowAutoExit && data.exitPositionKey) {
            const targetPos = paperAccountRef.current.positions.find(
              (p) => p.key === data.exitPositionKey && p.netQty !== 0,
            );
            if (targetPos) {
              // Always prefer fresh server execution quote over potentially stale local ticks
              const exitRefPrice =
                data.selectedLtp && data.selectedLtp > 0
                  ? Number(data.selectedLtp.toFixed(2))
                  : liveTicksRef.current[targetPos.key]?.lp ?? targetPos.avgPrice;
              const freshExitTick: TickUpdate = {
                ...liveTicksRef.current[targetPos.key],
                e: targetPos.exch,
                tk: targetPos.token,
                lp: exitRefPrice,
              };
              const mergedTicks: Record<string, TickUpdate> = {
                ...liveTicksRef.current,
                [targetPos.key]: freshExitTick,
              };
              liveTicksRef.current = mergedTicks;
              setLiveTicks((prev) => ({ ...prev, [targetPos.key]: freshExitTick }));
              const reason: 'Algo AI Exit' | 'Algo Time-Stop' | 'Stop-Loss Hit' | 'Target Hit' =
                data.exitTriggerType === 'Stop-Loss Hit' ||
                data.exitTriggerType === 'Target Hit' ||
                data.exitTriggerType === 'Algo Time-Stop'
                  ? data.exitTriggerType
                  : 'Algo AI Exit';
              const nextAcc = exitPaperPosition(
                paperAccountRef.current,
                targetPos,
                mergedTicks,
                reason,
              );
              paperAccountRef.current = nextAcc;
              setPaperAccount(nextAcc);
              const latestClosed = nextAcc.closedTrades[0];
              const netPnlRs = latestClosed?.netPnl ?? 0;
              const cap = targetPos.avgPrice * Math.abs(targetPos.netQty);
              const netPnlPct = cap > 0 ? Number(((netPnlRs / cap) * 100).toFixed(2)) : 0;
              const holdMinutes = Math.max(1, Math.round((Date.now() - targetPos.openedAt) / 60_000));
              acted = true;
              actionTaken = `Exited ${targetPos.tsym} @ ₹${exitRefPrice.toFixed(2)} (${reason}, Net ${netPnlRs >= 0 ? '+' : ''}₹${Math.round(netPnlRs).toLocaleString('en-IN')})`;
              closedPosKey = targetPos.key;
              closedExitInfo = {
                exitAt: Date.now(),
                exitPrice: exitRefPrice,
                exitSpot: data.spot,
                exitReason: reason,
                exitLogic: data.exitLogic,
                exitFactors: data.exitFactors,
                netPnlRs,
                netPnlPct,
                holdMinutes,
              };
              showPaperToast(`Algo Exited: ${targetPos.tsym} (${reason})`, 5000);
              if (cfg.notifyOnExit) {
                playAlgoTradeChime(
                  netPnlRs >= 0 ? 'exit_profit' : 'exit_loss',
                  cfg.chimePreset,
                  cfg.chimeVolume,
                );
                if (cfg.browserNotifyAlgo) {
                  dispatchAlgoTradeNotification({
                    title: `Algo Exited · ${reason}`,
                    body: `${targetPos.tsym} @ ₹${exitRefPrice.toFixed(2)} (${netPnlRs >= 0 ? '+' : ''}₹${Math.round(netPnlRs).toLocaleString('en-IN')})`,
                    tag: `algo-exit-${targetPos.tsym}`,
                  });
                }
              }
            }
          } else if (data.decision === 'HOLD_POSITION') {
            actionTaken = `Holding ${data.selectedTsym || sym} (thesis intact)`;
          } else {
            const blockingGuardrail = data.guardrailNotes.find(
              (n) => !/^(Auto-rolled|Rolled expiry|Using next expiry)/i.test(n),
            );
            actionTaken = blockingGuardrail
              ? `WAIT — ${blockingGuardrail}`
              : `WAIT — ${data.marketSummary}`;
          }

          const cycleEntry: AlgoCycleLog = {
            id: `cyc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            timestamp: data.evaluatedAt,
            symbol: sym,
            spot: data.spot,
            spotDayPct: data.spotDayPct,
            pcr: data.pcr,
            expiryLabel: data.expiryLabel,
            dteDays: data.dteDays,
            marketDirection: data.marketDirection,
            confidencePct: data.confidencePct,
            directionNote: data.directionNote,
            exitTriggerType: data.exitTriggerType ?? null,
            decision: data.decision,
            actionTaken,
            acted,
            tsym: data.selectedTsym ?? undefined,
            price: data.selectedLtp ?? undefined,
            entryLogic: data.entryLogic,
            exitLogic: data.exitLogic,
            conditionsChecked: data.conditionsChecked,
            guardrailNotes: data.guardrailNotes,
          };

          setAlgoState((prev) => {
            let nextTrades = [...prev.trades];
            if (createdTrade) {
              nextTrades = [createdTrade, ...nextTrades].slice(0, 150);
            }
            if (closedPosKey && closedExitInfo) {
              const idx = nextTrades.findIndex(
                (t) => t.status === 'OPEN' && t.posKey === closedPosKey,
              );
              if (idx >= 0) {
                nextTrades[idx] = {
                  ...nextTrades[idx],
                  status: 'CLOSED',
                  ...closedExitInfo,
                };
              }
            }
            return {
              ...prev,
              trades: nextTrades,
              cycleLogs: appendAlgoCycleLog(prev.cycleLogs, cycleEntry),
            };
          });
        } catch {
          setAlgoLastError(`Network error scanning ${sym}`);
        }
      }

      const finishedAt = Date.now();
      setAlgoState((prev) => ({
        ...prev,
        lastCycleAt: finishedAt,
        totalCyclesRun: prev.totalCyclesRun + 1,
        nextCycleAt: prev.config.enabled
          ? finishedAt + prev.config.intervalMinutes * 60_000
          : null,
      }));
    } finally {
      algoInFlightRef.current = false;
      setAlgoRunning(false);
      setAlgoRunningSymbol(null);
    }
  }, [symbol, showPaperToast]);

  // Background Algo scheduler: checks every 5s while enabled so variable cadence stays accurate across tabs
  useEffect(() => {
    if (!algoState.config.enabled) return;
    const timer = window.setInterval(() => {
      const cur = algoStateRef.current;
      if (!cur.config.enabled || algoInFlightRef.current) return;
      if (cur.nextCycleAt !== null && Date.now() >= cur.nextCycleAt) {
        runAlgoEvaluationCycle();
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [algoState.config.enabled, runAlgoEvaluationCycle]);

  const handleUpdateAlgoConfig = (patch: Partial<AlgoConfig>) => {
    setAlgoState((prev) => {
      const nextCfg: AlgoConfig = { ...prev.config, ...patch };
      const intervalChanged =
        patch.intervalMinutes !== undefined &&
        patch.intervalMinutes !== prev.config.intervalMinutes;
      const nextCycleAt = nextCfg.enabled
        ? intervalChanged || !prev.nextCycleAt
          ? Date.now() + nextCfg.intervalMinutes * 60_000
          : prev.nextCycleAt
        : null;
      return {
        ...prev,
        config: nextCfg,
        nextCycleAt,
      };
    });
  };

  const handleToggleAlgoEnabled = () => {
    const turningOn = !algoStateRef.current.config.enabled;
    const intervalMs = algoStateRef.current.config.intervalMinutes * 60_000;
    setAlgoState((prev) => ({
      ...prev,
      config: { ...prev.config, enabled: turningOn },
      nextCycleAt: turningOn ? Date.now() + intervalMs : null,
    }));
    if (turningOn) {
      showPaperToast(
        `AI Algo F&O started (every ${algoStateRef.current.config.intervalMinutes}m). Running initial scan...`,
        4000,
      );
      window.setTimeout(() => {
        runAlgoEvaluationCycle();
      }, 150);
    } else {
      showPaperToast('AI Algo F&O paused (open positions remain monitored for SL/Target).', 3500);
    }
  };

  const handleClearAlgoLogs = () => {
    setAlgoState((prev) => ({
      ...prev,
      trades: prev.trades.filter((t) => t.status === 'OPEN'),
      cycleLogs: [],
    }));
    showPaperToast('Algo closed trade & scan history cleared.', 3000);
  };

  // Active anomalies map (events from last 2 minutes) for highlighting Option Chain cells
  const activeAnomaliesByKey = useMemo(() => {
    const map: Record<string, OiAnomalyEvent> = {};
    const cutoff = Date.now() - 120_000;
    for (const ev of anomalies) {
      if (ev.timestamp < cutoff) continue;
      const key = `${ev.exch}|${ev.token}`;
      if (!map[key]) map[key] = ev;
    }
    return map;
  }, [anomalies]);

  // Compute live summary metrics across the option chain
  const summaryMetrics = useMemo<MarketSummaryMetrics>(() => {
    const cfg = INDEX_CONFIGS[symbol];
    const spotKey = `${cfg.spotExch}|${cfg.spotToken}`;
    const spot = liveTicks[spotKey]?.lp ?? chain?.spot ?? 0;
    const prevClose = chain?.spotPrevClose || spot;
    const spotChg = spot - prevClose;
    const spotChgPct = prevClose > 0 ? (spotChg / prevClose) * 100 : 0;

    let totalCeOi = 0;
    let totalPeOi = 0;
    let maxCe = { oi: 0, strike: null as number | null };
    let maxPe = { oi: 0, strike: null as number | null };
    let straddlePrice = 0;

    const rows = chain?.rows || [];
    const atmStrike = chain?.atm || 0;

    for (const r of rows) {
      if (r.CE) {
        const key = `${r.CE.exch}|${r.CE.token}`;
        const oi = liveTicks[key]?.oi ?? r.CE.oi;
        const lp = liveTicks[key]?.lp ?? r.CE.lp;
        totalCeOi += oi;
        if (oi > maxCe.oi) maxCe = { oi, strike: r.strike };
        if (r.strike === atmStrike) straddlePrice += lp;
      }
      if (r.PE) {
        const key = `${r.PE.exch}|${r.PE.token}`;
        const oi = liveTicks[key]?.oi ?? r.PE.oi;
        const lp = liveTicks[key]?.lp ?? r.PE.lp;
        totalPeOi += oi;
        if (oi > maxPe.oi) maxPe = { oi, strike: r.strike };
        if (r.strike === atmStrike) straddlePrice += lp;
      }
    }

    const liveOiMap: Record<string, { oi?: number }> = {};
    for (const [k, v] of Object.entries(liveTicks)) {
      if (v.oi !== undefined) liveOiMap[k] = { oi: v.oi };
    }
    const { maxPainStrike } = computeMaxPain(rows, liveOiMap);

    return {
      spot,
      spotChg,
      spotChgPct,
      spotLabel: cfg.label,
      pcr: totalCeOi > 0 ? totalPeOi / totalCeOi : 0,
      atmStrike,
      straddlePrice,
      maxCeStrike: maxCe.strike,
      maxCeOi: maxCe.oi,
      maxPeStrike: maxPe.strike,
      maxPeOi: maxPe.oi,
      maxPainStrike,
      dteDays: chain?.dteDays ?? 0,
    };
  }, [symbol, chain, liveTicks]);

  const handleChartSpot = () => {
    const cfg = INDEX_CONFIGS[symbol];
    setActiveChart({
      exch: cfg.spotExch,
      token: cfg.spotToken,
      tsym: cfg.label,
      subtitle:
        cfg.segment === 'MCX'
          ? `${cfg.spotExch} Commodity (${cfg.unitLabel || 'INR'})`
          : `${cfg.spotExch} Index Spot`,
    });
    if (activeTab !== 'chain' && activeTab !== 'paper') setActiveTab('chain');
  };

  const activeSegment: MarketSegment = INDEX_CONFIGS[symbol].segment;
  const activeSymbolList: IndexSymbol[] =
    activeSegment === 'MCX' ? MCX_PRIMARY_SYMBOLS : EQUITY_INDEX_SYMBOLS;
  const isMoreMcxActive = MCX_MORE_SYMBOLS.includes(symbol);

  const handleSegmentSwitch = (nextSegment: MarketSegment) => {
    if (nextSegment === activeSegment) return;
    setSymbol(nextSegment === 'MCX' ? 'CRUDEOIL' : 'NIFTY');
  };

  const handleInspectPositionFromRail = (pos: PaperPosition, target: ChartTarget) => {
    const ltp = liveTicks[pos.key]?.lp ?? pos.avgPrice;
    setDraftPaperContract({
      symbol: pos.symbol,
      exch: pos.exch,
      token: pos.token,
      tsym: pos.tsym,
      strike: pos.strike,
      optt: pos.optt,
      expiryLabel: chain?.expiryLabel || '',
      lotSize: pos.lotSize,
      ltp,
    });
    setDraftPaperSide(pos.netQty >= 0 ? 'BUY' : 'SELL');
    setActiveChart(target);
    setActiveTab('paper');
  };

  const handleSelectContractAndChart = (target: ChartTarget) => {
    setActiveChart(target);
    if (activeTab !== 'chain' && activeTab !== 'paper') setActiveTab('chain');
  };

  const activeChartKey = activeChart ? `${activeChart.exch}|${activeChart.token}` : '';
  const activeChartTick = activeChartKey ? liveTicks[activeChartKey] : undefined;
  const activeChartPosition =
    paperAccount.positions.find((p) => p.key === activeChartKey && p.netQty !== 0) || null;

  const primarySetup = suggestions[0] || null;
  const primaryLivePremium = primarySetup
    ? (liveTicks[`${primarySetup.exch}|${primarySetup.token}`]?.lp ?? primarySetup.premium)
    : 0;

  const loadSupportResistance = useCallback(async () => {
    const reqSeq = ++srReqSeqRef.current;
    setSrLoading(true);
    try {
      const qs = new URLSearchParams({
        symbol,
        mode: dataMode,
      });
      const resp = await fetch(`/api/support-resistance?${qs.toString()}`, {
        credentials: 'include',
      });
      if (reqSeq !== srReqSeqRef.current) return;
      if (resp.ok) {
        const data = (await resp.json()) as SupportResistanceResponse;
        setSupportResistance(data);
      }
    } catch {
      // Ignore transient network errors
    } finally {
      if (reqSeq === srReqSeqRef.current) {
        setSrLoading(false);
      }
    }
  }, [symbol, dataMode]);

  useEffect(() => {
    setSupportResistance(null);
    loadSupportResistance();
  }, [loadSupportResistance]);

  const isFocusMode = !tapeOpen && !setupStripOpen && !srPanelOpen && !chartPanelOpen;
  const handleToggleFocusMode = () => {
    if (isFocusMode) {
      setTapeOpen(true);
      setRailOpen(true);
      setSetupStripOpen(true);
      setSrPanelOpen(true);
      setChainPanelOpen(true);
      setChartPanelOpen(true);
    } else {
      setTapeOpen(false);
      setSetupStripOpen(false);
      setSrPanelOpen(false);
      setChainPanelOpen(true);
      setChartPanelOpen(false);
    }
  };

  const NAV_ITEMS = [
    { id: 'chain', label: 'Option Chain', shortLabel: 'Chain', icon: Table2 },
    { id: 'paper', label: 'Paper Trade', shortLabel: 'Paper', icon: Briefcase },
    { id: 'algo', label: 'Algo F&O', shortLabel: 'Algo', icon: Bot },
    { id: 'signals', label: 'Signals', shortLabel: 'Signals', icon: Activity },
    { id: 'analytics', label: 'Analytics', shortLabel: 'Stats', icon: BarChart3 },
  ] as const;

  return (
    <div className="min-h-screen flex flex-col bg-[#F6F7F9] text-slate-900 dark:bg-[#090D14] dark:text-slate-100 pb-16 md:pb-0">
      {/* STRICT 3-ZONE TOP BAR CONTRACT (Adaptive Mobile + Laptop) */}
      <header className="sticky top-0 z-30 bg-white/95 dark:bg-[#090D14]/95 backdrop-blur-sm border-b border-slate-200 dark:border-slate-800 px-3 sm:px-6 h-13 md:h-14 flex items-center justify-between gap-4 md:gap-8">
        {/* Zone 1: Single Display Wordmark */}
        <button
          type="button"
          onClick={() => setActiveTab('chain')}
          className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 rounded"
        >
          KitePulse
        </button>

        {/* Zone 2: 5 Clean Single-Line Navigation Links (Laptop/Desktop) */}
        <nav
          aria-label="Primary navigation"
          className="hidden md:flex items-center gap-1.5 text-sm font-medium"
        >
          {NAV_ITEMS.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={isActive ? 'page' : undefined}
                onClick={() => setActiveTab(item.id)}
                className={`px-3 py-1.5 rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'bg-slate-900 text-white border-slate-900 dark:bg-sky-600 dark:text-white dark:border-sky-500 font-semibold shadow-xs'
                    : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800/60'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 Primary Action */}
        <div className="shrink-0">
          {authStatus.connected ? (
            <button
              type="button"
              onClick={handleDisconnect}
              className="px-3.5 py-1.5 md:px-4 md:py-2 text-xs font-semibold rounded-md border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              Disconnect {authStatus.userId}
            </button>
          ) : (
            <button
              type="button"
              onClick={handleConnectFlattrade}
              disabled={connecting}
              className="px-3.5 py-1.5 md:px-4 md:py-2 text-xs font-semibold rounded-md bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white transition-colors whitespace-nowrap shrink-0"
            >
              {connecting ? 'Connecting...' : 'Connect Flattrade'}
            </button>
          )}
        </div>
      </header>

      {/* INLINE AUTH / ERROR NOTICE */}
      {(authNotice || chainError) && (
        <div
          role="alert"
          className="px-4 sm:px-6 py-2.5 bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-800/70 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-900 dark:text-amber-200"
        >
          <span>{authNotice || chainError}</span>
          <div className="flex items-center gap-4">
            {authNotice && (
              <button
                type="button"
                onClick={() => {
                  setAuthNotice(null);
                  setActiveTab('deploy');
                }}
                className="font-semibold underline hover:opacity-80 whitespace-nowrap"
              >
                Open VPS & Setup Guide
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setAuthNotice(null);
                setChainError(null);
              }}
              className="font-medium hover:underline whitespace-nowrap"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* PAPER EXECUTION EVENT TOAST */}
      {paperEventToast && (
        <div
          role="status"
          className="px-4 sm:px-6 py-2 bg-emerald-50 dark:bg-emerald-950/40 border-b border-emerald-200 dark:border-emerald-800/60 flex items-center justify-between gap-3 text-xs text-emerald-900 dark:text-emerald-200"
        >
          <span className="font-medium">Paper Engine: {paperEventToast}</span>
          <button
            type="button"
            onClick={() => setPaperEventToast(null)}
            className="text-emerald-700 dark:text-emerald-300 hover:underline whitespace-nowrap"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* ADAPTIVE WORKSPACE COMMAND BAR (Collapsible Drawer on Mobile, Inline on Laptop) */}
      {activeTab !== 'deploy' && (
        <div className="bg-white dark:bg-[#0F1520] border-b border-slate-200 dark:border-slate-800/80 px-3 sm:px-6 py-2">
          {/* Mobile Compact Quick Bar */}
          <div className="flex md:hidden items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <div className="flex items-center p-0.5 bg-slate-100 dark:bg-[#090D14] border border-slate-200 dark:border-slate-800 rounded-md shrink-0">
                {(['INDEX', 'MCX'] as const).map((seg) => (
                  <button
                    key={seg}
                    type="button"
                    onClick={() => handleSegmentSwitch(seg)}
                    className={`px-2 py-1 text-[11px] font-semibold rounded transition-colors ${
                      activeSegment === seg
                        ? seg === 'MCX'
                          ? 'bg-amber-600 text-white'
                          : 'bg-sky-600 text-white'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {seg === 'INDEX' ? 'IDX' : 'MCX'}
                  </button>
                ))}
              </div>

              <select
                value={symbol}
                onChange={(e) => setSymbol(e.target.value as IndexSymbol)}
                aria-label="Select symbol"
                className="px-2 py-1 text-xs font-semibold bg-slate-50 dark:bg-[#090D14] border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 max-w-[130px]"
              >
                {(activeSegment === 'MCX'
                  ? [...MCX_PRIMARY_SYMBOLS, ...MCX_MORE_SYMBOLS]
                  : EQUITY_INDEX_SYMBOLS
                ).map((sym) => (
                  <option key={sym} value={sym}>
                    {INDEX_CONFIGS[sym].shortLabel || sym}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleToggleFocusMode}
                title={isFocusMode ? 'Expand all panels' : 'Focus mode: collapse secondary sections'}
                className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded-md border transition-colors ${
                  isFocusMode
                    ? 'bg-slate-900 text-white border-slate-900 dark:bg-sky-600 dark:border-sky-500'
                    : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                {isFocusMode ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                <span>Focus</span>
              </button>
              <button
                type="button"
                onClick={() => setControlsOpenMobile((v) => !v)}
                aria-expanded={controlsOpenMobile}
                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>More</span>
              </button>
              <button
                type="button"
                onClick={() => setIsDark((d) => !d)}
                aria-label={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
                className="p-1.5 rounded-md border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300"
              >
                {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          {/* Full Command Bar (Always visible on md+, collapsible on mobile) */}
          <div
            className={`${
              controlsOpenMobile ? 'flex mt-2.5 pt-2.5 border-t border-slate-200/70 dark:border-slate-800/70' : 'hidden'
            } md:flex flex-wrap items-center justify-between gap-2.5`}
          >
            <div className="flex flex-wrap items-center gap-2">
              {/* Market Segment Switcher (Desktop) */}
              <div className="hidden md:flex items-center p-0.5 bg-slate-100 dark:bg-[#090D14] border border-slate-200 dark:border-slate-800 rounded-md">
                {(
                  [
                    { id: 'INDEX', label: 'Indices', tip: 'NSE & BSE Equity Index Options (NIFTY, BANKNIFTY, FINNIFTY, SENSEX)' },
                    { id: 'MCX', label: 'MCX', tip: 'Live MCX Commodity Options (Crude Oil, Natural Gas, Gold, Silver, Copper, Zinc + Mini contracts)' },
                  ] as const
                ).map((seg) => (
                  <button
                    key={seg.id}
                    type="button"
                    title={seg.tip}
                    onClick={() => handleSegmentSwitch(seg.id)}
                    className={`px-2.5 py-1 text-xs font-semibold rounded whitespace-nowrap shrink-0 transition-colors ${
                      activeSegment === seg.id
                        ? seg.id === 'MCX'
                          ? 'bg-amber-600 text-white shadow-xs'
                          : 'bg-sky-600 text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {seg.label}
                  </button>
                ))}
              </div>

              {/* Primary Symbols Segmented Control (Desktop) */}
              <div className="hidden md:flex items-center p-0.5 bg-slate-100 dark:bg-[#090D14] border border-slate-200 dark:border-slate-800 rounded-md overflow-x-auto">
                {activeSymbolList.map((idx) => {
                  const c = INDEX_CONFIGS[idx];
                  const isSelected = symbol === idx;
                  const symTooltip =
                    c.segment === 'MCX'
                      ? `${c.label} (${c.mcxGroup || 'MCX'}) · Lot Size: ${c.lotSize} ${c.unitLabel || 'units'} · Strike Step: ₹${c.step}`
                      : `${c.label} (${c.optExch}) · Lot Size: ${c.lotSize} · Strike Step: ${c.step} pts`;
                  return (
                    <button
                      key={idx}
                      type="button"
                      title={symTooltip}
                      onClick={() => setSymbol(idx)}
                      className={`px-2.5 py-1 text-xs font-semibold rounded whitespace-nowrap shrink-0 transition-colors ${
                        isSelected
                          ? activeSegment === 'MCX'
                            ? 'bg-amber-600 text-white shadow-xs'
                            : 'bg-slate-900 text-white dark:bg-sky-600 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {c.shortLabel || idx}
                    </button>
                  );
                })}
              </div>

              {/* Extra MCX Contracts Selector (Desktop) */}
              {activeSegment === 'MCX' && (
                <select
                  value={isMoreMcxActive ? symbol : ''}
                  onChange={(e) => {
                    if (e.target.value) setSymbol(e.target.value as IndexSymbol);
                  }}
                  aria-label="More MCX commodities"
                  title="Additional MCX Commodity Contracts: Gold, Silver, Copper, Zinc"
                  className={`hidden md:block px-2.5 py-1 text-xs font-semibold rounded-md border transition-colors focus:outline-none focus:ring-2 focus:ring-amber-500/50 ${
                    isMoreMcxActive
                      ? 'bg-amber-600 border-amber-600 text-white shadow-xs'
                      : 'bg-slate-50 dark:bg-[#090D14] border-slate-300 dark:border-slate-700/80 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  <option value="" disabled className="text-slate-900 bg-white">
                    + Metals / Std
                  </option>
                  {MCX_MORE_SYMBOLS.map((sym) => (
                    <option key={sym} value={sym} className="text-slate-900 bg-white">
                      {INDEX_CONFIGS[sym].label.replace(/^MCX /, '')} (Lot {INDEX_CONFIGS[sym].lotSize} {INDEX_CONFIGS[sym].unitLabel})
                    </option>
                  ))}
                </select>
              )}

              {/* Expiry Selector */}
              <select
                value={selectedRefTsym}
                onChange={(e) => setSelectedRefTsym(e.target.value)}
                aria-label="Select expiry"
                className="px-2.5 py-1 text-xs font-medium bg-slate-50 dark:bg-[#090D14] border border-slate-300 dark:border-slate-700/80 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500/50"
              >
                {expiries.map((exp) => (
                  <option key={exp.tsym} value={exp.tsym}>
                    {exp.label}
                  </option>
                ))}
              </select>

              {/* Compact Strike Depth */}
              <div
                className="flex items-center p-0.5 bg-slate-100 dark:bg-[#090D14] border border-slate-200 dark:border-slate-800 rounded-md"
                title="Number of strikes shown above and below ATM"
              >
                {STRIKE_COUNTS.map((cnt) => (
                  <button
                    key={cnt}
                    type="button"
                    onClick={() => setStrikeCount(cnt)}
                    className={`px-2 py-1 text-xs font-mono font-semibold rounded whitespace-nowrap shrink-0 transition-colors ${
                      strikeCount === cnt
                        ? 'bg-slate-900 text-white dark:bg-sky-600 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    ±{cnt}
                  </button>
                ))}
              </div>
            </div>

            {/* Right Workspace Utilities */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                value={dataMode}
                onChange={(e) => handleSelectDataMode(e.target.value as DataMode)}
                aria-label="Select market data source"
                className="px-2.5 py-1 text-xs font-medium bg-slate-50 dark:bg-[#090D14] border border-slate-300 dark:border-slate-700/80 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500/50"
              >
                <option value="groww">Live Feed (NSE/BSE + MCX)</option>
                <option value="yahoo">Yahoo + MCX Live</option>
                <option value="live">
                  {authStatus.connected ? 'Flattrade Pi (Connected)' : 'Flattrade Pi (Connect...)'}
                </option>
                <option value="sample">Demo Simulator</option>
              </select>

              {activeTab === 'chain' && (
                <button
                  type="button"
                  onClick={handleToggleFocusMode}
                  title={isFocusMode ? 'Restore all panels & strips' : 'Focus Mode: collapse tape, setup & chart to focus strictly on the Option Chain'}
                  className={`hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap ${
                    isFocusMode
                      ? 'bg-slate-900 text-white border-slate-900 dark:bg-sky-600 dark:border-sky-500'
                      : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {isFocusMode ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  <span>{isFocusMode ? 'Show All' : 'Focus Chain'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  loadOptionChain();
                  loadSignals();
                }}
                title="Refresh Option Chain & Signals"
                aria-label="Refresh Option Chain & Signals"
                className="p-1.5 rounded-md border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${chainLoading ? 'animate-spin' : ''}`} />
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('deploy')}
                title="Open VPS & Flattrade Setup Guide"
                className="hidden md:inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                <Server className="w-3.5 h-3.5" />
                <span>VPS</span>
              </button>

              <button
                type="button"
                onClick={() => setIsDark((d) => !d)}
                title={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
                aria-label={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
                className="hidden md:inline-flex p-1.5 rounded-md border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* COLLAPSIBLE MARKET TAPE */}
      {activeTab !== 'deploy' && (
        <div className="relative">
          {tapeOpen ? (
            <div className="flex items-center bg-white dark:bg-[#0F1520] border-b border-slate-200 dark:border-slate-800/80">
              <button
                type="button"
                onClick={() => setTapeOpen(false)}
                aria-expanded={true}
                title="Collapse market tape for focus"
                className="ml-2 sm:ml-4 p-1 rounded text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
              <div className="flex-1 min-w-0 [&>div]:border-b-0 [&>div]:pl-2">
                <MetricsBar
                  metrics={summaryMetrics}
                  onChartSpot={handleChartSpot}
                  loading={chainLoading && !chain}
                />
              </div>
            </div>
          ) : (
            <div className="bg-white dark:bg-[#0F1520] border-b border-slate-200 dark:border-slate-800/80 px-3 sm:px-6 py-1 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              <button
                type="button"
                onClick={() => setTapeOpen(true)}
                aria-expanded={false}
                className="inline-flex items-center gap-1.5 hover:text-slate-900 dark:hover:text-slate-100"
              >
                <ChevronRight className="w-3.5 h-3.5" />
                <span className="font-sans font-semibold text-slate-700 dark:text-slate-300">
                  {summaryMetrics.spotLabel}
                </span>
                <span>₹{summaryMetrics.spot.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</span>
                <span>· PCR {summaryMetrics.pcr.toFixed(2)}</span>
              </button>
              <span className="font-sans text-[10px]">Market Tape Collapsed</span>
            </div>
          )}
        </div>
      )}

      {/* COLLAPSIBLE HORIZONTAL MARGIN, UTILIZATION, P&L & LIVE SL/TARGET PROXIMITY RAIL */}
      {activeTab !== 'deploy' && (
        <LivePositionRail
          account={paperAccount}
          liveTicks={liveTicks}
          lastTickAt={lastTickAt}
          onOpenPaperDesk={() => setActiveTab('paper')}
          onInspectPosition={handleInspectPositionFromRail}
          onExitPosition={handleExitPaperPosition}
          collapsed={!railOpen}
          onToggleCollapse={() => setRailOpen((v) => !v)}
        />
      )}

      {/* LIVE OI ANOMALY ALERT BANNER */}
      {activeTab !== 'deploy' && latestBannerAnomaly && (
        <div className="px-4 sm:px-6 py-2 bg-amber-50/90 dark:bg-amber-950/35 border-b border-amber-200 dark:border-amber-800/60 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
            <span className="font-semibold text-amber-900 dark:text-amber-200 whitespace-nowrap">
              {latestBannerAnomaly.category}
            </span>
            <span className="text-slate-500 dark:text-slate-400" aria-hidden="true">
              ·
            </span>
            <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200 truncate">
              {latestBannerAnomaly.summary}
            </span>
            <span className="text-slate-500 dark:text-slate-400 hidden md:inline" aria-hidden="true">
              ·
            </span>
            <span
              className={`font-semibold hidden md:inline whitespace-nowrap ${
                latestBannerAnomaly.implication === 'Bullish'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-rose-700 dark:text-rose-400'
              }`}
            >
              {latestBannerAnomaly.implication} Signal
            </span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => handleOpenAiPromptForAnomaly(latestBannerAnomaly)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white font-semibold whitespace-nowrap transition-colors"
            >
              <Sparkles className="w-3 h-3" />
              <span>AI Paper Prompt</span>
            </button>
            <button
              type="button"
              onClick={() =>
                handleSelectContractAndChart({
                  exch: latestBannerAnomaly.exch,
                  token: latestBannerAnomaly.token,
                  tsym: latestBannerAnomaly.tsym,
                  subtitle: `${latestBannerAnomaly.strike} ${latestBannerAnomaly.optt} · ${latestBannerAnomaly.category}`,
                })
              }
              className="font-semibold text-sky-700 dark:text-sky-300 hover:underline whitespace-nowrap"
            >
              Chart {latestBannerAnomaly.strike} {latestBannerAnomaly.optt}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('signals')}
              className="font-medium text-slate-700 dark:text-slate-300 hover:underline whitespace-nowrap"
            >
              All Alerts ({anomalies.length})
            </button>
            <button
              type="button"
              onClick={() => setLatestBannerAnomaly(null)}
              className="text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 whitespace-nowrap"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* MAIN CONTENT VIEWPORT */}
      <main className="flex-1 p-3 sm:p-5 space-y-3.5">
        {(activeTab === 'chain' || activeTab === 'paper' || activeTab === 'signals') && (
          <RealtimeDirectionBar
            symbol={symbol}
            dataMode={dataMode}
            expiryLabel={chain?.expiryLabel || ''}
            lotSize={chain?.lotSize ?? INDEX_CONFIGS[symbol].lotSize}
            spot={summaryMetrics.spot}
            spotPrevClose={chain?.spotPrevClose || summaryMetrics.spot}
            atmStrike={chain?.atm || 0}
            pcr={summaryMetrics.pcr}
            marketBias={marketBias}
            rows={chain?.rows || []}
            liveTicks={liveTicks}
            anomalies={anomalies}
            supportResistance={supportResistance}
            onPaperTrade={handleOpenPaperTicket}
            onAskAiDirectionForScan={handleAskAiDirectionForScan}
          />
        )}

        {activeTab === 'chain' && (
          <>
            {/* COLLAPSIBLE PRIMARY CE/PE BUYING SUGGESTION STRIP */}
            {primarySetup && (
              <div className="bg-white dark:bg-[#0F1520] border border-slate-200/90 dark:border-slate-800/90 rounded-lg overflow-hidden">
                <div className="px-3.5 py-2 flex flex-wrap items-center justify-between gap-2.5 text-xs">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums min-w-0">
                    <button
                      type="button"
                      onClick={() => setSetupStripOpen((v) => !v)}
                      aria-expanded={setupStripOpen}
                      aria-label={setupStripOpen ? 'Collapse Top Setup' : 'Expand Top Setup'}
                      className="p-0.5 -ml-0.5 rounded text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                    >
                      {setupStripOpen ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <span
                      className={`font-sans font-bold ${
                        primarySetup.side === 'BUY CE'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {primarySetup.side} {primarySetup.strike} {primarySetup.optt}
                    </span>
                    <span className="text-slate-900 dark:text-slate-100">
                      <strong className="text-amber-600 dark:text-amber-400">
                        ₹{primaryLivePremium.toFixed(2)}
                      </strong>
                    </span>
                    {setupStripOpen && (
                      <>
                        <span className="font-sans text-slate-500 dark:text-slate-400 hidden sm:inline">
                          Exp {primarySetup.expiryLabel.split(' (')[0]}
                        </span>
                        <span className="text-slate-700 dark:text-slate-300 hidden md:inline">
                          Lot{' '}
                          <strong>
                            ₹{Math.round(primaryLivePremium * primarySetup.lotSize).toLocaleString('en-IN')}
                          </strong>
                        </span>
                        <span
                          className={
                            primarySetup.dayChangePct >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }
                        >
                          {primarySetup.dayChangePct >= 0 ? '+' : ''}
                          {primarySetup.dayChangePct.toFixed(1)}%
                        </span>
                      </>
                    )}
                  </div>

                  {setupStripOpen && (
                    <div className="flex items-center gap-2.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          handleOpenPaperTicket(
                            {
                              symbol: primarySetup.symbol,
                              exch: primarySetup.exch,
                              token: primarySetup.token,
                              tsym: primarySetup.tsym,
                              strike: primarySetup.strike,
                              optt: primarySetup.optt,
                              expiryLabel: primarySetup.expiryLabel,
                              lotSize: primarySetup.lotSize,
                              ltp: primaryLivePremium,
                            },
                            'BUY',
                          )
                        }
                        className="px-2.5 py-1 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white rounded whitespace-nowrap"
                      >
                        Paper Trade
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setChartPanelOpen(true);
                          handleSelectContractAndChart({
                            exch: primarySetup.exch,
                            token: primarySetup.token,
                            tsym: primarySetup.tsym,
                            subtitle: `${primarySetup.strike} ${primarySetup.optt} · IV ${primarySetup.iv.toFixed(1)}% · Δ ${primarySetup.delta.toFixed(2)}`,
                          });
                        }}
                        className="text-sky-600 dark:text-sky-400 font-medium hover:underline whitespace-nowrap"
                      >
                        Chart
                      </button>
                      <button
                        type="button"
                        aria-expanded={quickSetupLogicOpen}
                        onClick={() => setQuickSetupLogicOpen((v) => !v)}
                        className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white font-medium whitespace-nowrap"
                      >
                        <span>{quickSetupLogicOpen ? 'Hide' : 'Logic'}</span>
                        {quickSetupLogicOpen ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  )}
                </div>

                {setupStripOpen && quickSetupLogicOpen && (
                  <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#090D14]/60 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs text-slate-600 dark:text-slate-300">
                    <ul className="space-y-1 list-disc list-inside">
                      {primarySetup.logic.drivers.map((d, i) => (
                        <li key={i}>{d}</li>
                      ))}
                    </ul>
                    <div className="space-y-1.5">
                      <p>{primarySetup.logic.strikeRationale}</p>
                      <p className="text-slate-500 dark:text-slate-400">
                        {primarySetup.logic.riskNotes[0]}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* COLLAPSIBLE MULTI-TIMEFRAME VERIFIED SUPPORT & RESISTANCE */}
            <SupportResistancePanel
              symbolLabel={INDEX_CONFIGS[symbol].label}
              data={supportResistance}
              liveSpot={summaryMetrics.spot}
              loading={srLoading}
              open={srPanelOpen}
              onToggle={() => setSrPanelOpen((v) => !v)}
              onRefresh={loadSupportResistance}
              onInspectSpotChart={() => {
                handleChartSpot();
                setChartPanelOpen(true);
              }}
            />

            {/* ADAPTIVE COLLAPSIBLE SPLIT: Collapsing Chart gives Option Chain 100% full width automatically */}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
              <div
                className={
                  !chartPanelOpen
                    ? 'xl:col-span-12'
                    : chainPanelOpen
                      ? 'xl:col-span-8'
                      : 'xl:col-span-12'
                }
              >
                <OptionChainTable
                  symbol={symbol}
                  expiryLabel={chain?.expiryLabel || ''}
                  rows={chain?.rows || []}
                  atmStrike={chain?.atm || 0}
                  spot={summaryMetrics.spot}
                  liveTicks={liveTicks}
                  prevTicks={prevTicks}
                  activeAnomaliesByKey={activeAnomaliesByKey}
                  activeChart={activeChart}
                  onSelectContract={(target) => {
                    setActiveChart(target);
                    setChartPanelOpen(true);
                  }}
                  onPaperTrade={handleOpenPaperTicket}
                  loading={chainLoading && !chain}
                  collapsed={!chainPanelOpen}
                  onToggleCollapse={() => setChainPanelOpen((v) => !v)}
                />
              </div>

              <div
                className={
                  !chainPanelOpen
                    ? 'xl:col-span-12'
                    : chartPanelOpen
                      ? 'xl:col-span-4'
                      : 'xl:col-span-12'
                }
              >
                <TradingChartPanel
                  target={activeChart}
                  candles={candles}
                  interval={chartInterval}
                  onIntervalChange={setChartInterval}
                  onResetToSpot={handleChartSpot}
                  liveTick={activeChartTick}
                  isDark={isDark}
                  loading={chartLoading}
                  activePosition={activeChartPosition}
                  pendingOrders={paperAccount.orders}
                  supportResistance={supportResistance}
                  onQuickTrade={handleQuickChartTrade}
                  collapsed={!chartPanelOpen}
                  onToggleCollapse={() => setChartPanelOpen((v) => !v)}
                />
              </div>
            </div>
          </>
        )}

        {activeTab === 'paper' && (
          <PaperTradingView
            symbol={symbol}
            dataMode={dataMode}
            expiryLabel={chain?.expiryLabel || ''}
            atmStrike={chain?.atm || 0}
            spot={summaryMetrics.spot}
            pcr={summaryMetrics.pcr}
            dteDays={summaryMetrics.dteDays}
            lotSize={chain?.lotSize ?? INDEX_CONFIGS[symbol].lotSize}
            marketBias={marketBias}
            rows={chain?.rows || []}
            liveTicks={liveTicks}
            anomalies={anomalies}
            suggestions={suggestions}
            focusedSignal={focusedSignal}
            onClearFocusedSignal={() => setFocusedSignal(null)}
            account={paperAccount}
            activeChart={activeChart}
            candles={candles}
            chartInterval={chartInterval}
            onIntervalChange={setChartInterval}
            onResetToSpot={handleChartSpot}
            onSelectChart={(target) => setActiveChart(target)}
            chartLoading={chartLoading}
            isDark={isDark}
            supportResistance={supportResistance}
            srLoading={srLoading}
            onRefreshSr={loadSupportResistance}
            draftContract={draftPaperContract}
            draftSide={draftPaperSide}
            onSelectDraftContract={(c, s) => {
              setDraftPaperContract(c);
              if (s) setDraftPaperSide(s);
            }}
            onPlaceOrder={handlePlacePaperOrder}
            onExitPosition={handleExitPaperPosition}
            onSquareOffAll={handleSquareOffAll}
            onCancelOrder={handleCancelPaperOrder}
            onUpdateBracket={handleUpdateBracket}
            onResetAccount={handleResetPaperAccount}
            onEraseTradeLog={handleEraseTradeLog}
          />
        )}

        {activeTab === 'algo' && (
          <AlgoTraderView
            state={algoState}
            runningCycle={algoRunning}
            runningSymbol={algoRunningSymbol}
            lastError={algoLastError}
            liveTicks={liveTicks}
            openPaperPositions={paperAccount.positions.filter((p) => p.netQty !== 0)}
            notificationPermission={notificationPermission}
            onToggleAlgoBrowserAlerts={handleToggleAlgoBrowserAlerts}
            onUpdateConfig={handleUpdateAlgoConfig}
            onToggleEnabled={handleToggleAlgoEnabled}
            onRunCycleNow={runAlgoEvaluationCycle}
            onExitPosition={handleExitPaperPosition}
            onSelectChart={(target) => {
              setActiveChart(target);
              setActiveTab('paper');
            }}
            onClearLogs={handleClearAlgoLogs}
          />
        )}

        {activeTab === 'signals' && (
          <SignalsAlertsView
            symbolLabel={INDEX_CONFIGS[symbol].label}
            spot={summaryMetrics.spot}
            pcr={summaryMetrics.pcr}
            marketBias={marketBias}
            suggestions={suggestions}
            anomalies={anomalies}
            liveTicks={liveTicks}
            sensitivity={sensitivity}
            onSensitivityChange={handleSensitivityChange}
            onClearAnomalies={handleClearAnomalies}
            onRefreshSignals={loadSignals}
            onSelectContract={handleSelectContractAndChart}
            onPaperTrade={handleOpenPaperTicket}
            onAiPaperPrompt={handleOpenAiPromptForAnomaly}
            browserAlertsEnabled={browserAlertsEnabled}
            notificationPermission={notificationPermission}
            onToggleBrowserAlerts={handleToggleBrowserAlerts}
            soundEnabled={soundEnabled}
            onToggleSound={() => setSoundEnabled((s) => !s)}
            loading={signalsLoading}
          />
        )}

        {activeTab === 'analytics' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-3">
              <div className="flex items-center p-0.5 bg-white dark:bg-[#0F1520] border border-slate-200 dark:border-slate-800 rounded-md">
                <button
                  type="button"
                  onClick={() => setAnalyticsSubTab('oi')}
                  className={`px-3.5 py-1.5 text-xs font-semibold rounded transition-colors whitespace-nowrap ${
                    analyticsSubTab === 'oi'
                      ? 'bg-slate-900 dark:bg-sky-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  OI & Max Pain
                </button>
                <button
                  type="button"
                  onClick={() => setAnalyticsSubTab('greeks')}
                  className={`px-3.5 py-1.5 text-xs font-semibold rounded transition-colors whitespace-nowrap ${
                    analyticsSubTab === 'greeks'
                      ? 'bg-slate-900 dark:bg-sky-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  IV Smile & Greeks Lab
                </button>
              </div>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {INDEX_CONFIGS[symbol].label} · {chain?.expiryLabel || 'Active Expiry'}
              </span>
            </div>

            {analyticsSubTab === 'oi' ? (
              <OiAnalyticsView
                rows={chain?.rows || []}
                atmStrike={chain?.atm || 0}
                liveTicks={liveTicks}
                symbolLabel={INDEX_CONFIGS[symbol].label}
              />
            ) : (
              <GreeksLabView
                rows={chain?.rows || []}
                spot={summaryMetrics.spot}
                atmStrike={chain?.atm || 0}
                dteDays={chain?.dteDays || 5}
                symbolLabel={INDEX_CONFIGS[symbol].label}
              />
            )}
          </div>
        )}

        {activeTab === 'deploy' && (
          <VpsDeployView
            currentCallbackUrl={authStatus.callbackUrl}
            isConfigured={authStatus.configured}
            isConnected={authStatus.connected}
          />
        )}
      </main>

      {/* ADAPTIVE MOBILE BOTTOM NAVIGATION DOCK (< 768px, Thumb-Friendly) */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 dark:bg-[#090D14]/95 backdrop-blur border-t border-slate-200 dark:border-slate-800 px-1 py-1 grid grid-cols-5"
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-current={isActive ? 'page' : undefined}
              onClick={() => setActiveTab(item.id)}
              className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-md text-[10px] font-semibold transition-colors ${
                isActive
                  ? 'text-sky-600 dark:text-sky-400 bg-sky-50/80 dark:bg-sky-950/40'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="whitespace-nowrap">{item.shortLabel}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
