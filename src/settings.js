import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { resolveSnapshot } from './diagnostics.js';
import { configFile, DiagnosticError, encryptPassword, loadConfig, trustedKeys, validConnection, withSftp } from './ssh.js';

export const settingsPath = '/api/scenespine-ops/settings';
const defaults = { host: '', port: 22, user: '', repository: 'D:\\code\\SceneSpine', logDirectory: '/srv/scenespine/logs' };
const localAuthority = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

async function currentConfig() {
  try { return await loadConfig(); } catch (error) {
    if (error instanceof DiagnosticError && process.platform === 'win32') return null;
    throw error;
  }
}

function publicConfig(config) {
  if (!config) return { ...defaults, hasPassword: false };
  const { host, port, user, repository, logDirectory } = config;
  return { host, port, user, repository, logDirectory, hasPassword: true };
}

async function readJson(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req.body || []) {
    length += chunk.length;
    if (length > 8192) throw new DiagnosticError('配置内容太长。');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new DiagnosticError('无法读取配置表单。'); }
}

export function localRequest(req) {
  const authority = req.headers.get('host');
  const origin = req.headers.get('origin');
  return localAuthority.test(authority) &&
    ![...req.headers.keys()].some(name => name === 'forwarded' || name.startsWith('x-forwarded-')) &&
    req.headers.get('sec-fetch-site') === 'same-origin' &&
    (req.method === 'GET' || (
      req.method === 'POST' &&
      (origin === `http://${authority}` || origin === `https://${authority}`) &&
      /^application\/json(?:;|$)/i.test(req.headers.get('content-type') || '')
    ));
}

function respond(status, value) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

export async function connectionCheck(config, signal) {
  return withSftp(config, signal, async (sftp, directory) => {
    const entries = await new Promise((resolve, reject) => {
      sftp.readdir(directory, (error, rows) => error ? reject(error) : resolve(rows));
    });
    const logFiles = entries.filter(entry => /^(error|app)(?:\.[\w-]+)*\.log$/.test(entry.filename) && entry.attrs.isFile()).length;
    return { ok: true, logFiles };
  });
}

async function candidate(data, previous, signal) {
  const { host, port, user, repository, logDirectory, password } = data || {};
  const next = { host, port, user, repository, logDirectory };
  if (!validConnection(next)) throw new DiagnosticError('请检查主机名、端口、SSH 账号、仓库路径和日志目录。');
  if (typeof password !== 'string' || password.length > 1024) throw new DiagnosticError('SSH 密码格式有误。');
  if (password) return { ...next, password: await encryptPassword(password, signal) };
  if (previous && previous.host === host && previous.port === port && previous.user === user) {
    return { ...next, password: previous.password };
  }
  throw new DiagnosticError('请输入此账号的 SSH 密码。');
}

export async function settingsHandler(req) {
  if (!localRequest(req)) return respond(403, { error: '请从本机 Harness 页面打开 SSH 配置。' });
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(26000)]);
  try {
    if (req.method === 'GET') return respond(200, publicConfig(await currentConfig()));
    const data = await readJson(req);
    if (data?.action !== 'test' && data?.action !== 'save') throw new DiagnosticError('配置操作无效。');
    const config = await candidate(data, await currentConfig(), signal);
    await resolveSnapshot(config.repository, undefined, signal);
    if (data.action === 'test') return respond(200, await connectionCheck(config, signal));
    await trustedKeys(config, signal);
    const file = configFile();
    const temporary = file + '.' + randomUUID();
    await mkdir(dirname(file), { recursive: true });
    try {
      await writeFile(temporary, JSON.stringify(config), { flag: 'wx', mode: 0o600 });
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force: true });
    }
    return respond(200, publicConfig(config));
  } catch (error) {
    return respond(400, { error: error instanceof DiagnosticError ? error.message : '操作失败，请核对配置后重试。' });
  }
}
