import { DiagnosticError, loadConfig, recentTails, withSftp } from './ssh.js';
import { checkLocations, projectTails, resolveSnapshot } from './diagnostics.js';
import { connectionCheck, settingsHandler, settingsPath } from './settings.js';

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
  const check = async (_args, signal) => connectionCheck(await loadConfig(), signal);
  ctx.inject?.(['connection'], scope => {
    scope.effect(() => scope.connection.fetch.register({
      path: settingsPath, methods: ['GET', 'POST'], requestBody: 'buffered', fetch: settingsHandler
    }));
  });
  ctx.tools.register(tool('scenespine_ssh_check',
    '测试本机配置的 SceneSpine SSH 及 SFTP 日志目录。只返回读取状态和日志文件数量。', {},
    check));

  async function recentErrors(args, signal) {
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
  }

  ctx.tools.register(tool('scenespine_recent_errors',
    '读取 SceneSpine 最近的线上 app/error 日志，返回结构化异常和本地 Git 文件行号。可按已知请求 ID 或错误关键词筛选。只有知道实际部署提交时才传 commit；否则仅与本机 HEAD 对照。',
    {
      group: { type: 'string', enum: ['all', 'app', 'error'], description: '日志分类，默认 all' },
      filter: { type: 'string', maxLength: 120, description: '已知请求 ID 或短错误关键词，请勿填敏感值' },
      commit: { type: 'string', description: '已核实的部署提交 SHA，7 至 40 位十六进制' }
    }, recentErrors));

  ctx.inject?.(['commands'], scope => {
    function command(definition, run) {
      scope.effect(() => scope.commands.register({
        ...definition,
        recordInput: false,
        async handler({ rawInput, signal }) {
          try { return { kind: 'success', text: await run(rawInput.trim(), signal) }; }
          catch (error) {
            return { kind: 'error', text: error instanceof DiagnosticError ? error.message : '诊断未完成。' };
          }
        }
      }));
    }
    command({ name: 'scenespine-check', description: '测试 SceneSpine 线上 SSH 和日志目录' }, async (_input, signal) => {
      const { logFiles } = await check({}, signal);
      return `SSH 和 SFTP 已连接，可读日志文件 ${logFiles} 个。`;
    });
    command({ name: 'scenespine-errors', description: '查看 SceneSpine 线上近期错误', input: { hint: '[请求 ID 或错误关键词]' } },
      async (filter, signal) => {
        const result = await recentErrors({ filter }, signal);
        const lines = [`本地对照提交 ${result.commit.slice(0, 12)}，检查了 ${result.scanned} 个日志文件。`];
        if (!result.events.length) lines.push('最近的日志中未匹配到错误。');
        for (const event of result.events) {
          lines.push([event.time, event.level, ...event.exceptions, ...event.signals].filter(Boolean).join(' ') || '堆栈记录');
          for (const frame of event.frames) {
            if (frame.lineExists) lines.push(`  ${frame.path}:${frame.line}`);
          }
        }
        return lines.join('\n');
      });
  });
}
