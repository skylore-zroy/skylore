@echo off
setlocal
if not defined LOCALAPPDATA goto fail
set "SKYLORE_EXE=%LOCALAPPDATA%\Skylore\git\bin\skylore.exe"
if not exist "%SKYLORE_EXE%" goto fail
"%SKYLORE_EXE%" board
if not errorlevel 1 exit /b 0
echo Skylore could not start. Run Install.cmd from your Skylore clone first.
echo If several projects exist, choose one in an interactive terminal or pass --project NAME.
if not defined CI pause
exit /b 1
:fail
echo Skylore could not start. Run Install.cmd from your Skylore clone first.
if not defined CI pause
exit /b 1
