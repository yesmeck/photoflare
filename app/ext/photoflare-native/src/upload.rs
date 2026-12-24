//! Sends an item's originals and previews to the library, the way the web app does.

use std::{
    io::{Read, Seek, SeekFrom},
    time::Duration,
};

use nsh_core::{platform::HttpRequest, prelude::*};
use serde_json::{Value, json};

use crate::{
    Uploaded,
    media::{self, Original, Prepared},
    platform,
};

/// Cloudflare refuses bodies over 100 MB, so larger files go up in parts of this size.
const PART: u64 = 32 << 20;

pub struct Failure {
    /// The server's answer; 0 when it couldn't be reached, 1 when the problem is on this device.
    pub status: u16,
    pub message: String,
}

impl From<String> for Failure {
    fn from(message: String) -> Self {
        Self { status: 1, message }
    }
}

struct Server<'a> {
    base: &'a str,
    token: &'a str,
}

impl Server<'_> {
    /// Retries dropped connections and server errors; a refusal won't change by asking again.
    async fn send(&self, method: &str, path: &str, kind: &str, body: Vec<u8>) -> Result<Value, Failure> {
        let mut attempt = 0;
        loop {
            let request = HttpRequest::new(method, format!("{}{path}", self.base))
                .header("authorization", format!("Bearer {}", self.token))
                .header("content-type", kind)
                .body(body.clone());
            let failure = match fetch(request).await {
                Ok(answer) if answer.ok() => return Ok(serde_json::from_slice(&answer.body).unwrap_or(Value::Null)),
                Ok(answer) => {
                    let said = serde_json::from_slice::<Value>(&answer.body).ok();
                    let message = said.as_ref().and_then(|v| v["error"].as_str()).map(str::to_owned);
                    Failure { status: answer.status(), message: message.unwrap_or_else(|| format!("The server answered {}", answer.status())) }
                }
                Err(_) => Failure { status: 0, message: "Can’t reach the server. Check your connection.".into() },
            };
            if attempt == 3 || (400..500).contains(&failure.status) {
                return Err(failure);
            }
            timer(Duration::from_secs(1 << attempt)).await;
            attempt += 1;
        }
    }

    async fn json(&self, path: &str, body: Value) -> Result<Value, Failure> {
        self.send("POST", path, "application/json", body.to_string().into_bytes()).await
    }
}

pub async fn upload(base: &str, token: &str, id: &str) -> Result<Uploaded, Failure> {
    let server = Server { base, token };
    let mut result = Uploaded { duplicate: true, ..Uploaded::default() };
    for original in platform::originals(id.to_owned()).await? {
        let id = id.to_owned();
        let (original, prepared) = off_thread(move || {
            let mut original = original;
            let (mime, file) = (original.mime, original.file.try_clone().map_err(|e| e.to_string())?);
            let prepared = media::prepare(&mut original, || platform::still(&id, mime, &file))?;
            Ok((original, prepared))
        })
        .await?;
        let (hash, size) = (prepared.hash.clone(), prepared.size);
        let one = send_file(&server, original, prepared).await?;
        if result.id.is_empty() {
            result.id = one.id;
        }
        result.duplicate &= one.duplicate;
        result.trashed |= one.trashed;
        result.hashes.push(hash);
        result.size += size as f64;
    }
    Ok(result)
}

async fn off_thread<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, Failure> {
    Ok(blocking(work).await.map_err(|error| format!("The file can’t be prepared: {error}"))??)
}

async fn send_file(server: &Server<'_>, original: Original, prepared: Prepared) -> Result<Uploaded, Failure> {
    let reserved = server.json("/api/photos", prepared.meta).await?;
    let id = reserved["id"].as_str().ok_or_else(|| "The server’s answer makes no sense".to_owned())?.to_owned();
    let done = Uploaded {
        id: id.clone(),
        duplicate: reserved["duplicate"] == true,
        trashed: reserved["trashed"] == true,
        ..Uploaded::default()
    };
    if done.duplicate || done.trashed {
        return Ok(done);
    }

    let bits = media::look(&prepared.thumb);
    server.send("PUT", &format!("/api/uploads/{id}/thumb"), "image/jpeg", prepared.thumb).await?;
    server.send("PUT", &format!("/api/uploads/{id}/preview"), "image/jpeg", prepared.preview).await?;
    let (size, mime) = (prepared.size, original.mime);
    let mut original = original;
    if size <= PART {
        let (_original, bytes) = read(original, 0).await?;
        server.send("PUT", &format!("/api/uploads/{id}/original"), mime, bytes).await?;
    } else {
        let started = server.json(&format!("/api/uploads/{id}/multipart"), json!({})).await?;
        let upload = started["uploadId"].as_str().unwrap_or_default().to_owned();
        let query: String = upload.bytes().map(|b| if b.is_ascii_alphanumeric() { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
        let mut parts = Vec::new();
        for (index, offset) in (0..size).step_by(PART as usize).enumerate() {
            let bytes;
            (original, bytes) = read(original, offset).await?;
            let path = format!("/api/uploads/{id}/multipart/{}?uploadId={query}", index + 1);
            parts.push(server.send("PUT", &path, "application/octet-stream", bytes).await?);
        }
        server.json(&format!("/api/uploads/{id}/multipart/complete"), json!({ "uploadId": upload, "parts": parts })).await?;
    }
    server.json(&format!("/api/uploads/{id}/commit"), json!({})).await?;
    // The photo is safe by now. If this fails, the Similar photos page catches up on it.
    if mime.starts_with("image/") {
        let _ = server.json("/api/similar/fingerprints", json!({ "fingerprints": [{ "id": id, "bits": bits }] })).await;
    }
    Ok(done)
}

/// What a photo that is already in the library looks like.
pub async fn fingerprint(base: &str, token: &str, id: &str) -> Result<Option<String>, Failure> {
    let request = HttpRequest::new("GET", format!("{base}/media/{id}/thumb")).header("authorization", format!("Bearer {token}"));
    match fetch(request).await {
        Ok(answer) if answer.ok() => {
            let thumb = answer.body.to_vec();
            off_thread(move || Ok(media::look(&thumb))).await
        }
        Ok(answer) => Err(Failure { status: answer.status(), message: format!("The server answered {}", answer.status()) }),
        Err(_) => Err(Failure { status: 0, message: "Can’t reach the server. Check your connection.".into() }),
    }
}

async fn read(original: Original, offset: u64) -> Result<(Original, Vec<u8>), Failure> {
    off_thread(move || {
        let mut bytes = Vec::new();
        let mut file = &original.file;
        file.seek(SeekFrom::Start(offset))
            .and_then(|_| file.take(PART).read_to_end(&mut bytes))
            .map_err(|error| format!("The file can’t be read: {error}"))?;
        Ok((original, bytes))
    })
    .await
}
