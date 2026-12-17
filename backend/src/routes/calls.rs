//! Calls waiting to be answered.
//!
//! When a call rings a phone whose app is closed, the push wakes the app, which
//! then needs the caller's sealed offer. The offer and the caller's early ICE
//! candidates are held here, in memory, for the ring window only.

use std::time::{Duration, Instant};

use axum::{
    Json,
    extract::{Extension, State},
};
use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{
    AppState,
    auth::AuthUser,
    error::ApiError,
    routes::friends::peer_in_conversation,
    ws::{EventTarget, publish},
};

/// A call that nobody answers stops ringing after this long.
pub const RING_WINDOW: Duration = Duration::from_secs(45);
const MAX_QUEUED_CANDIDATES: usize = 64;
const MAX_PENDING_CALLS: usize = 5_000;

#[derive(Clone)]
pub struct SealedSignal {
    pub version: i16,
    pub nonce: Vec<u8>,
    pub ciphertext: Vec<u8>,
}

impl SealedSignal {
    pub fn to_json(&self) -> Value {
        json!({
            "envelope_version": self.version,
            "nonce": BASE64.encode(&self.nonce),
            "ciphertext": BASE64.encode(&self.ciphertext),
        })
    }
}

pub struct PendingCall {
    pub conversation_id: String,
    pub caller: AuthUser,
    pub callee: Uuid,
    pub media: &'static str,
    pub offer: SealedSignal,
    pub caller_candidates: Vec<SealedSignal>,
    pub answered: bool,
    pub started: Instant,
}

pub async fn start(state: &AppState, call_id: Uuid, call: PendingCall) -> Result<(), ApiError> {
    let mut calls = state.calls.lock().await;
    calls.retain(|_, pending| pending.started.elapsed() < RING_WINDOW * 4);
    if calls.len() >= MAX_PENDING_CALLS {
        return Err(ApiError::TooManyRequests("Calls are busy right now. Try again shortly.".into()));
    }
    if calls.contains_key(&call_id) {
        return Err(ApiError::Conflict("That call already exists.".into()));
    }
    calls.insert(call_id, call);
    Ok(())
}

/// Queues a caller's ICE candidate until the callee has answered.
pub async fn queue_caller_candidate(state: &AppState, call_id: Uuid, from: Uuid, signal: SealedSignal) {
    let mut calls = state.calls.lock().await;
    if let Some(call) = calls.get_mut(&call_id)
        && call.caller.id == from
        && !call.answered
        && call.caller_candidates.len() < MAX_QUEUED_CANDIDATES
    {
        call.caller_candidates.push(signal);
    }
}

/// Marks the call answered by its callee. Errors if this user is not the callee.
pub async fn mark_answered(state: &AppState, call_id: Uuid, callee: Uuid) -> Result<(), ApiError> {
    let mut calls = state.calls.lock().await;
    match calls.get_mut(&call_id) {
        Some(call) if call.callee == callee && call.started.elapsed() < RING_WINDOW * 2 => {
            call.answered = true;
            Ok(())
        }
        _ => Err(ApiError::NotFound("That call has ended.".into())),
    }
}

pub async fn is_ringing_for(state: &AppState, call_id: Uuid, callee: Uuid) -> bool {
    state
        .calls
        .lock()
        .await
        .get(&call_id)
        .is_some_and(|call| call.callee == callee && !call.answered && call.started.elapsed() < RING_WINDOW)
}

/// The callee's phone is ringing: the caller's screen moves from "Calling…" to
/// "Ringing…". Only the callee of a call that is still ringing can say so.
pub async fn report_ringing(state: &AppState, user: Uuid, conversation_id: &str, call_id: Uuid) -> Result<(), ApiError> {
    let peer = peer_in_conversation(state, user, conversation_id).await?;
    if !is_ringing_for(state, call_id, user).await {
        return Err(ApiError::NotFound("That call has ended.".into()));
    }
    publish(state, EventTarget::User(peer), "call.ringing", json!({
        "conversation_id": conversation_id, "call_id": call_id, "from": user,
    }));
    Ok(())
}

#[derive(Deserialize)]
pub struct RingingInput {
    conversation_id: String,
    call_id: Uuid,
}

/// The same as the socket's `call.ringing`, for a phone a push just woke: its app
/// has no socket yet, but its native ringer is already sounding.
pub async fn ringing(State(state): State<AppState>, Extension(user): Extension<AuthUser>, Json(input): Json<RingingInput>) -> Result<Json<Value>, ApiError> {
    if !state.limits.allow("ws-call-ringing", user.id, 12, Duration::from_secs(60)).await {
        return Err(ApiError::TooManyRequests("Too many call updates. Try again shortly.".into()));
    }
    report_ringing(&state, user.id, &input.conversation_id, input.call_id).await?;
    Ok(Json(json!({ "success": true })))
}

/// Ends a call, but only for one of its two phones.
pub async fn finish(state: &AppState, call_id: Uuid, by: Uuid) -> Option<PendingCall> {
    let mut calls = state.calls.lock().await;
    if !calls.get(&call_id).is_some_and(|call| call.caller.id == by || call.callee == by) {
        return None;
    }
    calls.remove(&call_id)
}

pub async fn sweep(state: &AppState) {
    state.calls.lock().await.retain(|_, call| call.started.elapsed() < RING_WINDOW * 4);
}

#[derive(Serialize)]
pub struct PendingCallView {
    call_id: Uuid,
    conversation_id: String,
    from: Uuid,
    username: String,
    media: &'static str,
    offer: Value,
    candidates: Vec<Value>,
    ringing_for_ms: u128,
}

/// Calls ringing for this account right now, with everything needed to answer.
pub async fn get_pending_calls(State(state): State<AppState>, Extension(user): Extension<AuthUser>) -> Result<Json<Vec<PendingCallView>>, ApiError> {
    let calls = state.calls.lock().await;
    Ok(Json(
        calls
            .iter()
            .filter(|(_, call)| call.callee == user.id && !call.answered && call.started.elapsed() < RING_WINDOW)
            .map(|(id, call)| PendingCallView {
                call_id: *id,
                conversation_id: call.conversation_id.clone(),
                from: call.caller.id,
                username: call.caller.username.clone(),
                media: call.media,
                offer: call.offer.to_json(),
                candidates: call.caller_candidates.iter().map(SealedSignal::to_json).collect(),
                ringing_for_ms: call.started.elapsed().as_millis(),
            })
            .collect(),
    ))
}
