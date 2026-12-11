import { useMemo } from 'react';
import { ChevronDown, ChevronRight, X } from 'lucide-react';
import { formatCompactIndian, formatPrice } from '../lib/formatters.ts';
import { computeAccountSummary } from '../lib/paperTrading.ts';
import type { ChartTarget, TickUpdate } from '../types/market.ts';
import type { PaperAccountState, PaperPosition } from '../types/paper.ts';

interface LivePositionRailProps {
  account: PaperAccountState;
  liveTicks: Record<string, TickUpdate>;
  lastTickAt?: number | null;
  onOpenPaperDesk: () => void;
  onInspectPosition: (pos: PaperPosition, target: ChartTarget) => void;
  onExitPosition: (pos: PaperPosition) => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}

interface PositionGaugeMetrics {
  pos: PaperPosition;
  ltp: number;
  pnl: number;
  pnlPct: number;
  isLong: boolean;
  lots: number;
  /** Signed % move from live LTP to hit SL (always <= 0 for safe cushion, >= 0 if breached) */
  slDistPct: number | null;
  /** Signed % move from live LTP to hit Target (always >= 0 when target still ahead) */
  tgtDistPct: number | null;
  /** Normalized cursor position 0..100 from SL (0) to Target (100) */
  cursorPct: number;
  /** Normalized entry tick 0..100 between SL and Target */
  entryTickPct: number;
  /** True when LTP is dangerously close (< 4%) to Stop-Loss */
  nearSl: boolean;
  /** True when LTP is within 4% of Target */
  nearTarget: boolean;
  shortName: string;
}

function formatShortContract(pos: PaperPosition): string {
  if (pos.strike && pos.optt) {
    return `${pos.symbol} ${pos.strike}${pos.optt}`;
  }
  return pos.tsym.length > 18 ? `${pos.tsym.slice(0, 17)}…` : pos.tsym;
}

export function LivePositionRail({
  account,
  liveTicks,
  lastTickAt,
  onOpenPaperDesk,
  onInspectPosition,
  onExitPosition,
  collapsed = false,
  onToggleCollapse,
}: LivePositionRailProps) {
  const summary = useMemo(
    () => computeAccountSummary(account, liveTicks),
    [account, liveTicks],
  );

  const utilizationPct =
    summary.currentEquity > 0
      ? Math.min(100, (summary.usedMargin / summary.currentEquity) * 100)
      : 0;

  const openPositions = useMemo<PositionGaugeMetrics[]>(() => {
    return account.positions
      .filter((p) => p.netQty !== 0)
      .map((pos) => {
        const ltp = liveTicks[pos.key]?.lp ?? pos.avgPrice;
        const isLong = pos.netQty > 0;
        const absQty = Math.abs(pos.netQty);
        const lots = Math.max(1, Math.round(absQty / Math.max(1, pos.lotSize)));
        const pnl = pos.netQty * (ltp - pos.avgPrice);
        const basis = pos.avgPrice * absQty;
        const pnlPct = basis > 0 ? (pnl / basis) * 100 : 0;

        // Live % difference from current LTP to SL and Target:
        // Negative SL % = cushion left before stop-loss triggers
        // Positive TGT % = remaining % move needed to reach target
        let slDistPct: number | null = null;
        if (pos.stopLoss && pos.stopLoss > 0 && ltp > 0) {
          slDistPct = isLong
            ? ((pos.stopLoss - ltp) / ltp) * 100
            : ((ltp - pos.stopLoss) / ltp) * 100;
        }

        let tgtDistPct: number | null = null;
        if (pos.target && pos.target > 0 && ltp > 0) {
          tgtDistPct = isLong
            ? ((pos.target - ltp) / ltp) * 100
            : ((ltp - pos.target) / ltp) * 100;
        }

        // Map SL -> 0% and Target -> 100% along the live horizon runway
        const fallbackSpan = Math.max(0.5, pos.avgPrice * 0.25);
        const lowBound =
          pos.stopLoss && pos.stopLoss > 0
            ? pos.stopLoss
            : isLong
              ? Math.max(0.05, pos.avgPrice - fallbackSpan)
              : pos.avgPrice + fallbackSpan;
        const highBound =
          pos.target && pos.target > 0
            ? pos.target
            : isLong
              ? pos.avgPrice + fallbackSpan
              : Math.max(0.05, pos.avgPrice - fallbackSpan);

        const totalRange = isLong ? highBound - lowBound : lowBound - highBound;
        const rawCursor =
          totalRange > 0
            ? ((isLong ? ltp - lowBound : lowBound - ltp) / totalRange) * 100
            : 50;
        const rawEntry =
          totalRange > 0
            ? ((isLong ? pos.avgPrice - lowBound : lowBound - pos.avgPrice) / totalRange) * 100
            : 50;

        const cursorPct = Math.max(4, Math.min(96, rawCursor));
        const entryTickPct = Math.max(6, Math.min(94, rawEntry));

        return {
          pos,
          ltp,
          pnl,
          pnlPct,
          isLong,
          lots,
          slDistPct,
          tgtDistPct,
          cursorPct,
          entryTickPct,
          nearSl: slDistPct !== null && Math.abs(slDistPct) <= 4.5,
          nearTarget: tgtDistPct !== null && tgtDistPct >= 0 && tgtDistPct <= 5.0,
          shortName: formatShortContract(pos),
        };
      });
  }, [account.positions, liveTicks]);

  const utilBarTone =
    utilizationPct >= 80
      ? 'bg-rose-500'
      : utilizationPct >= 50
        ? 'bg-amber-500'
        : 'bg-sky-500';

  const pnlTone =
    summary.netPnl > 0
      ? 'text-emerald-600 dark:text-emerald-400'
      : summary.netPnl < 0
        ? 'text-rose-600 dark:text-rose-400'
        : 'text-slate-700 dark:text-slate-300';

  const lastTickTime = lastTickAt
    ? new Date(lastTickAt).toLocaleTimeString('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : null;

  return (
    <section
      aria-label="Live paper portfolio and bracket proximity strip"
      className="md:sticky md:top-14 z-20 bg-slate-100/95 dark:bg-[#0D131F]/95 backdrop-blur border-b border-slate-200 dark:border-slate-800/90 px-3 sm:px-6 min-h-[40px] flex items-center gap-3 overflow-x-auto"
    >
      {onToggleCollapse && (
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-expanded={!collapsed}
          title={collapsed ? 'Expand open position SL/Target gauges' : 'Collapse open position gauges'}
          className="p-1 -ml-1 rounded text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors shrink-0"
        >
          {collapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      )}
      {/* LEFT ANCHOR: Margin, Utilization, Live P&L, Open Count */}
      <div className="flex items-center gap-3.5 py-1.5 shrink-0 font-mono tabular-nums text-xs">
        {/* Margin + Utilization Bar */}
        <button
          type="button"
          onClick={onOpenPaperDesk}
          className="flex items-center gap-2.5 text-left hover:opacity-85 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 rounded"
          title={`Paper Margin · Available: ₹${Math.round(summary.availableMargin).toLocaleString('en-IN')} · Used: ₹${Math.round(summary.usedMargin).toLocaleString('en-IN')} (${utilizationPct.toFixed(1)}%) of ₹${Math.round(summary.currentEquity).toLocaleString('en-IN')} equity`}
        >
          <span className="font-sans text-[11px] text-slate-500 dark:text-slate-400">Margin</span>
          <span className="font-semibold text-slate-900 dark:text-slate-100">
            ₹{formatCompactIndian(summary.availableMargin)}
          </span>
          <div className="flex items-center gap-1.5">
            <div className="w-11 h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
              <div
                className={`h-full transition-all duration-200 ${utilBarTone}`}
                style={{ width: `${Math.max(utilizationPct > 0 ? 4 : 0, utilizationPct)}%` }}
              />
            </div>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {utilizationPct.toFixed(0)}%
            </span>
          </div>
        </button>

        <span className="h-4 w-px bg-slate-200 dark:bg-slate-800 shrink-0" aria-hidden="true" />

        {/* Live Net P&L */}
        <button
          type="button"
          onClick={onOpenPaperDesk}
          className="flex items-center gap-1.5 hover:opacity-85 transition-opacity"
          title={`Live Net P&L (updates continuously across all open positions) · Unrealized: ${summary.unrealizedPnl >= 0 ? '+' : '-'}₹${formatPrice(Math.abs(summary.unrealizedPnl))} · Realized: ${summary.realizedPnl >= 0 ? '+' : '-'}₹${formatPrice(Math.abs(summary.realizedPnl))} · Est. Charges: ₹${formatPrice(summary.totalCharges)}${lastTickTime ? ` · Last tick ${lastTickTime}` : ''}`}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              lastTickAt ? 'bg-emerald-500' : 'bg-slate-400'
            }`}
            aria-hidden="true"
          />
          <span className="font-sans text-[11px] text-slate-500 dark:text-slate-400">P&amp;L</span>
          <span className={`font-bold ${pnlTone}`}>
            {summary.netPnl >= 0 ? '+' : '-'}₹{formatPrice(Math.abs(summary.netPnl))}
          </span>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            ({summary.roiPct >= 0 ? '+' : ''}
            {summary.roiPct.toFixed(2)}%)
          </span>
        </button>

        <span className="h-4 w-px bg-slate-200 dark:bg-slate-800 shrink-0" aria-hidden="true" />

        {/* Open Positions Count */}
        <button
          type="button"
          onClick={onOpenPaperDesk}
          title={`${openPositions.length} active simulated paper position${openPositions.length === 1 ? '' : 's'} · Click to open Paper Trade desk`}
          className="flex items-center gap-1.5 hover:text-sky-600 dark:hover:text-sky-400 transition-colors"
        >
          <span className="font-sans text-[11px] text-slate-500 dark:text-slate-400">Open</span>
          <span className="font-bold text-slate-900 dark:text-slate-100">
            {openPositions.length}
          </span>
        </button>
      </div>

      {!collapsed && (
        <>
          <span className="h-5 w-px bg-slate-300/80 dark:bg-slate-700/80 shrink-0" aria-hidden="true" />

          {/* RIGHT LIVE TRACK: Out-of-the-Box SL ← [●] → TGT Runway Strip */}
          {openPositions.length === 0 ? (
        <div className="flex items-center justify-between gap-4 flex-1 min-w-0 py-1.5 text-xs text-slate-500 dark:text-slate-400">
          <span className="truncate">
            No active paper positions · Live SL &amp; Target distance gauges stay pinned &amp; live here across all symbols
          </span>
          <button
            type="button"
            onClick={onOpenPaperDesk}
            className="text-sky-600 dark:text-sky-400 font-medium hover:underline whitespace-nowrap shrink-0"
          >
            Paper Desk →
          </button>
        </div>
      ) : (
        <div className="flex items-center gap-3 flex-1 min-w-0 py-1 overflow-x-auto">
          {openPositions.map((item) => {
            const posPnlTone =
              item.pnl >= 0
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-rose-600 dark:text-rose-400';

            return (
              <div
                key={`${item.pos.key}-${item.pos.product}`}
                className="group flex items-center gap-2.5 px-2.5 py-1 rounded bg-white/90 dark:bg-[#121A2A] border border-slate-200/90 dark:border-slate-800 hover:border-sky-500/60 transition-colors shrink-0"
              >
                <button
                  type="button"
                  onClick={() =>
                    onInspectPosition(item.pos, {
                      exch: item.pos.exch,
                      token: item.pos.token,
                      tsym: item.pos.tsym,
                      subtitle: `${item.shortName} · Avg ₹${item.pos.avgPrice.toFixed(2)}`,
                    })
                  }
                  className="flex items-center gap-3 text-left focus-visible:outline-none"
                  title={`${item.pos.tsym} (${item.pos.exch}) · Live LTP ₹${item.ltp.toFixed(2)} · Entry Avg ₹${item.pos.avgPrice.toFixed(2)} · Qty ${Math.abs(item.pos.netQty)} (${item.lots} lot${item.lots > 1 ? 's' : ''}) · Live P&L ${item.pnl >= 0 ? '+' : '-'}₹${formatPrice(Math.abs(item.pnl))} (${item.pnlPct >= 0 ? '+' : ''}${item.pnlPct.toFixed(1)}%)${item.pos.stopLoss ? ` · SL ₹${item.pos.stopLoss.toFixed(2)} (${item.slDistPct?.toFixed(1)}% away)` : ''}${item.pos.target ? ` · Target ₹${item.pos.target.toFixed(2)} (+${item.tgtDistPct?.toFixed(1)}% away)` : ''} · Click to chart & manage`}
                >
                  {/* Contract + Live P&L */}
                  <div className="leading-tight">
                    <div className="flex items-center gap-1.5 text-[11px] font-mono tabular-nums whitespace-nowrap">
                      <span
                        className={`font-bold ${
                          item.isLong
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {item.isLong ? 'B' : 'S'}
                        {item.lots}
                      </span>
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {item.shortName}
                      </span>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">
                        ₹{item.ltp.toFixed(1)}
                      </span>
                      <span className={`font-bold ${posPnlTone}`}>
                        {item.pnl >= 0 ? '+' : '-'}₹{Math.round(Math.abs(item.pnl)).toLocaleString('en-IN')}
                      </span>
                    </div>

                    {/* Live SL % ← [Horizon Runway] → TGT % */}
                    <div className="mt-0.5 flex items-center gap-1.5 text-[10px] font-mono tabular-nums whitespace-nowrap">
                      <span
                        className={
                          item.slDistPct === null
                            ? 'text-slate-400 dark:text-slate-500'
                            : item.nearSl
                              ? 'text-rose-600 dark:text-rose-400 font-bold'
                              : 'text-rose-600/80 dark:text-rose-400/80'
                        }
                      >
                        SL{' '}
                        {item.slDistPct !== null
                          ? `${item.slDistPct >= 0 ? '+' : ''}${item.slDistPct.toFixed(1)}%`
                          : '--'}
                      </span>

                      {/* Out-of-the-box visual SL ↔ LTP ↔ Target Runway */}
                      <div
                        className="relative w-20 h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-visible"
                        aria-hidden="true"
                      >
                        {/* Risk / Reward split fill from entry */}
                        <div
                          className="absolute inset-y-0 left-0 rounded-l-full bg-rose-500/25"
                          style={{ width: `${item.entryTickPct}%` }}
                        />
                        <div
                          className="absolute inset-y-0 right-0 rounded-r-full bg-emerald-500/25"
                          style={{ width: `${100 - item.entryTickPct}%` }}
                        />
                        {/* Entry hairline marker */}
                        <span
                          className="absolute top-[-1px] bottom-[-1px] w-[1.5px] bg-slate-500 dark:bg-slate-400"
                          style={{ left: `${item.entryTickPct}%` }}
                        />
                        {/* Live LTP cursor */}
                        <span
                          className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2 h-2 rounded-full ring-1 ring-white dark:ring-[#121A2A] transition-all duration-150 ${
                            item.pnl >= 0 ? 'bg-emerald-500' : 'bg-rose-500'
                          }`}
                          style={{ left: `${item.cursorPct}%` }}
                        />
                      </div>

                      <span
                        className={
                          item.tgtDistPct === null
                            ? 'text-slate-400 dark:text-slate-500'
                            : item.nearTarget
                              ? 'text-emerald-600 dark:text-emerald-400 font-bold'
                              : 'text-emerald-600/80 dark:text-emerald-400/80'
                        }
                      >
                        TGT{' '}
                        {item.tgtDistPct !== null
                          ? `${item.tgtDistPct >= 0 ? '+' : ''}${item.tgtDistPct.toFixed(1)}%`
                          : '--'}
                      </span>
                    </div>
                  </div>
                </button>

                {/* Quick Exit Button */}
                <button
                  type="button"
                  onClick={() => onExitPosition(item.pos)}
                  title={`Quick exit ${item.shortName} at live market price (₹${item.ltp.toFixed(2)})`}
                  aria-label={`Exit ${item.shortName}`}
                  className="p-0.5 rounded text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}
        </>
      )}
    </section>
  );
}
