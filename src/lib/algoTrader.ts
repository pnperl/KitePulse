import type {
  AlgoChimePreset,
  AlgoConfig,
  AlgoCycleLog,
  AlgoEngineState,
  AlgoTradeRecord,
} from '../types/algo.ts';
import type { IndexSymbol } from '../types/market.ts';
import type { PaperClosedTrade } from '../types/paper.ts';

const ALGO_STORAGE_KEY = 'kitepulse_algo_trader_v1';

export const ALGO_INTERVAL_PRESETS = [5, 15, 30, 45, 60] as const;

const VALID_CHIME_PRESETS = new Set<AlgoChimePreset>([
  'classic',
  'bell',
  'pulse',
  'radar',
  'chime',
  'off',
]);

export function createDefaultAlgoConfig(initialSymbol: IndexSymbol = 'NIFTY'): AlgoConfig {
  return {
    enabled: false,
    intervalMinutes: 30,
    symbols: [initialSymbol],
    lotsPerTrade: 1,
    maxOpenPositions: 2,
    minConfidencePct: 65,
    maxSlPct: 15,
    targetPct: 28,
    maxHoldMinutes: 90,
    allowAutoEntry: true,
    allowAutoExit: true,
    rollExpiryUnder2Dte: true,
    chimePreset: 'classic',
    chimeVolume: 0.6,
    notifyOnEntry: true,
    notifyOnExit: true,
    browserNotifyAlgo: false,
  };
}

export function createInitialAlgoState(initialSymbol: IndexSymbol = 'NIFTY'): AlgoEngineState {
  return {
    config: createDefaultAlgoConfig(initialSymbol),
    lastCycleAt: null,
    nextCycleAt: null,
    totalCyclesRun: 0,
    trades: [],
    cycleLogs: [],
  };
}

export function loadAlgoState(fallbackSymbol: IndexSymbol = 'NIFTY'): AlgoEngineState {
  try {
    const raw = localStorage.getItem(ALGO_STORAGE_KEY);
    if (!raw) return createInitialAlgoState(fallbackSymbol);
    const parsed = JSON.parse(raw) as Partial<AlgoEngineState>;
    const defaults = createDefaultAlgoConfig(fallbackSymbol);
    const cfg: AlgoConfig = {
      enabled: Boolean(parsed.config?.enabled),
      intervalMinutes: Math.max(
        1,
        Math.min(240, Math.round(Number(parsed.config?.intervalMinutes) || defaults.intervalMinutes)),
      ),
      symbols:
        Array.isArray(parsed.config?.symbols) && parsed.config!.symbols.length > 0
          ? (parsed.config!.symbols.slice(0, 3) as IndexSymbol[])
          : defaults.symbols,
      lotsPerTrade: Math.max(
        1,
        Math.min(25, Math.round(Number(parsed.config?.lotsPerTrade) || defaults.lotsPerTrade)),
      ),
      maxOpenPositions: Math.max(
        1,
        Math.min(6, Math.round(Number(parsed.config?.maxOpenPositions) || defaults.maxOpenPositions)),
      ),
      minConfidencePct: Math.max(
        50,
        Math.min(90, Math.round(Number(parsed.config?.minConfidencePct) || defaults.minConfidencePct)),
      ),
      maxSlPct: Math.max(
        6,
        Math.min(25, Math.round(Number(parsed.config?.maxSlPct) || defaults.maxSlPct)),
      ),
      targetPct: Math.max(
        12,
        Math.min(60, Math.round(Number(parsed.config?.targetPct) || defaults.targetPct)),
      ),
      maxHoldMinutes: Math.max(
        15,
        Math.min(360, Math.round(Number(parsed.config?.maxHoldMinutes) || defaults.maxHoldMinutes)),
      ),
      allowAutoEntry: parsed.config?.allowAutoEntry ?? true,
      allowAutoExit: parsed.config?.allowAutoExit ?? true,
      rollExpiryUnder2Dte: parsed.config?.rollExpiryUnder2Dte ?? true,
      chimePreset: VALID_CHIME_PRESETS.has(parsed.config?.chimePreset as AlgoChimePreset)
        ? (parsed.config!.chimePreset as AlgoChimePreset)
        : defaults.chimePreset,
      chimeVolume: Math.max(
        0.1,
        Math.min(1, Number.isFinite(Number(parsed.config?.chimeVolume)) ? Number(parsed.config?.chimeVolume) : defaults.chimeVolume),
      ),
      notifyOnEntry: parsed.config?.notifyOnEntry ?? true,
      notifyOnExit: parsed.config?.notifyOnExit ?? true,
      browserNotifyAlgo: Boolean(parsed.config?.browserNotifyAlgo),
    };

    const nextCycleAt =
      cfg.enabled
        ? typeof parsed.nextCycleAt === 'number' && parsed.nextCycleAt > Date.now()
          ? parsed.nextCycleAt
          : Date.now() + cfg.intervalMinutes * 60_000
        : null;

    return {
      config: cfg,
      lastCycleAt: typeof parsed.lastCycleAt === 'number' ? parsed.lastCycleAt : null,
      nextCycleAt,
      totalCyclesRun: typeof parsed.totalCyclesRun === 'number' ? parsed.totalCyclesRun : 0,
      trades: Array.isArray(parsed.trades) ? parsed.trades.slice(0, 150) : [],
      cycleLogs: Array.isArray(parsed.cycleLogs) ? parsed.cycleLogs.slice(0, 200) : [],
    };
  } catch {
    return createInitialAlgoState(fallbackSymbol);
  }
}

export function saveAlgoState(state: AlgoEngineState): void {
  try {
    localStorage.setItem(ALGO_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Reconciles any OPEN AlgoTradeRecords whose underlying paper position has been closed
 * (e.g., via live tick Stop-Loss Hit, Target Hit, Manual Exit, or Square Off All) so
 * every Entry-Exit pair always has complete exit price, realized P&L, and exit logic.
 */
export function syncClosedPaperTradesIntoAlgo(
  algo: AlgoEngineState,
  openPosKeys: Set<string>,
  closedTrades: PaperClosedTrade[],
): AlgoEngineState {
  let changed = false;
  const updatedTrades: AlgoTradeRecord[] = algo.trades.map((tr) => {
    if (tr.status !== 'OPEN') return tr;
    if (openPosKeys.has(tr.posKey)) return tr;

    // Position is no longer open — match the most recent closed paper trade for this contract
    const match = closedTrades.find(
      (ct) => ct.tsym === tr.tsym && ct.closedAt >= tr.entryAt - 2000,
    );
    changed = true;
    const exitAt = match?.closedAt ?? Date.now();
    const exitPrice = match?.exitPrice ?? tr.entryPrice;
    const netPnlRs = match?.netPnl ?? 0;
    const capital = tr.entryPrice * tr.qty;
    const netPnlPct = capital > 0 ? Number(((netPnlRs / capital) * 100).toFixed(2)) : 0;
    const holdMinutes = Math.max(1, Math.round((exitAt - tr.entryAt) / 60_000));
    const exitReason = match?.exitReason ?? 'Manual';

    const autoExitLogic =
      exitReason === 'Stop-Loss Hit'
        ? `Protective stop-loss triggered at ₹${exitPrice.toFixed(2)} (planned SL ₹${tr.plannedSlPrice?.toFixed(2) ?? '--'}) — capped downside risk automatically.`
        : exitReason === 'Target Hit'
          ? `Profit target achieved at ₹${exitPrice.toFixed(2)} (planned target ₹${tr.plannedTargetPrice?.toFixed(2) ?? '--'}) — booked gain automatically.`
          : exitReason === 'Square Off All'
            ? `Closed at ₹${exitPrice.toFixed(2)} via portfolio Square Off All.`
            : `Closed manually at ₹${exitPrice.toFixed(2)} after ${holdMinutes}m.`;

    return {
      ...tr,
      status: 'CLOSED',
      exitAt,
      exitPrice,
      exitReason,
      exitLogic: tr.exitLogic || autoExitLogic,
      exitFactors: tr.exitFactors?.length ? tr.exitFactors : [autoExitLogic],
      netPnlRs,
      netPnlPct,
      holdMinutes,
    };
  });

  if (!changed) return algo;
  return {
    ...algo,
    trades: updatedTrades,
  };
}

export function buildAlgoTradesCsv(trades: AlgoTradeRecord[]): string {
  const esc = (v: unknown) => {
    const s = String(v ?? '').replace(/"/g, '""');
    return `"${s}"`;
  };
  const header = [
    'Status',
    'Symbol',
    'Contract',
    'Side',
    'Qty',
    'Entry Time',
    'Entry Price',
    'Entry Direction',
    'Confidence %',
    'Planned SL',
    'Planned Target',
    'Entry Logic',
    'Exit Time',
    'Exit Price',
    'Exit Reason',
    'Hold (min)',
    'Net PnL (INR)',
    'Net PnL %',
    'Exit Logic',
  ];
  const rows = trades.map((t) => [
    t.status,
    t.symbol,
    t.tsym,
    t.side,
    t.qty,
    new Date(t.entryAt).toISOString(),
    t.entryPrice.toFixed(2),
    t.entryDirection,
    t.entryConfidencePct,
    t.plannedSlPrice?.toFixed(2) ?? '',
    t.plannedTargetPrice?.toFixed(2) ?? '',
    t.entryLogic,
    t.exitAt ? new Date(t.exitAt).toISOString() : '',
    t.exitPrice !== undefined ? t.exitPrice.toFixed(2) : '',
    t.exitReason ?? '',
    t.holdMinutes ?? '',
    t.netPnlRs !== undefined ? t.netPnlRs.toFixed(2) : '',
    t.netPnlPct !== undefined ? t.netPnlPct.toFixed(2) : '',
    t.exitLogic ?? t.plannedExitLogic,
  ]);
  return [header.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
}

export function buildAlgoScanLogsCsv(logs: AlgoCycleLog[]): string {
  const esc = (v: unknown) => {
    const s = String(v ?? '').replace(/"/g, '""');
    return `"${s}"`;
  };
  const header = [
    'Timestamp',
    'Symbol',
    'Spot',
    'Spot Day %',
    'PCR',
    'Expiry',
    'DTE (Days)',
    'Signal Direction',
    'Confidence %',
    'Decision',
    'Acted',
    'Action Taken',
    'Contract',
    'Price',
    'Conditions Checked',
    'Entry / Filter Logic',
    'Exit / Risk Logic',
    'Guardrail Notes',
    'Error',
  ];
  const rows = logs.map((l) => [
    new Date(l.timestamp).toISOString(),
    l.symbol,
    l.spot > 0 ? l.spot.toFixed(2) : '',
    l.spotDayPct !== undefined ? l.spotDayPct.toFixed(2) : '',
    l.pcr.toFixed(2),
    l.expiryLabel ?? '',
    l.dteDays !== undefined ? l.dteDays.toFixed(1) : '',
    l.marketDirection,
    l.confidencePct,
    l.decision,
    l.acted ? 'YES' : 'NO',
    l.actionTaken,
    l.tsym ?? '',
    l.price !== undefined ? l.price.toFixed(2) : '',
    l.conditionsChecked
      .map((c) => `[${c.status}] ${c.name}: ${c.value} (${c.detail})`)
      .join(' | '),
    l.entryLogic,
    l.exitLogic,
    l.guardrailNotes.join(' | '),
    l.error ?? '',
  ]);
  return [header.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
}

export function appendAlgoCycleLog(
  logs: AlgoCycleLog[],
  entry: AlgoCycleLog,
): AlgoCycleLog[] {
  return [entry, ...logs].slice(0, 200);
}
