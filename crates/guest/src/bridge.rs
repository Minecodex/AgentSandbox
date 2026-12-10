use anyhow::{Context, Result, ensure};
use asb_protocol::channels::BridgeRequest;
use std::{
    io::{Read, Write},
    net::{Shutdown, SocketAddr, TcpStream},
    time::Duration,
};
pub fn validate(q: &BridgeRequest) -> Result<()> {
    q.validate()?;
    if let Some(native) = std::env::var_os("ASB_POD_UID") {
        ensure!(
            native.to_str() == Some(&q.native_id),
            "original Pod identity mismatch"
        );
    }
    let attachment = crate::state().join("attachment.owner");
    if attachment.exists() {
        ensure!(
            std::fs::read_to_string(attachment)? == q.sandbox_id,
            "original attachment mismatch"
        );
    }
    Ok(())
}
pub fn serve(
    q: BridgeRequest,
    input: impl Read + Send + 'static,
    output: impl Write,
) -> Result<()> {
    validate(&q)?;
    match q.kind.as_str() {
        "tcp" | "terminal" => {
            let mut auth = None;
            let address = if q.kind == "terminal" {
                let channel = crate::fs::json_file(
                    &crate::jobdir(q.terminal_id.as_deref().context("terminal")?)?
                        .join("terminal.channel"),
                )?;
                auth=Some(serde_json::json!({"secret":channel["secret"],"cursor":q.cursor,"read_only":q.read_only}).to_string()+"\n");
                channel["address"]
                    .as_str()
                    .context("terminal address")?
                    .parse()?
            } else {
                SocketAddr::from(([127, 0, 0, 1], q.port.context("port")?))
            };
            let mut socket = TcpStream::connect_timeout(&address, Duration::from_secs(5))?;
            socket.set_nodelay(true)?;
            if let Some(auth) = auth {
                socket.write_all(auth.as_bytes())?;
            }
            let mut outgoing = socket.try_clone()?;
            std::thread::spawn(move || {
                let mut input = input;
                let _ = std::io::copy(&mut input, &mut outgoing);
                let _ = outgoing.shutdown(Shutdown::Both);
            });
            let mut incoming = socket;
            let mut output = output;
            let mut bytes = [0; 32768];
            loop {
                let n = incoming.read(&mut bytes)?;
                if n == 0 {
                    break;
                }
                output.write_all(&bytes[..n])?;
                output.flush()?;
            }
            Ok(())
        }
        _ => anyhow::bail!("terminal channel unavailable"),
    }
}
