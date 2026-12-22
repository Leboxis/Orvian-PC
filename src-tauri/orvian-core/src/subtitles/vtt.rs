use crate::error::AppError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cue {
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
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

fn parse_vtt_timestamp(raw: &str) -> Option<u64> {
    let mut parts = raw.trim().split(':');
    let hours = parts.next()?.parse::<u64>().ok()?;
    let minutes = parts.next()?.parse::<u64>().ok()?;
    let seconds_and_millis = parts.next()?;
    if parts.next().is_some() || minutes >= 60 {
        return None;
    }
    let (seconds, millis) = seconds_and_millis
        .split_once('.')
        .or_else(|| seconds_and_millis.split_once(','))?;
    let seconds = seconds.parse::<u64>().ok()?;
    if seconds >= 60 || millis.len() != 3 || !millis.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let millis = millis.parse::<u64>().ok()?;
    Some(((hours * 60 + minutes) * 60 + seconds) * 1000 + millis)
}

pub fn parse_crispasr_vtt(raw_vtt: &str) -> Result<Vec<Cue>, AppError> {
    if !raw_vtt.trim_start().starts_with("WEBVTT") {
        return Err(AppError::Io("Sortie VTT CrispASR invalide.".into()));
    }

    let lines: Vec<&str> = raw_vtt.lines().collect();
    let mut cues = Vec::new();
    let mut last_norm = String::new();
    let mut repeat_run = 0usize;
    let mut index = 0usize;

    while index < lines.len() {
        let Some((start, end)) = lines[index].trim().split_once(" --> ") else {
            index += 1;
            continue;
        };
        let start_ms = parse_vtt_timestamp(start).ok_or_else(|| {
            AppError::Io(format!("Horodatage CrispASR invalide : {}", start.trim()))
        })?;
        let end_ms = parse_vtt_timestamp(end).ok_or_else(|| {
            AppError::Io(format!("Horodatage CrispASR invalide : {}", end.trim()))
        })?;
        index += 1;

        let mut text_lines = Vec::new();
        while index < lines.len() && !lines[index].trim().is_empty() {
            text_lines.push(lines[index].trim());
            index += 1;
        }
        let text = normalize_cue_text(&text_lines.join(" "));
        if end_ms <= start_ms || is_non_speech_artifact(&text) {
            continue;
        }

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

    Ok(cues)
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
    let mut model_name = String::new();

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
    fn parses_crispasr_vtt_and_filters_artifacts() {
        let sample = "WEBVTT\n\n00:00:00.320 --> 00:00:09.620\nAnd so, my fellow Americans,\nask not what your country can do\n\n00:00:09.620 --> 00:00:10.480\nfor your country.\n\n00:00:10.480 --> 00:00:11.000\n[BLANK_AUDIO]\n\n00:00:11.000 --> 00:00:11.000\nZero length\n";
        let cues = parse_crispasr_vtt(sample).unwrap();
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].start_ms, 320);
        assert_eq!(cues[0].end_ms, 9620);
        assert_eq!(
            cues[0].text,
            "And so, my fellow Americans, ask not what your country can do"
        );
        assert_eq!(cues[1].text, "for your country.");
    }

    #[test]
    fn suppresses_repeated_crispasr_hallucinations() {
        let sample = "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nThank you.\n\n00:00:01.000 --> 00:00:02.000\nThank you.\n\n00:00:02.000 --> 00:00:03.000\nThank you.\n\n00:00:03.000 --> 00:00:04.000\nThank you.\n";
        let cues = parse_crispasr_vtt(sample).unwrap();
        assert_eq!(cues.len(), 2);
    }

    #[test]
    fn rejects_invalid_crispasr_output() {
        assert!(parse_crispasr_vtt("not webvtt").is_err());
        assert!(parse_crispasr_vtt("WEBVTT\n\n00:00:00.000 --> invalid\nText\n").is_err());
    }

    #[test]
    fn wraps_long_french_subtitle_into_two_balanced_lines() {
        let text =
            "Aujourd'hui nous allons tester notre nouveau générateur de sous-titres IA local.";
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
        let vtt = render_vtt(
            &cues,
            "en",
            true,
            "Cohere_Transcribe_2_Nano_Q8_+_Hy-MT3_1.8B_Q8",
        );
        assert!(vtt.starts_with("WEBVTT\n\n"));
        assert!(vtt.contains("00:00:01.200 --> 00:00:03.450"));
        assert!(vtt.contains("00:01:01.500 --> 01:01:01.005"));
        let meta = parse_vtt_metadata(&vtt);
        assert_eq!(meta.source_language.as_deref(), Some("en"));
        assert!(meta.translated);
        assert_eq!(meta.cue_count, 2);
        assert_eq!(
            meta.model_name,
            "Cohere Transcribe 2 Nano Q8 + Hy-MT3 1.8B Q8"
        );
    }

    #[test]
    fn legacy_metadata_has_no_current_model_name() {
        let meta = parse_vtt_metadata("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nBonjour\n");
        assert!(meta.model_name.is_empty());
    }
}
