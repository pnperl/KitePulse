import { useMemo, useState } from 'react';
import { computeMaxPain } from '../lib/blackScholes.ts';
import { formatCompactIndian, formatSignedCompact } from '../lib/formatters.ts';
import type { OptionChainRow, TickUpdate } from '../types/market.ts';
import { CollapsibleSection } from './CollapsibleSection.tsx';

interface OiAnalyticsViewProps {
  rows: OptionChainRow[];
  atmStrike: number;
  liveTicks: Record<string, TickUpdate>;
  symbolLabel: string;
}

export function OiAnalyticsView({
  rows,
  atmStrike,
  liveTicks,
  symbolLabel,
}: OiAnalyticsViewProps) {
  const [hoveredStrike, setHoveredStrike] = useState<number | null>(null);
  const [oiMetric, setOiMetric] = useState<'total' | 'change'>('total');
  const [openSummary, setOpenSummary] = useState(true);
  const [openBars, setOpenBars] = useState(true);
  const [openPain, setOpenPain] = useState(true);

  const analytics = useMemo(() => {
    let totalCeOi = 0;
    let totalPeOi = 0;
    let totalCeChg = 0;
    let totalPeChg = 0;
    let maxBarVal = 1;

    const strikeBars = rows.map((r) => {
      const ceOi = r.CE ? (liveTicks[`${r.CE.exch}|${r.CE.token}`]?.oi ?? r.CE.oi) : 0;
      const peOi = r.PE ? (liveTicks[`${r.PE.exch}|${r.PE.token}`]?.oi ?? r.PE.oi) : 0;
      const ceChg = r.CE?.oiChg ?? 0;
      const peChg = r.PE?.oiChg ?? 0;

      totalCeOi += ceOi;
      totalPeOi += peOi;
      totalCeChg += ceChg;
      totalPeChg += peChg;

      if (oiMetric === 'total') {
        maxBarVal = Math.max(maxBarVal, ceOi, peOi);
      } else {
        maxBarVal = Math.max(maxBarVal, Math.abs(ceChg), Math.abs(peChg));
      }

      return { strike: r.strike, ceOi, peOi, ceChg, peChg };
    });

    const liveOiMap: Record<string, { oi?: number }> = {};
    for (const [k, v] of Object.entries(liveTicks)) {
      if (v.oi !== undefined) liveOiMap[k] = { oi: v.oi };
    }
    const maxPain = computeMaxPain(rows, liveOiMap);
    const maxPainCeiling = Math.max(1, ...maxPain.curve.map((p) => p.totalPain));

    return {
      totalCeOi,
      totalPeOi,
      totalCeChg,
      totalPeChg,
      maxBarVal,
      strikeBars,
      maxPain,
      maxPainCeiling,
    };
  }, [rows, liveTicks, oiMetric]);

  const focusedBar =
    analytics.strikeBars.find((b) => b.strike === hoveredStrike) ??
    analytics.strikeBars.find((b) => b.strike === atmStrike) ??
    analytics.strikeBars[0];

  const netOi = analytics.totalPeOi - analytics.totalCeOi;

  return (
    <div className="space-y-4">
      <CollapsibleSection
        title="OI Snapshot"
        summary={
          <span>
            CE {formatCompactIndian(analytics.totalCeOi)} · PE {formatCompactIndian(analytics.totalPeOi)} · Max Pain{' '}
            {analytics.maxPain.maxPainStrike ?? '--'}
          </span>
        }
        open={openSummary}
        onToggle={() => setOpenSummary((v) => !v)}
      >
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
          <div className="p-3.5">
            <div className="text-xs text-slate-500 dark:text-slate-400">Total Call OI</div>
            <div className="mt-1 text-base font-bold font-mono tabular-nums text-rose-600 dark:text-rose-400">
              {formatCompactIndian(analytics.totalCeOi)}
            </div>
            <div className="mt-0.5 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              Chg {formatSignedCompact(analytics.totalCeChg)}
            </div>
          </div>

          <div className="p-3.5">
            <div className="text-xs text-slate-500 dark:text-slate-400">Total Put OI</div>
            <div className="mt-1 text-base font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
              {formatCompactIndian(analytics.totalPeOi)}
            </div>
            <div className="mt-0.5 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              Chg {formatSignedCompact(analytics.totalPeChg)}
            </div>
          </div>

          <div className="p-3.5">
            <div className="text-xs text-slate-500 dark:text-slate-400">Net Put - Call OI</div>
            <div
              className={`mt-1 text-base font-bold font-mono tabular-nums ${
                netOi >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {formatSignedCompact(netOi)}
            </div>
            <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {netOi >= 0 ? 'Put writers leading' : 'Call writers leading'}
            </div>
          </div>

          <div className="p-3.5">
            <div className="text-xs text-slate-500 dark:text-slate-400">Max Pain Strike</div>
            <div className="mt-1 text-base font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400">
              {analytics.maxPain.maxPainStrike ?? '--'}
            </div>
            <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Minimum writer payout
            </div>
          </div>
        </div>
      </CollapsibleSection>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        <div className={openPain ? 'xl:col-span-7' : 'xl:col-span-12'}>
          <CollapsibleSection
            title={`${symbolLabel} Open Interest by Strike`}
            open={openBars}
            onToggle={() => setOpenBars((v) => !v)}
            actions={
              <div className="flex items-center p-0.5 bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 rounded-md">
                <button
                  type="button"
                  onClick={() => setOiMetric('total')}
                  className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap shrink-0 transition-colors ${
                    oiMetric === 'total'
                      ? 'bg-slate-900 text-white dark:bg-sky-600 dark:text-white shadow-xs'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Total OI
                </button>
                <button
                  type="button"
                  onClick={() => setOiMetric('change')}
                  className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap shrink-0 transition-colors ${
                    oiMetric === 'change'
                      ? 'bg-slate-900 text-white dark:bg-sky-600 dark:text-white shadow-xs'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Chg OI
                </button>
              </div>
            }
            bodyClassName="p-4"
          >
            {focusedBar && (
              <div className="flex flex-wrap items-center gap-4 pb-3 mb-3 border-b border-slate-200/70 dark:border-slate-800/70 text-xs font-mono tabular-nums">
                <span className="font-sans font-semibold text-slate-900 dark:text-slate-100">
                  Strike {focusedBar.strike}
                  {focusedBar.strike === atmStrike ? ' (ATM)' : ''}
                </span>
                <span className="text-rose-600 dark:text-rose-400">
                  CE: {oiMetric === 'total' ? formatCompactIndian(focusedBar.ceOi) : formatSignedCompact(focusedBar.ceChg)}
                </span>
                <span className="text-emerald-600 dark:text-emerald-400">
                  PE: {oiMetric === 'total' ? formatCompactIndian(focusedBar.peOi) : formatSignedCompact(focusedBar.peChg)}
                </span>
                <span className="text-slate-500 dark:text-slate-400">
                  PCR: {focusedBar.ceOi > 0 ? (focusedBar.peOi / focusedBar.ceOi).toFixed(2) : '--'}
                </span>
              </div>
            )}

            <div className="space-y-1.5 max-h-[52vh] overflow-y-auto pr-1">
              {analytics.strikeBars.map((bar) => {
                const ceVal = oiMetric === 'total' ? bar.ceOi : Math.abs(bar.ceChg);
                const peVal = oiMetric === 'total' ? bar.peOi : Math.abs(bar.peChg);
                const ceWidth = Math.min(100, Math.round((ceVal / analytics.maxBarVal) * 100));
                const peWidth = Math.min(100, Math.round((peVal / analytics.maxBarVal) * 100));
                const isAtm = bar.strike === atmStrike;
                const isHovered = bar.strike === hoveredStrike;

                return (
                  <div
                    key={bar.strike}
                    onMouseEnter={() => setHoveredStrike(bar.strike)}
                    className={`grid grid-cols-12 items-center gap-2 py-1 px-2 rounded transition-colors ${
                      isHovered
                        ? 'bg-slate-100 dark:bg-slate-800/70'
                        : isAtm
                          ? 'bg-amber-500/10'
                          : ''
                    }`}
                  >
                    <div className="col-span-5 flex items-center justify-end gap-2">
                      <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 w-14 text-right">
                        {oiMetric === 'total'
                          ? formatCompactIndian(bar.ceOi)
                          : formatSignedCompact(bar.ceChg)}
                      </span>
                      <div className="flex-1 h-4 bg-slate-100 dark:bg-slate-800/70 rounded-sm overflow-hidden flex justify-end">
                        <div
                          className="h-full bg-rose-500/80 dark:bg-rose-500/75 rounded-sm transition-all duration-150"
                          style={{ width: `${ceWidth}%` }}
                        />
                      </div>
                    </div>

                    <div
                      className={`col-span-2 text-center text-xs font-mono font-bold tabular-nums ${
                        isAtm
                          ? 'text-amber-600 dark:text-amber-300'
                          : 'text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {bar.strike}
                    </div>

                    <div className="col-span-5 flex items-center gap-2">
                      <div className="flex-1 h-4 bg-slate-100 dark:bg-slate-800/70 rounded-sm overflow-hidden">
                        <div
                          className="h-full bg-emerald-500/80 dark:bg-emerald-500/75 rounded-sm transition-all duration-150"
                          style={{ width: `${peWidth}%` }}
                        />
                      </div>
                      <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 w-14 text-left">
                        {oiMetric === 'total'
                          ? formatCompactIndian(bar.peOi)
                          : formatSignedCompact(bar.peChg)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </CollapsibleSection>
        </div>

        <div className={openBars ? 'xl:col-span-5' : 'xl:col-span-12'}>
          <CollapsibleSection
            title="Max Pain Expiry Curve"
            summary={<span>{analytics.maxPain.maxPainStrike ?? '--'}</span>}
            open={openPain}
            onToggle={() => setOpenPain((v) => !v)}
            bodyClassName="p-4"
          >
            <div className="w-full h-56 flex items-end gap-1 pt-4 pb-2 border-b border-slate-200 dark:border-slate-800">
              {analytics.maxPain.curve.map((pt) => {
                const heightPct = Math.max(
                  6,
                  Math.round((pt.totalPain / analytics.maxPainCeiling) * 100),
                );
                const isMin = pt.strike === analytics.maxPain.maxPainStrike;
                const isAtm = pt.strike === atmStrike;
                return (
                  <div
                    key={pt.strike}
                    className="flex-1 h-full flex flex-col justify-end items-center group relative"
                    onMouseEnter={() => setHoveredStrike(pt.strike)}
                  >
                    <div
                      className={`w-full rounded-t-xs transition-all duration-150 ${
                        isMin
                          ? 'bg-amber-500'
                          : isAtm
                            ? 'bg-sky-500/80'
                            : 'bg-slate-300 dark:bg-slate-700 group-hover:bg-sky-500/60'
                      }`}
                      style={{ height: `${heightPct}%` }}
                      title={`Strike ${pt.strike}: Total Pain ${formatCompactIndian(pt.totalPain)}`}
                    />
                  </div>
                );
              })}
            </div>

            <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-2">
              <span>{analytics.maxPain.curve[0]?.strike ?? ''}</span>
              <span className="text-amber-600 dark:text-amber-400 font-semibold">
                Max Pain: {analytics.maxPain.maxPainStrike ?? '--'}
              </span>
              <span>
                {analytics.maxPain.curve[analytics.maxPain.curve.length - 1]?.strike ?? ''}
              </span>
            </div>

            <div className="mt-4 pt-3 border-t border-slate-200 dark:border-slate-800 grid grid-cols-2 gap-3 text-xs">
              <div>
                <div className="text-slate-500 dark:text-slate-400">Key Call Wall</div>
                <div className="mt-1 font-mono font-bold text-rose-600 dark:text-rose-400">
                  {analytics.strikeBars.reduce(
                    (best, cur) => (cur.ceOi > best.ceOi ? cur : best),
                    analytics.strikeBars[0] || { strike: 0, ceOi: 0 },
                  )?.strike || '--'}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Key Put Wall</div>
                <div className="mt-1 font-mono font-bold text-emerald-600 dark:text-emerald-400">
                  {analytics.strikeBars.reduce(
                    (best, cur) => (cur.peOi > best.peOi ? cur : best),
                    analytics.strikeBars[0] || { strike: 0, peOi: 0 },
                  )?.strike || '--'}
                </div>
              </div>
            </div>
          </CollapsibleSection>
        </div>
      </div>
    </div>
  );
}
