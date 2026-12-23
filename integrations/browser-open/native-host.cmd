@echo off
rem Chrome and Brave start this file (native-host.json). It hands the downloaded document to the installed app.
setlocal
set "NODE_OPTIONS="
"%~dp0..\..\..\..\runtime\node.exe" "%~dp0native-host.mjs"
