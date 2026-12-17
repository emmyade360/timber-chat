//! Ephemeral WebRTC relay configuration.
//!
//! The backend never receives media. It gives a signed-in phone the ICE
//! configuration needed for a direct DTLS/SRTP media path, plus a TURN relay for
//! networks that block one: Cloudflare's TURN service when its key is configured
//! (credentials generated per request), otherwise a coturn server with ten-minute
//! REST credentials. Without either, phones fall back to public STUN.

use std::env;

use axum::{Json, extract::{Extension, State}};
use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use chrono::{DateTime, Duration, Utc};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tracing::warn;
use sha1::Sha1;

use crate::{AppState, auth::AuthUser, error::ApiError};

const TURN_CREDENTIAL_TTL_MINUTES: i64 = 10;
/// Long enough that a long call never outlives its relay credential.
const CLOUDFLARE_TTL_SECONDS: i64 = 4 * 60 * 60;
const ICE_REQUESTS_PER_HOUR: usize = 20;

#[derive(Serialize)]
pub struct IceServersResponse {
    pub ice_servers: Vec<IceServer>,
    pub turn_configured: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<DateTime<Utc>>,
}

/// Matches the browser's `RTCIceServer` shape. `urls` deliberately stays an
/// array so a deployment can offer UDP and TLS/TCP TURN endpoints together.
#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct IceServer {
    #[serde(deserialize_with = "one_or_many")]
    pub urls: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credential: Option<String>,
}

fn urls_from_env(name: &str, schemes: &[&str]) -> Result<Vec<String>, ApiError> {
    let raw = env::var(name).unwrap_or_default();
    let urls: Vec<String> = raw
        .split(',')
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .collect();
    if urls.iter().any(|url| !schemes.iter().any(|scheme| url.starts_with(scheme))) {
        return Err(ApiError::Internal(format!(
            "{name} contains an unsupported ICE URL scheme"
        )));
    }
    Ok(urls)
}

fn nonempty_env(name: &str) -> Result<String, ApiError> {
    env::var(name)
        .ok()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| ApiError::Internal(format!("{name} must be configured when TURN is enabled")))
}

fn rest_turn_credential(secret: &str, user: &AuthUser) -> (String, String, DateTime<Utc>) {
    let expires_at = Utc::now() + Duration::minutes(TURN_CREDENTIAL_TTL_MINUTES);
    let username = format!("{}:{}", expires_at.timestamp(), user.id);
    let mut mac = Hmac::<Sha1>::new_from_slice(secret.as_bytes())
        .expect("HMAC accepts a secret of any length");
    mac.update(username.as_bytes());
    let credential = BASE64.encode(mac.finalize().into_bytes());
    (username, credential, expires_at)
}

/// Return STUN/TURN configuration only after the caller has an authenticated
/// Timber session. Production TURN credentials are ten-minute coturn REST
/// credentials derived from `WEBRTC_TURN_SHARED_SECRET`; a long-lived static
/// relay credential would otherwise outlive the Timber browser session.
fn one_or_many<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Vec<String>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Urls {
        One(String),
        Many(Vec<String>),
    }
    Ok(match Urls::deserialize(deserializer)? {
        Urls::One(url) => vec![url],
        Urls::Many(urls) => urls,
    })
}

/// Cloudflare's answer holds either one server object or a list of them.
fn parse_cloudflare(body: &Value) -> Vec<IceServer> {
    let servers = match body.get("iceServers") {
        Some(Value::Array(list)) => list.clone(),
        Some(single @ Value::Object(_)) => vec![single.clone()],
        _ => Vec::new(),
    };
    servers
        .into_iter()
        .filter_map(|server| serde_json::from_value::<IceServer>(server).ok())
        .map(|mut server| {
            server.urls.retain(|url| ["stun:", "stuns:", "turn:", "turns:"].iter().any(|scheme| url.starts_with(scheme)));
            server
        })
        .filter(|server| !server.urls.is_empty())
        .collect()
}

/// Cloudflare offers six relay addresses. Each one a phone tries costs setup time
/// and data, and three cover every network: UDP 3478 (fastest), plain TCP 80 (UDP
/// blocked) and TLS 443 (strict firewalls). One STUN address is enough.
fn trim_relays(servers: Vec<IceServer>) -> Vec<IceServer> {
    let keep = |url: &str| {
        (url.starts_with("turn:") && url.contains(":3478?transport=udp"))
            || (url.starts_with("turn:") && url.contains(":80?transport=tcp"))
            || (url.starts_with("turns:") && url.contains(":443?transport=tcp"))
    };
    let mut stun_kept = false;
    let trimmed: Vec<IceServer> = servers
        .iter()
        .filter_map(|server| {
            let urls: Vec<String> = server
                .urls
                .iter()
                .filter(|url| {
                    if url.starts_with("stun:") {
                        !std::mem::replace(&mut stun_kept, true)
                    } else {
                        keep(url)
                    }
                })
                .cloned()
                .collect();
            (!urls.is_empty()).then(|| IceServer { urls, username: server.username.clone(), credential: server.credential.clone() })
        })
        .collect();
    // If Cloudflare ever changes its addresses, offer everything rather than nothing.
    if trimmed.iter().any(|server| server.username.is_some()) { trimmed } else { servers }
}

fn valid_key_id(key_id: &str) -> bool {
    !key_id.is_empty() && key_id.len() <= 64 && key_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Short-lived TURN credentials from Cloudflare, if `CLOUDFLARE_TURN_KEY_ID` and
/// `CLOUDFLARE_TURN_API_TOKEN` are set. Any failure falls back to the other options.
async fn cloudflare_turn(state: &AppState) -> Option<(Vec<IceServer>, DateTime<Utc>)> {
    let key_id = env::var("CLOUDFLARE_TURN_KEY_ID").ok().map(|value| value.trim().to_owned())?;
    let token = env::var("CLOUDFLARE_TURN_API_TOKEN").ok().map(|value| value.trim().to_owned())?;
    if token.is_empty() || !valid_key_id(&key_id) {
        return None;
    }
    let url = format!("https://rtc.live.cloudflare.com/v1/turn/keys/{key_id}/credentials/generate-ice-servers");
    let response = state
        .http
        .post(url)
        .bearer_auth(token)
        .json(&json!({ "ttl": CLOUDFLARE_TTL_SECONDS }))
        .timeout(std::time::Duration::from_secs(8))
        .send()
        .await;
    match response {
        Ok(response) if response.status().is_success() => {
            let servers = trim_relays(parse_cloudflare(&response.json::<Value>().await.unwrap_or(Value::Null)));
            if servers.is_empty() {
                warn!("Cloudflare TURN returned no usable servers");
                return None;
            }
            Some((servers, Utc::now() + Duration::seconds(CLOUDFLARE_TTL_SECONDS)))
        }
        Ok(response) => {
            warn!(status = %response.status(), "Cloudflare TURN refused the credential request");
            None
        }
        Err(error) => {
            warn!(%error, "Cloudflare TURN request failed");
            None
        }
    }
}

pub async fn get_ice_servers(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
) -> Result<Json<IceServersResponse>, ApiError> {
    // Relay credentials cost money per gigabyte, so they go only to accounts that
    // can actually call someone, a few at a time (the app reuses one per call).
    if !state.limits.allow("ice-servers", user.id, ICE_REQUESTS_PER_HOUR, std::time::Duration::from_secs(60 * 60)).await {
        return Err(ApiError::TooManyRequests("Too many call setups. Try again shortly.".into()));
    }
    if crate::routes::friends::friends_of(&state, user.id).await?.is_empty() {
        return Err(ApiError::Forbidden("Add a contact before calling.".into()));
    }
    if let Some((ice_servers, expires_at)) = cloudflare_turn(&state).await {
        return Ok(Json(IceServersResponse { ice_servers, turn_configured: true, expires_at: Some(expires_at) }));
    }
    let stun_urls = urls_from_env("WEBRTC_STUN_URLS", &["stun:", "stuns:"])?;
    let turn_urls = urls_from_env("WEBRTC_TURN_URLS", &["turn:", "turns:"])?;
    let turn_configured = !turn_urls.is_empty();
    let mut ice_servers = Vec::new();
    if !stun_urls.is_empty() {
        ice_servers.push(IceServer {
            urls: stun_urls,
            username: None,
            credential: None,
        });
    }

    let mut expires_at = None;
    if turn_configured {
        let rest_secret = env::var("WEBRTC_TURN_SHARED_SECRET")
            .ok()
            .filter(|secret| !secret.trim().is_empty());
        let using_rest_secret = rest_secret.is_some();
        if env::var("RENDER").is_ok() && !using_rest_secret {
            return Err(ApiError::Internal(
                "Production TURN requires WEBRTC_TURN_SHARED_SECRET.".into(),
            ));
        }
        let (username, credential, expiry) = match rest_secret {
            Some(secret) => rest_turn_credential(&secret, &user),
            _ => (
                nonempty_env("WEBRTC_TURN_USERNAME")?,
                nonempty_env("WEBRTC_TURN_CREDENTIAL")?,
                Utc::now() + Duration::minutes(TURN_CREDENTIAL_TTL_MINUTES),
            ),
        };
        if using_rest_secret {
            expires_at = Some(expiry);
        }
        ice_servers.push(IceServer {
            urls: turn_urls,
            username: Some(username),
            credential: Some(credential),
        });
    }

    Ok(Json(IceServersResponse {
        ice_servers,
        turn_configured,
        expires_at,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_both_shapes_of_cloudflare_answer() {
        let list = json!({ "iceServers": [
            { "urls": ["stun:stun.cloudflare.com:3478"] },
            { "urls": ["turn:turn.cloudflare.com:3478?transport=udp", "turns:turn.cloudflare.com:443?transport=tcp", "https://bad"], "username": "u", "credential": "c" },
        ] });
        let servers = parse_cloudflare(&list);
        assert_eq!(servers.len(), 2);
        assert_eq!(servers[1].urls.len(), 2);
        assert_eq!(servers[1].username.as_deref(), Some("u"));
        let single = json!({ "iceServers": { "urls": "turn:turn.cloudflare.com:3478", "username": "u", "credential": "c" } });
        assert_eq!(parse_cloudflare(&single)[0].urls, vec!["turn:turn.cloudflare.com:3478".to_string()]);
        assert!(parse_cloudflare(&json!({ "error": "nope" })).is_empty());
    }

    #[test]
    fn keeps_three_relays_and_one_stun() {
        let answer = json!({ "iceServers": [
            { "urls": ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:443"] },
            { "urls": [
                "turn:turn.cloudflare.com:3478?transport=udp", "turn:turn.cloudflare.com:3478?transport=tcp",
                "turns:turn.cloudflare.com:5349?transport=tcp", "turn:turn.cloudflare.com:443?transport=udp",
                "turn:turn.cloudflare.com:80?transport=tcp", "turns:turn.cloudflare.com:443?transport=tcp",
            ], "username": "u", "credential": "c" },
        ] });
        let servers = trim_relays(parse_cloudflare(&answer));
        assert_eq!(servers[0].urls, vec!["stun:stun.cloudflare.com:3478".to_string()]);
        assert_eq!(servers[1].urls, vec![
            "turn:turn.cloudflare.com:3478?transport=udp".to_string(),
            "turn:turn.cloudflare.com:80?transport=tcp".to_string(),
            "turns:turn.cloudflare.com:443?transport=tcp".to_string(),
        ]);
        let unknown = json!({ "iceServers": [{ "urls": ["turn:new.example:9999"], "username": "u", "credential": "c" }] });
        assert_eq!(trim_relays(parse_cloudflare(&unknown))[0].urls.len(), 1, "unknown layouts are kept whole");
    }

    #[test]
    fn cloudflare_key_ids_cannot_change_the_url() {
        assert!(valid_key_id("a1b2c3d4e5"));
        assert!(!valid_key_id("abc/../../x"));
        assert!(!valid_key_id(""));
    }

    #[test]
    fn turn_rest_credentials_are_short_lived_and_account_scoped() {
        let user = AuthUser {
            id: uuid::Uuid::nil(),
            username: "cedar".into(),
        };
        let (username, credential, expires_at) = rest_turn_credential("turn-secret", &user);
        assert!(username.ends_with(":00000000-0000-0000-0000-000000000000"));
        assert!(!credential.is_empty());
        assert!(expires_at > Utc::now());
    }
}
