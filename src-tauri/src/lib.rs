mod backend;

use std::path::PathBuf;

use backend::Backend;
use serde::Serialize;
use tauri::{Manager, RunEvent, State};

#[derive(Serialize)]
struct BackendInfo {
    url: String,
    token: String,
    data_dir: String,
}

/// Connection details for the local Python backend (called once by the UI on load).
#[tauri::command]
fn backend_info(backend: State<'_, Backend>) -> BackendInfo {
    BackendInfo {
        url: backend.url.clone(),
        token: backend.token.clone(),
        data_dir: backend.data_dir.display().to_string(),
    }
}

/// Copy a downloaded model / audio file to a location the user picked in the save dialog.
#[tauri::command]
fn export_artifact(backend: State<'_, Backend>, src: String, dest: String) -> Result<(), String> {
    let src = backend.contained_path(&src)?;
    if !src.is_file() {
        return Err("not a file".into());
    }
    std::fs::copy(&src, &dest).map_err(|e| format!("could not save to {dest}: {e}"))?;
    Ok(())
}

/// Show a downloaded file in the system file manager.
#[tauri::command]
fn reveal_path(backend: State<'_, Backend>, path: String) -> Result<(), String> {
    let p = backend.contained_path(&path)?;
    tauri_plugin_opener::reveal_item_in_dir(p).map_err(|e| e.to_string())
}

fn backend_dir(app: &tauri::App) -> PathBuf {
    if let Some(dir) = std::env::var_os("VOICESTUDIO_BACKEND_DIR") {
        return PathBuf::from(dir);
    }
    // Bundled builds ship the backend package as a resource.
    if let Ok(res) = app.path().resource_dir() {
        let bundled = res.join("backend");
        if bundled.join("voicestudio_backend").is_dir() && !cfg!(debug_assertions) {
            return bundled;
        }
    }
    // Development: the backend lives next to src-tauri in the repo.
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("backend")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let dir = backend_dir(app);
            let backend = Backend::spawn(&dir, &data_dir)?;
            app.manage(backend);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![backend_info, export_artifact, reveal_path])
        .build(tauri::generate_context!())
        .expect("error while building VoiceStudio");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            if let Some(b) = handle.try_state::<Backend>() {
                b.shutdown();
            }
        }
    });
}
