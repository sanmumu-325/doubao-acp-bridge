@echo off
if exist "%ProgramFiles%\nodejs\node.exe" (
  "%ProgramFiles%\nodejs\node.exe" "%~dp0..\src\doubao-orca-shim.cjs" %*
) else (
  node "%~dp0..\src\doubao-orca-shim.cjs" %*
)
