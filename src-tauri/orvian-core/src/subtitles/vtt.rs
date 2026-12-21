use crate::error::AppError;
use serde::Deserialize;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cue {
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
}

#[derive(Debug, Deserialize)]
struct WhisperJson {
    #[serde(default)]
    result: WhisperResultMeta,
    #[serde(default)]
    transcription: Vec<WhisperSegment>,
}

#[derive(Debug, Default, Deserialize)]
struct WhisperResultMeta {
    #[serde(default)]
    language: String,
}

#[derive(Debug, Deserialize)]
struct WhisperSegment {
    #[serde(default)]
    offsets: WhisperOffsets,
    #[serde(default)]
    text: String,
}

#[derive(Debug, Default, Deserialize)]
struct WhisperOffsets {
    #[serde(default)]
    from: i64,
    #[serde(default)]
    to: i64,
}

fn is_non_speech_artifact(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower == "[blank_audio]"
        || lower == "(blank_audio)"
        || lower == "[silence]"
        || lower == "(silence)"
        || lower == "[music]"
        || lower == "(music)"
        || lower == "[musique]"
        || lower == "(musique)"
        || lower == "[applause]"
        || lower == "(applause)"
        || lower == "[laughter]"
        || lower == "(laughter)"
    {
        return true;
    }
    trimmed.chars().all(|c| c == '♪' || c == '♫' || c.is_whitespace() || c == '-' || c == '…' || c == '.')
}

fn normalize_cue_text(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Parses `whisper-cli -oj` JSON into `(detected_language, cleaned_cues)`.
pub fn parse_whisper_json(raw_json: &str) -> Result<(String, Vec<Cue>), AppError> {
    let parsed: WhisperJson = serde_json::from_str(raw_json)
        .map_err(|e| AppError::Io(format!("Sortie Whisper JSON invalide : {e}")))?;
    let lang = parsed.result.language.trim().to_ascii_lowercase();
    let mut cues: Vec<Cue> = Vec::new();
    let mut last_norm = String::new();
    let mut repeat_run = 0usize;

    for seg in parsed.transcription {
        let start_ms = seg.offsets.from.max(0) as u64;
        let end_ms = seg.offsets.to.max(0) as u64;
        if end_ms <= start_ms {
            continue;
        }
        let text = normalize_cue_text(&seg.text);
        if is_non_speech_artifact(&text) {
            continue;
        }
        // Suppress common Whisper hallucination loops (identical cue repeated 3+ times).
        let key = text.to_lowercase();
        if key == last_norm {
            repeat_run += 1;
            if repeat_run >= 2 {
                continue;
            }
        } else {
            last_norm = key;
            repeat_run = 0;
        }
        cues.push(Cue {
            start_ms,
            end_ms,
            text,
        });
    }
    Ok((lang, cues))
}

/// Parses `whisper_print_progress_callback: progress =  42%` lines from stderr.
pub fn parse_whisper_progress(chunk: &str) -> Option<u8> {
    let mut latest = None;
    for part in chunk.split(['\r', '\n']) {
        if let Some(idx) = part.find("progress =") {
            let rest = part[idx + "progress =".len()..].trim();
            let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(pct) = digits.parse::<u8>() {
                latest = Some(pct.min(100));
            }
        }
    }
    latest
}

/// Soft-wraps subtitle text into at most two balanced lines for comfortable reading.
pub fn wrap_subtitle_line(text: &str, max_chars: usize) -> String {
    let clean = normalize_cue_text(text);
    let len = clean.chars().count();
    if len <= max_chars || len <= 12 {
        return clean;
    }
    let words: Vec<&str> = clean.split(' ').collect();
    if words.len() < 2 {
        return clean;
    }
    let target = len / 2;
    let mut best_split = 1usize;
    let mut best_diff = usize::MAX;
    let mut cur_len = 0usize;
    for (i, w) in words.iter().enumerate().take(words.len() - 1) {
        if i > 0 {
            cur_len += 1;
        }
        cur_len += w.chars().count();
        let diff = cur_len.abs_diff(target);
        if diff < best_diff {
            best_diff = diff;
            best_split = i + 1;
        }
    }
    format!(
        "{}\n{}",
        words[..best_split].join(" "),
        words[best_split..].join(" ")
    )
}

pub fn format_vtt_timestamp(ms: u64) -> String {
    let hours = ms / 3_600_000;
    let mins = (ms % 3_600_000) / 60_000;
    let secs = (ms % 60_000) / 1_000;
    let millis = ms % 1_000;
    format!("{hours:02}:{mins:02}:{secs:02}.{millis:03}")
}

/// Renders cues into a standard WebVTT document with an embedded Orvian metadata NOTE.
pub fn render_vtt(cues: &[Cue], source_language: &str, translated: bool, model_name: &str) -> String {
    let safe_lang: String = source_language
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let safe_model: String = model_name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(*c, '-' | '_' | '.' | '+'))
        .collect();
    let mut out = String::with_capacity(128 + cues.len() * 80);
    out.push_str("WEBVTT\n\n");
    out.push_str(&format!(
        "NOTE orvian-lang={} orvian-translated={} orvian-cues={} orvian-model={}\n\n",
        if safe_lang.is_empty() { "unknown" } else { safe_lang.as_str() },
        translated,
        cues.len(),
        if safe_model.is_empty() { "local" } else { safe_model.as_str() }
    ));
    for (idx, cue) in cues.iter().enumerate() {
        let text = cue.text.trim();
        if text.is_empty() {
            continue;
        }
        // Prevent accidental WebVTT blank-line cue termination.
        let safe_text = text.replace("\r\n", "\n").replace("\n\n", "\n");
        out.push_str(&format!(
            "{}\n{} --> {}\n{}\n\n",
            idx + 1,
            format_vtt_timestamp(cue.start_ms),
            format_vtt_timestamp(cue.end_ms),
            safe_text
        ));
    }
    out
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VttMetadata {
    pub source_language: Option<String>,
    pub translated: bool,
    pub cue_count: usize,
    pub model_name: String,
}

pub fn parse_vtt_metadata(vtt: &str) -> VttMetadata {
    let mut source_language = None;
    let mut translated = false;
    let mut cue_count = None;
    let mut model_name = String::from("Whisper Large-v3");

    for line in vtt.lines().take(12) {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("NOTE ") {
            for token in rest.split_whitespace() {
                if let Some(v) = token.strip_prefix("orvian-lang=") {
                    if !v.is_empty() && v != "unknown" {
                        source_language = Some(v.to_string());
                    }
                } else if let Some(v) = token.strip_prefix("orvian-translated=") {
                    translated = v == "true";
                } else if let Some(v) = token.strip_prefix("orvian-cues=") {
                    if let Ok(n) = v.parse::<usize>() {
                        cue_count = Some(n);
                    }
                } else if let Some(v) = token.strip_prefix("orvian-model=") {
                    if !v.is_empty() {
                        model_name = v.replace('_', " ");
                    }
                }
            }
            break;
        }
    }

    let counted = cue_count.unwrap_or_else(|| vtt.lines().filter(|l| l.contains(" --> ")).count());
    VttMetadata {
        source_language,
        translated,
        cue_count: counted,
        model_name,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_whisper_json_filters_artifacts_and_hallucinations() {
        let sample = r#"{
            "result": { "language": "EN" },
            "transcription": [
                { "offsets": { "from": 0, "to": 1200 }, "text": "  [BLANK_AUDIO] " },
                { "offsets": { "from": 1200, "to": 3500 }, "text": " Hello   world. " },
                { "offsets": { "from": 3500, "to": 5000 }, "text": "♪ ♪" },
                { "offsets": { "from": 5000, "to": 6000 }, "text": "Thank you." },
                { "offsets": { "from": 6000, "to": 7000 }, "text": "Thank you." },
                { "offsets": { "from": 7000, "to": 8000 }, "text": "Thank you." },
                { "offsets": { "from": 9000, "to": 9000 }, "text": "Zero length" }
            ]
        }"#;
        let (lang, cues) = parse_whisper_json(sample).unwrap();
        assert_eq!(lang, "en");
        assert_eq!(cues.len(), 3);
        assert_eq!(cues[0].text, "Hello world.");
        assert_eq!(cues[1].text, "Thank you.");
        assert_eq!(cues[2].text, "Thank you.");
    }

    #[test]
    fn wraps_long_french_subtitle_into_two_balanced_lines() {
        let text = "Aujourd'hui nous allons tester notre nouveau générateur de sous-titres IA local.";
        let wrapped = wrap_subtitle_line(text, 44);
        let lines: Vec<&str> = wrapped.lines().collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[0].chars().count() < 55);
        assert!(lines[1].chars().count() < 55);
    }

    #[test]
    fn renders_and_parses_vtt_metadata_roundtrip() {
        let cues = vec![
            Cue {
                start_ms: 1200,
                end_ms: 3450,
                text: "Bonjour tout le monde.\nBienvenue !".into(),
            },
            Cue {
                start_ms: 61_500,
                end_ms: 3_661_005,
                text: "Ceci est rapide et précis.".into(),
            },
        ];
        let vtt = render_vtt(&cues, "en", true, "Whisper_Large-v3+Hy-MT3-7B");
        assert!(vtt.starts_with("WEBVTT\n\n"));
        assert!(vtt.contains("00:00:01.200 --> 00:00:03.450"));
        assert!(vtt.contains("00:01:01.500 --> 01:01:01.005"));
        let meta = parse_vtt_metadata(&vtt);
        assert_eq!(meta.source_language.as_deref(), Some("en"));
        assert!(meta.translated);
        assert_eq!(meta.cue_count, 2);
        assert_eq!(meta.model_name, "Whisper Large-v3+Hy-MT3-7B");
    }

    #[test]
    fn parses_whisper_progress_lines() {
        assert_eq!(
            parse_whisper_progress("whisper_print_progress_callback: progress =  5%"),
            Some(5)
        );
        assert_eq!(
            parse_whisper_progress("foo\rwhisper_print_progress_callback: progress = 100%"),
            Some(100)
        );
        assert_eq!(parse_whisper_progress("unrelated log"), None);
    }
}
