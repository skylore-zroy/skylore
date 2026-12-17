'use strict'
// PowerShell 5.1 scripts. Every script is ASCII-only: Unicode paths, user
// names, spaces and quotes travel in environment variables, never spliced
// into code. stdout is forced to UTF-8 and only machine-readable JSON or a
// SID is printed. All file commands use -LiteralPath, never -Path.
const prelude=[
  "$ErrorActionPreference='Stop'",
  "$ProgressPreference='SilentlyContinue'",
  "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8",
  "$OutputEncoding=[System.Text.Encoding]::UTF8"
].join('\n')

function hardenAclScript(){
  return [
    prelude,
    '$target=$env:SKYLORE_TARGET',
    '$sid=$env:SKYLORE_USER_SID',
    "$item=Get-Item -LiteralPath $target -Force",
    "if($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint){ throw 'REPARSE_POINT' }",
    '$acl=Get-Acl -LiteralPath $target',
    '$acl.SetAccessRuleProtection($true,$false)',
    'foreach($rule in @($acl.Access)){ [void]$acl.RemoveAccessRuleSpecific($rule) }',
    '$inheritance=[System.Security.AccessControl.InheritanceFlags]::None',
    '$propagation=[System.Security.AccessControl.PropagationFlags]::None',
    'if($item.PSIsContainer){',
    '  $inheritance=[System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit',
    '}',
    "foreach($s in @($sid,'S-1-5-18','S-1-5-32-544')){",
    '  $identity=New-Object System.Security.Principal.SecurityIdentifier(([string]$s))',
    '  $rule=New-Object System.Security.AccessControl.FileSystemAccessRule($identity,[System.Security.AccessControl.FileSystemRights]::FullControl,$inheritance,$propagation,[System.Security.AccessControl.AccessControlType]::Allow)',
    '  $acl.AddAccessRule($rule)',
    '}',
    'try{',
    '  $owner=New-Object System.Security.Principal.SecurityIdentifier(([string]$sid))',
    '  $acl.SetOwner($owner)',
    '}catch{}',
    'Set-Acl -LiteralPath $target -AclObject $acl'
  ].join('\n')
}

function readAclScript(){
  return [
    prelude,
    '$target=$env:SKYLORE_TARGET',
    '$attributes=[System.IO.File]::GetAttributes($target)',
    '$reparse=($attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0',
    '$acl=Get-Acl -LiteralPath $target',
    '$rules=@()',
    'foreach($r in @($acl.Access)){',
    "  $sid='?'",
    '  try{',
    '    $id=$r.IdentityReference',
    '    if($id -is [System.Security.Principal.SecurityIdentifier]){ $sid=$id.Value }',
    '    else { $sid=$id.Translate([System.Security.Principal.SecurityIdentifier]).Value }',
    "  }catch{ $sid='?' }",
    '  $rules+=[pscustomobject]@{',
    '    sid=[string]$sid',
    '    type=[string]$r.AccessControlType',
    '    rights=[int]$r.FileSystemRights',
    '    inherited=[bool]$r.IsInherited',
    '  }',
    '}',
    "$ownerSid='?'",
    'try{ $ownerSid=$acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value }catch{}',
    "$isContainer=[System.IO.Directory]::Exists($target)",
    '$out=[pscustomobject]@{',
    '  protected=[bool]$acl.AreAccessRulesProtected',
    '  reparse=[bool]$reparse',
    '  container=[bool]$isContainer',
    '  ownerSid=[string]$ownerSid',
    '  rules=@($rules)',
    '}',
    'ConvertTo-Json -InputObject $out -Depth 6 -Compress'
  ].join('\n')
}

function userSidScript(){
  return [
    prelude,
    '[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value'
  ].join('\n')
}

function listProcessesScript(){
  return [
    prelude,
    '$rows=@()',
    '$procs=Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId,CreationDate,Name',
    'foreach($p in @($procs)){',
    "  $created=''",
    '  try{ if($p.CreationDate){ $created=[string]$p.CreationDate.ToFileTimeUtc() } }catch{}',
    '  $rows+=[pscustomobject]@{',
    '    pid=[int]$p.ProcessId',
    '    parentPid=[int]$p.ParentProcessId',
    '    creationTime=[string]$created',
    '    name=[string]$p.Name',
    '  }',
    '}',
    'ConvertTo-Json -InputObject @($rows) -Depth 4 -Compress'
  ].join('\n')
}

function processInfoScript(){
  return [
    prelude,
    '$wanted=[int]$env:SKYLORE_PID',
    '$p=Get-CimInstance -ClassName Win32_Process -Filter ("ProcessId = " + [string]$wanted)',
    'if($null -eq $p){',
    "  [Console]::Out.Write('null')",
    '  exit 0',
    '}',
    "if($p -is [array]){ $p=$p[0] }",
    "if([int]$p.ProcessId -ne $wanted){ [Console]::Out.Write('null'); exit 0 }",
    "$created=''",
    'try{ if($p.CreationDate){ $created=[string]$p.CreationDate.ToFileTimeUtc() } }catch{}',
    '$row=[pscustomobject]@{',
    '  pid=[int]$p.ProcessId',
    '  parentPid=[int]$p.ParentProcessId',
    '  creationTime=[string]$created',
    '  name=[string]$p.Name',
    '}',
    'ConvertTo-Json -InputObject $row -Depth 3 -Compress'
  ].join('\n')
}

module.exports={prelude,hardenAclScript,readAclScript,userSidScript,listProcessesScript,processInfoScript}
