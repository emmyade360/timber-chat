//! Realtime transport.
//!
//! One socket per phone. Everything a phone must receive goes through its inbox
//! (sealed messages and read receipts), so nothing is lost while it is offline:
//! the server delivers waiting items when the phone connects and deletes each one
//! when the phone acknowledges it. Live delivery is just the same item, sooner.
//!
//! Call signalling is relayed live and never stored, except a ringing call's
//! offer, held in memory so a phone woken by a push can answer.

use std::time::Duration;

use axum::{
    extract::{
        State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, header::{HOST, ORIGIN, SEC_WEBSOCKET_PROTOCOL}},
    response::Response,
};
use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use chrono::Utc;
use futures_util::{sink::SinkExt, stream::StreamExt};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use tokio::sync::broadcast;
use tracing::{error, warn};
use uuid::Uuid;

use crate::{
    AppState,
    auth::AuthUser,
    error::ApiError,
    fcm::Push,
    routes::{
        calls::{self, PendingCall, SealedSignal},
        friends::{friends_of, peer_in_conversation},
    },
    store::{InboxItem, NewItem},
};

const NONCE_BYTES: usize = 24;
const MAX_CIPHERTEXT_BYTES: usize = 8192;
const MAX_CALL_SIGNAL_CIPHERTEXT_BYTES: usize = 48 * 1024;
const MAX_WS_MESSAGE_BYTES: usize = 96 * 1024;
const MAX_WS_FRAME_BYTES: usize = 32 * 1024;
const MAX_RECEIPT_BATCH: usize = 500;
const MAX_ACK_BATCH: usize = 500;
/// Proxies close sockets that stay silent; a ping keeps an idle chat connected.
const PING_EVERY: Duration = Duration::from_secs(25);
/// After the last socket closes, contacts are told "offline" only if the phone
/// stays away this long. On a flapping mobile connection a quick reconnect then
/// costs contacts nothing, and last seen isn't rewritten on every blip.
const OFFLINE_GRACE: Duration = Duration::from_secs(8);

/// Live sockets for one account, plus a counter that tells a pending "offline"
/// whether the account came back (and maybe left again) in the meantime.
#[derive(Default)]
pub struct Presence {
    sockets: usize,
    generation: u64,
}
const WS_PROTOCOL: &str = "timber-v1";
/// Internal event: closes every socket of an account that was just deleted.
pub const ACCOUNT_CLOSED: &str = "account.closed";

/// Who should receive an event.
#[derive(Clone, Copy)]
pub enum EventTarget {
    User(Uuid),
}

impl EventTarget {
    fn includes(&self, user_id: Uuid) -> bool {
        match *self {
            Self::User(id) => id == user_id,
        }
    }
}

#[derive(Clone, Serialize)]
pub struct WireEvent {
    #[serde(rename = "type")]
    kind: String,
    payload: Value,
}

#[derive(Clone)]
pub struct PublishedEvent {
    target: EventTarget,
    event: WireEvent,
}

pub fn publish(state: &AppState, target: EventTarget, kind: &str, payload: Value) {
    // A send error only means nobody is listening, which is normal.
    let _ = state.events.send(PublishedEvent { target, event: WireEvent { kind: kind.to_owned(), payload } });
}

/// What contacts see: online, including the short grace after a dropped socket.
pub async fn is_online(state: &AppState, user: Uuid) -> bool {
    state.online_users.lock().await.contains_key(&user)
}

/// Whether events can reach this account right now over a socket.
async fn has_socket(state: &AppState, user: Uuid) -> bool {
    state.online_users.lock().await.get(&user).is_some_and(|presence| presence.sockets > 0)
}

/// Pushes to a closed phone. Skipped when the account has a live socket, since
/// the socket already delivered the event.
pub async fn notify(state: &AppState, user: Uuid, push: Push) {
    if has_socket(state, user).await {
        return;
    }
    send_push(state, user, push);
}

/// Pushes regardless of presence, in the background so the caller never waits on FCM.
fn send_push(state: &AppState, user: Uuid, push: Push) {
    let state = state.clone();
    tokio::spawn(async move {
        let tokens = match state.store.device_tokens(user).await {
            Ok(tokens) => tokens,
            Err(error) => {
                warn!(?error, "Could not load push tokens");
                return;
            }
        };
        let outcome = state.fcm.send(&tokens, &push).await;
        if !outcome.stale.is_empty()
            && let Err(error) = state.store.forget_tokens(&outcome.stale).await
        {
            warn!(?error, "Could not delete stale push tokens");
        }
    });
}

#[derive(Deserialize)]
struct ClientEvent {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    payload: Value,
}

#[derive(Deserialize)]
pub struct SendMessageInput {
    conversation_id: String,
    envelope_version: i16,
    nonce: String,
    ciphertext: String,
    /// Echoed back so the sender can match the sent tick to its local copy.
    client_id: Option<String>,
}

#[derive(Deserialize)]
pub struct AckInput {
    pub ids: Vec<String>,
}

#[derive(Deserialize)]
pub struct ReadReceiptInput {
    conversation_id: String,
    message_ids: Vec<String>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum CallMedia {
    Audio,
    Video,
}

#[derive(Deserialize)]
struct SealedSignalInput {
    envelope_version: i16,
    nonce: String,
    ciphertext: String,
}

#[derive(Deserialize)]
struct CallOfferInput {
    conversation_id: String,
    call_id: Uuid,
    media: CallMedia,
    #[serde(flatten)]
    signal: SealedSignalInput,
}

#[derive(Deserialize)]
struct CallSignalInput {
    conversation_id: String,
    call_id: Uuid,
    #[serde(flatten)]
    signal: SealedSignalInput,
}

#[derive(Deserialize)]
struct CallRingingInput {
    conversation_id: String,
    call_id: Uuid,
}

#[derive(Deserialize)]
struct CallEndInput {
    conversation_id: String,
    call_id: Uuid,
    reason: Option<String>,
}

/// Android's WebSocket sends the relay's own origin. Browser pages from other
/// sites still need an explicitly allowed origin and a valid credential.
fn origin_allowed(origin: Option<&str>, host: Option<&str>, allowed: &std::collections::HashSet<String>) -> bool {
    match origin {
        None => true,
        Some(origin) => allowed.contains(origin) || host.is_some_and(|host| {
            origin == format!("http://{host}") || origin == format!("https://{host}")
        }),
    }
}

pub async fn websocket_handler(State(state): State<AppState>, headers: HeaderMap, websocket: WebSocketUpgrade) -> Result<Response, ApiError> {
    let origin = headers.get(ORIGIN).and_then(|value| value.to_str().ok());
    let host = headers.get(HOST).and_then(|value| value.to_str().ok());
    if !origin_allowed(origin, host, &state.allowed_origins) {
        return Err(ApiError::Forbidden("This origin is not allowed to open a socket.".into()));
    }
    // The one-time ticket travels in Sec-WebSocket-Protocol beside the app's
    // protocol name, so it never lands in a URL or a log line.
    let offered: Vec<&str> = headers
        .get(SEC_WEBSOCKET_PROTOCOL)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.split(',').map(str::trim).collect())
        .ok_or(ApiError::Unauthorized)?;
    if !offered.contains(&WS_PROTOCOL) {
        return Err(ApiError::Unauthorized);
    }
    let credential = offered.iter().find(|value| **value != WS_PROTOCOL && !value.is_empty()).ok_or(ApiError::Unauthorized)?;
    // A one-time ticket (the 1.0 app) or the session token itself, which saves a
    // whole HTTPS request on every reconnect. Neither is echoed back.
    let user = match state.auth.consume_ticket(credential).await {
        Ok(user) => user,
        Err(_) => state.auth.authenticate(credential).await?,
    };
    Ok(websocket
        .max_frame_size(MAX_WS_FRAME_BYTES)
        .max_message_size(MAX_WS_MESSAGE_BYTES)
        .protocols([WS_PROTOCOL])
        .on_upgrade(move |socket| handle_socket(socket, state, user)))
}

fn frame(kind: &str, payload: Value) -> Message {
    Message::Text(json!({ "type": kind, "payload": payload }).to_string().into())
}

async fn handle_socket(socket: WebSocket, state: AppState, user: AuthUser) {
    let (mut socket_tx, mut socket_rx) = socket.split();
    let mut events_rx = state.events.subscribe();
    let mut ping = tokio::time::interval(PING_EVERY);
    ping.tick().await;

    if mark_user_connected(&state, user.id).await {
        publish_presence(&state, user.id, true, None).await;
    }

    // Whatever arrived while this phone was away.
    match state.store.inbox(user.id).await {
        Ok(items) if !items.is_empty() => {
            if socket_tx.send(frame("inbox.items", json!({ "items": items }))).await.is_err() {
                finish_socket(&state, user.id).await;
                return;
            }
        }
        Ok(_) => {}
        Err(error) => warn!(?error, user_id = %user.id, "Could not load the inbox on connect"),
    }

    loop {
        tokio::select! {
            incoming = socket_rx.next() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        let reply = match process_socket_event(&state, &user, text.as_str()).await {
                            Ok(reply) => reply,
                            Err(error) => {
                                // Payloads are client-controlled: log the fact, not the content.
                                warn!(user_id = %user.id, "Rejected WebSocket event");
                                let scope = match error {
                                    ApiError::TooManyRequests(_) => "rate-limited",
                                    ApiError::Forbidden(_) => "forbidden",
                                    _ => "rejected",
                                };
                                Some(frame("error", json!({ "scope": scope })))
                            }
                        };
                        if let Some(reply) = reply
                            && socket_tx.send(reply).await.is_err()
                        {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    Some(Ok(_)) => {}
                }
            }
            event = events_rx.recv() => {
                match event {
                    // The account was deleted: its sessions are gone, so its sockets go too.
                    Ok(published) if published.target.includes(user.id) && published.event.kind == ACCOUNT_CLOSED => break,
                    Ok(published) if published.target.includes(user.id) => {
                        match serde_json::to_string(&published.event) {
                            Ok(text) => {
                                if socket_tx.send(Message::Text(text.into())).await.is_err() {
                                    break;
                                }
                            }
                            Err(error) => error!(%error, "Could not serialize WebSocket event"),
                        }
                    }
                    Ok(_) => {}
                    Err(broadcast::error::RecvError::Lagged(skipped)) => {
                        // Inbox items survive this: the phone re-syncs and gets them again.
                        warn!(%skipped, user_id = %user.id, "WebSocket client lagged behind");
                        let _ = socket_tx.send(frame("sync.required", json!({}))).await;
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            _ = ping.tick() => {
                if socket_tx.send(Message::Ping(Vec::new().into())).await.is_err() {
                    break;
                }
            }
        }
    }

    finish_socket(&state, user.id).await;
}

async fn finish_socket(state: &AppState, user_id: Uuid) {
    let Some(generation) = mark_user_disconnected(state, user_id).await else { return };
    let state = state.clone();
    tokio::spawn(async move {
        tokio::time::sleep(OFFLINE_GRACE).await;
        if !confirm_offline(&state, user_id, generation).await {
            return; // Came back in time: contacts never saw a blip.
        }
        let now = Utc::now();
        if let Err(error) = state.store.set_last_seen(user_id, now).await {
            warn!(?error, %user_id, "Could not record last seen");
        }
        let hidden = match state.store.user(user_id).await {
            Ok(Some(user)) => user.hide_last_seen,
            _ => true,
        };
        // The database calls above take a moment. If the phone reconnected meanwhile,
        // its "online" has already gone out, and a late "offline" would contradict it.
        if is_online(&state, user_id).await {
            return;
        }
        publish_presence(&state, user_id, false, (!hidden).then_some(now)).await;
    });
}

/// Remembers an account's "hide my online status" choice (see AppState).
pub async fn remember_hide_online(state: &AppState, user_id: Uuid, hide: bool) {
    state.hide_online.lock().await.insert(user_id, hide);
}

/// Whether this account hides its online status, from memory when possible.
async fn hides_online(state: &AppState, user_id: Uuid) -> bool {
    if let Some(hide) = state.hide_online.lock().await.get(&user_id) {
        return *hide;
    }
    let hide = match state.store.user(user_id).await {
        Ok(Some(user)) => user.hide_online,
        // Unknown: say nothing rather than announce someone who may be hidden.
        _ => true,
    };
    remember_hide_online(state, user_id, hide).await;
    hide
}

/// Presence is private: only accepted contacts learn about it.
async fn publish_presence(state: &AppState, user_id: Uuid, online: bool, last_seen: Option<chrono::DateTime<Utc>>) {
    // Hiding your online status means contacts are told nothing either way.
    if hides_online(state, user_id).await {
        return;
    }
    match friends_of(state, user_id).await {
        Ok(friends) => {
            for friend in friends.keys() {
                let mut payload = json!({ "user_id": user_id });
                if let Some(at) = last_seen {
                    payload["last_seen"] = json!(at);
                }
                publish(state, EventTarget::User(*friend), if online { "presence.online" } else { "presence.offline" }, payload);
            }
        }
        Err(error) => warn!(?error, %user_id, "Could not resolve contacts for presence"),
    }
}

fn deserialize_payload<T: DeserializeOwned>(payload: Value) -> Result<T, ApiError> {
    serde_json::from_value(payload).map_err(|error| ApiError::BadRequest(error.to_string()))
}

/// Handles one client event. Returns a frame to send straight back, if any.
async fn process_socket_event(state: &AppState, user: &AuthUser, raw_event: &str) -> Result<Option<Message>, ApiError> {
    if raw_event.len() > MAX_WS_MESSAGE_BYTES {
        return Err(ApiError::BadRequest("Realtime event is too large.".into()));
    }
    let event: ClientEvent = serde_json::from_str(raw_event).map_err(|error| ApiError::BadRequest(error.to_string()))?;

    let (scope, max, window) = match event.kind.as_str() {
        "message.send" => ("ws-message", 60, Duration::from_secs(60)),
        "inbox.ack" => ("ws-ack", 120, Duration::from_secs(60)),
        "inbox.sync" => ("ws-sync", 20, Duration::from_secs(60)),
        // The app's heartbeat: real traffic from a connected phone, every few minutes.
        "ping" => ("ws-ping", 6, Duration::from_secs(60)),
        "receipt.read" => ("ws-receipt", 60, Duration::from_secs(60)),
        "call.offer" => ("ws-call-offer", 4, Duration::from_secs(60)),
        "call.answer" => ("ws-call-answer", 8, Duration::from_secs(60)),
        "call.ice-candidate" => ("ws-call-ice", 160, Duration::from_secs(60)),
        "call.ringing" => ("ws-call-ringing", 12, Duration::from_secs(60)),
        "call.end" => ("ws-call-end", 20, Duration::from_secs(60)),
        _ => return Err(ApiError::BadRequest("Unknown WebSocket event type.".into())),
    };
    if !state.limits.allow(scope, user.id, max, window).await {
        return Err(ApiError::TooManyRequests("Too many realtime events. Slow down and try again.".into()));
    }

    match event.kind.as_str() {
        "message.send" => send_message(state, user, deserialize_payload(event.payload)?).await.map(Some),
        "inbox.ack" => {
            ack(state, user, deserialize_payload(event.payload)?).await?;
            Ok(None)
        }
        "inbox.sync" => Ok(Some(frame("inbox.items", json!({ "items": state.store.inbox(user.id).await? })))),
        "ping" => Ok(None),
        "receipt.read" => {
            send_read_receipt(state, user, deserialize_payload(event.payload)?).await?;
            Ok(None)
        }
        "call.offer" => relay_call_offer(state, user, deserialize_payload(event.payload)?).await.map(|_| None),
        "call.answer" => relay_call_answer(state, user, deserialize_payload(event.payload)?).await.map(|_| None),
        "call.ice-candidate" => relay_call_ice_candidate(state, user, deserialize_payload(event.payload)?).await.map(|_| None),
        "call.ringing" => {
            let input: CallRingingInput = deserialize_payload(event.payload)?;
            calls::report_ringing(state, user.id, &input.conversation_id, input.call_id).await?;
            Ok(None)
        }
        "call.end" => relay_call_end(state, user, deserialize_payload(event.payload)?).await.map(|_| None),
        _ => unreachable!("event type was validated before dispatch"),
    }
}

/// The same checks as a one-to-one message, for a group copy.
pub fn validate_envelope_public(version: i16, nonce_b64: &str, ciphertext_b64: &str) -> Result<(), ApiError> {
    validate_envelope(version, nonce_b64, ciphertext_b64, MAX_CIPHERTEXT_BYTES).map(|_| ())
}

fn validate_envelope(version: i16, nonce_b64: &str, ciphertext_b64: &str, max: usize) -> Result<(Vec<u8>, Vec<u8>), ApiError> {
    if !matches!(version, 1 | 2) {
        return Err(ApiError::BadRequest("Unsupported message format.".into()));
    }
    let nonce = BASE64.decode(nonce_b64).map_err(|_| ApiError::BadRequest("nonce is not valid base64".into()))?;
    if nonce.len() != NONCE_BYTES {
        return Err(ApiError::BadRequest("nonce must be 24 bytes".into()));
    }
    let ciphertext = BASE64.decode(ciphertext_b64).map_err(|_| ApiError::BadRequest("ciphertext is not valid base64".into()))?;
    if ciphertext.is_empty() || ciphertext.len() > max {
        return Err(ApiError::BadRequest("That message is too long to send.".into()));
    }
    Ok((nonce, ciphertext))
}

async fn send_message(state: &AppState, user: &AuthUser, input: SendMessageInput) -> Result<Message, ApiError> {
    let item = deliver_message(state, user, input).await?;
    // One tick: the server holds it and will deliver it.
    Ok(frame("message.sent", json!({ "client_id": item.client_id, "id": item.id, "sent_at": item.created_at })))
}

/// Queues a sealed message for its recipient, delivers it live or by push, and
/// returns the stored item. Shared by the socket and the HTTP route (replies
/// typed into a notification, while the app itself is closed).
pub async fn deliver_message(state: &AppState, user: &AuthUser, input: SendMessageInput) -> Result<InboxItem, ApiError> {
    // Re-checked on every send, so removing a contact stops delivery at once.
    let peer = peer_in_conversation(state, user.id, &input.conversation_id).await?;
    validate_envelope(input.envelope_version, &input.nonce, &input.ciphertext, MAX_CIPHERTEXT_BYTES)?;
    if input.client_id.as_ref().is_some_and(|id| id.len() > 64) {
        return Err(ApiError::BadRequest("client_id is too long".into()));
    }

    let item = state
        .store
        .push_item(
            peer,
            user.id,
            &input.conversation_id,
            NewItem::Message {
                envelope_version: i64::from(input.envelope_version),
                nonce: input.nonce,
                ciphertext: input.ciphertext,
                client_id: input.client_id,
            },
        )
        .await?;

    publish(state, EventTarget::User(peer), "inbox.items", json!({ "items": [item] }));
    notify(state, peer, Push::Message { from_username: user.username.clone(), item: item.clone() }).await;
    Ok(item)
}

/// Tells the sender their messages were read (two ticks), through their inbox.
pub async fn send_read_receipt(state: &AppState, user: &AuthUser, input: ReadReceiptInput) -> Result<(), ApiError> {
    if input.message_ids.is_empty() {
        return Ok(());
    }
    if input.message_ids.len() > MAX_RECEIPT_BATCH || input.message_ids.iter().any(|id| id.len() > 80) {
        return Err(ApiError::BadRequest("Invalid read receipts.".into()));
    }
    let peer = peer_in_conversation(state, user.id, &input.conversation_id).await?;
    let item = state
        .store
        .push_item(peer, user.id, &input.conversation_id, NewItem::Read { message_ids: input.message_ids })
        .await?;
    publish(state, EventTarget::User(peer), "inbox.items", json!({ "items": [item] }));
    Ok(())
}

/// Deletes collected inbox items.
pub async fn ack(state: &AppState, user: &AuthUser, input: AckInput) -> Result<usize, ApiError> {
    if input.ids.len() > MAX_ACK_BATCH {
        return Err(ApiError::BadRequest("Too many acknowledgements in one batch.".into()));
    }
    state.store.ack(user.id, &input.ids).await
}

fn sealed(input: SealedSignalInput) -> Result<SealedSignal, ApiError> {
    let (nonce, ciphertext) = validate_envelope(input.envelope_version, &input.nonce, &input.ciphertext, MAX_CALL_SIGNAL_CIPHERTEXT_BYTES)
        .map_err(|_| ApiError::BadRequest("Invalid encrypted call signal.".into()))?;
    Ok(SealedSignal { version: input.envelope_version, nonce, ciphertext })
}

fn signal_payload(conversation_id: &str, call_id: Uuid, from: Uuid, signal: &SealedSignal) -> Value {
    let mut payload = signal.to_json();
    payload["conversation_id"] = json!(conversation_id);
    payload["call_id"] = json!(call_id);
    payload["from"] = json!(from);
    payload
}

async fn relay_call_offer(state: &AppState, user: &AuthUser, input: CallOfferInput) -> Result<(), ApiError> {
    let signal = sealed(input.signal)?;
    let peer = peer_in_conversation(state, user.id, &input.conversation_id).await?;
    let media = match input.media {
        CallMedia::Audio => "audio",
        CallMedia::Video => "video",
    };
    calls::start(state, input.call_id, PendingCall {
        conversation_id: input.conversation_id.clone(),
        caller: user.clone(),
        callee: peer,
        media,
        offer: signal.clone(),
        caller_candidates: Vec::new(),
        answered: false,
        started: std::time::Instant::now(),
    })
    .await?;

    let mut payload = signal_payload(&input.conversation_id, input.call_id, user.id, &signal);
    payload["media"] = json!(media);
    payload["username"] = json!(user.username);
    publish(state, EventTarget::User(peer), "call.offer", payload);

    // Always push: a phone can hold a socket while its screen is off and the app
    // is in the background, and only the native ringer can light the screen.
    send_push(state, peer, Push::Call {
        call_id: input.call_id.to_string(),
        conversation_id: input.conversation_id,
        caller: user.username.clone(),
        media: media.into(),
    });
    Ok(())
}

async fn relay_call_answer(state: &AppState, user: &AuthUser, input: CallSignalInput) -> Result<(), ApiError> {
    let signal = sealed(input.signal)?;
    let peer = peer_in_conversation(state, user.id, &input.conversation_id).await?;
    calls::validate_route(state, input.call_id, user.id, peer, &input.conversation_id).await?;
    calls::mark_answered(state, input.call_id, user.id).await?;
    publish(state, EventTarget::User(peer), "call.answer", signal_payload(&input.conversation_id, input.call_id, user.id, &signal));
    Ok(())
}

async fn relay_call_ice_candidate(state: &AppState, user: &AuthUser, input: CallSignalInput) -> Result<(), ApiError> {
    let signal = sealed(input.signal)?;
    let peer = peer_in_conversation(state, user.id, &input.conversation_id).await?;
    calls::validate_route(state, input.call_id, user.id, peer, &input.conversation_id).await?;
    // Held for a callee whose app is still waking up from the push.
    calls::queue_caller_candidate(state, input.call_id, user.id, signal.clone()).await;
    publish(state, EventTarget::User(peer), "call.ice-candidate", signal_payload(&input.conversation_id, input.call_id, user.id, &signal));
    Ok(())
}

async fn relay_call_end(state: &AppState, user: &AuthUser, input: CallEndInput) -> Result<(), ApiError> {
    let peer = peer_in_conversation(state, user.id, &input.conversation_id).await?;
    calls::validate_route(state, input.call_id, user.id, peer, &input.conversation_id).await?;
    let reason = input.reason.unwrap_or_else(|| "hangup".into());
    if !matches!(reason.as_str(), "hangup" | "declined" | "busy" | "unavailable" | "no_answer" | "failed") {
        return Err(ApiError::BadRequest("Invalid call end reason.".into()));
    }
    publish(state, EventTarget::User(peer), "call.end", json!({
        "conversation_id": input.conversation_id, "call_id": input.call_id, "reason": reason, "from": user.id,
    }));
    // A caller giving up on an unanswered call must stop the other phone ringing,
    // even if its app is closed.
    if let Some(call) = calls::finish(state, input.call_id, user.id).await
        && call.caller.id == user.id
        && !call.answered
    {
        send_push(state, call.callee, Push::CallEnded { call_id: input.call_id.to_string() });
    }
    Ok(())
}

/// Counts sockets per account. True only when the account wasn't showing as
/// online at all, so a reconnect inside the grace period announces nothing.
async fn mark_user_connected(state: &AppState, user_id: Uuid) -> bool {
    let mut users = state.online_users.lock().await;
    let newly_online = !users.contains_key(&user_id);
    users.entry(user_id).or_default().sockets += 1;
    newly_online
}

/// When the last socket closes, starts the grace period and returns its generation.
async fn mark_user_disconnected(state: &AppState, user_id: Uuid) -> Option<u64> {
    let mut users = state.online_users.lock().await;
    let presence = users.get_mut(&user_id)?;
    presence.sockets = presence.sockets.saturating_sub(1);
    if presence.sockets > 0 {
        return None;
    }
    presence.generation += 1;
    Some(presence.generation)
}

/// After the grace period: still no socket, and no newer disconnect pending?
async fn confirm_offline(state: &AppState, user_id: Uuid, generation: u64) -> bool {
    let mut users = state.online_users.lock().await;
    match users.get(&user_id) {
        Some(presence) if presence.sockets == 0 && presence.generation == generation => {
            users.remove(&user_id);
            true
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn a_user_target_reaches_only_that_user() {
        let ada = Uuid::new_v4();
        assert!(EventTarget::User(ada).includes(ada));
        assert!(!EventTarget::User(ada).includes(Uuid::new_v4()));
    }

    #[test]
    fn native_apps_connect_with_or_without_the_relays_origin_but_foreign_pages_cannot() {
        let allowed: HashSet<String> = ["https://timbachat.vercel.app".to_string()].into();
        let host = Some("timber-chat.onrender.com");
        assert!(origin_allowed(None, host, &allowed));
        assert!(origin_allowed(Some("https://timber-chat.onrender.com"), host, &allowed));
        assert!(origin_allowed(Some("https://timbachat.vercel.app"), host, &allowed));
        assert!(!origin_allowed(Some("https://evil.example"), host, &allowed));
        assert!(!origin_allowed(Some("https://other.onrender.com"), host, &allowed));
        assert!(origin_allowed(Some("http://10.0.2.2:8787"), Some("10.0.2.2:8787"), &HashSet::new()));
        assert!(!origin_allowed(Some("http://10.0.2.2:8787"), None, &HashSet::new()));
    }

    #[test]
    fn envelopes_must_be_sealed_and_bounded() {
        let nonce = BASE64.encode([7u8; NONCE_BYTES]);
        assert!(validate_envelope(2, &nonce, &BASE64.encode([1u8; 48]), MAX_CIPHERTEXT_BYTES).is_ok());
        assert!(validate_envelope(3, &nonce, &BASE64.encode([1u8; 48]), MAX_CIPHERTEXT_BYTES).is_err());
        assert!(validate_envelope(2, "short", &BASE64.encode([1u8; 48]), MAX_CIPHERTEXT_BYTES).is_err());
        assert!(validate_envelope(2, &nonce, &BASE64.encode(vec![1u8; MAX_CIPHERTEXT_BYTES + 1]), MAX_CIPHERTEXT_BYTES).is_err());
        assert!(validate_envelope(2, &nonce, "v=0\r\nm=audio", MAX_CIPHERTEXT_BYTES).is_err());
    }
}
