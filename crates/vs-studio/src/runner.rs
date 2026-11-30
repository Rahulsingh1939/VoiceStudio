//! What a job needs from a remote machine. `ColabRunner` implements it on
//! top of the engine; tests use scripted fakes.

use std::path::Path;
use std::sync::Arc;

use async_trait::async_trait;
use vs_engine::Result;

/// Receives each line of the script's output.
pub type LineSink = Arc<dyn Fn(String) + Send + Sync>;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Provisioned {
    pub colab_url: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExecOutcome {
    pub ok: bool,
    /// What went wrong when `ok` is false.
    pub error: Option<String>,
}

#[async_trait]
pub trait Runner: Send + Sync {
    /// Allocate a VM with the GPU (`T4`, `A100`, ...) under `session`.
    async fn provision(&self, session: &str, gpu: &str, high_mem: bool) -> Result<Provisioned>;

    /// Copy a local file to `remote` on the VM, whatever its size.
    async fn upload(&self, session: &str, local: &Path, remote: &str) -> Result<()>;

    /// Run a Python script on the VM, sending its output lines to `on_line`.
    async fn exec(&self, session: &str, script: &str, on_line: LineSink) -> Result<ExecOutcome>;

    /// Copy `remote` from the VM to `local`, whatever its size. Returns the byte count.
    async fn download(&self, session: &str, remote: &str, local: &Path) -> Result<u64>;

    /// Give the VM back.
    async fn release(&self, session: &str) -> Result<()>;
}
