import type { Store } from "./model.ts";
import { getEnvironmentRelease, requestEnvironmentRelease } from "./environment-release.ts";
import { observeUntil, type ObserveOptions } from "./sdk-observer.ts";

/** Offline SDK facade model; transport ownership is local, release belongs to the control plane. */
export function sdkEnvironment(read: () => Store, write: (s: Store) => void, project: string, id: string) {
  let closed = false;
  function getRelease() {
    const result = getEnvironmentRelease(read(), project, id);
    if (!result) throw new Error("Release receipt not found / 释放回执不存在");
    return result;
  }
  function kill() {
    const s = read(), box = s.instances.find(i => i.id === id && i.project === project);
    if (!box) throw new Error("Sandbox not found in this project / 当前项目中不存在此沙箱");
    const result = requestEnvironmentRelease(s, box, "terminate");
    write(result.store);
    const receipt = result.receipt ?? getRelease();
    return {...receipt,wait:(opts?:ObserveOptions) => observeUntil(
      () => receipt.state === "confirmed" ? receipt : getRelease(), r => r.state === "confirmed", opts)};
  }
  function close() { closed = true; }
  return {
    get closed() { return closed; }, close, kill, getRelease,
    destroy() { try { return kill(); } finally { close(); } },
  };
}
