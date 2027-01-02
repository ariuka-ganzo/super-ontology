// Global setup for both Vitest and Playwright: the whole run, with the apps it starts, uses one temporary
// folder, which is deleted at the end. Without it, every app start left about 10 MB in the system's.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export default function setup(): () => void {
  // A short name: on a Mac the app's connection to Claude Desktop is a socket in here, and its path may have 103 characters.
  const dir = mkdtempSync(join(tmpdir(), 'so-'));
  const before = { TEMP: process.env['TEMP'], TMP: process.env['TMP'], TMPDIR: process.env['TMPDIR'] };
  // Windows reads TEMP and TMP, the others TMPDIR. Workers started after this inherit them.
  for (const name of Object.keys(before)) process.env[name] = dir;
  return () => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    try {
      // An app that has just closed can hold its files for a moment on Windows.
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (e) {
      console.warn(`Could not delete the tests' temporary folder ${dir}: ${(e as Error).message}`);
    }
  };
}
