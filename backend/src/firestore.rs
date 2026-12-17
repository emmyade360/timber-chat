//! A small Firestore REST client.
//!
//! Only the backend talks to Firestore; phones never do. Every collection name
//! carries `FIRESTORE_PREFIX` (`timba_` in production), so TimberChat lives beside
//! other data in the same Firebase project without touching it, and tests can run
//! against a throwaway prefix.

use std::time::Duration;

use chrono::{DateTime, SecondsFormat, Utc};
use reqwest::{Client, StatusCode};
use serde_json::{Map, Value, json};

use crate::{error::ApiError, google::GoogleAuth};

const TIMEOUT: Duration = Duration::from_secs(15);

/// Firestore-typed fields, e.g. `{"username": {"stringValue": "ada"}}`.
pub type Fields = Map<String, Value>;

/// Builders for Firestore's typed values.
pub mod value {
    use super::*;

    pub fn string(text: impl Into<String>) -> Value {
        json!({ "stringValue": text.into() })
    }
    pub fn int(number: i64) -> Value {
        json!({ "integerValue": number.to_string() })
    }
    pub fn boolean(flag: bool) -> Value {
        json!({ "booleanValue": flag })
    }
    pub fn double(number: f64) -> Value {
        json!({ "doubleValue": number })
    }
    pub fn time(at: DateTime<Utc>) -> Value {
        json!({ "timestampValue": at.to_rfc3339_opts(SecondsFormat::Micros, true) })
    }
    pub fn strings<I: IntoIterator<Item = S>, S: Into<String>>(items: I) -> Value {
        let values: Vec<Value> = items.into_iter().map(|item| string(item)).collect();
        json!({ "arrayValue": { "values": values } })
    }
}

/// Shorthand for building a field map: `fields![("a", value::string("x"))]`.
#[macro_export]
macro_rules! fields {
    ($(($name:expr, $value:expr)),* $(,)?) => {{
        let mut map = $crate::firestore::Fields::new();
        $( map.insert($name.to_string(), $value); )*
        map
    }};
}

#[derive(Clone, Debug)]
pub struct Doc {
    pub id: String,
    pub fields: Fields,
    pub update_time: Option<String>,
}

impl Doc {
    fn from_json(document: &Value) -> Option<Self> {
        let name = document.get("name")?.as_str()?;
        Some(Self {
            id: name.rsplit('/').next()?.to_owned(),
            fields: document.get("fields").and_then(Value::as_object).cloned().unwrap_or_default(),
            update_time: document.get("updateTime").and_then(Value::as_str).map(str::to_owned),
        })
    }

    pub fn str(&self, name: &str) -> Option<String> {
        self.fields.get(name)?.get("stringValue")?.as_str().map(str::to_owned)
    }
    pub fn int(&self, name: &str) -> Option<i64> {
        self.fields.get(name)?.get("integerValue")?.as_str()?.parse().ok()
    }
    pub fn boolean(&self, name: &str) -> Option<bool> {
        self.fields.get(name)?.get("booleanValue")?.as_bool()
    }
    /// A number, whether Firestore kept it as a double or an integer.
    pub fn double(&self, name: &str) -> Option<f64> {
        let field = self.fields.get(name)?;
        field.get("doubleValue").and_then(Value::as_f64).or_else(|| field.get("integerValue")?.as_str()?.parse().ok())
    }
    pub fn time(&self, name: &str) -> Option<DateTime<Utc>> {
        let raw = self.fields.get(name)?.get("timestampValue")?.as_str()?;
        DateTime::parse_from_rfc3339(raw).ok().map(|at| at.with_timezone(&Utc))
    }
    pub fn strings(&self, name: &str) -> Vec<String> {
        self.fields
            .get(name)
            .and_then(|field| field.get("arrayValue"))
            .and_then(|array| array.get("values"))
            .and_then(Value::as_array)
            .map(|values| {
                values.iter().filter_map(|item| item.get("stringValue")?.as_str().map(str::to_owned)).collect()
            })
            .unwrap_or_default()
    }
}

/// One write in an atomic batch.
pub enum Write {
    /// Fails the whole batch if the document already exists.
    Create { collection: &'static str, id: String, fields: Fields },
    /// Creates or replaces.
    Set { collection: &'static str, id: String, fields: Fields },
    /// Changes only the named fields; fails the batch unless the document still
    /// has `update_time` (when given) or exists at all.
    Update { collection: &'static str, id: String, fields: Fields, update_time: Option<String> },
    Delete { collection: &'static str, id: String },
}

pub struct Filter {
    field: &'static str,
    op: &'static str,
    value: Value,
}

impl Filter {
    pub fn eq(field: &'static str, value: Value) -> Self {
        Self { field, op: "EQUAL", value }
    }
    pub fn lt(field: &'static str, value: Value) -> Self {
        Self { field, op: "LESS_THAN", value }
    }
    pub fn contains(field: &'static str, value: Value) -> Self {
        Self { field, op: "ARRAY_CONTAINS", value }
    }
    /// The field equals one of `values` (an array value, at most 30 entries).
    pub fn is_in(field: &'static str, values: Value) -> Self {
        Self { field, op: "IN", value: values }
    }
}

#[derive(Clone)]
pub struct Firestore {
    auth: GoogleAuth,
    http: Client,
    prefix: String,
    /// `projects/<id>/databases/(default)/documents`
    root: String,
}

const API: &str = "https://firestore.googleapis.com/v1";

impl Firestore {
    pub fn new(auth: GoogleAuth, http: Client, prefix: String) -> Self {
        let root = format!("projects/{}/databases/(default)/documents", auth.project_id);
        Self { auth, http, prefix, root }
    }

    pub fn prefix(&self) -> &str {
        &self.prefix
    }

    fn name(&self, collection: &str, id: &str) -> String {
        format!("{}/{}{}/{}", self.root, self.prefix, collection, id)
    }

    async fn request(&self, method: reqwest::Method, url: String, body: Option<Value>) -> Result<(StatusCode, Value), ApiError> {
        let token = self.auth.token().await?;
        let mut request = self.http.request(method, url).bearer_auth(token).timeout(TIMEOUT);
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await.map_err(|error| ApiError::Upstream(format!("Firestore request failed: {error}")))?;
        let status = response.status();
        let body = response.json::<Value>().await.unwrap_or(Value::Null);
        Ok((status, body))
    }

    fn fail(status: StatusCode, body: &Value) -> ApiError {
        let message = body.pointer("/error/message").and_then(Value::as_str).unwrap_or("no detail");
        ApiError::Upstream(format!("Firestore returned {status}: {message}"))
    }

    pub async fn get(&self, collection: &str, id: &str) -> Result<Option<Doc>, ApiError> {
        let url = format!("{API}/{}", self.name(collection, id));
        let (status, body) = self.request(reqwest::Method::GET, url, None).await?;
        match status {
            StatusCode::OK => Ok(Doc::from_json(&body)),
            StatusCode::NOT_FOUND => Ok(None),
            _ => Err(Self::fail(status, &body)),
        }
    }

    /// Fetches several documents of one collection in a single request. Missing ones are left out.
    pub async fn get_many(&self, collection: &str, ids: &[String]) -> Result<Vec<Doc>, ApiError> {
        let mut found = Vec::new();
        for chunk in ids.chunks(100) {
            let names: Vec<String> = chunk.iter().map(|id| self.name(collection, id)).collect();
            let url = format!("{API}/{}:batchGet", self.root);
            let (status, body) = self.request(reqwest::Method::POST, url, Some(json!({ "documents": names }))).await?;
            if !status.is_success() {
                return Err(Self::fail(status, &body));
            }
            if let Some(rows) = body.as_array() {
                found.extend(rows.iter().filter_map(|row| row.get("found").and_then(Doc::from_json)));
            }
        }
        Ok(found)
    }

    /// Creates or replaces a document.
    pub async fn set(&self, collection: &'static str, id: &str, fields: Fields) -> Result<(), ApiError> {
        self.commit(vec![Write::Set { collection, id: id.to_owned(), fields }]).await.map(|_| ())
    }

    /// Changes only the given fields of an existing document. Returns false if it does not exist.
    pub async fn update(&self, collection: &'static str, id: &str, fields: Fields) -> Result<bool, ApiError> {
        self.commit(vec![Write::Update { collection, id: id.to_owned(), fields, update_time: None }]).await
    }

    pub async fn delete(&self, collection: &'static str, id: &str) -> Result<(), ApiError> {
        self.commit(vec![Write::Delete { collection, id: id.to_owned() }]).await.map(|_| ())
    }

    /// Applies every write or none. Returns false when a precondition failed
    /// (a `Create` that already exists, or an `Update` whose document changed or vanished).
    pub async fn commit(&self, writes: Vec<Write>) -> Result<bool, ApiError> {
        let writes: Vec<Value> = writes
            .into_iter()
            .map(|write| match write {
                Write::Create { collection, id, fields } => json!({
                    "update": { "name": self.name(collection, &id), "fields": fields },
                    "currentDocument": { "exists": false },
                }),
                Write::Set { collection, id, fields } => json!({
                    "update": { "name": self.name(collection, &id), "fields": fields },
                }),
                Write::Update { collection, id, fields, update_time } => {
                    let mask: Vec<&String> = fields.keys().collect();
                    let precondition = match update_time {
                        Some(time) => json!({ "updateTime": time }),
                        None => json!({ "exists": true }),
                    };
                    json!({
                        "update": { "name": self.name(collection, &id), "fields": fields },
                        "updateMask": { "fieldPaths": mask },
                        "currentDocument": precondition,
                    })
                }
                Write::Delete { collection, id } => json!({ "delete": self.name(collection, &id) }),
            })
            .collect();
        if writes.is_empty() {
            return Ok(true);
        }
        let url = format!("{API}/{}:commit", self.root);
        let (status, body) = self.request(reqwest::Method::POST, url, Some(json!({ "writes": writes }))).await?;
        if status.is_success() {
            return Ok(true);
        }
        let reason = body.pointer("/error/status").and_then(Value::as_str).unwrap_or("");
        if matches!(reason, "ALREADY_EXISTS" | "FAILED_PRECONDITION" | "NOT_FOUND" | "ABORTED") {
            return Ok(false);
        }
        Err(Self::fail(status, &body))
    }

    /// Runs a query with equality/range filters (combined with AND).
    pub async fn query(&self, collection: &str, filters: Vec<Filter>, limit: u32) -> Result<Vec<Doc>, ApiError> {
        let filters: Vec<Value> = filters
            .into_iter()
            .map(|filter| json!({ "fieldFilter": { "field": { "fieldPath": filter.field }, "op": filter.op, "value": filter.value } }))
            .collect();
        let mut query = json!({ "from": [{ "collectionId": format!("{}{}", self.prefix, collection) }], "limit": limit });
        match filters.len() {
            0 => {}
            1 => query["where"] = filters.into_iter().next().expect("one filter"),
            _ => query["where"] = json!({ "compositeFilter": { "op": "AND", "filters": filters } }),
        }
        self.run_query(query).await
    }

    /// Documents whose id starts with `prefix`, in id order.
    pub async fn ids_starting_with(&self, collection: &str, prefix: &str, limit: u32) -> Result<Vec<Doc>, ApiError> {
        let start = self.name(collection, prefix);
        let end = format!("{start}\u{f8ff}");
        let query = json!({
            "from": [{ "collectionId": format!("{}{}", self.prefix, collection) }],
            "where": { "compositeFilter": { "op": "AND", "filters": [
                { "fieldFilter": { "field": { "fieldPath": "__name__" }, "op": "GREATER_THAN_OR_EQUAL", "value": { "referenceValue": start } } },
                { "fieldFilter": { "field": { "fieldPath": "__name__" }, "op": "LESS_THAN", "value": { "referenceValue": end } } },
            ] } },
            "orderBy": [{ "field": { "fieldPath": "__name__" }, "direction": "ASCENDING" }],
            "limit": limit,
        });
        self.run_query(query).await
    }

    async fn run_query(&self, structured: Value) -> Result<Vec<Doc>, ApiError> {
        let url = format!("{API}/{}:runQuery", self.root);
        let (status, body) = self.request(reqwest::Method::POST, url, Some(json!({ "structuredQuery": structured }))).await?;
        if !status.is_success() {
            return Err(Self::fail(status, &body));
        }
        Ok(body
            .as_array()
            .map(|rows| rows.iter().filter_map(|row| row.get("document").and_then(Doc::from_json)).collect())
            .unwrap_or_default())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_typed_fields_back() {
        let document = json!({
            "name": "projects/p/databases/(default)/documents/timba_users/abc",
            "updateTime": "2026-12-15T10:00:00.000001Z",
            "fields": {
                "username": value::string("ada"),
                "count": value::int(3),
                "hidden": value::boolean(true),
                "members": value::strings(["a", "b"]),
                "seen": value::time(DateTime::parse_from_rfc3339("2026-12-15T10:00:00Z").unwrap().with_timezone(&Utc)),
            }
        });
        let doc = Doc::from_json(&document).unwrap();
        assert_eq!(doc.id, "abc");
        assert_eq!(doc.str("username").as_deref(), Some("ada"));
        assert_eq!(doc.int("count"), Some(3));
        assert_eq!(doc.boolean("hidden"), Some(true));
        assert_eq!(doc.strings("members"), vec!["a".to_string(), "b".to_string()]);
        assert_eq!(doc.time("seen").unwrap().to_rfc3339(), "2026-12-15T10:00:00+00:00");
        assert!(doc.str("missing").is_none());
    }

    #[test]
    fn the_fields_macro_builds_a_map() {
        let map = fields![("a", value::string("x")), ("b", value::int(1))];
        assert_eq!(map.len(), 2);
        assert_eq!(map["b"], json!({ "integerValue": "1" }));
    }
}
