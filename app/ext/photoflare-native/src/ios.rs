//! iOS and iPadOS: the photo library through PhotoKit. An asset can be several files (a Live Photo is a picture and
//! a film, an edited photo keeps its original), and all of them are uploaded before one may be removed.

use std::{
    fs::File,
    path::PathBuf,
    sync::{
        Mutex,
        atomic::{AtomicU32, Ordering},
    },
};

use block2::RcBlock;
use nsh_core::{
    geometry::{DevicePixels, Percentage},
    picker::PickRequest,
    prelude::*,
};
use objc2::{
    msg_send,
    rc::{Retained, autoreleasepool},
    runtime::{AnyClass, AnyObject, Bool},
};
use objc2_core_foundation::CGSize;
use objc2_foundation::{NSArray, NSDate, NSDictionary, NSError, NSString, NSURL};
use objc2_ui_kit::UIImage;
use tokio::sync::oneshot;

use crate::{
    Access, LocalItem, LocalRef,
    media::{self, Original, PREVIEW_EDGE, Temp},
};

#[link(name = "Photos", kind = "framework")]
unsafe extern "C" {}

/// `PHAccessLevelReadWrite`.
const READ_WRITE: isize = 2;
/// `PHAssetMediaTypeVideo`.
const VIDEO: isize = 2;
/// `PHAssetEditOperationDelete`.
const DELETE: isize = 1;
/// `PHAssetResourceType`: photo, video, fullSizePhoto, fullSizeVideo, pairedVideo, fullSizePairedVideo.
const FILES: [isize; 6] = [1, 2, 5, 6, 9, 10];

fn class(name: &std::ffi::CStr) -> Result<&'static AnyClass, String> {
    AnyClass::get(name).ok_or_else(|| "The Photos framework can’t be loaded".into())
}

fn access_of(status: isize) -> Access {
    match status {
        0 => Access::Ask,
        3 => Access::Full,
        4 => Access::Limited,
        _ => Access::Denied,
    }
}

pub async fn access() -> Access {
    let Ok(library) = class(c"PHPhotoLibrary") else { return Access::Unavailable };
    // SAFETY: a documented class method, callable from any thread.
    access_of(unsafe { msg_send![library, authorizationStatusForAccessLevel: READ_WRITE] })
}

pub async fn request_access() -> Access {
    let now = access().await;
    if now != Access::Ask {
        return now;
    }
    let (answer, answered) = oneshot::channel();
    let asked = run_on_main_thread(move || {
        let Ok(library) = class(c"PHPhotoLibrary") else { return };
        let answer = Mutex::new(Some(answer));
        let handler = RcBlock::new(move |_status: isize| {
            if let Some(answer) = answer.lock().unwrap_or_else(|e| e.into_inner()).take() {
                let _ = answer.send(());
            }
        });
        // SAFETY: a documented class method; the handler runs once.
        unsafe {
            let _: () = msg_send![library, requestAuthorizationForAccessLevel: READ_WRITE, handler: &*handler];
        }
    })
    .await;
    if asked.is_ok() {
        let _ = answered.await;
    }
    access().await
}

pub fn default_folders() -> Vec<String> {
    Vec::new()
}

pub fn device_name() -> String {
    "iPhone or iPad".into()
}

async fn off_thread<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    blocking(move || autoreleasepool(|_| work())).await.map_err(|error| error.to_string())?
}

// ---- Looking things up ----

pub async fn list(_: Vec<String>) -> Result<Vec<LocalItem>, String> {
    off_thread(|| {
        let asset_class = class(c"PHAsset")?;
        // SAFETY: PhotoKit's documented API. Without options: the person's own library, hidden items left out.
        let found: Retained<AnyObject> = unsafe { msg_send![asset_class, fetchAssetsWithOptions: Option::<&AnyObject>::None] };
        // SAFETY: as above.
        let count: usize = unsafe { msg_send![&found, count] };
        let mut items = Vec::with_capacity(count);
        for index in 0..count {
            autoreleasepool(|_| {
                // SAFETY: `index` is below `count`, and `objectAtIndex:` gives a PHAsset.
                let asset: Retained<AnyObject> = unsafe { msg_send![&found, objectAtIndex: index] };
                // SAFETY: `asset` is a PHAsset.
                items.extend(unsafe { item_of(&asset) });
            });
        }
        items.sort_by(|a, b| b.time.total_cmp(&a.time));
        Ok(items)
    })
    .await
}

/// # Safety
/// `asset` is a `PHAsset`.
unsafe fn item_of(asset: &AnyObject) -> Option<LocalItem> {
    // SAFETY: documented properties of PHAsset.
    unsafe {
        let kind: isize = msg_send![asset, mediaType];
        if kind != 1 && kind != VIDEO {
            return None;
        }
        let id: Retained<NSString> = msg_send![asset, localIdentifier];
        let created: Option<Retained<NSDate>> = msg_send![asset, creationDate];
        let modified: Option<Retained<NSDate>> = msg_send![asset, modificationDate];
        let ms = |date: &Option<Retained<NSDate>>| date.as_ref().map_or(0.0, |d| (d.timeIntervalSince1970() * 1000.0).round());
        let deletable: Bool = msg_send![asset, canPerformEditOperation: DELETE];
        // Only one picture of a burst is listed, so removing it could take others that were never uploaded.
        let burst: Option<Retained<NSString>> = msg_send![asset, burstIdentifier];
        Some(LocalItem {
            id: id.to_string(),
            rev: format!("{}", ms(&modified)),
            name: String::new(),
            size: 0.0,
            time: ms(&created),
            video: kind == VIDEO,
            removable: deletable.as_bool() && burst.is_none(),
        })
    }
}

fn fetch(ids: &[String]) -> Result<Retained<AnyObject>, String> {
    let ids: Vec<_> = ids.iter().map(|id| NSString::from_str(id)).collect();
    let ids = NSArray::from_retained_slice(&ids);
    let asset_class = class(c"PHAsset")?;
    // SAFETY: PhotoKit's documented API.
    Ok(unsafe { msg_send![asset_class, fetchAssetsWithLocalIdentifiers: &*ids, options: Option::<&AnyObject>::None] })
}

fn find(id: &str) -> Result<Retained<AnyObject>, String> {
    let found = fetch(&[id.to_owned()])?;
    // SAFETY: documented property of PHFetchResult.
    let asset: Option<Retained<AnyObject>> = unsafe { msg_send![&found, firstObject] };
    asset.ok_or_else(|| "It’s no longer on this device".into())
}

// ---- Pictures ----

struct Sent(Retained<UIImage>);
// SAFETY: a UIImage is immutable, and UIKit documents it safe to use from any thread.
unsafe impl Send for Sent {}

/// The asset as it shows, `edge` pixels at most, downloaded from iCloud if need be. Blocks its thread.
fn picture(id: &str, edge: u32, quality: f64) -> Option<Vec<u8>> {
    let asset = find(id).ok()?;
    let (sender, receiver) = std::sync::mpsc::channel::<Option<Sent>>();
    let handler = RcBlock::new(move |image: *mut UIImage, _info: *mut NSDictionary<NSString, AnyObject>| {
        // SAFETY: Photos passes an image or nil.
        let _ = sender.send(unsafe { Retained::retain(image) }.map(Sent));
    });
    // SAFETY: PhotoKit's documented API; a synchronous request calls the handler once before it returns.
    unsafe {
        let options: Retained<AnyObject> = msg_send![class(c"PHImageRequestOptions").ok()?, new];
        let _: () = msg_send![&options, setSynchronous: Bool::YES];
        let _: () = msg_send![&options, setDeliveryMode: 1isize]; // high quality
        let _: () = msg_send![&options, setResizeMode: 2isize]; // exact
        let _: () = msg_send![&options, setNetworkAccessAllowed: Bool::YES];
        let manager: Retained<AnyObject> = msg_send![class(c"PHImageManager").ok()?, defaultManager];
        let _: i32 = msg_send![
            &manager,
            requestImageForAsset: &*asset,
            targetSize: CGSize::new(f64::from(edge), f64::from(edge)),
            contentMode: 0isize,
            options: &*options,
            resultHandler: &*handler
        ];
    }
    let image = receiver.try_recv().ok()??;
    let data = UIImage::jpeg_representation(&image.0, 1.0)?;
    // Drawn upright, as the representation only carries its rotation as a tag.
    let mut request = PickRequest::new(false, 1);
    request.max_dimension = Some(DevicePixels(edge as i32));
    request.quality = Some(Percentage(quality as f32));
    let ready = nsh_platform_ios::prepare_image(data.to_vec(), "photo.jpg", &request)?;
    Some(ready.data.bytes().to_vec())
}

pub async fn thumbnail(id: String) -> Result<String, String> {
    off_thread(move || picture(&id, 320, 0.75).map(|jpeg| media::data_uri(&jpeg)).ok_or_else(|| "No preview".into())).await
}

pub fn still(id: &str, _mime: &str, _file: &File) -> Option<Vec<u8>> {
    autoreleasepool(|_| picture(id, PREVIEW_EDGE, 0.92))
}

// ---- Originals ----

/// Each file of the asset, copied byte for byte into a temporary file.
pub async fn originals(id: String) -> Result<Vec<Original>, String> {
    off_thread(move || {
        let asset = find(&id)?;
        // SAFETY: documented properties of PHAsset and class methods of PHAssetResource.
        let (resources, created, width, height, duration): (Retained<NSArray<AnyObject>>, Option<Retained<NSDate>>, usize, usize, f64) = unsafe {
            (
                msg_send![class(c"PHAssetResource")?, assetResourcesForAsset: &*asset],
                msg_send![&asset, creationDate],
                msg_send![&asset, pixelWidth],
                msg_send![&asset, pixelHeight],
                msg_send![&asset, duration],
            )
        };
        let time = created.map_or(0, |date| (date.timeIntervalSince1970() * 1000.0) as i64);
        let mut originals = Vec::new();
        for resource in resources.iter() {
            // SAFETY: documented properties of PHAssetResource.
            let (kind, name): (isize, Retained<NSString>) = unsafe { (msg_send![&resource, r#type], msg_send![&resource, originalFilename]) };
            if !FILES.contains(&kind) {
                continue;
            }
            let name = name.to_string();
            let mime = media::mime_of(&name).ok_or_else(|| format!("{name} isn’t a supported file type"))?;
            let temp = export(&resource)?;
            let file = File::open(&temp.0).map_err(|error| error.to_string())?;
            let video = mime.starts_with("video/");
            originals.push(Original {
                file,
                name,
                mime,
                time,
                width: width as u32,
                height: height as u32,
                duration: (video && duration > 0.0).then_some(duration),
                _temp: Some(temp),
            });
        }
        if originals.is_empty() { Err("Its original isn’t available".into()) } else { Ok(originals) }
    })
    .await
}

fn export(resource: &AnyObject) -> Result<Temp, String> {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let path: PathBuf = std::env::temp_dir().join(format!("upload-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    let temp = Temp(path.clone());
    let _ = std::fs::remove_file(&path);
    let (sender, receiver) = std::sync::mpsc::channel::<Option<String>>();
    let handler = RcBlock::new(move |error: *mut NSError| {
        // SAFETY: Photos passes an error or nil, valid for the call.
        let _ = sender.send(unsafe { error.as_ref() }.map(|error| error.localizedDescription().to_string()));
    });
    // SAFETY: PhotoKit's documented API; the handler runs once, on a queue of Photos', and is copied by the callee.
    unsafe {
        let options: Retained<AnyObject> = msg_send![class(c"PHAssetResourceRequestOptions")?, new];
        let _: () = msg_send![&options, setNetworkAccessAllowed: Bool::YES];
        let manager: Retained<AnyObject> = msg_send![class(c"PHAssetResourceManager")?, defaultManager];
        let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
        let _: () = msg_send![&manager, writeDataForAssetResource: resource, toFile: &*url, options: &*options, completionHandler: &*handler];
    }
    match receiver.recv() {
        Ok(None) => Ok(temp),
        Ok(Some(error)) => Err(format!("The original can’t be read: {error}")),
        Err(_) => Err("The original can’t be read".into()),
    }
}

// ---- Removing ----

/// iOS asks the person itself and keeps what it removes in Recently Deleted, so `trash` makes no difference.
pub async fn remove(items: Vec<LocalRef>, _trash: bool) -> Result<Vec<String>, String> {
    let current = list(Vec::new()).await?;
    let unchanged: Vec<String> = items
        .into_iter()
        .filter(|item| current.iter().any(|now| now.id == item.id && now.rev == item.rev && now.removable))
        .map(|item| item.id)
        .collect();
    if unchanged.is_empty() {
        return Ok(unchanged);
    }
    let ids = unchanged.clone();
    let (answer, answered) = oneshot::channel::<()>();
    run_on_main_thread(move || -> Result<(), String> {
        let assets = fetch(&ids)?;
        let request_class = class(c"PHAssetChangeRequest")?;
        let changes = RcBlock::new(move || {
            // SAFETY: documented to be called inside a change block, with the result of a fetch.
            unsafe {
                let _: () = msg_send![request_class, deleteAssets: &*assets];
            }
        });
        let answer = Mutex::new(Some(answer));
        let done = RcBlock::new(move |_done: Bool, _error: *mut NSError| {
            if let Some(answer) = answer.lock().unwrap_or_else(|e| e.into_inner()).take() {
                let _ = answer.send(());
            }
        });
        // SAFETY: PhotoKit's documented API; both blocks are copied by the callee.
        unsafe {
            let library: Retained<AnyObject> = msg_send![class(c"PHPhotoLibrary")?, sharedPhotoLibrary];
            let _: () = msg_send![&library, performChanges: &*changes, completionHandler: &*done];
        }
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())??;
    let _ = answered.await;
    // What is really gone is read back rather than taken on trust.
    let left = list(Vec::new()).await?;
    Ok(unchanged.into_iter().filter(|id| !left.iter().any(|item| item.id == *id)).collect())
}
