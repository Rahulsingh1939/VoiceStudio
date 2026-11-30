//! VoiceStudio logic on top of `vs-engine`: framework definitions, the job
//! manager and the voice library.

pub mod frameworks;
pub mod names;
pub mod remote;

/// Re-exported so the shell reports one engine version.
pub use vs_engine::VERSION as ENGINE_VERSION;

#[cfg(test)]
mod tests {
    #[test]
    fn engine_version_is_exposed() {
        assert!(!super::ENGINE_VERSION.is_empty());
    }
}
