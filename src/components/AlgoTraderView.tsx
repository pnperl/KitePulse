import { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { ALGO_INTERVAL_PRESETS, buildAlgoTradesCsv } from '../lib/algoTrader.ts';
import { formatPrice } from '../lib/formatters.ts';
import type {
  AlgoConfig,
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

export function AlgoTraderView({
  state,
  runningCycle,
  runningSymbol,
  lastError,
  liveTicks,
  openPaperPositions,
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
                      <span className={`font-bold whitespace-nowrap ${dirColor}`}>
                        {log.marketDirection}
                      </span>
                      <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {log.confidencePct}%
                      </span>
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
