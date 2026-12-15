import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Bell,
  BellOff,
  ChevronDown,
  ChevronRight,
  Download,
  Info,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Trash2,
  Volume2,
} from 'lucide-react';
import { ALGO_CHIME_PRESETS, playAlgoTradeChime } from '../lib/alerts.ts';
import {
  ALGO_INTERVAL_PRESETS,
  buildAlgoScanLogsCsv,
  buildAlgoTradesCsv,
} from '../lib/algoTrader.ts';
import { formatPrice } from '../lib/formatters.ts';
import type {
  AlgoConfig,
  AlgoCycleLog,
  AlgoEngineState,
  AlgoTradeRecord,
} from '../types/algo.ts';
import {
  EQUITY_INDEX_SYMBOLS,
  INDEX_CONFIGS,
  MCX_PRIMARY_SYMBOLS,
  type ChartTarget,
  type IndexSymbol,
  type TickUpdate,
} from '../types/market.ts';
import type { PaperPosition } from '../types/paper.ts';
import { CollapsibleSection } from './CollapsibleSection.tsx';

interface AlgoTraderViewProps {
  state: AlgoEngineState;
  runningCycle: boolean;
  runningSymbol: IndexSymbol | null;
  lastError: string | null;
  liveTicks: Record<string, TickUpdate>;
  openPaperPositions: PaperPosition[];
  notificationPermission: NotificationPermission | 'unsupported';
  onToggleAlgoBrowserAlerts: () => void;
  onUpdateConfig: (patch: Partial<AlgoConfig>) => void;
  onToggleEnabled: () => void;
  onRunCycleNow: () => void;
  onExitPosition: (pos: PaperPosition) => void;
  onSelectChart: (target: ChartTarget) => void;
  onClearLogs: () => void;
}

const WATCHLIST_CHOICES: IndexSymbol[] = [
  ...EQUITY_INDEX_SYMBOLS,
  ...MCX_PRIMARY_SYMBOLS,
];

function formatDateTime(ts: number): string {
  return new Date(ts).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function formatCountdown(targetTs: number | null, nowMs: number): string {
  if (!targetTs) return '--';
  const diffSec = Math.max(0, Math.ceil((targetTs - nowMs) / 1000));
  const hrs = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  if (hrs > 0) return `${hrs}h ${String(mins).padStart(2, '0')}m`;
  if (mins > 0) return `${mins}m ${String(secs).padStart(2, '0')}s`;
  return `${secs}s`;
}

function formatShortTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function getDirectionTooltipInfo(log: AlgoCycleLog): {
  isRiskExit: boolean;
  riskExitLabel: string | null;
  tooltipText: string;
} {
  const inferredRiskLabel =
    log.exitTriggerType === 'Algo Time-Stop' ||
    log.exitTriggerType === 'Stop-Loss Hit' ||
    log.exitTriggerType === 'Target Hit'
      ? log.exitTriggerType
      : /Algo Time-Stop/i.test(log.actionTaken)
        ? 'Algo Time-Stop'
        : /Stop-Loss Hit/i.test(log.actionTaken)
          ? 'Stop-Loss Hit'
          : /Target Hit/i.test(log.actionTaken)
            ? 'Target Hit'
            : null;

  const isRiskExit = Boolean(inferredRiskLabel);

  if (log.directionNote && log.directionNote.trim().length > 0) {
    return {
      isRiskExit,
      riskExitLabel: inferredRiskLabel,
      tooltipText: log.directionNote.trim(),
    };
  }

  // Plain-English fallback for older stored logs created before directionNote was added
  const trendCheck = log.conditionsChecked.find((c) => /Spot & 3h Trend/i.test(c.name));
  const trendText = trendCheck ? `${trendCheck.value}` : `PCR ${log.pcr.toFixed(2)}`;
  const baseRead = `Script bias reads ${log.marketDirection} (${log.confidencePct}%) using live trend (${trendText}), EMA, intraday OI flow, and PCR ${log.pcr.toFixed(2)}.`;
  const tooltipText = isRiskExit
    ? `Risk-rule exit (${inferredRiskLabel}) is for trade protection only — it does not decide script direction. ${baseRead}`
    : baseRead;

  return {
    isRiskExit,
    riskExitLabel: inferredRiskLabel,
    tooltipText,
  };
}

function HoverTooltip({
  text,
  placement = 'below',
  children,
}: {
  text: string;
  placement?: 'below' | 'right';
  children: ReactNode;
}) {
  const posClasses =
    placement === 'right'
      ? 'left-full top-1/2 -translate-y-1/2 ml-2'
      : 'left-0 top-full mt-1.5';

  return (
    <span
      aria-label={text}
      className="relative group/tip inline-flex items-center gap-1 cursor-help"
    >
      {children}
      <span
        role="tooltip"
        className={`pointer-events-none opacity-0 invisible group-hover/tip:opacity-100 group-hover/tip:visible transition-opacity duration-150 absolute z-50 ${posClasses} w-72 max-w-[80vw] rounded-md border border-slate-700 bg-slate-900/95 px-2.5 py-2 text-[11px] font-sans font-normal leading-snug text-slate-100 shadow-lg text-left whitespace-normal`}
      >
        {text}
      </span>
    </span>
  );
}

function WatchlistMiniTrendCard({
  sym,
  logs,
  liveSpot,
}: {
  sym: IndexSymbol;
  logs: AlgoCycleLog[];
  liveSpot?: number;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const cfg = INDEX_CONFIGS[sym];

  // Chronological oldest -> newest (up to last 20 valid scans)
  const points = useMemo(
    () =>
      logs
        .filter((l) => l.symbol === sym && l.spot > 0 && !l.error)
        .slice(0, 20)
        .reverse(),
    [logs, sym],
  );

  const latest = points.length > 0 ? points[points.length - 1] : null;
  const prev = points.length >= 2 ? points[points.length - 2] : null;
  const activePoint =
    hoverIdx !== null && points[hoverIdx] ? points[hoverIdx] : latest;

  const displaySpot =
    hoverIdx !== null && activePoint
      ? activePoint.spot
      : liveSpot && liveSpot > 0
        ? liveSpot
        : latest?.spot ?? 0;

  const signalFlipped = Boolean(prev && latest && prev.marketDirection !== latest.marketDirection);
  const confDelta = prev && latest ? latest.confidencePct - prev.confidencePct : 0;
  const spotDelta = prev && latest ? latest.spot - prev.spot : 0;
  const spotDeltaPct = prev && latest && prev.spot > 0 ? (spotDelta / prev.spot) * 100 : 0;
  const notableMove =
    signalFlipped || Math.abs(confDelta) >= 5 || Math.abs(spotDeltaPct) >= 0.25;

  const dirColor = (dir?: 'BULL' | 'BEAR' | 'NEUTRAL') =>
    dir === 'BULL'
      ? 'text-emerald-600 dark:text-emerald-400'
      : dir === 'BEAR'
        ? 'text-rose-600 dark:text-rose-400'
        : 'text-amber-600 dark:text-amber-400';

  const dirStroke = (dir: 'BULL' | 'BEAR' | 'NEUTRAL') =>
    dir === 'BULL' ? '#16a34a' : dir === 'BEAR' ? '#dc2626' : '#d97706';

  const formatSignedSignal = (dir: 'BULL' | 'BEAR' | 'NEUTRAL', conf: number) =>
    dir === 'BULL' ? `BULL +${conf}%` : dir === 'BEAR' ? `BEAR -${conf}%` : `NEUTRAL ${conf}%`;

  // Compute SVG geometry (260x76: top 6..44 = spot curve, bottom 52..70 = signal confidence bars)
  const chartGeom = useMemo(() => {
    if (points.length === 0) return null;
    const w = 260;
    const padX = 8;
    const spots = points.map((p) => p.spot);
    const minS = Math.min(...spots);
    const maxS = Math.max(...spots);
    const rangeS = Math.max(maxS - minS, Math.max(1, minS * 0.0005));

    const coords = points.map((p, idx) => {
      const x =
        points.length === 1
          ? w / 2
          : padX + (idx / (points.length - 1)) * (w - padX * 2);
      const normY = (p.spot - minS) / rangeS;
      const y = 42 - normY * 34; // 8..42
      const barH = Math.max(4, Math.round((Math.min(100, Math.max(10, p.confidencePct)) / 100) * 18));
      return { x, y, barH, point: p };
    });

    const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
    const areaPath =
      coords.length > 1
        ? `${linePath} L${coords[coords.length - 1].x.toFixed(1)},45 L${coords[0].x.toFixed(1)},45 Z`
        : '';

    return { coords, linePath, areaPath, minS, maxS };
  }, [points]);

  return (
    <div
      className={`rounded-lg border p-3 transition-colors ${
        signalFlipped
          ? 'border-amber-400/80 dark:border-amber-500/70 bg-amber-50/35 dark:bg-amber-950/15'
          : notableMove
            ? 'border-sky-300/80 dark:border-sky-700/70 bg-white dark:bg-[#0F1520]'
            : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1520]'
      }`}
    >
      {/* Top Row: Symbol, Current Signal +%, and Spot Price */}
      <div className="flex items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-2 min-w-0">
          <span className="text-xs font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
            {cfg.shortLabel || sym}
          </span>
          {activePoint ? (
            (() => {
              const info = getDirectionTooltipInfo(activePoint);
              return (
                <HoverTooltip text={info.tooltipText}>
                  <span
                    className={`font-mono tabular-nums text-xs font-bold whitespace-nowrap border-b border-dotted border-current/40 ${dirColor(activePoint.marketDirection)}`}
                  >
                    {formatSignedSignal(activePoint.marketDirection, activePoint.confidencePct)}
                  </span>
                  {info.isRiskExit && (
                    <span className="text-[10px] font-semibold text-amber-600 dark:text-amber-400 whitespace-nowrap">
                      · Risk Exit
                    </span>
                  )}
                </HoverTooltip>
              );
            })()
          ) : (
            <span className="text-[11px] text-slate-400">Awaiting scan</span>
          )}
        </div>

        <div className="font-mono tabular-nums text-xs font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
          {displaySpot > 0 ? `₹${formatPrice(displaySpot)}` : '--'}
          {activePoint?.spotDayPct !== undefined && (
            <span
              className={`ml-1.5 text-[11px] font-medium ${
                activePoint.spotDayPct >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {activePoint.spotDayPct >= 0 ? '+' : ''}
              {activePoint.spotDayPct.toFixed(2)}%
            </span>
          )}
        </div>
      </div>

      {/* Change Highlight Row (compares latest scan vs previous scan) */}
      <div className="mt-1 min-h-[16px] flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] font-mono tabular-nums">
        {prev && latest ? (
          <>
            <span
              className={
                signalFlipped
                  ? 'font-sans font-semibold text-amber-700 dark:text-amber-300'
                  : confDelta !== 0
                    ? confDelta > 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                    : 'text-slate-500 dark:text-slate-400'
              }
            >
              {signalFlipped
                ? `Signal changed: ${prev.marketDirection} → ${latest.marketDirection}`
                : confDelta !== 0
                  ? `Signal ${confDelta > 0 ? '+' : ''}${confDelta}% vs prev`
                  : `Signal steady (${latest.marketDirection})`}
            </span>
            <span
              className={
                Math.abs(spotDeltaPct) >= 0.01
                  ? spotDelta >= 0
                    ? 'font-semibold text-emerald-600 dark:text-emerald-400'
                    : 'font-semibold text-rose-600 dark:text-rose-400'
                  : 'text-slate-500 dark:text-slate-400'
              }
            >
              {spotDelta >= 0 ? '+' : ''}₹{Math.abs(spotDelta).toFixed(1)} ({spotDeltaPct >= 0 ? '+' : ''}
              {spotDeltaPct.toFixed(2)}%)
            </span>
          </>
        ) : latest ? (
          <span className="font-sans text-slate-500 dark:text-slate-400">
            1 scan logged · next scan highlights changes
          </span>
        ) : (
          <span className="font-sans text-slate-400 dark:text-slate-500">
            Run Scan Now to start plotting signal &amp; spot trend
          </span>
        )}
      </div>

      {/* Mini Dual-Track SVG Trend (Spot Line + Signal Direction/Confidence Bars) */}
      <div className="mt-2">
        {chartGeom ? (
          <svg
            viewBox="0 0 260 74"
            className="w-full h-[74px] overflow-visible select-none"
            role="img"
            aria-label={`${cfg.shortLabel || sym} spot and signal trend across ${points.length} scans`}
            onMouseLeave={() => setHoverIdx(null)}
          >
            {/* Subtle separator between spot line and signal bar strip */}
            <line
              x1="4"
              y1="47"
              x2="256"
              y2="47"
              stroke="currentColor"
              className="text-slate-200 dark:text-slate-800"
              strokeWidth="1"
            />
            {chartGeom.areaPath && (
              <path d={chartGeom.areaPath} fill="#0ea5e9" fillOpacity="0.10" />
            )}
            {chartGeom.coords.length > 1 && (
              <path
                d={chartGeom.linePath}
                fill="none"
                stroke="#0284c7"
                strokeWidth="1.6"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            )}

            {chartGeom.coords.map((c, idx) => {
              const color = dirStroke(c.point.marketDirection);
              const isLatest = idx === chartGeom.coords.length - 1;
              const isHovered = hoverIdx === idx;
              const barW = Math.max(4, Math.min(10, Math.floor(200 / Math.max(4, chartGeom.coords.length)) - 2));
              return (
                <g
                  key={c.point.id}
                  onMouseEnter={() => setHoverIdx(idx)}
                  className="cursor-pointer"
                >
                  {/* Invisible wider hover hit column */}
                  <rect
                    x={c.x - Math.max(6, barW)}
                    y={0}
                    width={Math.max(12, barW * 2)}
                    height={74}
                    fill="transparent"
                  />
                  {/* Spot point dot colored by BULL / BEAR / NEUTRAL */}
                  <circle
                    cx={c.x}
                    cy={c.y}
                    r={isHovered ? 4 : isLatest ? 3.2 : 2.3}
                    fill={color}
                    stroke={isLatest && signalFlipped ? '#f59e0b' : 'none'}
                    strokeWidth={isLatest && signalFlipped ? 2 : 0}
                  />
                  {/* Signal confidence bar along bottom strip */}
                  <rect
                    x={c.x - barW / 2}
                    y={70 - c.barH}
                    width={barW}
                    height={c.barH}
                    rx={1.5}
                    fill={color}
                    fillOpacity={isHovered || isLatest ? 0.95 : 0.6}
                  />
                </g>
              );
            })}
          </svg>
        ) : (
          <div className="h-[74px] rounded border border-dashed border-slate-200 dark:border-slate-800 flex items-center justify-center text-[11px] text-slate-400 dark:text-slate-500">
            No scan points yet
          </div>
        )}
      </div>

      {/* Compact Footer Axis / Hover Readout */}
      {points.length > 0 && (
        <div className="mt-1 flex items-center justify-between text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
          <span>{formatShortTime(points[0].timestamp)}</span>
          {activePoint && (
            (() => {
              const info = getDirectionTooltipInfo(activePoint);
              return (
                <span className="truncate px-1.5 text-slate-600 dark:text-slate-300" title={info.tooltipText}>
                  {hoverIdx !== null
                    ? `${formatShortTime(activePoint.timestamp)} · ${activePoint.marketDirection} ${activePoint.confidencePct}%${info.isRiskExit ? ` (${info.riskExitLabel})` : ''} · PCR ${activePoint.pcr.toFixed(2)}`
                    : `${points.length} scans · PCR ${activePoint.pcr.toFixed(2)}${activePoint.dteDays !== undefined ? ` · ${activePoint.dteDays.toFixed(1)}d` : ''}`}
                </span>
              );
            })()
          )}
          <span>{formatShortTime(points[points.length - 1].timestamp)}</span>
        </div>
      )}
    </div>
  );
}

export function AlgoTraderView({
  state,
  runningCycle,
  runningSymbol,
  lastError,
  liveTicks,
  openPaperPositions,
  notificationPermission,
  onToggleAlgoBrowserAlerts,
  onUpdateConfig,
  onToggleEnabled,
  onRunCycleNow,
  onExitPosition,
  onSelectChart,
  onClearLogs,
}: AlgoTraderViewProps) {
  const { config, trades, cycleLogs, lastCycleAt, nextCycleAt, totalCyclesRun } = state;

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [settingsOpen, setSettingsOpen] = useState(true);
  const [tradesOpen, setTradesOpen] = useState(true);
  const [cyclesOpen, setCyclesOpen] = useState(true);

  const [tradeFilter, setTradeFilter] = useState<'all' | 'open' | 'closed'>('all');
  const [cycleFilter, setCycleFilter] = useState<'all' | 'acted' | 'wait'>('all');
  const [expandedTradeIds, setExpandedTradeIds] = useState<Record<string, boolean>>({});
  const [expandedCycleIds, setExpandedCycleIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!config.enabled) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [config.enabled]);

  const stats = useMemo(() => {
    const openTrades = trades.filter((t) => t.status === 'OPEN');
    const closedTrades = trades.filter((t) => t.status === 'CLOSED');
    const realizedPnl = closedTrades.reduce((sum, t) => sum + (t.netPnlRs ?? 0), 0);
    let unrealizedPnl = 0;
    for (const tr of openTrades) {
      const ltp = liveTicks[tr.posKey]?.lp ?? tr.entryPrice;
      const diff = tr.side === 'BUY' ? ltp - tr.entryPrice : tr.entryPrice - ltp;
      unrealizedPnl += diff * tr.qty;
    }
    const wins = closedTrades.filter((t) => (t.netPnlRs ?? 0) > 0).length;
    const winRate = closedTrades.length > 0 ? (wins / closedTrades.length) * 100 : 0;
    return {
      openCount: openTrades.length,
      closedCount: closedTrades.length,
      realizedPnl,
      unrealizedPnl,
      totalPnl: realizedPnl + unrealizedPnl,
      winRate,
    };
  }, [trades, liveTicks]);

  const filteredTrades = useMemo(() => {
    if (tradeFilter === 'open') return trades.filter((t) => t.status === 'OPEN');
    if (tradeFilter === 'closed') return trades.filter((t) => t.status === 'CLOSED');
    return trades;
  }, [trades, tradeFilter]);

  const filteredCycles = useMemo(() => {
    if (cycleFilter === 'acted') return cycleLogs.filter((c) => c.acted);
    if (cycleFilter === 'wait') return cycleLogs.filter((c) => !c.acted);
    return cycleLogs;
  }, [cycleLogs, cycleFilter]);

  const toggleSymbol = (sym: IndexSymbol) => {
    const exists = config.symbols.includes(sym);
    if (exists) {
      if (config.symbols.length <= 1) return; // Always keep at least 1 symbol
      onUpdateConfig({ symbols: config.symbols.filter((s) => s !== sym) });
    } else {
      if (config.symbols.length >= 3) {
        onUpdateConfig({ symbols: [...config.symbols.slice(1), sym] });
      } else {
        onUpdateConfig({ symbols: [...config.symbols, sym] });
      }
    }
  };

  const handleExportCsv = () => {
    if (trades.length === 0) return;
    const csv = buildAlgoTradesCsv(trades);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kitepulse_algo_trades_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportScanLogsCsv = () => {
    if (filteredCycles.length === 0) return;
    const csv = buildAlgoScanLogsCsv(filteredCycles);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kitepulse_algo_scan_logs_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportScanLogsJson = () => {
    if (filteredCycles.length === 0) return;
    const blob = new Blob([JSON.stringify(filteredCycles, null, 2)], {
      type: 'application/json;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kitepulse_algo_scan_logs_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const toggleTradeExpand = (id: string) => {
    setExpandedTradeIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleCycleExpand = (id: string) => {
    setExpandedCycleIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const renderTradeLiveMetrics = (tr: AlgoTradeRecord) => {
    if (tr.status === 'CLOSED') {
      const pnl = tr.netPnlRs ?? 0;
      const pct = tr.netPnlPct ?? 0;
      return {
        price: tr.exitPrice ?? tr.entryPrice,
        pnl,
        pct,
        holdMin: tr.holdMinutes ?? 0,
      };
    }
    const ltp = liveTicks[tr.posKey]?.lp ?? tr.entryPrice;
    const gross = (tr.side === 'BUY' ? ltp - tr.entryPrice : tr.entryPrice - ltp) * tr.qty;
    const cap = tr.entryPrice * tr.qty;
    const pct = cap > 0 ? (gross / cap) * 100 : 0;
    const holdMin = Math.max(0, Math.round((nowMs - tr.entryAt) / 60_000));
    return { price: ltp, pnl: gross, pct, holdMin };
  };

  return (
    <div className="space-y-4">
      {/* PRIMARY ALGO COMMAND HEADER & 4-COLUMN SUMMARY */}
      <section className="bg-white dark:bg-[#0F1520] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              AI Algo F&amp;O Trader
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Scans live option chains, multi-timeframe verified S&amp;R, PCR &amp; OI flow every{' '}
              <span className="font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-200">
                {config.intervalMinutes}m
              </span>{' '}
              and executes simulated paper bracket trades with full entry &amp; exit logic logging.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onToggleEnabled}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                config.enabled
                  ? 'bg-amber-600 hover:bg-amber-500 text-white'
                  : 'bg-emerald-600 hover:bg-emerald-500 text-white'
              }`}
            >
              {config.enabled ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>{config.enabled ? 'Pause Algo' : 'Start Algo'}</span>
            </button>

            <button
              type="button"
              onClick={onRunCycleNow}
              disabled={runningCycle}
              title="Trigger an immediate AI condition scan and trade decision cycle right now"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white transition-colors whitespace-nowrap shrink-0"
            >
              {runningCycle ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              <span>
                {runningCycle
                  ? `Scanning ${runningSymbol || ''}...`
                  : 'Run Scan Now'}
              </span>
            </button>
          </div>
        </div>

        {/* 4-Column Tabular KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 sm:divide-x divide-slate-200/80 dark:divide-slate-800/80 font-mono tabular-nums text-xs">
          <div className="px-4 py-3">
            <div className="font-sans text-[11px] text-slate-500 dark:text-slate-400">
              Engine Schedule
            </div>
            <div className="mt-1 flex items-center gap-2">
              <span
                className={`font-sans text-sm font-bold ${
                  config.enabled
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {config.enabled ? 'Running' : 'Paused'}
              </span>
              <span className="text-slate-400" aria-hidden="true">·</span>
              <span className="text-slate-700 dark:text-slate-300">
                Every {config.intervalMinutes}m
              </span>
            </div>
            <div className="font-sans text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              {config.enabled
                ? `Next scan in ${formatCountdown(nextCycleAt, nowMs)}`
                : lastCycleAt
                  ? `Last run ${formatDateTime(lastCycleAt)}`
                  : 'Click Start Algo or Run Scan Now'}
            </div>
          </div>

          <div className="px-4 py-3">
            <div className="font-sans text-[11px] text-slate-500 dark:text-slate-400">
              Algo Active Positions
            </div>
            <div className="mt-1 text-sm font-bold text-slate-900 dark:text-slate-100">
              {stats.openCount}{' '}
              <span className="text-xs font-normal text-slate-500">
                / {config.maxOpenPositions} cap
              </span>
            </div>
            <div className="font-sans text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
              Watching: {config.symbols.join(', ')}
            </div>
          </div>

          <div className="px-4 py-3">
            <div className="font-sans text-[11px] text-slate-500 dark:text-slate-400">
              Algo Total P&amp;L (Realized + Open)
            </div>
            <div
              className={`mt-1 text-sm font-bold ${
                stats.totalPnl >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {stats.totalPnl >= 0 ? '+' : ''}₹{Math.round(stats.totalPnl).toLocaleString('en-IN')}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              Booked {stats.realizedPnl >= 0 ? '+' : ''}₹
              {Math.round(stats.realizedPnl).toLocaleString('en-IN')} · Live{' '}
              {stats.unrealizedPnl >= 0 ? '+' : ''}₹
              {Math.round(stats.unrealizedPnl).toLocaleString('en-IN')}
            </div>
          </div>

          <div className="px-4 py-3">
            <div className="font-sans text-[11px] text-slate-500 dark:text-slate-400">
              Cycles &amp; Win Rate
            </div>
            <div className="mt-1 text-sm font-bold text-slate-900 dark:text-slate-100">
              {totalCyclesRun}{' '}
              <span className="font-sans text-xs font-normal text-slate-500">scans</span>
              <span className="mx-1.5 text-slate-400" aria-hidden="true">·</span>
              <span className="text-sky-600 dark:text-sky-400">
                {stats.closedCount > 0 ? `${stats.winRate.toFixed(0)}%` : '--'}
              </span>
            </div>
            <div className="font-sans text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              {stats.closedCount} closed · {trades.length} total trades logged
            </div>
          </div>
        </div>

        {lastError && (
          <div className="px-4 py-2.5 border-t border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-3">
            <span>Last scan error: {lastError}</span>
            <button
              type="button"
              onClick={onRunCycleNow}
              disabled={runningCycle}
              className="font-semibold underline whitespace-nowrap"
            >
              Retry Scan
            </button>
          </div>
        )}
      </section>

      {/* ACTIVE WATCHLIST SIGNAL & SPOT MINI TREND STRIP */}
      {config.symbols.length > 0 && (
        <section aria-label="Active watchlist signal and spot trends" className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-xs">
            <h3 className="font-semibold text-slate-800 dark:text-slate-200">
              Active Watchlist Signal &amp; Price Trend
            </h3>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Line: Spot price · Bars: Signal Bull / Bear / Neutral % · Highlights shifts vs prior scan
            </div>
          </div>
          <div
            className={`grid gap-3 ${
              config.symbols.length === 1
                ? 'grid-cols-1'
                : config.symbols.length === 2
                  ? 'grid-cols-1 md:grid-cols-2'
                  : 'grid-cols-1 md:grid-cols-3'
            }`}
          >
            {config.symbols.map((sym) => {
              const c = INDEX_CONFIGS[sym];
              const liveSpot = liveTicks[`${c.spotExch}|${c.spotToken}`]?.lp;
              return (
                <WatchlistMiniTrendCard
                  key={sym}
                  sym={sym}
                  logs={cycleLogs}
                  liveSpot={liveSpot}
                />
              );
            })}
          </div>
        </section>
      )}

      {/* SECTION 1: COLLAPSIBLE SCHEDULE, WATCHLIST & RISK RULES */}
      <CollapsibleSection
        title="Schedule, Watchlist & Risk Rules"
        summary={
          <>
            <span>Every {config.intervalMinutes}m</span>
            <span className="text-slate-400" aria-hidden="true">·</span>
            <span>{config.lotsPerTrade}L/trade</span>
            <span className="text-slate-400" aria-hidden="true">·</span>
            <span>SL {config.maxSlPct}% / TGT {config.targetPct}%</span>
            <span className="text-slate-400" aria-hidden="true">·</span>
            <span>Min Conf {config.minConfidencePct}%</span>
          </>
        }
        open={settingsOpen}
        onToggle={() => setSettingsOpen((v) => !v)}
        bodyClassName="p-4 space-y-4 text-xs"
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Variable Scan Cadence */}
          <div className="lg:col-span-5 space-y-2">
            <label
              htmlFor="algo-interval-input"
              className="block font-semibold text-slate-800 dark:text-slate-200"
            >
              Scan Interval (Variable, minutes)
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center p-0.5 bg-slate-100 dark:bg-[#090D14] border border-slate-200 dark:border-slate-800 rounded-md">
                {ALGO_INTERVAL_PRESETS.map((mins) => (
                  <button
                    key={mins}
                    type="button"
                    onClick={() => onUpdateConfig({ intervalMinutes: mins })}
                    className={`px-2.5 py-1 text-xs font-mono font-semibold rounded whitespace-nowrap shrink-0 transition-colors ${
                      config.intervalMinutes === mins
                        ? 'bg-slate-900 text-white dark:bg-sky-600 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {mins}m
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  id="algo-interval-input"
                  type="number"
                  min={1}
                  max={240}
                  value={config.intervalMinutes}
                  onChange={(e) => {
                    const val = Math.max(1, Math.min(240, Math.round(Number(e.target.value) || 1)));
                    onUpdateConfig({ intervalMinutes: val });
                  }}
                  className="w-16 px-2 py-1 font-mono tabular-nums bg-slate-50 dark:bg-[#090D14] border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
                />
                <span className="text-slate-500 dark:text-slate-400">min</span>
              </div>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Default is 30 minutes. Change anytime (1–240 min) and the live timer reschedules immediately.
            </p>
          </div>

          {/* Multi-Symbol Watchlist */}
          <div className="lg:col-span-7 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                Active F&amp;O / MCX Watchlist (pick 1–3 symbols)
              </span>
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                {config.symbols.length}/3 selected
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {WATCHLIST_CHOICES.map((sym) => {
                const selected = config.symbols.includes(sym);
                const c = INDEX_CONFIGS[sym];
                return (
                  <button
                    key={sym}
                    type="button"
                    onClick={() => toggleSymbol(sym)}
                    className={`px-2.5 py-1 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                      selected
                        ? c.segment === 'MCX'
                          ? 'bg-amber-600 border-amber-600 text-white'
                          : 'bg-slate-900 border-slate-900 text-white dark:bg-sky-600 dark:border-sky-500'
                        : 'bg-white dark:bg-[#090D14] border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {c.shortLabel || sym}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Numeric Risk Parameters & Auto-Execution Toggles */}
        <div className="pt-3 border-t border-slate-200/80 dark:border-slate-800/80 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 font-mono tabular-nums">
          <label className="space-y-1">
            <span className="block font-sans text-[11px] text-slate-500 dark:text-slate-400">
              Lots / Trade
            </span>
            <input
              type="number"
              min={1}
              max={25}
              value={config.lotsPerTrade}
              onChange={(e) =>
                onUpdateConfig({
                  lotsPerTrade: Math.max(1, Math.min(25, Math.round(Number(e.target.value) || 1))),
                })
              }
              className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-[#090D14] border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
            />
          </label>

          <label className="space-y-1">
            <span className="block font-sans text-[11px] text-slate-500 dark:text-slate-400">
              Max Open Trades
            </span>
            <input
              type="number"
              min={1}
              max={6}
              value={config.maxOpenPositions}
              onChange={(e) =>
                onUpdateConfig({
                  maxOpenPositions: Math.max(1, Math.min(6, Math.round(Number(e.target.value) || 1))),
                })
              }
              className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-[#090D14] border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
            />
          </label>

          <label className="space-y-1">
            <span className="block font-sans text-[11px] text-slate-500 dark:text-slate-400">
              Min Confidence %
            </span>
            <input
              type="number"
              min={50}
              max={90}
              value={config.minConfidencePct}
              onChange={(e) =>
                onUpdateConfig({
                  minConfidencePct: Math.max(50, Math.min(90, Math.round(Number(e.target.value) || 65))),
                })
              }
              className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-[#090D14] border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
            />
          </label>

          <label className="space-y-1">
            <span className="block font-sans text-[11px] text-slate-500 dark:text-slate-400">
              Max Stop-Loss %
            </span>
            <input
              type="number"
              min={6}
              max={25}
              value={config.maxSlPct}
              onChange={(e) =>
                onUpdateConfig({
                  maxSlPct: Math.max(6, Math.min(25, Math.round(Number(e.target.value) || 15))),
                })
              }
              className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-[#090D14] border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
            />
          </label>

          <label className="space-y-1">
            <span className="block font-sans text-[11px] text-slate-500 dark:text-slate-400">
              Profit Target %
            </span>
            <input
              type="number"
              min={12}
              max={60}
              value={config.targetPct}
              onChange={(e) =>
                onUpdateConfig({
                  targetPct: Math.max(12, Math.min(60, Math.round(Number(e.target.value) || 28))),
                })
              }
              className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-[#090D14] border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
            />
          </label>

          <label className="space-y-1">
            <span className="block font-sans text-[11px] text-slate-500 dark:text-slate-400">
              Time-Stop (min)
            </span>
            <input
              type="number"
              min={15}
              max={360}
              value={config.maxHoldMinutes}
              onChange={(e) =>
                onUpdateConfig({
                  maxHoldMinutes: Math.max(15, Math.min(360, Math.round(Number(e.target.value) || 90))),
                })
              }
              className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-[#090D14] border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-5 pt-1 text-xs">
          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={config.allowAutoEntry}
              onChange={(e) => onUpdateConfig({ allowAutoEntry: e.target.checked })}
              className="rounded border-slate-300 dark:border-slate-700 text-sky-600 focus:ring-sky-500"
            />
            <span className="font-medium text-slate-700 dark:text-slate-300">
              Auto-Enter Paper Trades when conditions pass
            </span>
          </label>

          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={config.allowAutoExit}
              onChange={(e) => onUpdateConfig({ allowAutoExit: e.target.checked })}
              className="rounded border-slate-300 dark:border-slate-700 text-sky-600 focus:ring-sky-500"
            />
            <span className="font-medium text-slate-700 dark:text-slate-300">
              Auto-Exit on AI reversal or Time-Stop
            </span>
          </label>

          <label
            className="inline-flex items-center gap-2 cursor-pointer select-none"
            title="Never skips trades when DTE < 2 — automatically selects the next expiry (>= 2 DTE) option contract instead"
          >
            <input
              type="checkbox"
              checked={config.rollExpiryUnder2Dte}
              onChange={(e) => onUpdateConfig({ rollExpiryUnder2Dte: e.target.checked })}
              className="rounded border-slate-300 dark:border-slate-700 text-sky-600 focus:ring-sky-500"
            />
            <span className="font-medium text-slate-700 dark:text-slate-300">
              Use next expiry option when DTE &lt; 2
            </span>
          </label>
        </div>

        {/* Variable Chime & Desktop Notification Controls for Algo Entry / Exit */}
        <div className="pt-3 border-t border-slate-200/80 dark:border-slate-800/80 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5">
              <Volume2 className="w-3.5 h-3.5 text-slate-500" />
              <span>Algo Entry &amp; Exit Chime / Notifications</span>
            </span>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={config.chimePreset === 'off'}
                onClick={() => playAlgoTradeChime('entry', config.chimePreset, config.chimeVolume)}
                className="px-2.5 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 text-emerald-700 dark:text-emerald-400 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
              >
                Test Entry
              </button>
              <button
                type="button"
                disabled={config.chimePreset === 'off'}
                onClick={() => playAlgoTradeChime('exit_profit', config.chimePreset, config.chimeVolume)}
                className="px-2.5 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 text-sky-700 dark:text-sky-400 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
              >
                Test Profit Exit
              </button>
              <button
                type="button"
                disabled={config.chimePreset === 'off'}
                onClick={() => playAlgoTradeChime('exit_loss', config.chimePreset, config.chimeVolume)}
                className="px-2.5 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 text-rose-700 dark:text-rose-400 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
              >
                Test SL Exit
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Chime Tone Selector */}
            <div className="flex flex-wrap items-center p-0.5 bg-slate-100 dark:bg-[#090D14] border border-slate-200 dark:border-slate-800 rounded-md">
              {ALGO_CHIME_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  title={p.description}
                  onClick={() => {
                    onUpdateConfig({ chimePreset: p.id });
                    if (p.id !== 'off') {
                      playAlgoTradeChime('entry', p.id, config.chimeVolume);
                    }
                  }}
                  className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap shrink-0 transition-colors ${
                    config.chimePreset === p.id
                      ? 'bg-slate-900 text-white dark:bg-sky-600 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {/* Volume Level */}
            <div className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400">
              <span>Vol</span>
              <div className="flex items-center p-0.5 bg-slate-100 dark:bg-[#090D14] border border-slate-200 dark:border-slate-800 rounded-md">
                {(
                  [
                    { label: 'Low', val: 0.25 },
                    { label: 'Med', val: 0.6 },
                    { label: 'High', val: 1.0 },
                  ] as const
                ).map((lvl) => (
                  <button
                    key={lvl.label}
                    type="button"
                    onClick={() => {
                      onUpdateConfig({ chimeVolume: lvl.val });
                      if (config.chimePreset !== 'off') {
                        playAlgoTradeChime('entry', config.chimePreset, lvl.val);
                      }
                    }}
                    className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors ${
                      Math.abs(config.chimeVolume - lvl.val) < 0.15
                        ? 'bg-slate-900 text-white dark:bg-sky-600 dark:text-white'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {lvl.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Entry / Exit Trigger Scope + Desktop Notification Toggle */}
            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={config.notifyOnEntry}
                onChange={(e) => onUpdateConfig({ notifyOnEntry: e.target.checked })}
                className="rounded border-slate-300 dark:border-slate-700 text-sky-600 focus:ring-sky-500"
              />
              <span className="text-slate-700 dark:text-slate-300">On Entry</span>
            </label>

            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={config.notifyOnExit}
                onChange={(e) => onUpdateConfig({ notifyOnExit: e.target.checked })}
                className="rounded border-slate-300 dark:border-slate-700 text-sky-600 focus:ring-sky-500"
              />
              <span className="text-slate-700 dark:text-slate-300">On Exit / SL / TGT</span>
            </label>

            <button
              type="button"
              onClick={onToggleAlgoBrowserAlerts}
              disabled={notificationPermission === 'unsupported'}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                config.browserNotifyAlgo && notificationPermission === 'granted'
                  ? 'border-sky-500/60 bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
              title="Send native desktop notifications on Algo entries and exits"
            >
              {config.browserNotifyAlgo && notificationPermission === 'granted' ? (
                <Bell className="w-3.5 h-3.5" />
              ) : (
                <BellOff className="w-3.5 h-3.5" />
              )}
              <span>
                {notificationPermission === 'denied'
                  ? 'Desktop Blocked'
                  : config.browserNotifyAlgo && notificationPermission === 'granted'
                    ? 'Desktop Alerts On'
                    : 'Desktop Alerts'}
              </span>
            </button>
          </div>
        </div>
      </CollapsibleSection>

      {/* SECTION 2: ENTRY–EXIT TRADE LOG WITH FULL LOGIC OF EACH TRADE */}
      <CollapsibleSection
        title="Algo Entry–Exit Trade Log"
        summary={
          <>
            <span>{stats.openCount} Open</span>
            <span className="text-slate-400" aria-hidden="true">·</span>
            <span>{stats.closedCount} Closed</span>
          </>
        }
        open={tradesOpen}
        onToggle={() => setTradesOpen((v) => !v)}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center p-0.5 bg-slate-100 dark:bg-[#090D14] border border-slate-200 dark:border-slate-800 rounded-md">
              {(['all', 'open', 'closed'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setTradeFilter(tab)}
                  className={`px-2.5 py-1 text-xs font-semibold capitalize rounded whitespace-nowrap shrink-0 transition-colors ${
                    tradeFilter === tab
                      ? 'bg-slate-900 text-white dark:bg-sky-600 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>

            {trades.length > 0 && (
              <button
                type="button"
                onClick={handleExportCsv}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export CSV</span>
              </button>
            )}

            {(trades.length > 0 || cycleLogs.length > 0) && (
              <button
                type="button"
                onClick={onClearLogs}
                title="Erase Algo trade and scan cycle history (does not close open paper positions)"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 whitespace-nowrap shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear Log</span>
              </button>
            )}
          </div>
        }
      >
        {filteredTrades.length === 0 ? (
          <div className="px-6 py-10 text-center space-y-2.5">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              No Algo F&amp;O trades logged yet
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              Start the Algo scheduler or click Run Scan Now. Every entry and exit executed by the AI will be recorded here with its exact entry thesis, exit trigger, and realized P&amp;L.
            </p>
            <button
              type="button"
              onClick={onRunCycleNow}
              disabled={runningCycle}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white transition-colors"
            >
              {runningCycle ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              <span>Run First AI Scan</span>
            </button>
          </div>
        ) : (
          <div className="divide-y divide-slate-200/80 dark:divide-slate-800/80">
            {filteredTrades.map((tr) => {
              const metrics = renderTradeLiveMetrics(tr);
              const isExpanded = expandedTradeIds[tr.id] ?? true;
              const livePaperPos =
                tr.status === 'OPEN'
                  ? openPaperPositions.find((p) => p.key === tr.posKey)
                  : undefined;

              return (
                <article key={tr.id} className="text-xs">
                  {/* Compact Summary Row */}
                  <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/80 dark:hover:bg-slate-800/30 transition-colors">
                    <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                      <button
                        type="button"
                        onClick={() => toggleTradeExpand(tr.id)}
                        aria-expanded={isExpanded}
                        aria-label={isExpanded ? 'Collapse trade logic' : 'Expand trade logic'}
                        className="p-0.5 -ml-0.5 rounded text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                      >
                        {isExpanded ? (
                          <ChevronDown className="w-4 h-4" />
                        ) : (
                          <ChevronRight className="w-4 h-4" />
                        )}
                      </button>

                      <span
                        className={`font-bold ${
                          tr.status === 'OPEN'
                            ? 'text-sky-700 dark:text-sky-400'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {tr.status}
                      </span>
                      <span className="text-slate-400" aria-hidden="true">·</span>
                      <span
                        className={`font-bold ${
                          tr.optt === 'CE'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {tr.side} {tr.strike ? `${tr.strike} ${tr.optt}` : tr.tsym}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        {tr.tsym} ({tr.qty} qty)
                      </span>
                      <span className="text-slate-400 hidden sm:inline" aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300 hidden sm:inline">
                        Conf {tr.entryConfidencePct}%
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums shrink-0">
                      <span className="text-slate-700 dark:text-slate-300">
                        In <strong>₹{formatPrice(tr.entryPrice)}</strong>
                      </span>
                      <span className="text-slate-400">→</span>
                      <span className="text-slate-700 dark:text-slate-300">
                        {tr.status === 'OPEN' ? 'LTP' : 'Out'}{' '}
                        <strong>₹{formatPrice(metrics.price)}</strong>
                      </span>
                      <span
                        className={`font-bold ${
                          metrics.pnl >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {metrics.pnl >= 0 ? '+' : ''}₹{Math.round(metrics.pnl).toLocaleString('en-IN')}{' '}
                        ({metrics.pct >= 0 ? '+' : ''}
                        {metrics.pct.toFixed(1)}%)
                      </span>
                      <span className="text-slate-500 dark:text-slate-400">
                        {metrics.holdMin}m
                      </span>

                      <button
                        type="button"
                        onClick={() =>
                          onSelectChart({
                            exch: tr.exch,
                            token: tr.token,
                            tsym: tr.tsym,
                            subtitle: `${tr.strike ?? ''} ${tr.optt ?? ''} · Algo ${tr.status}`.trim(),
                          })
                        }
                        className="font-sans font-medium text-sky-600 dark:text-sky-400 hover:underline whitespace-nowrap"
                      >
                        Chart
                      </button>

                      {livePaperPos && (
                        <button
                          type="button"
                          onClick={() => onExitPosition(livePaperPos)}
                          className="font-sans px-2.5 py-1 text-xs font-semibold rounded bg-rose-600 hover:bg-rose-500 text-white whitespace-nowrap"
                        >
                          Exit Now
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Expanded Side-by-Side Entry Logic & Exit Logic */}
                  {isExpanded && (
                    <div className="px-4 py-3 bg-slate-50/70 dark:bg-[#0B0F17]/70 border-t border-slate-200/70 dark:border-slate-800/70 grid grid-cols-1 md:grid-cols-2 gap-4">
                      {/* Entry Column */}
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                            Entry Logic ({tr.entryDirection} · Spot ₹{tr.entrySpot.toLocaleString('en-IN')})
                          </span>
                          <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {formatDateTime(tr.entryAt)}
                          </span>
                        </div>
                        <p className="text-slate-800 dark:text-slate-200 leading-relaxed">
                          {tr.entryLogic}
                        </p>
                        {tr.entryFactors.length > 0 && (
                          <ul className="list-disc pl-4 space-y-0.5 text-slate-600 dark:text-slate-400">
                            {tr.entryFactors.map((f, i) => (
                              <li key={i}>{f}</li>
                            ))}
                          </ul>
                        )}
                        <div className="pt-1 font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                          Planned SL: ₹{tr.plannedSlPrice?.toFixed(2) ?? '--'} · Planned Target: ₹
                          {tr.plannedTargetPrice?.toFixed(2) ?? '--'}
                        </div>
                      </div>

                      {/* Exit Column */}
                      <div className="space-y-1.5 md:border-l md:border-slate-200/80 md:dark:border-slate-800/80 md:pl-4">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <span
                            className={`font-semibold ${
                              tr.status === 'CLOSED'
                                ? 'text-rose-700 dark:text-rose-400'
                                : 'text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            {tr.status === 'CLOSED'
                              ? `Exit Logic (${tr.exitReason || 'Closed'})`
                              : 'Active Exit & Invalidation Plan'}
                          </span>
                          <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {tr.exitAt ? formatDateTime(tr.exitAt) : 'Monitoring live'}
                          </span>
                        </div>
                        <p className="text-slate-800 dark:text-slate-200 leading-relaxed">
                          {tr.exitLogic || tr.plannedExitLogic}
                        </p>
                        {tr.exitFactors && tr.exitFactors.length > 0 && (
                          <ul className="list-disc pl-4 space-y-0.5 text-slate-600 dark:text-slate-400">
                            {tr.exitFactors.map((f, i) => (
                              <li key={i}>{f}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </CollapsibleSection>

      {/* SECTION 3: SCHEDULED AI SCAN CYCLE AUDIT LOG (EVERY N-MINUTE CHECK) */}
      <CollapsibleSection
        title="Scheduled AI Condition Scan Log"
        summary={<span>{cycleLogs.length} scans recorded</span>}
        open={cyclesOpen}
        onToggle={() => setCyclesOpen((v) => !v)}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center p-0.5 bg-slate-100 dark:bg-[#090D14] border border-slate-200 dark:border-slate-800 rounded-md">
              {(
                [
                  { id: 'all', label: 'All Scans' },
                  { id: 'acted', label: 'Trades Acted' },
                  { id: 'wait', label: 'Wait / Hold' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setCycleFilter(f.id)}
                  className={`px-2.5 py-1 text-xs font-semibold rounded whitespace-nowrap shrink-0 transition-colors ${
                    cycleFilter === f.id
                      ? 'bg-slate-900 text-white dark:bg-sky-600 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {filteredCycles.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={handleExportScanLogsCsv}
                  title="Download scan cycle logs as CSV"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export CSV</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportScanLogsJson}
                  title="Download full structured scan cycle logs as JSON"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>JSON</span>
                </button>
              </>
            )}
          </div>
        }
      >
        {filteredCycles.length === 0 ? (
          <div className="px-6 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
            No scheduled AI scan cycles recorded yet. Each {config.intervalMinutes}-minute scan logs the live conditions checked, AI verdict, and entry/exit logic.
          </div>
        ) : (
          <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70 max-h-[48vh] overflow-y-auto">
            {filteredCycles.map((log) => {
              const isExpanded = Boolean(expandedCycleIds[log.id]);
              const dirColor =
                log.marketDirection === 'BULL'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : log.marketDirection === 'BEAR'
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-amber-600 dark:text-amber-400';

              const dirInfo = getDirectionTooltipInfo(log);

              return (
                <div key={log.id} className="text-xs">
                  <button
                    type="button"
                    onClick={() => toggleCycleExpand(log.id)}
                    aria-expanded={isExpanded}
                    className="w-full px-4 py-2.5 text-left flex flex-wrap items-center justify-between gap-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/35 transition-colors"
                  >
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      {isExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      )}
                      <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {formatDateTime(log.timestamp)}
                      </span>
                      <span className="font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {INDEX_CONFIGS[log.symbol]?.shortLabel || log.symbol}
                      </span>
                      <span className="text-slate-400" aria-hidden="true">·</span>
                      <HoverTooltip text={dirInfo.tooltipText} placement="right">
                        <span className={`font-bold whitespace-nowrap ${dirColor}`}>
                          {log.marketDirection}
                        </span>
                        <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {log.confidencePct}%
                        </span>
                        {dirInfo.isRiskExit && (
                          <span className="font-sans text-[11px] font-medium text-amber-600 dark:text-amber-400 whitespace-nowrap">
                            (Risk Exit)
                          </span>
                        )}
                        <Info className="w-3 h-3 text-slate-400 shrink-0" aria-hidden="true" />
                      </HoverTooltip>
                      <span className="text-slate-400" aria-hidden="true">·</span>
                      <span
                        className={`font-semibold truncate ${
                          log.error
                            ? 'text-rose-600 dark:text-rose-400'
                            : log.acted
                              ? 'text-sky-700 dark:text-sky-400'
                              : 'text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {log.actionTaken}
                      </span>
                    </div>

                    <div className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
                      Spot ₹{log.spot.toLocaleString('en-IN')} · PCR {log.pcr.toFixed(2)}
                    </div>
                  </button>

                  {isExpanded && (
                    <div className="px-4 py-3 bg-slate-50/70 dark:bg-[#0B0F17]/70 border-t border-slate-200/60 dark:border-slate-800/60 space-y-2.5">
                      {/* Conditions Checked Grid */}
                      {log.conditionsChecked.length > 0 && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                          {log.conditionsChecked.map((c, idx) => (
                            <div
                              key={idx}
                              className="px-2.5 py-2 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1520]"
                            >
                              <div className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="font-semibold text-slate-700 dark:text-slate-300">
                                  {c.name}
                                </span>
                                <span
                                  className={`font-mono font-bold ${
                                    c.status === 'PASS'
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : c.status === 'FAIL'
                                        ? 'text-rose-600 dark:text-rose-400'
                                        : 'text-amber-600 dark:text-amber-400'
                                  }`}
                                >
                                  {c.status}
                                </span>
                              </div>
                              <div className="font-mono tabular-nums text-[11px] font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                                {c.value}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                {c.detail}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                          <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                            Entry / Filter Logic
                          </div>
                          <p className="mt-0.5 text-slate-600 dark:text-slate-400 leading-relaxed">
                            {log.entryLogic}
                          </p>
                        </div>
                        <div>
                          <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                            Exit / Risk Logic
                          </div>
                          <p className="mt-0.5 text-slate-600 dark:text-slate-400 leading-relaxed">
                            {log.exitLogic}
                          </p>
                        </div>
                      </div>

                      {log.guardrailNotes.length > 0 && (
                        <div className="text-[11px] text-amber-700 dark:text-amber-300">
                          Guardrails: {log.guardrailNotes.join(' · ')}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CollapsibleSection>
    </div>
  );
}
