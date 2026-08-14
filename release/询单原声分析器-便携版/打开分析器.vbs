Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir
' 优先用 PowerShell 启动本地服务（按钮才能正常点击）
cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File """ & dir & "\server.ps1"""
sh.Run cmd, 1, False
