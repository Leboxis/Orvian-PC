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
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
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
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "mp4" | "mov" | "mkv" | "webm" | "avi" | "m4v" | "wmv" | "flv" | "mpeg" | "mpg"
    )
}

/// Returns the IDs of files that already match an exact `hash` or `name + size` group.
pub fn exact_duplicate_ids(files: &[CleanupFileItem]) -> HashSet<u64> {
    let mut by_hash: HashMap<String, Vec<u64>> = HashMap::new();
    let mut by_name_size: HashMap<(String, u64), Vec<u64>> = HashMap::new();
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

    for item in files {
        if item.size == 0 || grouped.contains(&item.id) {
            continue;
        }
        let key = (item.name.trim().to_lowercase(), item.size);
        by_name_size.entry(key).or_default().push(item.id);
    }
    for ids in by_name_size.values() {
        if ids.len() >= 2 {
            grouped.extend(ids.iter().copied());
        }
    }

    grouped
}

struct UnionFind {
    parent: Vec<usize>,
    rank: Vec<u8>,
}

impl UnionFind {
    fn new(n: usize) -> Self {
        Self {
            parent: (0..n).collect(),
            rank: vec![0; n],
        }
    }

    fn find(&mut self, x: usize) -> usize {
        if self.parent[x] != x {
            self.parent[x] = self.find(self.parent[x]);
        }
        self.parent[x]
    }

    fn union(&mut self, a: usize, b: usize) {
        let ra = self.find(a);
        let rb = self.find(b);
        if ra == rb {
            return;
        }
        if self.rank[ra] < self.rank[rb] {
            self.parent[ra] = rb;
        } else if self.rank[ra] > self.rank[rb] {
            self.parent[rb] = ra;
        } else {
            self.parent[rb] = ra;
            self.rank[ra] += 1;
        }
    }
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
/// 2. Exact case-insensitive `name + size` (`size > 0`)
/// 3. Visual thumbnail dHash similarity `>= min_similarity_pct` AND >= 2 meaningful common words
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

    // Phase 2: Name (case-insensitive) + exact size
    let mut by_name_size: HashMap<(String, u64), Vec<u64>> = HashMap::new();
    for item in by_id.values() {
        if item.size == 0 {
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
        let reclaimable_bytes = items.iter().skip(1).map(|i| i.size).fold(0u64, u64::saturating_add);
        seq += 1;
        groups.push(DuplicateGroup {
            id: format!("name-{seq}"),
            match_kind: "name_size".into(),
            similarity_pct: 100,
            reclaimable_bytes,
            items,
        });
    }

    // Phase 3: Visual dHash similarity + at least 2 meaningful common filename words
    let mut candidates: Vec<(u64, u64)> = by_id
        .keys()
        .filter_map(|id| visual_hashes.get(id).copied().map(|h| (*id, h)))
        .collect();
    candidates.sort_by_key(|(id, _)| *id);

    if candidates.len() >= 2 {
        let words_by_id: HashMap<u64, HashSet<String>> = candidates
            .iter()
            .filter_map(|(id, _)| {
                by_id
                    .get(id)
                    .map(|it| (*id, meaningful_name_words(&it.name)))
            })
            .collect();
        let mut uf = UnionFind::new(candidates.len());
        for i in 0..candidates.len() {
            let (id_i, hi) = candidates[i];
            let Some(words_i) = words_by_id.get(&id_i) else {
                continue;
            };
            if words_i.len() < 2 {
                continue;
            }
            for j in (i + 1)..candidates.len() {
                let (id_j, hj) = candidates[j];
                if dhash_similarity_pct(hi, hj) < min_sim {
                    continue;
                }
                if let Some(words_j) = words_by_id.get(&id_j) {
                    if has_min_common_words(words_i, words_j, 2) {
                        uf.union(i, j);
                    }
                }
            }
        }

        let mut comps: HashMap<usize, Vec<(u64, u64)>> = HashMap::new();
        for (idx, pair) in candidates.into_iter().enumerate() {
            comps.entry(uf.find(idx)).or_default().push(pair);
        }

        for (_, members) in comps {
            if members.len() < 2 {
                continue;
            }
            let hash_by_id: HashMap<u64, u64> = members.iter().copied().collect();
            let mut items = Vec::with_capacity(members.len());
            for (id, _) in members {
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
            let anchor_hash = hash_by_id.get(&items[0].id).copied().unwrap_or(0);
            let mut sim_sum: u64 = 0;
            let mut sim_count: u64 = 0;
            for it in items.iter().skip(1) {
                if let Some(h) = hash_by_id.get(&it.id).copied() {
                    sim_sum += dhash_similarity_pct(anchor_hash, h) as u64;
                    sim_count += 1;
                }
            }
            let similarity_pct = if sim_count > 0 {
                (sim_sum / sim_count).clamp(min_sim as u64, 100) as u8
            } else {
                min_sim
            };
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
            // Name + size duplicate (no hash)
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

        // Sorted by reclaimable_bytes DESC: visual (2000) > hash (1000) > name_size (500)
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
        assert_eq!(groups[2].reclaimable_bytes, 500);
        assert_eq!(groups[2].similarity_pct, 100);
    }
}
