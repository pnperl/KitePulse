export type IndexSymbol =
  | 'NIFTY'
  | 'BANKNIFTY'
  | 'FINNIFTY'
  | 'SENSEX'
  | 'CRUDEOIL'
  | 'CRUDEOILM'
  | 'NATURALGAS'
  | 'NATGASMINI'
  | 'GOLD'
  | 'GOLDM'
  | 'SILVER'
  | 'SILVERM'
  | 'COPPER'
  | 'ZINC';

export type MarketSegment = 'INDEX' | 'MCX';

export type DataMode = 'groww' | 'yahoo' | 'live' | 'sample';

export type ChartInterval = '1' | '5' | '15' | '60';

export interface IndexConfig {
  symbol: IndexSymbol;
  label: string;
  shortLabel?: string;
  segment: MarketSegment;
  mcxGroup?: 'Energy' | 'Bullion' | 'Metals';
  unitLabel?: string;
  spotExch: string;
  spotToken: string;
  optExch: string;
  step: number;
  lotSize: number;
}

export interface OptionGreeks {
  iv: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
}

export interface OptionLeg extends OptionGreeks {
  exch: string;
  token: string;
  tsym: string;
  lp: number;
  prevClose: number;
  chgPct: number;
  oi: number;
  oiChg: number;
  vol: number;
  bid: number;
  ask: number;
}

export interface OptionChainRow {
  strike: number;
  CE: OptionLeg | null;
  PE: OptionLeg | null;
}

export interface ExpiryContract {
  tsym: string;
  label: string;
  expiryDate: string;
  dteDays: number;
  instname: string;
}

export interface ExpiriesResponse {
  mode: DataMode;
  symbol: IndexSymbol;
  spot: number;
  spotPrevClose: number;
  atm: number;
  contracts: ExpiryContract[];
}

export interface OptionChainResponse {
  mode: DataMode;
  symbol: IndexSymbol;
  spotExch: string;
  spotToken: string;
  spotLabel: string;
  spot: number;
  spotPrevClose: number;
  atm: number;
  refTsym: string;
  expiryLabel: string;
  dteDays: number;
  lotSize?: number;
  sourceLabel?: string;
  rows: OptionChainRow[];
}

export interface CandlePoint {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface TickUpdate {
  e: string;
  tk: string;
  lp?: number;
  oi?: number;
  v?: number;
  pc?: number;
  bp1?: number;
  sp1?: number;
}

export interface AuthStatus {
  connected: boolean;
  configured: boolean;
  userId: string;
  callbackUrl: string;
  lastError?: string | null;
}

export interface ChartTarget {
  exch: string;
  token: string;
  tsym: string;
  subtitle?: string;
}

export const INDEX_CONFIGS: Record<IndexSymbol, IndexConfig> = {
  NIFTY: {
    symbol: 'NIFTY',
    label: 'NIFTY 50',
    shortLabel: 'NIFTY',
    segment: 'INDEX',
    spotExch: 'NSE',
    spotToken: '26000',
    optExch: 'NFO',
    step: 50,
    lotSize: 65,
  },
  BANKNIFTY: {
    symbol: 'BANKNIFTY',
    label: 'NIFTY BANK',
    shortLabel: 'BANKNIFTY',
    segment: 'INDEX',
    spotExch: 'NSE',
    spotToken: '26009',
    optExch: 'NFO',
    step: 100,
    lotSize: 30,
  },
  FINNIFTY: {
    symbol: 'FINNIFTY',
    label: 'NIFTY FIN SERVICE',
    shortLabel: 'FINNIFTY',
    segment: 'INDEX',
    spotExch: 'NSE',
    spotToken: '26037',
    optExch: 'NFO',
    step: 50,
    lotSize: 60,
  },
  SENSEX: {
    symbol: 'SENSEX',
    label: 'BSE SENSEX',
    shortLabel: 'SENSEX',
    segment: 'INDEX',
    spotExch: 'BSE',
    spotToken: '1',
    optExch: 'BFO',
    step: 100,
    lotSize: 20,
  },
  CRUDEOIL: {
    symbol: 'CRUDEOIL',
    label: 'MCX CRUDE OIL',
    shortLabel: 'CRUDE',
    segment: 'MCX',
    mcxGroup: 'Energy',
    unitLabel: 'bbl',
    spotExch: 'MCX',
    spotToken: '900001',
    optExch: 'MCX',
    step: 50,
    lotSize: 100,
  },
  CRUDEOILM: {
    symbol: 'CRUDEOILM',
    label: 'MCX CRUDE MINI',
    shortLabel: 'CRUDE M',
    segment: 'MCX',
    mcxGroup: 'Energy',
    unitLabel: 'bbl',
    spotExch: 'MCX',
    spotToken: '900005',
    optExch: 'MCX',
    step: 50,
    lotSize: 10,
  },
  NATURALGAS: {
    symbol: 'NATURALGAS',
    label: 'MCX NATURAL GAS',
    shortLabel: 'NATGAS',
    segment: 'MCX',
    mcxGroup: 'Energy',
    unitLabel: 'mmBtu',
    spotExch: 'MCX',
    spotToken: '900002',
    optExch: 'MCX',
    step: 5,
    lotSize: 1250,
  },
  NATGASMINI: {
    symbol: 'NATGASMINI',
    label: 'MCX NATGAS MINI',
    shortLabel: 'NATGAS M',
    segment: 'MCX',
    mcxGroup: 'Energy',
    unitLabel: 'mmBtu',
    spotExch: 'MCX',
    spotToken: '900006',
    optExch: 'MCX',
    step: 5,
    lotSize: 250,
  },
  GOLD: {
    symbol: 'GOLD',
    label: 'MCX GOLD',
    shortLabel: 'GOLD',
    segment: 'MCX',
    mcxGroup: 'Bullion',
    unitLabel: '10g',
    spotExch: 'MCX',
    spotToken: '900007',
    optExch: 'MCX',
    step: 500,
    lotSize: 100,
  },
  GOLDM: {
    symbol: 'GOLDM',
    label: 'MCX GOLD MINI',
    shortLabel: 'GOLD M',
    segment: 'MCX',
    mcxGroup: 'Bullion',
    unitLabel: '10g',
    spotExch: 'MCX',
    spotToken: '900003',
    optExch: 'MCX',
    step: 500,
    lotSize: 10,
  },
  SILVER: {
    symbol: 'SILVER',
    label: 'MCX SILVER',
    shortLabel: 'SILVER',
    segment: 'MCX',
    mcxGroup: 'Bullion',
    unitLabel: 'kg',
    spotExch: 'MCX',
    spotToken: '900008',
    optExch: 'MCX',
    step: 1000,
    lotSize: 30,
  },
  SILVERM: {
    symbol: 'SILVERM',
    label: 'MCX SILVER MINI',
    shortLabel: 'SILVER M',
    segment: 'MCX',
    mcxGroup: 'Bullion',
    unitLabel: 'kg',
    spotExch: 'MCX',
    spotToken: '900004',
    optExch: 'MCX',
    step: 1000,
    lotSize: 5,
  },
  COPPER: {
    symbol: 'COPPER',
    label: 'MCX COPPER',
    shortLabel: 'COPPER',
    segment: 'MCX',
    mcxGroup: 'Metals',
    unitLabel: 'kg',
    spotExch: 'MCX',
    spotToken: '900009',
    optExch: 'MCX',
    step: 10,
    lotSize: 2500,
  },
  ZINC: {
    symbol: 'ZINC',
    label: 'MCX ZINC',
    shortLabel: 'ZINC',
    segment: 'MCX',
    mcxGroup: 'Metals',
    unitLabel: 'kg',
    spotExch: 'MCX',
    spotToken: '900010',
    optExch: 'MCX',
    step: 5,
    lotSize: 5000,
  },
};

export const EQUITY_INDEX_SYMBOLS: IndexSymbol[] = ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'SENSEX'];
export const MCX_COMMODITY_SYMBOLS: IndexSymbol[] = [
  'CRUDEOIL',
  'CRUDEOILM',
  'NATURALGAS',
  'NATGASMINI',
  'GOLDM',
  'GOLD',
  'SILVERM',
  'SILVER',
  'COPPER',
  'ZINC',
];
export const MCX_PRIMARY_SYMBOLS: IndexSymbol[] = [
  'CRUDEOIL',
  'CRUDEOILM',
  'NATURALGAS',
  'NATGASMINI',
  'GOLDM',
  'SILVERM',
];
export const MCX_MORE_SYMBOLS: IndexSymbol[] = ['GOLD', 'SILVER', 'COPPER', 'ZINC'];

export type BuildupType =
  | 'Long Buildup'
  | 'Short Buildup'
  | 'Short Covering'
  | 'Long Unwinding'
  | 'Neutral';

export type AnomalyCategory =
  | 'Call Writing Spike'
  | 'Put Writing Spike'
  | 'Call Short Covering'
  | 'Put Short Covering'
  | 'Call Long Buildup'
  | 'Put Long Buildup'
  | 'Call Long Unwinding'
  | 'Put Long Unwinding';

export type AnomalySeverity = 'high' | 'elevated';

export type AnomalySensitivity = 'conservative' | 'balanced' | 'aggressive';

export interface OiAnomalyEvent {
  id: string;
  timestamp: number;
  symbol: IndexSymbol;
  exch: string;
  token: string;
  tsym: string;
  strike: number;
  optt: 'CE' | 'PE';
  category: AnomalyCategory;
  severity: AnomalySeverity;
  oiBefore: number;
  oiAfter: number;
  oiDelta: number;
  oiDeltaPct: number;
  velocityMultiple: number;
  ltp: number;
  priceDeltaPct: number;
  implication: 'Bullish' | 'Bearish' | 'Volatile';
  summary: string;
}

export interface BuySetupLogic {
  marketBias: 'Bullish' | 'Bearish' | 'Neutral-Range';
  convictionScore: number; // 0-100 analytical alignment index based on live OI/PCR/Momentum factors
  drivers: string[];
  strikeRationale: string;
  riskNotes: string[];
  keyLevels: {
    support: number | null;
    resistance: number | null;
    maxPain: number | null;
    pcr: number;
    netPutCallOiChg: number;
  };
}

export interface BuySetupSuggestion {
  id: string;
  rank: 'Primary' | 'Alternative' | 'Hedge / Scalp';
  side: 'BUY CE' | 'BUY PE';
  symbol: IndexSymbol;
  exch: string;
  token: string;
  tsym: string;
  strike: number;
  optt: 'CE' | 'PE';
  expiryLabel: string;
  dteDays: number;
  premium: number;
  lotSize: number;
  orderValuePerLot: number;
  dayChangePct: number;
  diffFromSpotPts: number;
  diffFromSpotPct: number;
  moneyness: 'ITM' | 'ATM' | 'OTM';
  breakeven: number;
  breakevenMovePct: number;
  iv: number;
  delta: number;
  theta: number;
  oi: number;
  oiChg: number;
  buildup: BuildupType;
  logic: BuySetupLogic;
}

export interface SignalsSnapshot {
  symbol: IndexSymbol;
  spot: number;
  atm: number;
  pcr: number;
  updatedAt: number;
  marketBias: 'Bullish' | 'Bearish' | 'Neutral-Range';
  suggestions: BuySetupSuggestion[];
  anomalies: OiAnomalyEvent[];
}

export interface AiCandidateContract {
  exch: string;
  token: string;
  tsym: string;
  strike: number;
  optt: 'CE' | 'PE';
  ltp: number;
  oi: number;
  oiChg: number;
  iv?: number;
  delta?: number;
  theta?: number;
}

export type SrTimeframe = '5m' | '15m' | '1H' | '1D';

export interface VerifiedSrLevel {
  id: string;
  label: string; // e.g., R1, R2, S1, S2
  type: 'resistance' | 'support';
  price: number;
  zoneLow: number;
  zoneHigh: number;
  distancePts: number;
  distancePct: number;
  touches: number;
  rejections: number;
  polarityFlip: boolean; // True when previous resistance flipped to support (or vice versa)
  timeframes: SrTimeframe[];
  strength: number; // 0-100 composite verification score
  tier: 'Strong' | 'Verified' | 'Minor';
  oiConfluence?: string; // e.g. "7700 CE Wall · 4.2L OI"
  lastTestedAt: number; // Unix seconds
  reason: string;
}

export interface TimeframeSrSummary {
  timeframe: SrTimeframe;
  candleCount: number;
  trend: 'Uptrend' | 'Downtrend' | 'Sideways';
  nearestSupport: number | null;
  nearestResistance: number | null;
}

export interface SupportResistanceResponse {
  symbol: IndexSymbol;
  mode: DataMode;
  spot: number;
  updatedAt: number;
  resistances: VerifiedSrLevel[];
  supports: VerifiedSrLevel[];
  timeframeSummaries: TimeframeSrSummary[];
  nearestSupport: VerifiedSrLevel | null;
  nearestResistance: VerifiedSrLevel | null;
  proximityNote: string;
}

export interface AiMarketTrendContext {
  intradayTrend: 'Uptrend' | 'Downtrend' | 'Sideways';
  spotDayPct: number;
  spotChange3hPct: number | null;
  ema9VsEma21Pct: number | null;
  rsi14: number | null;
  resistanceWall: number | null;
  supportWall: number | null;
  maxPain: number | null;
  netPutCallOiChg: number | null;
  avgChainIv: number | null;
  verifiedResistance?: {
    price: number;
    distancePct: number;
    timeframes: SrTimeframe[];
    touches: number;
    tier: 'Strong' | 'Verified' | 'Minor';
  } | null;
  verifiedSupport?: {
    price: number;
    distancePct: number;
    timeframes: SrTimeframe[];
    touches: number;
    tier: 'Strong' | 'Verified' | 'Minor';
  } | null;
}

export interface AiOrderPromptRequest {
  symbol: IndexSymbol;
  exch: string;
  token: string;
  tsym: string;
  strike: number;
  optt: 'CE' | 'PE';
  ltp: number;
  spot: number;
  pcr: number;
  lotSize: number;
  lots: number;
  dteDays: number;
  iv?: number;
  delta?: number;
  theta?: number;
  oi?: number;
  oiChg?: number;
  signalCategory: string;
  signalSummary: string;
  signalImplication: 'Bullish' | 'Bearish' | 'Neutral';
  marketBias: 'Bullish' | 'Bearish' | 'Neutral-Range';
  candidates?: AiCandidateContract[];
  manualOverride?: boolean;
  trendContext?: AiMarketTrendContext;
}

export interface AiOrderPromptResponse {
  action: 'BUY' | 'SELL' | 'WAIT';
  side: 'BUY' | 'SELL';
  exch: string;
  token: string;
  strike: number;
  optt: 'CE' | 'PE';
  tsym: string;
  selectionMode: 'AI_PICKED' | 'MANUAL_OVERRIDE';
  strikeSelectionNote: string;
  entryPrice: number;
  lots: number;
  lotSize: number;
  qty: number;
  slPct: number;
  targetPct: number;
  slPrice: number;
  targetPrice: number;
  estGrossProfitRs: number;
  estChargesRs: number;
  estNetProfitRs: number;
  estNetProfitPct: number;
  estMaxLossRs: number;
  riskRewardRatio: number;
  confidencePct: number;
  promptQuestion: string;
  rationale: string[];
  riskWarning: string;
  maxHoldMinutes?: number;
  intradayTrend?: 'Uptrend' | 'Downtrend' | 'Sideways';
  guardrailWarnings?: string[];
  generatedAt: number;
}

export interface AiMarketScanRequest {
  symbol: IndexSymbol;
  dataMode?: DataMode;
  spot: number;
  spotPrevClose: number;
  pcr: number;
  marketBias: 'Bullish' | 'Bearish' | 'Neutral-Range';
  realtimeBullPct?: number;
  realtimeDirection?: 'BULL' | 'BEAR' | 'NEUTRAL';
  candidates?: AiCandidateContract[];
  forceRefresh?: boolean;
}

export interface AiMarketScanResponse {
  symbol: IndexSymbol;
  direction: 'BULL' | 'BEAR' | 'NEUTRAL';
  strength: 'Strong' | 'Moderate' | 'Weak / Choppy';
  confidencePct: number;
  headline: string;
  suggestedAction: 'BUY CE' | 'BUY PE' | 'WAIT';
  suggestedStrike: number | null;
  suggestedOptt: 'CE' | 'PE' | null;
  suggestedTsym: string | null;
  suggestedExch: string | null;
  suggestedToken: string | null;
  suggestedLtp: number | null;
  bullFactors: string[];
  bearFactors: string[];
  keyTrigger: string;
  invalidationLevel: string;
  scannedAt: number;
}


