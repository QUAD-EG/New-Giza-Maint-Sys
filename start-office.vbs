' QUAD office launcher - double-click to open the office (no console window).
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
d = fso.GetParentFolderName(WScript.ScriptFullName) & "\"
sh.CurrentDirectory = d
' Portable Node: this folder first, then the maint system copy on this PC.
node = d & "node-runtime\node.exe"
If Not fso.FileExists(node) Then node = "D:\ss\maint system final\node-runtime\node.exe"
If Not fso.FileExists(node) Then
  MsgBox "Node.js not found. Copy the node-runtime folder from the maint system folder into this folder.", 48, "QUAD"
  WScript.Quit 1
End If
sh.Run """" & node & """ """ & d & "office\launcher.js""", 0, False
