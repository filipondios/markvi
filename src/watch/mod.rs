//! Watcher and SSE channel.
//! `notify` emits directory events; on top of it the set of
//! known files, the 80 ms debounce and the symlink aliases are maintained.

use crate::fs::{self, MarkdownEntry};
use futures_core::Stream;
use notify::{Event as NotifyEvent, RecursiveMode, Watcher};
use serde::Serialize;
use std::sync::Mutex as StdMutex;
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    convert::Infallible,
    future::Future,
    path::{Path, PathBuf},
    pin::Pin,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc,
    },
    task::{Context, Poll},
    time::Duration,
};
use tokio::{
    sync::{broadcast, mpsc, oneshot, Mutex},
    time::{interval_at, Interval},
};
use tokio_stream::wrappers::BroadcastStream;

pub const DEBOUNCE_MS: u64 = 80;
/// Window in which several reconciliation requests are merged into one.
const RECONCILE_COALESCE_MS: u64 = 25;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS), ts(export))]
pub enum DiskEventKind {
    Change,
    Delete,
    /// The watcher lost events (inotify overflow): clients must
    /// re-query. It is emitted to the client as an SSE `resync` event, never as data.
    Resync,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS), ts(export))]
pub struct DiskEvent {
    #[serde(rename = "type")]
    pub kind: DiskEventKind,
    pub path: String,
}

enum Input {
    Notify(notify::Result<NotifyEvent>),
    Init,
    FileTimer(String),
    DirTimer(String),
    Reconcile,
}

pub struct FileWatcher {
    hub: Arc<SseHub>,
    watcher: Arc<Mutex<Option<notify::RecommendedWatcher>>>,
    closed: Arc<AtomicBool>,
    stop: Option<oneshot::Sender<()>>,
    pending_timers: Arc<AtomicUsize>,
    reconciles: Arc<AtomicUsize>,
    input: mpsc::UnboundedSender<Input>,
}

impl FileWatcher {
    pub fn new(root: &Path) -> Self {
        let (hub_tx, _) = broadcast::channel(1024);
        let (event_tx, mut event_rx) = mpsc::unbounded_channel::<Input>();
        let (stop_tx, mut stop_rx) = oneshot::channel::<()>();
        let closed = Arc::new(AtomicBool::new(false));

        let watcher_tx = event_tx.clone();
        let watcher = match notify::recommended_watcher(move |result| {
            let _ = watcher_tx.send(Input::Notify(result));
        }) {
            Ok(watcher) => Arc::new(Mutex::new(Some(watcher))),
            Err(error) => {
                // No live-reload, but the server still starts.
                eprintln!("Could not watch the directory: {error}");
                Arc::new(Mutex::new(None))
            }
        };

        let _ = event_tx.send(Input::Init);
        let input_tx = event_tx.clone();

        let root = root.to_path_buf();
        let tx = hub_tx.clone();
        let flags = closed.clone();
        let loop_watcher = watcher.clone();
        let pending_timers = Arc::new(AtomicUsize::new(0));
        let loop_pending = pending_timers.clone();
        let reconciles = Arc::new(AtomicUsize::new(0));
        let loop_reconciles = reconciles.clone();
        tokio::spawn(async move {
            let mut known: BTreeSet<String> = BTreeSet::new();
            let mut aliases: HashMap<String, Vec<String>> = HashMap::new();
            let mut timers: HashMap<String, tokio::task::JoinHandle<()>> = HashMap::new();
            let mut watches = WatchState::default();
            let mut reconcile_timer: Option<tokio::task::JoinHandle<()>> = None;

            let emit = |event: DiskEvent, tx: &broadcast::Sender<DiskEvent>| {
                if flags.load(Ordering::Relaxed) {
                    return;
                }
                let _ = tx.send(event);
            };

            loop {
                let input = tokio::select! {
                    _ = &mut stop_rx => break,
                    input = event_rx.recv() => match input { Some(input) => input, None => break },
                };
                match input {
                    Input::Init => {
                        // First the watches are registered and then the
                        // snapshot is taken: a change during startup is not lost.
                        let first = fs::walk_tree(&root).await;
                        register_watches(&loop_watcher, &first.dirs, &mut watches).await;
                        let walk = fs::walk_tree(&root).await;
                        for entry in &walk.entries {
                            known.insert(entry.path.clone());
                        }
                        index_aliases(&mut aliases, &walk.entries);
                    }
                    Input::Notify(result) => {
                        let event = match result {
                            Ok(event) => event,
                            Err(error) => {
                                eprintln!("File watcher: {error}");
                                continue;
                            }
                        };
                        if event.need_rescan() {
                            // IN_Q_OVERFLOW: events were lost and there are no paths.
                            // Reconciliation detects additions/deletions; resync covers
                            // modifications of already-known files.
                            request_reconcile(&mut reconcile_timer, &event_tx);
                            emit(
                                DiskEvent {
                                    kind: DiskEventKind::Resync,
                                    path: String::new(),
                                },
                                &tx,
                            );
                            continue;
                        }
                        if matches!(event.kind, notify::EventKind::Access(_)) {
                            continue;
                        }
                        for path in event.paths {
                            let path = match path.strip_prefix(&root) {
                                Ok(path) => path.to_string_lossy().replace('\\', "/"),
                                Err(_) => continue,
                            };
                            if path.split('/').any(fs::is_ignored) {
                                continue;
                            }
                            if crate::core::pure::is_markdown_path(&path) {
                                schedule(&mut timers, &loop_pending, &event_tx, path, false);
                            } else {
                                schedule(&mut timers, &loop_pending, &event_tx, path, true);
                            }
                        }
                    }
                    Input::FileTimer(path) => {
                        if timers.remove(&path).is_some() {
                            loop_pending.fetch_sub(1, Ordering::Relaxed);
                        }
                        let abs = root.join(&path);
                        if tokio::fs::symlink_metadata(&abs)
                            .await
                            .is_ok_and(|info| info.file_type().is_symlink())
                        {
                            request_reconcile(&mut reconcile_timer, &event_tx);
                        }
                        let info = tokio::fs::metadata(&abs).await.ok();
                        let kind = match info {
                            Some(info) if info.is_dir() => {
                                request_reconcile(&mut reconcile_timer, &event_tx);
                                continue;
                            }
                            Some(info) if info.is_file() => DiskEventKind::Change,
                            _ => DiskEventKind::Delete,
                        };
                        known.remove(&path);
                        if kind == DiskEventKind::Change {
                            known.insert(path.clone());
                        }
                        emit(
                            DiskEvent {
                                kind,
                                path: path.clone(),
                            },
                            &tx,
                        );
                        if let Some(alias_list) = aliases.get(&path) {
                            for alias in alias_list.clone() {
                                if known.contains(&alias) {
                                    emit(DiskEvent { kind, path: alias }, &tx);
                                }
                            }
                        }
                    }
                    Input::DirTimer(path) => {
                        if timers.remove(&path).is_some() {
                            loop_pending.fetch_sub(1, Ordering::Relaxed);
                        }
                        let abs = root.join(&path);
                        // A standalone `stat` is cheap and avoids a jump to the pool for each task.
                        let info = std::fs::metadata(&abs).ok();
                        if info.as_ref().is_some_and(|info| info.is_file()) {
                            continue;
                        }
                        let prefix = format!("{path}/");
                        // O(log N): the first element >= prefix decides whether there are children.
                        let had_children = known
                            .range(prefix.clone()..)
                            .next()
                            .is_some_and(|item| item.starts_with(&prefix));
                        if info.is_none() && !had_children {
                            continue;
                        }
                        request_reconcile(&mut reconcile_timer, &event_tx);
                    }
                    Input::Reconcile => {
                        reconcile_timer = None;
                        reconcile(
                            &root,
                            &mut known,
                            &mut aliases,
                            &tx,
                            &emit,
                            &loop_watcher,
                            &mut watches,
                            &loop_reconciles,
                        )
                        .await;
                    }
                }
            }
            if let Some(timer) = reconcile_timer {
                timer.abort();
            }
            for (_, timer) in timers {
                timer.abort();
            }
            loop_pending.store(0, Ordering::Relaxed);
        });

        Self {
            hub: Arc::new(SseHub::from_sender(hub_tx)),
            watcher,
            closed,
            stop: Some(stop_tx),
            pending_timers,
            reconciles,
            input: input_tx,
        }
    }

    /// Simulates an inotify overflow warning (for tests only).
    #[doc(hidden)]
    pub fn inject_rescan(&self) {
        let event = NotifyEvent::new(notify::EventKind::Other).set_flag(notify::event::Flag::Rescan);
        let _ = self.input.send(Input::Notify(Ok(event)));
    }

    /// Full reconciliations performed (tree walk + file diff).
    pub fn reconcile_count(&self) -> usize {
        self.reconciles.load(Ordering::Relaxed)
    }

    pub fn subscribe(&self) -> broadcast::Receiver<DiskEvent> {
        self.hub.subscribe_events()
    }

    pub fn hub(&self) -> Arc<SseHub> {
        self.hub.clone()
    }

    pub fn pending_timers(&self) -> usize {
        self.pending_timers.load(Ordering::Relaxed)
    }

    pub fn close(&mut self) {
        if self.closed.swap(true, Ordering::Relaxed) {
            return;
        }
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        self.hub.cancel_all();
        if let Ok(mut watcher) = self.watcher.try_lock() {
            drop(watcher.take());
        }
    }
}

impl Drop for FileWatcher {
    fn drop(&mut self) {
        self.close();
    }
}

fn index_aliases(aliases: &mut HashMap<String, Vec<String>>, entries: &[MarkdownEntry]) {
    aliases.clear();
    for entry in entries {
        if let Some(real) = &entry.real {
            aliases
                .entry(real.clone())
                .or_default()
                .push(entry.path.clone());
        }
    }
}

fn schedule(
    timers: &mut HashMap<String, tokio::task::JoinHandle<()>>,
    pending: &AtomicUsize,
    tx: &mpsc::UnboundedSender<Input>,
    path: String,
    directory: bool,
) {
    if let Some(previous) = timers.remove(&path) {
        previous.abort();
        pending.fetch_sub(1, Ordering::Relaxed);
    }
    let tx = tx.clone();
    let key = path.clone();
    let handle = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(DEBOUNCE_MS)).await;
        let _ = tx.send(if directory {
            Input::DirTimer(path)
        } else {
            Input::FileTimer(path)
        });
    });
    pending.fetch_add(1, Ordering::Relaxed);
    timers.insert(key, handle);
}

/// Requests a full reconciliation; requests within the window are grouped.
fn request_reconcile(
    slot: &mut Option<tokio::task::JoinHandle<()>>,
    tx: &mpsc::UnboundedSender<Input>,
) {
    if slot.is_some() {
        return;
    }
    let tx = tx.clone();
    *slot = Some(tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(RECONCILE_COALESCE_MS)).await;
        let _ = tx.send(Input::Reconcile);
    }));
}

/// Watched directories and those that failed due to the OS limit.
#[derive(Default)]
struct WatchState {
    watched: HashSet<PathBuf>,
    failed: HashSet<PathBuf>,
    /// Last reported count; avoids repeating the same line.
    reported: usize,
}

fn is_not_found(error: &notify::Error) -> bool {
    matches!(error.kind, notify::ErrorKind::PathNotFound)
        || matches!(&error.kind, notify::ErrorKind::Io(io) if io.kind() == std::io::ErrorKind::NotFound)
}

/// Re-registers all directories (idempotent on inotify: a deleted and
/// recreated directory loses its watch in the kernel) and discards those that
/// no longer exist. Returns, at most, one warning per change in the failure count.
fn apply_watches(
    state: &mut WatchState,
    dirs: &[PathBuf],
    mut watch: impl FnMut(&Path) -> notify::Result<()>,
    mut unwatch: impl FnMut(&Path),
) -> Option<String> {
    let mut seen: HashSet<PathBuf> = HashSet::with_capacity(dirs.len());
    let mut failed: HashSet<PathBuf> = HashSet::new();
    for dir in dirs {
        if !seen.insert(dir.clone()) {
            continue;
        }
        if let Err(error) = watch(dir) {
            if !is_not_found(&error) {
                failed.insert(dir.clone());
            }
        }
    }
    for dir in state.watched.difference(&seen) {
        unwatch(dir);
    }
    state.watched = seen;
    state.failed = failed;
    let count = state.failed.len();
    if count == state.reported {
        return None;
    }
    state.reported = count;
    (count > 0).then(|| {
        format!(
            "{count} directories could not be watched (OS limit). Raise fs.inotify.max_user_watches."
        )
    })
}

async fn register_watches(
    watcher: &Arc<Mutex<Option<notify::RecommendedWatcher>>>,
    dirs: &[PathBuf],
    state: &mut WatchState,
) {
    let mut guard = watcher.lock().await;
    let Some(watcher) = guard.as_mut() else {
        return;
    };
    let warning = {
        let cell = std::cell::RefCell::new(&mut *watcher);
        apply_watches(
            state,
            dirs,
            |dir| cell.borrow_mut().watch(dir, RecursiveMode::NonRecursive),
            |dir| {
                let _ = cell.borrow_mut().unwatch(dir);
            },
        )
    };
    if let Some(warning) = warning {
        eprintln!("{warning}");
    }
}

#[allow(clippy::too_many_arguments)]
async fn reconcile<F>(
    root: &Path,
    known: &mut BTreeSet<String>,
    aliases: &mut HashMap<String, Vec<String>>,
    tx: &broadcast::Sender<DiskEvent>,
    emit: &F,
    watcher: &Arc<Mutex<Option<notify::RecommendedWatcher>>>,
    watches: &mut WatchState,
    counter: &AtomicUsize,
) where
    F: Fn(DiskEvent, &broadcast::Sender<DiskEvent>),
{
    counter.fetch_add(1, Ordering::Relaxed);
    let walk = fs::walk_tree(root).await;
    if walk.failed {
        // Without reliable information: it is not interpreted as everything being deleted.
        return;
    }
    register_watches(watcher, &walk.dirs, watches).await;
    index_aliases(aliases, &walk.entries);
    let current: BTreeSet<String> = walk.entries.iter().map(|entry| entry.path.clone()).collect();
    let diff = diff_known(known, current, &walk.incomplete);
    for path in diff.missing {
        emit(
            DiskEvent {
                kind: DiskEventKind::Delete,
                path,
            },
            tx,
        );
    }
    for path in diff.added {
        emit(
            DiskEvent {
                kind: DiskEventKind::Change,
                path,
            },
            tx,
        );
    }
    *known = diff.next;
}

struct Diff {
    missing: Vec<String>,
    added: Vec<String>,
    next: BTreeSet<String>,
}

/// Difference between the known and the current walk. Anything under an
/// `incomplete` prefix (unreadable directory) is neither considered deleted nor lost from `known`.
fn diff_known(known: &BTreeSet<String>, current: BTreeSet<String>, incomplete: &[String]) -> Diff {
    let unknown = |path: &str| incomplete.iter().any(|prefix| path.starts_with(prefix.as_str()));
    // `BTreeSet` iterates in order: no need to sort.
    let missing: Vec<String> = known
        .iter()
        .filter(|path| !current.contains(*path) && !unknown(path))
        .cloned()
        .collect();
    let added: Vec<String> = current.difference(known).cloned().collect();
    let mut next = current;
    next.extend(known.iter().filter(|path| unknown(path)).cloned());
    Diff {
        missing,
        added,
        next,
    }
}

/// Event broadcaster and cancellation registry for SSE streams.
pub struct SseHub {
    events: broadcast::Sender<DiskEvent>,
    cancels: StdMutex<std::collections::HashMap<u64, oneshot::Sender<()>>>,
    /// After `cancel_all`, new subscriptions are born already canceled.
    closed: std::sync::atomic::AtomicBool,
    next_id: std::sync::atomic::AtomicU64,
}

/// Removes its cancellation registry entry when the SSE stream is dropped.
pub struct CancelGuard {
    hub: Arc<SseHub>,
    id: u64,
}

impl Drop for CancelGuard {
    fn drop(&mut self) {
        if let Ok(mut cancels) = self.hub.cancels.lock() {
            cancels.remove(&self.id);
        }
    }
}

impl SseHub {
    fn from_sender(events: broadcast::Sender<DiskEvent>) -> Self {
        Self {
            events,
            cancels: StdMutex::new(std::collections::HashMap::new()),
            closed: std::sync::atomic::AtomicBool::new(false),
            next_id: std::sync::atomic::AtomicU64::new(0),
        }
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<DiskEvent> {
        self.events.subscribe()
    }

    pub fn subscribe(
        self: &Arc<Self>,
    ) -> (
        broadcast::Receiver<DiskEvent>,
        oneshot::Receiver<()>,
        CancelGuard,
    ) {
        let receiver = self.events.subscribe();
        let (tx, rx) = oneshot::channel();
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        if let Ok(mut cancels) = self.cancels.lock() {
            if self.closed.load(Ordering::Acquire) {
                // It arrived after the close: without this the stream would never end and
                // the graceful shutdown would wait for the client indefinitely.
                let _ = tx.send(());
            } else {
                cancels.insert(id, tx);
            }
        }
        (
            receiver,
            rx,
            CancelGuard {
                hub: self.clone(),
                id,
            },
        )
    }

    pub fn cancel_all(&self) {
        if let Ok(mut cancels) = self.cancels.lock() {
            self.closed.store(true, Ordering::Release);
            for (_, cancel) in cancels.drain() {
                let _ = cancel.send(());
            }
        }
    }

    pub fn pending_cancels(&self) -> usize {
        self.cancels
            .lock()
            .map(|cancels| cancels.len())
            .unwrap_or(0)
    }

    pub fn stream(
        &self,
        receiver: broadcast::Receiver<DiskEvent>,
        cancel: oneshot::Receiver<()>,
        heartbeat: Duration,
        guard: CancelGuard,
    ) -> EventStream {
        EventStream {
            events: BroadcastStream::new(receiver),
            heartbeat: interval_at(tokio::time::Instant::now() + heartbeat, heartbeat),
            cancel,
            _guard: guard,
        }
    }
}

/// Manual stream: combines events, `: ping` heartbeat and cancellation without extra dependencies.
pub struct EventStream {
    events: BroadcastStream<DiskEvent>,
    heartbeat: Interval,
    cancel: oneshot::Receiver<()>,
    _guard: CancelGuard,
}

impl Stream for EventStream {
    type Item = Result<axum::response::sse::Event, Infallible>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        use axum::response::sse::Event;

        if Pin::new(&mut self.cancel).poll(cx).is_ready() {
            return Poll::Ready(None);
        }
        match Pin::new(&mut self.events).poll_next(cx) {
            Poll::Ready(Some(Ok(event))) if event.kind == DiskEventKind::Resync => {
                return Poll::Ready(Some(Ok(Event::default().event("resync").data("{}"))));
            }
            Poll::Ready(Some(Ok(event))) => {
                let json = serde_json::to_string(&event).expect("serializable event");
                return Poll::Ready(Some(Ok(Event::default().data(json))));
            }
            Poll::Ready(Some(Err(
                tokio_stream::wrappers::errors::BroadcastStreamRecvError::Lagged(_),
            ))) => {
                // The client lost events: notify it to re-query the state,
                // but keep the connection open.
                return Poll::Ready(Some(Ok(Event::default().event("resync").data("{}"))));
            }
            Poll::Ready(None) => return Poll::Ready(None),
            Poll::Pending => {}
        }
        match self.heartbeat.poll_tick(cx) {
            Poll::Ready(_) => Poll::Ready(Some(Ok(Event::default().comment("ping")))),
            Poll::Pending => Poll::Pending,
        }
    }
}

/// Shutdown signals shared by the real server and the test probe.
/// Registers the SIGINT/SIGTERM handlers **now** and returns the future that waits
/// for either of them. Calling it before announcing that the server is ready avoids
/// an early signal killing the process with the default action, without a graceful shutdown.
pub fn install_shutdown_signals() -> impl std::future::Future<Output = ()> + Send + 'static {
    #[cfg(unix)]
    let (interrupt, terminate) = {
        use tokio::signal::unix::{signal, SignalKind};
        (
            signal(SignalKind::interrupt()).ok(),
            signal(SignalKind::terminate()).ok(),
        )
    };
    async move {
        #[cfg(unix)]
        {
            async fn wait(signal: Option<tokio::signal::unix::Signal>) {
                match signal {
                    Some(mut signal) => {
                        signal.recv().await;
                    }
                    None => std::future::pending::<()>().await,
                }
            }
            tokio::select! {
                _ = wait(interrupt) => {},
                _ = wait(terminate) => {},
            }
        }
        #[cfg(not(unix))]
        {
            let _ = tokio::signal::ctrl_c().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::to_bytes,
        response::{sse::Sse, IntoResponse},
    };
    use futures_util::StreamExt;

    fn limit_error() -> notify::Error {
        notify::Error::new(notify::ErrorKind::MaxFilesWatch)
    }

    #[test]
    fn limit_warns_once_across_several_passes() {
        let dirs: Vec<PathBuf> = (0..100).map(|i| PathBuf::from(format!("/v/d{i}"))).collect();
        let mut state = WatchState::default();
        let mut lines = 0;
        for _ in 0..5 {
            if apply_watches(&mut state, &dirs, |_| Err(limit_error()), |_| {}).is_some() {
                lines += 1;
            }
        }
        assert_eq!(lines, 1);
        // If the count changes, it warns again.
        let fewer = &dirs[..50];
        assert!(apply_watches(&mut state, fewer, |_| Err(limit_error()), |_| {}).is_some());
    }

    fn set(items: &[&str]) -> BTreeSet<String> {
        items.iter().map(|item| item.to_string()).collect()
    }

    #[test]
    fn diff_normal_emits_additions_and_deletions() {
        let known = set(&["a.md", "d/b.md"]);
        let diff = diff_known(&known, set(&["a.md", "c.md"]), &[]);
        assert_eq!(diff.missing, vec!["d/b.md"]);
        assert_eq!(diff.added, vec!["c.md"]);
        assert_eq!(diff.next, set(&["a.md", "c.md"]));
    }

    #[test]
    fn diff_with_unreadable_directory_does_not_delete_its_content() {
        let known = set(&["a.md", "d/b.md", "d/s/c.md", "other.md"]);
        // `d/` could not be read; `other.md` did disappear.
        let diff = diff_known(&known, set(&["a.md"]), &["d/".to_string()]);
        assert_eq!(diff.missing, vec!["other.md"]);
        assert!(diff.added.is_empty());
        assert_eq!(diff.next, set(&["a.md", "d/b.md", "d/s/c.md"]));
        // Unreadable root: nothing is deleted.
        let diff = diff_known(&known, BTreeSet::new(), &[String::new()]);
        assert!(diff.missing.is_empty());
        assert_eq!(diff.next, known);
    }

    #[test]
    fn path_not_found_does_not_count_as_failure() {
        let dirs = vec![PathBuf::from("/v/a")];
        let mut state = WatchState::default();
        let warning = apply_watches(
            &mut state,
            &dirs,
            |_| Err(notify::Error::path_not_found()),
            |_| {},
        );
        assert!(warning.is_none());
        assert!(state.failed.is_empty());
    }

    #[tokio::test]
    async fn rescan_emits_resync_and_reconciles() {
        let temp = std::env::temp_dir().join(format!("markvi-rescan-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&temp);
        std::fs::create_dir_all(&temp).unwrap();
        std::fs::write(temp.join("a.md"), "a").unwrap();
        let mut watcher = FileWatcher::new(&temp);
        let mut events = watcher.subscribe();
        tokio::time::sleep(Duration::from_millis(300)).await;
        let before = watcher.reconcile_count();
        watcher.inject_rescan();
        let event = tokio::time::timeout(Duration::from_secs(2), events.recv())
            .await
            .expect("no event")
            .unwrap();
        assert_eq!(event.kind, DiskEventKind::Resync);
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(watcher.reconcile_count() > before);
        watcher.close();
        let _ = std::fs::remove_dir_all(&temp);
    }

    #[tokio::test]
    async fn timers_reset_after_quiet_period() {
        let temp = std::env::temp_dir().join(format!("markvi-timers-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&temp);
        std::fs::create_dir_all(&temp).unwrap();
        let mut watcher = FileWatcher::new(&temp);
        let _events = watcher.subscribe();
        tokio::time::sleep(Duration::from_millis(50)).await;
        std::fs::write(temp.join("a.md"), "a").unwrap();
        std::fs::create_dir(temp.join("sub")).unwrap();
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert_eq!(watcher.pending_timers(), 0);
        watcher.close();
        let _ = std::fs::remove_dir_all(&temp);
    }

    async fn render(event: axum::response::sse::Event) -> String {
        let stream = futures_util::stream::once(async move { Ok::<_, Infallible>(event) });
        let response = Sse::new(stream).into_response();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        String::from_utf8(bytes.to_vec()).unwrap()
    }

    #[tokio::test]
    async fn lagged_emits_resync_and_stream_stays_open() {
        let (tx, _) = broadcast::channel::<DiskEvent>(2);
        let hub = std::sync::Arc::new(SseHub::from_sender(tx.clone()));
        let (receiver, cancel, guard) = hub.subscribe();
        let mut stream = Box::pin(hub.stream(receiver, cancel, Duration::from_secs(3600), guard));

        for index in 0..6 {
            let _ = tx.send(DiskEvent {
                kind: DiskEventKind::Change,
                path: format!("{index}.md"),
            });
        }

        let first = stream
            .next()
            .await
            .expect("stream closed")
            .expect("event");
        let rendered = render(first).await;
        assert!(
            rendered.contains("event: resync\ndata: {}\n\n"),
            "{rendered:?}"
        );

        // The stream stays open and delivers the events left in the buffer.
        let mut saw_normal = false;
        for _ in 0..8 {
            let event = stream
                .next()
                .await
                .expect("stream closed after resync")
                .expect("event");
            let rendered = render(event).await;
            if !rendered.contains("event: resync") {
                assert!(rendered.contains("data:"), "{rendered:?}");
                saw_normal = true;
                break;
            }
        }
        assert!(saw_normal, "the stream only emitted resync");
    }
}
