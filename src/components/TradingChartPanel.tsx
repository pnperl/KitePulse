import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import { ChevronDown, ChevronRight, Maximize2, Minimize2, RotateCcw } from 'lucide-react';
import {
  computeBollingerBands,
  computeEma,
  computeHeikinAshi,
  computeMacd,
  computeRsi,
  computeVwap,
} from '../lib/indicators.ts';
import {
  INDEX_CONFIGS,
  type CandlePoint,
  type ChartInterval,
  type ChartTarget,
  type SupportResistanceResponse,
  type TickUpdate,
} from '../types/market.ts';
import type { PaperOrder, PaperPosition } from '../types/paper.ts';

type ChartStyle = 'candles' | 'heikin' | 'area';
type OscillatorMode = 'off' | 'rsi' | 'macd';

interface TradingChartPanelProps {
  target: ChartTarget | null;
  candles: CandlePoint[];
  interval: ChartInterval;
  onIntervalChange: (tf: ChartInterval) => void;
  onResetToSpot: () => void;
  liveTick: TickUpdate | undefined;
  isDark: boolean;
  loading: boolean;
  activePosition?: PaperPosition | null;
  pendingOrders?: PaperOrder[];
  supportResistance?: SupportResistanceResponse | null;
  tallMode?: boolean;
  onQuickTrade?: (side: 'BUY' | 'SELL') => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}

const INTERVALS: Array<{ value: ChartInterval; label: string }> = [
  { value: '1', label: '1m' },
  { value: '5', label: '5m' },
  { value: '15', label: '15m' },
  { value: '60', label: '1H' },
];

const SPOT_TOKENS = new Set(Object.values(INDEX_CONFIGS).map((c) => `${c.spotExch}|${c.spotToken}`));

export function TradingChartPanel({
  target,
  candles,
  interval,
  onIntervalChange,
  onResetToSpot,
  liveTick,
  isDark,
  loading,
  activePosition,
  pendingOrders = [],
  supportResistance = null,
  tallMode = false,
  onQuickTrade,
  collapsed = false,
  onToggleCollapse,
}: TradingChartPanelProps) {
  const mainContainerRef = useRef<HTMLDivElement | null>(null);
  const oscContainerRef = useRef<HTMLDivElement | null>(null);

  const mainChartRef = useRef<IChartApi | null>(null);
  const oscChartRef = useRef<IChartApi | null>(null);

  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const areaSeriesRef = useRef<ISeriesApi<'Area'> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const ema9SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const ema21SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const vwapSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bbUpperSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bbLowerSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);

  const lastCandleRef = useRef<CandlePoint | null>(null);

  // Advanced chart controls
  const [chartStyle, setChartStyle] = useState<ChartStyle>('candles');
  const [showEma, setShowEma] = useState<boolean>(true);
  const [showVwap, setShowVwap] = useState<boolean>(true);
  const [showBb, setShowBb] = useState<boolean>(false);
  const [showSr, setShowSr] = useState<boolean>(true);
  const [oscMode, setOscMode] = useState<OscillatorMode>('rsi');
  const [expanded, setExpanded] = useState<boolean>(false);

  const [hoveredOhlc, setHoveredOhlc] = useState<{
    open: number;
    high: number;
    low: number;
    close: number;
  } | null>(null);

  // Compute technical indicator datasets
  const displayCandles = useMemo(
    () => (chartStyle === 'heikin' ? computeHeikinAshi(candles) : candles),
    [candles, chartStyle],
  );

  const indicators = useMemo(() => {
    const ema9 = computeEma(candles, 9);
    const ema21 = computeEma(candles, 21);
    const vwap = computeVwap(candles);
    const bb = computeBollingerBands(candles, 20, 2);
    const rsi = computeRsi(candles, 14);
    const macd = computeMacd(candles, 12, 26, 9);
    return { ema9, ema21, vwap, bb, rsi, macd };
  }, [candles]);

  // 1. Initialize Primary Price Chart (re-mounts cleanly when uncollapsed)
  useEffect(() => {
    if (collapsed) return;
    const el = mainContainerRef.current;
    if (!el) return;

    const chart = createChart(el, {
      width: el.clientWidth,
      height: el.clientHeight || 420,
      layout: {
        background: { type: ColorType.Solid, color: isDark ? '#0F1520' : '#FFFFFF' },
        textColor: isDark ? '#94A3B8' : '#475569',
        fontFamily: 'JetBrains Mono, ui-monospace, monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: isDark ? '#1E293B' : '#E2E8F0' },
        horzLines: { color: isDark ? '#1E293B' : '#E2E8F0' },
      },
      rightPriceScale: {
        borderColor: isDark ? '#1E293B' : '#CBD5E1',
      },
      timeScale: {
        borderColor: isDark ? '#1E293B' : '#CBD5E1',
        timeVisible: true,
        secondsVisible: false,
      },
      crosshair: {
        mode: CrosshairMode.Normal,
      },
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#10B981',
      downColor: '#F43F5E',
      borderVisible: false,
      wickUpColor: '#10B981',
      wickDownColor: '#F43F5E',
    });

    const areaSeries = chart.addSeries(AreaSeries, {
      lineColor: '#0EA5E9',
      topColor: 'rgba(14, 165, 233, 0.28)',
      bottomColor: 'rgba(14, 165, 233, 0.02)',
      lineWidth: 2,
      visible: false,
    });

    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    });

    const ema9Series = chart.addSeries(LineSeries, {
      color: '#38BDF8',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
    });

    const ema21Series = chart.addSeries(LineSeries, {
      color: '#F59E0B',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
    });

    const vwapSeries = chart.addSeries(LineSeries, {
      color: '#A855F7',
      lineWidth: 2,
      lineStyle: LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: false,
    });

    const bbUpperSeries = chart.addSeries(LineSeries, {
      color: 'rgba(148, 163, 184, 0.55)',
      lineWidth: 1,
      lineStyle: LineStyle.Dotted,
      priceLineVisible: false,
      lastValueVisible: false,
    });

    const bbLowerSeries = chart.addSeries(LineSeries, {
      color: 'rgba(148, 163, 184, 0.55)',
      lineWidth: 1,
      lineStyle: LineStyle.Dotted,
      priceLineVisible: false,
      lastValueVisible: false,
    });

    chart.subscribeCrosshairMove((param) => {
      if (!param.time) {
        setHoveredOhlc(null);
        return;
      }
      const data = param.seriesData.get(candleSeries) as
        | { open?: number; high?: number; low?: number; close?: number }
        | undefined;
      if (data && data.open !== undefined && data.close !== undefined) {
        setHoveredOhlc({
          open: data.open,
          high: data.high ?? data.open,
          low: data.low ?? data.open,
          close: data.close,
        });
      } else {
        setHoveredOhlc(null);
      }
    });

    // Keep oscillator sub-pane synchronized on pan/zoom
    chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (range && oscChartRef.current) {
        try {
          oscChartRef.current.timeScale().setVisibleLogicalRange(range);
        } catch {
          // Ignore range sync before oscillator has data
        }
      }
    });

    mainChartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    areaSeriesRef.current = areaSeries;
    volumeSeriesRef.current = volumeSeries;
    ema9SeriesRef.current = ema9Series;
    ema21SeriesRef.current = ema21Series;
    vwapSeriesRef.current = vwapSeries;
    bbUpperSeriesRef.current = bbUpperSeries;
    bbLowerSeriesRef.current = bbLowerSeries;

    let mainResizeRaf: number | null = null;
    let lastMainW = el.clientWidth;
    let lastMainH = el.clientHeight;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      const nextW = Math.floor(entry.contentRect.width);
      const nextH = Math.floor(entry.contentRect.height);
      if (nextW <= 0 || nextH <= 0 || (nextW === lastMainW && nextH === lastMainH)) return;
      lastMainW = nextW;
      lastMainH = nextH;
      if (mainResizeRaf !== null) cancelAnimationFrame(mainResizeRaf);
      mainResizeRaf = requestAnimationFrame(() => {
        mainResizeRaf = null;
        chart.applyOptions({ width: nextW, height: nextH });
      });
    });
    ro.observe(el);

    return () => {
      if (mainResizeRaf !== null) cancelAnimationFrame(mainResizeRaf);
      ro.disconnect();
      priceLinesRef.current = [];
      chart.remove();
      mainChartRef.current = null;
      candleSeriesRef.current = null;
      areaSeriesRef.current = null;
      volumeSeriesRef.current = null;
      ema9SeriesRef.current = null;
      ema21SeriesRef.current = null;
      vwapSeriesRef.current = null;
      bbUpperSeriesRef.current = null;
      bbLowerSeriesRef.current = null;
    };
  }, [collapsed]);

  // 2. Sync Theme across Main Chart
  useEffect(() => {
    const themeOpts = {
      layout: {
        background: { type: ColorType.Solid, color: isDark ? '#0F1520' : '#FFFFFF' },
        textColor: isDark ? '#94A3B8' : '#475569',
      },
      grid: {
        vertLines: { color: isDark ? '#1E293B' : '#E2E8F0' },
        horzLines: { color: isDark ? '#1E293B' : '#E2E8F0' },
      },
      rightPriceScale: {
        borderColor: isDark ? '#1E293B' : '#CBD5E1',
      },
      timeScale: {
        borderColor: isDark ? '#1E293B' : '#CBD5E1',
      },
    };
    mainChartRef.current?.applyOptions(themeOpts);
    oscChartRef.current?.applyOptions(themeOpts);
  }, [isDark]);

  // 3. Populate Main Chart Series + Overlays
  useEffect(() => {
    if (!candleSeriesRef.current || !areaSeriesRef.current || !volumeSeriesRef.current) return;

    const isArea = chartStyle === 'area';
    candleSeriesRef.current.applyOptions({ visible: !isArea });
    areaSeriesRef.current.applyOptions({ visible: isArea });

    if (!displayCandles.length) {
      candleSeriesRef.current.setData([]);
      areaSeriesRef.current.setData([]);
      volumeSeriesRef.current.setData([]);
      ema9SeriesRef.current?.setData([]);
      ema21SeriesRef.current?.setData([]);
      vwapSeriesRef.current?.setData([]);
      bbUpperSeriesRef.current?.setData([]);
      bbLowerSeriesRef.current?.setData([]);
      lastCandleRef.current = null;
      return;
    }

    candleSeriesRef.current.setData(
      displayCandles.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      })),
    );

    areaSeriesRef.current.setData(
      candles.map((c) => ({
        time: c.time as UTCTimestamp,
        value: c.close,
      })),
    );

    volumeSeriesRef.current.setData(
      candles.map((c) => ({
        time: c.time as UTCTimestamp,
        value: c.volume,
        color: c.close >= c.open ? 'rgba(16, 185, 129, 0.25)' : 'rgba(244, 63, 94, 0.25)',
      })),
    );

    ema9SeriesRef.current?.setData(
      showEma ? indicators.ema9.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })) : [],
    );
    ema21SeriesRef.current?.setData(
      showEma
        ? indicators.ema21.map((p) => ({ time: p.time as UTCTimestamp, value: p.value }))
        : [],
    );
    vwapSeriesRef.current?.setData(
      showVwap ? indicators.vwap.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })) : [],
    );
    bbUpperSeriesRef.current?.setData(
      showBb
        ? indicators.bb.upper.map((p) => ({ time: p.time as UTCTimestamp, value: p.value }))
        : [],
    );
    bbLowerSeriesRef.current?.setData(
      showBb
        ? indicators.bb.lower.map((p) => ({ time: p.time as UTCTimestamp, value: p.value }))
        : [],
    );

    lastCandleRef.current = { ...candles[candles.length - 1] };
    mainChartRef.current?.timeScale().fitContent();
  }, [candles, displayCandles, chartStyle, showEma, showVwap, showBb, indicators, collapsed]);

  // 4. Synchronized Oscillator Sub-Pane (RSI 14 or MACD)
  useEffect(() => {
    const el = oscContainerRef.current;
    if (collapsed || oscMode === 'off' || !el) {
      if (oscChartRef.current) {
        oscChartRef.current.remove();
        oscChartRef.current = null;
      }
      return;
    }

    const oscChart = createChart(el, {
      width: el.clientWidth,
      height: 126,
      layout: {
        background: { type: ColorType.Solid, color: isDark ? '#0F1520' : '#FFFFFF' },
        textColor: isDark ? '#94A3B8' : '#475569',
        fontFamily: 'JetBrains Mono, ui-monospace, monospace',
        fontSize: 10,
      },
      grid: {
        vertLines: { color: isDark ? '#1E293B' : '#E2E8F0' },
        horzLines: { color: isDark ? '#1E293B' : '#E2E8F0' },
      },
      rightPriceScale: {
        borderColor: isDark ? '#1E293B' : '#CBD5E1',
      },
      timeScale: {
        visible: false,
      },
      crosshair: {
        mode: CrosshairMode.Normal,
      },
    });

    if (oscMode === 'rsi') {
      const rsiSeries = oscChart.addSeries(LineSeries, {
        color: '#38BDF8',
        lineWidth: 2,
        priceLineVisible: false,
      });
      rsiSeries.setData(
        indicators.rsi.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })),
      );
      rsiSeries.createPriceLine({
        price: 70,
        color: 'rgba(244, 63, 94, 0.5)',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'OB',
      });
      rsiSeries.createPriceLine({
        price: 30,
        color: 'rgba(16, 185, 129, 0.5)',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'OS',
      });
    } else if (oscMode === 'macd') {
      const histSeries = oscChart.addSeries(HistogramSeries, {
        priceLineVisible: false,
        lastValueVisible: false,
      });
      const macdSeries = oscChart.addSeries(LineSeries, {
        color: '#38BDF8',
        lineWidth: 1,
        priceLineVisible: false,
      });
      const sigSeries = oscChart.addSeries(LineSeries, {
        color: '#F59E0B',
        lineWidth: 1,
        priceLineVisible: false,
      });
      histSeries.setData(
        indicators.macd.histogram.map((p) => ({
          time: p.time as UTCTimestamp,
          value: p.value,
          color: p.color,
        })),
      );
      macdSeries.setData(
        indicators.macd.macd.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })),
      );
      sigSeries.setData(
        indicators.macd.signal.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })),
      );
    }

    oscChartRef.current = oscChart;
    const range = mainChartRef.current?.timeScale().getVisibleLogicalRange();
    if (range) {
      try {
        oscChart.timeScale().setVisibleLogicalRange(range);
      } catch {
        oscChart.timeScale().fitContent();
      }
    } else {
      oscChart.timeScale().fitContent();
    }

    let oscResizeRaf: number | null = null;
    let lastOscW = el.clientWidth;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      const nextW = Math.floor(entry.contentRect.width);
      if (nextW <= 0 || nextW === lastOscW) return;
      lastOscW = nextW;
      if (oscResizeRaf !== null) cancelAnimationFrame(oscResizeRaf);
      oscResizeRaf = requestAnimationFrame(() => {
        oscResizeRaf = null;
        oscChart.applyOptions({ width: nextW });
      });
    });
    ro.observe(el);

    return () => {
      if (oscResizeRaf !== null) cancelAnimationFrame(oscResizeRaf);
      ro.disconnect();
      oscChart.remove();
      oscChartRef.current = null;
    };
  }, [oscMode, indicators, isDark, collapsed]);

  // 5. Render Live Paper Position & Pending Order Price Lines on Chart
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series) return;

    for (const line of priceLinesRef.current) {
      try {
        series.removePriceLine(line);
      } catch {
        // Ignore already removed lines
      }
    }
    priceLinesRef.current = [];

    if (!target) return;
    const targetKey = `${target.exch}|${target.token}`;

    if (activePosition && activePosition.key === targetKey && activePosition.netQty !== 0) {
      const sideLabel = activePosition.netQty > 0 ? 'LONG' : 'SHORT';
      priceLinesRef.current.push(
        series.createPriceLine({
          price: activePosition.avgPrice,
          color: '#0EA5E9',
          lineWidth: 2,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: `${sideLabel} ${Math.abs(activePosition.netQty)}`,
        }),
      );
      if (activePosition.stopLoss) {
        priceLinesRef.current.push(
          series.createPriceLine({
            price: activePosition.stopLoss,
            color: '#F43F5E',
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: 'SL',
          }),
        );
      }
      if (activePosition.target) {
        priceLinesRef.current.push(
          series.createPriceLine({
            price: activePosition.target,
            color: '#10B981',
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: 'TGT',
          }),
        );
      }
    }

    for (const ord of pendingOrders) {
      if (ord.status !== 'OPEN' || `${ord.exch}|${ord.token}` !== targetKey) continue;
      priceLinesRef.current.push(
        series.createPriceLine({
          price: ord.limitPrice,
          color: ord.side === 'BUY' ? '#10B981' : '#F43F5E',
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: `${ord.orderType} ${ord.side}`,
        }),
      );
    }

    // Verified Multi-Timeframe Support & Resistance Overlay on Spot Chart
    if (showSr && supportResistance && SPOT_TOKENS.has(targetKey)) {
      for (const r of supportResistance.resistances.slice(0, 3)) {
        priceLinesRef.current.push(
          series.createPriceLine({
            price: r.price,
            color: r.tier === 'Strong' ? 'rgba(244, 63, 94, 0.85)' : 'rgba(244, 63, 94, 0.5)',
            lineWidth: r.tier === 'Strong' ? 2 : 1,
            lineStyle: r.tier === 'Strong' ? LineStyle.Solid : LineStyle.Dashed,
            axisLabelVisible: true,
            title: `${r.label} ${r.timeframes.join('+')} (${r.touches}T)`,
          }),
        );
      }
      for (const s of supportResistance.supports.slice(0, 3)) {
        priceLinesRef.current.push(
          series.createPriceLine({
            price: s.price,
            color: s.tier === 'Strong' ? 'rgba(16, 185, 129, 0.85)' : 'rgba(16, 185, 129, 0.5)',
            lineWidth: s.tier === 'Strong' ? 2 : 1,
            lineStyle: s.tier === 'Strong' ? LineStyle.Solid : LineStyle.Dashed,
            axisLabelVisible: true,
            title: `${s.label} ${s.timeframes.join('+')} (${s.touches}T)`,
          }),
        );
      }
    }
  }, [activePosition, pendingOrders, target, candles, showSr, supportResistance, collapsed]);

  // 6. Stream Live Ticks onto Active Candle (guarded against out-of-order timestamps)
  useEffect(() => {
    if (collapsed || !liveTick?.lp || !candleSeriesRef.current || !lastCandleRef.current) return;
    const lp = liveTick.lp;
    const tfSec = Number(interval) * 60;
    const nowIstBucket = Math.floor((Math.floor(Date.now() / 1000) + 19800) / tfSec) * tfSec;
    const current = lastCandleRef.current;

    try {
      if (nowIstBucket > current.time) {
        const next: CandlePoint = {
          time: nowIstBucket,
          open: lp,
          high: lp,
          low: lp,
          close: lp,
          volume: 0,
        };
        lastCandleRef.current = next;
        if (chartStyle === 'candles') {
          candleSeriesRef.current.update({
            time: next.time as UTCTimestamp,
            open: next.open,
            high: next.high,
            low: next.low,
            close: next.close,
          });
        }
        areaSeriesRef.current?.update({
          time: next.time as UTCTimestamp,
          value: next.close,
        });
      } else {
        current.high = Math.max(current.high, lp);
        current.low = Math.min(current.low, lp);
        current.close = lp;
        if (chartStyle === 'candles') {
          candleSeriesRef.current.update({
            time: current.time as UTCTimestamp,
            open: current.open,
            high: current.high,
            low: current.low,
            close: current.close,
          });
        }
        areaSeriesRef.current?.update({
          time: current.time as UTCTimestamp,
          value: current.close,
        });
      }
    } catch {
      // Ignore lightweight-charts timestamp ordering races during symbol switches
    }
  }, [liveTick, interval, chartStyle, collapsed]);

  const latestClose = liveTick?.lp ?? (candles.length ? candles[candles.length - 1].close : null);
  const displayOhlc = hoveredOhlc ?? (candles.length ? candles[candles.length - 1] : null);
  const latestEma9 = indicators.ema9.length
    ? indicators.ema9[indicators.ema9.length - 1].value
    : null;
  const latestEma21 = indicators.ema21.length
    ? indicators.ema21[indicators.ema21.length - 1].value
    : null;
  const latestVwap = indicators.vwap.length
    ? indicators.vwap[indicators.vwap.length - 1].value
    : null;
  const latestRsi = indicators.rsi.length ? indicators.rsi[indicators.rsi.length - 1].value : null;

  const isOptionContract = Boolean(
    target &&
      (target.exch === 'NFO' ||
        target.exch === 'BFO' ||
        (target.exch === 'MCX' && !SPOT_TOKENS.has(`${target.exch}|${target.token}`))),
  );
  const canvasHeightClass = expanded
    ? 'min-h-[520px]'
    : tallMode
      ? 'min-h-[380px] xl:min-h-[450px]'
      : 'min-h-[320px] xl:min-h-[410px]';

  return (
    <section
      aria-label="Live Trading Chart"
      className="flex flex-col h-full bg-white dark:bg-[#0F1520] border border-slate-200/90 dark:border-slate-800/90 rounded-lg overflow-hidden"
    >
      {/* Row 1: Collapsible Header, Live LTP, Timeframes, Quick Paper Trade */}
      <div
        className={`px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 ${
          !collapsed ? 'border-b border-slate-200/80 dark:border-slate-800/80' : ''
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          {onToggleCollapse && (
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-expanded={!collapsed}
              aria-label={collapsed ? 'Expand Live Chart' : 'Collapse Live Chart'}
              className="p-1 -ml-1 rounded text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
            >
              {collapsed ? (
                <ChevronRight className="w-4 h-4" />
              ) : (
                <ChevronDown className="w-4 h-4" />
              )}
            </button>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onToggleCollapse}
                disabled={!onToggleCollapse}
                className="font-display text-sm font-bold tracking-tight text-slate-900 dark:text-slate-100 truncate disabled:cursor-default text-left"
              >
                {target?.tsym || 'Live Chart'}
              </button>
              {latestClose !== null && (
                <span className="font-mono font-bold tabular-nums text-sm text-amber-600 dark:text-amber-400 shrink-0">
                  {latestClose.toFixed(2)}
                </span>
              )}
            </div>
            {!collapsed && target?.subtitle && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                {target.subtitle}
              </p>
            )}
          </div>
        </div>

        {!collapsed && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onQuickTrade && isOptionContract && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onQuickTrade('BUY')}
                className="px-2.5 py-1 text-xs font-semibold rounded bg-emerald-600 hover:bg-emerald-500 text-white transition-colors whitespace-nowrap shrink-0"
              >
                Buy
              </button>
              <button
                type="button"
                onClick={() => onQuickTrade('SELL')}
                className="px-2.5 py-1 text-xs font-semibold rounded bg-rose-600 hover:bg-rose-500 text-white transition-colors whitespace-nowrap shrink-0"
              >
                Sell
              </button>
            </div>
          )}

          <div className="flex items-center p-0.5 bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 rounded-md">
            {INTERVALS.map((tf) => (
              <button
                key={tf.value}
                type="button"
                onClick={() => onIntervalChange(tf.value)}
                title={`Switch chart timeframe to ${tf.label}`}
                className={`px-2 py-1 text-xs font-semibold rounded whitespace-nowrap shrink-0 transition-colors ${
                  interval === tf.value
                    ? 'bg-slate-900 text-white dark:bg-sky-600 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {tf.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onResetToSpot}
            title="Switch chart back to Index Spot"
            className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800/80 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Spot</span>
          </button>

          <button
            type="button"
            onClick={() => setExpanded((e) => !e)}
            title={expanded ? 'Compact chart height' : 'Expand chart height'}
            aria-label={expanded ? 'Compact chart height' : 'Expand chart height'}
            className="p-1.5 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 border border-slate-200 dark:border-slate-800 rounded-md transition-colors"
          >
            {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
          </div>
        )}
      </div>

      {!collapsed && (
        <>
          {/* Row 2: Chart Style & Technical Indicator Controls */}
          <div className="px-3.5 py-1.5 border-b border-slate-200/80 dark:border-slate-800/80 bg-slate-50/70 dark:bg-[#0B0F17]/60 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Style Switcher */}
          <div className="flex items-center p-0.5 bg-white dark:bg-[#0F1520] border border-slate-200 dark:border-slate-800 rounded">
            {(
              [
                { id: 'candles', label: 'Candles' },
                { id: 'heikin', label: 'HA' },
                { id: 'area', label: 'Area' },
              ] as const
            ).map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setChartStyle(s.id)}
                className={`px-2 py-0.5 font-medium rounded-xs whitespace-nowrap transition-colors ${
                  chartStyle === s.id
                    ? 'bg-slate-900 dark:bg-slate-700 text-white'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>

          {/* Overlay Toggles */}
          <button
            type="button"
            onClick={() => setShowEma((v) => !v)}
            className={`px-2 py-0.5 font-medium rounded border transition-colors whitespace-nowrap ${
              showEma
                ? 'border-sky-500/60 bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300'
                : 'border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400'
            }`}
          >
            EMA 9/21
          </button>
          <button
            type="button"
            onClick={() => setShowVwap((v) => !v)}
            className={`px-2 py-0.5 font-medium rounded border transition-colors whitespace-nowrap ${
              showVwap
                ? 'border-purple-500/60 bg-purple-50 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300'
                : 'border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400'
            }`}
          >
            VWAP
          </button>
          <button
            type="button"
            onClick={() => setShowBb((v) => !v)}
            className={`px-2 py-0.5 font-medium rounded border transition-colors whitespace-nowrap ${
              showBb
                ? 'border-slate-500/70 bg-slate-200/70 dark:bg-slate-800 text-slate-800 dark:text-slate-200'
                : 'border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400'
            }`}
          >
            BB(20)
          </button>
          {supportResistance && (
            <button
              type="button"
              onClick={() => setShowSr((v) => !v)}
              title="Toggle verified Multi-Timeframe Support & Resistance levels on Spot chart"
              className={`px-2 py-0.5 font-medium rounded border transition-colors whitespace-nowrap ${
                showSr
                  ? 'border-amber-500/60 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                  : 'border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400'
              }`}
            >
              S&amp;R MTF
            </button>
          )}
        </div>

        {/* Lower Oscillator Selector */}
        <div className="flex items-center p-0.5 bg-white dark:bg-[#0F1520] border border-slate-200 dark:border-slate-800 rounded">
          {(
            [
              { id: 'off', label: 'No Osc' },
              { id: 'rsi', label: 'RSI 14' },
              { id: 'macd', label: 'MACD' },
            ] as const
          ).map((o) => (
            <button
              key={o.id}
              type="button"
              onClick={() => setOscMode(o.id)}
              className={`px-2 py-0.5 font-medium rounded-xs whitespace-nowrap transition-colors ${
                oscMode === o.id
                  ? 'bg-slate-900 dark:bg-slate-700 text-white'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>

      {/* Row 3: Live OHLC + Active Indicator Values */}
      <div className="px-3.5 py-1.5 border-b border-slate-200/70 dark:border-slate-800/70 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
        {displayOhlc ? (
          <>
            <span>
              O <strong className="text-slate-800 dark:text-slate-200">{displayOhlc.open.toFixed(2)}</strong>
            </span>
            <span>
              H <strong className="text-emerald-600 dark:text-emerald-400">{displayOhlc.high.toFixed(2)}</strong>
            </span>
            <span>
              L <strong className="text-rose-600 dark:text-rose-400">{displayOhlc.low.toFixed(2)}</strong>
            </span>
            <span>
              C <strong className="text-slate-800 dark:text-slate-200">{displayOhlc.close.toFixed(2)}</strong>
            </span>
          </>
        ) : (
          <span>Hover chart for OHLC</span>
        )}
        {showEma && latestEma9 !== null && (
          <span className="text-sky-600 dark:text-sky-400">E9 {latestEma9.toFixed(1)}</span>
        )}
        {showEma && latestEma21 !== null && (
          <span className="text-amber-600 dark:text-amber-400">E21 {latestEma21.toFixed(1)}</span>
        )}
        {showVwap && latestVwap !== null && (
          <span className="text-purple-600 dark:text-purple-400">VWAP {latestVwap.toFixed(1)}</span>
        )}
        {oscMode === 'rsi' && latestRsi !== null && (
          <span
            className={
              latestRsi >= 70
                ? 'text-rose-600 dark:text-rose-400'
                : latestRsi <= 30
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-sky-600 dark:text-sky-400'
            }
          >
            RSI {latestRsi.toFixed(1)}
          </span>
        )}
      </div>

      {/* Main TradingView Canvas */}
      <div className={`relative flex-1 ${canvasHeightClass}`}>
        <div ref={mainContainerRef} className="w-full h-full" />
        {loading && (
          <div className="absolute inset-0 bg-white/70 dark:bg-[#0F1520]/80 flex items-center justify-center">
            <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
              Loading {interval}m candles...
            </span>
          </div>
        )}
      </div>

      {/* Synchronized Lower Oscillator Pane */}
      {oscMode !== 'off' && (
        <div className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1520]">
          <div className="px-3.5 py-1 flex items-center justify-between text-[10px] font-mono text-slate-500 dark:text-slate-400 border-b border-slate-200/60 dark:border-slate-800/60">
            <span>{oscMode === 'rsi' ? 'RSI (14)' : 'MACD (12, 26, 9)'}</span>
            {oscMode === 'rsi' && latestRsi !== null && <span>{latestRsi.toFixed(2)}</span>}
          </div>
          <div ref={oscContainerRef} className="w-full h-[126px]" />
        </div>
      )}
        </>
      )}
    </section>
  );
}
