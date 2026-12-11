import type { IndexSymbol } from './market.ts';

export type PaperSide = 'BUY' | 'SELL';

export type PaperOrderType = 'MARKET' | 'LIMIT' | 'SL-LMT';

export type PaperProduct = 'MIS' | 'NRML';

export type PaperOrderStatus = 'OPEN' | 'EXECUTED' | 'CANCELLED' | 'REJECTED';

export interface PaperContract {
  symbol: IndexSymbol;
  exch: string;
  token: string;
  tsym: string;
  strike?: number;
  optt?: 'CE' | 'PE';
  expiryLabel?: string;
  lotSize: number;
  ltp: number;
}

export interface PaperOrder {
  id: string;
  timestamp: number;
  filledAt?: number;
  symbol: IndexSymbol;
  exch: string;
  token: string;
  tsym: string;
  strike?: number;
  optt?: 'CE' | 'PE';
  side: PaperSide;
  product: PaperProduct;
  orderType: PaperOrderType;
  lots: number;
  lotSize: number;
  qty: number;
  limitPrice: number;
  triggerPrice?: number;
  execPrice?: number;
  stopLoss?: number;
  target?: number;
  status: PaperOrderStatus;
  charges: number;
  note?: string;
}

export interface PaperPosition {
  key: string; // EXCH|TOKEN
  symbol: IndexSymbol;
  exch: string;
  token: string;
  tsym: string;
  strike?: number;
  optt?: 'CE' | 'PE';
  product: PaperProduct;
  lotSize: number;
  netQty: number; // positive = long, negative = short
  avgPrice: number;
  realizedPnl: number;
  charges: number;
  stopLoss?: number;
  target?: number;
  openedAt: number;
}

export interface PaperClosedTrade {
  id: string;
  closedAt: number;
  symbol: IndexSymbol;
  tsym: string;
  side: PaperSide; // Opening side
  qty: number;
  entryPrice: number;
  exitPrice: number;
  grossPnl: number;
  charges: number;
  netPnl: number;
  exitReason:
    | 'Manual'
    | 'Target Hit'
    | 'Stop-Loss Hit'
    | 'Square Off All'
    | 'Algo AI Exit'
    | 'Algo Time-Stop';
}

export interface EquityPoint {
  timestamp: number;
  equity: number;
  pnl: number;
}

export type PaperTradeLogEventType =
  | 'ENTRY'
  | 'EXIT'
  | 'SL_HIT'
  | 'TARGET_HIT'
  | 'SQUARE_OFF'
  | 'ORDER_QUEUED'
  | 'CANCELLED'
  | 'BRACKET_EDIT';

export interface PaperTradeLogEntry {
  id: string;
  timestamp: number;
  eventType: PaperTradeLogEventType;
  symbol: IndexSymbol;
  tsym: string;
  side?: PaperSide;
  qty: number;
  price: number;
  charges: number;
  netPnl?: number;
  note?: string;
}

export interface PaperAccountState {
  startingCapital: number;
  realizedPnl: number;
  totalCharges: number;
  positions: PaperPosition[];
  orders: PaperOrder[];
  closedTrades: PaperClosedTrade[];
  tradeLog: PaperTradeLogEntry[];
  equityCurve: EquityPoint[];
}
