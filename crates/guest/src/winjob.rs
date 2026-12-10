use crate::{fs as safe, process::pump};
use anyhow::{Context, Result, ensure};
use asb_protocol::{Job, now};
use serde_json::{Value, json};
use std::{
    fs::{self, File},
    mem::{size_of, zeroed},
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    path::Path,
    ptr::{null, null_mut},
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::*,
    Security::*,
    System::{JobObjects::*, Pipes::CreatePipe, Threading::*},
};
fn ok(code: i32) -> Result<()> {
    if code == 0 {
        Err(std::io::Error::last_os_error().into())
    } else {
        Ok(())
    }
}
fn wide(v: &str) -> Result<Vec<u16>> {
    ensure!(!v.contains('\0'), "NUL in Windows argument");
    Ok(v.encode_utf16().chain(Some(0)).collect())
}
fn own(h: HANDLE) -> Result<OwnedHandle> {
    ensure!(
        !h.is_null() && h != INVALID_HANDLE_VALUE,
        "invalid Windows handle"
    );
    Ok(unsafe { OwnedHandle::from_raw_handle(h) })
}
fn logon() -> Result<OwnedHandle> {
    let name = wide(
        &std::env::var("ASB_WORK_USER").context("configure a separate guest workload account")?,
    )?;
    let domain = wide(&std::env::var("ASB_WORK_DOMAIN").unwrap_or(".".into()))?;
    let mut data = fs::read(
        std::env::var("ASB_WORK_PASSWORD_FILE")
            .context("configure a protected guest credential file")?,
    )?;
    let mut password = wide(std::str::from_utf8(&data)?.trim_end_matches(['\r', '\n']))?;
    data.fill(0);
    let mut user = null_mut();
    let rc = unsafe {
        LogonUserW(
            name.as_ptr(),
            domain.as_ptr(),
            password.as_ptr(),
            LOGON32_LOGON_BATCH,
            LOGON32_PROVIDER_DEFAULT,
            &mut user,
        )
    };
    password.fill(0);
    ok(rc)?;
    let user = own(user)?;
    let mut imp = null_mut();
    ok(unsafe { DuplicateToken(user.as_raw_handle(), SecurityIdentification, &mut imp) })?;
    let imp = own(imp)?;
    let mut sid = [0usize; 16];
    let mut n = size_of::<[usize; 16]>() as u32;
    ok(unsafe {
        CreateWellKnownSid(
            WinBuiltinAdministratorsSid,
            null_mut(),
            sid.as_mut_ptr().cast(),
            &mut n,
        )
    })?;
    let mut admin = 0;
    ok(unsafe { CheckTokenMembership(imp.as_raw_handle(), sid.as_mut_ptr().cast(), &mut admin) })?;
    ensure!(admin == 0, "workload account must not be an administrator");
    let mut controller = null_mut();
    ok(unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut controller) })?;
    let controller = own(controller)?;
    fn user_info(h: &OwnedHandle) -> Result<Vec<usize>> {
        let mut n = 0;
        unsafe { GetTokenInformation(h.as_raw_handle(), TokenUser, null_mut(), 0, &mut n) };
        ensure!(n > 0, "missing token identity");
        let mut b = vec![0usize; (n as usize).div_ceil(size_of::<usize>())];
        ok(unsafe {
            GetTokenInformation(
                h.as_raw_handle(),
                TokenUser,
                b.as_mut_ptr().cast(),
                n,
                &mut n,
            )
        })?;
        Ok(b)
    }
    let a = user_info(&user)?;
    let b = user_info(&controller)?;
    ensure!(
        unsafe {
            EqualSid(
                (*(a.as_ptr() as *const TOKEN_USER)).User.Sid,
                (*(b.as_ptr() as *const TOKEN_USER)).User.Sid,
            )
        } == 0,
        "workload and supervisor accounts must differ"
    );
    let mut token = null_mut();
    ok(unsafe {
        CreateRestrictedToken(
            user.as_raw_handle(),
            DISABLE_MAX_PRIVILEGE,
            0,
            null(),
            0,
            null(),
            0,
            null(),
            &mut token,
        )
    })?;
    own(token)
}
fn pipe() -> Result<(OwnedHandle, OwnedHandle)> {
    let sa = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: null_mut(),
        bInheritHandle: 1,
    };
    let (mut r, mut w) = (null_mut(), null_mut());
    ok(unsafe { CreatePipe(&mut r, &mut w, &sa, 0) })?;
    Ok((own(r)?, own(w)?))
}
fn quote(arg: &str) -> String {
    let mut s = String::from("\"");
    let mut slashes = 0;
    for ch in arg.chars() {
        if ch == '\\' {
            slashes += 1;
            continue;
        }
        if ch == '"' {
            s.extend(std::iter::repeat_n('\\', slashes * 2 + 1));
            s.push('"');
        } else {
            s.extend(std::iter::repeat_n('\\', slashes));
            s.push(ch);
        }
        slashes = 0;
    }
    s.extend(std::iter::repeat_n('\\', slashes * 2));
    s.push('"');
    s
}
pub fn execute(job: &Job, dir: &Path, workspace: &Path) -> Result<Value> {
    let token = logon()?;
    let group = own(unsafe { CreateJobObjectW(null(), null()) })?;
    let mut limit: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { zeroed() };
    limit.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    ok(unsafe {
        SetInformationJobObject(
            group.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            (&limit as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            size_of_val(&limit) as u32,
        )
    })?;
    let (stdin, w) = pipe()?;
    drop(w);
    let (out, child_out) = pipe()?;
    let (err, child_err) = pipe()?;
    for h in [&out, &err] {
        ok(unsafe { SetHandleInformation(h.as_raw_handle(), HANDLE_FLAG_INHERIT, 0) })?;
    }
    let mut handles = [
        stdin.as_raw_handle(),
        child_out.as_raw_handle(),
        child_err.as_raw_handle(),
    ];
    let mut attr_size = 0;
    unsafe { InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut attr_size) };
    ensure!(attr_size > 0, "missing startup attributes");
    let mut storage = vec![0usize; attr_size.div_ceil(size_of::<usize>())];
    let attr = storage.as_mut_ptr().cast();
    ok(unsafe { InitializeProcThreadAttributeList(attr, 1, 0, &mut attr_size) })?;
    struct Attributes(LPPROC_THREAD_ATTRIBUTE_LIST);
    impl Drop for Attributes {
        fn drop(&mut self) {
            unsafe { DeleteProcThreadAttributeList(self.0) }
        }
    }
    let _guard = Attributes(attr);
    ok(unsafe {
        UpdateProcThreadAttribute(
            attr,
            0,
            PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
            handles.as_mut_ptr().cast(),
            size_of_val(&handles),
            null_mut(),
            null_mut(),
        )
    })?;
    let mut si: STARTUPINFOEXW = unsafe { zeroed() };
    si.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    si.StartupInfo.hStdInput = stdin.as_raw_handle();
    si.StartupInfo.hStdOutput = child_out.as_raw_handle();
    si.StartupInfo.hStdError = child_err.as_raw_handle();
    si.lpAttributeList = attr;
    let argv = job.call.argv.clone().unwrap_or_else(|| {
        vec![
            "powershell.exe".into(),
            "-NoProfile".into(),
            "-NonInteractive".into(),
            "-Command".into(),
            job.call.command.clone().unwrap_or_default(),
        ]
    });
    let mut line = wide(&argv.iter().map(|s| quote(s)).collect::<Vec<_>>().join(" "))?;
    let rel = job.call.cwd.as_deref().unwrap_or("/workspace");
    let root = workspace.canonicalize()?;
    let wd = root
        .join(rel.trim_start_matches("/workspace").trim_start_matches('/'))
        .canonicalize()?;
    ensure!(wd.starts_with(&root), "outside authorized workspace");
    let cwd = wide(wd.to_str().context("Windows cwd")?)?;
    let sys = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let mut vars = std::collections::BTreeMap::from([
        (
            "PATH".to_owned(),
            format!("{sys}\\System32;{sys}\\System32\\WindowsPowerShell\\v1.0"),
        ),
        ("SystemRoot".to_owned(), sys.clone()),
        ("TEMP".to_owned(), wd.display().to_string()),
    ]);
    for (k, v) in &job.call.envs {
        vars.retain(|name, _| !name.eq_ignore_ascii_case(k));
        vars.insert(k.clone(), v.clone());
    }
    let environment = (vars
        .into_iter()
        .map(|(k, v)| format!("{k}={v}\0"))
        .collect::<String>()
        + "\0")
        .encode_utf16()
        .collect::<Vec<_>>();
    let mut pi: PROCESS_INFORMATION = unsafe { zeroed() };
    ok(unsafe {
        CreateProcessAsUserW(
            token.as_raw_handle(),
            null(),
            line.as_mut_ptr(),
            null(),
            null(),
            1,
            CREATE_SUSPENDED
                | CREATE_NO_WINDOW
                | CREATE_UNICODE_ENVIRONMENT
                | EXTENDED_STARTUPINFO_PRESENT,
            environment.as_ptr().cast(),
            cwd.as_ptr(),
            &si.StartupInfo,
            &mut pi,
        )
    })?;
    let process = own(pi.hProcess)?;
    let thread = own(pi.hThread)?;
    if unsafe { AssignProcessToJobObject(group.as_raw_handle(), process.as_raw_handle()) } == 0 {
        unsafe { TerminateProcess(process.as_raw_handle(), 1) };
        anyhow::bail!("could not bind the original Windows process to its job");
    }
    drop(child_out);
    drop(child_err);
    drop(stdin);
    let stdout = pump(File::from(out), File::create(dir.join("stdout"))?);
    let stderr = pump(File::from(err), File::create(dir.join("stderr"))?);
    let started = now();
    ensure!(
        unsafe { ResumeThread(thread.as_raw_handle()) } != u32::MAX,
        "cannot resume workload"
    );
    safe::save(
        &dir.join("status"),
        &json!({"state":"running","id":job.id,"started_at":started}),
    )?;
    let clock = Instant::now();
    let mut cancelled = false;
    loop {
        if !cancelled
            && (dir.join("cancel").exists()
                || job
                    .timeout_ms
                    .is_some_and(|ms| clock.elapsed().as_millis() >= ms as u128))
        {
            ok(unsafe { TerminateJobObject(group.as_raw_handle(), 1) })?;
            cancelled = true;
        }
        let mut account: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = unsafe { zeroed() };
        ok(unsafe {
            QueryInformationJobObject(
                group.as_raw_handle(),
                JobObjectBasicAccountingInformation,
                (&mut account as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                size_of_val(&account) as u32,
                null_mut(),
            )
        })?;
        if account.ActiveProcesses == 0 {
            break;
        }
        std::thread::sleep(Duration::from_millis(30));
    }
    let mut code = 0;
    ok(unsafe { GetExitCodeProcess(process.as_raw_handle(), &mut code) })?;
    let _ = stdout.join();
    let _ = stderr.join();
    Ok(
        json!({"id":job.id,"state":if cancelled{"cancelled"}else if code==0{"succeeded"}else{"failed"},"remote_exit_confirmed":true,"exit_code":(!cancelled).then_some(code),"started_at":started,"finished_at":now(),"stdout":safe::preview(&dir.join("stdout")),"stderr":safe::preview(&dir.join("stderr"))}),
    )
}
