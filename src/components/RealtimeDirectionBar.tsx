import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Loader2,
  Minus,
  RefreshCw,
  ScanSearch,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { formatPrice } from '../lib/formatters.ts';
import {
  INDEX_CONFIGS,
  type AiCandidateContract,
  type AiMarketScanResponse,
  type DataMode,
  type IndexSymbol,
  type OiAnomalyEvent,
  type OptionChainRow,
  type SupportResistanceResponse,
  type TickUpdate,
} from '../types/market.ts';
import type { PaperContract, PaperSide } from '../types/paper.ts';

interface RealtimeDirectionBarProps {
  symbol: IndexSymbol;
  dataMode: DataMode;
  expiryLabel: string;
  lotSize: number;
  spot: number;
  spotPrevClose: number;
  atmStrike: number;
  pcr: number;
  marketBias: 'Bullish' | 'Bearish' | 'Neutral-Range';
  rows: OptionChainRow[];
  liveTicks: Record<string, TickUpdate>;
  anomalies: OiAnomalyEvent[];
  supportResistance: SupportResistanceResponse | null;
  onPaperTrade: (contract: PaperContract, side: PaperSide) => void;
  onAskAiDirectionForScan?: (scan: AiMarketScanResponse) => void;
}

interface RealtimeFactor {
  label: string;
  value: string;
  side: 'BULL' | 'BEAR' | 'NEUTRAL';
}

export function RealtimeDirectionBar({
  symbol,
  dataMode,
  expiryLabel,
  lotSize,
  spot,
  spotPrevClose,
  atmStrike,
  pcr,
  marketBias,
  rows,
  liveTicks,
  anomalies,
  supportResistance,
  onPaperTrade,
  onAskAiDirectionForScan,
}: RealtimeDirectionBarProps) {
  const cfg = INDEX_CONFIGS[symbol];
  const [expanded, setExpanded] = useState(false);
  const [scanResult, setScanResult] = useState<AiMarketScanResponse | null>(null);
  const [scanLoading, setScanLoading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const scanSeqRef = useRef(0);

  // Clear stale AI scan when switching symbol
  useEffect(() => {
    scanSeqRef.current += 1;
    setScanResult(null);
    setScanError(null);
    setScanLoading(false);
  }, [symbol]);

  // Compute instant real-time Bull vs Bear balance directly from live ticks, OI flow, MTF trends & anomalies
  const realtime = useMemo(() => {
    const spotChgPct =
      spotPrevClose > 0 && spot > 0 ? ((spot - spotPrevClose) / spotPrevClose) * 100 : 0;

    let netPeOiChg = 0;
    let netCeOiChg = 0;
    for (const r of rows) {
      if (r.CE) netCeOiChg += r.CE.oiChg || 0;
      if (r.PE) netPeOiChg += r.PE.oiChg || 0;
    }
    const netPutMinusCallOi = netPeOiChg - netCeOiChg;

    const tfList = supportResistance?.timeframeSummaries ?? [];
    let bullTfs = 0;
    let bearTfs = 0;
    for (const tf of tfList) {
      if (tf.trend === 'Uptrend') bullTfs += 1;
      else if (tf.trend === 'Downtrend') bearTfs += 1;
    }

    const symAnoms = anomalies.filter((a) => a.symbol === symbol).slice(0, 6);
    let bullAnoms = 0;
    let bearAnoms = 0;
    for (const a of symAnoms) {
      if (a.implication === 'Bullish') bullAnoms += 1;
      else if (a.implication === 'Bearish') bearAnoms += 1;
    }

    // Weighted directional score in [-100, +100]
    let score = 0;
    // 1. Live Spot Move (max ±30)
    score += Math.max(-30, Math.min(30, spotChgPct * 26));
    // 2. Live PCR (max ±22)
    if (pcr > 0) {
      score += Math.max(-22, Math.min(22, (pcr - 1.0) * 55));
    }
    // 3. Live Net Put vs Call OI Writing (max ±20)
    const oiDenom = Math.abs(netPeOiChg) + Math.abs(netCeOiChg);
    if (oiDenom > 0) {
      score += Math.max(-20, Math.min(20, (netPutMinusCallOi / oiDenom) * 28));
    }
    // 4. Multi-Timeframe 5m/15m/1H/1D Trend Alignment (max ±20)
    if (tfList.length > 0) {
      score += ((bullTfs - bearTfs) / tfList.length) * 20;
    }
    // 5. Recent OI Anomalies (max ±8)
    if (symAnoms.length > 0) {
      score += ((bullAnoms - bearAnoms) / symAnoms.length) * 8;
    }

    const clamped = Math.max(-100, Math.min(100, score));
    const bullPct = Math.max(5, Math.min(95, Math.round(50 + clamped / 2)));
    const bearPct = 100 - bullPct;
    const direction: 'BULL' | 'BEAR' | 'NEUTRAL' =
      bullPct >= 57 ? 'BULL' : bearPct >= 57 ? 'BEAR' : 'NEUTRAL';

    const factors: RealtimeFactor[] = [
      {
        label: 'Spot',
        value: `${spotChgPct >= 0 ? '+' : ''}${spotChgPct.toFixed(2)}%`,
        side: spotChgPct >= 0.12 ? 'BULL' : spotChgPct <= -0.12 ? 'BEAR' : 'NEUTRAL',
      },
      {
        label: 'PCR',
        value: pcr > 0 ? pcr.toFixed(2) : '--',
        side: pcr >= 1.1 ? 'BULL' : pcr > 0 && pcr <= 0.88 ? 'BEAR' : 'NEUTRAL',
      },
      {
        label: 'OI Flow',
        value:
          oiDenom === 0
            ? 'Flat'
            : netPutMinusCallOi > 0
              ? 'Put Writing'
              : netPutMinusCallOi < 0
                ? 'Call Writing'
                : 'Balanced',
        side:
          oiDenom === 0
            ? 'NEUTRAL'
            : netPutMinusCallOi > oiDenom * 0.08
              ? 'BULL'
              : netPutMinusCallOi < -oiDenom * 0.08
                ? 'BEAR'
                : 'NEUTRAL',
      },
      {
        label: 'MTF',
        value:
          tfList.length === 0
            ? '--'
            : bullTfs > bearTfs
              ? `${bullTfs}/${tfList.length} Up`
              : bearTfs > bullTfs
                ? `${bearTfs}/${tfList.length} Down`
                : 'Mixed',
        side: bullTfs > bearTfs ? 'BULL' : bearTfs > bullTfs ? 'BEAR' : 'NEUTRAL',
      },
      {
        label: 'Alerts',
        value:
          symAnoms.length === 0
            ? 'Quiet'
            : bullAnoms > bearAnoms
              ? `${bullAnoms} Bull`
              : bearAnoms > bullAnoms
                ? `${bearAnoms} Bear`
                : `${symAnoms.length} Mixed`,
        side: bullAnoms > bearAnoms ? 'BULL' : bearAnoms > bullAnoms ? 'BEAR' : 'NEUTRAL',
      },
    ];

    return {
      direction,
      bullPct,
      bearPct,
      spotChgPct,
      factors,
    };
  }, [spot, spotPrevClose, rows, pcr, supportResistance, anomalies, symbol]);

  // Near-ATM live option contracts for AI Scan strike selection
  const nearAtmCandidates = useMemo<AiCandidateContract[]>(() => {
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

  const handleRunAiScan = useCallback(
    async (forceRefresh = false) => {
      const seq = ++scanSeqRef.current;
      setExpanded(true);
      setScanLoading(true);
      setScanError(null);
      try {
        const resp = await fetch('/api/ai-scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            symbol,
            dataMode,
            spot,
            spotPrevClose,
            pcr,
            marketBias,
            realtimeBullPct: realtime.bullPct,
            realtimeDirection: realtime.direction,
            candidates: nearAtmCandidates,
            forceRefresh,
          }),
        });
        if (seq !== scanSeqRef.current) return;
        const data = (await resp.json()) as AiMarketScanResponse & { error?: string };
        if (!resp.ok) {
          setScanError(data.error || 'AI scan failed. Please try again.');
        } else {
          setScanResult(data);
        }
      } catch {
        if (seq !== scanSeqRef.current) return;
        setScanError('Network error running AI scan. Please try again.');
      } finally {
        if (seq === scanSeqRef.current) {
          setScanLoading(false);
        }
      }
    },
    [
      symbol,
      dataMode,
      spot,
      spotPrevClose,
      pcr,
      marketBias,
      realtime.bullPct,
      realtime.direction,
      nearAtmCandidates,
    ],
  );

  const dirStyles =
    realtime.direction === 'BULL'
      ? {
          badge:
            'bg-emerald-600 text-white dark:bg-emerald-500/20 dark:text-emerald-300 dark:border dark:border-emerald-500/40',
          label: 'BULL SIDE',
          icon: <TrendingUp className="w-3.5 h-3.5 shrink-0" />,
        }
      : realtime.direction === 'BEAR'
        ? {
            badge:
              'bg-rose-600 text-white dark:bg-rose-500/20 dark:text-rose-300 dark:border dark:border-rose-500/40',
            label: 'BEAR SIDE',
            icon: <TrendingDown className="w-3.5 h-3.5 shrink-0" />,
          }
        : {
            badge:
              'bg-amber-500 text-slate-950 dark:bg-amber-500/20 dark:text-amber-300 dark:border dark:border-amber-500/40',
            label: 'NEUTRAL',
            icon: <Minus className="w-3.5 h-3.5 shrink-0" />,
          };

  const formatScanTime = (ts: number) =>
    new Date(ts).toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });

  return (
    <section
      aria-label="Real-time Bull or Bear direction and AI Scan"
      className="bg-white dark:bg-[#0F1520] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden"
    >
      {/* TOP COMPACT REALTIME DIRECTION STRIP */}
      <div className="px-3.5 py-2 flex flex-wrap items-center justify-between gap-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            aria-label={expanded ? 'Collapse live direction and AI scan' : 'Expand live direction and AI scan'}
            className="p-0.5 -ml-0.5 rounded text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            {expanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
          </button>

          {/* Primary Real-Time Direction Callout */}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded font-bold tracking-tight text-xs whitespace-nowrap ${dirStyles.badge}`}
            title="Live real-time Bull vs Bear market side computed from Spot, PCR, Net OI writing, MTF trend, and OI alerts"
          >
            {dirStyles.icon}
            <span>{dirStyles.label}</span>
          </button>

          {/* Live Dual Bull/Bear Split Meter */}
          <div className="flex items-center gap-2 font-mono tabular-nums text-[11px]">
            <span className="font-semibold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
              Bull {realtime.bullPct}%
            </span>
            <div
              className="w-20 sm:w-24 h-2 rounded-full bg-rose-500/80 dark:bg-rose-500/60 overflow-hidden shrink-0"
              role="meter"
              aria-label="Real-time Bull vs Bear balance"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={realtime.bullPct}
            >
              <div
                className="h-full bg-emerald-500 transition-all duration-300"
                style={{ width: `${realtime.bullPct}%` }}
              />
            </div>
            <span className="font-semibold text-rose-700 dark:text-rose-400 whitespace-nowrap">
              Bear {realtime.bearPct}%
            </span>
          </div>

          {/* Crisp Inline Live Factor Summary (hidden on tiny screens, shown in drawer) */}
          <div className="hidden lg:flex items-center gap-2 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400 border-l border-slate-200 dark:border-slate-800 pl-2.5">
            {realtime.factors.slice(0, 4).map((f) => (
              <span key={f.label} className="whitespace-nowrap">
                <span className="font-sans text-slate-400 dark:text-slate-500">{f.label}</span>{' '}
                <strong
                  className={
                    f.side === 'BULL'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : f.side === 'BEAR'
                        ? 'text-rose-700 dark:text-rose-400'
                        : 'text-slate-700 dark:text-slate-300'
                  }
                >
                  {f.value}
                </strong>
              </span>
            ))}
          </div>
        </div>

        {/* Right Controls: AI Scan Status + Always-Visible AI Scan Button */}
        <div className="flex items-center gap-2 shrink-0">
          {scanResult && !scanLoading && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className={`hidden sm:inline-flex items-center gap-1.5 px-2 py-1 rounded border text-[11px] font-semibold whitespace-nowrap ${
                scanResult.direction === 'BULL'
                  ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/35 text-emerald-800 dark:text-emerald-300'
                  : scanResult.direction === 'BEAR'
                    ? 'border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/35 text-rose-800 dark:text-rose-300'
                    : 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/35 text-amber-800 dark:text-amber-300'
              }`}
              title="Click to inspect full AI Scan verdict"
            >
              <span>
                AI: {scanResult.direction}
                {scanResult.suggestedAction !== 'WAIT' && scanResult.suggestedStrike
                  ? ` · ${scanResult.suggestedAction} ${scanResult.suggestedStrike}`
                  : ` · ${scanResult.suggestedAction}`}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={() => handleRunAiScan(Boolean(scanResult))}
            disabled={scanLoading}
            title={`Run live AI directional scan on ${cfg.label} using spot trend, MTF S&R, PCR, and OI anomalies`}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-semibold transition-colors whitespace-nowrap shadow-xs"
          >
            {scanLoading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : scanResult ? (
              <RefreshCw className="w-3.5 h-3.5" />
            ) : (
              <ScanSearch className="w-3.5 h-3.5" />
            )}
            <span>{scanLoading ? 'Scanning...' : scanResult ? 'Re-scan AI' : 'AI Scan'}</span>
          </button>
        </div>
      </div>

      {/* EXPANDABLE LIVE FACTORS + AI SCAN VERDICT DRAWER */}
      {expanded && (
        <div className="border-t border-slate-200 dark:border-slate-800 px-3.5 py-3 bg-slate-50/70 dark:bg-[#0B0F17]/70 space-y-3 text-xs">
          {/* 5-Factor Live Score Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {realtime.factors.map((f) => (
              <div
                key={f.label}
                className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1520] flex items-center justify-between gap-2"
              >
                <span className="text-[11px] text-slate-500 dark:text-slate-400">{f.label}</span>
                <span
                  className={`font-mono tabular-nums text-[11px] font-semibold ${
                    f.side === 'BULL'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : f.side === 'BEAR'
                        ? 'text-rose-700 dark:text-rose-400'
                        : 'text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {f.value}
                </span>
              </div>
            ))}
          </div>

          {/* AI Scan Output Area */}
          {scanError && (
            <div className="px-3 py-2 rounded border border-rose-200 dark:border-rose-900/70 bg-rose-50/70 dark:bg-rose-950/30 flex flex-wrap items-center justify-between gap-2 text-rose-700 dark:text-rose-300">
              <span>{scanError}</span>
              <button
                type="button"
                onClick={() => handleRunAiScan(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white font-semibold"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Retry AI Scan</span>
              </button>
            </div>
          )}

          {scanLoading && (
            <div className="px-3 py-2.5 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1520] flex items-center gap-2 text-slate-600 dark:text-slate-300">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-500 shrink-0" />
              <span>
                AI scanning {cfg.label} live spot, 5m/15m/1H/1D verified S&amp;R, PCR ({pcr.toFixed(2)}), and OI anomalies...
              </span>
            </div>
          )}

          {!scanLoading && !scanError && !scanResult && (
            <div className="px-3 py-2.5 rounded border border-dashed border-slate-300 dark:border-slate-700 bg-white/60 dark:bg-[#0F1520]/60 flex flex-wrap items-center justify-between gap-2 text-slate-600 dark:text-slate-400">
              <span>
                Run <strong className="text-slate-900 dark:text-slate-200">AI Scan</strong> for a full Bull/Bear verdict with verified MTF S&amp;R entry trigger and invalidation level.
              </span>
              <button
                type="button"
                onClick={() => handleRunAiScan(false)}
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white font-semibold"
              >
                <ScanSearch className="w-3.5 h-3.5" />
                <span>Run AI Scan</span>
              </button>
            </div>
          )}

          {!scanLoading && !scanError && scanResult && (
            <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1520] space-y-2.5">
              {/* AI Verdict Top Row */}
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-bold text-[11px] ${
                      scanResult.direction === 'BULL'
                        ? 'bg-emerald-600 text-white dark:bg-emerald-500/20 dark:text-emerald-300'
                        : scanResult.direction === 'BEAR'
                          ? 'bg-rose-600 text-white dark:bg-rose-500/20 dark:text-rose-300'
                          : 'bg-amber-500 text-slate-950 dark:bg-amber-500/20 dark:text-amber-300'
                    }`}
                  >
                    <Sparkles className="w-3 h-3" />
                    <span>AI SCAN: {scanResult.direction}</span>
                  </span>
                  <span className="font-semibold text-slate-700 dark:text-slate-300">
                    {scanResult.strength}
                  </span>
                  <span className="text-slate-400" aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-sky-700 dark:text-sky-400 font-semibold">
                    {scanResult.confidencePct}% conf
                  </span>
                  <span className="text-slate-400" aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                    {formatScanTime(scanResult.scannedAt)}
                  </span>
                </div>

                {/* Actionable Paper Trade + Persistent Re-scan Buttons */}
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {scanResult.suggestedAction !== 'WAIT' &&
                    scanResult.suggestedStrike &&
                    scanResult.suggestedOptt &&
                    scanResult.suggestedTsym &&
                    scanResult.suggestedExch &&
                    scanResult.suggestedToken &&
                    scanResult.suggestedLtp && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            onPaperTrade(
                              {
                                symbol: scanResult.symbol,
                                exch: scanResult.suggestedExch!,
                                token: scanResult.suggestedToken!,
                                tsym: scanResult.suggestedTsym!,
                                strike: scanResult.suggestedStrike!,
                                optt: scanResult.suggestedOptt!,
                                expiryLabel,
                                lotSize,
                                ltp:
                                  liveTicks[`${scanResult.suggestedExch}|${scanResult.suggestedToken}`]?.lp ??
                                  scanResult.suggestedLtp!,
                              },
                              'BUY',
                            )
                          }
                          className={`px-2.5 py-1 rounded text-white text-xs font-semibold transition-colors whitespace-nowrap ${
                            scanResult.suggestedAction === 'BUY CE'
                              ? 'bg-emerald-600 hover:bg-emerald-500'
                              : 'bg-rose-600 hover:bg-rose-500'
                          }`}
                        >
                          Paper {scanResult.suggestedAction} {scanResult.suggestedStrike} @ ₹
                          {formatPrice(
                            liveTicks[`${scanResult.suggestedExch}|${scanResult.suggestedToken}`]?.lp ??
                              scanResult.suggestedLtp,
                          )}
                        </button>
                        {onAskAiDirectionForScan && (
                          <button
                            type="button"
                            onClick={() => onAskAiDirectionForScan(scanResult)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold whitespace-nowrap transition-colors"
                          >
                            <Sparkles className="w-3 h-3" />
                            <span>AI SL/Target Plan</span>
                          </button>
                        )}
                      </>
                    )}
                  <button
                    type="button"
                    onClick={() => handleRunAiScan(true)}
                    disabled={scanLoading}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium whitespace-nowrap transition-colors"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Re-scan AI</span>
                  </button>
                </div>
              </div>

              {/* Verdict Headline */}
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100 leading-snug">
                {scanResult.headline}
              </p>

              {/* Trigger & Invalidation Row */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="px-2.5 py-2 rounded bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800">
                  <div className="text-[11px] font-semibold text-sky-700 dark:text-sky-400">
                    Key Entry Trigger ({scanResult.suggestedAction})
                  </div>
                  <div className="mt-0.5 text-slate-800 dark:text-slate-200 leading-snug">
                    {scanResult.keyTrigger}
                  </div>
                </div>
                <div className="px-2.5 py-2 rounded bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800">
                  <div className="text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                    Bias Invalidation Level
                  </div>
                  <div className="mt-0.5 text-slate-800 dark:text-slate-200 leading-snug">
                    {scanResult.invalidationLevel}
                  </div>
                </div>
              </div>

              {/* Bull vs Bear Drivers */}
              {(scanResult.bullFactors.length > 0 || scanResult.bearFactors.length > 0) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div>
                    <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 mb-1">
                      Bullish Proof
                    </div>
                    <ul className="list-disc pl-4 space-y-0.5 text-slate-600 dark:text-slate-300">
                      {scanResult.bullFactors.length > 0 ? (
                        scanResult.bullFactors.map((f, i) => <li key={i}>{f}</li>)
                      ) : (
                        <li className="text-slate-400">No strong bullish drivers right now.</li>
                      )}
                    </ul>
                  </div>
                  <div>
                    <div className="text-[11px] font-semibold text-rose-700 dark:text-rose-400 mb-1">
                      Bearish Proof
                    </div>
                    <ul className="list-disc pl-4 space-y-0.5 text-slate-600 dark:text-slate-300">
                      {scanResult.bearFactors.length > 0 ? (
                        scanResult.bearFactors.map((f, i) => <li key={i}>{f}</li>)
                      ) : (
                        <li className="text-slate-400">No strong bearish drivers right now.</li>
                      )}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
