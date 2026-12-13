//! Literal search and backlinks over Markdown.
//! The query is escaped in TS (`escapeRegExp`), so this is literal search here:
//! the `regex` crate is not needed. Case folding replicates Bun's `/i` without `u`.

use crate::{
    core::pure::{self, is_case_sensitive, is_markdown_path, wiki_links, WikiIndex},
    fs::{self, MarkdownEntry},
};
use futures_util::{stream, StreamExt};
use pulldown_cmark::{Event, LinkType, Options, Parser, Tag, TagEnd};
use std::sync::Arc;

/// Per-file result: the TS contract uses `hits` here and `results` in the aggregate.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct FileHits {
    pub hits: Vec<crate::core::pure::SearchHit>,
    pub truncated: bool,
}

pub const SCAN_LIMIT: usize = 200;
pub const SCAN_PER_FILE: usize = 20;
pub const SCAN_MAX_BYTES: u64 = 2 * 1024 * 1024;
pub const SCAN_CONCURRENCY: usize = 16;

const MAX_TEXT: usize = 240;
const CONTEXT_BEFORE: usize = 40;

#[derive(Clone, Debug)]
pub struct ScanOptions {
    pub limit: usize,
    pub per_file: usize,
    pub max_file_bytes: u64,
    pub concurrency: usize,
}

impl Default for ScanOptions {
    fn default() -> Self {
        Self {
            limit: SCAN_LIMIT,
            per_file: SCAN_PER_FILE,
            max_file_bytes: SCAN_MAX_BYTES,
            concurrency: SCAN_CONCURRENCY,
        }
    }
}

/// Equivalent to single-character `String.prototype.toLowerCase()` with the
/// exceptions observed in Bun for `/i` without the `u` flag.
fn fold(c: char) -> char {
    match c {
        'ς' => 'σ',
        'K' => 'K',
        _ => {
            let mut lower = c.to_lowercase();
            let first = lower.next().unwrap_or(c);
            if lower.next().is_none() {
                first
            } else {
                c
            }
        }
    }
}

fn split_lines(text: &str) -> Vec<&str> {
    let mut lines = Vec::new();
    let bytes = text.as_bytes();
    let mut start = 0;
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'\n' {
            let end = if index > start && bytes[index - 1] == b'\r' {
                index - 1
            } else {
                index
            };
            lines.push(&text[start..end]);
            start = index + 1;
        }
        index += 1;
    }
    lines.push(&text[start..]);
    lines
}

/// Query folded once per search (or per direct call).
fn folded_query(query: &str, sensitive: bool) -> Vec<char> {
    if sensitive {
        query.chars().collect()
    } else {
        query.chars().map(fold).collect()
    }
}

fn contains_ascii_ci(text: &str, query: &str) -> bool {
    if query.is_empty() {
        return true;
    }
    let bytes = text.as_bytes();
    let needle = query.as_bytes();
    if needle.len() > bytes.len() {
        return false;
    }
    let first = needle[0];
    bytes.windows(needle.len()).any(|window| {
        window[0].eq_ignore_ascii_case(&first)
            && window
                .iter()
                .zip(needle)
                .all(|(actual, expected)| actual.eq_ignore_ascii_case(expected))
    })
}

/// UTF-16 ranges of the non-overlapping literal matches of `query` in `line`.
fn literal_ranges(
    line: &str,
    query: &str,
    folded: &[char],
    sensitive: bool,
) -> Vec<(usize, usize)> {
    if folded.is_empty() {
        return Vec::new();
    }
    // Per-line prefilter: avoids materializing chars and offsets if there is no match.
    if sensitive {
        if !line.contains(query) {
            return Vec::new();
        }
    } else if query.is_ascii() && !contains_ascii_ci(line, query) {
        return Vec::new();
    }
    // ASCII: byte offset == UTF-16 offset, no char_indices or Vec<char>.
    if line.is_ascii() && query.is_ascii() {
        if sensitive {
            return line
                .match_indices(query)
                .map(|(at, matched)| (at, at + matched.len()))
                .collect();
        }
        let bytes = line.as_bytes();
        let needle = query.as_bytes();
        let mut ranges = Vec::new();
        let mut at = 0;
        while at + needle.len() <= bytes.len() {
            if bytes[at..at + needle.len()]
                .iter()
                .zip(needle)
                .all(|(actual, expected)| actual.eq_ignore_ascii_case(expected))
            {
                ranges.push((at, at + needle.len()));
                at += needle.len();
            } else {
                at += 1;
            }
        }
        return ranges;
    }

    let chars: Vec<char> = line.chars().collect();
    // Fold once per line, not at every candidate position.
    let folded_line: Vec<char> = chars
        .iter()
        .copied()
        .map(|character| if sensitive { character } else { fold(character) })
        .collect();
    let mut offsets = Vec::with_capacity(chars.len() + 1);
    let mut cursor = 0;
    for c in &chars {
        offsets.push(cursor);
        cursor += c.len_utf16();
    }
    offsets.push(cursor);

    let mut ranges = Vec::new();
    let mut at = 0;
    while at + folded.len() <= chars.len() {
        let matches = &folded_line[at..at + folded.len()] == folded;
        if matches {
            ranges.push((offsets[at], offsets[at + folded.len()]));
            at += folded.len();
        } else {
            at += 1;
        }
    }
    ranges
}

/// Trims the line like JS `buildHit`: indices and lengths in UTF-16 units.
pub fn build_hit(
    path: &str,
    line: usize,
    raw: &str,
    ranges: &[(usize, usize)],
) -> crate::core::pure::SearchHit {
    let units: Vec<u16> = raw.encode_utf16().collect();
    let trimmed_start = raw.trim_start();
    let lead = units.len() - pure::utf16_len(trimmed_start);
    let trimmed_end = raw.trim_end();
    let mut start = lead;
    let mut end = pure::utf16_len(trimmed_end);
    let mut cut_end = false;

    if end - start > MAX_TEXT {
        start = start.max(ranges[0].0.saturating_sub(CONTEXT_BEFORE));
        if end - start > MAX_TEXT {
            end = start + MAX_TEXT;
            cut_end = true;
        }
    }
    let prefix = start > lead;
    let mut text = String::new();
    if prefix {
        text.push('…');
    }
    text.push_str(&String::from_utf16_lossy(&units[start..end]));
    if cut_end {
        text.push('…');
    }
    let shift = usize::from(prefix) as isize - start as isize;
    let matches = ranges
        .iter()
        .filter(|(from, to)| *to > start && *from < end)
        .map(|(from, to)| {
            (
                (*from).max(start) as isize + shift,
                (*to).min(end) as isize + shift,
            )
        })
        .filter(|(from, to)| *from >= 0 && *to >= 0)
        .map(|(from, to)| (from as usize, to as usize))
        .collect();

    crate::core::pure::SearchHit {
        path: path.to_string(),
        line: line as u32,
        text,
        matches,
    }
}

pub fn search_text(path: &str, text: &str, query: &str, per_file: usize) -> FileHits {
    let sensitive = is_case_sensitive(query);
    let folded = folded_query(query, sensitive);
    search_text_prepared(path, text, query, per_file, sensitive, &folded)
}

/// Same search, with `sensitive` and the folded query computed once.
fn search_text_prepared(
    path: &str,
    text: &str,
    query: &str,
    per_file: usize,
    sensitive: bool,
    folded: &[char],
) -> FileHits {
    let empty = || FileHits {
        hits: Vec::new(),
        truncated: false,
    };
    if folded.is_empty() {
        return empty();
    }
    // Prefilter: without a candidate there is no need to split the text into lines.
    if sensitive {
        if !text.contains(query) {
            return empty();
        }
    } else if query.is_ascii() && !contains_ascii_ci(text, query) {
        return empty();
    }

    let mut hits = Vec::new();
    let mut truncated = false;
    for (index, line) in split_lines(text).iter().enumerate() {
        let ranges = literal_ranges(line, query, folded, sensitive);
        if ranges.is_empty() {
            continue;
        }
        if hits.len() >= per_file {
            truncated = true;
            break;
        }
        hits.push(build_hit(path, index + 1, line, &ranges));
    }
    FileHits { hits, truncated }
}

fn empty_hits() -> FileHits {
    FileHits {
        hits: Vec::new(),
        truncated: false,
    }
}

/// Scans the visible Markdown files applying `search_file`.
pub async fn scan_markdown<F>(
    root: &std::path::Path,
    options: ScanOptions,
    files: Option<Vec<String>>,
    search_file: F,
) -> crate::core::pure::SearchResults
where
    F: Fn(&str, &str, usize) -> FileHits + Send + Sync + 'static,
{
    let all_files = match files {
        Some(files) => files,
        None => fs::unique_paths(&fs::list_markdown_entries(root).await),
    };
    let ScanOptions {
        limit,
        per_file,
        max_file_bytes,
        concurrency,
    } = options;
    let concurrency = concurrency.max(1);
    let root = root.to_path_buf();
    let search_file = Arc::new(search_file);

    let tasks = all_files.into_iter().map(|path| {
        let root = root.clone();
        let search_file = Arc::clone(&search_file);
        async move {
            let file = root.join(&path);
            // Metadata avoids opening/reading obviously too large files.
            match tokio::fs::metadata(&file).await {
                Ok(metadata) if metadata.len() <= max_file_bytes => {}
                _ => return empty_hits(),
            }
            tokio::task::spawn_blocking(move || {
                use std::io::Read;
                let opened = std::fs::File::open(&file);
                let mut handle = match opened {
                    Ok(handle) => handle,
                    Err(_) => return empty_hits(),
                };
                let mut bytes = Vec::new();
                if handle
                    .by_ref()
                    .take(max_file_bytes.saturating_add(1))
                    .read_to_end(&mut bytes)
                    .is_err()
                    || bytes.len() as u64 > max_file_bytes
                {
                    return empty_hits();
                }
                let text = String::from_utf8_lossy(&bytes);
                search_file(&path, text.as_ref(), per_file)
            })
            .await
            .unwrap_or_else(|_| empty_hits())
        }
    });

    // `buffered` preserves input order; when the limit is reached it stops
    // consuming the stream and cancels reads that are still pending.
    let mut pending = stream::iter(tasks).buffered(concurrency);
    let mut results = Vec::new();
    let mut full = false;
    let mut capped = false;
    while let Some(entry) = pending.next().await {
        capped |= entry.truncated;
        for hit in entry.hits {
            if results.len() >= limit {
                full = true;
                break;
            }
            results.push(hit);
        }
        if full {
            break;
        }
    }
    crate::core::pure::SearchResults {
        results,
        truncated: full || capped,
    }
}

pub async fn search_markdown(
    root: &std::path::Path,
    query: &str,
    options: ScanOptions,
) -> crate::core::pure::SearchResults {
    let needle = query.trim().to_string();
    if needle.is_empty() {
        return crate::core::pure::SearchResults {
            results: Vec::new(),
            truncated: false,
        };
    }
    let sensitive = is_case_sensitive(&needle);
    let folded = Arc::new(folded_query(&needle, sensitive));
    scan_markdown(root, options, None, move |path, text, per_file| {
        search_text_prepared(path, text, &needle, per_file, sensitive, folded.as_slice())
    })
    .await
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct FoundLink {
    line: usize,
    range: (usize, usize),
    kind: LinkKind,
    target: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS), ts(export))]
pub enum LinkKind {
    Wiki,
    Markdown,
}

fn may_have_links(line: &str) -> bool {
    line.contains("[[") || contains_ascii_ci(line, ".md")
}

/// Byte offset where the YAML front matter ends; `0` if there is none. Same rule as
/// `splitFrontMatter` in the frontend (`frontend/lines.ts`): the renderer drops it before
/// parsing, so its links do not exist for the reader.
fn front_matter_end(source: &str) -> usize {
    fn is_delimiter(line: &str, allow_dots: bool) -> bool {
        let line = line.strip_suffix('\r').unwrap_or(line);
        let rest = match line.strip_prefix("---") {
            Some(rest) => rest,
            None if allow_dots => match line.strip_prefix("...") {
                Some(rest) => rest,
                None => return false,
            },
            None => return false,
        };
        rest.bytes().all(|byte| byte == b' ' || byte == b'\t')
    }
    let mut lines = source.split_inclusive('\n');
    match lines.next() {
        Some(first) if first.ends_with('\n') && is_delimiter(&first[..first.len() - 1], false) => {}
        _ => return 0,
    }
    let mut offset = source.find('\n').map_or(0, |at| at + 1);
    for line in lines {
        offset += line.len();
        // The closing delimiter must also end with a newline (the TS regex requires it).
        if line.ends_with('\n') && is_delimiter(&line[..line.len() - 1], true) {
            return offset;
        }
    }
    0
}

/// Whether the character at `at` is preceded by an odd number of backslashes.
fn is_escaped(text: &str, at: usize) -> bool {
    text.as_bytes()[..at]
        .iter()
        .rev()
        .take_while(|&&byte| byte == b'\\')
        .count()
        % 2
        == 1
}

/// Byte offset -> (1-based line, UTF-16 column), lines split like `split_lines`.
struct LineIndex<'a> {
    source: &'a str,
    starts: Vec<usize>,
    /// Last (byte, UTF-16 column) computed in `column_cache_line`: the links come in
    /// document order, so the next column is measured from here (otherwise a line
    /// with many links would be quadratic).
    cache: std::cell::Cell<(usize, usize, usize)>,
}

impl<'a> LineIndex<'a> {
    fn new(source: &'a str) -> Self {
        let mut starts = vec![0];
        starts.extend(source.match_indices('\n').map(|(at, _)| at + 1));
        Self {
            source,
            starts,
            cache: std::cell::Cell::new((0, 0, 0)),
        }
    }

    fn line_of(&self, byte: usize) -> usize {
        self.starts.partition_point(|&start| start <= byte) - 1
    }

    /// UTF-16 column of `byte` within the line `line` (0-based).
    fn column(&self, line: usize, byte: usize) -> usize {
        let from = self.starts[line];
        let (cached_line, cached_byte, cached_col) = self.cache.get();
        let (base_byte, base_col) = if cached_line == line && cached_byte <= byte {
            (cached_byte, cached_col)
        } else {
            (from, 0)
        };
        let col = base_col + pure::utf16_len(&self.source[base_byte..byte]);
        self.cache.set((line, byte, col));
        col
    }

    /// Line and UTF-16 range of `start..end`; a range that spans several lines is
    /// cut at the end of the first one.
    fn locate(&self, start: usize, end: usize) -> (usize, (usize, usize)) {
        let line = self.line_of(start);
        let from = self.starts[line];
        let line_end = self
            .starts
            .get(line + 1)
            .map_or(self.source.len(), |next| next - 1);
        let line_end = if self.source[from..line_end].ends_with('\r') {
            line_end - 1
        } else {
            line_end
        };
        let end = end.min(line_end).max(start);
        let from_column = self.column(line, start);
        let to_column = from_column + pure::utf16_len(&self.source[start..end]);
        (line + 1, (from_column, to_column))
    }
}

/// Text that is literal in the source, joined between inline boundaries, where the
/// `[[wiki]]` links are searched.
#[derive(Default)]
struct TextRun {
    text: String,
    /// (offset in `text`, offset in the source) of each literal piece.
    chunks: Vec<(usize, usize)>,
}

impl TextRun {
    fn push_literal(&mut self, text: &str, source_start: usize) {
        self.chunks.push((self.text.len(), source_start));
        self.text.push_str(text);
    }

    /// Escapes and entities (`\[`, `&lbrack;`) are not literal: they must not
    /// join the neighbors into a `[[`.
    fn push_barrier(&mut self) {
        self.text.push('\0');
    }

    fn source_offset(&self, at: usize) -> usize {
        let chunk = self.chunks.partition_point(|&(start, _)| start <= at) - 1;
        let (start, source) = self.chunks[chunk];
        source + (at - start)
    }

    fn flush(&mut self, base: usize, lines: &LineIndex, out: &mut Vec<FoundLink>) {
        if self.text.contains("[[") {
            let (mut byte, mut utf16) = (0, 0);
            for (offset, full, reference) in wiki_links(&self.text) {
                for c in self.text[byte..].chars() {
                    if utf16 == offset {
                        break;
                    }
                    utf16 += c.len_utf16();
                    byte += c.len_utf8();
                }
                if full.contains('\0') {
                    continue;
                }
                let start = base + self.source_offset(byte);
                let end = base + self.source_offset(byte + full.len() - 1) + 1;
                let (line, range) = lines.locate(start, end);
                out.push(FoundLink {
                    line,
                    range,
                    kind: LinkKind::Wiki,
                    target: reference.target,
                });
            }
        }
        self.text.clear();
        self.chunks.clear();
    }
}

/// Links of a document as the reader sees them: those of the Markdown that the
/// frontend renders (CommonMark + GFM + `[[wiki]]`), not the ones that appear inside
/// code, HTML, comments or escaped. Parity with the renderer is covered by
/// `tests/links_cases.rs` (fixtures generated with `marked`).
pub fn extract_links(source: &str) -> Vec<FoundLink> {
    let base = front_matter_end(source);
    let body = &source[base..];
    let lines = LineIndex::new(source);
    let options = Options::ENABLE_TABLES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_FOOTNOTES;
    let mut links = Vec::new();
    let mut run = TextRun::default();
    let (mut in_code_block, mut in_image) = (false, false);
    for (event, range) in Parser::new_ext(body, options).into_offset_iter() {
        match event {
            Event::Start(Tag::CodeBlock(_)) => {
                run.flush(base, &lines, &mut links);
                in_code_block = true;
            }
            Event::End(TagEnd::CodeBlock) => in_code_block = false,
            Event::Text(_) if in_code_block || in_image => {}
            Event::Text(text) if body[range.clone()] == *text => {
                // pulldown leaves the backslash of an escape out of the range of the
                // text that follows it.
                if is_escaped(body, range.start) && text.as_bytes()[0].is_ascii_punctuation() {
                    // The escaped character is not literal (it must not form a `[[`).
                    run.push_barrier();
                    if text.len() > 1 {
                        run.push_literal(&text[1..], range.start + 1);
                    }
                } else {
                    run.push_literal(&text, range.start);
                }
            }
            Event::Text(_) => run.push_barrier(),
            other => {
                run.flush(base, &lines, &mut links);
                match other {
                    Event::Start(Tag::Image { .. }) => in_image = true,
                    Event::End(TagEnd::Image) => in_image = false,
                    Event::Start(Tag::Link {
                        link_type,
                        dest_url,
                        ..
                    }) if !matches!(link_type, LinkType::Autolink | LinkType::Email) => {
                        let (line, range) = lines.locate(base + range.start, base + range.end);
                        links.push(FoundLink {
                            line,
                            range,
                            kind: LinkKind::Markdown,
                            target: dest_url.into_string(),
                        });
                    }
                    _ => {}
                }
            }
        }
    }
    run.flush(base, &lines, &mut links);
    links
}

/// (kind, target) of each link, for the integration tests.
#[doc(hidden)]
pub fn extract_links_for_tests(source: &str) -> Vec<(LinkKind, String)> {
    extract_links(source)
        .into_iter()
        .map(|link| (link.kind, link.target))
        .collect()
}

pub fn posix_normalize(path: &str) -> String {
    let mut stack: Vec<&str> = Vec::new();
    for segment in path.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                if stack.last().is_some_and(|last| *last != "..") {
                    stack.pop();
                } else {
                    stack.push("..");
                }
            }
            other => stack.push(other),
        }
    }
    stack.join("/")
}

fn decode_percent(path: &str) -> String {
    pure::percent_decode(path).unwrap_or_else(|| path.to_string())
}

pub fn markdown_target(destination: &str, from: &str) -> Option<String> {
    if destination.is_empty() || destination.starts_with('#') || destination.starts_with("//") {
        return None;
    }
    if let Some(colon) = destination.find(':') {
        let prefix = &destination[..colon];
        if prefix
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic())
            && prefix
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c))
        {
            return None;
        }
    }
    let without_fragment = destination.split(['#', '?']).next().unwrap_or("");
    let decoded = decode_percent(without_fragment);
    if !is_markdown_path(&decoded) {
        return None;
    }
    let resolved = if let Some(rest) = decoded.strip_prefix('/') {
        posix_normalize(rest)
    } else {
        let dir = from.rsplit_once('/').map(|(dir, _)| dir).unwrap_or("");
        posix_normalize(&format!("{dir}/{decoded}"))
    };
    (!resolved.starts_with("..")).then_some(resolved)
}

/// File that a link written in `from` points to, or `None` if it does not exist.
/// The only place where link destinations are resolved: the backlinks and
/// `POST /api/resolve` (what the frontend paints) both use it, so what is rendered and what
/// is counted as a backlink cannot disagree.
pub fn resolve_link(index: &WikiIndex, kind: LinkKind, target: &str, from: &str) -> Option<String> {
    match kind {
        LinkKind::Wiki => index.resolve(target, from),
        LinkKind::Markdown => markdown_target(target, from),
    }
}

pub fn find_backlinks(
    source: &str,
    from: &str,
    to: &str,
    index: &WikiIndex,
    per_file: usize,
) -> FileHits {
    let mut empty = FileHits {
        hits: Vec::new(),
        truncated: false,
    };
    if from == to || !may_have_links(source) {
        return empty;
    }
    let mut by_line: std::collections::BTreeMap<usize, Vec<(usize, usize)>> =
        std::collections::BTreeMap::new();
    for link in extract_links(source) {
        if resolve_link(index, link.kind, &link.target, from).as_deref() != Some(to) {
            continue;
        }
        by_line.entry(link.line).or_default().push(link.range);
    }
    let lines = split_lines(source);
    let mut hits = Vec::new();
    for (line, ranges) in by_line {
        if hits.len() >= per_file {
            empty.truncated = true;
            break;
        }
        let Some(raw) = lines.get(line - 1) else {
            continue;
        };
        hits.push(build_hit(from, line, raw, &ranges));
    }
    empty.hits = hits;
    empty
}

pub async fn search_backlinks(
    root: &std::path::Path,
    target: &str,
    options: ScanOptions,
) -> crate::core::pure::SearchResults {
    let entries: Vec<MarkdownEntry> = fs::list_markdown_entries(root).await;
    let index = Arc::new(WikiIndex::new(
        &entries
            .iter()
            .map(|entry| entry.path.clone())
            .collect::<Vec<_>>(),
    ));
    let files = fs::unique_paths(&entries);
    let target = target.to_string();
    scan_markdown(root, options, Some(files), move |path, text, per_file| {
        find_backlinks(text, path, &target, index.as_ref(), per_file)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::{decode_percent, extract_links, front_matter_end, LinkKind};
    use std::time::{Duration, Instant};

    #[test]
    fn decode_percent_does_not_panic_on_multibyte_and_leaves_invalid_literal() {
        // %aé cuts a UTF-8 character: it used to panic in the &str slice.
        assert_eq!(decode_percent("%aé.md"), "%aé.md");
        assert_eq!(decode_percent("%41"), "A");
        assert_eq!(decode_percent("%+4"), "%+4");
        assert_eq!(decode_percent("%"), "%");
    }

    #[test]
    fn found_link_does_not_clone_whole_line() {
        assert!(
            std::mem::size_of::<super::FoundLink>() <= 64,
            "FoundLink still stores a copy of the line per link"
        );
    }

    fn summary(source: &str) -> Vec<(usize, (usize, usize), LinkKind, String)> {
        extract_links(source)
            .into_iter()
            .map(|link| (link.line, link.range, link.kind, link.target))
            .collect()
    }

    #[test]
    fn lines_and_ranges_are_utf16_columns_of_the_source() {
        let source = "intro\r\n😀 [[Nota]] y [a](b.md)\r\n\n> [[Otra|x]]";
        assert_eq!(
            summary(source),
            vec![
                (2, (3, 11), LinkKind::Wiki, "Nota".to_string()),
                (2, (14, 23), LinkKind::Markdown, "b.md".to_string()),
                (4, (2, 12), LinkKind::Wiki, "Otra".to_string()),
            ]
        );
    }

    #[test]
    fn front_matter_shifts_lines_but_hides_its_links() {
        let source = "---\ntitle: [[Oculto]]\n---\n[[Visible]]";
        assert_eq!(
            summary(source),
            vec![(4, (0, 11), LinkKind::Wiki, "Visible".to_string())]
        );
        // Same rule as splitFrontMatter: without a closing delimiter with a newline, it is not one.
        assert_eq!(front_matter_end("---\na: 1\n---"), 0);
        assert_eq!(front_matter_end("---\na: 1\n...\nx"), 13);
        assert_eq!(front_matter_end("--- \r\na\r\n---\t\r\nx"), 15);
        assert_eq!(front_matter_end("x\n---\n---\n"), 0);
    }

    #[test]
    fn multiline_link_is_cut_at_the_end_of_its_first_line() {
        assert_eq!(
            summary("[uno\ndos](b.md)"),
            vec![(1, (0, 4), LinkKind::Markdown, "b.md".to_string())]
        );
    }

    fn assert_fast(source: &str) {
        let start = Instant::now();
        let _ = extract_links(source);
        assert!(start.elapsed() < Duration::from_millis(1500), "{:?}", start.elapsed());
    }

    #[test]
    fn adversarial_inputs_are_linear() {
        // Many `[` without a destination or closing bracket.
        assert_fast(&format!("{}]", "[".repeat(100_000)));
        assert_fast(&"[[".repeat(100_000));
        assert_fast(&"[[a".repeat(60_000));
        // Backtick runs of every length (inline code).
        let mut ticks = String::from("[[");
        for run in (1..=1500).rev() {
            ticks.push_str(&"`".repeat(run));
            ticks.push(' ');
        }
        assert_fast(&ticks);
        // Many links in a single line and many escapes.
        assert_fast(&"[a](b.md) ".repeat(50_000));
        assert_fast(&"\\[[x]]".repeat(50_000));
    }
}
