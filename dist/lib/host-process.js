// The Claude Code process a launch runs in: which one it is, whether it is still running, and its program file.
// CLAUDE_PID is Claude Code's own process id, which it gives every hook command (code.claude.com/docs/en/env-vars).
// A process id is used again after its process has ended, so the start time is kept with it.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256 } from './util.js';

const LOOKUP_MS = 8000; // the first PowerShell after a boot takes seconds; the SessionStart hook has 10 s in all
const read = (file) => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };
const link = (file) => { try { return readlinkSync(file); } catch { return null; } };

const bootId = () => read('/proc/sys/kernel/random/boot_id').trim();

/** A Mac's name can change with its network, so there the id of its hardware says which computer this is (about 3 ms, once). */
let mac;
function computer() {
  if (process.platform === 'darwin') {
    mac ??= (spawnSync('/usr/sbin/sysctl', ['-n', 'kern.uuid'], { encoding: 'utf8', timeout: LOOKUP_MS, stdio: ['ignore', 'pipe', 'ignore'] }).stdout || '').trim();
    if (mac) return '#' + sha256(mac).slice(0, 16);
  }
  return os.hostname().split('.')[0];
}

/** Where a process id means something: this computer and, on Linux, this container. */
const place = () => [process.platform, computer(), process.platform === 'linux' ? link('/proc/self/ns/pid') : null].filter(Boolean).join(' ');

/** Was this process recorded on this computer? `started` on Linux begins with the id of the boot, which no other computer has. */
function here(p) {
  if (!p.place) return false;
  if (p.place === place() || p.place === `${process.platform} ${os.hostname().split('.')[0]}`) return true;
  const ns = process.platform === 'linux' && link('/proc/self/ns/pid');
  return Boolean(ns && bootId() && p.place.endsWith(' ' + ns) && p.started?.startsWith(bootId() + ' '));
}

/**
 * 0.3.0 recorded the name of a Mac, which can be another one by now. A session's transcript lies on the computer it ran on,
 * so a launch whose transcript is here ran here. Without that it may be another computer's, on a home that two share.
 */
function hereByTranscript(db, launchId, p) {
  if (process.platform !== 'darwin' || !p.place?.startsWith('darwin ') || p.place.startsWith('darwin #')) return false;
  return db.prepare(`SELECT json_extract(payload, '$.transcript_path') AS file FROM events
                     WHERE type = 'session_started' AND json_extract(payload, '$.launch_id') = ?`).all(launchId).some((r) => r.file && existsSync(r.file));
}

/** Is there a process with this id? No other program is started. */
function exists(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }
}

/** `started` and `program` of a process, each null when it cannot be told. `ended`: only its entry is left. */
const LOOKUP = {
  linux(pid) {
    const [state, ...rest] = read(`/proc/${pid}/stat`).replace(/^[^]*\) /, '').split(' ');
    const boot = bootId();
    return { ended: state === 'Z' || state === 'X', started: rest[18] && boot ? `${boot} ${rest[18]}` : null, program: link(`/proc/${pid}/exe`) };
  },
  darwin(pid) {
    const r = spawnSync('/bin/ps', ['-ww', '-o', 'stat=,lstart=,comm=', '-p', String(pid)], { encoding: 'utf8', timeout: LOOKUP_MS, env: { LC_ALL: 'C', TZ: 'UTC' }, stdio: ['ignore', 'pipe', 'ignore'] });
    const m = /^\s*(\S+)\s+(\S+ +\S+ +\S+ +\S+ +\d{4})\s+(.+)/.exec(r.stdout || '');
    return m ? { ended: m[1].startsWith('Z'), started: m[2], program: m[3].trim() } : {};
  },
  win32(pid) {
    // As in secrets.js: another PowerShell's module path can keep cmdlets from loading, so .NET classes only.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'psmodulepath'));
    const text = `$p=[Diagnostics.Process]::GetProcessById(${pid});$f='';try{$f=$p.MainModule.FileName}catch{};$b=[Text.Encoding]::UTF8.GetBytes([string]$p.StartTime.ToFileTimeUtc()+' '+$f);[Console]::Out.Write([Convert]::ToBase64String($b))`;
    const r = spawnSync(path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', text],
      { encoding: 'utf8', timeout: LOOKUP_MS, env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const m = /^(\d+) (.*)$/.exec(Buffer.from(r.stdout || '', 'base64').toString('utf8'));
    return m ? { started: m[1], program: m[2] || null } : {};
  },
};

/**
 * The Claude Code process that runs this hook, or null without CLAUDE_PID. About 5 ms on macOS, nothing on Linux, and
 * one start of PowerShell on Windows, so callers keep the answer.
 * @returns {{place: string, pid: number, started: string|null, program: string|null}|null}
 */
export function hostProcess(env = process.env) {
  const pid = /^\d{1,10}$/.test(env.CLAUDE_PID || '') ? Number(env.CLAUDE_PID) : 0;
  if (pid < 2 || !exists(pid)) return null;
  const { started = null, program = null } = LOOKUP[process.platform]?.(pid) ?? {};
  return { place: place(), pid, started, program };
}

/** Has this process certainly ended? False whenever that cannot be told. */
export function hasEnded(p, ours = here(p)) {
  if (!p.pid || !ours) return false;
  if (!exists(p.pid)) return true;
  if (!p.started) return false;
  const now = LOOKUP[process.platform]?.(p.pid) ?? {};
  return Boolean(now.ended || (now.started && now.started !== p.started));
}

const same = (a, b) => a.pid === b.pid && a.place === b.place && a.started === b.started;

/** The processes recorded for a launch; none in a learner home from before they were recorded. */
export function launchProcesses(db, launchId) {
  try { return db.prepare('SELECT place, pid, started, program FROM launch_processes WHERE launch_id = ?').all(launchId); } catch { return []; }
}

/**
 * Record the process that runs a launch. A resumed session runs in a new process, and one session can be open in two, so
 * each is kept. A known process costs one query; `fresh` looks it up again, because a new one can have an old one's id.
 * A process that cannot be identified is recorded as such, and its launch then counts as running.
 */
export function recordProcess(db, launchId, env, { fresh = false, process: known } = {}) {
  const have = launchProcesses(db, launchId);
  if (!fresh && have.some((p) => String(p.pid ?? '') === String(env.CLAUDE_PID ?? ''))) return;
  const p = known ?? hostProcess(env) ?? { place: null, pid: null, started: null, program: null };
  if (have.some((h) => same(h, p))) return;
  // Also here, not only in schema.sql: a learner home from an earlier version gets the table with its first launch.
  db.exec('CREATE TABLE IF NOT EXISTS launch_processes (launch_id TEXT NOT NULL, place TEXT, pid INTEGER, started TEXT, program TEXT) STRICT');
  db.prepare('INSERT INTO launch_processes (launch_id, place, pid, started, program) VALUES (?, ?, ?, ?, ?)').run(launchId, p.place, p.pid, p.started, p.program);
}

/**
 * Has every process of this launch ended? `me` is the process asking for another session: one process runs one
 * conversation at a time, so a launch of its own has ended too (its SessionEnd hook did not get to say so).
 */
export function launchEnded(db, launchId, me = null) {
  const ps = launchProcesses(db, launchId);
  return ps.length > 0 && ps.every((p) => {
    const ours = here(p) || hereByTranscript(db, launchId, p);
    return (ours && me?.started && p.pid === me.pid && p.started === me.started) || hasEnded(p, ours);
  });
}
