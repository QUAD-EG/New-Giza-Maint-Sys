' Real system launcher (port 3000) - no console window. Settings stay in .env
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
d = fso.GetParentFolderName(WScript.ScriptFullName) & "\"
sh.CurrentDirectory = d
Set env = sh.Environment("PROCESS")
env("PUPPETEER_SKIP_DOWNLOAD") = "true"
If Not fso.FolderExists(d & "node_modules") Then sh.Run "cmd /c """"" & d & "node-runtime\npm.cmd"" install --no-audit --no-fund""", 0, True
sh.Run """" & d & "node-runtime\node.exe"" """ & d & "src\launcher.js""", 0, False
