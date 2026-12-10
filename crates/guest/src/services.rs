use anyhow::{Context, Result, ensure};
use asb_protocol::{Job, now};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::time::Duration;
pub fn run(job: &Job) -> Result<Value> {
    let q = job.call.http.as_ref().context("service request")?;
    q.validate()?;
    let started = now();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let http=runtime.block_on(async{
        let client=reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).no_proxy().timeout(Duration::from_millis(q.timeout_ms.unwrap_or(10000))).build()?;
        let mut request=client.request(reqwest::Method::from_bytes(q.method.as_bytes())?,format!("http://127.0.0.1:{}{}",q.port,q.path));
        for(k,v)in &q.headers {
            if !matches!(k.to_ascii_lowercase().as_str(),"host"|"content-length"|"transfer-encoding"|"connection"|"upgrade"|"proxy-authorization"|"proxy-connection"){request=request.header(k,v);}
        }
        let body=STANDARD.decode(&q.body_base64)?;ensure!(body.len()<=4*1024*1024,"service body limit");
        let mut response=request.body(body).send().await.map_err(|e|anyhow::anyhow!("Service request failed / 服务请求失败: {}",e.without_url()))?;
        let status=response.status().as_u16();let headers=response.headers().iter().filter_map(|(k,v)|v.to_str().ok().map(|v|(k.to_string(),v.to_owned()))).collect::<std::collections::BTreeMap<_,_>>();
        let mut bytes=vec![];while let Some(chunk)=response.chunk().await.map_err(|e|anyhow::anyhow!("Service response failed / 服务响应失败: {}",e.without_url()))?{ensure!(bytes.len()+chunk.len()<=8*1024*1024,"service response limit");bytes.extend_from_slice(&chunk);}
        Ok::<_,anyhow::Error>(json!({"status":status,"headers":headers,"body_base64":STANDARD.encode(&bytes),"size_bytes":bytes.len(),"port":q.port,"method":q.method,"path":q.path.split('?').next().unwrap_or("/")}))
    })?;
    Ok(
        json!({"state":"succeeded","id":job.id,"exit_code":null,"remote_exit_confirmed":true,"started_at":started,"finished_at":now(),"stdout":"","stderr":"","http":http}),
    )
}
