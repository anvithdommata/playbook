import React, { Component, type ReactNode, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import NumberFlow from '@number-flow/react';
import { motionOff, onMotionChange } from './motion-prefs';
import { LineChart } from './vendor/bklit/charts/line-chart';
import { Line } from './vendor/bklit/charts/line';
import { BarChart } from './vendor/bklit/charts/bar-chart';
import { Bar } from './vendor/bklit/charts/bar';
import { Grid } from './vendor/bklit/charts/grid';
import { XAxis } from './vendor/bklit/charts/x-axis';
import { BarXAxis } from './vendor/bklit/charts/bar-x-axis';
import { ChartTooltip } from './vendor/bklit/charts/tooltip';
import { ChartLegendHoverProvider, useChartLegendHover } from './vendor/bklit/charts/chart-legend-hover';
import { RadarChart } from './vendor/bklit/charts/radar-chart';
import { RadarGrid } from './vendor/bklit/charts/radar-grid';
import { RadarAxis } from './vendor/bklit/charts/radar-axis';
import { RadarLabels } from './vendor/bklit/charts/radar-labels';
import { RadarArea } from './vendor/bklit/charts/radar-area';

type Point = { label: string; model?: number | null; baseline?: number | null; date?: string };
type Labels = { model: string; baseline: string; context: string };
const defaultLabels: Labels = { model: 'Your model', baseline: 'Sample host', context: 'PPR projected points · illustrative context' };
const colors = { model: 'var(--chart-line-primary)', baseline: 'var(--chart-line-secondary)' };
const HOUSE_EASE = [0.22, 1, 0.36, 1] as const;

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function formatCellValue(v: unknown): string {
  return isFiniteNum(v) ? v.toFixed(1) : 'Not supplied';
}

/** Synchronously seeded reduced-motion / data-motion="off" hook for React chart islands. */
function useMotionOff(): boolean {
  const [off, setOff] = useState<boolean>(() => motionOff());
  useEffect(() => {
    setOff(motionOff());
    return onMotionChange(setOff);
  }, []);
  return off;
}

function TooltipContent({
  point,
  labels,
  off,
}: {
  point: Record<string, unknown>;
  labels: Labels;
  off: boolean;
}) {
  const modelVal = isFiniteNum(point.model) ? point.model : NaN;
  const baseVal = isFiniteNum(point.baseline) ? point.baseline : NaN;
  const fmt = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
  return (
    <div className="gl-chart-tooltip">
      <strong>{String(point.label)}</strong>
      <div>
        <i style={{ background: colors.model }} />
        {labels.model}{' '}
        <b>
          {off || !Number.isFinite(modelVal) ? (
            Number.isFinite(modelVal) ? modelVal.toFixed(1) : 'Not supplied'
          ) : (
            <NumberFlow value={modelVal} format={fmt} />
          )}
        </b>
      </div>
      {labels.baseline ? (
        <div>
          <i style={{ background: colors.baseline }} />
          {labels.baseline}{' '}
          <b>
            {off || !Number.isFinite(baseVal) ? (
              Number.isFinite(baseVal) ? baseVal.toFixed(1) : 'Not supplied'
            ) : (
              <NumberFlow value={baseVal} format={fmt} />
            )}
          </b>
        </div>
      ) : null}
      <small>{labels.context}</small>
    </div>
  );
}

/** Interactive monochrome legend: hovering or focusing a series smoothly dims sibling series. */
function SeriesLegend({ items }: { items: { label: string; color: string }[] }) {
  const { hoveredIndex, setHoveredIndex } = useChartLegendHover();
  return (
    <div className="chart-series-key">
      {items.map((item, idx) => (
        <button
          type="button"
          key={item.label}
          className="chart-series-btn"
          onMouseEnter={() => setHoveredIndex(idx)}
          onMouseLeave={() => setHoveredIndex(null)}
          onFocus={() => setHoveredIndex(idx)}
          onBlur={() => setHoveredIndex(null)}
          style={{
            opacity: hoveredIndex !== null && hoveredIndex !== idx ? 0.38 : 1,
            cursor: 'pointer',
          }}
        >
          <i style={{ background: item.color }} />
          {item.label}
        </button>
      ))}
    </div>
  );
}

// An empty baseline label means a single series: no second bar, legend entry or table column.
function Graphic({
  type,
  points,
  labels,
  status = 'ready',
}: {
  type: string;
  points: Point[];
  labels: Labels;
  status?: 'loading' | 'ready';
}) {
  const off = useMotionOff();
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const single = !labels.baseline;
  const hasBaselineValues = !single && points.some((p) => isFiniteNum(p.baseline));
  const plottedPoints = points
    .filter((p) =>
      type === 'line'
        ? isFiniteNum(p.model) && (!hasBaselineValues || isFiniteNum(p.baseline))
        : isFiniteNum(p.model) || (!single && isFiniteNum(p.baseline))
    )
    .map((p) => ({
      ...p,
      model: isFiniteNum(p.model) ? p.model : undefined,
      baseline: isFiniteNum(p.baseline) ? p.baseline : undefined,
    }));
  const duration = off ? 0 : 620;
  const enterTransition = off
    ? { duration: 0 }
    : { type: 'tween' as const, duration: 0.62, ease: HOUSE_EASE };
  const margin = { top: 20, right: 24, bottom: 44, left: 22 };
  const legendItems = single
    ? [{ label: labels.model, color: colors.model }]
    : [
        { label: labels.model, color: colors.model },
        { label: labels.baseline, color: colors.baseline },
      ];
  const tooltip = (
    <ChartTooltip
      showDatePill={type === 'line'}
      dateLabels={plottedPoints.map((p) => p.label)}
      content={({ point }) => <TooltipContent point={point} labels={labels} off={off} />}
      dotVariant="ring"
      dotSize={4}
      damping={off ? 0 : 22}
    />
  );

  return (
    <MotionConfig reducedMotion={off ? 'always' : 'user'}>
      <ChartLegendHoverProvider hoveredIndex={hoveredIndex} onHoverChange={setHoveredIndex}>
        <SeriesLegend items={legendItems} />
        <div className="gl-chart-visual" aria-hidden="true">
          {plottedPoints.length === 0 ? (
            <p className="gl-chart-context">No supplied numeric values to plot.</p>
          ) : type === 'line' ? (
            <LineChart
              data={plottedPoints}
              xDataKey="date"
              aspectRatio="auto"
              style={{ height: '100%' }}
              margin={margin}
              animationDuration={duration}
              enterTransition={enterTransition}
              status={status}
              loadingLabel={status === 'loading' ? 'Loading series…' : undefined}
              yDomainTween={!off}
            >
              <Grid horizontal fadeHorizontal strokeDasharray="3 6" numTicksRows={4} />
              {!hasBaselineValues ? null : (
                <Line
                  dataKey="baseline"
                  stroke={colors.baseline}
                  strokeWidth={2}
                  animate={!off}
                  loadingStyle="sweep"
                />
              )}
              <Line
                dataKey="model"
                stroke={colors.model}
                strokeWidth={2.8}
                animate={!off}
                loadingStyle="sweep"
              />
              <XAxis labels={plottedPoints.map((p) => p.label)} numTicks={4} />
              {tooltip}
            </LineChart>
          ) : (
            <BarChart
              data={plottedPoints}
              xDataKey="label"
              aspectRatio="auto"
              className="gl-bar-chart"
              margin={margin}
              barGap={0.35}
              animationDuration={duration}
              enterTransition={enterTransition}
              status={status}
            >
              <Grid horizontal fadeHorizontal strokeDasharray="3 6" numTicksRows={4} />
              <Bar
                dataKey="model"
                fill={colors.model}
                animate={!off}
                lineCap={4}
                groupGap={6}
                showValue
                valueLabelFormatter={(v) => (Number.isFinite(v) ? v.toFixed(1) : '')}
                valueLabelOrientation="horizontal"
                valueLabelPosition="top"
                valueLabelColor="var(--fg)"
              />
              {!hasBaselineValues ? null : (
                <Bar
                  dataKey="baseline"
                  fill={colors.baseline}
                  animate={!off}
                  lineCap={4}
                  groupGap={6}
                />
              )}
              <BarXAxis maxLabels={6} />
              {tooltip}
            </BarChart>
          )}
        </div>
        <details className="gl-chart-data">
          <summary>
            View chart values <span>↓</span>
          </summary>
          <div className="table-scroll">
            <table>
              <caption className="sr-only">{labels.context}</caption>
              <thead>
                <tr>
                  <th scope="col">{type === 'line' ? 'Sample week' : 'Group'}</th>
                  <th scope="col" className="number">
                    {labels.model}
                  </th>
                  {single ? null : (
                    <th scope="col" className="number">
                      {labels.baseline}
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {points.map((p) => (
                  <tr key={p.label}>
                    <th scope="row">{p.label}</th>
                    <td className="number">{formatCellValue(p.model)}</td>
                    {single ? null : <td className="number">{formatCellValue(p.baseline)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </ChartLegendHoverProvider>
    </MotionConfig>
  );
}

// Radar (spider) chart: each metric is scaled 0–100 against the best value shown, so stats with
// different units sit on one shape. The table under it keeps the real numbers.
type RadarSpec = {
  metrics: { key: string; label: string }[];
  series: { label: string; values: Record<string, number>; raw: Record<string, string> }[];
  context?: string;
};

function RadarGraphic({ spec }: { spec: RadarSpec }) {
  const off = useMotionOff();
  const palette = [
    'var(--chart-line-primary)',
    'var(--chart-line-secondary)',
    'var(--chart-line-tertiary, var(--mut))',
  ];
  const data = spec.series.map((s, i) => ({
    label: s.label,
    color: palette[i % palette.length],
    values: s.values,
  }));
  return (
    <MotionConfig reducedMotion={off ? 'always' : 'user'}>
      <div className="chart-series-key">
        {spec.series.map((s, i) => (
          <span key={s.label}>
            <i style={{ background: palette[i % palette.length] }} />
            {s.label}
          </span>
        ))}
      </div>
      <div className="gl-chart-visual gl-radar-visual" aria-hidden="true">
        <RadarChart data={data} metrics={spec.metrics} size={300} levels={4} margin={46} animate={!off}>
          <RadarGrid />
          <RadarAxis />
          <RadarLabels fontSize={11} />
          {data.map((_, i) => (
            <RadarArea key={i} index={i} showPoints showStroke />
          ))}
        </RadarChart>
      </div>
      <details className="gl-chart-data">
        <summary>
          View chart values <span>↓</span>
        </summary>
        <div className="table-scroll">
          <table>
            <caption className="sr-only">{spec.context || 'Player comparison'}</caption>
            <thead>
              <tr>
                <th scope="col">Metric</th>
                {spec.series.map((s) => (
                  <th scope="col" className="number" key={s.label}>
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {spec.metrics.map((m) => (
                <tr key={m.key}>
                  <th scope="row">{m.label}</th>
                  {spec.series.map((s) => (
                    <td className="number" key={s.label}>
                      {s.raw[m.key] ?? '—'}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {spec.context ? <p className="gl-chart-context">{spec.context}</p> : null}
      </details>
    </MotionConfig>
  );
}

class ChartBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <p className="gl-chart-error">
        Chart unavailable. Player forecasts remain available in the research table.
      </p>
    ) : (
      this.props.children
    );
  }
}

const roots = new Map<HTMLElement, Root>();
function mountCharts() {
  for (const [node, root] of roots) {
    if (!node.isConnected) {
      root.unmount();
      roots.delete(node);
    }
  }
  for (const node of document.querySelectorAll<HTMLElement>('[data-bklit-chart]')) {
    if (roots.has(node)) continue;
    const root = createRoot(node);
    roots.set(node, root);
    if (node.dataset.bklitChart === 'radar') {
      root.render(
        <ChartBoundary>
          <RadarGraphic spec={JSON.parse(node.dataset.values || '{}') as RadarSpec} />
        </ChartBoundary>
      );
      continue;
    }
    const points = (JSON.parse(node.dataset.values || '[]') as Point[]).map((p) =>
      typeof p.date === 'string' ? { ...p, date: new Date(p.date) as unknown as string } : p
    );
    const labels = { ...defaultLabels, ...JSON.parse(node.dataset.labels || '{}') } as Labels;
    const status = node.dataset.status === 'loading' ? 'loading' : 'ready';
    root.render(
      <ChartBoundary>
        <Graphic
          type={node.dataset.bklitChart || 'bars'}
          points={points}
          labels={labels}
          status={status}
        />
      </ChartBoundary>
    );
  }
}
document.addEventListener('gridiron:render', mountCharts);
document.addEventListener('gridiron:platform-mounted', mountCharts);
document.addEventListener('playbook:after-render', mountCharts);
document.addEventListener('gridiron:overlay', mountCharts);
mountCharts();
