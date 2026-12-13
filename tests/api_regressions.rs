//! HTTP API regressions on temporary copies of the notes directory.
use std::{
    fs,
    io::{Read, Write},
    net::TcpStream,
    process::Command,
    time::Duration,
};

mod common;

use common::Server as Fixture;

/// A server with a few files, as most tests expect.
fn fixture() -> Fixture {
    Fixture::with_files(&[
        ("index.md", "# index\n"),
        ("config.toml", "theme = 'dark'\n"),
        ("note with space.md", "# space\n"),
    ])
}

#[test]
fn guard_and_fallback_do_not_change_with_middleware() {
    let fixture = fixture();
    let bad_host = fixture
        .request("GET /api/tree HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n");
    assert!(bad_host.contains("403 Forbidden"), "{bad_host:?}");
    assert!(bad_host.contains("Host not allowed."), "{bad_host:?}");

    let bad_origin = fixture.request(
        "POST /api/file?path=index.md HTTP/1.1\r\nHost: 127.0.0.1:PORT\r\nOrigin: http://evil.example\r\nContent-Length: 1\r\nConnection: close\r\n\r\nx"
            .replace("PORT", &fixture.port.to_string()),
    );
    assert!(bad_origin.contains("403 Forbidden"), "{bad_origin:?}");
    assert!(bad_origin.contains("Origin not allowed."), "{bad_origin:?}");

    let fallback = fixture.request(
        "POST /no-exists HTTP/1.1\r\nHost: 127.0.0.1:PORT\r\nConnection: close\r\n\r\n"
            .replace("PORT", &fixture.port.to_string()),
    );
    assert!(fallback.contains("404 Not Found"), "{fallback:?}");
    assert!(!fallback.to_lowercase().contains("allow:"), "{fallback:?}");
}

#[test]
fn move_via_http_moves_and_rejects_existing_destination() {
    let fixture = fixture();
    fs::write(fixture.root.join("source.md"), "content").unwrap();
    let body = r#"{"from":"source.md","to":"destination.md"}"#;
    let answer = fixture.request(format!(
        "POST /api/move HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        fixture.port,
        body.len()
    ));
    assert!(answer.contains("204 No Content"), "{answer:?}");
    assert_eq!(
        fs::read_to_string(fixture.root.join("destination.md")).unwrap(),
        "content"
    );
    assert!(!fixture.root.join("source.md").exists());

    let body = r#"{"from":"index.md","to":"destination.md"}"#;
    let answer = fixture.request(format!(
        "POST /api/move HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        fixture.port,
        body.len()
    ));
    assert!(answer.contains("409 Conflict"), "{answer:?}");
    assert_eq!(
        fs::read_to_string(fixture.root.join("destination.md")).unwrap(),
        "content"
    );
    assert!(fixture.root.join("index.md").exists());
}

#[test]
fn non_utf8_file_is_lossy_in_get_put_ifmatch_and_search() {
    let fixture = fixture();
    fs::write(fixture.root.join("note.md"), b"word \xE9\n").unwrap();

    let get = fixture.request(
        "GET /api/file?path=note.md HTTP/1.1\r\nHost: 127.0.0.1:PORT\r\nConnection: close\r\n\r\n"
            .replace("PORT", &fixture.port.to_string()),
    );
    assert!(get.contains("200 OK"), "{get:?}");
    let etag = get
        .lines()
        .find_map(|line| {
            line.to_ascii_lowercase()
                .starts_with("etag:")
                .then(|| line.split_once(':').unwrap().1.trim().to_string())
        })
        .expect("GET without ETag");

    let search = fixture.request(
        "GET /api/search?q=word HTTP/1.1\r\nHost: 127.0.0.1:PORT\r\nConnection: close\r\n\r\n"
            .replace("PORT", &fixture.port.to_string()),
    );
    assert!(
        search.contains("note.md"),
        "the search omitted the file: {search:?}"
    );

    let put = fixture.request(
        format!(
            "PUT /api/file?path=note.md&force=1 HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nIf-Match: {etag}\r\nContent-Length: 5\r\nConnection: close\r\n\r\nfresh",
            fixture.port
        ),
    );
    assert!(
        put.contains("204 No Content"),
        "PUT If-Match failed: {put:?}"
    );
}

#[test]
fn files_serve_binaries_byte_for_byte_and_markdown_stays_intact() {
    let fixture = fixture();
    let png = [0x89, 0xFF, 0x00, 0x02, 0xC3, 0x28];
    fs::write(fixture.root.join("blob.png"), png).unwrap();

    let (headers, body) = fixture.request_bytes("/files/blob.png");
    assert!(headers.contains("200 OK"), "{headers:?}");
    assert_eq!(body, png, "PNG came out corrupted");
    assert!(
        headers.to_lowercase().contains("content-type: image/png"),
        "{headers:?}"
    );
    assert!(
        headers
            .to_lowercase()
            .contains("content-security-policy: sandbox"),
        "{headers:?}"
    );
    assert!(
        headers
            .to_lowercase()
            .contains("x-content-type-options: nosniff"),
        "{headers:?}"
    );

    let (_, md) = fixture.request_bytes("/files/index.md");
    assert_eq!(md, b"# index\n");
}

#[test]
fn body_larger_than_16mib_returns_413() {
    let fixture = fixture();
    let body = "x".repeat(16 * 1024 * 1024 + 1);
    let answer = fixture.request(format!(
        "PUT /api/file?path=index.md HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        fixture.port,
        body.len()
    ));
    assert!(answer.contains("413"), "{answer:?}");
    assert_eq!(
        fs::read_to_string(fixture.root.join("index.md")).unwrap(),
        "# index\n"
    );
}

#[test]
fn backlinks_responds_200_with_multibyte_percent_encoded_link() {
    let fixture = fixture();
    fs::write(fixture.root.join("source.md"), "[x](%aé.md)\n").unwrap();
    let answer = fixture.request(
        "GET /api/backlinks?path=index.md HTTP/1.1\r\nHost: 127.0.0.1:PORT\r\nConnection: close\r\n\r\n"
            .replace("PORT", &fixture.port.to_string()),
    );
    assert!(
        answer.contains("200 OK"),
        "unexpected response: {answer:?}"
    );
}

#[test]
fn rejects_delete_of_non_markdown_files() {
    let fixture = fixture();
    let answer = fixture.request(
        "DELETE /api/file?path=config.toml HTTP/1.1\r\nHost: 127.0.0.1:PORT\r\nConnection: close\r\n\r\n"
            .replace("PORT", &fixture.port.to_string()),
    );
    assert!(answer.contains("400 Bad Request"), "{answer:?}");
    assert!(
        answer.contains("Only .md files are supported."),
        "{answer:?}"
    );
    assert!(fixture.root.join("config.toml").exists());
}

#[test]
fn conflicting_if_match_writes_have_one_winner() {
    let fixture = fixture();
    let current = fixture.request(
        "GET /api/file?path=index.md HTTP/1.1\r\nHost: 127.0.0.1:PORT\r\nConnection: close\r\n\r\n"
            .replace("PORT", &fixture.port.to_string()),
    );
    let etag = current
        .lines()
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            name.eq_ignore_ascii_case("etag")
                .then(|| value.trim().to_string())
        })
        .expect("ETag in GET /api/file");

    // All requests are sent before being read so the server processes them
    // in parallel on the same file and with the same ETag.
    let mut streams = Vec::new();
    for i in 0..20 {
        let mut stream = TcpStream::connect(("127.0.0.1", fixture.port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let body = format!("writer {i}\n");
        write!(
            stream,
            "PUT /api/file?path=index.md HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nIf-Match: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            fixture.port,
            etag,
            body.len(),
            body
        )
        .unwrap();
        streams.push(stream);
    }
    let mut statuses = Vec::new();
    for mut stream in streams {
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        let status = answer.lines().next().unwrap_or("").to_string();
        statuses.push(status);
    }
    let ok = statuses
        .iter()
        .filter(|s| s.contains("204 No Content"))
        .count();
    let conflicts = statuses
        .iter()
        .filter(|s| s.contains("409 Conflict"))
        .count();
    assert_eq!(ok, 1, "only one write must win: {statuses:?}");
    assert_eq!(conflicts, 19, "the rest must receive 409: {statuses:?}");
}

#[test]
fn sigterm_closes_server_with_sse_client_open() {
    let mut fixture = fixture();
    let mut stream = TcpStream::connect(("127.0.0.1", fixture.port)).unwrap();
    write!(
        stream,
        "GET /api/events HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
        fixture.port
    )
    .unwrap();
    let status = Command::new("kill")
        .args(["-TERM", &fixture.child.id().to_string()])
        .status()
        .unwrap();
    assert!(status.success());
    let exited = fixture.wait_exit(Duration::from_secs(5));
    let _ = stream.shutdown(std::net::Shutdown::Both);
    assert!(exited, "server did not close with an SSE client open");
}

fn get_request(fixture: &Fixture, path: &str) -> String {
    fixture.request(format!(
        "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
        fixture.port
    ))
}

#[test]
fn percent_encoding_and_plus_in_query() {
    let fixture = fixture();
    // A bad escape in a /files/ path is a 400; other methods on it fall through to 404.
    let bad = fixture.request(format!(
        "GET /files/%ZZ.md HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
        fixture.port
    ));
    assert!(bad.contains("400 Bad Request"), "{bad:?}");
    let method = fixture.request(format!(
        "POST /files/index.md HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
        fixture.port
    ));
    assert!(
        method.contains("404 Not Found") && !method.to_lowercase().contains("allow:"),
        "{method:?}"
    );

    fs::write(fixture.root.join("c++ notes.md"), "# cpp\n").unwrap();
    fs::write(fixture.root.join("a b.md"), "# ab\n").unwrap();
    fs::write(fixture.root.join("other.md"), "only c++ here\n").unwrap();

    let get = get_request(&fixture, "/api/file?path=c%2B%2B%20notes.md");
    assert!(get.contains("200 OK"), "{get:?}");

    let plus = get_request(&fixture, "/api/file?path=a+b.md");
    assert!(plus.contains("200 OK"), "{plus:?}");

    let search = get_request(&fixture, "/api/search?q=c%2B%2B");
    assert!(search.contains("other.md"), "{search:?}");

    // An unrelated badly encoded parameter does not affect the searched one...
    let other = get_request(&fixture, "/api/file?x=%zz&path=index.md");
    assert!(other.contains("200 OK"), "{other:?}");
    // ...but the invalid parameter itself returns 400.
    let bad = get_request(&fixture, "/api/file?path=%zz");
    assert!(bad.contains("400 Bad Request"), "{bad:?}");
}

#[test]
fn saving_non_utf8_requires_force_and_does_not_touch_disk() {
    let fixture = fixture();
    let original = b"word \xE9\n";
    fs::write(fixture.root.join("latin.md"), original).unwrap();
    let put = |query: &str| {
        fixture.request(format!(
            "PUT /api/file?path=latin.md{query} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Length: 5\r\nConnection: close\r\n\r\nfresh",
            fixture.port
        ))
    };

    let denied = put("");
    assert!(denied.contains("409"), "{denied:?}");
    assert!(denied.contains("not-utf8"), "{denied:?}");
    assert_eq!(fs::read(fixture.root.join("latin.md")).unwrap(), original);

    let get = get_request(&fixture, "/api/file?path=latin.md");
    assert!(get.contains("200 OK"), "{get:?}");
    assert!(get.to_lowercase().contains("x-markvi-lossy: 1"), "{get:?}");

    let forced = put("&force=1");
    assert!(forced.contains("204"), "{forced:?}");
    assert_eq!(fs::read(fixture.root.join("latin.md")).unwrap(), b"fresh");

    // Normal UTF-8: no lossy header and saved without force.
    let ok = fixture.request(format!(
        "PUT /api/file?path=index.md HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi",
        fixture.port
    ));
    assert!(ok.contains("204"), "{ok:?}");
    let get = get_request(&fixture, "/api/file?path=index.md");
    assert!(!get.to_lowercase().contains("x-markvi-lossy"), "{get:?}");
}

#[test]
fn files_serve_range_head_and_headers_for_any_type() {
    let fixture = fixture();
    let bytes: Vec<u8> = (0..100).collect();
    for name in ["clip.mp4", "clip.mov", "img.png"] {
        fs::write(fixture.root.join(name), &bytes).unwrap();
    }

    for name in ["clip.mp4", "clip.mov", "img.png"] {
        let (headers, body) = fixture.request_response(format!(
            "GET /files/{name} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nRange: bytes=0-9\r\nConnection: close\r\n\r\n",
            fixture.port
        ));
        let lower = headers.to_lowercase();
        assert!(headers.contains("206"), "{name}: {headers:?}");
        assert!(
            lower.contains("content-range: bytes 0-9/100"),
            "{headers:?}"
        );
        assert!(
            lower.contains("content-security-policy: sandbox"),
            "{headers:?}"
        );
        assert!(
            lower.contains("x-content-type-options: nosniff"),
            "{headers:?}"
        );
        assert!(lower.contains("cache-control: no-store"), "{headers:?}");
        assert_eq!(body, bytes[..10], "{name}");

        let (headers, body) = fixture.request_response(format!(
            "HEAD /files/{name} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
            fixture.port
        ));
        assert!(headers.contains("200 OK"), "{name}: {headers:?}");
        assert!(body.is_empty());
    }
    let (headers, _) = fixture.request_bytes("/files/clip.mp4");
    assert!(
        headers.to_lowercase().contains("content-type: video/mp4"),
        "{headers:?}"
    );
    let (headers, body) = fixture.request_bytes("/files/img.png");
    assert!(
        headers.to_lowercase().contains("content-type: image/png"),
        "{headers:?}"
    );
    assert_eq!(body, bytes);
    let (headers, _) = fixture.request_bytes("/files/index.md");
    assert!(
        headers
            .to_lowercase()
            .contains("content-type: text/markdown"),
        "{headers:?}"
    );
}

#[test]
fn put_create_on_existing_file_returns_409_and_does_not_overwrite() {
    let fixture = fixture();
    let put = |path: &str, query: &str| {
        fixture.request(format!(
            "PUT /api/file?path={path}{query} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Length: 5\r\nConnection: close\r\n\r\nfresh",
            fixture.port
        ))
    };
    let existing = put("index.md", "&create=1");
    assert!(existing.contains("409"), "{existing:?}");
    assert_eq!(
        fs::read_to_string(fixture.root.join("index.md")).unwrap(),
        "# index\n"
    );

    let created = put("fresh.md", "&create=1");
    assert!(created.contains("204"), "{created:?}");
    assert_eq!(
        fs::read_to_string(fixture.root.join("fresh.md")).unwrap(),
        "fresh"
    );
}

#[test]
fn static_files_respond_304_with_if_none_match() {
    let fixture = fixture();
    let first = get_request(&fixture, "/");
    assert!(first.contains("200 OK"), "{first:?}");
    let etag = first
        .lines()
        .find_map(|line| {
            line.to_ascii_lowercase()
                .starts_with("etag:")
                .then(|| line.split_once(':').unwrap().1.trim().to_string())
        })
        .expect("index without ETag");
    let conditional = |etag: &str| {
        fixture.request(format!(
            "GET / HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nIf-None-Match: {etag}\r\nConnection: close\r\n\r\n",
            fixture.port
        ))
    };
    let cached = conditional(&etag);
    assert!(cached.contains("304 Not Modified"), "{cached:?}");
    assert!(
        cached.to_lowercase().contains("cache-control:"),
        "{cached:?}"
    );
    assert!(!cached.contains("<!doctype"), "304 with body");
    let other = conditional("\"other\"");
    assert!(other.contains("200 OK"), "{other:?}");
    let weak = conditional(&format!("W/{etag}, \"x\""));
    assert!(weak.contains("304"), "{weak:?}");
}

/// Sends a request with a binary body and returns the response as text.
fn send_with_body(fixture: &Fixture, head: &str, body: &[u8]) -> String {
    let mut stream = TcpStream::connect(("127.0.0.1", fixture.port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    write!(
        stream,
        "{head} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        fixture.port,
        body.len()
    )
    .unwrap();
    stream.write_all(body).unwrap();
    let mut answer = Vec::new();
    let _ = stream.read_to_end(&mut answer);
    String::from_utf8_lossy(&answer).into_owned()
}

#[test]
fn non_utf8_body_returns_400_and_does_not_touch_disk() {
    let fixture = fixture();
    let original = fs::read(fixture.root.join("index.md")).unwrap();

    let put = send_with_body(&fixture, "PUT /api/file?path=index.md", b"hello \xff\xfe");
    assert!(put.contains("400"), "{put:?}");
    assert!(put.contains("not valid UTF-8"), "{put:?}");
    assert_eq!(fs::read(fixture.root.join("index.md")).unwrap(), original);

    let post = send_with_body(&fixture, "POST /api/file?path=new.md", b"\xff");
    assert!(post.contains("400"), "{post:?}");
    assert!(!fixture.root.join("new.md").exists());
}

#[test]
fn too_long_names_return_400_and_create_nothing() {
    let server = Fixture::with_files(&[("a.md", "a")]);
    let long = "n".repeat(300);
    let cases = [
        ("POST", format!("/api/file?path={long}.md"), "hello".to_string()),
        ("POST", format!("/api/file?path=sub/{long}/x.md"), "hello".to_string()),
        ("PUT", format!("/api/file?path={long}.md&create=1"), "hello".to_string()),
        (
            "POST",
            "/api/move".to_string(),
            format!(r#"{{"from":"a.md","to":"{long}.md"}}"#),
        ),
    ];
    for (method, target, body) in cases {
        let answer = server.send(method, &target, &body);
        assert!(answer.contains(" 400 "), "{method} {target:.60}: {answer:?}");
        assert!(answer.contains("too long"), "{answer:?}");
    }
    let names: Vec<_> = std::fs::read_dir(&server.root).unwrap().flatten().collect();
    assert_eq!(names.len(), 1, "nothing should have been created: {names:?}");
    assert!(server.root.join("a.md").exists());
}
