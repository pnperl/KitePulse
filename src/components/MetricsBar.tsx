import { TrendingDown, TrendingUp } from 'lucide-react';
import { formatPrice } from '../lib/formatters.ts';

export interface MarketSummaryMetrics {
  spot: number;
  spotChg: number;
  spotChgPct: number;
  spotLabel: string;
  pcr: number;
  atmStrike: number;
  straddlePrice: number;
  maxCeStrike: number | null;
  maxCeOi: number;
  maxPeStrike: number | null;
  maxPeOi: number;
  maxPainStrike: number | null;
  dteDays: number;
}

interface MetricsBarProps {
  metrics: MarketSummaryMetrics;
  onChartSpot: () => void;
  loading: boolean;
}

export function MetricsBar({ metrics, onChartSpot, loading }: MetricsBarProps) {
  const isSpotUp = metrics.spotChg >= 0;
  const pcrTone =
    metrics.pcr >= 1.15
      ? { label: 'Bull', cls: 'text-emerald-600 dark:text-emerald-400' }
      : metrics.pcr <= 0.85
        ? { label: 'Bear', cls: 'text-rose-600 dark:text-rose-400' }
        : { label: 'Range', cls: 'text-amber-600 dark:text-amber-400' };

  const expectedMovePct =
    metrics.spot > 0 ? ((metrics.straddlePrice / metrics.spot) * 100).toFixed(2) : '0.00';

  if (loading) {
    return (
      <div className="border-b border-slate-200 dark:border-slate-800/80 bg-white dark:bg-[#0F1520] px-4 sm:px-6 h-9 flex items-center gap-6 overflow-x-auto">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="h-3.5 w-24 bg-slate-200 dark:bg-slate-800 rounded animate-pulse shrink-0" />
        ))}
      </div>
    );
  }

  return (
    <div className="border-b border-slate-200 dark:border-slate-800/80 bg-white dark:bg-[#0F1520] px-4 sm:px-6 min-h-[36px] flex items-center justify-between gap-5 overflow-x-auto text-xs font-mono tabular-nums">
      {/* 1. Underlying Spot / Futures Price (Click to Chart) */}
      <button
        type="button"
        onClick={onChartSpot}
        className="flex items-center gap-2 py-1.5 hover:opacity-80 transition-opacity whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 rounded"
        title="Click to load underlying chart"
      >
        <span className="font-sans font-semibold text-slate-600 dark:text-slate-300">
          {metrics.spotLabel}
        </span>
        <span className="text-sm font-bold text-slate-900 dark:text-white">
          ₹{formatPrice(metrics.spot)}
        </span>
        <span
          className={`inline-flex items-center gap-0.5 font-semibold ${
            isSpotUp
              ? 'text-emerald-600 dark:text-emerald-400'
              : 'text-rose-600 dark:text-rose-400'
          }`}
        >
          {isSpotUp ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
          {isSpotUp ? '+' : ''}
          {metrics.spotChgPct.toFixed(2)}%
        </span>
      </button>

      {/* Compact Key Derivatives Tape */}
      <div className="flex items-center gap-4 py-1.5 whitespace-nowrap shrink-0 text-slate-600 dark:text-slate-300">
        <div
          className="flex items-center gap-1.5 cursor-help"
          title="Put-Call Ratio (Total Put OI ÷ Total Call OI). >1.15 indicates bullish put-writing support; <0.85 indicates bearish call-writing resistance."
        >
          <span className="font-sans text-[11px] text-slate-500 dark:text-slate-400">PCR</span>
          <span className="font-semibold text-slate-900 dark:text-slate-100">
            {metrics.pcr.toFixed(2)}
          </span>
          <span className={`font-sans text-[11px] font-medium ${pcrTone.cls}`}>{pcrTone.label}</span>
        </div>

        <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
          ·
        </span>

        <div
          className="flex items-center gap-1.5 cursor-help"
          title={`At-The-Money (${metrics.atmStrike}) CE + PE combined straddle premium (₹${metrics.straddlePrice.toFixed(1)}), implying ±${expectedMovePct}% expected range to expiry.`}
        >
          <span className="font-sans text-[11px] text-slate-500 dark:text-slate-400">
            ATM {metrics.atmStrike}
          </span>
          <span className="font-semibold text-slate-900 dark:text-slate-100">
            ₹{metrics.straddlePrice.toFixed(1)}
          </span>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">±{expectedMovePct}%</span>
        </div>

        <span className="text-slate-300 dark:text-slate-700 hidden md:inline" aria-hidden="true">
          ·
        </span>

        <div
          className="hidden md:flex items-center gap-1.5 cursor-help"
          title={`OI-derived Immediate Support (Highest Put OI at ${metrics.maxPeStrike ?? '--'}) and Resistance (Highest Call OI at ${metrics.maxCeStrike ?? '--'}).`}
        >
          <span className="font-sans text-[11px] text-slate-500 dark:text-slate-400">Sup / Res</span>
          <span className="font-semibold text-emerald-600 dark:text-emerald-400">
            {metrics.maxPeStrike ?? '--'}
          </span>
          <span className="text-slate-400">/</span>
          <span className="font-semibold text-rose-600 dark:text-rose-400">
            {metrics.maxCeStrike ?? '--'}
          </span>
        </div>

        <span className="text-slate-300 dark:text-slate-700 hidden lg:inline" aria-hidden="true">
          ·
        </span>

        <div
          className="hidden lg:flex items-center gap-1.5 cursor-help"
          title={`Max Pain strike (${metrics.maxPainStrike ?? '--'}) where aggregate option-writer payout is minimized, with ${metrics.dteDays.toFixed(1)} calendar days left to expiry (DTE).`}
        >
          <span className="font-sans text-[11px] text-slate-500 dark:text-slate-400">Max Pain</span>
          <span className="font-semibold text-amber-600 dark:text-amber-400">
            {metrics.maxPainStrike ?? '--'}
          </span>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            ({metrics.dteDays.toFixed(1)}d)
          </span>
        </div>
      </div>
    </div>
  );
}
