' QUAD office launcher - double-click to open the office (no console window).
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
d = fso.GetParentFolderName(WScript.ScriptFullName) & "\"
sh.CurrentDirectory = d
node = d & "node-runtime\node.exe"
If Not fso.FileExists(node) Then
  MsgBox "node-runtime\node.exe is missing. Copy it from the maint system folder.", 48, "QUAD"
  WScript.Quit 1
End If
sh.Run """" & node & """ """ & d & "office\launcher.js""", 0, False
