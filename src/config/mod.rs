//! `config.toml` validation. It never throws:
//! invalid input is ignored and turned into an observable warning at `/api/config`.

use crate::core::pure::{self, Config, LeaderBinding, Theme, VimContext, VimMapping};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS), ts(export))]
pub struct LoadedConfig {
    pub config: Config,
    pub warnings: Vec<String>,
    pub path: String,
    pub exists: bool,
}

/// Read limit for the configuration file.
pub const MAX_CONFIG_BYTES: u64 = 1024 * 1024;

/// Configuration path. Empty if no home directory can be located:
/// in that case no configuration is loaded (see `load_config`).
pub fn resolve_config_path(flag: Option<&Path>, env: &[(String, String)]) -> PathBuf {
    #[allow(deprecated)]
    resolve_config_path_with_home(flag, env, std::env::home_dir())
}

/// Like `resolve_config_path`, with the system home directory injected.
pub fn resolve_config_path_with_home(
    flag: Option<&Path>,
    env: &[(String, String)],
    system_home: Option<PathBuf>,
) -> PathBuf {
    let get = |key: &str| env.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone());
    if let Some(flag) = flag.filter(|value| !value.as_os_str().is_empty()) {
        return absolute_or_join(flag);
    }
    if let Some(path) = get("MARKVI_CONFIG").filter(|value| !value.is_empty()) {
        return absolute_or_join(Path::new(&path));
    }
    let base = match get("XDG_CONFIG_HOME") {
        Some(home) if Path::new(&home).is_absolute() => PathBuf::from(home),
        _ => {
            let Some(home) = get("HOME")
                .filter(|value| !value.is_empty())
                .map(PathBuf::from)
                .or(system_home)
            else {
                return PathBuf::new();
            };
            home.join(".config")
        }
    };
    base.join("markvi").join("config.toml")
}

fn absolute_or_join(path: &Path) -> PathBuf {
    let given = path;
    if given.is_absolute() {
        given.to_path_buf()
    } else {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(given)
    }
}

/// JavaScript's `\s` includes U+FEFF, which `char::is_whitespace` does not cover.
fn is_js_space(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

fn parse_key(token: &str) -> Option<String> {
    if token.eq_ignore_ascii_case("space") {
        return Some(" ".to_string());
    }
    let chars: Vec<char> = token.chars().collect();
    (chars.len() == 1 && !token.chars().any(is_js_space)).then(|| token.to_string())
}

pub fn parse_sequence(input: &str) -> Option<Vec<String>> {
    let text = input.trim();
    if text.is_empty() {
        return None;
    }
    if text.to_lowercase() == "space" {
        return Some(vec![" ".to_string()]);
    }
    let tokens: Vec<String> = if text.chars().any(is_js_space) {
        text.split_whitespace().map(str::to_string).collect()
    } else {
        text.chars().map(|c| c.to_string()).collect()
    };
    if tokens.len() > 4 {
        return None;
    }
    tokens.iter().map(|token| parse_key(token)).collect()
}

const GENERIC_FONTS: [&str; 5] = [
    "monospace",
    "ui-monospace",
    "sans-serif",
    "serif",
    "system-ui",
];

pub fn parse_font(input: &str) -> Option<String> {
    let mut names = Vec::new();
    for raw in input.split(',') {
        let name = raw.trim();
        let name = match name.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
            Some(inner) => inner.trim(),
            None => match name.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')) {
                Some(inner) => inner.trim(),
                None => name,
            },
        };
        if !name.is_empty() {
            names.push(name.to_string());
        }
    }
    if names.is_empty() || names.len() > 8 {
        return None;
    }
    let mut css = Vec::new();
    for name in names {
        let lower = name.to_lowercase();
        if GENERIC_FONTS.contains(&lower.as_str()) {
            css.push(lower);
        } else if name.chars().count() <= 60
            && name
                .chars()
                .all(|c| c.is_alphanumeric() || " _.-".contains(c))
        {
            css.push(format!("\"{name}\""));
        } else {
            return None;
        }
    }
    Some(css.join(", "))
}

fn table(value: &toml::Value) -> Option<&toml::Table> {
    value.as_table()
}

/// `Display` of `toml::Value` already gives the TOML literal (`"neon"`, `5`).
fn show(value: &toml::Value) -> String {
    value.to_string()
}

fn show_action(action: Option<&str>, raw: &toml::Value) -> String {
    match action {
        Some(value) => format!("\"{value}\""),
        None => show(raw),
    }
}

fn warn_unknown(warnings: &mut Vec<String>, prefix: &str, table: &toml::Table, known: &[&str]) {
    for key in table.keys() {
        if !known.contains(&key.as_str()) {
            warnings.push(format!("Unknown key \"{prefix}{key}\"."));
        }
    }
}

fn apply_leader(config: &mut Config, value: Option<&toml::Value>, warnings: &mut Vec<String>) {
    let Some(table) = value.and_then(table) else {
        return;
    };
    // Tombstones keep the original insertion order (and therefore warning order)
    // while making replacement and removal O(1).
    let mut entries: Vec<(LeaderBinding, bool)> = config
        .leader_bindings
        .iter()
        .map(|binding| (binding.clone(), true))
        .collect();
    let mut index: HashMap<Vec<String>, usize> = entries
        .iter()
        .enumerate()
        .map(|(i, (binding, _))| (binding.keys.clone(), i))
        .collect();
    let mut user_defined: HashSet<(Vec<String>, String)> = HashSet::new();

    for (sequence, raw) in table {
        let Some(keys) = parse_sequence(sequence) else {
            warnings.push(format!("keymap.leader: invalid key sequence {sequence:?}."));
            continue;
        };
        let action = raw.as_str();
        if action == Some("none") || action == Some("") {
            if let Some(&i) = index.get(&keys) {
                entries[i].1 = false;
                index.remove(&keys);
            }
            continue;
        }
        let valid = action.is_some_and(|value| {
            [
                "find",
                "grep",
                "recent",
                "alternate",
                "toc",
                "backlinks",
                "close",
            ]
            .contains(&value)
                || (value.starts_with(':')
                    && !value[1..].trim().is_empty()
                    && value.encode_utf16().count() <= 200)
        });
        if !valid {
            warnings.push(format!(
                "keymap.leader.{sequence}: unknown action {}. Use find, grep, recent, alternate, toc, backlinks, close, \"none\" or an ex command such as \":e diary.md\".",
                show_action(action, raw)
            ));
            continue;
        }
        let binding = LeaderBinding {
            keys,
            action: action.unwrap().to_string(),
        };
        if let Some(&i) = index.get(&binding.keys) {
            entries[i].0 = binding.clone();
        } else {
            index.insert(binding.keys.clone(), entries.len());
            entries.push((binding.clone(), true));
        }
        user_defined.insert((binding.keys, binding.action));
    }

    // Snapshot taken before any blocking removal, just like the old loop.
    let snapshot: Vec<(usize, LeaderBinding)> = entries
        .iter()
        .enumerate()
        .filter(|(_, (_, alive))| *alive)
        .map(|(i, (binding, _))| (i, binding.clone()))
        .collect();
    for (i, binding) in snapshot {
        if !entries[i].1 {
            continue;
        }
        // A blocker can only be one of this binding's own prefixes (at most three).
        let mut blocker = None;
        for len in 1..binding.keys.len() {
            if let Some(&j) = index.get(&binding.keys[..len]) {
                if blocker.is_none_or(|best: usize| j < best) {
                    blocker = Some(j);
                }
            }
        }
        if let Some(j) = blocker {
            let blocker_keys = entries[j].0.keys.join(" ");
            entries[i].1 = false;
            index.remove(&binding.keys);
            if user_defined.contains(&(binding.keys.clone(), binding.action)) {
                warnings.push(format!(
                    "keymap.leader: \"{}\" is ignored because \"{blocker_keys}\" is already bound. Unbind it with \"{blocker_keys}\" = \"none\".",
                    binding.keys.join(" ")
                ));
            }
        }
    }

    config.leader_bindings = entries
        .into_iter()
        .filter(|(_, alive)| *alive)
        .map(|(binding, _)| binding)
        .collect();
}

fn apply_view_remap(config: &mut Config, value: Option<&toml::Value>, warnings: &mut Vec<String>) {
    let Some(table) = value.and_then(table) else {
        return;
    };
    for (from, raw) in table {
        let source = parse_key(from);
        let target = raw.as_str().and_then(parse_key);
        if source.is_none()
            || target.is_none()
            || source.as_deref() == Some(" ")
            || target.as_deref() == Some(" ")
        {
            warnings.push(format!(
                "keymap.view: {from:?} = {} must map one key to another key.",
                show(raw)
            ));
            continue;
        }
        if source != target {
            config.view_remap.insert(source.unwrap(), target.unwrap());
        }
    }
}

fn apply_vim(
    config: &mut Config,
    context: VimContext,
    value: Option<&toml::Value>,
    warnings: &mut Vec<String>,
) {
    let Some(table) = value.and_then(table) else {
        return;
    };
    let name = match context {
        VimContext::Normal => "normal",
        VimContext::Insert => "insert",
        VimContext::Visual => "visual",
    };
    for (lhs, raw) in table {
        let rhs = raw.as_str();
        if lhs.is_empty()
            || lhs.encode_utf16().count() > 64
            || rhs.is_none_or(|rhs| rhs.is_empty() || rhs.encode_utf16().count() > 64)
        {
            warnings.push(format!(
                "keymap.{name}: {lhs:?} = {} is not a valid mapping.",
                show(raw)
            ));
            continue;
        }
        config.vim_mappings.push(VimMapping {
            context,
            lhs: lhs.clone(),
            rhs: rhs.unwrap().to_string(),
        });
    }
}

pub fn validate_config(raw: &toml::Table) -> (Config, Vec<String>) {
    let mut config = pure::default_config();
    let mut warnings = Vec::new();

    warn_unknown(
        &mut warnings,
        "",
        raw,
        &["leader", "theme", "font", "editor", "keymap", "render"],
    );

    if let Some(value) = raw.get("leader") {
        let key = value.as_str().and_then(parse_key);
        let letter_or_digit = key.as_ref().is_some_and(|key| {
            key.chars().count() == 1 && key.chars().next().is_some_and(char::is_alphanumeric)
        });
        match key.filter(|_| !letter_or_digit) {
            None => warnings.push(format!(
                "\"leader\" must be \"space\" or a single symbol such as \",\" (got {}).",
                show(value)
            )),
            Some(key) => config.leader = key,
        }
    }
    if let Some(value) = raw.get("theme") {
        match value.as_str() {
            Some("auto") => config.theme = Theme::Auto,
            Some("light") => config.theme = Theme::Light,
            Some("dark") => config.theme = Theme::Dark,
            _ => warnings.push(format!(
                "\"theme\" must be \"auto\", \"light\" or \"dark\" (got {}).",
                show(value)
            )),
        }
    }
    if let Some(value) = raw.get("font") {
        match value.as_str().and_then(parse_font) {
            Some(font) => config.font = Some(font),
            None => warnings.push(
                "\"font\" must be a list of font names such as \"JetBrains Mono, monospace\"."
                    .to_string(),
            ),
        }
    }
    if let Some(value) = raw.get("editor") {
        match table(value) {
            None => warnings.push("\"editor\" must be a table.".to_string()),
            Some(editor) => {
                for (key, raw) in editor {
                    match key.as_str() {
                        "number" | "relativenumber" => match raw.as_bool() {
                            Some(value) if key == "number" => config.editor.number = value,
                            Some(value) => config.editor.relativenumber = value,
                            None => {
                                warnings.push(format!("\"editor.{key}\" must be true or false."))
                            }
                        },
                        "scrolloff" => match raw.as_integer() {
                            Some(value) if (0..=50).contains(&value) => {
                                config.editor.scrolloff = value as u32
                            }
                            _ => warnings.push(
                                "\"editor.scrolloff\" must be an integer between 0 and 50."
                                    .to_string(),
                            ),
                        },
                        _ => warnings.push(format!("Unknown key \"editor.{key}\".")),
                    }
                }
            }
        }
    }
    if let Some(value) = raw.get("render") {
        match table(value) {
            None => warnings.push("\"render\" must be a table.".to_string()),
            Some(render) => {
                for (key, raw) in render {
                    let slot: Option<&mut bool> = match key.as_str() {
                        "footnotes" => Some(&mut config.render.footnotes),
                        "alerts" => Some(&mut config.render.alerts),
                        "frontmatter" => Some(&mut config.render.frontmatter),
                        "remoteimages" => Some(&mut config.render.remoteimages),
                        _ => None,
                    };
                    match (slot, raw.as_bool()) {
                        (Some(slot), Some(value)) => *slot = value,
                        (Some(_), None) => {
                            warnings.push(format!("\"render.{key}\" must be true or false."))
                        }
                        (None, _) => warnings.push(format!("Unknown key \"render.{key}\".")),
                    }
                }
            }
        }
    }

    if let Some(value) = raw.get("keymap") {
        match table(value) {
            None => warnings.push("\"keymap\" must be a table.".to_string()),
            Some(keymap) => {
                for (name, value) in keymap {
                    if !["leader", "view", "normal", "insert", "visual"].contains(&name.as_str()) {
                        warnings.push(format!("Unknown section \"keymap.{name}\"."));
                    } else if table(value).is_none() {
                        warnings.push(format!("\"keymap.{name}\" must be a table."));
                    }
                }
                apply_leader(&mut config, keymap.get("leader"), &mut warnings);
                apply_view_remap(&mut config, keymap.get("view"), &mut warnings);
                apply_vim(
                    &mut config,
                    VimContext::Normal,
                    keymap.get("normal"),
                    &mut warnings,
                );
                apply_vim(
                    &mut config,
                    VimContext::Insert,
                    keymap.get("insert"),
                    &mut warnings,
                );
                apply_vim(
                    &mut config,
                    VimContext::Visual,
                    keymap.get("visual"),
                    &mut warnings,
                );
            }
        }
    }

    (config, warnings)
}

/// Line and column (1-based, in characters) of a byte offset.
fn line_column(text: &str, offset: usize) -> (usize, usize) {
    let mut end = offset.min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let before = &text[..end];
    let line = before.matches('\n').count() + 1;
    let column = before
        .rsplit('\n')
        .next()
        .map_or(0, |last| last.chars().count())
        + 1;
    (line, column)
}

pub fn parse_config(text: Option<&str>) -> (Config, Vec<String>) {
    let Some(text) = text else {
        return (pure::default_config(), Vec::new());
    };
    if text.trim().is_empty() {
        return (pure::default_config(), Vec::new());
    }
    match toml::from_str::<toml::Table>(text) {
        Ok(raw) => validate_config(&raw),
        Err(error) => (
            pure::default_config(),
            vec![match error.span() {
                Some(span) => {
                    let (line, column) = line_column(text, span.start);
                    format!(
                        "Syntax error at line {line}, col {column}: {}",
                        error.message()
                    )
                }
                None => format!("Syntax error: {}", error.message()),
            }],
        ),
    }
}

/// Reads at most `MAX_CONFIG_BYTES + 1` bytes: enough to tell whether the cap is exceeded.
async fn read_limited(path: &Path) -> std::io::Result<Vec<u8>> {
    use tokio::io::AsyncReadExt;
    let file = tokio::fs::File::open(path).await?;
    let mut bytes = Vec::new();
    file.take(MAX_CONFIG_BYTES + 1)
        .read_to_end(&mut bytes)
        .await?;
    Ok(bytes)
}

pub async fn load_config(path: &Path) -> LoadedConfig {
    let path_string = path.to_string_lossy().into_owned();
    if path.as_os_str().is_empty() {
        return LoadedConfig {
            config: pure::default_config(),
            warnings: vec![
                "HOME and XDG_CONFIG_HOME are not set; no config file was loaded (use --config)."
                    .to_string(),
            ],
            path: path_string,
            exists: false,
        };
    }
    // Telling "does not exist" from "exists but cannot be read" is observable.
    let exists = tokio::fs::try_exists(path).await.unwrap_or(true);
    if !exists {
        return LoadedConfig {
            config: pure::default_config(),
            warnings: Vec::new(),
            path: path_string,
            exists: false,
        };
    }
    let bytes = match read_limited(path).await {
        Ok(bytes) if bytes.len() as u64 > MAX_CONFIG_BYTES => {
            return LoadedConfig {
                config: pure::default_config(),
                warnings: vec!["The config file is larger than 1 MiB; ignored.".to_string()],
                path: path_string,
                exists: true,
            }
        }
        Ok(bytes) => bytes,
        Err(error) => {
            return LoadedConfig {
                config: pure::default_config(),
                warnings: vec![format!("Could not read the file: {error}")],
                path: path_string,
                exists: true,
            }
        }
    };
    let text = match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(error) => {
            return LoadedConfig {
                config: pure::default_config(),
                warnings: vec![format!("Could not read the file: {error}")],
                path: path_string,
                exists: true,
            }
        }
    };
    let (config, warnings) = parse_config(Some(&text));
    LoadedConfig {
        config,
        warnings,
        path: path_string,
        exists: true,
    }
}
