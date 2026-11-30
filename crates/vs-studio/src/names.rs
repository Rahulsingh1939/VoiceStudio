//! Name helpers: voice slugs and file names that are safe to join onto a path.

/// `My Voice!` -> `my_voice`. Runs of characters outside `[a-z0-9_]` become a
/// single underscore, edges are trimmed and the result is at most 48 chars.
pub fn slugify(name: &str) -> String {
    let mut out = String::new();
    let mut after_invalid = false;
    for c in name.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' {
            out.push(c);
            after_invalid = false;
        } else if !after_invalid {
            out.push('_');
            after_invalid = true;
        }
    }
    let trimmed = out.trim_matches('_');
    let slug = if trimmed.is_empty() { "voice" } else { trimmed };
    slug.chars().take(48).collect()
}

/// The last path component with anything outside `[A-Za-z0-9._-]` replaced,
/// so a name coming from a remote VM or a dialog cannot escape its folder.
pub fn safe_filename(name: &str, fallback: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let mut out = String::new();
    let mut after_invalid = false;
    for c in base.chars() {
        if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
            out.push(c);
            after_invalid = false;
        } else if !after_invalid {
            out.push('_');
            after_invalid = true;
        }
    }
    let trimmed = out.trim_matches(|c: char| c == '.' || c == '_');
    let name = if trimmed.is_empty() { fallback } else { trimmed };
    name.chars().take(120).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs() {
        assert_eq!(slugify("Alex's Voice"), "alex_s_voice");
        assert_eq!(slugify("  --  "), "voice");
        assert_eq!(slugify("a _b"), "a__b");
        assert_eq!(slugify(&"x".repeat(100)).len(), 48);
        assert_eq!(slugify("Ünï"), "n");
    }

    #[test]
    fn filenames_cannot_escape() {
        assert_eq!(safe_filename("../../x y.wav", "file"), "x_y.wav");
        assert_eq!(safe_filename("C:\\Users\\me\\take 1.mp3", "file"), "take_1.mp3");
        assert_eq!(safe_filename("..", "file"), "file");
        assert_eq!(safe_filename("", "file"), "file");
        assert_eq!(safe_filename(&format!("{}.wav", "a".repeat(300)), "f").len(), 120);
    }
}
