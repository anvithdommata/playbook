import './home-signal';
import './home-particles';
import React, { Component, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MotionConfig, useReducedMotion } from 'motion/react';
import { LineChart } from './vendor/bklit/charts/line-chart';
import { Line } from './vendor/bklit/charts/line';
import { BarChart } from './vendor/bklit/charts/bar-chart';
import { Bar } from './vendor/bklit/charts/bar';
import { Grid } from './vendor/bklit/charts/grid';
import { XAxis } from './vendor/bklit/charts/x-axis';
import { BarXAxis } from './vendor/bklit/charts/bar-x-axis';
import { ChartTooltip } from './vendor/bklit/charts/tooltip';
import './workspace-motion';

type Point = { label: string; model: number; baseline: number; date?: string };
type Labels = { model: string; baseline: string; context: string };
const defaultLabels: Labels = { model: 'Your model', baseline: 'Sample host', context: 'PPR projected points · illustrative context' };
const colors = { model: 'var(--chart-line-primary)', baseline: 'var(--chart-line-secondary)' };

function TooltipContent({ point, labels }: { point: Record<string, unknown>; labels: Labels }) {
  return <div className="gl-chart-tooltip">
    <strong>{String(point.label)}</strong>
    <div><i style={{ background: colors.model }} />{labels.model} <b>{Number(point.model).toFixed(1)}</b></div>
    {labels.baseline ? <div><i style={{ background: colors.baseline }} />{labels.baseline} <b>{Number(point.baseline).toFixed(1)}</b></div> : null}
    <small>{labels.context}</small>
  </div>;
}

// An empty baseline label means a single series: no second bar, legend entry or table column.
function Graphic({ type, points, labels }: { type: string; points: Point[]; labels: Labels }) {
  const reduce = useReducedMotion();
  const single = !labels.baseline;
  const duration = reduce ? 0 : 650;
  const margin = { top: 20, right: 24, bottom: 42, left: 22 };
  const tooltip = <ChartTooltip showDatePill={false} content={({ point }) => <TooltipContent point={point} labels={labels} />} dotVariant="ring" dotSize={4} damping={reduce ? 0 : 20} />;
  return <MotionConfig reducedMotion="user">
    <div className="chart-series-key"><span><i style={{background:colors.model}} />{labels.model}</span>{single ? null : <span><i style={{background:colors.baseline}} />{labels.baseline}</span>}</div>
    <div className="gl-chart-visual" aria-hidden="true">
      {type === 'line' ? <LineChart data={points} xDataKey="date" aspectRatio="auto" style={{ height: '100%' }} margin={margin} animationDuration={duration}>
        <Grid horizontal fadeHorizontal strokeDasharray="3 6" numTicksRows={4} />
        {single ? null : <Line dataKey="baseline" stroke={colors.baseline} strokeWidth={2} animate={!reduce} />}
        <Line dataKey="model" stroke={colors.model} strokeWidth={2.8} animate={!reduce} />
        <XAxis labels={points.map(p => p.label)} numTicks={4} />
        {tooltip}
      </LineChart> : <BarChart data={points} xDataKey="label" aspectRatio="auto" className="gl-bar-chart" margin={margin} barGap={0.35} animationDuration={duration}>
        <Grid horizontal fadeHorizontal strokeDasharray="3 6" numTicksRows={4} />
        <Bar dataKey="model" fill={colors.model} animate={!reduce} lineCap={4} groupGap={6} showValue valueLabelFormatter={v => v.toFixed(1)} valueLabelOrientation="horizontal" valueLabelPosition="top" valueLabelColor="var(--text)" />
        {single ? null : <Bar dataKey="baseline" fill={colors.baseline} animate={!reduce} lineCap={4} groupGap={6} />}
        <BarXAxis maxLabels={6} />
        {tooltip}
      </BarChart>}
    </div>
    <details className="gl-chart-data"><summary>View chart values <span>↓</span></summary><div className="table-scroll"><table><caption className="sr-only">{labels.context}</caption><thead><tr><th scope="col">{type === 'line' ? 'Sample week' : 'Group'}</th><th scope="col" className="number">{labels.model}</th>{single ? null : <th scope="col" className="number">{labels.baseline}</th>}</tr></thead><tbody>{points.map(p => <tr key={p.label}><th scope="row">{p.label}</th><td className="number">{p.model.toFixed(1)}</td>{single ? null : <td className="number">{p.baseline.toFixed(1)}</td>}</tr>)}</tbody></table></div></details>
  </MotionConfig>;
}

class ChartBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <p className="gl-chart-error">Chart unavailable. Player forecasts remain available in the research table.</p> : this.props.children; }
}

const roots = new Map<HTMLElement, Root>();
function mountCharts() {
  for (const [node, root] of roots) if (!node.isConnected) { root.unmount(); roots.delete(node); }
  for (const node of document.querySelectorAll<HTMLElement>('[data-bklit-chart]')) {
    if (roots.has(node)) continue;
    const points = JSON.parse(node.dataset.values || '[]') as Point[];
    const root = createRoot(node);
    roots.set(node, root);
    const labels = {...defaultLabels, ...JSON.parse(node.dataset.labels || '{}')} as Labels;
    root.render(<ChartBoundary><Graphic type={node.dataset.bklitChart || 'bars'} points={points} labels={labels} /></ChartBoundary>);
  }
}
document.addEventListener('gridiron:render', mountCharts);
document.addEventListener('gridiron:platform-mounted', mountCharts);
mountCharts();
