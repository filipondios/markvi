//! The watcher does not get stuck when deleting many non-Markdown files (release only).
use markvi_server::watch::FileWatcher;
use std::time::{Duration, Instant};

#[tokio::test(flavor = "multi_thread")]
#[cfg_attr(debug_assertions, ignore = "timing threshold only in release")]
async fn deleting_many_non_md_files_does_not_delay_the_next_event() {
    let root = std::env::temp_dir().join(format!("markvi-wperf-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    for dir in 0..300 {
        let path = root.join(format!("n{dir}"));
        std::fs::create_dir_all(&path).unwrap();
        for file in 0..100 {
            std::fs::write(path.join(format!("{file}.md")), "x").unwrap();
        }
    }
    std::fs::create_dir_all(root.join("img")).unwrap();
    for file in 0..10_000 {
        std::fs::write(root.join(format!("img/{file}.png")), "x").unwrap();
    }
    let root = std::fs::canonicalize(&root).unwrap();
    let mut watcher = FileWatcher::new(&root);
    let mut events = watcher.subscribe();
    tokio::time::sleep(Duration::from_millis(1500)).await;
    while events.try_recv().is_ok() {}

    for file in 0..10_000 {
        std::fs::remove_file(root.join(format!("img/{file}.png"))).unwrap();
    }
    std::fs::write(root.join("n0/0.md"), "changed").unwrap();
    let start = Instant::now();
    let mut latency = None;
    while start.elapsed() < Duration::from_secs(30) {
        if let Ok(Ok(event)) = tokio::time::timeout(Duration::from_millis(20), events.recv()).await {
            if event.path == "n0/0.md" {
                latency = Some(start.elapsed());
                break;
            }
        }
    }
    let latency = latency.expect("the .md event did not arrive");
    eprintln!(".md event latency after deleting 10000 png: {latency:?}");
    assert!(latency < Duration::from_millis(300), "latency of {latency:?}");
    watcher.close();
    let _ = std::fs::remove_dir_all(&root);
}
