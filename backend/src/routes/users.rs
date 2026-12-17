//! The signed-in account and other people's public profiles.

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
    routes::friends::forget_friends,
    ws::{EventTarget, publish},
};

#[derive(Serialize)]
pub struct Me {
    id: Uuid,
    username: String,
    hide_last_seen: bool,
    hide_online: bool,
    bio: String,
    /// Shown in Explore right now.
    explore: bool,
    created_at: DateTime<Utc>,
}

pub async fn get_me(State(state): State<AppState>, Extension(user): Extension<AuthUser>) -> Result<Json<Me>, ApiError> {
    let (me, spot) = tokio::try_join!(state.store.user(user.id), state.store.spot(user.id))?;
    let me = me.ok_or(ApiError::Unauthorized)?;
    Ok(Json(Me {
        id: me.id,
        username: me.username,
        hide_last_seen: me.hide_last_seen,
        hide_online: me.hide_online,
        bio: me.bio,
        explore: spot.is_some(),
        created_at: me.created_at,
    }))
}

#[derive(Deserialize)]
pub struct ProfileInput {
    bio: String,
}

/// The short line shown under the username, in Explore and on the profile.
pub async fn update_profile(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Json(input): Json<ProfileInput>,
) -> Result<Json<Value>, ApiError> {
    if input.bio.chars().count() > 1000 {
        return Err(ApiError::BadRequest("That bio is too long.".into()));
    }
    if !state.limits.allow("profile", user.id, 20, std::time::Duration::from_secs(60 * 60)).await {
        return Err(ApiError::TooManyRequests("Too many profile changes. Try again later.".into()));
    }
    let bio = crate::routes::explore::clean_bio(&input.bio);
    state.store.set_bio(user.id, &bio).await?;
    Ok(Json(json!({ "success": true, "bio": bio })))
}

#[derive(Deserialize)]
pub struct PrivacyInput {
    hide_last_seen: Option<bool>,
    hide_online: Option<bool>,
}

pub async fn update_privacy(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Json(input): Json<PrivacyInput>,
) -> Result<Json<Value>, ApiError> {
    if let Some(hide) = input.hide_last_seen {
        state.store.set_hide_last_seen(user.id, hide).await?;
    }
    if let Some(hide) = input.hide_online {
        state.store.set_hide_online(user.id, hide).await?;
        crate::ws::remember_hide_online(&state, user.id, hide).await;
    }
    let me = state.store.user(user.id).await?.ok_or(ApiError::Unauthorized)?;
    Ok(Json(json!({ "success": true, "hide_last_seen": me.hide_last_seen, "hide_online": me.hide_online })))
}

/// Deletes the account everywhere on the server and frees the username.
/// Chats on phones are not touched: the server never had them.
pub async fn delete_me(State(state): State<AppState>, Extension(user): Extension<AuthUser>) -> Result<Json<Value>, ApiError> {
    let me = state.store.user(user.id).await?.ok_or(ApiError::Unauthorized)?;
    // Leave every group first, so no group keeps a member who no longer exists.
    for group in state.store.groups_for(user.id).await? {
        let mut left = group.clone();
        left.members.retain(|id| *id != user.id);
        left.admins.retain(|id| *id != user.id);
        if left.admins.is_empty()
            && let Some(next) = left.members.first().copied()
        {
            left.admins.push(next);
        }
        if left.members.is_empty() {
            state.store.delete_group(&left).await?;
        } else if state.store.save_group_members(&left).await? {
            for member in &left.members {
                publish(&state, EventTarget::User(*member), "group.updated", json!({ "id": left.id }));
            }
        }
    }
    let former_friends = state.store.delete_account(&me).await?;
    crate::auth::forget_username(&state, user.id).await;
    state.auth.revoke_user(user.id).await;
    publish(&state, EventTarget::User(user.id), crate::ws::ACCOUNT_CLOSED, json!({}));
    let mut touched = former_friends.clone();
    touched.push(user.id);
    forget_friends(&state, &touched).await;
    for friend in former_friends {
        publish(&state, EventTarget::User(friend), "friend.removed", json!({ "by": user.id }));
    }
    Ok(Json(json!({ "success": true })))
}

#[derive(Serialize)]
pub struct PublicProfile {
    id: Uuid,
    username: String,
    identity_pk: String,
    kex_pk: String,
    kex_key_signature: String,
}

/// Public keys are public by design; the client verifies the signed binding itself.
pub async fn get_user(
    State(state): State<AppState>,
    Extension(_user): Extension<AuthUser>,
    Path(id): Path<Uuid>,
) -> Result<Json<PublicProfile>, ApiError> {
    let profile = state.store.user(id).await?.ok_or_else(|| ApiError::NotFound("User not found.".into()))?;
    Ok(Json(PublicProfile {
        id: profile.id,
        username: profile.username,
        identity_pk: profile.identity_pk,
        kex_pk: profile.kex_pk,
        kex_key_signature: profile.kex_key_signature,
    }))
}

#[derive(Deserialize)]
pub struct DeviceInput {
    token: String,
    #[serde(default = "android")]
    platform: String,
}

fn android() -> String {
    "android".into()
}

fn valid_token(token: &str) -> bool {
    (20..=4096).contains(&token.len()) && token.chars().all(|c| c.is_ascii_graphic())
}

/// Registers this phone's push token, so closed apps still hear about messages and calls.
pub async fn register_device(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Json(input): Json<DeviceInput>,
) -> Result<Json<Value>, ApiError> {
    if !valid_token(&input.token) || input.platform != "android" {
        return Err(ApiError::BadRequest("That push token is not valid.".into()));
    }
    if !state.limits.allow("device", user.id, 20, std::time::Duration::from_secs(60 * 60)).await {
        return Err(ApiError::TooManyRequests("Too many device updates. Try again later.".into()));
    }
    state.store.put_device(user.id, &input.token, &input.platform).await?;
    Ok(Json(json!({ "success": true })))
}

#[derive(Deserialize)]
pub struct RemoveDeviceInput {
    token: String,
}

pub async fn remove_device(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Json(input): Json<RemoveDeviceInput>,
) -> Result<Json<Value>, ApiError> {
    if valid_token(&input.token) {
        state.store.remove_device(user.id, &input.token).await?;
    }
    Ok(Json(json!({ "success": true })))
}

#[cfg(test)]
mod tests {
    use super::valid_token;

    #[test]
    fn push_tokens_must_look_like_tokens() {
        assert!(valid_token(&"a".repeat(140)));
        assert!(!valid_token("short"));
        assert!(!valid_token(&format!("{} spaces", "a".repeat(30))));
    }
}
