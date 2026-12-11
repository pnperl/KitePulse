import { useEffect, useMemo, useState } from 'react';
import { blackScholesPrice } from '../lib/blackScholes.ts';
import type { OptionChainRow } from '../types/market.ts';
import { CollapsibleSection } from './CollapsibleSection.tsx';

interface GreeksLabViewProps {
  rows: OptionChainRow[];
  spot: number;
  atmStrike: number;
  dteDays: number;
  symbolLabel: string;
}

export function GreeksLabView({
  rows,
  spot,
  atmStrike,
  dteDays,
  symbolLabel,
}: GreeksLabViewProps) {
  const [spotShift, setSpotShift] = useState(0);
  const [ivShift, setIvShift] = useState(0);
  const [dteOverride, setDteOverride] = useState<number | null>(null);
  const [openSmile, setOpenSmile] = useState(true);
  const [openScenario, setOpenScenario] = useState(true);
  const [openMatrix, setOpenMatrix] = useState(true);

  useEffect(() => {
    setSpotShift(0);
    setIvShift(0);
    setDteOverride(null);
  }, [symbolLabel, dteDays]);

  const effectiveDte = dteOverride ?? Number(dteDays.toFixed(1));

  // Proportional spot shift bounds (±5% of underlying spot) so MCX Natural Gas / Crude / Gold / Nifty all scale cleanly
  const { maxShift, shiftStep } = useMemo(() => {
    const base = Math.max(50, spot || atmStrike || 1000);
    const rawStep = base * 0.0025;
    const step =
      rawStep >= 100
        ? Math.round(rawStep / 50) * 50
        : rawStep >= 10
          ? Math.round(rawStep / 5) * 5
          : Math.max(1, Math.round(rawStep));
    const max = Math.max(step * 10, Math.round((base * 0.05) / step) * step);
    return { maxShift: max, shiftStep: step };
  }, [spot, atmStrike]);

  const smileData = useMemo(() => {
    const valid = rows.filter((r) => (r.CE?.iv ?? 0) > 0 || (r.PE?.iv ?? 0) > 0);
    if (!valid.length) return { points: [], minIv: 10, maxIv: 25 };

    let minIv = Infinity;
    let maxIv = 0;
    for (const r of valid) {
      if (r.CE && r.CE.iv > 0) {
        minIv = Math.min(minIv, r.CE.iv);
        maxIv = Math.max(maxIv, r.CE.iv);
      }
      if (r.PE && r.PE.iv > 0) {
        minIv = Math.min(minIv, r.PE.iv);
        maxIv = Math.max(maxIv, r.PE.iv);
      }
    }
    const pad = Math.max(1.5, (maxIv - minIv) * 0.2);
    return {
      points: valid,
      minIv: Math.max(0, minIv - pad),
      maxIv: maxIv + pad,
    };
  }, [rows]);

  const scenarioRows = useMemo(() => {
    const simSpot = Math.max(1, spot + spotShift);
    const simT = Math.max(0.05, effectiveDte) / 365.0;

    return rows.map((r) => {
      const ceBaseIv = (r.CE?.iv || 14) / 100;
      const peBaseIv = (r.PE?.iv || 14) / 100;
      const ceSimIv = Math.max(0.02, ceBaseIv + ivShift / 100);
      const peSimIv = Math.max(0.02, peBaseIv + ivShift / 100);

      const ceSim = blackScholesPrice(simSpot, r.strike, simT, 0.07, ceSimIv, 'CE');
      const peSim = blackScholesPrice(simSpot, r.strike, simT, 0.07, peSimIv, 'PE');

      return {
        strike: r.strike,
        ceLive: r.CE?.lp ?? 0,
        peLive: r.PE?.lp ?? 0,
        ceIv: Number((ceSimIv * 100).toFixed(2)),
        peIv: Number((peSimIv * 100).toFixed(2)),
        ceSim,
        peSim,
      };
    });
  }, [rows, spot, spotShift, ivShift, effectiveDte]);

  const svgWidth = 640;
  const svgHeight = 200;
  const padX = 36;
  const padY = 18;
  const plotW = svgWidth - padX * 2;
  const plotH = svgHeight - padY * 2;

  const toX = (idx: number, total: number) =>
    total <= 1 ? padX : padX + (idx / (total - 1)) * plotW;
  const toY = (iv: number) => {
    const span = Math.max(1, smileData.maxIv - smileData.minIv);
    return padY + plotH - ((iv - smileData.minIv) / span) * plotH;
  };

  const cePolyline = smileData.points
    .map((r, i) => (r.CE && r.CE.iv > 0 ? `${toX(i, smileData.points.length)},${toY(r.CE.iv)}` : null))
    .filter(Boolean)
    .join(' ');

  const pePolyline = smileData.points
    .map((r, i) => (r.PE && r.PE.iv > 0 ? `${toX(i, smileData.points.length)},${toY(r.PE.iv)}` : null))
    .filter(Boolean)
    .join(' ');

  const isScenarioModified = spotShift !== 0 || ivShift !== 0 || dteOverride !== null;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* IV Smile & Skew Curve */}
        <div className={openScenario ? 'xl:col-span-7' : 'xl:col-span-12'}>
          <CollapsibleSection
            title={`${symbolLabel} Implied Volatility Smile`}
            subtitle={`Black-Scholes IV% · DTE ${dteDays.toFixed(1)}d`}
            open={openSmile}
            onToggle={() => setOpenSmile((v) => !v)}
            actions={
              <div className="flex items-center gap-3 text-xs">
                <span className="text-rose-600 dark:text-rose-400 font-medium">Call IV%</span>
                <span className="text-emerald-600 dark:text-emerald-400 font-medium">Put IV%</span>
              </div>
            }
            bodyClassName="p-4"
          >
            <div className="w-full overflow-x-auto">
              <svg viewBox={`0 0 ${svgWidth} ${svgHeight}`} className="w-full h-52">
                {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                  const y = padY + frac * plotH;
                  const labelVal = smileData.maxIv - frac * (smileData.maxIv - smileData.minIv);
                  return (
                    <g key={frac}>
                      <line
                        x1={padX}
                        x2={svgWidth - padX}
                        y1={y}
                        y2={y}
                        className="stroke-slate-200 dark:stroke-slate-800"
                        strokeWidth="1"
                      />
                      <text
                        x={padX - 6}
                        y={y + 3}
                        textAnchor="end"
                        className="fill-slate-400 text-[10px] font-mono"
                      >
                        {labelVal.toFixed(1)}%
                      </text>
                    </g>
                  );
                })}

                {smileData.points.map((r, i) =>
                  r.strike === atmStrike ? (
                    <line
                      key="atm-line"
                      x1={toX(i, smileData.points.length)}
                      x2={toX(i, smileData.points.length)}
                      y1={padY}
                      y2={svgHeight - padY}
                      className="stroke-amber-500/70"
                      strokeDasharray="4 3"
                      strokeWidth="1.5"
                    />
                  ) : null,
                )}

                {cePolyline && (
                  <polyline fill="none" stroke="#f43f5e" strokeWidth="2" points={cePolyline} />
                )}
                {pePolyline && (
                  <polyline fill="none" stroke="#10b981" strokeWidth="2" points={pePolyline} />
                )}
              </svg>
            </div>
            <div className="flex justify-between px-8 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              <span>{smileData.points[0]?.strike ?? ''}</span>
              <span className="text-amber-600 dark:text-amber-400">ATM {atmStrike}</span>
              <span>{smileData.points[smileData.points.length - 1]?.strike ?? ''}</span>
            </div>
          </CollapsibleSection>
        </div>

        {/* Interactive Black-Scholes Scenario Simulator */}
        <div className={openSmile ? 'xl:col-span-5' : 'xl:col-span-12'}>
          <CollapsibleSection
            title="Black-Scholes Scenario Controls"
            subtitle="Stress-test option prices & Greeks"
            open={openScenario}
            onToggle={() => setOpenScenario((v) => !v)}
            actions={
              isScenarioModified ? (
                <button
                  type="button"
                  onClick={() => {
                    setSpotShift(0);
                    setIvShift(0);
                    setDteOverride(null);
                  }}
                  className="text-xs text-sky-600 dark:text-sky-400 hover:underline font-medium"
                >
                  Reset
                </button>
              ) : undefined
            }
            bodyClassName="p-4 space-y-4"
          >
            <div>
              <div className="flex justify-between text-xs mb-1.5">
                <span className="text-slate-600 dark:text-slate-300">Spot Price Shift</span>
                <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {spotShift >= 0 ? `+${spotShift}` : spotShift} ({(spot + spotShift).toFixed(1)})
                </span>
              </div>
              <input
                type="range"
                min={-maxShift}
                max={maxShift}
                step={shiftStep}
                value={spotShift}
                onChange={(e) => setSpotShift(Number(e.target.value))}
                className="w-full accent-sky-600 cursor-pointer"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1.5">
                <span className="text-slate-600 dark:text-slate-300">IV Shift (Vega Impact)</span>
                <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {ivShift >= 0 ? `+${ivShift.toFixed(1)}` : ivShift.toFixed(1)}%
                </span>
              </div>
              <input
                type="range"
                min={-8}
                max={12}
                step={0.5}
                value={ivShift}
                onChange={(e) => setIvShift(Number(e.target.value))}
                className="w-full accent-sky-600 cursor-pointer"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1.5">
                <span className="text-slate-600 dark:text-slate-300">Days to Expiry (Theta Decay)</span>
                <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {effectiveDte.toFixed(1)} days
                </span>
              </div>
              <input
                type="range"
                min={0.1}
                max={Math.max(30, Math.ceil(dteDays + 10))}
                step={0.5}
                value={effectiveDte}
                onChange={(e) => setDteOverride(Number(e.target.value))}
                className="w-full accent-sky-600 cursor-pointer"
              />
            </div>
          </CollapsibleSection>
        </div>
      </div>

      {/* Full 5-Greek Matrix Table */}
      <CollapsibleSection
        title={`Full Greeks Matrix ${isScenarioModified ? '(Scenario Active)' : '(Live Chain)'}`}
        summary={
          <span>
            Spot {(spot + spotShift).toFixed(1)} · DTE {effectiveDte.toFixed(1)}d
          </span>
        }
        open={openMatrix}
        onToggle={() => setOpenMatrix((v) => !v)}
      >
        <div className="overflow-x-auto max-h-[54vh]">
          <table className="w-full text-xs border-collapse font-mono tabular-nums">
            <thead className="sticky top-0 bg-slate-100 dark:bg-[#131B2A] text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2 px-2.5 text-right">CE Vega</th>
                <th className="py-2 px-2.5 text-right">CE Theta</th>
                <th className="py-2 px-2.5 text-right">CE Gamma</th>
                <th className="py-2 px-2.5 text-right">CE Delta</th>
                <th className="py-2 px-2.5 text-right">CE IV%</th>
                <th className="py-2 px-2.5 text-right">CE Price</th>
                <th className="py-2 px-3 text-center bg-slate-200/70 dark:bg-slate-800 text-slate-900 dark:text-slate-100">
                  Strike
                </th>
                <th className="py-2 px-2.5 text-left">PE Price</th>
                <th className="py-2 px-2.5 text-left">PE IV%</th>
                <th className="py-2 px-2.5 text-left">PE Delta</th>
                <th className="py-2 px-2.5 text-left">PE Gamma</th>
                <th className="py-2 px-2.5 text-left">PE Theta</th>
                <th className="py-2 px-2.5 text-left">PE Vega</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800/60">
              {scenarioRows.map((row) => {
                const isAtm = row.strike === atmStrike;
                const cePrice = isScenarioModified ? row.ceSim.price : row.ceLive;
                const pePrice = isScenarioModified ? row.peSim.price : row.peLive;
                return (
                  <tr
                    key={row.strike}
                    className={
                      isAtm
                        ? 'bg-amber-500/10'
                        : 'hover:bg-slate-100/70 dark:hover:bg-slate-800/40'
                    }
                  >
                    <td className="py-2 px-2.5 text-right text-slate-500 dark:text-slate-400">
                      {row.ceSim.vega.toFixed(2)}
                    </td>
                    <td className="py-2 px-2.5 text-right text-rose-600 dark:text-rose-400">
                      {row.ceSim.theta.toFixed(2)}
                    </td>
                    <td className="py-2 px-2.5 text-right text-slate-500 dark:text-slate-400">
                      {row.ceSim.gamma.toFixed(5)}
                    </td>
                    <td className="py-2 px-2.5 text-right text-slate-800 dark:text-slate-200">
                      {row.ceSim.delta.toFixed(2)}
                    </td>
                    <td className="py-2 px-2.5 text-right text-slate-600 dark:text-slate-300">
                      {row.ceIv.toFixed(1)}%
                    </td>
                    <td className="py-2 px-2.5 text-right font-semibold text-slate-900 dark:text-slate-100">
                      {cePrice.toFixed(2)}
                    </td>
                    <td className="py-2 px-3 text-center font-bold bg-slate-100 dark:bg-[#131B2A] border-x border-slate-200 dark:border-slate-800">
                      {row.strike}
                    </td>
                    <td className="py-2 px-2.5 text-left font-semibold text-slate-900 dark:text-slate-100">
                      {pePrice.toFixed(2)}
                    </td>
                    <td className="py-2 px-2.5 text-left text-slate-600 dark:text-slate-300">
                      {row.peIv.toFixed(1)}%
                    </td>
                    <td className="py-2 px-2.5 text-left text-slate-800 dark:text-slate-200">
                      {row.peSim.delta.toFixed(2)}
                    </td>
                    <td className="py-2 px-2.5 text-left text-slate-500 dark:text-slate-400">
                      {row.peSim.gamma.toFixed(5)}
                    </td>
                    <td className="py-2 px-2.5 text-left text-rose-600 dark:text-rose-400">
                      {row.peSim.theta.toFixed(2)}
                    </td>
                    <td className="py-2 px-2.5 text-left text-slate-500 dark:text-slate-400">
                      {row.peSim.vega.toFixed(2)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </CollapsibleSection>
    </div>
  );
}
