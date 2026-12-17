use axum::{Json, extract::State, http::HeaderMap};
use serde::Deserialize;
use serde_json::json;
use tracing::warn;

use crate::{AppState, error::ApiError, fcm::Push};

#[derive(Deserialize)]
pub struct UpdateNotificationInput {
    version: String,
    url: String,
}

/// Release automation endpoint. It has no user-session equivalent: the release
/// secret is kept in Render and is never included in the APK or website.
pub async fn notify_update(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<UpdateNotificationInput>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let expected =
        std::env::var("UPDATE_NOTIFICATION_SECRET").map_err(|_| ApiError::Unauthorized)?;
    let supplied = headers
        .get("x-update-secret")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    if expected.is_empty() || supplied != expected {
        return Err(ApiError::Unauthorized);
    }
    if input.version.len() > 32 || input.url.len() > 512 || !input.url.starts_with("https://") {
        return Err(ApiError::BadRequest("Invalid update metadata.".into()));
    }

    let tokens = state.store.all_device_tokens().await?;
    let outcome = state
        .fcm
        .send(
            &tokens,
            &Push::AppUpdate {
                version: input.version,
                url: input.url,
            },
        )
        .await;
    if !outcome.stale.is_empty() {
        if let Err(error) = state.store.forget_tokens(&outcome.stale).await {
            warn!(?error, "Could not delete stale release-notification tokens");
        }
    }
    Ok(Json(
        json!({ "sent": outcome.sent, "stale_removed": outcome.stale.len() }),
    ))
}
