// Builds the Windows installer. When the update-signing key is on this PC
// (default: %USERPROFILE%\.supplyline-keys\supplyline-updater.key, or TAURI_SIGNING_PRIVATE_KEY),
// it also makes the signed update files the auto-updater needs. Without it,
// the installer is still built — just without update files.
//
// The owner details come from the one branding file (core/src/branding.ts → legalName) and the
// API address from NEXT_PUBLIC_API_URL, so the installer and Windows "Apps & features" never show
// the template "Your Name" / api.example.com from tauri.conf.json once those are filled in.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const env = { ...process.env };
const keyFile = process.env.SUPPLYLINE_UPDATER_KEY || path.join(os.homedir(), '.supplyline-keys', 'supplyline-updater.key');
const args = ['tauri', 'build'];
const overrides = { bundle: {} };
if (!env.TAURI_SIGNING_PRIVATE_KEY && existsSync(keyFile)) {
  env.TAURI_SIGNING_PRIVATE_KEY = readFileSync(keyFile, 'utf8').trim();
  env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ??= '';
}
if (!env.TAURI_SIGNING_PRIVATE_KEY) {
  console.log('No update-signing key on this PC: building the installer without update files.');
  overrides.bundle.createUpdaterArtifacts = false;
}

const branding = readFileSync(path.join(here, '..', '..', '..', 'core', 'src', 'branding.ts'), 'utf8');
const legalName = /legalName:\s*'([^']*)'/.exec(branding)?.[1]?.trim();
if (legalName) {
  overrides.bundle.publisher = legalName;
  overrides.bundle.copyright = `© ${new Date().getFullYear()} ${legalName}`;
} else {
  console.log('legalName is not filled in (core/src/branding.ts): the installer will list the publisher from tauri.conf.json.');
}
const apiUrl = (env.NEXT_PUBLIC_API_URL || '').trim().replace(/\/+$/, '');
if (apiUrl) {
  overrides.plugins = { updater: { endpoints: [`${apiUrl}/api/v1/app-updates?target={{target}}&arch={{arch}}&version={{current_version}}`] } };
} else {
  console.log('NEXT_PUBLIC_API_URL is not set: the app will look for updates at the address in tauri.conf.json.');
}
// The changes go to Tauri as a small JSON file, not as JSON typed on the command line: on Windows
// pnpm has to be started through cmd.exe, which strips the quotes out of JSON and treats the "&" in
// the updater address as "run another command".
const isWindows = process.platform === 'win32';
let overridesDir;
if (Object.keys(overrides.bundle).length || overrides.plugins) {
  overridesDir = mkdtempSync(path.join(os.tmpdir(), 'supplyline-desktop-build-'));
  const overridesFile = path.join(overridesDir, 'tauri.overrides.json');
  writeFileSync(overridesFile, JSON.stringify(overrides, null, 2));
  args.push('--config', isWindows ? `"${overridesFile}"` : overridesFile);
}
const r = spawnSync('pnpm', ['exec', ...args], { stdio: 'inherit', env, shell: isWindows });
if (overridesDir) rmSync(overridesDir, { recursive: true, force: true });
process.exit(r.status ?? 1);
