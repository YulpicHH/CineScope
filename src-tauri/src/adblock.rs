use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::path::Path;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_http::reqwest;

const MAX_FILTER_LIST_BYTES: usize = 3 * 1024 * 1024;
const MAX_COMPILED_FILTER_RULES: usize = 2500;
const MAX_DIAGNOSTIC_ENTRIES: usize = 120;
const FILTER_CACHE_VERSION: u32 = 1;

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub const FIREFOX_UBLOCK_XPI_NAME: &str = "uBlock0@raymondhill.net.xpi";
#[cfg(any(target_os = "macos", target_os = "windows"))]
const FIREFOX_ADGUARD_XPI_NAME: &str = "adguardadblocker@adguard.com.xpi";
#[cfg(any(target_os = "macos", target_os = "windows"))]
const FIREFOX_UBLOCK_AMO_URL: &str =
    "https://addons.mozilla.org/firefox/downloads/latest/ublock-origin/latest.xpi";
#[cfg(any(target_os = "macos", target_os = "windows"))]
const MAX_XPI_BYTES: usize = 15 * 1024 * 1024;

/// Защищённые домены CineScope и Kinopoisk, которые никогда не должны блокироваться
/// ни встроенными правилами, ни внешними списками фильтрации.
const PROTECTED_ALLOW_DOMAINS: &[&str] = &[
    "kinopoiskapiunofficial.tech",
    "avatars.mds.yandex.net",
    "st.kp.yandex.net",
    "kinokino.vip",
    "localhost",
    "127.0.0.1",
];

/// Проверенный список доменов рекламных сетей, VAST/pre-roll видеорекламы,
/// кликандеров, попандеров и тизерных сетей (включая RuNet/CIS-сети).
/// Не содержит видео-балансёров и CDN основного видеоконтента.
pub const AD_BLOCK_DOMAINS: &[&str] = &[
    // Google / DoubleClick / IMA VAST
    "doubleclick.net",
    "googlesyndication.com",
    "googleadservices.com",
    "adservice.google.com",
    "adservice.google.ru",
    "imasdk.googleapis.com",
    "google-analytics.com",
    "googletagmanager.com",
    // Yandex / Mail.ru / VK / Rambler ads & trackers (только подтверждённые рекламные поддомены)
    "an.yandex.ru",
    "ads.yandex.ru",
    "awaps.yandex.ru",
    "bs.yandex.ru",
    "yabs.yandex.ru",
    "dsp.yandex.ru",
    "ads.adfox.ru",
    "banners.adfox.ru",
    "cdn.adfox.ru",
    "adfox.ru",
    "mc.yandex.ru",
    "mc.yandex.com",
    "ad.mail.ru",
    "r.mradx.net",
    "s.mradx.net",
    "rs.mail.ru",
    "target.my.com",
    "top-fwz1.mail.ru",
    "ad.vk.ru",
    "r.vk.ru",
    "ads.vk.com",
    "ssp.rambler.ru",
    "ad.rambler.ru",
    // RuNet / CIS video VAST / pre-roll / banner / teaser networks
    "videoroll.net",
    "videonow.ru",
    "nativeroll.tv",
    "viqeo.tv",
    "buzzoola.com",
    "pladform.ru",
    "betweendigital.com",
    "betweenx.com",
    "adriver.ru",
    "rtb.sape.ru",
    "mediatoday.ru",
    "luxup.ru",
    "luxupcdna.com",
    "mgid.com",
    "mgid.ru",
    "marketgid.com",
    "lentainform.com",
    "directadvert.ru",
    "bodyclick.net",
    "visitweb.com",
    "kadam.net",
    "teaser.net",
    "teasernet.com",
    "recreativ.ru",
    "octoclick.net",
    "trafmag.com",
    "redclick.ru",
    "adskeeper.com",
    "adskeeper.co.uk",
    "admixer.net",
    "videoclick.ru",
    "rtbsystem.com",
    "hybrid.ai",
    "otm-r.com",
    "relap.io",
    "liveinternet.ru",
    "counter.yadro.ru",
    "sync.upravel.com",
    "beseed.ru",
    "viboom.com",
    "videoseed.ru",
    "boeseed.com",
    "moevideo.net",
    "traforet.com",
    "actionteaser.ru",
    "tizerlady.ru",
    "pay-click.ru",
    "globalteaser.ru",
    "adprofy.com",
    "mixmarket.biz",
    "market-place.su",
    "pushhouse.ru",
    "dao.ad",
    "daopush.com",
    // Popunder / Clickunder / Push-spam networks
    "popads.net",
    "popcash.net",
    "propellerads.com",
    "propellerclick.com",
    "monetag.com",
    "clickadu.com",
    "hilltopads.net",
    "adsterra.com",
    "highperformanceformat.com",
    "effectivegatecpm.com",
    "profitablegatecpm.com",
    "onclickmax.com",
    "onclickalgo.com",
    "onclickperformance.com",
    "onmarshtompor.com",
    "alwingulla.com",
    "acscdn.com",
    "thubanoa.com",
    "glizauvo.net",
    "dolohen.com",
    "ouphouch.com",
    "pushame.com",
    "push-notifications.cc",
    "zeroredirect1.com",
    "go.onclasrv.com",
    "go.oclasrv.com",
    "ad-maven.com",
    "admaven.com",
    "betteradsystem.com",
    "zeropark.com",
    "popmyads.com",
    "clicksor.com",
    "pushground.com",
    "megapu.sh",
    // Global streaming / VAST / programmatic ad networks
    "exoclick.com",
    "exosrv.com",
    "realsrv.com",
    "pemsrv.com",
    "magsrv.com",
    "tsyndicate.com",
    "trafficsyndicate.com",
    "juicyads.com",
    "trafficstars.com",
    "trafficjunky.net",
    "traffichunt.com",
    "trafficforce.com",
    "ero-advertising.com",
    "plugrush.com",
    "adxpansion.com",
    "adspyglass.com",
    "adtng.com",
    "vidoomy.com",
    "vdo.ai",
    "adx1.com",
    "adspynet.com",
    "adwise.agency",
    "advertonic.com",
    "adnxs.com",
    "criteo.com",
    "criteo.net",
    "taboola.com",
    "outbrain.com",
    "openx.net",
    "pubmatic.com",
    "rubiconproject.com",
    "smartadserver.com",
    "casalemedia.com",
    "amazon-adsystem.com",
    "adform.net",
    "adroll.com",
    "adsrvr.org",
    "bidswitch.net",
    "moatads.com",
    "spotxchange.com",
    "spotx.tv",
    "springserve.com",
    "lkqd.net",
    "teads.tv",
    "innovid.com",
    "connatix.com",
    "primis.tech",
    "showheroes.com",
    "revcontent.com",
    "a-ads.com",
    "histats.com",
    "scorecardresearch.com",
    "quantserve.com",
    "yandexadexchange.net",
    "rtbhouse.com",
    "serving-sys.com",
    "2mdn.net",
    "bidvertiser.com",
    "adhigh.net",
    "clickaine.com",
    "galaksion.com",
    "evadav.com",
    "rollerads.com",
    "richads.com",
    "flashtalking.com",
    "sizmek.com",
    "3lift.com",
    "triplelift.com",
    "sharethrough.com",
    "yieldmo.com",
    "gumgum.com",
    "sonobi.com",
    "sovrn.com",
    "lijit.com",
    "33across.com",
    "indexww.com",
    "contextweb.com",
    "pulsepoint.com",
    "rhythmone.com",
    "undertone.com",
    "tremorhub.com",
    "telaria.com",
    "freewheel.tv",
    "fwmrm.net",
    "videologygroup.com",
    "tubemogul.com",
    "brightroll.com",
    "yume.com",
    "adap.tv",
    "liverail.com",
    "beachfront.com",
    "unruly.co",
    "viralize.tv",
    "smartclip.net",
    "admanmedia.com",
];

#[derive(Debug, Clone, Copy)]
pub struct FilterListSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub url: &'static str,
    pub license: &'static str,
    pub max_rules: usize,
}

/// Официальные поддерживаемые списки фильтрации (прямое HTTPS-обновление без прокси/VPN).
pub const FILTER_LIST_SOURCES: &[FilterListSpec] = &[
    FilterListSpec {
        id: "ruadlist",
        name: "RU AdList (EasyList Russia)",
        url: "https://raw.githubusercontent.com/easylist/ruadlist/master/advblock.txt",
        license: "CC BY 3.0 / 4.0",
        max_rules: 900,
    },
    FilterListSpec {
        id: "adguard-russian",
        name: "AdGuard Russian Filter",
        url: "https://filters.adtidy.org/extension/ublock/filters/1_optimized.txt",
        license: "GPL-3.0",
        max_rules: 900,
    },
    FilterListSpec {
        id: "easylist",
        name: "EasyList",
        url: "https://easylist.to/easylist/easylist.txt",
        license: "GPL-3.0 / CC BY-SA 3.0",
        max_rules: 350,
    },
    FilterListSpec {
        id: "adguard-base",
        name: "AdGuard Base Filter",
        url: "https://filters.adtidy.org/extension/ublock/filters/2_optimized.txt",
        license: "GPL-3.0",
        max_rules: 350,
    },
];

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub const FIREFOX_USER_CONTENT_CSS: &str = r###"
/* CineScope ad & overlay cosmetic shield for Firefox player profile */
ins.adsbygoogle,
iframe[src*="doubleclick.net"],
iframe[src*="googlesyndication.com"],
iframe[src*="adfox.ru"],
iframe[src*="an.yandex.ru"],
iframe[src*="ads.yandex.ru"],
iframe[src*="mgid.com"],
iframe[src*="marketgid.com"],
iframe[src*="adskeeper.com"],
iframe[src*="exoclick.com"],
iframe[src*="popads.net"],
iframe[src*="clickadu.com"],
iframe[src*="propellerads.com"],
iframe[src*="adsterra.com"],
iframe[src*="vidoomy.com"],
iframe[src*="videoroll.net"],
iframe[src*="videonow.ru"],
iframe[src*="betweendigital.com"],
iframe[src*="adriver.ru"],
iframe[src*="kadam.net"],
iframe[src*="teasernet.com"],
[id^="yandex_rtb"],
[id*="adfox_"],
[id^="adfox_"],
[class*="mgid"],
[id*="mgid"],
[class*="teaser-block"],
[class*="teasers-block"],
[class*="branding-link"],
a[class*="branding"],
[id*="branding-overlay"],
[data-ad-slot],
[data-ad-client],
a[href*="t.me/"],
a[href*="telegram.me/"],
a[href*="telegram.dog/"],
a[href^="tg://"],
[class*="tg-widget"],
[id*="tg-widget"],
[class*="telegram-widget"],
[id*="telegram-widget"],
[class*="tg_button"],
[id*="tg_button"],
[class*="tg-banner"],
[id*="tg-banner"] {
  display: none !important;
  visibility: hidden !important;
  pointer-events: none !important;
  width: 0 !important;
  height: 0 !important;
  opacity: 0 !important;
}
"###;

const MEDIA_STREAM_EXTENSIONS: &[&str] = &[
    ".m3u8", ".mp4", ".m4s", ".m4v", ".ts", ".mpd", ".webm", ".vtt", ".srt", ".aac",
];

/// Подтверждённые маркеры рекламных медиапотоков и VAST/VPAID/pre-roll запросов.
/// Содержат разделители пути или параметры, чтобы исключить ложные совпадения
/// на обычных словах вроде `mad`, `road`, `load`, `shadow`, `download`.
const CONFIRMED_AD_MEDIA_MARKERS: &[&str] = &[
    "/vast",
    "/vpaid",
    "/vmap",
    "/getvast",
    "/preroll",
    "/pre-roll",
    "/midroll",
    "/mid-roll",
    "/postroll",
    "/post-roll",
    "/adbreak",
    "/ad-break",
    "/ad_video",
    "/video_ad",
    "/advideo",
    "/ads_video",
    "/promo_roll",
    "/ads/video",
    "/ads/vast",
    "/ads/creative",
    "/ad/video",
    "/adfox/",
    "/an.yandex.ru/",
    "/yandex.ru/ads/",
    "vast_url=",
    "vasturl=",
    "adtagurl=",
    "ad_tag=",
    "adtag=",
    "ad_type=video",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CompiledFilterRule {
    pub pattern: String,
    pub kind: String,
    #[serde(default)]
    pub exception: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub third_party: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub resource_types: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub domains: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub excluded_domains: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilterSourceStatus {
    pub id: String,
    pub name: String,
    pub license: String,
    pub rule_count: usize,
    pub ok: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FilterCacheFile {
    pub version: u32,
    pub updated_at_ms: u64,
    #[serde(default)]
    pub sources: Vec<FilterSourceStatus>,
    #[serde(default)]
    pub rules: Vec<CompiledFilterRule>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdblockDiagnosticEntry {
    pub host: String,
    pub path_prefix: String,
    pub category: String,
    pub resource_type: String,
    pub action: String,
    pub count: u32,
    pub last_seen_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IncomingDiagnosticPayload {
    pub host: String,
    #[serde(default)]
    pub path_prefix: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub resource_type: String,
    #[serde(default)]
    pub action: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ChromiumAdblockDetection {
    pub active: bool,
    pub profile_name: Option<String>,
    pub extension_name: Option<String>,
    pub disabled_found: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdblockStatusInfo {
    pub builtin_domain_count: usize,
    pub cached_rule_count: usize,
    pub cached_exception_count: usize,
    pub last_updated_ms: Option<u64>,
    pub sources: Vec<FilterSourceStatus>,
    pub firefox_ublock_installed: bool,
    pub chrome_adblock: ChromiumAdblockDetection,
    pub edge_adblock: ChromiumAdblockDetection,
    pub recent_diagnostics: Vec<AdblockDiagnosticEntry>,
}

static DIAGNOSTICS_STORE: OnceLock<Mutex<Vec<AdblockDiagnosticEntry>>> = OnceLock::new();

fn diagnostics_store() -> &'static Mutex<Vec<AdblockDiagnosticEntry>> {
    DIAGNOSTICS_STORE.get_or_init(|| Mutex::new(Vec::new()))
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn host_matches_domain(host: &str, domain: &str) -> bool {
    let normalized = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if normalized.is_empty() || domain.is_empty() {
        return false;
    }
    normalized == domain
        || (normalized.len() > domain.len()
            && normalized.ends_with(domain)
            && normalized.as_bytes()[normalized.len() - domain.len() - 1] == b'.')
}

pub fn is_protected_host(host: &str) -> bool {
    PROTECTED_ALLOW_DOMAINS
        .iter()
        .any(|&domain| host_matches_domain(host, domain))
}

pub fn is_media_stream_url(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
    let without_query = lower.split('?').next().unwrap_or(&lower);
    let without_hash = without_query.split('#').next().unwrap_or(without_query);
    MEDIA_STREAM_EXTENSIONS
        .iter()
        .any(|ext| without_hash.ends_with(ext))
}

pub fn is_blocked_ad_host(host: &str) -> bool {
    let normalized = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if normalized.is_empty() || is_protected_host(&normalized) {
        return false;
    }
    AD_BLOCK_DOMAINS
        .iter()
        .any(|&domain| host_matches_domain(&normalized, domain))
}

/// Определяет, является ли URL подтверждённым рекламным медиапотоком (например, pre-roll MP4/M3U8
/// с рекламного домена или по явному VAST/pre-roll пути). Обычные фильмы и сериалы не блокируются.
pub fn is_confirmed_ad_media_url(url: &Url) -> bool {
    if let Some(host) = url.host_str() {
        if is_protected_host(host) {
            return false;
        }
        if is_blocked_ad_host(host) {
            return true;
        }
    }

    let lower = url.as_str().to_ascii_lowercase();
    CONFIRMED_AD_MEDIA_MARKERS
        .iter()
        .any(|marker| lower.contains(marker))
}

/// Проверяет, нужно ли заблокировать навигацию встроенного окна WebView2/WKWebView
/// (например, редирект кликандера на рекламный домен или подтверждённый рекламный медиапоток).
pub fn is_blocked_navigation_url(url: &Url) -> bool {
    match url.scheme() {
        "about" | "data" | "blob" => return false,
        "http" | "https" => {}
        _ => return true,
    }

    if let Some(host) = url.host_str() {
        if is_protected_host(host) {
            return false;
        }
    }

    if is_confirmed_ad_media_url(url) {
        return true;
    }

    if is_media_stream_url(url.as_str()) {
        return false;
    }

    let lower = url.as_str().to_ascii_lowercase();
    lower.contains("/popunder")
        || lower.contains("/clickunder")
        || lower.contains("popunder.js")
        || lower.contains("clickunder.js")
        || lower.contains("/adsbygoogle")
        || lower.contains("/pagead/")
}

/// Безопасно очищает путь для диагностики: удаляет query string, hash, возможные
/// секретные параметры и длинные токен-подобные сегменты (>= 24 символов).
pub fn sanitize_diagnostic_path(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_query = trimmed.split('?').next().unwrap_or(trimmed);
    let without_hash = without_query.split('#').next().unwrap_or(without_query);

    let mut sanitized_segments: Vec<String> = Vec::new();
    for segment in without_hash.split('/') {
        if segment.is_empty() {
            continue;
        }
        let lower = segment.to_ascii_lowercase();
        let looks_like_secret = segment.len() >= 24
            && segment
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'=');
        let has_sensitive_name = lower.contains("token")
            || lower.contains("apikey")
            || lower.contains("api_key")
            || lower.contains("cookie")
            || lower.contains("session")
            || lower.contains("auth");

        if looks_like_secret || has_sensitive_name {
            sanitized_segments.push("<redacted>".to_string());
        } else {
            let clean: String = segment
                .chars()
                .filter(|c| c.is_ascii_graphic() && !c.is_control())
                .take(32)
                .collect();
            if !clean.is_empty() {
                sanitized_segments.push(clean);
            }
        }
        if sanitized_segments.len() >= 4 {
            break;
        }
    }

    if sanitized_segments.is_empty() {
        "/".to_string()
    } else {
        let joined = format!("/{}", sanitized_segments.join("/"));
        joined.chars().take(96).collect()
    }
}

fn sanitize_diagnostic_label(raw: &str, fallback: &str) -> String {
    let clean: String = raw
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-' || *c == '.')
        .take(40)
        .collect();
    if clean.is_empty() {
        fallback.to_string()
    } else {
        clean.to_ascii_lowercase()
    }
}

pub fn record_diagnostic_event(payload: IncomingDiagnosticPayload) {
    let host: String = payload
        .host
        .trim()
        .trim_end_matches('.')
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-')
        .take(120)
        .collect();
    if host.is_empty() || host == "127.0.0.1" || host == "localhost" {
        return;
    }

    let path_prefix = sanitize_diagnostic_path(&payload.path_prefix);
    let category = sanitize_diagnostic_label(&payload.category, "other");
    let resource_type = sanitize_diagnostic_label(&payload.resource_type, "other");
    let action = match payload.action.trim().to_ascii_lowercase().as_str() {
        "observed_suspicious" => "observed_suspicious".to_string(),
        _ => "blocked".to_string(),
    };
    let now = now_unix_ms();

    if let Ok(mut guard) = diagnostics_store().lock() {
        if let Some(existing) = guard.iter_mut().find(|entry| {
            entry.host == host
                && entry.path_prefix == path_prefix
                && entry.category == category
                && entry.resource_type == resource_type
                && entry.action == action
        }) {
            existing.count = existing.count.saturating_add(1);
            existing.last_seen_ms = now;
            return;
        }

        if guard.len() >= MAX_DIAGNOSTIC_ENTRIES {
            guard.remove(0);
        }
        guard.push(AdblockDiagnosticEntry {
            host,
            path_prefix,
            category,
            resource_type,
            action,
            count: 1,
            last_seen_ms: now,
        });
    }
}

pub fn get_diagnostic_events() -> Vec<AdblockDiagnosticEntry> {
    let mut entries = diagnostics_store()
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_default();
    entries.sort_by(|a, b| b.last_seen_ms.cmp(&a.last_seen_ms));
    entries
}

pub fn clear_diagnostic_events() {
    if let Ok(mut guard) = diagnostics_store().lock() {
        guard.clear();
    }
}

fn is_valid_hostname_pattern(raw: &str) -> bool {
    if raw.len() < 4 || raw.len() > 253 || !raw.contains('.') {
        return false;
    }
    raw.split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    })
}

/// Разбирает подмножество сетевых правил EasyList / RU AdList / AdGuard Filter
/// с сохранением семантики `@@`-исключений, `$third-party`, `$domain=...` и типов ресурсов.
/// Косметические правила (`##`, `#@#`, `#?#`) и небезопасные модификаторы корректно пропускаются.
pub fn parse_filter_list_text(text: &str, max_rules: usize) -> Vec<CompiledFilterRule> {
    let mut exceptions: Vec<CompiledFilterRule> = Vec::new();
    let mut blocks: Vec<CompiledFilterRule> = Vec::new();
    let mut seen_keys: HashSet<String> = HashSet::new();

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty()
            || line.starts_with('!')
            || line.starts_with('[')
            || line.contains("##")
            || line.contains("#@#")
            || line.contains("#?#")
            || line.contains("#$#")
            || line.contains("#%#")
        {
            continue;
        }

        let (exception, body_with_opts) = if let Some(rest) = line.strip_prefix("@@") {
            (true, rest)
        } else {
            (false, line)
        };

        // Пропускаем чистые regex-правила /.../
        if body_with_opts.starts_with('/') && body_with_opts.ends_with('/') {
            continue;
        }

        let (raw_pattern, raw_opts) = match body_with_opts.split_once('$') {
            Some((p, o)) => (p.trim(), Some(o.trim())),
            None => (body_with_opts.trim(), None),
        };

        if raw_pattern.is_empty() || (raw_pattern.contains('*') && raw_pattern.len() < 10) {
            continue;
        }

        let mut third_party: Option<bool> = None;
        let mut resource_types: Vec<String> = Vec::new();
        let mut domains: Vec<String> = Vec::new();
        let mut excluded_domains: Vec<String> = Vec::new();
        let mut unsupported_modifier = false;

        if let Some(opts) = raw_opts {
            for opt in opts.split(',') {
                let token = opt.trim().to_ascii_lowercase();
                if token.is_empty() {
                    continue;
                }
                if let Some(dom_list) = token.strip_prefix("domain=") {
                    for entry in dom_list.split('|') {
                        let d = entry.trim();
                        if let Some(neg) = d.strip_prefix('~') {
                            if is_valid_hostname_pattern(neg) {
                                excluded_domains.push(neg.to_string());
                            }
                        } else if is_valid_hostname_pattern(d) {
                            domains.push(d.to_string());
                        }
                    }
                    continue;
                }
                match token.as_str() {
                    "third-party" | "3p" => third_party = Some(true),
                    "~third-party" | "1p" | "first-party" => third_party = Some(false),
                    "script" => resource_types.push("script".to_string()),
                    "xmlhttprequest" | "xhr" => resource_types.push("xmlhttprequest".to_string()),
                    "subdocument" | "frame" => resource_types.push("subdocument".to_string()),
                    "media" => resource_types.push("media".to_string()),
                    "image" => resource_types.push("image".to_string()),
                    "popup" => resource_types.push("popup".to_string()),
                    "important" | "all" | "match-case" => {}
                    // Игнорируем правила с модификаторами, семантику которых нельзя безопасно
                    // воспроизвести простым сетевым фильтром (например, $csp, $redirect, $removeparam).
                    _ => {
                        unsupported_modifier = true;
                        break;
                    }
                }
            }
        }

        if unsupported_modifier {
            continue;
        }

        let rule_opt = if let Some(after_anchor) = raw_pattern.strip_prefix("||") {
            let trimmed = after_anchor
                .trim_end_matches('^')
                .trim_end_matches('|')
                .to_ascii_lowercase();
            if trimmed.is_empty() || trimmed.contains('*') || trimmed.contains('^') {
                None
            } else if let Some((host_part, path_part)) = trimmed.split_once('/') {
                if !is_valid_hostname_pattern(host_part) || is_protected_host(host_part) {
                    None
                } else if path_part.is_empty() {
                    Some(CompiledFilterRule {
                        pattern: host_part.to_string(),
                        kind: "domain".to_string(),
                        exception,
                        third_party,
                        resource_types,
                        domains,
                        excluded_domains,
                    })
                } else {
                    Some(CompiledFilterRule {
                        pattern: format!("{}/{}", host_part, path_part),
                        kind: "path".to_string(),
                        exception,
                        third_party,
                        resource_types,
                        domains,
                        excluded_domains,
                    })
                }
            } else if is_valid_hostname_pattern(&trimmed) && !is_protected_host(&trimmed) {
                Some(CompiledFilterRule {
                    pattern: trimmed,
                    kind: "domain".to_string(),
                    exception,
                    third_party,
                    resource_types,
                    domains,
                    excluded_domains,
                })
            } else {
                None
            }
        } else if raw_pattern.starts_with('/') && !raw_pattern.contains('*') && !raw_pattern.contains('^') {
            let lowered = raw_pattern.to_ascii_lowercase();
            // Для правил без доменного якоря требуем явный рекламный контекст, чтобы не сломать видеопотоки
            let safe_path = lowered.len() >= 8
                && (lowered.contains("vast")
                    || lowered.contains("vpaid")
                    || lowered.contains("vmap")
                    || lowered.contains("preroll")
                    || lowered.contains("midroll")
                    || lowered.contains("postroll")
                    || lowered.contains("popunder")
                    || lowered.contains("clickunder")
                    || lowered.contains("adfox")
                    || lowered.contains("pagead")
                    || lowered.contains("adsbygoogle")
                    || lowered.contains("adserver")
                    || lowered.contains("teaser"));
            if safe_path {
                Some(CompiledFilterRule {
                    pattern: lowered,
                    kind: "path".to_string(),
                    exception,
                    third_party,
                    resource_types,
                    domains,
                    excluded_domains,
                })
            } else {
                None
            }
        } else {
            None
        };

        let Some(rule) = rule_opt else {
            continue;
        };

        // Не дублируем домены, которые уже присутствуют в базовом списке AD_BLOCK_DOMAINS (без особых условий)
        if !rule.exception
            && rule.kind == "domain"
            && rule.third_party.is_none()
            && rule.resource_types.is_empty()
            && rule.domains.is_empty()
            && rule.excluded_domains.is_empty()
            && is_blocked_ad_host(&rule.pattern)
        {
            continue;
        }

        let dedup_key = format!(
            "{}|{}|{}|{:?}|{:?}|{:?}",
            rule.exception,
            rule.kind,
            rule.pattern,
            rule.third_party,
            rule.resource_types,
            rule.domains
        );
        if !seen_keys.insert(dedup_key) {
            continue;
        }

        if rule.exception {
            exceptions.push(rule);
        } else {
            blocks.push(rule);
        }
    }

    // Приоритет: сохраняем исключения (@@) + видео/VAST/медиа/third-party правила в пределах лимита
    blocks.sort_by_key(|rule| {
        let p = &rule.pattern;
        let is_video_priority = p.contains("vast")
            || p.contains("vpaid")
            || p.contains("roll")
            || p.contains("video")
            || p.contains("adfox")
            || p.contains("yandex")
            || p.contains("rtb")
            || rule.resource_types.iter().any(|t| t == "media" || t == "xmlhttprequest");
        if is_video_priority { 0u8 } else { 1u8 }
    });

    let mut out: Vec<CompiledFilterRule> = Vec::with_capacity(max_rules);
    let exc_cap = (max_rules / 4).max(32);
    for rule in exceptions.into_iter().take(exc_cap) {
        out.push(rule);
    }
    let remaining = max_rules.saturating_sub(out.len());
    for rule in blocks.into_iter().take(remaining) {
        out.push(rule);
    }
    out
}

fn filter_cache_path(app: &AppHandle) -> Result<PathBuf, String> {
    let base_dir = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("Не удалось получить каталог данных CineScope: {}", err))?;
    Ok(base_dir.join("adblock").join("filter-cache.json"))
}

pub fn load_cached_filter_rules(app: &AppHandle) -> FilterCacheFile {
    let Ok(path) = filter_cache_path(app) else {
        return FilterCacheFile::default();
    };
    let Ok(raw) = fs::read_to_string(&path) else {
        return FilterCacheFile::default();
    };
    let Ok(parsed) = serde_json::from_str::<FilterCacheFile>(&raw) else {
        return FilterCacheFile::default();
    };
    if parsed.version != FILTER_CACHE_VERSION {
        return FilterCacheFile::default();
    }
    parsed
}

fn save_cached_filter_rules(app: &AppHandle, cache: &FilterCacheFile) -> Result<(), String> {
    let path = filter_cache_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("Не удалось создать каталог кэша фильтров: {}", err))?;
    }
    let tmp_path = path.with_extension("json.tmp");
    let serialized = serde_json::to_string(cache)
        .map_err(|err| format!("Не удалось сериализовать кэш фильтров: {}", err))?;
    fs::write(&tmp_path, serialized)
        .map_err(|err| format!("Не удалось записать временный файл фильтров: {}", err))?;
    #[cfg(target_os = "windows")]
    {
        if path.exists() {
            let _ = fs::remove_file(&path);
        }
    }
    fs::rename(&tmp_path, &path)
        .map_err(|err| format!("Не удалось сохранить кэш фильтров: {}", err))?;
    Ok(())
}

fn is_allowlisted_adblock_download_host(host: Option<&str>) -> bool {
    let Some(h) = host.map(|v| v.to_ascii_lowercase()) else {
        return false;
    };
    matches!(
        h.as_str(),
        "easylist.to"
            | "raw.githubusercontent.com"
            | "filters.adtidy.org"
            | "addons.mozilla.org"
            | "addons.cdn.mozilla.net"
    )
}

fn build_adblock_download_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    let policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 4 {
            return attempt.stop();
        }
        let next = attempt.url();
        if next.scheme() == "https"
            && next.port().is_none()
            && next.username().is_empty()
            && next.password().is_none()
            && is_allowlisted_adblock_download_host(next.host_str())
        {
            attempt.follow()
        } else {
            attempt.stop()
        }
    });

    reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .redirect(policy)
        .build()
        .map_err(|err| format!("Не удалось создать HTTP-клиент обновления фильтров: {}", err))
}

async fn download_bounded_bytes(
    client: &reqwest::Client,
    url: &str,
    max_bytes: usize,
) -> Result<Vec<u8>, String> {
    let mut response = client
        .get(url)
        .header("Accept", "*/*")
        .send()
        .await
        .map_err(|err| format!("Ошибка загрузки {}: {}", url, err))?;

    if !response.status().is_success() {
        return Err(format!("HTTP {} при загрузке {}", response.status(), url));
    }

    if let Some(len) = response.content_length() {
        if len as usize > max_bytes {
            return Err("Превышен допустимый размер загружаемого файла.".to_string());
        }
    }

    let mut out = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|err| format!("Ошибка чтения ответа: {}", err))?
    {
        if out.len().saturating_add(chunk.len()) > max_bytes {
            return Err("Превышен допустимый размер загружаемого файла.".to_string());
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

/// Загружает и компилирует актуальные списки EasyList / RU AdList / AdGuard Base & Russian Filter
/// напрямую по HTTPS без прокси и VPN. При сетевой ошибке сохраняет существующий локальный кэш.
pub async fn refresh_filter_lists(app: &AppHandle) -> Result<AdblockStatusInfo, String> {
    let client = build_adblock_download_client(15)?;
    let mut combined_rules: Vec<CompiledFilterRule> = Vec::new();
    let mut source_statuses: Vec<FilterSourceStatus> = Vec::new();
    let mut succeeded = 0usize;

    for spec in FILTER_LIST_SOURCES {
        match download_bounded_bytes(&client, spec.url, MAX_FILTER_LIST_BYTES).await {
            Ok(bytes) => {
                let text = String::from_utf8_lossy(&bytes);
                let parsed = parse_filter_list_text(&text, spec.max_rules);
                let count = parsed.len();
                combined_rules.extend(parsed);
                source_statuses.push(FilterSourceStatus {
                    id: spec.id.to_string(),
                    name: spec.name.to_string(),
                    license: spec.license.to_string(),
                    rule_count: count,
                    ok: count > 0,
                });
                if count > 0 {
                    succeeded += 1;
                }
            }
            Err(_) => {
                source_statuses.push(FilterSourceStatus {
                    id: spec.id.to_string(),
                    name: spec.name.to_string(),
                    license: spec.license.to_string(),
                    rule_count: 0,
                    ok: false,
                });
            }
        }
    }

    if succeeded == 0 {
        return Err(
            "Не удалось обновить списки фильтрации (нет сети или серверы списков недоступны). Используется встроенный резервный список."
                .to_string(),
        );
    }

    // Дедуплицируем объединённый набор и ограничиваем общий размер для быстрого запуска WebView
    let mut seen: HashSet<String> = HashSet::new();
    let mut final_rules: Vec<CompiledFilterRule> = Vec::new();
    for rule in combined_rules {
        let key = format!(
            "{}|{}|{}|{:?}|{:?}",
            rule.exception, rule.kind, rule.pattern, rule.third_party, rule.resource_types
        );
        if seen.insert(key) {
            final_rules.push(rule);
            if final_rules.len() >= MAX_COMPILED_FILTER_RULES {
                break;
            }
        }
    }

    let cache = FilterCacheFile {
        version: FILTER_CACHE_VERSION,
        updated_at_ms: now_unix_ms(),
        sources: source_statuses,
        rules: final_rules,
    };
    save_cached_filter_rules(app, &cache)?;

    Ok(get_adblock_status(app))
}

/// Генерирует скрипт защиты от всплывающих окон, кликандеров, VAST/VPAID/VMAP/pre-roll видеорекламы,
/// рекламных медиафайлов, баннеров и сторонних плавающих Telegram-виджетов для встроенного окна WebView2/WKWebView.
pub fn build_player_guard_script() -> String {
    let domains_json =
        serde_json::to_string(AD_BLOCK_DOMAINS).unwrap_or_else(|_| "[]".to_string());

    let template = r###"
(() => {
  if (window.__cinescopeAdGuardInstalled) return;
  window.__cinescopeAdGuardInstalled = true;

  const BLOCKED_DOMAINS = __DOMAINS_JSON__;
  const EXTRA_RULES = /*__EXTRA_RULES_JSON__*/ [];
  const DIAG_ENDPOINT = /*__DIAG_ENDPOINT_JSON__*/ "";
  const PROTECTED_DOMAINS = [
    'kinopoiskapiunofficial.tech',
    'avatars.mds.yandex.net',
    'st.kp.yandex.net',
    '127.0.0.1',
    'localhost',
  ];

  const MEDIA_EXT_RE = /\.(m3u8|mp4|m4s|m4v|ts|mpd|webm|vtt|srt|aac)(\?|$|#)/i;
  const VAST_URL_RE = /(\/vast(\.xml|\.json|\b|[/?_-])|\/getvast\b|\/vpaid\b|\/vmap(\.xml|\b|[/?_-])|\/preroll\b|\/pre-roll\b|\/midroll\b|\/mid-roll\b|\/postroll\b|\/post-roll\b|\/adbreak\b|\/ad-break\b|\/ads\/vast|\/xml\/vast|vast_url=|vasturl=|adtagurl=|ad_tag=|adtag=|ad_type=video|gampad\/ads|imasdk\.googleapis|pubads\.g\.doubleclick|\/adfox\/|an\.yandex\.ru\/meta|yandex\.ru\/ads\/|yastatic\.net\/pcode\/adfox)/i;
  const AD_MEDIA_PATH_RE = /(\/(preroll|pre-roll|midroll|mid-roll|postroll|post-roll|vast|vpaid|vmap|ad_video|video_ad|advideo|ads_video|promo_roll|adbreak|ad-break)(\/|\.|-|_|\?|$)|\/ads?\/(video|creative|media|spot|roll|vast)\/|\/adfox\/|an\.yandex\.ru\/|yandex\.ru\/ads\/)/i;
  const AD_PATH_RE = /(\/popunder|\/clickunder|popunder\.js|clickunder\.js|\/adsbygoogle|\/pagead\/|\/adserver\/|\/vast\.xml|\/rtb\/|\/teasers?\/|\/adfox\/|yandex\.ru\/ads\/|yastatic\.net\/pcode\/adfox)/i;
  const AD_JSON_HINT_RE = /(\/adfox\/|an\.yandex\.ru\/meta|yandex\.ru\/ads\/|vast\.json|format=json)/i;
  const EMPTY_VAST_XML = '<?xml version="1.0" encoding="UTF-8"?><VAST version="3.0"></VAST>';
  const EMPTY_AD_JSON = '{}';

  const rawFetchRef = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;
  const diagnosticsBuffer = [];
  const diagnosticsSentKeys = new Set();

  try {
    window.__cinescopeAdDiagnostics = diagnosticsBuffer;
  } catch {
    // Игнорируем
  }

  function normalizeHost(hostname) {
    if (!hostname) return '';
    return String(hostname).trim().replace(/\.+$/, '').toLowerCase();
  }

  function hostMatches(hostname, domain) {
    const h = normalizeHost(hostname);
    if (!h || !domain) return false;
    return h === domain || (h.length > domain.length && h.endsWith('.' + domain));
  }

  function isProtectedHost(hostname) {
    const h = normalizeHost(hostname);
    if (!h) return false;
    for (let i = 0; i < PROTECTED_DOMAINS.length; i++) {
      if (hostMatches(h, PROTECTED_DOMAINS[i])) return true;
    }
    return false;
  }

  function isBlockedHost(hostname) {
    const h = normalizeHost(hostname);
    if (!h || isProtectedHost(h)) return false;
    for (let i = 0; i < BLOCKED_DOMAINS.length; i++) {
      if (hostMatches(h, BLOCKED_DOMAINS[i])) {
        return true;
      }
    }
    return false;
  }

  function parseSafeUrl(raw) {
    if (!raw || typeof raw !== 'string') return null;
    try {
      return new URL(raw, window.location.href);
    } catch {
      return null;
    }
  }

  function sanitizeDiagPath(pathname) {
    const raw = String(pathname || '/').split('?')[0].split('#')[0];
    const parts = raw.split('/').filter(Boolean).slice(0, 4);
    const cleaned = [];
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i];
      const low = seg.toLowerCase();
      const secretLike =
        (seg.length >= 24 && /^[a-z0-9_\-=]+$/i.test(seg)) ||
        low.includes('token') ||
        low.includes('apikey') ||
        low.includes('api_key') ||
        low.includes('cookie') ||
        low.includes('session') ||
        low.includes('auth');
      cleaned.push(secretLike ? '<redacted>' : seg.slice(0, 32));
    }
    return cleaned.length ? '/' + cleaned.join('/') : '/';
  }

  function recordDiagnostic(parsedUrl, category, resourceType, action) {
    if (!parsedUrl || !parsedUrl.hostname) return;
    const host = normalizeHost(parsedUrl.hostname);
    if (!host || host === '127.0.0.1' || host === 'localhost') return;
    const pathPrefix = sanitizeDiagPath(parsedUrl.pathname);
    const entry = {
      host,
      pathPrefix,
      category: category || 'other',
      resourceType: resourceType || 'other',
      action: action || 'blocked',
    };

    if (diagnosticsBuffer.length >= 100) {
      diagnosticsBuffer.shift();
    }
    diagnosticsBuffer.push(entry);

    if (!DIAG_ENDPOINT || !rawFetchRef) return;
    const dedupKey = `${entry.host}|${entry.pathPrefix}|${entry.category}|${entry.resourceType}|${entry.action}`;
    if (diagnosticsSentKeys.has(dedupKey)) return;
    if (diagnosticsSentKeys.size > 150) diagnosticsSentKeys.clear();
    diagnosticsSentKeys.add(dedupKey);

    try {
      rawFetchRef(DIAG_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify(entry),
        keepalive: true,
        mode: 'cors',
        credentials: 'omit',
      }).catch(() => {});
    } catch {
      // Игнорируем сбои диагностики
    }
  }

  function isThirdPartyHost(reqHost, pageHost) {
    const a = normalizeHost(reqHost);
    const b = normalizeHost(pageHost);
    if (!a || !b) return false;
    if (a === b) return false;
    const aParts = a.split('.');
    const bParts = b.split('.');
    if (aParts.length >= 2 && bParts.length >= 2) {
      const aRoot = aParts.slice(-2).join('.');
      const bRoot = bParts.slice(-2).join('.');
      return aRoot !== bRoot;
    }
    return a !== b;
  }

  function matchesCompiledRule(rule, parsed, fullLower, pageHost, isThirdParty, resourceType, isMedia) {
    if (!rule || !rule.pattern) return false;

    if (typeof rule.thirdParty === 'boolean' && rule.thirdParty !== isThirdParty) {
      return false;
    }

    if (Array.isArray(rule.domains) && rule.domains.length > 0) {
      let pageMatched = false;
      for (let i = 0; i < rule.domains.length; i++) {
        if (hostMatches(pageHost, rule.domains[i])) {
          pageMatched = true;
          break;
        }
      }
      if (!pageMatched) return false;
    }

    if (Array.isArray(rule.excludedDomains) && rule.excludedDomains.length > 0) {
      for (let i = 0; i < rule.excludedDomains.length; i++) {
        if (hostMatches(pageHost, rule.excludedDomains[i])) {
          return false;
        }
      }
    }

    if (Array.isArray(rule.resourceTypes) && rule.resourceTypes.length > 0) {
      if (!resourceType || rule.resourceTypes.indexOf(resourceType) === -1) {
        return false;
      }
    } else if (isMedia && rule.kind !== 'domain') {
      // Без явного $media не применяем общие path-правила внешних списков к обычным видеопотокам
      return false;
    }

    if (rule.kind === 'domain') {
      return hostMatches(parsed.hostname, rule.pattern);
    }
    return fullLower.indexOf(rule.pattern) !== -1;
  }

  function evaluateAdUrl(raw, resourceType) {
    if (!raw || typeof raw !== 'string') return { blocked: false, reason: null, parsed: null };
    if (DIAG_ENDPOINT && raw.indexOf(DIAG_ENDPOINT) === 0) {
      return { blocked: false, reason: null, parsed: null };
    }
    const parsed = parseSafeUrl(raw);
    if (!parsed) return { blocked: false, reason: null, parsed: null };
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { blocked: false, reason: null, parsed };
    }
    if (isProtectedHost(parsed.hostname)) {
      return { blocked: false, reason: null, parsed };
    }

    const full = parsed.href;
    const fullLower = full.toLowerCase();
    const isMedia = MEDIA_EXT_RE.test(full);
    const pageHost = (window.location && window.location.hostname) || '';
    const thirdParty = isThirdPartyHost(parsed.hostname, pageHost);

    // 1. Сначала проверяем @@-исключения из списков фильтрации
    if (Array.isArray(EXTRA_RULES) && EXTRA_RULES.length > 0) {
      for (let i = 0; i < EXTRA_RULES.length; i++) {
        const rule = EXTRA_RULES[i];
        if (!rule || !rule.exception) continue;
        if (matchesCompiledRule(rule, parsed, fullLower, pageHost, thirdParty, resourceType, isMedia)) {
          return { blocked: false, reason: 'exception', parsed };
        }
      }
    }

    // 2. Подтверждённый рекламный хост блокируется ВСЕГДА (включая рекламные .mp4/.m3u8)
    if (isBlockedHost(parsed.hostname)) {
      return { blocked: true, reason: isMedia ? 'ad_media' : 'domain', parsed };
    }

    // 3. Явные VAST/VPAID/VMAP и рекламные медиа-пути блокируются даже при расширении .mp4/.m3u8
    if (VAST_URL_RE.test(full)) {
      return { blocked: true, reason: isMedia ? 'ad_media' : 'vast', parsed };
    }
    if (isMedia && AD_MEDIA_PATH_RE.test(full)) {
      return { blocked: true, reason: 'ad_media', parsed };
    }

    // 4. Скомпилированные правила EasyList / RU AdList / AdGuard (с учётом $third-party и $media)
    if (Array.isArray(EXTRA_RULES) && EXTRA_RULES.length > 0) {
      for (let i = 0; i < EXTRA_RULES.length; i++) {
        const rule = EXTRA_RULES[i];
        if (!rule || rule.exception) continue;
        if (matchesCompiledRule(rule, parsed, fullLower, pageHost, thirdParty, resourceType, isMedia)) {
          return { blocked: true, reason: 'filter_rule', parsed };
        }
      }
    }

    // 5. Обычные медиапотоки (фильм, сериал, сегменты .ts/.m4s, субтитры .vtt/.srt) пропускаем
    if (isMedia) {
      return { blocked: false, reason: null, parsed };
    }

    // 6. Не-медиа рекламные пути (попандеры, тизеры, adserver)
    if (AD_PATH_RE.test(full)) {
      return { blocked: true, reason: 'ad_path', parsed };
    }

    return { blocked: false, reason: null, parsed };
  }

  function isBlockedAdUrl(raw, resourceType) {
    const verdict = evaluateAdUrl(raw, resourceType);
    if (verdict.blocked) {
      recordDiagnostic(verdict.parsed, verdict.reason, resourceType || 'other', 'blocked');
    }
    return verdict.blocked;
  }

  function isVastLikeUrl(raw) {
    if (!raw || typeof raw !== 'string') return false;
    return VAST_URL_RE.test(raw);
  }

  function isJsonAdUrl(raw) {
    if (!raw || typeof raw !== 'string') return false;
    return AD_JSON_HINT_RE.test(raw);
  }

  function isExternalOrigin(raw) {
    const parsed = parseSafeUrl(raw);
    if (!parsed) return true;
    return parsed.origin !== window.location.origin;
  }

  function isNewWindowTarget(target) {
    const t = String(target || '').trim().toLowerCase();
    return t !== '' && t !== '_self' && t !== '_parent' && t !== '_top';
  }

  // 1. Полная блокировка window.open (попапы и попандеры)
  const blockedWindowOpen = function (url) {
    const parsed = parseSafeUrl(typeof url === 'string' ? url : '');
    if (parsed) {
      recordDiagnostic(parsed, 'popup', 'popup', 'blocked');
    }
    return null;
  };
  try {
    Object.defineProperty(window, 'open', {
      configurable: true,
      writable: true,
      value: blockedWindowOpen,
    });
  } catch {
    try {
      window.open = blockedWindowOpen;
    } catch {
      // Игнорируем, если страница запретила переопределение
    }
  }

  // Блокируем спам-уведомления
  try {
    if (typeof window.Notification !== 'undefined') {
      Object.defineProperty(window.Notification, 'requestPermission', {
        configurable: true,
        writable: true,
        value: () => Promise.resolve('denied'),
      });
    }
  } catch {
    // Игнорируем
  }

  // 2. Блокируем программные клики по скрытым/внешним <a target="_blank"> и рекламным ссылкам
  try {
    const origAnchorClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function (...args) {
      const href = this.getAttribute('href') || this.href || '';
      const target = this.getAttribute('target') || this.target || '';
      if (isBlockedAdUrl(href, 'popup') || (isNewWindowTarget(target) && isExternalOrigin(href))) {
        return;
      }
      return origAnchorClick.apply(this, args);
    };
  } catch {
    // Игнорируем
  }

  // 3. Блокируем скрытые формы-попандеры <form target="_blank">
  try {
    const origFormSubmit = HTMLFormElement.prototype.submit;
    HTMLFormElement.prototype.submit = function (...args) {
      const action = this.getAttribute('action') || this.action || '';
      const target = this.getAttribute('target') || this.target || '';
      if (isBlockedAdUrl(action, 'popup') || (isNewWindowTarget(target) && isExternalOrigin(action))) {
        return;
      }
      return origFormSubmit.apply(this, args);
    };
  } catch {
    // Игнорируем
  }

  // 4. Перехват fetch(), XMLHttpRequest и navigator.sendBeacon
  try {
    const origFetch = window.fetch;
    if (typeof origFetch === 'function') {
      window.fetch = function (input, init) {
        const reqUrl =
          typeof input === 'string'
            ? input
            : input && typeof input === 'object' && 'url' in input
              ? input.url
              : '';
        const resourceType = MEDIA_EXT_RE.test(reqUrl) ? 'media' : 'xmlhttprequest';
        if (isBlockedAdUrl(reqUrl, resourceType)) {
          if (isJsonAdUrl(reqUrl)) {
            return Promise.resolve(
              new Response(EMPTY_AD_JSON, {
                status: 200,
                headers: { 'Content-Type': 'application/json; charset=utf-8' },
              }),
            );
          }
          if (isVastLikeUrl(reqUrl)) {
            return Promise.resolve(
              new Response(EMPTY_VAST_XML, {
                status: 200,
                headers: { 'Content-Type': 'application/xml; charset=utf-8' },
              }),
            );
          }
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        return origFetch.call(this, input, init);
      };
    }
  } catch {
    // Игнорируем
  }

  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const origSendBeacon = navigator.sendBeacon.bind(navigator);
      navigator.sendBeacon = function (url, data) {
        const urlStr = typeof url === 'string' ? url : String(url || '');
        if (isBlockedAdUrl(urlStr, 'xmlhttprequest')) {
          return true;
        }
        return origSendBeacon(url, data);
      };
    }
  } catch {
    // Игнорируем
  }

  try {
    const origXhrOpen = XMLHttpRequest.prototype.open;
    const origXhrSend = XMLHttpRequest.prototype.send;
    const origXhrSetHeader = XMLHttpRequest.prototype.setRequestHeader;
    const origXhrOverrideMime = XMLHttpRequest.prototype.overrideMimeType;
    const origXhrAbort = XMLHttpRequest.prototype.abort;

    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      const urlStr = typeof url === 'string' ? url : String(url || '');
      const resourceType = MEDIA_EXT_RE.test(urlStr) ? 'media' : 'xmlhttprequest';
      this.__cinescopeBlockedUrl = isBlockedAdUrl(urlStr, resourceType) ? urlStr : null;
      if (this.__cinescopeBlockedUrl) {
        return;
      }
      return origXhrOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
      if (this.__cinescopeBlockedUrl) {
        return;
      }
      return origXhrSetHeader.call(this, name, value);
    };
    if (typeof origXhrOverrideMime === 'function') {
      XMLHttpRequest.prototype.overrideMimeType = function (mime) {
        if (this.__cinescopeBlockedUrl) {
          return;
        }
        return origXhrOverrideMime.call(this, mime);
      };
    }
    if (typeof origXhrAbort === 'function') {
      XMLHttpRequest.prototype.abort = function () {
        if (this.__cinescopeBlockedUrl) {
          return;
        }
        return origXhrAbort.call(this);
      };
    }
    XMLHttpRequest.prototype.send = function (...args) {
      if (this.__cinescopeBlockedUrl) {
        const blockedUrl = this.__cinescopeBlockedUrl;
        const isJson = isJsonAdUrl(blockedUrl);
        const isVast = !isJson && isVastLikeUrl(blockedUrl);
        const body = isJson ? EMPTY_AD_JSON : isVast ? EMPTY_VAST_XML : '';
        try {
          Object.defineProperty(this, 'readyState', { configurable: true, value: 4 });
          Object.defineProperty(this, 'status', { configurable: true, value: 200 });
          Object.defineProperty(this, 'statusText', { configurable: true, value: 'OK' });
          Object.defineProperty(this, 'responseURL', { configurable: true, value: blockedUrl });
          Object.defineProperty(this, 'responseText', { configurable: true, value: body });
          Object.defineProperty(this, 'response', { configurable: true, value: body });
          if (isVast && typeof DOMParser !== 'undefined') {
            const xmlDoc = new DOMParser().parseFromString(body, 'application/xml');
            Object.defineProperty(this, 'responseXML', { configurable: true, value: xmlDoc });
          }
        } catch {
          // Игнорируем
        }
        setTimeout(() => {
          try {
            if (typeof this.dispatchEvent === 'function') {
              const readyEvt = typeof Event === 'function' ? new Event('readystatechange') : { type: 'readystatechange' };
              const loadEvt =
                typeof ProgressEvent === 'function'
                  ? new ProgressEvent('load')
                  : typeof Event === 'function'
                    ? new Event('load')
                    : { type: 'load' };
              const loadEndEvt =
                typeof ProgressEvent === 'function'
                  ? new ProgressEvent('loadend')
                  : typeof Event === 'function'
                    ? new Event('loadend')
                    : { type: 'loadend' };
              this.dispatchEvent(readyEvt);
              this.dispatchEvent(loadEvt);
              this.dispatchEvent(loadEndEvt);
            } else {
              if (typeof this.onreadystatechange === 'function') {
                this.onreadystatechange({ type: 'readystatechange' });
              }
              if (typeof this.onload === 'function') {
                this.onload({ type: 'load' });
              }
            }
          } catch {
            // Игнорируем
          }
        }, 0);
        return;
      }
      return origXhrSend.apply(this, args);
    };
  } catch {
    // Игнорируем
  }

  // 5. Нейтрализация рекламных <script>, <iframe>, <video>, <source> при вставке и присвоении src
  function resourceTypeForTag(tag) {
    if (tag === 'SCRIPT') return 'script';
    if (tag === 'IFRAME') return 'subdocument';
    if (tag === 'VIDEO' || tag === 'AUDIO' || tag === 'SOURCE') return 'media';
    return 'other';
  }

  function shouldNeutralizeNode(node) {
    if (!(node instanceof Element)) return false;
    const tag = node.tagName;
    if (tag === 'SCRIPT' || tag === 'IFRAME' || tag === 'SOURCE') {
      const src = node.getAttribute('src') || '';
      if (isBlockedAdUrl(src, resourceTypeForTag(tag))) {
        return true;
      }
    }
    return false;
  }

  function notifyBlockedElementError(node, alsoDispatchEnded) {
    if (!(node instanceof Element)) return;
    setTimeout(() => {
      try {
        if (typeof node.dispatchEvent === 'function') {
          const errEvt = typeof Event === 'function' ? new Event('error') : { type: 'error' };
          node.dispatchEvent(errEvt);
          if (alsoDispatchEnded) {
            const endedEvt = typeof Event === 'function' ? new Event('ended') : { type: 'ended' };
            node.dispatchEvent(endedEvt);
          }
        } else if (typeof node.onerror === 'function') {
          node.onerror({ type: 'error' });
        }
      } catch {
        // Игнорируем
      }
    }, 0);
  }

  function hardenSameOriginIframe(node) {
    if (!(node instanceof Element) || node.tagName !== 'IFRAME') return;
    try {
      const win = node.contentWindow;
      if (win && win !== window) {
        Object.defineProperty(win, 'open', {
          configurable: true,
          writable: true,
          value: blockedWindowOpen,
        });
      }
    } catch {
      // Cross-origin iframe — защищён собственным скриптом в all_frames
    }
  }

  // Перехват присвоения video.src / source.src / script.src / iframe.src
  try {
    if (typeof HTMLMediaElement !== 'undefined') {
      const mediaSrcDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
      if (mediaSrcDesc && typeof mediaSrcDesc.set === 'function' && mediaSrcDesc.configurable) {
        Object.defineProperty(HTMLMediaElement.prototype, 'src', {
          configurable: true,
          enumerable: mediaSrcDesc.enumerable,
          get: mediaSrcDesc.get,
          set: function (val) {
            if (typeof val === 'string' && isBlockedAdUrl(val, 'media')) {
              notifyBlockedElementError(this, true);
              return;
            }
            return mediaSrcDesc.set.call(this, val);
          },
        });
      }
    }
  } catch {
    // Игнорируем
  }

  try {
    if (typeof Element !== 'undefined' && typeof Element.prototype.setAttribute === 'function') {
      const origSetAttribute = Element.prototype.setAttribute;
      Element.prototype.setAttribute = function (name, value) {
        if (typeof name === 'string' && name.toLowerCase() === 'src') {
          const tag = this.tagName;
          if (tag === 'SCRIPT' || tag === 'IFRAME' || tag === 'VIDEO' || tag === 'SOURCE') {
            const valStr = typeof value === 'string' ? value : String(value || '');
            if (isBlockedAdUrl(valStr, resourceTypeForTag(tag))) {
              if (tag === 'SCRIPT') {
                notifyBlockedElementError(this, false);
              } else if (tag === 'VIDEO') {
                notifyBlockedElementError(this, true);
              }
              return;
            }
          }
        }
        return origSetAttribute.call(this, name, value);
      };
    }
  } catch {
    // Игнорируем
  }

  try {
    const origAppendChild = Node.prototype.appendChild;
    Node.prototype.appendChild = function (child) {
      if (shouldNeutralizeNode(child)) {
        if (child.tagName === 'SCRIPT') notifyBlockedElementError(child, false);
        return child;
      }
      const result = origAppendChild.call(this, child);
      hardenSameOriginIframe(child);
      return result;
    };
    const origInsertBefore = Node.prototype.insertBefore;
    Node.prototype.insertBefore = function (child, ref) {
      if (shouldNeutralizeNode(child)) {
        if (child.tagName === 'SCRIPT') notifyBlockedElementError(child, false);
        return child;
      }
      const result = origInsertBefore.call(this, child, ref);
      hardenSameOriginIframe(child);
      return result;
    };
    if (typeof Node.prototype.replaceChild === 'function') {
      const origReplaceChild = Node.prototype.replaceChild;
      Node.prototype.replaceChild = function (newChild, oldChild) {
        if (shouldNeutralizeNode(newChild)) {
          if (newChild.tagName === 'SCRIPT') notifyBlockedElementError(newChild, false);
          return oldChild;
        }
        const result = origReplaceChild.call(this, newChild, oldChild);
        hardenSameOriginIframe(newChild);
        return result;
      };
    }
  } catch {
    // Игнорируем
  }

  try {
    for (const methodName of ['append', 'prepend', 'before', 'after']) {
      if (typeof Element !== 'undefined' && typeof Element.prototype[methodName] === 'function') {
        const origMethod = Element.prototype[methodName];
        Element.prototype[methodName] = function (...nodes) {
          const allowed = [];
          for (let i = 0; i < nodes.length; i++) {
            const node = nodes[i];
            if (shouldNeutralizeNode(node)) {
              if (node.tagName === 'SCRIPT') notifyBlockedElementError(node, false);
              continue;
            }
            allowed.push(node);
          }
          if (allowed.length === 0) return;
          const result = origMethod.apply(this, allowed);
          for (let i = 0; i < allowed.length; i++) {
            hardenSameOriginIframe(allowed[i]);
          }
          return result;
        };
      }
    }
  } catch {
    // Игнорируем
  }

  // 6. Перехват кликов по рекламным ссылкам, внешним _blank и прозрачным click-hijack оверлеям
  function isClickHijackOverlay(el) {
    if (!(el instanceof HTMLElement)) return false;
    if (
      el.tagName === 'VIDEO' ||
      el.tagName === 'AUDIO' ||
      el.tagName === 'CANVAS' ||
      el.tagName === 'BUTTON'
    ) {
      return false;
    }
    if (el.querySelector('video, audio, iframe, button, input, select, textarea, svg, canvas')) {
      return false;
    }

    const style = window.getComputedStyle(el);
    const pos = style.position;
    if (pos !== 'fixed' && pos !== 'absolute') return false;

    const zIndex = Number.parseInt(style.zIndex || '0', 10);
    if (!Number.isFinite(zIndex) || zIndex < 9999) return false;

    const rect = el.getBoundingClientRect();
    const coversLargeArea =
      rect.width >= window.innerWidth * 0.55 &&
      rect.height >= window.innerHeight * 0.45;
    if (!coversLargeArea) return false;

    const text = (el.textContent || '').trim();
    const isTransparent =
      style.opacity === '0' ||
      style.backgroundColor === 'rgba(0, 0, 0, 0)' ||
      style.backgroundColor === 'transparent';

    return isTransparent && text.length === 0;
  }

  function handlePointerOrClick(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const anchor = target.closest('a[href]');
    if (anchor) {
      const href = anchor.getAttribute('href') || '';
      const linkTarget = anchor.getAttribute('target') || '';
      if (isBlockedAdUrl(href, 'popup') || (isNewWindowTarget(linkTarget) && isExternalOrigin(href))) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
    }

    if (isClickHijackOverlay(target)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      try {
        target.remove();
      } catch {
        target.style.display = 'none';
      }
    }
  }

  document.addEventListener('click', handlePointerOrClick, true);
  document.addEventListener('auxclick', handlePointerOrClick, true);
  document.addEventListener('mousedown', handlePointerOrClick, true);

  // 7. Косметическая очистка баннеров, тизеров, брендинга и рекламных iframe
  const COSMETIC_CSS = `
    ins.adsbygoogle,
    [id^="yandex_rtb"],
    [id*="adfox_"],
    [id^="adfox_"],
    [class*="mgid"],
    [id*="mgid"],
    [class*="teaser-block"],
    [class*="teasers-block"],
    [class*="branding-link"],
    a[class*="branding"],
    [id*="branding-overlay"],
    [data-ad-slot],
    [data-ad-client],
    iframe[src*="doubleclick.net"],
    iframe[src*="googlesyndication.com"],
    iframe[src*="adfox.ru"],
    iframe[src*="an.yandex.ru"],
    iframe[src*="ads.yandex.ru"],
    iframe[src*="mgid.com"],
    iframe[src*="adskeeper.com"],
    iframe[src*="exoclick.com"],
    iframe[src*="popads.net"],
    iframe[src*="clickadu.com"],
    iframe[src*="propellerads.com"],
    iframe[src*="adsterra.com"],
    iframe[src*="vidoomy.com"],
    iframe[src*="videoroll.net"],
    iframe[src*="videonow.ru"],
    iframe[src*="betweendigital.com"],
    iframe[src*="adriver.ru"],
    iframe[src*="kadam.net"],
    iframe[src*="teasernet.com"],
    a[href*="t.me/"],
    a[href*="telegram.me/"],
    a[href*="telegram.dog/"],
    a[href^="tg://"],
    [class*="tg-widget"],
    [id*="tg-widget"],
    [class*="telegram-widget"],
    [id*="telegram-widget"],
    [class*="tg_button"],
    [id*="tg_button"],
    [class*="tg-banner"],
    [id*="tg-banner"] {
      display: none !important;
      visibility: hidden !important;
      pointer-events: none !important;
      width: 0 !important;
      height: 0 !important;
      opacity: 0 !important;
    }
  `;

  const TELEGRAM_HREF_RE = /(^tg:\/\/|\/\/(www\.)?(t\.me|telegram\.me|telegram\.dog)\/)/i;
  const SERVER_SWITCHER_RE = /^\s*[1-9]\s*:/;

  function isServerSwitcherElement(el) {
    if (!(el instanceof Element)) return false;
    const text = (el.textContent || '').trim();
    if (SERVER_SWITCHER_RE.test(text) && text.length <= 24) return true;
    if (typeof el.querySelectorAll !== 'function') return false;
    const items = el.querySelectorAll('a, button, li, div, span');
    let numberedCount = 0;
    for (let i = 0; i < items.length; i++) {
      const t = (items[i].textContent || '').trim();
      if (SERVER_SWITCHER_RE.test(t) && t.length <= 24) {
        numberedCount += 1;
        if (numberedCount >= 2) return true;
      }
    }
    return false;
  }

  function isSmallFloatingWidget(el) {
    if (!(el instanceof HTMLElement)) return false;
    if (el === document.body || el === document.documentElement) return false;
    if (typeof el.querySelector === 'function' && el.querySelector('video, audio, iframe')) {
      return false;
    }
    if (isServerSwitcherElement(el)) return false;
    const style = window.getComputedStyle(el);
    if (style.position !== 'fixed' && style.position !== 'absolute') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.width <= 320 && rect.height > 0 && rect.height <= 260;
  }

  function hideElementSafely(el) {
    if (!(el instanceof HTMLElement)) return;
    if (el.style && typeof el.style.setProperty === 'function') {
      el.style.setProperty('display', 'none', 'important');
      el.style.setProperty('visibility', 'hidden', 'important');
      el.style.setProperty('pointer-events', 'none', 'important');
      el.style.setProperty('opacity', '0', 'important');
    } else if (el.style) {
      el.style.display = 'none';
      el.style.visibility = 'hidden';
      el.style.pointerEvents = 'none';
      el.style.opacity = '0';
    }
  }

  function hideFloatingTelegramWidgets() {
    const tgLinks = document.querySelectorAll(
      'a[href*="t.me/"], a[href*="telegram.me/"], a[href*="telegram.dog/"], a[href^="tg://"]'
    );
    for (let i = 0; i < tgLinks.length; i++) {
      const link = tgLinks[i];
      const href = link.getAttribute('href') || '';
      if (!TELEGRAM_HREF_RE.test(href)) continue;
      if (isServerSwitcherElement(link)) continue;

      let targetToHide = link;
      let parent = link.parentElement;
      for (let depth = 0; depth < 2 && parent; depth++) {
        if (isSmallFloatingWidget(parent)) {
          targetToHide = parent;
        }
        parent = parent.parentElement;
      }
      hideElementSafely(targetToHide);
    }
  }

  function injectCosmeticCss() {
    if (document.getElementById('__cinescope_adblock_css')) return;
    const root = document.head || document.documentElement;
    if (!root) return;
    const style = document.createElement('style');
    style.id = '__cinescope_adblock_css';
    style.textContent = COSMETIC_CSS;
    root.appendChild(style);
  }

  let sweepScheduled = false;
  function sweepAdElements() {
    sweepScheduled = false;
    injectCosmeticCss();

    const iframes = document.querySelectorAll('iframe[src]');
    for (let i = 0; i < iframes.length; i++) {
      const iframe = iframes[i];
      const src = iframe.getAttribute('src') || '';
      if (isBlockedAdUrl(src, 'subdocument')) {
        iframe.remove();
      }
    }

    const adSources = document.querySelectorAll('source[src]');
    for (let i = 0; i < adSources.length; i++) {
      const source = adSources[i];
      const src = source.getAttribute('src') || '';
      if (isBlockedAdUrl(src, 'media')) {
        source.remove();
      }
    }

    const links = document.querySelectorAll('a[href][target="_blank"]');
    for (let i = 0; i < links.length; i++) {
      const link = links[i];
      const href = link.getAttribute('href') || '';
      if (isBlockedAdUrl(href, 'popup')) {
        link.remove();
      }
    }

    hideFloatingTelegramWidgets();
  }

  function scheduleSweep() {
    if (sweepScheduled) return;
    sweepScheduled = true;
    window.requestAnimationFrame(sweepAdElements);
  }

  injectCosmeticCss();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scheduleSweep, { once: true });
  } else {
    scheduleSweep();
  }

  try {
    const observer = new MutationObserver(scheduleSweep);
    const startObserver = () => {
      if (!document.documentElement) return;
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src'],
      });
    };
    if (document.documentElement) {
      startObserver();
    } else {
      document.addEventListener('DOMContentLoaded', startObserver, { once: true });
    }
  } catch {
    // Игнорируем
  }
})();
"###;

    template.replace("__DOMAINS_JSON__", &domains_json)
}

/// Собирает runtime-версию скрипта защиты с загруженным кэшем списков фильтрации
/// и опциональным локальным loopback-эндпоинтом безопасной диагностики.
pub fn build_player_guard_script_with_context(
    app: &AppHandle,
    diag_endpoint: Option<&str>,
) -> String {
    let mut script = build_player_guard_script();
    let cache = load_cached_filter_rules(app);
    if !cache.rules.is_empty() {
        if let Ok(rules_json) = serde_json::to_string(&cache.rules) {
            script = script.replacen("/*__EXTRA_RULES_JSON__*/ []", &rules_json, 1);
        }
    }
    if let Some(endpoint) = diag_endpoint {
        if let Ok(endpoint_json) = serde_json::to_string(endpoint) {
            script = script.replacen("/*__DIAG_ENDPOINT_JSON__*/ \"\"", &endpoint_json, 1);
        }
    }
    script
}

/// Проверяет, что файл является непустым валидным ZIP/XPI-архивом (сигнатура PK\x03\x04).
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn is_valid_xpi_file(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() || meta.len() < 10_000 || meta.len() > MAX_XPI_BYTES as u64 {
        return false;
    }
    let Ok(bytes) = fs::read(path) else {
        return false;
    };
    bytes.len() >= 4 && bytes[0..4] == [0x50, 0x4B, 0x03, 0x04]
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn firefox_player_extensions_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base_dir = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("Не удалось получить каталог данных CineScope: {}", err))?;
    Ok(base_dir.join("firefox-player-profile").join("extensions"))
}

/// Проверяет, установлено ли подписанное расширение uBlock Origin (или AdGuard)
/// в изолированный профиль плеера Firefox (`firefox-player-profile/extensions/`).
pub fn is_firefox_profile_adblock_ready(app: &AppHandle) -> bool {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let Ok(ext_dir) = firefox_player_extensions_dir(app) else {
            return false;
        };
        is_valid_xpi_file(&ext_dir.join(FIREFOX_UBLOCK_XPI_NAME))
            || is_valid_xpi_file(&ext_dir.join(FIREFOX_ADGUARD_XPI_NAME))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = app;
        false
    }
}

#[cfg(target_os = "macos")]
fn default_user_firefox_profiles_dir() -> Option<PathBuf> {
    let home = std::env::var("HOME").ok()?;
    Some(PathBuf::from(home).join("Library/Application Support/Firefox/Profiles"))
}

#[cfg(target_os = "windows")]
fn default_user_firefox_profiles_dir() -> Option<PathBuf> {
    let app_data = std::env::var("APPDATA").ok()?;
    Some(PathBuf::from(app_data).join(r"Mozilla\Firefox\Profiles"))
}

/// Только чтение: ищет уже установленный подписанный XPI uBlock Origin в профилях Firefox пользователя
/// (основной профиль пользователя НЕ изменяется).
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn find_user_firefox_signed_ublock_xpi() -> Option<PathBuf> {
    let profiles_dir = default_user_firefox_profiles_dir()?;
    let entries = fs::read_dir(&profiles_dir).ok()?;
    for entry in entries.flatten() {
        let candidate = entry
            .path()
            .join("extensions")
            .join(FIREFOX_UBLOCK_XPI_NAME);
        if is_valid_xpi_file(&candidate) {
            return Some(candidate);
        }
    }
    None
}

/// Устанавливает официальный подписанный Mozilla XPI `uBlock0@raymondhill.net.xpi`
/// исключительно в изолированный профиль `firefox-player-profile/extensions/`.
/// Проверка подписей расширений Firefox при этом НЕ отключается.
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub async fn ensure_firefox_ublock_installed(
    app: &AppHandle,
    allow_network_download: bool,
) -> Result<bool, String> {
    let ext_dir = firefox_player_extensions_dir(app)?;
    let target_xpi = ext_dir.join(FIREFOX_UBLOCK_XPI_NAME);

    if is_valid_xpi_file(&target_xpi) || is_valid_xpi_file(&ext_dir.join(FIREFOX_ADGUARD_XPI_NAME)) {
        return Ok(true);
    }

    fs::create_dir_all(&ext_dir)
        .map_err(|err| format!("Не удалось создать каталог расширений профиля Firefox: {}", err))?;

    // 1. Офлайн-путь: копируем уже установленный подписанный XPI из профиля пользователя (только чтение)
    if let Some(user_xpi) = find_user_firefox_signed_ublock_xpi() {
        let tmp_xpi = target_xpi.with_extension("xpi.tmp");
        if fs::copy(&user_xpi, &tmp_xpi).is_ok() && is_valid_xpi_file(&tmp_xpi) {
            #[cfg(target_os = "windows")]
            {
                if target_xpi.exists() {
                    let _ = fs::remove_file(&target_xpi);
                }
            }
            if fs::rename(&tmp_xpi, &target_xpi).is_ok() {
                return Ok(true);
            }
        }
        let _ = fs::remove_file(&tmp_xpi);
    }

    if !allow_network_download {
        return Ok(false);
    }

    // 2. Официальная загрузка подписанного XPI напрямую с addons.mozilla.org
    let client = build_adblock_download_client(15)?;
    let bytes = download_bounded_bytes(&client, FIREFOX_UBLOCK_AMO_URL, MAX_XPI_BYTES).await?;
    if bytes.len() < 10_000 || bytes[0..4] != [0x50, 0x4B, 0x03, 0x04] {
        return Err("Получен некорректный архив расширения uBlock Origin.".to_string());
    }

    let tmp_xpi = target_xpi.with_extension("xpi.tmp");
    fs::write(&tmp_xpi, &bytes)
        .map_err(|err| format!("Не удалось сохранить расширение uBlock Origin: {}", err))?;
    #[cfg(target_os = "windows")]
    {
        if target_xpi.exists() {
            let _ = fs::remove_file(&target_xpi);
        }
    }
    fs::rename(&tmp_xpi, &target_xpi)
        .map_err(|err| format!("Не удалось активировать файл uBlock Origin: {}", err))?;

    Ok(true)
}

/// Известные официальные ID расширений-блокировщиков рекламы в Chrome Web Store и Edge Add-ons.
#[cfg(any(target_os = "macos", target_os = "windows"))]
const KNOWN_CHROMIUM_ADBLOCK_EXTS: &[(&str, &str)] = &[
    // uBlock Origin Lite (MV3, активно в Chrome/Edge)
    ("ddkjiahejlhfcafbddmgiahcphecmpfh", "uBlock Origin Lite"),
    ("cimighlppcgcoapaliogpjjdehbnofhn", "uBlock Origin Lite"),
    // uBlock Origin (Chrome / Edge)
    ("cjpalhdlnbpafiamejdnhcphjbkeiagm", "uBlock Origin"),
    ("odfafepnkmbhccpbejgmiehpchacaeak", "uBlock Origin"),
    // AdGuard AdBlocker & MV3 (Chrome / Edge)
    ("bgnkhhnnamicmpeenaelnjfhikgbkllg", "AdGuard"),
    ("pdffkfellgipmhklpdmokmckkkfcopbh", "AdGuard MV3"),
    ("apjcbfpjihpedihablmalmbbhjpklbdf", "AdGuard"),
    // AdBlock Plus (Chrome / Edge)
    ("cfhdojbkjhnklbpkdaibdccddilifddb", "AdBlock Plus"),
    ("gmgoamodcdcjnbaobigkjelfplakmdhh", "AdBlock Plus"),
    // AdBlock (Chrome / Edge)
    ("gighmmpiobklfepjocnamgkkbiglidom", "AdBlock"),
    ("ndcileolkflehcjpmjnfbnaibdcgglog", "AdBlock"),
    // Ghostery
    ("mlomiejdfkolichcflejclcbmpeaniij", "Ghostery"),
];

#[cfg(target_os = "macos")]
fn default_chromium_user_data_dir(browser_kind: &str) -> Option<PathBuf> {
    let home = std::env::var("HOME").ok()?;
    let base = PathBuf::from(home).join("Library/Application Support");
    match browser_kind {
        "chrome" => Some(base.join("Google/Chrome")),
        "edge" => Some(base.join("Microsoft Edge")),
        _ => None,
    }
}

#[cfg(target_os = "windows")]
fn default_chromium_user_data_dir(browser_kind: &str) -> Option<PathBuf> {
    let local_app_data = std::env::var("LOCALAPPDATA").ok()?;
    let base = PathBuf::from(local_app_data);
    match browser_kind {
        "chrome" => Some(base.join(r"Google\Chrome\User Data")),
        "edge" => Some(base.join(r"Microsoft\Edge\User Data")),
        _ => None,
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn extension_has_manifest_on_disk(extensions_dir: &Path, ext_id: &str) -> bool {
    let ext_path = extensions_dir.join(ext_id);
    if !ext_path.is_dir() {
        return false;
    }
    fs::read_dir(&ext_path)
        .ok()
        .map(|mut entries| {
            entries.any(|entry| {
                entry
                    .ok()
                    .map(|e| e.path().join("manifest.json").is_file())
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false)
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn has_nonzero_disable_reasons(setting: &serde_json::Value) -> bool {
    let Some(reasons) = setting.get("disable_reasons") else {
        return false;
    };
    if let Some(mask) = reasons.as_i64() {
        return mask != 0;
    }
    if let Some(mask) = reasons.as_u64() {
        return mask != 0;
    }
    if let Some(arr) = reasons.as_array() {
        return !arr.is_empty();
    }
    false
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn read_chromium_extension_setting(
    profile_dir: &Path,
    ext_id: &str,
) -> Option<serde_json::Value> {
    // В Chrome/Edge состояние расширений хранится в Secure Preferences и/или Preferences
    for file_name in ["Secure Preferences", "Preferences"] {
        let Ok(raw) = fs::read_to_string(profile_dir.join(file_name)) else {
            continue;
        };
        let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&raw) else {
            continue;
        };
        if let Some(setting) = parsed
            .get("extensions")
            .and_then(|ext| ext.get("settings"))
            .and_then(|settings| settings.get(ext_id))
        {
            if setting.is_object() {
                return Some(setting.clone());
            }
        }
    }
    None
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn evaluate_chromium_profile_adblocker(
    user_data_dir: &Path,
    profile_name: &str,
) -> ChromiumAdblockDetection {
    let profile_dir = user_data_dir.join(profile_name);
    let extensions_dir = profile_dir.join("Extensions");
    if !extensions_dir.is_dir() {
        return ChromiumAdblockDetection::default();
    }

    let mut disabled_found = false;

    for &(ext_id, ext_label) in KNOWN_CHROMIUM_ADBLOCK_EXTS {
        if !extension_has_manifest_on_disk(&extensions_dir, ext_id) {
            continue;
        }

        // Не считаем расширение активным только по наличию папки:
        // проверяем state == 1 и отсутствие disable_reasons в Preferences / Secure Preferences.
        let Some(setting) = read_chromium_extension_setting(&profile_dir, ext_id) else {
            disabled_found = true;
            continue;
        };

        let is_enabled = setting.get("state").and_then(|v| v.as_i64()) == Some(1);
        let disabled = has_nonzero_disable_reasons(&setting);

        if is_enabled && !disabled {
            return ChromiumAdblockDetection {
                active: true,
                profile_name: Some(profile_name.to_string()),
                extension_name: Some(ext_label.to_string()),
                disabled_found: false,
            };
        }

        disabled_found = true;
    }

    ChromiumAdblockDetection {
        active: false,
        profile_name: None,
        extension_name: None,
        disabled_found,
    }
}

/// Проверяет (только чтение), активен ли в профилях Chrome/Edge пользователя блокировщик рекламы
/// (`state == 1`, отсутствие `disable_reasons` и наличие `manifest.json`).
pub fn inspect_chromium_adblocker(browser_kind: &str) -> ChromiumAdblockDetection {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let Some(user_data_dir) = default_chromium_user_data_dir(browser_kind) else {
            return ChromiumAdblockDetection::default();
        };
        if !user_data_dir.is_dir() {
            return ChromiumAdblockDetection::default();
        }

        let mut candidate_profiles: Vec<String> = Vec::new();

        if let Ok(raw_local_state) = fs::read_to_string(user_data_dir.join("Local State")) {
            if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&raw_local_state) {
                if let Some(last_used) = parsed
                    .get("profile")
                    .and_then(|p| p.get("last_used"))
                    .and_then(|v| v.as_str())
                {
                    let trimmed = last_used.trim();
                    if !trimmed.is_empty() {
                        candidate_profiles.push(trimmed.to_string());
                    }
                }
            }
        }

        for fallback in [
            "Default",
            "Profile 1",
            "Profile 2",
            "Profile 3",
            "Profile 4",
            "Profile 5",
        ] {
            if !candidate_profiles.iter().any(|p| p == fallback) {
                candidate_profiles.push(fallback.to_string());
            }
        }

        let mut saw_disabled = false;
        for profile_name in candidate_profiles {
            let result = evaluate_chromium_profile_adblocker(&user_data_dir, &profile_name);
            if result.active {
                return result;
            }
            if result.disabled_found {
                saw_disabled = true;
            }
        }

        ChromiumAdblockDetection {
            active: false,
            profile_name: None,
            extension_name: None,
            disabled_found: saw_disabled,
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = browser_kind;
        ChromiumAdblockDetection::default()
    }
}

/// Возвращает имя профиля Chrome/Edge только если в нём найден подтверждённо активный блокировщик рекламы.
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub fn detect_chromium_profile_with_adblocker(browser_kind: &str) -> Option<String> {
    let detection = inspect_chromium_adblocker(browser_kind);
    if detection.active {
        detection.profile_name
    } else {
        None
    }
}

/// Подготавливает чистые настройки изолированного профиля Chrome/Edge без предупреждающих флагов:
/// 1. Записывает `Default/Preferences` (запрет всплывающих окон, уведомлений, навязчивой рекламы, автозагрузок).
/// 2. Удаляет устаревший каталог `cinescope-adblock-ext`, если он остался от предыдущих версий.
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub fn prepare_chromium_clean_preferences(profile_dir: &Path) -> Result<(), String> {
    let default_dir = profile_dir.join("Default");
    fs::create_dir_all(&default_dir)
        .map_err(|err| format!("Не удалось подготовить каталог Preferences: {}", err))?;

    let prefs_path = default_dir.join("Preferences");
    let mut prefs_value: serde_json::Value = fs::read_to_string(&prefs_path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .filter(|val: &serde_json::Value| val.is_object())
        .unwrap_or_else(|| serde_json::json!({}));

    if let Some(root) = prefs_value.as_object_mut() {
        let profile_entry = root
            .entry("profile")
            .or_insert_with(|| serde_json::json!({}));
        if !profile_entry.is_object() {
            *profile_entry = serde_json::json!({});
        }
        if let Some(profile_obj) = profile_entry.as_object_mut() {
            let defaults_entry = profile_obj
                .entry("default_content_setting_values")
                .or_insert_with(|| serde_json::json!({}));
            if !defaults_entry.is_object() {
                *defaults_entry = serde_json::json!({});
            }
            if let Some(defaults_obj) = defaults_entry.as_object_mut() {
                // 2 = BLOCK в Chromium ContentSetting, 1 = ALLOW
                defaults_obj.insert("popups".to_string(), serde_json::json!(2));
                defaults_obj.insert("notifications".to_string(), serde_json::json!(2));
                defaults_obj.insert("ads".to_string(), serde_json::json!(2));
                defaults_obj.insert("automatic_downloads".to_string(), serde_json::json!(2));
                defaults_obj.insert("sound".to_string(), serde_json::json!(1));
            }
        }
    }

    if let Ok(serialized) = serde_json::to_string_pretty(&prefs_value) {
        let _ = fs::write(&prefs_path, serialized);
    }

    // Очищаем устаревший каталог локального MV3-расширения от предыдущей версии
    let _ = fs::remove_dir_all(profile_dir.join("cinescope-adblock-ext"));

    Ok(())
}

pub fn get_adblock_status(app: &AppHandle) -> AdblockStatusInfo {
    let cache = load_cached_filter_rules(app);
    let cached_exception_count = cache.rules.iter().filter(|r| r.exception).count();
    let sources = if cache.sources.is_empty() {
        FILTER_LIST_SOURCES
            .iter()
            .map(|spec| FilterSourceStatus {
                id: spec.id.to_string(),
                name: spec.name.to_string(),
                license: spec.license.to_string(),
                rule_count: 0,
                ok: false,
            })
            .collect()
    } else {
        cache.sources
    };

    AdblockStatusInfo {
        builtin_domain_count: AD_BLOCK_DOMAINS.len(),
        cached_rule_count: cache.rules.len(),
        cached_exception_count,
        last_updated_ms: if cache.updated_at_ms > 0 {
            Some(cache.updated_at_ms)
        } else {
            None
        },
        sources,
        firefox_ublock_installed: is_firefox_profile_adblock_ready(app),
        chrome_adblock: inspect_chromium_adblocker("chrome"),
        edge_adblock: inspect_chromium_adblocker("edge"),
        recent_diagnostics: get_diagnostic_events(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_known_ad_hosts_and_allows_player_hosts() {
        assert!(is_blocked_ad_host("doubleclick.net"));
        assert!(is_blocked_ad_host("pubads.g.doubleclick.net"));
        assert!(is_blocked_ad_host("an.yandex.ru"));
        assert!(is_blocked_ad_host("ads.yandex.ru"));
        assert!(is_blocked_ad_host("cdn.adfox.ru"));
        assert!(is_blocked_ad_host("cdn.popads.net"));
        assert!(is_blocked_ad_host("vast.videoroll.net"));

        assert!(!is_blocked_ad_host("kinokino.vip"));
        assert!(!is_blocked_ad_host("kinopoiskapiunofficial.tech"));
        assert!(!is_blocked_ad_host("avatars.mds.yandex.net"));
        assert!(!is_blocked_ad_host("cdn.example-video.net"));
    }

    #[test]
    fn distinguishes_confirmed_ad_media_from_normal_video_streams() {
        let normal_hls =
            Url::parse("https://cdn.example-video.net/movies/mad_max/master.m3u8?token=123")
                .unwrap();
        let normal_seg = Url::parse("https://cdn.example-video.net/seg-001.ts").unwrap();
        let normal_mp4 =
            Url::parse("https://cdn.example-video.net/download/episode_01_4k.mp4").unwrap();
        let ad_host_mp4 = Url::parse("https://cdn.videoroll.net/creative/spot.mp4").unwrap();
        let ad_path_mp4 =
            Url::parse("https://balancer.example/preroll/casino_15s.mp4?id=7").unwrap();
        let ad_vast_m3u8 = Url::parse("https://balancer.example/ads/vast/roll.m3u8").unwrap();

        assert!(is_media_stream_url(normal_hls.as_str()));
        assert!(!is_confirmed_ad_media_url(&normal_hls));
        assert!(!is_confirmed_ad_media_url(&normal_seg));
        assert!(!is_confirmed_ad_media_url(&normal_mp4));

        assert!(is_confirmed_ad_media_url(&ad_host_mp4));
        assert!(is_confirmed_ad_media_url(&ad_path_mp4));
        assert!(is_confirmed_ad_media_url(&ad_vast_m3u8));
    }

    #[test]
    fn navigation_filter_blocks_ad_redirects_and_ad_media_while_allowing_movie_pages() {
        let movie = Url::parse("https://kinokino.vip/film/435/").unwrap();
        let stream = Url::parse("https://cdn.example-video.net/movie/master.m3u8").unwrap();
        let ad = Url::parse("https://go.popads.net/click?id=1").unwrap();
        let ad_mp4 = Url::parse("https://cdn.videoroll.net/promo.mp4").unwrap();
        let popunder = Url::parse("https://example.org/popunder.js").unwrap();

        assert!(!is_blocked_navigation_url(&movie));
        assert!(!is_blocked_navigation_url(&stream));
        assert!(is_blocked_navigation_url(&ad));
        assert!(is_blocked_navigation_url(&ad_mp4));
        assert!(is_blocked_navigation_url(&popunder));
    }

    #[test]
    fn filter_list_parser_preserves_exceptions_modifiers_and_ignores_cosmetic_or_protected_rules() {
        let sample = "\
! Title: Sample RU AdList
[Adblock Plus 2.0]
example.com##.ad-banner
||ad-network.example^$third-party,script
@@||allowed-cdn.example^$media
||vast-broker.example/vast/$xmlhttprequest
||kinopoiskapiunofficial.tech^
||kinokino.vip^
||csp-only.example^$csp=script-src 'none'
/preroll/spot
";
        let rules = parse_filter_list_text(sample, 100);
        assert!(rules
            .iter()
            .any(|r| r.exception && r.pattern == "allowed-cdn.example" && r.resource_types == vec!["media"]));
        assert!(rules.iter().any(|r| !r.exception
            && r.pattern == "ad-network.example"
            && r.third_party == Some(true)
            && r.resource_types == vec!["script"]));
        assert!(rules
            .iter()
            .any(|r| !r.exception && r.kind == "path" && r.pattern == "vast-broker.example/vast/"));
        assert!(rules
            .iter()
            .any(|r| !r.exception && r.kind == "path" && r.pattern == "/preroll/spot"));
        assert!(!rules
            .iter()
            .any(|r| r.pattern.contains("kinopoiskapiunofficial.tech") || r.pattern.contains("kinokino.vip")));
        assert!(!rules.iter().any(|r| r.pattern.contains("csp-only.example")));
    }

    #[test]
    fn diagnostic_path_sanitization_strips_queries_and_secret_tokens() {
        let cleaned = sanitize_diagnostic_path(
            "/vast/v3/token/abcdef0123456789abcdef0123456789/spot.xml?api_key=secret123&cookie=abc#frag",
        );
        assert!(!cleaned.contains("secret123"));
        assert!(!cleaned.contains("cookie"));
        assert!(!cleaned.contains("abcdef0123456789abcdef0123456789"));
        assert!(cleaned.starts_with("/vast/v3/<redacted>/<redacted>"));
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn chromium_adblocker_detection_distinguishes_enabled_vs_disabled_extension() {
        let unique = format!("cinescope-adblock-test-{}", now_unix_ms());
        let root = std::env::temp_dir().join(unique);
        let profile = root.join("Default");
        let ext_ver = profile
            .join("Extensions")
            .join("cjpalhdlnbpafiamejdnhcphjbkeiagm")
            .join("1.60.0_0");
        fs::create_dir_all(&ext_ver).unwrap();
        fs::write(ext_ver.join("manifest.json"), r#"{"name":"uBlock Origin"}"#).unwrap();

        // 1. Папка есть, но Preferences отсутствует — не считается активным
        let no_prefs = evaluate_chromium_profile_adblocker(&root, "Default");
        assert!(!no_prefs.active);
        assert!(no_prefs.disabled_found);

        // 2. Расширение отключено (state: 0, disable_reasons: [8]) — не считается активным
        fs::write(
            profile.join("Preferences"),
            r#"{"extensions":{"settings":{"cjpalhdlnbpafiamejdnhcphjbkeiagm":{"state":0,"disable_reasons":[8]}}}}"#,
        )
        .unwrap();
        let disabled = evaluate_chromium_profile_adblocker(&root, "Default");
        assert!(!disabled.active);
        assert!(disabled.disabled_found);

        // 3. Расширение включено (state: 1, disable_reasons: []) — активно
        fs::write(
            profile.join("Preferences"),
            r#"{"extensions":{"settings":{"cjpalhdlnbpafiamejdnhcphjbkeiagm":{"state":1,"disable_reasons":[]}}}}"#,
        )
        .unwrap();
        let enabled = evaluate_chromium_profile_adblocker(&root, "Default");
        assert!(enabled.active);
        assert_eq!(enabled.profile_name.as_deref(), Some("Default"));
        assert_eq!(enabled.extension_name.as_deref(), Some("uBlock Origin"));

        let _ = fs::remove_dir_all(&root);
    }
}
