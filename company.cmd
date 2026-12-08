@echo off
rem Opens Claude Code for the QUAD company (uses your Claude login; ignores the local proxy settings).
cd /d "%~dp0"
rem Forward each argument re-quoted so & | < > ^ in them are not interpreted by cmd.exe.
set "QARGS="
:next
if "%~1"=="" goto run
set QARGS=%QARGS% "%~1"
shift
goto next
:run
call claude.cmd --settings "%~dp0office\chat-settings.json" %QARGS%
