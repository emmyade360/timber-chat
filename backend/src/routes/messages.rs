//! Messages over plain HTTP, for when the app has no socket: a reply typed into a
//! notification, or a long message the push couldn't carry. Same rules and limits
//! as the socket (src/ws.rs), which stays the normal path.

use std::time::Duration;

use axum::{
    Json,
    extract::{Extension, State},
};
use serde_json::{Value, json};

use crate::{
    AppState,
    auth::AuthUser,
    error::ApiError,
    ws::{self, AckInput, ReadReceiptInput, SendMessageInput},
};

async fn limit(state: &AppState, user: &AuthUser, scope: &'static str, max: usize) -> Result<(), ApiError> {
    if state.limits.allow(scope, user.id, max, Duration::from_secs(60)).await {
        Ok(())
    } else {
        Err(ApiError::TooManyRequests("Too many requests. Slow down and try again.".into()))
    }
}

pub async fn send(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Json(input): Json<SendMessageInput>,
) -> Result<Json<Value>, ApiError> {
    limit(&state, &user, "http-message", 60).await?;
    let item = ws::deliver_message(&state, &user, input).await?;
    Ok(Json(json!({ "client_id": item.client_id, "id": item.id, "sent_at": item.created_at })))
}

pub async fn read(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Json(input): Json<ReadReceiptInput>,
) -> Result<Json<Value>, ApiError> {
    limit(&state, &user, "http-receipt", 60).await?;
    ws::send_read_receipt(&state, &user, input).await?;
    Ok(Json(json!({ "success": true })))
}

pub async fn inbox(State(state): State<AppState>, Extension(user): Extension<AuthUser>) -> Result<Json<Value>, ApiError> {
    limit(&state, &user, "http-inbox", 20).await?;
    Ok(Json(json!({ "items": state.store.inbox(user.id).await? })))
}

pub async fn ack(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Json(input): Json<AckInput>,
) -> Result<Json<Value>, ApiError> {
    limit(&state, &user, "http-ack", 60).await?;
    let count = ws::ack(&state, &user, input).await?;
    Ok(Json(json!({ "acked": count })))
}
