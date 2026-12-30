@echo off
chcp 65001 >nul
python "%~dp0sync_vps.py" --content
if errorlevel 1 (
  echo.
  echo [ERROR] Синхронизация не удалась.
  pause
  exit /b 1
)
echo.
echo [OK] Каталог, конфиг и webapp обновлены на VPS без перезапуска бота.
pause
