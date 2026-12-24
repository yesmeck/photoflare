//! Reads one original file: its hash, what the camera recorded, and the two previews the library shows.

use std::{
    fs::File,
    io::{BufReader, Cursor, Read, Seek, SeekFrom},
};

use exif::{In, Tag, Value};
use image::{
    DynamicImage, ExtendedColorType, ImageDecoder, ImageEncoder, ImageReader, codecs::jpeg::JpegEncoder, imageops::FilterType,
    metadata::Orientation,
};
use jiff::{Timestamp, civil::DateTime, tz::TimeZone};
use serde_json::{Value as Json, json};
use sha2::{Digest, Sha256};

use crate::fingerprint::fingerprint;

pub const THUMB_EDGE: u32 = 640;
pub const PREVIEW_EDGE: u32 = 2560;

/// One original file, as the platform hands it over.
pub struct Original {
    pub file: File,
    pub name: String,
    pub mime: &'static str,
    /// Used when the file itself doesn't say when it was taken. Unix milliseconds.
    pub time: i64,
    /// Upright size, if the platform knows it.
    pub width: u32,
    pub height: u32,
    pub duration: Option<f64>,
    /// Deletes a temporary copy once the upload is over.
    pub _temp: Option<Temp>,
}

pub struct Temp(#[allow(dead_code)] pub std::path::PathBuf);

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

pub struct Prepared {
    pub hash: String,
    pub size: u64,
    /// The body of `POST /api/photos`.
    pub meta: Json,
    pub thumb: Vec<u8>,
    pub preview: Vec<u8>,
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub const EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "webp", "gif", "avif", "heic", "heif", "mp4", "m4v", "mov", "webm"];

/// The library's name for a file type, or `None` when it doesn't take it.
pub fn mime_of(name: &str) -> Option<&'static str> {
    let extension = name.rsplit_once('.')?.1.to_ascii_lowercase();
    Some(match extension.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "avif" => "image/avif",
        "heic" => "image/heic",
        "heif" => "image/heif",
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        _ => return None,
    })
}

#[cfg(target_os = "android")]
pub fn supported(mime: &str) -> Option<&'static str> {
    ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif", "image/heic", "image/heif", "video/mp4", "video/quicktime", "video/webm"]
        .into_iter()
        .find(|known| *known == mime)
}

/// `still` asks the platform for a picture (JPEG, upright) of a file that needs its decoders: HEIC, AVIF and videos.
pub fn prepare(original: &mut Original, still: impl FnOnce() -> Option<Vec<u8>>) -> Result<Prepared, String> {
    let read = |error: std::io::Error| format!("The file can’t be read: {error}");
    let video = original.mime.starts_with("video/");
    let (hash, size) = hash(&mut original.file).map_err(read)?;
    if size == 0 {
        return Err("This file is empty".into());
    }

    let facts = if video { Facts::default() } else { read_exif(&mut original.file) };
    let recorded = if video { mp4_time(&mut original.file).ok().flatten() } else { None };
    let date_known = facts.taken.is_some() || recorded.is_some();
    let place = if video { mp4_place(&mut original.file).ok().flatten() } else { facts.place };
    let taken = facts.taken.clone().unwrap_or_else(|| local_time(recorded.unwrap_or(original.time)));

    let own_decoder = matches!(original.mime, "image/jpeg" | "image/png" | "image/webp" | "image/gif");
    let picture = if own_decoder {
        original.file.rewind().map_err(read)?;
        decode(BufReader::new(&original.file))
    } else {
        still().and_then(|jpeg| decode(Cursor::new(jpeg)))
    };
    let picture = match picture {
        Some(picture) => picture,
        // The original is still worth keeping when nothing here can play it.
        None if video => Picture { image: placeholder(), icc: None },
        None => return Err("This image is damaged, or this device can’t read its format".into()),
    };

    // The platform's numbers can be from before rotation; the picture is upright.
    let (shown_w, shown_h) = (picture.image.width(), picture.image.height());
    let (width, height) = match (original.width, original.height) {
        _ if own_decoder => (shown_w, shown_h),
        (0, _) | (_, 0) => (shown_w, shown_h),
        (w, h) if (w > h) != (shown_w > shown_h) && shown_w != shown_h => (h, w),
        size => size,
    };
    let preview = fit(&picture.image, PREVIEW_EDGE);
    let thumb = fit(&preview, THUMB_EDGE);
    Ok(Prepared {
        meta: json!({
            "hash": hash, "filename": last_chars(&original.name, 255), "mime": original.mime, "size": size,
            "width": width, "height": height, "duration": original.duration, "takenAt": taken, "dateKnown": date_known,
            "lat": place.map(|p| p.0), "lon": place.map(|p| p.1), "placeRead": true,
            "camera": facts.camera, "lens": facts.lens, "exposure": facts.exposure,
        }),
        hash,
        size,
        thumb: encode(&thumb, picture.icc.as_deref(), 80)?,
        preview: encode(&preview, picture.icc.as_deref(), 85)?,
    })
}

fn last_chars(text: &str, max: usize) -> String {
    text.chars().skip(text.chars().count().saturating_sub(max)).collect()
}

fn hash(file: &mut File) -> std::io::Result<(String, u64)> {
    file.rewind()?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; 1 << 20];
    let mut size = 0;
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hasher.update(&buffer[..n]);
        size += n as u64;
    }
    Ok((hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect(), size))
}

// ---- Pictures ----

struct Picture {
    image: DynamicImage,
    /// Phones shoot in wide colour; without its profile a preview looks dull.
    icc: Option<Vec<u8>>,
}

fn decode<R: std::io::BufRead + Seek>(source: R) -> Option<Picture> {
    let mut decoder = ImageReader::new(source).with_guessed_format().ok()?.into_decoder().ok()?;
    let icc = decoder.icc_profile().ok().flatten();
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut image = DynamicImage::from_decoder(decoder).ok()?;
    image.apply_orientation(orientation);
    Some(Picture { image, icc })
}

fn fit(image: &DynamicImage, edge: u32) -> DynamicImage {
    if image.width().max(image.height()) <= edge { image.clone() } else { image.resize(edge, edge, FilterType::CatmullRom) }
}

fn encode(image: &DynamicImage, icc: Option<&[u8]>, quality: u8) -> Result<Vec<u8>, String> {
    let rgb = opaque(image);
    let mut jpeg = Vec::new();
    let mut encoder = JpegEncoder::new_with_quality(&mut jpeg, quality);
    // A grey or CMYK profile doesn't describe the RGB pixels written here.
    if let Some(icc) = icc.filter(|icc| icc.get(16..20) == Some(b"RGB ")) {
        let _ = encoder.set_icc_profile(icc.to_vec());
    }
    encoder
        .write_image(&rgb, rgb.width(), rgb.height(), ExtendedColorType::Rgb8)
        .map_err(|error| format!("A preview can’t be made: {error}"))?;
    Ok(jpeg)
}

/// Transparent parts become white.
fn opaque(image: &DynamicImage) -> image::RgbImage {
    if image.color().has_alpha() {
        let mut rgba = image.to_rgba8();
        for pixel in rgba.pixels_mut() {
            let alpha = u32::from(pixel[3]);
            for channel in 0..3 {
                pixel[channel] = ((u32::from(pixel[channel]) * alpha + 255 * (255 - alpha)) / 255) as u8;
            }
        }
        DynamicImage::ImageRgba8(rgba).to_rgb8()
    } else {
        image.to_rgb8()
    }
}

/// What a thumbnail looks like, to find similar photos. A damaged one is as good as blank.
pub fn look(thumb: &[u8]) -> Option<String> {
    fingerprint(&opaque(&decode(Cursor::new(thumb))?.image))
}

fn placeholder() -> DynamicImage {
    DynamicImage::ImageRgb8(image::RgbImage::from_pixel(640, 360, image::Rgb([0x3a, 0x40, 0x3c])))
}

/// A small upright JPEG of an image file, for lists.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn small(bytes: impl std::io::BufRead + Seek, edge: u32) -> Option<Vec<u8>> {
    let picture = decode(bytes)?;
    encode(&picture.image.thumbnail(edge, edge), picture.icc.as_deref(), 75).ok()
}

pub fn data_uri(jpeg: &[u8]) -> String {
    use base64::Engine;
    format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(jpeg))
}

// ---- What the camera recorded ----

#[derive(Default)]
struct Facts {
    taken: Option<String>,
    place: Option<(f64, f64)>,
    camera: Option<String>,
    lens: Option<String>,
    exposure: Option<String>,
}

fn read_exif(file: &mut File) -> Facts {
    if file.rewind().is_err() {
        return Facts::default();
    }
    // No readable EXIF is normal for screenshots and messaging apps.
    let Ok(exif) = exif::Reader::new().read_from_container(&mut BufReader::new(file)) else {
        return Facts::default();
    };
    let field = |tag| exif.get_field(tag, In::PRIMARY).map(|field| &field.value);
    let text = |tag| match field(tag) {
        Some(Value::Ascii(parts)) => {
            let text: String = String::from_utf8_lossy(parts.first()?).replace('\0', "").trim().chars().take(100).collect();
            (!text.is_empty()).then_some(text)
        }
        _ => None,
    };
    let number = |tag| match field(tag)? {
        Value::Rational(list) => list.first().map(|r| r.to_f64()),
        value => value.get_uint(0).map(f64::from),
    }
    .filter(|n| n.is_finite() && *n > 0.0);

    let make = text(Tag::Make);
    let camera = text(Tag::Model).map(|model| match &make {
        Some(make) if !model.to_lowercase().starts_with(&make.split(' ').next().unwrap_or_default().to_lowercase()) => {
            format!("{make} {model}")
        }
        _ => model,
    });
    let exposure: Vec<String> = [
        number(Tag::ExposureTime).map(|t| if t < 0.4 { format!("1/{} s", (1.0 / t).round()) } else { format!("{} s", tenth(t)) }),
        number(Tag::FNumber).map(|n| format!("f/{}", tenth(n))),
        number(Tag::FocalLength).map(|n| format!("{} mm", n.round())),
        number(Tag::PhotographicSensitivity).map(|n| format!("ISO {n}")),
    ]
    .into_iter()
    .flatten()
    .collect();

    let degrees = |tag, reference| {
        let Some(Value::Rational(parts)) = field(tag) else { return None };
        let [d, m, s] = parts.get(..3)? else { return None };
        let value = d.to_f64() + m.to_f64() / 60.0 + s.to_f64() / 3600.0;
        let negative = matches!(text(reference).as_deref(), Some("S" | "W"));
        value.is_finite().then_some(if negative { -value } else { value })
    };
    let place = degrees(Tag::GPSLatitude, Tag::GPSLatitudeRef)
        .zip(degrees(Tag::GPSLongitude, Tag::GPSLongitudeRef))
        .filter(real_place);

    Facts {
        taken: text(Tag::DateTimeOriginal).or_else(|| text(Tag::DateTimeDigitized)).and_then(|t| exif_time(&t)),
        place,
        camera,
        lens: text(Tag::LensModel),
        exposure: (!exposure.is_empty()).then(|| exposure.join(" · ")),
    }
}

/// Some cameras write 0,0 when they have no fix.
fn real_place((lat, lon): &(f64, f64)) -> bool {
    (*lat != 0.0 || *lon != 0.0) && lat.abs() <= 90.0 && lon.abs() <= 180.0
}

/// 2.0 → "2", 2.84 → "2.8".
fn tenth(n: f64) -> String {
    ((n * 10.0).round() / 10.0).to_string()
}

/// "2024:05:01 10:00:00" → "2024-05-01T10:00:00"; `None` for blank and impossible dates.
fn exif_time(value: &str) -> Option<String> {
    let mut numbers = value.get(..19)?.split([':', '-', ' ', 'T']).map(|part| part.parse::<i16>().ok());
    let mut next = || numbers.next().flatten();
    let (year, month, day, hour, minute, second) = (next()?, next()?, next()?, next()?, next()?, next()?);
    let small = |n: i16| i8::try_from(n).ok();
    let time = DateTime::new(year, small(month)?, small(day)?, small(hour)?, small(minute)?, small(second)?, 0).ok()?;
    (year > 1800).then(|| time.strftime("%Y-%m-%dT%H:%M:%S").to_string())
}

fn local_time(unix_ms: i64) -> String {
    Timestamp::from_millisecond(unix_ms)
        .unwrap_or(Timestamp::UNIX_EPOCH)
        .to_zoned_datetime(TimeZone::system())
        .strftime("%Y-%m-%dT%H:%M:%S")
        .to_string()
}

/// The recording time from an MP4/MOV `mvhd` box, which sits near the start or the end of the file.
fn mp4_time(file: &mut File) -> std::io::Result<Option<i64>> {
    const EDGE: u64 = 4 << 20;
    let size = file.seek(SeekFrom::End(0))?;
    for start in [0, size.saturating_sub(EDGE)] {
        file.seek(SeekFrom::Start(start))?;
        let mut bytes = Vec::new();
        file.take(EDGE).read_to_end(&mut bytes)?;
        let Some(at) = bytes.windows(4).position(|w| w == b"mvhd") else { continue };
        let Some(header) = bytes.get(at + 4..at + 16) else { continue };
        let seconds = if header[0] == 1 {
            i64::from_be_bytes(header[4..12].try_into().unwrap())
        } else {
            i64::from(u32::from_be_bytes(header[4..8].try_into().unwrap()))
        };
        let unix = seconds.saturating_sub(2_082_844_800); // counted from 1904
        let now = Timestamp::now().as_second();
        return Ok((unix > 631_152_000 && unix < now + 86_400).then_some(unix * 1000));
    }
    Ok(None)
}

/// Where an MP4/MOV was recorded: phones write it as text like "+59.3293+018.0686+012.000/", after one of two names.
fn mp4_place(file: &mut File) -> std::io::Result<Option<(f64, f64)>> {
    const EDGE: u64 = 4 << 20;
    let size = file.seek(SeekFrom::End(0))?;
    for start in [0, size.saturating_sub(EDGE)] {
        file.seek(SeekFrom::Start(start))?;
        let mut bytes = Vec::new();
        file.take(EDGE).read_to_end(&mut bytes)?;
        let named = |name: &[u8]| bytes.windows(name.len()).position(|w| w == name);
        for at in [named(b"\xa9xyz"), named(b"location.ISO6709")].into_iter().flatten() {
            let near = &bytes[at..bytes.len().min(at + (64 << 10))];
            if let Some(place) = (0..near.len()).find_map(|i| iso6709(&near[i..])) {
                return Ok(Some(place).filter(real_place));
            }
        }
    }
    Ok(None)
}

/// "+DD.D…+DDD.D…" followed by an altitude or the closing slash.
fn iso6709(text: &[u8]) -> Option<(f64, f64)> {
    fn degrees(text: &[u8], whole: usize) -> Option<(f64, &[u8])> {
        let shaped = matches!(text.first()?, b'+' | b'-') && text.get(1..=whole)?.iter().all(u8::is_ascii_digit) && text.get(whole + 1) == Some(&b'.');
        let fraction = text.get(whole + 2..)?.iter().take_while(|b| b.is_ascii_digit()).count();
        let (number, rest) = text.split_at(whole + 2 + fraction);
        (shaped && fraction > 0).then_some((std::str::from_utf8(number).ok()?.parse().ok()?, rest))
    }
    let (lat, rest) = degrees(text, 2)?;
    let (lon, rest) = degrees(rest, 3)?;
    matches!(rest.first(), Some(b'+' | b'-' | b'/')).then_some((lat, lon))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn file(bytes: &[u8]) -> File {
        let mut file = tempfile::tempfile().unwrap();
        file.write_all(bytes).unwrap();
        file
    }
    fn original(bytes: &[u8], name: &str) -> Original {
        Original { file: file(bytes), name: name.into(), mime: mime_of(name).unwrap(), time: 1_714_557_600_000, width: 0, height: 0, duration: None, _temp: None }
    }
    fn jpeg(width: u32, height: u32) -> Vec<u8> {
        encode(&DynamicImage::ImageRgb8(image::RgbImage::from_pixel(width, height, image::Rgb([200, 30, 30]))), None, 90).unwrap()
    }
    /// Puts an EXIF block with these fields into a JPEG.
    fn with_exif(jpeg: &[u8], fields: &[(Tag, Value)]) -> Vec<u8> {
        let fields: Vec<exif::Field> =
            fields.iter().map(|(tag, value)| exif::Field { tag: *tag, ifd_num: In::PRIMARY, value: value.clone() }).collect();
        let mut writer = exif::experimental::Writer::new();
        fields.iter().for_each(|field| writer.push_field(field));
        let mut tiff = Cursor::new(Vec::new());
        writer.write(&mut tiff, false).unwrap();
        let block = [b"Exif\0\0".as_slice(), tiff.get_ref()].concat();
        let length = (block.len() as u16 + 2).to_be_bytes();
        [&jpeg[..2], &[0xff, 0xe1], &length, &block, &jpeg[2..]].concat()
    }
    fn ascii(text: &str) -> Value {
        Value::Ascii(vec![text.as_bytes().to_vec()])
    }
    fn rational(parts: &[(u32, u32)]) -> Value {
        Value::Rational(parts.iter().map(|&(num, denom)| exif::Rational { num, denom }).collect())
    }

    #[test]
    fn hashes_the_whole_file() {
        assert_eq!(
            hash(&mut file(b"abc")).unwrap(),
            ("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".into(), 3)
        );
    }

    #[test]
    fn makes_both_previews_and_never_enlarges() {
        let big = prepare(&mut original(&jpeg(3000, 1500), "big.jpg"), || None).unwrap();
        let size = |bytes: &[u8]| image::load_from_memory(bytes).map(|i| (i.width(), i.height())).unwrap();
        assert_eq!((size(&big.preview), size(&big.thumb)), ((2560, 1280), (640, 320)));
        assert_eq!((&big.meta["width"], &big.meta["height"]), (&json!(3000), &json!(1500)));
        let little = prepare(&mut original(&jpeg(40, 30), "little.jpg"), || None).unwrap();
        assert_eq!(little.meta["dateKnown"], false);
        assert_eq!((size(&little.preview), size(&little.thumb)), ((40, 30), (40, 30)));
    }

    #[test]
    fn reads_what_the_camera_recorded_and_turns_the_picture_upright() {
        let bytes = with_exif(&jpeg(80, 40), &[
            (Tag::Make, ascii("Canon")),
            (Tag::Model, ascii("EOS R6")),
            (Tag::Orientation, Value::Short(vec![6])),
            (Tag::DateTimeOriginal, ascii("2023:07:04 18:30:05")),
            (Tag::ExposureTime, rational(&[(1, 250)])),
            (Tag::FNumber, rational(&[(28, 10)])),
            (Tag::PhotographicSensitivity, Value::Short(vec![400])),
            (Tag::GPSLatitudeRef, ascii("S")),
            (Tag::GPSLatitude, rational(&[(33, 1), (51, 1), (30, 1)])),
            (Tag::GPSLongitudeRef, ascii("E")),
            (Tag::GPSLongitude, rational(&[(151, 1), (12, 1), (0, 1)])),
        ]);
        let meta = prepare(&mut original(&bytes, "a.jpg"), || None).unwrap().meta;
        assert_eq!(meta["camera"], "Canon EOS R6");
        assert_eq!(meta["takenAt"], "2023-07-04T18:30:05");
        assert_eq!(meta["exposure"], "1/250 s · f/2.8 · ISO 400");
        assert_eq!((&meta["width"], &meta["height"]), (&json!(40), &json!(80)));
        assert_eq!(meta["dateKnown"], true);
        assert!((meta["lat"].as_f64().unwrap() + 33.858333).abs() < 1e-4);
        assert!((meta["lon"].as_f64().unwrap() - 151.2).abs() < 1e-4);
    }

    #[test]
    fn falls_back_to_the_file_time_for_blank_dates() {
        assert_eq!(exif_time("0000:00:00 00:00:00"), None);
        assert_eq!(exif_time("2024:02:30 10:00:00"), None);
        assert_eq!(exif_time("2024:02:29 10:00:00").as_deref(), Some("2024-02-29T10:00:00"));
        assert_eq!(exif_time("    :  :     :  :  "), None);
    }

    #[test]
    fn keeps_videos_it_cannot_decode_but_refuses_broken_images() {
        let mut video = b"\0\0\0\x20ftypisom\0\0\0\x6cmvhd\0\0\0\0".to_vec();
        video.extend((1_700_000_000u32 + 2_082_844_800).to_be_bytes());
        video.extend([0; 64]);
        let ready = prepare(&mut original(&video, "clip.mp4"), || None).unwrap();
        assert_eq!(ready.meta["takenAt"], local_time(1_700_000_000_000));
        assert_eq!(ready.meta["dateKnown"], true);
        assert!(!ready.thumb.is_empty());
        assert!(prepare(&mut original(b"not an image", "x.jpg"), || None).is_err());
        assert!(prepare(&mut original(b"heic bytes", "x.heic"), || None).is_err());
        assert!(prepare(&mut original(b"", "x.jpg"), || None).is_err());
    }

    #[test]
    fn reads_where_a_video_was_recorded() {
        let place = |bytes: &[u8]| mp4_place(&mut file(bytes)).unwrap();
        assert_eq!(place(b"\0\0\0\x1e\xa9xyz\0\x12\x15\xc7+59.3293+018.0686/"), Some((59.3293, 18.0686)));
        assert_eq!(place(b"com.apple.quicktime.location.ISO6709\0ilst\0data-33.8568+151.2153+005.120/"), Some((-33.8568, 151.2153)));
        assert_eq!(place(b"\xa9xyz\0\0+00.0000+000.0000/"), None);
        assert_eq!(place(b"\xa9xyz nothing +59.3 +18"), None);
        assert_eq!(place(b"+59.3293+018.0686/ without a name"), None);
    }

    #[test]
    fn uses_the_platforms_size_the_right_way_round() {
        let mut photo = original(b"heic bytes", "x.heic");
        (photo.width, photo.height) = (4032, 3024);
        let meta = prepare(&mut photo, || Some(jpeg(1920, 2560))).unwrap().meta;
        assert_eq!((&meta["width"], &meta["height"]), (&json!(3024), &json!(4032)));
    }

    #[test]
    fn shows_transparent_pictures_on_white() {
        let mut png = Vec::new();
        DynamicImage::ImageRgba8(image::RgbaImage::new(8, 8)).write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
        let ready = prepare(&mut original(&png, "x.png"), || None).unwrap();
        assert!(image::load_from_memory(&ready.thumb).unwrap().to_rgb8().get_pixel(4, 4)[0] > 250);
    }
}
