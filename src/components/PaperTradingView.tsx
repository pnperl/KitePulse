import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Download,
  Loader2,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { formatPrice } from '../lib/formatters.ts';
import {
  computeAccountSummary,
  estimateOrderCharges,
  estimateOrderMargin,
  type PlaceOrderInput,
} from '../lib/paperTrading.ts';
import {
  INDEX_CONFIGS,
  type AiCandidateContract,
  type AiOrderPromptResponse,
  type BuySetupSuggestion,
  type CandlePoint,
  type ChartInterval,
  type ChartTarget,
  type DataMode,
  type IndexSymbol,
  type OiAnomalyEvent,
  type OptionChainRow,
  type SupportResistanceResponse,
  type TickUpdate,
} from '../types/market.ts';
import type {
  PaperAccountState,
  PaperContract,
  PaperOrderType,
  PaperPosition,
  PaperProduct,
  PaperSide,
} from '../types/paper.ts';
import { SupportResistancePanel } from './SupportResistancePanel.tsx';
import { TradingChartPanel } from './TradingChartPanel.tsx';

export interface SignalPromptSeed {
  id: string;
  symbol: IndexSymbol;
  exch: string;
  token: string;
  tsym: string;
  strike: number;
  optt: 'CE' | 'PE';
  ltp: number;
  category: string;
  summary: string;
  implication: 'Bullish' | 'Bearish' | 'Neutral';
  oi?: number;
  oiChg?: number;
  iv?: number;
  delta?: number;
  theta?: number;
  autoRun?: boolean;
}

type PortfolioTab = 'positions' | 'orders' | 'journal' | 'analytics';

interface PaperTradingViewProps {
  symbol: IndexSymbol;
  dataMode?: DataMode;
  expiryLabel: string;
  spot: number;
  pcr: number;
  dteDays: number;
  lotSize: number;
  marketBias: 'Bullish' | 'Bearish' | 'Neutral-Range';
  atmStrike: number;
  rows: OptionChainRow[];
  liveTicks: Record<string, TickUpdate>;
  anomalies: OiAnomalyEvent[];
  suggestions: BuySetupSuggestion[];
  focusedSignal: SignalPromptSeed | null;
  onClearFocusedSignal: () => void;
  account: PaperAccountState;
  activeChart: ChartTarget | null;
  candles: CandlePoint[];
  chartInterval: ChartInterval;
  onIntervalChange: (tf: ChartInterval) => void;
  onResetToSpot: () => void;
  onSelectChart: (target: ChartTarget) => void;
  chartLoading: boolean;
  isDark: boolean;
  supportResistance?: SupportResistanceResponse | null;
  srLoading?: boolean;
  onRefreshSr?: () => void;
  draftContract: PaperContract | null;
  draftSide: PaperSide;
  onSelectDraftContract: (contract: PaperContract, side?: PaperSide) => void;
  onPlaceOrder: (input: PlaceOrderInput) => { ok: boolean; message: string };
  onExitPosition: (pos: PaperPosition) => void;
  onSquareOffAll: () => void;
  onCancelOrder: (orderId: string) => void;
  onUpdateBracket: (posKey: string, sl?: number, target?: number) => void;
  onResetAccount: (startingCapital: number) => void;
  onEraseTradeLog: () => void;
}

const LOT_PRESETS = [1, 2, 5, 10];
const CAPITAL_PRESETS = [100000, 500000, 1000000, 2500000];

export function PaperTradingView({
  symbol,
  dataMode = 'groww',
  expiryLabel,
  spot,
  pcr,
  dteDays,
  lotSize,
  marketBias,
  atmStrike,
  rows,
  liveTicks,
  anomalies,
  suggestions,
  focusedSignal,
  onClearFocusedSignal,
  account,
  activeChart,
  candles,
  chartInterval,
  onIntervalChange,
  onResetToSpot,
  onSelectChart,
  chartLoading,
  isDark,
  supportResistance = null,
  srLoading = false,
  onRefreshSr,
  draftContract,
  draftSide,
  onSelectDraftContract,
  onPlaceOrder,
  onExitPosition,
  onSquareOffAll,
  onCancelOrder,
  onUpdateBracket,
  onResetAccount,
  onEraseTradeLog,
}: PaperTradingViewProps) {
  const cfg = INDEX_CONFIGS[symbol];
  const effectiveLotSize = lotSize || cfg.lotSize;
  const [side, setSide] = useState<PaperSide>(draftSide);
  const [product, setProduct] = useState<PaperProduct>('MIS');
  const [orderType, setOrderType] = useState<PaperOrderType>('MARKET');
  const [lots, setLots] = useState<number>(1);
  const [limitPrice, setLimitPrice] = useState<string>('');
  const [triggerPrice, setTriggerPrice] = useState<string>('');
  const [useBracket, setUseBracket] = useState<boolean>(false);
  const [slPrice, setSlPrice] = useState<string>('');
  const [targetPrice, setTargetPrice] = useState<string>('');
  const [orderFeedback, setOrderFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const [portfolioTab, setPortfolioTab] = useState<PortfolioTab>('positions');
  const [logSubView, setLogSubView] = useState<'events' | 'closed'>('events');
  const [confirmEraseLog, setConfirmEraseLog] = useState<boolean>(false);
  const [showResetMenu, setShowResetMenu] = useState<boolean>(false);
  const [confirmSquareOff, setConfirmSquareOff] = useState<boolean>(false);
  const [editingBracketKey, setEditingBracketKey] = useState<string | null>(null);
  const [editSl, setEditSl] = useState<string>('');
  const [editTarget, setEditTarget] = useState<string>('');

  // AI Signal Order Prompt state (supports Dynamic AI Pick + Manual Strike Override)
  const [selectedSignalId, setSelectedSignalId] = useState<string>('');
  const [aiLots, setAiLots] = useState<number>(1);
  const [manualStrike, setManualStrike] = useState<number | null>(null);
  const [manualOptt, setManualOptt] = useState<'CE' | 'PE' | null>(null);
  const [aiPrompt, setAiPrompt] = useState<AiOrderPromptResponse | null>(null);
  const [aiLoading, setAiLoading] = useState<boolean>(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiRationaleOpen, setAiRationaleOpen] = useState<boolean>(false);
  const [aiSectionOpen, setAiSectionOpen] = useState<boolean>(true);
  const [srSectionOpen, setSrSectionOpen] = useState<boolean>(false);
  const [chartSectionOpen, setChartSectionOpen] = useState<boolean>(true);
  const [ticketSectionOpen, setTicketSectionOpen] = useState<boolean>(true);
  const [dockSectionOpen, setDockSectionOpen] = useState<boolean>(true);
  const lastAutoRunIdRef = useRef<string>('');
  const aiReqSeqRef = useRef<number>(0);

  // Flatten available option contracts from the active chain for quick switching
  const chainContracts = useMemo<PaperContract[]>(() => {
    const out: PaperContract[] = [];
    const seen = new Set<string>();
    for (const r of rows) {
      if (r.CE) {
        const key = `${r.CE.exch}|${r.CE.token}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({
            symbol,
            exch: r.CE.exch,
            token: r.CE.token,
            tsym: r.CE.tsym,
            strike: r.strike,
            optt: 'CE',
            expiryLabel,
            lotSize: effectiveLotSize,
            ltp: liveTicks[key]?.lp ?? r.CE.lp,
          });
        }
      }
      if (r.PE) {
        const key = `${r.PE.exch}|${r.PE.token}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({
            symbol,
            exch: r.PE.exch,
            token: r.PE.token,
            tsym: r.PE.tsym,
            strike: r.strike,
            optt: 'PE',
            expiryLabel,
            lotSize: effectiveLotSize,
            ltp: liveTicks[key]?.lp ?? r.PE.lp,
          });
        }
      }
    }
    return out;
  }, [rows, symbol, expiryLabel, effectiveLotSize, liveTicks]);

  // Nearest 3 strikes around ATM for 1-click quick scalping strip
  const quickStrikes = useMemo(() => {
    const atmIdx = rows.findIndex((r) => r.strike === atmStrike);
    if (atmIdx < 0) return rows.slice(0, 5);
    const start = Math.max(0, atmIdx - 2);
    return rows.slice(start, start + 5);
  }, [rows, atmStrike]);

  // Resolve active contract (draft or fallback to ATM CE)
  const activeContract = useMemo<PaperContract | null>(() => {
    if (draftContract) {
      const key = `${draftContract.exch}|${draftContract.token}`;
      return {
        ...draftContract,
        ltp: liveTicks[key]?.lp ?? draftContract.ltp,
      };
    }
    return (
      chainContracts.find((c) => c.strike === atmStrike && c.optt === 'CE') ||
      chainContracts[0] ||
      null
    );
  }, [draftContract, chainContracts, atmStrike, liveTicks]);

  // Sync draftSide & default limit price when contract changes
  useEffect(() => {
    setSide(draftSide);
  }, [draftSide]);

  useEffect(() => {
    if (activeContract && activeContract.ltp > 0) {
      setLimitPrice(activeContract.ltp.toFixed(2));
      setTriggerPrice(activeContract.ltp.toFixed(2));
    }
  }, [activeContract?.token, activeContract?.exch]);

  const summary = useMemo(
    () => computeAccountSummary(account, liveTicks),
    [account, liveTicks],
  );

  const liveLtp = activeContract?.ltp ?? 0;
  const parsedLimit = Number(limitPrice) || liveLtp;
  const parsedTrigger = Number(triggerPrice) || undefined;
  const parsedSl = useBracket && Number(slPrice) > 0 ? Number(slPrice) : undefined;
  const parsedTarget = useBracket && Number(targetPrice) > 0 ? Number(targetPrice) : undefined;
  const totalQty = lots * (activeContract?.lotSize || cfg.lotSize);
  const estMargin = activeContract
    ? estimateOrderMargin(
        side,
        orderType === 'MARKET' ? liveLtp : parsedLimit,
        lots,
        activeContract.lotSize,
      )
    : 0;
  const estCharges = activeContract
    ? estimateOrderCharges(
        side,
        orderType === 'MARKET' ? liveLtp : parsedLimit,
        totalQty,
        cfg.segment === 'MCX',
      )
    : 0;

  const activeChartKey = activeChart ? `${activeChart.exch}|${activeChart.token}` : '';
  const activeChartPosition =
    account.positions.find((p) => p.key === activeChartKey && p.netQty !== 0) || null;
  const activeChartTick = activeChartKey ? liveTicks[activeChartKey] : undefined;

  const applySlPreset = (pct: number) => {
    if (!liveLtp) return;
    const val = side === 'BUY' ? liveLtp * (1 - pct / 100) : liveLtp * (1 + pct / 100);
    setUseBracket(true);
    setSlPrice(Math.max(0.05, val).toFixed(2));
  };

  const applyTargetPreset = (pct: number) => {
    if (!liveLtp) return;
    const val = side === 'BUY' ? liveLtp * (1 + pct / 100) : liveLtp * (1 - pct / 100);
    setUseBracket(true);
    setTargetPrice(Math.max(0.05, val).toFixed(2));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeContract) return;
    const res = onPlaceOrder({
      contract: activeContract,
      side,
      product,
      orderType,
      lots,
      limitPrice: orderType === 'MARKET' ? liveLtp : parsedLimit,
      triggerPrice: orderType === 'SL-LMT' ? parsedTrigger : undefined,
      stopLoss: parsedSl,
      target: parsedTarget,
    });
    setOrderFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setTimeout(() => setOrderFeedback(null), 4500);
    }
  };

  // Build candidate live signals for AI Order Placement Prompt
  const availableSignals = useMemo<SignalPromptSeed[]>(() => {
    const list: SignalPromptSeed[] = [];
    const seen = new Set<string>();

    const pushUnique = (item: SignalPromptSeed) => {
      if (seen.has(item.id)) return;
      seen.add(item.id);
      list.push(item);
    };

    if (focusedSignal && focusedSignal.symbol === symbol) {
      pushUnique(focusedSignal);
    }

    for (const ev of anomalies) {
      if (ev.symbol !== symbol) continue;
      const row = rows.find((r) => r.strike === ev.strike);
      const leg = ev.optt === 'CE' ? row?.CE : row?.PE;
      const key = `${ev.exch}|${ev.token}`;
      const lp = liveTicks[key]?.lp ?? leg?.lp ?? ev.ltp;
      if (lp <= 0) continue;
      pushUnique({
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
      });
      if (list.length >= 6) break;
    }

    for (const setup of suggestions) {
      if (setup.symbol !== symbol) continue;
      const key = `${setup.exch}|${setup.token}`;
      const lp = liveTicks[key]?.lp ?? setup.premium;
      if (lp <= 0) continue;
      pushUnique({
        id: `setup-${setup.id}`,
        symbol: setup.symbol,
        exch: setup.exch,
        token: setup.token,
        tsym: setup.tsym,
        strike: setup.strike,
        optt: setup.optt,
        ltp: lp,
        category: `${setup.rank} ${setup.side}`,
        summary: `${setup.strike} ${setup.optt} (${setup.buildup}, Day ${setup.dayChangePct >= 0 ? '+' : ''}${setup.dayChangePct.toFixed(1)}%, IV ${setup.iv.toFixed(1)}%)`,
        implication: setup.optt === 'CE' ? 'Bullish' : 'Bearish',
        oi: setup.oi,
        oiChg: setup.oiChg,
        iv: setup.iv,
        delta: setup.delta,
        theta: setup.theta,
      });
    }

    if (list.length === 0 && activeContract && activeContract.strike && activeContract.optt && activeContract.ltp > 0) {
      const row = rows.find((r) => r.strike === activeContract.strike);
      const leg = activeContract.optt === 'CE' ? row?.CE : row?.PE;
      pushUnique({
        id: `active-${activeContract.token}`,
        symbol: activeContract.symbol,
        exch: activeContract.exch,
        token: activeContract.token,
        tsym: activeContract.tsym,
        strike: activeContract.strike,
        optt: activeContract.optt,
        ltp: activeContract.ltp,
        category: 'Selected Contract',
        summary: `${activeContract.strike} ${activeContract.optt} @ ₹${activeContract.ltp.toFixed(2)}`,
        implication: marketBias === 'Bullish' ? 'Bullish' : marketBias === 'Bearish' ? 'Bearish' : 'Neutral',
        oi: leg?.oi,
        oiChg: leg?.oiChg,
        iv: leg?.iv,
        delta: leg?.delta,
        theta: leg?.theta,
      });
    }

    if (list.length === 0 && rows.length > 0) {
      const atmRow =
        rows.find((r) => r.strike === atmStrike) ||
        rows[Math.floor(rows.length / 2)];
      const preferOptt: 'CE' | 'PE' = marketBias === 'Bearish' ? 'PE' : 'CE';
      const leg = (preferOptt === 'PE' ? atmRow?.PE || atmRow?.CE : atmRow?.CE || atmRow?.PE) ?? null;
      if (atmRow && leg) {
        const chosenOptt: 'CE' | 'PE' = leg === atmRow.PE ? 'PE' : 'CE';
        const lp = liveTicks[`${leg.exch}|${leg.token}`]?.lp ?? leg.lp;
        if (lp > 0) {
          pushUnique({
            id: `atm-${leg.token}`,
            symbol,
            exch: leg.exch,
            token: leg.token,
            tsym: leg.tsym,
            strike: atmRow.strike,
            optt: chosenOptt,
            ltp: lp,
            category: 'ATM Chain Direction',
            summary: `${atmRow.strike} ${chosenOptt} @ ₹${lp.toFixed(2)} (PCR ${pcr.toFixed(2)})`,
            implication: marketBias === 'Bullish' ? 'Bullish' : marketBias === 'Bearish' ? 'Bearish' : 'Neutral',
            oi: liveTicks[`${leg.exch}|${leg.token}`]?.oi ?? leg.oi,
            oiChg: leg.oiChg,
            iv: leg.iv,
            delta: leg.delta,
            theta: leg.theta,
          });
        }
      }
    }

    return list;
  }, [focusedSignal, anomalies, suggestions, symbol, rows, liveTicks, activeContract, marketBias, atmStrike, pcr]);

  const activeSignal = useMemo<SignalPromptSeed | null>(() => {
    if (!availableSignals.length) return null;
    if (selectedSignalId) {
      const found = availableSignals.find((s) => s.id === selectedSignalId);
      if (found) return found;
    }
    return availableSignals[0];
  }, [availableSignals, selectedSignalId]);

  // Live chain candidate contracts (±5 strikes around ATM, both CE & PE) for dynamic AI strike picking
  const aiCandidates = useMemo<AiCandidateContract[]>(() => {
    if (!rows.length) return [];
    const atmIdx = rows.findIndex((r) => r.strike === atmStrike);
    const center = atmIdx >= 0 ? atmIdx : Math.floor(rows.length / 2);
    const slice = rows.slice(Math.max(0, center - 4), Math.min(rows.length, center + 5));
    const list: AiCandidateContract[] = [];
    for (const r of slice) {
      if (r.CE) {
        const key = `${r.CE.exch}|${r.CE.token}`;
        const ltp = liveTicks[key]?.lp ?? r.CE.lp;
        if (ltp > 0) {
          list.push({
            exch: r.CE.exch,
            token: r.CE.token,
            tsym: r.CE.tsym,
            strike: r.strike,
            optt: 'CE',
            ltp,
            oi: liveTicks[key]?.oi ?? r.CE.oi,
            oiChg: r.CE.oiChg,
            iv: r.CE.iv,
            delta: r.CE.delta,
            theta: r.CE.theta,
          });
        }
      }
      if (r.PE) {
        const key = `${r.PE.exch}|${r.PE.token}`;
        const ltp = liveTicks[key]?.lp ?? r.PE.lp;
        if (ltp > 0) {
          list.push({
            exch: r.PE.exch,
            token: r.PE.token,
            tsym: r.PE.tsym,
            strike: r.strike,
            optt: 'PE',
            ltp,
            oi: liveTicks[key]?.oi ?? r.PE.oi,
            oiChg: r.PE.oiChg,
            iv: r.PE.iv,
            delta: r.PE.delta,
            theta: r.PE.theta,
          });
        }
      }
    }
    return list;
  }, [rows, atmStrike, liveTicks]);

  const runAiPromptAnalysis = useCallback(
    async (
      sig: SignalPromptSeed,
      lotsCount: number,
      override: { strike: number; optt: 'CE' | 'PE' } | null = null,
    ) => {
      let targetExch = sig.exch;
      let targetToken = sig.token;
      let targetTsym = sig.tsym;
      let targetStrike = sig.strike;
      let targetOptt: 'CE' | 'PE' = sig.optt;
      let targetLtp = liveTicks[`${sig.exch}|${sig.token}`]?.lp ?? sig.ltp;
      let targetOi = sig.oi;
      let targetOiChg = sig.oiChg;
      let targetIv = sig.iv;
      let targetDelta = sig.delta;
      let targetTheta = sig.theta;
      let isManual = false;

      if (override) {
        const row = rows.find((r) => r.strike === override.strike);
        const leg = override.optt === 'CE' ? row?.CE : row?.PE;
        if (!leg) {
          setAiError(`No live ${override.strike} ${override.optt} contract found in current chain.`);
          return;
        }
        const legKey = `${leg.exch}|${leg.token}`;
        const legLtp = liveTicks[legKey]?.lp ?? leg.lp;
        if (legLtp <= 0) {
          setAiError(`No live premium available for ${override.strike} ${override.optt}.`);
          return;
        }
        targetExch = leg.exch;
        targetToken = leg.token;
        targetTsym = leg.tsym;
        targetStrike = override.strike;
        targetOptt = override.optt;
        targetLtp = legLtp;
        targetOi = liveTicks[legKey]?.oi ?? leg.oi;
        targetOiChg = leg.oiChg;
        targetIv = leg.iv;
        targetDelta = leg.delta;
        targetTheta = leg.theta;
        isManual = true;
      }

      if (targetLtp <= 0) {
        setAiSectionOpen(true);
        setAiError('Waiting for live option premium before requesting AI direction.');
        return;
      }

      const reqSeq = ++aiReqSeqRef.current;
      setAiSectionOpen(true);
      setAiLoading(true);
      setAiError(null);
      try {
        const resp = await fetch('/api/paper/ai-prompt', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            symbol: sig.symbol,
            dataMode,
            exch: targetExch,
            token: targetToken,
            tsym: targetTsym,
            strike: targetStrike,
            optt: targetOptt,
            ltp: targetLtp,
            spot,
            pcr,
            lotSize: effectiveLotSize,
            lots: lotsCount,
            dteDays,
            iv: targetIv,
            delta: targetDelta,
            theta: targetTheta,
            oi: targetOi,
            oiChg: targetOiChg,
            signalCategory: sig.category,
            signalSummary: sig.summary,
            signalImplication: sig.implication,
            marketBias,
            candidates: isManual ? undefined : aiCandidates,
            manualOverride: isManual,
          }),
        });
        if (reqSeq !== aiReqSeqRef.current) return;
        const data = (await resp.json()) as AiOrderPromptResponse & { error?: string };
        if (!resp.ok) {
          setAiError(data.error || 'Failed to generate AI order prompt.');
          setAiPrompt(null);
        } else {
          setAiPrompt(data);
        }
      } catch {
        if (reqSeq !== aiReqSeqRef.current) return;
        setAiError('Network error requesting AI order analysis.');
        setAiPrompt(null);
      } finally {
        if (reqSeq === aiReqSeqRef.current) {
          setAiLoading(false);
        }
      }
    },
    [liveTicks, rows, spot, pcr, effectiveLotSize, dteDays, marketBias, aiCandidates, dataMode],
  );

  const runAiPromptAnalysisRef = useRef(runAiPromptAnalysis);
  useEffect(() => {
    runAiPromptAnalysisRef.current = runAiPromptAnalysis;
  }, [runAiPromptAnalysis]);

  const aiLotsRef = useRef(aiLots);
  useEffect(() => {
    aiLotsRef.current = aiLots;
  }, [aiLots]);

  // Reset AI prompt & manual override when switching index/commodity
  useEffect(() => {
    aiReqSeqRef.current += 1;
    setAiPrompt(null);
    setAiError(null);
    setAiLoading(false);
    setSelectedSignalId('');
    setManualStrike(null);
    setManualOptt(null);
  }, [symbol]);

  // Auto-run Gemini analysis ONLY when a new focusedSignal arrives (never on tick updates)
  useEffect(() => {
    if (focusedSignal && focusedSignal.symbol === symbol) {
      setSelectedSignalId(focusedSignal.id);
      if (lastAutoRunIdRef.current !== focusedSignal.id) {
        lastAutoRunIdRef.current = focusedSignal.id;
        setManualStrike(null);
        setManualOptt(null);
        if (focusedSignal.autoRun) {
          runAiPromptAnalysisRef.current(focusedSignal, aiLotsRef.current, null);
        }
      }
    }
  }, [focusedSignal, symbol]);

  const activeOverride =
    manualStrike !== null && manualOptt !== null
      ? { strike: manualStrike, optt: manualOptt }
      : null;

  const displayedAiStrike = manualStrike ?? aiPrompt?.strike ?? activeSignal?.strike ?? atmStrike;
  const displayedAiOptt: 'CE' | 'PE' = manualOptt ?? aiPrompt?.optt ?? activeSignal?.optt ?? 'CE';

  const handleManualStrikeChange = (nextStrike: number, nextOptt: 'CE' | 'PE') => {
    setManualStrike(nextStrike);
    setManualOptt(nextOptt);
    if (activeSignal) {
      runAiPromptAnalysis(activeSignal, aiLots, { strike: nextStrike, optt: nextOptt });
    }
  };

  const handleResetToAutoAiStrike = () => {
    setManualStrike(null);
    setManualOptt(null);
    if (activeSignal) {
      runAiPromptAnalysis(activeSignal, aiLots, null);
    }
  };

  const computeLiveBracket = (prompt: AiOrderPromptResponse, livePx: number) => {
    const px = livePx > 0 ? livePx : prompt.entryPrice;
    const sl =
      prompt.side === 'BUY'
        ? Math.max(0.05, Number((px * (1 - prompt.slPct / 100)).toFixed(2)))
        : Number((px * (1 + prompt.slPct / 100)).toFixed(2));
    const tgt =
      prompt.side === 'BUY'
        ? Number((px * (1 + prompt.targetPct / 100)).toFixed(2))
        : Math.max(0.05, Number((px * (1 - prompt.targetPct / 100)).toFixed(2)));
    return { sl, tgt };
  };

  const handleLoadAiIntoTicket = () => {
    if (!aiPrompt || !activeSignal) return;
    const key = `${aiPrompt.exch}|${aiPrompt.token}`;
    const liveChosenLtp = liveTicks[key]?.lp ?? aiPrompt.entryPrice;
    const { sl, tgt } = computeLiveBracket(aiPrompt, liveChosenLtp);
    const contract: PaperContract = {
      symbol: activeSignal.symbol,
      exch: aiPrompt.exch,
      token: aiPrompt.token,
      tsym: aiPrompt.tsym,
      strike: aiPrompt.strike,
      optt: aiPrompt.optt,
      expiryLabel,
      lotSize: aiPrompt.lotSize,
      ltp: liveChosenLtp,
    };
    onSelectDraftContract(contract, aiPrompt.side);
    setSide(aiPrompt.side);
    setOrderType('MARKET');
    setLots(aiPrompt.lots);
    setUseBracket(true);
    setSlPrice(sl.toFixed(2));
    setTargetPrice(tgt.toFixed(2));
    onSelectChart({
      exch: contract.exch,
      token: contract.token,
      tsym: contract.tsym,
      subtitle: `${contract.strike} ${contract.optt} · ${activeSignal.category}`,
    });
    setOrderFeedback({
      ok: true,
      text: `Loaded ${aiPrompt.selectionMode === 'MANUAL_OVERRIDE' ? 'manual' : 'AI'} ${aiPrompt.side} ${aiPrompt.strike} ${aiPrompt.optt} (${aiPrompt.slPct}% SL ₹${sl.toFixed(2)} / ${aiPrompt.targetPct}% Tgt ₹${tgt.toFixed(2)}) into ticket.`,
    });
    setTimeout(() => setOrderFeedback(null), 4000);
  };

  const handleExecuteAiPromptOrder = () => {
    if (!aiPrompt || !activeSignal) return;
    const key = `${aiPrompt.exch}|${aiPrompt.token}`;
    const liveChosenLtp = liveTicks[key]?.lp ?? aiPrompt.entryPrice;
    const { sl, tgt } = computeLiveBracket(aiPrompt, liveChosenLtp);
    const contract: PaperContract = {
      symbol: activeSignal.symbol,
      exch: aiPrompt.exch,
      token: aiPrompt.token,
      tsym: aiPrompt.tsym,
      strike: aiPrompt.strike,
      optt: aiPrompt.optt,
      expiryLabel,
      lotSize: aiPrompt.lotSize,
      ltp: liveChosenLtp,
    };
    onSelectDraftContract(contract, aiPrompt.side);
    onSelectChart({
      exch: contract.exch,
      token: contract.token,
      tsym: contract.tsym,
      subtitle: `${contract.strike} ${contract.optt} · ${activeSignal.category}`,
    });
    const res = onPlaceOrder({
      contract,
      side: aiPrompt.side,
      product: 'MIS',
      orderType: 'MARKET',
      lots: aiPrompt.lots,
      limitPrice: liveChosenLtp,
      stopLoss: sl,
      target: tgt,
      note:
        aiPrompt.selectionMode === 'MANUAL_OVERRIDE'
          ? `Manual ${aiPrompt.strike} ${aiPrompt.optt} · ${activeSignal.category}`
          : `AI Pick · ${activeSignal.category}${aiPrompt.maxHoldMinutes ? ` · ${aiPrompt.maxHoldMinutes}m stop` : ''}`,
    });
    setOrderFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setTimeout(() => setOrderFeedback(null), 4500);
    }
  };

  const handlePickContract = (c: PaperContract, desiredSide?: PaperSide) => {
    onSelectDraftContract(c, desiredSide);
    onSelectChart({
      exch: c.exch,
      token: c.token,
      tsym: c.tsym,
      subtitle: `${c.strike ?? ''} ${c.optt ?? ''} · Lot ${c.lotSize}`.trim(),
    });
  };

  const handleExportLogCsv = () => {
    if (logSubView === 'events') {
      if (!account.tradeLog.length) return;
      const header = 'Timestamp,Event,Symbol,Contract,Side,Qty,Price,Charges,NetPnL,Note';
      const body = account.tradeLog.map((e) =>
        [
          new Date(e.timestamp).toISOString(),
          e.eventType,
          e.symbol,
          e.tsym,
          e.side ?? '',
          e.qty,
          e.price,
          e.charges,
          e.netPnl ?? '',
          `"${(e.note || '').replace(/"/g, '""')}"`,
        ].join(','),
      );
      const blob = new Blob([[header, ...body].join('\n')], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `kitepulse_trade_log_${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      return;
    }

    if (!account.closedTrades.length) return;
    const header = 'ClosedAt,Symbol,Contract,OpeningSide,Qty,Entry,Exit,GrossPnL,Charges,NetPnL,Reason';
    const body = account.closedTrades.map((t) =>
      [
        new Date(t.closedAt).toISOString(),
        t.symbol,
        t.tsym,
        t.side,
        t.qty,
        t.entryPrice,
        t.exitPrice,
        t.grossPnl,
        t.charges,
        t.netPnl,
        t.exitReason,
      ].join(','),
    );
    const blob = new Blob([[header, ...body].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kitepulse_closed_trades_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Equity curve SVG geometry
  const eqPoints = useMemo(() => {
    const pts = [
      ...account.equityCurve,
      { timestamp: Date.now(), equity: summary.currentEquity, pnl: summary.netPnl },
    ];
    const minEq = Math.min(...pts.map((p) => p.equity));
    const maxEq = Math.max(...pts.map((p) => p.equity));
    const span = Math.max(1000, maxEq - minEq);
    const w = 640;
    const h = 170;
    const padX = 24;
    const padY = 18;
    const coords = pts.map((p, i) => {
      const x = pts.length <= 1 ? padX : padX + (i / (pts.length - 1)) * (w - padX * 2);
      const y = padY + (h - padY * 2) - ((p.equity - minEq) / span) * (h - padY * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const baseY =
      padY +
      (h - padY * 2) -
      ((account.startingCapital - minEq) / span) * (h - padY * 2);
    return { w, h, padX, coords: coords.join(' '), baseY, minEq, maxEq };
  }, [account.equityCurve, account.startingCapital, summary.currentEquity, summary.netPnl]);

  const openPositionsCount = account.positions.filter((p) => p.netQty !== 0).length;
  const openOrdersCount = account.orders.filter((o) => o.status === 'OPEN').length;

  return (
    <div className="space-y-4">
      {/* STREAMLINED PAPER DESK UTILITY STRIP (Margin, Util, Live P&L & SL/TGT gauges live in top rail) */}
      <div className="bg-white dark:bg-[#0F1520] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-4 py-2 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums text-slate-600 dark:text-slate-300">
            <span className="font-sans font-semibold text-slate-900 dark:text-slate-100">
              Paper Desk
            </span>
            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
              ·
            </span>
            <span>
              <span className="font-sans text-slate-500 dark:text-slate-400 mr-1">Realized</span>
              <strong
                className={
                  summary.realizedPnl >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }
              >
                {summary.realizedPnl >= 0 ? '+' : '-'}₹{formatPrice(Math.abs(summary.realizedPnl))}
              </strong>
            </span>
            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
              ·
            </span>
            <span>
              <span className="font-sans text-slate-500 dark:text-slate-400 mr-1">Charges</span>₹
              {summary.totalCharges.toFixed(0)}
            </span>
            <span className="text-slate-300 dark:text-slate-700 hidden sm:inline" aria-hidden="true">
              ·
            </span>
            <span className="hidden sm:inline">
              <span className="font-sans text-slate-500 dark:text-slate-400 mr-1">Win Rate</span>
              <strong className="text-slate-900 dark:text-slate-100">
                {summary.totalClosed > 0 ? `${summary.winRate.toFixed(0)}%` : '--'}
              </strong>{' '}
              <span className="text-slate-500 dark:text-slate-400">
                (PF {summary.totalClosed > 0 ? summary.profitFactor.toFixed(2) : '--'} ·{' '}
                {summary.totalClosed} closed)
              </span>
            </span>
          </div>

          <div className="flex items-center gap-2">
            {openPositionsCount > 0 &&
              (confirmSquareOff ? (
                <div className="flex items-center gap-1.5">
                  <span className="text-rose-600 dark:text-rose-400 font-medium">
                    Close all {openPositionsCount}?
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onSquareOffAll();
                      setConfirmSquareOff(false);
                    }}
                    className="px-2.5 py-1 text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white rounded"
                  >
                    Confirm Exit
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmSquareOff(false)}
                    className="px-2 py-1 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmSquareOff(true)}
                  className="px-3 py-1 text-xs font-semibold text-rose-600 dark:text-rose-400 border border-rose-500/40 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded transition-colors whitespace-nowrap"
                >
                  Square Off All
                </button>
              ))}

            <button
              type="button"
              onClick={() => setShowResetMenu((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded transition-colors whitespace-nowrap"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Reset Capital</span>
            </button>
          </div>
        </div>

        {/* Inline Reset Capital Drawer */}
        {showResetMenu && (
          <div className="px-4 py-2 border-t border-slate-200 dark:border-slate-800 bg-amber-50/70 dark:bg-amber-950/30 flex flex-wrap items-center justify-between gap-3 text-xs">
            <span className="text-amber-900 dark:text-amber-200">
              Choose starting virtual capital (clears current paper positions &amp; history):
            </span>
            <div className="flex items-center gap-2">
              {CAPITAL_PRESETS.map((amt) => (
                <button
                  key={amt}
                  type="button"
                  onClick={() => {
                    onResetAccount(amt);
                    setShowResetMenu(false);
                  }}
                  className="px-2.5 py-1 font-mono font-semibold bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:border-sky-500 rounded text-slate-900 dark:text-slate-100"
                >
                  ₹{amt / 100000}L
                </button>
              ))}
              <button
                type="button"
                onClick={() => setShowResetMenu(false)}
                aria-label="Close reset menu"
                className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* AI SIGNAL ORDER PLACEMENT PROMPT (ALWAYS VISIBLE, COLLAPSIBLE) */}
      <div className="bg-white dark:bg-[#0F1520] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        {/* Signal Header Row */}
        <div
          className={`px-3.5 py-2.5 bg-amber-50/70 dark:bg-amber-950/25 flex flex-wrap items-center justify-between gap-2.5 text-xs ${
            aiSectionOpen ? 'border-b border-slate-200 dark:border-slate-800' : ''
          }`}
        >
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setAiSectionOpen((v) => !v)}
              aria-expanded={aiSectionOpen}
              aria-label={aiSectionOpen ? 'Collapse AI Paper Trade Direction' : 'Expand AI Paper Trade Direction'}
              className="p-0.5 -ml-0.5 rounded text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-amber-100 dark:hover:bg-amber-900/40 transition-colors shrink-0"
            >
              {aiSectionOpen ? (
                <ChevronDown className="w-4 h-4" />
              ) : (
                <ChevronRight className="w-4 h-4" />
              )}
            </button>
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
            {activeSignal ? (
              <>
                <span className="font-semibold text-amber-900 dark:text-amber-200 whitespace-nowrap">
                  {activeSignal.category}
                </span>
                <span className="text-slate-400" aria-hidden="true">
                  ·
                </span>
                <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                  {activeSignal.summary}
                </span>
                <span className="text-slate-400" aria-hidden="true">
                  ·
                </span>
                <span
                  className={`font-semibold whitespace-nowrap ${
                    activeSignal.implication === 'Bullish'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : activeSignal.implication === 'Bearish'
                        ? 'text-rose-700 dark:text-rose-400'
                        : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {activeSignal.implication} Signal
                </span>
              </>
            ) : (
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                AI Paper Trade Direction · {cfg.label}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {activeSignal && availableSignals.length > 1 && (
              <select
                value={activeSignal.id}
                onChange={(e) => {
                  setSelectedSignalId(e.target.value);
                  setManualStrike(null);
                  setManualOptt(null);
                  setAiPrompt(null);
                  setAiError(null);
                }}
                aria-label="Choose live signal for AI order prompt"
                title="Switch between detected OI anomalies & live setups"
                className="px-2 py-1 text-xs bg-white dark:bg-[#0B0F17] border border-slate-300 dark:border-slate-700 rounded text-slate-800 dark:text-slate-200 max-w-[200px]"
              >
                {availableSignals.map((sig) => (
                  <option key={sig.id} value={sig.id}>
                    {sig.strike} {sig.optt} · {sig.category}
                  </option>
                ))}
              </select>
            )}

            <select
              value={aiLots}
              onChange={(e) => setAiLots(Number(e.target.value))}
              aria-label="Lots for AI prompt"
              title={`Paper position size in lots (1 lot = ${effectiveLotSize} ${cfg.unitLabel || 'qty'})`}
              className="px-2 py-1 text-xs font-mono bg-white dark:bg-[#0B0F17] border border-slate-300 dark:border-slate-700 rounded text-slate-800 dark:text-slate-200"
            >
              {LOT_PRESETS.map((n) => (
                <option key={n} value={n}>
                  {n}L ({n * effectiveLotSize})
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => {
                if (activeSignal) {
                  runAiPromptAnalysis(activeSignal, aiLots, activeOverride);
                }
              }}
              disabled={aiLoading || !activeSignal}
              title={
                !activeSignal
                  ? 'Waiting for live option chain contracts to load'
                  : activeOverride
                    ? `Ask AI to evaluate your manually chosen ${activeOverride.strike} ${activeOverride.optt} strike`
                    : 'Ask AI for live Bull/Bear paper trade direction, best strike, SL & Target'
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white transition-colors whitespace-nowrap shadow-xs"
            >
              {aiLoading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span>{aiLoading ? 'Analyzing...' : 'Ask AI Direction'}</span>
            </button>

            {activeSignal && (
              <button
                type="button"
                onClick={() => {
                  const chartLeg = aiPrompt
                    ? {
                        exch: aiPrompt.exch,
                        token: aiPrompt.token,
                        tsym: aiPrompt.tsym,
                        subtitle: `${aiPrompt.strike} ${aiPrompt.optt} · ${activeSignal.category}`,
                      }
                    : {
                        exch: activeSignal.exch,
                        token: activeSignal.token,
                        tsym: activeSignal.tsym,
                        subtitle: `${activeSignal.strike} ${activeSignal.optt} · ${activeSignal.category}`,
                      };
                  onSelectChart(chartLeg);
                }}
                title="Load this option strike onto the interactive chart below"
                className="font-semibold text-sky-700 dark:text-sky-300 hover:underline whitespace-nowrap"
              >
                Chart {aiPrompt ? `${aiPrompt.strike} ${aiPrompt.optt}` : `${activeSignal.strike} ${activeSignal.optt}`}
              </button>
            )}

            {focusedSignal && (
              <button
                type="button"
                onClick={() => {
                  onClearFocusedSignal();
                  setSelectedSignalId('');
                  setManualStrike(null);
                  setManualOptt(null);
                }}
                aria-label="Reset focused signal"
                title="Clear pinned anomaly signal"
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

          {aiSectionOpen && (
            <>
          {/* Dynamic AI Strike Picker + Manual User Strike Editor Strip */}
          {rows.length > 0 && (
            <div className="px-4 py-2 bg-slate-50/90 dark:bg-[#0B0F17] border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-slate-600 dark:text-slate-400">
                  Target Strike:
                </span>
                <span
                  className={`font-semibold px-2 py-0.5 rounded text-[11px] ${
                    activeOverride
                      ? 'bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-300 dark:border-amber-800'
                      : 'bg-sky-100 text-sky-900 dark:bg-sky-950/60 dark:text-sky-300 border border-sky-300 dark:border-sky-800'
                  }`}
                  title={
                    activeOverride
                      ? 'You manually overrode the strike. Click Auto (AI Pick) to let AI select dynamically.'
                      : 'AI dynamically picks the best directionally-aligned CE/PE strike (Bearish -> PE, Bullish -> CE).'
                  }
                >
                  {activeOverride
                    ? `Manual: ${displayedAiStrike} ${displayedAiOptt}`
                    : aiPrompt
                      ? `AI Picked: ${aiPrompt.strike} ${aiPrompt.optt}`
                      : 'Auto (AI Dynamic Pick)'}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="sr-only" htmlFor="ai-manual-strike-select">
                  Manually edit strike
                </label>
                <select
                  id="ai-manual-strike-select"
                  value={displayedAiStrike}
                  onChange={(e) => handleManualStrikeChange(Number(e.target.value), displayedAiOptt)}
                  title="Manually pick any strike from the live option chain"
                  className="px-2 py-1 text-xs font-mono tabular-nums bg-white dark:bg-[#0F1520] border border-slate-300 dark:border-slate-700 rounded text-slate-900 dark:text-slate-100"
                >
                  {rows.map((r) => {
                    const leg = displayedAiOptt === 'CE' ? r.CE : r.PE;
                    const lp = leg ? (liveTicks[`${leg.exch}|${leg.token}`]?.lp ?? leg.lp) : 0;
                    return (
                      <option key={r.strike} value={r.strike}>
                        {r.strike} {r.strike === atmStrike ? '(ATM)' : ''}
                        {lp > 0 ? ` · ₹${lp.toFixed(1)}` : ''}
                      </option>
                    );
                  })}
                </select>

                <div
                  className="flex items-center p-0.5 bg-slate-200/80 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded"
                  role="group"
                  aria-label="Manually toggle CE or PE"
                >
                  {(['CE', 'PE'] as const).map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => handleManualStrikeChange(displayedAiStrike, opt)}
                      title={`Manually switch strike option type to ${opt}`}
                      className={`px-2 py-0.5 text-[11px] font-mono font-bold rounded transition-colors ${
                        displayedAiOptt === opt
                          ? 'bg-slate-900 text-white dark:bg-sky-600 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {opt}
                    </button>
                  ))}
                </div>

                {activeOverride && (
                  <button
                    type="button"
                    onClick={handleResetToAutoAiStrike}
                    disabled={aiLoading}
                    title="Clear manual override and let AI dynamically pick the optimal aligned strike"
                    className="px-2 py-1 text-[11px] font-semibold text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 hover:bg-sky-100 dark:hover:bg-sky-900/50 rounded transition-colors whitespace-nowrap"
                  >
                    Auto (AI Pick)
                  </button>
                )}
              </div>
            </div>
          )}

          {/* AI Prompt Output / Loading / Error */}
          <div className="px-4 py-3 text-xs">
            {aiError && (
              <div className="flex flex-wrap items-center justify-between gap-3 text-rose-700 dark:text-rose-300">
                <span>{aiError}</span>
                {activeSignal && (
                  <button
                    type="button"
                    onClick={() => runAiPromptAnalysis(activeSignal, aiLots, activeOverride)}
                    disabled={aiLoading}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold whitespace-nowrap transition-colors"
                  >
                    <Sparkles className="w-3 h-3" />
                    <span>Ask AI Again</span>
                  </button>
                )}
              </div>
            )}

            {!aiError && aiLoading && (
              <div className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-500 shrink-0" />
                <span>
                  {activeOverride
                    ? `Evaluating manual ${activeOverride.strike} ${activeOverride.optt} against ${activeSignal?.category || 'live flow'}...`
                    : `AI evaluating live Bull/Bear direction, MTF S&R, and optimal ${activeSignal?.implication === 'Bearish' ? 'PE' : activeSignal?.implication === 'Bullish' ? 'CE' : 'CE/PE'} strike...`}
                </span>
              </div>
            )}

            {!aiError && !aiLoading && !aiPrompt && (
              <div className="flex flex-wrap items-center justify-between gap-3 text-slate-600 dark:text-slate-400">
                <span>
                  {activeSignal
                    ? 'Click Ask AI Direction for a live Bull/Bear paper trade plan with optimal strike, tight SL%, Target%, and net Rupee profit.'
                    : 'Waiting for option chain strikes to load before running AI trade direction.'}
                </span>
                {activeSignal && (
                  <button
                    type="button"
                    onClick={() => runAiPromptAnalysis(activeSignal, aiLots, activeOverride)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold whitespace-nowrap transition-colors"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Ask AI Direction</span>
                  </button>
                )}
              </div>
            )}

            {!aiError && !aiLoading && aiPrompt && (
              <div className="space-y-2.5">
                {/* Explicit Risk / Confluence Guardrail Banner on WAIT or Guardrail Triggers */}
                {aiPrompt.guardrailWarnings && aiPrompt.guardrailWarnings.length > 0 && (
                  <div
                    className={`px-3 py-2 rounded-md border text-[11px] leading-snug ${
                      aiPrompt.action === 'WAIT'
                        ? 'bg-amber-50/90 dark:bg-amber-950/35 border-amber-300 dark:border-amber-800/80 text-amber-900 dark:text-amber-200'
                        : 'bg-slate-50 dark:bg-slate-900/60 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <div className="font-semibold mb-0.5">
                      {aiPrompt.action === 'WAIT'
                        ? 'Risk Guardrail Active — Stand Aside (WAIT)'
                        : 'Risk Check Notes'}
                    </div>
                    <ul className="list-disc pl-4 space-y-0.5">
                      {aiPrompt.guardrailWarnings.map((w, idx) => (
                        <li key={idx}>{w}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100 leading-snug">
                      {aiPrompt.promptQuestion}
                    </p>
                    {aiPrompt.strikeSelectionNote && (
                      <p className="text-[11px] text-slate-600 dark:text-slate-400">
                        <strong className="text-slate-800 dark:text-slate-200">
                          {aiPrompt.selectionMode === 'MANUAL_OVERRIDE' ? 'Manual Strike Check:' : 'AI Strike Pick:'}
                        </strong>{' '}
                        {aiPrompt.strikeSelectionNote}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {aiPrompt.action === 'WAIT' ? (
                      <button
                        type="button"
                        onClick={handleExecuteAiPromptOrder}
                        title={`AI recommends WAIT. Click only if you want to manually override and place a ${aiPrompt.side} bracket with tight -${aiPrompt.slPct}% SL recalculated at live LTP`}
                        className="px-3 py-1.5 text-xs font-semibold rounded-md border border-amber-500/60 text-amber-800 dark:text-amber-300 bg-amber-50/70 dark:bg-amber-950/30 hover:bg-amber-100 dark:hover:bg-amber-950/60 transition-colors whitespace-nowrap"
                      >
                        Override &amp; {aiPrompt.side} {aiPrompt.strike} {aiPrompt.optt} (-{aiPrompt.slPct}% SL)
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={handleExecuteAiPromptOrder}
                        title={`Place instant simulated ${aiPrompt.side} market order for ${aiPrompt.strike} ${aiPrompt.optt} with live -${aiPrompt.slPct}% SL and +${aiPrompt.targetPct}% Target`}
                        className={`px-3.5 py-1.5 text-xs font-semibold text-white rounded-md transition-colors whitespace-nowrap ${
                          aiPrompt.side === 'BUY'
                            ? 'bg-emerald-600 hover:bg-emerald-500'
                            : 'bg-rose-600 hover:bg-rose-500'
                        }`}
                      >
                        Yes, {aiPrompt.side} {aiPrompt.strike} {aiPrompt.optt} (Bracket)
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleLoadAiIntoTicket}
                      title="Prefill this contract, SL, and Target in the Order Ticket to customize before placing"
                      className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                    >
                      Load into Ticket
                    </button>
                    {activeSignal && (
                      <button
                        type="button"
                        onClick={() => runAiPromptAnalysis(activeSignal, aiLots, activeOverride)}
                        disabled={aiLoading}
                        title="Refresh AI paper trade direction with latest live prices and OI"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white transition-colors whitespace-nowrap"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>Ask AI Again</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setAiRationaleOpen((v) => !v)}
                      className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white whitespace-nowrap"
                    >
                      <span>AI Logic</span>
                      {aiRationaleOpen ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                {/* Crisp Tabular Breakdown */}
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1 font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-400">
                  <span>
                    Action{' '}
                    <strong
                      className={
                        aiPrompt.action === 'BUY'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : aiPrompt.action === 'SELL'
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-amber-600 dark:text-amber-400'
                      }
                    >
                      {aiPrompt.action}
                    </strong>
                  </span>
                  {aiPrompt.intradayTrend && (
                    <span>
                      3h Trend{' '}
                      <strong
                        className={
                          aiPrompt.intradayTrend === 'Uptrend'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : aiPrompt.intradayTrend === 'Downtrend'
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-slate-700 dark:text-slate-300'
                        }
                      >
                        {aiPrompt.intradayTrend}
                      </strong>
                    </span>
                  )}
                  <span>
                    SL <strong className="text-rose-600 dark:text-rose-400">-{aiPrompt.slPct}% (₹{aiPrompt.slPrice.toFixed(2)})</strong>
                  </span>
                  <span>
                    Target <strong className="text-emerald-600 dark:text-emerald-400">+{aiPrompt.targetPct}% (₹{aiPrompt.targetPrice.toFixed(2)})</strong>
                  </span>
                  {aiPrompt.maxHoldMinutes && (
                    <span title="Intraday time-stop: exit if trade has not moved in your favor within this window to avoid theta bleed">
                      Time-Stop <strong className="text-slate-900 dark:text-slate-100">{aiPrompt.maxHoldMinutes}m</strong>
                    </span>
                  )}
                  <span>
                    Est. Net{' '}
                    <strong className="text-emerald-600 dark:text-emerald-400">
                      +₹{Math.round(aiPrompt.estNetProfitRs).toLocaleString('en-IN')} (+{aiPrompt.estNetProfitPct}%)
                    </strong>
                  </span>
                  <span>
                    Max Loss{' '}
                    <strong className="text-rose-600 dark:text-rose-400">
                      -₹{Math.round(aiPrompt.estMaxLossRs).toLocaleString('en-IN')}
                    </strong>
                  </span>
                  <span>
                    R:R <strong className="text-slate-900 dark:text-slate-100">{aiPrompt.riskRewardRatio.toFixed(2)}×</strong>
                  </span>
                  <span>
                    Confidence <strong className="text-sky-600 dark:text-sky-400">{aiPrompt.confidencePct}%</strong>
                  </span>
                  <span>Charges ₹{aiPrompt.estChargesRs.toFixed(0)}</span>
                </div>

                {/* Collapsible AI Rationale & Risk */}
                {aiRationaleOpen && (
                  <div className="pt-2.5 mt-1 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                    <div className="md:col-span-2">
                      <div className="font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        AI Signal Rationale
                      </div>
                      <ul className="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-400">
                        {aiPrompt.rationale.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <div className="font-semibold text-amber-700 dark:text-amber-400 mb-1">
                        Risk Caveat
                      </div>
                      <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                        {aiPrompt.riskWarning}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
            </>
          )}
      </div>

      {/* COLLAPSIBLE VERIFIED SUPPORT & RESISTANCE (MTF) IN PAPER DESK */}
      {onRefreshSr && (
        <SupportResistancePanel
          symbolLabel={cfg.label}
          data={supportResistance}
          liveSpot={spot}
          loading={srLoading}
          open={srSectionOpen}
          onToggle={() => setSrSectionOpen((v) => !v)}
          onRefresh={onRefreshSr}
          onInspectSpotChart={() => {
            onResetToSpot();
            setChartSectionOpen(true);
          }}
        />
      )}

      {/* MAIN WORKSPACE: ADVANCED CHART + ORDER TICKET (BOTH COLLAPSIBLE WITH AUTO FULL-WIDTH EXPAND) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* LEFT: QUICK ATM STRIKE STRIP + ADVANCED MULTI-INDICATOR CHART */}
        <div
          className={`${
            !ticketSectionOpen ? 'xl:col-span-12' : chartSectionOpen ? 'xl:col-span-8' : 'xl:col-span-12'
          } flex flex-col gap-3`}
        >
          {/* 1-Click Near-ATM Contract Strip */}
          {chartSectionOpen && quickStrikes.length > 0 && (
            <div className="bg-white dark:bg-[#0F1520] border border-slate-200 dark:border-slate-800 rounded-lg px-3 py-2 flex items-center gap-2 overflow-x-auto text-xs font-mono tabular-nums">
              <span className="font-sans text-[11px] font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0 pr-1">
                Quick Contracts
              </span>
              {quickStrikes.map((r) => {
                const ce = r.CE;
                const pe = r.PE;
                const ceLp = ce ? (liveTicks[`${ce.exch}|${ce.token}`]?.lp ?? ce.lp) : 0;
                const peLp = pe ? (liveTicks[`${pe.exch}|${pe.token}`]?.lp ?? pe.lp) : 0;
                const ceActive = Boolean(ce && activeContract?.token === ce.token);
                const peActive = Boolean(pe && activeContract?.token === pe.token);

                return (
                  <div
                    key={r.strike}
                    className="flex items-center gap-1 border-l border-slate-200 dark:border-slate-800 pl-2 shrink-0"
                  >
                    {ce && (
                      <button
                        type="button"
                        onClick={() =>
                          handlePickContract({
                            symbol,
                            exch: ce.exch,
                            token: ce.token,
                            tsym: ce.tsym,
                            strike: r.strike,
                            optt: 'CE',
                            expiryLabel,
                            lotSize: cfg.lotSize,
                            ltp: ceLp,
                          })
                        }
                        className={`px-2 py-1 rounded text-[11px] transition-colors whitespace-nowrap ${
                          ceActive
                            ? 'bg-sky-600 text-white font-semibold'
                            : 'bg-slate-100 dark:bg-slate-800/70 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                        }`}
                      >
                        {r.strike}CE <span className="opacity-85">{ceLp.toFixed(1)}</span>
                      </button>
                    )}
                    {pe && (
                      <button
                        type="button"
                        onClick={() =>
                          handlePickContract({
                            symbol,
                            exch: pe.exch,
                            token: pe.token,
                            tsym: pe.tsym,
                            strike: r.strike,
                            optt: 'PE',
                            expiryLabel,
                            lotSize: cfg.lotSize,
                            ltp: peLp,
                          })
                        }
                        className={`px-2 py-1 rounded text-[11px] transition-colors whitespace-nowrap ${
                          peActive
                            ? 'bg-sky-600 text-white font-semibold'
                            : 'bg-slate-100 dark:bg-slate-800/70 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                        }`}
                      >
                        {r.strike}PE <span className="opacity-85">{peLp.toFixed(1)}</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex-1">
            <TradingChartPanel
              target={activeChart}
              candles={candles}
              interval={chartInterval}
              onIntervalChange={onIntervalChange}
              onResetToSpot={onResetToSpot}
              liveTick={activeChartTick}
              isDark={isDark}
              loading={chartLoading}
              activePosition={activeChartPosition}
              pendingOrders={account.orders}
              supportResistance={supportResistance}
              tallMode
              collapsed={!chartSectionOpen}
              onToggleCollapse={() => setChartSectionOpen((v) => !v)}
            />
          </div>
        </div>

        {/* RIGHT: COLLAPSIBLE PAPER ORDER TICKET */}
        <form
          onSubmit={handleSubmit}
          className={`${
            !chartSectionOpen ? 'xl:col-span-12' : ticketSectionOpen ? 'xl:col-span-4' : 'xl:col-span-12'
          } bg-white dark:bg-[#0F1520] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden flex flex-col`}
        >
          <div
            className={`px-3.5 py-2.5 flex items-center justify-between gap-2 ${
              ticketSectionOpen ? 'border-b border-slate-200/80 dark:border-slate-800/80' : ''
            }`}
          >
            <button
              type="button"
              onClick={() => setTicketSectionOpen((v) => !v)}
              aria-expanded={ticketSectionOpen}
              className="flex items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 rounded"
            >
              {ticketSectionOpen ? (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronRight className="w-4 h-4 text-slate-400" />
              )}
              <span className="font-display text-sm font-bold tracking-tight text-slate-900 dark:text-slate-100">
                Order Ticket
              </span>
              {activeContract && (
                <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {activeContract.strike} {activeContract.optt} · ₹{liveLtp.toFixed(2)}
                </span>
              )}
            </button>
          </div>

          {ticketSectionOpen && (
          <div className="p-4 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            {/* Side Segmented Toggle */}
            <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 rounded-md">
              <button
                type="button"
                onClick={() => setSide('BUY')}
                className={`py-2 text-xs font-bold rounded transition-colors ${
                  side === 'BUY'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                BUY
              </button>
              <button
                type="button"
                onClick={() => setSide('SELL')}
                className={`py-2 text-xs font-bold rounded transition-colors ${
                  side === 'SELL'
                    ? 'bg-rose-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                SELL
              </button>
            </div>

            {/* Active Contract Picker */}
            <div>
              <div className="flex items-center justify-between text-xs mb-1">
                <label
                  htmlFor="paper-contract-select"
                  className="font-medium text-slate-600 dark:text-slate-300"
                >
                  Contract
                </label>
                <span className="font-mono font-bold tabular-nums text-amber-600 dark:text-amber-400">
                  LTP ₹{liveLtp.toFixed(2)}
                </span>
              </div>
              <select
                id="paper-contract-select"
                value={activeContract ? `${activeContract.exch}|${activeContract.token}` : ''}
                onChange={(e) => {
                  const found = chainContracts.find(
                    (c) => `${c.exch}|${c.token}` === e.target.value,
                  );
                  if (found) handlePickContract(found);
                }}
                className="w-full px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500/50"
              >
                {chainContracts.map((c) => (
                  <option key={`${c.exch}|${c.token}`} value={`${c.exch}|${c.token}`}>
                    {c.tsym} ({c.strike} {c.optt}) — ₹{c.ltp.toFixed(2)}
                  </option>
                ))}
              </select>
            </div>

            {/* Product & Order Type */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <div
                  className="text-xs font-medium text-slate-600 dark:text-slate-300 mb-1 cursor-help"
                  title="MIS = Intraday Margin · NRML = Carry-forward Normal"
                >
                  Product
                </div>
                <div className="grid grid-cols-2 p-0.5 bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 rounded-md">
                  {(['MIS', 'NRML'] as const).map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setProduct(p)}
                      className={`py-1.5 text-xs font-semibold rounded transition-colors ${
                        product === p
                          ? 'bg-slate-900 text-white dark:bg-sky-600 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div
                  className="text-xs font-medium text-slate-600 dark:text-slate-300 mb-1 cursor-help"
                  title="MKT = Instant Market Fill · LMT = Limit Order · SL = Stop-Loss Limit"
                >
                  Order Type
                </div>
                <div className="grid grid-cols-3 p-0.5 bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 rounded-md">
                  {(
                    [
                      { id: 'MARKET', label: 'MKT' },
                      { id: 'LIMIT', label: 'LMT' },
                      { id: 'SL-LMT', label: 'SL' },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setOrderType(t.id)}
                      className={`py-1.5 text-xs font-semibold rounded transition-colors ${
                        orderType === t.id
                          ? 'bg-slate-900 text-white dark:bg-sky-600 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Lots & Quantity */}
            <div>
              <div className="flex items-center justify-between text-xs mb-1">
                <label
                  htmlFor="paper-lots-input"
                  className="font-medium text-slate-600 dark:text-slate-300"
                >
                  Lots
                </label>
                <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {totalQty} qty ({activeContract?.lotSize || cfg.lotSize}/lot)
                </span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  id="paper-lots-input"
                  type="number"
                  min={1}
                  max={200}
                  value={lots}
                  onChange={(e) => setLots(Math.max(1, Number(e.target.value) || 1))}
                  className="w-24 px-3 py-2 text-xs font-mono font-bold tabular-nums bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500/50"
                />
                <div className="flex-1 grid grid-cols-4 gap-1">
                  {LOT_PRESETS.map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setLots(n)}
                      className={`py-2 text-xs font-mono font-semibold rounded border transition-colors ${
                        lots === n
                          ? 'border-slate-900 bg-slate-900 text-white dark:border-sky-500 dark:bg-sky-600 dark:text-white shadow-xs'
                          : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {n}L
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Limit / Trigger Prices */}
            {orderType !== 'MARKET' && (
              <div className={`grid gap-3 ${orderType === 'SL-LMT' ? 'grid-cols-2' : 'grid-cols-1'}`}>
                <div>
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="font-medium text-slate-600 dark:text-slate-300">
                      Limit Price
                    </span>
                    <button
                      type="button"
                      onClick={() => setLimitPrice(liveLtp.toFixed(2))}
                      className="text-[11px] text-sky-600 dark:text-sky-400 hover:underline"
                    >
                      Use LTP
                    </button>
                  </div>
                  <input
                    type="number"
                    step="0.05"
                    min="0.05"
                    value={limitPrice}
                    onChange={(e) => setLimitPrice(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
                  />
                </div>

                {orderType === 'SL-LMT' && (
                  <div>
                    <div className="text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                      Trigger Price
                    </div>
                    <input
                      type="number"
                      step="0.05"
                      min="0.05"
                      value={triggerPrice}
                      onChange={(e) => setTriggerPrice(e.target.value)}
                      className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
                    />
                  </div>
                )}
              </div>
            )}

            {/* Bracket Stop-Loss & Target Risk Controls */}
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <label className="inline-flex items-center gap-2 cursor-pointer font-medium text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={useBracket}
                    onChange={(e) => setUseBracket(e.target.checked)}
                    className="rounded accent-sky-600"
                  />
                  <span>Auto Stop-Loss & Target</span>
                </label>
                <div className="flex items-center gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => applySlPreset(15)}
                    className="text-rose-600 dark:text-rose-400 hover:underline"
                  >
                    SL 15%
                  </button>
                  <span className="text-slate-400">·</span>
                  <button
                    type="button"
                    onClick={() => applyTargetPreset(25)}
                    className="text-emerald-600 dark:text-emerald-400 hover:underline"
                  >
                    Tgt 25%
                  </button>
                </div>
              </div>

              {useBracket && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <span className="text-[11px] text-rose-600 dark:text-rose-400 font-medium">
                      Stop-Loss (₹)
                    </span>
                    <input
                      type="number"
                      step="0.05"
                      min="0.05"
                      value={slPrice}
                      onChange={(e) => setSlPrice(e.target.value)}
                      placeholder="Optional"
                      className="mt-1 w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                      Target (₹)
                    </span>
                    <input
                      type="number"
                      step="0.05"
                      min="0.05"
                      value={targetPrice}
                      onChange={(e) => setTargetPrice(e.target.value)}
                      placeholder="Optional"
                      className="mt-1 w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Pre-Trade Margin Summary & Submit CTA */}
          <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-800">
            <div className="space-y-1 text-xs font-mono tabular-nums">
              <div className="flex justify-between text-slate-500 dark:text-slate-400">
                <span className="font-sans">Required Margin</span>
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  ₹{Math.round(estMargin).toLocaleString('en-IN')}
                </span>
              </div>
              <div className="flex justify-between text-slate-500 dark:text-slate-400">
                <span
                  className="font-sans cursor-help"
                  title={
                    cfg.segment === 'MCX'
                      ? 'Estimated ₹20 brokerage + MCX exchange fee + CTT + SEBI + GST'
                      : 'Estimated ₹20 brokerage + NSE/BSE exchange fee + STT + SEBI + GST'
                  }
                >
                  Est. Charges ({cfg.segment === 'MCX' ? 'MCX' : 'NSE/BSE F&O'})
                </span>
                <span>₹{estCharges.toFixed(2)}</span>
              </div>
            </div>

            {orderFeedback && (
              <div
                role="status"
                className={`px-3 py-2 rounded-md text-xs font-medium ${
                  orderFeedback.ok
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                    : 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60'
                }`}
              >
                {orderFeedback.text}
              </div>
            )}

            <button
              type="submit"
              disabled={!activeContract}
              className={`w-full py-2.5 px-4 text-xs font-bold rounded-md text-white transition-colors disabled:opacity-50 ${
                side === 'BUY'
                  ? 'bg-emerald-600 hover:bg-emerald-500'
                  : 'bg-rose-600 hover:bg-rose-500'
              }`}
            >
              {side === 'BUY' ? 'Place Paper BUY Order' : 'Place Paper SELL Order'} ({totalQty} qty)
            </button>
          </div>
          </div>
          )}
        </form>
      </div>

      {/* BOTTOM PORTFOLIO, ORDERS, TRADE LOG & PERFORMANCE DOCK (COLLAPSIBLE) */}
      <section className="bg-white dark:bg-[#0F1520] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div
          className={`px-3.5 py-2 flex flex-wrap items-center justify-between gap-2.5 ${
            dockSectionOpen ? 'border-b border-slate-200 dark:border-slate-800' : ''
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setDockSectionOpen((v) => !v)}
              aria-expanded={dockSectionOpen}
              aria-label={dockSectionOpen ? 'Collapse Positions & Trade Log' : 'Expand Positions & Trade Log'}
              className="p-1 -ml-1 rounded text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
            >
              {dockSectionOpen ? (
                <ChevronDown className="w-4 h-4" />
              ) : (
                <ChevronRight className="w-4 h-4" />
              )}
            </button>
            <div className="flex items-center gap-1 p-0.5 bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 rounded-md overflow-x-auto">
            {(
              [
                { id: 'positions', label: `Positions (${openPositionsCount})` },
                { id: 'orders', label: `Orders (${openOrdersCount} open)` },
                { id: 'journal', label: `Trade Log (${account.tradeLog.length})` },
                { id: 'analytics', label: 'Equity & Stats' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setPortfolioTab(t.id);
                  setConfirmEraseLog(false);
                }}
                className={`px-3 py-1.5 text-xs font-semibold rounded whitespace-nowrap shrink-0 transition-colors ${
                  portfolioTab === t.id
                    ? 'bg-slate-900 text-white dark:bg-sky-600 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {t.label}
              </button>
            ))}
            </div>
          </div>

          {dockSectionOpen && portfolioTab === 'journal' && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center p-0.5 bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 rounded-md">
                <button
                  type="button"
                  onClick={() => setLogSubView('events')}
                  className={`px-2.5 py-1 text-[11px] font-semibold rounded transition-colors ${
                    logSubView === 'events'
                      ? 'bg-slate-900 text-white dark:bg-sky-600 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  All Events ({account.tradeLog.length})
                </button>
                <button
                  type="button"
                  onClick={() => setLogSubView('closed')}
                  className={`px-2.5 py-1 text-[11px] font-semibold rounded transition-colors ${
                    logSubView === 'closed'
                      ? 'bg-slate-900 text-white dark:bg-sky-600 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Closed Trades ({account.closedTrades.length})
                </button>
              </div>

              {(account.tradeLog.length > 0 || account.closedTrades.length > 0) && (
                <>
                  <button
                    type="button"
                    onClick={handleExportLogCsv}
                    title="Export current trade log table as CSV"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>CSV</span>
                  </button>

                  {!confirmEraseLog ? (
                    <button
                      type="button"
                      onClick={() => setConfirmEraseLog(true)}
                      title="Erase all recorded trade logs & closed trade history (keeps open positions intact)"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-rose-700 dark:text-rose-400 border border-rose-200 dark:border-rose-800/70 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-md transition-colors whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Erase All</span>
                    </button>
                  ) : (
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 text-xs">
                      <span className="font-medium text-rose-800 dark:text-rose-200">
                        Erase all logs?
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          onEraseTradeLog();
                          setConfirmEraseLog(false);
                        }}
                        className="px-2 py-0.5 font-semibold bg-rose-600 hover:bg-rose-500 text-white rounded"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmEraseLog(false)}
                        className="px-1.5 py-0.5 text-slate-600 dark:text-slate-300 hover:underline"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {/* TAB 1: OPEN POSITIONS */}
        {dockSectionOpen && portfolioTab === 'positions' && (
          <div className="overflow-x-auto">
            {openPositionsCount === 0 ? (
              <div className="py-12 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
                No open paper positions. Select any contract above or click B/S in the Option Chain
                to simulate a trade.
              </div>
            ) : (
              <table className="w-full text-xs border-collapse font-mono tabular-nums">
                <thead className="bg-slate-100 dark:bg-[#131B2A] text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800 font-sans">
                  <tr>
                    <th className="py-2 px-3 text-left font-semibold">Contract</th>
                    <th className="py-2 px-3 text-left font-semibold">Product</th>
                    <th className="py-2 px-3 text-right font-semibold">Net Qty</th>
                    <th className="py-2 px-3 text-right font-semibold">Avg Entry</th>
                    <th className="py-2 px-3 text-right font-semibold">LTP</th>
                    <th className="py-2 px-3 text-right font-semibold">Live MTM</th>
                    <th className="py-2 px-3 text-left font-semibold">SL / Target</th>
                    <th className="py-2 px-3 text-right font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800/60">
                  {account.positions
                    .filter((p) => p.netQty !== 0)
                    .map((pos) => {
                      const ltp = liveTicks[pos.key]?.lp ?? pos.avgPrice;
                      const mtm = pos.netQty * (ltp - pos.avgPrice);
                      const cost = Math.abs(pos.netQty) * pos.avgPrice;
                      const mtmPct = cost > 0 ? (mtm / cost) * 100 : 0;
                      const isEditing = editingBracketKey === pos.key;

                      return (
                        <tr
                          key={`${pos.key}-${pos.product}`}
                          className="hover:bg-slate-50 dark:hover:bg-slate-800/40"
                        >
                          <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                            {pos.tsym}
                          </td>
                          <td className="py-2.5 px-3 font-sans text-slate-500 dark:text-slate-400">
                            {pos.product}
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right font-bold ${
                              pos.netQty > 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {pos.netQty > 0 ? `+${pos.netQty}` : pos.netQty}
                          </td>
                          <td className="py-2.5 px-3 text-right">₹{pos.avgPrice.toFixed(2)}</td>
                          <td className="py-2.5 px-3 text-right font-semibold text-amber-600 dark:text-amber-400">
                            ₹{ltp.toFixed(2)}
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right font-bold ${
                              mtm >= 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {mtm >= 0 ? '+' : '-'}₹{formatPrice(Math.abs(mtm))}{' '}
                            <span className="text-[11px] font-normal">
                              ({mtmPct >= 0 ? '+' : ''}
                              {mtmPct.toFixed(1)}%)
                            </span>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {isEditing ? (
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="number"
                                  step="0.05"
                                  value={editSl}
                                  onChange={(e) => setEditSl(e.target.value)}
                                  placeholder="SL"
                                  className="w-16 px-1.5 py-0.5 text-xs bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-slate-700 rounded"
                                />
                                <input
                                  type="number"
                                  step="0.05"
                                  value={editTarget}
                                  onChange={(e) => setEditTarget(e.target.value)}
                                  placeholder="Tgt"
                                  className="w-16 px-1.5 py-0.5 text-xs bg-slate-50 dark:bg-[#0B0F17] border border-slate-300 dark:border-slate-700 rounded"
                                />
                                <button
                                  type="button"
                                  onClick={() => {
                                    onUpdateBracket(
                                      pos.key,
                                      Number(editSl) || undefined,
                                      Number(editTarget) || undefined,
                                    );
                                    setEditingBracketKey(null);
                                  }}
                                  className="font-sans text-[11px] font-semibold text-sky-600 dark:text-sky-400 hover:underline"
                                >
                                  Save
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingBracketKey(pos.key);
                                  setEditSl(pos.stopLoss ? String(pos.stopLoss) : '');
                                  setEditTarget(pos.target ? String(pos.target) : '');
                                }}
                                className="text-left hover:underline text-slate-600 dark:text-slate-300"
                              >
                                <span className="text-rose-600 dark:text-rose-400">
                                  SL {pos.stopLoss ? pos.stopLoss.toFixed(1) : '—'}
                                </span>
                                <span className="mx-1.5 text-slate-400">/</span>
                                <span className="text-emerald-600 dark:text-emerald-400">
                                  Tgt {pos.target ? pos.target.toFixed(1) : '—'}
                                </span>
                              </button>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap font-sans">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  onSelectChart({
                                    exch: pos.exch,
                                    token: pos.token,
                                    tsym: pos.tsym,
                                    subtitle: `${pos.netQty > 0 ? 'Long' : 'Short'} ${Math.abs(pos.netQty)} @ ₹${pos.avgPrice.toFixed(2)}`,
                                  })
                                }
                                className="text-sky-600 dark:text-sky-400 hover:underline font-medium"
                              >
                                Chart
                              </button>
                              <button
                                type="button"
                                onClick={() => onExitPosition(pos)}
                                className="px-2 py-0.5 text-[11px] font-semibold bg-rose-600 hover:bg-rose-500 text-white rounded"
                              >
                                Exit
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            )}
          </div>
        )}

        {/* TAB 2: ORDER BOOK */}
        {dockSectionOpen && portfolioTab === 'orders' && (
          <div className="overflow-x-auto max-h-[38vh]">
            {account.orders.length === 0 ? (
              <div className="py-12 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
                No paper orders placed yet.
              </div>
            ) : (
              <table className="w-full text-xs border-collapse font-mono tabular-nums">
                <thead className="sticky top-0 bg-slate-100 dark:bg-[#131B2A] text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800 font-sans">
                  <tr>
                    <th className="py-2 px-3 text-left font-semibold">Time</th>
                    <th className="py-2 px-3 text-left font-semibold">Contract</th>
                    <th className="py-2 px-3 text-left font-semibold">Side</th>
                    <th className="py-2 px-3 text-left font-semibold">Type</th>
                    <th className="py-2 px-3 text-right font-semibold">Qty</th>
                    <th className="py-2 px-3 text-right font-semibold">Price</th>
                    <th className="py-2 px-3 text-left font-semibold">Status</th>
                    <th className="py-2 px-3 text-right font-semibold">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800/60">
                  {account.orders.map((ord) => (
                    <tr key={ord.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2 px-3 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {new Date(ord.timestamp).toLocaleTimeString('en-IN', { hour12: false })}
                      </td>
                      <td className="py-2 px-3 font-semibold text-slate-900 dark:text-slate-100">
                        {ord.tsym}
                      </td>
                      <td
                        className={`py-2 px-3 font-sans font-bold ${
                          ord.side === 'BUY'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {ord.side}
                      </td>
                      <td className="py-2 px-3 font-sans text-slate-600 dark:text-slate-300">
                        {ord.orderType} · {ord.product}
                      </td>
                      <td className="py-2 px-3 text-right">{ord.qty}</td>
                      <td className="py-2 px-3 text-right">
                        ₹{(ord.execPrice ?? ord.limitPrice).toFixed(2)}
                      </td>
                      <td
                        className={`py-2 px-3 font-sans font-semibold ${
                          ord.status === 'EXECUTED'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : ord.status === 'OPEN'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-slate-500'
                        }`}
                      >
                        {ord.status}
                        {ord.note ? ` · ${ord.note}` : ''}
                      </td>
                      <td className="py-2 px-3 text-right font-sans">
                        {ord.status === 'OPEN' ? (
                          <button
                            type="button"
                            onClick={() => onCancelOrder(ord.id)}
                            className="text-rose-600 dark:text-rose-400 hover:underline font-medium"
                          >
                            Cancel
                          </button>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {/* TAB 3: FULL RECORDED TRADE LOG & CLOSED TRADES */}
        {dockSectionOpen && portfolioTab === 'journal' && (
          <div className="overflow-x-auto max-h-[38vh]">
            {logSubView === 'events' ? (
              account.tradeLog.length === 0 ? (
                <div className="py-12 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  Every paper entry, exit, Stop-Loss/Target hit, bracket edit, and order cancellation is recorded here automatically.
                </div>
              ) : (
                <table className="w-full text-xs border-collapse font-mono tabular-nums">
                  <thead className="sticky top-0 bg-slate-100 dark:bg-[#131B2A] text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800 font-sans">
                    <tr>
                      <th className="py-2 px-3 text-left font-semibold">Time</th>
                      <th className="py-2 px-3 text-left font-semibold">Event</th>
                      <th className="py-2 px-3 text-left font-semibold">Contract</th>
                      <th className="py-2 px-3 text-left font-semibold">Side</th>
                      <th className="py-2 px-3 text-right font-semibold">Qty</th>
                      <th className="py-2 px-3 text-right font-semibold">Price</th>
                      <th className="py-2 px-3 text-right font-semibold">Charges</th>
                      <th className="py-2 px-3 text-right font-semibold">Net P&amp;L</th>
                      <th className="py-2 px-3 text-left font-semibold">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800/60">
                    {account.tradeLog.map((entry) => {
                      const eventTone =
                        entry.eventType === 'TARGET_HIT'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : entry.eventType === 'SL_HIT'
                            ? 'text-rose-700 dark:text-rose-400'
                            : entry.eventType === 'ENTRY'
                              ? 'text-sky-700 dark:text-sky-400'
                              : entry.eventType === 'CANCELLED'
                                ? 'text-slate-500 dark:text-slate-400'
                                : 'text-amber-700 dark:text-amber-400';

                      return (
                        <tr key={entry.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="py-2 px-3 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {new Date(entry.timestamp).toLocaleTimeString('en-IN', { hour12: false })}
                          </td>
                          <td className={`py-2 px-3 font-sans font-semibold whitespace-nowrap ${eventTone}`}>
                            {entry.eventType.replace('_', ' ')}
                          </td>
                          <td className="py-2 px-3 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                            {entry.tsym}
                          </td>
                          <td
                            className={`py-2 px-3 font-sans font-bold ${
                              entry.side === 'BUY'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : entry.side === 'SELL'
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-slate-400'
                            }`}
                          >
                            {entry.side ?? '—'}
                          </td>
                          <td className="py-2 px-3 text-right">{entry.qty}</td>
                          <td className="py-2 px-3 text-right">₹{entry.price.toFixed(2)}</td>
                          <td className="py-2 px-3 text-right text-slate-500">
                            {entry.charges > 0 ? `₹${entry.charges.toFixed(1)}` : '—'}
                          </td>
                          <td
                            className={`py-2 px-3 text-right font-bold ${
                              entry.netPnl === undefined
                                ? 'text-slate-400 font-normal'
                                : entry.netPnl >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {entry.netPnl === undefined
                              ? '—'
                              : `${entry.netPnl >= 0 ? '+' : '-'}₹${formatPrice(Math.abs(entry.netPnl))}`}
                          </td>
                          <td className="py-2 px-3 font-sans text-slate-600 dark:text-slate-300">
                            {entry.note || '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )
            ) : account.closedTrades.length === 0 ? (
              <div className="py-12 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
                Completed round-trip trades and net P&amp;L after charges will be logged here.
              </div>
            ) : (
              <table className="w-full text-xs border-collapse font-mono tabular-nums">
                <thead className="sticky top-0 bg-slate-100 dark:bg-[#131B2A] text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800 font-sans">
                  <tr>
                    <th className="py-2 px-3 text-left font-semibold">Closed</th>
                    <th className="py-2 px-3 text-left font-semibold">Contract</th>
                    <th className="py-2 px-3 text-left font-semibold">Dir</th>
                    <th className="py-2 px-3 text-right font-semibold">Qty</th>
                    <th className="py-2 px-3 text-right font-semibold">Entry</th>
                    <th className="py-2 px-3 text-right font-semibold">Exit</th>
                    <th className="py-2 px-3 text-right font-semibold">Charges</th>
                    <th className="py-2 px-3 text-right font-semibold">Net P&amp;L</th>
                    <th className="py-2 px-3 text-left font-semibold">Exit Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800/60">
                  {account.closedTrades.map((t) => (
                    <tr key={t.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2 px-3 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {new Date(t.closedAt).toLocaleTimeString('en-IN', { hour12: false })}
                      </td>
                      <td className="py-2 px-3 font-semibold text-slate-900 dark:text-slate-100">
                        {t.tsym}
                      </td>
                      <td className="py-2 px-3 font-sans text-slate-600 dark:text-slate-300">
                        {t.side === 'BUY' ? 'Long' : 'Short'}
                      </td>
                      <td className="py-2 px-3 text-right">{t.qty}</td>
                      <td className="py-2 px-3 text-right">₹{t.entryPrice.toFixed(2)}</td>
                      <td className="py-2 px-3 text-right">₹{t.exitPrice.toFixed(2)}</td>
                      <td className="py-2 px-3 text-right text-slate-500">₹{t.charges.toFixed(1)}</td>
                      <td
                        className={`py-2 px-3 text-right font-bold ${
                          t.netPnl >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {t.netPnl >= 0 ? '+' : '-'}₹{formatPrice(Math.abs(t.netPnl))}
                      </td>
                      <td className="py-2 px-3 font-sans text-slate-600 dark:text-slate-300">
                        {t.exitReason}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {/* TAB 4: EQUITY CURVE & PERFORMANCE STATS */}
        {dockSectionOpen && portfolioTab === 'analytics' && (
          <div className="p-4 grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
            <div className="lg:col-span-8">
              <div className="flex items-center justify-between text-xs mb-2">
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  Account Equity Curve
                </span>
                <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  Start ₹{account.startingCapital.toLocaleString('en-IN')} → Now ₹
                  {Math.round(summary.currentEquity).toLocaleString('en-IN')}
                </span>
              </div>
              <svg viewBox={`0 0 ${eqPoints.w} ${eqPoints.h}`} className="w-full h-44">
                <line
                  x1={eqPoints.padX}
                  x2={eqPoints.w - eqPoints.padX}
                  y1={eqPoints.baseY}
                  y2={eqPoints.baseY}
                  className="stroke-slate-300 dark:stroke-slate-700"
                  strokeDasharray="4 4"
                  strokeWidth="1"
                />
                <polyline
                  fill="none"
                  stroke={summary.netPnl >= 0 ? '#10B981' : '#F43F5E'}
                  strokeWidth="2.5"
                  points={eqPoints.coords}
                />
              </svg>
            </div>

            <div className="lg:col-span-4 space-y-2.5 text-xs font-mono tabular-nums border-t lg:border-t-0 lg:border-l border-slate-200 dark:border-slate-800 pt-3 lg:pt-0 lg:pl-4">
              <div className="flex justify-between">
                <span className="font-sans text-slate-500 dark:text-slate-400">Current Equity</span>
                <span className="font-bold text-slate-900 dark:text-slate-100">
                  ₹{formatPrice(summary.currentEquity)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="font-sans text-slate-500 dark:text-slate-400">Win Rate</span>
                <span className="font-semibold">
                  {summary.totalClosed > 0 ? `${summary.winRate.toFixed(1)}%` : '--'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="font-sans text-slate-500 dark:text-slate-400">Profit Factor</span>
                <span className="font-semibold">
                  {summary.totalClosed > 0 ? summary.profitFactor.toFixed(2) : '--'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="font-sans text-slate-500 dark:text-slate-400">Max Drawdown</span>
                <span className="text-rose-600 dark:text-rose-400 font-semibold">
                  ₹{formatPrice(summary.maxDrawdown)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="font-sans text-slate-500 dark:text-slate-400">Total Est. Charges</span>
                <span>₹{formatPrice(summary.totalCharges)}</span>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
