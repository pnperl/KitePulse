import crypto from 'node:crypto';
import { computeMaxPain } from '../src/lib/blackScholes.ts';
import {
  INDEX_CONFIGS,
  type AnomalyCategory,
  type AnomalySensitivity,
  type AnomalySeverity,
  type BuildupType,
  type BuySetupSuggestion,
  type IndexSymbol,
  type OiAnomalyEvent,
  type OptionChainResponse,
  type OptionLeg,
  type SignalsSnapshot,
  type TickUpdate,
} from '../src/types/market.ts';

interface TrackedContract {
  symbol: IndexSymbol;
  exch: string;
  token: string;
  tsym: string;
  strike: number;
  optt: 'CE' | 'PE';
  lastOi: number;
  lastLp: number;
  avgAbsOiDelta: number;
  samples: number;
  lastAlertAt: number;
}

const SENSITIVITY_CONFIG: Record<
  AnomalySensitivity,
  { minAbsOiDelta: number; minPctDelta: number; minMultiple: number; cooldownMs: number }
> = {
  conservative: {
    minAbsOiDelta: 45000,
    minPctDelta: 2.2,
    minMultiple: 3.4,
    cooldownMs: 45000,
  },
  balanced: {
    minAbsOiDelta: 22000,
    minPctDelta: 1.15,
    minMultiple: 2.3,
    cooldownMs: 22000,
  },
  aggressive: {
    minAbsOiDelta: 10000,
    minPctDelta: 0.65,
    minMultiple: 1.7,
    cooldownMs: 12000,
  },
};

export function classifyBuildup(priceChgPct: number, oiChg: number): BuildupType {
  if (Math.abs(oiChg) < 500) return 'Neutral';
  if (oiChg > 0 && priceChgPct > 0.45) return 'Long Buildup';
  if (oiChg > 0 && priceChgPct <= 0.45) return 'Short Buildup';
  // Never classify passive OI reduction without meaningful price movement (>= 1.0%)
  if (oiChg < 0 && priceChgPct >= 1.0) return 'Short Covering';
  if (oiChg < 0 && priceChgPct <= -1.0) return 'Long Unwinding';
  return 'Neutral';
}

export class OiAnomalyEngine {
  private contracts = new Map<string, TrackedContract>();
  private recentAnomalies: OiAnomalyEvent[] = [];
  private latestChains = new Map<IndexSymbol, OptionChainResponse>();
  private sensitivity: AnomalySensitivity = 'balanced';
  private readonly maxHistory = 60;

  public getSensitivity(): AnomalySensitivity {
    return this.sensitivity;
  }

  public setSensitivity(next: AnomalySensitivity): void {
    this.sensitivity = next;
  }

  public registerChainSnapshot(chain: OptionChainResponse): OiAnomalyEvent[] {
    this.latestChains.set(chain.symbol, chain);
    const initialSpikes: OiAnomalyEvent[] = [];

    for (const row of chain.rows) {
      for (const optt of ['CE', 'PE'] as const) {
        const leg = row[optt];
        if (!leg) continue;
        const key = `${leg.exch}|${leg.token}`;
        const existing = this.contracts.get(key);
        if (!existing) {
          this.contracts.set(key, {
            symbol: chain.symbol,
            exch: leg.exch,
            token: leg.token,
            tsym: leg.tsym,
            strike: row.strike,
            optt,
            lastOi: leg.oi,
            lastLp: leg.lp,
            avgAbsOiDelta: Math.max(4500, Math.round(leg.oi * 0.0028)),
            samples: 3,
            lastAlertAt: 0,
          });
        } else {
          existing.lastOi = leg.oi;
          existing.lastLp = leg.lp;
        }
      }
    }

    // Seed initial standout intraday OI writing anomalies once per symbol if history is empty
    const hasForSym = this.recentAnomalies.some((a) => a.symbol === chain.symbol);
    if (!hasForSym && chain.rows.length > 0) {
      const candidates: Array<{
        strike: number;
        optt: 'CE' | 'PE';
        leg: OptionLeg;
        absChg: number;
        pctChg: number;
      }> = [];

      for (const row of chain.rows) {
        for (const optt of ['CE', 'PE'] as const) {
          const leg = row[optt];
          if (!leg || leg.oi <= 0) continue;
          const prevOi = Math.max(1, leg.oi - leg.oiChg);
          const pctChg = (leg.oiChg / prevOi) * 100;
          if (Math.abs(pctChg) >= 14 && Math.abs(leg.oiChg) >= 150000) {
            candidates.push({
              strike: row.strike,
              optt,
              leg,
              absChg: Math.abs(leg.oiChg),
              pctChg,
            });
          }
        }
      }

      candidates.sort((a, b) => b.absChg - a.absChg);
      for (const c of candidates) {
        if (initialSpikes.length >= 2) break;
        const ev = this.buildEventFromDelta({
          symbol: chain.symbol,
          exch: c.leg.exch,
          token: c.leg.token,
          tsym: c.leg.tsym,
          strike: c.strike,
          optt: c.optt,
          oiBefore: Math.max(0, c.leg.oi - c.leg.oiChg),
          oiAfter: c.leg.oi,
          oiDelta: c.leg.oiChg,
          oiDeltaPct: Number(c.pctChg.toFixed(2)),
          velocityMultiple: Number((2.6 + Math.min(3.4, Math.abs(c.pctChg) / 10)).toFixed(1)),
          ltp: c.leg.lp,
          priceDeltaPct: c.leg.chgPct,
        });
        if (!ev) continue;
        this.pushAnomaly(ev);
        initialSpikes.push(ev);
      }
    }

    return initialSpikes;
  }

  public processTick(tick: TickUpdate): OiAnomalyEvent | null {
    const key = `${tick.e}|${tick.tk}`;
    const tracked = this.contracts.get(key);
    if (!tracked) return null;

    // Keep cached chain snapshot in sync with live ticks
    const chain = this.latestChains.get(tracked.symbol);
    if (chain) {
      if (tick.e === chain.spotExch && tick.tk === chain.spotToken && tick.lp !== undefined) {
        chain.spot = tick.lp;
      } else {
        const row = chain.rows.find((r) => r.strike === tracked.strike);
        const leg = row?.[tracked.optt];
        if (leg) {
          if (tick.lp !== undefined) {
            leg.lp = tick.lp;
            if (leg.prevClose > 0) {
              leg.chgPct = Number((((leg.lp - leg.prevClose) / leg.prevClose) * 100).toFixed(2));
            }
          }
          if (tick.oi !== undefined) {
            const diff = tick.oi - leg.oi;
            leg.oi = tick.oi;
            leg.oiChg += diff;
          }
          if (tick.v !== undefined) {
            leg.vol = tick.v;
          }
        }
      }
    }

    if (tick.oi === undefined) {
      if (tick.lp !== undefined) tracked.lastLp = tick.lp;
      return null;
    }

    const prevOi = tracked.lastOi;
    const prevLp = tracked.lastLp;
    const nextOi = tick.oi;
    const nextLp = tick.lp ?? prevLp;
    const oiDelta = nextOi - prevOi;
    const absOiDelta = Math.abs(oiDelta);

    // Update state immediately
    tracked.lastOi = nextOi;
    tracked.lastLp = nextLp;

    if (prevOi <= 0 || absOiDelta === 0) return null;

    const cfg = SENSITIVITY_CONFIG[this.sensitivity];
    const oiDeltaPct = (oiDelta / prevOi) * 100;
    const priceDeltaPct = prevLp > 0 ? ((nextLp - prevLp) / prevLp) * 100 : 0;
    const baseline = Math.max(3000, tracked.avgAbsOiDelta);
    const velocityMultiple = absOiDelta / baseline;

    // Exponentially update baseline (dampen outlier spikes so baseline stays honest)
    const cappedSample = Math.min(absOiDelta, baseline * 2.5);
    tracked.avgAbsOiDelta = tracked.avgAbsOiDelta * 0.85 + cappedSample * 0.15;
    tracked.samples += 1;

    const now = Date.now();
    const isCooldownOver = now - tracked.lastAlertAt >= cfg.cooldownMs;
    const triggersAbsolute = absOiDelta >= cfg.minAbsOiDelta;
    const triggersRelative =
      Math.abs(oiDeltaPct) >= cfg.minPctDelta && velocityMultiple >= cfg.minMultiple;

    if (!isCooldownOver || !triggersAbsolute || !triggersRelative) {
      return null;
    }

    const ev = this.buildEventFromDelta({
      symbol: tracked.symbol,
      exch: tracked.exch,
      token: tracked.token,
      tsym: tracked.tsym,
      strike: tracked.strike,
      optt: tracked.optt,
      oiBefore: prevOi,
      oiAfter: nextOi,
      oiDelta,
      oiDeltaPct: Number(oiDeltaPct.toFixed(2)),
      velocityMultiple: Number(velocityMultiple.toFixed(1)),
      ltp: nextLp,
      priceDeltaPct: Number(priceDeltaPct.toFixed(2)),
    });

    if (!ev) {
      // Unconfirmed OI reduction or weak isolated tick — do not lock cooldown or fire noisy alert
      return null;
    }

    tracked.lastAlertAt = now;
    this.pushAnomaly(ev);
    return ev;
  }

  /**
   * Computes live multi-factor chain context (Spot day %, chain PCR, net PE-CE OI change,
   * and opposite-leg OI activity at the same strike) to validate OI anomalies before alerting.
   */
  private getStrikeConfluence(symbol: IndexSymbol, strike: number, optt: 'CE' | 'PE'): {
    spotDayPct: number;
    pcr: number;
    netPutCallOiChg: number;
    oppositeLegOiChg: number;
    oppositeLegChgPct: number;
  } {
    const chain = this.latestChains.get(symbol);
    if (!chain || chain.rows.length === 0) {
      return {
        spotDayPct: 0,
        pcr: 1,
        netPutCallOiChg: 0,
        oppositeLegOiChg: 0,
        oppositeLegChgPct: 0,
      };
    }

    let totalCeOi = 0;
    let totalPeOi = 0;
    let totalCeOiChg = 0;
    let totalPeOiChg = 0;
    let oppositeLegOiChg = 0;
    let oppositeLegChgPct = 0;

    for (const r of chain.rows) {
      if (r.CE) {
        totalCeOi += r.CE.oi;
        totalCeOiChg += r.CE.oiChg;
      }
      if (r.PE) {
        totalPeOi += r.PE.oi;
        totalPeOiChg += r.PE.oiChg;
      }
      if (r.strike === strike) {
        const opp = optt === 'CE' ? r.PE : r.CE;
        if (opp) {
          oppositeLegOiChg = opp.oiChg;
          oppositeLegChgPct = opp.chgPct;
        }
      }
    }

    const spotDayPct =
      chain.spotPrevClose > 0
        ? Number((((chain.spot - chain.spotPrevClose) / chain.spotPrevClose) * 100).toFixed(2))
        : 0;
    const pcr = totalCeOi > 0 ? Number((totalPeOi / totalCeOi).toFixed(2)) : 1;

    return {
      spotDayPct,
      pcr,
      netPutCallOiChg: totalPeOiChg - totalCeOiChg,
      oppositeLegOiChg,
      oppositeLegChgPct,
    };
  }

  private buildEventFromDelta(input: {
    symbol: IndexSymbol;
    exch: string;
    token: string;
    tsym: string;
    strike: number;
    optt: 'CE' | 'PE';
    oiBefore: number;
    oiAfter: number;
    oiDelta: number;
    oiDeltaPct: number;
    velocityMultiple: number;
    ltp: number;
    priceDeltaPct: number;
  }): OiAnomalyEvent | null {
    const conf = this.getStrikeConfluence(input.symbol, input.strike, input.optt);
    let category: AnomalyCategory;
    let implication: 'Bullish' | 'Bearish' | 'Volatile';
    const confirmTags: string[] = [];

    if (input.oiDelta > 0) {
      if (input.optt === 'CE') {
        if (input.priceDeltaPct > 0.75) {
          category = 'Call Long Buildup';
          implication = 'Bullish';
        } else {
          category = 'Call Writing Spike';
          implication = 'Bearish';
        }
      } else {
        if (input.priceDeltaPct > 0.75) {
          category = 'Put Long Buildup';
          implication = 'Bearish';
        } else {
          category = 'Put Writing Spike';
          implication = 'Bullish';
        }
      }

      // Evaluate multi-factor confluence for OI addition spikes
      if (implication === 'Bullish') {
        if (conf.spotDayPct >= 0.12) confirmTags.push(`Spot +${conf.spotDayPct.toFixed(2)}%`);
        if (conf.pcr >= 1.02 || conf.netPutCallOiChg > 0) confirmTags.push(`PCR ${conf.pcr.toFixed(2)}`);
      } else {
        if (conf.spotDayPct <= -0.12) confirmTags.push(`Spot ${conf.spotDayPct.toFixed(2)}%`);
        if (conf.pcr <= 0.98 || conf.netPutCallOiChg < 0) confirmTags.push(`PCR ${conf.pcr.toFixed(2)}`);
      }
      // On conservative mode, require at least 1 broader confluence factor so isolated noise spikes are filtered
      if (this.sensitivity === 'conservative' && confirmTags.length === 0) {
        return null;
      }
    } else {
      // NEVER classify OI reduction alone!
      // Require strong option price move (>= 1.25%) PLUS multi-factor confirmation (Spot + PCR/Net OI + Opposite-leg activity)
      if (Math.abs(input.priceDeltaPct) < 1.25) {
        return null;
      }

      if (input.optt === 'CE') {
        if (input.priceDeltaPct >= 1.25) {
          category = 'Call Short Covering';
          implication = 'Bullish';
        } else {
          category = 'Call Long Unwinding';
          implication = 'Bearish';
        }
      } else {
        if (input.priceDeltaPct >= 1.25) {
          category = 'Put Short Covering';
          implication = 'Bearish';
        } else {
          category = 'Put Long Unwinding';
          implication = 'Bullish';
        }
      }

      let confirmations = 0;
      if (implication === 'Bullish') {
        if (conf.spotDayPct >= 0.15) {
          confirmations += 1;
          confirmTags.push(`Spot +${conf.spotDayPct.toFixed(2)}%`);
        }
        if (conf.pcr >= 1.02 || conf.netPutCallOiChg > 0) {
          confirmations += 1;
          confirmTags.push(`PCR ${conf.pcr.toFixed(2)}`);
        }
        // Opposite leg confirmation: PE writing (PE OI rising while CE sheds) or CE buying momentum
        if (
          (input.optt === 'CE' && conf.oppositeLegOiChg > 0) ||
          (input.optt === 'PE' && conf.oppositeLegChgPct > 0.8)
        ) {
          confirmations += 1;
          confirmTags.push(input.optt === 'CE' ? 'PE writing confluence' : 'CE price surge');
        }
      } else {
        if (conf.spotDayPct <= -0.15) {
          confirmations += 1;
          confirmTags.push(`Spot ${conf.spotDayPct.toFixed(2)}%`);
        }
        if (conf.pcr <= 0.98 || conf.netPutCallOiChg < 0) {
          confirmations += 1;
          confirmTags.push(`PCR ${conf.pcr.toFixed(2)}`);
        }
        if (
          (input.optt === 'PE' && conf.oppositeLegOiChg > 0) ||
          (input.optt === 'CE' && conf.oppositeLegChgPct > 0.8)
        ) {
          confirmations += 1;
          confirmTags.push(input.optt === 'PE' ? 'CE writing confluence' : 'PE price surge');
        }
      }

      // Require at least 2 independent confirmations alongside price move before firing any OI-reduction alert
      const minConfirmations = this.sensitivity === 'aggressive' ? 1 : 2;
      if (confirmations < minConfirmations) {
        return null;
      }
      confirmTags.unshift(`LTP ${input.priceDeltaPct >= 0 ? '+' : ''}${input.priceDeltaPct.toFixed(1)}%`);
    }

    const severity: AnomalySeverity =
      (input.velocityMultiple >= 3.2 || Math.abs(input.oiDeltaPct) >= 2.5) && confirmTags.length >= 1
        ? 'high'
        : 'elevated';

    const dirVerb = input.oiDelta > 0 ? 'added' : 'shed';
    const deltaLakhs = `${(Math.abs(input.oiDelta) / 1e5).toFixed(2)}L`;
    const confSuffix = confirmTags.length > 0 ? ` · Confirmed: ${confirmTags.join(', ')}` : '';
    const summary = `${input.strike} ${input.optt} ${dirVerb} ${deltaLakhs} OI (${input.oiDeltaPct > 0 ? '+' : ''}${input.oiDeltaPct}%, ${input.velocityMultiple}× norm)${confSuffix}`;

    return {
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      ...input,
      category,
      severity,
      implication,
      summary,
    };
  }

  private pushAnomaly(ev: OiAnomalyEvent): void {
    this.recentAnomalies.unshift(ev);
    if (this.recentAnomalies.length > this.maxHistory) {
      this.recentAnomalies.length = this.maxHistory;
    }
  }

  public getAnomalies(symbol?: IndexSymbol): OiAnomalyEvent[] {
    if (!symbol) return [...this.recentAnomalies];
    return this.recentAnomalies.filter((a) => a.symbol === symbol);
  }

  public clearAnomalies(symbol?: IndexSymbol): void {
    if (!symbol) {
      this.recentAnomalies = [];
      return;
    }
    this.recentAnomalies = this.recentAnomalies.filter((a) => a.symbol !== symbol);
  }

  public getLatestChainContext(symbol: IndexSymbol): {
    spot: number;
    spotExch: string;
    spotToken: string;
    spotDayPct: number;
    resistanceWall: number | null;
    supportWall: number | null;
    topCeWalls: Array<{ strike: number; oi: number }>;
    topPeWalls: Array<{ strike: number; oi: number }>;
    maxPain: number | null;
    netPutCallOiChg: number;
    avgChainIv: number | null;
  } | null {
    const chain = this.latestChains.get(symbol);
    if (!chain || chain.rows.length === 0) return null;

    let maxCe = { oi: 0, strike: null as number | null };
    let maxPe = { oi: 0, strike: null as number | null };
    const ceWalls: Array<{ strike: number; oi: number }> = [];
    const peWalls: Array<{ strike: number; oi: number }> = [];
    let totalCeOiChg = 0;
    let totalPeOiChg = 0;
    let ivSum = 0;
    let ivCount = 0;

    for (const r of chain.rows) {
      if (r.CE) {
        totalCeOiChg += r.CE.oiChg;
        if (r.CE.oi > 0) ceWalls.push({ strike: r.strike, oi: r.CE.oi });
        if (r.CE.oi > maxCe.oi) maxCe = { oi: r.CE.oi, strike: r.strike };
        if (r.CE.iv > 0) {
          ivSum += r.CE.iv;
          ivCount += 1;
        }
      }
      if (r.PE) {
        totalPeOiChg += r.PE.oiChg;
        if (r.PE.oi > 0) peWalls.push({ strike: r.strike, oi: r.PE.oi });
        if (r.PE.oi > maxPe.oi) maxPe = { oi: r.PE.oi, strike: r.strike };
        if (r.PE.iv > 0) {
          ivSum += r.PE.iv;
          ivCount += 1;
        }
      }
    }

    ceWalls.sort((a, b) => b.oi - a.oi);
    peWalls.sort((a, b) => b.oi - a.oi);

    const { maxPainStrike } = computeMaxPain(chain.rows);
    const spotDayPct =
      chain.spotPrevClose > 0
        ? Number((((chain.spot - chain.spotPrevClose) / chain.spotPrevClose) * 100).toFixed(2))
        : 0;

    return {
      spot: chain.spot,
      spotExch: chain.spotExch,
      spotToken: chain.spotToken,
      spotDayPct,
      resistanceWall: maxCe.strike,
      supportWall: maxPe.strike,
      topCeWalls: ceWalls.slice(0, 4),
      topPeWalls: peWalls.slice(0, 4),
      maxPain: maxPainStrike ?? null,
      netPutCallOiChg: totalPeOiChg - totalCeOiChg,
      avgChainIv: ivCount > 0 ? Number((ivSum / ivCount).toFixed(1)) : null,
    };
  }

  public generateSignalsSnapshot(chain: OptionChainResponse): SignalsSnapshot {
    const cfg = INDEX_CONFIGS[chain.symbol];
    const spot = chain.spot;
    const atm = chain.atm;
    const rows = chain.rows;

    let totalCeOi = 0;
    let totalPeOi = 0;
    let totalCeOiChg = 0;
    let totalPeOiChg = 0;
    let maxCe = { oi: 0, strike: null as number | null };
    let maxPe = { oi: 0, strike: null as number | null };
    let avgIvSum = 0;
    let avgIvCount = 0;

    for (const r of rows) {
      if (r.CE) {
        totalCeOi += r.CE.oi;
        totalCeOiChg += r.CE.oiChg;
        if (r.CE.oi > maxCe.oi) maxCe = { oi: r.CE.oi, strike: r.strike };
        if (r.CE.iv > 0) {
          avgIvSum += r.CE.iv;
          avgIvCount += 1;
        }
      }
      if (r.PE) {
        totalPeOi += r.PE.oi;
        totalPeOiChg += r.PE.oiChg;
        if (r.PE.oi > maxPe.oi) maxPe = { oi: r.PE.oi, strike: r.strike };
        if (r.PE.iv > 0) {
          avgIvSum += r.PE.iv;
          avgIvCount += 1;
        }
      }
    }

    const pcr = totalCeOi > 0 ? Number((totalPeOi / totalCeOi).toFixed(2)) : 1;
    const avgChainIv = avgIvCount > 0 ? avgIvSum / avgIvCount : 15;
    const netPutCallOiChg = totalPeOiChg - totalCeOiChg;
    const { maxPainStrike } = computeMaxPain(rows);
    const spotDayPct =
      chain.spotPrevClose > 0 ? ((spot - chain.spotPrevClose) / chain.spotPrevClose) * 100 : 0;

    // Factor in recent anomalies (last 10 minutes) for directional score
    const symAnomalies = this.getAnomalies(chain.symbol);
    const recentWindow = symAnomalies.filter((a) => Date.now() - a.timestamp < 10 * 60 * 1000);
    let anomalyBias = 0;
    for (const a of recentWindow.slice(0, 6)) {
      const weight = a.severity === 'high' ? 2 : 1;
      if (a.implication === 'Bullish') anomalyBias += weight;
      if (a.implication === 'Bearish') anomalyBias -= weight;
    }

    // Compute composite directional score (-100 bearish to +100 bullish)
    let rawScore = 0;
    if (pcr >= 1.15) rawScore += 28;
    else if (pcr >= 1.02) rawScore += 14;
    else if (pcr <= 0.85) rawScore -= 28;
    else if (pcr <= 0.95) rawScore -= 14;

    if (netPutCallOiChg > 0) rawScore += 24;
    else if (netPutCallOiChg < 0) rawScore -= 24;

    if (spotDayPct > 0.2) rawScore += 18;
    else if (spotDayPct < -0.2) rawScore -= 18;

    if (maxPainStrike && maxPainStrike > spot + cfg.step * 0.5) rawScore += 10;
    else if (maxPainStrike && maxPainStrike < spot - cfg.step * 0.5) rawScore -= 10;

    rawScore += Math.max(-20, Math.min(20, anomalyBias * 5));

    const marketBias: 'Bullish' | 'Bearish' | 'Neutral-Range' =
      rawScore >= 16 ? 'Bullish' : rawScore <= -16 ? 'Bearish' : 'Neutral-Range';

    const convictionScore = Math.min(94, Math.max(48, Math.round(52 + Math.abs(rawScore) * 0.45)));

    const buildSuggestion = (
      side: 'BUY CE' | 'BUY PE',
      targetStrike: number,
      rank: 'Primary' | 'Alternative' | 'Hedge / Scalp',
    ): BuySetupSuggestion | null => {
      const optt = side === 'BUY CE' ? 'CE' : 'PE';
      // Find exact or nearest available strike in rows
      let bestRow = rows.find((r) => r.strike === targetStrike && r[optt]);
      if (!bestRow) {
        bestRow = rows
          .filter((r) => Boolean(r[optt]))
          .sort((a, b) => Math.abs(a.strike - targetStrike) - Math.abs(b.strike - targetStrike))[0];
      }
      const leg = bestRow?.[optt];
      if (!bestRow || !leg || leg.lp <= 0) return null;

      const strike = bestRow.strike;
      const diffFromSpotPts = Number((strike - spot).toFixed(2));
      const diffFromSpotPct = spot > 0 ? Number(((diffFromSpotPts / spot) * 100).toFixed(2)) : 0;

      let moneyness: 'ITM' | 'ATM' | 'OTM' = 'ATM';
      if (strike !== atm) {
        if (optt === 'CE') moneyness = strike < spot ? 'ITM' : 'OTM';
        else moneyness = strike > spot ? 'ITM' : 'OTM';
      }

      const breakeven =
        optt === 'CE'
          ? Number((strike + leg.lp).toFixed(2))
          : Number((strike - leg.lp).toFixed(2));
      const breakevenMovePct =
        spot > 0 ? Number((((breakeven - spot) / spot) * 100).toFixed(2)) : 0;

      const orderValuePerLot = Number((leg.lp * cfg.lotSize).toFixed(2));
      const buildup = classifyBuildup(leg.chgPct, leg.oiChg);

      const drivers: string[] = [
        `Chain PCR stands at ${pcr.toFixed(2)} (${pcr >= 1.1 ? 'Put writers defending downside' : pcr <= 0.9 ? 'Call writers capping upside' : 'balanced OI positioning'}).`,
        `Intraday OI shift favors ${netPutCallOiChg >= 0 ? 'Put writing' : 'Call writing'} by ${(Math.abs(netPutCallOiChg) / 1e5).toFixed(1)}L contracts.`,
        `Spot is ${spotDayPct >= 0 ? '+' : ''}${spotDayPct.toFixed(2)}% on the session (${spot.toFixed(1)} vs Max Pain ${maxPainStrike ?? 'N/A'}).`,
      ];

      if (recentWindow.length > 0) {
        const latest = recentWindow[0];
        drivers.push(`Recent OI anomaly: ${latest.category} at ${latest.strike} ${latest.optt} (${latest.summary}).`);
      }

      const ivDeltaVsAvg = Number((leg.iv - avgChainIv).toFixed(1));
      const strikeRationale =
        moneyness === 'ITM'
          ? `1-step ITM (${strike} ${optt}) chosen for higher Delta (${leg.delta.toFixed(2)}) and lower Theta burn (${leg.theta.toFixed(1)}/day) compared to OTM strikes; IV is ${ivDeltaVsAvg >= 0 ? '+' : ''}${ivDeltaVsAvg}% vs chain mean.`
          : moneyness === 'ATM'
            ? `ATM (${strike} ${optt}) offers peak Gamma responsiveness (Δ ${leg.delta.toFixed(2)}) and tightest liquidity with breakeven at ${breakeven.toFixed(1)} (${breakevenMovePct >= 0 ? '+' : ''}${breakevenMovePct}% from spot).`
            : `Near-OTM (${strike} ${optt}) reduces capital outlay to ₹${orderValuePerLot.toLocaleString('en-IN')}/lot for momentum continuation while keeping Δ at ${leg.delta.toFixed(2)}.`;

      const riskNotes: string[] = [
        `Daily Theta decay is ${leg.theta.toFixed(2)} pts/day (₹${Math.abs(leg.theta * cfg.lotSize).toFixed(0)}/lot/day if spot stalls).`,
        optt === 'CE'
          ? `Watch major Call OI resistance at ${maxCe.strike ?? 'overhead strikes'}; momentum may stall approaching that wall.`
          : `Watch major Put OI support at ${maxPe.strike ?? 'lower strikes'}; downside follow-through requires Put writers unwinding.`,
        `Read-only analytical screen — verify bid-ask spread and risk limits on your broker before acting.`,
      ];

      return {
        id: `${chain.symbol}-${strike}-${optt}-${rank}`,
        rank,
        side,
        symbol: chain.symbol,
        exch: leg.exch,
        token: leg.token,
        tsym: leg.tsym,
        strike,
        optt,
        expiryLabel: chain.expiryLabel,
        dteDays: chain.dteDays,
        premium: leg.lp,
        lotSize: cfg.lotSize,
        orderValuePerLot,
        dayChangePct: leg.chgPct,
        diffFromSpotPts,
        diffFromSpotPct,
        moneyness,
        breakeven,
        breakevenMovePct,
        iv: leg.iv,
        delta: leg.delta,
        theta: leg.theta,
        oi: leg.oi,
        oiChg: leg.oiChg,
        buildup,
        logic: {
          marketBias,
          convictionScore,
          drivers,
          strikeRationale,
          riskNotes,
          keyLevels: {
            support: maxPe.strike,
            resistance: maxCe.strike,
            maxPain: maxPainStrike,
            pcr,
            netPutCallOiChg,
          },
        },
      };
    };

    const suggestions: BuySetupSuggestion[] = [];
    if (marketBias === 'Bullish') {
      const s1 = buildSuggestion('BUY CE', atm, 'Primary');
      const s2 = buildSuggestion('BUY CE', atm - cfg.step, 'Alternative');
      const s3 = buildSuggestion('BUY PE', atm, 'Hedge / Scalp');
      if (s1) suggestions.push(s1);
      if (s2) suggestions.push(s2);
      if (s3) suggestions.push(s3);
    } else if (marketBias === 'Bearish') {
      const s1 = buildSuggestion('BUY PE', atm, 'Primary');
      const s2 = buildSuggestion('BUY PE', atm + cfg.step, 'Alternative');
      const s3 = buildSuggestion('BUY CE', atm, 'Hedge / Scalp');
      if (s1) suggestions.push(s1);
      if (s2) suggestions.push(s2);
      if (s3) suggestions.push(s3);
    } else {
      const s1 = buildSuggestion('BUY CE', atm, 'Primary');
      const s2 = buildSuggestion('BUY PE', atm, 'Alternative');
      if (s1) suggestions.push(s1);
      if (s2) suggestions.push(s2);
    }

    return {
      symbol: chain.symbol,
      spot,
      atm,
      pcr,
      updatedAt: Date.now(),
      marketBias,
      suggestions,
      anomalies: symAnomalies.slice(0, 25),
    };
  }
}
