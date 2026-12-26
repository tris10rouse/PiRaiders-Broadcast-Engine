$ErrorActionPreference='Continue'
Get-CimInstance Win32_OperatingSystem | % Caption
"session: $((Get-Process -Id $PID).SessionId) user interactive: $([Environment]::UserInteractive)"
Get-NetFirewallProfile | ft Name,Enabled,DefaultInboundAction,NotifyOnListen
Get-Service mpssvc | ft Status
Set-NetFirewallProfile -All -Enabled True -DefaultInboundAction Block -NotifyOnListen True
Get-NetFirewallProfile | ft Name,Enabled,DefaultInboundAction,NotifyOnListen
wevtutil sl "Microsoft-Windows-Windows Firewall With Advanced Security/Firewall" /ms:20000000
$node=(Get-Command node).Source
$js=@'
const net=require('net'),dg=require('dgram');const [kind,port]=process.argv.slice(2);
if(kind==='tcp')net.createServer().listen(+port);else if(kind==='lo')net.createServer().listen(+port,'127.0.0.1');else dg.createSocket('udp4').bind(+port);
setTimeout(()=>process.exit(0),12000);
'@
$w="$env:RUNNER_TEMP\fw";New-Item -ItemType Directory $w -Force|Out-Null;Set-Content "$w\l.js" $js
$cases=@(
 @{n='control-tcp';k='tcp'},@{n='control-udp';k='udp'},@{n='control-loopback';k='lo'},
 @{n='prog-any';k='tcp';r={param($p,$port)New-NetFirewallRule -DisplayName $args[0] -Direction Inbound -Action Allow -Program $p}},
 @{n='prog-tcp-port';k='tcp';r={param($p,$port)New-NetFirewallRule -DisplayName t -Direction Inbound -Action Allow -Program $p -Protocol TCP -LocalPort $port -RemoteAddress LocalSubnet}},
 @{n='prog-remote-lo';k='tcp';r={param($p,$port)New-NetFirewallRule -DisplayName t -Direction Inbound -Action Allow -Program $p -Protocol TCP -RemoteAddress 127.0.0.1}},
 @{n='prog-other-port';k='tcp';r={param($p,$port)New-NetFirewallRule -DisplayName t -Direction Inbound -Action Allow -Program $p -Protocol TCP -LocalPort 9}},
 @{n='prog-udp-rule-tcp-listen';k='tcp';r={param($p,$port)New-NetFirewallRule -DisplayName t -Direction Inbound -Action Allow -Program $p -Protocol UDP}},
 @{n='prog-tcp-rule-udp-bind';k='udp';r={param($p,$port)New-NetFirewallRule -DisplayName t -Direction Inbound -Action Allow -Program $p -Protocol TCP}},
 @{n='port-only';k='tcp';r={param($p,$port)New-NetFirewallRule -DisplayName t -Direction Inbound -Action Allow -Protocol TCP -LocalPort $port}},
 @{n='port-only-subnet';k='tcp';r={param($p,$port)New-NetFirewallRule -DisplayName t -Direction Inbound -Action Allow -Protocol TCP -LocalPort $port -RemoteAddress LocalSubnet}},
 @{n='prog-block';k='tcp';r={param($p,$port)New-NetFirewallRule -DisplayName t -Direction Inbound -Action Block -Program $p}},
 @{n='control-tcp-2';k='tcp'})
$i=0
foreach($c in $cases){ $i++;$port=21000+$i;$d="$w\$($c.n)";New-Item -ItemType Directory $d -Force|Out-Null;Copy-Item $node "$d\node.exe"
 if($c.r){ & $c.r "$d\node.exe" $port | Out-Null }
 $t=Get-Date
 $p=Start-Process "$d\node.exe" -ArgumentList "$w\l.js",$c.k,$port -PassThru -WindowStyle Hidden
 Start-Sleep 7
 $ev=@(Get-WinEvent -FilterHashtable @{LogName='Microsoft-Windows-Windows Firewall With Advanced Security/Firewall';StartTime=$t} -EA 0)
 $ruleApps=@(Get-NetFirewallApplicationFilter -PolicyStore ActiveStore | ? {$_.Program -like "*\$($c.n)\node.exe"} | %{ $_|Get-NetFirewallRule|%{"$($_.Name)/$($_.Action)"} })
 $wins=@(Get-Process | ?{$_.MainWindowTitle}|%{"$($_.Name):$($_.MainWindowTitle)"})
 "== $($c.n): events=$(($ev|group Id|%{"$($_.Name)x$($_.Count)"}) -join ',') rules=$($ruleApps -join ' ; ') windows=$($wins -join ' ; ')"
 $ev|?{$_.Id -in 2010,2011}|%{$_.Message}
 Stop-Process $p -Force -EA 0
}
Get-Process | sort Name -Unique | %{$_.Name} | Out-String -Width 4000
