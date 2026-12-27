@echo off
setlocal EnableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0"
title Day FamilyGuard-Web (iOS) len GitHub Pages

where git >nul 2>&1
if errorlevel 1 (
    echo [LOI] Khong tim thay Git. Hay cai Git for Windows truoc.
    pause
    exit /b 1
)

if not exist ".git" (
    git init
    git branch -M main
)

git config user.name >nul 2>&1
if errorlevel 1 git config user.name "FamilyGuard Web"
git config user.email >nul 2>&1
if errorlevel 1 git config user.email "web@familyguard.local"

set "REMOTE_URL="
for /f "delims=" %%i in ('git remote get-url origin 2^>nul') do set "REMOTE_URL=%%i"
if "!REMOTE_URL!"=="" (
    echo Nhap link kho GitHub PUBLIC dung cho GitHub Pages - vi du: https://github.com/lvanluyen/fg-panel.git
    set /p "REMOTE_URL=Link GitHub Web: "
    if "!REMOTE_URL!"=="" exit /b 1
    git remote add origin "!REMOTE_URL!"
)

git add -A
git diff --cached --quiet
if errorlevel 1 (
    git commit -m "Cap nhat FamilyGuard-Web v2.5.1 ho tro Video Call Safari iOS"
)

git push -u origin main
if errorlevel 1 (
    git fetch origin main
    git merge origin/main --allow-unrelated-histories -X ours --no-edit
    git push -u origin main
)

echo.
echo [HOAN TAT] Da day FamilyGuard-Web len GitHub Pages!
echo Cho khoang 1-2 phut roi mo lai trang web tren Safari iPhone.
pause
