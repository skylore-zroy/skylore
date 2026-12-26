@echo off
setlocal
if not defined LOCALAPPDATA goto fail
set "SKYLORE_EXE=%LOCALAPPDATA%\Skylore\git\bin\skylore.exe"
if not exist "%SKYLORE_EXE%" goto fail
"%SKYLORE_EXE%" init >nul
if errorlevel 1 goto fail
"%SKYLORE_EXE%" board
if not errorlevel 1 exit /b 0
:fail
echo Skylore could not start. Run Install.cmd from your Skylore clone first.
if not defined CI pause
exit /b 1
