@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\h2-proxy.ps1" -Remove
pause
