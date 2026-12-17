//! Explore: people nearby who chose to be found, one card at a time.
//!
//! Opt-in and 18+ only. A spot is rounded to about 1 km before it is stored, and
//! distances come back in whole kilometres, so nobody's exact location leaves
//! their phone. Turning Explore off deletes the spot.
//!
//! Nearby search uses fixed latitude/longitude grids. Each spot stores its cell in
//! four grids (0.1°, 0.25°, 0.5° and 1°); a search picks the finest grid whose
//! cells around the searcher cover the radius in at most 30 cells (Firestore's
//! `IN` limit), reads those cells in one query, then measures real distances.

use std::time::Duration;

use axum::{
    Json,
    extract::{Extension, Query, State},
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{AppState, auth::AuthUser, error::ApiError, routes::friends::friends_of, store::Spot};

const GRIDS: [(&str, f64); 4] = [("g10", 0.1), ("g25", 0.25), ("g50", 0.5), ("g100", 1.0)];
const MAX_CELLS: i64 = 30;
const KM_PER_DEGREE: f64 = 111.2;
/// Spots are kept to two decimal places: about 1.1 km.
const ROUND_TO: f64 = 100.0;
const MAX_RADIUS_KM: u32 = 50;
const MAX_CARDS: usize = 40;
const READ_LIMIT: u32 = 300;
/// People who haven't opened Explore in this long drop out of it.
const STALE_DAYS: i64 = 30;
pub const MAX_BIO_CHARS: usize = 140;
/// A spot can move about as fast as a plane flies, plus some slack. Real travel is
/// never held back, but one account can't hop around the world mapping who is where.
const MAX_TRAVEL_KMH: f64 = 900.0;
const FREE_MOVE_KM: f64 = 50.0;

/// Whether moving a spot from `from` to `to` after `hours` is plausible travel.
pub fn plausible_move(from: (f64, f64), to: (f64, f64), hours: f64) -> bool {
    distance_km(from, to) <= FREE_MOVE_KM + MAX_TRAVEL_KMH * hours.max(0.0)
}

fn round(degrees: f64) -> f64 {
    (degrees * ROUND_TO).round() / ROUND_TO
}

fn cell(lat: f64, lon: f64, step: f64) -> (i64, i64) {
    ((lat / step).floor() as i64, (lon / step).floor() as i64)
}

fn cell_key(row: i64, col: i64, step: f64) -> String {
    let columns = (360.0 / step).round() as i64;
    // Wrap across the 180° meridian so both sides share cells.
    let col = (col + columns / 2).rem_euclid(columns) - columns / 2;
    format!("{row}:{col}")
}

/// The cell of a spot in every grid, stored with it.
pub fn cells_of(lat: f64, lon: f64) -> Vec<(&'static str, String)> {
    GRIDS
        .iter()
        .map(|(name, step)| {
            let (row, col) = cell(lat, lon, *step);
            (*name, cell_key(row, col, *step))
        })
        .collect()
}

/// The grid field and the cells to read so every spot within `radius_km` is included.
pub fn cells_around(lat: f64, lon: f64, radius_km: f64) -> (&'static str, Vec<String>) {
    let shrink = lat.to_radians().cos().max(0.2);
    for (index, (name, step)) in GRIDS.iter().enumerate() {
        let rows = (radius_km / (step * KM_PER_DEGREE)).ceil() as i64;
        let mut cols = (radius_km / (step * KM_PER_DEGREE * shrink)).ceil() as i64;
        let last = index == GRIDS.len() - 1;
        if (2 * rows + 1) * (2 * cols + 1) > MAX_CELLS {
            if !last {
                continue;
            }
            cols = cols.min((MAX_CELLS / (2 * rows + 1) - 1) / 2);
        }
        let (row, col) = cell(lat, lon, *step);
        let mut keys = Vec::new();
        for dr in -rows..=rows {
            for dc in -cols..=cols {
                let key = cell_key(row + dr, col + dc, *step);
                if !keys.contains(&key) {
                    keys.push(key);
                }
            }
        }
        return (name, keys);
    }
    unreachable!("the last grid always returns")
}

/// Great-circle distance in kilometres.
pub fn distance_km(a: (f64, f64), b: (f64, f64)) -> f64 {
    let (lat1, lon1) = (a.0.to_radians(), a.1.to_radians());
    let (lat2, lon2) = (b.0.to_radians(), b.1.to_radians());
    let h = ((lat2 - lat1) / 2.0).sin().powi(2) + lat1.cos() * lat2.cos() * ((lon2 - lon1) / 2.0).sin().powi(2);
    2.0 * 6371.0 * h.sqrt().asin()
}

/// Trims a bio to one line of at most 140 characters.
pub fn clean_bio(raw: &str) -> String {
    let flat: String = raw.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    flat.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_BIO_CHARS).collect()
}

#[derive(Deserialize)]
pub struct SpotInput {
    lat: f64,
    lon: f64,
    /// The person confirmed they are 18 or older.
    adult: bool,
}

/// Turns Explore on, or moves this account's spot.
pub async fn put_spot(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Json(input): Json<SpotInput>,
) -> Result<Json<Value>, ApiError> {
    if !input.adult {
        return Err(ApiError::Forbidden("Explore is for people aged 18 and over.".into()));
    }
    if !input.lat.is_finite() || !input.lon.is_finite() || input.lat.abs() > 90.0 || input.lon.abs() > 180.0 {
        return Err(ApiError::BadRequest("That location is not valid.".into()));
    }
    if !state.limits.allow("explore-spot", user.id, 30, Duration::from_secs(60 * 60)).await {
        return Err(ApiError::TooManyRequests("Location updated too often. Try again later.".into()));
    }
    let me = state.store.user(user.id).await?.ok_or(ApiError::Unauthorized)?;
    let (lat, lon) = (round(input.lat), round(input.lon));
    match state.store.spot(user.id).await? {
        Some(previous) => {
            let hours = (Utc::now() - previous.updated_at).num_seconds() as f64 / 3600.0;
            if !plausible_move((previous.lat, previous.lon), (lat, lon), hours) {
                return Err(ApiError::TooManyRequests("Explore can't follow a move that far yet. Try again in a few hours.".into()));
            }
        }
        // Turning Explore off and on again would skip the travel check, so a fresh
        // spot is allowed only a few times a day.
        None if !state.limits.allow("explore-fresh", user.id, 3, Duration::from_secs(24 * 60 * 60)).await => {
            return Err(ApiError::TooManyRequests("Explore was turned on too often today. Try again tomorrow.".into()));
        }
        None => {}
    }
    let spot = Spot { user_id: user.id, username: me.username, bio: me.bio, lat, lon, updated_at: Utc::now() };
    state.store.put_spot(&spot, &cells_of(lat, lon)).await?;
    Ok(Json(json!({ "success": true })))
}

pub async fn remove_spot(State(state): State<AppState>, Extension(user): Extension<AuthUser>) -> Result<Json<Value>, ApiError> {
    state.store.remove_spot(user.id).await?;
    Ok(Json(json!({ "success": true })))
}

#[derive(Deserialize)]
pub struct NearbyQuery {
    radius_km: Option<u32>,
}

#[derive(Serialize)]
pub struct Card {
    id: Uuid,
    username: String,
    bio: String,
    distance_km: u32,
}

/// People within the radius, nearest first, minus contacts and anyone a request
/// has already passed between (either way, any outcome).
pub async fn nearby(
    State(state): State<AppState>,
    Extension(user): Extension<AuthUser>,
    Query(query): Query<NearbyQuery>,
) -> Result<Json<Value>, ApiError> {
    let radius = query.radius_km.unwrap_or(10).clamp(1, MAX_RADIUS_KM);
    if !state.limits.allow("explore-nearby", user.id, 30, Duration::from_secs(60 * 10)).await {
        return Err(ApiError::TooManyRequests("Too many searches. Try again in a few minutes.".into()));
    }
    let me = state.store.spot(user.id).await?.ok_or_else(|| ApiError::Conflict("Turn on Explore to see people nearby.".into()))?;
    let (field, cells) = cells_around(me.lat, me.lon, f64::from(radius));
    let (spots, friends, sent, received, blocked, blocking) = tokio::try_join!(
        state.store.spots_in(field, &cells, READ_LIMIT),
        friends_of(&state, user.id),
        state.store.sent_requests(user.id),
        state.store.received_requests(user.id),
        state.store.blocked_by(user.id),
        state.store.blocking(user.id),
    )?;
    let fresh_after = Utc::now() - chrono::Duration::days(STALE_DAYS);
    let mut cards: Vec<(f64, Card)> = spots
        .into_iter()
        .filter(|spot| spot.user_id != user.id && spot.updated_at > fresh_after && !friends.contains_key(&spot.user_id))
        .filter(|spot| !sent.iter().any(|request| request.receiver_id == spot.user_id))
        .filter(|spot| !received.iter().any(|request| request.sender_id == spot.user_id))
        .filter(|spot| !blocked.contains(&spot.user_id) && !blocking.contains(&spot.user_id))
        .filter_map(|spot| {
            let distance = distance_km((me.lat, me.lon), (spot.lat, spot.lon));
            (distance <= f64::from(radius)).then(|| {
                let shown = distance.round().max(1.0) as u32;
                (distance, Card { id: spot.user_id, username: spot.username, bio: spot.bio, distance_km: shown })
            })
        })
        .collect();
    cards.sort_by(|a, b| a.0.total_cmp(&b.0));
    let people: Vec<Card> = cards.into_iter().take(MAX_CARDS).map(|(_, card)| card).collect();
    Ok(Json(json!({ "people": people, "radius_km": radius })))
}

#[cfg(test)]
mod tests {
    use super::*;

    const LAGOS: (f64, f64) = (6.5244, 3.3792);
    const IKEJA: (f64, f64) = (6.6018, 3.3515);

    #[test]
    fn spots_move_at_travel_speed_not_teleport() {
        let abuja = (9.0765, 7.3986); // about 525 km from Lagos
        let london = (51.5072, -0.1276);
        assert!(plausible_move(LAGOS, IKEJA, 0.0), "around town is always fine");
        assert!(!plausible_move(LAGOS, abuja, 0.1), "Lagos to Abuja in six minutes is not travel");
        assert!(plausible_move(LAGOS, abuja, 1.5), "a flight is");
        assert!(!plausible_move(LAGOS, london, 2.0));
        assert!(plausible_move(LAGOS, london, 7.0));
    }

    #[test]
    fn spots_are_rounded_to_about_a_kilometre() {
        assert_eq!(round(6.524_49), 6.52);
        assert_eq!(round(-3.378_9), -3.38);
    }

    #[test]
    fn measures_distance_in_kilometres() {
        let d = distance_km(LAGOS, IKEJA);
        assert!((8.0..10.0).contains(&d), "{d}");
    }

    #[test]
    fn nearby_cells_include_everyone_within_the_radius() {
        for radius in [5.0, 10.0, 20.0, 50.0] {
            let (field, cells) = cells_around(LAGOS.0, LAGOS.1, radius);
            assert!(cells.len() as i64 <= MAX_CELLS, "{radius}: {}", cells.len());
            // Points on a ring at the radius, in eight directions, are all covered.
            for step in 0..8 {
                let angle = f64::from(step) * std::f64::consts::FRAC_PI_4;
                let lat = LAGOS.0 + radius * 0.99 * angle.sin() / KM_PER_DEGREE;
                let lon = LAGOS.1 + radius * 0.99 * angle.cos() / (KM_PER_DEGREE * LAGOS.0.to_radians().cos());
                let theirs = cells_of(lat, lon).into_iter().find(|(name, _)| *name == field).unwrap().1;
                assert!(cells.contains(&theirs), "radius {radius}, direction {step}");
            }
        }
    }

    #[test]
    fn small_radii_use_the_finest_grid() {
        assert_eq!(cells_around(LAGOS.0, LAGOS.1, 5.0).0, "g10");
        assert_eq!(cells_around(LAGOS.0, LAGOS.1, 50.0).0, "g25");
        assert_eq!(cells_around(69.0, 18.0, 50.0).0, "g50");
    }

    #[test]
    fn cells_wrap_across_the_date_line() {
        assert_eq!(cell_key(0, 1800, 0.1), cell_key(0, -1800, 0.1));
    }

    #[test]
    fn bios_are_one_short_line() {
        assert_eq!(clean_bio("  Loves  jollof\nand\tchess "), "Loves jollof and chess");
        assert_eq!(clean_bio(&"a".repeat(300)).chars().count(), MAX_BIO_CHARS);
    }
}
