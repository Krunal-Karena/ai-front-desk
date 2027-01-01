"use client";

import { useState } from "react";
import { formatUsd } from "@/lib/metrics/format";
import { niceMax } from "@/lib/metrics/summary";

/**
 * Small hand-made charts for the metrics page (no chart library: two simple forms don't
 * justify a dependency). One series each, so no legend. Bars use categorical slot 1 (blue),
 * stepped for dark mode. Every value is also in the page's table view, so hover only adds.
 */

const BAR = "fill-[#257de0] dark:fill-[#338ced]";
const BAR_BG = "bg-[#257de0] dark:bg-[#338ced]";

const WIDTH = 640;
const HEIGHT = 180;
const PAD = { top: 8, right: 8, bottom: 22, left: 52 };

/** "2027-01-01" → "Jan 1". Day keys are already local dates, so format them in UTC. */
function shortDay(day: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${day}T00:00:00Z`));
}

/** A bar with 4px rounded top corners, square at the baseline. */
function barPath(x: number, y: number, w: number, h: number): string {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}

/** Cost per day: one vertical bar per local day, with a tooltip on hover or keyboard focus. */
export function CostPerDayChart({ points }: { points: { day: string; value: number }[] }) {
  const [active, setActive] = useState<number | null>(null);
  const max = niceMax(Math.max(...points.map((p) => p.value)));
  const plotW = WIDTH - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const slot = plotW / points.length;
  const gap = Math.max(2, slot * 0.2); // at least a 2px surface gap between bars
  const y = (value: number) => PAD.top + plotH - (value / max) * plotH;
  // Label every day for a week, about every fifth day for a month.
  const labelEvery = points.length <= 10 ? 1 : Math.ceil(points.length / 6);
  const activePoint = active === null ? null : points[active];

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="w-full"
        role="img"
        aria-label="Cost per day; the exact values are in the table below"
        onPointerLeave={() => setActive(null)}
      >
        {[0, 0.5, 1].map((t) => (
          <g key={t}>
            <line
              x1={PAD.left}
              x2={WIDTH - PAD.right}
              y1={y(max * t)}
              y2={y(max * t)}
              className="stroke-zinc-200 dark:stroke-zinc-800"
              strokeWidth={1}
            />
            <text
              x={PAD.left - 6}
              y={y(max * t) + 4}
              textAnchor="end"
              className="fill-zinc-500 text-[11px]"
            >
              {formatUsd(max * t)}
            </text>
          </g>
        ))}
        {points.map((point, i) => {
          const x = PAD.left + i * slot;
          const h = (point.value / max) * plotH;
          return (
            <g
              key={point.day}
              tabIndex={0}
              aria-label={`${shortDay(point.day)}: ${formatUsd(point.value)}`}
              onPointerEnter={() => setActive(i)}
              onFocus={() => setActive(i)}
              onBlur={() => setActive(null)}
              className="outline-none"
            >
              {/* The hit target is the whole column, not just the painted bar. */}
              <rect x={x} y={PAD.top} width={slot} height={plotH} fill="transparent" />
              {h > 0 && (
                <path
                  d={barPath(x + gap / 2, y(point.value), slot - gap, h)}
                  className={`${BAR} ${active === i ? "opacity-80" : ""}`}
                />
              )}
              {i % labelEvery === 0 && (
                <text
                  x={x + slot / 2}
                  y={HEIGHT - 6}
                  textAnchor="middle"
                  className="fill-zinc-500 text-[11px]"
                >
                  {shortDay(point.day)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {activePoint && active !== null && (
        <div
          role="status"
          className="pointer-events-none absolute top-0 rounded-md border border-zinc-200 bg-white px-2 py-1 text-xs shadow-sm dark:border-zinc-700 dark:bg-zinc-900"
          style={{
            left: `${((PAD.left + (active + 0.5) * slot) / WIDTH) * 100}%`,
            transform: "translateX(-50%)",
          }}
        >
          <span className="font-semibold tabular-nums">{formatUsd(activePoint.value)}</span>{" "}
          <span className="text-zinc-500">{shortDay(activePoint.day)}</span>
        </div>
      )}
    </div>
  );
}

/** Tool usage: one horizontal bar per tool, labeled with its count and failures. */
export function ToolUsageChart({
  tools,
}: {
  tools: { name: string; calls: number; failed: number }[];
}) {
  const max = Math.max(...tools.map((tool) => tool.calls));
  return (
    <ul className="flex flex-col gap-2 text-sm">
      {tools.map((tool) => (
        <li key={tool.name} className="grid grid-cols-[11rem_1fr] items-center gap-3">
          <span className="truncate font-mono text-xs">{tool.name}</span>
          <span className="flex items-center gap-2">
            <span
              className={`h-3 rounded-r ${BAR_BG}`}
              style={{ width: `${(tool.calls / max) * 75}%` }}
            />
            <span className="text-xs whitespace-nowrap tabular-nums">
              {tool.calls}
              {tool.failed > 0 && <span className="text-zinc-500"> · {tool.failed} failed</span>}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}
