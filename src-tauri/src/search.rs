//! Project-wide text search on ripgrep's own crates, so .gitignore is respected
//! and binary files are skipped the same way `rg` does.

use crate::files::is_noise;
use crate::tools::blocking;
use grep_matcher::Matcher;
use grep_regex::RegexMatcherBuilder;
use grep_searcher::{sinks::Lossy, BinaryDetection, SearcherBuilder};
use ignore::WalkBuilder;
use serde::Serialize;
use std::path::PathBuf;

const MAX_LINE: usize = 300;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    path: String,
    line: u64,
    text: String,
    /// UTF-16 offsets into `text`, ready for JS string slicing.
    start: usize,
    end: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    hits: Vec<Hit>,
    truncated: bool,
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

#[tauri::command]
pub async fn search_text(
    root: String,
    query: String,
    regex: bool,
    case_sensitive: bool,
    limit: usize,
) -> Result<SearchResult, String> {
    blocking(move || {
        if query.is_empty() {
            return Ok(SearchResult { hits: vec![], truncated: false });
        }
        let pattern = if regex { query.clone() } else { regex::escape(&query) };
        let matcher = RegexMatcherBuilder::new()
            .case_insensitive(!case_sensitive)
            .build(&pattern)
            .map_err(|e| e.to_string())?;
        let mut searcher = SearcherBuilder::new()
            .binary_detection(BinaryDetection::quit(b'\x00'))
            .line_number(true)
            .build();

        let base = PathBuf::from(&root);
        let mut hits = Vec::new();
        let mut truncated = false;
        let walker = WalkBuilder::new(&base)
            .hidden(false)
            .require_git(false)
            .filter_entry(|e| !is_noise(&e.file_name().to_string_lossy()))
            .sort_by_file_path(|a, b| a.cmp(b))
            .build();

        for entry in walker.flatten() {
            if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
                continue;
            }
            let rel = entry.path().strip_prefix(&base).unwrap_or(entry.path()).to_string_lossy().into_owned();
            let _ = searcher.search_path(
                &matcher,
                entry.path(),
                Lossy(|lnum, line| {
                    let line = line.trim_end_matches(['\n', '\r']);
                    let Ok(Some(m)) = matcher.find(line.as_bytes()) else { return Ok(true) };
                    let trimmed = line.trim_start();
                    let shift = line.len() - trimmed.len();
                    let (s, e) = (m.start().saturating_sub(shift), m.end().saturating_sub(shift));
                    // Keep long minified lines readable by starting near the match.
                    let from = if s > MAX_LINE / 2 { trimmed.floor_char_boundary(s - 40) } else { 0 };
                    let to = trimmed.floor_char_boundary((from + MAX_LINE).min(trimmed.len()));
                    let text = &trimmed[from..to];
                    let ms = s.clamp(from, to) - from;
                    let me = e.clamp(from, to) - from;
                    hits.push(Hit {
                        path: rel.clone(),
                        line: lnum,
                        start: utf16_len(&text[..text.floor_char_boundary(ms)]),
                        end: utf16_len(&text[..text.floor_char_boundary(me)]),
                        text: text.to_string(),
                    });
                    if hits.len() >= limit {
                        truncated = true;
                        return Ok(false);
                    }
                    Ok(true)
                }),
            );
            if truncated {
                break;
            }
        }
        Ok(SearchResult { hits, truncated })
    })
    .await
}
