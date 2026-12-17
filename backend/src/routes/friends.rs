//! Contacts. Messaging and calls are gated entirely on mutual acceptance.
//!
//! Requests follow a two-strike rule. A rejected sender may try exactly once more;
//! a second rejection is terminal and also hides the receiver from that sender's
//! search. The block is directional: the receiver can still reach out themselves.

use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

use axum::{
    Json,
    extract::{Extension, Path, State},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{
    AppState,
    auth::AuthUser,
    error::ApiError,
    fcm::Push,
    store::RequestStatus,
    ws::{EventTarget, is_online, notify, publish},
};

/// Friendships are read on every message, so each account's list is cached
/// briefly and dropped whenever it changes. One instance means no stale peers.
const CACHE_TTL: Duration = Duration::from_secs(10 * 60);
const MAX_CACHED_ACCOUNTS: usize = 20_000;

/// Friend id -> conversation id.
pub async fn friends_of(state: &AppState, user: Uuid) -> Result<HashMap<Uuid, String>, ApiError> {
    {
        let cache = state.friends_cache.lock().await;
        if let Some((loaded, friends)) = cache.get(&user)
            && loaded.elapsed() < CACHE_TTL
        {
            return Ok(friends.clone());
        }
    }
    let friends = state.store.friendships_of(user).await?;
    let mut cache = state.friends_cache.lock().await;
    if cache.len() >= MAX_CACHED_ACCOUNTS {
        cache.retain(|_, (loaded, _)| loaded.elapsed() < CACHE_TTL);
        if cache.len() >= MAX_CACHED_ACCOUNTS {
            cache.clear();
        }
    }
    cache.insert(user, (Instant::now(), friends.clone()));
    Ok(friends)
}

pub async fn forget_friends(state: &AppState, users: &[Uuid]) {
    let mut cache = state.friends_cache.lock().await;
    for user in users {
        cache.remove(user);
    }
}

/// The friend on the other side of a conversation, if `user` is in it.
pub async fn peer_in_conversation(state: &AppState, user: Uuid, conversation_id: &str) -> Result<Uuid, ApiError> {
    friends_of(state, user)
        .await?
        .into_iter()
        .find_map(|(friend, conversation)| (conversation == conversation_id).then_some(friend))
        .ok_or_else(|| ApiError::Forbidden("You can only reach accepted contacts.".into()))
}

#[derive(Serialize)]
pub struct Friend {
    id: Uuid,
    username: String,
    identity_pk: String,
    kex_pk: String,
    kex_key_signature: String,
    conversation_id: String,
    online: bool,
    /// Missing while online, or when they hide it.
    #[serde(skip_serializing_if = "Option::is_none")]
    last_seen: Option<DateTime<Utc>>,
}

#[derive(Serialize)]
pub struct RequestView {
    /// Pass this to the respond endpoint.
    id: String,
    user_id: Uuid,
    username: String,
    created_at: DateTime<Utc>,
}

#[derive(Serialize)]
pub struct FriendsResponse {
    friends: Vec<Friend>,
    pending_received: Vec<RequestView>,
    pending_sent: Vec<RequestView>,
}

pub async fn get_friends(State(state): State<AppState>, Extension(user): Extension<AuthUser>) -> Result<Json<FriendsResponse>, ApiError> {
    let friendships = friends_of(&state, user.id).await?;
    let received = state.store.pending_requests(user.id, true).await?;
    let sent = state.store.pending_requests(user.id, false).await?;

    let mut ids: Vec<Uuid> = friendships.keys().copied().collect();
    ids.extend(received.iter().map(|request| request.sender_id));
    ids.extend(sent.iter().map(|request| request.receiver_id));
    let profiles = state.store.users(&ids).await?;

    let mut friends = Vec::new();
    for (friend_id, conversation_id) in friendships {
        let Some(profile) = profiles.get(&friend_id) else { continue };
        let online = !profile.hide_online && is_online(&state, friend_id).await;
        friends.push(Friend {
            id: friend_id,
            username: profile.username.clone(),
            identity_pk: profile.identity_pk.clone(),
            kex_pk: profile.kex_pk.clone(),
            kex_key_signature: profile.kex_key_signature.clone(),
            conversation_id,
            online,
            last_seen: if online || profile.hide_last_seen { None } else { profile.last_seen },
        });
    }
    friends.sort_by(|a, b| a.username.cmp(&b.username));

    let view = |id: String, other: Uuid, created_at| {
        profiles.get(&other).map(|profile| RequestView { id, user_id: other, username: profile.username.clone(), created_at })
    };
    Ok(Json(FriendsResponse {
        friends,
        pending_received: received.into_iter().filter_map(|request| view(request.id, request.sender_id, request.created_at)).collect(),
        pending_sent: sent.into_iter().filter_map(|request| view(request.id, request.receiver_id, request.created_at)).collect(),
    }))
}

#[derive(Deserialize)]
pub struct FriendRequestInput {
    receiver_id: Uuid,
}

pub async fn send_friend_request(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Json(input): Json<FriendRequestInput>,
) -> Result<Json<Value>, ApiError> {
    if !state.limits.allow("friend-request", user.id, 10, Duration::from_secs(60 * 60)).await {
        return Err(ApiError::TooManyRequests("You have sent too many requests. Try again later.".into()));
    }
    if input.receiver_id == user.id {
        return Err(ApiError::BadRequest("You cannot send a request to yourself.".into()));
    }
    if state.store.user(input.receiver_id).await?.is_none() {
        return Err(ApiError::NotFound("User not found.".into()));
    }
    // Blocked either way: the same answer as for a stranger, so blocking stays private.
    if state.store.blocked_between(user.id, input.receiver_id).await? {
        return Err(ApiError::NotFound("User not found.".into()));
    }
    if friends_of(&state, user.id).await?.contains_key(&input.receiver_id) {
        return Err(ApiError::Conflict("You are already connected.".into()));
    }
    // Their pending request to us takes priority: accepting is the right action.
    if let Some(incoming) = state.store.request(input.receiver_id, user.id).await?
        && incoming.status == RequestStatus::Pending
    {
        return Err(ApiError::Conflict("This user already sent you a request. Accept it instead.".into()));
    }

    let attempts = match state.store.request(user.id, input.receiver_id).await? {
        Some(existing) => match existing.status {
            RequestStatus::Pending => return Err(ApiError::Conflict("Your request is still pending.".into())),
            RequestStatus::Accepted => return Err(ApiError::Conflict("You are already connected.".into())),
            RequestStatus::Rejected if existing.attempts < 2 => 2,
            RequestStatus::Rejected | RequestStatus::Blocked => {
                return Err(ApiError::Forbidden("You can no longer send requests to this user.".into()));
            }
        },
        None => 1,
    };
    state.store.put_request(user.id, input.receiver_id, attempts).await?;

    publish(&state, EventTarget::User(input.receiver_id), "friend.request", json!({ "from": user.id, "username": user.username }));
    notify(&state, input.receiver_id, Push::FriendRequest { from_username: user.username.clone() }).await;

    Ok(Json(json!({ "success": true, "attempts": attempts, "last_chance": attempts == 2 })))
}

#[derive(Deserialize)]
pub struct RespondInput {
    approve: bool,
}

pub async fn respond_friend_request(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Path(request_id): Path<String>,
    Json(input): Json<RespondInput>,
) -> Result<Json<Value>, ApiError> {
    let (sender, receiver) = request_id
        .split_once('_')
        .and_then(|(sender, receiver)| Some((sender.parse::<Uuid>().ok()?, receiver.parse::<Uuid>().ok()?)))
        .ok_or_else(|| ApiError::NotFound("Request not found.".into()))?;
    if receiver != user.id {
        return Err(ApiError::NotFound("Request not found.".into()));
    }
    let request = state
        .store
        .request(sender, receiver)
        .await?
        .filter(|request| request.status == RequestStatus::Pending)
        .ok_or_else(|| ApiError::NotFound("Pending request not found.".into()))?;

    if !input.approve {
        let status = state.store.reject(&request).await?.ok_or_else(|| ApiError::Conflict("That request just changed. Refresh and try again.".into()))?;
        return Ok(Json(json!({ "success": true, "status": status })));
    }

    let conversation_id = state
        .store
        .accept(&request)
        .await?
        .ok_or_else(|| ApiError::Conflict("That request just changed. Refresh and try again.".into()))?;
    forget_friends(&state, &[sender, receiver]).await;

    publish(
        &state,
        EventTarget::User(sender),
        "friend.accepted",
        json!({ "by": user.id, "username": user.username, "conversation_id": conversation_id }),
    );
    notify(&state, sender, Push::FriendAccepted { by_username: user.username.clone() }).await;

    Ok(Json(json!({ "success": true, "status": "accepted", "conversation_id": conversation_id })))
}

/// Remove a contact. Messages already on the two phones stay there.
#[derive(Serialize)]
pub struct Blocked {
    id: Uuid,
    username: String,
}

/// Who this account has blocked.
pub async fn get_blocks(State(state): State<AppState>, Extension(user): Extension<AuthUser>) -> Result<Json<Vec<Blocked>>, ApiError> {
    let ids = state.store.blocked_by(user.id).await?;
    let profiles = state.store.users(&ids).await?;
    Ok(Json(ids.iter().filter_map(|id| profiles.get(id).map(|p| Blocked { id: *id, username: p.username.clone() })).collect()))
}

/// Blocks someone: the contact goes, and neither can message, call or find the other.
pub async fn block_user(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Path(other_id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    if other_id == user.id {
        return Err(ApiError::BadRequest("You cannot block yourself.".into()));
    }
    if !state.limits.allow("block", user.id, 60, Duration::from_secs(60 * 60)).await {
        return Err(ApiError::TooManyRequests("Too many changes. Try again later.".into()));
    }
    if state.store.user(other_id).await?.is_none() {
        return Err(ApiError::NotFound("User not found.".into()));
    }
    state.store.block(user.id, other_id).await?;
    forget_friends(&state, &[user.id, other_id]).await;
    // They see it as the contact being removed; being blocked is never announced.
    publish(&state, EventTarget::User(other_id), "friend.removed", json!({ "by": user.id }));
    Ok(Json(json!({ "success": true })))
}

pub async fn unblock_user(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Path(other_id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    state.store.unblock(user.id, other_id).await?;
    Ok(Json(json!({ "success": true })))
}

pub async fn remove_friend(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Path(friend_id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    state.store.remove_friendship(user.id, friend_id).await?;
    forget_friends(&state, &[user.id, friend_id]).await;
    publish(&state, EventTarget::User(friend_id), "friend.removed", json!({ "by": user.id }));
    Ok(Json(json!({ "success": true })))
}

#[derive(Serialize)]
pub struct SearchResult {
    id: Uuid,
    username: String,
    /// `friends`, `pending` (you asked), `incoming` (they asked) or `none`.
    relation: &'static str,
}

#[derive(Deserialize)]
pub struct SearchQuery {
    q: Option<String>,
}

pub async fn search_users(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    axum::extract::Query(query): axum::extract::Query<SearchQuery>,
) -> Result<Json<Vec<SearchResult>>, ApiError> {
    if !state.limits.allow("user-search", user.id, 60, Duration::from_secs(60)).await {
        return Err(ApiError::TooManyRequests("Too many searches. Try again shortly.".into()));
    }
    let search = normalize_search(query.q.as_deref().unwrap_or(""));
    if search.len() < 2 {
        return Ok(Json(Vec::new()));
    }

    let matches = state.store.search_usernames(&search, 20).await?;
    if matches.is_empty() {
        return Ok(Json(Vec::new()));
    }
    let friends = friends_of(&state, user.id).await?;
    let mine = state.store.sent_requests(user.id).await?;
    let incoming = state.store.pending_requests(user.id, true).await?;
    // Blocked in either direction: invisible to each other in search.
    let (blocked, blocking) = tokio::try_join!(state.store.blocked_by(user.id), state.store.blocking(user.id))?;

    Ok(Json(
        matches
            .into_iter()
            .filter(|(_, id)| *id != user.id)
            .filter(|(_, id)| !blocked.contains(id) && !blocking.contains(id))
            // Someone who said no twice stops being findable by that person.
            .filter(|(_, id)| !mine.iter().any(|request| request.receiver_id == *id && request.status == RequestStatus::Blocked))
            .map(|(username, id)| {
                let relation = if friends.contains_key(&id) {
                    "friends"
                } else if mine.iter().any(|request| request.receiver_id == id && request.status == RequestStatus::Pending) {
                    "pending"
                } else if incoming.iter().any(|request| request.sender_id == id) {
                    "incoming"
                } else {
                    "none"
                };
                SearchResult { id, username, relation }
            })
            .collect(),
    ))
}

/// Lowercase, without a leading `@`, and only characters a username can contain.
pub fn normalize_search(raw: &str) -> String {
    raw.trim()
        .trim_start_matches('@')
        .to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == '_')
        .take(20)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::normalize_search;

    #[test]
    fn search_terms_are_reduced_to_username_characters() {
        assert_eq!(normalize_search("  @Ada_O "), "ada_o");
        assert_eq!(normalize_search("ad a;--"), "ada");
        assert_eq!(normalize_search(&"x".repeat(40)).len(), 20);
    }
}
