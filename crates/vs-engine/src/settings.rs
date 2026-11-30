//! User settings (`settings.json` in the config directory).

use std::path::PathBuf;
use std::sync::RwLock;

use serde::{Deserialize, Serialize};

use crate::config::GPU_CHOICES;
use crate::error::{Error, Result};
use crate::secrets::write_private;

pub const MIN_KEEP_ALIVE_SECONDS: u64 = 30;
pub const MAX_KEEP_ALIVE_SECONDS: u64 = 600;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// Ping every tracked runtime so Colab does not idle it out.
    pub keep_alive: bool,
    pub keep_alive_interval_seconds: u64,
    /// Keep the Colab VM running after a job ends (otherwise it is released).
    pub keep_vm: bool,
    /// The GPU new jobs start with ("T4", "A100", ...).
    pub default_gpu: String,
    /// Ask for a High-RAM runtime by default.
    pub high_mem: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            keep_alive: true,
            keep_alive_interval_seconds: 60,
            keep_vm: false,
            default_gpu: "T4".to_owned(),
            high_mem: false,
        }
    }
}

/// A partial update from the Settings page.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPatch {
    pub keep_alive: Option<bool>,
    pub keep_alive_interval_seconds: Option<u64>,
    pub keep_vm: Option<bool>,
    pub default_gpu: Option<String>,
    pub high_mem: Option<bool>,
}

/// Normalise a GPU name ("t4", " A100 ") to upper case; None for anything Colab does not offer.
fn normalize_gpu(text: &str) -> Option<String> {
    let upper = text.trim().to_ascii_uppercase();
    GPU_CHOICES.iter().any(|choice| choice.eq_ignore_ascii_case(&upper)).then_some(upper)
}

pub struct SettingsStore {
    path: PathBuf,
    current: RwLock<Settings>,
}

impl SettingsStore {
    /// Load settings; a missing or unreadable file means defaults.
    pub fn load(path: PathBuf) -> Self {
        let current = std::fs::read_to_string(&path)
            .ok()
            .and_then(|text| serde_json::from_str::<Settings>(&text).ok())
            .map(|mut settings| {
                settings.keep_alive_interval_seconds = settings
                    .keep_alive_interval_seconds
                    .clamp(MIN_KEEP_ALIVE_SECONDS, MAX_KEEP_ALIVE_SECONDS);
                match normalize_gpu(&settings.default_gpu) {
                    Some(gpu) => settings.default_gpu = gpu,
                    None => settings.default_gpu = Settings::default().default_gpu,
                }
                settings
            })
            .unwrap_or_default();
        Self { path, current: RwLock::new(current) }
    }

    pub fn get(&self) -> Settings {
        self.current.read().map(|settings| settings.clone()).unwrap_or_default()
    }

    pub fn update(&self, patch: SettingsPatch) -> Result<Settings> {
        let mut next = self.get();
        if let Some(enabled) = patch.keep_alive {
            next.keep_alive = enabled;
        }
        if let Some(seconds) = patch.keep_alive_interval_seconds {
            if !(MIN_KEEP_ALIVE_SECONDS..=MAX_KEEP_ALIVE_SECONDS).contains(&seconds) {
                return Err(Error::invalid(format!(
                    "The keep-alive interval must be between {MIN_KEEP_ALIVE_SECONDS} and \
                     {MAX_KEEP_ALIVE_SECONDS} seconds."
                )));
            }
            next.keep_alive_interval_seconds = seconds;
        }
        if let Some(keep_vm) = patch.keep_vm {
            next.keep_vm = keep_vm;
        }
        if let Some(gpu) = patch.default_gpu {
            next.default_gpu = normalize_gpu(&gpu).ok_or_else(|| {
                Error::invalid(format!("The default GPU must be one of {GPU_CHOICES:?}."))
            })?;
        }
        if let Some(high_mem) = patch.high_mem {
            next.high_mem = high_mem;
        }
        write_private(&self.path, &serde_json::to_vec_pretty(&next)?)?;
        if let Ok(mut current) = self.current.write() {
            *current = next.clone();
        }
        Ok(next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_updates_and_validation() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let store = SettingsStore::load(path.clone());
        assert_eq!(store.get(), Settings::default());

        let updated = store
            .update(SettingsPatch {
                keep_alive_interval_seconds: Some(120),
                keep_vm: Some(true),
                default_gpu: Some(" a100 ".into()),
                high_mem: Some(true),
                ..SettingsPatch::default()
            })
            .unwrap();
        assert_eq!(updated.keep_alive_interval_seconds, 120);
        assert!(updated.keep_vm);
        assert_eq!(updated.default_gpu, "A100");
        assert!(updated.high_mem);
        assert_eq!(SettingsStore::load(path.clone()).get(), updated);

        let bad_gpu = store
            .update(SettingsPatch { default_gpu: Some("V100".into()), ..SettingsPatch::default() });
        assert!(bad_gpu.is_err());

        assert!(store
            .update(SettingsPatch {
                keep_alive_interval_seconds: Some(5),
                ..SettingsPatch::default()
            })
            .is_err());
    }

    #[test]
    fn a_tampered_file_is_sanitised() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::write(&path, r#"{"keepAliveIntervalSeconds": 1, "defaultGpu": "H200"}"#).unwrap();
        let settings = SettingsStore::load(path).get();
        assert_eq!(settings.keep_alive_interval_seconds, MIN_KEEP_ALIVE_SECONDS);
        assert_eq!(settings.default_gpu, "T4");
        assert!(settings.keep_alive);
    }
}
