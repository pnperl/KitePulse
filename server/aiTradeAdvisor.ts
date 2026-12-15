import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { computeMaxPain } from '../src/lib/blackScholes.ts';
import {
  INDEX_CONFIGS,
  type AiCandidateContract,
  type AiMarketScanRequest,
  type AiMarketScanResponse,
  type AiMarketTrendContext,
  type AiOrderPromptRequest,
  type AiOrderPromptResponse,
  type OiAnomalyEvent,
  type OptionChainResponse,
  type SupportResistanceResponse,
} from '../src/types/market.ts';
import type {
  AlgoConditionCheck,
  AlgoDecisionType,
  AlgoEvaluationRequest,
  AlgoEvaluationResponse,
} from '../src/types/algo.ts';

function getGeminiClient(timeoutMs = 15_000): GoogleGenAI {
  const apiKey = (process.env['GEMINI_API_KEY'] || '').trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in Settings > Secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: timeoutMs,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

type AdvisorModel = 'gemini-4-hydrogen' | 'gemini-3.5-flash-lite';

// Adaptive cooldowns: short cooldown for 503/timeout bursts, long cooldown for exhausted Free-Tier daily quota
const TRANSIENT_COOLDOWN_MS = 180_000;
const DAILY_QUOTA_COOLDOWN_MS = 30 * 60_000;
const modelCooldownUntil = new Map<AdvisorModel, number>();
const inFlightRequests = new Map<string, Promise<AiOrderPromptResponse>>();
const recentPlanCache = new Map<string, { expiresAt: number; plan: AiOrderPromptResponse }>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getOrderedModels(preferLiteFirst = false): AdvisorModel[] {
  const now = Date.now();
  const primary: AdvisorModel = preferLiteFirst ? 'gemini-3.5-flash-lite' : 'gemini-4-hydrogen';
  const fallback: AdvisorModel = preferLiteFirst ? 'gemini-4-hydrogen' : 'gemini-3.5-flash-lite';
  const primaryCooling = (modelCooldownUntil.get(primary) ?? 0) > now;
  const fallbackCooling = (modelCooldownUntil.get(fallback) ?? 0) > now;
  if (primaryCooling && !fallbackCooling) {
    return [fallback, primary];
  }
  return [primary, fallback];
}

function isDailyQuotaError(rawMsg: string): boolean {
  const lower = rawMsg.toLowerCase();
  return (
    (rawMsg.includes('429') || rawMsg.includes('RESOURCE_EXHAUSTED')) &&
    (lower.includes('per day') ||
      lower.includes('perday') ||
      lower.includes('daily') ||
      lower.includes('free_tier_requests'))
  );
}

function isTransientGeminiError(rawMsg: string): boolean {
  const lower = rawMsg.toLowerCase();
  return (
    rawMsg.includes('503') ||
    rawMsg.includes('504') ||
    rawMsg.includes('502') ||
    rawMsg.includes('500') ||
    rawMsg.includes('UNAVAILABLE') ||
    rawMsg.includes('DEADLINE_EXCEEDED') ||
    rawMsg.includes('INTERNAL') ||
    rawMsg.includes('429') ||
    rawMsg.includes('RESOURCE_EXHAUSTED') ||
    lower.includes('high demand') ||
    lower.includes('deadline expired') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('abort') ||
    lower.includes('fetch failed') ||
    lower.includes('econnreset') ||
    lower.includes('socket')
  );
}

async function callGeminiStructuredJson<T>(opts: {
  contents: string;
  systemInstruction: string;
  responseSchema: Record<string, unknown>;
  transientErrorMessage: string;
  emptyErrorMessage: string;
  parseErrorMessage: string;
  preferLiteFirst?: boolean;
}): Promise<T> {
  const now = Date.now();
  const ordered = getOrderedModels(opts.preferLiteFirst);
  // Skip any model known to have an exhausted daily quota if another model is available
  const activeModels = ordered.filter((m) => (modelCooldownUntil.get(m) ?? 0) <= now);
  const modelOrder = activeModels.length > 0 ? activeModels : ordered;

  let response: Awaited<ReturnType<GoogleGenAI['models']['generateContent']>> | null = null;
  let lastErr: unknown = null;
  let sawTransientError = false;
  let sawDailyQuota = false;
  let allDailyQuota = true;

  outer: for (let i = 0; i < modelOrder.length; i++) {
    const modelName = modelOrder[i];
    const hasAnotherModel = i < modelOrder.length - 1;
    const timeoutMs = modelName === 'gemini-4-hydrogen' ? 9_500 : 16_000;
    // Give the fast lite model up to 5 attempts with jittered exponential backoff to ride out brief 503 spikes
    const maxAttempts = modelName === 'gemini-3.5-flash-lite' ? 5 : hasAnotherModel ? 1 : 3;
    const ai = getGeminiClient(timeoutMs);

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        response = await ai.models.generateContent({
          model: modelName,
          contents: opts.contents,
          config: {
            abortSignal: AbortSignal.timeout(timeoutMs),
            systemInstruction: opts.systemInstruction,
            ...(modelName === 'gemini-4-hydrogen'
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
            responseMimeType: 'application/json',
            responseSchema: opts.responseSchema,
          },
        });
        modelCooldownUntil.delete(modelName);
        break outer;
      } catch (err) {
        lastErr = err;
        const rawMsg = err instanceof Error ? err.message : String(err);
        const dailyQuota = isDailyQuotaError(rawMsg);
        const transient = isTransientGeminiError(rawMsg);

        if (dailyQuota) {
          sawDailyQuota = true;
          sawTransientError = true;
          modelCooldownUntil.set(modelName, Date.now() + DAILY_QUOTA_COOLDOWN_MS);
          // Exhausted daily quota won't recover on immediate retry — move straight to next model
          if (hasAnotherModel) {
            break;
          }
          throw new Error(
            'Gemini Free Tier daily request quota reached. Upgrade or select a billing-enabled API key in Settings > Secrets to increase quota.',
          );
        }

        allDailyQuota = false;

        if (transient) {
          sawTransientError = true;

          // If another healthy (non-cooling) model is available and this isn't lite's quick retry, fail over fast
          const nextModel = hasAnotherModel ? modelOrder[i + 1] : null;
          const nextModelHealthy = nextModel !== null && (modelCooldownUntil.get(nextModel) ?? 0) <= Date.now();

          if (modelName === 'gemini-4-hydrogen' && nextModelHealthy) {
            modelCooldownUntil.set(modelName, Date.now() + TRANSIENT_COOLDOWN_MS);
            break;
          }

          if (attempt < maxAttempts - 1) {
            const baseDelay = Math.min(4_500, 750 * Math.pow(1.65, attempt));
            const jitter = Math.floor(Math.random() * 350);
            await sleep(Math.round(baseDelay + jitter));
            continue;
          }

          modelCooldownUntil.set(modelName, Date.now() + TRANSIENT_COOLDOWN_MS);
          if (hasAnotherModel) {
            break;
          }

          throw new Error(opts.transientErrorMessage);
        }

        try {
          const parsedErr = JSON.parse(rawMsg) as { error?: { message?: string } };
          if (parsedErr.error?.message) {
            throw new Error(parsedErr.error.message);
          }
        } catch (inner) {
          if (inner instanceof Error && inner.message !== rawMsg && !rawMsg.startsWith('{')) {
            throw inner;
          }
        }
        throw new Error(rawMsg || opts.parseErrorMessage);
      }
    }
  }

  if (!response) {
    if (sawDailyQuota && allDailyQuota) {
      throw new Error(
        'Gemini Free Tier daily request quota reached. Select a billing-enabled API key in Settings > Secrets to increase quota.',
      );
    }
    if (sawTransientError) {
      throw new Error(opts.transientErrorMessage);
    }
    throw lastErr instanceof Error ? lastErr : new Error(opts.parseErrorMessage);
  }

  let rawText = (response.text ?? '').trim();
  if (!rawText) {
    throw new Error(opts.emptyErrorMessage);
  }
  if (rawText.startsWith('```')) {
    rawText = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }

  try {
    return JSON.parse(rawText) as T;
  } catch {
    throw new Error(opts.parseErrorMessage);
  }
}

function estimateRoundTripCharges(
  entryPrice: number,
  exitPrice: number,
  qty: number,
  isMcx: boolean,
): number {
  const buyTurn = entryPrice * qty;
  const sellTurn = exitPrice * qty;
  const totalTurn = buyTurn + sellTurn;
  const brokerage = 40; // ₹20 buy + ₹20 sell
  const exchangeTx = totalTurn * (isMcx ? 0.0005 : 0.0003503);
  const sttOrCtt = sellTurn * (isMcx ? 0.0005 : 0.001);
  const sebi = totalTurn * 0.000001;
  const stamp = buyTurn * 0.00003;
  const gst = (brokerage + exchangeTx + sebi) * 0.18;
  return Number((brokerage + exchangeTx + sttOrCtt + sebi + stamp + gst).toFixed(2));
}

// --- Token-Optimization Compact Serializers (cuts prompt token footprint ~55-65%) ---
function fmtLakhs(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1e5) return `${n >= 0 ? '' : '-'}${(abs / 1e5).toFixed(1)}L`;
  if (abs >= 1e3) return `${n >= 0 ? '' : '-'}${(abs / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

function compactCandidatesForPrompt(
  candidates: AiCandidateContract[],
  spot: number,
  maxCount = 6,
): string[] {
  const valid = candidates.filter((c) => c.ltp > 0 && Number.isFinite(c.strike));
  const sorted = [...valid].sort(
    (a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot),
  );
  // Balance CE & PE near ATM when both exist
  const ces = sorted.filter((c) => c.optt === 'CE');
  const pes = sorted.filter((c) => c.optt === 'PE');
  const picked: AiCandidateContract[] = [];
  if (ces.length > 0 && pes.length > 0) {
    const half = Math.max(2, Math.floor(maxCount / 2));
    picked.push(...ces.slice(0, half), ...pes.slice(0, half));
  } else {
    picked.push(...sorted.slice(0, maxCount));
  }
  return picked.slice(0, maxCount).map((c) => {
    const parts = [
      `${c.strike}${c.optt}`,
      `lp=${c.ltp.toFixed(1)}`,
      `oi=${fmtLakhs(c.oi)}`,
      `chg=${c.oiChg >= 0 ? '+' : ''}${fmtLakhs(c.oiChg)}`,
    ];
    if (typeof c.delta === 'number') parts.push(`d=${c.delta.toFixed(2)}`);
    if (typeof c.iv === 'number') parts.push(`iv=${c.iv.toFixed(0)}`);
    if (typeof c.theta === 'number') parts.push(`th=${c.theta.toFixed(1)}`);
    return parts.join(',');
  });
}

function compactTrendForPrompt(trend?: AiMarketTrendContext): Record<string, unknown> | undefined {
  if (!trend) return undefined;
  const out: Record<string, unknown> = {
    dir: trend.intradayTrend,
    dayPct: trend.spotDayPct,
  };
  if (trend.spotChange3hPct !== null) out.chg3hPct = trend.spotChange3hPct;
  if (trend.ema9VsEma21Pct !== null) out.ema9v21Pct = trend.ema9VsEma21Pct;
  if (trend.rsi14 !== null) out.rsi14 = trend.rsi14;
  if (trend.resistanceWall !== null) out.ceWall = trend.resistanceWall;
  if (trend.supportWall !== null) out.peWall = trend.supportWall;
  if (trend.maxPain !== null) out.mp = trend.maxPain;
  if (trend.verifiedResistance) {
    out.vR1 = `${trend.verifiedResistance.price}(${trend.verifiedResistance.distancePct}%,${trend.verifiedResistance.tier})`;
  }
  if (trend.verifiedSupport) {
    out.vS1 = `${trend.verifiedSupport.price}(${trend.verifiedSupport.distancePct}%,${trend.verifiedSupport.tier})`;
  }
  return out;
}

function compactSrForPrompt(sr: SupportResistanceResponse | null): Record<string, unknown> | undefined {
  if (!sr) return undefined;
  return {
    note: sr.proximityNote.slice(0, 140),
    tfs: sr.timeframeSummaries.map((t) => `${t.timeframe}:${t.trend}`).join(','),
    R: sr.resistances
      .slice(0, 2)
      .map((r) => `${r.label}=${r.price}(+${r.distancePct}%,${r.tier},${r.touches}t)`),
    S: sr.supports
      .slice(0, 2)
      .map((s) => `${s.label}=${s.price}(${s.distancePct}%,${s.tier},${s.touches}t)`),
  };
}

function compactAnomaliesForPrompt(anomalies: OiAnomalyEvent[]): string[] {
  return anomalies
    .slice(0, 3)
    .map(
      (a) =>
        `${a.strike}${a.optt} ${a.category} (${a.implication}, ${a.oiDeltaPct >= 0 ? '+' : ''}${a.oiDeltaPct}%, ${a.velocityMultiple}x)`,
    );
}

/**
 * Deterministically infers the directionally-aligned option-buying leg (CE vs PE)
 * from the signal category, signal implication, and overall market bias.
 *
 * - Bearish / Call Writing / Put Short Covering / Put Long Buildup -> BUY PE (NEVER BUY CE)
 * - Bullish / Put Writing / Call Short Covering / Call Long Buildup -> BUY CE (NEVER BUY PE)
 */
function inferDirectionalBuyOptt(req: AiOrderPromptRequest): 'CE' | 'PE' | null {
  const cat = `${req.signalCategory || ''} ${req.signalSummary || ''}`.toLowerCase();

  if (
    req.signalImplication === 'Bearish' ||
    cat.includes('call writing') ||
    cat.includes('put short covering') ||
    cat.includes('put long buildup') ||
    cat.includes('call long unwinding') ||
    cat.includes('bearish')
  ) {
    return 'PE';
  }

  if (
    req.signalImplication === 'Bullish' ||
    cat.includes('put writing') ||
    cat.includes('call short covering') ||
    cat.includes('call long buildup') ||
    cat.includes('put long unwinding') ||
    cat.includes('bullish')
  ) {
    return 'CE';
  }

  if (req.marketBias === 'Bearish') return 'PE';
  if (req.marketBias === 'Bullish') return 'CE';
  return null;
}

function pickOptimalCandidate(
  candidates: AiCandidateContract[],
  desiredOptt: 'CE' | 'PE' | null,
  spot: number,
  preferItm = false,
): AiCandidateContract | null {
  const valid = candidates.filter((c) => c.ltp > 0 && Number.isFinite(c.strike));
  if (valid.length === 0) return null;

  const pool = desiredOptt ? valid.filter((c) => c.optt === desiredOptt) : valid;
  const list = pool.length > 0 ? pool : valid;

  // Normal DTE: prefer liquid ATM / slight-ITM (~0.52 delta)
  // Low DTE (<= 1.5d): prefer 1-step ITM (~0.63 delta) for intrinsic cushion against theta crush & gamma whipsaws
  const targetDelta = preferItm ? 0.63 : 0.52;
  let best = list[0];
  let bestScore = -Infinity;
  for (const c of list) {
    const absDelta = typeof c.delta === 'number' ? Math.abs(c.delta) : null;
    const distPct = spot > 0 ? Math.abs(c.strike - spot) / spot : 0;
    const isItm =
      (c.optt === 'CE' && c.strike <= spot) || (c.optt === 'PE' && c.strike >= spot);
    const deltaScore =
      absDelta !== null ? 1 - Math.abs(absDelta - targetDelta) * 1.9 : 1 - distPct * 18;
    const liqScore = Math.min(0.45, Math.log10(Math.max(10, c.oi + 1)) * 0.08);
    const itmBonus = isItm && distPct <= 0.025 ? (preferItm ? 0.35 : 0.12) : preferItm ? -0.3 : 0;
    const score = deltaScore + liqScore + itmBonus;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

interface RawGeminiTradePlan {
  action?: 'BUY' | 'SELL' | 'WAIT';
  selectedStrike?: number;
  selectedOptt?: 'CE' | 'PE';
  strikeSelectionNote?: string;
  slPct?: number;
  targetPct?: number;
  confidencePct?: number;
  rationale?: string[];
  riskWarning?: string;
}

export async function generateAiPaperOrderPrompt(
  req: AiOrderPromptRequest,
): Promise<AiOrderPromptResponse> {
  const lots = Math.max(1, Math.min(50, Math.round(Number(req.lots) || 1)));
  const manualOverride = Boolean(req.manualOverride);
  const spotBucket = Math.round((Number(req.spot) || 0) / Math.max(1, (Number(req.spot) || 1000) * 0.0008));
  const cacheKey = [
    req.symbol,
    req.signalCategory,
    req.signalImplication,
    req.strike,
    req.optt,
    lots,
    manualOverride ? 'M' : 'A',
    spotBucket,
  ].join('|');

  const now = Date.now();
  const cached = recentPlanCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.plan;
  }

  const existing = inFlightRequests.get(cacheKey);
  if (existing) {
    return existing;
  }

  const work = computeAiPaperOrderPrompt(req, lots, manualOverride)
    .then((plan) => {
      if (recentPlanCache.size > 40) {
        const cutoff = Date.now();
        for (const [k, v] of recentPlanCache.entries()) {
          if (v.expiresAt <= cutoff) recentPlanCache.delete(k);
        }
      }
      recentPlanCache.set(cacheKey, { expiresAt: Date.now() + 45_000, plan });
      return plan;
    })
    .finally(() => {
      inFlightRequests.delete(cacheKey);
    });

  inFlightRequests.set(cacheKey, work);
  return work;
}

async function computeAiPaperOrderPrompt(
  req: AiOrderPromptRequest,
  lots: number,
  manualOverride: boolean,
): Promise<AiOrderPromptResponse> {
  const cfg = INDEX_CONFIGS[req.symbol];
  const isMcx = cfg.segment === 'MCX';
  const lotSize = Math.max(1, Math.round(Number(req.lotSize) || cfg.lotSize));
  const qty = lots * lotSize;

  const desiredOptt = inferDirectionalBuyOptt(req);
  const rawCandidates = Array.isArray(req.candidates)
    ? req.candidates.filter(
        (c) =>
          c &&
          typeof c.strike === 'number' &&
          Number.isFinite(c.strike) &&
          (c.optt === 'CE' || c.optt === 'PE') &&
          typeof c.ltp === 'number' &&
          c.ltp > 0,
      )
    : [];

  // In Auto (AI Pick) mode, filter candidates to the directionally-aligned leg so AI can NEVER pick BUY CE on Bearish or BUY PE on Bullish
  const alignedCandidates =
    !manualOverride && desiredOptt
      ? rawCandidates.filter((c) => c.optt === desiredOptt)
      : rawCandidates;
  const candidatePoolForAi = alignedCandidates.length > 0 ? alignedCandidates : rawCandidates;

  const maxSlPct = isMcx ? 18 : 20;
  const maxTgtPct = isMcx ? 42 : 50;

  const systemInstruction = `Indian ${isMcx ? 'MCX' : 'NSE/BSE'} options risk analyst (paper desk). Return terse JSON only.
Rules:
1. ${desiredOptt === 'PE' ? 'BEARISH signal: pick PE (BUY PE) or WAIT; never BUY CE.' : desiredOptt === 'CE' ? 'BULLISH signal: pick CE (BUY CE) or WAIT; never BUY PE.' : 'Neutral signal: align with bias or WAIT.'}
2. ${manualOverride ? `Manual override: keep strike=${req.strike} optt=${req.optt}; set WAIT if counter-signal.` : 'Pick 1 liquid ATM/1-step-ITM strike (0.45-0.65 delta) from cands.'}
3. Default WAIT if signal conflicts with bias/3h trend/EMA9v21, or spot <0.5% from strong OI wall, or theta/IV bleed risk is high.
4. Keep slPct 10-${maxSlPct}, targetPct 20-${maxTgtPct} (R:R>=1.6). Keep strikeSelectionNote <=16 words, rationale = 2 short bullets (<=14 words each), riskWarning <=16 words.`;

  const compactPayload: Record<string, unknown> = {
    sym: req.symbol,
    mode: manualOverride ? 'MANUAL' : 'AI',
    trig: `${req.strike}${req.optt} lp=${req.ltp} iv=${req.iv ?? '-'} d=${req.delta ?? '-'} th=${req.theta ?? '-'}`,
    spot: req.spot,
    pcr: req.pcr,
    bias: req.marketBias,
    dte: Number(req.dteDays.toFixed(1)),
    sig: `${req.signalCategory}|${req.signalImplication}|${req.signalSummary.slice(0, 90)}`,
  };
  const ct = compactTrendForPrompt(req.trendContext);
  if (ct) compactPayload.tr = ct;
  if (!manualOverride) {
    compactPayload.cands = compactCandidatesForPrompt(candidatePoolForAi, req.spot, 6);
  }
  const userPrompt = JSON.stringify(compactPayload);

  const parsed = await callGeminiStructuredJson<RawGeminiTradePlan>({
    contents: `Analyze and return JSON:\n${userPrompt}`,
    systemInstruction,
    preferLiteFirst: true,
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        action: {
          type: Type.STRING,
          enum: ['BUY', 'SELL', 'WAIT'],
          description: 'Recommended action: BUY, SELL, or WAIT',
        },
        selectedStrike: {
          type: Type.NUMBER,
          description:
            'Exact numeric strike chosen from candidateContracts (or the manual strike in override mode)',
        },
        selectedOptt: {
          type: Type.STRING,
          enum: ['CE', 'PE'],
          description: 'Option type chosen: CE or PE',
        },
        strikeSelectionNote: {
          type: Type.STRING,
          description:
            'Short 1-sentence reason why this strike and CE/PE aligns (or conflicts) with the signal',
        },
        slPct: {
          type: Type.NUMBER,
          description: 'Stop-loss percentage on option premium (10 to 35)',
        },
        targetPct: {
          type: Type.NUMBER,
          description: 'Target profit percentage on option premium (15 to 65)',
        },
        confidencePct: {
          type: Type.NUMBER,
          description: 'Analytical alignment confidence score 0 to 100',
        },
        rationale: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: '2 to 3 concise rationale points grounded in the OI signal and Greeks',
        },
        riskWarning: {
          type: Type.STRING,
          description: 'One brief key risk caveat for this option trade',
        },
      },
      required: [
        'action',
        'selectedStrike',
        'selectedOptt',
        'strikeSelectionNote',
        'slPct',
        'targetPct',
        'confidencePct',
        'rationale',
        'riskWarning',
      ],
    },
    transientErrorMessage:
      'AI analysis service is temporarily experiencing high demand. Please click Analyze again in a few seconds.',
    emptyErrorMessage: 'AI model returned an empty response. Please retry.',
    parseErrorMessage: 'Failed to parse structured AI trade analysis.',
  });

  // --- Resolve final contract (AI dynamic pick vs Manual Override) + strict directional guard ---
  let finalExch = req.exch;
  let finalToken = req.token;
  let finalTsym = req.tsym;
  let finalStrike = req.strike;
  let finalOptt: 'CE' | 'PE' = req.optt;
  let entryPrice = Math.max(0.5, Number(req.ltp));
  let strikeSelectionNote =
    typeof parsed.strikeSelectionNote === 'string' && parsed.strikeSelectionNote.trim()
      ? parsed.strikeSelectionNote.trim()
      : '';

  let finalIv = req.iv;
  let finalTheta = req.theta;

  if (!manualOverride && candidatePoolForAi.length > 0) {
    const aiStrike = Number(parsed.selectedStrike);
    const enforcedOptt: 'CE' | 'PE' | null =
      desiredOptt ?? (parsed.selectedOptt === 'PE' ? 'PE' : parsed.selectedOptt === 'CE' ? 'CE' : null);

    // 1. Exact match in aligned pool
    let chosen = candidatePoolForAi.find(
      (c) =>
        c.strike === aiStrike &&
        (enforcedOptt ? c.optt === enforcedOptt : true),
    );
    // 2. Nearest strike in aligned pool if AI returned a non-chain strike
    if (!chosen && Number.isFinite(aiStrike)) {
      const sameOptt = enforcedOptt
        ? candidatePoolForAi.filter((c) => c.optt === enforcedOptt)
        : candidatePoolForAi;
      if (sameOptt.length > 0) {
        chosen = sameOptt.reduce((best, cur) =>
          Math.abs(cur.strike - aiStrike) < Math.abs(best.strike - aiStrike) ? cur : best,
        );
      }
    }
    // 3. Deterministic optimal ATM/ITM fallback
    if (!chosen) {
      chosen = pickOptimalCandidate(candidatePoolForAi, enforcedOptt, req.spot) ?? undefined;
    }

    if (chosen) {
      finalExch = chosen.exch;
      finalToken = chosen.token;
      finalTsym = chosen.tsym;
      finalStrike = chosen.strike;
      finalOptt = chosen.optt;
      entryPrice = Math.max(0.5, Number(chosen.ltp));
      finalIv = chosen.iv ?? finalIv;
      finalTheta = chosen.theta ?? finalTheta;
    }
  }

  let normalizedAction: 'BUY' | 'SELL' | 'WAIT' =
    parsed.action === 'SELL' ? 'SELL' : parsed.action === 'WAIT' ? 'WAIT' : 'BUY';

  // --- Deterministic Capital-Preservation & Multi-Factor Confluence Guardrails ---
  const guardrailWarnings: string[] = [];
  let hardConflict = false;

  // 1. Hard directional guard: NEVER allow BUY CE on Bearish or BUY PE on Bullish
  const isCounterTrendBuy =
    desiredOptt !== null && finalOptt !== desiredOptt && normalizedAction === 'BUY';

  if (isCounterTrendBuy) {
    hardConflict = true;
    const mismatchMsg =
      desiredOptt === 'PE'
        ? `Counter-trend alert: ${req.signalCategory} is Bearish (favors PE buying, not buying ${finalStrike} CE).`
        : `Counter-trend alert: ${req.signalCategory} is Bullish (favors CE buying, not buying ${finalStrike} PE).`;
    guardrailWarnings.push(mismatchMsg);
    strikeSelectionNote = strikeSelectionNote ? `${mismatchMsg} ${strikeSelectionNote}` : mismatchMsg;
  }

  const buyDirection: 'Bullish' | 'Bearish' =
    normalizedAction === 'SELL'
      ? finalOptt === 'CE'
        ? 'Bearish'
        : 'Bullish'
      : finalOptt === 'CE'
        ? 'Bullish'
        : 'Bearish';

  // 2. Signal vs overall option-chain marketBias conflict
  if (
    (buyDirection === 'Bullish' && req.marketBias === 'Bearish') ||
    (buyDirection === 'Bearish' && req.marketBias === 'Bullish')
  ) {
    hardConflict = true;
    guardrailWarnings.push(
      `Signal conflicts with overall option-chain bias (${req.marketBias}, PCR ${req.pcr.toFixed(2)}).`,
    );
  }

  // 3. Signal vs actual 3-hour candle trend / spot momentum conflict
  const trend = req.trendContext;
  if (trend) {
    const move3hTxt =
      trend.spotChange3hPct !== null
        ? `${trend.spotChange3hPct >= 0 ? '+' : ''}${trend.spotChange3hPct.toFixed(2)}% in 3h`
        : `Day ${trend.spotDayPct >= 0 ? '+' : ''}${trend.spotDayPct.toFixed(2)}%`;

    if (buyDirection === 'Bearish' && trend.intradayTrend === 'Uptrend') {
      hardConflict = true;
      guardrailWarnings.push(
        `Counter-trend risk: ${req.symbol} is in an intraday Uptrend (${move3hTxt}); avoid fighting momentum with PE.`,
      );
    } else if (buyDirection === 'Bullish' && trend.intradayTrend === 'Downtrend') {
      hardConflict = true;
      guardrailWarnings.push(
        `Counter-trend risk: ${req.symbol} is in an intraday Downtrend (${move3hTxt}); avoid catching falling knives with CE.`,
      );
    }

    // 4. Overextended RSI check
    if (trend.rsi14 !== null) {
      if (buyDirection === 'Bullish' && trend.rsi14 >= 72) {
        guardrailWarnings.push(`15m RSI is overbought (${trend.rsi14}); wait for a pullback before buying CE.`);
      } else if (buyDirection === 'Bearish' && trend.rsi14 <= 28) {
        guardrailWarnings.push(`15m RSI is oversold (${trend.rsi14}); sharp bounce risk on PE entry.`);
      }
    }

    // 5. Immediate OI Resistance / Support Wall Trap + Verified MTF Chart S&R Guard
    if (
      buyDirection === 'Bullish' &&
      trend.resistanceWall &&
      trend.resistanceWall > req.spot &&
      (trend.resistanceWall - req.spot) / req.spot < 0.005
    ) {
      guardrailWarnings.push(
        `Major Call OI resistance wall at ${trend.resistanceWall} sits <0.5% above spot.`,
      );
    }
    if (
      buyDirection === 'Bearish' &&
      trend.supportWall &&
      trend.supportWall < req.spot &&
      (req.spot - trend.supportWall) / req.spot < 0.005
    ) {
      guardrailWarnings.push(
        `Major Put OI support wall at ${trend.supportWall} sits <0.5% below spot.`,
      );
    }

    if (
      buyDirection === 'Bullish' &&
      trend.verifiedResistance &&
      trend.verifiedResistance.distancePct <= 0.45 &&
      trend.verifiedResistance.tier === 'Strong'
    ) {
      hardConflict = true;
      guardrailWarnings.push(
        `Strong verified ${trend.verifiedResistance.timeframes.join('+')} chart resistance at ${trend.verifiedResistance.price.toLocaleString('en-IN')} (${trend.verifiedResistance.touches} touches) sits +${trend.verifiedResistance.distancePct.toFixed(2)}% above spot.`,
      );
    }
    if (
      buyDirection === 'Bearish' &&
      trend.verifiedSupport &&
      Math.abs(trend.verifiedSupport.distancePct) <= 0.45 &&
      trend.verifiedSupport.tier === 'Strong'
    ) {
      hardConflict = true;
      guardrailWarnings.push(
        `Strong verified ${trend.verifiedSupport.timeframes.join('+')} chart support at ${trend.verifiedSupport.price.toLocaleString('en-IN')} (${trend.verifiedSupport.touches} touches) sits ${trend.verifiedSupport.distancePct.toFixed(2)}% below spot.`,
      );
    }
  }

  // 6. Theta Bleed & MCX IV Crush Guard
  const dailyThetaPct =
    finalTheta !== undefined && Number.isFinite(finalTheta) && entryPrice > 0
      ? Number(((Math.abs(finalTheta) / entryPrice) * 100).toFixed(1))
      : 0;
  if (dailyThetaPct >= 7 || (isMcx && req.dteDays <= 2)) {
    guardrailWarnings.push(
      `High theta decay (~${dailyThetaPct > 0 ? `${dailyThetaPct}%` : 'elevated'}/day) — exit if trade stalls beyond 45–60m.`,
    );
  }
  if (isMcx && finalIv !== undefined && finalIv >= 45) {
    guardrailWarnings.push(
      `Elevated MCX IV (${finalIv.toFixed(1)}%) increases whipsaw & IV-crush risk — strict tight SL enforced.`,
    );
  }

  let confidencePct = Math.max(15, Math.min(92, Math.round(Number(parsed.confidencePct) || 64)));
  if (hardConflict || confidencePct < 60) {
    normalizedAction = 'WAIT';
    if (hardConflict) {
      confidencePct = Math.min(confidencePct, 46);
    }
  }

  if (!strikeSelectionNote) {
    strikeSelectionNote = manualOverride
      ? `Manual strike selected: ${finalStrike} ${finalOptt} evaluated against ${req.signalCategory} (${req.signalImplication}).`
      : `AI picked ${finalStrike} ${finalOptt} to align with ${req.signalImplication} ${req.signalCategory} flow near spot ${req.spot.toLocaleString('en-IN')}.`;
  }

  const side: 'BUY' | 'SELL' = normalizedAction === 'SELL' ? 'SELL' : 'BUY';

  // Enforce strict tight SL caps (MCX max 18%, Index max 20%) so a single trade can NEVER bleed 30%
  const rawSl = Math.round(Number(parsed.slPct) || (isMcx ? 14 : 15));
  const slPct = Math.max(8, Math.min(maxSlPct, rawSl));
  const rawTgt = Math.round(Number(parsed.targetPct) || Math.round(slPct * 1.8));
  const targetPct = Math.max(Math.round(slPct * 1.5), Math.min(maxTgtPct, rawTgt));

  const maxHoldMinutes = dailyThetaPct >= 7 || req.dteDays <= 2 ? 45 : isMcx ? 60 : 90;

  const slPrice =
    side === 'BUY'
      ? Math.max(0.05, Number((entryPrice * (1 - slPct / 100)).toFixed(2)))
      : Number((entryPrice * (1 + slPct / 100)).toFixed(2));
  const targetPrice =
    side === 'BUY'
      ? Number((entryPrice * (1 + targetPct / 100)).toFixed(2))
      : Math.max(0.05, Number((entryPrice * (1 - targetPct / 100)).toFixed(2)));

  const capital = entryPrice * qty;
  const estGrossProfitRs = Number(
    (side === 'BUY' ? (targetPrice - entryPrice) * qty : (entryPrice - targetPrice) * qty).toFixed(2),
  );
  const estChargesRs = estimateRoundTripCharges(
    side === 'BUY' ? entryPrice : targetPrice,
    side === 'BUY' ? targetPrice : entryPrice,
    qty,
    isMcx,
  );
  const estNetProfitRs = Number((estGrossProfitRs - estChargesRs).toFixed(2));
  const estNetProfitPct = capital > 0 ? Number(((estNetProfitRs / capital) * 100).toFixed(1)) : 0;

  const estGrossLossRs = Math.abs(
    side === 'BUY' ? (slPrice - entryPrice) * qty : (entryPrice - slPrice) * qty,
  );
  const estSlChargesRs = estimateRoundTripCharges(
    side === 'BUY' ? entryPrice : slPrice,
    side === 'BUY' ? slPrice : entryPrice,
    qty,
    isMcx,
  );
  const estMaxLossRs = Number((estGrossLossRs + estSlChargesRs).toFixed(2));
  const riskRewardRatio =
    estMaxLossRs > 0 ? Number((Math.max(0, estNetProfitRs) / estMaxLossRs).toFixed(2)) : 0;

  const lotWord = lots === 1 ? '1 lot' : `${lots} lots`;
  const formattedNetProfit = `₹${Math.round(estNetProfitRs).toLocaleString('en-IN')}`;
  const promptQuestion =
    normalizedAction === 'WAIT'
      ? `NO-TRADE / WAIT on ${finalStrike} ${finalOptt} @ ₹${entryPrice.toFixed(2)} — confluence guardrail triggered (${guardrailWarnings[0] || 'low conviction'}). If you still override, cap risk at ${slPct}% SL (₹${slPrice.toFixed(2)}) and ${maxHoldMinutes}m time-stop.`
      : `Shall I ${side.toLowerCase()} ${lotWord} ${finalStrike} ${finalOptt} now @ ₹${entryPrice.toFixed(2)} with tight ${slPct}% SL (₹${slPrice.toFixed(2)}), ${targetPct}% target (₹${targetPrice.toFixed(2)}), and ${maxHoldMinutes}m time-stop for est. net ${formattedNetProfit} (${estNetProfitPct >= 0 ? '+' : ''}${estNetProfitPct}%)?`;

  const rationale = Array.isArray(parsed.rationale)
    ? parsed.rationale.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 4)
    : [];

  return {
    action: normalizedAction,
    side,
    exch: finalExch,
    token: finalToken,
    strike: finalStrike,
    optt: finalOptt,
    tsym: finalTsym,
    selectionMode: manualOverride ? 'MANUAL_OVERRIDE' : 'AI_PICKED',
    strikeSelectionNote,
    entryPrice,
    lots,
    lotSize,
    qty,
    slPct,
    targetPct,
    slPrice,
    targetPrice,
    estGrossProfitRs,
    estChargesRs,
    estNetProfitRs,
    estNetProfitPct,
    estMaxLossRs,
    riskRewardRatio,
    confidencePct,
    promptQuestion,
    rationale,
    riskWarning:
      guardrailWarnings.length > 0
        ? guardrailWarnings[0]
        : typeof parsed.riskWarning === 'string' && parsed.riskWarning.trim()
          ? parsed.riskWarning.trim()
          : `Intraday bracket only — honor the ${slPct}% hard SL and ${maxHoldMinutes}m time-stop to avoid theta bleed.`,
    maxHoldMinutes,
    intradayTrend: trend?.intradayTrend,
    guardrailWarnings,
    generatedAt: Date.now(),
  };
}

interface RawGeminiMarketScan {
  direction?: 'BULL' | 'BEAR' | 'NEUTRAL';
  strength?: 'Strong' | 'Moderate' | 'Weak / Choppy';
  confidencePct?: number;
  headline?: string;
  suggestedAction?: 'BUY CE' | 'BUY PE' | 'WAIT';
  suggestedStrike?: number | null;
  bullFactors?: string[];
  bearFactors?: string[];
  keyTrigger?: string;
  invalidationLevel?: string;
}

export interface AiMarketScanEnrichment {
  trendContext?: AiMarketTrendContext;
  supportResistance?: SupportResistanceResponse | null;
  recentAnomalies?: OiAnomalyEvent[];
}

const inFlightScans = new Map<string, Promise<AiMarketScanResponse>>();
const recentScanCache = new Map<string, { expiresAt: number; result: AiMarketScanResponse }>();

export async function runAiMarketScan(
  req: AiMarketScanRequest,
  enrichment: AiMarketScanEnrichment = {},
): Promise<AiMarketScanResponse> {
  const spotBucket = Math.round(req.spot / Math.max(1, req.spot * 0.0008));
  const cacheKey = `${req.symbol}|${spotBucket}|${req.pcr.toFixed(2)}|${req.marketBias}`;
  const now = Date.now();
  if (!req.forceRefresh) {
    const cached = recentScanCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.result;
    }
  }

  const existing = inFlightScans.get(cacheKey);
  if (existing) {
    return existing;
  }

  const work = computeAiMarketScan(req, enrichment)
    .then((result) => {
      if (recentScanCache.size > 30) {
        const cutoff = Date.now();
        for (const [k, v] of recentScanCache.entries()) {
          if (v.expiresAt <= cutoff) recentScanCache.delete(k);
        }
      }
      recentScanCache.set(cacheKey, { expiresAt: Date.now() + 45_000, result });
      return result;
    })
    .finally(() => {
      inFlightScans.delete(cacheKey);
    });

  inFlightScans.set(cacheKey, work);
  return work;
}

async function computeAiMarketScan(
  req: AiMarketScanRequest,
  enrichment: AiMarketScanEnrichment,
): Promise<AiMarketScanResponse> {
  const cfg = INDEX_CONFIGS[req.symbol];
  const isMcx = cfg.segment === 'MCX';

  const rawCandidates = Array.isArray(req.candidates)
    ? req.candidates.filter(
        (c) =>
          c &&
          typeof c.strike === 'number' &&
          Number.isFinite(c.strike) &&
          (c.optt === 'CE' || c.optt === 'PE') &&
          typeof c.ltp === 'number' &&
          c.ltp > 0,
      )
    : [];

  const sr = enrichment.supportResistance ?? null;
  const trend = enrichment.trendContext;
  const anomalies = (enrichment.recentAnomalies ?? []).slice(0, 6);

  const spotDayPct =
    req.spotPrevClose > 0
      ? Number((((req.spot - req.spotPrevClose) / req.spotPrevClose) * 100).toFixed(2))
      : trend?.spotDayPct ?? 0;

  const systemInstruction = `Indian ${isMcx ? 'MCX' : 'NSE/BSE'} live market scanner. Return terse JSON.
Rules:
1. direction: BULL, BEAR, or NEUTRAL from spot trend, MTF S&R, PCR, OI flow.
2. suggestedAction: BUY CE only if BULL+upside room; BUY PE only if BEAR+downside room; else WAIT.
3. If spot <0.45% from Strong R1 on BULL or Strong S1 on BEAR, set WAIT and give breakout trigger.
4. Keep headline <=14 words, bullFactors/bearFactors = 2 crisp items (<=12 words each), keyTrigger & invalidationLevel <=14 words.`;

  const scanPayload: Record<string, unknown> = {
    sym: req.symbol,
    spot: req.spot,
    dayPct: spotDayPct,
    pcr: req.pcr,
    bias: req.marketBias,
    rt: `${req.realtimeDirection ?? 'NEUTRAL'}(${req.realtimeBullPct ?? 50}%)`,
  };
  const ct = compactTrendForPrompt(trend);
  if (ct) scanPayload.tr = ct;
  const csr = compactSrForPrompt(sr);
  if (csr) scanPayload.sr = csr;
  const canom = compactAnomaliesForPrompt(anomalies);
  if (canom.length > 0) scanPayload.anom = canom;
  scanPayload.cands = compactCandidatesForPrompt(rawCandidates, req.spot, 6);

  const userPrompt = JSON.stringify(scanPayload);

  const parsed = await callGeminiStructuredJson<RawGeminiMarketScan>({
    contents: `Live Bull/Bear scan JSON:\n${userPrompt}`,
    systemInstruction,
    preferLiteFirst: true,
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        direction: {
          type: Type.STRING,
          enum: ['BULL', 'BEAR', 'NEUTRAL'],
          description: 'Overall live directional side: BULL, BEAR, or NEUTRAL',
        },
        strength: {
          type: Type.STRING,
          enum: ['Strong', 'Moderate', 'Weak / Choppy'],
          description: 'Directional strength: Strong, Moderate, or Weak / Choppy',
        },
        confidencePct: {
          type: Type.NUMBER,
          description: 'Confidence score from 0 to 100',
        },
        headline: {
          type: Type.STRING,
          description: 'One short plain-English verdict sentence under 18 words',
        },
        suggestedAction: {
          type: Type.STRING,
          enum: ['BUY CE', 'BUY PE', 'WAIT'],
          description: 'Actionable option-buying stance: BUY CE, BUY PE, or WAIT',
        },
        suggestedStrike: {
          type: Type.NUMBER,
          description: 'Numeric strike from nearAtmCandidates when actionable, or 0 if WAIT',
        },
        bullFactors: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: '2 to 3 concise bullish live data points',
        },
        bearFactors: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: '2 to 3 concise bearish live data points',
        },
        keyTrigger: {
          type: Type.STRING,
          description: 'Specific price or S&R trigger to confirm entry',
        },
        invalidationLevel: {
          type: Type.STRING,
          description: 'Exact spot or chart S&R level that invalidates this bias',
        },
      },
      required: [
        'direction',
        'strength',
        'confidencePct',
        'headline',
        'suggestedAction',
        'bullFactors',
        'bearFactors',
        'keyTrigger',
        'invalidationLevel',
      ],
    },
    transientErrorMessage:
      'AI scan service is temporarily experiencing high demand. Please click Re-scan AI in a few seconds.',
    emptyErrorMessage: 'AI scan returned an empty response. Please retry.',
    parseErrorMessage: 'Failed to parse structured AI market scan output.',
  });

  const rawDir = String(parsed.direction || '').toUpperCase().trim();
  const direction: 'BULL' | 'BEAR' | 'NEUTRAL' =
    rawDir.startsWith('BULL') ? 'BULL' : rawDir.startsWith('BEAR') ? 'BEAR' : 'NEUTRAL';

  const rawStrength = String(parsed.strength || '');
  const strength: 'Strong' | 'Moderate' | 'Weak / Choppy' =
    rawStrength === 'Strong'
      ? 'Strong'
      : rawStrength === 'Moderate'
        ? 'Moderate'
        : 'Weak / Choppy';

  const rawAct = String(parsed.suggestedAction || '').toUpperCase();
  let suggestedAction: 'BUY CE' | 'BUY PE' | 'WAIT' =
    rawAct === 'BUY CE' ? 'BUY CE' : rawAct === 'BUY PE' ? 'BUY PE' : 'WAIT';

  // Enforce strict directional consistency
  if (direction === 'BULL' && suggestedAction === 'BUY PE') suggestedAction = 'WAIT';
  if (direction === 'BEAR' && suggestedAction === 'BUY CE') suggestedAction = 'WAIT';
  if (direction === 'NEUTRAL') suggestedAction = 'WAIT';

  // S&R ceiling/floor trap guardrail
  if (
    suggestedAction === 'BUY CE' &&
    sr?.nearestResistance &&
    sr.nearestResistance.tier === 'Strong' &&
    sr.nearestResistance.distancePct <= 0.4
  ) {
    suggestedAction = 'WAIT';
  }
  if (
    suggestedAction === 'BUY PE' &&
    sr?.nearestSupport &&
    sr.nearestSupport.tier === 'Strong' &&
    Math.abs(sr.nearestSupport.distancePct) <= 0.4
  ) {
    suggestedAction = 'WAIT';
  }

  let matchedContract: AiCandidateContract | null = null;
  if (suggestedAction !== 'WAIT' && rawCandidates.length > 0) {
    const desiredOptt: 'CE' | 'PE' = suggestedAction === 'BUY CE' ? 'CE' : 'PE';
    const aiStrike = Number(parsed.suggestedStrike);
    const sameOptt = rawCandidates.filter((c) => c.optt === desiredOptt);
    if (Number.isFinite(aiStrike) && aiStrike > 0 && sameOptt.length > 0) {
      matchedContract =
        sameOptt.find((c) => c.strike === aiStrike) ||
        sameOptt.reduce((best, cur) =>
          Math.abs(cur.strike - aiStrike) < Math.abs(best.strike - aiStrike) ? cur : best,
        );
    } else {
      matchedContract = pickOptimalCandidate(rawCandidates, desiredOptt, req.spot);
    }
  }

  const confidencePct = Math.max(20, Math.min(94, Math.round(Number(parsed.confidencePct) || 60)));

  return {
    symbol: req.symbol,
    direction,
    strength,
    confidencePct,
    headline:
      typeof parsed.headline === 'string' && parsed.headline.trim()
        ? parsed.headline.trim()
        : `${cfg.label} live scan reads ${direction} (${strength}).`,
    suggestedAction,
    suggestedStrike: matchedContract?.strike ?? null,
    suggestedOptt: matchedContract?.optt ?? null,
    suggestedTsym: matchedContract?.tsym ?? null,
    suggestedExch: matchedContract?.exch ?? null,
    suggestedToken: matchedContract?.token ?? null,
    suggestedLtp: matchedContract?.ltp ?? null,
    bullFactors: Array.isArray(parsed.bullFactors)
      ? parsed.bullFactors.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 3)
      : [],
    bearFactors: Array.isArray(parsed.bearFactors)
      ? parsed.bearFactors.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 3)
      : [],
    keyTrigger:
      typeof parsed.keyTrigger === 'string' && parsed.keyTrigger.trim()
        ? parsed.keyTrigger.trim()
        : sr?.proximityNote || 'Wait for clear break above R1 or below S1.',
    invalidationLevel:
      typeof parsed.invalidationLevel === 'string' && parsed.invalidationLevel.trim()
        ? parsed.invalidationLevel.trim()
        : direction === 'BULL' && sr?.nearestSupport
          ? `Close below S1 ${sr.nearestSupport.price.toLocaleString('en-IN')}`
          : direction === 'BEAR' && sr?.nearestResistance
            ? `Close above R1 ${sr.nearestResistance.price.toLocaleString('en-IN')}`
            : `Spot reversal across ${Math.round(req.spot).toLocaleString('en-IN')}`,
    scannedAt: Date.now(),
  };
}

interface RawGeminiAlgoDecision {
  marketDirection?: 'BULL' | 'BEAR' | 'NEUTRAL';
  confidencePct?: number;
  marketSummary?: string;
  decision?: AlgoDecisionType;
  selectedStrike?: number | null;
  selectedOptt?: 'CE' | 'PE' | null;
  slPct?: number;
  targetPct?: number;
  exitPositionKey?: string | null;
  entryLogic?: string;
  entryFactors?: string[];
  exitLogic?: string;
  exitFactors?: string[];
}

export interface AlgoEvaluationContext {
  chain: OptionChainResponse;
  pcr: number;
  marketBias: 'Bullish' | 'Bearish' | 'Neutral-Range';
  netPutCallOiChg: number;
  candidates: AiCandidateContract[];
  trendContext?: AiMarketTrendContext;
  supportResistance?: SupportResistanceResponse | null;
  recentAnomalies?: OiAnomalyEvent[];
}

const inFlightAlgoEvaluations = new Map<string, Promise<AlgoEvaluationResponse>>();
const recentAlgoCache = new Map<string, { expiresAt: number; result: AlgoEvaluationResponse }>();

export async function evaluateAlgoCycle(
  req: AlgoEvaluationRequest,
  ctx: AlgoEvaluationContext,
): Promise<AlgoEvaluationResponse> {
  const posSig = req.openPositions
    .filter((p) => p.symbol === req.symbol)
    .map((p) => `${p.key}:${Math.floor(p.heldMinutes / 2)}:${Math.round(p.unrealizedPnlPct / 2)}`)
    .join(',');
  const spotBucket = Math.round(ctx.chain.spot / Math.max(1, ctx.chain.spot * 0.0008));
  const cacheKey = `${req.symbol}|${spotBucket}|${ctx.pcr.toFixed(2)}|${posSig}|${req.config.allowAutoEntry ? 1 : 0}${req.config.allowAutoExit ? 1 : 0}`;
  const now = Date.now();
  const cached = recentAlgoCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.result;
  }
  const existing = inFlightAlgoEvaluations.get(cacheKey);
  if (existing) {
    return existing;
  }

  const work = computeAlgoCycle(req, ctx)
    .then((result) => {
      // Never cache actionable entries or exits so live execution prices are never stale
      if (result.decision === 'WAIT' || result.decision === 'HOLD_POSITION') {
        if (recentAlgoCache.size > 30) {
          const cutoff = Date.now();
          for (const [k, v] of recentAlgoCache.entries()) {
            if (v.expiresAt <= cutoff) recentAlgoCache.delete(k);
          }
        }
        recentAlgoCache.set(cacheKey, { expiresAt: Date.now() + 60_000, result });
      }
      return result;
    })
    .finally(() => {
      inFlightAlgoEvaluations.delete(cacheKey);
    });

  inFlightAlgoEvaluations.set(cacheKey, work);
  return work;
}

async function computeAlgoCycle(
  req: AlgoEvaluationRequest,
  ctx: AlgoEvaluationContext,
): Promise<AlgoEvaluationResponse> {
  const cfg = INDEX_CONFIGS[req.symbol];
  const isMcx = cfg.segment === 'MCX';
  const spot = ctx.chain.spot;
  const spotDayPct =
    ctx.chain.spotPrevClose > 0
      ? Number((((spot - ctx.chain.spotPrevClose) / ctx.chain.spotPrevClose) * 100).toFixed(2))
      : ctx.trendContext?.spotDayPct ?? 0;

  const sr = ctx.supportResistance ?? null;
  const trend = ctx.trendContext;
  const anomalies = (ctx.recentAnomalies ?? []).slice(0, 6);
  const symbolOpenPositions = req.openPositions.filter((p) => p.symbol === req.symbol);

  const dteDays = Number.isFinite(ctx.chain.dteDays) ? ctx.chain.dteDays : 3;
  const isLowDte = dteDays <= 1.5;
  const isNearExpiry = dteDays > 1.5 && dteDays <= 3;
  const dteRegime: 'EXPIRY_GAMMA' | 'NEAR_EXPIRY' | 'STANDARD' = isLowDte
    ? 'EXPIRY_GAMMA'
    : isNearExpiry
      ? 'NEAR_EXPIRY'
      : 'STANDARD';
  const effectiveMaxHoldMinutes = isLowDte
    ? Math.min(req.config.maxHoldMinutes, 30)
    : req.config.maxHoldMinutes;
  const effectiveSlCap = isLowDte
    ? Math.min(req.config.maxSlPct, 10)
    : req.config.maxSlPct;
  const maxPainStrike =
    computeMaxPain(ctx.chain.rows).maxPainStrike ?? trend?.maxPain ?? null;

  // Build deterministic live condition checks shown transparently in the audit log
  const tfList = sr?.timeframeSummaries ?? [];
  const bullTfs = tfList.filter((t) => t.trend === 'Uptrend').length;
  const bearTfs = tfList.filter((t) => t.trend === 'Downtrend').length;
  const emaSpreadPct = trend?.ema9VsEma21Pct ?? null;
  const emaBiasTxt =
    emaSpreadPct !== null
      ? emaSpreadPct > 0.03
        ? `EMA9>EMA21 (+${emaSpreadPct.toFixed(2)}%)`
        : emaSpreadPct < -0.03
          ? `EMA9<EMA21 (${emaSpreadPct.toFixed(2)}%)`
          : 'EMA Flat'
      : null;

  const conditionsChecked: AlgoConditionCheck[] = [
    {
      name: 'Spot & 3h Trend',
      value: `${trend?.intradayTrend ?? 'Sideways'} (${spotDayPct >= 0 ? '+' : ''}${spotDayPct.toFixed(2)}%)`,
      status:
        trend?.intradayTrend === 'Uptrend' || trend?.intradayTrend === 'Downtrend'
          ? 'PASS'
          : 'WARN',
      detail:
        trend?.spotChange3hPct !== null && trend?.spotChange3hPct !== undefined
          ? `3h ${trend.spotChange3hPct >= 0 ? '+' : ''}${trend.spotChange3hPct.toFixed(2)}%${emaBiasTxt ? ` · ${emaBiasTxt}` : ''} · RSI ${trend.rsi14 ?? '--'}`
          : `Live spot ₹${spot.toLocaleString('en-IN')}`,
    },
    {
      name: 'MTF S&R Room',
      value:
        sr?.nearestSupport && sr?.nearestResistance
          ? `S1 ${sr.nearestSupport.price.toLocaleString('en-IN')} / R1 ${sr.nearestResistance.price.toLocaleString('en-IN')}`
          : 'Computing',
      status:
        (sr?.nearestResistance?.tier === 'Strong' && sr.nearestResistance.distancePct <= 0.4) ||
        (sr?.nearestSupport?.tier === 'Strong' && Math.abs(sr.nearestSupport.distancePct) <= 0.4)
          ? 'WARN'
          : 'PASS',
      detail:
        sr?.proximityNote ||
        (tfList.length > 0 ? `MTF ${bullTfs} Up / ${bearTfs} Down across ${tfList.length} TFs` : 'No MTF trap detected'),
    },
    {
      name: 'PCR, OI & Max Pain',
      value: `PCR ${ctx.pcr.toFixed(2)} · ${ctx.marketBias}${maxPainStrike !== null && maxPainStrike > 0 ? ` · MP ${maxPainStrike}` : ''}`,
      status: ctx.marketBias === 'Neutral-Range' ? 'WARN' : 'PASS',
      detail: `Net PE-CE OI Chg: ${ctx.netPutCallOiChg >= 0 ? '+' : ''}${Math.round(ctx.netPutCallOiChg).toLocaleString('en-IN')} · ${dteDays.toFixed(1)} DTE (${dteRegime})`,
    },
    {
      name: 'Position & Risk Gate',
      value: `${req.totalOpenPositions}/${req.config.maxOpenPositions} Open · SL≤${effectiveSlCap}%`,
      status:
        symbolOpenPositions.some((p) => p.heldMinutes >= effectiveMaxHoldMinutes)
          ? 'FAIL'
          : req.totalOpenPositions >= req.config.maxOpenPositions && symbolOpenPositions.length === 0
            ? 'WARN'
            : 'PASS',
      detail: `Avail Margin ₹${Math.round(req.availableMargin).toLocaleString('en-IN')} · Min Conf ${req.config.minConfidencePct}% · Hold≤${effectiveMaxHoldMinutes}m`,
    },
  ];

  // Shared multi-factor directional scorer (price trend + 3h move + EMA9/21 + intraday OI flow + PCR)
  // Prevents static low MCX PCR or risk-exit shortcuts (Time-Stop / SL / Target) from mislabeling direction.
  const computeMultiFactorDirection = (
    riskExitLabel?: 'Stop-Loss Hit' | 'Target Hit' | 'Algo Time-Stop',
  ): { direction: 'BULL' | 'BEAR' | 'NEUTRAL'; confidencePct: number; note: string } => {
    let score = 0;
    const bullParts: string[] = [];
    const bearParts: string[] = [];

    if (trend?.intradayTrend === 'Uptrend') {
      score += 26;
      bullParts.push(`Uptrend (${spotDayPct >= 0 ? '+' : ''}${spotDayPct.toFixed(2)}%)`);
    } else if (trend?.intradayTrend === 'Downtrend') {
      score -= 26;
      bearParts.push(`Downtrend (${spotDayPct >= 0 ? '+' : ''}${spotDayPct.toFixed(2)}%)`);
    } else if (spotDayPct > 0.25) {
      score += 10;
      bullParts.push(`Spot +${spotDayPct.toFixed(2)}%`);
    } else if (spotDayPct < -0.25) {
      score -= 10;
      bearParts.push(`Spot ${spotDayPct.toFixed(2)}%`);
    }

    if (trend?.spotChange3hPct !== null && trend?.spotChange3hPct !== undefined) {
      if (trend.spotChange3hPct >= 0.25) {
        score += 10;
        bullParts.push(`3h +${trend.spotChange3hPct.toFixed(2)}%`);
      } else if (trend.spotChange3hPct <= -0.25) {
        score -= 10;
        bearParts.push(`3h ${trend.spotChange3hPct.toFixed(2)}%`);
      }
    }

    if (emaSpreadPct !== null) {
      if (emaSpreadPct > 0.05) {
        score += 14;
        bullParts.push('EMA9>EMA21');
      } else if (emaSpreadPct < -0.05) {
        score -= 14;
        bearParts.push('EMA9<EMA21');
      }
    }

    if (ctx.netPutCallOiChg > 0) {
      score += 18;
      bullParts.push(`intraday Put writing (${fmtLakhs(ctx.netPutCallOiChg)})`);
    } else if (ctx.netPutCallOiChg < 0) {
      score -= 18;
      bearParts.push(`intraday Call writing (${fmtLakhs(ctx.netPutCallOiChg)})`);
    }

    // MCX contracts structurally carry heavier legacy call OI, so weight static PCR slightly lighter on MCX
    const pcrWeight = isMcx ? 12 : 18;
    if (ctx.pcr >= 1.12) {
      score += pcrWeight;
      bullParts.push(`PCR ${ctx.pcr.toFixed(2)}`);
    } else if (ctx.pcr <= 0.85) {
      score -= pcrWeight;
      bearParts.push(`PCR ${ctx.pcr.toFixed(2)}`);
    }

    const direction: 'BULL' | 'BEAR' | 'NEUTRAL' =
      score >= 20 ? 'BULL' : score <= -20 ? 'BEAR' : 'NEUTRAL';
    const confidencePct =
      direction === 'NEUTRAL'
        ? Math.min(58, Math.max(40, Math.round(52 - Math.abs(score) * 0.3)))
        : Math.min(82, Math.max(54, Math.round(48 + Math.abs(score) * 0.38)));

    const mainDrivers =
      direction === 'BULL'
        ? bullParts.slice(0, 3).join(', ')
        : direction === 'BEAR'
          ? bearParts.slice(0, 3).join(', ')
          : 'mixed trend & OI signals';
    const counterDrivers =
      direction === 'BULL' && bearParts.length > 0
        ? ` (despite ${bearParts.slice(0, 2).join(', ')})`
        : direction === 'BEAR' && bullParts.length > 0
          ? ` (despite ${bullParts.slice(0, 2).join(', ')})`
          : '';

    const biasSentence = `Script direction is ${direction} (${confidencePct}%) based on ${mainDrivers || 'live price & OI'}${counterDrivers}.`;
    const note = riskExitLabel
      ? `Risk-rule exit (${riskExitLabel}) is for trade protection only — it does not decide script direction. ${biasSentence}`
      : biasSentence;

    return { direction, confidencePct, note };
  };

  // 1. Hard deterministic Stop-Loss / Target breach check before calling AI (safety net if browser ticks missed)
  const bracketBreachedPos = symbolOpenPositions.find((p) => {
    if (!req.config.allowAutoExit || p.liveLtp <= 0) return false;
    const isLong = p.side === 'BUY';
    const hitTarget =
      p.target !== undefined && p.target > 0 && (isLong ? p.liveLtp >= p.target : p.liveLtp <= p.target);
    const hitSlPrice =
      p.stopLoss !== undefined && p.stopLoss > 0 && (isLong ? p.liveLtp <= p.stopLoss : p.liveLtp >= p.stopLoss);
    const hitMaxSlPct = p.unrealizedPnlPct <= -req.config.maxSlPct;
    return hitTarget || hitSlPrice || hitMaxSlPct;
  });

  if (bracketBreachedPos) {
    const isLong = bracketBreachedPos.side === 'BUY';
    const hitTarget =
      bracketBreachedPos.target !== undefined &&
      bracketBreachedPos.target > 0 &&
      (isLong ? bracketBreachedPos.liveLtp >= bracketBreachedPos.target : bracketBreachedPos.liveLtp <= bracketBreachedPos.target);
    const triggerType: 'Target Hit' | 'Stop-Loss Hit' = hitTarget ? 'Target Hit' : 'Stop-Loss Hit';
    const dirRead = computeMultiFactorDirection(triggerType);
    const exitReasonText = hitTarget
      ? `Hard Target reached: ${bracketBreachedPos.tsym} live LTP ₹${bracketBreachedPos.liveLtp.toFixed(2)} hit target ₹${bracketBreachedPos.target?.toFixed(2)} (${bracketBreachedPos.unrealizedPnlPct >= 0 ? '+' : ''}${bracketBreachedPos.unrealizedPnlPct.toFixed(1)}%) — locking profit immediately.`
      : `Hard Stop-Loss breached: ${bracketBreachedPos.tsym} live LTP ₹${bracketBreachedPos.liveLtp.toFixed(2)} crossed SL ${bracketBreachedPos.stopLoss ? `₹${bracketBreachedPos.stopLoss.toFixed(2)}` : `-${req.config.maxSlPct}%`} (${bracketBreachedPos.unrealizedPnlPct.toFixed(1)}%) — exiting immediately to cap drawdown.`;
    return {
      symbol: req.symbol,
      evaluatedAt: Date.now(),
      spot,
      spotDayPct,
      pcr: ctx.pcr,
      marketDirection: dirRead.direction,
      confidencePct: dirRead.confidencePct,
      directionNote: dirRead.note,
      marketSummary: `${cfg.label} hard ${triggerType} enforced for ${bracketBreachedPos.tsym} @ ₹${bracketBreachedPos.liveLtp.toFixed(2)}.`,
      decision: 'EXIT_POSITION',
      selectedExch: bracketBreachedPos.exch,
      selectedToken: bracketBreachedPos.token,
      selectedTsym: bracketBreachedPos.tsym,
      selectedStrike: bracketBreachedPos.strike ?? null,
      selectedOptt: bracketBreachedPos.optt ?? null,
      selectedLtp: bracketBreachedPos.liveLtp,
      lotSize: ctx.chain.lotSize ?? cfg.lotSize,
      expiryLabel: ctx.chain.expiryLabel,
      dteDays: Number(dteDays.toFixed(2)),
      slPct: effectiveSlCap,
      targetPct: req.config.targetPct,
      slPrice: bracketBreachedPos.stopLoss ?? null,
      targetPrice: bracketBreachedPos.target ?? null,
      exitPositionKey: bracketBreachedPos.key,
      exitTriggerType: triggerType,
      entryLogic: bracketBreachedPos.entryLogic || 'Existing open position managed by deterministic bracket guard.',
      entryFactors: [],
      exitLogic: exitReasonText,
      exitFactors: [
        `Live LTP ₹${bracketBreachedPos.liveLtp.toFixed(2)} vs Entry ₹${bracketBreachedPos.avgPrice.toFixed(2)} (${bracketBreachedPos.unrealizedPnlPct >= 0 ? '+' : ''}${bracketBreachedPos.unrealizedPnlPct.toFixed(1)}%)`,
        hitTarget
          ? `Planned Target ₹${bracketBreachedPos.target?.toFixed(2)} achieved`
          : `Planned SL ${bracketBreachedPos.stopLoss ? `₹${bracketBreachedPos.stopLoss.toFixed(2)}` : `-${req.config.maxSlPct}%`} breached`,
      ],
      conditionsChecked,
      guardrailNotes: [`Server-side deterministic ${triggerType} enforced immediately.`],
    };
  }

  // 2. Hard deterministic Time-Stop check before calling AI (adapts to 30m cap on <=1.5 DTE expiry sessions)
  const stalePos = symbolOpenPositions.find(
    (p) =>
      req.config.allowAutoExit &&
      p.heldMinutes >= effectiveMaxHoldMinutes &&
      p.unrealizedPnlPct <= 5,
  );
  if (stalePos) {
    const dirRead = computeMultiFactorDirection('Algo Time-Stop');
    const exitReasonText = `Time-stop triggered: ${stalePos.tsym} held ${stalePos.heldMinutes}m (cap ${effectiveMaxHoldMinutes}m${isLowDte ? ' low-DTE scalp cap' : ''}) at ${stalePos.unrealizedPnlPct >= 0 ? '+' : ''}${stalePos.unrealizedPnlPct.toFixed(1)}% P&L — exiting automatically to prevent theta decay bleed.`;
    return {
      symbol: req.symbol,
      evaluatedAt: Date.now(),
      spot,
      spotDayPct,
      pcr: ctx.pcr,
      marketDirection: dirRead.direction,
      confidencePct: dirRead.confidencePct,
      directionNote: dirRead.note,
      marketSummary: `${cfg.label} time-stop rule triggered for ${stalePos.tsym} after ${stalePos.heldMinutes}m hold.`,
      decision: 'EXIT_POSITION',
      selectedExch: stalePos.exch,
      selectedToken: stalePos.token,
      selectedTsym: stalePos.tsym,
      selectedStrike: stalePos.strike ?? null,
      selectedOptt: stalePos.optt ?? null,
      selectedLtp: stalePos.liveLtp,
      lotSize: ctx.chain.lotSize ?? cfg.lotSize,
      expiryLabel: ctx.chain.expiryLabel,
      dteDays: Number(dteDays.toFixed(2)),
      slPct: effectiveSlCap,
      targetPct: req.config.targetPct,
      slPrice: stalePos.stopLoss ?? null,
      targetPrice: stalePos.target ?? null,
      exitPositionKey: stalePos.key,
      exitTriggerType: 'Algo Time-Stop',
      entryLogic: stalePos.entryLogic || 'Existing open position managed by Algo Time-Stop rule.',
      entryFactors: [],
      exitLogic: exitReasonText,
      exitFactors: [
        `Elapsed hold time ${stalePos.heldMinutes}m >= max hold limit ${effectiveMaxHoldMinutes}m`,
        `Unrealized P&L ${stalePos.unrealizedPnlPct >= 0 ? '+' : ''}${stalePos.unrealizedPnlPct.toFixed(1)}% stalled without momentum follow-through`,
      ],
      conditionsChecked,
      guardrailNotes: ['Deterministic Algo Time-Stop enforced to protect option premium from theta decay.'],
    };
  }

  const hasOpenOnSymbol = symbolOpenPositions.length > 0;
  const slotsAvailable = req.totalOpenPositions < req.config.maxOpenPositions;

  // 3. Zero-Token Deterministic Pre-Filter: skip Gemini call when no trade action is even permitted
  //    (no open position AND either auto-entry disabled or portfolio at max open position cap)
  if (!hasOpenOnSymbol && (!req.config.allowAutoEntry || !slotsAvailable)) {
    const dirRead = computeMultiFactorDirection();
    const skipReason = !req.config.allowAutoEntry
      ? 'Auto-entry is disabled — deterministic directional scan used (0 AI tokens).'
      : `Max open position cap (${req.totalOpenPositions}/${req.config.maxOpenPositions}) reached — deterministic scan used (0 AI tokens).`;
    return {
      symbol: req.symbol,
      evaluatedAt: Date.now(),
      spot,
      spotDayPct,
      pcr: ctx.pcr,
      marketDirection: dirRead.direction,
      confidencePct: dirRead.confidencePct,
      directionNote: dirRead.note,
      marketSummary: `${cfg.label} at ₹${spot.toLocaleString('en-IN')} (${dirRead.direction} ${dirRead.confidencePct}%, PCR ${ctx.pcr.toFixed(2)}).`,
      decision: 'WAIT',
      selectedExch: null,
      selectedToken: null,
      selectedTsym: null,
      selectedStrike: null,
      selectedOptt: null,
      selectedLtp: null,
      lotSize: ctx.chain.lotSize ?? cfg.lotSize,
      expiryLabel: ctx.chain.expiryLabel,
      dteDays: Number(dteDays.toFixed(2)),
      slPct: effectiveSlCap,
      targetPct: req.config.targetPct,
      slPrice: null,
      targetPrice: null,
      exitPositionKey: null,
      exitTriggerType: null,
      entryLogic: skipReason,
      entryFactors: [
        `Spot ${spotDayPct >= 0 ? '+' : ''}${spotDayPct.toFixed(2)}% · ${trend?.intradayTrend ?? 'Sideways'}${emaBiasTxt ? ` · ${emaBiasTxt}` : ''}`,
        `PCR ${ctx.pcr.toFixed(2)} · Net PE-CE OI ${fmtLakhs(ctx.netPutCallOiChg)}`,
      ],
      exitLogic: 'No open position to manage.',
      exitFactors: [],
      conditionsChecked,
      guardrailNotes: [skipReason],
    };
  }

  const dteGuidance = isLowDte
    ? `Low-DTE (${dteDays.toFixed(1)}d): pick 1-step ITM (0.58-0.70 delta, no OTM), SL 8-${effectiveSlCap}%, TGT 15-22%, <=30m scalp.`
    : `Standard DTE (${dteDays.toFixed(1)}d): pick liquid ATM/1-step-ITM (0.50-0.60 delta), SL 8-${effectiveSlCap}%, TGT 15-${Math.max(req.config.targetPct, 35)}% (R:R>=1.5).`;

  const systemInstruction = `Indian ${isMcx ? 'MCX' : 'NSE/BSE'} F&O Algo Trader (${req.config.intervalMinutes}m paper cycle). Output terse JSON only.
Actions: ${hasOpenOnSymbol ? 'Open position exists: choose EXIT_POSITION (set exitPositionKey) or HOLD_POSITION only.' : 'No open position: choose ENTER_BUY_CE, ENTER_BUY_PE, or WAIT.'}
Rules:
1. Trend alignment: NEVER ENTER_BUY_PE on Uptrend or Sideways with EMA9>EMA21; NEVER ENTER_BUY_CE on Downtrend or Sideways with EMA9<EMA21.
2. Match direction (CE=BULL, PE=BEAR), confidencePct>=${req.config.minConfidencePct}, and verify MTF S&R room.
3. ${dteGuidance}
4. Brevity: marketSummary <=16 words; entryLogic/exitLogic = 1 crisp sentence (<=22 words); entryFactors/exitFactors = 2 short items (<=12 words each).`;

  const algoPayload: Record<string, unknown> = {
    sym: req.symbol,
    spot,
    dayPct: spotDayPct,
    dte: Number(dteDays.toFixed(1)),
    exp: ctx.chain.expiryLabel,
    pcr: ctx.pcr,
    bias: ctx.marketBias,
    netOi: fmtLakhs(ctx.netPutCallOiChg),
  };
  if (maxPainStrike !== null && maxPainStrike > 0) algoPayload.mp = maxPainStrike;
  const ct = compactTrendForPrompt(trend);
  if (ct) algoPayload.tr = ct;
  const csr = compactSrForPrompt(sr);
  if (csr) algoPayload.sr = csr;
  const canom = compactAnomaliesForPrompt(anomalies);
  if (canom.length > 0) algoPayload.anom = canom;

  if (hasOpenOnSymbol) {
    algoPayload.open = symbolOpenPositions.map((p) => ({
      key: p.key,
      tsym: p.tsym,
      side: p.side,
      avg: p.avgPrice,
      ltp: p.liveLtp,
      pnlPct: p.unrealizedPnlPct,
      sl: p.stopLoss,
      tgt: p.target,
      heldMin: p.heldMinutes,
    }));
  } else {
    algoPayload.risk = `minConf=${req.config.minConfidencePct},sl<=${effectiveSlCap}%,tgt=${req.config.targetPct}%,hold<=${effectiveMaxHoldMinutes}m,margin=${Math.round(req.availableMargin)}`;
    algoPayload.cands = compactCandidatesForPrompt(ctx.candidates, spot, 6);
  }

  const userPrompt = JSON.stringify(algoPayload);

  const parsed = await callGeminiStructuredJson<RawGeminiAlgoDecision>({
    contents: `Decide F&O algo action (JSON):\n${userPrompt}`,
    systemInstruction,
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        marketDirection: {
          type: Type.STRING,
          enum: ['BULL', 'BEAR', 'NEUTRAL'],
          description: 'BULL, BEAR, or NEUTRAL',
        },
        confidencePct: {
          type: Type.NUMBER,
          description: 'Analytical conviction score 0-100',
        },
        marketSummary: {
          type: Type.STRING,
          description: 'One concise sentence summarizing current market regime',
        },
        decision: {
          type: Type.STRING,
          enum: ['ENTER_BUY_CE', 'ENTER_BUY_PE', 'EXIT_POSITION', 'HOLD_POSITION', 'WAIT'],
          description: 'ENTER_BUY_CE, ENTER_BUY_PE, EXIT_POSITION, HOLD_POSITION, or WAIT',
        },
        selectedStrike: {
          type: Type.NUMBER,
          description: 'Numeric strike from candidateContracts if entering, else 0',
        },
        selectedOptt: {
          type: Type.STRING,
          description: 'CE or PE if entering, else empty string',
        },
        slPct: {
          type: Type.NUMBER,
          description: 'Stop-loss percentage on premium',
        },
        targetPct: {
          type: Type.NUMBER,
          description: 'Target profit percentage on premium',
        },
        exitPositionKey: {
          type: Type.STRING,
          description: 'Exact key of open position if exiting/holding, else empty string',
        },
        entryLogic: {
          type: Type.STRING,
          description: 'Clear explanation of entry thesis or why waiting',
        },
        entryFactors: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: '2 to 3 quantitative entry/filter factors',
        },
        exitLogic: {
          type: Type.STRING,
          description:
            'Actual exit reason (if exiting) or exact planned exit/invalidation rule',
        },
        exitFactors: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: '2 to 3 concise exit or invalidation conditions',
        },
      },
      required: [
        'marketDirection',
        'confidencePct',
        'marketSummary',
        'decision',
        'entryLogic',
        'entryFactors',
        'exitLogic',
        'exitFactors',
      ],
    },
    transientErrorMessage:
      'AI Algo engine is temporarily experiencing high demand. Next cycle will retry automatically.',
    emptyErrorMessage: 'AI Algo returned an empty response.',
    parseErrorMessage: 'Failed to parse structured AI Algo decision.',
    preferLiteFirst: true,
  });

  const rawDir = String(parsed.marketDirection || '').toUpperCase().trim();
  const marketDirection: 'BULL' | 'BEAR' | 'NEUTRAL' =
    rawDir.startsWith('BULL') ? 'BULL' : rawDir.startsWith('BEAR') ? 'BEAR' : 'NEUTRAL';

  const confidencePct = Math.max(15, Math.min(94, Math.round(Number(parsed.confidencePct) || 55)));
  const rawDec = String(parsed.decision || 'WAIT').toUpperCase();
  let decision: AlgoDecisionType =
    rawDec === 'ENTER_BUY_CE' ||
    rawDec === 'ENTER_BUY_PE' ||
    rawDec === 'EXIT_POSITION' ||
    rawDec === 'HOLD_POSITION'
      ? (rawDec as AlgoDecisionType)
      : 'WAIT';

  const guardrailNotes: string[] = [];

  // Reconcile decision against open position state & strict risk gates
  if (hasOpenOnSymbol) {
    if (decision !== 'EXIT_POSITION' && decision !== 'HOLD_POSITION') {
      decision = 'HOLD_POSITION';
    }
    if (decision === 'EXIT_POSITION' && !req.config.allowAutoExit) {
      decision = 'HOLD_POSITION';
      guardrailNotes.push('AI recommended exit, but Auto-Exit is paused in Algo settings.');
    }
  } else {
    if (decision === 'EXIT_POSITION' || decision === 'HOLD_POSITION') {
      decision = 'WAIT';
    }
    if (decision === 'ENTER_BUY_CE' || decision === 'ENTER_BUY_PE') {
      if (!req.config.allowAutoEntry) {
        decision = 'WAIT';
        guardrailNotes.push('Auto-Entry is paused in Algo settings.');
      } else if (!slotsAvailable) {
        decision = 'WAIT';
        guardrailNotes.push(`Max open positions cap (${req.config.maxOpenPositions}) reached.`);
      } else if (confidencePct < req.config.minConfidencePct) {
        decision = 'WAIT';
        guardrailNotes.push(
          `Confidence ${confidencePct}% below configured threshold ${req.config.minConfidencePct}%.`,
        );
      } else if (
        (decision === 'ENTER_BUY_CE' && marketDirection !== 'BULL') ||
        (decision === 'ENTER_BUY_PE' && marketDirection !== 'BEAR')
      ) {
        decision = 'WAIT';
        guardrailNotes.push(
          `Blocked misaligned entry against ${marketDirection} market direction.`,
        );
      } else if (
        decision === 'ENTER_BUY_CE' &&
        trend?.intradayTrend === 'Downtrend'
      ) {
        decision = 'WAIT';
        guardrailNotes.push(
          `Trend alignment gate: blocked CE buy against intraday Downtrend${trend.spotChange3hPct !== null ? ` (3h ${trend.spotChange3hPct.toFixed(2)}%)` : ''}.`,
        );
      } else if (
        decision === 'ENTER_BUY_PE' &&
        trend?.intradayTrend === 'Uptrend'
      ) {
        decision = 'WAIT';
        guardrailNotes.push(
          `Trend alignment gate: blocked PE buy against intraday Uptrend${trend.spotChange3hPct !== null ? ` (3h +${trend.spotChange3hPct.toFixed(2)}%)` : ''}.`,
        );
      } else if (
        decision === 'ENTER_BUY_CE' &&
        trend?.intradayTrend === 'Sideways' &&
        emaSpreadPct !== null &&
        emaSpreadPct < -0.03
      ) {
        decision = 'WAIT';
        guardrailNotes.push(
          `Trend alignment gate: blocked CE buy while EMA9 < EMA21 (${emaSpreadPct.toFixed(2)}%) on sideways tape.`,
        );
      } else if (
        decision === 'ENTER_BUY_PE' &&
        trend?.intradayTrend === 'Sideways' &&
        emaSpreadPct !== null &&
        emaSpreadPct > 0.03
      ) {
        decision = 'WAIT';
        guardrailNotes.push(
          `Trend alignment gate: blocked PE buy while EMA9 > EMA21 (+${emaSpreadPct.toFixed(2)}%) on sideways tape.`,
        );
      } else if (
        decision === 'ENTER_BUY_CE' &&
        trend?.rsi14 !== null &&
        trend?.rsi14 !== undefined &&
        trend.rsi14 >= 72
      ) {
        decision = 'WAIT';
        guardrailNotes.push(
          `Trend alignment gate: 15m RSI overbought (${trend.rsi14}) — avoiding pullback trap on CE entry.`,
        );
      } else if (
        decision === 'ENTER_BUY_PE' &&
        trend?.rsi14 !== null &&
        trend?.rsi14 !== undefined &&
        trend.rsi14 <= 28
      ) {
        decision = 'WAIT';
        guardrailNotes.push(
          `Trend alignment gate: 15m RSI oversold (${trend.rsi14}) — avoiding short-covering bounce on PE entry.`,
        );
      } else if (
        decision === 'ENTER_BUY_CE' &&
        sr?.nearestResistance &&
        sr.nearestResistance.tier === 'Strong' &&
        sr.nearestResistance.distancePct <= 0.4
      ) {
        decision = 'WAIT';
        guardrailNotes.push(
          `Strong verified resistance at ${sr.nearestResistance.price.toLocaleString('en-IN')} sits only +${sr.nearestResistance.distancePct.toFixed(2)}% above spot.`,
        );
      } else if (
        decision === 'ENTER_BUY_PE' &&
        sr?.nearestSupport &&
        sr.nearestSupport.tier === 'Strong' &&
        Math.abs(sr.nearestSupport.distancePct) <= 0.4
      ) {
        decision = 'WAIT';
        guardrailNotes.push(
          `Strong verified support at ${sr.nearestSupport.price.toLocaleString('en-IN')} sits only ${sr.nearestSupport.distancePct.toFixed(2)}% below spot.`,
        );
      }
    }
  }

  const slPct = Math.max(8, Math.min(effectiveSlCap, Math.round(Number(parsed.slPct) || effectiveSlCap)));
  const maxAllowedTarget = isLowDte
    ? Math.min(Math.max(req.config.targetPct, 16), 22)
    : Math.max(req.config.targetPct, 40);
  const targetPct = Math.max(
    Math.round(slPct * 1.5),
    Math.min(maxAllowedTarget, Math.round(Number(parsed.targetPct) || (isLowDte ? 18 : req.config.targetPct))),
  );

  let selectedContract: AiCandidateContract | null = null;
  let exitPositionKey: string | null = null;

  if (decision === 'ENTER_BUY_CE' || decision === 'ENTER_BUY_PE') {
    const desiredOptt: 'CE' | 'PE' = decision === 'ENTER_BUY_CE' ? 'CE' : 'PE';
    const aiStrike = Number(parsed.selectedStrike);
    const sameOptt = ctx.candidates.filter((c) => c.optt === desiredOptt && c.ltp > 0);
    if (Number.isFinite(aiStrike) && aiStrike > 0 && sameOptt.length > 0) {
      selectedContract =
        sameOptt.find((c) => c.strike === aiStrike) ||
        sameOptt.reduce((best, cur) =>
          Math.abs(cur.strike - aiStrike) < Math.abs(best.strike - aiStrike) ? cur : best,
        );
    } else {
      selectedContract = pickOptimalCandidate(ctx.candidates, desiredOptt, spot, isLowDte);
    }
    // On low-DTE expiry sessions (<=1.5d), automatically adapt OTM picks to 1-step ITM for intrinsic cushion
    if (selectedContract && isLowDte) {
      const isOtm =
        (desiredOptt === 'CE' && selectedContract.strike > spot) ||
        (desiredOptt === 'PE' && selectedContract.strike < spot);
      if (isOtm) {
        const itmCandidate = pickOptimalCandidate(ctx.candidates, desiredOptt, spot, true);
        if (itmCandidate) {
          selectedContract = itmCandidate;
        }
      }
      guardrailNotes.push(
        `Low-DTE adaptive mode (${dteDays.toFixed(1)}d): ITM/high-delta strike (${selectedContract.strike} ${desiredOptt}), tight -${slPct}% SL, brisk +${targetPct}% scalp target & ${effectiveMaxHoldMinutes}m time-stop.`,
      );
    }
    if (!selectedContract) {
      decision = 'WAIT';
      guardrailNotes.push('No liquid option contract with live premium available for entry.');
    }
  } else if (decision === 'EXIT_POSITION' || decision === 'HOLD_POSITION') {
    const reqKey = typeof parsed.exitPositionKey === 'string' ? parsed.exitPositionKey.trim() : '';
    const matchedPos =
      symbolOpenPositions.find((p) => p.key === reqKey) || symbolOpenPositions[0];
    if (matchedPos) {
      exitPositionKey = matchedPos.key;
      selectedContract = {
        exch: matchedPos.exch,
        token: matchedPos.token,
        tsym: matchedPos.tsym,
        strike: matchedPos.strike ?? 0,
        optt: matchedPos.optt ?? 'CE',
        ltp: matchedPos.liveLtp,
        oi: 0,
        oiChg: 0,
      };
    }
  }

  const selectedLtp = selectedContract?.ltp ?? null;
  const slPrice =
    selectedLtp !== null && (decision === 'ENTER_BUY_CE' || decision === 'ENTER_BUY_PE')
      ? Math.max(0.05, Number((selectedLtp * (1 - slPct / 100)).toFixed(2)))
      : null;
  const targetPrice =
    selectedLtp !== null && (decision === 'ENTER_BUY_CE' || decision === 'ENTER_BUY_PE')
      ? Number((selectedLtp * (1 + targetPct / 100)).toFixed(2))
      : null;

  const entryFactors = Array.isArray(parsed.entryFactors)
    ? parsed.entryFactors.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 4)
    : [];
  const exitFactors = Array.isArray(parsed.exitFactors)
    ? parsed.exitFactors.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 4)
    : [];

  return {
    symbol: req.symbol,
    evaluatedAt: Date.now(),
    spot,
    spotDayPct,
    pcr: ctx.pcr,
    marketDirection,
    confidencePct,
    directionNote: `AI read ${marketDirection} (${confidencePct}%) from ${trend?.intradayTrend ?? 'live'} trend (${spotDayPct >= 0 ? '+' : ''}${spotDayPct.toFixed(2)}%), MTF S&R, PCR ${ctx.pcr.toFixed(2)}, and intraday OI flow (${fmtLakhs(ctx.netPutCallOiChg)}).`,
    marketSummary:
      typeof parsed.marketSummary === 'string' && parsed.marketSummary.trim()
        ? parsed.marketSummary.trim()
        : `${cfg.label} trading at ₹${spot.toLocaleString('en-IN')} (${marketDirection}, PCR ${ctx.pcr.toFixed(2)}).`,
    decision,
    selectedExch: selectedContract?.exch ?? null,
    selectedToken: selectedContract?.token ?? null,
    selectedTsym: selectedContract?.tsym ?? null,
    selectedStrike: selectedContract?.strike ?? null,
    selectedOptt: selectedContract?.optt ?? null,
    selectedLtp,
    lotSize: ctx.chain.lotSize ?? cfg.lotSize,
    expiryLabel: ctx.chain.expiryLabel,
    dteDays: Number(dteDays.toFixed(2)),
    slPct,
    targetPct,
    slPrice,
    targetPrice,
    exitPositionKey,
    exitTriggerType: decision === 'EXIT_POSITION' ? 'Algo AI Exit' : null,
    entryLogic:
      typeof parsed.entryLogic === 'string' && parsed.entryLogic.trim()
        ? parsed.entryLogic.trim()
        : guardrailNotes[0] || `Evaluated ${cfg.label} at ₹${spot.toLocaleString('en-IN')} (${decision}).`,
    entryFactors,
    exitLogic:
      typeof parsed.exitLogic === 'string' && parsed.exitLogic.trim()
        ? parsed.exitLogic.trim()
        : `Honor -${slPct}% hard stop-loss, +${targetPct}% target, or ${req.config.maxHoldMinutes}m time-stop.`,
    exitFactors,
    conditionsChecked,
    guardrailNotes,
  };
}


