import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join, posix } from 'node:path';
import { promisify } from 'node:util';
import ssh2 from 'ssh2';

const run = promisify(execFile);
const call = (target, method, ...args) => new Promise((resolve, reject) => {
  target[method](...args, (error, result) => error ? reject(error) : resolve(result));
});
const fingerprint = key => createHash('sha256').update(key).digest('hex');

export class DiagnosticError extends Error {}

export function configFile() {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) {
    throw new DiagnosticError('此版本需要 Windows 本机和当前 Windows 用户。');
  }
  return join(process.env.LOCALAPPDATA, 'SceneSpine Harness', 'ssh.json');
}

export function validConnection(config) {
  return config && typeof config.host === 'string' && /^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$/.test(config.host) &&
    typeof config.user === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(config.user) &&
    Number.isInteger(config.port) && config.port >= 1 && config.port <= 65535 &&
    typeof config.logDirectory === 'string' && /^\/[A-Za-z0-9_/-]+$/.test(config.logDirectory) &&
    typeof config.repository === 'string' && config.repository.length > 0 && config.repository.length < 1024;
}

export async function loadConfig() {
  const file = configFile();
  try {
    const config = JSON.parse(await readFile(file, 'utf8'));
    if (!validConnection(config) ||
        typeof config.password !== 'string' || !/^[a-f0-9]{64,}$/i.test(config.password)) throw new Error();
    return config;
  } catch {
    throw new DiagnosticError('请在 Harness 侧栏打开「SceneSpine 运维」，保存 SSH 配置。');
  }
}

export async function trustedKeys(config, signal) {
  const host = config.port === 22 ? config.host : `[${config.host}]:${config.port}`;
  try {
    const { stdout } = await run('ssh-keygen', ['-F', host, '-f', join(homedir(), '.ssh', 'known_hosts')], {
      windowsHide: true, timeout: 3000, maxBuffer: 65536, signal
    });
    const trusted = new Set();
    const revoked = new Set();
    for (const line of stdout.split(/\r?\n/)) {
      if (!line || line.startsWith('#')) continue;
      const parts = line.trim().split(/\s+/);
      const marker = parts[0].startsWith('@') ? parts.shift() : '';
      const [, type, key] = parts;
      if (!/^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521))$/.test(type) ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(key)) continue;
      const pin = fingerprint(Buffer.from(key, 'base64'));
      if (marker === '@revoked') revoked.add(pin);
      if (!marker) trusted.add(pin);
    }
    for (const pin of revoked) trusted.delete(pin);
    if (trusted.size) return trusted;
  } catch {
    signal.throwIfAborted();
  }
  throw new DiagnosticError('本机 OpenSSH 没有可用的信任记录，请先使用 OpenSSH 核对并信任主机。');
}

const decryptScript = `$ErrorActionPreference='Stop'
    $ciphertext=[Console]::ReadLine()
    $secret=ConvertTo-SecureString -String $ciphertext
    $pointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
    try {
      [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
      [Console]::Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer))
    } finally {
      [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
      $secret.Dispose()
    }`;

const encryptScript = `$ErrorActionPreference='Stop'
  $inputBytes=[Convert]::FromBase64String([Console]::ReadLine())
  try {
    $secret=ConvertTo-SecureString -String ([Text.Encoding]::UTF8.GetString($inputBytes)) -AsPlainText -Force
    try { [Console]::Write((ConvertFrom-SecureString -SecureString $secret)) }
    finally { $secret.Dispose() }
  } finally { [Array]::Clear($inputBytes,0,$inputBytes.Length) }`;

function protectedCredential(script, input, signal) {
  return new Promise((resolve, reject) => {
    const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // Harness can inherit PowerShell 7's module path. Windows PowerShell must load its own security module.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'psmodulepath'));
    const child = execFile(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, timeout: 5000, maxBuffer: 16384, signal, env
    }, (error, stdout) => {
      if (error || !stdout) return reject(new DiagnosticError('无法使用当前 Windows 用户处理 SSH 密码。'));
      resolve(stdout);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input + '\n');
  });
}

export async function encryptPassword(password, signal) {
  const value = await protectedCredential(encryptScript, Buffer.from(password, 'utf8').toString('base64'), signal);
  if (!/^[a-f0-9]{64,}$/i.test(value)) throw new DiagnosticError('Windows 密码加密失败。');
  return value;
}

export async function withSftp(config, signal, operation) {
  const active = AbortSignal.any([signal, AbortSignal.timeout(18000)]);
  const trusted = await trustedKeys(config, active);
  let password = await protectedCredential(decryptScript, config.password, active);
  active.throwIfAborted();
  const client = new ssh2.Client();
  let mismatch = false;
  let authenticated = false;
  let authFailed = false;
  const transport = new Promise((_, reject) => {
    client.on('error', error => {
      authFailed = error.level === 'client-authentication';
      reject(new Error());
    });
    client.once('close', () => reject(new Error()));
  });
  const abort = () => client.destroy();
  active.addEventListener('abort', abort, { once: true });
  try {
    const work = (async () => {
      await new Promise((resolve, reject) => {
        client.once('ready', resolve);
        try {
          client.connect({
            host: config.host, port: config.port, username: config.user, password, readyTimeout: 9000,
            hostVerifier(key) {
              mismatch = !trusted.has(fingerprint(key));
              return !mismatch;
            }
          });
        } catch (error) {
          reject(error);
        }
      });
      authenticated = true;
      password = undefined;
      const sftp = await call(client, 'sftp');
      return operation(sftp, config.logDirectory, active);
    })();
    return await Promise.race([work, transport]);
  } catch {
    if (signal.aborted) signal.throwIfAborted();
    if (active.aborted) throw new DiagnosticError('SSH 诊断超时。');
    if (mismatch) throw new DiagnosticError('服务器身份与本机 OpenSSH 信任记录不匹配。');
    if (authFailed) throw new DiagnosticError('SSH 认证失败，请在本机核对登录账号和密码。');
    if (authenticated) throw new DiagnosticError('SSH 已连接，SFTP 或日志目录不可读。');
    throw new DiagnosticError('无法建立 SSH 连接，请在本机核对网络和 SSH 配置。');
  } finally {
    password = undefined;
    active.removeEventListener('abort', abort);
    client.destroy();
  }
}

export async function recentTails(sftp, directory, selectedGroup, signal) {
  const entries = await call(sftp, 'readdir', directory);
  const candidates = entries.flatMap(entry => {
    const group = /^(error|app)(?:\.[\w-]+)*\.log$/.exec(entry.filename)?.[1];
    return group && (selectedGroup === 'all' || selectedGroup === group) && entry.attrs.isFile()
      ? [{ ...entry, group }] : [];
  }).sort((a, b) => b.attrs.mtime - a.attrs.mtime);
  const tails = [];
  let skipped = 0;
  for (const file of candidates.slice(0, 12)) {
    signal.throwIfAborted();
    const path = posix.join(directory, file.filename);
    let handle;
    try {
      if (!(await call(sftp, 'lstat', path)).isFile()) continue;
      handle = await call(sftp, 'open', path, 'r');
      const stat = await call(sftp, 'fstat', handle);
      if (!stat.isFile() || !Number.isSafeInteger(stat.size) || stat.size <= 0) continue;
      const buffer = Buffer.alloc(Math.min(64 * 1024, stat.size));
      const start = stat.size - buffer.length;
      let offset = 0;
      while (offset < buffer.length) {
        signal.throwIfAborted();
        const count = await call(sftp, 'read', handle, buffer, offset, buffer.length - offset, start + offset);
        if (!count) break;
        offset += count;
      }
      const tail = buffer.toString('utf8', 0, offset);
      const firstNewline = tail.indexOf('\n');
      tails.push({ group: file.group, text: start ? (firstNewline >= 0 ? tail.slice(firstNewline + 1) : '') : tail });
    } catch {
      signal.throwIfAborted();
      skipped++;
    } finally {
      if (handle && !signal.aborted) await call(sftp, 'close', handle).catch(() => {});
    }
  }
  return { tails, scanned: Math.min(candidates.length, 12), skipped };
}
