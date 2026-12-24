//! The photos on this device: finding them, uploading them byte for byte, and removing the ones the app has
//! confirmed are stored. Phones have a photo library, desktops have folders, browsers have neither.

use nsh_core::prelude::*;

#[cfg(not(target_arch = "wasm32"))]
mod fingerprint;
#[cfg(not(target_arch = "wasm32"))]
mod media;
#[cfg(not(target_arch = "wasm32"))]
mod upload;

#[cfg(target_os = "android")]
#[path = "android.rs"]
mod platform;
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
#[path = "desktop.rs"]
mod platform;
#[cfg(target_os = "ios")]
#[path = "ios.rs"]
mod platform;
#[cfg(target_arch = "wasm32")]
#[path = "web.rs"]
mod platform;

#[native_module("photoflare-native")]
fn native(registry: &mut Registry) {
    registry.module::<Device>();
}

/// What the person lets the app do with the photos on this device.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PropEnum)]
pub enum Access {
    /// Every photo and video.
    Full,
    /// Only the ones they picked.
    Limited,
    /// Not asked yet.
    Ask,
    /// Refused; only the system's settings change it.
    Denied,
    /// This platform has no photos to offer.
    #[default]
    Unavailable,
}

/// A photo or video on this device.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct LocalItem {
    /// The library's identifier, or the file's path.
    pub id: String,
    /// Changes whenever the item does.
    pub rev: String,
    /// The file name, as far as the system tells before the item is opened.
    pub name: String,
    /// Bytes; 0 where the system doesn't say.
    pub size: f64,
    /// When it was taken or last changed, in Unix milliseconds.
    pub time: f64,
    /// Whether it is a video.
    pub video: bool,
    /// Whether the system would let the app remove it.
    pub removable: bool,
}

/// An item as it was when the app last looked.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct LocalRef {
    /// The item's `id`.
    pub id: String,
    /// The item's `rev` at that time.
    pub rev: String,
}

/// How an upload ended.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct Uploaded {
    /// The photo's id in the online library.
    pub id: String,
    /// The library already had every file of it.
    pub duplicate: bool,
    /// Someone moved it to the online trash, so it was left there.
    pub trashed: bool,
    /// SHA-256 of each original file: a Live Photo has two.
    pub hashes: Vec<String>,
    /// Bytes of the originals together.
    pub size: f64,
}

/// The photos on this device.
#[module]
pub struct Device;

#[module]
impl Device {
    /// What the app may do with the photos here. Asks nothing.
    pub async fn access() -> Access {
        platform::access().await
    }

    /// Asks for access if the person wasn't asked yet, and resolves with what they allow.
    pub async fn request_access() -> Access {
        platform::request_access().await
    }

    /// The folders a desktop usually keeps photos in; none on phones.
    pub fn default_folders() -> Vec<String> {
        platform::default_folders()
    }

    /// Shows a desktop's dialog for photos and videos, or for folders, and resolves with the paths chosen.
    pub async fn pick(folders: bool) -> Result<Vec<String>, JsError> {
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        return platform::pick(folders).await.map_err(JsError::Error);
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = folders;
            Ok(Vec::new())
        }
    }

    /// What to call this device in the account's list.
    pub fn name() -> String {
        platform::device_name()
    }

    /// Every photo and video, newest first. Desktops look through `folders`, phones ignore them.
    pub async fn list(folders: Vec<String>) -> Result<Vec<LocalItem>, JsError> {
        platform::list(folders).await.map_err(JsError::Error)
    }

    /// A small JPEG of the item as a `data:` address.
    pub async fn thumbnail(id: String) -> Result<String, JsError> {
        platform::thumbnail(id).await.map_err(JsError::Error)
    }

    /// Uploads the item's original files with previews. Rejects with code `SIGNED_OUT` once the token is refused.
    pub async fn upload(server: String, token: String, id: String) -> Result<Uploaded, JsError> {
        #[cfg(not(target_arch = "wasm32"))]
        return upload::upload(&server, &token, &id).await.map_err(|error| match error.status {
            401 => JsError::Error(error.message).with_code("SIGNED_OUT"),
            0 => JsError::Error(error.message).with_code("OFFLINE"),
            _ => JsError::Error(error.message),
        });
        #[cfg(target_arch = "wasm32")]
        {
            let _ = (server, token, id);
            Err(JsError::Error(platform::UNAVAILABLE.into()))
        }
    }

    /// What an uploaded photo looks like, from its thumbnail in the library; empty when it is too plain to compare.
    pub async fn fingerprint(server: String, token: String, id: String) -> Result<String, JsError> {
        #[cfg(not(target_arch = "wasm32"))]
        return upload::fingerprint(&server, &token, &id).await.map(Option::unwrap_or_default).map_err(|error| JsError::Error(error.message));
        #[cfg(target_arch = "wasm32")]
        {
            let _ = (server, token, id);
            Err(JsError::Error(platform::UNAVAILABLE.into()))
        }
    }

    /// Removes the items that are still exactly as listed, after the system's own confirmation where it has one, and
    /// resolves with the ids that are really gone. `trash` keeps them in the system's trash where there is a choice.
    pub async fn remove(items: Vec<LocalRef>, trash: bool) -> Result<Vec<String>, JsError> {
        platform::remove(items, trash).await.map_err(JsError::Error)
    }
}
