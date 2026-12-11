import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BellOff,
  ChevronDown,
  ChevronUp,
  LineChart,
  RefreshCw,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { formatCompactIndian, formatPrice, formatSignedCompact } from '../lib/formatters.ts';
import type {
  AnomalySensitivity,
  BuySetupSuggestion,
  ChartTarget,
  OiAnomalyEvent,
  TickUpdate,
} from '../types/market.ts';

import type { PaperContract, PaperSide } from '../types/paper.ts';
import { CollapsibleSection } from './CollapsibleSection.tsx';

interface SignalsAlertsViewProps {
  symbolLabel: string;
  spot: number;
  pcr: number;
  marketBias: 'Bullish' | 'Bearish' | 'Neutral-Range';
  suggestions: BuySetupSuggestion[];
  anomalies: OiAnomalyEvent[];
  liveTicks: Record<string, TickUpdate>;
  sensitivity: AnomalySensitivity;
  onSensitivityChange: (next: AnomalySensitivity) => void;
  onClearAnomalies: () => void;
  onRefreshSignals: () => void;
  onSelectContract: (target: ChartTarget) => void;
  onPaperTrade: (contract: PaperContract, side: PaperSide) => void;
  onAiPaperPrompt?: (ev: OiAnomalyEvent) => void;
  browserAlertsEnabled: boolean;
  notificationPermission: NotificationPermission | 'unsupported';
  onToggleBrowserAlerts: () => void;
  soundEnabled: boolean;
  onToggleSound: () => void;
  loading: boolean;
}

const LOT_PRESETS = [1, 2, 5, 10];

export function SignalsAlertsView({
  symbolLabel,
  spot,
  pcr,
  marketBias,
  suggestions,
  anomalies,
  liveTicks,
  sensitivity,
  onSensitivityChange,
  onClearAnomalies,
  onRefreshSignals,
  onSelectContract,
  onPaperTrade,
  onAiPaperPrompt,
  browserAlertsEnabled,
  notificationPermission,
  onToggleBrowserAlerts,
  soundEnabled,
  onToggleSound,
  loading,
}: SignalsAlertsViewProps) {
  const [lots, setLots] = useState<number>(1);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [anomalyFilter, setAnomalyFilter] = useState<'all' | 'call_write' | 'put_write' | 'other'>(
    'all',
  );
  const [openSetups, setOpenSetups] = useState<boolean>(true);
  const [openAnomalies, setOpenAnomalies] = useState<boolean>(true);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const filteredAnomalies = useMemo(() => {
    if (anomalyFilter === 'all') return anomalies;
    if (anomalyFilter === 'call_write') {
      return anomalies.filter((a) => a.category === 'Call Writing Spike');
    }
    if (anomalyFilter === 'put_write') {
      return anomalies.filter((a) => a.category === 'Put Writing Spike');
    }
    return anomalies.filter(
      (a) => a.category !== 'Call Writing Spike' && a.category !== 'Put Writing Spike',
    );
  }, [anomalies, anomalyFilter]);

  const biasTone =
    marketBias === 'Bullish'
      ? 'text-emerald-600 dark:text-emerald-400'
      : marketBias === 'Bearish'
        ? 'text-rose-600 dark:text-rose-400'
        : 'text-amber-600 dark:text-amber-400';

  const formatTime = (ts: number) =>
    new Date(ts).toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });

  return (
    <div className="space-y-4">
      {/* SECTION 1: CE / PE BUYING SUGGESTIONS */}
      <CollapsibleSection
        title={`${symbolLabel} Option Buying Setups`}
        summary={
          <>
            <span className={`font-sans font-semibold ${biasTone}`}>{marketBias}</span>
            <span className="text-slate-400" aria-hidden="true">·</span>
            <span>PCR {pcr.toFixed(2)}</span>
          </>
        }
        open={openSetups}
        onToggle={() => setOpenSetups((v) => !v)}
        actions={
          <div className="flex items-center gap-2.5">
            <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
              <span className="hidden sm:inline">Sizing</span>
              <div className="flex items-center p-0.5 bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 rounded-md">
                {LOT_PRESETS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setLots(n)}
                    title={`Calculate setup order value for ${n} lot${n > 1 ? 's' : ''}`}
                    className={`px-2 py-1 text-xs font-mono font-semibold rounded whitespace-nowrap shrink-0 transition-colors ${
                      lots === n
                        ? 'bg-slate-900 text-white dark:bg-sky-600 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {n}L
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={onRefreshSignals}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-white dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 rounded-md text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Recompute</span>
            </button>
          </div>
        }
        bodyClassName="p-3.5 space-y-3"
      >

        {/* Setup Rows */}
        {loading && suggestions.length === 0 ? (
          <div className="space-y-3">
            {Array.from({ length: 2 }).map((_, i) => (
              <div
                key={i}
                className="h-32 bg-white dark:bg-[#0F1520] border border-slate-200 dark:border-slate-800 rounded-lg animate-pulse"
              />
            ))}
          </div>
        ) : suggestions.length === 0 ? (
          <div className="bg-white dark:bg-[#0F1520] border border-slate-200 dark:border-slate-800 rounded-lg p-8 text-center">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              No active buying setups computed yet
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Click Recompute after the option chain loads to evaluate CE/PE setups.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {suggestions.map((setup) => {
              const key = `${setup.exch}|${setup.token}`;
              const livePremium = liveTicks[key]?.lp ?? setup.premium;
              const liveSpot = spot > 0 ? spot : setup.strike - setup.diffFromSpotPts;
              const diffPts = setup.strike - liveSpot;
              const diffPct = liveSpot > 0 ? (diffPts / liveSpot) * 100 : setup.diffFromSpotPct;
              const totalQty = setup.lotSize * lots;
              const orderValue = livePremium * totalQty;
              const breakeven =
                setup.optt === 'CE' ? setup.strike + livePremium : setup.strike - livePremium;
              const breakevenPct = liveSpot > 0 ? ((breakeven - liveSpot) / liveSpot) * 100 : 0;
              const isCe = setup.side === 'BUY CE';
              const isExpanded = Boolean(expandedIds[setup.id]);

              return (
                <article
                  key={setup.id}
                  className="bg-white dark:bg-[#0F1520] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden"
                >
                  {/* Top Bar of Setup */}
                  <div className="px-4 py-3 border-b border-slate-200/70 dark:border-slate-800/70 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5 text-xs">
                      <span
                        className={`font-bold tracking-tight text-sm ${
                          isCe
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {setup.side}
                      </span>
                      <span className="font-mono font-semibold text-sm text-slate-900 dark:text-slate-100">
                        {setup.tsym}
                      </span>
                      <span className="text-slate-400" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-slate-600 dark:text-slate-300 font-medium">
                        {setup.rank} Setup
                      </span>
                      <span className="text-slate-400" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-slate-500 dark:text-slate-400">{setup.buildup}</span>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          onPaperTrade(
                            {
                              symbol: setup.symbol,
                              exch: setup.exch,
                              token: setup.token,
                              tsym: setup.tsym,
                              strike: setup.strike,
                              optt: setup.optt,
                              expiryLabel: setup.expiryLabel,
                              lotSize: setup.lotSize,
                              ltp: livePremium,
                            },
                            'BUY',
                          )
                        }
                        className="px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 rounded-md transition-colors whitespace-nowrap shrink-0"
                      >
                        Paper Trade
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          onSelectContract({
                            exch: setup.exch,
                            token: setup.token,
                            tsym: setup.tsym,
                            subtitle: `${setup.strike} ${setup.optt} · IV ${setup.iv.toFixed(1)}% · Δ ${setup.delta.toFixed(2)}`,
                          })
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/40 hover:bg-sky-100 dark:hover:bg-sky-900/50 rounded-md transition-colors whitespace-nowrap shrink-0"
                      >
                        <LineChart className="w-3.5 h-3.5" />
                        <span>Open Chart</span>
                      </button>

                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() => toggleExpand(setup.id)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-700/80 rounded-md transition-colors whitespace-nowrap shrink-0"
                      >
                        <span>{isExpanded ? 'Hide Logic' : 'Logic & Details'}</span>
                        {isExpanded ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Clean Professional Metric Grid (Always Visible) */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-slate-200/70 dark:divide-slate-800/70 font-mono tabular-nums">
                    <div className="px-4 py-3">
                      <div className="font-sans text-[11px] text-slate-500 dark:text-slate-400">
                        Strike
                      </div>
                      <div className="mt-1 text-sm font-bold text-slate-900 dark:text-slate-100">
                        {setup.strike} {setup.optt}
                      </div>
                      <div className="font-sans text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {setup.moneyness}
                      </div>
                    </div>

                    <div className="px-4 py-3">
                      <div className="font-sans text-[11px] text-slate-500 dark:text-slate-400">
                        Expiry
                      </div>
                      <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {setup.expiryLabel.split(' (')[0]}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {setup.dteDays.toFixed(1)}d DTE
                      </div>
                    </div>

                    <div className="px-4 py-3">
                      <div className="font-sans text-[11px] text-slate-500 dark:text-slate-400">
                        Premium (LTP)
                      </div>
                      <div className="mt-1 text-sm font-bold text-amber-600 dark:text-amber-400">
                        ₹{livePremium.toFixed(2)}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        Δ {setup.delta.toFixed(2)} · IV {setup.iv.toFixed(1)}%
                      </div>
                    </div>

                    <div className="px-4 py-3">
                      <div className="font-sans text-[11px] text-slate-500 dark:text-slate-400">
                        Order Value ({lots}L)
                      </div>
                      <div className="mt-1 text-sm font-bold text-slate-900 dark:text-slate-100">
                        ₹{Math.round(orderValue).toLocaleString('en-IN')}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {totalQty} qty ({setup.lotSize}/lot)
                      </div>
                    </div>

                    <div className="px-4 py-3">
                      <div className="font-sans text-[11px] text-slate-500 dark:text-slate-400">
                        % Day Change
                      </div>
                      <div
                        className={`mt-1 text-sm font-bold ${
                          setup.dayChangePct >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {setup.dayChangePct >= 0 ? '+' : ''}
                        {setup.dayChangePct.toFixed(2)}%
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        OI {formatCompactIndian(setup.oi)}
                      </div>
                    </div>

                    <div className="px-4 py-3">
                      <div className="font-sans text-[11px] text-slate-500 dark:text-slate-400">
                        % Diff from Spot
                      </div>
                      <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {diffPct >= 0 ? '+' : ''}
                        {diffPct.toFixed(2)}%
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        BE {breakeven.toFixed(1)} ({breakevenPct >= 0 ? '+' : ''}
                        {breakevenPct.toFixed(2)}%)
                      </div>
                    </div>
                  </div>

                  {/* Collapsible Logic & Quantitative Analysis Panel */}
                  {isExpanded && (
                    <div className="px-4 py-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B0F17]/70 grid grid-cols-1 lg:grid-cols-3 gap-5 text-xs">
                      <div>
                        <h4 className="font-semibold text-slate-900 dark:text-slate-100 mb-2">
                          Market Data Drivers
                        </h4>
                        <ul className="space-y-1.5 text-slate-600 dark:text-slate-300 leading-relaxed list-disc list-inside">
                          {setup.logic.drivers.map((d, i) => (
                            <li key={i}>{d}</li>
                          ))}
                        </ul>
                      </div>

                      <div>
                        <h4 className="font-semibold text-slate-900 dark:text-slate-100 mb-2">
                          Strike & Greek Rationale
                        </h4>
                        <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                          {setup.logic.strikeRationale}
                        </p>
                        <div className="mt-3 pt-2.5 border-t border-slate-200 dark:border-slate-800 grid grid-cols-3 gap-2 font-mono tabular-nums text-[11px]">
                          <div>
                            <div className="font-sans text-slate-500">Support</div>
                            <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                              {setup.logic.keyLevels.support ?? '--'}
                            </div>
                          </div>
                          <div>
                            <div className="font-sans text-slate-500">Resistance</div>
                            <div className="font-semibold text-rose-600 dark:text-rose-400">
                              {setup.logic.keyLevels.resistance ?? '--'}
                            </div>
                          </div>
                          <div>
                            <div className="font-sans text-slate-500">Max Pain</div>
                            <div className="font-semibold text-amber-600 dark:text-amber-400">
                              {setup.logic.keyLevels.maxPain ?? '--'}
                            </div>
                          </div>
                        </div>
                      </div>

                      <div>
                        <h4 className="font-semibold text-slate-900 dark:text-slate-100 mb-2">
                          Risk & Invalidation Notes
                        </h4>
                        <ul className="space-y-1.5 text-slate-600 dark:text-slate-300 leading-relaxed list-disc list-inside">
                          {setup.logic.riskNotes.map((r, i) => (
                            <li key={i}>{r}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </CollapsibleSection>

      {/* SECTION 2: REAL-TIME OI ANOMALY DETECTION FEED */}
      <CollapsibleSection
        title="Real-Time OI Anomaly Monitor"
        summary={
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
            <span>{filteredAnomalies.length} events</span>
          </span>
        }
        open={openAnomalies}
        onToggle={() => setOpenAnomalies((v) => !v)}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {/* Sensitivity Selector */}
            <div className="flex items-center p-0.5 bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 rounded-md">
              {(['conservative', 'balanced', 'aggressive'] as const).map((level) => (
                <button
                  key={level}
                  type="button"
                  onClick={() => onSensitivityChange(level)}
                  title={`Set OI anomaly detection sensitivity to ${level}`}
                  className={`px-2.5 py-1 text-xs font-semibold capitalize rounded whitespace-nowrap shrink-0 transition-colors ${
                    sensitivity === level
                      ? 'bg-slate-900 text-white dark:bg-sky-600 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {level}
                </button>
              ))}
            </div>

            {/* Browser Notification Toggle */}
            <button
              type="button"
              onClick={onToggleBrowserAlerts}
              disabled={notificationPermission === 'unsupported'}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                browserAlertsEnabled && notificationPermission === 'granted'
                  ? 'border-sky-500/60 bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300'
                  : 'border-slate-200 dark:border-slate-700/80 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
              title="Enable native browser desktop notifications on unusual OI spikes"
            >
              {browserAlertsEnabled && notificationPermission === 'granted' ? (
                <Bell className="w-3.5 h-3.5" />
              ) : (
                <BellOff className="w-3.5 h-3.5" />
              )}
              <span>
                {notificationPermission === 'denied'
                  ? 'Alerts Blocked'
                  : browserAlertsEnabled && notificationPermission === 'granted'
                    ? 'Desktop Alerts On'
                    : 'Enable Alerts'}
              </span>
            </button>

            {/* Sound Chime Toggle */}
            <button
              type="button"
              onClick={onToggleSound}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                soundEnabled
                  ? 'border-emerald-500/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'
                  : 'border-slate-200 dark:border-slate-700/80 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
              title="Toggle subtle audio chime on OI anomaly"
            >
              {soundEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
              <span>Chime</span>
            </button>

            {anomalies.length > 0 && (
              <button
                type="button"
                onClick={onClearAnomalies}
                className="p-1.5 text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 border border-slate-200 dark:border-slate-800 rounded-md transition-colors"
                title="Clear anomaly log"
                aria-label="Clear anomaly log"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        }
      >

        {/* Category Filter Sub-bar */}
        <div className="px-4 py-2 border-b border-slate-200/70 dark:border-slate-800/70 bg-slate-50/70 dark:bg-[#0B0F17]/50 flex items-center gap-2 overflow-x-auto">
          {(
            [
              { id: 'all', label: 'All Spikes' },
              { id: 'put_write', label: 'Put Writing (Bullish)' },
              { id: 'call_write', label: 'Call Writing (Bearish)' },
              { id: 'other', label: 'Short Covering & Longs' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setAnomalyFilter(f.id)}
              className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap shrink-0 transition-colors ${
                anomalyFilter === f.id
                  ? 'bg-slate-900 dark:bg-slate-200 text-white dark:text-slate-900'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {/* Anomaly Event Log Table */}
        <div className="overflow-x-auto max-h-[46vh]">
          {filteredAnomalies.length === 0 ? (
            <div className="py-12 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
              Monitoring live OI streams across strikes. Unusual Put/Call writing spikes will appear
              here automatically.
            </div>
          ) : (
            <table className="w-full text-xs border-collapse font-mono tabular-nums">
              <thead className="sticky top-0 bg-slate-100 dark:bg-[#131B2A] text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800 font-sans">
                <tr>
                  <th className="py-2 px-3 text-left font-semibold">Time</th>
                  <th className="py-2 px-3 text-left font-semibold">Contract</th>
                  <th className="py-2 px-3 text-left font-semibold">Detected Event</th>
                  <th className="py-2 px-3 text-right font-semibold">OI Change</th>
                  <th className="py-2 px-3 text-right font-semibold">Velocity</th>
                  <th className="py-2 px-3 text-right font-semibold">LTP</th>
                  <th className="py-2 px-3 text-left font-semibold">Bias</th>
                  <th className="py-2 px-3 text-right font-semibold">Inspect</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800/60">
                {filteredAnomalies.map((ev) => {
                  const isBull = ev.implication === 'Bullish';
                  const isBear = ev.implication === 'Bearish';
                  return (
                    <tr
                      key={ev.id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-2.5 px-3 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {formatTime(ev.timestamp)}
                      </td>
                      <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {ev.strike} {ev.optt}
                        <span className="ml-1.5 font-normal text-[11px] text-slate-500 dark:text-slate-400 hidden md:inline">
                          {ev.tsym}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-sans whitespace-nowrap">
                        <span
                          className={`font-semibold ${
                            ev.severity === 'high'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-slate-800 dark:text-slate-200'
                          }`}
                        >
                          {ev.category}
                        </span>
                        {ev.severity === 'high' && (
                          <span className="ml-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                            · High
                          </span>
                        )}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-semibold whitespace-nowrap ${
                          ev.oiDelta >= 0
                            ? 'text-slate-900 dark:text-slate-100'
                            : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {formatSignedCompact(ev.oiDelta)}{' '}
                        <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400">
                          ({ev.oiDeltaPct >= 0 ? '+' : ''}
                          {ev.oiDeltaPct}%)
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {ev.velocityMultiple.toFixed(1)}×
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        ₹{formatPrice(ev.ltp)}
                      </td>
                      <td
                        className={`py-2.5 px-3 font-sans font-semibold whitespace-nowrap ${
                          isBull
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : isBear
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {ev.implication}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2.5">
                          {onAiPaperPrompt && (
                            <button
                              type="button"
                              onClick={() => onAiPaperPrompt(ev)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-600 hover:bg-indigo-500 text-white font-sans text-[11px] font-semibold transition-colors"
                              title="Open AI Paper Trade Order Prompt for this signal"
                            >
                              <Sparkles className="w-3 h-3" />
                              <span>AI Prompt</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              onSelectContract({
                                exch: ev.exch,
                                token: ev.token,
                                tsym: ev.tsym,
                                subtitle: `${ev.strike} ${ev.optt} · ${ev.category}`,
                              })
                            }
                            className="text-sky-600 dark:text-sky-400 hover:underline font-sans font-medium"
                          >
                            Chart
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
      </CollapsibleSection>
    </div>
  );
}
