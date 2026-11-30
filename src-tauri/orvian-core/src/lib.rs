pub const DRIVE_ID: u64 = 871043;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drive_id_is_pinned() {
        assert_eq!(DRIVE_ID, 871043);
    }
}
