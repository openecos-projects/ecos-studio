use anyhow::{bail, Context, Result};
use chip_viewer_tileserver::{
    config::{self, Config},
    http::{self, App},
};
use std::{
    io::{Read, Write},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

static SHUTDOWN: AtomicBool = AtomicBool::new(false);

#[cfg(unix)]
fn install_signal_handlers() -> Result<()> {
    use std::ffi::c_int;
    extern "C" {
        fn signal(number: c_int, handler: extern "C" fn(c_int)) -> usize;
    }
    extern "C" fn stop(_: c_int) {
        SHUTDOWN.store(true, Ordering::Relaxed);
    }
    // The signal handler only stores a lock-free atomic and returns.
    for number in [2, 15] {
        if unsafe { signal(number, stop) } == usize::MAX {
            return Err(std::io::Error::last_os_error()).context("install signal handler");
        }
    }
    Ok(())
}

#[cfg(not(unix))]
fn install_signal_handlers() -> Result<()> {
    Ok(())
}

fn healthcheck() -> Result<()> {
    let mut address = config::bind_address()?;
    if address.ip().is_unspecified() {
        address.set_ip(match address.ip() {
            IpAddr::V4(_) => Ipv4Addr::LOCALHOST.into(),
            IpAddr::V6(_) => Ipv6Addr::LOCALHOST.into(),
        });
    }
    let timeout = Some(Duration::from_secs(2));
    let mut socket = TcpStream::connect_timeout(&address, Duration::from_secs(2))?;
    socket.set_read_timeout(timeout)?;
    socket.set_write_timeout(timeout)?;
    write!(
        socket,
        "GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"
    )?;
    let mut status = [0u8; 15];
    socket.read_exact(&mut status)?;
    if &status != b"HTTP/1.1 200 OK" {
        bail!("tile server health check failed");
    }
    Ok(())
}

fn main() -> Result<()> {
    let mut args = std::env::args_os().skip(1);
    if let Some(arg) = args.next() {
        if arg == "--healthcheck" && args.next().is_none() {
            return healthcheck();
        }
        bail!("usage: chip-viewer-tileserver [--healthcheck]");
    }
    install_signal_handlers()?;
    let config = Config::from_env()?;
    let app = Arc::new(App::new(&config)?);
    let listener = TcpListener::bind(config.bind).context("bind tile server")?;
    eprintln!(
        "chip-viewer-tileserver listening on {}",
        listener.local_addr()?
    );
    http::serve(listener, app, config.http_workers, &SHUTDOWN)?;
    Ok(())
}
