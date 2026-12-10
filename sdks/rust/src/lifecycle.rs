use crate::*;
pub struct LifecycleTask {
    pub id: String,
    c: Client,
    sandbox_id: String,
}
impl LifecycleTask {
    pub async fn get(&self) -> Result<Value> {
        Ok(self
            .c
            .raw(
                Method::GET,
                &format!("/lifecycle-tasks/{}", segment(&self.id)),
                None,
                None,
                None,
            )
            .await?
            .json()
            .await?)
    }
    pub async fn wait(&self) -> Result<Value> {
        self.wait_for(Duration::from_secs(30)).await
    }
    pub async fn wait_for(&self, d: Duration) -> Result<Value> {
        let end = Instant::now() + d;
        let mut last = Value::Null;
        loop {
            last = tokio::time::timeout(end.saturating_duration_since(Instant::now()), self.get())
                .await
                .map_err(|_| timed(Some(&self.sandbox_id), None, last.clone()))??;
            ensure!(
                last["state"] != "failed" && last["state"] != "cancelled",
                "LifecycleFailed: {}",
                last["result"]
            );
            if last["state"] == "succeeded" {
                return Ok(last);
            }
            if Instant::now() >= end {
                return Err(timed(Some(&self.sandbox_id), None, last));
            }
            tokio::time::sleep(
                Duration::from_millis(150).min(end.saturating_duration_since(Instant::now())),
            )
            .await;
        }
    }
}
impl Workspace {
    pub async fn get_info(&self) -> Result<Value> {
        self.env()?;
        Ok(self
            .s
            .c
            .raw(Method::GET, &self.path(), None, None, None)
            .await?
            .json()
            .await?)
    }
    pub async fn get_capabilities(&self) -> Result<Value> {
        let info = self.get_info().await?;
        Ok(self
            .s
            .c
            .raw(
                Method::GET,
                &format!(
                    "/managers/{}/capabilities",
                    segment(info["manager_id"].as_str().context("manager")?)
                ),
                None,
                None,
                None,
            )
            .await?
            .json()
            .await?)
    }
    pub async fn get_metrics(&self) -> Result<Value> {
        self.env()?;
        Ok(self
            .s
            .c
            .raw(Method::GET, &(self.path() + "/metrics"), None, None, None)
            .await?
            .json()
            .await?)
    }
    pub async fn renew(&self, d: Duration) -> Result<Value> {
        self.env()?;
        ensure!(
            d.as_secs() > 0 && d.as_secs() % 60 == 0 && d.subsec_nanos() == 0,
            "renewal must use whole minutes / 续租应使用整分钟"
        );
        Ok(self
            .s
            .c
            .raw(
                Method::POST,
                &(self.path() + "/renew"),
                Some(json!({"minutes":d.as_secs()/60})),
                None,
                None,
            )
            .await?
            .json()
            .await?)
    }
    async fn lifecycle(&self, action: &str, mut opts: Value) -> Result<LifecycleTask> {
        self.env()?;
        opts["session_id"] = json!(self.s.id);
        opts["session_labels"] = json!(self.s.labels);
        let v: Value = self
            .s
            .c
            .raw(
                Method::POST,
                &format!("{}/lifecycle/{action}", self.path()),
                Some(opts),
                None,
                None,
            )
            .await?
            .json()
            .await?;
        Ok(LifecycleTask {
            id: v["task_id"].as_str().context("lifecycle task")?.into(),
            c: self.s.c.clone(),
            sandbox_id: self.id.clone(),
        })
    }
    pub async fn pause(&self) -> Result<LifecycleTask> {
        self.lifecycle("pause", json!({})).await
    }
    pub async fn resume(&self) -> Result<LifecycleTask> {
        self.lifecycle("resume", json!({})).await
    }
    pub async fn create_snapshot(&self, name: &str) -> Result<LifecycleTask> {
        self.lifecycle(
            "snapshot",
            if name.is_empty() {
                json!({"session_id":self.s.id,"session_labels":self.s.labels})
            } else {
                json!({"name":name,"session_id":self.s.id,"session_labels":self.s.labels})
            },
        )
        .await
    }
    pub async fn create_snapshot_excluding(
        &self,
        name: &str,
        exclude: &[&str],
    ) -> Result<LifecycleTask> {
        let mut opts =
            json!({"exclude":exclude,"session_id":self.s.id,"session_labels":self.s.labels});
        if !name.is_empty() {
            opts["name"] = json!(name);
        }
        self.lifecycle("snapshot", opts).await
    }
}

impl Workspace {
    pub async fn list_lifecycle_tasks(&self, filters: &HashMap<String, String>) -> Result<Value> {
        self.env()?;
        let q = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(filters)
            .finish();
        Ok(self
            .s
            .c
            .raw(
                Method::GET,
                &format!("{}/lifecycle-tasks?{q}", self.path()),
                None,
                None,
                None,
            )
            .await?
            .json()
            .await?)
    }
}
