async function resolveAssetPaths() {
  const exts = ['.png', '.jpg', '.jpeg', '.webp'];
  let heroPath = null;
  let revPath = null;

  for (const ext of exts) {
    const h = path.join(ASSETS_DIR, `hero-bg${ext}`);
    const r = path.join(ASSETS_DIR, `revenue-3d${ext}`);
    if (!heroPath && fs.existsSync(h)) heroPath = h;
    if (!revPath && fs.existsSync(r)) revPath = r;
  }

  if (heroPath && revPath) return { heroPath, revPath };

  // Fallback automático: detecta IMG_*.png/jpg pela proporção (retangular = Hero, quadrada = 3D)
  if (fs.existsSync(ASSETS_DIR)) {
    const files = fs
      .readdirSync(ASSETS_DIR)
      .filter((f) => exts.includes(path.extname(f).toLowerCase()))
      .map((f) => path.join(ASSETS_DIR, f));

    for (const filePath of files) {
      if (filePath === heroPath || filePath === revPath) continue;
      try {
        const meta = await sharp(filePath).metadata();
        const ratio = (meta.width || 1) / (meta.height || 1);
        if (!heroPath && ratio > 1.2) heroPath = filePath;
        else if (!revPath && ratio <= 1.2) revPath = filePath;
      } catch {}
    }
  }

  return { heroPath, revPath };
}

async function loadStaticAssets() {
  if (staticAssetsPromise) return staticAssetsPromise;

  staticAssetsPromise = (async () => {
    const out = {
      heroBg: null,
      heroDockBlur: null,
      revenue3d: null,
      fallbackLogoSidebar: null,
      fallbackLogoHeader: null,
    };

    const { heroPath, revPath } = await resolveAssetPaths();

    try {
      if (heroPath) {
        const heroResized = await sharp(heroPath)
          .resize(HERO_RECT.w, HERO_RECT.h, { fit: 'cover', position: 'center' })
          .png()
          .toBuffer();

        out.heroBg = await makeRoundedBuffer(heroResized, HERO_RECT.w, HERO_RECT.h, HERO_RECT.r);

        const dockSlice = await sharp(heroResized)
          .extract({
            left: DOCK_RECT.x - HERO_RECT.x,
            top: DOCK_RECT.y - HERO_RECT.y,
            width: DOCK_RECT.w,
            height: DOCK_RECT.h,
          })
          .blur(20)
          .modulate({ brightness: 0.72, saturation: 1.15 })
          .png()
          .toBuffer();

        out.heroDockBlur = await makeRoundedBuffer(dockSlice, DOCK_RECT.w, DOCK_RECT.h, DOCK_RECT.r);
      }
    } catch (err) {
      console.warn('[PanelDashboard] Aviso ao preparar hero-bg:', err.message);
    }

    try {
      if (revPath) {
        out.revenue3d = await makeRoundedBuffer(
          fs.readFileSync(revPath),
          REV_IMG_RECT.w,
          REV_IMG_RECT.h,
          REV_IMG_RECT.r
        );
      }
    } catch (err) {
      console.warn('[PanelDashboard] Aviso ao preparar revenue-3d:', err.message);
    }

    try {
      if (LOGO_BASE64) {
        const rawLogo = Buffer.from(LOGO_BASE64, 'base64');
        out.fallbackLogoSidebar = await makeRoundedBuffer(
          rawLogo,
          SIDEBAR_LOGO_RECT.w,
          SIDEBAR_LOGO_RECT.h,
          SIDEBAR_LOGO_RECT.r
        );
        out.fallbackLogoHeader = await makeRoundedBuffer(
          rawLogo,
          HEADER_LOGO_RECT.w,
          HEADER_LOGO_RECT.h,
          HEADER_LOGO_RECT.r
        );
      }
    } catch {
      // silencioso
    }

    return out;
  })();

  return staticAssetsPromise;
}