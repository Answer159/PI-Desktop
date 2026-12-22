import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const build = fileURLToPath(new URL("../build/", import.meta.url));
const installer = readFileSync(join(build, "installer.nsh"), "utf8");

test("NSIS checks both Start menu scopes on machine upgrades and restores the selected scope", () => {
  assert.match(installer, /!macro customInstall\s[\s\S]*?SetShellVarContext current\s+!insertmacro PiCleanStartMenu "\$SMPROGRAMS"\s+\$\{If\} \$installMode == "all"\s+SetShellVarContext all\s+!insertmacro PiCleanStartMenu "\$SMPROGRAMS"/);
});

test("NSIS retires only confirmed broken PI links and leaves valid and unrelated shortcuts untouched", {
  skip: process.platform !== "win32" || !process.env.MAKENSIS || !process.env.WINSHELL_PLUGIN_DIR,
}, t => {
  const dir = mkdtempSync(join(tmpdir(), "pi-upgrade-links-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fixture = join(dir, "test.nsi");
  const cases = [
    ["broken", "Electron", "PI-Desktop.exe", "net.aiuo.pi-desktop", false, true],
    ["old local", "PI-Desktop", "PI-Desktop.exe", "net.aiuo.pi-desktop", false, true],
    ["missing parent", "Electron", "old\\PI-Desktop.exe", "net.aiuo.pi-desktop", false, true],
    ["active", "PI-Desktop", "PI-Desktop.exe", "net.aiuo.pi-desktop", true, false],
    ["active legacy", "Electron", "PI-Desktop.exe", "net.aiuo.pi-desktop", true, false],
    ["foreign", "Electron", "PI-Desktop.exe", "org.other.app", false, false],
    ["other target", "Electron", "other.exe", "net.aiuo.pi-desktop", false, false],
    ["no identity", "Electron", "PI-Desktop.exe", "", false, false],
    ["unrelated", "Other", "PI-Desktop.exe", "net.aiuo.pi-desktop", false, false],
  ];
  const setup = cases.map(([folder, name, file, id, live]) => {
    const base = "$EXEDIR\\" + folder;
    const link = base + "\\" + name + ".lnk";
    const target = base + "\\" + file;
    return [
      'CreateDirectory "' + base + '"',
      folder === "missing parent" && 'CreateDirectory "' + base + '\\old"',
      'FileOpen $0 "' + target + '" w', "FileClose $0",
      'CreateShortcut "' + link + '" "' + target + '"',
      id && 'WinShell::SetLnkAUMI "' + link + '" "' + id + '"',
      !live && 'Delete "' + target + '"',
      folder === "missing parent" && 'RMDir "' + base + '\\old"',
      'IfFileExists "' + link + '" +2', 'Abort "fixture failed"',
      '!insertmacro PiCleanStartMenu "' + base + '"',
      '!insertmacro PiCleanStartMenu "' + base + '"',
    ].filter(Boolean).join("\n");
  }).join("\n");
  writeFileSync(fixture, [
    "Unicode true", "RequestExecutionLevel user", "SilentInstall silent", 'OutFile "probe.exe"',
    '!addplugindir "' + process.env.WINSHELL_PLUGIN_DIR + '"',
    '!addincludedir "' + build + '"',
    '!define APP_ID "net.aiuo.pi-desktop"', '!include installer.nsh',
    "Section", setup, '!insertmacro PiCleanStartMenu "$EXEDIR"', "SectionEnd",
  ].join("\n"));
  execFileSync(process.env.MAKENSIS, ["/V2", fixture], { cwd: dir, windowsHide: true });
  const malformed = join(dir, "Electron.lnk");
  writeFileSync(malformed, "invalid shortcut");
  execFileSync(join(dir, "probe.exe"), [], { cwd: dir, windowsHide: true, timeout: 30000 });
  assert.equal(readFileSync(malformed, "utf8"), "invalid shortcut");
  assert.equal(existsSync(join(dir, "missing parent", "old")), false);
  for (const [folder, name, , , , removed] of cases) {
    assert.equal(existsSync(join(dir, folder, name + ".lnk")), !removed, folder);
  }
});
