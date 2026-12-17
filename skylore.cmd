@echo off
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Skylore: node.exe was not found in PATH 1>&2
  exit /b 127
)
if not exist "%~dp0core\l0\cli.mjs" (
  echo Skylore: missing core\l0\cli.mjs 1>&2
  exit /b 127
)
node.exe "%~dp0core\l0\cli.mjs" %*
exit /b %ERRORLEVEL%
