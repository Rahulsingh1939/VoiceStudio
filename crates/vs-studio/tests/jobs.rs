//! The job manager against a scripted fake runner: lifecycle, markers,
//! failure, cancellation, release, recovery and validation.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use serde_json::{json, Map, Value};
use vs_engine::{Error, Result};
use vs_studio::{
    CreateJob, EventSink, ExecOutcome, InputSource, Job, JobEvent, JobManager, JobState, LineSink,
    Provisioned, Runner, StepStatus,
};

const TRAIN_LINES: &[&str] = &[
    r#"@@VS {"type":"info","gpu":{"name":"Fake T4","vram_gb":15.0}}"#,
    "[voicestudio] GPU: Fake T4",
    r#"@@VS {"type":"step","id":"setup","status":"running"}"#,
    "installing...",
    r#"@@VS {"type":"step","id":"setup","status":"done","seconds":1.5}"#,
    r#"@@VS {"type":"step","id":"train","status":"running"}"#,
    r#"@@VS {"type":"progress","id":"train","value":0.5}"#,
];

const TRAIN_DONE: &[&str] = &[
    r#"@@VS {"type":"step","id":"train","status":"done","seconds":9}"#,
    r#"@@VS {"type":"artifact","remote":"/content/vs_output/alex_s_voice_model.zip","name":"alex_s_voice_model.zip","kind":"model","size":13,"primary":true}"#,
];

const INFER_LINES: &[&str] = &[
    r#"@@VS {"type":"step","id":"synthesize","status":"running"}"#,
    r#"@@VS {"type":"step","id":"synthesize","status":"done"}"#,
    r#"@@VS {"type":"artifact","remote":"/content/vs_output/output.wav","name":"output.wav","kind":"audio","size":13,"primary":true}"#,
];

#[derive(Default)]
struct Fake {
    calls: Mutex<Vec<String>>,
    scripts: Mutex<Vec<String>>,
    lines: Mutex<Vec<String>>,
    fail_provision: Mutex<Option<String>>,
    exec_error: Mutex<Option<String>>,
    hang: AtomicBool,
}

impl Fake {
    fn push(&self, call: String) {
        self.calls.lock().unwrap().push(call);
    }

    fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
    }

    fn kinds(&self) -> Vec<String> {
        self.calls()
            .iter()
            .map(|call| call.split_whitespace().next().unwrap_or_default().to_owned())
            .collect()
    }

    fn scripts(&self) -> Vec<String> {
        self.scripts.lock().unwrap().clone()
    }

    fn set_lines(&self, groups: &[&[&str]]) {
        *self.lines.lock().unwrap() =
            groups.iter().flat_map(|group| group.iter().map(|line| (*line).to_owned())).collect();
    }
}

#[async_trait]
impl Runner for Fake {
    async fn provision(&self, session: &str, gpu: &str, high_mem: bool) -> Result<Provisioned> {
        self.push(format!("provision {gpu} {high_mem}"));
        let failure = self.fail_provision.lock().unwrap().clone();
        if let Some(message) = failure {
            return Err(Error::Quota(message));
        }
        Ok(Provisioned { colab_url: Some(format!("https://colab.example/{session}")) })
    }

    async fn upload(&self, _session: &str, local: &Path, remote: &str) -> Result<()> {
        assert!(local.is_file(), "{} should exist", local.display());
        self.push(format!("upload {remote}"));
        Ok(())
    }

    async fn exec(&self, _session: &str, script: &str, on_line: LineSink) -> Result<ExecOutcome> {
        self.push("exec".to_owned());
        self.scripts.lock().unwrap().push(script.to_owned());
        let lines = self.lines.lock().unwrap().clone();
        for line in lines {
            on_line(line);
        }
        if self.hang.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_secs(3600)).await;
        }
        let error = self.exec_error.lock().unwrap().clone();
        Ok(ExecOutcome { ok: error.is_none(), error })
    }

    async fn download(&self, _session: &str, remote: &str, local: &Path) -> Result<u64> {
        self.push(format!("download {remote}"));
        if let Some(parent) = local.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(local, b"PK-fake-model")?;
        Ok(13)
    }

    async fn release(&self, session: &str) -> Result<()> {
        self.push(format!("release {session}"));
        Ok(())
    }
}

struct Harness {
    manager: JobManager,
    fake: Arc<Fake>,
    dir: tempfile::TempDir,
    events: Arc<Mutex<Vec<JobEvent>>>,
}

fn harness() -> Harness {
    let dir = tempfile::tempdir().unwrap();
    let fake = Arc::new(Fake::default());
    let events = Arc::new(Mutex::new(Vec::new()));
    let sink: EventSink = {
        let events = events.clone();
        Arc::new(move |event: JobEvent| events.lock().unwrap().push(event))
    };
    let manager = JobManager::new(dir.path().join("jobs"), fake.clone(), sink).unwrap();
    Harness { manager, fake, dir, events }
}

impl Harness {
    fn file(&self, name: &str) -> PathBuf {
        let dir = self.dir.path().join("inputs");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        std::fs::write(&path, b"RIFFfake").unwrap();
        path
    }

    fn train_request(&self) -> CreateJob {
        CreateJob {
            framework: "f5_tts".into(),
            task: "train".into(),
            name: "Alex's Voice".into(),
            gpu: "A100".into(),
            high_mem: false,
            keep_session: false,
            steps: None,
            params: json!({"epochs": 20}).as_object().cloned().unwrap_or_default(),
            inputs: BTreeMap::from([(
                "audio".to_owned(),
                InputSource::File(self.file("take1.wav")),
            )]),
        }
    }
}

async fn wait_for(manager: &JobManager, id: &str, done: impl Fn(&Job) -> bool) -> Job {
    for _ in 0..1000 {
        let job = manager.get(id).unwrap();
        if done(&job) {
            return job;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let job = manager.get(id).unwrap();
    panic!("timed out; state {:?}, phase {}, error {:?}", job.state, job.phase, job.error);
}

async fn finished(manager: &JobManager, id: &str) -> Job {
    wait_for(manager, id, |job| job.state.is_terminal()).await
}

fn status(job: &Job, step: &str) -> StepStatus {
    job.steps.iter().find(|s| s.id == step).unwrap().status
}

#[tokio::test(flavor = "multi_thread")]
async fn a_training_job_runs_end_to_end_and_becomes_a_voice() {
    let h = harness();
    h.fake.set_lines(&[TRAIN_LINES, TRAIN_DONE]);
    let created = h.manager.create(h.train_request()).unwrap();
    assert_eq!(created.state, JobState::Queued);
    assert_eq!(created.voice_slug, "alex_s_voice");
    // Defaults: the test sample is on, vocal isolation is off.
    assert_eq!(status(&created, "sample"), StepStatus::Pending);
    assert_eq!(status(&created, "isolate_vocals"), StepStatus::Skipped);

    let job = finished(&h.manager, &created.id).await;
    assert_eq!(job.state, JobState::Completed, "{:?}", job.error);
    assert_eq!(job.progress, 1.0);
    assert_eq!(job.gpu_info.as_ref().unwrap()["name"], "Fake T4");
    assert_eq!(
        job.colab_url.as_deref(),
        Some(format!("https://colab.example/vs-{}", &job.id[..8]).as_str())
    );
    assert_eq!(status(&job, "setup"), StepStatus::Done);
    assert_eq!(job.steps.iter().find(|s| s.id == "setup").unwrap().seconds, Some(1.5));
    assert_eq!(status(&job, "train"), StepStatus::Done);

    let artifact = &job.artifacts[0];
    assert!(artifact.primary && artifact.downloaded);
    assert_eq!(artifact.name, "alex_s_voice_model.zip");
    assert_eq!(std::fs::read(artifact.path.as_ref().unwrap()).unwrap(), b"PK-fake-model");
    assert_eq!(
        h.manager.artifact_path(&job.id, &artifact.name).unwrap(),
        PathBuf::from(artifact.path.clone().unwrap())
    );

    let calls = h.fake.calls();
    assert_eq!(h.fake.kinds(), ["provision", "upload", "exec", "download", "release"]);
    assert_eq!(calls[0], "provision A100 false");
    assert_eq!(calls[1], "upload /content/vs_in_audio_take1.wav");
    assert!(calls[4].starts_with("release vs-"));

    // The generated script carries the config as data.
    // Same-process thread: the script is available after the job finished.
    let scripts = h.fake.scripts();
    let script = &scripts[0];
    let head: String = script.chars().take(400).collect();
    assert!(script.contains(r#"\"voice_slug\":\"alex_s_voice\""#), "{head}");
    assert!(script.contains("/content/vs_in_audio_take1.wav"));
    assert!(script.contains(r#"\"epochs\":20"#));

    // It is now a voice in the library.
    let voices = h.manager.voices(Some("f5_tts"));
    let ids: Vec<String> = voices.iter().map(|v| v.id.clone()).collect();
    assert_eq!(ids, vec![job.id.clone()]);
    assert!(h.manager.voices(Some("rvc")).is_empty());

    // Text to speech with that voice uploads its model.
    h.fake.set_lines(&[INFER_LINES]);
    let infer = h
        .manager
        .create(CreateJob {
            framework: "f5_tts".into(),
            task: "infer".into(),
            name: String::new(),
            gpu: "T4".into(),
            high_mem: false,
            keep_session: false,
            steps: None,
            params: json!({"text": "Hello there"}).as_object().cloned().unwrap_or_default(),
            inputs: BTreeMap::from([("voice".to_owned(), InputSource::Voice(job.id.clone()))]),
        })
        .unwrap();
    assert_eq!(infer.name, "F5-TTS Text to speech");
    let infer = finished(&h.manager, &infer.id).await;
    assert_eq!(infer.state, JobState::Completed, "{:?}", infer.error);
    assert!(h
        .fake
        .calls()
        .contains(&"upload /content/vs_in_voice_alex_s_voice_model.zip".to_owned()));
    assert_eq!(infer.artifacts[0].name, "output.wav");
    // A one-off conversion is not a voice.
    assert_eq!(h.manager.voices(None).len(), 1);

    // The UI was told about every step, in order, ending in completion.
    let events = h.events.lock().unwrap();
    let states: Vec<JobState> = events
        .iter()
        .filter_map(|event| match event {
            JobEvent::Updated { job: updated } if updated.id == job.id => Some(updated.state),
            _ => None,
        })
        .collect();
    assert_eq!(states.first(), Some(&JobState::Queued));
    assert_eq!(states.last(), Some(&JobState::Completed));
    assert!(events
        .iter()
        .any(|event| matches!(event, JobEvent::Log { line, .. } if line == "installing...")));
}

#[tokio::test(flavor = "multi_thread")]
async fn optional_steps_follow_the_request() {
    let h = harness();
    let mut request = h.train_request();
    request.steps = Some(vec!["isolate_vocals".to_owned()]);
    let job = h.manager.create(request).unwrap();
    assert_eq!(status(&job, "isolate_vocals"), StepStatus::Pending);
    assert_eq!(status(&job, "sample"), StepStatus::Skipped);
    assert_eq!(status(&job, "train"), StepStatus::Pending);
    finished(&h.manager, &job.id).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failing_script_fails_the_job_and_still_releases_the_vm() {
    let h = harness();
    h.fake.set_lines(&[TRAIN_LINES]);
    *h.fake.exec_error.lock().unwrap() = Some("RuntimeError: boom".to_owned());
    let created = h.manager.create(h.train_request()).unwrap();
    let job = finished(&h.manager, &created.id).await;
    assert_eq!(job.state, JobState::Failed);
    assert!(job.error.as_deref().unwrap().contains("boom"), "{:?}", job.error);
    assert_eq!(status(&job, "train"), StepStatus::Failed);
    assert!(job.progress < 1.0);
    assert_eq!(h.fake.kinds().last().map(String::as_str), Some("release"));
    assert!(!h.fake.kinds().contains(&"download".to_owned()));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_missing_artifact_is_a_failure() {
    let h = harness();
    h.fake.set_lines(&[TRAIN_LINES]);
    let created = h.manager.create(h.train_request()).unwrap();
    let job = finished(&h.manager, &created.id).await;
    assert_eq!(job.state, JobState::Failed);
    assert!(job.error.as_deref().unwrap().contains("no output file"), "{:?}", job.error);
}

#[tokio::test(flavor = "multi_thread")]
async fn no_quota_fails_before_anything_is_allocated() {
    let h = harness();
    *h.fake.fail_provision.lock().unwrap() = Some("No quota for an A100 runtime.".to_owned());
    let created = h.manager.create(h.train_request()).unwrap();
    let job = finished(&h.manager, &created.id).await;
    assert_eq!(job.state, JobState::Failed);
    assert!(job.error.as_deref().unwrap().contains("No quota"));
    assert_eq!(h.fake.calls(), ["provision A100 false"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_a_running_job_releases_the_vm() {
    let h = harness();
    h.fake.hang.store(true, Ordering::SeqCst);
    h.fake.set_lines(&[TRAIN_LINES]);
    let created = h.manager.create(h.train_request()).unwrap();
    wait_for(&h.manager, &created.id, |job| job.state == JobState::Running).await;

    assert!(h.manager.delete(&created.id).is_err(), "a running job cannot be deleted");
    h.manager.cancel(&created.id).unwrap();
    let job = finished(&h.manager, &created.id).await;
    assert_eq!(job.state, JobState::Cancelled);
    assert_eq!(job.error, None);
    assert_eq!(h.fake.kinds().last().map(String::as_str), Some("release"));
    assert_eq!(h.fake.kinds().iter().filter(|kind| *kind == "release").count(), 1);
    // The step that was running is no longer shown as running.
    assert_eq!(status(&job, "train"), StepStatus::Pending);

    h.manager.delete(&created.id).unwrap();
    assert!(h.manager.get(&created.id).is_err());
    assert!(!h.dir.path().join("jobs").join(&created.id).exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn keep_session_leaves_the_vm_running() {
    let h = harness();
    h.fake.set_lines(&[TRAIN_LINES, TRAIN_DONE]);
    let mut request = h.train_request();
    request.keep_session = true;
    let created = h.manager.create(request).unwrap();
    let job = finished(&h.manager, &created.id).await;
    assert_eq!(job.state, JobState::Completed);
    assert!(!h.fake.kinds().contains(&"release".to_owned()));
    let log = h.manager.logs(&job.id, 0).unwrap();
    assert!(log.lines.iter().any(|line| line.contains("Keeping Colab session")));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_job_left_running_by_a_closed_app_is_marked_failed() {
    let h = harness();
    h.fake.hang.store(true, Ordering::SeqCst);
    let created = h.manager.create(h.train_request()).unwrap();
    wait_for(&h.manager, &created.id, |job| job.state == JobState::Running).await;

    let events: EventSink = Arc::new(|_| {});
    let reopened =
        JobManager::new(h.dir.path().join("jobs"), Arc::new(Fake::default()), events).unwrap();
    let job = reopened.get(&created.id).unwrap();
    assert_eq!(job.state, JobState::Failed);
    assert!(job.error.as_deref().unwrap().contains("closed while"));
    assert!(job.error.as_deref().unwrap().contains(&format!("vs-{}", &created.id[..8])));
    // The log tail came back from disk.
    assert!(!reopened.logs(&created.id, 0).unwrap().lines.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn logs_can_be_read_incrementally() {
    let h = harness();
    h.fake.set_lines(&[TRAIN_LINES, TRAIN_DONE]);
    let created = h.manager.create(h.train_request()).unwrap();
    let job = finished(&h.manager, &created.id).await;
    let all = h.manager.logs(&job.id, 0).unwrap();
    assert_eq!(all.next, job.log_lines);
    assert_eq!(all.lines.len(), job.log_lines);
    assert!(all.lines.iter().any(|line| line == "installing..."));
    assert!(all.lines.last().unwrap().contains("Job completed"));
    assert!(!all.lines.iter().any(|line| line.contains("@@VS")), "markers are not log text");
    let tail = h.manager.logs(&job.id, all.next - 2).unwrap();
    assert_eq!(tail.lines.len(), 2);
    assert!(h.manager.logs(&job.id, all.next).unwrap().lines.is_empty());
}

fn base(h: &Harness) -> CreateJob {
    h.train_request()
}

#[tokio::test(flavor = "multi_thread")]
async fn invalid_requests_are_rejected_before_anything_starts() {
    let h = harness();
    let mut cases: Vec<(&str, CreateJob)> = Vec::new();

    let mut request = base(&h);
    request.framework = "nope".into();
    cases.push(("unknown framework", request));

    let mut request = base(&h);
    request.inputs.clear();
    cases.push(("missing audio", request));

    let mut request = base(&h);
    request.gpu = "V100".into();
    cases.push(("unknown gpu", request));

    let mut request = base(&h);
    request.params = json!({"epochs": 0}).as_object().cloned().unwrap_or_default();
    cases.push(("epochs out of range", request));

    let mut request = base(&h);
    request.params = json!({"bogus": 1}).as_object().cloned().unwrap_or_default();
    cases.push(("unknown parameter", request));

    let mut request = base(&h);
    request.steps = Some(vec!["bogus".into()]);
    cases.push(("unknown step", request));

    let mut request = base(&h);
    request.inputs = BTreeMap::from([("audio".to_owned(), InputSource::File(h.file("evil.sh")))]);
    cases.push(("not audio", request));

    let mut request = base(&h);
    request.inputs =
        BTreeMap::from([("audio".to_owned(), InputSource::File(h.dir.path().join("missing.wav")))]);
    cases.push(("file does not exist", request));

    let mut request = base(&h);
    request.inputs.insert("surprise".to_owned(), InputSource::File(h.file("x.wav")));
    cases.push(("unknown input", request));

    let mut request = base(&h);
    request.inputs = BTreeMap::from([("audio".to_owned(), InputSource::Voice("abc".into()))]);
    cases.push(("a voice where audio is expected", request));

    let mut request = base(&h);
    request.task = "infer".into();
    request.params = Map::new();
    request.inputs.clear();
    cases.push(("zero-shot without a reference clip", request));

    let mut request = base(&h);
    request.task = "infer".into();
    request.params = Map::new();
    request.inputs =
        BTreeMap::from([("voice".to_owned(), InputSource::Voice("nonexistent".into()))]);
    cases.push(("unknown voice", request));

    for (what, request) in cases {
        assert!(h.manager.create(request).is_err(), "{what} should be rejected");
    }
    assert!(h.manager.list().is_empty());
    assert!(h.fake.calls().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_voice_only_works_with_its_own_framework() {
    let h = harness();
    h.fake.set_lines(&[TRAIN_LINES, TRAIN_DONE]);
    let created = h.manager.create(h.train_request()).unwrap();
    let voice = finished(&h.manager, &created.id).await;

    let request = CreateJob {
        framework: "rvc".into(),
        task: "infer".into(),
        name: String::new(),
        gpu: "T4".into(),
        high_mem: false,
        keep_session: false,
        steps: None,
        params: Map::new(),
        inputs: BTreeMap::from([
            ("voice".to_owned(), InputSource::Voice(voice.id.clone())),
            ("source".to_owned(), InputSource::File(h.file("song.mp3"))),
        ]),
    };
    let error = h.manager.create(request).unwrap_err().to_string();
    assert!(error.contains("f5_tts voice"), "{error}");
}

#[tokio::test(flavor = "multi_thread")]
async fn events_serialize_for_the_ui() {
    let h = harness();
    h.fake.set_lines(&[TRAIN_LINES, TRAIN_DONE]);
    let created = h.manager.create(h.train_request()).unwrap();
    finished(&h.manager, &created.id).await;
    let events = h.events.lock().unwrap();
    let updated = events.iter().find(|e| matches!(e, JobEvent::Updated { .. })).unwrap();
    let value = serde_json::to_value(updated).unwrap();
    assert_eq!(value["type"], "updated");
    assert_eq!(value["job"]["voiceSlug"], "alex_s_voice");
    let log = events.iter().find(|e| matches!(e, JobEvent::Log { .. })).unwrap();
    let value: Value = serde_json::to_value(log).unwrap();
    assert_eq!(value["type"], "log");
    assert_eq!(value["jobId"], created.id);
    assert!(value["index"].is_u64());
}
