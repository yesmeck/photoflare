//! Desktops: the photos in folders the person chose. HEIC, AVIF and video stills come from tools the system has.

use std::{
    collections::HashSet,
    fs::{self, File, Metadata},
    io::BufReader,
    path::{Path, PathBuf},
    process::Command,
    time::UNIX_EPOCH,
};

use nsh_core::prelude::*;
use walkdir::WalkDir;

use crate::{
    Access, LocalItem, LocalRef,
    media::{self, Original, PREVIEW_EDGE},
};

pub async fn access() -> Access {
    Access::Full
}
pub async fn request_access() -> Access {
    Access::Full
}

pub fn default_folders() -> Vec<String> {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
    let pictures = home.map(|home| home.join("Pictures")).filter(|path| path.is_dir());
    pictures.into_iter().map(|path| path.to_string_lossy().into_owned()).collect()
}

pub async fn pick(folders: bool) -> Result<Vec<String>, String> {
    let title = if folders { "Choose folders to back up" } else { "Add photos and videos" };
    // macOS only makes its panels on the main thread.
    let chosen = if folders {
        run_on_main_thread(move || rfd::AsyncFileDialog::new().set_title(title).pick_folders()).await.map_err(|e| e.to_string())?.await
    } else {
        run_on_main_thread(move || rfd::AsyncFileDialog::new().set_title(title).add_filter("Photos and videos", media::EXTENSIONS).pick_files())
            .await
            .map_err(|e| e.to_string())?
            .await
    };
    Ok(chosen.unwrap_or_default().iter().map(|file| file.path().to_string_lossy().into_owned()).collect())
}

pub fn device_name() -> String {
    let system = if cfg!(target_os = "macos") { "Mac" } else if cfg!(windows) { "Windows PC" } else { "Linux PC" };
    let host = fs::read_to_string("/etc/hostname").ok().or_else(|| std::env::var("COMPUTERNAME").ok());
    host.map(|h| h.trim().chars().take(40).collect::<String>()).filter(|h| !h.is_empty()).unwrap_or_else(|| system.into())
}

fn modified(meta: &Metadata) -> u128 {
    meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos())
}
fn rev(meta: &Metadata) -> String {
    format!("{}-{}", modified(meta), meta.len())
}

pub async fn list(folders: Vec<String>) -> Result<Vec<LocalItem>, String> {
    blocking(move || scan(&folders)).await.map_err(|error| error.to_string())
}

fn scan(folders: &[String]) -> Vec<LocalItem> {
    let mut seen = HashSet::new();
    let mut items = Vec::new();
    for folder in folders {
        let visible = |entry: &walkdir::DirEntry| entry.depth() == 0 || !entry.file_name().to_string_lossy().starts_with('.');
        for entry in WalkDir::new(folder).into_iter().filter_entry(visible).flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(mime) = media::mime_of(&name) else { continue };
            let Ok(meta) = fs::symlink_metadata(entry.path()) else { continue };
            // A path that isn't valid text couldn't be found again.
            let Some(path) = entry.path().to_str() else { continue };
            if !meta.is_file() || meta.len() == 0 || !seen.insert(path.to_owned()) {
                continue;
            }
            items.push(LocalItem {
                id: path.to_owned(),
                rev: rev(&meta),
                name,
                size: meta.len() as f64,
                time: (modified(&meta) / 1_000_000) as f64,
                video: mime.starts_with("video/"),
                removable: true,
            });
        }
    }
    items.sort_by(|a, b| b.time.total_cmp(&a.time));
    items
}

pub async fn thumbnail(id: String) -> Result<String, String> {
    blocking(move || {
        let path = Path::new(&id);
        let direct = File::open(path).ok().and_then(|file| media::small(BufReader::new(file), 320));
        direct
            .or_else(|| media::small(std::io::Cursor::new(tool_still(path, 320)?), 320))
            .map(|jpeg| media::data_uri(&jpeg))
            .ok_or_else(|| "No preview".to_owned())
    })
    .await
    .map_err(|error| error.to_string())?
}

pub async fn originals(id: String) -> Result<Vec<Original>, String> {
    blocking(move || {
        let path = PathBuf::from(&id);
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let mime = media::mime_of(&name).ok_or("This file type isn’t supported")?;
        let file = File::open(&path).map_err(|error| format!("The file can’t be opened: {error}"))?;
        let meta = file.metadata().map_err(|error| error.to_string())?;
        let (width, height, duration) = if mime.starts_with("video/") { probe(&path) } else { (0, 0, None) };
        Ok(vec![Original { file, name, mime, time: (modified(&meta) / 1_000_000) as i64, width, height, duration, _temp: None }])
    })
    .await
    .map_err(|error| error.to_string())?
}

pub fn still(id: &str, _mime: &str, _file: &File) -> Option<Vec<u8>> {
    tool_still(Path::new(id), PREVIEW_EDGE)
}

/// A JPEG of a file from `sips` on a Mac, or `ffmpeg` where it is installed.
fn tool_still(path: &Path, edge: u32) -> Option<Vec<u8>> {
    let video = media::mime_of(path.to_str()?)?.starts_with("video/");
    if cfg!(target_os = "macos") && !video {
        static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let out = media::Temp(std::env::temp_dir().join(format!("photoflare-{}-{n}.jpg", std::process::id())));
        let made = Command::new("sips")
            .args(["-s", "format", "jpeg", "-Z", &edge.to_string()])
            .arg(path)
            .arg("--out")
            .arg(&out.0)
            .output()
            .is_ok_and(|o| o.status.success());
        return made.then(|| fs::read(&out.0).ok()).flatten();
    }
    let frame = |seek: &[&str]| {
        let scale = format!("scale='min({edge},iw)':'min({edge},ih)':force_original_aspect_ratio=decrease");
        let output = Command::new("ffmpeg")
            .args(["-v", "error", "-nostdin"])
            .args(seek)
            .arg("-i")
            .arg(path)
            .args(["-frames:v", "1", "-vf", &scale, "-q:v", "3", "-f", "image2pipe", "-c:v", "mjpeg", "pipe:1"])
            .output()
            .ok()?;
        (output.status.success() && !output.stdout.is_empty()).then_some(output.stdout)
    };
    if video { frame(&["-ss", "0.5"]).or_else(|| frame(&[])) } else { frame(&[]) }
}

fn probe(path: &Path) -> (u32, u32, Option<f64>) {
    let read = || {
        let output = Command::new("ffprobe")
            .args(["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json"])
            .arg(path)
            .output()
            .ok()?;
        serde_json::from_slice::<serde_json::Value>(&output.stdout).ok()
    };
    let Some(found) = read() else { return (0, 0, None) };
    let side = |name| found["streams"][0][name].as_u64().unwrap_or(0) as u32;
    (side("width"), side("height"), found["format"]["duration"].as_str().and_then(|d| d.parse().ok()))
}

/// Always to the system's trash: a desktop's files can be put back from there.
pub async fn remove(items: Vec<LocalRef>, _trash: bool) -> Result<Vec<String>, String> {
    blocking(move || {
        items
            .into_iter()
            .filter(|item| fs::symlink_metadata(&item.id).is_ok_and(|meta| meta.is_file() && rev(&meta) == item.rev))
            .filter(|item| trash::delete(&item.id).is_ok() && !Path::new(&item.id).exists())
            .map(|item| item.id)
            .collect()
    })
    .await
    .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_photos_once_and_skips_everything_else() {
        let dir = tempfile::tempdir().unwrap();
        let at = |name: &str| dir.path().join(name);
        fs::create_dir_all(at("trip/.cache")).unwrap();
        for name in ["a.JPG", "trip/b.mov", "trip/notes.txt", "trip/.cache/c.jpg", ".d.jpg"] {
            fs::write(at(name), b"x").unwrap();
        }
        fs::write(at("empty.png"), b"").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(at("a.JPG"), at("link.jpg")).unwrap();
        let folders = [dir.path().to_string_lossy().into_owned(), at("trip").to_string_lossy().into_owned()];
        let mut names: Vec<_> = scan(&folders).into_iter().map(|item| (item.name, item.video)).collect();
        names.sort();
        assert_eq!(names, [("a.JPG".to_owned(), false), ("b.mov".to_owned(), true)]);
    }

    #[test]
    fn a_changed_file_gets_a_new_rev() {
        let dir = tempfile::tempdir().unwrap();
        let folder = [dir.path().to_string_lossy().into_owned()];
        fs::write(dir.path().join("a.jpg"), b"one").unwrap();
        let before = scan(&folder)[0].rev.clone();
        fs::write(dir.path().join("a.jpg"), b"other").unwrap();
        assert_ne!(scan(&folder)[0].rev, before);
    }
}
