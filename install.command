#!/bin/bash
cd "$(dirname "$0")/app" || exit 1
echo "=============================================="
echo "  핀셋질문 설치 프로그램"
echo "=============================================="
echo "[주의] 이 폴더 안의 파일과 app 폴더는 지우거나 옮기지 마세요."
if ! command -v node >/dev/null 2>&1; then
  echo "[!] Node.js 가 필요합니다. 열리는 페이지에서 LTS 버전을 설치한 뒤 다시 실행하세요."
  open "https://nodejs.org/ko" 2>/dev/null
  read -n 1 -s -r -p "아무 키나 누르세요"; exit 1
fi
node setup.mjs
read -n 1 -s -r -p "종료하려면 아무 키나 누르세요"
