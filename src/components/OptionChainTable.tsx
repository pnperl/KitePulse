import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  Flame,
  LineChart,
  Search,
  X,
} from 'lucide-react';
import { formatCompactIndian, formatSignedCompact } from '../lib/formatters.ts';
import {
  INDEX_CONFIGS,
  type BuildupType,
  type ChartTarget,
  type IndexSymbol,
  type OiAnomalyEvent,
  type OptionChainRow,
  type OptionLeg,
  type TickUpdate,
} from '../types/market.ts';
import type { PaperContract, PaperSide } from '../types/paper.ts';

type MobileSideFilter = 'both' | 'CE' | 'PE';

interface OptionChainTableProps {
  symbol: IndexSymbol;
  expiryLabel: string;
  rows: OptionChainRow[];
  atmStrike: number;
  spot: number;
  liveTicks: Record<string, TickUpdate>;
  prevTicks: Record<string, number>;
  activeAnomaliesByKey: Record<string, OiAnomalyEvent>;
  activeChart: ChartTarget | null;
  onSelectContract: (target: ChartTarget) => void;
  onPaperTrade: (contract: PaperContract, side: PaperSide) => void;
  loading: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}

interface BuildupBadgeInfo {
  type: BuildupType;
  label: string;
  shortLabel: string;
  badgeCls: string;
  tooltip: string;
}

function classifyBuildup(leg: OptionLeg, liveLp: number, liveOi: number): BuildupBadgeInfo {
  // Derive live price % change and live OI change relative to session baseline
  const priceChgPct =
    leg.prevClose > 0 ? ((liveLp - leg.prevClose) / leg.prevClose) * 100 : leg.chgPct;
  const baselineOi = leg.oi - leg.oiChg;
  const effectiveOiChg = liveOi !== leg.oi ? liveOi - baselineOi : leg.oiChg;

  if (Math.abs(effectiveOiChg) < 100 && Math.abs(priceChgPct) < 0.15) {
    return {
      type: 'Neutral',
      label: 'Neutral',
      shortLabel: 'Neutral',
      badgeCls: 'text-slate-400 dark:text-slate-500 bg-transparent',
      tooltip: `Neutral flow · Price ${priceChgPct >= 0 ? '+' : ''}${priceChgPct.toFixed(1)}% · OI ${formatSignedCompact(effectiveOiChg)}`,
    };
  }

  if (effectiveOiChg >= 0 && priceChgPct >= 0) {
    return {
      type: 'Long Buildup',
      label: 'Long Buildup',
      shortLabel: 'Long Bld',
      badgeCls:
        'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/18 dark:text-emerald-300 border border-emerald-500/25',
      tooltip: `Long Buildup (Price ↑ ${priceChgPct >= 0 ? '+' : ''}${priceChgPct.toFixed(1)}%, OI ↑ ${formatSignedCompact(effectiveOiChg)})`,
    };
  }

  if (effectiveOiChg >= 0 && priceChgPct < 0) {
    return {
      type: 'Short Buildup',
      label: 'Short Buildup',
      shortLabel: 'Short Bld',
      badgeCls:
        'bg-rose-500/12 text-rose-700 dark:bg-rose-500/18 dark:text-rose-300 border border-rose-500/25',
      tooltip: `Short Buildup / Writing (Price ↓ ${priceChgPct.toFixed(1)}%, OI ↑ ${formatSignedCompact(effectiveOiChg)})`,
    };
  }

  if (effectiveOiChg < 0 && priceChgPct >= 0) {
    return {
      type: 'Short Covering',
      label: 'Short Covering',
      shortLabel: 'Short Cov',
      badgeCls:
        'bg-sky-500/12 text-sky-700 dark:bg-sky-500/18 dark:text-sky-300 border border-sky-500/25',
      tooltip: `Short Covering (Price ↑ +${priceChgPct.toFixed(1)}%, OI ↓ ${formatSignedCompact(effectiveOiChg)})`,
    };
  }

  return {
    type: 'Long Unwinding',
    label: 'Long Unwinding',
    shortLabel: 'Long Unw',
    badgeCls:
      'bg-amber-500/14 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300 border border-amber-500/25',
    tooltip: `Long Unwinding (Price ↓ ${priceChgPct.toFixed(1)}%, OI ↓ ${formatSignedCompact(effectiveOiChg)})`,
  };
}

function getDeltaHeatClass(absDelta: number, isHighGamma: boolean): string {
  if (isHighGamma) {
    // High-gamma near-ATM zone (~0.35 - 0.65 delta) gets distinct amber-violet warmth
    return 'bg-amber-500/22 dark:bg-amber-500/26 text-amber-950 dark:text-amber-100 font-semibold';
  }
  if (absDelta >= 0.75) {
    return 'bg-indigo-500/18 dark:bg-indigo-500/25 text-indigo-950 dark:text-indigo-200 font-medium';
  }
  if (absDelta >= 0.5) {
    return 'bg-sky-500/16 dark:bg-sky-500/22 text-sky-950 dark:text-sky-200 font-medium';
  }
  if (absDelta >= 0.25) {
    return 'bg-sky-500/8 dark:bg-sky-500/12 text-slate-800 dark:text-slate-200';
  }
  return 'bg-slate-500/5 dark:bg-slate-500/8 text-slate-500 dark:text-slate-400';
}

function getIvHeatClass(iv: number, minIv: number, maxIv: number): string {
  const span = Math.max(2, maxIv - minIv);
  const norm = Math.max(0, Math.min(1, (iv - minIv) / span));
  if (norm >= 0.78) {
    return 'bg-rose-500/22 dark:bg-rose-500/28 text-rose-950 dark:text-rose-100 font-semibold';
  }
  if (norm >= 0.52) {
    return 'bg-amber-500/18 dark:bg-amber-500/22 text-amber-950 dark:text-amber-200 font-medium';
  }
  if (norm >= 0.28) {
    return 'bg-teal-500/12 dark:bg-teal-500/16 text-teal-950 dark:text-teal-200';
  }
  return 'bg-emerald-500/8 dark:bg-emerald-500/12 text-emerald-900 dark:text-emerald-300';
}

export function OptionChainTable({
  symbol,
  expiryLabel,
  rows,
  atmStrike,
  spot,
  liveTicks,
  prevTicks,
  activeAnomaliesByKey,
  activeChart,
  onSelectContract,
  onPaperTrade,
  loading,
  collapsed = false,
  onToggleCollapse,
}: OptionChainTableProps) {
  const cfg = INDEX_CONFIGS[symbol];
  const lotSize = cfg.lotSize;

  const [strikeQuery, setStrikeQuery] = useState('');
  const [heatmapEnabled, setHeatmapEnabled] = useState<boolean>(true);
  const [showTheta, setShowTheta] = useState<boolean>(false);
  const [mobileSide, setMobileSide] = useState<MobileSideFilter>('both');

  const filteredRows = useMemo(() => {
    const q = strikeQuery.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        String(r.strike).includes(q) ||
        r.CE?.tsym.toLowerCase().includes(q) ||
        r.PE?.tsym.toLowerCase().includes(q),
    );
  }, [rows, strikeQuery]);

  // Chain-wide bounds for OI bars, IV heatmap, and high-gamma near-ATM zone
  const stats = useMemo(() => {
    let maxOi = 1;
    let minIv = Infinity;
    let maxIv = 0;
    let maxGamma = 0;

    for (const r of rows) {
      if (r.CE) {
        const oi = liveTicks[`${r.CE.exch}|${r.CE.token}`]?.oi ?? r.CE.oi;
        if (oi > maxOi) maxOi = oi;
        if (r.CE.iv > 0) {
          minIv = Math.min(minIv, r.CE.iv);
          maxIv = Math.max(maxIv, r.CE.iv);
        }
        if (r.CE.gamma > maxGamma) maxGamma = r.CE.gamma;
      }
      if (r.PE) {
        const oi = liveTicks[`${r.PE.exch}|${r.PE.token}`]?.oi ?? r.PE.oi;
        if (oi > maxOi) maxOi = oi;
        if (r.PE.iv > 0) {
          minIv = Math.min(minIv, r.PE.iv);
          maxIv = Math.max(maxIv, r.PE.iv);
        }
        if (r.PE.gamma > maxGamma) maxGamma = r.PE.gamma;
      }
    }

    if (!Number.isFinite(minIv)) minIv = 10;
    if (maxIv <= minIv) maxIv = minIv + 10;

    const highGammaThreshold = maxGamma * 0.72;
    let highGammaCount = 0;
    for (const r of rows) {
      const g = Math.max(r.CE?.gamma ?? 0, r.PE?.gamma ?? 0);
      const nearAtm = Math.abs(r.strike - atmStrike) <= cfg.step * 2;
      if (maxGamma > 0 && g >= highGammaThreshold && nearAtm) {
        highGammaCount++;
      }
    }

    return { maxOi, minIv, maxIv, maxGamma, highGammaThreshold, highGammaCount };
  }, [rows, liveTicks, atmStrike, cfg.step]);

  const handleExportCsv = () => {
    if (!rows.length) return;
    const headers = [
      'CE_OI',
      'CE_ChgOI',
      'CE_Buildup',
      'CE_IV',
      'CE_Delta',
      'CE_Gamma',
      'CE_Theta',
      'CE_LTP',
      'Strike',
      'PE_LTP',
      'PE_Theta',
      'PE_Gamma',
      'PE_Delta',
      'PE_IV',
      'PE_Buildup',
      'PE_ChgOI',
      'PE_OI',
    ];
    const lines = [headers.join(',')];
    for (const r of rows) {
      const ceKey = r.CE ? `${r.CE.exch}|${r.CE.token}` : '';
      const peKey = r.PE ? `${r.PE.exch}|${r.PE.token}` : '';
      const ceLp = (ceKey ? liveTicks[ceKey]?.lp : undefined) ?? r.CE?.lp ?? 0;
      const peLp = (peKey ? liveTicks[peKey]?.lp : undefined) ?? r.PE?.lp ?? 0;
      const ceOi = (ceKey ? liveTicks[ceKey]?.oi : undefined) ?? r.CE?.oi ?? 0;
      const peOi = (peKey ? liveTicks[peKey]?.oi : undefined) ?? r.PE?.oi ?? 0;
      const ceBld = r.CE ? classifyBuildup(r.CE, ceLp, ceOi).label : '';
      const peBld = r.PE ? classifyBuildup(r.PE, peLp, peOi).label : '';

      lines.push(
        [
          r.CE ? ceOi : '',
          r.CE?.oiChg ?? '',
          ceBld,
          r.CE?.iv ?? '',
          r.CE?.delta ?? '',
          r.CE?.gamma ?? '',
          r.CE?.theta ?? '',
          r.CE ? ceLp : '',
          r.strike,
          r.PE ? peLp : '',
          r.PE?.theta ?? '',
          r.PE?.gamma ?? '',
          r.PE?.delta ?? '',
          r.PE?.iv ?? '',
          peBld,
          r.PE?.oiChg ?? '',
          r.PE ? peOi : '',
        ].join(','),
      );
    }

    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeExp = expiryLabel.replace(/[^a-zA-Z0-9]+/g, '_').slice(0, 24);
    a.download = `${symbol}_${safeExp}_option_chain.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section
      aria-label="Option Chain"
      className="flex flex-col h-full bg-white dark:bg-[#0F1520] border border-slate-200/90 dark:border-slate-800/90 rounded-lg overflow-hidden"
    >
      {/* Row 1: Collapsible Header + Search + Minimal Utilities */}
      <div
        className={`px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 ${
          !collapsed ? 'border-b border-slate-200/80 dark:border-slate-800/80' : ''
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          {onToggleCollapse && (
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-expanded={!collapsed}
              aria-label={collapsed ? 'Expand Option Chain' : 'Collapse Option Chain'}
              className="p-1 -ml-1 rounded text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              {collapsed ? (
                <ChevronRight className="w-4 h-4" />
              ) : (
                <ChevronDown className="w-4 h-4" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={onToggleCollapse}
            disabled={!onToggleCollapse}
            className="flex items-baseline gap-2.5 text-left disabled:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 rounded"
          >
            <h2 className="font-display text-sm font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
              Option Chain
            </h2>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
              ATM {atmStrike || '--'} · {rows.length} strikes
            </span>
          </button>
        </div>

        {!collapsed && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={strikeQuery}
                onChange={(e) => setStrikeQuery(e.target.value)}
                placeholder="Strike..."
                aria-label="Filter strikes"
                className="w-28 sm:w-36 pl-8 pr-7 py-1.5 text-xs bg-slate-50 dark:bg-[#090D14] border border-slate-200 dark:border-slate-700/80 rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/50"
              />
              {strikeQuery && (
                <button
                  type="button"
                  onClick={() => setStrikeQuery('')}
                  aria-label="Clear strike filter"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowTheta((v) => !v)}
              title="Toggle daily Theta (Θ) decay column"
              className={`hidden lg:inline-flex items-center px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                showTheta
                  ? 'bg-slate-900 text-white border-slate-900 dark:bg-sky-600 dark:border-sky-500'
                  : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              Θ Theta
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={!rows.length}
              title="Export Option Chain CSV"
              aria-label="Export Option Chain CSV"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">CSV</span>
            </button>
          </div>
        )}
      </div>

      {/* Row 2: Visual Delta & IV Heatmap Toggle Strip Directly Above the Table */}
      {!collapsed && (
        <div className="px-3.5 py-2 border-b border-slate-200/80 dark:border-slate-800/80 bg-slate-50/80 dark:bg-[#0B1019] flex flex-wrap items-center justify-between gap-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              role="switch"
              aria-checked={heatmapEnabled}
              onClick={() => setHeatmapEnabled((v) => !v)}
              title="Toggle visual Delta & IV% heatmap to instantly highlight high-gamma near-ATM strikes"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 ${
                heatmapEnabled
                  ? 'bg-amber-500/15 border-amber-500/50 text-amber-900 dark:bg-amber-500/20 dark:border-amber-400/50 dark:text-amber-200'
                  : 'bg-white dark:bg-[#0F1520] border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Flame
                className={`w-3.5 h-3.5 ${
                  heatmapEnabled ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400'
                }`}
              />
              <span>Delta &amp; IV Heatmap</span>
              <span
                className={`ml-0.5 text-[10px] font-mono uppercase ${
                  heatmapEnabled
                    ? 'text-amber-700 dark:text-amber-300'
                    : 'text-slate-400 dark:text-slate-500'
                }`}
              >
                {heatmapEnabled ? 'ON' : 'OFF'}
              </span>
            </button>

            {heatmapEnabled && (
              <div className="flex flex-wrap items-center gap-2.5 text-[11px] text-slate-600 dark:text-slate-400">
                <span className="inline-flex items-center gap-1 whitespace-nowrap">
                  <span className="w-2.5 h-2.5 rounded-xs bg-amber-500/40 border border-amber-500/60" />
                  <span>
                    High Γ near ATM{' '}
                    <strong className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                      ({stats.highGammaCount})
                    </strong>
                  </span>
                </span>
                <span className="hidden sm:inline text-slate-300 dark:text-slate-700" aria-hidden="true">
                  ·
                </span>
                <span className="hidden sm:inline-flex items-center gap-1 whitespace-nowrap">
                  <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500/20 border border-emerald-500/30" />
                  <span className="w-2.5 h-2.5 rounded-xs bg-rose-500/30 border border-rose-500/50" />
                  <span className="font-mono tabular-nums">
                    IV {stats.minIv.toFixed(0)}–{stats.maxIv.toFixed(0)}%
                  </span>
                </span>
              </div>
            )}
          </div>

          {/* Mobile Side Switcher + Compact Buildup Key */}
          <div className="flex items-center gap-2">
            {/* Desktop Buildup Key */}
            <div className="hidden xl:flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <span className="text-emerald-700 dark:text-emerald-400 font-medium">Long Bld</span>
              <span aria-hidden="true">·</span>
              <span className="text-rose-700 dark:text-rose-400 font-medium">Short Bld</span>
              <span aria-hidden="true">·</span>
              <span className="text-sky-700 dark:text-sky-400 font-medium">Short Cov</span>
              <span aria-hidden="true">·</span>
              <span className="text-amber-700 dark:text-amber-400 font-medium">Long Unw</span>
            </div>

            {/* Mobile CE/PE/Both Segmented Focus */}
            <div className="flex md:hidden items-center p-0.5 bg-slate-200/70 dark:bg-[#0F1520] border border-slate-200 dark:border-slate-800 rounded-md">
              {(
                [
                  { id: 'both', label: 'Both' },
                  { id: 'CE', label: 'Calls' },
                  { id: 'PE', label: 'Puts' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setMobileSide(opt.id)}
                  className={`px-2.5 py-1 text-[11px] font-semibold rounded transition-colors whitespace-nowrap ${
                    mobileSide === opt.id
                      ? 'bg-slate-900 text-white dark:bg-sky-600 dark:text-white'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Body: Adaptive Mobile Card-Rows (< md) + Precision Desktop Table (md+) */}
      {!collapsed && (
        <div className="flex-1 overflow-auto max-h-[68vh] xl:max-h-[72vh]">
          {loading ? (
            <div className="p-4 space-y-2">
              {Array.from({ length: 12 }).map((_, i) => (
                <div
                  key={i}
                  className="h-10 bg-slate-100 dark:bg-slate-800/60 rounded animate-pulse"
                />
              ))}
            </div>
          ) : filteredRows.length === 0 ? (
            <div className="py-14 px-6 text-center">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                No strikes match "{strikeQuery}"
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Clear the search filter or widen the strike depth.
              </p>
              <button
                type="button"
                onClick={() => setStrikeQuery('')}
                className="mt-3 px-4 py-2 text-xs font-semibold bg-slate-900 dark:bg-sky-600 text-white rounded-md hover:opacity-90 transition-opacity"
              >
                Reset Filter
              </button>
            </div>
          ) : (
            <>
              {/* MOBILE ADAPTIVE VIEW (< 768px) */}
              <div className="md:hidden divide-y divide-slate-200/80 dark:divide-slate-800/80">
                {filteredRows.map((row) => {
                  const isAtm = row.strike === atmStrike;
                  const ce = row.CE;
                  const pe = row.PE;
                  const ceKey = ce ? `${ce.exch}|${ce.token}` : '';
                  const peKey = pe ? `${pe.exch}|${pe.token}` : '';
                  const ceLp = (ceKey ? liveTicks[ceKey]?.lp : undefined) ?? ce?.lp ?? 0;
                  const peLp = (peKey ? liveTicks[peKey]?.lp : undefined) ?? pe?.lp ?? 0;
                  const ceOi = (ceKey ? liveTicks[ceKey]?.oi : undefined) ?? ce?.oi ?? 0;
                  const peOi = (peKey ? liveTicks[peKey]?.oi : undefined) ?? pe?.oi ?? 0;

                  const ceBuildup = ce ? classifyBuildup(ce, ceLp, ceOi) : null;
                  const peBuildup = pe ? classifyBuildup(pe, peLp, peOi) : null;

                  const rowMaxGamma = Math.max(ce?.gamma ?? 0, pe?.gamma ?? 0);
                  const isNearAtm = Math.abs(row.strike - atmStrike) <= cfg.step * 2;
                  const isHighGamma =
                    heatmapEnabled &&
                    stats.maxGamma > 0 &&
                    rowMaxGamma >= stats.highGammaThreshold &&
                    isNearAtm;

                  return (
                    <div
                      key={row.strike}
                      className={`p-3 space-y-2 ${
                        isAtm
                          ? 'bg-amber-500/10 dark:bg-amber-500/12'
                          : isHighGamma
                            ? 'bg-amber-500/[0.04] dark:bg-amber-500/[0.06]'
                            : ''
                      }`}
                    >
                      {/* Strike Header Line */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 font-mono tabular-nums">
                          <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                            {row.strike}
                          </span>
                          {isAtm && (
                            <span className="font-sans text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-800 dark:text-amber-200">
                              ATM
                            </span>
                          )}
                          {isHighGamma && (
                            <span className="font-sans text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-800 dark:text-amber-300">
                              High Γ {rowMaxGamma.toFixed(4)}
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {row.strike < spot ? 'CE ITM' : row.strike > spot ? 'PE ITM' : 'Spot'}
                        </span>
                      </div>

                      {/* CE / PE Adaptive Grid */}
                      <div
                        className={`grid gap-2 ${
                          mobileSide === 'both' ? 'grid-cols-2' : 'grid-cols-1'
                        }`}
                      >
                        {mobileSide !== 'PE' && ce && (
                          <div className="p-2 rounded-md border border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-[#0B1019]/70 space-y-1.5">
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                                CALL
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  onSelectContract({
                                    exch: ce.exch,
                                    token: ce.token,
                                    tsym: ce.tsym,
                                    subtitle: `${row.strike} CE · IV ${ce.iv.toFixed(1)}% · Δ ${ce.delta.toFixed(2)}`,
                                  })
                                }
                                className="font-mono tabular-nums text-sm font-bold text-slate-900 dark:text-white underline decoration-slate-300 dark:decoration-slate-600"
                              >
                                ₹{ceLp.toFixed(2)}
                              </button>
                            </div>

                            {ceBuildup && ceBuildup.type !== 'Neutral' && (
                              <div
                                title={ceBuildup.tooltip}
                                className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold leading-tight ${ceBuildup.badgeCls}`}
                              >
                                {ceBuildup.label}
                              </div>
                            )}

                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono tabular-nums">
                              <span className="text-slate-600 dark:text-slate-400">
                                OI {formatCompactIndian(ceOi)}
                              </span>
                              <span
                                className={`px-1 rounded ${
                                  heatmapEnabled
                                    ? getDeltaHeatClass(Math.abs(ce.delta), isHighGamma)
                                    : 'text-slate-500 dark:text-slate-400'
                                }`}
                              >
                                Δ {ce.delta.toFixed(2)}
                              </span>
                              <span
                                className={`px-1 rounded ${
                                  heatmapEnabled
                                    ? getIvHeatClass(ce.iv, stats.minIv, stats.maxIv)
                                    : 'text-slate-500 dark:text-slate-400'
                                }`}
                              >
                                IV {ce.iv.toFixed(1)}%
                              </span>
                            </div>

                            <div className="flex items-center gap-1.5 pt-0.5">
                              <button
                                type="button"
                                onClick={() =>
                                  onPaperTrade(
                                    {
                                      symbol,
                                      exch: ce.exch,
                                      token: ce.token,
                                      tsym: ce.tsym,
                                      strike: row.strike,
                                      optt: 'CE',
                                      expiryLabel,
                                      lotSize,
                                      ltp: ceLp,
                                    },
                                    'BUY',
                                  )
                                }
                                className="flex-1 py-1 text-[11px] font-semibold rounded bg-emerald-600 hover:bg-emerald-500 text-white"
                              >
                                Buy CE
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  onPaperTrade(
                                    {
                                      symbol,
                                      exch: ce.exch,
                                      token: ce.token,
                                      tsym: ce.tsym,
                                      strike: row.strike,
                                      optt: 'CE',
                                      expiryLabel,
                                      lotSize,
                                      ltp: ceLp,
                                    },
                                    'SELL',
                                  )
                                }
                                className="flex-1 py-1 text-[11px] font-semibold rounded bg-rose-600 hover:bg-rose-500 text-white"
                              >
                                Sell CE
                              </button>
                            </div>
                          </div>
                        )}

                        {mobileSide !== 'CE' && pe && (
                          <div className="p-2 rounded-md border border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-[#0B1019]/70 space-y-1.5">
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                                PUT
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  onSelectContract({
                                    exch: pe.exch,
                                    token: pe.token,
                                    tsym: pe.tsym,
                                    subtitle: `${row.strike} PE · IV ${pe.iv.toFixed(1)}% · Δ ${pe.delta.toFixed(2)}`,
                                  })
                                }
                                className="font-mono tabular-nums text-sm font-bold text-slate-900 dark:text-white underline decoration-slate-300 dark:decoration-slate-600"
                              >
                                ₹{peLp.toFixed(2)}
                              </button>
                            </div>

                            {peBuildup && peBuildup.type !== 'Neutral' && (
                              <div
                                title={peBuildup.tooltip}
                                className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold leading-tight ${peBuildup.badgeCls}`}
                              >
                                {peBuildup.label}
                              </div>
                            )}

                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono tabular-nums">
                              <span className="text-slate-600 dark:text-slate-400">
                                OI {formatCompactIndian(peOi)}
                              </span>
                              <span
                                className={`px-1 rounded ${
                                  heatmapEnabled
                                    ? getDeltaHeatClass(Math.abs(pe.delta), isHighGamma)
                                    : 'text-slate-500 dark:text-slate-400'
                                }`}
                              >
                                Δ {pe.delta.toFixed(2)}
                              </span>
                              <span
                                className={`px-1 rounded ${
                                  heatmapEnabled
                                    ? getIvHeatClass(pe.iv, stats.minIv, stats.maxIv)
                                    : 'text-slate-500 dark:text-slate-400'
                                }`}
                              >
                                IV {pe.iv.toFixed(1)}%
                              </span>
                            </div>

                            <div className="flex items-center gap-1.5 pt-0.5">
                              <button
                                type="button"
                                onClick={() =>
                                  onPaperTrade(
                                    {
                                      symbol,
                                      exch: pe.exch,
                                      token: pe.token,
                                      tsym: pe.tsym,
                                      strike: row.strike,
                                      optt: 'PE',
                                      expiryLabel,
                                      lotSize,
                                      ltp: peLp,
                                    },
                                    'BUY',
                                  )
                                }
                                className="flex-1 py-1 text-[11px] font-semibold rounded bg-emerald-600 hover:bg-emerald-500 text-white"
                              >
                                Buy PE
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  onPaperTrade(
                                    {
                                      symbol,
                                      exch: pe.exch,
                                      token: pe.token,
                                      tsym: pe.tsym,
                                      strike: row.strike,
                                      optt: 'PE',
                                      expiryLabel,
                                      lotSize,
                                      ltp: peLp,
                                    },
                                    'SELL',
                                  )
                                }
                                className="flex-1 py-1 text-[11px] font-semibold rounded bg-rose-600 hover:bg-rose-500 text-white"
                              >
                                Sell PE
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* DESKTOP / LAPTOP PRECISION TABLE (md+) */}
              <table className="hidden md:table w-full text-xs border-collapse">
                <thead className="sticky top-0 z-10 bg-slate-100 dark:bg-[#131B2A] text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th
                      className="py-2 px-2 text-right font-semibold cursor-help"
                      title="Active Call Open Interest (horizontal bar scales to max OI)"
                    >
                      Call OI
                    </th>
                    <th
                      className="py-2 px-2 text-right font-semibold hidden lg:table-cell cursor-help"
                      title="Intraday Change in Call Open Interest"
                    >
                      Chg OI
                    </th>
                    <th
                      className="py-2 px-1.5 text-center font-semibold cursor-help"
                      title="Call OI-Price Regime: Long Buildup, Short Buildup, Short Covering, Long Unwinding"
                    >
                      Status
                    </th>
                    <th
                      className="py-2 px-2 text-right font-semibold cursor-help"
                      title="Call Implied Volatility (%) — heatmap shaded when enabled"
                    >
                      IV%
                    </th>
                    <th
                      className="py-2 px-2 text-right font-semibold cursor-help"
                      title="Call Delta (Δ) — highlights near-ATM high-gamma transition when heatmap is enabled"
                    >
                      Δ
                    </th>
                    {showTheta && (
                      <th
                        className="py-2 px-2 text-right font-semibold hidden lg:table-cell cursor-help"
                        title="Call daily Theta (Θ) decay in ₹"
                      >
                        Θ
                      </th>
                    )}
                    <th
                      className="py-2 px-2 text-right font-semibold cursor-help"
                      title="Live Call LTP — click to chart, hover for quick Paper B/S"
                    >
                      CE LTP
                    </th>
                    <th
                      className="py-2 px-2.5 text-center font-bold bg-slate-200/75 dark:bg-slate-800/90 text-slate-900 dark:text-slate-100 cursor-help"
                      title={`Strike Price (${cfg.label} · Lot ${lotSize}) · Highlights High Gamma (Γ) near ATM`}
                    >
                      Strike
                    </th>
                    <th
                      className="py-2 px-2 text-left font-semibold cursor-help"
                      title="Live Put LTP — click to chart, hover for quick Paper B/S"
                    >
                      PE LTP
                    </th>
                    {showTheta && (
                      <th
                        className="py-2 px-2 text-left font-semibold hidden lg:table-cell cursor-help"
                        title="Put daily Theta (Θ) decay in ₹"
                      >
                        Θ
                      </th>
                    )}
                    <th
                      className="py-2 px-2 text-left font-semibold cursor-help"
                      title="Put Delta (Δ) — highlights near-ATM high-gamma transition when heatmap is enabled"
                    >
                      Δ
                    </th>
                    <th
                      className="py-2 px-2 text-left font-semibold cursor-help"
                      title="Put Implied Volatility (%) — heatmap shaded when enabled"
                    >
                      IV%
                    </th>
                    <th
                      className="py-2 px-1.5 text-center font-semibold cursor-help"
                      title="Put OI-Price Regime: Long Buildup, Short Buildup, Short Covering, Long Unwinding"
                    >
                      Status
                    </th>
                    <th
                      className="py-2 px-2 text-left font-semibold hidden lg:table-cell cursor-help"
                      title="Intraday Change in Put Open Interest"
                    >
                      Chg OI
                    </th>
                    <th
                      className="py-2 px-2 text-left font-semibold cursor-help"
                      title="Active Put Open Interest (horizontal bar scales to max OI)"
                    >
                      Put OI
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800/60 font-mono tabular-nums">
                  {filteredRows.map((row) => {
                    const isAtm = row.strike === atmStrike;
                    const isCeItm = row.strike < spot;
                    const isPeItm = row.strike > spot;

                    const ce = row.CE;
                    const pe = row.PE;
                    const ceKey = ce ? `${ce.exch}|${ce.token}` : '';
                    const peKey = pe ? `${pe.exch}|${pe.token}` : '';

                    const ceLp = (ceKey ? liveTicks[ceKey]?.lp : undefined) ?? ce?.lp ?? 0;
                    const peLp = (peKey ? liveTicks[peKey]?.lp : undefined) ?? pe?.lp ?? 0;
                    const ceOi = (ceKey ? liveTicks[ceKey]?.oi : undefined) ?? ce?.oi ?? 0;
                    const peOi = (peKey ? liveTicks[peKey]?.oi : undefined) ?? pe?.oi ?? 0;

                    const cePrev = ceKey ? prevTicks[ceKey] : undefined;
                    const pePrev = peKey ? prevTicks[peKey] : undefined;
                    const ceDir = cePrev !== undefined ? Math.sign(ceLp - cePrev) : 0;
                    const peDir = pePrev !== undefined ? Math.sign(peLp - pePrev) : 0;

                    const ceBarPct = Math.min(100, Math.round((ceOi / stats.maxOi) * 100));
                    const peBarPct = Math.min(100, Math.round((peOi / stats.maxOi) * 100));

                    const ceAnomaly = ceKey ? activeAnomaliesByKey[ceKey] : undefined;
                    const peAnomaly = peKey ? activeAnomaliesByKey[peKey] : undefined;

                    const ceSelected = Boolean(
                      ce && activeChart && activeChart.token === ce.token && activeChart.exch === ce.exch,
                    );
                    const peSelected = Boolean(
                      pe && activeChart && activeChart.token === pe.token && activeChart.exch === pe.exch,
                    );

                    const ceBuildup = ce ? classifyBuildup(ce, ceLp, ceOi) : null;
                    const peBuildup = pe ? classifyBuildup(pe, peLp, peOi) : null;

                    const rowMaxGamma = Math.max(ce?.gamma ?? 0, pe?.gamma ?? 0);
                    const isNearAtm = Math.abs(row.strike - atmStrike) <= cfg.step * 2;
                    const isHighGamma =
                      heatmapEnabled &&
                      stats.maxGamma > 0 &&
                      rowMaxGamma >= stats.highGammaThreshold &&
                      isNearAtm;

                    const ceBg = isAtm
                      ? 'bg-amber-500/10 dark:bg-amber-500/10'
                      : isHighGamma
                        ? 'bg-amber-500/[0.04] dark:bg-amber-500/[0.06]'
                        : isCeItm
                          ? 'bg-sky-50/60 dark:bg-sky-950/20'
                          : '';

                    const peBg = isAtm
                      ? 'bg-amber-500/10 dark:bg-amber-500/10'
                      : isHighGamma
                        ? 'bg-amber-500/[0.04] dark:bg-amber-500/[0.06]'
                        : isPeItm
                          ? 'bg-sky-50/60 dark:bg-sky-950/20'
                          : '';

                    return (
                      <tr
                        key={row.strike}
                        className={`hover:bg-slate-100/80 dark:hover:bg-slate-800/40 transition-colors ${
                          isHighGamma ? 'ring-1 ring-inset ring-amber-500/25' : ''
                        }`}
                      >
                        {/* CALL OI + Bar */}
                        <td
                          className={`relative py-2 px-2 text-right ${
                            ceAnomaly
                              ? 'bg-amber-500/20 dark:bg-amber-500/25 ring-1 ring-inset ring-amber-500/60'
                              : ceBg
                          }`}
                          title={ceAnomaly ? `${ceAnomaly.category}: ${ceAnomaly.summary}` : undefined}
                        >
                          <div
                            className="absolute inset-y-1 right-0 bg-rose-500/15 dark:bg-rose-500/20 pointer-events-none"
                            style={{ width: `${ceBarPct}%` }}
                          />
                          <div className="relative flex flex-col items-end leading-tight">
                            <span className="text-rose-700 dark:text-rose-300 font-medium">
                              {ce ? formatCompactIndian(ceOi) : '—'}
                            </span>
                            {ceAnomaly && (
                              <span className="font-sans text-[10px] font-bold text-amber-800 dark:text-amber-300">
                                {ceAnomaly.oiDelta > 0 ? '↑ Spike' : '↓ Cover'}
                              </span>
                            )}
                          </div>
                        </td>

                        {/* CALL Chg OI */}
                        <td
                          className={`py-2 px-2 text-right hidden lg:table-cell ${ceBg} ${
                            (ce?.oiChg ?? 0) >= 0
                              ? 'text-slate-600 dark:text-slate-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {ce ? formatSignedCompact(ce.oiChg) : '—'}
                        </td>

                        {/* CALL BUILDUP STATUS BADGE */}
                        <td className={`py-1.5 px-1.5 text-center font-sans ${ceBg}`}>
                          {ceBuildup && ceBuildup.type !== 'Neutral' ? (
                            <span
                              title={ceBuildup.tooltip}
                              className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap leading-none ${ceBuildup.badgeCls}`}
                            >
                              <span className="hidden 2xl:inline">{ceBuildup.label}</span>
                              <span className="2xl:hidden">{ceBuildup.shortLabel}</span>
                            </span>
                          ) : (
                            <span className="text-slate-400 text-[10px]">—</span>
                          )}
                        </td>

                        {/* CALL IV% (Heatmap cell) */}
                        <td
                          className={`py-2 px-2 text-right transition-colors ${
                            ce && heatmapEnabled
                              ? getIvHeatClass(ce.iv, stats.minIv, stats.maxIv)
                              : `text-slate-600 dark:text-slate-300 ${ceBg}`
                          }`}
                          title={ce ? `Call IV: ${ce.iv.toFixed(2)}%` : undefined}
                        >
                          {ce ? ce.iv.toFixed(1) : '—'}
                        </td>

                        {/* CALL Delta (Heatmap cell) */}
                        <td
                          className={`py-2 px-2 text-right transition-colors ${
                            ce && heatmapEnabled
                              ? getDeltaHeatClass(Math.abs(ce.delta), isHighGamma)
                              : `text-slate-500 dark:text-slate-400 ${ceBg}`
                          }`}
                          title={
                            ce
                              ? `Call Δ: ${ce.delta.toFixed(3)} · Γ: ${ce.gamma.toFixed(5)}${isHighGamma ? ' (High Gamma near ATM)' : ''}`
                              : undefined
                          }
                        >
                          {ce ? ce.delta.toFixed(2) : '—'}
                        </td>

                        {/* CALL Theta */}
                        {showTheta && (
                          <td
                            className={`py-2 px-2 text-right text-rose-600/80 dark:text-rose-400/80 hidden lg:table-cell ${ceBg}`}
                          >
                            {ce ? ce.theta.toFixed(1) : '—'}
                          </td>
                        )}

                        {/* CALL LTP + Quick B/S */}
                        <td className={`py-1.5 px-2 text-right ${ceBg}`}>
                          {ce ? (
                            <div className="inline-flex items-center justify-end gap-1 group">
                              <span className="hidden xl:inline-flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                                <button
                                  type="button"
                                  onClick={() =>
                                    onPaperTrade(
                                      {
                                        symbol,
                                        exch: ce.exch,
                                        token: ce.token,
                                        tsym: ce.tsym,
                                        strike: row.strike,
                                        optt: 'CE',
                                        expiryLabel,
                                        lotSize,
                                        ltp: ceLp,
                                      },
                                      'BUY',
                                    )
                                  }
                                  title={`Paper Buy ${ce.tsym}`}
                                  className="px-1.5 py-0.5 text-[10px] font-sans font-bold rounded bg-emerald-600 hover:bg-emerald-500 text-white"
                                >
                                  B
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    onPaperTrade(
                                      {
                                        symbol,
                                        exch: ce.exch,
                                        token: ce.token,
                                        tsym: ce.tsym,
                                        strike: row.strike,
                                        optt: 'CE',
                                        expiryLabel,
                                        lotSize,
                                        ltp: ceLp,
                                      },
                                      'SELL',
                                    )
                                  }
                                  title={`Paper Sell ${ce.tsym}`}
                                  className="px-1.5 py-0.5 text-[10px] font-sans font-bold rounded bg-rose-600 hover:bg-rose-500 text-white"
                                >
                                  S
                                </button>
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  onSelectContract({
                                    exch: ce.exch,
                                    token: ce.token,
                                    tsym: ce.tsym,
                                    subtitle: `Strike ${row.strike} CE · IV ${ce.iv.toFixed(1)}% · Δ ${ce.delta.toFixed(2)}`,
                                  })
                                }
                                className={`inline-flex items-center justify-end gap-1 px-1.5 py-1 rounded font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                                  ceSelected
                                    ? 'bg-sky-600 text-white'
                                    : ceDir > 0
                                      ? 'text-emerald-600 dark:text-emerald-400 hover:bg-slate-200/70 dark:hover:bg-slate-700/60'
                                      : ceDir < 0
                                        ? 'text-rose-600 dark:text-rose-400 hover:bg-slate-200/70 dark:hover:bg-slate-700/60'
                                        : 'text-slate-900 dark:text-slate-100 hover:bg-slate-200/70 dark:hover:bg-slate-700/60'
                                }`}
                                title={`Open ${ce.tsym} chart`}
                              >
                                {ceSelected && <LineChart className="w-3 h-3 shrink-0" />}
                                <span>{ceLp.toFixed(2)}</span>
                              </button>
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>

                        {/* STRIKE CENTER COLUMN (ATM + High-Gamma Indicator) */}
                        <td
                          className={`py-1.5 px-2.5 text-center font-bold border-x border-slate-200 dark:border-slate-800 ${
                            isAtm
                              ? 'bg-amber-500/20 dark:bg-amber-500/25 text-amber-900 dark:text-amber-100'
                              : isHighGamma
                                ? 'bg-amber-500/12 dark:bg-amber-500/16 text-amber-900 dark:text-amber-200'
                                : 'bg-slate-100/90 dark:bg-[#131B2A] text-slate-900 dark:text-slate-100'
                          }`}
                          title={
                            isHighGamma
                              ? `High-Gamma Near-ATM Strike · Peak Γ = ${rowMaxGamma.toFixed(5)}`
                              : `Strike ${row.strike}`
                          }
                        >
                          <div className="flex flex-col items-center leading-tight">
                            <span>{row.strike}</span>
                            {isAtm ? (
                              <span className="font-sans text-[9px] font-bold text-amber-800 dark:text-amber-300">
                                ATM{isHighGamma ? ' · High Γ' : ''}
                              </span>
                            ) : isHighGamma ? (
                              <span className="font-sans text-[9px] font-semibold text-amber-700 dark:text-amber-300">
                                High Γ
                              </span>
                            ) : null}
                          </div>
                        </td>

                        {/* PUT LTP + Quick B/S */}
                        <td className={`py-1.5 px-2 text-left ${peBg}`}>
                          {pe ? (
                            <div className="inline-flex items-center gap-1 group">
                              <button
                                type="button"
                                onClick={() =>
                                  onSelectContract({
                                    exch: pe.exch,
                                    token: pe.token,
                                    tsym: pe.tsym,
                                    subtitle: `Strike ${row.strike} PE · IV ${pe.iv.toFixed(1)}% · Δ ${pe.delta.toFixed(2)}`,
                                  })
                                }
                                className={`inline-flex items-center gap-1 px-1.5 py-1 rounded font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                                  peSelected
                                    ? 'bg-sky-600 text-white'
                                    : peDir > 0
                                      ? 'text-emerald-600 dark:text-emerald-400 hover:bg-slate-200/70 dark:hover:bg-slate-700/60'
                                      : peDir < 0
                                        ? 'text-rose-600 dark:text-rose-400 hover:bg-slate-200/70 dark:hover:bg-slate-700/60'
                                        : 'text-slate-900 dark:text-slate-100 hover:bg-slate-200/70 dark:hover:bg-slate-700/60'
                                }`}
                                title={`Open ${pe.tsym} chart`}
                              >
                                <span>{peLp.toFixed(2)}</span>
                                {peSelected && <LineChart className="w-3 h-3 shrink-0" />}
                              </button>
                              <span className="hidden xl:inline-flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                                <button
                                  type="button"
                                  onClick={() =>
                                    onPaperTrade(
                                      {
                                        symbol,
                                        exch: pe.exch,
                                        token: pe.token,
                                        tsym: pe.tsym,
                                        strike: row.strike,
                                        optt: 'PE',
                                        expiryLabel,
                                        lotSize,
                                        ltp: peLp,
                                      },
                                      'BUY',
                                    )
                                  }
                                  title={`Paper Buy ${pe.tsym}`}
                                  className="px-1.5 py-0.5 text-[10px] font-sans font-bold rounded bg-emerald-600 hover:bg-emerald-500 text-white"
                                >
                                  B
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    onPaperTrade(
                                      {
                                        symbol,
                                        exch: pe.exch,
                                        token: pe.token,
                                        tsym: pe.tsym,
                                        strike: row.strike,
                                        optt: 'PE',
                                        expiryLabel,
                                        lotSize,
                                        ltp: peLp,
                                      },
                                      'SELL',
                                    )
                                  }
                                  title={`Paper Sell ${pe.tsym}`}
                                  className="px-1.5 py-0.5 text-[10px] font-sans font-bold rounded bg-rose-600 hover:bg-rose-500 text-white"
                                >
                                  S
                                </button>
                              </span>
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>

                        {/* PUT Theta */}
                        {showTheta && (
                          <td
                            className={`py-2 px-2 text-left text-rose-600/80 dark:text-rose-400/80 hidden lg:table-cell ${peBg}`}
                          >
                            {pe ? pe.theta.toFixed(1) : '—'}
                          </td>
                        )}

                        {/* PUT Delta (Heatmap cell) */}
                        <td
                          className={`py-2 px-2 text-left transition-colors ${
                            pe && heatmapEnabled
                              ? getDeltaHeatClass(Math.abs(pe.delta), isHighGamma)
                              : `text-slate-500 dark:text-slate-400 ${peBg}`
                          }`}
                          title={
                            pe
                              ? `Put Δ: ${pe.delta.toFixed(3)} · Γ: ${pe.gamma.toFixed(5)}${isHighGamma ? ' (High Gamma near ATM)' : ''}`
                              : undefined
                          }
                        >
                          {pe ? pe.delta.toFixed(2) : '—'}
                        </td>

                        {/* PUT IV% (Heatmap cell) */}
                        <td
                          className={`py-2 px-2 text-left transition-colors ${
                            pe && heatmapEnabled
                              ? getIvHeatClass(pe.iv, stats.minIv, stats.maxIv)
                              : `text-slate-600 dark:text-slate-300 ${peBg}`
                          }`}
                          title={pe ? `Put IV: ${pe.iv.toFixed(2)}%` : undefined}
                        >
                          {pe ? pe.iv.toFixed(1) : '—'}
                        </td>

                        {/* PUT BUILDUP STATUS BADGE */}
                        <td className={`py-1.5 px-1.5 text-center font-sans ${peBg}`}>
                          {peBuildup && peBuildup.type !== 'Neutral' ? (
                            <span
                              title={peBuildup.tooltip}
                              className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap leading-none ${peBuildup.badgeCls}`}
                            >
                              <span className="hidden 2xl:inline">{peBuildup.label}</span>
                              <span className="2xl:hidden">{peBuildup.shortLabel}</span>
                            </span>
                          ) : (
                            <span className="text-slate-400 text-[10px]">—</span>
                          )}
                        </td>

                        {/* PUT Chg OI */}
                        <td
                          className={`py-2 px-2 text-left hidden lg:table-cell ${peBg} ${
                            (pe?.oiChg ?? 0) >= 0
                              ? 'text-slate-600 dark:text-slate-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {pe ? formatSignedCompact(pe.oiChg) : '—'}
                        </td>

                        {/* PUT OI + Bar */}
                        <td
                          className={`relative py-2 px-2 text-left ${
                            peAnomaly
                              ? 'bg-amber-500/20 dark:bg-amber-500/25 ring-1 ring-inset ring-amber-500/60'
                              : peBg
                          }`}
                          title={peAnomaly ? `${peAnomaly.category}: ${peAnomaly.summary}` : undefined}
                        >
                          <div
                            className="absolute inset-y-1 left-0 bg-emerald-500/15 dark:bg-emerald-500/20 pointer-events-none"
                            style={{ width: `${peBarPct}%` }}
                          />
                          <div className="relative flex flex-col items-start leading-tight">
                            <span className="text-emerald-700 dark:text-emerald-300 font-medium">
                              {pe ? formatCompactIndian(peOi) : '—'}
                            </span>
                            {peAnomaly && (
                              <span className="font-sans text-[10px] font-bold text-amber-800 dark:text-amber-300">
                                {peAnomaly.oiDelta > 0 ? '↑ Spike' : '↓ Cover'}
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </>
          )}
        </div>
      )}
    </section>
  );
}
