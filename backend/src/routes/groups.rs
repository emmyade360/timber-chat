//! Group chats.
//!
//! The server keeps the member list, the roles and the invite code. It never
//! holds a group key: a message is sealed separately for each other member with
//! the pair key those two phones already share, so a group of N costs N-1 sealed
//! copies. That is why groups are capped at `MAX_GROUP_MEMBERS`.
//!
//! Public groups can be found by name and anyone with the link walks in. Private
//! groups are not listed, but their link works the same way. An admin who removes
//! someone bans them from the link; only an admin can let them back in.

use std::time::Duration;

use axum::{
    Json,
    extract::{Extension, Path, Query, State},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Utc};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{
    AppState,
    auth::AuthUser,
    error::ApiError,
    fcm::Push,
    store::{Group, MAX_GROUP_MEMBERS, MAX_GROUP_NAME, NewItem, Visibility, normalize_group_name},
    ws::{EventTarget, notify, publish},
};

/// Attempts at the read-change-write cycle when two admins act at the same moment.
const SAVE_ATTEMPTS: usize = 4;
const INVITE_BYTES: usize = 12;
const MAX_SEARCH_RESULTS: u32 = 20;

fn invite_code() -> String {
    let mut raw = [0u8; INVITE_BYTES];
    rand::thread_rng().fill_bytes(&mut raw);
    URL_SAFE_NO_PAD.encode(raw)
}

/// A group name that is safe to show: one line, trimmed, never empty.
fn clean_name(raw: &str) -> Result<String, ApiError> {
    let name: String = raw.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() || name.chars().count() > MAX_GROUP_NAME {
        return Err(ApiError::BadRequest(format!("A group name needs 1 to {MAX_GROUP_NAME} characters.")));
    }
    Ok(name)
}

#[derive(Serialize)]
pub struct MemberView {
    id: Uuid,
    username: String,
    identity_pk: String,
    kex_pk: String,
    kex_key_signature: String,
    admin: bool,
}

#[derive(Serialize)]
pub struct GroupView {
    id: Uuid,
    name: String,
    visibility: Visibility,
    invite_code: String,
    created_at: DateTime<Utc>,
    members: Vec<MemberView>,
}

/// Fills in each member's username and public keys, so the phone can seal for
/// them and check that their chat key really is theirs.
async fn view(state: &AppState, group: &Group) -> Result<GroupView, ApiError> {
    let profiles = state.store.users(&group.members).await?;
    let members = group
        .members
        .iter()
        .filter_map(|id| {
            let profile = profiles.get(id)?;
            Some(MemberView {
                id: *id,
                username: profile.username.clone(),
                identity_pk: profile.identity_pk.clone(),
                kex_pk: profile.kex_pk.clone(),
                kex_key_signature: profile.kex_key_signature.clone(),
                admin: group.is_admin(*id),
            })
        })
        .collect();
    Ok(GroupView {
        id: group.id,
        name: group.name.clone(),
        visibility: group.visibility.clone(),
        invite_code: group.invite_code.clone(),
        created_at: group.created_at,
        members,
    })
}

/// Tells every member (and anyone just removed) that the group changed.
async fn announce(state: &AppState, group: &Group, also: &[Uuid]) {
    let Ok(view) = view(state, group).await else { return };
    let payload = serde_json::to_value(&view).unwrap_or_else(|_| json!({ "id": group.id }));
    for member in group.members.iter().chain(also) {
        publish(state, EventTarget::User(*member), "group.updated", payload.clone());
    }
}

/// Reads the group, applies `change`, and writes it back only if nobody else
/// changed it meanwhile; otherwise it reads again and retries.
async fn mutate(
    state: &AppState,
    group_id: Uuid,
    change: impl Fn(&mut Group) -> Result<(), ApiError>,
) -> Result<Group, ApiError> {
    for _ in 0..SAVE_ATTEMPTS {
        let mut group = state.store.group(group_id).await?.ok_or_else(|| ApiError::NotFound("Group not found.".into()))?;
        change(&mut group)?;
        if state.store.save_group_members(&group).await? {
            return Ok(group);
        }
    }
    Err(ApiError::Conflict("The group was being changed. Try again.".into()))
}

async fn member_group(state: &AppState, user: Uuid, group_id: Uuid) -> Result<Group, ApiError> {
    let group = state.store.group(group_id).await?.ok_or_else(|| ApiError::NotFound("Group not found.".into()))?;
    if !group.is_member(user) {
        return Err(ApiError::NotFound("Group not found.".into()));
    }
    Ok(group)
}

fn require_admin(group: &Group, user: Uuid) -> Result<(), ApiError> {
    if group.is_admin(user) {
        return Ok(());
    }
    Err(ApiError::Forbidden("Only an admin can do that.".into()))
}

#[derive(Deserialize)]
pub struct CreateInput {
    name: String,
    /// "public" (listed in search) or "private".
    visibility: String,
}

pub async fn create(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Json(input): Json<CreateInput>,
) -> Result<Json<GroupView>, ApiError> {
    if !state.limits.allow("group-create", user.id, 10, Duration::from_secs(60 * 60)).await {
        return Err(ApiError::TooManyRequests("Too many new groups. Try again later.".into()));
    }
    let name = clean_name(&input.name)?;
    let visibility = Visibility::parse(&input.visibility).ok_or_else(|| ApiError::BadRequest("A group is public or private.".into()))?;
    let group = Group {
        id: Uuid::new_v4(),
        name,
        visibility,
        invite_code: invite_code(),
        created_by: user.id,
        created_at: Utc::now(),
        members: vec![user.id],
        admins: vec![user.id],
        banned: Vec::new(),
        update_time: None,
    };
    state.store.create_group(&group).await?;
    Ok(Json(view(&state, &group).await?))
}

pub async fn my_groups(State(state): State<AppState>, Extension(user): Extension<AuthUser>) -> Result<Json<Vec<GroupView>>, ApiError> {
    let groups = state.store.groups_for(user.id).await?;
    let mut out = Vec::with_capacity(groups.len());
    for group in &groups {
        out.push(view(&state, group).await?);
    }
    Ok(Json(out))
}

pub async fn get_group(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Path(group_id): Path<Uuid>,
) -> Result<Json<GroupView>, ApiError> {
    let group = member_group(&state, user.id, group_id).await?;
    Ok(Json(view(&state, &group).await?))
}

#[derive(Deserialize)]
pub struct DetailsInput {
    name: Option<String>,
    visibility: Option<String>,
}

/// Renames a group or changes who can find it. Admins only.
pub async fn update_group(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Path(group_id): Path<Uuid>,
    Json(input): Json<DetailsInput>,
) -> Result<Json<GroupView>, ApiError> {
    let mut group = member_group(&state, user.id, group_id).await?;
    require_admin(&group, user.id)?;
    let previous_name = group.name.clone();
    let was_public = group.visibility == Visibility::Public;
    if let Some(name) = input.name {
        group.name = clean_name(&name)?;
    }
    if let Some(visibility) = input.visibility {
        group.visibility = Visibility::parse(&visibility).ok_or_else(|| ApiError::BadRequest("A group is public or private.".into()))?;
    }
    state.store.save_group_details(&group, &previous_name, was_public).await?;
    announce(&state, &group, &[]).await;
    Ok(Json(view(&state, &group).await?))
}

#[derive(Deserialize)]
pub struct MemberInput {
    user_id: Uuid,
}

/// An admin adds someone. This also lifts a ban, which is the only way back in
/// for a person who was removed.
pub async fn add_member(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Path(group_id): Path<Uuid>,
    Json(input): Json<MemberInput>,
) -> Result<Json<GroupView>, ApiError> {
    let existing = member_group(&state, user.id, group_id).await?;
    require_admin(&existing, user.id)?;
    if state.store.user(input.user_id).await?.is_none() {
        return Err(ApiError::NotFound("User not found.".into()));
    }
    if state.store.blocked_between(user.id, input.user_id).await? {
        return Err(ApiError::NotFound("User not found.".into()));
    }
    let added = input.user_id;
    let group = mutate(&state, group_id, move |group| {
        if group.is_member(added) {
            return Err(ApiError::Conflict("They are already in this group.".into()));
        }
        if group.members.len() >= MAX_GROUP_MEMBERS {
            return Err(ApiError::Conflict(format!("A group holds up to {MAX_GROUP_MEMBERS} people.")));
        }
        group.members.push(added);
        group.banned.retain(|id| *id != added);
        Ok(())
    })
    .await?;
    announce(&state, &group, &[]).await;
    notify(&state, added, Push::GroupInvite { group_name: group.name.clone(), by_username: user.username.clone() }).await;
    Ok(Json(view(&state, &group).await?))
}

/// An admin removes somebody, or anybody removes themselves (leaving).
pub async fn remove_member(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Path((group_id, member_id)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>, ApiError> {
    let existing = member_group(&state, user.id, group_id).await?;
    let leaving = member_id == user.id;
    if !leaving {
        require_admin(&existing, user.id)?;
    }
    let group = mutate(&state, group_id, move |group| {
        if !group.is_member(member_id) {
            return Err(ApiError::NotFound("They are not in this group.".into()));
        }
        group.members.retain(|id| *id != member_id);
        group.admins.retain(|id| *id != member_id);
        // Removed by an admin: the link stops working for them until an admin
        // adds them back. Leaving on your own does not ban you.
        if !leaving && !group.is_banned(member_id) {
            group.banned.push(member_id);
        }
        // Never leave a group with members but no admin.
        if group.admins.is_empty()
            && let Some(next) = group.members.first().copied()
        {
            group.admins.push(next);
        }
        Ok(())
    })
    .await?;

    if group.members.is_empty() {
        state.store.delete_group(&group).await?;
    } else {
        announce(&state, &group, &[member_id]).await;
    }
    publish(&state, EventTarget::User(member_id), "group.removed", json!({ "group_id": group_id }));
    Ok(Json(json!({ "success": true })))
}

/// Makes another member an admin. Admins only.
pub async fn add_admin(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Path((group_id, member_id)): Path<(Uuid, Uuid)>,
) -> Result<Json<GroupView>, ApiError> {
    let existing = member_group(&state, user.id, group_id).await?;
    require_admin(&existing, user.id)?;
    let group = mutate(&state, group_id, move |group| {
        if !group.is_member(member_id) {
            return Err(ApiError::NotFound("They are not in this group.".into()));
        }
        if !group.is_admin(member_id) {
            group.admins.push(member_id);
        }
        Ok(())
    })
    .await?;
    announce(&state, &group, &[]).await;
    Ok(Json(view(&state, &group).await?))
}

#[derive(Serialize)]
pub struct InvitePreview {
    id: Uuid,
    name: String,
    visibility: Visibility,
    members: usize,
    /// Already in it: the app opens the chat instead of offering to join.
    joined: bool,
}

/// What a link shows before joining. Needs an account, but not membership.
pub async fn preview_invite(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Path(code): Path<String>,
) -> Result<Json<InvitePreview>, ApiError> {
    if !state.limits.allow("group-invite", user.id, 60, Duration::from_secs(60 * 60)).await {
        return Err(ApiError::TooManyRequests("Too many invite links. Try again later.".into()));
    }
    let group = state.store.group_by_invite(&code).await?.ok_or_else(|| ApiError::NotFound("That invite link is not valid.".into()))?;
    if group.is_banned(user.id) {
        return Err(ApiError::Forbidden("An admin removed you from this group. Only an admin can add you back.".into()));
    }
    Ok(Json(InvitePreview {
        id: group.id,
        name: group.name.clone(),
        visibility: group.visibility.clone(),
        members: group.members.len(),
        joined: group.is_member(user.id),
    }))
}

/// Joining with a link: straight in, unless an admin removed you.
pub async fn join(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Path(code): Path<String>,
) -> Result<Json<GroupView>, ApiError> {
    if !state.limits.allow("group-join", user.id, 30, Duration::from_secs(60 * 60)).await {
        return Err(ApiError::TooManyRequests("Too many joins. Try again later.".into()));
    }
    let found = state.store.group_by_invite(&code).await?.ok_or_else(|| ApiError::NotFound("That invite link is not valid.".into()))?;
    let me = user.id;
    let group = mutate(&state, found.id, move |group| {
        if group.is_banned(me) {
            return Err(ApiError::Forbidden("An admin removed you from this group. Only an admin can add you back.".into()));
        }
        if group.is_member(me) {
            return Ok(());
        }
        if group.members.len() >= MAX_GROUP_MEMBERS {
            return Err(ApiError::Conflict(format!("A group holds up to {MAX_GROUP_MEMBERS} people.")));
        }
        group.members.push(me);
        Ok(())
    })
    .await?;
    announce(&state, &group, &[]).await;
    Ok(Json(view(&state, &group).await?))
}

#[derive(Deserialize)]
pub struct SearchQuery {
    q: Option<String>,
}

#[derive(Serialize)]
pub struct GroupResult {
    id: Uuid,
    name: String,
    members: usize,
    joined: bool,
    invite_code: String,
}

/// Public groups whose name starts with the search. Private ones never appear.
pub async fn search(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Query(query): Query<SearchQuery>,
) -> Result<Json<Vec<GroupResult>>, ApiError> {
    if !state.limits.allow("group-search", user.id, 60, Duration::from_secs(60)).await {
        return Err(ApiError::TooManyRequests("Too many searches. Try again shortly.".into()));
    }
    let search = normalize_group_name(query.q.as_deref().unwrap_or(""));
    if search.len() < 2 {
        return Ok(Json(Vec::new()));
    }
    let ids = state.store.search_groups(&search, MAX_SEARCH_RESULTS).await?;
    let mut out = Vec::new();
    for id in ids {
        let Some(group) = state.store.group(id).await? else { continue };
        // The index can lag a rename or a switch to private; the group itself decides.
        if group.visibility != Visibility::Public || group.is_banned(user.id) {
            continue;
        }
        out.push(GroupResult {
            id: group.id,
            name: group.name.clone(),
            members: group.members.len(),
            joined: group.is_member(user.id),
            invite_code: group.invite_code.clone(),
        });
    }
    Ok(Json(out))
}

#[derive(Deserialize)]
pub struct SealedFor {
    to: Uuid,
    envelope_version: i16,
    nonce: String,
    ciphertext: String,
}

#[derive(Deserialize)]
pub struct GroupMessageInput {
    client_id: Option<String>,
    /// One sealed copy per other member.
    items: Vec<SealedFor>,
}

/// A group message: the phone sends one sealed copy per member, and the server
/// files each in that member's inbox. It cannot read any of them.
pub async fn send_message(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Path(group_id): Path<Uuid>,
    Json(input): Json<GroupMessageInput>,
) -> Result<Json<Value>, ApiError> {
    let group = member_group(&state, user.id, group_id).await?;
    if !state.limits.allow("group-send", user.id, 60, Duration::from_secs(60)).await {
        return Err(ApiError::TooManyRequests("Too many messages. Slow down and try again.".into()));
    }
    if input.items.len() > MAX_GROUP_MEMBERS {
        return Err(ApiError::BadRequest("Too many copies in one message.".into()));
    }
    if input.client_id.as_ref().is_some_and(|id| id.len() > 64) {
        return Err(ApiError::BadRequest("client_id is too long".into()));
    }

    let mut sent = 0;
    for item in input.items {
        if item.to == user.id || !group.is_member(item.to) {
            continue;
        }
        crate::ws::validate_envelope_public(item.envelope_version, &item.nonce, &item.ciphertext)?;
        let stored = state
            .store
            .push_item(
                item.to,
                user.id,
                &group_id.to_string(),
                NewItem::Message {
                    envelope_version: i64::from(item.envelope_version),
                    nonce: item.nonce,
                    ciphertext: item.ciphertext,
                    client_id: input.client_id.clone(),
                },
            )
            .await?;
        publish(&state, EventTarget::User(item.to), "inbox.items", json!({ "items": [stored.clone()] }));
        notify(&state, item.to, Push::Message { from_username: format!("{} · {}", group.name, user.username), item: stored }).await;
        sent += 1;
    }
    Ok(Json(json!({ "success": true, "delivered": sent })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn group_names_are_tidied_to_one_line() {
        assert_eq!(clean_name("  Lagos   Runners\nclub ").unwrap(), "Lagos Runners club");
        assert!(clean_name("   ").is_err());
        assert!(clean_name(&"a".repeat(MAX_GROUP_NAME + 1)).is_err());
        assert_eq!(clean_name(&"é".repeat(MAX_GROUP_NAME)).unwrap().chars().count(), MAX_GROUP_NAME);
    }

    #[test]
    fn a_name_is_found_however_it_was_typed() {
        assert_eq!(normalize_group_name("  Lagos   Runners "), "lagos runners");
        assert_eq!(normalize_group_name("LAGOS RUNNERS"), normalize_group_name("lagos runners"));
    }

    #[test]
    fn invite_codes_are_long_and_unguessable() {
        let first = invite_code();
        assert_eq!(first.len(), 16, "12 bytes in base64url");
        assert_ne!(first, invite_code());
        assert!(first.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    }
}
