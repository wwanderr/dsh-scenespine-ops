window.__ModuleLoader__.load({
  id: 'dsh-scenespine-ops',
  factory(require) {
    const { createElement: h, useEffect, useState, useSyncExternalStore } = require('react');
    const panel = 'dsh-scenespine-ops';
    const endpoint = '/api/scenespine-ops/settings';
    const commandLabels = {
      'scenespine-check': '测试线上 SSH',
      'scenespine-errors': '查询近期报错'
    };

    function registerCommandResults(ctx) {
      const results = new Map();
      const changed = new EventTarget();
      const publish = (id, result) => {
        results.delete(id);
        if (result) results.set(id, result);
        if (results.size > 24) results.delete(results.keys().next().value);
        changed.dispatchEvent(new Event('change'));
      };
      const subscribe = callback => {
        changed.addEventListener('change', callback);
        return () => changed.removeEventListener('change', callback);
      };
      function CommandResult({ sessionId }) {
        const result = useSyncExternalStore(subscribe, () => results.get(sessionId));
        if (!result) return null;
        return h('section', {
          'aria-label': result.title,
          style: {
            position: 'absolute', bottom: 'calc(100% + 8px)', insetInline: 0, zIndex: 99,
            background: 'var(--dsw-specific-menu, Canvas)', color: 'var(--dsw-alias-label-primary, CanvasText)',
            border: '1px solid var(--dsw-alias-border-l1, ButtonBorder)', borderRadius: '8px',
            boxShadow: 'var(--dsw-elevation-prominent)', padding: '12px', pointerEvents: 'auto'
          }
        },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '12px' } },
          h('strong', null, result.title),
          h('button', {
            type: 'button', onClick: () => publish(sessionId, null),
            style: { background: 'transparent', color: 'inherit', border: '0', padding: '6px 10px', cursor: 'pointer' }
          }, '关闭结果')),
        h('div', {
          role: result.error ? 'alert' : 'status',
          style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '220px', overflow: 'auto', marginTop: '6px' }
        }, result.text));
      }

      ctx.effect(() => ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
        name: 'conversation.input.overlay', id: 'scenespine-command-result', order: 2,
        inject: sessionId => ({ sessionId })
      }, CommandResult)));

      ctx.on('command/executed', (sessionId, name, result) => {
        if (Object.hasOwn(commandLabels, name)) publish(sessionId, {
          title: commandLabels[name], text: result.text || '命令已完成。', error: result.kind === 'error'
        });
      });

      for (const [name, title] of Object.entries(commandLabels)) {
        ctx.effect(() => ctx.commandUi.decorate({
          name, available: () => true,
          ui: {
            kind: 'action',
            async run({ sessionId }) {
              if (results.get(sessionId)?.pending) return;
              publish(sessionId, { title, text: '正在执行…', pending: true });
              try {
                const response = await ctx.remote.commands.execute(sessionId, `/${name}`, []);
                const result = response.ok && response.value?.result;
                if (!result) throw new Error();
                publish(sessionId, { title, text: result.text || '命令已完成。', error: result.kind === 'error' });
              } catch {
                publish(sessionId, { title, text: '未能执行命令，请检查 Harness 连接后重试。', error: true });
              }
            }
          }
        }));
      }
    }

    async function request(options) {
      const response = await fetch(endpoint, { credentials: 'same-origin', cache: 'no-store', ...options });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error || '无法连接本机配置服务。');
      return value;
    }

    function SettingsPage() {
      const [settings, setSettings] = useState(null);
      const [password, setPassword] = useState('');
      const [pending, setPending] = useState('');
      const [status, setStatus] = useState(null);
      useEffect(() => {
        const controller = new AbortController();
        request({ signal: controller.signal }).then(setSettings).catch(() => {
          if (!controller.signal.aborted) setStatus({ error: true, text: '无法读取配置，请确认正在访问本机 Harness。' });
        });
        return () => controller.abort();
      }, []);

      async function submit(action) {
        setPending(action);
        setStatus(null);
        try {
          const value = await request({
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...settings, port: Number(settings.port), password, action })
          });
          if (action === 'test') {
            setStatus({ text: `SSH 和 SFTP 已连接。找到 ${value.logFiles} 个日志文件。` });
          } else {
            setSettings(value);
            setPassword('');
            setStatus({ text: '配置已保存，可以回到对话中查日志。' });
          }
        } catch (error) {
          setStatus({ error: true, text: error.message === 'Failed to fetch' ? '无法连接本机配置服务。' : error.message });
        } finally { setPending(''); }
      }

      const field = (key, label, props = {}) => h('label', { key, className: 'sp-ssh-field' },
        label,
        h('input', {
          value: key === 'password' ? password : settings[key],
          onChange: event => key === 'password' ? setPassword(event.target.value) :
            setSettings(previous => ({ ...previous, [key]: event.target.value })),
          ...props
        })
      );
      return h('section', { className: 'sp-ssh-page', 'aria-labelledby': 'sp-ssh-title' },
        h('style', null, `
          .sp-ssh-page { box-sizing: border-box; width: 100%; min-height: 0; height: 100%; overflow: auto; padding: clamp(18px, 5vw, 52px); }
          .sp-ssh-content { max-width: 640px; margin: 0 auto; }
          .sp-ssh-content h1 { font-size: 24px; margin: 0 0 8px; }
          .sp-ssh-content p { margin: 0 0 22px; line-height: 1.55; }
          .sp-ssh-fields { display: grid; gap: 14px; }
          .sp-ssh-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(84px, 112px); gap: 12px; }
          .sp-ssh-field { display: grid; gap: 6px; font-weight: 600; }
          .sp-ssh-field input { box-sizing: border-box; width: 100%; min-width: 0; min-height: 44px; border: 1px solid color-mix(in srgb,currentColor 33%,transparent); border-radius: 8px; color: inherit; background: color-mix(in srgb,currentColor 4%,transparent); font: inherit; padding: 9px 12px; font-weight: 400; }
          .sp-ssh-content summary { cursor: pointer; padding: 10px 0; }
          .sp-ssh-actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 20px; }
          .sp-ssh-actions button { font: inherit; cursor: pointer; border: 1px solid color-mix(in srgb,currentColor 40%,transparent); border-radius: 8px; color: inherit; background: transparent; padding: 8px 16px; min-height: 44px; }
          .sp-ssh-actions button[type=submit] { background: #285ad8; color: white; border-color: #285ad8; }
          .sp-ssh-actions button:disabled { opacity: .6; cursor: default; }
          .sp-ssh-content :focus-visible { outline: 2px solid #5683ff; outline-offset: 2px; }
          .sp-ssh-status { margin: 14px 0; font-weight: 600; overflow-wrap: anywhere; }
          .sp-ssh-usage { margin-top: 30px; border-top: 1px solid color-mix(in srgb,currentColor 25%,transparent); padding-top: 14px; line-height: 1.7; }
        `),
        h('div', { className: 'sp-ssh-content' },
          h('h1', { id: 'sp-ssh-title' }, 'SceneSpine 运维'),
          h('p', null, '配置线上 SSH。密码加密保存在这台 Windows 电脑。'),
          settings && h('form', { onSubmit: event => { event.preventDefault(); if (!pending) void submit('save'); } },
            h('div', { className: 'sp-ssh-fields' },
              h('div', { className: 'sp-ssh-row' },
                field('host', '主机名或 IP', { required: true, placeholder: '例如 production.example.com' }),
                field('port', '端口', { type: 'number', min: 1, max: 65535, required: true })),
              field('user', 'SSH 账号', { required: true, autoComplete: 'off' }),
              field('password', 'SSH 密码', {
                type: 'password', autoComplete: 'new-password', maxLength: 1024,
                required: !settings.hasPassword, placeholder: settings.hasPassword ? '已保存，留空保留原密码' : ''
              }),
              h('details', null, h('summary', null, '仓库与日志目录'),
                h('div', { className: 'sp-ssh-fields' },
                  field('repository', '本地仓库目录', { required: true }),
                  field('logDirectory', '线上日志目录', { required: true })))),
            h('div', { className: 'sp-ssh-actions' },
              h('button', { type: 'button', disabled: !!pending, onClick: event => {
                if (event.currentTarget.form.reportValidity()) void submit('test');
              } }, pending === 'test' ? '正在连接…' : '测试连接'),
              h('button', { type: 'submit', disabled: !!pending }, pending === 'save' ? '正在保存…' : '保存配置'))),
          status && h('div', { className: 'sp-ssh-status', role: status.error ? 'alert' : 'status' }, status.text),
          h('div', { className: 'sp-ssh-usage' },
            h('strong', null, '在对话里调用'),
            h('div', null, h('code', null, '/scenespine-check'), '　测试线上连接'),
            h('div', null, h('code', null, '/scenespine-errors'), '　查近期报错，可加请求 ID'))));
    }

    function apply(ctx) {
      ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist', id: panel, order: 41, label: 'SceneSpine 运维'
      }, () => h('span', { 'aria-hidden': true }, '›'))));
      ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main', key: panel
      }, SettingsPage)));
      ctx.inject(['commandUi', 'remote', 'remote.commands'], registerCommandResults);
    }

    return { inject: ['slots'], apply };
  }
});
