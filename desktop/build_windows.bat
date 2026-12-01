@echo off
setlocal
cd /d "%~dp0\.."

echo Installing Windows desktop packager dependencies...
python -m pip install --upgrade pip pywebview pyinstaller pillow

echo Generating app icon...
python -c "from PIL import Image; img = Image.open('static/icon-512.png').convert('RGBA'); img.save('desktop/app.ico', format='ICO', sizes=[(256,256),(128,128),(64,64),(48,48),(32,32),(16,16)])"

echo Staging offline web assets...
if exist desktop\web_assets rmdir /s /q desktop\web_assets
mkdir desktop\web_assets\static
copy /y *.html desktop\web_assets\ >nul
copy /y manifest.json desktop\web_assets\ >nul
copy /y sw.js desktop\web_assets\ >nul
xcopy /e /i /y static desktop\web_assets\static >nul

echo Building standalone Radhaswami-Weighbridge.exe...
pyinstaller --noconfirm --clean --onefile --windowed ^
  --name Radhaswami-Weighbridge ^
  --icon desktop\app.ico ^
  --add-data "desktop\web_assets;web_assets" ^
  desktop\win_app.py

echo.
echo Build complete: dist\Radhaswami-Weighbridge.exe
endlocal
