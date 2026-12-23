import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DiagnosticError } from './ssh.js';

const run = promisify(execFile);
const supportedPath = /^apps\/api\/app\/(?:[\w-]+\/)*[\w-]+\.py$/;
const stackPath = /^\s*File "[^"\r\n]*\/(app\/(?:[\w-]+\/)*[\w-]+\.py)", line ([1-9]\d{0,5})(?:,|$)/;
const eventHeader = /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2})(?:[.,]\d+)?\s+(DEBUG|INFO|WARNING|ERROR|CRITICAL)\b/;
const exceptionTypes = new Set([
  'FileNotFoundError', 'PermissionError', 'TimeoutError', 'ConnectTimeout', 'ReadTimeout', 'ConnectionError',
  'ConnectionRefusedError', 'ConnectionResetError', 'SSLError', 'ValueError', 'KeyError', 'TypeError',
  'ValidationError', 'HTTPException', 'HTTPStatusError', 'LinkIntakeError', 'ImageProviderError',
  'OperationalError', 'IntegrityError', 'UndefinedColumn', 'RuntimeError', 'CancelledError'
]);
const knownSignals = [
  [/No such file or directory: ['"]ffprobe['"]/, 'ffprobe_missing'],
  [/No such file or directory: ['"]ffmpeg['"]/, 'ffmpeg_missing'],
  [/CERTIFICATE_VERIFY_FAILED/, 'certificate_verification_failed']
];

export function projectTails(tails, filter) {
  const events = [];
  for (const { group, text } of tails) {
    let current;
    function finish() {
      if (!current?.diagnostic || (filter && !current.matched)) return;
      const { time, level, frames, exceptions, signals } = current;
      events.push({ time, level, group, frames: frames.slice(-8), exceptions: [...exceptions], signals: [...signals] });
    }
    for (const line of text.split(/\r?\n/)) {
      const header = eventHeader.exec(line);
      if (!current || header || /^Traceback \(most recent call last\):/.test(line) && !current.time && current.exceptions.size) {
        finish();
        current = {
          time: header?.[1] || null, level: header?.[2] || null,
          diagnostic: /^(WARNING|ERROR|CRITICAL)$/.test(header?.[2] || ''),
          frames: [], exceptions: new Set(), signals: new Set(), matched: false
        };
      }
      if (filter && line.toLowerCase().includes(filter)) current.matched = true;
      const frame = stackPath.exec(line);
      if (frame) {
        current.frames.push({ path: 'apps/api/' + frame[1], line: Number(frame[2]) });
        current.diagnostic = true;
      }
      const exception = /^(?:[\w]+\.)*([A-Za-z][A-Za-z0-9]*)(?::|$)/.exec(line)?.[1];
      if (exceptionTypes.has(exception)) {
        current.exceptions.add(exception);
        current.diagnostic = true;
      }
      for (const [pattern, label] of knownSignals) {
        if (pattern.test(line)) current.signals.add(label);
      }
    }
    finish();
  }
  return events.sort((a, b) => (b.time || '').localeCompare(a.time || ''));
}

async function git(repository, args, signal, maxBuffer = 1024 * 1024) {
  return (await run('git', ['-C', repository, ...args], {
    windowsHide: true, timeout: 4000, maxBuffer, signal
  })).stdout;
}

export async function resolveSnapshot(repository, revision, signal) {
  try {
    return (await git(repository, ['rev-parse', '--verify', '--end-of-options', (revision || 'HEAD') + '^{commit}'], signal)).trim();
  } catch {
    signal.throwIfAborted();
    throw new DiagnosticError('本机仓库没有该提交，或当前仓库不可读。');
  }
}

export async function checkLocations(repository, commit, events, signal) {
  const paths = new Set((await git(repository, ['ls-tree', '-r', '--name-only', commit, '--', 'apps/api/app/'], signal))
    .split('\n').filter(path => supportedPath.test(path)));
  const cached = new Map();
  for (const event of events) {
    const frames = [];
    for (const frame of event.frames) {
      if (!paths.has(frame.path)) continue;
      if (!cached.has(frame.path)) {
        try {
          const content = await git(repository, ['cat-file', 'blob', commit + ':' + frame.path], signal, 512 * 1024);
          cached.set(frame.path, content.split('\n').length - Number(content.endsWith('\n')));
        } catch {
          signal.throwIfAborted();
          cached.set(frame.path, 0);
        }
      }
      frames.push({ ...frame, lineExists: frame.line <= cached.get(frame.path) });
    }
    event.frames = frames;
  }
  return events;
}
