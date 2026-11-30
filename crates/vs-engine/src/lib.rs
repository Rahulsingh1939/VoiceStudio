//! VoiceStudio engine.
//!
//! Adapted from `nzap-core` (Apache-2.0, see NOTICE), itself a Rust port of
//! `colab-studio`, `google-colab-cli` and `colab-vscode`: Google OAuth, the
//! Colab control plane, the runtime's Jupyter server, kernels and history.
//! It has no Tauri dependency so the whole engine is testable with plain
//! `cargo test` against `vs-mock-colab`.

pub mod auth;
pub mod colab;
pub mod config;
pub mod engine;
pub mod error;
pub mod history;
pub mod http;
pub mod paths;
pub mod runtime;
pub mod secrets;
pub mod session;
pub mod settings;

pub use engine::{Engine, EngineOptions};
pub use error::{Error, ErrorCode, ErrorPayload, Result};

/// The engine version, reported in the About panel and user agent.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Service name under which secrets are stored in the OS keychain.
pub const KEYCHAIN_SERVICE: &str = "dev.voicestudio.desktop";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_is_semver() {
        assert_eq!(VERSION.split('.').count(), 3);
    }

    #[test]
    fn keychain_service_matches_app_identifier() {
        assert_eq!(KEYCHAIN_SERVICE, "dev.voicestudio.desktop");
    }
}
