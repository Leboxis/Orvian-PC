use crate::api::models::{CleanupFileItem, DuplicateGroup};
use image::imageops::FilterType;
use std::collections::{HashMap, HashSet};

/// Computes a 64-bit horizontal difference hash (dHash) from encoded image bytes.
pub fn compute_dhash_64(bytes: &[u8]) -> Option<u64> {
    let img = image::load_from_memory(bytes).ok()?;
    let gray = img.resize_exact(9, 8, FilterType::Triangle).into_luma8();
    let mut hash = 0u64;
    let mut bit = 0u32;
    for y in 0..8 {
        for x in 0..8 {
            let left = gray.get_pixel(x, y)[0];
            let right = gray.get_pixel(x + 1, y)[0];
            if left > right {
                hash |= 1u64 << bit;
            }
            bit += 1;
        }
    }
    Some(hash)
}

/// Returns integer perceptual similarity percentage in `[0, 100]` between two 64-bit dHashes.
pub fn dhash_similarity_pct(a: u64, b: u64) -> u8 {
    let dist = (a ^ b).count_ones();
    (((64 - dist) * 100) / 64) as u8
}

pub fn is_image_item(item: &CleanupFileItem) -> bool {
    if let Some(ext_type) = item.extension_type.as_deref() {
        if ext_type == "image" {
            return true;
        }
    }
    if let Some(mime) = item.mime_type.as_deref() {
        if mime.starts_with("image/") {
            return true;
        }
    }
    let ext = item
        .name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "jpg" | "jpeg" | "png" | "gif" | "webp" | "avif" | "bmp" | "heic" | "tiff" | "tif"
    )
}

pub fn is_visual_candidate(item: &CleanupFileItem) -> bool {
    if item.has_thumbnail || is_image_item(item) {
        return true;
    }
    if let Some(ext_type) = item.extension_type.as_deref() {
        if ext_type == "video" {
            return true;
        }
    }
    if let Some(mime) = item.mime_type.as_deref() {
        if mime.starts_with("video/") {
            return true;
        }
    }
    let ext = item
        .name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "mp4" | "mov" | "mkv" | "webm" | "avi" | "m4v" | "wmv" | "flv" | "mpeg" | "mpg"
    )
}

/// Returns only IDs backed by an identical content hash.
/// A matching name and size is not proof that two files have the same content.
pub fn exact_duplicate_ids(files: &[CleanupFileItem]) -> HashSet<u64> {
    let mut by_hash: HashMap<String, Vec<u64>> = HashMap::new();
    let mut grouped = HashSet::new();

    for item in files {
        if item.size == 0 {
            continue;
        }
        if let Some(h) = item.hash.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            by_hash.entry(h.to_string()).or_default().push(item.id);
        }
    }
    for ids in by_hash.values() {
        if ids.len() >= 2 {
            grouped.extend(ids.iter().copied());
        }
    }

    grouped
}

fn average_similarity_pct(anchor_hash: u64, member_hashes: &[u64]) -> u8 {
    if member_hashes.is_empty() {
        return 0;
    }
    let sum: u64 = member_hashes
        .iter()
        .map(|&h| dhash_similarity_pct(anchor_hash, h) as u64)
        .sum();
    (sum / member_hashes.len() as u64).min(100) as u8
}

fn sort_group_items(items: &mut [CleanupFileItem]) {
    items.sort_by(|a, b| {
        b.last_modified_at
            .unwrap_or(0)
            .cmp(&a.last_modified_at.unwrap_or(0))
            .then_with(|| b.id.cmp(&a.id))
    });
}

fn match_kind_priority(kind: &str) -> u8 {
    match kind {
        "hash" => 0,
        "name_size" => 1,
        "visual" => 2,
        _ => 3,
    }
}

const STOPWORDS: &[&str] = &[
    // French determiners, articles, prepositions, conjunctions, pronouns
    "le", "la", "les", "un", "une", "des", "du", "de", "au", "aux", "et", "ou", "en", "dans",
    "sur", "sous", "par", "pour", "avec", "sans", "ce", "cet", "cette", "ces", "mon", "ma", "mes",
    "ton", "ta", "tes", "son", "sa", "ses", "nos", "vos", "leur", "leurs", "qui", "que", "quoi",
    "dont", "ne", "pas", "plus", "se", "si", "je", "tu", "il", "elle", "on", "nous", "vous",
    "ils", "elles", "est", "sont", "comme", "mais", "car", "donc", "ni", "vers", "chez", "entre",
    "tout", "tous", "toute", "toutes",
    // English determiners, articles, prepositions, conjunctions, pronouns
    "the", "an", "of", "to", "in", "at", "by", "for", "with", "from", "and", "or", "but", "nor",
    "not", "is", "are", "was", "were", "be", "been", "as", "it", "its", "this", "that", "these",
    "those", "my", "your", "his", "her", "our", "their", "he", "she", "we", "they", "into", "onto",
    "over", "under", "out", "off", "up", "down", "about", "after", "before", "all", "any", "some",
    "no", "so", "if", "than", "then", "just", "very", "too",
];

fn fold_diacritics_keep_case(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            'é' | 'è' | 'ê' | 'ë' => out.push('e'),
            'É' | 'È' | 'Ê' | 'Ë' => out.push('E'),
            'à' | 'â' | 'ä' => out.push('a'),
            'À' | 'Â' | 'Ä' => out.push('A'),
            'î' | 'ï' => out.push('i'),
            'Î' | 'Ï' => out.push('I'),
            'ô' | 'ö' => out.push('o'),
            'Ô' | 'Ö' => out.push('O'),
            'ù' | 'û' | 'ü' => out.push('u'),
            'Ù' | 'Û' | 'Ü' => out.push('U'),
            'ç' => out.push('c'),
            'Ç' => out.push('C'),
            'œ' => out.push_str("oe"),
            'Œ' => out.push_str("OE"),
            'æ' => out.push_str("ae"),
            'Æ' => out.push_str("AE"),
            other => out.push(other),
        }
    }
    out
}

/// Extracts meaningful lowercase tokens (len >= 2, stopwords removed) from a filename stem.
pub fn meaningful_name_words(name: &str) -> HashSet<String> {
    let stem = match name.rsplit_once('.') {
        Some((s, _)) if !s.is_empty() => s,
        _ => name,
    };
    let folded = fold_diacritics_keep_case(stem);
    let mut words = HashSet::new();
    let mut current = String::new();
    let mut prev_is_lower_or_digit = false;

    let flush = |buf: &mut String, out: &mut HashSet<String>| {
        if buf.is_empty() {
            return;
        }
        let token = buf.to_lowercase();
        buf.clear();
        if token.chars().count() >= 2 && !STOPWORDS.contains(&token.as_str()) {
            out.insert(token);
        }
    };

    for ch in folded.chars() {
        if ch.is_alphanumeric() {
            if ch.is_uppercase() && prev_is_lower_or_digit {
                flush(&mut current, &mut words);
            }
            prev_is_lower_or_digit = ch.is_lowercase() || ch.is_ascii_digit();
            current.push(ch);
        } else {
            flush(&mut current, &mut words);
            prev_is_lower_or_digit = false;
        }
    }
    flush(&mut current, &mut words);
    words
}

/// Returns true if two word sets share at least `min_words` common tokens.
pub fn has_min_common_words(a: &HashSet<String>, b: &HashSet<String>, min_words: usize) -> bool {
    a.intersection(b).count() >= min_words
}

/// Groups duplicate files across 3 tiers without duplicating any file across groups:
/// 1. Exact content `hash` (`size > 0`)
/// 2. Unverified case-insensitive `name + size` candidates (`size > 0`)
/// 3. Visual thumbnail dHash similarity `>= min_similarity_pct` AND >= 2 meaningful common words
/// Name/size candidates are display-only: their content has not been compared.
pub fn build_duplicate_groups(
    files: Vec<CleanupFileItem>,
    visual_hashes: &HashMap<u64, u64>,
    min_similarity_pct: u8,
) -> Vec<DuplicateGroup> {
    let min_sim = min_similarity_pct.clamp(50, 100);
    let mut by_id: HashMap<u64, CleanupFileItem> = files.into_iter().map(|f| (f.id, f)).collect();
    let mut used_ids: HashSet<u64> = HashSet::new();
    let mut groups: Vec<DuplicateGroup> = Vec::new();
    let mut seq: usize = 0;

    // Phase 1: Exact content hash
    let mut by_hash: HashMap<String, Vec<u64>> = HashMap::new();
    for item in by_id.values() {
        if item.size == 0 {
            continue;
        }
        if let Some(h) = item.hash.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            by_hash.entry(h.to_string()).or_default().push(item.id);
        }
    }
    let mut hash_entries: Vec<(String, Vec<u64>)> = by_hash
        .into_iter()
        .filter(|(_, ids)| ids.len() >= 2)
        .collect();
    hash_entries.sort_by(|a, b| a.0.cmp(&b.0));

    for (_, ids) in hash_entries {
        let mut items = Vec::with_capacity(ids.len());
        for id in ids {
            if used_ids.insert(id) {
                if let Some(it) = by_id.remove(&id) {
                    items.push(it);
                }
            }
        }
        if items.len() < 2 {
            continue;
        }
        sort_group_items(&mut items);
        let reclaimable_bytes = items.iter().skip(1).map(|i| i.size).fold(0u64, u64::saturating_add);
        seq += 1;
        groups.push(DuplicateGroup {
            id: format!("hash-{seq}"),
            match_kind: "hash".into(),
            similarity_pct: 100,
            reclaimable_bytes,
            items,
        });
    }

    // Phase 2: Name (case-insensitive) + exact size. These are candidates,
    // not verified duplicates; do not claim 100% similarity or reclaimable space.
    let mut by_name_size: HashMap<(String, u64), Vec<u64>> = HashMap::new();
    for item in by_id.values() {
        if item.size == 0
            || item
                .hash
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .is_some()
        {
            // Hash matches were handled in phase 1. A known but unmatched hash
            // must not be paired again using only its name and size.
            continue;
        }
        let key = (item.name.trim().to_lowercase(), item.size);
        by_name_size.entry(key).or_default().push(item.id);
    }
    let mut ns_entries: Vec<((String, u64), Vec<u64>)> = by_name_size
        .into_iter()
        .filter(|(_, ids)| ids.len() >= 2)
        .collect();
    ns_entries.sort_by(|a, b| b.0 .1.cmp(&a.0 .1).then_with(|| a.0 .0.cmp(&b.0 .0)));

    for (_, ids) in ns_entries {
        let mut items = Vec::with_capacity(ids.len());
        for id in ids {
            if used_ids.insert(id) {
                if let Some(it) = by_id.remove(&id) {
                    items.push(it);
                }
            }
        }
        if items.len() < 2 {
            continue;
        }
        sort_group_items(&mut items);
        seq += 1;
        groups.push(DuplicateGroup {
            id: format!("name-{seq}"),
            match_kind: "name_size".into(),
            similarity_pct: 0,
            reclaimable_bytes: 0,
            items,
        });
    }

    // Phase 3: Visual dHash similarity + at least 2 meaningful common filename words.
    // Match directly against each group's anchor (newest, then highest id) to prevent
    // transitive Union-Find chaining of unrelated files.
    let mut candidates: Vec<(u64, u64, i64)> = by_id
        .iter()
        .filter_map(|(id, it)| {
            visual_hashes
                .get(id)
                .copied()
                .map(|h| (*id, h, it.last_modified_at.unwrap_or(0)))
        })
        .collect();
    candidates.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| b.0.cmp(&a.0)));

    if candidates.len() >= 2 {
        let words_by_id: HashMap<u64, HashSet<String>> = candidates
            .iter()
            .filter_map(|(id, _, _)| {
                by_id
                    .get(id)
                    .map(|it| (*id, meaningful_name_words(&it.name)))
            })
            .collect();
        let mut grouped_visual: HashSet<u64> = HashSet::new();
        for i in 0..candidates.len() {
            let (id_i, hi, _) = candidates[i];
            if grouped_visual.contains(&id_i) {
                continue;
            }
            let Some(words_i) = words_by_id.get(&id_i) else {
                continue;
            };
            if words_i.len() < 2 {
                continue;
            }
            let mut matched: Vec<(u64, u64)> = Vec::new();
            for &(id_j, hj, _) in &candidates[(i + 1)..] {
                if grouped_visual.contains(&id_j) {
                    continue;
                }
                if dhash_similarity_pct(hi, hj) < min_sim {
                    continue;
                }
                if let Some(words_j) = words_by_id.get(&id_j) {
                    if has_min_common_words(words_i, words_j, 2) {
                        matched.push((id_j, hj));
                    }
                }
            }
            if matched.is_empty() {
                continue;
            }
            let mut items = Vec::with_capacity(matched.len() + 1);
            let mut member_hashes = Vec::with_capacity(matched.len());
            grouped_visual.insert(id_i);
            if used_ids.insert(id_i) {
                if let Some(it) = by_id.remove(&id_i) {
                    items.push(it);
                }
            }
            for (id_j, hj) in matched {
                grouped_visual.insert(id_j);
                if used_ids.insert(id_j) {
                    if let Some(it) = by_id.remove(&id_j) {
                        items.push(it);
                        member_hashes.push(hj);
                    }
                }
            }
            if items.len() < 2 {
                continue;
            }
            sort_group_items(&mut items);
            let similarity_pct = average_similarity_pct(hi, &member_hashes);
            let reclaimable_bytes = items.iter().skip(1).map(|i| i.size).fold(0u64, u64::saturating_add);
            seq += 1;
            groups.push(DuplicateGroup {
                id: format!("visual-{seq}"),
                match_kind: "visual".into(),
                similarity_pct,
                reclaimable_bytes,
                items,
            });
        }
    }

    groups.sort_by(|a, b| {
        b.reclaimable_bytes
            .cmp(&a.reclaimable_bytes)
            .then_with(|| match_kind_priority(&a.match_kind).cmp(&match_kind_priority(&b.match_kind)))
            .then_with(|| a.id.cmp(&b.id))
    });

    groups
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{DynamicImage, GrayImage, ImageFormat, Luma};
    use std::io::Cursor;

    fn encode_gradient_png(invert: bool, tweak_pixel: Option<(u32, u32, u8)>) -> Vec<u8> {
        let mut img = GrayImage::new(18, 16);
        for y in 0..16 {
            for x in 0..18 {
                let mut val = ((x * 14 + y * 2) % 255) as u8;
                if invert {
                    val = 255 - val;
                }
                if let Some((tx, ty, tv)) = tweak_pixel {
                    if x == tx && y == ty {
                        val = tv;
                    }
                }
                img.put_pixel(x, y, Luma([val]));
            }
        }
        let mut buf = Cursor::new(Vec::new());
        DynamicImage::ImageLuma8(img)
            .write_to(&mut buf, ImageFormat::Png)
            .expect("encode png");
        buf.into_inner()
    }

    fn make_item(
        id: u64,
        name: &str,
        size: u64,
        modified: i64,
        hash: Option<&str>,
    ) -> CleanupFileItem {
        CleanupFileItem {
            id,
            name: name.to_string(),
            parent_id: Some(1),
            parent_path: "Mon Drive / Tests".to_string(),
            size,
            last_modified_at: Some(modified),
            has_thumbnail: true,
            mime_type: Some("image/png".to_string()),
            extension_type: Some("image".to_string()),
            is_favorite: false,
            hash: hash.map(|s| s.to_string()),
        }
    }

    #[test]
    fn dhash_similarity_matches_expected_ranges() {
        let base = encode_gradient_png(false, None);
        let same = encode_gradient_png(false, None);
        let tweaked = encode_gradient_png(false, Some((4, 3, 0)));
        let inverted = encode_gradient_png(true, None);

        let h_base = compute_dhash_64(&base).expect("base hash");
        let h_same = compute_dhash_64(&same).expect("same hash");
        let h_tweaked = compute_dhash_64(&tweaked).expect("tweaked hash");
        let h_inverted = compute_dhash_64(&inverted).expect("inverted hash");

        assert_eq!(dhash_similarity_pct(h_base, h_same), 100);
        assert!(dhash_similarity_pct(h_base, h_tweaked) >= 80);
        assert!(dhash_similarity_pct(h_base, h_inverted) < 50);
    }

    #[test]
    fn meaningful_name_words_filters_determiners_and_splits_camelcase() {
        let words = meaningful_name_words("Le_Grand_ÉtéDeLaPlage_2025.jpg");
        assert!(words.contains("grand"));
        assert!(words.contains("ete"));
        assert!(words.contains("plage"));
        assert!(words.contains("2025"));
        assert!(!words.contains("le"));
        assert!(!words.contains("de"));
        assert!(!words.contains("la"));

        let en = meaningful_name_words("The_Sunset_of_the_Beach.png");
        assert!(en.contains("sunset"));
        assert!(en.contains("beach"));
        assert!(!en.contains("the"));
        assert!(!en.contains("of"));
    }

    #[test]
    fn build_duplicate_groups_tiers_no_overlap_and_sorting() {
        let files = vec![
            // Hash duplicate (different names, same hash)
            make_item(1, "photo_orig.png", 1000, 100, Some("xxh3:aaa")),
            make_item(2, "photo_renamed.png", 1000, 300, Some("xxh3:aaa")),
            // Name + size candidate only (no content hash)
            make_item(3, "Report.PDF", 500, 200, None),
            make_item(4, "report.pdf", 500, 400, None),
            // Visual duplicate (>= 90% AND >= 2 meaningful common words: vacances, plage)
            make_item(5, "vacances_plage_ete.jpg", 2000, 150, None),
            make_item(6, "vacances_plage_copie.jpg", 1800, 250, None),
            // Visually identical but only determiners in common -> must NOT group
            make_item(10, "le_de_la_chat.jpg", 1500, 120, None),
            make_item(11, "le_de_la_chien.jpg", 1500, 130, None),
            // Visually identical but only 1 meaningful word in common -> must NOT group
            make_item(12, "soleil_matin.jpg", 1500, 120, None),
            make_item(13, "soleil_soir.jpg", 1500, 130, None),
            // Zero-byte files should be ignored
            make_item(7, "empty.txt", 0, 100, Some("xxh3:empty")),
            make_item(8, "empty.txt", 0, 101, Some("xxh3:empty")),
            // Unique file
            make_item(9, "unique.jpg", 3000, 500, Some("xxh3:zzz")),
        ];

        let mut visual_hashes = HashMap::new();
        visual_hashes.insert(1, 0u64);
        visual_hashes.insert(2, 0u64);
        visual_hashes.insert(5, 0b1111_1111_0000_0000u64);
        visual_hashes.insert(6, 0b1111_1111_0000_1111u64); // 4 bits diff -> 93%
        visual_hashes.insert(10, 0xAAAA_AAAA_AAAA_AAAAu64);
        visual_hashes.insert(11, 0xAAAA_AAAA_AAAA_AAAAu64);
        visual_hashes.insert(12, 0x5555_5555_5555_5555u64);
        visual_hashes.insert(13, 0x5555_5555_5555_5555u64);
        visual_hashes.insert(9, u64::MAX);

        let groups = build_duplicate_groups(files, &visual_hashes, 90);
        assert_eq!(groups.len(), 3);

        // No file appears in more than one group
        let mut seen = HashSet::new();
        for g in &groups {
            for item in &g.items {
                assert!(seen.insert(item.id), "duplicate file id {}", item.id);
            }
        }

        // Sorted by reclaimable_bytes DESC: visual (2000) > hash (1000) > unverified candidate (0)
        assert_eq!(groups[0].match_kind, "visual");
        assert_eq!(groups[0].items[0].id, 6); // newest kept at index 0
        assert_eq!(groups[0].reclaimable_bytes, 2000);
        assert!(groups[0].similarity_pct >= 90);

        assert_eq!(groups[1].match_kind, "hash");
        assert_eq!(groups[1].items[0].id, 2);
        assert_eq!(groups[1].reclaimable_bytes, 1000);
        assert_eq!(groups[1].similarity_pct, 100);

        assert_eq!(groups[2].match_kind, "name_size");
        assert_eq!(groups[2].items[0].id, 4);
        assert_eq!(groups[2].reclaimable_bytes, 0);
        assert_eq!(groups[2].similarity_pct, 0);
    }

    #[test]
    fn name_size_without_hash_is_not_an_exact_duplicate() {
        let files = vec![
            make_item(1, "same.txt", 42, 100, None),
            make_item(2, "SAME.txt", 42, 200, None),
        ];

        assert!(exact_duplicate_ids(&files).is_empty());
        let groups = build_duplicate_groups(files, &HashMap::new(), 90);
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].match_kind, "name_size");
        assert_eq!(groups[0].similarity_pct, 0);
        assert_eq!(groups[0].reclaimable_bytes, 0);

        let different_content = vec![
            make_item(3, "same.txt", 42, 100, Some("xxh3:a")),
            make_item(4, "SAME.txt", 42, 200, Some("xxh3:b")),
        ];
        assert!(
            build_duplicate_groups(different_content, &HashMap::new(), 90).is_empty(),
            "different known content hashes must not become name/size candidates"
        );
    }

    #[test]
    fn is_image_and_visual_ignore_extensionless_media_names() {
        for name in ["png", "jpg", "jpeg", "mp4", "MP4", "mkv"] {
            let item = CleanupFileItem {
                id: 1,
                name: name.to_string(),
                parent_id: Some(1),
                parent_path: "Mon Drive".to_string(),
                size: 100,
                last_modified_at: Some(1),
                has_thumbnail: false,
                mime_type: None,
                extension_type: None,
                is_favorite: false,
                hash: None,
            };
            assert!(
                !is_image_item(&item),
                "extensionless file {name:?} must not be classified as image"
            );
            assert!(
                !is_visual_candidate(&item),
                "extensionless file {name:?} must not be classified as visual candidate"
            );
        }

        let real_img = CleanupFileItem {
            id: 2,
            name: "photo.PNG".to_string(),
            parent_id: Some(1),
            parent_path: "Mon Drive".to_string(),
            size: 100,
            last_modified_at: Some(1),
            has_thumbnail: false,
            mime_type: None,
            extension_type: None,
            is_favorite: false,
            hash: None,
        };
        assert!(is_image_item(&real_img));
        assert!(is_visual_candidate(&real_img));

        let real_vid = CleanupFileItem {
            id: 3,
            name: "clip.mp4".to_string(),
            ..real_img.clone()
        };
        assert!(!is_image_item(&real_vid));
        assert!(is_visual_candidate(&real_vid));
    }

    #[test]
    fn build_duplicate_groups_does_not_chain_transitively_or_clamp_up() {
        // Adjacent pairs share >= 2 meaningful words and 6 bits diff (90% similarity),
        // while A and D share 0 words and 18 bits diff (71% similarity).
        let files = vec![
            make_item(4, "alpha_beta_one.jpg", 1000, 400, None),
            make_item(3, "alpha_beta_gamma_delta.jpg", 1000, 300, None),
            make_item(2, "gamma_delta_epsilon_zeta.jpg", 1000, 200, None),
            make_item(1, "epsilon_zeta_two.jpg", 1000, 100, None),
        ];

        let mut visual_hashes = HashMap::new();
        visual_hashes.insert(4, 0u64);
        visual_hashes.insert(3, 0b11_1111u64); // 6 bits diff from A -> 90%
        visual_hashes.insert(2, 0b1111_1111_1111u64); // 6 from B (90%), 12 from A (81%)
        visual_hashes.insert(1, 0b11_1111_1111_1111_1111u64); // 6 from C (90%), 18 from A (71%)

        let groups = build_duplicate_groups(files, &visual_hashes, 90);

        for g in &groups {
            let ids: HashSet<u64> = g.items.iter().map(|i| i.id).collect();
            assert!(
                !(ids.contains(&4) && ids.contains(&1)),
                "dissimilar files A (4) and D (1) must not be transitively chained into {:?}",
                ids
            );
            let anchor = &g.items[0];
            let anchor_hash = visual_hashes[&anchor.id];
            let anchor_words = meaningful_name_words(&anchor.name);
            let mut sim_sum = 0u64;
            for it in g.items.iter().skip(1) {
                let sim = dhash_similarity_pct(anchor_hash, visual_hashes[&it.id]);
                assert!(
                    sim >= 90,
                    "member {} has similarity {}% < 90% to anchor {}",
                    it.id,
                    sim,
                    anchor.id
                );
                let words = meaningful_name_words(&it.name);
                assert!(
                    has_min_common_words(&anchor_words, &words, 2),
                    "member {} shares < 2 meaningful words with anchor {}",
                    it.id,
                    anchor.id
                );
                sim_sum += sim as u64;
            }
            let expected_sim = (sim_sum / (g.items.len() - 1) as u64) as u8;
            assert_eq!(g.similarity_pct, expected_sim);
        }
    }

    #[test]
    fn average_similarity_pct_does_not_clamp_below_min_sim() {
        assert_eq!(average_similarity_pct(0, &[]), 0);
        // 18 bits diff -> 71% similarity, not clamped up to 90.
        assert_eq!(average_similarity_pct(0, &[0b11_1111_1111_1111_1111u64]), 71);
        // Average of 90%, 81%, 71% -> 80%, not clamped up to 90.
        assert_eq!(
            average_similarity_pct(
                0,
                &[
                    0b11_1111u64,
                    0b1111_1111_1111u64,
                    0b11_1111_1111_1111_1111u64,
                ]
            ),
            80
        );
    }
}
