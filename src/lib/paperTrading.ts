import type { TickUpdate } from '../types/market.ts';
import type {
  PaperAccountState,
  PaperClosedTrade,
  PaperContract,
  PaperOrder,
  PaperOrderType,
  PaperPosition,
  PaperProduct,
  PaperSide,
  PaperTradeLogEntry,
  PaperTradeLogEventType,
} from '../types/paper.ts';

const STORAGE_KEY = 'kitepulse_paper_account_v1';
export const DEFAULT_PAPER_CAPITAL = 500000; // ₹5,00,000

export function createInitialPaperAccount(startingCapital = DEFAULT_PAPER_CAPITAL): PaperAccountState {
  return {
    startingCapital,
    realizedPnl: 0,
    totalCharges: 0,
    positions: [],
    orders: [],
    closedTrades: [],
    tradeLog: [],
    equityCurve: [
      {
        timestamp: Date.now(),
        equity: startingCapital,
        pnl: 0,
      },
    ],
  };
}

function makeLogEntry(
  eventType: PaperTradeLogEventType,
  data: Omit<PaperTradeLogEntry, 'id' | 'timestamp' | 'eventType'>,
  timestamp = Date.now(),
): PaperTradeLogEntry {
  return {
    id: `log_${timestamp}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp,
    eventType,
    ...data,
  };
}

export function loadPaperAccount(): PaperAccountState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createInitialPaperAccount();
    const parsed = JSON.parse(raw) as Partial<PaperAccountState>;
    if (typeof parsed?.startingCapital !== 'number' || !Array.isArray(parsed.positions)) {
      return createInitialPaperAccount();
    }
    const orders = Array.isArray(parsed.orders) ? parsed.orders : [];
    const closedTrades = Array.isArray(parsed.closedTrades) ? parsed.closedTrades : [];
    const equityCurve = Array.isArray(parsed.equityCurve)
      ? parsed.equityCurve
      : [{ timestamp: Date.now(), equity: parsed.startingCapital, pnl: 0 }];

    // Backward-compatibly seed tradeLog from existing closedTrades if upgrading from older storage
    let tradeLog: PaperTradeLogEntry[];
    if (Array.isArray(parsed.tradeLog)) {
      tradeLog = parsed.tradeLog;
    } else {
      tradeLog = closedTrades.map((t) =>
        makeLogEntry(
          t.exitReason === 'Target Hit'
            ? 'TARGET_HIT'
            : t.exitReason === 'Stop-Loss Hit'
              ? 'SL_HIT'
              : t.exitReason === 'Square Off All'
                ? 'SQUARE_OFF'
                : 'EXIT',
          {
            symbol: t.symbol,
            tsym: t.tsym,
            side: t.side === 'BUY' ? 'SELL' : 'BUY',
            qty: t.qty,
            price: t.exitPrice,
            charges: t.charges,
            netPnl: t.netPnl,
            note: `${t.exitReason} (entry ₹${t.entryPrice.toFixed(2)})`,
          },
          t.closedAt,
        ),
      );
    }

    return {
      startingCapital: parsed.startingCapital,
      realizedPnl: typeof parsed.realizedPnl === 'number' ? parsed.realizedPnl : 0,
      totalCharges: typeof parsed.totalCharges === 'number' ? parsed.totalCharges : 0,
      positions: parsed.positions,
      orders,
      closedTrades,
      tradeLog,
      equityCurve,
    };
  } catch {
    return createInitialPaperAccount();
  }
}

export function savePaperAccount(state: PaperAccountState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

// Realistic NSE/BSE F&O & MCX Commodity brokerage & statutory estimate (₹20 flat + exchange/STT/CTT/GST)
export function estimateOrderCharges(
  side: PaperSide,
  price: number,
  qty: number,
  isMcx = false,
): number {
  const turnover = price * qty;
  const brokerage = 20;
  const exchangeTxn = turnover * (isMcx ? 0.0005 : 0.0003503);
  const sttOrCtt = side === 'SELL' ? turnover * (isMcx ? 0.0005 : 0.001) : 0;
  const sebi = turnover * 0.000001;
  const stamp = side === 'BUY' ? turnover * 0.00003 : 0;
  const gst = (brokerage + exchangeTxn + sebi) * 0.18;
  return Number((brokerage + exchangeTxn + sttOrCtt + sebi + stamp + gst).toFixed(2));
}

// Margin requirement: Options BUY = premium * qty; Options SELL = approx ₹1.15L per lot SPAN+Exp
export function estimateOrderMargin(
  side: PaperSide,
  price: number,
  lots: number,
  lotSize: number,
): number {
  if (side === 'BUY') {
    return Number((price * lots * lotSize).toFixed(2));
  }
  return Number((lots * 115000).toFixed(2));
}

export function computePositionMargin(pos: PaperPosition): number {
  const absQty = Math.abs(pos.netQty);
  if (absQty === 0) return 0;
  const lots = Math.max(1, absQty / Math.max(1, pos.lotSize));
  if (pos.netQty > 0) {
    return pos.avgPrice * absQty;
  }
  return lots * 115000;
}

export function computeAccountSummary(
  account: PaperAccountState,
  liveTicks: Record<string, TickUpdate>,
) {
  let unrealizedPnl = 0;
  let usedMargin = 0;

  for (const pos of account.positions) {
    if (pos.netQty === 0) continue;
    const ltp = liveTicks[pos.key]?.lp ?? pos.avgPrice;
    unrealizedPnl += pos.netQty * (ltp - pos.avgPrice);
    usedMargin += computePositionMargin(pos);
  }

  const netRealized = account.realizedPnl - account.totalCharges;
  const totalPnl = netRealized + unrealizedPnl;
  const currentEquity = account.startingCapital + totalPnl;
  const availableMargin = Math.max(0, currentEquity - usedMargin);

  // Performance stats from closed trades
  const totalClosed = account.closedTrades.length;
  const winners = account.closedTrades.filter((t) => t.netPnl > 0);
  const losers = account.closedTrades.filter((t) => t.netPnl < 0);
  const winRate = totalClosed > 0 ? (winners.length / totalClosed) * 100 : 0;
  const grossWin = winners.reduce((s, t) => s + t.netPnl, 0);
  const grossLoss = Math.abs(losers.reduce((s, t) => s + t.netPnl, 0));
  const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 9.99 : 0;

  let peak = account.startingCapital;
  let maxDrawdown = 0;
  for (const pt of account.equityCurve) {
    if (pt.equity > peak) peak = pt.equity;
    const dd = peak - pt.equity;
    if (dd > maxDrawdown) maxDrawdown = dd;
  }

  return {
    startingCapital: account.startingCapital,
    currentEquity,
    availableMargin,
    usedMargin,
    realizedPnl: account.realizedPnl,
    unrealizedPnl,
    totalCharges: account.totalCharges,
    netPnl: totalPnl,
    roiPct: account.startingCapital > 0 ? (totalPnl / account.startingCapital) * 100 : 0,
    totalClosed,
    winRate,
    profitFactor,
    maxDrawdown,
  };
}

export interface PlaceOrderInput {
  contract: PaperContract;
  side: PaperSide;
  product: PaperProduct;
  orderType: PaperOrderType;
  lots: number;
  limitPrice: number;
  triggerPrice?: number;
  stopLoss?: number;
  target?: number;
  note?: string;
}

function applyFillToAccount(
  account: PaperAccountState,
  order: PaperOrder,
  fillPrice: number,
  exitReason: PaperClosedTrade['exitReason'] = 'Manual',
): PaperAccountState {
  const key = `${order.exch}|${order.token}`;
  const isMcx = order.exch === 'MCX';
  const charges = estimateOrderCharges(order.side, fillPrice, order.qty, isMcx);
  const signedQty = order.side === 'BUY' ? order.qty : -order.qty;
  const now = Date.now();

  const executedOrder: PaperOrder = {
    ...order,
    status: 'EXECUTED',
    execPrice: fillPrice,
    filledAt: now,
    charges,
  };

  const positions = account.positions.map((p) => ({ ...p }));
  const existingIdx = positions.findIndex((p) => p.key === key && p.product === order.product);
  let realizedDelta = 0;
  const closedTrades = [...account.closedTrades];
  const newLogs: PaperTradeLogEntry[] = [];

  if (existingIdx === -1) {
    positions.push({
      key,
      symbol: order.symbol,
      exch: order.exch,
      token: order.token,
      tsym: order.tsym,
      strike: order.strike,
      optt: order.optt,
      product: order.product,
      lotSize: order.lotSize,
      netQty: signedQty,
      avgPrice: fillPrice,
      realizedPnl: 0,
      charges,
      stopLoss: order.stopLoss,
      target: order.target,
      openedAt: now,
    });
    const bracketParts: string[] = [];
    if (order.stopLoss) bracketParts.push(`SL ₹${order.stopLoss.toFixed(2)}`);
    if (order.target) bracketParts.push(`TGT ₹${order.target.toFixed(2)}`);
    const noteText = [order.note, bracketParts.join(' · ')].filter(Boolean).join(' · ') || `${order.orderType} ${order.product}`;
    newLogs.push(
      makeLogEntry(
        'ENTRY',
        {
          symbol: order.symbol,
          tsym: order.tsym,
          side: order.side,
          qty: order.qty,
          price: fillPrice,
          charges,
          note: noteText,
        },
        now,
      ),
    );
  } else {
    const pos = positions[existingIdx];
    const prevQty = pos.netQty;
    const sameDirection = prevQty === 0 || Math.sign(prevQty) === Math.sign(signedQty);

    if (sameDirection) {
      const newAbs = Math.abs(prevQty) + Math.abs(signedQty);
      const weightedAvg =
        newAbs > 0
          ? (Math.abs(prevQty) * pos.avgPrice + Math.abs(signedQty) * fillPrice) / newAbs
          : fillPrice;
      pos.netQty = prevQty + signedQty;
      pos.avgPrice = Number(weightedAvg.toFixed(2));
      pos.charges += charges;
      if (order.stopLoss) pos.stopLoss = order.stopLoss;
      if (order.target) pos.target = order.target;

      newLogs.push(
        makeLogEntry(
          'ENTRY',
          {
            symbol: order.symbol,
            tsym: order.tsym,
            side: order.side,
            qty: order.qty,
            price: fillPrice,
            charges,
            note: order.note || `Added to position (avg ₹${pos.avgPrice.toFixed(2)})`,
          },
          now,
        ),
      );
    } else {
      // Closing or reversing existing position
      const closedQty = Math.min(Math.abs(prevQty), Math.abs(signedQty));
      const grossPnl =
        prevQty > 0
          ? (fillPrice - pos.avgPrice) * closedQty
          : (pos.avgPrice - fillPrice) * closedQty;
      realizedDelta += grossPnl;

      const openingSide: PaperSide = prevQty > 0 ? 'BUY' : 'SELL';
      const legCharges = charges + estimateOrderCharges(openingSide, pos.avgPrice, closedQty, isMcx);
      const netPnl = Number((grossPnl - legCharges).toFixed(2));
      closedTrades.unshift({
        id: `trd_${now}_${Math.random().toString(36).slice(2, 7)}`,
        closedAt: now,
        symbol: pos.symbol,
        tsym: pos.tsym,
        side: openingSide,
        qty: closedQty,
        entryPrice: pos.avgPrice,
        exitPrice: fillPrice,
        grossPnl: Number(grossPnl.toFixed(2)),
        charges: Number(legCharges.toFixed(2)),
        netPnl,
        exitReason,
      });

      const logEventType: PaperTradeLogEventType =
        exitReason === 'Target Hit'
          ? 'TARGET_HIT'
          : exitReason === 'Stop-Loss Hit'
            ? 'SL_HIT'
            : exitReason === 'Square Off All'
              ? 'SQUARE_OFF'
              : 'EXIT';

      newLogs.push(
        makeLogEntry(
          logEventType,
          {
            symbol: pos.symbol,
            tsym: pos.tsym,
            side: order.side,
            qty: closedQty,
            price: fillPrice,
            charges: Number(legCharges.toFixed(2)),
            netPnl,
            note: `${exitReason} · Entry ₹${pos.avgPrice.toFixed(2)} → Exit ₹${fillPrice.toFixed(2)}`,
          },
          now,
        ),
      );

      const remaining = prevQty + signedQty;
      if (remaining === 0) {
        positions.splice(existingIdx, 1);
      } else if (Math.sign(remaining) === Math.sign(prevQty)) {
        pos.netQty = remaining;
        pos.realizedPnl += grossPnl;
        pos.charges += charges;
      } else {
        // Reversed position
        pos.netQty = remaining;
        pos.avgPrice = fillPrice;
        pos.realizedPnl += grossPnl;
        pos.charges += charges;
        pos.stopLoss = order.stopLoss;
        pos.target = order.target;
        pos.openedAt = now;
      }
    }
  }

  const nextRealized = Number((account.realizedPnl + realizedDelta).toFixed(2));
  const nextCharges = Number((account.totalCharges + charges).toFixed(2));
  const nextOrders = [
    executedOrder,
    ...account.orders.filter((o) => o.id !== order.id),
  ].slice(0, 120);

  const nextEquity = Number((account.startingCapital + nextRealized - nextCharges).toFixed(2));
  const equityCurve = [
    ...account.equityCurve,
    {
      timestamp: now,
      equity: nextEquity,
      pnl: Number((nextRealized - nextCharges).toFixed(2)),
    },
  ].slice(-80);

  const nextTradeLog = [...newLogs, ...(account.tradeLog || [])].slice(0, 250);

  return {
    ...account,
    realizedPnl: nextRealized,
    totalCharges: nextCharges,
    positions,
    orders: nextOrders,
    closedTrades: closedTrades.slice(0, 120),
    tradeLog: nextTradeLog,
    equityCurve,
  };
}

export function submitPaperOrder(
  account: PaperAccountState,
  input: PlaceOrderInput,
  liveTicks: Record<string, TickUpdate>,
): { nextState: PaperAccountState; message: string; ok: boolean } {
  const lots = Math.max(1, Math.min(200, Math.floor(input.lots)));
  const qty = lots * input.contract.lotSize;
  const key = `${input.contract.exch}|${input.contract.token}`;
  const liveLtp = liveTicks[key]?.lp ?? input.contract.ltp;

  if (!liveLtp || liveLtp <= 0) {
    return { nextState: account, message: 'No live price available for this contract.', ok: false };
  }

  const summary = computeAccountSummary(account, liveTicks);
  const refPrice = input.orderType === 'MARKET' ? liveLtp : input.limitPrice;
  if (refPrice <= 0) {
    return { nextState: account, message: 'Order price must be greater than zero.', ok: false };
  }

  // Only check margin when increasing exposure (not when closing an existing opposite position)
  const existingPos = account.positions.find(
    (p) => p.key === key && p.product === input.product,
  );
  const isClosing =
    existingPos &&
    ((existingPos.netQty > 0 && input.side === 'SELL') ||
      (existingPos.netQty < 0 && input.side === 'BUY'));

  if (!isClosing) {
    const reqMargin = estimateOrderMargin(input.side, refPrice, lots, input.contract.lotSize);
    if (reqMargin > summary.availableMargin) {
      return {
        nextState: account,
        message: `Insufficient paper margin (need ₹${Math.round(reqMargin).toLocaleString('en-IN')}, avail ₹${Math.round(summary.availableMargin).toLocaleString('en-IN')}).`,
        ok: false,
      };
    }
  }

  const now = Date.now();
  const order: PaperOrder = {
    id: `ord_${now}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: now,
    symbol: input.contract.symbol,
    exch: input.contract.exch,
    token: input.contract.token,
    tsym: input.contract.tsym,
    strike: input.contract.strike,
    optt: input.contract.optt,
    side: input.side,
    product: input.product,
    orderType: input.orderType,
    lots,
    lotSize: input.contract.lotSize,
    qty,
    limitPrice: Number(refPrice.toFixed(2)),
    triggerPrice: input.triggerPrice ? Number(input.triggerPrice.toFixed(2)) : undefined,
    stopLoss: input.stopLoss && input.stopLoss > 0 ? Number(input.stopLoss.toFixed(2)) : undefined,
    target: input.target && input.target > 0 ? Number(input.target.toFixed(2)) : undefined,
    status: 'OPEN',
    charges: 0,
    note: input.note,
  };

  // Market orders & immediately marketable Limit orders fill right away
  const immediateLimitFill =
    input.orderType === 'LIMIT' &&
    ((input.side === 'BUY' && liveLtp <= order.limitPrice) ||
      (input.side === 'SELL' && liveLtp >= order.limitPrice));

  if (input.orderType === 'MARKET' || immediateLimitFill) {
    const fillPrice = Number(Math.max(0.05, liveLtp).toFixed(2));
    const nextState = applyFillToAccount(account, order, fillPrice, 'Manual');
    return {
      nextState,
      message: `${order.side} ${qty} ${order.tsym} filled @ ₹${fillPrice.toFixed(2)}`,
      ok: true,
    };
  }

  // Otherwise rest in Open Orders until live tick triggers it
  const queuedLog = makeLogEntry(
    'ORDER_QUEUED',
    {
      symbol: order.symbol,
      tsym: order.tsym,
      side: order.side,
      qty: order.qty,
      price: order.limitPrice,
      charges: 0,
      note: `${order.orderType} ${order.product}${order.triggerPrice ? ` · Trig ₹${order.triggerPrice.toFixed(2)}` : ''}`,
    },
    now,
  );

  return {
    nextState: {
      ...account,
      orders: [order, ...account.orders].slice(0, 120),
      tradeLog: [queuedLog, ...(account.tradeLog || [])].slice(0, 250),
    },
    message: `${order.orderType} ${order.side} ${qty} ${order.tsym} queued @ ₹${order.limitPrice.toFixed(2)}`,
    ok: true,
  };
}

export function processPaperTicks(
  account: PaperAccountState,
  liveTicks: Record<string, TickUpdate>,
): { nextState: PaperAccountState; events: string[] } {
  let state = account;
  const events: string[] = [];

  // 1. Check resting OPEN Limit / SL-LMT orders
  const openOrders = state.orders.filter((o) => o.status === 'OPEN');
  for (const ord of openOrders) {
    const key = `${ord.exch}|${ord.token}`;
    const lp = liveTicks[key]?.lp;
    if (lp === undefined || lp <= 0) continue;

    let shouldFill = false;
    if (ord.orderType === 'LIMIT') {
      if (ord.side === 'BUY' && lp <= ord.limitPrice) shouldFill = true;
      if (ord.side === 'SELL' && lp >= ord.limitPrice) shouldFill = true;
    } else if (ord.orderType === 'SL-LMT' && ord.triggerPrice) {
      if (ord.side === 'BUY' && lp >= ord.triggerPrice) shouldFill = true;
      if (ord.side === 'SELL' && lp <= ord.triggerPrice) shouldFill = true;
    }

    if (shouldFill) {
      state = applyFillToAccount(state, ord, lp, 'Manual');
      events.push(`${ord.orderType} filled: ${ord.side} ${ord.qty} ${ord.tsym} @ ₹${lp.toFixed(2)}`);
    }
  }

  // 2. Check active position Stop-Loss / Target brackets
  const activePositions = [...state.positions];
  for (const pos of activePositions) {
    const lp = liveTicks[pos.key]?.lp;
    if (lp === undefined || lp <= 0 || pos.netQty === 0) continue;

    const isLong = pos.netQty > 0;
    let triggerReason: 'Target Hit' | 'Stop-Loss Hit' | null = null;

    if (pos.target && ((isLong && lp >= pos.target) || (!isLong && lp <= pos.target))) {
      triggerReason = 'Target Hit';
    } else if (pos.stopLoss && ((isLong && lp <= pos.stopLoss) || (!isLong && lp >= pos.stopLoss))) {
      triggerReason = 'Stop-Loss Hit';
    }

    if (triggerReason) {
      const exitSide: PaperSide = isLong ? 'SELL' : 'BUY';
      const qty = Math.abs(pos.netQty);
      const exitOrder: PaperOrder = {
        id: `brk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: Date.now(),
        symbol: pos.symbol,
        exch: pos.exch,
        token: pos.token,
        tsym: pos.tsym,
        strike: pos.strike,
        optt: pos.optt,
        side: exitSide,
        product: pos.product,
        orderType: 'MARKET',
        lots: Math.max(1, Math.round(qty / Math.max(1, pos.lotSize))),
        lotSize: pos.lotSize,
        qty,
        limitPrice: lp,
        status: 'OPEN',
        charges: 0,
        note: triggerReason,
      };
      state = applyFillToAccount(state, exitOrder, lp, triggerReason);
      events.push(`${triggerReason}: Exited ${pos.tsym} @ ₹${lp.toFixed(2)}`);
    }
  }

  return { nextState: state, events };
}

export function exitPaperPosition(
  account: PaperAccountState,
  pos: PaperPosition,
  liveTicks: Record<string, TickUpdate>,
  reason: PaperClosedTrade['exitReason'] = 'Manual',
): PaperAccountState {
  const lp = liveTicks[pos.key]?.lp ?? pos.avgPrice;
  const exitSide: PaperSide = pos.netQty > 0 ? 'SELL' : 'BUY';
  const qty = Math.abs(pos.netQty);
  const exitOrder: PaperOrder = {
    id: `ext_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: Date.now(),
    symbol: pos.symbol,
    exch: pos.exch,
    token: pos.token,
    tsym: pos.tsym,
    strike: pos.strike,
    optt: pos.optt,
    side: exitSide,
    product: pos.product,
    orderType: 'MARKET',
    lots: Math.max(1, Math.round(qty / Math.max(1, pos.lotSize))),
    lotSize: pos.lotSize,
    qty,
    limitPrice: lp,
    status: 'OPEN',
    charges: 0,
    note: reason,
  };
  return applyFillToAccount(account, exitOrder, lp, reason);
}

export function squareOffAllPaperPositions(
  account: PaperAccountState,
  liveTicks: Record<string, TickUpdate>,
): PaperAccountState {
  let state = account;
  const openList = [...state.positions];
  for (const pos of openList) {
    if (pos.netQty !== 0) {
      state = exitPaperPosition(state, pos, liveTicks, 'Square Off All');
    }
  }
  return state;
}

export function cancelPaperOrder(account: PaperAccountState, orderId: string): PaperAccountState {
  const targetOrder = account.orders.find((o) => o.id === orderId && o.status === 'OPEN');
  const cancelLog = targetOrder
    ? [
        makeLogEntry('CANCELLED', {
          symbol: targetOrder.symbol,
          tsym: targetOrder.tsym,
          side: targetOrder.side,
          qty: targetOrder.qty,
          price: targetOrder.limitPrice,
          charges: 0,
          note: `Cancelled resting ${targetOrder.orderType} order`,
        }),
      ]
    : [];

  return {
    ...account,
    orders: account.orders.map((o) =>
      o.id === orderId && o.status === 'OPEN' ? { ...o, status: 'CANCELLED' } : o,
    ),
    tradeLog: [...cancelLog, ...(account.tradeLog || [])].slice(0, 250),
  };
}

export function updatePositionBracket(
  account: PaperAccountState,
  posKey: string,
  stopLoss?: number,
  target?: number,
): PaperAccountState {
  const targetPos = account.positions.find((p) => p.key === posKey);
  const nextSl = stopLoss && stopLoss > 0 ? Number(stopLoss.toFixed(2)) : undefined;
  const nextTgt = target && target > 0 ? Number(target.toFixed(2)) : undefined;

  const editLog = targetPos
    ? [
        makeLogEntry('BRACKET_EDIT', {
          symbol: targetPos.symbol,
          tsym: targetPos.tsym,
          qty: Math.abs(targetPos.netQty),
          price: targetPos.avgPrice,
          charges: 0,
          note: `Updated bracket: SL ${nextSl ? `₹${nextSl.toFixed(2)}` : 'OFF'} · TGT ${nextTgt ? `₹${nextTgt.toFixed(2)}` : 'OFF'}`,
        }),
      ]
    : [];

  return {
    ...account,
    positions: account.positions.map((p) =>
      p.key === posKey
        ? {
            ...p,
            stopLoss: nextSl,
            target: nextTgt,
          }
        : p,
    ),
    tradeLog: [...editLog, ...(account.tradeLog || [])].slice(0, 250),
  };
}

/**
 * Erases all recorded trade logs, closed trade journal rows, and completed/cancelled historical orders,
 * while preserving live open positions, resting OPEN orders, and starting capital.
 */
export function clearPaperTradeLog(account: PaperAccountState): PaperAccountState {
  return {
    ...account,
    tradeLog: [],
    closedTrades: [],
    orders: account.orders.filter((o) => o.status === 'OPEN'),
  };
}
