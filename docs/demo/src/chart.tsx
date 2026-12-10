import { useEffect, useRef, useState } from "react";
import { Activity } from "lucide-react";
export interface TrendResource {
  id: string;
  name: string;
  samples: { at: number; cpu: number | null; memory: number | null; disk: number | null }[];
}
import { metrics } from "./model";
import { metricName, Panel, Pick, time, useWords } from "./ui";

const colors = { cpu: "#9cacff", memory: "#56dacb", disk: "#f5c176" };
export function Trend({
  resources,
  selected,
  select,
  clock,
  windows = [30, 15],
}: {
  resources: Pick<TrendResource, "id" | "name">[];
  selected: TrendResource;
  select: (id: string) => void;
  clock: number;
  windows?: number[];
}) {
  const t = useWords();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [minutes, setMinutes] = useState("30");
  const [point, setPoint] = useState<number | null>(null);
  const samples = selected.samples.filter((s) => s.at >= clock - Number(minutes) * 60_000);
  const active = point === null ? samples.at(-1) : samples[Math.min(samples.length - 1, point)];
  function position(at: number) {
    return 1 - (clock - at) / (Number(minutes) * 60_000);
  }
  useEffect(() => {
    const node = canvas.current;
    if (!node) return;
    const draw = () => {
      const width = node.clientWidth,
        height = node.clientHeight,
        scale = window.devicePixelRatio || 1;
      const ctx = node.getContext("2d");
      if (!ctx || !width || !height) return;
      node.width = width * scale;
      node.height = height * scale;
      ctx.scale(scale, scale);
      const l = 28,
        r = width - 9,
        top = 9,
        bottom = height - 22;
      const x = (at: number) => l + position(at) * (r - l);
      const y = (v: number) => bottom - (v / 100) * (bottom - top);
      ctx.lineWidth = 1;
      ctx.font = "10px Consolas, monospace";
      ctx.strokeStyle = "#395075";
      ctx.fillStyle = "#bccae5";
      for (const n of [0, 25, 50, 75, 100]) {
        ctx.beginPath();
        ctx.setLineDash([2, 5]);
        ctx.moveTo(l, y(n));
        ctx.lineTo(r, y(n));
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.textAlign = "right";
        ctx.fillText(String(n), l - 6, y(n) + 3);
      }
      for (let i = 0; i <= 3; i++) {
        const stamp = clock - (1 - i / 3) * Number(minutes) * 60_000;
        ctx.textAlign = i === 0 ? "left" : i === 3 ? "right" : "center";
        ctx.fillText(time(stamp).slice(0, 5), x(stamp), height - 3);
      }
      for (const metric of metrics) {
        ctx.beginPath();
        let gap = true;
        for (const sample of samples) {
          const value = sample[metric];
          if (value === null) {
            gap = true;
            continue;
          }
          if (gap) ctx.moveTo(x(sample.at), y(value));
          else ctx.lineTo(x(sample.at), y(value));
          gap = false;
        }
        ctx.strokeStyle = colors[metric];
        ctx.lineWidth = metric === "cpu" ? 2.7 : 2;
        ctx.lineJoin = "round";
        ctx.stroke();
        if (metric === "cpu" && samples.length > 1 && samples.every((s) => s.cpu !== null)) {
          ctx.lineTo(x(samples.at(-1)!.at), bottom);
          ctx.lineTo(x(samples[0].at), bottom);
          ctx.closePath();
          const shade = ctx.createLinearGradient(0, top, 0, bottom);
          shade.addColorStop(0, "#7995ff58");
          shade.addColorStop(1, "#7995ff00");
          ctx.fillStyle = shade;
          ctx.fill();
        }
        if (active && active[metric] !== null) {
          ctx.beginPath();
          ctx.arc(x(active.at), y(active[metric]), 3, 0, Math.PI * 2);
          ctx.fillStyle = colors[metric];
          ctx.fill();
        }
      }
    };
    const resize = new ResizeObserver(draw);
    resize.observe(node);
    draw();
    return () => resize.disconnect();
  }, [selected, minutes, clock, point]);
  return (
    <Panel className="sb-trend">
      <div className="sb-cardhead">
        <h2>
          <Activity size={19} />
          {t("资源利用率", "Resource utilization")}
        </h2>
        <Pick
          label={t("趋势时间范围", "Trend range")}
          value={minutes}
          change={(v) => {
            setMinutes(v);
            setPoint(null);
          }}
          options={windows.map((n) => [String(n), t(`近 ${n} 分钟`, `Last ${n} min`)])}
        />
      </div>
      <div className="sb-trend-source">
        <Pick
          label={t("趋势资源", "Chart resource")}
          value={selected.id}
          change={(v) => {
            select(v);
            setPoint(null);
          }}
          options={resources.map((r) => [r.id, r.name])}
        />
        <span>{active ? time(active.at) : "—"}</span>
      </div>
      {samples.length ? (
        <canvas
          ref={canvas}
          tabIndex={0}
          aria-label={t(
            "利用率历史，左右箭头选择样本",
            "Utilization history, use arrow keys to select a sample",
          )}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              setPoint(
                Math.max(
                  0,
                  Math.min(
                    samples.length - 1,
                    (point ?? samples.length - 1) + (e.key === "ArrowLeft" ? -1 : 1),
                  ),
                ),
              );
            }
          }}
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const target =
              clock -
              (1 - Math.max(0, Math.min(1, (e.clientX - rect.left - 28) / Math.max(1, rect.width - 37)))) *
                Number(minutes) *
                60_000;
            setPoint(
              samples.reduce(
                (best, s, i) => (Math.abs(s.at - target) < Math.abs(samples[best].at - target) ? i : best),
                0,
              ),
            );
          }}
          onPointerLeave={() => setPoint(null)}
        />
      ) : (
        <p className="sb-chart-empty">
          {t("此时间窗没有利用率样本", "No utilization samples in this window")}
        </p>
      )}
      <div className="sb-legend">
        {metrics.map((m) => (
          <span key={m}>
            <i style={{ background: colors[m] }} />
            {metricName(m, t)} <b>{active?.[m] != null ? Math.round(active[m]) + "%" : "—"}</b>
          </span>
        ))}
      </div>
    </Panel>
  );
}
