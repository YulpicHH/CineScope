use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::OnceLock;
use std::time::Duration;
use tauri_plugin_http::reqwest;

const ORIGIN: &str = "https://kinopoiskapiunofficial.tech";
const HOST: &str = "kinopoiskapiunofficial.tech";
const MAX_BODY_BYTES: usize = 4 * 1024 * 1024;
const MAX_ARTWORK_REDIRECTS: usize = 3;
const JS_MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct KinopoiskRequest {
    operation: String,
    id: Option<u64>,
    #[serde(default)]
    query: BTreeMap<String, Value>,
}

#[derive(Deserialize)]
struct ParameterRule {
    #[serde(rename = "type")]
    kind: String,
    minimum: Option<f64>,
    maximum: Option<f64>,
    #[serde(default, rename = "enum")]
    allowed: Vec<String>,
    #[serde(default)]
    required: bool,
}

impl ParameterRule {
    fn matches(&self, value: &Value) -> bool {
        if self.kind == "string" {
            return value.as_str().is_some_and(|text| {
                !text.trim().is_empty()
                    && text.len() <= 1024
                    && (self.allowed.is_empty() || self.allowed.iter().any(|item| item == text))
            });
        }
        value.as_f64().is_some_and(|number| {
            (self.kind != "integer"
                || (number.fract() == 0.0 && number.abs() <= JS_MAX_SAFE_INTEGER))
                && self.minimum.map_or(true, |min| number >= min)
                && self.maximum.map_or(true, |max| number <= max)
        })
    }
}

#[derive(Deserialize)]
struct Operation {
    path: String,
    id: Option<ParameterRule>,
    query: BTreeMap<String, ParameterRule>,
}

static OPERATIONS: OnceLock<BTreeMap<String, Operation>> = OnceLock::new();

fn request_path(request: &KinopoiskRequest) -> Option<String> {
    let operations = OPERATIONS.get_or_init(|| {
        serde_json::from_str(include_str!(
            "../../src/services/kinopoiskApi/operations.json"
        ))
        .expect("valid built-in Kinopoisk operations")
    });
    let operation = operations.get(&request.operation)?;
    let path = match (&operation.id, request.id) {
        (Some(rule), Some(id)) if rule.matches(&Value::from(id)) => {
            operation.path.replace("{id}", &id.to_string())
        }
        (None, None) => operation.path.clone(),
        _ => return None,
    };
    let invalid = request.query.iter().any(|(key, value)| {
        !operation
            .query
            .get(key)
            .is_some_and(|rule| rule.matches(value))
    });
    let missing = operation
        .query
        .iter()
        .any(|(key, rule)| rule.required && !request.query.contains_key(key));
    (!invalid && !missing).then_some(path)
}

pub fn is_artwork_host(host: Option<&str>) -> bool {
    matches!(host, Some(HOST | "avatars.mds.yandex.net" | "st.kp.yandex.net"))
}

fn is_api_url(url: &reqwest::Url) -> bool {
    url.host_str() == Some(HOST) && url.path().starts_with("/api/")
}

fn is_safe_artwork_url(url: &reqwest::Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && is_artwork_host(url.host_str())
        && !url.path().starts_with("/api/")
}

fn should_follow_artwork_redirect(previous: &[reqwest::Url], next: &reqwest::Url) -> bool {
    if previous.len() >= MAX_ARTWORK_REDIRECTS {
        return false;
    }
    if previous.iter().any(is_api_url) {
        return false;
    }
    is_safe_artwork_url(next)
}

pub fn redirect_policy() -> reqwest::redirect::Policy {
    let default = reqwest::redirect::Policy::default();
    reqwest::redirect::Policy::custom(move |attempt| {
        let previous = attempt.previous();
        if previous.first().is_some_and(|url| is_artwork_host(url.host_str())) {
            if should_follow_artwork_redirect(previous, attempt.url()) {
                attempt.follow()
            } else {
                attempt.stop()
            }
        } else {
            default.redirect(attempt)
        }
    })
}

fn get(
    client: &reqwest::Client,
    path: &str,
    mut header: reqwest::header::HeaderValue,
) -> reqwest::RequestBuilder {
    header.set_sensitive(true);
    client
        .get(format!("{ORIGIN}{path}"))
        .header("X-API-KEY", header)
        .header("Accept", "application/json")
}

fn valid_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 128
        && key != "MY_KINOPOISK_API_KEY"
        && key.bytes().all(|byte| byte.is_ascii_graphic())
}

pub async fn fetch_candidates(
    client: &reqwest::Client,
    keyword: &str,
    kind: &str,
    api_key: &str,
) -> Option<reqwest::Response> {
    // This compatibility call has a fixed path and historical response mapping.
    let key = api_key.trim();
    if !valid_key(key) {
        return None;
    }
    let header = reqwest::header::HeaderValue::from_str(key).ok()?;
    get(client, "/api/v2.2/films", header)
        .query(&[("keyword", keyword), ("type", kind), ("page", "1")])
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .ok()
}

pub async fn read_bounded_json<T: serde::de::DeserializeOwned>(
    mut response: reqwest::Response,
) -> Result<T, ()> {
    let mut bytes = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) if bytes.len() + chunk.len() <= MAX_BODY_BYTES => {
                bytes.extend_from_slice(&chunk);
            }
            Ok(Some(_)) => return Err(()),
            Ok(None) => break,
            Err(_) => return Err(()),
        }
    }
    serde_json::from_slice(&bytes).map_err(|_| ())
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum NativeKinopoiskResponse {
    Http {
        status: u16,
        #[serde(rename = "retryAfter")]
        retry_after: Option<String>,
        data: Option<Value>,
    },
    InvalidRequest,
    MissingKey,
    InvalidResponse,
    Network,
    Timeout,
}

fn transport_error(error: reqwest::Error) -> NativeKinopoiskResponse {
    if error.is_timeout() {
        NativeKinopoiskResponse::Timeout
    } else {
        NativeKinopoiskResponse::Network
    }
}

pub async fn fetch(
    client: &reqwest::Client,
    request: KinopoiskRequest,
    api_key: &str,
) -> NativeKinopoiskResponse {
    let key = api_key.trim();
    if !valid_key(key) {
        return NativeKinopoiskResponse::MissingKey;
    }
    let Some(path) = request_path(&request) else {
        return NativeKinopoiskResponse::InvalidRequest;
    };
    let Ok(header) = reqwest::header::HeaderValue::from_str(key) else {
        return NativeKinopoiskResponse::MissingKey;
    };
    let mut response = match get(client, &path, header)
        .query(&request.query)
        .timeout(Duration::from_secs(8))
        .send()
        .await
    {
        Ok(response) => response,
        Err(error) => return transport_error(error),
    };
    let status = response.status().as_u16();
    let retry_after = response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .filter(|value| value.len() <= 64)
        .map(str::to_owned);
    if !response.status().is_success() {
        return NativeKinopoiskResponse::Http {
            status,
            retry_after,
            data: None,
        };
    }
    let mut bytes = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) if bytes.len() + chunk.len() <= MAX_BODY_BYTES => {
                bytes.extend_from_slice(&chunk);
            }
            Ok(Some(_)) => return NativeKinopoiskResponse::InvalidResponse,
            Ok(None) => break,
            Err(error) => return transport_error(error),
        }
    }
    match serde_json::from_slice(&bytes) {
        Ok(data) => NativeKinopoiskResponse::Http {
            status,
            retry_after,
            data: Some(data),
        },
        Err(_) => NativeKinopoiskResponse::InvalidResponse,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn path(value: Value) -> Option<String> {
        serde_json::from_value::<KinopoiskRequest>(value)
            .ok()
            .as_ref()
            .and_then(request_path)
    }

    #[test]
    fn allows_only_built_in_operations_and_documented_arguments() {
        assert_eq!(
            path(json!({"operation":"filters"})).as_deref(),
            Some("/api/v2.2/films/filters")
        );
        assert_eq!(
            path(json!({"operation":"film","id":301})).as_deref(),
            Some("/api/v2.2/films/301")
        );
        assert_eq!(
            path(json!({"operation":"films","query":{"keyword":"Интерстеллар","page":1}}))
                .as_deref(),
            Some("/api/v2.2/films")
        );
        assert!(path(json!({"operation":"https://example.org/"})).is_none());
        assert!(path(json!({"operation":"films","query":{"api_key":""}})).is_none());
        assert!(path(json!({"operation":"film","id":17000001})).is_none());
        assert!(path(json!({"operation":"persons"})).is_none());
        assert!(path(json!({"operation":"persons","query":{"name":"Actor","page":3}})).is_none());
        assert!(path(json!({"operation":"collections","url":"https://example.org/"})).is_none());
    }

    #[test]
    fn blocks_api_redirects_and_allows_bounded_https_artwork_redirects() {
        let api_url = reqwest::Url::parse("https://kinopoiskapiunofficial.tech/api/v2.2/films/301").unwrap();
        let poster_src = reqwest::Url::parse("https://kinopoiskapiunofficial.tech/images/posters/kp/301.jpg").unwrap();
        let yandex_cdn = reqwest::Url::parse("https://avatars.mds.yandex.net/get-kinopoisk-image/1/orig").unwrap();
        let http_cdn = reqwest::Url::parse("http://avatars.mds.yandex.net/get-kinopoisk-image/1/orig").unwrap();
        let evil_host = reqwest::Url::parse("https://example.org/poster.jpg").unwrap();

        assert!(!should_follow_artwork_redirect(&[api_url.clone()], &yandex_cdn));
        assert!(should_follow_artwork_redirect(&[poster_src.clone()], &yandex_cdn));
        assert!(!should_follow_artwork_redirect(&[poster_src.clone()], &http_cdn));
        assert!(!should_follow_artwork_redirect(&[poster_src.clone()], &evil_host));
        assert!(!should_follow_artwork_redirect(&[poster_src.clone()], &api_url));
        assert!(!should_follow_artwork_redirect(
            &[poster_src.clone(), yandex_cdn.clone(), poster_src],
            &yandex_cdn
        ));
    }

    #[test]
    fn serializes_tauri_command_response() {
        let response = NativeKinopoiskResponse::Http {
            status: 429,
            retry_after: Some("2".into()),
            data: None,
        };
        assert_eq!(
            serde_json::to_value(response).unwrap(),
            json!({
                "kind": "http", "status": 429, "retryAfter": "2", "data": null
            })
        );
    }
}
