use std::collections::VecDeque;
use std::io::{self, BufRead, BufReader, Write};
use std::net::{Ipv4Addr, Shutdown, TcpStream};
use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::Duration;
#[cfg(test)]
use std::time::Instant;

use super::protocol::{Command, ViewerEvent};

pub(crate) const MAX_IPC_LINE_BYTES: usize = 4 * 1024 * 1024;
const IO_TIMEOUT: Duration = Duration::from_secs(2);
const COMMAND_CAPACITY: usize = 32;
const CONTROL_CAPACITY: usize = 128;
const CLOSE_TIMEOUT: Duration = Duration::from_millis(400);
type Wake = Arc<dyn Fn() + Send + Sync>;

pub(crate) struct Client {
    commands: Receiver<Command>,
    outbound: Arc<Outbound>,
    finished: Option<Receiver<()>>,
}

impl Client {
    pub(crate) fn start(port: u16, hello: ViewerEvent, wake: Wake) -> Option<Self> {
        let outbound = Arc::new(Outbound::default());
        let queue = Arc::clone(&outbound);
        let (incoming, commands) = mpsc::sync_channel(COMMAND_CAPACITY);
        let (done, finished) = mpsc::channel();
        if let Err(err) = thread::Builder::new()
            .name("chip-viewer-ipc-writer".into())
            .spawn(move || {
                if let Err(err) = run_connection(port, hello, &queue, incoming, Arc::clone(&wake)) {
                    log::warn!("Studio IPC disconnected: {err}");
                }
                queue.abort();
                let _ = done.send(());
                wake();
            })
        {
            log::warn!("Could not start Studio IPC: {err}");
            return None;
        }
        Some(Self {
            commands,
            outbound,
            finished: Some(finished),
        })
    }

    #[cfg(test)]
    pub(crate) fn test_channels() -> (Self, SyncSender<Command>, Arc<Outbound>) {
        let outbound = Arc::new(Outbound::default());
        let (incoming, commands) = mpsc::sync_channel(COMMAND_CAPACITY);
        (
            Self {
                commands,
                outbound: Arc::clone(&outbound),
                finished: None,
            },
            incoming,
            outbound,
        )
    }

    pub(crate) fn try_command(&self) -> Result<Command, mpsc::TryRecvError> {
        // The peer can disappear while already parsed commands remain queued.
        if self.outbound.state.lock().unwrap().stopped {
            return Err(mpsc::TryRecvError::Disconnected);
        }
        self.commands.try_recv()
    }

    pub(crate) fn send(&self, event: ViewerEvent) -> bool {
        self.outbound.send(event)
    }

    pub(crate) fn close(mut self) {
        self.outbound.seal();
        if let Some(finished) = self.finished.take() {
            if finished.recv_timeout(CLOSE_TIMEOUT).is_err() {
                self.outbound.abort();
                log::warn!("Studio IPC writer stopped without confirming shutdown");
            }
        }
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        if self.finished.is_some() {
            self.outbound.abort();
        }
    }
}

#[derive(Default)]
pub(crate) struct Outbound {
    state: Mutex<OutboundState>,
    ready: Condvar,
}

#[derive(Default)]
struct OutboundState {
    control: VecDeque<ViewerEvent>,
    selection: Option<ViewerEvent>,
    status: Option<ViewerEvent>,
    socket: Option<TcpStream>,
    closing: bool,
    stopped: bool,
}

impl OutboundState {
    fn abort(&mut self) {
        self.stopped = true;
        if let Some(socket) = self.socket.take() {
            let _ = socket.shutdown(Shutdown::Both);
        }
    }

    fn next(&mut self) -> Option<ViewerEvent> {
        if self.stopped {
            return None;
        }
        if let Some(event) = self.control.pop_front() {
            Some(event)
        } else if self.closing {
            self.stopped = true;
            Some(ViewerEvent::Closing)
        } else {
            self.selection.take().or_else(|| self.status.take())
        }
    }
}

impl Outbound {
    fn attach(&self, socket: TcpStream) -> bool {
        let mut state = self.state.lock().unwrap();
        if state.stopped {
            return false;
        }
        state.socket = Some(socket);
        true
    }

    pub(crate) fn send(&self, event: ViewerEvent) -> bool {
        let mut state = self.state.lock().unwrap();
        if state.stopped || state.closing {
            // Closing already guarantees EOF for any requests still outstanding.
            return false;
        }
        match event {
            ViewerEvent::SelectionChanged(_) => state.selection = Some(event),
            ViewerEvent::StateChanged(_) => state.status = Some(event),
            ViewerEvent::Closing => state.closing = true,
            ViewerEvent::Hello { .. }
            | ViewerEvent::CommandAck { .. }
            | ViewerEvent::ResumeFlow { .. } => {
                // A successful mutation must be observable before its acknowledgement.
                let required = 1
                    + usize::from(state.selection.is_some())
                    + usize::from(state.status.is_some());
                if state.control.len() + required > CONTROL_CAPACITY {
                    log::warn!("Studio IPC control queue is full; closing the connection");
                    state.abort();
                    self.ready.notify_one();
                    return false;
                }
                if let Some(event) = state.status.take() {
                    state.control.push_back(event);
                }
                if let Some(event) = state.selection.take() {
                    state.control.push_back(event);
                }
                state.control.push_back(event);
            }
        }
        self.ready.notify_one();
        true
    }

    fn seal(&self) {
        self.send(ViewerEvent::Closing);
    }

    fn abort(&self) {
        self.state.lock().unwrap().abort();
        self.ready.notify_one();
    }

    fn recv(&self) -> Option<ViewerEvent> {
        let mut state = self.state.lock().unwrap();
        loop {
            if let Some(event) = state.next() {
                return Some(event);
            }
            if state.stopped {
                return None;
            }
            state = self.ready.wait(state).unwrap();
        }
    }

    #[cfg(test)]
    pub(crate) fn recv_timeout(
        &self,
        timeout: Duration,
    ) -> Result<ViewerEvent, mpsc::RecvTimeoutError> {
        let deadline = Instant::now() + timeout;
        let mut state = self.state.lock().unwrap();
        loop {
            if let Some(event) = state.next() {
                return Ok(event);
            }
            if state.stopped {
                return Err(mpsc::RecvTimeoutError::Disconnected);
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(mpsc::RecvTimeoutError::Timeout);
            }
            state = self.ready.wait_timeout(state, remaining).unwrap().0;
        }
    }
}

fn run_connection(
    port: u16,
    hello: ViewerEvent,
    outbound: &Arc<Outbound>,
    incoming: SyncSender<Command>,
    wake: Wake,
) -> io::Result<()> {
    let mut writer = TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, port).into(), IO_TIMEOUT)?;
    writer.set_write_timeout(Some(IO_TIMEOUT))?;
    writer.set_nodelay(true)?;
    if !outbound.attach(writer.try_clone()?) {
        return Ok(());
    }
    write_event(&mut writer, &hello)?;

    start_reader(writer.try_clone()?, incoming, wake, Arc::clone(outbound))?;
    while let Some(event) = outbound.recv() {
        write_event(&mut writer, &event)?;
        if event == ViewerEvent::Closing {
            writer.flush()?;
            break;
        }
    }
    Ok(())
}

fn start_reader(
    stream: TcpStream,
    incoming: SyncSender<Command>,
    wake: Wake,
    outbound: Arc<Outbound>,
) -> io::Result<()> {
    thread::Builder::new()
        .name("chip-viewer-ipc-reader".into())
        .spawn(move || {
            let mut reader = BufReader::new(stream);
            let mut line = Vec::new();
            loop {
                let rejection = match read_line(&mut reader, &mut line) {
                    Ok(Line::End) => break,
                    Ok(Line::Oversized) => {
                        log::warn!("Closing Studio IPC after an oversized command");
                        break;
                    }
                    Ok(Line::Complete) => match serde_json::from_slice::<Command>(&line) {
                        Ok(command) => match incoming.try_send(command) {
                            Ok(()) => {
                                wake();
                                None
                            }
                            Err(TrySendError::Full(command)) => command
                                .request_id
                                .map(|id| (id, "viewer command queue is full")),
                            Err(TrySendError::Disconnected(_)) => {
                                drop(incoming);
                                wake();
                                return;
                            }
                        },
                        Err(err) => {
                            log::warn!("Ignoring malformed Studio IPC message: {err}");
                            serde_json::from_slice::<RequestEnvelope>(&line)
                                .ok()
                                .and_then(|envelope| envelope.request_id)
                                .map(|id| (id, "invalid Studio command"))
                        }
                    },
                    Err(err) => {
                        log::warn!("Studio IPC read stopped: {err}");
                        break;
                    }
                };
                if let Some((id, error)) = rejection {
                    if !outbound.send(ViewerEvent::ack(id, Err(error.into()))) {
                        // A full queue already aborted the socket. If sealed, leave
                        // the writer to flush Closing before it shuts down.
                        drop(incoming);
                        wake();
                        return;
                    }
                }
            }
            outbound.abort();
            drop(incoming);
            wake();
        })?;
    Ok(())
}

#[derive(serde::Deserialize)]
struct RequestEnvelope {
    request_id: Option<String>,
}

fn write_event(writer: &mut TcpStream, event: &ViewerEvent) -> io::Result<()> {
    let mut line = serde_json::to_vec(event)?;
    line.push(b'\n');
    writer.write_all(&line)
}

#[derive(Debug, PartialEq, Eq)]
enum Line {
    Complete,
    Oversized,
    End,
}

fn read_line(reader: &mut impl BufRead, line: &mut Vec<u8>) -> io::Result<Line> {
    line.clear();
    loop {
        let buffer = match reader.fill_buf() {
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            buffer => buffer?,
        };
        if buffer.is_empty() {
            return Ok(Line::End);
        }
        let newline = buffer.iter().position(|&byte| byte == b'\n');
        let bytes = newline.unwrap_or(buffer.len());
        if bytes > MAX_IPC_LINE_BYTES - line.len() {
            return Ok(Line::Oversized);
        }
        line.extend_from_slice(&buffer[..bytes]);
        reader.consume(bytes + usize::from(newline.is_some()));
        if newline.is_some() {
            return Ok(Line::Complete);
        }
    }
}

#[cfg(test)]
#[path = "client_tests.rs"]
mod tests;
