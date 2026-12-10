//! An unreadable directory is "unknown", not "deleted". They are skipped if the
//! permissions do not apply (e.g. running as root).
#![cfg(unix)]
use markvi_server::{fs, watch::FileWatcher};
use std::{os::unix::fs::PermissionsExt, path::Path, time::Duration};

fn unreadable_applies(dir: &Path) -> bool {
    std::fs::read_dir(dir).is_err()
}

fn vault(name: &str) -> std::path::PathBuf {
    let root = std::env::temp_dir().join(format!("markvi-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("d")).unwrap();
    std::fs::write(root.join("a.md"), "a").unwrap();
    std::fs::write(root.join("d/b.md"), "b").unwrap();
    std::fs::canonicalize(&root).unwrap()
}

fn restore(root: &Path) {
    let _ = std::fs::set_permissions(root.join("d"), std::fs::Permissions::from_mode(0o755));
    let _ = std::fs::remove_dir_all(root);
}

#[tokio::test]
async fn walk_marks_unreadable_directory_as_incomplete() {
    let root = vault("walk-incomplete");
    std::fs::set_permissions(root.join("d"), std::fs::Permissions::from_mode(0o000)).unwrap();
    if !unreadable_applies(&root.join("d")) {
        restore(&root);
        return;
    }
    let walk = fs::walk_tree(&root).await;
    assert_eq!(walk.incomplete, vec!["d/".to_string()]);
    assert!(!walk.failed);
    let paths: Vec<_> = walk.entries.iter().map(|e| e.path.as_str()).collect();
    assert_eq!(paths, vec!["a.md"]);
    restore(&root);
}

#[tokio::test]
async fn reconcile_does_not_delete_what_hangs_from_an_unreadable_directory() {
    let root = vault("reconcile-incomplete");
    let mut watcher = FileWatcher::new(&root);
    let mut events = watcher.subscribe();
    tokio::time::sleep(Duration::from_millis(600)).await;
    std::fs::set_permissions(root.join("d"), std::fs::Permissions::from_mode(0o000)).unwrap();
    if !unreadable_applies(&root.join("d")) {
        watcher.close();
        restore(&root);
        return;
    }
    while events.try_recv().is_ok() {}
    // Any creation triggers a reconcile with `d/` unreadable.
    std::fs::write(root.join("new.md"), "n").unwrap();
    let mut seen = Vec::new();
    let deadline = std::time::Instant::now() + Duration::from_millis(1200);
    while std::time::Instant::now() < deadline {
        if let Ok(Ok(event)) = tokio::time::timeout(Duration::from_millis(100), events.recv()).await {
            seen.push((event.kind, event.path));
        }
    }
    assert!(
        seen.iter().any(|(_, path)| path == "new.md"),
        "the creation event did not arrive: {seen:?}"
    );
    assert!(
        !seen.iter().any(|(_, path)| path.starts_with("d/")),
        "the unreadable part was treated as deleted: {seen:?}"
    );
    watcher.close();
    restore(&root);
}
