//! `ColabRunner` against the mock Google: allocate, upload, run, download,
//! release. (The part-splitting path for files above 48 MB needs a real
//! Python on the VM; its generated code is unit-tested.)

use std::sync::{Arc, Mutex};

use vs_engine::auth::{AuthManager, OAuthClient};
use vs_engine::colab::ColabClient;
use vs_engine::config::Endpoints;
use vs_engine::history::HistoryLog;
use vs_engine::secrets::{MemoryStore, SecretStore};
use vs_engine::session::SessionManager;
use vs_mock_colab::MockGoogle;
use vs_studio::{ColabRunner, LineSink, Runner};

struct Env {
    mock: MockGoogle,
    sessions: SessionManager,
    dir: tempfile::TempDir,
}

async fn env() -> Env {
    let mock = MockGoogle::start().await;
    let store = Arc::new(MemoryStore::default());
    let refresh = mock.state().grant_refresh_token();
    store.set("google-refresh-token", &refresh).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let auth = Arc::new(AuthManager::new(
        vs_engine::http::build_client().unwrap(),
        Endpoints::single_host(&mock.base_url),
        OAuthClient { client_id: "test-client".into(), client_secret: None },
        store,
        dir.path().join("account.json"),
    ));
    let sessions = SessionManager::new(
        Arc::new(ColabClient::new(auth)),
        Arc::new(HistoryLog::new(dir.path().join("history"))),
        dir.path().join("sessions.json"),
    );
    Env { mock, sessions, dir }
}

fn collector() -> (LineSink, Arc<Mutex<Vec<String>>>) {
    let lines = Arc::new(Mutex::new(Vec::<String>::new()));
    let sink: LineSink = {
        let lines = lines.clone();
        Arc::new(move |line: String| lines.lock().unwrap().push(line))
    };
    (sink, lines)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_full_round_trip_on_a_mock_vm() {
    let env = env().await;
    let runner = ColabRunner::new(env.sessions.clone());

    // Allocate. The GPU is sent the way Colab names it (lower case).
    runner.provision("vs-test", "T4", false).await.unwrap();
    let endpoint = env.sessions.view("vs-test").unwrap().endpoint;
    assert_eq!(env.mock.state().assignments.len(), 1);
    assert_eq!(env.mock.state().assignment(&endpoint).unwrap().accelerator.to_lowercase(), "t4");

    // Upload a file and read it back through the download path.
    let input = env.dir.path().join("take.wav");
    std::fs::write(&input, b"RIFF-voice-data").unwrap();
    runner.upload("vs-test", &input, "/content/vs_in_audio_take.wav").await.unwrap();
    let copy = env.dir.path().join("out").join("copy.wav");
    let size = runner.download("vs-test", "/content/vs_in_audio_take.wav", &copy).await.unwrap();
    assert_eq!(size, 15);
    assert_eq!(std::fs::read(&copy).unwrap(), b"RIFF-voice-data");

    // Run a script: each printed line reaches the sink.
    let (sink, lines) = collector();
    let outcome = runner
        .exec("vs-test", "print(\"first line\")\nprint(\"@@VS-marker\")\n", sink)
        .await
        .unwrap();
    assert!(outcome.ok, "{:?}", outcome.error);
    assert_eq!(*lines.lock().unwrap(), ["first line", "@@VS-marker"]);

    // A failing script reports why.
    let (sink, _) = collector();
    let outcome = runner.exec("vs-test", "raise RuntimeError('boom')\n", sink).await.unwrap();
    assert!(!outcome.ok);
    assert!(outcome.error.unwrap().contains("boom"));

    // A file that is not there is a clear error, not an empty download.
    let missing = runner.download("vs-test", "/content/nope.zip", &copy).await.unwrap_err();
    assert!(missing.to_string().contains("does not exist"), "{missing}");

    // Release gives the VM back, and releasing twice is harmless.
    runner.release("vs-test").await.unwrap();
    assert!(env.mock.state().unassigned.contains(&endpoint));
    runner.release("vs-test").await.unwrap();
}
