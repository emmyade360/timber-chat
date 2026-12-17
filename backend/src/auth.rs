//! Non-custodial authentication.
//!
//! There is no password and no server-held credential. An account is an Ed25519
//! public key; proving ownership means signing a short-lived nonce the server
//! issued. The server can verify that signature but could never produce one.
//!
//! Challenges, sessions and socket tickets live only in this process's memory.
//! TimbaChat runs as a single instance, and a restart costs each phone one silent
//! re-login with the key it already holds, so nothing here is worth a database
//! write. Only SHA-256 digests of session values are kept.

use std::{
    collections::HashMap,
    sync::Arc,
    time::Duration as StdDuration,
};

use axum::{
    Json,
    extract::{Extension, State},
    http::{HeaderMap, header::AUTHORIZATION},
    middleware::Next,
    response::Response,
};
use base64::{Engine, engine::general_purpose::{STANDARD as BASE64, URL_SAFE_NO_PAD}};
use chrono::{DateTime, Duration, Utc};
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::{
    AppState,
    error::ApiError,
    store::{Registration, User},
};

/// How long a login challenge stays valid. Long enough to sign on a slow phone,
/// short enough that a captured nonce is worthless.
const CHALLENGE_TTL_SECONDS: i64 = 120;
/// Phones keep their key in the Android keystore and sign in again silently when
/// a session ends, so a day is plenty.
pub const SESSION_TTL_HOURS: i64 = 24;
pub const WS_TICKET_TTL_SECONDS: i64 = 60;
const NONCE_BYTES: usize = 32;
const SESSION_TOKEN_BYTES: usize = 32;
const KEY_BINDING_DOMAIN: &[u8] = b"timber/key-binding/v1\0";
const AUTH_ATTEMPTS_PER_MINUTE: usize = 12;
const CHALLENGES_PER_KEY_PER_MINUTE: usize = 10;
/// New challenges for keys this process doesn't know yet, across everyone. Only
/// these cost a database read (and can be made up by the million), so only they
/// share a budget: a flood of invented keys can't lock known accounts out.
const UNKNOWN_KEY_CHALLENGES_PER_MINUTE: usize = 120;
/// Caps on in-memory tables, so unauthenticated callers cannot grow them without bound.
const MAX_CHALLENGES: usize = 20_000;
const MAX_SESSIONS: usize = 100_000;
const MAX_TICKETS: usize = 20_000;

const MIN_USERNAME: usize = 3;
const MAX_USERNAME: usize = 20;

/// Names that would let an account impersonate the product or a system actor.
const RESERVED_USERNAMES: &[&str] = &[
    "admin", "administrator", "timber", "timbachat", "timberchat", "support", "system", "root", "help", "about", "me",
    "null", "undefined", "moderator", "staff", "official", "security",
];

#[derive(Clone, Debug)]
pub struct AuthUser {
    pub id: Uuid,
    pub username: String,
}

#[derive(Clone)]
struct Session {
    user: AuthUser,
    expires_at: DateTime<Utc>,
}

/// Nonce and expiry, per identity key.
type Challenges = HashMap<[u8; 32], (Vec<u8>, DateTime<Utc>)>;

/// In-memory challenges, sessions and one-time socket tickets.
#[derive(Default)]
pub struct AuthStore {
    challenges: Mutex<Challenges>,
    sessions: Mutex<HashMap<[u8; 32], Session>>,
    tickets: Mutex<HashMap<[u8; 32], Session>>,
}

fn prune<K: Clone + Eq + std::hash::Hash, V>(table: &mut HashMap<K, V>, cap: usize, expires: impl Fn(&V) -> DateTime<Utc>) {
    let now = Utc::now();
    table.retain(|_, value| expires(value) > now);
    if table.len() >= cap {
        // Still full of live entries: drop the ones closest to expiry.
        let mut by_expiry: Vec<(K, DateTime<Utc>)> = table.iter().map(|(key, value)| (key.clone(), expires(value))).collect();
        by_expiry.sort_by_key(|(_, at)| *at);
        for (key, _) in by_expiry.into_iter().take(table.len() + 1 - cap) {
            table.remove(&key);
        }
    }
}

impl AuthStore {
    async fn issue_session(&self, user: AuthUser) -> (String, DateTime<Utc>) {
        let token = random_token();
        let expires_at = Utc::now() + Duration::hours(SESSION_TTL_HOURS);
        let mut sessions = self.sessions.lock().await;
        if sessions.len() >= MAX_SESSIONS {
            prune(&mut sessions, MAX_SESSIONS, |session| session.expires_at);
        }
        sessions.insert(token_digest(&token), Session { user, expires_at });
        (token, expires_at)
    }

    pub async fn authenticate(&self, token: &str) -> Result<AuthUser, ApiError> {
        let sessions = self.sessions.lock().await;
        match sessions.get(&token_digest(token)) {
            Some(session) if session.expires_at > Utc::now() => Ok(session.user.clone()),
            _ => Err(ApiError::Unauthorized),
        }
    }

    async fn revoke(&self, token: &str) {
        self.sessions.lock().await.remove(&token_digest(token));
    }

    /// Ends every session and ticket of an account, e.g. when it is deleted.
    pub async fn revoke_user(&self, user_id: Uuid) {
        self.sessions.lock().await.retain(|_, session| session.user.id != user_id);
        self.tickets.lock().await.retain(|_, session| session.user.id != user_id);
    }

    async fn issue_ticket(&self, user: AuthUser) -> (String, DateTime<Utc>) {
        let ticket = random_token();
        let expires_at = Utc::now() + Duration::seconds(WS_TICKET_TTL_SECONDS);
        let mut tickets = self.tickets.lock().await;
        prune(&mut tickets, MAX_TICKETS, |session| session.expires_at);
        tickets.insert(token_digest(&ticket), Session { user, expires_at });
        (ticket, expires_at)
    }

    /// Single use: the ticket is removed whether or not it is still valid.
    pub async fn consume_ticket(&self, ticket: &str) -> Result<AuthUser, ApiError> {
        match self.tickets.lock().await.remove(&token_digest(ticket)) {
            Some(session) if session.expires_at > Utc::now() => Ok(session.user),
            _ => Err(ApiError::Unauthorized),
        }
    }
}

/// Derive an account id from an Ed25519 public key.
///
/// UUIDv8 over the first half of SHA-256(public key). The client performs the
/// identical derivation offline, which is what makes an account a pure function of
/// its recovery phrase: nothing is assigned by the server, so nothing can be lost
/// by the server. Any change here would orphan every existing account.
pub fn user_id_for_public_key(identity_pk: &[u8]) -> Uuid {
    let digest = Sha256::digest(identity_pk);
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    bytes[6] = (bytes[6] & 0x0f) | 0x80; // version 8
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC variant
    Uuid::from_bytes(bytes)
}

fn decode_key(value: &str, field: &str) -> Result<[u8; 32], ApiError> {
    let bytes = BASE64.decode(value).map_err(|_| ApiError::BadRequest(format!("{field} is not valid base64")))?;
    bytes.try_into().map_err(|_| ApiError::BadRequest(format!("{field} must be 32 bytes")))
}

fn decode_signature(value: &str, field: &str) -> Result<[u8; 64], ApiError> {
    let bytes = BASE64.decode(value).map_err(|_| ApiError::BadRequest(format!("{field} is not valid base64")))?;
    bytes.try_into().map_err(|_| ApiError::BadRequest(format!("{field} must be 64 bytes")))
}

/// The exact, versioned transcript an identity key signs to certify a chat key.
/// All fields have fixed lengths, so it is unambiguous across implementations.
pub fn kex_key_binding_message(user_id: Uuid, identity_pk: &[u8; 32], kex_pk: &[u8; 32]) -> Vec<u8> {
    let mut message = Vec::with_capacity(KEY_BINDING_DOMAIN.len() + 16 + 32 + 32);
    message.extend_from_slice(KEY_BINDING_DOMAIN);
    message.extend_from_slice(user_id.as_bytes());
    message.extend_from_slice(identity_pk);
    message.extend_from_slice(kex_pk);
    message
}

fn verify_kex_key_binding(user_id: Uuid, identity_pk: &[u8; 32], kex_pk: &[u8; 32], signature_b64: &str) -> Result<[u8; 64], ApiError> {
    let signature = decode_signature(signature_b64, "kex_key_signature")?;
    let verifying_key = VerifyingKey::from_bytes(identity_pk).map_err(|_| ApiError::Unauthorized)?;
    verifying_key
        .verify(&kex_key_binding_message(user_id, identity_pk, kex_pk), &Signature::from_bytes(&signature))
        .map_err(|_| ApiError::BadRequest("The chat key is not certified by this identity.".into()))?;
    Ok(signature)
}

/// Check a signature over the nonce the server issued for this key.
///
/// The nonce is consumed only by a valid signature, so a forged request cannot
/// invalidate somebody else's in-progress sign-in, and a used nonce never works twice.
async fn verify_challenge(state: &AppState, identity_pk: &[u8; 32], signature_b64: &str) -> Result<(), ApiError> {
    let signature = decode_signature(signature_b64, "signature")?;
    let mut challenges = state.auth.challenges.lock().await;
    let (nonce, expires_at) = challenges
        .get(identity_pk)
        .cloned()
        .ok_or_else(|| ApiError::BadRequest("No pending challenge for this key. Request a new one.".into()))?;
    if expires_at < Utc::now() {
        challenges.remove(identity_pk);
        return Err(ApiError::BadRequest("That challenge expired. Request a new one.".into()));
    }
    let verifying_key = VerifyingKey::from_bytes(identity_pk).map_err(|_| ApiError::Unauthorized)?;
    verifying_key.verify(&nonce, &Signature::from_bytes(&signature)).map_err(|_| ApiError::Unauthorized)?;
    challenges.remove(identity_pk);
    Ok(())
}

const MAX_CACHED_USERNAMES: usize = 50_000;

async fn cached_username(state: &AppState, id: Uuid) -> Option<String> {
    state.usernames.lock().await.get(&id).cloned()
}

/// The username for an account id, from memory when possible: saves a Firestore
/// round trip on each sign-in. Unknown ids are not cached (they may register next).
async fn username_of(state: &AppState, id: Uuid) -> Result<Option<String>, ApiError> {
    if let Some(name) = cached_username(state, id).await {
        return Ok(Some(name));
    }
    let Some(user) = state.store.user(id).await? else { return Ok(None) };
    remember_username(state, id, &user.username).await;
    Ok(Some(user.username))
}

async fn remember_username(state: &AppState, id: Uuid, username: &str) {
    let mut names = state.usernames.lock().await;
    if names.len() >= MAX_CACHED_USERNAMES {
        names.clear();
    }
    names.insert(id, username.to_owned());
}

/// Forget a deleted account, so its key can register again.
pub async fn forget_username(state: &AppState, id: Uuid) {
    state.usernames.lock().await.remove(&id);
}

/// Public keys are public, so verification is limited per key. There is no global
/// limit here: a signature can only be checked against a live challenge, and new
/// challenges for unknown keys are already capped globally in `challenge`.
async fn allow_auth_attempt(state: &AppState, identity_pk: &[u8; 32]) -> Result<(), ApiError> {
    if !state.limits.allow("auth-verify", BASE64.encode(identity_pk), AUTH_ATTEMPTS_PER_MINUTE, StdDuration::from_secs(60)).await {
        return Err(ApiError::TooManyRequests("Too many sign-in attempts. Try again shortly.".into()));
    }
    Ok(())
}

fn random_token() -> String {
    let mut raw = [0u8; SESSION_TOKEN_BYTES];
    rand::thread_rng().fill_bytes(&mut raw);
    URL_SAFE_NO_PAD.encode(raw)
}

fn token_digest(token: &str) -> [u8; 32] {
    Sha256::digest(token.as_bytes()).into()
}

fn bearer_token(headers: &HeaderMap) -> Result<&str, ApiError> {
    headers
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|header| header.strip_prefix("Bearer "))
        .ok_or(ApiError::Unauthorized)
}

pub async fn require_auth(State(state): State<AppState>, mut request: axum::extract::Request, next: Next) -> Result<Response, ApiError> {
    let user = state.auth.authenticate(bearer_token(request.headers())?).await?;
    request.extensions_mut().insert(user);
    Ok(next.run(request).await)
}

/// Normalise and check a requested username.
///
/// Lowercased so that `Ada` and `ada` cannot both exist and be mistaken for each
/// other, and restricted to a narrow character set for the same reason.
pub fn normalize_username(raw: &str) -> Result<String, ApiError> {
    let username = raw.trim().to_lowercase();
    if username.len() < MIN_USERNAME || username.len() > MAX_USERNAME {
        return Err(ApiError::BadRequest(format!("Usernames must be between {MIN_USERNAME} and {MAX_USERNAME} characters.")));
    }
    if !username.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_') {
        return Err(ApiError::BadRequest("Usernames can only use letters, numbers and underscores.".into()));
    }
    if RESERVED_USERNAMES.contains(&username.as_str()) {
        return Err(ApiError::Conflict("That username is reserved.".into()));
    }
    Ok(username)
}

// --- handlers --------------------------------------------------------------

#[derive(Deserialize)]
pub struct ChallengeInput {
    identity_pk: String,
}

#[derive(Serialize)]
pub struct ChallengeResponse {
    pub nonce: String,
    pub expires_at: DateTime<Utc>,
    /// Whether this key already has an account, so the client knows whether to
    /// show the "choose a username" step or go straight in.
    pub registered: bool,
}

pub async fn challenge(State(state): State<AppState>, Json(input): Json<ChallengeInput>) -> Result<Json<ChallengeResponse>, ApiError> {
    let identity_pk = decode_key(&input.identity_pk, "identity_pk")?;
    let busy = || ApiError::TooManyRequests("Too many challenge requests. Try again shortly.".into());
    if !state.limits.allow("challenge", BASE64.encode(identity_pk), CHALLENGES_PER_KEY_PER_MINUTE, StdDuration::from_secs(60)).await {
        return Err(busy());
    }
    // Known accounts never touch the shared budget, so they can always sign in.
    let user_id = user_id_for_public_key(&identity_pk);
    let registered = match cached_username(&state, user_id).await {
        Some(_) => true,
        None => {
            if !state.limits.allow("challenge-unknown", "all", UNKNOWN_KEY_CHALLENGES_PER_MINUTE, StdDuration::from_secs(60)).await {
                return Err(busy());
            }
            username_of(&state, user_id).await?.is_some()
        }
    };

    let (nonce, expires_at) = {
        let mut challenges = state.auth.challenges.lock().await;
        let now = Utc::now();
        // Keep a still-live nonce. Public keys are public, so otherwise anybody could
        // keep requesting challenges for a victim and make their real sign-in fail.
        match challenges.get(&identity_pk) {
            Some((nonce, expires_at)) if *expires_at > now => (nonce.clone(), *expires_at),
            _ => {
                if challenges.len() >= MAX_CHALLENGES {
                    prune(&mut challenges, MAX_CHALLENGES, |(_, expires)| *expires);
                }
                let mut nonce = vec![0u8; NONCE_BYTES];
                rand::thread_rng().fill_bytes(&mut nonce);
                let expires_at = now + Duration::seconds(CHALLENGE_TTL_SECONDS);
                challenges.insert(identity_pk, (nonce.clone(), expires_at));
                (nonce, expires_at)
            }
        }
    };

    Ok(Json(ChallengeResponse { nonce: BASE64.encode(&nonce), expires_at, registered }))
}

#[derive(Deserialize)]
pub struct RegisterInput {
    pub identity_pk: String,
    pub kex_pk: String,
    pub kex_key_signature: String,
    pub username: String,
    pub signature: String,
}

#[derive(Serialize)]
pub struct SessionResponse {
    pub token: String,
    pub expires_at: DateTime<Utc>,
    pub user_id: Uuid,
    pub username: String,
}

pub async fn register(State(state): State<AppState>, Json(input): Json<RegisterInput>) -> Result<Json<SessionResponse>, ApiError> {
    let identity_pk = decode_key(&input.identity_pk, "identity_pk")?;
    let kex_pk = decode_key(&input.kex_pk, "kex_pk")?;
    let username = normalize_username(&input.username)?;

    allow_auth_attempt(&state, &identity_pk).await?;
    verify_challenge(&state, &identity_pk, &input.signature).await?;

    let user_id = user_id_for_public_key(&identity_pk);
    if !state.limits.allow("register", user_id, 3, StdDuration::from_secs(60 * 60)).await {
        return Err(ApiError::TooManyRequests("Too many registration attempts. Try again later.".into()));
    }
    let signature = verify_kex_key_binding(user_id, &identity_pk, &kex_pk, &input.kex_key_signature)?;

    let user = User {
        id: user_id,
        username: username.clone(),
        identity_pk: BASE64.encode(identity_pk),
        kex_pk: BASE64.encode(kex_pk),
        kex_key_signature: BASE64.encode(signature),
        created_at: Utc::now(),
        last_seen: None,
        hide_last_seen: false,
        hide_online: false,
        bio: String::new(),
    };
    match state.store.register(&user).await? {
        Registration::Created => remember_username(&state, user_id, &username).await,
        Registration::UsernameTaken => return Err(ApiError::Conflict("That username is already taken.".into())),
        Registration::AccountExists(existing) => {
            return Err(ApiError::Conflict(format!("This recovery phrase already has an account (@{existing}). Sign in instead.")));
        }
    }

    let (token, expires_at) = state.auth.issue_session(AuthUser { id: user_id, username: username.clone() }).await;
    Ok(Json(SessionResponse { token, expires_at, user_id, username }))
}

#[derive(Deserialize)]
pub struct LoginInput {
    pub identity_pk: String,
    pub signature: String,
}

pub async fn login(State(state): State<AppState>, Json(input): Json<LoginInput>) -> Result<Json<SessionResponse>, ApiError> {
    let identity_pk = decode_key(&input.identity_pk, "identity_pk")?;
    allow_auth_attempt(&state, &identity_pk).await?;
    verify_challenge(&state, &identity_pk, &input.signature).await?;

    let user_id = user_id_for_public_key(&identity_pk);
    if !state.limits.allow("login", user_id, 10, StdDuration::from_secs(60)).await {
        return Err(ApiError::TooManyRequests("Too many sign-in attempts. Try again shortly.".into()));
    }
    let username = username_of(&state, user_id)
        .await?
        .ok_or_else(|| ApiError::NotFound("No account for this recovery phrase. Create one first.".into()))?;

    let (token, expires_at) = state.auth.issue_session(AuthUser { id: user_id, username: username.clone() }).await;
    Ok(Json(SessionResponse { token, expires_at, user_id, username }))
}

pub async fn logout(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<serde_json::Value>, ApiError> {
    state.auth.revoke(bearer_token(&headers)?).await;
    Ok(Json(serde_json::json!({ "success": true })))
}

#[derive(Serialize)]
pub struct WsTicketResponse {
    pub ticket: String,
    pub expires_at: DateTime<Utc>,
}

/// A one-time, one-minute ticket for opening the realtime socket.
pub async fn issue_ws_ticket(State(state): State<AppState>, Extension(user): Extension<AuthUser>) -> Result<Json<WsTicketResponse>, ApiError> {
    if !state.limits.allow("ws-ticket", user.id, 30, StdDuration::from_secs(60)).await {
        return Err(ApiError::TooManyRequests("Too many socket connection attempts. Try again shortly.".into()));
    }
    let (ticket, expires_at) = state.auth.issue_ticket(user).await;
    Ok(Json(WsTicketResponse { ticket, expires_at }))
}

pub type SharedAuth = Arc<AuthStore>;

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    #[test]
    fn derives_the_same_account_id_as_the_client() {
        // Cross-language vector. The frontend derives this id for the canonical
        // all-zero-entropy BIP39 phrase; if the two ever disagree, every account
        // silently splits in two.
        let identity_pk = BASE64.decode("s9gArXUimYYiZD5iUexlszJHUZZYRz9GLUyk27AvLMo=").unwrap();
        assert_eq!(user_id_for_public_key(&identity_pk).to_string(), "ebf9dc0b-6877-87dc-bc70-cacac5805257");
    }

    #[test]
    fn account_id_is_a_well_formed_uuid_v8() {
        let id = user_id_for_public_key(&[7u8; 32]);
        assert_eq!(id.get_version_num(), 8);
        assert_eq!(id.as_bytes()[8] & 0xc0, 0x80);
    }

    #[test]
    fn usernames_are_lowercased_and_trimmed() {
        assert_eq!(normalize_username("  AdaLovelace ").unwrap(), "adalovelace");
        assert_eq!(normalize_username("tobi_99").unwrap(), "tobi_99");
    }

    #[test]
    fn rejects_usernames_outside_the_allowed_shape() {
        assert!(normalize_username("ab").is_err());
        assert!(normalize_username(&"a".repeat(21)).is_err());
        assert!(normalize_username("has space").is_err());
        assert!(normalize_username("emoji🪵").is_err());
        assert!(normalize_username("semi;colon").is_err());
    }

    #[test]
    fn rejects_reserved_names_case_insensitively() {
        assert!(normalize_username("admin").is_err());
        assert!(normalize_username("TimbaChat").is_err());
        assert!(normalize_username("timbachat").is_err());
        assert!(normalize_username("timberchat").is_err(), "the legacy name stays reserved too");
    }

    #[test]
    fn accepts_a_valid_identity_to_chat_key_binding() {
        let signing = SigningKey::from_bytes(&[9u8; 32]);
        let identity_pk = signing.verifying_key().to_bytes();
        let kex_pk = [4u8; 32];
        let user_id = user_id_for_public_key(&identity_pk);
        let signature = BASE64.encode(signing.sign(&kex_key_binding_message(user_id, &identity_pk, &kex_pk)).to_bytes());
        assert!(verify_kex_key_binding(user_id, &identity_pk, &kex_pk, &signature).is_ok());
    }

    #[test]
    fn rejects_a_substituted_chat_key_binding() {
        let signing = SigningKey::from_bytes(&[9u8; 32]);
        let identity_pk = signing.verifying_key().to_bytes();
        let user_id = user_id_for_public_key(&identity_pk);
        let signature = BASE64.encode(signing.sign(&kex_key_binding_message(user_id, &identity_pk, &[4u8; 32])).to_bytes());
        assert!(verify_kex_key_binding(user_id, &identity_pk, &[5u8; 32], &signature).is_err());
    }

    #[tokio::test]
    async fn sessions_authenticate_until_revoked() {
        let store = AuthStore::default();
        let user = AuthUser { id: Uuid::new_v4(), username: "ada".into() };
        let (token, _) = store.issue_session(user.clone()).await;
        assert_eq!(store.authenticate(&token).await.unwrap().id, user.id);
        assert!(store.authenticate("forged").await.is_err());
        store.revoke(&token).await;
        assert!(store.authenticate(&token).await.is_err());
    }

    #[tokio::test]
    async fn socket_tickets_work_exactly_once() {
        let store = AuthStore::default();
        let user = AuthUser { id: Uuid::new_v4(), username: "ada".into() };
        let (ticket, _) = store.issue_ticket(user.clone()).await;
        assert_eq!(store.consume_ticket(&ticket).await.unwrap().id, user.id);
        assert!(store.consume_ticket(&ticket).await.is_err());
    }

    #[tokio::test]
    async fn revoking_a_user_ends_all_their_sessions() {
        let store = AuthStore::default();
        let user = AuthUser { id: Uuid::new_v4(), username: "ada".into() };
        let other = AuthUser { id: Uuid::new_v4(), username: "tobi".into() };
        let (first, _) = store.issue_session(user.clone()).await;
        let (second, _) = store.issue_session(user.clone()).await;
        let (kept, _) = store.issue_session(other).await;
        store.revoke_user(user.id).await;
        assert!(store.authenticate(&first).await.is_err());
        assert!(store.authenticate(&second).await.is_err());
        assert!(store.authenticate(&kept).await.is_ok());
    }

    #[test]
    fn pruning_keeps_tables_under_their_cap() {
        let mut table: HashMap<u32, DateTime<Utc>> = (0..10).map(|n| (n, Utc::now() + Duration::seconds(i64::from(n) + 10))).collect();
        table.insert(99, Utc::now() - Duration::seconds(1));
        prune(&mut table, 5, |at| *at);
        assert!(table.len() < 5);
        assert!(!table.contains_key(&99));
    }
}
