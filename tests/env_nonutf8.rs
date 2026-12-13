//! The binary starts even if an environment variable is not UTF-8.
mod common;

#[cfg(unix)]
#[test]
fn starts_with_non_utf8_environment_variable() {
    use std::{
        ffi::OsStr,
        io::{BufRead, BufReader},
        os::unix::ffi::OsStrExt,
        process::{Command, Stdio},
    };
    let root = common::Temp::new();
    let mut child = Command::new(env!("CARGO_BIN_EXE_markvi"))
        .arg(root.path())
        .arg("--port")
        .arg(common::free_port().to_string())
        .env("BAD", OsStr::from_bytes(b"\xff\xfe"))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut first = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut first)
        .unwrap();
    let _ = child.kill();
    let status = child.wait().unwrap();
    assert!(
        first.starts_with("markvi serving"),
        "unexpected output: {first:?} ({status})"
    );
}
