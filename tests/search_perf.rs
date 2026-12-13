//! Performance regression: a search with no results over ~94 MB must be fast.
mod common;

use common::Temp;
use markvi_server::search::{search_markdown, ScanOptions};
use std::{
    fs,
    time::Instant,
};

#[tokio::test(flavor = "multi_thread")]
#[cfg_attr(debug_assertions, ignore = "timing threshold only in release")]
async fn search_without_results_over_94mb_is_fast() {
    let temp = Temp::new();
    let body = "a".repeat(23_500);
    for index in 0..4000 {
        fs::write(
            temp.path().join(format!("{index:04}.md")),
            format!("# note {index}\n{body}\n"),
        )
        .unwrap();
    }

    let start = Instant::now();
    let results = search_markdown(temp.path(), "zzz_no_match_zzz", ScanOptions::default()).await;
    let elapsed = start.elapsed();

    assert!(results.results.is_empty());
    assert!(
        elapsed.as_millis() < 500,
        "the search took {elapsed:?} over ~94 MB"
    );
}
