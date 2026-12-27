use crate::adblock;
use serde::{Deserialize, Serialize};
use std::collections::hash_map::RandomState;
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::hash::{BuildHasher, Hasher};
use std::io::{BufRead, BufReader, ErrorKind, Read, Seek, SeekFrom, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{
    webview::NewWindowResponse, AppHandle, Emitter, Manager, Theme, Url, WebviewUrl,
    WebviewWindowBuilder,
};
use tauri_plugin_http::reqwest;

pub const OFFLINE_CAPTURE_WINDOW_LABEL: &str = "offline_capture";
const MAX_CONCURRENT_DOWNLOADS: usize = 2;
const STREAM_CHUNK_SIZE: usize = 64 * 1024;
const MAX_CAPTURE_BODY_BYTES: usize = 32 * 1024;
const MAX_POSTER_BYTES: usize = 10 * 1024 * 1024;
const PROGRESS_PREFIX: &str = "CS_PROG|";

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(target_os = "macos")]
const UA_DESKTOP_SAFARI_MACOS: &str =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15";

const TRANSPARENT_GIF_1X1: &[u8] = &[
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00,
    0xff, 0xff, 0xff, 0x21, 0xf9, 0x04, 0x01, 0x00, 0x00, 0x00, 0x00, 0x2c, 0x00, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00, 0x3b,
];

static TOKEN_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineDepsInfo {
    pub yt_dlp_path: Option<String>,
    pub ffmpeg_path: Option<String>,
    pub has_yt_dlp: bool,
    pub has_ffmpeg: bool,
    pub ready: bool,
    pub platform: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CapturedStreamPayload {
    url: String,
    #[serde(default)]
    referer: Option<String>,
    #[serde(default)]
    origin: Option<String>,
    #[serde(default)]
    user_agent: Option<String>,
    #[serde(default)]
    content_type: Option<String>,
    #[serde(default)]
    page_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedStreamEvent {
    pub url: String,
    pub stream_type: String,
    pub priority: u8,
    pub host: String,
    pub referer: Option<String>,
    pub origin: Option<String>,
    pub user_agent: Option<String>,
    pub content_type: Option<String>,
    pub page_url: Option<String>,
    pub detected_at: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineDownloadRequest {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tmdb_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kinopoisk_id: Option<i64>,
    pub media_type: String,
    pub title: String,
    #[serde(default)]
    pub original_title: Option<String>,
    #[serde(default)]
    pub year: Option<u16>,
    #[serde(default)]
    pub overview: Option<String>,
    #[serde(default)]
    pub poster_url: Option<String>,
    #[serde(default)]
    pub season: Option<u32>,
    #[serde(default)]
    pub episode: Option<u32>,
    #[serde(default)]
    pub episode_title: Option<String>,
    #[serde(default)]
    pub quality_label: Option<String>,
    pub stream_url: String,
    #[serde(default)]
    pub referer: Option<String>,
    #[serde(default)]
    pub origin: Option<String>,
    #[serde(default)]
    pub user_agent: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineMediaItem {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tmdb_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kinopoisk_id: Option<i64>,
    pub media_type: String,
    pub title: String,
    #[serde(default)]
    pub original_title: Option<String>,
    #[serde(default)]
    pub year: Option<u16>,
    #[serde(default)]
    pub overview: Option<String>,
    #[serde(default)]
    pub season: Option<u32>,
    #[serde(default)]
    pub episode: Option<u32>,
    #[serde(default)]
    pub episode_title: Option<String>,
    #[serde(default)]
    pub quality_label: Option<String>,
    pub file_name: String,
    #[serde(default)]
    pub poster_file_name: Option<String>,
    pub file_size_bytes: u64,
    #[serde(default)]
    pub duration_sec: Option<f64>,
    #[serde(default)]
    pub position_sec: f64,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineActiveDownload {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tmdb_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kinopoisk_id: Option<i64>,
    pub media_type: String,
    pub title: String,
    pub year: Option<u16>,
    pub season: Option<u32>,
    pub episode: Option<u32>,
    pub episode_title: Option<String>,
    pub poster_file_name: Option<String>,
    pub status: String,
    pub percent: f64,
    pub speed: Option<String>,
    pub eta: Option<String>,
    pub downloaded_bytes: u64,
    pub error: Option<String>,
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineProgressEvent {
    pub id: String,
    pub percent: f64,
    pub speed: Option<String>,
    pub eta: Option<String>,
    pub downloaded_bytes: u64,
    pub status: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineLibrarySnapshot {
    pub base_url: String,
    pub items: Vec<OfflineMediaItem>,
    pub active_downloads: Vec<OfflineActiveDownload>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct OfflineManifestFile {
    version: u32,
    items: Vec<OfflineMediaItem>,
}

struct RunningOfflineServer {
    port: u16,
    token: String,
    stop: Arc<AtomicBool>,
}

struct QueuedDownloadJob {
    id: String,
    request: OfflineDownloadRequest,
    poster_file_name: Option<String>,
    created_at: u64,
}

#[derive(Default)]
struct DownloadQueueState {
    pending: VecDeque<QueuedDownloadJob>,
    active_ids: HashSet<String>,
    running_children: HashMap<String, Arc<Mutex<Option<Child>>>>,
    cancelled_ids: HashSet<String>,
    active_records: HashMap<String, OfflineActiveDownload>,
}

#[derive(Default)]
pub struct OfflineState {
    server: Mutex<Option<RunningOfflineServer>>,
    seen_streams: Arc<Mutex<HashSet<String>>>,
    queue: Arc<Mutex<DownloadQueueState>>,
    manifest_lock: Arc<Mutex<()>>,
}

struct OfflinePaths {
    videos_dir: PathBuf,
    posters_dir: PathBuf,
    manifest_path: PathBuf,
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn generate_session_token() -> String {
    let seq = TOKEN_COUNTER.fetch_add(1, Ordering::Relaxed);
    let ts = now_unix_ms();
    let pid = std::process::id();

    let mut hasher_a = RandomState::new().build_hasher();
    hasher_a.write_u64(ts);
    hasher_a.write_u64(seq);
    hasher_a.write_u32(pid);
    let part_a = hasher_a.finish();

    let mut hasher_b = RandomState::new().build_hasher();
    hasher_b.write_u64(part_a ^ 0x9e37_79b9_7f4a_7c15);
    hasher_b.write_u64(ts.rotate_left(17));
    hasher_b.write_u64(seq.wrapping_mul(31));
    let part_b = hasher_b.finish();

    format!("{:016x}{:016x}", part_a, part_b)
}

fn desktop_platform_id() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "windows"
    }
    #[cfg(target_os = "macos")]
    {
        "macos"
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        "linux"
    }
}

pub fn is_valid_offline_id(id: &str) -> bool {
    let len = id.len();
    (1..=80).contains(&len)
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn sanitize_header_value(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    let cleaned: String = trimmed
        .chars()
        .filter(|&c| c != '\r' && c != '\n' && c != '\0')
        .take(2048)
        .collect();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn resolve_offline_paths(app: &AppHandle) -> Result<OfflinePaths, String> {
    let base_dir = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("Не удалось получить каталог данных CineScope: {}", err))?;
    let root_dir = base_dir.join("offline");
    let videos_dir = root_dir.join("videos");
    let posters_dir = root_dir.join("posters");
    let manifest_path = root_dir.join("offline-library.json");

    fs::create_dir_all(&videos_dir)
        .map_err(|err| format!("Не удалось создать каталог офлайн-видео: {}", err))?;
    fs::create_dir_all(&posters_dir)
        .map_err(|err| format!("Не удалось создать каталог офлайн-постеров: {}", err))?;

    Ok(OfflinePaths {
        videos_dir,
        posters_dir,
        manifest_path,
    })
}

const MANIFEST_VERSION: u32 = 3;
static MANIFEST_WRITE_ID: AtomicU64 = AtomicU64::new(0);

fn manifest_snapshot(path: &Path, version: u32) -> Result<Option<(Vec<u8>, OfflineManifestFile)>, String> {
    let raw = match fs::read(path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("Не удалось прочитать офлайн-манифест: {err}")),
    };
    let value: serde_json::Value = serde_json::from_slice(&raw)
        .map_err(|_| "Офлайн-манифест повреждён.".to_string())?;
    if value.get("version").and_then(serde_json::Value::as_u64) != Some(u64::from(version)) {
        return Err("Неподдерживаемая версия офлайн-манифеста.".to_string());
    }
    let manifest: OfflineManifestFile = serde_json::from_value(value)
        .map_err(|_| "Некорректные записи офлайн-манифеста.".to_string())?;
    if manifest.items.iter().any(|item| !valid_title_ref(item.tmdb_id, item.kinopoisk_id)) {
        return Err("Некорректная привязка тайтла в офлайн-манифесте.".to_string());
    }
    Ok(Some((raw, manifest)))
}

fn valid_title_ref(tmdb: Option<i64>, kinopoisk: Option<i64>) -> bool {
    match (tmdb, kinopoisk) {
        (Some(_), None) => true,
        (None, Some(id)) => (1..=17_000_000).contains(&id),
        _ => false,
    }
}

fn rename_manifest_with_retry(tmp: &Path, path: &Path) -> std::io::Result<()> {
    #[cfg(target_os = "windows")]
    {
        let mut delay_ms = 25u64;
        for attempt in 0..4 {
            match fs::rename(tmp, path) {
                Ok(()) => return Ok(()),
                Err(err)
                    if attempt < 3
                        && (err.kind() == ErrorKind::PermissionDenied
                            || matches!(err.raw_os_error(), Some(5 | 32))) =>
                {
                    thread::sleep(Duration::from_millis(delay_ms));
                    delay_ms *= 2;
                }
                Err(err) => return Err(err),
            }
        }
        unreachable!("rename retry loop returns on final attempt")
    }
    #[cfg(not(target_os = "windows"))]
    {
        fs::rename(tmp, path)
    }
}

fn publish_manifest(path: &Path, raw: &[u8]) -> Result<(), String> {
    let serial = MANIFEST_WRITE_ID.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("{}.{}.{serial}.tmp", std::process::id(), now_unix_ms()));
    let mut file = File::options().write(true).create_new(true).open(&tmp)
        .map_err(|err| format!("Не удалось создать временный офлайн-манифест: {err}"))?;
    let written = file.write_all(raw).and_then(|_| file.sync_all());
    drop(file);
    let result = written.and_then(|_| {
        if fs::read(&tmp)? != raw {
            return Err(std::io::Error::new(ErrorKind::InvalidData, "manifest verification failed"));
        }
        // A failed replacement leaves the previous destination in place.
        rename_manifest_with_retry(&tmp, path)
    });
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result.map_err(|err| format!("Не удалось сохранить офлайн-манифест: {err}"))
}

fn writable_manifest_locked(path: &Path) -> Result<OfflineManifestFile, String> {
    let current = path.with_extension("v3.json");
    if let Some((_, manifest)) = manifest_snapshot(&current, MANIFEST_VERSION)? {
        return Ok(manifest);
    }
    if manifest_snapshot(&path.with_extension("v3.backup.json"), MANIFEST_VERSION)?.is_some() {
        return Err("Доступна резервная копия офлайн-манифеста. Запись приостановлена.".to_string());
    }
    if let Some((_, mut previous)) = manifest_snapshot(&path.with_extension("v2.json"), 2)? {
        previous.version = MANIFEST_VERSION;
        write_manifest_locked(path, &previous)?;
        return Ok(previous);
    }
    if manifest_snapshot(&path.with_extension("v2.backup.json"), 2)?.is_some() {
        return Err("Доступна резервная копия формата v2. Запись приостановлена.".to_string());
    }
    let original = path.with_extension("v1.backup.json");
    let backup = manifest_snapshot(&original, 1)?;
    let mut manifest = match manifest_snapshot(path, 1)? {
        Some((raw, manifest)) => {
            if backup.is_none() {
                publish_manifest(&original, &raw)?;
            }
            manifest
        }
        None if backup.is_some() => {
            return Err("Доступна исходная копия офлайн-манифеста. Запись приостановлена.".to_string());
        }
        None => OfflineManifestFile { version: MANIFEST_VERSION, items: Vec::new() },
    };
    manifest.version = MANIFEST_VERSION;
    write_manifest_locked(path, &manifest)?;
    Ok(manifest)
}

fn read_manifest_locked(path: &Path) -> Result<OfflineManifestFile, String> {
    match writable_manifest_locked(path) {
        Ok(manifest) => Ok(manifest),
        Err(error) => {
            for (candidate, version) in [
                (path.with_extension("v3.backup.json"), MANIFEST_VERSION),
                (path.with_extension("v2.json"), 2),
                (path.with_extension("v2.backup.json"), 2),
                (path.to_path_buf(), 1),
                (path.with_extension("v1.backup.json"), 1),
            ] {
                if let Ok(Some((_, manifest))) = manifest_snapshot(&candidate, version) {
                    return Ok(manifest);
                }
            }
            Err(error)
        }
    }
}

fn write_manifest_locked(path: &Path, manifest: &OfflineManifestFile) -> Result<(), String> {
    let current = path.with_extension("v3.json");
    let serialized = serde_json::to_vec_pretty(manifest)
        .map_err(|err| format!("Не удалось сериализовать офлайн-библиотеку: {err}"))?;
    if let Some((raw, _)) = manifest_snapshot(&current, MANIFEST_VERSION)? {
        if raw == serialized {
            return Ok(());
        }
        publish_manifest(&path.with_extension("v3.backup.json"), &raw)?;
    }
    publish_manifest(&current, &serialized)
}

fn find_binary_path(name: &str) -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    let file_name = format!("{}.exe", name);
    #[cfg(not(target_os = "windows"))]
    let file_name = name.to_string();

    // 1. Рядом с бинарником приложения (binaries/ — важно для Windows portable)
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let bundled = exe_dir.join("binaries").join(&file_name);
            if bundled.is_file() {
                return Some(bundled);
            }
            let sibling = exe_dir.join(&file_name);
            if sibling.is_file() {
                return Some(sibling);
            }
        }
    }

    // 2. Поиск в системном PATH
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(&file_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    // 3. macOS GUI-приложения часто не наследуют Homebrew PATH
    #[cfg(target_os = "macos")]
    {
        for dir in ["/opt/homebrew/bin", "/usr/local/bin"] {
            let candidate = Path::new(dir).join(&file_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    // 4. Windows WinGet Links fallback
    #[cfg(target_os = "windows")]
    {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let winget_link = PathBuf::from(local_app_data)
                .join("Microsoft")
                .join("WinGet")
                .join("Links")
                .join(&file_name);
            if winget_link.is_file() {
                return Some(winget_link);
            }
        }
    }

    None
}

pub fn check_deps() -> OfflineDepsInfo {
    let yt_dlp_path = find_binary_path("yt-dlp").map(|p| p.to_string_lossy().into_owned());
    let ffmpeg_path = find_binary_path("ffmpeg").map(|p| p.to_string_lossy().into_owned());
    let has_yt_dlp = yt_dlp_path.is_some();
    let has_ffmpeg = ffmpeg_path.is_some();

    OfflineDepsInfo {
        yt_dlp_path,
        ffmpeg_path,
        has_yt_dlp,
        has_ffmpeg,
        ready: has_yt_dlp || has_ffmpeg,
        platform: desktop_platform_id().to_string(),
    }
}

fn configure_tool_command(command: &mut Command) {
    command.stdin(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        command.creation_flags(CREATE_NO_WINDOW);
    }
}

/// Классифицирует URL потока, отфильтровывая рекламу и отдельные сегменты (.ts / .m4s / субтитры).
/// Возвращает `(stream_type, priority)` где `hls = 3`, `dash = 2`, `mp4 = 1`.
pub fn classify_stream_url(raw_url: &str, content_type: Option<&str>) -> Option<(&'static str, u8)> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() || trimmed.len() > 4096 {
        return None;
    }

    let parsed = Url::parse(trimmed).ok()?;
    match parsed.scheme() {
        "http" | "https" => {}
        _ => return None,
    }

    if let Some(host) = parsed.host_str() {
        if host.eq_ignore_ascii_case("127.0.0.1")
            || host.eq_ignore_ascii_case("localhost")
            || adblock::is_blocked_ad_host(host)
        {
            return None;
        }
    }

    if adblock::is_confirmed_ad_media_url(&parsed) {
        return None;
    }

    let lower_full = trimmed.to_ascii_lowercase();
    if lower_full.contains("/popunder") || lower_full.contains("/clickunder") {
        return None;
    }

    let lower_path = parsed.path().to_ascii_lowercase();

    // Жёстко отфильтровываем отдельные сегменты и служебные ресурсы
    const IGNORED_EXTENSIONS: &[&str] = &[
        ".ts", ".m4s", ".m4v", ".aac", ".vtt", ".srt", ".key", ".jpg", ".jpeg", ".png", ".webp",
        ".gif", ".svg", ".css", ".js", ".woff", ".woff2", ".ico", ".json",
    ];
    if IGNORED_EXTENSIONS
        .iter()
        .any(|ext| lower_path.ends_with(ext))
    {
        return None;
    }

    if lower_path.ends_with(".m3u8") || lower_full.contains(".m3u8?") || lower_full.contains(".m3u8&")
    {
        return Some(("hls", 3));
    }
    if lower_path.ends_with(".mpd") || lower_full.contains(".mpd?") || lower_full.contains(".mpd&") {
        return Some(("dash", 2));
    }
    if lower_path.ends_with(".mp4") || lower_full.contains(".mp4?") || lower_full.contains(".mp4&") {
        return Some(("mp4", 1));
    }

    if let Some(ct) = content_type {
        let lower_ct = ct.to_ascii_lowercase();
        if lower_ct.contains("mpegurl") || lower_ct.contains("vnd.apple.mpegurl") {
            return Some(("hls", 3));
        }
        if lower_ct.contains("dash+xml") {
            return Some(("dash", 2));
        }
        if lower_ct.contains("video/mp4") {
            return Some(("mp4", 1));
        }
    }

    None
}

fn decode_base64url(input: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity((input.len() * 3) / 4);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;

    for b in input.bytes() {
        if b == b'=' || b.is_ascii_whitespace() {
            continue;
        }
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            _ => return None,
        };
        buf = (buf << 6) | (val as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }

    Some(out)
}

fn parse_query_params(query: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let mut split = pair.splitn(2, '=');
        let key = split.next().unwrap_or("");
        let val = split.next().unwrap_or("");
        if !key.is_empty() {
            map.insert(key.to_string(), percent_decode(val));
        }
    }
    map
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        if bytes[i] == b'+' {
            out.push(b' ');
        } else {
            out.push(bytes[i]);
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Разбирает HTTP-заголовок `Range: bytes=...` с поддержкой:
/// - `bytes=0-1` (пробный запрос WKWebView на macOS)
/// - `bytes=start-` (открытый диапазон)
/// - `bytes=start-end`
/// - `bytes=-suffix`
pub fn parse_http_range(range_header: &str, file_size: u64) -> Option<Result<(u64, u64), ()>> {
    if file_size == 0 {
        return Some(Err(()));
    }
    let trimmed = range_header.trim();
    let spec = trimmed.strip_prefix("bytes=")?;
    // Обрабатываем первый диапазон (мультидиапазон не требуется для <video>)
    let first = spec.split(',').next()?.trim();
    let (start_str, end_str) = first.split_once('-')?;

    if start_str.is_empty() {
        let suffix_len: u64 = end_str.trim().parse().ok()?;
        if suffix_len == 0 {
            return Some(Err(()));
        }
        let start = file_size.saturating_sub(suffix_len);
        return Some(Ok((start, file_size - 1)));
    }

    let start: u64 = start_str.trim().parse().ok()?;
    if start >= file_size {
        return Some(Err(()));
    }

    let end = if end_str.trim().is_empty() {
        file_size - 1
    } else {
        let parsed_end: u64 = end_str.trim().parse().ok()?;
        if parsed_end < start {
            return Some(Err(()));
        }
        parsed_end.min(file_size - 1)
    };

    Some(Ok((start, end)))
}

fn is_client_disconnect(err: &std::io::Error) -> bool {
    matches!(
        err.kind(),
        ErrorKind::BrokenPipe
            | ErrorKind::ConnectionReset
            | ErrorKind::ConnectionAborted
            | ErrorKind::UnexpectedEof
            | ErrorKind::WouldBlock
            | ErrorKind::TimedOut
    )
}

fn write_all_quiet(stream: &mut TcpStream, buf: &[u8]) -> bool {
    match stream.write_all(buf) {
        Ok(()) => true,
        Err(err) if is_client_disconnect(&err) => false,
        Err(_) => false,
    }
}

const CAPTURE_CORS_HEADERS: &str = "\
Access-Control-Allow-Origin: *\r\n\
Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
Access-Control-Allow-Headers: Content-Type\r\n\
Access-Control-Allow-Private-Network: true\r\n\
Access-Control-Max-Age: 600\r\n";

fn read_http_request(stream: &mut TcpStream) -> Option<(String, HashMap<String, String>, Vec<u8>)> {
    let mut raw = Vec::with_capacity(2048);
    let mut chunk = [0u8; 2048];
    let mut header_end: Option<usize> = None;

    while header_end.is_none() {
        let n = match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => n,
            Err(_) => return None,
        };
        raw.extend_from_slice(&chunk[..n]);
        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
            header_end = Some(pos + 4);
            break;
        }
        if raw.len() > 16 * 1024 {
            return None;
        }
    }

    let split_pos = header_end?;
    let header_text = String::from_utf8_lossy(&raw[..split_pos]).into_owned();
    let mut lines = header_text.lines();
    let request_line = lines.next()?.trim().to_string();

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((name, val)) = line.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), val.trim().to_string());
        }
    }

    let content_length = headers
        .get("content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0)
        .min(MAX_CAPTURE_BODY_BYTES);

    let mut body = raw[split_pos..].to_vec();
    if body.len() > MAX_CAPTURE_BODY_BYTES {
        body.truncate(MAX_CAPTURE_BODY_BYTES);
    }

    while body.len() < content_length {
        let remaining = content_length - body.len();
        let to_read = remaining.min(chunk.len());
        match stream.read(&mut chunk[..to_read]) {
            Ok(0) => break,
            Ok(n) => body.extend_from_slice(&chunk[..n]),
            Err(_) => break,
        }
    }

    Some((request_line, headers, body))
}

fn process_captured_payload(
    app: &AppHandle,
    seen_streams: &Arc<Mutex<HashSet<String>>>,
    payload: CapturedStreamPayload,
) {
    let Some((stream_type, priority)) =
        classify_stream_url(&payload.url, payload.content_type.as_deref())
    else {
        return;
    };

    let trimmed_url = payload.url.trim().to_string();
    let host = Url::parse(&trimmed_url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_default();

    {
        if let Ok(mut seen) = seen_streams.lock() {
            if seen.len() > 256 {
                seen.clear();
            }
            if !seen.insert(trimmed_url.clone()) {
                return;
            }
        }
    }

    let event = DetectedStreamEvent {
        url: trimmed_url,
        stream_type: stream_type.to_string(),
        priority,
        host,
        referer: sanitize_header_value(payload.referer.as_deref()),
        origin: sanitize_header_value(payload.origin.as_deref()),
        user_agent: sanitize_header_value(payload.user_agent.as_deref()),
        content_type: sanitize_header_value(payload.content_type.as_deref()),
        page_url: sanitize_header_value(payload.page_url.as_deref()),
        detected_at: now_unix_ms(),
    };

    let _ = app.emit("offline:stream-detected", event);
}

fn serve_offline_video(
    stream: &mut TcpStream,
    videos_dir: &Path,
    video_id: &str,
    range_header: Option<&str>,
    is_head: bool,
) {
    if !is_valid_offline_id(video_id) {
        let _ = write_all_quiet(
            stream,
            b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        );
        return;
    }

    let file_path = videos_dir.join(format!("{}.mp4", video_id));
    let mut file = match File::open(&file_path) {
        Ok(f) => f,
        Err(_) => {
            let _ = write_all_quiet(
                stream,
                b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            );
            return;
        }
    };

    let file_size = match file.metadata() {
        Ok(meta) => meta.len(),
        Err(_) => {
            let _ = write_all_quiet(
                stream,
                b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            );
            return;
        }
    };

    let (status_line, start, end, content_range_header) = match range_header {
        Some(raw_range) => match parse_http_range(raw_range, file_size) {
            Some(Ok((s, e))) => (
                "HTTP/1.1 206 Partial Content",
                s,
                e,
                Some(format!("Content-Range: bytes {}-{}/{}\r\n", s, e, file_size)),
            ),
            Some(Err(())) => {
                let resp = format!(
                    "HTTP/1.1 416 Range Not Satisfiable\r\n\
                     Content-Range: bytes */{}\r\n\
                     Content-Length: 0\r\n\
                     Connection: close\r\n\r\n",
                    file_size
                );
                let _ = write_all_quiet(stream, resp.as_bytes());
                return;
            }
            None => (
                "HTTP/1.1 200 OK",
                0,
                file_size.saturating_sub(1),
                None,
            ),
        },
        None => ("HTTP/1.1 200 OK", 0, file_size.saturating_sub(1), None),
    };

    let content_length = if file_size == 0 { 0 } else { end - start + 1 };
    let headers = format!(
        "{}\r\n\
         Content-Type: video/mp4\r\n\
         Accept-Ranges: bytes\r\n\
         {}\
         Content-Length: {}\r\n\
         Cache-Control: private, max-age=3600\r\n\
         Access-Control-Allow-Origin: *\r\n\
         X-Content-Type-Options: nosniff\r\n\
         Connection: close\r\n\r\n",
        status_line,
        content_range_header.as_deref().unwrap_or(""),
        content_length
    );

    if !write_all_quiet(stream, headers.as_bytes()) {
        return;
    }

    if is_head || content_length == 0 {
        let _ = stream.flush();
        return;
    }

    if file.seek(SeekFrom::Start(start)).is_err() {
        return;
    }

    let mut remaining = content_length;
    let mut buffer = vec![0u8; STREAM_CHUNK_SIZE];

    while remaining > 0 {
        let to_read = (remaining as usize).min(buffer.len());
        match file.read(&mut buffer[..to_read]) {
            Ok(0) => break,
            Ok(n) => {
                if !write_all_quiet(stream, &buffer[..n]) {
                    return;
                }
                remaining = remaining.saturating_sub(n as u64);
            }
            Err(_) => return,
        }
    }

    let _ = stream.flush();
}

fn find_poster_file(posters_dir: &Path, poster_id: &str) -> Option<(PathBuf, &'static str)> {
    let base_id = poster_id
        .strip_suffix(".jpg")
        .or_else(|| poster_id.strip_suffix(".jpeg"))
        .or_else(|| poster_id.strip_suffix(".png"))
        .or_else(|| poster_id.strip_suffix(".webp"))
        .unwrap_or(poster_id);

    if !is_valid_offline_id(base_id) {
        return None;
    }

    for (ext, mime) in [
        ("jpg", "image/jpeg"),
        ("webp", "image/webp"),
        ("png", "image/png"),
    ] {
        let candidate = posters_dir.join(format!("{}.{}", base_id, ext));
        if candidate.is_file() {
            return Some((candidate, mime));
        }
    }

    None
}

fn serve_offline_poster(
    stream: &mut TcpStream,
    posters_dir: &Path,
    poster_id: &str,
    is_head: bool,
) {
    let Some((file_path, mime)) = find_poster_file(posters_dir, poster_id) else {
        let _ = write_all_quiet(
            stream,
            b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        );
        return;
    };

    let bytes = match fs::read(&file_path) {
        Ok(b) => b,
        Err(_) => {
            let _ = write_all_quiet(
                stream,
                b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            );
            return;
        }
    };

    let headers = format!(
        "HTTP/1.1 200 OK\r\n\
         Content-Type: {}\r\n\
         Content-Length: {}\r\n\
         Cache-Control: public, max-age=86400\r\n\
         Access-Control-Allow-Origin: *\r\n\
         X-Content-Type-Options: nosniff\r\n\
         Connection: close\r\n\r\n",
        mime,
        bytes.len()
    );

    if !write_all_quiet(stream, headers.as_bytes()) {
        return;
    }
    if !is_head {
        let _ = write_all_quiet(stream, &bytes);
    }
    let _ = stream.flush();
}

fn handle_http_connection(
    mut stream: TcpStream,
    app: AppHandle,
    expected_token: String,
    videos_dir: PathBuf,
    posters_dir: PathBuf,
    seen_streams: Arc<Mutex<HashSet<String>>>,
) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));

    let Some((request_line, headers, body)) = read_http_request(&mut stream) else {
        return;
    };

    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_target = parts.next().unwrap_or("");
    let (path, query) = match raw_target.split_once('?') {
        Some((p, q)) => (p, q),
        None => (raw_target, ""),
    };

    // 1. CORS Preflight для /capture и /adblock-diag (включая Private Network Access для WebView2)
    if method == "OPTIONS" && (path == "/capture" || path == "/adblock-diag") {
        let resp = format!(
            "HTTP/1.1 204 No Content\r\n\
             {}\
             Content-Length: 0\r\n\
             Connection: close\r\n\r\n",
            CAPTURE_CORS_HEADERS
        );
        let _ = write_all_quiet(&mut stream, resp.as_bytes());
        let _ = stream.flush();
        return;
    }

    // 1b. POST /adblock-diag?token=... (безопасная санитизированная диагностика без секретов и query)
    if method == "POST" && path == "/adblock-diag" {
        let params = parse_query_params(query);
        let token_ok = params
            .get("token")
            .map(|t| t == &expected_token)
            .unwrap_or(false);
        if !token_ok {
            let resp = format!(
                "HTTP/1.1 403 Forbidden\r\n{}Content-Length: 0\r\nConnection: close\r\n\r\n",
                CAPTURE_CORS_HEADERS
            );
            let _ = write_all_quiet(&mut stream, resp.as_bytes());
            return;
        }

        if body.len() <= MAX_CAPTURE_BODY_BYTES {
            if let Ok(payload) = serde_json::from_slice::<adblock::IncomingDiagnosticPayload>(&body) {
                adblock::record_diagnostic_event(payload);
            }
        }

        let resp = format!(
            "HTTP/1.1 204 No Content\r\n{}Content-Length: 0\r\nConnection: close\r\n\r\n",
            CAPTURE_CORS_HEADERS
        );
        let _ = write_all_quiet(&mut stream, resp.as_bytes());
        let _ = stream.flush();
        return;
    }

    // 2. POST /capture?token=... (Content-Type: text/plain или application/json)
    if method == "POST" && path == "/capture" {
        let params = parse_query_params(query);
        let token_ok = params
            .get("token")
            .map(|t| t == &expected_token)
            .unwrap_or(false);
        if !token_ok {
            let resp = format!(
                "HTTP/1.1 403 Forbidden\r\n{}Content-Length: 0\r\nConnection: close\r\n\r\n",
                CAPTURE_CORS_HEADERS
            );
            let _ = write_all_quiet(&mut stream, resp.as_bytes());
            return;
        }

        if let Ok(payload) = serde_json::from_slice::<CapturedStreamPayload>(&body) {
            process_captured_payload(&app, &seen_streams, payload);
        }

        let resp = format!(
            "HTTP/1.1 204 No Content\r\n{}Content-Length: 0\r\nConnection: close\r\n\r\n",
            CAPTURE_CORS_HEADERS
        );
        let _ = write_all_quiet(&mut stream, resp.as_bytes());
        let _ = stream.flush();
        return;
    }

    // 3. GET /capture?token=...&d=<base64url> (фолбэк через new Image().src при строгом connect-src)
    if method == "GET" && path == "/capture" {
        let params = parse_query_params(query);
        let token_ok = params
            .get("token")
            .map(|t| t == &expected_token)
            .unwrap_or(false);
        if !token_ok {
            let resp = format!(
                "HTTP/1.1 403 Forbidden\r\n{}Content-Length: 0\r\nConnection: close\r\n\r\n",
                CAPTURE_CORS_HEADERS
            );
            let _ = write_all_quiet(&mut stream, resp.as_bytes());
            return;
        }

        if let Some(encoded) = params.get("d") {
            if encoded.len() <= MAX_CAPTURE_BODY_BYTES {
                if let Some(decoded) = decode_base64url(encoded) {
                    if let Ok(payload) = serde_json::from_slice::<CapturedStreamPayload>(&decoded) {
                        process_captured_payload(&app, &seen_streams, payload);
                    }
                }
            }
        }

        let resp = format!(
            "HTTP/1.1 200 OK\r\n\
             {}\
             Content-Type: image/gif\r\n\
             Content-Length: {}\r\n\
             Cache-Control: no-store\r\n\
             Connection: close\r\n\r\n",
            CAPTURE_CORS_HEADERS,
            TRANSPARENT_GIF_1X1.len()
        );
        if write_all_quiet(&mut stream, resp.as_bytes()) {
            let _ = write_all_quiet(&mut stream, TRANSPARENT_GIF_1X1);
            let _ = stream.flush();
        }
        return;
    }

    // 4. GET / HEAD /offline/video/:id (с полной поддержкой Range / 206 Partial Content)
    if (method == "GET" || method == "HEAD") && path.starts_with("/offline/video/") {
        let raw_id = path.trim_start_matches("/offline/video/");
        let clean_id = raw_id.strip_suffix(".mp4").unwrap_or(raw_id);
        let range = headers.get("range").map(String::as_str);
        serve_offline_video(&mut stream, &videos_dir, clean_id, range, method == "HEAD");
        return;
    }

    // 5. GET / HEAD /offline/poster/:id
    if (method == "GET" || method == "HEAD") && path.starts_with("/offline/poster/") {
        let raw_id = path.trim_start_matches("/offline/poster/");
        serve_offline_poster(&mut stream, &posters_dir, raw_id, method == "HEAD");
        return;
    }

    let _ = write_all_quiet(
        &mut stream,
        b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
    );
}

/// Генерирует JS-сниффер видеопотоков (без доступа к Tauri IPC), который дополняет `adblock::build_player_guard_script()`.
pub fn build_stream_sniffer_script(port: u16, token: &str) -> String {
    let endpoint = format!("http://127.0.0.1:{}/capture?token={}", port, token);
    let endpoint_json = serde_json::to_string(&endpoint).unwrap_or_else(|_| "\"\"".to_string());

    let template = r###"
(() => {
  if (window.__cinescopeSnifferInstalled) return;
  window.__cinescopeSnifferInstalled = true;

  const CAPTURE_ENDPOINT = __CAPTURE_ENDPOINT__;
  if (!CAPTURE_ENDPOINT) return;

  const origFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;
  const seenUrls = new Set();

  const IGNORED_EXT_RE = /\.(ts|m4s|m4v|aac|vtt|srt|key|jpe?g|png|webp|gif|svg|css|js|woff2?|ico|json)(\?|$|#)/i;
  const STREAM_URL_RE = /\.(m3u8|mpd|mp4)(\?|$|&|#)/i;
  const STREAM_CT_RE = /(mpegurl|vnd\.apple\.mpegurl|dash\+xml|video\/mp4)/i;
  const AD_HINT_RE = /(\/vast(\.xml|\b|[/?_-])|\/vpaid\b|\/vmap\b|\/preroll\b|\/pre-roll\b|\/midroll\b|\/mid-roll\b|\/postroll\b|\/post-roll\b|\/ad_video|\/video_ad|\/adbreak|\/ad-break|\/popunder|\/clickunder|doubleclick\.net|googlesyndication|adfox\.ru|an\.yandex\.ru|ads\.yandex\.ru|videoroll\.net|videonow\.ru|popads\.net)/i;

  function toAbsUrl(raw) {
    if (!raw || typeof raw !== 'string') return null;
    try {
      const u = new URL(raw, window.location.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') return null;
      return u.href;
    } catch {
      return null;
    }
  }

  function isCandidateStream(url, contentType) {
    if (!url || url.length > 4096) return false;
    if (AD_HINT_RE.test(url)) return false;
    if (IGNORED_EXT_RE.test(url)) return false;
    if (STREAM_URL_RE.test(url)) return true;
    if (contentType && STREAM_CT_RE.test(String(contentType))) return true;
    return false;
  }

  function toBase64Url(str) {
    try {
      const bytes = new TextEncoder().encode(str);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) {
        bin += String.fromCharCode(bytes[i]);
      }
      return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    } catch {
      return '';
    }
  }

  function sendViaImageFallback(payloadObj) {
    try {
      let encoded = toBase64Url(JSON.stringify(payloadObj));
      if (!encoded) return;
      if (encoded.length > 3500) {
        const compact = {
          url: payloadObj.url,
          referer: payloadObj.referer,
          origin: payloadObj.origin,
          contentType: payloadObj.contentType || undefined,
        };
        encoded = toBase64Url(JSON.stringify(compact));
      }
      if (!encoded || encoded.length > 3800) return;
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      img.src = CAPTURE_ENDPOINT + '&d=' + encoded;
    } catch {
      // Игнорируем
    }
  }

  function reportStream(rawUrl, contentType) {
    const absUrl = toAbsUrl(rawUrl);
    if (!absUrl) return;
    if (!isCandidateStream(absUrl, contentType)) return;
    if (seenUrls.has(absUrl)) return;
    if (seenUrls.size > 200) seenUrls.clear();
    seenUrls.add(absUrl);

    const payload = {
      url: absUrl,
      referer: window.location.href || document.referrer || '',
      origin: window.location.origin || '',
      userAgent: navigator.userAgent || '',
      contentType: contentType ? String(contentType) : '',
      pageUrl: window.location.href || '',
    };
    const body = JSON.stringify(payload);

    if (origFetch) {
      try {
        origFetch(CAPTURE_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain' },
          body,
          keepalive: true,
          mode: 'cors',
          credentials: 'omit',
        })
          .then((resp) => {
            if (!resp || !resp.ok) {
              sendViaImageFallback(payload);
            }
          })
          .catch(() => {
            sendViaImageFallback(payload);
          });
        return;
      } catch {
        // Падаем в фолбэк ниже
      }
    }

    sendViaImageFallback(payload);
  }

  // 1. Перехват fetch()
  try {
    const prevFetch = window.fetch;
    if (typeof prevFetch === 'function') {
      window.fetch = function (input, init) {
        const reqUrl =
          typeof input === 'string'
            ? input
            : input && typeof input === 'object' && 'url' in input
              ? input.url
              : '';
        if (reqUrl && !String(reqUrl).startsWith(CAPTURE_ENDPOINT)) {
          reportStream(reqUrl, '');
        }
        const promise = prevFetch.call(this, input, init);
        if (promise && typeof promise.then === 'function') {
          promise
            .then((resp) => {
              try {
                if (!resp) return;
                const finalUrl = resp.url || reqUrl;
                if (finalUrl && !String(finalUrl).startsWith(CAPTURE_ENDPOINT)) {
                  const ct = resp.headers && typeof resp.headers.get === 'function'
                    ? resp.headers.get('content-type') || ''
                    : '';
                  reportStream(finalUrl, ct);
                }
              } catch {
                // Игнорируем
              }
            })
            .catch(() => {});
        }
        return promise;
      };
    }
  } catch {
    // Игнорируем
  }

  // 2. Перехват XMLHttpRequest
  try {
    const prevOpen = XMLHttpRequest.prototype.open;
    const prevSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      const urlStr = typeof url === 'string' ? url : String(url || '');
      this.__cinescopeSniffUrl = urlStr;
      if (urlStr && !urlStr.startsWith(CAPTURE_ENDPOINT)) {
        reportStream(urlStr, '');
      }
      return prevOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function (...args) {
      try {
        if (typeof this.addEventListener === 'function') {
          this.addEventListener(
            'load',
            () => {
              try {
                const finalUrl = this.responseURL || this.__cinescopeSniffUrl || '';
                const ct =
                  typeof this.getResponseHeader === 'function'
                    ? this.getResponseHeader('content-type') || ''
                    : '';
                if (finalUrl && !finalUrl.startsWith(CAPTURE_ENDPOINT)) {
                  reportStream(finalUrl, ct);
                }
              } catch {
                // Игнорируем
              }
            },
            { once: true },
          );
        }
      } catch {
        // Игнорируем
      }
      return prevSend.apply(this, args);
    };
  } catch {
    // Игнорируем
  }

  // 3. Перехват HTMLMediaElement.prototype.src + loadstart
  try {
    const srcDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
    if (srcDesc && typeof srcDesc.set === 'function' && srcDesc.configurable) {
      Object.defineProperty(HTMLMediaElement.prototype, 'src', {
        configurable: true,
        enumerable: srcDesc.enumerable,
        get: srcDesc.get,
        set: function (val) {
          if (typeof val === 'string') {
            reportStream(val, '');
          }
          return srcDesc.set.call(this, val);
        },
      });
    }
  } catch {
    // Игнорируем
  }

  try {
    const handleMediaEvent = (event) => {
      const el = event && event.target;
      if (!el) return;
      const src = el.currentSrc || (typeof el.getAttribute === 'function' ? el.getAttribute('src') : '') || '';
      if (src) reportStream(src, '');
    };
    document.addEventListener('loadstart', handleMediaEvent, true);
    document.addEventListener('loadedmetadata', handleMediaEvent, true);
  } catch {
    // Игнорируем
  }

  // 4. ResourceTiming / PerformanceObserver
  try {
    if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
      const existing = performance.getEntriesByType('resource') || [];
      for (let i = 0; i < existing.length; i++) {
        if (existing[i] && existing[i].name) {
          reportStream(existing[i].name, '');
        }
      }
    }
    if (typeof PerformanceObserver === 'function') {
      const po = new PerformanceObserver((list) => {
        const entries = list.getEntries() || [];
        for (let i = 0; i < entries.length; i++) {
          if (entries[i] && entries[i].name) {
            reportStream(entries[i].name, '');
          }
        }
      });
      po.observe({ entryTypes: ['resource'] });
    }
  } catch {
    // Игнорируем
  }
})();
"###;

    template.replace("__CAPTURE_ENDPOINT__", &endpoint_json)
}

/// Разбирает детерминированную строку прогресса `yt-dlp`:
/// `CS_PROG|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(progress.downloaded_bytes)s`
pub fn parse_yt_dlp_progress_line(line: &str) -> Option<(f64, Option<String>, Option<String>, u64)> {
    let trimmed = line.trim();
    let payload = trimmed.strip_prefix(PROGRESS_PREFIX)?;
    let parts: Vec<&str> = payload.split('|').collect();
    if parts.len() < 4 {
        return None;
    }

    let percent = parts[0]
        .trim()
        .trim_end_matches('%')
        .trim()
        .parse::<f64>()
        .ok()
        .map(|v| v.clamp(0.0, 100.0))
        .unwrap_or(0.0);

    let clean_opt = |raw: &str| -> Option<String> {
        let t = raw.trim();
        if t.is_empty() || t.eq_ignore_ascii_case("na") || t.eq_ignore_ascii_case("none") || t == "Unknown" {
            None
        } else {
            Some(t.to_string())
        }
    };

    let speed = clean_opt(parts[1]);
    let eta = clean_opt(parts[2]);
    let downloaded_bytes = parts[3]
        .trim()
        .parse::<f64>()
        .ok()
        .map(|v| if v.is_finite() && v >= 0.0 { v as u64 } else { 0 })
        .unwrap_or(0);

    Some((percent, speed, eta, downloaded_bytes))
}

fn emit_progress(app: &AppHandle, event: OfflineProgressEvent) {
    let _ = app.emit("offline:progress", event);
}

fn cleanup_partial_video_files(videos_dir: &Path, id: &str) {
    let prefix = format!("{}.part", id);
    if let Ok(entries) = fs::read_dir(videos_dir) {
        for entry in entries.flatten() {
            if let Some(name) = entry.file_name().to_str() {
                if name.starts_with(&prefix) {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
    }
}

fn find_completed_part_file(videos_dir: &Path, id: &str) -> Option<PathBuf> {
    let expected_mp4 = videos_dir.join(format!("{}.part.mp4", id));
    if expected_mp4.is_file() {
        return Some(expected_mp4);
    }

    let prefix = format!("{}.part.", id);
    if let Ok(entries) = fs::read_dir(videos_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            if let Some(name) = entry.file_name().to_str() {
                if name.starts_with(&prefix)
                    && !name.ends_with(".part")
                    && !name.ends_with(".ytdl")
                    && !name.ends_with(".tmp")
                {
                    return Some(path);
                }
            }
        }
    }

    None
}

async fn download_poster_locally(
    client: &reqwest::Client,
    poster_url: &str,
    posters_dir: &Path,
    id: &str,
) -> Option<String> {
    let parsed = Url::parse(poster_url.trim()).ok()?;
    if parsed.scheme() != "https"
        || parsed.port().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.path().starts_with("/api/")
        || !crate::kinopoisk_http::is_artwork_host(parsed.host_str())
    {
        return None;
    }

    let response = client
        .get(parsed.as_str())
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }

    let ext = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|ct| {
            let lower = ct.to_ascii_lowercase();
            if lower.contains("png") {
                "png"
            } else if lower.contains("webp") {
                "webp"
            } else {
                "jpg"
            }
        })
        .unwrap_or("jpg");

    let bytes = response.bytes().await.ok()?;
    if bytes.is_empty() || bytes.len() > MAX_POSTER_BYTES {
        return None;
    }

    let file_name = format!("{}.{}", id, ext);
    let dest = posters_dir.join(&file_name);
    fs::write(&dest, &bytes).ok()?;
    Some(file_name)
}

impl OfflineState {
    pub fn ensure_server(&self, app: &AppHandle) -> Result<(u16, String), String> {
        let mut guard = self
            .server
            .lock()
            .map_err(|_| "Не удалось получить доступ к локальному серверу офлайн-модуля.".to_string())?;

        if let Some(running) = guard.as_ref() {
            if !running.stop.load(Ordering::SeqCst) {
                return Ok((running.port, running.token.clone()));
            }
        }

        let paths = resolve_offline_paths(app)?;
        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|err| format!("Не удалось запустить локальный HTTP-сервер офлайн-модуля: {}", err))?;
        let port = listener
            .local_addr()
            .map_err(|err| format!("Не удалось определить порт офлайн-сервера: {}", err))?
            .port();
        let token = generate_session_token();
        let stop = Arc::new(AtomicBool::new(false));

        let stop_thread = Arc::clone(&stop);
        let app_for_thread = app.clone();
        let token_for_thread = token.clone();
        let videos_dir = paths.videos_dir;
        let posters_dir = paths.posters_dir;
        let seen_streams = Arc::clone(&self.seen_streams);

        thread::spawn(move || {
            for incoming in listener.incoming() {
                if stop_thread.load(Ordering::SeqCst) {
                    break;
                }
                if let Ok(stream) = incoming {
                    let app_clone = app_for_thread.clone();
                    let tok_clone = token_for_thread.clone();
                    let vid_clone = videos_dir.clone();
                    let post_clone = posters_dir.clone();
                    let seen_clone = Arc::clone(&seen_streams);
                    thread::spawn(move || {
                        handle_http_connection(
                            stream,
                            app_clone,
                            tok_clone,
                            vid_clone,
                            post_clone,
                            seen_clone,
                        );
                    });
                }
            }
        });

        *guard = Some(RunningOfflineServer {
            port,
            token: token.clone(),
            stop,
        });

        Ok((port, token))
    }

    pub fn build_embedded_player_init_script(&self, app: &AppHandle) -> String {
        if let Ok((port, token)) = self.ensure_server(app) {
            let diag_endpoint = format!("http://127.0.0.1:{}/adblock-diag?token={}", port, token);
            let mut script = adblock::build_player_guard_script_with_context(app, Some(&diag_endpoint));
            script.push('\n');
            script.push_str(&build_stream_sniffer_script(port, &token));
            return script;
        }
        adblock::build_player_guard_script_with_context(app, None)
    }

    pub fn clear_seen_streams(&self) {
        if let Ok(mut seen) = self.seen_streams.lock() {
            seen.clear();
        }
    }

    pub fn open_capture_window(
        &self,
        app: &AppHandle,
        url: &str,
        title: &str,
    ) -> Result<(), String> {
        let trimmed_url = url.trim();
        let parsed_url = Url::parse(trimmed_url)
            .map_err(|_| "Некорректная ссылка для окна выбора потока.".to_string())?;
        match parsed_url.scheme() {
            "http" | "https" => {}
            _ => return Err("Разрешены только ссылки http или https.".to_string()),
        }

        self.clear_seen_streams();
        let init_script = self.build_embedded_player_init_script(app);

        let window_title = {
            let trimmed_title = title.trim();
            if trimmed_title.is_empty() {
                "CineScope — Выбор потока для загрузки".to_string()
            } else {
                format!("CineScope — Поток: {}", trimmed_title)
            }
        };

        if let Some(existing) = app.get_webview_window(OFFLINE_CAPTURE_WINDOW_LABEL) {
            let _ = existing.destroy();
        }

        let builder = WebviewWindowBuilder::new(
            app,
            OFFLINE_CAPTURE_WINDOW_LABEL,
            WebviewUrl::External(parsed_url),
        )
        .initialization_script_for_all_frames(init_script);

        #[cfg(target_os = "macos")]
        let builder = builder.user_agent(UA_DESKTOP_SAFARI_MACOS);

        builder
            .incognito(false)
            .title(window_title)
            .inner_size(1200.0, 760.0)
            .min_inner_size(760.0, 480.0)
            .center()
            .resizable(true)
            .theme(Some(Theme::Dark))
            .on_navigation(|nav_url| !adblock::is_blocked_navigation_url(nav_url))
            .on_new_window(|_url, _features| NewWindowResponse::Deny)
            .build()
            .map_err(|err| format!("Не удалось открыть окно выбора потока: {}", err))?;

        Ok(())
    }

    pub fn close_capture_window(&self, app: &AppHandle) {
        if let Some(existing) = app.get_webview_window(OFFLINE_CAPTURE_WINDOW_LABEL) {
            let _ = existing.destroy();
        }
    }

    pub async fn enqueue_download(
        &self,
        app: &AppHandle,
        http_client: &reqwest::Client,
        request: OfflineDownloadRequest,
    ) -> Result<OfflineActiveDownload, String> {
        if !valid_title_ref(request.tmdb_id, request.kinopoisk_id) {
            return Err("Укажите идентификатор тайтла одного каталога.".to_string());
        }
        let deps = check_deps();
        if !deps.ready {
            return Err(
                "Для загрузки видео нужен yt-dlp или ffmpeg. Установите их по инструкции в разделе «Офлайн»."
                    .to_string(),
            );
        }

        let stream_url = request.stream_url.trim().to_string();
        if stream_url.starts_with('-') {
            return Err("Некорректная ссылка на видеопоток.".to_string());
        }
        let parsed_stream = Url::parse(&stream_url)
            .map_err(|_| "Некорректная ссылка на видеопоток.".to_string())?;
        if parsed_stream.host_str().is_some_and(|host| {
            let host = host.trim_end_matches('.');
            ["themoviedb.org", "tmdb.org"].iter().any(|domain| {
                host == *domain || host.strip_suffix(domain).is_some_and(|prefix| prefix.ends_with('.'))
            })
        }) {
            return Err("Этот источник отключён. Укажите поддерживаемую ссылку на видео.".to_string());
        }
        match parsed_stream.scheme() {
            "http" | "https" => {}
            _ => return Err("Поддерживаются только ссылки http или https.".to_string()),
        }

        let _ = self.ensure_server(app)?;
        let paths = resolve_offline_paths(app)?;

        {
            let _lock = self.manifest_lock.lock()
                .map_err(|_| "Не удалось заблокировать офлайн-манифест.".to_string())?;
            writable_manifest_locked(&paths.manifest_path)?;
        }

        let created_at = now_unix_ms();
        let id = request
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| is_valid_offline_id(s))
            .map(str::to_string)
            .unwrap_or_else(|| {
                let media_prefix = if request.media_type == "tv" { "tv" } else { "movie" };
                let title_key = match request.kinopoisk_id {
                    Some(id) => format!("kp_{id}"),
                    None => request.tmdb_id.unwrap_or_default().to_string(),
                };
                match (request.season, request.episode) {
                    (Some(s), Some(e)) => {
                        format!("{}_{}_s{}e{}_{}", media_prefix, title_key, s, e, created_at)
                    }
                    _ => format!("{}_{}_{}", media_prefix, title_key, created_at),
                }
            });

        let poster_file_name = match request.poster_url.as_deref() {
            Some(url) if !url.trim().is_empty() => {
                download_poster_locally(http_client, url, &paths.posters_dir, &id).await
            }
            _ => None,
        };

        let active_record = OfflineActiveDownload {
            id: id.clone(),
            tmdb_id: request.tmdb_id,
            kinopoisk_id: request.kinopoisk_id,
            media_type: if request.media_type == "tv" {
                "tv".to_string()
            } else {
                "movie".to_string()
            },
            title: request.title.trim().to_string(),
            year: request.year,
            season: request.season,
            episode: request.episode,
            episode_title: request.episode_title.clone(),
            poster_file_name: poster_file_name.clone(),
            status: "queued".to_string(),
            percent: 0.0,
            speed: None,
            eta: None,
            downloaded_bytes: 0,
            error: None,
            created_at,
        };

        {
            let mut q = self
                .queue
                .lock()
                .map_err(|_| "Не удалось обратиться к очереди загрузок.".to_string())?;
            q.cancelled_ids.remove(&id);
            q.active_records.insert(id.clone(), active_record.clone());
            q.pending.push_back(QueuedDownloadJob {
                id: id.clone(),
                request,
                poster_file_name,
                created_at,
            });
        }

        emit_progress(
            app,
            OfflineProgressEvent {
                id: id.clone(),
                percent: 0.0,
                speed: None,
                eta: None,
                downloaded_bytes: 0,
                status: "queued".to_string(),
                error: None,
            },
        );

        pump_download_queue(
            app.clone(),
            Arc::clone(&self.queue),
            Arc::clone(&self.manifest_lock),
        );

        Ok(active_record)
    }

    pub fn cancel_download(&self, app: &AppHandle, id: &str) -> Result<(), String> {
        let trimmed = id.trim();
        if !is_valid_offline_id(trimmed) {
            return Err("Некорректный идентификатор загрузки.".to_string());
        }

        let child_handle: Option<Arc<Mutex<Option<Child>>>>;
        let poster_to_remove: Option<String>;

        {
            let mut q = self
                .queue
                .lock()
                .map_err(|_| "Не удалось обратиться к очереди загрузок.".to_string())?;
            q.cancelled_ids.insert(trimmed.to_string());
            q.pending.retain(|job| job.id != trimmed);
            child_handle = q.running_children.get(trimmed).cloned();
            poster_to_remove = q
                .active_records
                .remove(trimmed)
                .and_then(|rec| rec.poster_file_name);
        }

        if let Some(handle) = child_handle {
            if let Ok(mut guard) = handle.lock() {
                if let Some(mut child) = guard.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }

        if let Ok(paths) = resolve_offline_paths(app) {
            cleanup_partial_video_files(&paths.videos_dir, trimmed);
            let final_video = paths.videos_dir.join(format!("{}.mp4", trimmed));
            if let Ok(_lock) = self.manifest_lock.lock() {
                if let Ok(manifest) = writable_manifest_locked(&paths.manifest_path) {
                    if !manifest.items.iter().any(|item| item.id == trimmed) {
                        let _ = fs::remove_file(final_video);
                        if let Some(poster) = poster_to_remove {
                            let _ = fs::remove_file(paths.posters_dir.join(poster));
                        }
                    }
                }
            }
        }

        emit_progress(
            app,
            OfflineProgressEvent {
                id: trimmed.to_string(),
                percent: 0.0,
                speed: None,
                eta: None,
                downloaded_bytes: 0,
                status: "cancelled".to_string(),
                error: None,
            },
        );

        pump_download_queue(
            app.clone(),
            Arc::clone(&self.queue),
            Arc::clone(&self.manifest_lock),
        );

        Ok(())
    }

    pub fn list_items(&self, app: &AppHandle) -> Result<OfflineLibrarySnapshot, String> {
        let (port, _) = self.ensure_server(app)?;
        let paths = resolve_offline_paths(app)?;

        let items = {
            let _lock = self
                .manifest_lock
                .lock()
                .map_err(|_| "Не удалось прочитать офлайн-библиотеку.".to_string())?;
            let mut manifest = read_manifest_locked(&paths.manifest_path)?;
            manifest.items.retain(|item| paths.videos_dir.join(&item.file_name).is_file());
            manifest.items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
            manifest.items
        };

        let mut active_downloads: Vec<OfflineActiveDownload> = self
            .queue
            .lock()
            .ok()
            .map(|q| q.active_records.values().cloned().collect())
            .unwrap_or_default();
        active_downloads.sort_by(|a, b| a.created_at.cmp(&b.created_at));

        Ok(OfflineLibrarySnapshot {
            base_url: format!("http://127.0.0.1:{}", port),
            items,
            active_downloads,
        })
    }

    pub fn delete_item(&self, app: &AppHandle, id: &str) -> Result<(), String> {
        let trimmed = id.trim();
        if !is_valid_offline_id(trimmed) {
            return Err("Некорректный идентификатор офлайн-записи.".to_string());
        }

        let paths = resolve_offline_paths(app)?;
        let _lock = self
            .manifest_lock
            .lock()
            .map_err(|_| "Не удалось заблокировать манифест офлайн-библиотеки.".to_string())?;
        let mut manifest = writable_manifest_locked(&paths.manifest_path)?;

        let mut removed_item: Option<OfflineMediaItem> = None;
        manifest.items.retain(|item| {
            if item.id == trimmed {
                removed_item = Some(item.clone());
                false
            } else {
                true
            }
        });

        write_manifest_locked(&paths.manifest_path, &manifest)?;

        if let Some(item) = removed_item {
            let _ = fs::remove_file(paths.videos_dir.join(&item.file_name));
            if let Some(poster) = item.poster_file_name {
                let _ = fs::remove_file(paths.posters_dir.join(poster));
            }
        } else {
            let _ = fs::remove_file(paths.videos_dir.join(format!("{}.mp4", trimmed)));
        }

        cleanup_partial_video_files(&paths.videos_dir, trimmed);
        Ok(())
    }

    pub fn save_progress(
        &self,
        app: &AppHandle,
        id: &str,
        position_sec: f64,
        duration_sec: Option<f64>,
    ) -> Result<(), String> {
        let trimmed = id.trim();
        if !is_valid_offline_id(trimmed) {
            return Err("Некорректный идентификатор офлайн-записи.".to_string());
        }

        let clamped_pos = if position_sec.is_finite() && position_sec >= 0.0 {
            position_sec
        } else {
            0.0
        };
        let sanitized_duration = duration_sec.filter(|d| d.is_finite() && *d > 0.0);

        let paths = resolve_offline_paths(app)?;
        let _lock = self
            .manifest_lock
            .lock()
            .map_err(|_| "Не удалось обновить прогресс просмотра.".to_string())?;
        let mut manifest = writable_manifest_locked(&paths.manifest_path)?;

        let mut updated = false;
        for item in &mut manifest.items {
            if item.id == trimmed {
                item.position_sec = clamped_pos;
                if let Some(dur) = sanitized_duration {
                    item.duration_sec = Some(dur);
                }
                item.updated_at = now_unix_ms();
                updated = true;
                break;
            }
        }

        if updated {
            write_manifest_locked(&paths.manifest_path, &manifest)?;
        }
        Ok(())
    }

    pub fn shutdown(&self, app: &AppHandle) {
        self.close_capture_window(app);

        let handles_to_kill: Vec<Arc<Mutex<Option<Child>>>> = match self.queue.lock() {
            Ok(mut q) => {
                q.pending.clear();
                let active_ids: Vec<String> = q.active_ids.iter().cloned().collect();
                q.cancelled_ids.extend(active_ids);
                q.running_children.values().cloned().collect()
            }
            Err(_) => Vec::new(),
        };

        for handle in handles_to_kill {
            if let Ok(mut guard) = handle.lock() {
                if let Some(mut child) = guard.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }

        let running_server = match self.server.lock() {
            Ok(mut guard) => guard.take(),
            Err(_) => None,
        };
        if let Some(srv) = running_server {
            srv.stop.store(true, Ordering::SeqCst);
            let _ = TcpStream::connect_timeout(
                &SocketAddr::from(([127, 0, 0, 1], srv.port)),
                Duration::from_millis(150),
            );
        }
    }
}

fn pump_download_queue(
    app: AppHandle,
    queue: Arc<Mutex<DownloadQueueState>>,
    manifest_lock: Arc<Mutex<()>>,
) {
    loop {
        let next_job = {
            let mut q = match queue.lock() {
                Ok(g) => g,
                Err(_) => return,
            };
            if q.active_ids.len() >= MAX_CONCURRENT_DOWNLOADS {
                return;
            }
            match q.pending.pop_front() {
                Some(job) => {
                    if q.cancelled_ids.contains(&job.id) {
                        continue;
                    }
                    q.active_ids.insert(job.id.clone());
                    if let Some(rec) = q.active_records.get_mut(&job.id) {
                        rec.status = "downloading".to_string();
                    }
                    job
                }
                None => return,
            }
        };

        let app_clone = app.clone();
        let queue_clone = Arc::clone(&queue);
        let manifest_clone = Arc::clone(&manifest_lock);

        thread::spawn(move || {
            run_download_job(app_clone, queue_clone, manifest_clone, next_job);
        });
    }
}

fn is_job_cancelled(queue: &Arc<Mutex<DownloadQueueState>>, id: &str) -> bool {
    queue
        .lock()
        .ok()
        .map(|q| q.cancelled_ids.contains(id))
        .unwrap_or(false)
}

fn run_download_job(
    app: AppHandle,
    queue: Arc<Mutex<DownloadQueueState>>,
    manifest_lock: Arc<Mutex<()>>,
    job: QueuedDownloadJob,
) {
    let id = job.id.clone();

    emit_progress(
        &app,
        OfflineProgressEvent {
            id: id.clone(),
            percent: 0.0,
            speed: None,
            eta: None,
            downloaded_bytes: 0,
            status: "downloading".to_string(),
            error: None,
        },
    );

    let result = execute_download_process(&app, &queue, &job);

    let was_cancelled = is_job_cancelled(&queue, &id);

    match result {
        Ok(final_size) if !was_cancelled => {
            let saved = (|| -> Result<(), String> {
                let paths = resolve_offline_paths(&app)?;
                let now = now_unix_ms();
                let new_item = OfflineMediaItem {
                    id: id.clone(),
                    tmdb_id: job.request.tmdb_id,
                    kinopoisk_id: job.request.kinopoisk_id,
                    media_type: if job.request.media_type == "tv" {
                        "tv".to_string()
                    } else {
                        "movie".to_string()
                    },
                    title: job.request.title.trim().to_string(),
                    original_title: job.request.original_title.clone(),
                    year: job.request.year,
                    overview: job.request.overview.clone(),
                    season: job.request.season,
                    episode: job.request.episode,
                    episode_title: job.request.episode_title.clone(),
                    quality_label: job.request.quality_label.clone(),
                    file_name: format!("{}.mp4", id),
                    poster_file_name: job.poster_file_name.clone(),
                    file_size_bytes: final_size,
                    duration_sec: None,
                    position_sec: 0.0,
                    created_at: job.created_at,
                    updated_at: now,
                };

                let _lock = manifest_lock.lock()
                    .map_err(|_| "Не удалось заблокировать офлайн-манифест.".to_string())?;
                if is_job_cancelled(&queue, &id) {
                    return Err("Загрузка отменена.".to_string());
                }
                let mut manifest = writable_manifest_locked(&paths.manifest_path)?;
                manifest.items.retain(|existing| existing.id != id);
                manifest.items.push(new_item);
                write_manifest_locked(&paths.manifest_path, &manifest)
            })();

            if let Ok(mut q) = queue.lock() {
                q.active_ids.remove(&id);
                q.running_children.remove(&id);
                match &saved {
                    Ok(()) => { q.active_records.remove(&id); }
                    Err(err) => {
                        if let Some(record) = q.active_records.get_mut(&id) {
                            record.status = "error".to_string();
                            record.error = Some(err.clone());
                        }
                    }
                }
            }

            if !is_job_cancelled(&queue, &id) {
                let status = if saved.is_ok() { "completed" } else { "error" };
                emit_progress(
                    &app,
                    OfflineProgressEvent {
                        id: id.clone(),
                        percent: 100.0,
                        speed: None,
                        eta: None,
                        downloaded_bytes: final_size,
                        status: status.to_string(),
                        error: saved.err(),
                    },
                );
            }
        }
        Err(err_msg) if !was_cancelled => {
            if let Ok(paths) = resolve_offline_paths(&app) {
                cleanup_partial_video_files(&paths.videos_dir, &id);
            }
            if let Ok(mut q) = queue.lock() {
                q.active_ids.remove(&id);
                q.running_children.remove(&id);
                if let Some(rec) = q.active_records.get_mut(&id) {
                    rec.status = "error".to_string();
                    rec.error = Some(err_msg.clone());
                }
            }
            emit_progress(
                &app,
                OfflineProgressEvent {
                    id: id.clone(),
                    percent: 0.0,
                    speed: None,
                    eta: None,
                    downloaded_bytes: 0,
                    status: "error".to_string(),
                    error: Some(err_msg),
                },
            );
        }
        _ => {
            if let Ok(paths) = resolve_offline_paths(&app) {
                cleanup_partial_video_files(&paths.videos_dir, &id);
            }
            if let Ok(mut q) = queue.lock() {
                q.active_ids.remove(&id);
                q.running_children.remove(&id);
                q.active_records.remove(&id);
            }
        }
    }

    pump_download_queue(app, queue, manifest_lock);
}

fn execute_download_process(
    app: &AppHandle,
    queue: &Arc<Mutex<DownloadQueueState>>,
    job: &QueuedDownloadJob,
) -> Result<u64, String> {
    let paths = resolve_offline_paths(app)?;
    let deps = check_deps();

    if let Some(yt_dlp) = deps.yt_dlp_path.as_deref() {
        run_yt_dlp_download(
            app,
            queue,
            job,
            Path::new(yt_dlp),
            deps.ffmpeg_path.as_deref().map(Path::new),
            &paths.videos_dir,
        )
    } else if let Some(ffmpeg) = deps.ffmpeg_path.as_deref() {
        run_ffmpeg_download(app, queue, job, Path::new(ffmpeg), &paths.videos_dir)
    } else {
        Err("Не найдены ни yt-dlp, ни ffmpeg.".to_string())
    }
}

fn run_yt_dlp_download(
    app: &AppHandle,
    queue: &Arc<Mutex<DownloadQueueState>>,
    job: &QueuedDownloadJob,
    yt_dlp_bin: &Path,
    ffmpeg_bin: Option<&Path>,
    videos_dir: &Path,
) -> Result<u64, String> {
    let output_template = videos_dir.join(format!("{}.part.%(ext)s", job.id));
    let mut command = Command::new(yt_dlp_bin);
    command
        .arg("--newline")
        .arg("--no-playlist")
        .arg("--no-warnings")
        .arg("--concurrent-fragments")
        .arg("4")
        .arg("--remux-video")
        .arg("mp4")
        .arg("--progress-template")
        .arg("download:CS_PROG|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(progress.downloaded_bytes)s");

    if let Some(ff) = ffmpeg_bin {
        command.arg("--ffmpeg-location").arg(ff);
    }
    if let Some(referer) = sanitize_header_value(job.request.referer.as_deref()) {
        command
            .arg("--add-header")
            .arg(format!("Referer:{}", referer));
    }
    if let Some(origin) = sanitize_header_value(job.request.origin.as_deref()) {
        command
            .arg("--add-header")
            .arg(format!("Origin:{}", origin));
    }
    if let Some(ua) = sanitize_header_value(job.request.user_agent.as_deref()) {
        command
            .arg("--add-header")
            .arg(format!("User-Agent:{}", ua));
    }

    command
        .arg("-o")
        .arg(&output_template)
        .arg("--")
        .arg(job.request.stream_url.trim())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    configure_tool_command(&mut command);

    let mut child = command
        .spawn()
        .map_err(|err| format!("Не удалось запустить yt-dlp: {}", err))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let child_arc = Arc::new(Mutex::new(Some(child)));
    if let Ok(mut q) = queue.lock() {
        q.running_children
            .insert(job.id.clone(), Arc::clone(&child_arc));
    }

    // Собираем stderr в отдельном потоке, чтобы не забить pipe-буфер
    let stderr_handle = thread::spawn(move || {
        let mut collected = String::new();
        if let Some(err_stream) = stderr {
            let reader = BufReader::new(err_stream);
            for line in reader.lines().map_while(Result::ok) {
                if collected.len() < 1500 {
                    if !collected.is_empty() {
                        collected.push('\n');
                    }
                    collected.push_str(line.trim());
                }
            }
        }
        collected
    });

    if let Some(out_stream) = stdout {
        let reader = BufReader::new(out_stream);
        let mut last_emit: Option<Instant> = None;

        for line in reader.lines().map_while(Result::ok) {
            if is_job_cancelled(queue, &job.id) {
                break;
            }
            if let Some((percent, speed, eta, downloaded_bytes)) =
                parse_yt_dlp_progress_line(&line)
            {
                if let Ok(mut q) = queue.lock() {
                    if let Some(rec) = q.active_records.get_mut(&job.id) {
                        rec.percent = percent;
                        rec.speed = speed.clone();
                        rec.eta = eta.clone();
                        rec.downloaded_bytes = downloaded_bytes;
                    }
                }
                let should_emit = last_emit
                    .map(|t| t.elapsed() >= Duration::from_millis(220))
                    .unwrap_or(true)
                    || percent >= 99.9;
                if should_emit {
                    last_emit = Some(Instant::now());
                    emit_progress(
                        app,
                        OfflineProgressEvent {
                            id: job.id.clone(),
                            percent,
                            speed,
                            eta,
                            downloaded_bytes,
                            status: "downloading".to_string(),
                            error: None,
                        },
                    );
                }
            }
        }
    }

    let exit_status = {
        let taken = child_arc.lock().ok().and_then(|mut g| g.take());
        match taken {
            Some(mut c) => c.wait().ok(),
            None => None,
        }
    };

    let stderr_text = stderr_handle.join().unwrap_or_default();

    if is_job_cancelled(queue, &job.id) {
        return Err("Загрузка отменена.".to_string());
    }

    let ok = exit_status.map(|s| s.success()).unwrap_or(false);
    if !ok {
        let short_err = stderr_text
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("yt-dlp завершился с ошибкой. Попробуйте выбрать другой поток.");
        return Err(short_err.to_string());
    }

    let completed_part = find_completed_part_file(videos_dir, &job.id)
        .ok_or_else(|| "Файл после загрузки не найден на диске.".to_string())?;
    let final_path = videos_dir.join(format!("{}.mp4", job.id));
    if final_path.exists() {
        let _ = fs::remove_file(&final_path);
    }
    fs::rename(&completed_part, &final_path)
        .map_err(|err| format!("Не удалось сохранить итоговый видеофайл: {}", err))?;

    let size = fs::metadata(&final_path).map(|m| m.len()).unwrap_or(0);
    Ok(size)
}

fn run_ffmpeg_download(
    app: &AppHandle,
    queue: &Arc<Mutex<DownloadQueueState>>,
    job: &QueuedDownloadJob,
    ffmpeg_bin: &Path,
    videos_dir: &Path,
) -> Result<u64, String> {
    let part_path = videos_dir.join(format!("{}.part.mp4", job.id));
    let mut command = Command::new(ffmpeg_bin);
    command.arg("-y");

    let mut header_lines = String::new();
    if let Some(referer) = sanitize_header_value(job.request.referer.as_deref()) {
        header_lines.push_str(&format!("Referer: {}\r\n", referer));
    }
    if let Some(origin) = sanitize_header_value(job.request.origin.as_deref()) {
        header_lines.push_str(&format!("Origin: {}\r\n", origin));
    }
    if let Some(ua) = sanitize_header_value(job.request.user_agent.as_deref()) {
        header_lines.push_str(&format!("User-Agent: {}\r\n", ua));
    }
    if !header_lines.is_empty() {
        command.arg("-headers").arg(header_lines);
    }

    command
        .arg("-i")
        .arg(job.request.stream_url.trim())
        .arg("-c")
        .arg("copy")
        .arg("-movflags")
        .arg("+faststart")
        .arg("-progress")
        .arg("pipe:1")
        .arg("-nostats")
        .arg("-loglevel")
        .arg("error")
        .arg("-f")
        .arg("mp4")
        .arg(&part_path)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    configure_tool_command(&mut command);

    let mut child = command
        .spawn()
        .map_err(|err| format!("Не удалось запустить ffmpeg: {}", err))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let child_arc = Arc::new(Mutex::new(Some(child)));
    if let Ok(mut q) = queue.lock() {
        q.running_children
            .insert(job.id.clone(), Arc::clone(&child_arc));
    }

    let stderr_handle = thread::spawn(move || {
        let mut collected = String::new();
        if let Some(err_stream) = stderr {
            let reader = BufReader::new(err_stream);
            for line in reader.lines().map_while(Result::ok) {
                if collected.len() < 1500 {
                    if !collected.is_empty() {
                        collected.push('\n');
                    }
                    collected.push_str(line.trim());
                }
            }
        }
        collected
    });

    if let Some(out_stream) = stdout {
        let reader = BufReader::new(out_stream);
        let mut downloaded_bytes: u64 = 0;
        let mut speed_label: Option<String> = None;
        let mut last_emit: Option<Instant> = None;

        for line in reader.lines().map_while(Result::ok) {
            if is_job_cancelled(queue, &job.id) {
                break;
            }
            if let Some((k, v)) = line.split_once('=') {
                match k.trim() {
                    "total_size" => {
                        if let Ok(b) = v.trim().parse::<u64>() {
                            downloaded_bytes = b;
                        }
                    }
                    "speed" => {
                        let trimmed = v.trim();
                        if !trimmed.is_empty() && trimmed != "N/A" {
                            speed_label = Some(trimmed.to_string());
                        }
                    }
                    "progress" => {
                        if let Ok(mut q) = queue.lock() {
                            if let Some(rec) = q.active_records.get_mut(&job.id) {
                                rec.downloaded_bytes = downloaded_bytes;
                                rec.speed = speed_label.clone();
                            }
                        }
                        let should_emit = last_emit
                            .map(|t| t.elapsed() >= Duration::from_millis(300))
                            .unwrap_or(true);
                        if should_emit {
                            last_emit = Some(Instant::now());
                            emit_progress(
                                app,
                                OfflineProgressEvent {
                                    id: job.id.clone(),
                                    percent: 0.0,
                                    speed: speed_label.clone(),
                                    eta: None,
                                    downloaded_bytes,
                                    status: "downloading".to_string(),
                                    error: None,
                                },
                            );
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    let exit_status = {
        let taken = child_arc.lock().ok().and_then(|mut g| g.take());
        match taken {
            Some(mut c) => c.wait().ok(),
            None => None,
        }
    };

    let stderr_text = stderr_handle.join().unwrap_or_default();

    if is_job_cancelled(queue, &job.id) {
        return Err("Загрузка отменена.".to_string());
    }

    let ok = exit_status.map(|s| s.success()).unwrap_or(false);
    if !ok || !part_path.is_file() {
        let short_err = stderr_text
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("ffmpeg не смог скачать поток. Установите yt-dlp для более надёжной загрузки.");
        return Err(short_err.to_string());
    }

    let final_path = videos_dir.join(format!("{}.mp4", job.id));
    if final_path.exists() {
        let _ = fs::remove_file(&final_path);
    }
    fs::rename(&part_path, &final_path)
        .map_err(|err| format!("Не удалось сохранить итоговый видеофайл: {}", err))?;

    let size = fs::metadata(&final_path).map(|m| m.len()).unwrap_or(0);
    Ok(size)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_manifest_fixture(test: impl FnOnce(&Path, &[u8])) {
        let dir = std::env::temp_dir().join(format!(
            "cinescope-manifest-{}-{}",
            std::process::id(),
            MANIFEST_WRITE_ID.fetch_add(1, Ordering::Relaxed),
        ));
        fs::create_dir(&dir).unwrap();
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let _cleanup = Cleanup(dir.clone());
        let path = dir.join("offline-library.json");
        let legacy = br#"{"version":1,"items":[{
            "id":"tv_301_s1e2_1","tmdbId":301,"mediaType":"tv","title":"Series",
            "season":1,"episode":2,"fileName":"saved.mp4","posterFileName":"saved.jpg",
            "fileSizeBytes":50,"durationSec":124.0,"positionSec":45.0,"createdAt":1,"updatedAt":2
        }]}"#;
        fs::write(&path, legacy).unwrap();
        test(&path, legacy);
    }

    #[test]
    fn v3_preserves_v2_and_accepts_independent_kinopoisk_metadata() {
        with_manifest_fixture(|path, legacy| {
            let old_path = path.with_extension("v2.json");
            let mut v2: serde_json::Value = serde_json::from_slice(legacy).unwrap();
            v2["version"] = serde_json::Value::from(2);
            let old_bytes = serde_json::to_vec_pretty(&v2).unwrap();
            fs::write(&old_path, &old_bytes).unwrap();
            let mut state = writable_manifest_locked(path).unwrap();
            let mut kp = state.items[0].clone();
            kp.id = "movie_kp_301_2".to_string();
            kp.tmdb_id = None;
            kp.kinopoisk_id = Some(301);
            state.items.push(kp);
            write_manifest_locked(path, &state).unwrap();
            let saved = read_manifest_locked(path).unwrap();
            assert_eq!(saved.items[0].tmdb_id, Some(301));
            assert_eq!(saved.items[1].kinopoisk_id, Some(301));
            assert_eq!(saved.items[1].tmdb_id, None);
            assert_eq!(fs::read(&old_path).unwrap(), old_bytes);
            assert_eq!(fs::read(path).unwrap(), legacy);
            assert!(!valid_title_ref(Some(301), Some(301)));
            assert!(!valid_title_ref(None, None));
        });
    }

    #[test]
    fn migrates_offline_manifest_once_without_touching_media_or_legacy_bytes() {
        with_manifest_fixture(|path, legacy| {
            let video = path.with_file_name("saved.mp4");
            let poster = path.with_file_name("saved.jpg");
            fs::write(&video, b"video").unwrap();
            fs::write(&poster, b"poster").unwrap();
            let current = read_manifest_locked(path).unwrap();
            assert_eq!(current.version, MANIFEST_VERSION);
            let item = &current.items[0];
            assert_eq!((item.tmdb_id, item.season, item.episode), (Some(301), Some(1), Some(2)));
            assert_eq!((item.duration_sec, item.position_sec), (Some(124.0), 45.0));
            assert_eq!(item.file_name, "saved.mp4");
            assert_eq!(item.poster_file_name.as_deref(), Some("saved.jpg"));
            assert_eq!(fs::read(path).unwrap(), legacy);
            assert_eq!(fs::read(path.with_extension("v1.backup.json")).unwrap(), legacy);
            assert_eq!(read_manifest_locked(path).unwrap().items.len(), 1);
            assert_eq!(fs::read(video).unwrap(), b"video");
            assert_eq!(fs::read(poster).unwrap(), b"poster");
        });
    }

    #[test]
    fn damaged_or_unknown_current_manifest_recovers_for_reading_only() {
        with_manifest_fixture(|path, legacy| {
            let mut manifest = writable_manifest_locked(path).unwrap();
            manifest.items[0].position_sec = 60.0;
            write_manifest_locked(path, &manifest).unwrap();
            manifest.items[0].position_sec = 70.0;
            write_manifest_locked(path, &manifest).unwrap();
            let current = path.with_extension("v3.json");
            for invalid in [b"{broken".as_slice(), br#"{"version":99,"items":[]}"#] {
                fs::write(&current, invalid).unwrap();
                assert_eq!(read_manifest_locked(path).unwrap().items[0].position_sec, 60.0);
                assert!(writable_manifest_locked(path).is_err());
                assert_eq!(fs::read(&current).unwrap(), invalid);
            }
            assert_eq!(fs::read(path).unwrap(), legacy);
        });
    }

    #[test]
    fn failed_manifest_publication_preserves_existing_destination_and_legacy() {
        with_manifest_fixture(|path, legacy| {
            let current = path.with_extension("v3.json");
            fs::create_dir(&current).unwrap();
            fs::write(current.join("marker"), b"keep").unwrap();
            assert!(publish_manifest(&current, b"new").is_err());
            assert_eq!(fs::read(current.join("marker")).unwrap(), b"keep");
            assert_eq!(fs::read(path).unwrap(), legacy);
            assert_eq!(read_manifest_locked(path).unwrap().items[0].position_sec, 45.0);
            assert!(writable_manifest_locked(path).is_err());
        });
    }

    #[test]
    fn concurrent_manifest_updates_under_lock_keep_download_and_playback_position() {
        with_manifest_fixture(|path, _| {
            let lock = Mutex::new(());
            thread::scope(|scope| {
                let lock = &lock;
                scope.spawn(move || {
                    let _guard = lock.lock().unwrap();
                    let mut state = writable_manifest_locked(path).unwrap();
                    state.items[0].position_sec = 110.0;
                    write_manifest_locked(path, &state).unwrap();
                });
                scope.spawn(move || {
                    let _guard = lock.lock().unwrap();
                    let mut state = writable_manifest_locked(path).unwrap();
                    let mut downloaded = state.items[0].clone();
                    downloaded.id = "movie_301_3".to_string();
                    downloaded.media_type = "movie".to_string();
                    state.items.push(downloaded);
                    write_manifest_locked(path, &state).unwrap();
                });
            });
            let state = read_manifest_locked(path).unwrap();
            assert_eq!(state.items.len(), 2);
            assert_eq!(state.items[0].position_sec, 110.0);
            assert_eq!(state.items[1].tmdb_id, Some(301));
            assert_eq!(state.items[1].media_type, "movie");
        });
    }

    #[test]
    fn classifies_streams_and_rejects_segments_and_ads() {
        assert_eq!(
            classify_stream_url("https://cdn.video.example/hls/master.m3u8?token=abc", None),
            Some(("hls", 3))
        );
        assert_eq!(
            classify_stream_url("https://cdn.video.example/dash/manifest.mpd", None),
            Some(("dash", 2))
        );
        assert_eq!(
            classify_stream_url("https://cdn.video.example/movie/1080.mp4", None),
            Some(("mp4", 1))
        );
        assert_eq!(
            classify_stream_url("https://cdn.video.example/hls/seg-001.ts", None),
            None
        );
        assert_eq!(
            classify_stream_url("https://cdn.video.example/dash/chunk-001.m4s", None),
            None
        );
        assert_eq!(
            classify_stream_url("https://pubads.g.doubleclick.net/vast.m3u8", None),
            None
        );
        assert_eq!(
            classify_stream_url("http://127.0.0.1:41234/offline/video/movie_1", None),
            None
        );
    }

    #[test]
    fn parses_http_ranges_including_wkwebview_probe_and_open_range() {
        assert_eq!(parse_http_range("bytes=0-1", 1000), Some(Ok((0, 1))));
        assert_eq!(parse_http_range("bytes=500-", 1000), Some(Ok((500, 999))));
        assert_eq!(parse_http_range("bytes=100-199", 1000), Some(Ok((100, 199))));
        assert_eq!(parse_http_range("bytes=-100", 1000), Some(Ok((900, 999))));
        assert_eq!(parse_http_range("bytes=1000-", 1000), Some(Err(())));
    }

    #[test]
    fn parses_yt_dlp_deterministic_progress_template() {
        let parsed = parse_yt_dlp_progress_line("CS_PROG| 42.7%| 12.4MiB/s|00:34|125829120");
        assert_eq!(
            parsed,
            Some((
                42.7,
                Some("12.4MiB/s".to_string()),
                Some("00:34".to_string()),
                125_829_120
            ))
        );
        assert_eq!(parse_yt_dlp_progress_line("[download] Destination: foo.mp4"), None);
    }

    #[test]
    fn decodes_base64url_payloads() {
        let decoded = decode_base64url("eyJ1cmwiOiJodHRwczovL2V4YW1wbGUub3JnL2EubTN1OCJ9").unwrap();
        assert_eq!(
            String::from_utf8(decoded).unwrap(),
            r#"{"url":"https://example.org/a.m3u8"}"#
        );
    }

    #[test]
    fn validates_offline_ids_against_path_traversal() {
        assert!(is_valid_offline_id("movie_550_1730000000000"));
        assert!(!is_valid_offline_id("../secret"));
        assert!(!is_valid_offline_id("a/b"));
        assert!(!is_valid_offline_id(""));
    }
}
