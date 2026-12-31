@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ======================================================
echo   CobblePack 모드 동기화 및 GitHub 자동 배포
echo ======================================================
node scripts\sync-mods.mjs --push
echo.
pause
