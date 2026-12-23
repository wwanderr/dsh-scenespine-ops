param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$')][string]$SshHost,
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$')][string]$SshUser,
    [ValidateRange(1, 65535)][int]$Port = 22,
    [ValidatePattern('^/[A-Za-z0-9_/-]+$')][string]$LogDirectory = '/srv/scenespine/logs',
    [string]$Repository = 'D:\code\SceneSpine',
    [Security.SecureString]$Password
)

$ErrorActionPreference = 'Stop'
$knownHosts = Join-Path $env:USERPROFILE '.ssh/known_hosts'
$lookup = if ($Port -eq 22) { $SshHost } else { "[$SshHost]:$Port" }
if (!(Test-Path -LiteralPath $knownHosts)) { throw 'Connect with OpenSSH and verify the host identity first.' }
& ssh-keygen -F $lookup -f $knownHosts | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'No OpenSSH trust entry. Review and verify the host via OpenSSH first.' }

$repoPath = (Resolve-Path -LiteralPath $Repository).Path
& git -C $repoPath rev-parse --verify HEAD | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Repository must contain at least one Git commit.' }

$disposePassword = !$PSBoundParameters.ContainsKey('Password')
if ($disposePassword) { $Password = Read-Host 'SSH password (hidden, stored with Windows DPAPI)' -AsSecureString }
try {
    if ($password.Length -eq 0) { throw 'An SSH password is required.' }
    $configuration = [ordered]@{
        host = $SshHost
        user = $SshUser
        port = $Port
        logDirectory = $LogDirectory
        repository = $repoPath
        password = ConvertFrom-SecureString -SecureString $password
    }
    $directory = Join-Path $env:LOCALAPPDATA 'SceneSpine Harness'
    [void][IO.Directory]::CreateDirectory($directory)
    $file = Join-Path $directory 'ssh.json'
    $temporary = Join-Path $directory ([IO.Path]::GetRandomFileName())
    try {
        [IO.File]::WriteAllText($temporary, ($configuration | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
        if ([IO.File]::Exists($file)) { [IO.File]::Replace($temporary, $file, $null) }
        else { [IO.File]::Move($temporary, $file) }
    } finally {
        if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
    }
    Write-Host 'SSH settings saved for this Windows account.'
} finally {
    if ($disposePassword) { $Password.Dispose() }
}
