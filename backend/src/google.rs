//! Google service-account access tokens, shared by Firestore and FCM.
//!
//! The service account JSON comes from `FIREBASE_SERVICE_ACCOUNT`, either raw or
//! base64-encoded so it fits in a single Render environment variable. A signed
//! JWT is exchanged for an hour-long access token, which is cached and renewed
//! five minutes before it expires.

use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use jsonwebtoken::{Algorithm, EncodingKey, Header};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

use crate::error::ApiError;

const SCOPE: &str = "https://www.googleapis.com/auth/cloud-platform";
const REFRESH_MARGIN: Duration = Duration::from_secs(5 * 60);

#[derive(Deserialize)]
struct ServiceAccountFile {
    project_id: String,
    client_email: String,
    private_key: String,
    #[serde(default = "default_token_uri")]
    token_uri: String,
}

fn default_token_uri() -> String {
    "https://oauth2.googleapis.com/token".into()
}

#[derive(Serialize)]
struct Claims<'a> {
    iss: &'a str,
    scope: &'a str,
    aud: &'a str,
    iat: i64,
    exp: i64,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    expires_in: u64,
}

struct Cached {
    token: String,
    renew_at: Instant,
}

#[derive(Clone)]
pub struct GoogleAuth {
    pub project_id: String,
    client_email: String,
    token_uri: String,
    key: Arc<EncodingKey>,
    http: Client,
    cached: Arc<Mutex<Option<Cached>>>,
}

impl GoogleAuth {
    /// Reads `FIREBASE_SERVICE_ACCOUNT`. Raw JSON and base64 JSON are both accepted.
    pub fn from_env(http: Client) -> Result<Self, String> {
        let raw = std::env::var("FIREBASE_SERVICE_ACCOUNT")
            .map_err(|_| "Missing required environment variable: FIREBASE_SERVICE_ACCOUNT".to_string())?;
        Self::from_json(raw.trim(), http)
    }

    pub fn from_json(raw: &str, http: Client) -> Result<Self, String> {
        let text = if raw.starts_with('{') {
            raw.to_owned()
        } else {
            let bytes = BASE64
                .decode(raw)
                .map_err(|_| "FIREBASE_SERVICE_ACCOUNT is neither JSON nor base64 JSON".to_string())?;
            String::from_utf8(bytes).map_err(|_| "FIREBASE_SERVICE_ACCOUNT is not UTF-8".to_string())?
        };
        let file: ServiceAccountFile = serde_json::from_str(&text)
            .map_err(|error| format!("FIREBASE_SERVICE_ACCOUNT is not a service-account file: {error}"))?;
        let key = EncodingKey::from_rsa_pem(file.private_key.as_bytes())
            .map_err(|_| "FIREBASE_SERVICE_ACCOUNT has an unreadable private key".to_string())?;
        Ok(Self {
            project_id: file.project_id,
            client_email: file.client_email,
            token_uri: file.token_uri,
            key: Arc::new(key),
            http,
            cached: Arc::new(Mutex::new(None)),
        })
    }

    /// A valid access token, fetching a new one only when the cached one is close to expiry.
    pub async fn token(&self) -> Result<String, ApiError> {
        let mut cached = self.cached.lock().await;
        if let Some(entry) = cached.as_ref()
            && Instant::now() < entry.renew_at
        {
            return Ok(entry.token.clone());
        }

        let now = chrono::Utc::now().timestamp();
        let claims = Claims { iss: &self.client_email, scope: SCOPE, aud: &self.token_uri, iat: now, exp: now + 3600 };
        let assertion = jsonwebtoken::encode(&Header::new(Algorithm::RS256), &claims, &self.key)
            .map_err(|error| ApiError::Internal(format!("Could not sign the Google token request: {error}")))?;

        let response = self
            .http
            .post(&self.token_uri)
            .form(&[("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer"), ("assertion", assertion.as_str())])
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|error| ApiError::Upstream(format!("Google token request failed: {error}")))?;
        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            return Err(ApiError::Upstream(format!("Google token request returned {status}: {body}")));
        }
        let token: TokenResponse = response
            .json()
            .await
            .map_err(|error| ApiError::Upstream(format!("Google token response was unreadable: {error}")))?;
        let lifetime = Duration::from_secs(token.expires_in);
        *cached = Some(Cached {
            token: token.access_token.clone(),
            renew_at: Instant::now() + lifetime.saturating_sub(REFRESH_MARGIN),
        });
        Ok(token.access_token)
    }
}
