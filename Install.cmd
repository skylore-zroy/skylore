@echo off
setlocal
set "LAUNCHER=%~dp0runtime\windows-x64\launcher.exe"
if not exist "%LAUNCHER%" goto fail
"%LAUNCHER%" --git-install
if errorlevel 1 goto fail
echo Skylore installed. Use Start.cmd to open the board.
exit /b 0
:fail
echo Skylore install failed. Make sure this is a complete Git checkout and try again.
if not defined CI pause
exit /b 1
