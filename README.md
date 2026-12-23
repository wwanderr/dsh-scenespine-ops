# SceneSpine Ops for DeepSeek Harness

Windows 本地插件。在 DeepSeek Harness 对话中检查 SSH、查询 SceneSpine 生产日志，并将 Python 堆栈对照本地 Git 提交。使用 Harness 当前启用的模型和权限设置。

## 安装

打开 Harness 的「插件 → 添加插件」，填安装包的 `.tgz` URL 或本地绝对路径。也可用 CLI 安装到 Web 配置。

```powershell
dsh plugin --profile web add <插件-tgz-路径>
```

## 本机配置 SSH

运行配置窗口，输入 SSH 主机、端口、账号和密码。用 OpenSSH 登录且核实过的主机应已在本机 `~/.ssh/known_hosts` 中。新主机先在 OpenSSH 中通过可信渠道核实身份。默认仓库为 `D:\code\SceneSpine`，默认日志目录为 `/srv/scenespine/logs`，均可在窗口里修改。

```powershell
powershell.exe -NoProfile -STA -File .\Configure-SSH-GUI.ps1
```

也可用命令行配置：

```powershell
.\Configure-SSH.ps1 -SshHost <主机名> -SshUser <SSH用户>
```

然后在对话里说「测试 SceneSpine 线上 SSH」或「看看生产环境最近的报错，定位具体代码行」。如果知道部署提交，可以在对话中提供 SHA。结果中的 `local-head` 表示以本地 HEAD 对照，`lineExists` 表示该行在选定提交的文件中存在。栈行可能随版本变化。

## 数据边界

- 密码由 Windows DPAPI 加密，保存于当前用户的 `%LOCALAPPDATA%\SceneSpine Harness\ssh.json`。插件在本机解密，用于经过主机身份验证的 SSH 认证。模型工具输入和输出均无密码字段。
- 日志通过 SFTP 读取。每轮最多检查 12 个 `app*.log` 或 `error*.log` 文件，每个最多读取尾部 64 KiB。只返回时间、级别、固定异常分类和本地 Git 中存在的文件路径与行号。原始日志、错误详情、线上绝对路径、认证信息和源码均留在本机。
- 插件仅提供 SSH 检查和日志诊断工具。Harness 自带工具继续受 Harness 自身的权限管理。
- 当前支持 Windows 密码认证、SceneSpine Python 堆栈及当前日志文件。需要 Git、OpenSSH 的 `ssh-keygen` 和 SFTP 读取权限。

## 验证与打包

```powershell
npm ci
npm test
npm pack
```
