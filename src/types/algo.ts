import type { DataMode, IndexSymbol } from './market.ts';

export type AlgoDecisionType =
  | 'ENTER_BUY_CE'
  | 'ENTER_BUY_PE'
  | 'EXIT_POSITION'
  | 'HOLD_POSITION'
  | 'WAIT';

export interface AlgoConditionCheck {
  name: string;
  value: string;
  status: 'PASS' | 'FAIL' | 'WARN';
  detail: string;
}

export type AlgoChimePreset = 'classic' | 'bell' | 'pulse' | 'radar' | 'chime' | 'off';

export interface AlgoConfig {
  enabled: boolean;
  intervalMinutes: number; // Variable scan cadence, default 30 min (1..240)
  symbols: IndexSymbol[]; // 1 to 3 symbols scanned each cycle
  lotsPerTrade: number;
  maxOpenPositions: number;
  minConfidencePct: number;
  maxSlPct: number;
  targetPct: number;
  maxHoldMinutes: number;
  allowAutoEntry: boolean;
  allowAutoExit: boolean;
  rollExpiryUnder2Dte: boolean; // Skip < 2 DTE options and auto-roll new entries to next expiry
  chimePreset: AlgoChimePreset;
  chimeVolume: number; // 0.1..1.0
  notifyOnEntry: boolean;
  notifyOnExit: boolean;
  browserNotifyAlgo: boolean;
}

export interface AlgoOpenPositionSnapshot {
  key: string; // EXCH|TOKEN
  symbol: IndexSymbol;
  exch: string;
  token: string;
  tsym: string;
  strike?: number;
  optt?: 'CE' | 'PE';
  side: 'BUY' | 'SELL';
  qty: number;
  avgPrice: number;
  liveLtp: number;
  unrealizedPnlRs: number;
  unrealizedPnlPct: number;
  stopLoss?: number;
  target?: number;
  heldMinutes: number;
  entryLogic?: string;
}

export interface AlgoEvaluationRequest {
  symbol: IndexSymbol;
  dataMode: DataMode;
  config: Pick<
    AlgoConfig,
    | 'intervalMinutes'
    | 'lotsPerTrade'
    | 'maxOpenPositions'
    | 'minConfidencePct'
    | 'maxSlPct'
    | 'targetPct'
    | 'maxHoldMinutes'
    | 'allowAutoEntry'
    | 'allowAutoExit'
    | 'rollExpiryUnder2Dte'
  >;
  openPositions: AlgoOpenPositionSnapshot[];
  totalOpenPositions: number;
  availableMargin: number;
}

export interface AlgoEvaluationResponse {
  symbol: IndexSymbol;
  evaluatedAt: number;
  spot: number;
  spotDayPct: number;
  pcr: number;
  marketDirection: 'BULL' | 'BEAR' | 'NEUTRAL';
  confidencePct: number;
  marketSummary: string;
  decision: AlgoDecisionType;
  selectedExch: string | null;
  selectedToken: string | null;
  selectedTsym: string | null;
  selectedStrike: number | null;
  selectedOptt: 'CE' | 'PE' | null;
  selectedLtp: number | null;
  lotSize: number;
  expiryLabel: string;
  dteDays?: number;
  slPct: number;
  targetPct: number;
  slPrice: number | null;
  targetPrice: number | null;
  exitPositionKey: string | null;
  exitTriggerType?: 'Algo AI Exit' | 'Algo Time-Stop' | 'Stop-Loss Hit' | 'Target Hit' | null;
  directionNote?: string;
  entryLogic: string;
  entryFactors: string[];
  exitLogic: string;
  exitFactors: string[];
  conditionsChecked: AlgoConditionCheck[];
  guardrailNotes: string[];
}

export interface AlgoTradeRecord {
  id: string;
  status: 'OPEN' | 'CLOSED';
  symbol: IndexSymbol;
  posKey: string; // EXCH|TOKEN
  exch: string;
  token: string;
  tsym: string;
  strike?: number;
  optt?: 'CE' | 'PE';
  side: 'BUY' | 'SELL';
  lots: number;
  qty: number;
  // Entry Details & Logic
  entryAt: number;
  entryPrice: number;
  entrySpot: number;
  entryConfidencePct: number;
  entryDirection: 'BULL' | 'BEAR' | 'NEUTRAL';
  plannedSlPrice?: number;
  plannedTargetPrice?: number;
  entryLogic: string;
  entryFactors: string[];
  plannedExitLogic: string;
  // Exit Details & Logic (filled on close)
  exitAt?: number;
  exitPrice?: number;
  exitSpot?: number;
  exitReason?:
    | 'Algo AI Exit'
    | 'Algo Time-Stop'
    | 'Stop-Loss Hit'
    | 'Target Hit'
    | 'Manual'
    | 'Square Off All';
  exitLogic?: string;
  exitFactors?: string[];
  netPnlRs?: number;
  netPnlPct?: number;
  holdMinutes?: number;
}

export interface AlgoCycleLog {
  id: string;
  timestamp: number;
  symbol: IndexSymbol;
  spot: number;
  spotDayPct?: number;
  pcr: number;
  expiryLabel?: string;
  dteDays?: number;
  marketDirection: 'BULL' | 'BEAR' | 'NEUTRAL';
  confidencePct: number;
  directionNote?: string;
  exitTriggerType?: 'Algo AI Exit' | 'Algo Time-Stop' | 'Stop-Loss Hit' | 'Target Hit' | null;
  decision: AlgoDecisionType;
  actionTaken: string; // e.g., "Entered BUY 1L 25750 CE @ ₹142.50" or "No Trade (WAIT)"
  acted: boolean;
  tsym?: string;
  price?: number;
  entryLogic: string;
  exitLogic: string;
  conditionsChecked: AlgoConditionCheck[];
  guardrailNotes: string[];
  error?: string;
}

export interface AlgoEngineState {
  config: AlgoConfig;
  lastCycleAt: number | null;
  nextCycleAt: number | null;
  totalCyclesRun: number;
  trades: AlgoTradeRecord[];
  cycleLogs: AlgoCycleLog[];
}
