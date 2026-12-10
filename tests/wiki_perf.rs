//! Regression: `wiki_links` must be linear even with many failed candidates.
use markvi_server::core::pure::wiki_links;
use std::time::Instant;

#[test]
#[cfg_attr(debug_assertions, ignore = "timing threshold only in release")]
fn wiki_links_is_not_quadratic_with_600kb() {
    for pattern in ["[[a ", "[[a]] "] {
        let mut text = String::with_capacity(600_000);
        while text.len() < 600_000 {
            text.push_str(pattern);
        }
        let start = Instant::now();
        let links = wiki_links(&text);
        let elapsed = start.elapsed();
        assert!(
            elapsed.as_millis() < 100,
            "{pattern:?} took {elapsed:?} ({} links)",
            links.len()
        );
    }
}

#[test]
fn wiki_links_keeps_utf16_offsets_with_multibyte() {
    let links = wiki_links("é [[Ä]] x 😀[[B]]");
    assert_eq!(
        links
            .iter()
            .map(|(offset, _, _)| *offset)
            .collect::<Vec<_>>(),
        vec![2, 12]
    );
    assert_eq!(links[0].2.target, "Ä");
    assert_eq!(links[1].2.target, "B");
}
