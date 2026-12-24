//! Browsers can't look at the photos on a device, and the page handles files people choose.

use crate::{Access, LocalItem, LocalRef};

pub const UNAVAILABLE: &str = "Not available in a browser";

pub async fn access() -> Access {
    Access::Unavailable
}
pub async fn request_access() -> Access {
    Access::Unavailable
}
pub fn default_folders() -> Vec<String> {
    Vec::new()
}
pub fn device_name() -> String {
    "Browser".into()
}
pub async fn list(_: Vec<String>) -> Result<Vec<LocalItem>, String> {
    Ok(Vec::new())
}
pub async fn thumbnail(_: String) -> Result<String, String> {
    Err(UNAVAILABLE.into())
}
pub async fn remove(_: Vec<LocalRef>, _: bool) -> Result<Vec<String>, String> {
    Err(UNAVAILABLE.into())
}
