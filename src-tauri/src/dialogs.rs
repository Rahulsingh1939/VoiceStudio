//! Native open and save dialogs. File paths always come from a dialog the
//! user drove, never from the webview.

use std::path::PathBuf;

use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, FilePath};
use vs_engine::{Error, Result};

fn into_path(path: FilePath) -> Result<PathBuf> {
    path.into_path().map_err(|error| Error::Io(format!("Unsupported path: {error}")))
}

/// Ask for one file. `None` when the user cancels.
pub async fn pick_file(
    app: &AppHandle,
    label: &str,
    extensions: &[&str],
) -> Result<Option<PathBuf>> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().add_filter(label, extensions).pick_file(move |path| {
        let _ = tx.send(path);
    });
    match rx.await.ok().flatten() {
        Some(path) => into_path(path).map(Some),
        None => Ok(None),
    }
}

/// Ask where to save a file. `None` when the user cancels.
pub async fn save_path(app: &AppHandle, default_name: &str) -> Result<Option<PathBuf>> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().set_file_name(default_name).save_file(move |path| {
        let _ = tx.send(path);
    });
    match rx.await.ok().flatten() {
        Some(path) => into_path(path).map(Some),
        None => Ok(None),
    }
}
