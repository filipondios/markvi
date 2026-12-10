//! Equivalence and linear cost of `keymap.leader` (TODO #8).
use markvi_server::{
    config,
    core::pure::{self, LeaderBinding},
};
use std::{collections::HashSet, time::Instant};

/// Oracle: previous quadratic algorithm, copied without behavior changes.
fn oracle_apply_leader(
    config: &mut pure::Config,
    value: Option<&toml::Value>,
    warnings: &mut Vec<String>,
) {
    let Some(table) = value.and_then(toml::Value::as_table) else {
        return;
    };
    let bindings = &mut config.leader_bindings;
    let mut user_defined: Vec<LeaderBinding> = Vec::new();
    for (sequence, raw) in table {
        let Some(keys) = config::parse_sequence(sequence) else {
            warnings.push(format!("keymap.leader: invalid key sequence {sequence:?}."));
            continue;
        };
        let action = raw.as_str();
        if action == Some("none") || action == Some("") {
            if let Some(index) = bindings.iter().position(|b| b.keys == keys) {
                bindings.remove(index);
            }
            continue;
        }
        let valid = action.is_some_and(|value| {
            ["find", "grep", "recent", "alternate", "toc", "backlinks", "close"]
                .contains(&value)
                || (value.starts_with(':')
                    && !value[1..].trim().is_empty()
                    && value.encode_utf16().count() <= 200)
        });
        if !valid {
            warnings.push(format!(
                "keymap.leader.{sequence}: unknown action {}. Use find, grep, recent, alternate, toc, backlinks, close, \"none\" or an ex command such as \":e diary.md\".",
                match action {
                    Some(value) => format!("\"{value}\""),
                    None => raw.to_string(),
                }
            ));
            continue;
        }
        let binding = LeaderBinding {
            keys,
            action: action.unwrap().to_string(),
        };
        if let Some(index) = bindings.iter().position(|b| b.keys == binding.keys) {
            bindings[index] = binding.clone();
        } else {
            bindings.push(binding.clone());
        }
        user_defined.push(binding);
    }
    for binding in bindings.clone() {
        let blocker_keys = bindings
            .iter()
            .find(|other| {
                other.keys.len() < binding.keys.len()
                    && other.keys.iter().zip(&binding.keys).all(|(a, b)| a == b)
            })
            .map(|blocker| blocker.keys.join(" "));
        if let Some(blocker_keys) = blocker_keys {
            if let Some(index) = bindings.iter().position(|b| b.keys == binding.keys) {
                bindings.remove(index);
            }
            if user_defined.contains(&binding) {
                warnings.push(format!(
                    "keymap.leader: \"{}\" is ignored because \"{blocker_keys}\" is already bound. Unbind it with \"{blocker_keys}\" = \"none\".",
                    binding.keys.join(" ")
                ));
            }
        }
    }
}

fn next(seed: &mut u64) -> usize {
    *seed = seed
        .wrapping_mul(6364136223846793005)
        .wrapping_add(1442695040888963407);
    (*seed >> 33) as usize
}

#[test]
fn leader_equivalent_to_oracle_on_random_configs() {
    // Includes aliases that yield the same keys ("gh" == "g h"), "none", invalid
    // actions, and prefixes one to three levels deep.
    let keys = [
        "a", "f", "g", "h", "j", "x", "gh", "g h", "g h i", "abc", "ab c", "a b", "a b c",
        "f f", "f f f",
    ];
    let actions = ["find", "grep", ":e x", "none", "", "bogus"];
    let mut seed = 0x9e37_79b9_1234_5678u64;
    for _ in 0..500 {
        let mut used = HashSet::new();
        let mut lines = Vec::new();
        for _ in 0..next(&mut seed) % 12 {
            let key = keys[next(&mut seed) % keys.len()];
            if !used.insert(key) {
                continue;
            }
            lines.push(format!("\"{key}\" = \"{}\"", actions[next(&mut seed) % actions.len()]));
        }
        let text = format!("[keymap.leader]\n{}\n", lines.join("\n"));
        let raw: toml::Table = toml::from_str(&text).unwrap();
        let (got, got_warnings) = config::validate_config(&raw);
        let mut expected = pure::default_config();
        let mut expected_warnings = Vec::new();
        oracle_apply_leader(
            &mut expected,
            raw.get("keymap").and_then(|value| value.get("leader")),
            &mut expected_warnings,
        );
        assert_eq!(got, expected, "bindings for {text}");
        assert_eq!(got_warnings, expected_warnings, "warnings for {text}");
    }
}

#[test]
#[cfg_attr(debug_assertions, ignore = "timing threshold only in release")]
fn leader_20000_shortcuts_is_linear() {
    let mut leader = toml::Table::new();
    for i in 0..20_000 {
        leader.insert(format!("{i:04x}"), toml::Value::from("find"));
    }
    let mut keymap = toml::Table::new();
    keymap.insert("leader".into(), toml::Value::Table(leader));
    let mut raw = toml::Table::new();
    raw.insert("keymap".into(), toml::Value::Table(keymap));

    let start = Instant::now();
    let (config, warnings) = config::validate_config(&raw);
    let elapsed = start.elapsed();
    assert_eq!(config.leader_bindings.len(), 20_007);
    assert!(warnings.is_empty(), "{warnings:?}");
    assert!(
        elapsed.as_millis() < 100,
        "20 000 shortcuts took {elapsed:?}"
    );
}
