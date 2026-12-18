use super::*;
use crate::app::UiTheme;
use crate::ipc::protocol::{Selection, State, StudioCommand, ViewerMode};
use serde_json::json;
use std::net::TcpListener;

fn loopback_listener() -> TcpListener {
    TcpListener::bind("127.0.0.1:0").expect("bind loopback IPC test listener")
}

#[test]
fn loopback_hello_wakeup_bad_lines_and_clean_close() {
    let listener = loopback_listener();
    let (wake, woken) = mpsc::channel();
    let client = Client::start(
        listener.local_addr().unwrap().port(),
        ViewerEvent::hello(
            "session".into(),
            ViewerMode::Edit,
            UiTheme::Light,
            Some("macro"),
        ),
        Arc::new(move || {
            let _ = wake.send(());
        }),
    )
    .unwrap();
    let (mut peer, _) = listener.accept().unwrap();
    peer.set_read_timeout(Some(IO_TIMEOUT)).unwrap();
    let mut events = BufReader::new(peer.try_clone().unwrap()).lines();
    let mut event =
        || serde_json::from_str::<ViewerEvent>(&events.next().unwrap().unwrap()).unwrap();
    assert_eq!(
        event(),
        ViewerEvent::hello(
            "session".into(),
            ViewerMode::Edit,
            UiTheme::Light,
            Some("macro")
        )
    );

    peer.write_all(
        b"not json\n{\"type\":\"set_theme\",\"theme\":\"invalid\",\"request_id\":\"bad\"}\n",
    )
    .unwrap();
    writeln!(
        peer,
        "{}",
        json!({"type":"raise_window","request_id":"good"})
    )
    .unwrap();
    woken.recv_timeout(IO_TIMEOUT).unwrap();
    assert_eq!(
        client.try_command().unwrap(),
        Command {
            request_id: Some("good".into()),
            action: StudioCommand::RaiseWindow,
        }
    );
    assert!(
        matches!(event(), ViewerEvent::CommandAck { ref request_id, ok: false, error: Some(_)} if request_id == "bad")
    );
    assert!(client.send(ViewerEvent::ack("good".into(), Ok(()))));
    assert_eq!(event(), ViewerEvent::ack("good".into(), Ok(())));
    for _ in 0..COMMAND_CAPACITY {
        writeln!(peer, "{}", json!({"type":"raise_window"})).unwrap();
    }
    writeln!(
        peer,
        "{}",
        json!({"type":"raise_window","request_id":"full"})
    )
    .unwrap();
    assert_eq!(
        event(),
        ViewerEvent::ack("full".into(), Err("viewer command queue is full".into()))
    );

    client.close();
    assert_eq!(event(), ViewerEvent::Closing);
    assert!(events.next().is_none());
}

#[test]
fn peer_disconnect_wakes_the_viewer_and_closes_command_queue() {
    let listener = loopback_listener();
    let (wake, woken) = mpsc::channel();
    let client = Client::start(
        listener.local_addr().unwrap().port(),
        ViewerEvent::hello(String::new(), ViewerMode::View, UiTheme::Dark, None),
        Arc::new(move || {
            let _ = wake.send(());
        }),
    )
    .unwrap();
    let (peer, _) = listener.accept().unwrap();
    peer.set_read_timeout(Some(IO_TIMEOUT)).unwrap();
    let mut line = String::new();
    BufReader::new(&peer).read_line(&mut line).unwrap();
    drop(peer);
    woken.recv_timeout(IO_TIMEOUT).unwrap();
    assert!(matches!(
        client.try_command(),
        Err(mpsc::TryRecvError::Disconnected)
    ));
}

#[test]
fn framing_accepts_the_limit_and_discards_unterminated_input() {
    let mut input = vec![b'x'; MAX_IPC_LINE_BYTES];
    input.extend_from_slice(b"\npartial");
    let mut reader = BufReader::new(input.as_slice());
    let mut line = Vec::new();
    assert_eq!(read_line(&mut reader, &mut line).unwrap(), Line::Complete);
    assert_eq!(line.len(), MAX_IPC_LINE_BYTES);
    assert_eq!(read_line(&mut reader, &mut line).unwrap(), Line::End);
    let oversized = vec![b'x'; MAX_IPC_LINE_BYTES + 1];
    let mut reader = BufReader::new(oversized.as_slice());
    assert_eq!(read_line(&mut reader, &mut line).unwrap(), Line::Oversized);
}

#[test]
fn failed_connection_closes_the_command_queue() {
    let (wake, woken) = mpsc::channel();
    let client = Client::start(
        0,
        ViewerEvent::hello(String::new(), ViewerMode::View, UiTheme::Dark, None),
        Arc::new(move || {
            let _ = wake.send(());
        }),
    )
    .unwrap();
    woken
        .recv_timeout(IO_TIMEOUT + Duration::from_secs(1))
        .unwrap();
    assert!(matches!(
        client.try_command(),
        Err(mpsc::TryRecvError::Disconnected)
    ));
}

#[test]
fn terminal_ack_follows_latest_coalesced_state_and_selection() {
    let (client, _, outgoing) = Client::test_channels();
    let status = |epoch| {
        ViewerEvent::StateChanged(State {
            edit_domain: None,
            step: None,
            manifest_path: None,
            mode: ViewerMode::View,
            theme: UiTheme::Dark,
            dirty: false,
            busy: false,
            snapshot_updating: false,
            snapshot_epoch: epoch,
            revision: 0,
        })
    };
    let selection = |id| {
        ViewerEvent::SelectionChanged(Selection {
            shape_id: Some(id),
            ..Selection::default()
        })
    };
    for id in 1..=1000 {
        assert!(client.send(status(id)));
        assert!(client.send(selection(id)));
    }
    let ack = || ViewerEvent::ack("must-deliver".into(), Ok(()));
    assert!(client.send(ack()));
    for expected in [status(1000), selection(1000), ack()] {
        assert_eq!(outgoing.recv_timeout(Duration::ZERO), Ok(expected));
    }
    assert_eq!(
        outgoing.recv_timeout(Duration::ZERO),
        Err(mpsc::RecvTimeoutError::Timeout)
    );
}

#[test]
fn loopback_control_overflow_closes_the_peer_with_eof() {
    let listener = loopback_listener();
    let stream = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    let (mut peer, _) = listener.accept().unwrap();
    peer.set_read_timeout(Some(IO_TIMEOUT)).unwrap();
    let (client, _, outgoing) = Client::test_channels();
    assert!(outgoing.attach(stream));
    // Hold the writer back to make terminal queue saturation deterministic.
    for i in 0..CONTROL_CAPACITY {
        assert!(client.send(ViewerEvent::ack(i.to_string(), Ok(()))));
    }
    assert!(!client.send(ViewerEvent::ack("overflow".into(), Ok(()))));
    assert_eq!(
        outgoing.recv_timeout(Duration::ZERO),
        Err(mpsc::RecvTimeoutError::Disconnected)
    );
    assert_eq!(
        BufReader::new(&mut peer)
            .read_line(&mut String::new())
            .unwrap(),
        0
    );
}

#[test]
fn close_waits_for_writer_completion() {
    use std::sync::atomic::{AtomicBool, Ordering};

    let (mut client, _, outgoing) = Client::test_channels();
    let (done, finished) = mpsc::channel();
    client.finished = Some(finished);
    let flushed = Arc::new(AtomicBool::new(false));
    let writer_flushed = Arc::clone(&flushed);
    let writer = thread::spawn(move || {
        assert_eq!(outgoing.recv_timeout(IO_TIMEOUT), Ok(ViewerEvent::Closing));
        thread::sleep(Duration::from_millis(30));
        writer_flushed.store(true, Ordering::Release);
        done.send(()).unwrap();
    });
    client.close();
    assert!(flushed.load(Ordering::Acquire));
    writer.join().unwrap();
}

#[test]
fn disconnected_client_drops_commands_queued_before_disconnect() {
    let (client, incoming, outgoing) = Client::test_channels();
    incoming
        .send(Command {
            request_id: Some("late".into()),
            action: StudioCommand::ClearSnapshotUpdating,
        })
        .unwrap();
    outgoing.abort();
    assert_eq!(client.try_command(), Err(mpsc::TryRecvError::Disconnected));
}
