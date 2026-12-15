use crate::settings::{self, Provider, Route, Settings};
use serde::Serialize;
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tokio::io::AsyncWriteExt;

const TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    /// what the provider says the call cost, when it says (the Claude CLI does)
    pub cost: f64,
}

fn usage_of(v: &Value) -> Usage {
    let u = &v["usage"];
    let n = |k: &str| u[k].as_u64().unwrap_or(0);
    Usage {
        input: n("input_tokens") + n("prompt_tokens"),
        output: n("output_tokens") + n("completion_tokens"),
        cache_read: n("cache_read_input_tokens"),
        cache_write: n("cache_creation_input_tokens"),
        cost: v["total_cost_usd"].as_f64().unwrap_or(0.0),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Completion {
    pub text: String,
    pub provider_id: String,
    /// the model that actually answered, when the provider says
    pub model: String,
    pub ms: u128,
    pub usage: Usage,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestResult {
    pub ok: bool,
    pub ms: u128,
    pub sample: String,
    pub model: String,
    pub error: Option<String>,
}

/// The small model for short structured jobs (the judge, outfits and props). An older CLI that does not know it gets the alias instead.
pub const SMALL: &str = "claude-haiku-5-5";
/// Jobs whose reply is a short JSON object: the model answers at once. Left to itself it reasons silently first, about four times the
/// time and the output tokens for the same answer (measured on a prop design: 18 s against 5 s).
pub fn quick(job: &str) -> bool {
    job == "judge" || job == "author"
}

pub fn resolve<'a>(s: &'a Settings, job: &str) -> Result<(&'a Provider, Option<String>), String> {
    // an install with no route for the judge or for authoring (characters, outfits, props) uses the book-scan one, on the smallest model
    // designing a living thing (a body built from shaped parts) is done once per kind of animal and kept, so it gets a stronger model than the bulk authoring does
    let fallback = if (job == "design" || job == "rewrite") && !s.routing.contains_key(job) { s.routing.get("scan").map(|r| Route { provider: r.provider.clone(), model: Some("sonnet".into()) }) } else if (job == "judge" || job == "author") && !s.routing.contains_key(job) { s.routing.get("scan").map(|r| Route { provider: r.provider.clone(), model: Some(SMALL.into()) }) } else { None };
    let route = s
        .routing
        .get(job)
        .or(fallback.as_ref())
        .ok_or_else(|| format!("no provider routed for job '{job}': pick one in Settings"))?;
    let p = s
        .providers
        .iter()
        .find(|p| p.id == route.provider)
        .ok_or_else(|| format!("provider '{}' no longer exists: pick another in Settings", route.provider))?;
    let model = route.model.clone().filter(|m| !m.is_empty()).or_else(|| p.model.clone().filter(|m| !m.is_empty()));
    Ok((p, model))
}

/// Run a command through the user's login shell so node/python resolve as they do in a terminal.
pub async fn run_cli(path: &str, args: Vec<String>, stdin: Option<&str>, cwd: &std::path::Path) -> Result<(String, String, bool), String> {
    run_cli_env(path, args, stdin, cwd, &[]).await
}

pub async fn run_cli_env(path: &str, args: Vec<String>, stdin: Option<&str>, cwd: &std::path::Path, env: &[(&str, &str)]) -> Result<(String, String, bool), String> {
    let mut cmd = tokio::process::Command::new("/bin/zsh");
    cmd.arg("-lc").arg("exec \"$@\"").arg("lanthorn").arg(path);
    cmd.args(args);
    cmd.envs(env.iter().copied());
    cmd.current_dir(cwd);
    cmd.stdin(std::process::Stdio::piped());
    cmd.stdout(std::process::Stdio::piped());
    cmd.stderr(std::process::Stdio::piped());
    cmd.kill_on_drop(true);
    let mut child = cmd.spawn().map_err(|e| format!("couldn't start {path}: {e}"))?;
    if let Some(mut si) = child.stdin.take() {
        if let Some(text) = stdin {
            let _ = si.write_all(text.as_bytes()).await;
        }
        drop(si);
    }
    let out = tokio::time::timeout(TIMEOUT, child.wait_with_output())
        .await
        .map_err(|_| format!("timed out after {}s", TIMEOUT.as_secs()))?
        .map_err(|e| e.to_string())?;
    Ok((
        String::from_utf8_lossy(&out.stdout).to_string(),
        String::from_utf8_lossy(&out.stderr).to_string(),
        out.status.success(),
    ))
}

const NO_THINKING: [(&str, &str); 1] = [("MAX_THINKING_TOKENS", "0")];

async fn complete_agent(app: &AppHandle, p: &Provider, model: Option<&str>, system: &str, user: &str, quick: bool, effort: Option<&str>) -> Result<(String, Option<String>, Usage), String> {
    let cwd = settings::work_dir(app)?;
    let path = p.path.clone().ok_or("agent has no path")?;
    match p.cli.as_deref() {
        Some("claude") => {
            // tools off, no session, no user hooks/plugins; our system prompt replaces the (large) default
            let mut args: Vec<String> = ["-p", "--tools", "", "--no-session-persistence", "--setting-sources", "", "--output-format", "json", "--system-prompt"]
                .iter()
                .map(|s| s.to_string())
                .collect();
            args.push(system.to_string());
            if let Some(m) = model {
                args.push("--model".into());
                args.push(m.to_string());
            }
            if let (Some(e), false) = (effort, quick) {
                args.push("--effort".into());
                args.push(e.to_string());
            }
            let (out, err, ok) = run_cli_env(&path, args, Some(user), &cwd, if quick { &NO_THINKING } else { &[] }).await?;
            let v: Value = serde_json::from_str(out.trim()).map_err(|_| format!("claude returned non-JSON: {}", trunc(&format!("{out}{err}"))))?;
            if v["is_error"].as_bool().unwrap_or(!ok) {
                return Err(v["result"].as_str().unwrap_or("claude reported an error").to_string());
            }
            let used = v["modelUsage"].as_object().and_then(|m| m.keys().next().cloned());
            let usage = usage_of(&v);
            v["result"].as_str().map(|s| (s.to_string(), used, usage)).ok_or_else(|| "claude returned no result".into())
        }
        Some("hermes") => {
            let prompt = format!("{system}\n\n{user}");
            let mut args: Vec<String> = vec!["-z".into(), prompt];
            if let Some(m) = model {
                args.push("-m".into());
                args.push(m.to_string());
            }
            let (out, err, ok) = run_cli(&path, args, None, &cwd).await?;
            if !ok || out.trim().is_empty() {
                return Err(trunc(&format!("{out}{err}")));
            }
            if out.contains("API call failed") {
                return Err(trunc(&out));
            }
            Ok((out.trim().to_string(), None, Usage::default()))
        }
        Some("codex") => {
            // `codex exec` reads the prompt from stdin ("-"), runs in a read-only sandbox, and writes the final
            // message to a file, which is cleaner than scraping its progress output. Untested until a Codex is installed.
            let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
            let out_file = cwd.join(format!("codex-{stamp}.txt"));
            let mut args: Vec<String> = ["exec", "--skip-git-repo-check", "--sandbox", "read-only", "--output-last-message"].iter().map(|s| s.to_string()).collect();
            args.push(out_file.to_string_lossy().to_string());
            if let Some(m) = model {
                args.push("-m".into());
                args.push(m.to_string());
            }
            args.push("-".into());
            let prompt = format!("{system}\n\n{user}");
            let (out, err, ok) = run_cli(&path, args, Some(&prompt), &cwd).await?;
            let last = std::fs::read_to_string(&out_file).ok();
            let _ = std::fs::remove_file(&out_file);
            match last.map(|t| t.trim().to_string()).filter(|t| !t.is_empty()) {
                Some(t) => Ok((t, None, Usage::default())),
                None if ok && !out.trim().is_empty() => Ok((out.trim().to_string(), None, Usage::default())),
                None => Err(trunc(&format!("codex gave no answer. {err}{out}"))),
            }
        }
        Some(other) => Err(format!("the {other} adapter isn't built yet")),
        None => Err("agent has no cli".into()),
    }
}

async fn complete_endpoint(p: &Provider, model: Option<&str>, system: &str, user: &str) -> Result<(String, Usage), String> {
    let base = p.base_url.clone().filter(|b| !b.is_empty()).ok_or("endpoint has no base URL")?;
    let model = model.map(|m| m.to_string()).ok_or("endpoint has no model: set one in Settings")?;
    let url = format!("{}/chat/completions", base.trim_end_matches('/'));
    let client = reqwest::Client::builder().timeout(TIMEOUT).build().map_err(|e| e.to_string())?;
    let key = settings::secret_get(&p.id);
    let attempt = |json_mode: bool| {
        let mut body = json!({
            "model": model,
            "temperature": 0.2,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
        });
        if json_mode {
            body["response_format"] = json!({"type": "json_object"});
        }
        let mut req = client.post(&url).json(&body);
        if let Some(k) = &key {
            req = req.bearer_auth(k);
        }
        req
    };
    let mut resp = attempt(true).send().await.map_err(|e| format!("can't reach {url}: {e}"))?;
    if resp.status() == reqwest::StatusCode::BAD_REQUEST {
        // some local servers reject response_format; retry plain
        resp = attempt(false).send().await.map_err(|e| e.to_string())?;
    }
    let status = resp.status();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!("HTTP {status}: {}", trunc(&text)));
    }
    let v: Value = serde_json::from_str(&text).map_err(|_| format!("non-JSON reply: {}", trunc(&text)))?;
    let usage = usage_of(&v);
    v["choices"][0]["message"]["content"]
        .as_str()
        .map(|s| (s.to_string(), usage))
        .ok_or_else(|| format!("no content in reply: {}", trunc(&text)))
}

fn trunc(s: &str) -> String {
    let t = s.trim();
    if t.chars().count() > 400 { format!("{}…", t.chars().take(400).collect::<String>()) } else { t.to_string() }
}

/// A job's call: quick jobs answer without silent reasoning, and the small model falls back to its alias where the CLI does not know it.
/// effort: "low" when the reader is waiting on this answer (a passage with no picture yet): about a quarter of the time of the default.
pub async fn complete_job(app: &AppHandle, job: &str, p: &Provider, model: Option<String>, system: &str, user: &str, image: Option<&std::path::Path>, effort: Option<&str>) -> Result<Completion, String> {
    let q = quick(job);
    let effort = effort.filter(|e| matches!(*e, "low" | "medium" | "high"));
    let go = |m: Option<String>| async move {
        match image {
            Some(i) => describe_image(app, p, m, system, user, i, q).await,
            None => complete_with(app, p, m, system, user, q, effort).await,
        }
    };
    match go(model.clone()).await {
        Err(e) if model.as_deref() == Some(SMALL) && e.to_lowercase().contains("model") => go(Some("haiku".into())).await,
        r => r,
    }
}

pub async fn complete_with(app: &AppHandle, p: &Provider, model: Option<String>, system: &str, user: &str, quick: bool, effort: Option<&str>) -> Result<Completion, String> {
    let t = Instant::now();
    let asked = model.clone().unwrap_or_default();
    let (text, used, usage) = match p.kind.as_str() {
        "agent" => complete_agent(app, p, model.as_deref(), system, user, quick, effort).await?,
        "endpoint" => { let (x, u) = complete_endpoint(p, model.as_deref(), system, user).await?; (x, None, u) }
        other => return Err(format!("unknown provider kind '{other}'")),
    };
    Ok(Completion { text, provider_id: p.id.clone(), model: used.unwrap_or(asked), ms: t.elapsed().as_millis(), usage })
}

pub async fn test(app: &AppHandle, p: &Provider, model: Option<String>) -> TestResult {
    let t = Instant::now();
    match complete_with(app, p, model, "Reply with JSON only.", "{\"reply\":\"ok\"}", true, None).await {
        Ok(c) => TestResult { ok: true, ms: c.ms, sample: trunc(&c.text), model: c.model, error: None },
        Err(e) => TestResult { ok: false, ms: t.elapsed().as_millis(), sample: String::new(), model: String::new(), error: Some(e) },
    }
}

/// Ask an OpenAI-compatible server which models it offers (GET {base}/models). Uses the saved key for a saved
/// provider, or the one passed for a not-yet-saved endpoint.
pub async fn endpoint_models(provider: Option<&Provider>, base_url: Option<String>, key: Option<String>) -> Result<Vec<String>, String> {
    let base = provider
        .and_then(|p| p.base_url.clone())
        .or(base_url)
        .filter(|b| !b.is_empty())
        .ok_or("no base URL")?;
    let key = provider.and_then(|p| settings::secret_get(&p.id)).or(key).filter(|k| !k.is_empty());
    let url = format!("{}/models", base.trim_end_matches('/'));
    let client = reqwest::Client::builder().timeout(Duration::from_secs(15)).build().map_err(|e| e.to_string())?;
    let mut req = client.get(&url);
    if let Some(k) = key {
        req = req.bearer_auth(k);
    }
    let resp = req.send().await.map_err(|e| format!("can't reach {url}: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!("HTTP {status}: {}", trunc(&text)));
    }
    let v: Value = serde_json::from_str(&text).map_err(|_| format!("non-JSON reply: {}", trunc(&text)))?;
    let mut ids: Vec<String> = v["data"]
        .as_array()
        .or_else(|| v["models"].as_array()) // some local servers use "models"
        .map(|a| a.iter().filter_map(|m| m["id"].as_str().or_else(|| m["name"].as_str()).map(String::from)).collect())
        .unwrap_or_default();
    ids.sort();
    ids.dedup();
    if ids.is_empty() {
        return Err("the server returned no models".into());
    }
    Ok(ids)
}

/// Ask a vision question about one image. Only the Claude Code CLI can do this here: it is given the Read tool and the image's folder.
fn b64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len() * 4 / 3 + 4);
    for c in data.chunks(3) {
        let n = (u32::from(c[0]) << 16) | (u32::from(*c.get(1).unwrap_or(&0)) << 8) | u32::from(*c.get(2).unwrap_or(&0));
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

/// A model looks at one picture. The picture goes in the message itself (not through a file-reading tool, which costs a second model
/// turn and a large tool prompt: about ten times the price).
pub async fn describe_image(app: &AppHandle, p: &Provider, model: Option<String>, system: &str, user: &str, image: &std::path::Path, quick: bool) -> Result<Completion, String> {
    let t = Instant::now();
    if p.kind != "agent" || p.cli.as_deref() != Some("claude") {
        return Err("looking at pictures needs the Claude Code CLI as the model".into());
    }
    let path = p.path.clone().ok_or("agent has no path")?;
    let cwd = settings::work_dir(app)?;
    let bytes = std::fs::read(image).map_err(|e| format!("can't read the picture: {e}"))?;
    let msg = json!({"type": "user", "message": {"role": "user", "content": [
        {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": b64(&bytes)}},
        {"type": "text", "text": user},
    ]}});
    let mut args: Vec<String> = ["-p", "--tools", "", "--no-session-persistence", "--setting-sources", "", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--system-prompt"]
        .iter()
        .map(|x| x.to_string())
        .collect();
    args.push(system.to_string());
    if let Some(m) = model.as_deref() {
        args.push("--model".into());
        args.push(m.to_string());
    }
    let (out, err, ok) = run_cli_env(&path, args, Some(&format!("{msg}\n")), &cwd, if quick { &NO_THINKING } else { &[] }).await?;
    // the last line of the stream is the result
    let v: Value = out
        .lines()
        .rev()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .find(|v| v["type"] == "result")
        .ok_or_else(|| format!("claude gave no result: {}", trunc(&format!("{out}{err}"))))?;
    if v["is_error"].as_bool().unwrap_or(!ok) {
        return Err(v["result"].as_str().unwrap_or("claude reported an error").to_string());
    }
    let used = v["modelUsage"].as_object().and_then(|m| m.keys().next().cloned());
    let usage = usage_of(&v);
    let text = v["result"].as_str().ok_or("claude returned no result")?.to_string();
    Ok(Completion { text, provider_id: p.id.clone(), model: used.unwrap_or_else(|| model.unwrap_or_default()), ms: t.elapsed().as_millis(), usage })
}
