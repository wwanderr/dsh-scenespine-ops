import { DiagnosticError, loadConfig, recentTails, withSftp } from './ssh.js';
import { checkLocations, projectTails, resolveSnapshot } from './diagnostics.js';

export const name = 'scenespine-ops';
export const inject = ['tools'];

function tool(name, description, properties, operation) {
  return {
    name, description,
    parameters: { type: 'object', properties, additionalProperties: false },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }]
    },
    timeoutMs: 30000,
    async execute(args, exec) {
      try {
        return JSON.stringify(await operation(args, exec.signal));
      } catch (error) {
        exec.signal.throwIfAborted();
        return JSON.stringify({ error: error instanceof DiagnosticError ? error.message : '诊断失败，请核对本机仓库和 SSH 配置。' });
      }
    }
  };
}

export function apply(ctx) {
  let busy = false;
  ctx.tools.register(tool('scenespine_ssh_check',
    '测试本机配置的 SceneSpine SSH 及 SFTP 日志目录。只返回读取状态和日志文件数量。', {},
    async (_args, signal) => {
      const config = await loadConfig();
      return withSftp(config, signal, async (sftp, directory) => {
        const files = await new Promise((resolve, reject) => sftp.readdir(directory, (error, rows) => error ? reject(error) : resolve(rows)));
        return { ok: true, logFiles: files.filter(file => /^(error|app)(?:\.[\w-]+)*\.log$/.test(file.filename) && file.attrs.isFile()).length };
      });
    }));

  ctx.tools.register(tool('scenespine_recent_errors',
    '读取 SceneSpine 最近的线上 app/error 日志，返回结构化异常和本地 Git 文件行号。可按已知请求 ID 或错误关键词筛选。只有知道实际部署提交时才传 commit；否则仅与本机 HEAD 对照。',
    {
      group: { type: 'string', enum: ['all', 'app', 'error'], description: '日志分类，默认 all' },
      filter: { type: 'string', maxLength: 120, description: '已知请求 ID 或短错误关键词，请勿填敏感值' },
      commit: { type: 'string', description: '已核实的部署提交 SHA，7 至 40 位十六进制' }
    },
    async (args, signal) => {
      const { group = 'all', filter = '', commit } = args ?? {};
      if (!['all', 'app', 'error'].includes(group) || typeof filter !== 'string' || filter.length > 120 ||
          (commit !== undefined && (typeof commit !== 'string' || !/^[a-f0-9]{7,40}$/i.test(commit)))) {
        throw new DiagnosticError('日志分类、筛选词或提交 SHA 无效。');
      }
      if (busy) throw new DiagnosticError('另一次日志读取仍在进行，请稍后重试。');
      busy = true;
      try {
        const config = await loadConfig();
        const snapshot = await resolveSnapshot(config.repository, commit, signal);
        const { tails, scanned, skipped } = await withSftp(config, signal,
          (sftp, directory, active) => recentTails(sftp, directory, group, active));
        const events = projectTails(tails, filter.trim().toLowerCase()).slice(0, 8);
        await checkLocations(config.repository, snapshot, events, signal);
        return { commit: snapshot, commitSource: commit ? 'provided' : 'local-head', scanned, skipped, events };
      } finally {
        busy = false;
      }
    }));
}
