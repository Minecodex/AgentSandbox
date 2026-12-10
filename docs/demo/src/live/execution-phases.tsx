import { Timer } from "lucide-react";
import { Panel, duration, useWords } from "../ui";
import type { Operation } from "./api";
export function ExecutionPhases({ operation }: { operation: Operation }) {
  const t=useWords(),timing=operation.timings;
  if (!timing) return null;
  const labels:Record<string,[string,string]>={
    environment_ready:["创建与环境就绪","Create and readiness"],queue_and_dispatch:["排队与派发","Queue and dispatch"],
    command_confirmation:["命令派发至结果确认","Dispatch to confirmed outcome"],output_delivery:["交付文件","Output delivery"],
    evidence_delivery:["证据交付与索引","Evidence delivery and index"],native_execution:["命令实际执行","Native command execution"],
  };
  const largest=Math.max(1,...timing.phases.map((v)=>v.duration_ms||0));
  return <Panel className="asb-phase-panel"><div className="sb-cardhead"><h2><Timer size={17}/>{t("执行阶段耗时","Execution phases")}</h2><b>{timing.total_ms==null?"—":duration(timing.total_ms)}</b></div>
    <div className="asb-phase-body">{timing.phases.map((p)=><div className="asb-phase-row" key={p.name}>
      <span>{p.reused?t("复用已就绪环境","Reused ready environment"):labels[p.name]?t(...labels[p.name]):p.name}<small>{p.clock_domain==="executor"?t("执行器时钟 · 包含在命令确认阶段内","Executor clock · included in command confirmation"):t("平台时钟","Server clock")}</small></span>
      <i><em style={{width:((p.duration_ms||0)/largest*100)+"%"}}/></i><code>{p.duration_ms==null?t(p.state==="unavailable"?"暂无回执":"进行中",p.state==="unavailable"?"Unobserved":"In progress"):duration(p.duration_ms)}</code>
    </div>)}<p className="sb-help">{t("文件与证据交付可以重叠。执行器时间独立计算，各行不相加作为总耗时。","File and evidence delivery can overlap. Native execution uses its own clock; rows are not added to compute total time.")}</p></div>
  </Panel>;
}
