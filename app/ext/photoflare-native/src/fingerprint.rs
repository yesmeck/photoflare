//! What a picture looks like, in 64 bits. The same calculation as `src/fingerprint.ts`, which explains it; the two share
//! a test vector.

use std::f64::consts::PI;

use image::RgbImage;

const GRID: usize = 32;
const LOW: usize = 8;
const FLAT: f64 = 2.0;

/// 16 hex digits, or `None` for a picture too plain to tell apart from others.
pub fn fingerprint(picture: &RgbImage) -> Option<String> {
    let grid = shrink(picture);
    let count = grid.len() as f64;
    let mean = grid.iter().sum::<f64>() / count;
    let spread = (grid.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / count).sqrt();
    if spread < FLAT {
        return None;
    }

    let wave = |at: usize, frequency: usize| (((at * 2 + 1) * frequency) as f64 * PI / (2 * GRID) as f64).cos();
    let waves: Vec<f64> = (0..LOW * LOW)
        .map(|i| {
            let (u, v) = (i % LOW, i / LOW);
            grid.iter().enumerate().map(|(at, light)| light * wave(at % GRID, u) * wave(at / GRID, v)).sum()
        })
        .collect();
    let mut sorted = waves[1..].to_vec();
    sorted.sort_by(f64::total_cmp);
    let median = sorted[sorted.len() / 2];
    let bits = waves.iter().fold(0u64, |bits, wave| bits << 1 | u64::from(*wave > median));
    Some(format!("{bits:016x}"))
}

/// Average brightness of each cell of a square grid laid over the picture.
fn shrink(picture: &RgbImage) -> Vec<f64> {
    let span = |cell: usize, size: u32| {
        let from = cell * size as usize / GRID;
        from as u32..((cell + 1) * size as usize / GRID).max(from + 1) as u32
    };
    let mut grid = Vec::with_capacity(GRID * GRID);
    for row in 0..GRID {
        for column in 0..GRID {
            let (rows, columns) = (span(row, picture.height()), span(column, picture.width()));
            let cells = (rows.len() * columns.len()) as f64;
            let mut sum = 0.0;
            for y in rows {
                for x in columns.clone() {
                    let [r, g, b] = picture.get_pixel(x, y).0.map(f64::from);
                    sum += r * 0.299 + g * 0.587 + b * 0.114;
                }
            }
            grid.push(sum / cells);
        }
    }
    grid
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;

    #[test]
    fn agrees_with_the_browser() {
        // The same picture and answer as in test/similar.test.ts.
        let picture = RgbImage::from_fn(97, 61, |x, y| {
            Rgb([((x * x + y * 3) % 256) as u8, ((x * 5 + y * y) % 256) as u8, ((x * y) % 256) as u8])
        });
        assert_eq!(fingerprint(&picture).as_deref(), Some("84042d2dae2d6f5f"));
    }

    #[test]
    fn has_nothing_to_say_about_blank_pictures() {
        assert_eq!(fingerprint(&RgbImage::from_pixel(64, 64, Rgb([128, 128, 128]))), None);
    }
}
