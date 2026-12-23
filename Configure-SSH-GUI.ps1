$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

$form = [Windows.Forms.Form]::new()
$form.Text = 'SceneSpine SSH 配置'
$form.StartPosition = 'CenterScreen'
$form.AutoScaleMode = 'Dpi'
$form.Font = [Drawing.SystemFonts]::MessageBoxFont
$form.ClientSize = [Drawing.Size]::new(470, 330)
$form.MinimumSize = $form.Size
$form.MaximizeBox = $false

$table = [Windows.Forms.TableLayoutPanel]::new()
$table.SetBounds(20, 18, 430, 254)
$table.Anchor = 'Top, Left, Right'
$table.ColumnCount = 2
$table.RowCount = 7
[void]$table.ColumnStyles.Add([Windows.Forms.ColumnStyle]::new('Absolute', 98))
[void]$table.ColumnStyles.Add([Windows.Forms.ColumnStyle]::new('Percent', 100))
foreach ($height in 34, 34, 34, 34, 34, 34, 50) {
    [void]$table.RowStyles.Add([Windows.Forms.RowStyle]::new('Absolute', $height))
}
$form.Controls.Add($table)

function Add-Field([string]$Label, [int]$Row, [string]$Initial = '', [switch]$Secret) {
    $caption = [Windows.Forms.Label]::new()
    $caption.Text = $Label
    $caption.Dock = 'Fill'
    $caption.TextAlign = 'MiddleLeft'
    $table.Controls.Add($caption, 0, $Row)
    $input = [Windows.Forms.TextBox]::new()
    $input.Text = $Initial
    $input.UseSystemPasswordChar = $Secret.IsPresent
    $input.Anchor = 'Left, Right'
    $input.AccessibleName = $Label
    $input.TabIndex = $Row
    $table.Controls.Add($input, 1, $Row)
    return $input
}

$server = Add-Field '主机名或 IP' 0
$port = Add-Field '端口' 1 '22'
$username = Add-Field 'SSH 账号' 2
$passwordBox = Add-Field 'SSH 密码' 3 -Secret
$repo = Add-Field '本地仓库' 4 'D:\code\SceneSpine'
$logDirectory = Add-Field '线上日志目录' 5 '/srv/scenespine/logs'

$status = [Windows.Forms.Label]::new()
$status.Text = '密码加密保存在本机。首次连接请在 OpenSSH 中核实并信任主机。'
$status.Dock = 'Fill'
$status.TextAlign = 'MiddleLeft'
$table.Controls.Add($status, 0, 6)
$table.SetColumnSpan($status, 2)

$cancel = [Windows.Forms.Button]::new()
$cancel.Text = '取消'
$cancel.SetBounds(250, 284, 88, 34)
$cancel.Anchor = 'Right, Bottom'
$cancel.DialogResult = 'Cancel'
$form.Controls.Add($cancel)
$form.CancelButton = $cancel

$save = [Windows.Forms.Button]::new()
$save.Text = '保存配置'
$save.SetBounds(346, 284, 104, 34)
$save.Anchor = 'Right, Bottom'
$form.Controls.Add($save)
$form.AcceptButton = $save

$save.Add_Click({
    if (!$server.Text.Trim() -or !$username.Text.Trim() -or !$passwordBox.TextLength) {
        $status.Text = '请填写主机、SSH 账号和密码。'
        $status.ForeColor = [Drawing.Color]::Firebrick
        return
    }
    $secret = [Security.SecureString]::new()
    foreach ($character in $passwordBox.Text.ToCharArray()) { $secret.AppendChar($character) }
    $secret.MakeReadOnly()
    $save.Enabled = $false
    try {
        $settings = @{
            SshHost = $server.Text.Trim()
            SshUser = $username.Text.Trim()
            Port = $port.Text.Trim()
            Repository = $repo.Text.Trim()
            LogDirectory = $logDirectory.Text.Trim()
            Password = $secret
        }
        & (Join-Path $PSScriptRoot 'Configure-SSH.ps1') @settings
        $passwordBox.Clear()
        $form.DialogResult = 'OK'
        $form.Close()
    } catch {
        $status.Text = if ($_.Exception.Message -match 'OpenSSH|trust entry') {
            '本机没有此主机的 SSH 信任记录。请先通过 OpenSSH 核实主机身份。'
        } elseif ($_.Exception.Message -match 'Repository|Resolve-Path') {
            '本地仓库不可用，请检查路径。'
        } else {
            '保存失败，请核对 IP、端口、账号和日志目录。'
        }
        $status.ForeColor = [Drawing.Color]::Firebrick
    } finally {
        $secret.Dispose()
        $save.Enabled = $true
    }
})
try { [void]$form.ShowDialog() }
finally {
    $passwordBox.Clear()
    $form.Dispose()
}
