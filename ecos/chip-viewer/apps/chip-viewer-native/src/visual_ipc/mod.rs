pub(crate) mod protocol;

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read};
use std::path::Path;

use protocol::{VisualIpcError, VisualIpcRequest, VisualIpcResponse};

pub(crate) struct VisualIpcPaths {
    pub(crate) command_dir: std::path::PathBuf,
    pub(crate) result_dir: std::path::PathBuf,
    pub(crate) capture_dir: Option<std::path::PathBuf>,
}

const MAX_COMMAND_BYTES: u64 = 256 * 1024;

pub(crate) enum QueuedCommand {
    Request(VisualIpcRequest),
    Rejected(VisualIpcResponse),
}

pub(crate) fn take_next_command(command_dir: &Path) -> io::Result<Option<QueuedCommand>> {
    let root = match command_dir.canonicalize() {
        Ok(root) => root,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let mut entries = fs::read_dir(&root)?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let id = name.strip_prefix("cmd-")?.strip_suffix(".json")?;
            // Directories are outside the file-drop protocol.
            (!entry.file_type().ok()?.is_dir()).then(|| (name.clone(), id.to_owned(), entry.path()))
        })
        .collect::<Vec<_>>();
    entries.sort_unstable_by(|left, right| left.0.cmp(&right.0));

    for (_, file_id, path) in entries {
        let result = read_request(&root, &path);
        match fs::remove_file(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        }
        match result {
            Ok(request) => return Ok(Some(QueuedCommand::Request(request))),
            Err(error) if valid_id(&file_id) => {
                return Ok(Some(QueuedCommand::Rejected(
                    VisualIpcResponse::from_result(file_id, Err(error)),
                )));
            }
            Err(error) => log::warn!(
                "Discarding invalid visual IPC file {path:?}: {}",
                error.message
            ),
        }
    }
    Ok(None)
}

fn read_request(root: &Path, path: &Path) -> Result<VisualIpcRequest, VisualIpcError> {
    let read_error = |err: io::Error| VisualIpcError::new("command_read_failed", err.to_string());
    let metadata = fs::symlink_metadata(path).map_err(read_error)?;
    if !metadata.is_file() || path.canonicalize().map_err(read_error)?.parent() != Some(root) {
        return Err(VisualIpcError::new(
            "invalid_command_path",
            "Expected a regular file in the command directory",
        ));
    }

    let too_large = || VisualIpcError::new("command_too_large", "Command exceeds 256 KiB");
    if metadata.len() > MAX_COMMAND_BYTES {
        return Err(too_large());
    }

    let mut bytes = Vec::new();
    File::open(path)
        .map_err(read_error)?
        .take(MAX_COMMAND_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(read_error)?;
    if bytes.len() as u64 > MAX_COMMAND_BYTES {
        return Err(too_large());
    }

    let request: VisualIpcRequest = serde_json::from_slice(&bytes)
        .map_err(|error| VisualIpcError::new("invalid_command", error.to_string()))?;
    if !valid_id(&request.id) {
        return Err(VisualIpcError::new(
            "invalid_command_id",
            "Command ID must be a safe filename component",
        ));
    }
    Ok(request)
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 200
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

pub(crate) fn write_response(result_dir: &Path, response: &VisualIpcResponse) -> io::Result<()> {
    if !valid_id(&response.id) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid visual IPC result ID",
        ));
    }
    fs::create_dir_all(result_dir)?;
    let path = result_dir
        .canonicalize()?
        .join(format!("res-{}.json", response.id));
    atomic_write(&path, |file| {
        serde_json::to_writer(file, response).map_err(io::Error::other)
    })
}

/// Publish a completed file in its destination directory. An existing temporary
/// path is left alone so concurrent writers cannot truncate each other's output.
pub(crate) fn atomic_write(
    path: &Path,
    write: impl FnOnce(&mut File) -> io::Result<()>,
) -> io::Result<()> {
    let mut temporary = path.as_os_str().to_owned();
    temporary.push(format!(".tmp.{}", std::process::id()));
    let temporary = std::path::PathBuf::from(temporary);
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)?;
    let result = write(&mut file);
    drop(file);
    let result = result.and_then(|()| fs::rename(&temporary, path));
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

#[cfg(test)]
pub(crate) mod test_support {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    pub(crate) struct TestDir(pub(crate) PathBuf);

    impl TestDir {
        pub(crate) fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            loop {
                let sequence = NEXT.fetch_add(1, Ordering::Relaxed);
                let path = std::env::temp_dir().join(format!(
                    "chip-viewer-visual-ipc-{}-{sequence}",
                    std::process::id()
                ));
                match std::fs::create_dir(&path) {
                    Ok(()) => return Self(path),
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                    Err(error) => panic!("Unable to create {path:?}: {error}"),
                }
            }
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use test_support::TestDir;

    #[test]
    fn consumes_sorted_commands_and_publishes_atomic_results() {
        let root = TestDir::new();
        let queue = root.0.join("commands");
        let results = root.0.join("results");
        fs::create_dir(&queue).unwrap();
        for id in ["02", "01"] {
            let path = queue.join(format!("cmd-{id}.json"));
            atomic_write(&path, |file| {
                serde_json::to_writer(file, &json!({"id": id, "command": {"cmd": "ping"}}))
                    .map_err(io::Error::other)
            })
            .unwrap();
        }
        fs::write(queue.join("cmd-00.json.tmp"), "partial").unwrap();
        for id in ["01", "02"] {
            let Some(QueuedCommand::Request(request)) = take_next_command(&queue).unwrap() else {
                panic!("Missing request")
            };
            assert_eq!(request.id, id);
            assert!(!queue.join(format!("cmd-{id}.json")).exists());
            let response = VisualIpcResponse::from_result(request.id, Ok(json!({"pong":true})));
            write_response(&results, &response).unwrap();
            let bytes = fs::read(results.join(format!("res-{id}.json"))).unwrap();
            assert_eq!(
                serde_json::from_slice::<VisualIpcResponse>(&bytes).unwrap(),
                response
            );
        }
        assert!(take_next_command(&queue).unwrap().is_none());
        assert_eq!(fs::read_dir(results).unwrap().count(), 2);
    }

    #[test]
    fn oversized_malformed_and_unsafe_requests_are_removed_with_errors() {
        let root = TestDir::new();
        let path = root.0.join("cmd-local.json");
        for (body, code) in [
            (
                vec![b' '; MAX_COMMAND_BYTES as usize + 1],
                "command_too_large",
            ),
            (b"{".to_vec(), "invalid_command"),
            (
                br#"{"id":"../outside","command":{"cmd":"ping"}}"#.to_vec(),
                "invalid_command_id",
            ),
        ] {
            fs::write(&path, body).unwrap();
            let Some(QueuedCommand::Rejected(response)) = take_next_command(&root.0).unwrap()
            else {
                panic!("Missing error")
            };
            assert_eq!(response.id, "local");
            assert_eq!(response.error.unwrap().code, code);
            assert!(!path.exists());
        }
    }

    #[cfg(unix)]
    #[test]
    fn symlink_command_is_rejected_without_reading_or_removing_target() {
        let queue = TestDir::new();
        let outside = TestDir::new();
        let target = outside.0.join("request.json");
        fs::write(&target, br#"{"id":"outside","command":{"cmd":"ping"}}"#).unwrap();
        let link = queue.0.join("cmd-link.json");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        let Some(QueuedCommand::Rejected(response)) = take_next_command(&queue.0).unwrap() else {
            panic!("Missing error")
        };
        assert_eq!(response.error.unwrap().code, "invalid_command_path");
        assert!(target.exists());
        assert!(link.symlink_metadata().is_err());
    }
}
