//! Tree-walk performance with many directories (release only).
use markvi_server::{fs, watch::FileWatcher};
use std::time::{Duration, Instant};

fn make_vault(dirs: usize, name: &str) -> std::path::PathBuf {
    let root = std::env::temp_dir().join(format!("markvi-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    for index in 0..dirs {
        let dir = root.join(format!("g{}/d{index}", index % 20));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.md"), "x").unwrap();
    }
    root
}

#[tokio::test(flavor = "multi_thread")]
#[cfg_attr(debug_assertions, ignore = "timing threshold only in release")]
async fn listing_4000_directories_is_fast() {
    let root = make_vault(4000, "walk-perf");
    // Warming up the directory cache.
    let _ = fs::list_markdown_entries(&root).await;
    let start = Instant::now();
    let entries = fs::list_markdown_entries(&root).await;
    let elapsed = start.elapsed();
    assert_eq!(entries.len(), 4000);
    assert!(
        elapsed < Duration::from_millis(60),
        "listing 4000 directories took {elapsed:?}"
    );
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test(flavor = "multi_thread")]
#[cfg_attr(debug_assertions, ignore = "timing threshold only in release")]
async fn new_directory_is_notified_in_under_450ms_with_4000_directories() {
    let root = make_vault(4000, "watch-perf");
    let mut watcher = FileWatcher::new(&root);
    let mut events = watcher.subscribe();
    tokio::time::sleep(Duration::from_millis(1500)).await;
    while events.try_recv().is_ok() {}

    let start = Instant::now();
    std::fs::create_dir(root.join("g0/new")).unwrap();
    std::fs::write(root.join("g0/new/n.md"), "n").unwrap();
    let mut latency = None;
    while start.elapsed() < Duration::from_secs(5) {
        if let Ok(Ok(_)) = tokio::time::timeout(Duration::from_millis(20), events.recv()).await {
            latency = Some(start.elapsed());
            break;
        }
    }
    let latency = latency.expect("the new directory event did not arrive");
    assert!(
        latency < Duration::from_millis(450),
        "latency of {latency:?} with 4000 directories"
    );
    watcher.close();
    let _ = std::fs::remove_dir_all(&root);
}
