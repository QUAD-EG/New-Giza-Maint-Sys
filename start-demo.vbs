' Demo launcher (port 3001, demo data reset) - no console window
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
d = fso.GetParentFolderName(WScript.ScriptFullName) & "\"
sh.CurrentDirectory = d
Set env = sh.Environment("PROCESS")
env("DEMO") = "1"
env("PORT") = "3001"
env("WHATSAPP_ENABLED") = "false"
env("BASE_URL") = "http://localhost:3001"
sh.Run """" & d & "node-runtime\node.exe"" """ & d & "seed-demo.js""", 0, True
sh.Run """" & d & "node-runtime\node.exe"" """ & d & "src\launcher.js""", 0, False
