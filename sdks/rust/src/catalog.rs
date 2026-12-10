use crate::*;
impl Client {
    pub async fn list_environments(&self, filters: &HashMap<String, String>) -> Result<Value> {
        let q = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(filters)
            .finish();
        Ok(self
            .raw(Method::GET, &format!("/environments?{q}"), None, None, None)
            .await?
            .json()
            .await?)
    }
    pub async fn list_templates(&self, filters: &HashMap<String, String>) -> Result<Value> {
        let q = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(filters)
            .finish();
        Ok(self
            .raw(Method::GET, &format!("/templates?{q}"), None, None, None)
            .await?
            .json()
            .await?)
    }
    pub async fn get_template(&self, id: &str) -> Result<Value> {
        Ok(self
            .raw(
                Method::GET,
                &format!("/templates/{}", segment(id)),
                None,
                None,
                None,
            )
            .await?
            .json()
            .await?)
    }
    pub async fn publish_template(&self, name: &str, spec: Value) -> Result<Value> {
        Ok(self
            .raw(
                Method::POST,
                "/templates",
                Some(json!({"name":name,"spec":spec})),
                None,
                None,
            )
            .await?
            .json()
            .await?)
    }
    pub async fn delete_template(&self, id: &str) -> Result<()> {
        self.raw(
            Method::DELETE,
            &format!("/templates/{}", segment(id)),
            None,
            None,
            None,
        )
        .await?;
        Ok(())
    }
}
