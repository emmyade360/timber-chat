//! Push notifications through Firebase Cloud Messaging (HTTP v1).
//!
//! Message pushes never contain message text: the server cannot read it. They say
//! who wrote, which the server already knows. Calls are data-only, so the app's
//! native ringer can show a full-screen incoming-call screen instead of a banner.

use std::time::Duration;

use futures_util::future::join_all;
use reqwest::Client;
use serde_json::{Value, json};
use tracing::warn;

use crate::google::GoogleAuth;

const TIMEOUT: Duration = Duration::from_secs(10);

pub enum Push {
    Message { from_username: String, conversation_id: String },
    FriendRequest { from_username: String },
    FriendAccepted { by_username: String },
    Call { call_id: String, conversation_id: String, caller: String, media: String },
    CallEnded { call_id: String },
}

impl Push {
    fn message_for(&self, token: &str) -> Value {
        match self {
            Self::Message { from_username, conversation_id } => json!({
                "token": token,
                "notification": { "title": "TimbaChat", "body": format!("New message from {from_username}") },
                "data": { "type": "message", "conversation_id": conversation_id },
                "android": {
                    "priority": "HIGH",
                    // One notification per chat, replaced rather than stacked.
                    "notification": { "channel_id": "messages", "tag": format!("chat-{conversation_id}") },
                },
            }),
            Self::FriendRequest { from_username } => json!({
                "token": token,
                "notification": { "title": "TimbaChat", "body": format!("{from_username} wants to connect") },
                "data": { "type": "friend-request" },
                "android": { "priority": "HIGH", "notification": { "channel_id": "requests", "tag": "friend-requests" } },
            }),
            Self::FriendAccepted { by_username } => json!({
                "token": token,
                "notification": { "title": "TimbaChat", "body": format!("{by_username} accepted your request") },
                "data": { "type": "friend-accepted" },
                "android": { "priority": "HIGH", "notification": { "channel_id": "requests" } },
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
            let request = self
                .http
                .post(&url)
                .bearer_auth(&access)
                .timeout(TIMEOUT)
                .json(&json!({ "message": push.message_for(token) }));
            async move {
                match request.send().await {
                    Ok(response) if response.status().is_success() => (true, None),
                    Ok(response) => {
                        let status = response.status();
                        let body = response.json::<Value>().await.unwrap_or(Value::Null);
                        if is_stale_token(status, &body) {
                            (false, Some(token.clone()))
                        } else {
                            let reason = body.pointer("/error/message").and_then(|message| message.as_str()).unwrap_or("").to_owned();
                            warn!(%status, %reason, "FCM send failed");
                            (false, None)
                        }
                    }
                    Err(error) => {
                        warn!(%error, "FCM request failed");
                        (false, None)
                    }
                }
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

    #[test]
    fn message_pushes_name_the_sender_but_never_carry_text() {
        let push = Push::Message { from_username: "ada".into(), conversation_id: "c1".into() };
        let message = push.message_for("t");
        assert_eq!(message["notification"]["body"], "New message from ada");
        assert_eq!(message["android"]["notification"]["tag"], "chat-c1");
        assert_eq!(message["data"].as_object().unwrap().len(), 2);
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
    fn recognises_dead_tokens_but_not_other_errors() {
        let unregistered = json!({ "error": { "details": [{ "errorCode": "UNREGISTERED" }] } });
        assert!(is_stale_token(reqwest::StatusCode::NOT_FOUND, &unregistered));
        let bad_token = json!({ "error": { "message": "The registration token is not a valid FCM registration token", "details": [{ "errorCode": "INVALID_ARGUMENT" }] } });
        assert!(is_stale_token(reqwest::StatusCode::BAD_REQUEST, &bad_token));
        let quota = json!({ "error": { "message": "Quota exceeded", "details": [{ "errorCode": "QUOTA_EXCEEDED" }] } });
        assert!(!is_stale_token(reqwest::StatusCode::TOO_MANY_REQUESTS, &quota));
    }
}
