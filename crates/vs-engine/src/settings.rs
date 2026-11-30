//! User settings (`settings.json` in the config directory).

use std::path::PathBuf;
use std::sync::RwLock;

use serde::{Deserialize, Serialize};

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
    /// Where job artifacts are saved; `None` = the app data folder.
    pub artifacts_dir: Option<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            keep_alive: true,
            keep_alive_interval_seconds: 60,
            keep_vm: false,
            artifacts_dir: None,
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
    /// An empty string resets to the default folder.
    pub artifacts_dir: Option<String>,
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
        if let Some(dir) = patch.artifacts_dir {
            let dir = dir.trim().to_owned();
            next.artifacts_dir = (!dir.is_empty()).then_some(dir);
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
                artifacts_dir: Some("/tmp/out".into()),
                ..SettingsPatch::default()
            })
            .unwrap();
        assert_eq!(updated.keep_alive_interval_seconds, 120);
        assert!(updated.keep_vm);
        assert_eq!(SettingsStore::load(path.clone()).get(), updated);

        let reset = store
            .update(SettingsPatch { artifacts_dir: Some(" ".into()), ..SettingsPatch::default() });
        assert_eq!(reset.unwrap().artifacts_dir, None);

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
        std::fs::write(&path, r#"{"keepAliveIntervalSeconds": 1}"#).unwrap();
        let settings = SettingsStore::load(path).get();
        assert_eq!(settings.keep_alive_interval_seconds, MIN_KEEP_ALIVE_SECONDS);
        assert!(settings.keep_alive);
    }
}
