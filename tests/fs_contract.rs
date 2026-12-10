//! Filesystem and configuration contracts of the product.
//! Everything runs on temporary directories; `example/` is never written.
use markvi_server::{
    config,
    core::pure,
    fs::{self, HttpError},
};
use std::{
    fs::File,
    io::Write,
    path::{Path, PathBuf},
    sync::atomic::{AtomicUsize, Ordering},
};

static COUNTER: AtomicUsize = AtomicUsize::new(0);

struct Temp(PathBuf);

impl Temp {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "markvi-fs-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }

    fn write(&self, relative: &str, body: &str) -> PathBuf {
        let path = self.0.join(relative);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut file = File::create(&path).unwrap();
        file.write_all(body.as_bytes()).unwrap();
        path
    }

    fn link(&self, relative: &str, target: &str) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, self.0.join(relative)).unwrap();
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn err(result: Result<PathBuf, HttpError>) -> (u16, String) {
    match result {
        Ok(_) => (200, String::new()),
        Err(HttpError { status, message }) => (status, message),
    }
}

#[tokio::test]
async fn list_markdown_ignores_hidden_and_escaping_symlinks() {
    let temp = Temp::new();
    temp.write("a.MD", "a");
    temp.write("b.md", "b");
    temp.write("sub/d.md", "d");
    temp.write(".hidden.md", "x");
    temp.write("node_modules/x.md", "x");
    temp.link("link.md", "/etc/passwd");
    temp.link("broken.md", "no-exists");
    let mut listed = fs::list_markdown(temp.path()).await;
    listed.sort();
    assert_eq!(listed, vec!["a.MD", "b.md", "sub/d.md"]);
}

#[tokio::test]
async fn resolve_file_traversal_and_hidden() {
    let temp = Temp::new();
    temp.write("c.txt", "c");
    temp.write("sub/c.md", "c");
    temp.write(".hidden.md", "x");
    temp.write("node_modules/n.md", "x");
    temp.link("link.md", "/etc/passwd");
    let root = temp.path();

    assert_eq!(
        fs::resolve_file(root, Some("sub/../c.txt")).await.unwrap(),
        root.join("c.txt").canonicalize().unwrap()
    );
    for path in [
        "../secret.md",
        "sub/../../secret.md",
        "/etc/passwd",
        "link.md",
        ".",
    ] {
        assert_eq!(
            err(fs::resolve_file(root, Some(path)).await).0,
            403,
            "{path}"
        );
    }
    for path in [".hidden.md", "node_modules/n.md", "nothing.md", "sub"] {
        assert_eq!(
            err(fs::resolve_file(root, Some(path)).await).0,
            404,
            "{path}"
        );
    }
    assert_eq!(err(fs::resolve_file(root, None).await).0, 400);
    assert_eq!(err(fs::resolve_file(root, Some("a\0b.md")).await).0, 400);
}

#[tokio::test]
async fn resolve_writable_allows_missing_file_but_not_escaping_parent() {
    let temp = Temp::new();
    temp.write("sub/new.md", "x");
    temp.write(".hidden.md", "x");
    temp.link("link.md", "/etc/passwd");
    temp.link("broken.md", "no-exists");
    let root = temp.path();

    assert_eq!(
        fs::resolve_writable(root, Some("other.md")).await.unwrap(),
        root.join("other.md")
    );
    for path in ["../x.md", "/etc/x.md", "link.md", "broken.md"] {
        assert_eq!(
            err(fs::resolve_writable(root, Some(path)).await).0,
            403,
            "{path}"
        );
    }
    for path in [".hidden.md", "nothing/x.md", "sub"] {
        assert_eq!(
            err(fs::resolve_writable(root, Some(path)).await).0,
            404,
            "{path}"
        );
    }
}

#[tokio::test]
async fn resolve_new_checks_hidden_and_existing() {
    let temp = Temp::new();
    temp.write("exists.md", "x");
    temp.write("sub/.cache/x.md", "x");
    temp.link("link-outside", "/etc");
    temp.link("link-inside", "sub");
    temp.link("broken", "no-exists");
    let root = temp.path();

    for path in [
        "new.md",
        "sub/new.md",
        "a/b/c/new.md",
        "link-inside/n.md",
    ] {
        assert!(fs::resolve_new(root, Some(path)).await.is_ok(), "{path}");
    }
    for path in ["exists.md", "sub", "broken"] {
        assert_eq!(
            err(fs::resolve_new(root, Some(path)).await).0,
            409,
            "{path}"
        );
    }
    for path in [".hidden.md", "sub/.cache/x.md", "node_modules/x.md"] {
        assert_eq!(
            err(fs::resolve_new(root, Some(path)).await).0,
            400,
            "{path}"
        );
    }
    for path in ["../x.md", "/etc/x.md", "link-outside/n.md"] {
        assert_eq!(
            err(fs::resolve_new(root, Some(path)).await).0,
            403,
            "{path}"
        );
    }
}

#[tokio::test]
async fn symlink_entries_and_unique_paths() {
    let temp = Temp::new();
    temp.write("real.md", "# Destination\n");
    temp.write("realdir/a.md", "a");
    temp.link("link.md", "real.md");
    temp.link("linkdir", "realdir");
    temp.link("txtlink.md", "data.txt");
    temp.write("data.txt", "x");
    let root = temp.path();

    let entries = fs::list_markdown_entries(root).await;
    let mut paths: Vec<_> = entries.iter().map(|entry| entry.path.as_str()).collect();
    paths.sort();
    assert_eq!(
        paths,
        vec!["link.md", "linkdir/a.md", "real.md", "realdir/a.md"]
    );
    let link = entries
        .iter()
        .find(|entry| entry.path == "link.md")
        .unwrap();
    assert_eq!(link.real.as_deref(), Some("real.md"));
    assert_eq!(
        fs::unique_paths(&entries),
        vec!["real.md".to_string(), "realdir/a.md".to_string()]
    );

    let (real, entry) = fs::resolve_entry(root, Some("link.md")).await.unwrap();
    assert_eq!(real, root.join("real.md").canonicalize().unwrap());
    assert_eq!(entry, root.join("link.md"));
}

#[tokio::test]
async fn atomic_write_preserves_mode_and_leaves_no_temp() {
    let temp = Temp::new();
    let target = temp.write("note.md", "one\n");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        for mode in [0o600, 0o640, 0o664, 0o755] {
            std::fs::set_permissions(&target, std::fs::Permissions::from_mode(mode)).unwrap();
            fs::write_file_atomic(&target, "two\nwith ñ and 😀\n")
                .await
                .unwrap();
            let info = std::fs::metadata(&target).unwrap();
            assert_eq!(info.permissions().mode() & 0o7777, mode);
            assert_eq!(
                std::fs::read_to_string(&target).unwrap(),
                "two\nwith ñ and 😀\n"
            );
        }
    }
    let leftovers: Vec<_> = std::fs::read_dir(temp.path())
        .unwrap()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
        .collect();
    assert!(leftovers.is_empty());
}

#[tokio::test]
async fn atomic_write_failure_keeps_original_and_chmod_0444_succeeds() {
    let temp = Temp::new();
    let target = temp.write("note.md", "original");
    let directory_as_target = temp.path().join("sub");
    std::fs::create_dir(&directory_as_target).unwrap();
    assert!(fs::write_file_atomic(&directory_as_target, "x")
        .await
        .is_err());
    assert_eq!(std::fs::read_to_string(&target).unwrap(), "original");

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o444)).unwrap();
        fs::write_file_atomic(&target, "edited").await.unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "edited");
        let mode = std::fs::metadata(&target).unwrap().permissions().mode() & 0o7777;
        assert_eq!(mode, 0o444);
    }
}

#[tokio::test]
async fn exclusive_create_and_lock_queue() {
    let temp = Temp::new();
    let target = temp.path().join("created.md");
    fs::create_file_exclusive(&target, "# hello\n")
        .await
        .unwrap();
    assert_eq!(std::fs::read_to_string(&target).unwrap(), "# hello\n");
    assert!(fs::create_file_exclusive(&target, "other").await.is_err());
    assert_eq!(std::fs::read_to_string(&target).unwrap(), "# hello\n");

    let locks = fs::Locks::default();
    let order = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    for label in ["a", "b", "c"] {
        let order = order.clone();
        fs::with_file_lock(&locks, "key", async move {
            order.lock().unwrap().push(label);
        })
        .await;
    }
    assert_eq!(*order.lock().unwrap(), vec!["a", "b", "c"]);
}

#[test]
fn config_warnings_are_readable() {
    let text = "theme = 'neon'\n[keymap.leader]\nf = 'bogus'\n[keymap.view]\nJ = 5\n";
    let (_, warnings) = config::parse_config(Some(text));
    let joined = warnings.join(" | ");
    assert!(joined.contains("\"neon\""), "{joined}");
    assert!(joined.contains("\"bogus\""), "{joined}");
    assert!(joined.contains("5"), "{joined}");
    assert!(!joined.contains("String("), "{joined}");
    assert!(!joined.contains("Some("), "{joined}");
    assert!(!joined.contains("Integer("), "{joined}");
}

#[test]
fn config_defaults_validation_and_path_precedence() {
    let (config, warnings) = config::parse_config(None);
    assert_eq!(config, pure::default_config());
    assert!(warnings.is_empty());
    assert_eq!(config.leader_bindings.len(), 7);
    assert!(!config.render.remoteimages);

    let (config, warnings) = config::parse_config(Some("[render]\nfootnotes = 'no'\nblur = 1\n"));
    assert_eq!(warnings.len(), 2);
    assert!(warnings[0].contains("render.footnotes"));
    assert!(warnings[1].contains("render.blur"));
    assert!(config.render.footnotes);

    let (config, warnings) = config::parse_config(Some("theme = 'dark'\nleader = 'j'\n"));
    assert_eq!(config.theme, pure::Theme::Dark);
    assert_eq!(config.leader, " ");
    assert_eq!(warnings.len(), 1);

    assert_eq!(
        config::parse_sequence("g t"),
        Some(vec!["g".into(), "t".into()])
    );
    assert_eq!(config::parse_sequence("abcde"), None);
    assert_eq!(config::parse_sequence("\u{feff}"), None);

    // `TS .length` counts UTF-16, not bytes: 40 CJK must fit within the 64 limit.
    let lhs = "日".repeat(40);
    let rhs = "語".repeat(40);
    let text = format!("[keymap.normal]\n\"{lhs}\" = \"{rhs}\"\n");
    let (config, warnings) = config::parse_config(Some(&text));
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(config.vim_mappings.len(), 1);
    assert_eq!(
        config::parse_font("JetBrains Mono, monospace").as_deref(),
        Some("\"JetBrains Mono\", monospace")
    );

    let env = vec![
        ("HOME".into(), "/home/u".into()),
        ("XDG_CONFIG_HOME".into(), "relative".into()),
    ];
    assert_eq!(
        config::resolve_config_path(None, &env),
        PathBuf::from("/home/u/.config/markvi/config.toml")
    );
    assert_eq!(
        config::resolve_config_path(Some(Path::new("/tmp/x.toml")), &env),
        PathBuf::from("/tmp/x.toml")
    );
    assert_eq!(
        config::resolve_config_path(Some(Path::new("")), &env),
        PathBuf::from("/home/u/.config/markvi/config.toml")
    );
}

fn euid() -> Option<u32> {
    std::fs::read_to_string("/proc/self/status")
        .ok()?
        .lines()
        .find(|line| line.starts_with("Uid:"))?
        .split_whitespace()
        .nth(2)?
        .parse()
        .ok()
}

#[tokio::test]
async fn config_without_home_loads_nothing_and_does_not_touch_tmp() {
    let path = config::resolve_config_path_with_home(None, &[], None);
    assert!(path.as_os_str().is_empty(), "{}", path.display());
    let loaded = config::load_config(&path).await;
    assert!(!loaded.exists);
    assert_eq!(loaded.warnings.len(), 1);
    assert!(loaded.warnings[0].contains("HOME"), "{:?}", loaded.warnings);

    // With HOME or the system home it still resolves under ~/.config.
    let env = vec![("HOME".to_string(), "/home/u".to_string())];
    assert_eq!(
        config::resolve_config_path_with_home(None, &env, None),
        PathBuf::from("/home/u/.config/markvi/config.toml")
    );
    assert_eq!(
        config::resolve_config_path_with_home(None, &[], Some(PathBuf::from("/h"))),
        PathBuf::from("/h/.config/markvi/config.toml")
    );
}

#[test]
fn broken_toml_reports_line_and_column() {
    let (_, warnings) = config::parse_config(Some("theme = 'dark'\n\nfoo = = 3\n"));
    assert_eq!(warnings.len(), 1);
    assert!(
        warnings[0].starts_with("Syntax error at line 3, col"),
        "{warnings:?}"
    );
}

#[tokio::test]
async fn config_over_1_mib_is_ignored_with_warning() {
    let temp = Temp::new();
    let big = temp.write("big.toml", &format!("# {}\n", "x".repeat(1024 * 1024)));
    let loaded = config::load_config(&big).await;
    assert!(loaded.exists);
    assert_eq!(loaded.warnings.len(), 1);
    assert!(
        loaded.warnings[0].contains("1 MiB"),
        "{:?}",
        loaded.warnings
    );

    let ok = temp.write("ok.toml", "theme = 'dark'\n");
    let loaded = config::load_config(&ok).await;
    assert!(loaded.warnings.is_empty());
    assert_eq!(loaded.config.theme, pure::Theme::Dark);
}

#[cfg(unix)]
#[tokio::test]
async fn config_with_non_utf8_name_is_loaded() {
    use std::os::unix::ffi::OsStringExt;

    let temp = Temp::new();
    let name = std::ffi::OsString::from_vec(b"cfg\xff.toml".to_vec());
    let path = temp.path().join(name);
    std::fs::write(&path, "theme = 'dark'\n").unwrap();

    let env: Vec<(String, String)> = Vec::new();
    assert_eq!(
        config::resolve_config_path(Some(path.as_path()), &env),
        path
    );
    let loaded = config::load_config(&path).await;
    assert!(loaded.exists);
    assert_eq!(loaded.config.theme, pure::Theme::Dark);
}

#[tokio::test]
async fn unreadable_config_is_not_reported_as_missing() {
    // root can read files with mode 000.
    if euid() == Some(0) {
        return;
    }
    let temp = Temp::new();
    let missing = config::load_config(&temp.path().join("no.toml")).await;
    assert!(!missing.exists);
    assert!(missing.warnings.is_empty());

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let path = temp.write("config.toml", "theme = 'dark'\n");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000)).unwrap();
        let loaded = config::load_config(&path).await;
        assert!(loaded.exists);
        assert_eq!(loaded.warnings.len(), 1);
        assert!(loaded.warnings[0].starts_with("Could not read the file:"));
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
    }
}

#[cfg(unix)]
#[tokio::test]
async fn non_utf8_names_are_omitted_from_listing() {
    use std::{ffi::OsStr, os::unix::ffi::OsStrExt};
    let temp = Temp::new();
    temp.write("ok.md", "ok");
    temp.write("sub/inside.md", "x");
    // Latin-1 bytes for a non-ASCII file name: not addressable via the API (would return 404).
    std::fs::write(temp.path().join(OsStr::from_bytes(b"caf\xe9.md")), "x").unwrap();
    // A non-UTF-8 directory is omitted along with its entire subtree.
    let bad_dir = temp.path().join(OsStr::from_bytes(b"d\xffir"));
    std::fs::create_dir(&bad_dir).unwrap();
    std::fs::write(bad_dir.join("child.md"), "x").unwrap();

    let listed = fs::list_markdown(temp.path()).await;
    assert_eq!(listed, vec!["ok.md".to_string(), "sub/inside.md".to_string()]);
}
