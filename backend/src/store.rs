//! Everything TimberChat keeps on the server, in Firestore.
//!
//! No messages are stored here for longer than it takes the recipient's phone to
//! collect them. What stays is the minimum that routing needs:
//!
//! | collection        | document id            | holds                                             |
//! |-------------------|------------------------|---------------------------------------------------|
//! | `users`           | account id             | username, public keys, last seen, privacy flag    |
//! | `usernames`       | username               | the account id (one claim per name)               |
//! | `friend_requests` | `<sender>_<receiver>`  | status, attempts                                  |
//! | `friendships`     | `<low id>_<high id>`   | both ids and the conversation id                  |
//! | `devices`         | hash of the push token | owner, push token                                 |
//! | `inbox`           | `<recipient>_<item>`   | a sealed message or a read receipt, until acked   |
//! | `explore`         | account id             | opted-in only: username, bio, a ~1 km rounded spot |

use std::collections::HashMap;

use chrono::{DateTime, Duration, SubsecRound, Utc};
use serde::Serialize;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{
    error::ApiError,
    fields,
    firestore::{Doc, Filter, Firestore, Write, value},
};

pub const USERS: &str = "users";
pub const USERNAMES: &str = "usernames";
pub const REQUESTS: &str = "friend_requests";
pub const FRIENDSHIPS: &str = "friendships";
pub const DEVICES: &str = "devices";
pub const INBOX: &str = "inbox";
pub const EXPLORE: &str = "explore";
pub const BLOCKS: &str = "blocks";
pub const GROUPS: &str = "groups";
/// Invite code -> group, so a link is one lookup.
pub const GROUP_INVITES: &str = "group_invites";
/// `{name}#{group id}` -> group, so public groups can be found by name.
pub const GROUP_NAMES: &str = "group_names";

/// Every message is sealed once per member, so a group costs one write per other
/// member. That is what keeps the cap low.
pub const MAX_GROUP_MEMBERS: usize = 32;
pub const MAX_GROUP_NAME: usize = 40;

/// A sealed message waits at most this long for its recipient's phone.
pub const INBOX_RETENTION_DAYS: i64 = 30;
const QUERY_LIMIT: u32 = 500;
const MAX_WRITES_PER_COMMIT: usize = 400;

#[derive(Clone, Debug)]
pub struct User {
    pub id: Uuid,
    pub username: String,
    pub identity_pk: String,
    pub kex_pk: String,
    pub kex_key_signature: String,
    pub created_at: DateTime<Utc>,
    pub last_seen: Option<DateTime<Utc>>,
    pub hide_last_seen: bool,
    /// Contacts never see this account as online.
    pub hide_online: bool,
    pub bio: String,
}

impl User {
    fn from_doc(doc: &Doc) -> Option<Self> {
        Some(Self {
            id: doc.id.parse().ok()?,
            username: doc.str("username")?,
            identity_pk: doc.str("identity_pk")?,
            kex_pk: doc.str("kex_pk")?,
            kex_key_signature: doc.str("kex_key_signature")?,
            created_at: doc.time("created_at").unwrap_or_else(Utc::now),
            last_seen: doc.time("last_seen"),
            hide_last_seen: doc.boolean("hide_last_seen").unwrap_or(false),
            hide_online: doc.boolean("hide_online").unwrap_or(false),
            bio: doc.str("bio").unwrap_or_default(),
        })
    }
}

pub enum Registration {
    Created,
    UsernameTaken,
    AccountExists(String),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RequestStatus {
    Pending,
    Rejected,
    Blocked,
    Accepted,
}

impl RequestStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Rejected => "rejected",
            Self::Blocked => "blocked",
            Self::Accepted => "accepted",
        }
    }
    fn parse(raw: &str) -> Option<Self> {
        Some(match raw {
            "pending" => Self::Pending,
            "rejected" => Self::Rejected,
            "blocked" => Self::Blocked,
            "accepted" => Self::Accepted,
            _ => return None,
        })
    }
}

#[derive(Clone, Debug)]
pub struct FriendRequest {
    pub id: String,
    pub sender_id: Uuid,
    pub receiver_id: Uuid,
    pub status: RequestStatus,
    pub attempts: i64,
    pub created_at: DateTime<Utc>,
    update_time: Option<String>,
}

impl FriendRequest {
    fn from_doc(doc: &Doc) -> Option<Self> {
        Some(Self {
            id: doc.id.clone(),
            sender_id: doc.str("sender_id")?.parse().ok()?,
            receiver_id: doc.str("receiver_id")?.parse().ok()?,
            status: RequestStatus::parse(&doc.str("status")?)?,
            attempts: doc.int("attempts").unwrap_or(1),
            created_at: doc.time("created_at").unwrap_or_else(Utc::now),
            update_time: doc.update_time.clone(),
        })
    }
}

pub fn request_id(sender: Uuid, receiver: Uuid) -> String {
    format!("{sender}_{receiver}")
}

/// Canonical, order-independent id for a pair of accounts.
pub fn pair_id(first: Uuid, second: Uuid) -> String {
    let (low, high) = if first.to_string() <= second.to_string() { (first, second) } else { (second, first) };
    format!("{low}_{high}")
}

fn device_id(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    digest.iter().take(16).map(|byte| format!("{byte:02x}")).collect()
}

/// An inbox document id this recipient may delete: exactly `<recipient>_<uuid>`.
/// Ids become Firestore document paths, so nothing else (no `/`, no `..`) gets through.
fn is_own_item(recipient: Uuid, id: &str) -> bool {
    id.split_once('_').is_some_and(|(owner, item)| owner.parse::<Uuid>().ok() == Some(recipient) && item.parse::<Uuid>().is_ok())
        && id.len() == 73
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Visibility {
    /// Listed in search; anyone with the link walks in.
    Public,
    /// Not listed; the link still works for anyone who has it.
    Private,
}

impl Visibility {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Public => "public",
            Self::Private => "private",
        }
    }
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "public" => Some(Self::Public),
            "private" => Some(Self::Private),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Group {
    pub id: Uuid,
    pub name: String,
    pub visibility: Visibility,
    /// Shared in the invite link. It never changes, so an old link keeps working.
    pub invite_code: String,
    pub created_by: Uuid,
    pub created_at: DateTime<Utc>,
    pub members: Vec<Uuid>,
    pub admins: Vec<Uuid>,
    /// Removed by an admin: the link no longer lets them back in on their own.
    pub banned: Vec<Uuid>,
    #[serde(skip)]
    pub update_time: Option<String>,
}

impl Group {
    fn ids(doc: &Doc, field: &str) -> Vec<Uuid> {
        doc.strings(field).iter().filter_map(|id| id.parse().ok()).collect()
    }

    fn from_doc(doc: &Doc) -> Option<Self> {
        Some(Self {
            id: doc.id.parse().ok()?,
            name: doc.str("name")?,
            visibility: Visibility::parse(&doc.str("visibility")?)?,
            invite_code: doc.str("invite_code")?,
            created_by: doc.str("created_by")?.parse().ok()?,
            created_at: doc.time("created_at").unwrap_or_else(Utc::now),
            members: Self::ids(doc, "members"),
            admins: Self::ids(doc, "admins"),
            banned: Self::ids(doc, "banned"),
            update_time: doc.update_time.clone(),
        })
    }

    pub fn is_member(&self, user: Uuid) -> bool {
        self.members.contains(&user)
    }
    pub fn is_admin(&self, user: Uuid) -> bool {
        self.admins.contains(&user)
    }
    pub fn is_banned(&self, user: Uuid) -> bool {
        self.banned.contains(&user)
    }
}

fn id_strings(ids: &[Uuid]) -> Vec<String> {
    ids.iter().map(Uuid::to_string).collect()
}

/// The lookup key for a public group's name: lowercase, spaces collapsed.
pub fn normalize_group_name(raw: &str) -> String {
    raw.trim().to_lowercase().split_whitespace().collect::<Vec<_>>().join(" ")
}

fn group_name_id(name: &str, group: Uuid) -> String {
    format!("{}#{group}", normalize_group_name(name))
}

/// One item waiting in somebody's inbox.
#[derive(Clone, Debug, Serialize)]
pub struct InboxItem {
    /// The document id: `<recipient>_<uuid>`. The recipient acks with it.
    pub id: String,
    pub kind: String,
    pub from: Uuid,
    pub conversation_id: String,
    pub created_at: DateTime<Utc>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub envelope_version: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nonce: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ciphertext: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub message_ids: Vec<String>,
}

impl InboxItem {
    fn from_doc(doc: &Doc) -> Option<Self> {
        Some(Self {
            id: doc.id.clone(),
            kind: doc.str("kind")?,
            from: doc.str("from")?.parse().ok()?,
            conversation_id: doc.str("conversation_id")?,
            created_at: doc.time("created_at").unwrap_or_else(Utc::now),
            envelope_version: doc.int("envelope_version"),
            nonce: doc.str("nonce"),
            ciphertext: doc.str("ciphertext"),
            client_id: doc.str("client_id"),
            message_ids: doc.strings("message_ids"),
        })
    }
}

/// Someone who turned Explore on, at their rounded spot.
#[derive(Clone, Debug)]
pub struct Spot {
    pub user_id: Uuid,
    pub username: String,
    pub bio: String,
    pub lat: f64,
    pub lon: f64,
    pub updated_at: DateTime<Utc>,
}

impl Spot {
    fn from_doc(doc: &Doc) -> Option<Self> {
        Some(Self {
            user_id: doc.id.parse().ok()?,
            username: doc.str("username")?,
            bio: doc.str("bio").unwrap_or_default(),
            lat: doc.double("lat")?,
            lon: doc.double("lon")?,
            updated_at: doc.time("updated_at").unwrap_or_else(Utc::now),
        })
    }
}

/// What a new inbox item carries.
pub enum NewItem {
    Message { envelope_version: i64, nonce: String, ciphertext: String, client_id: Option<String> },
    Read { message_ids: Vec<String> },
}

#[derive(Clone)]
pub struct Store {
    pub fs: Firestore,
}

impl Store {
    pub fn new(fs: Firestore) -> Self {
        Self { fs }
    }

    // --- accounts ---------------------------------------------------------

    pub async fn user(&self, id: Uuid) -> Result<Option<User>, ApiError> {
        Ok(self.fs.get(USERS, &id.to_string()).await?.as_ref().and_then(User::from_doc))
    }

    pub async fn users(&self, ids: &[Uuid]) -> Result<HashMap<Uuid, User>, ApiError> {
        let ids: Vec<String> = ids.iter().map(Uuid::to_string).collect();
        Ok(self.fs.get_many(USERS, &ids).await?.iter().filter_map(User::from_doc).map(|user| (user.id, user)).collect())
    }

    pub async fn register(&self, user: &User) -> Result<Registration, ApiError> {
        if let Some(existing) = self.user(user.id).await? {
            return Ok(Registration::AccountExists(existing.username));
        }
        let created = self
            .fs
            .commit(vec![
                Write::Create {
                    collection: USERNAMES,
                    id: user.username.clone(),
                    fields: fields![("user_id", value::string(user.id.to_string()))],
                },
                Write::Create {
                    collection: USERS,
                    id: user.id.to_string(),
                    fields: fields![
                        ("username", value::string(&user.username)),
                        ("identity_pk", value::string(&user.identity_pk)),
                        ("kex_pk", value::string(&user.kex_pk)),
                        ("kex_key_signature", value::string(&user.kex_key_signature)),
                        ("created_at", value::time(user.created_at)),
                        ("hide_last_seen", value::boolean(false)),
                        ("hide_online", value::boolean(false)),
                    ],
                },
            ])
            .await?;
        if created {
            return Ok(Registration::Created);
        }
        // Either the name was taken or a concurrent registration of the same key won.
        Ok(match self.user(user.id).await? {
            Some(existing) => Registration::AccountExists(existing.username),
            None => Registration::UsernameTaken,
        })
    }

    pub async fn set_last_seen(&self, id: Uuid, at: DateTime<Utc>) -> Result<(), ApiError> {
        self.fs.update(USERS, &id.to_string(), fields![("last_seen", value::time(at))]).await.map(|_| ())
    }

    pub async fn set_hide_last_seen(&self, id: Uuid, hide: bool) -> Result<(), ApiError> {
        self.fs.update(USERS, &id.to_string(), fields![("hide_last_seen", value::boolean(hide))]).await.map(|_| ())
    }

    pub async fn set_hide_online(&self, id: Uuid, hide: bool) -> Result<(), ApiError> {
        self.fs.update(USERS, &id.to_string(), fields![("hide_online", value::boolean(hide))]).await.map(|_| ())
    }

    // --- blocks -----------------------------------------------------------

    /// Blocks `other` for `user`: the friendship and any requests between them go
    /// too, so neither can reach the other until it is lifted.
    pub async fn block(&self, user: Uuid, other: Uuid) -> Result<(), ApiError> {
        self.fs
            .set(
                BLOCKS,
                &request_id(user, other),
                fields![
                    ("blocker_id", value::string(user.to_string())),
                    ("blocked_id", value::string(other.to_string())),
                    ("created_at", value::time(Utc::now())),
                ],
            )
            .await?;
        self.remove_friendship(user, other).await
    }

    pub async fn unblock(&self, user: Uuid, other: Uuid) -> Result<(), ApiError> {
        self.fs.delete(BLOCKS, &request_id(user, other)).await
    }

    /// Whether either of the two has blocked the other.
    pub async fn blocked_between(&self, first: Uuid, second: Uuid) -> Result<bool, ApiError> {
        let (forward, back) = (request_id(first, second), request_id(second, first));
        let (one, two) = tokio::try_join!(self.fs.get(BLOCKS, &forward), self.fs.get(BLOCKS, &back))?;
        Ok(one.is_some() || two.is_some())
    }

    /// The accounts this user has blocked.
    pub async fn blocked_by(&self, user: Uuid) -> Result<Vec<Uuid>, ApiError> {
        Ok(self
            .fs
            .query(BLOCKS, vec![Filter::eq("blocker_id", value::string(user.to_string()))], QUERY_LIMIT)
            .await?
            .iter()
            .filter_map(|doc| doc.str("blocked_id").and_then(|id| id.parse().ok()))
            .collect())
    }

    /// The accounts that have blocked this user (they must stay hidden from them).
    pub async fn blocking(&self, user: Uuid) -> Result<Vec<Uuid>, ApiError> {
        Ok(self
            .fs
            .query(BLOCKS, vec![Filter::eq("blocked_id", value::string(user.to_string()))], QUERY_LIMIT)
            .await?
            .iter()
            .filter_map(|doc| doc.str("blocker_id").and_then(|id| id.parse().ok()))
            .collect())
    }

    pub async fn set_bio(&self, id: Uuid, bio: &str) -> Result<(), ApiError> {
        self.fs.update(USERS, &id.to_string(), fields![("bio", value::string(bio))]).await?;
        // Keep an Explore card in step; there may be none.
        self.fs.update(EXPLORE, &id.to_string(), fields![("bio", value::string(bio))]).await?;
        Ok(())
    }

    // --- explore ----------------------------------------------------------

    /// Shows this account in Explore at `spot` (already rounded), indexed by
    /// every grid cell the search may ask for.
    pub async fn put_spot(&self, spot: &Spot, cells: &[(&'static str, String)]) -> Result<(), ApiError> {
        let mut fields = fields![
            ("username", value::string(&spot.username)),
            ("bio", value::string(&spot.bio)),
            ("lat", value::double(spot.lat)),
            ("lon", value::double(spot.lon)),
            ("updated_at", value::time(spot.updated_at)),
        ];
        for (name, cell) in cells {
            fields.insert((*name).to_owned(), value::string(cell));
        }
        self.fs.set(EXPLORE, &spot.user_id.to_string(), fields).await
    }

    pub async fn spot(&self, id: Uuid) -> Result<Option<Spot>, ApiError> {
        Ok(self.fs.get(EXPLORE, &id.to_string()).await?.as_ref().and_then(Spot::from_doc))
    }

    /// Spots in any of `cells` of the grid stored as `field`.
    pub async fn spots_in(&self, field: &'static str, cells: &[String], limit: u32) -> Result<Vec<Spot>, ApiError> {
        Ok(self
            .fs
            .query(EXPLORE, vec![Filter::is_in(field, value::strings(cells.iter().cloned()))], limit)
            .await?
            .iter()
            .filter_map(Spot::from_doc)
            .collect())
    }

    pub async fn remove_spot(&self, id: Uuid) -> Result<(), ApiError> {
        self.fs.delete(EXPLORE, &id.to_string()).await
    }

    /// Usernames that start with `prefix`, with their account ids.
    pub async fn search_usernames(&self, prefix: &str, limit: u32) -> Result<Vec<(String, Uuid)>, ApiError> {
        Ok(self
            .fs
            .ids_starting_with(USERNAMES, prefix, limit)
            .await?
            .into_iter()
            .filter_map(|doc| Some((doc.id.clone(), doc.str("user_id")?.parse().ok()?)))
            .collect())
    }

    /// Removes the account, its name, contacts, requests, devices and waiting inbox.
    pub async fn delete_account(&self, user: &User) -> Result<Vec<Uuid>, ApiError> {
        let id = user.id.to_string();
        let mut writes = vec![
            Write::Delete { collection: USERS, id: id.clone() },
            Write::Delete { collection: USERNAMES, id: user.username.clone() },
            Write::Delete { collection: EXPLORE, id: id.clone() },
        ];
        let mut former_friends = Vec::new();
        for doc in self.fs.query(FRIENDSHIPS, vec![Filter::contains("members", value::string(&id))], QUERY_LIMIT).await? {
            former_friends.extend(doc.strings("members").iter().filter(|member| **member != id).filter_map(|member| member.parse::<Uuid>().ok()));
            writes.push(Write::Delete { collection: FRIENDSHIPS, id: doc.id });
        }
        for field in ["sender_id", "receiver_id"] {
            for doc in self.fs.query(REQUESTS, vec![Filter::eq(field, value::string(&id))], QUERY_LIMIT).await? {
                writes.push(Write::Delete { collection: REQUESTS, id: doc.id });
            }
        }
        for field in ["blocker_id", "blocked_id"] {
            for doc in self.fs.query(BLOCKS, vec![Filter::eq(field, value::string(&id))], QUERY_LIMIT).await? {
                writes.push(Write::Delete { collection: BLOCKS, id: doc.id });
            }
        }
        for doc in self.fs.query(DEVICES, vec![Filter::eq("user_id", value::string(&id))], QUERY_LIMIT).await? {
            writes.push(Write::Delete { collection: DEVICES, id: doc.id });
        }
        for doc in self.fs.query(INBOX, vec![Filter::eq("recipient_id", value::string(&id))], QUERY_LIMIT).await? {
            writes.push(Write::Delete { collection: INBOX, id: doc.id });
        }
        self.commit_chunked(writes).await?;
        Ok(former_friends)
    }

    async fn commit_chunked(&self, mut writes: Vec<Write>) -> Result<(), ApiError> {
        while !writes.is_empty() {
            let rest = writes.split_off(writes.len().min(MAX_WRITES_PER_COMMIT));
            self.fs.commit(writes).await?;
            writes = rest;
        }
        Ok(())
    }

    // --- contacts ---------------------------------------------------------

    pub async fn request(&self, sender: Uuid, receiver: Uuid) -> Result<Option<FriendRequest>, ApiError> {
        Ok(self.fs.get(REQUESTS, &request_id(sender, receiver)).await?.as_ref().and_then(FriendRequest::from_doc))
    }

    pub async fn put_request(&self, sender: Uuid, receiver: Uuid, attempts: i64) -> Result<(), ApiError> {
        self.fs
            .set(
                REQUESTS,
                &request_id(sender, receiver),
                fields![
                    ("sender_id", value::string(sender.to_string())),
                    ("receiver_id", value::string(receiver.to_string())),
                    ("status", value::string(RequestStatus::Pending.as_str())),
                    ("attempts", value::int(attempts)),
                    ("created_at", value::time(Utc::now())),
                ],
            )
            .await
    }

    /// Pending requests to (`incoming`) or from this account.
    pub async fn pending_requests(&self, user: Uuid, incoming: bool) -> Result<Vec<FriendRequest>, ApiError> {
        let field = if incoming { "receiver_id" } else { "sender_id" };
        let mut requests: Vec<FriendRequest> = self
            .fs
            .query(
                REQUESTS,
                vec![Filter::eq(field, value::string(user.to_string())), Filter::eq("status", value::string("pending"))],
                QUERY_LIMIT,
            )
            .await?
            .iter()
            .filter_map(FriendRequest::from_doc)
            .collect();
        requests.sort_by_key(|request| std::cmp::Reverse(request.created_at));
        Ok(requests)
    }

    /// Every request this account has received, whatever its status.
    pub async fn received_requests(&self, user: Uuid) -> Result<Vec<FriendRequest>, ApiError> {
        Ok(self
            .fs
            .query(REQUESTS, vec![Filter::eq("receiver_id", value::string(user.to_string()))], QUERY_LIMIT)
            .await?
            .iter()
            .filter_map(FriendRequest::from_doc)
            .collect())
    }

    /// Every request this account has sent, whatever its status.
    pub async fn sent_requests(&self, user: Uuid) -> Result<Vec<FriendRequest>, ApiError> {
        Ok(self
            .fs
            .query(REQUESTS, vec![Filter::eq("sender_id", value::string(user.to_string()))], QUERY_LIMIT)
            .await?
            .iter()
            .filter_map(FriendRequest::from_doc)
            .collect())
    }

    /// Rejects a pending request. Returns the new status, or None if it was no longer pending.
    pub async fn reject(&self, request: &FriendRequest) -> Result<Option<RequestStatus>, ApiError> {
        // First rejection leaves the door open for one more try; the second closes it.
        let status = if request.attempts >= 2 { RequestStatus::Blocked } else { RequestStatus::Rejected };
        let applied = self
            .fs
            .commit(vec![Write::Update {
                collection: REQUESTS,
                id: request.id.clone(),
                fields: fields![("status", value::string(status.as_str()))],
                update_time: request.update_time.clone(),
            }])
            .await?;
        Ok(applied.then_some(status))
    }

    /// Accepts a pending request and creates the friendship with a fresh conversation id,
    /// atomically. Returns the conversation id, or None if the request changed meanwhile.
    pub async fn accept(&self, request: &FriendRequest) -> Result<Option<String>, ApiError> {
        let conversation_id = Uuid::new_v4().to_string();
        let pair = pair_id(request.sender_id, request.receiver_id);
        let applied = self
            .fs
            .commit(vec![
                Write::Update {
                    collection: REQUESTS,
                    id: request.id.clone(),
                    fields: fields![("status", value::string(RequestStatus::Accepted.as_str()))],
                    update_time: request.update_time.clone(),
                },
                Write::Set {
                    collection: FRIENDSHIPS,
                    id: pair,
                    fields: fields![
                        ("members", value::strings([request.sender_id.to_string(), request.receiver_id.to_string()])),
                        ("conversation_id", value::string(&conversation_id)),
                        ("created_at", value::time(Utc::now())),
                    ],
                },
            ])
            .await?;
        Ok(applied.then_some(conversation_id))
    }

    /// Friend id -> conversation id.
    pub async fn friendships_of(&self, user: Uuid) -> Result<HashMap<Uuid, String>, ApiError> {
        let id = user.to_string();
        Ok(self
            .fs
            .query(FRIENDSHIPS, vec![Filter::contains("members", value::string(&id))], QUERY_LIMIT)
            .await?
            .into_iter()
            .filter_map(|doc| {
                let friend = doc.strings("members").into_iter().find(|member| *member != id)?.parse().ok()?;
                Some((friend, doc.str("conversation_id")?))
            })
            .collect())
    }

    /// Ends a friendship. Both directions of request are cleared, so either may ask again.
    pub async fn remove_friendship(&self, first: Uuid, second: Uuid) -> Result<(), ApiError> {
        self.fs
            .commit(vec![
                Write::Delete { collection: FRIENDSHIPS, id: pair_id(first, second) },
                Write::Delete { collection: REQUESTS, id: request_id(first, second) },
                Write::Delete { collection: REQUESTS, id: request_id(second, first) },
            ])
            .await
            .map(|_| ())
    }

    // --- groups -----------------------------------------------------------

    pub async fn create_group(&self, group: &Group) -> Result<(), ApiError> {
        let id = group.id.to_string();
        let mut writes = vec![
            Write::Create {
                collection: GROUPS,
                id: id.clone(),
                fields: fields![
                    ("name", value::string(&group.name)),
                    ("visibility", value::string(group.visibility.as_str())),
                    ("invite_code", value::string(&group.invite_code)),
                    ("created_by", value::string(group.created_by.to_string())),
                    ("created_at", value::time(group.created_at)),
                    ("members", value::strings(id_strings(&group.members))),
                    ("admins", value::strings(id_strings(&group.admins))),
                    ("banned", value::strings(Vec::<String>::new())),
                ],
            },
            Write::Create {
                collection: GROUP_INVITES,
                id: group.invite_code.clone(),
                fields: fields![("group_id", value::string(&id))],
            },
        ];
        if group.visibility == Visibility::Public {
            writes.push(self.name_index_write(group));
        }
        self.fs.commit(writes).await.map(|_| ())
    }

    fn name_index_write(&self, group: &Group) -> Write {
        Write::Set {
            collection: GROUP_NAMES,
            id: group_name_id(&group.name, group.id),
            fields: fields![("group_id", value::string(group.id.to_string())), ("name", value::string(&group.name))],
        }
    }

    pub async fn group(&self, id: Uuid) -> Result<Option<Group>, ApiError> {
        Ok(self.fs.get(GROUPS, &id.to_string()).await?.as_ref().and_then(Group::from_doc))
    }

    pub async fn group_by_invite(&self, code: &str) -> Result<Option<Group>, ApiError> {
        let Some(doc) = self.fs.get(GROUP_INVITES, code).await? else { return Ok(None) };
        let Some(id) = doc.str("group_id").and_then(|id| id.parse::<Uuid>().ok()) else { return Ok(None) };
        self.group(id).await
    }

    /// Every group this account belongs to.
    pub async fn groups_for(&self, user: Uuid) -> Result<Vec<Group>, ApiError> {
        Ok(self
            .fs
            .query(GROUPS, vec![Filter::contains("members", value::string(user.to_string()))], QUERY_LIMIT)
            .await?
            .iter()
            .filter_map(Group::from_doc)
            .collect())
    }

    /// Public groups whose name starts with `prefix`.
    pub async fn search_groups(&self, prefix: &str, limit: u32) -> Result<Vec<Uuid>, ApiError> {
        Ok(self
            .fs
            .ids_starting_with(GROUP_NAMES, &normalize_group_name(prefix), limit)
            .await?
            .iter()
            .filter_map(|doc| doc.str("group_id").and_then(|id| id.parse().ok()))
            .collect())
    }

    /// Writes the membership lists back, but only if nobody changed the group
    /// since it was read. Returns false when they did, so the caller can retry.
    pub async fn save_group_members(&self, group: &Group) -> Result<bool, ApiError> {
        self.fs
            .commit(vec![Write::Update {
                collection: GROUPS,
                id: group.id.to_string(),
                fields: fields![
                    ("members", value::strings(id_strings(&group.members))),
                    ("admins", value::strings(id_strings(&group.admins))),
                    ("banned", value::strings(id_strings(&group.banned))),
                ],
                update_time: group.update_time.clone(),
            }])
            .await
    }

    /// Renames a group, or changes who can find it, keeping the name index in step.
    pub async fn save_group_details(&self, group: &Group, previous_name: &str, was_public: bool) -> Result<(), ApiError> {
        self.fs
            .update(
                GROUPS,
                &group.id.to_string(),
                fields![("name", value::string(&group.name)), ("visibility", value::string(group.visibility.as_str()))],
            )
            .await?;
        let mut writes = Vec::new();
        if was_public {
            writes.push(Write::Delete { collection: GROUP_NAMES, id: group_name_id(previous_name, group.id) });
        }
        if group.visibility == Visibility::Public {
            writes.push(self.name_index_write(group));
        }
        if writes.is_empty() {
            return Ok(());
        }
        self.fs.commit(writes).await.map(|_| ())
    }

    /// Removes an empty group and everything that points at it.
    pub async fn delete_group(&self, group: &Group) -> Result<(), ApiError> {
        let mut writes = vec![
            Write::Delete { collection: GROUPS, id: group.id.to_string() },
            Write::Delete { collection: GROUP_INVITES, id: group.invite_code.clone() },
            Write::Delete { collection: GROUP_NAMES, id: group_name_id(&group.name, group.id) },
        ];
        for doc in self.fs.query(INBOX, vec![Filter::eq("conversation_id", value::string(group.id.to_string()))], QUERY_LIMIT).await? {
            writes.push(Write::Delete { collection: INBOX, id: doc.id });
        }
        self.commit_chunked(writes).await
    }

    // --- devices ----------------------------------------------------------

    /// One record per push token: registering a token moves it to this account.
    pub async fn put_device(&self, user: Uuid, token: &str, platform: &str) -> Result<(), ApiError> {
        self.fs
            .set(
                DEVICES,
                &device_id(token),
                fields![
                    ("user_id", value::string(user.to_string())),
                    ("token", value::string(token)),
                    ("platform", value::string(platform)),
                    ("updated_at", value::time(Utc::now())),
                ],
            )
            .await
    }

    pub async fn remove_device(&self, user: Uuid, token: &str) -> Result<(), ApiError> {
        let id = device_id(token);
        if let Some(doc) = self.fs.get(DEVICES, &id).await?
            && doc.str("user_id").as_deref() == Some(user.to_string().as_str())
        {
            self.fs.delete(DEVICES, &id).await?;
        }
        Ok(())
    }

    pub async fn device_tokens(&self, user: Uuid) -> Result<Vec<String>, ApiError> {
        Ok(self
            .fs
            .query(DEVICES, vec![Filter::eq("user_id", value::string(user.to_string()))], 20)
            .await?
            .iter()
            .filter_map(|doc| doc.str("token"))
            .collect())
    }

    /// Every registered token, used only by the protected release-notification job.
    pub async fn all_device_tokens(&self) -> Result<Vec<String>, ApiError> {
        Ok(self
            .fs
            .query(DEVICES, Vec::new(), QUERY_LIMIT)
            .await?
            .iter()
            .filter_map(|doc| doc.str("token"))
            .collect())
    }

    pub async fn forget_tokens(&self, tokens: &[String]) -> Result<(), ApiError> {
        let writes = tokens.iter().map(|token| Write::Delete { collection: DEVICES, id: device_id(token) }).collect();
        self.commit_chunked(writes).await
    }

    // --- inbox ------------------------------------------------------------

    pub async fn push_item(&self, recipient: Uuid, from: Uuid, conversation_id: &str, item: NewItem) -> Result<InboxItem, ApiError> {
        let id = format!("{recipient}_{}", Uuid::new_v4());
        // Milliseconds are plenty for ordering and keep every frame a little shorter.
        let now = Utc::now().trunc_subsecs(3);
        let mut fields = fields![
            ("recipient_id", value::string(recipient.to_string())),
            ("from", value::string(from.to_string())),
            ("conversation_id", value::string(conversation_id)),
            ("created_at", value::time(now)),
            ("expires_at", value::time(now + Duration::days(INBOX_RETENTION_DAYS))),
        ];
        let mut stored = InboxItem {
            id: id.clone(),
            kind: String::new(),
            from,
            conversation_id: conversation_id.to_owned(),
            created_at: now,
            envelope_version: None,
            nonce: None,
            ciphertext: None,
            client_id: None,
            message_ids: Vec::new(),
        };
        match item {
            NewItem::Message { envelope_version, nonce, ciphertext, client_id } => {
                fields.insert("kind".into(), value::string("message"));
                fields.insert("envelope_version".into(), value::int(envelope_version));
                fields.insert("nonce".into(), value::string(&nonce));
                fields.insert("ciphertext".into(), value::string(&ciphertext));
                if let Some(client_id) = &client_id {
                    fields.insert("client_id".into(), value::string(client_id));
                }
                stored.kind = "message".into();
                stored.envelope_version = Some(envelope_version);
                stored.nonce = Some(nonce);
                stored.ciphertext = Some(ciphertext);
                stored.client_id = client_id;
            }
            NewItem::Read { message_ids } => {
                fields.insert("kind".into(), value::string("read"));
                fields.insert("message_ids".into(), value::strings(message_ids.clone()));
                stored.kind = "read".into();
                stored.message_ids = message_ids;
            }
        }
        self.fs.commit(vec![Write::Create { collection: INBOX, id, fields }]).await?;
        Ok(stored)
    }

    /// Everything waiting for this account, oldest first.
    pub async fn inbox(&self, recipient: Uuid) -> Result<Vec<InboxItem>, ApiError> {
        let mut items: Vec<InboxItem> = self
            .fs
            .query(INBOX, vec![Filter::eq("recipient_id", value::string(recipient.to_string()))], QUERY_LIMIT)
            .await?
            .iter()
            .filter_map(InboxItem::from_doc)
            .collect();
        items.sort_by_key(|item| item.created_at);
        Ok(items)
    }

    /// Deletes acknowledged items. Ids that are not this recipient's are ignored.
    pub async fn ack(&self, recipient: Uuid, ids: &[String]) -> Result<usize, ApiError> {
        let writes: Vec<Write> = ids
            .iter()
            .filter(|id| is_own_item(recipient, id))
            .map(|id| Write::Delete { collection: INBOX, id: id.clone() })
            .collect();
        let count = writes.len();
        self.commit_chunked(writes).await?;
        Ok(count)
    }

    /// Deletes inbox items nobody collected within the retention period.
    pub async fn sweep_expired_inbox(&self) -> Result<usize, ApiError> {
        let expired = self.fs.query(INBOX, vec![Filter::lt("expires_at", value::time(Utc::now()))], QUERY_LIMIT).await?;
        let count = expired.len();
        self.commit_chunked(expired.into_iter().map(|doc| Write::Delete { collection: INBOX, id: doc.id }).collect()).await?;
        Ok(count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_well_formed_own_inbox_ids_can_be_acked() {
        let me = Uuid::new_v4();
        let mine = format!("{me}_{}", Uuid::new_v4());
        assert!(is_own_item(me, &mine));
        assert!(!is_own_item(me, &format!("{}_{}", Uuid::new_v4(), Uuid::new_v4())));
        assert!(!is_own_item(me, &format!("{me}_x/../../timba_users/abc")));
        assert!(!is_own_item(me, &format!("{me}_{}/sub", Uuid::new_v4())));
        assert!(!is_own_item(me, &format!("{me}_")));
    }

    #[test]
    fn pair_ids_do_not_depend_on_order() {
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        assert_eq!(pair_id(a, b), pair_id(b, a));
        assert_ne!(request_id(a, b), request_id(b, a));
    }

    #[test]
    fn device_ids_are_stable_and_hide_the_token() {
        assert_eq!(device_id("token-1"), device_id("token-1"));
        assert_ne!(device_id("token-1"), device_id("token-2"));
        assert_eq!(device_id("token-1").len(), 32);
        assert!(!device_id("token-1").contains("token"));
    }

    #[test]
    fn request_statuses_round_trip() {
        for status in [RequestStatus::Pending, RequestStatus::Rejected, RequestStatus::Blocked, RequestStatus::Accepted] {
            assert_eq!(RequestStatus::parse(status.as_str()), Some(status));
        }
        assert_eq!(RequestStatus::parse("other"), None);
    }
}
