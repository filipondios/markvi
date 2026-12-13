//! `POST /api/resolve` and the backlinks use the same resolution: what the reader sees
//! as a link to a file and what that file lists as backlinks must agree. In-process
//! (no real server): the requests go straight to the router.
use axum::{
    body::{to_bytes, Body},
    http::{Method, Request},
};
use markvi_server::{
    api::{self, AppState, StaticAssets},
    search::{extract_links_for_tests, markdown_target, LinkKind},
    watch::FileWatcher,
};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
};
use tower::ServiceExt;

const PORT: u16 = 3000;

struct Vault {
    root: PathBuf,
    router: axum::Router,
    _watcher: FileWatcher,
}

impl Vault {
    fn new(name: &str, files: &[(String, String)]) -> Self {
        let root = std::env::temp_dir().join(format!("markvi-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        for (path, body) in files {
            let file = root.join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, body).unwrap();
        }
        let root = std::fs::canonicalize(&root).unwrap();
        let watcher = FileWatcher::new(&root);
        let state = AppState::new(
            root.clone(),
            PORT,
            PathBuf::new(),
            watcher.hub(),
            StaticAssets::new(),
        );
        Self {
            root,
            router: api::router(state),
            _watcher: watcher,
        }
    }

    async fn call(&self, method: Method, url: &str, body: Option<Value>) -> (u16, Value) {
        let mut request = Request::builder()
            .method(method)
            .uri(url)
            .header("host", format!("127.0.0.1:{PORT}"));
        let body = match body {
            Some(value) => {
                request = request.header("content-type", "application/json");
                Body::from(value.to_string())
            }
            None => Body::empty(),
        };
        let response = self
            .router
            .clone()
            .oneshot(request.body(body).unwrap())
            .await
            .unwrap();
        let status = response.status().as_u16();
        let bytes = to_bytes(response.into_body(), 1 << 24).await.unwrap();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    async fn resolve(&self, from: &str, links: &[(&str, &str)]) -> Vec<Option<String>> {
        let links: Vec<Value> = links
            .iter()
            .map(|(kind, target)| json!({ "kind": kind, "target": target }))
            .collect();
        let (status, body) = self
            .call(
                Method::POST,
                "/api/resolve",
                Some(json!({ "from": from, "links": links })),
            )
            .await;
        assert_eq!(status, 200, "{body}");
        body["resolved"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().map(str::to_string))
            .collect()
    }

    async fn backlinks(&self, path: &str) -> BTreeSet<String> {
        let (status, body) = self
            .call(
                Method::GET,
                &format!("/api/backlinks?path={}", encode(path)),
                None,
            )
            .await;
        assert_eq!(status, 200, "backlinks of {path:?}: {body}");
        body["results"]
            .as_array()
            .unwrap()
            .iter()
            .map(|hit| hit["path"].as_str().unwrap().to_string())
            .collect()
    }
}

impl Drop for Vault {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn encode(path: &str) -> String {
    path.bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'/' => {
                (byte as char).to_string()
            }
            _ => format!("%{byte:02X}"),
        })
        .collect()
}

fn kind_name(kind: LinkKind) -> &'static str {
    match kind {
        LinkKind::Wiki => "wiki",
        LinkKind::Markdown => "markdown",
    }
}

/// Same tie-break everywhere: equal depth, then byte order of the path. `[[Note]]`
/// finds the same file whatever the ICU collation of whoever asks (the browser used to
/// choose with `localeCompare`, and the backlinks with bytes).
#[tokio::test]
async fn resolve_is_deterministic_on_ties() {
    let files: Vec<(String, String)> = ["archive/note.md", "Projects/Note.md", "other.md"]
        .iter()
        .map(|path| (path.to_string(), String::new()))
        .collect();
    let vault = Vault::new("resolve-ties", &files);
    let answers = vault
        .resolve(
            "other.md",
            &[
                ("wiki", "Note"),
                ("wiki", "note"),
                ("wiki", "missing"),
                ("wiki", ""),
                ("markdown", "archive/note.md"),
            ],
        )
        .await;
    assert_eq!(
        answers,
        vec![
            Some("Projects/Note.md".to_string()),
            Some("Projects/Note.md".to_string()),
            None,
            Some("other.md".to_string()),
            Some("archive/note.md".to_string()),
        ]
    );
}

#[tokio::test]
async fn resolve_rejects_bad_requests() {
    let vault = Vault::new("resolve-bad", &[("a.md".into(), String::new())]);
    for body in [
        json!({}),
        json!({ "from": "a.md" }),
        json!({ "from": "a.md", "links": [{ "kind": "other", "target": "x" }] }),
        json!({ "from": "a.md", "links": [{ "kind": "wiki" }] }),
    ] {
        let (status, _) = vault
            .call(Method::POST, "/api/resolve", Some(body.clone()))
            .await;
        assert_eq!(status, 400, "{body}");
    }
    let many: Vec<Value> = (0..10_001)
        .map(|_| json!({ "kind": "wiki", "target": "a" }))
        .collect();
    let (status, _) = vault
        .call(
            Method::POST,
            "/api/resolve",
            Some(json!({ "from": "a.md", "links": many })),
        )
        .await;
    assert_eq!(status, 400);
    // Only POST: other methods fall to the generic API fallback, not to the resolver.
    let (status, _) = vault.call(Method::GET, "/api/resolve", None).await;
    assert_ne!(status, 200);
}

#[tokio::test]
async fn resolve_sees_files_created_and_deleted_through_the_api() {
    let vault = Vault::new("resolve-fresh", &[("a.md".into(), String::new())]);
    assert_eq!(
        vault.resolve("a.md", &[("wiki", "Later")]).await,
        vec![None]
    );

    let (status, _) = vault
        .call(Method::POST, "/api/file?path=Later.md", None)
        .await;
    assert!(status < 300, "{status}");
    assert_eq!(
        vault.resolve("a.md", &[("wiki", "Later")]).await,
        vec![Some("Later.md".to_string())]
    );

    let (status, _) = vault
        .call(Method::DELETE, "/api/file?path=Later.md", None)
        .await;
    assert!(status < 300, "{status}");
    assert_eq!(
        vault.resolve("a.md", &[("wiki", "Later")]).await,
        vec![None]
    );
}

/// For every document of the corpus (the same one that checks the extractor against
/// `marked`): the files that the endpoint says a document points to are exactly the
/// ones that list that document as a backlink.
#[tokio::test]
async fn resolve_endpoint_and_backlinks_agree_on_the_corpus() {
    #[derive(serde::Deserialize)]
    struct Fixture {
        cases: Vec<Case>,
    }
    #[derive(serde::Deserialize)]
    struct Case {
        id: String,
        source: String,
    }
    let fixture: Fixture =
        serde_json::from_str(include_str!("fixtures/links.json")).expect("valid fixture");
    // Hand-written cases and a part of the random ones (the scan has a result limit).
    let cases: Vec<&Case> = fixture
        .cases
        .iter()
        .filter(|case| !case.id.starts_with("random-") || case.id.as_str() < "random-060")
        .collect();

    // Targets that exist: every other destination used by the corpus.
    let mut destinations = BTreeSet::new();
    for case in &cases {
        for (kind, target) in extract_links_for_tests(&case.source) {
            let path = match kind {
                LinkKind::Wiki => (!target.trim().is_empty() && !target.contains(['/', '\\', '.']))
                    .then(|| format!("{}.md", target.trim())),
                LinkKind::Markdown => markdown_target(&target, "x.md"),
            };
            // Hidden files are never listed (nor are they reachable by the API).
            destinations
                .extend(path.filter(|path| !path.split('/').any(|part| part.starts_with('.'))));
        }
    }
    let mut files: Vec<(String, String)> = destinations
        .iter()
        .enumerate()
        .filter(|(index, _)| index % 2 == 0)
        .map(|(_, path)| (path.clone(), String::new()))
        .collect();
    files.push(("deep/Note.md".into(), String::new()));
    files.push(("deep/er/note.md".into(), String::new()));
    let existing: BTreeSet<String> = files.iter().map(|(path, _)| path.clone()).collect();
    for case in &cases {
        files.push((format!("docs/{}.md", case.id), case.source.clone()));
    }
    let vault = Vault::new("resolve-corpus", &files);

    let mut expected: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for case in &cases {
        let from = format!("docs/{}.md", case.id);
        let links = extract_links_for_tests(&case.source);
        if links.is_empty() {
            continue;
        }
        let request: Vec<(&str, &str)> = links
            .iter()
            .map(|(kind, target)| (kind_name(*kind), target.as_str()))
            .collect();
        for resolved in vault.resolve(&from, &request).await.into_iter().flatten() {
            if resolved != from {
                expected.entry(resolved).or_default().insert(from.clone());
            }
        }
    }
    assert!(
        expected.len() > 5,
        "the corpus should reach several files: {expected:?}"
    );

    for path in &existing {
        let wanted = expected.get(path).cloned().unwrap_or_default();
        assert_eq!(
            vault.backlinks(path).await,
            wanted,
            "backlinks of {path} differ from what /api/resolve says"
        );
    }
}
