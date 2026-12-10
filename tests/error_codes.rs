//! Los nombres inválidos devuelven 400, no 500.
use std::{
    io::{Read, Write},
    net::TcpStream,
    path::PathBuf,
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

struct Server {
    root: PathBuf,
    child: Child,
    port: u16,
}

impl Server {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("markvi-errcodes-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("a.md"), "a").unwrap();
        let port = {
            let socket = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            socket.local_addr().unwrap().port()
        };
        let child = Command::new(env!("CARGO_BIN_EXE_markvi"))
            .arg(&root)
            .arg("--port")
            .arg(port.to_string())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline && TcpStream::connect(("127.0.0.1", port)).is_err() {
            std::thread::sleep(Duration::from_millis(20));
        }
        Self { root, child, port }
    }

    fn send(&self, method: &str, target: &str, body: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        write!(
            stream,
            "{method} {target} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            self.port,
            body.len()
        )
        .unwrap();
        let mut answer = String::new();
        let _ = stream.read_to_string(&mut answer);
        answer
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

#[test]
fn nombres_demasiado_largos_dan_400_y_no_crean_nada() {
    let server = Server::new();
    let long = "n".repeat(300);
    let cases = [
        ("POST", format!("/api/file?path={long}.md"), "hola".to_string()),
        ("POST", format!("/api/file?path=sub/{long}/x.md"), "hola".to_string()),
        ("PUT", format!("/api/file?path={long}.md&create=1"), "hola".to_string()),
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
    assert_eq!(names.len(), 1, "no debía crearse nada: {names:?}");
    assert!(server.root.join("a.md").exists());
}
