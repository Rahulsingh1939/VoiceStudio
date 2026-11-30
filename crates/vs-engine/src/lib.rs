//! VoiceStudio engine: Google OAuth, the Colab control plane and runtime
//! access. Adapted from `nzap-core` (Apache-2.0, see NOTICE). It has no Tauri
//! dependency, so it is tested with plain `cargo test` against a mock Colab.

/// The engine version, shown in the About panel and the user agent.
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
