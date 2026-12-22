use eframe::egui;

pub fn install(ctx: &egui::Context) {
    #[cfg(windows)]
    {
        let root = std::env::var_os("SystemRoot")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| "C:\\Windows".into())
            .join("Fonts");
        let mut fonts = egui::FontDefinitions::default();
        // Keep the built-in text face first. Prefer system outlines over the
        // limited bundled emoji faces for symbols and non-Latin text.
        let mut index = 1;
        for file in [
            "seguiemj.ttf",
            "seguisym.ttf",
            "segoeui.ttf",
            "msyh.ttc",
            "malgun.ttf",
            "YuGothR.ttc",
        ] {
            let Ok(bytes) = std::fs::read(root.join(file)) else {
                continue;
            };
            fonts
                .font_data
                .insert(file.into(), egui::FontData::from_owned(bytes).into());
            for faces in fonts.families.values_mut() {
                faces.insert(index.min(faces.len()), file.into());
            }
            index += 1;
        }
        ctx.set_fonts(fonts);
    }
    #[cfg(not(windows))]
    let _ = ctx;
}

#[cfg(all(windows, test))]
#[test]
fn profile_symbols_render() {
    let ctx = egui::Context::default();
    install(&ctx);
    let _ = ctx.run(Default::default(), |ctx| {
        for id in [
            egui::FontId::proportional(14.),
            egui::FontId::monospace(14.),
        ] {
            for c in "\u{1f499}\u{1f90d}\u{1fa75}\u{1f49c}\u{2764}\u{b7}\u{2191}\u{2193}".chars() {
                assert!(
                    ctx.fonts(|fonts| fonts.has_glyph(&id, c)),
                    "missing U+{:X}",
                    c as u32
                );
                let glyph = ctx.fonts(|fonts| {
                    fonts.layout_no_wrap(c.to_string(), id.clone(), egui::Color32::WHITE)
                });
                assert!(glyph.mesh_bounds.is_positive(), "empty U+{:X}", c as u32);
            }
        }
    });
}
