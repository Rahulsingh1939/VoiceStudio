//! Launches and supervises the Python backend (`python -m voicestudio_backend`).
//! Pure std so it can be unit-tested without a webview.

use std::fs::{self, OpenOptions};
use std::io;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

pub struct Backend {
    pub url: String,
    pub token: String,
    pub data_dir: PathBuf,
    child: Mutex<Option<Child>>,
}

impl Backend {
    /// Start the backend on a free loopback port with a fresh random token.
    pub fn spawn(backend_dir: &Path, data_dir: &Path) -> io::Result<Backend> {
        fs::create_dir_all(data_dir)?;
        let port = free_port()?;
        let token = random_token()?;
        let python = find_python(backend_dir);
        let log = OpenOptions::new()
            .create(true)
            .append(true)
            .open(data_dir.join("backend.log"))?;

        let mut cmd = Command::new(&python);
        cmd.arg("-m")
            .arg("voicestudio_backend")
            .arg("--port")
            .arg(port.to_string())
            .arg("--data-dir")
            .arg(data_dir)
            .current_dir(backend_dir)
            // Pass the token via the environment so it doesn't show up in `ps`.
            .env("VOICESTUDIO_TOKEN", &token)
            .env("PYTHONPATH", join_pythonpath(backend_dir))
            .env("PYTHONUNBUFFERED", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::from(log.try_clone()?))
            .stderr(Stdio::from(log));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let child = cmd.spawn().map_err(|e| {
            io::Error::new(
                e.kind(),
                format!("could not start Python backend with '{}': {e}", python.display()),
            )
        })?;
        Ok(Backend {
            url: format!("http://127.0.0.1:{port}"),
            token,
            data_dir: data_dir.to_path_buf(),
            child: Mutex::new(Some(child)),
        })
    }

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    /// Resolve `path` and make sure it lives inside the app data folder, so the
    /// webview can't use the file commands to read arbitrary files.
    pub fn contained_path(&self, path: &str) -> Result<PathBuf, String> {
        let root = fs::canonicalize(&self.data_dir).map_err(|e| e.to_string())?;
        let p = fs::canonicalize(path).map_err(|e| format!("{path}: {e}"))?;
        if p.starts_with(&root) {
            Ok(p)
        } else {
            Err("path is outside the VoiceStudio data folder".into())
        }
    }
}

impl Drop for Backend {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn free_port() -> io::Result<u16> {
    let l = TcpListener::bind("127.0.0.1:0")?;
    Ok(l.local_addr()?.port())
}

fn random_token() -> io::Result<String> {
    let mut buf = [0u8; 24];
    getrandom::fill(&mut buf).map_err(|e| io::Error::other(e.to_string()))?;
    Ok(buf.iter().map(|b| format!("{b:02x}")).collect())
}

fn join_pythonpath(backend_dir: &Path) -> std::ffi::OsString {
    let mut paths = vec![backend_dir.to_path_buf()];
    if let Some(existing) = std::env::var_os("PYTHONPATH") {
        paths.extend(std::env::split_paths(&existing));
    }
    std::env::join_paths(paths).unwrap_or_else(|_| backend_dir.as_os_str().to_owned())
}

/// Python to use, in order: $VOICESTUDIO_PYTHON, the backend's .venv, system python.
pub fn find_python(backend_dir: &Path) -> PathBuf {
    if let Some(p) = std::env::var_os("VOICESTUDIO_PYTHON") {
        return PathBuf::from(p);
    }
    let venv = if cfg!(windows) {
        backend_dir.join(".venv").join("Scripts").join("python.exe")
    } else {
        backend_dir.join(".venv").join("bin").join("python")
    };
    if venv.exists() {
        return venv;
    }
    PathBuf::from(if cfg!(windows) { "python" } else { "python3" })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_is_48_hex_chars_and_random() {
        let a = random_token().unwrap();
        let b = random_token().unwrap();
        assert_eq!(a.len(), 48);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn free_port_is_nonzero() {
        assert!(free_port().unwrap() > 0);
    }

    #[test]
    fn prefers_backend_venv() {
        let dir = std::env::temp_dir().join(format!("vs-test-{}", std::process::id()));
        let bin = dir.join(".venv").join("bin");
        fs::create_dir_all(&bin).unwrap();
        fs::write(bin.join("python"), "").unwrap();
        std::env::remove_var("VOICESTUDIO_PYTHON");
        assert_eq!(find_python(&dir), bin.join("python"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn contained_path_rejects_outside_files() {
        let dir = std::env::temp_dir().join(format!("vs-data-{}", std::process::id()));
        fs::create_dir_all(dir.join("jobs")).unwrap();
        fs::write(dir.join("jobs").join("a.zip"), "x").unwrap();
        let b = Backend {
            url: String::new(),
            token: String::new(),
            data_dir: dir.clone(),
            child: Mutex::new(None),
        };
        assert!(b.contained_path(dir.join("jobs/a.zip").to_str().unwrap()).is_ok());
        assert!(b.contained_path(dir.join("jobs/../jobs/a.zip").to_str().unwrap()).is_ok());
        assert!(b.contained_path("/etc/passwd").is_err());
        fs::remove_dir_all(&dir).unwrap();
    }
}
