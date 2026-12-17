//! Push notifications through Firebase Cloud Messaging (HTTP v1).
//!
//! Every push is data-only, so the app draws it. A message push carries the sealed
//! message itself (when it fits), which the phone opens with its own key and shows
//! with a Reply box: the server still never sees the text, and the phone needs no
//! extra download. Calls ring through the app's native full-screen ringer.

use std::time::Duration;

use futures_util::future::join_all;
use reqwest::Client;
use serde_json::{Value, json};
use tracing::warn;
use tokio::time::sleep;

use crate::{google::GoogleAuth, store::InboxItem};

const TIMEOUT: Duration = Duration::from_secs(10);
const MAX_ATTEMPTS: usize = 3;
/// FCM allows 4 KB of data. A longer sealed message is left out and the phone
/// fetches it from its inbox instead.
const MAX_SEALED_IN_PUSH: usize = 3000;

pub enum Push {
    Message { from_username: String, item: InboxItem },
    FriendRequest { from_username: String },
    FriendAccepted { by_username: String },
    /// Added to a group by an admin.
    GroupInvite { group_name: String, by_username: String },
    Call { call_id: String, conversation_id: String, caller: String, media: String },
    CallEnded { call_id: String },
    AppUpdate { version: String, url: String },
}

impl Push {
    fn message_for(&self, token: &str) -> Value {
        match self {
            Self::Message { from_username, item } => {
                let mut data = json!({
                    "type": "message",
                    "conversation_id": item.conversation_id,
                    "sender": from_username,
                    "id": item.id,
                    // Not "from": FCM reserves that data key and rejects the whole
                    // message with 400, so no message push ever reached a phone.
                    "sender_id": item.from.to_string(),
                    "created_at": item.created_at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
                });
                if let (Some(version), Some(nonce), Some(ciphertext)) = (item.envelope_version, &item.nonce, &item.ciphertext)
                    && nonce.len() + ciphertext.len() <= MAX_SEALED_IN_PUSH
                {
                    data["envelope_version"] = json!(version.to_string());
                    data["nonce"] = json!(nonce);
                    data["ciphertext"] = json!(ciphertext);
                    if let Some(client_id) = &item.client_id {
                        data["client_id"] = json!(client_id);
                    }
                }
                json!({ "token": token, "data": data, "android": { "priority": "HIGH" } })
            }
            // Drawn by the app too, so its notification settings apply with the app closed.
            Self::FriendRequest { from_username } => json!({
                "token": token,
                "data": { "type": "friend-request", "sender": from_username },
                "android": { "priority": "HIGH" },
            }),
            Self::FriendAccepted { by_username } => json!({
                "token": token,
                "data": { "type": "friend-accepted", "sender": by_username },
                "android": { "priority": "HIGH" },
            }),
            Self::GroupInvite { group_name, by_username } => json!({
                "token": token,
                "data": { "type": "group-invite", "sender": by_username, "group": group_name },
                "android": { "priority": "HIGH" },
            }),
            Self::Call { call_id, conversation_id, caller, media } => json!({
                "token": token,
                "data": { "type": "call", "call_id": call_id, "conversation_id": conversation_id, "caller": caller, "media": media },
                "android": { "priority": "HIGH", "ttl": "45s" },
            }),
            Self::CallEnded { call_id } => json!({
                "token": token,
                "data": { "type": "call-ended", "call_id": call_id },
                "android": { "priority": "HIGH", "ttl": "45s" },
            }),
            Self::AppUpdate { version, url } => json!({
                "token": token,
                "data": { "type": "app-update", "version": version, "url": url },
                "android": { "priority": "HIGH" },
            }),
        }
    }
}

#[derive(Clone)]
pub struct Fcm {
    auth: GoogleAuth,
    http: Client,
}

pub struct Outcome {
    pub sent: usize,
    /// Tokens FCM says are gone. The caller deletes them.
    pub stale: Vec<String>,
}

fn is_stale_token(status: reqwest::StatusCode, body: &Value) -> bool {
    let code = body
        .pointer("/error/details")
        .and_then(Value::as_array)
        .and_then(|details| details.iter().find_map(|detail| detail.get("errorCode")?.as_str()))
        .unwrap_or("");
    let message = body.pointer("/error/message").and_then(Value::as_str).unwrap_or("");
    code == "UNREGISTERED"
        || status == reqwest::StatusCode::NOT_FOUND
        || (code == "INVALID_ARGUMENT" && message.contains("registration token"))
}

impl Fcm {
    pub fn new(auth: GoogleAuth, http: Client) -> Self {
        Self { auth, http }
    }

    pub async fn send(&self, tokens: &[String], push: &Push) -> Outcome {
        if tokens.is_empty() {
            return Outcome { sent: 0, stale: Vec::new() };
        }
        let access = match self.auth.token().await {
            Ok(token) => token,
            Err(error) => {
                warn!(?error, "No access token for FCM");
                return Outcome { sent: 0, stale: Vec::new() };
            }
        };
        let url = format!("https://fcm.googleapis.com/v1/projects/{}/messages:send", self.auth.project_id);
        let results = join_all(tokens.iter().map(|token| {
            let body = json!({ "message": push.message_for(token) });
            let http = self.http.clone();
            let access = access.clone();
            let url = url.clone();
            async move {
                for attempt in 0..MAX_ATTEMPTS {
                    let request = http
                        .post(&url)
                        .bearer_auth(&access)
                        .timeout(TIMEOUT)
                        .json(&body);
                    match request.send().await {
                        Ok(response) if response.status().is_success() => return (true, None),
                        Ok(response) => {
                            let status = response.status();
                            let response_body = response.json::<Value>().await.unwrap_or(Value::Null);
                            if is_stale_token(status, &response_body) {
                                return (false, Some(token.clone()));
                            }
                            let retry = status == reqwest::StatusCode::TOO_MANY_REQUESTS || status.is_server_error();
                            if retry && attempt + 1 < MAX_ATTEMPTS {
                                sleep(Duration::from_millis(150 * 2u64.pow(attempt as u32))).await;
                                continue;
                            }
                            let reason = response_body.pointer("/error/message").and_then(|message| message.as_str()).unwrap_or("").to_owned();
                            warn!(%status, %reason, attempts = attempt + 1, "FCM send failed");
                            return (false, None);
                        }
                        Err(error) => {
                            if attempt + 1 < MAX_ATTEMPTS {
                                sleep(Duration::from_millis(150 * 2u64.pow(attempt as u32))).await;
                                continue;
                            }
                            warn!(%error, attempts = attempt + 1, "FCM request failed");
                            return (false, None);
                        }
                    }
                }
                (false, None)
            }
        }))
        .await;
        Outcome {
            sent: results.iter().filter(|(ok, _)| *ok).count(),
            stale: results.into_iter().filter_map(|(_, stale)| stale).collect(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(ciphertext: &str) -> InboxItem {
        InboxItem {
            id: "me_1".into(),
            kind: "message".into(),
            from: uuid::Uuid::nil(),
            conversation_id: "c1".into(),
            created_at: chrono::Utc::now(),
            envelope_version: Some(2),
            nonce: Some("n".repeat(32)),
            ciphertext: Some(ciphertext.into()),
            client_id: Some("k".into()),
            message_ids: Vec::new(),
        }
    }

    #[test]
    fn message_pushes_are_data_only_and_carry_the_sealed_message() {
        let push = Push::Message { from_username: "ada".into(), item: item("sealed") };
        let message = push.message_for("t");
        assert!(message.get("notification").is_none());
        assert_eq!(message["data"]["sender"], "ada");
        assert_eq!(message["data"]["ciphertext"], "sealed");
        assert_eq!(message["data"]["envelope_version"], "2");
        // FCM data values must all be strings.
        assert!(message["data"].as_object().unwrap().values().all(Value::is_string));
    }

    #[test]
    fn contact_pushes_are_data_only_and_name_the_person() {
        let message = Push::FriendRequest { from_username: "tobi".into() }.message_for("t");
        assert!(message.get("notification").is_none());
        assert_eq!(message["data"]["type"], "friend-request");
        assert_eq!(message["data"]["sender"], "tobi");
    }

    #[test]
    fn a_long_message_is_left_for_the_phone_to_fetch() {
        let push = Push::Message { from_username: "ada".into(), item: item(&"x".repeat(MAX_SEALED_IN_PUSH)) };
        let message = push.message_for("t");
        assert!(message["data"].get("ciphertext").is_none());
        assert_eq!(message["data"]["id"], "me_1");
    }

    #[test]
    fn call_pushes_are_data_only_so_the_app_rings_natively() {
        let push = Push::Call { call_id: "k".into(), conversation_id: "c".into(), caller: "tobi".into(), media: "video".into() };
        let message = push.message_for("t");
        assert!(message.get("notification").is_none());
        assert_eq!(message["data"]["type"], "call");
        assert_eq!(message["android"]["ttl"], "45s");
    }

    #[test]
    fn update_pushes_are_data_only_and_carry_the_download_url() {
        let message = Push::AppUpdate { version: "1.0.9".into(), url: "https://timbachat.vercel.app/#download".into() }.message_for("t");
        assert!(message.get("notification").is_none());
        assert_eq!(message["data"]["type"], "app-update");
        assert_eq!(message["data"]["version"], "1.0.9");
        assert!(message["data"].as_object().unwrap().values().all(Value::is_string));
    }

    #[test]
    fn recognises_dead_tokens_but_not_other_errors() {
        let unregistered = json!({ "error": { "details": [{ "errorCode": "UNREGISTERED" }] } });
        assert!(is_stale_token(reqwest::StatusCode::NOT_FOUND, &unregistered));
        let bad_token = json!({ "error": { "message": "The registration token is not a valid FCM registration token", "details": [{ "errorCode": "INVALID_ARGUMENT" }] } });
        assert!(is_stale_token(reqwest::StatusCode::BAD_REQUEST, &bad_token));
        let quota = json!({ "error": { "message": "Quota exceeded", "details": [{ "errorCode": "QUOTA_EXCEEDED" }] } });
        assert!(!is_stale_token(reqwest::StatusCode::TOO_MANY_REQUESTS, &quota));
    }
}
