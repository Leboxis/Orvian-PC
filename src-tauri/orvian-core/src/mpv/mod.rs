use crate::error::AppError;
use std::path::Path;
use std::process::{Child, Command};
use std::sync::Mutex;

#[derive(Debug, Clone, Copy)]
pub struct MpvGeometry {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone)]
pub struct MpvLaunchOptions {
    pub url: String,
    pub title: String,
    pub geometry: MpvGeometry,
    pub controls_position: String,
    pub auto_hide: bool,
}

pub fn build_mpv_args(opts: &MpvLaunchOptions) -> Vec<String> {
    let osc_layout = match opts.controls_position.as_str() {
        "top" => "topbar",
        "bottom" => "bottombar",
        _ => "box",
    };
    let hide_timeout = if opts.auto_hide { 2000 } else { 999_999 };
    let w = opts.geometry.width.max(320);
    let h = opts.geometry.height.max(240);
    let geom = format!("{}x{}+{}+{}", w, h, opts.geometry.x, opts.geometry.y);

    vec![
        "--no-border".into(),
        "--ontop".into(),
        "--force-window=immediate".into(),
        "--hwdec=auto-safe".into(),
        "--cache=yes".into(),
        "--demuxer-max-bytes=128MiB".into(),
        "--demuxer-readahead-secs=20".into(),
        "--background-color=#18181A".into(),
        format!("--geometry={geom}"),
        format!("--autofit={w}x{h}"),
        format!("--autofit-larger={w}x{h}"),
        format!("--title={} — Orvian", opts.title),
        "--osc=yes".into(),
        format!(
            "--script-opts=osc-layout={osc_layout},osc-seekbarstyle=bar,osc-hidetimeout={hide_timeout},osc-windowcontrols=yes,osc-deadzonesize=0.5,osc-timems=no"
        ),
        "--keep-open=yes".into(),
        opts.url.clone(),
    ]
}

pub struct MpvManager {
    child: Mutex<Option<Child>>,
}

impl Default for MpvManager {
    fn default() -> Self {
        Self {
            child: Mutex::new(None),
        }
    }
}

impl MpvManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn stop(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut c) = guard.take() {
                let _ = c.kill();
                let _ = c.wait();
            }
        }
    }

    pub fn play(&self, mpv_bin: &Path, opts: &MpvLaunchOptions) -> Result<(), AppError> {
        self.stop();
        let args = build_mpv_args(opts);
        let child = Command::new(mpv_bin)
            .args(&args)
            .spawn()
            .map_err(|e| AppError::Io(format!("Impossible de lancer mpv ({}): {e}", mpv_bin.display())))?;
        if let Ok(mut guard) = self.child.lock() {
            *guard = Some(child);
        }
        Ok(())
    }
}

impl Drop for MpvManager {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_build_mpv_args_maps_geometry_and_controls_position() {
        let opts = MpvLaunchOptions {
            url: "http://127.0.0.1:5000/media/42?mode=download&nonce=abc".into(),
            title: "film.mkv".into(),
            geometry: MpvGeometry {
                x: 100,
                y: 50,
                width: 1280,
                height: 820,
            },
            controls_position: "top".into(),
            auto_hide: true,
        };
        let args = build_mpv_args(&opts);
        assert!(args.contains(&"--no-border".to_string()));
        assert!(args.contains(&"--force-window=immediate".to_string()));
        assert!(args.contains(&"--hwdec=auto-safe".to_string()));
        assert!(args.contains(&"--geometry=1280x820+100+50".to_string()));
        assert!(args.iter().any(|a| a.contains("osc-layout=topbar")));
        assert_eq!(args.last().unwrap(), &opts.url);
    }
}
