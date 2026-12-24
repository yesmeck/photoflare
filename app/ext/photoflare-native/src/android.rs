//! Android: the MediaStore. Originals are opened as they were shot, location included.

use std::{fs::File, os::fd::AsRawFd, os::fd::FromRawFd, path::Path, time::Duration};

use nsh::{
    jni::{
        JNIEnv,
        errors::Result as Jni,
        objects::{JByteArray, JObject, JString, JValue},
    },
    permissions::{self, Permission},
};
use nsh_core::{
    geometry::{DevicePixels, Percentage},
    picker::PickRequest,
    prelude::*,
};

use crate::{
    Access, LocalItem, LocalRef,
    media::{self, Original, PREVIEW_EDGE},
};

const IMAGES: &str = "android.permission.READ_MEDIA_IMAGES";
const VIDEO: &str = "android.permission.READ_MEDIA_VIDEO";
const SELECTED: &str = "android.permission.READ_MEDIA_VISUAL_USER_SELECTED";
const STORAGE: &str = "android.permission.READ_EXTERNAL_STORAGE";
const LOCATION: &str = "android.permission.ACCESS_MEDIA_LOCATION";

const URI: &str = "Landroid/net/Uri;";
/// `MEDIA_TYPE_IMAGE` and `MEDIA_TYPE_VIDEO`.
const IMAGE_OR_VIDEO: &str = "media_type IN (1, 3) AND is_pending = 0";

fn context() -> JObject<'static> {
    // SAFETY: NSH sets the application context, a global reference it never deletes, before any app code runs.
    unsafe { JObject::from_raw(ndk_context::android_context().context().cast()) }
}

fn sdk() -> i32 {
    nsh::with_env(|env| env.get_static_field("android/os/Build$VERSION", "SDK_INT", "I")?.i()).unwrap_or(30)
}

fn build_field(name: &str) -> Option<String> {
    nsh::with_env(|env| {
        let value = env.get_static_field("android/os/Build", name, "Ljava/lang/String;")?.l()?;
        text(env, value)
    })
    .ok()
    .flatten()
}

fn text(env: &mut JNIEnv<'_>, value: JObject<'_>) -> Jni<Option<String>> {
    if value.is_null() { Ok(None) } else { Ok(Some(env.get_string(&JString::from(value))?.into())) }
}

async fn off_thread<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    blocking(work).await.map_err(|error| error.to_string())?
}

fn java<T>(what: &str, work: impl FnOnce(&mut JNIEnv<'_>) -> Jni<T>) -> Result<T, String> {
    nsh::with_env(work).map_err(|error| format!("{what}: {error}"))
}

// ---- Access ----

fn wanted() -> Vec<&'static str> {
    match sdk() {
        34.. => vec![IMAGES, VIDEO, SELECTED, LOCATION],
        33 => vec![IMAGES, VIDEO, LOCATION],
        _ => vec![STORAGE, LOCATION],
    }
}

pub async fn access() -> Access {
    let state = |name| permissions::state(name).unwrap_or(Permission::Default);
    let granted = |name| state(name) == Permission::Granted;
    let sdk = sdk();
    if sdk < 30 {
        // Before Android 11 there is no way to tell that an item changed, or to ask for its removal.
        return Access::Unavailable;
    }
    let full = if sdk >= 33 { granted(IMAGES) && granted(VIDEO) } else { granted(STORAGE) };
    let limited = sdk >= 34 && granted(SELECTED);
    if (full || limited) && !granted(LOCATION) {
        // Files would arrive with their location cut out, and a clean-up would then lose it for good.
        return if state(LOCATION) == Permission::Denied { Access::Denied } else { Access::Ask };
    }
    if full {
        Access::Full
    } else if limited {
        Access::Limited
    } else if state(if sdk >= 33 { IMAGES } else { STORAGE }) == Permission::Denied {
        Access::Denied
    } else {
        Access::Ask
    }
}

pub async fn request_access() -> Access {
    let _ = permissions::request(&wanted()).await;
    access().await
}

pub fn default_folders() -> Vec<String> {
    Vec::new()
}

pub fn device_name() -> String {
    build_field("MODEL").unwrap_or_else(|| "Android".into())
}

// ---- Looking things up ----

fn resolver<'a>(env: &mut JNIEnv<'a>) -> Jni<JObject<'a>> {
    env.call_method(context(), "getContentResolver", "()Landroid/content/ContentResolver;", &[])?.l()
}

/// `content://media/external/images/media/12` for the id `image/12`.
fn uri_of<'a>(env: &mut JNIEnv<'a>, id: &str) -> Jni<JObject<'a>> {
    let (kind, number) = id.split_once('/').unwrap_or(("image", "0"));
    let kind = if kind == "video" { "video" } else { "images" };
    let number: i64 = number.parse().unwrap_or(0);
    let address = env.new_string(format!("content://media/external/{kind}/media/{number}"))?;
    env.call_static_method("android/net/Uri", "parse", "(Ljava/lang/String;)Landroid/net/Uri;", &[JValue::Object(&address)])?
        .l()
}

struct Row {
    item: LocalItem,
    mime: &'static str,
    width: u32,
    height: u32,
    duration: Option<f64>,
}

const COLUMNS: [&str; 11] = [
    "_id", "media_type", "_display_name", "_size", "generation_modified", "datetaken", "date_modified", "width", "height",
    "duration", "mime_type",
];

fn query(env: &mut JNIEnv<'_>, filter: &str) -> Jni<Vec<Row>> {
    let resolver = resolver(env)?;
    let volume = env.new_string("external")?;
    let files = env
        .call_static_method(
            "android/provider/MediaStore$Files",
            "getContentUri",
            "(Ljava/lang/String;)Landroid/net/Uri;",
            &[JValue::Object(&volume)],
        )?
        .l()?;
    let columns = env.new_object_array(COLUMNS.len() as i32, "java/lang/String", JObject::null())?;
    for (index, column) in COLUMNS.iter().enumerate() {
        let column = env.new_string(column)?;
        env.set_object_array_element(&columns, index as i32, column)?;
    }
    let filter = env.new_string(filter)?;
    let null = JObject::null();
    let cursor = env
        .call_method(
            &resolver,
            "query",
            "(Landroid/net/Uri;[Ljava/lang/String;Ljava/lang/String;[Ljava/lang/String;Ljava/lang/String;)Landroid/database/Cursor;",
            &[JValue::Object(&files), JValue::Object(&columns), JValue::Object(&filter), JValue::Object(&null), JValue::Object(&null)],
        )?
        .l()?;
    if cursor.is_null() {
        return Ok(Vec::new());
    }
    let mut rows = Vec::new();
    let mut read = || -> Jni<()> {
        while env.call_method(&cursor, "moveToNext", "()Z", &[])?.z()? {
            let row = env.with_local_frame(8, |env| -> Jni<Option<Row>> {
                let long = |env: &mut JNIEnv<'_>, at: i32| env.call_method(&cursor, "getLong", "(I)J", &[JValue::Int(at)])?.j();
                let string = |env: &mut JNIEnv<'_>, at: i32| {
                    let value = env.call_method(&cursor, "getString", "(I)Ljava/lang/String;", &[JValue::Int(at)])?.l()?;
                    text(env, value)
                };
                let name = string(env, 2)?.unwrap_or_default();
                let said = string(env, 10)?.unwrap_or_default();
                let Some(mime) = media::supported(&said).or_else(|| media::mime_of(&name)) else { return Ok(None) };
                let video = mime.starts_with("video/");
                let (number, size, generation) = (long(env, 0)?, long(env, 3)?, long(env, 4)?);
                let (taken, changed) = (long(env, 5)?, long(env, 6)?);
                let duration = long(env, 9)?;
                if size <= 0 {
                    return Ok(None);
                }
                Ok(Some(Row {
                    item: LocalItem {
                        id: format!("{}/{number}", if video { "video" } else { "image" }),
                        rev: format!("{generation}-{size}"),
                        name,
                        size: size as f64,
                        time: if taken > 0 { taken } else { changed * 1000 } as f64,
                        video,
                        removable: true,
                    },
                    mime,
                    width: long(env, 7)?.max(0) as u32,
                    height: long(env, 8)?.max(0) as u32,
                    duration: (video && duration > 0).then_some(duration as f64 / 1000.0),
                }))
            })?;
            rows.extend(row);
        }
        Ok(())
    };
    let outcome = read();
    env.call_method(&cursor, "close", "()V", &[])?;
    outcome.map(|()| rows)
}

fn find(id: &str) -> Result<Row, String> {
    let number: i64 = id.split_once('/').and_then(|(_, n)| n.parse().ok()).ok_or("Unknown item")?;
    java("The photo library can’t be read", |env| query(env, &format!("{IMAGE_OR_VIDEO} AND _id = {number}")))?
        .into_iter()
        .find(|row| row.item.id == id)
        .ok_or_else(|| "It’s no longer on this device".into())
}

pub async fn list(_: Vec<String>) -> Result<Vec<LocalItem>, String> {
    off_thread(|| {
        let rows = java("The photo library can’t be read", |env| query(env, IMAGE_OR_VIDEO))?;
        let mut items: Vec<LocalItem> = rows.into_iter().map(|row| row.item).collect();
        items.sort_by(|a, b| b.time.total_cmp(&a.time));
        Ok(items)
    })
    .await
}

// ---- Pictures ----

fn jpeg(env: &mut JNIEnv<'_>, bitmap: &JObject<'_>, quality: i32) -> Jni<Vec<u8>> {
    let stream = env.new_object("java/io/ByteArrayOutputStream", "()V", &[])?;
    let format = env
        .get_static_field("android/graphics/Bitmap$CompressFormat", "JPEG", "Landroid/graphics/Bitmap$CompressFormat;")?
        .l()?;
    env.call_method(
        bitmap,
        "compress",
        "(Landroid/graphics/Bitmap$CompressFormat;ILjava/io/OutputStream;)Z",
        &[JValue::Object(&format), JValue::Int(quality), JValue::Object(&stream)],
    )?;
    env.call_method(bitmap, "recycle", "()V", &[])?;
    let bytes = env.call_method(&stream, "toByteArray", "()[B", &[])?.l()?;
    env.convert_byte_array(JByteArray::from(bytes))
}

pub async fn thumbnail(id: String) -> Result<String, String> {
    off_thread(move || {
        java("No preview", |env| {
            let (resolver, uri) = (resolver(env)?, uri_of(env, &id)?);
            let size = env.new_object("android/util/Size", "(II)V", &[JValue::Int(320), JValue::Int(320)])?;
            let bitmap = env
                .call_method(
                    &resolver,
                    "loadThumbnail",
                    "(Landroid/net/Uri;Landroid/util/Size;Landroid/os/CancellationSignal;)Landroid/graphics/Bitmap;",
                    &[JValue::Object(&uri), JValue::Object(&size), JValue::Object(&JObject::null())],
                )?
                .l()?;
            jpeg(env, &bitmap, 75)
        })
        .map(|jpeg| media::data_uri(&jpeg))
    })
    .await
}

pub async fn originals(id: String) -> Result<Vec<Original>, String> {
    off_thread(move || {
        let row = find(&id)?;
        let fd = java("The original can’t be opened", |env| {
            let (resolver, uri) = (resolver(env)?, uri_of(env, &id)?);
            let uri = env
                .call_static_method(
                    "android/provider/MediaStore",
                    "setRequireOriginal",
                    format!("({URI}){URI}"),
                    &[JValue::Object(&uri)],
                )?
                .l()?;
            let mode = env.new_string("r")?;
            let opened = env
                .call_method(
                    &resolver,
                    "openFileDescriptor",
                    "(Landroid/net/Uri;Ljava/lang/String;)Landroid/os/ParcelFileDescriptor;",
                    &[JValue::Object(&uri), JValue::Object(&mode)],
                )?
                .l()?;
            env.call_method(&opened, "detachFd", "()I", &[])?.i()
        })?;
        // SAFETY: `detachFd` gave this descriptor up to us.
        let file = unsafe { File::from_raw_fd(fd) };
        Ok(vec![Original {
            file,
            name: row.item.name,
            mime: row.mime,
            time: row.item.time as i64,
            width: row.width,
            height: row.height,
            duration: row.duration,
            _temp: None,
        }])
    })
    .await
}

pub fn still(_id: &str, mime: &str, file: &File) -> Option<Vec<u8>> {
    if mime.starts_with("video/") {
        return nsh::with_env(|env| {
            let retriever = env.new_object("android/media/MediaMetadataRetriever", "()V", &[])?;
            let frame = video_frame(env, &retriever, file);
            if env.exception_check()? {
                env.exception_clear()?;
            }
            env.call_method(&retriever, "release", "()V", &[])?;
            frame
        })
        .ok()
        .flatten();
    }
    // HEIC and AVIF, through the system's decoder.
    let mut request = PickRequest::new(false, 1);
    request.max_dimension = Some(DevicePixels(PREVIEW_EDGE as i32));
    request.quality = Some(Percentage(0.92));
    let path = format!("/proc/self/fd/{}", file.as_raw_fd());
    let picture = nsh::picker::prepare_image(Path::new(&path), "photo.jpg", &request)?;
    Some(picture.data.bytes().to_vec())
}

fn video_frame(env: &mut JNIEnv<'_>, retriever: &JObject<'_>, file: &File) -> Jni<Option<Vec<u8>>> {
    // `FileDescriptor` has no public constructor from a number; a duplicate in a ParcelFileDescriptor does.
    let opened = env
        .call_static_method(
            "android/os/ParcelFileDescriptor",
            "fromFd",
            "(I)Landroid/os/ParcelFileDescriptor;",
            &[JValue::Int(file.as_raw_fd())],
        )?
        .l()?;
    let descriptor = env.call_method(&opened, "getFileDescriptor", "()Ljava/io/FileDescriptor;", &[])?.l()?;
    env.call_method(retriever, "setDataSource", "(Ljava/io/FileDescriptor;)V", &[JValue::Object(&descriptor)])?;
    let edge = JValue::Int(PREVIEW_EDGE as i32);
    // `OPTION_CLOSEST_SYNC`: the key frame nearest half a second in.
    let bitmap = env
        .call_method(
            retriever,
            "getScaledFrameAtTime",
            "(JIII)Landroid/graphics/Bitmap;",
            &[JValue::Long(500_000), JValue::Int(2), edge, edge],
        )?
        .l()?;
    env.call_method(&opened, "close", "()V", &[])?;
    if bitmap.is_null() { Ok(None) } else { jpeg(env, &bitmap, 92).map(Some) }
}

// ---- Removing ----

/// Android asks the person itself. Its sheet can't answer us directly, so what is really gone is read back.
pub async fn remove(items: Vec<LocalRef>, trash: bool) -> Result<Vec<String>, String> {
    let current = list(Vec::new()).await?;
    let unchanged: Vec<String> = items
        .into_iter()
        .filter(|item| current.iter().any(|now| now.id == item.id && now.rev == item.rev))
        .map(|item| item.id)
        .collect();
    // One request can't carry an unlimited number of addresses.
    for chunk in unchanged.chunks(1000) {
        if !confirm(chunk.to_vec(), trash).await? {
            break;
        }
    }
    let left = list(Vec::new()).await?;
    Ok(unchanged.into_iter().filter(|id| !left.iter().any(|item| item.id == *id)).collect())
}

/// Shows the system's sheet and waits until the app is in front again; false when it was turned down.
async fn confirm(ids: Vec<String>, trash: bool) -> Result<bool, String> {
    let first = ids[0].clone();
    run_on_main_thread(move || {
        java("The clean-up can’t be started", |env| {
            let Some(activity) = nsh::presenting_activity(env)? else { return Ok(false) };
            let uris = env.new_object("java/util/ArrayList", "()V", &[])?;
            for id in &ids {
                env.with_local_frame(8, |env| -> Jni<()> {
                    let uri = uri_of(env, id)?;
                    env.call_method(&uris, "add", "(Ljava/lang/Object;)Z", &[JValue::Object(&uri)])?;
                    Ok(())
                })?;
            }
            let resolver = resolver(env)?;
            let (resolver, uris) = (JValue::Object(&resolver), JValue::Object(&uris));
            let request = if trash {
                env.call_static_method(
                    "android/provider/MediaStore",
                    "createTrashRequest",
                    "(Landroid/content/ContentResolver;Ljava/util/Collection;Z)Landroid/app/PendingIntent;",
                    &[resolver, uris, JValue::Bool(1)],
                )?
            } else {
                env.call_static_method(
                    "android/provider/MediaStore",
                    "createDeleteRequest",
                    "(Landroid/content/ContentResolver;Ljava/util/Collection;)Landroid/app/PendingIntent;",
                    &[resolver, uris],
                )?
            }
            .l()?;
            let sender = env.call_method(&request, "getIntentSender", "()Landroid/content/IntentSender;", &[])?.l()?;
            env.call_method(
                activity.as_obj(),
                "startIntentSender",
                "(Landroid/content/IntentSender;Landroid/content/Intent;III)V",
                &[JValue::Object(&sender), JValue::Object(&JObject::null()), JValue::Int(0), JValue::Int(0), JValue::Int(0)],
            )?;
            Ok(true)
        })
    })
    .await
    .map_err(|error| error.to_string())??
    .then_some(())
    .ok_or("Open the app to clean up")?;

    let focused = || async {
        run_on_main_thread(|| {
            nsh::with_env(|env| match nsh::presenting_activity(env)? {
                Some(activity) => env.call_method(activity.as_obj(), "hasWindowFocus", "()Z", &[])?.z(),
                None => Ok(false),
            })
            .unwrap_or(false)
        })
        .await
        .unwrap_or(false)
    };
    // First the sheet takes the focus, then the app gets it back.
    for _ in 0..50 {
        if !focused().await {
            break;
        }
        timer(Duration::from_millis(100)).await;
    }
    while !focused().await {
        timer(Duration::from_millis(200)).await;
    }
    timer(Duration::from_millis(300)).await;
    off_thread(move || Ok(find(&first).is_err())).await
}
