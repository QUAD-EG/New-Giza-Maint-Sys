' QUAD office launcher - double-click to open the office (no console window).
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
d = fso.GetParentFolderName(WScript.ScriptFullName) & "\"
sh.CurrentDirectory = d
' Node: portable copy in this folder, then node on PATH, then Program Files.
node = d & "node-runtime\node.exe"
If Not fso.FileExists(node) Then node = FindOnPath("node.exe")
If node = "" Or Not fso.FileExists(node) Then node = sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\nodejs\node.exe"
If Not fso.FileExists(node) Then
  MsgBox "Node.js was not found. Install Node.js from nodejs.org (or put node.exe in the node-runtime folder next to this file), then open QUAD again.", 48, "QUAD"
  WScript.Quit 1
End If
Function FindOnPath(exe)
  FindOnPath = ""
  For Each part In Split(sh.ExpandEnvironmentStrings("%PATH%"), ";")
    part = Trim(part)
    If part <> "" Then
      If fso.FileExists(part & "\" & exe) Then
        FindOnPath = part & "\" & exe
        Exit Function
      End If
    End If
  Next
End Function
' One icon: put a "QUAD" shortcut on the desktop the first time (it runs this file, no console).
desk = sh.SpecialFolders("Desktop")
lnkPath = desk & "\QUAD.lnk"
If Not fso.FileExists(lnkPath) Then
  Set lnk = sh.CreateShortcut(lnkPath)
  lnk.TargetPath = sh.ExpandEnvironmentStrings("%SystemRoot%") & "\System32\wscript.exe"
  lnk.Arguments = """" & WScript.ScriptFullName & """"
  lnk.WorkingDirectory = d
  lnk.IconLocation = d & "office\static\quad.ico,0"
  lnk.Description = "QUAD"
  lnk.Save
End If
sh.Run """" & node & """ """ & d & "office\launcher.js""", 0, False
