//! Moving and deleting run to completion even when the client cuts the request.
use axum::{
    body::Body,
    extract::State,
    http::{Method, Request},
};
use markvi_server::{
    api::{self, AppState, StaticAssets},
    fs,
    watch::FileWatcher,
};
use std::{path::PathBuf, time::Duration};

fn setup(name: &str) -> (PathBuf, AppState, FileWatcher) {
    let root = std::env::temp_dir().join(format!("markvi-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("a.md"), "a").unwrap();
    let root = std::fs::canonicalize(&root).unwrap();
    let watcher = FileWatcher::new(&root);
    let state = AppState::new(root.clone(), 3000, PathBuf::new(), watcher.hub(), StaticAssets::new());
    (root, state, watcher)
}

/// Holds the lock on `file` until released via the returned channel.
async fn hold_lock(state: &AppState, file: PathBuf) -> tokio::sync::oneshot::Sender<()> {
    let (release, wait) = tokio::sync::oneshot::channel::<()>();
    let locks = state.locks.clone();
    tokio::spawn(async move {
        let key = fs::lock_key(&file).await;
        fs::with_file_lock(&locks, &key, async move {
            let _ = wait.await;
        })
        .await;
    });
    tokio::time::sleep(Duration::from_millis(50)).await;
    release
}

#[tokio::test]
async fn cancelled_move_post_completes() {
    let (root, state, _watcher) = setup("cancel-move");
    let release = hold_lock(&state, root.join("a.md")).await;
    let req = Request::builder()
        .method(Method::POST)
        .uri("/api/move")
        .body(Body::from(r#"{"from":"a.md","to":"new/b.md"}"#))
        .unwrap();
    // The client cuts off while the move waits for the lock.
    let cut = tokio::time::timeout(Duration::from_millis(100), api::move_post(State(state), req)).await;
    assert!(cut.is_err(), "should still be waiting for the lock");
    let _ = release.send(());
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!root.join("a.md").exists(), "the source should have moved");
    assert!(root.join("new/b.md").exists(), "the destination should exist");
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn cancelled_file_delete_completes() {
    let (root, state, _watcher) = setup("cancel-delete");
    let release = hold_lock(&state, root.join("a.md")).await;
    let req = Request::builder()
        .method(Method::DELETE)
        .uri("/api/file?path=a.md")
        .body(Body::empty())
        .unwrap();
    let cut = tokio::time::timeout(Duration::from_millis(100), api::file_delete(State(state), req)).await;
    assert!(cut.is_err(), "should still be waiting for the lock");
    let _ = release.send(());
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!root.join("a.md").exists(), "the deletion should have completed");
    let _ = std::fs::remove_dir_all(&root);
}
