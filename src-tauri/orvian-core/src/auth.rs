use crate::error::AppError;
use keyring::Entry;

const SERVICE: &str = "orvian-kdrive";
const ACCOUNT: &str = "api-token";

fn entry() -> Result<Entry, AppError> {
    Entry::new(SERVICE, ACCOUNT).map_err(|e| AppError::Io(e.to_string()))
}

pub fn get_token() -> Result<Option<String>, AppError> {
    match entry()?.get_password() {
        Ok(tok) if !tok.trim().is_empty() => Ok(Some(tok)),
        Ok(_) => Ok(None),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(AppError::Io(e.to_string())),
    }
}

pub fn set_token(token: &str) -> Result<(), AppError> {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("Token cannot be empty".into()));
    }
    entry()?
        .set_password(trimmed)
        .map_err(|e| AppError::Io(e.to_string()))
}

pub fn delete_token() -> Result<(), AppError> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(AppError::Io(e.to_string())),
    }
}
