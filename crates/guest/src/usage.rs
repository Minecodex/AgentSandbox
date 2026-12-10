use anyhow::Result;
use serde_json::{Value, json};
#[cfg(target_os = "linux")]
pub fn sample(scope: &str) -> Result<Value> {
    use std::{ffi::CString, fs, os::unix::ffi::OsStrExt};
    let read = |name: &str| fs::read_to_string(name).ok();
    let mem = read("/proc/meminfo").unwrap_or_default();
    let memory = |key: &str| {
        mem.lines()
            .find(|l| l.starts_with(key))
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|n| n.parse::<u64>().ok())
            .map(|v| v * 1024)
    };
    let procstat = read("/proc/stat").unwrap_or_default();
    let ticks: Vec<u64> = procstat
        .lines()
        .next()
        .unwrap_or("")
        .split_whitespace()
        .skip(1)
        .take(8)
        .filter_map(|v| v.parse().ok())
        .collect();
    let idle = ticks.get(3).copied().unwrap_or(0) + ticks.get(4).copied().unwrap_or(0);
    let (container, cpu_usec, ram, ram_limit) = if scope == "container" {
        let cpu = read("/sys/fs/cgroup/cpu.stat").and_then(|v| {
            v.lines().find_map(|l| {
                l.strip_prefix("usage_usec ")
                    .and_then(|n| n.parse::<u64>().ok())
            })
        });
        let number = |file: &str| read(file).and_then(|s| s.trim().parse::<u64>().ok());
        (
            true,
            cpu,
            number("/sys/fs/cgroup/memory.current"),
            number("/sys/fs/cgroup/memory.max"),
        )
    } else {
        (
            false,
            None,
            memory("MemTotal:")
                .zip(memory("MemAvailable:"))
                .map(|(t, a)| t.saturating_sub(a)),
            memory("MemTotal:"),
        )
    };
    let path = CString::new(crate::workspace().as_os_str().as_bytes())?;
    let mut stat = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    let disk = if unsafe { libc::statvfs(path.as_ptr(), stat.as_mut_ptr()) } == 0 {
        let v = unsafe { stat.assume_init() };
        Some(
            json!({"scope":"workspace_filesystem","total_bytes":v.f_blocks*v.f_frsize,"used_bytes":(v.f_blocks-v.f_bfree)*v.f_frsize}),
        )
    } else {
        None
    };
    Ok(
        json!({"scope":scope,"cpu_usage_usec":cpu_usec,"cpu_total_ticks":(!container&&!ticks.is_empty()).then_some(ticks.iter().sum::<u64>()),"cpu_idle_ticks":(!container&&!ticks.is_empty()).then_some(idle),"memory_used_bytes":ram,"memory_total_bytes":ram_limit,"disk":disk}),
    )
}
#[cfg(windows)]
pub fn sample(_scope: &str) -> Result<Value> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::{
        Foundation::FILETIME,
        Storage::FileSystem::GetDiskFreeSpaceExW,
        System::{
            SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX},
            Threading::GetSystemTimes,
        },
    };
    let mut m: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
    m.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
    let memory_ok = unsafe { GlobalMemoryStatusEx(&mut m) } != 0;
    let (mut i, mut k, mut u): (FILETIME, FILETIME, FILETIME) = unsafe { std::mem::zeroed() };
    let clock_ok = unsafe { GetSystemTimes(&mut i, &mut k, &mut u) } != 0;
    let ticks = |t: FILETIME| (u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime);
    let path: Vec<_> = crate::workspace()
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    let (mut total, mut free) = (0, 0);
    let disk_ok =
        unsafe { GetDiskFreeSpaceExW(path.as_ptr(), std::ptr::null_mut(), &mut total, &mut free) }
            != 0;
    Ok(
        json!({"scope":"windows_guest","cpu_total_ticks":clock_ok.then_some(ticks(k)+ticks(u)),"cpu_idle_ticks":clock_ok.then_some(ticks(i)),"memory_used_bytes":memory_ok.then_some(m.ullTotalPhys.saturating_sub(m.ullAvailPhys)),"memory_total_bytes":memory_ok.then_some(m.ullTotalPhys),"disk":disk_ok.then(||json!({"scope":"workspace_filesystem","used_bytes":total-free,"total_bytes":total}))}),
    )
}
