use anyhow::{bail, Context, Result};
use std::{env, net::SocketAddr, path::PathBuf, time::Duration};

pub struct Config {
    pub bind: SocketAddr,
    pub storage_root: PathBuf,
    pub tile_cache_dir: Option<PathBuf>,
    pub tile_cache_max_bytes: usize,
    pub max_open_snapshots: usize,
    pub snapshot_idle_ttl: Duration,
    pub http_workers: usize,
    pub index_workers: usize,
}

pub fn bind_address() -> Result<SocketAddr> {
    let value = match env::var("TILESERVER_BIND") {
        Ok(value) => value,
        Err(env::VarError::NotPresent) => "0.0.0.0:3100".into(),
        Err(error) => return Err(error).context("invalid TILESERVER_BIND"),
    };
    value.parse().context("invalid TILESERVER_BIND")
}

fn number(name: &str, default: usize, min: usize, max: usize) -> Result<usize> {
    match env::var(name) {
        Ok(text) => {
            let value = text
                .parse::<usize>()
                .with_context(|| format!("invalid {name}"))?;
            if !(min..=max).contains(&value) {
                bail!("{name} is outside {min}..={max}");
            }
            Ok(value)
        }
        Err(env::VarError::NotPresent) => Ok(default),
        Err(error) => Err(error).with_context(|| format!("invalid {name}")),
    }
}

impl Config {
    pub fn from_env() -> Result<Self> {
        let storage_root =
            PathBuf::from(env::var_os("STORAGE_ROOT").context("STORAGE_ROOT is required")?)
                .canonicalize()
                .context("invalid STORAGE_ROOT")?;
        if !storage_root.is_dir() {
            bail!("STORAGE_ROOT must be a directory");
        }
        let parallelism = std::thread::available_parallelism().map_or(1, usize::from);
        Ok(Self {
            bind: bind_address()?,
            storage_root,
            tile_cache_dir: env::var_os("TILE_CACHE_DIR")
                .filter(|value| !value.is_empty())
                .map(PathBuf::from),
            tile_cache_max_bytes: number(
                "TILE_CACHE_MAX_BYTES",
                1024 * 1024 * 1024,
                0,
                usize::MAX,
            )?,
            max_open_snapshots: number("MAX_OPEN_SNAPSHOTS", 8, 1, 1024)?,
            snapshot_idle_ttl: Duration::from_secs(number(
                "SNAPSHOT_IDLE_TTL_SECS",
                600,
                0,
                usize::MAX,
            )? as u64),
            http_workers: number("HTTP_WORKERS", parallelism.min(16), 1, 256)?,
            index_workers: number("INDEX_WORKERS", 2, 1, 64)?,
        })
    }
}
