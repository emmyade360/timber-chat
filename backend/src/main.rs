//! TimberChat backend.
//!
//! A relay for end-to-end encrypted direct messages between phones. The server
//! checks signatures, enforces who may reach whom, holds sealed messages only until
//! the recipient's phone collects them, and wakes closed apps with push
//! notifications. It has no key that could open a single message.

mod auth;
mod error;
mod fcm;
mod firestore;
mod google;
mod limits;
mod routes;
mod store;
mod ws;

use std::{
    collections::{HashMap, HashSet},
    env,
    net::SocketAddr,
    sync::Arc,
    time::{Duration, Instant},
};

use axum::{
    Json, Router,
    extract::DefaultBodyLimit,
    http::{HeaderValue, Method, header::{AUTHORIZATION, CONTENT_TYPE}},
    middleware,
    routing::{delete, get, post},
};
use reqwest::Client;
use serde_json::{Value, json};
use tokio::{signal, sync::{Mutex, broadcast}};
use tower_http::{compression::CompressionLayer, cors::CorsLayer, limit::RequestBodyLimitLayer, trace::TraceLayer};
use tracing::{info, info_span, warn};
use uuid::Uuid;

const EVENT_BUFFER_SIZE: usize = 1024;
const AUTH_BODY_LIMIT_BYTES: usize = 8 * 1024;
const API_BODY_LIMIT_BYTES: usize = 64 * 1024;
const INBOX_SWEEP_EVERY: Duration = Duration::from_secs(60 * 60);
const CALL_SWEEP_EVERY: Duration = Duration::from_secs(30);

/// Per account: when the list was loaded, and friend id -> conversation id.
pub type FriendsCache = HashMap<Uuid, (Instant, HashMap<Uuid, String>)>;

#[derive(Clone)]
pub struct AppState {
    pub store: store::Store,
    pub fcm: fcm::Fcm,
    pub http: Client,
    pub auth: auth::SharedAuth,
    pub events: broadcast::Sender<ws::PublishedEvent>,
    pub online_users: Arc<Mutex<HashMap<Uuid, ws::Presence>>>,
    pub allowed_origins: Arc<HashSet<String>>,
    pub limits: limits::RateLimiter,
    pub calls: Arc<Mutex<HashMap<Uuid, routes::calls::PendingCall>>>,
    pub friends_cache: Arc<Mutex<FriendsCache>>,
    /// Account id -> username, for sign-in. Usernames never change and every
    /// account change goes through this one process, so it is safe to keep.
    pub usernames: Arc<Mutex<HashMap<Uuid, String>>>,
    /// Account id -> "hide my online status". Filled on demand; every change goes
    /// through this one process, so it never goes stale.
    pub hide_online: Arc<Mutex<HashMap<Uuid, bool>>>,
}

/// Browser origins allowed to call the API (optional: the phone app needs none).
fn allowed_origins() -> Result<HashSet<String>, String> {
    let managed_host = env::var("RENDER").is_ok();
    let origins: HashSet<String> = env::var("ALLOWED_ORIGINS")
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .collect();
    if origins.iter().any(|origin| {
        let host = origin.strip_prefix("http://").or_else(|| origin.strip_prefix("https://"));
        origin == "*"
            || origin.ends_with('/')
            || host.is_none_or(|value| value.is_empty() || value.contains(['/', '?', '#', '@']))
            || origin.parse::<HeaderValue>().is_err()
            || (managed_host && !origin.starts_with("https://"))
    }) {
        return Err("ALLOWED_ORIGINS entries must be exact origins without a trailing slash, never '*'; managed deployments require HTTPS.".into());
    }
    Ok(origins)
}

/// Collection-name prefix in the shared Firebase project.
fn firestore_prefix() -> Result<String, String> {
    let prefix = env::var("FIRESTORE_PREFIX").unwrap_or_else(|_| "timba_".into());
    if prefix.is_empty() || prefix.len() > 32 || !prefix.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_') {
        return Err("FIRESTORE_PREFIX must be 1-32 lowercase letters, digits or underscores (for example timba_).".into());
    }
    Ok(prefix)
}

/// Keep personal ids out of request logs: dynamic path parts are replaced by labels.
fn request_log_path(path: &str) -> &str {
    if path.starts_with("/api/users/") && path != "/api/users/search" {
        "/api/users/:id"
    } else if path.starts_with("/api/friends/requests/") {
        "/api/friends/requests/:id/respond"
    } else if path.starts_with("/api/friends/") && path != "/api/friends/request" {
        "/api/friends/:id"
    } else if path.starts_with("/api/blocks/") {
        "/api/blocks/:id"
    } else if path.starts_with("/api/groups/join/") {
        // The code in a link is a secret: it must never reach a log line.
        "/api/groups/join/:code"
    } else if path.starts_with("/api/groups/") && path != "/api/groups/search" {
        "/api/groups/:id"
    } else {
        path
    }
}

pub fn build_state(store: store::Store, fcm: fcm::Fcm, http: Client, allowed_origins: HashSet<String>) -> AppState {
    let (events, _) = broadcast::channel(EVENT_BUFFER_SIZE);
    AppState {
        store,
        fcm,
        http,
        auth: Arc::new(auth::AuthStore::default()),
        events,
        online_users: Arc::new(Mutex::new(HashMap::new())),
        allowed_origins: Arc::new(allowed_origins),
        limits: limits::RateLimiter::default(),
        calls: Arc::new(Mutex::new(HashMap::new())),
        friends_cache: Arc::new(Mutex::new(HashMap::new())),
        usernames: Arc::new(Mutex::new(HashMap::new())),
        hide_online: Arc::new(Mutex::new(HashMap::new())),
    }
}

pub fn build_router(state: AppState) -> Router {
    // Unauthenticated: proving key ownership is what gets you a session.
    let auth_api = Router::new()
        .route("/challenge", post(auth::challenge))
        .route("/register", post(auth::register))
        .route("/login", post(auth::login))
        .layer(RequestBodyLimitLayer::new(AUTH_BODY_LIMIT_BYTES));

    let protected_api = Router::new()
        .route("/me", get(routes::users::get_me).delete(routes::users::delete_me))
        .route("/me/privacy", axum::routing::patch(routes::users::update_privacy))
        .route("/me/profile", axum::routing::patch(routes::users::update_profile))
        .route("/messages", post(routes::messages::send))
        .route("/receipts/read", post(routes::messages::read))
        .route("/inbox", get(routes::messages::inbox))
        .route("/inbox/ack", post(routes::messages::ack))
        .route("/explore", get(routes::explore::nearby).put(routes::explore::put_spot).delete(routes::explore::remove_spot))
        .route("/devices", post(routes::users::register_device).delete(routes::users::remove_device))
        .route("/users/search", get(routes::friends::search_users))
        .route("/users/{id}", get(routes::users::get_user))
        .route("/friends", get(routes::friends::get_friends))
        .route("/friends/{id}", delete(routes::friends::remove_friend))
        .route("/friends/request", post(routes::friends::send_friend_request))
        .route("/groups", get(routes::groups::my_groups).post(routes::groups::create))
        .route("/groups/search", get(routes::groups::search))
        .route("/groups/join/{code}", get(routes::groups::preview_invite).post(routes::groups::join))
        .route("/groups/{id}", get(routes::groups::get_group).patch(routes::groups::update_group))
        .route("/groups/{id}/members", post(routes::groups::add_member))
        .route("/groups/{id}/members/{member}", delete(routes::groups::remove_member))
        .route("/groups/{id}/admins/{member}", post(routes::groups::add_admin))
        .route("/groups/{id}/messages", post(routes::groups::send_message))
        .route("/blocks", get(routes::friends::get_blocks))
        .route("/blocks/{id}", post(routes::friends::block_user).delete(routes::friends::unblock_user))
        .route("/friends/requests/{id}/respond", post(routes::friends::respond_friend_request))
        .route("/calls/pending", get(routes::calls::get_pending_calls))
        .route("/calls/ringing", post(routes::calls::ringing))
        .route("/webrtc/ice-servers", get(routes::webrtc::get_ice_servers))
        .route("/auth/logout", post(auth::logout))
        .route("/ws-ticket", post(auth::issue_ws_ticket))
        .layer(middleware::from_fn_with_state(state.clone(), auth::require_auth));

    let cors_origins: Vec<HeaderValue> = state.allowed_origins.iter().filter_map(|origin| origin.parse().ok()).collect();

    Router::new()
        .route("/health", get(health))
        .route("/admin/update-notification", post(routes::admin::notify_update))
        .route("/ws", get(ws::websocket_handler))
        .nest("/auth", auth_api)
        .nest("/api", protected_api)
        .layer(DefaultBodyLimit::max(API_BODY_LIMIT_BYTES))
        // Gzip JSON for phones that ask for it (Android's HTTP client always does).
        .layer(CompressionLayer::new().gzip(true))
        .layer(
            CorsLayer::new()
                .allow_origin(cors_origins)
                .allow_methods([Method::GET, Method::POST, Method::PUT, Method::PATCH, Method::DELETE, Method::OPTIONS])
                .allow_headers([AUTHORIZATION, CONTENT_TYPE]),
        )
        .layer(middleware::map_response(security_headers))
        .layer(TraceLayer::new_for_http().make_span_with(|request: &axum::http::Request<_>| {
            info_span!("http.request", method = %request.method(), path = request_log_path(request.uri().path()))
        }))
        .with_state(state)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt().with_env_filter(tracing_subscriber::EnvFilter::from_default_env()).init();

    let http = Client::new();
    let google = google::GoogleAuth::from_env(http.clone())?;
    let prefix = firestore_prefix()?;
    let firestore = firestore::Firestore::new(google.clone(), http.clone(), prefix.clone());
    let state = build_state(store::Store::new(firestore), fcm::Fcm::new(google.clone(), http.clone()), http, allowed_origins()?);
    info!(project = %google.project_id, %prefix, "Using Firestore");

    // Right after a wake-up, open the connections the first sign-in will need
    // (Google sign-in and Firestore) while the phone is still on its way.
    let warm = state.clone();
    tokio::spawn(async move {
        if let Err(error) = warm.store.user(Uuid::nil()).await {
            warn!(?error, "Warm-up request failed; the first real request will retry");
        }
    });

    let sweeper = state.clone();
    tokio::spawn(async move {
        let mut inbox = tokio::time::interval(INBOX_SWEEP_EVERY);
        let mut calls = tokio::time::interval(CALL_SWEEP_EVERY);
        loop {
            tokio::select! {
                _ = inbox.tick() => match sweeper.store.sweep_expired_inbox().await {
                    Ok(0) => {}
                    Ok(count) => info!(count, "Deleted uncollected inbox items past retention"),
                    Err(error) => warn!(?error, "Inbox sweep failed"),
                },
                _ = calls.tick() => routes::calls::sweep(&sweeper).await,
            }
        }
    });

    let port = env::var("PORT").unwrap_or_else(|_| "8080".into());
    let address: SocketAddr = format!("0.0.0.0:{port}").parse()?;
    let listener = tokio::net::TcpListener::bind(address).await?;
    info!(%address, "TimberChat backend listening");
    axum::serve(listener, build_router(state)).with_graceful_shutdown(shutdown_signal()).await?;
    Ok(())
}

/// Answers instantly and touches nothing else: the app polls this while a free
/// server wakes up, so it must be the cheapest thing the server can do.
async fn health() -> Json<Value> {
    Json(json!({ "status": "ok", "version": env!("CARGO_PKG_VERSION") }))
}

/// Render sends SIGTERM while redeploying. Finish in-flight responses, then stop.
async fn shutdown_signal() {
    let ctrl_c = async {
        signal::ctrl_c().await.expect("could not install Ctrl+C signal handler");
    };
    #[cfg(unix)]
    {
        let terminate = async {
            signal::unix::signal(signal::unix::SignalKind::terminate()).expect("could not install SIGTERM handler").recv().await;
        };
        tokio::select! {
            _ = ctrl_c => {},
            _ = terminate => {},
        }
    }
    #[cfg(not(unix))]
    ctrl_c.await;
    info!("shutdown signal received");
}

async fn security_headers(mut response: axum::response::Response) -> axum::response::Response {
    let headers = response.headers_mut();
    for (name, value) in [
        ("cache-control", "no-store"),
        ("strict-transport-security", "max-age=63072000; includeSubDomains; preload"),
        ("x-content-type-options", "nosniff"),
        ("x-frame-options", "DENY"),
        ("referrer-policy", "no-referrer"),
        ("cross-origin-resource-policy", "same-origin"),
        ("content-security-policy", "default-src 'none'; frame-ancestors 'none'"),
    ] {
        headers.insert(name, value.parse().expect("static header"));
    }
    response
}

#[cfg(test)]
mod tests {
    use super::request_log_path;

    #[test]
    fn request_spans_redact_account_ids() {
        assert_eq!(request_log_path("/api/users/0000-1111"), "/api/users/:id");
        assert_eq!(request_log_path("/api/users/search"), "/api/users/search");
        assert_eq!(request_log_path("/api/friends/requests/a_b/respond"), "/api/friends/requests/:id/respond");
        assert_eq!(request_log_path("/api/friends/request"), "/api/friends/request");
        assert_eq!(request_log_path("/health"), "/health");
        assert_eq!(request_log_path("/api/blocks/0000-1111"), "/api/blocks/:id");
        assert_eq!(request_log_path("/api/groups/join/SeCrEtCoDe123"), "/api/groups/join/:code");
        assert_eq!(request_log_path("/api/groups/abc/members/def"), "/api/groups/:id");
        assert_eq!(request_log_path("/api/groups/search"), "/api/groups/search");
        assert_eq!(request_log_path("/api/groups"), "/api/groups");
    }
}
