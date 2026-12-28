//! In-memory player catalog cache synchronized with `catalog_versions`, `player_catalog`,
//! and `player_identity`.
//!
//! Mirrors `prototype/backend/catalog-index.mjs` and `prototype/backend/player-catalog.mjs`.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, RwLock};

use serde::{Deserialize, Serialize};
use tokio::sync::Mutex as AsyncMutex;

use crate::{Db, DbError};

const REFRESH_THROTTLE_MS: i64 = 1000;

/// Explicit freshness state of [`CatalogIndex`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CatalogIndexState {
    Fresh { version: i64, checked_at_ms: i64 },
    Refreshing,
    Stale,
}

/// Player identity and metadata record.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CatalogPlayer {
    pub id: String,
    pub name: String,
    pub position: String,
    pub team: String,
    pub sleeper: Option<String>,
    pub gsis: Option<String>,
    pub espn: Option<String>,
    pub status: Option<String>,
    pub injury: Option<String>,
    pub as_of: Option<String>,
}

struct CatalogStore {
    players: BTreeMap<String, CatalogPlayer>,
    by_sleeper: HashMap<String, String>,
    loaded_version: Option<i64>,
    state: CatalogIndexState,
}

/// Thread-safe, throttled player catalog cache backed by [`Db`].
#[derive(Clone)]
pub struct CatalogIndex {
    db: Db,
    store: Arc<RwLock<CatalogStore>>,
    refresh_lock: Arc<AsyncMutex<()>>,
}

impl CatalogIndex {
    /// Create a new index pre-seeded with the 18 canonical sample players (`allen`..`dell`).
    pub fn new(db: Db) -> Self {
        let mut players = BTreeMap::new();
        for p in sample_players() {
            players.insert(p.id.clone(), p);
        }
        Self {
            db,
            store: Arc::new(RwLock::new(CatalogStore {
                players,
                by_sleeper: HashMap::new(),
                loaded_version: None,
                state: CatalogIndexState::Stale,
            })),
            refresh_lock: Arc::new(AsyncMutex::new(())),
        }
    }

    pub fn state(&self) -> CatalogIndexState {
        self.store
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .state
            .clone()
    }

    /// Refresh from `catalog_versions` + `player_catalog` + `player_identity`.
    /// Throttled to 1000ms unless `force` is true.
    pub async fn refresh(&self, force: bool) -> Result<(), DbError> {
        let now_ms = chrono::Utc::now().timestamp_millis();
        if !force {
            let store = self.store.read().unwrap_or_else(|e| e.into_inner());
            if let CatalogIndexState::Fresh { checked_at_ms, .. } = store.state {
                if now_ms - checked_at_ms < REFRESH_THROTTLE_MS {
                    return Ok(());
                }
            }
        }

        let _guard = self.refresh_lock.lock().await;

        // Re-check throttle after acquiring refresh lock.
        let now_ms = chrono::Utc::now().timestamp_millis();
        let prev_loaded = {
            let mut store = self.store.write().unwrap_or_else(|e| e.into_inner());
            if !force {
                if let CatalogIndexState::Fresh { checked_at_ms, .. } = store.state {
                    if now_ms - checked_at_ms < REFRESH_THROTTLE_MS {
                        return Ok(());
                    }
                }
            }
            store.state = CatalogIndexState::Refreshing;
            store.loaded_version
        };

        let version_res = self
            .db
            .query_one(
                "SELECT coalesce(max(id), 0) AS version FROM catalog_versions",
                &[],
            )
            .await;

        let version = match version_res {
            Ok(row) => row.and_then(|r| r.get_opt_i64("version")).unwrap_or(0),
            Err(err) => {
                let mut store = self.store.write().unwrap_or_else(|e| e.into_inner());
                store.state = CatalogIndexState::Stale;
                return Err(err);
            }
        };

        if prev_loaded != Some(version) {
            let rows_res = self
                .db
                .query_all(
                    "SELECT c.id, c.name, c.position, c.team, \
                     i.sleeper, i.gsis, i.espn, i.status, i.injury, i.as_of \
                     FROM player_catalog c \
                     LEFT JOIN player_identity i ON i.player = c.id \
                     ORDER BY c.id",
                    &[],
                )
                .await;

            let rows = match rows_res {
                Ok(r) => r,
                Err(err) => {
                    let mut store = self.store.write().unwrap_or_else(|e| e.into_inner());
                    store.state = CatalogIndexState::Stale;
                    return Err(err);
                }
            };

            let mut store = self.store.write().unwrap_or_else(|e| e.into_inner());
            for row in rows {
                let Some(id) = row.get_opt_str("id").map(str::to_string) else {
                    continue;
                };
                let player = CatalogPlayer {
                    id: id.clone(),
                    name: row
                        .get_opt_str("name")
                        .map(str::to_string)
                        .unwrap_or_else(|| id.clone()),
                    position: row
                        .get_opt_str("position")
                        .map(str::to_string)
                        .unwrap_or_default(),
                    team: row
                        .get_opt_str("team")
                        .map(str::to_string)
                        .unwrap_or_default(),
                    sleeper: row.get_opt_str("sleeper").map(str::to_string),
                    gsis: row.get_opt_str("gsis").map(str::to_string),
                    espn: row.get_opt_str("espn").map(str::to_string),
                    status: row.get_opt_str("status").map(str::to_string),
                    injury: row.get_opt_str("injury").map(str::to_string),
                    as_of: row.get_opt_str("as_of").map(str::to_string),
                };
                if let Some(ref sleeper_id) = player.sleeper {
                    store.by_sleeper.insert(sleeper_id.clone(), id.clone());
                }
                store.players.insert(id, player);
            }
            store.loaded_version = Some(version);
            store.state = CatalogIndexState::Fresh {
                version,
                checked_at_ms: chrono::Utc::now().timestamp_millis(),
            };
        } else {
            let mut store = self.store.write().unwrap_or_else(|e| e.into_inner());
            store.state = CatalogIndexState::Fresh {
                version,
                checked_at_ms: chrono::Utc::now().timestamp_millis(),
            };
        }

        Ok(())
    }

    pub fn get(&self, id: &str) -> Option<CatalogPlayer> {
        self.store
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .players
            .get(id)
            .cloned()
    }

    pub fn has(&self, id: &str) -> bool {
        self.store
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .players
            .contains_key(id)
    }

    pub fn position(&self, id: &str) -> Option<String> {
        self.store
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .players
            .get(id)
            .map(|p| p.position.clone())
    }

    pub fn all(&self) -> Vec<CatalogPlayer> {
        self.store
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .players
            .values()
            .cloned()
            .collect()
    }

    pub fn size(&self) -> usize {
        self.store
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .players
            .len()
    }

    pub fn by_sleeper(&self, sleeper_id: &str) -> Option<CatalogPlayer> {
        let store = self.store.read().unwrap_or_else(|e| e.into_inner());
        let id = store.by_sleeper.get(sleeper_id)?;
        store.players.get(id).cloned()
    }

    /// Merge newly imported players directly into the in-memory index.
    pub fn add_players(&self, players: impl IntoIterator<Item = CatalogPlayer>) {
        let mut store = self.store.write().unwrap_or_else(|e| e.into_inner());
        for p in players {
            if let Some(ref sleeper_id) = p.sleeper {
                store.by_sleeper.insert(sleeper_id.clone(), p.id.clone());
            }
            store.players.insert(p.id.clone(), p);
        }
    }
}

fn sample_players() -> Vec<CatalogPlayer> {
    const SEEDS: [(&str, &str, &str, &str); 18] = [
        ("allen", "Josh Allen", "QB", "BUF"),
        ("jackson", "Lamar Jackson", "QB", "BAL"),
        ("darnold", "Sam Darnold", "QB", "MIN"),
        ("bijan", "Bijan Robinson", "RB", "ATL"),
        ("gibbs", "Jahmyr Gibbs", "RB", "DET"),
        ("cook", "James Cook", "RB", "BUF"),
        ("bigsby", "Tank Bigsby", "RB", "JAX"),
        ("jefferson", "Justin Jefferson", "WR", "MIN"),
        ("chase", "Ja'Marr Chase", "WR", "CIN"),
        ("wilson", "Garrett Wilson", "WR", "NYJ"),
        ("reed", "Jayden Reed", "WR", "GB"),
        ("mooney", "Darnell Mooney", "WR", "ATL"),
        ("downs", "Josh Downs", "WR", "IND"),
        ("shakir", "Khalil Shakir", "WR", "BUF"),
        ("dell", "Tank Dell", "WR", "HOU"),
        ("bowers", "Brock Bowers", "TE", "LV"),
        ("mcbride", "Trey McBride", "TE", "ARI"),
        ("otton", "Cade Otton", "TE", "TB"),
    ];

    SEEDS
        .into_iter()
        .map(|(id, name, position, team)| CatalogPlayer {
            id: id.to_string(),
            name: name.to_string(),
            position: position.to_string(),
            team: team.to_string(),
            sleeper: None,
            gsis: None,
            espn: None,
            status: None,
            injury: None,
            as_of: None,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{DbTarget, MigrationsMode};

    #[tokio::test]
    async fn catalog_seeded_with_samples_and_refreshes_from_db() {
        let db = Db::open(DbTarget::Memory, MigrationsMode::Auto)
            .await
            .unwrap();
        let catalog = CatalogIndex::new(db.clone());
        assert_eq!(catalog.size(), 18);
        assert_eq!(catalog.get("allen").unwrap().position, "QB");
        assert_eq!(catalog.get("dell").unwrap().position, "WR");
        assert_eq!(catalog.state(), CatalogIndexState::Stale);

        catalog.refresh(false).await.unwrap();
        assert!(matches!(
            catalog.state(),
            CatalogIndexState::Fresh { version: 0, .. }
        ));

        db.execute(
            "INSERT INTO catalog_versions(provider, version, as_of, created) VALUES(?,?,?,?)",
            &[
                "sleeper".into(),
                "2025-w1".into(),
                "2025-09-01T00:00:00Z".into(),
                1000i64.into(),
            ],
        )
        .await
        .unwrap();
        let ver_id = db
            .query_one("SELECT max(id) AS id FROM catalog_versions", &[])
            .await
            .unwrap()
            .unwrap()
            .get_i64("id")
            .unwrap();

        db.execute(
            "INSERT INTO player_catalog(id, name, position, team, source) VALUES(?,?,?,?,?)",
            &[
                "mahomes".into(),
                "Patrick Mahomes".into(),
                "QB".into(),
                "KC".into(),
                ver_id.into(),
            ],
        )
        .await
        .unwrap();
        db.execute(
            "INSERT INTO player_identity(player, sleeper, gsis, espn, status, injury, as_of) VALUES(?,?,?,?,?,?,?)",
            &[
                "mahomes".into(),
                "4046".into(),
                "00-0033873".into(),
                "3139477".into(),
                "Active".into(),
                crate::SqlParam::Null,
                "2025-09-01T00:00:00Z".into(),
            ],
        )
        .await
        .unwrap();

        catalog.refresh(true).await.unwrap();
        assert_eq!(catalog.size(), 19);
        let p = catalog.by_sleeper("4046").expect("found by sleeper id");
        assert_eq!(p.id, "mahomes");
        assert_eq!(p.team, "KC");
        assert_eq!(p.gsis.as_deref(), Some("00-0033873"));
    }
}
