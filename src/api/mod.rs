//! HTTP handlers and static routes of the Markvi server.
//! The `Host`/`Origin` guard applies only to the routes of `createRoutes`, like Bun.

use crate::{
    config::{self, LoadedConfig},
    core::{hash, pure},
    fs::{self, HttpError, Locks},
    search,
    watch::SseHub,
};
use axum::{
    body::{to_bytes, Body},
    extract::{Request, State},
    http::{header, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response, Sse},
};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::Arc,
};
use thiserror::Error;
use tower::ServiceExt;
use tower_http::services::ServeFile;

const NO_STORE: &str = "no-store";
const MAX_QUERY: usize = 200;
const MAX_BODY: usize = 16 * 1024 * 1024;

/// Response of `GET /api/tree`.
#[derive(Debug, Serialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS), ts(export))]
pub struct TreeResponse {
    pub files: Vec<String>,
}

/// Machine-readable reason of an error that the client may handle specially.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS), ts(export))]
pub enum ErrorCode {
    #[serde(rename = "not-utf8")]
    NotUtf8,
}

/// Body of every error response (4xx/5xx with JSON).
#[derive(Debug, Serialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS), ts(export))]
pub struct ErrorBody {
    pub error: String,
    /// Current ETag of the file, on an `If-Match` conflict.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub etag: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub code: Option<ErrorCode>,
}

impl ErrorBody {
    fn message(error: impl Into<String>) -> Self {
        Self {
            error: error.into(),
            etag: None,
            code: None,
        }
    }

    fn conflict(etag: String) -> Self {
        Self {
            error: "The file changed on disk.".into(),
            etag: Some(etag),
            code: None,
        }
    }

    fn not_utf8() -> Self {
        Self {
            error: "The file is not valid UTF-8; saving would alter it.".into(),
            etag: None,
            code: Some(ErrorCode::NotUtf8),
        }
    }
}

#[derive(Debug, Error)]
pub enum ApiError {
    #[error("{0}")]
    Http(u16, String),
    #[error("{0}")]
    Io(#[from] std::io::Error),
    #[error("{0}")]
    Body(#[from] axum::Error),
}

impl ApiError {
    fn new(status: u16, message: impl Into<String>) -> Self {
        Self::Http(status, message.into())
    }
}

impl From<HttpError> for ApiError {
    fn from(error: HttpError) -> Self {
        Self::Http(error.status, error.message)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, message) = match self {
            Self::Http(status, message) => (status, message),
            Self::Body(_) => (500, "Internal error.".to_string()),
            Self::Io(error) => match error.raw_os_error() {
                Some(2) | Some(20) => (404, "File or folder not found.".to_string()),
                Some(13) | Some(1) | Some(30) => {
                    (403, "No permission to access the file.".to_string())
                }
                Some(21) => (400, "The path is not a file.".to_string()),
                Some(36) => (400, "The file or folder name is too long.".to_string()),
                Some(40) => (
                    400,
                    "Too many levels of symbolic links.".to_string(),
                ),
                Some(17) => (
                    409,
                    "A file or folder already exists at that path.".to_string(),
                ),
                Some(28) => (507, "No space left on disk.".to_string()),
                _ => (500, "Internal error.".to_string()),
            },
        };
        json_response(status, &ErrorBody::message(message), NO_STORE)
    }
}

fn json_response<T: Serialize>(status: u16, value: &T, cache_control: &str) -> Response {
    Response::builder()
        .status(StatusCode::from_u16(status).unwrap())
        .header("content-type", "application/json;charset=utf-8")
        .header("cache-control", cache_control)
        .body(Body::from(serde_json::to_vec(value).expect("serializable response")))
        .expect("valid response")
}

fn empty_response(status: u16, etag: Option<String>) -> Response {
    let mut builder = Response::builder()
        .status(StatusCode::from_u16(status).unwrap())
        .header("cache-control", NO_STORE);
    if let Some(etag) = etag {
        builder = builder.header("etag", etag);
    }
    builder.body(Body::empty()).expect("valid response")
}

fn text_response(
    status: u16,
    content_type: &str,
    body: String,
    etag: Option<String>,
    extra: &[(&str, &str)],
) -> Response {
    let mut builder = Response::builder()
        .status(StatusCode::from_u16(status).unwrap())
        .header("cache-control", NO_STORE)
        .header("content-type", content_type);
    if let Some(etag) = etag {
        builder = builder.header("etag", etag);
    }
    for (name, value) in extra {
        builder = builder.header(*name, *value);
    }
    builder.body(Body::from(body)).expect("valid response")
}

/// Weak comparison (RFC 9110 §13.1.2) of `If-None-Match` with an etag; supports a list and `*`.
fn etag_matches(header: &str, etag: &str) -> bool {
    let strip = |tag: &str| tag.trim().trim_start_matches("W/").to_string();
    let wanted = strip(etag);
    header
        .split(',')
        .any(|candidate| candidate.trim() == "*" || strip(candidate) == wanted)
}

fn not_modified(etag: &str, cache_control: &str) -> Response {
    Response::builder()
        .status(StatusCode::NOT_MODIFIED)
        .header("cache-control", cache_control)
        .header("etag", etag)
        .body(Body::empty())
        .expect("valid response")
}

fn if_none_match(req: &Request) -> Option<&str> {
    req.headers()
        .get(header::IF_NONE_MATCH)
        .and_then(|value| value.to_str().ok())
}

mod embedded {
    include!(concat!(env!("OUT_DIR"), "/frontend_assets.rs"));
}

fn embedded_file(url: &str) -> &'static [u8] {
    embedded::FILES
        .iter()
        .find(|(path, _)| *path == url)
        .map(|(_, bytes)| *bytes)
        .unwrap_or_else(|| panic!("asset not embedded: {url}"))
}

type StaticFile = (&'static [u8], String, String, Option<String>);

pub struct StaticAssets {
    index: &'static [u8],
    index_etag: Option<String>,
    files: HashMap<String, StaticFile>,
    fallback_status: u16,
    fallback_body: String,
}

impl StaticAssets {
    pub fn new() -> Self {
        let manifest: Value =
            serde_json::from_str(embedded::MANIFEST).expect("valid static manifest");
        let index_etag = manifest["index"]["etag"].as_str().map(str::to_string);
        let index_file = manifest["index"]["file"].as_str().unwrap();
        let index = embedded_file(&format!("/{index_file}"));
        let mut files = HashMap::new();
        for (url, entry) in manifest["assets"].as_object().unwrap() {
            files.insert(
                url.clone(),
                (
                    embedded_file(url),
                    entry["content_type"].as_str().unwrap().to_string(),
                    entry["cache_control"].as_str().unwrap().to_string(),
                    entry["etag"].as_str().map(str::to_string),
                ),
            );
        }
        Self {
            index,
            index_etag,
            files,
            fallback_status: manifest["fallback"]["status"].as_u64().unwrap() as u16,
            fallback_body: manifest["fallback"]["body"].as_str().unwrap().to_string(),
        }
    }

    /// `index_response` or 304 if `If-None-Match` matches its etag.
    fn index_conditional(&self, if_none_match: Option<&str>) -> Response {
        if let (Some(etag), Some(header)) = (&self.index_etag, if_none_match) {
            if etag_matches(header, etag) {
                return not_modified(etag, "no-cache");
            }
        }
        self.index_response()
    }

    fn asset_conditional(&self, path: &str, if_none_match: Option<&str>) -> Option<Response> {
        let (_, _, cache_control, etag) = self.files.get(path)?;
        if let (Some(etag), Some(header)) = (etag, if_none_match) {
            if etag_matches(header, etag) {
                return Some(not_modified(etag, cache_control));
            }
        }
        self.asset_response(path)
    }

    fn index_response(&self) -> Response {
        let mut builder = Response::builder()
            .status(StatusCode::OK)
            .header("content-type", "text/html;charset=utf-8")
            .header("cache-control", "no-cache");
        if let Some(etag) = &self.index_etag {
            builder = builder.header("etag", etag.as_str());
        }
        builder
            .body(Body::from(self.index))
            .expect("valid response")
    }

    fn asset_response(&self, path: &str) -> Option<Response> {
        let (bytes, content_type, cache_control, etag) = self.files.get(path)?;
        let mut builder = Response::builder()
            .status(StatusCode::OK)
            .header("content-type", content_type.as_str())
            .header("cache-control", cache_control.as_str());
        if let Some(etag) = etag {
            builder = builder.header("etag", etag.as_str());
        }
        Some(builder.body(Body::from(*bytes)).expect("valid response"))
    }

    fn fallback(&self) -> Response {
        Response::builder()
            .status(StatusCode::from_u16(self.fallback_status).unwrap())
            .header("content-type", "text/plain;charset=utf-8")
            .body(Body::from(self.fallback_body.clone()))
            .expect("valid response")
    }
}

impl Default for StaticAssets {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Clone)]
pub struct AppState {
    pub root: Arc<PathBuf>,
    pub port: u16,
    pub config_path: Arc<PathBuf>,
    pub locks: Arc<Locks>,
    pub sse: Arc<SseHub>,
    pub assets: Arc<StaticAssets>,
    hosts: Arc<Vec<String>>,
    origins: Arc<Vec<String>>,
}

impl AppState {
    pub fn new(
        root: PathBuf,
        port: u16,
        config_path: PathBuf,
        sse: Arc<SseHub>,
        assets: StaticAssets,
    ) -> Self {
        let suffix = if port == 80 {
            String::new()
        } else {
            format!(":{port}")
        };
        let hosts = [pure::HOSTNAME, "localhost"]
            .iter()
            .map(|name| format!("{name}{suffix}"))
            .collect();
        let origins = [pure::HOSTNAME, "localhost"]
            .iter()
            .map(|name| format!("http://{name}{suffix}"))
            .collect();
        Self {
            root: Arc::new(root),
            port,
            config_path: Arc::new(config_path),
            locks: Arc::new(Locks::default()),
            sse,
            assets: Arc::new(assets),
            hosts: Arc::new(hosts),
            origins: Arc::new(origins),
        }
    }

    fn guard(&self, req: &Request) -> Result<(), ApiError> {
        let host = req
            .headers()
            .get(header::HOST)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("");
        if !self.hosts.iter().any(|allowed| allowed == host) {
            return Err(ApiError::new(403, "Host not allowed."));
        }
        if req.method() != Method::GET && req.method() != Method::HEAD {
            if let Some(origin) = req
                .headers()
                .get(header::ORIGIN)
                .and_then(|value| value.to_str().ok())
            {
                if !self.origins.iter().any(|allowed| allowed == origin) {
                    return Err(ApiError::new(403, "Origin not allowed."));
                }
            }
        }
        Ok(())
    }
}

/// Decodes an `application/x-www-form-urlencoded` component: first `+` → space
/// on the raw text, then `%XX` (so `%2B` remains `+`).
fn decode_form(raw: &str) -> Option<String> {
    pure::percent_decode(&raw.replace('+', " "))
}

fn query_param(req: &Request, key: &str) -> Option<String> {
    let query = req.uri().query()?;
    for pair in query.split('&') {
        let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
        // A badly encoded name cannot be the one sought: ignore it without affecting the rest.
        if decode_form(name).is_some_and(|decoded| decoded == key) {
            return decode_form(value);
        }
    }
    None
}

fn too_large() -> ApiError {
    ApiError::new(413, "Payload too large.")
}

async fn body_string(req: Request) -> Result<String, ApiError> {
    let bytes = to_bytes(req.into_body(), MAX_BODY)
        .await
        .map_err(|_| too_large())?;
    String::from_utf8(bytes.to_vec())
        .map_err(|_| ApiError::new(400, "The body is not valid UTF-8."))
}

async fn markdown_file(state: &AppState, path: Option<String>) -> Result<PathBuf, ApiError> {
    let file = fs::resolve_file(&state.root, path.as_deref()).await?;
    if !pure::is_markdown_path(&file.to_string_lossy()) {
        return Err(ApiError::new(400, "Only .md files are supported."));
    }
    Ok(file)
}

async fn body_json(req: Request) -> Result<Value, ApiError> {
    let bytes = to_bytes(req.into_body(), MAX_BODY)
        .await
        .map_err(|_| too_large())?;
    Ok(serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

// ---- handlers -------------------------------------------------------------

pub async fn tree_get(State(state): State<AppState>, _req: Request) -> Result<Response, ApiError> {
    let files = fs::list_markdown(&state.root).await;
    Ok(json_response(200, &TreeResponse { files }, NO_STORE))
}

pub async fn config_get(
    State(state): State<AppState>,
    _req: Request,
) -> Result<Response, ApiError> {
    let loaded: LoadedConfig = config::load_config(&state.config_path).await;
    Ok(json_response(
        200,
        &loaded,
        NO_STORE,
    ))
}

pub async fn search_get(State(state): State<AppState>, req: Request) -> Result<Response, ApiError> {
    let query = query_param(&req, "q").unwrap_or_default();
    let query = query.trim();
    if query.chars().count() > MAX_QUERY {
        return Err(ApiError::new(400, "The query is too long."));
    }
    let results = search::search_markdown(&state.root, query, search::ScanOptions::default()).await;
    Ok(json_response(
        200,
        &results,
        NO_STORE,
    ))
}

pub async fn backlinks_get(
    State(state): State<AppState>,
    req: Request,
) -> Result<Response, ApiError> {
    markdown_file(&state, query_param(&req, "path")).await?;
    let path = query_param(&req, "path").unwrap_or_default();
    let target = search::posix_normalize(&pure::normalize_path(&path));
    let results =
        search::search_backlinks(&state.root, &target, search::ScanOptions::default()).await;
    Ok(json_response(
        200,
        &results,
        NO_STORE,
    ))
}

pub async fn file_get(State(state): State<AppState>, req: Request) -> Result<Response, ApiError> {
    let file = markdown_file(&state, query_param(&req, "path")).await?;
    let (content, lossy) = fs::read_text(&file).await?;
    let etag = hash::etag(&content);
    let extra: &[(&str, &str)] = if lossy {
        &[("x-markvi-lossy", "1")]
    } else {
        &[]
    };
    Ok(text_response(
        200,
        "text/plain; charset=utf-8",
        content,
        Some(etag),
        extra,
    ))
}

pub async fn file_put(State(state): State<AppState>, req: Request) -> Result<Response, ApiError> {
    let create = query_param(&req, "create").as_deref() == Some("1");
    let file = if create {
        let file = fs::resolve_writable(&state.root, query_param(&req, "path").as_deref()).await?;
        if !pure::is_markdown_path(&file.to_string_lossy()) {
            return Err(ApiError::new(400, "Only .md files are supported."));
        }
        file
    } else {
        markdown_file(&state, query_param(&req, "path")).await?
    };
    let if_match = state.guard_header(&axum::http::header::IF_MATCH, &req);
    let force = query_param(&req, "force").as_deref() == Some("1");
    let body = body_string(req).await?;

    let locks = state.locks.clone();
    let response_etag = hash::etag(&body);
    let result = tokio::spawn(async move {
        let key = fs::lock_key(&file).await;
        fs::with_file_lock(&locks, &key, async move {
            // A single read: serves for the ETag and to know whether the file is UTF-8.
            let read = if if_match.is_some() || !force {
                Some(tokio::fs::read(&file).await)
            } else {
                None
            };
            if let Some(if_match) = if_match {
                let bytes = match &read {
                    Some(Ok(bytes)) => bytes,
                    Some(Err(error)) if error.kind() == std::io::ErrorKind::NotFound => {
                        return Err(ApiError::new(404, "File not found."));
                    }
                    Some(Err(error)) => {
                        return Err(std::io::Error::new(error.kind(), error.to_string()).into());
                    }
                    None => unreachable!("always read with If-Match"),
                };
                let etag = hash::etag(&String::from_utf8_lossy(bytes));
                if if_match != "*" && if_match != etag {
                    return Ok(Some(json_response(
                        409,
                        &ErrorBody::conflict(etag),
                        NO_STORE,
                    )));
                }
            } else if create {
                // `create=1` only creates: without `If-Match` it does not overwrite an existing file.
                if tokio::fs::symlink_metadata(&file).await.is_ok() {
                    return Err(ApiError::new(
                        409,
                        "A file or folder already exists at that path.",
                    ));
                }
            } else if tokio::fs::metadata(&file).await.is_err() {
                return Err(ApiError::new(404, "File not found."));
            }
            if !force && matches!(&read, Some(Ok(bytes)) if std::str::from_utf8(bytes).is_err()) {
                return Ok(Some(json_response(
                    409,
                    &ErrorBody::not_utf8(),
                    NO_STORE,
                )));
            }
            fs::spawn_write(file, body, false)
                .await
                .map_err(|_| ApiError::new(500, "Internal error."))??;
            Ok(None)
        })
        .await
    })
    .await
    .map_err(|_| ApiError::new(500, "Internal error."))??;
    Ok(result.unwrap_or_else(|| empty_response(204, Some(response_etag))))
}

pub async fn file_post(State(state): State<AppState>, req: Request) -> Result<Response, ApiError> {
    let path = query_param(&req, "path");
    let path = path.as_deref().unwrap_or("");
    if path.is_empty() || !pure::is_markdown_path(path) {
        return Err(ApiError::new(400, "Only .md files are supported."));
    }
    let file = fs::resolve_new(&state.root, Some(path)).await?;
    let body = body_string(req).await?;
    let locks = state.locks.clone();
    tokio::spawn(async move {
        let key = fs::lock_key(&file).await;
        fs::with_file_lock(&locks, &key, async move {
            // Parent directories are created under the lock and just before writing;
            // if the write fails, the ones created are removed.
            let created = create_parents(&file).await?;
            let etag = hash::etag(&body);
            let written = match fs::spawn_write(file, body, true).await {
                Ok(result) => result.map_err(ApiError::from),
                Err(_) => Err(ApiError::new(500, "Internal error.")),
            };
            if let Err(error) = written {
                remove_created(&created).await;
                return Err(error);
            }
            Ok(empty_response(201, Some(etag)))
        })
        .await
    })
    .await
    .map_err(|_| ApiError::new(500, "Internal error."))?
}

pub async fn file_delete(
    State(state): State<AppState>,
    req: Request,
) -> Result<Response, ApiError> {
    let (real, entry) =
        fs::resolve_entry(&state.root, query_param(&req, "path").as_deref()).await?;
    if !pure::is_markdown_path(&real.to_string_lossy()) {
        return Err(ApiError::new(400, "Only .md files are supported."));
    }
    let if_match = state.guard_header(&axum::http::header::IF_MATCH, &req);
    // In its own task: if the client disconnects, the deletion is not interrupted midway.
    let locks = state.locks.clone();
    tokio::spawn(async move {
        fs::with_file_lock(&locks, &fs::lock_key(&real).await, async {
            if let Some(if_match) = if_match {
                if if_match != "*" {
                    let content = fs::read_lossy(&real).await?;
                    let etag = hash::etag(&content);
                    if if_match != etag {
                        return Ok(json_response(
                            409,
                            &ErrorBody::conflict(etag),
                            NO_STORE,
                        ));
                    }
                }
            }
            tokio::fs::remove_file(&entry).await?;
            Ok(empty_response(204, None))
        })
        .await
    })
    .await
    .map_err(|_| ApiError::new(500, "Internal error."))?
}

/// Creates the missing parent directories of `file` and returns the ones created
/// (from outermost to innermost).
async fn create_parents(file: &Path) -> std::io::Result<Vec<PathBuf>> {
    let Some(parent) = file.parent() else {
        return Ok(Vec::new());
    };
    let mut missing = Vec::new();
    let mut current = parent;
    while tokio::fs::symlink_metadata(current).await.is_err() {
        missing.push(current.to_path_buf());
        match current.parent() {
            Some(next) => current = next,
            None => break,
        }
    }
    missing.reverse();
    if let Err(error) = tokio::fs::create_dir_all(parent).await {
        remove_created(&missing).await;
        return Err(error);
    }
    Ok(missing)
}

/// Removes, from innermost to outermost, the directories created by `create_parents`.
/// `remove_dir` only deletes empty directories, so it never touches others' content.
async fn remove_created(created: &[PathBuf]) {
    for dir in created.iter().rev() {
        let _ = tokio::fs::remove_dir(dir).await;
    }
}

/// `move_into` creating the target's parents first; on failure, leaves no empty directories.
async fn move_with_parents(real: &Path, entry: &Path, target: &Path) -> Result<(), ApiError> {
    let created = create_parents(target).await?;
    let result = move_into(real, entry, target).await;
    if result.is_err() {
        remove_created(&created).await;
    }
    result
}

/// Moves `entry` to `target` with the lock already held. `real` is the target of the
/// link when `entry` is a symlink (Unix only).
async fn move_into(real: &Path, entry: &Path, target: &Path) -> Result<(), ApiError> {
    // `resolve_new` happened before the lock: the target may have been created.
    match tokio::fs::symlink_metadata(target).await {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
        Ok(_) => {
            return Err(ApiError::new(
                409,
                "A file or folder already exists at that path.",
            ))
        }
    }

    #[cfg(unix)]
    {
        let metadata = tokio::fs::symlink_metadata(entry).await?;
        if metadata.file_type().is_symlink() {
            // The parent may itself be a link: the relative path is computed from its real path.
            let parent = tokio::fs::canonicalize(target.parent().unwrap_or(Path::new("/"))).await?;
            let link = relative_path(&parent, real);
            tokio::fs::symlink(link, target).await?;
            tokio::fs::remove_file(entry).await?;
            return Ok(());
        }
    }
    #[cfg(not(unix))]
    let _ = real;

    // For regular files, link + delete: never a rename onto a
    // target that appeared between the check and the write.
    link_or_rename(entry, target, tokio::fs::hard_link(entry, target).await).await
}

/// Completes the move according to the result of `hard_link(entry, target)`.
async fn link_or_rename(
    entry: &Path,
    target: &Path,
    linked: std::io::Result<()>,
) -> Result<(), ApiError> {
    match linked {
        Ok(()) => tokio::fs::remove_file(entry).await?,
        Err(error) if fs::hard_link_unsupported(&error) => {
            // Without hard links: rename, after rechecking that the target is still free.
            match tokio::fs::symlink_metadata(target).await {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
                Ok(_) => {
                    return Err(ApiError::new(
                        409,
                        "A file or folder already exists at that path.",
                    ))
                }
            }
            rename_or_copy(entry, target, tokio::fs::rename(entry, target).await).await?;
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            return Err(ApiError::new(
                409,
                "A file or folder already exists at that path.",
            ));
        }
        Err(error) => return Err(error.into()),
    }
    Ok(())
}

fn is_cross_device(error: &std::io::Error) -> bool {
    // EXDEV is 18 on Linux and macOS (`ErrorKind::CrossesDevices` requires Rust 1.85).
    cfg!(any(target_os = "linux", target_os = "macos")) && error.raw_os_error() == Some(18)
}

/// Result of `rename(entry, target)`. If it crosses devices (EXDEV), copies to a
/// temporary file next to the target, publishes it without overwriting anything, and deletes the source.
async fn rename_or_copy(
    entry: &Path,
    target: &Path,
    renamed: std::io::Result<()>,
) -> Result<(), ApiError> {
    match renamed {
        Ok(()) => Ok(()),
        Err(error) if is_cross_device(&error) => copy_move(entry, target).await,
        Err(error) => Err(error.into()),
    }
}

async fn copy_move(entry: &Path, target: &Path) -> Result<(), ApiError> {
    let exists = || ApiError::new(409, "A file or folder already exists at that path.");
    let temp = fs::temp_path_for(target);
    if let Err(error) = tokio::fs::copy(entry, &temp).await {
        let _ = tokio::fs::remove_file(&temp).await;
        return Err(error.into());
    }
    let published = match tokio::fs::hard_link(&temp, target).await {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Err(exists()),
        Err(error) if fs::hard_link_unsupported(&error) => {
            // Without hard links: rename within the same directory, with the target free.
            if tokio::fs::symlink_metadata(target).await.is_ok() {
                Err(exists())
            } else {
                tokio::fs::rename(&temp, target).await.map_err(ApiError::from)
            }
        }
        Err(error) => Err(error.into()),
    };
    let _ = tokio::fs::remove_file(&temp).await;
    published?;
    if let Err(error) = tokio::fs::remove_file(entry).await {
        // Do not leave a duplicate file: remove the just-published copy.
        let _ = tokio::fs::remove_file(target).await;
        return Err(error.into());
    }
    Ok(())
}

pub async fn move_post(State(state): State<AppState>, req: Request) -> Result<Response, ApiError> {
    let payload = body_json(req).await?;
    let from = payload.get("from").and_then(Value::as_str);
    let to = payload.get("to").and_then(Value::as_str);
    let (Some(from), Some(to)) = (from, to) else {
        return Err(ApiError::new(400, "Missing or invalid path."));
    };
    if !pure::is_markdown_path(from) || !pure::is_markdown_path(to) {
        return Err(ApiError::new(400, "Only .md files are supported."));
    }
    let (real, entry) = fs::resolve_entry(&state.root, Some(from)).await?;
    let target = fs::resolve_new(&state.root, Some(to)).await?;
    // Deviation A-019: also lock the target for two concurrent moves.
    let mut keys = [fs::lock_key(&real).await, fs::lock_key(&target).await];
    keys.sort();
    let locks = state.locks.clone();
    let first = keys[0].clone();
    let second = keys[1].clone();
    // In its own task: if the client disconnects between `hard_link` and `remove_file`
    // (or after creating parents), no duplicate file or empty folders would remain.
    tokio::spawn(async move {
        fs::with_file_lock(&locks, &first, async {
            fs::with_file_lock(&locks, &second, async {
                move_with_parents(&real, &entry, &target).await?;
                Ok(empty_response(204, None))
            })
            .await
        })
        .await
    })
    .await
    .map_err(|_| ApiError::new(500, "Internal error."))?
}

pub async fn events_get(
    State(state): State<AppState>,
    _req: Request,
) -> Result<Response, ApiError> {
    let (receiver, cancel, guard) = state.sse.subscribe();
    let stream = state.sse.stream(
        receiver,
        cancel,
        std::time::Duration::from_millis(pure::SSE_HEARTBEAT_MS),
        guard,
    );
    let mut response = Sse::new(stream).into_response();
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/event-stream"),
    );
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static(NO_STORE));
    response
        .headers_mut()
        .insert("x-accel-buffering", HeaderValue::from_static("no"));
    Ok(response)
}

async fn files_dispatch(State(state): State<AppState>, req: Request) -> Result<Response, ApiError> {
    if matches!(req.method(), &Method::GET | &Method::HEAD) {
        raw_get(State(state), req).await
    } else {
        Ok(state.assets.fallback())
    }
}

pub async fn raw_get(State(state): State<AppState>, req: Request) -> Result<Response, ApiError> {
    let encoded = req
        .uri()
        .path()
        .strip_prefix("/files/")
        .unwrap_or(req.uri().path());
    let decoded = percent_decode(encoded)?;
    let file = fs::resolve_file(&state.root, Some(&decoded)).await?;
    let is_markdown = pure::is_markdown_path(&file.to_string_lossy());
    // ServeFile provides Range, HEAD, If-Range, and MIME (mime_guess) without loading the file.
    let response = ServeFile::new(&file)
        .oneshot(req)
        .await
        .expect("ServeFile is infallible");
    let mut response = response.map(Body::new);
    let headers = response.headers_mut();
    if is_markdown {
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/markdown"),
        );
    }
    headers.insert(
        "content-security-policy",
        HeaderValue::from_static("sandbox"),
    );
    headers.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(NO_STORE));
    Ok(response)
}

pub async fn index_get(State(state): State<AppState>, req: Request) -> Response {
    state.assets.index_conditional(if_none_match(&req))
}

pub async fn asset_get(State(state): State<AppState>, req: Request) -> Response {
    state
        .assets
        .asset_conditional(req.uri().path(), if_none_match(&req))
        .unwrap_or_else(|| state.assets.fallback())
}

fn relative_path(from: &Path, to: &Path) -> PathBuf {
    let from_parts: Vec<_> = from.components().collect();
    let to_parts: Vec<_> = to.components().collect();
    let common = from_parts
        .iter()
        .zip(&to_parts)
        .take_while(|(a, b)| a == b)
        .count();
    let mut out = PathBuf::new();
    for _ in common..from_parts.len() {
        out.push("..");
    }
    for part in &to_parts[common..] {
        out.push(part.as_os_str());
    }
    out
}

fn percent_decode(value: &str) -> Result<String, ApiError> {
    pure::percent_decode(value).ok_or_else(|| ApiError::new(400, "Missing or invalid path."))
}

impl AppState {
    fn guard_header(&self, name: &header::HeaderName, req: &Request) -> Option<String> {
        req.headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(str::to_string)
    }
}

/// A single handler for `/api/*`: this avoids axum's `405` and an added `Allow`
/// header; the original returns a `fetch()` 404 for undefined methods.
async fn api_dispatch(State(state): State<AppState>, req: Request) -> Result<Response, ApiError> {
    let path = req.uri().path().to_string();
    let method = req.method().clone();
    match (path.as_str(), method) {
        (pure::TREE_URL, Method::GET) => tree_get(State(state), req).await,
        (pure::FILES_URL, Method::GET) => file_get(State(state), req).await,
        (pure::FILES_URL, Method::PUT) => file_put(State(state), req).await,
        (pure::FILES_URL, Method::POST) => file_post(State(state), req).await,
        (pure::FILES_URL, Method::DELETE) => file_delete(State(state), req).await,
        (pure::MOVE_URL, Method::POST) => move_post(State(state), req).await,
        (pure::CONFIG_URL, Method::GET) => config_get(State(state), req).await,
        (pure::SEARCH_URL, Method::GET) => search_get(State(state), req).await,
        (pure::BACKLINKS_URL, Method::GET) => backlinks_get(State(state), req).await,
        (pure::EVENTS_URL, Method::GET) => events_get(State(state), req).await,
        _ => Ok(state.assets.fallback()),
    }
}

async fn guard_middleware(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Result<Response, ApiError> {
    state.guard(&req)?;
    Ok(next.run(req).await)
}

pub fn router(state: AppState) -> axum::Router {
    use axum::routing::{any, get};

    let guarded = axum::Router::new()
        .route("/files/{*path}", any(files_dispatch))
        .route("/api/{*path}", any(api_dispatch))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            guard_middleware,
        ));

    axum::Router::new()
        .route("/", get(index_get))
        .route("/view/{*path}", get(index_get))
        .merge(guarded)
        .fallback(asset_get)
        .with_state(state)
}

pub fn bind_addr(port: u16) -> SocketAddr {
    SocketAddr::new(pure::HOSTNAME.parse().expect("valid HOSTNAME"), port)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    struct Temp(PathBuf);

    impl Temp {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "markvi-move-{}-{}",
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
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn status(error: ApiError) -> u16 {
        match error {
            ApiError::Http(status, _) => status,
            other => panic!("unexpected error: {other:?}"),
        }
    }

    #[test]
    fn invalid_name_errors_are_400() {
        for (errno, text) in [(36, "too long"), (40, "symbolic links")] {
            let response = ApiError::Io(std::io::Error::from_raw_os_error(errno)).into_response();
            assert_eq!(response.status(), 400, "errno {errno}");
            let body = futures_util::FutureExt::now_or_never(to_bytes(response.into_body(), 4096))
                .unwrap()
                .unwrap();
            assert!(String::from_utf8_lossy(&body).contains(text), "errno {errno}");
        }
    }

    #[tokio::test]
    async fn move_does_not_overwrite_a_target_appearing_under_the_lock() {
        let dir = Temp::new();
        let source = dir.path().join("a.md");
        let target = dir.path().join("b.md");
        std::fs::write(&source, "source").unwrap();
        std::fs::write(&target, "target").unwrap();

        let error = move_into(&source, &source, &target).await.unwrap_err();
        assert_eq!(status(error), 409);
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "target");
        assert_eq!(std::fs::read_to_string(&source).unwrap(), "source");
    }

    #[tokio::test]
    async fn moves_regular_file_and_link() {
        let dir = Temp::new();
        let source = dir.path().join("a.md");
        let target = dir.path().join("b.md");
        std::fs::write(&source, "content").unwrap();
        move_into(&source, &source, &target).await.unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "content");
        assert!(!source.exists());

        #[cfg(unix)]
        {
            let real = dir.path().join("real.md");
            let alias = dir.path().join("alias.md");
            let target = dir.path().join("moved.md");
            std::fs::write(&real, "# Target\n").unwrap();
            std::os::unix::fs::symlink("real.md", &alias).unwrap();
            move_into(&real, &alias, &target).await.unwrap();
            assert_eq!(std::fs::read_to_string(&target).unwrap(), "# Target\n");
            assert!(std::fs::symlink_metadata(&target)
                .unwrap()
                .file_type()
                .is_symlink());
            assert!(!alias.exists());
            assert!(real.exists());
        }
    }

    #[tokio::test]
    async fn fallback_without_hard_link_renames_if_target_is_still_free() {
        let dir = Temp::new();
        let source = dir.path().join("a.md");
        let target = dir.path().join("b.md");
        std::fs::write(&source, "content").unwrap();
        let unsupported = std::io::Error::from(std::io::ErrorKind::Unsupported);
        link_or_rename(&source, &target, Err(unsupported))
            .await
            .unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "content");
        assert!(!source.exists());
    }

    #[tokio::test]
    async fn fallback_without_hard_link_does_not_overwrite_an_appeared_target() {
        let dir = Temp::new();
        let source = dir.path().join("a.md");
        let target = dir.path().join("b.md");
        std::fs::write(&source, "source").unwrap();
        std::fs::write(&target, "target").unwrap();
        let unsupported = std::io::Error::from(std::io::ErrorKind::Unsupported);
        let error = link_or_rename(&source, &target, Err(unsupported))
            .await
            .unwrap_err();
        assert_eq!(status(error), 409);
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "target");
        assert_eq!(std::fs::read_to_string(&source).unwrap(), "source");
    }

    #[tokio::test]
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    async fn move_across_devices_copies_and_deletes_the_source() {
        let dir = Temp::new();
        let source = dir.path().join("a.md");
        let target = dir.path().join("b.md");
        std::fs::write(&source, b"content \xff binary").unwrap();
        let exdev = std::io::Error::from_raw_os_error(18);
        rename_or_copy(&source, &target, Err(exdev)).await.unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"content \xff binary");
        assert!(!source.exists());
        let leftovers: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "a temporary file remained");
    }

    #[tokio::test]
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    async fn move_across_devices_does_not_overwrite_an_existing_target() {
        let dir = Temp::new();
        let source = dir.path().join("a.md");
        let target = dir.path().join("b.md");
        std::fs::write(&source, "source").unwrap();
        std::fs::write(&target, "target").unwrap();
        let exdev = std::io::Error::from_raw_os_error(18);
        let error = rename_or_copy(&source, &target, Err(exdev))
            .await
            .unwrap_err();
        assert_eq!(status(error), 409);
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "target");
        assert_eq!(std::fs::read_to_string(&source).unwrap(), "source");
    }

    #[tokio::test]
    async fn move_to_new_folder_cleans_up_on_failure() {
        let dir = Temp::new();
        let missing_source = dir.path().join("does-not-exist.md");
        let target = dir.path().join("new/deep/x.md");
        let error = move_with_parents(&missing_source, &missing_source, &target)
            .await
            .unwrap_err();
        assert!(matches!(error, ApiError::Io(_)), "{error:?}");
        assert!(!dir.path().join("new").exists(), "new/ remains");

        // On success, the parents are preserved.
        let source = dir.path().join("a.md");
        std::fs::write(&source, "a").unwrap();
        move_with_parents(&source, &source, &target).await.unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "a");
    }

    #[tokio::test]
    async fn remove_created_does_not_touch_directories_with_content() {
        let dir = Temp::new();
        let file = dir.path().join("p/q/x.md");
        let created = create_parents(&file).await.unwrap();
        assert_eq!(created.len(), 2);
        std::fs::write(dir.path().join("p/q/other.txt"), "x").unwrap();
        remove_created(&created).await;
        assert!(dir.path().join("p/q/other.txt").exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn move_alias_to_folder_that_is_symlink_leaves_valid_link() {
        let dir = Temp::new();
        let real = dir.path().join("real.md");
        let alias = dir.path().join("alias.md");
        std::fs::write(&real, "# Target\n").unwrap();
        std::os::unix::fs::symlink("real.md", &alias).unwrap();
        std::fs::create_dir_all(dir.path().join("a/b/c")).unwrap();
        std::os::unix::fs::symlink("a/b/c", dir.path().join("lnk")).unwrap();

        let target = dir.path().join("lnk/moved.md");
        move_into(&real, &alias, &target).await.unwrap();

        assert!(!alias.exists());
        let link = std::fs::read_link(&target).unwrap();
        assert_eq!(link, PathBuf::from("../../../real.md"));
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "# Target\n");
    }

    #[test]
    fn config_json_byte_a_byte() {
        let raw: toml::Table =
            toml::from_str("theme = 'dark'\n[keymap.view]\nJ = 'j'\nK = 'k'\n").unwrap();
        let (config, warnings) = config::validate_config(&raw);
        let loaded = LoadedConfig {
            config,
            warnings,
            path: "/tmp/markvi-config.toml".to_string(),
            exists: true,
        };
        assert_eq!(
            serde_json::to_string(&loaded).unwrap(),
            r#"{"config":{"leader":" ","theme":"dark","font":null,"editor":{"number":true,"relativenumber":false,"scrolloff":0},"leaderBindings":[{"keys":["f"],"action":"find"},{"keys":["/"],"action":"grep"},{"keys":["r"],"action":"recent"},{"keys":["a"],"action":"alternate"},{"keys":["t"],"action":"toc"},{"keys":["b"],"action":"backlinks"},{"keys":["x"],"action":"close"}],"viewRemap":{"J":"j","K":"k"},"vimMappings":[],"render":{"footnotes":true,"alerts":true,"frontmatter":true,"remoteimages":false}},"warnings":[],"path":"/tmp/markvi-config.toml","exists":true}"#
        );
    }

    fn header(response: &Response, name: &str) -> String {
        response
            .headers()
            .get(name)
            .expect("missing header")
            .to_str()
            .unwrap()
            .to_string()
    }

    #[tokio::test]
    async fn embedded_assets_keep_contract() {
        let assets = StaticAssets::new();
        let index = assets.index_response();
        assert_eq!(index.status(), StatusCode::OK);
        assert_eq!(header(&index, "content-type"), "text/html;charset=utf-8");
        assert_eq!(header(&index, "cache-control"), "no-cache");
        let etag = header(&index, "etag");
        assert!(
            etag.len() == 18
                && etag.starts_with('"')
                && etag.ends_with('"')
                && etag[1..17].bytes().all(|b| b.is_ascii_hexdigit()),
            "unexpected index ETag: {etag}"
        );
        let body = to_bytes(index.into_body(), usize::MAX).await.unwrap();
        assert!(body.starts_with(b"<!doctype html>"));
        assert!(body.windows(6).any(|w| w == b"chunk-"));

        let manifest: Value = serde_json::from_str(embedded::MANIFEST).unwrap();
        assert_eq!(manifest["assets"].as_object().unwrap().len(), 5);
        for (url, entry) in manifest["assets"].as_object().unwrap() {
            let response = assets
                .asset_response(url)
                .unwrap_or_else(|| panic!("{url} not embedded"));
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(
                header(&response, "content-type"),
                entry["content_type"].as_str().unwrap()
            );
            assert_eq!(
                header(&response, "cache-control"),
                entry["cache_control"].as_str().unwrap()
            );
            assert_eq!(header(&response, "etag"), entry["etag"].as_str().unwrap());
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            assert!(!body.is_empty(), "{url} empty");
        }

        assert!(assets.asset_response("/does-not-exist.js").is_none());
        let fallback = assets.fallback();
        assert_eq!(fallback.status(), StatusCode::NOT_FOUND);
        assert_eq!(
            header(&fallback, "content-type"),
            "text/plain;charset=utf-8"
        );
        let body = to_bytes(fallback.into_body(), usize::MAX).await.unwrap();
        assert_eq!(body.as_ref(), b"Not found");
    }
}
