// electron-builder afterPack hook: puts the PopArt icon and version details into PopArt.exe before the
// installer is made. It uses resedit (pure JavaScript), so it works when building on Linux without Wine,
// which is why electron-builder's own exe editing (rcedit) stays turned off.
const { readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");

exports.default = async function afterPack(ctx) {
  if (ctx.electronPlatformName !== "win32") return;
  const ResEdit = await import("resedit");
  const info = ctx.packager.appInfo;
  const exePath = path.join(ctx.appOutDir, `${info.productFilename}.exe`);
  const exe = ResEdit.NtExecutable.from(readFileSync(exePath), { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(exe);

  const ico = ResEdit.Data.IconFile.from(readFileSync(path.join(__dirname, "..", "build", "icon.ico")));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const target = groups[0] ?? { id: 1, lang: 1033 };
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, target.id, target.lang, ico.icons.map((i) => i.data));

  const [major, minor, patch] = info.version.split(".").map((n) => parseInt(n, 10) || 0);
  const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0] ?? ResEdit.Resource.VersionInfo.createEmpty();
  vi.setFileVersion(major, minor, patch, 0, 1033);
  vi.setProductVersion(major, minor, patch, 0, 1033);
  const strings = {
    ProductName: info.productName,
    FileDescription: info.productName,
    CompanyName: "PopArt contributors",
    LegalCopyright: info.copyright,
    OriginalFilename: `${info.productFilename}.exe`,
    InternalName: info.productName,
    FileVersion: info.version,
    ProductVersion: info.version,
  };
  const langs = vi.getAllLanguagesForStringValues();
  for (const l of langs.length ? langs : [{ lang: 1033, codepage: 1200 }]) vi.setStringValues(l, strings);
  vi.outputToResourceEntries(res.entries);

  res.outputResource(exe);
  writeFileSync(exePath, Buffer.from(exe.generate()));
  console.log(`  • set icon and version ${info.version} on ${path.basename(exePath)}`);
};
