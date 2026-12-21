@echo off
chcp 65001 >nul
title 핀셋질문 설치 프로그램
cd /d "%~dp0app"
echo ==============================================
echo   핀셋질문 설치 프로그램
echo ==============================================
echo.
echo  [주의] 이 폴더 안의 파일과 app 폴더는 지우거나 옮기지 마세요.
echo         (README.html 에 지워도 되는 경우가 안내되어 있습니다)
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo [!] Node.js 가 설치되어 있지 않습니다.
  echo     열리는 페이지에서 LTS 버전을 설치한 뒤, 이 파일을 다시 실행하세요.
  start "" "https://nodejs.org/ko"
  echo.
  pause
  exit /b 1
)
node setup.mjs
echo.
echo 설치 프로그램이 종료되었습니다. 이 창은 닫아도 됩니다.
pause
