import { useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { CollapsibleSection } from './CollapsibleSection.tsx';
import type {
  SrTimeframe,
  SupportResistanceResponse,
  VerifiedSrLevel,
} from '../types/market.ts';

type TfFilter = 'ALL' | SrTimeframe;

interface SupportResistancePanelProps {
  symbolLabel: string;
  data: SupportResistanceResponse | null;
  liveSpot: number;
  loading: boolean;
  open: boolean;
  onToggle: () => void;
  onRefresh: () => void;
  onInspectSpotChart?: () => void;
}

const TF_FILTERS: Array<{ id: TfFilter; label: string }> = [
  { id: 'ALL', label: 'All MTF' },
  { id: '5m', label: '5m' },
  { id: '15m', label: '15m' },
  { id: '1H', label: '1H' },
  { id: '1D', label: '1D' },
];

function formatPrice(val: number): string {
  return val.toLocaleString('en-IN', {
    minimumFractionDigits: val >= 1000 ? 1 : 2,
    maximumFractionDigits: 2,
  });
}

function formatAge(unixSec: number): string {
  if (!unixSec) return '--';
  const diffMin = Math.max(1, Math.round((Date.now() / 1000 - unixSec) / 60));
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 48) return `${diffHr}h ago`;
  const diffDays = Math.round(diffHr / 24);
  return `${diffDays}d ago`;
}

function LevelRow({
  level,
  liveSpot,
  onInspect,
}: {
  level: VerifiedSrLevel;
  liveSpot: number;
  onInspect?: () => void;
}) {
  const isRes = level.type === 'resistance';
  const spot = liveSpot > 0 ? liveSpot : level.price - level.distancePts;
  const distPts = Number((level.price - spot).toFixed(2));
  const distPct = spot > 0 ? Number(((distPts / spot) * 100).toFixed(2)) : level.distancePct;
  const isNear = Math.abs(distPct) <= 0.5;

  const tierTone =
    level.tier === 'Strong'
      ? isRes
        ? 'bg-rose-500/14 text-rose-700 dark:text-rose-300 border-rose-500/30'
        : 'bg-emerald-500/14 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
      : 'bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700';

  return (
    <div
      onClick={onInspect}
      role={onInspect ? 'button' : undefined}
      tabIndex={onInspect ? 0 : undefined}
      onKeyDown={
        onInspect
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onInspect();
              }
            }
          : undefined
      }
      title={`${level.label} (${level.tier} · Score ${level.strength}/100) · Zone ₹${formatPrice(level.zoneLow)}–₹${formatPrice(level.zoneHigh)} · ${level.reason} · Last tested ${formatAge(level.lastTestedAt)}`}
      className={`px-3 py-2 rounded-md border transition-colors ${
        onInspect ? 'cursor-pointer' : ''
      } ${
        isNear
          ? isRes
            ? 'border-rose-400/70 dark:border-rose-700/80 bg-rose-50/45 dark:bg-rose-950/20'
            : 'border-emerald-400/70 dark:border-emerald-700/80 bg-emerald-50/45 dark:bg-emerald-950/20'
          : 'border-slate-200/80 dark:border-slate-800/80 bg-slate-50/50 dark:bg-[#0B0F17]/60 hover:border-slate-300 dark:hover:border-slate-700'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`px-1.5 py-0.5 text-[10px] font-mono font-bold rounded border shrink-0 ${tierTone}`}
          >
            {level.label}
          </span>
          <span className="font-mono text-sm font-bold tabular-nums text-slate-900 dark:text-slate-100">
            ₹{formatPrice(level.price)}
          </span>
          <span className="hidden sm:inline text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
            ({formatPrice(level.zoneLow)}–{formatPrice(level.zoneHigh)})
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0 font-mono tabular-nums text-[11px]">
          <span
            className={`font-semibold ${
              isRes ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'
            }`}
          >
            {distPct >= 0 ? '+' : ''}
            {distPct.toFixed(2)}%
          </span>
          <span className="text-[10px] text-slate-500 dark:text-slate-400">
            ({distPts >= 0 ? '+' : ''}
            {distPts.toFixed(0)})
          </span>
        </div>
      </div>

      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[10px]">
        <div className="flex flex-wrap items-center gap-1">
          {level.timeframes.map((tf) => (
            <span
              key={tf}
              className={`px-1.5 py-0.25 rounded font-mono font-semibold ${
                tf === '1D' || tf === '1H'
                  ? 'bg-sky-500/14 text-sky-700 dark:text-sky-300'
                  : 'bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              {tf}
            </span>
          ))}
          {level.polarityFlip && (
            <span
              className="px-1.5 py-0.25 rounded font-medium bg-amber-500/15 text-amber-800 dark:text-amber-300"
              title="Role Reversal: Verified both as former Resistance and Support"
            >
              S↔R Flip
            </span>
          )}
          {level.oiConfluence && (
            <span
              className="px-1.5 py-0.25 rounded font-medium bg-indigo-500/14 text-indigo-700 dark:text-indigo-300"
              title={`Live Option Chain OI Wall aligns with this chart level: ${level.oiConfluence}`}
            >
              OI Wall
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 font-mono tabular-nums text-slate-500 dark:text-slate-400">
          <span>
            {level.touches}T · {level.rejections} rej
          </span>
          <span className="text-slate-300 dark:text-slate-700">·</span>
          <span
            className={`font-semibold ${
              level.tier === 'Strong'
                ? 'text-slate-900 dark:text-slate-100'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            {level.strength}/100
          </span>
        </div>
      </div>
    </div>
  );
}

export function SupportResistancePanel({
  symbolLabel,
  data,
  liveSpot,
  loading,
  open,
  onToggle,
  onRefresh,
  onInspectSpotChart,
}: SupportResistancePanelProps) {
  const [tfFilter, setTfFilter] = useState<TfFilter>('ALL');

  const spot = liveSpot > 0 ? liveSpot : data?.spot ?? 0;

  const filteredResistances = useMemo(() => {
    if (!data) return [];
    if (tfFilter === 'ALL') return data.resistances;
    return data.resistances.filter((r) => r.timeframes.includes(tfFilter));
  }, [data, tfFilter]);

  const filteredSupports = useMemo(() => {
    if (!data) return [];
    if (tfFilter === 'ALL') return data.supports;
    return data.supports.filter((s) => s.timeframes.includes(tfFilter));
  }, [data, tfFilter]);

  const s1 = filteredSupports[0] || data?.nearestSupport || null;
  const r1 = filteredResistances[0] || data?.nearestResistance || null;

  // Position of live spot between S1 (0%) and R1 (100%)
  const spotBetweenPct = useMemo(() => {
    if (!s1 || !r1 || r1.price <= s1.price || spot <= 0) return 50;
    const raw = ((spot - s1.price) / (r1.price - s1.price)) * 100;
    return Math.max(4, Math.min(96, raw));
  }, [s1, r1, spot]);

  const collapsedSummary = useMemo(() => {
    if (loading && !data) return <span>Verifying 5m · 15m · 1H · 1D levels…</span>;
    if (!s1 && !r1) return <span>No verified levels yet</span>;
    return (
      <span className="flex items-center gap-2 whitespace-nowrap">
        {s1 && (
          <span className="text-emerald-600 dark:text-emerald-400">
            S1 ₹{formatPrice(s1.price)} ({s1.timeframes.join('+')})
          </span>
        )}
        {s1 && r1 && <span className="text-slate-300 dark:text-slate-700">·</span>}
        {r1 && (
          <span className="text-rose-600 dark:text-rose-400">
            R1 ₹{formatPrice(r1.price)} ({r1.timeframes.join('+')})
          </span>
        )}
      </span>
    );
  }, [loading, data, s1, r1]);

  return (
    <CollapsibleSection
      title="Verified Support & Resistance"
      subtitle={`${symbolLabel} · 5m / 15m / 1H / 1D`}
      summary={collapsedSummary}
      open={open}
      onToggle={onToggle}
      actions={
        <div className="flex items-center gap-1.5">
          <div className="flex items-center p-0.5 bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 rounded">
            {TF_FILTERS.map((tf) => (
              <button
                key={tf.id}
                type="button"
                onClick={() => setTfFilter(tf.id)}
                className={`px-2 py-0.5 text-[11px] font-medium rounded-xs transition-colors whitespace-nowrap ${
                  tfFilter === tf.id
                    ? 'bg-slate-900 dark:bg-sky-600 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {tf.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            title="Re-verify Support & Resistance levels across all 4 timeframes"
            className="p-1.5 rounded border border-slate-200 dark:border-slate-800 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 transition-colors"
            aria-label="Refresh verified Support & Resistance levels"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      }
      bodyClassName="p-3.5 space-y-3"
    >
      {loading && !data ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 animate-pulse">
          <div className="h-28 rounded-md bg-slate-100 dark:bg-slate-800/50" />
          <div className="h-28 rounded-md bg-slate-100 dark:bg-slate-800/50" />
        </div>
      ) : !data ? (
        <div className="text-xs text-slate-500 dark:text-slate-400 py-2">
          Unable to verify multi-timeframe levels right now. Click refresh to retry.
        </div>
      ) : (
        <>
          {/* Timeframe Trend Alignment + S1 ↔ Spot ↔ R1 Proximity Gauge */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-2.5 border-b border-slate-200/80 dark:border-slate-800/80">
            {/* 4-Timeframe Trend Strip */}
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono tabular-nums">
              {data.timeframeSummaries.map((tf) => {
                const tone =
                  tf.trend === 'Uptrend'
                    ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border-emerald-500/25'
                    : tf.trend === 'Downtrend'
                      ? 'text-rose-700 dark:text-rose-300 bg-rose-500/10 border-rose-500/25'
                      : 'text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700';
                const arrow = tf.trend === 'Uptrend' ? '↑' : tf.trend === 'Downtrend' ? '↓' : '→';
                return (
                  <button
                    key={tf.timeframe}
                    type="button"
                    onClick={() => setTfFilter(tfFilter === tf.timeframe ? 'ALL' : tf.timeframe)}
                    title={`${tf.timeframe} (${tf.candleCount} verified bars) · Trend: ${tf.trend}${tf.nearestSupport ? ` · S: ₹${formatPrice(tf.nearestSupport)}` : ''}${tf.nearestResistance ? ` · R: ₹${formatPrice(tf.nearestResistance)}` : ''}`}
                    className={`px-2 py-0.5 rounded border transition-opacity ${tone} ${
                      tfFilter !== 'ALL' && tfFilter !== tf.timeframe ? 'opacity-50' : ''
                    }`}
                  >
                    <span className="font-bold">{tf.timeframe}</span>{' '}
                    <span>
                      {arrow} {tf.trend}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* S1 ← Spot → R1 Visual Range Bar */}
            {s1 && r1 && (
              <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums shrink-0">
                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                  S1 {formatPrice(s1.price)}
                </span>
                <div className="relative w-28 sm:w-36 h-1.5 rounded-full bg-slate-200 dark:bg-slate-800">
                  <div
                    className="absolute inset-y-0 left-0 rounded-l-full bg-emerald-500/35"
                    style={{ width: `${spotBetweenPct}%` }}
                  />
                  <div
                    className="absolute inset-y-0 right-0 rounded-r-full bg-rose-500/35"
                    style={{ width: `${100 - spotBetweenPct}%` }}
                  />
                  <span
                    className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-sky-500 ring-2 ring-white dark:ring-[#0F1520]"
                    style={{ left: `${spotBetweenPct}%` }}
                    title={`Live Spot: ₹${formatPrice(spot)}`}
                  />
                </div>
                <span className="text-rose-600 dark:text-rose-400 font-semibold">
                  R1 {formatPrice(r1.price)}
                </span>
              </div>
            )}
          </div>

          {/* Proximity Guidance Note */}
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            {data.proximityNote}
          </p>

          {/* Two-Column Verified Resistance & Support Ladder */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
            {/* Resistance Column */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-400">
                <span>Verified Resistance (Above Spot)</span>
                <span className="font-mono font-normal text-slate-400">
                  {filteredResistances.length} zone{filteredResistances.length === 1 ? '' : 's'}
                </span>
              </div>
              {filteredResistances.length === 0 ? (
                <div className="px-3 py-3 text-xs text-slate-500 dark:text-slate-400 rounded-md border border-dashed border-slate-200 dark:border-slate-800">
                  No verified resistance zones on {tfFilter} above current spot (price near highs).
                </div>
              ) : (
                <div className="space-y-1.5">
                  {filteredResistances.map((lv) => (
                    <LevelRow
                      key={lv.id}
                      level={lv}
                      liveSpot={spot}
                      onInspect={onInspectSpotChart}
                    />
                  ))}
                </div>
              )}
            </div>

            {/* Support Column */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                <span>Verified Support (Below Spot)</span>
                <span className="font-mono font-normal text-slate-400">
                  {filteredSupports.length} zone{filteredSupports.length === 1 ? '' : 's'}
                </span>
              </div>
              {filteredSupports.length === 0 ? (
                <div className="px-3 py-3 text-xs text-slate-500 dark:text-slate-400 rounded-md border border-dashed border-slate-200 dark:border-slate-800">
                  No verified support zones on {tfFilter} below current spot (price near lows).
                </div>
              ) : (
                <div className="space-y-1.5">
                  {filteredSupports.map((lv) => (
                    <LevelRow
                      key={lv.id}
                      level={lv}
                      liveSpot={spot}
                      onInspect={onInspectSpotChart}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </CollapsibleSection>
  );
}
