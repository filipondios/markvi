//! Helpers shared by the integration tests. Each test binary uses a subset.
#![allow(dead_code)]

use std::{
    fs,
    io::{Read, Write},
    net::TcpStream,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::atomic::{AtomicUsize, Ordering},
    time::{Duration, Instant},
};

static COUNTER: AtomicUsize = AtomicUsize::new(0);
/// Prevents two servers from choosing the same free port when created in parallel.
static PORT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// A free local port (best effort: it is released before the caller binds it).
pub fn free_port() -> u16 {
    let socket = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    socket.local_addr().unwrap().port()
}

/// Temporary directory, unique per call, removed on drop.
pub struct Temp(PathBuf);

impl Temp {
    pub fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "markvi-test-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    pub fn path(&self) -> &Path {
        &self.0
    }

    /// Writes a file (creating its parent directories) and returns its path.
    pub fn write(&self, relative: &str, body: &str) -> PathBuf {
        let path = self.0.join(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, body).unwrap();
        path
    }

    pub fn link(&self, relative: &str, target: &str) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, self.0.join(relative)).unwrap();
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// The `markvi` binary serving a temporary directory on a free port.
pub struct Server {
    pub root: PathBuf,
    pub child: Child,
    pub port: u16,
}

impl Server {
    /// Serves a temporary directory with the given `(relative path, body)` files.
    pub fn with_files(files: &[(&str, &str)]) -> Self {
        let _port_guard = PORT_LOCK.lock().unwrap();
        let root = std::env::temp_dir().join(format!(
            "markvi-server-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        for (name, body) in files {
            fs::write(root.join(name), body).unwrap();
        }
        let port = free_port();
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

    pub fn wait_exit(&mut self, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if let Ok(Some(_)) = self.child.try_wait() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        false
    }

    /// Sends a raw request and returns the whole answer as text.
    pub fn request(&self, request: impl AsRef<str>) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        write!(stream, "{}", request.as_ref()).unwrap();
        let mut answer = String::new();
        let _ = stream.read_to_string(&mut answer);
        answer
    }

    /// `request` with a method, a target and a body (with `Content-Length`).
    pub fn send(&self, method: &str, target: &str, body: &str) -> String {
        self.request(format!(
            "{method} {target} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            self.port,
            body.len()
        ))
    }

    /// Returns (headers, body) without passing the body through UTF-8.
    pub fn request_bytes(&self, path: &str) -> (String, Vec<u8>) {
        self.request_response(format!(
            "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
            self.port
        ))
    }

    pub fn request_response(&self, request: impl AsRef<str>) -> (String, Vec<u8>) {
        let mut stream = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        write!(stream, "{}", request.as_ref()).unwrap();
        let mut answer = Vec::new();
        let _ = stream.read_to_end(&mut answer);
        let split = answer
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
            .expect("HTTP response without end of headers");
        (
            String::from_utf8_lossy(&answer[..split]).into_owned(),
            answer[split + 4..].to_vec(),
        )
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = fs::remove_dir_all(&self.root);
    }
}
