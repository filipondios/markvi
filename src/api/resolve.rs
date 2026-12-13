//! `POST /api/resolve`: the server decides where each link points.
//!
//! The frontend does not keep its own copy of the resolution rules (Obsidian-style for
//! `[[wiki]]`, relative path for Markdown): it asks here, with the same function that
//! the backlinks use (`search::resolve_link`).

use super::{body_json, json_response, ApiError, AppState, NO_STORE};
use crate::{
    core::pure::WikiIndex,
    fs,
    search::{resolve_link, LinkKind},
    watch::{DiskEvent, DiskEventKind},
};
use axum::{extract::Request, extract::State, response::Response};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    path::Path,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

/// Upper bound of links per request (a document with more is not realistic).
const MAX_LINKS: usize = 10_000;

#[derive(Debug, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS), ts(export))]
pub struct ResolveLink {
    pub kind: LinkKind,
    /// As written in the document: `Note`, `dir/Note`, `../a.md#x`…
    pub target: String,
}

/// Body of `POST /api/resolve`.
#[derive(Debug, Deserialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS), ts(export))]
pub struct ResolveRequest {
    /// File in which the links are written.
    pub from: String,
    pub links: Vec<ResolveLink>,
}

/// Response of `POST /api/resolve`.
#[derive(Debug, Serialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS), ts(export))]
pub struct ResolveResponse {
    /// One entry per requested link, in order: the file it points to, or `null`.
    pub resolved: Vec<Option<String>>,
}

/// Snapshot of the names of the vault.
pub struct Cached {
    pub index: WikiIndex,
    pub files: HashSet<String>,
    built: Instant,
}

/// Safety net if the watcher is not available: the index is not trusted for longer than this.
const MAX_AGE: Duration = Duration::from_secs(30);

/// Name index of the vault, rebuilt only when the set of files changes.
#[derive(Default)]
pub struct IndexCache {
    generation: AtomicU64,
    slot: Mutex<Option<Arc<Cached>>>,
}

impl IndexCache {
    pub async fn get(&self, root: &Path) -> Arc<Cached> {
        if let Some(cached) = self.slot.lock().unwrap().clone() {
            if cached.built.elapsed() < MAX_AGE {
                return cached;
            }
        }
        let generation = self.generation.load(Ordering::SeqCst);
        let files = fs::list_markdown(root).await;
        let cached = Arc::new(Cached {
            index: WikiIndex::new(&files),
            files: files.into_iter().collect(),
            built: Instant::now(),
        });
        let mut slot = self.slot.lock().unwrap();
        // If an event arrived while listing, the list may be stale: do not keep it.
        if self.generation.load(Ordering::SeqCst) == generation {
            *slot = Some(cached.clone());
        }
        cached
    }

    pub fn invalidate(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        *self.slot.lock().unwrap() = None;
    }

    /// A change of an already known file does not alter the set of names.
    pub fn on_event(&self, event: &DiskEvent) {
        if event.kind == DiskEventKind::Change {
            let slot = self.slot.lock().unwrap();
            if slot
                .as_ref()
                .is_some_and(|cached| cached.files.contains(&event.path))
            {
                return;
            }
        }
        self.invalidate();
    }

    /// Invalidates the cache with every event of the watcher (needs a Tokio runtime).
    pub fn follow(self: &Arc<Self>, mut events: tokio::sync::broadcast::Receiver<DiskEvent>) {
        use tokio::sync::broadcast::error::RecvError;
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let cache = self.clone();
        runtime.spawn(async move {
            loop {
                match events.recv().await {
                    Ok(event) => cache.on_event(&event),
                    Err(RecvError::Lagged(_)) => cache.invalidate(),
                    Err(RecvError::Closed) => break,
                }
            }
        });
    }
}

pub async fn resolve_post(
    State(state): State<AppState>,
    req: Request,
) -> Result<Response, ApiError> {
    let request: ResolveRequest = serde_json::from_value(body_json(req).await?)
        .map_err(|_| ApiError::new(400, "Invalid request."))?;
    if request.links.len() > MAX_LINKS {
        return Err(ApiError::new(400, "Too many links."));
    }
    let cached = state.resolver.get(&state.root).await;
    let resolved = request
        .links
        .iter()
        .map(|link| resolve_link(&cached.index, link.kind, &link.target, &request.from))
        .collect();
    Ok(json_response(200, &ResolveResponse { resolved }, NO_STORE))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(kind: DiskEventKind, path: &str) -> DiskEvent {
        DiskEvent {
            kind,
            path: path.to_string(),
        }
    }

    fn vault(name: &str) -> std::path::PathBuf {
        let root =
            std::env::temp_dir().join(format!("markvi-index-cache-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("a.md"), "").unwrap();
        root
    }

    #[tokio::test]
    async fn rebuilds_only_when_the_set_of_files_changes() {
        let root = vault("rebuild");
        let cache = IndexCache::default();
        let first = cache.get(&root).await;
        assert!(Arc::ptr_eq(&first, &cache.get(&root).await));

        // Modifying a known file does not change the names.
        cache.on_event(&event(DiskEventKind::Change, "a.md"));
        assert!(Arc::ptr_eq(&first, &cache.get(&root).await));

        // A new file does.
        std::fs::write(root.join("b.md"), "").unwrap();
        cache.on_event(&event(DiskEventKind::Change, "b.md"));
        let second = cache.get(&root).await;
        assert!(!Arc::ptr_eq(&first, &second));
        assert!(second.files.contains("b.md"), "{:?}", second.files);

        // So do deletions and a watcher that lost events.
        std::fs::remove_file(root.join("b.md")).unwrap();
        cache.on_event(&event(DiskEventKind::Delete, "b.md"));
        assert!(!cache.get(&root).await.files.contains("b.md"));
        let third = cache.get(&root).await;
        cache.on_event(&event(DiskEventKind::Resync, ""));
        assert!(!Arc::ptr_eq(&third, &cache.get(&root).await));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn an_invalidation_during_the_listing_does_not_keep_the_stale_list() {
        let root = vault("race");
        let cache = IndexCache::default();
        // Simulates the event arriving between the generation read and the store.
        let generation = cache.generation.load(Ordering::SeqCst);
        cache.invalidate();
        assert_ne!(generation, cache.generation.load(Ordering::SeqCst));
        let built = cache.get(&root).await;
        assert!(Arc::ptr_eq(&built, &cache.get(&root).await));
        let _ = std::fs::remove_dir_all(&root);
    }
}
