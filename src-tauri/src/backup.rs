//! Reading and writing the export file of Settings → Export & import. What is in it is up
//! to the frontend (src/backup.ts); these commands only touch files made by this app.

use std::path::Path;

const MAX_BYTES: u64 = 20 * 1024 * 1024;

fn is_export(text: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(text)
        .is_ok_and(|v| v.get("app").and_then(|a| a.as_str()) == Some("git-ui"))
}

pub fn save(path: &str, contents: &str) -> Result<(), String> {
    if !is_export(contents) {
        return Err("This is not a Git UI export.".to_string());
    }
    std::fs::write(path, contents).map_err(|e| format!("Could not save the file: {e}"))
}

pub fn read(path: &str) -> Result<String, String> {
    let failed = |e: std::io::Error| format!("Could not read the file: {e}");
    if std::fs::metadata(Path::new(path)).map_err(failed)?.len() > MAX_BYTES {
        return Err("This file is too large to be a Git UI export.".to_string());
    }
    let bytes = std::fs::read(path).map_err(failed)?;
    String::from_utf8(bytes)
        .ok()
        .filter(|text| is_export(text))
        .ok_or_else(|| "This is not a Git UI export file.".to_string())
}
