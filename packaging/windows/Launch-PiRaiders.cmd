@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "PIRAIDERS_BUNDLE_ROOT=%~dp0"
set "PIRAIDERS_BUNDLE_EXIT=0"
rem Q-039: started by a double-click, the entry waits for a key at its end.
set "PIRAIDERS_ENTRY_NAME=%~nx0"
set "PIRAIDERS_OWN_WINDOW="
if not defined PIRAIDERS_NO_PAUSE if not defined CI call :piraiders_own_window
set "PIRAIDERS_BUNDLE_BROWSER="
rem Q-059: the Startup shortcut passes --at-sign-in. When PiRaiders is already
rem running (APP_PORT_BUSY, exit 3) that launch ends without the key wait.
if "%~1"=="--no-browser" set "PIRAIDERS_BUNDLE_BROWSER=--no-browser"
if "%~1"=="--at-sign-in" set "PIRAIDERS_BUNDLE_BROWSER=--at-sign-in"
if not "%~1"=="" if not "%~1"=="--no-browser" if not "%~1"=="--at-sign-in" (
  echo Only the optional --no-browser argument is supported. Read README-WINDOWS.md.
  set "PIRAIDERS_BUNDLE_EXIT=2"
  goto piraiders_end
)
if not "%~2"=="" (
  echo Only the optional --no-browser argument is supported. Read README-WINDOWS.md.
  set "PIRAIDERS_BUNDLE_EXIT=2"
  goto piraiders_end
)
if not exist "%PIRAIDERS_BUNDLE_ROOT%runtime\node.exe" (
  echo Bundled Node runtime is missing. Extract a complete development bundle.
  set "PIRAIDERS_BUNDLE_EXIT=2"
  goto piraiders_end
)
if not exist "%PIRAIDERS_BUNDLE_ROOT%app\config\piraiders-app.json" (
  echo Application configuration is missing. Read README-WINDOWS.md before starting.
  echo Copy app\config\piraiders-app.example.json and configure the local workstation.
  set "PIRAIDERS_BUNDLE_EXIT=2"
  goto piraiders_end
)
pushd "%PIRAIDERS_BUNDLE_ROOT%app" || (
  set "PIRAIDERS_BUNDLE_EXIT=2"
  goto piraiders_end
)
"%PIRAIDERS_BUNDLE_ROOT%runtime\node.exe" "%PIRAIDERS_BUNDLE_ROOT%app\scripts\piraiders-app.cjs" "%PIRAIDERS_BUNDLE_ROOT%app\config\piraiders-app.json" %PIRAIDERS_BUNDLE_BROWSER%
set "PIRAIDERS_BUNDLE_EXIT=%ERRORLEVEL%"
if "%PIRAIDERS_BUNDLE_BROWSER%"=="--at-sign-in" if "%PIRAIDERS_BUNDLE_EXIT%"=="3" set "PIRAIDERS_OWN_WINDOW="
popd
:piraiders_end
if defined PIRAIDERS_OWN_WINDOW (
  echo.
  echo Press any key to close this window.
  pause >nul
)
exit /b %PIRAIDERS_BUNDLE_EXIT%

rem Explorer starts a double-clicked entry in its own window as
rem cmd.exe /c ""ENTRY" " (the path of ENTRY, then quote, space, quote).
rem A console, PowerShell, Node, CI or another script never starts it so.
:piraiders_own_window
setlocal EnableDelayedExpansion
set "PIRAIDERS_LINE=!CMDCMDLINE!"
set PIRAIDERS_TAIL=" "
set "PIRAIDERS_SEEN="
if /i not "!PIRAIDERS_LINE:%PIRAIDERS_ENTRY_NAME%=!"=="!PIRAIDERS_LINE!" if "!PIRAIDERS_LINE:~-3!"=="!PIRAIDERS_TAIL!" set "PIRAIDERS_SEEN=1"
endlocal & set "PIRAIDERS_OWN_WINDOW=%PIRAIDERS_SEEN%"
exit /b 0
